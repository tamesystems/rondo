import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { sha256 } from '@noble/hashes/sha2.js'

import type { StackRuntimeEnv, StackStorage } from './bulk-recovery.ts'

// Content-addressed binary blob store for offline Media Object photo/PDF uploads (Phase 20 — Wave 2).
// Keeps large binary payloads out of JSON state & journal records; mobile targets can plug in
// `expo-file-system` and web targets can use IndexedDB or the built-in StackStorage fallback.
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
}

export interface StackBlobStore {
  put(input: BlobUploadInput, owner?: BlobOwner): Promise<string>
  get(blobId: string): Promise<StoredBlobRecord | undefined>
  /** Releases one owner reference; deletes the stored bytes only after the last owner releases. */
  release(blobId: string, owner: BlobOwner): Promise<void>
  /** Unconditionally deletes a blob and all of its owners (explicit administrative cleanup). */
  remove(blobId: string): Promise<void>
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

/** Fast in-memory content-addressed blob store (used in tests and ephemeral sessions). */
export function createMemoryBlobStore(
  now: () => number = () => Date.now(),
  options?: BlobStoreOptions,
): StackBlobStore {
  const fingerprint = options?.fingerprint ?? defaultFingerprint
  const map = new Map<string, StoredBlobRecord>()

  const put = async (input: BlobUploadInput, owner?: BlobOwner): Promise<string> => {
    const blobId = fingerprint(input)
    const existing = map.get(blobId)
    if (existing !== undefined) {
      assertContentMatches(existing, input)
      if (owner === undefined || containsOwner(existing.owners, owner)) {
        return blobId
      }
      map.set(blobId, { ...existing, owners: withOwner(existing.owners, owner) })
      return blobId
    }
    const copy = new Uint8Array(input.bytes.byteLength)
    copy.set(input.bytes)
    map.set(blobId, {
      blobId,
      fileName: input.fileName,
      mimeType: input.mimeType,
      bytes: copy,
      sizeBytes: copy.byteLength,
      createdAt: now(),
      owners: owner === undefined ? [] : [{ ...owner }],
    })
    return blobId
  }

  return {
    put,
    async get(blobId) {
      const record = map.get(blobId)
      return record === undefined ? undefined : copyRecord(record)
    },
    async release(blobId, owner) {
      const existing = map.get(blobId)
      if (existing === undefined || !containsOwner(existing.owners, owner)) {
        return
      }
      const remaining = existing.owners.filter((entry) => !sameOwner(entry, owner))
      if (remaining.length === 0) {
        map.delete(blobId)
        return
      }
      map.set(blobId, {
        ...existing,
        owners: remaining.map((entry) => ({ ...entry })),
      })
    },
    async remove(blobId) {
      map.delete(blobId)
    },
  }
}

const storageLocks = new Map<string, Promise<void>>()

function withStorageBlobLock<T>(storageKey: string, work: () => Promise<T>): Promise<T> {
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

/** Durable fallback blob store persisted via any async/sync `StackStorage` (e.g. SQLite / sessionStorage). */
export function createStorageBlobStore(
  storage: StackStorage,
  now: () => number = () => Date.now(),
  options?: BlobStoreOptions,
): StackBlobStore {
  const fingerprint = options?.fingerprint ?? defaultFingerprint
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
      return withStorageBlobLock(storageKey, async () => {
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
      })
    },
    async get(blobId) {
      const storageKey = keyFor(blobId)
      return withStorageBlobLock(storageKey, async () => {
        const record = await readRecord(blobId)
        return record === undefined ? undefined : copyRecord(record)
      })
    },
    async release(blobId, owner) {
      const storageKey = keyFor(blobId)
      await withStorageBlobLock(storageKey, async () => {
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
      })
    },
    async remove(blobId) {
      const storageKey = keyFor(blobId)
      await withStorageBlobLock(storageKey, async () => {
        await storage.removeItem(storageKey)
      })
    },
  }
}

/** Resolves a durable `StackBlobStore` for `env` (custom bridge -> storage fallback -> memory). */
export function resolveBlobStore(env: StackRuntimeEnv): StackBlobStore {
  const custom = env.blobStore?.()
  if (custom !== undefined) {
    return custom
  }
  const storage = env.storage()
  if (storage !== undefined) {
    return createStorageBlobStore(storage, env.now)
  }
  return createMemoryBlobStore(env.now)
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
