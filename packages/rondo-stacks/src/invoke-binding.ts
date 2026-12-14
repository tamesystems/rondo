import {
  isClaimedAttempt,
  type ClaimedAttempt,
  type DispatchResult,
} from '@tamesystems/durable-effects'
import { assertNever, JdeConfigurationError } from '@tamesystems/jde-wire'
import {
  callAisFormService,
  SERVICE_VERSION_2,
  type EnterpriseOne,
  type FormServiceCommand,
} from '@tamesystems/rondo-host'

import {
  classifyBindingOutcome,
  classifyThrown,
  type ClassifiedThrownError,
  type JdeOutcome,
} from './classify.ts'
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

async function invokeFormServiceBinding(
  e1: EnterpriseOne,
  binding: OrchestrationBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
): Promise<unknown> {
  const fs = binding.formService
  if (fs === undefined) {
    return {}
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
  if (fs.submitControlId?.trim()) {
    formActions.push({ command: 'DoAction', controlID: fs.submitControlId.trim() })
  }
  const result = await callAisFormService(e1.client, {
    formName: fs.formName,
    version: fs.version,
    formServiceAction: fs.formServiceAction,
    formActions: formActions.length > 0 ? formActions : undefined,
    returnControlIDs: fs.returnControlIDs,
    maxPageSize: fs.maxPageSize !== undefined ? String(fs.maxPageSize) : undefined,
  })
  const allErrors = [...result.errors, ...result.sysErrors]
  if (allErrors.length > 0) {
    return {
      jde__status: 'ERROR',
      message: allErrors.map((e) => e.description || e.title).join('; '),
      formErrors: allErrors,
      fields: result.fields,
      rows: result.rows,
    }
  }
  return {
    jde__status: 'SUCCESS',
    title: result.title,
    fields: result.fields,
    rows: result.rows,
    warnings: result.warnings,
  }
}

function sendBindingRequest(
  e1: EnterpriseOne,
  binding: OrchestrationBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
  options?: InvokeBindingOptions,
): Promise<unknown> {
  if (binding.formService !== undefined) {
    return invokeFormServiceBinding(e1, binding, resolvedInputs)
  }
  if (binding.mode === 'query' && binding.dataService !== undefined) {
    if (e1.client.callAISService === undefined) {
      return Promise.reject(
        new JdeConfigurationError(
          'AIS Data Service (/dataservice.ais) is not exposed in this environment.',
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
  return e1.client.invoke(binding.name, payload)
}

async function executeValidatedBinding<Mode extends OrchestrationBinding['mode']>(
  mode: Mode,
  e1: EnterpriseOne,
  binding: OrchestrationBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
  options?: InvokeBindingOptions,
): Promise<InvokeBindingResult<Mode>> {
  try {
    const reply = await sendBindingRequest(e1, binding, resolvedInputs, options)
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
  return executeValidatedBinding('mutation', e1, binding, resolvedInputs, options)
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
