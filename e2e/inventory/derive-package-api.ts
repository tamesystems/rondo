import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

// Code-derived package API inventory for R8 P2. Reads committed API Extractor reports under
// `packages/*/etc/*.api.md` across all 10 `@tamesystems/*` ecosystem packages, validates 1:1
// correspondence with `package.json` `publishConfig.exports`, and classifies every exported
// symbol as `runtime` or `type` with stable IDs `<specifier>#<name>`.
// Imports ONLY `node:*` builtins to satisfy the `e2e/**` import allowlist.

const ECOSYSTEM_PREFIXES = ['jde-', 'floor-'] as const
const ECOSYSTEM_EXACT: ReadonlySet<string> = new Set(['durable-effects', 'jde'])
const UMBRELLA_ROOT_ONLY_PACKAGES: ReadonlySet<string> = new Set(['@tamesystems/jde'])

const FENCED_TS_RE = /```ts\r?\n([\s\S]*?)```/g
const STANDARD_EXPORT_RE =
  /^export\s+(?:declare\s+)?(?:abstract\s+)?(class|const|enum|function|interface|let|type|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/
const REEXPORT_START_RE = /^export\s+(type\s+)?\{/
const REEXPORT_FULL_RE = /^export\s+(type\s+)?\{([^}]*)\}(?:\s+from\s+['"][^'"]+['"])?\s*;?\s*$/
const RUNTIME_KINDS: ReadonlySet<string> = new Set([
  'class',
  'const',
  'enum',
  'function',
  'let',
  'var',
])

export type PackageApiSurface = 'runtime' | 'type'

export type PackageApiSymbolKind =
  | 'class'
  | 'const'
  | 'enum'
  | 'function'
  | 'interface'
  | 'let'
  | 're-export'
  | 'type'
  | 'var'

export interface PackageApiSymbol {
  readonly id: string
  readonly packageName: string
  readonly packageDir: string
  readonly subpath: string
  readonly specifier: string
  readonly name: string
  readonly kind: PackageApiSymbolKind
  readonly surface: PackageApiSurface
  readonly report: string
}

export interface PackageApiEntryPoint {
  readonly packageName: string
  readonly packageDir: string
  readonly subpath: string
  readonly specifier: string
  readonly typesPath: string
  readonly defaultPath: string
  readonly report: string
  readonly runtimeCount: number
  readonly typeCount: number
}

export interface PackageApiInventory {
  readonly packages: readonly string[]
  readonly entryPoints: readonly PackageApiEntryPoint[]
  readonly symbols: readonly PackageApiSymbol[]
}

export interface PackageApiSummary {
  readonly packages: number
  readonly entryPoints: number
  readonly total: number
  readonly runtime: number
  readonly type: number
}

export interface ParsedApiReportSymbol {
  readonly name: string
  readonly kind: PackageApiSymbolKind
  readonly surface: PackageApiSurface
}

export interface ExportSubpathSpec {
  readonly subpath: string
  readonly specifier: string
  readonly isRoot: boolean
  readonly typesPath: string
  readonly defaultPath: string
  readonly sourcePath: string | undefined
  readonly reportFileName: string
}

interface RawExportTarget {
  readonly types?: unknown
  readonly default?: unknown
}

interface RawPackageManifest {
  readonly name?: unknown
  readonly bin?: unknown
  readonly exports?: Readonly<Record<string, unknown>>
  readonly publishConfig?: {
    readonly exports?: Readonly<Record<string, unknown>>
  }
}

export class PackageApiShapeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PackageApiShapeError'
  }
}

function compareCodePoints(a: string, b: string): number {
  if (a < b) {
    return -1
  }
  return a > b ? 1 : 0
}

export function isEcosystemPackageDir(dirName: string): boolean {
  return (
    ECOSYSTEM_EXACT.has(dirName) || ECOSYSTEM_PREFIXES.some((prefix) => dirName.startsWith(prefix))
  )
}

function slugifyPackageName(pkgName: string): string {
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

function specifierForSubpath(pkgName: string, subpath: string): string {
  return subpath === '.' ? pkgName : `${pkgName}/${subpath.slice(2)}`
}

function collectBinTargets(binField: unknown): ReadonlySet<string> {
  const targets = new Set<string>()
  if (typeof binField === 'string') {
    targets.add(binField.replace(/^\.\//, ''))
    return targets
  }
  if (typeof binField === 'object' && binField !== null) {
    for (const value of Object.values(binField as Readonly<Record<string, unknown>>)) {
      if (typeof value === 'string') {
        targets.add(value.replace(/^\.\//, ''))
      }
    }
  }
  return targets
}

function readPackageManifest(packageDir: string, relDir: string): RawPackageManifest {
  const manifestPath = join(packageDir, 'package.json')
  if (!existsSync(manifestPath)) {
    throw new PackageApiShapeError(`Missing package.json in ${relDir}.`)
  }
  const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (typeof parsed !== 'object' || parsed === null) {
    throw new PackageApiShapeError(`Invalid package.json object in ${relDir}.`)
  }
  return parsed as RawPackageManifest
}

function requireNonEmptyExportField(
  pkgName: string,
  subpath: string,
  field: 'types' | 'default',
  value: unknown,
): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new PackageApiShapeError(
      `${pkgName} (${subpath}): missing publishConfig.exports.${field}.`,
    )
  }
  return value
}

function parseExportEntry(
  pkgName: string,
  subpath: string,
  target: unknown,
  sourceExport: unknown,
  binTargets: ReadonlySet<string>,
): ExportSubpathSpec | undefined {
  if (subpath === './package.json') {
    return undefined
  }
  if (typeof target === 'string') {
    if (binTargets.has(target.replace(/^\.\//, ''))) {
      return undefined
    }
    throw new PackageApiShapeError(
      `${pkgName} (${subpath}): publishConfig.exports entry must specify both "types" and "default".`,
    )
  }
  if (typeof target !== 'object' || target === null) {
    throw new PackageApiShapeError(`${pkgName} (${subpath}): invalid publishConfig.exports target.`)
  }
  const { types, default: rawDefault } = target as RawExportTarget
  if (typeof rawDefault === 'string' && binTargets.has(rawDefault.replace(/^\.\//, ''))) {
    return undefined
  }
  const typesPath = requireNonEmptyExportField(pkgName, subpath, 'types', types)
  const defaultPath = requireNonEmptyExportField(pkgName, subpath, 'default', rawDefault)
  return {
    subpath,
    specifier: specifierForSubpath(pkgName, subpath),
    isRoot: subpath === '.',
    typesPath,
    defaultPath,
    sourcePath: typeof sourceExport === 'string' ? sourceExport : undefined,
    reportFileName: reportFileNameForSubpath(pkgName, subpath),
  }
}

export function discoverPackageExportEntries(
  manifest: RawPackageManifest,
  relDir: string,
): { readonly packageName: string; readonly entries: readonly ExportSubpathSpec[] } {
  if (typeof manifest.name !== 'string' || manifest.name.trim() === '') {
    throw new PackageApiShapeError(`${relDir}/package.json: missing string "name".`)
  }
  const pkgName = manifest.name
  const publishExports = manifest.publishConfig?.exports
  if (
    publishExports === undefined ||
    typeof publishExports !== 'object' ||
    Object.keys(publishExports).length === 0
  ) {
    throw new PackageApiShapeError(`${relDir}/package.json: missing publishConfig.exports.`)
  }
  const binTargets = collectBinTargets(manifest.bin)
  const allEntries: ExportSubpathSpec[] = []
  for (const [subpath, target] of Object.entries(publishExports)) {
    const parsed = parseExportEntry(
      pkgName,
      subpath,
      target,
      manifest.exports?.[subpath],
      binTargets,
    )
    if (parsed !== undefined) {
      allEntries.push(parsed)
    }
  }
  if (allEntries.length === 0) {
    throw new PackageApiShapeError(`${pkgName}: publishConfig.exports yielded zero typed entries.`)
  }
  const audited = UMBRELLA_ROOT_ONLY_PACKAGES.has(pkgName)
    ? allEntries.filter((entry) => entry.isRoot)
    : allEntries
  const sorted = audited.toSorted((a, b) => compareCodePoints(a.specifier, b.specifier))
  return { packageName: pkgName, entries: sorted }
}

function extractFencedTsBlock(markdown: string, reportPath: string): string {
  const blocks = [...markdown.matchAll(FENCED_TS_RE)]
  if (blocks.length !== 1) {
    throw new PackageApiShapeError(
      `${reportPath}: expected exactly one fenced \`\`\`ts block, found ${blocks.length}.`,
    )
  }
  const body = blocks[0]?.[1]
  if (body === undefined) {
    throw new PackageApiShapeError(`${reportPath}: missing fenced \`\`\`ts content.`)
  }
  return body
}

function classifyReexportSurface(
  localName: string,
  exportedName: string,
  isTypeOnly: boolean,
  sourceText: string | undefined,
): PackageApiSurface {
  if (isTypeOnly) {
    return 'type'
  }
  if (sourceText === undefined) {
    return 'type'
  }
  const escapedExported = exportedName.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const escapedLocal = localName.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const typeExportRe = new RegExp(`export\\s+type\\s*\\{[^}]*\\b${escapedExported}\\b[^}]*\\}`)
  if (typeExportRe.test(sourceText)) {
    return 'type'
  }
  const typeImportRe = new RegExp(
    `import\\s+type\\s*\\{[^}]*\\b${escapedLocal}\\b[^}]*\\}|import\\s*\\{[^}]*\\btype\\s+${escapedLocal}\\b[^}]*\\}`,
  )
  if (typeImportRe.test(sourceText)) {
    return 'type'
  }
  return 'runtime'
}

function parseReexportClause(
  clause: string,
  reportPath: string,
  sourceText: string | undefined,
): readonly ParsedApiReportSymbol[] {
  const match = REEXPORT_FULL_RE.exec(clause)
  if (match === null) {
    throw new PackageApiShapeError(`${reportPath}: malformed export clause "${clause}".`)
  }
  const clauseIsType = match[1] !== undefined
  const body = match[2] ?? ''
  const symbols: ParsedApiReportSymbol[] = []
  for (const rawPart of body.split(',')) {
    const part = rawPart.trim()
    if (part === '') {
      continue
    }
    const itemMatch =
      /^(type\s+)?([A-Za-z_$][A-Za-z0-9_$]*)(?:\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*))?$/.exec(part)
    if (itemMatch === null) {
      throw new PackageApiShapeError(
        `${reportPath}: unrecognized export specifier "${part}" in "${clause}".`,
      )
    }
    const itemIsType = clauseIsType || itemMatch[1] !== undefined
    const localName = itemMatch[2] ?? ''
    const exportedName = itemMatch[3] ?? localName
    symbols.push({
      name: exportedName,
      kind: 're-export',
      surface: classifyReexportSurface(localName, exportedName, itemIsType, sourceText),
    })
  }
  if (symbols.length === 0) {
    throw new PackageApiShapeError(`${reportPath}: empty export clause "${clause}".`)
  }
  return symbols
}

function recordParsedSymbol(
  byName: Map<string, ParsedApiReportSymbol>,
  symbol: ParsedApiReportSymbol,
): void {
  const existing = byName.get(symbol.name)
  if (existing === undefined) {
    byName.set(symbol.name, symbol)
    return
  }
  // Declaration merging (e.g. `export const X` + `export type X`) exposes a runtime binding.
  if (existing.surface === 'type' && symbol.surface === 'runtime') {
    byName.set(symbol.name, symbol)
  }
}

function collectExportLines(
  lines: readonly string[],
  startIndex: number,
): {
  readonly clause: string
  readonly nextIndex: number
} {
  let clause = lines[startIndex] ?? ''
  let index = startIndex
  while (!clause.includes('}') && index + 1 < lines.length) {
    index += 1
    clause = `${clause} ${(lines[index] ?? '').trim()}`
  }
  return { clause: clause.trim(), nextIndex: index }
}

export function parseApiReportSymbols(
  markdown: string,
  reportPath: string,
  sourceText?: string,
): readonly ParsedApiReportSymbol[] {
  const body = extractFencedTsBlock(markdown, reportPath)
  const lines = body.split(/\r?\n/)
  const byName = new Map<string, ParsedApiReportSymbol>()

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (!line.startsWith('export ')) {
      continue
    }
    const stdMatch = STANDARD_EXPORT_RE.exec(line)
    if (stdMatch !== null) {
      const kind = stdMatch[1] as PackageApiSymbolKind
      const name = stdMatch[2] ?? ''
      const surface: PackageApiSurface = RUNTIME_KINDS.has(kind) ? 'runtime' : 'type'
      recordParsedSymbol(byName, { name, kind, surface })
      continue
    }
    if (REEXPORT_START_RE.test(line)) {
      const { clause, nextIndex } = collectExportLines(lines, index)
      index = nextIndex
      for (const sym of parseReexportClause(clause, reportPath, sourceText)) {
        recordParsedSymbol(byName, sym)
      }
      continue
    }
    throw new PackageApiShapeError(
      `${reportPath}: unsupported export declaration "${line.trim()}".`,
    )
  }

  if (byName.size === 0) {
    throw new PackageApiShapeError(`${reportPath}: extracted zero exported symbols.`)
  }
  return [...byName.values()].toSorted((a, b) => compareCodePoints(a.name, b.name))
}

function validateEtcReportCorrespondence(
  packageDir: string,
  relDir: string,
  packageName: string,
  entries: readonly ExportSubpathSpec[],
): void {
  const etcDir = join(packageDir, 'etc')
  if (!existsSync(etcDir)) {
    throw new PackageApiShapeError(`${packageName}: missing API report directory ${relDir}/etc.`)
  }
  const actualReports = new Set(
    readdirSync(etcDir)
      .filter((name) => name.endsWith('.api.md'))
      .toSorted(compareCodePoints),
  )
  const expectedReports = new Set(entries.map((entry) => entry.reportFileName))
  for (const entry of entries) {
    if (!actualReports.has(entry.reportFileName)) {
      throw new PackageApiShapeError(
        `${packageName} (${entry.subpath}): missing API report ${relDir}/etc/${entry.reportFileName}.`,
      )
    }
  }
  for (const reportFile of actualReports) {
    if (!expectedReports.has(reportFile)) {
      throw new PackageApiShapeError(
        `${packageName}: orphan API report ${relDir}/etc/${reportFile} has no matching publishConfig.exports entry.`,
      )
    }
  }
}

function readOptionalSource(
  packageDir: string,
  sourcePath: string | undefined,
): string | undefined {
  if (sourcePath === undefined) {
    return undefined
  }
  const fullPath = resolve(packageDir, sourcePath)
  return existsSync(fullPath) ? readFileSync(fullPath, 'utf8') : undefined
}

function deriveSinglePackage(
  root: string,
  dirName: string,
): {
  readonly packageName: string
  readonly entryPoints: readonly PackageApiEntryPoint[]
  readonly symbols: readonly PackageApiSymbol[]
} {
  const relDir = `packages/${dirName}`
  const packageDir = resolve(root, relDir)
  const manifest = readPackageManifest(packageDir, relDir)
  const { packageName, entries } = discoverPackageExportEntries(manifest, relDir)
  validateEtcReportCorrespondence(packageDir, relDir, packageName, entries)

  const entryPoints: PackageApiEntryPoint[] = []
  const symbols: PackageApiSymbol[] = []

  for (const entry of entries) {
    const reportRel = `${relDir}/etc/${entry.reportFileName}`
    const markdown = readFileSync(resolve(root, reportRel), 'utf8')
    const sourceText = readOptionalSource(packageDir, entry.sourcePath)
    const parsed = parseApiReportSymbols(markdown, reportRel, sourceText)
    let runtimeCount = 0
    let typeCount = 0
    for (const sym of parsed) {
      if (sym.surface === 'runtime') {
        runtimeCount += 1
      } else {
        typeCount += 1
      }
      symbols.push({
        id: `${entry.specifier}#${sym.name}`,
        packageName,
        packageDir: relDir,
        subpath: entry.subpath,
        specifier: entry.specifier,
        name: sym.name,
        kind: sym.kind,
        surface: sym.surface,
        report: reportRel,
      })
    }
    entryPoints.push({
      packageName,
      packageDir: relDir,
      subpath: entry.subpath,
      specifier: entry.specifier,
      typesPath: entry.typesPath,
      defaultPath: entry.defaultPath,
      report: reportRel,
      runtimeCount,
      typeCount,
    })
  }
  return { packageName, entryPoints, symbols }
}

export function derivePackageApiInventory(
  root = resolve(import.meta.dirname, '..', '..'),
): PackageApiInventory {
  const packagesDir = resolve(root, 'packages')
  if (!existsSync(packagesDir)) {
    throw new PackageApiShapeError(`Missing packages directory under ${root}.`)
  }
  const dirNames = readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && isEcosystemPackageDir(entry.name))
    .map((entry) => entry.name)
    .toSorted(compareCodePoints)

  if (dirNames.length === 0) {
    throw new PackageApiShapeError(`Found zero ecosystem packages under ${packagesDir}.`)
  }

  const packages: string[] = []
  const entryPoints: PackageApiEntryPoint[] = []
  const symbols: PackageApiSymbol[] = []
  const seenIds = new Set<string>()

  for (const dirName of dirNames) {
    const derived = deriveSinglePackage(root, dirName)
    packages.push(derived.packageName)
    entryPoints.push(...derived.entryPoints)
    for (const sym of derived.symbols) {
      if (seenIds.has(sym.id)) {
        throw new PackageApiShapeError(`Duplicate package API symbol id "${sym.id}".`)
      }
      seenIds.add(sym.id)
      symbols.push(sym)
    }
  }

  return {
    packages: packages.toSorted(compareCodePoints),
    entryPoints: entryPoints.toSorted((a, b) => compareCodePoints(a.specifier, b.specifier)),
    symbols: symbols.toSorted((a, b) => compareCodePoints(a.id, b.id)),
  }
}

export function packageApiSummary(inventory: PackageApiInventory): PackageApiSummary {
  let runtime = 0
  let type = 0
  for (const sym of inventory.symbols) {
    if (sym.surface === 'runtime') {
      runtime += 1
    } else {
      type += 1
    }
  }
  return {
    packages: inventory.packages.length,
    entryPoints: inventory.entryPoints.length,
    total: inventory.symbols.length,
    runtime,
    type,
  }
}
