import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  computeMedian,
  computePercentile,
  evaluateTimings,
  loadGateBudgets,
  loadTimingRecords,
  runCheckTimingsCli,
  selectNewAlerts,
  type GateBudgetsConfig,
  type TimingAlertReport,
  type TimingInputRecord,
} from './check-timings.ts'

const REPO_ROOT = resolve('.')
const COMMITTED_BUDGETS_PATH = join(REPO_ROOT, 'docs', 'verifiability', 'gate-budgets.json')
const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rondo-check-timings-'))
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

function makeTimingRecord(options: {
  readonly index: number
  readonly profile?: string
  readonly durationMs?: number
  readonly unitTestsMs?: number
  readonly vpCheckMs?: number
  readonly os?: string
  readonly arch?: string
  readonly warmCache?: boolean
}): TimingInputRecord {
  const startedAtMs = 1_700_000_000_000 + options.index * 60_000
  const durationMs = options.durationMs ?? 25_000
  const vpCheckMs = options.vpCheckMs ?? 4_000
  const unitTestsMs = options.unitTestsMs ?? 15_000
  const warm = options.warmCache ?? true
  return {
    version: 1,
    profile: options.profile ?? 'verify',
    gitSha: `sha-${String(options.index).padStart(4, '0')}`,
    startedAtMs,
    endedAtMs: startedAtMs + durationMs,
    durationMs,
    runner: {
      os: options.os ?? 'linux',
      arch: options.arch ?? 'x64',
      cpuCount: 4,
      ci: true,
      nodeVersion: 'v24.11.0',
    },
    cache: {
      buildReceipt: {
        path: null,
        existedBeforeRun: warm,
        presentAfterRun: warm,
        reused: warm,
      },
      defaultStudioReceiptPresent: warm,
      astMutationCachePresent: warm,
    },
    steps: [
      {
        id: 'vp-check',
        label: 'Format, lint, and types',
        status: 'passed',
        startedAtMs,
        endedAtMs: startedAtMs + vpCheckMs,
        durationMs: vpCheckMs,
        exitStatus: 0,
      },
      {
        id: 'unit-tests',
        label: 'Tests',
        status: 'passed',
        startedAtMs: startedAtMs + vpCheckMs,
        endedAtMs: startedAtMs + vpCheckMs + unitTestsMs,
        durationMs: unitTestsMs,
        exitStatus: 0,
      },
    ],
  }
}

describe('R11.5 — gate-budgets.json and check-timings window evaluation', () => {
  it('loads and validates the committed docs/verifiability/gate-budgets.json config', () => {
    const config = loadGateBudgets(COMMITTED_BUDGETS_PATH)
    expect(config.version).toBe(1)
    expect(config.windowSize).toBe(30)
    expect(config.consecutiveWindows).toBe(2)
    expect(config.profiles['block']?.p95Ms).toBe(10_000)
    expect(config.profiles['ci-linux']?.p95Ms).toBe(180_000)
    expect(config.steps['unit-tests']?.p95Ms).toBe(60_000)
    expect(config.steps['vp-check']?.p95Ms).toBe(30_000)
  })

  it('computes median and p95 percentiles accurately', () => {
    expect(computeMedian([10, 20, 30])).toBe(20)
    expect(computeMedian([10, 20, 30, 40])).toBe(25)
    expect(computePercentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 95)).toBe(100)
    const twenty = Array.from({ length: 20 }, (_, i) => (i + 1) * 100)
    expect(computePercentile(twenty, 95)).toBe(1900)
  })

  it('stays silent on under-budget runs and on a single slow 30-run window, then opens one deduplicated alert on two consecutive slow windows', () => {
    const config = loadGateBudgets(COMMITTED_BUDGETS_PATH)

    // 1. Two full 30-run windows under budget -> ok, zero alerts.
    const underBudget = Array.from({ length: 60 }, (_, index) =>
      makeTimingRecord({ index, durationMs: 40_000, vpCheckMs: 5_000, unitTestsMs: 20_000 }),
    )
    const okReport = evaluateTimings(underBudget, config)
    expect(okReport.hasAlerts).toBe(false)
    expect(okReport.alerts).toEqual([])
    const unitSummary = okReport.summaries.find((item) => item.id === 'unit-tests')
    expect(unitSummary).toMatchObject({
      status: 'ok',
      medianMs: 20_000,
      p95Ms: 20_000,
      consecutiveExceededWindows: 0,
    })

    // 2. One slow 30-run window (30 fast + 30 slow) -> watching, still ZERO alerts!
    const oneSlowWindow = [
      ...Array.from({ length: 30 }, (_, index) =>
        makeTimingRecord({ index, durationMs: 40_000, vpCheckMs: 5_000, unitTestsMs: 20_000 }),
      ),
      ...Array.from({ length: 30 }, (_, offset) =>
        makeTimingRecord({
          index: 30 + offset,
          durationMs: 100_000,
          vpCheckMs: 5_000,
          unitTestsMs: 75_000,
        }),
      ),
    ]
    const silentReport = evaluateTimings(oneSlowWindow, config)
    expect(silentReport.hasAlerts).toBe(false)
    expect(silentReport.alerts).toEqual([])
    expect(silentReport.summaries.find((item) => item.id === 'unit-tests')).toMatchObject({
      status: 'watching',
      consecutiveExceededWindows: 1,
    })

    // 3. Two consecutive separate 30-run slow windows (60 slow runs) -> exactly ONE alert naming unit-tests and both windows.
    const twoSlowWindows = Array.from({ length: 60 }, (_, index) =>
      makeTimingRecord({
        index,
        durationMs: 110_000,
        vpCheckMs: 6_000,
        unitTestsMs: index < 30 ? 72_000 : 84_000,
      }),
    )
    const alertReport = evaluateTimings(twoSlowWindows, config)
    expect(alertReport.hasAlerts).toBe(true)
    expect(alertReport.alerts).toHaveLength(1)
    expect(alertReport.alerts[0]).toMatchObject({
      dedupeKey: 'linux-x64:step:unit-tests',
      runnerKey: 'linux-x64',
      kind: 'step',
      id: 'unit-tests',
      budgetP95Ms: 60_000,
      consecutiveExceededWindows: 2,
    })
    expect(alertReport.alerts[0]?.windows).toHaveLength(2)
    expect(alertReport.alerts[0]?.windows[0]?.p95Ms).toBe(72_000)
    expect(alertReport.alerts[0]?.windows[1]?.p95Ms).toBe(84_000)
    expect(alertReport.alerts[0]?.summary).toContain('unit-tests')

    // 4. Three consecutive slow windows still deduplicates to ONE alert, and selectNewAlerts suppresses already-open issues.
    const threeSlowWindows = Array.from({ length: 90 }, (_, index) =>
      makeTimingRecord({ index, durationMs: 110_000, vpCheckMs: 6_000, unitTestsMs: 80_000 }),
    )
    const threeReport = evaluateTimings(threeSlowWindows, config)
    expect(threeReport.alerts).toHaveLength(1)
    expect(threeReport.alerts[0]?.consecutiveExceededWindows).toBe(3)
    expect(
      selectNewAlerts(threeReport.alerts, new Set(['linux-x64:step:unit-tests'])),
    ).toHaveLength(0)

    // 5. Recovery window resets consecutive streak back to ok with zero alerts.
    const recovered = [
      ...twoSlowWindows,
      ...Array.from({ length: 30 }, (_, offset) =>
        makeTimingRecord({
          index: 60 + offset,
          durationMs: 45_000,
          vpCheckMs: 5_000,
          unitTestsMs: 22_000,
        }),
      ),
    ]
    const recoveredReport = evaluateTimings(recovered, config)
    expect(recoveredReport.hasAlerts).toBe(false)
    expect(recoveredReport.alerts).toEqual([])
  })

  it('evaluates runner types separately and supports --warm-only filtering', () => {
    const config: GateBudgetsConfig = {
      version: 1,
      windowSize: 3,
      consecutiveWindows: 2,
      profiles: {},
      steps: {
        'vp-check': { label: 'Format, lint, and types', p95Ms: 10_000 },
      },
    }
    // 3 slow runs on linux-x64 + 3 slow runs on darwin-arm64 -> only 1 slow window per runner -> silent.
    const splitRunners = [
      ...Array.from({ length: 3 }, (_, index) =>
        makeTimingRecord({ index, os: 'linux', arch: 'x64', vpCheckMs: 20_000 }),
      ),
      ...Array.from({ length: 3 }, (_, offset) =>
        makeTimingRecord({ index: 3 + offset, os: 'darwin', arch: 'arm64', vpCheckMs: 20_000 }),
      ),
    ]
    expect(evaluateTimings(splitRunners, config).alerts).toEqual([])

    // Cold-cache slow runs excluded when warmCacheOnly is true.
    const coldSlow = Array.from({ length: 6 }, (_, index) =>
      makeTimingRecord({ index, vpCheckMs: 25_000, warmCache: false }),
    )
    const warmFiltered = evaluateTimings(coldSlow, config, { warmCacheOnly: true })
    expect(warmFiltered.recordCount).toBe(0)
    expect(warmFiltered.skippedColdCacheCount).toBe(6)
    expect(warmFiltered.alerts).toEqual([])
  })

  it('CLI passes cleanly under budget, emits structured JSON alerts over budget, exits 0 with --alert-only, and exits 1 with --strict', () => {
    const underDir = makeTempDir()
    const overDir = makeTempDir()
    for (let index = 0; index < 6; index += 1) {
      writeFileSync(
        join(underDir, `verify-${String(index).padStart(2, '0')}.json`),
        JSON.stringify(
          makeTimingRecord({ index, durationMs: 30_000, vpCheckMs: 5_000, unitTestsMs: 12_000 }),
        ),
        'utf8',
      )
      writeFileSync(
        join(overDir, `verify-${String(index).padStart(2, '0')}.json`),
        JSON.stringify(
          makeTimingRecord({ index, durationMs: 120_000, vpCheckMs: 45_000, unitTestsMs: 15_000 }),
        ),
        'utf8',
      )
    }

    expect(loadTimingRecords(underDir)).toHaveLength(6)

    // Under-budget passes cleanly even in --strict mode.
    const underStrict = runCheckTimingsCli(
      [
        `--dir=${underDir}`,
        `--budgets=${COMMITTED_BUDGETS_PATH}`,
        '--window=3',
        '--consecutive-windows=2',
        '--strict',
        '--json',
      ],
      REPO_ROOT,
    )
    expect(underStrict.exitCode).toBe(0)
    expect(underStrict.report.hasAlerts).toBe(false)
    expect(underStrict.report.alerts).toEqual([])

    // Over-budget emits structured alert payload identifying offending step, and --alert-only ALWAYS exits 0.
    const scriptPath = join(REPO_ROOT, 'scripts', 'check-timings.ts')
    const alertOnlyRun = spawnSync(
      process.execPath,
      [
        scriptPath,
        `--dir=${overDir}`,
        `--budgets=${COMMITTED_BUDGETS_PATH}`,
        '--window=3',
        '--consecutive-windows=2',
        '--alert-only',
        '--json',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
    expect(alertOnlyRun.status).toBe(0)
    const alertOnlyPayload = JSON.parse(alertOnlyRun.stdout) as TimingAlertReport
    expect(alertOnlyPayload.hasAlerts).toBe(true)
    expect(alertOnlyPayload.alerts.map((alert) => alert.id)).toEqual(['vp-check'])

    // Over-budget in --strict mode exits non-zero (1) with the same structured payload.
    const strictRun = spawnSync(
      process.execPath,
      [
        scriptPath,
        `--dir=${overDir}`,
        `--budgets=${COMMITTED_BUDGETS_PATH}`,
        '--window=3',
        '--consecutive-windows=2',
        '--strict',
        '--json',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
    expect(strictRun.status).toBe(1)
    const strictPayload = JSON.parse(strictRun.stdout) as TimingAlertReport
    expect(strictPayload.hasAlerts).toBe(true)
    expect(strictPayload.alerts[0]?.id).toBe('vp-check')
  })
})
