import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  absorbLiveStudioEdits,
  applyOverlayPolicyToComparison,
  compareEnvironmentChain,
  compareEnvironmentClosure,
  computeSourceFingerprint,
  createUnderstandEngine,
  diffOrchestrationToPatches,
  exportCabImpactReport,
  formatCncCompareReportMarkdown,
  isWriteAllowedEnvironment,
  parseContractTestSuite,
  parseOrchestrationMetadata,
  parseOverlayPolicy,
  planThreeWayGitOpsMerge,
  rehydrateUdoFromGitFiles,
  runContractSuiteWithProfile,
  runContractTestSuiteFile,
  serializeUdoToGitFiles,
  STUDIO_COMPONENTS,
  verifyOrchestratorWorkspace,
  type ContractCiProfile,
  type GitUdoRecord,
  type OverlayPolicy,
  type StepKey,
  type StudioComponentId,
  type StudioReadClient,
  type StudioReadCoverage,
  type StudioUdoType,
} from '../packages/rondo-orchestrator/src/core.ts'
import {
  createRedactor,
  loadCliStudioEnv,
  localStamp,
  openStudio,
  readCatalog,
  type Redactor,
  type StudioConnection,
  type StudioConnectionInfo,
  type StudioProvenance,
  type StudioRuntime,
} from './studio-connection.ts'

// Git-native JDE Orchestrator Studio CLI (`pnpm orch:pull | orch:diff | orch:verify | orch:push`).
// `pull` and `diff` read live AIS (E1_STUDIO_* or AIS_* settings) unless `--sample` is given.

function parseFlag(args: readonly string[], prefix: string, fallback: string): string {
  const found = args.find((a) => a.startsWith(prefix))
  return found ? found.slice(prefix.length) : fallback
}

function walkUdoJsonFiles(dir: string): string[] {
  if (!existsSync(dir)) {
    return []
  }
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkUdoJsonFiles(full))
    } else if (entry.isFile() && entry.name.endsWith('.udo.json')) {
      out.push(full)
    }
  }
  return out.sort()
}

function loadWorkspaceRecords(dir: string): GitUdoRecord[] {
  const records: GitUdoRecord[] = []
  for (const jsonPath of walkUdoJsonFiles(dir)) {
    const groovyPath = jsonPath.replace(/\.udo\.json$/, '.groovy')
    const groovyContent = existsSync(groovyPath) ? readFileSync(groovyPath, 'utf8') : undefined
    records.push(rehydrateUdoFromGitFiles(readFileSync(jsonPath, 'utf8'), groovyContent))
  }
  return records
}

interface CommandOutcome {
  readonly code: number
  readonly lines: readonly string[]
  readonly data: Readonly<Record<string, unknown>>
  readonly errors?: readonly string[] | undefined
}

async function pullWorkspace(client: StudioReadClient, outDir: string): Promise<CommandOutcome> {
  let fileCount = 0
  let udoCount = 0
  const families = STUDIO_COMPONENTS.map((desc) => desc.id)
  const { trees, coverage, complete } = await readCatalog(client, families)
  for (const { componentId, items } of trees) {
    for (const item of items) {
      const single = await client.getSingleUdo(item.udoType, item.omwObjectName)
      udoCount += 1
      const baseDest = join(outDir, '.rondo-base', `${componentId}--${item.omwObjectName}.json`)
      mkdirSync(dirname(baseDest), { recursive: true })
      writeFileSync(baseDest, `${JSON.stringify(single.metaData, null, 2)}\n`, 'utf8')
      for (const file of serializeUdoToGitFiles(componentId, single)) {
        const dest = join(outDir, file.path)
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSync(dest, file.content, 'utf8')
        fileCount += 1
      }
    }
  }
  const summary = `Pulled ${udoCount} UDO(s) into ${fileCount} deterministic Git file(s) under ${outDir}`
  const lines = complete
    ? [summary]
    : [summary, 'Pull is incomplete. Check the coverage lines above.']
  return { code: complete ? 0 : 1, lines, data: { coverage, udoCount, fileCount, dir: outDir } }
}

type CatalogTree = Awaited<ReturnType<typeof readCatalog>>['trees'][number]

interface Drift {
  readonly status: 'M' | 'A' | '?'
  readonly componentId: string
  readonly omwObjectName: string
  readonly detail: string
}

async function compareRecord(
  client: StudioReadClient,
  rec: GitUdoRecord,
  tree: CatalogTree | undefined,
  redactor: Redactor,
): Promise<Drift | undefined> {
  const { omwObjectName } = rec.udo
  const found = { componentId: rec.componentId, omwObjectName }
  const listed = tree?.items.some((item) => item.omwObjectName === omwObjectName)
  if (!listed && tree?.coverage.diagnostic === '') {
    return { ...found, status: 'A', detail: `not in the ${client.environment} catalog` }
  }
  try {
    const remote = await client.getSingleUdo(
      rec.udo.udoType as Parameters<StudioReadClient['getSingleUdo']>[0],
      omwObjectName,
    )
    const localFp = computeSourceFingerprint(rec.udo.metaData)
    const remoteFp = computeSourceFingerprint(remote.metaData)
    if (localFp === remoteFp) {
      return undefined
    }
    let semanticSummary = ''
    if (rec.componentId === 'orchestration') {
      const localDoc = parseOrchestrationMetadata(rec.udo.metaData, rec.udo)
      const patches = diffOrchestrationToPatches({
        ...localDoc,
        rawSnapshot: remote.metaData,
      })
      const changedPaths = patches
        .slice(0, 4)
        .map((p) =>
          p.path
            .map((seg) =>
              typeof seg === 'string' || typeof seg === 'number'
                ? String(seg)
                : JSON.stringify(seg),
            )
            .join('.'),
        )
        .join(', ')
      semanticSummary =
        patches.length > 0
          ? `; ${patches.length} patch(es): ${changedPaths}${patches.length > 4 ? ', …' : ''}`
          : ''
    }
    const detail = `${remoteFp.slice(0, 8)} → ${localFp.slice(0, 8)}${semanticSummary}`
    return { ...found, status: 'M', detail }
  } catch (caught: unknown) {
    return { ...found, status: '?', detail: `could not read: ${redactor.message(caught)}` }
  }
}

interface StagedFileCommit {
  readonly targetPath: string
  readonly tmpPath: string
  readonly hadOriginal: boolean
  readonly originalContent?: Buffer | undefined
}

function unlinkBestEffort(path: string): void {
  try {
    if (existsSync(path)) {
      unlinkSync(path)
    }
  } catch {
    // Best-effort temp cleanup.
  }
}

function stageFilesForCommit(
  writes: readonly { readonly path: string; readonly content: string }[],
): StagedFileCommit[] {
  const staged: StagedFileCommit[] = []
  try {
    for (const [i, entry] of writes.entries()) {
      mkdirSync(dirname(entry.path), { recursive: true })
      const hadOriginal = existsSync(entry.path)
      const originalContent = hadOriginal ? readFileSync(entry.path) : undefined
      const tmpPath = `${entry.path}.tmp.${process.pid}.${Date.now()}.${i}.${Math.random().toString(36).slice(2, 8)}`
      writeFileSync(tmpPath, entry.content, 'utf8')
      staged.push({ targetPath: entry.path, tmpPath, hadOriginal, originalContent })
    }
    return staged
  } catch (stageErr: unknown) {
    for (const item of staged) {
      unlinkBestEffort(item.tmpPath)
    }
    throw stageErr
  }
}

class AbsorbRollbackError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'AbsorbRollbackError'
  }
}

function isEnoentError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { readonly code?: unknown }).code === 'ENOENT'
  )
}

function rollbackCommittedFiles(
  committed: readonly StagedFileCommit[],
  staged: readonly StagedFileCommit[],
): readonly string[] {
  const rollbackErrors: string[] = []
  for (const done of [...committed].reverse()) {
    try {
      if (done.hadOriginal && done.originalContent !== undefined) {
        writeFileSync(done.targetPath, done.originalContent)
      } else {
        try {
          unlinkSync(done.targetPath)
        } catch (unlinkErr: unknown) {
          if (!isEnoentError(unlinkErr)) {
            throw unlinkErr
          }
        }
      }
    } catch (restoreErr: unknown) {
      rollbackErrors.push(
        `${done.targetPath}: ${restoreErr instanceof Error ? restoreErr.message : String(restoreErr)}`,
      )
    }
  }
  for (const item of staged) {
    unlinkBestEffort(item.tmpPath)
  }
  return rollbackErrors
}

function commitFilesAtomicallyWithRollback(
  writes: readonly { readonly path: string; readonly content: string }[],
): void {
  const staged = stageFilesForCommit(writes)
  const committed: StagedFileCommit[] = []
  try {
    for (const item of staged) {
      renameSync(item.tmpPath, item.targetPath)
      committed.push(item)
    }
  } catch (commitErr: unknown) {
    const rollbackErrors = rollbackCommittedFiles(committed, staged)
    if (rollbackErrors.length > 0) {
      const primary = commitErr instanceof Error ? commitErr.message : String(commitErr)
      throw new AbsorbRollbackError(
        `${primary} (rollback also encountered restore error(s): ${rollbackErrors.join('; ')})`,
        { cause: commitErr },
      )
    }
    throw commitErr
  }
}

function parseBaselineMetaJson(rawText: string, basePath: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(rawText)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      `Invalid 3-way baseline "${basePath}": expected a JSON object matching UDO metaData.`,
    )
  }
  return parsed as Record<string, unknown>
}

function finalizeStagedAbsorb(options: {
  readonly absorb: boolean
  readonly failedReads: number
  readonly stagedAbsorbWrites: readonly { readonly path: string; readonly content: string }[]
  readonly stagedAbsorbLines: readonly string[]
  readonly lines: string[]
  readonly errors: string[]
  readonly redactor: Redactor
}): number {
  const { absorb, failedReads, stagedAbsorbWrites, stagedAbsorbLines, lines, errors, redactor } =
    options
  if (!absorb) {
    return failedReads
  }
  if (failedReads > 0) {
    const msg = 'Aborted --absorb with zero files written because one or more UDO reads failed.'
    lines.push(msg)
    errors.push(msg)
    return failedReads
  }
  if (stagedAbsorbWrites.length === 0) {
    return 0
  }
  try {
    commitFilesAtomicallyWithRollback(stagedAbsorbWrites)
    lines.push(...stagedAbsorbLines)
    return 0
  } catch (caught: unknown) {
    const prefix =
      caught instanceof AbsorbRollbackError
        ? '? absorb commit failed with incomplete rollback:'
        : '? absorb commit failed (rolled back):'
    const msg = `${prefix} ${redactor.message(caught)}`
    lines.push(msg)
    errors.push(msg)
    return failedReads + 1
  }
}

async function runThreeWayDiffForRecords(
  client: StudioReadClient,
  dir: string,
  records: readonly GitUdoRecord[],
  absorb: boolean,
  redactor: Redactor,
): Promise<CommandOutcome> {
  const plans: unknown[] = []
  const lines: string[] = []
  const errors: string[] = []
  const stagedAbsorbWrites: { readonly path: string; readonly content: string }[] = []
  const stagedAbsorbLines: string[] = []
  let conflictsTotal = 0
  let failedReads = 0
  for (const rec of records) {
    try {
      const remote = await client.getSingleUdo(
        rec.udo.udoType as Parameters<StudioReadClient['getSingleUdo']>[0],
        rec.udo.omwObjectName,
      )
      const basePath = join(dir, '.rondo-base', `${rec.componentId}--${rec.udo.omwObjectName}.json`)
      if (!existsSync(basePath)) {
        throw new Error(
          `Missing 3-way baseline "${basePath}". Run "orch pull" first to seed .rondo-base before using --three-way or --absorb.`,
        )
      }
      const baseMeta = parseBaselineMetaJson(readFileSync(basePath, 'utf8'), basePath)
      const plan = planThreeWayGitOpsMerge({
        base: baseMeta,
        desired: rec.udo.metaData,
        live: remote.metaData,
      })
      if (absorb) {
        const absorbed = absorbLiveStudioEdits(plan, remote.metaData)
        const files = serializeUdoToGitFiles(rec.componentId, {
          ...rec.udo,
          metaData: absorbed.nextDesired as Record<string, unknown>,
        })
        stagedAbsorbWrites.push(
          ...files.map((f) => ({ path: join(dir, f.path), content: f.content })),
          { path: basePath, content: `${JSON.stringify(absorbed.nextBase, null, 2)}\n` },
        )
        stagedAbsorbLines.push(
          `ABSORBED ${rec.componentId}/${rec.udo.omwObjectName} (${absorbed.absorbedPaths.length} path(s))`,
        )
        plans.push({ omwObjectName: rec.udo.omwObjectName, status: plan.status, absorbed })
      } else {
        conflictsTotal += plan.conflicts.length
        lines.push(
          `${plan.status.toUpperCase()} ${rec.componentId}/${rec.udo.omwObjectName} (git:${plan.gitChangedPaths.length} live:${plan.liveAbsorbedPaths.length} conflicts:${plan.conflicts.length})`,
        )
        plans.push({ omwObjectName: rec.udo.omwObjectName, plan })
      }
    } catch (caught: unknown) {
      failedReads += 1
      const msg = `? ${rec.componentId}/${rec.udo.omwObjectName}: ${redactor.message(caught)}`
      lines.push(msg)
      errors.push(msg)
    }
  }
  const finalFailures = finalizeStagedAbsorb({
    absorb,
    failedReads,
    stagedAbsorbWrites,
    stagedAbsorbLines,
    lines,
    errors,
    redactor,
  })
  const code = finalFailures > 0 || (!absorb && conflictsTotal > 0) ? 1 : 0
  return {
    code,
    lines,
    data: { threeWay: true, absorb, conflictsTotal, plans },
    ...(errors.length > 0 ? { errors } : {}),
  }
}

async function diffWorkspace(
  client: StudioReadClient,
  dir: string,
  redactor: Redactor,
  args: readonly string[] = [],
): Promise<CommandOutcome> {
  const records = loadWorkspaceRecords(dir)
  if (args.includes('--three-way') || args.includes('--absorb')) {
    return runThreeWayDiffForRecords(client, dir, records, args.includes('--absorb'), redactor)
  }
  const families = new Set(records.map((rec) => rec.componentId))
  const { trees, coverage, complete } = await readCatalog(client, families)
  const changes: Drift[] = []
  for (const rec of records) {
    const tree = trees.find((t) => t.componentId === rec.componentId)
    const drift = await compareRecord(client, rec, tree, redactor)
    if (drift) {
      changes.push(drift)
    }
  }
  const unread = changes.filter((c) => c.status === '?').length
  const lines = changes.map((c) => `${c.status}  ${c.componentId}/${c.omwObjectName} (${c.detail})`)
  if (unread > 0 || !complete) {
    lines.push(`Diff is incomplete: ${unread} of ${records.length} UDO(s) could not be compared.`)
  } else if (changes.length === 0) {
    lines.push(`No drift across ${records.length} UDO(s).`)
  } else {
    lines.push(`${changes.length} of ${records.length} UDO(s) differ from ${client.environment}.`)
  }
  const code = unread > 0 || !complete ? 1 : 0
  return { code, lines, data: { coverage, changes, checkedUdos: records.length } }
}

function walkSuiteJsonFiles(dir: string): string[] {
  if (!existsSync(dir)) {
    return []
  }
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkSuiteJsonFiles(full))
    } else if (entry.isFile() && entry.name.endsWith('.contract.test.json')) {
      out.push(full)
    }
  }
  return out.sort()
}

interface ContractSuiteSummary {
  readonly file: string
  readonly omwObjectName: string
  readonly passed: boolean
  readonly executedCount: number
  readonly skippedCount: number
}

function parseContractProfileFlag(args: readonly string[]): ContractCiProfile | undefined {
  const bareIndex = args.indexOf('--profile')
  if (bareIndex !== -1) {
    throw new Error(
      'Use "--profile=<value>" (dry-run | fixture | live-read | live-write); bare "--profile" is not permitted.',
    )
  }
  const flag = args.find((a) => a.startsWith('--profile='))
  if (flag === undefined) {
    return undefined
  }
  const raw = flag.slice('--profile='.length).trim()
  if (raw === 'dry-run' || raw === 'fixture' || raw === 'live-read' || raw === 'live-write') {
    return raw
  }
  throw new Error(
    `Unknown or empty contract profile "${raw}". Expected dry-run | fixture | live-read | live-write.`,
  )
}

function runProfiledContractSuite(
  file: string,
  suite: ReturnType<typeof parseContractTestSuite>,
  doc: ReturnType<typeof parseOrchestrationMetadata>,
  profileArgs: {
    readonly profile: ContractCiProfile
    readonly environment?: string | undefined
    readonly fixtureFingerprint?: string | undefined
    readonly ticketId?: string | undefined
    readonly mustReadOnly?: boolean | undefined
    readonly hasDurableJournal?: boolean | undefined
  },
): { readonly summary: ContractSuiteSummary; readonly lines: readonly string[] } {
  const profiled = runContractSuiteWithProfile({
    profile: profileArgs.profile,
    doc,
    suite: { version: 1, cases: suite.cases },
    stepKeyOf: (step) => step.id as StepKey,
    fixtureFingerprint: profileArgs.fixtureFingerprint || undefined,
    environment: profileArgs.environment || undefined,
    ticketId: profileArgs.ticketId || undefined,
    mustReadOnly: profileArgs.mustReadOnly,
    hasDurableJournal: profileArgs.hasDurableJournal,
  })
  const blockedSuffix = profiled.blockedReason ? ` — ${profiled.blockedReason}` : ''
  const line = `${profiled.passed ? 'PASS' : 'FAIL'} [${profiled.profile}] ${suite.orchestrationName} (${suite.omwObjectName}): ${profiled.executedAssertions} executed, ${profiled.skippedAssertions} skipped${blockedSuffix}`
  return {
    summary: {
      file,
      omwObjectName: suite.omwObjectName,
      passed: profiled.passed,
      executedCount: profiled.executedAssertions,
      skippedCount: profiled.skippedAssertions,
    },
    lines: [line],
  }
}

function runSingleContractSuite(
  file: string,
  dir: string,
  byOmw: ReadonlyMap<string, GitUdoRecord>,
  profileArgs?: {
    readonly profile?: ContractCiProfile | undefined
    readonly environment?: string | undefined
    readonly fixtureFingerprint?: string | undefined
    readonly ticketId?: string | undefined
    readonly mustReadOnly?: boolean | undefined
    readonly hasDurableJournal?: boolean | undefined
  },
): { readonly summary: ContractSuiteSummary; readonly lines: readonly string[] } {
  const suite = parseContractTestSuite(readFileSync(file, 'utf8'))
  const record = byOmw.get(suite.omwObjectName)
  if (!record) {
    return {
      summary: {
        file,
        omwObjectName: suite.omwObjectName,
        passed: false,
        executedCount: 0,
        skippedCount: suite.cases.length,
      },
      lines: [`FAIL ${suite.omwObjectName}: UDO not found in workspace ${dir}`],
    }
  }
  const doc = parseOrchestrationMetadata(record.udo.metaData, record.udo)
  if (profileArgs?.profile !== undefined) {
    return runProfiledContractSuite(file, suite, doc, {
      ...profileArgs,
      profile: profileArgs.profile,
    })
  }
  const runReport = runContractTestSuiteFile(doc, suite, (step) => step.id as StepKey)
  const lines = [
    `${runReport.passed ? 'PASS' : 'FAIL'} ${suite.orchestrationName} (${suite.omwObjectName}): ${runReport.executedCount} executed, ${runReport.skippedCount} skipped`,
  ]
  for (const c of runReport.results) {
    if (!c.passed) {
      const reasons = c.assertions
        .filter((a) => !a.passed && !a.skipped)
        .map((a) => a.message)
        .join('; ')
      lines.push(`  ✗ ${c.caseName}: ${reasons || c.skipReason || 'failed'}`)
    }
  }
  return {
    summary: {
      file,
      omwObjectName: suite.omwObjectName,
      passed: runReport.passed,
      executedCount: runReport.executedCount,
      skippedCount: runReport.skippedCount,
    },
    lines,
  }
}

function runContractTestsCommand(
  dir: string,
  explicitSuite: string,
  args: readonly string[] = [],
): CommandOutcome {
  const suiteFiles = explicitSuite ? [resolve(explicitSuite)] : walkSuiteJsonFiles(dir)
  if (suiteFiles.length === 0) {
    return failed(`No *.contract.test.json suites found under ${dir}.`)
  }
  const profile = parseContractProfileFlag(args)
  const profileArgs = {
    profile,
    environment: parseFlag(args, '--env=', '').trim(),
    fixtureFingerprint: parseFlag(args, '--fixture-fingerprint=', '').trim(),
    ticketId: parseFlag(args, '--ticket=', '').trim(),
    mustReadOnly: args.includes('--must-read-only'),
    hasDurableJournal: args.includes('--durable-journal'),
  }
  const byOmw = new Map(loadWorkspaceRecords(dir).map((r) => [r.udo.omwObjectName, r]))
  const lines: string[] = []
  const suiteReports: ContractSuiteSummary[] = []
  let allPassed = true

  for (const file of suiteFiles) {
    const single = runSingleContractSuite(file, dir, byOmw, profileArgs)
    if (!single.summary.passed) {
      allPassed = false
    }
    suiteReports.push(single.summary)
    lines.push(...single.lines)
  }
  lines.push(`Contract Tests: ${allPassed ? 'PASS' : 'FAIL'} (${suiteReports.length} suite(s))`)
  return { code: allPassed ? 0 : 1, lines, data: { suites: suiteReports, ok: allPassed, profile } }
}

function runVerifyGate(dir: string): CommandOutcome {
  const report = verifyOrchestratorWorkspace({ records: loadWorkspaceRecords(dir) })
  const lines = report.findings.map(
    (f) => `[${f.severity.toUpperCase()}] (${f.gate}) ${f.omwObjectName} ${f.code}: ${f.message}`,
  )
  lines.push(
    `PR Quality Gate: ${report.ok ? 'PASS' : 'FAIL'} (${report.checkedUdos} UDOs, ${report.errorCount} errors, ${report.warningCount} warnings)`,
  )
  return { code: report.ok ? 0 : 1, lines, data: { report } }
}

function runPushDryPlan(dir: string, targetEnv: string): CommandOutcome {
  if (!targetEnv) {
    throw new Error('Name the target environment with --env=.')
  }
  if (!isWriteAllowedEnvironment(targetEnv)) {
    throw new Error(
      `Blocked: direct Studio push is not permitted for "${targetEnv}". Promote via OMW.`,
    )
  }
  const verified = runVerifyGate(dir)
  if (verified.code !== 0) {
    return verified
  }
  const count = loadWorkspaceRecords(dir).length
  const ready = `Verified ${count} UDO(s) ready to stage for ${targetEnv} (use --dry-run or connect live AIS session).`
  return { code: 0, lines: [...verified.lines, ready], data: { ...verified.data, targetEnv } }
}

interface Stamp {
  readonly provenance: StudioProvenance
  readonly connection?: StudioConnectionInfo | undefined
}

function coverageLine(row: StudioReadCoverage): string {
  const skipped = row.skippedCount ? `, ${row.skippedCount} skipped` : ''
  const why = row.diagnostic ? `: ${row.diagnostic}` : ''
  return `coverage ${row.scope}: ${row.status}${skipped}${why}`
}

function stampLines({ provenance, connection }: Stamp): string[] {
  const lines = [`provenance: ${provenance}`]
  if (connection) {
    const unconfirmed = connection.environmentConfirmed === false ? ' (not confirmed by AIS)' : ''
    lines.push(`origin: ${connection.origin}`)
    lines.push(`environment: ${connection.environment}${unconfirmed}`)
  }
  return lines
}

function report(command: string, json: boolean, stamp: Stamp, outcome: CommandOutcome): void {
  const { code, lines, data, errors = [] } = outcome
  if (json) {
    const head = { command, ok: code === 0, provenance: stamp.provenance, ...stamp.connection }
    const body = { ...head, ...data, ...(errors.length ? { errors } : {}) }
    process.stdout.write(`${JSON.stringify(body, null, 2)}\n`)
    return
  }
  const coverage = (data['coverage'] ?? []) as readonly StudioReadCoverage[]
  const results = [...coverage.map(coverageLine), ...lines]
  if (results.length) {
    process.stdout.write(`${[...stampLines(stamp), ...results].join('\n')}\n`)
  }
  if (errors.length) {
    process.stderr.write(`${[...stampLines(stamp), ...errors].join('\n')}\n`)
  }
}

function failed(...errors: string[]): CommandOutcome {
  return { code: 1, lines: [], data: {}, errors }
}

function parseUdoTypeFlag(
  args: readonly string[],
  fallback: StudioUdoType = 'ORCH',
): StudioUdoType {
  const raw = parseFlag(args, '--type=', fallback).trim().toUpperCase()
  const match = STUDIO_COMPONENTS.find((c) => c.udoType === raw)
  if (!match) {
    throw new Error(`Unknown UDO type "${raw}".`)
  }
  return match.udoType
}

function parseDepthFlag(args: readonly string[]): number {
  const raw = parseFlag(args, '--depth=', '4').trim()
  const depth = Number.parseInt(raw, 10)
  if (!Number.isSafeInteger(depth) || depth < 0 || depth > 16) {
    throw new Error('--depth= must be an integer between 0 and 16.')
  }
  return depth
}

async function runCatalogCommand(
  client: StudioReadClient,
  args: readonly string[],
): Promise<CommandOutcome> {
  const all = args.includes('--all')
  const requestedFamily = parseFlag(args, '--family=', 'orchestration') as StudioComponentId
  const families = all ? STUDIO_COMPONENTS.map((c) => c.id) : [requestedFamily]
  if (!all && !STUDIO_COMPONENTS.some((c) => c.id === requestedFamily)) {
    throw new Error(`Unknown family "${requestedFamily}".`)
  }
  const { trees, coverage, complete } = await readCatalog(client, families)
  const items = trees.flatMap((t) => t.items)
  const lines = items.map(
    (item) => `${item.componentId}/${item.omwObjectName}  ${item.name}  [${item.lifecycle}]`,
  )
  lines.push(`Listed ${items.length} UDO(s) across ${families.length} family(ies).`)
  return { code: complete ? 0 : 1, lines, data: { items, coverage, complete } }
}

async function runInventoryCommand(client: StudioReadClient): Promise<CommandOutcome> {
  const families = STUDIO_COMPONENTS.map((c) => c.id)
  const { trees, coverage, complete } = await readCatalog(client, families)
  const countsByFamily = Object.fromEntries(trees.map((t) => [t.componentId, t.items.length]))
  const totalUdos = trees.reduce((sum, t) => sum + t.items.length, 0)
  const incompleteFamilies = coverage.filter((c) => c.diagnostic !== '').map((c) => c.scope)
  const lines = trees
    .filter((t) => t.items.length > 0)
    .map((t) => `${t.componentId}: ${t.items.length}`)
  lines.push(
    `Estate inventory: ${totalUdos} UDO(s) across ${families.length} families (${incompleteFamilies.length} incomplete).`,
  )
  return {
    code: complete ? 0 : 1,
    lines,
    data: { totalUdos, countsByFamily, incompleteFamilies, coverage },
  }
}

async function runCallersCommand(
  client: StudioReadClient,
  args: readonly string[],
): Promise<CommandOutcome> {
  const omwObjectName = parseFlag(args, '--id=', '').trim()
  if (omwObjectName === '') {
    throw new Error('Specify a target UDO with --id=<OMW_OBJECT_NAME>.')
  }
  const udoType = parseUdoTypeFlag(args)
  const engine = createUnderstandEngine(client, { environment: client.environment })
  const res = await engine.callers({ udoType, omwObjectName })
  const complete = res.incompleteFamilies.length === 0 && res.incompleteDependencies.length === 0
  const lines = res.callers.map((c) => `${c.udoType}/${c.omwObjectName}  ${c.name} [${c.evidence}]`)
  lines.push(
    `Found ${res.callers.length} caller(s) of ${udoType}/${omwObjectName}${complete ? '' : ' (partial scan)'}.`,
  )
  return {
    code: complete ? 0 : 1,
    lines,
    data: { ...res },
  }
}

async function runFootprintCommand(
  client: StudioReadClient,
  args: readonly string[],
): Promise<CommandOutcome> {
  const omwObjectName = parseFlag(args, '--id=', '').trim()
  if (omwObjectName === '') {
    throw new Error('Specify a UDO with --id=<OMW_OBJECT_NAME>.')
  }
  const udoType = parseUdoTypeFlag(args)
  const engine = createUnderstandEngine(client, { environment: client.environment })
  const res = await engine.footprint({ udoType, omwObjectName })
  const lines = res.footprint.map(
    (tp) => `${tp.kind}:${tp.objectId}  [${tp.access}/${tp.evidence}]  (${tp.sources.join(', ')})`,
  )
  lines.push(`Footprint for ${res.name}: ${res.footprint.length} JD Edwards object(s).`)
  const hasCoverageIssue = res.coverage.some((c) => c.diagnostic !== '')
  return {
    code: hasCoverageIssue ? 1 : 0,
    lines,
    data: {
      omwObjectName,
      name: res.name,
      fingerprint: res.fingerprint,
      footprint: res.footprint,
      risk: res.risk,
      mustReadOnly: res.mustReadOnly,
      provenance: res.provenance,
      readDeniedUdos: res.readDeniedUdos,
      coverage: res.coverage,
    },
  }
}

async function runImpactCommand(
  client: StudioReadClient,
  args: readonly string[],
): Promise<CommandOutcome> {
  const omwObjectName = parseFlag(args, '--id=', '').trim()
  if (omwObjectName === '') {
    throw new Error('Specify a UDO with --id=<OMW_OBJECT_NAME>.')
  }
  const udoType = parseUdoTypeFlag(args)
  const focusStepId = parseFlag(args, '--step=', '').trim() || undefined
  const cabFormat = parseFlag(args, '--cab-format=', '').trim().toLowerCase()
  const engine = createUnderstandEngine(client, { environment: client.environment })
  const res = await engine.impact({ udoType, omwObjectName }, { focusStepId })
  const objCount = res.map?.objects.length ?? 0
  const stopCount = res.map?.trailStops.length ?? 0
  let lines: readonly string[]
  if (cabFormat === 'json' || cabFormat === 'csv' || cabFormat === 'markdown') {
    lines = [exportCabImpactReport(res, cabFormat)]
  } else if (args.includes('--checklist')) {
    lines = [res.manualChecklistMarkdown]
  } else {
    lines = [
      `Impact for ${res.name}: ${objCount} JDE object(s), ${res.callers.length} caller(s), ${stopCount} trail stop(s).`,
    ]
  }
  const hasCoverageIssue = res.coverage.some((c) => c.diagnostic !== '')
  return {
    code: hasCoverageIssue ? 1 : 0,
    lines,
    data: {
      map: res.map,
      checklistMarkdown: res.manualChecklistMarkdown,
      callers: res.callers,
      unscannedExternalCallers: res.unscannedExternalCallers,
      provenance: res.provenance,
      mustReadOnly: res.mustReadOnly,
      coverage: res.coverage,
    },
  }
}

function loadOptionalOverlayPolicy(args: readonly string[]): OverlayPolicy | undefined {
  if (args.includes('--overlay-policy')) {
    throw new Error('Use "--overlay-policy=<path>"; bare "--overlay-policy" is not permitted.')
  }
  const flag = args.find((a) => a.startsWith('--overlay-policy='))
  if (flag === undefined) {
    return undefined
  }
  const overlayPolicyPath = flag.slice('--overlay-policy='.length).trim()
  if (overlayPolicyPath === '') {
    throw new Error('Specify a policy file path with "--overlay-policy=<path>".')
  }
  return parseOverlayPolicy(JSON.parse(readFileSync(resolve(overlayPolicyPath), 'utf8')))
}

async function runChainCompareCommand(options: {
  readonly studio: StudioConnection
  readonly args: readonly string[]
  readonly runtime: StudioRuntime
  readonly redactor: Redactor
  readonly omwObjectName: string
  readonly udoType: StudioUdoType
  readonly maxDepth: number
  readonly strictReadiness: boolean
  readonly format: string
  readonly targetEndpoint: string | undefined
  readonly sample: boolean
  readonly chainEnvs: readonly string[]
}): Promise<CommandOutcome> {
  const overlayPolicy = loadOptionalOverlayPolicy(options.args)
  const failOnDrift = options.args.includes('--fail-on-drift')
  const targets: StudioConnection[] = []
  try {
    for (const env of options.chainEnvs) {
      targets.push(
        await openStudio({
          sample: options.sample,
          runtime: options.runtime,
          redactor: options.redactor,
          targetEnvironment: env,
          targetEndpoint: options.targetEndpoint,
        }),
      )
    }
    const chain = await compareEnvironmentChain({
      stages: [options.studio.client, ...targets.map((t) => t.client)],
      rootUdoType: options.udoType,
      rootOmwObjectName: options.omwObjectName,
      maxDepth: options.maxDepth,
      strictReadiness: options.strictReadiness,
    })
    const stageOverlays = chain.hops.map((hop) =>
      applyOverlayPolicyToComparison(hop, overlayPolicy),
    )
    const hasUnexpectedDrift = stageOverlays.some((o) => o.hasUnexpectedDrift)
    const failedByDrift = failOnDrift && hasUnexpectedDrift
    const driftSuffix = `, unexpectedDrift=${hasUnexpectedDrift}`
    return {
      code: !chain.readyToPromote || failedByDrift ? 1 : 0,
      lines:
        options.format === 'md'
          ? [chain.markdownReport]
          : [
              `Chain ${chain.stages.join(' → ')}: ${chain.matrix.length} object(s), ${chain.hazards.length} hazard(s), ready=${chain.readyToPromote}${driftSuffix}`,
            ],
      data: {
        comparison: chain,
        stageOverlays,
        hasUnexpectedDrift,
        sourceEnvironment: options.studio.client.environment,
        sourceConnection: options.studio.connection,
        targetEnvironments: targets.map((t) => t.client.environment),
        targetConnections: targets.map((t) => t.connection),
        ...(options.targetEndpoint !== undefined ? { targetEndpoint: options.targetEndpoint } : {}),
      },
    }
  } finally {
    await Promise.all(targets.map((t) => t.disconnect().catch(() => undefined)))
  }
}

async function runCompareCommand(
  studio: StudioConnection,
  args: readonly string[],
  runtime: StudioRuntime,
  redactor: Redactor,
): Promise<CommandOutcome> {
  const omwObjectName = parseFlag(args, '--id=', '').trim()
  if (omwObjectName === '') {
    throw new Error('Specify a UDO to compare with --id=<OMW_OBJECT_NAME>.')
  }
  const udoType = parseUdoTypeFlag(args)
  const maxDepth = parseDepthFlag(args)
  const strictReadiness = args.includes('--strict')
  const format = parseFlag(args, '--format=', 'text').trim().toLowerCase()
  const targetEndpoint = parseFlag(args, '--target-url=', '').trim() || undefined
  const chainRaw = parseFlag(args, '--chain=', '').trim()
  const sample = studio.provenance === 'sample'
  const chainEnvs =
    chainRaw !== ''
      ? chainRaw
          .split(',')
          .map((e) => e.trim())
          .filter(Boolean)
      : []

  if (chainEnvs.length > 0) {
    return runChainCompareCommand({
      studio,
      args,
      runtime,
      redactor,
      omwObjectName,
      udoType,
      maxDepth,
      strictReadiness,
      format,
      targetEndpoint,
      sample,
      chainEnvs,
    })
  }

  const targetEnv = parseFlag(args, '--target-env=', 'JPY920').trim()
  const failOnDrift = args.includes('--fail-on-drift')
  const overlayPolicy = loadOptionalOverlayPolicy(args)
  const target = await openStudio({
    sample,
    runtime,
    redactor,
    targetEnvironment: targetEnv,
    targetEndpoint,
  })
  try {
    const comparison = await compareEnvironmentClosure({
      sourceClient: studio.client,
      targetClient: target.client,
      rootUdoType: udoType,
      rootOmwObjectName: omwObjectName,
      maxDepth,
      strictReadiness,
    })
    const overlay = applyOverlayPolicyToComparison(comparison, overlayPolicy)
    const cncReportMarkdown = formatCncCompareReportMarkdown(comparison)
    const failed = !comparison.readyToPromote || (failOnDrift && overlay.hasUnexpectedDrift)
    const sourceEnvironment = studio.client.environment
    const targetEnvironment = target.client.environment
    const resolvedTargetEndpoint = targetEndpoint ?? target.connection.origin
    return {
      code: failed ? 1 : 0,
      lines:
        format === 'md'
          ? [cncReportMarkdown]
          : [
              `Compare ${comparison.sourceEnv} → ${comparison.targetEnv} (endpoint=${resolvedTargetEndpoint}): ${comparison.entries.length} object(s), ${comparison.hazards.length} hazard(s), unexpectedDrift=${overlay.unexpectedDriftCount}, ready=${comparison.readyToPromote}`,
            ],
      data: {
        sourceEnvironment,
        sourceConnection: studio.connection,
        targetEnvironment,
        targetEndpoint: resolvedTargetEndpoint,
        comparison,
        overlay,
        cncReportMarkdown,
        targetConnection: target.connection,
      },
    }
  } finally {
    await target.disconnect()
  }
}

const STUDIO_COMMANDS = new Set([
  'pull',
  'diff',
  'catalog',
  'inventory',
  'callers',
  'footprint',
  'impact',
  'compare',
])
const LOCAL_COMMANDS = new Set(['verify', 'push', 'test'])

/** Signs out even when the command fails, and keeps both failures. */
async function runSignedIn(
  studio: StudioConnection,
  redactor: Redactor,
  work: () => Promise<CommandOutcome>,
): Promise<CommandOutcome> {
  const outcome = await work().catch((caught: unknown) => failed(redactor.message(caught)))
  try {
    await studio.disconnect()
    return outcome
  } catch (caught: unknown) {
    const errors = [...(outcome.errors ?? []), redactor.message(caught)]
    return { ...outcome, code: 1, errors }
  }
}

async function dispatchStudioCommand(
  command: string,
  studio: StudioConnection,
  args: readonly string[],
  dir: string,
  runtime: StudioRuntime,
  redactor: Redactor,
): Promise<CommandOutcome> {
  switch (command) {
    case 'pull':
      return pullWorkspace(studio.client, dir)
    case 'diff':
      return diffWorkspace(studio.client, dir, redactor, args)
    case 'catalog':
      return runCatalogCommand(studio.client, args)
    case 'inventory':
      return runInventoryCommand(studio.client)
    case 'callers':
      return runCallersCommand(studio.client, args)
    case 'footprint':
      return runFootprintCommand(studio.client, args)
    case 'impact':
      return runImpactCommand(studio.client, args)
    case 'compare':
      return runCompareCommand(studio, args, runtime, redactor)
    default:
      throw new Error(`Unknown studio command "${command}".`)
  }
}

async function runStudioCommand(
  command: string,
  args: readonly string[],
  runtime: StudioRuntime,
): Promise<number> {
  const json = args.includes('--json')
  const sample = args.includes('--sample')
  const dir = resolve(parseFlag(args, '--dir=', 'orchestrations'))
  const redactor = createRedactor()
  let studio: StudioConnection
  try {
    if (sample && args.includes('--live')) {
      throw new Error('Choose --sample or --live, not both.')
    }
    studio = await openStudio({ sample, runtime, redactor })
  } catch (caught: unknown) {
    const stamp: Stamp = { provenance: sample ? 'sample' : 'live' }
    report(command, json, stamp, failed(redactor.message(caught)))
    return 1
  }
  const outcome = await runSignedIn(studio, redactor, () =>
    dispatchStudioCommand(command, studio, args, dir, runtime, redactor),
  )
  report(command, json, studio, outcome)
  return outcome.code
}

function runLocalCommand(command: string, args: readonly string[]): number {
  const json = args.includes('--json')
  const dir = resolve(parseFlag(args, '--dir=', 'orchestrations'))
  const stamp = localStamp('local-workspace')
  try {
    if (args.includes('--live')) {
      throw new Error(`${command} only checks local files, so --live does not apply.`)
    }
    let outcome: CommandOutcome
    if (command === 'verify') {
      outcome = runVerifyGate(dir)
    } else if (command === 'test') {
      outcome = runContractTestsCommand(dir, parseFlag(args, '--suite=', ''), args)
    } else {
      outcome = runPushDryPlan(dir, parseFlag(args, '--env=', ''))
    }
    report(command, json, stamp, outcome)
    return outcome.code
  } catch (caught: unknown) {
    report(command, json, stamp, failed(createRedactor().message(caught)))
    return 1
  }
}

export async function runOrchCli(
  argv: readonly string[],
  runtime: StudioRuntime = { env: process.env },
): Promise<number> {
  const [command = 'verify', ...args] = argv
  if (STUDIO_COMMANDS.has(command)) {
    return runStudioCommand(command, args, runtime)
  }
  if (LOCAL_COMMANDS.has(command)) {
    return runLocalCommand(command, args)
  }
  process.stderr.write(
    `Unknown subcommand "${command}". Expected pull | diff | verify | push | test | catalog | inventory | callers | footprint | impact | compare.\n`,
  )
  return 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runOrchCli(process.argv.slice(2), { env: loadCliStudioEnv() })
}
