import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'

import { STACK_BLOCK_KINDS } from '../packages/rondo-stacks/src/core.ts'
import type { StepTiming, TimingCacheState, TimingRunnerInfo } from './check-registry.ts'

const BLOCK_CASE_DIR = 'packages/rondo-stacks/src/block-cases'
const BLOCK_KIND_ENV = 'RONDO_BLOCK_KIND'

export interface BlockCommandStep {
  readonly id: string
  readonly label: string
  readonly args: readonly string[]
  readonly env?: Readonly<Record<string, string>> | undefined
}

export interface BlockTimingRecord {
  readonly version: 1
  readonly profile: 'block'
  readonly gitSha: string
  readonly startedAtMs: number
  readonly endedAtMs: number
  readonly durationMs: number
  readonly runner: TimingRunnerInfo
  readonly workers: { readonly unitTests: null }
  readonly cache: TimingCacheState
  readonly steps: readonly StepTiming[]
}

export interface ExecuteBlockOptions {
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly now?: (() => number) | undefined
  readonly runStep?: ((step: BlockCommandStep, root: string) => void) | undefined
}

class BlockStepError extends Error {
  readonly exitStatus: number | null

  constructor(message: string, exitStatus: number | null) {
    super(message)
    this.name = 'BlockStepError'
    this.exitStatus = exitStatus
  }
}

function vpBin(root: string): string {
  return join(root, 'node_modules', 'vite-plus', 'bin', 'vp')
}

export function parseBlockKind(
  args: readonly string[],
  kinds: readonly string[] = STACK_BLOCK_KINDS,
): string {
  if (args.length !== 1) {
    throw new Error('Usage: pnpm block <kind>')
  }
  const kind = args[0] ?? ''
  if (!kinds.includes(kind)) {
    throw new Error(`Unknown block kind "${kind}". Expected one of: ${kinds.join(', ')}`)
  }
  return kind
}

export function blockCaseFileNamesForKind(kind: string, root = resolve('.')): readonly string[] {
  const dir = join(root, BLOCK_CASE_DIR)
  if (!existsSync(dir)) {
    return []
  }
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .filter((fileName) => {
      try {
        const parsed: unknown = JSON.parse(readFileSync(join(dir, fileName), 'utf8'))
        return (
          typeof parsed === 'object' && parsed !== null && 'kind' in parsed && parsed.kind === kind
        )
      } catch {
        return false
      }
    })
    .toSorted()
}

export function buildBlockSteps(kind: string, root = resolve('.')): readonly BlockCommandStep[] {
  const vp = vpBin(root)
  return [
    {
      id: 'types',
      label: 'Format, lint, and types',
      args: [vp, 'check'],
    },
    {
      id: `cases-${kind}`,
      label: `Block cases: ${kind}`,
      args: [
        vp,
        'test',
        'run',
        'packages/rondo-stacks/src/block-conformance.test.tsx',
        'packages/rondo-ui-native/src/block-conformance.test.tsx',
      ],
      env: { [BLOCK_KIND_ENV]: kind },
    },
  ]
}

export function blockTimingRecordPath(root: string, startedAtMs: number): string {
  const stamp = new Date(startedAtMs).toISOString().replaceAll(':', '-').replaceAll('.', '-')
  return join(root, '.verifiability-cache', 'timings', `block-${stamp}.json`)
}

function buildNodeEnv(
  env: NodeJS.ProcessEnv,
  extraEnv?: Readonly<Record<string, string>>,
): NodeJS.ProcessEnv {
  const nodeOpts = [env.NODE_OPTIONS ?? '', '--no-experimental-webstorage'].join(' ').trim()
  return { ...env, ...extraEnv, NO_COLOR: '1', NODE_OPTIONS: nodeOpts }
}

function runNodeChild(step: BlockCommandStep, root: string, env: NodeJS.ProcessEnv): void {
  const run = spawnSync(process.execPath, [...step.args], {
    cwd: root,
    env: buildNodeEnv(env, step.env),
    stdio: 'inherit',
    encoding: 'utf8',
  })
  if (run.error !== undefined) {
    throw run.error
  }
  if (run.status !== 0) {
    throw new BlockStepError(
      `Command failed (${step.args.join(' ')}, exit ${run.status})`,
      run.status,
    )
  }
}

function resolveGitSha(root: string): string {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' })
  const value = head.status === 0 ? (head.stdout ?? '').trim() : ''
  return value === '' ? 'non-git' : value
}

function resolveRunnerInfo(env: NodeJS.ProcessEnv): TimingRunnerInfo {
  const ciValue = env.CI?.trim().toLowerCase()
  return {
    os: process.platform,
    arch: process.arch,
    cpuCount: availableParallelism(),
    ci: ciValue !== undefined && ciValue !== '' && ciValue !== '0' && ciValue !== 'false',
    nodeVersion: process.version,
  }
}

function observeCacheState(root: string): TimingCacheState {
  const cacheDir = join(root, '.verifiability-cache')
  const hasAstMutationCache =
    existsSync(cacheDir) &&
    readdirSync(cacheDir).some((name) => /^ast-mutants-.*\.json$/.test(name))
  return {
    buildReceipt: {
      path: null,
      existedBeforeRun: false,
      presentAfterRun: false,
      reused: false,
    },
    defaultStudioReceiptPresent: existsSync(join(cacheDir, 'dist-digest-studio.json')),
    astMutationCachePresent: hasAstMutationCache,
  }
}

function unreachedStepTiming(step: BlockCommandStep): StepTiming {
  return {
    id: step.id,
    label: step.label,
    status: 'not-reached',
    startedAtMs: null,
    endedAtMs: null,
    durationMs: null,
    exitStatus: null,
  }
}

function reachedStepTiming(
  step: BlockCommandStep,
  status: 'passed' | 'failed',
  startedAtMs: number,
  endedAtMs: number,
  exitStatus: number | null,
): StepTiming {
  return {
    id: step.id,
    label: step.label,
    status,
    startedAtMs,
    endedAtMs,
    durationMs: Math.max(0, endedAtMs - startedAtMs),
    exitStatus,
  }
}

function exitStatusFromError(caught: unknown): number | null {
  return caught instanceof BlockStepError ? caught.exitStatus : null
}

export function executeBlockCommand(
  kind: string,
  root = resolve('.'),
  options: ExecuteBlockOptions = {},
): BlockTimingRecord {
  const caseFiles = blockCaseFileNamesForKind(kind, root)
  if (caseFiles.length === 0) {
    throw new Error(`No block cases found for kind "${kind}".`)
  }
  const env = options.env ?? process.env
  const now = options.now ?? (() => Date.now())
  const runStep =
    options.runStep ??
    ((step: BlockCommandStep, stepRoot: string) => runNodeChild(step, stepRoot, env))
  const steps = buildBlockSteps(kind, root)
  const records = steps.map(unreachedStepTiming)
  const startedAtMs = now()
  let failure: { readonly error: unknown } | undefined
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]
    if (step === undefined) {
      continue
    }
    const stepStartedAtMs = now()
    try {
      runStep(step, root)
    } catch (caught: unknown) {
      records[index] = reachedStepTiming(
        step,
        'failed',
        stepStartedAtMs,
        now(),
        exitStatusFromError(caught),
      )
      failure = { error: caught }
      break
    }
    records[index] = reachedStepTiming(step, 'passed', stepStartedAtMs, now(), 0)
  }
  const endedAtMs = now()
  const record: BlockTimingRecord = {
    version: 1,
    profile: 'block',
    gitSha: resolveGitSha(root),
    startedAtMs,
    endedAtMs,
    durationMs: Math.max(0, endedAtMs - startedAtMs),
    runner: resolveRunnerInfo(env),
    workers: { unitTests: null },
    cache: observeCacheState(root),
    steps: records,
  }
  const recordPath = blockTimingRecordPath(root, record.startedAtMs)
  mkdirSync(dirname(recordPath), { recursive: true })
  writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  const failed = record.steps.filter((step) => step.status === 'failed').length
  process.stdout.write(
    `timings [block] ${failed > 0 ? 'failed' : 'passed'}, ${record.steps.filter((step) => step.status === 'passed').length}/${record.steps.length} steps, ${Math.round(record.durationMs)}ms, record ${relative(root, recordPath).replaceAll('\\', '/')}\n`,
  )
  if (failure !== undefined) {
    throw failure.error
  }
  return record
}

function main(): void {
  const kind = parseBlockKind(process.argv.slice(2))
  executeBlockCommand(kind, resolve('.'))
}

if (import.meta.main) {
  try {
    main()
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? (caught.stack ?? caught.message) : String(caught)
    process.stderr.write(`${detail}\n`)
    process.exit(1)
  }
}
