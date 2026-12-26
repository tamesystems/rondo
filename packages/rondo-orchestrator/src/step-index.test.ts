import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  applyWirePatch,
  applyWirePatches,
  type WirePatch,
  type WirePathSegment,
} from './graph-ir.ts'
import {
  allocateStepAllocationStamp,
  createStepBaseline,
  foldStepIdentity,
  promoteStepIdentity,
  type StepHistoryEntry,
  type StepIdentityBaseline,
  type StepKey,
  type StepKeyedRow,
  type StepKeyedRoot,
} from './step-index.ts'

const NS = 'ns'

function keysOf(rows: readonly StepKeyedRow[]): readonly StepKey[] {
  return rows.map((row) => row.key)
}

function baseline(
  snapshot: Readonly<Record<string, unknown>>,
  namespace = NS,
): StepIdentityBaseline {
  return createStepBaseline({ namespace, snapshot })
}

function fold(
  base: StepIdentityBaseline,
  edits: readonly { readonly stamp: number; readonly patches: readonly WirePatch[] }[],
): ReturnType<typeof foldStepIdentity> {
  const entries: StepHistoryEntry[] = []
  for (const edit of edits) {
    const stamp = edit.stamp as StepHistoryEntry['allocationStamp']
    for (const patch of edit.patches) {
      entries.push({ patch, allocationStamp: stamp })
    }
  }
  return foldStepIdentity(base, entries)
}

function readAtPath(root: unknown, path: readonly WirePathSegment[]): unknown {
  let current = root
  for (const segment of path) {
    if (typeof segment === 'number') {
      if (!Array.isArray(current)) {
        return undefined
      }
      current = current[segment]
    } else if (typeof segment === 'string') {
      if (typeof current !== 'object' || current === null || Array.isArray(current)) {
        return undefined
      }
      current = (current as Record<string, unknown>)[segment]
    } else {
      return undefined
    }
  }
  return current
}

function rowTag(row: unknown): string | undefined {
  if (typeof row === 'string') {
    return row
  }
  if (typeof row === 'object' && row !== null && !Array.isArray(row)) {
    const tag = (row as Record<string, unknown>)['tag']
    return typeof tag === 'string' ? tag : undefined
  }
  return undefined
}

function singleRow(tag: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: `step_${tag}`, name: tag, type: 'Notification', tag, ...extra }
}

function rootField(snapshot: Readonly<Record<string, unknown>>): 'orchestrationSteps' | 'steps' {
  return Array.isArray(snapshot['steps']) && !Array.isArray(snapshot['orchestrationSteps'])
    ? 'steps'
    : 'orchestrationSteps'
}

const STEP_FIELDS = ['orchestrationSteps', 'steps'] as const
const BRANCH_FIELDS = ['trueActions', 'falseActions'] as const

interface ListRef {
  readonly path: readonly WirePathSegment[]
  readonly rows: readonly unknown[]
}

function collectLists(snapshot: Readonly<Record<string, unknown>>): ListRef[] {
  const out: ListRef[] = []
  const visitList = (path: readonly WirePathSegment[], rows: readonly unknown[]): void => {
    out.push({ path, rows })
    rows.forEach((row, index) => {
      if (typeof row !== 'object' || row === null || Array.isArray(row)) {
        return
      }
      const record = row as Record<string, unknown>
      for (const field of BRANCH_FIELDS) {
        const children = record[field]
        if (Array.isArray(children)) {
          visitList([...path, index, field], children)
        }
      }
    })
  }
  for (const field of STEP_FIELDS) {
    const raw = snapshot[field]
    if (Array.isArray(raw)) {
      visitList([field], raw)
    }
  }
  return out
}

function countRows(snapshot: Readonly<Record<string, unknown>>): number {
  let count = 0
  const visit = (rows: readonly unknown[]): void => {
    count += rows.length
    for (const row of rows) {
      if (typeof row !== 'object' || row === null || Array.isArray(row)) {
        continue
      }
      const record = row as Record<string, unknown>
      for (const field of BRANCH_FIELDS) {
        const children = record[field]
        if (Array.isArray(children)) {
          visit(children)
        }
      }
    }
  }
  for (const field of STEP_FIELDS) {
    const raw = snapshot[field]
    if (Array.isArray(raw)) {
      visit(raw)
    }
  }
  return count
}

describe('step-index kernel: allocation stamps', () => {
  it('allocates strictly increasing safe integer stamps and refuses overflow or invalid high-water', () => {
    expect(allocateStepAllocationStamp(0)).toBe(1)
    expect(allocateStepAllocationStamp(1)).toBe(2)
    expect(allocateStepAllocationStamp(41)).toBe(42)
    expect(allocateStepAllocationStamp(Number.MAX_SAFE_INTEGER - 1)).toBe(Number.MAX_SAFE_INTEGER)
    for (const invalid of [
      -1,
      -0.5,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER,
      Number.MAX_SAFE_INTEGER + 1,
      '1' as unknown as number,
    ]) {
      expect(() => allocateStepAllocationStamp(invalid)).toThrow(RangeError)
    }
    expect(() => allocateStepAllocationStamp(Number.MAX_SAFE_INTEGER)).toThrow(/overflow/i)
  })
})

describe('step-index kernel: baseline identity', () => {
  it('keys every raw occurrence in dense preorder including opaque placeholders and duplicate native IDs', () => {
    const snapshot = {
      orchestrationSteps: [
        {
          id: 'a',
          tag: 'A',
          trueActions: [null, { id: 'b', tag: 'B', falseActions: [{ id: 'c', tag: 'C' }] }],
          falseActions: [{ id: 'd', tag: 'D' }],
        },
        'opaque',
        { id: 'dup', tag: 'DUP1' },
        { id: 'dup', tag: 'DUP2' },
      ],
      unrelated: { keep: true },
    }
    const base = baseline(snapshot)
    const projection = fold(base, [])
    const index = projection.index
    expect(index.keys).toEqual([
      'k2:ns:b:0',
      'k2:ns:b:1',
      'k2:ns:b:2',
      'k2:ns:b:3',
      'k2:ns:b:4',
      'k2:ns:b:5',
      'k2:ns:b:6',
      'k2:ns:b:7',
    ])
    expect(index.entries).toHaveLength(8)
    expect(index.byKey.size).toBe(8)
    expect(index.keys).toEqual(index.entries.map((entry) => entry.key))
    for (const entry of index.entries) {
      expect(index.byKey.get(entry.key)).toBe(entry)
    }
    expect(index.entries[0]).toMatchObject({
      key: 'k2:ns:b:0',
      path: ['orchestrationSteps', 0],
      parent: null,
      arm: null,
      rawIndex: 0,
    })
    expect(index.entries[1]).toMatchObject({
      key: 'k2:ns:b:1',
      path: ['orchestrationSteps', 0, 'trueActions', 0],
      parent: 'k2:ns:b:0',
      arm: 'true',
      rawIndex: 0,
    })
    expect(index.entries[2]).toMatchObject({
      path: ['orchestrationSteps', 0, 'trueActions', 1],
      parent: 'k2:ns:b:0',
      arm: 'true',
      rawIndex: 1,
    })
    expect(index.entries[3]).toMatchObject({
      path: ['orchestrationSteps', 0, 'trueActions', 1, 'falseActions', 0],
      parent: 'k2:ns:b:2',
      arm: 'false',
      rawIndex: 0,
    })
    expect(index.entries[4]).toMatchObject({
      path: ['orchestrationSteps', 0, 'falseActions', 0],
      parent: 'k2:ns:b:0',
      arm: 'false',
      rawIndex: 0,
    })
    expect(index.entries[5]).toMatchObject({
      path: ['orchestrationSteps', 1],
      rawIndex: 1,
    })
    expect(index.entries[6]).toMatchObject({
      path: ['orchestrationSteps', 2],
      rawIndex: 2,
    })
    expect(index.entries[7]).toMatchObject({
      path: ['orchestrationSteps', 3],
      rawIndex: 3,
    })
    expect(rowTag(readAtPath(snapshot, index.entries[6]?.path ?? []))).toBe('DUP1')
    expect(rowTag(readAtPath(snapshot, index.entries[7]?.path ?? []))).toBe('DUP2')
  })

  it('supports alternate root aliases, both aliases together, and namespace isolation', () => {
    const alt = baseline({ orchestrationSteps: false, steps: [null, { id: 's', tag: 'S' }] }, 'a:1')
    const altIndex = fold(alt, []).index
    expect(altIndex.keys).toEqual(['k3:a:1:b:0', 'k3:a:1:b:1'])
    expect(altIndex.entries[0]?.path).toEqual(['steps', 0])
    expect(altIndex.entries[1]?.path).toEqual(['steps', 1])

    const both = baseline({
      orchestrationSteps: [{ id: 'o', tag: 'O' }],
      steps: [{ id: 's', tag: 'S' }],
    })
    const bothIndex = fold(both, []).index
    expect(bothIndex.keys).toEqual(['k2:ns:b:0', 'k2:ns:b:1'])
    expect(bothIndex.entries[0]?.path).toEqual(['orchestrationSteps', 0])
    expect(bothIndex.entries[1]?.path).toEqual(['steps', 0])

    const other = baseline({ orchestrationSteps: [{ id: 'a', tag: 'A' }] }, 'other')
    const first = baseline({ orchestrationSteps: [{ id: 'a', tag: 'A' }] }, 'ns')
    expect(fold(first, []).index.keys[0]).not.toBe(fold(other, []).index.keys[0])
    expect(fold(first, []).index.keys[0]).toBe('k2:ns:b:0')
    expect(fold(baseline({ orchestrationSteps: [{ id: 'a' }] }, ''), []).index.keys[0]).toBe(
      'k0::b:0',
    )
  })
})

describe('step-index kernel: fold semantics', () => {
  const snapshot = () => ({
    orchestrationSteps: [
      singleRow('A'),
      singleRow('B'),
      singleRow('R', {
        type: 'Rule',
        trueActions: [singleRow('T')],
        falseActions: [singleRow('F')],
      }),
    ],
  })

  it('preserves keys and paths across leaf edits, moves and transfers', () => {
    const base = baseline(snapshot())
    const before = fold(base, [])
    const [kA, kB, kR, kT, kF] = before.index.keys
    expect([kA, kB, kR, kT, kF]).toEqual([
      'k2:ns:b:0',
      'k2:ns:b:1',
      'k2:ns:b:2',
      'k2:ns:b:3',
      'k2:ns:b:4',
    ])

    const leaf = fold(base, [
      { stamp: 1, patches: [{ op: 'set', path: ['orchestrationSteps', 1, 'name'], value: 'B2' }] },
    ])
    expect(leaf.index.keys).toEqual(before.index.keys)
    expect(leaf.index.entries.map((e) => e.path)).toEqual(before.index.entries.map((e) => e.path))

    const moved = fold(base, [
      {
        stamp: 1,
        patches: [{ op: 'move', path: ['orchestrationSteps'], fromIndex: 0, toIndex: 2 }],
      },
    ])
    expect(new Set(moved.index.keys)).toEqual(new Set(before.index.keys))
    expect(moved.index.byKey.get(kA!)?.path).toEqual(['orchestrationSteps', 2])
    expect(moved.index.byKey.get(kB!)?.path).toEqual(['orchestrationSteps', 0])
    expect(moved.index.byKey.get(kR!)?.path).toEqual(['orchestrationSteps', 1])
    expect(moved.index.byKey.get(kT!)?.path).toEqual(['orchestrationSteps', 1, 'trueActions', 0])

    const transferred = fold(base, [
      {
        stamp: 1,
        patches: [
          {
            op: 'transfer',
            fromPath: ['orchestrationSteps'],
            fromIndex: 0,
            path: ['orchestrationSteps', 1, 'falseActions'],
            index: 0,
          },
        ],
      },
    ])
    expect(new Set(transferred.index.keys)).toEqual(new Set(before.index.keys))
    expect(transferred.index.byKey.get(kA!)).toMatchObject({
      path: ['orchestrationSteps', 1, 'falseActions', 0],
      parent: kR,
      arm: 'false',
      rawIndex: 0,
    })
    expect(transferred.index.byKey.get(kF!)).toMatchObject({
      path: ['orchestrationSteps', 1, 'falseActions', 1],
      parent: kR,
      arm: 'false',
      rawIndex: 1,
    })
    expect(transferred.index.byKey.get(kB!)).toMatchObject({
      path: ['orchestrationSteps', 0],
      parent: null,
      arm: null,
      rawIndex: 0,
    })
  })

  it('mints monotone keys per edit plus local preorder and keeps keys through undo/redo-replayed folds', () => {
    const base = baseline({ orchestrationSteps: [singleRow('A')] })
    const leafAndInsert = fold(base, [
      {
        stamp: 5,
        patches: [
          { op: 'set', path: ['orchestrationSteps', 0, 'name'], value: 'A2' },
          {
            op: 'insert',
            path: ['orchestrationSteps'],
            index: 1,
            value: singleRow('B', {
              trueActions: [null],
              falseActions: [singleRow('C')],
            }),
          },
          {
            op: 'insert',
            path: ['orchestrationSteps'],
            index: 1,
            value: singleRow('D'),
          },
        ],
      },
    ])
    expect(leafAndInsert.index.keys).toEqual([
      'k2:ns:b:0',
      'k2:ns:e5:3',
      'k2:ns:e5:0',
      'k2:ns:e5:1',
      'k2:ns:e5:2',
    ])
    expect(leafAndInsert.index.byKey.get('k2:ns:e5:0' as StepKey)).toMatchObject({
      path: ['orchestrationSteps', 2],
      rawIndex: 2,
    })
    expect(leafAndInsert.index.byKey.get('k2:ns:e5:1' as StepKey)).toMatchObject({
      path: ['orchestrationSteps', 2, 'trueActions', 0],
      parent: 'k2:ns:e5:0',
      arm: 'true',
    })
    expect(leafAndInsert.index.byKey.get('k2:ns:e5:2' as StepKey)).toMatchObject({
      path: ['orchestrationSteps', 2, 'falseActions', 0],
      parent: 'k2:ns:e5:0',
      arm: 'false',
    })
    expect(leafAndInsert.index.byKey.get('k2:ns:e5:3' as StepKey)).toMatchObject({
      path: ['orchestrationSteps', 1],
    })

    // Replaying the identical edit history after an undo reproduces the same keys.
    const replayed = fold(base, [
      {
        stamp: 5,
        patches: [
          { op: 'set', path: ['orchestrationSteps', 0, 'name'], value: 'A2' },
          {
            op: 'insert',
            path: ['orchestrationSteps'],
            index: 1,
            value: singleRow('B', {
              trueActions: [null],
              falseActions: [singleRow('C')],
            }),
          },
          {
            op: 'insert',
            path: ['orchestrationSteps'],
            index: 1,
            value: singleRow('D'),
          },
        ],
      },
    ])
    expect(replayed.index.keys).toEqual(leafAndInsert.index.keys)

    // A later edit uses a fresh stamp and restarts local preorder at ordinal 0.
    const next = fold(base, [
      {
        stamp: 5,
        patches: [
          { op: 'insert', path: ['orchestrationSteps'], index: 1, value: singleRow('E') },
          { op: 'insert', path: ['orchestrationSteps'], index: 2, value: singleRow('F') },
        ],
      },
      {
        stamp: 6,
        patches: [{ op: 'insert', path: ['orchestrationSteps'], index: 3, value: singleRow('G') }],
      },
    ])
    expect(next.index.keys).toEqual(['k2:ns:b:0', 'k2:ns:e5:0', 'k2:ns:e5:1', 'k2:ns:e6:0'])
  })

  it('deletes only the addressed duplicate-ID row and keeps identical-content siblings distinct', () => {
    const base = baseline({
      orchestrationSteps: [
        { id: 'dup', name: 'Same', type: 'Notification', tag: 'FIRST' },
        { id: 'dup', name: 'Same', type: 'Notification', tag: 'SECOND' },
      ],
    })
    const before = fold(base, [])
    const [firstKey, secondKey] = before.index.keys
    expect(firstKey).not.toBe(secondKey)

    const deleted = fold(base, [
      { stamp: 1, patches: [{ op: 'delete', path: ['orchestrationSteps'], index: 0 }] },
    ])
    expect(deleted.index.keys).toEqual([secondKey])
    expect(deleted.index.byKey.get(firstKey!)).toBeUndefined()
    expect(deleted.index.byKey.get(secondKey!)).toMatchObject({
      path: ['orchestrationSteps', 0],
      rawIndex: 0,
    })
  })

  it('replaces rows, lists and roots by minting only the replaced subtree', () => {
    const base = baseline(snapshot())
    const before = fold(base, [])
    const [kA, kB, kR, kT, kF] = before.index.keys

    const replacedRow = fold(base, [
      {
        stamp: 3,
        patches: [
          {
            op: 'set',
            path: ['orchestrationSteps', 1],
            value: singleRow('B2', { trueActions: [singleRow('B2T')] }),
          },
        ],
      },
    ])
    expect(replacedRow.index.keys).toEqual([kA, 'k2:ns:e3:0', 'k2:ns:e3:1', kR, kT, kF])
    expect(replacedRow.index.byKey.get(kB!)).toBeUndefined()
    expect(replacedRow.index.byKey.get('k2:ns:e3:0' as StepKey)).toMatchObject({
      path: ['orchestrationSteps', 1],
    })
    expect(replacedRow.index.byKey.get('k2:ns:e3:1' as StepKey)).toMatchObject({
      path: ['orchestrationSteps', 1, 'trueActions', 0],
      parent: 'k2:ns:e3:0',
      arm: 'true',
    })

    const replacedList = fold(base, [
      {
        stamp: 4,
        patches: [
          {
            op: 'set',
            path: ['orchestrationSteps'],
            value: [singleRow('L1', { falseActions: [singleRow('L1F')] }), singleRow('L2')],
          },
        ],
      },
    ])
    expect(replacedList.index.keys).toEqual(['k2:ns:e4:0', 'k2:ns:e4:1', 'k2:ns:e4:2'])
    expect(replacedList.index.entries.map((e) => e.path)).toEqual([
      ['orchestrationSteps', 0],
      ['orchestrationSteps', 0, 'falseActions', 0],
      ['orchestrationSteps', 1],
    ])
    expect(replacedList.index.byKey.get(kA!)).toBeUndefined()

    const replacedBranchList = fold(base, [
      {
        stamp: 5,
        patches: [
          {
            op: 'set',
            path: ['orchestrationSteps', 2, 'falseActions'],
            value: [singleRow('F2'), singleRow('F3')],
          },
        ],
      },
    ])
    expect(replacedBranchList.index.keys).toEqual([kA, kB, kR, kT, 'k2:ns:e5:0', 'k2:ns:e5:1'])
    expect(replacedBranchList.index.byKey.get(kF!)).toBeUndefined()

    const replacedRoot = fold(base, [
      {
        stamp: 6,
        patches: [
          {
            op: 'set',
            path: [],
            value: { steps: [singleRow('R1', { trueActions: [singleRow('R1T')] })] },
          },
        ],
      },
    ])
    expect(replacedRoot.index.keys).toEqual(['k2:ns:e6:0', 'k2:ns:e6:1'])
    expect(replacedRoot.index.entries.map((e) => e.path)).toEqual([
      ['steps', 0],
      ['steps', 0, 'trueActions', 0],
    ])

    const nonRecordRoot = fold(base, [
      { stamp: 6, patches: [{ op: 'set', path: [], value: 'opaque-root' }] },
    ])
    expect(nonRecordRoot.index.keys).toEqual([])
  })

  it('clears lists, rows, branches and fields without disturbing surviving keys', () => {
    const base = baseline(snapshot())
    const before = fold(base, [])
    const [kA, kB, kR, kT, kF] = before.index.keys

    const clearedBranch = fold(base, [
      { stamp: 1, patches: [{ op: 'clear', path: ['orchestrationSteps', 2, 'trueActions'] }] },
    ])
    expect(clearedBranch.index.keys).toEqual([kA, kB, kR, kF])

    const clearedRow = fold(base, [
      { stamp: 1, patches: [{ op: 'clear', path: ['orchestrationSteps', 0] }] },
    ])
    expect(clearedRow.index.keys).toEqual([kB, kR, kT, kF])
    expect(clearedRow.index.byKey.get(kB!)).toMatchObject({
      path: ['orchestrationSteps', 0],
      rawIndex: 0,
    })
    expect(clearedRow.index.byKey.get(kR!)).toMatchObject({
      path: ['orchestrationSteps', 1],
      rawIndex: 1,
    })

    const clearedList = fold(base, [
      { stamp: 1, patches: [{ op: 'clear', path: ['orchestrationSteps'] }] },
    ])
    expect(clearedList.index.keys).toEqual([])

    const clearedField = fold(base, [
      { stamp: 1, patches: [{ op: 'clear', path: ['orchestrationSteps', 1, 'name'] }] },
    ])
    expect(clearedField.index.keys).toEqual(before.index.keys)

    const clearedRoot = fold(base, [{ stamp: 1, patches: [{ op: 'clear', path: [] }] }])
    expect(clearedRoot.index.keys).toEqual([])

    const clearedMissingBranch = fold(base, [
      { stamp: 1, patches: [{ op: 'clear', path: ['orchestrationSteps', 0, 'trueActions'] }] },
    ])
    expect(clearedMissingBranch.index.keys).toEqual(before.index.keys)
    expect(clearedMissingBranch.forest).toBe(base.forest)

    const setNonArrayBranch = fold(base, [
      {
        stamp: 2,
        patches: [{ op: 'set', path: ['orchestrationSteps', 2, 'falseActions'], value: 'opaque' }],
      },
    ])
    expect(setNonArrayBranch.index.keys).toEqual([kA, kB, kR, kT])
    expect(setNonArrayBranch.index.byKey.get(kF!)).toBeUndefined()
  })

  it('creates absent root and branch lists on insert, transfer and set, and leaves non-step paths alone', () => {
    const empty = baseline({ other: 1 })
    const insertedRoot = fold(empty, [
      {
        stamp: 1,
        patches: [
          {
            op: 'insert',
            path: ['orchestrationSteps'],
            index: 0,
            value: singleRow('FIRST'),
          },
        ],
      },
    ])
    expect(insertedRoot.index.keys).toEqual(['k2:ns:e1:0'])
    expect(insertedRoot.index.entries[0]?.path).toEqual(['orchestrationSteps', 0])

    const base = baseline({ orchestrationSteps: [singleRow('A'), singleRow('B')] })
    const absentBranchInsert = fold(base, [
      {
        stamp: 1,
        patches: [
          {
            op: 'insert',
            path: ['orchestrationSteps', 0, 'trueActions'],
            index: 0,
            value: singleRow('AT'),
          },
        ],
      },
    ])
    expect(absentBranchInsert.index.keys).toEqual(['k2:ns:b:0', 'k2:ns:e1:0', 'k2:ns:b:1'])
    expect(absentBranchInsert.index.byKey.get('k2:ns:b:0' as StepKey)).toMatchObject({
      path: ['orchestrationSteps', 0],
    })
    expect(absentBranchInsert.index.byKey.get('k2:ns:e1:0' as StepKey)).toMatchObject({
      path: ['orchestrationSteps', 0, 'trueActions', 0],
      parent: 'k2:ns:b:0',
      arm: 'true',
    })

    const absentBranchSet = fold(base, [
      {
        stamp: 2,
        patches: [
          {
            op: 'set',
            path: ['orchestrationSteps', 1, 'falseActions'],
            value: [singleRow('BF')],
          },
        ],
      },
    ])
    expect(absentBranchSet.index.byKey.get('k2:ns:e2:0' as StepKey)).toMatchObject({
      path: ['orchestrationSteps', 1, 'falseActions', 0],
      parent: 'k2:ns:b:1',
      arm: 'false',
    })

    const orderedTrueBranch = fold(
      baseline({
        orchestrationSteps: [
          singleRow('A', {
            falseActions: [singleRow('F')],
          }),
        ],
      }),
      [
        {
          stamp: 1,
          patches: [
            {
              op: 'insert',
              path: ['orchestrationSteps', 0, 'trueActions'],
              index: 0,
              value: singleRow('T'),
            },
          ],
        },
      ],
    )
    expect(orderedTrueBranch.index.keys).toEqual(['k2:ns:b:0', 'k2:ns:e1:0', 'k2:ns:b:1'])
    expect(orderedTrueBranch.index.entries.map((entry) => entry.path)).toEqual([
      ['orchestrationSteps', 0],
      ['orchestrationSteps', 0, 'trueActions', 0],
      ['orchestrationSteps', 0, 'falseActions', 0],
    ])

    const absentBranchTransfer = fold(base, [
      {
        stamp: 3,
        patches: [
          {
            op: 'transfer',
            fromPath: ['orchestrationSteps'],
            fromIndex: 0,
            path: ['orchestrationSteps', 0, 'falseActions'],
            index: 0,
          },
        ],
      },
    ])
    expect(absentBranchTransfer.index.keys).toEqual(['k2:ns:b:1', 'k2:ns:b:0'])
    expect(absentBranchTransfer.index.byKey.get('k2:ns:b:0' as StepKey)).toMatchObject({
      path: ['orchestrationSteps', 0, 'falseActions', 0],
      parent: 'k2:ns:b:1',
      arm: 'false',
    })

    const nonStep = fold(base, [
      {
        stamp: 4,
        patches: [
          { op: 'set', path: ['name'], value: 'Renamed' },
          { op: 'insert', path: ['inputs'], index: 0, value: { name: 'X' } },
          { op: 'delete', path: ['inputs'], index: 0 },
          { op: 'move', path: ['inputs'], fromIndex: 0, toIndex: 0 },
          { op: 'set', path: ['orchestrationSteps', 0, 'transformations'], value: [] },
          { op: 'set', path: [{ jsonKey: 'blob' }, 'steps'], value: [singleRow('ENC')] },
        ],
      },
    ])
    expect(nonStep.index.keys).toEqual(['k2:ns:b:0', 'k2:ns:b:1'])
    expect(nonStep.index.entries.map((e) => e.path)).toEqual([
      ['orchestrationSteps', 0],
      ['orchestrationSteps', 1],
    ])

    // A non-minting edit at stamp 4 must not consume its local preorder.
    const nonMintThenInsert = fold(base, [
      { stamp: 4, patches: [{ op: 'set', path: ['name'], value: 'Renamed' }] },
      {
        stamp: 4,
        patches: [
          {
            op: 'insert',
            path: ['orchestrationSteps'],
            index: 2,
            value: singleRow('C'),
          },
        ],
      },
    ])
    expect(nonMintThenInsert.index.keys.at(-1)).toBe('k2:ns:e4:0')
  })

  it('ignores malformed and out-of-range patches without changing keys or consuming ordinals', () => {
    const base = baseline(snapshot())
    const before = fold(base, [])
    const malformed: WirePatch[] = [
      { op: 'insert', path: ['orchestrationSteps'], index: -1, value: singleRow('X') },
      { op: 'insert', path: ['orchestrationSteps'], index: 99, value: singleRow('X') },
      { op: 'insert', path: ['orchestrationSteps', '0'], index: 0, value: singleRow('X') },
      { op: 'insert', path: ['orchestrationSteps', 0, 'name'], index: 0, value: singleRow('X') },
      { op: 'insert', path: ['orchestrationSteps', 0, 'transformations'], index: 0, value: {} },
      { op: 'delete', path: ['orchestrationSteps'], index: 99 },
      { op: 'delete', path: ['orchestrationSteps', 0, 'name'], index: 0 },
      { op: 'move', path: ['orchestrationSteps'], fromIndex: 0, toIndex: 99 },
      { op: 'move', path: ['orchestrationSteps'], fromIndex: 99, toIndex: 0 },
      { op: 'set', path: ['orchestrationSteps', 0, 'extra'], value: { x: 1 } },
      { op: 'set', path: ['orchestrationSteps', 9], value: singleRow('Y') },
      {
        op: 'transfer',
        fromPath: ['orchestrationSteps'],
        fromIndex: 9,
        path: ['orchestrationSteps', 0, 'falseActions'],
        index: 0,
      },
      {
        op: 'transfer',
        fromPath: ['orchestrationSteps'],
        fromIndex: 0,
        path: ['orchestrationSteps', 9, 'falseActions'],
        index: 0,
      },
      {
        op: 'transfer',
        fromPath: ['orchestrationSteps'],
        fromIndex: 0,
        path: ['orchestrationSteps', 0, 'falseActions'],
        index: 1,
      },
      {
        op: 'transfer',
        fromPath: ['orchestrationSteps'],
        fromIndex: 0,
        path: [{ jsonKey: 'x' }],
        index: 0,
      },
      { op: 'move', path: ['orchestrationSteps'], fromIndex: -1, toIndex: 0 },
      { op: 'set', path: ['orchestrationSteps', 0, 'trueActions'], value: undefined },
      { op: 'set', path: ['orchestrationSteps', '0'], value: singleRow('X') },
      { op: 'set', path: ['orchestrationSteps', -1], value: singleRow('X') },
      { op: 'set', path: ['orchestrationSteps', 1.5], value: singleRow('X') },
      { op: 'set', path: ['orchestrationSteps', Number.NaN], value: singleRow('X') },
      { op: 'set', path: ['orchestrationSteps', 9, 'trueActions', 0], value: singleRow('X') },
      { op: 'set', path: ['orchestrationSteps', 9, 'trueActions'], value: [] },
      { op: 'delete', path: ['orchestrationSteps'], index: 3 },
      {
        op: 'delete',
        path: ['orchestrationSteps'],
        index: '0' as unknown as number,
      },
      { op: 'delete', path: ['orchestrationSteps', 9, 'trueActions'], index: 0 },
      { op: 'delete', path: ['orchestrationSteps'], index: 1.5 },
      { op: 'move', path: ['orchestrationSteps'], fromIndex: 0, toIndex: 3 },
      { op: 'move', path: ['orchestrationSteps'], fromIndex: 3, toIndex: 0 },
      { op: 'move', path: ['orchestrationSteps', 9, 'trueActions'], fromIndex: 0, toIndex: 0 },
      {
        op: 'insert',
        path: ['orchestrationSteps', 9, 'trueActions'],
        index: 0,
        value: singleRow('X'),
      },
      { op: 'insert', path: ['orchestrationSteps'], index: 1.5, value: singleRow('X') },
      { op: 'clear', path: ['orchestrationSteps', 0, 'trueActions', 5, 'falseActions'] },
      {
        op: 'clear',
        path: ['orchestrationSteps', 0, 'trueActions', 0, 'falseActions', 0, 'trueActions'],
      },
      {
        op: 'transfer',
        fromPath: [{ jsonKey: 'x' }],
        fromIndex: 0,
        path: ['orchestrationSteps'],
        index: 0,
      },
      {
        op: 'transfer',
        fromPath: ['orchestrationSteps', 0],
        fromIndex: 1,
        path: ['orchestrationSteps'],
        index: 0,
      },
      {
        op: 'transfer',
        fromPath: ['orchestrationSteps'],
        fromIndex: 0,
        path: [{ jsonKey: 'x' }],
        index: 0,
      },
      {
        op: 'transfer',
        fromPath: ['orchestrationSteps'],
        fromIndex: 1,
        path: ['orchestrationSteps', 0],
        index: 0,
      },
      {
        op: 'transfer',
        fromPath: ['orchestrationSteps', 9, 'trueActions'],
        fromIndex: 0,
        path: ['orchestrationSteps'],
        index: 0,
      },
      {
        op: 'transfer',
        fromPath: ['orchestrationSteps'],
        fromIndex: 3,
        path: ['orchestrationSteps'],
        index: 0,
      },
      {
        op: 'transfer',
        fromPath: ['orchestrationSteps'],
        fromIndex: 0,
        path: ['orchestrationSteps'],
        index: 4,
      },
    ]
    const ignored = fold(base, [{ stamp: 1, patches: malformed }])
    expect(ignored.index.keys).toEqual(before.index.keys)
    expect(ignored.index.entries.map((e) => e.path)).toEqual(
      before.index.entries.map((e) => e.path),
    )
    expect(ignored.forest).toBe(base.forest)

    const absentRoot = baseline({ steps: [singleRow('S')] })
    const absentRootBefore = fold(absentRoot, [])
    const clearedAbsentRoot = fold(absentRoot, [
      { stamp: 1, patches: [{ op: 'clear', path: ['orchestrationSteps'] }] },
    ])
    expect(clearedAbsentRoot.index.keys).toEqual(absentRootBefore.index.keys)
    expect(clearedAbsentRoot.forest).toBe(absentRoot.forest)

    const nestedBase = baseline({
      steps: [
        singleRow('A', {
          trueActions: [singleRow('A1')],
        }),
      ],
    })
    const absentNestedRoot = baseline({
      steps: [singleRow('S', { trueActions: [singleRow('T')] })],
    })
    const clearedAbsentNestedRoot = fold(absentNestedRoot, [
      {
        stamp: 1,
        patches: [{ op: 'clear', path: ['orchestrationSteps', 0, 'trueActions'] }],
      },
    ])
    expect(clearedAbsentNestedRoot.forest).toBe(absentNestedRoot.forest)

    const clearedNestedMissing = fold(nestedBase, [
      {
        stamp: 1,
        patches: [
          {
            op: 'clear',
            path: ['steps', 0, 'trueActions', 0, 'falseActions', 0, 'trueActions'],
          },
        ],
      },
    ])
    expect(clearedNestedMissing.forest).toBe(nestedBase.forest)
    const clearedNestedRowMissing = fold(nestedBase, [
      {
        stamp: 1,
        patches: [
          {
            op: 'clear',
            path: ['steps', 0, 'trueActions', 5, 'falseActions', 0, 'trueActions'],
          },
        ],
      },
    ])
    expect(clearedNestedRowMissing.forest).toBe(nestedBase.forest)
    const clearedLastRowMissing = fold(nestedBase, [
      { stamp: 1, patches: [{ op: 'clear', path: ['steps', 5, 'trueActions'] }] },
    ])
    expect(clearedLastRowMissing.forest).toBe(nestedBase.forest)

    const nestedBranches = baseline({
      steps: [
        singleRow('A', {
          trueActions: [singleRow('A1', { falseActions: [singleRow('A1F')] })],
          falseActions: [singleRow('A0F')],
        }),
      ],
    })
    const clearedNestedExisting = fold(nestedBranches, [
      {
        stamp: 1,
        patches: [
          {
            op: 'clear',
            path: ['steps', 0, 'trueActions', 0, 'falseActions'],
          },
        ],
      },
    ])
    expect(clearedNestedExisting.index.keys).toEqual(['k2:ns:b:0', 'k2:ns:b:1', 'k2:ns:b:3'])
    expect(clearedNestedExisting.index.entries.map((entry) => entry.path)).toEqual([
      ['steps', 0],
      ['steps', 0, 'trueActions', 0],
      ['steps', 0, 'falseActions', 0],
    ])

    const afterMalformed = fold(base, [
      { stamp: 1, patches: malformed },
      {
        stamp: 1,
        patches: [
          {
            op: 'insert',
            path: ['orchestrationSteps'],
            index: 3,
            value: singleRow('Z'),
          },
        ],
      },
    ])
    expect(afterMalformed.index.keys.at(-1)).toBe('k2:ns:e1:0')
  })

  it('promotes a projection to a baseline while preserving keys and continuing with fresh stamps', () => {
    const base = baseline({ orchestrationSteps: [singleRow('A')] })
    const first = fold(base, [
      {
        stamp: 1,
        patches: [
          {
            op: 'insert',
            path: ['orchestrationSteps'],
            index: 1,
            value: singleRow('B'),
          },
        ],
      },
    ])
    const promoted = promoteStepIdentity(first)
    expect(promoted.namespace).toBe(NS)
    const reindexed = fold(promoted, [])
    expect(reindexed.index.keys).toEqual(first.index.keys)
    expect(reindexed.forest).toEqual(first.forest)

    const suffix = fold(promoted, [
      {
        stamp: 2,
        patches: [
          {
            op: 'insert',
            path: ['orchestrationSteps'],
            index: 2,
            value: singleRow('C'),
          },
        ],
      },
    ])
    expect(suffix.index.keys).toEqual(['k2:ns:b:0', 'k2:ns:e1:0', 'k2:ns:e2:0'])
    expect(suffix.index.byKey.get('k2:ns:e2:0' as StepKey)).toMatchObject({
      path: ['orchestrationSteps', 2],
    })
  })

  it('keeps baseline row keys stable across every row in a nested forest', () => {
    const base = baseline({
      orchestrationSteps: [
        singleRow('A', {
          trueActions: [singleRow('A1', { falseActions: [singleRow('A1F')] })],
          falseActions: [singleRow('A2')],
        }),
        singleRow('B'),
      ],
    })
    const projection = fold(base, [])
    const forest = projection.forest as readonly StepKeyedRoot[]
    expect(keysOf(forest[0]?.rows ?? [])).toEqual(['k2:ns:b:0', 'k2:ns:b:4'])
    expect(projection.index.keys).toEqual([
      'k2:ns:b:0',
      'k2:ns:b:1',
      'k2:ns:b:2',
      'k2:ns:b:3',
      'k2:ns:b:4',
    ])
  })
})

interface KernelEdit {
  readonly stamp: number
  readonly patches: readonly WirePatch[]
}

interface KernelState {
  readonly baseline: StepIdentityBaseline
  readonly baselineSnapshot: Readonly<Record<string, unknown>>
  readonly edits: readonly KernelEdit[]
  readonly cursor: number
  readonly highWater: number
}

interface EditOp {
  readonly kind:
    | 'insert'
    | 'delete'
    | 'move'
    | 'transfer'
    | 'leaf'
    | 'replaceRow'
    | 'replaceList'
    | 'replaceRoot'
  readonly seed: number
}

interface ControlOp {
  readonly kind: 'undo' | 'redo' | 'save' | 'lateSave'
  readonly seed: number
}

const EDIT_KINDS = [
  'insert',
  'delete',
  'move',
  'transfer',
  'leaf',
  'replaceRow',
  'replaceList',
  'replaceRoot',
] as const

const CONTROL_KINDS = ['undo', 'redo', 'save', 'lateSave'] as const

function activeEdits(state: KernelState): readonly KernelEdit[] {
  return state.edits.slice(0, state.cursor)
}

function activeEntries(state: KernelState): readonly StepHistoryEntry[] {
  const entries: StepHistoryEntry[] = []
  for (const edit of activeEdits(state)) {
    const stamp = edit.stamp as StepHistoryEntry['allocationStamp']
    for (const patch of edit.patches) {
      entries.push({ patch, allocationStamp: stamp })
    }
  }
  return entries
}

function stateSnapshot(state: KernelState): Record<string, unknown> {
  const patches = activeEdits(state).flatMap((edit) => edit.patches)
  return applyWirePatches(state.baselineSnapshot, patches)
}

function appendEdit(state: KernelState, patches: readonly WirePatch[]): KernelState {
  const stamp = allocateStepAllocationStamp(state.highWater)
  const edits = [...state.edits.slice(0, state.cursor), { stamp, patches }]
  return {
    baseline: state.baseline,
    baselineSnapshot: state.baselineSnapshot,
    edits,
    cursor: edits.length,
    highWater: stamp,
  }
}

function fallbackInsert(state: KernelState, list: ListRef, nextTag: () => string): KernelState {
  return appendEdit(state, [
    { op: 'insert', path: list.path, index: 0, value: singleRow(nextTag()) },
  ])
}

function applyInsertOp(
  state: KernelState,
  op: EditOp,
  pickList: ListRef,
  nextTag: () => string,
): KernelState {
  const index = op.seed % (pickList.rows.length + 1)
  return appendEdit(state, [
    { op: 'insert', path: pickList.path, index, value: singleRow(nextTag()) },
  ])
}

function applyDeleteOp(
  state: KernelState,
  op: EditOp,
  fallbackList: ListRef,
  pickRowList: ListRef,
  nextTag: () => string,
): KernelState {
  if (pickRowList.rows.length === 0) {
    return fallbackInsert(state, fallbackList, nextTag)
  }
  const index = op.seed % pickRowList.rows.length
  return appendEdit(state, [{ op: 'delete', path: pickRowList.path, index }])
}

function applyMoveOp(
  state: KernelState,
  op: EditOp,
  lists: readonly ListRef[],
  fallbackList: ListRef,
  nextTag: () => string,
): KernelState {
  const list = lists.find((item) => item.rows.length >= 2)
  if (list === undefined) {
    return fallbackInsert(state, fallbackList, nextTag)
  }
  const fromIndex = op.seed % list.rows.length
  const toIndex = (fromIndex + 1 + (op.seed % (list.rows.length - 1))) % list.rows.length
  return appendEdit(state, [{ op: 'move', path: list.path, fromIndex, toIndex }])
}

function applyTransferOp(
  state: KernelState,
  op: EditOp,
  snapshot: Record<string, unknown>,
  fallbackList: ListRef,
  pickRowList: ListRef,
  nextTag: () => string,
): KernelState {
  if (pickRowList.rows.length === 0) {
    return fallbackInsert(state, fallbackList, nextTag)
  }
  const fromIndex = op.seed % pickRowList.rows.length
  const stripped = applyWirePatch(snapshot, {
    op: 'delete',
    path: pickRowList.path,
    index: fromIndex,
  })
  const destinationLists = collectLists(stripped)
  const destination =
    destinationLists[op.seed % Math.max(destinationLists.length, 1)] ?? fallbackList
  const patch: WirePatch = {
    op: 'transfer',
    fromPath: pickRowList.path,
    fromIndex,
    path: destination.path,
    index: (op.seed + 1) % (destination.rows.length + 1),
  }
  try {
    applyWirePatch(snapshot, patch)
  } catch {
    return fallbackInsert(state, fallbackList, nextTag)
  }
  return appendEdit(state, [patch])
}

function applyLeafOp(
  state: KernelState,
  op: EditOp,
  fallbackList: ListRef,
  pickRowList: ListRef,
  nextTag: () => string,
): KernelState {
  if (pickRowList.rows.length === 0) {
    return fallbackInsert(state, fallbackList, nextTag)
  }
  const index = op.seed % pickRowList.rows.length
  return appendEdit(state, [
    { op: 'set', path: [...pickRowList.path, index, 'name'], value: `leaf_${op.seed}` },
  ])
}

function applyReplaceRowOp(
  state: KernelState,
  op: EditOp,
  fallbackList: ListRef,
  pickRowList: ListRef,
  nextTag: () => string,
): KernelState {
  if (pickRowList.rows.length === 0) {
    return fallbackInsert(state, fallbackList, nextTag)
  }
  const index = op.seed % pickRowList.rows.length
  const row = singleRow(nextTag(), { trueActions: [singleRow(nextTag())] })
  return appendEdit(state, [{ op: 'set', path: [...pickRowList.path, index], value: row }])
}

function applyKernelEdit(state: KernelState, op: EditOp, nextTag: () => string): KernelState {
  const snapshot = stateSnapshot(state)
  const lists = collectLists(snapshot)
  const fallbackList = lists[0] ?? {
    path: [rootField(snapshot)],
    rows: [] as readonly unknown[],
  }
  const pickList = lists[op.seed % lists.length] ?? fallbackList
  const rowLists = lists.filter((list) => list.rows.length > 0)
  const pickRowList = rowLists[op.seed % Math.max(rowLists.length, 1)] ?? fallbackList

  if (op.kind === 'insert') {
    return applyInsertOp(state, op, pickList, nextTag)
  }
  if (op.kind === 'delete') {
    return applyDeleteOp(state, op, fallbackList, pickRowList, nextTag)
  }
  if (op.kind === 'move') {
    return applyMoveOp(state, op, lists, fallbackList, nextTag)
  }
  if (op.kind === 'transfer') {
    return applyTransferOp(state, op, snapshot, fallbackList, pickRowList, nextTag)
  }
  if (op.kind === 'leaf') {
    return applyLeafOp(state, op, fallbackList, pickRowList, nextTag)
  }
  if (op.kind === 'replaceRow') {
    return applyReplaceRowOp(state, op, fallbackList, pickRowList, nextTag)
  }
  if (op.kind === 'replaceList') {
    const row = singleRow(nextTag(), { falseActions: [singleRow(nextTag())] })
    return appendEdit(state, [{ op: 'set', path: pickList.path, value: [row] }])
  }
  const field = rootField(snapshot)
  const replacedRoot: Record<string, unknown> = {
    ...snapshot,
    [field]: [singleRow(nextTag()), singleRow(nextTag())],
  }
  return appendEdit(state, [{ op: 'set', path: [], value: replacedRoot }])
}

function applyKernelControl(
  state: KernelState,
  control: ControlOp,
): { readonly state: KernelState; readonly preservedKeys: boolean } {
  if (control.kind === 'undo') {
    return { state: { ...state, cursor: Math.max(0, state.cursor - 1) }, preservedKeys: false }
  }
  if (control.kind === 'redo') {
    return {
      state: { ...state, cursor: Math.min(state.edits.length, state.cursor + 1) },
      preservedKeys: false,
    }
  }
  if (control.kind === 'save') {
    const prefixEntries = activeEntries(state)
    const projection = foldStepIdentity(state.baseline, prefixEntries)
    return {
      state: {
        baseline: promoteStepIdentity(projection),
        baselineSnapshot: stateSnapshot(state),
        edits: state.edits.slice(state.cursor),
        cursor: 0,
        highWater: state.highWater,
      },
      preservedKeys: true,
    }
  }
  const prefixCount = state.cursor > 0 ? state.cursor - 1 : 0
  const prefixEdits = state.edits.slice(0, prefixCount)
  const prefixEntries: StepHistoryEntry[] = []
  for (const edit of prefixEdits) {
    const stamp = edit.stamp as StepHistoryEntry['allocationStamp']
    for (const patch of edit.patches) {
      prefixEntries.push({ patch, allocationStamp: stamp })
    }
  }
  const prefixSnapshot = applyWirePatches(
    state.baselineSnapshot,
    prefixEdits.flatMap((edit) => edit.patches),
  )
  const projection = foldStepIdentity(state.baseline, prefixEntries)
  const suffixEdits = state.edits.slice(prefixCount)
  return {
    state: {
      baseline: promoteStepIdentity(projection),
      baselineSnapshot: prefixSnapshot,
      edits: suffixEdits,
      cursor: Math.max(0, state.cursor - prefixCount),
      highWater: state.highWater,
    },
    preservedKeys: true,
  }
}

function buildTaggedRows(
  seed: number,
  depth: number,
  nextTag: () => string,
): readonly Record<string, unknown>[] {
  const count = 1 + (seed % 2)
  const rows: Record<string, unknown>[] = []
  for (let index = 0; index < count; index += 1) {
    const extra: Record<string, unknown> = {}
    if (depth < 2 && (seed + index) % 2 === 0) {
      extra['trueActions'] = [singleRow(nextTag())]
    }
    if (depth < 2 && (seed + index) % 3 === 0) {
      extra['falseActions'] = [singleRow(nextTag())]
    }
    rows.push(singleRow(nextTag(), extra))
  }
  return rows
}

function runScheduledControls(index: number, runControl: (control: ControlOp) => void): boolean {
  if (index === 8) {
    runControl({ kind: 'undo', seed: index })
    runControl({ kind: 'redo', seed: index })
    return false
  }
  if (index === 9) {
    runControl({ kind: 'undo', seed: index })
    return true
  }
  if (index === 25) {
    runControl({ kind: 'save', seed: index })
  } else if (index === 40) {
    runControl({ kind: 'lateSave', seed: index })
  }
  return false
}

describe('step-index kernel properties: tagged-row trees across edit histories', () => {
  it('keeps keys unique, stable and non-reused across insert/delete/move/transfer/leaf/replace/undo/redo/divergence/save over >=51 edits', async () => {
    const editArb = fc.record<EditOp>({
      kind: fc.constantFrom(...EDIT_KINDS),
      seed: fc.integer({ min: 0, max: 1_000_000 }),
    })
    const controlArb = fc.record<ControlOp>({
      kind: fc.constantFrom(...CONTROL_KINDS),
      seed: fc.integer({ min: 0, max: 1_000_000 }),
    })

    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.array(editArb, { minLength: 55, maxLength: 60 }),
        fc.array(controlArb, { maxLength: 12 }),
        (baselineSeed, namespaceSeed, edits, controls) => {
          let tagSeq = 0
          const nextTag = (): string => {
            tagSeq += 1
            return `t${tagSeq}`
          }
          const field = namespaceSeed % 2 === 0 ? 'orchestrationSteps' : 'steps'
          const initialSnapshot: Record<string, unknown> = {
            name: `ORCH_${baselineSeed}`,
            [field]: buildTaggedRows(baselineSeed, 0, nextTag),
          }
          const initialBaseline = baseline(initialSnapshot, `pbt${namespaceSeed.toString(36)}`)
          let state: KernelState = {
            baseline: initialBaseline,
            baselineSnapshot: initialSnapshot,
            edits: [],
            cursor: 0,
            highWater: 0,
          }

          const everSeen = new Map<string, string>()
          const everTagKey = new Map<string, string>()
          const assertInvariants = (): Map<string, string> => {
            const entries = activeEntries(state)
            const projection = foldStepIdentity(state.baseline, entries)
            const snapshot = stateSnapshot(state)
            const index = projection.index
            const uniqueKeys = new Set<string>(index.keys)
            expect(uniqueKeys.size).toBe(index.keys.length)
            expect(index.entries).toHaveLength(countRows(snapshot))
            expect(new Set(index.entries.map((entry) => entry.key)).size).toBe(index.entries.length)
            expect(new Set(index.entries.map((entry) => JSON.stringify(entry.path))).size).toBe(
              index.entries.length,
            )
            expect(index.byKey.size).toBe(index.entries.length)
            expect(index.keys).toEqual(index.entries.map((entry) => entry.key))

            const byTag = new Map<string, string>()
            for (const entry of index.entries) {
              expect(index.byKey.get(entry.key)).toBe(entry)
              const row = readAtPath(snapshot, entry.path)
              const tag = rowTag(row)
              expect(tag).toBeDefined()
              if (tag === undefined) {
                continue
              }
              const seenTag = everSeen.get(entry.key)
              if (seenTag !== undefined) {
                expect(seenTag).toBe(tag)
              }
              byTag.set(tag, entry.key)
            }
            for (const [tag, key] of byTag) {
              const knownKey = everTagKey.get(tag)
              if (knownKey !== undefined) {
                expect(key).toBe(knownKey)
              } else {
                expect(everSeen.has(key)).toBe(false)
                everTagKey.set(tag, key)
                everSeen.set(key, tag)
              }
            }
            return byTag
          }

          let previousTags = assertInvariants()
          let editCount = 0
          let appliedEdits = 0
          let controlIndex = 0
          let sawDivergentEdit = false
          let sawRedo = false

          const runControl = (control: ControlOp): void => {
            const beforeCursor = state.cursor
            const beforeEditCount = state.edits.length
            const outcome = applyKernelControl(state, control)
            state = outcome.state
            if (control.kind === 'redo' && state.cursor > beforeCursor) {
              sawRedo = true
            }
            const nextTags = assertInvariants()
            if (outcome.preservedKeys) {
              expect(nextTags).toEqual(previousTags)
            }
            if (control.kind === 'undo' && state.cursor < beforeCursor) {
              // Undo may hide keys, but must never remap a still-visible tag.
              for (const [tag, key] of nextTags) {
                const prior = previousTags.get(tag)
                if (prior !== undefined) {
                  expect(key).toBe(prior)
                }
              }
            }
            if (control.kind === 'redo' && state.cursor > beforeCursor) {
              expect(beforeEditCount).toBeGreaterThanOrEqual(state.cursor)
            }
            previousTags = nextTags
          }

          for (let index = 0; index < edits.length; index += 1) {
            const op = edits[index]
            if (op !== undefined) {
              if (state.cursor < state.edits.length) {
                sawDivergentEdit = true
              }
              state = applyKernelEdit(state, op, nextTag)
              appliedEdits += 1
              editCount += 1
              previousTags = assertInvariants()
            }
            const skipRandomControl = runScheduledControls(index, runControl)
            if (skipRandomControl) {
              continue
            }
            const control = controls[controlIndex]
            if (control !== undefined) {
              runControl(control)
              controlIndex += 1
            }
          }
          for (; controlIndex < controls.length; controlIndex += 1) {
            const control = controls[controlIndex]
            if (control !== undefined) {
              runControl(control)
            }
          }
          expect(appliedEdits).toBeGreaterThanOrEqual(51)
          expect(editCount).toBeGreaterThanOrEqual(51)
          expect(sawDivergentEdit).toBe(true)
          expect(sawRedo).toBe(true)
          expect(previousTags.size).toBeGreaterThan(0)
          expect(everSeen.size).toBeGreaterThanOrEqual(previousTags.size)
          expect(everTagKey.size).toBeGreaterThanOrEqual(previousTags.size)
          expect(state.highWater).toBeGreaterThan(0)
        },
      ),
      { numRuns: 25, seed: 20261215 },
    )
  })
})
