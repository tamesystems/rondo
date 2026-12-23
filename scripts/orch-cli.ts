import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  computeSourceFingerprint,
  isWriteAllowedEnvironment,
  rehydrateUdoFromGitFiles,
  serializeUdoToGitFiles,
  STUDIO_COMPONENTS,
  verifyOrchestratorWorkspace,
  type GitUdoRecord,
  type StudioReadCoverage,
  type StudioReadClient,
} from '../packages/rondo-orchestrator/src/core.ts'
import {
  createRedactor,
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
    const detail = `${remoteFp.slice(0, 8)} → ${localFp.slice(0, 8)}`
    return localFp === remoteFp ? undefined : { ...found, status: 'M', detail }
  } catch (caught: unknown) {
    return { ...found, status: '?', detail: `could not read: ${redactor.message(caught)}` }
  }
}

async function diffWorkspace(
  client: StudioReadClient,
  dir: string,
  redactor: Redactor,
): Promise<CommandOutcome> {
  const records = loadWorkspaceRecords(dir)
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

const STUDIO_COMMANDS = new Set(['pull', 'diff'])
const LOCAL_COMMANDS = new Set(['verify', 'push'])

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
    command === 'pull'
      ? pullWorkspace(studio.client, dir)
      : diffWorkspace(studio.client, dir, redactor),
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
    const outcome =
      command === 'verify' ? runVerifyGate(dir) : runPushDryPlan(dir, parseFlag(args, '--env=', ''))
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
  process.stderr.write(`Unknown subcommand "${command}". Expected pull | diff | verify | push.\n`)
  return 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await runOrchCli(process.argv.slice(2))
}
