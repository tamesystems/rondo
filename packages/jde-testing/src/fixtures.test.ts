import {
  classifyMutationOutcome,
  classifyReply,
  extractJdeGridRows,
  isCompleteEnvelope,
  isMutationAck,
} from '@tamesystems/jde-wire'
import { describe, expect, it } from 'vite-plus/test'

import {
  buildCapturedFixture,
  classifyFixtureReply,
  fixtureFilename,
  sanitizeCapturedPayload,
  SYNTHETIC_JDE_FIXTURES,
  validateFixtureEnvelope,
} from './index.ts'

describe('SYNTHETIC_JDE_FIXTURES parity with @tamesystems/jde-wire', () => {
  it('matches classifyFixtureReply, classifyReply, and classifyMutationOutcome across all 9 scenarios', () => {
    const entries = Object.values(SYNTHETIC_JDE_FIXTURES)
    expect(entries).toHaveLength(9)

    for (const fixture of entries) {
      const classified = classifyFixtureReply({
        response: fixture.response,
        status: fixture.status,
      })
      expect(classified.outcome, `${fixture.id} outcome`).toBe(fixture.expectedOutcome)
      expect(classified.replyStatus, `${fixture.id} replyStatus`).toBe(fixture.expectedReplyStatus)

      if (fixture.status < 400) {
        const directMutation = classifyMutationOutcome(fixture.response)
        const directReply = classifyReply(fixture.response)
        expect(directMutation.outcome, `${fixture.id} direct outcome`).toBe(fixture.expectedOutcome)
        expect(directReply.status, `${fixture.id} direct replyStatus`).toBe(
          fixture.expectedReplyStatus,
        )
      }
    }
  })

  it('enforces positive-evidence and truncation invariants on edge fixtures', () => {
    expect(isMutationAck(SYNTHETIC_JDE_FIXTURES.cleanSuccess.response)).toBe(true)
    expect(isMutationAck(SYNTHETIC_JDE_FIXTURES.formAck.response)).toBe(true)
    expect(isMutationAck(SYNTHETIC_JDE_FIXTURES.emptyAmbiguous.response)).toBe(false)
    expect(isMutationAck(SYNTHETIC_JDE_FIXTURES.malformedSiblingForm.response)).toBe(false)
    expect(isCompleteEnvelope(SYNTHETIC_JDE_FIXTURES.malformedSiblingForm.response)).toBe(false)

    expect(() =>
      extractJdeGridRows(SYNTHETIC_JDE_FIXTURES.truncatedMoreRecords.response, [
        'ServiceRequest1',
        'fs_DATABROWSE_F41021',
      ]),
    ).toThrow(/moreRecords/i)

    expect(() =>
      extractJdeGridRows(SYNTHETIC_JDE_FIXTURES.summaryRecordsMismatch.response, [
        'ServiceRequest1',
        'fs_DATABROWSE_F41021',
      ]),
    ).toThrow(/summary\.records/i)
  })
})

describe('sanitizeCapturedPayload', () => {
  it('deterministically strips tokens, passwords, PS_TOKEN, JWTs, cookies, emails, auth headers, and private origins', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signatureTokenValue'
    const raw = {
      jde__status: 'SUCCESS',
      token: 'secret-ais-token',
      PS_TOKEN: 'ps-secret-value',
      password: 'super-secret-password',
      Cookie: 'JSESSIONID=abc123; PS_TOKEN=xyz',
      Authorization: `Bearer ${jwt}`,
      userInfo: {
        username: 'jdoe',
        addressNumber: 987654,
        email: 'jdoe@corp.internal',
        jasHost: 'jas-prod-01.corp.internal',
      },
      inputs: [
        { name: 'Password', value: 'hunter2' },
        { name: 'Employee_ID', value: 12345 },
        { name: 'BranchPlant', value: '30' },
      ],
      debugNote: `Called https://ais-prod.corp.internal/jderest/v2/tokenrequest?token=abc&ps_token=def with Bearer ${jwt} PS_TOKEN=rawps Cookie: sid=999 Authorization: Basic dXNlcjpwYXNz contact ops@corp.internal user_id=jdoe`,
    }

    const cleaned = sanitizeCapturedPayload(raw) as Record<string, unknown>
    const serialized = JSON.stringify(cleaned)

    expect(cleaned['jde__status']).toBe('SUCCESS')
    expect(cleaned['token']).toBe('[REDACTED]')
    expect(cleaned['PS_TOKEN']).toBe('[REDACTED]')
    expect(cleaned['password']).toBe('[REDACTED]')
    expect(cleaned['Cookie']).toBe('[REDACTED]')
    expect(cleaned['Authorization']).toBe('[REDACTED]')
    expect((cleaned['userInfo'] as Record<string, unknown>)['addressNumber']).toBe(0)
    expect((cleaned['userInfo'] as Record<string, unknown>)['username']).toBe('[REDACTED]')
    expect((cleaned['userInfo'] as Record<string, unknown>)['email']).toBe('[REDACTED]')
    expect((cleaned['userInfo'] as Record<string, unknown>)['jasHost']).toBe('[REDACTED]')

    const inputs = cleaned['inputs'] as { name: string; value: unknown }[]
    expect(inputs[0]?.value).toBe('[REDACTED]')
    expect(inputs[1]?.value).toBe(0)
    expect(inputs[2]?.value).toBe('30')

    expect(serialized).not.toContain('secret-ais-token')
    expect(serialized).not.toContain('ps-secret-value')
    expect(serialized).not.toContain('super-secret-password')
    expect(serialized).not.toContain('JSESSIONID')
    expect(serialized).not.toContain(jwt)
    expect(serialized).not.toContain('jdoe@corp.internal')
    expect(serialized).not.toContain('ops@corp.internal')
    expect(serialized).not.toContain('ais-prod.corp.internal')
    expect(serialized).not.toContain('rawps')
    expect(serialized).not.toContain('dXNlcjpwYXNz')
    expect(serialized).toContain('https://ais.example.com')

    // Deterministic output across repeated runs
    expect(sanitizeCapturedPayload(raw)).toEqual(cleaned)
  })

  it('handles circular references safely without throwing', () => {
    const cyclic: Record<string, unknown> = { status: 'SUCCESS' }
    cyclic['self'] = cyclic
    const cleaned = sanitizeCapturedPayload(cyclic) as Record<string, unknown>
    expect(cleaned['self']).toBe('[Circular]')
  })
})

describe('validateFixtureEnvelope, buildCapturedFixture, and fixtureFilename', () => {
  it('builds, validates, and names a captured fixture envelope', () => {
    const fixture = buildCapturedFixture({
      page: 'inventory-adjust',
      orchestration: 'DEMO_ORCH_ADJUST',
      environment: 'SYNTHETIC',
      kind: 'mutation',
      status: 200,
      capturedAt: '2026-12-13T10:00:00.000Z',
      response: {
        jde__status: 'SUCCESS',
        token: 'should-not-leak',
      },
    })

    expect(fixture.expected).toBe('confirmed')
    expect(fixture.expectedReplyStatus).toBe('ok')
    expect((fixture.response as Record<string, unknown>)['token']).toBe('[REDACTED]')
    expect(fixtureFilename(fixture)).toBe(
      'inventory-adjust--demo-orch-adjust--mutation--confirmed.json',
    )

    const validation = validateFixtureEnvelope(fixture)
    expect(validation.valid).toBe(true)
    if (validation.valid) {
      expect(validation.fixture).toEqual(fixture)
    }
  })

  it('rejects malformed envelopes with actionable error messages', () => {
    const notObj = validateFixtureEnvelope('invalid')
    expect(notObj.valid).toBe(false)

    const missingFields = validateFixtureEnvelope({
      page: '',
      orchestration: 'ORCH',
      kind: 'bad-kind',
      expected: 'unknown',
      status: 999,
      capturedAt: 'not-a-date',
      environment: 'NOPE',
    })
    expect(missingFields.valid).toBe(false)
    if (!missingFields.valid) {
      expect(missingFields.errors.length).toBeGreaterThanOrEqual(6)
    }
  })

  it('classifies HTTP 444, 4xx, and 5xx transport statuses conservatively', () => {
    expect(classifyFixtureReply({ status: 444, response: {} })).toMatchObject({
      outcome: 'uncertain',
      replyStatus: 'expired',
    })
    expect(
      classifyFixtureReply({ status: 503, response: { jde__status: 'SUCCESS' } }),
    ).toMatchObject({
      outcome: 'uncertain',
      replyStatus: 'error',
    })
    expect(
      classifyFixtureReply({ status: 400, response: { message: 'Bad request' } }),
    ).toMatchObject({
      outcome: 'rejected',
      replyStatus: 'error',
    })
  })
})
