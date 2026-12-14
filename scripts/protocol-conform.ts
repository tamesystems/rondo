import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { dispatchOwnershipKey } from '../packages/durable-effects/src/ownership.ts'
import {
  createTracingJournalStore,
  type JournalRecordStatus,
  type JournalStore,
  type JournalTraceEntry,
  type TracingJournalStore,
} from '../packages/durable-effects/src/testing.ts'

// Model-driven protocol trace recorder and strict `.agents/skills/stately/scripts/native-conform.mjs`
// replay harness bound to `docs/models/durable-effects-protocol.json` + `.rules.json`.
// Enforces:
// 1. Honest projection of ACTUAL persisted record status, attemptId, revision, and token match
//    relationships (never synthesizing `r1`/`r2` or copying `requestedStatus` onto expectations).
// 2. Independent fake-remote `isRemoteCommitted(attemptId)` and real backend-scoped
//    `store.ownership.isHeld(...)` observations.
// 3. Zero divergences / zero inconclusive verdicts / zero warnings from `native-conform.mjs`.
// 4. Complete traces and full required fault-path coverage.

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const DEFAULT_MODEL_PATH = resolve(ROOT, 'docs/models/durable-effects-protocol.json')
const DEFAULT_RULES_PATH = resolve(ROOT, 'docs/models/durable-effects-protocol.rules.json')
const NATIVE_CONFORM_PATH = resolve(ROOT, '.agents/skills/stately/scripts/native-conform.mjs')

export type ProtocolActor = 'A' | 'B'
export type ProtocolRecordStatus = JournalRecordStatus | 'none'
export type ProtocolTokenMatch = 'match' | 'stale'

export interface ProtocolTraceContext {
  readonly recordStatus?: ProtocolRecordStatus | undefined
  readonly recordOwner?: 'none' | ProtocolActor | undefined
  readonly recordAttempt?: 'none' | 'a1' | 'b1' | undefined
  readonly recordRevision?: 'r0' | 'r1' | 'r2' | undefined
  readonly holdsA?: 'no' | 'yes' | undefined
  readonly holdsB?: 'no' | 'yes' | undefined
  readonly remoteCommitted?: 'no' | 'yes' | undefined
}

export interface ProtocolTraceExpect {
  readonly in?: readonly string[] | undefined
  readonly context?: ProtocolTraceContext | undefined
  readonly ignored?: boolean | undefined
}

export interface ProtocolTraceStep {
  readonly seq: number
  readonly event: {
    readonly type: string
    readonly token?: ProtocolTokenMatch | undefined
  }
  readonly expect: ProtocolTraceExpect
}

export interface RecordedProtocolTrace {
  readonly name: string
  readonly source: string
  readonly jsonl: string
  readonly steps: readonly ProtocolTraceStep[]
  readonly activeHolderAtEnd: 'none' | ProtocolActor
}

export type RequiredFaultPath =
  | 'failed-claim'
  | 'competing-claim-blocked'
  | 'live-reconcile-rejected'
  | 'stale-ack-rejected'
  | 'settle-write-fail'
  | 'remote-commit-after-lost-reply'
  | 'remote-commit-after-frame-loss'
  | 'quarantined-blocked-and-cleared'

export const ALL_REQUIRED_FAULT_PATHS: readonly RequiredFaultPath[] = [
  'failed-claim',
  'competing-claim-blocked',
  'live-reconcile-rejected',
  'stale-ack-rejected',
  'settle-write-fail',
  'remote-commit-after-lost-reply',
  'remote-commit-after-frame-loss',
  'quarantined-blocked-and-cleared',
]

export interface DurableProtocolTraceRecorderOptions {
  readonly name: string
  readonly source: string
  readonly scopeKey: string
  /**
   * Independent fake-remote commit observer keyed by concrete `attemptId`.
   * When provided, `remoteCommitted` is projected strictly from the fake remote rather than
   * inferred from journal settlement requests.
   */
  readonly isRemoteCommitted?: ((attemptId: string) => boolean) | undefined
}

export interface RecordReconcileRejectedOptions {
  readonly verdict: 'confirmed' | 'absent' | 'unknown'
  readonly attemptId: string
  readonly expectedRevision: string
  readonly store?: JournalStore | undefined
  readonly releaseMode?: 'reject' | 'clear' | undefined
}

interface NativeConformWarning {
  readonly line: number
  readonly kind: string
  readonly message: string
}

interface NativeConformTraceResult {
  readonly name: string
  readonly verdict: 'conforms' | 'diverges' | 'inconclusive'
  readonly steps: number
  readonly warnings: readonly NativeConformWarning[]
  readonly divergence?: { readonly line: number; readonly message: string } | undefined
  readonly inconclusive?:
    | { readonly line?: number | undefined; readonly message: string }
    | undefined
}

interface NativeConformOutput {
  readonly traces: readonly NativeConformTraceResult[]
  readonly summary: {
    readonly conforms: number
    readonly diverges: number
    readonly inconclusive: number
  }
}

interface NativeConformModule {
  readonly conform: (options: {
    readonly model: unknown
    readonly rules: unknown
    readonly traces: readonly {
      readonly path: string
      readonly name: string
      readonly text: string
    }[]
  }) => NativeConformOutput
  readonly conformReport: (result: NativeConformOutput) => string
}

let cachedNativeConform: NativeConformModule | undefined

function isNativeConformModule(value: unknown): value is NativeConformModule {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate['conform'] === 'function' && typeof candidate['conformReport'] === 'function'
  )
}

async function loadNativeConform(): Promise<NativeConformModule> {
  if (cachedNativeConform !== undefined) {
    return cachedNativeConform
  }
  const imported: unknown = await import(pathToFileURL(NATIVE_CONFORM_PATH).href)
  if (!isNativeConformModule(imported)) {
    throw new Error(`Invalid native-conform.mjs module at ${NATIVE_CONFORM_PATH}`)
  }
  cachedNativeConform = imported
  return imported
}

function workerStateName(
  actor: ProtocolActor,
  substate: 'idle' | 'holding' | 'claimed' | 'dispatched' | 'crashed',
): string {
  return `worker${actor}.${substate}`
}

function settleEventForStatus(
  actor: ProtocolActor,
  status: 'confirmed' | 'rejected' | 'uncertain' | undefined,
  remoteCommitted: boolean,
): string {
  if (status === 'confirmed') {
    return `SETTLE_CONFIRM_${actor}`
  }
  if (status === 'rejected') {
    return `SETTLE_REJECT_${actor}`
  }
  return remoteCommitted ? `SETTLE_UNCERTAIN_REMOTE_COMMIT_${actor}` : `SETTLE_UNCERTAIN_${actor}`
}

function reconcileEventForStatus(
  actor: ProtocolActor,
  status: 'confirmed' | 'rejected' | 'uncertain' | undefined,
): string {
  if (status === 'confirmed') {
    return `RECONCILE_CONFIRM_${actor}`
  }
  if (status === 'rejected') {
    return `RECONCILE_ABSENT_${actor}`
  }
  return `RECONCILE_UNKNOWN_${actor}`
}

function reconcileEventForVerdict(
  actor: ProtocolActor,
  verdict: 'confirmed' | 'absent' | 'unknown',
  releaseMode?: 'reject' | 'clear',
): string {
  if (verdict === 'confirmed') {
    return `RECONCILE_CONFIRM_${actor}`
  }
  if (verdict === 'absent') {
    return releaseMode === 'clear' ? `RECONCILE_CLEAR_ABSENT_${actor}` : `RECONCILE_ABSENT_${actor}`
  }
  return `RECONCILE_UNKNOWN_${actor}`
}

/**
 * Stateful recorder that hooks `createTracingJournalStore` callbacks plus independent fake-remote
 * and backend-scoped ownership observations for a single durable scope and emits a
 * `stately.trace.v1` JSONL trace honestly projected from actual persisted store records.
 */
export class DurableProtocolTraceRecorder {
  readonly #name: string
  readonly #source: string
  readonly #scopeKey: string
  readonly #isRemoteCommitted?: ((attemptId: string) => boolean) | undefined
  readonly #steps: ProtocolTraceStep[] = []
  readonly #fallbackCommittedAttempts = new Set<string>()
  readonly #storesByActor = new Map<ProtocolActor, JournalStore>()
  #seq = 0
  #actualStatus: ProtocolRecordStatus = 'none'
  #actualAttemptId: string | undefined = undefined
  #actualRevision: string | undefined = undefined
  #claimAttemptId: string | undefined = undefined
  #claimRevision: string | undefined = undefined
  #claimOwner: 'none' | ProtocolActor = 'none'
  #revisionAdvanced = true
  #holds: Record<ProtocolActor, boolean> = {
    A: false,
    B: false,
  }
  #workerState: Record<ProtocolActor, 'idle' | 'holding' | 'claimed' | 'dispatched' | 'crashed'> = {
    A: 'idle',
    B: 'idle',
  }

  constructor(options: DurableProtocolTraceRecorderOptions) {
    this.#name = options.name
    this.#source = options.source
    this.#scopeKey = options.scopeKey
    this.#isRemoteCommitted = options.isRemoteCommitted
  }

  /** Wraps a `JournalStore` for `actor` so every real claim/settle/clear/read feeds this trace. */
  wrapStore(actor: ProtocolActor, inner: JournalStore): TracingJournalStore {
    this.#storesByActor.set(actor, inner)
    return createTracingJournalStore(inner, {
      actor,
      onEvent: (entry) => {
        if (entry.scopeKey !== this.#scopeKey) {
          return
        }
        this.#handleStoreEntry(actor, entry)
      },
    })
  }

  /**
   * Marks an attempt as remotely committed when no external `isRemoteCommitted` observer is wired.
   * Passing `attemptId` binds the observation to that concrete attempt.
   */
  setRemoteCommitted(committed: boolean, attemptId?: string): void {
    const targetAttempt = attemptId ?? this.#actualAttemptId
    if (targetAttempt === undefined) {
      return
    }
    if (committed) {
      this.#fallbackCommittedAttempts.add(targetAttempt)
    } else {
      this.#fallbackCommittedAttempts.delete(targetAttempt)
    }
  }

  /** Records entry into the live remote dispatch callback for `actor`. */
  recordDispatch(actor: ProtocolActor): void {
    this.#workerState[actor] = 'dispatched'
    this.#pushStep(`DISPATCH_${actor}`, undefined, {
      in: [workerStateName(actor, 'dispatched')],
      context: this.#contextSnapshot(),
      ignored: false,
    })
  }

  /** Records an abrupt frame/process crash after claim or dispatch (releasing ownership). */
  recordCrash(
    actor: ProtocolActor,
    options?: { readonly remoteCommitted?: boolean | undefined },
  ): void {
    const wasDispatched = this.#workerState[actor] === 'dispatched'
    if (options?.remoteCommitted === true) {
      this.setRemoteCommitted(true)
    }
    const committed = this.#observeRemoteCommitted()
    this.#workerState[actor] = 'crashed'
    this.#holds[actor] = false
    const eventType = wasDispatched && committed ? `CRASH_REMOTE_COMMIT_${actor}` : `CRASH_${actor}`
    this.#pushStep(eventType, undefined, {
      in: [workerStateName(actor, 'crashed')],
      context: this.#contextSnapshot(),
      ignored: false,
    })
  }

  /** Records a crashed frame reopening cleanly into `idle`. */
  recordRestart(actor: ProtocolActor): void {
    this.#workerState[actor] = 'idle'
    this.#pushStep(`RESTART_${actor}`, undefined, {
      in: [workerStateName(actor, 'idle')],
      context: this.#contextSnapshot(),
      ignored: false,
    })
  }

  /**
   * Records a rejected `reconcileAttempt` / `attestAttempt` call that failed before reaching
   * `store.settle`, computing token match honestly from concrete `{ attemptId, expectedRevision }`
   * and probing the caller's backend-scoped `store.ownership` port directly.
   */
  async recordReconcileRejected(
    actor: ProtocolActor,
    options: RecordReconcileRejectedOptions,
  ): Promise<void> {
    const token = this.#computeAttemptTokenMatch(options.attemptId, options.expectedRevision)
    const store = options.store ?? this.#storesByActor.get(actor)
    const observedOwnerHeld = await this.#observeOwnerHeldFromStore(store, options.attemptId)
    this.#pushStep(reconcileEventForVerdict(actor, options.verdict, options.releaseMode), token, {
      context: this.#contextSnapshot(observedOwnerHeld),
      ignored: true,
    })
  }

  /** Serializes all recorded steps into a `stately.trace.v1` JSONL payload. */
  finalize(): RecordedProtocolTrace {
    const header = JSON.stringify({
      format: 'stately.trace.v1',
      name: this.#name,
      source: this.#source,
    })
    const lines = [header, ...this.#steps.map((step) => JSON.stringify(step))]
    let activeHolderAtEnd: 'none' | ProtocolActor = 'none'
    if (this.#holds.A) {
      activeHolderAtEnd = 'A'
    } else if (this.#holds.B) {
      activeHolderAtEnd = 'B'
    }
    return {
      name: this.#name,
      source: this.#source,
      jsonl: `${lines.join('\n')}\n`,
      steps: [...this.#steps],
      activeHolderAtEnd,
    }
  }

  #observeRemoteCommitted(): boolean {
    if (
      this.#actualStatus === 'none' ||
      this.#actualStatus === 'quarantined' ||
      this.#actualAttemptId === undefined
    ) {
      return false
    }
    if (this.#isRemoteCommitted !== undefined) {
      return this.#isRemoteCommitted(this.#actualAttemptId)
    }
    return this.#fallbackCommittedAttempts.has(this.#actualAttemptId)
  }

  async #observeOwnerHeldFromStore(
    store: JournalStore | undefined,
    attemptId: string,
  ): Promise<Partial<Pick<ProtocolTraceContext, 'holdsA' | 'holdsB'>>> {
    if (store === undefined) {
      return { holdsA: 'no', holdsB: 'no' }
    }
    const held = await store.ownership.isHeld(dispatchOwnershipKey(this.#scopeKey, attemptId))
    if (!held) {
      return {
        ...(this.#claimOwner === 'A' ? { holdsA: 'no' } : {}),
        ...(this.#claimOwner === 'B' ? { holdsB: 'no' } : {}),
      }
    }
    return {
      ...(this.#claimOwner === 'A' ? { holdsA: 'yes' } : {}),
      ...(this.#claimOwner === 'B' ? { holdsB: 'yes' } : {}),
    }
  }

  #projectRecordOwner(): 'none' | ProtocolActor {
    if (this.#actualStatus === 'none' || this.#actualStatus === 'quarantined') {
      return 'none'
    }
    return this.#claimOwner
  }

  #projectRecordAttempt(): 'none' | 'a1' | 'b1' {
    if (this.#actualStatus === 'none' || this.#actualStatus === 'quarantined') {
      return 'none'
    }
    if (
      this.#actualAttemptId === undefined ||
      this.#actualAttemptId === '' ||
      this.#actualAttemptId !== this.#claimAttemptId
    ) {
      return 'none'
    }
    if (this.#claimOwner === 'A') {
      return 'a1'
    }
    if (this.#claimOwner === 'B') {
      return 'b1'
    }
    return 'none'
  }

  #projectRecordRevision(): 'r0' | 'r1' | 'r2' {
    if (
      this.#actualStatus === 'none' ||
      this.#actualRevision === undefined ||
      this.#actualRevision === ''
    ) {
      return 'r0'
    }
    if (this.#actualRevision === this.#claimRevision || !this.#revisionAdvanced) {
      return 'r1'
    }
    return 'r2'
  }

  #computeAttemptTokenMatch(
    attemptId: string | undefined,
    expectedRevision: string | undefined,
  ): ProtocolTokenMatch {
    if (
      attemptId !== undefined &&
      expectedRevision !== undefined &&
      this.#actualAttemptId !== undefined &&
      this.#actualRevision !== undefined &&
      attemptId === this.#actualAttemptId &&
      expectedRevision === this.#actualRevision
    ) {
      return 'match'
    }
    return 'stale'
  }

  #computeRevisionTokenMatch(expectedRevision: string | undefined): ProtocolTokenMatch {
    if (
      expectedRevision !== undefined &&
      this.#actualRevision !== undefined &&
      expectedRevision === this.#actualRevision
    ) {
      return 'match'
    }
    return 'stale'
  }

  #contextSnapshot(
    holdsOverride?: Partial<Pick<ProtocolTraceContext, 'holdsA' | 'holdsB'>>,
  ): ProtocolTraceContext {
    return {
      recordStatus: this.#actualStatus,
      recordOwner: this.#projectRecordOwner(),
      recordAttempt: this.#projectRecordAttempt(),
      recordRevision: this.#projectRecordRevision(),
      holdsA: holdsOverride?.holdsA ?? (this.#holds.A ? 'yes' : 'no'),
      holdsB: holdsOverride?.holdsB ?? (this.#holds.B ? 'yes' : 'no'),
      remoteCommitted: this.#observeRemoteCommitted() ? 'yes' : 'no',
    }
  }

  #pushStep(
    type: string,
    token: ProtocolTokenMatch | undefined,
    expect: ProtocolTraceExpect,
  ): void {
    this.#seq += 1
    this.#steps.push({
      seq: this.#seq,
      event: token !== undefined ? { type, token } : { type },
      expect,
    })
  }

  #handleStoreEntry(actor: ProtocolActor, entry: JournalTraceEntry): void {
    switch (entry.op) {
      case 'ownership-acquire':
        this.#handleOwnershipAcquire(actor)
        return
      case 'ownership-release':
        this.#handleOwnershipRelease(actor)
        return
      case 'read':
        this.#handleRead(actor, entry)
        return
      case 'claim':
        this.#handleClaim(actor, entry)
        return
      case 'settle':
        this.#handleSettle(actor, entry)
        return
      case 'clear':
        this.#handleClear(actor, entry)
        return
    }
  }

  #handleOwnershipAcquire(actor: ProtocolActor): void {
    this.#holds[actor] = true
    this.#workerState[actor] = 'holding'
    this.#pushStep(`OWNERSHIP_ACQUIRED_${actor}`, undefined, {
      in: [workerStateName(actor, 'holding')],
      context: this.#contextSnapshot(),
      ignored: false,
    })
  }

  #handleOwnershipRelease(actor: ProtocolActor): void {
    if (this.#workerState[actor] === 'crashed') {
      return
    }
    this.#holds[actor] = false
    this.#workerState[actor] = 'idle'
    this.#pushStep(`OWNERSHIP_RELEASED_${actor}`, undefined, {
      in: [workerStateName(actor, 'idle')],
      context: this.#contextSnapshot(),
      ignored: false,
    })
  }

  #handleRead(actor: ProtocolActor, entry: JournalTraceEntry): void {
    if (
      entry.outcome === 'ok' &&
      entry.recordStatus === 'quarantined' &&
      this.#actualStatus !== 'quarantined'
    ) {
      this.#actualStatus = 'quarantined'
      this.#actualAttemptId = entry.recordAttemptId
      this.#actualRevision = entry.recordRevision
      this.#claimAttemptId = undefined
      this.#claimRevision = entry.recordRevision
      this.#claimOwner = 'none'
      this.#revisionAdvanced = true
      this.#pushStep(`QUARANTINE_${actor}`, undefined, {
        context: this.#contextSnapshot(),
        ignored: false,
      })
    }
  }

  #handleClaim(actor: ProtocolActor, entry: JournalTraceEntry): void {
    if (entry.outcome === 'ok') {
      this.#actualStatus = entry.recordStatus ?? 'none'
      this.#actualAttemptId = entry.recordAttemptId
      this.#actualRevision = entry.recordRevision
      this.#claimAttemptId = entry.attemptId
      this.#claimRevision = entry.recordRevision
      this.#claimOwner = actor
      this.#revisionAdvanced = true
      this.#workerState[actor] = 'claimed'
      this.#pushStep(`CLAIM_${actor}`, undefined, {
        in: [workerStateName(actor, 'claimed')],
        context: this.#contextSnapshot(),
        ignored: false,
      })
      return
    }
    if (entry.outcome === 'write-error') {
      this.#pushStep(`CLAIM_FAIL_${actor}`, undefined, {
        in: [workerStateName(actor, 'holding')],
        context: this.#contextSnapshot(),
        ignored: false,
      })
      return
    }
    if (entry.outcome === 'conflict') {
      this.#pushStep(`CLAIM_${actor}`, undefined, {
        context: this.#contextSnapshot(),
        ignored: true,
      })
    }
  }

  #handleSettle(actor: ProtocolActor, entry: JournalTraceEntry): void {
    const token = this.#computeAttemptTokenMatch(entry.attemptId, entry.expectedRevision)
    const isActiveDispatchSettle =
      this.#holds[actor] &&
      (this.#workerState[actor] === 'claimed' || this.#workerState[actor] === 'dispatched')
    if (entry.outcome === 'conflict') {
      const eventType = isActiveDispatchSettle
        ? settleEventForStatus(actor, entry.requestedStatus, this.#observeRemoteCommitted())
        : reconcileEventForStatus(actor, entry.requestedStatus)
      this.#pushStep(eventType, token, {
        context: this.#contextSnapshot(),
        ignored: true,
      })
      return
    }
    if (isActiveDispatchSettle) {
      this.#handleActiveDispatchSettle(actor, entry, token)
      return
    }
    if (entry.outcome === 'ok') {
      const prevRevision = this.#actualRevision
      this.#actualStatus = entry.recordStatus ?? 'none'
      this.#actualAttemptId = entry.recordAttemptId
      this.#actualRevision = entry.recordRevision
      this.#revisionAdvanced =
        entry.recordRevision !== undefined &&
        entry.recordRevision !== '' &&
        entry.recordRevision !== prevRevision
      this.#pushStep(reconcileEventForStatus(actor, entry.requestedStatus), token, {
        context: this.#contextSnapshot(),
        ignored: false,
      })
    }
  }

  #handleActiveDispatchSettle(
    actor: ProtocolActor,
    entry: JournalTraceEntry,
    token: ProtocolTokenMatch,
  ): void {
    const prevWorkerState = this.#workerState[actor]
    this.#workerState[actor] = 'holding'
    if (entry.outcome === 'write-error') {
      this.#pushStep(`SETTLE_WRITE_FAIL_${actor}`, token, {
        in: [workerStateName(actor, 'holding')],
        context: this.#contextSnapshot(),
        ignored: false,
      })
      return
    }
    if (entry.outcome !== 'ok') {
      return
    }
    const prevRevision = this.#actualRevision
    this.#actualStatus = entry.recordStatus ?? 'none'
    this.#actualAttemptId = entry.recordAttemptId
    this.#actualRevision = entry.recordRevision
    this.#revisionAdvanced =
      entry.recordRevision !== undefined &&
      entry.recordRevision !== '' &&
      entry.recordRevision !== prevRevision

    if (prevWorkerState === 'claimed' && entry.requestedStatus === 'rejected') {
      this.#pushStep(`ABORT_BEFORE_DISPATCH_${actor}`, undefined, {
        in: [workerStateName(actor, 'holding')],
        context: this.#contextSnapshot(),
        ignored: false,
      })
      return
    }
    const eventType = settleEventForStatus(
      actor,
      entry.requestedStatus,
      this.#observeRemoteCommitted(),
    )
    this.#pushStep(eventType, token, {
      in: [workerStateName(actor, 'holding')],
      context: this.#contextSnapshot(),
      ignored: false,
    })
  }

  #handleClear(actor: ProtocolActor, entry: JournalTraceEntry): void {
    const token = this.#computeRevisionTokenMatch(entry.expectedRevision)
    const eventType = this.#clearEventType(actor)
    if (entry.outcome === 'conflict') {
      this.#pushStep(eventType, token, {
        context: this.#contextSnapshot(),
        ignored: true,
      })
      return
    }
    if (entry.outcome === 'ok') {
      this.#actualStatus = entry.recordStatus ?? 'none'
      this.#actualAttemptId = undefined
      this.#actualRevision = undefined
      this.#claimAttemptId = undefined
      this.#claimRevision = undefined
      this.#claimOwner = 'none'
      this.#revisionAdvanced = true
      this.#pushStep(eventType, token, {
        context: this.#contextSnapshot(),
        ignored: false,
      })
    }
  }

  #clearEventType(actor: ProtocolActor): string {
    if (this.#actualStatus === 'quarantined') {
      return `CLEAR_QUARANTINED_${actor}`
    }
    if (this.#actualStatus === 'pending' || this.#actualStatus === 'uncertain') {
      return `RECONCILE_CLEAR_ABSENT_${actor}`
    }
    return `CLEAR_SETTLED_${actor}`
  }
}

export interface VerifyProtocolTracesOptions {
  readonly traces: readonly RecordedProtocolTrace[]
  readonly requiredFaultPaths?: readonly RequiredFaultPath[] | undefined
  readonly modelPath?: string | undefined
  readonly rulesPath?: string | undefined
}

export interface VerifyProtocolTracesResult {
  readonly ok: boolean
  readonly failures: readonly string[]
  readonly coveredFaultPaths: readonly RequiredFaultPath[]
  readonly missingFaultPaths: readonly RequiredFaultPath[]
  readonly report: string
}

function validateTraceCompleteness(trace: RecordedProtocolTrace): string[] {
  const failures: string[] = []
  if (trace.steps.length === 0) {
    failures.push(`trace "${trace.name}" is incomplete: contains 0 steps`)
    return failures
  }
  if (trace.activeHolderAtEnd !== 'none') {
    failures.push(
      `trace "${trace.name}" is incomplete: ended with open activeHolder="${trace.activeHolderAtEnd}"`,
    )
  }
  for (const step of trace.steps) {
    if (step.expect.ignored === undefined || step.expect.context === undefined) {
      failures.push(
        `trace "${trace.name}" seq=${step.seq} (${step.event.type}) is incomplete: missing expect.ignored or expect.context`,
      )
    }
  }
  return failures
}

const DIRECT_FAULT_PATH_RULES: readonly {
  readonly path: RequiredFaultPath
  readonly pattern: RegExp
  readonly expectIgnored: boolean
}[] = [
  { path: 'failed-claim', pattern: /^CLAIM_FAIL_[AB]$/, expectIgnored: false },
  { path: 'competing-claim-blocked', pattern: /^CLAIM_[AB]$/, expectIgnored: true },
  { path: 'settle-write-fail', pattern: /^SETTLE_WRITE_FAIL_[AB]$/, expectIgnored: false },
  {
    path: 'remote-commit-after-lost-reply',
    pattern: /^SETTLE_UNCERTAIN_REMOTE_COMMIT_[AB]$/,
    expectIgnored: false,
  },
  {
    path: 'remote-commit-after-frame-loss',
    pattern: /^CRASH_REMOTE_COMMIT_[AB]$/,
    expectIgnored: false,
  },
]

function isRecordedOwnerHeld(ctx: ProtocolTraceStep['expect']['context']): boolean {
  if (ctx?.recordOwner === 'A') {
    return ctx.holdsA === 'yes'
  }
  if (ctx?.recordOwner === 'B') {
    return ctx.holdsB === 'yes'
  }
  return false
}

function detectStepFaultPaths(step: ProtocolTraceStep, covered: Set<RequiredFaultPath>): void {
  const type = step.event.type
  const ignored = step.expect.ignored === true
  for (const rule of DIRECT_FAULT_PATH_RULES) {
    if (ignored === rule.expectIgnored && rule.pattern.test(type)) {
      covered.add(rule.path)
    }
  }
  if (ignored && type.startsWith('RECONCILE_') && isRecordedOwnerHeld(step.expect.context)) {
    covered.add('live-reconcile-rejected')
  }
  if (ignored && step.event.token === 'stale') {
    covered.add('stale-ack-rejected')
  }
}

function advanceQuarantineStage(stage: 0 | 1 | 2 | 3, step: ProtocolTraceStep): 0 | 1 | 2 | 3 {
  const type = step.event.type
  if (stage === 0 && step.expect.ignored === false && /^QUARANTINE_[AB]$/.test(type)) {
    return 1
  }
  if (
    stage === 1 &&
    step.expect.ignored === true &&
    step.expect.context?.recordStatus === 'quarantined' &&
    /^CLAIM_[AB]$/.test(type)
  ) {
    return 2
  }
  if (stage === 2 && step.expect.ignored === false && /^CLEAR_QUARANTINED_[AB]$/.test(type)) {
    return 3
  }
  return stage
}

function detectQuarantinePath(trace: RecordedProtocolTrace, covered: Set<RequiredFaultPath>): void {
  let stage: 0 | 1 | 2 | 3 = 0
  for (const step of trace.steps) {
    stage = advanceQuarantineStage(stage, step)
  }
  if (stage === 3) {
    covered.add('quarantined-blocked-and-cleared')
  }
}

function collectCoveredFaultPaths(
  traces: readonly RecordedProtocolTrace[],
): Set<RequiredFaultPath> {
  const covered = new Set<RequiredFaultPath>()
  for (const trace of traces) {
    for (const step of trace.steps) {
      detectStepFaultPaths(step, covered)
    }
    detectQuarantinePath(trace, covered)
  }
  return covered
}

function collectConformResultFailures(conformResult: NativeConformOutput): string[] {
  const failures: string[] = []
  for (const item of conformResult.traces) {
    if (item.verdict !== 'conforms') {
      const detail =
        item.divergence?.message ?? item.inconclusive?.message ?? `verdict=${item.verdict}`
      failures.push(`trace "${item.name}" failed conformance (${item.verdict}): ${detail}`)
    }
    for (const warning of item.warnings) {
      failures.push(
        `trace "${item.name}" warning at line ${warning.line} (${warning.kind}): ${warning.message}`,
      )
    }
  }
  return failures
}

/**
 * Replays recorded production traces through `.agents/skills/stately/scripts/native-conform.mjs`
 * and strictly rejects divergences, inconclusive results, unknown-event/payload warnings,
 * incomplete traces, and missing required fault paths.
 */
export async function verifyProtocolTraces(
  options: VerifyProtocolTracesOptions,
): Promise<VerifyProtocolTracesResult> {
  const failures: string[] = []
  if (options.traces.length === 0) {
    failures.push('no protocol traces were provided')
  }
  for (const trace of options.traces) {
    failures.push(...validateTraceCompleteness(trace))
  }
  const model = JSON.parse(readFileSync(options.modelPath ?? DEFAULT_MODEL_PATH, 'utf8')) as unknown
  const rules = JSON.parse(readFileSync(options.rulesPath ?? DEFAULT_RULES_PATH, 'utf8')) as unknown
  const nativeConform = await loadNativeConform()
  const conformResult = nativeConform.conform({
    model,
    rules,
    traces: options.traces.map((trace) => ({
      path: `${trace.name}.jsonl`,
      name: trace.name,
      text: trace.jsonl,
    })),
  })
  failures.push(...collectConformResultFailures(conformResult))
  const covered = collectCoveredFaultPaths(options.traces)
  const missingFaultPaths = (options.requiredFaultPaths ?? []).filter((path) => !covered.has(path))
  if (missingFaultPaths.length > 0) {
    failures.push(`missing required fault path(s): ${missingFaultPaths.join(', ')}`)
  }
  return {
    ok: failures.length === 0,
    failures,
    coveredFaultPaths: [...covered].sort(),
    missingFaultPaths,
    report: nativeConform.conformReport(conformResult),
  }
}
