import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import { decideCollectionAction, type ResolvedCollectionInput } from './collections-decision.ts'
import {
  applyCollectionAction,
  resolveCollectionInput,
  type CollectionAction,
} from './collections.ts'
import { buildRowIdentityKey } from './identity-key.ts'

type Outcome = { readonly returned: unknown } | { readonly threw: string; readonly message: string }

// Records a throw as data so a wrong exception fails an assertion instead of crashing the test.
function outcomeOf(run: () => unknown): Outcome {
  try {
    return { returned: run() }
  } catch (caught: unknown) {
    return caught instanceof Error
      ? { threw: caught.name, message: caught.message }
      : { threw: typeof caught, message: String(caught) }
  }
}

describe('decideCollectionAction (pure Tier-0 decision kernel)', () => {
  it('handles clear with accurate changed flag', () => {
    expect(decideCollectionAction([], { op: 'clear' })).toEqual({
      ok: true,
      rows: [],
      changed: false,
    })
    expect(decideCollectionAction([{ item: '001' }], { op: 'clear' })).toEqual({
      ok: true,
      rows: [],
      changed: true,
    })
  })

  it('strips prototype-polluting keys on insert, merge, and patch without mutating Object.prototype', () => {
    const poisoned = Object.fromEntries([
      ['__proto__', { polluted: true }],
      ['constructor', 'bad'],
      ['prototype', 'bad'],
      ['item', '0012'],
      ['qty', 1],
    ])
    const inserted = decideCollectionAction([], {
      op: 'append',
      identity: ['item'],
      incoming: poisoned,
    })
    expect(inserted.ok).toBe(true)
    expect(inserted.rows).toEqual([{ item: '0012', qty: 1 }])
    expect(Object.keys(inserted.rows[0] ?? {})).toEqual(['item', 'qty'])
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()

    const merged = decideCollectionAction(inserted.rows, {
      op: 'upsert',
      identity: ['item'],
      mergeSumKeys: ['qty'],
      incoming: Object.fromEntries([
        ['__proto__', { polluted: true }],
        ['constructor', 'bad'],
        ['prototype', 'bad'],
        ['item', '0012'],
        ['qty', 2],
      ]),
    })
    expect(merged.ok).toBe(true)
    expect(merged.rows).toEqual([{ item: '0012', qty: 3 }])
    expect(Object.keys(merged.rows[0] ?? {})).toEqual(['item', 'qty'])

    const patched = decideCollectionAction(merged.rows, {
      op: 'patch',
      predicateMatches: [true],
      rowPatches: [
        Object.fromEntries([
          ['__proto__', { polluted: true }],
          ['constructor', 'bad'],
          ['prototype', 'bad'],
          ['note', 'ok'],
        ]),
      ],
    })
    expect(patched.ok).toBe(true)
    expect(patched.rows).toEqual([{ item: '0012', qty: 3, note: 'ok' }])
    expect(Object.keys(patched.rows[0] ?? {})).toEqual(['item', 'qty', 'note'])
  })

  it('enforces required identity, duplicate modes, default/custom messages, decimal merge, and max caps', () => {
    // Missing required identity fails closed
    const missingId = decideCollectionAction([], {
      op: 'append',
      identity: ['item', 'loc'],
      incoming: { item: '0012', loc: '   ' },
    })
    expect(missingId).toEqual({
      ok: false,
      rows: [],
      changed: false,
      error: 'Item is missing required identity field(s): item, loc.',
    })

    // Unkeyed append succeeds without identity
    const unkeyed = decideCollectionAction([], {
      op: 'append',
      incoming: { note: 'freeform' },
    })
    expect(unkeyed).toEqual({
      ok: true,
      rows: [{ note: 'freeform' }],
      changed: true,
      matchedIndex: 0,
    })

    // Keyed append -> default reject with default message when custom message is blank
    const base = [{ item: '0012', qty: '0.1', note: 'first' }]
    const defaultReject = decideCollectionAction(base, {
      op: 'append',
      identity: ['item'],
      duplicateMessage: '   ',
      incoming: { item: '0012', qty: '0.2' },
    })
    expect(defaultReject).toEqual({
      ok: false,
      rows: base,
      changed: false,
      matchedIndex: 0,
      error: 'That item is already in the list.',
    })

    // Custom duplicate message on explicit upsert onDuplicate='reject'
    const customReject = decideCollectionAction(base, {
      op: 'upsert',
      identity: ['item'],
      onDuplicate: 'reject',
      duplicateMessage: '  Already scanned  ',
      incoming: { item: '0012', qty: '0.2' },
    })
    expect(customReject).toEqual({
      ok: false,
      rows: base,
      changed: false,
      matchedIndex: 0,
      error: 'Already scanned',
    })

    // Append with explicit onDuplicate='merge' merges formatted quantities even at max cap, handles blank sum values, and fails closed on invalid non-numeric values
    const mergedAtMax = decideCollectionAction(
      [
        { item: '0012', qty: '1,000.1', extra: '', keep: 'yes' },
        { item: '12', qty: 5 },
      ],
      {
        op: 'append',
        identity: ['item'],
        onDuplicate: 'merge',
        mergeSumKeys: ['qty', 'extra'],
        max: 2,
        incoming: { item: '0012', qty: '0.2', extra: '3.5' },
      },
    )
    expect(mergedAtMax).toEqual({
      ok: true,
      rows: [
        { item: '0012', qty: 1000.3, extra: 3.5, keep: 'yes' },
        { item: '12', qty: 5 },
      ],
      changed: true,
      matchedIndex: 0,
    })

    // Invalid non-numeric existing or incoming sum value fails closed instead of silently dropping data
    const invalidMergeSum = decideCollectionAction(
      [{ item: '0012', qty: '0.1', extra: 'not-num' }],
      {
        op: 'append',
        identity: ['item'],
        onDuplicate: 'merge',
        mergeSumKeys: ['qty', 'extra'],
        incoming: { item: '0012', qty: '0.2', extra: '3.5' },
      },
    )
    expect(invalidMergeSum.ok).toBe(false)
    expect(invalidMergeSum.changed).toBe(false)
    expect(invalidMergeSum.error).toContain('extra')

    // Merge sum treats blank incoming value as 0
    const blankAddend = decideCollectionAction([{ item: '0012', qty: 4 }], {
      op: 'upsert',
      identity: ['item'],
      mergeSumKeys: ['qty'],
      incoming: { item: '0012', qty: '' },
    })
    expect(blankAddend.rows).toEqual([{ item: '0012', qty: 4 }])

    // max: 0 blocks adding to empty collection; negative max is ignored
    const zeroMax = decideCollectionAction([], {
      op: 'append',
      max: 0,
      incoming: { item: 'A' },
    })
    expect(zeroMax).toEqual({
      ok: false,
      rows: [],
      changed: false,
      error: 'Cannot add more than 0 rows.',
    })

    const negativeMax = decideCollectionAction([{ item: 'A' }], {
      op: 'append',
      max: -1,
      incoming: { item: 'B' },
    })
    expect(negativeMax.ok).toBe(true)
    expect(negativeMax.rows).toHaveLength(2)
  })

  it('handles remove and patch by predicateMatches or strict identity without colliding blank keys', () => {
    const rows = [
      { item: '0012', qty: 2 },
      { item: '', qty: 9 },
      { item: '12', qty: 4 },
    ]

    // Remove with no predicate, no identity, or no candidate is a no-op
    expect(decideCollectionAction(rows, { op: 'remove' })).toEqual({
      ok: true,
      rows,
      changed: false,
    })
    expect(decideCollectionAction(rows, { op: 'remove', identity: ['item'] })).toEqual({
      ok: true,
      rows,
      changed: false,
    })
    expect(
      decideCollectionAction(rows, { op: 'remove', identity: ['item'], candidate: { item: '' } }),
    ).toEqual({
      ok: true,
      rows,
      changed: false,
    })

    // Remove by strict identity removes only '0012', preserving '' and '12'
    const removedById = decideCollectionAction(rows, {
      op: 'remove',
      identity: ['item'],
      candidate: { item: '0012' },
    })
    expect(removedById).toEqual({
      ok: true,
      rows: [
        { item: '', qty: 9 },
        { item: '12', qty: 4 },
      ],
      changed: true,
    })

    // predicateMatches overrides identity and handles shorter boolean arrays
    const removedByPredicate = decideCollectionAction(rows, {
      op: 'remove',
      identity: ['item'],
      candidate: { item: '0012' },
      predicateMatches: [false, true],
    })
    expect(removedByPredicate).toEqual({
      ok: true,
      rows: [
        { item: '0012', qty: 2 },
        { item: '12', qty: 4 },
      ],
      changed: true,
    })

    // Patch by identity updates matched row with decimal sum; unmatched rows keep identity
    const patchedById = decideCollectionAction(rows, {
      op: 'patch',
      identity: ['item'],
      candidate: { item: '12' },
      mergeSumKeys: ['qty'],
      rowPatches: [{ qty: 10 }, { qty: 10 }, { qty: '0.5', status: 'picked' }],
    })
    expect(patchedById).toEqual({
      ok: true,
      rows: [
        { item: '0012', qty: 2 },
        { item: '', qty: 9 },
        { item: '12', qty: 4.5, status: 'picked' },
      ],
      changed: true,
    })
    expect(patchedById.rows[0]).toBe(rows[0])

    // Patch matching zero rows sets changed=false; missing rowPatches entry falls back to {}
    const noMatchPatch = decideCollectionAction(rows, {
      op: 'patch',
      predicateMatches: [false, false, false],
      rowPatches: [],
    })
    expect(noMatchPatch.changed).toBe(false)

    const sparsePatch = decideCollectionAction(rows, {
      op: 'patch',
      predicateMatches: [true],
      rowPatches: [],
    })
    expect(sparsePatch.changed).toBe(true)
    expect(sparsePatch.rows[0]).toEqual(rows[0])
  })

  it('returns failed and no-op edits as results instead of throwing', () => {
    const rows = [{ item: 'A', qty: 'abc' }]
    const notNumeric = 'Cannot sum non-numeric value for "qty".'
    expect(
      outcomeOf(() =>
        decideCollectionAction(rows, {
          op: 'upsert',
          identity: ['item'],
          mergeSumKeys: ['qty'],
          incoming: { item: 'A', qty: 1 },
        }),
      ),
    ).toEqual({
      returned: { ok: false, rows, changed: false, matchedIndex: 0, error: notNumeric },
    })
    expect(
      outcomeOf(() =>
        decideCollectionAction(rows, {
          op: 'patch',
          predicateMatches: [true],
          mergeSumKeys: ['qty'],
          rowPatches: [{ qty: 1 }],
        }),
      ),
    ).toEqual({ returned: { ok: false, rows, changed: false, error: notNumeric } })
    expect(
      outcomeOf(() =>
        decideCollectionAction(rows, { op: 'append', identity: ['item'], incoming: { item: 'A' } }),
      ),
    ).toEqual({
      returned: {
        ok: false,
        rows,
        changed: false,
        matchedIndex: 0,
        error: 'That item is already in the list.',
      },
    })
    expect(
      outcomeOf(() => decideCollectionAction(rows, { op: 'remove', identity: ['item'] })),
    ).toEqual({ returned: { ok: true, rows, changed: false } })
    expect(
      outcomeOf(() =>
        decideCollectionAction(rows, {
          op: 'remove',
          identity: ['item'],
          candidate: { item: 'A' },
        }),
      ),
    ).toEqual({ returned: { ok: true, rows: [], changed: true } })
  })

  it('keeps prototype-polluting keys off the prototype chain of inserted, merged, and patched rows', () => {
    const poisoned = () =>
      Object.fromEntries([
        ['__proto__', { polluted: true }],
        ['item', 'A'],
      ])
    const inserted = decideCollectionAction([], {
      op: 'append',
      identity: ['item'],
      incoming: poisoned(),
    })
    const merged = decideCollectionAction([{ item: 'A' }], {
      op: 'upsert',
      identity: ['item'],
      incoming: poisoned(),
    })
    const patched = decideCollectionAction([{ item: 'A' }], {
      op: 'patch',
      predicateMatches: [true],
      rowPatches: [poisoned()],
    })
    for (const result of [inserted, merged, patched]) {
      expect(result.ok).toBe(true)
      const row = result.rows[0] ?? {}
      expect(Object.getPrototypeOf(row)).toBe(Object.prototype)
      expect('polluted' in row).toBe(false)
    }
  })

  it('names the failing sum key and reason in merge errors', () => {
    const merge = (existing: unknown, incoming: unknown) =>
      decideCollectionAction([{ item: 'A', qty: existing }], {
        op: 'upsert',
        identity: ['item'],
        mergeSumKeys: ['qty'],
        incoming: { item: 'A', qty: incoming },
      })
    expect(merge('abc', 1)).toEqual({
      ok: false,
      rows: [{ item: 'A', qty: 'abc' }],
      changed: false,
      matchedIndex: 0,
      error: 'Cannot sum non-numeric value for "qty".',
    })
    expect(merge(Number.MAX_VALUE, Number.MAX_VALUE).error).toBe(
      'Cannot sum non-finite value for "qty".',
    )
  })

  it('validates identity and finiteness of patched rows after the edit, ignoring unmodified rows', () => {
    const rows = [{ item: 'A' }, { item: 'B' }]
    expect(
      decideCollectionAction(rows, {
        op: 'patch',
        identity: ['item'],
        predicateMatches: [false, true],
        rowPatches: [{}, { item: 'A' }],
      }),
    ).toEqual({ ok: false, rows, changed: false, error: 'That item is already in the list.' })
    expect(
      decideCollectionAction(rows, {
        op: 'patch',
        identity: ['item'],
        predicateMatches: [true],
        rowPatches: [{ item: '  ' }],
      }),
    ).toEqual({
      ok: false,
      rows,
      changed: false,
      error: 'Item is missing required identity field(s): item.',
    })

    const existingRows = [
      { item: '' },
      { item: '' },
      { item: 'A', qty: Number.POSITIVE_INFINITY },
      { item: 'B' },
    ]
    expect(
      decideCollectionAction(existingRows, {
        op: 'patch',
        identity: ['item'],
        predicateMatches: [false, false, false, true],
        rowPatches: [{}, {}, {}, { note: 'x' }],
      }),
    ).toEqual({
      ok: true,
      rows: [existingRows[0], existingRows[1], existingRows[2], { item: 'B', note: 'x' }],
      changed: true,
    })
    expect(
      decideCollectionAction(rows, {
        op: 'patch',
        identity: ['item'],
        predicateMatches: [false, true],
        rowPatches: [{}, { qty: Number.NaN }],
      }).error,
    ).toBe('Cannot store a non-finite value for "qty".')
  })

  it('rejects non-finite values merged into an existing row and reports the matched index', () => {
    const rows = [{ item: 'A' }]
    expect(
      decideCollectionAction(rows, {
        op: 'upsert',
        identity: ['item'],
        incoming: { item: 'A', qty: Number.NEGATIVE_INFINITY },
      }),
    ).toEqual({
      ok: false,
      rows,
      changed: false,
      matchedIndex: 0,
      error: 'Cannot store a non-finite value for "qty".',
    })
  })

  it('reports missing identity before the row cap', () => {
    expect(
      decideCollectionAction([], { op: 'append', identity: ['item'], max: 0, incoming: {} }),
    ).toEqual({
      ok: false,
      rows: [],
      changed: false,
      error: 'Item is missing required identity field(s): item.',
    })
  })

  it('resolveCollectionInput evaluates per-row $item patch expressions and delegates identically to decideCollectionAction', () => {
    const rows = [
      { item: '0012', qty: 2 },
      { item: '0099', qty: 5 },
    ]
    const ctx = {
      state: { bonus: 3 },
      user: { userId: 'OP1' },
      item: { item: '0099' },
    }
    const patchAction: CollectionAction = {
      type: 'collection',
      op: 'patch',
      target: 'cart',
      where: { op: 'gt', left: { $item: 'qty' }, right: 1 },
      values: { qty: { $math: { op: 'add', left: { $item: 'qty' }, right: { $state: 'bonus' } } } },
    }
    const resolvedPatch = resolveCollectionInput(rows, patchAction, ctx)
    expect(applyCollectionAction(rows, patchAction, ctx)).toEqual(
      decideCollectionAction(rows, resolvedPatch),
    )
    expect(applyCollectionAction(rows, patchAction, ctx).rows).toEqual([
      { item: '0012', qty: 5 },
      { item: '0099', qty: 8 },
    ])

    // Remove without action.values falls back to ctx.item
    const removeAction = {
      type: 'collection' as const,
      op: 'remove' as const,
      target: 'cart',
      identity: ['item'],
    }
    const removed = applyCollectionAction(rows, removeAction, ctx)
    expect(removed.rows).toEqual([{ item: '0012', qty: 2 }])
  })

  it('fails closed with a typed error instead of storing non-finite merge sums', () => {
    const hugeDecimal = '9'.repeat(308)
    const overflowCases = [
      {
        name: 'MAX_VALUE + MAX_VALUE',
        existing: Number.MAX_VALUE,
        incoming: Number.MAX_VALUE,
      },
      {
        name: '-MAX_VALUE + -MAX_VALUE',
        existing: -Number.MAX_VALUE,
        incoming: -Number.MAX_VALUE,
      },
      {
        name: 'string decimals that overflow',
        existing: hugeDecimal,
        incoming: hugeDecimal,
      },
      {
        name: 'a string decimal that overflows parsing',
        existing: 0,
        incoming: '9'.repeat(309),
      },
    ] as const

    for (const testCase of overflowCases) {
      const rows = [{ item: '0012', qty: testCase.existing, keep: 'yes' }]
      const upserted = decideCollectionAction(rows, {
        op: 'upsert',
        identity: ['item'],
        mergeSumKeys: ['qty'],
        incoming: { item: '0012', qty: testCase.incoming },
      })
      expect(upserted.ok, testCase.name).toBe(false)
      expect(upserted.changed, testCase.name).toBe(false)
      expect(upserted.rows, testCase.name).toBe(rows)
      expect(upserted.error, testCase.name).toContain('qty')
      expect(
        upserted.rows.some((row) =>
          Object.values(row).some((v) => typeof v === 'number' && !Number.isFinite(v)),
        ),
      ).toBe(false)

      const patched = decideCollectionAction(rows, {
        op: 'patch',
        predicateMatches: [true],
        mergeSumKeys: ['qty'],
        rowPatches: [{ qty: testCase.incoming }],
      })
      expect(patched.ok, testCase.name).toBe(false)
      expect(patched.changed, testCase.name).toBe(false)
      expect(patched.rows, testCase.name).toBe(rows)
      expect(patched.error, testCase.name).toContain('qty')
    }

    // Boundary values that stay finite still merge normally.
    const opposite = decideCollectionAction([{ item: 'A', qty: Number.MAX_VALUE }], {
      op: 'upsert',
      identity: ['item'],
      mergeSumKeys: ['qty'],
      incoming: { item: 'A', qty: -Number.MAX_VALUE },
    })
    expect(opposite).toEqual({
      ok: true,
      rows: [{ item: 'A', qty: 0 }],
      changed: true,
      matchedIndex: 0,
    })

    const unchangedMax = decideCollectionAction([{ item: 'A', qty: Number.MAX_VALUE }], {
      op: 'upsert',
      identity: ['item'],
      mergeSumKeys: ['qty'],
      incoming: { item: 'A', qty: 0 },
    })
    expect(unchangedMax.ok).toBe(true)
    expect(unchangedMax.rows).toEqual([{ item: 'A', qty: Number.MAX_VALUE }])

    // Post-edit validation also rejects non-finite values outside sum keys.
    const insertedNonFinite = decideCollectionAction([], {
      op: 'append',
      identity: ['item'],
      incoming: { item: 'A', qty: Number.POSITIVE_INFINITY },
    })
    expect(insertedNonFinite).toEqual({
      ok: false,
      rows: [],
      changed: false,
      error: 'Cannot store a non-finite value for "qty".',
    })
  })

  it('property: collection edits never return a row containing a non-finite number', async () => {
    const decimalValueArb = fc.oneof(
      fc.constant(Number.MAX_VALUE),
      fc.constant(-Number.MAX_VALUE),
      fc.constant(0),
      fc.double({ noNaN: true, noDefaultInfinity: true }),
      fc.integer({ min: -1_000_000, max: 1_000_000 }),
      fc.constantFrom(
        '',
        '   ',
        '$1,234.56',
        '9'.repeat(308),
        `-${'9'.repeat(308)}`,
        'not-a-number',
      ),
    )

    await fc.assert(
      fc.property(decimalValueArb, decimalValueArb, (existing, incoming) => {
        const rows = [{ item: 'A', qty: existing }]
        const upserted = decideCollectionAction(rows, {
          op: 'upsert',
          identity: ['item'],
          mergeSumKeys: ['qty'],
          incoming: { item: 'A', qty: incoming },
        })
        const patched = decideCollectionAction(rows, {
          op: 'patch',
          predicateMatches: [true],
          mergeSumKeys: ['qty'],
          rowPatches: [{ qty: incoming }],
        })
        for (const result of [upserted, patched]) {
          for (const row of result.rows) {
            for (const [key, value] of Object.entries(row)) {
              if (typeof value === 'number') {
                expect(Number.isFinite(value), key).toBe(true)
              }
            }
          }
          if (!result.ok) {
            expect(result.changed).toBe(false)
            expect(result.rows).toBe(rows)
            expect(result.error).toContain('qty')
          }
        }
        expect(upserted.ok).toBe(patched.ok)
      }),
      { numRuns: 300, seed: 4101 },
    )
  })

  it('preserves immutability, max caps, and strict key validity across generated collection operations', async () => {
    const rowArb = fc.record({
      item: fc.constantFrom('', '001', '1', '002', 'A'),
      qty: fc.integer({ min: 0, max: 20 }),
    })

    await fc.assert(
      fc.property(
        fc.array(rowArb, { maxLength: 6 }),
        fc.constantFrom<'append' | 'upsert' | 'remove' | 'patch' | 'clear'>(
          'append',
          'upsert',
          'remove',
          'patch',
          'clear',
        ),
        rowArb,
        fc.option(fc.integer({ min: 0, max: 6 }), { nil: undefined }),
        (initialRows, op, incoming, max) => {
          const snapshotBefore = structuredClone(initialRows)
          let input: ResolvedCollectionInput
          if (op === 'clear') {
            input = { op: 'clear' }
          } else if (op === 'append' || op === 'upsert') {
            input = {
              op,
              identity: ['item'],
              incoming,
              mergeSumKeys: ['qty'],
              max,
            }
          } else if (op === 'remove') {
            input = { op: 'remove', identity: ['item'], candidate: incoming }
          } else {
            input = {
              op: 'patch',
              identity: ['item'],
              candidate: incoming,
              rowPatches: initialRows.map(() => ({ qty: incoming.qty })),
              mergeSumKeys: ['qty'],
            }
          }

          const result = decideCollectionAction(initialRows, input)
          // Caller rows are never mutated
          expect(initialRows).toEqual(snapshotBefore)

          if ((op === 'append' || op === 'upsert') && result.ok) {
            expect(buildRowIdentityKey(incoming, ['item'])).toBeDefined()
            if (max !== undefined) {
              expect(result.rows.length).toBeLessThanOrEqual(Math.max(initialRows.length, max))
            }
          }
          if (op === 'clear') {
            expect(result.rows).toEqual([])
            expect(result.changed).toBe(initialRows.length > 0)
          }
        },
      ),
      { numRuns: 200 },
    )
  })
})
