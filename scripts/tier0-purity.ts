import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { builtinModules, isBuiltin } from 'node:module'
import { dirname, posix, relative, resolve } from 'node:path'
import { parseSync } from 'oxc-parser'

// Native Oxc AST purity & verifiability gate for Tier-0 decision kernels.
// Builds a single parsed value-dependency graph shared across AST purity checks, diff-driven
// `--changed` kernel selection, and mutation cache invalidation. Verifies every kernel pinned in
// `docs/verifiability/tier0-manifest.json` AND its entire transitive value-import closure stay
// strictly pure (zero IO, DOM, network, storage, UI, clock, randomness, dynamic import, unresolved
// import edges, bare/prefixed Node built-ins, or ambient global host access) and enforces strict
// per-package test ownership (no cross-package kill credit for public `@tamesystems/*` kernels).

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

interface EstreeNode {
  readonly type: string
  readonly start?: number
  readonly end?: number
  readonly [key: string]: unknown
}

const NODE_BUILTIN_ROOTS = new Set(
  builtinModules.map((mod) => (mod.startsWith('node:') ? mod.slice('node:'.length) : mod)),
)

const TS_EXPRESSION_WRAPPERS = new Set([
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression',
  'ChainExpression',
])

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

const DECL_PARENT_TYPES = new Set(['FunctionDeclaration', 'ImportSpecifier', 'ExportSpecifier'])
const DECL_KEYS = new Set(['id', 'local', 'imported'])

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

function unwrapExpression(node: EstreeNode): EstreeNode {
  let current = node
  while (TS_EXPRESSION_WRAPPERS.has(current.type) && isEstreeNode(current.expression)) {
    current = current.expression
  }
  return current
}

function isNodeBuiltinSpecifier(specifier: string): boolean {
  if (specifier.startsWith('node:') || isBuiltin(specifier)) {
    return true
  }
  const root = specifier.split('/')[0] ?? ''
  return NODE_BUILTIN_ROOTS.has(root)
}

function isNonValueIdentifierPosition(parent: EstreeNode | undefined, key: string): boolean {
  if (parent === undefined) {
    return false
  }
  if (TS_EXPRESSION_WRAPPERS.has(parent.type)) {
    return key !== 'expression'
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

function shouldSkipChildTraversal(parent: EstreeNode, key: string, child: EstreeNode): boolean {
  if (TYPE_ONLY_CHILD_KEYS.has(key) || TYPE_ONLY_NODE_TYPES.has(child.type)) {
    return true
  }
  if (TS_EXPRESSION_WRAPPERS.has(parent.type) && key !== 'expression') {
    return true
  }
  return false
}

const SKIPPED_WALK_KEYS = new Set(['type', 'start', 'end', ...TYPE_ONLY_CHILD_KEYS])

function isTypeOnlyModuleStatement(node: EstreeNode): boolean {
  if (node.type === 'ImportDeclaration') {
    return isTypeOnlyImportDeclaration(node)
  }
  if (node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') {
    return isTypeOnlyExportDeclaration(node)
  }
  return false
}

type EstreeVisitor = (
  node: EstreeNode,
  parent: EstreeNode | undefined,
  parentKey: string,
  effectiveParent: EstreeNode | undefined,
  effectiveKey: string,
) => void

function visitChildValue(
  node: EstreeNode,
  key: string,
  value: unknown,
  nextEffParent: EstreeNode | undefined,
  nextEffKey: string,
  visitor: EstreeVisitor,
): void {
  const items = Array.isArray(value) ? value : [value]
  for (const item of items) {
    if (isEstreeNode(item) && !shouldSkipChildTraversal(node, key, item)) {
      walkValueEstree(item, node, key, nextEffParent, nextEffKey, visitor)
    }
  }
}

function walkValueEstree(
  node: EstreeNode,
  parent: EstreeNode | undefined,
  parentKey: string,
  effectiveParent: EstreeNode | undefined,
  effectiveKey: string,
  visitor: EstreeVisitor,
): void {
  visitor(node, parent, parentKey, effectiveParent, effectiveKey)
  if (isTypeOnlyModuleStatement(node)) {
    return
  }
  const isWrapper = TS_EXPRESSION_WRAPPERS.has(node.type)
  for (const [key, value] of Object.entries(node)) {
    if (SKIPPED_WALK_KEYS.has(key)) {
      continue
    }
    const passThrough = isWrapper && key === 'expression'
    visitChildValue(
      node,
      key,
      value,
      passThrough ? effectiveParent : node,
      passThrough ? effectiveKey : key,
      visitor,
    )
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
  const body = Array.isArray(program.body) ? program.body : []
  const edges: ValueImportEdge[] = []
  for (const stmt of body) {
    if (!isEstreeNode(stmt)) {
      continue
    }
    const specifier = extractRuntimeModuleSpecifier(stmt)
    if (specifier !== undefined) {
      edges.push({ specifier, line: lineOfOffset(sourceText, stmt.start ?? 0) })
    }
  }
  return edges
}

/** Extracts direct runtime (non-`type`-only) import/re-export specifiers via Oxc AST. */
export function extractValueImportSpecifiers(file: string, sourceText: string): readonly string[] {
  const parsed = parseSync(file, sourceText)
  if (parsed.errors.length > 0) {
    return []
  }
  return extractValueImportEdgesFromProgram(
    parsed.program as unknown as EstreeNode,
    sourceText,
  ).map((edge) => edge.specifier)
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
    const parsed = parseSync(normalized, sourceText)
    const parseErrors = parsed.errors.map((err) => err.message)
    const program = parseErrors.length === 0 ? (parsed.program as unknown as EstreeNode) : undefined
    const valueImports =
      program !== undefined ? extractValueImportEdgesFromProgram(program, sourceText) : []
    const entry: ParsedWorkspaceModule = {
      file: normalized,
      sourceText,
      program,
      parseErrors,
      valueImports,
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
      files: [...visited].sort((a, b) => a.localeCompare(b)),
      unresolved,
      parseErrors,
      missingFiles: [...new Set(missingFiles)].sort((a, b) => a.localeCompare(b)),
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

function staticTemplateStringValue(node: EstreeNode): string | undefined {
  if (node.type !== 'TemplateLiteral' || !Array.isArray(node.expressions)) {
    return undefined
  }
  if (node.expressions.length !== 0 || !Array.isArray(node.quasis) || node.quasis.length !== 1) {
    return undefined
  }
  const quasi: unknown = node.quasis[0]
  if (!isEstreeNode(quasi) || typeof quasi.value !== 'object' || quasi.value === null) {
    return undefined
  }
  const val = quasi.value as { readonly cooked?: unknown; readonly raw?: unknown }
  if (typeof val.cooked === 'string') {
    return val.cooked
  }
  return typeof val.raw === 'string' ? val.raw : undefined
}

function staticStringValue(node: EstreeNode): string | undefined {
  const unwrapped = unwrapExpression(node)
  if (unwrapped.type === 'Literal' && typeof unwrapped.value === 'string') {
    return unwrapped.value
  }
  return staticTemplateStringValue(unwrapped)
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

function resolveForbiddenObject(
  expr: EstreeNode,
  forbiddenByObject: ReadonlyMap<string, ReadonlySet<string>>,
): { readonly name: string; readonly forbiddenProps: ReadonlySet<string> } | undefined {
  const unwrapped = unwrapExpression(expr)
  if (unwrapped.type !== 'Identifier' || typeof unwrapped.name !== 'string') {
    return undefined
  }
  const forbiddenProps = forbiddenByObject.get(unwrapped.name)
  return forbiddenProps === undefined ? undefined : { name: unwrapped.name, forbiddenProps }
}

function checkMemberViolation(
  file: string,
  sourceText: string,
  node: EstreeNode,
  forbiddenByObject: ReadonlyMap<string, ReadonlySet<string>>,
  violations: string[],
): void {
  if (!isEstreeNode(node.object) || !isEstreeNode(node.property)) {
    return
  }
  const target = resolveForbiddenObject(node.object, forbiddenByObject)
  if (target === undefined) {
    return
  }
  const line = lineOfOffset(sourceText, node.start ?? 0)
  if (node.computed !== true) {
    if (
      node.property.type === 'Identifier' &&
      typeof node.property.name === 'string' &&
      target.forbiddenProps.has(node.property.name)
    ) {
      violations.push(
        `${file}:${line}: forbidden non-deterministic call "${target.name}.${node.property.name}"`,
      )
    }
    return
  }
  const staticProp = staticStringValue(node.property)
  if (staticProp === undefined) {
    violations.push(
      `${file}:${line}: forbidden dynamic computed member access on "${target.name}" in Tier-0 kernel`,
    )
  } else if (target.forbiddenProps.has(staticProp)) {
    violations.push(
      `${file}:${line}: forbidden non-deterministic computed access "${target.name}['${staticProp}']"`,
    )
  }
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

function checkObjectPatternProperty(
  file: string,
  line: number,
  objName: string,
  prop: EstreeNode,
  forbiddenProps: ReadonlySet<string>,
  violations: string[],
): void {
  if (prop.type === 'RestElement') {
    violations.push(
      `${file}:${line}: forbidden rest destructuring of "${objName}" in Tier-0 kernel`,
    )
    return
  }
  if (prop.type !== 'Property') {
    return
  }
  const keyName = extractPatternPropertyKeyName(prop)
  if (keyName === undefined) {
    violations.push(
      `${file}:${line}: forbidden dynamic destructuring of "${objName}" in Tier-0 kernel`,
    )
  } else if (forbiddenProps.has(keyName)) {
    violations.push(
      `${file}:${line}: forbidden destructuring of "${objName}.${keyName}" in Tier-0 kernel`,
    )
  }
}

function checkObjectPatternDestructuring(
  file: string,
  sourceText: string,
  pattern: EstreeNode,
  sourceExpr: EstreeNode,
  forbiddenByObject: ReadonlyMap<string, ReadonlySet<string>>,
  violations: string[],
): void {
  if (pattern.type !== 'ObjectPattern' || !Array.isArray(pattern.properties)) {
    return
  }
  const target = resolveForbiddenObject(sourceExpr, forbiddenByObject)
  if (target === undefined) {
    return
  }
  const line = lineOfOffset(sourceText, pattern.start ?? 0)
  for (const prop of pattern.properties) {
    if (isEstreeNode(prop)) {
      checkObjectPatternProperty(file, line, target.name, prop, target.forbiddenProps, violations)
    }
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

function extractDestructuringPair(
  node: EstreeNode,
): { readonly pattern: EstreeNode; readonly source: EstreeNode } | undefined {
  if (node.type === 'VariableDeclarator' && isEstreeNode(node.id) && isEstreeNode(node.init)) {
    return { pattern: node.id, source: node.init }
  }
  if (
    (node.type === 'AssignmentExpression' || node.type === 'AssignmentPattern') &&
    isEstreeNode(node.left) &&
    isEstreeNode(node.right)
  ) {
    return { pattern: node.left, source: node.right }
  }
  return undefined
}

function checkIdentifierViolation(options: {
  readonly file: string
  readonly sourceText: string
  readonly node: EstreeNode
  readonly parent: EstreeNode | undefined
  readonly parentKey: string
  readonly effectiveParent: EstreeNode | undefined
  readonly effectiveKey: string
  readonly forbiddenGlobals: ReadonlySet<string>
  readonly forbiddenByObject: ReadonlyMap<string, ReadonlySet<string>>
  readonly violations: string[]
}): void {
  const { node, parent, parentKey, effectiveParent, effectiveKey } = options
  if (
    node.type !== 'Identifier' ||
    typeof node.name !== 'string' ||
    isNonValueIdentifierPosition(parent, parentKey)
  ) {
    return
  }
  const line = lineOfOffset(options.sourceText, node.start ?? 0)
  if (options.forbiddenGlobals.has(node.name)) {
    options.violations.push(
      `${options.file}:${line}: forbidden ambient global "${node.name}" in Tier-0 kernel`,
    )
    return
  }
  if (
    options.forbiddenByObject.has(node.name) &&
    !(effectiveParent?.type === 'MemberExpression' && effectiveKey === 'object') &&
    !isDirectObjectPatternSource(effectiveParent, effectiveKey)
  ) {
    options.violations.push(
      `${options.file}:${line}: forbidden aliasing or value reference to "${node.name}" in Tier-0 kernel`,
    )
  }
}

function checkProgramPurityAst(
  file: string,
  sourceText: string,
  program: EstreeNode,
  rules: Tier0Manifest['purityRules'],
): readonly string[] {
  const violations: string[] = []
  const forbiddenGlobals = new Set(rules.forbiddenGlobals)
  const forbiddenByObject = indexForbiddenMembers(rules.forbiddenMemberCalls)

  walkValueEstree(
    program,
    undefined,
    '',
    undefined,
    '',
    (node, parent, parentKey, effectiveParent, effectiveKey) => {
      const moduleSpec = extractAnyModuleSourceSpecifier(node)
      if (moduleSpec !== undefined) {
        checkImportSpecifierViolation(
          file,
          sourceText,
          moduleSpec,
          node.start ?? 0,
          rules.forbiddenImportPrefixes,
          violations,
        )
        return
      }
      if (node.type === 'ImportExpression') {
        const line = lineOfOffset(sourceText, node.start ?? 0)
        violations.push(`${file}:${line}: forbidden dynamic import() in Tier-0 kernel`)
        return
      }
      if (node.type === 'MemberExpression') {
        checkMemberViolation(file, sourceText, node, forbiddenByObject, violations)
        return
      }
      const pair = extractDestructuringPair(node)
      if (pair !== undefined) {
        checkObjectPatternDestructuring(
          file,
          sourceText,
          pair.pattern,
          pair.source,
          forbiddenByObject,
          violations,
        )
        return
      }
      checkIdentifierViolation({
        file,
        sourceText,
        node,
        parent,
        parentKey,
        effectiveParent,
        effectiveKey,
        forbiddenGlobals,
        forbiddenByObject,
        violations,
      })
    },
  )

  return violations
}

export function checkKernelSourceAst(
  file: string,
  sourceText: string,
  rules: Tier0Manifest['purityRules'],
): readonly string[] {
  const parsed = parseSync(file, sourceText)
  if (parsed.errors.length > 0) {
    return [`${file}: Oxc parse failed (${parsed.errors[0]?.message ?? 'syntax error'})`]
  }
  return checkProgramPurityAst(file, sourceText, parsed.program as unknown as EstreeNode, rules)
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

function checkKernelClosurePurity(
  kernelFile: string,
  closure: ValueClosureResult,
  graph: ValueDependencyGraph,
  rules: Tier0Manifest['purityRules'],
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
 * Verifies transitive AST purity, closed value-dependency resolution (zero unresolved import
 * edges), and per-package test-mapping integrity for every Tier-0 kernel in
 * `docs/verifiability/tier0-manifest.json`.
 */
export function checkTier0Purity(
  rootDir = resolve('.'),
  graph = createValueDependencyGraph(rootDir),
): readonly string[] {
  const manifest = loadTier0Manifest(rootDir)
  const violations: string[] = []
  for (const kernel of manifest.kernels) {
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
