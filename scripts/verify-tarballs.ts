import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'

import {
  discoverTypedExportEntries,
  findEcosystemPackageDirs,
  type EcosystemPackageManifest,
} from './api-report.ts'

// Packed-tarball release gate for `@tamesystems/*` ecosystem packages:
// 1. Packs real `.tgz` artifacts with `pnpm pack` (never workspace links).
// 2. Runs `publint --strict` and `attw --profile esm-only` against each packed tarball.
// 3. Verifies gzipped bundle-size budgets on Layer 0 packages.
// 4. Installs packed tarballs (including transitive workspace ecosystem tarballs) into an
//    isolated temp directory and compiles a TS 7 consumer with `skipLibCheck: false`,
//    `moduleResolution: "NodeNext"`, `lib: ["ES2022"]`, `types: []` + executes Node ESM import.

const GZIP_BUDGET_BYTES: Readonly<Record<string, number>> = {
  '@tamesystems/jde-wire': 20_480,
  '@tamesystems/floor-io': 5_120,
}

const DOM_ALLOWED_PACKAGES: ReadonlySet<string> = new Set(['@tamesystems/jde-jas'])
const OPTIONAL_PEER_SUBPATHS: ReadonlySet<string> = new Set([
  './zod',
  './wire/zod',
  './expo-sqlite',
  './durable/expo-sqlite',
  './msw',
  './testing/msw',
  './analyze',
  './orchestrator/analyze',
])
const DOM_SUBPATHS: ReadonlySet<string> = new Set(['./jas'])
const NODE_ONLY_PACKAGES: ReadonlySet<string> = new Set(['@tamesystems/jde-classic-page'])
const NON_MOBILE_SUBPATHS: ReadonlySet<string> = new Set([
  './node-sqlite',
  './durable/node-sqlite',
  './node',
  './testing/node',
  './msw',
  './testing/msw',
  './jas',
  './classic-page',
  './classic-page/vite',
  './classic-page/testing',
  './ais/dev-proxy',
  './dev-proxy',
  './analyze',
  './orchestrator/analyze',
])
const STATIC_IMPORT_RE =
  /(?:\bimport\s*(?:[^'"`;]*?\s*from\s*)?|\bexport\s*[^'"`;]*?\s*from\s*)['"]([^'"]+)['"]/g
const NODE_BUILTIN_RE = /^node:/

const REPO_ROOT = resolve(import.meta.dirname, '..')
const PNPM_BIN = 'pnpm'

/**
 * Decides whether `execFileSync` needs `cmd.exe` on Windows: `.cmd`/`.bat` shims and bare
 * package-manager names (`pnpm`) need a shell, whereas real executables (`node.exe` / `process.execPath`)
 * must bypass `cmd.exe` so inline JS `-e` arguments with spaces and semicolons are not split.
 */
export function needsWindowsShell(
  cmd: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== 'win32') {
    return false
  }
  return cmd !== process.execPath && !/\.exe$/i.test(cmd)
}

function runTool(cmd: string, args: readonly string[], cwd: string): string {
  return execFileSync(cmd, [...args], {
    cwd,
    encoding: 'utf8',
    shell: needsWindowsShell(cmd),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

interface StaticClosureFile {
  readonly relativePath: string
  readonly gzipBytes: number
}

function collectStaticClosure(
  packageDir: string,
  entryFile: string,
): { readonly files: readonly StaticClosureFile[]; readonly missing: string | undefined } {
  const files: StaticClosureFile[] = []
  const visited = new Set<string>()
  let missing: string | undefined
  const visit = (absolutePath: string, importer: string | undefined): void => {
    const normalized = resolve(absolutePath)
    if (visited.has(normalized) || missing !== undefined) {
      return
    }
    const relativePath = relative(packageDir, normalized).replaceAll('\\', '/')
    if (!existsSync(normalized)) {
      const importedBy =
        importer === undefined
          ? ''
          : ` imported by ${relative(packageDir, importer).replaceAll('\\', '/')}`
      missing = `missing referenced chunk ${relativePath}${importedBy}`
      return
    }
    visited.add(normalized)
    const bytes = readFileSync(normalized)
    files.push({ relativePath, gzipBytes: gzipSync(bytes).byteLength })
    for (const match of bytes.toString('utf8').matchAll(STATIC_IMPORT_RE)) {
      const specifier = match[1]
      if (specifier === undefined || !specifier.startsWith('.')) {
        continue
      }
      visit(resolve(dirname(normalized), specifier), normalized)
      if (missing !== undefined) {
        return
      }
    }
  }
  visit(entryFile, undefined)
  return { files, missing }
}

export function checkGzipBudget(
  packageDir: string,
  manifest: EcosystemPackageManifest,
  budgets: Readonly<Record<string, number>> = GZIP_BUDGET_BYTES,
): string | undefined {
  const budget = budgets[manifest.name]
  if (budget === undefined) {
    return undefined
  }
  const rootExport = manifest.publishConfig?.exports?.['.']
  const defaultPath = typeof rootExport === 'string' ? rootExport : rootExport?.default
  if (defaultPath === undefined) {
    return `${manifest.name}: missing publishConfig.exports['.'].default for size budget check`
  }
  const fullPath = resolve(packageDir, defaultPath)
  if (!existsSync(fullPath)) {
    return `${manifest.name}: built root artifact ${defaultPath} missing`
  }
  const closure = collectStaticClosure(packageDir, fullPath)
  if (closure.missing !== undefined) {
    return `${manifest.name}: ${closure.missing}`
  }
  const totalGzipBytes = closure.files.reduce((sum, file) => sum + file.gzipBytes, 0)
  if (totalGzipBytes > budget) {
    const breakdown = closure.files
      .map((file) => `${file.relativePath} (${file.gzipBytes} B gz)`)
      .join(', ')
    return `${manifest.name}: gzipped static bundle ${totalGzipBytes} B exceeds budget ${budget} B: ${breakdown}`
  }
  process.stdout.write(
    `  size OK: ${manifest.name} static closure = ${totalGzipBytes} B gz across ${closure.files.length} file(s) (budget ${budget} B)\n`,
  )
  return undefined
}

function packTarball(packageDir: string, packDest: string): string {
  const rawOut = runTool(PNPM_BIN, ['pack', '--pack-destination', packDest], packageDir)
  const lines = rawOut
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.endsWith('.tgz'))
  const tgzPath = lines.at(-1)
  if (tgzPath === undefined || !existsSync(tgzPath)) {
    throw new Error(`pnpm pack did not emit a .tgz file for ${packageDir}:\n${rawOut}`)
  }
  return tgzPath
}

function installTarball(consumerDir: string, pkgName: string, tgzPath: string): void {
  const scopedParts = pkgName.split('/')
  const pkgInstallDir = join(consumerDir, 'node_modules', ...scopedParts)
  mkdirSync(pkgInstallDir, { recursive: true })
  runTool('tar', ['-xzf', tgzPath, '--strip-components=1', '-C', pkgInstallDir], consumerDir)
}

function verifyConsumerCompilation(
  consumerDir: string,
  manifest: EcosystemPackageManifest,
  tgzPath: string,
  allPackedTarballs: ReadonlyMap<string, string>,
): void {
  const entries = discoverTypedExportEntries(manifest).filter(
    (entry) => !OPTIONAL_PEER_SUBPATHS.has(entry.subpath) && !DOM_SUBPATHS.has(entry.subpath),
  )
  for (const [depName, depTgz] of allPackedTarballs) {
    installTarball(consumerDir, depName, depTgz)
  }
  if (!allPackedTarballs.has(manifest.name)) {
    installTarball(consumerDir, manifest.name, tgzPath)
  }

  const importLines = entries.map((entry, idx) => {
    const spec =
      entry.subpath === '.' ? manifest.name : `${manifest.name}/${entry.subpath.slice(2)}`
    return `import * as entry_${idx} from '${spec}'\nexport const loaded_${idx}: unknown = entry_${idx}`
  })
  const packageConsumerSource =
    manifest.name === '@tamesystems/jde-orchestrator'
      ? [
          `import { applyWirePatch as applyTransferPatch, type WirePatch as TransferWirePatch } from '${manifest.name}'`,
          "export const transferPatch: TransferWirePatch = { op: 'transfer', fromPath: ['items'], fromIndex: 0, path: ['items'], index: 1 }",
          "export const transferResult = applyTransferPatch({ items: ['A', 'B'] }, transferPatch)",
        ].join('\n')
      : ''
  writeFileSync(
    join(consumerDir, 'package.json'),
    JSON.stringify({ name: 'smoke', type: 'module' }),
  )
  writeFileSync(
    join(consumerDir, 'smoke.ts'),
    `${importLines.join('\n')}\n${packageConsumerSource}\n`,
  )

  const lib = DOM_ALLOWED_PACKAGES.has(manifest.name)
    ? ['ES2022', 'DOM', 'DOM.Iterable']
    : ['ES2022']
  writeFileSync(
    join(consumerDir, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          strict: true,
          skipLibCheck: false,
          noEmit: true,
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          lib,
          types: [],
        },
        include: ['smoke.ts'],
      },
      null,
      2,
    ),
  )

  const tscBin = resolve(
    REPO_ROOT,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'tsc.cmd' : 'tsc',
  )
  runTool(tscBin, ['-p', join(consumerDir, 'tsconfig.json')], consumerDir)

  const runtimeEntry = entries.find((entry) => entry.isRoot) ?? entries[0]
  if (runtimeEntry !== undefined) {
    const spec =
      runtimeEntry.subpath === '.'
        ? manifest.name
        : `${manifest.name}/${runtimeEntry.subpath.slice(2)}`
    const runtimeScript =
      manifest.name === '@tamesystems/jde-orchestrator'
        ? `import * as mod from '${spec}'; if (Object.keys(mod).length === 0) throw new Error('empty exports'); const result = mod.applyWirePatch({ items: ['A', 'B'] }, { op: 'transfer', fromPath: ['items'], fromIndex: 0, path: ['items'], index: 1 }); if (JSON.stringify(result) !== JSON.stringify({ items: ['B', 'A'] })) throw new Error('transfer union member failed');`
        : `import * as mod from '${spec}'; if (Object.keys(mod).length === 0) throw new Error('empty exports');`
    runTool(process.execPath, ['--input-type=module', '-e', runtimeScript], consumerDir)
  }
}

function walkReachableModules(entryFile: string, visited: Set<string>, issues: string[]): void {
  const normalized = resolve(entryFile)
  if (visited.has(normalized) || !existsSync(normalized)) {
    return
  }
  visited.add(normalized)
  const source = readFileSync(normalized, 'utf8')
  for (const match of source.matchAll(STATIC_IMPORT_RE)) {
    const spec = match[1]
    if (spec === undefined) {
      continue
    }
    if (NODE_BUILTIN_RE.test(spec)) {
      issues.push(`${normalized} imports Node built-in "${spec}"`)
      continue
    }
    if (spec.startsWith('.')) {
      walkReachableModules(resolve(dirname(normalized), spec), visited, issues)
    }
  }
}

function collectMobileEntryPaths(manifest: EcosystemPackageManifest): readonly string[] {
  const exportsMap = manifest.publishConfig?.exports ?? manifest.exports ?? {}
  const paths: string[] = []
  for (const [subpath, target] of Object.entries(exportsMap)) {
    if (subpath === './package.json' || NON_MOBILE_SUBPATHS.has(subpath)) {
      continue
    }
    const defaultPath = typeof target === 'string' ? target : target.default
    if (defaultPath !== undefined && defaultPath.endsWith('.mjs')) {
      paths.push(defaultPath)
    }
  }
  return paths
}

function verifyMobileMetroSafety(
  consumerDir: string,
  manifest: EcosystemPackageManifest,
): string | undefined {
  if (NODE_ONLY_PACKAGES.has(manifest.name) || DOM_ALLOWED_PACKAGES.has(manifest.name)) {
    return undefined
  }
  const entryPaths = collectMobileEntryPaths(manifest)
  const pkgRoot = join(consumerDir, 'node_modules', ...manifest.name.split('/'))
  const issues: string[] = []
  for (const defaultPath of entryPaths) {
    walkReachableModules(resolve(pkgRoot, defaultPath), new Set<string>(), issues)
  }
  if (issues.length > 0) {
    return `${manifest.name}: Metro/Hermes mobile-safety violation:\n  ${issues.join('\n  ')}`
  }
  if (entryPaths.length > 0) {
    process.stdout.write(
      `  Metro/Hermes safety OK: ${entryPaths.length} mobile subpath(s) free of node:* imports\n`,
    )
  }
  return undefined
}

function verifyVanillaClassicPageSmoke(
  tempRoot: string,
  allPackedTarballs: ReadonlyMap<string, string>,
): string | undefined {
  const required = [
    '@tamesystems/jde-wire',
    '@tamesystems/jde-ais',
    '@tamesystems/jde-jas',
    '@tamesystems/jde-classic-page',
  ]
  if (!required.every((name) => allPackedTarballs.has(name))) {
    return undefined
  }

  const appDir = join(tempRoot, 'vanilla-classic-page-smoke')
  mkdirSync(join(appDir, 'src'), { recursive: true })
  for (const [depName, depTgz] of allPackedTarballs) {
    installTarball(appDir, depName, depTgz)
  }

  // Link workspace Vite runtime so the vanilla Classic Page builds against packed tarballs only.
  const viteRuntime = resolve(REPO_ROOT, 'node_modules', 'vite')
  const vpCoreRuntime = resolve(REPO_ROOT, 'node_modules', 'vite-plus')
  if (existsSync(viteRuntime)) {
    symlinkSync(viteRuntime, join(appDir, 'node_modules', 'vite'), 'dir')
  } else if (existsSync(vpCoreRuntime)) {
    symlinkSync(vpCoreRuntime, join(appDir, 'node_modules', 'vite-plus'), 'dir')
  }

  writeFileSync(
    join(appDir, 'package.json'),
    JSON.stringify({ name: 'vanilla-classic-page-smoke', type: 'module' }),
  )
  writeFileSync(
    join(appDir, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><title>Vanilla E1</title></head><body><main id="app"></main><script type="module" src="/src/main.ts"></script></body></html>\n',
  )
  writeFileSync(
    join(appDir, 'src', 'main.ts'),
    [
      "import { findHost, connectHost } from '@tamesystems/jde-jas'",
      "import { classifyReply } from '@tamesystems/jde-wire'",
      'export function boot(): string {',
      '  const host = findHost(globalThis.window)',
      '  const e1 = host ? connectHost(host) : undefined',
      "  const outcome = classifyReply({ jde__status: 'SUCCESS' })",
      "  return `${e1?.user.userId ?? 'offline'}:${outcome.kind}`",
      '}',
      "const el = globalThis.document?.getElementById('app')",
      'if (el) { el.textContent = boot() }',
      '',
    ].join('\n'),
  )
  writeFileSync(
    join(appDir, 'vite.config.mjs'),
    [
      "import { classicPageEntry } from '@tamesystems/jde-classic-page/vite'",
      'export default {',
      "  base: './',",
      '  plugins: [classicPageEntry()],',
      '  build: {',
      "    outDir: 'dist',",
      '  },',
      '}',
      '',
    ].join('\n'),
  )

  const vpBin = resolve(
    REPO_ROOT,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'vp.cmd' : 'vp',
  )
  runTool(vpBin, ['build', '--config', join(appDir, 'vite.config.mjs')], appDir)

  const validateScript = [
    "import { packageClassicPage } from '@tamesystems/jde-classic-page';",
    "const result = packageClassicPage({ distDir: './dist', releaseDir: './release', page: 'vanilla-smoke', version: '0.1.0' });",
    "if (!result.zipPath.endsWith('.zip') || result.fileCount === 0) throw new Error('invalid zip');",
    'process.stdout.write(`vanilla Classic Page zip OK: ${result.fileCount} files, ${result.bytes} B\\n`);',
  ].join(' ')
  const out = runTool(process.execPath, ['--input-type=module', '-e', validateScript], appDir)
  process.stdout.write(`  ${out.trim()}\n`)
  return undefined
}

function verifyPackageTarball(
  packageDir: string,
  tempRoot: string,
  tgzPath: string,
  allPackedTarballs: ReadonlyMap<string, string>,
): readonly string[] {
  const manifest = JSON.parse(
    readFileSync(join(packageDir, 'package.json'), 'utf8'),
  ) as EcosystemPackageManifest
  const failures: string[] = []
  process.stdout.write(`Verifying packed tarball: ${manifest.name}\n`)

  const budgetFailure = checkGzipBudget(packageDir, manifest)
  if (budgetFailure !== undefined) {
    failures.push(budgetFailure)
  }

  const publintBin = resolve(
    REPO_ROOT,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'publint.cmd' : 'publint',
  )
  const attwBin = resolve(
    REPO_ROOT,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'attw.cmd' : 'attw',
  )

  try {
    runTool(publintBin, ['--strict', tgzPath], REPO_ROOT)
    process.stdout.write(`  publint OK: ${manifest.name}\n`)
  } catch (error: unknown) {
    failures.push(`${manifest.name}: publint failed: ${String(error)}`)
  }

  try {
    runTool(attwBin, [tgzPath, '--profile', 'esm-only'], REPO_ROOT)
    process.stdout.write(`  attw (esm-only) OK: ${manifest.name}\n`)
  } catch (error: unknown) {
    failures.push(`${manifest.name}: attw failed: ${String(error)}`)
  }

  const consumerDir = join(tempRoot, `consumer-${manifest.name.replaceAll('/', '_')}`)
  mkdirSync(consumerDir, { recursive: true })
  try {
    verifyConsumerCompilation(consumerDir, manifest, tgzPath, allPackedTarballs)
    const libLabel = DOM_ALLOWED_PACKAGES.has(manifest.name) ? 'ES2022+DOM' : 'ES2022'
    process.stdout.write(
      `  TS 7.0.2 consumer (skipLibCheck:false, ${libLabel}, types:[]) + Node ESM OK\n`,
    )
  } catch (error: unknown) {
    failures.push(`${manifest.name}: packed consumer smoke failed: ${String(error)}`)
  }

  const mobileFailure = verifyMobileMetroSafety(consumerDir, manifest)
  if (mobileFailure !== undefined) {
    failures.push(mobileFailure)
  }

  return failures
}

function main(): void {
  const args = process.argv.slice(2)
  const pkgArg = args.find((arg) => arg.startsWith('--package='))
  const filter = pkgArg?.slice('--package='.length)
  const packagesRoot = resolve(REPO_ROOT, 'packages')
  const allDirs = findEcosystemPackageDirs(packagesRoot)
  const targetDirs = findEcosystemPackageDirs(packagesRoot, filter)

  if (targetDirs.length === 0) {
    process.stdout.write('No ecosystem packages found for tarball verification.\n')
    return
  }

  const tempRoot = mkdtempSync(join(tmpdir(), 'rondo-tarball-smoke-'))
  try {
    const packDest = join(tempRoot, 'packs')
    mkdirSync(packDest, { recursive: true })
    const allPackedTarballs = new Map<string, string>()
    for (const dir of allDirs) {
      if (!existsSync(join(dir, 'dist'))) {
        continue
      }
      const manifest = JSON.parse(
        readFileSync(join(dir, 'package.json'), 'utf8'),
      ) as EcosystemPackageManifest
      allPackedTarballs.set(manifest.name, packTarball(dir, packDest))
    }

    const allFailures: string[] = []
    for (const dir of targetDirs) {
      const manifest = JSON.parse(
        readFileSync(join(dir, 'package.json'), 'utf8'),
      ) as EcosystemPackageManifest
      const tgzPath = allPackedTarballs.get(manifest.name) ?? packTarball(dir, packDest)
      allFailures.push(...verifyPackageTarball(dir, tempRoot, tgzPath, allPackedTarballs))
    }
    if (filter === undefined) {
      process.stdout.write(
        'Verifying vanilla HTML/Vite Classic Page build smoke (zero Remix/Rondo)\n',
      )
      try {
        const vanillaFailure = verifyVanillaClassicPageSmoke(tempRoot, allPackedTarballs)
        if (vanillaFailure !== undefined) {
          allFailures.push(vanillaFailure)
        }
      } catch (error: unknown) {
        allFailures.push(`vanilla Classic Page Vite smoke failed: ${String(error)}`)
      }
    }
    if (allFailures.length > 0) {
      for (const failure of allFailures) {
        console.error(`Tarball verify error: ${failure}`)
      }
      process.exitCode = 1
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  main()
}
