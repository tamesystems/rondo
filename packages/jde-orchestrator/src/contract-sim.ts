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

function validateTypedValue(
  name: string,
  expectedType: OrchestrationDocument['inputs'][number]['type'],
  value: unknown,
): ContractValidationIssue | undefined {
  if (expectedType === 'Numeric') {
    const num = typeof value === 'number' ? value : Number(String(value))
    if (!Number.isFinite(num)) {
      return {
        field: name,
        severity: 'error',
        message: `Input "${name}" expects Numeric value, got "${String(value)}".`,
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
  if (expectedType === 'String' && typeof value === 'number') {
    return {
      field: name,
      severity: 'warning',
      message: `Input "${name}" is a String (JDE identifier discipline); pass a quoted string to preserve leading zeros.`,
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
  const missing = value === undefined || value === null || value === ''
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
  const resolved: Record<string, unknown> = {}
  for (const tr of step.transformations) {
    resolved[tr.target] = payload[tr.source] ?? tr.defaultValue ?? `<${tr.source}>`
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
      const decision = (stepKey === undefined ? undefined : ruleOverrides[stepKey]) ?? true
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
  const normalizedPayload: Record<string, unknown> = { ...rawPayload }
  const declared = new Set<string>()
  for (const inp of doc.inputs) {
    declared.add(inp.name)
    if (normalizedPayload[inp.name] === undefined && inp.defaultValue !== undefined) {
      normalizedPayload[inp.name] = inp.defaultValue
    }
    validateInputValue(inp.name, inp.type, normalizedPayload[inp.name], inp.required, issues)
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
  const sample: Record<string, unknown> = {}
  for (const inp of doc.inputs) {
    if (inp.defaultValue !== undefined) {
      sample[inp.name] = inp.defaultValue
    } else if (inp.type === 'Numeric') {
      sample[inp.name] = 1
    } else if (inp.type === 'Boolean') {
      sample[inp.name] = true
    } else if (inp.type === 'Array') {
      sample[inp.name] = []
    } else {
      sample[inp.name] = `SAMPLE_${inp.name.toUpperCase().replaceAll(/[^A-Z0-9]/g, '_')}`
    }
  }
  return sample
}
