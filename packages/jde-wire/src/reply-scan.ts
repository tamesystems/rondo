import { ownEnumerableKeys, reserve, type InspectionBudget } from './inspection-budget.ts'
import { isSensitiveFieldKey, REDACTED_VALUE, redactInlineSecrets } from './redact.ts'

/**
 * Maximum nesting depth inspected in a JD Edwards reply envelope.
 *
 * @public
 */
export const REPLY_DEPTH_MAX: number = 12

/**
 * Maximum total envelope nodes inspected in a JD Edwards reply.
 *
 * @public
 */
export const REPLY_NODES_MAX: number = 2048

/**
 * Maximum byte length accepted for a JD Edwards response body (2 MiB).
 *
 * @public
 */
export const RESPONSE_BYTES_MAX: number = 2_097_152

/**
 * Envelope-level classification status for a JD Edwards reply.
 *
 * @public
 */
export type JdeReplyStatus = 'ok' | 'warning' | 'error' | 'expired' | 'invalid'

/**
 * Optional domain policy controlling reply classification and business message extraction.
 *
 * @public
 */
export interface JdeReplyPolicy {
  readonly businessMessage?: ((reply: unknown) => string | undefined) | undefined
  readonly domainExceptions?: readonly string[] | undefined
}

/**
 * Result of classifying a JD Edwards reply envelope.
 *
 * @public
 */
export interface JdeReplyClassification {
  readonly status: JdeReplyStatus
  readonly message?: string | undefined
  readonly domainCode?: string | undefined
  readonly rawSummary: string
}

const INVALID_TOKEN_RE =
  /\b(?:token(?:[ _-]+(?:is|has))?[ _-]+(?:invalid|expired)|(?:invalid|expired)[ _-]+(?:session[ _-]+)?token|jas session (?:is )?invalid|session (?:has |is )?expired)\b/i
const CONTINUED_ON_ERROR_RE = /\bcontinu(?:e|ed|ing)[ _-]+on[ _-]+error\b/i
const FAILED_STATUSES: ReadonlySet<string> = new Set(['ERROR', 'FAIL', 'FAILED', 'FAILURE'])
const FAILED_MESSAGE_RE = /^(?:ERRORS?|FAIL(?:ED|URES?)?)\b/i
const WARNING_MESSAGE_RE = /^WARN(?:INGS?)?\b/i
const SERVICE_REQUEST_RE = /^ServiceRequest(?:\d+|:\s.+)?$/

const STATUS_FIELDS: ReadonlySet<string> = new Set(['status', 'jde__status', 'errorCode'])
const ERROR_FIELDS: ReadonlySet<string> = new Set([
  'error',
  'errors',
  'jde__errors',
  'sysErrors',
  'exception',
])
const WARNING_FIELDS: ReadonlySet<string> = new Set([
  'warnings',
  'jde__warnings',
  'CONTINUED_ON_ERROR',
  'CONTINUE_ON_ERROR',
])
const MESSAGE_FIELDS: ReadonlySet<string> = new Set([
  'message',
  'errorText',
  'jde__message',
  'jde__simpleMessage',
])
const ENVELOPE_DESCENT_KEYS: ReadonlySet<string> = new Set([
  'errorDescription',
  'JAS Response',
  'forms',
  'results',
  'userInfo',
])
const IGNORED_ERROR_MESSAGE_KEYS: ReadonlySet<string> = new Set(['rowset', 'gridData', 'data'])
const ERROR_MESSAGE_ARRAY_KEYS: ReadonlySet<string> = new Set(['forms', 'results'])
const IGNORED_PATTERN_KEYS: ReadonlySet<string> = new Set(['rowset', 'gridData'])
const SUMMARY_MAX_CHARS = 512
const SUMMARY_MAX_NODES = 64
const SUMMARY_MAX_DEPTH = 4
const SUMMARY_MAX_ARRAY_ITEMS = 8
const SUMMARY_MAX_KEYS = 12
const SUMMARY_MAX_STRING_CHARS = 160

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function ownField(value: unknown, key: string): unknown {
  if (!isPlainRecord(value)) {
    return undefined
  }
  return Object.getOwnPropertyDescriptor(value, key)?.value
}

function isPopulated(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.length > 0
  }
  if (isPlainRecord(value)) {
    for (const key in value) {
      if (Object.hasOwn(value, key)) {
        return true
      }
    }
    return false
  }
  return typeof value === 'string' ? value.trim() !== '' : Boolean(value)
}

function shouldDescendEnvelopeKey(key: string, errorContext: boolean): boolean {
  if (
    (errorContext && !IGNORED_PATTERN_KEYS.has(key)) ||
    ERROR_FIELDS.has(key) ||
    WARNING_FIELDS.has(key) ||
    MESSAGE_FIELDS.has(key)
  ) {
    return true
  }
  return ENVELOPE_DESCENT_KEYS.has(key) || key.startsWith('fs_') || SERVICE_REQUEST_RE.test(key)
}

function sanitizeSummaryArray(
  items: readonly unknown[],
  seen: Set<object>,
  budget: { remaining: number },
  depth: number,
): unknown[] {
  const out: unknown[] = []
  const limit = Math.min(items.length, SUMMARY_MAX_ARRAY_ITEMS)
  for (let i = 0; i < limit; i += 1) {
    out.push(sanitizeSummaryNode(items[i], seen, budget, depth + 1))
  }
  if (items.length > SUMMARY_MAX_ARRAY_ITEMS) {
    out.push(`...(${items.length - SUMMARY_MAX_ARRAY_ITEMS} more)`)
  }
  return out
}

function sanitizeSummaryNode(
  value: unknown,
  seen: Set<object>,
  budget: { remaining: number },
  depth: number,
): unknown {
  if (budget.remaining <= 0 || depth > SUMMARY_MAX_DEPTH) {
    return '[Truncated]'
  }
  budget.remaining -= 1
  if (value === null || typeof value === 'boolean' || typeof value === 'number') {
    return value
  }
  if (typeof value === 'string') {
    const clean = redactInlineSecrets(value)
    return clean.length > SUMMARY_MAX_STRING_CHARS
      ? `${clean.slice(0, SUMMARY_MAX_STRING_CHARS - 3)}...`
      : clean
  }
  if (typeof value !== 'object') {
    return `[${typeof value}]`
  }
  if (seen.has(value)) {
    return '[Circular]'
  }
  seen.add(value)
  if (Array.isArray(value)) {
    return sanitizeSummaryArray(value, seen, budget, depth)
  }
  return sanitizeSummaryRecord(value as Record<string, unknown>, seen, budget, depth)
}

function sanitizeSummaryRecord(
  record: Record<string, unknown>,
  seen: Set<object>,
  budget: { remaining: number },
  depth: number,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  let count = 0
  for (const key of ownEnumerableKeys(record)) {
    if (count >= SUMMARY_MAX_KEYS) {
      out['...'] = 'truncated'
      break
    }
    count += 1
    if (isSensitiveFieldKey(key)) {
      out[key] = REDACTED_VALUE
      continue
    }
    const val = ownField(record, key)
    out[key] = sanitizeSummaryNode(val, seen, budget, depth + 1)
  }
  return out
}

export function summarizeReply(value: unknown): string {
  if (value === undefined) {
    return 'undefined'
  }
  try {
    const safe = sanitizeSummaryNode(value, new Set<object>(), { remaining: SUMMARY_MAX_NODES }, 0)
    const encoded = JSON.stringify(safe)
    if (encoded.length <= SUMMARY_MAX_CHARS) {
      return encoded
    }
    return `${encoded.slice(0, SUMMARY_MAX_CHARS - 3)}...`
  } catch {
    return '[Unserializable reply]'
  }
}

interface ScanState {
  budget: number
  ambiguousError: boolean
  failure: boolean
  warning: boolean
  expired: boolean
  invalid: boolean
  domainCode: string | undefined
}

interface WorkItem {
  readonly depth: number
  readonly errorContext: boolean
  readonly businessErrorArray?: boolean
  readonly value: unknown
}

export function normalizedStatus(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : ''
}

function inspectStringStatus(
  key: string,
  raw: string,
  isDomainException: boolean,
  state: ScanState,
): void {
  if (INVALID_TOKEN_RE.test(raw)) {
    state.expired = true
    return
  }
  if (key === 'errorCode') {
    if (!isDomainException) {
      state.failure = true
    }
    return
  }
  const upper = normalizedStatus(raw)
  if (FAILED_STATUSES.has(upper)) {
    if (!isDomainException) {
      state.failure = true
    }
    return
  }
  state.ambiguousError = true
  if (upper === 'SUCCESS') {
    return
  }
  state.warning = true
}

function inspectStatusField(
  key: string,
  part: unknown,
  isDomainException: boolean,
  state: ScanState,
): void {
  if (key === 'status' && typeof part === 'number') {
    if (part >= 400) {
      state.failure = true
      state.ambiguousError = true
    } else if (part < 200 || part >= 300) {
      state.warning = true
    }
    return
  }
  if (!isPopulated(part)) {
    return
  }
  if (typeof part === 'string') {
    inspectStringStatus(key, part, isDomainException, state)
    return
  }
  if (key === 'errorCode') {
    state.failure = true
    return
  }
  state.warning = true
}

function inspectSimpleMessage(part: unknown, state: ScanState): void {
  if (part === undefined) {
    return
  }
  if (typeof part !== 'string') {
    state.warning = true
    return
  }
  const trimmed = part.trim()
  if (FAILED_MESSAGE_RE.test(trimmed)) {
    state.failure = true
  } else if (WARNING_MESSAGE_RE.test(trimmed)) {
    state.warning = true
  }
}

function isBusinessErrorItem(item: unknown): boolean {
  if (typeof item === 'string') {
    return item.trim() !== ''
  }
  return (
    isPlainRecord(item) &&
    firstNonEmptyString(item, ['CODE', 'DESC', 'TITLE', 'message', 'errorText', 'detail']) !==
      undefined
  )
}

function inspectRecordEntry(
  key: string,
  part: unknown,
  node: WorkItem,
  domainException: boolean,
  work: WorkItem[],
  state: ScanState,
): void {
  if (STATUS_FIELDS.has(key)) {
    inspectStatusField(key, part, domainException, state)
  }
  if (key === 'jde__simpleMessage') {
    inspectSimpleMessage(part, state)
  }
  const isError = ERROR_FIELDS.has(key)
  const isWarn = WARNING_FIELDS.has(key)
  if (isError && isPopulated(part)) {
    state.failure = true
    if (!Array.isArray(part) && !isBusinessErrorItem(part)) {
      state.ambiguousError = true
    }
  }
  if (isWarn && isPopulated(part)) {
    state.warning = true
  }
  if (shouldDescendEnvelopeKey(key, node.errorContext)) {
    work.push({
      depth: node.depth + 1,
      errorContext: isError || isWarn || node.errorContext,
      businessErrorArray: isError,
      value: part,
    })
  }
}

function inspectRecordNode(
  node: WorkItem,
  record: Record<string, unknown>,
  policy: JdeReplyPolicy,
  work: WorkItem[],
  state: ScanState,
): void {
  const rootErrorCode = node.depth === 0 ? ownField(record, 'errorCode') : undefined
  const domainException =
    typeof rootErrorCode === 'string' && (policy.domainExceptions?.includes(rootErrorCode) ?? false)
  if (typeof rootErrorCode === 'string' && rootErrorCode.trim() !== '') {
    state.domainCode = rootErrorCode.trim()
  }
  for (const key of ownEnumerableKeys(record)) {
    if (--state.budget < 0) {
      state.invalid = true
      return
    }
    inspectRecordEntry(key, ownField(record, key), node, domainException, work, state)
  }
}

function inspectWorkNode(
  node: WorkItem,
  policy: JdeReplyPolicy,
  work: WorkItem[],
  state: ScanState,
): void {
  if (typeof node.value === 'string') {
    if (INVALID_TOKEN_RE.test(node.value)) {
      state.expired = true
      return
    }
    if (CONTINUED_ON_ERROR_RE.test(node.value)) {
      state.warning = true
    }
    return
  }
  if (Array.isArray(node.value)) {
    if (node.value.length > state.budget - work.length) {
      state.invalid = true
      return
    }
    for (const child of node.value) {
      if (node.businessErrorArray && !isBusinessErrorItem(child)) {
        state.ambiguousError = true
      }
      work.push({ depth: node.depth + 1, errorContext: node.errorContext, value: child })
    }
    return
  }
  if (isPlainRecord(node.value)) {
    inspectRecordNode(node, node.value, policy, work, state)
  }
}

function finalizeScanStatus(state: ScanState): JdeReplyStatus {
  if (state.expired) {
    return 'expired'
  }
  if (state.invalid) {
    return 'invalid'
  }
  if (state.warning) {
    return 'warning'
  }
  if (state.failure) {
    return 'error'
  }
  return 'ok'
}

function inspectEnvelopeObject(
  value: Record<string, unknown>,
  policy: JdeReplyPolicy,
  state: ScanState,
): void {
  const work: WorkItem[] = [{ depth: 0, errorContext: false, value }]
  for (let node = work.pop(); node !== undefined; node = work.pop()) {
    if (node.depth > REPLY_DEPTH_MAX || --state.budget < 0) {
      state.invalid = true
      break
    }
    inspectWorkNode(node, policy, work, state)
    if (state.expired || state.invalid) {
      break
    }
  }
}

function firstNonEmptyString(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const val = ownField(record, key)
    if (typeof val === 'string' && val.trim() !== '') {
      return val.trim()
    }
  }
  return undefined
}

function firstErrorArrayMessage(list: unknown, budget: InspectionBudget): string | undefined {
  if (!Array.isArray(list) || !reserve(budget, list.length)) {
    return undefined
  }
  for (const item of list) {
    if (typeof item === 'string' && item.trim() !== '') {
      return item.trim()
    }
    if (isPlainRecord(item)) {
      const desc = firstNonEmptyString(item, ['DESC', 'TITLE', 'message', 'errorText'])
      if (desc !== undefined) {
        return desc
      }
    }
  }
  return undefined
}

function extractRecordErrorMessage(
  record: Record<string, unknown>,
  budget: InspectionBudget,
): string | undefined {
  const direct = firstNonEmptyString(record, [
    'jde__simpleMessage',
    'message',
    'errorText',
    'jde__message',
    'error',
    'exception',
  ])
  if (direct !== undefined) {
    return direct
  }
  for (const key of ['sysErrors', 'errors', 'jde__errors'] as const) {
    const found = firstErrorArrayMessage(ownField(record, key), budget)
    if (found !== undefined) {
      return found
    }
  }
  return undefined
}

function* diagnosticKeys(
  record: Record<string, unknown>,
  budget: InspectionBudget,
  ignored: ReadonlySet<string>,
) {
  for (const key of ownEnumerableKeys(record)) {
    if (!reserve(budget, 1)) {
      return
    }
    if (!ignored.has(key)) {
      yield key
    }
  }
}

function enqueueErrorMessageChildren(
  work: { readonly depth: number; readonly node: Record<string, unknown> }[],
  record: Record<string, unknown>,
  nextDepth: number,
  budget: InspectionBudget,
): void {
  for (const key of diagnosticKeys(record, budget, IGNORED_ERROR_MESSAGE_KEYS)) {
    const child = ownField(record, key)
    if (isPlainRecord(child)) {
      work.push({ depth: nextDepth, node: child })
    } else if (Array.isArray(child) && ERROR_MESSAGE_ARRAY_KEYS.has(key)) {
      if (!reserve(budget, child.length)) {
        return
      }
      for (const entry of child) {
        if (isPlainRecord(entry)) {
          work.push({ depth: nextDepth, node: entry })
        }
      }
    }
  }
}

/**
 * Extracts a concise human-readable error or status message from an AIS or Orchestrator JSON envelope.
 *
 * @public
 */
export function extractAisErrorMessage(value: unknown): string | undefined {
  if (!isPlainRecord(value)) {
    return undefined
  }
  const work: { readonly depth: number; readonly node: Record<string, unknown> }[] = [
    { depth: 0, node: value },
  ]
  const budget = { remaining: REPLY_NODES_MAX - 1 }
  for (const item of work) {
    if (item.depth > REPLY_DEPTH_MAX) {
      return undefined
    }
    const found = extractRecordErrorMessage(item.node, budget)
    if (found !== undefined) {
      return redactInlineSecrets(found)
    }
    enqueueErrorMessageChildren(work, item.node, item.depth + 1, budget)
  }
  return undefined
}

function enqueuePatternChildren(
  work: { readonly depth: number; readonly value: unknown }[],
  nodeValue: unknown,
  nextDepth: number,
  budget: InspectionBudget,
  extraKeys?: ReadonlySet<string>,
): boolean {
  if (Array.isArray(nodeValue)) {
    if (!reserve(budget, nodeValue.length)) {
      return false
    }
    for (const child of nodeValue) {
      work.push({ depth: nextDepth, value: child })
    }
    return false
  }
  if (!isPlainRecord(nodeValue)) {
    return false
  }
  for (const key of diagnosticKeys(nodeValue, budget, IGNORED_PATTERN_KEYS)) {
    const child = ownField(nodeValue, key)
    if (extraKeys?.has(key) && isPopulated(child)) {
      return true
    }
    work.push({ depth: nextDepth, value: child })
  }
  return false
}

function scanEnvelopePattern(
  value: unknown,
  pattern: RegExp,
  extraKeys?: ReadonlySet<string>,
): boolean {
  const work: { readonly depth: number; readonly value: unknown }[] = [{ depth: 0, value }]
  const budget = { remaining: REPLY_NODES_MAX - 1 }
  for (let node = work.pop(); node !== undefined; node = work.pop()) {
    if (node.depth > REPLY_DEPTH_MAX || budget.remaining < 0) {
      return false
    }
    if (typeof node.value === 'string') {
      if (pattern.test(node.value)) {
        return true
      }
      continue
    }
    if (enqueuePatternChildren(work, node.value, node.depth + 1, budget, extraKeys)) {
      return true
    }
  }
  return false
}

const CONTINUE_ON_ERROR_KEYS: ReadonlySet<string> = new Set([
  'CONTINUED_ON_ERROR',
  'CONTINUE_ON_ERROR',
])

/**
 * Detects expired or invalid AIS/JAS token messages inside a JD Edwards JSON envelope.
 *
 * @public
 */
export function isInvalidAisTokenReply(value: unknown): boolean {
  return scanEnvelopePattern(value, INVALID_TOKEN_RE)
}

/**
 * Detects Continue-on-Error warning markers inside a JD Edwards JSON envelope.
 *
 * @public
 */
export function hasContinueOnErrorWarning(value: unknown): boolean {
  return scanEnvelopePattern(value, CONTINUED_ON_ERROR_RE, CONTINUE_ON_ERROR_KEYS)
}

function resolveBusinessMessage(value: unknown, policy: JdeReplyPolicy): string | undefined {
  try {
    const custom = policy.businessMessage?.(value)
    if (typeof custom === 'string' && custom.trim() !== '') {
      return custom.trim()
    }
  } catch {
    // A diagnostic callback cannot change the evidence in a dispatched reply.
  }
  return extractAisErrorMessage(value)
}

/**
 * Classifies a JD Edwards reply envelope using bounded own-property inspection.
 * Grid row data never participates in error or token-expiry classification.
 *
 * @public
 */
export function classifyReply(value: unknown, policy: JdeReplyPolicy = {}): JdeReplyClassification {
  return inspectReply(value, policy).reply
}

export function inspectReply(
  value: unknown,
  policy: JdeReplyPolicy,
): {
  readonly reply: JdeReplyClassification
  readonly ambiguousError: boolean
} {
  const state: ScanState = {
    budget: REPLY_NODES_MAX,
    ambiguousError: false,
    failure: false,
    warning: false,
    expired: false,
    invalid: false,
    domainCode: undefined,
  }
  const reply = classifyReplyWithState(value, policy, state)
  return { reply, ambiguousError: state.ambiguousError }
}

function classifyReplyWithState(
  value: unknown,
  policy: JdeReplyPolicy,
  state: ScanState,
): JdeReplyClassification {
  const rawSummary = summarizeReply(value)
  if (typeof value === 'string') {
    if (INVALID_TOKEN_RE.test(value)) {
      return { status: 'expired', message: value.trim() || undefined, rawSummary }
    }
    if (CONTINUED_ON_ERROR_RE.test(value)) {
      return { status: 'warning', message: value.trim() || undefined, rawSummary }
    }
    return { status: 'invalid', rawSummary }
  }
  if (!isPlainRecord(value)) {
    return { status: 'invalid', rawSummary }
  }
  inspectEnvelopeObject(value, policy, state)
  const message = resolveBusinessMessage(value, policy)
  return {
    status: finalizeScanStatus(state),
    ...(message !== undefined ? { message } : {}),
    ...(state.domainCode !== undefined ? { domainCode: state.domainCode } : {}),
    rawSummary,
  }
}

/**
 * Returns true when a JD Edwards reply envelope contains no error, warning, expiry, or structural violation.
 * Note: for mutations, absence of error is NOT sufficient proof of confirmation; use
 * {@link classifyMutationOutcome} or {@link isMutationAck} to require positive evidence.
 *
 * @public
 */
export function isJdeSuccess(value: unknown, policy: JdeReplyPolicy = {}): boolean {
  return classifyReply(value, policy).status === 'ok'
}
