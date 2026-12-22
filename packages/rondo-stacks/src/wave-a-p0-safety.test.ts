import { AttemptConflictError, CheckpointWriteError } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import { type StackRuntimeEnv, type StackStorage } from './bulk-recovery.ts'
import { createPreparedDispatchUnit, dispatchPreparedMutation } from './prepared-dispatch.ts'
import { lintStackSpec } from './lint.ts'
import {
  buildSessionExecutionEnvelope,
  buildTransactionExecutionEnvelope,
} from './execution-envelope.ts'
import { createStackMutationJournalStore } from './mutation-checkpoint-journal.ts'
import { transactionStepScopeKey } from './mutation-journal.ts'
import { buildPersistedRunPlan } from './run-plan.ts'
import { createRunPlanAsync } from './run-store.ts'
import {
  enqueueOfflineMutationAsync,
  flushOfflineQueueAsync,
  readOfflineQueueAsync,
} from './offline-queue.ts'
import { parseStackSpec, type StackSpec } from './spec.ts'
import {
  generateEd25519SigningKeyPair,
  signStackSpecEd25519,
  verifySignedStackEnvelope,
} from './spec-signing.ts'
import { parseStackPatch } from './stack-patch.ts'
import { StackSession } from './stack-session.ts'
import { invokeMutation, invokeQuery } from './invoke-binding.ts'
import { buildNewJournalRun, executeJournalRun, resolveBlobStore } from './transaction-runner.ts'

function createAsyncEnv(options?: {
  readonly backing?: Map<string, string>
  readonly failOnSet?: (key: string, value: string) => boolean
  readonly failOnGet?: (key: string, backing: ReadonlyMap<string, string>) => boolean
  readonly journalStore?: StackRuntimeEnv['journalStore']
}): { readonly env: StackRuntimeEnv; readonly backing: Map<string, string> } {
  const backing = options?.backing ?? new Map<string, string>()
  const storage: StackStorage = {
    async getItem(key) {
      await Promise.resolve()
      if (options?.failOnGet?.(key, backing)) {
        throw new Error('Injected storage read failure')
      }
      return backing.get(key) ?? null
    },
    async setItem(key, value) {
      await Promise.resolve()
      if (options?.failOnSet?.(key, value)) {
        throw new Error('Injected storage write failure')
      }
      backing.set(key, value)
    },
    async removeItem(key) {
      await Promise.resolve()
      backing.delete(key)
    },
  }
  const env: StackRuntimeEnv = {
    effectMode: 'live',
    ownerId: 'wave-a-owner',
    now: () => 1_700_000_000_000,
    locks: () => undefined,
    storage: () => storage,
    mutationDurability: 'accept-best-effort',
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (h) => globalThis.clearTimeout(h),
    ...(options?.journalStore !== undefined ? { journalStore: options.journalStore } : {}),
  }
  return { env, backing }
}

function makeBaseSpec(overrides?: Partial<StackSpec>): StackSpec {
  return {
    version: 1,
    meta: { id: 'wave-a-spec', title: 'Wave A Safety Spec' },
    orchestrations: {
      loadRows: {
        name: 'ORCH_LOAD',
        label: 'Load Rows',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'rows',
      },
      postUpdate: {
        name: 'ORCH_POST',
        label: 'Post Update',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: true,
      },
    },
    initialCard: 'main',
    initialState: { order: '1001' },
    cards: [
      {
        id: 'main',
        title: 'Main',
        onEnter: [
          {
            type: 'callOrchestration',
            binding: 'loadRows',
            inputs: { Order: { $state: 'order' } },
            targetStateKey: 'rows',
          },
        ],
        blocks: [],
      },
    ],
    ...overrides,
  }
}

function makeE1(
  userId: string,
  environment: string,
  invoke: EnterpriseOne['client']['invoke'],
): EnterpriseOne {
  return {
    user: { userId, environment },
    client: { invoke },
  }
}

describe('Wave A P0 safety & integrity invariants', () => {
  it('A.1: card onEnter query advancing #runSeq never drops async recovery hydration', async () => {
    const { env } = createAsyncEnv()
    const spec = makeBaseSpec({
      transactions: {
        twoStep: {
          label: 'Two Step',
          steps: [
            {
              id: 's1',
              label: 'Post',
              kind: 'orchestration',
              binding: 'postUpdate',
              inputs: { Order: '1001' },
            },
          ],
        },
      },
    })

    const userAEnvJdv = buildSessionExecutionEnvelope({
      spec,
      enterpriseOne: makeE1('USER_A', 'JDV920', async () => ({})),
    })
    // Seed persisted unknown checkpoint, interrupted transaction run, and offline queue entry.
    const seeded = await dispatchPreparedMutation({
      unit: createPreparedDispatchUnit({
        specId: spec.meta.id,
        executionEnvelope: userAEnvJdv,
        bindingKey: 'postUpdate',
        orchestration: 'ORCH_POST',
        label: 'Post Update',
        inputsSummary: 'Order=1001',
        resolvedInputs: { Order: '1001' },
        mappedPayload: {},
        now: 100,
      }),
      env,
      send: async () => ({ status: 'WARNING', message: 'Previous write unconfirmed.' }),
      classify: () => ({ status: 'unknown', message: 'Previous write unconfirmed.' }),
    })
    expect(seeded.outcome).toBe('uncertain')
    await enqueueOfflineMutationAsync(
      {
        id: 'oq-1',
        specId: spec.meta.id,
        bindingKey: 'postUpdate',
        orchestration: 'ORCH_POST',
        label: 'Post Update',
        resolvedInputs: { Order: '1001' },
        payload: { inputs: [{ name: 'Order', value: '1001' }] },
        inputsSummary: 'Order=1001',
        createdAt: 100,
      },
      env,
    )
    const txPlan = buildPersistedRunPlan({
      runId: 'tx-1',
      spec,
      executionEnvelope: buildTransactionExecutionEnvelope({
        envelope: userAEnvJdv,
        spec,
        transactionId: 'twoStep',
        transaction: spec.transactions!.twoStep!,
      }),
      transactionId: 'twoStep',
      transaction: spec.transactions!.twoStep!,
      evalContext: {
        state: spec.initialState,
        user: { userId: 'USER_A', environment: 'JDV920' },
      },
      blobRefs: [],
      initialStatus: 'running',
      now: 100,
    })
    await createRunPlanAsync(txPlan, env)
    const txStore = createStackMutationJournalStore(env)
    await txStore.claim({
      scopeKey: transactionStepScopeKey(spec.meta.id, 'tx-1', 's1'),
      attemptId: 'att-1',
      nextRevision: 'rev-1',
      payload: { runId: 'tx-1', stepId: 's1' },
      stepIndex: 0,
      steps: [],
      nowMs: 100,
    })

    const e1 = makeE1('USER_A', 'JDV920', async () => ({ rows: [{ id: 1 }] }))
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)
    session.startCurrentCard()

    await vi.waitFor(() => {
      const snap = session.snapshot
      expect(snap.pendingReconcile?.bindingKey).toBe('postUpdate')
      expect(snap.offlineQueue).toHaveLength(1)
      expect(snap.journalRuns[0]?.status).toBe('paused_unconfirmed')
    })
  })

  it('A.2: switching host user/env resets session, drops stale resource replies, and isolates persisted checkpoints', async () => {
    const { env } = createAsyncEnv()
    const spec = makeBaseSpec({
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
      resources: {
        orders: {
          binding: 'loadRows',
          params: { Order: { $state: 'order' } },
          targetStateKey: 'orders',
        },
      },
    })

    const userAEnvJpd = buildSessionExecutionEnvelope({
      spec,
      enterpriseOne: makeE1('USER_A', 'JPD920', async () => ({})),
    })
    const seededUserA = await dispatchPreparedMutation({
      unit: createPreparedDispatchUnit({
        specId: spec.meta.id,
        executionEnvelope: userAEnvJpd,
        bindingKey: 'postUpdate',
        orchestration: 'ORCH_POST',
        label: 'Post Update',
        inputsSummary: 'Order=1001',
        resolvedInputs: { Order: '1001' },
        mappedPayload: {},
        now: 100,
      }),
      env,
      send: async () => ({ status: 'WARNING', message: 'User A unconfirmed write.' }),
      classify: () => ({ status: 'unknown', message: 'User A unconfirmed write.' }),
    })
    expect(seededUserA.outcome).toBe('uncertain')

    let resolveUserA!: (val: unknown) => void
    const userAE1 = makeE1(
      'USER_A',
      'JPD920',
      () =>
        new Promise((resolve) => {
          resolveUserA = resolve
        }),
    )
    const userBE1 = makeE1('USER_B', 'JPD920', async () => ({ rows: [{ owner: 'B' }] }))

    const session = new StackSession(() => {}, env)
    session.sync(spec, userAE1)
    session.startCurrentCard()

    // Switch host user from USER_A to USER_B while USER_A's reactive query is in flight.
    const didReset = session.sync(spec, userBE1)
    expect(didReset).toBe(true)
    resolveUserA({ rows: [{ owner: 'A-LEAKED' }] })
    await Promise.resolve()
    await Promise.resolve()

    expect(session.snapshot.state.orders).toBeUndefined()

    // Starting User B on the same durable scope MUST surface (never silently hide) a blocking checkpoint
    // that locks the underlying JournalStore scopeKey.
    session.startCurrentCard()
    await vi.waitFor(() => {
      expect(session.snapshot.state.orders).toEqual([{ owner: 'B' }])
      expect(session.snapshot.pendingReconcile?.executionEnvelope?.userId).toBe('USER_A')
      expect(session.snapshot.pendingReconcile?.executionEnvelope?.environment).toBe('JPD920')
    })
    expect(session.snapshot.sessionPhase).toBe('reconciling')
  })

  it('A.3: transaction post-reply settlement write failure halts as paused_unconfirmed and refuses double-dispatch', async () => {
    const { env } = createAsyncEnv({
      failOnGet: (key, map) =>
        key.includes('v2|tx-run|') &&
        Array.from(map.entries()).some(
          ([k, v]) => k.includes('v2|tx-step|') && v.includes('"status":"confirmed"'),
        ),
    })
    const spec = makeBaseSpec({
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
      transactions: {
        postTx: {
          label: 'Post Order',
          steps: [
            {
              id: 's1',
              label: 'Post',
              kind: 'orchestration',
              binding: 'postUpdate',
              inputs: { Order: '1001' },
            },
          ],
        },
      },
    })
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS', jde__simpleMessage: 'Posted' }))
    const e1 = makeE1('USER_A', 'JDV920', invoke)
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)

    const result = await session.runTransaction('postTx')
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(result?.status).toBe('paused_unconfirmed')

    // Resuming a paused_unconfirmed run (or any run with a dispatched step) MUST NOT re-dispatch.
    const resumed = await session.resumeJournalRun(result!.runId)
    expect(resumed).toBeUndefined()
    expect(invoke).toHaveBeenCalledTimes(1)

    // Direct executeJournalRun must also refuse a step still marked `dispatched`.
    const dispatchedRun = buildNewJournalRun({
      runId: 'tx-dispatched',
      specId: spec.meta.id,
      transactionId: 'postTx',
      transaction: spec.transactions!.postTx!,
      blobRefs: [],
      initialStatus: 'running',
      now: 200,
    })
    const forcedDispatched = {
      ...dispatchedRun,
      steps: dispatchedRun.steps.map((s) => ({
        ...s,
        status: 'pending' as const,
        attemptId: 'att-forced',
        attempts: 1,
      })),
    }
    const { env: cleanEnv } = createAsyncEnv()
    const invoke2 = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const e1ForDirect = makeE1('USER_A', 'JDV920', invoke2)
    const directPlan = buildPersistedRunPlan({
      runId: 'tx-dispatched',
      spec,
      executionEnvelope: buildTransactionExecutionEnvelope({
        spec,
        enterpriseOne: e1ForDirect,
        transactionId: 'postTx',
        transaction: spec.transactions!.postTx!,
      }),
      transactionId: 'postTx',
      transaction: spec.transactions!.postTx!,
      evalContext: session.context(),
      blobRefs: [],
      initialStatus: 'running',
      now: 200,
    })
    const halted = await executeJournalRun(forcedDispatched, {
      spec,
      transaction: spec.transactions!.postTx!,
      plan: directPlan,
      e1: e1ForDirect,
      env: cleanEnv,
      blobStore: resolveBlobStore(cleanEnv),
      getEvalContext: () => session.context(),
      invokeQueryStep: (binding, inputs, payload) =>
        invokeQuery(makeE1('USER_A', 'JDV920', invoke2), binding, inputs, {
          preparedPayload: payload as never,
        }),
      invokeMutationStep: (binding, attempt) =>
        invokeMutation(makeE1('USER_A', 'JDV920', invoke2), binding, attempt),
      onApplyTargetState: () => {},
      onRunUpdated: () => {},
    })
    expect(halted.status).toBe('paused_unconfirmed')
    expect(invoke2).not.toHaveBeenCalled()
  })

  it('A.4: concurrent offline enqueue while item 1 is in flight is preserved when item 1 settles', async () => {
    const { env } = createAsyncEnv()
    await enqueueOfflineMutationAsync(
      {
        id: 'oq-1',
        specId: 'wave-a-spec',
        bindingKey: 'postUpdate',
        orchestration: 'ORCH_POST',
        label: 'Post 1',
        resolvedInputs: { Order: '1001' },
        payload: { inputs: [{ name: 'Order', value: '1001' }] },
        inputsSummary: 'Order=1001',
        createdAt: 100,
      },
      env,
    )

    const executed: string[] = []
    const result = await flushOfflineQueueAsync('wave-a-spec', env, async (entry) => {
      executed.push(entry.id)
      if (entry.id === 'oq-1') {
        // Enqueue a second item while oq-1 is actively dispatching.
        await enqueueOfflineMutationAsync(
          {
            id: 'oq-2',
            specId: 'wave-a-spec',
            bindingKey: 'postUpdate',
            orchestration: 'ORCH_POST',
            label: 'Post 2',
            resolvedInputs: { Order: '1002' },
            payload: { inputs: [{ name: 'Order', value: '1002' }] },
            inputsSummary: 'Order=1002',
            createdAt: 101,
          },
          env,
        )
      }
      return { status: 'success', message: 'OK' }
    })

    expect(executed).toEqual(['oq-1', 'oq-2'])
    expect(result.synced).toBe(2)
    expect(result.conflicts).toBe(0)
    expect(await readOfflineQueueAsync('wave-a-spec', env)).toEqual([])
  })

  it('A.5: single-mutation checkpoint fails closed on storage error and never wipes an unresolved journal record', async () => {
    const { env: failingEnv } = createAsyncEnv({ failOnSet: () => true })
    const spec = makeBaseSpec({
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    })
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const session = new StackSession(() => {}, failingEnv)
    session.sync(spec, makeE1('USER_A', 'JDV920', invoke))

    const blockedOnStorage = await dispatchPreparedMutation({
      unit: createPreparedDispatchUnit({
        specId: spec.meta.id,
        bindingKey: 'postUpdate',
        orchestration: 'ORCH_POST',
        label: 'Post Update',
        inputsSummary: 'Order=1001',
        resolvedInputs: { Order: '1001' },
        mappedPayload: {},
        now: 100,
      }),
      env: failingEnv,
      send: async () => ({ jde__status: 'SUCCESS' }),
      classify: () => ({ status: 'success', message: 'OK' }),
    })
    expect(blockedOnStorage.outcome).toBe('blocked')
    if (blockedOnStorage.outcome === 'blocked') {
      expect(blockedOnStorage.error).toBeInstanceOf(CheckpointWriteError)
    }

    await session.runActions([
      { type: 'callOrchestration', binding: 'postUpdate', inputs: { Order: '1001' } },
    ])
    expect(invoke).not.toHaveBeenCalled()
    expect(session.snapshot.notice?.status).toBe('failure')

    // With a strict JournalStore, claiming a new in-flight checkpoint must NEVER wipe an existing `uncertain` record.
    const strictStore = createMemoryJournalStore({ durability: 'strict' })
    const { env: strictEnv } = createAsyncEnv({ journalStore: strictStore })
    const firstUncertain = await dispatchPreparedMutation({
      unit: createPreparedDispatchUnit({
        specId: spec.meta.id,
        bindingKey: 'postUpdate',
        orchestration: 'ORCH_POST',
        label: 'Post Update',
        inputsSummary: 'Order=1001',
        resolvedInputs: { Order: '1001' },
        mappedPayload: {},
        now: 100,
      }),
      env: strictEnv,
      send: async () => ({ status: 'WARNING', message: 'Timed out' }),
      classify: () => ({ status: 'unknown', message: 'Timed out' }),
    })
    expect(firstUncertain.outcome).toBe('uncertain')

    const secondBlocked = await dispatchPreparedMutation({
      unit: createPreparedDispatchUnit({
        specId: spec.meta.id,
        bindingKey: 'postUpdate',
        orchestration: 'ORCH_POST',
        label: 'Post Update',
        inputsSummary: 'Order=1002',
        resolvedInputs: { Order: '1002' },
        mappedPayload: {},
        now: 200,
      }),
      env: strictEnv,
      send: async () => ({ jde__status: 'SUCCESS' }),
      classify: () => ({ status: 'success', message: 'OK' }),
    })
    expect(secondBlocked.outcome).toBe('blocked')
    if (secondBlocked.outcome === 'blocked') {
      expect(secondBlocked.error).toBeInstanceOf(AttemptConflictError)
    }
  })

  it('A.7: parseStackSpec & parseStackPatch reject malformed StackAction entries recursively before lintStackSpec runs', () => {
    const malformedActionLists: readonly unknown[] = [
      [null],
      [42],
      [{ type: 'nope' }],
      [{ type: 'callOrchestration' }],
      [{ type: 'callOrchestration', binding: 'loadRows' }],
      [{ type: 'setState' }],
      [
        {
          type: 'callOrchestration',
          binding: 'loadRows',
          inputs: {},
          onSuccess: [{ type: 'unknownNested' }],
        },
      ],
    ]

    for (const badActions of malformedActionLists) {
      const candidate = {
        ...makeBaseSpec(),
        cards: [{ id: 'main', title: 'Main', onEnter: badActions, blocks: [] }],
      }
      const parsed = parseStackSpec(candidate)
      expect(parsed.ok).toBe(false)
    }

    // Valid spec parses AND lints cleanly without throwing.
    const valid = parseStackSpec(makeBaseSpec())
    expect(valid.ok).toBe(true)
    if (valid.ok) {
      expect(() => lintStackSpec(valid.spec)).not.toThrow()
    }

    // Patch parser rejects malformed button actions in addCardAction & updateActionButton.
    expect(
      parseStackPatch({
        op: 'addCardAction',
        cardId: 'main',
        button: { id: 'b1', label: 'Run', actions: [{ type: 'callOrchestration' }] },
      }).ok,
    ).toBe(false)
    expect(
      parseStackPatch({
        op: 'updateActionButton',
        cardId: 'main',
        blockId: 'act1',
        buttonId: 'b1',
        patch: { actions: [null] },
      }).ok,
    ).toBe(false)
  })

  it('A.8: verifySignedStackEnvelope never reports signed: true when no pinned public key verified the signature', async () => {
    const spec = makeBaseSpec()
    const keys = generateEd25519SigningKeyPair()
    const envelope = signStackSpecEd25519(spec, {
      privateKeyHex: keys.privateKeyHex,
      version: '1.0.0',
      environment: 'JDV920',
      keyId: 'k1',
    })

    // In an explicit DV environment with requireSignature unset, the envelope is unwrapped but MUST report signed: false.
    const unverified = await verifySignedStackEnvelope(envelope, { environment: 'JDV920' })
    expect(unverified.ok).toBe(true)
    if (unverified.ok) {
      expect(unverified.signed).toBe(false)
    }

    // With requireSignature: true and no pinned keys, verification MUST fail closed.
    const enforced = await verifySignedStackEnvelope(envelope, {
      environment: 'JDV920',
      requireSignature: true,
    })
    expect(enforced.ok).toBe(false)

    // With the matching public key, verification succeeds and reports signed: true.
    const verified = await verifySignedStackEnvelope(envelope, {
      environment: 'JDV920',
      publicKeys: { k1: keys.publicKeyHex },
      requireSignature: true,
    })
    expect(verified.ok).toBe(true)
    if (verified.ok) {
      expect(verified.signed).toBe(true)
    }
  })
})
