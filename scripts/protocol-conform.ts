import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  isAttemptConflictError,
  isCheckpointWriteError,
  type ClearRecordOptions,
  type ClaimRequest,
  type DurabilityTier,
  type EffectAbortSignal,
  type JournalDispatchOwnership,
  type JournalRecord,
  type JournalRecordStatus,
  type JournalStore,
  type SettleRequest,
} from '../packages/durable-effects/src/index.ts'
import { dispatchOwnershipKey } from '../packages/durable-effects/src/ownership.ts'
import type {
  JournalTraceEntry,
  JournalTraceOutcome,
  TracingJournalStore,
} from '../packages/durable-effects/src/testing.ts'

// Model-driven protocol trace recorder and strict `.agents/skills/stately/scripts/native-conform.mjs`
// replay harness bound to `docs/models/durable-effects-protocol.json` + `.rules.json`.
// Enforces:
// 1. ONE canonical `stately.trace.v1` JSONL stream driving replay, completeness checks, and
//    required fault-path coverage (zero duplicate `steps` / `activeHolderAtEnd` divergence).
// 2. Independent persisted-store (`observePersistedRecord`), fake-remote (`isRemoteCommitted`),
//    and backend-scoped ownership (`store.ownership.isHeld`) observers — never trusting method
//    return values or synthetic `setRemoteCommitted` / `recordCrash` ownership fallbacks.
// 3. Zero divergences / zero inconclusive verdicts / zero warnings from `native-conform.mjs`.
// 4. Complete traces (non-empty, well-formed, no open ownership holder at end) and full required
//    fault-path coverage.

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

/** Ordered low-level protocol fact captured directly at the owning storage/ownership/remote boundary. */
export type ProtocolBoundaryFact =
  | {
      readonly seq: number
      readonly kind: 'ownership'
      readonly scopeKey: string
      readonly actor: ProtocolActor
      readonly action: 'acquire' | 'release' | 'probe'
      readonly attemptId: string
      readonly ownershipKey: string
      readonly held: boolean
    }
  | {
      readonly seq: number
      readonly kind: 'store-op'
      readonly scopeKey: string
      readonly actor: ProtocolActor
      readonly op: 'read' | 'claim' | 'settle' | 'clear'
      readonly outcome: JournalTraceOutcome
      readonly attemptId?: string | undefined
      readonly expectedRevision?: string | undefined
      readonly persistedRevision?: string | undefined
      readonly persistedStatus: ProtocolRecordStatus
      readonly ownershipKey?: string | undefined
      readonly requestId?: string | undefined
    }
  | {
      readonly seq: number
      readonly kind: 'remote-accept'
      readonly scopeKey: string
      readonly actor: ProtocolActor
      readonly attemptId: string
      readonly revision: string
      readonly ownershipKey: string
      readonly requestId: string
    }
  | {
      readonly seq: number
      readonly kind: 'remote-commit'
      readonly scopeKey: string
      readonly actor: ProtocolActor
      readonly attemptId: string
      readonly revision: string
      readonly ownershipKey: string
      readonly requestId: string
      readonly phase: 'in-flight' | 'after-crash'
    }
  | {
      readonly seq: number
      readonly kind: 'crash'
      readonly scopeKey: string
      readonly actor: ProtocolActor
      readonly attemptId?: string | undefined
      readonly ownershipStillHeld: boolean
      readonly remoteCommittedBeforeCrash: boolean
    }
  | {
      readonly seq: number
      readonly kind: 'restart'
      readonly scopeKey: string
      readonly actor: ProtocolActor
    }
  | {
      readonly seq: number
      readonly kind: 'reconcile-rejected'
      readonly scopeKey: string
      readonly actor: ProtocolActor
      readonly verdict: 'confirmed' | 'absent' | 'unknown'
      readonly attemptId: string
      readonly expectedRevision: string
      readonly persistedRevision?: string | undefined
      readonly persistedStatus: ProtocolRecordStatus
      readonly ownerHeld: boolean
    }

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
type ProtocolBoundaryFactInput = DistributiveOmit<ProtocolBoundaryFact, 'seq'>

/** Single canonical recorded trace artifact; all model verification parses directly from `jsonl`. */
export interface RecordedProtocolTrace {
  readonly name: string
  readonly source: string
  readonly jsonl: string
  readonly facts?: readonly ProtocolBoundaryFact[] | undefined
}

export interface RecordDispatchOptions {
  readonly attemptId?: string | undefined
  readonly requestId?: string | undefined
}

export interface RecordRemoteCommitOptions {
  readonly attemptId: string
  readonly requestId?: string | undefined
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
   * Independent store observer reading the ACTUAL persisted record for `scopeKey` directly from
   * backing storage (never trusting `claim`/`settle`/`clear` return values).
   */
  readonly observePersistedRecord: () =>
    | Promise<JournalRecord<unknown, unknown> | null>
    | JournalRecord<unknown, unknown>
    | null
  /**
   * Independent fake-remote commit observer keyed by concrete `attemptId`.
   */
  readonly isRemoteCommitted: (attemptId: string) => boolean
}

export interface RecordReconcileRejectedOptions {
  readonly verdict: 'confirmed' | 'absent' | 'unknown'
  readonly attemptId: string
  readonly expectedRevision: string
  readonly store?: JournalStore | undefined
  readonly releaseMode?: 'reject' | 'clear' | undefined
}

export interface RecordCrashOptions {
  /**
   * Optional post-crash surviving/reopened store handle used to verify that backend ownership for
   * the crashed actor was actually released. Defaults to the crashed actor's wrapped store.
   */
  readonly observeOwnershipStore?: JournalStore | undefined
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

function classifyErrorForTrace(caught: unknown): {
  readonly outcome: Exclude<JournalTraceOutcome, 'ok'>
  readonly errorName: string
  readonly errorMessage: string
} {
  let outcome: Exclude<JournalTraceOutcome, 'ok'> = 'error'
  if (isAttemptConflictError(caught)) {
    outcome = 'conflict'
  } else if (isCheckpointWriteError(caught)) {
    outcome = 'write-error'
  }
  const errorName = caught instanceof Error ? caught.name : typeof caught
  const errorMessage = caught instanceof Error ? caught.message : String(caught)
  return { outcome, errorName, errorMessage }
}

function parseOwnershipKey(key: string): { readonly scopeKey: string; readonly attemptId: string } {
  const sep = key.indexOf(':')
  if (sep < 0) {
    return { scopeKey: key, attemptId: '' }
  }
  try {
    return {
      scopeKey: decodeURIComponent(key.slice(0, sep)),
      attemptId: decodeURIComponent(key.slice(sep + 1)),
    }
  } catch {
    return { scopeKey: key.slice(0, sep), attemptId: key.slice(sep + 1) }
  }
}

interface ObservedPersistedState {
  readonly status: ProtocolRecordStatus
  readonly attemptId: string | undefined
  readonly revision: string | undefined
}

function toObservedState(record: JournalRecord<unknown, unknown> | null): ObservedPersistedState {
  if (record === null) {
    return { status: 'none', attemptId: undefined, revision: undefined }
  }
  return {
    status: record.status,
    attemptId: record.attemptId,
    revision: record.revision,
  }
}

/**
 * Stateful recorder that observes a single durable scope strictly through independent persisted-store,
 * fake-remote transport, and backend-scoped ownership observers, emitting one canonical
 * `stately.trace.v1` JSONL stream.
 */
export class DurableProtocolTraceRecorder {
  readonly #name: string
  readonly #source: string
  readonly #scopeKey: string
  readonly #observePersistedRecord: DurableProtocolTraceRecorderOptions['observePersistedRecord']
  readonly #isRemoteCommitted: DurableProtocolTraceRecorderOptions['isRemoteCommitted']
  readonly #lines: string[] = []
  readonly #facts: ProtocolBoundaryFact[] = []
  readonly #storesByActor = new Map<ProtocolActor, JournalStore>()
  readonly #ownershipKeyByActor = new Map<ProtocolActor, string>()
  readonly #claimOwnershipKeyByAttempt = new Map<string, string>()
  readonly #lastRequestIdByAttempt = new Map<string, string>()
  readonly #sentRequests = new Map<
    string,
    {
      readonly scopeKey: string
      readonly attemptId: string
      readonly revision: string
      readonly ownershipKey: string
      readonly requestId: string
    }
  >()
  readonly #crashedAttempts = new Set<string>()
  #seq = 0
  #factSeq = 0
  #requestSeq = 0
  #lastObserved: ObservedPersistedState = {
    status: 'none',
    attemptId: undefined,
    revision: undefined,
  }
  #claimAttemptId: string | undefined = undefined
  #claimRevision: string | undefined = undefined
  #claimOwner: 'none' | ProtocolActor = 'none'
  #revisionAdvanced = true
  #workerState: Record<ProtocolActor, 'idle' | 'holding' | 'claimed' | 'dispatched' | 'crashed'> = {
    A: 'idle',
    B: 'idle',
  }

  constructor(options: DurableProtocolTraceRecorderOptions) {
    this.#name = options.name
    this.#source = options.source
    this.#scopeKey = options.scopeKey
    this.#observePersistedRecord = options.observePersistedRecord
    this.#isRemoteCommitted = options.isRemoteCommitted
  }

  /** Wraps a `JournalStore` for `actor` so every real operation observes backing state & ownership. */
  wrapStore(actor: ProtocolActor, inner: JournalStore): TracingJournalStore {
    this.#storesByActor.set(actor, inner)
    const entries: JournalTraceEntry[] = []
    let entrySeq = 0
    const recordEntry = (entry: Omit<JournalTraceEntry, 'seq' | 'actor'>): JournalTraceEntry => {
      entrySeq += 1
      const full: JournalTraceEntry = { seq: entrySeq, actor, ...entry }
      entries.push(full)
      return full
    }
    const tracedOwnership = this.#createTracedOwnership(actor, inner, recordEntry)
    return this.#createTracedStoreWrapper(actor, inner, tracedOwnership, entries, recordEntry)
  }

  #createTracedOwnership(
    actor: ProtocolActor,
    inner: JournalStore,
    recordEntry: (entry: Omit<JournalTraceEntry, 'seq' | 'actor'>) => JournalTraceEntry,
  ): JournalDispatchOwnership {
    return {
      hold: async <T>(
        key: string,
        work: (signal?: EffectAbortSignal) => Promise<T>,
      ): Promise<T> => {
        const parsed = parseOwnershipKey(key)
        const matchesScope = parsed.scopeKey === this.#scopeKey
        let acquired = false
        try {
          return await inner.ownership.hold(key, async (signal) => {
            if (matchesScope) {
              acquired = true
              recordEntry({
                op: 'ownership-acquire',
                scopeKey: parsed.scopeKey,
                attemptId: parsed.attemptId,
                outcome: 'ok',
              })
              await this.#handleOwnershipAcquire(actor, key, parsed.scopeKey, parsed.attemptId)
            }
            return await work(signal)
          })
        } finally {
          if (acquired) {
            recordEntry({
              op: 'ownership-release',
              scopeKey: parsed.scopeKey,
              attemptId: parsed.attemptId,
              outcome: 'ok',
            })
            await this.#handleOwnershipRelease(actor, key, parsed.scopeKey, parsed.attemptId)
          }
        }
      },
      isHeld: (key: string) => inner.ownership.isHeld(key),
    }
  }

  #createTracedStoreWrapper(
    actor: ProtocolActor,
    inner: JournalStore,
    tracedOwnership: JournalDispatchOwnership,
    entries: JournalTraceEntry[],
    recordEntry: (entry: Omit<JournalTraceEntry, 'seq' | 'actor'>) => JournalTraceEntry,
  ): TracingJournalStore {
    return {
      get durability(): DurabilityTier {
        return inner.durability
      },
      get ownership(): JournalDispatchOwnership {
        return tracedOwnership
      },
      get events(): readonly JournalTraceEntry[] {
        return entries
      },
      clearEvents(): void {
        entries.length = 0
      },
      read: async <Payload = unknown, Output = unknown>(
        scopeKey: string,
      ): Promise<JournalRecord<Payload, Output> | null> => {
        try {
          const found = await inner.read<Payload, Output>(scopeKey)
          const entry = recordEntry({
            op: 'read',
            scopeKey,
            outcome: 'ok',
            recordStatus: found === null ? 'none' : found.status,
            ...(found !== null
              ? { recordAttemptId: found.attemptId, recordRevision: found.revision }
              : {}),
          })
          if (scopeKey === this.#scopeKey) {
            await this.#handleRead(actor, entry)
          }
          return found
        } catch (caught: unknown) {
          recordEntry({ op: 'read', scopeKey, ...classifyErrorForTrace(caught) })
          throw caught
        }
      },
      list: <Payload = unknown, Output = unknown>(prefix = '') =>
        inner.list<Payload, Output>(prefix),
      claim: async <Payload = unknown, Output = unknown>(
        request: ClaimRequest<Payload>,
      ): Promise<JournalRecord<Payload, Output>> => {
        try {
          const claimed = await inner.claim<Payload, Output>(request)
          const entry = recordEntry({
            op: 'claim',
            scopeKey: request.scopeKey,
            attemptId: request.attemptId,
            expectedRevision: request.expectedRevision,
            nextRevision: request.nextRevision,
            outcome: 'ok',
            recordStatus: claimed.status,
            recordAttemptId: claimed.attemptId,
            recordRevision: claimed.revision,
          })
          if (request.scopeKey === this.#scopeKey) {
            await this.#handleClaim(actor, entry)
          }
          return claimed
        } catch (caught: unknown) {
          const entry = recordEntry({
            op: 'claim',
            scopeKey: request.scopeKey,
            attemptId: request.attemptId,
            expectedRevision: request.expectedRevision,
            nextRevision: request.nextRevision,
            ...classifyErrorForTrace(caught),
          })
          if (request.scopeKey === this.#scopeKey) {
            await this.#handleClaim(actor, entry)
          }
          throw caught
        }
      },
      settle: async <Payload = unknown, Output = unknown>(
        request: SettleRequest<Output>,
      ): Promise<JournalRecord<Payload, Output>> => {
        try {
          const settled = await inner.settle<Payload, Output>(request)
          const entry = recordEntry({
            op: 'settle',
            scopeKey: request.scopeKey,
            attemptId: request.attemptId,
            expectedRevision: request.expectedRevision,
            nextRevision: request.nextRevision,
            requestedStatus: request.status,
            outcome: 'ok',
            recordStatus: settled.status,
            recordAttemptId: settled.attemptId,
            recordRevision: settled.revision,
          })
          if (request.scopeKey === this.#scopeKey) {
            await this.#handleSettle(actor, entry)
          }
          return settled
        } catch (caught: unknown) {
          const entry = recordEntry({
            op: 'settle',
            scopeKey: request.scopeKey,
            attemptId: request.attemptId,
            expectedRevision: request.expectedRevision,
            nextRevision: request.nextRevision,
            requestedStatus: request.status,
            ...classifyErrorForTrace(caught),
          })
          if (request.scopeKey === this.#scopeKey) {
            await this.#handleSettle(actor, entry)
          }
          throw caught
        }
      },
      clear: async (
        scopeKey: string,
        expectedRevision: string,
        clearOptions?: ClearRecordOptions,
      ): Promise<void> => {
        try {
          await inner.clear(scopeKey, expectedRevision, clearOptions)
          const entry = recordEntry({
            op: 'clear',
            scopeKey,
            expectedRevision,
            outcome: 'ok',
            recordStatus: 'none',
          })
          if (scopeKey === this.#scopeKey) {
            await this.#handleClear(actor, entry)
          }
        } catch (caught: unknown) {
          const entry = recordEntry({
            op: 'clear',
            scopeKey,
            expectedRevision,
            ...classifyErrorForTrace(caught),
          })
          if (scopeKey === this.#scopeKey) {
            await this.#handleClear(actor, entry)
          }
          throw caught
        }
      },
    }
  }

  /** Records entry into the live remote dispatch boundary for `actor` with concrete attempt & request IDs. */
  async recordDispatch(actor: ProtocolActor, options?: RecordDispatchOptions): Promise<string> {
    const attemptId = options?.attemptId ?? this.#claimAttemptId ?? ''
    this.#requestSeq += 1
    const requestId = options?.requestId ?? `req-${this.#requestSeq}`
    this.#lastRequestIdByAttempt.set(attemptId, requestId)
    const revision = attemptId === this.#claimAttemptId ? (this.#claimRevision ?? '') : ''
    const ownershipKey =
      this.#claimOwnershipKeyByAttempt.get(attemptId) ?? this.#ownershipKeyByActor.get(actor) ?? ''
    this.#sentRequests.set(`${attemptId}\u0000${requestId}`, {
      scopeKey: this.#scopeKey,
      attemptId,
      revision,
      ownershipKey,
      requestId,
    })
    this.#pushFact({
      kind: 'remote-accept',
      scopeKey: this.#scopeKey,
      actor,
      attemptId,
      revision,
      ownershipKey,
      requestId,
    })
    this.#workerState[actor] = 'dispatched'
    const context = await this.#observeContextSnapshot()
    this.#pushStep(`DISPATCH_${actor}`, undefined, {
      in: [workerStateName(actor, 'dispatched')],
      context,
      ignored: false,
    })
    return requestId
  }

  /**
   * Records a remote commit observed at the fake-remote boundary, distinguishing in-flight
   * (pre-crash) commits from post-crash remote commits (`REMOTE_COMMIT_AFTER_CRASH_<actor>`).
   */
  async recordRemoteCommit(
    actor: ProtocolActor,
    options: RecordRemoteCommitOptions,
  ): Promise<void> {
    const requestId =
      options.requestId ?? this.#lastRequestIdByAttempt.get(options.attemptId) ?? 'unknown-req'
    const afterCrash =
      this.#workerState[actor] === 'crashed' || this.#crashedAttempts.has(options.attemptId)
    const sent = this.#sentRequests.get(`${options.attemptId}\u0000${requestId}`)
    this.#pushFact({
      kind: 'remote-commit',
      scopeKey: sent?.scopeKey ?? this.#scopeKey,
      actor,
      attemptId: options.attemptId,
      revision: sent?.revision ?? '',
      ownershipKey: sent?.ownershipKey ?? '',
      requestId,
      phase: afterCrash ? 'after-crash' : 'in-flight',
    })
    if (afterCrash) {
      const persisted = await this.#refreshObservedRecord()
      const context = await this.#observeContextSnapshot({ persisted })
      this.#pushStep(`REMOTE_COMMIT_AFTER_CRASH_${actor}`, undefined, {
        context,
        ignored: false,
      })
    }
  }

  async #probeCrashOwnership(
    actor: ProtocolActor,
    options: RecordCrashOptions | undefined,
  ): Promise<boolean> {
    const checkStore = options?.observeOwnershipStore ?? this.#storesByActor.get(actor)
    const heldKey = this.#ownershipKeyByActor.get(actor)
    if (heldKey === undefined) {
      return false
    }
    const stillHeld = checkStore !== undefined ? await checkStore.ownership.isHeld(heldKey) : false
    const parsed = parseOwnershipKey(heldKey)
    this.#pushFact({
      kind: 'ownership',
      scopeKey: parsed.scopeKey,
      actor,
      action: 'probe',
      attemptId: parsed.attemptId,
      ownershipKey: heldKey,
      held: stillHeld,
    })
    if (!stillHeld) {
      this.#ownershipKeyByActor.delete(actor)
    }
    return stillHeld
  }

  /**
   * Records an abrupt frame/process crash after claim or dispatch, verifying ownership release
   * directly against the backend ownership port rather than synthesizing `holds = no`.
   */
  async recordCrash(actor: ProtocolActor, options?: RecordCrashOptions): Promise<void> {
    const wasDispatched = this.#workerState[actor] === 'dispatched'
    const persisted = await this.#refreshObservedRecord()
    const committed = this.#observeRemoteCommitted(persisted)
    if (persisted.attemptId !== undefined && persisted.attemptId !== '') {
      this.#crashedAttempts.add(persisted.attemptId)
    }
    this.#workerState[actor] = 'crashed'

    const stillHeld = await this.#probeCrashOwnership(actor, options)
    this.#pushFact({
      kind: 'crash',
      scopeKey: this.#scopeKey,
      actor,
      attemptId: persisted.attemptId,
      ownershipStillHeld: stillHeld,
      remoteCommittedBeforeCrash: committed,
    })

    const holdsOverride: Partial<Pick<ProtocolTraceContext, 'holdsA' | 'holdsB'>> =
      actor === 'A' ? { holdsA: stillHeld ? 'yes' : 'no' } : { holdsB: stillHeld ? 'yes' : 'no' }
    const context = await this.#observeContextSnapshot({
      persisted,
      holdsOverride,
    })
    const eventType = wasDispatched && committed ? `CRASH_REMOTE_COMMIT_${actor}` : `CRASH_${actor}`
    this.#pushStep(eventType, undefined, {
      in: [workerStateName(actor, 'crashed')],
      context,
      ignored: false,
    })
  }

  /** Records a crashed frame reopening cleanly into `idle`. */
  async recordRestart(actor: ProtocolActor): Promise<void> {
    this.#pushFact({ kind: 'restart', scopeKey: this.#scopeKey, actor })
    this.#workerState[actor] = 'idle'
    const context = await this.#observeContextSnapshot()
    this.#pushStep(`RESTART_${actor}`, undefined, {
      in: [workerStateName(actor, 'idle')],
      context,
      ignored: false,
    })
  }

  /**
   * Records a rejected `reconcileAttempt` / `attestAttempt` call that failed before reaching
   * `store.settle`, computing token match honestly from the actual persisted record and probing
   * the caller's backend-scoped `store.ownership` port directly.
   */
  async recordReconcileRejected(
    actor: ProtocolActor,
    options: RecordReconcileRejectedOptions,
  ): Promise<void> {
    const persisted = await this.#refreshObservedRecord()
    const token = this.#computeAttemptTokenMatch(
      persisted,
      options.attemptId,
      options.expectedRevision,
    )
    const store = options.store ?? this.#storesByActor.get(actor)
    const observedOwnerHeld = await this.#observeOwnerHeldFromStore(store, options.attemptId)
    this.#pushFact({
      kind: 'reconcile-rejected',
      scopeKey: this.#scopeKey,
      actor,
      verdict: options.verdict,
      attemptId: options.attemptId,
      expectedRevision: options.expectedRevision,
      persistedRevision: persisted.revision,
      persistedStatus: persisted.status,
      ownerHeld: observedOwnerHeld.holdsA === 'yes' || observedOwnerHeld.holdsB === 'yes',
    })
    const context = await this.#observeContextSnapshot({
      persisted,
      holdsOverride: observedOwnerHeld,
    })
    this.#pushStep(reconcileEventForVerdict(actor, options.verdict, options.releaseMode), token, {
      context,
      ignored: true,
    })
  }

  /** Emits the single canonical `stately.trace.v1` JSONL trace payload plus ordered boundary facts. */
  finalize(): RecordedProtocolTrace {
    const header = JSON.stringify({
      format: 'stately.trace.v1',
      name: this.#name,
      source: this.#source,
    })
    return {
      name: this.#name,
      source: this.#source,
      jsonl: `${[header, ...this.#lines].join('\n')}\n`,
      facts: [...this.#facts],
    }
  }

  async #refreshObservedRecord(): Promise<ObservedPersistedState> {
    const raw = await this.#observePersistedRecord()
    const observed = toObservedState(raw)
    this.#lastObserved = observed
    return observed
  }

  #observeRemoteCommitted(observed: ObservedPersistedState): boolean {
    if (
      observed.status === 'none' ||
      observed.status === 'quarantined' ||
      observed.attemptId === undefined ||
      observed.attemptId === ''
    ) {
      return false
    }
    return this.#isRemoteCommitted(observed.attemptId)
  }

  async #observeActorHeld(actor: ProtocolActor): Promise<'yes' | 'no'> {
    const key = this.#ownershipKeyByActor.get(actor)
    const store = this.#storesByActor.get(actor)
    if (key === undefined || store === undefined) {
      return 'no'
    }
    return (await store.ownership.isHeld(key)) ? 'yes' : 'no'
  }

  async #observeOwnerHeldFromStore(
    store: JournalStore | undefined,
    attemptId: string,
  ): Promise<Partial<Pick<ProtocolTraceContext, 'holdsA' | 'holdsB'>>> {
    if (store === undefined) {
      return { holdsA: 'no', holdsB: 'no' }
    }
    const held = await store.ownership.isHeld(dispatchOwnershipKey(this.#scopeKey, attemptId))
    if (this.#claimOwner === 'A') {
      return { holdsA: held ? 'yes' : 'no' }
    }
    if (this.#claimOwner === 'B') {
      return { holdsB: held ? 'yes' : 'no' }
    }
    return {}
  }

  #projectRecordOwner(observed: ObservedPersistedState): 'none' | ProtocolActor {
    if (observed.status === 'none' || observed.status === 'quarantined') {
      return 'none'
    }
    return this.#claimOwner
  }

  #projectRecordAttempt(observed: ObservedPersistedState): 'none' | 'a1' | 'b1' {
    if (observed.status === 'none' || observed.status === 'quarantined') {
      return 'none'
    }
    if (
      observed.attemptId === undefined ||
      observed.attemptId === '' ||
      observed.attemptId !== this.#claimAttemptId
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

  #projectRecordRevision(observed: ObservedPersistedState): 'r0' | 'r1' | 'r2' {
    if (observed.status === 'none' || observed.revision === undefined || observed.revision === '') {
      return 'r0'
    }
    if (observed.revision === this.#claimRevision || !this.#revisionAdvanced) {
      return 'r1'
    }
    return 'r2'
  }

  #computeAttemptTokenMatch(
    observed: ObservedPersistedState,
    attemptId: string | undefined,
    expectedRevision: string | undefined,
  ): ProtocolTokenMatch {
    if (
      attemptId !== undefined &&
      expectedRevision !== undefined &&
      observed.attemptId !== undefined &&
      observed.revision !== undefined &&
      attemptId === observed.attemptId &&
      expectedRevision === observed.revision
    ) {
      return 'match'
    }
    return 'stale'
  }

  #computeRevisionTokenMatch(
    observed: ObservedPersistedState,
    expectedRevision: string | undefined,
  ): ProtocolTokenMatch {
    if (
      expectedRevision !== undefined &&
      observed.revision !== undefined &&
      expectedRevision === observed.revision
    ) {
      return 'match'
    }
    return 'stale'
  }

  async #observeContextSnapshot(options?: {
    readonly persisted?: ObservedPersistedState | undefined
    readonly holdsOverride?: Partial<Pick<ProtocolTraceContext, 'holdsA' | 'holdsB'>> | undefined
  }): Promise<ProtocolTraceContext> {
    const persisted = options?.persisted ?? (await this.#refreshObservedRecord())
    const [holdsA, holdsB] = await Promise.all([
      options?.holdsOverride?.holdsA !== undefined
        ? Promise.resolve(options.holdsOverride.holdsA)
        : this.#observeActorHeld('A'),
      options?.holdsOverride?.holdsB !== undefined
        ? Promise.resolve(options.holdsOverride.holdsB)
        : this.#observeActorHeld('B'),
    ])
    return {
      recordStatus: persisted.status,
      recordOwner: this.#projectRecordOwner(persisted),
      recordAttempt: this.#projectRecordAttempt(persisted),
      recordRevision: this.#projectRecordRevision(persisted),
      holdsA,
      holdsB,
      remoteCommitted: this.#observeRemoteCommitted(persisted) ? 'yes' : 'no',
    }
  }

  #pushFact(fact: ProtocolBoundaryFactInput): void {
    this.#factSeq += 1
    this.#facts.push({ ...fact, seq: this.#factSeq } as ProtocolBoundaryFact)
  }

  #pushStep(
    type: string,
    token: ProtocolTokenMatch | undefined,
    expect: ProtocolTraceExpect,
  ): void {
    this.#seq += 1
    const step: ProtocolTraceStep = {
      seq: this.#seq,
      event: token !== undefined ? { type, token } : { type },
      expect,
    }
    this.#lines.push(JSON.stringify(step))
  }

  async #handleOwnershipAcquire(
    actor: ProtocolActor,
    ownershipKey: string,
    scopeKey: string,
    attemptId: string,
  ): Promise<void> {
    this.#ownershipKeyByActor.set(actor, ownershipKey)
    this.#workerState[actor] = 'holding'
    const store = this.#storesByActor.get(actor)
    const held = store !== undefined ? await store.ownership.isHeld(ownershipKey) : true
    this.#pushFact({
      kind: 'ownership',
      scopeKey,
      actor,
      action: 'acquire',
      attemptId,
      ownershipKey,
      held,
    })
    const context = await this.#observeContextSnapshot()
    this.#pushStep(`OWNERSHIP_ACQUIRED_${actor}`, undefined, {
      in: [workerStateName(actor, 'holding')],
      context,
      ignored: false,
    })
  }

  async #handleOwnershipRelease(
    actor: ProtocolActor,
    ownershipKey: string,
    scopeKey: string,
    attemptId: string,
  ): Promise<void> {
    if (this.#workerState[actor] === 'crashed') {
      return
    }
    const store = this.#storesByActor.get(actor)
    const stillHeld = store !== undefined ? await store.ownership.isHeld(ownershipKey) : false
    this.#pushFact({
      kind: 'ownership',
      scopeKey,
      actor,
      action: 'release',
      attemptId,
      ownershipKey,
      held: stillHeld,
    })
    if (!stillHeld && this.#ownershipKeyByActor.get(actor) === ownershipKey) {
      this.#ownershipKeyByActor.delete(actor)
    }
    this.#workerState[actor] = 'idle'
    const holdsOverride: Partial<Pick<ProtocolTraceContext, 'holdsA' | 'holdsB'>> =
      actor === 'A' ? { holdsA: stillHeld ? 'yes' : 'no' } : { holdsB: stillHeld ? 'yes' : 'no' }
    const context = await this.#observeContextSnapshot({ holdsOverride })
    this.#pushStep(`OWNERSHIP_RELEASED_${actor}`, undefined, {
      in: [workerStateName(actor, 'idle')],
      context,
      ignored: false,
    })
  }

  #ownershipKeyForAttempt(actor: ProtocolActor, attemptId: string | undefined): string {
    if (attemptId !== undefined) {
      const tracked = this.#claimOwnershipKeyByAttempt.get(attemptId)
      if (tracked !== undefined) {
        return tracked
      }
    }
    const live = this.#ownershipKeyByActor.get(actor)
    if (live === undefined) {
      return ''
    }
    if (attemptId === undefined) {
      return live
    }
    return parseOwnershipKey(live).attemptId === attemptId ? live : ''
  }

  #requestIdForAttempt(attemptId: string | undefined): string | undefined {
    return attemptId === undefined ? undefined : this.#lastRequestIdByAttempt.get(attemptId)
  }

  async #handleRead(actor: ProtocolActor, entry: JournalTraceEntry): Promise<void> {
    const prevStatus = this.#lastObserved.status
    const persisted = await this.#refreshObservedRecord()
    this.#pushFact({
      kind: 'store-op',
      scopeKey: entry.scopeKey,
      actor,
      op: 'read',
      outcome: entry.outcome,
      attemptId: persisted.attemptId,
      persistedRevision: persisted.revision,
      persistedStatus: persisted.status,
      ownershipKey: this.#ownershipKeyForAttempt(actor, persisted.attemptId),
      requestId: this.#requestIdForAttempt(persisted.attemptId),
    })
    if (
      entry.outcome === 'ok' &&
      persisted.status === 'quarantined' &&
      prevStatus !== 'quarantined'
    ) {
      this.#claimAttemptId = undefined
      this.#claimRevision = persisted.revision
      this.#claimOwner = 'none'
      this.#revisionAdvanced = true
      const context = await this.#observeContextSnapshot({ persisted })
      this.#pushStep(`QUARANTINE_${actor}`, undefined, {
        context,
        ignored: false,
      })
    }
  }

  async #handleClaim(actor: ProtocolActor, entry: JournalTraceEntry): Promise<void> {
    const persisted = await this.#refreshObservedRecord()
    const ownershipKey = this.#ownershipKeyForAttempt(actor, entry.attemptId)
    this.#pushFact({
      kind: 'store-op',
      scopeKey: entry.scopeKey,
      actor,
      op: 'claim',
      outcome: entry.outcome,
      attemptId: entry.attemptId,
      expectedRevision: entry.expectedRevision,
      persistedRevision: persisted.revision,
      persistedStatus: persisted.status,
      ownershipKey,
      requestId: undefined,
    })
    if (entry.outcome === 'ok') {
      this.#claimAttemptId = entry.attemptId
      this.#claimRevision = persisted.revision
      this.#claimOwner = actor
      this.#revisionAdvanced = true
      if (entry.attemptId !== undefined) {
        this.#claimOwnershipKeyByAttempt.set(entry.attemptId, ownershipKey)
      }
      this.#workerState[actor] = 'claimed'
      const context = await this.#observeContextSnapshot({ persisted })
      this.#pushStep(`CLAIM_${actor}`, undefined, {
        in: [workerStateName(actor, 'claimed')],
        context,
        ignored: false,
      })
      return
    }
    const context = await this.#observeContextSnapshot({ persisted })
    if (entry.outcome === 'write-error') {
      this.#pushStep(`CLAIM_FAIL_${actor}`, undefined, {
        in: [workerStateName(actor, 'holding')],
        context,
        ignored: false,
      })
      return
    }
    if (entry.outcome === 'conflict') {
      this.#pushStep(`CLAIM_${actor}`, undefined, {
        context,
        ignored: true,
      })
    }
  }

  async #handleSettle(actor: ProtocolActor, entry: JournalTraceEntry): Promise<void> {
    const prevObserved = this.#lastObserved
    const token = this.#computeAttemptTokenMatch(
      prevObserved,
      entry.attemptId,
      entry.expectedRevision,
    )
    const actorHeld = (await this.#observeActorHeld(actor)) === 'yes'
    const isActiveDispatchSettle =
      actorHeld &&
      (this.#workerState[actor] === 'claimed' || this.#workerState[actor] === 'dispatched')

    const persisted = await this.#refreshObservedRecord()
    this.#pushFact({
      kind: 'store-op',
      scopeKey: entry.scopeKey,
      actor,
      op: 'settle',
      outcome: entry.outcome,
      attemptId: entry.attemptId,
      expectedRevision: entry.expectedRevision,
      persistedRevision: persisted.revision,
      persistedStatus: persisted.status,
      ownershipKey: this.#ownershipKeyForAttempt(actor, entry.attemptId),
      requestId: this.#requestIdForAttempt(entry.attemptId),
    })
    if (entry.outcome === 'conflict') {
      const eventType = isActiveDispatchSettle
        ? settleEventForStatus(
            actor,
            entry.requestedStatus,
            this.#observeRemoteCommitted(persisted),
          )
        : reconcileEventForStatus(actor, entry.requestedStatus)
      const context = await this.#observeContextSnapshot({ persisted })
      this.#pushStep(eventType, token, {
        context,
        ignored: true,
      })
      return
    }
    if (isActiveDispatchSettle) {
      await this.#handleActiveDispatchSettle(actor, entry, token, prevObserved, persisted)
      return
    }
    if (entry.outcome === 'ok') {
      this.#revisionAdvanced =
        persisted.revision !== undefined &&
        persisted.revision !== '' &&
        persisted.revision !== prevObserved.revision
      const context = await this.#observeContextSnapshot({ persisted })
      this.#pushStep(reconcileEventForStatus(actor, entry.requestedStatus), token, {
        context,
        ignored: false,
      })
    }
  }

  async #handleActiveDispatchSettle(
    actor: ProtocolActor,
    entry: JournalTraceEntry,
    token: ProtocolTokenMatch,
    prevObserved: ObservedPersistedState,
    persisted: ObservedPersistedState,
  ): Promise<void> {
    const prevWorkerState = this.#workerState[actor]
    this.#workerState[actor] = 'holding'
    if (entry.outcome === 'write-error') {
      const context = await this.#observeContextSnapshot({ persisted })
      this.#pushStep(`SETTLE_WRITE_FAIL_${actor}`, token, {
        in: [workerStateName(actor, 'holding')],
        context,
        ignored: false,
      })
      return
    }
    if (entry.outcome !== 'ok') {
      return
    }
    this.#revisionAdvanced =
      persisted.revision !== undefined &&
      persisted.revision !== '' &&
      persisted.revision !== prevObserved.revision
    const context = await this.#observeContextSnapshot({ persisted })

    if (prevWorkerState === 'claimed' && entry.requestedStatus === 'rejected') {
      this.#pushStep(`ABORT_BEFORE_DISPATCH_${actor}`, undefined, {
        in: [workerStateName(actor, 'holding')],
        context,
        ignored: false,
      })
      return
    }
    const eventType = settleEventForStatus(
      actor,
      entry.requestedStatus,
      this.#observeRemoteCommitted(persisted),
    )
    this.#pushStep(eventType, token, {
      in: [workerStateName(actor, 'holding')],
      context,
      ignored: false,
    })
  }

  async #handleClear(actor: ProtocolActor, entry: JournalTraceEntry): Promise<void> {
    const prevObserved = this.#lastObserved
    const token = this.#computeRevisionTokenMatch(prevObserved, entry.expectedRevision)
    const eventType = this.#clearEventType(actor, prevObserved.status)
    const persisted = await this.#refreshObservedRecord()
    this.#pushFact({
      kind: 'store-op',
      scopeKey: entry.scopeKey,
      actor,
      op: 'clear',
      outcome: entry.outcome,
      attemptId: prevObserved.attemptId,
      expectedRevision: entry.expectedRevision,
      persistedRevision: persisted.revision,
      persistedStatus: persisted.status,
      ownershipKey: this.#ownershipKeyForAttempt(actor, prevObserved.attemptId),
      requestId: this.#requestIdForAttempt(prevObserved.attemptId),
    })
    if (entry.outcome === 'conflict') {
      const context = await this.#observeContextSnapshot({ persisted })
      this.#pushStep(eventType, token, {
        context,
        ignored: true,
      })
      return
    }
    if (entry.outcome === 'ok') {
      if (persisted.status === 'none') {
        this.#claimAttemptId = undefined
        this.#claimRevision = undefined
        this.#claimOwner = 'none'
        this.#revisionAdvanced = true
      }
      const context = await this.#observeContextSnapshot({ persisted })
      this.#pushStep(eventType, token, {
        context,
        ignored: false,
      })
    }
  }

  #clearEventType(actor: ProtocolActor, prevStatus: ProtocolRecordStatus): string {
    if (prevStatus === 'quarantined') {
      return `CLEAR_QUARANTINED_${actor}`
    }
    if (prevStatus === 'pending' || prevStatus === 'uncertain') {
      return `RECONCILE_CLEAR_ABSENT_${actor}`
    }
    return `CLEAR_SETTLED_${actor}`
  }
}

export interface ParsedProtocolTrace {
  readonly name: string
  readonly source: string
  readonly steps: readonly ProtocolTraceStep[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseTraceHeader(
  traceName: string,
  line: string,
):
  | { readonly ok: true; readonly name: string; readonly source: string }
  | { readonly ok: false; readonly failure: string } {
  try {
    const parsed: unknown = JSON.parse(line)
    if (
      !isPlainObject(parsed) ||
      parsed['format'] !== 'stately.trace.v1' ||
      typeof parsed['name'] !== 'string' ||
      typeof parsed['source'] !== 'string'
    ) {
      return {
        ok: false,
        failure: `trace "${traceName}" line 1 is missing a valid stately.trace.v1 header`,
      }
    }
    return { ok: true, name: parsed['name'], source: parsed['source'] }
  } catch (caught: unknown) {
    return {
      ok: false,
      failure: `trace "${traceName}" line 1 failed JSON parse: ${caught instanceof Error ? caught.message : String(caught)}`,
    }
  }
}

function parseTraceStepLine(
  traceName: string,
  lineNumber: number,
  expectedSeq: number,
  line: string,
):
  | { readonly ok: true; readonly step: ProtocolTraceStep }
  | { readonly ok: false; readonly failure: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch (caught: unknown) {
    return {
      ok: false,
      failure: `trace "${traceName}" line ${lineNumber} failed JSON parse: ${caught instanceof Error ? caught.message : String(caught)}`,
    }
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, failure: `trace "${traceName}" line ${lineNumber} is not a JSON object` }
  }
  if (parsed['seq'] !== expectedSeq) {
    return {
      ok: false,
      failure: `trace "${traceName}" line ${lineNumber} has non-monotonic seq=${String(parsed['seq'])} (expected ${expectedSeq})`,
    }
  }
  const event = parsed['event']
  const expect = parsed['expect']
  if (!isPlainObject(event) || typeof event['type'] !== 'string' || event['type'].trim() === '') {
    return {
      ok: false,
      failure: `trace "${traceName}" seq=${expectedSeq} is missing event.type`,
    }
  }
  if (
    !isPlainObject(expect) ||
    typeof expect['ignored'] !== 'boolean' ||
    !isPlainObject(expect['context'])
  ) {
    return {
      ok: false,
      failure: `trace "${traceName}" seq=${expectedSeq} (${event['type']}) is incomplete: missing expect.ignored or expect.context`,
    }
  }
  return { ok: true, step: parsed as unknown as ProtocolTraceStep }
}

function checkFinalActorReleased(
  traceName: string,
  actor: ProtocolActor,
  value: 'no' | 'yes' | undefined,
): string | undefined {
  if (value === 'yes') {
    return `trace "${traceName}" is incomplete: ended with open activeHolder="${actor}"`
  }
  if (value !== 'no') {
    return `trace "${traceName}" is incomplete: final step omitted holds${actor}="no" (got ${String(value)})`
  }
  return undefined
}

function validateFinalHolderClosed(
  traceName: string,
  steps: readonly ProtocolTraceStep[],
): string[] {
  if (steps.length === 0) {
    return [`trace "${traceName}" is incomplete: contains 0 steps`]
  }
  const lastCtx = steps[steps.length - 1]?.expect.context
  return [
    checkFinalActorReleased(traceName, 'A', lastCtx?.holdsA),
    checkFinalActorReleased(traceName, 'B', lastCtx?.holdsB),
  ].filter((msg): msg is string => msg !== undefined)
}

interface OwnershipFactState {
  readonly scopeKey: string
  readonly ownershipKey: string
  readonly actor: ProtocolActor
  held: boolean
}

interface ActiveClaim {
  readonly scopeKey: string
  readonly attemptId: string
  readonly ownershipKey: string
  readonly actor: ProtocolActor
  revision: string
  requestId: string | undefined
}

interface FactValidationState {
  readonly ownershipByKey: Map<string, OwnershipFactState>
  readonly activeClaimByScope: Map<string, ActiveClaim>
  readonly acceptedSends: Set<string>
  readonly crashedActors: Set<ProtocolActor>
  readonly crashedAttempts: Set<string>
  readonly activeHeldByActor: Map<ProtocolActor, boolean>
}

function factKey(parts: readonly (string | undefined)[]): string {
  return JSON.stringify(parts)
}

function ownershipKeyFor(scopeKey: string, ownershipKey: string): string {
  return factKey([scopeKey, ownershipKey])
}

function requestKey(
  scopeKey: string,
  attemptId: string,
  revision: string,
  ownershipKey: string,
  requestId: string,
): string {
  return factKey([scopeKey, attemptId, revision, ownershipKey, requestId])
}

function liveOwnershipFor(
  state: FactValidationState,
  scopeKey: string,
  ownershipKey: string,
  actor: ProtocolActor,
): OwnershipFactState | undefined {
  if (scopeKey.trim() === '' || ownershipKey.trim() === '') {
    return undefined
  }
  const ownership = state.ownershipByKey.get(ownershipKeyFor(scopeKey, ownershipKey))
  if (
    ownership === undefined ||
    !ownership.held ||
    ownership.actor !== actor ||
    state.crashedActors.has(actor)
  ) {
    return undefined
  }
  return ownership
}

// Mirrors the protocol model's `DispatchRequiresPendingRecord*`, `ClaimRequiresOwnership*`,
// `NoConcurrentClaims`, and token-guarded `canSettle*` rules against the ordered 5-tuple
// `(scopeKey, attemptId, revision, ownershipKey, requestId)` facts.
function validateRemoteAcceptFact(
  traceName: string,
  fact: Extract<ProtocolBoundaryFact, { readonly kind: 'remote-accept' }>,
  state: FactValidationState,
  failures: string[],
): void {
  if (fact.attemptId.trim() === '' || fact.requestId.trim() === '') {
    failures.push(
      `trace "${traceName}" fact #${fact.seq}: remote-accept must carry non-empty attemptId and requestId`,
    )
    return
  }
  const claim = state.activeClaimByScope.get(fact.scopeKey)
  if (
    claim === undefined ||
    claim.attemptId !== fact.attemptId ||
    claim.revision !== fact.revision ||
    claim.ownershipKey !== fact.ownershipKey ||
    claim.actor !== fact.actor
  ) {
    failures.push(
      `trace "${traceName}" fact #${fact.seq}: remote-accept for attempt "${fact.attemptId}" (revision "${fact.revision}", ownershipKey "${fact.ownershipKey}", requestId "${fact.requestId}") had no matching prior claim`,
    )
    return
  }
  if (liveOwnershipFor(state, fact.scopeKey, fact.ownershipKey, fact.actor) === undefined) {
    failures.push(
      `trace "${traceName}" fact #${fact.seq}: remote-accept for attempt "${fact.attemptId}" requires live ownership "${fact.ownershipKey}"`,
    )
    return
  }
  if (claim.requestId !== undefined) {
    failures.push(
      `trace "${traceName}" fact #${fact.seq}: duplicate remote send for attempt "${fact.attemptId}" (requestId "${fact.requestId}")`,
    )
    return
  }
  claim.requestId = fact.requestId
  state.acceptedSends.add(
    requestKey(fact.scopeKey, fact.attemptId, fact.revision, fact.ownershipKey, fact.requestId),
  )
}

function validateRemoteCommitFact(
  traceName: string,
  fact: Extract<ProtocolBoundaryFact, { readonly kind: 'remote-commit' }>,
  state: FactValidationState,
  failures: string[],
): void {
  const accepted = state.acceptedSends.has(
    requestKey(fact.scopeKey, fact.attemptId, fact.revision, fact.ownershipKey, fact.requestId),
  )
  if (!accepted) {
    failures.push(
      `trace "${traceName}" fact #${fact.seq}: remote-commit for (${fact.attemptId}, ${fact.requestId}) had no prior remote-accept`,
    )
  }
  const hasCrashed =
    state.crashedActors.has(fact.actor) || state.crashedAttempts.has(fact.attemptId)
  if (fact.phase === 'after-crash' && !hasCrashed) {
    failures.push(
      `trace "${traceName}" fact #${fact.seq}: after-crash remote-commit recorded before any crash for actor "${fact.actor}"`,
    )
  }
  if (fact.phase === 'in-flight' && hasCrashed) {
    failures.push(
      `trace "${traceName}" fact #${fact.seq}: in-flight remote-commit recorded after crash for attempt "${fact.attemptId}"`,
    )
  }
}

type StoreOpFact = Extract<ProtocolBoundaryFact, { readonly kind: 'store-op' }>

function matchesActiveClaimKey(claim: ActiveClaim, fact: StoreOpFact): boolean {
  return (
    fact.attemptId === claim.attemptId &&
    fact.expectedRevision === claim.revision &&
    (fact.ownershipKey ?? '') === claim.ownershipKey &&
    (fact.requestId ?? undefined) === claim.requestId
  )
}

function formatOptionalToken(value: string | undefined): string {
  return value === undefined ? '<omitted>' : value
}

function describeClaim(claim: ActiveClaim): string {
  return `attempt "${claim.attemptId}", revision "${claim.revision}", ownershipKey "${claim.ownershipKey}", requestId "${formatOptionalToken(claim.requestId)}"`
}

function describeStoreOpKey(fact: StoreOpFact): string {
  return `attempt "${fact.attemptId ?? ''}", expectedRevision "${fact.expectedRevision ?? ''}", ownershipKey "${fact.ownershipKey ?? ''}", requestId "${formatOptionalToken(fact.requestId)}"`
}

function pushUnmatchedClaimFailure(
  traceName: string,
  fact: StoreOpFact,
  claim: ActiveClaim,
  label: string,
  failures: string[],
): void {
  failures.push(
    `trace "${traceName}" fact #${fact.seq}: successful ${label} (${describeStoreOpKey(fact)}) did not match active claim (${describeClaim(claim)})`,
  )
}

function requireMatchingActiveClaim(
  traceName: string,
  fact: StoreOpFact,
  state: FactValidationState,
  failures: string[],
  label: string,
): ActiveClaim | undefined {
  const claim = state.activeClaimByScope.get(fact.scopeKey)
  if (claim === undefined) {
    failures.push(
      `trace "${traceName}" fact #${fact.seq}: successful ${label} for ${describeStoreOpKey(fact)} requires an active claim on scope "${fact.scopeKey}"`,
    )
    return undefined
  }
  if (!matchesActiveClaimKey(claim, fact)) {
    pushUnmatchedClaimFailure(traceName, fact, claim, label, failures)
    return undefined
  }
  return claim
}

function validateClaimStoreOp(
  traceName: string,
  fact: StoreOpFact,
  state: FactValidationState,
  failures: string[],
): void {
  if (fact.persistedStatus !== 'pending' || !fact.persistedRevision) {
    failures.push(
      `trace "${traceName}" fact #${fact.seq}: successful claim did not persist pending status + revision`,
    )
  }
  const attemptId = fact.attemptId ?? ''
  const ownershipKey = fact.ownershipKey ?? ''
  const live = liveOwnershipFor(state, fact.scopeKey, ownershipKey, fact.actor)
  if (live === undefined) {
    failures.push(
      `trace "${traceName}" fact #${fact.seq}: successful claim for attempt "${attemptId}" requires live ownership "${ownershipKey}"`,
    )
  }
  const existing = state.activeClaimByScope.get(fact.scopeKey)
  if (existing !== undefined) {
    failures.push(
      `trace "${traceName}" fact #${fact.seq}: successful claim for attempt "${attemptId}" while prior claim for attempt "${existing.attemptId}" is still unresolved`,
    )
    return
  }
  if (
    attemptId.trim() !== '' &&
    fact.persistedRevision !== undefined &&
    fact.persistedRevision !== '' &&
    live !== undefined
  ) {
    state.activeClaimByScope.set(fact.scopeKey, {
      scopeKey: fact.scopeKey,
      attemptId,
      ownershipKey,
      actor: fact.actor,
      revision: fact.persistedRevision,
      requestId: undefined,
    })
  }
}

function validateSettleRevisionAdvance(
  traceName: string,
  fact: StoreOpFact,
  failures: string[],
): void {
  if (fact.expectedRevision !== undefined && fact.persistedRevision === fact.expectedRevision) {
    failures.push(
      `trace "${traceName}" fact #${fact.seq}: successful settle failed to advance revision (${fact.expectedRevision})`,
    )
  }
  if (fact.persistedRevision === undefined || fact.persistedRevision === '') {
    failures.push(
      `trace "${traceName}" fact #${fact.seq}: successful settle did not persist a revision`,
    )
  }
}

function isAllowedSettleStatus(status: ProtocolRecordStatus): boolean {
  return status === 'confirmed' || status === 'rejected' || status === 'uncertain'
}

function isTerminalSettleStatus(status: ProtocolRecordStatus): boolean {
  return status === 'confirmed' || status === 'rejected'
}

function settleOpLabel(status: ProtocolRecordStatus): string {
  return isTerminalSettleStatus(status) ? 'terminal settle' : 'uncertain settle'
}

function validateSettleStoreOp(
  traceName: string,
  fact: StoreOpFact,
  state: FactValidationState,
  failures: string[],
): void {
  validateSettleRevisionAdvance(traceName, fact, failures)
  if (!isAllowedSettleStatus(fact.persistedStatus)) {
    failures.push(
      `trace "${traceName}" fact #${fact.seq}: successful settle persisted invalid status "${fact.persistedStatus}" (expected confirmed, rejected, or uncertain)`,
    )
    return
  }
  const terminal = isTerminalSettleStatus(fact.persistedStatus)
  const claim = requireMatchingActiveClaim(
    traceName,
    fact,
    state,
    failures,
    settleOpLabel(fact.persistedStatus),
  )
  if (claim === undefined) {
    return
  }
  if (terminal) {
    state.activeClaimByScope.delete(fact.scopeKey)
    return
  }
  const nextRevision = fact.persistedRevision
  if (nextRevision !== undefined && nextRevision !== '') {
    claim.revision = nextRevision
  }
}

function validateClearStoreOp(
  traceName: string,
  fact: StoreOpFact,
  state: FactValidationState,
  failures: string[],
): void {
  if (fact.persistedStatus !== 'none') {
    failures.push(
      `trace "${traceName}" fact #${fact.seq}: successful clear did not persist status none`,
    )
    return
  }
  const claim = state.activeClaimByScope.get(fact.scopeKey)
  if (claim === undefined) {
    return
  }
  if (!matchesActiveClaimKey(claim, fact)) {
    pushUnmatchedClaimFailure(traceName, fact, claim, 'terminal clear', failures)
    return
  }
  state.activeClaimByScope.delete(fact.scopeKey)
}

function validateStoreOpFact(
  traceName: string,
  fact: StoreOpFact,
  state: FactValidationState,
  failures: string[],
): void {
  if (fact.outcome !== 'ok') {
    return
  }
  if (fact.scopeKey.trim() === '') {
    failures.push(
      `trace "${traceName}" fact #${fact.seq}: successful ${fact.op} must carry a non-empty scopeKey`,
    )
    return
  }
  switch (fact.op) {
    case 'claim':
      validateClaimStoreOp(traceName, fact, state, failures)
      return
    case 'settle':
      validateSettleStoreOp(traceName, fact, state, failures)
      return
    case 'clear':
      validateClearStoreOp(traceName, fact, state, failures)
      return
    case 'read':
      return
  }
}

function applyBoundaryFact(
  traceName: string,
  fact: ProtocolBoundaryFact,
  state: FactValidationState,
  failures: string[],
): void {
  switch (fact.kind) {
    case 'ownership':
      state.activeHeldByActor.set(fact.actor, fact.held)
      state.ownershipByKey.set(ownershipKeyFor(fact.scopeKey, fact.ownershipKey), {
        scopeKey: fact.scopeKey,
        ownershipKey: fact.ownershipKey,
        actor: fact.actor,
        held: fact.held,
      })
      return
    case 'remote-accept':
      validateRemoteAcceptFact(traceName, fact, state, failures)
      return
    case 'remote-commit':
      validateRemoteCommitFact(traceName, fact, state, failures)
      return
    case 'store-op':
      validateStoreOpFact(traceName, fact, state, failures)
      return
    case 'crash':
      state.crashedActors.add(fact.actor)
      if (fact.attemptId !== undefined && fact.attemptId !== '') {
        state.crashedAttempts.add(fact.attemptId)
      }
      state.activeHeldByActor.set(fact.actor, fact.ownershipStillHeld)
      for (const ownership of state.ownershipByKey.values()) {
        if (ownership.actor === fact.actor) {
          ownership.held = false
        }
      }
      return
    case 'restart':
      state.crashedActors.delete(fact.actor)
      return
    case 'reconcile-rejected':
      return
  }
}

/** Validates ordered low-level storage, ownership, crash, and remote accept/commit boundary facts. */
export function verifyProtocolFacts(
  traceName: string,
  facts: readonly ProtocolBoundaryFact[],
): readonly string[] {
  const failures: string[] = []
  const state: FactValidationState = {
    ownershipByKey: new Map(),
    activeClaimByScope: new Map(),
    acceptedSends: new Set(),
    crashedActors: new Set(),
    crashedAttempts: new Set(),
    activeHeldByActor: new Map(),
  }
  let expectedSeq = 1
  for (const fact of facts) {
    if (fact.seq !== expectedSeq) {
      failures.push(
        `trace "${traceName}": non-monotonic boundary fact seq=${fact.seq} (expected ${expectedSeq})`,
      )
    }
    expectedSeq += 1
    applyBoundaryFact(traceName, fact, state, failures)
  }
  for (const [actor, held] of state.activeHeldByActor.entries()) {
    if (held) {
      failures.push(
        `trace "${traceName}": ordered boundary facts ended with open ownership for actor "${actor}"`,
      )
    }
  }
  return failures
}

/**
 * Single parser for `stately.trace.v1` JSONL streams used identically for completeness checks
 * and required fault-path coverage alongside `native-conform.mjs` replay.
 */
export function parseProtocolTraceJsonl(
  trace: RecordedProtocolTrace,
):
  | { readonly ok: true; readonly parsed: ParsedProtocolTrace }
  | { readonly ok: false; readonly failures: readonly string[] } {
  const lines = trace.jsonl
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (lines.length === 0) {
    return {
      ok: false,
      failures: [`trace "${trace.name}" is incomplete: empty JSONL stream`],
    }
  }
  const header = parseTraceHeader(trace.name, lines[0] ?? '')
  if (!header.ok) {
    return { ok: false, failures: [header.failure] }
  }
  const steps: ProtocolTraceStep[] = []
  const failures: string[] = []
  for (let i = 1; i < lines.length; i += 1) {
    const res = parseTraceStepLine(trace.name, i + 1, i, lines[i] ?? '')
    if (!res.ok) {
      failures.push(res.failure)
      continue
    }
    steps.push(res.step)
  }
  failures.push(...validateFinalHolderClosed(trace.name, steps))
  if (failures.length > 0) {
    return { ok: false, failures }
  }
  return {
    ok: true,
    parsed: { name: header.name, source: header.source, steps },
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

function detectQuarantinePath(trace: ParsedProtocolTrace, covered: Set<RequiredFaultPath>): void {
  let stage: 0 | 1 | 2 | 3 = 0
  for (const step of trace.steps) {
    stage = advanceQuarantineStage(stage, step)
  }
  if (stage === 3) {
    covered.add('quarantined-blocked-and-cleared')
  }
}

function collectCoveredFaultPaths(
  parsedTraces: readonly ParsedProtocolTrace[],
): Set<RequiredFaultPath> {
  const covered = new Set<RequiredFaultPath>()
  for (const trace of parsedTraces) {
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
 * Parses ONE canonical `stately.trace.v1` JSONL stream per trace to validate completeness,
 * replay through `.agents/skills/stately/scripts/native-conform.mjs`, and verify required
 * fault-path coverage with zero divergence, warning, or synthetic-metadata bypasses.
 */
export async function verifyProtocolTraces(
  options: VerifyProtocolTracesOptions,
): Promise<VerifyProtocolTracesResult> {
  const failures: string[] = []
  const parsedTraces: ParsedProtocolTrace[] = []
  if (options.traces.length === 0) {
    failures.push('no protocol traces were provided')
  }
  for (const trace of options.traces) {
    const parsed = parseProtocolTraceJsonl(trace)
    if (!parsed.ok) {
      failures.push(...parsed.failures)
    } else {
      parsedTraces.push(parsed.parsed)
    }
    if (trace.facts !== undefined) {
      failures.push(...verifyProtocolFacts(trace.name, trace.facts))
    }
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
  const covered = collectCoveredFaultPaths(parsedTraces)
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
