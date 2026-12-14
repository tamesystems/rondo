import fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  decideScanMatch,
  type ResolvedPackConversionEntry,
  type ResolvedScanCandidateRow,
  type ResolvedScanMatchInput,
} from './scan-match-decision.ts'
import { evaluateScanMatch, resolveScanMatchInput } from './scan-match.ts'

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
    const result = decideScanMatch({
      rawBarcode: '   ',
      pick: 'first',
      packEntries: [{ barcode: '', item: '00500', quantity: 10 }],
      rows: [makeRow({ item: '' }, ['item'])],
    })
    expect(result).toEqual({
      status: 'noMatch',
      reason: 'Scanned barcode is empty.',
      matchCount: 0,
    })
  })

  it('normalizes case and whitespace, preserves leading zeros, and respects key priority without false ambiguity', () => {
    const rowA = { lineNo: '1', item: '00500', upc: '00500', qty: '1,250.5' }
    const rowB = { lineNo: '2', item: '500', upc: '999999', qty: '4' }
    const result = decideScanMatch({
      rawBarcode: '  00500  ',
      pick: 'unique',
      packEntries: [],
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

  it('resolves pack conversions, fails closed when pack item is blank/invalid, and handles packQty=0 vs undefined', () => {
    const rowA = { lineNo: '1', item: 'ITEM-A', qty: 9 }
    const rowPack = { lineNo: '2', item: 'CASE-RAW', qty: '7' }

    // Pack conversion with explicit quantity 0 must NOT fall back to row quantity
    const zeroPackQty = decideScanMatch({
      rawBarcode: 'case-a',
      pick: 'unique',
      packEntries: [{ barcode: ' CASE-A ', item: ' ITEM-A ', quantity: 0 }],
      rows: [makeRow(rowA, ['item'], { quantity: rowA.qty })],
    })
    expect(zeroPackQty).toEqual({
      status: 'matched',
      row: rowA,
      matchedKey: 'item',
      resolvedBarcode: 'ITEM-A',
      quantity: 0,
    })

    // Pack conversion with blank item fails closed (never silently falls back to rawBarcode)
    const blankPackItem = decideScanMatch({
      rawBarcode: 'CASE-RAW',
      pick: 'unique',
      packEntries: [{ barcode: 'CASE-RAW', item: '   ', quantity: 'not-a-number' }],
      rows: [makeRow(rowPack, ['item'], { quantity: rowPack.qty })],
    })
    expect(blankPackItem).toEqual({
      status: 'noMatch',
      reason: 'Pack conversion for "CASE-RAW" is missing a valid item.',
      matchCount: 0,
    })

    // Pack conversion with invalid/blank packQty falls back to row quantity when item is valid
    const invalidPackQty = decideScanMatch({
      rawBarcode: 'CASE-ITEM-A',
      pick: 'unique',
      packEntries: [{ barcode: 'CASE-ITEM-A', item: 'ITEM-A', quantity: 'not-a-number' }],
      rows: [makeRow(rowA, ['item'], { quantity: rowA.qty })],
    })
    expect(invalidPackQty).toEqual({
      status: 'matched',
      row: rowA,
      matchedKey: 'item',
      resolvedBarcode: 'ITEM-A',
      quantity: 9,
    })

    // Non-matching pack entries pass rawBarcode straight through
    const nonMatchingPack = decideScanMatch({
      rawBarcode: 'ITEM-A',
      pick: 'unique',
      packEntries: [{ barcode: 'OTHER', item: 'ITEM-Z', quantity: 12 }],
      rows: [makeRow(rowA, ['item'])],
    })
    expect(nonMatchingPack).toEqual({
      status: 'matched',
      row: rowA,
      matchedKey: 'item',
      resolvedBarcode: 'ITEM-A',
      quantity: undefined,
    })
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
      rows: [makeRow(rowA, ['item']), makeRow(rowB, ['item'])],
    })
    expect(firstPack).toEqual({
      status: 'matched',
      row: rowA,
      matchedKey: 'item',
      resolvedBarcode: 'ITEM-A',
      quantity: 6,
    })

    // Duplicate eligible rows fail under unique, succeed under first, and respect eligible=false
    const ambigRows = decideScanMatch({
      rawBarcode: 'ITEM-A',
      pick: 'unique',
      packEntries: [],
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
    expect(resolved.rows).toHaveLength(1)
    expect(evaluateScanMatch(action, ctx, ' 0012 ')).toEqual(decideScanMatch(resolved))
    expect(evaluateScanMatch(action, ctx, ' 0012 ')).toEqual({
      status: 'matched',
      row: { item: '0012', qty: '$2,500' },
      matchedKey: 'item',
      resolvedBarcode: '0012',
      quantity: 2500,
    })
  })

  it('satisfies uniqueness and eligibility invariants across arbitrary generated inputs', () => {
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

    fc.assert(
      fc.property(
        tokenArb,
        fc.constantFrom<'first' | 'unique'>('first', 'unique'),
        fc.array(packArb, { maxLength: 5 }),
        fc.array(rowArb, { maxLength: 8 }),
        (rawBarcode, pick, packEntries, rawRows) => {
          const rows: ResolvedScanCandidateRow[] = rawRows.map((r) => ({
            row: r,
            keyValues: [
              { key: 'item', value: r.item },
              { key: 'upc', value: r.upc },
            ],
            eligible: r.eligible,
          }))
          const input: ResolvedScanMatchInput = { rawBarcode, pick, packEntries, rows }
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
