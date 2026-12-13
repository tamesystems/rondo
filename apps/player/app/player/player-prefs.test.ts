import { describe, expect, it } from 'vite-plus/test'

import type { CatalogStackEntry, StackSpec } from '@tamesystems/rondo-stacks'

import {
  applyPersonalizeOverlay,
  buildShareableStackUrl,
  loadPersonalizeOverlay,
  loadPinnedIds,
  loadRecentIds,
  recordRecentId,
  savePersonalizeOverlay,
  sortEntriesByPrefs,
  togglePinnedId,
} from './player-prefs.ts'

function memoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => [...store.keys()][i] ?? null,
    removeItem: (k: string) => {
      store.delete(k)
    },
    setItem: (k: string, v: string) => {
      store.set(k, v)
    },
  }
}

const SAMPLE_ENTRIES: readonly CatalogStackEntry[] = [
  {
    id: 'c',
    title: 'Charlie',
    subtitle: '',
    category: 'Sales',
    mediaObjectKey: 'C',
    mutating: false,
  },
  {
    id: 'a',
    title: 'Alpha',
    subtitle: '',
    category: 'Sales',
    mediaObjectKey: 'A',
    mutating: false,
  },
  {
    id: 'b',
    title: 'Bravo',
    subtitle: '',
    category: 'Finance',
    mediaObjectKey: 'B',
    mutating: true,
  },
]

describe('E1 Stack Player preferences & deep links', () => {
  it('toggles pins, records recents, and sorts pinned > recent > alphabetical', () => {
    const storage = memoryStorage()
    expect(loadPinnedIds('USER1', storage)).toEqual([])
    togglePinnedId('USER1', 'c', storage)
    recordRecentId('USER1', 'b', storage)
    expect(loadPinnedIds('USER1', storage)).toEqual(['c'])
    expect(loadRecentIds('USER1', storage)).toEqual(['b'])

    const sorted = sortEntriesByPrefs(SAMPLE_ENTRIES, ['c'], ['b'])
    expect(sorted.map((e) => e.id)).toEqual(['c', 'b', 'a'])

    togglePinnedId('USER1', 'c', storage)
    expect(loadPinnedIds('USER1', storage)).toEqual([])
  })

  it('builds a clean shareable stack deep-link URL', () => {
    const url = buildShareableStackUrl(
      'https://jde.example/e1pages/player/home.html?old=1',
      'held-orders',
      {
        branchPlant: '00030',
      },
    )
    expect(url).toBe(
      'https://jde.example/e1pages/player/home.html?stack=held-orders&branchPlant=00030',
    )
  })

  it('persists and applies non-destructive Level-2 Personalize overlays', () => {
    const storage = memoryStorage()
    expect(loadPersonalizeOverlay('USER1', 'lot-exp', storage)).toEqual({ hiddenColumns: [] })
    savePersonalizeOverlay(
      'USER1',
      'lot-exp',
      { customTitle: 'My Plant 30 Lots', hiddenColumns: ['memo'] },
      storage,
    )
    const loaded = loadPersonalizeOverlay('USER1', 'lot-exp', storage)
    expect(loaded).toEqual({ customTitle: 'My Plant 30 Lots', hiddenColumns: ['memo'] })

    const baseSpec: StackSpec = {
      version: 1,
      meta: { id: 'lot-exp', title: 'Lot Expirations' },
      initialCard: 'main',
      orchestrations: {},
      initialState: {},
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'table',
              id: 'tbl',
              title: 'Lots',
              rowsPath: 'rows',
              columns: [
                { key: 'lot', label: 'Lot' },
                { key: 'memo', label: 'Memo' },
              ],
            },
          ],
        },
      ],
    }

    const personalized = applyPersonalizeOverlay(baseSpec, loaded)
    expect(personalized.meta.title).toBe('My Plant 30 Lots')
    const tableBlock = personalized.cards[0]?.blocks[0]
    expect(tableBlock?.kind === 'table' ? tableBlock.columns.map((c) => c.key) : []).toEqual([
      'lot',
    ])
    // Never removes the last remaining column
    const allHidden = applyPersonalizeOverlay(baseSpec, { hiddenColumns: ['lot', 'memo'] })
    const keptTable = allHidden.cards[0]?.blocks[0]
    expect(keptTable?.kind === 'table' ? keptTable.columns.map((c) => c.key) : []).toEqual([
      'lot',
      'memo',
    ])
  })
})
