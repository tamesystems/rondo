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
  computeTransitiveValueClosure,
  loadTier0Manifest,
  packageDirOf,
  resolveKernelTestFiles,
  type Tier0KernelSpec,
} from './tier0-purity.ts'

// Native Oxc AST Mutation Engine (`oxc-ast-v2`) + Plain-Text Ratchet
// (`docs/verifiability/ratchet-baseline.json`).
// Inspired by `mizchi/mutator` (Oxc AST instrumentation, diff-driven scoping, local verdict cache
// in `.verifiability-cache/`) and SQLite's TH3 qualification model.

const ROOT = resolve('.')
const BASELINE_PATH = resolve(ROOT, 'docs/verifiability/ratchet-baseline.json')
const Z3_PROOFS_PATH = resolve(ROOT, 'docs/verifiability/z3-proofs.json')
const CACHE_DIR = resolve(ROOT, '.verifiability-cache')
const CACHE_SCHEMA_VERSION = 'ast-mutants-v2'
const CACHE_FILE = resolve(CACHE_DIR, `${CACHE_SCHEMA_VERSION}.json`)
const MUTANT_TIMEOUT_MS = 60_000

const TOOLING_TRIGGER_FILES = new Set([
  'docs/verifiability/tier0-manifest.json',
  'docs/verifiability/z3-proofs.json',
  'scripts/ast-mutate.ts',
  'scripts/mutation-runner.ts',
  'scripts/tier0-purity.ts',
])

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
  | 'equivalent-with-proof'
  | 'compile-error'
  | 'timeout'
  | 'inconclusive'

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
  readonly proofId?: string | undefined
}

export interface KernelRatchetSummary {
  readonly file: string
  readonly total: number
  readonly killed: number
  readonly crashed: number
  readonly equivalentWithProof: number
  readonly compileError: number
  readonly survived: number
  readonly timeout: number
  readonly inconclusive: number
  readonly resolvedPct: number
  readonly maxSurvivedCeiling: number
}

export interface RatchetBaselineFile {
  readonly version: 2
  readonly operatorVersion: string
  readonly kernels: readonly KernelRatchetSummary[]
}

interface Z3EquivalenceProofEntry {
  readonly mutantId: string
  readonly proofId: string
  readonly domain: string
  readonly rationale: string
}

interface Z3ProofsFile {
  readonly equivalenceProofs?: readonly Z3EquivalenceProofEntry[] | undefined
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

function loadCache(): Record<string, AstMutantOutcome> {
  if (!existsSync(CACHE_FILE)) {
    return {}
  }
  try {
    return JSON.parse(readFileSync(CACHE_FILE, 'utf8')) as Record<string, AstMutantOutcome>
  } catch {
    return {}
  }
}

function saveCache(cache: Record<string, AstMutantOutcome>): void {
  mkdirSync(CACHE_DIR, { recursive: true })
  writeFileSync(CACHE_FILE, `${JSON.stringify(cache, null, 2)}\n`)
}

function loadEquivalenceProofs(): ReadonlyMap<string, Z3EquivalenceProofEntry> {
  const map = new Map<string, Z3EquivalenceProofEntry>()
  if (!existsSync(Z3_PROOFS_PATH)) {
    return map
  }
  const parsed = JSON.parse(readFileSync(Z3_PROOFS_PATH, 'utf8')) as Z3ProofsFile
  for (const entry of parsed.equivalenceProofs ?? []) {
    map.set(entry.mutantId, entry)
  }
  return map
}

/**
 * Computes a deterministic cache salt across the operator version, the kernel's entire transitive
 * value-import closure, and the transitive value-import closure of every per-package test file.
 */
export function computeKernelCacheSalt(
  kernel: Tier0KernelSpec,
  kernelTests: readonly string[],
  operatorVersion: string,
  rootDir = ROOT,
): string {
  const hash = createHash('sha256')
    .update(CACHE_SCHEMA_VERSION)
    .update('\0')
    .update(operatorVersion)
  const deps = new Set<string>()
  for (const dep of computeTransitiveValueClosure(kernel.file, rootDir)) {
    deps.add(dep)
  }
  for (const testFile of kernelTests) {
    for (const dep of computeTransitiveValueClosure(testFile, rootDir)) {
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

function makeStaticOutcome(
  site: AstMutantSite,
  status: 'equivalent-with-proof' | 'compile-error',
  proofId?: string,
): AstMutantOutcome {
  return {
    id: site.id,
    operator: site.operator,
    line: site.line,
    enclosingSymbol: site.enclosingSymbol,
    original: site.original,
    replacement: site.replacement,
    status,
    ...(proofId !== undefined ? { proofId } : {}),
  }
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
  readonly proofs: ReadonlyMap<string, Z3EquivalenceProofEntry>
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
    proofs,
    fallbackDir,
  } = options
  const proof = proofs.get(site.id)
  if (proof !== undefined) {
    return makeStaticOutcome(site, 'equivalent-with-proof', proof.proofId)
  }
  const cacheKey = `${salt}:${site.id}`
  const cached = noCache ? undefined : cache[cacheKey]
  if (cached !== undefined) {
    return cached
  }
  const mutated = applyMutantSource(originalSource, site)
  if (parseSync(kernel.file, mutated).errors.length > 0) {
    const outcome = makeStaticOutcome(site, 'compile-error')
    cache[cacheKey] = outcome
    return outcome
  }
  writeFileSync(absCopyPath, mutated)
  let verdict = await runVitestTargetsAsync(copy, kernelTests, {
    timeoutMs: MUTANT_TIMEOUT_MS,
    singleWorker: true,
  })
  if (fallbackDir && verdict.kind === 'survived') {
    const pkgDir = packageDirOf(kernel.file)
    const fallbackTarget = pkgDir !== undefined ? `${pkgDir}/src` : dirname(kernel.file)
    verdict = await runVitestTargetsAsync(copy, [fallbackTarget], {
      timeoutMs: MUTANT_TIMEOUT_MS,
      singleWorker: true,
    })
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
  readonly proofs: ReadonlyMap<string, Z3EquivalenceProofEntry>
  readonly fallbackDir: boolean
}): Promise<readonly AstMutantOutcome[]> {
  const { copies, kernel, kernelTests, sites, salt, cache, noCache, proofs, fallbackDir } = options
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
        proofs,
        fallbackDir,
      })
    }
  }

  await Promise.all(copies.map((copy) => worker(copy)))
  return results.filter((item): item is AstMutantOutcome => item !== undefined)
}

export function summarizeKernel(
  file: string,
  outcomes: readonly AstMutantOutcome[],
): {
  readonly summary: KernelRatchetSummary
  readonly survivors: readonly AstMutantOutcome[]
  readonly crashes: readonly AstMutantOutcome[]
} {
  const killed = outcomes.filter((o) => o.status === 'killed').length
  const crashed = outcomes.filter((o) => o.status === 'crashed').length
  const equivalentWithProof = outcomes.filter((o) => o.status === 'equivalent-with-proof').length
  const compileError = outcomes.filter((o) => o.status === 'compile-error').length
  const survived = outcomes.filter((o) => o.status === 'survived').length
  const timeout = outcomes.filter((o) => o.status === 'timeout').length
  const inconclusive = outcomes.filter((o) => o.status === 'inconclusive').length
  const total = outcomes.length
  const resolved = killed + crashed + equivalentWithProof + compileError
  const resolvedPct = total === 0 ? 100 : Number(((resolved / total) * 100).toFixed(2))
  return {
    summary: {
      file,
      total,
      killed,
      crashed,
      equivalentWithProof,
      compileError,
      survived,
      timeout,
      inconclusive,
      resolvedPct,
      maxSurvivedCeiling: survived,
    },
    survivors: outcomes.filter(
      (o) => o.status === 'survived' || o.status === 'timeout' || o.status === 'inconclusive',
    ),
    crashes: outcomes.filter((o) => o.status === 'crashed'),
  }
}

/**
 * Selects which Tier-0 kernels are impacted by a set of changed repo-relative paths using each
 * kernel's transitive value-import closure and its per-package test closure.
 */
export function selectChangedKernels(
  allKernels: readonly Tier0KernelSpec[],
  changedFiles: readonly string[],
  rootDir = ROOT,
): readonly Tier0KernelSpec[] {
  const changed = new Set(changedFiles)
  for (const trigger of TOOLING_TRIGGER_FILES) {
    if (changed.has(trigger)) {
      return allKernels
    }
  }
  return allKernels.filter((kernel) => {
    for (const dep of computeTransitiveValueClosure(kernel.file, rootDir)) {
      if (changed.has(dep)) {
        return true
      }
    }
    const tests = resolveKernelTestFiles(kernel, rootDir)
    for (const testFile of tests) {
      for (const dep of computeTransitiveValueClosure(testFile, rootDir)) {
        if (changed.has(dep)) {
          return true
        }
      }
    }
    return false
  })
}

function selectTargetKernels(
  allKernels: readonly Tier0KernelSpec[],
  args: readonly string[],
): readonly Tier0KernelSpec[] {
  const fileFlag = args.find((arg) => arg.startsWith('--file='))
  if (fileFlag !== undefined) {
    const target = fileFlag.slice('--file='.length)
    return allKernels.filter((k) => k.file === target || k.file.endsWith(target))
  }
  if (args.includes('--changed')) {
    const baseFlag = args.find((arg) => arg.startsWith('--base='))
    const baseRef = baseFlag?.slice('--base='.length)
    const changedFiles = listChangedFiles(ROOT, baseRef)
    if (changedFiles === undefined) {
      return allKernels
    }
    return selectChangedKernels(allKernels, changedFiles, ROOT)
  }
  return allKernels
}

function parseJobsArg(args: readonly string[], uncachedCount: number): number {
  const flag = args.find((arg) => arg.startsWith('--jobs='))
  if (flag !== undefined) {
    const parsed = Number.parseInt(flag.slice('--jobs='.length), 10)
    if (Number.isFinite(parsed) && parsed >= 1) {
      return Math.min(parsed, 8)
    }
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
  proofs: ReadonlyMap<string, Z3EquivalenceProofEntry>,
): readonly AstMutantOutcome[] {
  const outcomes: AstMutantOutcome[] = []
  for (const site of sites) {
    const proof = proofs.get(site.id)
    if (proof !== undefined) {
      outcomes.push({
        id: site.id,
        operator: site.operator,
        line: site.line,
        enclosingSymbol: site.enclosingSymbol,
        original: site.original,
        replacement: site.replacement,
        status: 'equivalent-with-proof',
        proofId: proof.proofId,
      })
      continue
    }
    const cached = cache[`${salt}:${site.id}`]
    if (cached !== undefined) {
      outcomes.push(cached)
    }
  }
  return outcomes
}

function writeBaseline(
  baselineByFile: ReadonlyMap<string, KernelRatchetSummary>,
  summaries: readonly KernelRatchetSummary[],
  operatorVersion: string,
): void {
  const merged = new Map(baselineByFile)
  for (const summary of summaries) {
    merged.set(summary.file, summary)
  }
  const nextBaseline: RatchetBaselineFile = {
    version: 2,
    operatorVersion,
    kernels: [...merged.values()].sort((a, b) => a.file.localeCompare(b.file)),
  }
  writeFileSync(BASELINE_PATH, `${JSON.stringify(nextBaseline, null, 2)}\n`)
  process.stdout.write(`Updated plain-text ratchet baseline: ${BASELINE_PATH}\n`)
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
  showCrashes: boolean,
): void {
  process.stdout.write(
    `${summary.file}: ${summary.resolvedPct}% resolved (${summary.killed} killed, ${summary.crashed} crashed, ${summary.equivalentWithProof} Z3-equiv, ${summary.compileError} compile-err, ${summary.survived} survived, ${summary.timeout} timeout, ${summary.inconclusive} inconclusive / ${summary.total} total)\n`,
  )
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
  selected: readonly Tier0KernelSpec[],
  enabledOps: ReadonlySet<string>,
): void {
  let totalSites = 0
  for (const kernel of selected) {
    const src = readFileSync(resolve(ROOT, kernel.file), 'utf8')
    const sites = enumerateAstMutants(kernel.file, src, enabledOps)
    totalSites += sites.length
    process.stdout.write(`${kernel.file}: ${sites.length} AST mutant site(s)\n`)
  }
  process.stdout.write(`Total Tier-0 AST mutant sites: ${totalSites}\n`)
}

function loadBaselineMap(): ReadonlyMap<string, KernelRatchetSummary> {
  if (!existsSync(BASELINE_PATH)) {
    return new Map()
  }
  const existing = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as RatchetBaselineFile
  return new Map((existing.kernels ?? []).map((entry) => [entry.file, entry]))
}

export function collectKernelRegressions(
  summary: KernelRatchetSummary,
  prev: KernelRatchetSummary | undefined,
): readonly string[] {
  const issues: string[] = []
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
  return issues
}

interface PreparedKernelRun {
  readonly kernel: Tier0KernelSpec
  readonly kernelTests: readonly string[]
  readonly sites: readonly AstMutantSite[]
  readonly salt: string
  readonly uncached: number
}

async function runPreparedKernels(options: {
  readonly prepared: readonly PreparedKernelRun[]
  readonly copies: readonly string[]
  readonly cache: Record<string, AstMutantOutcome>
  readonly proofs: ReadonlyMap<string, Z3EquivalenceProofEntry>
  readonly baselineByFile: ReadonlyMap<string, KernelRatchetSummary>
  readonly noCache: boolean
  readonly fallbackDir: boolean
  readonly showCrashes: boolean
  readonly updateBaseline: boolean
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
        ? resolveCachedOutcomes(item.sites, item.salt, options.cache, options.proofs)
        : await evaluateKernelSites({
            copies: options.copies,
            kernel: item.kernel,
            kernelTests: item.kernelTests,
            sites: item.sites,
            salt: item.salt,
            cache: options.cache,
            noCache: options.noCache,
            proofs: options.proofs,
            fallbackDir: options.fallbackDir,
          })
    saveCache(options.cache)
    const { summary, survivors, crashes } = summarizeKernel(item.kernel.file, outcomes)
    summaries.push(summary)
    printKernelReport(summary, survivors, crashes, options.showCrashes)
    if (!options.updateBaseline) {
      regressions.push(
        ...collectKernelRegressions(summary, options.baselineByFile.get(item.kernel.file)),
      )
    }
  }
  return { summaries, regressions }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const updateBaseline = args.includes('--update-baseline')
  const fallbackDir = args.includes('--fallback-dir') || args.includes('--fallback-package')
  const noCache = args.includes('--no-cache') || args.includes('--cold')
  const showCrashes = args.includes('--show-crashes')
  const manifest = loadTier0Manifest(ROOT)
  const enabledOps = new Set(manifest.operators)
  const selected = selectTargetKernels(manifest.kernels, args)

  if (args.includes('--list')) {
    listSelectedKernels(selected, enabledOps)
    return
  }
  if (selected.length === 0) {
    process.stdout.write('No Tier-0 kernels selected for AST mutation check.\n')
    return
  }

  const cache = loadCache()
  const proofs = loadEquivalenceProofs()
  const prepared: PreparedKernelRun[] = selected.map((kernel) => {
    const src = readFileSync(resolve(ROOT, kernel.file), 'utf8')
    const kernelTests = resolveKernelTestFiles(kernel, ROOT)
    const sites = enumerateAstMutants(kernel.file, src, enabledOps)
    const salt = computeKernelCacheSalt(kernel, kernelTests, manifest.operatorVersion, ROOT)
    const uncached = sites.filter(
      (site) => !proofs.has(site.id) && (noCache || cache[`${salt}:${site.id}`] === undefined),
    ).length
    return { kernel, kernelTests, sites, salt, uncached }
  })
  const totalUncached = prepared.reduce((acc, item) => acc + item.uncached, 0)
  const jobCount = totalUncached === 0 ? 0 : parseJobsArg(args, totalUncached)
  const copies = Array.from({ length: jobCount }, () =>
    copyWorkspaceForMutants(ROOT, 'e1-pages-ast-mut-'),
  )
  const baselineByFile = loadBaselineMap()

  let result: {
    readonly summaries: readonly KernelRatchetSummary[]
    readonly regressions: readonly string[]
  }
  try {
    result = await runPreparedKernels({
      prepared,
      copies,
      cache,
      proofs,
      baselineByFile,
      noCache,
      fallbackDir,
      showCrashes,
      updateBaseline,
    })
  } finally {
    for (const copy of copies) {
      removeWorkspaceCopy(ROOT, copy)
    }
  }

  if (updateBaseline) {
    writeBaseline(baselineByFile, result.summaries, manifest.operatorVersion)
    return
  }
  if (result.regressions.length > 0) {
    process.stderr.write(
      `\nTier-0 AST mutation ratchet regressions:\n${result.regressions.join('\n')}\n`,
    )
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
