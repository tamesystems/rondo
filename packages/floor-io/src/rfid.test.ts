import { describe, expect, it } from 'vite-plus/test'

import {
  mergeRfidBatch,
  normalizeRfidEpc,
  parseRfidBurstInput,
  readRfidBatchState,
} from './rfid.ts'

describe('UHF RFID EPC normalization & batch merging', () => {
  it('preserves leading zeros during normalization and burst parsing', () => {
    expect(normalizeRfidEpc(' 0030 34257bf4 ')).toBe('003034257BF4')
    const burst = parseRfidBurstInput('003034A1, 003034A2\n003034A1;999999')
    expect(burst.map((r) => r.epc)).toEqual(['003034A1', '003034A2', '003034A1', '999999'])
  })

  it('reads persisted arrays and delimited strings cleanly', () => {
    expect(readRfidBatchState([' 001a ', '', 42, '002b'])).toEqual(['001A', '002B'])
    expect(readRfidBatchState('001a, 002b')).toEqual(['001A', '002B'])
    expect(readRfidBatchState(null)).toEqual([])
  })

  it('flags restored batches above either cap and preserves captured tags in order', () => {
    expect(mergeRfidBatch(['A', 'B'], [], { maxTags: 1 })).toEqual({
      epcs: ['A', 'B'],
      overCapacity: true,
      added: 0,
      ignored: 0,
    })
    const captured = Array.from({ length: 2001 }, (_, i) => String(i))
    expect(mergeRfidBatch(captured, ['NEXT'], { maxTags: 2002 })).toEqual({
      epcs: captured,
      overCapacity: true,
      added: 0,
      ignored: 1,
    })
  })

  it('uses the 250-tag default for unset or invalid limits and rounds fractional limits down', () => {
    const tags = Array.from({ length: 251 }, (_, i) => String(i))
    for (const maxTags of [undefined, NaN, Infinity, -Infinity, -1, 0, 0.5]) {
      expect(mergeRfidBatch([], tags, { maxTags })).toEqual({
        epcs: tags.slice(0, 250),
        added: 250,
        ignored: 1,
      })
    }
    expect(mergeRfidBatch([], ['A', 'B'], { maxTags: 1.5 })).toEqual({
      epcs: ['A'],
      added: 1,
      ignored: 1,
    })
  })

  it('deduplicates normalized restored tags only when enabled', () => {
    const existing = [' 00a', '00 A', 'b']
    expect(mergeRfidBatch(existing, ['C'], { maxTags: 3 })).toEqual({
      epcs: ['00A', 'B', 'C'],
      added: 1,
      ignored: 0,
    })
    expect(mergeRfidBatch(existing, ['C'], { deduplicate: false, maxTags: 2 })).toEqual({
      epcs: ['00A', '00A', 'B'],
      overCapacity: true,
      added: 0,
      ignored: 1,
    })
  })

  it('rejects non-finite signal readings at a threshold and accepts missing or equal readings', () => {
    const readings = [
      { epc: 'A', rssiDbm: -Infinity },
      { epc: 'B', rssiDbm: Infinity },
      { epc: 'C', rssiDbm: NaN },
      { epc: 'D', rssiDbm: -65 },
      { epc: 'E' },
    ]
    expect(mergeRfidBatch([], readings, { minRssiDbm: -65 })).toEqual({
      epcs: ['D', 'E'],
      added: 2,
      ignored: 3,
    })
    expect(mergeRfidBatch([], readings).added).toBe(5)
  })

  it('enforces prefix, RSSI threshold, deduplication, and maxTags cap', () => {
    const merged = mergeRfidBatch(
      ['003034A0'],
      [
        { epc: '003034A1', rssiDbm: -52 },
        { epc: '003034A1', rssiDbm: -50 },
        { epc: '003034A2', rssiDbm: -80 },
        { epc: '99999999', rssiDbm: -45 },
        { epc: '   ' },
      ],
      { epcPrefix: '003034', minRssiDbm: -65, deduplicate: true, maxTags: 10 },
    )
    expect(merged).toEqual({
      epcs: ['003034A0', '003034A1'],
      added: 1,
      ignored: 3,
    })

    const capped = mergeRfidBatch(['001'], ['002', '003'], { maxTags: 2 })
    expect(capped).toEqual({ epcs: ['001', '002'], added: 1, ignored: 1 })

    const dupesAllowed = mergeRfidBatch(['001'], ['001'], { deduplicate: false })
    expect(dupesAllowed).toEqual({ epcs: ['001', '001'], added: 1, ignored: 0 })
  })
})
