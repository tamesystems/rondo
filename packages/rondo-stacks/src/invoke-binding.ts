import {
  isClaimedAttempt,
  type ClaimedAttempt,
  type DispatchResult,
} from '@tamesystems/durable-effects'
import { assertNever, JdeConfigurationError } from '@tamesystems/jde-wire'
import {
  callAisFormService,
  SERVICE_VERSION_2,
  type AisFormServiceRequest,
  type AisFormServiceResult,
  type EnterpriseOne,
  type FormServiceCommand,
} from '@tamesystems/rondo-host'

import {
  classifyBindingOutcome,
  classifyThrown,
  type ClassifiedThrownError,
  type JdeOutcome,
} from './classify.ts'
import {
  invokePermittedFormServiceMutation,
  invokePermittedOrchestrationMutation,
} from './durable-write-capability.ts'
import { formatDisplayValue, readPath } from './eval.ts'
import { AIS_DATA_SERVICE, buildDataServicePayload, buildOrchestrationPayload } from './payload.ts'
import {
  validateBindingIntent,
  type MutationBinding,
  type OrchestrationBinding,
  type QueryBinding,
} from './spec.ts'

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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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

function collectRawFormNodes(raw: unknown): readonly Record<string, unknown>[] {
  if (!isPlainObject(raw)) {
    return []
  }
  const nodes: Record<string, unknown>[] = []
  for (const [key, val] of Object.entries(raw)) {
    if (key.startsWith('fs_') && isPlainObject(val)) {
      nodes.push(val)
    }
  }
  return nodes
}

function hasPositiveFormServiceAck(
  mode: OrchestrationBinding['mode'],
  raw: unknown,
  wireOutcome: JdeOutcome,
): boolean {
  const formNodes = collectRawFormNodes(raw)
  if (formNodes.length === 0) {
    return false
  }
  if (mode === 'query') {
    return wireOutcome.status === 'success'
  }
  if (wireOutcome.status === 'success') {
    return true
  }
  // Direct /jderest/v2/formservice mutation replies carry `fs_<formName>: { errors: [], ... }`.
  // Require every `fs_*` node to explicitly report an empty `errors: []` array and zero warnings.
  return formNodes.every((node) => {
    const errs = node['errors']
    const warns = node['warnings']
    return (
      Array.isArray(errs) &&
      errs.length === 0 &&
      (warns === undefined || (Array.isArray(warns) && warns.length === 0))
    )
  })
}

function classifyFormServiceRawReply(
  mode: OrchestrationBinding['mode'],
  parsed: AisFormServiceResult,
): JdeOutcome {
  const wireOutcome = classifyBindingOutcome(mode, parsed.raw)
  const allErrors = [...parsed.errors, ...parsed.sysErrors]
  if (allErrors.length > 0) {
    return {
      status: 'failure',
      message: allErrors.map((e) => e.description || e.title).join('; '),
      rawBody: wireOutcome.rawBody,
    }
  }
  if (wireOutcome.status === 'failure') {
    return wireOutcome
  }
  if (parsed.warnings.length > 0) {
    return {
      status: 'unknown',
      message: parsed.warnings.map((w) => w.description || w.title).join('; '),
      rawBody: wireOutcome.rawBody,
    }
  }
  const rawReadCheck = classifyBindingOutcome('query', parsed.raw)
  if (rawReadCheck.status !== 'success') {
    return {
      status: 'unknown',
      message: wireOutcome.message,
      rawBody: wireOutcome.rawBody,
    }
  }
  if (hasPositiveFormServiceAck(mode, parsed.raw, wireOutcome)) {
    return {
      status: 'success',
      message: wireOutcome.status === 'success' ? wireOutcome.message : 'Completed.',
      rawBody: wireOutcome.rawBody,
    }
  }
  return {
    status: 'unknown',
    message:
      'JD Edwards Form Service returned a reply without positive form confirmation evidence. Check EnterpriseOne before trying again.',
    rawBody: wireOutcome.rawBody,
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

async function executeFormServiceBinding<Mode extends OrchestrationBinding['mode']>(
  mode: Mode,
  e1: EnterpriseOne,
  binding: OrchestrationBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
  attempt?: ClaimedAttempt,
): Promise<InvokeBindingResult<Mode>> {
  try {
    const request = buildFormServiceRequest(binding, resolvedInputs)
    let parsed: AisFormServiceResult
    if (mode === 'mutation') {
      if (attempt === undefined) {
        return rejectedNotSent(
          mode,
          `Refusing to invoke mutating Form Service "${binding.name}" without a live ClaimedAttempt.`,
        )
      }
      parsed = await invokePermittedFormServiceMutation(e1, binding.name, request, attempt)
    } else {
      parsed = await callAisFormService(e1.client, request)
    }
    const outcome = classifyFormServiceRawReply(mode, parsed)
    const projected = projectFormServiceReply(parsed)
    return {
      kind: 'replied',
      mode,
      reply: projected,
      extracted: extractBindingResult(binding, projected),
      outcome,
    }
  } catch (error: unknown) {
    return {
      kind: 'thrown',
      mode,
      error,
      thrown: classifyThrown(error),
    }
  }
}

function sendNonFormBindingRequest(
  mode: OrchestrationBinding['mode'],
  e1: EnterpriseOne,
  binding: OrchestrationBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
  options?: InvokeBindingOptions,
  attempt?: ClaimedAttempt,
): Promise<unknown> {
  if (mode === 'query' && binding.mode === 'query' && binding.dataService !== undefined) {
    if (e1.client.callAISService === undefined) {
      return Promise.reject(
        new JdeConfigurationError(
          "This EnterpriseOne session can't read tables directly. Connect AIS to load live rows.",
          {
            domainCode: 'ais_data_service_unavailable',
            cause: 'AIS Data Service (/dataservice.ais) is not exposed in this environment.',
          },
        ),
      )
    }
    return e1.client.callAISService(
      AIS_DATA_SERVICE,
      buildDataServicePayload(binding.dataService, resolvedInputs),
      { version: SERVICE_VERSION_2 },
    )
  }
  const payload =
    options?.preparedPayload ??
    buildOrchestrationPayload(binding, resolvedInputs, options?.repeatingRows)
  if (mode === 'mutation') {
    if (attempt === undefined) {
      return Promise.reject(
        new JdeConfigurationError(
          `Refusing to invoke mutation "${binding.name}" without a live ClaimedAttempt.`,
        ),
      )
    }
    return invokePermittedOrchestrationMutation(e1, binding.name, payload, attempt)
  }
  return e1.client.invoke(binding.name, payload)
}

async function executeValidatedBinding<Mode extends OrchestrationBinding['mode']>(
  mode: Mode,
  e1: EnterpriseOne,
  binding: OrchestrationBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
  options?: InvokeBindingOptions,
  attempt?: ClaimedAttempt,
): Promise<InvokeBindingResult<Mode>> {
  if (binding.formService !== undefined) {
    return executeFormServiceBinding(mode, e1, binding, resolvedInputs, attempt)
  }
  try {
    const reply = await sendNonFormBindingRequest(
      mode,
      e1,
      binding,
      resolvedInputs,
      options,
      attempt,
    )
    let outcome: JdeOutcome
    switch (mode) {
      case 'query':
      case 'mutation':
        outcome = classifyBindingOutcome(mode, reply)
        break
      default:
        return assertNever(mode)
    }
    return {
      kind: 'replied',
      mode,
      reply,
      extracted: extractBindingResult(binding, reply),
      outcome,
    }
  } catch (error: unknown) {
    return {
      kind: 'thrown',
      mode,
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
  return executeValidatedBinding('query', e1, binding, resolvedInputs, options)
}

/**
 * Invokes a state-changing `MutationBinding` strictly under an active `ClaimedAttempt` minted by
 * `@tamesystems/durable-effects` `runDurableEffect` / `runDurableSteps`, and classifies the reply
 * with positive-evidence mutation semantics.
 * Rejects unclaimed attempts or non-mutation bindings BEFORE touching any transport (`dispatch: 'not-sent'`).
 */
export async function invokeMutation(
  e1: EnterpriseOne,
  binding: MutationBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
  attempt: ClaimedAttempt,
  options?: InvokeBindingOptions,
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
  return executeValidatedBinding('mutation', e1, binding, resolvedInputs, options, attempt)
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
      return { outcome: 'uncertain', message: result.outcome.message }
    default:
      return assertNever(result.outcome.status)
  }
}
