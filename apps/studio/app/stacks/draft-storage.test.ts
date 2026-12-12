import { describe, expect, it } from 'vite-plus/test'

import { HELD_ORDERS_STACK, SAMPLE_STACKS } from '@tamesystems/rondo-stacks'

import {
  clearDraftCatalog,
  DRAFT_STORAGE_KEY,
  duplicateStackSpec,
  loadDraftCatalog,
  parseImportedStackJson,
  saveDraftCatalog,
} from './draft-storage.ts'

function createMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key)
    },
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
  }
}

describe('draft-storage', () => {
  it('saves, loads, and clears draft catalogs safely', () => {
    const storage = createMemoryStorage()
    const edited = {
      ...HELD_ORDERS_STACK,
      meta: { ...HELD_ORDERS_STACK.meta, title: 'Saved Buyer Desk' },
    }
    expect(saveDraftCatalog([edited], edited.meta.id, storage)).toBe(true)

    const loaded = loadDraftCatalog(storage)
    expect(loaded.catalog).toHaveLength(1)
    expect(loaded.catalog[0]?.meta.title).toBe('Saved Buyer Desk')
    expect(loaded.selectedId).toBe(edited.meta.id)

    const reset = clearDraftCatalog(storage)
    expect(reset.catalog.length).toBe(SAMPLE_STACKS.length)
    expect(storage.getItem(DRAFT_STORAGE_KEY)).toBeNull()
  })

  it('falls back to built-in samples on corrupt or inaccessible storage', () => {
    const corrupt = createMemoryStorage()
    corrupt.setItem(DRAFT_STORAGE_KEY, '{not valid json')
    expect(loadDraftCatalog(corrupt).catalog.length).toBe(SAMPLE_STACKS.length)

    const brokenStorage: Storage = {
      length: 0,
      clear: () => {},
      key: () => null,
      removeItem: () => {},
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    }
    expect(loadDraftCatalog(brokenStorage).catalog.length).toBe(SAMPLE_STACKS.length)
    expect(saveDraftCatalog(SAMPLE_STACKS, SAMPLE_STACKS[0]!.meta.id, brokenStorage)).toBe(false)
  })

  it('duplicates a Stack with a deterministic unique ID and parses imported JSON with safety lint', () => {
    const copy = duplicateStackSpec(HELD_ORDERS_STACK, [HELD_ORDERS_STACK.meta.id])
    expect(copy.meta.id).not.toBe(HELD_ORDERS_STACK.meta.id)
    expect(copy.meta.title).toBe('Sales Order Hold Release (Copy)')

    const ok = parseImportedStackJson(JSON.stringify(copy))
    expect(ok.ok).toBe(true)

    const badJson = parseImportedStackJson('{')
    expect(badJson.ok).toBe(false)

    const unsafe = {
      ...copy,
      cards: [
        {
          id: 'bad',
          title: 'Bad',
          onEnter: [{ type: 'callOrchestration', binding: 'releaseHold', inputs: {} }],
          blocks: [],
        },
      ],
      initialCard: 'bad',
    }
    const rejected = parseImportedStackJson(JSON.stringify(unsafe))
    expect(rejected.ok).toBe(false)
  })
})
