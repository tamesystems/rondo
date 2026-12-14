import {
  AttemptConflictError,
  CheckpointWriteError,
  fnv1aHex,
  isBlockingStatus,
  type JournalRecord,
  type JournalStepStatus,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { createFSM } from 'xstate/fsm'

import type { StackRuntimeEnv } from './bulk-recovery.ts'
import {
  EXECUTION_ENVELOPE_SCHEMA_VERSION,
  isTransactionExecutionEnvelope,
  type TransactionExecutionEnvelope,
} from './execution-envelope.ts'
import {
  bestEffortReleaseTerminalRecord,
  createStackMutationJournalStore,
  createUniqueToken,
  deleteJournalIndexRecord,
  putJournalIndexRecord,
} from './mutation-checkpoint-journal.ts'
import {
  effectScopeKey,
  effectScopePrefix,
  legacyEffectScopeSegment,
  matchEffectScopeKey,
  resolveEffectScope,
  sameEffectScope,
  type EffectScopeInput,
} from './scope-key.ts'

// Durable Step Journal & XState v6 Transaction FSM (Phase 20 — Wave 2 / R5.3 / R5.8 / R6.2a).
// Converged onto `@tamesystems/durable-effects`: active transaction runs (`v2|tx-run|...`)
// and all mutating step/unit/blob/print claims live in the same `JournalStore` durability domain
// (indexed via exact `v2` prefixes with read-only legacy lookup solely for unresolved records),
// eliminating split sessionStorage-vs-IndexedDB orphans and cross-spec prefix collisions.

export type { JournalStepStatus }

const JOURNAL_PREFIX = 'e1-stacks.mutation-journal.'
const JOURNAL_LOCK_PREFIX = 'e1-stacks.mutation-journal-lock.'
const JOURNAL_QUARANTINE_PREFIX = 'e1-stacks.mutation-journal.quarantine.'
const V2_TX_LIST_PREFIX = 'v2|tx-'
const LEGACY_TX_LIST_PREFIX = 'e1-stacks.tx-'
const LEGACY_TX_RUN_PREFIX = 'e1-stacks.tx-run.'
const LEGACY_TX_STEP_PREFIX = 'e1-stacks.tx-step.'
const LEGACY_TX_UNIT_PREFIX = 'e1-stacks.tx-unit.'
const LEGACY_TX_BLOB_PREFIX = 'e1-stacks.tx-blob.'
const LEGACY_TX_PRINT_PREFIX = 'e1-stacks.tx-print.'
const MAX_JOURNAL_RUNS = 50

export function transactionRunScopeKey(scope: EffectScopeInput, runId: string): string {
  return effectScopeKey('tx-run', scope, runId)
}

export function transactionStepScopeKey(
  scope: EffectScopeInput,
  runId: string,
  stepId: string,
): string {
  return effectScopeKey('tx-step', scope, runId, stepId)
}

export function transactionSubUnitScopeKey(
  scope: EffectScopeInput,
  runId: string,
  stepId: string,
  unitKey: string,
): string {
  return effectScopeKey('tx-unit', scope, runId, stepId, unitKey)
}

export function transactionBlobScopeKey(
  scope: EffectScopeInput,
  runId: string,
  stepId: string,
  blobId: string,
): string {
  return effectScopeKey('tx-blob', scope, runId, stepId, blobId)
}

export function transactionPrintScopeKey(
  scope: EffectScopeInput,
  runId: string,
  stepId: string,
): string {
  return effectScopeKey('tx-print', scope, runId, stepId)
}

export function journalRunEffectScope(
  run: Pick<JournalRunRecord, 'specId' | 'branchPlant'>,
): EffectScopeInput {
  return run.branchPlant !== undefined
    ? { stackId: run.specId, branchPlant: run.branchPlant }
    : run.specId
}

const LEGACY_TX_CLAIM_PREFIX_BY_KIND = {
  step: LEGACY_TX_STEP_PREFIX,
  unit: LEGACY_TX_UNIT_PREFIX,
  blob: LEGACY_TX_BLOB_PREFIX,
  print: LEGACY_TX_PRINT_PREFIX,
} as const

function legacyTxClaimScopeKey(
  kind: keyof typeof LEGACY_TX_CLAIM_PREFIX_BY_KIND,
  scope: EffectScopeInput,
  ...segments: readonly string[]
): string {
  const seg = legacyEffectScopeSegment(scope)
  if (seg === '') {
    return ''
  }
  return `${LEGACY_TX_CLAIM_PREFIX_BY_KIND[kind]}${seg}.${segments.join('.')}`
}

export class JournalCorruptionError extends CheckpointWriteError {
  readonly quarantineKey: string
  constructor(
    message: string,
    options: {
      readonly scopeKey: string
      readonly quarantineKey: string
      readonly cause?: unknown
    },
  ) {
    super(message, { scopeKey: options.scopeKey, cause: options.cause })
    this.name = 'JournalCorruptionError'
    this.quarantineKey = options.quarantineKey
  }
}

export type JournalReadResult =
  | { readonly status: 'ok'; readonly runs: readonly JournalRunRecord[] }
  | { readonly status: 'corrupt'; readonly quarantineKey: string; readonly message: string }

const journalQueues = new Map<string, Promise<unknown>>()

async function withJournalLock<T>(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
  fn: () => Promise<T>,
): Promise<T> {
  const resolved = resolveEffectScope(scope)
  const lockKey =
    resolved.stackId !== ''
      ? `${JOURNAL_LOCK_PREFIX}${effectScopePrefix('tx-run', resolved)}`
      : JOURNAL_LOCK_PREFIX
  const runUnderWebLock = async (): Promise<T> => {
    const locks = env.locks()
    if (locks === undefined) {
      return fn()
    }
    return locks.request(lockKey, { ifAvailable: false }, async () => fn())
  }
  const prev = journalQueues.get(lockKey) ?? Promise.resolve()
  const run = prev.then(runUnderWebLock, runUnderWebLock)
  const tracked = run.then(
    () => undefined,
    () => undefined,
  )
  journalQueues.set(lockKey, tracked)
  try {
    return await run
  } finally {
    if (journalQueues.get(lockKey) === tracked) {
      journalQueues.delete(lockKey)
    }
  }
}

export type JournalRunStatus =
  | 'queued'
  | 'running'
  | 'paused_failed'
  | 'paused_unconfirmed'
  | 'completed'
  | 'discarded'

export interface JournalBlobRef {
  readonly stepId: string
  readonly blobId: string
  readonly fileName: string
  readonly mimeType: string
  readonly uploaded: boolean
  readonly status?: JournalStepStatus | undefined
  readonly scopeKey?: string | undefined
  readonly attemptId?: string | undefined
  readonly revision?: string | undefined
  readonly message?: string | undefined
}

export type JournalStepKind =
  | 'orchestration'
  | 'mediaUpload'
  | 'forEach'
  | 'printLabel'
  | 'freshness'

/** Frozen per-item dispatch unit persisted inside a bounded `forEach` transaction step. */
export interface JournalSubUnitRecord {
  readonly unitKey: string
  readonly status: JournalStepStatus
  readonly attempts: number
  readonly scopeKey?: string | undefined
  readonly attemptId?: string | undefined
  readonly revision?: string | undefined
  readonly resolvedInputs: Readonly<Record<string, unknown>>
  readonly mappedPayload: unknown
  readonly tempId?: string | undefined
  readonly serverId?: string | undefined
  readonly message?: string | undefined
  readonly updatedAt: number
}

export interface JournalStepRecord {
  readonly stepId: string
  readonly label: string
  readonly kind: JournalStepKind
  readonly status: JournalStepStatus
  readonly attempts: number
  readonly scopeKey?: string | undefined
  readonly attemptId?: string | undefined
  readonly revision?: string | undefined
  readonly message?: string | undefined
  readonly inputsSummary?: string | undefined
  readonly preparedInputs?: Readonly<Record<string, unknown>> | undefined
  readonly preparedPayload?: unknown
  readonly subUnits?: readonly JournalSubUnitRecord[] | undefined
  readonly updatedAt: number
}

export interface JournalRunRecord {
  readonly schemaVersion?: number | undefined
  readonly runId: string
  /** Compare-and-swap revision token preventing stale/concurrent writers from overwriting run state. */
  readonly revision?: string | undefined
  readonly specId: string
  readonly branchPlant?: string | undefined
  readonly executionEnvelope?: TransactionExecutionEnvelope | undefined
  readonly transactionId: string
  readonly label: string
  readonly status: JournalRunStatus
  readonly currentStepIndex: number
  readonly steps: readonly JournalStepRecord[]
  /** Outputs captured from completed steps, addressable via `{ $step: '<stepId>.<field>' }`. */
  readonly stepOutputs: Readonly<Record<string, unknown>>
  /** Content-addressed blob references queued for `mediaUpload` steps. */
  readonly blobRefs: readonly JournalBlobRef[]
  readonly createdAt: number
  readonly updatedAt: number
}

export type TransactionFsmEvent =
  | { readonly type: 'QUEUE_OFFLINE' }
  | { readonly type: 'START' }
  | { readonly type: 'STEP_FAILED' }
  | { readonly type: 'STEP_UNCONFIRMED' }
  | { readonly type: 'CRASH_RECOVER' }
  | { readonly type: 'ALL_SUCCEEDED' }
  | { readonly type: 'RESUME_FAILED' }
  | { readonly type: 'CONFIRM_UNCONFIRMED_DONE' }
  | { readonly type: 'EXPLICIT_RETRY_UNCONFIRMED' }
  | { readonly type: 'DISCARD' }

/** Declarative XState v6 FSM governing durable multi-step transaction safety transitions. */
export const transactionJournalFSM = createFSM<Record<string, never>, TransactionFsmEvent>({
  id: 'transactionJournal',
  initial: 'idle',
  context: {},
  states: {
    idle: {
      on: {
        QUEUE_OFFLINE: { target: 'queued' },
        START: { target: 'running' },
      },
    },
    queued: {
      on: {
        START: { target: 'running' },
        DISCARD: { target: 'discarded' },
      },
    },
    running: {
      on: {
        ALL_SUCCEEDED: { target: 'completed' },
        STEP_FAILED: { target: 'paused_failed' },
        STEP_UNCONFIRMED: { target: 'paused_unconfirmed' },
        CRASH_RECOVER: { target: 'paused_unconfirmed' },
      },
    },
    paused_failed: {
      on: {
        RESUME_FAILED: { target: 'running' },
        DISCARD: { target: 'discarded' },
      },
    },
    paused_unconfirmed: {
      on: {
        CONFIRM_UNCONFIRMED_DONE: { target: 'running' },
        EXPLICIT_RETRY_UNCONFIRMED: { target: 'running' },
        DISCARD: { target: 'discarded' },
      },
    },
    completed: {},
    discarded: {},
  },
})

/** True when a step or sub-unit has been durably claimed (`status === 'pending'` with an active `attemptId`). */
export function isJournalStepInFlight(
  step: Pick<JournalStepRecord, 'status' | 'attemptId'>,
): boolean {
  return step.status === 'pending' && typeof step.attemptId === 'string' && step.attemptId !== ''
}

function journalStorageKey(scope: EffectScopeInput): string {
  return `${JOURNAL_PREFIX}${legacyEffectScopeSegment(scope)}`
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const LEGACY_STEP_STATUS_MAP: Readonly<Record<string, JournalStepStatus>> = {
  pending: 'pending',
  dispatched: 'pending',
  confirmed: 'confirmed',
  succeeded: 'confirmed',
  skipped: 'confirmed',
  rejected: 'rejected',
  failed: 'rejected',
  uncertain: 'uncertain',
  unconfirmed: 'uncertain',
}

function normalizeLegacyStepStatus(
  rawStatus: unknown,
  existingAttemptId: unknown,
): { readonly status: JournalStepStatus; readonly attemptId?: string | undefined } | undefined {
  if (typeof rawStatus !== 'string') {
    return undefined
  }
  const status = LEGACY_STEP_STATUS_MAP[rawStatus]
  if (status === undefined) {
    return undefined
  }
  const existing =
    typeof existingAttemptId === 'string' && existingAttemptId !== ''
      ? existingAttemptId
      : undefined
  const attemptId = rawStatus === 'dispatched' ? (existing ?? 'legacy-dispatched') : existing
  return attemptId !== undefined ? { status, attemptId } : { status }
}

function upgradeSubUnit(raw: unknown): JournalSubUnitRecord | undefined {
  if (!isPlainRecord(raw) || typeof raw['unitKey'] !== 'string') {
    return undefined
  }
  const normalized = normalizeLegacyStepStatus(raw['status'], raw['attemptId'])
  if (normalized === undefined) {
    return undefined
  }
  const unit = raw as unknown as JournalSubUnitRecord
  return {
    ...unit,
    status: normalized.status,
    ...(normalized.attemptId !== undefined ? { attemptId: normalized.attemptId } : {}),
  }
}

function upgradeStepRecord(raw: unknown): JournalStepRecord | undefined {
  if (!isPlainRecord(raw) || typeof raw['stepId'] !== 'string') {
    return undefined
  }
  const normalized = normalizeLegacyStepStatus(raw['status'], raw['attemptId'])
  if (normalized === undefined) {
    return undefined
  }
  let subUnits: readonly JournalSubUnitRecord[] | undefined
  if (Array.isArray(raw['subUnits'])) {
    const upgraded: JournalSubUnitRecord[] = []
    for (const item of raw['subUnits']) {
      const u = upgradeSubUnit(item)
      if (u === undefined) {
        return undefined
      }
      upgraded.push(u)
    }
    subUnits = upgraded
  }
  const step = raw as unknown as JournalStepRecord
  return {
    ...step,
    status: normalized.status,
    ...(normalized.attemptId !== undefined ? { attemptId: normalized.attemptId } : {}),
    ...(subUnits !== undefined ? { subUnits } : {}),
  }
}

const RUN_STRING_FIELDS: readonly string[] = ['runId', 'specId', 'transactionId', 'label', 'status']

function isRunHeaderValid(raw: Record<string, unknown>): boolean {
  return (
    RUN_STRING_FIELDS.every((key) => typeof raw[key] === 'string') &&
    typeof raw['currentStepIndex'] === 'number' &&
    Array.isArray(raw['steps'])
  )
}

function upgradeJournalRun(raw: unknown): JournalRunRecord | undefined {
  if (!isPlainRecord(raw) || !isRunHeaderValid(raw)) {
    return undefined
  }
  const steps: JournalStepRecord[] = []
  for (const entry of raw['steps'] as unknown[]) {
    const upgraded = upgradeStepRecord(entry)
    if (upgraded === undefined) {
      return undefined
    }
    steps.push(upgraded)
  }
  if (
    raw['executionEnvelope'] !== undefined &&
    !isTransactionExecutionEnvelope(raw['executionEnvelope'])
  ) {
    return undefined
  }
  const run = raw as unknown as JournalRunRecord
  const rawSchema = raw['schemaVersion']
  let schemaVersion = 1
  if (typeof rawSchema === 'number' && Number.isInteger(rawSchema)) {
    schemaVersion = rawSchema
  } else if (raw['executionEnvelope'] !== undefined) {
    schemaVersion = EXECUTION_ENVELOPE_SCHEMA_VERSION
  }
  const revision =
    typeof raw['revision'] === 'string' && raw['revision'].trim() !== ''
      ? raw['revision']
      : `legacy-tx-v010-${fnv1aHex(JSON.stringify(raw))}`
  return {
    ...run,
    schemaVersion,
    revision,
    steps,
  }
}

async function quarantineCorruptJournal(
  scope: EffectScopeInput,
  raw: string,
  env: StackRuntimeEnv,
): Promise<string> {
  const quarantineKey = `${JOURNAL_QUARANTINE_PREFIX}${legacyEffectScopeSegment(scope)}.${env.now()}`
  const storage = env.storage()
  if (storage !== undefined) {
    try {
      await storage.setItem(quarantineKey, raw)
    } catch {
      // Best-effort copy; the original corrupt key is preserved because writes fail closed.
    }
  }
  return quarantineKey
}

function parseJournalRaw(
  raw: string,
):
  | { readonly ok: true; readonly runs: readonly JournalRunRecord[] }
  | { readonly ok: false; readonly message: string } {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return {
        ok: false,
        message:
          'Durable transaction journal contains unrecognized or malformed entries. Preserved raw record for recovery and blocked new writes.',
      }
    }
    const runs: JournalRunRecord[] = []
    for (const item of parsed) {
      const upgraded = upgradeJournalRun(item)
      if (upgraded === undefined) {
        return {
          ok: false,
          message:
            'Durable transaction journal contains unrecognized or malformed entries. Preserved raw record for recovery and blocked new writes.',
        }
      }
      runs.push(upgraded)
    }
    return { ok: true, runs }
  } catch {
    return {
      ok: false,
      message:
        'Durable transaction journal could not be parsed. Preserved raw record for recovery and blocked new writes.',
    }
  }
}

function sortJournalRuns(runs: readonly JournalRunRecord[]): readonly JournalRunRecord[] {
  return [...runs].sort((a, b) => {
    if (a.createdAt !== b.createdAt) {
      return a.createdAt - b.createdAt
    }
    if (a.runId < b.runId) {
      return -1
    }
    return a.runId > b.runId ? 1 : 0
  })
}

async function readLegacyJournalRunsAsync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
): Promise<JournalReadResult> {
  const storage = env.storage()
  const resolved = resolveEffectScope(scope)
  if (storage === undefined || resolved.stackId === '') {
    return { status: 'ok', runs: [] }
  }
  let raw: string | null
  try {
    raw = await storage.getItem(journalStorageKey(scope))
  } catch (cause: unknown) {
    const quarantineKey = `${JOURNAL_QUARANTINE_PREFIX}${legacyEffectScopeSegment(scope)}.${env.now()}`
    return {
      status: 'corrupt',
      quarantineKey,
      message:
        cause instanceof Error
          ? `Cannot read durable transaction journal: ${cause.message}`
          : 'Cannot read durable transaction journal.',
    }
  }
  if (raw === null || raw.trim() === '') {
    return { status: 'ok', runs: [] }
  }
  const checked = parseJournalRaw(raw)
  if (!checked.ok) {
    const quarantineKey = await quarantineCorruptJournal(scope, raw, env)
    return { status: 'corrupt', quarantineKey, message: checked.message }
  }
  return { status: 'ok', runs: checked.runs }
}

function legacyPayloadBelongsToOtherScope(scope: EffectScopeInput, payload: unknown): boolean {
  if (!isPlainRecord(payload) || typeof payload['specId'] !== 'string') {
    return false
  }
  const payloadSpecId = payload['specId'].trim()
  if (payloadSpecId === '') {
    return false
  }
  const legacySeg = legacyEffectScopeSegment(scope)
  if (payloadSpecId === legacySeg) {
    return false
  }
  const payloadBranch =
    typeof payload['branchPlant'] === 'string' ? payload['branchPlant'] : undefined
  return !sameEffectScope({ stackId: payloadSpecId, branchPlant: payloadBranch }, scope)
}

function findV2OrphanedBlockingClaims(
  scope: EffectScopeInput,
  knownRunIds: ReadonlySet<string>,
  v2Claims: readonly {
    readonly kind: 'tx-step' | 'tx-unit' | 'tx-blob' | 'tx-print'
    readonly arity: number
    readonly records: readonly JournalRecord<unknown, unknown>[]
  }[],
): string | undefined {
  for (const group of v2Claims) {
    for (const rec of group.records) {
      if (!isBlockingStatus(rec.status)) {
        continue
      }
      const segments = matchEffectScopeKey(rec.scopeKey, group.kind, scope, group.arity)
      if (segments === undefined) {
        continue
      }
      const runId = segments[0]
      if (runId === undefined || !knownRunIds.has(runId)) {
        return `Orphaned ${rec.status} transaction claim "${rec.scopeKey}" has no parent run record. Verify in JD Edwards before continuing.`
      }
    }
  }
  return undefined
}

function readLegacyClaimPayloadIdentity(payload: unknown): {
  readonly runId: string | undefined
  readonly hasSpecId: boolean
} {
  if (!isPlainRecord(payload)) {
    return { runId: undefined, hasSpecId: false }
  }
  const runId =
    typeof payload['runId'] === 'string' && payload['runId'] !== '' ? payload['runId'] : undefined
  const hasSpecId = typeof payload['specId'] === 'string' && payload['specId'].trim() !== ''
  return { runId, hasSpecId }
}

function checkLegacyBlockingClaimRecord(
  scope: EffectScopeInput,
  knownRunIds: ReadonlySet<string>,
  prefix: string,
  expectedPartsAfterRunId: number,
  rec: JournalRecord<unknown, unknown>,
): string | undefined {
  if (!isBlockingStatus(rec.status) || !rec.scopeKey.startsWith(prefix)) {
    return undefined
  }
  if (legacyPayloadBelongsToOtherScope(scope, rec.payload)) {
    return undefined
  }
  const parts = rec.scopeKey.slice(prefix.length).split('.')
  const identity = readLegacyClaimPayloadIdentity(rec.payload)
  if (!identity.hasSpecId && parts.length > expectedPartsAfterRunId + 1) {
    return `Ambiguous legacy ${rec.status} transaction claim "${rec.scopeKey}" cannot be attributed unambiguously to a Stack scope. Verify in JD Edwards before continuing.`
  }
  const runId = identity.runId ?? (parts.length >= 2 ? parts[0] : undefined)
  if (runId === undefined || !knownRunIds.has(runId)) {
    return `Orphaned ${rec.status} transaction claim "${rec.scopeKey}" has no parent run record. Verify in JD Edwards before continuing.`
  }
  return undefined
}

function findLegacyOrphanedBlockingClaims(
  scope: EffectScopeInput,
  knownRunIds: ReadonlySet<string>,
  legacyGroups: readonly {
    readonly prefix: string
    readonly expectedPartsAfterRunId: number
    readonly records: readonly JournalRecord<unknown, unknown>[]
  }[],
): string | undefined {
  for (const group of legacyGroups) {
    for (const rec of group.records) {
      const issue = checkLegacyBlockingClaimRecord(
        scope,
        knownRunIds,
        group.prefix,
        group.expectedPartsAfterRunId,
        rec,
      )
      if (issue !== undefined) {
        return issue
      }
    }
  }
  return undefined
}

/**
 * Inspects persisted journal runs for `scope` across exact `v2|tx-run|...` records plus read-only
 * legacy lookup during admission/recovery without swallowing corruption or allowing cross-spec
 * prefix collisions (`recv` vs. `recv.v2`).
 */
function collectV2TxRunRecordsIntoMap(
  scope: EffectScopeInput,
  records: readonly JournalRecord<unknown, unknown>[],
  runsById: Map<string, JournalRunRecord>,
  v2RunIds: Set<string>,
): JournalReadResult | undefined {
  for (const rec of records) {
    const segments = matchEffectScopeKey(rec.scopeKey, 'tx-run', scope, 1)
    if (segments === undefined) {
      continue
    }
    if (rec.status === 'quarantined') {
      return {
        status: 'corrupt',
        quarantineKey: rec.scopeKey,
        message:
          rec.quarantineReason ??
          'Durable transaction journal contains a quarantined record. Verify in JD Edwards before continuing.',
      }
    }
    const upgraded = upgradeJournalRun(rec.payload)
    if (upgraded === undefined) {
      return {
        status: 'corrupt',
        quarantineKey: rec.scopeKey,
        message:
          'Durable transaction journal contains unrecognized or malformed entries. Preserved raw record for recovery and blocked new writes.',
      }
    }
    v2RunIds.add(upgraded.runId)
    runsById.set(upgraded.runId, upgraded)
  }
  return undefined
}

function collectLegacyTxRunRecordsIntoMap(
  scope: EffectScopeInput,
  legacyRunPrefix: string,
  records: readonly JournalRecord<unknown, unknown>[],
  runsById: Map<string, JournalRunRecord>,
  v2RunIds: ReadonlySet<string>,
): JournalReadResult | undefined {
  for (const rec of records) {
    if (!rec.scopeKey.startsWith(legacyRunPrefix)) {
      continue
    }
    if (legacyPayloadBelongsToOtherScope(scope, rec.payload)) {
      continue
    }
    if (rec.status === 'quarantined') {
      return {
        status: 'corrupt',
        quarantineKey: rec.scopeKey,
        message:
          rec.quarantineReason ??
          'Durable transaction journal contains a quarantined legacy record. Verify in JD Edwards before continuing.',
      }
    }
    const upgraded = upgradeJournalRun(rec.payload)
    if (upgraded === undefined) {
      const suffix = rec.scopeKey.slice(legacyRunPrefix.length)
      return {
        status: 'corrupt',
        quarantineKey: rec.scopeKey,
        message: suffix.includes('.')
          ? `Ambiguous legacy transaction run record "${rec.scopeKey}" could not be parsed or attributed unambiguously. Verify in JD Edwards before continuing.`
          : 'Durable transaction journal contains unrecognized or malformed entries. Preserved raw record for recovery and blocked new writes.',
      }
    }
    if (v2RunIds.has(upgraded.runId)) {
      return {
        status: 'corrupt',
        quarantineKey: rec.scopeKey,
        message: `Ambiguous transaction run "${upgraded.runId}" exists in both v2 and legacy storage ("${rec.scopeKey}"). Verify in JD Edwards before continuing.`,
      }
    }
    runsById.set(upgraded.runId, upgraded)
  }
  return undefined
}

export async function inspectJournalRunsAsync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
  options?: { readonly allowedRunIds?: ReadonlySet<string> | undefined },
): Promise<JournalReadResult> {
  const resolved = resolveEffectScope(scope)
  if (resolved.stackId === '') {
    return { status: 'ok', runs: [] }
  }
  const legacy = await readLegacyJournalRunsAsync(scope, env)
  if (legacy.status === 'corrupt') {
    return legacy
  }
  const store = createStackMutationJournalStore(env)
  const legacySeg = legacyEffectScopeSegment(scope)
  const legacyRunPrefix = `${LEGACY_TX_RUN_PREFIX}${legacySeg}.`
  const legacyStepPrefix = `${LEGACY_TX_STEP_PREFIX}${legacySeg}.`
  const legacyUnitPrefix = `${LEGACY_TX_UNIT_PREFIX}${legacySeg}.`
  const legacyBlobPrefix = `${LEGACY_TX_BLOB_PREFIX}${legacySeg}.`
  const legacyPrintPrefix = `${LEGACY_TX_PRINT_PREFIX}${legacySeg}.`
  let v2TxRecords: readonly JournalRecord<unknown, unknown>[]
  let legacyTxRecords: readonly JournalRecord<unknown, unknown>[]
  try {
    v2TxRecords = await store.list(V2_TX_LIST_PREFIX)
    legacyTxRecords = await store.list(LEGACY_TX_LIST_PREFIX)
  } catch (cause: unknown) {
    return {
      status: 'corrupt',
      quarantineKey: `${JOURNAL_QUARANTINE_PREFIX}${legacySeg}.${env.now()}`,
      message:
        cause instanceof Error
          ? `Cannot read durable transaction journal: ${cause.message}`
          : 'Cannot read durable transaction journal.',
    }
  }

  const runsById = new Map<string, JournalRunRecord>()
  const v2RunIds = new Set<string>()
  for (const legacyRun of legacy.runs) {
    runsById.set(legacyRun.runId, legacyRun)
  }
  const v2Corrupt = collectV2TxRunRecordsIntoMap(scope, v2TxRecords, runsById, v2RunIds)
  if (v2Corrupt !== undefined) {
    return v2Corrupt
  }
  const legacyCorrupt = collectLegacyTxRunRecordsIntoMap(
    scope,
    legacyRunPrefix,
    legacyTxRecords,
    runsById,
    v2RunIds,
  )
  if (legacyCorrupt !== undefined) {
    return legacyCorrupt
  }

  const knownRunIds = new Set([...runsById.keys(), ...(options?.allowedRunIds ?? [])])
  const v2Orphan = findV2OrphanedBlockingClaims(scope, knownRunIds, [
    { kind: 'tx-step', arity: 2, records: v2TxRecords },
    { kind: 'tx-unit', arity: 3, records: v2TxRecords },
    { kind: 'tx-blob', arity: 3, records: v2TxRecords },
    { kind: 'tx-print', arity: 2, records: v2TxRecords },
  ])
  if (v2Orphan !== undefined) {
    return {
      status: 'corrupt',
      quarantineKey: `${JOURNAL_QUARANTINE_PREFIX}${legacySeg}.orphan`,
      message: v2Orphan,
    }
  }
  const legacyOrphan = findLegacyOrphanedBlockingClaims(scope, knownRunIds, [
    { prefix: legacyStepPrefix, expectedPartsAfterRunId: 1, records: legacyTxRecords },
    { prefix: legacyUnitPrefix, expectedPartsAfterRunId: 2, records: legacyTxRecords },
    { prefix: legacyBlobPrefix, expectedPartsAfterRunId: 2, records: legacyTxRecords },
    { prefix: legacyPrintPrefix, expectedPartsAfterRunId: 1, records: legacyTxRecords },
  ])
  if (legacyOrphan !== undefined) {
    return {
      status: 'corrupt',
      quarantineKey: `${JOURNAL_QUARANTINE_PREFIX}${legacySeg}.orphan`,
      message: legacyOrphan,
    }
  }

  return { status: 'ok', runs: sortJournalRuns(Array.from(runsById.values())) }
}

function quarantineCorruptSyncRaw(
  storage: NonNullable<ReturnType<StackRuntimeEnv['storage']>>,
  scope: EffectScopeInput,
  raw: string,
  env: StackRuntimeEnv,
): JournalReadResult | undefined {
  if (raw.trim() === '') {
    return undefined
  }
  const checked = parseJournalRaw(raw)
  if (checked.ok) {
    return undefined
  }
  const quarantineKey = `${JOURNAL_QUARANTINE_PREFIX}${legacyEffectScopeSegment(scope)}.${env.now()}`
  try {
    void storage.setItem(quarantineKey, raw)
  } catch {
    // Best-effort copy; original key stays preserved because writes fail closed.
  }
  return { status: 'corrupt', quarantineKey, message: checked.message }
}

/**
 * Fast synchronous check for legacy synchronous-only storage adapters without a `JournalStore`.
 * Returns `undefined` whenever a `JournalStore` is configured or storage is async so callers
 * always await authoritative `JournalStore.list(prefix)` hydration.
 */
export function inspectJournalRunsSync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
): JournalReadResult | undefined {
  const resolved = resolveEffectScope(scope)
  if (resolved.stackId === '') {
    return { status: 'ok', runs: [] }
  }
  if (env.journalStore !== undefined) {
    return undefined
  }
  const storage = env.storage()
  if (storage === undefined) {
    return { status: 'ok', runs: [] }
  }
  let raw: string | null | Promise<string | null>
  try {
    raw = storage.getItem(journalStorageKey(scope))
  } catch (cause: unknown) {
    return {
      status: 'corrupt',
      quarantineKey: `${JOURNAL_QUARANTINE_PREFIX}${legacyEffectScopeSegment(scope)}.${env.now()}`,
      message:
        cause instanceof Error
          ? `Cannot read durable transaction journal: ${cause.message}`
          : 'Cannot read durable transaction journal.',
    }
  }
  if (typeof raw === 'string') {
    return quarantineCorruptSyncRaw(storage, scope, raw, env)
  }
  if (raw !== null) {
    raw.catch(() => undefined)
  }
  // Always defer to async JournalStore.list(prefix) so tx-run records and claims are hydrated.
  return undefined
}

/** Reads all persisted journal runs for `scope`, throwing `JournalCorruptionError` on corruption. */
export async function readJournalRunsAsync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
  options?: { readonly allowedRunIds?: ReadonlySet<string> | undefined },
): Promise<readonly JournalRunRecord[]> {
  const inspected = await inspectJournalRunsAsync(scope, env, options)
  if (inspected.status === 'corrupt') {
    throw new JournalCorruptionError(inspected.message, {
      scopeKey: resolveEffectScope(scope).stackId,
      quarantineKey: inspected.quarantineKey,
    })
  }
  return inspected.runs
}

function isUnsettledRun(run: JournalRunRecord): boolean {
  return (
    run.status === 'running' ||
    run.status === 'paused_unconfirmed' ||
    hasUnconfirmedJournalStep(run)
  )
}

function boundActiveRunsPreservingUnsettled(
  runs: readonly JournalRunRecord[],
): readonly JournalRunRecord[] {
  const active = runs.filter((run) => run.status !== 'completed' && run.status !== 'discarded')
  if (active.length <= MAX_JOURNAL_RUNS) {
    return active
  }
  const unsettled = active.filter(isUnsettledRun)
  const remainingSlots = Math.max(0, MAX_JOURNAL_RUNS - unsettled.length)
  const other = active.filter((run) => !isUnsettledRun(run)).slice(-remainingSlots)
  const keptIds = new Set([...unsettled.map((r) => r.runId), ...other.map((r) => r.runId)])
  return active.filter((run) => keptIds.has(run.runId))
}

async function cleanupObsoleteAndLegacyJournalRuns(
  scope: EffectScopeInput,
  store: JournalStore,
  activeIds: ReadonlySet<string>,
  nowMs: number,
  env: StackRuntimeEnv,
): Promise<void> {
  const persisted = await store.list<JournalRunRecord>(effectScopePrefix('tx-run', scope))
  for (const rec of persisted) {
    const segments = matchEffectScopeKey(rec.scopeKey, 'tx-run', scope, 1)
    const runId = segments?.[0]
    if (runId !== undefined && !activeIds.has(runId)) {
      await deleteJournalIndexRecord({ store, scopeKey: rec.scopeKey, nowMs })
    }
  }
  const legacyRunPrefix = `${LEGACY_TX_RUN_PREFIX}${legacyEffectScopeSegment(scope)}.`
  const legacyPersisted = await store.list<JournalRunRecord>(legacyRunPrefix)
  for (const rec of legacyPersisted) {
    if (!legacyPayloadBelongsToOtherScope(scope, rec.payload)) {
      await deleteJournalIndexRecord({ store, scopeKey: rec.scopeKey, nowMs })
    }
  }
  const storage = env.storage()
  if (storage !== undefined) {
    const legacyKey = journalStorageKey(scope)
    if ((await storage.getItem(legacyKey)) !== null) {
      await storage.removeItem(legacyKey)
    }
  }
}

/**
 * Persists the active journal run list for `scope` inside `JournalStore` (`v2|tx-run|...`),
 * failing closed if storage is unavailable or corrupt. Never evicts unsettled runs.
 */
export async function writeJournalRunsAsync(
  scope: EffectScopeInput,
  runs: readonly JournalRunRecord[],
  env: StackRuntimeEnv,
): Promise<void> {
  const resolved = resolveEffectScope(scope)
  if (resolved.stackId === '') {
    return
  }
  const allowedRunIds = new Set(runs.map((run) => run.runId))
  const existing = await inspectJournalRunsAsync(scope, env, { allowedRunIds })
  if (existing.status === 'corrupt') {
    throw new JournalCorruptionError(existing.message, {
      scopeKey: resolved.stackId,
      quarantineKey: existing.quarantineKey,
    })
  }
  const active = boundActiveRunsPreservingUnsettled(runs)
  const store = createStackMutationJournalStore(env)
  const nowMs = env.now()
  try {
    const activeIds = new Set(active.map((run) => run.runId))
    for (const run of active) {
      await putJournalIndexRecord({
        store,
        scopeKey: transactionRunScopeKey(scope, run.runId),
        payload: run,
        nowMs,
        idPrefix: 'txr',
      })
    }
    await cleanupObsoleteAndLegacyJournalRuns(scope, store, activeIds, nowMs, env)
  } catch (cause: unknown) {
    if (cause instanceof CheckpointWriteError || cause instanceof AttemptConflictError) {
      throw cause
    }
    throw new CheckpointWriteError('Cannot persist durable transaction journal.', {
      scopeKey: resolved.stackId,
      cause,
    })
  }
}

interface ReceiptToken {
  readonly scopeKey: string
  readonly attemptId: string
  readonly revision: string
}

/** Builds the canonical `stepOutputs[stepId]` payload (`units` + `idMap`) for a `forEach` step. */
export function buildForEachStepOutput(subUnits: readonly JournalSubUnitRecord[]): {
  readonly units: readonly {
    readonly unitKey: string
    readonly tempId?: string | undefined
    readonly serverId?: string | undefined
    readonly status: string
  }[]
  readonly idMap: Readonly<Record<string, string>>
} {
  const idMap: Record<string, string> = {}
  const units = subUnits.map((u) => {
    if (u.tempId !== undefined && u.serverId !== undefined && u.serverId !== '') {
      idMap[u.tempId] = u.serverId
    }
    return {
      unitKey: u.unitKey,
      ...(u.tempId !== undefined ? { tempId: u.tempId } : {}),
      ...(u.serverId !== undefined ? { serverId: u.serverId } : {}),
      status: u.status,
    }
  })
  return { units, idMap }
}

/** Captures the canonical `stepOutputs[stepId]` object from an orchestration step reply. */
export function captureTransactionStepOutput(reply: unknown, extracted: unknown): unknown {
  if (isPlainRecord(reply) && extracted !== undefined && extracted !== reply) {
    return { ...reply, value: extracted }
  }
  return extracted !== undefined ? extracted : reply
}

function extractRecoveredDirectStepOutput(
  step: JournalStepRecord,
  claimOutput: unknown,
): { readonly found: true; readonly value: unknown } | { readonly found: false } {
  if (claimOutput === undefined) {
    return { found: false }
  }
  if (step.kind === 'printLabel') {
    return { found: true, value: claimOutput }
  }
  if (isPlainRecord(claimOutput)) {
    if ('stepOutput' in claimOutput && claimOutput['stepOutput'] !== undefined) {
      return { found: true, value: claimOutput['stepOutput'] }
    }
    if ('reply' in claimOutput || 'extracted' in claimOutput) {
      return {
        found: true,
        value: captureTransactionStepOutput(claimOutput['reply'], claimOutput['extracted']),
      }
    }
  }
  return { found: true, value: claimOutput }
}

function extractRecoveredSubUnitServerId(claimOutput: unknown): {
  readonly serverId?: string | undefined
  readonly missingRequired: boolean
} {
  if (!isPlainRecord(claimOutput)) {
    return { missingRequired: false }
  }
  const rawServerId = claimOutput['serverId']
  const serverId =
    typeof rawServerId === 'string' && rawServerId.trim() !== '' ? rawServerId.trim() : undefined
  const requiresServerId = claimOutput['requiresServerId'] === true
  return {
    ...(serverId !== undefined ? { serverId } : {}),
    missingRequired: requiresServerId && serverId === undefined,
  }
}

function recoverConfirmedSubUnitFromReceipt(
  unit: JournalSubUnitRecord,
  claim: JournalRecord<unknown, unknown>,
  now: number,
  receiptsToRelease: ReceiptToken[],
): {
  readonly unit: JournalSubUnitRecord
  readonly hadInFlight: boolean
  readonly recoveredConfirmed: boolean
} {
  const extracted = extractRecoveredSubUnitServerId(claim.output)
  const restoredServerId = extracted.serverId ?? unit.serverId
  if (extracted.missingRequired && restoredServerId === undefined) {
    return {
      hadInFlight: true,
      recoveredConfirmed: false,
      unit: {
        ...unit,
        scopeKey: claim.scopeKey,
        attemptId: claim.attemptId,
        revision: claim.revision,
        status: 'uncertain',
        message:
          'Confirmed unit receipt is missing required JD Edwards server ID. Verify in JD Edwards before continuing dependent steps.',
        updatedAt: now,
      },
    }
  }
  receiptsToRelease.push({
    scopeKey: claim.scopeKey,
    attemptId: claim.attemptId,
    revision: claim.revision,
  })
  return {
    hadInFlight: false,
    recoveredConfirmed: true,
    unit: {
      ...unit,
      status: 'confirmed',
      attemptId: undefined,
      revision: undefined,
      ...(restoredServerId !== undefined ? { serverId: restoredServerId } : {}),
      message: claim.message ?? 'Recovered confirmed unit from durable receipt.',
      updatedAt: now,
    },
  }
}

function recoverSingleSubUnitFromClaim(
  unit: JournalSubUnitRecord,
  claim: JournalRecord<unknown, unknown> | null,
  now: number,
  receiptsToRelease: ReceiptToken[],
): {
  readonly unit: JournalSubUnitRecord
  readonly hadInFlight: boolean
  readonly recoveredConfirmed: boolean
} {
  if (claim !== null && claim.status === 'confirmed' && unit.status !== 'confirmed') {
    return recoverConfirmedSubUnitFromReceipt(unit, claim, now, receiptsToRelease)
  }
  const hasBlocking = claim !== null && isBlockingStatus(claim.status)
  if (!hasBlocking && !isJournalStepInFlight(unit)) {
    return { unit, hadInFlight: false, recoveredConfirmed: false }
  }
  const claimPatch = hasBlocking
    ? { scopeKey: claim.scopeKey, attemptId: claim.attemptId, revision: claim.revision }
    : {}
  return {
    hadInFlight: true,
    recoveredConfirmed: false,
    unit: {
      ...unit,
      ...claimPatch,
      status: 'uncertain',
      message:
        'Session closed or interrupted while this unit was in flight. Verify in JD Edwards before retrying or continuing.',
      updatedAt: now,
    },
  }
}

async function readClaimWithLegacyFallback(
  store: JournalStore,
  explicitScopeKey: string | undefined,
  v2Key: string,
  legacyKey: string,
): Promise<JournalRecord<unknown, unknown> | null> {
  if (explicitScopeKey !== undefined) {
    return store.read(explicitScopeKey)
  }
  const v2Rec = await store.read(v2Key)
  const legacyRec = legacyKey !== '' && legacyKey !== v2Key ? await store.read(legacyKey) : null
  const v2Active =
    v2Rec !== null && (v2Rec.status === 'confirmed' || isBlockingStatus(v2Rec.status))
  const legacyActive =
    legacyRec !== null && (legacyRec.status === 'confirmed' || isBlockingStatus(legacyRec.status))
  if (v2Active && legacyActive) {
    return {
      ...v2Rec,
      status: 'quarantined',
      quarantineReason: `Ambiguous transaction claims exist for both "${v2Rec.scopeKey}" and legacy "${legacyRec.scopeKey}". Verify in JD Edwards before continuing.`,
    }
  }
  return v2Rec ?? legacyRec
}

async function recoverSubUnitsWithJournalStore(
  run: JournalRunRecord,
  stepId: string,
  subUnits: readonly JournalSubUnitRecord[],
  store: JournalStore,
  now: number,
  receiptsToRelease: ReceiptToken[],
): Promise<{
  readonly subUnits: readonly JournalSubUnitRecord[]
  readonly hadInFlight: boolean
  readonly recoveredConfirmed: boolean
}> {
  let hadInFlight = false
  let recoveredConfirmed = false
  const recoveredUnits: JournalSubUnitRecord[] = []
  const runScope = journalRunEffectScope(run)
  for (const unit of subUnits) {
    const claim = await readClaimWithLegacyFallback(
      store,
      unit.scopeKey,
      transactionSubUnitScopeKey(runScope, run.runId, stepId, unit.unitKey),
      legacyTxClaimScopeKey('unit', runScope, run.runId, stepId, unit.unitKey),
    )
    const next = recoverSingleSubUnitFromClaim(unit, claim, now, receiptsToRelease)
    hadInFlight = hadInFlight || next.hadInFlight
    recoveredConfirmed = recoveredConfirmed || next.recoveredConfirmed
    recoveredUnits.push(next.unit)
  }
  return { subUnits: recoveredUnits, hadInFlight, recoveredConfirmed }
}

async function recoverMediaStepBlobsWithJournalStore(options: {
  readonly run: JournalRunRecord
  readonly step: JournalStepRecord
  readonly store: JournalStore
  readonly now: number
  readonly receiptsToRelease: ReceiptToken[]
}): Promise<{
  readonly blobRefs: readonly JournalBlobRef[]
  readonly hadInFlight: boolean
  readonly recoveredConfirmed: boolean
  readonly tokenPatch: Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>>
}> {
  const { run, step, store, receiptsToRelease } = options
  let hadInFlight = false
  let recoveredConfirmed = false
  let tokenPatch: Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>> = {}
  const updatedRefs: JournalBlobRef[] = []
  const runScope = journalRunEffectScope(run)

  for (const ref of run.blobRefs) {
    if (ref.stepId !== step.stepId || ref.uploaded) {
      updatedRefs.push(ref)
      continue
    }
    const claim = await readClaimWithLegacyFallback(
      store,
      ref.scopeKey,
      transactionBlobScopeKey(runScope, run.runId, step.stepId, ref.blobId),
      legacyTxClaimScopeKey('blob', runScope, run.runId, step.stepId, ref.blobId),
    )
    if (claim !== null && claim.status === 'confirmed') {
      recoveredConfirmed = true
      receiptsToRelease.push({
        scopeKey: claim.scopeKey,
        attemptId: claim.attemptId,
        revision: claim.revision,
      })
      updatedRefs.push({
        ...ref,
        uploaded: true,
        status: 'confirmed',
        scopeKey: undefined,
        attemptId: undefined,
        revision: undefined,
        message: claim.message ?? 'Recovered confirmed attachment upload from durable receipt.',
      })
      continue
    }
    if (claim !== null && isBlockingStatus(claim.status)) {
      hadInFlight = true
      if (tokenPatch.scopeKey === undefined) {
        tokenPatch = {
          scopeKey: claim.scopeKey,
          attemptId: claim.attemptId,
          revision: claim.revision,
        }
      }
      updatedRefs.push({
        ...ref,
        status: 'uncertain',
        scopeKey: claim.scopeKey,
        attemptId: claim.attemptId,
        revision: claim.revision,
        message:
          claim.message ??
          'Session interrupted while uploading this attachment. Verify in JD Edwards before retrying or continuing.',
      })
      continue
    }
    updatedRefs.push(ref)
  }

  return { blobRefs: updatedRefs, hadInFlight, recoveredConfirmed, tokenPatch }
}

function stepClaimScopeKeys(
  run: JournalRunRecord,
  step: JournalStepRecord,
): { readonly v2Key: string; readonly legacyKey: string } | undefined {
  const runScope = journalRunEffectScope(run)
  if (step.kind === 'orchestration') {
    return {
      v2Key: transactionStepScopeKey(runScope, run.runId, step.stepId),
      legacyKey: legacyTxClaimScopeKey('step', runScope, run.runId, step.stepId),
    }
  }
  if (step.kind === 'printLabel') {
    return {
      v2Key: transactionPrintScopeKey(runScope, run.runId, step.stepId),
      legacyKey: legacyTxClaimScopeKey('print', runScope, run.runId, step.stepId),
    }
  }
  return undefined
}

interface StepRecoveryOutcome {
  readonly step: JournalStepRecord
  readonly blobRefs: readonly JournalBlobRef[]
  readonly hadInFlight: boolean
  readonly recoveredConfirmed: boolean
  readonly hasRecoveredOutput?: boolean | undefined
  readonly recoveredOutput?: unknown
}

async function recoverDirectStepClaim(
  run: JournalRunRecord,
  step: JournalStepRecord,
  store: JournalStore,
  now: number,
  receiptsToRelease: ReceiptToken[],
): Promise<{
  readonly confirmedStep?: JournalStepRecord | undefined
  readonly hasRecoveredOutput?: boolean | undefined
  readonly recoveredOutput?: unknown
  readonly hadInFlight: boolean
  readonly missingOutputMessage?: string | undefined
  readonly tokenPatch: Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>>
}> {
  const keys = stepClaimScopeKeys(run, step)
  if (keys === undefined) {
    return { hadInFlight: false, tokenPatch: {} }
  }
  const claim = await readClaimWithLegacyFallback(store, step.scopeKey, keys.v2Key, keys.legacyKey)
  if (claim !== null && claim.status === 'confirmed' && step.status !== 'confirmed') {
    const existingOutput = run.stepOutputs[step.stepId]
    const extracted = extractRecoveredDirectStepOutput(step, claim.output)
    if (!extracted.found && existingOutput === undefined) {
      // Do NOT release the confirmed receipt or advance dependent steps when required step output is absent.
      return {
        hadInFlight: true,
        missingOutputMessage:
          'Confirmed step receipt is missing its captured output. Verify in JD Edwards and supply the confirmed output before continuing dependent steps.',
        tokenPatch: {
          scopeKey: claim.scopeKey,
          attemptId: claim.attemptId,
          revision: claim.revision,
        },
      }
    }
    receiptsToRelease.push({
      scopeKey: claim.scopeKey,
      attemptId: claim.attemptId,
      revision: claim.revision,
    })
    return {
      hadInFlight: false,
      tokenPatch: {},
      ...(extracted.found ? { hasRecoveredOutput: true, recoveredOutput: extracted.value } : {}),
      confirmedStep: {
        ...step,
        status: 'confirmed',
        attemptId: undefined,
        revision: undefined,
        message: claim.message ?? 'Recovered confirmed step from durable receipt.',
        updatedAt: now,
      },
    }
  }
  if (claim !== null && isBlockingStatus(claim.status)) {
    return {
      hadInFlight: true,
      tokenPatch: {
        scopeKey: claim.scopeKey,
        attemptId: claim.attemptId,
        revision: claim.revision,
      },
    }
  }
  return { hadInFlight: false, tokenPatch: {} }
}

async function recoverStepWithJournalStore(
  run: JournalRunRecord,
  step: JournalStepRecord,
  store: JournalStore,
  now: number,
  receiptsToRelease: ReceiptToken[],
): Promise<StepRecoveryOutcome> {
  let hadInFlight = isJournalStepInFlight(step)
  let recoveredConfirmed = false
  let tokenPatch: Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>> = {}
  let blobRefs = run.blobRefs

  const direct = await recoverDirectStepClaim(run, step, store, now, receiptsToRelease)
  if (direct.confirmedStep !== undefined) {
    return {
      hadInFlight: false,
      recoveredConfirmed: true,
      blobRefs,
      step: direct.confirmedStep,
      ...(direct.hasRecoveredOutput === true
        ? { hasRecoveredOutput: true, recoveredOutput: direct.recoveredOutput }
        : {}),
    }
  }
  if (direct.hadInFlight) {
    hadInFlight = true
    tokenPatch = direct.tokenPatch
  }

  if (step.kind === 'mediaUpload') {
    const media = await recoverMediaStepBlobsWithJournalStore({
      run,
      step,
      store,
      now,
      receiptsToRelease,
    })
    blobRefs = media.blobRefs
    recoveredConfirmed = media.recoveredConfirmed
    if (media.hadInFlight) {
      hadInFlight = true
      tokenPatch = media.tokenPatch
    } else if (
      media.recoveredConfirmed &&
      blobRefs.every((ref) => ref.stepId !== step.stepId || ref.uploaded)
    ) {
      const uploadedCount = blobRefs.filter(
        (ref) => ref.stepId === step.stepId && ref.uploaded,
      ).length
      return {
        hadInFlight: false,
        recoveredConfirmed: true,
        blobRefs,
        hasRecoveredOutput: true,
        recoveredOutput: { uploadedCount },
        step: {
          ...step,
          status: 'confirmed',
          scopeKey: undefined,
          attemptId: undefined,
          revision: undefined,
          message: 'Recovered confirmed attachments from durable receipt.',
          updatedAt: now,
        },
      }
    }
  }

  return finalizeStepRecoveryWithSubUnits({
    run,
    step,
    store,
    now,
    receiptsToRelease,
    blobRefs,
    hadInFlight,
    recoveredConfirmed,
    tokenPatch,
    missingOutputMessage: direct.missingOutputMessage,
  })
}

function buildFinalStepRecoveryOutcome(options: {
  readonly step: JournalStepRecord
  readonly subUnits: readonly JournalSubUnitRecord[] | undefined
  readonly blobRefs: readonly JournalBlobRef[]
  readonly hadInFlight: boolean
  readonly recoveredConfirmed: boolean
  readonly hasForEachOutput: boolean
  readonly forEachOutput: unknown
  readonly tokenPatch: Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>>
  readonly missingOutputMessage?: string | undefined
  readonly now: number
}): StepRecoveryOutcome {
  const {
    step,
    subUnits,
    blobRefs,
    hadInFlight,
    recoveredConfirmed,
    hasForEachOutput,
    forEachOutput,
    tokenPatch,
    missingOutputMessage,
    now,
  } = options
  const outputPatch = hasForEachOutput
    ? { hasRecoveredOutput: true as const, recoveredOutput: forEachOutput }
    : {}
  if (!hadInFlight) {
    return {
      step: subUnits !== step.subUnits ? { ...step, subUnits, updatedAt: now } : step,
      blobRefs,
      hadInFlight: false,
      recoveredConfirmed,
      ...outputPatch,
    }
  }
  return {
    hadInFlight: true,
    recoveredConfirmed,
    blobRefs,
    ...outputPatch,
    step: {
      ...step,
      ...tokenPatch,
      ...(subUnits !== undefined ? { subUnits } : {}),
      status: 'uncertain',
      message:
        missingOutputMessage ??
        'Session closed or interrupted while this step was in flight. Verify in JD Edwards before retrying or continuing.',
      updatedAt: now,
    },
  }
}

async function finalizeStepRecoveryWithSubUnits(options: {
  readonly run: JournalRunRecord
  readonly step: JournalStepRecord
  readonly store: JournalStore
  readonly now: number
  readonly receiptsToRelease: ReceiptToken[]
  readonly blobRefs: readonly JournalBlobRef[]
  readonly hadInFlight: boolean
  readonly recoveredConfirmed: boolean
  readonly tokenPatch: Partial<Pick<JournalStepRecord, 'scopeKey' | 'attemptId' | 'revision'>>
  readonly missingOutputMessage?: string | undefined
}): Promise<StepRecoveryOutcome> {
  const { run, step, store, now, receiptsToRelease, blobRefs, tokenPatch, missingOutputMessage } =
    options
  let hadInFlight = options.hadInFlight
  let recoveredConfirmed = options.recoveredConfirmed
  let subUnits = step.subUnits
  let forEachOutput: unknown
  let hasForEachOutput = false

  if (subUnits !== undefined) {
    const units = await recoverSubUnitsWithJournalStore(
      run,
      step.stepId,
      subUnits,
      store,
      now,
      receiptsToRelease,
    )
    subUnits = units.subUnits
    recoveredConfirmed = recoveredConfirmed || units.recoveredConfirmed
    if (units.recoveredConfirmed) {
      forEachOutput = buildForEachStepOutput(subUnits)
      hasForEachOutput = true
    }
    if (units.hadInFlight) {
      hadInFlight = true
    } else if (units.recoveredConfirmed && subUnits.every((unit) => unit.status === 'confirmed')) {
      return {
        hadInFlight: false,
        recoveredConfirmed: true,
        blobRefs,
        hasRecoveredOutput: true,
        recoveredOutput: forEachOutput,
        step: {
          ...step,
          status: 'confirmed',
          attemptId: undefined,
          revision: undefined,
          subUnits,
          message: `Recovered ${subUnits.length} confirmed unit(s) from durable receipt.`,
          updatedAt: now,
        },
      }
    }
  }

  return buildFinalStepRecoveryOutcome({
    step,
    subUnits,
    blobRefs,
    hadInFlight,
    recoveredConfirmed,
    hasForEachOutput,
    forEachOutput,
    tokenPatch,
    missingOutputMessage,
    now,
  })
}

function advanceConfirmedStepIndex(
  startIndex: number,
  steps: readonly JournalStepRecord[],
): number {
  let idx = startIndex
  while (idx < steps.length && steps[idx]?.status === 'confirmed') {
    idx += 1
  }
  return idx
}

function resolveRecoveredRunStatus(
  hadInFlight: boolean,
  nextStepIndex: number,
  totalSteps: number,
  recoveredConfirmed: boolean,
): 'paused_unconfirmed' | 'completed' | 'paused_failed' {
  if (hadInFlight) {
    return 'paused_unconfirmed'
  }
  if (nextStepIndex >= totalSteps && recoveredConfirmed) {
    return 'completed'
  }
  return 'paused_failed'
}

async function recoverSingleRunAsync(
  run: JournalRunRecord,
  store: JournalStore,
  now: number,
  receiptsToRelease: ReceiptToken[],
): Promise<JournalRunRecord> {
  if (run.status !== 'running' && run.status !== 'paused_unconfirmed') {
    return run
  }
  let hadInFlight = false
  let recoveredConfirmed = false
  let currentBlobRefs = run.blobRefs
  let nextStepOutputs: Record<string, unknown> = { ...run.stepOutputs }
  const recoveredSteps: JournalStepRecord[] = []
  for (const step of run.steps) {
    const recovered = await recoverStepWithJournalStore(
      { ...run, blobRefs: currentBlobRefs, stepOutputs: nextStepOutputs },
      step,
      store,
      now,
      receiptsToRelease,
    )
    currentBlobRefs = recovered.blobRefs
    hadInFlight = hadInFlight || recovered.hadInFlight
    recoveredConfirmed = recoveredConfirmed || recovered.recoveredConfirmed
    if (recovered.hasRecoveredOutput === true) {
      nextStepOutputs = { ...nextStepOutputs, [step.stepId]: recovered.recoveredOutput }
    }
    recoveredSteps.push(recovered.step)
  }

  if (run.status === 'paused_unconfirmed' && !recoveredConfirmed) {
    return run
  }
  const nextStepIndex = advanceConfirmedStepIndex(run.currentStepIndex, recoveredSteps)
  const nextStatus = resolveRecoveredRunStatus(
    hadInFlight,
    nextStepIndex,
    recoveredSteps.length,
    recoveredConfirmed,
  )
  return {
    ...run,
    revision: createUniqueToken('txrev'),
    status: nextStatus,
    currentStepIndex: nextStatus === 'completed' ? recoveredSteps.length : nextStepIndex,
    steps: recoveredSteps,
    stepOutputs: nextStepOutputs,
    blobRefs: currentBlobRefs,
    updatedAt: now,
  }
}

/**
 * Recovers persisted journal runs after a reload or crash.
 * Any step, sub-unit, blob, or print claim with a retained `'confirmed'` receipt promotes
 * cleanly to `'confirmed'` without double-dispatch or false `'uncertain'` alarms. Any in-flight
 * or blocking claim transitions to `uncertain` / `paused_unconfirmed` and NEVER auto-replays.
 */
export async function recoverInterruptedRunsAsync(
  scope: EffectScopeInput,
  env: StackRuntimeEnv,
): Promise<readonly JournalRunRecord[]> {
  return withJournalLock(scope, env, async () => {
    const existing = await readJournalRunsAsync(scope, env)
    if (existing.length === 0) {
      return []
    }
    const store = createStackMutationJournalStore(env)
    const now = env.now()
    let mutated = false
    const receiptsToRelease: ReceiptToken[] = []
    const recovered: JournalRunRecord[] = []
    for (const run of existing) {
      const next = await recoverSingleRunAsync(run, store, now, receiptsToRelease)
      if (next !== run) {
        mutated = true
      }
      recovered.push(next)
    }
    if (mutated) {
      await writeJournalRunsAsync(scope, recovered, env)
    }
    for (const token of receiptsToRelease) {
      await bestEffortReleaseTerminalRecord({ store, token, env })
    }
    return boundActiveRunsPreservingUnsettled(recovered)
  })
}

export interface CommitJournalRunOptions {
  /**
   * Required when updating an existing persisted run; must match the currently stored `revision`.
   * Omit only when creating a brand-new run (`runId` not yet persisted).
   */
  readonly expectedRevision?: string | undefined
}

export interface CommitJournalRunResult {
  readonly run: JournalRunRecord
  readonly activeRuns: readonly JournalRunRecord[]
}

/**
 * Atomically commits a `JournalRunRecord` under cross-tab Web Lock + compare-and-swap revision
 * checking, eliminating last-writer-wins overwrites and concurrent double-dispatch.
 */
export async function commitJournalRunAsync(
  run: JournalRunRecord,
  env: StackRuntimeEnv,
  options?: CommitJournalRunOptions,
): Promise<CommitJournalRunResult> {
  const runScope = journalRunEffectScope(run)
  return withJournalLock(runScope, env, async () => {
    const existing = await readJournalRunsAsync(runScope, env, {
      allowedRunIds: new Set([run.runId]),
    })
    const current = existing.find((entry) => entry.runId === run.runId)
    const expectedRevision = options?.expectedRevision
    if (current !== undefined) {
      if (expectedRevision === undefined || current.revision !== expectedRevision) {
        throw new AttemptConflictError(
          `Revision mismatch while committing transaction run "${run.runId}".`,
          {
            scopeKey: run.runId,
            expectedRevision,
            actualRevision: current.revision,
          },
        )
      }
    } else if (expectedRevision !== undefined) {
      throw new AttemptConflictError(
        `Transaction run "${run.runId}" no longer exists for revision "${expectedRevision}".`,
        {
          scopeKey: run.runId,
          expectedRevision,
        },
      )
    }
    const committed: JournalRunRecord = {
      ...run,
      revision: createUniqueToken('txrev'),
    }
    const next =
      current !== undefined
        ? existing.map((entry) => (entry.runId === committed.runId ? committed : entry))
        : [...existing, committed]
    await writeJournalRunsAsync(runScope, next, env)
    return {
      run: committed,
      activeRuns: boundActiveRunsPreservingUnsettled(next),
    }
  })
}

/** Updates one step inside `run` immutably. */
export function updateJournalStep(
  run: JournalRunRecord,
  stepIndex: number,
  patch: Partial<JournalStepRecord>,
  runPatch: Partial<
    Pick<JournalRunRecord, 'status' | 'currentStepIndex' | 'stepOutputs' | 'blobRefs'>
  >,
  now: number,
): JournalRunRecord {
  const steps = run.steps.map((step, idx) =>
    idx === stepIndex ? { ...step, ...patch, updatedAt: now } : step,
  )
  return {
    ...run,
    ...runPatch,
    steps,
    updatedAt: now,
  }
}

/** Checks whether a run has any step, sub-unit, or blob in `uncertain` or in-flight `pending` status requiring reconciliation. */
export function hasUnconfirmedJournalStep(run: JournalRunRecord): boolean {
  return (
    run.status === 'paused_unconfirmed' ||
    run.steps.some(
      (step) =>
        step.status === 'uncertain' ||
        isJournalStepInFlight(step) ||
        step.subUnits?.some((u) => u.status === 'uncertain' || isJournalStepInFlight(u)) === true,
    ) ||
    run.blobRefs.some(
      (ref) =>
        !ref.uploaded &&
        (ref.status === 'uncertain' ||
          (ref.status === 'pending' && typeof ref.attemptId === 'string' && ref.attemptId !== '')),
    )
  )
}
