import { extractBindingExprRefs, extractTemplateRefs } from './binding-refs.ts'
import { getJdeOrchestrationContract } from './jde-contract-registry.ts'
import { JDE_DATA_DICTIONARY } from './jde-metadata.ts'
import { detectReplyShape, inferColumnFormat } from './reply-inspect.ts'
import type { LintFinding } from './lint.ts'
import type { BindingExpr, PredicateExpr, StackSpec, TransactionStepSpec } from './spec.ts'
import { walkStackSpec } from './stack-ir.ts'

// R13.B4 static field-path, transaction step-output, and expression operand type checking (GC-3.5).
// Builds a static environment from `initialState`, form fields, block/action/resource/signal
// writers, and transaction steps, then checks nested `$state` paths, `$step` / `{{step.*}}` refs,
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
  numeric: 'number',
  decimal: 'number',
  percent: 'number',
  string: 'string',
  boolean: 'boolean',
  array: 'array',
  object: 'object',
  jdejulian: 'date',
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

type Types = Map<string, StaticValueType>
interface BindingTypes {
  inputs: Types
  outputs: Types
  resultPath: string
}

interface StaticTypeEnv {
  readonly stepTypes: Types
  readonly openRows: Set<string>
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
    return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? 'date' : 'string'
  }
  return typeof value === 'object' && value !== null ? 'object' : 'unknown'
}

function inferFieldKindType(kind = ''): StaticValueType {
  const key = Object.hasOwn(FIELD_KIND_TYPES, kind) ? kind : kind.toLowerCase()
  return Object.hasOwn(FIELD_KIND_TYPES, key) ? (FIELD_KIND_TYPES[key] ?? 'unknown') : 'unknown'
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

// The path segment 0 stands for any row. Display formatting never parses a string amount.
function sampleTypes(types: Types, path: string, value: unknown, depth = 0): void {
  types.set(path, inferLiteralType(value))
  if (depth >= 16 || value === null || typeof value !== 'object') {
    return
  }
  const prefix = path ? path + '.' : ''
  if (Array.isArray(value)) {
    const { columns, sampleRows } = detectReplyShape(value)
    for (const { key, format } of columns) {
      const sample = sampleRows?.map((row) => row[key]).find((v) => v != null && v !== '')
      const cell = prefix + '0.' + key
      sampleTypes(types, cell, sample, depth + 1)
      if (['date', 'jdeJulian'].includes(format)) {
        types.set(cell, 'date')
      }
    }
    return
  }
  for (const [key, child] of Object.entries(value)) {
    sampleTypes(types, prefix + key, child, depth + 1)
  }
}

// Starter forms preserve numeric JDE identifiers as text to retain leading zeros.
function textIdentifier(name: string, expected: StaticValueType, actual: StaticValueType) {
  return expected === 'number' && actual === 'string' && inferColumnFormat(name, [1]) === 'text'
}

function bindingTypes(spec: StackSpec, replies: Readonly<Record<string, unknown>>) {
  const bindings = new Map<string, BindingTypes>()
  for (const [key, binding] of Object.entries(spec.orchestrations)) {
    const contract = getJdeOrchestrationContract(binding.name)
    const inputs: Types = new Map()
    const outputs: Types = new Map()
    if (Object.hasOwn(replies, key)) {
      sampleTypes(outputs, '', replies[key])
    }
    for (const field of binding.declaredInputs ?? contract?.inputs ?? []) {
      inputs.set(field.name, inferFieldKindType(field.type))
    }
    for (const field of binding.declaredOutputs ?? contract?.outputs ?? []) {
      outputs.set(field.name, inferFieldKindType(field.type))
    }
    bindings.set(key, { inputs, outputs, resultPath: binding.resultPath ?? '' })
  }
  return bindings
}

function copyTypes(source: Types, prefix: string, target: Types, key: string) {
  for (const [path, type] of source) {
    if (path === prefix) {
      target.set(key, type)
    } else if (!prefix || path.startsWith(prefix + '.')) {
      target.set(key + '.' + (prefix ? path.slice(prefix.length + 1) : path), type)
    }
  }
}

function formType(field: import('./spec.ts').FormFieldSpec): StaticValueType {
  const dd = JDE_DATA_DICTIONARY.find((entry) => entry.alias === field.ddAlias?.toUpperCase())
  if (field.udc || dd?.preserveLeadingZeros || dd?.udc) {
    return 'string'
  }
  if ((field.decimals ?? dd?.decimals) !== undefined) {
    return 'number'
  }
  return inferFieldKindType(dd?.fieldKind ?? field.kind)
}

function collectWriterKeysAndTypes(
  spec: StackSpec,
  knownKeys: Set<string>,
  bindings: Map<string, BindingTypes>,
  stateTypes: Map<string, StaticValueType>,
): Set<string> {
  const selections = new Map<string, string>()
  const external = new Set<string>()
  const addKey = (raw: string | undefined, inferred: StaticValueType = 'unknown') => {
    const root = rootOfPath(raw)
    if (root === '') {
      return
    }
    knownKeys.add(root)
    mergeStaticType(stateTypes, raw?.trim() ?? root, inferred)
  }
  function bind(key: string | undefined, target: string | undefined) {
    addKey(target)
    const binding = key && bindings.get(key)
    if (target && binding) {
      const prefix = binding.resultPath ? binding.resultPath + '.0.' : '0.'
      const sampled = Array.from(binding.outputs.keys()).some((path) => path.startsWith(prefix))
      const result = binding.outputs.get(binding.resultPath)
      if (!sampled && (!binding.outputs.size || result === 'array')) {
        external.add(target)
      }
      copyTypes(binding.outputs, binding.resultPath, stateTypes, target)
    }
  }
  for (const [k, v] of Object.entries(spec.initialState)) {
    addKey(k)
    sampleTypes(stateTypes, k, v)
  }
  for (const param of spec.urlParams ?? []) {
    addKey(param, 'unknown')
  }
  for (const sig of Object.values(spec.signals ?? {})) {
    addKey(sig.targetStateKey, 'unknown')
  }
  for (const tx of Object.values(spec.transactions ?? {})) {
    for (const step of tx.steps) {
      if (step.kind === 'orchestration') {
        bind(step.binding, step.targetStateKey)
      }
    }
  }
  walkStackSpec(spec, {
    onResource(key, res) {
      bind(res.binding, res.targetStateKey?.trim() || key)
    },
    onField(field) {
      addKey(field.stateKey)
      stateTypes.set(field.stateKey, formType(field))
      for (const rule of field.scanRules ?? []) {
        addKey(rule.targetStateKey, 'string')
      }
    },
    onBlock(block) {
      if (block.kind === 'table' || block.kind === 'chart') {
        addKey(block.rowsPath, 'array')
        if (block.kind === 'table') {
          const key = block.rowsPath + '.0'
          if (block.selectStateKey) {
            selections.set(block.selectStateKey, block.rowsPath)
            addKey(block.selectStateKey, 'object')
          }
          for (const col of block.columns) {
            const path = key + '.' + col.key
            if (!stateTypes.has(path)) {
              stateTypes.set(path, inferFieldKindType(col.format ?? col.editType))
            }
          }
        }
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
        bind(action.binding, action.targetStateKey)
      } else if (action.type === 'runUbe') {
        addKey(action.targetStateKey, 'object')
      } else if (action.type === 'collection') {
        addKey(action.target, 'array')
      } else if (action.type === 'scanMatch') {
        addKey(action.rowsPath, 'array')
        addKey(action.targetStateKey, 'object')
        if (action.targetStateKey) {
          selections.set(action.targetStateKey, action.rowsPath)
        }
      }
    },
  })
  const openRows = new Set<string>()
  const snapshot = new Map(stateTypes)
  selections.forEach((rows, key) => {
    // Bound grids may omit hidden service fields from their display columns.
    copyTypes(snapshot, rows + '.0', stateTypes, key)
    if (external.has(rows)) {
      openRows.add(rows + '.0').add(key)
    }
  })
  return openRows
}

function inferObjectExprType(
  expr: Exclude<BindingExpr, string | number | boolean | null>,
  env: StaticTypeEnv,
): StaticValueType {
  if ('$state' in expr) {
    return env.stateTypes.get(expr.$state.replace(/\.\d+(?=\.|$)/g, '.0')) ?? 'unknown'
  }
  if ('$today' in expr) {
    return 'date'
  }
  if ('$step' in expr) {
    return env.stepTypes.get(expr.$step) ?? 'unknown'
  }
  if ('$derived' in expr) {
    return env.derivedTypes.get(expr.$derived) ?? 'unknown'
  }
  if (['$math', '$sum', '$count'].some((key) => key in expr)) {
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
  return t !== 'unknown' && t !== 'number'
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
  const targetType = env.stateTypes.get(expr.$sum.from)
  const field = env.stateTypes.get(expr.$sum.from + '.0.' + expr.$sum.field)
  if (field && isNonNumericStaticType(field)) {
    const message = `"${expr.$sum.field}" has type "${field}". Choose a number to sum.`
    findings.push({ severity: 'error', code: 'TYPE_MISMATCH', message, location })
  }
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
  return t !== 'date' && isNonNumericStaticType(t)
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

function mismatch(a: StaticValueType, b: StaticValueType) {
  return a !== b && a !== 'unknown' && b !== 'unknown'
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
  if (!isStringCompareOp(pred.op) && mismatch(leftType, rightType)) {
    const message = `Cannot compare "${leftType}" and "${rightType}" with "${pred.op}".`
    findings.push({ severity: 'error', code: 'TYPE_MISMATCH', message, location })
    return
  }
  if (isNumericCompareOp(pred.op)) {
    checkNumericCompareOperands(pred.op, leftType, rightType, location, findings)
    return
  }
  if (isStringCompareOp(pred.op) && ['boolean', 'number', 'date'].includes(leftType)) {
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

function outputFields(binding: BindingTypes | undefined) {
  if (!binding?.outputs.size) {
    return undefined
  }
  const fields = new Set(Array.from(binding.outputs.keys(), rootOfPath))
  return binding.resultPath ? fields.add('value') : fields
}

function validateStepRef(options: {
  readonly bindings: Map<string, BindingTypes>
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
  const allowedFields =
    prior.kind === 'orchestration'
      ? outputFields(options.bindings.get(prior.binding))
      : stepFixedOutputs(prior)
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
  if (typeof expr === 'string') {
    return collectExprStepRefs({ $template: expr })
  }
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

function missingField(path: string, env: StaticTypeEnv) {
  const parts = path.replace(/\.\d+(?=\.|$)/g, '.0').split('.')
  while (parts.length > 1) {
    const key = parts.join('.')
    parts.pop()
    const parent = parts.join('.')
    if (env.openRows.has(parent) || env.stateTypes.has(key)) {
      return false
    }
    const fields = Array.from(env.stateTypes.keys()).filter((p) => p.startsWith(parent + '.'))
    if (fields.length) {
      return !fields.some((p) => p.startsWith(key + '.'))
    }
  }
  return false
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
    if (root !== '' && (!env.knownStateKeys.has(root) || missingField(ref.path, env))) {
      findings.push({
        severity: 'error',
        code: 'UNKNOWN_FIELD_PATH',
        message: `Expression references undeclared state path "${ref.path}". Check the state key and field names.`,
        location,
      })
    }
  }
}

function checkExprStepOutputs(
  expr: BindingExpr,
  location: string,
  bindings: Map<string, BindingTypes>,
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
      bindings,
      refPath,
      location,
      txId: txLoc?.txId,
      priorSteps,
      allTxSteps,
      findings,
    })
  }
}

function buildStaticTypeEnv(spec: StackSpec, bindings: Map<string, BindingTypes>): StaticTypeEnv {
  const knownStateKeys = new Set<string>(BUILTIN_STATE_KEYS)
  const stateTypes = new Map<string, StaticValueType>()
  const openRows = collectWriterKeysAndTypes(spec, knownStateKeys, bindings, stateTypes)
  const derivedTypes = new Map<string, StaticValueType>()
  const stepTypes: Types = new Map()
  const env = { knownStateKeys, stateTypes, derivedTypes, stepTypes, openRows }
  let previous = -1
  while (previous !== derivedTypes.size) {
    previous = derivedTypes.size
    for (const [name, expr] of Object.entries(spec.derived ?? {})) {
      const type = inferExprType(expr, env)
      if (type !== 'unknown') {
        derivedTypes.set(name, type)
      }
    }
  }
  return env
}

/**
 * Runs R13.B4 static field-path, transaction step-output, and expression operand type checking.
 * Emits `UNKNOWN_FIELD_PATH`, `UNKNOWN_STEP_OUTPUT`, and `TYPE_MISMATCH` errors.
 */
export function lintStackStaticTypes(
  spec: StackSpec,
  options?: {
    readonly checkUnknownFieldPaths?: boolean | undefined
    /** Recorded AIS reply bodies by binding key. */
    readonly recordedReplies?: Readonly<Record<string, unknown>>
  },
): LintFinding[] {
  const findings: LintFinding[] = []
  const bindings = bindingTypes(spec, options?.recordedReplies ?? {})
  const env = buildStaticTypeEnv(spec, bindings)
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

  function checkInputs(key: string, inputs: Record<string, BindingExpr>, location: string) {
    const declared = bindings.get(key)?.inputs
    for (const [name, expr] of Object.entries(inputs)) {
      const expected = declared?.get(name)
      const token =
        typeof expr === 'string' && /^{{[^{}]+}}$/.test(expr)
          ? extractTemplateRefs(expr)[0]
          : undefined
      const actual = inferExprType(token?.kind === 'state' ? { $state: token.path } : expr, env)
      if (expected && mismatch(expected, actual) && !textIdentifier(name, expected, actual)) {
        const message = `Input "${name}" expects "${expected}" but receives "${actual}".`
        pushUnique({ severity: 'error', code: 'TYPE_MISMATCH', message, location })
      }
    }
  }
  walkStackSpec(spec, {
    onResource(_key, res, location) {
      if (res.binding && res.params) {
        checkInputs(res.binding, res.params, location)
      }
    },
    onAction(action, _trigger, ctx) {
      if (action.type === 'callOrchestration') {
        checkInputs(action.binding, action.inputs, ctx.location)
      }
    },
    onTransaction(_key, tx, location) {
      env.stepTypes.clear()
      for (const [index, step] of tx.steps.entries()) {
        if ('binding' in step) {
          checkInputs(step.binding, step.inputs, location + '.steps.' + index + '.inputs')
        }
        if (step.kind === 'orchestration') {
          const output = bindings.get(step.binding)?.outputs
          if (output) {
            copyTypes(output, '', env.stepTypes, step.id)
          }
        }
      }
    },
    onExpr(expr, ctx) {
      const local: LintFinding[] = []
      if (options?.checkUnknownFieldPaths !== false) {
        checkUnknownStatePaths(expr, ctx.location, env, local)
      }
      checkExprStepOutputs(expr, ctx.location, bindings, txStepMaps, local)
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
