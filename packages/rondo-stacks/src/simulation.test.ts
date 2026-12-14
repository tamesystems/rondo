import { describe, expect, it } from 'vite-plus/test'

import { OutcomeUnknownError, type OrchestrationClient } from '@tamesystems/rondo-host'

import {
  readBulkLedger,
  type StackLockManager,
  type StackRuntimeEnv,
  type StackStorage,
} from './bulk-recovery.ts'
import type { StackSpec, TableBulkActionSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'

// Deterministic Simulation Testing (DST) harness for E1 Stacks.
// Single-threaded virtual clock + seeded PRNG + simulated shared Web Locks, sessionStorage (with
// fault injection), out-of-order AIS network, and abrupt EnterpriseOne iframe unmount/remount.
// Reproduce any failure deterministically with: `SEED=<n> pnpm run sim`

interface Rng {
  next(): number
  int(min: number, maxInclusive: number): number
  chance(probability: number): boolean
  pick<T>(items: readonly T[]): T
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
    pick: <T>(items: readonly T[]) => {
      const idx = Math.floor(next() * items.length)
      return items[idx] as T
    },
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

class SimStorage implements StackStorage {
  readonly #map = new Map<string, string>()
  readonly #rng: Rng
  quotaFaultRate = 0.04
  quotaFaults = 0

  constructor(rng: Rng) {
    this.#rng = rng
  }

  getItem(key: string): string | null {
    return this.#map.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    if (this.#rng.chance(this.quotaFaultRate)) {
      this.quotaFaults += 1
      throw new Error('QuotaExceededError: simulated storage full')
    }
    this.#map.set(key, value)
  }

  removeItem(key: string): void {
    this.#map.delete(key)
  }

  peek(key: string): string | null {
    return this.#map.get(key) ?? null
  }
}

interface HeldLock {
  readonly ownerId: string
  readonly release: () => void
}

class SimLockHub {
  readonly #held = new Map<string, HeldLock>()

  get heldCount(): number {
    return this.#held.size
  }

  createForOwner(ownerId: string): StackLockManager {
    return {
      request: async <T>(
        name: string,
        _options: { readonly ifAvailable?: boolean | undefined },
        callback: (lock: object | null) => Promise<T> | T,
      ): Promise<T> => {
        if (this.#held.has(name)) {
          return callback(null)
        }
        let released = false
        const release = () => {
          if (!released && this.#held.get(name)?.ownerId === ownerId) {
            released = true
            this.#held.delete(name)
          }
        }
        this.#held.set(name, { ownerId, release })
        try {
          return await callback({})
        } finally {
          release()
        }
      },
    }
  }

  /** Simulates abrupt EnterpriseOne iframe unmount: Web Locks auto-release immediately. */
  releaseAllForOwner(ownerId: string): void {
    for (const [, lock] of this.#held.entries()) {
      if (lock.ownerId === ownerId) {
        lock.release()
      }
    }
  }
}

interface InFlightCall {
  readonly id: number
  readonly ownerId: string
  readonly orchestration: string
  readonly rowId: string
  readonly dueTick: number
  readonly resolve: (value: unknown) => void
  readonly reject: (err: Error) => void
  readonly retryActive: boolean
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
  for (let i = 0; i < 16; i += 1) {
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
}

export interface SimulationReport {
  readonly seed: number
  readonly ticks: number
  readonly bulkDispatched: number
  readonly retriesTriggered: number
  readonly recoveriesDismissed: number
  readonly unmounts: number
  readonly quotaFaults: number
}

function makeClientForFrame(options: {
  readonly frame: SimFrame
  readonly clock: SimClock
  readonly rng: Rng
  readonly queue: InFlightCall[]
  readonly nextCallId: () => number
  readonly onBulkDispatch: (frame: SimFrame, rowId: string) => void
}): OrchestrationClient {
  return {
    invoke: (orchestration, payload) => {
      const inputs = (payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
      const rowId = inputs.find((i) => i.name === 'ID')?.value ?? ''
      if (orchestration === 'ORCH_APPROVE') {
        options.onBulkDispatch(options.frame, rowId)
      }
      const latency = options.rng.int(1, 5)
      return new Promise((resolve, reject) => {
        options.queue.push({
          id: options.nextCallId(),
          ownerId: options.frame.ownerId,
          orchestration,
          rowId,
          dueTick: options.clock.tick + latency,
          resolve,
          reject,
          retryActive: options.frame.retryActive,
        })
      })
    },
  }
}

function deliverDueCalls(options: {
  readonly tick: number
  readonly rng: Rng
  readonly queue: InFlightCall[]
  readonly frames: readonly SimFrame[]
}): void {
  const ready = options.queue.filter((c) => c.dueTick <= options.tick)
  for (const call of ready) {
    const idx = options.queue.indexOf(call)
    if (idx >= 0) {
      options.queue.splice(idx, 1)
    }
    const frame = options.frames.find((f) => f.ownerId === call.ownerId)
    if (frame === undefined || !frame.alive) {
      // Unmounted iframe realm is gone: its JS continuation never executes.
      continue
    }
    if (call.orchestration === 'ORCH_LOOKUP') {
      call.resolve({ jde__status: 'SUCCESS', marker: 'from-sim-stack' })
      continue
    }
    const roll = options.rng.next()
    if (roll < 0.55) {
      call.resolve({ jde__status: 'SUCCESS' })
    } else if (roll < 0.8) {
      call.resolve({ jde__status: 'ERROR', message: 'JDE validation error' })
    } else if (roll < 0.92) {
      frame?.unknownRows.add(call.rowId)
      call.resolve({ status: 'WARNING', message: 'Unconfirmed JDE warning' })
    } else {
      frame?.unknownRows.add(call.rowId)
      call.reject(new OutcomeUnknownError('Simulated AIS timeout'))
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
  // Invariant 1: Never more than 1 frame with an active in-flight bulk mutation.
  const bulkOwners = new Set(
    queue
      .filter((c) => c.orchestration === 'ORCH_APPROVE')
      .map((c) => c.ownerId)
      .filter((owner) => frames.some((f) => f.ownerId === owner && f.alive)),
  )
  expect(
    bulkOwners.size,
    `[SEED=${seed} tick=${tick}] Concurrent bulk mutations across frames: ${[...bulkOwners].join(', ')}`,
  ).toBeLessThanOrEqual(1)
  // Invariant 4: Stale reply from sim-stack must never pollute other-stack state.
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
  readonly storage: SimStorage
  readonly locks: SimLockHub
  readonly rng: Rng
  readonly queue: InFlightCall[]
  readonly nextCallId: () => number
  readonly onBulkDispatch: (frame: SimFrame, rowId: string) => void
}): SimFrame {
  const env: StackRuntimeEnv = {
    ownerId: options.ownerId,
    now: () => options.clock.now(),
    locks: () => options.locks.createForOwner(options.ownerId),
    storage: () => options.storage,
    mutationDurability: 'accept-best-effort',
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
  }
  const client = makeClientForFrame({
    frame,
    clock: options.clock,
    rng: options.rng,
    queue: options.queue,
    nextCallId: options.nextCallId,
    onBulkDispatch: options.onBulkDispatch,
  })
  frame.client = client
  frame.session.sync(SIM_STACK, { client, user: { userId: 'SIM_USER' } })
  frame.session.startCurrentCard()
  return frame
}

function stepDismissAction(action: number, frame: SimFrame, onRecoverDismiss: () => void): void {
  const snap = frame.session.snapshot
  if (action === 4 && snap.recoveredBulk !== undefined) {
    onRecoverDismiss()
    void frame.session.dismissRecoveredBulk()
  } else if (action === 5 && snap.bulkSummary !== undefined) {
    frame.session.dismissBulkSummary()
  }
}

function stepIdleOperatorAction(options: {
  readonly action: number
  readonly frame: SimFrame
  readonly rng: Rng
  readonly onRetry: () => void
  readonly onRecoverDismiss: () => void
}): void {
  const { action, frame, rng, onRetry, onRecoverDismiss } = options
  if (action === 4 || action === 5) {
    stepDismissAction(action, frame, onRecoverDismiss)
    return
  }
  const snap = frame.session.snapshot
  if (snap.busy) {
    return
  }
  const onSimStack = frame.activeSpec.meta.id === SIM_STACK.meta.id
  if (action <= 2 && onSimStack) {
    frame.retryActive = false
    const allRows = SIM_STACK.initialState.rows as readonly Readonly<Record<string, unknown>>[]
    frame.session.runBulkAction(BULK_SPEC_ACTION, allRows.slice(0, rng.int(1, 3)))
  } else if (action === 3 && (snap.bulkSummary?.failed ?? 0) > 0) {
    frame.retryActive = true
    onRetry()
    frame.session.retryFailedBulkRows()
  } else if (action === 6 && onSimStack) {
    void frame.session.runActions([
      { type: 'callOrchestration', binding: 'lookup', inputs: {}, targetStateKey: 'queryMarker' },
    ])
  }
}

function stepRandomOperatorAction(options: {
  readonly frame: SimFrame
  readonly rng: Rng
  readonly locks: SimLockHub
  readonly onRetry: () => void
  readonly onRecoverDismiss: () => void
  readonly remount: () => void
}): void {
  const { frame, rng, locks, onRetry, onRecoverDismiss, remount } = options
  const snap = frame.session.snapshot
  if (snap.pendingConfirm !== undefined) {
    if (rng.chance(0.8)) {
      snap.pendingConfirm.onConfirm()
    } else {
      frame.session.dismissConfirm()
    }
    return
  }
  const action = rng.int(0, 9)
  if (action <= 6) {
    stepIdleOperatorAction({ action, frame, rng, onRetry, onRecoverDismiss })
    return
  }
  if (action === 7) {
    const nextSpec = frame.activeSpec.meta.id === SIM_STACK.meta.id ? OTHER_STACK : SIM_STACK
    frame.activeSpec = nextSpec
    frame.retryActive = false
    if (frame.session.sync(nextSpec, { client: frame.client, user: { userId: 'SIM_USER' } })) {
      frame.session.startCurrentCard()
    }
    return
  }
  if (action === 8) {
    // Simulate EnterpriseOne tab switch: abrupt iframe unmount (Web Lock released, ledger stays).
    frame.alive = false
    locks.releaseAllForOwner(frame.ownerId)
    remount()
  }
}

/** Runs one complete deterministic multi-frame simulation under a reproducible PRNG seed. */
export async function runStackSimulation(seed: number, ticks = 40): Promise<SimulationReport> {
  const rng = createPrng(seed)
  const clock = new SimClock()
  const storage = new SimStorage(rng)
  const locks = new SimLockHub()
  const queue: InFlightCall[] = []
  let callSeq = 1
  let bulkDispatched = 0
  let retriesTriggered = 0
  let recoveriesDismissed = 0
  let unmounts = 0
  let frameRev = 0

  const onBulkDispatch = (frame: SimFrame, rowId: string) => {
    bulkDispatched += 1
    // Invariant 2: Never auto-retry an unconfirmed row via retryFailedBulkRows.
    expect(
      frame.retryActive && frame.unknownRows.has(rowId),
      `[SEED=${seed} tick=${clock.tick}] Unconfirmed row "${rowId}" was auto-retried by ${frame.ownerId}!`,
    ).toBe(false)
    // Invariant 3: Whenever a live bulk dispatches, storage must not hold a stopped or foreign ledger.
    const ledger = readBulkLedger(SIM_STACK.meta.id, frame.env)
    const blocked =
      ledger !== undefined &&
      (ledger.ownerId !== frame.ownerId ||
        ledger.status === 'uncertain' ||
        ledger.status === 'quarantined')
    expect(
      blocked,
      `[SEED=${seed} tick=${clock.tick}] Frame ${frame.ownerId} dispatched bulk while unacknowledged ledger existed!`,
    ).toBe(false)
  }

  const spawn = (slot: 'A' | 'B') =>
    createFrame({
      ownerId: `frame-${slot}-${++frameRev}`,
      clock,
      storage,
      locks,
      rng,
      queue,
      nextCallId: () => callSeq++,
      onBulkDispatch,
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
      onRetry: () => {
        retriesTriggered += 1
      },
      onRecoverDismiss: () => {
        recoveriesDismissed += 1
      },
      remount: () => {
        unmounts += 1
        frames[slotIdx] = spawn(slotName)
      },
    })
    await flushMicrotasks()

    clock.advanceOneTick()
    deliverDueCalls({ tick: clock.tick, rng, queue, frames })
    await flushMicrotasks()

    assertTickInvariants({ seed, tick: clock.tick, frames, queue })
  }

  // Drain all remaining virtual ticks & network replies cleanly -> Invariant 5 (Eventual quiescence).
  storage.quotaFaultRate = 0
  for (let drain = 0; drain < 30; drain += 1) {
    clock.advanceOneTick()
    deliverDueCalls({ tick: clock.tick, rng, queue, frames })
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
    retriesTriggered,
    recoveriesDismissed,
    unmounts,
    quotaFaults: storage.quotaFaults,
  }
}

describe('StackSession deterministic simulation testing (multi-frame DST)', () => {
  it('upholds concurrency, unconfirmed-row, foreign-ledger, stale-reply, and quiescence invariants across seeded runs', async () => {
    const singleSeed = process.env.SEED ? Number.parseInt(process.env.SEED, 10) : undefined
    const runs = process.env.RUNS ? Number.parseInt(process.env.RUNS, 10) : 150
    const seeds =
      singleSeed !== undefined && Number.isInteger(singleSeed)
        ? [singleSeed]
        : Array.from({ length: runs }, (_, i) => 10_000 + i)

    let totalBulk = 0
    let totalRetries = 0
    let totalRecoveries = 0
    let totalUnmounts = 0
    let totalQuotaFaults = 0
    for (const seed of seeds) {
      const report = await runStackSimulation(seed, 40)
      totalBulk += report.bulkDispatched
      totalRetries += report.retriesTriggered
      totalRecoveries += report.recoveriesDismissed
      totalUnmounts += report.unmounts
      totalQuotaFaults += report.quotaFaults
    }
    // Positive controls: prove the simulation actually exercised every fault class.
    if (seeds.length >= 20) {
      expect(totalBulk).toBeGreaterThan(50)
      expect(totalUnmounts).toBeGreaterThan(50)
      expect(totalRetries).toBeGreaterThan(0)
      expect(totalRecoveries).toBeGreaterThan(0)
      expect(totalQuotaFaults).toBeGreaterThan(0)
    }
  })
})
