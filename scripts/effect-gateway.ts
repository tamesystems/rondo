import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

import {
  compareCodePoints,
  isEstreeNode,
  lineOfOffset,
  parseModuleAst,
  readIdentifierName,
  staticStringValue,
  unwrapExpression,
  type EstreeNode,
} from './oxc-ast.ts'

// R10.1 "One effect gateway" AST architecture guard.
//
// Every effect outside Rondo (JDE writes, catalog publish/rollback, PLC tag writes, label reads,
// JAS host effects, Orchestrator Studio UDO writes, Git provider PR writes) must be dispatched by
// a gateway module that claims, dispatches, awaits acknowledgement, and settles. Today the JDE and
// label-print gateway is packages/rondo-stacks/src/durable-write-capability.ts (executeIntent,
// reached only with a live ClaimedAttempt minted by runDurableEffect). Any other call or reference
// to an effect transport must be in docs/verifiability/effect-gateway-allowlist.json, linked to an
// R9 backlog item (or "new"); unallowlisted bypasses fail, and stale entries fail too.

export const EFFECT_GATEWAY_MODULES: readonly string[] = [
  'packages/rondo-stacks/src/durable-write-capability.ts',
]

export const EFFECT_TRANSPORT_IDENTIFIER_SYMBOLS: readonly string[] = [
  'callAisFormService',
  'addMediaObjectText',
  'uploadMediaObjectFile',
  'submitUbeReport',
  'openGitPullRequest',
  'postSchedulerJobAction',
  'createLiveStudioDebugController',
  'pushIgnitionProjectToGateway',
]

// Note: JAS shell UI navigation helpers (`openApp`, `openFastPath`, `openMessageCenter`,
// `runUbe`, `sendE1Email`, `sendE1MeetingInvite`) open EnterpriseOne dialogs rather than
// performing remote ledger mutations, so they are intentionally excluded here.
export const EFFECT_TRANSPORT_MEMBER_SYMBOLS: readonly string[] = [
  'invoke',
  'invokeWithFiles',
  'callAISService',
  'writeTag',
  'printZpl',
  'reserveUdo',
  'unreserveUdo',
  'saveUdo',
  'saveAsUdo',
  'requestPublish',
  'updateNote',
  'deleteNote',
  'stageImportFile',
  'commitStagedImport',
  'dispatchWorkflowAction',
]

const IDENTIFIER_SYMBOLS: ReadonlySet<string> = new Set(EFFECT_TRANSPORT_IDENTIFIER_SYMBOLS)
const MEMBER_SYMBOLS: ReadonlySet<string> = new Set(EFFECT_TRANSPORT_MEMBER_SYMBOLS)

const READ_ONLY_AIS_SERVICES: ReadonlySet<string> = new Set([
  'DATA_SERVICE',
  'AIS_DATA_SERVICE',
  'DISCOVER_SERVICE',
  'CAPABILITIES_SERVICE',
  'JARGON_SERVICE',
  'MEDIA_OBJECT_LIST_SERVICE',
  'MEDIA_OBJECT_TEXT_SERVICE',
  'MEDIA_OBJECT_DOWNLOAD_SERVICE',
  'REPORT_STATUS_SERVICE',
  'REPORT_DOWNLOAD_SERVICE',
  'WATCHLIST_SERVICE',
  'NOTIFICATIONS_SERVICE',
  'WIDGET_DISCOVERY_SERVICE',
  '/dataservice.ais',
  '/dataservice/next.ais',
  '/discover.ais',
  '/capabilities.ais',
  '/jargon.ais',
  '/file/list',
  '/file/gettext',
  '/file/download',
  '/report/status',
  '/report/download',
  '/watchlist',
  '/notifications',
  '/widget/discover',
])

const TRANSPORT_WRAPPER_FILE_PREFIXES: readonly string[] = [
  'packages/jde-ais/src/',
  'packages/jde-jas/src/',
  'packages/jde-orchestrator/src/',
  'packages/floor-io/src/',
  'packages/floor-native/src/',
  'packages/rondo-host/src/',
  'packages/rondo-stacks/src/transport-ports.ts',
  'packages/rondo-stacks/src/effect-realm.ts',
  'packages/rondo-stacks/src/ignition-tags.ts',
  'packages/rondo-orchestrator/src/studio-write-client.ts',
  'packages/rondo-orchestrator/src/debugger-scheduler.ts',
  'packages/rondo-orchestrator/src/workflow-write-client.ts',
  'apps/studio/app/stacks/studio/VisualStudio.tsx',
  'apps/studio/app/stacks/RunSimulatorBar.tsx',
  'apps/studio/app/stacks/App.tsx',
  'apps/player-android/src/FleetDiagnosticsModal.tsx',
  'apps/player-android/src/hardware/',
  'apps/player-android/src/auth/',
  'packages/rondo-contracts/src/live.ts',
]

function isTransportWrapperFile(file: string): boolean {
  return TRANSPORT_WRAPPER_FILE_PREFIXES.some((prefix) =>
    prefix.endsWith('/') ? file.startsWith(prefix) : file === prefix,
  )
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

const COMPARISON_OPERATORS: ReadonlySet<string> = new Set([
  '===',
  '!==',
  '==',
  '!=',
  'in',
  'instanceof',
])

export interface EffectTransportFinding {
  readonly file: string
  readonly symbol: string
  readonly locator: string
  readonly line: number
  readonly kind: 'call' | 'reference'
}

export interface EffectGatewayAllowlistEntry {
  readonly file: string
  readonly symbol: string
  readonly locator: string
  readonly r9: number | 'new'
  readonly reason: string
}

export interface EffectGatewayCheckOptions {
  readonly rootDir?: string | undefined
  readonly allowlistPath?: string | undefined
}

interface ScanResult {
  readonly findings: readonly EffectTransportFinding[]
  readonly failures: readonly string[]
}

function isExcludedSource(file: string): boolean {
  if (file === 'scripts/effect-gateway.ts' || file === 'scripts/verify-orchestrator-gate3.ts') {
    return true
  }
  if (/(?:\.test|\.spec|\.fixture)\.tsx?$/.test(file) || /\/testing\.tsx?$/.test(file)) {
    return true
  }
  if (/(?:^|\/)(?:__fixtures__|fixtures?)\//.test(file)) {
    return true
  }
  return /(?:^|\/)fixtures?\.tsx?$/.test(file)
}

function sourceFiles(root: string): readonly string[] {
  if (!existsSync(root)) {
    return []
  }
  const found: string[] = []
  const stack: string[] = [root]
  while (stack.length > 0) {
    const dir = stack.pop()
    if (dir === undefined) {
      break
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          stack.push(join(dir, entry.name))
        }
        continue
      }
      if (entry.isFile() && /\.tsx?$/.test(entry.name)) {
        found.push(join(dir, entry.name))
      }
    }
  }
  return found.sort(compareCodePoints)
}

function workspaceSourceFiles(rootDir: string): readonly string[] {
  const found: string[] = []
  for (const file of sourceFiles(join(rootDir, 'apps'))) {
    found.push(file)
  }
  const packagesDir = join(rootDir, 'packages')
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue
      }
      const srcDir = join(packagesDir, entry.name, 'src')
      for (const file of sourceFiles(srcDir)) {
        found.push(file)
      }
    }
  }
  for (const file of sourceFiles(join(rootDir, 'scripts'))) {
    found.push(file)
  }
  return found.sort(compareCodePoints)
}

function walkWithAncestors(
  node: unknown,
  ancestors: readonly EstreeNode[],
  visit: (entry: EstreeNode, parents: readonly EstreeNode[]) => void,
): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      walkWithAncestors(item, ancestors, visit)
    }
    return
  }
  if (!isEstreeNode(node)) {
    return
  }
  visit(node, ancestors)
  const next = [...ancestors, node]
  for (const key in node) {
    if (key === 'type' || key === 'start' || key === 'end') {
      continue
    }
    const value = node[key]
    if (typeof value === 'object' && value !== null) {
      walkWithAncestors(value, next, visit)
    }
  }
}

function readPrivateIdentifierName(node: unknown): string | undefined {
  return isEstreeNode(node) && node.type === 'PrivateIdentifier' && typeof node.name === 'string'
    ? `#${node.name}`
    : undefined
}

function readKeyName(node: unknown): string | undefined {
  if (!isEstreeNode(node)) {
    return undefined
  }
  return readIdentifierName(node) ?? readPrivateIdentifierName(node)
}

function isFunctionValue(node: unknown): boolean {
  if (!isEstreeNode(node)) {
    return false
  }
  return node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression'
}

function namedFunctionOf(node: EstreeNode): string | undefined {
  if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') {
    return readIdentifierName(node.id)
  }
  if (node.type === 'MethodDefinition' || node.type === 'PropertyDefinition') {
    return readKeyName(node.key)
  }
  if (node.type === 'Property' && isFunctionValue(node.value)) {
    return readKeyName(node.key)
  }
  if (node.type === 'VariableDeclarator' && isFunctionValue(node.init)) {
    return readIdentifierName(node.id)
  }
  return undefined
}

function functionNameStack(ancestors: readonly EstreeNode[]): readonly string[] {
  const names: string[] = []
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const node = ancestors[index]
    if (node === undefined) {
      continue
    }
    const name = namedFunctionOf(node)
    if (name !== undefined) {
      names.push(name)
    }
  }
  return names
}

function enclosingFunctionName(ancestors: readonly EstreeNode[]): string {
  return functionNameStack(ancestors)[0] ?? '<module>'
}

function nearestFunctionName(ancestors: readonly EstreeNode[]): string | undefined {
  return functionNameStack(ancestors)[0]
}

function isTransportWrapperContext(
  symbol: string,
  ancestors: readonly EstreeNode[],
  file: string,
): boolean {
  if (!isTransportWrapperFile(file)) {
    return false
  }
  const nearest = nearestFunctionName(ancestors)
  if (nearest === undefined) {
    return false
  }
  if (nearest === symbol) {
    return true
  }
  if (symbol === 'invoke' || symbol === 'invokeWithFiles') {
    return (
      nearest === 'invoke' ||
      nearest === 'invokeReadOrchestration' ||
      nearest === 'callReadFormService'
    )
  }
  if (symbol === 'callAisFormService') {
    return nearest === 'callReadFormService'
  }
  return false
}

function readMemberPropertyName(node: EstreeNode): string | undefined {
  if (node.type !== 'MemberExpression') {
    return undefined
  }
  if (node.computed === true) {
    return isEstreeNode(node.property) ? staticStringValue(node.property) : undefined
  }
  return readKeyName(node.property)
}

function readLiteralOrIdentifierName(node: unknown): string | undefined {
  if (!isEstreeNode(node)) {
    return undefined
  }
  return readIdentifierName(unwrapExpression(node)) ?? staticStringValue(node)
}

function callArguments(node: EstreeNode): readonly unknown[] {
  return Array.isArray(node.arguments) ? node.arguments : []
}

function skipMemberCall(
  callee: EstreeNode,
  symbol: string,
  args: readonly unknown[],
  ancestors: readonly EstreeNode[],
  file: string,
): boolean {
  if (symbol === 'invoke' || symbol === 'invokeWithFiles') {
    const receiver = callee.type === 'MemberExpression' ? callee.object : undefined
    const receiverName = readIdentifierName(receiver)
    if (receiverName === 'options' || receiverName === 'Extractor') {
      return true
    }
  }
  if (symbol === 'callAISService') {
    const service = readLiteralOrIdentifierName(args[0])
    if (service !== undefined && READ_ONLY_AIS_SERVICES.has(service)) {
      return true
    }
  }
  return isTransportWrapperContext(symbol, ancestors, file)
}

function isTypeContext(ancestors: readonly EstreeNode[]): boolean {
  return ancestors.some((node) => {
    if (
      node.type === 'TSAsExpression' ||
      node.type === 'TSSatisfiesExpression' ||
      node.type === 'TSNonNullExpression' ||
      node.type === 'TSTypeAssertion' ||
      node.type === 'TSInstantiationExpression'
    ) {
      return false
    }
    return node.type.startsWith('TS')
  })
}

const NON_REFERENCE_IDENTIFIER_PARENTS: ReadonlySet<string> = new Set([
  'ImportSpecifier',
  'ImportDefaultSpecifier',
  'ImportNamespaceSpecifier',
  'ExportSpecifier',
])

const IDENTIFIER_DECLARATION_SLOTS: readonly { readonly type: string; readonly field: string }[] = [
  { type: 'FunctionDeclaration', field: 'id' },
  { type: 'VariableDeclarator', field: 'id' },
  { type: 'CallExpression', field: 'callee' },
  { type: 'MemberExpression', field: 'property' },
  { type: 'Property', field: 'key' },
]

const VALUE_REFERENCE_SLOTS: readonly { readonly type: string; readonly field: string }[] = [
  { type: 'VariableDeclarator', field: 'init' },
  { type: 'AssignmentExpression', field: 'right' },
  { type: 'CallExpression', field: 'arguments' },
  { type: 'ReturnStatement', field: 'argument' },
  { type: 'Property', field: 'value' },
  { type: 'ArrayExpression', field: 'elements' },
]

function nodeMatchesSlot(
  node: EstreeNode,
  parent: EstreeNode,
  slot: { readonly type: string; readonly field: string },
): boolean {
  if (parent.type !== slot.type) {
    return false
  }
  const value = parent[slot.field]
  if (Array.isArray(value)) {
    return value.includes(node)
  }
  return value === node
}

function isIdentifierChildSlot(node: EstreeNode, parent: EstreeNode): boolean {
  return IDENTIFIER_DECLARATION_SLOTS.some((slot) => nodeMatchesSlot(node, parent, slot))
}

function isTypeofCheck(parent: EstreeNode): boolean {
  if (parent.type !== 'UnaryExpression') {
    return false
  }
  return parent.operator === 'typeof'
}

function isComparisonCheck(parent: EstreeNode): boolean {
  if (parent.type !== 'BinaryExpression' || typeof parent.operator !== 'string') {
    return false
  }
  return COMPARISON_OPERATORS.has(parent.operator)
}

function isIdentifierNonReference(node: EstreeNode, ancestors: readonly EstreeNode[]): boolean {
  const parent = ancestors[ancestors.length - 1]
  if (parent === undefined || NON_REFERENCE_IDENTIFIER_PARENTS.has(parent.type)) {
    return true
  }
  if (isIdentifierChildSlot(node, parent)) {
    return true
  }
  if (isTypeofCheck(parent) || isComparisonCheck(parent)) {
    return true
  }
  return isTypeContext(ancestors)
}

function isValueReferenceContext(node: EstreeNode, ancestors: readonly EstreeNode[]): boolean {
  const parent = ancestors[ancestors.length - 1]
  if (parent === undefined) {
    return false
  }
  if (parent.type === 'MemberExpression') {
    return false
  }
  if (parent.type === 'CallExpression' && parent.callee === node) {
    return false
  }
  return VALUE_REFERENCE_SLOTS.some((slot) => nodeMatchesSlot(node, parent, slot))
}

function isMemberNonReference(node: EstreeNode, ancestors: readonly EstreeNode[]): boolean {
  const parent = ancestors[ancestors.length - 1]
  if (parent === undefined) {
    return true
  }
  if (
    (parent.type === 'MethodDefinition' ||
      parent.type === 'PropertyDefinition' ||
      parent.type === 'Property') &&
    parent.key === node.property
  ) {
    return true
  }
  return isTypeContext(ancestors)
}

function findingFor(
  node: EstreeNode,
  ancestors: readonly EstreeNode[],
  symbol: string,
  kind: EffectTransportFinding['kind'],
  file: string,
  sourceText: string,
): EffectTransportFinding {
  const start = typeof node.start === 'number' ? node.start : 0
  return {
    file,
    symbol,
    locator: enclosingFunctionName(ancestors),
    line: lineOfOffset(sourceText, start),
    kind,
  }
}

function visitCallExpression(
  node: EstreeNode,
  ancestors: readonly EstreeNode[],
  context: { readonly file: string; readonly sourceText: string },
): EffectTransportFinding | undefined {
  if (node.type !== 'CallExpression' || !isEstreeNode(node.callee)) {
    return undefined
  }
  const callee = unwrapExpression(node.callee)
  const args = callArguments(node)
  if (callee.type === 'Identifier') {
    const name = readIdentifierName(callee)
    if (name === undefined || !IDENTIFIER_SYMBOLS.has(name)) {
      return undefined
    }
    if (isTransportWrapperContext(name, ancestors, context.file)) {
      return undefined
    }
    return findingFor(node, ancestors, name, 'call', context.file, context.sourceText)
  }
  const member = readMemberPropertyName(callee)
  if (member === undefined || !MEMBER_SYMBOLS.has(member)) {
    return undefined
  }
  if (skipMemberCall(callee, member, args, ancestors, context.file)) {
    return undefined
  }
  return findingFor(node, ancestors, member, 'call', context.file, context.sourceText)
}

function visitIdentifierReference(
  node: EstreeNode,
  ancestors: readonly EstreeNode[],
  context: { readonly file: string; readonly sourceText: string },
): EffectTransportFinding | undefined {
  if (node.type !== 'Identifier') {
    return undefined
  }
  const name = readIdentifierName(node)
  if (name === undefined || !IDENTIFIER_SYMBOLS.has(name)) {
    return undefined
  }
  if (isIdentifierNonReference(node, ancestors)) {
    return undefined
  }
  return findingFor(node, ancestors, name, 'reference', context.file, context.sourceText)
}

function visitMemberReference(
  node: EstreeNode,
  ancestors: readonly EstreeNode[],
  context: { readonly file: string; readonly sourceText: string },
): EffectTransportFinding | undefined {
  if (node.type !== 'MemberExpression') {
    return undefined
  }
  const member = readMemberPropertyName(node)
  if (member === undefined || !MEMBER_SYMBOLS.has(member)) {
    return undefined
  }
  if (isMemberNonReference(node, ancestors) || !isValueReferenceContext(node, ancestors)) {
    return undefined
  }
  return findingFor(node, ancestors, member, 'reference', context.file, context.sourceText)
}

function visitDestructuredMemberAlias(
  node: EstreeNode,
  ancestors: readonly EstreeNode[],
  context: { readonly file: string; readonly sourceText: string },
): EffectTransportFinding | undefined {
  if (
    node.type !== 'Property' ||
    isTypeContext(ancestors) ||
    isTransportWrapperFile(context.file)
  ) {
    return undefined
  }
  const parent = ancestors[ancestors.length - 1]
  if (parent === undefined || parent.type !== 'ObjectPattern') {
    return undefined
  }
  const member = readKeyName(node.key)
  if (member === undefined || !MEMBER_SYMBOLS.has(member)) {
    return undefined
  }
  return findingFor(node, ancestors, member, 'reference', context.file, context.sourceText)
}

function scanFile(
  rootDir: string,
  absoluteFile: string,
  failures: string[],
): readonly EffectTransportFinding[] {
  const file = relative(rootDir, absoluteFile).replaceAll('\\', '/')
  if (isExcludedSource(file) || EFFECT_GATEWAY_MODULES.includes(file)) {
    return []
  }
  const sourceText = readFileSync(absoluteFile, 'utf8')
  const parsed = parseModuleAst(file, sourceText)
  if (parsed.program === undefined) {
    failures.push(`${file}: failed to parse for effect gateway check (${parsed.errors.join('; ')})`)
    return []
  }
  const context = { file, sourceText }
  const findings: EffectTransportFinding[] = []
  walkWithAncestors(parsed.program, [], (node, ancestors) => {
    const finding =
      visitCallExpression(node, ancestors, context) ??
      visitIdentifierReference(node, ancestors, context) ??
      visitMemberReference(node, ancestors, context) ??
      visitDestructuredMemberAlias(node, ancestors, context)
    if (finding !== undefined) {
      findings.push(finding)
    }
  })
  return findings
}

function findingKey(finding: EffectTransportFinding): string {
  return `${finding.file}\u0000${finding.symbol}\u0000${finding.locator}`
}

function compareFindings(left: EffectTransportFinding, right: EffectTransportFinding): number {
  return (
    compareCodePoints(left.file, right.file) ||
    compareCodePoints(left.symbol, right.symbol) ||
    compareCodePoints(left.locator, right.locator) ||
    left.line - right.line
  )
}

function scanEffectSources(rootDir: string): ScanResult {
  const failures: string[] = []
  const byKey = new Map<string, EffectTransportFinding>()
  for (const file of workspaceSourceFiles(rootDir)) {
    for (const finding of scanFile(rootDir, file, failures)) {
      const key = findingKey(finding)
      if (!byKey.has(key)) {
        byKey.set(key, finding)
      }
    }
  }
  return {
    findings: [...byKey.values()].sort(compareFindings),
    failures,
  }
}

/** Finds every call or reference to an effect transport outside the gateway modules. */
export function findEffectTransportFindings(
  rootDir = resolve('.'),
): readonly EffectTransportFinding[] {
  return scanEffectSources(rootDir).findings
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readR9ItemNumbers(rootDir: string): ReadonlySet<number> {
  const guaranteesPath = join(rootDir, 'docs', 'GUARANTEES.md')
  if (!existsSync(guaranteesPath)) {
    return new Set<number>()
  }
  const text = readFileSync(guaranteesPath, 'utf8')
  const numbers = new Set<number>()
  for (const match of text.matchAll(/^- \[[ x]\] \*\*(\d+)\.\*\*/gm)) {
    const raw = match[1]
    if (raw !== undefined) {
      numbers.add(Number.parseInt(raw, 10))
    }
  }
  return numbers
}

function nonEmptyTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

interface AllowlistEntryFields {
  readonly file: string
  readonly symbol: string
  readonly locator: string
  readonly reason: string
}

function readAllowlistEntryFields(raw: Record<string, unknown>): AllowlistEntryFields | undefined {
  const file = nonEmptyTrimmedString(raw['file'])
  const symbol = nonEmptyTrimmedString(raw['symbol'])
  const locator = nonEmptyTrimmedString(raw['locator'])
  const reason = nonEmptyTrimmedString(raw['reason'])
  if (file === undefined || symbol === undefined || locator === undefined || reason === undefined) {
    return undefined
  }
  return { file, symbol, locator, reason }
}

type R9FieldResult =
  | { readonly ok: true; readonly value: number | 'new' }
  | { readonly ok: false; readonly failure: string }

function parseR9Field(rawValue: unknown, r9Numbers: ReadonlySet<number>): R9FieldResult {
  if (rawValue === 'new') {
    return { ok: true, value: 'new' }
  }
  if (typeof rawValue !== 'number') {
    return { ok: false, failure: 'r9 must be an R9 item number or "new"' }
  }
  if (!Number.isInteger(rawValue) || rawValue < 1) {
    return { ok: false, failure: 'r9 must be an R9 item number or "new"' }
  }
  if (r9Numbers.size > 0 && !r9Numbers.has(rawValue)) {
    return { ok: false, failure: `references unknown R9 item ${rawValue}` }
  }
  return { ok: true, value: rawValue }
}

function parseAllowlistEntry(
  raw: unknown,
  index: number,
  allowlistPath: string,
  r9Numbers: ReadonlySet<number>,
  failures: string[],
): EffectGatewayAllowlistEntry | undefined {
  if (!isRecord(raw)) {
    failures.push(`${allowlistPath}: entry ${index} must be an object`)
    return undefined
  }
  const fields = readAllowlistEntryFields(raw)
  if (fields === undefined) {
    failures.push(
      `${allowlistPath}: entry ${index} must declare non-empty file, symbol, locator, and reason`,
    )
    return undefined
  }
  if (fields.reason.includes('\n')) {
    failures.push(`${allowlistPath}: entry ${index} reason must be one line`)
    return undefined
  }
  const r9 = parseR9Field(raw['r9'], r9Numbers)
  if (!r9.ok) {
    failures.push(`${allowlistPath}: entry ${index} ${r9.failure}`)
    return undefined
  }
  return { ...fields, r9: r9.value }
}

function loadAllowlist(
  rootDir: string,
  allowlistPath: string,
  failures: string[],
): readonly EffectGatewayAllowlistEntry[] | undefined {
  if (!existsSync(allowlistPath)) {
    failures.push(`${allowlistPath}: missing effect gateway allowlist`)
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(allowlistPath, 'utf8'))
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    failures.push(`${allowlistPath}: invalid JSON (${detail})`)
    return undefined
  }
  if (!isRecord(parsed) || parsed['version'] !== 1 || !Array.isArray(parsed['entries'])) {
    failures.push(`${allowlistPath}: expected { version: 1, entries: [...] }`)
    return undefined
  }
  const r9Numbers = readR9ItemNumbers(rootDir)
  const entries: EffectGatewayAllowlistEntry[] = []
  for (let index = 0; index < parsed['entries'].length; index += 1) {
    const entry = parseAllowlistEntry(
      parsed['entries'][index],
      index,
      allowlistPath,
      r9Numbers,
      failures,
    )
    if (entry !== undefined) {
      entries.push(entry)
    }
  }
  return entries
}

function allowlistKey(entry: EffectGatewayAllowlistEntry): string {
  return `${entry.file}\u0000${entry.symbol}\u0000${entry.locator}`
}

function compareAllowlistEntries(
  left: EffectGatewayAllowlistEntry,
  right: EffectGatewayAllowlistEntry,
): number {
  return (
    compareCodePoints(left.file, right.file) ||
    compareCodePoints(left.symbol, right.symbol) ||
    compareCodePoints(left.locator, right.locator)
  )
}

/** Checks live effect transports against the allowlist, failing on both new bypasses and stale entries. */
export function checkEffectGateway(options: EffectGatewayCheckOptions = {}): string[] {
  const rootDir = options.rootDir ?? resolve('.')
  const allowlistPath =
    options.allowlistPath ?? join(rootDir, 'docs', 'verifiability', 'effect-gateway-allowlist.json')
  const failures: string[] = []
  const allowlist = loadAllowlist(rootDir, allowlistPath, failures)
  if (allowlist === undefined) {
    return failures
  }
  const scan = scanEffectSources(rootDir)
  failures.push(...scan.failures)
  const allowedByKey = new Map<string, EffectGatewayAllowlistEntry>()
  for (const entry of [...allowlist].sort(compareAllowlistEntries)) {
    const key = allowlistKey(entry)
    if (allowedByKey.has(key)) {
      failures.push(
        `${allowlistPath}: duplicate allowlist entry ${entry.file} ${entry.symbol}@${entry.locator}`,
      )
      continue
    }
    allowedByKey.set(key, entry)
  }
  const liveByKey = new Map<string, EffectTransportFinding>()
  for (const finding of scan.findings) {
    const key = findingKey(finding)
    liveByKey.set(key, finding)
    if (!allowedByKey.has(key)) {
      failures.push(
        `${finding.file}:${finding.line}: unallowlisted effect transport ${finding.symbol} in ${finding.locator}; route the effect through a claiming/settling gateway module`,
      )
    }
  }
  for (const [key, entry] of allowedByKey) {
    if (!liveByKey.has(key)) {
      failures.push(
        `${allowlistPath}: stale allowlist entry ${entry.file} ${entry.symbol}@${entry.locator}; remove it after routing the effect through the gateway`,
      )
    }
  }
  return failures
}

if (import.meta.main) {
  try {
    const failures = checkEffectGateway()
    if (failures.length > 0) {
      for (const failure of failures) {
        process.stderr.write(`${failure}\n`)
      }
      process.exit(1)
    }
    process.stdout.write(
      'ok  every effect transport is inside the gateway or the shrinking allowlist\n',
    )
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? (caught.stack ?? caught.message) : String(caught)
    process.stderr.write(`${detail}\n`)
    process.exit(1)
  }
}
