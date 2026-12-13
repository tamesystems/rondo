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
