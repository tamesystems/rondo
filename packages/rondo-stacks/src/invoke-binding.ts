import type { DispatchResult } from '@tamesystems/durable-effects'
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
import type { OrchestrationBinding } from './spec.ts'

// Single intent-typed invocation boundary for all `OrchestrationBinding` executions.
// Switches exhaustively on `binding.mode` (`'query' | 'mutation'`) so callers never pick a
// reply classifier by hand, and settles every thrown exception through fail-closed `classifyThrown`.

export interface InvokeBindingOptions {
  readonly preparedPayload?: ReturnType<typeof buildOrchestrationPayload> | undefined
  readonly repeatingRows?: readonly Readonly<Record<string, unknown>>[] | undefined
}

export interface InvokeBindingReplied {
  readonly kind: 'replied'
  readonly mode: OrchestrationBinding['mode']
  readonly reply: unknown
  readonly extracted: unknown
  readonly outcome: JdeOutcome
}

export interface InvokeBindingThrown {
  readonly kind: 'thrown'
  readonly mode: OrchestrationBinding['mode']
  readonly error: unknown
  readonly thrown: ClassifiedThrownError
}

export type InvokeBindingResult = InvokeBindingReplied | InvokeBindingThrown

export function extractBindingResult(binding: OrchestrationBinding, response: unknown): unknown {
  if (binding.resultPath === undefined || binding.resultPath.trim() === '') {
    return response
  }
  const extracted = readPath(response, binding.resultPath)
  return extracted === undefined ? response : extracted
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
  if (binding.dataService !== undefined && binding.mode === 'query') {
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

/**
 * Invokes an `OrchestrationBinding` and classifies the reply or thrown exception strictly by
 * switching exhaustively on `binding.mode` (`'query' | 'mutation'`).
 */
export async function invokeBinding(
  e1: EnterpriseOne,
  binding: OrchestrationBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
  options?: InvokeBindingOptions,
): Promise<InvokeBindingResult> {
  const mode = binding.mode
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
