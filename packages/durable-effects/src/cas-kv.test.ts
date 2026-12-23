import { describe, expect, it, vi } from 'vite-plus/test'

import {
  CheckpointWriteError,
  adaptCasKeyValueStorageToCasKv,
  createJournalDataStore,
  computeOpaqueCasRevision,
  type CasKeyValueEntry,
  type CasKeyValueMutationOptions,
  type CasKeyValueStorageLike,
} from './index.ts'
import { createMemoryCasKv, getCasKvConformanceCases, runCasKvConformance } from './testing.ts'

function createInMemoryCasKeyValueStorage(): {
  readonly rows: Map<string, CasKeyValueEntry>
  readonly lastOptions: CasKeyValueMutationOptions[]
  readonly storage: CasKeyValueStorageLike
} {
  const rows = new Map<string, CasKeyValueEntry>()
  const lastOptions: CasKeyValueMutationOptions[] = []
  let seq = 0
  const storage: CasKeyValueStorageLike = {
    async get(key) {
      return rows.get(key) ?? null
    },
    async list(prefix) {
      return Array.from(rows.values()).filter((entry) => entry.key.startsWith(prefix))
    },
    async cas(key, expectedRevision, value, options) {
      if (options !== undefined) {
        lastOptions.push(options)
      }
      const current = rows.get(key) ?? null
      if (expectedRevision === null) {
        if (current !== null) {
          return false
        }
      } else if (current === null || current.revision !== expectedRevision) {
        return false
      }
      if (value === null) {
        rows.delete(key)
      } else {
        seq += 1
        rows.set(key, {
          key,
          value,
          revision: options?.nextRevision ?? `storage-rev-${seq}`,
        })
      }
      return true
    },
  }
  return { rows, lastOptions, storage }
}

describe('CasKv acceptance criteria', () => {
  it('AT1: get returns null on absent key, cas(key, null, value) commits and persists { value, revision }', async () => {
    const kv = createMemoryCasKv()
    expect(await kv.get('draft:1')).toBeNull()

    const created = await kv.cas('draft:1', null, '{"step":1}')
    expect(created.status).toBe('committed')
    if (created.status !== 'committed') {
      throw new Error('Expected committed result')
    }
    expect(created.revision).toBeTypeOf('string')
    expect(created.revision).not.toBe('')

    const stored = await kv.get('draft:1')
    expect(stored).toEqual({
      value: '{"step":1}',
      revision: created.revision,
    })
  })

  it('AT2: rejects cas with null or wrong expectedRevision on an existing key without mutating stored value or revision', async () => {
    const kv = createMemoryCasKv()
    const created = await kv.cas('draft:2', null, 'original')
    expect(created.status).toBe('committed')
    if (created.status !== 'committed' || created.revision === null) {
      throw new Error('Expected initial commit')
    }

    const nullAttempt = await kv.cas('draft:2', null, 'overwrite-null')
    expect(nullAttempt).toEqual({ status: 'conflict' })

    const wrongRevAttempt = await kv.cas('draft:2', 'wrong-rev', 'overwrite-wrong')
    expect(wrongRevAttempt).toEqual({ status: 'conflict' })

    const stored = await kv.get('draft:2')
    expect(stored).toEqual({ value: 'original', revision: created.revision })
  })

  it('AT3: 8 concurrent cas(key, null, payload) calls yield exactly 1 committed and 7 conflict results', async () => {
    const kv = createMemoryCasKv()
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) => kv.cas('race:key', null, `payload-${index}`)),
    )

    const committed = results.filter((result) => result.status === 'committed')
    const conflicts = results.filter((result) => result.status === 'conflict')

    expect(committed).toHaveLength(1)
    expect(conflicts).toHaveLength(7)

    const winnerIndex = results.findIndex((result) => result.status === 'committed')
    const winner = committed[0]
    expect(winner?.status).toBe('committed')
    if (winner?.status !== 'committed') {
      throw new Error('Expected winner')
    }
    expect(await kv.get('race:key')).toEqual({
      value: `payload-${winnerIndex}`,
      revision: winner.revision,
    })
  })

  it('AT4: list(prefix) returns code-point sorted matching entries and omits revision-checked deletes', async () => {
    const kv = createMemoryCasKv()
    const seededKeys = [
      ['scope:b', 'val-b'],
      ['scope:B', 'val-B'],
      ['scope:a:10', 'val-a10'],
      ['scope:a:2', 'val-a2'],
      ['scope2:other', 'val-other'],
      ['unrelated:x', 'val-x'],
    ] as const

    const revisions = new Map<string, string>()
    for (const [key, value] of seededKeys) {
      const res = await kv.cas(key, null, value)
      expect(res.status).toBe('committed')
      if (res.status !== 'committed' || res.revision === null) {
        throw new Error(`Expected commit for ${key}`)
      }
      revisions.set(key, res.revision)
    }

    const beforeDelete = await kv.list('scope:')
    expect(beforeDelete).toEqual([
      { key: 'scope:B', value: 'val-B', revision: revisions.get('scope:B') },
      { key: 'scope:a:10', value: 'val-a10', revision: revisions.get('scope:a:10') },
      { key: 'scope:a:2', value: 'val-a2', revision: revisions.get('scope:a:2') },
      { key: 'scope:b', value: 'val-b', revision: revisions.get('scope:b') },
    ])

    const revB = revisions.get('scope:b')!
    expect(await kv.cas('scope:b', 'wrong-rev', null)).toEqual({ status: 'conflict' })
    expect(await kv.cas('scope:b', revB, null)).toEqual({ status: 'committed', revision: null })
    expect(await kv.get('scope:b')).toBeNull()

    const afterDelete = await kv.list('scope:')
    expect(afterDelete).toEqual([
      { key: 'scope:B', value: 'val-B', revision: revisions.get('scope:B') },
      { key: 'scope:a:10', value: 'val-a10', revision: revisions.get('scope:a:10') },
      { key: 'scope:a:2', value: 'val-a2', revision: revisions.get('scope:a:2') },
    ])
  })

  it('AT5: adaptCasKeyValueStorageToCasKv returns { status: ambiguous, message, cause } when cas rejects or throws', async () => {
    const networkDrop = new Error('Gateway socket closed before CAS response arrived')
    const rejectingStorage: CasKeyValueStorageLike = {
      async get() {
        return null
      },
      async list() {
        return []
      },
      async cas() {
        throw networkDrop
      },
    }

    const adapted = adaptCasKeyValueStorageToCasKv(rejectingStorage)
    const outcome = await adapted.cas('scope:lost', null, '{"attempt":1}')
    expect(outcome).toEqual({
      status: 'ambiguous',
      message: 'Gateway socket closed before CAS response arrived',
      cause: networkDrop,
    })

    const throwingSyncStorage: CasKeyValueStorageLike = {
      async get() {
        return null
      },
      async list() {
        return []
      },
      cas() {
        throw 'raw-timeout'
      },
    }
    const syncAdapted = adaptCasKeyValueStorageToCasKv(throwingSyncStorage)
    const syncOutcome = await syncAdapted.cas('scope:lost-sync', 'rev-1', '{"attempt":2}')
    expect(syncOutcome.status).toBe('ambiguous')
    if (syncOutcome.status !== 'ambiguous') {
      throw new Error('Expected ambiguous result')
    }
    expect(syncOutcome.message).toContain('raw-timeout')
    expect(syncOutcome.cause).toBe('raw-timeout')
  })

  it('computeOpaqueCasRevision is deterministic, opaque, and distinguishes distinct payloads and nonces', () => {
    const revA1 = computeOpaqueCasRevision('payload-a')
    const revA2 = computeOpaqueCasRevision('payload-a')
    const revB = computeOpaqueCasRevision('payload-b')
    const revN1 = computeOpaqueCasRevision('payload-a', 1)
    const revN2 = computeOpaqueCasRevision('payload-a', 2)

    expect(revA1).toMatch(/^cas:v1:[0-9a-f]{16}$/)
    expect(revA1).toBe(revA2)
    expect(revA1).not.toBe(revB)
    expect(revN1).not.toBe(revN2)
    expect(revN1).not.toBe(revA1)
  })

  it('MemoryCasKv advances revision on identical payload rewrites and supports raw seed/snapshot', async () => {
    const kv = createMemoryCasKv()
    const first = await kv.cas('aba:k', null, 'same-value')
    expect(first.status).toBe('committed')
    if (first.status !== 'committed' || first.revision === null) {
      throw new Error('Expected first commit')
    }
    const second = await kv.cas('aba:k', first.revision, 'same-value')
    expect(second.status).toBe('committed')
    if (second.status !== 'committed' || second.revision === null) {
      throw new Error('Expected second commit')
    }
    expect(second.revision).not.toBe(first.revision)
    expect(await kv.cas('aba:k', first.revision, 'stale')).toEqual({ status: 'conflict' })

    const seeded = kv.seedRaw('corrupt:k', '{broken')
    expect(kv.snapshotRaw('corrupt:k')).toEqual(seeded)
    expect(await kv.get('corrupt:k')).toEqual(seeded)
  })

  it('rejects stale CAS after identical bytes are recreated by a fresh storage adapter realm', async () => {
    const { storage } = createInMemoryCasKeyValueStorage()
    const open = async () => {
      vi.resetModules()
      const realm = await import('./cas-kv.ts')
      return realm.adaptCasKeyValueStorageToCasKv(storage)
    }
    const first = await open()
    const created = await first.cas('draft', null, 'same')
    if (created.status !== 'committed' || created.revision === null) {
      throw new Error('Expected initial commit')
    }
    expect(await first.cas('draft', created.revision, null)).toEqual({
      status: 'committed',
      revision: null,
    })
    const second = await open()
    const recreated = await second.cas('draft', null, 'same')
    expect(recreated).toEqual({ status: 'committed', revision: expect.any(String) })
    if (recreated.status !== 'committed') {
      throw new Error('Expected recreated row')
    }
    expect(recreated.revision).not.toBe(created.revision)
    expect(await first.cas('draft', created.revision, 'stale')).toEqual({ status: 'conflict' })
    expect(await second.get('draft')).toEqual({ value: 'same', revision: recreated.revision })
  })

  it('rejects stale ifMatch after identical JSON is recreated by a fresh JournalDataStore realm', async () => {
    const { storage } = createInMemoryCasKeyValueStorage()
    const open = async () => {
      vi.resetModules()
      const realm = await import('./index.ts')
      const kv = realm.adaptCasKeyValueStorageToCasKv(storage)
      return { data: realm.createJournalDataStore(kv), conflict: realm.AttemptConflictError }
    }
    const first = await open()
    const created = await first.data.putData('draft', { step: 1 }, { ifMatch: null })
    await first.data.deleteData('draft', { ifMatch: created.revision })
    const second = await open()
    const recreated = await second.data.putData('draft', { step: 1 }, { ifMatch: null })
    expect(recreated.revision).not.toBe(created.revision)
    await expect(
      first.data.deleteData('draft', { ifMatch: created.revision }),
    ).rejects.toBeInstanceOf(first.conflict)
    expect(await second.data.getData('draft')).toMatchObject({ ...recreated, value: { step: 1 } })
  })

  it('advances the CAS sequence even when getRandomValues repeats the same bytes', async () => {
    const { storage } = createInMemoryCasKeyValueStorage()
    const kv = adaptCasKeyValueStorageToCasKv(storage)
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => bytes.fill(7) })
    try {
      const first = await kv.cas('draft', null, 'same')
      if (first.status !== 'committed' || first.revision === null) {
        throw new Error('Expected initial commit')
      }
      const next = await kv.cas('draft', first.revision, 'same')
      expect(next).toEqual({ status: 'committed', revision: expect.any(String) })
      expect(next).not.toEqual(first)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('refuses to generate a CAS revision without Web Crypto before calling storage', async () => {
    const { storage, rows } = createInMemoryCasKeyValueStorage()
    vi.stubGlobal('crypto', undefined)
    try {
      const kv = adaptCasKeyValueStorageToCasKv(storage)
      const result = await kv.cas('draft', null, 'same')
      expect(result).toMatchObject({
        status: 'ambiguous',
        message: expect.stringContaining('Web Crypto'),
      })
      await expect(
        createJournalDataStore(kv).putData('draft', 'same', { ifMatch: null }),
      ).rejects.toBeInstanceOf(CheckpointWriteError)
      expect(rows.size).toBe(0)
      expect(await kv.cas('draft', null, 'same', { revision: 'provided' })).toEqual({
        status: 'committed',
        revision: 'provided',
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('adaptCasKeyValueStorageToCasKv forwards fence and attemptId options and sorts list output', async () => {
    const { storage, lastOptions } = createInMemoryCasKeyValueStorage()
    const adapted = adaptCasKeyValueStorageToCasKv(storage)
    const fence = { lockName: 'lock:1', ownerId: 'owner:1', fenceToken: 'ft-1' }

    const res = await adapted.cas('k:b', null, 'vb', { fence, attemptId: 'att-1' })
    expect(res.status).toBe('committed')
    expect(lastOptions[0]).toMatchObject({
      fence,
      attemptId: 'att-1',
    })
    expect(lastOptions[0]?.nextRevision).toMatch(/^cas:v1:[0-9a-f]{16}$/)

    await adapted.cas('k:a', null, 'va')
    const listed = await adapted.list('k:')
    expect(listed.map((entry) => entry.key)).toEqual(['k:a', 'k:b'])
  })

  it('runCasKvConformance executes directly without a runner and returns a summary', async () => {
    const cases = getCasKvConformanceCases(() => createMemoryCasKv())
    expect(cases.length).toBeGreaterThanOrEqual(5)

    const summary = await runCasKvConformance('memory-direct', () => createMemoryCasKv())
    expect(summary.suiteName).toBe('memory-direct')
    expect(summary.passed).toBe(cases.length)
    expect(summary.caseNames.length).toBe(cases.length)
  })
})

runCasKvConformance('memory CasKv', () => createMemoryCasKv(), { describe, it })

runCasKvConformance(
  'adapted CasKeyValueStorageLike',
  () => adaptCasKeyValueStorageToCasKv(createInMemoryCasKeyValueStorage().storage),
  { describe, it },
)
