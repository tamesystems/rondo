import { spawnSync } from 'node:child_process'
import { createHash, randomInt, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, posix, relative, resolve } from 'node:path'

import {
  CLASSIC_PAGE_TRUST_FILE,
  gitAt,
  injectTrustManifestScriptTag,
} from '../packages/rondo-packager/src/index.ts'
import { compareCodePoints } from './oxc-ast.ts'

// Single executable check registry & immutable `dist/` digest provenance authority shared by
// `pnpm run verify`, `pnpm run package`, `scripts/release.ts`, `scripts/th3-qualify.ts`, and
// `.github/workflows/ci.yml`. All steps execute directly via `process.execPath` (no shell).

export interface CheckStep {
  readonly id: string
  readonly label: string
  readonly args: readonly string[]
  readonly cwd?: string | undefined
  readonly note?: string | undefined
}

export const TEST_SEED_ENV_VAR = 'RONDO_TEST_SEED'
const MAX_TEST_SEED = 2_147_483_647

export interface UnitTestOrder {
  readonly args: readonly string[]
  readonly seed: number | undefined
}

function isCiEnv(env: NodeJS.ProcessEnv): boolean {
  const ci = env.CI?.trim().toLowerCase()
  return ci !== undefined && ci !== '' && ci !== '0' && ci !== 'false'
}

export function resolveUnitTestOrder(
  env: NodeJS.ProcessEnv = process.env,
  nextSeed: () => number = () => randomInt(1, MAX_TEST_SEED + 1),
): UnitTestOrder {
  const rawSeed = env[TEST_SEED_ENV_VAR]?.trim()
  const hasExplicitSeed = rawSeed !== undefined && rawSeed !== ''
  if (!hasExplicitSeed && !isCiEnv(env)) {
    return { args: [], seed: undefined }
  }
  let seed: number
  if (hasExplicitSeed) {
    const parsed = Number(rawSeed)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_TEST_SEED) {
      throw new Error(`${TEST_SEED_ENV_VAR} must be an integer between 1 and ${MAX_TEST_SEED}.`)
    }
    seed = parsed
  } else {
    seed = nextSeed()
  }
  return {
    args: ['--sequence.shuffle.files', `--sequence.seed=${seed}`],
    seed,
  }
}

export interface DistFileDigest {
  readonly path: string
  readonly sha256: string
  readonly bytes: number
}

export const BUILD_RECEIPT_ENV_VAR = 'RONDO_BUILD_RECEIPT'

export interface DistDigestManifest {
  readonly version: 2
  readonly page: string
  readonly distDir: string
  readonly gitHead: string
  readonly sourceFingerprint: string
  readonly digest: string
  readonly fileCount: number
  readonly totalBytes: number
  readonly files: readonly DistFileDigest[]
}

export const ECOSYSTEM_BUILD_PACKAGES = [
  'packages/jde-wire',
  'packages/durable-effects',
  'packages/floor-io',
  'packages/floor-native',
  'packages/jde-classic-page',
  'packages/jde-ais',
  'packages/jde-jas',
  'packages/jde-orchestrator',
  'packages/jde-testing',
  'packages/jde',
] as const

const KENTO_THEME_SUBCOMMANDS = [
  ['check'],
  ['lint'],
  ['test'],
  ['build', '--check'],
  ['audit'],
] as const

function vpBin(root: string): string {
  return join(root, 'node_modules', 'vite-plus', 'bin', 'vp')
}

function kentoBin(root: string): string {
  return join(root, 'node_modules', '@tamesystems', 'kento', 'bin', 'kento.mjs')
}

function registryScript(root: string): string {
  return join(root, 'scripts', 'check-registry.ts')
}

const SOURCE_FRESHNESS_PATHS = [
  'apps',
  'packages',
  'vite.config.ts',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.json',
  'kento.toml',
] as const

export function distDigestPath(root: string, page = 'studio'): string {
  return join(root, '.verifiability-cache', `dist-digest-${page}.json`)
}

/** Allocates a unique invocation-scoped build receipt path under `.verifiability-cache/`. */
export function createInvocationReceiptPath(root: string, page = 'studio'): string {
  return join(
    root,
    '.verifiability-cache',
    `dist-receipt-${page}-${process.pid}-${randomUUID()}.json`,
  )
}

/** Resolves the active build receipt path from CLI `--receipt=<path>`, env var, or default cache path. */
export function resolveBuildReceiptPath(
  root: string,
  page = 'studio',
  cliArgs: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): string {
  const flag = cliArgs.find((arg) => arg.startsWith('--receipt='))
  if (flag !== undefined) {
    const raw = flag.slice('--receipt='.length).trim()
    if (raw !== '') {
      return resolve(root, raw)
    }
  }
  const fromEnv = env[BUILD_RECEIPT_ENV_VAR]?.trim()
  if (fromEnv !== undefined && fromEnv !== '') {
    return resolve(root, fromEnv)
  }
  return distDigestPath(root, page)
}

function collectDistFiles(distDir: string): readonly string[] {
  const found: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(abs)
      } else if (entry.isFile()) {
        found.push(relative(distDir, abs).replaceAll('\\', '/'))
      }
    }
  }
  walk(distDir)
  return found.sort(compareCodePoints)
}

function collectNonGitSourceFiles(rootDir: string): readonly string[] {
  const found: string[] = []
  const walk = (absDir: string): void => {
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      if (entry.name === 'dist' || entry.name === 'node_modules' || entry.name === '.git') {
        continue
      }
      const abs = join(absDir, entry.name)
      if (entry.isDirectory()) {
        walk(abs)
      } else if (entry.isFile()) {
        found.push(relative(rootDir, abs).replaceAll('\\', '/'))
      }
    }
  }
  for (const rel of SOURCE_FRESHNESS_PATHS) {
    const abs = join(rootDir, rel)
    if (!existsSync(abs)) {
      continue
    }
    const st = statSync(abs)
    if (st.isDirectory()) {
      walk(abs)
    } else if (st.isFile()) {
      found.push(rel)
    }
  }
  return found.sort(compareCodePoints)
}

function hashFileEntry(rootDir: string, relPath: string): string {
  const abs = join(rootDir, relPath)
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    return `${JSON.stringify(relPath)}:missing`
  }
  const data = readFileSync(abs)
  const sha = createHash('sha256').update(data).digest('hex')
  return `${JSON.stringify(relPath)}:${data.byteLength}:${sha}`
}

/**
 * Computes the current repository `gitHead` and deterministic `sourceFingerprint` over build-relevant
 * source files (working-tree git status + dirty/untracked file digests, or direct source walk in
 * non-git test workspaces) so stale receipts after a commit or source edit are rejected.
 */
export function computeSourceProvenance(rootDir = resolve('.')): {
  readonly gitHead: string
  readonly sourceFingerprint: string
} {
  const git = gitAt(rootDir)
  const head = git(['rev-parse', 'HEAD'])
  const hash = createHash('sha256').update('rondo-source-provenance-v2\n')
  if (head !== undefined && head !== '') {
    hash.update(`gitHead:${head}\n`)
    const status = git([
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--',
      ...SOURCE_FRESHNESS_PATHS,
    ])
    if (status === undefined) {
      throw new Error('Could not read git working-tree status to certify source freshness.')
    }
    const records: string[] = []
    const tokens = status.split('\0')
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]
      if (token === undefined || token.length < 4) {
        continue
      }
      const code = token.slice(0, 2)
      const relPath = token.slice(3).replaceAll('\\', '/')
      if (code.includes('R') || code.includes('C')) {
        i += 1
      }
      records.push(`${code}:${hashFileEntry(rootDir, relPath)}`)
    }
    for (const rec of records.sort(compareCodePoints)) {
      hash.update(`${rec}\n`)
    }
    return { gitHead: head, sourceFingerprint: hash.digest('hex') }
  }
  hash.update('gitHead:non-git\n')
  for (const relPath of collectNonGitSourceFiles(rootDir)) {
    hash.update(`${hashFileEntry(rootDir, relPath)}\n`)
  }
  return { gitHead: 'non-git', sourceFingerprint: hash.digest('hex') }
}

/**
 * Computes an unambiguous SHA-256 build receipt over sorted `(path, byteLength, per-file sha256)`
 * entries inside `distDir`, bound to current `gitHead` and `sourceFingerprint`.
 */
export function computeDistDigest(
  distDir: string,
  page = 'studio',
  rootDir = resolve('.'),
): DistDigestManifest {
  if (!existsSync(distDir)) {
    throw new Error(`Build directory "${distDir}" does not exist; build "${page}" first.`)
  }
  const relFiles = collectDistFiles(distDir)
  if (relFiles.length === 0) {
    throw new Error(`Build directory "${distDir}" is empty; refusing to certify empty dist/.`)
  }
  const overall = createHash('sha256').update('rondo-build-receipt-v2\n')
  const files: DistFileDigest[] = []
  let totalBytes = 0
  for (const relPath of relFiles) {
    const normalized = posix.normalize(relPath)
    const data = readFileSync(join(distDir, normalized))
    const fileHash = createHash('sha256').update(data).digest('hex')
    // Unambiguous framed record: JSON-escaped path, exact byte length, and fixed-width SHA-256.
    overall.update(`${JSON.stringify(normalized)}:${data.byteLength}:${fileHash}\n`)
    totalBytes += data.byteLength
    files.push({ path: normalized, sha256: fileHash, bytes: data.byteLength })
  }
  const provenance = computeSourceProvenance(rootDir)
  return {
    version: 2,
    page,
    distDir: relative(rootDir, distDir).replaceAll('\\', '/'),
    gitHead: provenance.gitHead,
    sourceFingerprint: provenance.sourceFingerprint,
    digest: overall.digest('hex'),
    fileCount: files.length,
    totalBytes,
    files,
  }
}

/**
 * Embeds `trust-manifest.js` into a built Classic Page `dist/` and injects its script tag so the
 * manifest is covered by the next `writeDistDigest` receipt. Tampering with it fails verification.
 */
export function applyClassicPageTrustManifest(distDir: string, trustManifestScript: string): void {
  if (trustManifestScript.trim() === '') {
    throw new Error('Trust manifest script cannot be empty.')
  }
  const htmlPath = join(distDir, 'home.html')
  if (!existsSync(htmlPath)) {
    throw new Error(
      `Classic Page dist "${distDir}" is missing home.html for trust manifest injection.`,
    )
  }
  writeFileSync(join(distDir, CLASSIC_PAGE_TRUST_FILE), trustManifestScript, 'utf8')
  const html = readFileSync(htmlPath, 'utf8')
  writeFileSync(htmlPath, injectTrustManifestScriptTag(html), 'utf8')
}

/** Writes the immutable `dist/` build receipt into `.verifiability-cache/` (or `receiptPath`). */
export function writeDistDigest(
  rootDir: string,
  distDir: string,
  page = 'studio',
  receiptPath = distDigestPath(rootDir, page),
): DistDigestManifest {
  const manifest = computeDistDigest(distDir, page, rootDir)
  mkdirSync(dirname(receiptPath), { recursive: true })
  writeFileSync(receiptPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  return manifest
}

/** Reads the previously recorded `dist/` build receipt, if present. */
export function readDistDigest(
  rootDir: string,
  page = 'studio',
  receiptPath = distDigestPath(rootDir, page),
): DistDigestManifest | undefined {
  if (!existsSync(receiptPath)) {
    return undefined
  }
  return JSON.parse(readFileSync(receiptPath, 'utf8')) as DistDigestManifest
}

function assertReceiptFreshness(
  page: string,
  recorded: DistDigestManifest,
  actual: DistDigestManifest,
): void {
  if (recorded.version !== 2) {
    throw new Error(
      `Stale dist/ build receipt schema version (${String(recorded.version)}) for "${page}". Re-run build-studio.`,
    )
  }
  if (recorded.gitHead !== actual.gitHead) {
    throw new Error(
      `Stale dist/ build receipt for "${page}": built at git HEAD ${recorded.gitHead.slice(0, 12)}, current HEAD is ${actual.gitHead.slice(0, 12)}. Re-run build-studio.`,
    )
  }
  if (recorded.sourceFingerprint !== actual.sourceFingerprint) {
    throw new Error(
      `Stale dist/ build receipt for "${page}": source files changed since build (expected ${recorded.sourceFingerprint.slice(0, 12)}, current ${actual.sourceFingerprint.slice(0, 12)}). Re-run build-studio.`,
    )
  }
}

/**
 * Verifies that `distDir` matches the recorded v2 build receipt byte-for-byte (and any explicit
 * `expectedDigest`) AND that `gitHead` + `sourceFingerprint` remain fresh at consume time.
 */
export function verifyDistDigest(options: {
  readonly rootDir?: string | undefined
  readonly distDir: string
  readonly page?: string | undefined
  readonly receiptPath?: string | undefined
  readonly expectedDigest?: string | undefined
}): DistDigestManifest {
  const rootDir = options.rootDir ?? resolve('.')
  const page = options.page ?? 'studio'
  const receiptPath = options.receiptPath ?? resolveBuildReceiptPath(rootDir, page)
  const recorded = readDistDigest(rootDir, page, receiptPath)
  if (recorded === undefined) {
    throw new Error(
      `Missing immutable dist/ digest manifest for "${page}" (${receiptPath}). Run build-studio via scripts/check-registry.ts first.`,
    )
  }
  const actual = computeDistDigest(options.distDir, page, rootDir)
  if (recorded.digest !== actual.digest) {
    throw new Error(
      `Immutable dist/ digest mismatch for "${page}": expected ${recorded.digest.slice(0, 12)}, got ${actual.digest.slice(0, 12)}. Re-run a clean build before testing or packaging.`,
    )
  }
  if (options.expectedDigest !== undefined && options.expectedDigest !== actual.digest) {
    throw new Error(
      `Immutable dist/ digest mismatch for "${page}": expected ${options.expectedDigest.slice(0, 12)}, got ${actual.digest.slice(0, 12)}. Re-run a clean build before testing or packaging.`,
    )
  }
  assertReceiptFreshness(page, recorded, actual)
  return actual
}

export function buildCheckCatalog(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
): Readonly<Record<string, CheckStep>> {
  const vp = vpBin(root)
  const reg = registryScript(root)
  const unitTestOrder = resolveUnitTestOrder(env)
  const unitTests: CheckStep = {
    id: 'unit-tests',
    label: 'Tests',
    args: [vp, 'test', 'run', ...unitTestOrder.args],
    ...(unitTestOrder.seed === undefined
      ? {}
      : {
          note: `Test file order seed: ${unitTestOrder.seed}. Reproduce: pnpm exec vp test run --sequence.shuffle.files --sequence.seed=${unitTestOrder.seed}`,
        }),
  }
  return {
    'vp-check': {
      id: 'vp-check',
      label: 'Format, lint, and types',
      args: [vp, 'check'],
    },
    'theme-check': {
      id: 'theme-check',
      label: 'Theme tokens, WCAG contrast, and audit',
      args: [reg, '--step=theme-check'],
    },
    'jde-drift': {
      id: 'jde-drift',
      label: 'JDE AIS fixture drift',
      args: [join(root, 'scripts', 'check-jde-drift.ts')],
    },
    statecharts: {
      id: 'statecharts',
      label: 'Formal statechart protocols',
      args: [join(root, 'scripts', 'check-statecharts.ts')],
    },
    'effect-gateway': {
      id: 'effect-gateway',
      label: 'One effect gateway ratchet',
      args: [join(root, 'scripts', 'effect-gateway.ts')],
    },
    'ecosystem-build': {
      id: 'ecosystem-build',
      label: 'Ecosystem SDK build',
      args: [reg, '--step=ecosystem-build'],
    },
    'ecosystem-api': {
      id: 'ecosystem-api',
      label: 'Ecosystem API reports',
      args: [join(root, 'scripts', 'api-report.ts')],
    },
    'unit-tests': unitTests,
    'contracts-check': {
      id: 'contracts-check',
      label: 'Cross-component producer/consumer contract matrix',
      args: [join(root, 'scripts', 'contracts-check.ts')],
    },
    e2e: {
      id: 'e2e',
      label: 'Black-box E2E journeys against immutable dist build receipts',
      args: [join(root, 'scripts', 'e2e.ts')],
    },
    'mutation-changed': {
      id: 'mutation-changed',
      label: 'Changed safety mutations',
      args: [join(root, 'scripts', 'mutation-check.ts'), '--changed'],
    },
    'tier0-ast-mutation-changed': {
      id: 'tier0-ast-mutation-changed',
      label: 'Changed Tier-0 AST mutation ratchet',
      args: [join(root, 'scripts', 'ast-mutate.ts'), '--changed'],
    },
    'tier0-ast-mutation-cold': {
      id: 'tier0-ast-mutation-cold',
      label: 'Cold Tier-0 AST mutation ratchet',
      args: [join(root, 'scripts', 'ast-mutate.ts'), '--no-cache'],
    },
    sim: {
      id: 'sim',
      label: 'Deterministic simulation (DST)',
      args: [vp, 'test', 'run', 'packages/rondo-stacks/src/simulation.test.ts'],
    },
    'ignition-cas-conformance': {
      id: 'ignition-cas-conformance',
      label: 'Ignition Gateway strict CAS & fencing conformance',
      args: [
        vp,
        'test',
        'run',
        'packages/rondo-ignition-web/src/gateway-cas-conformance.test.ts',
        'packages/rondo-ignition-web/src/ignition-bridge.test.tsx',
        'packages/rondo-host/src/ignition-gateway-client.test.ts',
      ],
    },
    'ignition-gateway-tests': {
      id: 'ignition-gateway-tests',
      label: 'Ignition Gateway Java JUnit 5 safety & CAS tests',
      args: [reg, '--step=ignition-gateway-tests'],
    },
    'build-studio': {
      id: 'build-studio',
      label: 'Build',
      args: [reg, '--step=build-studio'],
    },
    'smoke-stacks': {
      id: 'smoke-stacks',
      label: 'Browser smoke and production config',
      args: [join(root, 'scripts', 'smoke-stacks.ts'), '--verify-digest'],
    },
    'package-studio': {
      id: 'package-studio',
      label: 'Package',
      args: [join(root, 'scripts', 'package-classic-page.ts'), 'studio', '--verify-digest'],
    },
    'build-player': {
      id: 'build-player',
      label: 'Build Mode A Player',
      args: [vp, 'build'],
      cwd: join(root, 'apps', 'player'),
    },
    'smoke-player': {
      id: 'smoke-player',
      label: 'Browser smoke for Mode A Player',
      args: [join(root, 'scripts', 'smoke-player.ts')],
    },
    'browser-ltl': {
      id: 'browser-ltl',
      label: 'Deterministic browser qualification scenarios',
      args: [join(root, 'scripts', 'browser-ltl.ts'), '--verify-digest'],
    },
    'browser-ltl-ci': {
      id: 'browser-ltl-ci',
      label: 'Deterministic browser qualification scenarios (CI)',
      args: [join(root, 'scripts', 'browser-ltl.ts'), '--verify-digest'],
    },
    'ecosystem-verify-tarballs': {
      id: 'ecosystem-verify-tarballs',
      label: 'Ecosystem packed tarball smokes',
      args: [join(root, 'scripts', 'verify-tarballs.ts')],
    },
  }
}

export type CheckProfileName = 'verify' | 'package' | 'release-checks' | 'ci-linux' | 'ci-windows'

const PROFILE_STEP_IDS: Readonly<Record<CheckProfileName, readonly string[]>> = {
  verify: [
    'vp-check',
    'theme-check',
    'jde-drift',
    'statecharts',
    'effect-gateway',
    'ecosystem-build',
    'ecosystem-api',
    'unit-tests',
    'contracts-check',
    'e2e',
  ],
  package: [
    'vp-check',
    'theme-check',
    'jde-drift',
    'statecharts',
    'effect-gateway',
    'ecosystem-build',
    'ecosystem-api',
    'unit-tests',
    'build-studio',
    'smoke-stacks',
    'package-studio',
  ],
  'release-checks': [
    'vp-check',
    'theme-check',
    'jde-drift',
    'statecharts',
    'effect-gateway',
    'ecosystem-build',
    'ecosystem-api',
    'unit-tests',
    'contracts-check',
    'e2e',
    'ignition-cas-conformance',
    'mutation-changed',
    'tier0-ast-mutation-changed',
  ],
  'ci-linux': [
    'vp-check',
    'theme-check',
    'jde-drift',
    'statecharts',
    'effect-gateway',
    'ecosystem-build',
    'ecosystem-api',
    'unit-tests',
    'contracts-check',
    'e2e',
    'ignition-cas-conformance',
    'build-studio',
    'smoke-stacks',
    'package-studio',
    'ecosystem-verify-tarballs',
    'mutation-changed',
    'tier0-ast-mutation-changed',
    'sim',
    'build-player',
    'smoke-player',
    'browser-ltl-ci',
  ],
  'ci-windows': [
    'vp-check',
    'theme-check',
    'jde-drift',
    'statecharts',
    'effect-gateway',
    'ecosystem-build',
    'ecosystem-api',
    'unit-tests',
    'contracts-check',
    'e2e',
    'ignition-cas-conformance',
    'build-studio',
    'smoke-stacks',
    'package-studio',
    'sim',
    'build-player',
    'smoke-player',
    'browser-ltl-ci',
  ],
}

function requireCatalogStep(catalog: Readonly<Record<string, CheckStep>>, id: string): CheckStep {
  const step = catalog[id]
  if (step === undefined) {
    throw new Error(`Unknown check registry step "${id}"`)
  }
  return step
}

export function getProfileSteps(
  profile: CheckProfileName,
  root = resolve('.'),
  env: NodeJS.ProcessEnv = process.env,
): readonly CheckStep[] {
  const catalog = buildCheckCatalog(root, env)
  return PROFILE_STEP_IDS[profile].map((id) => requireCatalogStep(catalog, id))
}

export function getReleaseSteps(root = resolve('.')): {
  readonly checks: readonly CheckStep[]
  readonly build: readonly CheckStep[]
} {
  const catalog = buildCheckCatalog(root)
  return {
    checks: getProfileSteps('release-checks', root),
    build: [
      requireCatalogStep(catalog, 'build-studio'),
      requireCatalogStep(catalog, 'smoke-stacks'),
      requireCatalogStep(catalog, 'package-studio'),
    ],
  }
}

function buildNodeEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const nodeOpts = [env.NODE_OPTIONS ?? '', '--no-experimental-webstorage'].join(' ').trim()
  return { ...env, NO_COLOR: '1', NODE_OPTIONS: nodeOpts }
}

function runNodeChild(
  args: readonly string[],
  cwd: string,
  stdio: 'inherit' | 'pipe' = 'inherit',
  extraEnv?: Readonly<Record<string, string | undefined>>,
): void {
  const run = spawnSync(process.execPath, [...args], {
    cwd,
    env: buildNodeEnv({ ...process.env, ...extraEnv }),
    stdio,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (run.error !== undefined) {
    throw run.error
  }
  if (run.status !== 0) {
    const detail = stdio === 'pipe' ? `\n${run.stdout ?? ''}${run.stderr ?? ''}` : ''
    throw new Error(`Command failed (${args.join(' ')}, exit ${run.status})${detail}`)
  }
}

export function runThemeCheck(root = resolve('.')): void {
  const kento = kentoBin(root)
  for (const subArgs of KENTO_THEME_SUBCOMMANDS) {
    runNodeChild([kento, ...subArgs], root)
  }
}

export function runEcosystemBuild(root = resolve('.')): void {
  const vp = vpBin(root)
  for (const pkgRel of ECOSYSTEM_BUILD_PACKAGES) {
    runNodeChild([vp, 'pack'], join(root, pkgRel))
  }
}

export function runIgnitionGatewayTests(root = resolve('.')): void {
  const gradleCmd = process.platform === 'win32' ? 'gradle.bat' : 'gradle'
  const run = spawnSync(
    gradleCmd,
    ['-p', 'packages/rondo-ignition-module', 'test', '--no-daemon'],
    {
      cwd: root,
      env: buildNodeEnv(),
      stdio: 'inherit',
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    },
  )
  if (run.error !== undefined) {
    throw run.error
  }
  if (run.status !== 0) {
    throw new Error(`Ignition Gateway Gradle safety tests failed (exit ${run.status})`)
  }
}

const FORBIDDEN_STUDIO_DIST_TEST_SENTINELS = [
  'e1:operating-context',
  '__RONDO_QUALIFY',
  '__RONDO_INTENT_PROBE',
] as const

/** Rejects shipped builds that contain qualification-only events/globals or intent probes. */
export function assertDistFreeOfTestSentinels(
  distDir: string,
  sentinels: readonly string[] = FORBIDDEN_STUDIO_DIST_TEST_SENTINELS,
): void {
  if (!existsSync(distDir)) {
    return
  }
  for (const relFile of collectDistFiles(distDir)) {
    const text = readFileSync(join(distDir, relFile)).toString('utf8')
    for (const sentinel of sentinels) {
      if (text.includes(sentinel)) {
        throw new Error(
          `Production build "${distDir}" contains forbidden test sentinel "${sentinel}" in ${relFile}.`,
        )
      }
    }
  }
}

/** Builds `apps/studio/dist/` once and writes its immutable SHA-256 build receipt. */
export function buildStudioWithDigest(
  root = resolve('.'),
  receiptPath = resolveBuildReceiptPath(root, 'studio'),
): DistDigestManifest {
  const vp = vpBin(root)
  const studioDir = join(root, 'apps', 'studio')
  runNodeChild([vp, 'build'], studioDir)
  assertDistFreeOfTestSentinels(join(studioDir, 'dist'))
  const manifest = writeDistDigest(root, join(studioDir, 'dist'), 'studio', receiptPath)
  process.stdout.write(
    `ok  built apps/studio/dist (${manifest.fileCount} files, sha256:${manifest.digest.slice(0, 12)}, src:${manifest.sourceFingerprint.slice(0, 12)})\n`,
  )
  return manifest
}

export function executeCheckStep(
  step: CheckStep,
  root = resolve('.'),
  extraEnv?: Readonly<Record<string, string | undefined>>,
): void {
  process.stdout.write(`\n==> [${step.id}] ${step.label}\n`)
  if (step.note !== undefined) {
    process.stdout.write(`${step.note}\n`)
  }
  runNodeChild(step.args, step.cwd ?? root, 'inherit', extraEnv)
}

export function executeProfile(profile: CheckProfileName, root = resolve('.')): void {
  const steps = getProfileSteps(profile, root)
  const usesStudioBuild = steps.some((step) => step.id === 'build-studio')
  const receiptPath = usesStudioBuild ? createInvocationReceiptPath(root, 'studio') : undefined
  const extraEnv = receiptPath !== undefined ? { [BUILD_RECEIPT_ENV_VAR]: receiptPath } : undefined
  try {
    for (const step of steps) {
      executeCheckStep(step, root, extraEnv)
    }
  } finally {
    if (receiptPath !== undefined) {
      rmSync(receiptPath, { force: true })
    }
  }
}

function runCompositeStep(stepName: string, root: string): void {
  switch (stepName) {
    case 'theme-check':
      runThemeCheck(root)
      return
    case 'ecosystem-build':
      runEcosystemBuild(root)
      return
    case 'build-studio':
      buildStudioWithDigest(root)
      return
    case 'ignition-gateway-tests':
      runIgnitionGatewayTests(root)
      return
    default: {
      const step = buildCheckCatalog(root)[stepName]
      if (step === undefined) {
        throw new Error(`Unknown check-registry step "${stepName}"`)
      }
      executeCheckStep(step, root)
    }
  }
}

function main(): void {
  const root = resolve('.')
  const profileFlag = process.argv.find((arg) => arg.startsWith('--profile='))
  const stepFlag = process.argv.find((arg) => arg.startsWith('--step='))
  if (stepFlag !== undefined) {
    runCompositeStep(stepFlag.slice('--step='.length), root)
    return
  }
  if (profileFlag !== undefined) {
    const profile = profileFlag.slice('--profile='.length) as CheckProfileName
    if (!(profile in PROFILE_STEP_IDS)) {
      throw new Error(
        `Unknown check-registry profile "${profile}". Expected one of: ${Object.keys(PROFILE_STEP_IDS).join(', ')}`,
      )
    }
    executeProfile(profile, root)
    return
  }
  if (process.argv.includes('--list')) {
    for (const [profile, ids] of Object.entries(PROFILE_STEP_IDS)) {
      process.stdout.write(`${profile}: ${ids.join(', ')}\n`)
    }
    return
  }
  throw new Error('Usage: node scripts/check-registry.ts --profile=<name> | --step=<name> | --list')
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
