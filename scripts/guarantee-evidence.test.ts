import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  formatGuaranteeEvidenceSummary,
  runGuaranteeEvidence,
  type GuaranteeEvidenceSummary,
} from './guarantee-evidence.ts'

const ROOT = resolve(import.meta.dirname, '..')
const SCRIPT = resolve(import.meta.dirname, 'guarantee-evidence.ts')
const tempDirs: string[] = []

interface FixtureEvidenceEntry {
  readonly id: string
  readonly evidence?: Record<string, unknown>
  readonly gaps?: unknown[]
}

interface FixtureEvidenceFile {
  readonly version: number
  readonly entries: readonly FixtureEvidenceEntry[]
}

const GUARANTEES_TEXT = `# Rondo System Guarantees

## 3. The guarantees

### M1. Outcomes are truthful

### M2. No blind repeats

### M10. Editing does exactly what the screen showed

- **E1. Preview is the commit.** Release commits the last shown candidate.

## 4. Package ownership

| Package | Owns | Supports |
|---|---|---|
| \`pkg-a\` | ownership | M1 |
`

function baseEvidence(): FixtureEvidenceFile {
  return {
    version: 1,
    entries: [
      {
        id: 'M1',
        evidence: {
          tests: [{ file: 'fixture.test.ts', name: 'fixture passes' }],
          steps: ['unit-tests'],
          matrixCells: ['DV/JDV920/classic-page/default/none/en-US'],
          journeys: ['J1'],
          inventoryWitnesses: ['witness-a'],
          tier0Kernels: ['kernel-a'],
        },
      },
      {
        id: 'M2',
        evidence: {
          tests: [{ file: 'fixture.test.ts', name: 'fixture passes' }],
        },
      },
      {
        id: 'M10',
        evidence: {
          tests: [{ file: 'fixture.test.ts', name: 'fixture suite' }],
        },
      },
      {
        id: 'E1',
        gaps: [{ reason: 'fixture gap for E1' }],
      },
      {
        id: 'package:pkg-a',
        evidence: {
          steps: ['guarantee-evidence'],
        },
      },
    ],
  }
}

function writeRel(root: string, relativePath: string, content: string): void {
  const abs = join(root, relativePath)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

function writeEvidence(root: string, evidence: unknown): void {
  writeRel(
    root,
    'docs/verifiability/guarantee-evidence.json',
    `${JSON.stringify(evidence, null, 2)}\n`,
  )
}

function writeRatchet(root: string, maxGaps: number): void {
  writeRel(
    root,
    'docs/verifiability/guarantee-evidence-ratchet.json',
    `${JSON.stringify({ version: 1, maxGaps }, null, 2)}\n`,
  )
}

function makeFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'rondo-guarantee-evidence-'))
  tempDirs.push(root)
  writeRel(root, 'docs/GUARANTEES.md', GUARANTEES_TEXT)
  writeEvidence(root, baseEvidence())
  writeRatchet(root, 1)
  writeRel(
    root,
    'fixture.test.ts',
    `import { describe, expect, it } from 'vite-plus/test'\n` +
      `describe('fixture suite', () => {\n` +
      `  it('fixture passes', () => { expect(1).toBe(1) })\n` +
      `})\n`,
  )
  writeRel(
    root,
    'e2e/journeys/j1.spec.ts',
    `import { test } from '@playwright/test'\ntest('J1: fixture journey', async () => {})\n`,
  )
  writeRel(root, 'e2e/inventory/witnesses.json', `{"witnesses":[{"id":"witness-a"}]}\n`)
  writeRel(root, 'docs/verifiability/tier0-manifest.json', `{"kernels":[{"id":"kernel-a"}]}\n`)
  return root
}

function expectFailure(summary: GuaranteeEvidenceSummary, pattern: RegExp): void {
  expect(summary.failures.join('\n')).toMatch(pattern)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('R10.5 guarantee evidence gate', () => {
  it('passes a complete fixture and formats the verify summary line', () => {
    const root = makeFixture()
    const summary = runGuaranteeEvidence(root)
    expect(summary.failures).toEqual([])
    expect(summary.guarantees).toBe(3)
    expect(summary.rules).toBe(1)
    expect(summary.gaps).toBe(1)
    expect(summary.checks).toBe(8)
    expect(formatGuaranteeEvidenceSummary(summary)).toBe(
      'guarantee evidence: 3 guarantees, 1 rules, 8 checks, 1 gaps',
    )
  })

  it('fails when GUARANTEES.md gains a new M-item without an entry', () => {
    const root = makeFixture()
    writeRel(root, 'docs/GUARANTEES.md', `${GUARANTEES_TEXT}\n### M11. New promise\n`)
    const summary = runGuaranteeEvidence(root)
    expectFailure(
      summary,
      /Missing guarantee-evidence entry for guarantee "M11" declared in GUARANTEES\.md/,
    )
  })

  it('fails when GUARANTEES.md gains a new E-rule without an entry', () => {
    const root = makeFixture()
    writeRel(
      root,
      'docs/GUARANTEES.md',
      `${GUARANTEES_TEXT}\n- **E2. New editing rule.** Something new.\n`,
    )
    const summary = runGuaranteeEvidence(root)
    expectFailure(
      summary,
      /Missing guarantee-evidence entry for rule "E2" declared in GUARANTEES\.md/,
    )
  })

  it('fails when a guarantee entry is missing entirely', () => {
    const root = makeFixture()
    const evidence = baseEvidence()
    writeEvidence(root, {
      ...evidence,
      entries: evidence.entries.filter((entry) => entry.id !== 'M2'),
    })
    const summary = runGuaranteeEvidence(root)
    expectFailure(
      summary,
      /Missing guarantee-evidence entry for guarantee "M2" declared in GUARANTEES\.md/,
    )
  })

  it('fails when an entry references a missing test file', () => {
    const root = makeFixture()
    const evidence = baseEvidence()
    writeEvidence(root, {
      ...evidence,
      entries: evidence.entries.map((entry) =>
        entry.id === 'M2'
          ? { ...entry, evidence: { tests: [{ file: 'missing.test.ts', name: 'fixture passes' }] } }
          : entry,
      ),
    })
    const summary = runGuaranteeEvidence(root)
    expectFailure(summary, /references missing test file "missing\.test\.ts"/)
  })

  it('fails when an entry references a missing test name', () => {
    const root = makeFixture()
    const evidence = baseEvidence()
    writeEvidence(root, {
      ...evidence,
      entries: evidence.entries.map((entry) =>
        entry.id === 'M2'
          ? {
              ...entry,
              evidence: {
                tests: [{ file: 'fixture.test.ts', name: 'title that does not exist' }],
              },
            }
          : entry,
      ),
    })
    const summary = runGuaranteeEvidence(root)
    expectFailure(summary, /references missing test name "title that does not exist"/)
  })

  it('fails when an entry references an unknown check-registry step id', () => {
    const root = makeFixture()
    const evidence = baseEvidence()
    writeEvidence(root, {
      ...evidence,
      entries: evidence.entries.map((entry) =>
        entry.id === 'M2' ? { ...entry, evidence: { steps: ['not-a-registered-step'] } } : entry,
      ),
    })
    const summary = runGuaranteeEvidence(root)
    expectFailure(summary, /unknown check-registry step "not-a-registered-step"/)
  })

  it('fails when an entry references a removed e2e journey', () => {
    const root = makeFixture()
    rmSync(join(root, 'e2e/journeys/j1.spec.ts'))
    const summary = runGuaranteeEvidence(root)
    expectFailure(summary, /references removed journey "J1"/)
  })

  it('fails when a gap has no reason', () => {
    const root = makeFixture()
    const evidence = baseEvidence()
    writeEvidence(root, {
      ...evidence,
      entries: evidence.entries.map((entry) =>
        entry.id === 'E1' ? { ...entry, gaps: [{ reason: '   ' }] } : entry,
      ),
    })
    const summary = runGuaranteeEvidence(root)
    expectFailure(summary, /Entry "E1" has a gap without a reason/)
  })

  it('fails when an entry has neither evidence nor a gap', () => {
    const root = makeFixture()
    const evidence = baseEvidence()
    writeEvidence(root, {
      ...evidence,
      entries: evidence.entries.map((entry) =>
        entry.id === 'E1' ? { id: 'E1', evidence: {}, gaps: [] } : entry,
      ),
    })
    const summary = runGuaranteeEvidence(root)
    expectFailure(summary, /Entry "E1" has no evidence and no gap/)
  })

  it('fails on unknown matrix cells, inventory witnesses, and Tier-0 kernels', () => {
    const root = makeFixture()
    const evidence = baseEvidence()
    writeEvidence(root, {
      ...evidence,
      entries: evidence.entries.map((entry) =>
        entry.id === 'M2'
          ? {
              ...entry,
              evidence: {
                matrixCells: ['PD/JPD920/classic-page/default/none/en-US/extra'],
                inventoryWitnesses: ['witness-missing'],
                tier0Kernels: ['kernel-missing'],
              },
            }
          : entry,
      ),
    })
    const summary = runGuaranteeEvidence(root)
    expectFailure(summary, /unknown contract-matrix cell/)
    expectFailure(summary, /unknown inventory witness "witness-missing"/)
    expectFailure(summary, /unknown Tier-0 kernel "kernel-missing"/)
  })

  it('ratchets the gap count: increases fail and unrecorded decreases fail', () => {
    const root = makeFixture()
    const evidence = baseEvidence()
    writeEvidence(root, {
      ...evidence,
      entries: evidence.entries.map((entry) =>
        entry.id === 'M2' ? { ...entry, gaps: [{ reason: 'extra gap' }] } : entry,
      ),
    })
    expectFailure(
      runGuaranteeEvidence(root),
      /gap ratchet violation: 2 gaps exceeds baseline maxGaps 1/,
    )

    writeEvidence(root, {
      ...evidence,
      entries: evidence.entries.map((entry) =>
        entry.id === 'E1'
          ? { id: 'E1', evidence: { tests: [{ file: 'fixture.test.ts', name: 'fixture suite' }] } }
          : entry,
      ),
    })
    expectFailure(runGuaranteeEvidence(root), /gap ratchet improvement not recorded/)

    writeRatchet(root, 0)
    expect(runGuaranteeEvidence(root).failures).toEqual([])
  })

  it('exits nonzero from the CLI and prints the summary line on success and failure', () => {
    const root = makeFixture()
    const success = spawnSync(process.execPath, [SCRIPT], { cwd: root, encoding: 'utf8' })
    expect(success.status).toBe(0)
    expect(success.stdout).toContain('guarantee evidence: 3 guarantees, 1 rules, 8 checks, 1 gaps')

    const evidence = baseEvidence()
    writeEvidence(root, {
      ...evidence,
      entries: evidence.entries.map((entry) =>
        entry.id === 'M2' ? { ...entry, evidence: { steps: ['bogus-step'] } } : entry,
      ),
    })
    const failed = spawnSync(process.execPath, [SCRIPT], { cwd: root, encoding: 'utf8' })
    expect(failed.status).toBe(1)
    expect(failed.stderr).toContain('unknown check-registry step "bogus-step"')
    expect(failed.stdout).toContain('guarantee evidence: 3 guarantees, 1 rules, 9 checks, 1 gaps')
  })

  it('GC-9.1: rejects entrypoint witnesses that omit the entrypoint, pass banned safety flags, import dev-mock, or use happy-dom for browser-host claims', () => {
    const root = makeFixture()
    writeRel(
      root,
      'bad-witness.test.ts',
      `// @vitest-environment happy-dom\n` +
        `import { describe, expect, it } from 'vite-plus/test'\n` +
        `import { createOfflineEnterpriseOne } from './dev-mock.ts'\n` +
        `describe('bad witness', () => {\n` +
        `  it('helper only with banned flag', () => {\n` +
        `    const opts = { publishGate: true }\n` +
        `    expect(createOfflineEnterpriseOne).toBeDefined()\n` +
        `    expect(opts.publishGate).toBe(true)\n` +
        `  })\n` +
        `})\n`,
    )
    const evidence = baseEvidence()
    writeEvidence(root, {
      ...evidence,
      entries: evidence.entries.map((entry) =>
        entry.id === 'M2'
          ? {
              ...entry,
              evidence: {
                tests: [
                  {
                    file: 'bad-witness.test.ts',
                    name: 'helper only with banned flag',
                    entrypoint: 'publishJdeStackSpec',
                    forbidDevMock: true,
                    requiresBrowserHost: true,
                  },
                ],
              },
            }
          : entry,
      ),
    })
    const summary = runGuaranteeEvidence(root)
    expectFailure(summary, /does not invoke declared entrypoint "publishJdeStackSpec"/)
    expectFailure(summary, /passes banned test-only safety flag\(s\): publishGate/)
    expectFailure(summary, /imports dev-mock \(forbidDevMock: true\)/)
    expectFailure(summary, /must be a real \*\.browser\.test\.ts\(x\) suite without happy-dom/)
  })

  it('passes against the repository guarantee evidence map with every M-item and E-rule covered', () => {
    const summary = runGuaranteeEvidence(ROOT)
    expect(summary.failures).toEqual([])
    expect(summary.guarantees).toBe(11)
    expect(summary.rules).toBe(9)
    expect(summary.checks).toBeGreaterThan(0)
    expect(formatGuaranteeEvidenceSummary(summary)).toMatch(
      /^guarantee evidence: 11 guarantees, 9 rules, \d+ checks, \d+ gaps$/,
    )
  })
})
