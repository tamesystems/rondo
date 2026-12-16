import {
  compileStackIR,
  resolveStackTargets,
  type StackSpec,
  type StackTarget,
} from '@tamesystems/rondo-stacks/core'

import type { OrchestrationDocument, OrchestrationStepNode } from './graph-ir.ts'
import type { StepKey } from './step-index.ts'

// Cross-Stack reverse impact analysis, input/output contract drift detection, and local
// dry-run contract validation + branch trace simulator.

export interface StackOrchestrationUsage {
  readonly stackId: string
  readonly stackTitle: string
  readonly targets: readonly StackTarget[]
  readonly bindingKey: string
  readonly orchestrationName: string
  readonly mode: 'query' | 'mutation'
  readonly driftWarnings: readonly string[]
}

export interface ContractValidationIssue {
  readonly field: string
  readonly severity: 'error' | 'warning'
  readonly message: string
}

export interface DryRunTraceStep {
  readonly stepId: string
  readonly stepKey?: StepKey | undefined
  readonly stepName: string
  readonly stepType: string
  readonly branchDecision?: 'true' | 'false' | undefined
  readonly resolvedInputs: Readonly<Record<string, unknown>>
  readonly note: string
}

export interface ContractDryRunResult {
  readonly valid: boolean
  readonly issues: readonly ContractValidationIssue[]
  readonly normalizedPayload: Readonly<Record<string, unknown>>
  readonly trace: readonly DryRunTraceStep[]
}

function normalizeOrchKey(raw: string): string {
  return raw.trim().toLowerCase()
}

function computeDriftWarningsForCallSites(
  declaredInputs: ReadonlySet<string>,
  requiredInputs: readonly string[],
  spec: StackSpec,
  bindingKey: string,
): readonly string[] {
  if (declaredInputs.size === 0) {
    return []
  }
  const sites = compileStackIR(spec).orchestrationCalls.filter(
    (call) => call.bindingKey === bindingKey && call.trigger !== 'script',
  )
  if (sites.length === 0) {
    return []
  }
  const warnings: string[] = []
  const seen = new Set<string>()
  const pushUnique = (msg: string) => {
    if (!seen.has(msg)) {
      seen.add(msg)
      warnings.push(msg)
    }
  }
  const multiSite = sites.length > 1
  for (const site of sites) {
    const mapped = new Set(site.mappedInputs)
    if (mapped.size === 0 && requiredInputs.length === 0) {
      continue
    }
    const prefix = multiSite ? `${site.location}: ` : ''
    for (const sent of mapped) {
      if (!declaredInputs.has(sent)) {
        pushUnique(`${prefix}Stack maps unknown input "${sent}" not declared on orchestration.`)
      }
    }
    for (const req of requiredInputs) {
      if (!mapped.has(req)) {
        pushUnique(`${prefix}Required orchestration input "${req}" is not mapped by Stack.`)
      }
    }
  }
  return warnings
}

/**
 * Traces which E1 Stacks (`e1`, `android`, `ios`) consume a given orchestration and detects
 * input contract drift (unknown inputs sent by a Stack or required orchestration inputs omitted).
 */
export function traceOrchestrationImpact(
  doc: OrchestrationDocument,
  stacks: readonly StackSpec[],
): readonly StackOrchestrationUsage[] {
  const targetsToMatch = new Set([normalizeOrchKey(doc.name), normalizeOrchKey(doc.omwObjectName)])
  const declaredInputs = new Set(doc.inputs.map((i) => i.name))
  const requiredInputs = doc.inputs.filter((i) => i.required === true).map((i) => i.name)
  const usages: StackOrchestrationUsage[] = []

  for (const stack of stacks) {
    const stackTargets = resolveStackTargets(stack)
    for (const [bindingKey, binding] of Object.entries(stack.orchestrations)) {
      if (binding.dataService !== undefined || binding.formService !== undefined) {
        continue
      }
      if (!targetsToMatch.has(normalizeOrchKey(binding.name))) {
        continue
      }
      usages.push({
        stackId: stack.meta.id,
        stackTitle: stack.meta.title,
        targets: stackTargets,
        bindingKey,
        orchestrationName: binding.name,
        mode: binding.mode,
        driftWarnings: computeDriftWarningsForCallSites(
          declaredInputs,
          requiredInputs,
          stack,
          bindingKey,
        ),
      })
    }
  }
  return usages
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
  stepKeyOf: (step: OrchestrationStepNode) => StepKey | undefined,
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
        ...(stepKey === undefined ? {} : { stepKey }),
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
        ...(stepKey === undefined ? {} : { stepKey }),
        stepName: step.name,
        stepType: step.type,
        resolvedInputs,
        note: describeNonRuleStep(step),
      })
    }
  }
}

/**
 * Validates a sample JSON input payload against an OrchestrationDocument's input schema and
 * simulates step-by-step execution across Rule branches locally without calling JDE.
 */
export function validateAndSimulateContract(
  doc: OrchestrationDocument,
  rawPayload: Readonly<Record<string, unknown>>,
  ruleOverrides: Readonly<Record<string, boolean>>,
  stepKeyOf: (step: OrchestrationStepNode) => StepKey | undefined,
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

/** Builds a clean sample JSON payload from an OrchestrationDocument's declared inputs. */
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
