import {
  isClaimedAttempt,
  type ClaimedAttempt,
  type DispatchResult,
} from '@tamesystems/durable-effects'
import {
  assertNever,
  classifyFormServiceReply,
  commitsRowsSeparately,
  evaluatePartialCommit,
  JdeConfigurationError,
  JdeError,
} from '@tamesystems/jde-wire'
import {
  SERVICE_VERSION_2,
  type AisFormServiceRequest,
  type AisFormServiceResult,
  type EnterpriseOne,
  type FormServiceCommand,
  type OrchestrationPayload,
} from '@tamesystems/rondo-host'

import type { StackEffectMode } from './bulk-recovery.ts'
import type { EffectCommitment, EffectCommitmentAuthority } from './effect-commitment.ts'
import type { WriteDestinationPolicy } from './identity-provenance.ts'
import {
  classifyBindingOutcome,
  classifyJdeMutationOutcome,
  classifyThrown,
  type ClassifiedThrownError,
  type JdeOutcome,
} from './classify.ts'
import {
  compileFormServiceWriteIntent,
  compileOrchestrationWriteIntent,
  executeIntent,
  type FormServiceWriteIntent,
  type OrchestrationWriteIntent,
} from './durable-write-capability.ts'
import { formatDisplayValue, readPath } from './eval.ts'
import { buildDataServicePayload, buildOrchestrationPayload } from './payload.ts'
import {
  validateBindingIntent,
  type MutationBinding,
  type OrchestrationBinding,
  type QueryBinding,
} from './spec.ts'
import { isRecord } from './spec-checks.ts'
import { toReadOnlyClient, type ReadOnlyFormServiceRequest } from './transport-ports.ts'

// Intent-typed invocation boundary for all `OrchestrationBinding` executions:
// - `invokeQuery` requires a `QueryBinding` and rejects contradictory mutating Form Service
//   actions BEFORE touching any transport.
// - `invokeMutation` requires a `MutationBinding` AND a live `ClaimedAttempt` minted by
//   `runDurableEffect` / `runDurableSteps`, rejecting unclaimed or non-mutation calls BEFORE
//   touching any transport.
// Both paths settle thrown exceptions through fail-closed `classifyThrown`.

export interface InvokeBindingOptions {
  readonly preparedPayload?: ReturnType<typeof buildOrchestrationPayload> | undefined
  readonly repeatingRows?: readonly Readonly<Record<string, unknown>>[] | undefined
}

export interface InvokeBindingReplied<
  Mode extends OrchestrationBinding['mode'] = OrchestrationBinding['mode'],
> {
  readonly kind: 'replied'
  readonly mode: Mode
  readonly reply: unknown
  readonly extracted: unknown
  readonly error?: JdeError
  readonly readbackPending?: true
  readonly outcome: JdeOutcome
}

export interface InvokeBindingThrown<
  Mode extends OrchestrationBinding['mode'] = OrchestrationBinding['mode'],
> {
  readonly kind: 'thrown'
  readonly mode: Mode
  readonly error: unknown
  readonly thrown: ClassifiedThrownError
}

export type InvokeBindingResult<
  Mode extends OrchestrationBinding['mode'] = OrchestrationBinding['mode'],
> = InvokeBindingReplied<Mode> | InvokeBindingThrown<Mode>

export type InvokeQueryResult = InvokeBindingResult<'query'>
export type InvokeMutationResult = InvokeBindingResult<'mutation'>

export function extractBindingResult(binding: OrchestrationBinding, response: unknown): unknown {
  if (binding.resultPath === undefined || binding.resultPath.trim() === '') {
    return response
  }
  const extracted = readPath(response, binding.resultPath)
  return extracted === undefined ? response : extracted
}

function rejectedNotSent<Mode extends OrchestrationBinding['mode']>(
  mode: Mode,
  message: string,
): InvokeBindingThrown<Mode> {
  const error = new JdeConfigurationError(message)
  return {
    kind: 'thrown',
    mode,
    error,
    thrown: classifyThrown(error),
  }
}

function buildFormServiceRequest(
  binding: OrchestrationBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
): AisFormServiceRequest {
  const fs = binding.formService
  if (fs === undefined) {
    throw new JdeConfigurationError(`Binding "${binding.name}" is missing formService config.`)
  }
  const formActions: FormServiceCommand[] = []
  for (const [inputKey, controlId] of Object.entries(fs.controlMap ?? {})) {
    const val = resolvedInputs[inputKey]
    if (val !== undefined && val !== null) {
      formActions.push({
        command: 'SetControlValue',
        controlID: controlId,
        value: formatDisplayValue(val),
      })
    }
  }
  if (binding.mode === 'mutation' && fs.submitControlId?.trim()) {
    formActions.push({ command: 'DoAction', controlID: fs.submitControlId.trim() })
  }
  return {
    formName: fs.formName,
    version: fs.version,
    formServiceAction: fs.formServiceAction,
    formActions: formActions.length > 0 ? formActions : undefined,
    returnControlIDs: fs.returnControlIDs,
    maxPageSize: fs.maxPageSize !== undefined ? String(fs.maxPageSize) : undefined,
  }
}

/**
 * Compiles a canonical, deep-frozen `DurableWriteIntent` (`formService` or `orchestration`)
 * for a `MutationBinding` BEFORE claiming a durable checkpoint.
 */
export function compileBindingWriteIntent(
  binding: MutationBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
  options?: InvokeBindingOptions,
): FormServiceWriteIntent | OrchestrationWriteIntent {
  const intentError = validateBindingIntent(binding)
  if (intentError !== undefined) {
    throw new JdeConfigurationError(intentError)
  }
  if (binding.formService !== undefined) {
    return compileFormServiceWriteIntent(
      binding.name,
      buildFormServiceRequest(binding, resolvedInputs),
    )
  }
  const payload =
    options?.preparedPayload ??
    buildOrchestrationPayload(binding, resolvedInputs, options?.repeatingRows)
  return compileOrchestrationWriteIntent(binding.name, payload)
}

/**
 * Resolves the exact canonical payload hashed into an `EffectCommitment` for a binding so
 * WYSIWYS confirmation matches the wire intent (`intent.request` for formService mutations,
 * `preparedPayload` for orchestration mutations).
 */
export function resolveBindingCommitmentPayload(
  binding: OrchestrationBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
  preparedPayload: unknown,
): unknown {
  if (binding.mode === 'mutation' && binding.formService !== undefined) {
    return buildFormServiceRequest(binding, resolvedInputs)
  }
  return preparedPayload
}

function classifyFormServiceRawReply(
  mode: OrchestrationBinding['mode'],
  parsed: AisFormServiceResult,
  confirmationEvidence?: MutationBinding['confirmationEvidence'],
): JdeOutcome {
  const wireOutcome = classifyBindingOutcome(mode, parsed.raw)
  const allErrors = [...parsed.errors, ...parsed.sysErrors]
  const classified = classifyFormServiceReply(
    parsed.raw,
    mode === 'mutation' ? 'mutation' : 'read',
    {
      confirmationEvidence,
      errors: allErrors.map((e) => e.description || e.title),
      warnings: parsed.warnings.map((w) => w.description || w.title),
    },
  )
  switch (classified.outcome) {
    case 'confirmed':
      return {
        status: 'success',
        message: classified.message ?? 'Completed.',
        rawBody: wireOutcome.rawBody,
      }
    case 'rejected':
      return {
        status: 'failure',
        message: classified.message ?? wireOutcome.message,
        rawBody: wireOutcome.rawBody,
      }
    case 'uncertain':
      return {
        status: 'unknown',
        message: classified.message ?? wireOutcome.message,
        rawBody: wireOutcome.rawBody,
      }
    default:
      return assertNever(classified.outcome)
  }
}

function projectFormServiceReply(parsed: AisFormServiceResult): Record<string, unknown> {
  const allErrors = [...parsed.errors, ...parsed.sysErrors]
  return {
    title: parsed.title,
    fields: parsed.fields,
    rows: parsed.rows,
    warnings: parsed.warnings,
    ...(allErrors.length > 0 ? { formErrors: allErrors } : {}),
    raw: parsed.raw,
  }
}

async function executeQueryFormServiceBinding(
  e1: EnterpriseOne,
  binding: QueryBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
): Promise<InvokeQueryResult> {
  try {
    const readClient = toReadOnlyClient(e1.client)
    const request = buildFormServiceRequest(binding, resolvedInputs) as ReadOnlyFormServiceRequest
    const parsed = await readClient.callReadFormService(request)
    const outcome = classifyFormServiceRawReply('query', parsed)
    const projected = projectFormServiceReply(parsed)
    return {
      kind: 'replied',
      mode: 'query',
      reply: projected,
      extracted: extractBindingResult(binding, projected),
      outcome,
    }
  } catch (error: unknown) {
    return {
      kind: 'thrown',
      mode: 'query',
      error,
      thrown: classifyThrown(error),
    }
  }
}

function sendQueryNonFormRequest(
  e1: EnterpriseOne,
  binding: QueryBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
  options?: InvokeBindingOptions,
): Promise<unknown> {
  const readClient = toReadOnlyClient(e1.client)
  if (binding.dataService !== undefined) {
    return readClient.callDataService(
      buildDataServicePayload(binding.dataService, resolvedInputs),
      { version: SERVICE_VERSION_2 },
    )
  }
  const payload =
    options?.preparedPayload ??
    buildOrchestrationPayload(binding, resolvedInputs, options?.repeatingRows)
  return readClient.invokeReadOrchestration(binding.name, payload)
}

async function executeValidatedQuery(
  e1: EnterpriseOne,
  binding: QueryBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
  options?: InvokeBindingOptions,
): Promise<InvokeQueryResult> {
  if (binding.formService !== undefined) {
    return executeQueryFormServiceBinding(e1, binding, resolvedInputs)
  }
  try {
    const reply = await sendQueryNonFormRequest(e1, binding, resolvedInputs, options)
    const outcome = classifyBindingOutcome('query', reply)
    return {
      kind: 'replied',
      mode: 'query',
      reply,
      extracted: extractBindingResult(binding, reply),
      outcome,
    }
  } catch (error: unknown) {
    return {
      kind: 'thrown',
      mode: 'query',
      error,
      thrown: classifyThrown(error),
    }
  }
}

function repeatingWriteMayPartiallyCommit(payload: OrchestrationPayload): boolean {
  const details = 'detailInputs' in payload ? payload.detailInputs : undefined
  if (!Array.isArray(details) || details.length !== 1) {
    return true
  }
  const detail: unknown = details[0]
  return (
    !isRecord(detail) ||
    !Array.isArray(detail.repeatingInputs) ||
    commitsRowsSeparately({ rows: detail.repeatingInputs })
  )
}

function resolveMutationPartialCommit(
  binding: MutationBinding,
  payload: OrchestrationPayload,
): { readonly partial: boolean; readonly cause?: unknown } | undefined {
  if (binding.containsContinueOnError === true) {
    return { partial: true }
  }
  if (binding.inputFormat === 'repeating' || 'detailInputs' in payload) {
    return evaluatePartialCommit(repeatingWriteMayPartiallyCommit, payload)
  }
  return undefined
}

export interface InvokeMutationOptions {
  readonly effectMode?: StackEffectMode | undefined
  readonly commitment?: EffectCommitment | undefined
  readonly currentAuthority?: EffectCommitmentAuthority | undefined
  readonly destinationPolicy?: WriteDestinationPolicy | undefined
}

function buildMutationIntentTransports(
  e1: EnterpriseOne,
  binding: MutationBinding,
  options?: InvokeMutationOptions,
) {
  return {
    e1,
    expectedKind: (binding.formService !== undefined ? 'formService' : 'orchestration') as
      | 'formService'
      | 'orchestration',
    expectedOrchestration: binding.name,
    ...(options?.effectMode !== undefined ? { effectMode: options.effectMode } : {}),
    ...(options?.commitment !== undefined ? { commitment: options.commitment } : {}),
    ...(options?.currentAuthority !== undefined
      ? { currentAuthority: options.currentAuthority }
      : {}),
    ...(options?.destinationPolicy !== undefined
      ? { destinationPolicy: options.destinationPolicy }
      : {}),
  }
}

async function executeValidatedMutation(
  e1: EnterpriseOne,
  binding: MutationBinding,
  attempt: ClaimedAttempt,
  options?: InvokeMutationOptions,
): Promise<InvokeMutationResult> {
  try {
    const executed = await executeIntent(
      attempt,
      buildMutationIntentTransports(e1, binding, options),
    )
    if (executed.kind === 'formService') {
      const outcome = classifyFormServiceRawReply(
        'mutation',
        executed.result,
        binding.confirmationEvidence,
      )
      const projected = projectFormServiceReply(executed.result)
      return {
        kind: 'replied',
        mode: 'mutation',
        reply: projected,
        extracted: extractBindingResult(binding, projected),
        outcome,
      }
    }
    if (executed.kind === 'orchestration') {
      const partialCommit = resolveMutationPartialCommit(binding, executed.payload)
      const outcome = classifyJdeMutationOutcome(
        executed.reply,
        partialCommit?.partial,
        binding.confirmationEvidence,
      )

      return {
        kind: 'replied',
        mode: 'mutation',
        ...(outcome.status === 'unknown' && partialCommit?.cause !== undefined
          ? {
              error: new JdeError('uncertain', {
                dispatch: 'sent',
                businessMessage: outcome.message,
                cause: partialCommit.cause,
              }),
            }
          : {}),
        reply: executed.reply,
        extracted: extractBindingResult(binding, executed.reply),
        outcome,
      }
    }
    return rejectedNotSent(
      'mutation',
      `Unexpected write intent execution result "${executed.kind}" for mutation "${binding.name}".`,
    )
  } catch (error: unknown) {
    return {
      kind: 'thrown',
      mode: 'mutation',
      error,
      thrown: classifyThrown(error),
    }
  }
}

/**
 * Invokes a read-only `QueryBinding` and classifies the reply with read semantics.
 * Rejects non-query bindings or contradictory mutating Form Service actions (`C`/`U`/`A`/`D`)
 * BEFORE touching any transport (`dispatch: 'not-sent'`).
 */
export async function invokeQuery(
  e1: EnterpriseOne,
  binding: QueryBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
  options?: InvokeBindingOptions,
): Promise<InvokeQueryResult> {
  const intentError = validateBindingIntent(binding)
  if (intentError !== undefined) {
    return rejectedNotSent('query', intentError)
  }
  if (binding.mode !== 'query') {
    return rejectedNotSent(
      'query',
      `Refusing to invoke non-query binding "${binding.name}" through invokeQuery.`,
    )
  }
  if (
    binding.formService !== undefined &&
    (binding.formService.formServiceAction as string) !== 'R'
  ) {
    return rejectedNotSent(
      'query',
      `Read-only query binding "${binding.label}" cannot execute mutating Form Service action "${String(binding.formService.formServiceAction)}".`,
    )
  }
  return executeValidatedQuery(e1, binding, resolvedInputs, options)
}

/**
 * Invokes a state-changing `MutationBinding` strictly from the frozen `DurableWriteIntent`
 * persisted on a live `ClaimedAttempt`, executing through `executeIntent` and classifying
 * the reply with positive-evidence mutation semantics.
 * Rejects unclaimed, forged, stale, or mismatched attempts BEFORE touching any transport
 * (`dispatch: 'not-sent'`).
 */
export async function invokeMutation(
  e1: EnterpriseOne,
  binding: MutationBinding,
  attempt: ClaimedAttempt,
  options?: InvokeMutationOptions,
): Promise<InvokeMutationResult> {
  const intentError = validateBindingIntent(binding)
  if (intentError !== undefined) {
    return rejectedNotSent('mutation', intentError)
  }
  if (binding.mode !== 'mutation') {
    return rejectedNotSent(
      'mutation',
      `Refusing to invoke non-mutation binding "${binding.name}" through invokeMutation.`,
    )
  }
  if (!isClaimedAttempt(attempt)) {
    return rejectedNotSent(
      'mutation',
      `Refusing to invoke mutation "${binding.name}" without a verified ClaimedAttempt from runDurableEffect.`,
    )
  }
  if (!binding.confirmationEvidence?.requireReadback) {
    return executeValidatedMutation(e1, binding, attempt, options)
  }
  // Only a clean write satisfying all reply criteria can advance to the separate read.
  const { requireReadback, ...criteria } = binding.confirmationEvidence
  const result = await executeValidatedMutation(
    e1,
    {
      ...binding,
      confirmationEvidence: Object.values(criteria).some((value) => value !== undefined)
        ? criteria
        : undefined,
    },
    attempt,
    options,
  )
  if (result.kind === 'thrown' || result.outcome.status !== 'success') {
    return result
  }
  return {
    ...result,
    readbackPending: requireReadback,
    outcome: {
      ...result.outcome,
      status: 'unknown',
      message:
        'The required readback has not confirmed this update. Check EnterpriseOne before trying again.',
    },
  }
}

/** Converts an `InvokeBindingResult` into a `@tamesystems/durable-effects` `DispatchResult`. */
export function bindingResultToDispatchResult(
  result: InvokeBindingResult,
): DispatchResult<InvokeBindingReplied> {
  if (result.kind === 'thrown') {
    if (result.thrown.outcome === 'rejected') {
      return {
        outcome: 'rejected',
        dispatch: 'not-sent',
        error: result.error,
        message: result.thrown.message,
      }
    }
    return {
      outcome: 'uncertain',
      error: result.error,
      message: result.thrown.message,
    }
  }
  switch (result.outcome.status) {
    case 'success':
      return { outcome: 'confirmed', output: result, message: result.outcome.message }
    case 'failure':
      return { outcome: 'rejected', dispatch: 'sent', message: result.outcome.message }
    case 'unknown':
      return { outcome: 'uncertain', message: result.outcome.message, error: result.error }
    default:
      return assertNever(result.outcome.status)
  }
}
