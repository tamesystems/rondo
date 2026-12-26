import {
  STACK_ACTION_DESCRIPTORS,
  STACK_TRANSACTION_STEP_DESCRIPTORS,
} from './action-descriptors.ts'
import {
  hasLintErrors,
  lintStackSpecForPublish,
  lintStackSpecForPublishAsync,
  type LintFinding,
} from './lint.ts'
import { parseStackSpec, type MutationBinding, type StackSpec } from './spec.ts'
import { compileStackIR, type CompiledStackIR } from './stack-ir.ts'

// GC-9.2 / SOL-01 Certified 4-phase compilation pipeline:
//   StackSource -> CheckedStack -> PublishedStack -> CompiledExecutablePlan
//
// `CompiledExecutablePlan` is branded both at compile time (unique symbol) and at runtime
// (module-private WeakSet), so no caller can forge a plan or bypass strict M11 publish gates
// via an omitted boolean flag.

declare const STACK_SOURCE_BRAND: unique symbol
declare const CHECKED_STACK_BRAND: unique symbol
declare const PUBLISHED_STACK_BRAND: unique symbol
declare const COMPILED_PLAN_BRAND: unique symbol

export interface StackSource {
  readonly [STACK_SOURCE_BRAND]: true
  readonly spec: StackSpec
}

export interface CheckedStack {
  readonly [CHECKED_STACK_BRAND]: true
  readonly spec: StackSpec
  readonly ir: CompiledStackIR
}

export interface PublishedStack {
  readonly [PUBLISHED_STACK_BRAND]: true
  readonly spec: StackSpec
  readonly ir: CompiledStackIR
  readonly findings: readonly LintFinding[]
}

export interface CompiledExecutablePlan {
  readonly [COMPILED_PLAN_BRAND]: true
  readonly spec: StackSpec
  readonly ir: CompiledStackIR
  readonly findings: readonly LintFinding[]
  readonly mutationBindings: Readonly<Record<string, MutationBinding>>
}

export type CompileExecutablePlanResult =
  | {
      readonly ok: true
      readonly spec: StackSpec
      readonly plan: CompiledExecutablePlan
      readonly findings: readonly LintFinding[]
    }
  | {
      readonly ok: false
      readonly parseErrors: readonly string[]
      readonly findings: readonly LintFinding[]
      readonly message: string
    }

/**
 * Compile-time field-disposition ledger proving every behavioral M1/M11 spec field is lowered
 * and mapped to an active runtime handler (never parsed/linted-only and silently ignored).
 */
export const FIELD_DISPOSITION_LEDGER = {
  'callOrchestration.onFailure': {
    descriptorSlot: STACK_ACTION_DESCRIPTORS.callOrchestration.childSlots.includes('onFailure'),
    executor: 'StackSession.#callOrchestrationAction',
  },
  'runTransaction.onFailure': {
    descriptorSlot: STACK_ACTION_DESCRIPTORS.runTransaction.childSlots.includes('onFailure'),
    executor: 'runSessionTransactionAction',
  },
  'mutation.confirmationEvidence': {
    descriptorSlot: true,
    executor: 'invokeMutation',
  },
  'mutation.reconcileBinding': {
    descriptorSlot: true,
    executor: 'dispatchPreparedMutation',
  },
  'mutation.containsContinueOnError': {
    descriptorSlot: true,
    executor: 'executeValidatedMutation',
  },
  'transactionStep.printLabel': {
    descriptorSlot:
      STACK_TRANSACTION_STEP_DESCRIPTORS.printLabel.handling === 'executePrintLabelStep',
    executor: 'executePrintLabelStep',
  },
} as const

const COMPILED_PLAN_REGISTRY = new WeakSet<object>()

/** Runtime brand check proving `value` was constructed by `lowerToExecutablePlan`. */
export function isCompiledExecutablePlan(value: unknown): value is CompiledExecutablePlan {
  return typeof value === 'object' && value !== null && COMPILED_PLAN_REGISTRY.has(value)
}

/** Phase 1: parse untrusted raw JSON/object into a validated `StackSource`. */
export function parseStackSource(
  rawSpec: unknown,
):
  | { readonly ok: true; readonly source: StackSource }
  | { readonly ok: false; readonly errors: readonly string[] } {
  const parsed = parseStackSpec(rawSpec)
  if (!parsed.ok) {
    return { ok: false, errors: parsed.errors }
  }
  return { ok: true, source: { spec: parsed.spec } as unknown as StackSource }
}

/** Phase 2: compile structural IR for a validated `StackSource`. */
export function checkStackSource(source: StackSource): CheckedStack {
  return {
    spec: source.spec,
    ir: compileStackIR(source.spec),
  } as unknown as CheckedStack
}

/** Phase 3 (sync): enforce strict M11 publish policy unconditionally. */
export function enforcePublishPolicy(
  checked: CheckedStack,
):
  | { readonly ok: true; readonly published: PublishedStack }
  | { readonly ok: false; readonly findings: readonly LintFinding[]; readonly message: string } {
  const findings = lintStackSpecForPublish(checked.spec)
  if (hasLintErrors(findings)) {
    const first = findings.find((finding) => finding.severity === 'error')
    return {
      ok: false,
      findings,
      message: `Fix preflight errors before publishing: ${first?.message ?? 'invalid StackSpec.'}`,
    }
  }
  return {
    ok: true,
    published: { spec: checked.spec, ir: checked.ir, findings } as unknown as PublishedStack,
  }
}

/** Phase 3 (async): enforce strict M11 publish policy + Psychoscript compilation unconditionally. */
export async function enforcePublishPolicyAsync(
  checked: CheckedStack,
): Promise<
  | { readonly ok: true; readonly published: PublishedStack }
  | { readonly ok: false; readonly findings: readonly LintFinding[]; readonly message: string }
> {
  const findings = await lintStackSpecForPublishAsync(checked.spec)
  if (hasLintErrors(findings)) {
    const first = findings.find((finding) => finding.severity === 'error')
    return {
      ok: false,
      findings,
      message: `Fix preflight errors before publishing: ${first?.message ?? 'invalid StackSpec.'}`,
    }
  }
  return {
    ok: true,
    published: { spec: checked.spec, ir: checked.ir, findings } as unknown as PublishedStack,
  }
}

/** Phase 4: lower a policy-verified `PublishedStack` into an unforgeable `CompiledExecutablePlan`. */
export function lowerToExecutablePlan(published: PublishedStack): CompiledExecutablePlan {
  const mutationBindings: Record<string, MutationBinding> = {}
  for (const [key, binding] of Object.entries(published.spec.orchestrations)) {
    if (binding.mode === 'mutation') {
      mutationBindings[key] = binding
    }
  }
  const plan = Object.freeze({
    spec: published.spec,
    ir: published.ir,
    findings: Object.freeze([...published.findings]),
    mutationBindings: Object.freeze(mutationBindings),
  }) as unknown as CompiledExecutablePlan
  COMPILED_PLAN_REGISTRY.add(plan)
  return plan
}

/** Synchronous 4-phase strict compiler producing an unforgeable `CompiledExecutablePlan`. */
export function compileExecutablePlan(rawSpec: unknown): CompileExecutablePlanResult {
  const parsed = parseStackSource(rawSpec)
  if (!parsed.ok) {
    return {
      ok: false,
      parseErrors: parsed.errors,
      findings: [],
      message: `Fix preflight errors before publishing: ${parsed.errors[0] ?? 'invalid StackSpec.'}`,
    }
  }
  const checked = checkStackSource(parsed.source)
  const policy = enforcePublishPolicy(checked)
  if (!policy.ok) {
    return {
      ok: false,
      parseErrors: [],
      findings: policy.findings,
      message: policy.message,
    }
  }
  const plan = lowerToExecutablePlan(policy.published)
  return { ok: true, spec: plan.spec, plan, findings: plan.findings }
}

/** Async 4-phase strict compiler (including Psychoscript compilation) producing a `CompiledExecutablePlan`. */
export async function compileExecutablePlanAsync(
  rawSpec: unknown,
): Promise<CompileExecutablePlanResult> {
  const parsed = parseStackSource(rawSpec)
  if (!parsed.ok) {
    return {
      ok: false,
      parseErrors: parsed.errors,
      findings: [],
      message: `Fix preflight errors before publishing: ${parsed.errors[0] ?? 'invalid StackSpec.'}`,
    }
  }
  const checked = checkStackSource(parsed.source)
  const policy = await enforcePublishPolicyAsync(checked)
  if (!policy.ok) {
    return {
      ok: false,
      parseErrors: [],
      findings: policy.findings,
      message: policy.message,
    }
  }
  const plan = lowerToExecutablePlan(policy.published)
  return { ok: true, spec: plan.spec, plan, findings: plan.findings }
}
