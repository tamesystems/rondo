import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  parseCapabilitiesResponse,
  parseDiscoverResponse,
} from '../packages/jde-ais/src/discover.ts'
import { classifyReply } from '../packages/jde-wire/src/index.ts'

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
      rid: '6996c2e59ebaa36f',
      fullGridId: '58',
      'User ID [F00941]': 'JDE',
      'Work Stn ID [F00941]': 'DENAA010F',
      links: [
        {
          rel: 'next',
          href: 'https://internal-jde.corp.local:7077/jderest/v2/dataservice/next?stackId=1&rid=abc123&token=secretTok&deviceName=mydev',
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
      rid: '[REDACTED]',
      fullGridId: '58',
      'User ID [F00941]': '[REDACTED]',
      'Work Stn ID [F00941]': '[REDACTED]',
      links: [
        {
          rel: 'next',
          href: 'https://ais.example.com/jderest/v2/dataservice/next?stackId=1&rid=[REDACTED]&token=[REDACTED]&deviceName=[REDACTED]',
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

  it('fails closed with 0 captures (no evidence) unless --allow-empty is explicit', () => {
    const dir = makeDir()
    const empty = auditCapturedFixtures(dir)
    expect(empty.checked).toBe(0)
    expect(empty.failures).toHaveLength(1)
    expect(empty.failures[0]).toMatch(/no evidence/i)

    expect(auditCapturedFixtures(dir, { allowEmpty: true })).toEqual({ checked: 0, failures: [] })
    expect(auditCapturedFixtures(dir, { minCaptures: 1 }).failures).toHaveLength(1)
    expect(auditCapturedFixtures(dir, { minCaptures: 1, allowEmpty: true }).failures).toHaveLength(
      1,
    )

    const script = resolve(import.meta.dirname, 'check-jde-drift.ts')
    const failed = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' })
    expect(failed.status).toBe(1)
    expect(failed.stderr).toMatch(/no evidence/i)

    const allowed = spawnSync(process.execPath, [script, '--allow-empty', dir], {
      encoding: 'utf8',
    })
    expect(allowed.status).toBe(0)
    expect(allowed.stdout).toMatch(/--allow-empty|no evidence/i)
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

describe('live Tools 9.2.26.2 ecosystem drift fixtures', () => {
  const fixturesDir = resolve(import.meta.dirname, '..', 'fixtures', 'jde')

  it('audits all checked-in fixtures with zero drift and zero leaked hostnames or tokens', () => {
    const result = auditCapturedFixtures(fixturesDir, { minCaptures: 21 })
    expect(result.failures).toEqual([])
    expect(result.checked).toBeGreaterThanOrEqual(21)

    const forbidden = /oraclevcn|jde-vnic|localhost|eyJ[A-Za-z0-9_-]{10,}/i
    for (const file of readdirSync(fixturesDir)) {
      if (!file.endsWith('.json')) {
        continue
      }
      const text = readFileSync(join(fixturesDir, file), 'utf8')
      expect(forbidden.test(text), `Unexpected unredacted host/token in ${file}`).toBe(false)
    }
  })

  it('parses live Tools 9.2.26.2 /discover, /defaultconfig, and Jackson error replies via ecosystem packages', () => {
    const discoverFixture = JSON.parse(
      readFileSync(join(fixturesDir, 'stacks--ais-discover-live--ordinary--success.json'), 'utf8'),
    ) as { response: unknown }
    const discovered = parseDiscoverResponse(discoverFixture.response)
    expect(discovered.length).toBeGreaterThanOrEqual(2)
    expect(discovered[0]?.name).toBe('Automated Package Build')
    expect(discovered[0]?.inputs.length).toBeGreaterThan(0)

    const configFixture = JSON.parse(
      readFileSync(
        join(fixturesDir, 'stacks--ais-defaultconfig-live--ordinary--success.json'),
        'utf8',
      ),
    ) as { response: unknown }
    const caps = parseCapabilitiesResponse(configFixture.response)
    expect(caps.capabilities.length).toBeGreaterThan(0)
    expect(caps.capabilities.includes('grid')).toBe(true)

    const badStepFixture = JSON.parse(
      readFileSync(
        join(fixturesDir, 'orchestrator--studio-invalid-step-type-live--ordinary--unknown.json'),
        'utf8',
      ),
    ) as { response: unknown }
    const classified = classifyReply(badStepFixture.response)
    expect(classified.status).toBe('error')
    expect(classified.message).toContain('OrchestrationStep')
  })
})
