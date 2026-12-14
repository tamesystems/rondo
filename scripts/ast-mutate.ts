import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseSync } from 'oxc-parser'

import {
  copyWorkspaceForMutants,
  listChangedFiles,
  removeWorkspaceCopy,
  runVitestTargetsAsync,
  verifyCleanBaselineAsync,
  type Verdict,
} from './mutation-runner.ts'
import {
  createValueDependencyGraph,
  loadTier0Manifest,
  packageDirOf,
  resolveKernelTestFiles,
  type Tier0KernelSpec,
  type ValueDependencyGraph,
} from './tier0-purity.ts'

// Native Oxc AST Mutation Engine (`oxc-ast-v2`) + Plain-Text Ratchet
// (`docs/verifiability/ratchet-baseline.json` v3).
// Separates behavioral assertion kills (`killed` / `killedPct`) from runtime crashes (`crashed`),
// fails on any `compileError`, enforces monotonically non-increasing `maxSurvivedCeiling` and
// `maxCrashedCeiling` ceilings (including under `--update-baseline`), and shares one parsed
// `ValueDependencyGraph` across purity checks, `--changed` scoping, and cache keys.

const ROOT = resolve('.')
const CACHE_SCHEMA_VERSION = 'ast-mutants-v3'
const MUTANT_TIMEOUT_MS = 60_000

export const GLOBAL_MUTATION_INPUT_FILES = [
  'docs/verifiability/tier0-manifest.json',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'scripts/ast-mutate.ts',
  'scripts/mutation-runner.ts',
  'scripts/test-locale.ts',
  'scripts/tier0-purity.ts',
  'vite.config.ts',
] as const

const GLOBAL_MUTATION_INPUT_SET: ReadonlySet<string> = new Set(GLOBAL_MUTATION_INPUT_FILES)

const DISCRIMINANT_RETURN_KEYS = new Set(['status', 'outcome', 'verdict', 'kind'])

export type AstMutantOperator =
  | 'BooleanLiteral'
  | 'ConditionalBoundary'
  | 'EqualityOperator'
  | 'LogicalOperator'
  | 'UnaryNegation'
  | 'SetEntryDeletion'
  | 'PolicyTableEntryDeletion'
  | 'ReturnValueMutation'

export interface AstMutantSite {
  readonly id: string
  readonly file: string
  readonly operator: AstMutantOperator
  readonly enclosingSymbol: string
  readonly line: number
  readonly start: number
  readonly end: number
  readonly original: string
  readonly replacement: string
}

export type AstMutantStatus =
  | 'killed'
  | 'crashed'
  | 'survived'
  | 'compile-error'
  | 'timeout'
  | 'inconclusive'

const VALID_MUTANT_STATUSES = new Set<string>([
  'killed',
  'crashed',
  'survived',
  'compile-error',
  'timeout',
  'inconclusive',
])

export interface AstMutantOutcome {
  readonly id: string
  readonly operator: AstMutantOperator
  readonly line: number
  readonly enclosingSymbol: string
  readonly original: string
  readonly replacement: string
  readonly status: AstMutantStatus
  readonly killedBy?: string | undefined
  readonly crashDetail?: string | undefined
}

export interface KernelRatchetSummary {
  readonly file: string
  readonly total: number
  readonly killed: number
  readonly crashed: number
  readonly compileError: number
  readonly survived: number
  readonly timeout: number
  readonly inconclusive: number
  /** Behavioral assertion kill rate: `killed / total * 100` (crashes & compile errors excluded). */
  readonly killedPct: number
  /** Combined runtime caught rate: `(killed + crashed) / total * 100` (compile errors excluded). */
  readonly caughtPct: number
  readonly maxSurvivedCeiling: number
  readonly maxCrashedCeiling: number
}

export interface RatchetBaselineFile {
  readonly version: 3
  readonly operatorVersion: string
  readonly kernels: readonly KernelRatchetSummary[]
}

export interface AstMutateRunOptions {
  readonly rootDir?: string | undefined
  readonly file?: string | undefined
  readonly changed?: boolean | undefined
  readonly baseRef?: string | undefined
  readonly noCache?: boolean | undefined
  readonly fallbackDir?: boolean | undefined
  readonly showCrashes?: boolean | undefined
  readonly updateBaseline?: boolean | undefined
  readonly jobs?: number | undefined
  readonly silent?: boolean | undefined
}

export interface AstMutateRunReport {
  readonly mode: 'all' | 'changed' | 'file'
  readonly coldSweep: boolean
  readonly coldSweepReason?: string | undefined
  readonly selectedKernels: readonly string[]
  readonly totalManifestKernels: number
  readonly summaries: readonly KernelRatchetSummary[]
  readonly regressions: readonly string[]
  readonly ok: boolean
}

interface EstreeNode {
  readonly type: string
  readonly start: number
  readonly end: number
  readonly [key: string]: unknown
}

function sha256Short(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12)
}

function lineOfOffset(sourceText: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset && i < sourceText.length; i += 1) {
    if (sourceText.charCodeAt(i) === 10) {
      line += 1
    }
  }
  return line
}

function isEstreeNode(value: unknown): value is EstreeNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { type?: unknown }).type === 'string' &&
    typeof (value as { start?: unknown }).start === 'number' &&
    typeof (value as { end?: unknown }).end === 'number'
  )
}

const BINARY_OPERATOR_REPLACEMENTS: Readonly<
  Record<string, { readonly op: AstMutantOperator; readonly next: string }>
> = {
  '<': { op: 'ConditionalBoundary', next: '<=' },
  '<=': { op: 'ConditionalBoundary', next: '<' },
  '>': { op: 'ConditionalBoundary', next: '>=' },
  '>=': { op: 'ConditionalBoundary', next: '>' },
  '===': { op: 'EqualityOperator', next: '!==' },
  '!==': { op: 'EqualityOperator', next: '===' },
  '&&': { op: 'LogicalOperator', next: '||' },
  '||': { op: 'LogicalOperator', next: '&&' },
}

function findOperatorSpan(
  sourceText: string,
  leftEnd: number,
  rightStart: number,
  operator: string,
): { readonly start: number; readonly end: number } | undefined {
  const between = sourceText.slice(leftEnd, rightStart)
  const idx = between.indexOf(operator)
  if (idx < 0) {
    return undefined
  }
  const start = leftEnd + idx
  return { start, end: start + operator.length }
}

function symbolNameForNode(node: EstreeNode, fallback: string): string {
  if (
    node.type === 'FunctionDeclaration' &&
    isEstreeNode(node.id) &&
    typeof node.id.name === 'string'
  ) {
    return node.id.name
  }
  if (
    node.type === 'VariableDeclarator' &&
    isEstreeNode(node.id) &&
    typeof node.id.name === 'string'
  ) {
    return node.id.name
  }
  return fallback
}

function isSkippedTypeNode(node: EstreeNode): boolean {
  return (
    node.type.startsWith('TS') &&
    node.type !== 'TSAsExpression' &&
    node.type !== 'TSSatisfiesExpression'
  )
}

function functionReturnsBoolean(node: EstreeNode, fallback: boolean): boolean {
  if (
    node.type !== 'FunctionDeclaration' &&
    node.type !== 'FunctionExpression' &&
    node.type !== 'ArrowFunctionExpression'
  ) {
    return fallback
  }
  const ret = isEstreeNode(node.returnType) ? node.returnType : undefined
  const ann = ret !== undefined && isEstreeNode(ret.typeAnnotation) ? ret.typeAnnotation : undefined
  return ann?.type === 'TSBooleanKeyword'
}

type PushSiteFn = (
  sym: string,
  operator: AstMutantOperator,
  start: number,
  end: number,
  original: string,
  replacement: string,
  lineOffset?: number,
) => void

function collectBinaryMutant(
  node: EstreeNode,
  sym: string,
  sourceText: string,
  pushSite: PushSiteFn,
): void {
  if (typeof node.operator !== 'string' || !isEstreeNode(node.left) || !isEstreeNode(node.right)) {
    return
  }
  const spec = BINARY_OPERATOR_REPLACEMENTS[node.operator]
  const span = spec
    ? findOperatorSpan(sourceText, node.left.end, node.right.start, node.operator)
    : undefined
  if (spec !== undefined && span !== undefined) {
    pushSite(sym, spec.op, span.start, span.end, node.operator, spec.next)
  }
}

function collectArrayDeletionMutants(
  arr: EstreeNode,
  operator: 'SetEntryDeletion' | 'PolicyTableEntryDeletion',
  sym: string,
  sourceText: string,
  pushSite: PushSiteFn,
): void {
  const rawElements = Array.isArray(arr.elements) ? arr.elements : []
  const elements = rawElements.filter(isEstreeNode)
  if (elements.length !== rawElements.length) {
    return
  }
  const slices = elements.map((el) => sourceText.slice(el.start, el.end))
  for (let idx = 0; idx < elements.length; idx += 1) {
    const target = elements[idx]
    if (target === undefined) {
      continue
    }
    const kept = slices.filter((_, j) => j !== idx)
    const replacement = `[${kept.join(', ')}]`
    pushSite(sym, operator, arr.start, arr.end, slices[idx] ?? '', replacement, target.start)
  }
}

function isStringLiteralArray(node: EstreeNode): boolean {
  if (node.type !== 'ArrayExpression' || !Array.isArray(node.elements)) {
    return false
  }
  if (node.elements.length < 2) {
    return false
  }
  return node.elements.every(
    (el) => isEstreeNode(el) && el.type === 'Literal' && typeof el.value === 'string',
  )
}

function unwrapTypeWrapper(node: EstreeNode): EstreeNode {
  let current = node
  while (
    (current.type === 'TSAsExpression' || current.type === 'TSSatisfiesExpression') &&
    isEstreeNode(current.expression)
  ) {
    current = current.expression
  }
  return current
}

function collectModuleObjectPolicyMutants(
  node: EstreeNode,
  sym: string,
  sourceText: string,
  pushSite: PushSiteFn,
): void {
  if (node.type !== 'VariableDeclarator' || !isEstreeNode(node.init)) {
    return
  }
  const obj = unwrapTypeWrapper(node.init)
  if (obj.type !== 'ObjectExpression' || !Array.isArray(obj.properties)) {
    return
  }
  const props = obj.properties.filter(isEstreeNode)
  if (props.length < 2 || props.some((p) => p.type !== 'Property')) {
    return
  }
  const slices = props.map((p) => sourceText.slice(p.start, p.end))
  for (let idx = 0; idx < props.length; idx += 1) {
    const target = props[idx]
    if (target === undefined) {
      continue
    }
    const kept = slices.filter((_, j) => j !== idx)
    pushSite(
      sym,
      'PolicyTableEntryDeletion',
      obj.start,
      obj.end,
      slices[idx] ?? '',
      `{ ${kept.join(', ')} }`,
      target.start,
    )
  }
}

function propertyKeyName(prop: EstreeNode): string | undefined {
  if (prop.computed === true || !isEstreeNode(prop.key)) {
    return undefined
  }
  if (prop.key.type === 'Identifier' && typeof prop.key.name === 'string') {
    return prop.key.name
  }
  if (prop.key.type === 'Literal' && typeof prop.key.value === 'string') {
    return prop.key.value
  }
  return undefined
}

function collectObjectReturnDiscriminants(
  arg: EstreeNode,
  sym: string,
  sourceText: string,
  pushSite: PushSiteFn,
): void {
  if (!Array.isArray(arg.properties)) {
    return
  }
  for (const prop of arg.properties) {
    if (!isEstreeNode(prop) || prop.type !== 'Property' || !isEstreeNode(prop.value)) {
      continue
    }
    const keyName = propertyKeyName(prop)
    if (
      keyName !== undefined &&
      DISCRIMINANT_RETURN_KEYS.has(keyName) &&
      prop.value.type === 'Literal' &&
      typeof prop.value.value === 'string'
    ) {
      const orig = sourceText.slice(prop.value.start, prop.value.end)
      pushSite(
        sym,
        'ReturnValueMutation',
        prop.value.start,
        prop.value.end,
        `${keyName}: ${orig}`,
        "'__mutated__'",
      )
    }
  }
}

function collectReturnMutant(
  node: EstreeNode,
  sym: string,
  fnReturnsBoolean: boolean,
  sourceText: string,
  pushSite: PushSiteFn,
): void {
  if (!isEstreeNode(node.argument)) {
    return
  }
  const arg = node.argument
  if (arg.type === 'Literal' && typeof arg.value === 'string') {
    const orig = sourceText.slice(arg.start, arg.end)
    pushSite(
      sym,
      'ReturnValueMutation',
      arg.start,
      arg.end,
      orig,
      arg.value === '' ? "'__mutated__'" : "''",
    )
    return
  }
  if (arg.type === 'Literal' && typeof arg.value === 'number') {
    const orig = sourceText.slice(arg.start, arg.end)
    pushSite(sym, 'ReturnValueMutation', arg.start, arg.end, orig, arg.value === 0 ? '1' : '0')
    return
  }
  if (fnReturnsBoolean && arg.type === 'CallExpression') {
    const orig = sourceText.slice(arg.start, arg.end)
    pushSite(sym, 'ReturnValueMutation', arg.start, arg.end, orig, `!(${orig})`)
    return
  }
  if (arg.type === 'ObjectExpression') {
    collectObjectReturnDiscriminants(arg, sym, sourceText, pushSite)
  }
}

interface CollectContext {
  readonly sym: string
  readonly fnReturnsBoolean: boolean
  readonly inModuleScope: boolean
  readonly setArrayNodes: Set<EstreeNode>
  readonly sourceText: string
  readonly pushSite: PushSiteFn
}

function extractSetArrayArgument(node: EstreeNode): EstreeNode | undefined {
  if (
    node.type !== 'NewExpression' ||
    !isEstreeNode(node.callee) ||
    node.callee.type !== 'Identifier' ||
    node.callee.name !== 'Set' ||
    !Array.isArray(node.arguments)
  ) {
    return undefined
  }
  const first: unknown = node.arguments[0]
  return isEstreeNode(first) && first.type === 'ArrayExpression' ? first : undefined
}

function collectPolicyOrReturnMutant(node: EstreeNode, ctx: CollectContext): void {
  const setArr = extractSetArrayArgument(node)
  if (setArr !== undefined) {
    ctx.setArrayNodes.add(setArr)
    collectArrayDeletionMutants(setArr, 'SetEntryDeletion', ctx.sym, ctx.sourceText, ctx.pushSite)
    return
  }
  if (
    node.type === 'ArrayExpression' &&
    !ctx.setArrayNodes.has(node) &&
    isStringLiteralArray(node)
  ) {
    collectArrayDeletionMutants(
      node,
      'PolicyTableEntryDeletion',
      ctx.sym,
      ctx.sourceText,
      ctx.pushSite,
    )
    return
  }
  if (ctx.inModuleScope && node.type === 'VariableDeclarator') {
    collectModuleObjectPolicyMutants(node, ctx.sym, ctx.sourceText, ctx.pushSite)
    return
  }
  if (node.type === 'ReturnStatement') {
    collectReturnMutant(node, ctx.sym, ctx.fnReturnsBoolean, ctx.sourceText, ctx.pushSite)
  }
}

function collectNodeMutant(node: EstreeNode, ctx: CollectContext): void {
  if (node.type === 'Literal' && typeof node.value === 'boolean') {
    const orig = node.value ? 'true' : 'false'
    ctx.pushSite(
      ctx.sym,
      'BooleanLiteral',
      node.start,
      node.end,
      orig,
      node.value ? 'false' : 'true',
    )
    return
  }
  if (node.type === 'BinaryExpression' || node.type === 'LogicalExpression') {
    collectBinaryMutant(node, ctx.sym, ctx.sourceText, ctx.pushSite)
    return
  }
  if (node.type === 'UnaryExpression' && node.operator === '!' && isEstreeNode(node.argument)) {
    const argText = ctx.sourceText.slice(node.argument.start, node.argument.end)
    ctx.pushSite(ctx.sym, 'UnaryNegation', node.start, node.end, `!${argText}`, `(${argText})`)
    return
  }
  collectPolicyOrReturnMutant(node, ctx)
}

function isFunctionBoundary(node: EstreeNode): boolean {
  return (
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'MethodDefinition'
  )
}

function walkChildEstree(
  node: EstreeNode,
  sym: string,
  fnReturnsBoolean: boolean,
  inModuleScope: boolean,
  visit: (child: EstreeNode, s: string, retBool: boolean, modScope: boolean) => void,
): void {
  const childModScope = inModuleScope && !isFunctionBoundary(node)
  for (const [key, value] of Object.entries(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'typeAnnotation') {
      continue
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (isEstreeNode(item)) {
          visit(item, sym, fnReturnsBoolean, childModScope)
        }
      }
    } else if (isEstreeNode(value)) {
      visit(value, sym, fnReturnsBoolean, childModScope)
    }
  }
}

/** Deterministically enumerates AST mutation sites in a TypeScript file via native Oxc parser. */
export function enumerateAstMutants(
  file: string,
  sourceText: string,
  enabledOperators: ReadonlySet<string>,
): readonly AstMutantSite[] {
  const parsed = parseSync(file, sourceText)
  if (parsed.errors.length > 0) {
    return []
  }
  const sites: AstMutantSite[] = []
  const seenCount = new Map<string, number>()
  const setArrayNodes = new Set<EstreeNode>()

  const pushSite: PushSiteFn = (
    sym,
    operator,
    start,
    end,
    original,
    replacement,
    lineOffset = start,
  ) => {
    if (!enabledOperators.has(operator)) {
      return
    }
    const ctx = sourceText.slice(Math.max(0, start - 20), Math.min(sourceText.length, end + 20))
    const baseKey = `${file}::${sym}::${operator}::${sha256Short(`${original}=>${replacement}:${ctx}`)}`
    const ordinal = (seenCount.get(baseKey) ?? 0) + 1
    seenCount.set(baseKey, ordinal)
    const id = ordinal === 1 ? baseKey : `${baseKey}#${ordinal}`
    sites.push({
      id,
      file,
      operator,
      enclosingSymbol: sym,
      line: lineOfOffset(sourceText, lineOffset),
      start,
      end,
      original,
      replacement,
    })
  }

  const visit = (
    node: EstreeNode,
    currentSym: string,
    fnReturnsBoolean: boolean,
    inModuleScope: boolean,
  ): void => {
    if (isSkippedTypeNode(node)) {
      return
    }
    const sym = symbolNameForNode(node, currentSym)
    const retBool = functionReturnsBoolean(node, fnReturnsBoolean)
    collectNodeMutant(node, {
      sym,
      fnReturnsBoolean: retBool,
      inModuleScope,
      setArrayNodes,
      sourceText,
      pushSite,
    })
    walkChildEstree(node, sym, retBool, inModuleScope, visit)
  }

  visit(parsed.program as unknown as EstreeNode, '<module>', false, true)
  return sites
}

export function applyMutantSource(sourceText: string, site: AstMutantSite): string {
  return `${sourceText.slice(0, site.start)}${site.replacement}${sourceText.slice(site.end)}`
}

/**
 * Honestly separates assertion kills, runtime crashes, survivors, timeouts, and inconclusive runs.
 * Crashes are never folded into assertion kills.
 */
export function classifyVerdictStatus(verdict: Verdict): AstMutantStatus {
  switch (verdict.kind) {
    case 'killed':
      return 'killed'
    case 'crashed':
      return 'crashed'
    case 'survived':
      return 'survived'
    case 'inconclusive':
      return verdict.reason === 'timed out' || verdict.reason === 'a test timed out'
        ? 'timeout'
        : 'inconclusive'
  }
}

function loadCache(rootDir: string): Record<string, AstMutantOutcome> {
  const cacheFile = resolve(rootDir, '.verifiability-cache', `${CACHE_SCHEMA_VERSION}.json`)
  if (!existsSync(cacheFile)) {
    return {}
  }
  try {
    return JSON.parse(readFileSync(cacheFile, 'utf8')) as Record<string, AstMutantOutcome>
  } catch {
    return {}
  }
}

function saveCache(rootDir: string, cache: Record<string, AstMutantOutcome>): void {
  const cacheDir = resolve(rootDir, '.verifiability-cache')
  mkdirSync(cacheDir, { recursive: true })
  writeFileSync(
    resolve(cacheDir, `${CACHE_SCHEMA_VERSION}.json`),
    `${JSON.stringify(cache, null, 2)}\n`,
  )
}

function isUsableCachedOutcome(entry: AstMutantOutcome | undefined): entry is AstMutantOutcome {
  return entry !== undefined && VALID_MUTANT_STATUSES.has(entry.status)
}

function packageConfigFilesFor(kernelFile: string, rootDir: string): readonly string[] {
  const pkgDir = packageDirOf(kernelFile)
  if (pkgDir === undefined) {
    return []
  }
  return [`${pkgDir}/package.json`, `${pkgDir}/tsconfig.json`].filter((rel) =>
    existsSync(resolve(rootDir, rel)),
  )
}

function collectGraphEdgeProblem(
  kernel: Tier0KernelSpec,
  kernelTests: readonly string[],
  graph: ValueDependencyGraph,
): string | undefined {
  const kernelClosure = graph.getValueClosure(kernel.file)
  if (
    kernelClosure.missingFiles.length > 0 ||
    kernelClosure.parseErrors.length > 0 ||
    kernelClosure.unresolved.length > 0
  ) {
    return `unresolved or unparseable dependency in kernel "${kernel.file}"`
  }
  for (const testFile of kernelTests) {
    const testClosure = graph.getValueClosure(testFile)
    if (
      testClosure.missingFiles.length > 0 ||
      testClosure.parseErrors.length > 0 ||
      testClosure.unresolved.some((edge) => edge.kind !== 'external')
    ) {
      return `unresolved or unparseable local dependency in test "${testFile}"`
    }
  }
  return undefined
}

/**
 * Computes a deterministic cache salt across the operator version, global runner/toolchain files
 * (`vite.config.ts`, `pnpm-lock.yaml`, `package.json`, `scripts/test-locale.ts`,
 * `scripts/mutation-runner.ts`, etc.), the kernel's transitive value-import closure, and the
 * transitive value-import closure of every per-package test file using one shared dependency graph.
 */
export function computeKernelCacheSalt(
  kernel: Tier0KernelSpec,
  kernelTests: readonly string[],
  operatorVersion: string,
  rootDir = ROOT,
  graph = createValueDependencyGraph(rootDir),
): string {
  const hash = createHash('sha256')
    .update(CACHE_SCHEMA_VERSION)
    .update('\0')
    .update(operatorVersion)
  const deps = new Set<string>()
  for (const globalFile of GLOBAL_MUTATION_INPUT_FILES) {
    if (existsSync(resolve(rootDir, globalFile))) {
      deps.add(globalFile)
    }
  }
  for (const pkgFile of packageConfigFilesFor(kernel.file, rootDir)) {
    deps.add(pkgFile)
  }
  for (const dep of graph.getValueClosure(kernel.file).files) {
    deps.add(dep)
  }
  for (const testFile of kernelTests) {
    for (const dep of graph.getValueClosure(testFile).files) {
      deps.add(dep)
    }
  }
  for (const relPath of [...deps].sort((a, b) => a.localeCompare(b))) {
    hash.update('\0')
    hash.update(relPath)
    hash.update('\0')
    hash.update(readFileSync(resolve(rootDir, relPath), 'utf8'))
  }
  return hash.digest('hex').slice(0, 16)
}

function buildOutcomeFromVerdict(site: AstMutantSite, verdict: Verdict): AstMutantOutcome {
  const status = classifyVerdictStatus(verdict)
  return {
    id: site.id,
    operator: site.operator,
    line: site.line,
    enclosingSymbol: site.enclosingSymbol,
    original: site.original,
    replacement: site.replacement,
    status,
    ...(verdict.kind === 'killed' || verdict.kind === 'crashed' ? { killedBy: verdict.by } : {}),
    ...(verdict.kind === 'crashed' ? { crashDetail: verdict.detail } : {}),
  }
}

function makeStaticOutcome(site: AstMutantSite, status: 'compile-error'): AstMutantOutcome {
  return {
    id: site.id,
    operator: site.operator,
    line: site.line,
    enclosingSymbol: site.enclosingSymbol,
    original: site.original,
    replacement: site.replacement,
    status,
  }
}

/**
 * Evaluates a mutated kernel against its declared `kernelTests` without file-scheduling flakiness:
 * `--bail 1` stops on the first failing test file, which can report `'crashed'` when Vitest runs
 * a throwing integration test file (e.g. `grid.test.ts`) ahead of a direct assertion test file
 * (e.g. `reply.test.ts`). When the first run crashes and other declared `kernelTests` did not run,
 * evaluate each remaining declared test file so behavioral assertion kills are order-independent.
 */
export async function evaluateKernelTargets(
  kernelTests: readonly string[],
  runTargets: (targets: readonly string[]) => Promise<Verdict>,
): Promise<Verdict> {
  const initial = await runTargets(kernelTests)
  if (initial.kind !== 'crashed' || kernelTests.length <= 1) {
    return initial
  }
  const crashedFile = initial.by.split(' > ')[0]
  for (const testFile of kernelTests) {
    if (testFile === crashedFile) {
      continue
    }
    const next = await runTargets([testFile])
    if (next.kind === 'killed') {
      return next
    }
  }
  return initial
}

async function evaluateSingleSite(options: {
  readonly copy: string
  readonly absCopyPath: string
  readonly originalSource: string
  readonly kernel: Tier0KernelSpec
  readonly kernelTests: readonly string[]
  readonly site: AstMutantSite
  readonly salt: string
  readonly cache: Record<string, AstMutantOutcome>
  readonly noCache: boolean
  readonly fallbackDir: boolean
}): Promise<AstMutantOutcome> {
  const {
    copy,
    absCopyPath,
    originalSource,
    kernel,
    kernelTests,
    site,
    salt,
    cache,
    noCache,
    fallbackDir,
  } = options
  const cacheKey = `${salt}:${site.id}`
  const cached = noCache ? undefined : cache[cacheKey]
  if (isUsableCachedOutcome(cached)) {
    return cached
  }
  const mutated = applyMutantSource(originalSource, site)
  if (parseSync(kernel.file, mutated).errors.length > 0) {
    const outcome = makeStaticOutcome(site, 'compile-error')
    cache[cacheKey] = outcome
    return outcome
  }
  writeFileSync(absCopyPath, mutated)
  const runTargets = (targets: readonly string[]) =>
    runVitestTargetsAsync(copy, targets, {
      timeoutMs: MUTANT_TIMEOUT_MS,
      singleWorker: true,
    })
  let verdict = await evaluateKernelTargets(kernelTests, runTargets)
  if (fallbackDir && verdict.kind === 'survived') {
    const pkgDir = packageDirOf(kernel.file)
    const fallbackTarget = pkgDir !== undefined ? `${pkgDir}/src` : dirname(kernel.file)
    verdict = await runTargets([fallbackTarget])
  }
  writeFileSync(absCopyPath, originalSource)
  const outcome = buildOutcomeFromVerdict(site, verdict)
  if (outcome.status !== 'inconclusive' && outcome.status !== 'timeout') {
    cache[cacheKey] = outcome
  }
  return outcome
}

async function evaluateKernelSites(options: {
  readonly copies: readonly string[]
  readonly kernel: Tier0KernelSpec
  readonly kernelTests: readonly string[]
  readonly sites: readonly AstMutantSite[]
  readonly salt: string
  readonly cache: Record<string, AstMutantOutcome>
  readonly noCache: boolean
  readonly fallbackDir: boolean
}): Promise<readonly AstMutantOutcome[]> {
  const { copies, kernel, kernelTests, sites, salt, cache, noCache, fallbackDir } = options
  const results: (AstMutantOutcome | undefined)[] = Array.from(
    { length: sites.length },
    () => undefined,
  )
  let cursor = 0

  const worker = async (copy: string): Promise<void> => {
    const absCopyPath = join(copy, kernel.file)
    const originalSource = readFileSync(absCopyPath, 'utf8')
    while (true) {
      const idx = cursor
      cursor += 1
      if (idx >= sites.length) {
        return
      }
      const site = sites[idx]
      if (site === undefined) {
        return
      }
      results[idx] = await evaluateSingleSite({
        copy,
        absCopyPath,
        originalSource,
        kernel,
        kernelTests,
        site,
        salt,
        cache,
        noCache,
        fallbackDir,
      })
    }
  }

  await Promise.all(copies.map((copy) => worker(copy)))
  return results.filter((item): item is AstMutantOutcome => item !== undefined)
}

export function computeRatePct(count: number, total: number): number {
  return total === 0 ? 100 : Number(((count / total) * 100).toFixed(2))
}

export function summarizeKernel(
  file: string,
  outcomes: readonly AstMutantOutcome[],
): {
  readonly summary: KernelRatchetSummary
  readonly survivors: readonly AstMutantOutcome[]
  readonly crashes: readonly AstMutantOutcome[]
  readonly compileErrors: readonly AstMutantOutcome[]
} {
  const killed = outcomes.filter((o) => o.status === 'killed').length
  const crashed = outcomes.filter((o) => o.status === 'crashed').length
  const compileError = outcomes.filter((o) => o.status === 'compile-error').length
  const survived = outcomes.filter((o) => o.status === 'survived').length
  const timeout = outcomes.filter((o) => o.status === 'timeout').length
  const inconclusive = outcomes.filter((o) => o.status === 'inconclusive').length
  const total = outcomes.length
  const killedPct = computeRatePct(killed, total)
  const caughtPct = computeRatePct(killed + crashed, total)
  return {
    summary: {
      file,
      total,
      killed,
      crashed,
      compileError,
      survived,
      timeout,
      inconclusive,
      killedPct,
      caughtPct,
      maxSurvivedCeiling: survived,
      maxCrashedCeiling: crashed,
    },
    survivors: outcomes.filter(
      (o) => o.status === 'survived' || o.status === 'timeout' || o.status === 'inconclusive',
    ),
    crashes: outcomes.filter((o) => o.status === 'crashed'),
    compileErrors: outcomes.filter((o) => o.status === 'compile-error'),
  }
}

export interface ChangedKernelSelection {
  readonly kernels: readonly Tier0KernelSpec[]
  readonly coldSweep: boolean
  readonly reason?: string | undefined
}

function kernelTouchesChangedSet(
  kernel: Tier0KernelSpec,
  kernelTests: readonly string[],
  changed: ReadonlySet<string>,
  rootDir: string,
  graph: ValueDependencyGraph,
): boolean {
  for (const pkgFile of packageConfigFilesFor(kernel.file, rootDir)) {
    if (changed.has(pkgFile)) {
      return true
    }
  }
  for (const dep of graph.getValueClosure(kernel.file).files) {
    if (changed.has(dep)) {
      return true
    }
  }
  for (const testFile of kernelTests) {
    for (const dep of graph.getValueClosure(testFile).files) {
      if (changed.has(dep)) {
        return true
      }
    }
  }
  return false
}

/**
 * Selects which Tier-0 kernels are impacted by a set of changed repo-relative paths using the
 * shared `ValueDependencyGraph`, failing closed to a full cold sweep on global toolchain/config
 * changes or unknown/unresolved dependency graph edges.
 */
export function selectChangedKernelsWithReason(
  allKernels: readonly Tier0KernelSpec[],
  changedFiles: readonly string[] | undefined,
  rootDir = ROOT,
  graph = createValueDependencyGraph(rootDir),
): ChangedKernelSelection {
  if (changedFiles === undefined) {
    return { kernels: allKernels, coldSweep: true, reason: 'git diff range unavailable' }
  }
  const changed = new Set(changedFiles)
  for (const trigger of GLOBAL_MUTATION_INPUT_SET) {
    if (changed.has(trigger)) {
      return {
        kernels: allKernels,
        coldSweep: true,
        reason: `global mutation input changed (${trigger})`,
      }
    }
  }
  const testsByKernel = new Map<string, readonly string[]>()
  for (const kernel of allKernels) {
    const kernelTests = resolveKernelTestFiles(kernel, rootDir)
    testsByKernel.set(kernel.file, kernelTests)
    const graphProblem = collectGraphEdgeProblem(kernel, kernelTests, graph)
    if (graphProblem !== undefined) {
      return { kernels: allKernels, coldSweep: true, reason: graphProblem }
    }
  }
  const kernels = allKernels.filter((kernel) =>
    kernelTouchesChangedSet(kernel, testsByKernel.get(kernel.file) ?? [], changed, rootDir, graph),
  )
  return { kernels, coldSweep: false }
}

/**
 * Selects which Tier-0 kernels are impacted by a set of changed repo-relative paths using each
 * kernel's transitive value-import closure and its per-package test closure.
 */
export function selectChangedKernels(
  allKernels: readonly Tier0KernelSpec[],
  changedFiles: readonly string[],
  rootDir = ROOT,
  graph = createValueDependencyGraph(rootDir),
): readonly Tier0KernelSpec[] {
  return selectChangedKernelsWithReason(allKernels, changedFiles, rootDir, graph).kernels
}

function selectTargetKernels(
  allKernels: readonly Tier0KernelSpec[],
  options: AstMutateRunOptions,
  rootDir: string,
  graph: ValueDependencyGraph,
): {
  readonly mode: 'all' | 'changed' | 'file'
  readonly kernels: readonly Tier0KernelSpec[]
  readonly coldSweep: boolean
  readonly reason?: string | undefined
} {
  if (options.file !== undefined) {
    const target = options.file
    return {
      mode: 'file',
      kernels: allKernels.filter((k) => k.file === target || k.file.endsWith(target)),
      coldSweep: options.noCache === true,
      reason: options.noCache === true ? 'explicit --no-cache' : undefined,
    }
  }
  if (options.changed === true) {
    let changedFiles: readonly string[] | undefined
    try {
      changedFiles = listChangedFiles(rootDir, options.baseRef)
    } catch (caught: unknown) {
      const reason = caught instanceof Error ? caught.message : 'failed to determine git diff range'
      return { mode: 'changed', kernels: allKernels, coldSweep: true, reason }
    }
    const selection = selectChangedKernelsWithReason(allKernels, changedFiles, rootDir, graph)
    return {
      mode: 'changed',
      kernels: selection.kernels,
      coldSweep: selection.coldSweep || options.noCache === true,
      reason: selection.reason ?? (options.noCache === true ? 'explicit --no-cache' : undefined),
    }
  }
  return {
    mode: 'all',
    kernels: allKernels,
    coldSweep: options.noCache === true,
    reason: options.noCache === true ? 'explicit --no-cache' : undefined,
  }
}

function resolveJobCount(requestedJobs: number | undefined, uncachedCount: number): number {
  if (requestedJobs !== undefined && Number.isFinite(requestedJobs) && requestedJobs >= 1) {
    return Math.min(Math.trunc(requestedJobs), 8)
  }
  if (uncachedCount <= 4) {
    return 1
  }
  return Math.min(4, Math.max(1, availableParallelism()))
}

function resolveCachedOutcomes(
  sites: readonly AstMutantSite[],
  salt: string,
  cache: Record<string, AstMutantOutcome>,
): readonly AstMutantOutcome[] {
  const outcomes: AstMutantOutcome[] = []
  for (const site of sites) {
    const cached = cache[`${salt}:${site.id}`]
    if (isUsableCachedOutcome(cached)) {
      outcomes.push(cached)
    }
  }
  return outcomes
}

export function collectKernelRegressions(
  summary: KernelRatchetSummary,
  prev: KernelRatchetSummary | undefined,
): readonly string[] {
  const issues: string[] = []
  if (summary.compileError > 0) {
    issues.push(
      `${summary.file}: ${summary.compileError} compile-error mutant(s) (broken AST operator output)`,
    )
  }
  if (summary.inconclusive > 0 || summary.timeout > 0) {
    issues.push(
      `${summary.file}: unresolved non-deterministic outcomes (${summary.timeout} timeout, ${summary.inconclusive} inconclusive)`,
    )
  }
  if (prev !== undefined && summary.survived > prev.maxSurvivedCeiling) {
    issues.push(
      `${summary.file}: survived count regressed (${summary.survived} > ceiling ${prev.maxSurvivedCeiling})`,
    )
  }
  if (prev !== undefined && summary.crashed > prev.maxCrashedCeiling) {
    issues.push(
      `${summary.file}: crashed count regressed (${summary.crashed} > crash ceiling ${prev.maxCrashedCeiling})`,
    )
  }
  return issues
}

/**
 * Merges newly measured kernel summaries into the committed ratchet baseline while strictly
 * enforcing monotonically non-increasing survived and crashed ceilings (refusing silent ceiling
 * increases even under `--update-baseline`).
 */
export function mergeBaselineSummaries(
  baselineByFile: ReadonlyMap<string, KernelRatchetSummary>,
  summaries: readonly KernelRatchetSummary[],
  operatorVersion: string,
): {
  readonly baseline: RatchetBaselineFile
  readonly regressions: readonly string[]
} {
  const regressions: string[] = []
  const merged = new Map(baselineByFile)
  for (const summary of summaries) {
    const prev = baselineByFile.get(summary.file)
    regressions.push(...collectKernelRegressions(summary, prev))
    merged.set(summary.file, {
      ...summary,
      maxSurvivedCeiling:
        prev !== undefined ? Math.min(prev.maxSurvivedCeiling, summary.survived) : summary.survived,
      maxCrashedCeiling:
        prev !== undefined ? Math.min(prev.maxCrashedCeiling, summary.crashed) : summary.crashed,
    })
  }
  return {
    baseline: {
      version: 3,
      operatorVersion,
      kernels: [...merged.values()].sort((a, b) => a.file.localeCompare(b.file)),
    },
    regressions,
  }
}

function writeBaseline(rootDir: string, baseline: RatchetBaselineFile, silent: boolean): void {
  const baselinePath = resolve(rootDir, 'docs/verifiability/ratchet-baseline.json')
  writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`)
  if (!silent) {
    process.stdout.write(`Updated plain-text ratchet baseline: ${baselinePath}\n`)
  }
}

function formatSurvivorTag(status: AstMutantStatus): string {
  if (status === 'inconclusive') {
    return 'INCONCLUSIVE'
  }
  if (status === 'timeout') {
    return 'TIMEOUT'
  }
  return 'SURVIVOR'
}

function printKernelReport(
  summary: KernelRatchetSummary,
  survivors: readonly AstMutantOutcome[],
  crashes: readonly AstMutantOutcome[],
  compileErrors: readonly AstMutantOutcome[],
  showCrashes: boolean,
): void {
  process.stdout.write(
    `${summary.file}: ${summary.killedPct}% killed (${summary.killed} killed, ${summary.crashed} crashed [${summary.caughtPct}% caught], ${summary.compileError} compile-err, ${summary.survived} survived, ${summary.timeout} timeout, ${summary.inconclusive} inconclusive / ${summary.total} total)\n`,
  )
  for (const e of compileErrors) {
    process.stdout.write(
      `  COMPILE-ERR [${e.id}] L${e.line} (${e.enclosingSymbol}): ${e.original} -> ${e.replacement}\n`,
    )
  }
  for (const s of survivors) {
    const tag = formatSurvivorTag(s.status)
    process.stdout.write(
      `  ${tag} [${s.id}] L${s.line} (${s.enclosingSymbol}): ${s.original} -> ${s.replacement}\n`,
    )
  }
  if (showCrashes) {
    for (const c of crashes) {
      process.stdout.write(
        `  CRASHED [${c.id}] L${c.line} (${c.enclosingSymbol}): ${c.original} -> ${c.replacement} (${c.crashDetail ?? 'runtime error'})\n`,
      )
    }
  }
}

function listSelectedKernels(
  rootDir: string,
  selected: readonly Tier0KernelSpec[],
  enabledOps: ReadonlySet<string>,
): void {
  let totalSites = 0
  for (const kernel of selected) {
    const src = readFileSync(resolve(rootDir, kernel.file), 'utf8')
    const sites = enumerateAstMutants(kernel.file, src, enabledOps)
    totalSites += sites.length
    process.stdout.write(`${kernel.file}: ${sites.length} AST mutant site(s)\n`)
  }
  process.stdout.write(`Total Tier-0 AST mutant sites: ${totalSites}\n`)
}

function normalizeLegacyBaselineEntry(
  entry: Partial<KernelRatchetSummary> & { readonly file: string },
): KernelRatchetSummary {
  const total = entry.total ?? 0
  const killed = entry.killed ?? 0
  const crashed = entry.crashed ?? 0
  const compileError = entry.compileError ?? 0
  const survived = entry.survived ?? 0
  const timeout = entry.timeout ?? 0
  const inconclusive = entry.inconclusive ?? 0
  return {
    file: entry.file,
    total,
    killed,
    crashed,
    compileError,
    survived,
    timeout,
    inconclusive,
    killedPct: entry.killedPct ?? computeRatePct(killed, total),
    caughtPct: entry.caughtPct ?? computeRatePct(killed + crashed, total),
    maxSurvivedCeiling: entry.maxSurvivedCeiling ?? survived,
    maxCrashedCeiling: entry.maxCrashedCeiling ?? crashed,
  }
}

function loadBaselineMap(rootDir: string): ReadonlyMap<string, KernelRatchetSummary> {
  const baselinePath = resolve(rootDir, 'docs/verifiability/ratchet-baseline.json')
  if (!existsSync(baselinePath)) {
    return new Map()
  }
  const existing = JSON.parse(readFileSync(baselinePath, 'utf8')) as {
    readonly kernels?: readonly (Partial<KernelRatchetSummary> & { readonly file: string })[]
  }
  return new Map(
    (existing.kernels ?? []).map((entry) => [entry.file, normalizeLegacyBaselineEntry(entry)]),
  )
}

interface PreparedKernelRun {
  readonly kernel: Tier0KernelSpec
  readonly kernelTests: readonly string[]
  readonly sites: readonly AstMutantSite[]
  readonly salt: string
  readonly uncached: number
}

async function runPreparedKernels(options: {
  readonly rootDir: string
  readonly prepared: readonly PreparedKernelRun[]
  readonly copies: readonly string[]
  readonly cache: Record<string, AstMutantOutcome>
  readonly baselineByFile: ReadonlyMap<string, KernelRatchetSummary>
  readonly noCache: boolean
  readonly fallbackDir: boolean
  readonly showCrashes: boolean
  readonly silent: boolean
}): Promise<{
  readonly summaries: readonly KernelRatchetSummary[]
  readonly regressions: readonly string[]
}> {
  const summaries: KernelRatchetSummary[] = []
  const regressions: string[] = []
  const preflightChecked = new Set<string>()
  for (const item of options.prepared) {
    if (item.uncached > 0 && options.copies[0] !== undefined) {
      const preflightKey = [...item.kernelTests].sort((a, b) => a.localeCompare(b)).join('\0')
      if (!preflightChecked.has(preflightKey)) {
        await verifyCleanBaselineAsync(options.copies[0], item.kernelTests)
        preflightChecked.add(preflightKey)
      }
    }
    const outcomes =
      item.uncached === 0 || options.copies.length === 0
        ? resolveCachedOutcomes(item.sites, item.salt, options.cache)
        : await evaluateKernelSites({
            copies: options.copies,
            kernel: item.kernel,
            kernelTests: item.kernelTests,
            sites: item.sites,
            salt: item.salt,
            cache: options.cache,
            noCache: options.noCache,
            fallbackDir: options.fallbackDir,
          })
    saveCache(options.rootDir, options.cache)
    const { summary, survivors, crashes, compileErrors } = summarizeKernel(
      item.kernel.file,
      outcomes,
    )
    summaries.push(summary)
    if (!options.silent) {
      printKernelReport(summary, survivors, crashes, compileErrors, options.showCrashes)
    }
    regressions.push(
      ...collectKernelRegressions(summary, options.baselineByFile.get(item.kernel.file)),
    )
  }
  return { summaries, regressions }
}

/**
 * Programmatic Tier-0 AST mutation runner returning structured live verdicts directly to callers
 * such as `scripts/th3-qualify.ts` without re-reading committed baseline JSON.
 */
export async function runAstMutation(
  options: AstMutateRunOptions = {},
): Promise<AstMutateRunReport> {
  const rootDir = options.rootDir ?? ROOT
  const silent = options.silent === true
  const manifest = loadTier0Manifest(rootDir)
  const enabledOps = new Set(manifest.operators)
  const graph = createValueDependencyGraph(rootDir)
  const selection = selectTargetKernels(manifest.kernels, options, rootDir, graph)
  const effectiveNoCache = options.noCache === true || selection.coldSweep

  if (selection.kernels.length === 0) {
    if (!silent) {
      process.stdout.write('No Tier-0 kernels selected for AST mutation check.\n')
    }
    return {
      mode: selection.mode,
      coldSweep: effectiveNoCache,
      coldSweepReason: selection.reason,
      selectedKernels: [],
      totalManifestKernels: manifest.kernels.length,
      summaries: [],
      regressions: [],
      ok: true,
    }
  }

  const cache = loadCache(rootDir)
  const prepared: PreparedKernelRun[] = selection.kernels.map((kernel) => {
    const src = readFileSync(resolve(rootDir, kernel.file), 'utf8')
    const kernelTests = resolveKernelTestFiles(kernel, rootDir)
    const sites = enumerateAstMutants(kernel.file, src, enabledOps)
    const salt = computeKernelCacheSalt(
      kernel,
      kernelTests,
      manifest.operatorVersion,
      rootDir,
      graph,
    )
    const uncached = sites.filter(
      (site) => effectiveNoCache || !isUsableCachedOutcome(cache[`${salt}:${site.id}`]),
    ).length
    return { kernel, kernelTests, sites, salt, uncached }
  })
  const totalUncached = prepared.reduce((acc, item) => acc + item.uncached, 0)
  const jobCount = totalUncached === 0 ? 0 : resolveJobCount(options.jobs, totalUncached)
  const copies = Array.from({ length: jobCount }, () =>
    copyWorkspaceForMutants(rootDir, 'e1-pages-ast-mut-'),
  )
  const baselineByFile = loadBaselineMap(rootDir)

  let result: {
    readonly summaries: readonly KernelRatchetSummary[]
    readonly regressions: readonly string[]
  }
  try {
    result = await runPreparedKernels({
      rootDir,
      prepared,
      copies,
      cache,
      baselineByFile,
      noCache: effectiveNoCache,
      fallbackDir: options.fallbackDir === true,
      showCrashes: options.showCrashes === true,
      silent,
    })
  } finally {
    for (const copy of copies) {
      removeWorkspaceCopy(rootDir, copy)
    }
  }

  if (options.updateBaseline === true) {
    const merged = mergeBaselineSummaries(
      baselineByFile,
      result.summaries,
      manifest.operatorVersion,
    )
    if (merged.regressions.length === 0) {
      writeBaseline(rootDir, merged.baseline, silent)
    }
    return {
      mode: selection.mode,
      coldSweep: effectiveNoCache,
      coldSweepReason: selection.reason,
      selectedKernels: selection.kernels.map((k) => k.file),
      totalManifestKernels: manifest.kernels.length,
      summaries: result.summaries,
      regressions: merged.regressions,
      ok: merged.regressions.length === 0,
    }
  }

  return {
    mode: selection.mode,
    coldSweep: effectiveNoCache,
    coldSweepReason: selection.reason,
    selectedKernels: selection.kernels.map((k) => k.file),
    totalManifestKernels: manifest.kernels.length,
    summaries: result.summaries,
    regressions: result.regressions,
    ok: result.regressions.length === 0,
  }
}

function parseCliArgs(args: readonly string[]): AstMutateRunOptions & { readonly list: boolean } {
  const fileFlag = args.find((arg) => arg.startsWith('--file='))
  const baseFlag = args.find((arg) => arg.startsWith('--base='))
  const jobsFlag = args.find((arg) => arg.startsWith('--jobs='))
  const jobs =
    jobsFlag !== undefined ? Number.parseInt(jobsFlag.slice('--jobs='.length), 10) : undefined
  return {
    list: args.includes('--list'),
    file: fileFlag?.slice('--file='.length),
    changed: args.includes('--changed'),
    baseRef: baseFlag?.slice('--base='.length),
    updateBaseline: args.includes('--update-baseline'),
    fallbackDir: args.includes('--fallback-dir') || args.includes('--fallback-package'),
    noCache: args.includes('--no-cache') || args.includes('--cold'),
    showCrashes: args.includes('--show-crashes'),
    jobs: jobs !== undefined && Number.isFinite(jobs) ? jobs : undefined,
  }
}

async function main(): Promise<void> {
  const parsed = parseCliArgs(process.argv.slice(2))
  if (parsed.list) {
    const manifest = loadTier0Manifest(ROOT)
    const graph = createValueDependencyGraph(ROOT)
    const selection = selectTargetKernels(manifest.kernels, parsed, ROOT, graph)
    listSelectedKernels(ROOT, selection.kernels, new Set(manifest.operators))
    return
  }
  const report = await runAstMutation(parsed)
  if (!report.ok) {
    const header = parsed.updateBaseline
      ? '\nRefusing to update ratchet baseline due to regressions:'
      : '\nTier-0 AST mutation ratchet regressions:'
    process.stderr.write(`${header}\n${report.regressions.join('\n')}\n`)
    process.exitCode = 1
  }
}

if (import.meta.main) {
  main().catch((caught: unknown) => {
    const detail = caught instanceof Error ? (caught.stack ?? caught.message) : String(caught)
    process.stderr.write(`${detail}\n`)
    process.exit(1)
  })
}
