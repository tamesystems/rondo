import type { StackRuntimeEnv } from './bulk-recovery.ts'
import { measureUtf8Bytes } from './prepared-dispatch.ts'
import { buildStackScopeKey, type StackScopeDescriptor } from './scope-key.ts'

// Scoped offline read snapshots (`cacheOffline: { ttlSeconds }`, Wave 2.4).
// Keyed canonically by `(env, userId, branchPlant, stackId, docScope, binding, canonicalInputs)`
// via `StackRuntimeEnv.storage` so operators retain active-document read continuity through a
// Wi-Fi drop while strictly gating any subsequent mutation on a live freshness check.

const READ_SNAPSHOT_PREFIX = 'e1-stacks.read-snapshot.'
const READ_SNAPSHOT_SCHEMA_VERSION = 1
const DEFAULT_MAX_SNAPSHOT_BYTES = 512_000

export interface ReadSnapshotRecord {
  readonly schemaVersion: 1
  readonly scopeKey: string
  readonly binding: string
  readonly cachedAt: number
  readonly ttlSeconds: number
  readonly data: unknown
}

export interface ActiveReadSnapshot {
  readonly stateKey: string
  readonly binding: string
  readonly label: string
  readonly cachedAt: number
  readonly ttlSeconds: number
  readonly stale: boolean
  readonly fromOfflineCache: boolean
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue)
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).toSorted((a, b) =>
      a.localeCompare(b),
    )) {
      out[key] = canonicalizeValue((value as Record<string, unknown>)[key])
    }
    return out
  }
  return value
}

function fnv1aHex(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** Builds a deterministic, scope-isolated storage key for a cached read-only query snapshot. */
export function buildReadSnapshotStorageKey(
  scope: StackScopeDescriptor,
  binding: string,
  resolvedInputs: Readonly<Record<string, unknown>>,
): string {
  const scopeSegment = buildStackScopeKey(scope)
  const canonicalInputs = JSON.stringify(canonicalizeValue(resolvedInputs)) ?? '{}'
  const inputSegment =
    canonicalInputs.length <= 160
      ? encodeURIComponent(canonicalInputs)
      : `h:${fnv1aHex(canonicalInputs)}:${canonicalInputs.length}`
  return `${READ_SNAPSHOT_PREFIX}${scopeSegment}|${encodeURIComponent(binding)}|${inputSegment}`
}

/** Returns true when a cached snapshot has exceeded its declared `ttlSeconds`. */
export function isReadSnapshotStale(
  record: Pick<ReadSnapshotRecord, 'cachedAt' | 'ttlSeconds'>,
  nowMs: number,
): boolean {
  const ttlMs = Math.max(0, record.ttlSeconds) * 1000
  return nowMs - record.cachedAt > ttlMs
}

/** Formats an operator-facing "as of" timestamp + age label for offline read snapshots. */
export function formatSnapshotAsOf(cachedAt: number, nowMs: number, ttlSeconds: number): string {
  const ageSec = Math.max(0, Math.floor((nowMs - cachedAt) / 1000))
  const stale = nowMs - cachedAt > Math.max(0, ttlSeconds) * 1000
  let ageText = `${ageSec}s ago`
  if (ageSec >= 3600) {
    ageText = `${Math.floor(ageSec / 3600)}h ago`
  } else if (ageSec >= 60) {
    ageText = `${Math.floor(ageSec / 60)}m ago`
  }
  const isoTime = new Date(cachedAt).toISOString().slice(11, 19)
  return `as of ${isoTime} UTC (${ageText}${stale ? ', stale' : ''})`
}

function isReadSnapshotRecord(raw: unknown): raw is ReadSnapshotRecord {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return false
  }
  const r = raw as Partial<ReadSnapshotRecord>
  return (
    r.schemaVersion === READ_SNAPSHOT_SCHEMA_VERSION &&
    typeof r.scopeKey === 'string' &&
    typeof r.binding === 'string' &&
    typeof r.cachedAt === 'number' &&
    Number.isFinite(r.cachedAt) &&
    typeof r.ttlSeconds === 'number' &&
    Number.isFinite(r.ttlSeconds)
  )
}

/** Reads a scoped offline read snapshot from `env.storage()`. Returns `undefined` if missing or unreadable. */
export async function readOfflineSnapshotAsync(
  storageKey: string,
  env: StackRuntimeEnv,
): Promise<ReadSnapshotRecord | undefined> {
  const storage = env.storage()
  if (storage === undefined) {
    return undefined
  }
  try {
    const raw = await storage.getItem(storageKey)
    if (raw === null || raw.trim() === '') {
      return undefined
    }
    const parsed: unknown = JSON.parse(raw)
    return isReadSnapshotRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/** Persists a complete (non-truncated), bounded offline read snapshot into `env.storage()`. */
export async function writeOfflineSnapshotAsync(
  storageKey: string,
  record: ReadSnapshotRecord,
  env: StackRuntimeEnv,
  maxBytes = DEFAULT_MAX_SNAPSHOT_BYTES,
): Promise<boolean> {
  const storage = env.storage()
  if (storage === undefined) {
    return false
  }
  const serialized = JSON.stringify(record)
  if (measureUtf8Bytes(serialized) > maxBytes) {
    return false
  }
  try {
    await storage.setItem(storageKey, serialized)
    return true
  } catch {
    return false
  }
}

/** Removes a scoped offline read snapshot from `env.storage()`. */
export async function clearOfflineSnapshotAsync(
  storageKey: string,
  env: StackRuntimeEnv,
): Promise<void> {
  const storage = env.storage()
  if (storage === undefined) {
    return
  }
  try {
    await storage.removeItem(storageKey)
  } catch {
    // Ignore cleanup errors for read-only snapshots.
  }
}
