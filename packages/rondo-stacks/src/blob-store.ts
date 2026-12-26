import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { CheckpointWriteError } from '@tamesystems/durable-effects'
import type {
  IndexedDbDatabaseLike,
  IndexedDbFactoryLike,
  IndexedDbObjectStoreLike,
} from '@tamesystems/durable-effects/indexeddb'

import {
  browserSessionStorage,
  type StackLockManager,
  type StackRuntimeEnv,
  type StackStorage,
} from './bulk-recovery.ts'

// Content-addressed binary blob store for offline Media Object photo/PDF uploads (Phase 20 — Wave 2).
// Keeps large binary payloads out of JSON state & journal records; mobile targets can plug in
// `expo-file-system`, browsers use IndexedDB, and other hosts fall back to their `StackStorage`.
// Blob IDs are opaque SHA-256 digests; stored references are owned by `(runId, stepId, attachmentIndex)`
// and a blob's bytes are deleted only when its last owner releases them.

const BLOB_STORAGE_PREFIX = 'e1-stacks.blob.'

export interface BlobUploadInput {
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
}

export interface BlobOwner {
  readonly runId: string
  readonly stepId: string
  readonly attachmentIndex: number
}

export interface StoredBlobRecord {
  readonly blobId: string
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
  readonly sizeBytes: number
  readonly createdAt: number
  readonly owners: readonly BlobOwner[]
}

export type BlobContentFingerprint = (input: BlobUploadInput) => string

export interface BlobStoreOptions {
  readonly fingerprint?: BlobContentFingerprint | undefined
  /** Optional cross-tab lock manager serializing non-IDB storage owner read-modify-writes. */
  readonly locks?: StackLockManager | undefined
}

export interface StackBlobStore {
  put(input: BlobUploadInput, owner?: BlobOwner): Promise<string>
  get(blobId: string): Promise<StoredBlobRecord | undefined>
  /** Releases one owner reference; deletes the stored bytes only after the last owner releases. */
  release(blobId: string, owner: BlobOwner): Promise<void>
  /** Unconditionally deletes a blob and all of its owners (explicit administrative cleanup). */
  remove(blobId: string): Promise<void>
  /** Optional enumeration of stored blob IDs for orphan garbage collection (GC-2.4). */
  listBlobIds?(): Promise<readonly string[]>
}

/** Raised when a content fingerprint maps different content to an already-stored blob ID. */
export class BlobCollisionError extends Error {
  readonly blobId: string

  constructor(blobId: string, message?: string) {
    super(message ?? `Blob id "${blobId}" already stores different content.`)
    this.name = 'BlobCollisionError'
    this.blobId = blobId
  }
}

function frameLength(length: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, length, false)
  return out
}

/** Collision-resistant SHA-256 content id over exact bytes, file name and MIME type. */
export function computeBlobContentId(input: BlobUploadInput): string
export function computeBlobContentId(bytes: Uint8Array, fileName: string, mimeType?: string): string
export function computeBlobContentId(
  bytesOrInput: Uint8Array | BlobUploadInput,
  fileName = '',
  mimeType = '',
): string {
  const input: BlobUploadInput =
    bytesOrInput instanceof Uint8Array ? { bytes: bytesOrInput, fileName, mimeType } : bytesOrInput
  const hash = sha256.create()
  hash.update(frameLength(input.bytes.byteLength))
  hash.update(input.bytes)
  const nameBytes = utf8ToBytes(input.fileName)
  hash.update(frameLength(nameBytes.byteLength))
  hash.update(nameBytes)
  const mimeBytes = utf8ToBytes(input.mimeType)
  hash.update(frameLength(mimeBytes.byteLength))
  hash.update(mimeBytes)
  return `blob_${bytesToHex(hash.digest())}`
}

function defaultFingerprint(input: BlobUploadInput): string {
  return computeBlobContentId(input)
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0)
  }
  return btoa(binary)
}

function base64ToBytes(encoded: string): Uint8Array {
  const binary = atob(encoded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) {
    return false
  }
  for (let i = 0; i < left.byteLength; i += 1) {
    if (left[i] !== right[i]) {
      return false
    }
  }
  return true
}

function sameOwner(left: BlobOwner, right: BlobOwner): boolean {
  return (
    left.runId === right.runId &&
    left.stepId === right.stepId &&
    left.attachmentIndex === right.attachmentIndex
  )
}

function containsOwner(owners: readonly BlobOwner[], owner: BlobOwner): boolean {
  return owners.some((entry) => sameOwner(entry, owner))
}

function withOwner(owners: readonly BlobOwner[], owner: BlobOwner): readonly BlobOwner[] {
  if (containsOwner(owners, owner)) {
    return owners.map((entry) => ({ ...entry }))
  }
  return [...owners.map((entry) => ({ ...entry })), { ...owner }]
}

function assertContentMatches(existing: StoredBlobRecord, input: BlobUploadInput): void {
  if (
    existing.fileName !== input.fileName ||
    existing.mimeType !== input.mimeType ||
    !bytesEqual(existing.bytes, input.bytes)
  ) {
    throw new BlobCollisionError(existing.blobId)
  }
}

function copyRecord(record: StoredBlobRecord): StoredBlobRecord {
  const bytes = new Uint8Array(record.bytes.byteLength)
  bytes.set(record.bytes)
  return {
    ...record,
    bytes,
    owners: record.owners.map((entry) => ({ ...entry })),
  }
}

function parseOwner(raw: unknown): BlobOwner | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined
  }
  const record = raw as Record<string, unknown>
  if (
    typeof record['runId'] !== 'string' ||
    typeof record['stepId'] !== 'string' ||
    typeof record['attachmentIndex'] !== 'number' ||
    !Number.isInteger(record['attachmentIndex']) ||
    record['attachmentIndex'] < 0
  ) {
    return undefined
  }
  return {
    runId: record['runId'],
    stepId: record['stepId'],
    attachmentIndex: record['attachmentIndex'],
  }
}

function parseOwners(raw: unknown): readonly BlobOwner[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const owners: BlobOwner[] = []
  for (const entry of raw) {
    const parsed = parseOwner(entry)
    if (parsed !== undefined) {
      owners.push(parsed)
    }
  }
  return owners
}

function serializeStorageRecord(record: StoredBlobRecord): string {
  return JSON.stringify({
    blobId: record.blobId,
    fileName: record.fileName,
    mimeType: record.mimeType,
    base64: bytesToBase64(record.bytes),
    sizeBytes: record.sizeBytes,
    createdAt: record.createdAt,
    owners: record.owners,
  })
}

function parseStorageRecord(blobId: string, raw: string): StoredBlobRecord | undefined {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (
      typeof parsed['fileName'] !== 'string' ||
      typeof parsed['mimeType'] !== 'string' ||
      typeof parsed['base64'] !== 'string'
    ) {
      return undefined
    }
    const bytes = base64ToBytes(parsed['base64'])
    return {
      blobId,
      fileName: parsed['fileName'],
      mimeType: parsed['mimeType'],
      bytes,
      sizeBytes: bytes.byteLength,
      createdAt: typeof parsed['createdAt'] === 'number' ? parsed['createdAt'] : 0,
      owners: parseOwners(parsed['owners']),
    }
  } catch {
    return undefined
  }
}

const storageLocks = new Map<string, Promise<void>>()

function withStorageBlobLock<T>(
  storageKey: string,
  work: () => Promise<T>,
  locks?: StackLockManager,
): Promise<T> {
  const runLocal = () => {
    const previous = storageLocks.get(storageKey) ?? Promise.resolve()
    const run = previous.then(work, work)
    const tail = run.then(
      () => undefined,
      () => undefined,
    )
    storageLocks.set(storageKey, tail)
    return run.finally(() => {
      if (storageLocks.get(storageKey) === tail) {
        storageLocks.delete(storageKey)
      }
    })
  }
  if (locks !== undefined) {
    return locks.request(`rondo.blob.${storageKey}`, {}, () => runLocal())
  }
  return runLocal()
}

/** Fallback blob store persisted via any async/sync `StackStorage` (e.g. SQLite or a Gateway). */
export function createStorageBlobStore(
  storage: StackStorage,
  now: () => number = () => Date.now(),
  options?: BlobStoreOptions,
): StackBlobStore {
  const fingerprint = options?.fingerprint ?? defaultFingerprint
  const locks = options?.locks
  const keyFor = (blobId: string): string => `${BLOB_STORAGE_PREFIX}${blobId}`

  const readRecord = async (blobId: string): Promise<StoredBlobRecord | undefined> => {
    const raw = await storage.getItem(keyFor(blobId))
    if (raw === null || raw.trim() === '') {
      return undefined
    }
    return parseStorageRecord(blobId, raw)
  }

  return {
    async put(input, owner) {
      const blobId = fingerprint(input)
      const storageKey = keyFor(blobId)
      return withStorageBlobLock(
        storageKey,
        async () => {
          const existing = await readRecord(blobId)
          if (existing !== undefined) {
            assertContentMatches(existing, input)
            if (owner === undefined || containsOwner(existing.owners, owner)) {
              return blobId
            }
            await storage.setItem(
              storageKey,
              serializeStorageRecord({ ...existing, owners: withOwner(existing.owners, owner) }),
            )
            return blobId
          }
          const copy = new Uint8Array(input.bytes.byteLength)
          copy.set(input.bytes)
          await storage.setItem(
            storageKey,
            serializeStorageRecord({
              blobId,
              fileName: input.fileName,
              mimeType: input.mimeType,
              bytes: copy,
              sizeBytes: copy.byteLength,
              createdAt: now(),
              owners: owner === undefined ? [] : [{ ...owner }],
            }),
          )
          return blobId
        },
        locks,
      )
    },
    async get(blobId) {
      const storageKey = keyFor(blobId)
      return withStorageBlobLock(
        storageKey,
        async () => {
          const record = await readRecord(blobId)
          return record === undefined ? undefined : copyRecord(record)
        },
        locks,
      )
    },
    async release(blobId, owner) {
      const storageKey = keyFor(blobId)
      await withStorageBlobLock(
        storageKey,
        async () => {
          const existing = await readRecord(blobId)
          if (existing === undefined || !containsOwner(existing.owners, owner)) {
            return
          }
          const remaining = existing.owners.filter((entry) => !sameOwner(entry, owner))
          if (remaining.length === 0) {
            await storage.removeItem(storageKey)
            return
          }
          await storage.setItem(
            storageKey,
            serializeStorageRecord({ ...existing, owners: remaining }),
          )
        },
        locks,
      )
    },
    async remove(blobId) {
      const storageKey = keyFor(blobId)
      await withStorageBlobLock(
        storageKey,
        async () => {
          await storage.removeItem(storageKey)
        },
        locks,
      )
    },
    async listBlobIds() {
      if (typeof storage.keys !== 'function') {
        return []
      }
      const allKeys = await storage.keys()
      return allKeys
        .filter((key) => key.startsWith(BLOB_STORAGE_PREFIX))
        .map((key) => key.slice(BLOB_STORAGE_PREFIX.length))
    },
  }
}

const BLOB_DATABASE_NAME = 'rondo-stacks-blob-store'
const BLOB_OBJECT_STORE = 'blobs'

function openBlobDatabase(factory: IndexedDbFactoryLike): Promise<IndexedDbDatabaseLike> {
  return new Promise((resolve, reject) => {
    const request = factory.open(BLOB_DATABASE_NAME, 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(BLOB_OBJECT_STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

type BlobWork<T> = (raw: unknown, store: IndexedDbObjectStoreLike) => T

function runBlobTransaction<T>(
  db: IndexedDbDatabaseLike,
  blobId: string,
  mode: 'readonly' | 'readwrite',
  work: BlobWork<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BLOB_OBJECT_STORE, mode, { durability: 'strict' })
    if (mode === 'readwrite' && (!('durability' in tx) || tx.durability !== 'strict')) {
      tx.abort?.()
      throw new Error('IndexedDB did not confirm strict transaction durability.')
    }
    const store = tx.objectStore(BLOB_OBJECT_STORE)
    const request = store.get(blobId)
    let result: T
    request.onsuccess = () => {
      try {
        result = work(request.result, store)
      } catch (caught: unknown) {
        reject(caught)
        tx.abort?.()
      }
    }
    tx.oncomplete = () => resolve(result)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

/** Reads a record and writes its successor in one transaction, so owner counts cannot race. */
async function transactBlob<T>(
  factory: IndexedDbFactoryLike,
  blobId: string,
  mode: 'readonly' | 'readwrite',
  work: BlobWork<T>,
): Promise<T> {
  let db: IndexedDbDatabaseLike | undefined
  try {
    db = await openBlobDatabase(factory)
    return await runBlobTransaction(db, blobId, mode, work)
  } catch (caught: unknown) {
    if (caught instanceof BlobCollisionError) {
      throw caught
    }
    throw new CheckpointWriteError('IndexedDB blob storage operation failed.', {
      cause: caught,
      scopeKey: `${BLOB_STORAGE_PREFIX}${blobId}`,
    })
  } finally {
    db?.close()
  }
}

/** Parses a stored IndexedDB value. A malformed record is corruption, never an absent blob. */
function parseIndexedDbRecord(blobId: string, raw: unknown): StoredBlobRecord | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (typeof raw === 'object' && raw !== null) {
    const { fileName, mimeType, bytes, createdAt, owners } = raw as Record<string, unknown>
    if (
      typeof fileName === 'string' &&
      typeof mimeType === 'string' &&
      bytes instanceof Uint8Array &&
      typeof createdAt === 'number' &&
      Array.isArray(owners) &&
      parseOwners(owners).length === owners.length
    ) {
      const sizeBytes = bytes.byteLength
      return {
        blobId,
        fileName,
        mimeType,
        bytes,
        sizeBytes,
        createdAt,
        owners: parseOwners(owners),
      }
    }
  }
  throw new Error(`Stored blob record "${blobId}" is corrupt.`)
}

/** Blob store in IndexedDB, the same durability domain as the browser durable journal. */
export function createIndexedDbBlobStore(
  factory: IndexedDbFactoryLike,
  now: () => number = () => Date.now(),
  options?: BlobStoreOptions,
): StackBlobStore {
  const fingerprint = options?.fingerprint ?? defaultFingerprint
  return {
    async put(input, owner) {
      const blobId = fingerprint(input)
      // Copied before the first await so a caller reusing its buffer cannot change what is stored.
      const next: StoredBlobRecord = {
        blobId,
        fileName: input.fileName,
        mimeType: input.mimeType,
        bytes: new Uint8Array(input.bytes),
        sizeBytes: input.bytes.byteLength,
        createdAt: now(),
        owners: owner === undefined ? [] : [{ ...owner }],
      }
      await transactBlob(factory, blobId, 'readwrite', (raw, store) => {
        const existing = parseIndexedDbRecord(blobId, raw)
        if (existing === undefined) {
          store.put(next, blobId)
          return
        }
        assertContentMatches(existing, next)
        const added = next.owners.filter((entry) => !containsOwner(existing.owners, entry))
        if (added.length > 0) {
          store.put({ ...existing, owners: [...existing.owners, ...added] }, blobId)
        }
      })
      return blobId
    },
    async get(blobId) {
      return transactBlob(factory, blobId, 'readonly', (raw) => parseIndexedDbRecord(blobId, raw))
    },
    async release(blobId, owner) {
      await transactBlob(factory, blobId, 'readwrite', (raw, store) => {
        const existing = parseIndexedDbRecord(blobId, raw)
        if (existing === undefined || !containsOwner(existing.owners, owner)) {
          return
        }
        const remaining = existing.owners.filter((entry) => !sameOwner(entry, owner))
        if (remaining.length === 0) {
          store.delete(blobId)
        } else {
          store.put({ ...existing, owners: remaining }, blobId)
        }
      })
    },
    async remove(blobId) {
      await transactBlob(factory, blobId, 'readwrite', (_raw, store) => {
        store.delete(blobId)
      })
    },
    async listBlobIds() {
      let db: IndexedDbDatabaseLike | undefined
      try {
        const database = await openBlobDatabase(factory)
        db = database
        return await new Promise<readonly string[]>((resolve, reject) => {
          const tx = database.transaction(BLOB_OBJECT_STORE, 'readonly', { durability: 'strict' })
          const store = tx.objectStore(BLOB_OBJECT_STORE)
          if (typeof store.getAllKeys !== 'function') {
            resolve([])
            return
          }
          const req = store.getAllKeys()
          let keys: readonly string[] = []
          req.onsuccess = () => {
            keys = Array.isArray(req.result)
              ? req.result.filter((item): item is string => typeof item === 'string')
              : []
          }
          tx.oncomplete = () => resolve(keys)
          tx.onerror = () => reject(tx.error)
          tx.onabort = () => reject(tx.error)
        })
      } catch (caught: unknown) {
        throw new CheckpointWriteError('IndexedDB blob enumeration failed.', {
          cause: caught,
          scopeKey: BLOB_STORAGE_PREFIX,
        })
      } finally {
        db?.close()
      }
    },
  }
}

/** The IndexedDB blob store, or `undefined` where the runtime has no IndexedDB. */
export function createBrowserBlobStore(now?: () => number): StackBlobStore | undefined {
  const factory = (globalThis as { readonly indexedDB?: IndexedDbFactoryLike }).indexedDB
  return typeof factory?.open === 'function' ? createIndexedDbBlobStore(factory, now) : undefined
}

const BLOB_STORAGE_UNAVAILABLE_MESSAGE =
  'Durable blob storage is unavailable in this host runtime environment.'

function unavailableBlobStore(): StackBlobStore {
  const fail = (scopeKey?: string): never => {
    throw new CheckpointWriteError(
      BLOB_STORAGE_UNAVAILABLE_MESSAGE,
      scopeKey !== undefined ? { scopeKey } : undefined,
    )
  }
  return {
    async put() {
      return fail()
    },
    async get(blobId) {
      return fail(`${BLOB_STORAGE_PREFIX}${blobId}`)
    },
    async release(blobId) {
      return fail(`${BLOB_STORAGE_PREFIX}${blobId}`)
    },
    async remove(blobId) {
      return fail(`${BLOB_STORAGE_PREFIX}${blobId}`)
    },
  }
}

async function migrateSessionBlobToPrimary(
  primary: StackBlobStore,
  fallbackStore: StackBlobStore,
  record: StoredBlobRecord,
): Promise<void> {
  const input: BlobUploadInput = {
    fileName: record.fileName,
    mimeType: record.mimeType,
    bytes: record.bytes,
  }
  const owners = record.owners.length > 0 ? record.owners : [undefined]
  let migratedId: string | undefined
  for (const owner of owners) {
    migratedId = await primary.put(input, owner)
  }
  if (migratedId === record.blobId) {
    await fallbackStore.remove(record.blobId)
  }
}

function createUpgradeReadThroughBlobStore(
  primary: StackBlobStore,
  sessionFallback: StackStorage,
  now: (() => number) | undefined,
): StackBlobStore {
  const fallbackStore = createStorageBlobStore(sessionFallback, now)
  const hasSessionEntry = async (blobId: string): Promise<boolean> => {
    const raw = await sessionFallback.getItem(`${BLOB_STORAGE_PREFIX}${blobId}`)
    return raw !== null && raw.trim() !== ''
  }
  return {
    put(input, owner) {
      return primary.put(input, owner)
    },
    async get(blobId) {
      const stored = await primary.get(blobId)
      if (stored !== undefined) {
        return stored
      }
      const sessionRecord = await fallbackStore.get(blobId)
      if (sessionRecord === undefined) {
        return undefined
      }
      await migrateSessionBlobToPrimary(primary, fallbackStore, sessionRecord)
      return sessionRecord
    },
    async release(blobId, owner) {
      await primary.release(blobId, owner)
      if (await hasSessionEntry(blobId)) {
        await fallbackStore.release(blobId, owner)
      }
    },
    async remove(blobId) {
      await primary.remove(blobId)
      if (await hasSessionEntry(blobId)) {
        await fallbackStore.remove(blobId)
      }
    },
  }
}

/** Resolves `env`'s blob store: custom bridge, IndexedDB, host storage, else fail closed. */
export function resolveBlobStore(env: StackRuntimeEnv): StackBlobStore {
  const custom = env.blobStore?.()
  if (custom !== undefined) {
    return custom
  }
  const storage = env.storage()
  // The browser default storage drops staged bytes on tab close while the durable journal keeps
  // their references. A host that brings its own storage (Gateway, SQLite) keeps using it.
  if (storage !== undefined && storage === browserSessionStorage()) {
    const browser = createBrowserBlobStore(env.now)
    if (browser !== undefined) {
      return createUpgradeReadThroughBlobStore(browser, storage, env.now)
    }
  }
  if (storage !== undefined) {
    return createStorageBlobStore(storage, env.now, { locks: env.locks() })
  }
  return unavailableBlobStore()
}

export interface OrphanBlobGcResult {
  readonly scanned: number
  readonly removed: readonly string[]
  readonly retained: readonly string[]
}

/**
 * Mark-and-sweep orphan garbage collector for staged binary blobs (GC-2.4): removes any blob
 * whose owners are all absent from `liveRunIds` (and whose age meets optional `minAgeMs`).
 */
export async function collectOrphanedBlobsAsync(
  blobStore: StackBlobStore,
  liveRunIds: ReadonlySet<string>,
  options?: { readonly nowMs?: number | undefined; readonly minAgeMs?: number | undefined },
): Promise<OrphanBlobGcResult> {
  if (typeof blobStore.listBlobIds !== 'function') {
    return { scanned: 0, removed: [], retained: [] }
  }
  const blobIds = await blobStore.listBlobIds()
  const nowMs = options?.nowMs ?? Date.now()
  const minAgeMs = options?.minAgeMs ?? 0
  const removed: string[] = []
  const retained: string[] = []
  for (const blobId of blobIds) {
    const record = await blobStore.get(blobId)
    if (record === undefined) {
      continue
    }
    const hasLiveOwner = record.owners.some((owner) => liveRunIds.has(owner.runId))
    const oldEnough = nowMs - record.createdAt >= minAgeMs
    if (!hasLiveOwner && oldEnough) {
      await blobStore.remove(blobId)
      removed.push(blobId)
    } else {
      retained.push(blobId)
    }
  }
  return { scanned: blobIds.length, removed, retained }
}

/** Releases an owner reference after a durable commit, retrying one transient storage failure. */
export async function releaseBlobOwnerBestEffort(
  blobStore: StackBlobStore,
  blobId: string,
  owner: BlobOwner,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await blobStore.release(blobId, owner)
      return true
    } catch {
      // Retry once; a persistent failure leaves the owned blob safely readable.
    }
  }
  return false
}
