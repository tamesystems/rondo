import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import { sanitizeCapturedPayload } from './sanitize.ts'

describe('Wave GC-8.2 @tamesystems/jde-testing sanitizer fast-check properties', () => {
  const tokenArb = fc
    .stringMatching(/^[A-Za-z0-9_-]{8,24}$/)
    .filter((s) => s !== 'REDACTED' && !s.includes('ais.example.com'))

  it('always redacts sensitive keys, Bearer/Basic tokens, JWTs, emails, and private URLs across nested payloads', async () => {
    await fc.assert(
      fc.property(tokenArb, tokenArb, tokenArb, (secretTok, jwtSig, hostLabel) => {
        const jwt = `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.${jwtSig}`
        const email = `ops.${secretTok.toLowerCase()}@corp-${hostLabel.toLowerCase()}.internal`
        const privateUrl = `https://ais-${hostLabel.toLowerCase()}.internal:9201/jderest/v2/tokenrequest?token=${secretTok}`
        const payload = {
          password: secretTok,
          authHeader: `Bearer ${secretTok}`,
          jwtText: `header ${jwt} tail`,
          contact: email,
          endpoint: privateUrl,
          nested: [
            { name: 'PS_TOKEN', value: secretTok },
            { note: `Cookie: JSESSIONID=${secretTok}` },
          ],
        }
        const clean = sanitizeCapturedPayload(payload)
        const json = JSON.stringify(clean)
        expect(json).not.toContain(secretTok)
        expect(json).not.toContain(jwtSig)
        expect(json).not.toContain(`ais-${hostLabel.toLowerCase()}.internal`)
        expect(json).not.toContain(email)
      }),
      { numRuns: 150 },
    )
  })

  it('is strictly idempotent on arbitrary JSON-like structures', async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        const once = sanitizeCapturedPayload(value)
        const twice = sanitizeCapturedPayload(once)
        expect(twice).toEqual(once)
      }),
      { numRuns: 200 },
    )
  })
})
