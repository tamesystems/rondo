import { KeyedMutex } from './async-mutex.ts'
import { stableHash64 } from './canonical-json.ts'
import type { CasKeyValueMutationOptions, CasKeyValueStorageLike } from './kv-store.ts'
import type { DispatchLockFence } from './types.ts'

let writeSequence = 0

// Keep the kernel independent of DOM and Node type libraries.
interface RevisionCrypto {
  randomUUID?(): string
  getRandomValues?(bytes: Uint8Array): Uint8Array
}

/** @internal */
export function nextCasWriteRevision(value: string): string {
  const crypto = (globalThis as { readonly crypto?: RevisionCrypto }).crypto
  const nonce = crypto?.randomUUID?.() ?? crypto?.getRandomValues?.(new Uint8Array(16)).join('.')
  if (nonce === undefined) {
    throw new Error('Cannot generate a CAS revision without Web Crypto.')
  }
  // The sequence advances within a realm. The nonce distinguishes restarts and other clients.
  writeSequence += 1
  return computeOpaqueCasRevision(value, `${writeSequence}:${nonce}`)
}

/**
 * Stored string payload and opaque revision returned by `CasKv.get`.
 * @public
 */
export interface CasKvValue {
  readonly value: string
  readonly revision: string
  readonly corruptReason?: string | undefined
}

/**
 * Single key, stored string payload, and opaque revision returned by `CasKv.list`.
 * @public
 */
export interface CasKvEntry extends CasKvValue {
  readonly key: string
}

/**
 * Optional modifiers passed to `CasKv.cas` for fenced or attempt-bound backends.
 * @public
 */
export interface CasKvMutationOptions {
  readonly fence?: DispatchLockFence | undefined
  readonly attemptId?: string | undefined
  readonly revision?: string | undefined
  readonly nowMs?: number | undefined
}

/**
 * Discriminated outcome of a single-key compare-and-swap mutation on `CasKv`.
 * @public
 */
export type CasResult =
  | { readonly status: 'committed'; readonly revision: string | null }
  | { readonly status: 'conflict' }
  | { readonly status: 'ambiguous'; readonly message: string; readonly cause?: unknown }

/**
 * Minimal single-key compare-and-swap key-value storage primitive over opaque revisions and
 * code-point sorted prefix enumeration.
 * @public
 */
export interface CasKv {
  get(key: string): Promise<CasKvValue | null>
  cas(
    key: string,
    expectedRevision: string | null,
    value: string | null,
    options?: CasKvMutationOptions,
  ): Promise<CasResult>
  list(prefix: string): Promise<readonly CasKvEntry[]>
}

/**
 * In-memory `CasKv` with synchronous raw-entry seeding and snapshot helpers for tests.
 * @public
 */
export interface MemoryCasKv extends CasKv {
  /** Synchronously writes a raw string (including corrupt JSON) under `key`. */
  seedRaw(key: string, value: string): CasKvValue
  /** Synchronously returns the stored `{ value, revision }` under `key`, if any. */
  snapshotRaw(key: string): CasKvValue | null
}

function compareCodePoints(left: string, right: string): number {
  if (left < right) {
    return -1
  }
  return left > right ? 1 : 0
}

function formatAmbiguousMessage(key: string, caught: unknown): string {
  if (caught instanceof Error && caught.message.trim() !== '') {
    return caught.message
  }
  return `Ambiguous CAS outcome for key "${key}": ${String(caught)}`
}

/**
 * Computes a deterministic, opaque compare-and-swap revision token from a stored string payload
 * and optional monotonic write nonce. Never parses `value`.
 *
 * @public
 */
export function computeOpaqueCasRevision(value: string, nonce?: string | number): string {
  const digest =
    nonce === undefined
      ? stableHash64(`${value.length}:${value}`, 'cas-kv')
      : stableHash64(`${String(nonce)}\0${value.length}:${value}`, 'cas-kv-nonce')
  return `cas:v1:${digest}`
}

/**
 * Creates a strict in-memory `CasKv` serialized per key with monotonically advancing opaque
 * revisions and code-point sorted prefix listing.
 *
 * @public
 */
export function createMemoryCasKv(): MemoryCasKv {
  const entries = new Map<string, CasKvValue>()
  const mutex = new KeyedMutex()
  let writeSeq = 0

  const allocateRevision = (value: string): string => {
    writeSeq += 1
    return computeOpaqueCasRevision(value, writeSeq)
  }

  return {
    seedRaw(key: string, value: string): CasKvValue {
      const revision = allocateRevision(value)
      entries.set(key, { value, revision })
      return { value, revision }
    },
    snapshotRaw(key: string): CasKvValue | null {
      const entry = entries.get(key)
      return entry === undefined ? null : { value: entry.value, revision: entry.revision }
    },
    get(key: string): Promise<CasKvValue | null> {
      return mutex.run(key, async () => {
        const entry = entries.get(key)
        return entry === undefined ? null : { value: entry.value, revision: entry.revision }
      })
    },
    cas(
      key: string,
      expectedRevision: string | null,
      value: string | null,
      _options?: CasKvMutationOptions,
    ): Promise<CasResult> {
      return mutex.run(key, async () => {
        const current = entries.get(key)
        if (expectedRevision === null) {
          if (current !== undefined) {
            return { status: 'conflict' }
          }
        } else if (current === undefined || current.revision !== expectedRevision) {
          return { status: 'conflict' }
        }
        if (value === null) {
          entries.delete(key)
          return { status: 'committed', revision: null }
        }
        const revision = allocateRevision(value)
        entries.set(key, { value, revision })
        return { status: 'committed', revision }
      })
    },
    async list(prefix: string): Promise<readonly CasKvEntry[]> {
      const matching: CasKvEntry[] = []
      for (const [key, entry] of entries) {
        if (key.startsWith(prefix)) {
          matching.push({ key, value: entry.value, revision: entry.revision })
        }
      }
      return matching.sort((left, right) => compareCodePoints(left.key, right.key))
    },
  }
}

function buildCasStorageMutationOptions(
  options: CasKvMutationOptions | undefined,
  revision: string | null,
): CasKeyValueMutationOptions | undefined {
  const fence = options?.fence
  const attemptId = options?.attemptId
  if (fence === undefined && attemptId === undefined && revision === null) {
    return undefined
  }
  return {
    ...(fence !== undefined ? { fence } : {}),
    ...(attemptId !== undefined ? { attemptId } : {}),
    ...(revision !== null ? { nextRevision: revision } : {}),
  }
}

/**
 * Adapts a `CasKeyValueStorageLike` backend into a `CasKv`, forwarding lock fencing and
 * attempt identity, sorting `list(prefix)` by code point, and surfacing thrown/rejected CAS
 * operations as `{ status: 'ambiguous' }` rather than silently reporting `{ status: 'conflict' }`.
 *
 * @public
 */
export function adaptCasKeyValueStorageToCasKv(storage: CasKeyValueStorageLike): CasKv {
  return {
    async get(key: string): Promise<CasKvValue | null> {
      const entry = await storage.get(key)
      return entry === null ? null : { value: entry.value, revision: entry.revision }
    },
    async cas(
      key: string,
      expectedRevision: string | null,
      value: string | null,
      options?: CasKvMutationOptions,
    ): Promise<CasResult> {
      try {
        const revision = value === null ? null : (options?.revision ?? nextCasWriteRevision(value))
        const mutOpts = buildCasStorageMutationOptions(options, revision)
        const committed = await storage.cas(key, expectedRevision, value, mutOpts)
        return committed ? { status: 'committed', revision } : { status: 'conflict' }
      } catch (caught: unknown) {
        return {
          status: 'ambiguous',
          message: formatAmbiguousMessage(key, caught),
          cause: caught,
        }
      }
    },
    async list(prefix: string): Promise<readonly CasKvEntry[]> {
      const entries = await storage.list(prefix)
      return entries
        .filter((entry) => entry.key.startsWith(prefix))
        .map((entry) => ({ key: entry.key, value: entry.value, revision: entry.revision }))
        .sort((left, right) => compareCodePoints(left.key, right.key))
    },
  }
}
