import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  buildCapturedFixture,
  CAPTURE_ENVIRONMENTS,
  CAPTURE_KINDS,
  sanitizeCapturedPayload,
  validateFixtureEnvelope,
} from './sanitize.ts'

const SENSITIVE_KEYS = [
  'password',
  'passwd',
  'secret',
  'ps_token',
  'token',
  'authorization',
  'cookie',
  'set-cookie',
  'apiKey',
  'credential',
  'privateKey',
  'userName',
  'userId',
  'workstnId',
  'workstation',
  'workstationId',
  'clockNo',
  'clockNum',
  'clockNumber',
  'employee',
  'employeeId',
  'employeeNumber',
  'employeeNum',
  'empId',
  'email',
  'deviceName',
  'addressNumber',
  'abNumber',
  'AN8',
  'ssn',
  'alph',
  'torg',
  'user',
  'upmj',
  'jasHost',
  'defaultJasServer',
  'hostname',
  'serverHost',
  'exeHost',
  'RID',
  'JOBN',
] as const

const tokenArb = fc
  .stringMatching(/^[A-Za-z0-9_-]{8,24}$/)
  .filter((s) => !s.includes('REDACTED') && !s.includes('ais'))

const labelArb = fc.stringMatching(/^[a-z][a-z0-9-]{1,9}[a-z0-9]$/)

interface IdentifierBundle {
  readonly keySecret: string
  readonly local: string
  readonly domain: string
  readonly urlHost: string
  readonly urlToken: string
  readonly apiKeyToken: string
  readonly hostname: string
  readonly bearerToken: string
  readonly psToken: string
  readonly tokenText: string
  readonly jwtHeader: string
  readonly jwtPayload: string
  readonly jwtSignature: string
  readonly cookieOne: string
  readonly cookieTwo: string
  readonly tupleSecret: string
}

const bundleArb: fc.Arbitrary<IdentifierBundle> = fc
  .tuple(
    tokenArb,
    labelArb,
    labelArb,
    tokenArb,
    tokenArb,
    tokenArb,
    labelArb,
    tokenArb,
    tokenArb,
    tokenArb,
    tokenArb,
    tokenArb,
    tokenArb,
    tokenArb,
    tokenArb,
    tokenArb,
  )
  .map(
    ([
      keySecret,
      local,
      domain,
      urlNode,
      urlToken,
      apiKeyToken,
      hostLabel,
      bearerToken,
      psToken,
      tokenText,
      jwtHeader,
      jwtPayload,
      jwtSignature,
      cookieOne,
      cookieTwo,
      tupleSecret,
    ]) => ({
      keySecret,
      local,
      domain,
      urlHost: `ais-node-${urlNode}.corp-${domain}.internal`,
      urlToken,
      apiKeyToken,
      hostname: `jas-${hostLabel}.${domain}.customer.internal`,
      bearerToken,
      psToken,
      tokenText,
      jwtHeader,
      jwtPayload,
      jwtSignature,
      cookieOne,
      cookieTwo,
      tupleSecret,
    }),
  )

function buildIdentifiersPayload(bundle: IdentifierBundle): Record<string, unknown> {
  const sensitiveFields: Record<string, unknown> = {}
  for (const key of SENSITIVE_KEYS) {
    sensitiveFields[key] = bundle.keySecret
  }
  const jwt = `eyJ${bundle.jwtHeader}.${bundle.jwtPayload}.${bundle.jwtSignature}`
  const url = `https://${bundle.urlHost}:9201/jderest/v2/tokenrequest?token=${bundle.urlToken}&api_key=${bundle.apiKeyToken}`
  const email = `${bundle.local}.ops@${bundle.domain}.customer.test`
  const cookie = `Cookie: JSESSIONID=${bundle.cookieOne}; SESSION=${bundle.cookieTwo}`
  const text = [
    `contact ${email}`,
    `url ${url}`,
    `host ${bundle.hostname}`,
    `auth Bearer ${bundle.bearerToken}`,
    `PS_TOKEN=${bundle.psToken}`,
    `token=${bundle.tokenText}`,
    `api_key=${bundle.apiKeyToken}`,
    `jwt ${jwt}`,
    cookie,
  ].join(' ')
  return {
    ...sensitiveFields,
    jde__status: 'SUCCESS',
    note: text,
    nested: {
      session: {
        header: `Authorization: Bearer ${bundle.bearerToken}`,
        endpoint: url,
        contact: email,
        host: bundle.hostname,
        jwtText: `issued ${jwt} for operator`,
        cookie,
      },
      tuples: [
        { name: 'Password', value: bundle.tupleSecret },
        { name: 'PS_TOKEN', value: bundle.tupleSecret },
        { name: 'BranchPlant', value: '30' },
      ],
      list: [`token=${bundle.keySecret}`, email, bundle.hostname, url],
    },
  }
}

function rawIdentifierValues(bundle: IdentifierBundle): readonly string[] {
  const jwt = `eyJ${bundle.jwtHeader}.${bundle.jwtPayload}.${bundle.jwtSignature}`
  return [
    bundle.keySecret,
    bundle.urlHost,
    bundle.urlToken,
    bundle.apiKeyToken,
    bundle.hostname,
    bundle.bearerToken,
    bundle.psToken,
    bundle.tokenText,
    bundle.jwtHeader,
    bundle.jwtPayload,
    bundle.jwtSignature,
    jwt,
    bundle.cookieOne,
    bundle.cookieTwo,
    bundle.tupleSecret,
    `${bundle.local}.ops@${bundle.domain}.customer.test`,
  ]
}

function expectNoRawValues(output: unknown, bundle: IdentifierBundle): void {
  const serialized = JSON.stringify(output)
  for (const raw of rawIdentifierValues(bundle)) {
    expect(serialized, `raw identifier ${raw} survived sanitization`).not.toContain(raw)
  }
}

describe('Wave GC-8.2 @tamesystems/jde-testing sanitizer fast-check properties', () => {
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

  it('redacts every SENSITIVE_KEY_RE key pattern and arbitrary customer identifiers with value-invariant output', async () => {
    await fc.assert(
      fc.property(bundleArb, bundleArb, (first, second) => {
        const payload = buildIdentifiersPayload(first)
        const clean = sanitizeCapturedPayload(payload) as Record<string, unknown>
        expectNoRawValues(clean, first)
        for (const key of SENSITIVE_KEYS) {
          expect(clean[key], `key ${key} was not redacted`).toBe('[REDACTED]')
        }
        const nested = clean['nested'] as Record<string, unknown>
        const tuples = nested['tuples'] as { name: string; value: unknown }[]
        expect(tuples[0]?.value).toBe('[REDACTED]')
        expect(tuples[1]?.value).toBe('[REDACTED]')
        expect(tuples[2]?.value).toBe('30')
        expect(clean['jde__status']).toBe('SUCCESS')
        expect(sanitizeCapturedPayload(clean)).toEqual(clean)

        const otherClean = sanitizeCapturedPayload(buildIdentifiersPayload(second))
        expect(otherClean).toEqual(clean)
      }),
      { numRuns: 120, seed: 20261229 },
    )
  })

  it('redacts private URL origins that merely start with the allowed example hostname', () => {
    const clean = sanitizeCapturedPayload({
      endpoint: 'https://ais.example.com.customer.internal:9201/jderest/v2/tokenrequest',
    }) as Record<string, unknown>
    expect(JSON.stringify(clean)).not.toContain('customer.internal')
    expect(JSON.stringify(clean)).toContain('https://ais.example.com')
    expect(sanitizeCapturedPayload(clean)).toEqual(clean)
  })

  it('builds and validates fixtures whose responses never retain raw secrets or customer identifiers', async () => {
    await fc.assert(
      fc.property(
        bundleArb,
        fc.constantFrom(...CAPTURE_ENVIRONMENTS),
        fc.constantFrom(...CAPTURE_KINDS),
        fc.integer({ min: 100, max: 599 }),
        (bundle, environment, kind, status) => {
          const response = buildIdentifiersPayload(bundle)
          const fixture = buildCapturedFixture({
            page: 'customer-orders',
            orchestration: 'ORCH_ORDERS',
            environment,
            kind,
            status,
            capturedAt: '2026-12-29T10:00:00.000Z',
            response,
          })
          expectNoRawValues(fixture, bundle)
          expect(fixture.response).toEqual(sanitizeCapturedPayload(response))
          const validation = validateFixtureEnvelope(fixture)
          expect(validation.valid).toBe(true)
          if (validation.valid) {
            expect(validation.fixture).toEqual(fixture)
          }
        },
      ),
      { numRuns: 120, seed: 20261229 },
    )
  })

  it('never throws when validating arbitrary payloads and rejects malformed envelopes with error strings', async () => {
    await fc.assert(
      fc.property(fc.jsonValue({ maxDepth: 4 }), (raw) => {
        let result: ReturnType<typeof validateFixtureEnvelope> | undefined
        expect(() => {
          result = validateFixtureEnvelope(raw)
        }).not.toThrow()
        expect(result).toBeDefined()
        if (result === undefined) {
          return
        }
        if (result.valid) {
          expect(typeof result.fixture.page).toBe('string')
          expect(typeof result.fixture.orchestration).toBe('string')
          expect(typeof result.fixture.status).toBe('number')
          expect(Number.isInteger(result.fixture.status)).toBe(true)
          expect(['confirmed', 'rejected', 'uncertain']).toContain(result.fixture.expected)
          expect(Object.hasOwn(result.fixture, 'response')).toBe(true)
        } else {
          expect(result.errors.length).toBeGreaterThan(0)
          for (const error of result.errors) {
            expect(typeof error).toBe('string')
          }
        }
      }),
      { numRuns: 250, seed: 20261229 },
    )
  })
})
