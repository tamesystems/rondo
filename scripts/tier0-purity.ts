import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { builtinModules, isBuiltin } from 'node:module'
import { dirname, posix, relative, resolve } from 'node:path'

import {
  compareCodePoints,
  isEstreeNode,
  lineOfOffset,
  parseModuleAst,
  programBody,
  readIdentifierName,
  staticStringValue,
  TS_EXPRESSION_WRAPPERS,
  unwrapExpression,
  type EstreeNode,
} from './oxc-ast.ts'

// Native Oxc AST scope-aware allowlist purity gate for Tier-0 decision kernels.
// Builds a single parsed value-dependency graph shared across AST purity checks, diff-driven
// `--changed` kernel selection, and mutation cache invalidation. Verifies every kernel pinned in
// `docs/verifiability/tier0-manifest.json` AND its entire transitive value-import closure stay
// strictly pure:
// - Scope-aware resolution: every free/unbound value identifier MUST appear in the explicit
//   `purityRules.allowedGlobals` allowlist (blocking Function, eval, queueMicrotask, Intl,
//   structuredClone, Date, fetch, process, globalThis, Promise, WeakSet, etc. by default).
// - Immutable module bindings: forbids module-scope `let`/`var`, reassignment of module bindings,
//   and in-place mutation of module-scope collections.
// - Forbids `this` outside `extends Error` constructors, locale-dependent/constructor property
//   accesses, dynamic `import()`, `import.meta`, `with`, Node built-ins, forbidden import prefixes,
//   and unresolved import edges.
// - Enforces strict per-package test ownership (no cross-package kill credit for public packages).

export interface Tier0KernelSpec {
  readonly id: string
  readonly file: string
  readonly owner: string
  readonly tests: readonly string[]
  readonly tier: number
  readonly guarantee: string
}

export interface Tier0PurityRules {
  readonly forbiddenImportPrefixes: readonly string[]
  readonly allowedGlobals: readonly string[]
  readonly forbiddenMemberCalls: readonly string[]
  readonly forbiddenPropertyAccesses: readonly string[]
}

export interface Tier0Manifest {
  readonly version: number
  readonly operatorVersion: string
  readonly operators: readonly string[]
  readonly purityRules: Tier0PurityRules
  readonly kernels: readonly Tier0KernelSpec[]
}

export interface UnresolvedImportEdge {
  readonly fromFile: string
  readonly specifier: string
  readonly line: number
  readonly kind: 'relative' | 'workspace' | 'external'
}

export interface ValueImportEdge {
  readonly specifier: string
  readonly line: number
}

export interface ParsedWorkspaceModule {
  readonly file: string
  readonly sourceText: string
  readonly program: EstreeNode | undefined
  readonly parseErrors: readonly string[]
  readonly valueImports: readonly ValueImportEdge[]
}

export interface ValueClosureResult {
  readonly files: readonly string[]
  readonly unresolved: readonly UnresolvedImportEdge[]
  readonly parseErrors: readonly { readonly file: string; readonly message: string }[]
  readonly missingFiles: readonly string[]
}

export interface ValueDependencyGraph {
  readonly rootDir: string
  readonly workspacePackageNames: ReadonlySet<string>
  getModule(repoRelativeFile: string): ParsedWorkspaceModule | undefined
  getValueClosure(entryFile: string): ValueClosureResult
}

const NODE_BUILTIN_ROOTS = new Set(
  builtinModules.map((mod) => (mod.startsWith('node:') ? mod.slice('node:'.length) : mod)),
)

const TYPE_ONLY_CHILD_KEYS = new Set([
  'typeAnnotation',
  'typeArguments',
  'typeParameters',
  'returnType',
  'implements',
  'superTypeArguments',
])

const TYPE_ONLY_NODE_TYPES = new Set([
  'TSTypeAliasDeclaration',
  'TSInterfaceDeclaration',
  'TSDeclareFunction',
  'TSTypeAnnotation',
  'TSTypeParameterDeclaration',
  'TSTypeParameterInstantiation',
  'TSTypeReference',
  'TSTypeQuery',
  'TSMappedType',
  'TSConditionalType',
  'TSIndexedAccessType',
  'TSUnionType',
  'TSIntersectionType',
  'TSTypeLiteral',
  'TSFunctionType',
  'TSConstructorType',
])

const SKIPPED_WALK_KEYS = new Set(['type', 'start', 'end', ...TYPE_ONLY_CHILD_KEYS])

const MUTATING_COLLECTION_METHODS = new Set([
  'add',
  'set',
  'delete',
  'clear',
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
  'sort',
  'reverse',
  'fill',
  'copyWithin',
])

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

function isNodeBuiltinSpecifier(specifier: string): boolean {
  if (specifier.startsWith('node:') || isBuiltin(specifier)) {
    return true
  }
  const root = specifier.split('/')[0] ?? ''
  return NODE_BUILTIN_ROOTS.has(root)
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

function extractTsImportEqualsSpecifier(node: EstreeNode): string | undefined {
  if (
    node.type !== 'TSImportEqualsDeclaration' ||
    node.importKind === 'type' ||
    !isEstreeNode(node.moduleReference) ||
    node.moduleReference.type !== 'TSExternalModuleReference' ||
    !isEstreeNode(node.moduleReference.expression) ||
    typeof node.moduleReference.expression.value !== 'string'
  ) {
    return undefined
  }
  return node.moduleReference.expression.value
}

function extractRuntimeModuleSpecifier(stmt: EstreeNode): string | undefined {
  const importEqualsSpec = extractTsImportEqualsSpecifier(stmt)
  if (importEqualsSpec !== undefined) {
    return importEqualsSpec
  }
  if (!isEstreeNode(stmt.source) || typeof stmt.source.value !== 'string') {
    return undefined
  }
  if (stmt.type === 'ImportDeclaration') {
    return isTypeOnlyImportDeclaration(stmt) ? undefined : stmt.source.value
  }
  if (stmt.type === 'ExportNamedDeclaration' || stmt.type === 'ExportAllDeclaration') {
    return isTypeOnlyExportDeclaration(stmt) ? undefined : stmt.source.value
  }
  return undefined
}

function extractValueImportEdgesFromProgram(
  program: EstreeNode,
  sourceText: string,
): readonly ValueImportEdge[] {
  const edges: ValueImportEdge[] = []
  for (const stmt of programBody(program)) {
    const specifier = extractRuntimeModuleSpecifier(stmt)
    if (specifier !== undefined) {
      edges.push({ specifier, line: lineOfOffset(sourceText, stmt.start ?? 0) })
    }
  }
  return edges
}

/** Extracts direct runtime (non-`type`-only) import/re-export specifiers via Oxc AST. */
export function extractValueImportSpecifiers(file: string, sourceText: string): readonly string[] {
  const parsed = parseModuleAst(file, sourceText)
  if (parsed.program === undefined) {
    return []
  }
  return extractValueImportEdgesFromProgram(parsed.program, sourceText).map(
    (edge) => edge.specifier,
  )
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

function loadWorkspacePackages(rootDir: string): {
  readonly exportsMap: ReadonlyMap<string, string>
  readonly packageNames: ReadonlySet<string>
} {
  const exportsMap = new Map<string, string>()
  const packageNames = new Set<string>()
  for (const group of ['packages', 'apps']) {
    const groupDir = resolve(rootDir, group)
    if (!existsSync(groupDir)) {
      continue
    }
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue
      }
      const pkgJsonPath = resolve(groupDir, entry.name, 'package.json')
      if (!existsSync(pkgJsonPath)) {
        continue
      }
      const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
        readonly name?: string
        readonly exports?: Record<string, unknown>
      }
      if (typeof pkg.name !== 'string') {
        continue
      }
      packageNames.add(pkg.name)
      if (pkg.exports === undefined) {
        continue
      }
      for (const [subpath, target] of Object.entries(pkg.exports)) {
        const relTarget = extractExportTarget(target)
        if (relTarget === undefined) {
          continue
        }
        const specifier = subpath === '.' ? pkg.name : `${pkg.name}${subpath.slice(1)}`
        const resolved = posix.normalize(posix.join(group, entry.name, relTarget))
        exportsMap.set(specifier, resolved)
      }
    }
  }
  return { exportsMap, packageNames }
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

function classifyUnresolvedSpecifier(
  specifier: string,
  workspacePackageNames: ReadonlySet<string>,
): UnresolvedImportEdge['kind'] {
  if (specifier.startsWith('.')) {
    return 'relative'
  }
  for (const pkgName of workspacePackageNames) {
    if (specifier === pkgName || specifier.startsWith(`${pkgName}/`)) {
      return 'workspace'
    }
  }
  return 'external'
}

function parseJsonWorkspaceModule(normalized: string, sourceText: string): ParsedWorkspaceModule {
  try {
    JSON.parse(sourceText)
    return {
      file: normalized,
      sourceText,
      program: undefined,
      parseErrors: [],
      valueImports: [],
    }
  } catch (caught: unknown) {
    return {
      file: normalized,
      sourceText,
      program: undefined,
      parseErrors: [caught instanceof Error ? caught.message : String(caught)],
      valueImports: [],
    }
  }
}

/**
 * Builds a single cached Oxc-parsed value-dependency graph shared by Tier-0 purity checking,
 * `--changed` kernel selection, and mutation cache key derivation.
 */
export function createValueDependencyGraph(rootDir = resolve('.')): ValueDependencyGraph {
  const { exportsMap, packageNames } = loadWorkspacePackages(rootDir)
  const moduleCache = new Map<string, ParsedWorkspaceModule | null>()
  const closureCache = new Map<string, ValueClosureResult>()

  const getModule = (repoRelativeFile: string): ParsedWorkspaceModule | undefined => {
    const normalized = toPosixPath(repoRelativeFile)
    const cached = moduleCache.get(normalized)
    if (cached !== undefined) {
      return cached ?? undefined
    }
    const absPath = resolve(rootDir, normalized)
    if (!existsSync(absPath) || !statSync(absPath).isFile()) {
      moduleCache.set(normalized, null)
      return undefined
    }
    const sourceText = readFileSync(absPath, 'utf8')
    let entry: ParsedWorkspaceModule
    if (normalized.endsWith('.json')) {
      entry = parseJsonWorkspaceModule(normalized, sourceText)
    } else {
      const parsed = parseModuleAst(normalized, sourceText)
      const valueImports =
        parsed.program !== undefined
          ? extractValueImportEdgesFromProgram(parsed.program, sourceText)
          : []
      entry = {
        file: normalized,
        sourceText,
        program: parsed.program,
        parseErrors: parsed.errors,
        valueImports,
      }
    }
    moduleCache.set(normalized, entry)
    return entry
  }

  const getValueClosure = (entryFile: string): ValueClosureResult => {
    const normalizedEntry = toPosixPath(entryFile)
    const cached = closureCache.get(normalizedEntry)
    if (cached !== undefined) {
      return cached
    }
    const visited = new Set<string>()
    const unresolved: UnresolvedImportEdge[] = []
    const parseErrors: { readonly file: string; readonly message: string }[] = []
    const missingFiles: string[] = []
    const queue: string[] = [normalizedEntry]

    while (queue.length > 0) {
      const current = queue.shift()
      if (current === undefined || visited.has(current)) {
        continue
      }
      const mod = getModule(current)
      if (mod === undefined) {
        missingFiles.push(current)
        continue
      }
      visited.add(current)
      for (const message of mod.parseErrors) {
        parseErrors.push({ file: current, message })
      }
      for (const edge of mod.valueImports) {
        const target = resolveValueSpecifier(current, edge.specifier, rootDir, exportsMap)
        if (target !== undefined) {
          if (!visited.has(target)) {
            queue.push(target)
          }
        } else {
          unresolved.push({
            fromFile: current,
            specifier: edge.specifier,
            line: edge.line,
            kind: classifyUnresolvedSpecifier(edge.specifier, packageNames),
          })
        }
      }
    }

    const result: ValueClosureResult = {
      files: [...visited].sort(compareCodePoints),
      unresolved,
      parseErrors,
      missingFiles: [...new Set(missingFiles)].sort(compareCodePoints),
    }
    closureCache.set(normalizedEntry, result)
    return result
  }

  return {
    rootDir,
    workspacePackageNames: packageNames,
    getModule,
    getValueClosure,
  }
}

/**
 * Computes the deterministic, sorted transitive closure of all workspace files reachable via
 * runtime value imports/re-exports starting at `entryFile` (ignoring `import type` edges).
 */
export function computeTransitiveValueClosure(
  entryFile: string,
  rootDir = resolve('.'),
  graph = createValueDependencyGraph(rootDir),
): readonly string[] {
  return graph.getValueClosure(entryFile).files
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
  return found.sort(compareCodePoints)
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

function isForbiddenImportPrefix(spec: string, prefix: string): boolean {
  if (spec === prefix) {
    return true
  }
  if (prefix.endsWith('/') || prefix.endsWith(':')) {
    return spec.startsWith(prefix)
  }
  return spec.startsWith(`${prefix}/`)
}

function checkImportSpecifierViolation(
  file: string,
  sourceText: string,
  spec: string,
  offset: number,
  forbiddenPrefixes: readonly string[],
  violations: string[],
): void {
  const line = lineOfOffset(sourceText, offset)
  if (isNodeBuiltinSpecifier(spec)) {
    violations.push(`${file}:${line}: forbidden Node built-in import "${spec}"`)
    return
  }
  for (const prefix of forbiddenPrefixes) {
    if (isForbiddenImportPrefix(spec, prefix)) {
      violations.push(`${file}:${line}: forbidden Tier-0 import "${spec}"`)
      return
    }
  }
}

function indexForbiddenMembers(
  forbiddenMemberCalls: readonly string[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const byObject = new Map<string, Set<string>>()
  for (const entry of forbiddenMemberCalls) {
    const dot = entry.indexOf('.')
    if (dot <= 0 || dot === entry.length - 1) {
      continue
    }
    const obj = entry.slice(0, dot)
    const prop = entry.slice(dot + 1)
    let props = byObject.get(obj)
    if (props === undefined) {
      props = new Set()
      byObject.set(obj, props)
    }
    props.add(prop)
  }
  return byObject
}

interface ScopeFrame {
  readonly kind: 'module' | 'function' | 'block'
  readonly bindings: Set<string>
  readonly allowThis: boolean
}

function collectObjectPatternBindings(pattern: EstreeNode, bucket: Set<string>): void {
  const props = Array.isArray(pattern.properties) ? pattern.properties : []
  for (const prop of props) {
    if (!isEstreeNode(prop)) {
      continue
    }
    if (prop.type === 'RestElement') {
      collectPatternBindingNames(prop.argument, bucket)
    } else if (prop.type === 'Property') {
      collectPatternBindingNames(prop.value, bucket)
    }
  }
}

function collectPatternBindingNames(pattern: unknown, bucket: Set<string>): void {
  if (!isEstreeNode(pattern)) {
    return
  }
  switch (pattern.type) {
    case 'Identifier':
      if (typeof pattern.name === 'string') {
        bucket.add(pattern.name)
      }
      return
    case 'RestElement':
      collectPatternBindingNames(pattern.argument, bucket)
      return
    case 'AssignmentPattern':
      collectPatternBindingNames(pattern.left, bucket)
      return
    case 'TSParameterProperty':
      collectPatternBindingNames(pattern.parameter, bucket)
      return
    case 'ArrayPattern':
      if (Array.isArray(pattern.elements)) {
        for (const el of pattern.elements) {
          collectPatternBindingNames(el, bucket)
        }
      }
      return
    case 'ObjectPattern':
      collectObjectPatternBindings(pattern, bucket)
      return
    default:
      return
  }
}

const NAMED_DECL_STATEMENT_TYPES = new Set([
  'FunctionDeclaration',
  'ClassDeclaration',
  'TSEnumDeclaration',
])

function collectImportLocalBindings(stmt: EstreeNode, bucket: Set<string>): void {
  if (isTypeOnlyImportDeclaration(stmt)) {
    return
  }
  const specs = Array.isArray(stmt.specifiers) ? stmt.specifiers : []
  for (const spec of specs) {
    if (isEstreeNode(spec) && spec.importKind !== 'type') {
      const local = readIdentifierName(spec.local)
      if (local !== undefined) {
        bucket.add(local)
      }
    }
  }
}

function collectStatementBindings(stmt: EstreeNode, bucket: Set<string>): void {
  if (stmt.type === 'ExportNamedDeclaration' || stmt.type === 'ExportDefaultDeclaration') {
    if (isEstreeNode(stmt.declaration)) {
      collectStatementBindings(stmt.declaration, bucket)
    }
    return
  }
  if (stmt.type === 'ImportDeclaration') {
    collectImportLocalBindings(stmt, bucket)
    return
  }
  if (NAMED_DECL_STATEMENT_TYPES.has(stmt.type)) {
    const id = readIdentifierName(stmt.id)
    if (id !== undefined) {
      bucket.add(id)
    }
    return
  }
  if (stmt.type === 'VariableDeclaration' && Array.isArray(stmt.declarations)) {
    for (const decl of stmt.declarations) {
      if (isEstreeNode(decl)) {
        collectPatternBindingNames(decl.id, bucket)
      }
    }
  }
}

function collectListBindings(statements: unknown, bucket: Set<string>): void {
  if (!Array.isArray(statements)) {
    return
  }
  for (const stmt of statements) {
    if (isEstreeNode(stmt)) {
      collectStatementBindings(stmt, bucket)
    }
  }
}

function isErrorSubclass(node: EstreeNode): boolean {
  if (node.type !== 'ClassDeclaration' && node.type !== 'ClassExpression') {
    return false
  }
  const superClass = isEstreeNode(node.superClass) ? unwrapExpression(node.superClass) : undefined
  return readIdentifierName(superClass) === 'Error'
}

interface PurityWalkerContext {
  readonly file: string
  readonly sourceText: string
  readonly rules: Tier0PurityRules
  readonly allowedGlobals: ReadonlySet<string>
  readonly forbiddenByObject: ReadonlyMap<string, ReadonlySet<string>>
  readonly forbiddenProperties: ReadonlySet<string>
  readonly scopes: ScopeFrame[]
  readonly moduleBindings: ReadonlySet<string>
  readonly violations: string[]
}

function resolveBindingScope(
  scopes: readonly ScopeFrame[],
  name: string,
): ScopeFrame['kind'] | 'global' {
  for (let idx = scopes.length - 1; idx >= 0; idx -= 1) {
    const frame = scopes[idx]
    if (frame?.bindings.has(name) === true) {
      return frame.kind
    }
  }
  return 'global'
}

function isThisAllowedHere(scopes: readonly ScopeFrame[]): boolean {
  for (let idx = scopes.length - 1; idx >= 0; idx -= 1) {
    const frame = scopes[idx]
    if (frame !== undefined && (frame.kind === 'function' || frame.kind === 'module')) {
      return frame.allowThis
    }
  }
  return false
}

function extractAnyModuleSourceSpecifier(node: EstreeNode): string | undefined {
  if (
    (node.type === 'ImportDeclaration' ||
      node.type === 'ExportNamedDeclaration' ||
      node.type === 'ExportAllDeclaration') &&
    isEstreeNode(node.source) &&
    typeof node.source.value === 'string'
  ) {
    return node.source.value
  }
  return extractTsImportEqualsSpecifier(node)
}

function extractPatternPropertyKeyName(prop: EstreeNode): string | undefined {
  if (!isEstreeNode(prop.key)) {
    return undefined
  }
  if (prop.computed === true) {
    return staticStringValue(prop.key)
  }
  if (prop.key.type === 'Identifier' && typeof prop.key.name === 'string') {
    return prop.key.name
  }
  return staticStringValue(prop.key)
}

function checkForbiddenGlobalObjectMember(
  ctx: PurityWalkerContext,
  node: EstreeNode,
  objectName: string,
  forbiddenProps: ReadonlySet<string>,
): void {
  if (!isEstreeNode(node.property)) {
    return
  }
  const line = lineOfOffset(ctx.sourceText, node.start ?? 0)
  if (node.computed !== true) {
    const propName = readIdentifierName(node.property)
    if (propName !== undefined && forbiddenProps.has(propName)) {
      ctx.violations.push(
        `${ctx.file}:${line}: forbidden non-deterministic call "${objectName}.${propName}"`,
      )
    }
    return
  }
  const staticProp = staticStringValue(node.property)
  if (staticProp === undefined) {
    ctx.violations.push(
      `${ctx.file}:${line}: forbidden dynamic computed member access on "${objectName}" in Tier-0 kernel`,
    )
  } else if (forbiddenProps.has(staticProp)) {
    ctx.violations.push(
      `${ctx.file}:${line}: forbidden non-deterministic computed access "${objectName}['${staticProp}']"`,
    )
  }
}

function checkMemberExpressionPurity(ctx: PurityWalkerContext, node: EstreeNode): void {
  if (!isEstreeNode(node.object) || !isEstreeNode(node.property)) {
    return
  }
  const line = lineOfOffset(ctx.sourceText, node.start ?? 0)
  const propName =
    node.computed === true ? staticStringValue(node.property) : readIdentifierName(node.property)
  if (propName !== undefined && ctx.forbiddenProperties.has(propName)) {
    ctx.violations.push(
      `${ctx.file}:${line}: forbidden property access ".${propName}" in Tier-0 kernel`,
    )
  }
  const unwrappedObj = unwrapExpression(node.object)
  const objName = readIdentifierName(unwrappedObj)
  if (objName !== undefined && resolveBindingScope(ctx.scopes, objName) === 'global') {
    const forbiddenProps = ctx.forbiddenByObject.get(objName)
    if (forbiddenProps !== undefined) {
      checkForbiddenGlobalObjectMember(ctx, node, objName, forbiddenProps)
    }
  }
}

function checkSinglePatternPropertyPurity(options: {
  readonly ctx: PurityWalkerContext
  readonly prop: EstreeNode
  readonly line: number
  readonly srcName: string | undefined
  readonly forbiddenProps: ReadonlySet<string> | undefined
}): void {
  const { ctx, prop, line, srcName, forbiddenProps } = options
  if (prop.type === 'RestElement') {
    if (forbiddenProps !== undefined && srcName !== undefined) {
      ctx.violations.push(
        `${ctx.file}:${line}: forbidden rest destructuring of "${srcName}" in Tier-0 kernel`,
      )
    }
    return
  }
  if (prop.type !== 'Property') {
    return
  }
  const keyName = extractPatternPropertyKeyName(prop)
  if (keyName !== undefined && ctx.forbiddenProperties.has(keyName)) {
    ctx.violations.push(
      `${ctx.file}:${line}: forbidden destructuring of ".${keyName}" in Tier-0 kernel`,
    )
  }
  if (forbiddenProps === undefined || srcName === undefined) {
    return
  }
  if (keyName === undefined) {
    ctx.violations.push(
      `${ctx.file}:${line}: forbidden dynamic destructuring of "${srcName}" in Tier-0 kernel`,
    )
  } else if (forbiddenProps.has(keyName)) {
    ctx.violations.push(
      `${ctx.file}:${line}: forbidden destructuring of "${srcName}.${keyName}" in Tier-0 kernel`,
    )
  }
}

function checkObjectPatternPurity(
  ctx: PurityWalkerContext,
  pattern: EstreeNode,
  sourceExpr: EstreeNode | undefined,
): void {
  if (pattern.type !== 'ObjectPattern' || !Array.isArray(pattern.properties)) {
    return
  }
  const line = lineOfOffset(ctx.sourceText, pattern.start ?? 0)
  const unwrappedSource = sourceExpr !== undefined ? unwrapExpression(sourceExpr) : undefined
  const srcName = readIdentifierName(unwrappedSource)
  const forbiddenProps =
    srcName !== undefined && resolveBindingScope(ctx.scopes, srcName) === 'global'
      ? ctx.forbiddenByObject.get(srcName)
      : undefined
  for (const prop of pattern.properties) {
    if (isEstreeNode(prop)) {
      checkSinglePatternPropertyPurity({ ctx, prop, line, srcName, forbiddenProps })
    }
  }
}

function checkModuleMutationTarget(
  ctx: PurityWalkerContext,
  target: EstreeNode,
  line: number,
): void {
  const unwrapped = unwrapExpression(target)
  const name = readIdentifierName(unwrapped)
  if (name !== undefined && resolveBindingScope(ctx.scopes, name) === 'module') {
    ctx.violations.push(
      `${ctx.file}:${line}: forbidden mutation of module-level binding "${name}" in Tier-0 kernel`,
    )
    return
  }
  if (unwrapped.type === 'MemberExpression' && isEstreeNode(unwrapped.object)) {
    checkModuleMutationTarget(ctx, unwrapped.object, line)
  }
}

function checkModuleCollectionMutationCall(ctx: PurityWalkerContext, node: EstreeNode): void {
  if (node.type !== 'CallExpression' || !isEstreeNode(node.callee)) {
    return
  }
  const callee = unwrapExpression(node.callee)
  if (
    callee.type !== 'MemberExpression' ||
    !isEstreeNode(callee.object) ||
    !isEstreeNode(callee.property)
  ) {
    return
  }
  const method =
    callee.computed === true
      ? staticStringValue(callee.property)
      : readIdentifierName(callee.property)
  if (method === undefined || !MUTATING_COLLECTION_METHODS.has(method)) {
    return
  }
  const objName = readIdentifierName(unwrapExpression(callee.object))
  if (objName !== undefined && resolveBindingScope(ctx.scopes, objName) === 'module') {
    const line = lineOfOffset(ctx.sourceText, node.start ?? 0)
    ctx.violations.push(
      `${ctx.file}:${line}: forbidden in-place mutation "${objName}.${method}(...)" of module-level binding in Tier-0 kernel`,
    )
  }
}

const MODULE_REFERENCE_ACCESSORS = new Set(['get', 'at', 'find', 'findLast'])
const MUTATING_OBJECT_STATICS = new Set([
  'assign',
  'defineProperty',
  'defineProperties',
  'setPrototypeOf',
])

function readMemberMethodName(callee: EstreeNode): string | undefined {
  if (callee.type !== 'MemberExpression' || !isEstreeNode(callee.property)) {
    return undefined
  }
  return callee.computed === true
    ? staticStringValue(callee.property)
    : readIdentifierName(callee.property)
}

// Follows member accesses and reference-returning accessor calls (`MOD.a`, `MOD.get(k)`) back to
// a module-scoped root so nested module collections cannot be mutated in place.
function readModuleRootName(ctx: PurityWalkerContext, node: EstreeNode): string | undefined {
  const unwrapped = unwrapExpression(node)
  const name = readIdentifierName(unwrapped)
  if (name !== undefined) {
    return resolveBindingScope(ctx.scopes, name) === 'module' ? name : undefined
  }
  if (unwrapped.type === 'MemberExpression' && isEstreeNode(unwrapped.object)) {
    return readModuleRootName(ctx, unwrapped.object)
  }
  if (unwrapped.type !== 'CallExpression' || !isEstreeNode(unwrapped.callee)) {
    return undefined
  }
  const callee = unwrapExpression(unwrapped.callee)
  const method = readMemberMethodName(callee)
  return method !== undefined &&
    MODULE_REFERENCE_ACCESSORS.has(method) &&
    isEstreeNode(callee.object)
    ? readModuleRootName(ctx, callee.object)
    : undefined
}

function readCallMember(
  node: EstreeNode,
): { readonly object: EstreeNode; readonly method: string } | undefined {
  if (node.type !== 'CallExpression' || !isEstreeNode(node.callee)) {
    return undefined
  }
  const callee = unwrapExpression(node.callee)
  const method = readMemberMethodName(callee)
  return method !== undefined && isEstreeNode(callee.object)
    ? { object: callee.object, method }
    : undefined
}

function checkObjectStaticMutationCall(ctx: PurityWalkerContext, node: EstreeNode): void {
  const call = readCallMember(node)
  if (
    call === undefined ||
    !MUTATING_OBJECT_STATICS.has(call.method) ||
    readIdentifierName(unwrapExpression(call.object)) !== 'Object' ||
    resolveBindingScope(ctx.scopes, 'Object') !== 'global'
  ) {
    return
  }
  const args: unknown = node.arguments
  const target: unknown = Array.isArray(args) ? args[0] : undefined
  const root = isEstreeNode(target) ? readModuleRootName(ctx, target) : undefined
  if (root !== undefined) {
    const line = lineOfOffset(ctx.sourceText, node.start ?? 0)
    ctx.violations.push(
      `${ctx.file}:${line}: forbidden in-place mutation of module-level binding "${root}" via Object.${call.method}(...) in Tier-0 kernel`,
    )
  }
}

function checkNestedModuleMutationCall(ctx: PurityWalkerContext, node: EstreeNode): void {
  const call = readCallMember(node)
  // Direct `MOD.push(...)` calls are reported by checkModuleCollectionMutationCall.
  if (
    call === undefined ||
    !MUTATING_COLLECTION_METHODS.has(call.method) ||
    readIdentifierName(unwrapExpression(call.object)) !== undefined
  ) {
    return
  }
  const root = readModuleRootName(ctx, call.object)
  if (root !== undefined) {
    const line = lineOfOffset(ctx.sourceText, node.start ?? 0)
    ctx.violations.push(
      `${ctx.file}:${line}: forbidden nested in-place mutation of module-level binding "${root}" via .${call.method}(...) in Tier-0 kernel`,
    )
  }
}

function checkModuleDeleteMutation(ctx: PurityWalkerContext, node: EstreeNode): void {
  if (
    node.type === 'UnaryExpression' &&
    node.operator === 'delete' &&
    isEstreeNode(node.argument)
  ) {
    checkModuleMutationTarget(ctx, node.argument, lineOfOffset(ctx.sourceText, node.start ?? 0))
  }
}

function isDirectObjectPatternSource(
  effectiveParent: EstreeNode | undefined,
  effectiveKey: string,
): boolean {
  if (effectiveParent === undefined) {
    return false
  }
  if (
    effectiveParent.type === 'VariableDeclarator' &&
    effectiveKey === 'init' &&
    isEstreeNode(effectiveParent.id) &&
    effectiveParent.id.type === 'ObjectPattern'
  ) {
    return true
  }
  return (
    (effectiveParent.type === 'AssignmentExpression' ||
      effectiveParent.type === 'AssignmentPattern') &&
    effectiveKey === 'right' &&
    isEstreeNode(effectiveParent.left) &&
    effectiveParent.left.type === 'ObjectPattern'
  )
}

function checkUnboundIdentifier(
  ctx: PurityWalkerContext,
  node: EstreeNode,
  effectiveParent: EstreeNode | undefined,
  effectiveKey: string,
): void {
  const name = readIdentifierName(node)
  if (name === undefined) {
    return
  }
  if (resolveBindingScope(ctx.scopes, name) !== 'global') {
    return
  }
  const line = lineOfOffset(ctx.sourceText, node.start ?? 0)
  if (!ctx.allowedGlobals.has(name)) {
    ctx.violations.push(
      `${ctx.file}:${line}: forbidden ambient global "${name}" in Tier-0 kernel (not in purityRules.allowedGlobals)`,
    )
    return
  }
  if (
    ctx.forbiddenByObject.has(name) &&
    !(effectiveParent?.type === 'MemberExpression' && effectiveKey === 'object') &&
    !isDirectObjectPatternSource(effectiveParent, effectiveKey)
  ) {
    ctx.violations.push(
      `${ctx.file}:${line}: forbidden aliasing or value reference to "${name}" in Tier-0 kernel`,
    )
  }
}

const NON_VALUE_KEY_PROP_PARENTS = new Set(['Property', 'MethodDefinition', 'PropertyDefinition'])
const NON_VALUE_FIXED_KEYS: Readonly<Record<string, string>> = {
  LabeledStatement: 'label',
  BreakStatement: 'label',
  ContinueStatement: 'label',
  FunctionDeclaration: 'id',
  FunctionExpression: 'id',
  ClassDeclaration: 'id',
  ClassExpression: 'id',
  TSEnumDeclaration: 'id',
  TSEnumMember: 'id',
  VariableDeclarator: 'id',
  ExportSpecifier: 'exported',
}
const NON_VALUE_IMPORT_SPEC_PARENTS = new Set([
  'ImportSpecifier',
  'ImportDefaultSpecifier',
  'ImportNamespaceSpecifier',
])

function isNonValuePosition(parent: EstreeNode | undefined, parentKey: string): boolean {
  if (parent === undefined) {
    return false
  }
  if (parent.type === 'TSEnumMember' && parentKey === 'initializer') {
    return false
  }
  if (TS_EXPRESSION_WRAPPERS.has(parent.type)) {
    return parentKey !== 'expression'
  }
  if (parent.type.startsWith('TS')) {
    return true
  }
  if (parent.type === 'MemberExpression' && parentKey === 'property') {
    return parent.computed !== true
  }
  if (NON_VALUE_KEY_PROP_PARENTS.has(parent.type) && parentKey === 'key') {
    return parent.computed !== true
  }
  if (NON_VALUE_IMPORT_SPEC_PARENTS.has(parent.type)) {
    return parentKey === 'local' || parentKey === 'imported'
  }
  return NON_VALUE_FIXED_KEYS[parent.type] === parentKey
}

type PurityNodeVisitor = (
  node: EstreeNode,
  parent: EstreeNode | undefined,
  parentKey: string,
  effectiveParent: EstreeNode | undefined,
  effectiveKey: string,
) => void

function visitObjectPatternDefaults(pattern: EstreeNode, visitNode: PurityNodeVisitor): void {
  const props = Array.isArray(pattern.properties) ? pattern.properties : []
  for (const prop of props) {
    if (!isEstreeNode(prop)) {
      continue
    }
    if (prop.type === 'RestElement' && isEstreeNode(prop.argument)) {
      visitPatternDefaultsAndComputedKeys(prop.argument, visitNode)
    } else if (prop.type === 'Property') {
      if (prop.computed === true && isEstreeNode(prop.key)) {
        visitNode(prop.key, prop, 'key', prop, 'key')
      }
      if (isEstreeNode(prop.value)) {
        visitPatternDefaultsAndComputedKeys(prop.value, visitNode)
      }
    }
  }
}

function visitArrayPatternDefaults(pattern: EstreeNode, visitNode: PurityNodeVisitor): void {
  const elements = Array.isArray(pattern.elements) ? pattern.elements : []
  for (const el of elements) {
    if (isEstreeNode(el)) {
      visitPatternDefaultsAndComputedKeys(el, visitNode)
    }
  }
}

function visitPatternDefaultsAndComputedKeys(
  pattern: EstreeNode,
  visitNode: PurityNodeVisitor,
): void {
  switch (pattern.type) {
    case 'AssignmentPattern':
      if (isEstreeNode(pattern.left)) {
        visitPatternDefaultsAndComputedKeys(pattern.left, visitNode)
      }
      if (isEstreeNode(pattern.right)) {
        visitNode(pattern.right, pattern, 'right', pattern, 'right')
      }
      return
    case 'RestElement':
      if (isEstreeNode(pattern.argument)) {
        visitPatternDefaultsAndComputedKeys(pattern.argument, visitNode)
      }
      return
    case 'TSParameterProperty':
      if (isEstreeNode(pattern.parameter)) {
        visitPatternDefaultsAndComputedKeys(pattern.parameter, visitNode)
      }
      return
    case 'ArrayPattern':
      visitArrayPatternDefaults(pattern, visitNode)
      return
    case 'ObjectPattern':
      visitObjectPatternDefaults(pattern, visitNode)
      return
    default:
      return
  }
}

function checkModuleTopLevelImmutability(ctx: PurityWalkerContext, program: EstreeNode): void {
  for (const stmt of programBody(program)) {
    const decl =
      stmt.type === 'ExportNamedDeclaration' && isEstreeNode(stmt.declaration)
        ? stmt.declaration
        : stmt
    if (decl.type === 'VariableDeclaration' && decl.kind !== 'const') {
      const line = lineOfOffset(ctx.sourceText, decl.start ?? 0)
      ctx.violations.push(
        `${ctx.file}:${line}: forbidden mutable module-level "${String(decl.kind)}" binding in Tier-0 kernel (use immutable const)`,
      )
    }
  }
}

function shouldSkipChildNode(parent: EstreeNode, key: string, child: EstreeNode): boolean {
  if (TYPE_ONLY_CHILD_KEYS.has(key) || TYPE_ONLY_NODE_TYPES.has(child.type)) {
    return true
  }
  return TS_EXPRESSION_WRAPPERS.has(parent.type) && key !== 'expression'
}

function pushScope(ctx: PurityWalkerContext, frame: ScopeFrame, fn: () => void): void {
  ctx.scopes.push(frame)
  try {
    fn()
  } finally {
    ctx.scopes.pop()
  }
}

function visitFunctionLike(
  ctx: PurityWalkerContext,
  node: EstreeNode,
  allowThis: boolean,
  visitNode: (
    child: EstreeNode,
    parent: EstreeNode | undefined,
    parentKey: string,
    effectiveParent: EstreeNode | undefined,
    effectiveKey: string,
  ) => void,
): void {
  const bindings = new Set<string>()
  const fnName = readIdentifierName(node.id)
  if (fnName !== undefined) {
    bindings.add(fnName)
  }
  const params = Array.isArray(node.params) ? node.params : []
  for (const param of params) {
    collectPatternBindingNames(param, bindings)
  }
  if (isEstreeNode(node.body) && node.body.type === 'BlockStatement') {
    collectListBindings(node.body.body, bindings)
  }
  pushScope(ctx, { kind: 'function', bindings, allowThis }, () => {
    for (const param of params) {
      if (isEstreeNode(param)) {
        checkObjectPatternPurity(ctx, param, undefined)
        visitPatternDefaultsAndComputedKeys(param, visitNode)
      }
    }
    if (isEstreeNode(node.body)) {
      visitNode(node.body, node, 'body', node, 'body')
    }
  })
}

function visitClassLike(
  ctx: PurityWalkerContext,
  node: EstreeNode,
  visitNode: (
    child: EstreeNode,
    parent: EstreeNode | undefined,
    parentKey: string,
    effectiveParent: EstreeNode | undefined,
    effectiveKey: string,
  ) => void,
): void {
  const errorSubclass = isErrorSubclass(node)
  if (isEstreeNode(node.superClass)) {
    visitNode(node.superClass, node, 'superClass', node, 'superClass')
  }
  const bindings = new Set<string>()
  const className = readIdentifierName(node.id)
  if (className !== undefined) {
    bindings.add(className)
  }
  const bodyNode = isEstreeNode(node.body) ? node.body : undefined
  const members = bodyNode !== undefined && Array.isArray(bodyNode.body) ? bodyNode.body : []
  pushScope(ctx, { kind: 'block', bindings, allowThis: false }, () => {
    for (const member of members) {
      if (!isEstreeNode(member)) {
        continue
      }
      if (member.computed === true && isEstreeNode(member.key)) {
        visitNode(member.key, member, 'key', member, 'key')
      }
      if (member.type === 'MethodDefinition' && isEstreeNode(member.value)) {
        const allowThis = errorSubclass && member.kind === 'constructor'
        visitFunctionLike(ctx, member.value, allowThis, visitNode)
      } else if (member.type === 'PropertyDefinition' && isEstreeNode(member.value)) {
        visitNode(member.value, member, 'value', member, 'value')
      }
    }
  })
}

function isTypeOnlyModuleStatement(node: EstreeNode): boolean {
  if (node.type === 'ImportDeclaration') {
    return isTypeOnlyImportDeclaration(node)
  }
  if (node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') {
    return isTypeOnlyExportDeclaration(node)
  }
  return false
}

const MODULE_SOURCE_STATEMENT_TYPES = new Set([
  'ImportDeclaration',
  'ExportNamedDeclaration',
  'ExportAllDeclaration',
  'TSImportEqualsDeclaration',
])

const FORBIDDEN_SYNTAX_MESSAGES: Readonly<Record<string, string>> = {
  ImportExpression: 'forbidden dynamic import() in Tier-0 kernel',
  WithStatement: 'forbidden with statement in Tier-0 kernel',
  MetaProperty: 'forbidden meta property in Tier-0 kernel',
}

function checkSpecialSyntaxViolation(ctx: PurityWalkerContext, node: EstreeNode): boolean {
  const moduleSpec = extractAnyModuleSourceSpecifier(node)
  if (moduleSpec !== undefined) {
    checkImportSpecifierViolation(
      ctx.file,
      ctx.sourceText,
      moduleSpec,
      node.start ?? 0,
      ctx.rules.forbiddenImportPrefixes,
      ctx.violations,
    )
    if (MODULE_SOURCE_STATEMENT_TYPES.has(node.type)) {
      return true
    }
  }
  if (isTypeOnlyModuleStatement(node)) {
    return true
  }
  const line = lineOfOffset(ctx.sourceText, node.start ?? 0)
  const syntaxMsg = FORBIDDEN_SYNTAX_MESSAGES[node.type]
  if (syntaxMsg !== undefined) {
    ctx.violations.push(`${ctx.file}:${line}: ${syntaxMsg}`)
  } else if (node.type === 'ThisExpression' && !isThisAllowedHere(ctx.scopes)) {
    ctx.violations.push(
      `${ctx.file}:${line}: forbidden ambient "this" in Tier-0 kernel (only allowed in Error subclass constructors)`,
    )
  }
  return false
}

const FUNCTION_NODE_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
])
const LOOP_SCOPE_NODE_TYPES = new Set(['ForStatement', 'ForInStatement', 'ForOfStatement'])

function checkAssignmentOrUpdatePurity(ctx: PurityWalkerContext, node: EstreeNode): void {
  const line = lineOfOffset(ctx.sourceText, node.start ?? 0)
  if (node.type === 'AssignmentExpression' && isEstreeNode(node.left)) {
    checkModuleMutationTarget(ctx, node.left, line)
    if (isEstreeNode(node.right)) {
      checkObjectPatternPurity(ctx, node.left, node.right)
    }
    return
  }
  if (node.type === 'UpdateExpression' && isEstreeNode(node.argument)) {
    checkModuleMutationTarget(ctx, node.argument, line)
  }
}

function checkNodeExpressionsPurity(options: {
  readonly ctx: PurityWalkerContext
  readonly node: EstreeNode
  readonly parent: EstreeNode | undefined
  readonly parentKey: string
  readonly effectiveParent: EstreeNode | undefined
  readonly effectiveKey: string
  readonly visitNode: PurityNodeVisitor
}): void {
  const { ctx, node, parent, parentKey, effectiveParent, effectiveKey, visitNode } = options
  checkModuleDeleteMutation(ctx, node)
  if (node.type === 'MemberExpression') {
    checkMemberExpressionPurity(ctx, node)
  } else if (node.type === 'CallExpression') {
    checkModuleCollectionMutationCall(ctx, node)
    checkNestedModuleMutationCall(ctx, node)
    checkObjectStaticMutationCall(ctx, node)
  } else if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') {
    checkAssignmentOrUpdatePurity(ctx, node)
  } else if (node.type === 'VariableDeclarator' && isEstreeNode(node.id)) {
    checkObjectPatternPurity(ctx, node.id, isEstreeNode(node.init) ? node.init : undefined)
    visitPatternDefaultsAndComputedKeys(node.id, visitNode)
  } else if (node.type === 'Identifier' && !isNonValuePosition(parent, parentKey)) {
    checkUnboundIdentifier(ctx, node, effectiveParent, effectiveKey)
  }
}

function collectScopedBlockBindings(
  node: EstreeNode,
  parent: EstreeNode | undefined,
): Set<string> | undefined {
  if (node.type === 'BlockStatement' && !FUNCTION_NODE_TYPES.has(parent?.type ?? '')) {
    const bindings = new Set<string>()
    collectListBindings(node.body, bindings)
    return bindings
  }
  if (LOOP_SCOPE_NODE_TYPES.has(node.type)) {
    const bindings = new Set<string>()
    const initNode = node.type === 'ForStatement' ? node.init : node.left
    if (isEstreeNode(initNode)) {
      collectStatementBindings(initNode, bindings)
    }
    return bindings
  }
  if (node.type === 'SwitchStatement') {
    const bindings = new Set<string>()
    const cases = Array.isArray(node.cases) ? node.cases : []
    for (const switchCase of cases) {
      if (isEstreeNode(switchCase)) {
        collectListBindings(switchCase.consequent, bindings)
      }
    }
    return bindings
  }
  return undefined
}

function visitScopedStatement(options: {
  readonly ctx: PurityWalkerContext
  readonly node: EstreeNode
  readonly parent: EstreeNode | undefined
  readonly effectiveParent: EstreeNode | undefined
  readonly effectiveKey: string
  readonly visitNode: PurityNodeVisitor
  readonly visitChildren: (n: EstreeNode, effParent: EstreeNode | undefined, effKey: string) => void
}): boolean {
  const { ctx, node, parent, effectiveParent, effectiveKey, visitNode, visitChildren } = options
  if (FUNCTION_NODE_TYPES.has(node.type)) {
    visitFunctionLike(ctx, node, false, visitNode)
    return true
  }
  if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
    visitClassLike(ctx, node, visitNode)
    return true
  }
  if (node.type === 'CatchClause') {
    const bindings = new Set<string>()
    collectPatternBindingNames(node.param, bindings)
    pushScope(ctx, { kind: 'block', bindings, allowThis: false }, () => {
      if (isEstreeNode(node.param)) {
        visitPatternDefaultsAndComputedKeys(node.param, visitNode)
      }
      if (isEstreeNode(node.body)) {
        visitNode(node.body, node, 'body', node, 'body')
      }
    })
    return true
  }
  const blockBindings = collectScopedBlockBindings(node, parent)
  if (blockBindings !== undefined) {
    pushScope(ctx, { kind: 'block', bindings: blockBindings, allowThis: false }, () =>
      visitChildren(node, effectiveParent, effectiveKey),
    )
    return true
  }
  return false
}

function checkProgramPurityAst(
  file: string,
  sourceText: string,
  program: EstreeNode,
  rules: Tier0PurityRules,
): readonly string[] {
  const moduleBindings = new Set<string>()
  collectListBindings(program.body, moduleBindings)
  const ctx: PurityWalkerContext = {
    file,
    sourceText,
    rules,
    allowedGlobals: new Set(rules.allowedGlobals),
    forbiddenByObject: indexForbiddenMembers(rules.forbiddenMemberCalls),
    forbiddenProperties: new Set(rules.forbiddenPropertyAccesses),
    scopes: [{ kind: 'module', bindings: moduleBindings, allowThis: false }],
    moduleBindings,
    violations: [],
  }
  checkModuleTopLevelImmutability(ctx, program)

  const visitChildren = (
    node: EstreeNode,
    effectiveParent: EstreeNode | undefined,
    effectiveKey: string,
  ): void => {
    const isWrapper = TS_EXPRESSION_WRAPPERS.has(node.type)
    for (const [key, value] of Object.entries(node)) {
      if (SKIPPED_WALK_KEYS.has(key) || (node.type === 'VariableDeclarator' && key === 'id')) {
        continue
      }
      const passThrough = isWrapper && key === 'expression'
      const nextEffParent = passThrough ? effectiveParent : node
      const nextEffKey = passThrough ? effectiveKey : key
      const items = Array.isArray(value) ? value : [value]
      for (const item of items) {
        if (isEstreeNode(item) && !shouldSkipChildNode(node, key, item)) {
          visitNode(item, node, key, nextEffParent, nextEffKey)
        }
      }
    }
  }

  const visitNode: PurityNodeVisitor = (node, parent, parentKey, effectiveParent, effectiveKey) => {
    if (checkSpecialSyntaxViolation(ctx, node)) {
      return
    }
    checkNodeExpressionsPurity({
      ctx,
      node,
      parent,
      parentKey,
      effectiveParent,
      effectiveKey,
      visitNode,
    })
    if (
      visitScopedStatement({
        ctx,
        node,
        parent,
        effectiveParent,
        effectiveKey,
        visitNode,
        visitChildren,
      })
    ) {
      return
    }
    visitChildren(node, effectiveParent, effectiveKey)
  }

  visitChildren(program, undefined, '')
  return ctx.violations
}

export function checkKernelSourceAst(
  file: string,
  sourceText: string,
  rules: Tier0PurityRules,
): readonly string[] {
  const parsed = parseModuleAst(file, sourceText)
  if (parsed.program === undefined) {
    return [`${file}: Oxc parse failed (${parsed.errors[0] ?? 'syntax error'})`]
  }
  return checkProgramPurityAst(file, sourceText, parsed.program, rules)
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
  if (kernel.tests.length === 0) {
    violations.push(`${kernel.file}: Tier-0 kernel must declare at least one owning test file`)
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

function checkKernelClosurePurity(
  kernelFile: string,
  closure: ValueClosureResult,
  graph: ValueDependencyGraph,
  rules: Tier0PurityRules,
): readonly string[] {
  const violations: string[] = []
  for (const missing of closure.missingFiles) {
    violations.push(`${kernelFile}: missing module "${missing}" in transitive value closure`)
  }
  for (const err of closure.parseErrors) {
    violations.push(`${kernelFile} (via ${err.file}): Oxc parse failed (${err.message})`)
  }
  for (const edge of closure.unresolved) {
    const prefix =
      edge.fromFile === kernelFile ? kernelFile : `${kernelFile} (via ${edge.fromFile})`
    violations.push(
      `${prefix}:${edge.line}: unresolved ${edge.kind} value import "${edge.specifier}" in Tier-0 closure`,
    )
  }
  for (const memberFile of closure.files) {
    const mod = graph.getModule(memberFile)
    if (mod?.program === undefined) {
      continue
    }
    for (const issue of checkProgramPurityAst(memberFile, mod.sourceText, mod.program, rules)) {
      violations.push(
        memberFile === kernelFile ? issue : `${kernelFile} (via ${memberFile}): ${issue}`,
      )
    }
  }
  return violations
}

/**
 * Verifies transitive scope-aware allowlist AST purity, closed value-dependency resolution (zero
 * unresolved import edges), and per-package test-mapping integrity for every Tier-0 kernel in
 * `docs/verifiability/tier0-manifest.json`.
 */
export function checkTier0Purity(
  rootDir = resolve('.'),
  graph = createValueDependencyGraph(rootDir),
): readonly string[] {
  const manifest = loadTier0Manifest(rootDir)
  const violations: string[] = []
  const seenIds = new Set<string>()
  for (const kernel of manifest.kernels) {
    if (typeof kernel.id !== 'string' || kernel.id.trim() === '') {
      violations.push(`${kernel.file}: Tier-0 kernel must declare a non-empty stable id`)
    } else if (seenIds.has(kernel.id)) {
      violations.push(`${kernel.file}: duplicate Tier-0 kernel id "${kernel.id}"`)
    } else {
      seenIds.add(kernel.id)
    }
    if (!existsSync(resolve(rootDir, kernel.file))) {
      violations.push(`${kernel.file}: Tier-0 kernel file is missing`)
      continue
    }
    violations.push(...checkKernelTestsOwnership(kernel, rootDir))
    violations.push(
      ...checkKernelClosurePurity(
        kernel.file,
        graph.getValueClosure(kernel.file),
        graph,
        manifest.purityRules,
      ),
    )
  }
  return violations
}
