import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  createSecretString,
  isSensitiveFieldKey,
  pseudonymizeIdentifier,
  REDACTED_VALUE,
  redactDiagnosticValue,
  redactInlineSecrets,
} from './redact.ts'
import { extractAisErrorMessage, summarizeReply } from './reply-scan.ts'

describe('M8 / GC-1.1 shared secret redaction boundary', () => {
  it('wraps secret strings opaquely across toString, JSON.stringify, and template coercion', () => {
    const secret = createSecretString('super-secret-value-998877')
    expect(secret.toString()).toBe(REDACTED_VALUE)
    expect(String(secret)).toBe(REDACTED_VALUE)
    expect(JSON.stringify({ token: secret })).toBe(`{"token":"${REDACTED_VALUE}"}`)
    expect(secret.exposeSecret()).toBe('super-secret-value-998877')
  })

  it('redacts Bearer, Basic, JWT, PS_TOKEN, PEM keys, URL creds, query secrets, and provider tokens', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJvcDEifQ.s3cr3tS1gn4tur3'
    const pem = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0B\n-----END PRIVATE KEY-----'
    const raw = [
      `Authorization: Bearer tok_secret_123456`,
      `Cookie: PS_TOKEN=044AAABBBCCC; JSESSIONID=xyz`,
      `URL https://jdebuyer:MyP@ssw0rd!@ais.corp.local/jderest?token=abc12345&password=p1`,
      `JWT ${jwt}`,
      `PAT ghp_1234567890abcdef1234567890`,
      `PEM ${pem}`,
      `JSON {"password":"pw-secret","tokenProjectName":"PRJ_OMW_01"}`,
    ].join('\n')

    const clean = redactInlineSecrets(raw, ['custom-session-canary-777'])
    expect(clean).not.toContain('tok_secret_123456')
    expect(clean).not.toContain('044AAABBBCCC')
    expect(clean).not.toContain('MyP@ssw0rd!')
    expect(clean).not.toContain('abc12345')
    expect(clean).not.toContain(jwt)
    expect(clean).not.toContain('ghp_1234567890abcdef1234567890')
    expect(clean).not.toContain('MIIEvQIBADANBgkqhkiG9w0B')
    expect(clean).not.toContain('pw-secret')
    expect(clean).toContain('PRJ_OMW_01')
    expect(redactInlineSecrets(clean)).toBe(clean)
  })

  it.each([
    ['password="hunter2abc"', 'password="[REDACTED]"'],
    ["password='hunter2abc'", "password='[REDACTED]'"],
    ['password=abc,token="secret"', 'password=[REDACTED],token="[REDACTED]"'],
    ['password=abc,def,ghi user=JDE', 'password=[REDACTED] user=JDE'],
    ['"password=abc,def"', '"password=[REDACTED]"'],
  ])('scrubs the entire assignment in %s', (input, expected) => {
    expect(redactInlineSecrets(input)).toBe(expected)
    expect(redactInlineSecrets(expected)).toBe(expected)
  })

  it.each([
    ['Authorization', 'Bearer secret123'],
    ['jde-AIS-Auth', 'tok123'],
    ['Cookie', 'PS_TOKEN=abc'],
  ])('redacts the whole serialized %s header value', (name, value) => {
    const headers = (secret: string) =>
      JSON.stringify([
        { name, value: secret },
        { name: 'Accept', value: 'json' },
      ])
    expect(redactInlineSecrets(headers(value))).toBe(headers(REDACTED_VALUE))
  })

  it('scans 250 KiB of unmatched PEM starts in under 250 ms and still scrubs complete keys', () => {
    const marker = '-----BEGIN PRIVATE KEY-----'
    const text = marker.repeat(Math.ceil((250 * 1024) / marker.length))
    const start = performance.now()
    const clean = redactInlineSecrets(text)
    const elapsed = performance.now() - start
    expect(clean).toBe(text)
    expect(elapsed).toBeLessThan(250)
    const key = marker + 'hidden-----END PRIVATE KEY-----'
    expect(redactInlineSecrets(key + ' safe ' + key)).toBe('[REDACTED] safe [REDACTED]')
  })

  it('preserves operational JDE errors and safe OMW field names', () => {
    expect(isSensitiveFieldKey('tokenProjectName')).toBe(false)
    expect(isSensitiveFieldKey('password')).toBe(true)
    expect(isSensitiveFieldKey('apiKey')).toBe(true)
    expect(isSensitiveFieldKey('psToken')).toBe(true)
    expect(redactInlineSecrets('Error 032E: Branch Plant Invalid on /dataservice.ais')).toBe(
      'Error 032E: Branch Plant Invalid on /dataservice.ais',
    )
    expect(redactInlineSecrets('Session token: expired')).toBe('Session token: expired')
  })

  it('scrubs inline secrets in extractAisErrorMessage and summarizeReply', () => {
    const reply = {
      jde__status: 'ERROR',
      message: 'Failed auth with Bearer live_secret_token_999 and PS_TOKEN=044XYZ999',
      nested: { apiKey: 'secret-key-123', info: 'ok' },
    }
    const msg = extractAisErrorMessage(reply)
    expect(msg).toBeDefined()
    expect(msg).not.toContain('live_secret_token_999')
    expect(msg).not.toContain('044XYZ999')

    const summary = summarizeReply(reply)
    expect(summary).not.toContain('live_secret_token_999')
    expect(summary).not.toContain('044XYZ999')
    expect(summary).not.toContain('secret-key-123')
  })

  it('redacts sensitive keys and { name, value } AIS input tuples recursively', () => {
    const input = {
      branch: '30',
      password: 'plain-password',
      inputs: [
        { name: 'BranchPlant', value: '30' },
        { name: 'clientSecret', value: 'sec-999' },
      ],
    }
    const safe = redactDiagnosticValue(input) as Record<string, unknown>
    expect(safe['branch']).toBe('30')
    expect(safe['password']).toBe(REDACTED_VALUE)
    expect(safe['inputs']).toEqual([
      { name: 'BranchPlant', value: '30' },
      { name: 'clientSecret', value: REDACTED_VALUE },
    ])
  })

  it('produces stable keyed pseudonyms distinct from raw identifiers', () => {
    const a1 = pseudonymizeIdentifier('TC52-SN-00142', 'salt-v1', 'dev')
    const a2 = pseudonymizeIdentifier('TC52-SN-00142', 'salt-v1', 'dev')
    const b = pseudonymizeIdentifier('TC52-SN-00143', 'salt-v1', 'dev')
    expect(a1).toBe(a2)
    expect(a1).not.toBe(b)
    expect(a1).toMatch(/^dev-[0-9a-f]{16}$/)
    expect(a1).not.toContain('TC52')
  })

  it('satisfies value-independence (noninterference) and idempotence under fast-check', async () => {
    const tokenArb = fc.stringMatching(/^[A-Za-z0-9_-]{12,32}$/).filter((s) => s !== REDACTED_VALUE)
    await fc.assert(
      fc.property(tokenArb, tokenArb, (secretA, secretB) => {
        const makeText = (s: string) =>
          `HTTP 500 Authorization: Bearer ${s}; PS_TOKEN=${s}; https://u:${s}@ais.internal/jderest?token=${s}`
        const outA = redactInlineSecrets(makeText(secretA), [secretA])
        const outB = redactInlineSecrets(makeText(secretB), [secretB])
        expect(outA).toBe(outB)
        expect(outA).not.toContain(secretA)
        expect(redactInlineSecrets(outA)).toBe(outA)
      }),
      { numRuns: 50 },
    )
  })
})
