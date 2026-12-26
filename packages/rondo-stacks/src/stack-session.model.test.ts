import { assertTestCoverage, createSut, propertyTest, testPaths } from '@xstate/test'
import * as fc from 'fast-check-v4'
import { describe, expect, it } from 'vite-plus/test'
import { createMachine, types } from 'xstate'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  bulkLedgerTokenOf,
  type StackLockManager,
  type StackRuntimeEnv,
  type StackStorage,
} from './bulk-recovery.ts'
import {
  buildSessionExecutionEnvelope,
  EXECUTION_ENVELOPE_SCHEMA_VERSION,
} from './execution-envelope.ts'
import {
  bulkLedgerScopeKey,
  createStackMutationJournalStore,
  createUniqueToken,
} from './mutation-checkpoint-journal.ts'
import type { StackSpec, TableBulkActionSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'

// Model-based & property-based verification of `StackSession` bulk execution, confirmation
// gating, Web Lock contention, foreign-ledger recovery protection, and failure-only retries.

const BATCH_ROWS = [{ ID: 'ROW-1' }, { ID: 'ROW-2' }] as const
type ReplyKind = 'success' | 'failure' | 'unknown'

interface StackModelContext {
  readonly busy: boolean
  readonly hasPendingConfirm: boolean
  readonly hasBulkIssues: boolean
  readonly hasRecoveredLedger: boolean
  readonly otherFrameLocked: boolean
  readonly batchTotal: number
  readonly batchCompleted: number
  readonly batchFailed: number
  readonly retryableFailed: number
  readonly sentCount: number
  readonly unknownIdsCount: number
  readonly unknownRetried: number
}

const INITIAL_CONTEXT: StackModelContext = {
  busy: false,
  hasPendingConfirm: false,
  hasBulkIssues: false,
  hasRecoveredLedger: false,
  otherFrameLocked: false,
  batchTotal: 0,
  batchCompleted: 0,
  batchFailed: 0,
  retryableFailed: 0,
  sentCount: 0,
  unknownIdsCount: 0,
  unknownRetried: 0,
}

const stackSessionModel = createMachine({
  id: 'stackSessionBulk',
  schemas: {
    context: types<StackModelContext>(),
    events: {
      START_BULK: types<Record<string, never>>(),
      CONFIRM_BULK: types<Record<string, never>>(),
      CANCEL_CONFIRM: types<Record<string, never>>(),
      REPLY: types<{ kind: ReplyKind }>(),
      RETRY_FAILED: types<Record<string, never>>(),
      DISMISS_ISSUES: types<Record<string, never>>(),
      TOGGLE_OTHER_LOCK: types<Record<string, never>>(),
      INJECT_FOREIGN_LEDGER: types<Record<string, never>>(),
      DISMISS_RECOVERY: types<Record<string, never>>(),
    },
  },
  context: INITIAL_CONTEXT,
  initial: 'idle',
  states: {
    idle: {
      on: {
        TOGGLE_OTHER_LOCK: ({ context }) => ({
          context: { ...context, otherFrameLocked: !context.otherFrameLocked },
        }),
        INJECT_FOREIGN_LEDGER: ({ context }) => {
          if (context.otherFrameLocked) {
            return undefined
          }
          return {
            target: 'recoveryPending' as const,
            context: { ...context, hasRecoveredLedger: true },
          }
        },
        START_BULK: ({ context }) => ({
          target: 'confirming' as const,
          context: { ...context, hasPendingConfirm: true, batchTotal: BATCH_ROWS.length },
        }),
      },
    },
    recoveryPending: {
      on: {
        DISMISS_RECOVERY: ({ context }) => ({
          target: 'idle' as const,
          context: { ...context, hasRecoveredLedger: false },
        }),
        START_BULK: ({ context }) => ({
          target: 'recoveryPending' as const,
          context: { ...context, hasPendingConfirm: false },
        }),
      },
    },
    confirming: {
      on: {
        CANCEL_CONFIRM: ({ context }) => {
          if (context.hasRecoveredLedger) {
            return {
              target: 'recoveryPending' as const,
              context: { ...context, hasPendingConfirm: false },
            }
          }
          if (context.hasBulkIssues) {
            return {
              target: 'issues' as const,
              context: { ...context, hasPendingConfirm: false },
            }
          }
          return {
            target: 'idle' as const,
            context: { ...context, hasPendingConfirm: false },
          }
        },
        CONFIRM_BULK: ({ context }) => {
          if (context.otherFrameLocked) {
            if (context.hasRecoveredLedger) {
              return {
                target: 'recoveryPending' as const,
                context: { ...context, hasPendingConfirm: false },
              }
            }
            if (context.hasBulkIssues) {
              return {
                target: 'issues' as const,
                context: { ...context, hasPendingConfirm: false },
              }
            }
            return {
              target: 'idle' as const,
              context: { ...context, hasPendingConfirm: false },
            }
          }
          if (context.hasRecoveredLedger) {
            return {
              target: 'recoveryPending' as const,
              context: { ...context, hasPendingConfirm: false, hasRecoveredLedger: true },
            }
          }
          return {
            target: 'running' as const,
            context: {
              ...context,
              busy: true,
              hasPendingConfirm: false,
              hasBulkIssues: false,
              batchCompleted: 0,
              batchFailed: 0,
              retryableFailed: 0,
              sentCount: context.sentCount + 1,
            },
          }
        },
      },
    },
    running: {
      on: {
        REPLY: ({ context, event }) => {
          if (event.kind === 'unknown') {
            return {
              target: 'stopped' as const,
              context: {
                ...context,
                busy: false,
                hasBulkIssues: true,
                hasRecoveredLedger: true,
                batchCompleted: context.batchCompleted + 1,
                retryableFailed: context.batchFailed,
                unknownIdsCount: context.unknownIdsCount + 1,
              },
            }
          }
          const nextFailed = context.batchFailed + (event.kind === 'failure' ? 1 : 0)
          const nextCompleted = context.batchCompleted + 1
          if (nextCompleted >= context.batchTotal) {
            if (nextFailed > 0) {
              return {
                target: 'issues' as const,
                context: {
                  ...context,
                  busy: false,
                  hasBulkIssues: true,
                  batchCompleted: nextCompleted,
                  batchFailed: nextFailed,
                  retryableFailed: nextFailed,
                },
              }
            }
            return {
              target: 'idle' as const,
              context: {
                ...context,
                busy: false,
                hasBulkIssues: false,
                batchCompleted: nextCompleted,
                batchFailed: 0,
                retryableFailed: 0,
              },
            }
          }
          return {
            context: {
              ...context,
              batchCompleted: nextCompleted,
              batchFailed: nextFailed,
              sentCount: context.sentCount + 1,
            },
          }
        },
      },
    },
    issues: {
      on: {
        RETRY_FAILED: ({ context }) => {
          if (context.retryableFailed === 0) {
            return undefined
          }
          return {
            target: 'confirming' as const,
            context: {
              ...context,
              hasPendingConfirm: true,
              batchTotal: context.retryableFailed,
            },
          }
        },
        DISMISS_ISSUES: ({ context }) => ({
          target: 'idle' as const,
          context: {
            ...context,
            hasBulkIssues: false,
            retryableFailed: 0,
          },
        }),
        TOGGLE_OTHER_LOCK: ({ context }) => ({
          context: { ...context, otherFrameLocked: !context.otherFrameLocked },
        }),
      },
    },
    stopped: {
      on: {
        DISMISS_ISSUES: ({ context }) => ({
          target: 'recoveryPending' as const,
          context: { ...context, hasBulkIssues: false, retryableFailed: 0 },
        }),
        DISMISS_RECOVERY: ({ context }) => {
          if (context.hasBulkIssues) {
            return {
              target: 'issues' as const,
              context: { ...context, hasRecoveredLedger: false },
            }
          }
          return {
            target: 'idle' as const,
            context: { ...context, hasRecoveredLedger: false },
          }
        },
      },
    },
  },
})

const BULK_ACTION: TableBulkActionSpec = {
  label: 'Approve selected',
  binding: 'approve',
  confirm: true,
  inputs: { ID: { $item: 'ID' } },
}

const MODEL_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'mbt-stack', title: 'Model Test Stack' },
  orchestrations: {
    approve: {
      name: 'ORCH_APPROVE',
      label: 'Approve',
      mode: 'mutation',
      inputFormat: 'inputs',
      confirmMessage: 'Approve checked rows?',
    },
  },
  initialState: { rows: [...BATCH_ROWS] },
  initialCard: 'main',
  cards: [
    {
      id: 'main',
      title: 'Main',
      blocks: [
        {
          kind: 'table',
          id: 'tbl',
          title: 'Queue',
          rowsPath: 'rows',
          columns: [{ key: 'ID', label: 'ID' }],
          bulkAction: BULK_ACTION,
        },
      ],
    },
  ],
}

function wireReply(kind: ReplyKind): unknown {
  switch (kind) {
    case 'success':
      return { jde__status: 'SUCCESS' }
    case 'failure':
      return { jde__status: 'ERROR', message: 'Rejected by JDE' }
    case 'unknown':
      return { status: 'WARNING', message: 'Unconfirmed write' }
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 240; i += 1) {
    await Promise.resolve()
  }
}

function createMemoryStorage(): StackStorage {
  const map = new Map<string, string>()
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
    removeItem: (key) => {
      map.delete(key)
    },
  }
}

function createStackSessionSut() {
  return createSut(stackSessionModel, {
    create: async () => {
      const storage = createMemoryStorage()
      let otherFrameLocked = false
      const heldLocks = new Set<string>()
      const lockTails = new Map<string, Promise<unknown>>()
      let now = 1_000
      const locks: StackLockManager = {
        async request(name, options, callback) {
          if (otherFrameLocked && name.startsWith('e1-stacks.bulk.')) {
            return callback(null)
          }
          if (options.ifAvailable === true && heldLocks.has(name)) {
            return callback(null)
          }
          const run = async () => {
            heldLocks.add(name)
            try {
              return await callback({})
            } finally {
              heldLocks.delete(name)
            }
          }
          const prev = lockTails.get(name)
          const next = prev === undefined ? run() : prev.catch(() => undefined).then(run)
          const tail = next.catch(() => undefined)
          lockTails.set(name, tail)
          try {
            return await next
          } finally {
            if (lockTails.get(name) === tail) {
              lockTails.delete(name)
            }
          }
        },
      }
      const env: StackRuntimeEnv = {
        effectMode: 'live',
        ownerId: 'frame-model',
        now: () => {
          now += 10
          return now
        },
        locks: () => locks,
        storage: () => storage,
        mutationDurability: 'accept-best-effort',
        setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
        clearTimeout: (h) => globalThis.clearTimeout(h),
      }

      let pending: { readonly id: string; readonly resolve: (val: unknown) => void } | undefined
      let sentCount = 0
      const unknownIds = new Set<string>()
      let retryActive = false
      let unknownRetried = 0

      const { client } = createFakeOrchestrationClient(({ payload }) => {
        const inputs = (payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
        const id = inputs.find((i) => i.name === 'ID')?.value ?? ''
        if (retryActive && unknownIds.has(id)) {
          unknownRetried += 1
        }
        sentCount += 1
        return new Promise((resolve) => {
          pending = { id, resolve }
        })
      })

      const session = new StackSession(() => undefined, env)
      session.sync(MODEL_SPEC, { client, user: { userId: 'MODEL_USER' } })
      await flushMicrotasks()

      return {
        events: {
          TOGGLE_OTHER_LOCK: () => {
            otherFrameLocked = !otherFrameLocked
          },
          INJECT_FOREIGN_LEDGER: async () => {
            const store = createStackMutationJournalStore(env)
            await store.claim({
              scopeKey: bulkLedgerScopeKey(MODEL_SPEC.meta.id),
              attemptId: createUniqueToken('bl-att'),
              nextRevision: createUniqueToken('bl-rev'),
              payload: {
                schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
                ownerId: 'other-frame',
                executionEnvelope: buildSessionExecutionEnvelope({
                  spec: MODEL_SPEC,
                  enterpriseOne: { client, user: { userId: 'MODEL_USER' } },
                }),
                specId: MODEL_SPEC.meta.id,
                label: 'Approve selected',
                rowKey: 'ORD-FOREIGN',
                resolvedInputs: { ORDER: 'ORD-FOREIGN' },
                total: 2,
                completed: 1,
                succeeded: 1,
                failed: 0,
              },
              stepIndex: 0,
              steps: [],
              message: 'Interrupted in another frame.',
              nowMs: env.now(),
            })
            session.startCurrentCard()
            await flushMicrotasks()
          },
          DISMISS_RECOVERY: async () => {
            now += 60_000
            const recovered = session.snapshot.recoveredBulk
            const expectedToken = recovered !== undefined ? bulkLedgerTokenOf(recovered) : undefined
            if (expectedToken !== undefined) {
              await session.acknowledgeRecoveredBulk({ verdict: 'absent', expectedToken })
            }
            await flushMicrotasks()
          },
          START_BULK: async () => {
            retryActive = false
            session.runBulkAction(BULK_ACTION, BATCH_ROWS)
            await flushMicrotasks()
          },
          CANCEL_CONFIRM: async () => {
            session.dismissConfirm()
            await flushMicrotasks()
          },
          CONFIRM_BULK: async () => {
            session.snapshot.pendingConfirm?.onConfirm()
            await flushMicrotasks()
          },
          REPLY: async ({ kind }) => {
            const current = pending
            pending = undefined
            if (current && kind === 'unknown') {
              unknownIds.add(current.id)
            }
            current?.resolve(wireReply(kind))
            await flushMicrotasks()
          },
          RETRY_FAILED: async () => {
            retryActive = true
            session.retryFailedBulkRows()
            await flushMicrotasks()
          },
          DISMISS_ISSUES: async () => {
            session.dismissBulkSummary()
            await flushMicrotasks()
          },
        },
        read: () => {
          const snap = session.snapshot
          const hasStoredLedger = storage.getItem(bulkLedgerScopeKey(MODEL_SPEC.meta.id)) !== null
          return {
            busy: snap.busy,
            hasPendingConfirm: snap.pendingConfirm !== undefined,
            hasBulkIssues: snap.bulkSummary !== undefined,
            hasRecoveredLedger: snap.recoveredBulk !== undefined || (hasStoredLedger && !snap.busy),
            otherFrameLocked,
            sentCount,
            unknownRetried,
          }
        },
        dispose: async () => {
          pending?.resolve({ jde__status: 'SUCCESS' })
          await flushMicrotasks()
        },
      }
    },
    equivalent: (model, observed) => {
      expect(observed).toEqual(model)
      return true
    },
    projectModel: (snapshot) => ({
      busy: snapshot.context.busy,
      hasPendingConfirm: snapshot.context.hasPendingConfirm,
      hasBulkIssues: snapshot.context.hasBulkIssues,
      hasRecoveredLedger: snapshot.context.hasRecoveredLedger,
      otherFrameLocked: snapshot.context.otherFrameLocked,
      sentCount: snapshot.context.sentCount,
      unknownRetried: snapshot.context.unknownRetried,
    }),
  })
}

const replyKindArb = fc.constantFrom<ReplyKind>('success', 'failure', 'unknown')

describe('StackSession model-based testing (@xstate/test + xstate v6)', () => {
  it('covers every state and edge across bulk confirm, lock contention, foreign-ledger protection, and retries', async () => {
    const { coverage, results } = await testPaths(stackSessionModel, {
      pathGenerator: 'edges',
      serializeState: (snapshot) =>
        JSON.stringify({
          value: snapshot.value,
          otherFrameLocked: snapshot.context.otherFrameLocked,
          hasRecoveredLedger: snapshot.context.hasRecoveredLedger,
          hasBulkIssues: snapshot.context.hasBulkIssues,
          batchCompleted: snapshot.context.batchCompleted,
          batchFailed: snapshot.context.batchFailed,
          retryableFailed: snapshot.context.retryableFailed,
        }),
      events: {
        START_BULK: fc.constant({}),
        CONFIRM_BULK: fc.constant({}),
        CANCEL_CONFIRM: fc.constant({}),
        REPLY: [
          { case: 'success', generate: fc.constant({ kind: 'success' as const }) },
          { case: 'failure', generate: fc.constant({ kind: 'failure' as const }) },
          { case: 'unknown', generate: fc.constant({ kind: 'unknown' as const }) },
        ],
        RETRY_FAILED: fc.constant({}),
        DISMISS_ISSUES: fc.constant({}),
        TOGGLE_OTHER_LOCK: fc.constant({}),
        INJECT_FOREIGN_LEDGER: fc.constant({}),
        DISMISS_RECOVERY: fc.constant({}),
      },
      sut: createStackSessionSut(),
      failures: true,
    })

    expect(results.length).toBeGreaterThan(0)
    assertTestCoverage(coverage, {
      stateNodes: 1,
      transitions: 1,
      unknown: 'fail',
      sutComparisons: 1,
    })
  })

  it('matches randomized bulk sequences and never auto-retries unconfirmed rows', async () => {
    const { coverage } = await propertyTest(stackSessionModel, {
      seed: 2026,
      maxCommands: 22,
      until: { stateNodes: 1, transitions: 1, unknown: 'fail' },
      batchRuns: 25,
      maxRuns: 400,
      events: {
        START_BULK: {
          generate: fc.constant({}),
          when: ({ snapshot, event }) => snapshot.can(event),
          weight: 8,
        },
        CONFIRM_BULK: {
          generate: fc.constant({}),
          when: ({ snapshot, event }) => snapshot.can(event),
          weight: 10,
        },
        CANCEL_CONFIRM: {
          generate: fc.constant({}),
          when: ({ snapshot, event }) => snapshot.can(event),
          weight: 2,
        },
        REPLY: {
          generate: fc.record({ kind: replyKindArb }),
          when: ({ snapshot, event }) => snapshot.can(event),
          weight: 10,
        },
        RETRY_FAILED: {
          generate: fc.constant({}),
          when: ({ snapshot, event }) =>
            snapshot.can(event) && snapshot.context.retryableFailed > 0,
          weight: 6,
        },
        DISMISS_ISSUES: {
          generate: fc.constant({}),
          when: ({ snapshot, event }) => snapshot.can(event),
          weight: 4,
        },
        TOGGLE_OTHER_LOCK: {
          generate: fc.constant({}),
          when: ({ snapshot, event }) => snapshot.can(event),
          weight: 2,
        },
        INJECT_FOREIGN_LEDGER: {
          generate: fc.constant({}),
          when: ({ snapshot, event }) => snapshot.can(event),
          weight: 3,
        },
        DISMISS_RECOVERY: {
          generate: fc.constant({}),
          when: ({ snapshot, event }) => snapshot.can(event),
          weight: 6,
        },
      },
      invariant: ({ snapshot }) => {
        expect(snapshot.context.unknownRetried).toBe(0)
        if (snapshot.value === 'running') {
          expect(snapshot.context.otherFrameLocked).toBe(false)
        }
      },
      sut: createStackSessionSut(),
      failures: true,
    })

    assertTestCoverage(coverage, {
      stateNodes: 1,
      transitions: 1,
      unknown: 'fail',
      sutComparisons: 1,
    })
  })
})
