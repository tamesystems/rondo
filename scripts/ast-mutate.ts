import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join, resolve } from 'node:path'

import { gitAt } from '../packages/rondo-packager/src/index.ts'
import { receiptDir } from './line-state.ts'
import {
  copyWorkspaceForMutants,
  listChangedFiles,
  removeWorkspaceCopy,
  resolveChangedBaseRef,
  runVitestTargetsAsync,
  verifyCleanBaselineAsync,
  type Verdict,
} from './mutation-runner.ts'
import {
  compareCodePoints,
  hasMatchingAstNode,
  isSpannedEstreeNode,
  lineOfOffset,
  parseModuleAst,
  unwrapExpression,
  type SpannedEstreeNode,
} from './oxc-ast.ts'
import {
  createValueDependencyGraph,
  loadTier0Manifest,
  packageDirOf,
  resolveKernelTestFiles,
  type Tier0KernelSpec,
  type Tier0Manifest,
  type ValueDependencyGraph,
} from './tier0-purity.ts'

// Native Oxc AST Mutation Engine (`oxc-ast-v3`) + Plain-Text Ratchet
// (`docs/verifiability/ratchet-baseline.json` v4).
// - Separates behavioral assertion kills (`killed` / `killedPct`) from runtime crashes (`crashed`).
// - Fails closed on zero-mutant summaries (`total === 0`), any `compileError`, any `timeout`, and
//   any `inconclusive` verdict.
// - Never grants wider-suite fallback credit outside each kernel's declared per-package tests.
// - Enforces merge-base ceiling monotonicity and forbids silent kernel removal keyed by stable
//   kernel `id`.
// - Reports executed vs. cached mutant counts separately.

const ROOT = resolve('.')
const CACHE_SCHEMA_VERSION = 'ast-mutants-v5'
const MUTANT_TIMEOUT_MS = 60_000

export const GLOBAL_MUTATION_INPUT_FILES = [
  'docs/verifiability/tier0-manifest.json',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'scripts/ast-mutate.ts',
  'scripts/mutation-runner.ts',
  'scripts/oxc-ast.ts',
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
  | 'ArithmeticOperator'
  | 'NullishCoalescing'
  | 'OptionalChaining'
  | 'GuardDeletion'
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
  readonly id: string
  readonly file: string
  readonly total: number
  readonly killed: number
  readonly crashed: number
  readonly compileError: number
  readonly survived: number
  readonly timeout: number
  readonly inconclusive: number
  /** Behavioral assertion kill rate: `killed / total * 100` (0 when `total === 0`). */
  readonly killedPct: number
  /** Combined runtime caught rate: `(killed + crashed) / total * 100` (0 when `total === 0`). */
  readonly caughtPct: number
  readonly maxSurvivedCeiling: number
  readonly maxCrashedCeiling: number
}

export interface KernelExecutionStats {
  readonly id: string
  readonly file: string
  readonly executed: number
  readonly cached: number
}

export interface RatchetBaselineFile {
  readonly version: 4
  readonly operatorVersion: string
  readonly kernels: readonly KernelRatchetSummary[]
}

export interface AstMutateRunOptions {
  readonly rootDir?: string | undefined
  readonly file?: string | undefined
  readonly changed?: boolean | undefined
  readonly baseRef?: string | undefined
  readonly noCache?: boolean | undefined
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
  readonly executedCount: number
  readonly cachedCount: number
  readonly executionByKernel: readonly KernelExecutionStats[]
  readonly summaries: readonly KernelRatchetSummary[]
  readonly regressions: readonly string[]
  readonly ok: boolean
}

function sha256Short(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12)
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
  '-': { op: 'ArithmeticOperator', next: '+' },
  '*': { op: 'ArithmeticOperator', next: '/' },
  '/': { op: 'ArithmeticOperator', next: '*' },
  '%': { op: 'ArithmeticOperator', next: '*' },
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

function symbolNameForNode(node: SpannedEstreeNode, fallback: string): string {
  if (
    node.type === 'FunctionDeclaration' &&
    isSpannedEstreeNode(node.id) &&
    typeof node.id.name === 'string'
  ) {
    return node.id.name
  }
  if (
    node.type === 'VariableDeclarator' &&
    isSpannedEstreeNode(node.id) &&
    typeof node.id.name === 'string'
  ) {
    return node.id.name
  }
  return fallback
}

function isSkippedTypeNode(node: SpannedEstreeNode): boolean {
  return (
    node.type.startsWith('TS') &&
    node.type !== 'TSAsExpression' &&
    node.type !== 'TSSatisfiesExpression'
  )
}

function functionReturnsBoolean(node: SpannedEstreeNode, fallback: boolean): boolean {
  if (
    node.type !== 'FunctionDeclaration' &&
    node.type !== 'FunctionExpression' &&
    node.type !== 'ArrowFunctionExpression'
  ) {
    return fallback
  }
  const ret = isSpannedEstreeNode(node.returnType) ? node.returnType : undefined
  const ann =
    ret !== undefined && isSpannedEstreeNode(ret.typeAnnotation) ? ret.typeAnnotation : undefined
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

function isStringLikeExpression(node: SpannedEstreeNode): boolean {
  const unwrapped = unwrapExpression(node)
  if (unwrapped.type === 'TemplateLiteral') {
    return true
  }
  if (unwrapped.type === 'Literal' && typeof unwrapped.value === 'string') {
    return true
  }
  if (
    unwrapped.type === 'BinaryExpression' &&
    unwrapped.operator === '+' &&
    isSpannedEstreeNode(unwrapped.left) &&
    isSpannedEstreeNode(unwrapped.right)
  ) {
    return isStringLikeExpression(unwrapped.left) || isStringLikeExpression(unwrapped.right)
  }
  return false
}

function collectPlusMutant(
  node: SpannedEstreeNode,
  left: SpannedEstreeNode,
  right: SpannedEstreeNode,
  sym: string,
  inForUpdate: boolean,
  sourceText: string,
  pushSite: PushSiteFn,
): void {
  if (inForUpdate || isStringLikeExpression(left) || isStringLikeExpression(right)) {
    return
  }
  const span = findOperatorSpan(sourceText, left.end, right.start, '+')
  if (span !== undefined) {
    pushSite(sym, 'ArithmeticOperator', span.start, span.end, '+', '-')
  }
}

function collectBinaryMutant(
  node: SpannedEstreeNode,
  sym: string,
  inForUpdate: boolean,
  sourceText: string,
  pushSite: PushSiteFn,
): void {
  if (
    typeof node.operator !== 'string' ||
    !isSpannedEstreeNode(node.left) ||
    !isSpannedEstreeNode(node.right)
  ) {
    return
  }
  if (node.operator === '??') {
    const orig = sourceText.slice(node.start, node.end)
    const rightText = sourceText.slice(node.right.start, node.right.end)
    pushSite(sym, 'NullishCoalescing', node.start, node.end, orig, `(${rightText})`)
    return
  }
  if (node.operator === '+') {
    collectPlusMutant(node, node.left, node.right, sym, inForUpdate, sourceText, pushSite)
    return
  }
  const spec = BINARY_OPERATOR_REPLACEMENTS[node.operator]
  if (spec === undefined || (spec.op === 'ArithmeticOperator' && inForUpdate)) {
    return
  }
  const span = findOperatorSpan(sourceText, node.left.end, node.right.start, node.operator)
  if (span !== undefined) {
    pushSite(sym, spec.op, span.start, span.end, node.operator, spec.next)
  }
}

function collectArrayDeletionMutants(
  arr: SpannedEstreeNode,
  operator: 'SetEntryDeletion' | 'PolicyTableEntryDeletion',
  sym: string,
  sourceText: string,
  pushSite: PushSiteFn,
): void {
  const rawElements = Array.isArray(arr.elements) ? arr.elements : []
  const elements = rawElements.filter(isSpannedEstreeNode)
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

function isStringLiteralArray(node: SpannedEstreeNode): boolean {
  if (node.type !== 'ArrayExpression' || !Array.isArray(node.elements)) {
    return false
  }
  if (node.elements.length < 2) {
    return false
  }
  return node.elements.every(
    (el) => isSpannedEstreeNode(el) && el.type === 'Literal' && typeof el.value === 'string',
  )
}

function collectModuleObjectPolicyMutants(
  node: SpannedEstreeNode,
  sym: string,
  sourceText: string,
  pushSite: PushSiteFn,
): void {
  if (node.type !== 'VariableDeclarator' || !isSpannedEstreeNode(node.init)) {
    return
  }
  const obj = unwrapExpression(node.init)
  if (
    !isSpannedEstreeNode(obj) ||
    obj.type !== 'ObjectExpression' ||
    !Array.isArray(obj.properties)
  ) {
    return
  }
  const props = obj.properties.filter(isSpannedEstreeNode)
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

function propertyKeyName(prop: SpannedEstreeNode): string | undefined {
  if (prop.computed === true || !isSpannedEstreeNode(prop.key)) {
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
  arg: SpannedEstreeNode,
  sym: string,
  sourceText: string,
  pushSite: PushSiteFn,
): void {
  if (!Array.isArray(arg.properties)) {
    return
  }
  for (const prop of arg.properties) {
    if (
      !isSpannedEstreeNode(prop) ||
      prop.type !== 'Property' ||
      !isSpannedEstreeNode(prop.value)
    ) {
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

function collectLiteralReturnMutant(
  arg: SpannedEstreeNode,
  sym: string,
  sourceText: string,
  pushSite: PushSiteFn,
): boolean {
  if (arg.type !== 'Literal') {
    return false
  }
  if (arg.value === null) {
    pushSite(sym, 'ReturnValueMutation', arg.start, arg.end, 'null', 'undefined')
    return true
  }
  if (typeof arg.value === 'string') {
    const orig = sourceText.slice(arg.start, arg.end)
    pushSite(
      sym,
      'ReturnValueMutation',
      arg.start,
      arg.end,
      orig,
      arg.value === '' ? "'__mutated__'" : "''",
    )
    return true
  }
  if (typeof arg.value === 'number') {
    const orig = sourceText.slice(arg.start, arg.end)
    pushSite(sym, 'ReturnValueMutation', arg.start, arg.end, orig, arg.value === 0 ? '1' : '0')
    return true
  }
  return false
}

function collectReturnMutant(
  node: SpannedEstreeNode,
  sym: string,
  fnReturnsBoolean: boolean,
  sourceText: string,
  pushSite: PushSiteFn,
): void {
  if (!isSpannedEstreeNode(node.argument)) {
    return
  }
  const arg = node.argument
  if (arg.type === 'Identifier' && arg.name === 'undefined') {
    pushSite(sym, 'ReturnValueMutation', arg.start, arg.end, 'undefined', 'null')
    return
  }
  if (collectLiteralReturnMutant(arg, sym, sourceText, pushSite)) {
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

const GUARD_EXIT_TYPES = new Set([
  'ReturnStatement',
  'ThrowStatement',
  'ContinueStatement',
  'BreakStatement',
])

function isEarlyExitConsequent(node: SpannedEstreeNode): boolean {
  if (GUARD_EXIT_TYPES.has(node.type)) {
    return true
  }
  if (node.type !== 'BlockStatement' || !Array.isArray(node.body)) {
    return false
  }
  const stmts = node.body.filter(isSpannedEstreeNode)
  if (stmts.length === 0 || stmts.length > 2) {
    return false
  }
  const last = stmts.at(-1)
  return last !== undefined && GUARD_EXIT_TYPES.has(last.type)
}

function isLoopBudgetTerminationGuard(testNode: unknown): boolean {
  return hasMatchingAstNode(testNode, (entry) => entry.type === 'UpdateExpression')
}

function collectGuardDeletionMutant(
  node: SpannedEstreeNode,
  parentType: string,
  sym: string,
  sourceText: string,
  pushSite: PushSiteFn,
): void {
  if (
    node.type !== 'IfStatement' ||
    parentType === 'IfStatement' ||
    (node.alternate !== null && node.alternate !== undefined) ||
    !isSpannedEstreeNode(node.consequent) ||
    !isEarlyExitConsequent(node.consequent) ||
    isLoopBudgetTerminationGuard(node.test)
  ) {
    return
  }
  const firstLine = sourceText.slice(node.start, node.end).split(/\r?\n/, 1)[0] ?? 'if (...)'
  pushSite(sym, 'GuardDeletion', node.start, node.end, firstLine.trim(), '{}')
}

interface CollectContext {
  readonly sym: string
  readonly parentType: string
  readonly fnReturnsBoolean: boolean
  readonly inModuleScope: boolean
  readonly inForUpdate: boolean
  readonly setArrayNodes: Set<SpannedEstreeNode>
  readonly sourceText: string
  readonly pushSite: PushSiteFn
}

function extractSetArrayArgument(node: SpannedEstreeNode): SpannedEstreeNode | undefined {
  if (
    node.type !== 'NewExpression' ||
    !isSpannedEstreeNode(node.callee) ||
    node.callee.type !== 'Identifier' ||
    node.callee.name !== 'Set' ||
    !Array.isArray(node.arguments)
  ) {
    return undefined
  }
  const first: unknown = node.arguments[0]
  return isSpannedEstreeNode(first) && first.type === 'ArrayExpression' ? first : undefined
}

function collectPolicyOrReturnMutant(node: SpannedEstreeNode, ctx: CollectContext): void {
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
    return
  }
  if (node.type === 'IfStatement') {
    collectGuardDeletionMutant(node, ctx.parentType, ctx.sym, ctx.sourceText, ctx.pushSite)
  }
}

function collectNodeMutant(node: SpannedEstreeNode, ctx: CollectContext): void {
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
    collectBinaryMutant(node, ctx.sym, ctx.inForUpdate, ctx.sourceText, ctx.pushSite)
    return
  }
  if (
    node.type === 'UnaryExpression' &&
    node.operator === '!' &&
    isSpannedEstreeNode(node.argument)
  ) {
    const argText = ctx.sourceText.slice(node.argument.start, node.argument.end)
    ctx.pushSite(ctx.sym, 'UnaryNegation', node.start, node.end, `!${argText}`, `(${argText})`)
    return
  }
  if (node.type === 'ChainExpression' && ctx.parentType !== 'ExpressionStatement') {
    const orig = ctx.sourceText.slice(node.start, node.end)
    ctx.pushSite(ctx.sym, 'OptionalChaining', node.start, node.end, orig, '(undefined)')
    return
  }
  collectPolicyOrReturnMutant(node, ctx)
}

function isFunctionBoundary(node: SpannedEstreeNode): boolean {
  return (
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'MethodDefinition'
  )
}

const WALK_SKIP_KEYS = new Set(['type', 'start', 'end', 'typeAnnotation'])

function walkChildEstree(
  node: SpannedEstreeNode,
  sym: string,
  fnReturnsBoolean: boolean,
  inModuleScope: boolean,
  inForUpdate: boolean,
  visit: (
    child: SpannedEstreeNode,
    parentType: string,
    s: string,
    retBool: boolean,
    modScope: boolean,
    forUpdate: boolean,
  ) => void,
): void {
  const childModScope = inModuleScope && !isFunctionBoundary(node)
  for (const [key, value] of Object.entries(node)) {
    if (WALK_SKIP_KEYS.has(key)) {
      continue
    }
    const nextForUpdate = inForUpdate || (node.type === 'ForStatement' && key === 'update')
    const items = Array.isArray(value) ? value : [value]
    for (const item of items) {
      if (isSpannedEstreeNode(item)) {
        visit(item, node.type, sym, fnReturnsBoolean, childModScope, nextForUpdate)
      }
    }
  }
}

/** Deterministically enumerates AST mutation sites in a TypeScript file via native Oxc parser. */
export function enumerateAstMutants(
  file: string,
  sourceText: string,
  enabledOperators: ReadonlySet<string>,
): readonly AstMutantSite[] {
  const parsed = parseModuleAst(file, sourceText)
  if (parsed.program === undefined || !isSpannedEstreeNode(parsed.program)) {
    return []
  }
  const sites: AstMutantSite[] = []
  const seenCount = new Map<string, number>()
  const setArrayNodes = new Set<SpannedEstreeNode>()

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
    node: SpannedEstreeNode,
    parentType: string,
    currentSym: string,
    fnReturnsBoolean: boolean,
    inModuleScope: boolean,
    inForUpdate: boolean,
  ): void => {
    if (isSkippedTypeNode(node)) {
      return
    }
    const sym = symbolNameForNode(node, currentSym)
    const retBool = functionReturnsBoolean(node, fnReturnsBoolean)
    collectNodeMutant(node, {
      sym,
      parentType,
      fnReturnsBoolean: retBool,
      inModuleScope,
      inForUpdate,
      setArrayNodes,
      sourceText,
      pushSite,
    })
    walkChildEstree(node, sym, retBool, inModuleScope, inForUpdate, visit)
  }

  visit(parsed.program, '', '<module>', false, true, false)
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

function astCacheFilePath(rootDir: string): string {
  if (process.env['CI'] === 'true') {
    return resolve(rootDir, '.verifiability-cache', `${CACHE_SCHEMA_VERSION}.json`)
  }
  try {
    return join(receiptDir(rootDir), `${CACHE_SCHEMA_VERSION}.json`)
  } catch {
    return resolve(rootDir, '.verifiability-cache', `${CACHE_SCHEMA_VERSION}.json`)
  }
}

function loadCache(rootDir: string): Record<string, AstMutantOutcome> {
  const sharedPath = astCacheFilePath(rootDir)
  const legacyPath = resolve(rootDir, '.verifiability-cache', `${CACHE_SCHEMA_VERSION}.json`)
  const cacheFile = existsSync(sharedPath) ? sharedPath : legacyPath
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
  const cacheFile = astCacheFilePath(rootDir)
  mkdirSync(resolve(cacheFile, '..'), { recursive: true })
  const tmpFile = `${cacheFile}.tmp.${process.pid}.${Date.now()}`
  writeFileSync(tmpFile, `${JSON.stringify(cache, null, 2)}\n`)
  renameSync(tmpFile, cacheFile)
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
 * (`vite.config.ts`, `pnpm-lock.yaml`, `package.json`, `docs/verifiability/tier0-manifest.json`,
 * `scripts/test-locale.ts`, `scripts/mutation-runner.ts`, etc. — excluding `ratchet-baseline.json`
 * so baseline ceiling updates do not invalidate untouched kernels), the kernel's transitive
 * value-import closure, and the transitive value-import closure of every per-package test file.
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
  for (const relPath of [...deps].sort(compareCodePoints)) {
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

type RunTargets = (targets: readonly string[], thorough?: boolean) => Promise<Verdict>

/**
 * One pass over the declared per-package `kernelTests` without file-scheduling flakiness: when
 * `--bail 1` stops on a crash in one declared test file, checks remaining declared test files so
 * behavioral assertion kills are order-independent. Never widens test scope.
 */
async function evaluateKernelTargetsOnce(
  kernelTests: readonly string[],
  runTargets: RunTargets,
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

/**
 * Evaluates a mutated kernel against its declared `kernelTests`. A survivor or crash fails the
 * ratchet, so it gets one more unbailed run of the same tests before it counts: a kill there wins,
 * the same kind again (or a rerun that is itself inconclusive) keeps the first verdict, and a survivor
 * against a crash is inconclusive (never cached).
 */
export async function evaluateKernelTargets(
  kernelTests: readonly string[],
  runTargets: RunTargets,
): Promise<Verdict> {
  const first = await evaluateKernelTargetsOnce(kernelTests, runTargets)
  if (first.kind !== 'survived' && first.kind !== 'crashed') {
    return first
  }
  const second = await runTargets(kernelTests, true)
  if (second.kind === 'killed') {
    return second
  }
  // A rerun that times out or names no test is no evidence either way: the first verdict stands.
  if (second.kind === first.kind || second.kind === 'inconclusive') {
    return first
  }
  return {
    kind: 'inconclusive',
    reason: `runs disagree: ${first.kind}, then ${second.kind}`,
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
}): Promise<{ readonly outcome: AstMutantOutcome; readonly fromCache: boolean }> {
  const { copy, absCopyPath, originalSource, kernel, kernelTests, site, salt, cache, noCache } =
    options
  const cacheKey = `${salt}:${site.id}`
  const cached = noCache ? undefined : cache[cacheKey]
  if (isUsableCachedOutcome(cached)) {
    return { outcome: cached, fromCache: true }
  }
  const mutated = applyMutantSource(originalSource, site)
  if (parseModuleAst(kernel.file, mutated).errors.length > 0) {
    const outcome = makeStaticOutcome(site, 'compile-error')
    cache[cacheKey] = outcome
    return { outcome, fromCache: false }
  }
  writeFileSync(absCopyPath, mutated)
  const runTargets = (targets: readonly string[], thorough = false) =>
    runVitestTargetsAsync(copy, targets, {
      timeoutMs: MUTANT_TIMEOUT_MS,
      singleWorker: true,
      bail: !thorough,
    })
  const verdict = await evaluateKernelTargets(kernelTests, runTargets)
  writeFileSync(absCopyPath, originalSource)
  const outcome = buildOutcomeFromVerdict(site, verdict)
  if (outcome.status !== 'inconclusive' && outcome.status !== 'timeout') {
    cache[cacheKey] = outcome
  }
  return { outcome, fromCache: false }
}

async function evaluateKernelSites(options: {
  readonly copies: readonly string[]
  readonly kernel: Tier0KernelSpec
  readonly kernelTests: readonly string[]
  readonly sites: readonly AstMutantSite[]
  readonly salt: string
  readonly cache: Record<string, AstMutantOutcome>
  readonly noCache: boolean
}): Promise<{
  readonly outcomes: readonly AstMutantOutcome[]
  readonly executed: number
  readonly cached: number
}> {
  const { copies, kernel, kernelTests, sites, salt, cache, noCache } = options
  const results: (
    | { readonly outcome: AstMutantOutcome; readonly fromCache: boolean }
    | undefined
  )[] = Array.from({ length: sites.length }, () => undefined)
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
      })
    }
  }

  await Promise.all(copies.map((copy) => worker(copy)))
  const defined = results.filter(
    (item): item is { readonly outcome: AstMutantOutcome; readonly fromCache: boolean } =>
      item !== undefined,
  )
  const cached = defined.filter((item) => item.fromCache).length
  return {
    outcomes: defined.map((item) => item.outcome),
    executed: defined.length - cached,
    cached,
  }
}

/** Computes a rounded percentage, failing closed to `0` when `total === 0` (never `100%`). */
export function computeRatePct(count: number, total: number): number {
  return total === 0 ? 0 : Number(((count / total) * 100).toFixed(2))
}

export function summarizeKernel(
  file: string,
  outcomes: readonly AstMutantOutcome[],
  id = file,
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
      id,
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
      kernels: allKernels.filter(
        (k) => k.id === target || k.file === target || k.file.endsWith(target),
      ),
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
  return Math.min(8, Math.max(1, availableParallelism()))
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
  if (summary.total === 0) {
    issues.push(`${summary.file}: 0 AST mutant sites enumerated (fail-closed zero-mutant guard)`)
  }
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

function resolveBaseKernelId(baseEntry: KernelRatchetSummary): string | undefined {
  return typeof baseEntry.id === 'string' && baseEntry.id !== '' ? baseEntry.id : undefined
}

function checkSingleBaseKernelMonotonicity(
  baseEntry: KernelRatchetSummary,
  currentById: ReadonlyMap<string, KernelRatchetSummary>,
  currentByFile: ReadonlyMap<string, KernelRatchetSummary>,
  manifestIds: ReadonlySet<string>,
  manifestFiles: ReadonlySet<string>,
  sameOperatorVersion: boolean,
): readonly string[] {
  const baseId = resolveBaseKernelId(baseEntry)
  // For ID-keyed baselines, match strictly by stable kernel id — never silently fall back to file
  // path (which could mask an id rename/swap). File-path lookup applies ONLY to legacy entries without id.
  const matched = baseId !== undefined ? currentById.get(baseId) : currentByFile.get(baseEntry.file)
  const presentInManifest =
    baseId !== undefined ? manifestIds.has(baseId) : manifestFiles.has(baseEntry.file)
  const label = baseId ?? baseEntry.file
  if (matched === undefined || !presentInManifest) {
    return [
      `Tier-0 kernel "${label}" (${baseEntry.file}) was removed relative to merge-base (silent kernel removal is forbidden)`,
    ]
  }
  const issues: string[] = []
  if (matched.maxSurvivedCeiling > baseEntry.maxSurvivedCeiling) {
    issues.push(
      `Tier-0 kernel "${label}" maxSurvivedCeiling increased relative to merge-base (${matched.maxSurvivedCeiling} > ${baseEntry.maxSurvivedCeiling})`,
    )
  }
  if (sameOperatorVersion && matched.maxCrashedCeiling > baseEntry.maxCrashedCeiling) {
    issues.push(
      `Tier-0 kernel "${label}" maxCrashedCeiling increased relative to merge-base (${matched.maxCrashedCeiling} > ${baseEntry.maxCrashedCeiling})`,
    )
  }
  return issues
}

/**
 * Compares the current Tier-0 manifest & ratchet baseline against a git base commit (merge-base /
 * pre-push SHA) keyed by stable kernel `id`, rejecting:
 * - any silent removal of a previously pinned Tier-0 kernel,
 * - any increase in `maxSurvivedCeiling`, and
 * - any increase in `maxCrashedCeiling` under the same `operatorVersion`.
 */
export function checkBaselineMonotonicityAgainstBase(options: {
  readonly baseBaseline: Partial<RatchetBaselineFile>
  readonly currentBaseline: Partial<RatchetBaselineFile>
  readonly currentManifest: Tier0Manifest
}): readonly string[] {
  const currentEntries = options.currentBaseline.kernels ?? []
  const currentById = new Map(currentEntries.map((entry) => [entry.id, entry]))
  const currentByFile = new Map(currentEntries.map((entry) => [entry.file, entry]))
  const manifestIds = new Set(options.currentManifest.kernels.map((k) => k.id))
  const manifestFiles = new Set(options.currentManifest.kernels.map((k) => k.file))
  const sameOperatorVersion =
    options.baseBaseline.operatorVersion === options.currentBaseline.operatorVersion

  const issues: string[] = []
  for (const baseEntry of options.baseBaseline.kernels ?? []) {
    issues.push(
      ...checkSingleBaseKernelMonotonicity(
        baseEntry,
        currentById,
        currentByFile,
        manifestIds,
        manifestFiles,
        sameOperatorVersion,
      ),
    )
  }
  return issues
}

function checkMergeBaseBaselineRegressions(
  rootDir: string,
  baseRef: string | undefined,
  manifest: Tier0Manifest,
): readonly string[] {
  const git = gitAt(rootDir)
  let baseCommit: string | undefined
  try {
    baseCommit = resolveChangedBaseRef({ explicitRef: baseRef, git })
  } catch {
    return []
  }
  if (baseCommit === undefined) {
    return []
  }
  const rawBaseBaseline = git(['show', `${baseCommit}:docs/verifiability/ratchet-baseline.json`])
  if (rawBaseBaseline === undefined) {
    return []
  }
  const baselinePath = resolve(rootDir, 'docs/verifiability/ratchet-baseline.json')
  if (!existsSync(baselinePath)) {
    return ['docs/verifiability/ratchet-baseline.json is missing relative to merge-base']
  }
  try {
    const baseBaseline = JSON.parse(rawBaseBaseline) as Partial<RatchetBaselineFile>
    const currentBaseline = JSON.parse(
      readFileSync(baselinePath, 'utf8'),
    ) as Partial<RatchetBaselineFile>
    return checkBaselineMonotonicityAgainstBase({
      baseBaseline,
      currentBaseline,
      currentManifest: manifest,
    })
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return [`Failed to verify merge-base ratchet baseline monotonicity: ${detail}`]
  }
}

/**
 * Merges newly measured kernel summaries into the committed ratchet baseline while strictly
 * enforcing monotonically non-increasing survived and crashed ceilings (refusing silent ceiling
 * increases even under `--update-baseline`).
 */
export function mergeBaselineSummaries(
  baselineByKey: ReadonlyMap<string, KernelRatchetSummary>,
  summaries: readonly KernelRatchetSummary[],
  operatorVersion: string,
  previousOperatorVersion?: string,
): {
  readonly baseline: RatchetBaselineFile
  readonly regressions: readonly string[]
} {
  const regressions: string[] = []
  const merged = new Map<string, KernelRatchetSummary>()
  for (const entry of baselineByKey.values()) {
    merged.set(entry.id, entry)
  }
  const sameOperatorVersion =
    previousOperatorVersion === undefined || previousOperatorVersion === operatorVersion
  for (const summary of summaries) {
    const prev = baselineByKey.get(summary.id) ?? baselineByKey.get(summary.file)
    const effectivePrev =
      prev !== undefined && !sameOperatorVersion
        ? { ...prev, maxCrashedCeiling: Math.max(prev.maxCrashedCeiling, summary.crashed) }
        : prev
    regressions.push(...collectKernelRegressions(summary, effectivePrev))
    merged.set(summary.id, {
      ...summary,
      maxSurvivedCeiling:
        prev !== undefined ? Math.min(prev.maxSurvivedCeiling, summary.survived) : summary.survived,
      maxCrashedCeiling:
        effectivePrev !== undefined
          ? Math.min(effectivePrev.maxCrashedCeiling, summary.crashed)
          : summary.crashed,
    })
  }
  return {
    baseline: {
      version: 4,
      operatorVersion,
      kernels: [...merged.values()].sort((a, b) => compareCodePoints(a.file, b.file)),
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
  stats: KernelExecutionStats,
  survivors: readonly AstMutantOutcome[],
  crashes: readonly AstMutantOutcome[],
  compileErrors: readonly AstMutantOutcome[],
  showCrashes: boolean,
): void {
  process.stdout.write(
    `${summary.file} [${summary.id}]: ${summary.killedPct}% killed (${summary.killed} killed, ${summary.crashed} crashed [${summary.caughtPct}% caught], ${summary.compileError} compile-err, ${summary.survived} survived, ${summary.timeout} timeout, ${summary.inconclusive} inconclusive / ${summary.total} total; ${stats.executed} executed, ${stats.cached} cached)\n`,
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
    process.stdout.write(`${kernel.file} [${kernel.id}]: ${sites.length} AST mutant site(s)\n`)
  }
  process.stdout.write(`Total Tier-0 AST mutant sites: ${totalSites}\n`)
}

function nonNegInt(value: number | undefined): number {
  return value ?? 0
}

function normalizeLegacyBaselineEntry(
  entry: Partial<KernelRatchetSummary> & { readonly file: string },
  idByFile: ReadonlyMap<string, string>,
): KernelRatchetSummary {
  const total = nonNegInt(entry.total)
  const killed = nonNegInt(entry.killed)
  const crashed = nonNegInt(entry.crashed)
  const survived = nonNegInt(entry.survived)
  const id =
    typeof entry.id === 'string' && entry.id !== ''
      ? entry.id
      : (idByFile.get(entry.file) ?? entry.file)
  return {
    id,
    file: entry.file,
    total,
    killed,
    crashed,
    compileError: nonNegInt(entry.compileError),
    survived,
    timeout: nonNegInt(entry.timeout),
    inconclusive: nonNegInt(entry.inconclusive),
    killedPct: entry.killedPct ?? computeRatePct(killed, total),
    caughtPct: entry.caughtPct ?? computeRatePct(killed + crashed, total),
    maxSurvivedCeiling: entry.maxSurvivedCeiling ?? survived,
    maxCrashedCeiling: entry.maxCrashedCeiling ?? crashed,
  }
}

function loadBaselineData(
  rootDir: string,
  manifest: Tier0Manifest,
): {
  readonly byKey: ReadonlyMap<string, KernelRatchetSummary>
  readonly operatorVersion: string | undefined
} {
  const baselinePath = resolve(rootDir, 'docs/verifiability/ratchet-baseline.json')
  if (!existsSync(baselinePath)) {
    return { byKey: new Map(), operatorVersion: undefined }
  }
  const idByFile = new Map(manifest.kernels.map((k) => [k.file, k.id]))
  const existing = JSON.parse(readFileSync(baselinePath, 'utf8')) as {
    readonly operatorVersion?: string
    readonly kernels?: readonly (Partial<KernelRatchetSummary> & { readonly file: string })[]
  }
  const byKey = new Map<string, KernelRatchetSummary>()
  for (const raw of existing.kernels ?? []) {
    const entry = normalizeLegacyBaselineEntry(raw, idByFile)
    byKey.set(entry.id, entry)
    byKey.set(entry.file, entry)
  }
  return { byKey, operatorVersion: existing.operatorVersion }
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
  readonly baselineByKey: ReadonlyMap<string, KernelRatchetSummary>
  readonly noCache: boolean
  readonly showCrashes: boolean
  readonly silent: boolean
}): Promise<{
  readonly summaries: readonly KernelRatchetSummary[]
  readonly executionByKernel: readonly KernelExecutionStats[]
  readonly regressions: readonly string[]
}> {
  const summaries: KernelRatchetSummary[] = []
  const executionByKernel: KernelExecutionStats[] = []
  const regressions: string[] = []
  const preflightChecked = new Set<string>()
  for (const item of options.prepared) {
    if (item.uncached > 0 && options.copies[0] !== undefined) {
      const preflightKey = [...item.kernelTests].sort(compareCodePoints).join('\0')
      if (!preflightChecked.has(preflightKey)) {
        await verifyCleanBaselineAsync(options.copies[0], item.kernelTests)
        preflightChecked.add(preflightKey)
      }
    }
    const evaluated =
      item.uncached === 0 || options.copies.length === 0
        ? {
            outcomes: resolveCachedOutcomes(item.sites, item.salt, options.cache),
            executed: 0,
            cached: item.sites.length,
          }
        : await evaluateKernelSites({
            copies: options.copies,
            kernel: item.kernel,
            kernelTests: item.kernelTests,
            sites: item.sites,
            salt: item.salt,
            cache: options.cache,
            noCache: options.noCache,
          })
    saveCache(options.rootDir, options.cache)
    const { summary, survivors, crashes, compileErrors } = summarizeKernel(
      item.kernel.file,
      evaluated.outcomes,
      item.kernel.id,
    )
    const stats: KernelExecutionStats = {
      id: item.kernel.id,
      file: item.kernel.file,
      executed: evaluated.executed,
      cached: evaluated.cached,
    }
    summaries.push(summary)
    executionByKernel.push(stats)
    if (!options.silent) {
      printKernelReport(summary, stats, survivors, crashes, compileErrors, options.showCrashes)
    }
    const prev =
      options.baselineByKey.get(item.kernel.id) ?? options.baselineByKey.get(item.kernel.file)
    regressions.push(...collectKernelRegressions(summary, prev))
  }
  return { summaries, executionByKernel, regressions }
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
  const mergeBaseRegressions =
    options.updateBaseline === true
      ? []
      : checkMergeBaseBaselineRegressions(rootDir, options.baseRef, manifest)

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
      executedCount: 0,
      cachedCount: 0,
      executionByKernel: [],
      summaries: [],
      regressions: mergeBaseRegressions,
      ok: mergeBaseRegressions.length === 0,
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
  const baselineData = loadBaselineData(rootDir, manifest)

  let result: {
    readonly summaries: readonly KernelRatchetSummary[]
    readonly executionByKernel: readonly KernelExecutionStats[]
    readonly regressions: readonly string[]
  }
  try {
    result = await runPreparedKernels({
      rootDir,
      prepared,
      copies,
      cache,
      baselineByKey: baselineData.byKey,
      noCache: effectiveNoCache,
      showCrashes: options.showCrashes === true,
      silent,
    })
  } finally {
    for (const copy of copies) {
      removeWorkspaceCopy(rootDir, copy)
    }
  }

  const executedCount = result.executionByKernel.reduce((sum, item) => sum + item.executed, 0)
  const cachedCount = result.executionByKernel.reduce((sum, item) => sum + item.cached, 0)

  if (options.updateBaseline === true) {
    const merged = mergeBaselineSummaries(
      baselineData.byKey,
      result.summaries,
      manifest.operatorVersion,
      baselineData.operatorVersion,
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
      executedCount,
      cachedCount,
      executionByKernel: result.executionByKernel,
      summaries: result.summaries,
      regressions: merged.regressions,
      ok: merged.regressions.length === 0,
    }
  }

  const regressions = [...mergeBaseRegressions, ...result.regressions]
  return {
    mode: selection.mode,
    coldSweep: effectiveNoCache,
    coldSweepReason: selection.reason,
    selectedKernels: selection.kernels.map((k) => k.file),
    totalManifestKernels: manifest.kernels.length,
    executedCount,
    cachedCount,
    executionByKernel: result.executionByKernel,
    summaries: result.summaries,
    regressions,
    ok: regressions.length === 0,
  }
}

function parseCliArgs(args: readonly string[]): AstMutateRunOptions & { readonly list: boolean } {
  if (args.includes('--fallback-dir') || args.includes('--fallback-package')) {
    throw new Error(
      '--fallback-dir / --fallback-package wider-suite credit has been retired; add tests to the kernel package instead.',
    )
  }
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
