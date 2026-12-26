import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  formatJdeDate,
  formatJdeDateOrder,
  formatJdeTime,
  isJdeBlank,
  isJdeUnsetDate,
  jdeEquals,
  jdeNormalizedLot,
  jdeTrim,
  normalizeJdeText,
  parseJdeCalendarDate,
  parseJdeDateIso,
  parseJdeDateParts,
  parseJdeDateUtcMs,
} from './index.ts'
import type { JdeDateOrder } from './codecs.ts'

describe('JDE text and blank codecs', () => {
  it('detects blank wire values and trims CHAR padding', () => {
    expect(isJdeBlank(null)).toBe(true)
    expect(isJdeBlank(undefined)).toBe(true)
    expect(isJdeBlank('')).toBe(true)
    expect(isJdeBlank('   ')).toBe(true)
    expect(isJdeBlank(0)).toBe(false)
    expect(isJdeBlank('30')).toBe(false)

    expect(normalizeJdeText('          30  ')).toBe('30')
    expect(normalizeJdeText(41021)).toBe('41021')
    expect(normalizeJdeText(Number.NaN)).toBe('')
    expect(normalizeJdeText(null)).toBe('')

    expect(jdeTrim('  LOT-01  ')).toBe('LOT-01')
    expect(jdeNormalizedLot('  LOT-01  ')).toBe('LOT-01')
    expect(jdeNormalizedLot(null)).toBe('')
    expect(jdeNormalizedLot(undefined)).toBe('')

    expect(jdeEquals('          30', '30  ')).toBe(true)
    expect(jdeEquals('30', '40')).toBe(false)
    expect(jdeEquals(30, 30)).toBe(true)
    expect(jdeEquals('30', 30)).toBe(false)
  })
})

describe('JDE date and time codecs', () => {
  it('identifies unset JDE dates', () => {
    expect(isJdeUnsetDate(0)).toBe(true)
    expect(isJdeUnsetDate('0')).toBe(true)
    expect(isJdeUnsetDate('000000')).toBe(true)
    expect(isJdeUnsetDate('00000000')).toBe(true)
    expect(isJdeUnsetDate('   ')).toBe(true)
    expect(isJdeUnsetDate(null)).toBe(true)
    expect(isJdeUnsetDate(undefined)).toBe(true)
    expect(isJdeUnsetDate('126001')).toBe(false)
  })

  it('parses ISO, compact YYYYMMDD, CYYDDD/YYDDD Julian, and slash dates', () => {
    expect(parseJdeDateIso('2026-04-11')).toBe('2026-04-11')
    expect(parseJdeDateIso('2026-04-11T14:30:00Z')).toBe('2026-04-11')
    expect(parseJdeDateIso('20260411')).toBe('2026-04-11')
    expect(parseJdeDateIso('126001')).toBe('2026-01-01')
    expect(parseJdeDateIso(126001)).toBe('2026-01-01')
    expect(parseJdeDateIso('99365')).toBe('1999-12-31')
    expect(parseJdeDateIso('100366')).toBe('2000-12-31')
    expect(parseJdeDateIso('126366')).toBeUndefined()
    expect(parseJdeDateIso('04/11/2026', 'MDY')).toBe('2026-04-11')
    expect(parseJdeDateIso('11/04/2026', 'DMY')).toBe('2026-04-11')
    expect(parseJdeDateIso('2026/04/11', 'YMD')).toBe('2026-04-11')
    expect(parseJdeDateIso('02/29/2026', 'MDY')).toBeUndefined()
    expect(parseJdeDateIso('000000')).toBeUndefined()
  })

  it('parses UTC timestamps and preserves sub-day ISO precision', () => {
    expect(Number.isNaN(parseJdeDateUtcMs(0))).toBe(true)
    expect(parseJdeDateUtcMs('126001')).toBe(Date.UTC(2026, 0, 1))
    expect(parseJdeDateUtcMs('2026-04-11T14:30:00Z')).toBe(Date.parse('2026-04-11T14:30:00Z'))
  })

  it.each([
    '2026-04-11Tinvalid',
    '2026-02-30T12:00:00Z',
    '2026-02-30',
    'April 11, 2026',
    '2026-04-11T25:00',
  ])('rejects invalid or unsupported date %s', (raw) => {
    expect.soft(parseJdeDateUtcMs(raw)).toBeNaN()
    expect(parseJdeDateIso(raw)).toBeUndefined()
  })

  it('preserves calendar dates, timestamp offsets, local times and slash date order', () => {
    const timestamp = '2026-04-11T00:30:00.123+02:00'
    expect(parseJdeDateIso(timestamp)).toBe('2026-04-11')
    expect(parseJdeDateUtcMs(timestamp)).toBe(Date.UTC(2026, 3, 10, 22, 30, 0, 123))
    expect(parseJdeDateUtcMs('2026-04-11T12:00:00')).toBe(new Date(2026, 3, 11, 12).getTime())
    expect(parseJdeDateUtcMs('04/11/2026', 'YMD')).toBe(Date.UTC(2026, 3, 11))
  })

  it.each([
    [1001, '1901-01-01'],
    [1, '1900-01-01'],
    [20260411, '2026-04-11'],
  ] as const)('decodes numeric wire date %i', (raw, iso) => {
    expect.soft(parseJdeDateIso(raw)).toBe(iso)
    expect(parseJdeDateUtcMs(raw)).toBe(Date.parse(iso))
  })

  it.each([{}, false, Number.NaN])(
    'distinguishes unsupported value %j from an unset date',
    (raw) => {
      expect(isJdeUnsetDate(raw)).toBe(false)
    },
  )

  it('parses strict MM/DD/YYYY calendar dates without rolling invalid days', () => {
    const valid = parseJdeCalendarDate('02/29/2024')
    expect(valid).not.toBeNull()
    expect(valid?.getFullYear()).toBe(2024)
    expect(valid?.getMonth()).toBe(1)
    expect(valid?.getDate()).toBe(29)

    expect(parseJdeCalendarDate('02/29/2026')).toBeNull()
    expect(parseJdeCalendarDate('02/30/2026')).toBeNull()
    expect(parseJdeCalendarDate('2/9/2026')).toBeNull()
    expect(parseJdeCalendarDate('13/01/2026')).toBeNull()
  })

  it('formats dates and times cleanly and rejects out-of-range inputs', () => {
    const sample = new Date(2026, 3, 11, 8, 5, 9)
    expect(formatJdeDate(sample, 'MMDDYYYY')).toBe('04112026')
    expect(formatJdeDate(sample, 'MM/DD/YY')).toBe('04/11/26')
    expect(formatJdeDate(sample, 'MM/DD/YYYY')).toBe('04/11/2026')
    expect(formatJdeDate(sample, 'julian')).toBe('126101')
    expect(formatJdeTime(sample, 'HHmm')).toBe('0805')
    expect(formatJdeTime(sample, 'HHmmss')).toBe('080509')

    expect(formatJdeDateOrder('2026-04-11', 'MDY')).toBe('04/11/2026')
    expect(formatJdeDateOrder('2026-04-11', 'DMY')).toBe('11/04/2026')
    expect(formatJdeDateOrder('2026-04-11', 'YMD')).toBe('2026/04/11')
    expect(formatJdeDateOrder('not-a-date', 'DMY')).toBe('not-a-date')

    expect(() => formatJdeDate(new Date(Number.NaN), 'MM/DD/YYYY')).toThrow(RangeError)
    expect(() => formatJdeDate(new Date(1899, 11, 31), 'julian')).toThrow(RangeError)
    expect(() => formatJdeDate(new Date(2900, 0, 1), 'julian')).toThrow(RangeError)
    expect(() => formatJdeTime(new Date(Number.NaN), 'HHmm')).toThrow(RangeError)
  })
})

describe('JDE codec property tests', () => {
  const validCalendarDate = fc
    .record({
      year: fc.integer({ min: 1900, max: 2899 }),
      month: fc.integer({ min: 1, max: 12 }),
      day: fc.integer({ min: 1, max: 31 }),
    })
    .filter(({ year, month, day }) => {
      const dt = new Date(Date.UTC(year, month - 1, day))
      return (
        dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day
      )
    })

  it('round-trips every 1900-2899 date through CYYDDD Julian format', async () => {
    await fc.assert(
      fc.property(validCalendarDate, ({ year, month, day }) => {
        const localDate = new Date(year, month - 1, day)
        const julian = formatJdeDate(localDate, 'julian')
        expect(julian).toMatch(/^\d{6}$/)
        expect(parseJdeDateParts(julian)).toEqual({ year, month, day })
      }),
    )
  })

  it('round-trips every date through MM/DD/YYYY and parseJdeCalendarDate', async () => {
    await fc.assert(
      fc.property(validCalendarDate, ({ year, month, day }) => {
        const localDate = new Date(year, month - 1, day)
        const formatted = formatJdeDate(localDate, 'MM/DD/YYYY')
        const parsed = parseJdeCalendarDate(formatted)
        expect(parsed).not.toBeNull()
        expect(parsed?.getFullYear()).toBe(year)
        expect(parsed?.getMonth()).toBe(month - 1)
        expect(parsed?.getDate()).toBe(day)
        expect(parseJdeDateParts(formatted, 'MDY')).toEqual({ year, month, day })
      }),
    )
  })

  it('round-trips ISO dates through formatJdeDateOrder for MDY, DMY, and YMD', async () => {
    const orderArb = fc.constantFrom<JdeDateOrder>('MDY', 'DMY', 'YMD')
    await fc.assert(
      fc.property(validCalendarDate, orderArb, ({ year, month, day }, order) => {
        const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
        const rendered = formatJdeDateOrder(iso, order)
        expect(parseJdeDateIso(rendered, order)).toBe(iso)
      }),
    )
  })

  it('treats leading and trailing space padding as equal in jdeEquals', async () => {
    const spaces = fc.string({ unit: fc.constant(' '), maxLength: 8 })
    await fc.assert(
      fc.property(fc.string(), spaces, spaces, (core, leftPad, rightPad) => {
        expect(jdeEquals(`${leftPad}${core}${rightPad}`, core.trim())).toBe(true)
      }),
    )
  })
})
