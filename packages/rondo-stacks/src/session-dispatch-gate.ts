import { canonicalJson, canonicalizeJsonValue, deepFreezeValue } from '@tamesystems/durable-effects'
import { sessionEnvelopeIdentityKey, type SessionExecutionEnvelope } from './execution-envelope.ts'
import { createUniqueToken } from './mutation-checkpoint-journal.ts'
import type { EffectScope } from './scope-key.ts'

export type RecoveryStatus = 'idle' | 'hydrating' | 'ready' | 'error'
export type BulkRecoveryState = { state: RecoveryStatus; promise?: Promise<void>; error?: string }

type Ticket = { readonly scope: EffectScope | undefined; readonly isCurrentScope: () => boolean }

export interface PreparedActionEnvelope<TPayload = unknown> {
  readonly epochTicket: Ticket
  readonly scopeKey: string
  readonly envelope: SessionExecutionEnvelope
  readonly bindingKey: string
  readonly evaluatedPayload: TPayload
  readonly confirmToken: string | undefined
}

const keyOf = (s: EffectScope | undefined) =>
  s ? canonicalJson({ stackId: s.stackId.trim(), branchPlant: s.branchPlant?.trim() ?? '' }) : ''
export const createConfirmToken = (): string => createUniqueToken('cfm')
export const isConfirmTokenActive = (a: string | undefined, b: string) => a !== undefined && a === b
export function bulkNotice(r: BulkRecoveryState, label: string) {
  if (r.state !== 'error' && r.state !== 'hydrating') {
    return undefined
  }
  const e = r.state === 'error'
  const headline = e
    ? `Saved bulk recovery unreadable — ${label} blocked`
    : `Checking saved bulk recovery before running ${label}`
  const guidance = e
    ? (r.error ?? 'Bulk recovery storage unreadable.')
    : 'Wait for saved bulk recovery to finish loading before sending a write.'
  return { status: 'unknown' as const, headline, guidance }
}
export const capture = <T>(
  epochTicket: Ticket,
  envelope: SessionExecutionEnvelope,
  bindingKey: string,
  payload: T,
  confirmToken?: string,
): PreparedActionEnvelope<T> =>
  Object.freeze({
    epochTicket,
    scopeKey: keyOf(epochTicket.scope),
    envelope,
    bindingKey,
    evaluatedPayload: deepFreezeValue(canonicalizeJsonValue(payload) as T),
    confirmToken,
  })
export const isFresh = (p: PreparedActionEnvelope, s?: EffectScope, e?: SessionExecutionEnvelope) =>
  p.epochTicket.isCurrentScope() &&
  p.scopeKey === keyOf(s) &&
  e !== undefined &&
  sessionEnvelopeIdentityKey(e) === sessionEnvelopeIdentityKey(p.envelope)
