import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import { classifyScannedBarcode, parseGs1Barcode, validateScanRulePattern } from './scan.ts'
import { sanitizeZplValue } from './zpl.ts'

const digits = fc.integer({ min: 0, max: 9 }).map(String)
const gtin = fc.string({ unit: digits, minLength: 14, maxLength: 14 })
const lotOrSerial = fc.string({
  unit: fc.constantFrom(
    ...Array.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_.+/'),
  ),
  minLength: 1,
  maxLength: 20,
})
const symbology = fc.constantFrom('', ']C1', ']d2', ']Q3', ']e0')

describe('Wave GC-8.2 floor-io ReDoS & fuzz hardening', () => {
  it('rejects catastrophic backtracking / ReDoS patterns before compiling RegExp', () => {
    const evilPatterns = [
      '(a+)+$',
      '([a-zA-Z]+)*$',
      '(.*a){2,}$',
      '(\\d+)+X',
      '([0-9]{1,})+',
      '(a)\\1+',
      '(?=a+)a+',
    ]
    for (const pat of evilPatterns) {
      const err = validateScanRulePattern(pat)
      expect(err, `expected ReDoS rejection for ${pat}`).toBeDefined()
      const start = performance.now()
      const res = classifyScannedBarcode('a'.repeat(40) + '!', [
        { id: 'r1', label: 'Evil', pattern: pat },
      ])
      expect(performance.now() - start).toBeLessThan(50)
      expect(res.rule).toBeUndefined()
    }
  })

  it('rejects generated repeated choices and nested repetitions before matching', async () => {
    const atom = fc.constantFrom('a', '[a-z]', '\\d', '.')
    const repeat = fc.constantFrom('+', '*', '{2,}', '{1,40}')
    await fc.assert(
      fc.property(atom, repeat, fc.integer({ min: 0, max: 8 }), (unit, outer, depth) => {
        const start = performance.now()
        for (const inner of [unit + '|' + unit + unit, unit + '?', unit + '{1,3}', unit + '+']) {
          const pattern = '^' + '('.repeat(depth + 1) + inner + ')'.repeat(depth + 1) + outer + '$'
          expect(validateScanRulePattern(pattern), pattern).toBe(
            'Remove nested quantifiers or alternatives from repeated scan rule groups.',
          )
        }
        expect(performance.now() - start).toBeLessThan(100)
      }),
    )
  })

  it('keeps literal metacharacters and ordinary barcode patterns usable', () => {
    for (const pattern of [
      '^LOT-(?:AB)+$',
      '^([A-Z]+)-(\\d+)$',
      '^([+*?|])+$',
      '^(\\|)+$',
      '^(\\d{2})+$',
    ]) {
      expect(validateScanRulePattern(pattern), pattern).toBeUndefined()
    }
  })

  it('round-trips generated GS1 fields in parenthesized and GS-separated scanner data', async () => {
    const fields = fc.record({
      gtin,
      lot: lotOrSerial,
      serial: lotOrSerial,
      quantity: fc.string({ unit: digits, minLength: 1, maxLength: 8 }),
    })
    await fc.assert(
      fc.property(symbology, fields, fc.boolean(), (prefix, values, trailingGs) => {
        const { gtin: item, lot, serial, quantity } = values
        const ais = { '01': item, '10': lot, '21': serial, '37': quantity }
        const expected = { ais, ...values }
        const human = '(01)' + item + '(10)' + lot + '(37)' + quantity + '(21)' + serial
        const raw = prefix + '01' + item + '10' + lot + '\u001d37' + quantity + '\u001d21' + serial
        expect(parseGs1Barcode(human)).toEqual(expected)
        expect(parseGs1Barcode(raw + (trailingGs ? '\u001d' : ''))).toEqual(expected)
      }),
      { numRuns: 200 },
    )
  })

  it('rejects generated truncated AIs and malformed fields without returning a partial scan', async () => {
    await fc.assert(
      fc.property(
        symbology,
        lotOrSerial,
        gtin,
        fc.integer({ min: 0, max: 13 }),
        (prefix, lot, item, n) => {
          const truncated = item.slice(0, n)
          expect(parseGs1Barcode(prefix + '10' + lot + '\u001d01' + truncated)).toBeUndefined()
          expect(parseGs1Barcode('(10)' + lot + '(01)' + truncated)).toBeUndefined()
          expect(parseGs1Barcode(prefix + '01' + item + '37' + lot + 'X')).toBeUndefined()
        },
      ),
    )
  })

  it('fuzz property: parseGs1Barcode and classifyScannedBarcode never throw on arbitrary strings', async () => {
    const input = fc.oneof(
      fc.string({ maxLength: 300 }),
      fc.string({ unit: 'binary', maxLength: 300 }),
      fc.string({
        unit: fc.constantFrom(...Array.from('()0123456789[]{}*+?\\|\u001d')),
        maxLength: 300,
      }),
    )
    await fc.assert(
      fc.property(input, (raw) => {
        const gs1 = parseGs1Barcode(raw)
        expect(gs1 === undefined || typeof gs1 === 'object').toBe(true)
        const problem = validateScanRulePattern(raw)
        expect(problem === undefined || typeof problem === 'string').toBe(true)
        const classified = classifyScannedBarcode(raw, [
          { id: 'loc', label: 'Location', prefix: 'LOC-', stripPrefix: true },
          { id: 'num', label: 'Numeric', pattern: '^[0-9]{1,20}$' },
        ])
        expect(typeof classified.value).toBe('string')
      }),
      { numRuns: 200 },
    )
  })

  it('fuzz property: sanitizeZplValue always strips ZPL control injection characters', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 100 }), (raw) => {
        const clean = sanitizeZplValue(raw)
        expect(clean).not.toContain('^')
        expect(clean).not.toContain('~')
        expect(clean).not.toContain('\r')
        expect(clean).not.toContain('\n')
      }),
      { numRuns: 200 },
    )
  })
})
