import {
  CheckpointWriteError,
  createKeyValueJournalStore,
  isBlockingStatus,
  releaseTerminalRecord,
  type AttemptToken,
  type JournalDataEntry,
  type JournalDataPutResult,
  type JournalDataStore,
  type JournalRecord,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { createIndexedDbJournalStore } from '@tamesystems/durable-effects/indexeddb'

import type { BulkLedgerRecord, MutationCheckpoint, StackRuntimeEnv } from './bulk-recovery.ts'
import { upcastDurableBulkLedgerPayload, upcastDurableCheckpointPayload } from './durable-domain.ts'
import type { DurableWriteIntent } from './durable-write-capability.ts'
import {
  EXECUTION_ENVELOPE_SCHEMA_VERSION,
  type SessionExecutionEnvelope,
} from './execution-envelope.ts'
import {
  effectScopeKey,
  parseEffectScopeKey,
  resolveEffectScope,
  type EffectScopeInput,
} from './scope-key.ts'

// Selective `@tamesystems/durable-effects` `JournalStore` adapter for Stack mutation checkpoints,
// bulk ledgers, transaction steps/sub-units, offline entries, and confined scripts.

export interface MutationCheckpointPayload {
  readonly schemaVersion?: number | undefined
  readonly specId: string
  readonly branchPlant?: string | undefined
  readonly bindingKey: string
  readonly orchestration: string
  readonly label: string
  readonly inputsSummary: string
  readonly unitId?: string | undefined
  readonly resolvedInputs?: Readonly<Record<string, unknown>> | undefined
  readonly mappedPayload?: unknown
  readonly intent?: DurableWriteIntent | undefined
  readonly baselineRows?: readonly Readonly<Record<string, unknown>>[] | undefined
  readonly reconcileInputs?: Readonly<Record<string, unknown>> | undefined
  readonly executionEnvelope?: SessionExecutionEnvelope | undefined
}

export interface BulkLedgerPayload {
  readonly schemaVersion?: number | undefined
  readonly ownerId: string
  readonly executionEnvelope?: SessionExecutionEnvelope | undefined
  readonly specId: string
  readonly branchPlant?: string | undefined
  readonly label: string
  readonly bindingKey?: string | undefined
  readonly orchestration?: string | undefined
  readonly rowIndex?: number | undefined
  readonly rowKey?: string | undefined
  readonly inputsSummary?: string | undefined
  readonly resolvedInputs?: Readonly<Record<string, unknown>> | undefined
  readonly intent?: DurableWriteIntent | undefined
  readonly total: number
  readonly completed: number
  readonly succeeded: number
  readonly failed: number
}

let fallbackTokenCounter = 0

/** Generates a collision-resistant identifier across reloads and frozen clocks. */
export function createUniqueToken(prefix: string): string {
  const maybeCrypto = (globalThis as { readonly crypto?: { readonly randomUUID?: () => string } })
    .crypto
  if (typeof maybeCrypto?.randomUUID === 'function') {
    return `${prefix}-${maybeCrypto.randomUUID()}`
  }
  fallbackTokenCounter += 1
  const rand = Math.random().toString(36).slice(2, 10)
  return `${prefix}-${Date.now().toString(36)}-${fallbackTokenCounter.toString(36)}-${rand}`
}

export function mutationCheckpointScopeKey(scope: EffectScopeInput): string {
  return effectScopeKey('mutation-checkpoint', scope)
}

/**
 * Canonical durable claim key for a PLC tag write. Binds stack/branch scope, JDE environment,
 * host target identity (Ignition base path + connection profile + station key), and tag path.
 */
export function tagWriteScopeKey(
  scope: EffectScopeInput,
  environment: string,
  targetIdentity: string,
  tagPath: string,
): string {
  return effectScopeKey('tag-write', scope, environment, targetIdentity, tagPath)
}

/** Canonical prefix listing every unresolved tag-write claim for one environment + station/station target. */
export function tagWriteScopePrefix(
  scope: EffectScopeInput,
  environment: string,
  targetIdentity: string,
): string {
  return `${effectScopeKey('tag-write', scope, environment, targetIdentity)}|`
}

export function bulkLedgerScopeKey(scope: EffectScopeInput): string {
  return effectScopeKey('bulk-ledger', scope)
}

/**
 * Destination-bound bulk claim key including JDE environment, user ID, and host target identity
 * (M3 / GC-2.5) so concurrent sessions across environments/users/targets never collide.
 */
export function bulkLedgerDestinationScopeKey(
  scope: EffectScopeInput,
  identity: {
    readonly environment: string
    readonly userId: string
    readonly targetIdentity: string
  },
): string {
  return effectScopeKey(
    'bulk-ledger',
    scope,
    identity.environment.trim() || 'UNKNOWN',
    identity.userId.trim() || 'ANONYMOUS',
    identity.targetIdentity.trim() || 'default',
  )
}

/**
 * Destination-bound ZPL label print claim key including JDE environment, user ID, host target
 * identity, and resolved Zebra printer endpoint (M3 / GC-2.5).
 */
export function printLabelScopeKey(
  scope: EffectScopeInput,
  identity: {
    readonly environment: string
    readonly userId: string
    readonly targetIdentity: string
    readonly printerEndpoint?: string | undefined
  },
): string {
  const printer = identity.printerEndpoint?.trim() || 'default-printer'
  return effectScopeKey(
    'mutation-checkpoint',
    scope,
    identity.environment,
    identity.userId,
    identity.targetIdentity,
    printer,
  )
}

export function effectScopeSpecId(scope: EffectScopeInput): string {
  return resolveEffectScope(scope).stackId
}

function isCheckpointPayload(raw: unknown): raw is MutationCheckpointPayload {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return false
  }
  const p = raw as Partial<MutationCheckpointPayload>
  return (
    p.schemaVersion === EXECUTION_ENVELOPE_SCHEMA_VERSION &&
    typeof p.specId === 'string' &&
    typeof p.bindingKey === 'string' &&
    typeof p.orchestration === 'string' &&
    typeof p.label === 'string' &&
    typeof p.inputsSummary === 'string'
  )
}

function isBulkLedgerPayload(raw: unknown): raw is BulkLedgerPayload {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return false
  }
  const p = raw as Partial<BulkLedgerPayload>
  return (
    p.schemaVersion === EXECUTION_ENVELOPE_SCHEMA_VERSION &&
    typeof p.ownerId === 'string' &&
    typeof p.specId === 'string' &&
    typeof p.label === 'string' &&
    typeof p.total === 'number' &&
    typeof p.completed === 'number' &&
    typeof p.succeeded === 'number' &&
    typeof p.failed === 'number'
  )
}

function extractOptionalCheckpointFields(
  payload: MutationCheckpointPayload,
): Partial<MutationCheckpoint> {
  return {
    ...(payload.schemaVersion !== undefined ? { schemaVersion: payload.schemaVersion } : {}),
    ...(payload.branchPlant !== undefined ? { branchPlant: payload.branchPlant } : {}),
    ...(payload.unitId !== undefined ? { unitId: payload.unitId } : {}),
    ...(payload.resolvedInputs !== undefined ? { resolvedInputs: payload.resolvedInputs } : {}),
    ...(payload.mappedPayload !== undefined ? { mappedPayload: payload.mappedPayload } : {}),
    ...(payload.intent !== undefined ? { intent: payload.intent } : {}),
    ...(payload.baselineRows !== undefined ? { baselineRows: payload.baselineRows } : {}),
    ...(payload.reconcileInputs !== undefined ? { reconcileInputs: payload.reconcileInputs } : {}),
    ...(payload.executionEnvelope !== undefined
      ? { executionEnvelope: payload.executionEnvelope }
      : {}),
  }
}

/** Projects an unresolved `JournalRecord` back into the public `MutationCheckpoint` shape. */
export function journalRecordToMutationCheckpoint(
  specId: string,
  record: JournalRecord<MutationCheckpointPayload, undefined> | null,
): MutationCheckpoint | undefined {
  if (record === null || !isBlockingStatus(record.status)) {
    return undefined
  }
  const token = {
    scopeKey: record.scopeKey,
    attemptId: record.attemptId,
    revision: record.revision,
  }
  const upcasted =
    record.status === 'quarantined' ? undefined : upcastDurableCheckpointPayload(record.payload)
  if (upcasted === undefined || !isCheckpointPayload(upcasted)) {
    return {
      specId,
      ...token,
      quarantined: true,
      bindingKey: '',
      orchestration: 'unknown',
      label: 'Previous update',
      inputsSummary: 'Corrupt or unrecognized checkpoint record',
      status: 'quarantined',
      message:
        record.quarantineReason ??
        'A previously saved update checkpoint could not be read. Verify in JD Edwards before sending another write.',
      updatedAt: record.updatedAtMs,
    }
  }
  return {
    specId: upcasted.specId,
    ...token,
    bindingKey: upcasted.bindingKey,
    orchestration: upcasted.orchestration,
    label: upcasted.label,
    inputsSummary: upcasted.inputsSummary,
    ...extractOptionalCheckpointFields(upcasted),
    status: record.status === 'pending' ? 'pending' : 'uncertain',
    message: record.message ?? 'Waiting for EnterpriseOne to confirm this update.',
    updatedAt: record.updatedAtMs,
  }
}

function extractOptionalBulkLedgerFields(payload: BulkLedgerPayload): Partial<BulkLedgerRecord> {
  return {
    ...(payload.schemaVersion !== undefined ? { schemaVersion: payload.schemaVersion } : {}),
    ...(payload.executionEnvelope !== undefined
      ? { executionEnvelope: payload.executionEnvelope }
      : {}),
    ...(payload.branchPlant !== undefined ? { branchPlant: payload.branchPlant } : {}),
    ...(payload.bindingKey !== undefined ? { bindingKey: payload.bindingKey } : {}),
    ...(payload.orchestration !== undefined ? { orchestration: payload.orchestration } : {}),
    ...(payload.rowIndex !== undefined ? { rowIndex: payload.rowIndex } : {}),
    ...(payload.rowKey !== undefined ? { rowKey: payload.rowKey } : {}),
    ...(payload.inputsSummary !== undefined ? { inputsSummary: payload.inputsSummary } : {}),
    ...(payload.resolvedInputs !== undefined ? { resolvedInputs: payload.resolvedInputs } : {}),
    ...(payload.intent !== undefined ? { intent: payload.intent } : {}),
  }
}

/** Projects an unresolved `JournalRecord` back into the public `BulkLedgerRecord` shape. */
export function journalRecordToBulkLedger(
  specId: string,
  record: JournalRecord<BulkLedgerPayload, unknown> | null,
): BulkLedgerRecord | undefined {
  if (record === null || !isBlockingStatus(record.status)) {
    return undefined
  }
  const token = {
    scopeKey: record.scopeKey,
    attemptId: record.attemptId,
    revision: record.revision,
  }
  const upcasted =
    record.status === 'quarantined' ? undefined : upcastDurableBulkLedgerPayload(record.payload)
  if (upcasted === undefined || !isBulkLedgerPayload(upcasted)) {
    return {
      ownerId: 'unknown',
      ...token,
      quarantined: true,
      specId,
      label: 'Previous batch',
      total: 0,
      completed: 0,
      succeeded: 0,
      failed: 0,
      status: 'quarantined',
      message:
        record.quarantineReason ??
        'A previously saved batch ledger could not be read. Verify in JD Edwards before starting another batch.',
      updatedAt: record.updatedAtMs,
    }
  }
  return {
    ownerId: upcasted.ownerId,
    ...token,
    ...extractOptionalBulkLedgerFields(upcasted),
    specId: upcasted.specId,
    label: upcasted.label,
    total: upcasted.total,
    completed: upcasted.completed,
    succeeded: upcasted.succeeded,
    failed: upcasted.failed,
    status: record.status === 'pending' ? 'pending' : 'uncertain',
    message: record.message ?? 'Batch stopped before EnterpriseOne confirmed every row.',
    updatedAt: record.updatedAtMs,
  }
}

const browserJournalCache = new Map<string, JournalStore>()

function resolveDefaultBrowserNamespace(): string {
  try {
    const loc = globalThis.location
    if (loc !== undefined && typeof loc.origin === 'string') {
      const raw = loc.origin.trim()
      if (raw !== '' && raw !== 'null') {
        return raw.slice(0, 240)
      }
    }
  } catch {
    // Fall back to static namespace when location is inaccessible.
  }
  return 'rondo-stacks'
}

/**
 * Returns an origin-scoped IndexedDB `JournalStore` (with Web Locks mutual exclusion and
 * `durability: 'strict'` transactions) when IndexedDB is available in the current runtime.
 * Returns `undefined` in DOM-less Node/test runtimes so callers fall back cleanly.
 */
export function createBrowserJournalStore(namespace?: string): JournalStore | undefined {
  const g = globalThis as Readonly<Record<string, unknown>>
  const idb = g['indexedDB']
  if (
    typeof idb !== 'object' ||
    idb === null ||
    typeof (idb as { open?: unknown }).open !== 'function'
  ) {
    return undefined
  }
  const resolvedNamespace = (namespace ?? resolveDefaultBrowserNamespace()).trim() || 'rondo-stacks'
  const cached = browserJournalCache.get(resolvedNamespace)
  if (cached !== undefined) {
    return cached
  }
  const store = createIndexedDbJournalStore({
    namespace: resolvedNamespace,
    databaseName: 'rondo-stacks-durable-journal',
  })
  browserJournalCache.set(resolvedNamespace, store)
  return store
}

// Caches the resolved `JournalStore` per `StackRuntimeEnv` (invalidated if `journalStore`) so
// active-dispatch ownership in `@tamesystems/durable-effects` shares the exact same `JournalStore`
// handle across claim, dispatch, reconcile, and clear.
const envJournalStoreCache = new WeakMap<
  StackRuntimeEnv,
  { readonly primary: JournalStore | undefined; readonly store: JournalStore }
>()

function createEnvKeyValueJournalStore(env: StackRuntimeEnv): JournalStore {
  return createKeyValueJournalStore({
    storage: () => env.storage(),
    locks: () => env.locks(),
    lockPrefix: 'e1-stacks.claim.',
  })
}

/**
 * Returns the host's configured `JournalStore`, or adapts `env.storage()` via
 * `@tamesystems/durable-effects`'s `createKeyValueJournalStore`.
 */
export function createStackMutationJournalStore(env: StackRuntimeEnv): JournalStore {
  const cached = envJournalStoreCache.get(env)
  if (cached !== undefined && cached.primary === env.journalStore) {
    return cached.store
  }
  const store = env.journalStore ?? createEnvKeyValueJournalStore(env)
  envJournalStoreCache.set(env, { primary: env.journalStore, store })
  return store
}

function requireDataStore(store: JournalStore, scopeKey: string): JournalDataStore {
  if (store.data === undefined) {
    throw new CheckpointWriteError(
      `JournalStore does not expose ordinary data ops required for "${scopeKey}".`,
      { scopeKey },
    )
  }
  return store.data
}

/** Reads an ordinary typed JSON index record from `JournalStore.data`. */
export async function getJournalIndexRecord<Payload>(
  store: JournalStore,
  scopeKey: string,
): Promise<JournalDataEntry<Payload> | null> {
  return requireDataStore(store, scopeKey).getData<Payload>(scopeKey)
}

/** Lists ordinary typed JSON index records under `prefix` from `JournalStore.data`. */
export async function listJournalIndexRecords<Payload>(
  store: JournalStore,
  prefix: string,
): Promise<readonly JournalDataEntry<Payload>[]> {
  return requireDataStore(store, prefix || '*').listData<Payload>(prefix)
}

/** Persists a workflow index document directly via `JournalStore.data.putData`. */
export async function putJournalIndexRecord<Payload>(options: {
  readonly store: JournalStore
  readonly scopeKey: string
  readonly payload: Payload
  readonly ifMatch?: string | null | undefined
}): Promise<JournalDataPutResult> {
  const data = requireDataStore(options.store, options.scopeKey)
  return data.putData(
    options.scopeKey,
    options.payload,
    options.ifMatch !== undefined ? { ifMatch: options.ifMatch } : undefined,
  )
}

/** Removes a workflow index document directly via `JournalStore.data.deleteData`. */
export async function deleteJournalIndexRecord(options: {
  readonly store: JournalStore
  readonly scopeKey: string
  readonly ifMatch?: string | null | undefined
  readonly allowQuarantined?: boolean | undefined
}): Promise<void> {
  const data = requireDataStore(options.store, options.scopeKey)
  if (options.ifMatch !== undefined || options.allowQuarantined === true) {
    await data.deleteData(
      options.scopeKey,
      options.ifMatch !== undefined ? { ifMatch: options.ifMatch } : undefined,
    )
    return
  }
  const existing = await data.getData(options.scopeKey)
  if (existing === null) {
    return
  }
  if (existing.status === 'corrupt') {
    throw new CheckpointWriteError(
      `Cannot remove corrupt index record on scope "${options.scopeKey}" without explicit discard.`,
      { scopeKey: options.scopeKey },
    )
  }
  await data.deleteData(options.scopeKey, { ifMatch: existing.revision })
}

const STACK_BLOCKING_CLAIM_KIND_SET: ReadonlySet<string> = new Set([
  'mutation-checkpoint',
  'bulk-ledger',
  'offline-entry',
  'tx-step',
  'tx-unit',
  'tx-blob',
  'tx-print',
  'tag-write',
  'script-call',
])

interface BlockingDestinationFilter {
  readonly environment?: string | undefined
  readonly targetIdentity?: string | undefined
  readonly includeAnyBranchPlant?: boolean | undefined
}

interface ResolvedRecordDestination {
  readonly environment?: string | undefined
  readonly targetIdentity?: string | undefined
}

function readNonEmptyStringField(
  obj: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const value = obj[key]
  return typeof value === 'string' && value !== '' ? value : undefined
}

function extractEnvelopeDestination(payload: unknown): ResolvedRecordDestination | undefined {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return undefined
  }
  const envelope = (payload as Readonly<Record<string, unknown>>)['executionEnvelope']
  if (typeof envelope !== 'object' || envelope === null || Array.isArray(envelope)) {
    return undefined
  }
  const rec = envelope as Readonly<Record<string, unknown>>
  const environment = readNonEmptyStringField(rec, 'environment')
  const targetIdentity = readNonEmptyStringField(rec, 'targetIdentity')
  if (environment === undefined && targetIdentity === undefined) {
    return undefined
  }
  return { environment, targetIdentity }
}

function extractScopeKeyDestination(
  parsed: NonNullable<ReturnType<typeof parseEffectScopeKey>>,
): ResolvedRecordDestination | undefined {
  const { kind, segments } = parsed
  if (kind === 'mutation-checkpoint') {
    if (segments[0] === 'catalog' && segments.length >= 3) {
      return { environment: segments[1], targetIdentity: segments[2] }
    }
    if (segments[0] !== 'catalog' && segments.length >= 4) {
      return { environment: segments[0], targetIdentity: segments[2] }
    }
    return undefined
  }
  if (kind === 'bulk-ledger' && segments.length >= 3) {
    return { environment: segments[0], targetIdentity: segments[2] }
  }
  if (kind === 'tag-write' && segments.length >= 2) {
    return { environment: segments[0], targetIdentity: segments[1] }
  }
  return undefined
}

export function extractDestinationFromScopeKey(
  scopeKey: string,
): ResolvedRecordDestination | undefined {
  const parsed = parseEffectScopeKey(scopeKey)
  return parsed !== undefined ? extractScopeKeyDestination(parsed) : undefined
}

function normalizeComparableTargetIdentity(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined
  }
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed.toLowerCase() === 'default') {
    // 'default' means the host did not specify a concrete backend endpoint (e.g. JAS shell without
    // an explicit AIS URL); treat it as wildcard/unknown so JAS and direct-AIS claims for the
    // same Stack + environment never miss each other.
    return undefined
  }
  const withoutPrefix = trimmed.replace(/^(?:ais|jas):/i, '').replace(/\/+$/, '')
  return withoutPrefix === '' || withoutPrefix.toLowerCase() === 'default'
    ? undefined
    : withoutPrefix.toLowerCase()
}

function isJasTarget(raw: string | undefined): boolean {
  return raw !== undefined && /^jas:/i.test(raw.trim())
}

function isAisTarget(raw: string | undefined): boolean {
  return raw !== undefined && /^ais:/i.test(raw.trim())
}

function matchesDestinationField(
  expected: string | undefined,
  actual: string | undefined,
  normalizeTarget = false,
): boolean {
  if (
    normalizeTarget &&
    ((isJasTarget(expected) && isAisTarget(actual)) ||
      (isAisTarget(expected) && isJasTarget(actual)))
  ) {
    // A JAS web origin cannot prove which AIS server URL AISProxy routes to; treat JAS <-> direct
    // AIS claims in the same environment conservatively as matching so cross-channel claims block.
    return true
  }
  const left = normalizeTarget ? normalizeComparableTargetIdentity(expected) : expected
  const right = normalizeTarget ? normalizeComparableTargetIdentity(actual) : actual
  return left === undefined || right === undefined || right === left
}

/** Compares two `(environment, targetIdentity)` destination pairs with conservative cross-channel matching. */
export function matchesDestinationIdentity(
  expected: {
    readonly environment?: string | undefined
    readonly targetIdentity?: string | undefined
  },
  actual: {
    readonly environment?: string | undefined
    readonly targetIdentity?: string | undefined
  },
): boolean {
  return (
    matchesDestinationField(expected.environment, actual.environment) &&
    matchesDestinationField(expected.targetIdentity, actual.targetIdentity, true)
  )
}

/**
 * Live durable cross-tab / cross-category write gate (GC-2.4): scans all blocking
 * (`pending` / `uncertain` / `quarantined`) claims persisted under the Stack scope in a single
 * `store.list('v2|')` pass so a tab that opened before another tab claimed a write can never
 * bypass reconciliation across categories.
 */
function matchesBlockingDestination(
  record: JournalRecord<unknown, unknown>,
  parsed: NonNullable<ReturnType<typeof parseEffectScopeKey>>,
  destination?: BlockingDestinationFilter,
): boolean {
  if (destination === undefined) {
    return true
  }
  const envDest = extractEnvelopeDestination(record.payload)
  const keyDest = extractScopeKeyDestination(parsed)
  const recordEnv = envDest?.environment ?? keyDest?.environment
  const recordTarget = envDest?.targetIdentity ?? keyDest?.targetIdentity
  return (
    matchesDestinationField(destination.environment, recordEnv) &&
    matchesDestinationField(destination.targetIdentity, recordTarget, true)
  )
}

function buildExcludedScopeKeySet(
  excludeScopeKey?: string | readonly string[],
): ReadonlySet<string> | undefined {
  if (excludeScopeKey === undefined) {
    return undefined
  }
  return new Set(typeof excludeScopeKey === 'string' ? [excludeScopeKey] : excludeScopeKey)
}

function isMatchingBlockingClaim(
  record: JournalRecord<unknown, unknown>,
  resolved: ReturnType<typeof resolveEffectScope>,
  excluded: ReadonlySet<string> | undefined,
  destination?: BlockingDestinationFilter,
): boolean {
  if (!isBlockingStatus(record.status) || excluded?.has(record.scopeKey) === true) {
    return false
  }
  const parsed = parseEffectScopeKey(record.scopeKey)
  if (
    parsed === undefined ||
    !STACK_BLOCKING_CLAIM_KIND_SET.has(parsed.kind) ||
    parsed.stackId !== resolved.stackId
  ) {
    return false
  }
  const isCatalogClaim = parsed.kind === 'mutation-checkpoint' && parsed.segments[0] === 'catalog'
  const branchMatches =
    destination?.includeAnyBranchPlant === true ||
    isCatalogClaim ||
    parsed.branchPlant === resolved.branchPlant
  return branchMatches && matchesBlockingDestination(record, parsed, destination)
}

export async function findBlockingScopeClaimAsync(
  store: JournalStore,
  scope: EffectScopeInput,
  excludeScopeKey?: string | readonly string[],
  destination?: BlockingDestinationFilter,
): Promise<JournalRecord<unknown, unknown> | undefined> {
  const resolved = resolveEffectScope(scope)
  if (resolved.stackId === '') {
    return undefined
  }
  const excluded = buildExcludedScopeKeySet(excludeScopeKey)
  const records = await store.list('v2|')
  return records.find((record) => isMatchingBlockingClaim(record, resolved, excluded, destination))
}

/**
 * Releases a retained terminal (`'confirmed'` / `'rejected'`) remote-effect receipt AFTER parent
 * or outbox state has durably committed. Swallows cleanup errors because the retained terminal
 * receipt is already safely non-blocking and idempotent on recovery.
 */
export async function bestEffortReleaseTerminalRecord(options: {
  readonly store: JournalStore
  readonly token: AttemptToken
  readonly env: StackRuntimeEnv
}): Promise<boolean> {
  try {
    return await releaseTerminalRecord({
      store: options.store,
      token: options.token,
      allowBestEffortMutations: options.env.mutationDurability === 'accept-best-effort',
    })
  } catch {
    return false
  }
}
