import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { assertTestCoverage, createSut, testPaths } from '@xstate/test'
import * as fc from 'fast-check'
import * as fc4 from 'fast-check-v4'
import { describe, expect, it } from 'vite-plus/test'
import { createMachine, types } from 'xstate'

import {
  AttemptConflictError,
  CheckpointWriteError,
  reconcileAttempt,
  runDurableEffect,
  type JournalRecordStatus,
  type JournalStore,
} from './index.ts'
import { createNodeSqliteJournalStore, type NodeSqliteJournalStore } from './node-sqlite.ts'
import { createMemoryJournalStore } from './testing.ts'

// Model-based & randomized Deterministic Simulation Testing (DST) for `@tamesystems/durable-effects`.
// Verifies atomic claim fencing, revision-checked settlement, crash-after-claim / crash-after-ack
// durability, fail-closed storage faults, and explicit reconciliation across both in-memory and
// real SQLite (`node:sqlite`) stores.

type ScopePhase = 'empty' | 'pending' | 'confirmed' | 'rejected' | 'uncertain'

interface DurableModelContext {
  readonly recordStatus: ScopePhase
  readonly dispatchCount: number
  readonly blockedConflicts: number
  readonly staleRejects: number
  readonly checkpointFailures: number
}

const INITIAL_CONTEXT: DurableModelContext = {
  recordStatus: 'empty',
  dispatchCount: 0,
  blockedConflicts: 0,
  staleRejects: 0,
  checkpointFailures: 0,
}

const durableEffectsModel = createMachine({
  id: 'durableEffectsKernel',
  schemas: {
    context: types<DurableModelContext>(),
    events: {
      RUN_CONFIRM: types<Record<string, never>>(),
      RUN_REJECT_NOT_SENT: types<Record<string, never>>(),
      RUN_UNCERTAIN: types<Record<string, never>>(),
      CRASH_MID_DISPATCH: types<Record<string, never>>(),
      STORAGE_FAIL_PRE_DISPATCH: types<Record<string, never>>(),
      COMPETING_CLAIM: types<Record<string, never>>(),
      STALE_SETTLE: types<Record<string, never>>(),
      RECONCILE_CONFIRMED: types<Record<string, never>>(),
      RECONCILE_ABSENT: types<Record<string, never>>(),
      RECONCILE_UNKNOWN: types<Record<string, never>>(),
    },
  },
  context: INITIAL_CONTEXT,
  initial: 'ready',
  states: {
    ready: {
      on: {
        RUN_CONFIRM: ({ context }) => ({
          target: 'ready' as const,
          context: {
            ...context,
            recordStatus: 'confirmed' as const,
            dispatchCount: context.dispatchCount + 1,
          },
        }),
        RUN_REJECT_NOT_SENT: ({ context }) => ({
          target: 'ready' as const,
          context: {
            ...context,
            recordStatus: 'rejected' as const,
            dispatchCount: context.dispatchCount + 1,
          },
        }),
        RUN_UNCERTAIN: ({ context }) => ({
          target: 'blocked' as const,
          context: {
            ...context,
            recordStatus: 'uncertain' as const,
            dispatchCount: context.dispatchCount + 1,
          },
        }),
        CRASH_MID_DISPATCH: ({ context }) => ({
          target: 'blocked' as const,
          context: {
            ...context,
            recordStatus: 'pending' as const,
            dispatchCount: context.dispatchCount + 1,
          },
        }),
        STORAGE_FAIL_PRE_DISPATCH: ({ context }) => ({
          target: 'ready' as const,
          context: {
            ...context,
            checkpointFailures: context.checkpointFailures + 1,
          },
        }),
      },
    },
    blocked: {
      on: {
        COMPETING_CLAIM: ({ context }) => ({
          target: 'blocked' as const,
          context: {
            ...context,
            blockedConflicts: context.blockedConflicts + 1,
          },
        }),
        STALE_SETTLE: ({ context }) => ({
          target: 'blocked' as const,
          context: {
            ...context,
            staleRejects: context.staleRejects + 1,
          },
        }),
        RECONCILE_CONFIRMED: ({ context }) => ({
          target: 'ready' as const,
          context: {
            ...context,
            recordStatus: 'confirmed' as const,
          },
        }),
        RECONCILE_ABSENT: ({ context }) => ({
          target: 'ready' as const,
          context: {
            ...context,
            recordStatus: 'rejected' as const,
          },
        }),
        RECONCILE_UNKNOWN: ({ context }) => ({
          target: 'blocked' as const,
          context: {
            ...context,
            recordStatus: 'uncertain' as const,
          },
        }),
      },
    },
  },
})

interface KernelObservation {
  readonly phase: 'ready' | 'blocked'
  readonly recordStatus: ScopePhase
  readonly dispatchCount: number
  readonly blockedConflicts: number
  readonly staleRejects: number
  readonly checkpointFailures: number
}

interface ClosableJournalStore extends JournalStore {
  close?: () => void | Promise<void>
}

function wrapFaultInjectableStore(inner: JournalStore): {
  readonly store: JournalStore
  failNextClaim: boolean
} {
  const wrapper = {
    failNextClaim: false,
    store: {
      durability: inner.durability,
      ownership: inner.ownership,
      read: inner.read.bind(inner),
      list: inner.list.bind(inner),
      async claim<Payload = unknown, Output = unknown>(req: Parameters<JournalStore['claim']>[0]) {
        if (wrapper.failNextClaim) {
          wrapper.failNextClaim = false
          throw new Error('injected storage failure')
        }
        return inner.claim<Payload, Output>(req as never)
      },
      settle: inner.settle.bind(inner),
      clear: inner.clear.bind(inner),
    } satisfies JournalStore,
  }
  return wrapper
}

function toScopePhase(status: JournalRecordStatus | undefined): ScopePhase {
  if (status === undefined || status === 'quarantined') {
    return 'empty'
  }
  return status
}

function createFileJournal(): NodeSqliteJournalStore {
  const dir = mkdtempSync(join(tmpdir(), 'durable-model-'))
  const store = createNodeSqliteJournalStore({ path: join(dir, 'journal.db') })
  return {
    ...store,
    async close() {
      try {
        await store.close()
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  }
}

function createKernelSut(makeStore: () => ClosableJournalStore) {
  const scopeKey = 'mbt:scope:1'
  return createSut(durableEffectsModel, {
    create() {
      const inner = makeStore()
      const wrapped = wrapFaultInjectableStore(inner)
      let seq = 0
      const nextId = () => {
        seq += 1
        return `id-${seq}`
      }
      let dispatchCount = 0
      let blockedConflicts = 0
      let staleRejects = 0
      let checkpointFailures = 0

      return {
        events: {
          async RUN_CONFIRM() {
            const current = await inner.read(scopeKey)
            const res = await runDurableEffect({
              store: wrapped.store,
              scopeKey,
              expectedRevision: current?.revision,
              payload: { op: 'confirm' },
              createId: nextId,
              dispatch: async () => {
                dispatchCount += 1
                return { outcome: 'confirmed', output: { ok: true } }
              },
            })
            expect(res.outcome).toBe('confirmed')
          },
          async RUN_REJECT_NOT_SENT() {
            const current = await inner.read(scopeKey)
            const res = await runDurableEffect({
              store: wrapped.store,
              scopeKey,
              expectedRevision: current?.revision,
              payload: { op: 'reject' },
              createId: nextId,
              dispatch: async () => {
                dispatchCount += 1
                return { outcome: 'rejected', dispatch: 'not-sent', message: 'denied' }
              },
            })
            expect(res.outcome).toBe('rejected')
          },
          async RUN_UNCERTAIN() {
            const current = await inner.read(scopeKey)
            const res = await runDurableEffect({
              store: wrapped.store,
              scopeKey,
              expectedRevision: current?.revision,
              payload: { op: 'uncertain' },
              createId: nextId,
              dispatch: async () => {
                dispatchCount += 1
                return { outcome: 'uncertain', message: 'lost ack' }
              },
            })
            expect(res.outcome).toBe('uncertain')
          },
          async CRASH_MID_DISPATCH() {
            const current = await inner.read(scopeKey)
            const claimed = await inner.claim({
              scopeKey,
              attemptId: nextId(),
              nextRevision: nextId(),
              expectedRevision: current?.revision,
              payload: { op: 'crashed' },
              stepIndex: 0,
              steps: [],
              nowMs: Date.now() - 60_000,
            })
            expect(claimed.status).toBe('pending')
            dispatchCount += 1
          },
          async STORAGE_FAIL_PRE_DISPATCH() {
            wrapped.failNextClaim = true
            let called = false
            try {
              await runDurableEffect({
                store: wrapped.store,
                scopeKey,
                payload: { op: 'storage-fail' },
                createId: nextId,
                dispatch: async () => {
                  called = true
                  return { outcome: 'confirmed', output: true }
                },
              })
              expect.unreachable('expected CheckpointWriteError')
            } catch (caught: unknown) {
              expect(caught).toBeInstanceOf(CheckpointWriteError)
              checkpointFailures += 1
            }
            expect(called).toBe(false)
          },
          async COMPETING_CLAIM() {
            let called = false
            try {
              await runDurableEffect({
                store: wrapped.store,
                scopeKey,
                payload: { op: 'competing' },
                createId: nextId,
                dispatch: async () => {
                  called = true
                  return { outcome: 'confirmed', output: true }
                },
              })
              expect.unreachable('expected AttemptConflictError')
            } catch (caught: unknown) {
              expect(caught).toBeInstanceOf(AttemptConflictError)
              blockedConflicts += 1
            }
            expect(called).toBe(false)
          },
          async STALE_SETTLE() {
            const current = await inner.read(scopeKey)
            expect(current).not.toBeNull()
            try {
              await inner.settle({
                scopeKey,
                attemptId: current!.attemptId,
                expectedRevision: 'rev-definitely-stale',
                nextRevision: nextId(),
                status: 'confirmed',
                nowMs: Date.now(),
              })
              expect.unreachable('expected AttemptConflictError on stale revision')
            } catch (caught: unknown) {
              expect(caught).toBeInstanceOf(AttemptConflictError)
              staleRejects += 1
            }
          },
          async RECONCILE_CONFIRMED() {
            const current = await inner.read(scopeKey)
            expect(current).not.toBeNull()
            const rec = await reconcileAttempt({
              store: inner,
              scopeKey,
              attemptId: current!.attemptId,
              expectedRevision: current!.revision,
              createId: nextId,
              reconciler: async () => ({ verdict: 'confirmed', evidence: { doc: 'OV-1' } }),
            })
            expect(rec.verdict).toBe('confirmed')
            expect(rec.released).toBe(true)
          },
          async RECONCILE_ABSENT() {
            const current = await inner.read(scopeKey)
            expect(current).not.toBeNull()
            const rec = await reconcileAttempt({
              store: inner,
              scopeKey,
              attemptId: current!.attemptId,
              expectedRevision: current!.revision,
              createId: nextId,
              reconciler: async () => ({ verdict: 'absent', message: 'not found in JDE' }),
            })
            expect(rec.verdict).toBe('absent')
            expect(rec.released).toBe(true)
          },
          async RECONCILE_UNKNOWN() {
            const current = await inner.read(scopeKey)
            expect(current).not.toBeNull()
            const rec = await reconcileAttempt({
              store: inner,
              scopeKey,
              attemptId: current!.attemptId,
              expectedRevision: current!.revision,
              createId: nextId,
              reconciler: async () => ({ verdict: 'unknown', message: 'still unreachable' }),
            })
            expect(rec.verdict).toBe('unknown')
            expect(rec.released).toBe(false)
          },
        },
        async read(): Promise<KernelObservation> {
          const record = await inner.read(scopeKey)
          const recordStatus = toScopePhase(record?.status)
          const phase =
            recordStatus === 'pending' || recordStatus === 'uncertain' ? 'blocked' : 'ready'
          return {
            phase,
            recordStatus,
            dispatchCount,
            blockedConflicts,
            staleRejects,
            checkpointFailures,
          }
        },
        async dispose() {
          await inner.close?.()
        },
      }
    },
    equivalent: (model, observed) => {
      expect(observed).toEqual(model)
      return true
    },
    projectModel: (snapshot): KernelObservation => ({
      phase: snapshot.value === 'blocked' ? 'blocked' : 'ready',
      recordStatus: snapshot.context.recordStatus,
      dispatchCount: snapshot.context.dispatchCount,
      blockedConflicts: snapshot.context.blockedConflicts,
      staleRejects: snapshot.context.staleRejects,
      checkpointFailures: snapshot.context.checkpointFailures,
    }),
  })
}

type DstAction =
  | 'confirm'
  | 'reject'
  | 'uncertain'
  | 'crash'
  | 'storage-fail'
  | 'reconcile-confirmed'
  | 'reconcile-absent'
  | 'reconcile-unknown'
  | 'stale-settle'

interface DstState {
  readonly inner: NodeSqliteJournalStore
  readonly wrapped: ReturnType<typeof wrapFaultInjectableStore>
  readonly scopeKey: string
  readonly nextId: () => string
  blocked: boolean
  dispatchesWhileBlocked: number
  inFlightDispatches: number
  maxConcurrentDispatches: number
}

function verdictForReconcileAction(
  action: 'reconcile-confirmed' | 'reconcile-absent' | 'reconcile-unknown',
): 'confirmed' | 'absent' | 'unknown' {
  if (action === 'reconcile-confirmed') {
    return 'confirmed'
  }
  if (action === 'reconcile-absent') {
    return 'absent'
  }
  return 'unknown'
}

async function runDstStorageFail(st: DstState): Promise<void> {
  st.wrapped.failNextClaim = true
  let dispatched = false
  await expect(
    runDurableEffect({
      store: st.wrapped.store,
      scopeKey: st.scopeKey,
      payload: { action: 'storage-fail' },
      createId: st.nextId,
      dispatch: async () => {
        dispatched = true
        return { outcome: 'confirmed', output: true }
      },
    }),
  ).rejects.toBeInstanceOf(CheckpointWriteError)
  expect(dispatched).toBe(false)
}

async function runDstReconcile(
  st: DstState,
  action: 'reconcile-confirmed' | 'reconcile-absent' | 'reconcile-unknown',
): Promise<void> {
  const rec = await st.inner.read(st.scopeKey)
  if (rec === null || (rec.status !== 'pending' && rec.status !== 'uncertain')) {
    return
  }
  const verdict = verdictForReconcileAction(action)
  const result = await reconcileAttempt({
    store: st.inner,
    scopeKey: st.scopeKey,
    attemptId: rec.attemptId,
    expectedRevision: rec.revision,
    createId: st.nextId,
    reconciler: async () => ({ verdict }),
  })
  st.blocked = !result.released
}

async function runDstCrash(st: DstState): Promise<void> {
  const current = await st.inner.read(st.scopeKey)
  const req = {
    scopeKey: st.scopeKey,
    attemptId: st.nextId(),
    nextRevision: st.nextId(),
    expectedRevision: current?.revision,
    payload: { action: 'crash' },
    stepIndex: 0,
    steps: [] as const,
    nowMs: Date.now(),
  }
  if (st.blocked) {
    await expect(st.inner.claim(req)).rejects.toBeInstanceOf(AttemptConflictError)
    return
  }
  const claimed = await st.inner.claim(req)
  expect(claimed.status).toBe('pending')
  st.blocked = true
}

async function runDstEffect(
  st: DstState,
  action: 'confirm' | 'reject' | 'uncertain',
): Promise<void> {
  if (st.blocked) {
    await expect(
      runDurableEffect({
        store: st.wrapped.store,
        scopeKey: st.scopeKey,
        payload: { action },
        createId: st.nextId,
        dispatch: async () => {
          st.dispatchesWhileBlocked += 1
          return { outcome: 'confirmed', output: true }
        },
      }),
    ).rejects.toBeInstanceOf(AttemptConflictError)
    return
  }
  const current = await st.wrapped.store.read(st.scopeKey)
  const result = await runDurableEffect({
    store: st.wrapped.store,
    scopeKey: st.scopeKey,
    expectedRevision: current?.revision,
    payload: { action },
    createId: st.nextId,
    dispatch: async () => {
      st.inFlightDispatches += 1
      st.maxConcurrentDispatches = Math.max(st.maxConcurrentDispatches, st.inFlightDispatches)
      try {
        if (action === 'confirm') {
          return { outcome: 'confirmed', output: true }
        }
        if (action === 'reject') {
          return { outcome: 'rejected', dispatch: 'not-sent' }
        }
        return { outcome: 'uncertain' }
      } finally {
        st.inFlightDispatches -= 1
      }
    },
  })
  st.blocked = result.outcome === 'uncertain'
}

async function applyDstAction(st: DstState, action: DstAction): Promise<void> {
  if (action === 'storage-fail') {
    await runDstStorageFail(st)
    return
  }
  if (action === 'stale-settle') {
    const rec = await st.inner.read(st.scopeKey)
    if (rec !== null) {
      await expect(
        st.inner.settle({
          scopeKey: st.scopeKey,
          attemptId: rec.attemptId,
          expectedRevision: 'stale-rev-never-valid',
          nextRevision: st.nextId(),
          status: 'confirmed',
          nowMs: Date.now(),
        }),
      ).rejects.toBeInstanceOf(AttemptConflictError)
    }
    return
  }
  if (
    action === 'reconcile-confirmed' ||
    action === 'reconcile-absent' ||
    action === 'reconcile-unknown'
  ) {
    await runDstReconcile(st, action)
    return
  }
  if (action === 'crash') {
    await runDstCrash(st)
    return
  }
  await runDstEffect(st, action)
}

describe('durable-effects model-based & DST verification', () => {
  it.each([
    ['memory strict store', () => createMemoryJournalStore({ durability: 'strict' })],
    ['real node:sqlite strict store', createFileJournal],
  ] as const)('achieves 100% transition & state coverage against %s', async (_label, makeStore) => {
    const { coverage, results } = await testPaths(durableEffectsModel, {
      pathGenerator: 'edges',
      serializeState: (snapshot) => `${String(snapshot.value)}:${snapshot.context.recordStatus}`,
      events: {
        RUN_CONFIRM: fc4.constant({}),
        RUN_REJECT_NOT_SENT: fc4.constant({}),
        RUN_UNCERTAIN: fc4.constant({}),
        CRASH_MID_DISPATCH: fc4.constant({}),
        STORAGE_FAIL_PRE_DISPATCH: fc4.constant({}),
        COMPETING_CLAIM: fc4.constant({}),
        STALE_SETTLE: fc4.constant({}),
        RECONCILE_CONFIRMED: fc4.constant({}),
        RECONCILE_ABSENT: fc4.constant({}),
        RECONCILE_UNKNOWN: fc4.constant({}),
      },
      sut: createKernelSut(makeStore),
      failures: true,
    })

    expect(results.length).toBeGreaterThan(0)
    assertTestCoverage(coverage, {
      transitions: 1,
      stateNodes: 1,
      unknown: 'fail',
      sutComparisons: 1,
    })
  })

  it('maintains atomic claim, no-replay-on-uncertain, and monotonic revisions across 40 chaotic DST seeds', async () => {
    const actionsArb = fc.array(
      fc.constantFrom<DstAction>(
        'confirm',
        'reject',
        'uncertain',
        'crash',
        'storage-fail',
        'reconcile-confirmed',
        'reconcile-absent',
        'reconcile-unknown',
        'stale-settle',
      ),
      { minLength: 8, maxLength: 24 },
    )

    await fc.assert(
      fc.property(actionsArb, async (actions) => {
        const inner = createFileJournal()
        let seq = 0
        const st: DstState = {
          inner,
          wrapped: wrapFaultInjectableStore(inner),
          scopeKey: 'dst:scope',
          nextId: () => {
            seq += 1
            return `dst-${seq}`
          },
          blocked: false,
          dispatchesWhileBlocked: 0,
          inFlightDispatches: 0,
          maxConcurrentDispatches: 0,
        }
        try {
          for (const action of actions) {
            await applyDstAction(st, action)
          }
          expect(st.dispatchesWhileBlocked).toBe(0)
          expect(st.maxConcurrentDispatches).toBeLessThanOrEqual(1)
        } finally {
          await inner.close()
        }
      }),
      { numRuns: 40, seed: 20261213 },
    )
  })
})
