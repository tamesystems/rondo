import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import type { ExtractorLogLevel, IConfigFile } from '@microsoft/api-extractor'

const require = createRequire(import.meta.url)

// `@microsoft/api-extractor` is heavy CJS; load it lazily only when invoking extraction so pure
// helper imports in tests and tooling stay fast.
const LOG_ERROR = 'error' as ExtractorLogLevel
const LOG_WARNING = 'warning' as ExtractorLogLevel
const LOG_NONE = 'none' as ExtractorLogLevel

function loadApiExtractor(): typeof import('@microsoft/api-extractor') {
  return require('@microsoft/api-extractor') as typeof import('@microsoft/api-extractor')
}

// Runs pinned `@microsoft/api-extractor` strictly in `.api.md` report-only mode against built
// `dist/*.d.mts` outputs for every typed subpath in `publishConfig.exports`.
// Never emits `.d.ts` rollups, `.api.json` doc models, or `tsdoc-metadata.json`.

const ECOSYSTEM_PREFIXES = ['jde-', 'floor-'] as const
const ECOSYSTEM_EXACT = new Set(['durable-effects', 'jde'])
const FORGOTTEN_EXPORT_RE = /\/\/\s*Warning:\s*\(ae-forgotten-export\)\s*The symbol "([^"]+)"/g
const EXPORTED_SYMBOL_RE =
  /^export\s+(?:declare\s+)?(?:abstract\s+)?(?:class|const|enum|function|interface|let|type|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/gm

export interface ExportSubpathEntry {
  readonly subpath: string
  readonly isRoot: boolean
  readonly typesPath: string
  readonly reportFileName: string
}

export interface EcosystemPackageManifest {
  readonly name: string
  readonly bin?: string | Record<string, string>
  readonly exports?: Record<string, string | { readonly types?: string; readonly default?: string }>
  readonly publishConfig?: {
    readonly exports?: Record<
      string,
      string | { readonly types?: string; readonly default?: string }
    >
  }
}

export function isEcosystemPackageDir(dirName: string): boolean {
  return (
    ECOSYSTEM_EXACT.has(dirName) || ECOSYSTEM_PREFIXES.some((prefix) => dirName.startsWith(prefix))
  )
}

export function slugifyPackageName(pkgName: string): string {
  const unscoped = pkgName.includes('/') ? (pkgName.split('/')[1] ?? pkgName) : pkgName
  return unscoped.replaceAll(/[^A-Za-z0-9_-]/g, '-')
}

export function reportFileNameForSubpath(pkgName: string, subpath: string): string {
  const base = slugifyPackageName(pkgName)
  if (subpath === '.') {
    return `${base}.api.md`
  }
  const clean = subpath
    .replace(/^\.\//, '')
    .replaceAll('/', '.')
    .replaceAll(/[^A-Za-z0-9._-]/g, '-')
  return `${base}.${clean}.api.md`
}

function collectBinTargets(manifest: EcosystemPackageManifest): ReadonlySet<string> {
  const targets = new Set<string>()
  if (typeof manifest.bin === 'string') {
    targets.add(manifest.bin.replace(/^\.\//, ''))
  } else if (manifest.bin !== undefined) {
    for (const value of Object.values(manifest.bin)) {
      targets.add(value.replace(/^\.\//, ''))
    }
  }
  return targets
}

export function discoverTypedExportEntries(
  manifest: EcosystemPackageManifest,
): readonly ExportSubpathEntry[] {
  const rawExports = manifest.publishConfig?.exports ?? manifest.exports ?? {}
  const binTargets = collectBinTargets(manifest)
  const entries: ExportSubpathEntry[] = []

  for (const [subpath, target] of Object.entries(rawExports)) {
    if (subpath === './package.json') {
      continue
    }
    const typesPath = typeof target === 'string' ? undefined : target.types
    const defaultPath = typeof target === 'string' ? target : target.default
    if (typesPath === undefined || typesPath.trim() === '') {
      continue
    }
    if (defaultPath !== undefined && binTargets.has(defaultPath.replace(/^\.\//, ''))) {
      continue
    }
    entries.push({
      subpath,
      isRoot: subpath === '.',
      typesPath,
      reportFileName: reportFileNameForSubpath(manifest.name, subpath),
    })
  }
  return entries.toSorted((a, b) => {
    if (a.isRoot !== b.isRoot) {
      return a.isRoot ? -1 : 1
    }
    return a.subpath.localeCompare(b.subpath)
  })
}

export function collectWorkspaceDtsPaths(
  packagesRoot: string,
): Readonly<Record<string, readonly string[]>> {
  const paths: Record<string, readonly string[]> = {}
  for (const dir of findEcosystemPackageDirs(packagesRoot)) {
    const manifestPath = join(dir, 'package.json')
    if (!existsSync(manifestPath)) {
      continue
    }
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as EcosystemPackageManifest
    for (const entry of discoverTypedExportEntries(manifest)) {
      const specifier =
        entry.subpath === '.' ? manifest.name : `${manifest.name}/${entry.subpath.slice(2)}`
      paths[specifier] = [resolve(dir, entry.typesPath)]
    }
  }
  return paths
}

export function buildExtractorConfigObject(options: {
  readonly packageFolder: string
  readonly entry: ExportSubpathEntry
  readonly reportFolder: string
  readonly tempFolder: string
  readonly workspacePaths?: Readonly<Record<string, readonly string[]>> | undefined
  readonly includeDomLib?: boolean | undefined
}): IConfigFile {
  const { packageFolder, entry, reportFolder, tempFolder, workspacePaths, includeDomLib } = options
  const forgottenExportRule = entry.isRoot
    ? { logLevel: LOG_ERROR, addToApiReportFile: false }
    : { logLevel: LOG_WARNING, addToApiReportFile: true }

  return {
    projectFolder: packageFolder,
    mainEntryPointFilePath: resolve(packageFolder, entry.typesPath),
    compiler: {
      overrideTsconfig: {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          lib: includeDomLib === true ? ['ES2022', 'DOM', 'DOM.Iterable'] : ['ES2022'],
          types: [],
          strict: true,
          skipLibCheck: true,
          declaration: true,
          ...(workspacePaths !== undefined && Object.keys(workspacePaths).length > 0
            ? { paths: workspacePaths }
            : {}),
        },
        include: [resolve(packageFolder, 'dist/**/*.d.mts')],
      },
    },
    apiReport: {
      enabled: true,
      reportFileName: entry.reportFileName,
      reportFolder,
      reportTempFolder: tempFolder,
    },
    docModel: {
      enabled: false,
    },
    dtsRollup: {
      enabled: false,
    },
    tsdocMetadata: {
      enabled: false,
    },
    messages: {
      compilerMessageReporting: {
        default: {
          logLevel: LOG_WARNING,
        },
      },
      extractorMessageReporting: {
        default: {
          logLevel: LOG_WARNING,
          addToApiReportFile: false,
        },
        'ae-undocumented': {
          logLevel: LOG_NONE,
        },
        'ae-missing-release-tag': {
          logLevel: LOG_ERROR,
          addToApiReportFile: false,
        },
        'ae-forgotten-export': forgottenExportRule,
      },
      tsdocMessageReporting: {
        default: {
          logLevel: LOG_WARNING,
          addToApiReportFile: false,
        },
      },
    },
  }
}

export function extractExportedSymbolNames(apiReportMarkdown: string): ReadonlySet<string> {
  const symbols = new Set<string>()
  for (const match of apiReportMarkdown.matchAll(EXPORTED_SYMBOL_RE)) {
    const name = match[1]
    if (name !== undefined) {
      symbols.add(name)
    }
  }
  return symbols
}

export function extractForgottenExportWarnings(apiReportMarkdown: string): readonly string[] {
  const warned: string[] = []
  for (const match of apiReportMarkdown.matchAll(FORGOTTEN_EXPORT_RE)) {
    const symbol = match[1]
    if (symbol !== undefined) {
      warned.push(symbol)
    }
  }
  return warned
}

/**
 * Mechanically verifies that any `ae-forgotten-export` warning recorded in a non-root subpath
 * report refers ONLY to a public symbol exported from the same package's root `.api.md`.
 */
export function verifySubpathForgottenExports(
  rootReportMarkdown: string,
  subpathReportMarkdown: string,
  subpathLabel: string,
  parentDomainReportMarkdown = '',
): readonly string[] {
  const allowedExports = new Set<string>(extractExportedSymbolNames(rootReportMarkdown))
  if (parentDomainReportMarkdown !== '') {
    for (const sym of extractExportedSymbolNames(parentDomainReportMarkdown)) {
      allowedExports.add(sym)
    }
  }
  const failures: string[] = []
  for (const symbol of extractForgottenExportWarnings(subpathReportMarkdown)) {
    if (!allowedExports.has(symbol)) {
      const scopeDesc =
        parentDomainReportMarkdown !== ''
          ? 'the package root or parent subpath'
          : 'the package root'
      failures.push(
        `${subpathLabel}: ae-forgotten-export symbol "${symbol}" is NOT exported from ${scopeDesc}; export it or fix the leak`,
      )
    }
  }
  return failures
}

export function findEcosystemPackageDirs(packagesRoot: string, filter?: string): readonly string[] {
  if (!existsSync(packagesRoot)) {
    return []
  }
  const dirs: string[] = []
  for (const entry of readdirSync(packagesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !isEcosystemPackageDir(entry.name)) {
      continue
    }
    if (filter !== undefined && entry.name !== filter) {
      continue
    }
    dirs.push(resolve(packagesRoot, entry.name))
  }
  return dirs.toSorted()
}

export interface ApiReportRunResult {
  readonly packageName: string
  readonly checkedEntries: number
  readonly failures: readonly string[]
}

export function runPackageApiReports(
  packageFolder: string,
  options: { readonly local: boolean },
): ApiReportRunResult {
  const manifestPath = join(packageFolder, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as EcosystemPackageManifest
  const entries = discoverTypedExportEntries(manifest)
  const reportFolder = join(packageFolder, 'etc')
  const packagesRoot = resolve(packageFolder, '..')
  const workspacePaths = collectWorkspaceDtsPaths(packagesRoot)
  const includeDomLib = manifest.name === '@tamesystems/jde-jas'
  const tempRoot = mkdtempSync(join(tmpdir(), 'rondo-api-extractor-'))
  const failures: string[] = []

  try {
    mkdirSync(reportFolder, { recursive: true })
    let rootReportMarkdown = ''
    const reportBySubpath = new Map<string, string>()

    for (const entry of entries) {
      const dtsPath = resolve(packageFolder, entry.typesPath)
      if (!existsSync(dtsPath)) {
        failures.push(
          `${manifest.name} (${entry.subpath}): missing declaration file ${entry.typesPath} — run build first`,
        )
        continue
      }
      const tempFolder = join(tempRoot, entry.reportFileName.replaceAll('.', '_'))
      mkdirSync(tempFolder, { recursive: true })
      const configObject = buildExtractorConfigObject({
        packageFolder,
        entry,
        reportFolder,
        tempFolder,
        workspacePaths,
        includeDomLib,
      })
      const configPath = join(tempFolder, 'api-extractor.json')
      writeFileSync(configPath, JSON.stringify(configObject, null, 2))

      const { Extractor, ExtractorConfig } = loadApiExtractor()
      const extractorConfig = ExtractorConfig.prepare({
        configObject,
        configObjectFullPath: configPath,
        packageJsonFullPath: manifestPath,
      })
      const result = Extractor.invoke(extractorConfig, {
        localBuild: options.local,
        showVerboseMessages: false,
      })
      if (!result.succeeded) {
        failures.push(
          `${manifest.name} (${entry.subpath}): API Extractor failed (${result.errorCount} errors, ${result.warningCount} warnings)`,
        )
        continue
      }
      const producedReportPath = options.local
        ? join(reportFolder, entry.reportFileName)
        : join(tempFolder, entry.reportFileName)
      const reportText = existsSync(producedReportPath)
        ? readFileSync(producedReportPath, 'utf8')
        : ''
      reportBySubpath.set(entry.subpath, reportText)

      if (entry.isRoot) {
        rootReportMarkdown = reportText
      } else if (rootReportMarkdown !== '') {
        const parts = entry.subpath.split('/')
        const parentSubpath = parts.length > 2 ? `${parts[0]}/${parts[1]}` : ''
        const parentReport = parentSubpath !== '' ? (reportBySubpath.get(parentSubpath) ?? '') : ''
        failures.push(
          ...verifySubpathForgottenExports(
            rootReportMarkdown,
            reportText,
            `${manifest.name} (${entry.subpath})`,
            parentReport,
          ),
        )
      }
    }
    return { packageName: manifest.name, checkedEntries: entries.length, failures }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

function main(): void {
  const args = process.argv.slice(2)
  const local = args.includes('--local')
  const pkgArg = args.find((arg) => arg.startsWith('--package='))
  const filter = pkgArg?.slice('--package='.length)
  const packagesRoot = resolve(import.meta.dirname, '..', 'packages')
  const packageDirs = findEcosystemPackageDirs(packagesRoot, filter)

  if (packageDirs.length === 0) {
    process.stdout.write('No ecosystem packages found for API report check.\n')
    return
  }

  const allFailures: string[] = []
  for (const dir of packageDirs) {
    const result = runPackageApiReports(dir, { local })
    if (result.failures.length === 0) {
      process.stdout.write(
        `API report OK: ${result.packageName} (${result.checkedEntries} entry point${result.checkedEntries === 1 ? '' : 's'})\n`,
      )
    } else {
      allFailures.push(...result.failures)
    }
  }

  if (allFailures.length > 0) {
    for (const failure of allFailures) {
      console.error(`API report error: ${failure}`)
    }
    process.exitCode = 1
  }
}

if (import.meta.main) {
  main()
}
