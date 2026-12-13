import { assertNever } from './assert.ts'
import { isMutationAck } from './grid.ts'
import {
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
 * Three-way settlement outcome for a dispatched JD Edwards mutation.
 *
 * @public
 */
export type JdeMutationOutcomeStatus = 'confirmed' | 'rejected' | 'uncertain'

/**
 * Classified mutation outcome requiring positive evidence for both `confirmed` and `rejected`.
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
  policy: JdeReplyPolicy = {},
): JdeMutationOutcome {
  const reply = classifyReply(value, policy)
  const shared = {
    replyStatus: reply.status,
    ...(reply.message !== undefined ? { message: reply.message } : {}),
    ...(reply.domainCode !== undefined ? { domainCode: reply.domainCode } : {}),
    rawSummary: reply.rawSummary,
  }
  switch (reply.status) {
    case 'ok':
      return {
        outcome: isMutationAck(value) ? 'confirmed' : 'uncertain',
        ...shared,
      }
    case 'error':
      return { outcome: 'rejected', ...shared }
    case 'warning':
    case 'expired':
    case 'invalid':
      return { outcome: 'uncertain', ...shared }
    default:
      return assertNever(reply.status)
  }
}
