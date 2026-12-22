import { existsSync, readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { resolve } from 'node:path'

import { runInHeadlessE1Shell } from '../packages/rondo-packager/src/testing.ts'
import type { StackSpec } from '../packages/rondo-stacks/src/core.ts'
import { injectPageInstrumentation } from './browser-page-instrumentation.ts'
import {
  QUALIFICATION_READ_ALLOWLIST,
  QUALIFICATION_SCENARIO_NAMES,
  type PlayerCatalogFixture,
  type ScenarioName,
  type ScenarioResult,
} from './browser-qualify-client.ts'
import {
  assertDistFreeOfTestSentinels,
  resolveBuildReceiptPath,
  verifyDistDigest,
} from './check-registry.ts'

export { injectPageInstrumentation } from './browser-page-instrumentation.ts'

// Deterministic browser qualification against the invocation-scoped Studio build receipt plus
// the built Classic Player for branch-selector lock scenarios.
// Runs a fixed named list of scenarios (no randomness) over built `apps/studio/dist` and
// `apps/player/dist`, with pre-mount console/page error listeners, cumulative outbound intent
// counting via exact read allowlists, and explicit request/reply/preparation barriers.
// Seeded exploration remains only as the explicitly opt-in `--explore` diagnostic command.

export const DIST = resolve('apps', 'studio', 'dist')
export const PAGE_PATH = '/jde/e1pages/stacks/'
export const PLAYER_DIST = resolve('apps', 'player', 'dist')
export const PLAYER_PAGE_PATH = '/jde/e1pages/player/'
export const CLIENT_MODULE_PATH = '/__rondo_qualify_client__.js'
const RUN_TIMEOUT_MS = 45_000
const PLAYER_SCENARIO_NAMES: readonly ScenarioName[] = [
  'held-preparation',
  'post-accept-mid-write-branch-change',
]
const BRANCH_LOCK_STACK: StackSpec = {
  version: 1,
  meta: {
    id: 'branch-lock-qualification',
    title: 'Branch Lock Qualification',
    subtitle: 'Verify the branch selector locks while work is pending',
    description:
      'Qualification fixture that routes a branch selector into a read and a write payload.',
  },
  orchestrations: {
    listOrders: {
      name: 'DEMO_ORCH_HELD_ORDERS_GET',
      label: 'Load branch orders',
      mode: 'query',
      inputFormat: 'inputs',
      resultPath: 'ServiceRequest1.fs_DATABROWSE_F4201.data.gridData.rowset',
    },
    updateRecord: {
      name: 'DEMO_ORCH_ADDRESSBOOKUPDATE',
      label: 'Update branch record',
      mode: 'mutation',
      inputFormat: 'inputs',
      confirmTitle: 'Update branch record?',
      confirmMessage: 'This updates the selected branch record in EnterpriseOne immediately.',
      confirmActionLabel: 'Update record',
    },
  },
  initialState: {
    branchPlant: 'M30',
    holdCode: 'C1',
    addressNumber: '4242',
    alphaName: 'Acme Manufacturing',
    orders: [],
    lastReply: undefined,
  },
  initialCard: 'work',
  cards: [
    {
      id: 'work',
      title: 'Branch-scoped record',
      blocks: [
        {
          kind: 'section',
          id: 'branch-section',
          title: 'Branch-scoped record',
          step: 1,
          blocks: [
            {
              kind: 'form',
              id: 'branch-form',
              columns: 2,
              fields: [
                {
                  id: 'branch-plant',
                  kind: 'select',
                  label: 'Branch/Plant',
                  stateKey: 'branchPlant',
                  options: [
                    { value: 'M30', label: 'M30 — Plant 30' },
                    { value: 'M40', label: 'M40 — Plant 40' },
                  ],
                },
                {
                  id: 'branch-name',
                  kind: 'text',
                  label: 'Alpha Name',
                  stateKey: 'alphaName',
                  required: true,
                },
              ],
              actions: [
                {
                  id: 'load-branch-orders',
                  label: 'Load branch orders',
                  variant: 'secondary',
                  actions: [
                    {
                      type: 'callOrchestration',
                      binding: 'listOrders',
                      inputs: {
                        Branch_Plant: { $state: 'branchPlant' },
                        Hold_Code: { $state: 'holdCode' },
                      },
                      targetStateKey: 'orders',
                    },
                  ],
                },
                {
                  id: 'update-branch-record',
                  label: 'Update branch record',
                  variant: 'primary',
                  actions: [
                    {
                      type: 'callOrchestration',
                      binding: 'updateRecord',
                      confirm: true,
                      inputs: {
                        Address_Number: { $state: 'addressNumber' },
                        Name: { $state: 'alphaName' },
                        Branch_Plant: { $state: 'branchPlant' },
                      },
                      targetStateKey: 'lastReply',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          kind: 'rawResponse',
          id: 'branch-raw',
          label: 'Raw EnterpriseOne response',
          valuePath: 'lastReply',
          visible: { op: 'nonEmpty', value: { $state: 'lastReply' } },
        },
      ],
    },
  ],
}

const PLAYER_CATALOG: readonly PlayerCatalogFixture[] = [
  {
    id: BRANCH_LOCK_STACK.meta.id,
    mediaObjectKey: 'STACK|BRANCH_LOCK_QUALIFICATION',
    title: BRANCH_LOCK_STACK.meta.title,
    subtitle: BRANCH_LOCK_STACK.meta.subtitle,
    category: 'Qualification',
    mutating: true,
    spec: BRANCH_LOCK_STACK,
  },
]

interface ScenarioTarget {
  readonly distDir: string
  readonly pagePath: string
  readonly playerCatalog?: readonly PlayerCatalogFixture[] | undefined
}

function scenarioTarget(name: ScenarioName): ScenarioTarget {
  if (PLAYER_SCENARIO_NAMES.includes(name)) {
    return {
      distDir: PLAYER_DIST,
      pagePath: PLAYER_PAGE_PATH,
      playerCatalog: PLAYER_CATALOG,
    }
  }
  return { distDir: DIST, pagePath: PAGE_PATH }
}

export interface BrowserCliOptions {
  readonly explore: boolean
  readonly verifyDigest: boolean
  readonly seed: number | undefined
  readonly steps: number | undefined
  readonly startMode: string
  readonly tracePath: string | undefined
}

function parsePositiveInteger(raw: string, label: string): number {
  const trimmed = raw.trim()
  if (!/^[1-9][0-9]*$/.test(trimmed)) {
    throw new Error(`Invalid ${label} "${raw}": expected a positive integer.`)
  }
  const value = Number.parseInt(trimmed, 10)
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid ${label} "${raw}": expected a positive integer.`)
  }
  return value
}

export function parseSeed(raw: string): number {
  return parsePositiveInteger(raw, '--seed')
}

export function parseSteps(raw: string): number {
  return parsePositiveInteger(raw, '--steps')
}

function readFlagRaw(
  args: readonly string[],
  flagName: string,
  envKey: string,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const prefix = `${flagName}=`
  const matches = args.filter((arg) => arg === flagName || arg.startsWith(prefix))
  if (matches.length > 1) {
    throw new Error(`Specify ${flagName} at most once.`)
  }
  const flag = matches[0]
  if (flag === flagName) {
    throw new Error(`Missing value for ${flagName} (use ${flagName}=<positive integer>).`)
  }
  if (flag !== undefined) {
    return flag.slice(prefix.length)
  }
  const fromEnv = env[envKey]
  return fromEnv !== undefined && fromEnv !== '' ? fromEnv : undefined
}

function parseSeedFlags(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): {
  readonly seed: number | undefined
  readonly steps: number | undefined
  readonly provided: boolean
} {
  const seedRaw = readFlagRaw(args, '--seed', 'SEED', env)
  const stepsRaw = readFlagRaw(args, '--steps', 'STEPS', env)
  return {
    seed: seedRaw !== undefined ? parseSeed(seedRaw) : undefined,
    steps: stepsRaw !== undefined ? parseSteps(stepsRaw) : undefined,
    provided: seedRaw !== undefined || stepsRaw !== undefined,
  }
}

function parseStartMode(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): { readonly startMode: string; readonly provided: boolean } {
  const modeFlag = args.find((arg) => arg.startsWith('--mode='))
  if (modeFlag !== undefined) {
    const value = modeFlag.slice('--mode='.length).trim()
    if (value === '') {
      throw new Error('Invalid --mode "": expected a non-empty exploration mode.')
    }
    return { startMode: value, provided: true }
  }
  const fromEnv = env['MODE']
  const startMode = fromEnv !== undefined && fromEnv !== '' ? fromEnv : 'default'
  return { startMode, provided: fromEnv !== undefined && fromEnv !== '' }
}

function parseTracePath(args: readonly string[], explore: boolean): string | undefined {
  const traceFlags = args.filter((arg) => arg === '--trace' || arg.startsWith('--trace='))
  if (traceFlags.length > 1) {
    throw new Error('Specify --trace at most once.')
  }
  const traceFlag = traceFlags[0]
  if (traceFlag === '--trace') {
    throw new Error('Missing value for --trace (use --trace=<path>).')
  }
  const tracePath = traceFlag?.slice('--trace='.length).trim()
  if (traceFlag !== undefined && (tracePath === undefined || tracePath === '')) {
    throw new Error('Invalid --trace "": expected a non-empty trace artifact path.')
  }
  if (!explore && tracePath !== undefined) {
    throw new Error('Trace artifacts are only supported with --explore.')
  }
  return tracePath
}

export function parseBrowserCliOptions(
  args: readonly string[] = process.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = process.env,
): BrowserCliOptions {
  const explore = args.includes('--explore')
  const verifyDigest = args.includes('--verify-digest')
  const seedFlags = parseSeedFlags(args, env)
  if (!explore && seedFlags.provided) {
    throw new Error(
      'Seeded exploration is an opt-in diagnostic: pass --explore together with --seed/--steps; release qualification is deterministic.',
    )
  }
  const mode = parseStartMode(args, env)
  if (!explore && mode.provided) {
    throw new Error('Seeded exploration modes are opt-in diagnostics: pass --explore with --mode=.')
  }
  return {
    explore,
    verifyDigest,
    seed: seedFlags.seed,
    steps: seedFlags.steps,
    startMode: mode.startMode,
    tracePath: parseTracePath(args, explore),
  }
}

function stripClientModule(source: string): string {
  const originalEmitWarning = process.emitWarning.bind(process)
  process.emitWarning = (() => undefined) as unknown as typeof process.emitWarning
  try {
    return stripTypeScriptTypes(source, { mode: 'strip' })
  } finally {
    process.emitWarning = originalEmitWarning as unknown as typeof process.emitWarning
  }
}

const clientModuleSource = (): string =>
  stripClientModule(readFileSync(resolve('scripts', 'browser-qualify-client.ts'), 'utf8'))

function scenarioShellHtml(scenario: ScenarioName): string {
  const target = scenarioTarget(scenario)
  const config = JSON.stringify({
    scenario,
    readAllowlist: QUALIFICATION_READ_ALLOWLIST,
    pagePath: target.pagePath,
    ...(target.playerCatalog === undefined ? {} : { playerCatalog: target.playerCatalog }),
  }).replaceAll('<', '\\u003c')
  return String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Rondo Browser Qualification</title>
<style>html, body { margin: 0; padding: 0; width: 1000px; height: 800px; overflow: hidden; }</style>
</head>
<body>
<script>window.__RONDO_QUALIFY_CONFIG__ = ${config};</script>
<script type="module">
import { runBrowserQualification } from '${CLIENT_MODULE_PATH}'
runBrowserQualification(window.__RONDO_QUALIFY_CONFIG__).then(
  (report) => fetch('/report', { method: 'POST', body: JSON.stringify(report) }),
  (error) => fetch('/report', { method: 'POST', body: JSON.stringify({ error: String(error?.stack ?? error) }) }),
)
</script>
</body>
</html>`
}

interface ReceiptSummary {
  readonly digest: string
  readonly sourceFingerprint: string
}

function verifyStudioReceipt(): ReceiptSummary {
  const receiptPath = resolveBuildReceiptPath(resolve('.'), 'studio')
  const manifest = verifyDistDigest({
    rootDir: resolve('.'),
    distDir: DIST,
    page: 'studio',
    receiptPath,
  })
  assertDistFreeOfTestSentinels(DIST)
  return { digest: manifest.digest, sourceFingerprint: manifest.sourceFingerprint }
}

export function verifyPlayerDist(distDir = PLAYER_DIST): void {
  if (!existsSync(resolve(distDir, 'home.html'))) {
    throw new Error(
      `Missing built Classic Player at ${resolve(distDir, 'home.html')}. Run the build-player step first.`,
    )
  }
  assertDistFreeOfTestSentinels(distDir)
}

function makeQualificationRoute(target: ScenarioTarget): (
  path: string,
  request: { readonly method: string; readonly url: string },
  response: {
    writeHead(statusCode: number, headers?: Readonly<Record<string, string>>): unknown
    end(body?: string | Uint8Array): void
  },
) => boolean {
  const moduleSource = clientModuleSource()
  return (path, _request, response) => {
    if (path === CLIENT_MODULE_PATH) {
      response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
      response.end(moduleSource)
      return true
    }
    if (path === `${target.pagePath}home.html`) {
      const html = readFileSync(resolve(target.distDir, 'home.html'), 'utf8')
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      response.end(injectPageInstrumentation(html))
      return true
    }
    return false
  }
}

function parseScenarioResult(
  report: Record<string, unknown>,
  expectedName: ScenarioName,
): ScenarioResult {
  const candidate = report as unknown as ScenarioResult
  if (
    typeof candidate !== 'object' ||
    candidate === null ||
    candidate.name !== expectedName ||
    typeof candidate.ok !== 'boolean' ||
    typeof candidate.reason !== 'string' ||
    !Array.isArray(candidate.checks)
  ) {
    throw new Error(`Malformed browser qualification report for "${expectedName}".`)
  }
  return candidate
}

function failedScenario(name: ScenarioName, detail: string): ScenarioResult {
  const emptySnapshot = {
    mode: 'unmounted',
    branchPlant: null,
    branchSelectorDisabled: false,
    listenersBeforeMount: false,
    consoleErrors: 0,
    pageErrors: 0,
    mutationCalls: 0,
    readCalls: 0,
    replyCalls: 0,
    modalOpen: false,
    busy: false,
    scrollWidth: 0,
    clientWidth: 1000,
  }
  return {
    name,
    ok: false,
    reason: detail,
    preAction: emptySnapshot,
    postAction: emptySnapshot,
    intents: [],
    checks: [{ label: 'scenario completed', ok: false, detail }],
  }
}

async function runScenarioInBrowser(name: ScenarioName): Promise<ScenarioResult> {
  const target = scenarioTarget(name)
  let result: ScenarioResult | undefined
  await runInHeadlessE1Shell({
    shellHtml: scenarioShellHtml(name),
    distDir: target.distDir,
    pagePath: target.pagePath,
    timeoutMs: RUN_TIMEOUT_MS,
    extraRoute: makeQualificationRoute(target),
    onReport: async (report) => {
      if (typeof report['error'] === 'string') {
        throw new Error(report['error'])
      }
      result = parseScenarioResult(report, name)
    },
  })
  if (result === undefined) {
    throw new Error(`Browser qualification scenario "${name}" produced no report.`)
  }
  return result
}

function printResult(result: ScenarioResult): void {
  const errors = result.postAction.consoleErrors + result.postAction.pageErrors
  process.stdout.write(
    `${result.ok ? 'ok  ' : 'FAIL'} ${result.name} (mutations:${result.postAction.mutationCalls}, reads:${result.postAction.readCalls}, replies:${result.postAction.replyCalls}, errors:${errors})\n`,
  )
  if (!result.ok) {
    process.stderr.write(`  ${result.reason}\n`)
    for (const check of result.checks) {
      if (!check.ok) {
        process.stderr.write(
          `  - ${check.label}${check.detail === '' ? '' : `: ${check.detail}`}\n`,
        )
      }
    }
  }
}

async function runDeterministicQualification(receipt: ReceiptSummary): Promise<boolean> {
  const results: ScenarioResult[] = []
  for (const name of QUALIFICATION_SCENARIO_NAMES) {
    try {
      results.push(await runScenarioInBrowser(name))
    } catch (error: unknown) {
      results.push(failedScenario(name, error instanceof Error ? error.message : String(error)))
    }
  }
  for (const result of results) {
    printResult(result)
  }
  const failed = results.filter((result) => !result.ok)
  process.stdout.write(
    `Browser qualification: ${results.length - failed.length}/${results.length} deterministic scenarios passed against studio receipt sha256:${receipt.digest.slice(0, 12)} src:${receipt.sourceFingerprint.slice(0, 12)}\n`,
  )
  return failed.length === 0
}

async function runDeterministicEntry(): Promise<boolean> {
  let receipt: ReceiptSummary
  try {
    receipt = verifyStudioReceipt()
  } catch (error: unknown) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    return false
  }
  process.stdout.write(
    `ok  verified immutable dist/ digest for studio (sha256:${receipt.digest.slice(0, 12)}, src:${receipt.sourceFingerprint.slice(0, 12)})\n`,
  )
  try {
    verifyPlayerDist()
  } catch (error: unknown) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    return false
  }
  const passed = await runDeterministicQualification(receipt)
  try {
    verifyStudioReceipt()
  } catch (error: unknown) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    return false
  }
  return passed
}

async function main(): Promise<void> {
  let options: BrowserCliOptions
  try {
    options = parseBrowserCliOptions()
  } catch (error: unknown) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
    return
  }
  const passed = options.explore
    ? await (await import('./browser-explore.ts')).runSeededExploration(options)
    : await runDeterministicEntry()
  if (!passed) {
    process.exitCode = 1
  }
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    )
    process.exitCode = 1
  })
}
