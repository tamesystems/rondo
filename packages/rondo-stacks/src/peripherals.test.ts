import { describe, expect, it } from 'vite-plus/test'

import {
  formatScaleWeightSummary,
  mergeRfidBatch,
  normalizeRfidEpc,
  parseRfidBurstInput,
  parseScaleWeightValue,
  validateScaleWeightReading,
} from './peripherals.ts'

describe('Shop-floor peripherals (UHF RFID & Weigh Scales)', () => {
  it('normalizes EPC strings preserving leading zeros and merges bursts with prefix/RSSI/dedupe rules', () => {
    expect(normalizeRfidEpc(' 0030 34257bf4 ')).toBe('003034257BF4')
    const burst = parseRfidBurstInput('003034A1, 003034A2\n003034A1;999999')
    expect(burst.map((r) => r.epc)).toEqual(['003034A1', '003034A2', '003034A1', '999999'])

    const merged = mergeRfidBatch(
      ['003034A0'],
      [
        { epc: '003034A1', rssiDbm: -52 },
        { epc: '003034A1', rssiDbm: -50 },
        { epc: '003034A2', rssiDbm: -80 },
        { epc: '99999999', rssiDbm: -45 },
      ],
      { epcPrefix: '003034', minRssiDbm: -65, deduplicate: true, maxTags: 10 },
    )
    expect(merged).toEqual({
      epcs: ['003034A0', '003034A1'],
      added: 1,
      ignored: 3,
    })
  })

  it('parses industrial serial scale packets and validates unit, stability, tare, and zero-is-valid bounds', () => {
    const stableLb = parseScaleWeightValue('ST,GS,+00142.50 LB')
    expect(stableLb).toEqual({
      grossWeight: 142.5,
      tareWeight: 0,
      netWeight: 142.5,
      unit: 'LB',
      stable: true,
    })
    expect(
      validateScaleWeightReading(stableLb, {
        expectedUnit: 'LB',
        requireStable: true,
        minNetWeight: 0,
        maxNetWeight: 500,
      }),
    ).toEqual({ valid: true })

    // Zero net weight after tare is valid (zero is not blank)
    const zeroTared = parseScaleWeightValue({
      grossWeight: 25,
      tareWeight: 25,
      unit: 'LB',
      stable: true,
    })
    expect(zeroTared?.netWeight).toBe(0)
    expect(validateScaleWeightReading(zeroTared, { expectedUnit: 'LB', minNetWeight: 0 })).toEqual({
      valid: true,
    })
    expect(formatScaleWeightSummary(zeroTared!)).toContain('0 LB (Gross 25 − Tare 25) · Stable')

    // Unstable or unit mismatch is rejected
    const unstableKg = parseScaleWeightValue('US,NT,12.4 kg')
    expect(
      validateScaleWeightReading(unstableKg, { expectedUnit: 'KG', requireStable: true }).valid,
    ).toBe(false)
    expect(validateScaleWeightReading(stableLb, { expectedUnit: 'KG' }).reason).toMatch(
      /unit mismatch/i,
    )
  })
})
