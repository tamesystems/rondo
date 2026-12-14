import {
  assertNever,
  classifyMutationOutcome,
  classifyReadOutcome,
  type JdeMutationOutcome,
  type JdeOperationEffect,
} from '@tamesystems/jde-wire'
import { RESPONSE_CHARS_MAX } from '@tamesystems/rondo-host'

// Thin Rondo Stacks adapter over `@tamesystems/jde-wire` (the sole classification authority).
// Adds bounded raw-body serialization diagnostics and operator-facing copy fallbacks.

export type JdeOutcomeStatus = 'success' | 'failure' | 'unknown'

export interface JdeOutcome {
  readonly status: JdeOutcomeStatus
  readonly message: string
  readonly rawBody: string
}

const RESPONSE_NODE_COUNT_MAX = 200_000
const UNCONFIRMED_MESSAGE =
  'JD Edwards didn’t confirm this request. Check EnterpriseOne before trying again.'
const MISSING_ACK_MESSAGE =
  'JD Edwards returned a reply without explicit confirmation evidence. Check EnterpriseOne before trying again.'
const FAILURE_MESSAGE = 'JD Edwards reported a failure for this request.'
const EXPIRED_MESSAGE = 'Your EnterpriseOne session expired. Sign in again to continue.'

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

function classifyWithEffect(response: unknown, effect: JdeOperationEffect): JdeOutcome {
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
  const normalizedBody = response === undefined ? 'no response body' : rawBody
  const wire =
    effect === 'mutation' ? classifyMutationOutcome(response) : classifyReadOutcome(response)
  return mapWireOutcome(wire, effect, normalizedBody)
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
export function classifyJdeMutationOutcome(response: unknown): JdeOutcome {
  return classifyWithEffect(response, 'mutation')
}
