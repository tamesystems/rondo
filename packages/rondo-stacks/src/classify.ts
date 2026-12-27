import {
  assertNever,
  classifyMutationOutcome,
  classifyReadOutcome,
  isJdeError,
  isMutationAck,
  isSensitiveFieldKey,
  REDACTED_VALUE,
  redactInlineSecrets,
  type JdeMutationConfirmationEvidence,
  type JdeMutationOutcome,
  type JdeOperationEffect,
} from '@tamesystems/jde-wire'
import { isAisAuthError, RESPONSE_CHARS_MAX } from '@tamesystems/rondo-host'
import { isLabelPrintNotSentError } from './label-print.ts'

// Thin Rondo Stacks adapter over `@tamesystems/jde-wire` (the sole wire classification authority).
// Wire policy always decides the outcome first; bounded raw-body serialization runs afterward
// purely for diagnostics. Thrown errors fail closed to `uncertain` unless carrying positive
// `not-sent` evidence.

export type JdeOutcomeStatus = 'success' | 'failure' | 'unknown'

export interface JdeOutcome {
  readonly status: JdeOutcomeStatus
  readonly message: string
  readonly rawBody: string
}

export type ThrownOutcome = 'rejected' | 'uncertain'

export interface ClassifiedThrownError {
  readonly outcome: ThrownOutcome
  readonly dispatch: 'not-sent' | 'sent'
  readonly status: 'failure' | 'unknown'
  readonly message: string
}

const RESPONSE_NODE_COUNT_MAX = 200_000
const UNCONFIRMED_MESSAGE =
  'JD Edwards didn’t confirm this request. Check EnterpriseOne before trying again.'
const MISSING_ACK_MESSAGE = 'JD Edwards replied without confirming the update.'
const FAILURE_MESSAGE = 'JD Edwards reported a failure for this request.'
const EXPIRED_MESSAGE = 'Your EnterpriseOne session expired. Sign in again to continue.'

function redactSerializedField(key: string, value: unknown): unknown {
  if (key !== '' && isSensitiveFieldKey(key)) {
    return REDACTED_VALUE
  }
  return typeof value === 'string' ? redactInlineSecrets(value) : value
}

function serialize(response: unknown): string {
  let nodeCount = 0
  let textChars = 0
  return (
    JSON.stringify(response, (key, value: unknown) => {
      nodeCount += 1
      const safeVal = redactSerializedField(key, value)
      textChars += key.length + (typeof safeVal === 'string' ? safeVal.length : 0)
      if (nodeCount > RESPONSE_NODE_COUNT_MAX || textChars > RESPONSE_CHARS_MAX) {
        throw new Error('The response is too large to read')
      }
      return safeVal
    }) ?? ''
  )
}

function serializeDiagnostics(response: unknown, fallbackSummary: string): string {
  if (response === undefined) {
    return 'no response body'
  }
  try {
    return serialize(response)
  } catch {
    return fallbackSummary
  }
}

function uncertainFallback(wire: JdeMutationOutcome, effect: JdeOperationEffect): string {
  if (wire.replyStatus === 'expired') {
    return EXPIRED_MESSAGE
  }
  if (effect === 'mutation' && wire.replyStatus === 'ok') {
    return MISSING_ACK_MESSAGE
  }
  return UNCONFIRMED_MESSAGE
}

function mapWireOutcome(
  wire: JdeMutationOutcome,
  effect: JdeOperationEffect,
  rawBody: string,
): JdeOutcome {
  switch (wire.outcome) {
    case 'confirmed':
      return {
        status: 'success',
        message: wire.message ?? 'Completed.',
        rawBody,
      }
    case 'rejected':
      return {
        status: 'failure',
        message:
          wire.message ?? (wire.replyStatus === 'expired' ? EXPIRED_MESSAGE : FAILURE_MESSAGE),
        rawBody,
      }
    case 'uncertain':
      return {
        status: 'unknown',
        message: wire.message ?? uncertainFallback(wire, effect),
        rawBody,
      }
    default:
      return assertNever(wire.outcome)
  }
}

function classifyWithEffect(
  response: unknown,
  effect: JdeOperationEffect,
  partialCommit = false,
  confirmationEvidence?: JdeMutationConfirmationEvidence,
): JdeOutcome {
  const wire =
    effect === 'mutation'
      ? classifyMutationOutcome(response, { confirmationEvidence }, partialCommit)
      : classifyReadOutcome(response)
  const rawBody = serializeDiagnostics(response, wire.rawSummary)
  if (
    confirmationEvidence &&
    wire.outcome === 'uncertain' &&
    wire.replyStatus === 'ok' &&
    isMutationAck(response)
  ) {
    return { status: 'unknown', message: MISSING_ACK_MESSAGE, rawBody }
  }
  return mapWireOutcome(wire, effect, rawBody)
}

/** Classifies a JD Edwards read/query reply as `success`, `failure`, or `unknown` (Unconfirmed). */
export function classifyJdeOutcome(response: unknown): JdeOutcome {
  return classifyWithEffect(response, 'read')
}

/**
 * Classifies a dispatched JD Edwards mutation reply using `@tamesystems/jde-wire`
 * `classifyMutationOutcome`: positive confirmation evidence (`isMutationAck`) is required for
 * `success`; empty, truncated, warning, expired, or unrecognized replies settle to `unknown`.
 */
export function classifyJdeMutationOutcome(
  response: unknown,
  partialCommit = false,
  confirmationEvidence?: JdeMutationConfirmationEvidence,
): JdeOutcome {
  return classifyWithEffect(response, 'mutation', partialCommit, confirmationEvidence)
}

/** Classifies a JD Edwards reply by switching exhaustively on binding mode (`query` | `mutation`). */
export function classifyBindingOutcome(mode: 'query' | 'mutation', response: unknown): JdeOutcome {
  switch (mode) {
    case 'query':
      return classifyWithEffect(response, 'read')
    case 'mutation':
      return classifyWithEffect(response, 'mutation')
    default:
      return assertNever(mode)
  }
}

/**
 * Returns true ONLY when `error` carries positive, typed pre-execution `not-sent` evidence from
 * the wire or auth boundary:
 * - `JdeError` / `JdeConfigurationError` with `dispatch: 'not-sent'`
 * - `AisAuthError` (including `AisSessionExpiredError` rejected at the AIS HTTP 444/401 auth
 *   filter before orchestration execution; HTTP 200 or unknown-status expired-token envelopes
 *   carry `dispatch: 'sent'` and stay `uncertain`) with `dispatch: 'not-sent'`
 */
export function hasNotSentEvidence(error: unknown): boolean {
  if (isJdeError(error)) {
    return error.dispatch === 'not-sent'
  }
  if (isAisAuthError(error)) {
    return error.dispatch === 'not-sent'
  }
  if (isLabelPrintNotSentError(error)) {
    return error.dispatch === 'not-sent'
  }
  return false
}

/**
 * Classifies any exception thrown while invoking JD Edwards fail-closed:
 * - Returns `rejected` (`dispatch: 'not-sent'`, `status: 'failure'`) ONLY when positive
 *   `not-sent` evidence is present (`hasNotSentEvidence(error)`).
 * - Settles every other exception (network drop, timeout, `OutcomeUnknownError`, HTTP 5xx,
 *   expired session, untyped `Error`, or non-Error throw) to `uncertain` (`status: 'unknown'`).
 */
export function classifyThrown(error: unknown): ClassifiedThrownError {
  const message = redactInlineSecrets(error instanceof Error ? error.message : String(error))
  if (hasNotSentEvidence(error)) {
    return {
      outcome: 'rejected',
      dispatch: 'not-sent',
      status: 'failure',
      message,
    }
  }
  return {
    outcome: 'uncertain',
    dispatch: 'sent',
    status: 'unknown',
    message,
  }
}

/** Predicate for `@tamesystems/durable-effects` `runDurableEffect({ isRejectedError })`. */
export function isThrownNotSentRejection(error: unknown): boolean {
  return classifyThrown(error).outcome === 'rejected'
}

/** Extracts safe notice metadata (redacted technical cause and AIS reconnect hints) from thrown JDE errors. */
export function extractThrownNoticeMeta(caught: unknown): {
  readonly technicalDetail?: string | undefined
  readonly actionHint?: 'connect-ais' | undefined
} {
  if (!isJdeError(caught)) {
    return {}
  }
  return {
    ...(typeof caught.cause === 'string' && caught.cause.trim() !== ''
      ? { technicalDetail: caught.cause }
      : {}),
    ...(caught.domainCode === 'ais_data_service_unavailable'
      ? { actionHint: 'connect-ais' as const }
      : {}),
  }
}
