import { isCheckpointWriteError } from '@tamesystems/durable-effects'
import type { IndexedDbOpenRequestLike } from '@tamesystems/durable-effects/indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  BlobCollisionError,
  computeBlobContentId,
  createIndexedDbBlobStore,
  type BlobStoreOptions,
} from './blob-store.ts'

let databaseName: string

beforeEach(() => {
  databaseName = `stack-blobs-test-${crypto.randomUUID()}`
})

afterEach(async () => {
  vi.restoreAllMocks()
  await new Promise<void>((resolve, reject) => {
    const request = window.indexedDB.deleteDatabase(databaseName)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error(`Leaked connection to ${databaseName}`))
  })
})

function openStore(options?: BlobStoreOptions) {
  // Redirect only the fixed production database name. Chromium owns every request and transaction.
  return createIndexedDbBlobStore(
    {
      open(_name, version) {
        return window.indexedDB.open(databaseName, version) as unknown as IndexedDbOpenRequestLike
      },
    },
    undefined,
    options,
  )
}

const photo = {
  fileName: 'photo.jpg',
  mimeType: 'image/jpeg',
  bytes: new Uint8Array([59, 157, 1, 0, 123]),
}
const other = { ...photo, bytes: new Uint8Array([141, 132, 2, 0, 89]) }
const first = { runId: 'run-a', stepId: 'upload', attachmentIndex: 0 }
const second = { ...first, runId: 'run-b' }

describe('StackBlobStore conformance in Chromium IndexedDB', () => {
  it('stages a snapshot of the bytes and metadata that survives reopening', async () => {
    const bytes = photo.bytes.slice()
    const staged = openStore().put({ ...photo, bytes }, first)
    bytes.fill(0)
    const blobId = await staged
    expect(blobId).toBe(computeBlobContentId(photo))
    expect(await openStore().get(blobId)).toMatchObject({
      ...photo,
      blobId,
      sizeBytes: photo.bytes.byteLength,
      owners: [first],
    })
  })

  it('keeps the pinned collision pair and distinct MIME types readable after concurrent writes', async () => {
    const inputs = [photo, other, { ...photo, mimeType: 'image/png' }]
    const ids = await Promise.all(inputs.map((input) => openStore().put(input)))
    expect(new Set(ids).size).toBe(inputs.length)
    const reopened = openStore()
    for (const [index, id] of ids.entries()) {
      expect(await reopened.get(id)).toMatchObject(inputs[index]!)
    }
  })

  it('refuses a forced fingerprint collision without replacing the original bytes or owner', async () => {
    const options = { fingerprint: () => 'same-id' }
    const store = openStore(options)
    const id = await store.put(photo, first)
    await expect(store.put(other, second)).rejects.toBeInstanceOf(BlobCollisionError)
    expect(await openStore(options).get(id)).toMatchObject({ ...photo, owners: [first] })
  })

  it('merges concurrent owners and deletes the blob only when its last owner releases it', async () => {
    const ids = await Promise.all(
      [first, second, first].map((owner) => openStore().put(photo, owner)),
    )
    expect(new Set(ids).size).toBe(1)
    const id = ids[0]!
    const reopened = openStore()
    await reopened.release(id, { ...first, attachmentIndex: 1 })
    const record = await reopened.get(id)
    expect(record?.owners).toHaveLength(2)
    expect(record?.owners).toEqual(expect.arrayContaining([first, second]))
    await reopened.release(id, first)
    expect(await openStore().get(id)).toMatchObject({ ...photo, owners: [second] })
    await openStore().release(id, second)
    expect(await reopened.get(id)).toBeUndefined()
  })

  it('rolls back staging after request success and preserves earlier blobs across reopen', async () => {
    const store = openStore()
    const id = await store.put(photo, first)
    const original = await store.get(id)
    const abort = abortNextPut()
    await expect(store.put(other, second)).rejects.toSatisfy(isCheckpointWriteError)
    expect(abort).toHaveBeenCalledOnce()

    const reopened = openStore()
    expect(await reopened.listBlobIds?.()).toEqual([id])
    expect(await reopened.get(id)).toEqual(original)
    expect(await reopened.get(computeBlobContentId(other))).toBeUndefined()
    const retried = await reopened.put(other, second)
    expect(await openStore().get(retried)).toMatchObject({ ...other, owners: [second] })
  })

  it('rolls back an interrupted owner release and allows cleanup to be retried', async () => {
    const store = openStore()
    const id = await store.put(photo, first)
    expect(await store.put(photo, second)).toBe(id)
    const abort = abortNextPut()
    await expect(store.release(id, first)).rejects.toSatisfy(isCheckpointWriteError)
    expect(abort).toHaveBeenCalledOnce()

    const reopened = openStore()
    expect(await reopened.get(id)).toMatchObject({ ...photo, owners: [first, second] })
    await reopened.release(id, first)
    expect(await reopened.get(id)).toMatchObject({ ...photo, owners: [second] })
    await reopened.release(id, second)
    expect(await openStore().listBlobIds?.()).toEqual([])
  })
})

// Roll back the actual adapter write after IDB accepts its value but before commit.
function abortNextPut() {
  const abort = vi.fn((transaction: IDBTransaction) => transaction.abort())
  const put = vi.spyOn(IDBObjectStore.prototype, 'put')
  put.mockImplementationOnce(function (this: IDBObjectStore, ...args) {
    put.mockRestore()
    const request = this.put(...args)
    request.addEventListener('success', () => abort(this.transaction))
    return request
  })
  return abort
}
