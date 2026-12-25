import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import type { FeatureInventory } from '../e2e/inventory/derive.ts'
import type { WorldBehaviorProvenance } from '../packages/e2e-world/src/provenance.ts'
import { REQUIRED_JOURNEY_IDS } from './confidence-report-collectors.ts'
import {
  confidenceReportPaths,
  generateConfidenceReport,
  parseConfidenceCliArgs,
  renderConfidenceReportMarkdown,
  shouldFailConfidenceCheck,
} from './confidence-report.ts'
import type { WitnessDeclaration } from './inventory-gate.ts'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const tempDirs: string[] = []

function makeTempDir(prefix = 'rondo-confidence-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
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

/** Populates a temp cache directory with passing witness reports matching the real repository. */
function seedPassingRealRepoCache(cacheDir: string): void {
  mkdirSync(cacheDir, { recursive: true })
  const witnessesJson = JSON.parse(
    readFileSync(join(REPO_ROOT, 'e2e', 'inventory', 'witnesses.json'), 'utf8'),
  ) as { readonly witnesses: readonly WitnessDeclaration[] }
  const playwrightEntries: { file: string; title: string; status: string }[] = []
  const vitestByFile = new Map<string, { title: string; status: string }[]>()

  for (const w of witnessesJson.witnesses) {
    for (const ref of [w.positive, w.negativeControl]) {
      if (ref.runner === 'playwright') {
        playwrightEntries.push({ file: ref.file, title: ref.title, status: 'passed' })
      } else {
        const list = vitestByFile.get(ref.file) ?? []
        list.push({ title: ref.title, status: 'passed' })
        vitestByFile.set(ref.file, list)
      }
    }
  }

  // Add passing Playwright entries for every real J1-J10 test declared in e2e/journeys/.
  const baseReport = generateConfidenceReport({
    root: REPO_ROOT,
    lane: 'hermetic',
    cacheDir: makeTempDir('rondo-empty-cache-'),
  })
  for (const journey of baseReport.journeys.items) {
    for (const test of journey.tests) {
      playwrightEntries.push({ file: test.file, title: test.title, status: 'passed' })
    }
  }

  writeFileSync(
    join(cacheDir, 'e2e-witness-results.json'),
    `${JSON.stringify({ results: playwrightEntries }, null, 2)}\n`,
  )
  writeFileSync(
    join(cacheDir, 'inventory-witness-vitest.json'),
    `${JSON.stringify(
      {
        testResults: [...vitestByFile.entries()].map(([file, assertionResults]) => ({
          name: join(REPO_ROOT, file),
          assertionResults,
        })),
      },
      null,
      2,
    )}\n`,
  )
  const pkgApi = JSON.parse(
    readFileSync(join(REPO_ROOT, 'e2e', 'inventory', 'package-api.json'), 'utf8'),
  ) as {
    readonly summary: {
      readonly packages: number
      readonly entryPoints: number
      readonly total: number
      readonly runtime: number
      readonly type: number
    }
  }
  writeFileSync(
    join(cacheDir, 'package-api-gate.json'),
    `${JSON.stringify(
      {
        generatedAt: '2026-12-23T00:00:00.000Z',
        packages: pkgApi.summary.packages,
        entryPoints: pkgApi.summary.entryPoints,
        totalSymbols: pkgApi.summary.total,
        runtimeSymbols: pkgApi.summary.runtime,
        typeSymbols: pkgApi.summary.type,
        witnessedRuntimeSymbols: pkgApi.summary.runtime,
        witnessedTypeSymbols: pkgApi.summary.type,
        suites: [],
        tsc: { passed: true, checkedSymbols: [], negativeControlPassed: true },
        runtimeAudits: [],
        witnessResults: [],
        failures: [],
      },
      null,
      2,
    )}\n`,
  )
}

interface SyntheticFixtureOptions {
  readonly omitJourney?: string | undefined
  readonly failedJourneyTest?: string | undefined
  readonly failedFeatureWitness?: boolean | undefined
  readonly orphanFeatureId?: string | undefined
  readonly worldBehaviors?: readonly WorldBehaviorProvenance[] | undefined
}

interface SyntheticFixture {
  readonly root: string
  readonly cacheDir: string
  readonly featureInventory: FeatureInventory
  readonly worldBehaviors: readonly WorldBehaviorProvenance[]
  readonly validStepIds: ReadonlySet<string>
}

function buildSyntheticWorkspace(opts: SyntheticFixtureOptions = {}): SyntheticFixture {
  const root = makeTempDir('rondo-synthetic-root-')
  const cacheDir = join(root, '.verifiability-cache')
  mkdirSync(join(root, 'e2e', 'inventory'), { recursive: true })
  mkdirSync(join(root, 'e2e', 'journeys'), { recursive: true })
  mkdirSync(join(root, 'docs', 'verifiability'), { recursive: true })
  mkdirSync(join(root, 'fixtures', 'jde'), { recursive: true })
  mkdirSync(join(root, 'packages', 'demo', 'src'), { recursive: true })
  mkdirSync(cacheDir, { recursive: true })

  const featureInventory: FeatureInventory = {
    items: [
      {
        id: 'action:callOrchestration',
        category: 'action',
        name: 'callOrchestration',
        source: 'spec.ts',
      },
      { id: 'block:banner', category: 'block', name: 'banner', source: 'spec.ts' },
    ],
  }
  writeFileSync(
    join(root, 'e2e', 'inventory', 'inventory.json'),
    JSON.stringify({ generatedBy: 'test', items: featureInventory.items }, null, 2),
  )
  const witnessItems =
    opts.orphanFeatureId === undefined
      ? ['action:callOrchestration', 'block:banner']
      : ['action:callOrchestration', 'block:banner', opts.orphanFeatureId]
  writeFileSync(
    join(root, 'e2e', 'inventory', 'witnesses.json'),
    JSON.stringify(
      {
        witnesses: [
          {
            id: 'demo-witness',
            items: witnessItems,
            positive: {
              runner: 'playwright',
              file: 'e2e/breadth/demo.spec.ts',
              title: 'demo positive witness',
            },
            negativeControl: {
              runner: 'playwright',
              file: 'e2e/breadth/demo.spec.ts',
              title: 'demo negative control',
            },
          },
        ],
      },
      null,
      2,
    ),
  )
  writeFileSync(join(root, 'e2e', 'inventory', 'pending.json'), JSON.stringify({ items: {} }))
  writeFileSync(
    join(root, 'e2e', 'inventory', 'ratchet.json'),
    JSON.stringify({
      baselineInventory: featureInventory.items.map((i) => i.id),
      baselinePending: [],
    }),
  )
  writeFileSync(
    join(root, 'e2e', 'inventory', 'package-api.json'),
    JSON.stringify({
      summary: { packages: 1, entryPoints: 1, total: 5, runtime: 2, type: 3 },
    }),
  )
  writeFileSync(
    join(cacheDir, 'package-api-gate.json'),
    JSON.stringify({
      packages: 1,
      entryPoints: 1,
      totalSymbols: 5,
      runtimeSymbols: 2,
      typeSymbols: 3,
      witnessedRuntimeSymbols: 2,
      witnessedTypeSymbols: 3,
      tsc: { passed: true, checkedSymbols: [], negativeControlPassed: true },
      failures: [],
    }),
  )

  const playwrightResults: { file: string; title: string; status: string }[] = [
    {
      file: 'e2e/breadth/demo.spec.ts',
      title: 'demo positive witness',
      status: opts.failedFeatureWitness === true ? 'failed' : 'passed',
    },
    {
      file: 'e2e/breadth/demo.spec.ts',
      title: 'demo negative control',
      status: 'passed',
    },
  ]

  for (const id of REQUIRED_JOURNEY_IDS) {
    if (id === opts.omitJourney) {
      continue
    }
    const fileName = `${id.toLowerCase()}-journey.spec.ts`
    const title = `${id}: synthetic black-box journey`
    writeFileSync(join(root, 'e2e', 'journeys', fileName), `test('${title}', async () => {})\n`)
    playwrightResults.push({
      file: `e2e/journeys/${fileName}`,
      title,
      status: opts.failedJourneyTest === id ? 'failed' : 'passed',
    })
  }
  writeFileSync(
    join(cacheDir, 'e2e-witness-results.json'),
    JSON.stringify({ results: playwrightResults }, null, 2),
  )

  writeFileSync(
    join(root, 'docs', 'verifiability', 'tier0-manifest.json'),
    JSON.stringify({
      version: 2,
      operatorVersion: 'oxc-ast-v3',
      kernels: [
        {
          id: 'demo:kernel',
          file: 'packages/demo/src/kernel.ts',
          owner: 'demo',
          tests: ['packages/demo/src/kernel.test.ts'],
          tier: 0,
          guarantee: 'truthful-outcomes',
        },
      ],
    }),
  )
  writeFileSync(
    join(root, 'docs', 'verifiability', 'ratchet-baseline.json'),
    JSON.stringify({
      version: 4,
      operatorVersion: 'oxc-ast-v3',
      kernels: [
        {
          id: 'demo:kernel',
          file: 'packages/demo/src/kernel.ts',
          total: 10,
          killed: 10,
          crashed: 0,
          compileError: 0,
          survived: 0,
          timeout: 0,
          inconclusive: 0,
          killedPct: 100,
          caughtPct: 100,
          maxSurvivedCeiling: 0,
          maxCrashedCeiling: 0,
        },
      ],
    }),
  )
  writeFileSync(
    join(root, 'packages', 'demo', 'src', 'kernel.test.ts'),
    `it('checks M1 truthfully', () => {})\n`,
  )
  writeFileSync(
    join(root, 'docs', 'GUARANTEES.md'),
    [
      '# Guarantees',
      '',
      '### M1. Outcomes are truthful',
      '',
      '- **E1. Preview is the commit.**',
    ].join('\n'),
  )
  writeFileSync(
    join(root, 'docs', 'verifiability', 'guarantee-evidence.json'),
    JSON.stringify({
      version: 1,
      entries: [
        {
          id: 'M1',
          title: 'Outcomes are truthful',
          evidence: {
            tests: [{ file: 'packages/demo/src/kernel.test.ts', name: 'checks M1 truthfully' }],
            tier0Kernels: ['demo:kernel'],
          },
          gaps: [],
        },
        {
          id: 'E1',
          title: 'Preview is the commit.',
          evidence: {
            steps: ['vp-check'],
          },
          gaps: [],
        },
      ],
    }),
  )
  writeFileSync(
    join(root, 'docs', 'verifiability', 'guarantee-evidence-ratchet.json'),
    JSON.stringify({ version: 1, maxGaps: 0 }),
  )
  writeFileSync(
    join(root, 'fixtures', 'jde', 'sample-success.json'),
    JSON.stringify({
      page: 'stacks',
      orchestration: 'ORCH_DEMO',
      kind: 'ordinary',
      expected: 'success',
      status: 200,
      capturedAt: '2026-12-23T00:00:00.000Z',
      environment: 'JDV920',
      response: { jde__status: 'SUCCESS' },
    }),
  )

  const worldBehaviors: readonly WorldBehaviorProvenance[] = opts.worldBehaviors ?? [
    { id: 'jas.shell', provenance: 'documented', description: 'Documented JAS shell.' },
    {
      id: 'ais.sample',
      provenance: 'recorded:fixtures/jde/sample-success.json',
      description: 'Recorded AIS success.',
    },
  ]
  return {
    root,
    cacheDir,
    featureInventory,
    worldBehaviors,
    validStepIds: new Set(['vp-check']),
  }
}

describe('confidence report (R8-P5)', () => {
  it('rolls up the real repository deterministically across all 6 sections with accurate counts and non-overclaiming live lanes', () => {
    const cacheDir = makeTempDir('rondo-real-cache-')
    const outDirA = makeTempDir('rondo-real-out-a-')
    const outDirB = makeTempDir('rondo-real-out-b-')
    seedPassingRealRepoCache(cacheDir)

    const reportA = generateConfidenceReport({
      root: REPO_ROOT,
      lane: 'hermetic',
      cacheDir,
      outDir: outDirA,
      write: true,
    })
    const reportB = generateConfidenceReport({
      root: REPO_ROOT,
      lane: 'hermetic',
      cacheDir,
      outDir: outDirB,
      write: true,
    })

    expect(reportA).toEqual(reportB)
    const pathsA = confidenceReportPaths(outDirA, 'hermetic')
    const pathsB = confidenceReportPaths(outDirB, 'hermetic')
    expect(existsSync(pathsA.jsonPath)).toBe(true)
    expect(existsSync(pathsA.markdownPath)).toBe(true)
    expect(readFileSync(pathsA.jsonPath, 'utf8')).toBe(readFileSync(pathsB.jsonPath, 'utf8'))
    expect(readFileSync(pathsA.markdownPath, 'utf8')).toBe(
      readFileSync(pathsB.markdownPath, 'utf8'),
    )

    expect(reportA.verdict).toBe('verified-with-assumptions')
    expect(shouldFailConfidenceCheck(reportA)).toBe(false)
    expect(shouldFailConfidenceCheck(reportA, { strictAssumptions: true })).toBe(true)

    expect(reportA.features.status).toBe('passed')
    expect(reportA.features.total).toBe(129)
    expect(reportA.features.witnessed).toBe(129)
    expect(reportA.features.pending).toBe(0)
    expect(reportA.features.orphanedIds).toEqual([])

    expect(reportA.packageApi.status).toBe('passed')
    expect(reportA.packageApi.packages).toBe(10)
    expect(reportA.packageApi.entryPoints).toBe(40)
    expect(reportA.packageApi.totalSymbols).toBe(1444)
    expect(reportA.packageApi.witnessedRuntimeSymbols).toBe(467)
    expect(reportA.packageApi.witnessedTypeSymbols).toBe(977)

    expect(reportA.journeys.status).toBe('passed')
    expect(reportA.journeys.required).toBe(10)
    expect(reportA.journeys.passed).toBe(10)
    expect(reportA.journeys.failed).toBe(0)
    expect(reportA.journeys.missing).toBe(0)
    expect(reportA.journeys.items.map((item) => item.id)).toEqual([...REQUIRED_JOURNEY_IDS])

    expect(reportA.tier0.status).toBe('passed')
    expect(reportA.tier0.kernelCount).toBe(20)
    expect(reportA.tier0.survived).toBe(0)
    expect(reportA.tier0.caughtPct).toBe(100)
    expect(reportA.tier0.z3Status).toBe('retired')

    expect(reportA.guarantees.status).toBe('passed')
    expect(reportA.guarantees.guaranteesCount).toBe(11)
    expect(reportA.guarantees.rulesCount).toBe(9)
    expect(reportA.guarantees.totalGaps).toBe(18)
    expect(reportA.guarantees.openGaps).toHaveLength(18)

    expect(reportA.provenance.status).toBe('passed')
    expect(reportA.provenance.assumed).toBeGreaterThan(0)
    expect(reportA.provenance.assumptions.length).toBe(reportA.provenance.assumed)

    expect(reportA.jdeDrift.status).toBe('passed')
    expect(reportA.jdeDrift.checked).toBe(35)

    expect(reportA.liveLanes).toHaveLength(3)
    expect(reportA.liveLanes.every((lane) => lane.status === 'not-run-in-hermetic-lane')).toBe(true)

    const markdown = renderConfidenceReportMarkdown(reportA)
    expect(markdown).toContain('# Rondo Confidence Report (hermetic lane)')
    expect(markdown).toContain('## Summary')
    expect(markdown).toContain('## Failure Journeys (J1-J10)')
    expect(markdown).toContain('## Tier-0 Kernels')
    expect(markdown).toContain('## Guarantees & Open Gaps')
    expect(markdown).toContain('## World Provenance & Assumed Behaviors')
    expect(markdown).toContain('## External Live & Target Lanes (`rondo-qa`)')
    expect(markdown).toContain('not-run-in-hermetic-lane')
  })

  it('produces verdict "verified" when 0 assumed behaviors exist, and downgrades to "verified-with-assumptions" + fails strict --check when an assumed behavior is added', () => {
    const clean = buildSyntheticWorkspace()
    const cleanReport = generateConfidenceReport({
      root: clean.root,
      cacheDir: clean.cacheDir,
      lane: 'hermetic',
      featureInventory: clean.featureInventory,
      worldBehaviors: clean.worldBehaviors,
      validStepIds: clean.validStepIds,
    })
    expect(cleanReport.verdict).toBe('verified')
    expect(cleanReport.provenance.assumptions).toEqual([])
    expect(shouldFailConfidenceCheck(cleanReport, { strictAssumptions: true })).toBe(false)

    const assumedBehavior: WorldBehaviorProvenance = {
      id: 'ais.unverified-token',
      provenance: 'assumed',
      description: 'Assumed AIS token shape not yet captured from live JDE.',
    }
    const withAssumption = generateConfidenceReport({
      root: clean.root,
      cacheDir: clean.cacheDir,
      lane: 'hermetic',
      featureInventory: clean.featureInventory,
      worldBehaviors: [...clean.worldBehaviors, assumedBehavior],
      validStepIds: clean.validStepIds,
    })
    expect(withAssumption.verdict).toBe('verified-with-assumptions')
    expect(withAssumption.provenance.assumed).toBe(1)
    expect(withAssumption.provenance.assumptions.map((a) => a.id)).toEqual(['ais.unverified-token'])
    expect(shouldFailConfidenceCheck(withAssumption, { strictAssumptions: true })).toBe(true)
    expect(renderConfidenceReportMarkdown(withAssumption)).toContain('ais.unverified-token')
  })

  it('negative control: missing journey J4 surfaces in journeys.items and fails --check', () => {
    const fixture = buildSyntheticWorkspace({ omitJourney: 'J4' })
    const report = generateConfidenceReport({
      root: fixture.root,
      cacheDir: fixture.cacheDir,
      lane: 'hermetic',
      featureInventory: fixture.featureInventory,
      worldBehaviors: fixture.worldBehaviors,
      validStepIds: fixture.validStepIds,
    })
    expect(report.verdict).toBe('failed')
    expect(report.journeys.status).toBe('failed')
    expect(report.journeys.missing).toBe(1)
    expect(report.journeys.items.find((j) => j.id === 'J4')?.status).toBe('missing')
    expect(report.failures.some((msg) => msg.includes('J4'))).toBe(true)
    expect(shouldFailConfidenceCheck(report)).toBe(true)
  })

  it('negative control: failed feature witness and failed journey witness fail --check', () => {
    const failedFeature = buildSyntheticWorkspace({ failedFeatureWitness: true })
    const featureReport = generateConfidenceReport({
      root: failedFeature.root,
      cacheDir: failedFeature.cacheDir,
      lane: 'hermetic',
      featureInventory: failedFeature.featureInventory,
      worldBehaviors: failedFeature.worldBehaviors,
      validStepIds: failedFeature.validStepIds,
    })
    expect(featureReport.verdict).toBe('failed')
    expect(featureReport.features.status).toBe('failed')
    expect(featureReport.features.failedWitnesses).toEqual(['demo-witness'])
    expect(shouldFailConfidenceCheck(featureReport)).toBe(true)

    const failedJourney = buildSyntheticWorkspace({ failedJourneyTest: 'J7' })
    const journeyReport = generateConfidenceReport({
      root: failedJourney.root,
      cacheDir: failedJourney.cacheDir,
      lane: 'hermetic',
      featureInventory: failedJourney.featureInventory,
      worldBehaviors: failedJourney.worldBehaviors,
      validStepIds: failedJourney.validStepIds,
    })
    expect(journeyReport.verdict).toBe('failed')
    expect(journeyReport.journeys.status).toBe('failed')
    expect(journeyReport.journeys.failed).toBe(1)
    expect(journeyReport.journeys.items.find((j) => j.id === 'J7')?.status).toBe('failed')
    expect(shouldFailConfidenceCheck(journeyReport)).toBe(true)
  })

  it('negative control: orphaned feature referenced by a witness fails --check', () => {
    const fixture = buildSyntheticWorkspace({ orphanFeatureId: 'action:removedGhost' })
    const report = generateConfidenceReport({
      root: fixture.root,
      cacheDir: fixture.cacheDir,
      lane: 'hermetic',
      featureInventory: fixture.featureInventory,
      worldBehaviors: fixture.worldBehaviors,
      validStepIds: fixture.validStepIds,
    })
    expect(report.verdict).toBe('failed')
    expect(report.features.status).toBe('failed')
    expect(report.features.orphanedIds).toEqual(['action:removedGhost'])
    expect(report.failures.some((msg) => msg.includes('action:removedGhost'))).toBe(true)
    expect(shouldFailConfidenceCheck(report)).toBe(true)
  })

  it('negative control: malformed cache JSON and missing recorded provenance fixture fail closed', () => {
    const fixture = buildSyntheticWorkspace({
      worldBehaviors: [
        {
          id: 'ais.broken-recording',
          provenance: 'recorded:fixtures/jde/does-not-exist.json',
          description: 'Missing fixture file.',
        },
      ],
    })
    writeFileSync(join(fixture.cacheDir, 'package-api-gate.json'), '{not-valid-json')
    const report = generateConfidenceReport({
      root: fixture.root,
      cacheDir: fixture.cacheDir,
      lane: 'hermetic',
      featureInventory: fixture.featureInventory,
      worldBehaviors: fixture.worldBehaviors,
      validStepIds: fixture.validStepIds,
    })
    expect(report.verdict).toBe('failed')
    expect(report.packageApi.status).toBe('failed')
    expect(report.provenance.status).toBe('failed')
    expect(report.failures.some((msg) => msg.includes('Malformed JSON'))).toBe(true)
    expect(report.failures.some((msg) => msg.includes('does-not-exist.json'))).toBe(true)
    expect(shouldFailConfidenceCheck(report)).toBe(true)
  })

  it('marks unrun hermetic caches and unrun live lanes as incomplete and fails --check', () => {
    const fixture = buildSyntheticWorkspace()
    const emptyCache = makeTempDir('rondo-empty-')
    const hermeticIncomplete = generateConfidenceReport({
      root: fixture.root,
      cacheDir: emptyCache,
      lane: 'hermetic',
      featureInventory: fixture.featureInventory,
      worldBehaviors: fixture.worldBehaviors,
      validStepIds: fixture.validStepIds,
    })
    expect(hermeticIncomplete.verdict).toBe('incomplete')
    expect(hermeticIncomplete.features.status).toBe('not-run')
    expect(hermeticIncomplete.packageApi.status).toBe('not-run')
    expect(hermeticIncomplete.journeys.status).toBe('not-run')
    expect(shouldFailConfidenceCheck(hermeticIncomplete)).toBe(true)

    const liveIncomplete = generateConfidenceReport({
      root: fixture.root,
      cacheDir: fixture.cacheDir,
      lane: 'live',
      featureInventory: fixture.featureInventory,
      worldBehaviors: fixture.worldBehaviors,
      validStepIds: fixture.validStepIds,
    })
    expect(liveIncomplete.verdict).toBe('incomplete')
    expect(liveIncomplete.liveLanes.every((l) => l.status === 'not-run')).toBe(true)
    expect(shouldFailConfidenceCheck(liveIncomplete)).toBe(true)

    writeFileSync(
      join(fixture.cacheDir, 'live-lane-results.json'),
      JSON.stringify({
        lanes: {
          'rondo-qa:live-jde': { status: 'passed', note: 'JDV920 green' },
          'rondo-qa:ignition-modl': { status: 'passed', note: 'modl green' },
          'rondo-qa:android-device': { status: 'passed', note: 'android green' },
        },
      }),
    )
    const liveGreen = generateConfidenceReport({
      root: fixture.root,
      cacheDir: fixture.cacheDir,
      lane: 'live',
      featureInventory: fixture.featureInventory,
      worldBehaviors: fixture.worldBehaviors,
      validStepIds: fixture.validStepIds,
    })
    expect(liveGreen.verdict).toBe('verified')
    expect(shouldFailConfidenceCheck(liveGreen)).toBe(false)
  })

  it('CLI enforces --check, --strict-assumptions, and rejects invalid --lane values', () => {
    expect(() => parseConfidenceCliArgs(['--lane=staging'])).toThrow(/Invalid --lane/)
    expect(() => parseConfidenceCliArgs(['--unknown-flag'])).toThrow(/Unknown argument/)

    const cacheDir = makeTempDir('rondo-cli-cache-')
    const outDir = makeTempDir('rondo-cli-out-')
    seedPassingRealRepoCache(cacheDir)

    const passRun = spawnSync(
      process.execPath,
      [
        join(REPO_ROOT, 'scripts', 'confidence-report.ts'),
        '--lane=hermetic',
        `--cache=${cacheDir}`,
        `--out=${outDir}`,
        '--check',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
    expect(passRun.status).toBe(0)
    expect(passRun.stdout).toContain('VERIFIED WITH ASSUMPTIONS (hermetic)')

    const strictFail = spawnSync(
      process.execPath,
      [
        join(REPO_ROOT, 'scripts', 'confidence-report.ts'),
        '--lane=hermetic',
        `--cache=${cacheDir}`,
        `--out=${outDir}`,
        '--check',
        '--strict-assumptions',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
    expect(strictFail.status).toBe(1)

    const incompleteFail = spawnSync(
      process.execPath,
      [
        join(REPO_ROOT, 'scripts', 'confidence-report.ts'),
        '--lane=hermetic',
        `--cache=${makeTempDir('rondo-cli-empty-')}`,
        `--out=${outDir}`,
        '--check',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
    expect(incompleteFail.status).toBe(1)
  })
})
