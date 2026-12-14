import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, posix, relative, resolve } from 'node:path'
import { parseSync } from 'oxc-parser'

// Native Oxc AST purity & verifiability gate for Tier-0 decision kernels.
// Verifies every kernel pinned in `docs/verifiability/tier0-manifest.json` AND its entire
// transitive value-import closure stay strictly pure (zero IO, DOM, network, storage, UI, clock,
// randomness, dynamic import, or ambient global host access) and enforces strict per-package test
// ownership (no cross-package kill credit for public `@tamesystems/*` kernels).

export interface Tier0KernelSpec {
  readonly file: string
  readonly owner: string
  readonly tests: readonly string[]
  readonly tier: number
  readonly guarantee: string
}

export interface Tier0Manifest {
  readonly version: number
  readonly operatorVersion: string
  readonly operators: readonly string[]
  readonly purityRules: {
    readonly forbiddenImportPrefixes: readonly string[]
    readonly forbiddenGlobals: readonly string[]
    readonly forbiddenMemberCalls: readonly string[]
  }
  readonly kernels: readonly Tier0KernelSpec[]
}

interface EstreeNode {
  readonly type: string
  readonly start?: number
  readonly end?: number
  readonly [key: string]: unknown
}

export function loadTier0Manifest(rootDir = resolve('.')): Tier0Manifest {
  const manifestPath = resolve(rootDir, 'docs/verifiability/tier0-manifest.json')
  return JSON.parse(readFileSync(manifestPath, 'utf8')) as Tier0Manifest
}

function toPosixPath(filePath: string): string {
  return filePath.replaceAll('\\', '/')
}

/** Returns the owning workspace package directory (e.g. `packages/jde-wire`) for a repo-relative path. */
export function packageDirOf(repoRelativeFile: string): string | undefined {
  const normalized = toPosixPath(repoRelativeFile)
  const match = /^((?:packages|apps)\/[^/]+)\//.exec(normalized)
  return match?.[1]
}

function lineOfOffset(sourceText: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset && i < sourceText.length; i += 1) {
    if (sourceText.charCodeAt(i) === 10) {
      line += 1
    }
  }
  return line
}

function isEstreeNode(value: unknown): value is EstreeNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { type?: unknown }).type === 'string'
  )
}

const DECL_PARENT_TYPES = new Set(['FunctionDeclaration', 'ImportSpecifier', 'ExportSpecifier'])
const DECL_KEYS = new Set(['id', 'local', 'imported'])

function isNonValueIdentifierPosition(parent: EstreeNode | undefined, key: string): boolean {
  if (parent === undefined) {
    return false
  }
  if (parent.type.startsWith('TS')) {
    return true
  }
  if (parent.type === 'MemberExpression' && key === 'property') {
    return parent.computed !== true
  }
  if ((parent.type === 'Property' || parent.type === 'MethodDefinition') && key === 'key') {
    return parent.computed !== true
  }
  if (parent.type === 'VariableDeclarator') {
    return key === 'id'
  }
  return DECL_PARENT_TYPES.has(parent.type) && DECL_KEYS.has(key)
}

function walkEstree(
  node: EstreeNode,
  parent: EstreeNode | undefined,
  parentKey: string,
  visitor: (node: EstreeNode, parent: EstreeNode | undefined, parentKey: string) => void,
): void {
  visitor(node, parent, parentKey)
  for (const [key, value] of Object.entries(node)) {
    if (key === 'type' || key === 'start' || key === 'end') {
      continue
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (isEstreeNode(item)) {
          walkEstree(item, node, key, visitor)
        }
      }
    } else if (isEstreeNode(value)) {
      walkEstree(value, node, key, visitor)
    }
  }
}

function isTypeOnlyImportDeclaration(node: EstreeNode): boolean {
  if (node.importKind === 'type') {
    return true
  }
  const specifiers = Array.isArray(node.specifiers) ? node.specifiers : []
  if (specifiers.length === 0) {
    return false
  }
  return specifiers.every((spec) => isEstreeNode(spec) && spec.importKind === 'type')
}

function isTypeOnlyExportDeclaration(node: EstreeNode): boolean {
  if (node.exportKind === 'type') {
    return true
  }
  if (node.type === 'ExportAllDeclaration') {
    return false
  }
  const specifiers = Array.isArray(node.specifiers) ? node.specifiers : []
  if (specifiers.length === 0) {
    return false
  }
  return specifiers.every((spec) => isEstreeNode(spec) && spec.exportKind === 'type')
}

/** Extracts direct runtime (non-`type`-only) import/re-export specifiers via Oxc AST. */
export function extractValueImportSpecifiers(file: string, sourceText: string): readonly string[] {
  const parsed = parseSync(file, sourceText)
  if (parsed.errors.length > 0) {
    return []
  }
  const program = parsed.program as unknown as EstreeNode
  const body = Array.isArray(program.body) ? program.body : []
  const specifiers: string[] = []
  for (const stmt of body) {
    if (
      !isEstreeNode(stmt) ||
      !isEstreeNode(stmt.source) ||
      typeof stmt.source.value !== 'string'
    ) {
      continue
    }
    if (stmt.type === 'ImportDeclaration' && !isTypeOnlyImportDeclaration(stmt)) {
      specifiers.push(stmt.source.value)
    } else if (
      (stmt.type === 'ExportNamedDeclaration' || stmt.type === 'ExportAllDeclaration') &&
      !isTypeOnlyExportDeclaration(stmt)
    ) {
      specifiers.push(stmt.source.value)
    }
  }
  return specifiers
}

function extractExportTarget(entry: unknown): string | undefined {
  if (typeof entry === 'string') {
    return entry
  }
  if (typeof entry !== 'object' || entry === null) {
    return undefined
  }
  const record = entry as Record<string, unknown>
  for (const key of ['source', 'import', 'default']) {
    if (typeof record[key] === 'string') {
      return record[key]
    }
  }
  return undefined
}

function loadWorkspacePackageExports(rootDir: string): ReadonlyMap<string, string> {
  const map = new Map<string, string>()
  const packagesDir = resolve(rootDir, 'packages')
  if (!existsSync(packagesDir)) {
    return map
  }
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue
    }
    const pkgJsonPath = resolve(packagesDir, entry.name, 'package.json')
    if (!existsSync(pkgJsonPath)) {
      continue
    }
    const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
      readonly name?: string
      readonly exports?: Record<string, unknown>
    }
    if (typeof pkg.name !== 'string' || pkg.exports === undefined) {
      continue
    }
    for (const [subpath, target] of Object.entries(pkg.exports)) {
      const relTarget = extractExportTarget(target)
      if (relTarget === undefined) {
        continue
      }
      const specifier = subpath === '.' ? pkg.name : `${pkg.name}${subpath.slice(1)}`
      const resolved = posix.normalize(posix.join('packages', entry.name, relTarget))
      map.set(specifier, resolved)
    }
  }
  return map
}

function resolveLocalFileCandidate(rootDir: string, basePosixPath: string): string | undefined {
  const candidates = [
    basePosixPath,
    `${basePosixPath}.ts`,
    `${basePosixPath}.tsx`,
    `${basePosixPath}.mts`,
    `${basePosixPath}.mjs`,
    `${basePosixPath}.js`,
    `${basePosixPath}/index.ts`,
    `${basePosixPath}/index.tsx`,
  ]
  if (basePosixPath.endsWith('.js') || basePosixPath.endsWith('.mjs')) {
    const stem = basePosixPath.replace(/\.m?js$/, '')
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`)
  }
  for (const candidate of candidates) {
    const abs = resolve(rootDir, candidate)
    if (existsSync(abs) && statSync(abs).isFile()) {
      return toPosixPath(relative(rootDir, abs))
    }
  }
  return undefined
}

function resolveValueSpecifier(
  fromFile: string,
  specifier: string,
  rootDir: string,
  workspaceExports: ReadonlyMap<string, string>,
): string | undefined {
  if (specifier.startsWith('.')) {
    const joined = posix.normalize(posix.join(dirname(toPosixPath(fromFile)), specifier))
    return resolveLocalFileCandidate(rootDir, joined)
  }
  const workspaceTarget = workspaceExports.get(specifier)
  if (workspaceTarget !== undefined) {
    return resolveLocalFileCandidate(rootDir, workspaceTarget)
  }
  return undefined
}

/**
 * Computes the deterministic, sorted transitive closure of all workspace files reachable via
 * runtime value imports/re-exports starting at `entryFile` (ignoring `import type` edges).
 */
export function computeTransitiveValueClosure(
  entryFile: string,
  rootDir = resolve('.'),
  workspaceExports = loadWorkspacePackageExports(rootDir),
): readonly string[] {
  const normalizedEntry = toPosixPath(entryFile)
  const visited = new Set<string>()
  const queue: string[] = [normalizedEntry]
  while (queue.length > 0) {
    const current = queue.shift()
    if (current === undefined || visited.has(current)) {
      continue
    }
    const absPath = resolve(rootDir, current)
    if (!existsSync(absPath) || !statSync(absPath).isFile()) {
      continue
    }
    visited.add(current)
    const sourceText = readFileSync(absPath, 'utf8')
    for (const specifier of extractValueImportSpecifiers(current, sourceText)) {
      const target = resolveValueSpecifier(current, specifier, rootDir, workspaceExports)
      if (target !== undefined && !visited.has(target)) {
        queue.push(target)
      }
    }
  }
  return [...visited].sort((a, b) => a.localeCompare(b))
}

function discoverPackageTestFiles(pkgDir: string, rootDir: string): readonly string[] {
  const srcDir = resolve(rootDir, pkgDir, 'src')
  if (!existsSync(srcDir)) {
    return []
  }
  const found: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = resolve(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile() && /\.test\.tsx?$/.test(entry.name)) {
        found.push(toPosixPath(relative(rootDir, full)))
      }
    }
  }
  walk(srcDir)
  return found.sort((a, b) => a.localeCompare(b))
}

/**
 * Derives the per-package test set for a Tier-0 kernel, rejecting any cross-package test path so
 * public `@tamesystems/*` kernels cannot claim kill credit from downstream consumers.
 */
export function resolveKernelTestFiles(
  kernel: Tier0KernelSpec,
  rootDir = resolve('.'),
): readonly string[] {
  const pkgDir = packageDirOf(kernel.file)
  if (pkgDir === undefined) {
    throw new Error(`${kernel.file}: Tier-0 kernel must reside inside a workspace package`)
  }
  const tests =
    kernel.tests.length > 0
      ? kernel.tests.map(toPosixPath)
      : discoverPackageTestFiles(pkgDir, rootDir)
  for (const testFile of tests) {
    if (packageDirOf(testFile) !== pkgDir) {
      throw new Error(
        `${kernel.file}: cross-package test "${testFile}" is forbidden (must live inside "${pkgDir}/")`,
      )
    }
  }
  return tests
}

function checkImportViolation(
  file: string,
  node: EstreeNode,
  forbiddenPrefixes: readonly string[],
  violations: string[],
): void {
  if (!isEstreeNode(node.source)) {
    return
  }
  const spec = typeof node.source.value === 'string' ? node.source.value : ''
  for (const prefix of forbiddenPrefixes) {
    if (spec === prefix || spec.startsWith(prefix)) {
      violations.push(`${file}: forbidden Tier-0 import "${spec}"`)
    }
  }
}

function checkMemberViolation(
  file: string,
  sourceText: string,
  node: EstreeNode,
  forbiddenMembers: ReadonlySet<string>,
  violations: string[],
): void {
  if (
    node.computed === true ||
    !isEstreeNode(node.object) ||
    node.object.type !== 'Identifier' ||
    !isEstreeNode(node.property) ||
    node.property.type !== 'Identifier'
  ) {
    return
  }
  const member = `${String(node.object.name)}.${String(node.property.name)}`
  if (forbiddenMembers.has(member)) {
    const line = lineOfOffset(sourceText, node.start ?? 0)
    violations.push(`${file}:${line}: forbidden non-deterministic call "${member}"`)
  }
}

export function checkKernelSourceAst(
  file: string,
  sourceText: string,
  rules: Tier0Manifest['purityRules'],
): readonly string[] {
  const violations: string[] = []
  const parsed = parseSync(file, sourceText)
  if (parsed.errors.length > 0) {
    return [`${file}: Oxc parse failed (${parsed.errors[0]?.message ?? 'syntax error'})`]
  }
  const forbiddenGlobals = new Set(rules.forbiddenGlobals)
  const forbiddenMembers = new Set(rules.forbiddenMemberCalls)

  walkEstree(parsed.program as unknown as EstreeNode, undefined, '', (node, parent, parentKey) => {
    if (node.type === 'ImportDeclaration') {
      checkImportViolation(file, node, rules.forbiddenImportPrefixes, violations)
      return
    }
    if (node.type === 'ImportExpression') {
      const line = lineOfOffset(sourceText, node.start ?? 0)
      violations.push(`${file}:${line}: forbidden dynamic import() in Tier-0 kernel`)
      return
    }
    if (node.type === 'MemberExpression') {
      checkMemberViolation(file, sourceText, node, forbiddenMembers, violations)
      return
    }
    if (
      node.type === 'Identifier' &&
      typeof node.name === 'string' &&
      forbiddenGlobals.has(node.name) &&
      !isNonValueIdentifierPosition(parent, parentKey)
    ) {
      const line = lineOfOffset(sourceText, node.start ?? 0)
      violations.push(`${file}:${line}: forbidden ambient global "${node.name}" in Tier-0 kernel`)
    }
  })

  return violations
}

function checkKernelTestsOwnership(kernel: Tier0KernelSpec, rootDir: string): readonly string[] {
  const violations: string[] = []
  const pkgDir = packageDirOf(kernel.file)
  if (pkgDir === undefined) {
    violations.push(
      `${kernel.file}: Tier-0 kernel must reside under packages/<pkg>/ or apps/<app>/`,
    )
    return violations
  }
  for (const testFile of kernel.tests) {
    if (!existsSync(resolve(rootDir, testFile))) {
      violations.push(`${kernel.file}: declared test "${testFile}" does not exist`)
    }
    if (packageDirOf(testFile) !== pkgDir) {
      violations.push(
        `${kernel.file}: cross-package test "${testFile}" is forbidden (must live inside "${pkgDir}/")`,
      )
    }
  }
  return violations
}

/**
 * Verifies transitive AST purity and per-package test-mapping integrity for every Tier-0 kernel in
 * `docs/verifiability/tier0-manifest.json`.
 */
export function checkTier0Purity(rootDir = resolve('.')): readonly string[] {
  const manifest = loadTier0Manifest(rootDir)
  const workspaceExports = loadWorkspacePackageExports(rootDir)
  const violations: string[] = []
  for (const kernel of manifest.kernels) {
    const absPath = resolve(rootDir, kernel.file)
    if (!existsSync(absPath)) {
      violations.push(`${kernel.file}: Tier-0 kernel file is missing`)
      continue
    }
    violations.push(...checkKernelTestsOwnership(kernel, rootDir))
    const closure = computeTransitiveValueClosure(kernel.file, rootDir, workspaceExports)
    for (const memberFile of closure) {
      const sourceText = readFileSync(resolve(rootDir, memberFile), 'utf8')
      const memberViolations = checkKernelSourceAst(memberFile, sourceText, manifest.purityRules)
      for (const issue of memberViolations) {
        violations.push(
          memberFile === kernel.file ? issue : `${kernel.file} (via ${memberFile}): ${issue}`,
        )
      }
    }
  }
  return violations
}
