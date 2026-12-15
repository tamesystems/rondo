import type { StackRuntimeEnv } from './bulk-recovery.ts'
import { defaultStackRuntimeEnv } from './bulk-recovery.ts'

// Revisioned, scope-isolated durable draft persistence for `meta.draft`.
// Keyed strictly by canonical `StackScopeKey` (`env|userId|branchPlant|stackId[|docScope]`)
// so switching users, environments, branch/plants, or active documents never leaks draft data.

const DRAFT_STORAGE_PREFIX = 'e1-stacks.draft.'
const DRAFT_QUARANTINE_PREFIX = 'e1-stacks.draft.quarantine.'
export const DEFAULT_DRAFT_MAX_BYTES = 262_144

export interface StackDraftRecord {
  readonly version: 1
  readonly scopeKey: string
  readonly stackId: string
  readonly revision: number
  readonly updatedAt: number
  readonly values: Readonly<Record<string, unknown>>
}

export type DraftReadResult =
  | { readonly status: 'none' }
  | { readonly status: 'ready'; readonly record: StackDraftRecord }
  | { readonly status: 'corrupt'; readonly message: string }

export type DraftWriteResult =
  | { readonly ok: true; readonly record: StackDraftRecord }
  | {
      readonly ok: false
      readonly reason: 'maxBytes' | 'staleRevision' | 'storageUnavailable'
      readonly message: string
    }

function draftStorageKey(scopeKey: string): string {
  return `${DRAFT_STORAGE_PREFIX}${scopeKey}`
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length
  }
  return text.length * 2
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseDraftRecord(raw: string, expectedScopeKey: string): StackDraftRecord | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (!isPlainRecord(parsed)) {
    return undefined
  }
  if (
    parsed.version !== 1 ||
    parsed.scopeKey !== expectedScopeKey ||
    typeof parsed.stackId !== 'string' ||
    typeof parsed.revision !== 'number' ||
    !Number.isInteger(parsed.revision) ||
    parsed.revision < 0 ||
    typeof parsed.updatedAt !== 'number' ||
    !isPlainRecord(parsed.values)
  ) {
    return undefined
  }
  return parsed as unknown as StackDraftRecord
}

/** Reads and validates a scoped draft record, quarantining unreadable JSON blobs instead of discarding silently. */
export async function readStackDraftAsync(
  scopeKey: string,
  env: StackRuntimeEnv = defaultStackRuntimeEnv(undefined, 'read-only'),
): Promise<DraftReadResult> {
  const storage = env.storage()
  if (storage === undefined) {
    return { status: 'none' }
  }
  const key = draftStorageKey(scopeKey)
  const raw = await storage.getItem(key)
  if (raw === null || raw.trim() === '') {
    return { status: 'none' }
  }
  const record = parseDraftRecord(raw, scopeKey)
  if (record === undefined) {
    try {
      await storage.setItem(`${DRAFT_QUARANTINE_PREFIX}${scopeKey}.${env.now()}`, raw)
    } catch {
      // Best-effort quarantine backup
    }
    return {
      status: 'corrupt',
      message: 'Saved draft data could not be read and was quarantined before overwriting.',
    }
  }
  return { status: 'ready', record }
}

/**
 * Writes a revisioned draft snapshot while enforcing UTF-8 byte limits and monotonic revision checks.
 */
export async function writeStackDraftAsync(options: {
  readonly scopeKey: string
  readonly stackId: string
  readonly values: Readonly<Record<string, unknown>>
  readonly expectedRevision: number
  readonly revisioned?: boolean | undefined
  readonly maxBytes?: number | undefined
  readonly env?: StackRuntimeEnv | undefined
}): Promise<DraftWriteResult> {
  const env = options.env ?? defaultStackRuntimeEnv(undefined, 'read-only')
  const storage = env.storage()
  if (storage === undefined) {
    return {
      ok: false,
      reason: 'storageUnavailable',
      message: 'Local draft storage is unavailable in this host.',
    }
  }
  const key = draftStorageKey(options.scopeKey)
  if (options.revisioned !== false) {
    const existing = await readStackDraftAsync(options.scopeKey, env)
    if (existing.status === 'ready' && existing.record.revision > options.expectedRevision) {
      return {
        ok: false,
        reason: 'staleRevision',
        message: 'A newer draft revision already exists for this work scope.',
      }
    }
  }
  const nextRecord: StackDraftRecord = {
    version: 1,
    scopeKey: options.scopeKey,
    stackId: options.stackId,
    revision: options.expectedRevision + 1,
    updatedAt: env.now(),
    values: options.values,
  }
  const serialized = JSON.stringify(nextRecord)
  const limit = options.maxBytes ?? DEFAULT_DRAFT_MAX_BYTES
  const byteSize = utf8ByteLength(serialized)
  if (limit > 0 && byteSize > limit) {
    return {
      ok: false,
      reason: 'maxBytes',
      message: `Draft size (${byteSize} bytes) exceeds the configured limit of ${limit} bytes.`,
    }
  }
  await storage.setItem(key, serialized)
  return { ok: true, record: nextRecord }
}

/** Clears the persisted draft for `scopeKey`. */
export async function clearStackDraftAsync(
  scopeKey: string,
  env: StackRuntimeEnv = defaultStackRuntimeEnv(undefined, 'read-only'),
): Promise<void> {
  const storage = env.storage()
  if (storage === undefined) {
    return
  }
  await storage.removeItem(draftStorageKey(scopeKey))
}
