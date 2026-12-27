import { runDurableEffect } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  bulkLedgerScopeKey,
  bulkLedgerTokenOf,
  buildSessionExecutionEnvelope,
  buildTransactionExecutionEnvelope,
  createPreparedDispatchUnit,
  dispatchPreparedMutation,
  mutationCheckpointTokenOf,
  offlineEntryScopeKey,
  readMutationCheckpointAsync,
  StackSession,
  transactionStepScopeKey,
  transactionSubUnitScopeKey,
  type StackRuntimeEnv,
  type StackSpec,
} from './core.ts'
import { buildPersistedRunPlan } from './run-plan.ts'
import { createRunPlanAsync, recoverProjectedRunsAsync } from './run-store.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

function makeEnv(targetIdentity = 'ais-prod-a'): {
  readonly env: StackRuntimeEnv
  readonly store: ReturnType<typeof createMemoryJournalStore>
} {
  const store = createMemoryJournalStore()
  const base = createMemoryStackRuntimeEnv('r6-4d2-test', { effectMode: 'live' })
  return {
    store,
    env: {
      ...base,
      journalStore: store,
      mutationDurability: 'strict',
      targetIdentity,
      now: () => 1_780_000_000_000,
    },
  }
}

function makeReconcileSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r6-4d2-spec', title: 'R6.4d-2 Spec' },
    orchestrations: {
      postOrder: {
        name: 'ORCH_POST_ORDER',
        label: 'Post Order',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: true,
        reconcileBinding: {
          bindingKey: 'checkOrder',
          inputs: { OrderNumber: { $state: 'orderNo' } },
          targetStateKey: 'reconcileRows',
          match: {
            keys: ['orderNo'],
            expect: [{ field: 'status', stagedField: 'status', mode: 'eq' }],
          },
        },
      },
      checkOrder: {
        name: 'ORCH_CHECK_ORDER',
        label: 'Check Order',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'rows',
      },
      createParent: {
        name: 'ORCH_CREATE_PARENT',
        label: 'Create Parent',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
      createChild: {
        name: 'ORCH_CREATE_CHILD',
        label: 'Create Child',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    transactions: {
      twoStep: {
        label: 'Two Step Saga',
        steps: [
          {
            id: 's1',
            label: 'Post Header',
            kind: 'orchestration',
            binding: 'postOrder',
            inputs: { OrderNumber: 'SO-1' },
          },
          {
            id: 's2',
            label: 'Create Followup',
            kind: 'orchestration',
            binding: 'createChild',
            inputs: { Header: { $step: 's1.orderId' } },
          },
        ],
      },
      parentChild: {
        label: 'Parent-Child ForEach',
        steps: [
          {
            id: 'createParents',
            label: 'Create Containers',
            kind: 'forEach',
            rowsPath: 'parents',
            itemKeyFields: ['tempId'],
            binding: 'createParent',
            inputs: { TempId: { $item: 'tempId' } },
            tempIdField: 'tempId',
            serverIdPath: 'data.containerId',
          },
          {
            id: 'createChildren',
            label: 'Attach Lines',
            kind: 'forEach',
            rowsPath: 'children',
            itemKeyFields: ['lineId'],
            parentStepId: 'createParents',
            parentKeyField: 'parentTempId',
            binding: 'createChild',
            inputs: {
              LineId: { $item: 'lineId' },
              ContainerId: { $item: '__parentServerId' },
            },
          },
        ],
      },
    },
    initialState: {
      orderNo: 'SO-100',
      status: 'RELEASED',
      parents: [{ tempId: 'TMP-1' }, { tempId: 'TMP-2' }],
      children: [
        { lineId: 'L-1', parentTempId: 'TMP-1' },
        { lineId: 'L-2', parentTempId: 'TMP-2' },
      ],
    },
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

function readPayloadInputsMap(payload: unknown): Record<string, unknown> {
  if (typeof payload !== 'object' || payload === null) {
    return {}
  }
  const raw = (payload as { readonly inputs?: unknown }).inputs
  if (!Array.isArray(raw)) {
    return {}
  }
  return Object.fromEntries(
    raw.map((entry: { readonly name: string; readonly value: unknown }) => [
      entry.name,
      entry.value,
    ]),
  )
}

function makeForEachRepairClient(
  parentCalls: string[],
  childCalls: Readonly<Record<string, unknown>>[],
): EnterpriseOne {
  return {
    user: { userId: 'OP_FE', environment: 'JDV920' },
    client: {
      invoke: async (name, payload) => {
        const inputs = readPayloadInputsMap(payload)
        if (name === 'ORCH_CREATE_PARENT') {
          parentCalls.push(String(inputs['TempId']))
          // First parent confirms in JDE, but response omits `data.containerId`!
          if (inputs['TempId'] === 'TMP-1') {
            return { jde__status: 'SUCCESS', data: {} }
          }
          return { jde__status: 'SUCCESS', data: { containerId: 'SRV-2002' } }
        }
        childCalls.push(inputs)
        return { jde__status: 'SUCCESS', data: { ok: true } }
      },
    },
  }
}

describe('R6.4d-2: target envelope verification, ticket-bound operator commands, and missing-output repair', () => {
  it('blocks single-mutation checkPendingReconcile BEFORE issuing evidence query and blocks durable commit on targetIdentity/user mismatch', async () => {
    const { env, store } = makeEnv('ignition:profile-A|station-1')
    const spec = makeReconcileSpec()
    const invokeA = vi.fn(async () => {
      throw new OutcomeUnknownError('Gateway timeout')
    })
    const e1A: EnterpriseOne = {
      user: { userId: 'OP_A', environment: 'JPD920' },
      client: { invoke: invokeA },
    }
    const sessionA = new StackSession(() => {}, env)
    sessionA.sync(spec, e1A)
    await sessionA.runActions([
      { type: 'callOrchestration', binding: 'postOrder', inputs: { orderNo: 'SO-100' } },
    ])
    const pending = sessionA.snapshot.pendingReconcile!
    const token = mutationCheckpointTokenOf(pending)!
    expect(token).toBeDefined()
    expect(pending.executionEnvelope?.targetIdentity).toBe('ignition:profile-A|station-1')

    // Switch targetIdentity to profile-B on the same shared journal store.
    const envB: StackRuntimeEnv = { ...env, targetIdentity: 'ignition:profile-B|station-1' }
    const invokeB = vi.fn(async () => ({
      jde__status: 'SUCCESS',
      rows: [{ orderNo: 'SO-100', status: 'RELEASED' }],
    }))
    const sessionB = new StackSession(() => {}, envB)
    sessionB.sync(spec, {
      user: { userId: 'OP_A', environment: 'JPD920' },
      client: { invoke: invokeB },
    })
    sessionB.startCurrentCard()
    await vi.waitFor(() => {
      expect(sessionB.snapshot.pendingReconcile).toBeDefined()
    })

    // 1. Evidence query (checkPendingReconcile) MUST fail closed BEFORE calling transport!
    expect(
      await sessionB.checkPendingReconcile({
        expectedToken: token,
        expectedEnvelope: sessionB.snapshot.executionEnvelope,
      }),
    ).toBe(false)
    expect(invokeB).not.toHaveBeenCalled()
    expect(sessionB.snapshot.reconcileCheck.error).toContain('target')

    // 2. Durable commit (acknowledgeReconcile) MUST also fail closed on target mismatch!
    expect(
      await sessionB.acknowledgeReconcile({
        verdict: 'absent',
        expectedToken: token,
        expectedEnvelope: sessionB.snapshot.executionEnvelope,
      }),
    ).toBe(false)
    expect(await store.read(token.scopeKey)).not.toBeNull()

    // 3. Implicit missing verdict or missing token on matching session MUST fail closed!
    expect(
      await sessionA.acknowledgeReconcile({
        verdict: undefined as unknown as 'absent',
        expectedToken: token,
      }),
    ).toBe(false)
    expect(
      await sessionA.acknowledgeReconcile({
        verdict: 'absent',
        expectedToken: undefined as unknown as typeof token,
      }),
    ).toBe(false)
    expect(sessionA.snapshot.pendingReconcile).toBeDefined()

    // 4. Dismissing ephemeral notice NEVER clears the pending reconcile checkpoint or exits reconciling!
    sessionA.dismissNotice()
    expect(sessionA.snapshot.notice).toBeUndefined()
    expect(sessionA.snapshot.pendingReconcile).toBeDefined()
    expect(sessionA.snapshot.sessionPhase).toBe('reconciling')

    // 5. Matching targetIdentity + displayed token + explicit verdict succeeds cleanly.
    expect(
      await sessionA.acknowledgeReconcile({
        verdict: 'confirmed',
        expectedToken: token,
        expectedEnvelope: sessionA.snapshot.executionEnvelope,
      }),
    ).toBe(true)
    expect(sessionA.snapshot.pendingReconcile).toBeUndefined()
    expect(sessionA.snapshot.sessionPhase).toBe('idle')
    expect(await readMutationCheckpointAsync(spec.meta.id, env)).toBeUndefined()
  })

  it('verifies target execution envelope on bulk, transaction (including confirmed-succeeded & discard), and offline reconciliation', async () => {
    const { env, store } = makeEnv('target-alpha')
    const spec = makeReconcileSpec()
    const envBeta: StackRuntimeEnv = { ...env, targetIdentity: 'target-beta' }

    // --- BULK ---
    const e1Alpha: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: async () => {
          throw new OutcomeUnknownError('timeout')
        },
      },
    }
    const alphaEnvEnvelope = buildSessionExecutionEnvelope({
      spec,
      enterpriseOne: e1Alpha,
      targetIdentity: 'target-alpha',
    })
    await store.claim({
      scopeKey: bulkLedgerScopeKey(spec.meta.id),
      attemptId: 'bulk-att-1',
      nextRevision: 'bulk-rev-1',
      payload: {
        schemaVersion: 2,
        ownerId: 'r6-4d2-test',
        executionEnvelope: alphaEnvEnvelope,
        specId: spec.meta.id,
        label: 'Bulk Post',
        rowKey: 'SO-100',
        resolvedInputs: { OrderNumber: 'SO-100' },
        total: 1,
        completed: 1,
        succeeded: 0,
        failed: 0,
      },
      stepIndex: 0,
      steps: [],
      nowMs: env.now(),
    })

    // Distinct destination (target-beta) is isolated from target-alpha's unresolved bulk ledger.
    const sessionBeta = new StackSession(() => {}, envBeta)
    sessionBeta.sync(spec, e1Alpha)
    sessionBeta.startCurrentCard()
    await vi.waitFor(() => {
      expect(sessionBeta.snapshot.busy).toBe(false)
    })
    expect(sessionBeta.snapshot.recoveredBulk).toBeUndefined()

    // Same destination with a different user sees the ledger, and envelope mismatch blocks attestation.
    const sessionOtherUser = new StackSession(() => {}, env)
    sessionOtherUser.sync(spec, {
      ...e1Alpha,
      user: { ...e1Alpha.user, userId: 'OTHER_OP' },
    })
    sessionOtherUser.startCurrentCard()
    await vi.waitFor(() => {
      expect(sessionOtherUser.snapshot.recoveredBulk).toBeDefined()
    })
    const bulkToken = bulkLedgerTokenOf(sessionOtherUser.snapshot.recoveredBulk!)!
    expect(
      await sessionOtherUser.acknowledgeRecoveredBulk({
        verdict: 'confirmed',
        expectedToken: bulkToken,
        expectedEnvelope: sessionOtherUser.snapshot.executionEnvelope,
      }),
    ).toBe(false)
    expect(sessionOtherUser.snapshot.recoveredBulk).toBeDefined()
    sessionOtherUser.dispose()
    sessionBeta.dispose()

    // Matching session unlocks bulk ledger cleanly.
    const sessionAlpha = new StackSession(() => {}, env)
    sessionAlpha.sync(spec, e1Alpha)
    sessionAlpha.startCurrentCard()
    await vi.waitFor(() => {
      expect(sessionAlpha.snapshot.recoveredBulk).toBeDefined()
    })
    expect(
      await sessionAlpha.acknowledgeRecoveredBulk({
        verdict: 'confirmed',
        expectedToken: bulkToken,
        expectedEnvelope: sessionAlpha.snapshot.executionEnvelope,
      }),
    ).toBe(true)
    expect(sessionAlpha.snapshot.recoveredBulk).toBeUndefined()

    // --- TRANSACTION (confirmed-succeeded AND discard previously skipped envelope verification!) ---
    const txPlan = buildPersistedRunPlan({
      runId: 'tx-env-1',
      spec,
      executionEnvelope: buildTransactionExecutionEnvelope({
        envelope: alphaEnvEnvelope,
        spec,
        transactionId: 'twoStep',
        transaction: spec.transactions!['twoStep']!,
      }),
      transactionId: 'twoStep',
      transaction: spec.transactions!['twoStep']!,
      evalContext: { state: spec.initialState, user: e1Alpha.user },
      blobRefs: [],
      initialStatus: 'running',
      now: env.now(),
    })
    await createRunPlanAsync(txPlan, env)
    await runDurableEffect({
      store,
      scopeKey: transactionStepScopeKey(spec.meta.id, 'tx-env-1', 's1'),
      payload: { runId: 'tx-env-1', stepId: 's1' },
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'uncertain', message: 'Timeout on s1' }),
    })

    const sessionBetaTx = new StackSession(() => {}, envBeta)
    const txInvokeBeta = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    sessionBetaTx.sync(spec, {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: { invoke: txInvokeBeta },
    })
    sessionBetaTx.startCurrentCard()
    await vi.waitFor(() => {
      expect(sessionBetaTx.snapshot.journalRuns).toHaveLength(1)
    })
    expect(
      await sessionBetaTx.resolveUnconfirmedJournalStep('tx-env-1', 'confirmed-succeeded', {
        orderId: '99',
      }),
    ).toBeUndefined()
    expect(txInvokeBeta).not.toHaveBeenCalled()
    expect(await sessionBetaTx.discardJournalRun('tx-env-1')).toBe(false)
    expect(sessionBetaTx.snapshot.journalRuns).toHaveLength(1)

    // --- OFFLINE ENTRY (retry & discard) ---
    expect(await sessionAlpha.enqueueOfflineMutation('postOrder', { OrderNumber: 'SO-200' })).toBe(
      true,
    )
    const queuedEntry = sessionAlpha.snapshot.offlineQueue[0]!
    expect(queuedEntry).toBeDefined()

    const sessionBetaOff = new StackSession(() => {}, envBeta)
    sessionBetaOff.sync(spec, e1Alpha)
    sessionBetaOff.startCurrentCard()
    await vi.waitFor(() => {
      expect(sessionBetaOff.snapshot.offlineQueue).toHaveLength(1)
    })
    expect(await sessionBetaOff.retryOfflineEntry(queuedEntry.id)).toBe(false)
    expect(await sessionBetaOff.discardOfflineEntry(queuedEntry.id)).toBe(false)
    expect(await store.read(offlineEntryScopeKey(spec.meta.id, queuedEntry.id))).toBeNull()

    // Matching session discards cleanly via executeOperatorCommand.
    expect(
      await sessionAlpha.executeOperatorCommand({
        kind: 'discard-offline-entry',
        entryId: queuedEntry.id,
        expectedEnvelope: sessionAlpha.snapshot.executionEnvelope,
      }),
    ).toBe(true)
    expect(sessionAlpha.snapshot.offlineQueue).toHaveLength(0)
  })

  it('retains confirmed forEach receipt on missing serverId live and on reload, blocks resend, and repairs without double-dispatch', async () => {
    const { env, store } = makeEnv('target-foreach')
    const spec = makeReconcileSpec()
    const parentCalls: string[] = []
    const childCalls: Readonly<Record<string, unknown>>[] = []
    const e1 = makeForEachRepairClient(parentCalls, childCalls)

    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)

    // 1. Live execution MUST pause in explicit no-resend output-repair state and RETAIN the 'confirmed' receipt!
    const paused = await session.runTransaction('parentChild')
    expect(paused?.status).toBe('paused_unconfirmed')
    expect(parentCalls).toEqual(['TMP-1'])
    expect(childCalls).toEqual([])

    const step0 = paused!.steps[0]!
    const unit0 = step0.subUnits![0]!
    expect(step0.outputRepairKind).toBe('missing-server-id')
    expect(unit0.outputRepairKind).toBe('missing-server-id')

    const retainedKey = transactionSubUnitScopeKey(
      { stackId: spec.meta.id },
      paused!.runId,
      'createParents',
      unit0.unitKey,
    )
    const retainedReceipt = await store.read(retainedKey)
    expect(retainedReceipt?.status).toBe('confirmed')
    expect(retainedReceipt?.attemptId).toBe(unit0.attemptId)
    expect(retainedReceipt?.revision).toBe(unit0.revision)

    // 2. Reload recovery produces the exact same no-resend output-repair state and keeps receipt retained!
    const recoveredRuns = await recoverProjectedRunsAsync({ stackId: spec.meta.id }, env)
    expect(recoveredRuns[0]?.status).toBe('paused_unconfirmed')
    expect(recoveredRuns[0]?.steps[0]?.outputRepairKind).toBe('missing-server-id')
    expect((await store.read(retainedKey))?.status).toBe('confirmed')

    // 3. explicit-retry, empty confirmedOutput, and wrong displayedToken MUST all be refused (zero resends!).
    const realToken = {
      scopeKey: unit0.scopeKey!,
      attemptId: unit0.attemptId!,
      revision: unit0.revision!,
    }
    expect(
      await session.resolveUnconfirmedJournalStep(paused!.runId, 'explicit-retry'),
    ).toBeUndefined()
    expect(
      await session.resolveUnconfirmedJournalStep(paused!.runId, 'confirmed-succeeded', undefined),
    ).toBeUndefined()
    expect(
      await session.resolveUnconfirmedJournalStep(
        paused!.runId,
        'confirmed-succeeded',
        { serverId: 'SRV-1001' },
        { expectedToken: { ...realToken, revision: 'wrong-rev' } },
      ),
    ).toBeUndefined()
    expect(parentCalls).toEqual(['TMP-1'])
    expect((await store.read(retainedKey))?.status).toBe('confirmed')

    // 4. Supplying exact receipt token + repaired serverId completes remaining unit & dependent children WITHOUT resending TMP-1!
    const finished = await session.resolveUnconfirmedJournalStep(
      paused!.runId,
      'confirmed-succeeded',
      { serverId: 'SRV-1001' },
      {
        expectedToken: realToken,
        expectedEnvelope: session.snapshot.executionEnvelope,
      },
    )
    expect(finished?.status).toBe('completed')
    expect(parentCalls).toEqual(['TMP-1', 'TMP-2'])
    expect(childCalls).toEqual([
      { LineId: 'L-1', ContainerId: 'SRV-1001' },
      { LineId: 'L-2', ContainerId: 'SRV-2002' },
    ])
    expect(await store.read(retainedKey)).toBeNull()
  })

  it('routes publish through ticket-bound executeOperatorCommand, rejects mismatched expectedEnvelope, and suppresses stale commits', async () => {
    const { env } = makeEnv('studio-target-1')
    const baseSpec = makeReconcileSpec()
    const spec: StackSpec = {
      ...baseSpec,
      orchestrations: Object.fromEntries(
        Object.entries(baseSpec.orchestrations).map(([key, binding]) => [
          key,
          binding.mode === 'mutation'
            ? { ...binding, confirmationEvidence: { requiredKeys: ['orderId'] } }
            : binding,
        ]),
      ),
    }
    let resolvePublish: ((value: unknown) => void) | undefined
    let publishedSpecJson = ''
    let publishedRow: { id: string; version: string } | undefined
    const stackListReply = () => ({
      ServiceRequest1: {
        fs_DATABROWSE_F55STACKS: {
          data: {
            gridData: {
              rowset: publishedRow
                ? [
                    {
                      F55STACKS_KY: publishedRow.id,
                      F55STACKS_OBNM: `${publishedRow.id}_v${publishedRow.version}`,
                      F55STACKS_VER: publishedRow.version,
                      F55STACKS_STAT: 'PUBLISHED',
                    },
                  ]
                : [],
            },
          },
        },
      },
    })
    const invoke = vi.fn(async (orchestration: string, payload: unknown) => {
      const inputs = (payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
      const byName = Object.fromEntries(inputs.map((entry) => [entry.name, entry.value]))
      if (orchestration === 'E1STACKS_ORCH_GETSPEC') {
        return { text: publishedSpecJson }
      }
      if (orchestration === 'E1STACKS_ORCH_STACKLIST') {
        return stackListReply()
      }
      if (orchestration === 'E1STACKS_ORCH_PUBLISH') {
        publishedSpecJson = byName.SPEC_JSON ?? ''
        publishedRow = { id: byName.STACK_ID ?? '', version: byName.VERSION ?? '' }
        return await new Promise((resolve) => {
          resolvePublish = resolve
        })
      }
      return {}
    })
    const e1: EnterpriseOne = {
      user: { userId: 'ADMIN1', environment: 'JDV920' },
      client: { invoke },
    }
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)

    // 1. Mismatched expectedEnvelope refuses publish with ZERO transport calls.
    const wrongEnvelope = buildSessionExecutionEnvelope({
      spec,
      enterpriseOne: {
        user: { userId: 'OTHER_ADMIN', environment: 'JPD920' },
        client: { invoke: async () => ({}) },
      },
      targetIdentity: 'studio-target-2',
    })
    const mismatch = await session.publishSpec({
      category: 'Operations',
      role: '*ALL',
      version: '1.0.0',
      env,
      reviewedLiveText: null,
      expectedEnvelope: wrongEnvelope,
    })
    expect(mismatch?.status).toBe('failure')
    expect(mismatch?.message).toContain('context mismatch')
    expect(invoke).not.toHaveBeenCalled()

    // 2. Stale view updates are suppressed via ticket.commit if branch changes while publish is in flight.
    session.dismissNotice()
    expect(session.snapshot.notice).toBeUndefined()
    const inflight = session.publishSpec({
      category: 'Operations',
      role: '*ALL',
      version: '1.0.0',
      env,
      reviewedLiveText: null,
      expectedEnvelope: session.snapshot.executionEnvelope,
    })
    await vi.waitFor(() => {
      expect(resolvePublish).toBeDefined()
    })
    session.setBranchPlant('M99')
    resolvePublish!({ jde__status: 'SUCCESS', message: 'Published' })
    const publishRes = await inflight
    expect(publishRes?.status).toBe('success')
    expect(session.snapshot.notice).toBeUndefined()

    // 3. Direct prepared mutation checkpoint without envelope fails closed on verifySessionExecutionEnvelope.
    const unitNoEnv = createPreparedDispatchUnit({
      specId: spec.meta.id,
      branchPlant: 'M99',
      bindingKey: 'postOrder',
      orchestration: 'ORCH_POST_ORDER',
      label: 'Post Order',
      inputsSummary: 'orderNo=SO-9',
      resolvedInputs: { orderNo: 'SO-9' },
      mappedPayload: {},
      now: env.now(),
    })
    const res = await dispatchPreparedMutation({
      unit: unitNoEnv,
      env,
      send: async () => ({ status: 'UNKNOWN' }),
      classify: () => ({ status: 'unknown', message: 'Unconfirmed' }),
    })
    expect(res.outcome).toBe('uncertain')
    session.startCurrentCard()
    await vi.waitFor(() => {
      expect(session.snapshot.pendingReconcile).toBeDefined()
    })
    const noEnvToken = mutationCheckpointTokenOf(session.snapshot.pendingReconcile!)!
    expect(
      await session.acknowledgeReconcile({
        verdict: 'absent',
        expectedToken: noEnvToken,
      }),
    ).toBe(false)
    expect(session.snapshot.reconcileCheck.error).toContain('missing persisted execution envelope')
  })
})
