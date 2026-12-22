import { describe, expect, it, vi } from 'vite-plus/test'

import type { CasKv, CasResult } from '@tamesystems/rondo-stacks/core'
import { createMemoryCasKv } from '@tamesystems/rondo-stacks/testing'

import {
  buildScopedDraftStorageKey,
  createScopedDraftCasStore,
  hydrateScopedPatchDraft,
  saveScopedDraft,
  SCOPED_DRAFT_KEY_PREFIX,
  type DraftScope,
  type KeyValueStore,
} from './core.ts'

function makeMemoryStorage(): KeyValueStore {
  const data = new Map<string, string>()
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    },
    removeItem: (key) => {
      data.delete(key)
    },
  }
}

const SCOPE: DraftScope = {
  serverOrigin: 'https://ais.example.test',
  environment: 'JDV920',
  user: 'JDE',
  componentId: 'orchestration',
  omwObjectName: 'ORCH_FAST_DRAFT_TEST',
}

describe('hydrateScopedPatchDraft baseline conflict preservation', () => {
  it('preserves stored baseFingerprint and flags hasBaselineConflict when the server moved', () => {
    const store = makeMemoryStorage()
    const baseSnapshot = { name: 'ORCH_FAST_DRAFT_TEST', description: 'Original' }
    const saved = saveScopedDraft(
      {
        scope: SCOPE,
        baselineSnapshot: baseSnapshot,
        baseFingerprint: 'fp-base-v1',
        patches: [{ op: 'set', path: ['description'], value: 'Edited locally' }],
      },
      store,
    )
    expect(saved.ok).toBe(true)
    if (!saved.ok) {
      return
    }

    const hydrated = hydrateScopedPatchDraft(saved.draft, {
      snapshot: { name: 'ORCH_FAST_DRAFT_TEST', description: 'Changed on server' },
      fingerprint: 'fp-server-v2',
      lifecycle: 'shared',
    })

    expect(hydrated.hasBaselineConflict).toBe(true)
    expect(hydrated.baseFingerprint).toBe('fp-base-v1')
    expect(hydrated.serverFingerprint).toBe('fp-server-v2')
    expect(hydrated.snapshot['description']).toBe('Edited locally')
  })

  it('does not flag a baseline conflict when fingerprints match', () => {
    const store = makeMemoryStorage()
    const baseSnapshot = { name: 'ORCH_FAST_DRAFT_TEST', description: 'Original' }
    const saved = saveScopedDraft(
      {
        scope: SCOPE,
        baselineSnapshot: baseSnapshot,
        baseFingerprint: 'fp-same',
        patches: [{ op: 'set', path: ['description'], value: 'Edited locally' }],
      },
      store,
    )
    expect(saved.ok).toBe(true)
    if (!saved.ok) {
      return
    }

    const hydrated = hydrateScopedPatchDraft(saved.draft, {
      snapshot: baseSnapshot,
      fingerprint: 'fp-same',
      lifecycle: 'reserved',
    })

    expect(hydrated.hasBaselineConflict).toBe(false)
    expect(hydrated.baseFingerprint).toBe('fp-same')
    expect(hydrated.serverFingerprint).toBe('fp-same')
  })
})

describe('createScopedDraftCasStore', () => {
  it('saves a new scoped draft with ifMatch: null and reloads its draft and revision', async () => {
    const store = createScopedDraftCasStore(createMemoryCasKv())
    expect(await store.load(SCOPE)).toBeUndefined()

    const baseSnapshot = { name: 'ORCH_FAST_DRAFT_TEST', description: 'Original' }
    const created = await store.save(
      {
        scope: SCOPE,
        baselineSnapshot: baseSnapshot,
        baseFingerprint: 'fp-base-v1',
        patches: [{ op: 'set', path: ['description'], value: 'Draft v1' }],
        lifecycle: 'personal',
        savedAt: '2026-12-22T09:00:00Z',
      },
      { ifMatch: null },
    )
    expect(created.ok).toBe(true)
    if (!created.ok) {
      return
    }
    expect(created.revision).toEqual(expect.any(String))
    expect(created.revision.length).toBeGreaterThan(0)
    expect(created.draft.baseFingerprint).toBe('fp-base-v1')
    expect(created.draft.structureDigest).toEqual(expect.any(String))
    expect(created.draft.patches).toEqual([{ op: 'set', path: ['description'], value: 'Draft v1' }])

    const loaded = await store.load(SCOPE)
    expect(loaded).toEqual({ draft: created.draft, revision: created.revision })

    const updated = await store.save(
      {
        scope: SCOPE,
        baselineSnapshot: baseSnapshot,
        baseFingerprint: 'fp-base-v1',
        patches: [{ op: 'set', path: ['description'], value: 'Draft v2' }],
        savedAt: '2026-12-22T09:05:00Z',
      },
      { ifMatch: created.revision },
    )
    expect(updated.ok).toBe(true)
    if (!updated.ok) {
      return
    }
    expect(updated.revision).not.toBe(created.revision)
    expect(await store.load(SCOPE)).toEqual({ draft: updated.draft, revision: updated.revision })

    const deleted = await store.delete(SCOPE, { ifMatch: updated.revision })
    expect(deleted).toEqual({ ok: true })
    expect(await store.load(SCOPE)).toBeUndefined()
  })

  it('rejects stale revisions and duplicate ifMatch: null creates with conflict without overwriting newer drafts', async () => {
    const store = createScopedDraftCasStore(createMemoryCasKv())
    const baseSnapshot = { name: 'ORCH_FAST_DRAFT_TEST', description: 'Original' }

    const first = await store.save(
      {
        scope: SCOPE,
        baselineSnapshot: baseSnapshot,
        baseFingerprint: 'fp-v1',
        patches: [{ op: 'set', path: ['description'], value: 'Writer 1' }],
      },
      { ifMatch: null },
    )
    expect(first.ok).toBe(true)
    if (!first.ok) {
      return
    }

    const staleSave = await store.save(
      {
        scope: SCOPE,
        baselineSnapshot: baseSnapshot,
        baseFingerprint: 'fp-v1',
        patches: [{ op: 'set', path: ['description'], value: 'Stale writer' }],
      },
      { ifMatch: 'stale-rev' },
    )
    expect(staleSave.ok).toBe(false)
    if (!staleSave.ok) {
      expect(staleSave.reason).toBe('conflict')
      expect(staleSave.message.trim().length).toBeGreaterThan(0)
      expect(staleSave.message).not.toContain('\n')
    }

    const duplicateCreate = await store.save(
      {
        scope: SCOPE,
        baselineSnapshot: baseSnapshot,
        baseFingerprint: 'fp-v1',
        patches: [{ op: 'set', path: ['description'], value: 'Second creator' }],
      },
      { ifMatch: null },
    )
    expect(duplicateCreate.ok).toBe(false)
    if (!duplicateCreate.ok) {
      expect(duplicateCreate.reason).toBe('conflict')
      expect(duplicateCreate.message.trim().length).toBeGreaterThan(0)
    }

    const staleDelete = await store.delete(SCOPE, { ifMatch: 'stale-rev' })
    expect(staleDelete.ok).toBe(false)
    if (!staleDelete.ok) {
      expect(staleDelete.reason).toBe('conflict')
      expect(staleDelete.message.trim().length).toBeGreaterThan(0)
    }

    const loaded = await store.load(SCOPE)
    expect(loaded?.revision).toBe(first.revision)
    expect(loaded?.draft.patches).toEqual([{ op: 'set', path: ['description'], value: 'Writer 1' }])
  })

  it('surfaces ambiguous CAS outcomes on save and delete without treating them as success or conflict', async () => {
    const base = createMemoryCasKv()
    const ambiguousResult: CasResult = {
      status: 'ambiguous',
      message: 'Connection dropped before CAS reply arrived.',
    }
    const ambiguousKv: CasKv = {
      get: (key) => base.get(key),
      list: (prefix) => base.list(prefix),
      cas: async () => ambiguousResult,
    }
    const store = createScopedDraftCasStore(ambiguousKv)
    const baseSnapshot = { name: 'ORCH_FAST_DRAFT_TEST', description: 'Original' }

    const saved = await store.save(
      {
        scope: SCOPE,
        baselineSnapshot: baseSnapshot,
        baseFingerprint: 'fp-v1',
        patches: [{ op: 'set', path: ['description'], value: 'Uncertain write' }],
      },
      { ifMatch: null },
    )
    expect(saved).toEqual({
      ok: false,
      reason: 'ambiguous',
      message: 'Connection dropped before CAS reply arrived.',
    })

    const deleted = await store.delete(SCOPE, { ifMatch: 'rev-1' })
    expect(deleted).toEqual({
      ok: false,
      reason: 'ambiguous',
      message: 'Connection dropped before CAS reply arrived.',
    })

    const throwingKv: CasKv = {
      get: (key) => base.get(key),
      list: (prefix) => base.list(prefix),
      cas: async () => {
        throw new Error('IndexedDB transaction aborted')
      },
    }
    const throwingStore = createScopedDraftCasStore(throwingKv)
    const thrownSave = await throwingStore.save(
      {
        scope: SCOPE,
        baselineSnapshot: baseSnapshot,
        baseFingerprint: 'fp-v1',
        patches: [{ op: 'set', path: ['description'], value: 'Aborted write' }],
      },
      { ifMatch: null },
    )
    expect(thrownSave).toEqual({
      ok: false,
      reason: 'ambiguous',
      message: 'IndexedDB transaction aborted',
    })
  })

  it('throws TypeError before calling casKv.cas when saving connection secret or non-editable wire paths', async () => {
    const inner = createMemoryCasKv()
    const casSpy = vi.fn(inner.cas.bind(inner))
    const store = createScopedDraftCasStore({
      get: (key) => inner.get(key),
      list: (prefix) => inner.list(prefix),
      cas: casSpy,
    })
    const connectionScope: DraftScope = {
      serverOrigin: 'https://ais.example.test',
      environment: 'JDV920',
      user: 'JDE',
      componentId: 'connection',
      omwObjectName: 'CONN_VAULT',
    }
    const connectionBaseline: Record<string, unknown> = {
      name: 'CONN_VAULT',
      connectionType: 'REST',
      endpoint: 'https://vault.example.com/api',
      password: '****',
      oauth: {
        clientId: 'app-1',
        clientSecret: '••••',
      },
      provider: {
        properties: [
          { key: 'region', value: 'us-east-1' },
          { key: 'webhookSecret', value: '****' },
        ],
      },
    }

    await expect(
      store.save(
        {
          scope: connectionScope,
          baselineSnapshot: connectionBaseline,
          baseFingerprint: 'fp-conn-1',
          patches: [{ op: 'set', path: ['password'], value: 'plaintext-leak' }],
        },
        { ifMatch: null },
      ),
    ).rejects.toThrow(TypeError)

    await expect(
      store.save(
        {
          scope: connectionScope,
          baselineSnapshot: connectionBaseline,
          baseFingerprint: 'fp-conn-1',
          patches: [{ op: 'set', path: ['oauth', 'clientSecret'], value: 'secret-leak' }],
        },
        { ifMatch: null },
      ),
    ).rejects.toThrow(TypeError)

    await expect(
      store.save(
        {
          scope: connectionScope,
          baselineSnapshot: connectionBaseline,
          baseFingerprint: 'fp-conn-1',
          patches: [
            { op: 'set', path: ['provider', 'properties', 1, 'value'], value: 'prop-secret-leak' },
          ],
        },
        { ifMatch: null },
      ),
    ).rejects.toThrow(TypeError)

    expect(casSpy).not.toHaveBeenCalled()

    const safeWrite = await store.save(
      {
        scope: connectionScope,
        baselineSnapshot: connectionBaseline,
        baseFingerprint: 'fp-conn-1',
        patches: [{ op: 'set', path: ['endpoint'], value: 'https://vault.example.com/v2' }],
      },
      { ifMatch: null },
    )
    expect(safeWrite.ok).toBe(true)
    expect(casSpy).toHaveBeenCalledTimes(1)
  })

  it('lists only valid drafts under SCOPED_DRAFT_KEY_PREFIX without cross-scope bleed and preserves lifecycle via CAS without advancing baseFingerprint', async () => {
    const kv = createMemoryCasKv()
    const store = createScopedDraftCasStore(kv)

    const scopeA: DraftScope = {
      serverOrigin: 'https://ais-a.example.test',
      environment: 'JDV920',
      user: 'ALICE',
      componentId: 'orchestration',
      omwObjectName: 'ORCH_SHARED',
    }
    const scopeB: DraftScope = {
      serverOrigin: 'https://ais-b.example.test',
      environment: 'JDV920',
      user: 'ALICE',
      componentId: 'orchestration',
      omwObjectName: 'ORCH_SHARED',
    }
    const scopeC: DraftScope = {
      serverOrigin: 'https://ais-a.example.test',
      environment: 'JPY920',
      user: 'BOB',
      componentId: 'rule',
      omwObjectName: 'RULE_CHECK',
    }

    const baseA = { name: 'ORCH_SHARED', description: 'Base A' }
    const baseB = { name: 'ORCH_SHARED', description: 'Base B' }
    const baseC = { name: 'RULE_CHECK', description: 'Base C' }

    const savedA = await store.save(
      {
        scope: scopeA,
        baselineSnapshot: baseA,
        baseFingerprint: 'fp-a-v1',
        patches: [{ op: 'set', path: ['description'], value: 'Edit A' }],
        lifecycle: 'shared',
        savedAt: '2026-12-22T09:00:00Z',
      },
      { ifMatch: null },
    )
    const savedB = await store.save(
      {
        scope: scopeB,
        baselineSnapshot: baseB,
        baseFingerprint: 'fp-b-v1',
        patches: [{ op: 'set', path: ['description'], value: 'Edit B' }],
      },
      { ifMatch: null },
    )
    const savedC = await store.save(
      {
        scope: scopeC,
        baselineSnapshot: baseC,
        baseFingerprint: 'fp-c-v1',
        patches: [{ op: 'set', path: ['description'], value: 'Edit C' }],
      },
      { ifMatch: null },
    )
    expect(savedA.ok).toBe(true)
    expect(savedB.ok).toBe(true)
    expect(savedC.ok).toBe(true)
    const entryA = savedA as Extract<typeof savedA, { ok: true }>
    const entryB = savedB as Extract<typeof savedB, { ok: true }>
    const entryC = savedC as Extract<typeof savedC, { ok: true }>

    // Seed noise: unrelated prefix, corrupt draft JSON, and a draft stored under a mismatched scope key
    kv.seedRaw('other.store.key::item', JSON.stringify({ unrelated: true }))
    kv.seedRaw(`${SCOPED_DRAFT_KEY_PREFIX}corrupt-entry`, '{not-json')
    kv.seedRaw(
      buildScopedDraftStorageKey({ ...scopeA, user: 'CHARLIE' }),
      JSON.stringify(entryA.draft),
    )

    const listed = await store.list()
    expect(listed).toHaveLength(3)
    expect(listed.map((entry) => entry.draft.scope)).toEqual(
      expect.arrayContaining([scopeA, scopeB, scopeC]),
    )
    expect(await store.load({ ...scopeA, user: 'CHARLIE' })).toBeUndefined()

    const preserved = await store.preserveAcrossLifecycle(scopeA, {
      lifecycle: 'reserved',
      serverSourceFingerprint: 'fp-server-moved',
      syncedAt: '2026-12-22T10:00:00Z',
    })
    expect(preserved).toMatchObject({
      ok: true,
      hasBaselineConflict: true,
      draft: {
        baseFingerprint: 'fp-a-v1',
        lifecycle: 'reserved',
        lastLifecycleSyncAt: '2026-12-22T10:00:00Z',
        patches: entryA.draft.patches,
      },
    })
    const okPreserved = preserved as Extract<NonNullable<typeof preserved>, { ok: true }>
    expect(okPreserved.revision).not.toBe(entryA.revision)

    // Stale CAS condition on preserveAcrossLifecycle returns conflict without overwriting
    const staleLifecycle = await store.preserveAcrossLifecycle(
      scopeA,
      { lifecycle: 'personal', syncedAt: '2026-12-22T10:05:00Z' },
      { ifMatch: entryA.revision },
    )
    expect(staleLifecycle).toMatchObject({ ok: false, reason: 'conflict' })

    // Scope A kept its CAS-committed lifecycle; scopes B and C remained untouched
    expect((await store.load(scopeA))?.draft.lifecycle).toBe('reserved')
    expect((await store.load(scopeA))?.draft.baseFingerprint).toBe('fp-a-v1')
    expect(await store.load(scopeB)).toEqual({ draft: entryB.draft, revision: entryB.revision })
    expect(await store.load(scopeC)).toEqual({ draft: entryC.draft, revision: entryC.revision })
    expect(
      await store.preserveAcrossLifecycle(
        { ...scopeA, omwObjectName: 'ORCH_ABSENT' },
        { lifecycle: 'reserved' },
      ),
    ).toBeUndefined()
  })

  it('handles corrupt CasKv entries, empty ambiguous fallbacks, missing write revisions, and explicit ifMatch: null on preserveAcrossLifecycle', async () => {
    const kv = createMemoryCasKv()
    const baseSnapshot = { name: 'ORCH_FAST_DRAFT_TEST', description: 'Original' }
    const store = createScopedDraftCasStore(kv)
    const saved = await store.save(
      {
        scope: SCOPE,
        baselineSnapshot: baseSnapshot,
        baseFingerprint: 'fp-1',
        patches: [{ op: 'set', path: ['description'], value: 'V1' }],
      },
      { ifMatch: null },
    )
    expect(saved.ok).toBe(true)

    // Explicit ifMatch: null on preserveAcrossLifecycle is respected (not coalesced to current revision)
    const nullMatch = await store.preserveAcrossLifecycle(
      SCOPE,
      { lifecycle: 'shared', serverSourceFingerprint: 'fp-1' },
      { ifMatch: null },
    )
    expect(nullMatch).toMatchObject({ ok: false, reason: 'conflict', hasBaselineConflict: false })

    // Invalid WirePatch throws TypeError before touching CasKv
    const casSpy = vi.fn(kv.cas.bind(kv))
    const spyStore = createScopedDraftCasStore({
      get: (key) => kv.get(key),
      list: (prefix) => kv.list(prefix),
      cas: casSpy,
    })
    await expect(
      spyStore.save(
        {
          scope: SCOPE,
          baselineSnapshot: baseSnapshot,
          baseFingerprint: 'fp-1',
          patches: [{ op: 'set', path: ['__proto__', 'polluted'], value: true }],
        },
        { ifMatch: null },
      ),
    ).rejects.toThrow(TypeError)
    expect(casSpy).not.toHaveBeenCalled()

    // Corrupt entries (corruptReason) and unprefixed entries are rejected by load() and list()
    const key = buildScopedDraftStorageKey(SCOPE)
    const raw = kv.snapshotRaw(key)!
    const faultyReadStore = createScopedDraftCasStore({
      get: async () => ({ ...raw, corruptReason: 'CRC mismatch' }),
      list: async () => [
        { key, ...raw, corruptReason: 'CRC mismatch' },
        { key: 'foreign::key', ...raw },
      ],
      cas: async () => ({ status: 'committed', revision: null }),
    })
    expect(await faultyReadStore.load(SCOPE)).toBeUndefined()
    expect(await faultyReadStore.list()).toEqual([])
    const nullRevSave = await faultyReadStore.save(
      {
        scope: SCOPE,
        baselineSnapshot: baseSnapshot,
        baseFingerprint: 'fp-1',
        patches: [{ op: 'set', path: ['description'], value: 'No rev' }],
      },
      { ifMatch: null },
    )
    expect(nullRevSave).toMatchObject({ ok: false, reason: 'ambiguous' })

    // Empty ambiguous message and thrown non-Error fallback to plain-language message
    const emptyAmbiguousStore = createScopedDraftCasStore({
      get: async () => null,
      list: async () => [],
      cas: async () => ({ status: 'ambiguous', message: '   ' }),
    })
    const emptyMsgDelete = await emptyAmbiguousStore.delete(SCOPE, { ifMatch: 'r1' })
    expect(emptyMsgDelete.ok).toBe(false)
    if (!emptyMsgDelete.ok) {
      expect(emptyMsgDelete.reason).toBe('ambiguous')
      expect(emptyMsgDelete.message.trim().length).toBeGreaterThan(0)
    }

    const nonErrorThrowStore = createScopedDraftCasStore({
      get: async () => null,
      list: async () => [],
      cas: async () => {
        throw 'raw-string-error'
      },
    })
    const thrownDelete = await nonErrorThrowStore.delete(SCOPE, { ifMatch: 'r1' })
    expect(thrownDelete.ok).toBe(false)
    if (!thrownDelete.ok) {
      expect(thrownDelete.reason).toBe('ambiguous')
      expect(thrownDelete.message.trim().length).toBeGreaterThan(0)
    }
  })
})
