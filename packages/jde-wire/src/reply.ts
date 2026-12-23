import type { JdeOperation } from './operation.ts'
import { assertNever } from './assert.ts'
import { hasCompleteRejectionStructure, hasMutationAckStructure } from './grid.ts'
import {
  inspectReply,
  classifyReply,
  extractAisErrorMessage,
  hasContinueOnErrorWarning,
  isInvalidAisTokenReply,
  isJdeSuccess,
  REPLY_DEPTH_MAX,
  REPLY_NODES_MAX,
  RESPONSE_BYTES_MAX,
} from './reply-scan.ts'
import type { JdeReplyClassification, JdeReplyPolicy, JdeReplyStatus } from './reply-scan.ts'

export {
  classifyReply,
  extractAisErrorMessage,
  hasContinueOnErrorWarning,
  isInvalidAisTokenReply,
  isJdeSuccess,
  REPLY_DEPTH_MAX,
  REPLY_NODES_MAX,
  RESPONSE_BYTES_MAX,
}
export type { JdeReplyClassification, JdeReplyPolicy, JdeReplyStatus }

/**
 * Side-effect classification of a JD Edwards operation.
 *
 * @public
 */
export type JdeOperationEffect = 'read' | 'mutation'

/**
 * Three-way settlement outcome for a dispatched JD Edwards reply.
 *
 * @public
 */
export type JdeMutationOutcomeStatus = 'confirmed' | 'rejected' | 'uncertain'

/**
 * Classified read or mutation outcome requiring positive evidence for `confirmed` and explicit
 * failure evidence for `rejected`.
 *
 * @public
 */
export interface JdeMutationOutcome {
  readonly outcome: JdeMutationOutcomeStatus
  readonly replyStatus: JdeReplyStatus
  readonly message?: string | undefined
  readonly domainCode?: string | undefined
  readonly rawSummary: string
}

function hasReadPayload(record: Readonly<Record<string, unknown>>): boolean {
  const keys = Object.keys(record)
  return keys.length > 0 && (keys.length !== 1 || keys[0] !== 'message')
}

/**
 * Classifies a JD Edwards reply under explicit `'read'` or `'mutation'` intent.
 * - `'mutation'` requires positive confirmation evidence (`isMutationAck`) for `'confirmed'` and
 *   settles expired sessions to `'uncertain'`.
 * - `'read'` requires a non-empty, non-bare-`{ message }` object for `'confirmed'` and settles
 *   expired sessions to `'rejected'`.
 *
 * @public
 */
export function classifyOutcome(
  value: unknown,
  effect: JdeOperationEffect,
  policy: JdeReplyPolicy & Pick<JdeOperation, 'confirmationEvidence'> = {},
  partialCommit?: boolean,
): JdeMutationOutcome {
  const { reply, ambiguousError } = inspectReply(value, policy)
  const shared = {
    replyStatus: reply.status,
    ...(reply.message !== undefined ? { message: reply.message } : {}),
    ...(reply.domainCode !== undefined ? { domainCode: reply.domainCode } : {}),
    rawSummary: reply.rawSummary,
  }
  switch (reply.status) {
    case 'ok': {
      const confirmed =
        effect === 'mutation'
          ? hasMutationAckStructure(value, policy.confirmationEvidence)
          : hasReadPayload(value as Readonly<Record<string, unknown>>)
      return { outcome: confirmed ? 'confirmed' : 'uncertain', ...shared }
    }
    case 'error':
      return {
        outcome: settleReplyError(value, effect, ambiguousError, partialCommit),
        ...shared,
      }
    case 'expired':
      return { outcome: effect === 'mutation' ? 'uncertain' : 'rejected', ...shared }
    case 'warning':
    case 'invalid':
      return { outcome: 'uncertain', ...shared }
    default:
      return assertNever(reply.status)
  }
}

/**
 * Classifies a dispatched JD Edwards read reply into `confirmed`, `rejected`, or `uncertain`.
 * Rejects empty `{}` and bare `{ message }` envelopes to `uncertain`.
 *
 * @public
 */
export function classifyReadOutcome(
  value: unknown,
  policy: JdeReplyPolicy = {},
): JdeMutationOutcome {
  return classifyOutcome(value, 'read', policy)
}

/**
 * Classifies a dispatched JD Edwards mutation reply into `confirmed`, `rejected`, or `uncertain`.
 * Requires positive confirmation evidence (`isMutationAck`) for `confirmed` (never treats `{}` as
 * confirmed), explicit error evidence for `rejected`, and settles all ambiguous, warning, expired,
 * or structurally invalid replies to `uncertain`.
 *
 * @public
 */
export function classifyMutationOutcome(
  value: unknown,
  policy: JdeReplyPolicy & Pick<JdeOperation, 'confirmationEvidence'> = {},
  partialCommit?: boolean,
): JdeMutationOutcome {
  return classifyOutcome(value, 'mutation', policy, partialCommit)
}

export function settleReplyError(
  raw: unknown,
  effect: JdeOperationEffect,
  ambiguousError: boolean,
  partialCommit?: boolean,
): 'uncertain' | 'rejected' {
  return effect === 'mutation' &&
    (ambiguousError || partialCommit || !hasCompleteRejectionStructure(raw))
    ? 'uncertain'
    : 'rejected'
}
