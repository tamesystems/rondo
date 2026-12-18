import {
  checkClaimedAttemptAuthority,
  consumeClaimedAttempt,
  parseWireJsonValue,
  stableBytesDigest,
  type ClaimedAttempt,
  type ClaimedAttemptAuthorityCheck,
} from '@tamesystems/durable-effects'
import { assertNever, JdeConfigurationError, JdeError } from '@tamesystems/jde-wire'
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
  type OrchestrationDispatchOptions,
  type OrchestrationPayload,
  type UbeSubmitRequest,
  type UbeSubmitResult,
} from '@tamesystems/rondo-host'

import { isTagWriteResult, type StackTagBridge, type TagWriteResult } from './ignition-tags.ts'
import type { LabelPrinterDriver, LabelPrintReceipt, LabelPrintRequest } from './label-print.ts'

// Single intent-bound, single-use live-permit write capability for all durable remote writes
// (Guarantee 2 / R6.4b / R6.4d-0). Every mutating orchestration, mutating Form Service, Media
// Object text note or binary upload, UBE batch submission, catalog publish/rollback, and physical
// ZPL label print MUST compile a bounded, validated, deep-frozen `DurableWriteIntent` BEFORE
// claiming a durable checkpoint, persist `{ intent }` on the claim payload, and dispatch strictly
// via `executeIntent(attempt, transports)`.
//
// Invariants enforced at transport handoff:
// 1. `checkClaimedAttemptAuthority(attempt)` must hold before preparation AND again synchronously
//    at the actual transport handoff (`beforeSend`), checking live permit membership, active lock
//    lease `signal`, and claim-bound `admit()` predicate (`ticket.isCurrent()`).
// 2. `attempt.payload` MUST carry a valid `{ intent: DurableWriteIntent }` record (single shape).
// 3. `moUpload` intents verify `transports.mediaUploadBytes` against `intent.byteLength` and
//    `intent.bytesDigest` before handoff.
// 4. `consumeClaimedAttempt(attempt)` atomically consumes the single-use permit immediately before
//    handing the request to `fetch` / `AISProxy` / `printer.printZpl`, threading explicit
//    `attempt.fence` so concurrent leases never cross-fence writes.
// 5. Execution switches exhaustively on `intent.kind` ending in `assertNever(intent)` using ONLY
//    the frozen claimed intent fields (never caller-supplied unfrozen request arguments).

/** Canonical claim payload envelope carrying a frozen `DurableWriteIntent`. */
export interface DurableWriteIntentEnvelope {
  readonly intent: DurableWriteIntent
}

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

export interface TagWriteWriteIntent {
  readonly kind: 'tag'
  readonly tagKey: string
  readonly tagPath: string
  readonly value: unknown
}

export type DurableWriteIntent =
  | OrchestrationWriteIntent
  | FormServiceWriteIntent
  | MediaObjectTextWriteIntent
  | MediaObjectUploadWriteIntent
  | UbeSubmitWriteIntent
  | LabelPrintWriteIntent
  | TagWriteWriteIntent

export interface DurableWriteTransports {
  readonly client?: OrchestrationClient | undefined
  readonly e1?: EnterpriseOne | undefined
  readonly printer?: LabelPrinterDriver | undefined
  readonly tagBridge?: StackTagBridge | undefined
  /** Binary bytes required strictly for `moUpload` intents, verified against `intent.bytesDigest`. */
  readonly mediaUploadBytes?: Uint8Array | undefined
  /** Optional expected intent kind guard (fails closed before consuming permit on mismatch). */
  readonly expectedKind?: DurableWriteIntent['kind'] | undefined
  /** Optional expected orchestration name guard for `orchestration` / `formService` intents. */
  readonly expectedOrchestration?: string | undefined
  /** Optional callback invoked synchronously at the exact moment transport handoff is authorized. */
  readonly onHandoffCommitted?: (() => void) | undefined
}

export type DurableWriteExecutionResult =
  | {
      readonly kind: 'orchestration'
      readonly reply: unknown
      readonly payload: OrchestrationPayload
    }
  | { readonly kind: 'formService'; readonly result: AisFormServiceResult }
  | { readonly kind: 'moText'; readonly reply: unknown }
  | { readonly kind: 'moUpload'; readonly result: MediaObjectUploadResult }
  | { readonly kind: 'ube'; readonly result: UbeSubmitResult }
  | { readonly kind: 'print'; readonly receipt: LabelPrintReceipt }
  | { readonly kind: 'tag'; readonly result: TagWriteResult }

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function freezeValidatedIntent<T extends DurableWriteIntent>(intent: T): T {
  try {
    return parseWireJsonValue(intent) as unknown as T
  } catch (caught: unknown) {
    throw new JdeConfigurationError(
      caught instanceof Error
        ? caught.message
        : 'DurableWriteIntent is not a valid JSON wire value.',
      { cause: caught },
    )
  }
}

/** Compiles a canonical, bounded, deep-frozen `orchestration` write intent before durable claim. */
export function compileOrchestrationWriteIntent(
  orchestration: string,
  payload: OrchestrationPayload,
): OrchestrationWriteIntent {
  const cleanName = orchestration.trim()
  if (cleanName === '') {
    throw new JdeConfigurationError('Orchestration write intent requires a non-empty name.')
  }
  return freezeValidatedIntent<OrchestrationWriteIntent>({
    kind: 'orchestration',
    orchestration: cleanName,
    payload,
  })
}

/** Compiles a canonical, bounded, deep-frozen `formService` write intent before durable claim. */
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
  return freezeValidatedIntent<FormServiceWriteIntent>({
    kind: 'formService',
    orchestration: cleanName,
    request,
  })
}

/** Compiles a canonical, bounded, deep-frozen Media Object text note write intent before durable claim. */
export function compileMediaObjectTextIntent(options: {
  readonly moStructure: string
  readonly moKey: readonly string[]
  readonly inputText: string
}): MediaObjectTextWriteIntent {
  const moStructure = options.moStructure.trim()
  if (moStructure === '') {
    throw new JdeConfigurationError('Media Object text intent requires a non-empty moStructure.')
  }
  return freezeValidatedIntent<MediaObjectTextWriteIntent>({
    kind: 'moText',
    moStructure,
    moKey: [...options.moKey],
    inputText: options.inputText,
  })
}

/**
 * Compiles a canonical, bounded, deep-frozen Media Object binary upload write intent before durable claim,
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
  return freezeValidatedIntent<MediaObjectUploadWriteIntent>({
    kind: 'moUpload',
    moStructure,
    moKey: [...options.moKey],
    fileName,
    mimeType: options.mimeType,
    byteLength: options.bytes.byteLength,
    bytesDigest: stableBytesDigest(options.bytes),
  })
}

/** Compiles a canonical, bounded, deep-frozen UBE batch submission write intent before durable claim. */
export function compileUbeSubmitIntent(request: UbeSubmitRequest): UbeSubmitWriteIntent {
  if (!isNonEmptyString(request.reportName)) {
    throw new JdeConfigurationError('UBE write intent requires a non-empty reportName.')
  }
  return freezeValidatedIntent<UbeSubmitWriteIntent>({
    kind: 'ube',
    request,
  })
}

/** Compiles a canonical, bounded, deep-frozen ZPL label print write intent before durable claim. */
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
  return freezeValidatedIntent<LabelPrintWriteIntent>({
    kind: 'print',
    request,
  })
}

/** Compiles a canonical, frozen PLC tag write intent before durable claim. */
export function compileTagWriteIntent(options: {
  readonly tagKey: string
  readonly tagPath: string
  readonly value: unknown
}): TagWriteWriteIntent {
  const tagKey = options.tagKey.trim()
  const tagPath = options.tagPath.trim()
  if (tagKey === '' || tagPath === '') {
    throw new JdeConfigurationError('Tag write intent requires a non-empty tag key and tag path.')
  }
  return freezeValidatedIntent<TagWriteWriteIntent>({
    kind: 'tag',
    tagKey,
    tagPath,
    value: options.value,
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

function isTagIntent(raw: Record<string, unknown>): raw is Record<string, unknown> {
  return (
    isNonEmptyString(raw['tagKey']) &&
    isNonEmptyString(raw['tagPath']) &&
    raw['value'] !== undefined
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
    case 'tag':
      return isTagIntent(value)
    default:
      return false
  }
}

/** Extracts the frozen `DurableWriteIntent` stored on a claimed attempt payload envelope (`{ intent }`). */
export function extractClaimedWriteIntent(payload: unknown): DurableWriteIntent | undefined {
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
  | {
      readonly kind: 'tag'
      readonly intent: TagWriteWriteIntent
      readonly tagBridge: StackTagBridge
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
    case 'tag': {
      if (transports.tagBridge === undefined) {
        throw new JdeConfigurationError(
          `Refusing to execute durable "tag" intent for "${intent.tagPath}" without a StackTagBridge transport.`,
        )
      }
      return { kind: 'tag', intent, tagBridge: transports.tagBridge }
    }
    default:
      return assertNever(intent)
  }
}

function throwAuthorityDenied(
  check: Exclude<ClaimedAttemptAuthorityCheck, { readonly ok: true }>,
): never {
  if (check.reason === 'lease-lost') {
    throw new JdeError('rejected', {
      message: check.detail,
      status: 409,
      domainCode: 'LOCK_LOST',
      dispatch: 'not-sent',
      cause: check.cause,
    })
  }
  if (check.reason === 'aborted' || check.reason === 'not-admitted') {
    throw new JdeError('rejected', {
      message: check.detail,
      domainCode: check.reason === 'aborted' ? 'ABORTED' : 'SESSION_CHANGED',
      dispatch: 'not-sent',
      cause: check.cause,
    })
  }
  throw new JdeConfigurationError(check.detail, { cause: check.cause })
}

function assertExpectedOrchestration(
  intent: DurableWriteIntent,
  expectedOrchestration: string | undefined,
): void {
  if (expectedOrchestration === undefined) {
    return
  }
  if (
    (intent.kind === 'orchestration' || intent.kind === 'formService') &&
    intent.orchestration !== expectedOrchestration
  ) {
    throw new JdeConfigurationError(
      `Refusing to execute durable "${intent.kind}" intent: ClaimedAttempt is bound to orchestration "${intent.orchestration}", not "${expectedOrchestration}".`,
    )
  }
}

function buildHandoffDispatchOptions(
  attempt: ClaimedAttempt,
  client: OrchestrationClient,
  onHandoffCommitted: (() => void) | undefined,
): OrchestrationDispatchOptions | undefined {
  const commitHandoff = () => {
    const authority = checkClaimedAttemptAuthority(attempt)
    if (!authority.ok) {
      throwAuthorityDenied(authority)
    }
    if (!consumeClaimedAttempt(attempt)) {
      throw new JdeConfigurationError(
        'Refusing to execute durable write: ClaimedAttempt permit was already consumed or revoked.',
      )
    }
    onHandoffCommitted?.()
  }
  if (client.supportsDispatchBarrier === true) {
    return {
      beforeSend: commitHandoff,
      mode: 'mutation',
      ...(attempt.fence !== undefined ? { fence: attempt.fence } : {}),
    }
  }
  // Custom minimal test doubles without async preparation execute synchronously right after consume.
  commitHandoff()
  return attempt.fence !== undefined ? { mode: 'mutation', fence: attempt.fence } : undefined
}

function consumeAttemptForDirectTransport(
  attempt: ClaimedAttempt,
  kind: 'print' | 'tag',
  onHandoffCommitted: (() => void) | undefined,
): void {
  const authority = checkClaimedAttemptAuthority(attempt)
  if (!authority.ok) {
    throwAuthorityDenied(authority)
  }
  if (!consumeClaimedAttempt(attempt)) {
    throw new JdeConfigurationError(
      `Refusing to execute durable "${kind}" intent: ClaimedAttempt permit was already consumed or revoked.`,
    )
  }
  onHandoffCommitted?.()
}

function parsePrintReceipt(receipt: unknown): LabelPrintReceipt {
  if (isPlainRecord(receipt)) {
    const { acknowledged, detail } = receipt
    if (typeof acknowledged === 'boolean' && (detail === undefined || typeof detail === 'string')) {
      return { acknowledged, ...(detail !== undefined ? { detail } : {}) }
    }
  }
  throw new Error(
    'The printer returned an unreadable receipt. Check the printer before reprinting.',
  )
}

async function dispatchPreparedIntent(
  attempt: ClaimedAttempt,
  prepared: PreparedIntentExecution,
  onHandoffCommitted: (() => void) | undefined,
): Promise<DurableWriteExecutionResult> {
  switch (prepared.kind) {
    case 'orchestration': {
      const dispatchOptions = buildHandoffDispatchOptions(
        attempt,
        prepared.client,
        onHandoffCommitted,
      )
      const reply = await (dispatchOptions !== undefined
        ? prepared.client.invoke(
            prepared.intent.orchestration,
            prepared.intent.payload,
            dispatchOptions,
          )
        : prepared.client.invoke(prepared.intent.orchestration, prepared.intent.payload))
      return { kind: 'orchestration', reply, payload: prepared.intent.payload }
    }
    case 'formService': {
      const dispatchOptions = buildHandoffDispatchOptions(
        attempt,
        prepared.client,
        onHandoffCommitted,
      )
      const result = await callAisFormService(
        prepared.client,
        prepared.intent.request,
        dispatchOptions,
      )
      return { kind: 'formService', result }
    }
    case 'moText': {
      const dispatchOptions = buildHandoffDispatchOptions(
        attempt,
        prepared.client,
        onHandoffCommitted,
      )
      const reply = await addMediaObjectText(
        prepared.client,
        prepared.intent.moStructure,
        prepared.intent.moKey,
        prepared.intent.inputText,
        dispatchOptions,
      )
      return { kind: 'moText', reply }
    }
    case 'moUpload': {
      const dispatchOptions = buildHandoffDispatchOptions(
        attempt,
        prepared.client,
        onHandoffCommitted,
      )
      const result = await uploadMediaObjectFile(
        prepared.client,
        {
          moStructure: prepared.intent.moStructure,
          moKey: prepared.intent.moKey,
          fileName: prepared.intent.fileName,
          mimeType: prepared.intent.mimeType,
          bytes: prepared.uploadBytes,
        },
        dispatchOptions,
      )
      return { kind: 'moUpload', result }
    }
    case 'ube': {
      const dispatchOptions = buildHandoffDispatchOptions(
        attempt,
        prepared.client,
        onHandoffCommitted,
      )
      const result = await submitUbeReport(
        prepared.client,
        prepared.intent.request,
        dispatchOptions,
      )
      return { kind: 'ube', result }
    }
    case 'print': {
      consumeAttemptForDirectTransport(attempt, 'print', onHandoffCommitted)
      const receipt: unknown = await prepared.printer.printZpl(prepared.intent.request)
      return { kind: 'print', receipt: parsePrintReceipt(receipt) }
    }
    case 'tag': {
      consumeAttemptForDirectTransport(attempt, 'tag', onHandoffCommitted)
      const raw = await prepared.tagBridge.writeTag(prepared.intent.tagKey, prepared.intent.value)
      const result: TagWriteResult = isTagWriteResult(raw)
        ? raw
        : {
            status: 'uncertain',
            message: 'PLC tag bridge did not report a Gateway result for this write.',
          }
      return { kind: 'tag', result }
    }
    default:
      return assertNever(prepared)
  }
}

/**
 * Executes the frozen `DurableWriteIntent` bound inside a live `ClaimedAttempt` permit through
 * the single exhaustive transport switch. Checks live dispatch authority (`!signal.aborted && admit()`)
 * before preparation and atomically consumes the single-use permit synchronously at the transport
 * handoff boundary, threading `attempt.fence` explicitly. Rejects forged, revoked, consumed,
 * stale, lease-lost, missing-intent, wrong-kind, or digest-mismatched calls with `dispatch: 'not-sent'`
 * and zero transport calls.
 */
export async function executeIntent(
  attempt: ClaimedAttempt,
  transports: DurableWriteTransports,
): Promise<DurableWriteExecutionResult> {
  const initialAuthority = checkClaimedAttemptAuthority(attempt)
  if (!initialAuthority.ok) {
    throwAuthorityDenied(initialAuthority)
  }
  const intent = extractClaimedWriteIntent(attempt.payload)
  if (intent === undefined) {
    throw new JdeConfigurationError(
      'Refusing to execute durable write: ClaimedAttempt payload is missing a valid frozen { intent } DurableWriteIntent.',
    )
  }
  if (transports.expectedKind !== undefined && intent.kind !== transports.expectedKind) {
    throw new JdeConfigurationError(
      `Refusing to execute durable write: ClaimedAttempt is bound to "${intent.kind}", not "${transports.expectedKind}".`,
    )
  }
  assertExpectedOrchestration(intent, transports.expectedOrchestration)
  const prepared = prepareIntentExecution(intent, transports)
  return dispatchPreparedIntent(attempt, prepared, transports.onHandoffCommitted)
}
