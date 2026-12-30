import { assertTestCoverage, createSut, propertyTest, testPaths } from '@xstate/test'
import * as fc from 'fast-check-v4'
import { describe, expect, it } from 'vite-plus/test'
import { createMachine, types } from 'xstate'

import { mutationCheckpointTokenOf } from './bulk-recovery.ts'
import { testOfflineEnvelope, testSessionEnvelope } from './reconciliation.test-support.ts'
import {
  discardOfflineEntryAsync,
  enqueueOfflineMutationAsync,
  flushOfflineQueueAsync,
  isOfflineConflictStatus,
  offlineEntryScopeKey,
  readOfflineQueueAsync,
  requeueOfflineEntryAsync,
  type StackRuntimeEnv,
} from './core.ts'

// Model-Based Testing (@xstate/test v2 + XState v6) for the Rugged Handheld FIFO Offline Queue:
// Proves strict FIFO head-of-line barrier (never executes later queued mutations past an unresolved
// conflict), zero silent drops on `failure` or `unknown` JDE replies, and clean requeue/discard.

const MAX_MODEL_ITEMS = 2

interface OfflineQueueModelCtx {
  readonly queuedCount: number
  readonly conflictCount: number
  readonly headAttempts: number
}

const offlineQueueModel = createMachine({
  id: 'offlineQueueFifo',
  schemas: {
    context: types<OfflineQueueModelCtx>(),
    events: {
      ENQUEUE: types<Record<string, never>>(),
      FLUSH_OK: types<Record<string, never>>(),
      FLUSH_FAIL: types<Record<string, never>>(),
      FLUSH_UNKNOWN: types<Record<string, never>>(),
      REQUEUE_HEAD: types<Record<string, never>>(),
      DISCARD_HEAD: types<Record<string, never>>(),
    },
  },
  context: {
    queuedCount: 0,
    conflictCount: 0,
    headAttempts: 0,
  },
  initial: 'empty',
  states: {
    empty: {
      on: {
        ENQUEUE: {
          target: 'queued',
          context: { queuedCount: 1, conflictCount: 0, headAttempts: 0 },
        },
        FLUSH_OK: {
          context: { queuedCount: 0, conflictCount: 0, headAttempts: 0 },
        },
      },
    },
    queued: {
      on: {
        ENQUEUE: ({ context }) => {
          if (context.queuedCount >= MAX_MODEL_ITEMS) {
            return undefined
          }
          return {
            context: { ...context, queuedCount: context.queuedCount + 1 },
          }
        },
        FLUSH_OK: {
          target: 'empty',
          context: { queuedCount: 0, conflictCount: 0, headAttempts: 0 },
        },
        FLUSH_FAIL: ({ context }) => ({
          target: 'conflicted' as const,
          context: {
            queuedCount: context.queuedCount - 1,
            conflictCount: 1,
            headAttempts: context.headAttempts + 1,
          },
        }),
        FLUSH_UNKNOWN: ({ context }) => ({
          target: 'conflicted' as const,
          context: {
            queuedCount: context.queuedCount - 1,
            conflictCount: 1,
            headAttempts: context.headAttempts + 1,
          },
        }),
      },
    },
    conflicted: {
      on: {
        ENQUEUE: ({ context }) => {
          if (context.queuedCount + context.conflictCount >= MAX_MODEL_ITEMS) {
            return undefined
          }
          return {
            context: { ...context, queuedCount: context.queuedCount + 1 },
          }
        },
        // FIFO head-of-line barrier: flushing while head is conflicted must execute ZERO items.
        FLUSH_OK: ({ context }) => ({ context }),
        REQUEUE_HEAD: ({ context }) => ({
          target: 'queued' as const,
          context: {
            queuedCount: context.queuedCount + 1,
            conflictCount: 0,
            headAttempts: context.headAttempts,
          },
        }),
        DISCARD_HEAD: ({ context }) =>
          context.queuedCount > 0
            ? {
                target: 'queued' as const,
                context: {
                  queuedCount: context.queuedCount,
                  conflictCount: 0,
                  headAttempts: 0,
                },
              }
            : {
                target: 'empty' as const,
                context: {
                  queuedCount: 0,
                  conflictCount: 0,
                  headAttempts: 0,
                },
              },
      },
    },
  },
})

function createMemoryEnv(): StackRuntimeEnv {
  const store = new Map<string, string>()
  return {
    effectMode: 'live',
    ownerId: 'mbt-handheld-1',
    now: () => 1_700_000_000_000,
    locks: () => undefined,
    mutationDurability: 'accept-best-effort',
    storage: () => ({
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value)
      },
      removeItem: (key: string) => {
        store.delete(key)
      },
    }),
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
}

function queuePhaseOf(total: number, conflictCount: number): QueueSutView['phase'] {
  if (total === 0) {
    return 'empty'
  }
  return conflictCount > 0 ? 'conflicted' : 'queued'
}

interface QueueSutView {
  readonly phase: 'empty' | 'queued' | 'conflicted'
  readonly queuedCount: number
  readonly conflictCount: number
  readonly headAttempts: number
}

describe('OfflineQueue — XState v6 FIFO Durability & Conflict Barrier MBT', () => {
  it('covers 100% of offline queue states, transitions, and strict FIFO conflict barrier', async () => {
    const specId = 'handheld-transfer'

    const sut = createSut(offlineQueueModel, {
      create: () => {
        const env = createMemoryEnv()
        let nextId = 1

        return {
          events: {
            ENQUEUE: async () => {
              const id = `tx_${nextId}`
              nextId += 1
              await enqueueOfflineMutationAsync(
                {
                  id,
                  specId,
                  executionEnvelope: testOfflineEnvelope(
                    specId,
                    'postTransfer',
                    'ORCH_InventoryTransfer',
                  ),
                  bindingKey: 'postTransfer',
                  orchestration: 'ORCH_InventoryTransfer',
                  label: `Transfer ${id}`,
                  resolvedInputs: { Quantity: 5 },
                  payload: { Quantity: '5' },
                  inputsSummary: 'Quantity=5',
                  createdAt: 1_700_000_000_000 + nextId,
                },
                env,
              )
            },
            FLUSH_OK: async () => {
              const before = await readOfflineQueueAsync(specId, env)
              const executedIds: string[] = []
              await flushOfflineQueueAsync(specId, env, async (entry) => {
                executedIds.push(entry.id)
                return { status: 'success', message: 'Posted' }
              })
              if (before[0] !== undefined && isOfflineConflictStatus(before[0].status)) {
                // FIFO barrier: zero items may run past an unresolved conflicted head
                expect(executedIds).toEqual([])
              } else {
                expect(executedIds).toEqual(before.map((e) => e.id))
              }
            },
            FLUSH_FAIL: async () => {
              const before = await readOfflineQueueAsync(specId, env)
              const executedIds: string[] = []
              const res = await flushOfflineQueueAsync(specId, env, async (entry) => {
                executedIds.push(entry.id)
                return { status: 'failure', message: 'JDE Form Error 078F' }
              })
              expect(res.synced).toBe(0)
              expect(res.conflicts).toBe(1)
              // Only the head item was attempted before halting FIFO queue
              expect(executedIds).toEqual([before[0]!.id])
            },
            FLUSH_UNKNOWN: async () => {
              const before = await readOfflineQueueAsync(specId, env)
              const res = await flushOfflineQueueAsync(specId, env, async () => ({
                status: 'unknown',
                message: 'AIS HTTP 504 Gateway Timeout',
              }))
              expect(res.synced).toBe(0)
              expect(res.conflicts).toBe(1)
              expect(res.remaining[0]?.id).toBe(before[0]!.id)
              expect(res.remaining[0]?.status).toBe('uncertain')
            },
            REQUEUE_HEAD: async () => {
              const q = await readOfflineQueueAsync(specId, env)
              if (q[0]) {
                await requeueOfflineEntryAsync(specId, q[0].id, env, {
                  currentEnvelope: testSessionEnvelope(specId),
                  expectedToken: mutationCheckpointTokenOf(q[0]),
                })
              }
            },
            DISCARD_HEAD: async () => {
              const q = await readOfflineQueueAsync(specId, env)
              if (q[0]) {
                await discardOfflineEntryAsync(specId, q[0].id, env, {
                  currentEnvelope: testSessionEnvelope(specId),
                  expectedToken: mutationCheckpointTokenOf(q[0]),
                })
              }
            },
          },
          read: async (): Promise<QueueSutView> => {
            const q = await readOfflineQueueAsync(specId, env)
            const queuedCount = q.filter((e) => e.status === 'queued').length
            const conflictCount = q.filter((e) => isOfflineConflictStatus(e.status)).length
            return {
              phase: queuePhaseOf(q.length, conflictCount),
              queuedCount,
              conflictCount,
              headAttempts: q[0]?.attempts ?? 0,
            }
          },
        }
      },
      equivalent: (model, observed) => {
        expect(observed).toEqual(model)
        return true
      },
      projectModel: (snapshot): QueueSutView => ({
        phase: snapshot.value as QueueSutView['phase'],
        queuedCount: snapshot.context.queuedCount,
        conflictCount: snapshot.context.conflictCount,
        headAttempts: snapshot.context.headAttempts,
      }),
    })

    const { coverage, results } = await testPaths(offlineQueueModel, {
      pathGenerator: 'edges',
      serializeState: (snapshot) =>
        `${String(snapshot.value)}:${snapshot.context.queuedCount}:${snapshot.context.conflictCount}:${Math.min(snapshot.context.headAttempts, 2)}`,
      events: {
        ENQUEUE: fc.constant({}),
        FLUSH_OK: fc.constant({}),
        FLUSH_FAIL: fc.constant({}),
        FLUSH_UNKNOWN: fc.constant({}),
        REQUEUE_HEAD: fc.constant({}),
        DISCARD_HEAD: fc.constant({}),
      },
      sut,
      failures: true,
    })

    expect(results.length).toBeGreaterThan(0)
    assertTestCoverage(coverage, {
      stateNodes: 1,
      transitions: 1,
      unknown: 'fail',
      sutComparisons: 1,
    })

    const evCfg = {
      generate: fc.constant({}),
      when: ({
        snapshot,
        event,
      }: {
        readonly snapshot: { can(ev: unknown): boolean }
        readonly event: unknown
      }) => snapshot.can(event),
    }

    const prop = await propertyTest(offlineQueueModel, {
      numRuns: 40,
      maxCommands: 14,
      seed: 504078,
      events: {
        ENQUEUE: evCfg,
        FLUSH_OK: evCfg,
        FLUSH_FAIL: evCfg,
        FLUSH_UNKNOWN: evCfg,
        REQUEUE_HEAD: evCfg,
        DISCARD_HEAD: evCfg,
      },
      invariant: ({ snapshot }) => {
        expect(snapshot.context.queuedCount + snapshot.context.conflictCount).toBeLessThanOrEqual(
          MAX_MODEL_ITEMS,
        )
        if (snapshot.value === 'empty') {
          expect(snapshot.context.queuedCount).toBe(0)
          expect(snapshot.context.conflictCount).toBe(0)
        }
      },
      sut,
      failures: true,
    })

    assertTestCoverage(prop.coverage, {
      stateNodes: 1,
      sutComparisons: 1,
    })
  })

  it('persists pending claim before execute, retains confirmed receipts across outbox cleanup failure, and never auto-replays after crash-before-settle', async () => {
    const rawStore = new Map<string, string>()
    let failRemoval = false
    const env: StackRuntimeEnv = {
      effectMode: 'live',
      ownerId: 'mbt-handheld-crash',
      now: () => 1_700_000_000_000,
      setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
      clearTimeout: (id) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>),
      locks: () => undefined,
      mutationDurability: 'accept-best-effort',
      storage: () => ({
        getItem: (key: string) => rawStore.get(key) ?? null,
        setItem: (key: string, value: string) => {
          rawStore.set(key, value)
        },
        removeItem: (key: string) => {
          if (failRemoval) {
            throw new Error('Disk full on post-success settlement')
          }
          rawStore.delete(key)
        },
      }),
    }

    await enqueueOfflineMutationAsync(
      {
        id: 'off-replay-guard',
        specId: 'spec-replay',
        bindingKey: 'postReceipt',
        orchestration: 'ORCH_P4312_Receipt',
        label: 'Post Receipt',
        resolvedInputs: { DOCO: '1001' },
        payload: { format: 'inputs', inputs: { inputs: [{ name: 'DOCO', value: '1001' }] } },
        inputsSummary: 'DOCO=1001',
        createdAt: 1_700_000_000_000,
      },
      env,
    )

    failRemoval = true
    let dispatchCount = 0
    let claimDuringExecute = ''
    let attemptIdDuringExecute: string | undefined
    const claimKey = offlineEntryScopeKey('spec-replay', 'off-replay-guard')
    const first = await flushOfflineQueueAsync('spec-replay', env, async (entry) => {
      dispatchCount += 1
      claimDuringExecute = rawStore.get(claimKey) ?? ''
      attemptIdDuringExecute = entry.attemptId
      return { status: 'success', message: 'Confirmed in JDE' }
    })

    // Pre-dispatch state MUST already be persisted as pending in JournalStore before execute runs.
    expect(claimDuringExecute).toContain('"status":"pending"')
    expect(attemptIdDuringExecute).toBeTruthy()
    expect(dispatchCount).toBe(1)
    expect(first.synced).toBe(0)
    expect(first.conflicts).toBe(1)
    // Confirmed receipt is RETAINED in JournalStore rather than dropped to 'uncertain'.
    expect(rawStore.get(claimKey)).toContain('"status":"confirmed"')

    // Inspection hides the confirmed item until the next flush can finish cleanup.
    failRemoval = false
    const reloaded = await readOfflineQueueAsync('spec-replay', env)
    expect(reloaded).toEqual([])
    expect(rawStore.get(claimKey)).toContain('"status":"confirmed"')

    const second = await flushOfflineQueueAsync('spec-replay', env, async () => {
      dispatchCount += 1
      return { status: 'success', message: 'Duplicate replay!' }
    })
    expect(dispatchCount).toBe(1)
    expect(second.synced).toBe(0)
    expect(rawStore.get(claimKey)).toBeUndefined()
  })
})
