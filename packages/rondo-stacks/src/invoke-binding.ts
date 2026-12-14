import {
  canonicalJson,
  isClaimedAttempt,
  type ClaimedAttempt,
  type DispatchResult,
} from '@tamesystems/durable-effects'
import { assertNever, classifyFormServiceReply, JdeConfigurationError } from '@tamesystems/jde-wire'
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
  compileFormServiceWriteIntent,
  compileOrchestrationWriteIntent,
  executeIntent,
  extractClaimedWriteIntent,
  type FormServiceWriteIntent,
  type OrchestrationWriteIntent,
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

function classifyFormServiceRawReply(
  mode: OrchestrationBinding['mode'],
  parsed: AisFormServiceResult,
): JdeOutcome {
  const wireOutcome = classifyBindingOutcome(mode, parsed.raw)
  const allErrors = [...parsed.errors, ...parsed.sysErrors]
  const classified = classifyFormServiceReply(
    parsed.raw,
    mode === 'mutation' ? 'mutation' : 'read',
    {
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
    const request = buildFormServiceRequest(binding, resolvedInputs)
    const parsed = await callAisFormService(e1.client, request)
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
  if (binding.dataService !== undefined) {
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
  return e1.client.invoke(binding.name, payload)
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

async function executeValidatedMutation(
  e1: EnterpriseOne,
  binding: MutationBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
  attempt: ClaimedAttempt,
  options?: InvokeBindingOptions,
): Promise<InvokeMutationResult> {
  try {
    const expectedIntent = compileBindingWriteIntent(binding, resolvedInputs, options)
    const claimedIntent = extractClaimedWriteIntent(attempt.payload)
    if (claimedIntent === undefined) {
      return rejectedNotSent(
        'mutation',
        `Refusing to invoke mutation "${binding.name}": ClaimedAttempt payload is missing a frozen DurableWriteIntent.`,
      )
    }
    if (claimedIntent.kind !== expectedIntent.kind) {
      return rejectedNotSent(
        'mutation',
        `Refusing to invoke mutation "${binding.name}": ClaimedAttempt is bound to "${claimedIntent.kind}", not "${expectedIntent.kind}".`,
      )
    }
    if (claimedIntent.orchestration !== expectedIntent.orchestration) {
      return rejectedNotSent(
        'mutation',
        `Refusing to invoke mutation "${binding.name}": ClaimedAttempt is bound to orchestration "${claimedIntent.orchestration}".`,
      )
    }
    if (canonicalJson(claimedIntent) !== canonicalJson(expectedIntent)) {
      return rejectedNotSent(
        'mutation',
        `Refusing to invoke mutation "${binding.name}": dispatched payload does not match claimed DurableWriteIntent.`,
      )
    }
    const executed = await executeIntent(attempt, { e1, expectedKind: expectedIntent.kind })
    if (executed.kind === 'formService') {
      const outcome = classifyFormServiceRawReply('mutation', executed.result)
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
      const outcome = classifyBindingOutcome('mutation', executed.reply)
      return {
        kind: 'replied',
        mode: 'mutation',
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
 * Invokes a state-changing `MutationBinding` strictly under a live `ClaimedAttempt` whose frozen
 * `DurableWriteIntent` matches the binding and inputs, executing through `executeIntent` and
 * classifying the reply with positive-evidence mutation semantics.
 * Rejects unclaimed, forged, or mismatched attempts BEFORE touching any transport (`dispatch: 'not-sent'`).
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
  return executeValidatedMutation(e1, binding, resolvedInputs, attempt, options)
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
