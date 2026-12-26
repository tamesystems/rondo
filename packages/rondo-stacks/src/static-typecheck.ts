import { extractBindingExprRefs, extractTemplateRefs } from './binding-refs.ts'
import type { LintFinding } from './lint.ts'
import type { BindingExpr, PredicateExpr, StackSpec, TransactionStepSpec } from './spec.ts'
import { walkStackSpec } from './stack-ir.ts'

// R13.B4 static field-path, transaction step-output, and expression operand type checking (GC-3.5).
// Builds a static environment from `initialState`, form fields, block/action/resource/signal
// writers, and transaction steps, then checks `$state` root paths, `$step` / `{{step.*}}` refs,
// and expression / predicate operand types before publish.

export type StaticValueType =
  | 'number'
  | 'string'
  | 'boolean'
  | 'array'
  | 'object'
  | 'date'
  | 'unknown'

const BUILTIN_STATE_KEYS: ReadonlySet<string> = new Set(['__lastRenderedZpl', '__lastUbeReport'])

const FIXED_PRINT_STEP_OUTPUTS: ReadonlySet<string> = new Set(['printed', 'copies', 'zpl'])
const FIXED_MEDIA_STEP_OUTPUTS: ReadonlySet<string> = new Set(['sequences', 'count'])
const FIXED_FRESHNESS_STEP_OUTPUTS: ReadonlySet<string> = new Set(['checked', 'ok'])

const FIELD_KIND_TYPES: Readonly<Record<string, StaticValueType>> = {
  quantity: 'number',
  number: 'number',
  currency: 'number',
  checkbox: 'boolean',
  switch: 'boolean',
  date: 'date',
  rfidBatch: 'array',
  multiSelect: 'array',
  text: 'string',
  textarea: 'string',
  scan: 'string',
  email: 'string',
}

interface StaticTypeEnv {
  readonly knownStateKeys: ReadonlySet<string>
  readonly stateTypes: ReadonlyMap<string, StaticValueType>
  readonly derivedTypes: ReadonlyMap<string, StaticValueType>
}

function rootOfPath(raw: string | undefined): string {
  const clean = raw?.trim() ?? ''
  if (clean === '') {
    return ''
  }
  const dot = clean.indexOf('.')
  return dot === -1 ? clean : clean.slice(0, dot)
}

function inferLiteralType(value: unknown): StaticValueType {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return 'number'
  }
  if (typeof value === 'boolean') {
    return 'boolean'
  }
  if (Array.isArray(value)) {
    return 'array'
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') {
      return 'unknown'
    }
    return Number.isFinite(Number(trimmed)) ? 'unknown' : 'string'
  }
  return typeof value === 'object' && value !== null ? 'object' : 'unknown'
}

function inferFieldKindType(kind: string): StaticValueType {
  return FIELD_KIND_TYPES[kind] ?? 'unknown'
}

function mergeStaticType(
  map: Map<string, StaticValueType>,
  key: string,
  next: StaticValueType,
): void {
  if (key === '' || next === 'unknown') {
    return
  }
  const existing = map.get(key)
  if (existing === undefined) {
    map.set(key, next)
  } else if (existing !== next) {
    map.set(key, 'unknown')
  }
}

function collectWriterKeysAndTypes(
  spec: StackSpec,
  knownKeys: Set<string>,
  stateTypes: Map<string, StaticValueType>,
): void {
  const addKey = (raw: string | undefined, inferred: StaticValueType = 'unknown') => {
    const root = rootOfPath(raw)
    if (root === '') {
      return
    }
    knownKeys.add(root)
    mergeStaticType(stateTypes, root, inferred)
  }
  for (const [k, v] of Object.entries(spec.initialState)) {
    addKey(k, inferLiteralType(v))
  }
  for (const param of spec.urlParams ?? []) {
    addKey(param, 'unknown')
  }
  for (const res of Object.values(spec.resources ?? {})) {
    addKey(res.targetStateKey, 'unknown')
  }
  for (const sig of Object.values(spec.signals ?? {})) {
    addKey(sig.targetStateKey, 'unknown')
  }
  for (const tx of Object.values(spec.transactions ?? {})) {
    for (const step of tx.steps) {
      if (step.kind === 'orchestration') {
        addKey(step.targetStateKey, 'unknown')
      }
    }
  }
  walkStackSpec(spec, {
    onField(field) {
      addKey(field.stateKey, inferFieldKindType(field.kind))
      for (const rule of field.scanRules ?? []) {
        addKey(rule.targetStateKey, 'string')
      }
    },
    onBlock(block) {
      if (block.kind === 'table' || block.kind === 'chart') {
        addKey(block.rowsPath, 'array')
      } else if (block.kind === 'fileUpload') {
        addKey(block.targetStateKey, 'array')
      } else if (block.kind === 'tabs') {
        addKey(block.stateKey, 'string')
      }
    },
    onAction(action) {
      if (action.type === 'setState') {
        addKey(action.key, inferLiteralType(action.value))
      } else if (action.type === 'callOrchestration') {
        addKey(action.targetStateKey, 'unknown')
      } else if (action.type === 'runUbe') {
        addKey(action.targetStateKey, 'object')
      } else if (action.type === 'collection') {
        addKey(action.target, 'array')
      } else if (action.type === 'scanMatch') {
        addKey(action.rowsPath, 'array')
        addKey(action.targetStateKey, 'object')
      }
    },
  })
}

function inferObjectExprType(
  expr: Exclude<BindingExpr, string | number | boolean | null>,
  env: StaticTypeEnv,
): StaticValueType {
  if ('$state' in expr) {
    const root = rootOfPath(expr.$state)
    return expr.$state.includes('.') ? 'unknown' : (env.stateTypes.get(root) ?? 'unknown')
  }
  if ('$derived' in expr) {
    return env.derivedTypes.get(expr.$derived) ?? 'unknown'
  }
  if ('$math' in expr || '$sum' in expr || '$count' in expr) {
    return 'number'
  }
  if ('$template' in expr || '$user' in expr) {
    return 'string'
  }
  return 'unknown'
}

function inferExprType(expr: BindingExpr | undefined, env: StaticTypeEnv): StaticValueType {
  if (expr === undefined || expr === null) {
    return 'unknown'
  }
  if (typeof expr === 'object') {
    return Array.isArray(expr) ? 'unknown' : inferObjectExprType(expr, env)
  }
  return inferLiteralType(expr)
}

function isNonNumericStaticType(t: StaticValueType): boolean {
  return t === 'boolean' || t === 'array' || t === 'object' || t === 'string'
}

function checkMathExpr(
  expr: Extract<BindingExpr, { readonly $math: unknown }>,
  location: string,
  env: StaticTypeEnv,
  findings: LintFinding[],
): void {
  const { left, right, op } = expr.$math
  const leftType = inferExprType(left, env)
  const rightType = inferExprType(right, env)
  if (isNonNumericStaticType(leftType)) {
    findings.push({
      severity: 'error',
      code: 'TYPE_MISMATCH',
      message: `Numeric "$math" (${op}) left operand has incompatible static type "${leftType}".`,
      location,
    })
  }
  if (isNonNumericStaticType(rightType)) {
    findings.push({
      severity: 'error',
      code: 'TYPE_MISMATCH',
      message: `Numeric "$math" (${op}) right operand has incompatible static type "${rightType}".`,
      location,
    })
  }
}

function checkSumExpr(
  expr: Extract<BindingExpr, { readonly $sum: unknown }>,
  location: string,
  env: StaticTypeEnv,
  findings: LintFinding[],
): void {
  const root = rootOfPath(expr.$sum.from)
  const targetType = env.stateTypes.get(root)
  if (targetType !== undefined && targetType !== 'array' && targetType !== 'unknown') {
    findings.push({
      severity: 'error',
      code: 'TYPE_MISMATCH',
      message: `"$sum" expects an array state path, but "${expr.$sum.from}" has static type "${targetType}".`,
      location,
    })
  }
}

function checkExprStaticTypes(
  expr: BindingExpr,
  location: string,
  env: StaticTypeEnv,
  findings: LintFinding[],
): void {
  if (expr === null || typeof expr !== 'object' || Array.isArray(expr)) {
    return
  }
  if ('$math' in expr) {
    checkMathExpr(expr, location, env, findings)
  }
  if ('$sum' in expr) {
    checkSumExpr(expr, location, env, findings)
  }
}

function isNumericCompareOp(op: string): boolean {
  return op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte'
}

function isStringCompareOp(op: string): boolean {
  return op === 'contains' || op === 'startsWith' || op === 'endsWith'
}

function isNonComparableNumericType(t: StaticValueType): boolean {
  return t === 'boolean' || t === 'array' || t === 'object'
}

function checkNumericCompareOperands(
  op: string,
  leftType: StaticValueType,
  rightType: StaticValueType,
  location: string,
  findings: LintFinding[],
): void {
  if (isNonComparableNumericType(leftType)) {
    findings.push({
      severity: 'error',
      code: 'TYPE_MISMATCH',
      message: `Numeric comparison "${op}" cannot be applied to left operand of static type "${leftType}".`,
      location,
    })
  }
  if (isNonComparableNumericType(rightType)) {
    findings.push({
      severity: 'error',
      code: 'TYPE_MISMATCH',
      message: `Numeric comparison "${op}" cannot be applied to right operand of static type "${rightType}".`,
      location,
    })
  }
}

function checkPredicateStaticTypes(
  pred: PredicateExpr,
  location: string,
  env: StaticTypeEnv,
  findings: LintFinding[],
): void {
  if (!('left' in pred) || !('right' in pred)) {
    return
  }
  const leftType = inferExprType(pred.left, env)
  const rightType = inferExprType(pred.right, env)
  if (isNumericCompareOp(pred.op)) {
    checkNumericCompareOperands(pred.op, leftType, rightType, location, findings)
    return
  }
  if (isStringCompareOp(pred.op) && (leftType === 'boolean' || leftType === 'number')) {
    findings.push({
      severity: 'error',
      code: 'TYPE_MISMATCH',
      message: `String operator "${pred.op}" cannot be applied to operand of static type "${leftType}".`,
      location,
    })
  }
}

function stepFixedOutputs(step: TransactionStepSpec): ReadonlySet<string> | undefined {
  if (step.kind === 'printLabel') {
    return FIXED_PRINT_STEP_OUTPUTS
  }
  if (step.kind === 'mediaUpload') {
    return FIXED_MEDIA_STEP_OUTPUTS
  }
  if (step.kind === 'freshness') {
    return FIXED_FRESHNESS_STEP_OUTPUTS
  }
  return undefined
}

function validateStepRef(options: {
  readonly refPath: string
  readonly location: string
  readonly txId: string | undefined
  readonly priorSteps: ReadonlyMap<string, TransactionStepSpec> | undefined
  readonly allTxSteps: ReadonlyMap<string, TransactionStepSpec> | undefined
  readonly findings: LintFinding[]
}): void {
  const { refPath, location, txId, priorSteps, allTxSteps, findings } = options
  const parts = refPath.split('.').filter((p) => p !== '')
  const stepId = parts[0] ?? ''
  if (txId === undefined || priorSteps === undefined || allTxSteps === undefined) {
    findings.push({
      severity: 'error',
      code: 'UNKNOWN_STEP_OUTPUT',
      message: `Step output reference "${refPath}" can only be used inside a transaction step.`,
      location,
    })
    return
  }
  if (stepId === '' || !allTxSteps.has(stepId)) {
    findings.push({
      severity: 'error',
      code: 'UNKNOWN_STEP_OUTPUT',
      message: `Transaction "${txId}" references undeclared step output "${refPath}".`,
      location,
    })
    return
  }
  const prior = priorSteps.get(stepId)
  if (prior === undefined) {
    findings.push({
      severity: 'error',
      code: 'UNKNOWN_STEP_OUTPUT',
      message: `Transaction "${txId}" references step "${stepId}" before it runs.`,
      location,
    })
    return
  }
  const field = parts[1]
  const allowedFields = stepFixedOutputs(prior)
  if (field !== undefined && allowedFields !== undefined && !allowedFields.has(field)) {
    findings.push({
      severity: 'error',
      code: 'UNKNOWN_STEP_OUTPUT',
      message: `Step "${stepId}" (${prior.kind}) does not produce output field "${field}".`,
      location,
    })
  }
}

function parseTransactionLocation(
  location: string,
): { readonly txId: string; readonly stepIndex: number } | undefined {
  const match = /^transactions\.([^.]+)\.steps\.(\d+)(?:\.|$)/.exec(location)
  if (!match?.[1] || !match[2]) {
    return undefined
  }
  return { txId: match[1], stepIndex: Number.parseInt(match[2], 10) }
}

function collectExprStepRefs(expr: BindingExpr): readonly string[] {
  if (expr === null || typeof expr !== 'object' || Array.isArray(expr)) {
    return []
  }
  if ('$step' in expr) {
    return [expr.$step]
  }
  if ('$template' in expr) {
    return extractTemplateRefs(expr.$template)
      .filter((r): r is { readonly kind: 'step'; readonly path: string } => r.kind === 'step')
      .map((r) => r.path)
  }
  return []
}

function checkUnknownStatePaths(
  expr: BindingExpr,
  location: string,
  env: StaticTypeEnv,
  findings: LintFinding[],
): void {
  for (const ref of extractBindingExprRefs(expr)) {
    if (ref.kind !== 'state') {
      continue
    }
    const root = rootOfPath(ref.path)
    if (root !== '' && !env.knownStateKeys.has(root)) {
      findings.push({
        severity: 'error',
        code: 'UNKNOWN_FIELD_PATH',
        message: `Expression references undeclared state path "${ref.path}". Declare "${root}" in initialState or bind a form/action writer.`,
        location,
      })
    }
  }
}

function checkExprStepOutputs(
  expr: BindingExpr,
  location: string,
  txStepMaps: ReadonlyMap<string, readonly TransactionStepSpec[]>,
  findings: LintFinding[],
): void {
  const stepRefs = collectExprStepRefs(expr)
  if (stepRefs.length === 0) {
    return
  }
  const txLoc = parseTransactionLocation(location)
  const steps = txLoc ? txStepMaps.get(txLoc.txId) : undefined
  const allTxSteps = steps !== undefined ? new Map(steps.map((s) => [s.id, s])) : undefined
  const priorSteps =
    steps !== undefined && txLoc !== undefined
      ? new Map(steps.slice(0, txLoc.stepIndex).map((s) => [s.id, s]))
      : undefined
  for (const refPath of stepRefs) {
    validateStepRef({
      refPath,
      location,
      txId: txLoc?.txId,
      priorSteps,
      allTxSteps,
      findings,
    })
  }
}

function buildStaticTypeEnv(spec: StackSpec): StaticTypeEnv {
  const knownStateKeys = new Set<string>(BUILTIN_STATE_KEYS)
  const stateTypes = new Map<string, StaticValueType>()
  collectWriterKeysAndTypes(spec, knownStateKeys, stateTypes)
  const baseEnv: StaticTypeEnv = { knownStateKeys, stateTypes, derivedTypes: new Map() }
  const derivedTypes = new Map<string, StaticValueType>()
  for (const [name, expr] of Object.entries(spec.derived ?? {})) {
    derivedTypes.set(name, inferExprType(expr, baseEnv))
  }
  return { knownStateKeys, stateTypes, derivedTypes }
}

/**
 * Runs R13.B4 static field-path, transaction step-output, and expression operand type checking.
 * Emits `UNKNOWN_FIELD_PATH`, `UNKNOWN_STEP_OUTPUT`, and `TYPE_MISMATCH` errors.
 */
export function lintStackStaticTypes(
  spec: StackSpec,
  options?: { readonly checkUnknownFieldPaths?: boolean | undefined },
): LintFinding[] {
  const findings: LintFinding[] = []
  const env = buildStaticTypeEnv(spec)
  const seen = new Set<string>()
  const pushUnique = (finding: LintFinding): void => {
    const key = `${finding.code}:${finding.location}:${finding.message}`
    if (!seen.has(key)) {
      seen.add(key)
      findings.push(finding)
    }
  }
  const txStepMaps = new Map<string, readonly TransactionStepSpec[]>()
  for (const [txId, tx] of Object.entries(spec.transactions ?? {})) {
    txStepMaps.set(txId, tx.steps)
  }

  walkStackSpec(spec, {
    onExpr(expr, ctx) {
      const local: LintFinding[] = []
      if (options?.checkUnknownFieldPaths === true) {
        checkUnknownStatePaths(expr, ctx.location, env, local)
      }
      checkExprStepOutputs(expr, ctx.location, txStepMaps, local)
      checkExprStaticTypes(expr, ctx.location, env, local)
      for (const f of local) {
        pushUnique(f)
      }
    },
    onPredicate(pred, ctx) {
      const local: LintFinding[] = []
      checkPredicateStaticTypes(pred, ctx.location, env, local)
      for (const f of local) {
        pushUnique(f)
      }
    },
  })

  return findings
}
