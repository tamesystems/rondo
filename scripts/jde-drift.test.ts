import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import { buildCapturedFixture, fixtureFilename, sanitizeJdePayload } from './capture-jde-fixture.ts'
import { auditCapturedFixtures } from './check-jde-drift.ts'

describe('sanitizeJdePayload', () => {
  it('redacts sensitive fields, AIS name/value tuples, and inline tokens/emails', () => {
    const cleaned = sanitizeJdePayload({
      jde__status: 'SUCCESS',
      userId: '004219',
      addressNumber: 123456,
      inputs: [
        { name: 'Employee_ID', value: '004219' },
        { name: 'Item', value: 'CYL-100' },
      ],
      note: 'Sent to operator@example.com with Bearer secret.token.value',
      jasHost: 'internal-jde.corp.local',
      links: [
        {
          rel: 'next',
          href: 'https://internal-jde.corp.local:7077/jderest/v2/dataservice/next?stackId=1&token=secretTok&deviceName=mydev',
        },
      ],
    })
    expect(cleaned).toEqual({
      jde__status: 'SUCCESS',
      userId: '[REDACTED]',
      addressNumber: 0,
      inputs: [
        { name: 'Employee_ID', value: '[REDACTED]' },
        { name: 'Item', value: 'CYL-100' },
      ],
      note: 'Sent to [REDACTED] with [REDACTED]',
      jasHost: '[REDACTED]',
      links: [
        {
          rel: 'next',
          href: 'https://ais.example.com/jderest/v2/dataservice/next?stackId=1&token=[REDACTED]&deviceName=[REDACTED]',
        },
      ],
    })
  })
})

describe('auditCapturedFixtures', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  const makeDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'e1-jde-captures-'))
    dirs.push(dir)
    return dir
  }

  it('passes with 0 captures by default and enforces minCaptures when requested', () => {
    const dir = makeDir()
    expect(auditCapturedFixtures(dir)).toEqual({ checked: 0, failures: [] })
    expect(auditCapturedFixtures(dir, { minCaptures: 1 }).failures).toHaveLength(1)
  })

  it('verifies captured replies and flags contract drift or duplicates', () => {
    const dir = makeDir()
    const ok = buildCapturedFixture({
      page: 'stacks',
      orchestration: 'ORCH_TEST',
      environment: 'JDV920',
      response: { jde__status: 'SUCCESS' },
      capturedAt: '2026-12-10T12:00:00Z',
    })
    writeFileSync(join(dir, fixtureFilename(ok)), JSON.stringify(ok))
    expect(auditCapturedFixtures(dir)).toEqual({ checked: 1, failures: [] })

    const drifted = { ...ok, expected: 'failure' }
    writeFileSync(join(dir, 'drifted.json'), JSON.stringify(drifted))
    const result = auditCapturedFixtures(dir)
    expect(result.failures).toEqual([
      'drifted.json: JDE contract drift (expected failure, got success)',
    ])
  })
})
