import {
  classifyMutationOutcome,
  classifyOutcome,
  type JdeMutationOutcome,
  type JdeOperationEffect,
} from './reply.ts'

// Declarative, pure Tier-0 positive-evidence classification rules for JD Edwards AIS servlets:
// - Media Object Upload (`/file/upload.ais`)
// - Media Object AddText (`/file/addtext.ais`)
// - UBE Batch Submit (`/report/execute.ais`)
// - AIS Form Service (`/formservice.ais`)
//
// Core invariant (Guarantee 1): raw-wire envelope status, endpoint-specific positive/negative
// acknowledgement, and ambiguity/contradiction signals are combined BEFORE deciding retry safety.
// Any mutation reply containing BOTH positive and negative signals (e.g.
// `{ jde__status: "SUCCESS", sequence: 3, fileUploaded: false }` or
// `{ sequence: 3, jde__status: "ERROR" }`) ALWAYS settles to `'uncertain'`, never retryable `'rejected'`.

/**
 * Three-way outcome returned by declarative servlet positive-evidence classifiers.
 *
 * @public
 */
export interface ServletWriteOutcome {
  readonly outcome: 'confirmed' | 'rejected' | 'uncertain'
  readonly message?: string | undefined
}

/**
 * Positive-evidence write classification for Media Object upload and note mutations.
 *
 * @public
 */
export interface MediaObjectWriteOutcome {
  readonly outcome: 'confirmed' | 'rejected' | 'uncertain'
  readonly sequence?: number | undefined
  readonly message?: string | undefined
}

/**
 * Extracted endpoint-specific signals evaluated alongside raw-wire `classifyOutcome`.
 *
 * @public
 */
export interface ServletEndpointEvidence {
  readonly positive: boolean
  readonly negative: boolean
  readonly ambiguous: boolean
  /** When true, confirmation requires `endpoint.positive` (bare wire ack alone cannot confirm). */
  readonly requireEndpointPositive?: boolean | undefined
  readonly message?: string | undefined
  readonly rejectMessage?: string | undefined
  readonly ambiguousMessage?: string | undefined
}

/**
 * Fallback diagnostic copy for `combineServletEvidence`.
 *
 * @public
 */
export interface ServletEvidenceMessages {
  readonly rejectFallback: string
  readonly uncertainFallback: string
  readonly contradictionFallback: string
  readonly missingPositiveFallback: string
}

/**
 * Optional pre-parsed Form Service messages forwarded alongside the raw reply envelope.
 *
 * @public
 */
export interface FormServiceEvidenceHints {
  readonly errors?: readonly string[] | undefined
  readonly warnings?: readonly string[] | undefined
}

const EXPLICIT_MEDIA_POSITIVE_STATUSES: ReadonlySet<string> = new Set(['success', 'ok', 'true'])
const EXPLICIT_MEDIA_FAILURE_STATUSES: ReadonlySet<string> = new Set([
  'fail',
  'failed',
  'failure',
  'error',
  'false',
  'rejected',
])

const UBE_JOB_KEYS: readonly string[] = ['jobNumber', 'jobNbr', 'JCJOBNBR']
const UBE_STATUS_KEYS: readonly string[] = [
  'jobStatus',
  'reportStatus',
  'submitStatus',
  'ubeStatus',
]
const UBE_FAIL_STATUS_CODES: ReadonlySet<string> = new Set([
  'E',
  'ERROR',
  'FAIL',
  'FAILED',
  'FAILURE',
  'REJECTED',
  'CANCELLED',
  'CANCELED',
  'FALSE',
])
const UBE_OK_STATUS_CODES: ReadonlySet<string> = new Set([
  'W',
  'H',
  'I',
  'P',
  'D',
  'S',
  'OK',
  'SUCCESS',
  'SUBMITTED',
  'QUEUED',
  'WAITING',
  'PROCESSING',
  'DONE',
  'TRUE',
])

const UBE_JOB_DIGITS_RE = /^\d{1,15}$/
const ALL_ZEROS_RE = /^0+$/
const POSITIVE_INT_STRING_RE = /^[1-9]\d*$/

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readOptionalTrimmedString(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim()
  }
  return ''
}

function readPrimitiveStatusString(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim()
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return ''
}

function isWireUncertain(effect: JdeOperationEffect, wire: JdeMutationOutcome): boolean {
  return (
    wire.replyStatus === 'warning' ||
    wire.replyStatus === 'invalid' ||
    (effect === 'mutation' && wire.replyStatus === 'expired')
  )
}

function resolveCombinedPositive(
  wire: JdeMutationOutcome,
  endpoint: ServletEndpointEvidence,
): boolean {
  if (endpoint.requireEndpointPositive === true) {
    return endpoint.positive
  }
  return wire.outcome === 'confirmed' || endpoint.positive
}

function pickMessage(primary: string | undefined, fallback: string): string {
  return primary !== undefined ? primary : fallback
}

function buildConfirmedOutcome(
  wire: JdeMutationOutcome,
  endpoint: ServletEndpointEvidence,
): ServletWriteOutcome {
  const msg = endpoint.message ?? wire.message
  return msg !== undefined ? { outcome: 'confirmed', message: msg } : { outcome: 'confirmed' }
}

/**
 * Pure combinator unifying raw-wire status, endpoint acknowledgement, and contradiction checks
 * BEFORE deciding retry safety (`confirmed` vs. `rejected` vs. `uncertain`).
 *
 * @public
 */
export function combineServletEvidence(options: {
  readonly effect: JdeOperationEffect
  readonly wire: JdeMutationOutcome
  readonly endpoint: ServletEndpointEvidence
  readonly messages: ServletEvidenceMessages
}): ServletWriteOutcome {
  const { effect, wire, endpoint, messages } = options
  if (isWireUncertain(effect, wire)) {
    return { outcome: 'uncertain', message: pickMessage(wire.message, messages.uncertainFallback) }
  }
  if (endpoint.ambiguous) {
    return {
      outcome: 'uncertain',
      message: pickMessage(endpoint.ambiguousMessage ?? wire.message, messages.uncertainFallback),
    }
  }
  const hasPositive = resolveCombinedPositive(wire, endpoint)
  const hasNegative = wire.outcome === 'rejected' || endpoint.negative
  if (effect === 'mutation' && hasPositive && hasNegative) {
    return { outcome: 'uncertain', message: messages.contradictionFallback }
  }
  if (hasNegative) {
    return {
      outcome: 'rejected',
      message: pickMessage(endpoint.rejectMessage ?? wire.message, messages.rejectFallback),
    }
  }
  if (hasPositive) {
    return buildConfirmedOutcome(wire, endpoint)
  }
  return {
    outcome: 'uncertain',
    message: pickMessage(wire.message, messages.missingPositiveFallback),
  }
}

type MediaSequenceEvidence =
  | { readonly kind: 'valid'; readonly sequence: number }
  | { readonly kind: 'absent' }
  | { readonly kind: 'invalid' }

function parseStringMediaSequence(raw: string): MediaSequenceEvidence {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return { kind: 'absent' }
  }
  if (!POSITIVE_INT_STRING_RE.test(trimmed)) {
    return { kind: 'invalid' }
  }
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) && parsed >= 1
    ? { kind: 'valid', sequence: parsed }
    : { kind: 'invalid' }
}

function inspectMediaSequence(
  rec: Readonly<Record<string, unknown>> | undefined,
): MediaSequenceEvidence {
  if (rec === undefined || !('sequence' in rec)) {
    return { kind: 'absent' }
  }
  const raw = rec['sequence']
  if (raw === undefined || raw === null) {
    return { kind: 'absent' }
  }
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 1
      ? { kind: 'valid', sequence: raw }
      : { kind: 'invalid' }
  }
  if (typeof raw === 'string') {
    return parseStringMediaSequence(raw)
  }
  return { kind: 'invalid' }
}

type ExplicitFlagSignal = 'positive' | 'negative' | 'absent' | 'ambiguous'

function classifyMediaStatusFlag(raw: unknown): ExplicitFlagSignal {
  if (raw === undefined) {
    return 'absent'
  }
  if (raw === true) {
    return 'positive'
  }
  if (raw === false) {
    return 'negative'
  }
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase()
    if (EXPLICIT_MEDIA_POSITIVE_STATUSES.has(normalized)) {
      return 'positive'
    }
    if (EXPLICIT_MEDIA_FAILURE_STATUSES.has(normalized)) {
      return 'negative'
    }
  }
  return 'ambiguous'
}

function classifyMediaObjectReply(
  reply: unknown,
  flagKey: 'fileUploaded' | 'addTextStatus',
  messages: {
    readonly rejectFallback: string
    readonly flagRejectFallback: string
    readonly flagAmbiguousFallback: string
    readonly uncertainFallback: string
    readonly contradictionFallback: string
    readonly missingPositiveFallback: string
  },
): MediaObjectWriteOutcome {
  const wire = classifyMutationOutcome(reply)
  const rec = isPlainRecord(reply) ? reply : undefined
  const flag = classifyMediaStatusFlag(rec?.[flagKey])
  const seq = inspectMediaSequence(rec)
  const bodyMessage = readOptionalTrimmedString(rec?.['message'])
  let ambiguousMessage: string | undefined
  if (flag === 'ambiguous') {
    ambiguousMessage = messages.flagAmbiguousFallback
  } else if (seq.kind === 'invalid') {
    ambiguousMessage = messages.uncertainFallback
  }
  const combined = combineServletEvidence({
    effect: 'mutation',
    wire,
    endpoint: {
      positive: flag === 'positive' || seq.kind === 'valid',
      negative: flag === 'negative',
      ambiguous: flag === 'ambiguous' || seq.kind === 'invalid',
      rejectMessage: flag === 'negative' ? bodyMessage || messages.flagRejectFallback : undefined,
      ambiguousMessage,
    },
    messages,
  })
  return {
    ...combined,
    ...(combined.outcome === 'confirmed' && seq.kind === 'valid' ? { sequence: seq.sequence } : {}),
  }
}

/**
 * Classifies a `/file/upload.ais` reply fail-closed: combines raw-wire status, 1-based F00165
 * `sequence`, and `fileUploaded` evidence BEFORE deciding retry safety.
 *
 * @public
 */
export function classifyMediaObjectUploadReply(reply: unknown): MediaObjectWriteOutcome {
  return classifyMediaObjectReply(reply, 'fileUploaded', {
    rejectFallback: 'JD Edwards rejected the Media Object upload.',
    flagRejectFallback: 'JD Edwards reported that the Media Object file was not uploaded.',
    flagAmbiguousFallback: 'JD Edwards returned an ambiguous Media Object upload status.',
    uncertainFallback: 'JD Edwards did not confirm the Media Object upload.',
    contradictionFallback:
      'JD Edwards returned contradictory Media Object upload confirmation and failure signals.',
    missingPositiveFallback:
      'JD Edwards returned a reply without Media Object upload confirmation evidence.',
  })
}

/**
 * Classifies a `/file/addtext.ais` reply fail-closed: combines raw-wire status, 1-based `sequence`,
 * and `addTextStatus` evidence BEFORE deciding retry safety.
 *
 * @public
 */
export function classifyMediaObjectTextReply(reply: unknown): MediaObjectWriteOutcome {
  return classifyMediaObjectReply(reply, 'addTextStatus', {
    rejectFallback: 'JD Edwards rejected the Media Object note.',
    flagRejectFallback: 'JD Edwards reported that the Media Object note was not saved.',
    flagAmbiguousFallback: 'JD Edwards returned an ambiguous Media Object note status.',
    uncertainFallback: 'JD Edwards did not confirm the Media Object note.',
    contradictionFallback:
      'JD Edwards returned contradictory Media Object note confirmation and failure signals.',
    missingPositiveFallback:
      'JD Edwards returned a reply without Media Object note confirmation evidence.',
  })
}

/**
 * Validates that a candidate JD Edwards `F986110.JCJOBNBR` value is a strictly positive integer
 * (accepting numeric strings like `"9001"` or `"0009001"` and safe positive integers, while
 * rejecting `"0"`, negative numbers, and arbitrary non-numeric strings like `"unknown"`).
 *
 * @public
 */
export function parseValidUbeJobNumber(raw: unknown): string | undefined {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 1 ? String(raw) : undefined
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (UBE_JOB_DIGITS_RE.test(trimmed) && !ALL_ZEROS_RE.test(trimmed)) {
      return trimmed
    }
  }
  return undefined
}

function normalizeJobNumberForCompare(validJobNumber: string): string {
  const stripped = validJobNumber.replace(/^0+/, '')
  return stripped === '' ? '0' : stripped
}

type UbeJobEvidence =
  | { readonly kind: 'valid'; readonly jobNumber: string }
  | { readonly kind: 'absent' }
  | { readonly kind: 'invalid'; readonly message: string }

function isAbsentJobValue(raw: unknown): boolean {
  return raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')
}

function formatInvalidJobToken(raw: unknown): string {
  return typeof raw === 'string' || typeof raw === 'number' ? String(raw) : typeof raw
}

function inspectUbeJobNumberEvidence(
  rec: Readonly<Record<string, unknown>> | undefined,
): UbeJobEvidence {
  if (rec === undefined) {
    return { kind: 'absent' }
  }
  const validSeen: string[] = []
  const canonicalSeen = new Set<string>()
  for (const key of UBE_JOB_KEYS) {
    const raw = rec[key]
    if (isAbsentJobValue(raw)) {
      continue
    }
    const valid = parseValidUbeJobNumber(raw)
    if (valid === undefined) {
      return {
        kind: 'invalid',
        message: `JD Edwards returned an invalid batch job number ("${formatInvalidJobToken(raw)}").`,
      }
    }
    validSeen.push(valid)
    canonicalSeen.add(normalizeJobNumberForCompare(valid))
  }
  if (validSeen.length === 0) {
    return { kind: 'absent' }
  }
  if (canonicalSeen.size > 1) {
    return {
      kind: 'invalid',
      message: 'JD Edwards returned conflicting batch job numbers in the submission reply.',
    }
  }
  return { kind: 'valid', jobNumber: validSeen[0] ?? '' }
}

function classifySingleUbeStatusValue(raw: unknown): 'ok' | 'failed' | 'ambiguous' {
  if (raw === false) {
    return 'failed'
  }
  if (raw === true) {
    return 'ok'
  }
  const normalized = readPrimitiveStatusString(raw).toUpperCase()
  if (UBE_FAIL_STATUS_CODES.has(normalized)) {
    return 'failed'
  }
  return UBE_OK_STATUS_CODES.has(normalized) ? 'ok' : 'ambiguous'
}

function inspectUbeStatusEvidence(rec: Readonly<Record<string, unknown>> | undefined): {
  readonly positive: boolean
  readonly negative: boolean
  readonly ambiguous: boolean
} {
  if (rec === undefined) {
    return { positive: false, negative: false, ambiguous: false }
  }
  let positive = false
  let negative = false
  let ambiguous = false
  for (const boolKey of ['submitted', 'success'] as const) {
    const val = rec[boolKey]
    if (val === undefined) {
      continue
    }
    if (val === true) {
      positive = true
    } else if (val === false) {
      negative = true
    } else {
      ambiguous = true
    }
  }
  for (const key of UBE_STATUS_KEYS) {
    const raw = rec[key]
    if (raw === undefined) {
      continue
    }
    const verdict = classifySingleUbeStatusValue(raw)
    if (verdict === 'ok') {
      positive = true
    } else if (verdict === 'failed') {
      negative = true
    } else {
      ambiguous = true
    }
  }
  return { positive, negative, ambiguous }
}

/**
 * Classifies a `/report/execute.ais` UBE submission reply fail-closed: combines raw-wire status,
 * strict positive-integer `jobNumber` (`jobNumber`/`jobNbr`/`JCJOBNBR`), and status flags BEFORE
 * deciding retry safety.
 *
 * @public
 */
export function classifyUbeSubmitReply(reply: unknown): ServletWriteOutcome {
  const wire = classifyMutationOutcome(reply)
  const rec = isPlainRecord(reply) ? reply : undefined
  const job = inspectUbeJobNumberEvidence(rec)
  const status = inspectUbeStatusEvidence(rec)
  const bodyMessage = readOptionalTrimmedString(rec?.['message'])
  const statusContradiction = status.positive && status.negative
  let rejectMessage: string | undefined
  if (status.negative) {
    rejectMessage = bodyMessage || 'JD Edwards rejected the batch report submission.'
  }
  let ambiguousMessage: string | undefined
  if (job.kind === 'invalid') {
    ambiguousMessage = job.message
  } else if (statusContradiction) {
    ambiguousMessage =
      'JD Edwards returned contradictory batch job confirmation and failure status signals.'
  } else if (status.ambiguous) {
    ambiguousMessage = 'JD Edwards returned an unrecognized batch submission status.'
  }
  return combineServletEvidence({
    effect: 'mutation',
    wire,
    endpoint: {
      positive: job.kind === 'valid',
      negative: status.negative,
      ambiguous: job.kind === 'invalid' || status.ambiguous || statusContradiction,
      rejectMessage,
      ambiguousMessage,
    },
    messages: {
      rejectFallback: 'JD Edwards rejected the batch report submission.',
      uncertainFallback: 'JD Edwards did not confirm the batch report submission.',
      contradictionFallback:
        'JD Edwards returned contradictory batch job confirmation and failure status signals.',
      missingPositiveFallback:
        'JD Edwards returned a reply without a job number or batch submission confirmation.',
    },
  })
}

function collectRawFormNodes(raw: unknown): readonly Readonly<Record<string, unknown>>[] {
  if (!isPlainRecord(raw)) {
    return []
  }
  const nodes: Readonly<Record<string, unknown>>[] = []
  for (const [key, val] of Object.entries(raw)) {
    if (key.startsWith('fs_') && isPlainRecord(val)) {
      nodes.push(val)
    }
  }
  return nodes
}

function isNonEmptyArray(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0
}

function isEmptyOrUndefinedArray(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.length === 0)
}

function inspectSingleFormNode(node: Readonly<Record<string, unknown>>): {
  readonly hasError: boolean
  readonly hasWarning: boolean
  readonly isCleanMutationNode: boolean
} {
  const errs = node['errors']
  const sysErrs = node['sysErrors']
  const warns = node['warnings']
  const hasError = isNonEmptyArray(errs) || isNonEmptyArray(sysErrs)
  const hasWarning = isNonEmptyArray(warns)
  const isCleanMutationNode =
    Array.isArray(errs) &&
    errs.length === 0 &&
    isEmptyOrUndefinedArray(sysErrs) &&
    isEmptyOrUndefinedArray(warns)
  return { hasError, hasWarning, isCleanMutationNode }
}

function aggregateFormNodeStats(formNodes: readonly Readonly<Record<string, unknown>>[]): {
  readonly anyNodeError: boolean
  readonly anyNodeWarning: boolean
  readonly cleanNodeCount: number
} {
  let anyNodeError = false
  let anyNodeWarning = false
  let cleanNodeCount = 0
  for (const node of formNodes) {
    const inspected = inspectSingleFormNode(node)
    if (inspected.hasError) {
      anyNodeError = true
    }
    if (inspected.hasWarning) {
      anyNodeWarning = true
    }
    if (inspected.isCleanMutationNode) {
      cleanNodeCount += 1
    }
  }
  return { anyNodeError, anyNodeWarning, cleanNodeCount }
}

function formAmbiguousMessage(
  hintWarnings: readonly string[],
  mixedFormNodes: boolean,
): string | undefined {
  if (hintWarnings.length > 0) {
    return hintWarnings.join('; ')
  }
  if (mixedFormNodes) {
    return 'JD Edwards Form Service returned contradictory confirmed and errored form nodes.'
  }
  return undefined
}

function isFormPositive(
  formCount: number,
  cleanNodeCount: number,
  effect: JdeOperationEffect,
  negative: boolean,
  hasWarning: boolean,
): boolean {
  if (formCount === 0 || negative || hasWarning) {
    return false
  }
  return effect === 'read' || cleanNodeCount === formCount
}

function hasTopLevelFormError(raw: unknown): boolean {
  if (!isPlainRecord(raw)) {
    return false
  }
  return isNonEmptyArray(raw['errors']) || isNonEmptyArray(raw['sysErrors'])
}

function hasTopLevelFormWarning(raw: unknown): boolean {
  return isPlainRecord(raw) && isNonEmptyArray(raw['warnings'])
}

function joinOptionalMessages(items: readonly string[]): string | undefined {
  return items.length > 0 ? items.join('; ') : undefined
}

function inspectFormNodes(
  raw: unknown,
  effect: JdeOperationEffect,
  hints?: FormServiceEvidenceHints,
): {
  readonly positive: boolean
  readonly negative: boolean
  readonly ambiguous: boolean
  readonly rejectMessage?: string | undefined
  readonly ambiguousMessage?: string | undefined
} {
  const formNodes = collectRawFormNodes(raw)
  const hintErrors = hints?.errors ?? []
  const hintWarnings = hints?.warnings ?? []
  const stats = aggregateFormNodeStats(formNodes)
  const negative = hintErrors.length > 0 || hasTopLevelFormError(raw) || stats.anyNodeError
  const hasWarning = hintWarnings.length > 0 || hasTopLevelFormWarning(raw) || stats.anyNodeWarning
  const mixedFormNodes = effect === 'mutation' && stats.cleanNodeCount > 0 && negative
  return {
    positive: isFormPositive(formNodes.length, stats.cleanNodeCount, effect, negative, hasWarning),
    negative,
    ambiguous: hasWarning || mixedFormNodes,
    rejectMessage: joinOptionalMessages(hintErrors),
    ambiguousMessage: formAmbiguousMessage(hintWarnings, mixedFormNodes),
  }
}

/**
 * Classifies a raw AIS `/formservice.ais` reply fail-closed under explicit `'read'` or
 * `'mutation'` intent: combines raw-wire status, `fs_*` form node error/warning/cleanliness
 * evidence, and contradiction BEFORE deciding retry safety.
 *
 * @public
 */
export function classifyFormServiceReply(
  raw: unknown,
  effect: JdeOperationEffect,
  hints?: FormServiceEvidenceHints,
): ServletWriteOutcome {
  const wire = classifyOutcome(raw, effect)
  const form = inspectFormNodes(raw, effect, hints)
  const formNodes = collectRawFormNodes(raw)
  const hasWireMutationAckWithFormNodes =
    effect === 'mutation' && formNodes.length > 0 && wire.outcome === 'confirmed'
  return combineServletEvidence({
    effect,
    wire,
    endpoint: {
      positive: form.positive || hasWireMutationAckWithFormNodes,
      negative: form.negative,
      ambiguous: form.ambiguous,
      requireEndpointPositive: true,
      rejectMessage: form.rejectMessage,
      ambiguousMessage: form.ambiguousMessage,
    },
    messages: {
      rejectFallback: 'JD Edwards Form Service rejected the request.',
      uncertainFallback: 'JD Edwards Form Service did not confirm the request.',
      contradictionFallback:
        'JD Edwards Form Service returned contradictory confirmation and error signals.',
      missingPositiveFallback:
        'JD Edwards Form Service returned a reply without positive form confirmation evidence. Check EnterpriseOne before trying again.',
    },
  })
}
