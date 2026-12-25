import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  derivePackageApiInventory,
  PackageApiShapeError,
  packageApiSummary,
  parseApiReportSymbols,
  type PackageApiInventory,
} from '../e2e/inventory/derive-package-api.ts'
import { renderPackageApiJson } from './derive-package-api.ts'
import {
  definePackageWitness,
  evaluatePackageApiGate,
  prepareIsolatedConsumerEnv,
  runPackageApiGate,
  runRuntimeExportAudits,
  runTscTypeWitnesses,
  startFakeNetworkServer,
  type PackageApiGateInputs,
  type PackageWitnessExecutionResult,
  type RuntimeExportAudit,
  type TscTypeWitnessResult,
} from './package-api-gate.ts'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const tempDirsToClean: string[] = []

afterEach(() => {
  while (tempDirsToClean.length > 0) {
    const dir = tempDirsToClean.pop()
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirsToClean.push(dir)
  return dir
}

// ---------------------------------------------------------------------------------------------
// Synthetic self-contained fixture builder (NEVER depends on repo packages/*/dist/)

interface SyntheticFixtureOptions {
  readonly extraDistExport?: boolean | undefined
  readonly extraApiReport?: boolean | undefined
  readonly omitExtraApiReport?: boolean | undefined
  readonly omitWitnessSymbol?: string | undefined
  readonly failNegativeControl?: boolean | undefined
  readonly staleManifest?: boolean | undefined
  readonly includeGenericTypes?: boolean | undefined
}

function createSyntheticFixture(options: SyntheticFixtureOptions = {}): string {
  const root = makeTempDir('rondo-pkg-api-fixture-')
  const pkgDir = join(root, 'packages', 'jde-mini')
  mkdirSync(join(pkgDir, 'dist'), { recursive: true })
  mkdirSync(join(pkgDir, 'etc'), { recursive: true })
  mkdirSync(join(root, 'e2e', 'inventory'), { recursive: true })
  mkdirSync(join(root, 'scripts', 'package-witnesses'), { recursive: true })

  writeFileSync(
    join(pkgDir, 'package.json'),
    `${JSON.stringify(
      {
        name: '@tamesystems/jde-mini',
        version: '0.1.0',
        type: 'module',
        sideEffects: false,
        files: ['dist'],
        exports: {
          '.': { types: './dist/index.d.mts', default: './dist/index.mjs' },
          './extra': { types: './dist/extra.d.mts', default: './dist/extra.mjs' },
        },
        publishConfig: {
          exports: {
            '.': { types: './dist/index.d.mts', default: './dist/index.mjs' },
            './extra': { types: './dist/extra.d.mts', default: './dist/extra.mjs' },
          },
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  )

  const extraExportLine =
    options.extraDistExport === true ? '\nexport const sneakyExport = 99\n' : ''
  writeFileSync(
    join(pkgDir, 'dist', 'index.mjs'),
    [
      'export const MINI_VERSION = "1.0.0"',
      'export function greet(name) {',
      '  if (typeof name !== "string" || name.trim() === "") {',
      '    throw new Error("name is required")',
      '  }',
      '  return `hello:${name}`',
      '}',
      extraExportLine,
    ].join('\n'),
    'utf8',
  )
  const genericDtsLines =
    options.includeGenericTypes === true
      ? [
          'export interface MiniBox<T> {',
          '  readonly value: T;',
          '}',
          'export type MiniPair<A, B> = readonly [A, B];',
        ]
      : []
  writeFileSync(
    join(pkgDir, 'dist', 'index.d.mts'),
    [
      'export interface MiniOptions {',
      '  readonly prefix: string;',
      '}',
      'export type MiniGreeting = `hello:${string}`;',
      ...genericDtsLines,
      'export declare const MINI_VERSION: string;',
      'export declare function greet(name: string): MiniGreeting;',
      '',
    ].join('\n'),
    'utf8',
  )
  writeFileSync(
    join(pkgDir, 'dist', 'extra.mjs'),
    [
      'export async function fetchHealth(baseUrl) {',
      '  const res = await fetch(`${baseUrl}/health`)',
      '  if (!res.ok) throw new Error(`HTTP ${res.status}`)',
      '  return res.json()',
      '}',
      '',
    ].join('\n'),
    'utf8',
  )
  writeFileSync(
    join(pkgDir, 'dist', 'extra.d.mts'),
    [
      'export interface HealthReply {',
      '  readonly ok: boolean;',
      '}',
      'export declare function fetchHealth(baseUrl: string): Promise<HealthReply>;',
      '',
    ].join('\n'),
    'utf8',
  )

  const genericApiLines =
    options.includeGenericTypes === true
      ? [
          '// @public',
          'export interface MiniBox<T> {',
          '    readonly value: T;',
          '}',
          '',
          '// @public',
          'export type MiniPair<A, B> = readonly [A, B];',
          '',
        ]
      : []
  writeFileSync(
    join(pkgDir, 'etc', 'jde-mini.api.md'),
    [
      '## API Report File for "@tamesystems/jde-mini"',
      '',
      '```ts',
      '',
      '// @public',
      'export function greet(name: string): MiniGreeting;',
      '',
      '// @public',
      'export const MINI_VERSION: string;',
      '',
      ...genericApiLines,
      '// @public',
      'export type MiniGreeting = `hello:${string}`;',
      '',
      '// @public',
      'export interface MiniOptions {',
      '    readonly prefix: string;',
      '}',
      '',
      '```',
      '',
    ].join('\n'),
    'utf8',
  )

  if (options.omitExtraApiReport !== true) {
    writeFileSync(
      join(pkgDir, 'etc', 'jde-mini.extra.api.md'),
      [
        '## API Report File for "@tamesystems/jde-mini"',
        '',
        '```ts',
        '',
        '// @public',
        'export function fetchHealth(baseUrl: string): Promise<HealthReply>;',
        '',
        '// @public',
        'export interface HealthReply {',
        '    readonly ok: boolean;',
        '}',
        '',
        '```',
        '',
      ].join('\n'),
      'utf8',
    )
  }

  if (options.extraApiReport === true) {
    writeFileSync(
      join(pkgDir, 'etc', 'jde-mini.orphan.api.md'),
      '```ts\nexport const orphan: number;\n```\n',
      'utf8',
    )
  }

  // Suite 1 uses `export default ({ definePackageWitness }) => [...]`
  const rootSymbols = ['@tamesystems/jde-mini#MINI_VERSION', '@tamesystems/jde-mini#greet'].filter(
    (sym) => sym !== options.omitWitnessSymbol,
  )
  const negControlBody =
    options.failNegativeControl === true
      ? 'throw new Error("negative control failed deliberately")'
      : 'ctx.assert.throws(() => mod.greet(""), /name is required/)'

  writeFileSync(
    join(root, 'scripts', 'package-witnesses', 'mini-root.mjs'),
    [
      'export default ({ definePackageWitness }) => [',
      '  definePackageWitness({',
      '    id: "jde-mini-root",',
      `    symbols: ${JSON.stringify(rootSymbols)},`,
      '    async positive(ctx) {',
      '      const mod = await ctx.importPackage("@tamesystems/jde-mini")',
      '      ctx.assert.equal(mod.MINI_VERSION, "1.0.0")',
      '      ctx.assert.equal(mod.greet("world"), "hello:world")',
      '    },',
      '    async negativeControl(ctx) {',
      '      const mod = await ctx.importPackage("@tamesystems/jde-mini")',
      `      ${negControlBody}`,
      '    },',
      '  }),',
      ']',
      '',
    ].join('\n'),
    'utf8',
  )

  // Suite 2 uses `export const witnesses = [...]` and exercises the strict fake HTTP server
  writeFileSync(
    join(root, 'scripts', 'package-witnesses', 'mini-extra.mjs'),
    [
      'export const witnesses = [',
      '  {',
      '    id: "jde-mini-extra-http",',
      '    symbols: ["@tamesystems/jde-mini/extra#fetchHealth"],',
      '    async positive(ctx) {',
      '      const { fetchHealth } = await ctx.importPackage("@tamesystems/jde-mini/extra")',
      '      const reply = await fetchHealth(ctx.server.baseUrl)',
      '      ctx.assert.equal(reply.ok, true)',
      '      ctx.assert.equal(ctx.server.unexpectedRequests().length, 0)',
      '    },',
      '    async negativeControl(ctx) {',
      '      const { fetchHealth } = await ctx.importPackage("@tamesystems/jde-mini/extra")',
      '      ctx.server.route("GET", "/health", () => ({ status: 503, body: { ok: false } }))',
      '      await ctx.assert.rejects(() => fetchHealth(ctx.server.baseUrl), /HTTP 503/)',
      '    },',
      '  },',
      ']',
      '',
    ].join('\n'),
    'utf8',
  )

  writeFileSync(
    join(root, 'e2e', 'inventory', 'package-api-witnesses.json'),
    `${JSON.stringify(
      {
        suites: [
          'scripts/package-witnesses/mini-root.mjs',
          'scripts/package-witnesses/mini-extra.mjs',
        ],
      },
      null,
      2,
    )}\n`,
    'utf8',
  )

  if (options.omitExtraApiReport !== true && options.extraApiReport !== true) {
    const manifestJson =
      options.staleManifest === true ? '{"stale":true}\n' : renderPackageApiJson(root)
    writeFileSync(join(root, 'e2e', 'inventory', 'package-api.json'), manifestJson, 'utf8')
  }

  return root
}

// ---------------------------------------------------------------------------------------------
// Unit test helpers for evaluatePackageApiGate

function makeSyntheticInventory(): PackageApiInventory {
  return {
    packages: ['@tamesystems/jde-mini'],
    entryPoints: [
      {
        packageName: '@tamesystems/jde-mini',
        packageDir: 'packages/jde-mini',
        subpath: '.',
        specifier: '@tamesystems/jde-mini',
        typesPath: './dist/index.d.mts',
        defaultPath: './dist/index.mjs',
        report: 'packages/jde-mini/etc/jde-mini.api.md',
        runtimeCount: 2,
        typeCount: 1,
      },
    ],
    symbols: [
      {
        id: '@tamesystems/jde-mini#MINI_VERSION',
        packageName: '@tamesystems/jde-mini',
        packageDir: 'packages/jde-mini',
        subpath: '.',
        specifier: '@tamesystems/jde-mini',
        name: 'MINI_VERSION',
        kind: 'const',
        surface: 'runtime',
        report: 'packages/jde-mini/etc/jde-mini.api.md',
      },
      {
        id: '@tamesystems/jde-mini#MiniOptions',
        packageName: '@tamesystems/jde-mini',
        packageDir: 'packages/jde-mini',
        subpath: '.',
        specifier: '@tamesystems/jde-mini',
        name: 'MiniOptions',
        kind: 'interface',
        surface: 'type',
        report: 'packages/jde-mini/etc/jde-mini.api.md',
      },
      {
        id: '@tamesystems/jde-mini#greet',
        packageName: '@tamesystems/jde-mini',
        packageDir: 'packages/jde-mini',
        subpath: '.',
        specifier: '@tamesystems/jde-mini',
        name: 'greet',
        kind: 'function',
        surface: 'runtime',
        report: 'packages/jde-mini/etc/jde-mini.api.md',
      },
    ],
  }
}

function makePassingGateInputs(
  overrides: Partial<PackageApiGateInputs> = {},
): PackageApiGateInputs {
  const witnessResults: readonly PackageWitnessExecutionResult[] = [
    {
      id: 'mini-witness',
      suite: 'scripts/package-witnesses/mini.mjs',
      symbols: ['@tamesystems/jde-mini#MINI_VERSION', '@tamesystems/jde-mini#greet'],
      positive: { status: 'passed' },
      negativeControl: { status: 'passed' },
    },
  ]
  const tscResult: TscTypeWitnessResult = {
    passed: true,
    checkedSymbols: ['@tamesystems/jde-mini#MiniOptions'],
    negativeControlPassed: true,
  }
  const runtimeAudits: readonly RuntimeExportAudit[] = [
    {
      specifier: '@tamesystems/jde-mini',
      exportedKeys: ['MINI_VERSION', 'greet'],
    },
  ]
  return {
    inventory: makeSyntheticInventory(),
    witnessResults,
    tscResult,
    runtimeAudits,
    ...overrides,
  }
}

// ---------------------------------------------------------------------------------------------
// 1. Committed repo inventory derivation and snapshot verification

describe('derivePackageApiInventory (committed ecosystem reports)', () => {
  it('derives all 10 ecosystem packages and 40 .api.md reports and matches e2e/inventory/package-api.json byte-for-byte', () => {
    const inventory = derivePackageApiInventory(REPO_ROOT)
    const summary = packageApiSummary(inventory)

    expect(summary.packages).toBe(10)
    expect(summary.entryPoints).toBe(40)
    expect(summary.total).toBe(summary.runtime + summary.type)
    expect(summary.runtime).toBeGreaterThan(400)
    expect(summary.type).toBeGreaterThan(900)

    expect(inventory.packages).toEqual([
      '@tamesystems/durable-effects',
      '@tamesystems/floor-io',
      '@tamesystems/floor-native',
      '@tamesystems/jde',
      '@tamesystems/jde-ais',
      '@tamesystems/jde-classic-page',
      '@tamesystems/jde-jas',
      '@tamesystems/jde-orchestrator',
      '@tamesystems/jde-testing',
      '@tamesystems/jde-wire',
    ])

    // Every ID is unique and follows "<specifier>#<name>"
    const ids = new Set(inventory.symbols.map((sym) => sym.id))
    expect(ids.size).toBe(inventory.symbols.length)
    for (const sym of inventory.symbols) {
      expect(sym.id).toBe(`${sym.specifier}#${sym.name}`)
    }

    // Re-exports in jde-orchestrator/analyze are captured and classified as type
    const anyMachine = inventory.symbols.find(
      (sym) => sym.id === '@tamesystems/jde-orchestrator/analyze#AnyStateMachine',
    )
    const graph = inventory.symbols.find(
      (sym) => sym.id === '@tamesystems/jde-orchestrator/analyze#Graph',
    )
    expect(anyMachine).toMatchObject({ kind: 're-export', surface: 'type' })
    expect(graph).toMatchObject({ kind: 're-export', surface: 'type' })

    // Checked-in manifest matches renderPackageApiJson byte-for-byte
    const committedJson = readFileSync(
      resolve(REPO_ROOT, 'e2e', 'inventory', 'package-api.json'),
      'utf8',
    )
    expect(committedJson).toBe(renderPackageApiJson(REPO_ROOT))
  })

  it('parses all standard declaration kinds and re-exports and rejects unsupported export syntax', () => {
    const markdown = [
      '```ts',
      'export class Alpha {}',
      'export const BETA: number;',
      'export enum Gamma { A = 1 }',
      'export function delta(): void;',
      'export interface Epsilon { readonly a: string }',
      'export let zeta: string;',
      'export type Eta = string;',
      'export var theta: number;',
      'export { AnyStateMachine }',
      'export type { Foo as Bar }',
      '```',
    ].join('\n')
    const parsed = parseApiReportSymbols(markdown, 'fixture.api.md')
    expect(parsed.map((s) => `${s.name}:${s.kind}:${s.surface}`)).toEqual([
      'Alpha:class:runtime',
      'AnyStateMachine:re-export:type',
      'BETA:const:runtime',
      'Bar:re-export:type',
      'Epsilon:interface:type',
      'Eta:type:type',
      'Gamma:enum:runtime',
      'delta:function:runtime',
      'theta:var:runtime',
      'zeta:let:runtime',
    ])

    expect(() =>
      parseApiReportSymbols('```ts\nexport default function nope(): void;\n```', 'bad.api.md'),
    ).toThrow(PackageApiShapeError)
  })

  it('rejects missing or orphan .api.md reports relative to publishConfig.exports', () => {
    const missingRoot = createSyntheticFixture({ omitExtraApiReport: true })
    expect(() => derivePackageApiInventory(missingRoot)).toThrow(
      /missing API report.*extra\.api\.md/,
    )

    const orphanRoot = createSyntheticFixture({ extraApiReport: true })
    expect(() => derivePackageApiInventory(orphanRoot)).toThrow(
      /orphan API report.*orphan\.api\.md/,
    )
  })
})

// ---------------------------------------------------------------------------------------------
// 2. Pure gate evaluator unit + negative-control tests

describe('evaluatePackageApiGate', () => {
  it('returns zero failures when all runtime and type symbols pass with negative controls and clean runtime audits', () => {
    expect(evaluatePackageApiGate(makePassingGateInputs())).toEqual([])
  })

  it('fails naming the exact symbol when a runtime or type export is unwitnessed', () => {
    const missingRuntime = evaluatePackageApiGate(
      makePassingGateInputs({
        witnessResults: [
          {
            id: 'mini-witness',
            suite: 'mini.mjs',
            symbols: ['@tamesystems/jde-mini#MINI_VERSION'],
            positive: { status: 'passed' },
            negativeControl: { status: 'passed' },
          },
        ],
      }),
    )
    expect(missingRuntime.join('\n')).toContain(
      'Runtime export "@tamesystems/jde-mini#greet" has no passing packed-tarball witness.',
    )

    const missingType = evaluatePackageApiGate(
      makePassingGateInputs({
        tscResult: {
          passed: true,
          checkedSymbols: [],
          negativeControlPassed: true,
        },
      }),
    )
    expect(missingType).toContain(
      'Type export "@tamesystems/jde-mini#MiniOptions" has no passing type witness.',
    )
  })

  it('fails naming the exact witness and export when a witness or tsc check references a removed export (orphan)', () => {
    const orphanWitness = evaluatePackageApiGate(
      makePassingGateInputs({
        witnessResults: [
          {
            id: 'mini-witness',
            suite: 'mini.mjs',
            symbols: [
              '@tamesystems/jde-mini#MINI_VERSION',
              '@tamesystems/jde-mini#greet',
              '@tamesystems/jde-mini#deletedFn',
            ],
            positive: { status: 'passed' },
            negativeControl: { status: 'passed' },
          },
        ],
      }),
    )
    expect(orphanWitness).toContain(
      'Package witness "mini-witness" references removed export "@tamesystems/jde-mini#deletedFn".',
    )

    const orphanTsc = evaluatePackageApiGate(
      makePassingGateInputs({
        tscResult: {
          passed: true,
          checkedSymbols: ['@tamesystems/jde-mini#MiniOptions', '@tamesystems/jde-mini#GoneType'],
          negativeControlPassed: true,
        },
      }),
    )
    expect(orphanTsc).toContain(
      'TypeScript type witness references removed export "@tamesystems/jde-mini#GoneType".',
    )
  })

  it('fails when any witness or negative control fails or is skipped, or when tsc negative control fails', () => {
    const failedPositive = evaluatePackageApiGate(
      makePassingGateInputs({
        witnessResults: [
          {
            id: 'mini-witness',
            suite: 'mini.mjs',
            symbols: ['@tamesystems/jde-mini#MINI_VERSION', '@tamesystems/jde-mini#greet'],
            positive: { status: 'failed', error: 'assertion failed' },
            negativeControl: { status: 'passed' },
          },
        ],
      }),
    )
    expect(failedPositive.join('\n')).toContain(
      'Package witness "mini-witness" positive check failed: assertion failed.',
    )

    const skippedNegative = evaluatePackageApiGate(
      makePassingGateInputs({
        witnessResults: [
          {
            id: 'mini-witness',
            suite: 'mini.mjs',
            symbols: ['@tamesystems/jde-mini#MINI_VERSION', '@tamesystems/jde-mini#greet'],
            positive: { status: 'passed' },
            negativeControl: { status: 'skipped' },
          },
        ],
      }),
    )
    expect(skippedNegative.join('\n')).toContain(
      'Package witness "mini-witness" negative control skipped.',
    )

    const failedTscNeg = evaluatePackageApiGate(
      makePassingGateInputs({
        tscResult: {
          passed: true,
          checkedSymbols: ['@tamesystems/jde-mini#MiniOptions'],
          negativeControlPassed: false,
          negativeControlError: 'tsc accepted invalid export',
        },
      }),
    )
    expect(failedTscNeg.join('\n')).toContain(
      'TypeScript consumer negative control failed: tsc accepted invalid export.',
    )
    expect(failedTscNeg.join('\n')).toContain(
      'Type export "@tamesystems/jde-mini#MiniOptions" has no passing type witness.',
    )
  })

  it('fails naming the exact export when runtime Object.keys(mod) contains an unexercised or unlisted export or misses a declared export', () => {
    const extraRuntime = evaluatePackageApiGate(
      makePassingGateInputs({
        runtimeAudits: [
          {
            specifier: '@tamesystems/jde-mini',
            exportedKeys: ['MINI_VERSION', 'greet', 'unlistedSecret'],
          },
        ],
      }),
    )
    expect(extraRuntime).toContain(
      'Runtime export "@tamesystems/jde-mini#unlistedSecret" exists in Object.keys(mod) but is missing from the package API inventory.',
    )

    const missingFromRuntime = evaluatePackageApiGate(
      makePassingGateInputs({
        runtimeAudits: [
          {
            specifier: '@tamesystems/jde-mini',
            exportedKeys: ['MINI_VERSION'],
          },
        ],
      }),
    )
    expect(missingFromRuntime).toContain(
      'Inventory runtime export "@tamesystems/jde-mini#greet" is missing from packed runtime Object.keys(mod).',
    )
  })

  it('validates witness definitions via definePackageWitness', () => {
    const w = definePackageWitness({
      id: 'valid-witness',
      symbols: ['@tamesystems/jde-mini#greet'],
      positive: () => undefined,
      negativeControl: () => undefined,
    })
    expect(w.id).toBe('valid-witness')
    expect(() =>
      definePackageWitness({
        id: 'bad-symbol',
        symbols: ['missing-hash'],
        positive: () => undefined,
        negativeControl: () => undefined,
      }),
    ).toThrow(/<specifier>#<name>/)
  })
})

// ---------------------------------------------------------------------------------------------
// 3. Strict local HTTP fake AIS/Studio/World server tests

describe('startFakeNetworkServer', () => {
  it('serves built-in AIS/Studio/World endpoints, supports custom routes, and strictly rejects unexpected or malformed requests', async () => {
    const server = await startFakeNetworkServer()
    try {
      const healthRes = await fetch(server.url('/health'))
      expect(healthRes.status).toBe(200)
      expect(await healthRes.json()).toMatchObject({ ok: true })

      const tokenRes = await fetch(server.url('/jderest/v2/tokenrequest'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'JDE', password: 'secret' }),
      })
      expect(tokenRes.status).toBe(200)
      expect(await tokenRes.json()).toMatchObject({ environment: 'JDV920' })

      const studioRes = await fetch(server.url('/jderest/studio/getStudioVersion'))
      expect(studioRes.status).toBe(200)

      // Strict rejection on invalid JSON
      const badJsonRes = await fetch(server.url('/jderest/v2/dataservice'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{not-json',
      })
      expect(badJsonRes.status).toBe(400)

      // Strict 404 on unregistered route
      const missRes = await fetch(server.url('/jderest/unknown/route'))
      expect(missRes.status).toBe(404)
      expect(server.unexpectedRequests()).toHaveLength(2)

      // Custom route override + reset
      server.route('GET', '/custom/ping', () => ({ status: 201, body: { pong: true } }))
      const customRes = await fetch(server.url('/custom/ping'))
      expect(customRes.status).toBe(201)
      expect(await customRes.json()).toEqual({ pong: true })

      server.reset()
      expect(server.requests()).toHaveLength(0)
      expect(server.unexpectedRequests()).toHaveLength(0)
      const afterReset = await fetch(server.url('/custom/ping'))
      expect(afterReset.status).toBe(404)
    } finally {
      await server.close()
    }
  })
})

// ---------------------------------------------------------------------------------------------
// 4. Self-contained synthetic packed-tarball integration tests (zero reliance on repo packages/*/dist/)

describe('packed-tarball isolated consumer & end-to-end gate (synthetic fixture)', () => {
  it('prepareIsolatedConsumerEnv packs real .tgz tarballs, symlinks only external peers, and refuses @tamesystems/* symlinks', () => {
    const fixtureRoot = createSyntheticFixture()
    const env = prepareIsolatedConsumerEnv({
      root: fixtureRoot,
      hostNodeModulesRoot: REPO_ROOT,
      externalPeers: ['zod'],
    })
    try {
      expect(env.packedPackages.has('@tamesystems/jde-mini')).toBe(true)
      const tgzPath = env.packedPackages.get('@tamesystems/jde-mini') ?? ''
      expect(tgzPath.endsWith('.tgz')).toBe(true)
      expect(existsSync(tgzPath)).toBe(true)

      // Installed package in consumerDir is an unpacked directory, NOT a symlink to workspace source
      const installedPkgDir = join(env.consumerDir, 'node_modules', '@tamesystems', 'jde-mini')
      expect(lstatSync(installedPkgDir).isSymbolicLink()).toBe(false)
      expect(existsSync(join(installedPkgDir, 'dist', 'index.mjs'))).toBe(true)

      // External optional peer is symlinked
      expect(env.linkedPeers).toContain('zod')
      expect(lstatSync(join(env.consumerDir, 'node_modules', 'zod')).isSymbolicLink()).toBe(true)
    } finally {
      env.cleanup()
    }

    expect(() =>
      prepareIsolatedConsumerEnv({
        root: fixtureRoot,
        hostNodeModulesRoot: REPO_ROOT,
        externalPeers: ['@tamesystems/jde-wire'],
      }),
    ).toThrow(/Refusing to symlink workspace package/)
  })

  it('runTscTypeWitnesses passes valid packed types + negative control and fails on a missing exported type', () => {
    const fixtureRoot = createSyntheticFixture()
    const inventory = derivePackageApiInventory(fixtureRoot)
    const env = prepareIsolatedConsumerEnv({
      root: fixtureRoot,
      hostNodeModulesRoot: REPO_ROOT,
      externalPeers: [],
    })
    try {
      const ok = runTscTypeWitnesses({
        consumerDir: env.consumerDir,
        inventory,
        hostNodeModulesRoot: REPO_ROOT,
      })
      expect(ok.passed).toBe(true)
      expect(ok.negativeControlPassed).toBe(true)
      expect(ok.checkedSymbols).toEqual([
        '@tamesystems/jde-mini#MiniGreeting',
        '@tamesystems/jde-mini#MiniOptions',
        '@tamesystems/jde-mini/extra#HealthReply',
      ])

      // Negative control: inject a type into inventory that does not exist in dist/index.d.mts
      const brokenInventory: PackageApiInventory = {
        ...inventory,
        symbols: [
          ...inventory.symbols,
          {
            id: '@tamesystems/jde-mini#NonExistentType',
            packageName: '@tamesystems/jde-mini',
            packageDir: 'packages/jde-mini',
            subpath: '.',
            specifier: '@tamesystems/jde-mini',
            name: 'NonExistentType',
            kind: 'interface',
            surface: 'type',
            report: 'packages/jde-mini/etc/jde-mini.api.md',
          },
        ],
      }
      const broken = runTscTypeWitnesses({
        consumerDir: env.consumerDir,
        inventory: brokenInventory,
        hostNodeModulesRoot: REPO_ROOT,
      })
      expect(broken.passed).toBe(false)
      expect(broken.checkedSymbols).toEqual([])
      expect(broken.positiveError ?? '').toContain('NonExistentType')
    } finally {
      env.cleanup()
    }
  })

  it('runTscTypeWitnesses witnesses generic interfaces and type aliases with required type arguments', () => {
    const fixtureRoot = createSyntheticFixture({ includeGenericTypes: true })
    const inventory = derivePackageApiInventory(fixtureRoot)
    const env = prepareIsolatedConsumerEnv({
      root: fixtureRoot,
      hostNodeModulesRoot: REPO_ROOT,
      externalPeers: [],
    })
    try {
      const ok = runTscTypeWitnesses({
        consumerDir: env.consumerDir,
        inventory,
        hostNodeModulesRoot: REPO_ROOT,
      })
      expect(ok.passed).toBe(true)
      expect(ok.negativeControlPassed).toBe(true)
      expect(ok.checkedSymbols).toContain('@tamesystems/jde-mini#MiniBox')
      expect(ok.checkedSymbols).toContain('@tamesystems/jde-mini#MiniPair')
    } finally {
      env.cleanup()
    }
  })

  it('runRuntimeExportAudits resolves strictly inside consumerDir and reports exact Object.keys(mod)', () => {
    const fixtureRoot = createSyntheticFixture()
    const env = prepareIsolatedConsumerEnv({
      root: fixtureRoot,
      hostNodeModulesRoot: REPO_ROOT,
      externalPeers: [],
    })
    try {
      const audits = runRuntimeExportAudits({
        consumerDir: env.consumerDir,
        specifiers: ['@tamesystems/jde-mini', '@tamesystems/jde-mini/extra'],
      })
      const consumerUrlPrefix = pathToFileURL(env.consumerDir).href.toLowerCase()
      expect(audits).toHaveLength(2)
      expect(audits[0]?.specifier).toBe('@tamesystems/jde-mini')
      expect(audits[0]?.exportedKeys).toEqual(['MINI_VERSION', 'greet'])
      expect(audits[0]?.resolvedUrl?.toLowerCase().startsWith(consumerUrlPrefix)).toBe(true)
      expect(audits[1]?.specifier).toBe('@tamesystems/jde-mini/extra')
      expect(audits[1]?.exportedKeys).toEqual(['fetchHealth'])
    } finally {
      env.cleanup()
    }
  })

  it('runPackageApiGate passes end-to-end on a fully witnessed synthetic fixture and writes .verifiability-cache/package-api-gate.json', () => {
    const fixtureRoot = createSyntheticFixture()
    const report = runPackageApiGate({
      root: fixtureRoot,
      hostNodeModulesRoot: REPO_ROOT,
      externalPeers: [],
    })
    expect(report.failures).toEqual([])
    expect(report.packages).toBe(1)
    expect(report.entryPoints).toBe(2)
    expect(report.runtimeSymbols).toBe(3)
    expect(report.typeSymbols).toBe(3)
    expect(report.witnessedRuntimeSymbols).toBe(3)
    expect(report.witnessedTypeSymbols).toBe(3)
    expect(report.tsc.passed).toBe(true)
    expect(report.tsc.negativeControlPassed).toBe(true)

    const cacheFile = join(fixtureRoot, '.verifiability-cache', 'package-api-gate.json')
    expect(existsSync(cacheFile)).toBe(true)
    const persisted = JSON.parse(readFileSync(cacheFile, 'utf8')) as {
      readonly failures: unknown[]
    }
    expect(persisted.failures).toEqual([])
  })

  it('runPackageApiGate fails end-to-end on unwitnessed exports, failing negative controls, extra Object.keys(mod) exports, and stale manifests', () => {
    const unwitnessedRoot = createSyntheticFixture({
      omitWitnessSymbol: '@tamesystems/jde-mini#greet',
    })
    const unwitnessedReport = runPackageApiGate({
      root: unwitnessedRoot,
      hostNodeModulesRoot: REPO_ROOT,
      externalPeers: [],
    })
    expect(unwitnessedReport.failures.join('\n')).toContain('@tamesystems/jde-mini#greet')

    const failedNegRoot = createSyntheticFixture({ failNegativeControl: true })
    const failedNegReport = runPackageApiGate({
      root: failedNegRoot,
      hostNodeModulesRoot: REPO_ROOT,
      externalPeers: [],
    })
    expect(failedNegReport.failures.join('\n')).toContain(
      'Package witness "jde-mini-root" negative control failed',
    )

    const sneakyExportRoot = createSyntheticFixture({ extraDistExport: true })
    const sneakyReport = runPackageApiGate({
      root: sneakyExportRoot,
      hostNodeModulesRoot: REPO_ROOT,
      externalPeers: [],
    })
    expect(sneakyReport.failures.join('\n')).toContain('@tamesystems/jde-mini#sneakyExport')

    const staleManifestRoot = createSyntheticFixture({ staleManifest: true })
    const staleReport = runPackageApiGate({
      root: staleManifestRoot,
      hostNodeModulesRoot: REPO_ROOT,
      externalPeers: [],
    })
    expect(staleReport.failures.join('\n')).toContain('e2e/inventory/package-api.json is stale')
  })
})
