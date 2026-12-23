import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import type { FeatureInventory } from '../e2e/inventory/derive.ts'
import type { WorldBehaviorProvenance } from '../packages/e2e-world/src/provenance.ts'
import {
  collectFeatureInventorySection,
  collectGuaranteesSection,
  collectJdeDriftSection,
  collectJourneysSection,
  collectLiveLanes,
  collectPackageApiSection,
  collectProvenanceSection,
  collectTier0Section,
  readCachedPlaywrightResults,
  type ConfidenceLane,
  type FeatureInventorySection,
  type GuaranteesSection,
  type JdeDriftSection,
  type JourneysSection,
  type LiveLaneEntry,
  type PackageApiSection,
  type ProvenanceSection,
  type Tier0Section,
} from './confidence-report-collectors.ts'

// R8-P5 Per-Lane Confidence Report.
// Produces one deterministic JSON + Markdown artifact answering "everything works, or exactly
// what is broken, incomplete, or assumption-dependent" in clear product terms.

export type {
  ConfidenceLane,
  FeatureInventorySection,
  GuaranteesSection,
  JdeDriftSection,
  JourneysSection,
  LiveLaneEntry,
  PackageApiSection,
  ProvenanceSection,
  Tier0Section,
}

export type ConfidenceVerdict = 'verified' | 'verified-with-assumptions' | 'incomplete' | 'failed'

export interface ConfidenceReport {
  readonly schemaVersion: 1
  readonly lane: ConfidenceLane
  readonly verdict: ConfidenceVerdict
  readonly headline: string
  readonly features: FeatureInventorySection
  readonly packageApi: PackageApiSection
  readonly journeys: JourneysSection
  readonly tier0: Tier0Section
  readonly guarantees: GuaranteesSection
  readonly provenance: ProvenanceSection
  readonly jdeDrift: JdeDriftSection
  readonly liveLanes: readonly LiveLaneEntry[]
  readonly failures: readonly string[]
}

export interface GenerateConfidenceReportOptions {
  readonly root?: string | undefined
  readonly lane?: ConfidenceLane | undefined
  readonly cacheDir?: string | undefined
  readonly outDir?: string | undefined
  readonly write?: boolean | undefined
  readonly featureInventory?: FeatureInventory | undefined
  readonly worldBehaviors?: readonly WorldBehaviorProvenance[] | undefined
  readonly validStepIds?: ReadonlySet<string> | undefined
}

export interface ConfidenceCheckOptions {
  readonly strictAssumptions?: boolean | undefined
}

interface ReportSections {
  readonly lane: ConfidenceLane
  readonly features: FeatureInventorySection
  readonly packageApi: PackageApiSection
  readonly journeys: JourneysSection
  readonly tier0: Tier0Section
  readonly guarantees: GuaranteesSection
  readonly provenance: ProvenanceSection
  readonly jdeDrift: JdeDriftSection
  readonly liveLanes: readonly LiveLaneEntry[]
  readonly extraFailures: readonly string[]
}

function collectAllFailures(sections: ReportSections): readonly string[] {
  const all = [
    ...sections.extraFailures,
    ...sections.features.failures,
    ...sections.packageApi.failures,
    ...sections.journeys.failures,
    ...sections.tier0.failures,
    ...sections.guarantees.failures,
    ...sections.provenance.failures,
    ...sections.jdeDrift.failures,
  ]
  if (sections.lane === 'live') {
    for (const lane of sections.liveLanes) {
      if (lane.status === 'failed') {
        all.push(`Live lane ${lane.id} failed: ${lane.note}`)
      }
    }
  }
  return all
}

function collectIncompleteReasons(sections: ReportSections): readonly string[] {
  const reasons: string[] = []
  if (sections.features.status === 'not-run') {
    reasons.push('feature inventory witnesses not run')
  } else if (sections.features.status === 'incomplete') {
    reasons.push(`${sections.features.pending} pending feature(s)`)
  }
  if (sections.packageApi.status === 'not-run') {
    reasons.push('package API gate not run')
  }
  if (sections.journeys.status === 'not-run') {
    reasons.push('failure journeys J1-J10 not run')
  }
  if (sections.lane === 'live') {
    const unrun = sections.liveLanes.filter((lane) => lane.status !== 'passed')
    if (unrun.length > 0) {
      reasons.push(`live lanes not run: ${unrun.map((lane) => lane.id).join(', ')}`)
    }
  }
  return reasons
}

function computeVerdict(
  sections: ReportSections,
  failures: readonly string[],
  incompleteReasons: readonly string[],
): ConfidenceVerdict {
  const sectionFailed =
    failures.length > 0 ||
    sections.features.status === 'failed' ||
    sections.packageApi.status === 'failed' ||
    sections.journeys.status === 'failed' ||
    sections.tier0.status === 'failed' ||
    sections.guarantees.status === 'failed' ||
    sections.provenance.status === 'failed' ||
    sections.jdeDrift.status === 'failed'
  if (sectionFailed) {
    return 'failed'
  }
  if (incompleteReasons.length > 0) {
    return 'incomplete'
  }
  if (sections.provenance.assumptions.length > 0) {
    return 'verified-with-assumptions'
  }
  return 'verified'
}

function buildHeadline(
  sections: ReportSections,
  verdict: ConfidenceVerdict,
  failures: readonly string[],
  incompleteReasons: readonly string[],
): string {
  const laneTag = sections.lane
  if (verdict === 'failed') {
    const preview = failures.slice(0, 3).join('; ')
    const extra = failures.length > 3 ? ` (+${failures.length - 3} more)` : ''
    return `FAILED (${laneTag}): ${preview}${extra}`
  }
  if (verdict === 'incomplete') {
    return `INCOMPLETE (${laneTag}): ${incompleteReasons.join('; ')}`
  }
  const counts =
    `${sections.features.witnessed}/${sections.features.total} features, ` +
    `${sections.packageApi.witnessedRuntimeSymbols + sections.packageApi.witnessedTypeSymbols}/${sections.packageApi.totalSymbols} package APIs, ` +
    `${sections.journeys.passed}/${sections.journeys.required} journeys, ` +
    `${sections.tier0.kernelCount} Tier-0 kernels (${sections.tier0.caughtPct}% caught), ` +
    `${sections.jdeDrift.checked} JDE captures green`
  const liveNote =
    sections.lane === 'hermetic'
      ? '; rondo-qa live lanes not run in hermetic lane'
      : '; live lanes green'
  if (verdict === 'verified-with-assumptions') {
    return `VERIFIED WITH ASSUMPTIONS (${laneTag}): ${counts}; ${sections.provenance.assumed} assumed World behavior(s), ${sections.guarantees.totalGaps} open guarantee gap(s)${liveNote}`
  }
  return `VERIFIED (${laneTag}): ${counts}; 0 assumed World behaviors, ${sections.guarantees.totalGaps} open guarantee gap(s)${liveNote}`
}

export function shouldFailConfidenceCheck(
  report: ConfidenceReport,
  options: ConfidenceCheckOptions = {},
): boolean {
  if (report.verdict === 'failed' || report.verdict === 'incomplete') {
    return true
  }
  if (options.strictAssumptions === true && report.verdict === 'verified-with-assumptions') {
    return true
  }
  return false
}

function renderSummaryTable(report: ConfidenceReport): readonly string[] {
  const pkgWitnessed =
    report.packageApi.witnessedRuntimeSymbols + report.packageApi.witnessedTypeSymbols
  return [
    '## Summary',
    '',
    '| Area | Status | Evidence |',
    '| --- | --- | --- |',
    `| Feature inventory | ${report.features.status} | ${report.features.witnessed}/${report.features.total} witnessed, ${report.features.pending} pending, ${report.features.orphanedIds.length} orphaned |`,
    `| Package API inventory | ${report.packageApi.status} | ${pkgWitnessed}/${report.packageApi.totalSymbols} symbols (${report.packageApi.witnessedRuntimeSymbols}/${report.packageApi.runtimeSymbols} runtime, ${report.packageApi.witnessedTypeSymbols}/${report.packageApi.typeSymbols} type across ${report.packageApi.packages} packages / ${report.packageApi.entryPoints} entry points) |`,
    `| Failure journeys (J1-J10) | ${report.journeys.status} | ${report.journeys.passed}/${report.journeys.required} passed, ${report.journeys.failed} failed, ${report.journeys.missing} missing, ${report.journeys.notRun} not run |`,
    `| Tier-0 kernels | ${report.tier0.status} | ${report.tier0.kernelCount} kernels, ${report.tier0.killed}/${report.tier0.totalMutants} killed (${report.tier0.killedPct}%), ${report.tier0.caughtPct}% caught, ${report.tier0.survived} survived (Z3: ${report.tier0.z3Status}) |`,
    `| Guarantees (M1-M11, E1-E9) | ${report.guarantees.status} | ${report.guarantees.guaranteesCount} guarantees, ${report.guarantees.rulesCount} rules, ${report.guarantees.packagePromisesCount} package promises, ${report.guarantees.totalChecks} checks, ${report.guarantees.totalGaps} open gaps |`,
    `| World provenance | ${report.provenance.status} | ${report.provenance.recorded} recorded, ${report.provenance.documented} documented, ${report.provenance.assumed} assumed/inferred |`,
    `| JDE fixture drift | ${report.jdeDrift.status} | ${report.jdeDrift.checked} captured fixtures verified |`,
    '',
  ]
}

function renderJourneysMarkdown(report: ConfidenceReport): readonly string[] {
  const lines = [
    '## Failure Journeys (J1-J10)',
    '',
    '| Journey | Status | Tests |',
    '| --- | --- | --- |',
  ]
  for (const journey of report.journeys.items) {
    const testSummary =
      journey.tests.length === 0
        ? '(missing)'
        : journey.tests.map((test) => `${test.title} [${test.status}]`).join('<br>')
    lines.push(`| ${journey.id} | ${journey.status} | ${testSummary} |`)
  }
  lines.push('')
  return lines
}

function renderTier0Markdown(report: ConfidenceReport): readonly string[] {
  const lines = [
    '## Tier-0 Kernels',
    '',
    `- Operator set: \`${report.tier0.operatorVersion}\` · Floor: ${report.tier0.floor}`,
    `- Z3 status: \`${report.tier0.z3Status}\` — ${report.tier0.z3Note}`,
    '',
    '| Kernel | Guarantee | Mutants | Killed % | Caught % | Survived | Status |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ]
  for (const kernel of report.tier0.kernels) {
    lines.push(
      `| \`${kernel.id}\` | ${kernel.guarantee} | ${kernel.total} | ${kernel.killedPct}% | ${kernel.caughtPct}% | ${kernel.survived} | ${kernel.status} |`,
    )
  }
  lines.push('')
  return lines
}

function renderAssumptionsAndLiveLanesMarkdown(report: ConfidenceReport): readonly string[] {
  const lines = ['## World Provenance & Assumed Behaviors', '']
  if (report.provenance.assumptions.length === 0) {
    lines.push('No assumed or inferred World behaviors remain.')
  } else {
    lines.push(
      `The following ${report.provenance.assumptions.length} fake behavior(s) in \`packages/e2e-world/src/provenance.ts\` are not yet captured from live JDE:`,
    )
    lines.push('')
    for (const item of report.provenance.assumptions) {
      lines.push(`- \`${item.id}\` (\`${item.provenance}\`): ${item.description}`)
    }
  }
  lines.push(
    '',
    '## External Live & Target Lanes (`rondo-qa`)',
    '',
    '| Lane | Status | Notes |',
    '| --- | --- | --- |',
  )
  for (const lane of report.liveLanes) {
    lines.push(`| \`${lane.id}\` | \`${lane.status}\` | ${lane.label} — ${lane.note} |`)
  }
  lines.push('')
  return lines
}

function renderGuaranteesMarkdown(report: ConfidenceReport): readonly string[] {
  const lines = ['## Guarantees & Open Gaps', '']
  if (report.guarantees.openGaps.length === 0) {
    lines.push('No open guarantee gaps recorded.')
  } else {
    for (const gap of report.guarantees.openGaps) {
      lines.push(`- **${gap.id}** (${gap.title}): ${gap.reason}`)
    }
  }
  lines.push('')
  return lines
}

export function renderConfidenceReportMarkdown(report: ConfidenceReport): string {
  const lines: string[] = [
    `# Rondo Confidence Report (${report.lane} lane)`,
    '',
    `**Verdict:** \`${report.verdict}\``,
    '',
    `${report.headline}`,
    '',
  ]
  if (report.failures.length > 0) {
    lines.push('## Blocking Failures', '')
    for (const failure of report.failures) {
      lines.push(`- ${failure}`)
    }
    lines.push('')
  }
  lines.push(
    ...renderSummaryTable(report),
    ...renderJourneysMarkdown(report),
    ...renderTier0Markdown(report),
    ...renderGuaranteesMarkdown(report),
    ...renderAssumptionsAndLiveLanesMarkdown(report),
  )
  return `${lines.join('\n')}`
}

export function confidenceReportPaths(
  outDir: string,
  lane: ConfidenceLane,
): { readonly jsonPath: string; readonly markdownPath: string } {
  return {
    jsonPath: join(outDir, `confidence-report-${lane}.json`),
    markdownPath: join(outDir, `confidence-report-${lane}.md`),
  }
}

export function generateConfidenceReport(
  options: GenerateConfidenceReportOptions = {},
): ConfidenceReport {
  const root = resolve(options.root ?? '.')
  const lane: ConfidenceLane = options.lane ?? 'hermetic'
  const cacheDir = resolve(options.cacheDir ?? join(root, '.verifiability-cache'))
  const outDir = resolve(options.outDir ?? cacheDir)
  const extraFailures: string[] = []
  const playwrightCache = readCachedPlaywrightResults(cacheDir, extraFailures)
  const collectorOptions = {
    root,
    cacheDir,
    lane,
    featureInventory: options.featureInventory,
    worldBehaviors: options.worldBehaviors,
    validStepIds: options.validStepIds,
  }
  const sections: ReportSections = {
    lane,
    features: collectFeatureInventorySection(collectorOptions, playwrightCache),
    packageApi: collectPackageApiSection(collectorOptions),
    journeys: collectJourneysSection(collectorOptions, playwrightCache),
    tier0: collectTier0Section(collectorOptions),
    guarantees: collectGuaranteesSection(collectorOptions),
    provenance: collectProvenanceSection(collectorOptions),
    jdeDrift: collectJdeDriftSection(collectorOptions),
    liveLanes: collectLiveLanes(collectorOptions, extraFailures),
    extraFailures,
  }
  const failures = collectAllFailures(sections)
  const incompleteReasons = collectIncompleteReasons(sections)
  const verdict = computeVerdict(sections, failures, incompleteReasons)
  const headline = buildHeadline(sections, verdict, failures, incompleteReasons)
  const report: ConfidenceReport = {
    schemaVersion: 1,
    lane,
    verdict,
    headline,
    features: sections.features,
    packageApi: sections.packageApi,
    journeys: sections.journeys,
    tier0: sections.tier0,
    guarantees: sections.guarantees,
    provenance: sections.provenance,
    jdeDrift: sections.jdeDrift,
    liveLanes: sections.liveLanes,
    failures,
  }
  if (options.write === true) {
    mkdirSync(outDir, { recursive: true })
    const { jsonPath, markdownPath } = confidenceReportPaths(outDir, lane)
    writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    writeFileSync(markdownPath, renderConfidenceReportMarkdown(report), 'utf8')
  }
  return report
}

interface ParsedCliArgs {
  readonly lane: ConfidenceLane
  readonly outDir?: string | undefined
  readonly cacheDir?: string | undefined
  readonly check: boolean
  readonly strictAssumptions: boolean
}

export function parseConfidenceCliArgs(argv: readonly string[]): ParsedCliArgs {
  let lane: ConfidenceLane = 'hermetic'
  let outDir: string | undefined
  let cacheDir: string | undefined
  let check = false
  let strictAssumptions = false
  for (const arg of argv) {
    if (arg.startsWith('--lane=')) {
      const value = arg.slice('--lane='.length)
      if (value !== 'hermetic' && value !== 'live') {
        throw new Error(`Invalid --lane="${value}". Expected "hermetic" or "live".`)
      }
      lane = value
    } else if (arg.startsWith('--out=')) {
      outDir = arg.slice('--out='.length)
    } else if (arg.startsWith('--cache=')) {
      cacheDir = arg.slice('--cache='.length)
    } else if (arg === '--check') {
      check = true
    } else if (arg === '--strict-assumptions') {
      strictAssumptions = true
    } else {
      throw new Error(`Unknown argument "${arg}".`)
    }
  }
  return { lane, outDir, cacheDir, check, strictAssumptions }
}

function main(): void {
  const args = parseConfidenceCliArgs(process.argv.slice(2))
  const root = resolve('.')
  const report = generateConfidenceReport({
    root,
    lane: args.lane,
    cacheDir: args.cacheDir,
    outDir: args.outDir,
    write: true,
  })
  const failed =
    args.check && shouldFailConfidenceCheck(report, { strictAssumptions: args.strictAssumptions })
  const prefix = failed ? 'FAIL' : 'ok  '
  process.stdout.write(`${prefix} confidence-report [${report.lane}]: ${report.headline}\n`)
  if (failed) {
    for (const failure of report.failures) {
      process.stderr.write(`FAIL ${failure}\n`)
    }
    process.exitCode = 1
  }
}

if (import.meta.main) {
  try {
    main()
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    process.stderr.write(`FAIL ${detail}\n`)
    process.exit(1)
  }
}
