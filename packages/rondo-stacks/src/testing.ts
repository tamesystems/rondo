// Test-only entry point for `@tamesystems/rondo-stacks/testing`.
// Re-exports in-memory durable-effects factories and provides in-memory Stack test doubles.

import {
  BlobCollisionError,
  computeBlobContentId,
  type BlobOwner,
  type BlobStoreOptions,
  type BlobUploadInput,
  type StackBlobStore,
  type StoredBlobRecord,
} from './blob-store.ts'
import type {
  StackEffectMode,
  StackMutationDurabilityPolicy,
  StackRuntimeEnv,
  StackStorage,
} from './bulk-recovery.ts'

export {
  createMemoryCasKv,
  createMemoryJournalStore,
  type MemoryCasKv,
} from '@tamesystems/durable-effects/testing'

let nextMemoryOwnerSeq = 0

/** Creates an in-memory `StackRuntimeEnv` with durable-compatible key/value storage for tests. */
export function createMemoryStackRuntimeEnv(
  ownerId: string | undefined,
  options: {
    readonly mutationDurability?: StackMutationDurabilityPolicy | undefined
    readonly effectMode: StackEffectMode
  },
): StackRuntimeEnv {
  nextMemoryOwnerSeq += 1
  const data = new Map<string, string>()
  const storage: StackStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    },
    removeItem: (key) => {
      data.delete(key)
    },
    keys: () => Array.from(data.keys()),
  }
  return {
    ownerId: ownerId ?? `mem-${nextMemoryOwnerSeq}`,
    now: () => Date.now(),
    locks: () => undefined,
    storage: () => storage,
    mutationDurability: options.mutationDurability ?? 'accept-best-effort',
    effectMode: options.effectMode,
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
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

/** Fast in-memory content-addressed blob store for unit tests and simulations. */
export function createMemoryBlobStore(
  now: () => number = () => Date.now(),
  options?: BlobStoreOptions,
): StackBlobStore {
  const fingerprint =
    options?.fingerprint ?? ((input: BlobUploadInput) => computeBlobContentId(input))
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
