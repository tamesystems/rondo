import { AttemptConflictError } from '@tamesystems/durable-effects'

import {
  WriterMayBeLiveError,
  bulkLedgerTokenKey,
  mutationCheckpointTokenKey,
  resolveBulkLedgerAsync,
  resolveMutationCheckpointAsync,
  type BulkLedgerRecord,
  type MutationCheckpoint,
  type MutationReconcileVerdict,
} from './bulk-recovery.ts'
import { evaluateReconcileEvidence } from './compare.ts'
import {
  verifySessionExecutionEnvelope,
  type SessionExecutionEnvelope,
} from './execution-envelope.ts'
import { invokeQuery, type InvokeBindingReplied } from './invoke-binding.ts'
import {
  publishJdeStackSpec,
  rollbackJdeStackVersion,
  type PublishStackOptions,
  type PublishStackResult,
  type RollbackStackOptions,
  type StackCatalogConfig,
} from './jde-catalog.ts'
import type { EffectScope } from './scope-key.ts'
import type { SessionControllerHost, SessionWorkTicket } from './session-controller-host.ts'
import { resolveInputs, summarizeInputs, summarizeReconcilePayload } from './session-helpers.ts'
import {
  INITIAL_RECONCILE_CHECK,
  isValidReconcileVerdict,
  type AcknowledgeReconcileOptions,
  type AcknowledgeRecoveredBulkOptions,
  type CheckPendingReconcileOptions,
  type ReconcileCheckState,
} from './session-types.ts'
import type { OrchestrationBinding, QueryBinding } from './spec.ts'

export interface SessionReconcilePort {
  readonly host: SessionControllerHost
  readonly scopedQueryStateKeys: Set<string>
  readonly getPendingReconcile: () => MutationCheckpoint | undefined
  readonly clearPendingReconcile: () => void
  readonly getReconcileCheck: () => ReconcileCheckState
  readonly setReconcileCheck: (next: ReconcileCheckState) => void
  readonly getRecoveredBulk: () => BulkLedgerRecord | undefined
  readonly clearRecoveredBulk: () => void
  readonly recheckAsyncMutationCheckpoint: (scope: EffectScope) => void
}

function buildReconcileCheckOutcome(
  port: SessionReconcilePort,
  checkpoint: MutationCheckpoint,
  recSpec: NonNullable<OrchestrationBinding['reconcileBinding']>,
  reply: unknown,
  extracted: unknown,
): ReconcileCheckState {
  if (recSpec.match !== undefined) {
    const evidence = evaluateReconcileEvidence(checkpoint, reply, extracted, recSpec.match)
    return {
      phase: 'checked',
      verdict: evidence.verdict,
      diffs: evidence.diffs,
      summary: evidence.summary,
      checkedAt: port.host.env.now(),
    }
  }
  const summary = summarizeReconcilePayload(extracted, recSpec.summaryTemplate, (item) =>
    port.host.context(item),
  )
  return { phase: 'checked', summary, checkedAt: port.host.env.now() }
}

function matchesActiveReconcileToken(
  port: SessionReconcilePort,
  expectedTokenKey: string | undefined,
): boolean {
  if (expectedTokenKey === undefined) {
    return true
  }
  const pending = port.getPendingReconcile()
  return pending !== undefined && mutationCheckpointTokenKey(pending) === expectedTokenKey
}

function applyReconcileQueryReply(
  port: SessionReconcilePort,
  checkpoint: MutationCheckpoint,
  recSpec: NonNullable<OrchestrationBinding['reconcileBinding']>,
  queryBinding: OrchestrationBinding,
  resolvedInputs: Readonly<Record<string, unknown>>,
  invoked: InvokeBindingReplied,
  startedAt: number,
): boolean {
  const { outcome, reply, extracted } = invoked
  port.host.recordActivity({
    orchestration: queryBinding.name,
    label: `Check JDE (${queryBinding.label})`,
    mode: 'query',
    status: outcome.status,
    durationMs: Math.max(0, port.host.env.now() - startedAt),
    message: outcome.message,
    inputsSummary: summarizeInputs(resolvedInputs),
  })
  if (outcome.status !== 'success') {
    port.setReconcileCheck({ phase: 'unchecked', error: outcome.message })
    port.host.notify()
    return false
  }
  if (recSpec.targetStateKey) {
    port.scopedQueryStateKeys.add(recSpec.targetStateKey)
    port.host.setStateRecord({ ...port.host.getState(), [recSpec.targetStateKey]: extracted })
  }
  port.setReconcileCheck(buildReconcileCheckOutcome(port, checkpoint, recSpec, reply, extracted))
  port.host.notify()
  return true
}

async function executeReconcileQuery(
  port: SessionReconcilePort,
  ticket: SessionWorkTicket,
  checkpoint: MutationCheckpoint,
  recSpec: NonNullable<OrchestrationBinding['reconcileBinding']>,
  queryBinding: QueryBinding,
): Promise<boolean> {
  const expectedTokenKey = mutationCheckpointTokenKey(checkpoint)
  const startedAt = port.host.env.now()
  ticket.commit(() => {
    port.setReconcileCheck({ phase: 'checking' })
    port.host.notify()
  })
  const resolvedInputs =
    checkpoint.reconcileInputs ?? resolveInputs(recSpec.inputs ?? {}, port.host.context())
  const invoked = await invokeQuery(ticket.e1, queryBinding, resolvedInputs)
  return (
    ticket.commit(() => {
      if (!matchesActiveReconcileToken(port, expectedTokenKey)) {
        return false
      }
      if (invoked.kind === 'thrown') {
        port.setReconcileCheck({ phase: 'unchecked', error: invoked.thrown.message })
        port.host.notify()
        return false
      }
      return applyReconcileQueryReply(
        port,
        checkpoint,
        recSpec,
        queryBinding,
        resolvedInputs,
        invoked,
        startedAt,
      )
    }) === true
  )
}

function validateReconcileCheckPreconditions(
  port: SessionReconcilePort,
  ticket: SessionWorkTicket,
  options: CheckPendingReconcileOptions | undefined,
):
  | { readonly ok: true; readonly checkpoint: MutationCheckpoint }
  | {
      readonly ok: false
      readonly error?: string | undefined
      readonly contextMismatch?: boolean
    } {
  const checkpoint = port.getPendingReconcile()
  if (checkpoint === undefined) {
    return { ok: false }
  }
  if (options?.expectedToken !== undefined) {
    const expectedKey = `${options.expectedToken.scopeKey}\0${options.expectedToken.attemptId}\0${options.expectedToken.revision}`
    if (expectedKey !== mutationCheckpointTokenKey(checkpoint)) {
      return { ok: false }
    }
  }
  if (options?.expectedEnvelope !== undefined) {
    const expectedCheck = verifySessionExecutionEnvelope({
      persisted: options.expectedEnvelope,
      currentEnvelope: ticket.envelope,
      noun: 'reconciliation check',
    })
    if (!expectedCheck.ok) {
      return { ok: false, error: expectedCheck.message, contextMismatch: true }
    }
  }
  if (checkpoint.status === 'quarantined' || checkpoint.quarantined === true) {
    return {
      ok: false,
      error: checkpoint.orchestration.startsWith('tag:')
        ? 'Saved tag write progress could not be read and cannot be checked automatically. Verify the tag value in Ignition before clearing this notice.'
        : 'Saved progress could not be read and cannot be checked automatically. Verify in JD Edwards before clearing this notice.',
    }
  }
  const envelopeCheck = verifySessionExecutionEnvelope({
    persisted: checkpoint.executionEnvelope,
    currentEnvelope: ticket.envelope,
    noun: 'reconciliation check',
  })
  if (!envelopeCheck.ok) {
    return { ok: false, error: envelopeCheck.message, contextMismatch: true }
  }
  return { ok: true, checkpoint }
}

export async function runSessionReconcileCheckCommand(
  port: SessionReconcilePort,
  options?: CheckPendingReconcileOptions,
): Promise<boolean> {
  const result = await port.host.runWork<boolean>('reconcile', async (ticket) => {
    const checked = validateReconcileCheckPreconditions(port, ticket, options)
    if (!checked.ok) {
      if (checked.error !== undefined) {
        const error = checked.error
        ticket.commit(() => {
          port.setReconcileCheck({ phase: 'unchecked', error })
          if (checked.contextMismatch === true) {
            port.host.setNotice({
              status: 'failure',
              headline: 'Reconciliation check blocked — context mismatch',
              guidance: error,
            })
          }
          port.host.notify()
        })
      }
      return false
    }
    const { checkpoint } = checked
    const recSpec = ticket.spec.orchestrations[checkpoint.bindingKey]?.reconcileBinding
    const queryBinding = recSpec ? ticket.spec.orchestrations[recSpec.bindingKey] : undefined
    if (recSpec === undefined || queryBinding?.mode !== 'query') {
      const isTagWrite = checkpoint.orchestration.startsWith('tag:')
      ticket.commit(() => {
        port.setReconcileCheck({
          phase: 'checked',
          summary: isTagWrite
            ? 'No automatic PLC check is configured for this tag. Verify the tag value in Ignition or at the PLC before unlocking.'
            : 'No automatic JDE check is configured for this service. Verify in JD Edwards before unlocking.',
          checkedAt: port.host.env.now(),
        })
        port.host.notify()
      })
      return true
    }
    return executeReconcileQuery(port, ticket, checkpoint, recSpec, queryBinding)
  })
  return result === true
}

function validateReconcileAckEnvelopes(
  ticket: SessionWorkTicket,
  checkpoint: MutationCheckpoint,
  expectedEnvelope: SessionExecutionEnvelope | undefined,
): string | undefined {
  if (expectedEnvelope !== undefined) {
    const expectedCheck = verifySessionExecutionEnvelope({
      persisted: expectedEnvelope,
      currentEnvelope: ticket.envelope,
      noun: 'mutation reconciliation',
    })
    if (!expectedCheck.ok) {
      return expectedCheck.message
    }
  }
  const isQuarantined = checkpoint.status === 'quarantined' || checkpoint.quarantined === true
  if (isQuarantined) {
    return undefined
  }
  const persistedCheck = verifySessionExecutionEnvelope({
    persisted: checkpoint.executionEnvelope,
    currentEnvelope: ticket.envelope,
    noun: 'mutation reconciliation',
  })
  return persistedCheck.ok ? undefined : persistedCheck.message
}

function validateReconcileAckRequest(
  port: SessionReconcilePort,
  ticket: SessionWorkTicket,
  options: AcknowledgeReconcileOptions | undefined,
):
  | {
      readonly ok: true
      readonly checkpoint: MutationCheckpoint
      readonly tokenKey: string
      readonly verdict: MutationReconcileVerdict
    }
  | { readonly ok: false; readonly guidance?: string | undefined } {
  const checkpoint = port.getPendingReconcile()
  if (checkpoint === undefined) {
    return { ok: false }
  }
  const tokenKey = mutationCheckpointTokenKey(checkpoint)
  if (tokenKey === undefined) {
    return {
      ok: false,
      guidance: 'Unconfirmed checkpoint is missing a valid claim token; reload before continuing.',
    }
  }
  const expectedToken = options?.expectedToken
  if (expectedToken === undefined) {
    return {
      ok: false,
      guidance: 'Reconciliation requires the displayed (scopeKey, attemptId, revision) token.',
    }
  }
  if (
    `${expectedToken.scopeKey}\0${expectedToken.attemptId}\0${expectedToken.revision}` !== tokenKey
  ) {
    return { ok: false }
  }
  const verdict = options?.verdict
  if (!isValidReconcileVerdict(verdict)) {
    return {
      ok: false,
      guidance:
        'Select an explicit reconciliation verdict ("confirmed", "absent", or "discard-quarantined") before unlocking.',
    }
  }
  const envelopeError = validateReconcileAckEnvelopes(ticket, checkpoint, options?.expectedEnvelope)
  if (envelopeError !== undefined) {
    return { ok: false, guidance: envelopeError }
  }
  return { ok: true, checkpoint, tokenKey, verdict }
}

export async function runSessionAcknowledgeReconcileCommand(
  port: SessionReconcilePort,
  options: AcknowledgeReconcileOptions | undefined,
): Promise<boolean> {
  const result = await port.host.runWork<boolean>('reconcile', async (ticket) => {
    const validated = validateReconcileAckRequest(port, ticket, options)
    if (!validated.ok) {
      if (validated.guidance !== undefined) {
        const guidance = validated.guidance
        ticket.commit(() => {
          port.setReconcileCheck({ ...port.getReconcileCheck(), error: guidance })
          port.host.setNotice({
            status: 'unknown',
            headline: 'Could not unlock unconfirmed update',
            guidance,
          })
          port.host.notify()
        })
      }
      return false
    }
    try {
      const recovery = await resolveMutationCheckpointAsync({
        checkpoint: validated.checkpoint,
        verdict: validated.verdict,
        currentEnvelope: ticket.envelope,
        expectedEnvelope: options?.expectedEnvelope,
        evidence: options?.evidence,
        message: options?.message ?? port.getReconcileCheck().summary,
        env: port.host.env,
      })
      if (!recovery.resolved) {
        throw new WriterMayBeLiveError(recovery.retryAfterMs)
      }
    } catch (caught: unknown) {
      const guidance = caught instanceof Error ? caught.message : String(caught)
      ticket.commit(() => {
        port.setReconcileCheck({ ...port.getReconcileCheck(), error: guidance })
        port.host.setNotice({
          status: 'unknown',
          headline: 'Could not unlock unconfirmed update',
          guidance,
        })
        port.host.notify()
        if (caught instanceof AttemptConflictError && ticket.effectScope !== undefined) {
          port.recheckAsyncMutationCheckpoint(ticket.effectScope)
        }
      })
      return false
    }
    return (
      ticket.commit(() => {
        if (!matchesActiveReconcileToken(port, validated.tokenKey)) {
          return false
        }
        port.clearPendingReconcile()
        port.setReconcileCheck(INITIAL_RECONCILE_CHECK)
        return true
      }) === true
    )
  })
  return result === true
}

export async function runSessionAcknowledgeRecoveredBulkCommand(
  port: SessionReconcilePort,
  options: AcknowledgeRecoveredBulkOptions,
): Promise<boolean> {
  const expectedKey = `${options.expectedToken.scopeKey}\0${options.expectedToken.attemptId}\0${options.expectedToken.revision}`
  const result = await port.host.runWork<boolean>('reconcile', async (ticket) => {
    const recovered = port.getRecoveredBulk()
    if (recovered === undefined || bulkLedgerTokenKey(recovered) !== expectedKey) {
      return false
    }
    try {
      const recovery = await resolveBulkLedgerAsync({
        ledger: recovered,
        verdict: options.verdict,
        currentEnvelope: ticket.envelope,
        expectedEnvelope: options.expectedEnvelope,
        message: options.message,
        env: port.host.env,
      })
      if (!recovery.resolved) {
        throw new WriterMayBeLiveError(recovery.retryAfterMs)
      }
    } catch (caught: unknown) {
      const detail = caught instanceof Error ? caught.message : String(caught)
      ticket.commit(() => {
        port.host.setNotice({
          status: 'failure',
          headline: 'Could not resolve recovered batch notice',
          guidance: `${detail} The batch lock stays active until resolved.`,
        })
        port.host.notify()
      })
      return false
    }
    return (
      ticket.commit(() => {
        const current = port.getRecoveredBulk()
        if (current !== undefined && bulkLedgerTokenKey(current) === expectedKey) {
          port.clearRecoveredBulk()
        }
        return true
      }) === true
    )
  })
  return result === true
}

export async function runSessionPublishCatalogCommand(
  port: SessionReconcilePort,
  options: PublishStackOptions,
  config: StackCatalogConfig | undefined,
  expectedEnvelope: SessionExecutionEnvelope | undefined,
): Promise<PublishStackResult | undefined> {
  return port.host.runWork('work', async (ticket) => {
    const res = await publishJdeStackSpec(
      ticket.e1.client,
      ticket.spec,
      {
        ...options,
        env: options.env ?? port.host.env,
        admit: () => ticket.isCurrent() && (options.admit?.() ?? true),
        expectedEnvelope: expectedEnvelope ?? options.expectedEnvelope,
        currentEnvelope: ticket.envelope,
      },
      config,
    )
    ticket.commit(() => {
      port.host.setNotice({
        status: res.status,
        headline:
          res.status === 'success'
            ? `Published "${ticket.spec.meta.title}"`
            : 'EnterpriseOne publish needs attention',
        guidance: res.message,
      })
      port.host.notify()
    })
    return res
  })
}

export async function runSessionRollbackCatalogCommand(
  port: SessionReconcilePort,
  options: RollbackStackOptions,
  config: StackCatalogConfig | undefined,
  expectedEnvelope: SessionExecutionEnvelope | undefined,
): Promise<PublishStackResult | undefined> {
  return port.host.runWork('work', async (ticket) => {
    const res = await rollbackJdeStackVersion(
      ticket.e1.client,
      {
        ...options,
        role: options.role.trim() || ticket.e1.user.role?.trim() || '*ALL',
        env: options.env ?? port.host.env,
        admit: () => ticket.isCurrent() && (options.admit?.() ?? true),
        expectedEnvelope: expectedEnvelope ?? options.expectedEnvelope,
        currentEnvelope: ticket.envelope,
      },
      config,
    )
    ticket.commit(() => {
      port.host.setNotice({
        status: res.status,
        headline:
          res.status === 'success'
            ? `Rolled back "${options.stackId}"`
            : 'EnterpriseOne rollback needs attention',
        guidance: res.message,
      })
      port.host.notify()
    })
    return res
  })
}
