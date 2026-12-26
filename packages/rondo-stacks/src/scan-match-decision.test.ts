import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  decideScanMatch,
  type ResolvedPackConversionEntry,
  type ResolvedScanCandidateRow,
  type ResolvedScanMatchInput,
} from './scan-match-decision.ts'
import { evaluateScanMatch, resolveScanMatchInput } from './scan-match.ts'

const ITEM_REASON =
  'The pack table has no valid item for "CASE-RAW". Fix the pack table or scan the item barcode.'
const ITEM_A_REASON =
  'The pack table has no valid item for "CASE-ITEM-A". Fix the pack table or scan the item barcode.'
const QTY_REASON =
  'Pack quantity for "CASE-ITEM-A" must be a number greater than zero. Fix the pack table or scan the item barcode.'
const ROW_QTY_REASON =
  'Row quantity for "ITEM-A" must be a number greater than zero. Fix the row data or scan again.'

function makeRow(
  row: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  options?: { readonly eligible?: boolean; readonly quantity?: unknown },
): ResolvedScanCandidateRow {
  return {
    row,
    keyValues: keys.map((key) => ({ key, value: row[key] })),
    eligible: options?.eligible ?? true,
    quantity: options?.quantity,
  }
}

describe('decideScanMatch (pure Tier-0 decision kernel)', () => {
  it('returns noMatch for empty or whitespace barcodes even if rows or packs contain blanks', () => {
    for (const rawBarcode of ['   ', undefined, null]) {
      const result = decideScanMatch({
        rawBarcode,
        pick: 'first',
        packEntries: [{ barcode: '', item: '00500', quantity: 10 }],
        packQuantityConfigured: true,
        rowQuantityConfigured: false,
        rows: [makeRow({ item: '' }, ['item'])],
      })
      expect(result).toEqual({
        status: 'noMatch',
        reason: 'Scanned barcode is empty.',
        matchCount: 0,
      })
    }
  })

  it('normalizes case and whitespace, preserves leading zeros, and respects key priority without false ambiguity', () => {
    const rowA = { lineNo: '1', item: '00500', upc: '00500', qty: '1,250.5' }
    const rowB = { lineNo: '2', item: '500', upc: '999999', qty: '4' }
    const result = decideScanMatch({
      rawBarcode: '  00500  ',
      pick: 'unique',
      packEntries: [],
      packQuantityConfigured: false,
      rowQuantityConfigured: true,
      rows: [
        makeRow(rowA, ['item', 'upc'], { quantity: rowA.qty }),
        makeRow(rowB, ['item', 'upc'], { quantity: rowB.qty }),
      ],
    })
    expect(result).toEqual({
      status: 'matched',
      row: rowA,
      matchedKey: 'item',
      resolvedBarcode: '00500',
      quantity: 1250.5,
    })

    const secondKeyHit = decideScanMatch({
      rawBarcode: '999999',
      pick: 'unique',
      packEntries: [],
      packQuantityConfigured: false,
      rowQuantityConfigured: true,
      rows: [
        makeRow(rowA, ['item', 'upc'], { quantity: rowA.qty }),
        makeRow(rowB, ['item', 'upc'], { quantity: rowB.qty }),
      ],
    })
    expect(secondKeyHit).toEqual({
      status: 'matched',
      row: rowB,
      matchedKey: 'upc',
      resolvedBarcode: '999999',
      quantity: 4,
    })
  })

  it('ignores pack entry quantity when no pack quantity field is configured', () => {
    const rowA = { lineNo: '1', item: 'ITEM-A', qty: 9 }
    for (const pack of [
      { barcode: 'CASE-ITEM-A', item: 'ITEM-A' },
      { barcode: 'CASE-ITEM-A', item: 'ITEM-A', quantity: 'abc' },
      { barcode: 'CASE-ITEM-A', item: 'ITEM-A', quantity: 0 },
    ]) {
      expect(
        decideScanMatch({
          rawBarcode: 'CASE-ITEM-A',
          pick: 'unique',
          packEntries: [pack],
          packQuantityConfigured: false,
          rowQuantityConfigured: true,
          rows: [makeRow(rowA, ['item'], { quantity: rowA.qty })],
        }),
      ).toEqual({
        status: 'matched',
        row: rowA,
        matchedKey: 'item',
        resolvedBarcode: 'ITEM-A',
        quantity: 9,
      })
    }
  })

  it('uses a configured valid pack quantity in place of a different row quantity', () => {
    const rowA = { lineNo: '1', item: 'ITEM-A', qty: 9 }
    for (const [quantity, expected] of [
      [0.5, 0.5],
      [6, 6],
      ['6', 6],
      ['1,250.5', 1250.5],
      ['$1,250.50', 1250.5],
    ] as const) {
      expect(
        decideScanMatch({
          rawBarcode: 'CASE-ITEM-A',
          pick: 'unique',
          packEntries: [{ barcode: ' CASE-ITEM-A ', item: ' ITEM-A ', quantity }],
          packQuantityConfigured: true,
          rowQuantityConfigured: true,
          rows: [makeRow(rowA, ['item'], { quantity: rowA.qty })],
        }),
      ).toEqual({
        status: 'matched',
        row: rowA,
        matchedKey: 'item',
        resolvedBarcode: 'ITEM-A',
        quantity: expected,
      })
    }
  })

  it('fails closed when a configured pack quantity is missing, malformed, or non-positive', () => {
    const rowA = { lineNo: '1', item: 'ITEM-A', qty: 9 }
    const unusablePacks: readonly ResolvedPackConversionEntry[] = [
      { barcode: 'CASE-ITEM-A', item: 'ITEM-A' },
      { barcode: 'CASE-ITEM-A', item: 'ITEM-A', quantity: undefined },
      { barcode: 'CASE-ITEM-A', item: 'ITEM-A', quantity: null },
      { barcode: 'CASE-ITEM-A', item: 'ITEM-A', quantity: '' },
      { barcode: 'CASE-ITEM-A', item: 'ITEM-A', quantity: '   ' },
      { barcode: 'CASE-ITEM-A', item: 'ITEM-A', quantity: 'abc' },
      { barcode: 'CASE-ITEM-A', item: 'ITEM-A', quantity: 0 },
      { barcode: 'CASE-ITEM-A', item: 'ITEM-A', quantity: '0' },
      { barcode: 'CASE-ITEM-A', item: 'ITEM-A', quantity: -1 },
      { barcode: 'CASE-ITEM-A', item: 'ITEM-A', quantity: '-1' },
      { barcode: 'CASE-ITEM-A', item: 'ITEM-A', quantity: Number.NaN },
      { barcode: 'CASE-ITEM-A', item: 'ITEM-A', quantity: Number.POSITIVE_INFINITY },
      { barcode: 'CASE-ITEM-A', item: 'ITEM-A', quantity: Number.NEGATIVE_INFINITY },
      { barcode: 'CASE-ITEM-A', item: 'ITEM-A', quantity: {} },
    ]
    for (const pack of unusablePacks) {
      expect(
        decideScanMatch({
          rawBarcode: 'CASE-ITEM-A',
          pick: 'unique',
          packEntries: [pack],
          packQuantityConfigured: true,
          rowQuantityConfigured: true,
          rows: [makeRow(rowA, ['item'], { quantity: rowA.qty })],
        }),
      ).toEqual({
        status: 'noMatch',
        reason: QTY_REASON,
        matchCount: 0,
      })
    }
  })

  it('fails closed on a blank pack item and ignores non-matching malformed pack entries', () => {
    const rowA = { lineNo: '1', item: 'ITEM-A', qty: 9 }
    const rowPack = { lineNo: '2', item: 'CASE-RAW', qty: '7' }

    const blankPackItem = decideScanMatch({
      rawBarcode: 'CASE-RAW',
      pick: 'unique',
      packEntries: [{ barcode: 'CASE-RAW', item: '   ', quantity: 'not-a-number' }],
      packQuantityConfigured: true,
      rowQuantityConfigured: true,
      rows: [makeRow(rowPack, ['item'], { quantity: rowPack.qty })],
    })
    expect(blankPackItem).toEqual({
      status: 'noMatch',
      reason: ITEM_REASON,
      matchCount: 0,
    })

    const blankItemOnConfiguredPack = decideScanMatch({
      rawBarcode: 'CASE-ITEM-A',
      pick: 'unique',
      packEntries: [{ barcode: 'CASE-ITEM-A', item: '', quantity: 'abc' }],
      packQuantityConfigured: true,
      rowQuantityConfigured: true,
      rows: [makeRow(rowA, ['item'], { quantity: rowA.qty })],
    })
    expect(blankItemOnConfiguredPack).toEqual({
      status: 'noMatch',
      reason: ITEM_A_REASON,
      matchCount: 0,
    })

    const nonMatchingPack = decideScanMatch({
      rawBarcode: 'ITEM-A',
      pick: 'unique',
      packEntries: [{ barcode: 'OTHER', item: 'ITEM-Z', quantity: 'abc' }],
      packQuantityConfigured: true,
      rowQuantityConfigured: true,
      rows: [makeRow(rowA, ['item'], { quantity: rowA.qty })],
    })
    expect(nonMatchingPack).toEqual({
      status: 'matched',
      row: rowA,
      matchedKey: 'item',
      resolvedBarcode: 'ITEM-A',
      quantity: 9,
    })
  })

  it('fails closed when a configured row quantity is missing, malformed, or non-positive', () => {
    const rowA = { lineNo: '1', item: 'ITEM-A', qty: 9 }
    const unusableRowQuantities: readonly unknown[] = [
      undefined,
      null,
      '',
      '   ',
      'abc',
      0,
      '0',
      -1,
      '-1',
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      {},
    ]
    for (const quantity of unusableRowQuantities) {
      expect(
        decideScanMatch({
          rawBarcode: 'ITEM-A',
          pick: 'unique',
          packEntries: [],
          packQuantityConfigured: false,
          rowQuantityConfigured: true,
          rows: [makeRow(rowA, ['item'], { quantity })],
        }),
      ).toEqual({
        status: 'noMatch',
        reason: ROW_QTY_REASON,
        matchCount: 0,
      })
    }
  })

  it('uses a configured valid row quantity, lets a resolved pack quantity take precedence, and ignores unconfigured row quantities', () => {
    const rowA = { lineNo: '1', item: 'ITEM-A', qty: 9 }
    for (const [quantity, expected] of [
      [0.5, 0.5],
      [6, 6],
      ['6', 6],
      ['1,250.5', 1250.5],
      ['$1,250.50', 1250.5],
    ] as const) {
      expect(
        decideScanMatch({
          rawBarcode: 'ITEM-A',
          pick: 'unique',
          packEntries: [],
          packQuantityConfigured: false,
          rowQuantityConfigured: true,
          rows: [makeRow(rowA, ['item'], { quantity })],
        }),
      ).toEqual({
        status: 'matched',
        row: rowA,
        matchedKey: 'item',
        resolvedBarcode: 'ITEM-A',
        quantity: expected,
      })
    }

    // A configured but unusable row quantity is ignored when a valid pack quantity resolves.
    expect(
      decideScanMatch({
        rawBarcode: 'CASE-ITEM-A',
        pick: 'unique',
        packEntries: [{ barcode: 'CASE-ITEM-A', item: 'ITEM-A', quantity: '6' }],
        packQuantityConfigured: true,
        rowQuantityConfigured: true,
        rows: [makeRow(rowA, ['item'], { quantity: 'abc' })],
      }),
    ).toEqual({
      status: 'matched',
      row: rowA,
      matchedKey: 'item',
      resolvedBarcode: 'ITEM-A',
      quantity: 6,
    })

    // Explicitly unconfigured row quantities are ignored and yield no kernel default.
    for (const quantity of [undefined, 'abc', 0, -1, 9]) {
      expect(
        decideScanMatch({
          rawBarcode: 'ITEM-A',
          pick: 'unique',
          packEntries: [],
          packQuantityConfigured: false,
          rowQuantityConfigured: false,
          rows: [makeRow(rowA, ['item'], { quantity })],
        }),
      ).toEqual({
        status: 'matched',
        row: rowA,
        matchedKey: 'item',
        resolvedBarcode: 'ITEM-A',
        quantity: undefined,
      })
    }
  })

  it('enforces pick="unique" vs pick="first" on both pack conversions and eligible candidate rows', () => {
    const duplicatePacks: readonly ResolvedPackConversionEntry[] = [
      { barcode: 'DUP-CASE', item: 'ITEM-A', quantity: '6' },
      { barcode: 'DUP-CASE', item: 'ITEM-B', quantity: '12' },
    ]
    const rowA = { lineNo: '1', item: 'ITEM-A', openQty: 10 }
    const rowA2 = { lineNo: '2', item: 'ITEM-A', openQty: 20 }
    const rowB = { lineNo: '3', item: 'ITEM-B', openQty: 30 }

    const ambigPack = decideScanMatch({
      rawBarcode: 'DUP-CASE',
      pick: 'unique',
      packEntries: duplicatePacks,
      packQuantityConfigured: true,
      rowQuantityConfigured: false,
      rows: [makeRow(rowA, ['item']), makeRow(rowB, ['item'])],
    })
    expect(ambigPack.status).toBe('ambiguous')
    if (ambigPack.status === 'ambiguous') {
      expect(ambigPack.matchCount).toBe(2)
      expect(ambigPack.reason).toContain('DUP-CASE')
      expect(ambigPack.reason).toContain('2 pack conversions')
    }

    const firstPack = decideScanMatch({
      rawBarcode: 'DUP-CASE',
      pick: 'first',
      packEntries: duplicatePacks,
      packQuantityConfigured: true,
      rowQuantityConfigured: false,
      rows: [makeRow(rowA, ['item']), makeRow(rowB, ['item'])],
    })
    expect(firstPack).toEqual({
      status: 'matched',
      row: rowA,
      matchedKey: 'item',
      resolvedBarcode: 'ITEM-A',
      quantity: 6,
    })

    // Duplicate pack hits with an unusable first hit: unique reports ambiguity before validation,
    // while first validates the first hit and fails closed.
    const unusableDuplicatePacks: readonly ResolvedPackConversionEntry[] = [
      { barcode: 'DUP-BAD', item: 'ITEM-A', quantity: 'abc' },
      { barcode: 'DUP-BAD', item: 'ITEM-B', quantity: '12' },
    ]
    const ambigUnusable = decideScanMatch({
      rawBarcode: 'DUP-BAD',
      pick: 'unique',
      packEntries: unusableDuplicatePacks,
      packQuantityConfigured: true,
      rowQuantityConfigured: false,
      rows: [makeRow(rowA, ['item']), makeRow(rowB, ['item'])],
    })
    expect(ambigUnusable.status).toBe('ambiguous')
    if (ambigUnusable.status === 'ambiguous') {
      expect(ambigUnusable.matchCount).toBe(2)
    }

    const firstUnusable = decideScanMatch({
      rawBarcode: 'DUP-BAD',
      pick: 'first',
      packEntries: unusableDuplicatePacks,
      packQuantityConfigured: true,
      rowQuantityConfigured: false,
      rows: [makeRow(rowA, ['item']), makeRow(rowB, ['item'])],
    })
    expect(firstUnusable).toEqual({
      status: 'noMatch',
      reason:
        'Pack quantity for "DUP-BAD" must be a number greater than zero. Fix the pack table or scan the item barcode.',
      matchCount: 0,
    })

    // Duplicate eligible rows fail under unique, succeed under first, and respect eligible=false
    const ambigRows = decideScanMatch({
      rawBarcode: 'ITEM-A',
      pick: 'unique',
      packEntries: [],
      packQuantityConfigured: false,
      rowQuantityConfigured: false,
      rows: [makeRow(rowA, ['item']), makeRow(rowA2, ['item'])],
    })
    expect(ambigRows.status).toBe('ambiguous')
    if (ambigRows.status === 'ambiguous') {
      expect(ambigRows.matchCount).toBe(2)
      expect(ambigRows.reason).toContain('2 lines')
    }

    const firstRow = decideScanMatch({
      rawBarcode: 'ITEM-A',
      pick: 'first',
      packEntries: [],
      packQuantityConfigured: false,
      rowQuantityConfigured: false,
      rows: [makeRow(rowA, ['item']), makeRow(rowA2, ['item'])],
    })
    expect(firstRow.status).toBe('matched')
    if (firstRow.status === 'matched') {
      expect(firstRow.row).toBe(rowA)
    }

    const filteredUnique = decideScanMatch({
      rawBarcode: 'ITEM-A',
      pick: 'unique',
      packEntries: [],
      packQuantityConfigured: false,
      rowQuantityConfigured: false,
      rows: [
        makeRow(rowA, ['item'], { eligible: false }),
        makeRow(rowA2, ['item'], { eligible: true }),
      ],
    })
    expect(filteredUnique.status).toBe('matched')
    if (filteredUnique.status === 'matched') {
      expect(filteredUnique.row).toBe(rowA2)
    }

    const noRows = decideScanMatch({
      rawBarcode: 'MISSING',
      pick: 'first',
      packEntries: [],
      packQuantityConfigured: false,
      rowQuantityConfigured: false,
      rows: [makeRow(rowA, ['item'])],
    })
    expect(noRows).toEqual({
      status: 'noMatch',
      reason: 'No line matched scanned value "MISSING".',
      matchCount: 0,
    })
  })

  it('resolveScanMatchInput filters malformed table entries and delegates identically to decideScanMatch', () => {
    const ctx = {
      user: { userId: 'OP1' },
      state: {
        lines: [null, 'bad', [1, 2], { item: '0012', qty: '$2,500' }],
        packs: 'not-an-array',
      },
    }
    const action = {
      type: 'scanMatch' as const,
      rowsPath: 'lines',
      keys: ['item'],
      packTablePath: 'packs',
      packBarcodeKey: 'barcode',
      packItemKey: 'item',
      quantityFrom: 'qty',
    }
    const resolved = resolveScanMatchInput(action, ctx, ' 0012 ')
    expect(resolved.packEntries).toEqual([])
    expect(resolved.packQuantityConfigured).toBe(false)
    expect(resolved.rowQuantityConfigured).toBe(true)
    expect(resolved.rows).toHaveLength(1)
    expect(evaluateScanMatch(action, ctx, ' 0012 ')).toEqual(decideScanMatch(resolved))
    expect(evaluateScanMatch(action, ctx, ' 0012 ')).toEqual({
      status: 'matched',
      row: { item: '0012', qty: '$2,500' },
      matchedKey: 'item',
      resolvedBarcode: '0012',
      quantity: 2500,
    })

    const unconfigured = { ...action, quantityFrom: undefined }
    const resolvedUnconfigured = resolveScanMatchInput(unconfigured, ctx, ' 0012 ')
    expect(resolvedUnconfigured.rowQuantityConfigured).toBe(false)
    expect(resolvedUnconfigured.rows[0]?.quantity).toBeUndefined()
    expect(evaluateScanMatch(unconfigured, ctx, ' 0012 ')).toEqual({
      status: 'matched',
      row: { item: '0012', qty: '$2,500' },
      matchedKey: 'item',
      resolvedBarcode: '0012',
      quantity: undefined,
    })
  })

  it('resolveScanMatchInput passes raw barcode and packQuantityConfigured through from raw state', () => {
    const ctx = {
      user: { userId: 'OP1' },
      state: {
        scanned: '  CASE-A ',
        lines: [{ item: 'ITEM-A', qty: 9 }],
        packs: [{ barcode: 'CASE-A', item: 'ITEM-A', packQty: '6' }],
      },
    }
    const action = {
      type: 'scanMatch' as const,
      value: { $state: 'scanned' },
      rowsPath: 'lines',
      keys: ['item'],
      packTablePath: 'packs',
      packBarcodeKey: 'barcode',
      packItemKey: 'item',
      packQtyKey: 'packQty',
      quantityFrom: 'qty',
    }
    const resolved = resolveScanMatchInput(action, ctx)
    expect(resolved.rawBarcode).toBe('  CASE-A ')
    expect(resolved.packQuantityConfigured).toBe(true)
    expect(resolved.rowQuantityConfigured).toBe(true)
    expect(resolved.packEntries).toEqual([{ barcode: 'CASE-A', item: 'ITEM-A', quantity: '6' }])
    expect(evaluateScanMatch(action, ctx)).toEqual({
      status: 'matched',
      row: { item: 'ITEM-A', qty: 9 },
      matchedKey: 'item',
      resolvedBarcode: 'ITEM-A',
      quantity: 6,
    })
  })

  it('fails closed end to end when a configured pack quantity is missing or unusable and ignores unconfigured ones', () => {
    const baseAction = {
      type: 'scanMatch' as const,
      rowsPath: 'lines',
      keys: ['item'],
      packTablePath: 'packs',
      packBarcodeKey: 'barcode',
      packItemKey: 'item',
      quantityFrom: 'qty',
    }
    const ctx = {
      user: { userId: 'OP1' },
      state: {
        lines: [{ item: 'ITEM-A', qty: 9 }],
        packs: [
          { barcode: 'CASE-MISSING', item: 'ITEM-A' },
          { barcode: 'CASE-BAD', item: 'ITEM-A', packQty: 'abc' },
          { barcode: 'ITEM-A', item: 'ITEM-Z', packQty: 'abc' },
          { barcode: 'CASE-OK', item: 'ITEM-A', packQty: '$1,250.50' },
          { barcode: 'CASE-UNRELATED', item: 'ITEM-Z', packQty: 'abc' },
        ],
      },
    }

    // Configured field missing on the matched entry
    expect(
      evaluateScanMatch({ ...baseAction, packQtyKey: 'packQty' }, ctx, 'CASE-MISSING'),
    ).toEqual({
      status: 'noMatch',
      reason:
        'Pack quantity for "CASE-MISSING" must be a number greater than zero. Fix the pack table or scan the item barcode.',
      matchCount: 0,
    })

    // Configured malformed quantity fails closed
    expect(
      evaluateScanMatch({ ...baseAction, packQtyKey: 'packQty' }, ctx, 'CASE-BAD'),
    ).toMatchObject({ status: 'noMatch' })

    // packQtyKey omitted: malformed record quantity is ignored and row quantity is used
    const unconfigured = evaluateScanMatch(baseAction, ctx, 'CASE-BAD')
    expect(unconfigured).toEqual({
      status: 'matched',
      row: { item: 'ITEM-A', qty: 9 },
      matchedKey: 'item',
      resolvedBarcode: 'ITEM-A',
      quantity: 9,
    })

    // An unusable entry whose barcode also matches a row directly still fails closed
    expect(evaluateScanMatch({ ...baseAction, packQtyKey: 'packQty' }, ctx, 'ITEM-A')).toEqual({
      status: 'noMatch',
      reason:
        'Pack quantity for "ITEM-A" must be a number greater than zero. Fix the pack table or scan the item barcode.',
      matchCount: 0,
    })

    // An unrelated unusable entry beside a valid one leaves the valid one working
    const valid = evaluateScanMatch({ ...baseAction, packQtyKey: 'packQty' }, ctx, 'CASE-OK')
    expect(valid).toEqual({
      status: 'matched',
      row: { item: 'ITEM-A', qty: 9 },
      matchedKey: 'item',
      resolvedBarcode: 'ITEM-A',
      quantity: 1250.5,
    })

    // pick: 'first' with an unusable first duplicate and a valid second fails closed
    const duplicateCtx = {
      user: { userId: 'OP1' },
      state: {
        lines: [
          { item: 'ITEM-A', qty: 9 },
          { item: 'ITEM-B', qty: 4 },
        ],
        packs: [
          { barcode: 'DUP', item: 'ITEM-A', packQty: 'abc' },
          { barcode: 'DUP', item: 'ITEM-B', packQty: 12 },
        ],
      },
    }
    expect(
      evaluateScanMatch(
        { ...baseAction, pick: 'first' as const, packQtyKey: 'packQty' },
        duplicateCtx,
        'DUP',
      ),
    ).toEqual({
      status: 'noMatch',
      reason:
        'Pack quantity for "DUP" must be a number greater than zero. Fix the pack table or scan the item barcode.',
      matchCount: 0,
    })
  })

  it('satisfies uniqueness and eligibility invariants across arbitrary generated inputs', async () => {
    const tokenArb = fc.constantFrom('', '  ', '001', '1', 'A1', 'a1', 'CASE-1', 'X9')
    const packArb = fc.record({
      barcode: tokenArb,
      item: tokenArb,
      quantity: fc.oneof(fc.constant(undefined), fc.integer({ min: 0, max: 50 })),
    })
    const rowArb = fc.record({
      id: fc.integer({ min: 1, max: 100 }),
      item: tokenArb,
      upc: tokenArb,
      eligible: fc.boolean(),
    })

    await fc.assert(
      fc.property(
        tokenArb,
        fc.constantFrom<'first' | 'unique'>('first', 'unique'),
        fc.array(packArb, { maxLength: 5 }),
        fc.array(rowArb, { maxLength: 8 }),
        fc.boolean(),
        (rawBarcode, pick, packEntries, rawRows, packQuantityConfigured) => {
          const rows: ResolvedScanCandidateRow[] = rawRows.map((r) => ({
            row: r,
            keyValues: [
              { key: 'item', value: r.item },
              { key: 'upc', value: r.upc },
            ],
            eligible: r.eligible,
          }))
          const input: ResolvedScanMatchInput = {
            rawBarcode,
            pick,
            packEntries,
            packQuantityConfigured,
            rowQuantityConfigured: false,
            rows,
          }
          const first = decideScanMatch(input)
          const second = decideScanMatch(input)
          expect(first).toEqual(second)

          if (rawBarcode.trim() === '') {
            expect(first.status).toBe('noMatch')
            return
          }
          if (first.status === 'matched') {
            const matchedCandidate = rows.find((c) => c.row === first.row)
            expect(matchedCandidate?.eligible).toBe(true)
            if (pick === 'unique') {
              const normRaw = rawBarcode.trim().toUpperCase()
              const packHits = packEntries.filter(
                (p) => String(p.barcode).trim().toUpperCase() === normRaw,
              )
              expect(packHits.length).toBeLessThanOrEqual(1)
              const normLookup = first.resolvedBarcode.trim().toUpperCase()
              const eligibleHits = rows.filter(
                (c) =>
                  c.eligible &&
                  c.keyValues.some((kv) => String(kv.value).trim().toUpperCase() === normLookup),
              )
              expect(eligibleHits.length).toBe(1)
            }
          }
        },
      ),
      { numRuns: 200 },
    )
  })
})
