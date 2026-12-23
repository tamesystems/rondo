import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  derivePackageApiInventory,
  isEcosystemPackageDir,
  packageApiSummary,
  type PackageApiInventory,
  type PackageApiSymbol,
} from '../e2e/inventory/derive-package-api.ts'
import { renderPackageApiJson } from './derive-package-api.ts'

// R8 P2 packed-tarball package API completeness gate.
// 1. Derives the live package API inventory from `packages/*/etc/*.api.md` and verifies
//    `e2e/inventory/package-api.json` matches byte-for-byte.
// 2. Packs every ecosystem package into a real `.tgz` tarball with `pnpm pack` and installs
//    only those unpacked tarballs + explicitly allowed external optional peer symlinks into
//    an isolated temp directory (never resolving workspace `@tamesystems/*` source).
// 3. Runs a strict `tsc --noEmit` consumer type witness (importing every exported type symbol
//    across all entry points) plus a `tsc` negative control that must fail.
// 4. Audits `Object.keys(mod)` from the isolated packed tarballs for every entry point.
// 5. Runs every witness suite registered in `e2e/inventory/package-api-witnesses.json` inside
//    the isolated temp directory with a strict local HTTP fake AIS/Studio/World server.
// 6. Evaluates 100% completeness and writes `.verifiability-cache/package-api-gate.json`.

const REPO_ROOT = resolve(import.meta.dirname, '..')
const PNPM_BIN = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
const SYMLINK_TYPE: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir'

export const DEFAULT_EXTERNAL_PEERS: readonly string[] = Object.freeze([
  'zod',
  'xstate',
  '@statelyai/graph',
  'vite',
  'happy-dom',
  'msw',
])

export type WitnessOutcomeStatus = 'passed' | 'failed' | 'skipped'

export interface FakeHttpRequestRecord {
  readonly method: string
  readonly path: string
  readonly query: string
  readonly headers: Readonly<Record<string, string | string[] | undefined>>
  readonly body: string
  readonly json: unknown
  readonly matched: boolean
}

export interface FakeHttpResponse {
  readonly status?: number | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly body?: unknown
}

export type FakeRouteHandler = (
  req: FakeHttpRequestRecord,
) => FakeHttpResponse | Promise<FakeHttpResponse>

export interface FakeNetworkServerHandle {
  readonly baseUrl: string
  readonly port: number
  readonly url: (path: string) => string
  readonly requests: () => readonly FakeHttpRequestRecord[]
  readonly unexpectedRequests: () => readonly FakeHttpRequestRecord[]
  readonly route: (
    method: string,
    path: string,
    handler: FakeRouteHandler,
    options?: { readonly prefix?: boolean | undefined },
  ) => void
  readonly reset: () => void
  readonly close: () => Promise<void>
}

export interface PackageWitnessContext {
  readonly consumerDir: string
  readonly importPackage: <T = Record<string, unknown>>(specifier: string) => Promise<T>
  readonly server: FakeNetworkServerHandle
  readonly createTempDir: (prefix?: string) => string
  readonly assert: typeof import('node:assert/strict')
}

export interface PackageWitnessDefinition {
  readonly id: string
  readonly symbols: readonly string[]
  readonly positive: (ctx: PackageWitnessContext) => void | Promise<void>
  readonly negativeControl: (ctx: PackageWitnessContext) => void | Promise<void>
  readonly skip?: boolean | undefined
}

export interface WitnessOutcome {
  readonly status: WitnessOutcomeStatus
  readonly error?: string | undefined
}

export interface PackageWitnessExecutionResult {
  readonly id: string
  readonly suite: string
  readonly symbols: readonly string[]
  readonly positive: WitnessOutcome
  readonly negativeControl: WitnessOutcome
}

export interface RuntimeExportAudit {
  readonly specifier: string
  readonly exportedKeys: readonly string[]
  readonly resolvedUrl?: string | undefined
  readonly error?: string | undefined
}

export interface TscTypeWitnessResult {
  readonly passed: boolean
  readonly checkedSymbols: readonly string[]
  readonly positiveError?: string | undefined
  readonly negativeControlPassed: boolean
  readonly negativeControlError?: string | undefined
}

export interface PackageApiGateInputs {
  readonly inventory: PackageApiInventory
  readonly witnessResults: readonly PackageWitnessExecutionResult[]
  readonly tscResult: TscTypeWitnessResult
  readonly runtimeAudits: readonly RuntimeExportAudit[]
}

export interface PrepareIsolatedConsumerEnvOptions {
  readonly root: string
  readonly hostNodeModulesRoot?: string | undefined
  readonly externalPeers?: readonly string[] | undefined
  readonly tempBaseDir?: string | undefined
}

export interface IsolatedConsumerEnv {
  readonly tempRoot: string
  readonly packDir: string
  readonly consumerDir: string
  readonly packedPackages: ReadonlyMap<string, string>
  readonly linkedPeers: readonly string[]
  readonly cleanup: () => void
}

export interface RunTscTypeWitnessesOptions {
  readonly consumerDir: string
  readonly inventory: PackageApiInventory
  readonly hostNodeModulesRoot?: string | undefined
}

export interface RunRuntimeExportAuditsOptions {
  readonly consumerDir: string
  readonly specifiers: readonly string[]
}

export interface RunWitnessSuitesOptions {
  readonly root: string
  readonly consumerDir: string
  readonly suites: readonly string[]
}

export interface RunPackageApiGateOptions {
  readonly root?: string | undefined
  readonly hostNodeModulesRoot?: string | undefined
  readonly externalPeers?: readonly string[] | undefined
  readonly writeCache?: boolean | undefined
}

export interface PackageApiGateReport {
  readonly generatedAt: string
  readonly packages: number
  readonly entryPoints: number
  readonly totalSymbols: number
  readonly runtimeSymbols: number
  readonly typeSymbols: number
  readonly witnessedRuntimeSymbols: number
  readonly witnessedTypeSymbols: number
  readonly suites: readonly string[]
  readonly tsc: TscTypeWitnessResult
  readonly runtimeAudits: readonly RuntimeExportAudit[]
  readonly witnessResults: readonly PackageWitnessExecutionResult[]
  readonly failures: readonly string[]
}

interface DefaultFakeRoute {
  readonly methods: readonly string[]
  readonly path: string
  readonly prefix: boolean
  readonly requireJson: boolean
  readonly status: number
  readonly body: unknown
}

const DEFAULT_FAKE_ROUTES: readonly DefaultFakeRoute[] = Object.freeze([
  {
    methods: ['GET'],
    path: '/health',
    prefix: false,
    requireJson: false,
    status: 200,
    body: { ok: true, service: 'package-api-gate-fake-server' },
  },
  {
    methods: ['POST'],
    path: '/jderest/v2/tokenrequest',
    prefix: false,
    requireJson: true,
    status: 200,
    body: {
      username: 'JDE',
      environment: 'JDV920',
      role: '*ALL',
      jasserver: 'http://127.0.0.1/jas',
      userInfo: {
        token: 'fake-ais-token-001',
        langPref: ' ',
        locale: 'en',
        dateFormat: 'MDE',
        dateSeperator: '/',
        simpleDateFormat: 'MM/dd/yyyy',
        decimalFormat: '.',
        addressNumber: 6001,
        alphaName: 'Fake Operator',
      },
      userAuthorized: true,
    },
  },
  {
    methods: ['POST'],
    path: '/jderest/v2/tokenrequest/logout',
    prefix: false,
    requireJson: true,
    status: 200,
    body: { deprecated: false },
  },
  {
    methods: ['GET', 'POST'],
    path: '/jderest/v2/defaultconfig',
    prefix: false,
    requireJson: false,
    status: 200,
    body: {
      jasHost: 'fake-jas.local',
      defaultEnvironment: 'JDV920',
      defaultRole: '*ALL',
      aisVersion: '9.2.8.0',
      capabilityList: [{ name: 'grid', shortDescription: 'Grid' }],
    },
  },
  {
    methods: ['POST'],
    path: '/jderest/v2/dataservice',
    prefix: false,
    requireJson: true,
    status: 200,
    body: {
      fs_DATABROWSE_F0101: {
        title: 'Address Book Master',
        data: {
          gridData: {
            id: 1,
            fullGridId: '1',
            rowset: [],
            summary: { records: 0, moreRecords: false },
          },
        },
      },
    },
  },
  {
    methods: ['POST'],
    path: '/jderest/v2/formservice',
    prefix: false,
    requireJson: true,
    status: 200,
    body: {
      fs_P01012_W01012B: {
        title: 'Work With Addresses',
        data: { gridData: { rowset: [], summary: { records: 0, moreRecords: false } } },
        errors: [],
        warnings: [],
      },
    },
  },
  {
    methods: ['POST'],
    path: '/jderest/v2/appstack',
    prefix: false,
    requireJson: true,
    status: 200,
    body: {
      stackId: 1,
      stateId: 1,
      rid: 'fake-rid-1',
      currentApp: 'P01012_W01012B',
      fs_P01012_W01012B: {
        title: 'Work With Addresses',
        data: {},
        errors: [],
        warnings: [],
      },
    },
  },
  {
    methods: ['POST'],
    path: '/jderest/v3/orchestrator/',
    prefix: true,
    requireJson: true,
    status: 200,
    body: { jde__status: 'SUCCESS', rows: [] },
  },
  {
    methods: ['POST'],
    path: '/jderest/v2/ube/launch',
    prefix: false,
    requireJson: true,
    status: 200,
    body: { jobNumber: 1001, jobStatus: 'S' },
  },
  {
    methods: ['POST'],
    path: '/jderest/v2/watchlist',
    prefix: false,
    requireJson: true,
    status: 200,
    body: { watchlistData: [] },
  },
  {
    methods: ['POST'],
    path: '/jderest/v2/file/',
    prefix: true,
    requireJson: true,
    status: 200,
    body: { mediaObjects: [] },
  },
  {
    methods: ['GET'],
    path: '/jderest/v3/open-api-catalog3',
    prefix: false,
    requireJson: false,
    status: 200,
    body: { openapi: '3.0.1', paths: {} },
  },
  {
    methods: ['GET', 'POST'],
    path: '/jderest/discover',
    prefix: false,
    requireJson: false,
    status: 200,
    body: { orchestrations: [] },
  },
  {
    methods: ['POST'],
    path: '/jderest/studio/login',
    prefix: false,
    requireJson: true,
    status: 200,
    body: { token: 'fake-studio-token', environment: 'JDV920' },
  },
  {
    methods: ['GET', 'POST'],
    path: '/jderest/studio/getStudioVersion',
    prefix: false,
    requireJson: false,
    status: 200,
    body: { studioVersion: '9.2.8.0' },
  },
  {
    methods: ['GET', 'POST'],
    path: '/jderest/studio/udo/getList/',
    prefix: true,
    requireJson: false,
    status: 200,
    body: { udoList: [] },
  },
  {
    methods: ['GET', 'POST'],
    path: '/jderest/studio/udo/getSingle/',
    prefix: true,
    requireJson: false,
    status: 200,
    body: { name: 'ORCH_FAKE', omwObjectName: 'ORCH_FAKE', steps: [] },
  },
  {
    methods: ['GET'],
    path: '/world/state',
    prefix: false,
    requireJson: false,
    status: 200,
    body: { ok: true, events: [] },
  },
  {
    methods: ['POST'],
    path: '/world/reset',
    prefix: false,
    requireJson: false,
    status: 200,
    body: { ok: true },
  },
])

// ---------------------------------------------------------------------------------------------
// Witness helper

export function definePackageWitness(
  definition: PackageWitnessDefinition,
): PackageWitnessDefinition {
  if (typeof definition.id !== 'string' || definition.id.trim() === '') {
    throw new Error('definePackageWitness requires a non-empty string "id".')
  }
  const rawSymbols: readonly string[] = definition.symbols
  if (!Array.isArray(rawSymbols) || rawSymbols.length === 0) {
    throw new Error(`Witness "${definition.id}" must declare at least one symbol id.`)
  }
  const validatedSymbols: string[] = []
  for (const sym of rawSymbols) {
    if (typeof sym !== 'string' || !sym.includes('#')) {
      throw new Error(
        `Witness "${definition.id}" symbol "${String(sym)}" must use "<specifier>#<name>" format.`,
      )
    }
    validatedSymbols.push(sym)
  }
  if (typeof definition.positive !== 'function') {
    throw new Error(`Witness "${definition.id}" must define a "positive(ctx)" function.`)
  }
  if (typeof definition.negativeControl !== 'function') {
    throw new Error(`Witness "${definition.id}" must define a "negativeControl(ctx)" function.`)
  }
  return Object.freeze({
    ...definition,
    symbols: Object.freeze(validatedSymbols),
  })
}

// ---------------------------------------------------------------------------------------------
// Pure completeness gate evaluator

function formatOutcomeSuffix(error: string | undefined): string {
  return error !== undefined && error.trim() !== '' ? `: ${error}` : ''
}

function evaluateSingleWitness(
  witness: PackageWitnessExecutionResult,
  allSymbolIds: ReadonlySet<string>,
  seenIds: Set<string>,
): { readonly covered: readonly string[]; readonly failures: readonly string[] } {
  const failures: string[] = []
  if (seenIds.has(witness.id)) {
    failures.push(`Duplicate package witness id "${witness.id}".`)
  }
  seenIds.add(witness.id)
  if (witness.symbols.length === 0) {
    failures.push(`Package witness "${witness.id}" maps no symbols.`)
  }
  for (const symId of witness.symbols) {
    if (!allSymbolIds.has(symId)) {
      failures.push(`Package witness "${witness.id}" references removed export "${symId}".`)
    }
  }
  if (witness.positive.status !== 'passed') {
    failures.push(
      `Package witness "${witness.id}" positive check ${witness.positive.status}${formatOutcomeSuffix(witness.positive.error)}.`,
    )
  }
  if (witness.negativeControl.status !== 'passed') {
    failures.push(
      `Package witness "${witness.id}" negative control ${witness.negativeControl.status}${formatOutcomeSuffix(witness.negativeControl.error)}.`,
    )
  }
  const covered =
    failures.length === 0 ? witness.symbols.filter((symId) => allSymbolIds.has(symId)) : []
  return { covered, failures }
}

function evaluateTscResult(
  tscResult: TscTypeWitnessResult,
  allSymbolIds: ReadonlySet<string>,
  failures: string[],
): ReadonlySet<string> {
  if (!tscResult.passed) {
    failures.push(
      `TypeScript consumer type check failed${formatOutcomeSuffix(tscResult.positiveError)}.`,
    )
  }
  if (!tscResult.negativeControlPassed) {
    failures.push(
      `TypeScript consumer negative control failed${formatOutcomeSuffix(tscResult.negativeControlError)}.`,
    )
  }
  for (const symId of tscResult.checkedSymbols) {
    if (!allSymbolIds.has(symId)) {
      failures.push(`TypeScript type witness references removed export "${symId}".`)
    }
  }
  if (!tscResult.passed || !tscResult.negativeControlPassed) {
    return new Set<string>()
  }
  return new Set(tscResult.checkedSymbols.filter((symId) => allSymbolIds.has(symId)))
}

function auditSingleEntryPoint(
  specifier: string,
  audit: RuntimeExportAudit | undefined,
  expectedRuntime: readonly PackageApiSymbol[],
  allSymbolIds: ReadonlySet<string>,
  witnessedRuntime: ReadonlySet<string>,
  failures: string[],
): void {
  if (audit === undefined) {
    failures.push(`Entry point "${specifier}" was not audited at runtime.`)
    return
  }
  if (audit.error !== undefined) {
    failures.push(`Runtime import failed for "${specifier}": ${audit.error}`)
    return
  }
  const exportedKeySet = new Set(audit.exportedKeys)
  for (const key of audit.exportedKeys) {
    const symId = `${audit.specifier}#${key}`
    if (!allSymbolIds.has(symId)) {
      failures.push(
        `Runtime export "${symId}" exists in Object.keys(mod) but is missing from the package API inventory.`,
      )
    } else if (!witnessedRuntime.has(symId)) {
      failures.push(
        `Runtime export "${symId}" in Object.keys(mod) was not exercised by any passing witness.`,
      )
    }
  }
  for (const expected of expectedRuntime) {
    if (!exportedKeySet.has(expected.name)) {
      failures.push(
        `Inventory runtime export "${expected.id}" is missing from packed runtime Object.keys(mod).`,
      )
    }
  }
}

function evaluateRuntimeAudits(
  inventory: PackageApiInventory,
  runtimeAudits: readonly RuntimeExportAudit[],
  allSymbolIds: ReadonlySet<string>,
  witnessedRuntime: ReadonlySet<string>,
  failures: string[],
): void {
  const auditsBySpecifier = new Map<string, RuntimeExportAudit>()
  for (const audit of runtimeAudits) {
    auditsBySpecifier.set(audit.specifier, audit)
  }
  const expectedRuntimeBySpecifier = new Map<string, PackageApiSymbol[]>()
  for (const sym of inventory.symbols) {
    if (sym.surface !== 'runtime') {
      continue
    }
    const list = expectedRuntimeBySpecifier.get(sym.specifier) ?? []
    list.push(sym)
    expectedRuntimeBySpecifier.set(sym.specifier, list)
  }
  for (const entry of inventory.entryPoints) {
    auditSingleEntryPoint(
      entry.specifier,
      auditsBySpecifier.get(entry.specifier),
      expectedRuntimeBySpecifier.get(entry.specifier) ?? [],
      allSymbolIds,
      witnessedRuntime,
      failures,
    )
  }
}

export function evaluatePackageApiGate(inputs: PackageApiGateInputs): readonly string[] {
  const failures: string[] = []
  const allSymbolIds = new Set(inputs.inventory.symbols.map((sym) => sym.id))
  const seenWitnessIds = new Set<string>()
  const witnessedBySuites = new Set<string>()

  for (const witness of inputs.witnessResults) {
    const evaluated = evaluateSingleWitness(witness, allSymbolIds, seenWitnessIds)
    failures.push(...evaluated.failures)
    for (const symId of evaluated.covered) {
      witnessedBySuites.add(symId)
    }
  }

  const witnessedByTsc = evaluateTscResult(inputs.tscResult, allSymbolIds, failures)

  for (const sym of inputs.inventory.symbols) {
    if (sym.surface === 'runtime' && !witnessedBySuites.has(sym.id)) {
      failures.push(`Runtime export "${sym.id}" has no passing packed-tarball witness.`)
    } else if (
      sym.surface === 'type' &&
      !witnessedByTsc.has(sym.id) &&
      !witnessedBySuites.has(sym.id)
    ) {
      failures.push(`Type export "${sym.id}" has no passing type witness.`)
    }
  }

  evaluateRuntimeAudits(
    inputs.inventory,
    inputs.runtimeAudits,
    allSymbolIds,
    witnessedBySuites,
    failures,
  )

  return failures
}

// ---------------------------------------------------------------------------------------------
// Strict local HTTP fake AIS/Studio/World server

interface RegisteredFakeRoute {
  readonly method: string
  readonly path: string
  readonly prefix: boolean
  readonly handler: FakeRouteHandler
}

function readBodyText(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
    req.on('error', rejectBody)
  })
}

function serializeResponseBody(body: unknown): string {
  if (body === undefined) {
    return ''
  }
  if (typeof body === 'string') {
    return body
  }
  return JSON.stringify(body)
}

function sendJsonResponse(res: ServerResponse, response: FakeHttpResponse): void {
  const status = response.status ?? 200
  const headers: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    ...response.headers,
  }
  res.writeHead(status, headers)
  res.end(serializeResponseBody(response.body))
}

function matchPath(pathname: string, routePath: string, prefix: boolean): boolean {
  return prefix ? pathname.startsWith(routePath) : pathname === routePath
}

function parseOptionalJsonBody(body: string): { readonly ok: boolean; readonly value: unknown } {
  if (body.trim() === '') {
    return { ok: true, value: undefined }
  }
  try {
    return { ok: true, value: JSON.parse(body) as unknown }
  } catch {
    return { ok: false, value: undefined }
  }
}

export async function startFakeNetworkServer(): Promise<FakeNetworkServerHandle> {
  const customRoutes: RegisteredFakeRoute[] = []
  const recorded: FakeHttpRequestRecord[] = []
  const unexpected: FakeHttpRequestRecord[] = []

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase()
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    const pathname = parsedUrl.pathname
    const body = await readBodyText(req)
    const parsedJson = parseOptionalJsonBody(body)

    const customMatch = customRoutes.find(
      (entry) =>
        (entry.method === '*' || entry.method === method) &&
        matchPath(pathname, entry.path, entry.prefix),
    )
    if (customMatch !== undefined) {
      const record: FakeHttpRequestRecord = {
        method,
        path: pathname,
        query: parsedUrl.search,
        headers: req.headers,
        body,
        json: parsedJson.value,
        matched: true,
      }
      recorded.push(record)
      const reply = await customMatch.handler(record)
      sendJsonResponse(res, reply)
      return
    }

    const defaultMatch = DEFAULT_FAKE_ROUTES.find(
      (entry) => entry.methods.includes(method) && matchPath(pathname, entry.path, entry.prefix),
    )
    if (defaultMatch !== undefined) {
      if (defaultMatch.requireJson && !parsedJson.ok) {
        const badRecord: FakeHttpRequestRecord = {
          method,
          path: pathname,
          query: parsedUrl.search,
          headers: req.headers,
          body,
          json: undefined,
          matched: false,
        }
        recorded.push(badRecord)
        unexpected.push(badRecord)
        sendJsonResponse(res, {
          status: 400,
          body: { error: 'Invalid JSON request body', method, path: pathname },
        })
        return
      }
      recorded.push({
        method,
        path: pathname,
        query: parsedUrl.search,
        headers: req.headers,
        body,
        json: parsedJson.value,
        matched: true,
      })
      sendJsonResponse(res, { status: defaultMatch.status, body: defaultMatch.body })
      return
    }

    const missRecord: FakeHttpRequestRecord = {
      method,
      path: pathname,
      query: parsedUrl.search,
      headers: req.headers,
      body,
      json: parsedJson.value,
      matched: false,
    }
    recorded.push(missRecord)
    unexpected.push(missRecord)
    sendJsonResponse(res, {
      status: 404,
      body: { error: 'Unexpected request', method, path: pathname },
    })
  }

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((error: unknown) => {
      sendJsonResponse(res, { status: 500, body: { error: String(error) } })
    })
  })

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectListen)
      resolveListen()
    })
  })

  const address = server.address()
  if (address === null || typeof address === 'string') {
    server.close()
    throw new Error('Fake network server failed to bind an ephemeral TCP port.')
  }
  const baseUrl = `http://127.0.0.1:${address.port}`

  return {
    baseUrl,
    port: address.port,
    url: (path: string) => `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`,
    requests: () => [...recorded],
    unexpectedRequests: () => [...unexpected],
    route: (method, path, handler, options) => {
      customRoutes.unshift({
        method: method.toUpperCase(),
        path,
        prefix: options?.prefix ?? false,
        handler,
      })
    },
    reset: () => {
      customRoutes.length = 0
      recorded.length = 0
      unexpected.length = 0
    },
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((error) => {
          if (error !== undefined) {
            rejectClose(error)
          } else {
            resolveClose()
          }
        })
      }),
  }
}

// ---------------------------------------------------------------------------------------------
// Isolated packed-tarball consumer environment

function packPackageTarball(packageDir: string, packDir: string): string {
  if (!existsSync(join(packageDir, 'dist'))) {
    throw new Error(
      `Missing dist/ in ${packageDir} — build the package before running the packed-tarball gate.`,
    )
  }
  const out = execFileSync(PNPM_BIN, ['pack', '--pack-destination', packDir], {
    cwd: packageDir,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const tgzPath = out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.endsWith('.tgz'))
    .at(-1)
  if (tgzPath === undefined || !existsSync(tgzPath)) {
    throw new Error(`pnpm pack did not emit a .tgz tarball for ${packageDir}:\n${out}`)
  }
  return tgzPath
}

function extractTarballToNodeModules(consumerDir: string, pkgName: string, tgzPath: string): void {
  const installDir = join(consumerDir, 'node_modules', ...pkgName.split('/'))
  mkdirSync(installDir, { recursive: true })
  execFileSync('tar', ['-xzf', tgzPath, '--strip-components=1', '-C', installDir], {
    cwd: consumerDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function findExternalPeerPath(hostNodeModulesRoot: string, peerName: string): string | undefined {
  const parts = peerName.split('/')
  const direct = join(hostNodeModulesRoot, 'node_modules', ...parts)
  if (existsSync(direct)) {
    return realpathSync(direct)
  }
  const packagesDir = join(hostNodeModulesRoot, 'packages')
  if (!existsSync(packagesDir)) {
    return undefined
  }
  const dirNames = readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted()
  for (const dirName of dirNames) {
    const candidate = join(packagesDir, dirName, 'node_modules', ...parts)
    if (existsSync(candidate)) {
      return realpathSync(candidate)
    }
  }
  return undefined
}

function symlinkExternalPeers(
  consumerDir: string,
  hostNodeModulesRoot: string,
  peers: readonly string[],
): readonly string[] {
  const linked: string[] = []
  for (const peer of peers) {
    if (peer.startsWith('@tamesystems/')) {
      throw new Error(
        `Refusing to symlink workspace package "${peer}"; @tamesystems/* packages must come from packed .tgz tarballs.`,
      )
    }
    const target = findExternalPeerPath(hostNodeModulesRoot, peer)
    if (target === undefined) {
      continue
    }
    const dest = join(consumerDir, 'node_modules', ...peer.split('/'))
    mkdirSync(dirname(dest), { recursive: true })
    if (!existsSync(dest)) {
      symlinkSync(target, dest, SYMLINK_TYPE)
      linked.push(peer)
    }
  }
  return linked
}

export function prepareIsolatedConsumerEnv(
  options: PrepareIsolatedConsumerEnvOptions,
): IsolatedConsumerEnv {
  const hostRoot = options.hostNodeModulesRoot ?? REPO_ROOT
  const peers = options.externalPeers ?? DEFAULT_EXTERNAL_PEERS
  const packagesRoot = resolve(options.root, 'packages')
  if (!existsSync(packagesRoot)) {
    throw new Error(`Missing packages directory under ${options.root}.`)
  }
  const packageDirs = readdirSync(packagesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && isEcosystemPackageDir(entry.name))
    .map((entry) => resolve(packagesRoot, entry.name))
    .toSorted()
  if (packageDirs.length === 0) {
    throw new Error(`No ecosystem packages found under ${packagesRoot}.`)
  }

  const tempRoot = mkdtempSync(join(options.tempBaseDir ?? tmpdir(), 'rondo-pkg-api-gate-'))
  const packDir = join(tempRoot, 'packs')
  const consumerDir = join(tempRoot, 'consumer')
  mkdirSync(packDir, { recursive: true })
  mkdirSync(join(consumerDir, 'node_modules'), { recursive: true })

  try {
    const packedPackages = new Map<string, string>()
    for (const pkgDir of packageDirs) {
      const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as {
        readonly name: string
      }
      const tgzPath = packPackageTarball(pkgDir, packDir)
      packedPackages.set(manifest.name, tgzPath)
      extractTarballToNodeModules(consumerDir, manifest.name, tgzPath)
    }
    const linkedPeers = symlinkExternalPeers(consumerDir, hostRoot, peers)
    writeFileSync(
      join(consumerDir, 'package.json'),
      `${JSON.stringify({ name: 'package-api-gate-consumer', private: true, type: 'module' }, null, 2)}\n`,
      'utf8',
    )
    return {
      tempRoot,
      packDir,
      consumerDir,
      packedPackages,
      linkedPeers,
      cleanup: () => {
        rmSync(tempRoot, { recursive: true, force: true })
      },
    }
  } catch (error: unknown) {
    rmSync(tempRoot, { recursive: true, force: true })
    throw error
  }
}

// ---------------------------------------------------------------------------------------------
// Strict tsc --noEmit consumer type witnesses + negative control

function resolveTscScriptPath(hostNodeModulesRoot: string): string {
  const tscPath = resolve(hostNodeModulesRoot, 'node_modules', 'typescript', 'bin', 'tsc')
  if (!existsSync(tscPath)) {
    throw new Error(`TypeScript compiler entrypoint not found at ${tscPath}.`)
  }
  return tscPath
}

function buildPositiveTypeWitnessSource(typeSymbols: readonly PackageApiSymbol[]): string {
  const bySpecifier = new Map<string, PackageApiSymbol[]>()
  for (const sym of typeSymbols) {
    const list = bySpecifier.get(sym.specifier) ?? []
    list.push(sym)
    bySpecifier.set(sym.specifier, list)
  }
  const lines: string[] = []
  const aliases: string[] = []
  let counter = 0
  for (const [specifier, symbols] of bySpecifier) {
    const bindings: string[] = []
    for (const sym of symbols) {
      const alias = `__T_${counter}`
      counter += 1
      bindings.push(`${sym.name} as ${alias}`)
      aliases.push(alias)
    }
    lines.push(`import type { ${bindings.join(', ')} } from '${specifier}'`)
  }
  if (aliases.length > 0) {
    lines.push(`export type __WitnessedPackageTypes = [${aliases.join(', ')}]`)
  } else {
    lines.push('export type __WitnessedPackageTypes = []')
  }
  return `${lines.join('\n')}\n`
}

function writeConsumerTsconfig(consumerDir: string, fileName: string, entryFile: string): string {
  const configPath = join(consumerDir, fileName)
  writeFileSync(
    configPath,
    `${JSON.stringify(
      {
        compilerOptions: {
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          lib: ['ES2022', 'DOM', 'DOM.Iterable'],
          types: [],
        },
        include: [entryFile],
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
  return configPath
}

function formatSpawnOutput(stdout: string | null, stderr: string | null): string {
  return `${stdout ?? ''}\n${stderr ?? ''}`.trim().split(/\r?\n/).slice(-25).join('\n')
}

export function runTscTypeWitnesses(options: RunTscTypeWitnessesOptions): TscTypeWitnessResult {
  const hostRoot = options.hostNodeModulesRoot ?? REPO_ROOT
  const tscScript = resolveTscScriptPath(hostRoot)
  const typeSymbols = options.inventory.symbols.filter((sym) => sym.surface === 'type')
  const firstSpecifier = options.inventory.entryPoints[0]?.specifier

  writeFileSync(
    join(options.consumerDir, '__type-witness__.ts'),
    buildPositiveTypeWitnessSource(typeSymbols),
    'utf8',
  )
  const positiveConfig = writeConsumerTsconfig(
    options.consumerDir,
    'tsconfig.type-witness.json',
    '__type-witness__.ts',
  )
  const positiveRun = spawnSync(process.execPath, [tscScript, '--noEmit', '-p', positiveConfig], {
    cwd: options.consumerDir,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  })
  const passed = positiveRun.status === 0
  const positiveError = passed
    ? undefined
    : formatSpawnOutput(positiveRun.stdout, positiveRun.stderr)

  const negativeLines =
    firstSpecifier === undefined
      ? ['export const broken: string = 42']
      : [
          `import type { __NON_EXISTENT_PACKAGE_API_EXPORT__ } from '${firstSpecifier}'`,
          'export type __BrokenExport = __NON_EXISTENT_PACKAGE_API_EXPORT__',
          'export const __brokenAssignment: string = 42',
        ]
  writeFileSync(
    join(options.consumerDir, '__type-negative__.ts'),
    `${negativeLines.join('\n')}\n`,
    'utf8',
  )
  const negativeConfig = writeConsumerTsconfig(
    options.consumerDir,
    'tsconfig.type-negative.json',
    '__type-negative__.ts',
  )
  const negativeRun = spawnSync(process.execPath, [tscScript, '--noEmit', '-p', negativeConfig], {
    cwd: options.consumerDir,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  })
  const negativeControlPassed = negativeRun.status !== 0
  const negativeControlError = negativeControlPassed
    ? undefined
    : 'tsc negative control unexpectedly succeeded on missing export / invalid type assignment'

  return {
    passed,
    checkedSymbols: passed ? typeSymbols.map((sym) => sym.id) : [],
    ...(positiveError === undefined ? {} : { positiveError }),
    negativeControlPassed,
    ...(negativeControlError === undefined ? {} : { negativeControlError }),
  }
}

// ---------------------------------------------------------------------------------------------
// Runtime Object.keys(mod) audit from isolated packed tarballs

export function runRuntimeExportAudits(
  options: RunRuntimeExportAuditsOptions,
): readonly RuntimeExportAudit[] {
  const resultPath = join(options.consumerDir, '__audit-exports-result__.json')
  const scriptPath = join(options.consumerDir, '__audit-exports__.mjs')
  const scriptSource = [
    "import { writeFileSync } from 'node:fs'",
    "import { pathToFileURL } from 'node:url'",
    `const consumerPrefix = pathToFileURL(${JSON.stringify(options.consumerDir)}).href.toLowerCase()`,
    `const specifiers = ${JSON.stringify(options.specifiers)}`,
    'const audits = []',
    'for (const specifier of specifiers) {',
    '  try {',
    '    const resolvedUrl = import.meta.resolve(specifier)',
    '    if (!resolvedUrl.toLowerCase().startsWith(consumerPrefix)) {',
    '      audits.push({ specifier, exportedKeys: [], resolvedUrl, error: `Isolation breach: resolved outside consumerDir (${resolvedUrl})` })',
    '      continue',
    '    }',
    '    const mod = await import(specifier)',
    '    const exportedKeys = Object.keys(mod).sort()',
    '    audits.push({ specifier, exportedKeys, resolvedUrl })',
    '  } catch (error) {',
    '    audits.push({ specifier, exportedKeys: [], error: error instanceof Error ? error.message : String(error) })',
    '  }',
    '}',
    `writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify(audits, null, 2), 'utf8')`,
    '',
  ].join('\n')

  writeFileSync(scriptPath, scriptSource, 'utf8')
  const run = spawnSync(process.execPath, [scriptPath], {
    cwd: options.consumerDir,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  })
  if (run.status !== 0 || !existsSync(resultPath)) {
    throw new Error(
      `Runtime export audit process failed:\n${formatSpawnOutput(run.stdout, run.stderr)}`,
    )
  }
  return JSON.parse(readFileSync(resultPath, 'utf8')) as readonly RuntimeExportAudit[]
}

// ---------------------------------------------------------------------------------------------
// Isolated witness suite runner

function buildRunnerServerLines(): readonly string[] {
  return [
    'async function startRunnerServer() {',
    '  const customRoutes = []',
    '  const recorded = []',
    '  const unexpected = []',
    '  const send = (res, reply) => {',
    "    const headers = { 'content-type': 'application/json; charset=utf-8', ...(reply.headers ?? {}) }",
    "    const payload = reply.body === undefined ? '' : typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body)",
    '    res.writeHead(reply.status ?? 200, headers)',
    '    res.end(payload)',
    '  }',
    '  const server = createServer((req, res) => {',
    '    const chunks = []',
    '    req.on("data", (c) => chunks.push(c))',
    '    req.on("end", async () => {',
    '      try {',
    "        const method = (req.method ?? 'GET').toUpperCase()",
    "        const parsed = new URL(req.url ?? '/', 'http://127.0.0.1')",
    '        const body = Buffer.concat(chunks).toString("utf8")',
    '        let json = undefined',
    '        let jsonOk = true',
    "        if (body.trim() !== '') {",
    '          try { json = JSON.parse(body) } catch { jsonOk = false }',
    '        }',
    '        const matchPath = (p, target, prefix) => (prefix ? p.startsWith(target) : p === target)',
    '        const custom = customRoutes.find((r) => (r.method === "*" || r.method === method) && matchPath(parsed.pathname, r.path, r.prefix))',
    '        if (custom) {',
    '          const rec = { method, path: parsed.pathname, query: parsed.search, headers: req.headers, body, json, matched: true }',
    '          recorded.push(rec)',
    '          send(res, await custom.handler(rec))',
    '          return',
    '        }',
    '        const def = DEFAULT_ROUTES.find((r) => r.methods.includes(method) && matchPath(parsed.pathname, r.path, r.prefix))',
    '        if (def) {',
    '          if (def.requireJson && !jsonOk) {',
    '            const bad = { method, path: parsed.pathname, query: parsed.search, headers: req.headers, body, json: undefined, matched: false }',
    '            recorded.push(bad); unexpected.push(bad)',
    "            send(res, { status: 400, body: { error: 'Invalid JSON request body', method, path: parsed.pathname } })",
    '            return',
    '          }',
    '          recorded.push({ method, path: parsed.pathname, query: parsed.search, headers: req.headers, body, json, matched: true })',
    '          send(res, { status: def.status, body: def.body })',
    '          return',
    '        }',
    '        const miss = { method, path: parsed.pathname, query: parsed.search, headers: req.headers, body, json, matched: false }',
    '        recorded.push(miss); unexpected.push(miss)',
    "        send(res, { status: 404, body: { error: 'Unexpected request', method, path: parsed.pathname } })",
    '      } catch (err) {',
    '        send(res, { status: 500, body: { error: err instanceof Error ? err.message : String(err) } })',
    '      }',
    '    })',
    '  })',
    '  await new Promise((resolveListen, rejectListen) => {',
    "    server.once('error', rejectListen)",
    "    server.listen(0, '127.0.0.1', () => { server.off('error', rejectListen); resolveListen() })",
    '  })',
    '  const addr = server.address()',
    '  const baseUrl = `http://127.0.0.1:${addr.port}`',
    '  return {',
    '    baseUrl,',
    '    port: addr.port,',
    "    url: (p) => `${baseUrl}${p.startsWith('/') ? p : `/${p}`}`,",
    '    requests: () => [...recorded],',
    '    unexpectedRequests: () => [...unexpected],',
    '    route: (method, path, handler, options) => {',
    '      customRoutes.unshift({ method: method.toUpperCase(), path, prefix: Boolean(options?.prefix), handler })',
    '    },',
    '    reset: () => { customRoutes.length = 0; recorded.length = 0; unexpected.length = 0 },',
    '    close: () => new Promise((r, j) => server.close((e) => (e ? j(e) : r()))),',
    '  }',
    '}',
  ]
}

function buildIsolatedRunnerSource(
  consumerDir: string,
  suiteEntries: readonly { readonly original: string; readonly copied: string }[],
  resultPath: string,
): string {
  return [
    "import assert from 'node:assert/strict'",
    "import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'",
    "import { createServer } from 'node:http'",
    "import { join } from 'node:path'",
    "import { pathToFileURL } from 'node:url'",
    '',
    `const CONSUMER_DIR = ${JSON.stringify(consumerDir)}`,
    'const CONSUMER_PREFIX = pathToFileURL(CONSUMER_DIR).href.toLowerCase()',
    `const DEFAULT_ROUTES = ${JSON.stringify(DEFAULT_FAKE_ROUTES)}`,
    `const SUITES = ${JSON.stringify(suiteEntries)}`,
    `const RESULT_PATH = ${JSON.stringify(resultPath)}`,
    '',
    'function definePackageWitness(definition) {',
    "  if (typeof definition?.id !== 'string' || definition.id.trim() === '') {",
    "    throw new Error('definePackageWitness requires a non-empty string id.')",
    '  }',
    '  if (!Array.isArray(definition.symbols) || definition.symbols.length === 0) {',
    '    throw new Error(`Witness "${definition.id}" must declare at least one symbol.`)',
    '  }',
    "  if (typeof definition.positive !== 'function' || typeof definition.negativeControl !== 'function') {",
    '    throw new Error(`Witness "${definition.id}" must provide positive(ctx) and negativeControl(ctx).`)',
    '  }',
    '  return Object.freeze({ ...definition, symbols: Object.freeze([...definition.symbols]) })',
    '}',
    '',
    ...buildRunnerServerLines(),
    '',
    'async function importPackage(specifier) {',
    '  const resolved = import.meta.resolve(specifier)',
    "  if (specifier.startsWith('@tamesystems/') && !resolved.toLowerCase().startsWith(CONSUMER_PREFIX)) {",
    '    throw new Error(`Isolation breach: "${specifier}" resolved outside consumerDir (${resolved})`)',
    '  }',
    '  return import(specifier)',
    '}',
    '',
    'async function runPhase(fn, ctx, skipped) {',
    "  if (skipped) return { status: 'skipped' }",
    "  if (typeof fn !== 'function') return { status: 'failed', error: 'Missing witness phase function' }",
    '  try {',
    '    await fn(ctx)',
    "    return { status: 'passed' }",
    '  } catch (error) {',
    "    return { status: 'failed', error: error instanceof Error ? error.message : String(error) }",
    '  }',
    '}',
    '',
    'const scratchRoot = join(CONSUMER_DIR, "__scratch__")',
    'mkdirSync(scratchRoot, { recursive: true })',
    'const server = await startRunnerServer()',
    'const results = []',
    'try {',
    '  for (const suite of SUITES) {',
    '    const mod = await import(pathToFileURL(suite.copied).href)',
    '    let list',
    "    if (typeof mod.default === 'function') {",
    '      list = await mod.default({ definePackageWitness })',
    '    } else if (Array.isArray(mod.default)) {',
    '      list = mod.default',
    '    } else if (Array.isArray(mod.witnesses)) {',
    '      list = mod.witnesses',
    '    } else {',
    '      throw new Error(`Suite "${suite.original}" must export default ({ definePackageWitness }) => [...] or export const witnesses = [...]`)',
    '    }',
    '    for (const witness of list) {',
    '      const witnessDirs = []',
    '      const ctx = {',
    '        consumerDir: CONSUMER_DIR,',
    '        importPackage,',
    '        server,',
    '        assert,',
    '        createTempDir: (prefix = "w-") => {',
    '          const dir = mkdtempSync(join(scratchRoot, prefix))',
    '          witnessDirs.push(dir)',
    '          return dir',
    '        },',
    '      }',
    '      const isSkipped = Boolean(witness.skip)',
    '      server.reset()',
    '      const positive = await runPhase(witness.positive, ctx, isSkipped)',
    '      server.reset()',
    '      const negativeControl = await runPhase(witness.negativeControl, ctx, isSkipped)',
    '      for (const dir of witnessDirs) rmSync(dir, { recursive: true, force: true })',
    '      results.push({',
    '        id: String(witness.id ?? ""),',
    '        suite: suite.original,',
    '        symbols: Array.isArray(witness.symbols) ? witness.symbols : [],',
    '        positive,',
    '        negativeControl,',
    '      })',
    '    }',
    '  }',
    '} finally {',
    '  await server.close()',
    '  rmSync(scratchRoot, { recursive: true, force: true })',
    '}',
    "writeFileSync(RESULT_PATH, JSON.stringify(results, null, 2), 'utf8')",
    '',
  ].join('\n')
}

export function runWitnessSuites(
  options: RunWitnessSuitesOptions,
): readonly PackageWitnessExecutionResult[] {
  if (options.suites.length === 0) {
    return []
  }
  const suitesDir = join(options.consumerDir, '__suites__')
  mkdirSync(suitesDir, { recursive: true })
  const copiedSuites: { readonly original: string; readonly copied: string }[] = []

  for (let index = 0; index < options.suites.length; index += 1) {
    const suiteRel = options.suites[index] ?? ''
    const sourcePath = resolve(options.root, suiteRel)
    if (!existsSync(sourcePath)) {
      throw new Error(`Registered package witness suite not found: ${suiteRel}`)
    }
    const destPath = join(suitesDir, `${String(index).padStart(3, '0')}-${basename(sourcePath)}`)
    copyFileSync(sourcePath, destPath)
    copiedSuites.push({ original: suiteRel, copied: destPath })
  }

  const resultPath = join(options.consumerDir, '__witness-results__.json')
  const runnerPath = join(options.consumerDir, '__runner__.mjs')
  writeFileSync(
    runnerPath,
    buildIsolatedRunnerSource(options.consumerDir, copiedSuites, resultPath),
    'utf8',
  )

  const run = spawnSync(process.execPath, [runnerPath], {
    cwd: options.consumerDir,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  })
  if (run.status !== 0 || !existsSync(resultPath)) {
    throw new Error(
      `Isolated package witness runner failed:\n${formatSpawnOutput(run.stdout, run.stderr)}`,
    )
  }
  return JSON.parse(readFileSync(resultPath, 'utf8')) as readonly PackageWitnessExecutionResult[]
}

// ---------------------------------------------------------------------------------------------
// End-to-end gate orchestrator

function readRegisteredSuites(root: string): readonly string[] {
  const registryPath = resolve(root, 'e2e', 'inventory', 'package-api-witnesses.json')
  if (!existsSync(registryPath)) {
    throw new Error(`Missing package witness registry: ${registryPath}`)
  }
  const parsed: unknown = JSON.parse(readFileSync(registryPath, 'utf8'))
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('e2e/inventory/package-api-witnesses.json must contain an object.')
  }
  const suites = (parsed as { readonly suites?: unknown }).suites
  if (!Array.isArray(suites) || !suites.every((entry) => typeof entry === 'string')) {
    throw new Error(
      'e2e/inventory/package-api-witnesses.json must contain a "suites" array of file paths.',
    )
  }
  return suites
}

function verifyCheckedInManifest(root: string): string | undefined {
  const snapshotPath = resolve(root, 'e2e', 'inventory', 'package-api.json')
  if (!existsSync(snapshotPath)) {
    return 'e2e/inventory/package-api.json is missing. Run `node scripts/derive-package-api.ts`.'
  }
  const existing = readFileSync(snapshotPath, 'utf8')
  const rendered = renderPackageApiJson(root)
  if (existing !== rendered) {
    return 'e2e/inventory/package-api.json is stale. Run `node scripts/derive-package-api.ts`.'
  }
  return undefined
}

function collectCoveredSymbolSets(
  witnessResults: readonly PackageWitnessExecutionResult[],
  tscResult: TscTypeWitnessResult,
): { readonly runtime: ReadonlySet<string>; readonly type: ReadonlySet<string> } {
  const runtime = new Set<string>()
  const type = new Set<string>()
  for (const w of witnessResults) {
    if (w.positive.status === 'passed' && w.negativeControl.status === 'passed') {
      for (const symId of w.symbols) {
        runtime.add(symId)
        type.add(symId)
      }
    }
  }
  if (tscResult.passed && tscResult.negativeControlPassed) {
    for (const symId of tscResult.checkedSymbols) {
      type.add(symId)
    }
  }
  return { runtime, type }
}

function countWitnessedSymbols(
  inventory: PackageApiInventory,
  witnessResults: readonly PackageWitnessExecutionResult[],
  tscResult: TscTypeWitnessResult,
): { readonly runtime: number; readonly type: number } {
  const covered = collectCoveredSymbolSets(witnessResults, tscResult)
  let runtime = 0
  let type = 0
  for (const sym of inventory.symbols) {
    if (sym.surface === 'runtime' && covered.runtime.has(sym.id)) {
      runtime += 1
    } else if (sym.surface === 'type' && covered.type.has(sym.id)) {
      type += 1
    }
  }
  return { runtime, type }
}

export function runPackageApiGate(options: RunPackageApiGateOptions = {}): PackageApiGateReport {
  const root = options.root ?? REPO_ROOT
  const hostNodeModulesRoot = options.hostNodeModulesRoot ?? REPO_ROOT
  const inventory = derivePackageApiInventory(root)
  const summary = packageApiSummary(inventory)
  const manifestError = verifyCheckedInManifest(root)
  const suites = readRegisteredSuites(root)

  const env = prepareIsolatedConsumerEnv({
    root,
    hostNodeModulesRoot,
    externalPeers: options.externalPeers,
  })
  try {
    const tsc = runTscTypeWitnesses({
      consumerDir: env.consumerDir,
      inventory,
      hostNodeModulesRoot,
    })
    const runtimeAudits = runRuntimeExportAudits({
      consumerDir: env.consumerDir,
      specifiers: inventory.entryPoints.map((entry) => entry.specifier),
    })
    const witnessResults = runWitnessSuites({
      root,
      consumerDir: env.consumerDir,
      suites,
    })
    const gateFailures = evaluatePackageApiGate({
      inventory,
      witnessResults,
      tscResult: tsc,
      runtimeAudits,
    })
    const failures =
      manifestError === undefined ? [...gateFailures] : [manifestError, ...gateFailures]
    const witnessed = countWitnessedSymbols(inventory, witnessResults, tsc)
    const report: PackageApiGateReport = {
      generatedAt: new Date().toISOString(),
      packages: summary.packages,
      entryPoints: summary.entryPoints,
      totalSymbols: summary.total,
      runtimeSymbols: summary.runtime,
      typeSymbols: summary.type,
      witnessedRuntimeSymbols: witnessed.runtime,
      witnessedTypeSymbols: witnessed.type,
      suites,
      tsc,
      runtimeAudits,
      witnessResults,
      failures,
    }
    if (options.writeCache !== false) {
      const cacheDir = join(root, '.verifiability-cache')
      mkdirSync(cacheDir, { recursive: true })
      writeFileSync(
        join(cacheDir, 'package-api-gate.json'),
        `${JSON.stringify(report, null, 2)}\n`,
        'utf8',
      )
    }
    return report
  } finally {
    env.cleanup()
  }
}

function isMainModule(): boolean {
  if (import.meta.main) {
    return true
  }
  return (
    process.argv[1] !== undefined &&
    resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
  )
}

if (isMainModule()) {
  const report = runPackageApiGate()
  if (report.failures.length === 0) {
    process.stdout.write(
      `ok  package API completeness gate: ${report.packages} packages, ${report.entryPoints} entry points, ${report.witnessedRuntimeSymbols}/${report.runtimeSymbols} runtime, ${report.witnessedTypeSymbols}/${report.typeSymbols} type symbols witnessed\n`,
    )
  } else {
    for (const failure of report.failures) {
      process.stderr.write(`FAIL ${failure}\n`)
    }
    process.exitCode = 1
  }
}
