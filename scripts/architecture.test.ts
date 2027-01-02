import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, posix, resolve } from 'node:path'

import { describe, expect, it } from 'vite-plus/test'

import {
  darkColor,
  darkTokens,
  dvt,
  elevation,
  highContrastTokens,
  lightColor,
  tokens,
  typeScale,
  zIndex,
} from '../packages/rondo-ui/src/index.ts'
import { resolveTokens as resolveNativeTokens } from '../packages/rondo-ui-native/src/kento-tokens.ts'
import { buildNativePalette } from '../packages/rondo-ui-native/src/theme.tsx'
import {
  computeRatePct,
  enumerateAstMutants,
  type KernelRatchetSummary,
  type RatchetBaselineFile,
} from './ast-mutate.ts'
import {
  collectAllCalledNamesInAst,
  collectCallNamesInAst,
  collectDeclaredExportNames,
  collectDeclaredNamesInAst,
  collectProgramValueImports,
  compareCodePoints,
  exportedSymbolSpans,
  extractCalledName,
  findInterfacePropOptional,
  findNamedFunctionDecl,
  hasMatchingAstNode,
  isEstreeNode,
  lineOfOffset,
  parseFileAst,
  parseModuleAst,
  programBody,
  readIdentifierName,
  staticStringValue,
  unwrapExportedDeclaration,
  unwrapExpression,
  walkAstNodes,
  type EstreeNode,
} from './oxc-ast.ts'
import { checkTier0Purity, loadTier0Manifest } from './tier0-purity.ts'
import { checkLeafPurity } from './leaf-purity.ts'

const isTest = (file: string) =>
  /(?:\.test|\.test-support|\/testing)\.tsx?$/.test(file) || file.includes('/__tests__/')

/** Imports and re-exports, including multiline declarations and literal dynamic imports. */
function imports(source: string): string[] {
  return Array.from(
    source.matchAll(/(?:(?:[\s}*]|^)\bfrom\s+|\bimport\s*(?:\(\s*)?)["']([^"'\n]+)["']/g),
    (match) => match[1] ?? '',
  )
}

function importsComponentRuntime(specifier: string): boolean {
  return specifier.startsWith('remix/component') || specifier === '@tamesystems/rondo-ui'
}

const PACKAGE_FORBIDDEN: Record<string, readonly string[]> = {
  'rondo-host': [
    'remix/component',
    'react',
    'react-native',
    'expo',
    '@tamesystems/rondo-ui',
    '@tamesystems/rondo-ui-native',
    '@tamesystems/rondo-packager',
    '@tamesystems/rondo-stacks',
    '@tamesystems/rondo-orchestrator',
    '@tamesystems/rondo-ignition-web',
  ],
  'rondo-ignition-web': [
    'react-native',
    'expo',
    '@tamesystems/rondo-packager',
    '@tamesystems/rondo-ui-native',
    '@tamesystems/rondo-orchestrator',
  ],
  'rondo-orchestrator': [
    'react',
    'react-native',
    'expo',
    '@tamesystems/rondo-packager',
    '@tamesystems/rondo-ui-native',
    '@tamesystems/rondo-ignition-web',
  ],
  'rondo-packager': [
    'remix/component',
    'react',
    'react-native',
    'expo',
    '@tamesystems/rondo-ui',
    '@tamesystems/rondo-ui-native',
    '@tamesystems/rondo-stacks',
    '@tamesystems/rondo-orchestrator',
    '@tamesystems/rondo-ignition-web',
  ],
  'rondo-stacks': [
    'react',
    'react-native',
    'expo',
    '@tamesystems/rondo-packager',
    '@tamesystems/rondo-ui-native',
    '@tamesystems/rondo-orchestrator',
    '@tamesystems/rondo-ignition-web',
  ],
  'rondo-ui': [
    'react',
    'react-native',
    'expo',
    '@tamesystems/rondo-packager',
    '@tamesystems/rondo-stacks',
    '@tamesystems/rondo-ui-native',
    '@tamesystems/rondo-orchestrator',
    '@tamesystems/rondo-ignition-web',
  ],
  'rondo-ui-native': [
    'remix/component',
    '@tamesystems/rondo-packager',
    '@tamesystems/rondo-ignition-web',
  ],
}

const PURE_ORCHESTRATOR_FILES: ReadonlySet<string> = new Set([
  'packages/rondo-orchestrator/src/core.ts',
  'packages/rondo-orchestrator/src/udo-catalog.ts',
  'packages/rondo-orchestrator/src/studio-client.ts',
  'packages/rondo-orchestrator/src/studio-write-client.ts',
  'packages/rondo-orchestrator/src/graph-ir.ts',
  'packages/rondo-orchestrator/src/step-index.ts',
  'packages/rondo-orchestrator/src/flow-tree.ts',
  'packages/rondo-orchestrator/src/flow-layout.ts',
  'packages/rondo-orchestrator/src/canvas-command.ts',
  'packages/rondo-orchestrator/src/stately-graph.ts',
  'packages/rondo-orchestrator/src/impact.ts',
  'packages/rondo-orchestrator/src/fullstack-graph.ts',
  'packages/rondo-orchestrator/src/sample-studio.ts',
  'packages/rondo-orchestrator/src/component-codecs.ts',
  'packages/rondo-orchestrator/src/draft-workspace.ts',
  'packages/rondo-orchestrator/src/omw-handoff.ts',
  'packages/rondo-orchestrator/src/explorer.ts',
  'packages/rondo-orchestrator/src/test-suites.ts',
  'packages/rondo-orchestrator/src/debugger-scheduler.ts',
])

const PURE_STACK_FILES: ReadonlySet<string> = new Set([
  'packages/rondo-stacks/src/core.ts',
  'packages/rondo-stacks/src/action-descriptors.ts',
  'packages/rondo-stacks/src/binding-refs.ts',
  'packages/rondo-stacks/src/block-descriptors.ts',
  'packages/rondo-stacks/src/catalog-prompt.ts',
  'packages/rondo-stacks/src/collections.ts',
  'packages/rondo-stacks/src/collections-decision.ts',
  'packages/rondo-stacks/src/draft-store.ts',
  'packages/rondo-stacks/src/drag-candidates.ts',
  'packages/rondo-stacks/src/stack-patch.ts',
  'packages/rondo-stacks/src/spec.ts',
  'packages/rondo-stacks/src/spec-checks.ts',
  'packages/rondo-stacks/src/spec-schema.ts',
  'packages/rondo-stacks/src/host-controller.ts',
  'packages/rondo-stacks/src/block-viewmodels.ts',
  'packages/rondo-stacks/src/targets.ts',
  'packages/rondo-stacks/src/stack-ir.ts',
  'packages/rondo-stacks/src/session-fsm.ts',
  'packages/rondo-stacks/src/eval.ts',
  'packages/rondo-stacks/src/field-rules.ts',
  'packages/rondo-stacks/src/identity-key.ts',
  'packages/rondo-stacks/src/values.ts',
  'packages/rondo-stacks/src/ignition-tags.ts',
  'packages/rondo-stacks/src/jde-catalog.ts',
  'packages/rondo-stacks/src/jde-metadata.ts',
  'packages/rondo-stacks/src/jde-metadata-facade.ts',
  'packages/rondo-stacks/src/classify.ts',
  'packages/rondo-stacks/src/lint.ts',
  'packages/rondo-stacks/src/starter.ts',
  'packages/rondo-stacks/src/samples.ts',
  'packages/rondo-stacks/src/scan.ts',
  'packages/rondo-stacks/src/scan-match.ts',
  'packages/rondo-stacks/src/scan-match-decision.ts',
  'packages/rondo-stacks/src/scope-key.ts',
  'packages/rondo-stacks/src/script-runner.ts',
  'packages/rondo-stacks/src/mutation-checkpoint-journal.ts',
  'packages/rondo-stacks/src/session-attachments.ts',
  'packages/rondo-stacks/src/session-bulk.ts',
  'packages/rondo-stacks/src/session-controller-host.ts',
  'packages/rondo-stacks/src/session-helpers.ts',
  'packages/rondo-stacks/src/session-print.ts',
  'packages/rondo-stacks/src/session-reactive-resources.ts',
  'packages/rondo-stacks/src/session-reconcile.ts',
  'packages/rondo-stacks/src/session-scripts.ts',
  'packages/rondo-stacks/src/session-shell-actions.ts',
  'packages/rondo-stacks/src/session-table-drafts.ts',
  'packages/rondo-stacks/src/session-transactions.ts',
  'packages/rondo-stacks/src/session-types.ts',
  'packages/rondo-stacks/src/session-ube.ts',
  'packages/rondo-stacks/src/stack-session.ts',
  'packages/rondo-stacks/src/table-utils.ts',
  'packages/rondo-stacks/src/bulk-recovery.ts',
  'packages/rondo-stacks/src/file-import.ts',
  'packages/rondo-stacks/src/guarded-write.ts',
])

function pureSubpathViolation(file: string, specifier: string): string | undefined {
  if (
    (file === 'packages/rondo-ui/src/format.ts' || file === 'packages/rondo-ui/src/links.ts') &&
    specifier.startsWith('remix/component')
  ) {
    return 'a pure ui subpath imports the component runtime'
  }
  if (PURE_STACK_FILES.has(file) && importsComponentRuntime(specifier)) {
    return 'a pure stacks subpath imports the component runtime'
  }
  if (PURE_ORCHESTRATOR_FILES.has(file) && importsComponentRuntime(specifier)) {
    return 'a pure orchestrator subpath imports the component runtime'
  }
  return undefined
}

const ECOSYSTEM_PREFIXES = ['jde-', 'floor-'] as const
const ECOSYSTEM_EXACT = new Set(['durable-effects', 'jde'])
const ZERO_DEP_ECOSYSTEM_PACKAGES = new Set(['jde-wire', 'durable-effects', 'floor-io'])
const NODE_ALLOWED_ECOSYSTEM_FILES: ReadonlySet<string> = new Set([
  'packages/durable-effects/src/node-sqlite.ts',
])
const OPTIONAL_PEER_ALLOWED_FILES: Readonly<Record<string, readonly string[]>> = {
  'packages/jde-wire/src/zod.ts': ['zod'],
  'packages/durable-effects/src/expo-sqlite.ts': ['expo-sqlite'],
  'packages/jde-orchestrator/src/analyze.ts': ['@statelyai/graph', 'xstate'],
}

function isEcosystemDir(pkg: string): boolean {
  return ECOSYSTEM_EXACT.has(pkg) || ECOSYSTEM_PREFIXES.some((prefix) => pkg.startsWith(prefix))
}

const ECOSYSTEM_ALWAYS_FORBIDDEN = [
  '@tamesystems/rondo-',
  'remix',
  'xstate',
  'react',
  'react-native',
  'expo',
  'psychoscript',
  'xlsx',
] as const

function ecosystemViolation(pkg: string, file: string, specifier: string): string | undefined {
  if (!isEcosystemDir(pkg)) {
    return undefined
  }
  const allowedPeers = OPTIONAL_PEER_ALLOWED_FILES[file] ?? []
  if (allowedPeers.some((peer) => specifier === peer || specifier.startsWith(`${peer}/`))) {
    return undefined
  }
  if (
    ECOSYSTEM_ALWAYS_FORBIDDEN.some((prefix) =>
      prefix.endsWith('-') || prefix.endsWith('/')
        ? specifier.startsWith(prefix)
        : specifier === prefix || specifier.startsWith(`${prefix}/`),
    )
  ) {
    return `ecosystem package packages/${pkg} may not import ${specifier}`
  }
  if (pkg === 'durable-effects' && specifier.startsWith('@tamesystems/jde-')) {
    return 'packages/durable-effects must remain JDE-agnostic'
  }
  if (
    ZERO_DEP_ECOSYSTEM_PACKAGES.has(pkg) &&
    isBuiltin(specifier) &&
    !NODE_ALLOWED_ECOSYSTEM_FILES.has(file)
  ) {
    return `portable ecosystem package packages/${pkg} may not import Node built-in ${specifier}`
  }
  return undefined
}

function importsAnApp(file: string, specifier: string): boolean {
  if (
    specifier.startsWith('.') &&
    posix.normalize(posix.join(dirname(file), specifier)).startsWith('apps/')
  ) {
    return true
  }
  return (
    specifier.startsWith('@tamesystems/rondo-studio') ||
    specifier.startsWith('@tamesystems/rondo-player')
  )
}

function packageViolation(file: string, specifier: string): string | undefined {
  if (isTest(file)) {
    return undefined
  }
  if (importsAnApp(file, specifier)) {
    return 'shared package imports an app'
  }
  const pkg = file.slice('packages/'.length).split('/')[0] ?? ''
  const ecoIssue = ecosystemViolation(pkg, file, specifier)
  if (ecoIssue !== undefined) {
    return ecoIssue
  }
  if (
    pkg === 'rondo-ui-native' &&
    (specifier === '@tamesystems/rondo-ui' || specifier === '@tamesystems/rondo-stacks')
  ) {
    return 'packages/rondo-ui-native must import pure subpaths (@tamesystems/rondo-stacks/core), not Remix 3 roots'
  }
  const forbidden = PACKAGE_FORBIDDEN[pkg] ?? []
  if (forbidden.some((prefix) => specifier === prefix || specifier.startsWith(`${prefix}/`))) {
    return `packages/${pkg} may not import ${specifier}`
  }
  return pureSubpathViolation(file, specifier)
}

const SKIP_DIRS: ReadonlySet<string> = new Set([
  'node_modules',
  'dist',
  'build',
  '.gradle',
  '.git',
  'release',
  'android',
  'ios',
])

const sourceFilesCache = new Map<string, readonly string[]>()
const parsedFileCache = new Map<
  string,
  { readonly sourceText: string; readonly program: EstreeNode }
>()
const fileTextCache = new Map<string, string>()

function readTextCached(file: string): string {
  const cached = fileTextCache.get(file)
  if (cached !== undefined) {
    return cached
  }
  const parsed = parsedFileCache.get(file)
  if (parsed !== undefined) {
    fileTextCache.set(file, parsed.sourceText)
    return parsed.sourceText
  }
  const text = readFileSync(file, 'utf8')
  fileTextCache.set(file, text)
  return text
}

function parseFileCached(file: string): {
  readonly sourceText: string
  readonly program: EstreeNode
} {
  const cached = parsedFileCache.get(file)
  if (cached !== undefined) {
    return cached
  }
  const parsed = parseFileAst(file)
  parsedFileCache.set(file, parsed)
  fileTextCache.set(file, parsed.sourceText)
  return parsed
}

function sourceFiles(root: string): readonly string[] {
  const normalized = root.replaceAll('\\', '/').replace(/\/+$/, '')
  const cached = sourceFilesCache.get(normalized)
  if (cached !== undefined) {
    return cached
  }
  const found: string[] = []
  const stack: string[] = [normalized]
  while (stack.length > 0) {
    const dir = stack.pop()!
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          stack.push(posix.join(dir, entry.name))
        }
        continue
      }
      if (entry.isFile() && /\.tsx?$/.test(entry.name)) {
        found.push(posix.join(dir, entry.name))
      }
    }
  }
  found.sort()
  sourceFilesCache.set(normalized, found)
  return found
}

function scan(
  root: string,
  check: (file: string, specifier: string) => string | undefined,
): string[] {
  const problems: string[] = []
  for (const file of sourceFiles(root)) {
    for (const specifier of imports(readTextCached(file))) {
      const problem = check(file, specifier)
      if (problem !== undefined) {
        problems.push(`${file}: ${specifier}: ${problem}`)
      }
    }
  }
  return problems
}

interface WorkspaceProject {
  readonly directory: string
  readonly group: 'apps' | 'packages'
  readonly manifest: {
    readonly name: string
    readonly sideEffects?: boolean | readonly string[]
    readonly exports?: Record<string, unknown>
    readonly publishConfig?: {
      readonly exports?: Record<string, unknown>
    }
    readonly dependencies?: Record<string, string>
    readonly devDependencies?: Record<string, string>
    readonly peerDependencies?: Record<string, string>
    readonly scripts?: Record<string, string>
    readonly pnpm?: { readonly patchedDependencies?: unknown }
  }
}

function readWorkspaceProjects(): WorkspaceProject[] {
  const projects: WorkspaceProject[] = []
  for (const group of ['apps', 'packages'] as const) {
    for (const entry of readdirSync(group, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue
      }
      const directory = `${group}/${entry.name}`
      const manifest = JSON.parse(
        readFileSync(`${directory}/package.json`, 'utf8'),
      ) as WorkspaceProject['manifest']
      projects.push({ directory, group, manifest })
    }
  }
  return projects
}

function packageNameOf(specifier: string): string {
  return specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : (specifier.split('/')[0] ?? specifier)
}

function allDepsOf(manifest: WorkspaceProject['manifest']): Record<string, string> {
  return {
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.peerDependencies,
  }
}

function checkEcosystemTsconfig(directory: string): string[] {
  const tsconfigPath = `${directory}/tsconfig.json`
  if (!existsSync(tsconfigPath)) {
    return [`${directory}/tsconfig.json: missing isolatedDeclarations tsconfig`]
  }
  const tsconfig = JSON.parse(readFileSync(tsconfigPath, 'utf8')) as {
    readonly compilerOptions?: {
      readonly isolatedDeclarations?: boolean
      readonly declaration?: boolean
    }
  }
  const failures: string[] = []
  if (tsconfig.compilerOptions?.isolatedDeclarations !== true) {
    failures.push(`${directory}/tsconfig.json: isolatedDeclarations must be true`)
  }
  if (tsconfig.compilerOptions?.declaration !== true) {
    failures.push(`${directory}/tsconfig.json: declaration must be true`)
  }
  return failures
}

function checkEcosystemManifest(
  directory: string,
  manifest: WorkspaceProject['manifest'],
): string[] {
  const pkg = directory.slice('packages/'.length)
  if (!directory.startsWith('packages/') || !isEcosystemDir(pkg)) {
    return []
  }
  const failures: string[] = []
  if (manifest.sideEffects !== false) {
    failures.push(`${directory}/package.json: ecosystem packages must declare "sideEffects": false`)
  }
  if (ZERO_DEP_ECOSYSTEM_PACKAGES.has(pkg) && Object.keys(manifest.dependencies ?? {}).length > 0) {
    failures.push(
      `${directory}/package.json: Layer 0 / durable kernel must have zero runtime dependencies`,
    )
  }
  const publishExports = manifest.publishConfig?.exports
  if (publishExports === undefined || Object.keys(publishExports).length === 0) {
    failures.push(
      `${directory}/package.json: ecosystem packages must declare publishConfig.exports`,
    )
  } else if (JSON.stringify(publishExports).includes('./src/')) {
    failures.push(
      `${directory}/package.json: publishConfig.exports must point to dist/, never ./src/`,
    )
  }
  failures.push(...checkEcosystemTsconfig(directory))
  return failures
}

function checkProjectManifests(
  projects: readonly WorkspaceProject[],
  byName: ReadonlyMap<string, WorkspaceProject>,
): string[] {
  const failures: string[] = []
  for (const { directory, manifest } of projects) {
    const deps = allDepsOf(manifest)
    for (const [name, version] of Object.entries(deps)) {
      if (byName.has(name) && version !== 'workspace:*') {
        failures.push(`${directory}/package.json: ${name} must use workspace:*`)
      }
      if (name === 'patch-package') {
        failures.push(`${directory}/package.json: patch-package is forbidden`)
      }
    }
    if (manifest.pnpm?.patchedDependencies !== undefined) {
      failures.push(`${directory}/package.json: patchedDependencies is forbidden`)
    }
    for (const hook of ['preinstall', 'install', 'postinstall']) {
      if (manifest.scripts?.[hook] !== undefined) {
        failures.push(`${directory}/package.json: lifecycle script "${hook}" is forbidden`)
      }
    }
    failures.push(...checkEcosystemManifest(directory, manifest))
  }
  return failures
}

function checkProjectImports(
  project: WorkspaceProject,
  byName: ReadonlyMap<string, WorkspaceProject>,
): string[] {
  const failures: string[] = []
  const deps = allDepsOf(project.manifest)
  for (const file of sourceFiles(project.directory)) {
    if (isTest(file)) {
      continue
    }
    for (const specifier of imports(readFileSync(file, 'utf8'))) {
      if (specifier.startsWith('.') || isBuiltin(specifier)) {
        continue
      }
      const pkg = packageNameOf(specifier)
      if (deps[pkg] === undefined) {
        failures.push(`${file}: undeclared dependency ${pkg}`)
      }
      const target = byName.get(pkg)
      if (target?.manifest.exports !== undefined) {
        const subpath = specifier === pkg ? '.' : `.${specifier.slice(pkg.length)}`
        if (!Object.hasOwn(target.manifest.exports, subpath)) {
          failures.push(`${file}: non-public workspace import ${specifier}`)
        }
      }
    }
  }
  return failures
}

function checkImportCasing(roots: readonly string[]): string[] {
  const exactPaths = new Set<string>()
  const lowerToExact = new Map<string, string>()
  for (const root of roots) {
    for (const file of sourceFiles(root)) {
      exactPaths.add(file)
      lowerToExact.set(file.toLowerCase(), file)
    }
  }
  const failures: string[] = []
  for (const file of exactPaths) {
    for (const specifier of imports(readFileSync(file, 'utf8'))) {
      if (!specifier.startsWith('.')) {
        continue
      }
      const resolved = posix.normalize(posix.join(dirname(file), specifier))
      const actual = lowerToExact.get(resolved.toLowerCase())
      if (actual !== undefined && !exactPaths.has(resolved)) {
        failures.push(`${file}: import case mismatch ${specifier}; use ${actual}`)
      }
    }
  }
  return failures
}

const DIRECT_TRANSPORT = /\b(?:fetch|XMLHttpRequest|WebSocket)\s*\(|\bAISProxy\b/

function stripComments(source: string): string {
  return source.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/\/\/.*$/gm, '')
}

function testOnlyImportViolation(file: string, specifier: string): string | undefined {
  if (isTest(file)) {
    return undefined
  }
  if (specifier.includes('/block-cases/')) {
    return 'production code may not import test-only block case data; keep block cases under test-only helpers'
  }
  if (!specifier.startsWith('.')) {
    return undefined
  }
  const target = posix.normalize(posix.join(dirname(file), specifier))
  if (!isTest(target)) {
    return undefined
  }
  return 'production code may not import a test-only helper; keep test helpers under __tests__ or in a test file'
}

function checkTestOnlyImports(): string[] {
  const failures: string[] = []
  for (const root of ['apps', 'packages']) {
    for (const file of sourceFiles(root)) {
      if (isTest(file)) {
        continue
      }
      for (const specifier of imports(readTextCached(file))) {
        const problem = testOnlyImportViolation(file, specifier)
        if (problem !== undefined) {
          failures.push(`${file}: ${specifier}: ${problem}`)
        }
      }
    }
  }
  return failures
}

function checkDirectTransport(): string[] {
  const failures: string[] = []
  for (const file of sourceFiles('apps')) {
    if (isTest(file) || file.endsWith('/vite.config.ts')) {
      continue
    }
    if (DIRECT_TRANSPORT.test(stripComments(readFileSync(file, 'utf8')))) {
      failures.push(`${file}: direct transport in app code; use @tamesystems/rondo-host`)
    }
  }
  return failures
}

function markdownTargets(file: string): { line: number; target: string }[] {
  const lines = readFileSync(file, 'utf8').split(/\r?\n/)
  const results: { line: number; target: string }[] = []
  let inFence = false
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? ''
    if (/^\s*(?:```|~~~)/.test(raw)) {
      inFence = !inFence
      continue
    }
    if (inFence) {
      continue
    }
    const line = raw.replaceAll(/`[^`]*`/g, '')
    for (const match of line.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = (match[1] ?? '').replaceAll(/^<|>$/g, '')
      if (
        target !== '' &&
        !target.startsWith('#') &&
        !target.startsWith('//') &&
        !/^[a-z][a-z0-9+.-]*:/i.test(target)
      ) {
        results.push({ line: index + 1, target })
      }
    }
  }
  return results
}

function checkMarkdownLinks(): string[] {
  const files = ['README.md', 'AGENTS.md', 'WRITING_STYLE.md']
  if (existsSync('docs')) {
    for (const entry of readdirSync('docs', { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.md')) {
        files.push(`docs/${entry.name}`)
      }
    }
  }
  const failures: string[] = []
  for (const file of files) {
    if (!existsSync(file)) {
      continue
    }
    for (const { line, target } of markdownTargets(file)) {
      const pathOnly = target.split(/[?#]/, 1)[0] ?? ''
      if (pathOnly !== '' && !existsSync(resolve(dirname(file), pathOnly))) {
        failures.push(`${file}:${line}: broken relative markdown link "${target}"`)
      }
    }
  }
  return failures
}

function checkKentoTokenProvenance(): string[] {
  const kentoWebValues = new Set<string>([
    ...Object.values(tokens),
    ...Object.values(darkTokens),
    ...Object.values(highContrastTokens),
  ])
  const kentoNativeValues = new Set<string>(
    [
      ...(Object.values(resolveNativeTokens({ theme: 'light' })) as unknown[]),
      ...(Object.values(resolveNativeTokens({ theme: 'dark' })) as unknown[]),
      ...(Object.values(resolveNativeTokens({ theme: 'high-contrast' })) as unknown[]),
    ].filter((value): value is string => typeof value === 'string'),
  )
  const failures: string[] = []
  const verifyMap = (
    name: string,
    entries: readonly (readonly [string, string | number])[],
    allowed: ReadonlySet<string>,
  ) => {
    for (const [key, val] of entries) {
      const str = String(val)
      if (!allowed.has(str)) {
        failures.push(
          `${name}.${key} = "${str}" is not a Kento-compiled token. Add it in packages/rondo-ui/tokens/ and run pnpm theme:generate.`,
        )
      }
    }
  }
  verifyMap('lightColor', Object.entries(lightColor), kentoWebValues)
  verifyMap('darkColor', Object.entries(darkColor), kentoWebValues)
  verifyMap(
    'dvt',
    dvt.map((val, idx) => [String(idx), val] as const),
    kentoWebValues,
  )
  verifyMap('elevation', Object.entries(elevation), kentoWebValues)
  verifyMap('typeScale', Object.entries(typeScale), kentoWebValues)
  verifyMap('zIndex', Object.entries(zIndex), kentoWebValues)
  for (const mode of ['light', 'dark', 'high-contrast'] as const) {
    verifyMap(`nativePalette(${mode})`, Object.entries(buildNativePalette(mode)), kentoNativeValues)
  }
  return failures
}

const BLOCK_TREE_ALLOWED_FILES: ReadonlySet<string> = new Set([
  'packages/rondo-stacks/src/block-descriptors.ts',
  'packages/rondo-stacks/src/spec.ts',
  'packages/rondo-stacks/src/StackBlocks.tsx',
  'packages/rondo-ui-native/src/NativeStackBlocks.tsx',
])

const TEMPLATE_REGEX_ALLOWED_FILES: ReadonlySet<string> = new Set([
  'packages/rondo-stacks/src/binding-refs.ts',
])

const IDENTITY_KEY_ALLOWED_FILES: ReadonlySet<string> = new Set([
  'packages/rondo-stacks/src/identity-key.ts',
])

const CLASSIFIER_ALLOWED_FILES: ReadonlySet<string> = new Set([
  'packages/rondo-stacks/src/classify.ts',
  'packages/rondo-stacks/src/invoke-binding.ts',
  'packages/rondo-stacks/src/jde-catalog.ts',
  'packages/rondo-stacks/src/core.ts',
])

const DIRECT_CLIENT_INVOKE_ALLOWED_FILES: ReadonlySet<string> = new Set([
  'packages/rondo-stacks/src/durable-write-capability.ts',
  'packages/rondo-stacks/src/transport-ports.ts',
])

const THROWN_UNKNOWN_CHECK_ALLOWED_FILES: ReadonlySet<string> = new Set([
  'packages/rondo-stacks/src/classify.ts',
  'packages/rondo-stacks/src/smoke-checklist.ts',
])

function checkBlockTreeAuthority(): string[] {
  const failures: string[] = []
  for (const root of ['packages/', 'apps/']) {
    for (const file of sourceFiles(root)) {
      if (isTest(file) || BLOCK_TREE_ALLOWED_FILES.has(file)) {
        continue
      }
      const source = readFileSync(file, 'utf8')
      const handlesSection =
        /(?:\.kind\s*===\s*['"]section['"]|case\s+['"]section['"]:|\bsection\s*:\s*\()/.test(
          source,
        ) && /\b(?:block|b|copy|match|node)\.blocks\b(?!\.length)/.test(source)
      const handlesSplit =
        /(?:\.kind\s*===\s*['"]split['"]|case\s+['"]split['"]:|\bsplit\s*:\s*\()/.test(source) &&
        /\b(?:block|b|copy|match|node)\.left\b(?!\.length)/.test(source) &&
        /\b(?:block|b|copy|match|node)\.right\b(?!\.length)/.test(source)
      if (handlesSection && handlesSplit) {
        failures.push(
          `${file}: manual section/split container traversal belongs in packages/rondo-stacks/src/block-descriptors.ts (use walkBlockTree/mapBlockTree/getBlockChildLists/findBlockInTree)`,
        )
      }
    }
  }
  return failures
}

function checkTemplateTokenizerAuthority(): string[] {
  const failures: string[] = []
  for (const file of sourceFiles('packages/rondo-stacks/src')) {
    if (isTest(file) || TEMPLATE_REGEX_ALLOWED_FILES.has(file)) {
      continue
    }
    const source = readFileSync(file, 'utf8')
    if (/\/\\\{\\\{/.test(source)) {
      failures.push(
        `${file}: duplicate {{...}} template regex; import TEMPLATE_TOKEN_RE / extractTemplateRefs from ./binding-refs.ts`,
      )
    }
  }
  return failures
}

const CANONICAL_KEY_SCALAR_CONSUMERS: readonly string[] = [
  'packages/rondo-stacks/src/scope-key.ts',
  'packages/rondo-stacks/src/compare.ts',
  'packages/rondo-stacks/src/scan-match-decision.ts',
]

const NO_TO_WELL_FORMED_FILES: readonly string[] = [
  'packages/rondo-stacks/src/identity-key.ts',
  'packages/rondo-stacks/src/scope-key.ts',
  'packages/rondo-stacks/src/compare.ts',
  'packages/rondo-stacks/src/scan-match-decision.ts',
  'packages/rondo-stacks/src/collections-decision.ts',
]

function parseAstProgram(file: string): EstreeNode {
  return parseFileCached(file).program
}

function checkIdentityKeyDuplicates(): string[] {
  const failures: string[] = []
  for (const file of sourceFiles('packages/rondo-stacks/src')) {
    if (isTest(file) || IDENTITY_KEY_ALLOWED_FILES.has(file)) {
      continue
    }
    const declared = collectDeclaredNamesInAst(parseAstProgram(file))
    if (declared.has('buildRowIdentityKey') || declared.has('buildStrictRowIdentityKey')) {
      failures.push(
        `${file}: duplicate row identity-key builder; import strict buildRowIdentityKey from ./identity-key.ts`,
      )
    }
    if (declared.has('canonicalKeyScalar')) {
      failures.push(
        `${file}: duplicate canonicalKeyScalar authority; import canonicalKeyScalar from ./identity-key.ts`,
      )
    }
  }
  return failures
}

function checkIdentityKeyAuthority(): string[] {
  const failures = checkIdentityKeyDuplicates()
  for (const file of CANONICAL_KEY_SCALAR_CONSUMERS) {
    const importsScalar =
      collectProgramValueImports(parseAstProgram(file))
        .get('./identity-key.ts')
        ?.has('canonicalKeyScalar') ?? false
    if (!importsScalar) {
      failures.push(`${file}: must import canonicalKeyScalar from ./identity-key.ts`)
    }
  }
  for (const file of NO_TO_WELL_FORMED_FILES) {
    if (collectAllCalledNamesInAst(parseAstProgram(file)).has('toWellFormed')) {
      failures.push(
        `${file}: must not fold ill-formed UTF-16 via toWellFormed(); reject via canonicalKeyScalar`,
      )
    }
  }
  return failures
}

function checkClassifyDiagnosticsOrder(classifyFile: string, program: EstreeNode): string[] {
  const effectFn = findNamedFunctionDecl(program, 'classifyWithEffect')
  const calls =
    effectFn !== undefined ? collectCallNamesInAst(effectFn) : new Map<string, number[]>()
  const wireStart = calls.get('classifyMutationOutcome')?.[0] ?? -1
  const diagStart = calls.get('serializeDiagnostics')?.[0] ?? -1
  if (effectFn === undefined || wireStart < 0 || diagStart < 0 || wireStart > diagStart) {
    return [
      `${classifyFile}: diagnostics serialization must run strictly after @tamesystems/jde-wire classification`,
    ]
  }
  return []
}

function checkClassifyModuleInvariants(classifyFile: string): string[] {
  const failures: string[] = []
  const program = parseAstProgram(classifyFile)
  const wireImports =
    collectProgramValueImports(program).get('@tamesystems/jde-wire') ?? new Set<string>()
  if (!wireImports.has('classifyMutationOutcome') || !wireImports.has('classifyReadOutcome')) {
    failures.push(
      `${classifyFile}: must import classifyMutationOutcome and classifyReadOutcome directly from @tamesystems/jde-wire`,
    )
  }
  const exportsMap = exportedSymbolSpans(classifyFile)
  for (const requiredExport of [
    'classifyThrown',
    'hasNotSentEvidence',
    'isThrownNotSentRejection',
  ]) {
    if (!exportsMap.has(requiredExport)) {
      failures.push(`${classifyFile}: must export centralized fail-closed ${requiredExport}`)
    }
  }
  failures.push(...checkClassifyDiagnosticsOrder(classifyFile, program))
  const declaredNames = collectDeclaredNamesInAst(program)
  for (const forbidden of [
    'scopes',
    'hasFailureSignal',
    'hasWarningOrErrors',
    'hasScopeMutationAck',
  ]) {
    if (declaredNames.has(forbidden)) {
      failures.push(
        `${classifyFile}: duplicated JDE envelope classifier helper "${forbidden}" belongs exclusively in @tamesystems/jde-wire`,
      )
    }
  }
  return failures
}

function checkInvokeBindingModule(): string[] {
  const failures: string[] = []
  const invokeFile = 'packages/rondo-stacks/src/invoke-binding.ts'
  const invokeProgram = parseAstProgram(invokeFile)
  const invokeExports = exportedSymbolSpans(invokeFile)
  if (!invokeExports.has('invokeQuery') || !invokeExports.has('invokeMutation')) {
    failures.push(`${invokeFile}: must export intent-typed invokeQuery and invokeMutation`)
  }
  const durableImports = collectProgramValueImports(invokeProgram).get(
    '@tamesystems/durable-effects',
  )
  if (!(durableImports?.has('isClaimedAttempt') ?? false)) {
    failures.push(
      `${invokeFile}: invokeMutation must verify ClaimedAttempt at runtime via isClaimedAttempt`,
    )
  }
  const queryCalls = collectCallNamesInAst(findNamedFunctionDecl(invokeProgram, 'invokeQuery'))
  const mutationCalls = collectCallNamesInAst(
    findNamedFunctionDecl(invokeProgram, 'invokeMutation'),
  )
  if (!queryCalls.has('validateBindingIntent') || !mutationCalls.has('validateBindingIntent')) {
    failures.push(
      `${invokeFile}: both invokeQuery and invokeMutation must enforce validateBindingIntent before transport`,
    )
  }
  if (!mutationCalls.has('isClaimedAttempt')) {
    failures.push(
      `${invokeFile}: invokeMutation must guard transport with runtime isClaimedAttempt(attempt)`,
    )
  }
  return failures
}

function checkInvokeBindingInvariants(): string[] {
  const failures = [...checkInvokeBindingModule()]
  const guardedFile = 'packages/rondo-stacks/src/guarded-write.ts'
  const guardedProgram = parseAstProgram(guardedFile)
  if (collectDeclaredNamesInAst(guardedProgram).has('runUnscopedGuardedWrite')) {
    failures.push(
      `${guardedFile}: unscoped write fail-open is forbidden; fail closed when active spec scope is empty`,
    )
  }
  if (
    findInterfacePropOptional(guardedProgram, 'GuardedWriteOptions', 'classifyResult') !== false
  ) {
    failures.push(
      `${guardedFile}: GuardedWriteOptions.classifyResult must be required (never optional with a silent success fallback)`,
    )
  }
  const kernelFile = 'packages/durable-effects/src/kernel.ts'
  if (collectDeclaredNamesInAst(parseAstProgram(kernelFile)).has('isNotSentError')) {
    failures.push(
      `${kernelFile}: plain-object error.dispatch duck-typing (isNotSentError) is forbidden; rely solely on caller-supplied isRejectedError`,
    )
  }
  return failures
}

const FORBIDDEN_DIRECT_CLASSIFIERS: ReadonlySet<string> = new Set([
  'classifyJdeOutcome',
  'classifyJdeMutationOutcome',
  'classifyReadOutcome',
  'classifyMutationOutcome',
  'classifyReply',
])

function isClientInvokeCall(node: EstreeNode): boolean {
  if (node['type'] !== 'CallExpression') {
    return false
  }
  const callee = node['callee']
  if (!isEstreeNode(callee) || callee['type'] !== 'MemberExpression') {
    return false
  }
  if (readIdentifierName(callee['property']) !== 'invoke') {
    return false
  }
  const obj = callee['object']
  return (
    isEstreeNode(obj) &&
    obj['type'] === 'MemberExpression' &&
    readIdentifierName(obj['property']) === 'client'
  )
}

interface ClassificationFilePolicy {
  readonly file: string
  readonly allowClassifier: boolean
  readonly allowClientInvoke: boolean
  readonly allowFormService: boolean
  readonly allowUnknownInstanceof: boolean
}

function isOutcomeUnknownInstanceof(node: EstreeNode): boolean {
  return (
    node['type'] === 'BinaryExpression' &&
    node['operator'] === 'instanceof' &&
    readIdentifierName(node['right']) === 'OutcomeUnknownError'
  )
}

function checkSingleAstNodeViolation(
  node: EstreeNode,
  policy: ClassificationFilePolicy,
  failures: string[],
): void {
  const calleeName =
    node['type'] === 'CallExpression' ? readIdentifierName(node['callee']) : undefined
  if (
    !policy.allowClassifier &&
    calleeName !== undefined &&
    FORBIDDEN_DIRECT_CLASSIFIERS.has(calleeName)
  ) {
    failures.push(
      `${policy.file}: direct reply classifier call "${calleeName}(...)" is forbidden; route execution through invokeQuery()/invokeMutation()`,
    )
  }
  if (!policy.allowClientInvoke && isClientInvokeCall(node)) {
    failures.push(
      `${policy.file}: direct client.invoke(...) call is forbidden; route execution through invokeQuery()/invokeMutation()`,
    )
  }
  if (!policy.allowFormService && calleeName === 'callAisFormService') {
    failures.push(
      `${policy.file}: direct callAisFormService(...) call is forbidden; route Form Service bindings through invokeQuery()/invokeMutation()`,
    )
  }
  if (!policy.allowUnknownInstanceof && isOutcomeUnknownInstanceof(node)) {
    failures.push(
      `${policy.file}: ad-hoc instanceof OutcomeUnknownError check is forbidden; use centralized fail-closed classifyThrown() / isThrownNotSentRejection()`,
    )
  }
}

function checkClassificationAuthority(): string[] {
  const failures: string[] = [
    ...checkClassifyModuleInvariants('packages/rondo-stacks/src/classify.ts'),
    ...checkInvokeBindingInvariants(),
  ]
  for (const file of sourceFiles('packages/rondo-stacks/src')) {
    if (isTest(file)) {
      continue
    }
    const program = parseAstProgram(file)
    const policy: ClassificationFilePolicy = {
      file,
      allowClassifier: CLASSIFIER_ALLOWED_FILES.has(file),
      allowClientInvoke: DIRECT_CLIENT_INVOKE_ALLOWED_FILES.has(file),
      allowFormService:
        file === 'packages/rondo-stacks/src/transport-ports.ts' ||
        file === 'packages/rondo-stacks/src/durable-write-capability.ts',
      allowUnknownInstanceof: THROWN_UNKNOWN_CHECK_ALLOWED_FILES.has(file),
    }
    if (!policy.allowClassifier) {
      for (const importedNames of collectProgramValueImports(program).values()) {
        for (const name of importedNames) {
          if (FORBIDDEN_DIRECT_CLASSIFIERS.has(name)) {
            failures.push(
              `${file}: direct reply classifier import "${name}" is forbidden; route execution through invokeQuery()/invokeMutation()`,
            )
          }
        }
      }
    }
    walkAstNodes(program, (entry) => checkSingleAstNodeViolation(entry, policy, failures))
  }
  return failures
}

function checkPureDecisionSplitAuthority(): string[] {
  const failures: string[] = []
  const pureDecisionKernels: readonly {
    readonly kernel: string
    readonly allowedImports: ReadonlySet<string>
    readonly adapter: string
    readonly requiredCall: string
    readonly forbiddenInAdapter: readonly string[]
  }[] = [
    {
      kernel: 'packages/rondo-stacks/src/scan-match-decision.ts',
      allowedImports: new Set(['./identity-key.ts', './values.ts']),
      adapter: 'packages/rondo-stacks/src/scan-match.ts',
      requiredCall: 'decideScanMatch(',
      forbiddenInAdapter: [
        'normalizeScanToken',
        'parseDecimalNumber',
        'formatDisplayValue',
        'evaluateText',
      ],
    },
    {
      kernel: 'packages/rondo-stacks/src/collections-decision.ts',
      allowedImports: new Set(['./identity-key.ts', './values.ts']),
      adapter: 'packages/rondo-stacks/src/collections.ts',
      requiredCall: 'decideCollectionAction(',
      forbiddenInAdapter: ['FORBIDDEN_KEYS', 'decimalAdd', 'parseDecimalNumber', 'mergeRowValues'],
    },
  ]
  for (const spec of pureDecisionKernels) {
    const kernelSource = readFileSync(spec.kernel, 'utf8')
    for (const specifier of imports(kernelSource)) {
      if (!spec.allowedImports.has(specifier)) {
        failures.push(
          `${spec.kernel}: pure decide* kernel may only import pure Tier-0 dependencies (got "${specifier}")`,
        )
      }
    }
    const adapterSource = readFileSync(spec.adapter, 'utf8')
    if (!adapterSource.includes(spec.requiredCall)) {
      failures.push(
        `${spec.adapter}: resolve* adapter must delegate decisions to ${spec.requiredCall}`,
      )
    }
    for (const forbidden of spec.forbiddenInAdapter) {
      if (adapterSource.includes(forbidden)) {
        failures.push(
          `${spec.adapter}: decision helper "${forbidden}" belongs exclusively in ${spec.kernel}`,
        )
      }
    }
  }
  return failures
}

const ADHOC_TOGGLE_OR_TAB_RATCHET: Readonly<Record<string, number>> = {
  'apps/player/app/player/App.tsx': 1,
  'apps/studio/app/stacks/App.tsx': 3,
  'apps/studio/app/stacks/DiscoverPanel.tsx': 3,
  'apps/studio/app/stacks/RunSimulatorBar.tsx': 2,
  'apps/studio/app/stacks/studio/HandheldInspectors.tsx': 1,
  'apps/studio/app/stacks/studio/InspectorParts.tsx': 1,
  'apps/studio/app/stacks/studio/OrchestrationTestPanel.tsx': 1,
  'apps/studio/app/stacks/studio/Phase20Inspectors.tsx': 1,
  'apps/studio/app/stacks/studio/StudioTopBar.tsx': 4,
  'apps/studio/app/stacks/studio/VisualStudio.tsx': 1,
  'apps/web/app/SiteHeader.tsx': 1,
  'packages/rondo-stacks/src/StackRenderer.tsx': 1,
  'packages/rondo-stacks/src/blocks/DataBlocks.tsx': 4,
  'packages/rondo-stacks/src/blocks/TableBlock.tsx': 4,
  'packages/rondo-stacks/src/blocks/canvas-decorator.tsx': 1,
}

function checkAdhocToggleOrTabRatchet(): string[] {
  const failures: string[] = []
  const pattern = /\b(?:aria-pressed=|role=['"]tab['"])/g
  for (const root of ['packages/', 'apps/']) {
    for (const file of sourceFiles(root)) {
      if (isTest(file) || !file.endsWith('.tsx') || file.startsWith('packages/rondo-ui/')) {
        continue
      }
      const source = readFileSync(file, 'utf8')
      const count = Array.from(source.matchAll(pattern)).length
      const allowed = ADHOC_TOGGLE_OR_TAB_RATCHET[file] ?? 0
      if (count > allowed) {
        failures.push(
          `${file}: has ${count} raw aria-pressed/role="tab" control(s) (ratchet cap ${allowed}); use <ToggleButton>, <Button ariaExpanded>, or <SegmentedControl role="tablist"> from @tamesystems/rondo-ui`,
        )
      }
    }
  }
  return failures
}

function checkRatchetBaselineRates(baselinePath: string, entry: KernelRatchetSummary): string[] {
  const failures: string[] = []
  if (entry.compileError !== 0) {
    failures.push(
      `${baselinePath}: "${entry.file}" has ${entry.compileError} compileError mutant(s); AST operators must emit valid syntax`,
    )
  }
  if (entry.timeout !== 0 || entry.inconclusive !== 0) {
    failures.push(
      `${baselinePath}: "${entry.file}" has unresolved timeout (${entry.timeout}) or inconclusive (${entry.inconclusive}) verdicts`,
    )
  }
  if (entry.survived > entry.maxSurvivedCeiling) {
    failures.push(
      `${baselinePath}: "${entry.file}" survived (${entry.survived}) exceeds maxSurvivedCeiling (${entry.maxSurvivedCeiling})`,
    )
  }
  if (typeof entry.maxCrashedCeiling !== 'number' || entry.crashed > entry.maxCrashedCeiling) {
    failures.push(
      `${baselinePath}: "${entry.file}" crashed (${entry.crashed}) exceeds maxCrashedCeiling (${String(entry.maxCrashedCeiling)})`,
    )
  }
  const expectedKilledPct = computeRatePct(entry.killed, entry.total)
  const expectedCaughtPct = computeRatePct(entry.killed + entry.crashed, entry.total)
  if (entry.killedPct !== expectedKilledPct) {
    failures.push(
      `${baselinePath}: "${entry.file}" killedPct (${String(entry.killedPct)}) does not match behavioral kill rate (${expectedKilledPct})`,
    )
  }
  if (entry.caughtPct !== expectedCaughtPct) {
    failures.push(
      `${baselinePath}: "${entry.file}" caughtPct (${String(entry.caughtPct)}) does not match caught rate (${expectedCaughtPct})`,
    )
  }
  return failures
}

function checkRatchetBaselineEntry(
  baselinePath: string,
  entry: KernelRatchetSummary,
  liveCount: number,
): string[] {
  const failures: string[] = []
  if (Object.prototype.hasOwnProperty.call(entry, 'equivalentWithProof')) {
    failures.push(
      `${baselinePath}: "${entry.file}" must not include retired string-only equivalentWithProof bypass`,
    )
  }
  if (Object.prototype.hasOwnProperty.call(entry, 'resolvedPct')) {
    failures.push(
      `${baselinePath}: "${entry.file}" must use killedPct/caughtPct instead of retired resolvedPct`,
    )
  }
  if (entry.total <= 0) {
    failures.push(
      `${baselinePath}: "${entry.file}" must have total > 0 (fail-closed zero-mutant guard)`,
    )
  }
  if (typeof entry.id !== 'string' || entry.id.trim() === '') {
    failures.push(`${baselinePath}: "${entry.file}" must declare a non-empty stable kernel id`)
  }
  if (entry.total !== liveCount) {
    failures.push(
      `${baselinePath}: "${entry.file}" baseline total (${entry.total}) does not match live enumerateAstMutants() count (${liveCount}); run pnpm run mutate:tier0 -- --file=${entry.file} --update-baseline`,
    )
  }
  const sum =
    entry.killed +
    entry.crashed +
    entry.compileError +
    entry.survived +
    entry.timeout +
    entry.inconclusive
  if (sum !== entry.total) {
    failures.push(
      `${baselinePath}: "${entry.file}" verdict counts sum to ${sum}, expected total ${entry.total}`,
    )
  }
  failures.push(...checkRatchetBaselineRates(baselinePath, entry))
  return failures
}

function checkRatchetBaselineKernels(
  baselinePath: string,
  entries: readonly KernelRatchetSummary[],
  manifest: ReturnType<typeof loadTier0Manifest>,
): string[] {
  const failures: string[] = []
  const manifestFiles = new Set(manifest.kernels.map((k) => k.file))
  const byFile = new Map(entries.map((entry) => [entry.file, entry]))
  for (const entry of entries) {
    if (!manifestFiles.has(entry.file)) {
      failures.push(
        `${baselinePath}: stale baseline entry not in tier0-manifest.json: "${entry.file}"`,
      )
    }
  }
  const enabledOps = new Set(manifest.operators)
  for (const kernel of manifest.kernels) {
    const entry = byFile.get(kernel.file)
    if (entry === undefined) {
      failures.push(`${baselinePath}: missing baseline entry for Tier-0 kernel "${kernel.file}"`)
      continue
    }
    if (entry.id !== kernel.id) {
      failures.push(
        `${baselinePath}: "${kernel.file}" id "${String(entry.id)}" does not match tier0-manifest.json id "${kernel.id}"`,
      )
    }
    const liveSites = enumerateAstMutants(
      kernel.file,
      readFileSync(kernel.file, 'utf8'),
      enabledOps,
    )
    failures.push(...checkRatchetBaselineEntry(baselinePath, entry, liveSites.length))
  }
  return failures
}

function checkRatchetBaseline(
  baselinePath: string,
  manifest: ReturnType<typeof loadTier0Manifest>,
): string[] {
  if (!existsSync(baselinePath)) {
    return [`${baselinePath}: missing Tier-0 AST mutation ratchet baseline`]
  }
  const failures: string[] = []
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Partial<RatchetBaselineFile>
  if (baseline.version !== 4) {
    failures.push(`${baselinePath}: expected version=4 (got ${String(baseline.version)})`)
  }
  if (baseline.operatorVersion !== manifest.operatorVersion) {
    failures.push(
      `${baselinePath}: operatorVersion "${String(baseline.operatorVersion)}" does not match tier0-manifest.json "${manifest.operatorVersion}"`,
    )
  }
  const entries = baseline.kernels ?? []
  const files = entries.map((k) => k.file)
  const sortedFiles = [...files].sort(compareCodePoints)
  if (JSON.stringify(files) !== JSON.stringify(sortedFiles)) {
    failures.push(`${baselinePath}: kernels must be deterministically sorted by file`)
  }
  failures.push(...checkRatchetBaselineKernels(baselinePath, entries, manifest))
  const qualifyProgram = parseAstProgram('scripts/th3-qualify.ts')
  if (
    hasMatchingAstNode(
      qualifyProgram,
      (node) => staticStringValue(node)?.includes('ratchet-baseline.json') === true,
    )
  ) {
    failures.push(
      'scripts/th3-qualify.ts must report live structured verdicts from runAstMutation instead of reading ratchet-baseline.json',
    )
  }
  const kernelDeclared = collectDeclaredNamesInAst(
    parseAstProgram('packages/durable-effects/src/kernel.ts'),
  )
  if (kernelDeclared.has('verdictToStepStatus') || kernelDeclared.has('buildReconciledStepPatch')) {
    failures.push(
      'packages/durable-effects/src/kernel.ts must delegate verdictToStepStatus/buildReconciledStepPatch to Tier-0 internal-utils.ts',
    )
  }
  return failures
}

function collectInterfacePropertyNames(decl: EstreeNode): Set<string> {
  const bodyNode = isEstreeNode(decl.body) ? decl.body : undefined
  const rawMembers = bodyNode !== undefined && Array.isArray(bodyNode.body) ? bodyNode.body : []
  const members = new Set<string>()
  for (const member of rawMembers) {
    if (isEstreeNode(member) && member.type === 'TSPropertySignature') {
      const keyName = readIdentifierName(member.key)
      if (keyName !== undefined) {
        members.add(keyName)
      }
    }
  }
  return members
}

function checkSessionControllerHostContract(): string[] {
  const failures: string[] = []
  const hostPath = 'packages/rondo-stacks/src/session-controller-host.ts'
  for (const stmt of programBody(parseAstProgram(hostPath))) {
    const decl = unwrapExportedDeclaration(stmt)
    if (
      decl?.type !== 'TSInterfaceDeclaration' ||
      readIdentifierName(decl.id) !== 'SessionControllerHost'
    ) {
      continue
    }
    const members = collectInterfacePropertyNames(decl)
    if (!members.has('runWork')) {
      failures.push(`${hostPath}: SessionControllerHost must expose structured runWork`)
    }
    for (const forbidden of ['setBusy', 'transitionPhase', 'nextRunSeq', 'getRunSeq']) {
      if (members.has(forbidden)) {
        failures.push(
          `${hostPath}: SessionControllerHost.${forbidden} is forbidden (use structured host.runWork tickets)`,
        )
      }
    }
  }
  return failures
}

function checkR59WriteCapabilityAuthority(): string[] {
  const failures: string[] = []
  for (const permitFile of [
    'packages/durable-effects/src/types.ts',
    'packages/durable-effects/src/claimed-attempt.ts',
  ]) {
    if (!existsSync(permitFile)) {
      continue
    }
    const program = parseAstProgram(permitFile)
    const hasForgeableSymbol = hasMatchingAstNode(program, (node) => {
      if (node.type !== 'CallExpression' || !isEstreeNode(node.callee)) {
        return false
      }
      if (extractCalledName(node.callee) !== 'for') {
        return false
      }
      const args = Array.isArray(node.arguments) ? node.arguments : []
      return args.some(
        (arg) =>
          isEstreeNode(arg) &&
          staticStringValue(arg) === '@tamesystems/durable-effects/ClaimedAttempt',
      )
    })
    if (hasForgeableSymbol) {
      failures.push(
        `${permitFile}: forgeable Symbol.for ClaimedAttempt brand is forbidden (use module-private revocable WeakSet)`,
      )
    }
  }
  const directWriteCalls = new Set([
    'uploadMediaObjectFile',
    'addMediaObjectText',
    'submitUbeReport',
    'printZpl',
  ])
  for (const file of sourceFiles('packages/rondo-stacks/src')) {
    if (isTest(file) || file === 'packages/rondo-stacks/src/durable-write-capability.ts') {
      continue
    }
    const { sourceText, program } = parseFileAst(file)
    walkAstNodes(program, (node) => {
      if (node.type !== 'CallExpression' || !isEstreeNode(node.callee)) {
        return
      }
      const calledName = extractCalledName(node.callee)
      if (calledName !== undefined && directWriteCalls.has(calledName)) {
        const start = typeof node.start === 'number' ? node.start : 0
        failures.push(
          `${file}:${lineOfOffset(sourceText, start)}: direct ${calledName}(...) call is forbidden outside packages/rondo-stacks/src/durable-write-capability.ts`,
        )
      }
    })
  }
  return failures
}

function checkR58WorkTicketsAndReceipts(): string[] {
  const failures: string[] = [
    ...checkSessionControllerHostContract(),
    ...checkR59WriteCapabilityAuthority(),
  ]
  const sessionPath = 'packages/rondo-stacks/src/stack-session.ts'
  const sessionProgram = parseAstProgram(sessionPath)
  const sessionDeclared = collectDeclaredNamesInAst(sessionProgram)
  if (sessionDeclared.has('matchesOwnerIdentity') || sessionDeclared.has('#matchesOwnerIdentity')) {
    failures.push(
      `${sessionPath}: matchesOwnerIdentity must be deleted — never hide blocking checkpoints, bulk ledgers, offline entries, or transaction runs on the active JournalStore scope`,
    )
  }
  if (!sessionDeclared.has('#runWork')) {
    failures.push(
      `${sessionPath}: StackSession must route foreground/bulk work through structured #runWork(kind, ticket) tickets`,
    )
  }
  for (const retired of ['#runPrintZpl', '#runPrintLabel']) {
    if (sessionDeclared.has(retired)) {
      failures.push(`${sessionPath}: ${retired} must stay extracted into session-print.ts`)
    }
  }
  const durableIndexPath = 'packages/durable-effects/src/index.ts'
  if (exportedSymbolSpans(durableIndexPath).has('runDurableSteps')) {
    failures.push(
      `${durableIndexPath}: unused runDurableSteps must remain retired from @tamesystems/durable-effects`,
    )
  }
  for (const receiptFile of [
    'packages/rondo-stacks/src/offline-queue.ts',
    'packages/rondo-stacks/src/transaction-runner.ts',
    'packages/rondo-stacks/src/transaction-foreach.ts',
  ]) {
    const program = parseAstProgram(receiptFile)
    const retainsTerminal = hasMatchingAstNode(
      program,
      (node) =>
        node.type === 'Property' &&
        readIdentifierName(node.key) === 'terminal' &&
        isEstreeNode(node.value) &&
        staticStringValue(node.value) === 'retain',
    )
    if (!retainsTerminal) {
      failures.push(
        `${receiptFile}: must retain terminal receipts (terminal: 'retain') until parent/outbox commit completes`,
      )
    }
  }
  return failures
}

function checkClaimTokenAuthority(): string[] {
  const failures: string[] = []
  const bulkExports = exportedSymbolSpans('packages/rondo-stacks/src/bulk-recovery.ts')
  for (const forbidden of [
    'clearMutationCheckpoint',
    'clearMutationCheckpointAsync',
    'clearMutationCheckpointByTokenAsync',
    'writeMutationCheckpoint',
    'writeMutationCheckpointAsync',
    'writeBulkLedger',
    'writeBulkLedgerAsync',
    'clearBulkLedger',
    'clearBulkLedgerAsync',
    'clearBulkLedgerByTokenAsync',
  ]) {
    if (bulkExports.has(forbidden)) {
      failures.push(
        `packages/rondo-stacks/src/bulk-recovery.ts: blind scope-only or dead write/clear API "${forbidden}" is forbidden (use runDurableEffect / attestAttempt via JournalStore)`,
      )
    }
  }
  if (
    exportedSymbolSpans('packages/rondo-stacks/src/mutation-checkpoint-journal.ts').has(
      'encodeMutationCheckpointAsJournal',
    )
  ) {
    failures.push(
      'packages/rondo-stacks/src/mutation-checkpoint-journal.ts: dead encodeMutationCheckpointAsJournal export is forbidden',
    )
  }
  for (const tokenFile of [
    'packages/rondo-stacks/src/offline-queue.ts',
    'packages/rondo-stacks/src/session-transactions.ts',
    'packages/rondo-stacks/src/bulk-recovery.ts',
  ]) {
    const hasFallback = hasMatchingAstNode(parseAstProgram(tokenFile), (node) => {
      if (
        node.type !== 'LogicalExpression' ||
        node.operator !== '??' ||
        !isEstreeNode(node.right)
      ) {
        return false
      }
      if (node.right.type !== 'MemberExpression') {
        return false
      }
      const obj = readIdentifierName(node.right.object)
      const prop = readIdentifierName(node.right.property)
      return (
        (obj === 'record' || obj === 'existing') && (prop === 'attemptId' || prop === 'revision')
      )
    })
    if (hasFallback) {
      failures.push(
        `${tokenFile}: token fallback "?? record/existing.(attemptId|revision)" is forbidden; require exact immutable tokens`,
      )
    }
  }
  const rendererPath = 'packages/rondo-stacks/src/StackRenderer.tsx'
  const usesUpdatedAt = hasMatchingAstNode(
    parseAstProgram(rendererPath),
    (node) =>
      node.type === 'MemberExpression' &&
      readIdentifierName(node.object) === 'pending' &&
      readIdentifierName(node.property) === 'updatedAt',
  )
  if (usesUpdatedAt) {
    failures.push(
      `${rendererPath}: reconcile attestation must bind to mutationCheckpointTokenKey(pending), never pending.updatedAt`,
    )
  }
  failures.push(...checkR58WorkTicketsAndReceipts())
  return failures
}

function checkDurableConvergenceAuthority(): string[] {
  const failures: string[] = []
  const journalDeclared = collectDeclaredNamesInAst(
    parseAstProgram('packages/rondo-stacks/src/mutation-journal.ts'),
  )
  if (journalDeclared.has('upsertJournalRunAsync')) {
    failures.push(
      'packages/rondo-stacks/src/mutation-journal.ts: last-writer-wins upsertJournalRunAsync is forbidden (use revision-checked commitJournalRunAsync)',
    )
  }
  const convergedDispatchers: readonly { readonly file: string; readonly required: string }[] = [
    { file: 'packages/rondo-stacks/src/session-bulk.ts', required: 'runDurableEffect' },
    { file: 'packages/rondo-stacks/src/transaction-runner.ts', required: 'runDurableEffect' },
    { file: 'packages/rondo-stacks/src/transaction-foreach.ts', required: 'runDurableEffect' },
    { file: 'packages/rondo-stacks/src/offline-queue.ts', required: 'runDurableEffect' },
    { file: 'packages/rondo-stacks/src/script-runner.ts', required: 'dispatchPreparedMutation' },
    { file: 'packages/rondo-stacks/src/session-print.ts', required: 'dispatchPreparedMutation' },
    { file: 'packages/rondo-stacks/src/session-print.ts', required: 'executeIntent' },
  ]
  for (const { file, required } of convergedDispatchers) {
    if (!collectAllCalledNamesInAst(parseAstProgram(file)).has(required)) {
      failures.push(
        `${file}: mutation path must route through @tamesystems/durable-effects (${required})`,
      )
    }
  }
  return failures
}

const JOURNAL_STORE_RECEIVER_NAMES = new Set([
  'store',
  'journalStore',
  'primary',
  'createStackMutationJournalStore',
  'createBrowserJournalStore',
  'createKeyValueJournalStore',
])

function isClearMemberProperty(member: EstreeNode): boolean {
  const prop = member.property
  if (!isEstreeNode(prop)) {
    return false
  }
  if (member.computed === false) {
    return prop.type === 'Identifier' && prop.name === 'clear'
  }
  return prop.type === 'Literal' && prop.value === 'clear'
}

function readClearReceiverName(obj: unknown): string | undefined {
  if (!isEstreeNode(obj)) {
    return undefined
  }
  if (obj.type === 'MemberExpression') {
    return readIdentifierName(obj.property)
  }
  if (obj.type === 'CallExpression') {
    return readIdentifierName(obj.callee)
  }
  return readIdentifierName(obj)
}

function isForbiddenClearCallNode(node: EstreeNode): boolean {
  if (node.type !== 'CallExpression' || !isEstreeNode(node.callee)) {
    return false
  }
  const callee = node.callee
  if (callee.type !== 'MemberExpression' || !isClearMemberProperty(callee)) {
    return false
  }
  const args = Array.isArray(node.arguments) ? node.arguments : []
  if (args.length > 0) {
    return true
  }
  const receiver = readClearReceiverName(callee.object)
  return receiver !== undefined && JOURNAL_STORE_RECEIVER_NAMES.has(receiver)
}

const DECL_ID_TYPES = new Set(['FunctionDeclaration', 'VariableDeclarator', 'ClassDeclaration'])
const DECL_KEY_TYPES = new Set(['MethodDefinition', 'PropertyDefinition'])

function readBestEffortClearDeclName(current: EstreeNode): string | undefined {
  let name: string | undefined
  if (DECL_ID_TYPES.has(current.type)) {
    name = readIdentifierName(current.id)
  } else if (DECL_KEY_TYPES.has(current.type)) {
    name = readIdentifierName(current.key)
  }
  return name !== undefined && name.startsWith('bestEffortClear') ? name : undefined
}

function checkSingleExternalJournalFile(file: string): string[] {
  const { sourceText, program } = parseFileCached(file)
  const violations: string[] = []
  let hasJournalRecordVersion = false
  const bestEffortClears = new Set<string>()
  walkAstNodes(program, (current) => {
    if (!hasJournalRecordVersion && readIdentifierName(current) === 'JOURNAL_RECORD_VERSION') {
      hasJournalRecordVersion = true
    }
    const clearDecl = readBestEffortClearDeclName(current)
    if (clearDecl !== undefined) {
      bestEffortClears.add(clearDecl)
    }
    if (isForbiddenClearCallNode(current)) {
      const start = typeof current.start === 'number' ? current.start : 0
      violations.push(
        `${file}:${lineOfOffset(sourceText, start)}: direct JournalStore.clear(...) is forbidden outside packages/durable-effects (use runDurableEffect({ terminal: 'release' }) or attestAttempt)`,
      )
    }
  })
  const out: string[] = []
  if (hasJournalRecordVersion) {
    out.push(
      `${file}: ad-hoc JOURNAL_RECORD_VERSION record construction belongs exclusively in packages/durable-effects (use createKeyValueJournalStore)`,
    )
  }
  for (const name of bestEffortClears) {
    out.push(
      `${file}: ad-hoc bestEffortClear* helper "${name}" is forbidden outside packages/durable-effects (use runDurableEffect({ terminal: 'release' }))`,
    )
  }
  out.push(...violations)
  return out
}

function checkExternalJournalStoreUsage(): string[] {
  const failures: string[] = []
  if (existsSync('packages/durable-effects/src/store-identity.ts')) {
    failures.push(
      'packages/durable-effects/src/store-identity.ts: in-process wrapper WeakMap registry must be deleted (use backend-scoped JournalStore.ownership)',
    )
  }
  if (
    collectDeclaredNamesInAst(parseAstProgram('packages/durable-effects/src/kernel.ts')).has(
      'activeDispatchesByStore',
    )
  ) {
    failures.push(
      'packages/durable-effects/src/kernel.ts: in-process activeDispatchesByStore WeakMap is forbidden (use JournalStore.ownership)',
    )
  }
  for (const root of ['packages/', 'apps/']) {
    for (const file of sourceFiles(root)) {
      if (isTest(file) || file.startsWith('packages/durable-effects/')) {
        continue
      }
      failures.push(...checkSingleExternalJournalFile(file))
    }
  }
  return failures
}

function checkJournalStoreAuthority(): string[] {
  const failures: string[] = checkExternalJournalStoreUsage()
  const mcjPath = 'packages/rondo-stacks/src/mutation-checkpoint-journal.ts'
  const mcjProgram = parseAstProgram(mcjPath)
  const mcjDeclared = collectDeclaredNamesInAst(mcjProgram)
  if (!collectAllCalledNamesInAst(mcjProgram).has('createKeyValueJournalStore')) {
    failures.push(
      `${mcjPath}: must delegate KV JournalStore creation to createKeyValueJournalStore`,
    )
  }
  for (const forbidden of ['BLOCKING_STATUSES', 'isUnresolvedJournalStatus']) {
    if (mcjDeclared.has(forbidden)) {
      failures.push(
        `${mcjPath}: duplicated durable-effects helper "${forbidden}" belongs exclusively in @tamesystems/durable-effects`,
      )
    }
  }
  const bulkPath = 'packages/rondo-stacks/src/bulk-recovery.ts'
  if (collectDeclaredNamesInAst(parseAstProgram(bulkPath)).has('isUnresolvedJournalStatus')) {
    failures.push(
      `${bulkPath}: duplicated blocking-status check "isUnresolvedJournalStatus" must import isBlockingStatus from @tamesystems/durable-effects`,
    )
  }
  failures.push(...checkClaimTokenAuthority())
  failures.push(...checkDurableConvergenceAuthority())
  const dispatchPath = 'packages/rondo-stacks/src/prepared-dispatch.ts'
  const derivesFromStoreDurability = hasMatchingAstNode(
    parseAstProgram(dispatchPath),
    (node) =>
      node.type === 'Property' &&
      readIdentifierName(node.key) === 'allowBestEffortMutations' &&
      hasMatchingAstNode(
        node.value,
        (inner) =>
          inner.type === 'MemberExpression' &&
          readIdentifierName(inner.object) === 'store' &&
          readIdentifierName(inner.property) === 'durability',
      ),
  )
  if (derivesFromStoreDurability) {
    failures.push(
      `${dispatchPath}: allowBestEffortMutations must come from explicit host policy (env.mutationDurability === 'accept-best-effort'), never store.durability`,
    )
  }
  return failures
}

const PROTOCOL_CITATION_RE =
  /^(?<file>[^#:]+)#(?<exportName>[A-Za-z_$][A-Za-z0-9_$]*):(?<start>\d+)(?:-(?<end>\d+))?$/

interface ParsedProtocolCitation {
  readonly file: string
  readonly exportName: string
  readonly start: number
  readonly end: number
}

function parseProtocolCitation(citation: string): ParsedProtocolCitation | undefined {
  const match = PROTOCOL_CITATION_RE.exec(citation)
  if (match?.groups === undefined) {
    return undefined
  }
  const file = match.groups['file'] ?? ''
  const exportName = match.groups['exportName'] ?? ''
  const startText = match.groups['start'] ?? '0'
  const endText = match.groups['end'] ?? startText
  return {
    file,
    exportName,
    start: Number.parseInt(startText, 10),
    end: Number.parseInt(endText, 10),
  }
}

function checkSingleProtocolCitation(
  rulesFile: string,
  key: string,
  citation: string,
  exportCache: Map<string, ReadonlyMap<string, { start: number; end: number }>>,
  lineCountCache: Map<string, number>,
): string | undefined {
  const parsed = parseProtocolCitation(citation)
  if (parsed === undefined) {
    return `${rulesFile}: citation "${key}" -> "${citation}" must use "path#exportName:start[-end]" format`
  }
  if (!existsSync(parsed.file)) {
    return `${rulesFile}: citation "${key}" references missing file "${parsed.file}"`
  }
  let exportsMap = exportCache.get(parsed.file)
  if (exportsMap === undefined) {
    exportsMap = exportedSymbolSpans(parsed.file)
    exportCache.set(parsed.file, exportsMap)
    lineCountCache.set(parsed.file, readFileSync(parsed.file, 'utf8').split(/\r?\n/).length)
  }
  const lineCount = lineCountCache.get(parsed.file) ?? 0
  if (parsed.start < 1 || parsed.end < parsed.start || parsed.end > lineCount) {
    return `${rulesFile}: citation "${key}" -> "${citation}" has out-of-range lines (file has ${lineCount} lines)`
  }
  const span = exportsMap.get(parsed.exportName)
  if (span === undefined) {
    return `${rulesFile}: citation "${key}" references unknown export "${parsed.exportName}" in "${parsed.file}"`
  }
  if (parsed.end < span.start || parsed.start > span.end) {
    return `${rulesFile}: citation "${key}" -> "${citation}" does not overlap export "${parsed.exportName}" (lines ${span.start}-${span.end})`
  }
  return undefined
}

function checkProtocolModelCitations(): string[] {
  const failures: string[] = []
  for (const retired of [
    'docs/models/stacks-bulk-protocol.json',
    'docs/models/stacks-bulk-protocol.rules.json',
  ]) {
    if (existsSync(retired)) {
      failures.push(
        `${retired}: retired parallel stacks-bulk-protocol model must be removed (single authority is docs/models/durable-effects-protocol.json)`,
      )
    }
  }
  const rulesFiles = existsSync('docs/models')
    ? readdirSync('docs/models')
        .filter((name) => name.endsWith('.rules.json'))
        .sort()
        .map((name) => `docs/models/${name}`)
    : []
  if (!rulesFiles.includes('docs/models/durable-effects-protocol.rules.json')) {
    failures.push(
      'docs/models/durable-effects-protocol.rules.json: missing canonical protocol rules file',
    )
  }
  const exportCache = new Map<string, ReadonlyMap<string, { start: number; end: number }>>()
  const lineCountCache = new Map<string, number>()
  for (const rulesFile of rulesFiles) {
    const parsed = JSON.parse(readFileSync(rulesFile, 'utf8')) as {
      readonly citations?: Readonly<Record<string, string | readonly string[]>>
    }
    const citations = parsed.citations ?? {}
    if (Object.keys(citations).length === 0) {
      failures.push(
        `${rulesFile}: protocol rules file must include non-empty file#exportName citations`,
      )
      continue
    }
    for (const [key, raw] of Object.entries(citations)) {
      const list = Array.isArray(raw) ? raw : [raw]
      for (const item of list) {
        const problem = checkSingleProtocolCitation(
          rulesFile,
          key,
          String(item),
          exportCache,
          lineCountCache,
        )
        if (problem !== undefined) {
          failures.push(problem)
        }
      }
    }
  }
  return failures
}

function updaterIgnoresCurrentDocument(fn: EstreeNode): boolean {
  const params = Array.isArray(fn.params) ? fn.params.filter(isEstreeNode) : []
  const first = params[0]
  const paramName = first !== undefined ? readIdentifierName(unwrapExpression(first)) : undefined
  if (paramName === undefined) {
    return true
  }
  let referenced = false
  walkAstNodes(fn.body, (entry) => {
    if (readIdentifierName(entry) === paramName) {
      referenced = true
    }
  })
  return !referenced
}

function isFunctionNode(node: EstreeNode): boolean {
  return node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression'
}

function commitCallArgumentViolations(
  file: string,
  line: number,
  args: readonly EstreeNode[],
): string[] {
  const failures: string[] = []
  if (args.length < 3) {
    failures.push(
      `${file}:${line}: commitOrchestrationEdit must carry a revision ticket and a current-document updater`,
    )
  }
  for (const arg of args.slice(1)) {
    const candidate = unwrapExpression(arg)
    if (isFunctionNode(candidate) && updaterIgnoresCurrentDocument(candidate)) {
      failures.push(
        `${file}:${line}: commitOrchestrationEdit updater commits a captured document instead of deriving from current`,
      )
    }
  }
  if (args.length < 3) {
    return failures
  }
  if (isFunctionNode(unwrapExpression(args[1] as EstreeNode))) {
    failures.push(
      `${file}:${line}: commitOrchestrationEdit must pass the revision ticket before the updater`,
    )
  }
  if (!isFunctionNode(unwrapExpression(args[2] as EstreeNode))) {
    failures.push(
      `${file}:${line}: commitOrchestrationEdit updater must be a current-document function`,
    )
  }
  return failures
}

/** Bans committing a document captured at gesture start instead of deriving from the current doc. */
function capturedDocumentCommitViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const program =
    programOverride ??
    (() => {
      const parsed = parseModuleAst(file, sourceText)
      return parsed.program
    })()
  if (program === undefined) {
    return [`${file}: could not parse source to check checked commit authority`]
  }
  const failures: string[] = []
  walkAstNodes(program, (node) => {
    if (node.type !== 'CallExpression' || !isEstreeNode(node.callee)) {
      return
    }
    if (extractCalledName(node.callee) !== 'commitOrchestrationEdit') {
      return
    }
    const args = Array.isArray(node.arguments) ? node.arguments.filter(isEstreeNode) : []
    failures.push(
      ...commitCallArgumentViolations(file, lineOfOffset(sourceText, node.start ?? 0), args),
    )
  })
  return failures
}

const VISUAL_STUDIO_ROOT = 'apps/studio/app/stacks/studio'
/** Studio files that own the history commit: every other caller must hold a revision ticket. */
const VISUAL_STUDIO_COMMIT_OWNERS: ReadonlySet<string> = new Set([
  `${VISUAL_STUDIO_ROOT}/visual-studio-state.ts`,
  `${VISUAL_STUDIO_ROOT}/VisualStudio.tsx`,
])

function objectArgumentKeys(call: EstreeNode): ReadonlySet<string> {
  const args = Array.isArray(call.arguments) ? call.arguments.filter(isEstreeNode) : []
  const first = args[0] === undefined ? undefined : unwrapExpression(args[0])
  const properties = Array.isArray(first?.properties) ? first.properties.filter(isEstreeNode) : []
  return new Set(
    properties.flatMap((property) =>
      isEstreeNode(property.key) ? [readIdentifierName(property.key) ?? ''] : [],
    ),
  )
}

/** Bans a Studio move, drag or drop that could commit a stack captured before a newer edit (M10 E4). */
function visualStudioCommitViolations(file: string, sourceText: string): string[] {
  const { program } = parseModuleAst(file, sourceText)
  if (program === undefined) {
    return [`${file}: could not parse source to check checked commit authority`]
  }
  const failures = capturedDocumentCommitViolations(file, sourceText, program)
  const required = new Map([
    ['startDeclarativeDrag', ['validateCommit']],
    ['commitVisualStudioMove', ['ticket', 'currentDocumentId', 'currentRevision', 'currentSpec']],
  ])
  const checkedCommits = new Set<EstreeNode>()
  walkAstNodes(program, (node) => {
    if (node.type !== 'CallExpression' || !isEstreeNode(node.callee)) {
      return
    }
    const name = extractCalledName(node.callee) ?? ''
    const line = lineOfOffset(sourceText, node.start ?? 0)
    const keys = objectArgumentKeys(node)
    for (const key of required.get(name) ?? []) {
      if (!keys.has(key)) {
        failures.push(`${file}:${line}: ${name} must pass ${key} so a stale stack is refused`)
      }
    }
    if (name === 'commitVisualStudioMove') {
      walkAstNodes(node, (inner) => {
        checkedCommits.add(inner)
      })
    }
  })
  walkAstNodes(program, (node) => {
    if (
      node.type === 'CallExpression' &&
      isEstreeNode(node.callee) &&
      extractCalledName(node.callee) === 'commitStudioSpec' &&
      !VISUAL_STUDIO_COMMIT_OWNERS.has(file) &&
      !checkedCommits.has(node)
    ) {
      const line = lineOfOffset(sourceText, node.start ?? 0)
      failures.push(
        `${file}:${line}: commitStudioSpec commits a captured document outside commitVisualStudioMove`,
      )
    }
  })
  return failures
}

/** Studio files that build drag candidates, found by what they call so a new builder is scanned too. */
function visualStudioCandidateBuilders(): readonly string[] {
  return sourceFiles(VISUAL_STUDIO_ROOT).filter(
    (file) =>
      !isTest(file) &&
      collectAllCalledNamesInAst(parseFileAst(file).program).has('enumerateDragCandidates'),
  )
}

const CANDIDATE_BUILDER_FILES: readonly string[] = [
  'packages/rondo-orchestrator/src/flow-tree.ts',
  'packages/rondo-orchestrator/src/canvas-command.ts',
  'packages/rondo-orchestrator/src/draft-workspace.ts',
  'packages/rondo-orchestrator/src/form-recorder.ts',
  'packages/rondo-orchestrator/src/groovy-lex.ts',
  'packages/rondo-stacks/src/drag-candidates.ts',
]

const CANDIDATE_BUILDER_FORBIDDEN_IMPORTS: readonly string[] = [
  '@tamesystems/rondo-ui',
  'remix/',
  'react',
  'declarative-drag',
  'drag-sampler',
  'drag-choice',
  'flow-layout',
]

const CANDIDATE_BUILDER_DOM_IDENTIFIERS = new Set([
  'document',
  'window',
  'HTMLElement',
  'Element',
  'DOMRect',
  'getBoundingClientRect',
  'querySelector',
  'querySelectorAll',
  'offsetWidth',
  'offsetHeight',
  'clientWidth',
  'clientHeight',
  'requestAnimationFrame',
])

function candidateBuilderViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const failures: string[] = []
  for (const specifier of imports(sourceText)) {
    if (
      CANDIDATE_BUILDER_FORBIDDEN_IMPORTS.some(
        (prefix) =>
          specifier === prefix ||
          specifier.startsWith(`${prefix}/`) ||
          specifier.startsWith(prefix),
      )
    ) {
      failures.push(`${file}: candidate builder may not import ${specifier}`)
    }
  }
  const program =
    programOverride ??
    (() => {
      const parsed = parseModuleAst(file, sourceText)
      return parsed.program
    })()
  if (program === undefined) {
    return [...failures, `${file}: could not parse candidate builder source`]
  }
  walkAstNodes(program, (node) => {
    let name: string | undefined
    if (node.type === 'Identifier') {
      name = readIdentifierName(node)
    } else if (node.type === 'MemberExpression') {
      name = readIdentifierName(node.property)
    }
    if (name !== undefined && CANDIDATE_BUILDER_DOM_IDENTIFIERS.has(name)) {
      failures.push(`${file}: candidate builder references DOM/geometry identifier ${name}`)
    }
  })
  return failures
}

function checkCanvasCommandAuthority(): string[] {
  const failures: string[] = []
  const workbenchPath = 'packages/rondo-orchestrator/src/workbench-doc.ts'
  const plannerPath = 'packages/rondo-orchestrator/src/canvas-command.ts'
  const workbenchProgram = parseAstProgram(workbenchPath)
  const applyDecl = findNamedFunctionDecl(workbenchProgram, 'applyCanvasCommand')
  if (applyDecl === undefined) {
    failures.push(`${workbenchPath}: missing single canvas dispatch applyCanvasCommand`)
  } else if (!collectAllCalledNamesInAst(applyDecl).has('planCanvasCommand')) {
    failures.push(`${workbenchPath}: applyCanvasCommand must route through planCanvasCommand`)
  }
  const plannerProgram = parseAstProgram(plannerPath)
  const planDecl = findNamedFunctionDecl(plannerProgram, 'planCanvasCommand')
  if (planDecl === undefined) {
    failures.push(`${plannerPath}: missing planCanvasCommand`)
  } else {
    const called = collectAllCalledNamesInAst(planDecl)
    if (!called.has('isCanvasTicketCurrent')) {
      failures.push(`${plannerPath}: planCanvasCommand must check isCanvasTicketCurrent`)
    }
  }
  return failures
}

function checkCheckedCommitAuthority(): string[] {
  const failures: string[] = []
  const orchestratorRoot = 'packages/rondo-orchestrator/src'
  const checkedApiFile = `${orchestratorRoot}/workbench-doc.ts`
  const directCommitCalls = new Set([
    'editOrchestrationDoc',
    'transferOrchestrationStep',
    'editComponentDoc',
  ])
  for (const file of sourceFiles(orchestratorRoot)) {
    if (isTest(file)) {
      continue
    }
    const { sourceText, program } = parseFileAst(file)
    failures.push(...capturedDocumentCommitViolations(file, sourceText, program))
    if (file === checkedApiFile) {
      continue
    }
    const called = collectAllCalledNamesInAst(program)
    for (const name of directCommitCalls) {
      if (called.has(name)) {
        failures.push(
          `${file}: commits through ${name} directly; route every edit through the checked commit API`,
        )
      }
    }
  }
  const checkedProgram = parseFileAst(checkedApiFile).program
  for (const name of [
    'commitTicketedOrchestrationEdit',
    'commitTicketedComponentEdit',
    'commitTicketedStepMove',
  ]) {
    const decl = findNamedFunctionDecl(checkedProgram, name)
    if (decl === undefined) {
      failures.push(`${checkedApiFile}: missing checked commit API ${name}`)
      continue
    }
    if (!collectAllCalledNamesInAst(decl).has('isWorkbenchEditTicketCurrent')) {
      failures.push(
        `${checkedApiFile}: ${name} must check isWorkbenchEditTicketCurrent (session, load, identity and revision)`,
      )
    }
  }
  return failures
}

function checkSessionScopeFabrication(): string[] {
  const sessionPath = 'packages/rondo-stacks/src/stack-session.ts'
  const sessionProgram = parseAstProgram(sessionPath)
  const hasForbiddenSessionScope = hasMatchingAstNode(sessionProgram, (node) => {
    if (node.type === 'PrivateIdentifier' && node.name === 'effectScopeId') {
      return true
    }
    if (node.type === 'TemplateElement') {
      const raw = (node.value as { raw?: unknown } | undefined)?.raw
      return typeof raw === 'string' && raw.includes('::mcu:')
    }
    return (
      node.type === 'Literal' && typeof node.value === 'string' && node.value.includes('::mcu:')
    )
  })
  return hasForbiddenSessionScope
    ? [
        `${sessionPath}: ad-hoc #effectScopeId / "::mcu:" scope fabrication is forbidden (use Tier-0 scope-key.ts EffectScope)`,
      ]
    : []
}

function checkScopeBuilderFile(file: string, functions: readonly string[]): string[] {
  const failures: string[] = []
  const program = parseAstProgram(file)
  const importsScopeKey =
    collectProgramValueImports(program).get('./scope-key.ts')?.has('effectScopeKey') ?? false
  if (!importsScopeKey) {
    failures.push(`${file}: must import effectScopeKey from ./scope-key.ts`)
  }
  for (const fnName of functions) {
    const decl = findNamedFunctionDecl(program, fnName)
    const callsEffectScopeKey =
      decl !== undefined && collectCallNamesInAst(decl).has('effectScopeKey')
    if (!callsEffectScopeKey) {
      failures.push(
        `${file}: ${fnName} must delegate to Tier-0 effectScopeKey(...) instead of raw dot concatenation`,
      )
    }
  }
  return failures
}

function checkExecutionEnvelopeWiring(): string[] {
  const txCtrlPath = 'packages/rondo-stacks/src/session-transactions.ts'
  const importedFromEnvelope =
    collectProgramValueImports(parseAstProgram(txCtrlPath)).get('./execution-envelope.ts') ??
    new Set<string>()
  return [
    'buildOfflineExecutionEnvelope',
    'buildTransactionExecutionEnvelope',
    'verifyOfflineExecutionEnvelope',
    'verifyTransactionExecutionEnvelope',
  ]
    .filter((req) => !importedFromEnvelope.has(req))
    .map((req) => `${txCtrlPath}: must import ${req} from ./execution-envelope.ts`)
}

function checkEffectScopeKeyAuthority(): string[] {
  const buildersByFile: readonly {
    readonly file: string
    readonly functions: readonly string[]
  }[] = [
    {
      file: 'packages/rondo-stacks/src/mutation-checkpoint-journal.ts',
      functions: ['mutationCheckpointScopeKey', 'bulkLedgerScopeKey'],
    },
    {
      file: 'packages/rondo-stacks/src/offline-queue.ts',
      functions: ['offlineEntryScopeKey', 'offlineItemScopeKey'],
    },
    {
      file: 'packages/rondo-stacks/src/mutation-journal.ts',
      functions: [
        'transactionRunScopeKey',
        'transactionStepScopeKey',
        'transactionSubUnitScopeKey',
        'transactionBlobScopeKey',
        'transactionPrintScopeKey',
      ],
    },
    {
      file: 'packages/rondo-stacks/src/script-runner.ts',
      functions: [],
    },
  ]
  return [
    ...checkSessionScopeFabrication(),
    ...buildersByFile.flatMap((spec) => checkScopeBuilderFile(spec.file, spec.functions)),
    ...checkExecutionEnvelopeWiring(),
  ]
}

function checkVerifiabilityLedgers(): string[] {
  const failures: string[] = [...checkTier0Purity(), ...checkProtocolModelCitations()]
  const manifest = loadTier0Manifest()
  failures.push(...checkRatchetBaseline('docs/verifiability/ratchet-baseline.json', manifest))
  return failures
}

function checkStudioDistHasNoTestSentinels(): string[] {
  const distDir = 'apps/studio/dist'
  if (!existsSync(distDir)) {
    return []
  }
  const sentinels = ['e1:operating-context', '__RONDO_QUALIFY', '__RONDO_INTENT_PROBE']
  const failures: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`
      if (entry.isDirectory()) {
        walk(path)
      } else if (entry.isFile()) {
        const text = readFileSync(path, 'utf8')
        for (const sentinel of sentinels) {
          if (text.includes(sentinel)) {
            failures.push(`${path}: built studio dist contains forbidden sentinel "${sentinel}"`)
          }
        }
      }
    }
  }
  walk(distDir)
  return failures
}

function checkWriteCapabilityQualificationHooks(capFile: string): string[] {
  const failures: string[] = []
  const capSource = readFileSync(capFile, 'utf8')
  for (const forbidden of [
    '__RONDO_QUALIFY_OBSERVE__',
    '__RONDO_QUALIFY_HOLD_BEFORE_HANDOFF__',
    '__RONDO_INTENT_PROBE__',
    '__RONDO_OUTBOUND_INTENT_PROBE__',
    'describeQualifyIntent',
    'readQualifyHook',
  ]) {
    if (capSource.includes(forbidden)) {
      failures.push(
        `${capFile}: qualification hook "${forbidden}" is forbidden in production write capability`,
      )
    }
  }
  return failures
}

function checkR64bCanonicalJsonAndIntentAuthority(): string[] {
  const failures: string[] = []
  const canonFile = 'packages/durable-effects/src/canonical-json.ts'

  for (const root of ['packages/durable-effects/src', 'packages/rondo-stacks/src']) {
    for (const file of sourceFiles(root)) {
      if (isTest(file) || file === canonFile) {
        continue
      }
      const declared = collectDeclaredNamesInAst(parseAstProgram(file))
      for (const dup of ['fnv1aHex', 'canonicalizeValue']) {
        if (declared.has(dup)) {
          failures.push(
            `${file}: duplicate ${dup} declaration is forbidden (use packages/durable-effects/src/canonical-json.ts)`,
          )
        }
      }
    }
  }

  if (
    collectAllCalledNamesInAst(
      parseAstProgram('packages/rondo-stacks/src/read-snapshot-store.ts'),
    ).has('localeCompare')
  ) {
    failures.push(
      'packages/rondo-stacks/src/read-snapshot-store.ts: locale-dependent localeCompare canonicalizer is forbidden (use canonicalJson from @tamesystems/durable-effects)',
    )
  }

  const capFile = 'packages/rondo-stacks/src/durable-write-capability.ts'
  const capExports = exportedSymbolSpans(capFile)
  if (!capExports.has('executeIntent')) {
    failures.push(`${capFile}: must expose single exhaustive executeIntent(attempt, transports)`)
  }
  const studioExports = [
    'compileStudioImportStageIntent',
    'compileStudioImportCommitIntent',
    'compileStudioDebugStepIntent',
    'compileStudioWorkflowActionIntent',
    'compileStudioGitPullRequestIntent',
    'compileIgnitionProjectPushIntent',
    'runStudioDurableIntent',
  ]
  for (const name of studioExports.filter((name) => !capExports.has(name))) {
    failures.push(`${capFile}: missing Studio gateway export "${name}"`)
  }
  const allowedCapExports = new Set([
    ...studioExports,
    'compileOrchestrationWriteIntent',
    'compileFormServiceWriteIntent',
    'compileMediaObjectTextIntent',
    'compileMediaObjectUploadIntent',
    'compileUbeSubmitIntent',
    'compileLabelPrintIntent',
    'compileTagWriteIntent',
    'isDurableWriteIntent',
    'extractClaimedWriteIntent',
    'executeIntent',
  ])
  for (const name of capExports.keys()) {
    if (!allowedCapExports.has(name)) {
      failures.push(
        `${capFile}: unexpected runtime export "${name}" (only intent compilers + single executeIntent are permitted)`,
      )
    }
  }
  failures.push(...checkWriteCapabilityQualificationHooks(capFile))
  return failures
}

function checkR64bBulkAdmission(): string[] {
  const failures: string[] = []
  const sessionDeclared = collectDeclaredNamesInAst(
    parseAstProgram('packages/rondo-stacks/src/stack-session.ts'),
  )
  if (sessionDeclared.has('dismissRecoveredBulk')) {
    failures.push(
      'packages/rondo-stacks/src/stack-session.ts: dismissRecoveredBulk is forbidden (use explicit revision-bound acknowledgeRecoveredBulk via #runWork)',
    )
  }
  if (sessionDeclared.has('resolveHostIdentity') || sessionDeclared.has('#activeHostIdentity')) {
    failures.push(
      'packages/rondo-stacks/src/stack-session.ts: resolveHostIdentity / #activeHostIdentity are forbidden (use SessionExecutionEnvelope / sessionEnvelopeIdentityKey)',
    )
  }
  const bulkRecProgram = parseAstProgram('packages/rondo-stacks/src/bulk-recovery.ts')
  const hasAbsentFallback = hasMatchingAstNode(
    bulkRecProgram,
    (node) =>
      node.type === 'LogicalExpression' &&
      node.operator === '??' &&
      isEstreeNode(node.left) &&
      node.left.type === 'MemberExpression' &&
      readIdentifierName(node.left.object) === 'options' &&
      readIdentifierName(node.left.property) === 'verdict' &&
      isEstreeNode(node.right) &&
      staticStringValue(node.right) === 'absent',
  )
  if (hasAbsentFallback) {
    failures.push(
      'packages/rondo-stacks/src/bulk-recovery.ts: default "absent" fallback in resolveBulkLedgerAsync is forbidden',
    )
  }
  const bulkImports = collectProgramValueImports(
    parseAstProgram('packages/rondo-stacks/src/session-bulk.ts'),
  )
  if (!(bulkImports.get('./identity-key.ts')?.has('buildRowIdentityKey') ?? false)) {
    failures.push(
      'packages/rondo-stacks/src/session-bulk.ts: must bind bulk row identity via identity-key.ts buildRowIdentityKey',
    )
  }
  if (!(bulkImports.get('./invoke-binding.ts')?.has('compileBindingWriteIntent') ?? false)) {
    failures.push(
      'packages/rondo-stacks/src/session-bulk.ts: must compile frozen DurableWriteIntent via compileBindingWriteIntent before claim',
    )
  }
  return failures
}

function checkR64bEnvelopeAdmission(): string[] {
  const failures: string[] = []
  const txCtrlProgram = parseAstProgram('packages/rondo-stacks/src/session-transactions.ts')
  if (
    hasMatchingAstNode(
      txCtrlProgram,
      (node) => node.type === 'Property' && readIdentifierName(node.key) === 'requireEnvelope',
    )
  ) {
    failures.push(
      'packages/rondo-stacks/src/session-transactions.ts: call-site requireEnvelope flags are forbidden (execution envelopes are required unconditionally)',
    )
  }
  const hostProgram = parseAstProgram('packages/rondo-stacks/src/session-controller-host.ts')
  for (const retired of ['ownerIdentity', 'getActiveHostIdentity']) {
    if (
      hasMatchingAstNode(
        hostProgram,
        (node) =>
          (node.type === 'TSPropertySignature' || node.type === 'TSMethodSignature') &&
          readIdentifierName(node.key) === retired,
      )
    ) {
      failures.push(
        `packages/rondo-stacks/src/session-controller-host.ts: retired "${retired}" is forbidden (use ticket.envelope / getActiveEnvelope)`,
      )
    }
  }
  return failures
}

function checkR64aServletAndIgnitionBoundaries(): string[] {
  const failures: string[] = []

  const requiredDelegations: readonly [string, readonly string[]][] = [
    [
      'packages/jde-ais/src/media-objects.ts',
      ['classifyMediaObjectUploadReply', 'classifyMediaObjectTextReply'],
    ],
    ['packages/jde-ais/src/ube.ts', ['classifyUbeSubmitReply']],
    ['packages/rondo-stacks/src/invoke-binding.ts', ['classifyFormServiceReply']],
  ]
  for (const [file, symbols] of requiredDelegations) {
    const wireImports = collectProgramValueImports(parseAstProgram(file)).get(
      '@tamesystems/jde-wire',
    )
    for (const symbol of symbols) {
      if (!(wireImports?.has(symbol) ?? false)) {
        failures.push(`${file} must delegate ${symbol} to @tamesystems/jde-wire`)
      }
    }
  }

  const ignRuntimeProgram = parseAstProgram('packages/rondo-ignition-web/src/runtime-env.ts')
  if (collectDeclaredNamesInAst(ignRuntimeProgram).has('localLocks')) {
    failures.push(
      'packages/rondo-ignition-web/src/runtime-env.ts must not re-introduce client localLocks re-entry bypass',
    )
  }
  const hasZeroArgDefaultEnv = hasMatchingAstNode(
    ignRuntimeProgram,
    (node) =>
      node.type === 'CallExpression' &&
      isEstreeNode(node.callee) &&
      readIdentifierName(node.callee) === 'defaultStackRuntimeEnv' &&
      Array.isArray(node.arguments) &&
      node.arguments.length === 0,
  )
  if (hasZeroArgDefaultEnv) {
    failures.push(
      'packages/rondo-ignition-web/src/runtime-env.ts must pass a unique client nonce to defaultStackRuntimeEnv',
    )
  }
  return failures
}

function checkTier0ManifestAllowlistRules(): string[] {
  const failures: string[] = []
  const manifest = loadTier0Manifest() as unknown as {
    readonly purityRules?: Record<string, unknown>
  }
  if (!Array.isArray(manifest.purityRules?.['allowedGlobals'])) {
    failures.push(
      'docs/verifiability/tier0-manifest.json: purityRules must use explicit allowedGlobals allowlist',
    )
  } else if (manifest.purityRules['allowedGlobals'].includes('WeakSet')) {
    failures.push(
      'docs/verifiability/tier0-manifest.json: WeakSet must not be in Tier-0 allowedGlobals (use local Set inside pure functions)',
    )
  }
  if (manifest.purityRules !== undefined && 'forbiddenGlobals' in manifest.purityRules) {
    failures.push(
      'docs/verifiability/tier0-manifest.json: retired forbiddenGlobals denylist must be removed in favor of allowedGlobals',
    )
  }
  const archProgram = parseAstProgram('scripts/architecture.test.ts')
  if (
    collectProgramValueImports(archProgram)
      .get('./tier0-purity.ts')
      ?.has('checkKernelSourceAst') === true
  ) {
    failures.push(
      'scripts/architecture.test.ts: shadow checkKernelSourceAst Tier-0 purity checks are forbidden (docs/verifiability/tier0-manifest.json is the sole Tier-0 authority)',
    )
  }
  return failures
}

function checkR65VerifiabilityAndCheckRegistry(): string[] {
  const failures = checkTier0ManifestAllowlistRules()
  const astMutateProgram = parseAstProgram('scripts/ast-mutate.ts')
  if (collectAllCalledNamesInAst(astMutateProgram).has('localeCompare')) {
    failures.push(
      'scripts/ast-mutate.ts: locale-dependent localeCompare is forbidden (use compareCodePoints from ./oxc-ast.ts)',
    )
  }
  if (
    hasMatchingAstNode(
      astMutateProgram,
      (node) =>
        (node.type === 'TSPropertySignature' || node.type === 'Property') &&
        readIdentifierName(node.key) === 'fallbackDir',
    )
  ) {
    failures.push(
      'scripts/ast-mutate.ts: retired fallbackDir wider-suite credit option must stay removed',
    )
  }
  for (const consumer of [
    'scripts/release.ts',
    'scripts/th3-qualify.ts',
    'scripts/smoke-stacks.ts',
    'scripts/package-classic-page.ts',
    'scripts/browser-ltl.ts',
  ]) {
    if (!collectProgramValueImports(parseAstProgram(consumer)).has('./check-registry.ts')) {
      failures.push(
        `${consumer}: must import canonical steps or dist/ digest verification from ./check-registry.ts`,
      )
    }
  }
  for (const scriptFile of ['scripts/tier0-purity.ts', 'scripts/ast-mutate.ts']) {
    if (!collectProgramValueImports(parseAstProgram(scriptFile)).has('./oxc-ast.ts')) {
      failures.push(`${scriptFile}: must share AST parsing/helpers via ./oxc-ast.ts`)
    }
  }
  return failures
}

function checkR64cProtocolTraceAuthority(): string[] {
  const failures: string[] = []
  const conformFile = 'scripts/protocol-conform.ts'
  const conformProgram = parseAstProgram(conformFile)
  const conformDeclared = collectDeclaredNamesInAst(conformProgram)
  for (const retired of ['setRemoteCommitted', '#fallbackCommittedAttempts']) {
    if (conformDeclared.has(retired)) {
      failures.push(`${conformFile}: retired synthetic observer fallback "${retired}" is forbidden`)
    }
  }
  const hasDuplicateTraceFields = hasMatchingAstNode(conformProgram, (node) => {
    if (
      node.type !== 'TSInterfaceDeclaration' ||
      readIdentifierName(node.id) !== 'RecordedProtocolTrace'
    ) {
      return false
    }
    return hasMatchingAstNode(
      node,
      (child) =>
        child.type === 'TSPropertySignature' &&
        (readIdentifierName(child.key) === 'steps' ||
          readIdentifierName(child.key) === 'activeHolderAtEnd'),
    )
  })
  if (hasDuplicateTraceFields) {
    failures.push(
      `${conformFile}: RecordedProtocolTrace must carry ONE canonical jsonl stream (no duplicate steps / activeHolderAtEnd fields)`,
    )
  }
  return failures
}

function checkR64cProtocolTrace(): string[] {
  return checkR64cProtocolTraceAuthority()
}

function checkR64d0DispatchAuthorityAndPorts(): string[] {
  const failures: string[] = []
  const retiredLeaseSymbols = new Set(['getActiveLockLease', 'activeLeases'])
  for (const file of [
    'packages/rondo-ignition-web/src/runtime-env.ts',
    'packages/rondo-host/src/ignition-gateway-client.ts',
  ]) {
    const declared = collectDeclaredNamesInAst(parseAstProgram(file))
    for (const symbol of retiredLeaseSymbols) {
      if (declared.has(symbol)) {
        failures.push(
          `${file}: ambient LIFO lease helper "${symbol}" is forbidden (thread explicit DispatchLockFence via ClaimedAttempt.fence / KeyValueMutationOptions.fence)`,
        )
      }
    }
  }
  const invokeImports = collectProgramValueImports(
    parseAstProgram('packages/rondo-stacks/src/invoke-binding.ts'),
  )
  if (invokeImports.get('@tamesystems/durable-effects')?.has('canonicalJson') === true) {
    failures.push(
      'packages/rondo-stacks/src/invoke-binding.ts: post-claim canonicalJson intent recompilation is forbidden (execute claimed intent directly via executeIntent)',
    )
  }
  if (
    invokeImports.get('./durable-write-capability.ts')?.has('extractClaimedWriteIntent') === true
  ) {
    failures.push(
      'packages/rondo-stacks/src/invoke-binding.ts: post-claim extractClaimedWriteIntent comparison is forbidden (execute claimed intent directly via executeIntent)',
    )
  }
  const catalogImports = collectProgramValueImports(
    parseAstProgram('packages/rondo-stacks/src/jde-catalog.ts'),
  )
  if (catalogImports.get('./durable-write-capability.ts')?.has('executeIntent') !== true) {
    failures.push(
      'packages/rondo-stacks/src/jde-catalog.ts: publishJdeStackSpec/rollbackJdeStackVersion must route through executeIntent',
    )
  }
  return failures
}

function checkR64d1IgnitionGatewayFencingAndStrictCas(): string[] {
  const failures: string[] = []
  const runtimeEnvPath = 'packages/rondo-ignition-web/src/runtime-env.ts'
  const runtimeEnvAst = parseAstProgram(runtimeEnvPath)
  const runtimeImports = collectProgramValueImports(runtimeEnvAst)
  if (
    runtimeImports.get('@tamesystems/durable-effects')?.has('createCasKeyValueJournalStore') !==
    true
  ) {
    failures.push(
      `${runtimeEnvPath}: Ignition runtime env must use strict server-side CAS store (createCasKeyValueJournalStore)`,
    )
  }
  const hasAcceptBestEffort = hasMatchingAstNode(
    runtimeEnvAst,
    (node) =>
      node.type === 'Property' &&
      readIdentifierName(node.key) === 'mutationDurability' &&
      isEstreeNode(node.value) &&
      staticStringValue(node.value) === 'accept-best-effort',
  )
  if (hasAcceptBestEffort) {
    failures.push(
      `${runtimeEnvPath}: Ignition graduated to durability:'strict'; mutationDurability:'accept-best-effort' is forbidden`,
    )
  }

  const routeCorePath =
    'packages/rondo-ignition-module/gateway/src/main/java/com/e1pages/ignition/stacks/gateway/E1StacksRouteCore.java'
  const routeCoreSrc = readFileSync(routeCorePath, 'utf8')
  if (routeCoreSrc.includes('fence.requested()')) {
    failures.push(
      `${routeCorePath}: optional fence.requested() unfenced fallback is forbidden (require operation-bound fencing on durable invokes and checkpoint mutations)`,
    )
  }
  if (!routeCoreSrc.includes('admitDurableDispatch(')) {
    failures.push(
      `${routeCorePath}: durable AIS invokes must atomically admit via checkpointStore.admitDurableDispatch(...)`,
    )
  }

  const checkpointStorePath =
    'packages/rondo-ignition-module/gateway/src/main/java/com/e1pages/ignition/stacks/gateway/CheckpointStore.java'
  const checkpointStoreSrc = readFileSync(checkpointStorePath, 'utf8')
  if (/clock\.millis\(\)[\s\S]{0,400}runImmediateTransaction\(/.test(checkpointStoreSrc)) {
    failures.push(
      `${checkpointStorePath}: clock.millis() must be sampled INSIDE runImmediateTransaction (BEGIN IMMEDIATE), never before acquiring the transaction lock`,
    )
  }

  const ignWorkflow = readFileSync('.github/workflows/ignition-module.yml', 'utf8')
  for (const requiredPath of ['packages/durable-effects/**', 'packages/rondo-stacks/**']) {
    if (!ignWorkflow.includes(requiredPath)) {
      failures.push(
        `.github/workflows/ignition-module.yml: missing required path filter "${requiredPath}"`,
      )
    }
  }
  return failures
}

function checkR64d2EnvelopeVerifierAuthority(): string[] {
  const failures: string[] = []
  const envelopePath = 'packages/rondo-stacks/src/execution-envelope.ts'
  const envelopeAst = parseAstProgram(envelopePath)
  const verifierHasFallback = hasMatchingAstNode(envelopeAst, (node) => {
    if (node.type !== 'FunctionDeclaration') {
      return false
    }
    const name = readIdentifierName(node['id'])
    if (
      name !== 'verifyOfflineExecutionEnvelope' &&
      name !== 'verifyTransactionExecutionEnvelope'
    ) {
      return false
    }
    return hasMatchingAstNode(
      node,
      (inner) =>
        inner.type === 'CallExpression' &&
        readIdentifierName(inner['callee']) === 'buildSessionExecutionEnvelope',
    )
  })
  if (verifierHasFallback) {
    failures.push(
      `${envelopePath}: verifyOfflineExecutionEnvelope/verifyTransactionExecutionEnvelope must require currentEnvelope directly (dual-union buildSessionExecutionEnvelope fallback is forbidden)`,
    )
  }
  const txCtrlPath = 'packages/rondo-stacks/src/session-transactions.ts'
  const txCtrlImports =
    collectProgramValueImports(parseAstProgram(txCtrlPath)).get('./execution-envelope.ts') ??
    new Set<string>()
  if (!txCtrlImports.has('verifySessionExecutionEnvelope')) {
    failures.push(`${txCtrlPath}: must import verifySessionExecutionEnvelope`)
  }
  if (txCtrlImports.has('buildSessionExecutionEnvelope')) {
    failures.push(
      `${txCtrlPath}: buildSessionExecutionEnvelope fallback is forbidden (use non-optional ticket.envelope)`,
    )
  }
  const hostPath = 'packages/rondo-stacks/src/session-controller-host.ts'
  if (
    findInterfacePropOptional(parseAstProgram(hostPath), 'SessionWorkTicket', 'envelope') === true
  ) {
    failures.push(
      `${hostPath}: SessionWorkTicket.envelope must be non-optional SessionExecutionEnvelope`,
    )
  }
  return failures
}

function checkR64d2OperatorCommandsAndEnvelopeAuthority(): string[] {
  const failures = checkR64d2EnvelopeVerifierAuthority()
  const sessionPath = 'packages/rondo-stacks/src/stack-session.ts'
  const sessionDeclared = collectDeclaredNamesInAst(parseAstProgram(sessionPath))
  for (const required of ['executeOperatorCommand', '#captureEpochTicket', '#advanceEpoch']) {
    if (!sessionDeclared.has(required)) {
      failures.push(`${sessionPath}: StackSession must declare ${required}`)
    }
  }
  for (const retired of [
    '#resolveAckVerdict',
    '#acknowledgingReconcileToken',
    '#isCurrentScopeEpoch',
  ]) {
    if (sessionDeclared.has(retired)) {
      failures.push(`${sessionPath}: retired ${retired} is forbidden`)
    }
  }
  const epochRefs = readFileSync(sessionPath, 'utf8').match(/this\.#sessionEpoch/g) ?? []
  if (epochRefs.length > 3) {
    failures.push(
      `${sessionPath}: scattered hand-written #sessionEpoch comparisons are forbidden (found ${epochRefs.length}, expected <= 3 encapsulated inside #advanceEpoch and #captureEpochTicket)`,
    )
  }
  const rendererPath = 'packages/rondo-stacks/src/StackRenderer.tsx'
  if (readFileSync(rendererPath, 'utf8').includes('I checked JD Edwards — continue')) {
    failures.push(
      `${rendererPath}: Continue-without-verdict reconcile button is forbidden (require explicit confirmed/absent/discard verdict)`,
    )
  }
  return failures
}

const E2E_IMPORT_ALLOWLIST: ReadonlySet<string> = new Set([
  '@playwright/test',
  '@tamesystems/e2e-world/testing',
  '@tamesystems/rondo-contracts',
])

function e2eImportViolation(file: string, specifier: string): string | undefined {
  if (isBuiltin(specifier) || E2E_IMPORT_ALLOWLIST.has(specifier)) {
    return undefined
  }
  if (specifier.startsWith('.') && !specifier.includes('..')) {
    const target = posix.normalize(posix.join(dirname(file), specifier))
    if (target === 'e2e' || target.startsWith('e2e/')) {
      return undefined
    }
  }
  return `${file}: e2e may only import @playwright/test, @tamesystems/e2e-world/testing, @tamesystems/rondo-contracts, or node builtins (found ${specifier})`
}

function checkE2eBlackBoxImports(): string[] {
  if (!existsSync('e2e')) {
    return []
  }
  const failures: string[] = []
  for (const file of sourceFiles('e2e')) {
    for (const specifier of imports(readFileSync(file, 'utf8'))) {
      const violation = e2eImportViolation(file, specifier)
      if (violation !== undefined) {
        failures.push(violation)
      }
    }
  }
  return failures
}

function checkE2eNoEvaluateOrSleeps(): string[] {
  if (!existsSync('e2e')) {
    return []
  }
  const failures: string[] = []
  for (const file of sourceFiles('e2e')) {
    const source = stripComments(readFileSync(file, 'utf8'))
    if (/\bevaluate\s*\(/.test(source)) {
      failures.push(
        `${file}: page.evaluate is forbidden in e2e journeys (geometry-only exception is not used)`,
      )
    }
    if (/\b(?:sleep|delay|setTimeout|waitForTimeout)\s*\(/.test(source)) {
      failures.push(
        `${file}: sleeps/delays are forbidden in e2e journeys; wait on World events or accessible UI`,
      )
    }
  }
  return failures
}

function checkProductionIsolatedFromE2eWorld(): string[] {
  const failures: string[] = []
  for (const root of ['apps', 'packages']) {
    for (const file of sourceFiles(root)) {
      if (isTest(file) || file.startsWith('packages/e2e-world/')) {
        continue
      }
      for (const specifier of imports(readFileSync(file, 'utf8'))) {
        if (specifier.startsWith('@tamesystems/e2e-world')) {
          failures.push(`${file}: production code may not import ${specifier}`)
          continue
        }
        if (!specifier.startsWith('.')) {
          continue
        }
        const target = posix.normalize(posix.join(dirname(file), specifier))
        if (target.startsWith('packages/e2e-world/') || target.startsWith('e2e/')) {
          failures.push(`${file}: production code may not reach test-only ${target}`)
        }
      }
    }
  }
  return failures
}

function checkE2eWorldExportsTestOnlyEntry(): string[] {
  const manifestPath = 'packages/e2e-world/package.json'
  if (!existsSync(manifestPath)) {
    return [`${manifestPath}: missing e2e-world package manifest`]
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    readonly exports?: Record<string, unknown>
  }
  const exports = manifest.exports ?? {}
  const keys = Object.keys(exports)
  const failures: string[] = []
  if (keys.length !== 1 || keys[0] !== './testing') {
    failures.push(
      `${manifestPath}: e2e-world must export only the test-only "./testing" entry (found ${keys.join(', ')})`,
    )
  }
  if (exports['./testing'] !== './src/testing.ts') {
    failures.push(`${manifestPath}: "./testing" must point at ./src/testing.ts`)
  }
  return failures
}

function checkBlobStoreConformanceRegistration(): string[] {
  const contractPath = 'packages/rondo-stacks/src/blob-store.contract.test.ts'
  if (!existsSync(contractPath)) {
    return [`${contractPath}: missing shared StackBlobStore conformance suite`]
  }
  const contractSource = readFileSync(contractPath, 'utf8')
  const factories = new Set<string>()
  for (const file of sourceFiles('packages/rondo-stacks/src')) {
    if (isTest(file)) {
      continue
    }
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(
      /\bexport\s+(?:async\s+)?function\s+((?:create|make|build)\w*BlobStore\w*)\b/g,
    )) {
      const name = match[1]
      if (name !== undefined) {
        factories.add(name)
      }
    }
    for (const match of source.matchAll(
      /\bexport\s+const\s+((?:create|make|build)\w*BlobStore\w*)\b/g,
    )) {
      const name = match[1]
      if (name !== undefined) {
        factories.add(name)
      }
    }
    for (const match of source.matchAll(
      /\bclass\s+([A-Za-z0-9_]*BlobStore[A-Za-z0-9_]*)\s+implements\s+StackBlobStore\b/g,
    )) {
      const name = match[1]
      if (name !== undefined) {
        factories.add(name)
      }
    }
  }
  const failures: string[] = []
  for (const name of factories) {
    if (!contractSource.includes(name)) {
      failures.push(
        `${contractPath}: StackBlobStore adapter "${name}" must register in the shared conformance suite`,
      )
    }
  }
  return failures
}

const DISPLAY_ONLY_OIDC_SYMBOLS = new Set(['extractOidcUser', 'DisplayOnlyIdentity'])
const DISPLAY_ONLY_OIDC_IDENTITY_ALLOWLIST: ReadonlySet<string> = new Set([
  'packages/jde-ais/src/oidc.ts',
  'packages/jde-ais/src/auth.ts',
  'packages/jde-ais/src/index.ts',
  'packages/rondo-host/src/index.ts',
  'packages/jde/src/ais-auth.ts',
])

function displayOnlyOidcIdentityViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const program =
    programOverride ??
    (() => {
      const parsed = parseModuleAst(file, sourceText)
      return parsed.program
    })()
  if (program === undefined) {
    return [`${file}: could not parse source to check display-only OIDC identity usage`]
  }
  if (DISPLAY_ONLY_OIDC_IDENTITY_ALLOWLIST.has(file)) {
    return []
  }
  const failures: string[] = []
  walkAstNodes(program, (node) => {
    const name = readIdentifierName(node)
    if (name === undefined || !DISPLAY_ONLY_OIDC_SYMBOLS.has(name)) {
      return
    }
    const line = lineOfOffset(sourceText, typeof node.start === 'number' ? node.start : 0)
    failures.push(
      `${file}:${line}: display-only OIDC identity symbol "${name}" is forbidden outside the display-only allowlist; never use unverified JWT claims for authorization, permission, role, environment or trust decisions`,
    )
  })
  return failures
}

function interfaceMemberNames(interfaceDecl: EstreeNode): Set<string> {
  const body = isEstreeNode(interfaceDecl.body) ? interfaceDecl.body : undefined
  const rawMembers = body !== undefined && Array.isArray(body.body) ? body.body : []
  const names = new Set<string>()
  for (const member of rawMembers) {
    if (
      isEstreeNode(member) &&
      (member.type === 'TSPropertySignature' || member.type === 'TSMethodSignature')
    ) {
      const name = readIdentifierName(member.key)
      if (name !== undefined) {
        names.add(name)
      }
    }
  }
  return names
}

function checkDisplayOnlyOidcIdentityContract(): string[] {
  const failures: string[] = []
  const oidcPath = 'packages/jde-ais/src/oidc.ts'
  const oidcProgram = parseAstProgram(oidcPath)
  const extractFn = findNamedFunctionDecl(oidcProgram, 'extractOidcUser')
  if (extractFn === undefined) {
    failures.push(`${oidcPath}: missing extractOidcUser function`)
  } else if (
    !hasMatchingAstNode(
      extractFn['returnType'],
      (node) => readIdentifierName(node) === 'DisplayOnlyIdentity',
    )
  ) {
    failures.push(
      `${oidcPath}: extractOidcUser must declare a DisplayOnlyIdentity return type, never EnterpriseUser`,
    )
  }
  const exchangeFn = findNamedFunctionDecl(oidcProgram, 'exchangeOidcAuthorizationCode')
  if (
    exchangeFn !== undefined &&
    !hasMatchingAstNode(
      exchangeFn['returnType'],
      (node) => readIdentifierName(node) === 'DisplayOnlyIdentity',
    )
  ) {
    failures.push(
      `${oidcPath}: exchangeOidcAuthorizationCode.user must be typed DisplayOnlyIdentity, never EnterpriseUser`,
    )
  }
  const displayIdentity = programBody(oidcProgram)
    .map((stmt) => unwrapExportedDeclaration(stmt))
    .find(
      (decl) =>
        decl?.type === 'TSInterfaceDeclaration' &&
        readIdentifierName(decl.id) === 'DisplayOnlyIdentity',
    )
  if (displayIdentity === undefined) {
    failures.push(`${oidcPath}: missing branded DisplayOnlyIdentity interface`)
  } else {
    const members = interfaceMemberNames(displayIdentity)
    if (!members.has('displayOnly')) {
      failures.push(`${oidcPath}: DisplayOnlyIdentity must carry the displayOnly brand`)
    }
    for (const forbidden of ['role', 'roles', 'udoAuthority']) {
      if (members.has(forbidden)) {
        failures.push(
          `${oidcPath}: DisplayOnlyIdentity must not expose decision field "${forbidden}"`,
        )
      }
    }
  }
  const userPath = 'packages/jde-ais/src/orchestration.ts'
  const enterpriseUser = programBody(parseAstProgram(userPath))
    .map((stmt) => unwrapExportedDeclaration(stmt))
    .find(
      (decl) =>
        decl?.type === 'TSInterfaceDeclaration' && readIdentifierName(decl.id) === 'EnterpriseUser',
    )
  if (
    enterpriseUser === undefined ||
    !hasMatchingAstNode(
      enterpriseUser,
      (node) =>
        node.type === 'TSPropertySignature' &&
        readIdentifierName(node.key) === 'displayOnly' &&
        node.optional === true,
    )
  ) {
    failures.push(
      `${userPath}: EnterpriseUser must reject DisplayOnlyIdentity via an optional displayOnly?: never brand conflict`,
    )
  }
  return failures
}

/** Keeps unverified OIDC claim identity display-only: branded type plus importer allowlist scan. */
function checkDisplayOnlyOidcIdentity(): string[] {
  const failures = [...checkDisplayOnlyOidcIdentityContract()]
  for (const root of ['apps', 'packages']) {
    for (const file of sourceFiles(root)) {
      if (isTest(file) || DISPLAY_ONLY_OIDC_IDENTITY_ALLOWLIST.has(file)) {
        continue
      }
      const { sourceText, program } = parseFileAst(file)
      failures.push(...displayOnlyOidcIdentityViolations(file, sourceText, program))
    }
  }
  return failures
}

const RETIRED_DRAG_IDENTIFIERS: ReadonlySet<string> = new Set([
  'pickClosestTarget',
  'startLegacyDrag',
  'sampleSpeculativeTargets',
  'StartDragOptions',
  'DragCandidate',
  'SampledTarget',
])

function isFunctionInit(declaration: EstreeNode): boolean {
  if (!isEstreeNode(declaration.init)) {
    return false
  }
  const initType = unwrapExpression(declaration.init).type
  return initType === 'ArrowFunctionExpression' || initType === 'FunctionExpression'
}

function variableDeclarationFunctionNames(decl: EstreeNode): string[] {
  if (!Array.isArray(decl.declarations)) {
    return []
  }
  const names: string[] = []
  for (const declaration of decl.declarations) {
    if (!isEstreeNode(declaration) || !isFunctionInit(declaration)) {
      continue
    }
    const name = readIdentifierName(declaration.id)
    if (name !== undefined) {
      names.push(name)
    }
  }
  return names
}

function exportedRuntimeFunctionNamesFromDeclaration(decl: EstreeNode | undefined): string[] {
  if (decl?.type === 'FunctionDeclaration') {
    const name = readIdentifierName(decl.id)
    return name === undefined ? [] : [name]
  }
  if (decl?.type === 'VariableDeclaration') {
    return variableDeclarationFunctionNames(decl)
  }
  return []
}

function exportedRuntimeFunctionNamesFromSpecifiers(stmt: EstreeNode): string[] {
  const specifiers = Array.isArray(stmt.specifiers) ? stmt.specifiers : []
  const names: string[] = []
  for (const specifier of specifiers) {
    if (!isEstreeNode(specifier) || specifier.exportKind === 'type') {
      continue
    }
    const name = readIdentifierName(specifier.exported) ?? readIdentifierName(specifier.local)
    if (name !== undefined) {
      names.push(name)
    }
  }
  return names
}

function collectExportedRuntimeFunctionNames(program: EstreeNode): readonly string[] {
  const names: string[] = []
  for (const stmt of programBody(program)) {
    if (stmt.type !== 'ExportNamedDeclaration' || stmt.exportKind === 'type') {
      continue
    }
    names.push(...exportedRuntimeFunctionNamesFromDeclaration(unwrapExportedDeclaration(stmt)))
    names.push(...exportedRuntimeFunctionNamesFromSpecifiers(stmt))
  }
  return names
}

/** Enforces one sampler-port drag entry point and bans retired legacy drag APIs. */
function dragEntryPointViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const program =
    programOverride ??
    (() => {
      const parsed = parseModuleAst(file, sourceText)
      return parsed.program
    })()
  if (program === undefined) {
    return [`${file}: could not parse source to check drag entry point authority`]
  }
  const failures: string[] = []
  const retiredNames = new Set<string>()
  walkAstNodes(program, (node) => {
    if (node.type !== 'Identifier') {
      return
    }
    const name = readIdentifierName(node)
    if (name !== undefined && RETIRED_DRAG_IDENTIFIERS.has(name)) {
      retiredNames.add(name)
    }
  })
  for (const name of [...retiredNames].sort(compareCodePoints)) {
    failures.push(`${file}: retired legacy drag API "${name}" is forbidden`)
  }
  const exportedFunctions = collectExportedRuntimeFunctionNames(program)
  if (file === 'packages/rondo-ui/src/declarative-drag.ts') {
    const entryPoints = [...new Set(exportedFunctions)].sort(compareCodePoints)
    if (entryPoints.length !== 1 || entryPoints[0] !== 'startDeclarativeDrag') {
      failures.push(
        `${file}: must export exactly one drag entry point (startDeclarativeDrag), found: ${entryPoints.join(', ') || 'none'}`,
      )
    }
  }
  if (file.startsWith('packages/rondo-ui/src/')) {
    for (const name of exportedFunctions) {
      if (name !== 'startDeclarativeDrag' && /^(?:start|launch|begin)[A-Za-z0-9]*Drag/.test(name)) {
        failures.push(`${file}: second drag entry point "${name}" is forbidden`)
      }
    }
  }
  return failures
}

function checkSingleDragEntryPoint(): string[] {
  const failures: string[] = []
  for (const root of [
    'packages/rondo-ui/src',
    'packages/rondo-orchestrator/src',
    'apps/studio/app/stacks/studio',
  ]) {
    for (const file of sourceFiles(root)) {
      if (isTest(file)) {
        continue
      }
      const { sourceText, program } = parseFileAst(file)
      failures.push(...dragEntryPointViolations(file, sourceText, program))
    }
  }
  return failures
}

const UNIQUE_TOKEN_ID_PACKAGE_SRC: readonly string[] = [
  'packages/rondo-stacks/src',
  'packages/durable-effects/src',
]

const RETIRED_PRODUCTION_NAMES: readonly string[] = [
  'withFallbackScopeMutex',
  'verifyLegacyTransactionContext',
  'legacyOwnerIdentity',
  'readBlockingScopeWithLegacyFallback',
  'readClaimWithLegacyFallback',
  'readLegacyJournalRunsAsync',
  'readLegacyOfflineQueueAsync',
  'createLayeredJournalStore',
]

const COUNTER_NAME_RE = /(?:counter|seq|sequence)/i

function isMemberCallNode(node: EstreeNode, objectName: string, propertyName: string): boolean {
  if (node.type !== 'CallExpression' || !isEstreeNode(node.callee)) {
    return false
  }
  const callee = unwrapExpression(node.callee)
  if (callee.type !== 'MemberExpression' || callee.computed === true) {
    return false
  }
  return (
    readIdentifierName(callee.object) === objectName &&
    readIdentifierName(callee.property) === propertyName
  )
}

function isDateNowCallNode(node: EstreeNode): boolean {
  return isMemberCallNode(node, 'Date', 'now')
}

function isRandomEntropyCallNode(node: EstreeNode): boolean {
  if (node.type !== 'CallExpression' || !isEstreeNode(node.callee)) {
    return false
  }
  const callee = unwrapExpression(node.callee)
  if (callee.type !== 'MemberExpression' || callee.computed === true) {
    return false
  }
  const property = readIdentifierName(callee.property)
  if (property === 'randomUUID' || property === 'getRandomValues' || property === 'randomBytes') {
    return true
  }
  if (property !== 'random' || !isEstreeNode(callee.object)) {
    return false
  }
  return readIdentifierName(unwrapExpression(callee.object)) === 'Math'
}

function expressionReferencesAnyName(node: unknown, names: ReadonlySet<string>): boolean {
  return hasMatchingAstNode(
    node,
    (entry) =>
      entry.type === 'Identifier' && typeof entry.name === 'string' && names.has(entry.name),
  )
}

interface TokenPatternContext {
  readonly timestampNames: ReadonlySet<string>
  readonly counterNames: ReadonlySet<string>
  readonly entropyNames: ReadonlySet<string>
}

function collectTokenPatternContext(program: EstreeNode): TokenPatternContext {
  const timestampNames = new Set<string>()
  const counterNames = new Set<string>()
  const entropyNames = new Set<string>()
  walkAstNodes(program, (node) => {
    if (node.type === 'VariableDeclarator') {
      const name = readIdentifierName(node.id)
      if (name === undefined) {
        return
      }
      if (hasMatchingAstNode(node.init, isDateNowCallNode)) {
        timestampNames.add(name)
      }
      if (hasMatchingAstNode(node.init, isRandomEntropyCallNode)) {
        entropyNames.add(name)
      }
      if (COUNTER_NAME_RE.test(name)) {
        counterNames.add(name)
      }
      return
    }
    if (node.type === 'UpdateExpression') {
      const name = readIdentifierName(node.argument)
      if (name !== undefined) {
        counterNames.add(name)
      }
      return
    }
    if (node.type === 'AssignmentExpression' && node.operator === '+=') {
      const name = readIdentifierName(node.left)
      if (name !== undefined) {
        counterNames.add(name)
      }
    }
  })
  return { timestampNames, counterNames, entropyNames }
}

function readTemplateRawText(node: EstreeNode): string {
  const quasis = Array.isArray(node.quasis) ? node.quasis.filter(isEstreeNode) : []
  return quasis
    .map((quasi) => {
      const value = quasi.value
      if (typeof value !== 'object' || value === null) {
        return ''
      }
      const raw = (value as { readonly raw?: unknown }).raw
      if (typeof raw === 'string') {
        return raw
      }
      const cooked = (value as { readonly cooked?: unknown }).cooked
      return typeof cooked === 'string' ? cooked : ''
    })
    .join('')
}

function isNonUniqueAttemptIdTemplate(node: EstreeNode, context: TokenPatternContext): boolean {
  if (node.type !== 'TemplateLiteral') {
    return false
  }
  if (readTemplateRawText(node).includes('mc-')) {
    return true
  }
  const expressions = Array.isArray(node.expressions) ? node.expressions.filter(isEstreeNode) : []
  if (expressions.length < 2) {
    return false
  }
  const hasTimestamp = expressions.some(
    (expression) =>
      hasMatchingAstNode(expression, isDateNowCallNode) ||
      expressionReferencesAnyName(expression, context.timestampNames),
  )
  if (!hasTimestamp) {
    return false
  }
  const hasCounter = expressions.some((expression) =>
    hasMatchingAstNode(
      expression,
      (entry) =>
        entry.type === 'Identifier' &&
        typeof entry.name === 'string' &&
        (context.counterNames.has(entry.name) || COUNTER_NAME_RE.test(entry.name)),
    ),
  )
  if (!hasCounter) {
    return false
  }
  const hasEntropy = expressions.some(
    (expression) =>
      hasMatchingAstNode(expression, isRandomEntropyCallNode) ||
      expressionReferencesAnyName(expression, context.entropyNames),
  )
  return !hasEntropy
}

function nonUniqueAttemptIdViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const program = programOverride ?? parseModuleAst(file, sourceText).program
  if (program === undefined) {
    return [`${file}: could not parse source to check non-unique attempt IDs`]
  }
  const context = collectTokenPatternContext(program)
  return hasMatchingAstNode(program, (node) => isNonUniqueAttemptIdTemplate(node, context))
    ? [`${file}: non-unique "mc-<ms>-<seq>" attempt IDs are forbidden; use createUniqueToken()`]
    : []
}

function checkUniqueAttemptIdAuthority(): string[] {
  const failures: string[] = []
  for (const root of UNIQUE_TOKEN_ID_PACKAGE_SRC) {
    for (const file of sourceFiles(root)) {
      if (isTest(file)) {
        continue
      }
      const { sourceText, program } = parseFileCached(file)
      failures.push(...nonUniqueAttemptIdViolations(file, sourceText, program))
    }
  }
  return failures
}

function collectExportedNamesFromProgram(program: EstreeNode): Set<string> {
  const names = new Set<string>()
  for (const stmt of programBody(program)) {
    if (stmt.type === 'ExportNamedDeclaration') {
      for (const name of collectDeclaredExportNames(stmt)) {
        names.add(name)
      }
    }
  }
  return names
}

function invokeBindingExportViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const program = programOverride ?? parseModuleAst(file, sourceText).program
  if (program === undefined) {
    return [`${file}: could not parse source to check untyped invokeBinding export`]
  }
  return collectExportedNamesFromProgram(program).has('invokeBinding')
    ? [
        `${file}: legacy untyped invokeBinding export is forbidden; use invokeQuery / invokeMutation`,
      ]
    : []
}

function checkInvokeBindingExportAuthority(): string[] {
  const failures: string[] = []
  for (const root of ['packages', 'apps']) {
    for (const file of sourceFiles(root)) {
      if (isTest(file)) {
        continue
      }
      const { sourceText, program } = parseFileCached(file)
      failures.push(...invokeBindingExportViolations(file, sourceText, program))
    }
  }
  return failures
}

function retiredProductionNameViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const program = programOverride ?? parseModuleAst(file, sourceText).program
  if (program === undefined) {
    return [`${file}: could not parse source to check retired names`]
  }
  const declared = collectDeclaredNamesInAst(program)
  const exported = collectExportedNamesFromProgram(program)
  return RETIRED_PRODUCTION_NAMES.filter((name) => declared.has(name) || exported.has(name)).map(
    (name) => `${file}: retired "${name}" is forbidden`,
  )
}

function checkRetiredNameAuthority(): string[] {
  const failures: string[] = []
  for (const root of ['packages', 'apps']) {
    for (const file of sourceFiles(root)) {
      if (isTest(file)) {
        continue
      }
      const { sourceText, program } = parseFileCached(file)
      failures.push(...retiredProductionNameViolations(file, sourceText, program))
    }
  }
  return failures
}

interface ExpectAssertion {
  readonly matcher: string
  /** `resolves` / `rejects`: the matcher sees the settled value, not the subject expression. */
  readonly settles: boolean
  readonly subject: EstreeNode
  readonly expected: EstreeNode | undefined
}

const EXPECT_MODIFIERS: ReadonlySet<string> = new Set(['not', 'resolves', 'rejects'])

/** Walks `.not` / `.resolves` / `.rejects` back to the `expect(...)` call. */
function expectChainRoot(
  target: unknown,
): { readonly root: EstreeNode; readonly settles: boolean } | undefined {
  let current = target
  let settles = false
  while (isEstreeNode(current) && current.type === 'MemberExpression') {
    const modifier = readIdentifierName(current.property)
    if (modifier === undefined || !EXPECT_MODIFIERS.has(modifier)) {
      return undefined
    }
    settles ||= modifier !== 'not'
    current = current.object
  }
  return isEstreeNode(current) && current.type === 'CallExpression'
    ? { root: current, settles }
    : undefined
}

/** `''` for `expect(...)`, the member name for `expect.soft(...)` / `expect.poll(...)`. */
function expectVariant(callee: unknown): string | undefined {
  if (!isEstreeNode(callee)) {
    return undefined
  }
  if (callee.type === 'MemberExpression') {
    return readIdentifierName(callee.object) === 'expect'
      ? readIdentifierName(callee.property)
      : undefined
  }
  return readIdentifierName(callee) === 'expect' ? '' : undefined
}

function firstArgument(call: EstreeNode): EstreeNode | undefined {
  const first: unknown = Array.isArray(call.arguments) ? call.arguments[0] : undefined
  return isEstreeNode(first) ? first : undefined
}

/** Reads `expect(subject)[.not].matcher(expected)`, including `expect.soft` and `expect.poll`. */
function readExpectAssertion(node: EstreeNode): ExpectAssertion | undefined {
  if (node.type !== 'CallExpression' || !isEstreeNode(node.callee)) {
    return undefined
  }
  const matcher = extractCalledName(node.callee)
  const chain = expectChainRoot(node.callee.object)
  if (matcher === undefined || chain === undefined) {
    return undefined
  }
  const variant = expectVariant(chain.root.callee)
  const subject = firstArgument(chain.root)
  if (variant === undefined || subject === undefined) {
    return undefined
  }
  return {
    matcher,
    settles: chain.settles,
    subject,
    expected: firstArgument(node),
  }
}

const EQUALITY_MATCHERS: ReadonlySet<string> = new Set([
  'toBe',
  'toEqual',
  'toStrictEqual',
  'toMatchObject',
])

/**
 * Canonical text of a pure reference (`a`, `a.b?.c`, `this.#d`, `rows[0]`). Calls and literals
 * return `undefined`: `expect(f()).toBe(f())` evaluates twice and can fail.
 */
function referenceKey(node: unknown): string | undefined {
  if (!isEstreeNode(node)) {
    return undefined
  }
  const inner = unwrapExpression(node)
  if (inner.type === 'ThisExpression') {
    return 'this'
  }
  if (inner.type === 'PrivateIdentifier') {
    return `#${String(inner.name)}`
  }
  if (inner.type !== 'MemberExpression') {
    return readIdentifierName(inner)
  }
  const object = referenceKey(inner.object)
  if (object === undefined) {
    return undefined
  }
  if (inner.computed !== true) {
    const property = referenceKey(inner.property)
    return property === undefined ? undefined : `${object}.${property}`
  }
  const index = isEstreeNode(inner.property) ? unwrapExpression(inner.property) : undefined
  const key = index?.type === 'Literal' ? JSON.stringify(index.value) : referenceKey(index)
  return key === undefined ? undefined : `${object}[${key}]`
}

/** R10.4: a binding check must compare independent sources, never a value with itself. */
function selfComparisonViolations(
  file: string,
  sourceText: string,
  program: EstreeNode | undefined = parseModuleAst(file, sourceText).program,
): string[] {
  if (program === undefined) {
    return [`${file}: could not parse source to check self-comparison assertions`]
  }
  const failures: string[] = []
  walkAstNodes(program, (node) => {
    const assertion = readExpectAssertion(node)
    if (assertion === undefined || assertion.settles || !EQUALITY_MATCHERS.has(assertion.matcher)) {
      return
    }
    const subject = referenceKey(assertion.subject)
    if (subject !== undefined && subject === referenceKey(assertion.expected)) {
      failures.push(
        `${file}:${lineOfOffset(sourceText, node.start ?? 0)}: self-comparison assertion "${subject}" ${assertion.matcher} itself (compare independent sources)`,
      )
    }
  })
  return failures
}

function checkNoSelfComparisonAssertions(): string[] {
  const failures: string[] = []
  for (const root of ['apps', 'packages', 'scripts', 'e2e']) {
    for (const file of sourceFiles(root)) {
      if (!isTest(file) && !/\.spec\.tsx?$/.test(file)) {
        continue
      }
      const { sourceText, program } = parseFileCached(file)
      failures.push(...selfComparisonViolations(file, sourceText, program))
    }
  }
  return failures
}

const UI_LOCATOR_CALL = /^(?:getBy|locator$|frameLocator$)/
const WORLD_DESTINATION_PROPERTIES: ReadonlySet<string> = new Set(['state', 'wireLog'])
const WORLD_EVENT_CALLS: ReadonlySet<string> = new Set(['waitForEvent', 'armBarrier'])

function isFunctionLike(node: EstreeNode): boolean {
  return isFunctionNode(node) || node.type === 'FunctionDeclaration'
}

function returnedExpressions(node: unknown): EstreeNode[] {
  if (Array.isArray(node)) {
    return node.flatMap(returnedExpressions)
  }
  if (!isEstreeNode(node) || isFunctionLike(node)) {
    return []
  }
  if (node.type === 'ReturnStatement') {
    return isEstreeNode(node.argument) ? [node.argument] : []
  }
  return Object.values(node).flatMap((child) =>
    typeof child === 'object' && child !== null ? returnedExpressions(child) : [],
  )
}

/** Child fields whose value flows into the value of each expression kind. */
const VALUE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  NewExpression: ['arguments'],
  AwaitExpression: ['argument'],
  UnaryExpression: ['argument'],
  SpreadElement: ['argument'],
  BinaryExpression: ['left', 'right'],
  LogicalExpression: ['left', 'right'],
  ConditionalExpression: ['consequent', 'alternate'],
  ArrayExpression: ['elements'],
  ObjectExpression: ['properties'],
  Property: ['value'],
  TemplateLiteral: ['expressions'],
}

function callReadsDestination(call: EstreeNode, derived: ReadonlySet<string>): boolean {
  const callee = isEstreeNode(call.callee) ? unwrapExpression(call.callee) : undefined
  if (callee === undefined) {
    return false
  }
  const name = extractCalledName(callee) ?? ''
  if (UI_LOCATOR_CALL.test(name)) {
    return false
  }
  const worldEvent =
    callee.type === 'MemberExpression' &&
    readIdentifierName(callee.object) === 'world' &&
    WORLD_EVENT_CALLS.has(name)
  return worldEvent || readsDestination([callee, call.arguments], derived)
}

function memberReadsDestination(member: EstreeNode, derived: ReadonlySet<string>): boolean {
  const worldRead =
    readIdentifierName(member.object) === 'world' &&
    WORLD_DESTINATION_PROPERTIES.has(readIdentifierName(member.property) ?? '')
  return worldRead || readsDestination(member.object, derived)
}

function functionReturnsDestination(fn: EstreeNode, derived: ReadonlySet<string>): boolean {
  const body = isEstreeNode(fn.body) ? fn.body : undefined
  return readsDestination(
    body?.type === 'BlockStatement' ? returnedExpressions(body.body) : body,
    derived,
  )
}

/**
 * True when the value of `node` comes from what landed in the World: `world.state`, `world.wireLog`,
 * a World event, or a local binding / helper return that derives from one. UI locators never do,
 * even when World data selects them.
 */
function readsDestination(node: unknown, derived: ReadonlySet<string>): boolean {
  if (Array.isArray(node)) {
    return node.some((entry) => readsDestination(entry, derived))
  }
  if (!isEstreeNode(node)) {
    return false
  }
  const inner = unwrapExpression(node)
  if (isFunctionLike(inner)) {
    return functionReturnsDestination(inner, derived)
  }
  switch (inner.type) {
    case 'Identifier':
      return derived.has(String(inner.name))
    case 'MemberExpression':
      return memberReadsDestination(inner, derived)
    case 'CallExpression':
      return callReadsDestination(inner, derived)
    default:
      return (VALUE_FIELDS[inner.type] ?? []).some((field) =>
        readsDestination(inner[field], derived),
      )
  }
}

function patternNames(pattern: unknown): string[] {
  const names: string[] = []
  walkAstNodes(pattern, (node) => {
    const name = readIdentifierName(node)
    if (name !== undefined) {
      names.push(name)
    }
  })
  return names
}

/** Names bound (anywhere in the file) to destination values, and helpers that return them. */
function destinationBindings(program: EstreeNode): ReadonlySet<string> {
  const bindings: { readonly names: readonly string[]; readonly value: unknown }[] = []
  walkAstNodes(program, (node) => {
    if (node.type === 'VariableDeclarator') {
      bindings.push({ names: patternNames(node.id), value: node.init })
    } else if (node.type === 'AssignmentExpression') {
      bindings.push({ names: patternNames(node.left), value: node.right })
    } else if (node.type === 'FunctionDeclaration') {
      bindings.push({ names: patternNames(node.id), value: node })
    }
  })
  const derived = new Set<string>()
  let size = -1
  while (size !== derived.size) {
    size = derived.size
    for (const { names, value } of bindings) {
      if (readsDestination(value, derived)) {
        for (const name of names) {
          derived.add(name)
        }
      }
    }
  }
  return derived
}

/** R10.4: a journey proves where the effect landed, so UI text alone is never enough. */
function destinationTruthViolations(file: string, sourceText: string): string[] {
  const { program } = parseModuleAst(file, sourceText)
  if (program === undefined) {
    return [`${file}: could not parse journey to check destination assertions`]
  }
  const derived = destinationBindings(program)
  const assertsDestination = hasMatchingAstNode(program, (node) => {
    const assertion = readExpectAssertion(node)
    return assertion !== undefined && readsDestination(assertion.subject, derived)
  })
  return assertsDestination
    ? []
    : [
        `${file}: journey asserts only UI text; expect(...) on world.state, world.wireLog or a World event`,
      ]
}

function checkJourneyDestinationTruth(): string[] {
  const journeys = sourceFiles('e2e/journeys').filter((file) =>
    /\/j\d+-[^/]*\.spec\.ts$/.test(file),
  )
  if (journeys.length === 0) {
    return ['e2e/journeys: no j*.spec.ts journey specs found']
  }
  return journeys.flatMap((file) => destinationTruthViolations(file, readFileSync(file, 'utf8')))
}

const SESSION_CONTROLLER_RETIRED_SYMBOLS: ReadonlySet<string> = new Set([
  '#effectScopeId',
  'dismissRecoveredBulk',
  'resolveHostIdentity',
  '#activeHostIdentity',
  '#runPrintZpl',
  '#runPrintLabel',
  'matchesOwnerIdentity',
  '#matchesOwnerIdentity',
  '#resolveAckVerdict',
  '#acknowledgingReconcileToken',
  '#isCurrentScopeEpoch',
  // Controllers compare epochs through ticket.isCurrent(), never the session's private counter.
  '#sessionEpoch',
])

function literalText(node: EstreeNode): string | undefined {
  const value =
    node.type === 'TemplateElement'
      ? (node.value as { raw?: unknown } | undefined)?.raw
      : node.value
  return (node.type === 'TemplateElement' || node.type === 'Literal') && typeof value === 'string'
    ? value
    : undefined
}

function retiredSessionSymbol(node: EstreeNode): string | undefined {
  if (node.type === 'Identifier' || node.type === 'PrivateIdentifier') {
    const name = `${node.type === 'PrivateIdentifier' ? '#' : ''}${String(node.name)}`
    return SESSION_CONTROLLER_RETIRED_SYMBOLS.has(name) ? name : undefined
  }
  return literalText(node)?.includes('::mcu:') ? '::mcu:' : undefined
}

/** Holds extracted session controllers to the retired-symbol rules of `stack-session.ts`. */
function sessionRetiredSymbolViolations(
  file: string,
  sourceText: string,
  program: EstreeNode | undefined = parseModuleAst(file, sourceText).program,
): string[] {
  if (program === undefined) {
    return [`${file}: could not parse source to check retired session symbols`]
  }
  const found = new Set<string>()
  walkAstNodes(program, (node) => {
    const symbol = retiredSessionSymbol(node)
    if (symbol !== undefined) {
      found.add(symbol)
    }
  })
  return [...found].map(
    (symbol) => `${file}: retired "${symbol}" is forbidden in session controllers`,
  )
}

function sessionControllerFiles(): readonly string[] {
  return sourceFiles('packages/rondo-stacks/src').filter(
    (file) => /\/session-[^/]*\.tsx?$/.test(file) && !isTest(file),
  )
}

function checkSessionControllerRetiredSymbols(): string[] {
  return sessionControllerFiles().flatMap((file) => {
    const { sourceText, program } = parseFileCached(file)
    return sessionRetiredSymbolViolations(file, sourceText, program)
  })
}

describe('architectural boundaries', () => {
  it('enforces R10.4 no self-comparison assertions in any test file', () => {
    expect(checkNoSelfComparisonAssertions()).toEqual([])
    const file = 'packages/rondo-stacks/src/negative-fixture.test.ts'
    const flagged = [
      'expect(env).toEqual(env)',
      'expect(session.env).toBe(session.env)',
      'expect(this.#env).toStrictEqual(this.#env)',
      'expect(rows[0]?.id).toBe(rows[0]!.id)',
      'expect.soft(env).not.toBe(env)',
      'expect(reply as Reply).toMatchObject(reply)',
    ]
    for (const assertion of flagged) {
      expect(selfComparisonViolations(file, assertion), assertion).toEqual([
        expect.stringMatching(/:1: self-comparison assertion/),
      ])
    }
    const independent = [
      'expect(session.env).toBe(host.env)',
      'expect(digest(bytes)).toBe(digest(bytes))',
      'expect(rows[0]).toEqual(rows[1])',
      'expect(env).toEqual({ env })',
      'expect(session.env).toBe(env)',
      "const text = 'expect(env).toEqual(env)'",
    ]
    for (const assertion of independent) {
      expect(selfComparisonViolations(file, assertion), assertion).toEqual([])
    }
  })

  it('enforces R10.4 destination truth in every e2e journey (World state or wire log)', () => {
    expect(checkJourneyDestinationTruth()).toEqual([])
    const file = 'e2e/journeys/j0-negative-fixture.spec.ts'
    const violation = [expect.stringMatching(/asserts only UI text/)]
    const uiOnly = [
      "await expect(app.getByText('Saved')).toBeVisible()",
      // Synchronizing on the World is not asserting what landed there.
      `const since = world.wireLog.length
await world.waitForEvent('reply', (event) => event.status === 200, { sinceSeq: since })
await expect(app.getByText('Saved')).toBeVisible()
world.assertNoViolations()`,
      // A helper that reads the World but returns the UI does not make UI assertions count.
      `async function open(page, world) {
  const since = world.wireLog.length
  return page.frameLocator('#app')
}
const app = await open(page, world)
await expect(app.getByText('Saved')).toBeVisible()`,
      // World data used as the expected UI text is still a UI assertion.
      'await expect(app.getByText(world.state.f4211Rows()[0].doco)).toBeVisible()',
      'const rows = world.state.f4211Rows()',
      'expect(world.state.f4211Rows())',
    ]
    for (const source of uiOnly) {
      expect(destinationTruthViolations(file, source), source).toEqual(violation)
    }
    const destination = [
      'expect(world.state.f4211Rows()).toHaveLength(1)',
      'const writes = world.wireLog.filter((e) => e.kind === "commit")\nexpect(writes).toEqual([])',
      `function commits(world) {
  return world.wireLog.filter((e) => e.kind === 'commit').length
}
expect(commits(world)).toBe(1)`,
      `const count = (world) => world.wireLog.length
await expect.poll(() => count(world)).toBe(1)`,
      "const event = await world.waitForEvent('commit')\nexpect(event.path).toBe(PATH)",
      `const barrier = world.armBarrier({ path: PATH, phase: 'after-commit' })
const entered = await barrier.waitEntered(10_000)
expect(entered.kind).toBe('commit')`,
    ]
    for (const source of destination) {
      expect(destinationTruthViolations(file, source), source).toEqual([])
    }
  })

  it('forbids retired session symbols in every extracted session-*.ts controller', () => {
    expect(sessionControllerFiles()).toEqual(
      expect.arrayContaining([
        'packages/rondo-stacks/src/session-bulk.ts',
        'packages/rondo-stacks/src/session-print.ts',
        'packages/rondo-stacks/src/session-transactions.ts',
      ]),
    )
    expect(sessionControllerFiles().filter((file) => isTest(file))).toEqual([])
    expect(checkSessionControllerRetiredSymbols()).toEqual([])
    const file = 'packages/rondo-stacks/src/session-negative-fixture.ts'
    const fixtures: readonly [string, string][] = [
      ['#effectScopeId', 'class C { #effectScopeId = 1 }'],
      ['::mcu:', "const scope = 'stack::mcu:00030'"],
      ['::mcu:', 'const scope = `${stack}::mcu:${mcu}`'],
      ['dismissRecoveredBulk', 'class C { dismissRecoveredBulk() {} }'],
      ['resolveHostIdentity', 'export function resolveHostIdentity() {}'],
      ['#activeHostIdentity', 'class C { run() { return this.#activeHostIdentity } }'],
      ['#runPrintZpl', 'class C { #runPrintZpl() {} }'],
      ['#runPrintLabel', 'class C { run() { this.#runPrintLabel() } }'],
      ['matchesOwnerIdentity', 'class C { matchesOwnerIdentity() {} }'],
      ['#matchesOwnerIdentity', 'class C { #matchesOwnerIdentity() {} }'],
      ['#resolveAckVerdict', 'class C { #resolveAckVerdict() {} }'],
      ['#acknowledgingReconcileToken', 'class C { #acknowledgingReconcileToken = 1 }'],
      ['#isCurrentScopeEpoch', 'class C { #isCurrentScopeEpoch() {} }'],
      ['#sessionEpoch', 'class C { run(e) { return e === this.#sessionEpoch } }'],
    ]
    for (const [symbol, source] of fixtures) {
      expect(sessionRetiredSymbolViolations(file, source), source).toEqual([
        `${file}: retired "${symbol}" is forbidden in session controllers`,
      ])
    }
    expect(
      sessionRetiredSymbolViolations(file, '// ::mcu: and #runPrintZpl stay retired\nexport {}'),
    ).toEqual([])
  })

  it('states the R10.6 class-guard rule in AGENTS.md', () => {
    expect(readFileSync('AGENTS.md', 'utf8')).toContain(
      "Every defect fix names its defect class and adds or extends that class's mechanical guard",
    )
  })

  it('enforces one sampler-port drag entry point with no legacy drag API', () => {
    expect(checkSingleDragEntryPoint()).toEqual([])
    expect(
      dragEntryPointViolations(
        'packages/rondo-ui/src/declarative-drag.ts',
        'export function startDeclarativeDrag() {}',
      ),
    ).toEqual([])
    expect(
      dragEntryPointViolations(
        'packages/rondo-ui/src/declarative-drag.ts',
        'export function startLegacyDrag() {}',
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/retired legacy drag API "startLegacyDrag"/),
        expect.stringMatching(/exactly one drag entry point/),
      ]),
    )
    expect(
      dragEntryPointViolations(
        'packages/rondo-ui/src/declarative-drag.ts',
        'export function startDeclarativeDrag() {} export function startChoiceDrag() {}',
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/exactly one drag entry point/),
        expect.stringMatching(/second drag entry point "startChoiceDrag"/),
      ]),
    )
    expect(
      dragEntryPointViolations(
        'apps/studio/app/stacks/studio/declarative-drag.ts',
        "export { pickClosestTarget } from '@tamesystems/rondo-ui'",
      ),
    ).toEqual([expect.stringMatching(/retired legacy drag API "pickClosestTarget"/)])
  })
  it('enforces Tier-0 AST purity and plain-text verifiability ledger integrity', () => {
    expect(checkVerifiabilityLedgers()).toEqual([])
  })
  it('enforces R6.5 allowlist purity gate, retired fallback-dir, shared oxc-ast, and unified check registry', () => {
    expect(checkR65VerifiabilityAndCheckRegistry()).toEqual([])
  })
  it('derives all rondo-ui and rondo-ui-native token scales directly from Kento outputs', () => {
    expect(checkKentoTokenProvenance()).toEqual([])
  })
  it('centralizes StackBlock container traversal in block-descriptors.ts, {{...}} tokenization in binding-refs.ts, strict row identity keys in identity-key.ts, JDE classification in @tamesystems/jde-wire, and pure decide* kernels in scan-match-decision.ts / collections-decision.ts', () => {
    expect(checkBlockTreeAuthority()).toEqual([])
    expect(checkTemplateTokenizerAuthority()).toEqual([])
    expect(checkIdentityKeyAuthority()).toEqual([])
    expect(checkClassificationAuthority()).toEqual([])
    expect(checkPureDecisionSplitAuthority()).toEqual([])
    expect(checkJournalStoreAuthority()).toEqual([])
    expect(checkEffectScopeKeyAuthority()).toEqual([])
  })
  it('routes every live Orchestrator invocation through executeLiveOrchestration exactly once', () => {
    const controller = 'packages/rondo-orchestrator/src/test-suites.ts'
    const callSites: string[] = []
    for (const file of sourceFiles('packages/rondo-orchestrator/src')) {
      if (isTest(file)) {
        continue
      }
      walkAstNodes(parseAstProgram(file), (node) => {
        if (
          node.type === 'CallExpression' &&
          isEstreeNode(node.callee) &&
          node.callee.type === 'MemberExpression' &&
          isEstreeNode(node.callee.property)
        ) {
          const property = node.callee.property
          if ((readIdentifierName(property) ?? staticStringValue(property)) === 'invoke') {
            callSites.push(file)
          }
        }
      })
    }
    expect(callSites).toEqual([])
    const dispatch = findNamedFunctionDecl(parseAstProgram(controller), 'dispatchLiveOrchestration')
    const hasExecuteIntent = hasMatchingAstNode(
      dispatch,
      (node) =>
        node.type === 'CallExpression' && readIdentifierName(node.callee) === 'executeIntent',
    )
    const hasReadInvoke = hasMatchingAstNode(
      dispatch,
      (node) =>
        node.type === 'CallExpression' &&
        isEstreeNode(node.callee) &&
        node.callee.type === 'MemberExpression' &&
        isEstreeNode(node.callee.property) &&
        readIdentifierName(node.callee.property) === 'invokeReadOrchestration',
    )
    expect(hasExecuteIntent).toBe(true)
    expect(hasReadInvoke).toBe(true)
  })
  it('enforces declarative FamilySchema & patch-stack wire serialization without shadow flags or legacy ifChanged boilerplate', () => {
    const graphIr = readFileSync('packages/jde-orchestrator/src/graph-ir.ts', 'utf8')
    const codecs = readFileSync('packages/jde-orchestrator/src/component-codecs.ts', 'utf8')
    expect(graphIr).not.toMatch(/\b_jde[A-Z]/)
    expect(codecs).not.toMatch(/\b(?:setOptIfChanged|setReqIfChanged)\b/)
    expect(codecs).not.toMatch(/\bbaseline\s*=\s*parse[A-Z]/)
  })
  it('requires every orchestrator edit commit to pass one checked commit API with a revision ticket and current-document updater', () => {
    expect(checkCheckedCommitAuthority()).toEqual([])
    const negativeFixture = `function bad(st: StudioState, nextDoc: OrchestrationDocument) {
      commitOrchestrationEdit(st, () => nextDoc)
    }`
    expect(capturedDocumentCommitViolations('negative-fixture.tsx', negativeFixture)).toEqual(
      expect.arrayContaining([expect.stringMatching(/captured document|revision ticket/i)]),
    )
  })
  it('scans VisualStudio for captured-document commits and refuses drags and moves without a revision check', () => {
    const files = sourceFiles(VISUAL_STUDIO_ROOT).filter((file) => !isTest(file))
    expect(files).toContain(`${VISUAL_STUDIO_ROOT}/visual-studio-drag-menus.tsx`)
    expect(
      files.flatMap((file) => visualStudioCommitViolations(file, readFileSync(file, 'utf8'))),
    ).toEqual([])
    const moves = parseAstProgram(`${VISUAL_STUDIO_ROOT}/visual-studio-moves.ts`)
    const commit = findNamedFunctionDecl(moves, 'commitVisualStudioMove')
    expect(collectAllCalledNamesInAst(commit).has('isSameDocumentRevision')).toBe(true)

    const violationsIn = (body: string) =>
      visualStudioCommitViolations('negative-fixture.tsx', `function bad() { ${body} }`)
    expect(violationsIn('startDeclarativeDrag({ event, onCommit })')).toEqual([
      'negative-fixture.tsx:1: startDeclarativeDrag must pass validateCommit so a stale stack is refused',
    ])
    expect(
      violationsIn(
        'commitVisualStudioMove({ currentDocumentId, currentRevision, currentSpec, candidate, commit })',
      ),
    ).toEqual([
      'negative-fixture.tsx:1: commitVisualStudioMove must pass ticket so a stale stack is refused',
    ])
    expect(violationsIn('commitStudioSpec(st, dragStartSpec, onChange, onRender)')).toEqual([
      expect.stringMatching(/commitStudioSpec commits a captured document/),
    ])
    expect(violationsIn('commitOrchestrationEdit(st, () => dragStartDoc)')).toEqual(
      expect.arrayContaining([expect.stringMatching(/captured document|revision ticket/i)]),
    )
  })
  it('bans DOM and geometry in every VisualStudio candidate builder', () => {
    const builders = visualStudioCandidateBuilders()
    expect(builders).toEqual([`${VISUAL_STUDIO_ROOT}/visual-studio-moves.ts`])
    for (const file of builders) {
      const source = readFileSync(file, 'utf8')
      expect(candidateBuilderViolations(file, source)).toEqual([])
      // The same builder fails as soon as it measures the page.
      const measuring = `import { createDomSampler } from './declarative-drag.ts'
import { d } from '@tamesystems/rondo-ui'
${source}
export const probe = (el: HTMLElement) => el.getBoundingClientRect()`
      expect(candidateBuilderViolations(file, measuring)).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/may not import @tamesystems\/rondo-ui/),
          expect.stringMatching(/DOM\/geometry identifier getBoundingClientRect/),
        ]),
      )
    }
  })
  it('bans DOM and geometry imports in every candidate builder and routes canvas commands through one ticket-checked dispatch', () => {
    const violations = CANDIDATE_BUILDER_FILES.flatMap((file) =>
      candidateBuilderViolations(file, readFileSync(file, 'utf8')),
    )
    expect(violations).toEqual([])
    const negative = `import { d } from '@tamesystems/rondo-ui'
export function declareMoves() {
  return document.body.getBoundingClientRect()
}`
    expect(candidateBuilderViolations('negative-fixture.ts', negative)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/may not import @tamesystems\/rondo-ui/),
        expect.stringMatching(/DOM\/geometry identifier/),
      ]),
    )
    expect(checkCanvasCommandAuthority()).toEqual([])
  })
  it('enforces single family-discriminated WorkbenchDoc session and per-scope patch drafts without legacy unscoped drafts or duplicate document copies', () => {
    const studio = readFileSync('packages/rondo-orchestrator/src/OrchestratorStudio.tsx', 'utf8')
    const drafts = readFileSync('packages/rondo-orchestrator/src/draft-workspace.ts', 'utf8')
    const core = readFileSync('packages/rondo-orchestrator/src/core.ts', 'utf8')
    expect(drafts).not.toContain('e1.orchestrator.localDrafts.v1')
    expect(drafts).not.toContain('e1.orchestrator.scopedDrafts.v2')
    expect(core).not.toMatch(
      /\b(?:loadLocalOrchestrationDrafts|saveLocalOrchestrationDraft|deleteLocalOrchestrationDraft|hydrateStoredDraft)\b/,
    )
    expect(studio).not.toMatch(/\b(?:originalDoc|draftHistory|componentMetaData|componentDoc)\b/)
    expect(studio).not.toContain('parseOrchestrationMetadata')
  })
  it('enforces the measured ratchet on ad-hoc aria-pressed and role="tab" controls outside @tamesystems/rondo-ui', () => {
    expect(checkAdhocToggleOrTabRatchet()).toEqual([])
  })
  it('keeps shared packages independent of apps and enforces pure boundaries', () => {
    expect(scan('packages/', packageViolation)).toEqual([])
  })

  it('keeps workspace dependencies declared, public, and free of patches or lifecycle hooks', () => {
    const projects = readWorkspaceProjects()
    const byName = new Map(projects.map((project) => [project.manifest.name, project]))
    const failures = [
      ...(existsSync('patches') ? ['patches/: patching third-party libraries is forbidden'] : []),
      ...checkProjectManifests(projects, byName),
      ...projects.flatMap((project) => checkProjectImports(project, byName)),
    ]
    expect(failures).toEqual([])
  })

  it('matches exact filename casing on every relative import', () => {
    expect(checkImportCasing(['apps', 'packages', 'scripts'])).toEqual([])
  })

  it('routes all EnterpriseOne transport through @tamesystems/rondo-host, never direct fetch or AISProxy', () => {
    expect(checkDirectTransport()).toEqual([])
  })

  it('enforces e2e black-box import allowlist, no evaluate/sleeps, and production isolation from e2e-world', () => {
    expect(checkE2eBlackBoxImports()).toEqual([])
    expect(checkE2eNoEvaluateOrSleeps()).toEqual([])
    expect(checkProductionIsolatedFromE2eWorld()).toEqual([])
    expect(checkE2eWorldExportsTestOnlyEntry()).toEqual([])
  })

  it('enforces R6.4a single servlet positive-evidence authority in @tamesystems/jde-wire and Ignition lease fencing', () => {
    expect(checkR64aServletAndIgnitionBoundaries()).toEqual([])
  })

  it('enforces R6.4b Tier-0 canonical-json, single executeIntent switch, bulk row freeze, and unified ticket.envelope admission', () => {
    expect([
      ...checkR64bCanonicalJsonAndIntentAuthority(),
      ...checkR64bBulkAdmission(),
      ...checkR64bEnvelopeAdmission(),
    ]).toEqual([])
  })

  it('enforces R6.4c single observed JSONL protocol trace stream', () => {
    expect(checkR64cProtocolTrace()).toEqual([])
  })

  it('enforces R6.4d-0 explicit lease threading, single executeIntent send authority, and durable catalog writes', () => {
    expect(checkR64d0DispatchAuthorityAndPorts()).toEqual([])
  })

  it('enforces R6.4d-1 Ignition strict CAS durability, operation-bound Gateway fencing, in-transaction clock sampling, and CI coverage', () => {
    expect(checkR64d1IgnitionGatewayFencingAndStrictCas()).toEqual([])
  })

  it('enforces R6.4d-2 non-optional ticket.envelope, target envelope verification, single executeOperatorCommand, retired #resolveAckVerdict & scattered epochs', () => {
    expect(checkR64d2OperatorCommandsAndEnvelopeAuthority()).toEqual([])
  })

  it('registers every StackBlobStore adapter in the shared blob-store conformance suite', () => {
    expect(checkBlobStoreConformanceRegistration()).toEqual([])
  })

  it('keeps test-only helpers out of production source imports', () => {
    expect(checkTestOnlyImports()).toEqual([])
  })

  it('rejects production imports of test-only helpers', () => {
    expect(
      testOnlyImportViolation('apps/studio/app/stacks/App.tsx', './__tests__/testing.ts'),
    ).toMatch(/test-only helper/i)
    expect(testOnlyImportViolation('apps/studio/app/stacks/App.tsx', './testing.ts')).toMatch(
      /test-only helper/i,
    )
    expect(
      testOnlyImportViolation('packages/rondo-stacks/src/index.ts', './fixtures.test-support.ts'),
    ).toMatch(/test-only helper/i)
    expect(
      testOnlyImportViolation(
        'packages/rondo-stacks/src/index.ts',
        './block-cases/banner-warning.json',
      ),
    ).toMatch(/block case/i)
    expect(
      testOnlyImportViolation(
        'apps/studio/app/stacks/ed25519-signing-key.test.tsx',
        './__tests__/testing.ts',
      ),
    ).toBeUndefined()
    expect(testOnlyImportViolation('apps/studio/app/stacks/App.tsx', './App.tsx')).toBeUndefined()
  })

  it('contains no qualification or intent-probe test sentinels in built Studio dist', () => {
    expect(checkStudioDistHasNoTestSentinels()).toEqual([])
  })

  it('keeps relative Markdown links pointing to existing files', () => {
    expect(checkMarkdownLinks()).toEqual([])
  })

  it('keeps every leaf block definition pure (no JSX, clients, actions, children, or effects)', () => {
    expect(checkLeafPurity()).toEqual([])
  })

  it('keeps extractOidcUser display-only and rejects authorization decisions reading its output', () => {
    expect(checkDisplayOnlyOidcIdentity()).toEqual([])
    const negativeFixture = `import { extractOidcUser } from '@tamesystems/jde-ais/auth'
export function canApprove(tokens: { idToken?: string }): boolean {
  const identity = extractOidcUser(tokens)
  return identity.userId === 'ADMIN' || identity.environment === 'PD'
}`
    expect(
      displayOnlyOidcIdentityViolations('apps/studio/app/stacks/authorization.ts', negativeFixture),
    ).toEqual(expect.arrayContaining([expect.stringMatching(/extractOidcUser.*display-only/i)]))
  })

  it('bans non-unique timestamp-counter attempt and claim IDs in every production file', () => {
    expect(checkUniqueAttemptIdAuthority()).toEqual([])
    const legacyShapeFixture =
      'let seq = 0\nexport function nextAttemptId(): string {\n  seq += 1\n  return `mc-${Date.now()}-${seq}`\n}'
    expect(
      nonUniqueAttemptIdViolations(
        'packages/rondo-stacks/src/negative-fixture.ts',
        legacyShapeFixture,
      ),
    ).toEqual([expect.stringMatching(/non-unique "mc-<ms>-<seq>" attempt IDs.*createUniqueToken/)])
    const generalizedFixture =
      'let counter = 0\nexport function nextAttemptId(prefix: string): string {\n  counter += 1\n  return `${prefix}-${Date.now()}-${counter}`\n}'
    expect(
      nonUniqueAttemptIdViolations(
        'packages/durable-effects/src/negative-fixture.ts',
        generalizedFixture,
      ),
    ).toEqual([expect.stringMatching(/non-unique "mc-<ms>-<seq>" attempt IDs.*createUniqueToken/)])
  })

  it('bans untyped invokeBinding exports in every production module', () => {
    expect(checkInvokeBindingExportAuthority()).toEqual([])
    expect(
      invokeBindingExportViolations(
        'packages/rondo-stacks/src/negative-fixture.ts',
        'export function invokeBinding() {}',
      ),
    ).toEqual([expect.stringMatching(/legacy untyped invokeBinding export is forbidden/)])
  })

  it('keeps retired fallback helper names out of production code', () => {
    expect(checkRetiredNameAuthority()).toEqual([])
    const retiredFixture = [
      'export function withFallbackScopeMutex() {}',
      'export function verifyLegacyTransactionContext() {}',
      'export const legacyOwnerIdentity = 1',
      'export function readBlockingScopeWithLegacyFallback() {}',
      'export function readClaimWithLegacyFallback() {}',
      'export function readLegacyJournalRunsAsync() {}',
      'export function readLegacyOfflineQueueAsync() {}',
      'export function createLayeredJournalStore() {}',
    ].join('\n')
    const fixtureFile = 'packages/rondo-stacks/src/negative-fixture.ts'
    expect(retiredProductionNameViolations(fixtureFile, retiredFixture)).toEqual(
      RETIRED_PRODUCTION_NAMES.map((name) => `${fixtureFile}: retired "${name}" is forbidden`),
    )
  })

  it.each([
    [
      'packages/rondo-host/src/a.ts',
      'remix/component',
      'packages/rondo-host may not import remix/component',
    ],
    [
      'packages/rondo-host/src/a.ts',
      '@tamesystems/rondo-ui',
      'packages/rondo-host may not import @tamesystems/rondo-ui',
    ],
    [
      'packages/rondo-ui/src/a.tsx',
      '@tamesystems/rondo-packager',
      'packages/rondo-ui may not import @tamesystems/rondo-packager',
    ],
    [
      'packages/rondo-ui/src/format.ts',
      'remix/component',
      'a pure ui subpath imports the component runtime',
    ],
    [
      'packages/rondo-ui/src/a.tsx',
      '../../../apps/studio/app/main.tsx',
      'shared package imports an app',
    ],
    ['packages/rondo-ui/src/a.tsx', '@tamesystems/rondo-host', undefined],
  ])('%s → %s', (file, specifier, expected) => {
    expect(packageViolation(file, specifier)).toBe(expected)
  })
})

it('keeps live Studio client construction inside the reviewed authentication module', () => {
  const violations = sourceFiles('apps/studio/').filter(
    (file) =>
      !isTest(file) &&
      file !== 'apps/studio/app/stacks/studio-auth.ts' &&
      /\bcreateStudio(?:Read|Write)Client\b/.test(stripComments(readFileSync(file, 'utf8'))),
  )
  expect(violations).toEqual([])
})

it('drives Studio Gateway route allowlists from canonical @tamesystems/jde-orchestrator/studio exports', () => {
  const gatewaySource = stripComments(
    readFileSync('packages/rondo-packager/src/studio-gateway.ts', 'utf8'),
  )
  expect(gatewaySource).toContain("'@tamesystems/jde-orchestrator/studio'")
  expect(gatewaySource).toContain('classifyStudioRoute')
  expect(gatewaySource).not.toMatch(/\bconst\s+GATEWAY_(?:READ|WRITE)_PREFIXES\b/)
  expect(gatewaySource).not.toMatch(
    /\bSTUDIO_(?:GATEWAY_READ|GATEWAY_WRITE|EXECUTE)_ROUTE_PREFIXES\b/,
  )
})

const JOURNAL_TRANSITION_HELPERS: ReadonlySet<string> = new Set([
  'computeClaimRecord',
  'computeSettledRecord',
  'assertCanClearRecord',
])

const JOURNAL_TRANSITION_ALLOWED_FILES: ReadonlySet<string> = new Set([
  'packages/durable-effects/src/journal-store.ts',
  'packages/durable-effects/src/internal-utils.ts',
])

const JOURNAL_BACKEND_FILES: readonly string[] = [
  'packages/durable-effects/src/indexeddb.ts',
  'packages/durable-effects/src/node-sqlite.ts',
  'packages/durable-effects/src/expo-sqlite.ts',
  'packages/durable-effects/src/kv-store.ts',
  'packages/durable-effects/src/testing.ts',
]

const R64D3_JOURNAL_STORE_RECEIVER_NAMES: ReadonlySet<string> = new Set([
  'store',
  'journalStore',
  'primary',
  'createJournalStore',
  'createCasKeyValueJournalStore',
  'createIndexedDbJournalStore',
  'createExpoSqliteJournalStore',
  'createNodeSqliteJournalStore',
  'createMemoryJournalStore',
  'createStackMutationJournalStore',
  'createBrowserJournalStore',
  'createKeyValueJournalStore',
])

function isUnitTestFile(file: string): boolean {
  return /(?:\.test|\.test-support)\.tsx?$/.test(file) || file.includes('/__tests__/')
}

function readMemberPropertyName(member: EstreeNode): string | undefined {
  if (!isEstreeNode(member.property)) {
    return undefined
  }
  return member.computed === true
    ? staticStringValue(member.property)
    : readIdentifierName(member.property)
}

function journalTransitionAuthorityViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const program = programOverride ?? parseModuleAst(file, sourceText).program
  if (program === undefined) {
    return [`${file}: could not parse source to check journal transition single-authority`]
  }
  const failures: string[] = []
  if (file === 'packages/durable-effects/src/journal-store.ts') {
    const called = collectAllCalledNamesInAst(program)
    for (const helper of JOURNAL_TRANSITION_HELPERS) {
      if (!called.has(helper)) {
        failures.push(`${file}: generic createJournalStore must call "${helper}"`)
      }
    }
    return failures
  }
  if (JOURNAL_TRANSITION_ALLOWED_FILES.has(file)) {
    return failures
  }
  for (const importedNames of collectProgramValueImports(program).values()) {
    for (const name of importedNames) {
      if (JOURNAL_TRANSITION_HELPERS.has(name)) {
        failures.push(
          `${file}: importing "${name}" is forbidden outside packages/durable-effects/src/journal-store.ts`,
        )
      }
    }
  }
  walkAstNodes(program, (node) => {
    if (node.type !== 'CallExpression' || !isEstreeNode(node.callee)) {
      return
    }
    const called = extractCalledName(node.callee)
    if (called !== undefined && JOURNAL_TRANSITION_HELPERS.has(called)) {
      const line = lineOfOffset(sourceText, typeof node.start === 'number' ? node.start : 0)
      failures.push(
        `${file}:${line}: "${called}" may only be called in packages/durable-effects/src/journal-store.ts (and internal-utils.ts)`,
      )
    }
  })
  return failures
}

function checkR64d3JournalTransitionAuthority(): string[] {
  const failures: string[] = []
  for (const backendFile of JOURNAL_BACKEND_FILES) {
    if (!existsSync(backendFile)) {
      failures.push(`${backendFile}: expected durable-effects backend file is missing`)
    }
  }
  for (const file of sourceFiles('packages/durable-effects/src')) {
    if (isUnitTestFile(file)) {
      continue
    }
    const { sourceText, program } = parseFileCached(file)
    failures.push(...journalTransitionAuthorityViolations(file, sourceText, program))
  }
  return failures
}

function isDirectJournalClearCall(node: EstreeNode, callee: EstreeNode): boolean {
  const args = Array.isArray(node.arguments) ? node.arguments : []
  if (args.length > 0) {
    return true
  }
  const receiver = isEstreeNode(callee.object)
    ? readClearReceiverName(unwrapExpression(callee.object))
    : undefined
  return receiver !== undefined && R64D3_JOURNAL_STORE_RECEIVER_NAMES.has(receiver)
}

function directJournalMutationCallViolation(
  file: string,
  sourceText: string,
  node: EstreeNode,
): string | undefined {
  if (node.type !== 'CallExpression' || !isEstreeNode(node.callee)) {
    return undefined
  }
  const callee = unwrapExpression(node.callee)
  if (callee.type !== 'MemberExpression') {
    return undefined
  }
  const method = readMemberPropertyName(callee)
  const line = lineOfOffset(sourceText, typeof node.start === 'number' ? node.start : 0)
  if (method === 'claim' || method === 'settle') {
    return `${file}:${line}: direct JournalStore.${method}(...) is forbidden in packages/rondo-stacks/src/** (route remote effects through runDurableEffect/reconcileAttempt/attestAttempt and ordinary records through store.data)`
  }
  if (method === 'clear' && isDirectJournalClearCall(node, callee)) {
    return `${file}:${line}: direct JournalStore.clear(...) is forbidden in packages/rondo-stacks/src/** (use releaseTerminalRecord / attestAttempt or store.data.deleteData)`
  }
  return undefined
}

function directRondoStacksJournalMutationViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const program = programOverride ?? parseModuleAst(file, sourceText).program
  if (program === undefined) {
    return [`${file}: could not parse source to check direct JournalStore mutations`]
  }
  const failures: string[] = []
  walkAstNodes(program, (node) => {
    const violation = directJournalMutationCallViolation(file, sourceText, node)
    if (violation !== undefined) {
      failures.push(violation)
    }
  })
  return failures
}

function checkR64d3RondoStacksNoDirectJournalMutations(): string[] {
  const failures: string[] = []
  for (const file of sourceFiles('packages/rondo-stacks/src')) {
    if (isTest(file)) {
      continue
    }
    const { sourceText, program } = parseFileCached(file)
    failures.push(...directRondoStacksJournalMutationViolations(file, sourceText, program))
  }
  return failures
}

const R64E_FORBIDDEN_SYMBOLS = [
  'writeJournalRunsAsync',
  'commitJournalRunAsync',
  'withJournalLock',
  'withOfflineQueueRmwLock',
] as const

const R64E_PROJECT_RUN_AUTHORITY_FILE = 'packages/rondo-stacks/src/run-plan.ts'
const R64E_PROJECT_RUN_KERNEL_FILE = 'packages/rondo-stacks/src/project-run.ts'
const R64E_RUN_CHILD_EFFECT_FILES = [
  'packages/rondo-stacks/src/transaction-runner.ts',
  'packages/rondo-stacks/src/transaction-foreach.ts',
] as const

function collectAllExportedNamesInProgram(program: EstreeNode): Set<string> {
  const names = new Set<string>()
  for (const stmt of programBody(program)) {
    if (stmt.type !== 'ExportNamedDeclaration') {
      continue
    }
    for (const name of collectDeclaredExportNames(stmt)) {
      names.add(name)
    }
  }
  return names
}

function r64eForbiddenSymbolViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const program = programOverride ?? parseModuleAst(file, sourceText).program
  if (program === undefined) {
    return [`${file}: could not parse source to check retired R6.4e symbols`]
  }
  const declared = collectDeclaredNamesInAst(program)
  const exported = collectAllExportedNamesInProgram(program)
  const called = collectAllCalledNamesInAst(program)
  const failures: string[] = []
  for (const name of R64E_FORBIDDEN_SYMBOLS) {
    if (declared.has(name)) {
      failures.push(`${file}: retired R6.4e symbol "${name}" must not be declared`)
    }
    if (exported.has(name)) {
      failures.push(`${file}: retired R6.4e symbol "${name}" must not be exported`)
    }
    if (called.has(name)) {
      failures.push(`${file}: retired R6.4e symbol "${name}" must not be called`)
    }
  }
  return failures
}

function r64eProjectRunAuthorityViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const program = programOverride ?? parseModuleAst(file, sourceText).program
  if (program === undefined) {
    return [`${file}: could not parse source to check projectRun single authority`]
  }
  const called = collectAllCalledNamesInAst(program)
  if (file === R64E_PROJECT_RUN_AUTHORITY_FILE) {
    return called.has('projectRun')
      ? []
      : [`${file}: single-authority run-plan loader must call "projectRun"`]
  }
  if (file === R64E_PROJECT_RUN_KERNEL_FILE) {
    return []
  }
  return called.has('projectRun')
    ? [`${file}: calling "projectRun" is forbidden outside ${R64E_PROJECT_RUN_AUTHORITY_FILE}`]
    : []
}

function r64eJournalDelegationViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const program = programOverride ?? parseModuleAst(file, sourceText).program
  if (program === undefined) {
    return [`${file}: could not parse source to check mutation-journal delegation`]
  }
  const requiredDelegations: readonly (readonly [string, string])[] = [
    ['inspectJournalRunsAsync', 'loadScopeProjectedRunsAsync'],
    ['recoverInterruptedRunsAsync', 'recoverProjectedRunsAsync'],
  ]
  const failures: string[] = []
  for (const [fnName, delegateName] of requiredDelegations) {
    const decl = findNamedFunctionDecl(program, fnName)
    if (decl === undefined) {
      failures.push(`${file}: expected "${fnName}" declaration`)
      continue
    }
    if (!collectAllCalledNamesInAst(decl).has(delegateName)) {
      failures.push(`${file}: "${fnName}" must delegate directly to "${delegateName}"`)
    }
  }
  return failures
}

function r64eRunChildEffectViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const program = programOverride ?? parseModuleAst(file, sourceText).program
  if (program === undefined) {
    return [`${file}: could not parse source to check runChildEffect usage`]
  }
  return collectAllCalledNamesInAst(program).has('runChildEffect')
    ? []
    : [`${file}: durable child-effect execution must call "runChildEffect"`]
}

function checkR64eSingleAuthorityAndLockRetirement(): string[] {
  const failures: string[] = []
  for (const file of sourceFiles('packages/rondo-stacks/src')) {
    if (isTest(file)) {
      continue
    }
    const { sourceText, program } = parseFileCached(file)
    failures.push(...r64eForbiddenSymbolViolations(file, sourceText, program))
    failures.push(...r64eProjectRunAuthorityViolations(file, sourceText, program))
  }
  const mjFile = 'packages/rondo-stacks/src/mutation-journal.ts'
  const mjParsed = parseFileCached(mjFile)
  failures.push(...r64eJournalDelegationViolations(mjFile, mjParsed.sourceText, mjParsed.program))
  for (const file of R64E_RUN_CHILD_EFFECT_FILES) {
    const { sourceText, program } = parseFileCached(file)
    failures.push(...r64eRunChildEffectViolations(file, sourceText, program))
  }
  return failures
}

function checkR64d3SingleAuthorityAndLockGuards(): string[] {
  return [
    ...checkR64d3JournalTransitionAuthority(),
    ...checkR64d3RondoStacksNoDirectJournalMutations(),
    ...checkR64eSingleAuthorityAndLockRetirement(),
  ]
}

it('enforces R6.4d-3 single-authority journal transitions, zero direct rondo-stacks JournalStore mutations, and retained aggregate RMW locks', () => {
  expect(checkR64d3SingleAuthorityAndLockGuards()).toEqual([])
  expect(
    journalTransitionAuthorityViolations(
      'packages/durable-effects/src/indexeddb.ts',
      [
        "import { computeClaimRecord, computeSettledRecord, assertCanClearRecord } from './internal-utils.ts'",
        'export function bad(ex: unknown, req: unknown) {',
        '  computeClaimRecord(ex, req)',
        '  computeSettledRecord(ex, req)',
        "  assertCanClearRecord('k', ex, 'r')",
        '}',
      ].join('\n'),
    ),
  ).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/computeClaimRecord/),
      expect.stringMatching(/computeSettledRecord/),
      expect.stringMatching(/assertCanClearRecord/),
    ]),
  )
  expect(
    journalTransitionAuthorityViolations(
      'packages/durable-effects/src/testing.ts',
      'export function bad(ex: unknown, req: unknown) { return computeClaimRecord(ex, req) }',
    ),
  ).toEqual([expect.stringMatching(/computeClaimRecord/)])
  expect(
    directRondoStacksJournalMutationViolations(
      'packages/rondo-stacks/src/negative-fixture.ts',
      [
        'export async function bad(store: { claim: (r: unknown) => void; settle: (r: unknown) => void; clear: (...args: unknown[]) => void }) {',
        '  await store.claim({})',
        '  await store.settle({})',
        "  await store.clear('k', 'rev')",
        '  await store?.clear()',
        '}',
      ].join('\n'),
    ),
  ).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/direct JournalStore\.claim/),
      expect.stringMatching(/direct JournalStore\.settle/),
      expect.stringMatching(/direct JournalStore\.clear/),
    ]),
  )
  expect(
    directRondoStacksJournalMutationViolations(
      'packages/rondo-stacks/src/negative-fixture.ts',
      'export function ok(cache: Map<string, string>) { cache.clear() }',
    ),
  ).toEqual([])
})

it('enforces R6.4e single-authority projectRun, runChildEffect, and retired aggregate RMW locks', () => {
  expect(checkR64eSingleAuthorityAndLockRetirement()).toEqual([])
  expect(
    r64eForbiddenSymbolViolations(
      'packages/rondo-stacks/src/mutation-journal.ts',
      [
        'export async function writeJournalRunsAsync() {}',
        'export async function commitJournalRunAsync() {}',
        'async function withJournalLock(fn: () => Promise<void>) { return fn() }',
        'export async function run() { return withJournalLock(async () => {}) }',
      ].join('\n'),
    ),
  ).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/writeJournalRunsAsync.*declared/),
      expect.stringMatching(/writeJournalRunsAsync.*exported/),
      expect.stringMatching(/commitJournalRunAsync.*declared/),
      expect.stringMatching(/commitJournalRunAsync.*exported/),
      expect.stringMatching(/withJournalLock.*declared/),
      expect.stringMatching(/withJournalLock.*called/),
    ]),
  )
  expect(
    r64eForbiddenSymbolViolations(
      'packages/rondo-stacks/src/offline-queue.ts',
      [
        'async function withOfflineQueueRmwLock(fn: () => Promise<void>) { return fn() }',
        'export async function enqueue() { return withOfflineQueueRmwLock(async () => {}) }',
      ].join('\n'),
    ),
  ).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/withOfflineQueueRmwLock.*declared/),
      expect.stringMatching(/withOfflineQueueRmwLock.*called/),
    ]),
  )
  expect(
    r64eForbiddenSymbolViolations(
      'packages/rondo-stacks/src/core.ts',
      "export { writeJournalRunsAsync, withJournalLock } from './mutation-journal.ts'",
    ),
  ).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/writeJournalRunsAsync.*exported/),
      expect.stringMatching(/withJournalLock.*exported/),
    ]),
  )
  expect(
    r64eForbiddenSymbolViolations(
      'packages/rondo-stacks/src/clean.ts',
      'export async function recoverInterruptedRunsAsync() { return [] }',
    ),
  ).toEqual([])
  expect(
    r64eProjectRunAuthorityViolations(
      'packages/rondo-stacks/src/run-plan.ts',
      'export function load() { return [] }',
    ),
  ).toEqual([expect.stringMatching(/must call "projectRun"/)])
  expect(
    r64eProjectRunAuthorityViolations(
      'packages/rondo-stacks/src/mutation-journal.ts',
      'export function bad(p: unknown) { return projectRun(p, [], { mode: "reload" }) }',
    ),
  ).toEqual([expect.stringMatching(/calling "projectRun" is forbidden outside/)])
  expect(
    r64eProjectRunAuthorityViolations(
      'packages/rondo-stacks/src/run-plan.ts',
      'export function load(p: unknown) { return PR.projectRun(p, [], { mode: "live" }) }',
    ),
  ).toEqual([])
  expect(
    r64eJournalDelegationViolations(
      'packages/rondo-stacks/src/mutation-journal.ts',
      [
        'export async function inspectJournalRunsAsync() { return [] }',
        'export async function recoverInterruptedRunsAsync() { return [] }',
      ].join('\n'),
    ),
  ).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/inspectJournalRunsAsync.*loadScopeProjectedRunsAsync/),
      expect.stringMatching(/recoverInterruptedRunsAsync.*recoverProjectedRunsAsync/),
    ]),
  )
  expect(
    r64eJournalDelegationViolations(
      'packages/rondo-stacks/src/mutation-journal.ts',
      [
        'export async function inspectJournalRunsAsync() { return loadScopeProjectedRunsAsync() }',
        'export async function recoverInterruptedRunsAsync() { return recoverProjectedRunsAsync() }',
      ].join('\n'),
    ),
  ).toEqual([])
  expect(
    r64eRunChildEffectViolations(
      'packages/rondo-stacks/src/transaction-runner.ts',
      'export async function executeStep() { return runDurableEffect({}) }',
    ),
  ).toEqual([expect.stringMatching(/must call "runChildEffect"/)])
  expect(
    r64eRunChildEffectViolations(
      'packages/rondo-stacks/src/transaction-foreach.ts',
      'export async function executeUnit() { return runDurableEffect({}) }',
    ),
  ).toEqual([expect.stringMatching(/must call "runChildEffect"/)])
  expect(
    r64eRunChildEffectViolations(
      'packages/rondo-stacks/src/transaction-runner.ts',
      'export async function executeStep() { return runChildEffect({}) }',
    ),
  ).toEqual([])
})

const A10_1C_HALT_FILES = [
  'packages/rondo-stacks/src/transaction-runner.ts',
  'packages/rondo-stacks/src/transaction-foreach.ts',
] as const

const A10_1C_CAS_WRITE_FILES = [
  'packages/rondo-stacks/src/run-plan.ts',
  'packages/rondo-stacks/src/run-store.ts',
] as const

function objectHasExplicitIfMatch(arg: unknown): boolean {
  if (!isEstreeNode(arg)) {
    return false
  }
  const obj = unwrapExpression(arg)
  if (obj.type !== 'ObjectExpression' || !Array.isArray(obj.properties)) {
    return false
  }
  return obj.properties.some((prop) => {
    if (!isEstreeNode(prop) || prop.type !== 'Property') {
      return false
    }
    let keyName: string | undefined
    if (prop.computed === true) {
      keyName = isEstreeNode(prop.key) ? staticStringValue(prop.key) : undefined
    } else {
      keyName = readIdentifierName(prop.key)
    }
    if (keyName !== 'ifMatch') {
      return false
    }
    if (!isEstreeNode(prop.value)) {
      return false
    }
    const val = unwrapExpression(prop.value)
    return !(val.type === 'Identifier' && val.name === 'undefined')
  })
}

function collectPutJournalIndexAliases(program: EstreeNode): Set<string> {
  const aliases = new Set<string>(['putJournalIndexRecord'])
  walkAstNodes(program, (node) => {
    if (
      node.type === 'ImportSpecifier' &&
      readIdentifierName(node.imported) === 'putJournalIndexRecord'
    ) {
      const local = readIdentifierName(node.local)
      if (local !== undefined) {
        aliases.add(local)
      }
    }
    if (node.type === 'Property' && readIdentifierName(node.key) === 'putJournalIndexRecord') {
      const local = readIdentifierName(node.value)
      if (local !== undefined) {
        aliases.add(local)
      }
    }
  })
  return aliases
}

function a101cSingleElementOnRunUpdatedViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const program = programOverride ?? parseModuleAst(file, sourceText).program
  if (program === undefined) {
    return [`${file}: could not parse source to check onRunUpdated single-element array literals`]
  }
  const failures: string[] = []
  walkAstNodes(program, (node) => {
    if (node.type !== 'CallExpression' || !isEstreeNode(node.callee)) {
      return
    }
    if (extractCalledName(node.callee) !== 'onRunUpdated') {
      return
    }
    const args = Array.isArray(node.arguments) ? node.arguments : []
    const second = args[1]
    if (!isEstreeNode(second)) {
      return
    }
    const unwrapped = unwrapExpression(second)
    if (
      unwrapped.type === 'ArrayExpression' &&
      Array.isArray(unwrapped.elements) &&
      unwrapped.elements.length === 1
    ) {
      const line = lineOfOffset(sourceText, typeof node.start === 'number' ? node.start : 0)
      failures.push(
        `${file}:${line}: onRunUpdated(x, [x]) single-element array literal is forbidden; re-project or merge into full scope activeRuns`,
      )
    }
  })
  return failures
}

function a101cBlindCasPutViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const program = programOverride ?? parseModuleAst(file, sourceText).program
  if (program === undefined) {
    return [`${file}: could not parse source to check CAS ifMatch writes`]
  }
  const putIdxAliases = collectPutJournalIndexAliases(program)
  const failures: string[] = []
  walkAstNodes(program, (node) => {
    if (node.type !== 'CallExpression' || !isEstreeNode(node.callee)) {
      return
    }
    const called = extractCalledName(node.callee)
    if (called === undefined) {
      return
    }
    const args = Array.isArray(node.arguments) ? node.arguments : []
    const line = lineOfOffset(sourceText, typeof node.start === 'number' ? node.start : 0)
    if (putIdxAliases.has(called) && !objectHasExplicitIfMatch(args[0])) {
      failures.push(
        `${file}:${line}: blind ${called}(...) without explicit ifMatch is forbidden in run-plan/run-store`,
      )
    }
    if (called === 'putData' && !objectHasExplicitIfMatch(args[2])) {
      failures.push(
        `${file}:${line}: blind putData(...) without explicit { ifMatch } option is forbidden in run-plan/run-store`,
      )
    }
  })
  return failures
}

function checkA101cHaltProjectionAndCasWriteGuards(): string[] {
  const failures: string[] = []
  for (const file of A10_1C_HALT_FILES) {
    const { sourceText, program } = parseFileCached(file)
    failures.push(...a101cSingleElementOnRunUpdatedViolations(file, sourceText, program))
  }
  for (const file of A10_1C_CAS_WRITE_FILES) {
    const { sourceText, program } = parseFileCached(file)
    failures.push(...a101cBlindCasPutViolations(file, sourceText, program))
  }
  return failures
}

it('enforces A10-1c full-scope onRunUpdated halt projection and explicit ifMatch CAS writes in run-plan/run-store', () => {
  expect(checkA101cHaltProjectionAndCasWriteGuards()).toEqual([])
  expect(
    a101cSingleElementOnRunUpdatedViolations(
      'packages/rondo-stacks/src/transaction-runner.ts',
      'export function bad(hooks: { onRunUpdated: (a: unknown, b: unknown[]) => void }, halted: unknown) { hooks.onRunUpdated(halted, [halted]) }',
    ),
  ).toEqual([expect.stringMatching(/onRunUpdated\(x, \[x\]\)/)])
  expect(
    a101cSingleElementOnRunUpdatedViolations(
      'packages/rondo-stacks/src/transaction-foreach.ts',
      'export function ok(hooks: { onRunUpdated: (a: unknown, b: unknown[]) => void }, halted: unknown, active: unknown[]) { hooks.onRunUpdated(halted, active) }',
    ),
  ).toEqual([])
  expect(
    a101cBlindCasPutViolations(
      'packages/rondo-stacks/src/run-plan.ts',
      [
        'const { putJournalIndexRecord: putIdx } = MCJ',
        'export async function bad(store: any, k: string, v: unknown) {',
        '  await putIdx({ store, scopeKey: k, payload: v })',
        '  await putJournalIndexRecord({ store, scopeKey: k, payload: v, ifMatch: undefined })',
        '  await store.data.putData(k, v)',
        '  await store.data.putData(k, v, {})',
        '}',
      ].join('\n'),
    ),
  ).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/blind putIdx/),
      expect.stringMatching(/blind putJournalIndexRecord/),
      expect.stringMatching(/blind putData/),
    ]),
  )
  expect(
    a101cBlindCasPutViolations(
      'packages/rondo-stacks/src/run-store.ts',
      [
        'export async function ok(store: any, k: string, v: unknown, rev: string | null) {',
        '  await putJournalIndexRecord({ store, scopeKey: k, payload: v, ifMatch: rev })',
        '  await store.data.putData(k, v, { ifMatch: null })',
        '}',
      ].join('\n'),
    ),
  ).toEqual([])
})

const STUDIO_GATEWAY_FILE = 'packages/rondo-packager/src/studio-gateway.ts'

function isMountPathStartsWithArg(arg: unknown): boolean {
  if (!isEstreeNode(arg)) {
    return false
  }
  const expr = unwrapExpression(arg)
  if (expr.type === 'Identifier') {
    return expr.name === 'mountPath'
  }
  if (expr.type === 'TemplateLiteral' && Array.isArray(expr.expressions)) {
    return (
      expr.expressions.length === 1 &&
      isEstreeNode(expr.expressions[0]) &&
      readIdentifierName(unwrapExpression(expr.expressions[0])) === 'mountPath'
    )
  }
  return false
}

function studioGatewayCanonicalRoutingViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const program = programOverride ?? parseModuleAst(file, sourceText).program
  if (program === undefined) {
    return [`${file}: could not parse source to check Studio Gateway canonical routing`]
  }
  const failures: string[] = []
  const importedFromStudio = collectProgramValueImports(program).get(
    '@tamesystems/jde-orchestrator/studio',
  )
  if (importedFromStudio === undefined || !importedFromStudio.has('classifyStudioRoute')) {
    failures.push(
      `${file}: must import classifyStudioRoute from "@tamesystems/jde-orchestrator/studio"`,
    )
  }
  const calledNames = collectAllCalledNamesInAst(program)
  if (!calledNames.has('classifyStudioRoute')) {
    failures.push(`${file}: must call classifyStudioRoute(url.pathname, method)`)
  }
  let constructsUrl = false
  walkAstNodes(program, (node) => {
    if (
      node.type === 'NewExpression' &&
      isEstreeNode(node.callee) &&
      readIdentifierName(unwrapExpression(node.callee)) === 'URL'
    ) {
      constructsUrl = true
    }
    if (node.type !== 'CallExpression' || !isEstreeNode(node.callee)) {
      return
    }
    const callee = unwrapExpression(node.callee)
    if (callee.type !== 'MemberExpression' || readMemberPropertyName(callee) !== 'startsWith') {
      return
    }
    const args = Array.isArray(node.arguments) ? node.arguments : []
    if (!isMountPathStartsWithArg(args[0])) {
      const line = lineOfOffset(sourceText, typeof node.start === 'number' ? node.start : 0)
      failures.push(
        `${file}:${line}: raw-path startsWith(...) classification is forbidden in Studio Gateway; parse once with new URL(...) and classify via classifyStudioRoute`,
      )
    }
  })
  if (!constructsUrl) {
    failures.push(`${file}: must parse incoming upstreamPath via new URL(upstreamPath, origin)`)
  }
  return failures
}

it('enforces A10-2b canonical URL parsing and forbids raw-path startsWith classification in Studio Gateway', () => {
  const { sourceText, program } = parseFileCached(STUDIO_GATEWAY_FILE)
  expect(studioGatewayCanonicalRoutingViolations(STUDIO_GATEWAY_FILE, sourceText, program)).toEqual(
    [],
  )
  expect(
    studioGatewayCanonicalRoutingViolations(
      STUDIO_GATEWAY_FILE,
      [
        "import { classifyStudioRoute } from '@tamesystems/jde-orchestrator/studio'",
        'export function bad(path: string, prefixes: string[], origin: string) {',
        '  const u = new URL(path, origin)',
        "  if (path.startsWith('/jderest/studio/importexport/export/')) return true",
        '  if (prefixes.some((p) => path.startsWith(p))) return true',
        "  return classifyStudioRoute(u.pathname, 'GET')",
        '}',
      ].join('\n'),
    ),
  ).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/raw-path startsWith\(\.\.\.\) classification is forbidden/),
    ]),
  )
  expect(
    studioGatewayCanonicalRoutingViolations(
      STUDIO_GATEWAY_FILE,
      [
        "import { classifyStudioRoute } from '@tamesystems/jde-orchestrator/studio'",
        'export function ok(reqUrl: string, mountPath: string, origin: string) {',
        '  const upstream = reqUrl.startsWith(`${mountPath}/`) ? reqUrl.slice(mountPath.length) : reqUrl',
        '  const u = new URL(upstream, origin)',
        "  return classifyStudioRoute(u.pathname, 'GET')",
        '}',
      ].join('\n'),
    ),
  ).toEqual([])
})

const R8_P1_NO_DEFAULTED_PORT_FILES = [
  'packages/rondo-stacks/src/jde-catalog.ts',
  'packages/rondo-stacks/src/bulk-recovery.ts',
  'packages/rondo-stacks/src/blob-store.ts',
  'packages/rondo-stacks/src/draft-store.ts',
  'packages/rondo-stacks/src/prepared-dispatch.ts',
  'packages/rondo-stacks/src/transaction-runner.ts',
  'packages/rondo-stacks/src/transaction-foreach.ts',
  'packages/rondo-stacks/src/offline-queue.ts',
  'packages/rondo-stacks/src/run-store.ts',
  'packages/rondo-stacks/src/session-transactions.ts',
  'packages/rondo-stacks/src/session-bulk.ts',
  'packages/rondo-stacks/src/session-print.ts',
  'packages/rondo-stacks/src/durable-write-capability.ts',
  'packages/rondo-stacks/src/spec-signing.ts',
  'packages/rondo-stacks/src/host-controller.ts',
  'packages/rondo-stacks/src/mutation-checkpoint-journal.ts',
  'packages/rondo-orchestrator/src/test-suites.ts',
  'packages/rondo-orchestrator/src/live-dispatch.ts',
  'packages/rondo-orchestrator/src/debugger-scheduler.ts',
  'packages/rondo-orchestrator/src/workflow-durable-request.ts',
  'packages/durable-effects/src/kernel.ts',
  'packages/durable-effects/src/journal-store.ts',
] as const

const R8_P1_SHIPPED_ENTRYPOINTS = [
  'apps/studio/app/main.tsx',
  'apps/player/app/main.tsx',
  'apps/player-android/index.ts',
  'apps/web/app/main.tsx',
  'packages/rondo-ignition-web/src/index.ts',
  'packages/rondo-ignition-web/src/runtime-env.ts',
  'packages/rondo-packager/src/index.ts',
  'packages/rondo-packager/src/android-project.ts',
  'packages/rondo-packager/src/browser-zip.ts',
  'packages/rondo-packager/src/target-compiler.ts',
  'packages/rondo-packager/src/ignition-project.ts',
  'packages/rondo-packager/src/vite.ts',
] as const

const R8_P1_FORBIDDEN_MEMORY_CONSTRUCTORS: ReadonlySet<string> = new Set([
  'createMemoryJournalStore',
  'createMemoryStackRuntimeEnv',
  'createMemoryBlobStore',
  'createMemoryCasKv',
])

const R8_P1_SAFETY_PORT_NAMES: ReadonlySet<string> = new Set([
  'env',
  'runtimeEnv',
  'journalStore',
  'journal',
  'blobStore',
  'casKv',
  'storage',
  'store',
])

const R8_P1_BEST_EFFORT_VALUES: ReadonlySet<string> = new Set(['accept-best-effort', 'best-effort'])

const R8_P1_DEFAULT_PORT_IDENT_RE =
  /^(?:DEFAULT_(?:STACK_RUNTIME_|RUNTIME_|JOURNAL_|BLOB_|CAS_|STORAGE_)?(?:ENV|STORE|JOURNAL)|(?:fallback|memory)(?:Journal|Blob|Cas|Storage|Runtime)(?:Store|Env|Cache)?)$/i

const R8_P1_FORBIDDEN_FALLBACK_CALLEES: ReadonlySet<string> = new Set([
  'defaultStackRuntimeEnv',
  'createMemoryJournalStore',
  'createMemoryStackRuntimeEnv',
  'createMemoryBlobStore',
  'createMemoryCasKv',
])

const R8_P1_CATALOG_FORBIDDEN_CALLEES: ReadonlySet<string> = new Set([
  'createMemoryJournalStore',
  'createMemoryStackRuntimeEnv',
  'createKeyValueJournalStore',
  'createJournalStore',
  'defaultStackRuntimeEnv',
])

function isTestingModulePath(file: string): boolean {
  return /(?:^|\/)testing\.tsx?$/.test(file) || /\/testing\//.test(file)
}

function isTestingModuleSpecifier(specifier: string): boolean {
  return (
    specifier === '@tamesystems/jde-testing' ||
    specifier.startsWith('@tamesystems/jde-testing/') ||
    /(?:^|\/)testing(?:\.[cm]?[jt]sx?)?$/.test(specifier) ||
    /\/testing\//.test(specifier)
  )
}

function isBooleanLiteral(node: EstreeNode, expected: boolean): boolean {
  const expr = unwrapExpression(node)
  return expr.type === 'Literal' && expr.value === expected
}

function readLogicalTargetName(node: EstreeNode): string | undefined {
  const expr = unwrapExpression(node)
  const direct = readIdentifierName(expr)
  if (direct !== undefined) {
    return direct
  }
  return expr.type === 'MemberExpression' ? readMemberPropertyName(expr) : undefined
}

function isForbiddenFallbackCalleeName(calleeName: string | undefined): boolean {
  if (calleeName === undefined) {
    return false
  }
  return (
    R8_P1_FORBIDDEN_FALLBACK_CALLEES.has(calleeName) ||
    calleeName.startsWith('createMemory') ||
    /^(?:get|create)Fallback.*(?:Journal|Store|Env)/i.test(calleeName)
  )
}

function isForbiddenPortFallbackExpr(node: EstreeNode): boolean {
  const expr = unwrapExpression(node)
  const ident = readIdentifierName(expr)
  if (ident !== undefined && R8_P1_DEFAULT_PORT_IDENT_RE.test(ident)) {
    return true
  }
  if (expr.type === 'CallExpression' && isEstreeNode(expr.callee)) {
    return isForbiddenFallbackCalleeName(extractCalledName(expr.callee))
  }
  if (expr.type === 'NewExpression' && isEstreeNode(expr.callee)) {
    const ctor = readIdentifierName(unwrapExpression(expr.callee))
    return ctor === 'Map' || ctor === 'WeakMap'
  }
  return false
}

function readPropertyKeyName(prop: EstreeNode): string | undefined {
  if (prop.computed === true) {
    return isEstreeNode(prop.key) ? staticStringValue(prop.key) : undefined
  }
  return readIdentifierName(prop.key)
}

function nodeLine(sourceText: string, node: EstreeNode): number {
  return lineOfOffset(sourceText, typeof node.start === 'number' ? node.start : 0)
}

function isDurabilityPolicyName(name: string | undefined): boolean {
  return name === 'mutationDurability' || name === 'durability'
}

function isBestEffortFlagName(name: string | undefined): boolean {
  return name === 'allowBestEffortMutations' || name === 'allowBestEffort'
}

function readBestEffortValue(node: EstreeNode): string | undefined {
  const strVal = staticStringValue(node)
  return strVal !== undefined && R8_P1_BEST_EFFORT_VALUES.has(strVal) ? strVal : undefined
}

function collectForbiddenImportedMemoryNames(stmt: EstreeNode): string[] {
  const found: string[] = []
  const specs = Array.isArray(stmt.specifiers) ? stmt.specifiers : []
  for (const spec of specs) {
    if (!isEstreeNode(spec) || spec.importKind === 'type' || spec.type !== 'ImportSpecifier') {
      continue
    }
    const imported = readIdentifierName(spec.imported)
    if (imported !== undefined && R8_P1_FORBIDDEN_MEMORY_CONSTRUCTORS.has(imported)) {
      found.push(imported)
    }
  }
  return found
}

function collectNoDefaultedPortImportViolations(
  file: string,
  sourceText: string,
  program: EstreeNode,
  failures: string[],
): void {
  for (const stmt of programBody(program)) {
    if (stmt.type !== 'ImportDeclaration' || stmt.importKind === 'type') {
      continue
    }
    const line = nodeLine(sourceText, stmt)
    const source =
      isEstreeNode(stmt.source) && typeof stmt.source.value === 'string' ? stmt.source.value : ''
    if (isTestingModuleSpecifier(source)) {
      failures.push(
        `${file}:${line}: no-defaulted-port forbids importing /testing specifier "${source}"`,
      )
    }
    for (const imported of collectForbiddenImportedMemoryNames(stmt)) {
      failures.push(
        `${file}:${line}: no-defaulted-port forbids importing memory port constructor "${imported}"`,
      )
    }
  }
}

function isDefaultStackRuntimeEnvCall(expr: unknown): boolean {
  if (!isEstreeNode(expr)) {
    return false
  }
  const unwrapped = unwrapExpression(expr)
  return (
    unwrapped.type === 'CallExpression' &&
    isEstreeNode(unwrapped.callee) &&
    extractCalledName(unwrapped.callee) === 'defaultStackRuntimeEnv'
  )
}

function checkNoDefaultedPortVarDecl(
  file: string,
  sourceText: string,
  node: EstreeNode,
  failures: string[],
): void {
  const idName = readIdentifierName(node.id)
  if (idName !== undefined && R8_P1_FORBIDDEN_MEMORY_CONSTRUCTORS.has(idName)) {
    failures.push(
      `${file}:${nodeLine(sourceText, node)}: no-defaulted-port forbids declaring memory port constructor "${idName}"`,
    )
  }
  if (idName !== undefined && R8_P1_DEFAULT_PORT_IDENT_RE.test(idName)) {
    failures.push(
      `${file}:${nodeLine(sourceText, node)}: no-defaulted-port forbids silent default port binding "${idName}"`,
    )
  }
  if (isDefaultStackRuntimeEnvCall(node.init)) {
    failures.push(
      `${file}:${nodeLine(sourceText, node)}: no-defaulted-port forbids initializing "${idName ?? '(binding)'}" with defaultStackRuntimeEnv(...)`,
    )
  }
}

function checkNoDefaultedPortAssignment(
  file: string,
  sourceText: string,
  node: EstreeNode,
  failures: string[],
): void {
  if (!isEstreeNode(node.left) || !isEstreeNode(node.right)) {
    return
  }
  const leftName = readIdentifierName(node.left)
  const right = unwrapExpression(node.right)
  if (leftName !== undefined && R8_P1_SAFETY_PORT_NAMES.has(leftName)) {
    failures.push(
      `${file}:${nodeLine(sourceText, node)}: no-defaulted-port forbids defaulted safety-critical port parameter/property "${leftName}"`,
    )
    return
  }
  if (isForbiddenPortFallbackExpr(right)) {
    failures.push(
      `${file}:${nodeLine(sourceText, node)}: no-defaulted-port forbids defaulting "${leftName ?? '(pattern)'}" to a default/memory port`,
    )
    return
  }
  const bestEffort = readBestEffortValue(right)
  if (isDurabilityPolicyName(leftName) && bestEffort !== undefined) {
    failures.push(
      `${file}:${nodeLine(sourceText, node)}: no-defaulted-port forbids defaulting "${leftName}" to "${bestEffort}"`,
    )
  } else if (isBestEffortFlagName(leftName) && isBooleanLiteral(right, true)) {
    failures.push(
      `${file}:${nodeLine(sourceText, node)}: no-defaulted-port forbids defaulting "${leftName}" to true`,
    )
  }
}

function checkNoDefaultedPortLogical(
  file: string,
  sourceText: string,
  node: EstreeNode,
  failures: string[],
): void {
  if (
    (node.operator !== '??' && node.operator !== '||') ||
    !isEstreeNode(node.left) ||
    !isEstreeNode(node.right)
  ) {
    return
  }
  const leftName = readLogicalTargetName(node.left)
  const right = unwrapExpression(node.right)
  if (
    leftName !== undefined &&
    R8_P1_SAFETY_PORT_NAMES.has(leftName) &&
    isForbiddenPortFallbackExpr(right)
  ) {
    failures.push(
      `${file}:${nodeLine(sourceText, node)}: no-defaulted-port forbids silent fallback for "${leftName}" via "${node.operator}"`,
    )
    return
  }
  const bestEffort = readBestEffortValue(right)
  if (isDurabilityPolicyName(leftName) && bestEffort !== undefined) {
    failures.push(
      `${file}:${nodeLine(sourceText, node)}: no-defaulted-port forbids best-effort fallback "${leftName} ${node.operator} '${bestEffort}'"`,
    )
  } else if (isBestEffortFlagName(leftName) && isBooleanLiteral(right, true)) {
    failures.push(
      `${file}:${nodeLine(sourceText, node)}: no-defaulted-port forbids best-effort fallback "${leftName} ${node.operator} true"`,
    )
  }
}

function checkNoDefaultedPortObjectProp(
  file: string,
  sourceText: string,
  node: EstreeNode,
  failures: string[],
): void {
  const props = Array.isArray(node.properties) ? node.properties : []
  for (const prop of props) {
    if (!isEstreeNode(prop) || prop.type !== 'Property' || !isEstreeNode(prop.value)) {
      continue
    }
    const keyName = readPropertyKeyName(prop)
    if (isBestEffortFlagName(keyName) && isBooleanLiteral(prop.value, true)) {
      failures.push(
        `${file}:${nodeLine(sourceText, prop)}: no-defaulted-port forbids literal "${keyName}: true" in production module`,
      )
    }
    const bestEffort = readBestEffortValue(prop.value)
    if (keyName === 'mutationDurability' && bestEffort !== undefined) {
      failures.push(
        `${file}:${nodeLine(sourceText, prop)}: no-defaulted-port forbids literal "mutationDurability: '${bestEffort}'" in production module`,
      )
    }
  }
}

function checkResolveCatalogJournalFallback(
  file: string,
  sourceText: string,
  program: EstreeNode,
  failures: string[],
): void {
  if (file !== 'packages/rondo-stacks/src/jde-catalog.ts') {
    return
  }
  const fnNode = findNamedFunctionDecl(program, 'resolveCatalogJournal')
  if (fnNode === undefined) {
    return
  }
  walkAstNodes(fnNode, (node) => {
    if (node.type === 'CallExpression' && isEstreeNode(node.callee)) {
      const called = extractCalledName(node.callee)
      if (called !== undefined && R8_P1_CATALOG_FORBIDDEN_CALLEES.has(called)) {
        failures.push(
          `${file}:${nodeLine(sourceText, node)}: resolveCatalogJournal must fail closed; calling "${called}" as a fallback is forbidden`,
        )
      }
    }
    if (node.type === 'NewExpression' && isEstreeNode(node.callee)) {
      const ctor = readIdentifierName(unwrapExpression(node.callee))
      if (ctor === 'Map' || ctor === 'WeakMap') {
        failures.push(
          `${file}:${nodeLine(sourceText, node)}: resolveCatalogJournal must not construct an in-memory "${ctor}" journal fallback`,
        )
      }
    }
  })
}

function checkNoDefaultedPortDeclOrCall(
  file: string,
  sourceText: string,
  node: EstreeNode,
  failures: string[],
): boolean {
  if (node.type === 'FunctionDeclaration') {
    const fnName = readIdentifierName(node.id)
    if (fnName !== undefined && R8_P1_FORBIDDEN_MEMORY_CONSTRUCTORS.has(fnName)) {
      failures.push(
        `${file}:${nodeLine(sourceText, node)}: no-defaulted-port forbids declaring memory port constructor "${fnName}"`,
      )
    }
    return true
  }
  if (node.type === 'CallExpression' && isEstreeNode(node.callee)) {
    const called = extractCalledName(node.callee)
    if (called !== undefined && R8_P1_FORBIDDEN_MEMORY_CONSTRUCTORS.has(called)) {
      failures.push(
        `${file}:${nodeLine(sourceText, node)}: no-defaulted-port forbids calling memory port constructor "${called}"`,
      )
    }
    return true
  }
  return false
}

function checkNoDefaultedPortNode(
  file: string,
  sourceText: string,
  node: EstreeNode,
  failures: string[],
): void {
  if (checkNoDefaultedPortDeclOrCall(file, sourceText, node, failures)) {
    return
  }
  if (node.type === 'VariableDeclarator') {
    checkNoDefaultedPortVarDecl(file, sourceText, node, failures)
  } else if (node.type === 'AssignmentPattern') {
    checkNoDefaultedPortAssignment(file, sourceText, node, failures)
  } else if (node.type === 'LogicalExpression') {
    checkNoDefaultedPortLogical(file, sourceText, node, failures)
  } else if (node.type === 'ObjectExpression') {
    checkNoDefaultedPortObjectProp(file, sourceText, node, failures)
  }
}

function noDefaultedPortViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const program = programOverride ?? parseModuleAst(file, sourceText).program
  if (program === undefined) {
    return [`${file}: could not parse source for no-defaulted-port AST check`]
  }
  const failures: string[] = []
  collectNoDefaultedPortImportViolations(file, sourceText, program, failures)
  walkAstNodes(program, (node) => {
    checkNoDefaultedPortNode(file, sourceText, node, failures)
  })
  checkResolveCatalogJournalFallback(file, sourceText, program, failures)
  return failures
}

function checkR8P1NoDefaultedPortGate(): string[] {
  const failures: string[] = []
  for (const file of R8_P1_NO_DEFAULTED_PORT_FILES) {
    const { sourceText, program } = parseFileCached(file)
    failures.push(...noDefaultedPortViolations(file, sourceText, program))
  }
  return failures
}

function collectReachableImportViolations(
  modFile: string,
  sourceText: string,
  stmt: EstreeNode,
  findings: string[],
): void {
  if (stmt.importKind === 'type') {
    return
  }
  for (const imported of collectForbiddenImportedMemoryNames(stmt)) {
    findings.push(
      `${modFile}:${nodeLine(sourceText, stmt)}: imports forbidden memory helper "${imported}"`,
    )
  }
}

function collectReachableReexportViolations(
  modFile: string,
  sourceText: string,
  stmt: EstreeNode,
  findings: string[],
): void {
  if (stmt.exportKind === 'type' || !isEstreeNode(stmt.source)) {
    return
  }
  const specs = Array.isArray(stmt.specifiers) ? stmt.specifiers : []
  for (const spec of specs) {
    if (!isEstreeNode(spec) || spec.exportKind === 'type') {
      continue
    }
    const name = readIdentifierName(spec.local) ?? readIdentifierName(spec.exported)
    if (name !== undefined && R8_P1_FORBIDDEN_MEMORY_CONSTRUCTORS.has(name)) {
      findings.push(
        `${modFile}:${nodeLine(sourceText, stmt)}: re-exports forbidden memory helper "${name}"`,
      )
    }
  }
}

function collectReachableModuleAstFindings(
  modFile: string,
  sourceText: string,
  program: EstreeNode,
): readonly string[] {
  const findings: string[] = []
  for (const stmt of programBody(program)) {
    if (stmt.type === 'ImportDeclaration') {
      collectReachableImportViolations(modFile, sourceText, stmt, findings)
    } else if (stmt.type === 'ExportNamedDeclaration') {
      collectReachableReexportViolations(modFile, sourceText, stmt, findings)
    }
  }
  walkAstNodes(program, (node) => {
    if (node.type === 'CallExpression' && isEstreeNode(node.callee)) {
      const called = extractCalledName(node.callee)
      if (called !== undefined && R8_P1_FORBIDDEN_MEMORY_CONSTRUCTORS.has(called)) {
        const line = lineOfOffset(sourceText, typeof node.start === 'number' ? node.start : 0)
        findings.push(`${modFile}:${line}: calls forbidden memory helper "${called}"`)
      }
    } else if (node.type === 'ImportExpression' && isEstreeNode(node.source)) {
      const spec = staticStringValue(node.source)
      if (spec !== undefined && isTestingModuleSpecifier(spec)) {
        const line = lineOfOffset(sourceText, typeof node.start === 'number' ? node.start : 0)
        findings.push(
          `${modFile}:${line}: dynamically imports forbidden /testing specifier "${spec}"`,
        )
      }
    }
  })
  return findings
}

async function checkProductionEntrypointReachability(
  rootDir: string,
  entrypoints: readonly string[],
): Promise<string[]> {
  const { createValueDependencyGraph } = await import('./tier0-purity.ts')
  const graph = createValueDependencyGraph(rootDir)
  const moduleFindingsCache = new Map<string, readonly string[]>()
  const inspectModule = (modFile: string): readonly string[] => {
    const cached = moduleFindingsCache.get(modFile)
    if (cached !== undefined) {
      return cached
    }
    const findings: string[] = []
    if (isTestingModulePath(modFile)) {
      findings.push(`${modFile}: shipped entrypoint reaches /testing module`)
    }
    const mod = graph.getModule(modFile)
    if (mod !== undefined) {
      for (const edge of mod.valueImports) {
        if (isTestingModuleSpecifier(edge.specifier)) {
          findings.push(
            `${modFile}:${edge.line}: imports forbidden /testing specifier "${edge.specifier}"`,
          )
        }
      }
      if (mod.program !== undefined) {
        findings.push(...collectReachableModuleAstFindings(modFile, mod.sourceText, mod.program))
      }
    }
    moduleFindingsCache.set(modFile, findings)
    return findings
  }
  const failures: string[] = []
  for (const entryFile of entrypoints) {
    const closure = graph.getValueClosure(entryFile)
    for (const missing of closure.missingFiles) {
      failures.push(`${entryFile}: missing file in value closure "${missing}"`)
    }
    for (const err of closure.parseErrors) {
      failures.push(`${entryFile} -> ${err.file}: parse error: ${err.message}`)
    }
    for (const edge of closure.unresolved) {
      if (isTestingModuleSpecifier(edge.specifier)) {
        failures.push(
          `${entryFile} -> ${edge.fromFile}:${edge.line}: imports forbidden /testing specifier "${edge.specifier}"`,
        )
      }
    }
    for (const modFile of closure.files) {
      for (const finding of inspectModule(modFile)) {
        failures.push(`${entryFile} -> ${finding}`)
      }
    }
  }
  return failures
}

async function writeSyntheticWorkspaceFiles(
  rootDir: string,
  files: Readonly<Record<string, string>>,
): Promise<void> {
  const { mkdir, writeFile } = await import('node:fs/promises')
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = resolve(rootDir, relPath)
    await mkdir(dirname(absPath), { recursive: true })
    await writeFile(absPath, content, 'utf8')
  }
}

it('enforces R8-P1 no-defaulted-port Oxc AST gate across safety-critical write, trust, and journal modules', () => {
  expect(checkR8P1NoDefaultedPortGate()).toEqual([])

  // Negative control 1: re-adding a memory-journal fallback in jde-catalog.ts
  expect(
    noDefaultedPortViolations(
      'packages/rondo-stacks/src/jde-catalog.ts',
      [
        "import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'",
        'function resolveCatalogJournal(env?: { journalStore?: unknown }) {',
        '  return { ok: true, store: env?.journalStore ?? createMemoryJournalStore() }',
        '}',
      ].join('\n'),
    ),
  ).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/forbids importing \/testing specifier/),
      expect.stringMatching(/forbids importing memory port constructor "createMemoryJournalStore"/),
      expect.stringMatching(/forbids calling memory port constructor "createMemoryJournalStore"/),
      expect.stringMatching(/forbids silent fallback for "journalStore"/),
      expect.stringMatching(/resolveCatalogJournal must fail closed/),
    ]),
  )
  expect(
    noDefaultedPortViolations(
      'packages/rondo-stacks/src/jde-catalog.ts',
      [
        'const fallbackJournalCache = new WeakMap<object, unknown>()',
        'function resolveCatalogJournal(client: object) {',
        '  const mem = new Map<string, string>()',
        '  const store = createKeyValueJournalStore({ storage: () => mem })',
        '  fallbackJournalCache.set(client, store)',
        '  return { ok: true, store }',
        '}',
      ].join('\n'),
    ),
  ).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/forbids silent default port binding "fallbackJournalCache"/),
      expect.stringMatching(/resolveCatalogJournal must not construct an in-memory "Map"/),
      expect.stringMatching(/resolveCatalogJournal must fail closed.*createKeyValueJournalStore/),
    ]),
  )

  // Negative control 2: calling forbidden memory port constructors in audited write/journal modules
  for (const [file, ctor] of [
    ['packages/rondo-stacks/src/prepared-dispatch.ts', 'createMemoryStackRuntimeEnv'],
    ['packages/rondo-stacks/src/blob-store.ts', 'createMemoryBlobStore'],
    ['packages/durable-effects/src/journal-store.ts', 'createMemoryCasKv'],
    ['packages/rondo-orchestrator/src/live-dispatch.ts', 'createMemoryJournalStore'],
  ] as const) {
    expect(noDefaultedPortViolations(file, `export function bad() { return ${ctor}() }`)).toEqual([
      expect.stringMatching(new RegExp(`forbids calling memory port constructor "${ctor}"`)),
    ])
  }

  // Negative control 3: defaulting safety-critical port parameters, properties, or durability policy
  expect(
    noDefaultedPortViolations(
      'packages/rondo-stacks/src/bulk-recovery.ts',
      [
        'const DEFAULT_ENV = defaultStackRuntimeEnv("default", "read-only")',
        'export function bad1(env = DEFAULT_ENV) { return env }',
        'export function bad2(opts: { env?: unknown }) { return opts.env ?? DEFAULT_ENV }',
        'export function bad3(env = defaultStackRuntimeEnv("x", "live")) { return env }',
        'export function bad4(journalStore?: unknown) { return journalStore ?? createMemoryJournalStore() }',
        'export function bad5(opts: { mutationDurability?: string }) { return opts.mutationDurability ?? "accept-best-effort" }',
        'export function bad6({ allowBestEffortMutations = true }: { allowBestEffortMutations?: boolean }) { return allowBestEffortMutations }',
      ].join('\n'),
    ),
  ).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/forbids silent default port binding "DEFAULT_ENV"/),
      expect.stringMatching(/forbids defaulted safety-critical port parameter\/property "env"/),
      expect.stringMatching(/forbids silent fallback for "env"/),
      expect.stringMatching(/forbids silent fallback for "journalStore"/),
      expect.stringMatching(
        /forbids best-effort fallback "mutationDurability \?\? 'accept-best-effort'"/,
      ),
      expect.stringMatching(/forbids defaulting "allowBestEffortMutations" to true/),
    ]),
  )

  // Negative control 4: retired createMemoryStackRuntimeEnv exemptions in bulk-recovery.ts and core.ts are now caught
  expect(
    noDefaultedPortViolations(
      'packages/rondo-stacks/src/bulk-recovery.ts',
      'export function createMemoryStackRuntimeEnv() { return createMemoryJournalStore() }',
    ),
  ).toEqual([
    expect.stringMatching(
      /forbids declaring memory port constructor "createMemoryStackRuntimeEnv"/,
    ),
    expect.stringMatching(/forbids calling memory port constructor "createMemoryJournalStore"/),
  ])
  const syntheticCoreSource = "export { createMemoryStackRuntimeEnv } from './testing.ts'"
  const syntheticCoreProgram = parseModuleAst(
    'packages/rondo-stacks/src/core.ts',
    syntheticCoreSource,
  ).program
  expect(syntheticCoreProgram).toBeDefined()
  expect(
    collectReachableModuleAstFindings(
      'packages/rondo-stacks/src/core.ts',
      syntheticCoreSource,
      syntheticCoreProgram!,
    ),
  ).toEqual([
    expect.stringMatching(/re-exports forbidden memory helper "createMemoryStackRuntimeEnv"/),
  ])

  // Positive control: fail-closed explicit port wiring passes cleanly
  expect(
    noDefaultedPortViolations(
      'packages/rondo-stacks/src/jde-catalog.ts',
      [
        'function resolveCatalogJournal(env?: { journalStore?: unknown; mutationDurability?: string }) {',
        '  if (env?.journalStore !== undefined) {',
        '    return { ok: true, store: env.journalStore, allowBestEffort: env.mutationDurability === "accept-best-effort" }',
        '  }',
        '  return { ok: false, message: "Durable journal storage is required." }',
        '}',
      ].join('\n'),
    ),
  ).toEqual([])
})

it('enforces R8-P1 static reachability gate keeping /testing and memory port helpers out of shipped production entrypoints', async () => {
  expect(
    await checkProductionEntrypointReachability(resolve('.'), R8_P1_SHIPPED_ENTRYPOINTS),
  ).toEqual([])

  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const fixtureRoot = await mkdtemp(resolve(tmpdir(), 'r8-p1-reachability-'))
  try {
    await writeSyntheticWorkspaceFiles(fixtureRoot, {
      'packages/rondo-stacks/package.json': JSON.stringify({
        name: '@tamesystems/rondo-stacks',
        exports: {
          '.': './src/index.ts',
          './testing': './src/testing.ts',
        },
      }),
      'packages/rondo-stacks/src/index.ts': 'export const cleanStackApi = () => "ok"\n',
      'packages/rondo-stacks/src/bulk-recovery.ts':
        'export function createMemoryStackRuntimeEnv() { return {} }\n',
      'packages/rondo-stacks/src/testing.ts':
        'export { createMemoryStackRuntimeEnv } from "./bulk-recovery.ts"\n',
      'packages/durable-effects/package.json': JSON.stringify({
        name: '@tamesystems/durable-effects',
        exports: {
          '.': './src/index.ts',
          './testing': './src/testing.ts',
        },
      }),
      'packages/durable-effects/src/index.ts': 'export const runDurableEffect = () => "ok"\n',
      'packages/durable-effects/src/testing.ts':
        'export function createMemoryJournalStore() { return {} }\n',
      'apps/demo-app/package.json': JSON.stringify({ name: '@tamesystems/demo-app' }),
      'apps/demo-app/app/mid-clean.ts': [
        "import { cleanStackApi } from '@tamesystems/rondo-stacks'",
        "import { runDurableEffect } from '@tamesystems/durable-effects'",
        'export const runClean = () => [cleanStackApi(), runDurableEffect()]',
      ].join('\n'),
      'apps/demo-app/app/clean.tsx': [
        "import { runClean } from './mid-clean.ts'",
        'export const main = () => runClean()',
      ].join('\n'),
      'apps/demo-app/app/hop-stacks-testing.ts': [
        "import { createMemoryStackRuntimeEnv } from '@tamesystems/rondo-stacks/testing'",
        'export const leak = () => createMemoryStackRuntimeEnv()',
      ].join('\n'),
      'apps/demo-app/app/bad-stacks-testing.tsx': [
        "import { leak } from './hop-stacks-testing.ts'",
        'export const main = () => leak()',
      ].join('\n'),
      'apps/demo-app/app/hop-durable-testing.ts': [
        "import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'",
        'export const leak = () => createMemoryJournalStore()',
      ].join('\n'),
      'apps/demo-app/app/bad-durable-testing.tsx': [
        "import { leak } from './hop-durable-testing.ts'",
        'export const main = () => leak()',
      ].join('\n'),
      'apps/demo-app/app/local-mem-journal.ts':
        'export function createMemoryJournalStore() { return {} }\n',
      'apps/demo-app/app/hop-mem-journal.ts': [
        "import { createMemoryJournalStore } from './local-mem-journal.ts'",
        'export const leak = () => createMemoryJournalStore()',
      ].join('\n'),
      'apps/demo-app/app/bad-mem-journal.tsx': [
        "import { leak } from './hop-mem-journal.ts'",
        'export const main = () => leak()',
      ].join('\n'),
      'apps/demo-app/app/hop-mem-env.ts': [
        "import { createMemoryStackRuntimeEnv } from '../../../packages/rondo-stacks/src/bulk-recovery.ts'",
        'export const leak = () => createMemoryStackRuntimeEnv()',
      ].join('\n'),
      'apps/demo-app/app/bad-mem-env.tsx': [
        "import { leak } from './hop-mem-env.ts'",
        'export const main = () => leak()',
      ].join('\n'),
    })

    // Positive control: clean 2-hop workspace graph passes
    expect(
      await checkProductionEntrypointReachability(fixtureRoot, ['apps/demo-app/app/clean.tsx']),
    ).toEqual([])

    // Negative control 1: 2-hop transitive import of @tamesystems/rondo-stacks/testing
    expect(
      await checkProductionEntrypointReachability(fixtureRoot, [
        'apps/demo-app/app/bad-stacks-testing.tsx',
      ]),
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/reaches \/testing module/),
        expect.stringMatching(/@tamesystems\/rondo-stacks\/testing/),
        expect.stringMatching(/imports forbidden memory helper "createMemoryStackRuntimeEnv"/),
        expect.stringMatching(/calls forbidden memory helper "createMemoryStackRuntimeEnv"/),
      ]),
    )

    // Negative control 2: 2-hop transitive import of @tamesystems/durable-effects/testing
    expect(
      await checkProductionEntrypointReachability(fixtureRoot, [
        'apps/demo-app/app/bad-durable-testing.tsx',
      ]),
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/reaches \/testing module/),
        expect.stringMatching(/@tamesystems\/durable-effects\/testing/),
        expect.stringMatching(/imports forbidden memory helper "createMemoryJournalStore"/),
        expect.stringMatching(/calls forbidden memory helper "createMemoryJournalStore"/),
      ]),
    )

    // Negative control 3: 2-hop transitive import/call of createMemoryJournalStore (non-/testing path)
    expect(
      await checkProductionEntrypointReachability(fixtureRoot, [
        'apps/demo-app/app/bad-mem-journal.tsx',
      ]),
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/imports forbidden memory helper "createMemoryJournalStore"/),
        expect.stringMatching(/calls forbidden memory helper "createMemoryJournalStore"/),
      ]),
    )

    // Negative control 4: 2-hop transitive import/call of createMemoryStackRuntimeEnv (non-/testing path)
    expect(
      await checkProductionEntrypointReachability(fixtureRoot, [
        'apps/demo-app/app/bad-mem-env.tsx',
      ]),
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/imports forbidden memory helper "createMemoryStackRuntimeEnv"/),
        expect.stringMatching(/calls forbidden memory helper "createMemoryStackRuntimeEnv"/),
      ]),
    )
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true })
  }
})

function collectForbiddenMemoryEnvReexports(
  file: string,
  sourceText: string,
  stmt: EstreeNode,
): string[] {
  const specs = Array.isArray(stmt.specifiers) ? stmt.specifiers : []
  const violations: string[] = []
  for (const spec of specs) {
    if (!isEstreeNode(spec)) {
      continue
    }
    if (
      readIdentifierName(spec.local) === 'createMemoryStackRuntimeEnv' ||
      readIdentifierName(spec.exported) === 'createMemoryStackRuntimeEnv'
    ) {
      violations.push(
        `${file}:${nodeLine(sourceText, stmt)}: re-exports forbidden memory helper "createMemoryStackRuntimeEnv"`,
      )
    }
  }
  return violations
}

function collectMemoryStackRuntimeEnvBarrelViolations(
  file: string,
  sourceText: string,
  programOverride?: EstreeNode,
): string[] {
  const program = programOverride ?? parseModuleAst(file, sourceText).program
  if (program === undefined) {
    return [`${file}: could not parse source for createMemoryStackRuntimeEnv barrel check`]
  }
  const violations: string[] = []
  if (collectDeclaredNamesInAst(program).has('createMemoryStackRuntimeEnv')) {
    violations.push(`${file}: declares forbidden memory helper "createMemoryStackRuntimeEnv"`)
  }
  for (const stmt of programBody(program)) {
    if (stmt.type !== 'ExportNamedDeclaration') {
      continue
    }
    if (isEstreeNode(stmt.source)) {
      violations.push(...collectForbiddenMemoryEnvReexports(file, sourceText, stmt))
    } else if (collectDeclaredExportNames(stmt).includes('createMemoryStackRuntimeEnv')) {
      violations.push(
        `${file}:${nodeLine(sourceText, stmt)}: exports forbidden memory helper "createMemoryStackRuntimeEnv"`,
      )
    }
  }
  return violations
}

it('bans createMemoryStackRuntimeEnv declarations and exports in rondo-stacks production barrels', () => {
  const barrelFiles = [
    'packages/rondo-stacks/src/bulk-recovery.ts',
    'packages/rondo-stacks/src/core.ts',
    'packages/rondo-stacks/src/index.ts',
  ] as const
  const violations = barrelFiles.flatMap((file) => {
    const { sourceText, program } = parseFileCached(file)
    return collectMemoryStackRuntimeEnvBarrelViolations(file, sourceText, program)
  })
  expect(violations).toEqual([])

  // Negative controls: declaration and re-export are caught
  expect(
    collectMemoryStackRuntimeEnvBarrelViolations(
      'packages/rondo-stacks/src/bulk-recovery.ts',
      'export function createMemoryStackRuntimeEnv() { return {} }\n',
    ),
  ).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/declares forbidden memory helper "createMemoryStackRuntimeEnv"/),
      expect.stringMatching(/exports forbidden memory helper "createMemoryStackRuntimeEnv"/),
    ]),
  )
  expect(
    collectMemoryStackRuntimeEnvBarrelViolations(
      'packages/rondo-stacks/src/core.ts',
      "export { createMemoryStackRuntimeEnv } from './bulk-recovery.ts'\n",
    ),
  ).toEqual([
    expect.stringMatching(/re-exports forbidden memory helper "createMemoryStackRuntimeEnv"/),
  ])
})

// Only JSX props count. Stack specs can still describe placeholders on player fields.
// Lower these ceilings as guidance moves to hints. New and swept files start at zero.
const studioPlaceholderCeilings = new Map<string, number>([
  ['App.tsx', 3],
  ['DirectAisConnectModal.tsx', 6],
  ['DiscoverPanel.tsx', 12],
  ['ExportHandoffModal.tsx', 8],
  ['RunSimulatorBar.tsx', 4],
  ['SpecEditorPanel.tsx', 1],
  ['studio/ActionStepEditor.tsx', 23],
  ['studio/AdvancedRulesEditors.tsx', 6],
  ['studio/AiCopilotDrawer.tsx', 4],
  ['studio/BindDataPicker.tsx', 2],
  ['studio/CommandPaletteModal.tsx', 1],
  ['studio/HandheldInspectors.tsx', 7],
  ['studio/InlineListEditors.tsx', 15],
  ['studio/InspectorControls.tsx', 2],
  ['studio/JdeMetadataPanels.tsx', 2],
  ['studio/OrchestrationTestPanel.tsx', 2],
  ['studio/PatchPreviewModal.tsx', 1],
  ['studio/Phase20Inspectors.tsx', 12],
  ['studio/SnapshotsModal.tsx', 1],
  ['studio/TemplateField.tsx', 3],
  ['studio/Wave3InspectorEditors.tsx', 11],
  ['studio/WaveFlowStepEditors.tsx', 19],
  ['studio/leaf-field-descriptors.tsx', 1],
])

function studioPlaceholderViolations(file: string, program: EstreeNode): string[] {
  let count = 0
  walkAstNodes(program, (node) => {
    if (
      node.type === 'JSXAttribute' &&
      isEstreeNode(node.name) &&
      node.name.name === 'placeholder'
    ) {
      count++
    }
  })
  const limit = studioPlaceholderCeilings.get(file) ?? 0
  return count > limit
    ? [`${file}: ${count} placeholder props exceed ${limit}. Use hint instead.`]
    : []
}

describe('Studio placeholder ratchet', () => {
  it('limits placeholder props per file under Studio stacks', () => {
    const root = 'apps/studio/app/stacks/'
    const violations = sourceFiles(root)
      .filter((file) => file.endsWith('.tsx') && !isTest(file))
      .flatMap((file) =>
        studioPlaceholderViolations(file.slice(root.length), parseFileCached(file).program),
      )
    expect(violations).toEqual([])
  })

  it('rejects a new placeholder in each swept file, a new file, and a file at its ceiling', () => {
    const field = '<TextField placeholder = {example} />'
    const violations = (file: string, source: string) => {
      const parsed = parseModuleAst(file, source)
      expect(parsed.errors).toEqual([])
      return studioPlaceholderViolations(file, parsed.program!)
    }
    for (const file of [
      'studio/InspectorParts.tsx',
      'studio/EnterpriseInspectors.tsx',
      'studio/AddOrchestrationModal.tsx',
      'PromotionWizardModal.tsx',
      'PublishPlayerModal.tsx',
      'studio/NewInspector.tsx',
    ]) {
      expect(violations(file, field)).toHaveLength(1)
    }
    for (const [file, limit] of studioPlaceholderCeilings) {
      const existing = field.repeat(limit)
      expect(violations(file, `<>${existing}</>`)).toEqual([])
      expect(violations(file, `<>${existing}${field}</>`)).toHaveLength(1)
    }
  })
})

const MONOLITH_LOC_CEILINGS: ReadonlyMap<string, number> = new Map([
  ['apps/studio/app/stacks/studio/VisualStudio.tsx', 430],
  ['packages/rondo-orchestrator/src/OrchestratorStudio.tsx', 220],
  ['packages/rondo-stacks/src/stack-session.ts', 3760],
  ['packages/rondo-orchestrator/src/FlowCanvas.tsx', 490],
])

const STRICT_PUBLISH_CALL_SITES: readonly string[] = [
  'packages/rondo-stacks/src/jde-catalog.ts',
  'packages/rondo-stacks/src/promotion.ts',
  'apps/studio/app/stacks/App.tsx',
  'apps/studio/app/stacks/PublishPlayerModal.tsx',
  'scripts/bake-stack.ts',
  'scripts/eject-stack.ts',
  'scripts/stacks-mcp.ts',
]

describe('GC-9.1 Pit-of-Success & Monolith LOC ratchet', () => {
  it('freezes the 4 monolith files at or below their GC-9 LOC ceilings', () => {
    const violations: string[] = []
    for (const [file, ceiling] of MONOLITH_LOC_CEILINGS) {
      const lines = readFileSync(file, 'utf8').split(/\r?\n/).length - 1
      if (lines > ceiling) {
        violations.push(`${file}: ${lines} LOC exceeds monolith ceiling ${ceiling}`)
      }
    }
    expect(violations).toEqual([])
  })

  it('bans dormant optional publishGate boolean flags in stacks lint & compiler', () => {
    for (const file of [
      'packages/rondo-stacks/src/lint.ts',
      'packages/rondo-stacks/src/compiled-plan.ts',
    ]) {
      const source = readFileSync(file, 'utf8')
      expect(source, `${file} must not declare optional publishGate flag`).not.toMatch(
        /\bpublishGate\s*\?:/,
      )
    }
  })

  it('enforces strict publish preflight across all production publish, promotion, bake, eject, and MCP entrypoints', () => {
    const violations: string[] = []
    for (const file of STRICT_PUBLISH_CALL_SITES) {
      const source = readFileSync(file, 'utf8')
      const usesStrict =
        /\b(?:preflightStackSpecForPublishAsync|lintStackSpecForPublishAsync|lintStackSpecForPublish|compileExecutablePlanAsync)\s*\(/.test(
          source,
        )
      if (!usesStrict) {
        violations.push(`${file}: missing strict M11 publish preflight call`)
      }
      if (
        /\blintStackSpecDeep\s*\(/.test(source) &&
        file !== 'packages/rondo-stacks/src/jde-catalog.ts'
      ) {
        violations.push(`${file}: uses draft lintStackSpecDeep instead of strict publish preflight`)
      }
    }
    expect(violations).toEqual([])
  })

  it('verifies every FIELD_DISPOSITION_LEDGER entry is wired in action/step descriptors', async () => {
    const { FIELD_DISPOSITION_LEDGER } =
      await import('../packages/rondo-stacks/src/compiled-plan.ts')
    for (const [field, entry] of Object.entries(FIELD_DISPOSITION_LEDGER)) {
      expect(entry.descriptorSlot, `${field} missing descriptor slot`).toBe(true)
      expect(entry.executor.trim().length, `${field} missing runtime executor`).toBeGreaterThan(0)
    }
  })
})

describe('GC-10 OCap Realms, WYSIWYS Commitments & PEP/PDP Approvals', () => {
  it('GC-10.1: forbids partial effectMode denylist and requires RehearsalRealm / ReadOnlyHost', () => {
    const bulkSrc = readFileSync('packages/rondo-stacks/src/bulk-recovery.ts', 'utf8')
    expect(bulkSrc).not.toMatch(/mode\s*===\s*'preview'\s*\|\|\s*mode\s*===\s*'design'/)
    expect(bulkSrc).toContain('assertRealmPermitsEffect')
    const realmSrc = readFileSync('packages/rondo-stacks/src/effect-realm.ts', 'utf8')
    expect(realmSrc).toContain('export function createEffectRealm')
    expect(realmSrc).toContain('export function createReadOnlyHostMembrane')
  })

  it('GC-10.2: wires EffectCommitment and WriteDestinationPolicy into executeIntent', () => {
    const capSrc = readFileSync('packages/rondo-stacks/src/durable-write-capability.ts', 'utf8')
    expect(capSrc).toContain('verifyEffectCommitment')
    expect(capSrc).toContain('assertDestinationAllowsWrite')
  })

  it('GC-10.3: bans *ALL wildcard bypass in approval-decision and enforces session/script PEP + reauth entitlement clearing', () => {
    const decisionSrc = readFileSync('packages/rondo-stacks/src/approval-decision.ts', 'utf8')
    expect(decisionSrc).not.toContain("'*ALL'")
    expect(decisionSrc).not.toContain('"*ALL"')

    const sessionSrc = readFileSync('packages/rondo-stacks/src/stack-session.ts', 'utf8')
    expect(sessionSrc).toContain('enforceSessionApprovalPep')

    const scriptSrc = readFileSync('packages/rondo-stacks/src/script-runner.ts', 'utf8')
    expect(scriptSrc).toContain('enforceSessionApprovalPep')

    const hostSrc = readFileSync('packages/rondo-stacks/src/host-controller.ts', 'utf8')
    expect(hostSrc).toContain('entitlementSnapshot')
    expect(hostSrc).toContain('includeF00950: true')
  })
})

describe('GC-11 Single-Writer Durable Domain, Uptane/TUF Key States & IFC SecretBox', () => {
  it('GC-11.1: wires single-writer scope coordinator admission, upcasters, and web offline queue UI', () => {
    const dispatchSrc = readFileSync('packages/rondo-stacks/src/prepared-dispatch.ts', 'utf8')
    expect(dispatchSrc).toContain('acquireDurableScopeAdmissionLock')

    const mcjSrc = readFileSync('packages/rondo-stacks/src/mutation-checkpoint-journal.ts', 'utf8')
    expect(mcjSrc).toContain('upcastDurableCheckpointPayload')
    expect(mcjSrc).toContain('upcastDurableBulkLedgerPayload')

    const rendererSrc = readFileSync('packages/rondo-stacks/src/StackRenderer.tsx', 'utf8')
    expect(rendererSrc).toContain('renderOfflineQueueBanner')
    expect(rendererSrc).toContain('snap.offlineQueue')

    // P0 #4 poka-yoke: Studio catalog and runtime Stack execution MUST share one IndexedDB namespace.
    const studioCatJournalSrc = readFileSync(
      'apps/studio/app/stacks/studio-catalog-journal.ts',
      'utf8',
    )
    expect(studioCatJournalSrc).toContain('createBrowserJournalStore()')
    expect(studioCatJournalSrc).not.toContain("createBrowserJournalStore('studio-catalog')")
  })

  it('GC-11.2: enforces TUF key states, F55STACKS CAS conflicts, remix verifyOptions, and Mode B SRI', () => {
    const signingSrc = readFileSync('packages/rondo-stacks/src/spec-signing.ts', 'utf8')
    expect(signingSrc).toContain('verifyRootKeyRotation')
    expect(signingSrc).toContain("entry.state === 'retired'")
    expect(signingSrc).toContain("entry.state === 'compromised'")

    const catalogSrc = readFileSync('packages/rondo-stacks/src/jde-catalog.ts', 'utf8')
    expect(catalogSrc).toContain('extractCatalogCasConflictMessage')
    expect(catalogSrc).toContain("verificationPurpose: 'rollback'")

    const remixSrc = readFileSync('apps/studio/app/stacks/remix-loader.ts', 'utf8')
    expect(remixSrc).toContain('trustManifestToVerifyOptions')

    const zipSrc = readFileSync('packages/rondo-packager/src/browser-zip.ts', 'utf8')
    expect(zipSrc).toContain('computeSubresourceIntegrity')
  })

  it('GC-11.3: enforces SecretBox IFC, AIS GET token header hygiene, OIDC sig-before-claims, and strong Portal secrets', () => {
    const secretSrc = readFileSync('packages/rondo-stacks/src/secret-box.ts', 'utf8')
    expect(secretSrc).toContain('createSecretBox')
    expect(secretSrc).toContain('serializeSafe')
    expect(secretSrc).toContain('checkNonInterference')

    const bundleSrc = readFileSync('packages/rondo-stacks/src/support-bundle.ts', 'utf8')
    expect(bundleSrc).toContain('serializeSafe')

    const aisSrc = readFileSync('packages/jde-ais/src/ais-rest-client.ts', 'utf8')
    expect(aisSrc).toContain("headers['jde-AIS-Auth']")

    const oidcSrc = readFileSync('packages/jde-ais/src/oidc-verify.ts', 'utf8')
    expect(oidcSrc.indexOf('verifySignatureAgainstJwks(')).toBeLessThan(
      oidcSrc.lastIndexOf('validateIdTokenClaims('),
    )

    const portalSrc = readFileSync('packages/rondo-packager/src/portal-gateway.ts', 'utf8')
    expect(portalSrc).toContain('assertStrongSigningSecret')
    expect(portalSrc).toContain("'x-content-type-options': 'nosniff'")
  })
})

describe('GC-12 Unified Understand Engine, Epistemic Lattice & Live Compare', () => {
  it('GC-12.1: routes CLI and MCP Understand commands through createUnderstandEngine without ad-hoc raw composition', () => {
    for (const file of ['scripts/orch-cli.ts', 'scripts/mcp-orchestrator.ts']) {
      const src = readFileSync(file, 'utf8')
      expect(src, `${file} must route through createUnderstandEngine`).toContain(
        'createUnderstandEngine',
      )
      expect(src, `${file} must not call raw extractJdeFootprint directly`).not.toContain(
        'extractJdeFootprint(',
      )
    }
    const effectsSrc = readFileSync('packages/rondo-orchestrator/src/effects.ts', 'utf8')
    expect(effectsSrc).toContain('isAbsentExceptionHandler')
    expect(effectsSrc).toContain('outputGroovyScript')
  })

  it('GC-12.3: classifies live HTTP 404 as UDO_NOT_FOUND in studio.ts and supports OverlayPolicy + --fail-on-drift', () => {
    const studioSrc = readFileSync('packages/jde-orchestrator/src/studio.ts', 'utf8')
    expect(studioSrc).toContain("code: 'UDO_NOT_FOUND'")
    expect(studioSrc).toContain('response.status === 404')

    const cliSrc = readFileSync('scripts/orch-cli.ts', 'utf8')
    expect(cliSrc).toContain('--fail-on-drift')
    expect(cliSrc).toContain('applyOverlayPolicyToComparison')
  })
})

describe('GC-13 Evidence-Gated Wire Registry, 3-Way GitOps & M10 Transaction Bus', () => {
  it('GC-13.1: audits DEFAULT_WIRE_EVIDENCE_REGISTRY with real committed fixtures, negative-control digests, and verified wire field presence', async () => {
    const { createHash } = await import('node:crypto')
    const { auditWireEvidenceRegistry, DEFAULT_WIRE_EVIDENCE_REGISTRY } =
      await import('../packages/rondo-orchestrator/src/wire-evidence-registry.ts')
    expect(auditWireEvidenceRegistry(DEFAULT_WIRE_EVIDENCE_REGISTRY)).toEqual([])
    expect(DEFAULT_WIRE_EVIDENCE_REGISTRY.length).toBeGreaterThan(0)
    for (const receipt of DEFAULT_WIRE_EVIDENCE_REGISTRY) {
      expect(existsSync(receipt.fixturePath), `${receipt.fixturePath} must exist on disk`).toBe(
        true,
      )
      const fixtureRaw = readFileSync(receipt.fixturePath, 'utf8')
      const actualSha = createHash('sha256').update(fixtureRaw).digest('hex')
      expect(actualSha, `${receipt.fixturePath} SHA-256 mismatch`).toBe(receipt.probeReceiptSha256)

      // Negative-control artifact must also exist on disk with matching SHA-256
      expect(receipt.negativeControlFixturePath).toBeTruthy()
      expect(receipt.negativeControlSha256).toBeTruthy()
      expect(
        existsSync(receipt.negativeControlFixturePath ?? ''),
        `${receipt.negativeControlFixturePath} must exist on disk`,
      ).toBe(true)
      const negSha = createHash('sha256')
        .update(readFileSync(receipt.negativeControlFixturePath ?? ''))
        .digest('hex')
      expect(negSha).toBe(receipt.negativeControlSha256)

      // The claimed wire field must genuinely appear inside the fixture payload / metaData
      const parsed = JSON.parse(fixtureRaw) as {
        readonly response?: Record<string, unknown> | undefined
      }
      const response = parsed.response ?? {}
      const rawMeta = response['metaData']
      const parsedMeta =
        typeof rawMeta === 'string' && rawMeta.trim().startsWith('{')
          ? (JSON.parse(rawMeta) as Record<string, unknown>)
          : {}
      const leafField = receipt.path.split('.').at(-1) ?? receipt.path
      expect(
        Object.hasOwn(response, leafField) || Object.hasOwn(parsedMeta, leafField),
        `${receipt.fixturePath} does not actually contain wire field "${leafField}"`,
      ).toBe(true)
    }
  })

  it('GC-13.3: enforces FlowCanvas closest([data-flow-node]) focus lookup and Quotient Lens extra preservation in FormRecorder', () => {
    const canvasSrc = readFileSync('packages/rondo-orchestrator/src/FlowCanvas.tsx', 'utf8')
    expect(canvasSrc).toContain("target.closest<HTMLElement>('[data-flow-node]')")

    const recorderSrc = readFileSync('packages/rondo-orchestrator/src/form-recorder.ts', 'utf8')
    expect(recorderSrc).toContain('preservedExtra')
  })
})

describe('GC-14 Target Surfaces: Exact FieldCodec, Deep-Cloned JAS, Ignition CPS & Handheld Sync DAG', () => {
  it('GC-14.1: deep-clones AISProxy payloads in jde-jas and provides BigInt exact decimals + verified chunked PDFs', () => {
    const jasSrc = readFileSync('packages/jde-jas/src/host-client.ts', 'utf8')
    expect(jasSrc).toContain('clonePayloadValue')

    const codecSrc = readFileSync('packages/rondo-stacks/src/exact-field-codec.ts', 'utf8')
    expect(codecSrc).toContain('parseExactDecimal')
    expect(codecSrc).toContain('assembleVerifiedBase64PdfChunks')
  })

  it('GC-14.2 & GC-14.3: enforces Gateway monotonic fencing, PLC mailbox outbox, handheld DAG & honest TCP 9100 printer verdicts', () => {
    const cpsSrc = readFileSync(
      'packages/rondo-ignition-web/src/gateway-cps-coordinator.ts',
      'utf8',
    )
    expect(cpsSrc).toContain('STALE_FENCE_TOKEN')
    expect(cpsSrc).toContain('STATIC_HEARTBEAT')
    expect(cpsSrc).toContain('createPlcMailboxCoordinator')

    const hhSrc = readFileSync('packages/rondo-stacks/src/handheld-sync-dag.ts', 'utf8')
    expect(hhSrc).toContain('createSingleFlightAuthCoordinator')
    expect(hhSrc).toContain('createPhotoOutboxDag')
    expect(hhSrc).toContain("'sent-unconfirmed'")
  })
})

describe('GC-15 Single-Source JDE Contracts, Schema-Driven Inspector & Core JDE Workflows', () => {
  it('GC-15.1 & GC-15.2: audits behavioral inspector descriptor coverage and contract registry registration', async () => {
    const { auditInspectorDescriptorCoverage, BEHAVIORAL_INSPECTOR_DESCRIPTORS } =
      await import('../packages/rondo-stacks/src/inspector-descriptors.ts')
    expect(auditInspectorDescriptorCoverage(BEHAVIORAL_INSPECTOR_DESCRIPTORS)).toEqual([])

    const { CORE_JDE_ORCHESTRATION_CONTRACTS } =
      await import('../packages/rondo-contracts/src/jde-contract-registry.ts')
    expect(CORE_JDE_ORCHESTRATION_CONTRACTS.length).toBeGreaterThanOrEqual(12)
  })
})

describe('GC-16 SLSA Digest Admission, SQLite Crash Durability & GSN Support Matrix', () => {
  it('GC-16.1: enforces parseGuaranteeEvidenceEntries in release.ts, skipLibCheck: false in package-api-gate, SheetJS notice, and 39 umbrella subpaths', async () => {
    const releaseSrc = readFileSync('scripts/release.ts', 'utf8')
    expect(releaseSrc).toContain('parseGuaranteeEvidenceEntries')
    expect(releaseSrc).not.toContain('parsed.guarantees')

    const gateSrc = readFileSync('scripts/package-api-gate.ts', 'utf8')
    expect(gateSrc).toContain('skipLibCheck: false')

    const notices = readFileSync('THIRD_PARTY_NOTICES.md', 'utf8')
    expect(notices).toContain('SheetJS Community Edition')
    expect(notices).toContain('Apache License, Version 2.0')

    const { auditUmbrellaSubpathParity } = await import('./release-admission.ts')
    const parity = auditUmbrellaSubpathParity('.')
    expect(parity.ok).toBe(true)
    expect(parity.subpathCount).toBe(39)
  })

  it('GC-16.3: enforces zero drift between GSN claims.json receipts, SUPPORT_MATRIX.generated.md, and public copy', async () => {
    const { auditTextForForbiddenOverclaims, loadGsnClaims, verifyGeneratedSupportMatrix } =
      await import('./generate-support-matrix.ts')
    const verdict = verifyGeneratedSupportMatrix('.')
    expect(verdict.ok, verdict.message).toBe(true)

    const claims = loadGsnClaims('.')
    const collectMarkdown = (dir: string): string[] => {
      const out: string[] = []
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = `${dir}/${entry.name}`
        if (entry.isDirectory()) {
          out.push(...collectMarkdown(full))
        } else if (entry.name.endsWith('.md')) {
          out.push(full.replaceAll('\\', '/'))
        }
      }
      return out
    }
    const publicDocs = [
      'apps/web/app/HomePage.tsx',
      'README.md',
      ...collectMarkdown('docs').filter(
        (p) => !p.endsWith('docs/GUARANTEE_AND_POSITIONING_CLOSURE_PLAN.md'),
      ),
    ]
    expect(publicDocs.length).toBeGreaterThanOrEqual(20)
    for (const docPath of publicDocs) {
      expect(
        auditTextForForbiddenOverclaims(docPath, readFileSync(docPath, 'utf8'), claims),
        `${docPath} contains forbidden overclaim`,
      ).toEqual([])
    }
  })
})

describe('Expo SDK and React Native bundled dependency alignment', () => {
  const parseMajorMinor = (spec: string): readonly [number, number] | undefined => {
    const match = /(\d+)\.(\d+)/.exec(spec)
    if (match === null) {
      return undefined
    }
    return [Number(match[1]), Number(match[2])]
  }

  const readWorkspaceCatalog = (): Record<string, string> => {
    const raw = readFileSync('pnpm-workspace.yaml', 'utf8')
    const catalog: Record<string, string> = {}
    let inCatalog = false
    for (const line of raw.split('\n')) {
      if (/^catalog:\s*$/.test(line)) {
        inCatalog = true
        continue
      }
      if (inCatalog && /^\S/.test(line)) {
        break
      }
      if (!inCatalog) {
        continue
      }
      const match = /^\s+['"]?([^'":\s]+)['"]?:\s*(.+)$/.exec(line)
      if (match?.[1] !== undefined && match[2] !== undefined) {
        catalog[match[1]] = match[2].trim().replaceAll(/^['"]|['"]$/g, '')
      }
    }
    return catalog
  }

  it('keeps apps/player-android native dependencies aligned with Expo bundledNativeModules.json', () => {
    const bundled = JSON.parse(
      readFileSync('apps/player-android/node_modules/expo/bundledNativeModules.json', 'utf8'),
    ) as Record<string, string>
    const manifest = JSON.parse(readFileSync('apps/player-android/package.json', 'utf8')) as {
      readonly dependencies?: Record<string, string>
      readonly devDependencies?: Record<string, string>
    }
    const deps = Object.keys({
      ...manifest.dependencies,
      ...manifest.devDependencies,
    })
    const mismatches: string[] = []
    for (const name of deps) {
      const expectedSpec = bundled[name]
      if (expectedSpec === undefined) {
        continue
      }
      const installedPkg = JSON.parse(
        readFileSync(`apps/player-android/node_modules/${name}/package.json`, 'utf8'),
      ) as { readonly version: string }
      const expected = parseMajorMinor(expectedSpec)
      const actual = parseMajorMinor(installedPkg.version)
      if (
        expected === undefined ||
        actual === undefined ||
        actual[0] !== expected[0] ||
        actual[1] !== expected[1]
      ) {
        mismatches.push(
          `${name}: installed ${installedPkg.version} drifts from Expo bundledNativeModules.json (${expectedSpec})`,
        )
      }
    }
    expect(mismatches).toEqual([])
  })

  it('keeps rondo-packager standalone Android template dependencies aligned with the workspace catalog', async () => {
    const catalog = readWorkspaceCatalog()
    const { buildAndroidProjectFiles } =
      await import('../packages/rondo-packager/src/android-project.ts')
    const files = buildAndroidProjectFiles({
      spec: { version: 1, meta: { id: 'guard-check', title: 'Guard Check' } },
      version: '1.0.0',
      androidPackage: 'org.e1pages.guard_check',
      normalizedAisUrl: 'https://jde.example.com/jderest',
      scannerPreset: 'keyboard-wedge',
    })
    const pkgJson = files['package.json']
    expect(pkgJson).toBeDefined()
    const generated = JSON.parse(pkgJson ?? '{}') as {
      readonly dependencies?: Record<string, string>
    }
    const mismatches: string[] = []
    for (const [name, version] of Object.entries(generated.dependencies ?? {})) {
      const catalogVersion = catalog[name]
      if (catalogVersion !== undefined && version !== catalogVersion) {
        mismatches.push(
          `${name}: android-project.ts emits ${version}, workspace catalog has ${catalogVersion}`,
        )
      }
    }
    expect(mismatches).toEqual([])
  })
})
