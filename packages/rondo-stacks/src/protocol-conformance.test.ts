import { describe, expect, it } from 'vite-plus/test'

import { AttemptConflictError, type JournalStore } from '@tamesystems/durable-effects'
import {
  createFaultyJournalStore,
  createMemoryJournalStore,
  type MemoryJournalStore,
} from '@tamesystems/durable-effects/testing'
import { OutcomeUnknownError, type OrchestrationClient } from '@tamesystems/rondo-host'

import {
  ALL_REQUIRED_FAULT_PATHS,
  DurableProtocolTraceRecorder,
  verifyProtocolTraces,
  type RecordedProtocolTrace,
} from '../../../scripts/protocol-conform.ts'
import { testSessionEnvelope } from './reconciliation.test-support.ts'
import {
  mutationCheckpointTokenOf,
  readBulkLedgerAsync,
  readMutationCheckpointAsync,
  resolveBulkLedgerAsync,
  resolveMutationCheckpointAsync,
  type StackRuntimeEnv,
} from './bulk-recovery.ts'
import {
  bulkLedgerDestinationScopeKey,
  mutationCheckpointScopeKey,
} from './mutation-checkpoint-journal.ts'
import { createPreparedDispatchUnit, dispatchPreparedMutation } from './prepared-dispatch.ts'
import type { StackSpec, TableBulkActionSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

// Model-driven protocol trace-replay conformance suite for `@tamesystems/rondo-stacks`.
// Exercises live `StackSession` single-mutation, bulk-action, checkpoint reconciliation, and
// quarantine recovery paths over `createTracingJournalStore`, replaying every recorded trace
// through `.agents/skills/stately/scripts/native-conform.mjs` against the single canonical
// `docs/models/durable-effects-protocol.json` + `.rules.json` protocol model.

const SOURCE = 'packages/rondo-stacks/src/protocol-conformance.test.ts'

const BULK_ACTION: TableBulkActionSpec = {
  label: 'Approve orders',
  binding: 'approve',
  confirm: false,
  inputs: { ID: { $item: 'ID' } },
}

const CONFORM_STACK: StackSpec = {
  version: 1,
  meta: { id: 'conform-stack', title: 'Conformance Stack' },
  orchestrations: {
    update: {
      name: 'ORCH_UPDATE',
      label: 'Update order',
      mode: 'mutation',
      inputFormat: 'inputs',
    },
    approve: {
      name: 'ORCH_APPROVE',
      label: 'Approve order',
      mode: 'mutation',
      inputFormat: 'inputs',
    },
  },
  initialState: {
    rows: [{ ID: 'R1' }],
  },
  initialCard: 'main',
  cards: [
    {
      id: 'main',
      title: 'Main',
      blocks: [
        {
          kind: 'table',
          id: 't1',
          title: 'Orders',
          rowsPath: 'rows',
          columns: [{ key: 'ID', label: 'ID' }],
          bulkAction: BULK_ACTION,
        },
      ],
    },
  ],
}

function makeEnv(ownerId: string, journalStore: JournalStore): StackRuntimeEnv {
  const base = createMemoryStackRuntimeEnv(ownerId, { effectMode: 'live' })
  return {
    ...base,
    storage: () => undefined,
    journalStore,
    mutationDurability: 'strict',
  }
}

function reopenSharedMemoryStore(backing: MemoryJournalStore): JournalStore {
  const fresh = createMemoryJournalStore()
  const syncIn = (scopeKey: string) => {
    const raw = backing.snapshotRaw(scopeKey)
    if (raw !== undefined) {
      fresh.seedRawRecord(scopeKey, raw)
    }
  }
  const syncOut = (scopeKey: string) => {
    const raw = fresh.snapshotRaw(scopeKey)
    if (raw !== undefined) {
      backing.seedRawRecord(scopeKey, raw)
    }
  }
  const syncDataIn = (key: string) => {
    const raw = backing.snapshotRawData(key)
    if (raw !== undefined) {
      fresh.seedRawData(key, raw)
    }
  }
  const syncDataOut = (key: string) => {
    const raw = fresh.snapshotRawData(key)
    if (raw !== undefined) {
      backing.seedRawData(key, raw)
    }
  }
  return {
    durability: backing.durability,
    ownership: fresh.ownership,
    data: {
      getData<T = unknown>(key: string) {
        syncDataIn(key)
        return fresh.data.getData<T>(key)
      },
      listData<T = unknown>(prefix = '') {
        return backing.data.listData<T>(prefix)
      },
      async putData<T>(key: string, value: T, options?: { readonly ifMatch?: string | null }) {
        syncDataIn(key)
        const res = await fresh.data.putData(key, value, options)
        syncDataOut(key)
        return res
      },
      async deleteData(key: string, options?: { readonly ifMatch?: string | null }) {
        syncDataIn(key)
        await fresh.data.deleteData(key, options)
        await backing.data.deleteData(key, options)
      },
    },
    read<Payload = unknown, Output = unknown>(scopeKey: string) {
      syncIn(scopeKey)
      return fresh.read<Payload, Output>(scopeKey)
    },
    list<Payload = unknown, Output = unknown>(prefix = '') {
      return backing.list<Payload, Output>(prefix)
    },
    async claim<Payload = unknown, Output = unknown>(req: Parameters<JournalStore['claim']>[0]) {
      syncIn(req.scopeKey)
      const res = await fresh.claim<Payload, Output>(req as never)
      syncOut(req.scopeKey)
      return res
    },
    async settle<Payload = unknown, Output = unknown>(req: Parameters<JournalStore['settle']>[0]) {
      syncIn(req.scopeKey)
      const res = await fresh.settle<Payload, Output>(req as never)
      syncOut(req.scopeKey)
      return res
    },
    clear: async (scopeKey, expectedRevision, clearOptions) => {
      syncIn(scopeKey)
      await fresh.clear(scopeKey, expectedRevision, clearOptions)
      await backing.clear(scopeKey, expectedRevision, clearOptions)
    },
  }
}

async function waitUntil(predicate: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 600; i += 1) {
    if (predicate()) {
      return
    }
    await Promise.resolve()
  }
  throw new Error(`Timed out waiting for: ${label}`)
}

function createFakeRemote(): {
  readonly markCommitted: (attemptId: string) => void
  readonly isCommitted: (attemptId: string) => boolean
} {
  const committed = new Set<string>()
  return {
    markCommitted: (attemptId) => {
      committed.add(attemptId)
    },
    isCommitted: (attemptId) => committed.has(attemptId),
  }
}

async function recordSingleMutationFailedClaim(): Promise<RecordedProtocolTrace> {
  const specId = 'conform-single-fail-claim'
  const scopeKey = mutationCheckpointScopeKey(specId)
  const fakeRemote = createFakeRemote()
  const base = createMemoryJournalStore()
  const recorder = new DurableProtocolTraceRecorder({
    name: 'stacks-single-failed-claim',
    source: SOURCE,
    scopeKey,
    observePersistedRecord: () => base.read(scopeKey),
    isRemoteCommitted: fakeRemote.isCommitted,
  })
  const storeA = recorder.wrapStore('A', createFaultyJournalStore(base, { failClaim: true }))
  const envA = makeEnv('frame-A', storeA)
  let sent = 0
  const unit = createPreparedDispatchUnit({
    specId,
    bindingKey: 'update',
    orchestration: 'ORCH_UPDATE',
    label: 'Update',
    inputsSummary: 'ID=1',
    resolvedInputs: { ID: '1' },
    mappedPayload: { inputs: [{ name: 'ID', value: '1' }] },
    now: 1000,
  })
  const res = await dispatchPreparedMutation({
    unit,
    env: envA,
    send: async (attempt) => {
      sent += 1
      await recorder.recordDispatch('A')
      fakeRemote.markCommitted(attempt.attemptId)
      return { jde__status: 'SUCCESS' }
    },
    classify: () => ({ status: 'success', message: 'OK' }),
  })
  expect(res.outcome).toBe('blocked')
  expect(sent).toBe(0)
  return recorder.finalize()
}

async function recordSingleMutationLiveReconcileAndLostReply(): Promise<RecordedProtocolTrace> {
  const specId = 'conform-single-live-lost'
  const currentEnvelope = testSessionEnvelope(specId)
  const scopeKey = mutationCheckpointScopeKey(specId)
  const fakeRemote = createFakeRemote()
  const base = createMemoryJournalStore()
  const recorder = new DurableProtocolTraceRecorder({
    name: 'stacks-single-live-reconcile-and-lost-reply',
    source: SOURCE,
    scopeKey,
    observePersistedRecord: () => base.read(scopeKey),
    isRemoteCommitted: fakeRemote.isCommitted,
  })
  const storeA = recorder.wrapStore('A', base)
  const storeB = recorder.wrapStore('B', base)
  const envA = makeEnv('frame-A', storeA)
  const envB = makeEnv('frame-B', storeB)

  let releaseSend!: () => void
  const sendGate = new Promise<void>((resolve) => {
    releaseSend = resolve
  })
  let dispatched = false

  const unitA = createPreparedDispatchUnit({
    executionEnvelope: currentEnvelope,
    specId,
    bindingKey: 'update',
    orchestration: 'ORCH_UPDATE',
    label: 'Update',
    inputsSummary: 'ID=42',
    resolvedInputs: { ID: '42' },
    mappedPayload: { inputs: [{ name: 'ID', value: '42' }] },
    now: 1000,
  })

  const runA = dispatchPreparedMutation({
    unit: unitA,
    env: envA,
    send: async (attempt) => {
      await recorder.recordDispatch('A')
      dispatched = true
      await sendGate
      fakeRemote.markCommitted(attempt.attemptId)
      throw new OutcomeUnknownError('Network dropped after JDE commit')
    },
    classify: () => ({ status: 'success', message: 'OK' }),
  })

  await waitUntil(() => dispatched, 'single mutation dispatched')
  expect(dispatched).toBe(true)

  // Live checkpoint read by Frame B while Frame A is actively dispatching.
  const liveCheckpoint = await readMutationCheckpointAsync(specId, envB)
  expect(liveCheckpoint?.status).toBe('pending')

  // Frame B tries competing dispatch -> blocked.
  const unitB = createPreparedDispatchUnit({
    executionEnvelope: currentEnvelope,
    specId,
    bindingKey: 'update',
    orchestration: 'ORCH_UPDATE',
    label: 'Update',
    inputsSummary: 'ID=42',
    resolvedInputs: { ID: '42' },
    mappedPayload: { inputs: [{ name: 'ID', value: '42' }] },
    now: 1001,
  })
  const blockedB = await dispatchPreparedMutation({
    unit: unitB,
    env: envB,
    send: async () => ({ jde__status: 'SUCCESS' }),
    classify: () => ({ status: 'success', message: 'OK' }),
  })
  expect(blockedB.outcome).toBe('blocked')

  // Frame B tries live reconcile while Frame A is still actively dispatching -> rejected!
  await expect(
    resolveMutationCheckpointAsync({
      checkpoint: liveCheckpoint!,
      currentEnvelope,
      verdict: 'confirmed',
      env: envB,
    }),
  ).rejects.toThrow(AttemptConflictError)
  await recorder.recordReconcileRejected('B', {
    verdict: 'confirmed',
    attemptId: liveCheckpoint!.attemptId!,
    expectedRevision: liveCheckpoint!.revision!,
    store: storeB,
  })

  // Finish Frame A's send with lost reply after remote commit.
  releaseSend()
  const resA = await runA
  expect(resA.outcome).toBe('uncertain')
  if (resA.outcome !== 'uncertain') {
    throw new Error('Expected uncertain outcome')
  }

  // Stale revision reconcile using old pre-settlement token -> rejected!
  await expect(
    resolveMutationCheckpointAsync({
      checkpoint: liveCheckpoint!,
      currentEnvelope,
      verdict: 'confirmed',
      env: envB,
    }),
  ).rejects.toThrow(AttemptConflictError)
  await recorder.recordReconcileRejected('B', {
    verdict: 'confirmed',
    attemptId: liveCheckpoint!.attemptId!,
    expectedRevision: liveCheckpoint!.revision!,
    store: storeB,
  })

  // Matching reconcile confirms and clears cleanly.
  const token = mutationCheckpointTokenOf(resA.checkpoint)
  expect(token).toBeDefined()
  await resolveMutationCheckpointAsync({
    checkpoint: resA.checkpoint,
    currentEnvelope,
    verdict: 'confirmed',
    env: envB,
  })
  expect(await base.read(scopeKey)).toBeNull()
  return recorder.finalize()
}

function wrapRecordedStore(
  recorder: DurableProtocolTraceRecorder,
  actor: 'A' | 'B',
  inner: JournalStore,
): JournalStore {
  const wrapped = recorder.wrapStore(actor, inner)
  return {
    get durability() {
      return wrapped.durability
    },
    get ownership() {
      return wrapped.ownership
    },
    get data() {
      return inner.data
    },
    read: (scopeKey) => wrapped.read(scopeKey),
    list: (prefix) => wrapped.list(prefix),
    claim: (request) => wrapped.claim(request),
    settle: (request) => wrapped.settle(request),
    clear: (scopeKey, expectedRevision, clearOptions) =>
      wrapped.clear(scopeKey, expectedRevision, clearOptions),
  }
}

async function recordBulkSettleFailAndCrashRemoteCommit(): Promise<RecordedProtocolTrace> {
  const scopeKey = bulkLedgerDestinationScopeKey(CONFORM_STACK.meta.id, {
    environment: 'UNKNOWN',
    userId: 'OP1',
    targetIdentity: 'default',
  })
  const fakeRemote = createFakeRemote()
  const backing = createMemoryJournalStore()
  const recorder = new DurableProtocolTraceRecorder({
    name: 'stacks-bulk-settle-fail-and-crash-remote-commit',
    source: SOURCE,
    scopeKey,
    observePersistedRecord: () => backing.read(scopeKey),
    isRemoteCommitted: fakeRemote.isCommitted,
  })
  let failSettle = true
  const flakyA = createFaultyJournalStore(backing, {
    killBeforeSettle: () => failSettle,
  })
  const storeA = wrapRecordedStore(recorder, 'A', flakyA)
  const envA = makeEnv('frame-A', storeA)

  // Phase 1: Bulk row confirms on JDE, settlement write fails -> stays pending & blocks Frame B.
  const clientA: OrchestrationClient = {
    invoke: async () => {
      await recorder.recordDispatch('A')
      const persisted = await backing.read(scopeKey)
      if (persisted !== null) {
        fakeRemote.markCommitted(persisted.attemptId)
      }
      return { jde__status: 'SUCCESS' }
    },
  }
  const sessionA = new StackSession(() => undefined, envA)
  sessionA.sync(CONFORM_STACK, { client: clientA, user: { userId: 'OP1' } })
  await waitUntil(() => !sessionA.snapshot.busy, 'sessionA initial hydration')
  sessionA.runBulkAction(BULK_ACTION, [{ ID: 'R1' }])
  await waitUntil(() => sessionA.snapshot.recoveredBulk !== undefined, 'sessionA recoveredBulk')

  expect(sessionA.snapshot.recoveredBulk?.status).toBe('pending')

  failSettle = false
  const storeB = recorder.wrapStore('B', backing)
  const envB = makeEnv('frame-B', storeB)
  const recovered = await readBulkLedgerAsync(CONFORM_STACK.meta.id, envB)
  expect(recovered?.status).toBe('pending')
  await resolveBulkLedgerAsync({
    ledger: recovered!,
    currentEnvelope: sessionA.snapshot.executionEnvelope!,
    verdict: 'confirmed',
    env: envB,
  })
  expect(await backing.read(scopeKey)).toBeNull()

  // Phase 2: Frame A dispatches bulk row and abruptly unmounts while remote JDE commits.
  let enteredBulkDispatch = false
  const crashClientA: OrchestrationClient = {
    invoke: async () => {
      await recorder.recordDispatch('A')
      const persisted = await backing.read(scopeKey)
      if (persisted !== null) {
        fakeRemote.markCommitted(persisted.attemptId)
      }
      enteredBulkDispatch = true
      return new Promise(() => {
        // Unmounted iframe realm never resolves.
      })
    },
  }
  const crashStoreA = wrapRecordedStore(recorder, 'A', backing)
  const crashSessionA = new StackSession(() => undefined, makeEnv('frame-A2', crashStoreA))
  crashSessionA.sync(CONFORM_STACK, { client: crashClientA, user: { userId: 'OP1' } })
  await waitUntil(() => !crashSessionA.snapshot.busy, 'crashSessionA initial hydration')
  crashSessionA.runBulkAction(BULK_ACTION, [{ ID: 'R1' }])
  await waitUntil(() => enteredBulkDispatch, 'crashSessionA enteredBulkDispatch')
  expect(enteredBulkDispatch).toBe(true)

  // Frame B reopens the persisted journal store in a fresh frame realm.
  const reopenedRawB = reopenSharedMemoryStore(backing)
  await recorder.recordCrash('A', { observeOwnershipStore: reopenedRawB })
  const reopenedB = recorder.wrapStore('B', reopenedRawB)
  const reopenedEnvB = makeEnv('frame-B2', reopenedB)
  const orphanBulk = await readBulkLedgerAsync(CONFORM_STACK.meta.id, reopenedEnvB)
  expect(orphanBulk?.status).toBe('pending')

  // Frame B resolves the orphaned bulk ledger as confirmed and clears it.
  await resolveBulkLedgerAsync({
    ledger: orphanBulk!,
    currentEnvelope: crashSessionA.snapshot.executionEnvelope!,
    verdict: 'confirmed',
    env: reopenedEnvB,
  })
  expect(await backing.read(scopeKey)).toBeNull()
  await recorder.recordRestart('A')
  return recorder.finalize()
}

async function recordQuarantinedCheckpointRecovery(): Promise<RecordedProtocolTrace> {
  const specId = 'conform-quarantined'
  const scopeKey = mutationCheckpointScopeKey(specId)
  const fakeRemote = createFakeRemote()
  const base = createMemoryJournalStore()
  const recorder = new DurableProtocolTraceRecorder({
    name: 'stacks-quarantined-checkpoint',
    source: SOURCE,
    scopeKey,
    observePersistedRecord: () => base.read(scopeKey),
    isRemoteCommitted: fakeRemote.isCommitted,
  })
  base.seedRawRecord(scopeKey, '{not-valid-checkpoint-json')
  const storeA = recorder.wrapStore('A', base)
  const storeB = recorder.wrapStore('B', base)
  const envA = makeEnv('frame-A', storeA)
  const envB = makeEnv('frame-B', storeB)

  const quarantined = await readMutationCheckpointAsync(specId, envA)
  expect(quarantined?.status).toBe('quarantined')

  const blocked = await dispatchPreparedMutation({
    unit: createPreparedDispatchUnit({
      specId,
      bindingKey: 'update',
      orchestration: 'ORCH_UPDATE',
      label: 'Update',
      inputsSummary: 'ID=9',
      resolvedInputs: { ID: '9' },
      mappedPayload: { inputs: [{ name: 'ID', value: '9' }] },
      now: 2000,
    }),
    env: envB,
    send: async () => ({ jde__status: 'SUCCESS' }),
    classify: () => ({ status: 'success', message: 'OK' }),
  })
  expect(blocked.outcome).toBe('blocked')

  await resolveMutationCheckpointAsync({
    checkpoint: quarantined!,
    currentEnvelope: testSessionEnvelope(specId),
    verdict: 'absent',
    env: envB,
  })
  expect(await base.read(scopeKey)).toBeNull()
  return recorder.finalize()
}

describe('rondo-stacks model-driven protocol trace conformance (native-conform.mjs)', () => {
  it('replays live StackSession single-mutation, bulk, reconcile, and quarantine traces against durable-effects-protocol.json', async () => {
    const traces = [
      await recordSingleMutationFailedClaim(),
      await recordSingleMutationLiveReconcileAndLostReply(),
      await recordBulkSettleFailAndCrashRemoteCommit(),
      await recordQuarantinedCheckpointRecovery(),
    ]
    const verification = await verifyProtocolTraces({
      traces,
      requiredFaultPaths: ALL_REQUIRED_FAULT_PATHS,
    })
    expect(verification.failures, verification.report).toEqual([])
    expect(verification.ok).toBe(true)
    expect(verification.missingFaultPaths).toEqual([])
  })
})
