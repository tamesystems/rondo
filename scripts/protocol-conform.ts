import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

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
// 1. Zero divergences / zero inconclusive verdicts from `native-conform.mjs`
// 2. Zero warnings (strictly rejecting unknown events and unexplored payloads)
// 3. Complete traces (non-empty, every step carries explicit `expect` assertions, no open active dispatch)
// 4. Required fault-path coverage across a conformance suite (failed claim, competing claim blocked,
//    live reconcile rejected, stale ack rejected, settle write failure, remote commit after lost reply,
//    remote commit after frame loss, and quarantined record blocked & cleared)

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
  readonly activeHolder?: 'none' | ProtocolActor | undefined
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
  substate: 'idle' | 'claimed' | 'dispatched' | 'crashed',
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
 * Stateful recorder that hooks `createTracingJournalStore` callbacks plus dispatch/crash lifecycle
 * observations for a single durable scope and emits a `stately.trace.v1` JSONL trace.
 */
export class DurableProtocolTraceRecorder {
  readonly #name: string
  readonly #source: string
  readonly #scopeKey: string
  readonly #steps: ProtocolTraceStep[] = []
  #seq = 0
  #recordStatus: ProtocolRecordStatus = 'none'
  #recordOwner: 'none' | ProtocolActor = 'none'
  #recordAttempt: 'none' | 'a1' | 'b1' = 'none'
  #recordRevision: 'r0' | 'r1' | 'r2' = 'r0'
  #activeHolder: 'none' | ProtocolActor = 'none'
  #remoteCommitted = false
  #workerState: Record<ProtocolActor, 'idle' | 'claimed' | 'dispatched' | 'crashed'> = {
    A: 'idle',
    B: 'idle',
  }

  constructor(options: {
    readonly name: string
    readonly source: string
    readonly scopeKey: string
  }) {
    this.#name = options.name
    this.#source = options.source
    this.#scopeKey = options.scopeKey
  }

  /** Wraps a `JournalStore` for `actor` so every real claim/settle/clear/read feeds this trace. */
  wrapStore(actor: ProtocolActor, inner: JournalStore): TracingJournalStore {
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

  /** Marks whether the simulated remote target actually committed the current in-flight attempt. */
  setRemoteCommitted(committed: boolean): void {
    this.#remoteCommitted = committed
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

  /** Records an abrupt frame/process crash after claim or dispatch (releasing in-memory ownership). */
  recordCrash(
    actor: ProtocolActor,
    options?: { readonly remoteCommitted?: boolean | undefined },
  ): void {
    const committed = options?.remoteCommitted ?? this.#remoteCommitted
    const wasDispatched = this.#workerState[actor] === 'dispatched'
    if (committed) {
      this.#remoteCommitted = true
    }
    this.#workerState[actor] = 'crashed'
    if (this.#activeHolder === actor) {
      this.#activeHolder = 'none'
    }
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
   * Records a rejected `reconcileAttempt` / `acknowledgeReconcile` call that failed before reaching
   * `store.settle` (e.g., active-ownership guard or stale revision check in `loadUnresolvedForReconcile`).
   */
  recordReconcileRejected(
    actor: ProtocolActor,
    verdict: 'confirmed' | 'absent' | 'unknown',
    token: ProtocolTokenMatch,
    releaseMode?: 'reject' | 'clear',
  ): void {
    this.#pushStep(reconcileEventForVerdict(actor, verdict, releaseMode), token, {
      context: this.#contextSnapshot(),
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
    return {
      name: this.#name,
      source: this.#source,
      jsonl: `${lines.join('\n')}\n`,
      steps: [...this.#steps],
      activeHolderAtEnd: this.#activeHolder,
    }
  }

  #contextSnapshot(): ProtocolTraceContext {
    return {
      recordStatus: this.#recordStatus,
      recordOwner: this.#recordOwner,
      recordAttempt: this.#recordAttempt,
      recordRevision: this.#recordRevision,
      activeHolder: this.#activeHolder,
      remoteCommitted: this.#remoteCommitted ? 'yes' : 'no',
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

  #handleRead(actor: ProtocolActor, entry: JournalTraceEntry): void {
    if (
      entry.outcome === 'ok' &&
      entry.recordStatus === 'quarantined' &&
      this.#recordStatus !== 'quarantined'
    ) {
      this.#recordStatus = 'quarantined'
      this.#recordOwner = 'none'
      this.#recordAttempt = 'none'
      this.#recordRevision = 'r1'
      this.#remoteCommitted = false
      this.#pushStep(`QUARANTINE_${actor}`, undefined, {
        context: this.#contextSnapshot(),
        ignored: false,
      })
    }
  }

  #handleClaim(actor: ProtocolActor, entry: JournalTraceEntry): void {
    if (entry.outcome === 'ok') {
      this.#recordStatus = 'pending'
      this.#recordOwner = actor
      this.#recordAttempt = actor === 'A' ? 'a1' : 'b1'
      this.#recordRevision = 'r1'
      this.#activeHolder = actor
      this.#remoteCommitted = false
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
        in: [workerStateName(actor, 'idle')],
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
    const isActiveDispatchSettle = this.#activeHolder === actor
    if (entry.outcome === 'conflict') {
      const eventType = isActiveDispatchSettle
        ? settleEventForStatus(actor, entry.requestedStatus, this.#remoteCommitted)
        : reconcileEventForStatus(actor, entry.requestedStatus)
      this.#pushStep(eventType, 'stale', {
        context: this.#contextSnapshot(),
        ignored: true,
      })
      return
    }
    if (isActiveDispatchSettle) {
      this.#handleActiveDispatchSettle(actor, entry)
      return
    }
    if (entry.outcome === 'ok') {
      this.#recordStatus = entry.requestedStatus ?? 'uncertain'
      this.#recordRevision = 'r2'
      this.#pushStep(reconcileEventForStatus(actor, entry.requestedStatus), 'match', {
        context: this.#contextSnapshot(),
        ignored: false,
      })
    }
  }

  #handleActiveDispatchSettle(actor: ProtocolActor, entry: JournalTraceEntry): void {
    const prevWorkerState = this.#workerState[actor]
    this.#activeHolder = 'none'
    this.#workerState[actor] = 'idle'
    if (entry.outcome === 'write-error') {
      this.#remoteCommitted = true
      this.#pushStep(`SETTLE_WRITE_FAIL_${actor}`, 'match', {
        in: [workerStateName(actor, 'idle')],
        context: this.#contextSnapshot(),
        ignored: false,
      })
      return
    }
    if (entry.outcome !== 'ok') {
      return
    }
    if (prevWorkerState === 'claimed' && entry.requestedStatus === 'rejected') {
      this.#recordStatus = 'rejected'
      this.#recordRevision = 'r2'
      this.#remoteCommitted = false
      this.#pushStep(`ABORT_BEFORE_DISPATCH_${actor}`, undefined, {
        in: [workerStateName(actor, 'idle')],
        context: this.#contextSnapshot(),
        ignored: false,
      })
      return
    }
    const status = entry.requestedStatus ?? 'uncertain'
    this.#recordStatus = status
    this.#recordRevision = 'r2'
    if (status === 'confirmed') {
      this.#remoteCommitted = true
    } else if (status === 'rejected') {
      this.#remoteCommitted = false
    }
    this.#pushStep(settleEventForStatus(actor, status, this.#remoteCommitted), 'match', {
      in: [workerStateName(actor, 'idle')],
      context: this.#contextSnapshot(),
      ignored: false,
    })
  }

  #handleClear(actor: ProtocolActor, entry: JournalTraceEntry): void {
    const eventType = this.#clearEventType(actor)
    if (entry.outcome === 'conflict') {
      this.#pushStep(eventType, 'stale', {
        context: this.#contextSnapshot(),
        ignored: true,
      })
      return
    }
    if (entry.outcome === 'ok') {
      this.#recordStatus = 'none'
      this.#recordOwner = 'none'
      this.#recordAttempt = 'none'
      this.#recordRevision = 'r0'
      this.#remoteCommitted = false
      this.#pushStep(eventType, 'match', {
        context: this.#contextSnapshot(),
        ignored: false,
      })
    }
  }

  #clearEventType(actor: ProtocolActor): string {
    if (this.#recordStatus === 'quarantined') {
      return `CLEAR_QUARANTINED_${actor}`
    }
    if (this.#recordStatus === 'pending' || this.#recordStatus === 'uncertain') {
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

function detectStepFaultPaths(step: ProtocolTraceStep, covered: Set<RequiredFaultPath>): void {
  const type = step.event.type
  const ignored = step.expect.ignored === true
  for (const rule of DIRECT_FAULT_PATH_RULES) {
    if (ignored === rule.expectIgnored && rule.pattern.test(type)) {
      covered.add(rule.path)
    }
  }
  const activeHolder = step.expect.context?.activeHolder
  const isLiveReconcileRejected =
    ignored &&
    type.startsWith('RECONCILE_') &&
    activeHolder !== undefined &&
    activeHolder !== 'none'
  if (isLiveReconcileRejected) {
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
