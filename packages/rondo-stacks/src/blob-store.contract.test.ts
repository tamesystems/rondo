import { describe, expect, it, vi } from 'vite-plus/test'

import type { StackStorage } from './bulk-recovery.ts'
import { createFakeBlobIdb, type FakeBlobIdb } from './blob-idb.test-support.ts'
import {
  BlobCollisionError,
  createBrowserBlobStore,
  createIndexedDbBlobStore,
  createStorageBlobStore,
  type BlobContentFingerprint,
  type BlobOwner,
  type BlobUploadInput,
  type StackBlobStore,
} from './blob-store.ts'
import { createMemoryBlobStore } from './testing.ts'

// Shared conformance suite for every `StackBlobStore` implementation. Every adapter must register
// in `BLOB_STORE_ADAPTERS`; `scripts/architecture.test.ts` fails when a new `create*BlobStore`
// factory exists without an entry here.

const PINNED_COLLISION_A: BlobUploadInput = {
  fileName: 'photo.jpg',
  mimeType: 'image/jpeg',
  bytes: new Uint8Array([59, 157, 1, 0, 123]),
}

const PINNED_COLLISION_B: BlobUploadInput = {
  fileName: 'photo.jpg',
  mimeType: 'image/jpeg',
  bytes: new Uint8Array([141, 132, 2, 0, 89]),
}

const SUFFIXES: readonly Uint8Array[] = [
  new Uint8Array([]),
  new Uint8Array([7]),
  new Uint8Array([0, 255, 17, 42]),
  new Uint8Array(32).fill(0xa5),
]

/** Original 32-bit FNV-1a fingerprint from before the SHA-256 switch, for forced-collision tests. */
function legacyFnvBlobFingerprint(input: BlobUploadInput): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.bytes.byteLength; i += 1) {
    hash ^= input.bytes[i] ?? 0
    hash = Math.imul(hash, 0x01000193)
  }
  for (let i = 0; i < input.fileName.length; i += 1) {
    hash ^= input.fileName.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0')
  return `blob_${hex}_${input.bytes.byteLength}`
}

function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  const out = new Uint8Array(left.byteLength + right.byteLength)
  out.set(left, 0)
  out.set(right, left.byteLength)
  return out
}

function withSuffix(input: BlobUploadInput, suffix: Uint8Array): BlobUploadInput {
  return { ...input, bytes: concatBytes(input.bytes, suffix) }
}

interface BlobStoreTestSubject {
  readonly store: StackBlobStore
  reopen(): Promise<StackBlobStore>
  failNextCleanup(): void
}

interface BlobStoreAdapter {
  readonly name: string
  create(options?: {
    readonly fingerprint?: BlobContentFingerprint | undefined
  }): BlobStoreTestSubject | Promise<BlobStoreTestSubject>
}

type StorageMethod = 'get' | 'set' | 'remove'
type FaultMode = StorageMethod | 'any' | 'cleanup' | null

function createTestStorage(asynchronous: boolean): {
  readonly storage: StackStorage
  readonly map: Map<string, string>
  armFault(mode: FaultMode): void
} {
  const map = new Map<string, string>()
  let fault: FaultMode = null
  const consumeFault = (method: StorageMethod, key: string): void => {
    if (fault === null || !key.startsWith('e1-stacks.blob.')) {
      return
    }
    const shouldFail =
      fault === 'any' ||
      fault === method ||
      (fault === 'cleanup' && (method === 'set' || method === 'remove'))
    if (!shouldFail) {
      return
    }
    fault = null
    throw new Error(`Injected blob storage ${method} failure`)
  }
  const sync = {
    getItem(key: string): string | null {
      consumeFault('get', key)
      return map.get(key) ?? null
    },
    setItem(key: string, value: string): void {
      consumeFault('set', key)
      map.set(key, value)
    },
    removeItem(key: string): void {
      consumeFault('remove', key)
      map.delete(key)
    },
    keys(): readonly string[] {
      return Array.from(map.keys())
    },
  }
  const storage: StackStorage = asynchronous
    ? {
        getItem: async (key) => {
          await Promise.resolve()
          return sync.getItem(key)
        },
        setItem: async (key, value) => {
          await Promise.resolve()
          sync.setItem(key, value)
        },
        removeItem: async (key) => {
          await Promise.resolve()
          sync.removeItem(key)
        },
        keys: async () => {
          await Promise.resolve()
          return sync.keys().slice()
        },
      }
    : sync
  return { storage, map, armFault: (mode) => (fault = mode) }
}

function indexedDbSubject(idb: FakeBlobIdb, make: () => StackBlobStore): BlobStoreTestSubject {
  let failCleanup = false
  const base = make()
  return {
    store: {
      put: (input, owner) => base.put(input, owner),
      get: (blobId) => base.get(blobId),
      release: async (blobId, owner) => {
        idb.fault = failCleanup ? 'commit' : null
        failCleanup = false
        try {
          await base.release(blobId, owner)
        } finally {
          idb.fault = null
        }
      },
      remove: (blobId) => base.remove(blobId),
    },
    reopen: async () => make(),
    failNextCleanup() {
      failCleanup = true
    },
  }
}

const BLOB_STORE_ADAPTERS: readonly BlobStoreAdapter[] = [
  {
    name: 'indexeddb',
    create(options) {
      let clock = 1_700_000_000_000
      const idb = createFakeBlobIdb()
      return indexedDbSubject(idb, () =>
        createIndexedDbBlobStore(idb.factory, () => (clock += 10), options),
      )
    },
  },
  {
    // `createBrowserBlobStore` takes no fingerprint, so forced collisions use the factory above.
    name: 'browser indexeddb',
    create(options) {
      const idb = createFakeBlobIdb()
      if (options?.fingerprint !== undefined) {
        return indexedDbSubject(idb, () =>
          createIndexedDbBlobStore(idb.factory, undefined, options),
        )
      }
      return indexedDbSubject(idb, () => {
        vi.stubGlobal('indexedDB', idb.factory)
        const store = createBrowserBlobStore()
        vi.unstubAllGlobals()
        if (store === undefined) {
          throw new Error('Expected an IndexedDB-backed browser blob store')
        }
        return store
      })
    },
  },
  {
    name: 'memory',
    create(options) {
      let clock = 1_700_000_000_000
      let failCleanup = false
      const base = createMemoryBlobStore(() => (clock += 10), options)
      const store: StackBlobStore = {
        put: (input, owner) => base.put(input, owner),
        get: (blobId) => base.get(blobId),
        release: async (blobId, owner) => {
          if (failCleanup) {
            failCleanup = false
            throw new Error('Injected memory cleanup failure')
          }
          return base.release(blobId, owner)
        },
        remove: (blobId) => base.remove(blobId),
      }
      return {
        store,
        reopen: async () => store,
        failNextCleanup() {
          failCleanup = true
        },
      }
    },
  },
  {
    name: 'storage (sync)',
    create(options) {
      let clock = 1_700_000_000_000
      const testStorage = createTestStorage(false)
      const make = () => createStorageBlobStore(testStorage.storage, () => (clock += 10), options)
      return {
        store: make(),
        reopen: async () => make(),
        failNextCleanup() {
          testStorage.armFault('cleanup')
        },
      }
    },
  },
  {
    name: 'storage (async)',
    create(options) {
      let clock = 1_700_000_000_000
      const testStorage = createTestStorage(true)
      const make = () => createStorageBlobStore(testStorage.storage, () => (clock += 10), options)
      return {
        store: make(),
        reopen: async () => make(),
        failNextCleanup() {
          testStorage.armFault('cleanup')
        },
      }
    },
  },
  {
    name: 'storage reopen over same storage',
    create(options) {
      let clock = 1_700_000_000_000
      const testStorage = createTestStorage(false)
      const make = () => createStorageBlobStore(testStorage.storage, () => (clock += 10), options)
      return {
        store: make(),
        reopen: async () => make(),
        failNextCleanup() {
          testStorage.armFault('cleanup')
        },
      }
    },
  },
]

function owner(runId: string, stepId: string, attachmentIndex: number): BlobOwner {
  return { runId, stepId, attachmentIndex }
}

async function expectExactBlob(
  store: StackBlobStore,
  blobId: string,
  expected: BlobUploadInput,
): Promise<void> {
  const record = await store.get(blobId)
  expect(record).toBeDefined()
  expect(record?.fileName).toBe(expected.fileName)
  expect(record?.mimeType).toBe(expected.mimeType)
  expect(record?.bytes).toEqual(expected.bytes)
  expect(record?.sizeBytes).toBe(expected.bytes.byteLength)
}

async function expectCollision(store: StackBlobStore, conflict: BlobUploadInput): Promise<void> {
  let caught: unknown
  try {
    await store.put(conflict)
  } catch (error: unknown) {
    caught = error
  }
  expect(caught).toBeInstanceOf(BlobCollisionError)
}

function registerBlobStoreConformance(adapter: BlobStoreAdapter): void {
  describe(`StackBlobStore conformance: ${adapter.name}`, () => {
    it('preserves every live reference for the pinned real collision pair and suffixed colliding pairs', async () => {
      const subject = await adapter.create()
      const pastedInputs = [PINNED_COLLISION_A, PINNED_COLLISION_B]
      const ids: string[] = []
      for (const input of pastedInputs) {
        ids.push(await subject.store.put(input))
      }
      expect(ids[1]).not.toBe(ids[0])
      await expectExactBlob(subject.store, ids[0]!, PINNED_COLLISION_A)
      await expectExactBlob(subject.store, ids[1]!, PINNED_COLLISION_B)

      for (const suffix of SUFFIXES) {
        const left = withSuffix(PINNED_COLLISION_A, suffix)
        const right = withSuffix(PINNED_COLLISION_B, suffix)
        const leftId = await subject.store.put(left)
        const rightId = await subject.store.put(right)
        expect(rightId).not.toBe(leftId)
        await expectExactBlob(subject.store, leftId, left)
        await expectExactBlob(subject.store, rightId, right)
      }
    })

    it('refuses forced id collisions with a typed error and preserves the earlier bytes, name and MIME', async () => {
      const subject = await adapter.create({ fingerprint: legacyFnvBlobFingerprint })
      expect(legacyFnvBlobFingerprint(PINNED_COLLISION_A)).toBe(
        legacyFnvBlobFingerprint(PINNED_COLLISION_B),
      )
      const firstId = await subject.store.put(PINNED_COLLISION_A)
      await expectCollision(subject.store, PINNED_COLLISION_B)
      await expectExactBlob(subject.store, firstId, PINNED_COLLISION_A)

      for (const suffix of SUFFIXES) {
        const left = withSuffix(PINNED_COLLISION_A, suffix)
        const right = withSuffix(PINNED_COLLISION_B, suffix)
        expect(legacyFnvBlobFingerprint(left)).toBe(legacyFnvBlobFingerprint(right))
        const leftId = await subject.store.put(left)
        await expectCollision(subject.store, right)
        await expectExactBlob(subject.store, leftId, left)
      }
    })

    it('keeps identical bytes with a different MIME type as distinct live references', async () => {
      const subject = await adapter.create()
      const jpeg = PINNED_COLLISION_A
      const png: BlobUploadInput = { ...jpeg, mimeType: 'image/png' }
      const jpegId = await subject.store.put(jpeg)
      const pngId = await subject.store.put(png)
      expect(pngId).not.toBe(jpegId)
      await expectExactBlob(subject.store, jpegId, jpeg)
      await expectExactBlob(subject.store, pngId, png)
    })

    it('handles concurrent writes without overwriting or losing any successful reference', async () => {
      const subject = await adapter.create()
      const pairInputs = [PINNED_COLLISION_A, PINNED_COLLISION_B]
      const results = await Promise.allSettled(pairInputs.map((input) => subject.store.put(input)))
      expect(results).toHaveLength(2)
      const fulfilledIds: string[] = []
      for (let index = 0; index < results.length; index += 1) {
        const result = results[index]!
        if (result.status === 'fulfilled') {
          fulfilledIds.push(result.value)
          await expectExactBlob(subject.store, result.value, pairInputs[index]!)
        } else {
          expect(result.reason).toBeInstanceOf(BlobCollisionError)
        }
      }
      expect(fulfilledIds.length).toBeGreaterThan(0)

      const shared = PINNED_COLLISION_A
      const owners = [
        owner('run-a', 'step', 0),
        owner('run-b', 'step', 0),
        owner('run-c', 'step', 0),
      ]
      const sharedIds = await Promise.all(owners.map((entry) => subject.store.put(shared, entry)))
      expect(new Set(sharedIds).size).toBe(1)
      await expectExactBlob(subject.store, sharedIds[0]!, shared)
    })

    it('keeps ownership and exact contents across reopen and reference release', async () => {
      const subject = await adapter.create()
      const firstOwner = owner('run-1', 'step-a', 0)
      const secondOwner = owner('run-2', 'step-a', 1)
      const firstId = await subject.store.put(PINNED_COLLISION_A, firstOwner)
      const reopened = await subject.reopen()
      const secondId = await reopened.put(PINNED_COLLISION_A, secondOwner)
      expect(secondId).toBe(firstId)
      await expectExactBlob(reopened, firstId, PINNED_COLLISION_A)

      await reopened.release(firstId, firstOwner)
      await expectExactBlob(reopened, firstId, PINNED_COLLISION_A)
      const afterReopen = await subject.reopen()
      await afterReopen.release(firstId, secondOwner)
      expect(await afterReopen.get(firstId)).toBeUndefined()
      expect(await subject.store.get(firstId)).toBeUndefined()
    })

    it('keeps the blob readable and retryable when cleanup fails', async () => {
      const subject = await adapter.create()
      const firstOwner = owner('run-1', 'step-a', 0)
      const secondOwner = owner('run-1', 'step-b', 0)
      const blobId = await subject.store.put(PINNED_COLLISION_A, firstOwner)
      expect(await subject.store.put(PINNED_COLLISION_A, secondOwner)).toBe(blobId)

      subject.failNextCleanup()
      await expect(subject.store.release(blobId, firstOwner)).rejects.toThrow()
      await expectExactBlob(subject.store, blobId, PINNED_COLLISION_A)

      await subject.store.release(blobId, firstOwner)
      await expectExactBlob(subject.store, blobId, PINNED_COLLISION_A)
      await subject.store.release(blobId, secondOwner)
      expect(await subject.store.get(blobId)).toBeUndefined()
    })

    it('does not delete a shared blob when an unrelated owner releases', async () => {
      const subject = await adapter.create()
      const actualOwner = owner('run-1', 'step-a', 0)
      const otherOwner = owner('run-2', 'step-a', 0)
      const blobId = await subject.store.put(PINNED_COLLISION_A, actualOwner)
      await subject.store.release(blobId, otherOwner)
      await expectExactBlob(subject.store, blobId, PINNED_COLLISION_A)
      await subject.store.release(blobId, actualOwner)
      expect(await subject.store.get(blobId)).toBeUndefined()
    })
  })
}

for (const adapter of BLOB_STORE_ADAPTERS) {
  registerBlobStoreConformance(adapter)
}
