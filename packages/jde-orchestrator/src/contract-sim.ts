import type { OrchestrationDocument, OrchestrationStepNode } from './graph-ir.ts'

// Offline contract validation and local dry-run branch simulator for JD Edwards Orchestrations.

/**
 * Input contract validation finding produced by `validateAndSimulateContract`.
 *
 * @public
 */
export interface ContractValidationIssue {
  readonly field: string
  readonly severity: 'error' | 'warning'
  readonly message: string
}

/**
 * Single simulated step recorded during a local dry-run trace.
 *
 * @public
 */
export interface DryRunTraceStep {
  readonly stepId: string
  readonly stepName: string
  readonly stepType: string
  readonly branchDecision?: 'true' | 'false' | undefined
  readonly resolvedInputs: Readonly<Record<string, unknown>>
  readonly note: string
}

/**
 * Result of offline input contract validation and step-by-step branch simulation.
 *
 * @public
 */
export interface ContractDryRunResult {
  readonly valid: boolean
  readonly issues: readonly ContractValidationIssue[]
  readonly normalizedPayload: Readonly<Record<string, unknown>>
  readonly trace: readonly DryRunTraceStep[]
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function ownValue<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function matchesShape(type: string, value: unknown): boolean {
  return (
    (type !== 'Object' || isPlainRecord(value)) &&
    (type !== 'Array' || Array.isArray(value)) &&
    (type !== 'String' || typeof value === 'string')
  )
}

function validateTypedValue(
  name: string,
  expectedType: OrchestrationDocument['inputs'][number]['type'],
  value: unknown,
): ContractValidationIssue | undefined {
  if (expectedType === 'Numeric') {
    const num = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
    if (!Number.isFinite(num)) {
      return {
        field: name,
        severity: 'error',
        message: `Input "${name}" expects a Numeric value.`,
      }
    }
  }
  if (
    expectedType === 'Boolean' &&
    typeof value !== 'boolean' &&
    value !== 'true' &&
    value !== 'false'
  ) {
    return {
      field: name,
      severity: 'error',
      message: `Input "${name}" expects Boolean value.`,
    }
  }
  if (!matchesShape(expectedType, value)) {
    return {
      field: name,
      severity: 'error',
      message: `Input "${name}" must match the declared type ${expectedType}.`,
    }
  }
  return undefined
}

function validateInputValue(
  name: string,
  expectedType: OrchestrationDocument['inputs'][number]['type'],
  value: unknown,
  required: boolean | undefined,
  issues: ContractValidationIssue[],
): void {
  const missing = value === undefined || value === null || (required === true && value === '')
  if (missing) {
    if (required === true) {
      issues.push({
        field: name,
        severity: 'error',
        message: `Required input "${name}" is missing.`,
      })
    }
    return
  }
  const typeIssue = validateTypedValue(name, expectedType, value)
  if (typeIssue !== undefined) {
    issues.push(typeIssue)
  }
}

function resolveStepInputs(
  step: OrchestrationStepNode,
  payload: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const resolved = Object.create(null) as Record<string, unknown>
  for (const tr of step.transformations) {
    resolved[tr.target] = ownValue(payload, tr.source) ?? tr.defaultValue ?? `<${tr.source}>`
  }
  return resolved
}

function describeNonRuleStep(step: OrchestrationStepNode): string {
  if (!step.udoName) {
    return `Executes ${step.type} step.`
  }
  const iterSuffix = step.iterateOver ? ` iterating over ${step.iterateOver}` : ''
  return `Invokes ${step.type} (${step.udoName})${iterSuffix}.`
}

function simulateSteps(
  steps: readonly OrchestrationStepNode[],
  payload: Readonly<Record<string, unknown>>,
  ruleOverrides: Readonly<Record<string, boolean>>,
  stepKeyOf: (step: OrchestrationStepNode) => string | undefined,
  trace: DryRunTraceStep[],
): void {
  for (const step of steps) {
    const resolvedInputs = resolveStepInputs(step, payload)
    const stepKey = stepKeyOf(step)
    if (step.type === 'Rule') {
      const decision =
        (stepKey === undefined ? undefined : ownValue(ruleOverrides, stepKey)) ?? true
      const branchSteps = decision ? step.trueActions : step.falseActions
      trace.push({
        stepId: step.id,
        stepName: step.name,
        stepType: step.type,
        branchDecision: decision ? 'true' : 'false',
        resolvedInputs,
        note: `Rule evaluated to ${decision ? 'TRUE' : 'FALSE'} branch (${branchSteps.length} ${branchSteps.length === 1 ? 'step' : 'steps'}).`,
      })
      simulateSteps(branchSteps, payload, ruleOverrides, stepKeyOf, trace)
    } else {
      trace.push({
        stepId: step.id,
        stepName: step.name,
        stepType: step.type,
        resolvedInputs,
        note: describeNonRuleStep(step),
      })
    }
  }
}

/**
 * Validates a sample JSON input payload against an `OrchestrationDocument` input schema and
 * simulates step-by-step execution across `Rule` branches locally without calling JDE.
 * Date, File and Unknown inputs are checked for required presence only.
 *
 * @public
 */
export function validateAndSimulateContract(
  doc: OrchestrationDocument,
  rawPayload: Readonly<Record<string, unknown>>,
  ruleOverrides: Readonly<Record<string, boolean>>,
  stepKeyOf: (step: OrchestrationStepNode) => string | undefined,
): ContractDryRunResult {
  const issues: ContractValidationIssue[] = []
  const normalizedPayload: Record<string, unknown> = Object.assign(
    Object.create(null) as Record<string, unknown>,
    rawPayload,
  )
  const declared = new Set<string>()
  for (const inp of doc.inputs) {
    declared.add(inp.name)
    let value = ownValue(normalizedPayload, inp.name)
    if (value === undefined && inp.defaultValue !== undefined) {
      value = inp.defaultValue
      normalizedPayload[inp.name] = value
    }
    validateInputValue(inp.name, inp.type, value, inp.required, issues)
  }
  for (const key of Object.keys(rawPayload)) {
    if (declared.size > 0 && !declared.has(key)) {
      issues.push({
        field: key,
        severity: 'warning',
        message: `Payload includes undeclared input "${key}" not listed on orchestration.`,
      })
    }
  }
  const trace: DryRunTraceStep[] = []
  simulateSteps(doc.steps, normalizedPayload, ruleOverrides, stepKeyOf, trace)
  return {
    valid: !issues.some((i) => i.severity === 'error'),
    issues,
    normalizedPayload,
    trace,
  }
}

/**
 * Builds a clean sample JSON payload from an `OrchestrationDocument` declared input list.
 *
 * @public
 */
export function buildSampleContractPayload(doc: OrchestrationDocument): Record<string, unknown> {
  const sample = Object.create(null) as Record<string, unknown>
  for (const inp of doc.inputs) {
    if (inp.type === 'Object') {
      sample[inp.name] = {}
    } else if (inp.type === 'Array') {
      sample[inp.name] = []
    } else if (inp.defaultValue !== undefined) {
      sample[inp.name] = inp.defaultValue
    } else if (inp.type === 'Numeric') {
      sample[inp.name] = 1
    } else if (inp.type === 'Boolean') {
      sample[inp.name] = true
    } else {
      sample[inp.name] = `SAMPLE_${inp.name.toUpperCase().replaceAll(/[^A-Z0-9]/g, '_')}`
    }
  }
  return sample
}
