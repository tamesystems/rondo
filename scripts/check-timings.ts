import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import type { StepTiming, TimingCacheState, TimingRunnerInfo } from './check-registry.ts'
import { compareCodePoints } from './oxc-ast.ts'

// R11.5 slow-gate timing evaluator & alert reporter.
// Reads `.verifiability-cache/timings/*.json` records produced by `scripts/check-registry.ts` and
// `scripts/block.ts`, computes rolling-window median and p95 durations per runner type, and emits
// deduplicated structured alerts when consecutive separate windows exceed `gate-budgets.json`.
// `--alert-only` (and the default mode) always exits 0 so timing noise can never fail a PR;
// `--strict` exits 1 when alerts are present (for tests and scheduled checks).

export interface GateBudgetEntry {
  readonly label: string
  readonly p95Ms: number
  readonly medianMs?: number | undefined
}

export interface GateBudgetsConfig {
  readonly version: 1
  readonly windowSize: number
  readonly consecutiveWindows: number
  readonly profiles: Readonly<Record<string, GateBudgetEntry>>
  readonly steps: Readonly<Record<string, GateBudgetEntry>>
}

export interface TimingInputRecord {
  readonly version: 1
  readonly profile: string
  readonly gitSha: string
  readonly startedAtMs: number
  readonly endedAtMs: number
  readonly durationMs: number
  readonly runner: TimingRunnerInfo
  readonly cache?: TimingCacheState | undefined
  readonly steps: readonly StepTiming[]
}

export interface TimingWindowStats {
  readonly windowIndex: number
  readonly sampleCount: number
  readonly startedAtMs: number
  readonly endedAtMs: number
  readonly medianMs: number
  readonly p95Ms: number
  readonly exceededP95: boolean
  readonly exceededMedian: boolean
  readonly exceeded: boolean
}

export type TimingTargetKind = 'profile' | 'step'
export type TimingTargetStatus = 'ok' | 'watching' | 'alert'

export interface TimingTargetSummary {
  readonly runnerKey: string
  readonly kind: TimingTargetKind
  readonly id: string
  readonly label: string
  readonly budgetP95Ms: number
  readonly budgetMedianMs: number | null
  readonly totalSamples: number
  readonly medianMs: number
  readonly p95Ms: number
  readonly windows: readonly TimingWindowStats[]
  readonly consecutiveExceededWindows: number
  readonly status: TimingTargetStatus
}

export interface TimingAlert {
  readonly dedupeKey: string
  readonly runnerKey: string
  readonly kind: TimingTargetKind
  readonly id: string
  readonly label: string
  readonly budgetP95Ms: number
  readonly budgetMedianMs: number | null
  readonly consecutiveExceededWindows: number
  readonly windows: readonly TimingWindowStats[]
  readonly issueTitle: string
  readonly summary: string
}

export interface TimingAlertReport {
  readonly version: 1
  readonly windowSize: number
  readonly consecutiveWindows: number
  readonly warmCacheOnly: boolean
  readonly recordCount: number
  readonly skippedColdCacheCount: number
  readonly summaries: readonly TimingTargetSummary[]
  readonly alerts: readonly TimingAlert[]
  readonly hasAlerts: boolean
}

export interface EvaluateTimingsOptions {
  readonly windowSize?: number | undefined
  readonly consecutiveWindows?: number | undefined
  readonly warmCacheOnly?: boolean | undefined
}

export interface CheckTimingsCliOptions {
  readonly timingsDir: string
  readonly budgetsPath: string
  readonly windowSize?: number | undefined
  readonly consecutiveWindows?: number | undefined
  readonly warmCacheOnly: boolean
  readonly alertOnly: boolean
  readonly strict: boolean
  readonly json: boolean
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1
}

function parseBudgetMap(raw: unknown, section: string): Readonly<Record<string, GateBudgetEntry>> {
  if (!isPlainRecord(raw)) {
    throw new Error(`gate-budgets.json "${section}" must be an object.`)
  }
  const out: Record<string, GateBudgetEntry> = {}
  for (const key of Object.keys(raw).sort(compareCodePoints)) {
    const entry = raw[key]
    if (!isPlainRecord(entry)) {
      throw new Error(`gate-budgets.json "${section}.${key}" must be an object.`)
    }
    const label = entry['label']
    const p95Ms = entry['p95Ms']
    const medianMs = entry['medianMs']
    if (typeof label !== 'string' || label.trim() === '') {
      throw new Error(`gate-budgets.json "${section}.${key}.label" must be a non-empty string.`)
    }
    if (!isPositiveFinite(p95Ms)) {
      throw new Error(`gate-budgets.json "${section}.${key}.p95Ms" must be a positive number.`)
    }
    if (medianMs !== undefined && !isPositiveFinite(medianMs)) {
      throw new Error(
        `gate-budgets.json "${section}.${key}.medianMs" must be a positive number when set.`,
      )
    }
    out[key] = {
      label: label.trim(),
      p95Ms,
      ...(medianMs !== undefined ? { medianMs } : {}),
    }
  }
  return out
}

/** Validates a parsed `docs/verifiability/gate-budgets.json` document. */
export function parseGateBudgets(raw: unknown): GateBudgetsConfig {
  if (!isPlainRecord(raw)) {
    throw new Error('gate-budgets.json must be a JSON object.')
  }
  if (raw['version'] !== 1) {
    throw new Error(`Unsupported gate-budgets.json version: ${String(raw['version'])}`)
  }
  if (!isPositiveInt(raw['windowSize'])) {
    throw new Error('gate-budgets.json "windowSize" must be a positive integer.')
  }
  if (!isPositiveInt(raw['consecutiveWindows'])) {
    throw new Error('gate-budgets.json "consecutiveWindows" must be a positive integer.')
  }
  return {
    version: 1,
    windowSize: raw['windowSize'],
    consecutiveWindows: raw['consecutiveWindows'],
    profiles: parseBudgetMap(raw['profiles'], 'profiles'),
    steps: parseBudgetMap(raw['steps'], 'steps'),
  }
}

export function loadGateBudgets(budgetsPath: string): GateBudgetsConfig {
  const parsed: unknown = JSON.parse(readFileSync(budgetsPath, 'utf8'))
  return parseGateBudgets(parsed)
}

function parseTimingRecord(raw: unknown, fileLabel: string): TimingInputRecord {
  if (!isPlainRecord(raw) || raw['version'] !== 1) {
    throw new Error(`Timing record "${fileLabel}" must have version: 1.`)
  }
  if (typeof raw['profile'] !== 'string' || raw['profile'].trim() === '') {
    throw new Error(`Timing record "${fileLabel}" is missing a valid profile.`)
  }
  if (
    !isNonNegativeFinite(raw['startedAtMs']) ||
    !isNonNegativeFinite(raw['endedAtMs']) ||
    !isNonNegativeFinite(raw['durationMs'])
  ) {
    throw new Error(`Timing record "${fileLabel}" has invalid timestamps or durationMs.`)
  }
  const runner = raw['runner']
  if (
    !isPlainRecord(runner) ||
    typeof runner['os'] !== 'string' ||
    typeof runner['arch'] !== 'string'
  ) {
    throw new Error(`Timing record "${fileLabel}" is missing valid runner metadata.`)
  }
  if (!Array.isArray(raw['steps'])) {
    throw new Error(`Timing record "${fileLabel}" is missing a steps array.`)
  }
  return raw as unknown as TimingInputRecord
}

/** Reads and chronologically sorts all `*.json` timing records under `timingsDir`. */
export function loadTimingRecords(timingsDir: string): readonly TimingInputRecord[] {
  if (!existsSync(timingsDir)) {
    return []
  }
  const fileNames = readdirSync(timingsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort(compareCodePoints)
  const records = fileNames.map((fileName) => {
    const absPath = join(timingsDir, fileName)
    const parsed: unknown = JSON.parse(readFileSync(absPath, 'utf8'))
    return parseTimingRecord(parsed, fileName)
  })
  return records.toSorted(
    (a, b) =>
      a.startedAtMs - b.startedAtMs ||
      compareCodePoints(a.profile, b.profile) ||
      compareCodePoints(a.gitSha, b.gitSha),
  )
}

/** Computes the exact median of a non-empty ascending numeric array. */
export function computeMedian(sortedValues: readonly number[]): number {
  if (sortedValues.length === 0) {
    return 0
  }
  const mid = Math.floor(sortedValues.length / 2)
  if (sortedValues.length % 2 === 1) {
    return sortedValues[mid] ?? 0
  }
  const lower = sortedValues[mid - 1] ?? 0
  const upper = sortedValues[mid] ?? 0
  return Math.round(((lower + upper) / 2) * 100) / 100
}

/** Computes the nearest-rank `p`-th percentile (`0 < p <= 100`) of a non-empty ascending numeric array. */
export function computePercentile(sortedValues: readonly number[], percentile: number): number {
  if (sortedValues.length === 0) {
    return 0
  }
  const rank = Math.ceil((percentile / 100) * sortedValues.length)
  const index = Math.min(sortedValues.length - 1, Math.max(0, rank - 1))
  return sortedValues[index] ?? 0
}

/** Groups runner timings by OS and CPU architecture (`linux-x64`, `darwin-arm64`, `win32-x64`). */
export function runnerTypeKey(runner: Pick<TimingRunnerInfo, 'os' | 'arch'>): string {
  return `${runner.os}-${runner.arch}`
}

/** True when timing record cache metadata indicates a warm cache. */
export function isWarmCacheRecord(record: TimingInputRecord): boolean {
  const cache = record.cache
  if (cache === undefined) {
    return false
  }
  return (
    cache.buildReceipt.reused || cache.defaultStudioReceiptPresent || cache.astMutationCachePresent
  )
}

interface SamplePoint {
  readonly startedAtMs: number
  readonly durationMs: number
}

function addSample(
  groups: Map<
    string,
    { runnerKey: string; kind: TimingTargetKind; id: string; samples: SamplePoint[] }
  >,
  runnerKey: string,
  kind: TimingTargetKind,
  id: string,
  sample: SamplePoint,
): void {
  const key = `${runnerKey}:${kind}:${id}`
  let bucket = groups.get(key)
  if (bucket === undefined) {
    bucket = { runnerKey, kind, id, samples: [] }
    groups.set(key, bucket)
  }
  bucket.samples.push(sample)
}

function buildSeparateWindows(
  orderedSamples: readonly SamplePoint[],
  windowSize: number,
  budget: GateBudgetEntry,
): readonly TimingWindowStats[] {
  const fullWindowCount = Math.floor(orderedSamples.length / windowSize)
  if (fullWindowCount === 0) {
    return []
  }
  // Align non-overlapping windows to the newest sample so the trailing windows reflect the latest runs.
  const offset = orderedSamples.length - fullWindowCount * windowSize
  const windows: TimingWindowStats[] = []
  for (let index = 0; index < fullWindowCount; index += 1) {
    const start = offset + index * windowSize
    const slice = orderedSamples.slice(start, start + windowSize)
    const sortedDurations = slice.map((item) => item.durationMs).toSorted((a, b) => a - b)
    const medianMs = computeMedian(sortedDurations)
    const p95Ms = computePercentile(sortedDurations, 95)
    const exceededP95 = p95Ms > budget.p95Ms
    const exceededMedian = budget.medianMs !== undefined && medianMs > budget.medianMs
    windows.push({
      windowIndex: index,
      sampleCount: slice.length,
      startedAtMs: slice[0]?.startedAtMs ?? 0,
      endedAtMs: slice.at(-1)?.startedAtMs ?? 0,
      medianMs,
      p95Ms,
      exceededP95,
      exceededMedian,
      exceeded: exceededP95 || exceededMedian,
    })
  }
  return windows
}

function countTrailingExceededWindows(windows: readonly TimingWindowStats[]): number {
  let count = 0
  for (let index = windows.length - 1; index >= 0; index -= 1) {
    if (windows[index]?.exceeded === true) {
      count += 1
    } else {
      break
    }
  }
  return count
}

function buildAlertFromSummary(
  summary: TimingTargetSummary,
  consecutiveWindows: number,
): TimingAlert {
  const dedupeKey = `${summary.runnerKey}:${summary.kind}:${summary.id}`
  const offendingWindows = summary.windows.slice(-consecutiveWindows)
  const windowDescriptions = offendingWindows
    .map(
      (win, idx) =>
        `window ${idx + 1} (${win.sampleCount} runs, median=${Math.round(win.medianMs)}ms, p95=${Math.round(win.p95Ms)}ms)`,
    )
    .join('; ')
  const issueTitle = `Slow gate alert: ${summary.id} on ${summary.runnerKey} exceeded ${summary.budgetP95Ms}ms p95`
  const alertSummary = `${summary.label} (${summary.kind}:${summary.id}) on ${summary.runnerKey} exceeded p95 budget ${summary.budgetP95Ms}ms for ${summary.consecutiveExceededWindows} consecutive windows: ${windowDescriptions}.`
  return {
    dedupeKey,
    runnerKey: summary.runnerKey,
    kind: summary.kind,
    id: summary.id,
    label: summary.label,
    budgetP95Ms: summary.budgetP95Ms,
    budgetMedianMs: summary.budgetMedianMs,
    consecutiveExceededWindows: summary.consecutiveExceededWindows,
    windows: offendingWindows,
    issueTitle,
    summary: alertSummary,
  }
}

interface SampleGroup {
  readonly runnerKey: string
  readonly kind: TimingTargetKind
  readonly id: string
  readonly samples: SamplePoint[]
}

function resolveTargetStatus(
  consecutiveExceededWindows: number,
  consecutiveWindows: number,
): TimingTargetStatus {
  if (consecutiveExceededWindows >= consecutiveWindows) {
    return 'alert'
  }
  if (consecutiveExceededWindows > 0) {
    return 'watching'
  }
  return 'ok'
}

function filterTimingRecords(
  records: readonly TimingInputRecord[],
  warmCacheOnly: boolean,
): { readonly filtered: readonly TimingInputRecord[]; readonly skippedColdCacheCount: number } {
  if (!warmCacheOnly) {
    return { filtered: records, skippedColdCacheCount: 0 }
  }
  const filtered: TimingInputRecord[] = []
  let skippedColdCacheCount = 0
  for (const record of records) {
    if (isWarmCacheRecord(record)) {
      filtered.push(record)
    } else {
      skippedColdCacheCount += 1
    }
  }
  return { filtered, skippedColdCacheCount }
}

function collectSampleGroups(
  records: readonly TimingInputRecord[],
  config: GateBudgetsConfig,
): Map<string, SampleGroup> {
  const groups = new Map<string, SampleGroup>()
  for (const record of records) {
    const runnerKey = runnerTypeKey(record.runner)
    if (record.profile in config.profiles) {
      addSample(groups, runnerKey, 'profile', record.profile, {
        startedAtMs: record.startedAtMs,
        durationMs: record.durationMs,
      })
    }
    for (const step of record.steps) {
      if (
        step.status === 'not-reached' ||
        step.durationMs === null ||
        !isNonNegativeFinite(step.durationMs) ||
        !(step.id in config.steps)
      ) {
        continue
      }
      addSample(groups, runnerKey, 'step', step.id, {
        startedAtMs: step.startedAtMs ?? record.startedAtMs,
        durationMs: step.durationMs,
      })
    }
  }
  return groups
}

function summarizeSampleGroup(
  group: SampleGroup,
  budget: GateBudgetEntry,
  windowSize: number,
  consecutiveWindows: number,
): TimingTargetSummary {
  const ordered = group.samples.toSorted((a, b) => a.startedAtMs - b.startedAtMs)
  const rollingSlice = ordered.slice(-windowSize)
  const rollingSorted = rollingSlice.map((item) => item.durationMs).toSorted((a, b) => a - b)
  const windows = buildSeparateWindows(ordered, windowSize, budget)
  const consecutiveExceededWindows = countTrailingExceededWindows(windows)
  return {
    runnerKey: group.runnerKey,
    kind: group.kind,
    id: group.id,
    label: budget.label,
    budgetP95Ms: budget.p95Ms,
    budgetMedianMs: budget.medianMs ?? null,
    totalSamples: ordered.length,
    medianMs: computeMedian(rollingSorted),
    p95Ms: computePercentile(rollingSorted, 95),
    windows,
    consecutiveExceededWindows,
    status: resolveTargetStatus(consecutiveExceededWindows, consecutiveWindows),
  }
}

/**
 * Evaluates timing records against `config` over non-overlapping rolling windows per runner type.
 * Emits at most one deduplicated alert per `(runner, kind, id)` only when `consecutiveWindows`
 * separate consecutive windows exceed budget.
 */
export function evaluateTimings(
  records: readonly TimingInputRecord[],
  config: GateBudgetsConfig,
  options: EvaluateTimingsOptions = {},
): TimingAlertReport {
  const windowSize = options.windowSize ?? config.windowSize
  const consecutiveWindows = options.consecutiveWindows ?? config.consecutiveWindows
  const warmCacheOnly = options.warmCacheOnly ?? false
  if (!isPositiveInt(windowSize)) {
    throw new Error(`windowSize must be a positive integer (received ${String(windowSize)}).`)
  }
  if (!isPositiveInt(consecutiveWindows)) {
    throw new Error(
      `consecutiveWindows must be a positive integer (received ${String(consecutiveWindows)}).`,
    )
  }

  const { filtered, skippedColdCacheCount } = filterTimingRecords(records, warmCacheOnly)
  const groups = collectSampleGroups(filtered, config)
  const summaries: TimingTargetSummary[] = []
  const alerts: TimingAlert[] = []
  for (const key of Array.from(groups.keys()).sort(compareCodePoints)) {
    const group = groups.get(key)
    if (group === undefined) {
      continue
    }
    const budget = group.kind === 'profile' ? config.profiles[group.id] : config.steps[group.id]
    if (budget === undefined) {
      continue
    }
    const summary = summarizeSampleGroup(group, budget, windowSize, consecutiveWindows)
    summaries.push(summary)
    if (summary.status === 'alert') {
      alerts.push(buildAlertFromSummary(summary, consecutiveWindows))
    }
  }

  return {
    version: 1,
    windowSize,
    consecutiveWindows,
    warmCacheOnly,
    recordCount: filtered.length,
    skippedColdCacheCount,
    summaries,
    alerts,
    hasAlerts: alerts.length > 0,
  }
}

/** Filters alerts against already-open issue dedupe keys so scheduled jobs open at most one issue. */
export function selectNewAlerts(
  alerts: readonly TimingAlert[],
  openDedupeKeys: ReadonlySet<string>,
): readonly TimingAlert[] {
  return alerts.filter((alert) => !openDedupeKeys.has(alert.dedupeKey))
}

function parsePositiveIntFlag(raw: string, flagName: string): number {
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${flagName} must be a positive integer (received "${raw}").`)
  }
  return parsed
}

export function parseCheckTimingsArgs(
  args: readonly string[],
  root = resolve('.'),
): CheckTimingsCliOptions {
  const flagValue = (name: string): string | undefined =>
    args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
  const alertOnly = args.includes('--alert-only')
  const strict = args.includes('--strict')
  if (alertOnly && strict) {
    throw new Error('Cannot combine --alert-only and --strict.')
  }
  const dirArg = flagValue('dir')
  const budgetsArg = flagValue('budgets')
  const windowArg = flagValue('window')
  const consecutiveArg = flagValue('consecutive-windows')
  return {
    timingsDir:
      dirArg !== undefined ? resolve(root, dirArg) : join(root, '.verifiability-cache', 'timings'),
    budgetsPath:
      budgetsArg !== undefined
        ? resolve(root, budgetsArg)
        : join(root, 'docs', 'verifiability', 'gate-budgets.json'),
    ...(windowArg !== undefined ? { windowSize: parsePositiveIntFlag(windowArg, '--window') } : {}),
    ...(consecutiveArg !== undefined
      ? {
          consecutiveWindows: parsePositiveIntFlag(consecutiveArg, '--consecutive-windows'),
        }
      : {}),
    warmCacheOnly: args.includes('--warm-only'),
    alertOnly,
    strict,
    json: args.includes('--json'),
  }
}

export function formatTimingReport(report: TimingAlertReport, json = false): string {
  if (json) {
    return `${JSON.stringify(report, null, 2)}\n`
  }
  const lines = [
    `check-timings: ${report.recordCount} record(s), window=${report.windowSize}x${report.consecutiveWindows}, alerts=${report.alerts.length}`,
  ]
  for (const summary of report.summaries) {
    lines.push(
      `  [${summary.status}] ${summary.runnerKey} ${summary.kind}:${summary.id} median=${Math.round(summary.medianMs)}ms p95=${Math.round(summary.p95Ms)}ms budgetP95=${summary.budgetP95Ms}ms (n=${summary.totalSamples}, exceededWindows=${summary.consecutiveExceededWindows})`,
    )
  }
  for (const alert of report.alerts) {
    lines.push(`ALERT [${alert.dedupeKey}] ${alert.summary}`)
  }
  return `${lines.join('\n')}\n`
}

export function runCheckTimingsCli(
  args: readonly string[],
  root = resolve('.'),
): { readonly report: TimingAlertReport; readonly exitCode: number; readonly output: string } {
  const options = parseCheckTimingsArgs(args, root)
  const budgets = loadGateBudgets(options.budgetsPath)
  const records = loadTimingRecords(options.timingsDir)
  const report = evaluateTimings(records, budgets, {
    windowSize: options.windowSize,
    consecutiveWindows: options.consecutiveWindows,
    warmCacheOnly: options.warmCacheOnly,
  })
  const exitCode = options.strict && report.hasAlerts ? 1 : 0
  return {
    report,
    exitCode,
    output: formatTimingReport(report, options.json),
  }
}

if (import.meta.main) {
  try {
    const result = runCheckTimingsCli(process.argv.slice(2), resolve('.'))
    process.stdout.write(result.output)
    process.exit(result.exitCode)
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? (caught.stack ?? caught.message) : String(caught)
    process.stderr.write(`${detail}\n`)
    process.exit(1)
  }
}
