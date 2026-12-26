import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import { classifyScannedBarcode, parseGs1Barcode, validateScanRulePattern } from './scan.ts'
import { sanitizeZplValue } from './zpl.ts'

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

  it('fuzz property: parseGs1Barcode and classifyScannedBarcode never throw on arbitrary strings', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 300 }), (raw) => {
        const gs1 = parseGs1Barcode(raw)
        expect(gs1 === undefined || typeof gs1 === 'object').toBe(true)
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
