import { describe, expect, expectTypeOf, it } from 'vite-plus/test'

import {
  formatScaleWeightSummary,
  isScaleWeightUnit,
  parseScaleWeightValue,
  validateScaleWeightReading,
  type ScaleDriver,
  type ScaleWeightReading,
} from './scale.ts'

describe('Weigh scale packet parsing & validation', () => {
  it('validates canonical unit tokens', () => {
    expect(isScaleWeightUnit('LB')).toBe(true)
    expect(isScaleWeightUnit('KG')).toBe(true)
    expect(isScaleWeightUnit('G')).toBe(true)
    expect(isScaleWeightUnit('OZ')).toBe(true)
    expect(isScaleWeightUnit('LBS')).toBe(false)
    expectTypeOf<ScaleDriver['emitRawPacket']>().toEqualTypeOf<
      (packet: string | ScaleWeightReading) => ScaleWeightReading | undefined
    >()
  })

  it('parses industrial serial frames, plain strings, JSON strings, and structured records', () => {
    expect(parseScaleWeightValue('ST,GS,+00142.50 LB')).toEqual({
      grossWeight: 142.5,
      tareWeight: 0,
      netWeight: 142.5,
      unit: 'LB',
      stable: true,
    })

    expect(parseScaleWeightValue('US,NT,12.4 kg')).toEqual({
      grossWeight: 12.4,
      tareWeight: 0,
      netWeight: 12.4,
      unit: 'KG',
      stable: false,
    })

    expect(parseScaleWeightValue('250 gm')).toEqual({
      grossWeight: 250,
      tareWeight: 0,
      netWeight: 250,
      unit: 'G',
      stable: true,
    })

    expect(parseScaleWeightValue('{"grossWeight":50,"tareWeight":5,"unit":"lbs"}')).toEqual({
      grossWeight: 50,
      tareWeight: 5,
      netWeight: 45,
      unit: 'LB',
      stable: true,
    })

    expect(parseScaleWeightValue('')).toBeUndefined()
    expect(parseScaleWeightValue('{bad json')).toBeUndefined()
    expect(parseScaleWeightValue(123)).toBeUndefined()
  })

  it.each([
    { grossWeight: ' ' },
    { grossWeight: 12, netWeight: null },
    { grossWeight: true },
    { grossWeight: [] },
    { grossWeight: Symbol('weight') },
    { grossWeight: 12, tareWeight: '' },
  ])('rejects malformed weight fields in %o', (fields) => {
    expect(parseScaleWeightValue({ ...fields, unit: 'LB' })).toBeUndefined()
  })

  it.each(['false', null, 0, undefined])(
    'rejects a present non-boolean stable flag %s',
    (stable) => {
      expect(parseScaleWeightValue({ netWeight: 12, unit: 'KG', stable })).toBeUndefined()
    },
  )

  it('derives missing gross from net plus tare and preserves numeric strings and zero', () => {
    expect(parseScaleWeightValue({ netWeight: 8, tareWeight: 2, unit: 'LB' })).toEqual({
      netWeight: 8,
      tareWeight: 2,
      grossWeight: 10,
      unit: 'LB',
      stable: true,
    })
    expect(
      parseScaleWeightValue({ grossWeight: ' 2 ', netWeight: '0', tareWeight: 2, unit: 'LB' })
        ?.netWeight,
    ).toBe(0)
  })

  it('rejects inconsistent measurements at four decimal places', () => {
    const reading = {
      grossWeight: 10,
      tareWeight: 2,
      netWeight: 100,
      unit: 'LB',
      stable: true,
    } as const
    expect(parseScaleWeightValue(reading)).toBeUndefined()
    expect(validateScaleWeightReading(reading)).toEqual({
      valid: false,
      reason: 'Net weight must equal gross weight minus tare. Check the scale.',
    })
    expect(parseScaleWeightValue({ ...reading, netWeight: 8.00001 })?.netWeight).toBe(8)
    expect(parseScaleWeightValue({ ...reading, netWeight: 8.0001 })).toBeUndefined()
  })

  it('rejects object, plain and serial weights that overflow during rounding', () => {
    expect(
      parseScaleWeightValue({ grossWeight: 1e308, netWeight: 1e308, unit: 'KG' }),
    ).toBeUndefined()
    const digits = '1' + '0'.repeat(308)
    expect(parseScaleWeightValue(digits + ' KG')).toBeUndefined()
    expect(parseScaleWeightValue('ST,GS,' + digits + ' KG')).toBeUndefined()
  })

  it.each([{ netWeight: NaN }, { grossWeight: Infinity }, { tareWeight: -Infinity }])(
    'rejects non-finite weights on typed readings %o',
    (fields) => {
      expect(
        validateScaleWeightReading({
          grossWeight: 12,
          netWeight: 12,
          tareWeight: 0,
          unit: 'KG',
          stable: true,
          ...fields,
        }),
      ).toEqual({ valid: false, reason: 'Scale weights must be finite. Check the scale.' })
    },
  )

  it('treats net weight 0 as valid and rejects unstable, mismatched, negative, or out-of-bounds readings', () => {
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
    expect(formatScaleWeightSummary(zeroTared!)).toBe('0 LB (Gross 25 − Tare 25) · Stable')

    expect(validateScaleWeightReading(undefined).valid).toBe(false)

    const unstable = parseScaleWeightValue('US,NT,12.4 kg')
    expect(
      validateScaleWeightReading(unstable, { expectedUnit: 'KG', requireStable: true }).valid,
    ).toBe(false)
    expect(
      validateScaleWeightReading(unstable, { expectedUnit: 'KG', requireStable: false }).valid,
    ).toBe(true)

    const stableLb = parseScaleWeightValue('ST,GS,100 LB')
    expect(validateScaleWeightReading(stableLb, { expectedUnit: 'KG' }).reason).toMatch(
      /unit mismatch/i,
    )
    expect(
      validateScaleWeightReading(stableLb, { expectedUnit: 'LB', minNetWeight: 150 }).reason,
    ).toMatch(/below minimum/i)
    expect(
      validateScaleWeightReading(stableLb, { expectedUnit: 'LB', maxNetWeight: 50 }).reason,
    ).toMatch(/exceeds maximum/i)

    const negative = parseScaleWeightValue({ grossWeight: 5, tareWeight: 10, unit: 'LB' })
    expect(validateScaleWeightReading(negative, { expectedUnit: 'LB' }).reason).toMatch(/negative/i)
  })
})
