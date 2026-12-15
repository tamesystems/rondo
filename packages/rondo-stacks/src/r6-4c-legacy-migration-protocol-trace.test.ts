import { describe, expect, it, vi } from 'vite-plus/test'

import { isBlockingStatus, runDurableEffect } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'

import {
  DurableProtocolTraceRecorder,
  parseProtocolTraceJsonl,
  verifyProtocolTraces,
  type RecordedProtocolTrace,
} from '../../../scripts/protocol-conform.ts'
import {
  createMemoryStackRuntimeEnv,
  readBulkLedgerAsync,
  readMutationCheckpointAsync,
  type StackRuntimeEnv,
} from './bulk-recovery.ts'
import {
  ensureLegacyScopeMigrated,
  legacyBulkLedgerScopeKey,
  legacyMigrationMarkerKey,
  legacyMutationCheckpointScopeKey,
  readCompatibleJournalRecord,
} from './legacy-migration.ts'
import {
  bulkLedgerScopeKey,
  createStackMutationJournalStore,
  mutationCheckpointScopeKey,
} from './mutation-checkpoint-journal.ts'
import {
  inspectJournalRunsAsync,
  recoverInterruptedRunsAsync,
  transactionRunScopeKey,
  transactionStepScopeKey,
  type JournalRunRecord,
} from './mutation-journal.ts'
import {
  offlineEntryScopeKey,
  offlineItemScopeKey,
  readOfflineQueueAsync,
} from './offline-queue.ts'

// R6.4c regression tests:
// 1. Unified compatibility reader (`absent | resolved | ambiguous`) fixing both
//    `readClaimWithLegacyFallback` namespace skipping (when `explicitScopeKey` is provided)
//    and inactive-record masking (`v2Rec ?? legacyRec`).
// 2. One-shot per-scope legacy `v0.1.0` migration under the scope lock writing a confirmed
//    migration marker and skipping subsequent legacy scans.
// 3. Single parsed JSONL stream + honest crash ownership verification in `protocol-conform.ts`.

function createStrictEnvWithStorage(): {
  readonly env: StackRuntimeEnv
  readonly store: ReturnType<typeof createMemoryJournalStore>
  readonly backing: Map<string, string>
} {
  const backing = new Map<string, string>()
  const store = createMemoryJournalStore({ durability: 'strict' })
  const base = createMemoryStackRuntimeEnv('r6-4c-owner', { mutationDurability: 'strict' })
  const env: StackRuntimeEnv = {
    ...base,
    storage: () => ({
      getItem: (k) => backing.get(k) ?? null,
      setItem: (k, v) => {
        backing.set(k, v)
      },
      removeItem: (k) => {
        backing.delete(k)
      },
    }),
    journalStore: store,
  }
  return { env, store, backing }
}

describe('R6.4c — One-shot legacy migration, unified compatibility reader & single observed protocol trace', () => {
  it('readCompatibleJournalRecord never skips alternate namespaces when explicitScopeKey is set and never masks active legacy claims behind inactive v2 records', async () => {
    const store = createMemoryJournalStore({ durability: 'strict' })
    const v2Key = transactionStepScopeKey('tx-fix', 'run-1', 'step-1')
    const legacyKey = 'e1-stacks.tx-step.tx-fix.run-1.step-1'
    const isActive = (rec: { readonly status: string }) =>
      rec.status === 'confirmed' || isBlockingStatus(rec.status as never)

    // 1. Empty store -> absent.
    const absent = await readCompatibleJournalRecord({
      store,
      v2Key,
      legacyKey,
      isActive,
      subjectLabel: 'transaction claims',
    })
    expect(absent).toEqual({ kind: 'absent' })

    // 2. Inactive (rejected) v2 record + active (confirmed) legacy record -> MUST resolve legacy,
    //    never masked by `v2Rec ?? legacyRec`!
    const claimedV2 = await store.claim({
      scopeKey: v2Key,
      attemptId: 'att-v2-rej',
      nextRevision: 'rev-v2-1',
      payload: { stepId: 'step-1' },
      stepIndex: 0,
      steps: [],
      nowMs: 100,
    })
    await store.settle({
      scopeKey: v2Key,
      attemptId: claimedV2.attemptId,
      expectedRevision: claimedV2.revision,
      nextRevision: 'rev-v2-2',
      status: 'rejected',
      nowMs: 101,
    })
    const claimedLegacy = await store.claim({
      scopeKey: legacyKey,
      attemptId: 'att-leg-conf',
      nextRevision: 'rev-leg-1',
      payload: { stepId: 'step-1' },
      stepIndex: 0,
      steps: [],
      nowMs: 102,
    })
    await store.settle({
      scopeKey: legacyKey,
      attemptId: claimedLegacy.attemptId,
      expectedRevision: claimedLegacy.revision,
      nextRevision: 'rev-leg-2',
      status: 'confirmed',
      output: { stepOutput: { docNumber: '9001' } },
      nowMs: 103,
    })

    const unmasked = await readCompatibleJournalRecord({
      store,
      v2Key,
      legacyKey,
      explicitScopeKey: v2Key,
      isActive,
      subjectLabel: 'transaction claims',
    })
    expect(unmasked.kind).toBe('resolved')
    if (unmasked.kind === 'resolved') {
      expect(unmasked.source).toBe('legacy')
      expect(unmasked.scopeKey).toBe(legacyKey)
      expect(unmasked.value.status).toBe('confirmed')
    }

    // 3. Dual active claims (pending v2 + confirmed legacy) with explicitScopeKey set to v2Key ->
    //    MUST detect ambiguity instead of skipping the legacy namespace!
    await store.claim({
      scopeKey: v2Key,
      attemptId: 'att-v2-active',
      expectedRevision: 'rev-v2-2',
      nextRevision: 'rev-v2-3',
      payload: { stepId: 'step-1' },
      stepIndex: 0,
      steps: [],
      nowMs: 104,
    })
    const dualWithExplicit = await readCompatibleJournalRecord({
      store,
      v2Key,
      legacyKey,
      explicitScopeKey: v2Key,
      isActive,
      subjectLabel: 'transaction claims',
    })
    expect(dualWithExplicit.kind).toBe('ambiguous')
    if (dualWithExplicit.kind === 'ambiguous') {
      expect(dualWithExplicit.record.status).toBe('quarantined')
      expect(dualWithExplicit.reason).toContain(v2Key)
      expect(dualWithExplicit.reason).toContain(legacyKey)
    }
  })

  it('migrates legacy v0.1.0 checkpoint, bulk, tx, and offline records once under scope lock, writes a confirmed marker, and skips legacy scans thereafter', async () => {
    const { env, store, backing } = createStrictEnvWithStorage()
    const scope = 'mig-once'

    // Seed all four legacy families before opening the scope.
    backing.set(
      legacyMutationCheckpointScopeKey(scope),
      JSON.stringify({
        specId: scope,
        bindingKey: 'postOrder',
        orchestration: 'ORCH_POST',
        label: 'Post Order',
        inputsSummary: 'Order=77',
        status: 'unknown',
        message: 'Legacy v0.1.0 uncertain checkpoint',
        updatedAt: 1_700_000_000_000,
      }),
    )
    backing.set(
      legacyBulkLedgerScopeKey(scope),
      JSON.stringify({
        ownerId: 'old-tab',
        specId: scope,
        label: 'Legacy Batch',
        total: 4,
        completed: 2,
        succeeded: 1,
        failed: 0,
        status: 'stopped',
        message: 'Legacy bulk stopped',
        updatedAt: 1_700_000_000_100,
      }),
    )
    const legacyRun: JournalRunRecord = {
      runId: 'run-legacy-1',
      specId: scope,
      transactionId: 'tx1',
      label: 'Legacy Tx',
      status: 'running',
      currentStepIndex: 0,
      steps: [
        {
          stepId: 's1',
          label: 'Step 1',
          kind: 'orchestration',
          status: 'pending',
          attemptId: 'att-leg-step',
          attempts: 1,
          updatedAt: 100,
        },
      ],
      stepOutputs: {},
      blobRefs: [],
      createdAt: 100,
      updatedAt: 100,
    }
    backing.set(`e1-stacks.mutation-journal.${scope}`, JSON.stringify([legacyRun]))
    const legStepClaim = await store.claim({
      scopeKey: `e1-stacks.tx-step.${scope}.run-legacy-1.s1`,
      attemptId: 'att-leg-step',
      nextRevision: 'rev-leg-step-1',
      payload: { specId: scope, runId: 'run-legacy-1', stepId: 's1' },
      stepIndex: 0,
      steps: [],
      nowMs: 100,
    })
    await store.settle({
      scopeKey: legStepClaim.scopeKey,
      attemptId: legStepClaim.attemptId,
      expectedRevision: legStepClaim.revision,
      nextRevision: 'rev-leg-step-2',
      status: 'confirmed',
      output: { stepOutput: { doc: 'DOC-1' } },
      nowMs: 101,
    })
    backing.set(
      `e1-stacks.offline-queue.${scope}`,
      JSON.stringify([
        {
          id: 'oq-leg-1',
          specId: scope,
          bindingKey: 'postOrder',
          orchestration: 'ORCH_POST',
          label: 'Offline Post',
          resolvedInputs: { Order: '77' },
          payload: {},
          inputsSummary: 'Order=77',
          createdAt: 200,
          status: 'dispatching',
          attempts: 1,
        },
      ]),
    )
    await store.claim({
      scopeKey: `e1-stacks.offline-entry.${scope}.oq-leg-1`,
      attemptId: 'att-leg-oq',
      nextRevision: 'rev-leg-oq-1',
      payload: { id: 'oq-leg-1', specId: scope },
      stepIndex: 0,
      steps: [],
      nowMs: 201,
    })

    // Run concurrent scope opens — they must coalesce cleanly under the scope lock.
    const layeredStore = createStackMutationJournalStore(env)
    const [m1, m2] = await Promise.all([
      ensureLegacyScopeMigrated(scope, env, layeredStore),
      ensureLegacyScopeMigrated(scope, env, layeredStore),
    ])
    expect(m1.status).toBe('migrated')
    expect(m2.status).toBe('migrated')
    expect(m1.migratedCount).toBeGreaterThanOrEqual(6)

    // Confirmed migration marker persisted and legacy keys retired.
    const marker = await store.read(legacyMigrationMarkerKey(scope))
    expect(marker?.status).toBe('confirmed')
    expect(backing.has(legacyMutationCheckpointScopeKey(scope))).toBe(false)
    expect(backing.has(legacyBulkLedgerScopeKey(scope))).toBe(false)
    expect(backing.has(`e1-stacks.mutation-journal.${scope}`)).toBe(false)
    expect(backing.has(`e1-stacks.offline-queue.${scope}`)).toBe(false)
    expect(await store.read(`e1-stacks.tx-step.${scope}.run-legacy-1.s1`)).toBeNull()
    expect(await store.read(`e1-stacks.offline-entry.${scope}.oq-leg-1`)).toBeNull()

    // Migrated records live under exact v2 keys with full state preserved.
    const cp = await readMutationCheckpointAsync(scope, env)
    expect(cp?.scopeKey).toBe(mutationCheckpointScopeKey(scope))
    expect(cp?.attemptId).toMatch(/^legacy-v010-[0-9a-f]{8}$/)
    expect(cp?.status).toBe('uncertain')

    const bulk = await readBulkLedgerAsync(scope, env)
    expect(bulk?.scopeKey).toBe(bulkLedgerScopeKey(scope))
    expect(bulk?.legacyCountOnly).toBe(true)
    expect(bulk?.status).toBe('uncertain')

    expect(await store.read(transactionRunScopeKey(scope, 'run-legacy-1'))).not.toBeNull()
    expect(await store.read(transactionStepScopeKey(scope, 'run-legacy-1', 's1'))).not.toBeNull()
    const recoveredRuns = await recoverInterruptedRunsAsync(scope, env)
    expect(recoveredRuns).toEqual([]) // confirmed step promoted & completed run cleanly!

    expect(await store.read(offlineItemScopeKey(scope, 'oq-leg-1'))).not.toBeNull()
    expect(await store.read(offlineEntryScopeKey(scope, 'oq-leg-1'))).not.toBeNull()
    const queue = await readOfflineQueueAsync(scope, env)
    expect(queue).toHaveLength(1)
    expect(queue[0]?.status).toBe('uncertain')
    expect(queue[0]?.scopeKey).toBe(offlineEntryScopeKey(scope, 'oq-leg-1'))

    // Subsequent open on a fresh store handle sharing the same DB sees the persisted marker and
    // skips all legacy prefix scans (`e1-stacks.`).
    const listSpy = vi.spyOn(store, 'list')
    const reopenedEnv: StackRuntimeEnv = { ...env, storage: () => undefined }
    const reopenedStore = createStackMutationJournalStore(reopenedEnv)
    const second = await ensureLegacyScopeMigrated(scope, reopenedEnv, reopenedStore)
    expect(second).toEqual({ status: 'already-migrated', migratedCount: 0 })
    const inspected = await inspectJournalRunsAsync(scope, reopenedEnv)
    expect(inspected.status).toBe('ok')
    expect(listSpy.mock.calls.every(([prefix]) => !String(prefix).startsWith('e1-stacks.'))).toBe(
      true,
    )
  })

  it('rejects malformed/non-monotonic JSONL and crash-without-ownership-release from the single parsed trace stream', async () => {
    const badSeqTrace: RecordedProtocolTrace = {
      name: 'bad-seq',
      source: 'test',
      jsonl: [
        JSON.stringify({ format: 'stately.trace.v1', name: 'bad-seq', source: 'test' }),
        JSON.stringify({
          seq: 2,
          event: { type: 'OWNERSHIP_ACQUIRED_A' },
          expect: { ignored: false, context: { holdsA: 'no', holdsB: 'no' } },
        }),
      ].join('\n'),
    }
    const parsedBad = parseProtocolTraceJsonl(badSeqTrace)
    expect(parsedBad.ok).toBe(false)
    if (!parsedBad.ok) {
      expect(parsedBad.failures.some((msg) => msg.includes('non-monotonic seq=2'))).toBe(true)
    }

    // Negative control: crash without releasing backend ownership MUST fail conformance because
    // `recordCrash` probes the real ownership port instead of faking `holdsA = no`.
    const scopeKey = 'neg:crash-still-held'
    const base = createMemoryJournalStore()
    const committed = new Set<string>()
    const recorder = new DurableProtocolTraceRecorder({
      name: 'neg-crash-still-held',
      source: 'test',
      scopeKey,
      observePersistedRecord: () => base.read(scopeKey),
      isRemoteCommitted: (id) => committed.has(id),
    })
    const storeA = recorder.wrapStore('A', base)
    let entered = false
    void runDurableEffect({
      store: storeA,
      scopeKey,
      payload: { id: 1 },
      dispatch: async (attempt) => {
        await recorder.recordDispatch('A')
        committed.add(attempt.attemptId)
        entered = true
        return new Promise(() => undefined)
      },
    })
    for (let i = 0; i < 100 && !entered; i += 1) {
      await Promise.resolve()
    }
    expect(entered).toBe(true)

    // Probe `base` directly (where worker A's ownership lock is STILL held!) instead of a released realm.
    await recorder.recordCrash('A', { observeOwnershipStore: base })
    const res = await verifyProtocolTraces({ traces: [recorder.finalize()] })
    expect(res.ok).toBe(false)
    expect(res.failures.some((msg) => msg.includes('diverges'))).toBe(true)
    expect(res.failures.some((msg) => msg.includes('open activeHolder="A"'))).toBe(true)
  })
})
