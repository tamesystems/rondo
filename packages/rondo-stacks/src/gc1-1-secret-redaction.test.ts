import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import { classifyJdeOutcome, classifyThrown } from './classify.ts'
import { summarizeInputs } from './session-helpers.ts'
import type { StackSpec } from './spec.ts'
import { buildSupportBundle } from './support-bundle.ts'

const SAMPLE_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'm8-redaction-test', title: 'M8 Redaction Check' },
  initialState: {},
  initialCard: 'main',
  orchestrations: {},
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}

describe('M8 / GC-1.1 support bundle, inputs summary, and error classification redaction', () => {
  it('redacts echoed Bearer tokens, PS_TOKEN, passwords, JWTs, and knownSecrets from support bundles', () => {
    const secretJwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJqaG5kb2UifQ.sig_secret_payload_12345'
    const sessionSecret = '044JDE_LIVE_SESSION_TOKEN_CANARY'
    const bundle = buildSupportBundle({
      spec: SAMPLE_SPEC,
      user: { userId: 'JDEBA', environment: 'JDV920' },
      activeCardId: 'main',
      activity: [
        {
          id: 1,
          timestamp: '2026-12-26T12:00:00.000Z',
          orchestration: 'ORCH_POST',
          label: 'Post',
          mode: 'mutation',
          status: 'failure',
          durationMs: 18,
          inputsSummary: summarizeInputs({
            branch: '30',
            password: 'my-secret-password',
            token: sessionSecret,
          }),
          message: `AIS echoed Authorization: Bearer ${sessionSecret} and jwt=${secretJwt}`,
        },
      ],
      notice: {
        status: 'failure',
        headline: 'Request failed',
        guidance: `Check credentials; PS_TOKEN=${sessionSecret}`,
        technicalDetail: `HTTP 500 {"token":"${sessionSecret}","apiKey":"sk-secret1234567890abcdef"}`,
      },
      activeFilters: {
        __qbe_orders: { F4201_MCU: '30', password: 'filter-password-secret' },
        apiKey: 'filter-key-secret',
      },
      timestamp: '2026-12-26T12:00:01.000Z',
      knownSecrets: [sessionSecret],
    })

    expect(bundle).not.toContain(sessionSecret)
    expect(bundle).not.toContain(secretJwt)
    expect(bundle).not.toContain('my-secret-password')
    expect(bundle).not.toContain('sk-secret1234567890abcdef')
    expect(bundle).not.toContain('filter-password-secret')
    expect(bundle).not.toContain('filter-key-secret')
    expect(bundle).toContain('JDV920')
    expect(bundle).toContain('F4201_MCU')
    expect(bundle).toContain('[REDACTED]')
  })

  it('satisfies value-independence canary oracle for buildSupportBundle', async () => {
    const secretArb = fc.stringMatching(/^[A-Za-z0-9_-]{12,28}$/)
    await fc.assert(
      fc.property(secretArb, secretArb, (secretA, secretB) => {
        const makeBundle = (secret: string) =>
          buildSupportBundle({
            spec: SAMPLE_SPEC,
            user: { userId: 'JDEBA', environment: 'JDV920' },
            activeCardId: 'main',
            activity: [
              {
                id: 1,
                timestamp: '2026-12-26T12:00:00.000Z',
                orchestration: 'ORCH_TEST',
                label: 'Test',
                mode: 'query',
                status: 'failure',
                durationMs: 5,
                inputsSummary: summarizeInputs({ password: secret, branch: '30' }),
                message: `Bearer ${secret} PS_TOKEN=${secret}`,
              },
            ],
            notice: {
              status: 'failure',
              headline: 'Failed',
              guidance: `Upstream echoed token=${secret}`,
              technicalDetail: `Authorization: Bearer ${secret}`,
            },
            activeFilters: { password: secret, branch: '30' },
            timestamp: '2026-12-26T12:00:00.000Z',
            knownSecrets: [secret],
          })

        const outA = makeBundle(secretA)
        const outB = makeBundle(secretB)
        expect(outA).toBe(outB)
        expect(outA).not.toContain(secretA)
      }),
      { numRuns: 30 },
    )
  })

  it('scrubs secrets from classifyJdeOutcome.rawBody and classifyThrown.message', () => {
    const outcome = classifyJdeOutcome({
      jde__status: 'ERROR',
      message: 'Failed with Bearer secret_bearer_987654',
      token: '044_secret_token_xyz',
    })
    expect(outcome.rawBody).not.toContain('secret_bearer_987654')
    expect(outcome.rawBody).not.toContain('044_secret_token_xyz')
    expect(outcome.message).not.toContain('secret_bearer_987654')

    const thrown = classifyThrown(
      new Error('HTTP 500 Authorization: Bearer thrown_secret_token_12345'),
    )
    expect(thrown.message).not.toContain('thrown_secret_token_12345')
  })
})
