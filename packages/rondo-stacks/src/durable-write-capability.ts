import {
  consumeClaimedAttempt,
  isClaimedAttempt,
  type ClaimedAttempt,
} from '@tamesystems/durable-effects'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
import {
  addMediaObjectText,
  callAisFormService,
  submitUbeReport,
  uploadMediaObjectFile,
  type AisFormServiceRequest,
  type AisFormServiceResult,
  type EnterpriseOne,
  type MediaObjectUploadRequest,
  type MediaObjectUploadResult,
  type OrchestrationClient,
  type OrchestrationPayload,
  type UbeSubmitRequest,
  type UbeSubmitResult,
} from '@tamesystems/rondo-host'

import type { LabelPrinterDriver, LabelPrintRequest } from './label-print.ts'

// Single centralized live-permit write capability for all durable operator remote writes
// (Guarantee 2). Every mutating orchestration, mutating Form Service, Media Object upload/note,
// UBE submission, and physical ZPL label print MUST pass a live, unconsumed `ClaimedAttempt`
// minted by `@tamesystems/durable-effects` `runDurableEffect`.
//
// Invariants enforced before touching any transport:
// 1. `isClaimedAttempt(attempt)` must hold (rejects forged plain objects, `Symbol.for` spoofs,
//    and post-settlement / revoked attempts).
// 2. Payload binding checks verify the claimed `attempt.payload` matches the dispatched target
//    when declared on the checkpoint payload (blocking cross-payload permit replay).
// 3. `consumeClaimedAttempt(attempt)` atomically consumes the single-use permit so one durable
//    claim can authorize at most ONE remote write.

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stableJsonEqual(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

function readPayloadString(payload: Record<string, unknown>, key: string): string | undefined {
  const val = payload[key]
  return typeof val === 'string' && val.trim() !== '' ? val.trim() : undefined
}

function readClaimedDispatchedPayload(payload: Record<string, unknown>): {
  readonly present: boolean
  readonly value: unknown
} {
  if ('mappedPayload' in payload && payload['mappedPayload'] != null) {
    return { present: true, value: payload['mappedPayload'] }
  }
  if ('payload' in payload && payload['payload'] != null) {
    return { present: true, value: payload['payload'] }
  }
  return { present: false, value: undefined }
}

function assertClaimedOrchestrationMatches(
  payload: unknown,
  orchestrationName: string,
  dispatchedPayload?: unknown,
): string | undefined {
  if (!isPlainRecord(payload)) {
    return undefined
  }
  const claimedOrch = readPayloadString(payload, 'orchestration')
  if (claimedOrch !== undefined && claimedOrch !== orchestrationName) {
    return `Claimed attempt is bound to orchestration "${claimedOrch}", not "${orchestrationName}".`
  }
  if (dispatchedPayload !== undefined) {
    const claimed = readClaimedDispatchedPayload(payload)
    if (claimed.present && !stableJsonEqual(claimed.value, dispatchedPayload)) {
      return `Dispatched payload does not match the claimed payload for "${orchestrationName}".`
    }
  }
  return undefined
}

function assertClaimedMediaUploadMatches(
  payload: unknown,
  request: MediaObjectUploadRequest,
): string | undefined {
  if (!isPlainRecord(payload)) {
    return undefined
  }
  const expectedStruct = request.moStructure.trim().toUpperCase()
  const claimedStruct =
    readPayloadString(payload, 'structure') ?? readPayloadString(payload, 'moStructure')
  if (claimedStruct !== undefined && claimedStruct.toUpperCase() !== expectedStruct) {
    return `Claimed attempt is bound to Media Object structure "${claimedStruct}", not "${expectedStruct}".`
  }
  const claimedOrch = readPayloadString(payload, 'orchestration')
  if (claimedOrch !== undefined && claimedOrch !== `F00165:${request.moStructure}`) {
    return `Claimed attempt is bound to "${claimedOrch}", not Media Object "${request.moStructure}".`
  }
  return undefined
}

function assertClaimedMediaTextMatches(payload: unknown, structure: string): string | undefined {
  if (!isPlainRecord(payload)) {
    return undefined
  }
  const claimedOrch = readPayloadString(payload, 'orchestration')
  if (claimedOrch !== undefined && claimedOrch !== `F00165:${structure}`) {
    return `Claimed attempt is bound to "${claimedOrch}", not Media Object "${structure}".`
  }
  return undefined
}

function assertClaimedUbeMatches(payload: unknown, request: UbeSubmitRequest): string | undefined {
  if (!isPlainRecord(payload)) {
    return undefined
  }
  const claimedKey = readPayloadString(payload, 'bindingKey')
  const expectedKey = `ube:${request.reportName}`
  if (claimedKey !== undefined && claimedKey !== expectedKey) {
    return `Claimed attempt is bound to "${claimedKey}", not UBE "${expectedKey}".`
  }
  return undefined
}

function assertClaimedPrintMatches(
  payload: unknown,
  request: LabelPrintRequest,
): string | undefined {
  if (!isPlainRecord(payload)) {
    return undefined
  }
  const claimedLabel = readPayloadString(payload, 'label')
  if (claimedLabel !== undefined && claimedLabel !== request.label) {
    return `Claimed attempt is bound to label "${claimedLabel}", not "${request.label}".`
  }
  const claimedCopies = payload['copies']
  if (typeof claimedCopies === 'number' && claimedCopies !== request.copies) {
    return `Claimed attempt is bound to ${claimedCopies} copies, not ${request.copies}.`
  }
  return undefined
}

/**
 * Core single-use live-permit guard. Verifies `attempt` is live, checks payload binding,
 * atomically consumes the permit, and only then invokes `execute()`. Throws
 * `JdeConfigurationError` (`dispatch: 'not-sent'`) with zero transport calls on any violation.
 */
export async function executePermittedDurableWrite<T>(options: {
  readonly label: string
  readonly attempt: ClaimedAttempt
  readonly verifyPayload?: ((payload: unknown) => string | undefined) | undefined
  readonly execute: () => Promise<T>
}): Promise<T> {
  if (!isClaimedAttempt(options.attempt)) {
    throw new JdeConfigurationError(
      `Refusing to execute durable write "${options.label}" without a live, unconsumed ClaimedAttempt from runDurableEffect.`,
    )
  }
  const bindingError = options.verifyPayload?.(options.attempt.payload)
  if (bindingError !== undefined) {
    throw new JdeConfigurationError(
      `Refusing to execute durable write "${options.label}": ${bindingError}`,
    )
  }
  if (!consumeClaimedAttempt(options.attempt)) {
    throw new JdeConfigurationError(
      `Refusing to execute durable write "${options.label}": ClaimedAttempt permit was already consumed or revoked.`,
    )
  }
  return await options.execute()
}

/** Executes a claimed orchestration mutation through the centralized live-permit capability. */
export async function invokePermittedOrchestrationMutation(
  e1: EnterpriseOne,
  orchestrationName: string,
  payload: OrchestrationPayload,
  attempt: ClaimedAttempt,
): Promise<unknown> {
  return executePermittedDurableWrite({
    label: orchestrationName,
    attempt,
    verifyPayload: (claimed) =>
      assertClaimedOrchestrationMatches(claimed, orchestrationName, payload),
    execute: () => e1.client.invoke(orchestrationName, payload),
  })
}

/** Executes a claimed mutating AIS Form Service request through the centralized live-permit capability. */
export async function invokePermittedFormServiceMutation(
  e1: EnterpriseOne,
  orchestrationName: string,
  request: AisFormServiceRequest,
  attempt: ClaimedAttempt,
): Promise<AisFormServiceResult> {
  return executePermittedDurableWrite({
    label: orchestrationName,
    attempt,
    verifyPayload: (claimed) => assertClaimedOrchestrationMatches(claimed, orchestrationName),
    execute: () => callAisFormService(e1.client, request),
  })
}

/** Executes a claimed Media Object binary upload through the centralized live-permit capability. */
export async function invokePermittedMediaUpload(
  client: OrchestrationClient,
  request: MediaObjectUploadRequest,
  attempt: ClaimedAttempt,
): Promise<MediaObjectUploadResult> {
  return executePermittedDurableWrite({
    label: `uploadMediaObjectFile:${request.moStructure}`,
    attempt,
    verifyPayload: (claimed) => assertClaimedMediaUploadMatches(claimed, request),
    execute: () => uploadMediaObjectFile(client, request),
  })
}

/** Executes a claimed Media Object text note write through the centralized live-permit capability. */
export async function invokePermittedMediaAddText(
  client: OrchestrationClient,
  moStructure: string,
  moKey: readonly string[],
  inputText: string,
  attempt: ClaimedAttempt,
): Promise<unknown> {
  return executePermittedDurableWrite({
    label: `addMediaObjectText:${moStructure}`,
    attempt,
    verifyPayload: (claimed) => assertClaimedMediaTextMatches(claimed, moStructure),
    execute: () => addMediaObjectText(client, moStructure, moKey, inputText),
  })
}

/** Executes a claimed UBE batch submission through the centralized live-permit capability. */
export async function invokePermittedUbeSubmit(
  client: OrchestrationClient,
  request: UbeSubmitRequest,
  attempt: ClaimedAttempt,
): Promise<UbeSubmitResult> {
  return executePermittedDurableWrite({
    label: `submitUbeReport:${request.reportName}`,
    attempt,
    verifyPayload: (claimed) => assertClaimedUbeMatches(claimed, request),
    execute: () => submitUbeReport(client, request),
  })
}

/** Executes a claimed physical ZPL label print through the centralized live-permit capability. */
export async function invokePermittedLabelPrint(
  printer: LabelPrinterDriver,
  request: LabelPrintRequest,
  attempt: ClaimedAttempt,
): Promise<void> {
  return executePermittedDurableWrite({
    label: `printZpl:${request.label}`,
    attempt,
    verifyPayload: (claimed) => assertClaimedPrintMatches(claimed, request),
    execute: () => printer.printZpl(request),
  })
}
