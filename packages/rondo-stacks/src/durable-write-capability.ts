import {
  consumeClaimedAttempt,
  freezeCanonicalJson,
  isClaimedAttempt,
  stableBytesDigest,
  type ClaimedAttempt,
} from '@tamesystems/durable-effects'
import { assertNever, JdeConfigurationError } from '@tamesystems/jde-wire'
import {
  addMediaObjectText,
  callAisFormService,
  submitUbeReport,
  uploadMediaObjectFile,
  type AisFormServiceRequest,
  type AisFormServiceResult,
  type EnterpriseOne,
  type MediaObjectUploadResult,
  type OrchestrationClient,
  type OrchestrationPayload,
  type UbeSubmitRequest,
  type UbeSubmitResult,
} from '@tamesystems/rondo-host'

import type { LabelPrinterDriver, LabelPrintRequest } from './label-print.ts'

// Single intent-bound, single-use live-permit write capability for all durable remote writes
// (Guarantee 2 / R6.4b). Every mutating orchestration, mutating Form Service, Media Object
// text note or binary upload, UBE batch submission, and physical ZPL label print MUST compile
// a canonical, deep-frozen `DurableWriteIntent` BEFORE claiming a durable checkpoint, persist
// that intent as the claim payload, and dispatch strictly via `executeIntent(attempt, transports)`.
//
// Invariants enforced before touching any transport:
// 1. `isClaimedAttempt(attempt)` must hold (rejects forged objects, post-settlement, or revoked permits).
// 2. `attempt.payload` MUST carry a valid `DurableWriteIntent` (either directly or on `.intent`).
// 3. `moUpload` intents verify `transports.mediaUploadBytes` against `intent.byteLength` and
//    `intent.bytesDigest` before consuming the permit or sending.
// 4. `consumeClaimedAttempt(attempt)` atomically consumes the single-use permit so one durable
//    claim can authorize at most ONE remote write.
// 5. Execution switches exhaustively on `intent.kind` ending in `assertNever(intent)` using ONLY
//    the frozen claimed intent fields (never caller-supplied unfrozen request arguments).

export interface OrchestrationWriteIntent {
  readonly kind: 'orchestration'
  readonly orchestration: string
  readonly payload: OrchestrationPayload
}

export interface FormServiceWriteIntent {
  readonly kind: 'formService'
  readonly orchestration: string
  readonly request: AisFormServiceRequest
}

export interface MediaObjectTextWriteIntent {
  readonly kind: 'moText'
  readonly moStructure: string
  readonly moKey: readonly string[]
  readonly inputText: string
}

export interface MediaObjectUploadWriteIntent {
  readonly kind: 'moUpload'
  readonly moStructure: string
  readonly moKey: readonly string[]
  readonly fileName: string
  readonly mimeType: string
  readonly byteLength: number
  readonly bytesDigest: string
}

export interface UbeSubmitWriteIntent {
  readonly kind: 'ube'
  readonly request: UbeSubmitRequest
}

export interface LabelPrintWriteIntent {
  readonly kind: 'print'
  readonly request: LabelPrintRequest
}

export type DurableWriteIntent =
  | OrchestrationWriteIntent
  | FormServiceWriteIntent
  | MediaObjectTextWriteIntent
  | MediaObjectUploadWriteIntent
  | UbeSubmitWriteIntent
  | LabelPrintWriteIntent

export interface DurableWriteTransports {
  readonly client?: OrchestrationClient | undefined
  readonly e1?: EnterpriseOne | undefined
  readonly printer?: LabelPrinterDriver | undefined
  /** Binary bytes required strictly for `moUpload` intents, verified against `intent.bytesDigest`. */
  readonly mediaUploadBytes?: Uint8Array | undefined
  /** Optional expected intent kind guard (fails closed before consuming permit on mismatch). */
  readonly expectedKind?: DurableWriteIntent['kind'] | undefined
}

export type DurableWriteExecutionResult =
  | { readonly kind: 'orchestration'; readonly reply: unknown }
  | { readonly kind: 'formService'; readonly result: AisFormServiceResult }
  | { readonly kind: 'moText'; readonly reply: unknown }
  | { readonly kind: 'moUpload'; readonly result: MediaObjectUploadResult }
  | { readonly kind: 'ube'; readonly result: UbeSubmitResult }
  | { readonly kind: 'print' }

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

/** Compiles a canonical, deep-frozen `orchestration` write intent before durable claim. */
export function compileOrchestrationWriteIntent(
  orchestration: string,
  payload: OrchestrationPayload,
): OrchestrationWriteIntent {
  const cleanName = orchestration.trim()
  if (cleanName === '') {
    throw new JdeConfigurationError('Orchestration write intent requires a non-empty name.')
  }
  return freezeCanonicalJson<OrchestrationWriteIntent>({
    kind: 'orchestration',
    orchestration: cleanName,
    payload,
  })
}

/** Compiles a canonical, deep-frozen `formService` write intent before durable claim. */
export function compileFormServiceWriteIntent(
  orchestration: string,
  request: AisFormServiceRequest,
): FormServiceWriteIntent {
  const cleanName = orchestration.trim()
  if (cleanName === '' || !isNonEmptyString(request.formName)) {
    throw new JdeConfigurationError(
      'Form Service write intent requires non-empty orchestration and formName.',
    )
  }
  return freezeCanonicalJson<FormServiceWriteIntent>({
    kind: 'formService',
    orchestration: cleanName,
    request,
  })
}

/** Compiles a canonical, deep-frozen Media Object text note write intent before durable claim. */
export function compileMediaObjectTextIntent(options: {
  readonly moStructure: string
  readonly moKey: readonly string[]
  readonly inputText: string
}): MediaObjectTextWriteIntent {
  const moStructure = options.moStructure.trim()
  if (moStructure === '') {
    throw new JdeConfigurationError('Media Object text intent requires a non-empty moStructure.')
  }
  return freezeCanonicalJson<MediaObjectTextWriteIntent>({
    kind: 'moText',
    moStructure,
    moKey: [...options.moKey],
    inputText: options.inputText,
  })
}

/**
 * Compiles a canonical, deep-frozen Media Object binary upload write intent before durable claim,
 * binding the exact attachment byte length and content digest (`bytesDigest`).
 */
export function compileMediaObjectUploadIntent(options: {
  readonly moStructure: string
  readonly moKey: readonly string[]
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
}): MediaObjectUploadWriteIntent {
  const moStructure = options.moStructure.trim()
  const fileName = options.fileName.trim()
  if (moStructure === '' || fileName === '') {
    throw new JdeConfigurationError(
      'Media Object upload intent requires non-empty moStructure and fileName.',
    )
  }
  return freezeCanonicalJson<MediaObjectUploadWriteIntent>({
    kind: 'moUpload',
    moStructure,
    moKey: [...options.moKey],
    fileName,
    mimeType: options.mimeType,
    byteLength: options.bytes.byteLength,
    bytesDigest: stableBytesDigest(options.bytes),
  })
}

/** Compiles a canonical, deep-frozen UBE batch submission write intent before durable claim. */
export function compileUbeSubmitIntent(request: UbeSubmitRequest): UbeSubmitWriteIntent {
  if (!isNonEmptyString(request.reportName)) {
    throw new JdeConfigurationError('UBE write intent requires a non-empty reportName.')
  }
  return freezeCanonicalJson<UbeSubmitWriteIntent>({
    kind: 'ube',
    request,
  })
}

/** Compiles a canonical, deep-frozen ZPL label print write intent before durable claim. */
export function compileLabelPrintIntent(request: LabelPrintRequest): LabelPrintWriteIntent {
  if (
    !isNonEmptyString(request.label) ||
    typeof request.zpl !== 'string' ||
    typeof request.copies !== 'number' ||
    !Number.isFinite(request.copies) ||
    request.copies < 1
  ) {
    throw new JdeConfigurationError(
      'Label print write intent requires a non-empty label, ZPL string, and positive copies count.',
    )
  }
  return freezeCanonicalJson<LabelPrintWriteIntent>({
    kind: 'print',
    request,
  })
}

function isOrchestrationIntent(raw: Record<string, unknown>): raw is Record<string, unknown> {
  return isNonEmptyString(raw['orchestration']) && isPlainRecord(raw['payload'])
}

function isFormServiceIntent(raw: Record<string, unknown>): raw is Record<string, unknown> {
  const req = raw['request']
  return (
    isNonEmptyString(raw['orchestration']) &&
    isPlainRecord(req) &&
    isNonEmptyString(req['formName'])
  )
}

function isMoTextIntent(raw: Record<string, unknown>): raw is Record<string, unknown> {
  return (
    isNonEmptyString(raw['moStructure']) &&
    isStringArray(raw['moKey']) &&
    typeof raw['inputText'] === 'string'
  )
}

function isMoUploadIntent(raw: Record<string, unknown>): raw is Record<string, unknown> {
  const byteLength = raw['byteLength']
  return (
    isNonEmptyString(raw['moStructure']) &&
    isStringArray(raw['moKey']) &&
    isNonEmptyString(raw['fileName']) &&
    typeof raw['mimeType'] === 'string' &&
    typeof byteLength === 'number' &&
    Number.isInteger(byteLength) &&
    byteLength >= 0 &&
    isNonEmptyString(raw['bytesDigest'])
  )
}

function isUbeIntent(raw: Record<string, unknown>): raw is Record<string, unknown> {
  const req = raw['request']
  return isPlainRecord(req) && isNonEmptyString(req['reportName'])
}

function isPrintIntent(raw: Record<string, unknown>): raw is Record<string, unknown> {
  const req = raw['request']
  return (
    isPlainRecord(req) &&
    isNonEmptyString(req['label']) &&
    typeof req['zpl'] === 'string' &&
    typeof req['copies'] === 'number' &&
    Number.isFinite(req['copies']) &&
    req['copies'] >= 1
  )
}

/** Validates that `value` is a well-formed discriminated `DurableWriteIntent`. */
export function isDurableWriteIntent(value: unknown): value is DurableWriteIntent {
  if (!isPlainRecord(value) || typeof value['kind'] !== 'string') {
    return false
  }
  switch (value['kind']) {
    case 'orchestration':
      return isOrchestrationIntent(value)
    case 'formService':
      return isFormServiceIntent(value)
    case 'moText':
      return isMoTextIntent(value)
    case 'moUpload':
      return isMoUploadIntent(value)
    case 'ube':
      return isUbeIntent(value)
    case 'print':
      return isPrintIntent(value)
    default:
      return false
  }
}

/** Extracts the frozen `DurableWriteIntent` bound to a claimed attempt payload. */
export function extractClaimedWriteIntent(payload: unknown): DurableWriteIntent | undefined {
  if (isDurableWriteIntent(payload)) {
    return payload
  }
  if (isPlainRecord(payload) && isDurableWriteIntent(payload['intent'])) {
    return payload['intent']
  }
  return undefined
}

function requireClient(
  transports: DurableWriteTransports,
  kind: DurableWriteIntent['kind'],
): OrchestrationClient {
  const client = transports.client ?? transports.e1?.client
  if (client === undefined) {
    throw new JdeConfigurationError(
      `Refusing to execute durable "${kind}" intent without an EnterpriseOne OrchestrationClient transport.`,
    )
  }
  return client
}

function verifyAndCopyUploadBytes(
  intent: MediaObjectUploadWriteIntent,
  rawBytes: Uint8Array | undefined,
): Uint8Array {
  if (!(rawBytes instanceof Uint8Array)) {
    throw new JdeConfigurationError(
      `Refusing to execute durable "moUpload" intent for "${intent.fileName}" without binary attachment bytes.`,
    )
  }
  const snapshot = new Uint8Array(rawBytes)
  if (
    snapshot.byteLength !== intent.byteLength ||
    stableBytesDigest(snapshot) !== intent.bytesDigest
  ) {
    throw new JdeConfigurationError(
      `Refusing to execute durable "moUpload" intent for "${intent.fileName}": attachment bytes do not match claimed digest.`,
    )
  }
  return snapshot
}

type PreparedIntentExecution =
  | {
      readonly kind: 'orchestration'
      readonly intent: OrchestrationWriteIntent
      readonly client: OrchestrationClient
    }
  | {
      readonly kind: 'formService'
      readonly intent: FormServiceWriteIntent
      readonly client: OrchestrationClient
    }
  | {
      readonly kind: 'moText'
      readonly intent: MediaObjectTextWriteIntent
      readonly client: OrchestrationClient
    }
  | {
      readonly kind: 'moUpload'
      readonly intent: MediaObjectUploadWriteIntent
      readonly client: OrchestrationClient
      readonly uploadBytes: Uint8Array
    }
  | {
      readonly kind: 'ube'
      readonly intent: UbeSubmitWriteIntent
      readonly client: OrchestrationClient
    }
  | {
      readonly kind: 'print'
      readonly intent: LabelPrintWriteIntent
      readonly printer: LabelPrinterDriver
    }

function prepareIntentExecution(
  intent: DurableWriteIntent,
  transports: DurableWriteTransports,
): PreparedIntentExecution {
  switch (intent.kind) {
    case 'orchestration':
      return { kind: 'orchestration', intent, client: requireClient(transports, intent.kind) }
    case 'formService':
      return { kind: 'formService', intent, client: requireClient(transports, intent.kind) }
    case 'moText':
      return { kind: 'moText', intent, client: requireClient(transports, intent.kind) }
    case 'ube':
      return { kind: 'ube', intent, client: requireClient(transports, intent.kind) }
    case 'moUpload':
      return {
        kind: 'moUpload',
        intent,
        client: requireClient(transports, intent.kind),
        uploadBytes: verifyAndCopyUploadBytes(intent, transports.mediaUploadBytes),
      }
    case 'print': {
      if (transports.printer === undefined) {
        throw new JdeConfigurationError(
          `Refusing to execute durable "print" intent for "${intent.request.label}" without a LabelPrinterDriver transport.`,
        )
      }
      return { kind: 'print', intent, printer: transports.printer }
    }
    default:
      return assertNever(intent)
  }
}

/**
 * Executes the frozen `DurableWriteIntent` bound inside a live `ClaimedAttempt` permit through
 * the single exhaustive transport switch. Rejects forged, revoked, consumed, missing-intent,
 * wrong-kind, or digest-mismatched calls with `JdeConfigurationError` (`dispatch: 'not-sent'`)
 * and zero transport calls.
 */
export async function executeIntent(
  attempt: ClaimedAttempt,
  transports: DurableWriteTransports,
): Promise<DurableWriteExecutionResult> {
  if (!isClaimedAttempt(attempt)) {
    throw new JdeConfigurationError(
      'Refusing to execute durable write without a live, unconsumed ClaimedAttempt from runDurableEffect.',
    )
  }
  const intent = extractClaimedWriteIntent(attempt.payload)
  if (intent === undefined) {
    throw new JdeConfigurationError(
      'Refusing to execute durable write: ClaimedAttempt payload is missing a valid frozen DurableWriteIntent.',
    )
  }
  if (transports.expectedKind !== undefined && intent.kind !== transports.expectedKind) {
    throw new JdeConfigurationError(
      `Refusing to execute durable write: ClaimedAttempt is bound to "${intent.kind}", not "${transports.expectedKind}".`,
    )
  }
  const prepared = prepareIntentExecution(intent, transports)
  if (!consumeClaimedAttempt(attempt)) {
    throw new JdeConfigurationError(
      `Refusing to execute durable "${intent.kind}" intent: ClaimedAttempt permit was already consumed or revoked.`,
    )
  }

  switch (prepared.kind) {
    case 'orchestration': {
      const reply = await prepared.client.invoke(
        prepared.intent.orchestration,
        prepared.intent.payload,
      )
      return { kind: 'orchestration', reply }
    }
    case 'formService': {
      const result = await callAisFormService(prepared.client, prepared.intent.request)
      return { kind: 'formService', result }
    }
    case 'moText': {
      const reply = await addMediaObjectText(
        prepared.client,
        prepared.intent.moStructure,
        prepared.intent.moKey,
        prepared.intent.inputText,
      )
      return { kind: 'moText', reply }
    }
    case 'moUpload': {
      const result = await uploadMediaObjectFile(prepared.client, {
        moStructure: prepared.intent.moStructure,
        moKey: prepared.intent.moKey,
        fileName: prepared.intent.fileName,
        mimeType: prepared.intent.mimeType,
        bytes: prepared.uploadBytes,
      })
      return { kind: 'moUpload', result }
    }
    case 'ube': {
      const result = await submitUbeReport(prepared.client, prepared.intent.request)
      return { kind: 'ube', result }
    }
    case 'print': {
      await prepared.printer.printZpl(prepared.intent.request)
      return { kind: 'print' }
    }
    default:
      return assertNever(prepared)
  }
}
