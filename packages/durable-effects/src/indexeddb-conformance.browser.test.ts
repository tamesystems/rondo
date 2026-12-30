import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { isAttemptConflictError, isCheckpointWriteError } from './index.ts'
import { createIndexedDbCasKv, createIndexedDbJournalStore } from './indexeddb.ts'
import { runCasKvConformance, runJournalStoreConformance } from './testing.ts'

let databaseName: string
const handles: { close(): Promise<void> }[] = []

beforeEach(() => {
  databaseName = `durable-effects-test-${crypto.randomUUID()}`
})

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(handles.splice(0).map((handle) => handle.close()))
  await new Promise<void>((resolve, reject) => {
    const request = window.indexedDB.deleteDatabase(databaseName)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error(`Leaked connection to ${databaseName}`))
  })
})

// Use the adapters' browser defaults for both IndexedDB and Web Locks.
function openKv() {
  const kv = createIndexedDbCasKv({ namespace: 'test', databaseName })
  handles.push(kv)
  expect(kv.durability).toBe('strict')
  return kv
}

function openJournal() {
  const store = createIndexedDbJournalStore({ namespace: 'test', databaseName })
  handles.push(store)
  expect(store.durability).toBe('strict')
  return store
}

runCasKvConformance('Chromium IndexedDB', openKv, { describe, it })

runJournalStoreConformance(
  'Chromium IndexedDB',
  () => ({
    store: openJournal(),
    async seedCorruptRaw(scopeKey, rawJson) {
      expect(await openKv().cas(scopeKey, null, rawJson)).toMatchObject({ status: 'committed' })
    },
  }),
  { describe, it },
)

it('exposes dispatch ownership to another handle only while the Web Lock is held', async () => {
  const first = openJournal()
  const second = openJournal()
  await first.ownership.hold('attempt', async () => {
    expect(await second.ownership.isHeld('attempt')).toBe(true)
    const { held } = await navigator.locks.query()
    expect(
      held?.some((lock) => lock.name?.includes(databaseName) && lock.mode === 'exclusive'),
    ).toBe(true)
  })
  expect(await second.ownership.isHeld('attempt')).toBe(false)
})

// A successful IDBRequest is still rollbackable until its transaction completes.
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

it('retains the committed CAS value and revision after an aborted replacement and reopen', async () => {
  const kv = openKv()
  expect(await kv.cas('key', null, 'original')).toMatchObject({ status: 'committed' })
  const original = await kv.get('key')
  expect(original?.value).toBe('original')
  const abort = abortNextPut()
  expect(await kv.cas('key', original!.revision, 'replacement')).toMatchObject({
    status: 'ambiguous',
  })
  expect(abort).toHaveBeenCalledOnce()
  await kv.close()

  const reopened = openKv()
  expect(await reopened.list('')).toEqual([{ key: 'key', ...original }])
  expect(await reopened.cas('key', original!.revision, 'recovered')).toMatchObject({
    status: 'committed',
  })
  expect((await reopened.get('key'))?.value).toBe('recovered')
})

const claim = {
  scopeKey: 'order:1',
  attemptId: 'first',
  nextRevision: 'pending-1',
  payload: { order: 1 },
  stepIndex: 0,
  steps: [],
  nowMs: 1000,
}

it('leaves no partial claim after abort and allows a fresh claim on reopen', async () => {
  const store = openJournal()
  const abort = abortNextPut()
  await expect(store.claim(claim)).rejects.toSatisfy(isCheckpointWriteError)
  expect(abort).toHaveBeenCalledOnce()
  await store.close()

  const reopened = openJournal()
  expect(await reopened.read(claim.scopeKey)).toBeNull()
  expect(await reopened.list()).toEqual([])
  const pending = await reopened.claim(claim)
  expect(pending.status).toBe('pending')
  expect(await reopened.read(claim.scopeKey)).toEqual(pending)
})

it('preserves the pending checkpoint after an aborted settlement and blocks replay on reopen', async () => {
  const store = openJournal()
  const pending = await store.claim(claim)
  const settlement = {
    scopeKey: pending.scopeKey,
    attemptId: pending.attemptId,
    expectedRevision: pending.revision,
    nextRevision: 'confirmed-1',
    status: 'confirmed' as const,
    output: { receipt: 'R1' },
    nowMs: 1001,
  }
  const abort = abortNextPut()
  await expect(store.settle(settlement)).rejects.toSatisfy(isCheckpointWriteError)
  expect(abort).toHaveBeenCalledOnce()
  await store.close()

  const reopened = openJournal()
  expect(await reopened.list()).toEqual([pending])
  await expect(reopened.claim({ ...claim, attemptId: 'replay' })).rejects.toSatisfy(
    isAttemptConflictError,
  )
  const receipt = await reopened.settle(settlement)
  expect(receipt).toMatchObject({ status: 'confirmed', output: settlement.output })
  await reopened.close()
  expect(await openJournal().list()).toEqual([receipt])
})
