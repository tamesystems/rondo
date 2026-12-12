import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import {
  computeSourceFingerprint,
  createOfflineStudioClient,
  isWriteAllowedEnvironment,
  rehydrateUdoFromGitFiles,
  serializeUdoToGitFiles,
  STUDIO_COMPONENTS,
  verifyOrchestratorWorkspace,
  type GitUdoRecord,
  type StudioReadClient,
} from '../packages/rondo-orchestrator/src/core.ts'

// Git-native JDE Orchestrator Studio CLI (`pnpm orch:pull | orch:diff | orch:verify | orch:push`).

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

async function pullWorkspace(client: StudioReadClient, outDir: string): Promise<void> {
  let fileCount = 0
  let udoCount = 0
  for (const desc of STUDIO_COMPONENTS) {
    const items = await client.listComponentTree(desc.id)
    for (const item of items) {
      const single = await client.getSingleUdo(item.udoType, item.omwObjectName)
      const files = serializeUdoToGitFiles(desc.id, single)
      udoCount += 1
      for (const file of files) {
        const dest = join(outDir, file.path)
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSync(dest, file.content, 'utf8')
        fileCount += 1
      }
    }
  }
  process.stdout.write(
    `Pulled ${udoCount} UDO(s) into ${fileCount} deterministic Git file(s) under ${outDir}\n`,
  )
}

async function diffWorkspace(client: StudioReadClient, dir: string): Promise<void> {
  const records = loadWorkspaceRecords(dir)
  let changed = 0
  for (const rec of records) {
    const localFp = computeSourceFingerprint(rec.udo.metaData)
    try {
      const remote = await client.getSingleUdo(
        rec.udo.udoType as Parameters<StudioReadClient['getSingleUdo']>[0],
        rec.udo.omwObjectName,
      )
      const remoteFp = computeSourceFingerprint(remote.metaData)
      if (localFp !== remoteFp) {
        changed += 1
        process.stdout.write(
          `M  ${rec.componentId}/${rec.udo.omwObjectName} (${remoteFp.slice(0, 8)} → ${localFp.slice(0, 8)})\n`,
        )
      }
    } catch {
      changed += 1
      process.stdout.write(`A  ${rec.componentId}/${rec.udo.omwObjectName} (new local UDO)\n`)
    }
  }
  process.stdout.write(
    changed === 0
      ? `No drift across ${records.length} UDO(s).\n`
      : `${changed} of ${records.length} UDO(s) differ from ${client.environment}.\n`,
  )
}

function runVerifyGate(dir: string): number {
  const records = loadWorkspaceRecords(dir)
  const report = verifyOrchestratorWorkspace({ records })
  for (const f of report.findings) {
    process.stdout.write(
      `[${f.severity.toUpperCase()}] (${f.gate}) ${f.omwObjectName} ${f.code}: ${f.message}\n`,
    )
  }
  process.stdout.write(
    `PR Quality Gate: ${report.ok ? 'PASS' : 'FAIL'} (${report.checkedUdos} UDOs, ${report.errorCount} errors, ${report.warningCount} warnings)\n`,
  )
  return report.ok ? 0 : 1
}

function runPushDryPlan(dir: string, targetEnv: string): number {
  if (!isWriteAllowedEnvironment(targetEnv)) {
    process.stderr.write(
      `Blocked: direct Studio push is not permitted for "${targetEnv}". Promote via OMW.\n`,
    )
    return 1
  }
  const verifyCode = runVerifyGate(dir)
  if (verifyCode !== 0) {
    return verifyCode
  }
  const records = loadWorkspaceRecords(dir)
  process.stdout.write(
    `Verified ${records.length} UDO(s) ready to stage for ${targetEnv} (use --dry-run or connect live AIS session).\n`,
  )
  return 0
}

async function main(): Promise<void> {
  const [, , subcmd = 'verify', ...rest] = process.argv
  const dir = resolve(parseFlag(rest, '--dir=', 'orchestrations'))
  const targetEnv = parseFlag(rest, '--env=', 'JDV920')
  const client = createOfflineStudioClient()

  switch (subcmd) {
    case 'pull':
      await pullWorkspace(client, dir)
      return
    case 'diff':
      await diffWorkspace(client, dir)
      return
    case 'verify':
      process.exitCode = runVerifyGate(dir)
      return
    case 'push':
      process.exitCode = runPushDryPlan(dir, targetEnv)
      return
    default:
      process.stderr.write(
        `Unknown subcommand "${subcmd}". Expected pull | diff | verify | push.\n`,
      )
      process.exitCode = 1
  }
}

await main()
