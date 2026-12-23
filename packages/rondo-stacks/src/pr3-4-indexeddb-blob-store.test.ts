import { CheckpointWriteError } from '@tamesystems/durable-effects'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  BlobCollisionError,
  createIndexedDbBlobStore,
  createStorageBlobStore,
  resolveBlobStore,
  type BlobOwner,
  type BlobUploadInput,
} from './blob-store.ts'
import { defaultStackRuntimeEnv, type StackStorage } from './bulk-recovery.ts'
import { createFakeBlobIdb } from './blob-idb.test-support.ts'
import { createMemoryBlobStore, createMemoryStackRuntimeEnv } from './testing.ts'

const PHOTO: BlobUploadInput = {
  fileName: 'dock-photo.jpg',
  mimeType: 'image/jpeg',
  bytes: new Uint8Array([0xff, 0xd8, 0, 1, 2, 255]),
}
const ownerA: BlobOwner = { runId: 'run-a', stepId: 'attach', attachmentIndex: 0 }
const ownerB: BlobOwner = { runId: 'run-b', stepId: 'attach', attachmentIndex: 1 }

function createSessionStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => Array.from(map.keys())[index] ?? null,
    removeItem: (key) => void map.delete(key),
    setItem: (key, value) => void map.set(key, value),
  }
}

let idb = createFakeBlobIdb()
let session = createSessionStorage()

beforeEach(() => {
  idb = createFakeBlobIdb()
  session = createSessionStorage()
  vi.stubGlobal('indexedDB', idb.factory)
  vi.stubGlobal('sessionStorage', session)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const browserBlobStore = () => resolveBlobStore(defaultStackRuntimeEnv(undefined, 'live'))

describe('browser attachment blobs in IndexedDB', () => {
  it('AT1: persists bytes, metadata and owner in IndexedDB and writes nothing to sessionStorage', async () => {
    const setItem = vi.spyOn(session, 'setItem')
    const blobId = await browserBlobStore().put(PHOTO, ownerA)

    expect(idb.records.get(blobId)).toMatchObject({
      blobId,
      fileName: PHOTO.fileName,
      mimeType: PHOTO.mimeType,
      bytes: PHOTO.bytes,
      sizeBytes: PHOTO.bytes.byteLength,
      owners: [ownerA],
    })
    expect(setItem).not.toHaveBeenCalled()
    expect(session.length).toBe(0)
    expect(idb.writeOptions).toEqual([{ durability: 'strict' }])
  })

  it('AT2: recovers the exact blob after tab close and reopen', async () => {
    const blobId = await browserBlobStore().put(PHOTO, ownerA)
    session.clear()

    for (const store of [browserBlobStore(), createIndexedDbBlobStore(idb.factory)]) {
      const record = await store.get(blobId)
      expect(record?.bytes).toEqual(PHOTO.bytes)
      expect(record?.fileName).toBe(PHOTO.fileName)
      expect(record?.mimeType).toBe(PHOTO.mimeType)
      expect(record?.sizeBytes).toBe(PHOTO.bytes.byteLength)
      expect(record?.owners).toEqual([ownerA])
    }
  })

  it('AT3: counts owner references across reopen and refuses a colliding fingerprint', async () => {
    const blobId = await browserBlobStore().put(PHOTO, ownerA)
    expect(await browserBlobStore().put(PHOTO, ownerB)).toBe(blobId)

    await browserBlobStore().release(blobId, ownerA)
    expect((await browserBlobStore().get(blobId))?.owners).toEqual([ownerB])
    expect(idb.records.get(blobId)).toMatchObject({ owners: [ownerB] })
    await browserBlobStore().release(blobId, ownerB)
    expect(idb.records.has(blobId)).toBe(false)
    expect(await browserBlobStore().get(blobId)).toBeUndefined()

    const colliding = createIndexedDbBlobStore(idb.factory, () => 1, {
      fingerprint: () => 'blob_same',
    })
    await colliding.put(PHOTO, ownerA)
    const stored = structuredClone(idb.records.get('blob_same'))
    await expect(
      colliding.put({ ...PHOTO, bytes: new Uint8Array([9]) }, ownerB),
    ).rejects.toBeInstanceOf(BlobCollisionError)
    await expect(colliding.put({ ...PHOTO, mimeType: 'image/png' }, ownerB)).rejects.toBeInstanceOf(
      BlobCollisionError,
    )
    expect(idb.records.get('blob_same')).toEqual(stored)
  })

  it.each(['open', 'transaction', 'commit', 'durability'] as const)(
    'AT4: fails closed with CheckpointWriteError on a %s failure, without another store',
    async (fault) => {
      const blobId = await browserBlobStore().put(PHOTO, ownerA)
      const stored = structuredClone(idb.records.get(blobId))
      idb.fault = fault
      const store = browserBlobStore()
      const operations = [
        () => store.put(PHOTO, ownerB),
        () => store.release(blobId, ownerA),
        () => store.remove(blobId),
        // A relaxed-durability browser can still read; only writes must be refused.
        ...(fault === 'durability' ? [] : [() => store.get(blobId)]),
      ]
      for (const operation of operations) {
        await expect(operation()).rejects.toBeInstanceOf(CheckpointWriteError)
      }
      expect(idb.records.get(blobId)).toEqual(stored)
      expect(session.length).toBe(0)
    },
  )

  it('AT4: fails closed on a corrupt stored record instead of reporting it missing', async () => {
    const blobId = await browserBlobStore().put(PHOTO, ownerA)
    idb.records.set(blobId, { blobId, fileName: PHOTO.fileName })
    await expect(browserBlobStore().get(blobId)).rejects.toBeInstanceOf(CheckpointWriteError)
    await expect(browserBlobStore().put(PHOTO, ownerB)).rejects.toBeInstanceOf(CheckpointWriteError)
    await expect(browserBlobStore().release(blobId, ownerA)).rejects.toBeInstanceOf(
      CheckpointWriteError,
    )
    expect(idb.records.get(blobId)).toEqual({ blobId, fileName: PHOTO.fileName })
  })

  it('AT5: keeps a host blobStore, then host storage, ahead of IndexedDB', async () => {
    const custom = createMemoryBlobStore()
    const base = defaultStackRuntimeEnv(undefined, 'live')
    expect(resolveBlobStore({ ...base, blobStore: () => custom })).toBe(custom)

    // Ignition spreads the browser default env and swaps in server-side Gateway storage.
    const hostWrites = new Map<string, string>()
    const storage: StackStorage = {
      getItem: (key) => hostWrites.get(key) ?? null,
      setItem: (key, value) => void hostWrites.set(key, value),
      removeItem: (key) => void hostWrites.delete(key),
    }
    await resolveBlobStore({ ...base, storage: () => storage }).put(PHOTO, ownerA)
    expect(hostWrites.size).toBe(1)
    expect(idb.records.size).toBe(0)
  })

  it('AT5: without indexedDB uses env.storage(), else fails closed', async () => {
    vi.stubGlobal('indexedDB', undefined)
    const env = createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })
    const blobId = await resolveBlobStore(env).put(PHOTO, ownerA)
    expect((await resolveBlobStore(env).get(blobId))?.bytes).toEqual(PHOTO.bytes)
    await browserBlobStore().put(PHOTO, ownerA)
    expect(session.length).toBe(1)
    await expect(
      resolveBlobStore({ ...env, storage: () => undefined }).put(PHOTO),
    ).rejects.toBeInstanceOf(CheckpointWriteError)
  })

  it('AT6: reads through pre-upgrade sessionStorage blobs on IndexedDB miss, migrates owners, and cleans up session storage', async () => {
    const priorStore = createStorageBlobStore(session)
    const blobId = await priorStore.put(PHOTO, ownerA)
    await priorStore.put(PHOTO, ownerB)
    expect(session.length).toBe(1)
    expect(idb.records.size).toBe(0)

    const recovered = await browserBlobStore().get(blobId)
    expect(recovered?.bytes).toEqual(PHOTO.bytes)
    expect(recovered?.fileName).toBe(PHOTO.fileName)
    expect(recovered?.mimeType).toBe(PHOTO.mimeType)
    expect(recovered?.owners).toEqual([ownerA, ownerB])

    // Migrated into IndexedDB with all owners and removed from sessionStorage.
    expect(session.length).toBe(0)
    expect(idb.records.get(blobId)).toMatchObject({
      blobId,
      bytes: PHOTO.bytes,
      owners: [ownerA, ownerB],
    })

    // Survives tab close after migration.
    session.clear()
    const afterReopen = await browserBlobStore().get(blobId)
    expect(afterReopen?.bytes).toEqual(PHOTO.bytes)
    expect(afterReopen?.owners).toEqual([ownerA, ownerB])
  })

  it('AT6: releases or removes un-migrated pre-upgrade sessionStorage blobs cleanly and preserves bytes on migration failure', async () => {
    const priorStore = createStorageBlobStore(session)
    const blobId = await priorStore.put(PHOTO, ownerA)
    await priorStore.put(PHOTO, ownerB)

    // Relaxed-durability fault fails migration closed and keeps sessionStorage bytes intact.
    idb.fault = 'durability'
    await expect(browserBlobStore().get(blobId)).rejects.toBeInstanceOf(CheckpointWriteError)
    expect(session.length).toBe(1)

    // Once healthy, release cleans up owners in session storage too.
    idb.fault = null
    await browserBlobStore().release(blobId, ownerA)
    expect((await priorStore.get(blobId))?.owners).toEqual([ownerB])
    await browserBlobStore().release(blobId, ownerB)
    expect(session.length).toBe(0)

    // Direct remove also clears sessionStorage.
    const secondId = await priorStore.put(PHOTO, ownerA)
    expect(session.length).toBe(1)
    await browserBlobStore().remove(secondId)
    expect(session.length).toBe(0)
  })
})
