import {
  AttemptConflictError,
  runDurableEffect,
  type ClaimedAttempt,
} from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
import {
  AisSessionExpiredError,
  createIgnitionGatewayClient,
  FORM_SERVICE,
  MEDIA_OBJECT_ADDTEXT_SERVICE,
  MEDIA_OBJECT_UPLOAD_SERVICE,
  OutcomeUnknownError,
  REPORT_EXECUTE_SERVICE,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  bulkLedgerTokenOf,
  compileBindingWriteIntent,
  compileFormServiceWriteIntent,
  compileLabelPrintIntent,
  compileMediaObjectTextIntent,
  compileMediaObjectUploadIntent,
  compileOrchestrationWriteIntent,
  compileUbeSubmitIntent,
  executeIntent,
  invokeMutation,
  readBulkLedgerAsync,
  resolveBulkLedgerAsync,
  StackSession,
  type BulkRecoveryVerdict,
  type MutationBinding,
  type StackRuntimeEnv,
  type StackSpec,
  type TableBulkActionSpec,
} from './core.ts'
import {
  buildSessionExecutionEnvelope,
  buildTransactionExecutionEnvelope,
  sessionEnvelopeIdentityKey,
} from './execution-envelope.ts'
import { buildPersistedRunPlan } from './run-plan.ts'
import { createRunPlanAsync } from './run-store.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

function makeStrictEnv(targetIdentity?: string): {
  readonly env: StackRuntimeEnv
  readonly store: ReturnType<typeof createMemoryJournalStore>
  readonly backing: Map<string, string>
} {
  const store = createMemoryJournalStore({ durability: 'strict' })
  const backing = new Map<string, string>()
  const base = createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })
  return {
    store,
    backing,
    env: {
      ...base,
      ...(targetIdentity !== undefined ? { targetIdentity } : {}),
      storage: () => ({
        getItem: (k) => backing.get(k) ?? null,
        setItem: (k, v) => {
          backing.set(k, v)
        },
        removeItem: (k) => {
          backing.delete(k)
        },
        keys: () => Array.from(backing.keys()),
      }),
      journalStore: store,
      mutationDurability: 'strict',
    },
  }
}

function makeBulkSpec(rowKeyFields?: readonly string[]): {
  readonly spec: StackSpec
  readonly bulk: TableBulkActionSpec
} {
  const bulk: TableBulkActionSpec = {
    label: 'Release Orders',
    binding: 'releaseOrder',
    inputs: { OrderNo: { $item: 'DOCO' }, OrderType: { $item: 'DCTO' } },
    ...(rowKeyFields !== undefined ? { rowKeyFields } : {}),
  }
  const spec: StackSpec = {
    version: 1,
    meta: { id: 'r64b-bulk-spec', title: 'R6.4b Bulk Spec' },
    orchestrations: {
      releaseOrder: {
        name: 'ORCH_RELEASE_ORDER',
        label: 'Release Order',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: true,
      },
    },
    transactions: {
      releaseTx: {
        label: 'Release Order Tx',
        offlineQueueable: true,
        steps: [
          {
            id: 's1',
            label: 'Release',
            kind: 'orchestration',
            binding: 'releaseOrder',
            inputs: { OrderNo: '1001', OrderType: 'OP' },
          },
        ],
      },
    },
    initialState: {},
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'table',
            id: 'orders',
            title: 'Orders',
            rowsPath: 'rows',
            columns: [
              { key: 'DOCO', label: 'Order' },
              { key: 'DCTO', label: 'Type' },
            ],
            bulkAction: bulk,
          },
        ],
      },
    ],
  }
  return { spec, bulk }
}

describe('R6.4b: Intent-Bound Write Permit, Bulk Row Freeze & Unified ticket.envelope Admission', () => {
  it('enforces frozen DurableWriteIntent + moUpload bytesDigest + single exhaustive executeIntent switch with zero-transport negative controls', async () => {
    const { store } = makeStrictEnv()
    const invokeSpy = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const serviceSpy = vi.fn(async (svc: string) => {
      if (svc === FORM_SERVICE) {
        return { fs_P4113_W4113A: { title: 'OK', errors: [], data: {} } }
      }
      if (svc === MEDIA_OBJECT_UPLOAD_SERVICE) {
        return { sequence: 11 }
      }
      if (svc === MEDIA_OBJECT_ADDTEXT_SERVICE) {
        return { addTextStatus: 'Success' }
      }
      if (svc === REPORT_EXECUTE_SERVICE) {
        return { jobNumber: '88001' }
      }
      return {}
    })
    const printSpy = vi.fn(async () => ({ acknowledged: false }))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: { invoke: invokeSpy, callAISService: serviceSpy },
    }

    // 1. Missing DurableWriteIntent on claim payload -> fails closed with 0 transport calls!
    await runDurableEffect({
      store,
      scopeKey: 'r64b:no-intent',
      payload: { orchestration: 'ORCH_NO_INTENT' },
      dispatch: async (attempt) => {
        await expect(executeIntent(attempt, { e1 })).rejects.toBeInstanceOf(JdeConfigurationError)
        return { outcome: 'rejected', dispatch: 'not-sent' }
      },
    })
    expect(invokeSpy).toHaveBeenCalledTimes(0)

    // 2. moUpload bytesDigest mismatch (1-byte flip OR truncation) -> fails closed with 0 calls!
    const bytes = new Uint8Array([1, 2, 3, 4])
    const uploadIntent = compileMediaObjectUploadIntent({
      moStructure: 'GT4311',
      moKey: ['1001'],
      fileName: 'bol.pdf',
      mimeType: 'application/pdf',
      bytes,
    })
    expect(Object.isFrozen(uploadIntent)).toBe(true)
    await runDurableEffect({
      store,
      scopeKey: 'r64b:mo-tampered',
      payload: { intent: uploadIntent },
      dispatch: async (attempt) => {
        const tampered = new Uint8Array([1, 2, 99, 4])
        await expect(
          executeIntent(attempt, {
            client: e1.client,
            mediaUploadBytes: tampered,
            expectedKind: 'moUpload',
          }),
        ).rejects.toThrow(/claimed digest/i)
        await expect(
          executeIntent(attempt, {
            client: e1.client,
            mediaUploadBytes: new Uint8Array([1, 2, 3]),
            expectedKind: 'moUpload',
          }),
        ).rejects.toThrow(/claimed digest/i)
        // Expected kind mismatch ALSO fails closed before consuming permit.
        await expect(
          executeIntent(attempt, { client: e1.client, expectedKind: 'ube' }),
        ).rejects.toBeInstanceOf(JdeConfigurationError)
        // Original unmodified bytes still succeed because rejected checks did NOT consume the permit!
        const ok = await executeIntent(attempt, {
          client: e1.client,
          mediaUploadBytes: bytes,
          expectedKind: 'moUpload',
        })
        expect(ok.kind).toBe('moUpload')
        return { outcome: 'confirmed', output: ok }
      },
    })
    expect(serviceSpy).toHaveBeenCalledTimes(1)

    // 3. invokeMutation rejects orchestration mismatch between claimed DurableWriteIntent and binding!
    const binding: MutationBinding = {
      name: 'ORCH_RELEASE',
      label: 'Release',
      mode: 'mutation',
      inputFormat: 'inputs',
    }
    const otherBinding: MutationBinding = {
      name: 'ORCH_OTHER',
      label: 'Other',
      mode: 'mutation',
      inputFormat: 'inputs',
    }
    await runDurableEffect({
      store,
      scopeKey: 'r64b:payload-drift',
      payload: { intent: compileBindingWriteIntent(otherBinding, { OrderNo: '1001' }) },
      dispatch: async (attempt) => {
        const drifted = await invokeMutation(e1, binding, attempt)
        expect(drifted.kind).toBe('thrown')
        if (drifted.kind === 'thrown') {
          expect(drifted.error).toBeInstanceOf(JdeConfigurationError)
          expect(drifted.thrown.dispatch).toBe('not-sent')
        }
        return { outcome: 'rejected', dispatch: 'not-sent' }
      },
    })
    expect(invokeSpy).toHaveBeenCalledTimes(0)

    // 4. Positive execution of all remaining 5 intent kinds through single executeIntent switch.
    const intents = [
      compileOrchestrationWriteIntent('ORCH_RELEASE', {
        inputs: [{ name: 'OrderNo', value: '1' }],
      }),
      compileFormServiceWriteIntent('FS_UPDATE', {
        formName: 'P4113_W4113A',
        formServiceAction: 'U',
      }),
      compileMediaObjectTextIntent({
        moStructure: 'GT4311',
        moKey: ['1001'],
        inputText: 'Checked',
      }),
      compileUbeSubmitIntent({ reportName: 'R43500', reportVersion: 'XJDE0001' }),
      compileLabelPrintIntent({ label: 'Pallet', zpl: '^XA^XZ', copies: 1 }),
    ] as const
    for (let i = 0; i < intents.length; i += 1) {
      const intent = intents[i]!
      expect(Object.isFrozen(intent)).toBe(true)
      await runDurableEffect({
        store,
        scopeKey: `r64b:pos-${i}`,
        payload: { intent },
        dispatch: async (attempt: ClaimedAttempt) => {
          const res = await executeIntent(attempt, {
            e1,
            printer: { printZpl: printSpy },
            expectedKind: intent.kind,
          })
          expect(res.kind).toBe(intent.kind)
          return { outcome: 'confirmed', output: res }
        },
      })
    }
    expect(invokeSpy).toHaveBeenCalledTimes(1)
    expect(serviceSpy).toHaveBeenCalledTimes(4)
    expect(printSpy).toHaveBeenCalledTimes(1)
  })

  it('freezes row DurableWriteIntent + strict identity-key.ts rowKey on bulk claims and enforces explicit revision-bound attestation via runWork', async () => {
    const { env } = makeStrictEnv('ignition:plant-a|station-1')
    const { spec, bulk } = makeBulkSpec(['DOCO', 'DCTO'])

    const invoke = vi.fn(async (_name: string, payload: unknown) => {
      const text = JSON.stringify(payload)
      if (text.includes('1002')) {
        throw new OutcomeUnknownError('Network dropped after send')
      }
      return { jde__status: 'SUCCESS' }
    })
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: { invoke },
    }
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)

    // 1. Blank/invalid business key blocks before claim/send (0 calls).
    session.runBulkAction(bulk, [{ DOCO: '', DCTO: 'OP' }])
    await vi.waitFor(() => expect(session.snapshot.notice?.status).toBe('failure'))
    expect(invoke).toHaveBeenCalledTimes(0)
    expect(session.snapshot.notice?.guidance).toMatch(/missing required business key/i)

    // 2. Valid rows: row 1 confirms, row 2 settles uncertain with frozen rowKey, inputs, intent & envelope.
    session.runBulkAction(bulk, [
      { DOCO: '001001', DCTO: 'OP' },
      { DOCO: '001002', DCTO: 'OP' },
    ])
    await vi.waitFor(() => expect(session.snapshot.recoveredBulk).toBeDefined())
    const recovered = session.snapshot.recoveredBulk!
    expect(session.snapshot.sessionPhase).toBe('reconciling')
    expect(recovered.rowIndex).toBe(1)
    expect(recovered.rowKey).toBe('001002|OP')
    expect(recovered.orchestration).toBe('ORCH_RELEASE_ORDER')
    expect(recovered.inputsSummary).toContain('001002')
    expect(recovered.resolvedInputs).toEqual({ OrderNo: '001002', OrderType: 'OP' })
    expect(recovered.intent?.kind).toBe('orchestration')
    expect(recovered.executionEnvelope?.targetIdentity).toBe('ignition:plant-a|station-1')

    // 3. resolveBulkLedgerAsync has NO default 'absent' fallback and rejects unknown verdicts!
    await expect(
      resolveBulkLedgerAsync({
        currentEnvelope: session.snapshot.executionEnvelope!,
        ledger: recovered,
        verdict: undefined as unknown as BulkRecoveryVerdict,
        env,
      }),
    ).rejects.toBeInstanceOf(AttemptConflictError)
    await expect(
      resolveBulkLedgerAsync({
        currentEnvelope: session.snapshot.executionEnvelope!,
        ledger: recovered,
        verdict: 'unknown-verdict' as unknown as BulkRecoveryVerdict,
        env,
      }),
    ).rejects.toThrow(/explicit operator verdict/i)

    // 4. Stale token fails closed without clearing lock.
    const realToken = bulkLedgerTokenOf(recovered)!
    expect(
      await session.acknowledgeRecoveredBulk({
        verdict: 'confirmed',
        expectedToken: { ...realToken, revision: 'stale-rev' },
      }),
    ).toBe(false)
    expect(session.snapshot.recoveredBulk).toBeDefined()
    expect(session.snapshot.sessionPhase).toBe('reconciling')

    // 5. Explicit revision-bound 'confirmed' attestation via runWork('reconcile') clears lock & returns to idle.
    expect(
      await session.acknowledgeRecoveredBulk({
        verdict: 'confirmed',
        expectedToken: realToken,
      }),
    ).toBe(true)
    expect(session.snapshot.recoveredBulk).toBeUndefined()
    expect(session.snapshot.sessionPhase).toBe('idle')
    expect(await readBulkLedgerAsync(spec.meta.id, env)).toBeUndefined()
  })

  it('binds host targetIdentity (Ignition connectionProfile) in ticket.envelope and closes the queued -> paused_failed -> Resume envelope bypass', async () => {
    const { env: envDev, store } = makeStrictEnv()
    const { spec } = makeBulkSpec()
    const invokeSpy = vi.fn(async () => ({ jde__status: 'SUCCESS' }))

    // Two Ignition Gateway clients with IDENTICAL display userId/environment/branchPlant
    // but DIFFERENT connectionProfile ('plant-dev' vs 'plant-prod').
    const e1Dev = createIgnitionGatewayClient({
      connectionProfile: 'plant-dev',
      stationKey: 'line-1',
      user: { userId: 'OP1', environment: 'JDV920' },
      fetch: vi.fn(async () => new Response(JSON.stringify({ jde__status: 'SUCCESS' }))),
    })
    const e1Prod = createIgnitionGatewayClient({
      connectionProfile: 'plant-prod',
      stationKey: 'line-1',
      user: { userId: 'OP1', environment: 'JDV920' },
      fetch: vi.fn(async () => new Response(JSON.stringify({ jde__status: 'SUCCESS' }))),
    })
    const e1DevSpy: EnterpriseOne = { ...e1Dev, client: { invoke: invokeSpy } }
    const e1ProdSpy: EnterpriseOne = { ...e1Prod, client: { invoke: invokeSpy } }

    // 1. StackSession.sync detects targetIdentity change even when user/env/branch match!
    const session = new StackSession(() => {}, envDev)
    expect(session.sync(spec, e1DevSpy)).toBe(true)
    expect(session.sync(spec, e1DevSpy)).toBe(false)
    expect(session.sync(spec, e1ProdSpy)).toBe(true)

    // 2. Offline command queued under 'plant-dev' is REFUSED on 'plant-prod' with 0 transport calls.
    session.sync(spec, e1DevSpy)
    expect(
      await session.enqueueOfflineMutation('releaseOrder', { OrderNo: '5001', OrderType: 'OP' }),
    ).toBe(true)
    expect(session.snapshot.offlineQueue[0]?.executionEnvelope?.targetIdentity).toContain(
      'plant-dev',
    )

    const prodSession = new StackSession(() => {}, envDev)
    prodSession.sync(spec, e1ProdSpy)
    const prodSync = await prodSession.syncOfflineQueue()
    expect(invokeSpy).toHaveBeenCalledTimes(0)
    expect(prodSync.conflicts).toBe(1)
    expect(prodSync.remaining[0]?.lastError).toMatch(/target/i)

    // 3. Queued transaction bound to 'plant-dev' is REFUSED on 'plant-prod' (sync AND resume, 0 calls).
    const devQueuedTx = await session.runTransaction('releaseTx', { forceOfflineQueue: true })
    expect(devQueuedTx?.executionEnvelope?.targetIdentity).toContain('plant-dev')
    prodSession.startCurrentCard()
    await vi.waitFor(() => expect(prodSession.snapshot.journalRuns).toHaveLength(1))
    const prodTxSync = await prodSession.syncQueuedTransactions()
    expect(invokeSpy).toHaveBeenCalledTimes(0)
    expect(prodTxSync[0]?.status).toBe('paused_failed')
    expect(prodSession.snapshot.notice?.guidance).toMatch(/target/i)
    expect(await prodSession.resumeJournalRun(devQueuedTx!.runId)).toBeUndefined()
    expect(invokeSpy).toHaveBeenCalledTimes(0)

    // 4. Close the queued -> paused_failed -> Resume envelope bypass!
    // Seed a queued v2 transaction run missing executionEnvelope.
    const { env: bypassEnv } = makeStrictEnv()
    const builtNoEnv = buildPersistedRunPlan({
      runId: 'tx-bypass-test',
      spec,
      executionEnvelope: buildTransactionExecutionEnvelope({
        spec,
        enterpriseOne: e1DevSpy,
        transactionId: 'releaseTx',
        transaction: spec.transactions!['releaseTx']!,
      }),
      transactionId: 'releaseTx',
      transaction: spec.transactions!['releaseTx']!,
      evalContext: { state: spec.initialState, user: e1DevSpy.user },
      blobRefs: [],
      initialStatus: 'queued',
      now: 1000,
    })
    await createRunPlanAsync({ ...builtNoEnv, executionEnvelope: undefined }, bypassEnv)

    const bypassSession = new StackSession(() => {}, bypassEnv)
    bypassSession.sync(spec, e1DevSpy)
    bypassSession.startCurrentCard()
    await vi.waitFor(() => expect(bypassSession.snapshot.journalRuns).toHaveLength(1))

    // Step A: Sync refuses missing envelope (not-sent, 0 calls) and transitions run -> paused_failed.
    const synced = await bypassSession.syncQueuedTransactions()
    expect(invokeSpy).toHaveBeenCalledTimes(0)
    expect(synced[0]?.status).toBe('paused_failed')

    // Step B: Clicking Resume on the now-paused_failed run MUST STILL REFUSE (not-sent, 0 calls)!
    const resumed = await bypassSession.resumeJournalRun('tx-bypass-test')
    expect(resumed).toBeUndefined()
    expect(invokeSpy).toHaveBeenCalledTimes(0)
    expect(bypassSession.snapshot.notice?.guidance).toMatch(/missing persisted execution envelope/i)

    // Confirm store is healthy and no stray sends occurred.
    expect(store).toBeDefined()
  })

  it('reserves sign-in pause copy for auth expiry and clears paused bulk summary on role change reauth', async () => {
    const { env } = makeStrictEnv()
    const { spec, bulk } = makeBulkSpec(['DOCO', 'DCTO'])

    // 1. Non-auth not-sent halt (JdeConfigurationError) must NOT say "after signing in".
    const nonAuthInvoke = vi.fn(async (_name: string, payload: unknown) => {
      if (JSON.stringify(payload).includes('1002')) {
        throw new JdeConfigurationError('Orchestration mapping refused before send.')
      }
      return { jde__status: 'SUCCESS' }
    })
    const clerkE1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920', role: 'CLERK' },
      client: { invoke: nonAuthInvoke },
    }
    const session = new StackSession(() => {}, env)
    session.sync(spec, clerkE1)
    session.runBulkAction(bulk, [
      { DOCO: '1001', DCTO: 'OP' },
      { DOCO: '1002', DCTO: 'OP' },
      { DOCO: '1003', DCTO: 'OP' },
    ])
    await vi.waitFor(() => expect(session.snapshot.bulkSummary).toBeDefined())
    expect(session.snapshot.notice?.headline).toBe('Release Orders paused before row 2 of 3')
    expect(session.snapshot.notice?.guidance).not.toMatch(/signing in/i)
    expect(session.snapshot.notice?.guidance).toContain(
      '1 completed; 2 unsent rows were not sent to JD Edwards. Resolve the issue before retrying.',
    )

    // 2. Auth-expiry not-sent halt (HTTP 444 AisSessionExpiredError) DOES show sign-in resume copy.
    const authInvoke = vi.fn(async (_name: string, payload: unknown) => {
      if (JSON.stringify(payload).includes('2002')) {
        throw new AisSessionExpiredError('Session expired (444).', 444)
      }
      return { jde__status: 'SUCCESS' }
    })
    const clerkAuthE1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920', role: 'CLERK' },
      client: { invoke: authInvoke },
    }
    expect(session.sync(spec, clerkAuthE1)).toBe(false)
    session.runBulkAction(bulk, [
      { DOCO: '2001', DCTO: 'OP' },
      { DOCO: '2002', DCTO: 'OP' },
    ])
    await vi.waitFor(() =>
      expect(session.snapshot.notice?.guidance).toContain('can be resumed after signing in.'),
    )
    expect(session.snapshot.bulkSummary?.failed).toBe(1)

    // 3. Same-role reauth keeps the paused bulk summary; different-role reauth resets and clears it!
    expect(session.sync(spec, { ...clerkAuthE1 })).toBe(false)
    expect(session.snapshot.bulkSummary?.failed).toBe(1)

    const approverE1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920', role: 'APPROVER' },
      client: { invoke: authInvoke },
    }
    expect(session.sync(spec, approverE1)).toBe(true)
    expect(session.snapshot.bulkSummary).toBeUndefined()

    // 4. Effective role identity treats omitted role and '*ALL' identically, distinct from named roles.
    const defaultEnv = buildSessionExecutionEnvelope({
      spec,
      enterpriseOne: {
        user: { userId: 'OP1', environment: 'JDV920' },
        client: { invoke: authInvoke },
      },
    })
    const starAllEnv = buildSessionExecutionEnvelope({
      spec,
      enterpriseOne: {
        user: { userId: 'OP1', environment: 'JDV920', role: '*ALL' },
        client: { invoke: authInvoke },
      },
    })
    const clerkEnv = buildSessionExecutionEnvelope({ spec, enterpriseOne: clerkAuthE1 })
    const approverEnv = buildSessionExecutionEnvelope({ spec, enterpriseOne: approverE1 })
    expect(sessionEnvelopeIdentityKey(defaultEnv)).toBe(sessionEnvelopeIdentityKey(starAllEnv))
    expect(sessionEnvelopeIdentityKey(clerkEnv)).not.toBe(sessionEnvelopeIdentityKey(approverEnv))
    expect(sessionEnvelopeIdentityKey(defaultEnv)).not.toBe(sessionEnvelopeIdentityKey(clerkEnv))
  })
})
