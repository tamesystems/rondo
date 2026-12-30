import { describe, expect, it } from 'vite-plus/test'

import {
  AttemptConflictError,
  createKeyValueJournalStore,
  createLockManagerDispatchOwnership,
  decodeJournalRecord,
  type JournalRecord,
  type JournalStore,
} from '@tamesystems/durable-effects'
import {
  createFaultyJournalStore,
  createMemoryJournalStore,
} from '@tamesystems/durable-effects/testing'
import { OutcomeUnknownError, type OrchestrationClient } from '@tamesystems/rondo-host'

import {
  bulkLedgerTokenOf,
  mutationCheckpointTokenOf,
  readMutationCheckpointAsync,
  resolveMutationCheckpointAsync,
  type StackLockManager,
  type StackRuntimeEnv,
} from './bulk-recovery.ts'
import {
  bulkLedgerDestinationScopeKey,
  mutationCheckpointScopeKey,
  type BulkLedgerPayload,
} from './mutation-checkpoint-journal.ts'
import type { StackAction, StackSpec, TableBulkActionSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'

// Unified Multi-Frame Deterministic Simulation Testing (DST) harness for Rondo Stacks.
// Single-threaded virtual clock + seeded PRNG + shared Web Locks + `createFaultyJournalStore`
// fault injection (claim failures, kill-before-settle, clear failures) + independent remote JDE
// commit lifetime (mutations may commit remotely even after iframe unmount or lost reply) +
// freshness-drift and post-unknown reconcile races.
// Reproduce any failure deterministically with: `SEED=<n> pnpm run sim`

interface Rng {
  next(): number
  int(min: number, maxInclusive: number): number
  chance(probability: number): boolean
}

function createPrng(seed: number): Rng {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    chance: (p) => next() < p,
  }
}

interface ScheduledTimer {
  readonly id: number
  readonly dueTick: number
  readonly fn: () => void
}

class SimClock {
  #tick = 0
  #nextTimerId = 1
  #timers: ScheduledTimer[] = []

  get tick(): number {
    return this.#tick
  }

  now(): number {
    return 1_700_000_000_000 + this.#tick * 100
  }

  setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
    const id = this.#nextTimerId++
    const deltaTicks = Math.max(1, Math.ceil(ms / 100))
    this.#timers.push({ id, dueTick: this.#tick + deltaTicks, fn })
    return id as unknown as ReturnType<typeof setTimeout>
  }

  clearTimeout(handle: ReturnType<typeof setTimeout>): void {
    const id = handle as unknown as number
    this.#timers = this.#timers.filter((timer) => timer.id !== id)
  }

  advanceOneTick(): void {
    this.#tick += 1
    const due = this.#timers.filter((t) => t.dueTick <= this.#tick)
    this.#timers = this.#timers.filter((t) => t.dueTick > this.#tick)
    for (const timer of due) {
      timer.fn()
    }
  }
}

/**
 * Shared durable backing store modeling persistent browser storage (IndexedDB / SQLite)
 * accessed by multiple independent iframe JS realms, each wrapped with `createFaultyJournalStore`.
 */
class SimDurableJournalCluster {
  readonly #rawEntries = new Map<string, string>()
  readonly #rawDataEntries = new Map<string, string>()
  readonly #chains = new Map<string, Promise<unknown>>()

  #serialize<T>(scopeKey: string, work: () => Promise<T>): Promise<T> {
    const prev = this.#chains.get(scopeKey) ?? Promise.resolve()
    const next = prev.then(work)
    const settled = next.then(
      () => undefined,
      () => undefined,
    )
    this.#chains.set(scopeKey, settled)
    return next.finally(() => {
      if (this.#chains.get(scopeKey) === settled) {
        this.#chains.delete(scopeKey)
      }
    })
  }

  snapshotRecord<Payload = unknown>(scopeKey: string): JournalRecord<Payload, unknown> | null {
    const raw = this.#rawEntries.get(scopeKey)
    return raw === undefined ? null : decodeJournalRecord<Payload, unknown>(scopeKey, raw)
  }

  /** Creates an isolated per-frame `JournalStore` handle sharing the same persistent raw entries. */
  createFrameBaseStore(locks: StackLockManager): JournalStore {
    const runOp = <T>(
      scopeKey: string,
      fn: (store: ReturnType<typeof createMemoryJournalStore>) => Promise<T>,
    ): Promise<T> =>
      this.#serialize(scopeKey, async () => {
        const scratch = createMemoryJournalStore()
        const before = this.#rawEntries.get(scopeKey)
        if (before !== undefined) {
          scratch.seedRawRecord(scopeKey, before)
        }
        const result = await fn(scratch)
        const after = scratch.snapshotRaw(scopeKey)
        if (after === undefined) {
          this.#rawEntries.delete(scopeKey)
        } else {
          this.#rawEntries.set(scopeKey, after)
        }
        return result
      })
    const runDataOp = <T>(
      key: string,
      fn: (store: ReturnType<typeof createMemoryJournalStore>) => Promise<T>,
    ): Promise<T> =>
      this.#serialize(`d/${key}`, async () => {
        const scratch = createMemoryJournalStore()
        const before = this.#rawDataEntries.get(key)
        if (before !== undefined) {
          scratch.seedRawData(key, before)
        }
        const result = await fn(scratch)
        const after = scratch.snapshotRawData(key)
        if (after === undefined) {
          this.#rawDataEntries.delete(key)
        } else {
          this.#rawDataEntries.set(key, after)
        }
        return result
      })
    const buildListSnapshot = (prefix: string) => {
      const snapshot = createMemoryJournalStore({ durability: 'strict' })
      for (const [k, raw] of this.#rawEntries.entries()) {
        if (k.startsWith(prefix)) {
          snapshot.seedRawRecord(k, raw)
        }
      }
      return snapshot
    }
    const buildDataListSnapshot = (prefix: string) => {
      const snapshot = createMemoryJournalStore({ durability: 'strict' })
      for (const [k, raw] of this.#rawDataEntries.entries()) {
        if (k.startsWith(prefix)) {
          snapshot.seedRawData(k, raw)
        }
      }
      return snapshot
    }
    return {
      durability: 'strict',
      ownership: createLockManagerDispatchOwnership({
        locks: () => locks,
        lockPrefix: 'sim-own:',
      }),
      data: {
        getData: (key) => runDataOp(key, (s) => s.data.getData(key)),
        listData: async (prefix = '') => buildDataListSnapshot(prefix).data.listData(prefix),
        putData: (key, value, options) =>
          runDataOp(key, (s) => s.data.putData(key, value, options)),
        deleteData: (key, options) => runDataOp(key, (s) => s.data.deleteData(key, options)),
      },
      read: (scopeKey) => runOp(scopeKey, (s) => s.read(scopeKey)),
      list: async (prefix = '') => buildListSnapshot(prefix).list(prefix),
      claim: (request) => runOp(request.scopeKey, (s) => s.claim(request)),
      settle: (request) => runOp(request.scopeKey, (s) => s.settle(request)),
      clear: (scopeKey, expectedRevision, clearOptions) =>
        runOp(scopeKey, (s) => s.clear(scopeKey, expectedRevision, clearOptions)),
    }
  }
}

interface HeldLock {
  readonly ownerId: string
  readonly release: () => void
}

class SimLockHub {
  readonly #held = new Map<string, HeldLock>()
  readonly #waiters = new Map<
    string,
    Array<{ readonly ownerId: string; readonly wake: () => void }>
  >()
  readonly #deadOwners = new Set<string>()

  get heldCount(): number {
    return this.#held.size
  }

  #notifyNext(name: string): void {
    const queue = this.#waiters.get(name)
    if (!queue) {
      return
    }
    while (queue.length > 0) {
      const next = queue.shift()!
      if (!this.#deadOwners.has(next.ownerId)) {
        if (queue.length === 0) {
          this.#waiters.delete(name)
        }
        next.wake()
        return
      }
    }
    this.#waiters.delete(name)
  }

  createForOwner(ownerId: string): StackLockManager {
    return {
      request: async <T>(
        name: string,
        optionsOrCallback:
          | { readonly ifAvailable?: boolean | undefined; readonly mode?: 'exclusive' }
          | ((lock: object | null) => Promise<T> | T),
        maybeCallback?: (lock: object | null) => Promise<T> | T,
      ): Promise<T> => {
        const options = typeof optionsOrCallback === 'function' ? {} : optionsOrCallback
        const callback =
          typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback!
        while (this.#held.has(name)) {
          if (this.#deadOwners.has(ownerId)) {
            throw new Error(`Owner ${ownerId} unmounted while waiting for lock ${name}`)
          }
          if (options.ifAvailable === true) {
            return callback(null)
          }
          await new Promise<void>((resolve) => {
            const queue = this.#waiters.get(name) ?? []
            queue.push({ ownerId, wake: resolve })
            this.#waiters.set(name, queue)
          })
        }
        if (this.#deadOwners.has(ownerId)) {
          throw new Error(`Owner ${ownerId} unmounted before acquiring lock ${name}`)
        }
        let released = false
        const release = () => {
          if (!released && this.#held.get(name)?.ownerId === ownerId) {
            released = true
            this.#held.delete(name)
            this.#notifyNext(name)
          }
        }
        this.#held.set(name, { ownerId, release })
        try {
          return await callback({ name })
        } finally {
          release()
        }
      },
    }
  }

  /** Simulates abrupt EnterpriseOne iframe unmount: Web Locks auto-release immediately. */
  releaseAllForOwner(ownerId: string): void {
    this.#deadOwners.add(ownerId)
    for (const [name, queue] of this.#waiters.entries()) {
      const remaining = queue.filter((w) => w.ownerId !== ownerId)
      if (remaining.length === 0) {
        this.#waiters.delete(name)
      } else {
        this.#waiters.set(name, remaining)
      }
    }
    for (const [, lock] of this.#held.entries()) {
      if (lock.ownerId === ownerId) {
        lock.release()
      }
    }
  }
}

/** Authoritative simulated remote JD Edwards state with independent commit lifetime. */
class SimRemoteJde {
  orderStatus = 'OPEN'
  orderVersion = 1
  committedBulkCalls = 0
  committedSingleUpdates = 0
  remoteCommitsAfterUnmount = 0
  remoteDriftEvents = 0

  readOrderRows(): readonly Readonly<Record<string, unknown>>[] {
    return [{ ID: 'O1', STATUS: this.orderStatus, VERSION: String(this.orderVersion) }]
  }

  commitSingleUpdate(nextStatus: string): void {
    this.orderStatus = nextStatus
    this.orderVersion += 1
    this.committedSingleUpdates += 1
  }

  driftOrder(): void {
    this.orderVersion += 1
    this.remoteDriftEvents += 1
  }
}

interface InFlightCall {
  readonly id: number
  readonly ownerId: string
  readonly orchestration: string
  readonly rowId: string
  readonly targetStatus: string
  readonly dueTick: number
  readonly resolve: (value: unknown) => void
  readonly reject: (err: Error) => void
}

const BULK_SPEC_ACTION: TableBulkActionSpec = {
  label: 'Approve batch',
  binding: 'approve',
  confirm: true,
  inputs: { ID: { $item: 'ID' } },
}

const SIM_STACK: StackSpec = {
  version: 1,
  meta: { id: 'sim-stack', title: 'Simulation Stack' },
  orchestrations: {
    lookup: {
      name: 'ORCH_LOOKUP',
      label: 'Load rows',
      mode: 'query',
      inputFormat: 'inputs',
    },
    readOrder: {
      name: 'ORCH_READ_ORDER',
      label: 'Read order',
      mode: 'query',
      inputFormat: 'inputs',
      resultPath: 'rows',
    },
    updateOrder: {
      name: 'ORCH_UPDATE_ORDER',
      label: 'Update order',
      mode: 'mutation',
      inputFormat: 'inputs',
      reconcileBinding: {
        bindingKey: 'readOrder',
        inputs: {},
        targetStateKey: 'orders',
        baselineRowsPath: 'orders',
        match: {
          keys: ['ID'],
          expect: [{ field: 'STATUS', mode: 'eq' }],
        },
      },
    },
    approve: {
      name: 'ORCH_APPROVE',
      label: 'Approve row',
      mode: 'mutation',
      inputFormat: 'inputs',
      confirmMessage: 'Approve selected rows?',
    },
  },
  initialState: {
    rows: [{ ID: 'R1' }, { ID: 'R2' }, { ID: 'R3' }],
    orders: [{ ID: 'O1', STATUS: 'OPEN', VERSION: '1' }],
    targetStatus: 'APPROVED',
    queryMarker: 'initial',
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
          bulkAction: BULK_SPEC_ACTION,
        },
      ],
    },
  ],
}

const OTHER_STACK: StackSpec = {
  version: 1,
  meta: { id: 'other-stack', title: 'Other Stack' },
  orchestrations: {},
  initialState: { queryMarker: 'other-clean' },
  initialCard: 'home',
  cards: [{ id: 'home', title: 'Home', blocks: [] }],
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 24; i += 1) {
    await Promise.resolve()
  }
}

interface SimFrame {
  ownerId: string
  alive: boolean
  activeSpec: StackSpec
  retryActive: boolean
  session: StackSession
  client: OrchestrationClient
  env: StackRuntimeEnv
  readonly unknownRows: Set<string>
  lastReadOrderStatus: string | undefined
  freshnessPendingDispatches: number
}

export interface SimulationReport {
  readonly seed: number
  readonly ticks: number
  readonly bulkDispatched: number
  readonly singleDispatched: number
  readonly retriesTriggered: number
  readonly recoveriesDismissed: number
  readonly unmounts: number
  readonly claimFaults: number
  readonly settleFaults: number
  readonly remoteCommitsAfterUnmount: number
  readonly freshnessBlocks: number
  readonly reconcileChecks: number
  readonly reconcileAcks: number
  readonly staleReconcileRejects: number
  readonly liveReconcileRejects: number
}

interface FaultBudget {
  enabled: boolean
  claimFaults: number
  settleFaults: number
}

function makeClientForFrame(options: {
  readonly frame: SimFrame
  readonly clock: SimClock
  readonly rng: Rng
  readonly queue: InFlightCall[]
  readonly nextCallId: () => number
  readonly onBulkDispatch: (frame: SimFrame, rowId: string) => void
  readonly onSingleDispatch: (frame: SimFrame, targetStatus: string) => void
}): OrchestrationClient {
  return {
    invoke: (orchestration, payload) => {
      const inputs = (payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
      const rowId = inputs.find((i) => i.name === 'ID')?.value ?? ''
      const targetStatus = inputs.find((i) => i.name === 'STATUS')?.value ?? 'APPROVED'
      if (orchestration === 'ORCH_APPROVE') {
        options.onBulkDispatch(options.frame, rowId)
      } else if (orchestration === 'ORCH_UPDATE_ORDER') {
        options.onSingleDispatch(options.frame, targetStatus)
      }
      const latency = options.rng.int(1, 4)
      return new Promise((resolve, reject) => {
        options.queue.push({
          id: options.nextCallId(),
          ownerId: options.frame.ownerId,
          orchestration,
          rowId,
          targetStatus,
          dueTick: options.clock.tick + latency,
          resolve,
          reject,
        })
      })
    },
  }
}

function deliverMutationCall(options: {
  readonly call: InFlightCall
  readonly frame: SimFrame | undefined
  readonly rng: Rng
  readonly remoteJde: SimRemoteJde
}): void {
  const { call, frame, rng, remoteJde } = options
  // Step 1: Remote JDE executes independently of iframe survival.
  const remoteCommitted = rng.chance(0.7)
  if (remoteCommitted) {
    if (call.orchestration === 'ORCH_UPDATE_ORDER') {
      remoteJde.commitSingleUpdate(call.targetStatus)
    } else {
      remoteJde.committedBulkCalls += 1
    }
  }
  // Step 2: Reply delivery fails if iframe unmounted (remote commit already happened!).
  if (frame === undefined || !frame.alive) {
    if (remoteCommitted) {
      remoteJde.remoteCommitsAfterUnmount += 1
    }
    return
  }
  const replyRoll = rng.next()
  if (remoteCommitted) {
    if (replyRoll < 0.65) {
      call.resolve({ jde__status: 'SUCCESS' })
    } else if (replyRoll < 0.82) {
      frame.unknownRows.add(call.rowId)
      call.resolve({ status: 'WARNING', message: 'Unconfirmed JDE warning after remote commit' })
    } else {
      frame.unknownRows.add(call.rowId)
      call.reject(new OutcomeUnknownError('Simulated AIS timeout after remote commit'))
    }
    return
  }
  if (replyRoll < 0.78) {
    call.resolve({ jde__status: 'ERROR', message: 'JDE validation error' })
  } else {
    frame.unknownRows.add(call.rowId)
    call.reject(new OutcomeUnknownError('Simulated AIS timeout before commit'))
  }
}

function deliverDueCalls(options: {
  readonly tick: number
  readonly rng: Rng
  readonly queue: InFlightCall[]
  readonly frames: readonly SimFrame[]
  readonly remoteJde: SimRemoteJde
}): void {
  const ready = options.queue.filter((c) => c.dueTick <= options.tick)
  for (const call of ready) {
    const idx = options.queue.indexOf(call)
    if (idx >= 0) {
      options.queue.splice(idx, 1)
    }
    const frame = options.frames.find((f) => f.ownerId === call.ownerId)
    if (call.orchestration === 'ORCH_APPROVE' || call.orchestration === 'ORCH_UPDATE_ORDER') {
      deliverMutationCall({ call, frame, rng: options.rng, remoteJde: options.remoteJde })
      continue
    }
    if (frame === undefined || !frame.alive) {
      continue
    }
    if (call.orchestration === 'ORCH_LOOKUP') {
      call.resolve({ jde__status: 'SUCCESS', marker: 'from-sim-stack' })
    } else if (call.orchestration === 'ORCH_READ_ORDER') {
      const rows = options.remoteJde.readOrderRows()
      const status = rows[0]?.STATUS
      frame.lastReadOrderStatus = typeof status === 'string' ? status : ''
      call.resolve({ jde__status: 'SUCCESS', rows })
    }
  }
}

function assertTickInvariants(options: {
  readonly seed: number
  readonly tick: number
  readonly frames: readonly SimFrame[]
  readonly queue: readonly InFlightCall[]
}): void {
  const { seed, tick, frames, queue } = options
  const aliveOwners = new Set(frames.filter((f) => f.alive).map((f) => f.ownerId))
  // Invariant 1: Never more than 1 alive frame with an active in-flight bulk mutation.
  const bulkOwners = new Set(
    queue
      .filter((c) => c.orchestration === 'ORCH_APPROVE' && aliveOwners.has(c.ownerId))
      .map((c) => c.ownerId),
  )
  expect(
    bulkOwners.size,
    `[SEED=${seed} tick=${tick}] Concurrent bulk mutations across frames: ${[...bulkOwners].join(', ')}`,
  ).toBeLessThanOrEqual(1)
  // Invariant 4: Never more than 1 alive frame with an active in-flight single mutation on sim-stack.
  const singleOwners = new Set(
    queue
      .filter((c) => c.orchestration === 'ORCH_UPDATE_ORDER' && aliveOwners.has(c.ownerId))
      .map((c) => c.ownerId),
  )
  expect(
    singleOwners.size,
    `[SEED=${seed} tick=${tick}] Concurrent single mutations across frames: ${[...singleOwners].join(', ')}`,
  ).toBeLessThanOrEqual(1)
  // Invariant 5: Stale reply from sim-stack must never pollute other-stack state.
  for (const frame of frames) {
    if (frame.activeSpec.meta.id === OTHER_STACK.meta.id) {
      expect(
        frame.session.snapshot.state.queryMarker,
        `[SEED=${seed} tick=${tick}] Stale reply polluted other-stack state`,
      ).toBe('other-clean')
    }
  }
}

function createFrame(options: {
  readonly ownerId: string
  readonly clock: SimClock
  readonly cluster: SimDurableJournalCluster
  readonly faults: FaultBudget
  readonly locks: SimLockHub
  readonly rng: Rng
  readonly queue: InFlightCall[]
  readonly nextCallId: () => number
  readonly onBulkDispatch: (frame: SimFrame, rowId: string) => void
  readonly onSingleDispatch: (frame: SimFrame, targetStatus: string) => void
}): SimFrame {
  const ownerLocks = options.locks.createForOwner(options.ownerId)
  const baseStore = options.cluster.createFrameBaseStore(ownerLocks)
  const journalStore = createFaultyJournalStore(baseStore, {
    failClaim: () => {
      if (options.faults.enabled && options.rng.chance(0.05)) {
        options.faults.claimFaults += 1
        return true
      }
      return false
    },
    killBeforeSettle: () => {
      if (options.faults.enabled && options.rng.chance(0.05)) {
        options.faults.settleFaults += 1
        return true
      }
      return false
    },
  })
  const env: StackRuntimeEnv = {
    effectMode: 'live',
    ownerId: options.ownerId,
    now: () => options.clock.now(),
    locks: () => options.locks.createForOwner(options.ownerId),
    storage: () => undefined,
    journalStore,
    mutationDurability: 'strict',
    setTimeout: (fn, ms) => options.clock.setTimeout(fn, ms),
    clearTimeout: (h) => options.clock.clearTimeout(h),
  }
  const frame: SimFrame = {
    ownerId: options.ownerId,
    alive: true,
    activeSpec: SIM_STACK,
    retryActive: false,
    env,
    session: new StackSession(() => undefined, env),
    client: undefined as unknown as OrchestrationClient,
    unknownRows: new Set(),
    lastReadOrderStatus: undefined,
    freshnessPendingDispatches: 0,
  }
  const client = makeClientForFrame({
    frame,
    clock: options.clock,
    rng: options.rng,
    queue: options.queue,
    nextCallId: options.nextCallId,
    onBulkDispatch: options.onBulkDispatch,
    onSingleDispatch: options.onSingleDispatch,
  })
  frame.client = client
  frame.session.sync(SIM_STACK, { client, user: { userId: 'SIM_USER' } })
  frame.session.startCurrentCard()
  return frame
}

interface StepCounters {
  retriesTriggered: number
  recoveriesDismissed: number
  freshnessBlocks: number
  reconcileChecks: number
  reconcileAcks: number
  staleReconcileRejects: number
  liveReconcileRejects: number
}

function triggerFreshnessGuardedSingleUpdate(
  frame: SimFrame,
  remoteJde: SimRemoteJde,
  rng: Rng,
  counters: StepCounters,
): void {
  const nextStatus = remoteJde.orderStatus === 'OPEN' ? 'APPROVED' : 'OPEN'
  frame.session.setState('targetStatus', nextStatus)
  // Randomly introduce background remote drift before freshness check runs!
  if (rng.chance(0.4)) {
    remoteJde.driftOrder()
  }
  const actions: readonly StackAction[] = [
    {
      type: 'freshnessCheck',
      binding: 'readOrder',
      inputs: {},
      stagedRowsPath: 'orders',
      keys: ['ID'],
      expect: [{ field: 'VERSION', mode: 'eq' }],
      targetStateKey: 'orders',
    },
    {
      type: 'callOrchestration',
      binding: 'updateOrder',
      inputs: { ID: 'O1', STATUS: '{{state.targetStatus}}' },
    },
  ]
  const dispatchesBefore = frame.freshnessPendingDispatches
  void frame.session.runActions(actions).then((outcome) => {
    if (
      outcome === 'halted' &&
      frame.session.snapshot.notice?.headline.includes('Live data changed')
    ) {
      expect(
        frame.freshnessPendingDispatches,
        'Freshness-drift halt must prevent the subsequent updateOrder mutation from dispatching!',
      ).toBe(dispatchesBefore)
      counters.freshnessBlocks += 1
      // Sync local staged snapshot to latest remote version for future ticks.
      frame.session.setState('orders', remoteJde.readOrderRows())
    }
  })
}

function resolveSimReconcileVerdict(
  verdict: 'confirmed' | 'absent' | 'ambiguous' | undefined,
  lastReadOrderStatus: string | undefined,
  attemptedStatus: string,
): 'confirmed' | 'absent' {
  if (verdict === 'confirmed' || verdict === 'absent') {
    return verdict
  }
  return lastReadOrderStatus === attemptedStatus ? 'confirmed' : 'absent'
}

function assertSimReconcileVerdictConsistency(
  frame: SimFrame,
  verdict: 'confirmed' | 'absent' | 'ambiguous' | undefined,
  attemptedStatus: string,
): void {
  if (frame.lastReadOrderStatus === undefined || attemptedStatus === '') {
    return
  }
  if (verdict === 'confirmed') {
    expect(
      frame.lastReadOrderStatus,
      'Reconcile verdict confirmed must match observed live JDE order status!',
    ).toBe(attemptedStatus)
  } else if (verdict === 'absent') {
    expect(
      frame.lastReadOrderStatus,
      'Reconcile verdict absent must never occur when live JDE already reflects attempted status!',
    ).not.toBe(attemptedStatus)
  }
}

function triggerPostUnknownReconcileRace(frame: SimFrame, rng: Rng, counters: StepCounters): void {
  const pending = frame.session.snapshot.pendingReconcile
  if (pending === undefined) {
    return
  }
  const roll = rng.next()
  if (roll < 0.3) {
    // Stale token reconcile race: must be rejected and keep checkpoint intact!
    void frame.session
      .acknowledgeReconcile({
        verdict: 'absent',
        expectedToken: {
          scopeKey: pending.scopeKey ?? mutationCheckpointScopeKey(SIM_STACK.meta.id),
          attemptId: 'stale-attempt-id',
          revision: 'stale-revision',
        },
      })
      .then((ok) => {
        expect(ok).toBe(false)
        counters.staleReconcileRejects += 1
      })
    return
  }
  if (frame.session.snapshot.reconcileCheck.phase === 'unchecked') {
    counters.reconcileChecks += 1
    void frame.session.checkPendingReconcile()
    return
  }
  if (frame.session.snapshot.reconcileCheck.phase !== 'checked') {
    return
  }
  const verdict = frame.session.snapshot.reconcileCheck.verdict
  const rawAttempted = pending.resolvedInputs?.STATUS
  const attemptedStatus = typeof rawAttempted === 'string' ? rawAttempted : ''
  assertSimReconcileVerdictConsistency(frame, verdict, attemptedStatus)
  const token = mutationCheckpointTokenOf(pending)
  if (token === undefined) {
    return
  }
  void frame.session
    .acknowledgeReconcile({
      verdict: resolveSimReconcileVerdict(verdict, frame.lastReadOrderStatus, attemptedStatus),
      expectedToken: token,
      expectedEnvelope: frame.session.snapshot.executionEnvelope,
    })
    .then((ok) => {
      if (ok) {
        counters.reconcileAcks += 1
      }
    })
}

function triggerLiveInFlightReconcileProbe(
  frame: SimFrame,
  queue: readonly InFlightCall[],
  counters: StepCounters,
): void {
  const hasLiveSingle = queue.some(
    (c) => c.orchestration === 'ORCH_UPDATE_ORDER' && c.ownerId === frame.ownerId,
  )
  if (!hasLiveSingle) {
    return
  }
  void readMutationCheckpointAsync(SIM_STACK.meta.id, frame.env).then((cp) => {
    if (cp === undefined || cp.status !== 'pending') {
      return
    }
    return resolveMutationCheckpointAsync({
      checkpoint: cp,
      currentEnvelope: frame.session.snapshot.executionEnvelope!,
      verdict: 'confirmed',
      env: frame.env,
    }).then(
      () => {
        // Only possible if dispatch finished between read and resolve.
      },
      (err: unknown) => {
        if (err instanceof AttemptConflictError) {
          counters.liveReconcileRejects += 1
        }
      },
    )
  })
}

function stepIdleSimAction(options: {
  readonly action: number
  readonly frame: SimFrame
  readonly rng: Rng
  readonly remoteJde: SimRemoteJde
  readonly counters: StepCounters
}): void {
  const { action, frame, rng, remoteJde, counters } = options
  const snap = frame.session.snapshot
  if (snap.busy || frame.activeSpec.meta.id !== SIM_STACK.meta.id) {
    return
  }
  if (action <= 2) {
    frame.retryActive = false
    const allRows = SIM_STACK.initialState.rows as readonly Readonly<Record<string, unknown>>[]
    frame.session.runBulkAction(BULK_SPEC_ACTION, allRows.slice(0, rng.int(1, 3)))
  } else if (action === 3 && (snap.bulkSummary?.failed ?? 0) > 0) {
    frame.retryActive = true
    counters.retriesTriggered += 1
    frame.session.retryFailedBulkRows()
  } else if (action === 6) {
    void frame.session.runActions([
      { type: 'callOrchestration', binding: 'lookup', inputs: {}, targetStateKey: 'queryMarker' },
    ])
  } else if (action === 7 || action === 8 || action === 11) {
    triggerFreshnessGuardedSingleUpdate(frame, remoteJde, rng, counters)
  }
}

function handleLifecycleOrDismissAction(options: {
  readonly action: number
  readonly frame: SimFrame
  readonly locks: SimLockHub
  readonly counters: StepCounters
  readonly remount: () => void
}): boolean {
  const { action, frame, locks, counters, remount } = options
  const snap = frame.session.snapshot
  if (action === 4 && snap.recoveredBulk !== undefined) {
    const expectedToken = bulkLedgerTokenOf(snap.recoveredBulk)
    if (expectedToken !== undefined) {
      counters.recoveriesDismissed += 1
      void frame.session.acknowledgeRecoveredBulk({ verdict: 'absent', expectedToken })
      return true
    }
  }
  if (action === 5 && snap.bulkSummary !== undefined) {
    frame.session.dismissBulkSummary()
    return true
  }
  if (action === 9) {
    const nextSpec = frame.activeSpec.meta.id === SIM_STACK.meta.id ? OTHER_STACK : SIM_STACK
    frame.activeSpec = nextSpec
    frame.retryActive = false
    if (frame.session.sync(nextSpec, { client: frame.client, user: { userId: 'SIM_USER' } })) {
      frame.session.startCurrentCard()
    }
    return true
  }
  if (action === 10) {
    frame.alive = false
    locks.releaseAllForOwner(frame.ownerId)
    remount()
    return true
  }
  return false
}

function stepRandomOperatorAction(options: {
  readonly frame: SimFrame
  readonly rng: Rng
  readonly locks: SimLockHub
  readonly queue: readonly InFlightCall[]
  readonly remoteJde: SimRemoteJde
  readonly counters: StepCounters
  readonly remount: () => void
}): void {
  const { frame, rng, locks, queue, remoteJde, counters, remount } = options
  const snap = frame.session.snapshot
  if (snap.pendingConfirm !== undefined) {
    if (rng.chance(0.8)) {
      snap.pendingConfirm.onConfirm()
    } else {
      frame.session.dismissConfirm()
    }
    return
  }
  if (rng.chance(0.25)) {
    triggerLiveInFlightReconcileProbe(frame, queue, counters)
  }
  const onSimStack = frame.activeSpec.meta.id === SIM_STACK.meta.id
  if (onSimStack && snap.pendingReconcile !== undefined && rng.chance(0.65)) {
    triggerPostUnknownReconcileRace(frame, rng, counters)
    return
  }
  const action = rng.int(0, 11)
  if (handleLifecycleOrDismissAction({ action, frame, locks, counters, remount })) {
    return
  }
  stepIdleSimAction({ action, frame, rng, remoteJde, counters })
}

/** Runs one complete deterministic multi-frame simulation under a reproducible PRNG seed. */
export async function runStackSimulation(seed: number, ticks = 45): Promise<SimulationReport> {
  const rng = createPrng(seed)
  const clock = new SimClock()
  const cluster = new SimDurableJournalCluster()
  const faults: FaultBudget = { enabled: true, claimFaults: 0, settleFaults: 0 }
  const locks = new SimLockHub()
  const remoteJde = new SimRemoteJde()
  const queue: InFlightCall[] = []
  let callSeq = 1
  let bulkDispatched = 0
  let singleDispatched = 0
  let unmounts = 0
  let frameRev = 0
  const counters: StepCounters = {
    retriesTriggered: 0,
    recoveriesDismissed: 0,
    freshnessBlocks: 0,
    reconcileChecks: 0,
    reconcileAcks: 0,
    staleReconcileRejects: 0,
    liveReconcileRejects: 0,
  }

  const onBulkDispatch = (frame: SimFrame, rowId: string) => {
    bulkDispatched += 1
    // Invariant 2: Never auto-retry an unconfirmed row via retryFailedBulkRows.
    expect(
      frame.retryActive && frame.unknownRows.has(rowId),
      `[SEED=${seed} tick=${clock.tick}] Unconfirmed row "${rowId}" was auto-retried by ${frame.ownerId}!`,
    ).toBe(false)
    // Invariant 3: Authoritative durable journal must hold a pending claim for THIS frame.
    const record = cluster.snapshotRecord<BulkLedgerPayload>(
      bulkLedgerDestinationScopeKey(SIM_STACK.meta.id, {
        environment: 'UNKNOWN',
        userId: 'SIM_USER',
        targetIdentity: 'default',
      }),
    )
    expect(
      record !== null && record.status === 'pending' && record.payload.ownerId === frame.ownerId,
      `[SEED=${seed} tick=${clock.tick}] Bulk row dispatched without active pending durable claim for ${frame.ownerId} (saw ${record?.status ?? 'none'})!`,
    ).toBe(true)
  }

  const onSingleDispatch = (frame: SimFrame, _targetStatus: string) => {
    singleDispatched += 1
    frame.freshnessPendingDispatches += 1
    // Invariant 4b: Single mutation must always hold a committed pending durable checkpoint.
    const record = cluster.snapshotRecord(mutationCheckpointScopeKey(SIM_STACK.meta.id))
    expect(
      record !== null && record.status === 'pending',
      `[SEED=${seed} tick=${clock.tick}] Single mutation dispatched by ${frame.ownerId} without committed pending checkpoint (saw ${record?.status ?? 'none'})!`,
    ).toBe(true)
  }

  const spawn = (slot: 'A' | 'B') =>
    createFrame({
      ownerId: `frame-${slot}-${++frameRev}`,
      clock,
      cluster,
      faults,
      locks,
      rng,
      queue,
      nextCallId: () => callSeq++,
      onBulkDispatch,
      onSingleDispatch,
    })

  const frames: [SimFrame, SimFrame] = [spawn('A'), spawn('B')]
  await flushMicrotasks()

  for (let step = 0; step < ticks; step += 1) {
    const slotIdx = rng.int(0, 1) as 0 | 1
    const slotName = slotIdx === 0 ? 'A' : 'B'
    stepRandomOperatorAction({
      frame: frames[slotIdx],
      rng,
      locks,
      queue,
      remoteJde,
      counters,
      remount: () => {
        unmounts += 1
        frames[slotIdx] = spawn(slotName)
      },
    })
    await flushMicrotasks()

    clock.advanceOneTick()
    deliverDueCalls({ tick: clock.tick, rng, queue, frames, remoteJde })
    await flushMicrotasks()

    assertTickInvariants({ seed, tick: clock.tick, frames, queue })
  }

  // Drain all remaining virtual ticks & network replies cleanly -> Invariant 8 (Eventual quiescence).
  faults.enabled = false
  for (let drain = 0; drain < 30; drain += 1) {
    clock.advanceOneTick()
    deliverDueCalls({ tick: clock.tick, rng, queue, frames, remoteJde })
    await flushMicrotasks()
  }
  for (const frame of frames) {
    expect(
      frame.session.snapshot.busy,
      `[SEED=${seed}] Frame ${frame.ownerId} stuck in busy=true after drain!`,
    ).toBe(false)
  }
  expect(locks.heldCount, `[SEED=${seed}] Leaked Web Lock(s) after drain!`).toBe(0)

  return {
    seed,
    ticks,
    bulkDispatched,
    singleDispatched,
    retriesTriggered: counters.retriesTriggered,
    recoveriesDismissed: counters.recoveriesDismissed,
    unmounts,
    claimFaults: faults.claimFaults,
    settleFaults: faults.settleFaults,
    remoteCommitsAfterUnmount: remoteJde.remoteCommitsAfterUnmount,
    freshnessBlocks: counters.freshnessBlocks,
    reconcileChecks: counters.reconcileChecks,
    reconcileAcks: counters.reconcileAcks,
    staleReconcileRejects: counters.staleReconcileRejects,
    liveReconcileRejects: counters.liveReconcileRejects,
  }
}

describe('StackSession unified multi-frame DST (createFaultyJournalStore + independent remote lifetime)', () => {
  it('upholds durable claim, concurrency, freshness-drift, reconcile-race, and quiescence invariants across seeded runs', async () => {
    const singleSeed = process.env.SEED ? Number.parseInt(process.env.SEED, 10) : undefined
    const runs = process.env.RUNS ? Number.parseInt(process.env.RUNS, 10) : 150
    const seeds =
      singleSeed !== undefined && Number.isInteger(singleSeed)
        ? [singleSeed]
        : Array.from({ length: runs }, (_, i) => 10_000 + i)

    let totalBulk = 0
    let totalSingle = 0
    let totalRetries = 0
    let totalRecoveries = 0
    let totalUnmounts = 0
    let totalClaimFaults = 0
    let totalSettleFaults = 0
    let totalRemoteCommitsAfterUnmount = 0
    let totalFreshnessBlocks = 0
    let totalReconcileChecks = 0
    let totalReconcileAcks = 0
    let totalStaleReconcileRejects = 0
    let totalLiveReconcileRejects = 0

    for (const seed of seeds) {
      const report = await runStackSimulation(seed, 45)
      totalBulk += report.bulkDispatched
      totalSingle += report.singleDispatched
      totalRetries += report.retriesTriggered
      totalRecoveries += report.recoveriesDismissed
      totalUnmounts += report.unmounts
      totalClaimFaults += report.claimFaults
      totalSettleFaults += report.settleFaults
      totalRemoteCommitsAfterUnmount += report.remoteCommitsAfterUnmount
      totalFreshnessBlocks += report.freshnessBlocks
      totalReconcileChecks += report.reconcileChecks
      totalReconcileAcks += report.reconcileAcks
      totalStaleReconcileRejects += report.staleReconcileRejects
      totalLiveReconcileRejects += report.liveReconcileRejects
    }

    // Positive controls: prove the simulation actually exercised every fault and race class.
    if (seeds.length >= 20) {
      expect(totalBulk).toBeGreaterThan(50)
      expect(totalSingle).toBeGreaterThan(30)
      expect(totalUnmounts).toBeGreaterThan(50)
      expect(totalRetries).toBeGreaterThan(0)
      expect(totalRecoveries).toBeGreaterThan(0)
      expect(totalClaimFaults).toBeGreaterThan(0)
      expect(totalSettleFaults).toBeGreaterThan(0)
      expect(totalRemoteCommitsAfterUnmount).toBeGreaterThan(0)
      expect(totalFreshnessBlocks).toBeGreaterThan(0)
      expect(totalReconcileChecks).toBeGreaterThan(0)
      expect(totalReconcileAcks).toBeGreaterThan(0)
      expect(totalStaleReconcileRejects).toBeGreaterThan(0)
      expect(totalLiveReconcileRejects).toBeGreaterThan(0)
    }
  })

  it('fails closed on Gateway HTTP 409 lock denials across seeded multi-station contention with zero double dispatches', async () => {
    const seeds = Array.from({ length: 30 }, (_, i) => 40_900 + i)
    let totalLockDenials = 0
    let totalDispatches = 0
    let totalCleanCompletions = 0

    for (const seed of seeds) {
      const rng = createPrng(seed)
      const sharedKv = new Map<string, string>()
      const sharedStorage = {
        getItem: (k: string) => sharedKv.get(k) ?? null,
        setItem: (k: string, v: string) => {
          sharedKv.set(k, v)
        },
        removeItem: (k: string) => {
          sharedKv.delete(k)
        },
        keys: () => Array.from(sharedKv.keys()),
      }
      const activeGatewayLocks = new Set<string>()
      let inject409Faults = false
      let inFlightRemote = 0
      let maxConcurrentRemote = 0
      let seedDispatches = 0
      const dispatchedIds = new Set<string>()

      const makeGatewayEnv = (stationId: string): StackRuntimeEnv => {
        const locks: StackLockManager = {
          request: async <T>(
            name: string,
            optionsOrCb:
              | {
                  readonly ifAvailable?: boolean | undefined
                  readonly mode?: 'exclusive' | undefined
                }
              | ((lock: { name: string } | null) => Promise<T> | T),
            maybeCb?: (lock: { name: string } | null) => Promise<T> | T,
          ): Promise<T> => {
            const opts = typeof optionsOrCb === 'function' ? {} : optionsOrCb
            const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb!
            // Simulate Ignition Gateway /data/e1-stacks/locks returning HTTP 409 when held or transiently contended.
            const contended = activeGatewayLocks.has(name) || (inject409Faults && rng.chance(0.25))
            if (contended) {
              if (opts.ifAvailable === true) {
                return await cb(null)
              }
              totalLockDenials += 1
              throw new Error(`Gateway lock acquisition failed (409) for ${name}`)
            }
            activeGatewayLocks.add(name)
            try {
              return await cb({ name })
            } finally {
              activeGatewayLocks.delete(name)
            }
          },
        }
        const kvStore = createKeyValueJournalStore({
          storage: sharedStorage,
          locks,
          lockPrefix: 'gw-dst:',
        })
        const journalStore: JournalStore = {
          ...kvStore,
          durability: 'strict',
        }
        return {
          effectMode: 'live',
          ownerId: stationId,
          now: () => 1_700_000_000_000 + seed * 1000,
          locks: () => locks,
          storage: () => undefined,
          journalStore,
          mutationDurability: 'strict',
          setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
          clearTimeout: (h) => globalThis.clearTimeout(h),
        }
      }

      const makeClient = (): OrchestrationClient => ({
        invoke: async (_name, payload) => {
          inFlightRemote += 1
          maxConcurrentRemote = Math.max(maxConcurrentRemote, inFlightRemote)
          expect(
            maxConcurrentRemote,
            `Seed ${seed}: Gateway 409 lock contention must never allow concurrent remote dispatches`,
          ).toBe(1)
          const inputs = (payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
          const id = inputs.find((i) => i.name === 'ID')?.value ?? ''
          const status = inputs.find((i) => i.name === 'STATUS')?.value ?? ''
          const orderKey = `${id}:${status}`
          expect(
            dispatchedIds.has(orderKey),
            `Seed ${seed}: duplicate dispatch for ${orderKey}`,
          ).toBe(false)
          dispatchedIds.add(orderKey)
          seedDispatches += 1
          totalDispatches += 1
          await Promise.resolve()
          inFlightRemote -= 1
          return { jde__status: 'SUCCESS' }
        },
      })

      const stationA = new StackSession(() => undefined, makeGatewayEnv('station-a'))
      const stationB = new StackSession(() => undefined, makeGatewayEnv('station-b'))
      const client = makeClient()
      stationA.sync(SIM_STACK, { client, user: { userId: 'OP1' } })
      stationB.sync(SIM_STACK, { client, user: { userId: 'OP1' } })
      stationA.startCurrentCard()
      stationB.startCurrentCard()
      // Let initial hydration complete before enabling transient Gateway 409 contention.
      await new Promise((r) => globalThis.setTimeout(r, 0))
      inject409Faults = true

      for (let step = 0; step < 6; step += 1) {
        const statusA = `S_${seed}_${step}_A`
        const statusB = `S_${seed}_${step}_B`
        const [outA, outB] = await Promise.all([
          stationA.runActions([
            {
              type: 'callOrchestration',
              binding: 'updateOrder',
              inputs: { ID: 'O1', STATUS: statusA },
            },
          ]),
          stationB.runActions([
            {
              type: 'callOrchestration',
              binding: 'updateOrder',
              inputs: { ID: 'O1', STATUS: statusB },
            },
          ]),
        ])
        if (outA === 'completed') {
          totalCleanCompletions += 1
        }
        if (outB === 'completed') {
          totalCleanCompletions += 1
        }
      }

      expect(maxConcurrentRemote).toBeLessThanOrEqual(1)
      expect(seedDispatches).toBeLessThanOrEqual(12)
      stationA.dispose()
      stationB.dispose()
    }

    expect(totalLockDenials).toBeGreaterThan(20)
    expect(totalDispatches).toBeGreaterThan(20)
    expect(totalCleanCompletions).toBeGreaterThan(20)
  })
})
