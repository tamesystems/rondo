import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import { runFixtureCli } from './cli.ts'
import { SYNTHETIC_JDE_FIXTURES } from './index.ts'
import { auditFixtureDirectory, captureJdeFixtureFile } from './node.ts'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jde-testing-node-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('captureJdeFixtureFile & auditFixtureDirectory', () => {
  it('sanitizes, writes, and audits a directory of captured fixtures cleanly', () => {
    const dir = makeTempDir()
    const rawFile = join(dir, 'raw-reply.json')
    const outDir = join(dir, 'fixtures')

    writeFileSync(
      rawFile,
      JSON.stringify({
        jde__status: 'SUCCESS',
        token: 'secret-token-value',
        userInfo: { username: 'jdoe', email: 'jdoe@corp.internal' },
        documentNumber: '100099',
      }),
      'utf8',
    )

    const captured = captureJdeFixtureFile({
      inputPath: rawFile,
      outDir,
      page: 'inventory-adjust',
      orchestration: 'DEMO_ADJUST',
      environment: 'STAGING',
      kind: 'mutation',
      capturedAt: '2026-12-13T10:00:00.000Z',
    })

    expect(captured.filename).toBe('inventory-adjust--demo-adjust--mutation--confirmed.json')
    const savedText = readFileSync(captured.outputPath, 'utf8')
    expect(savedText).not.toContain('secret-token-value')
    expect(savedText).not.toContain('jdoe@corp.internal')

    const report = auditFixtureDirectory(outDir, { minCaptures: 1 })
    expect(report).toEqual({ checked: 1, failures: [] })
  })

  it('reports invalid JSON, invalid envelopes, contract drift, duplicates, and minCaptures failures', () => {
    const dir = makeTempDir()

    // 1. Invalid JSON
    writeFileSync(join(dir, '01-bad.json'), '{not-json', 'utf8')
    // 2. Invalid envelope
    writeFileSync(join(dir, '02-envelope.json'), JSON.stringify({ page: '' }), 'utf8')
    // 3. Drifted fixture (empty {} stamped as confirmed, must fail drift check!)
    writeFileSync(
      join(dir, '03-drifted.json'),
      JSON.stringify({
        page: 'demo',
        orchestration: 'DEMO_EMPTY',
        kind: 'mutation',
        expected: 'confirmed',
        status: 200,
        capturedAt: '2026-12-13T10:00:00.000Z',
        environment: 'SYNTHETIC',
        response: SYNTHETIC_JDE_FIXTURES.emptyAmbiguous.response,
      }),
      'utf8',
    )
    // 4 & 5. Valid + duplicate
    const validFixture = {
      page: 'demo',
      orchestration: 'DEMO_FORM',
      kind: 'mutation',
      expected: 'confirmed',
      expectedReplyStatus: 'ok',
      status: 200,
      capturedAt: '2026-12-13T10:00:00.000Z',
      environment: 'SYNTHETIC',
      response: SYNTHETIC_JDE_FIXTURES.formAck.response,
    }
    writeFileSync(join(dir, '04-valid.json'), JSON.stringify(validFixture), 'utf8')
    writeFileSync(join(dir, '05-dup.json'), JSON.stringify(validFixture), 'utf8')

    const report = auditFixtureDirectory(dir, { minCaptures: 3 })
    expect(report.checked).toBe(1)
    expect(report.failures).toHaveLength(5)
    expect(report.failures[0]).toContain('invalid JSON')
    expect(report.failures[1]).toContain('invalid fixture envelope')
    expect(report.failures[2]).toContain('JDE contract drift')
    expect(report.failures[3]).toContain('duplicate')
    expect(report.failures[4]).toContain('Expected at least 3')
  })

  it('handles non-existent directories gracefully when minCaptures is 0', () => {
    const dir = join(makeTempDir(), 'does-not-exist')
    expect(auditFixtureDirectory(dir)).toEqual({ checked: 0, failures: [] })
  })
})

describe('jde-fixtures CLI', () => {
  it('runs capture and check-drift commands end-to-end', () => {
    const dir = makeTempDir()
    const rawFile = join(dir, 'input.json')
    const outDir = join(dir, 'captured')
    writeFileSync(rawFile, JSON.stringify(SYNTHETIC_JDE_FIXTURES.formAck.response), 'utf8')

    const out: string[] = []
    const err: string[] = []
    const io = {
      stdout: (text: string) => out.push(text),
      stderr: (text: string) => err.push(text),
    }

    const helpCode = runFixtureCli(['--help'], io)
    expect(helpCode).toBe(0)
    expect(out.join('')).toContain('jde-fixtures capture')

    const captureCode = runFixtureCli(
      [
        'capture',
        '--page=demo',
        '--orchestration=DEMO_ADJUST',
        '--env=SYNTHETIC',
        `--input=${rawFile}`,
        `--out=${outDir}`,
        '--kind=mutation',
      ],
      io,
    )
    expect(captureCode).toBe(0)
    expect(err).toEqual([])
    expect(out.join('')).toContain('(confirmed)')

    const driftCode = runFixtureCli(['check-drift', outDir, '--min-captures=1'], io)
    expect(driftCode).toBe(0)
    expect(out.join('')).toContain('1 captures verified')

    const badCode = runFixtureCli(['check-drift', outDir, '--min-captures=5'], io)
    expect(badCode).toBe(1)
    expect(err.join('')).toContain('Expected at least 5')
  })
})
