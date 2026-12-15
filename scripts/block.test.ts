import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  blockCaseFileNamesForKind,
  blockTimingRecordPath,
  buildBlockSteps,
  executeBlockCommand,
  parseBlockKind,
  type BlockTimingRecord,
} from './block.ts'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rondo-block-command-test-'))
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

describe('R11.11 pnpm block <kind>', () => {
  it('accepts a known block kind and rejects unknown or missing kinds', () => {
    expect(parseBlockKind(['banner'])).toBe('banner')
    expect(() => parseBlockKind(['mystery'])).toThrow(/Unknown block kind "mystery"/)
    expect(() => parseBlockKind([])).toThrow(/Usage: pnpm block <kind>/)
  })

  it('requires at least one matching case file for the kind', () => {
    expect(blockCaseFileNamesForKind('banner')).toEqual(['banner-warning.json'])

    const root = makeTempDir()
    const casesDir = join(root, 'packages', 'rondo-stacks', 'src', 'block-cases')
    mkdirSync(casesDir, { recursive: true })
    writeFileSync(
      join(casesDir, 'facts-order.json'),
      JSON.stringify({ id: 'facts-order', kind: 'facts', block: { kind: 'facts' } }),
    )
    expect(blockCaseFileNamesForKind('banner', root)).toEqual([])
    expect(() => executeBlockCommand('banner', root, { runStep: () => {} })).toThrow(
      /No block cases found for kind "banner"/,
    )
  })

  it('plans the type check plus both runtimes cases filtered to the kind', () => {
    const root = '/repo'
    const steps = buildBlockSteps('banner', root)
    expect(steps.map((step) => step.id)).toEqual(['types', 'cases-banner'])
    expect(steps[0]?.args.join(' ')).toMatch(/vp check$/)
    expect(steps[1]?.args.join(' ')).toContain(
      'packages/rondo-stacks/src/block-conformance.test.tsx',
    )
    expect(steps[1]?.args.join(' ')).toContain(
      'packages/rondo-ui-native/src/block-conformance.test.tsx',
    )
    expect(steps[1]?.env).toEqual({ RONDO_BLOCK_KIND: 'banner' })
  })

  it('writes the timing record in the existing format for passed and failed steps', () => {
    const root = makeTempDir()
    const casesDir = join(root, 'packages', 'rondo-stacks', 'src', 'block-cases')
    mkdirSync(casesDir, { recursive: true })
    writeFileSync(
      join(casesDir, 'banner-warning.json'),
      JSON.stringify({ id: 'banner-warning', kind: 'banner', block: { kind: 'banner' } }),
    )
    let clock = 1_700_000_000_000
    const now = () => {
      clock += 10
      return clock
    }
    const ran: string[] = []
    const record = executeBlockCommand('banner', root, {
      now,
      runStep: (step) => {
        ran.push(step.id)
      },
      env: { CI: 'true' },
    })
    expect(ran).toEqual(['types', 'cases-banner'])
    expect(record.version).toBe(1)
    expect(record.profile).toBe('block')
    expect(record.steps.map((step) => [step.id, step.status, step.exitStatus])).toEqual([
      ['types', 'passed', 0],
      ['cases-banner', 'passed', 0],
    ])
    expect(record.steps[0]?.durationMs).toBe(10)
    expect(record.runner.ci).toBe(true)
    expect(record.workers.unitTests).toBeNull()
    const path = blockTimingRecordPath(root, record.startedAtMs)
    expect(JSON.parse(readFileSync(path, 'utf8')) as BlockTimingRecord).toEqual(record)

    const failedRoot = makeTempDir()
    const failedCasesDir = join(failedRoot, 'packages', 'rondo-stacks', 'src', 'block-cases')
    mkdirSync(failedCasesDir, { recursive: true })
    writeFileSync(
      join(failedCasesDir, 'banner-warning.json'),
      JSON.stringify({ id: 'banner-warning', kind: 'banner', block: { kind: 'banner' } }),
    )
    let ticks = 1_700_000_000_000
    const failedNow = () => {
      ticks += 10
      return ticks
    }
    expect(() =>
      executeBlockCommand('banner', failedRoot, {
        now: failedNow,
        runStep: (step) => {
          if (step.id === 'types') {
            throw new Error('types failed')
          }
        },
      }),
    ).toThrow(/types failed/)
    const failedPath = blockTimingRecordPath(failedRoot, 1_700_000_000_010)
    const failed = JSON.parse(readFileSync(failedPath, 'utf8')) as BlockTimingRecord
    expect(failed.steps.map((step) => step.status)).toEqual(['failed', 'not-reached'])
    expect(failed.steps[0]?.exitStatus).toBeNull()
    expect(failed.steps[1]?.startedAtMs).toBeNull()
  })
})
