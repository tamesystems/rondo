import { classifyReply, isMutationAck } from '@tamesystems/jde-wire'
import { RESPONSE_CHARS_MAX } from '@tamesystems/rondo-host'

// Shared JD Edwards orchestration response classification for Stack apps.
// Safety boundary: an orchestration reply with a WARNING, non-SUCCESS
// jde__status, non-empty errors list, or unreadable body is treated as `unknown` ("Unconfirmed"),
// never silently treated as success.

export type JdeOutcomeStatus = 'success' | 'failure' | 'unknown'

export interface JdeOutcome {
  readonly status: JdeOutcomeStatus
  readonly message: string
  readonly rawBody: string
}

type ResponseBody = Record<string, unknown>

const SERVICE_REQUEST = /^ServiceRequest\d+$/
const CLEAN_STATUS = 'SUCCESS'
const WARNING_STATUS = 'WARNING'
const FAILED_STATUSES: ReadonlySet<string> = new Set(['ERROR', 'FAIL', 'FAILED', 'FAILURE'])
const FAILED_MESSAGE = /^(ERRORS?|FAIL(ED|URES?)?)\b/
const WARNING_MESSAGE = /^WARN(INGS?)?\b/
const RESPONSE_NODE_COUNT_MAX = 200_000

function serialize(response: unknown): string {
  let nodeCount = 0
  let textChars = 0
  return (
    JSON.stringify(response, (key, value: unknown) => {
      nodeCount += 1
      textChars += key.length + (typeof value === 'string' ? value.length : 0)
      if (nodeCount > RESPONSE_NODE_COUNT_MAX || textChars > RESPONSE_CHARS_MAX) {
        throw new Error('The response is too large to read')
      }
      return value
    }) ?? ''
  )
}

function isRecord(value: unknown): value is ResponseBody {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalized(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : ''
}

function hasEntries(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.length > 0
  }
  if (value === undefined || value === null) {
    return false
  }
  return typeof value === 'string' ? value.trim() !== '' : true
}

function scopes(response: ResponseBody): ResponseBody[] {
  const found = [response]
  for (const [key, value] of Object.entries(response)) {
    if (SERVICE_REQUEST.test(key)) {
      for (const request of Array.isArray(value) ? value : [value]) {
        if (isRecord(request)) {
          found.push(request, ...Object.values(request).filter(isRecord))
        }
      }
    }
  }
  return found
}

function hasFailureSignal(scope: ResponseBody): boolean {
  const { status, jde__status: jdeStatus, jde__simpleMessage: message, exception } = scope
  if (FAILED_STATUSES.has(normalized(status)) || FAILED_STATUSES.has(normalized(jdeStatus))) {
    return true
  }
  if (Number(status) >= 400) {
    return true
  }
  if (FAILED_MESSAGE.test(normalized(message))) {
    return true
  }
  return normalized(status) !== WARNING_STATUS && hasEntries(exception)
}

function hasWarningOrErrors(scope: ResponseBody): boolean {
  const { status, jde__status: jdeStatus, jde__simpleMessage: message, errors, error } = scope
  if (normalized(status) === WARNING_STATUS) {
    return true
  }
  if (jdeStatus !== undefined && normalized(jdeStatus) !== CLEAN_STATUS) {
    return true
  }
  if (message !== undefined && typeof message !== 'string') {
    return true
  }
  if (WARNING_MESSAGE.test(normalized(message)) || hasEntries(errors) || hasEntries(error)) {
    return true
  }
  const keys = Object.keys(scope)
  return keys.length === 1 && keys[0] === 'message'
}

function extractMessage(inner: readonly ResponseBody[], fallback: string): string {
  for (const scope of inner) {
    for (const candidate of [scope.jde__simpleMessage, scope.message, scope.exception]) {
      if (typeof candidate === 'string' && candidate.trim() !== '') {
        return candidate.trim()
      }
    }
  }
  return fallback
}

function classifyWireLevel(response: ResponseBody, rawBody: string): JdeOutcome | undefined {
  if (Object.keys(response).length === 0) {
    return {
      status: 'unknown',
      message: 'JD Edwards didn’t confirm this request. Check EnterpriseOne before trying again.',
      rawBody,
    }
  }
  const wire = classifyReply(response)
  if (wire.status === 'expired') {
    return {
      status: 'failure',
      message: wire.message ?? 'Your EnterpriseOne session expired. Sign in again to continue.',
      rawBody,
    }
  }
  if (wire.status === 'warning' || wire.status === 'invalid') {
    return {
      status: 'unknown',
      message:
        wire.message ??
        'JD Edwards didn’t confirm this request. Check EnterpriseOne before trying again.',
      rawBody,
    }
  }
  return undefined
}

/** Classifies an AIS orchestration reply as `success`, `failure`, or `unknown` (Unconfirmed). */
export function classifyJdeOutcome(response: unknown): JdeOutcome {
  let rawBody: string
  try {
    rawBody = serialize(response)
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error)
    return {
      status: 'unknown',
      message: `JD Edwards returned a response that could not be read (${detail}). Check EnterpriseOne before trying again.`,
      rawBody: '',
    }
  }
  if (!isRecord(response)) {
    return {
      status: 'unknown',
      message: 'JD Edwards didn’t confirm this request. Check EnterpriseOne before trying again.',
      rawBody: response === undefined ? 'no response body' : rawBody,
    }
  }
  const wireResult = classifyWireLevel(response, rawBody)
  if (wireResult !== undefined) {
    return wireResult
  }
  const inner = scopes(response)
  if (inner.some(hasFailureSignal)) {
    return {
      status: 'failure',
      message: extractMessage(inner, 'JD Edwards reported a failure for this request.'),
      rawBody,
    }
  }
  if (inner.some(hasWarningOrErrors)) {
    return {
      status: 'unknown',
      message: extractMessage(
        inner,
        'JD Edwards didn’t confirm this request. Check EnterpriseOne before trying again.',
      ),
      rawBody,
    }
  }
  const simple = response.jde__simpleMessage
  return {
    status: 'success',
    message: typeof simple === 'string' && simple.trim() !== '' ? simple.trim() : 'Completed.',
    rawBody,
  }
}

const MUTATION_ACK_STATUSES: ReadonlySet<string> = new Set(['SUCCESS', 'OK'])

function hasScopeMutationAck(scope: ResponseBody): boolean {
  if (scope.ok === true || scope.success === true) {
    return true
  }
  if (
    MUTATION_ACK_STATUSES.has(normalized(scope.jde__status)) ||
    MUTATION_ACK_STATUSES.has(normalized(scope.status))
  ) {
    return true
  }
  const numericStatus = typeof scope.status === 'number' ? scope.status : Number.NaN
  if (numericStatus >= 200 && numericStatus < 300) {
    return true
  }
  return typeof scope.jde__simpleMessage === 'string' && scope.jde__simpleMessage.trim() !== ''
}

function hasPositiveMutationEvidence(response: ResponseBody): boolean {
  if (isMutationAck(response)) {
    return true
  }
  return scopes(response).some(hasScopeMutationAck)
}

/**
 * Classifies a dispatched JD Edwards mutation reply using positive-evidence rules aligned with
 * `@tamesystems/jde-wire` `classifyMutationOutcome`: an arbitrary unrecognized object lacking
 * explicit confirmation evidence (e.g. `{ foo: 1 }`) settles to `unknown`, never `success`.
 */
export function classifyJdeMutationOutcome(response: unknown): JdeOutcome {
  const outcome = classifyJdeOutcome(response)
  if (outcome.status !== 'success') {
    return outcome
  }
  if (isRecord(response) && hasPositiveMutationEvidence(response)) {
    return outcome
  }
  return {
    status: 'unknown',
    message:
      'JD Edwards returned a reply without explicit confirmation evidence. Check EnterpriseOne before trying again.',
    rawBody: outcome.rawBody,
  }
}
