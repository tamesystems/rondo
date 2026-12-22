import { describe, expect, it } from 'vite-plus/test'

import {
  hydrateScopedPatchDraft,
  saveScopedDraft,
  type DraftScope,
  type KeyValueStore,
} from './draft-workspace.ts'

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
