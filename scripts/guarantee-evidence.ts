import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { cellId, enumerateContractCells } from '../packages/rondo-contracts/src/axes.ts'
import { buildCheckCatalog } from './check-registry.ts'
import {
  isEstreeNode,
  parseModuleAst,
  readIdentifierName,
  staticStringValue,
  unwrapExpression,
  walkAstNodes,
  type EstreeNode,
} from './oxc-ast.ts'

// R10.5 guarantee evidence map. `docs/verifiability/guarantee-evidence.json` links every
// accepted promise in docs/GUARANTEES.md (M-items, M10 editing rules, and section 4 package
// promises) to concrete checks that exist today, or records an explicit gap with a reason.
// The gate fails on missing entries or stale references, and ratchets the gap count downward.

export const GUARANTEES_PATH = 'docs/GUARANTEES.md'
export const GUARANTEE_EVIDENCE_PATH = 'docs/verifiability/guarantee-evidence.json'
export const GUARANTEE_EVIDENCE_RATCHET_PATH = 'docs/verifiability/guarantee-evidence-ratchet.json'

const TEST_CALLEE_NAMES: ReadonlySet<string> = new Set(['describe', 'it', 'test'])

export type DeclaredItemKind = 'guarantee' | 'rule' | 'package'

export interface DeclaredItem {
  readonly id: string
  readonly kind: DeclaredItemKind
  readonly title: string
}

export interface GuaranteeTestRef {
  readonly file: string
  readonly name: string
  readonly entrypoint?: string | undefined
  readonly forbidDevMock?: boolean | undefined
  readonly requiresBrowserHost?: boolean | undefined
}

const BANNED_TEST_ONLY_SAFETY_FLAGS: ReadonlySet<string> = new Set([
  'publishGate',
  'unsafeBypassPublishGate',
])

interface ParsedTestFileInfo {
  readonly titles: ReadonlySet<string>
  readonly invokedIdentifiers: ReadonlySet<string>
  readonly importsDevMock: boolean
  readonly usesHappyDom: boolean
  readonly testOnlySafetyFlags: readonly string[]
}

const TEST_FILE_INFO_CACHE = new Map<string, ParsedTestFileInfo>()

export interface GuaranteeEvidence {
  readonly tests: readonly GuaranteeTestRef[]
  readonly steps: readonly string[]
  readonly matrixCells: readonly string[]
  readonly journeys: readonly string[]
  readonly inventoryWitnesses: readonly string[]
  readonly tier0Kernels: readonly string[]
}

export interface GuaranteeEvidenceSummary {
  readonly guarantees: number
  readonly rules: number
  readonly checks: number
  readonly gaps: number
  readonly failures: readonly string[]
}

interface EvaluationInputs {
  readonly declared: readonly DeclaredItem[]
  readonly evidence: unknown
  readonly ratchet: unknown
  readonly rootDir: string
  readonly validStepIds: ReadonlySet<string>
  readonly validMatrixCells: ReadonlySet<string>
  readonly journeyIds: ReadonlySet<string>
  readonly inventoryWitnessIds: ReadonlySet<string>
  readonly tier0KernelIds: ReadonlySet<string>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function dedupeAdd(
  items: DeclaredItem[],
  seen: Set<string>,
  kind: DeclaredItemKind,
  id: string,
  title: string,
): void {
  if (seen.has(id)) {
    return
  }
  seen.add(id)
  items.push({ id, kind, title })
}

function parsePackagePromises(text: string, items: DeclaredItem[], seen: Set<string>): void {
  const sectionMatch = /^##\s+4\.\s+Package ownership\s*$/m.exec(text)
  if (sectionMatch?.index === undefined) {
    return
  }
  const afterHeading = text.slice(sectionMatch.index + sectionMatch[0].length)
  const nextHeading = /^##\s+/m.exec(afterHeading)
  const section = nextHeading === null ? afterHeading : afterHeading.slice(0, nextHeading.index)
  for (const line of section.split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) {
      continue
    }
    const firstCell = line.split('|')[1] ?? ''
    const names = [...firstCell.matchAll(/`([^`]+)`/g)]
      .map((match) => match[1])
      .filter((name): name is string => name !== undefined && name !== '')
    if (names.length === 0) {
      continue
    }
    const id = `package:${names.join('+')}`
    dedupeAdd(items, seen, 'package', id, `Package promise for ${names.join(', ')}`)
  }
}

/** Parses M-items, E-rules, and section 4 package table promises generically from GUARANTEES.md. */
export function parseGuaranteeDeclarations(text: string): readonly DeclaredItem[] {
  const items: DeclaredItem[] = []
  const seen = new Set<string>()
  for (const match of text.matchAll(/^###\s+(M\d+)\.\s+(.+?)\s*$/gm)) {
    const id = match[1]
    const title = match[2]
    if (id !== undefined && title !== undefined) {
      dedupeAdd(items, seen, 'guarantee', id, title)
    }
  }
  for (const match of text.matchAll(/^-\s+\*\*(E\d+)\.\s+(.+?)\*\*/gm)) {
    const id = match[1]
    const title = match[2]
    if (id !== undefined && title !== undefined) {
      dedupeAdd(items, seen, 'rule', id, title)
    }
  }
  parsePackagePromises(text, items, seen)
  return items
}

function isTestCalleeRoot(node: EstreeNode): boolean {
  if (node.type === 'Identifier') {
    const name = readIdentifierName(node)
    return name !== undefined && TEST_CALLEE_NAMES.has(name)
  }
  if (node.type === 'MemberExpression') {
    return isEstreeNode(node.object) && isTestCalleeRoot(node.object)
  }
  if (node.type === 'CallExpression') {
    return isEstreeNode(node.callee) && isTestCalleeRoot(unwrapExpression(node.callee))
  }
  return false
}

function callArguments(node: EstreeNode): readonly unknown[] {
  const raw = node.arguments
  return Array.isArray(raw) ? raw : []
}

function inspectTestFile(filePath: string, sourceText: string): ParsedTestFileInfo {
  const titles = new Set<string>()
  const invokedIdentifiers = new Set<string>()
  const testOnlySafetyFlags = new Set<string>()
  let importsDevMock = false
  const usesHappyDom = /@vitest-environment\s+happy-dom/.test(sourceText)
  const parsed = parseModuleAst(filePath, sourceText)
  if (parsed.program === undefined) {
    return {
      titles,
      invokedIdentifiers,
      importsDevMock,
      usesHappyDom,
      testOnlySafetyFlags: [],
    }
  }
  function recordCallExpression(node: EstreeNode): void {
    const callee = isEstreeNode(node.callee) ? unwrapExpression(node.callee) : undefined
    if (callee === undefined) {
      return
    }
    const directName = readIdentifierName(callee)
    if (directName !== undefined) {
      invokedIdentifiers.add(directName)
    } else if (callee.type === 'MemberExpression' && isEstreeNode(callee.property)) {
      const propName = readIdentifierName(callee.property)
      if (propName !== undefined) {
        invokedIdentifiers.add(propName)
      }
    }
    if (!isTestCalleeRoot(callee)) {
      return
    }
    const first: unknown = callArguments(node)[0]
    const title = isEstreeNode(first) ? staticStringValue(first) : undefined
    if (title !== undefined) {
      titles.add(title)
    }
  }

  walkAstNodes(parsed.program, (node) => {
    if (node.type === 'ImportDeclaration' && isEstreeNode(node.source)) {
      const spec = staticStringValue(node.source)
      if (spec !== undefined && /(?:^|\/)dev-mock(?:\.ts)?$/.test(spec)) {
        importsDevMock = true
      }
      return
    }
    if (node.type === 'Property' && isEstreeNode(node.key)) {
      const keyName = readIdentifierName(node.key) ?? staticStringValue(node.key)
      if (keyName !== undefined && BANNED_TEST_ONLY_SAFETY_FLAGS.has(keyName)) {
        testOnlySafetyFlags.add(keyName)
      }
      return
    }
    if (node.type === 'CallExpression' || node.type === 'NewExpression') {
      recordCallExpression(node)
    }
  })
  return {
    titles,
    invokedIdentifiers,
    importsDevMock,
    usesHappyDom,
    testOnlySafetyFlags: [...testOnlySafetyFlags].sort(),
  }
}

function testInfoForFile(rootDir: string, relativePath: string): ParsedTestFileInfo | undefined {
  const absolutePath = resolve(rootDir, relativePath)
  const cached = TEST_FILE_INFO_CACHE.get(absolutePath)
  if (cached !== undefined) {
    return cached
  }
  if (!existsSync(absolutePath) || !statSync(absolutePath).isFile()) {
    return undefined
  }
  const info = inspectTestFile(relativePath, readFileSync(absolutePath, 'utf8'))
  TEST_FILE_INFO_CACHE.set(absolutePath, info)
  return info
}

function readStringList(
  value: unknown,
  label: string,
  entryId: string,
  failures: string[],
): readonly string[] {
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value)) {
    failures.push(`Entry "${entryId}" ${label} must be an array.`)
    return []
  }
  const values: string[] = []
  for (const item of value) {
    const text = nonEmptyString(item)
    if (text === undefined) {
      failures.push(`Entry "${entryId}" ${label} contains a blank or non-string reference.`)
      continue
    }
    values.push(text)
  }
  return values
}

function readTestRefs(
  value: unknown,
  entryId: string,
  failures: string[],
): readonly GuaranteeTestRef[] {
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value)) {
    failures.push(`Entry "${entryId}" tests must be an array.`)
    return []
  }
  const refs: GuaranteeTestRef[] = []
  for (const item of value) {
    if (!isRecord(item)) {
      failures.push(`Entry "${entryId}" has a malformed test reference.`)
      continue
    }
    const file = nonEmptyString(item['file'])
    const name = nonEmptyString(item['name'])
    if (file === undefined || name === undefined) {
      failures.push(`Entry "${entryId}" has a malformed test reference.`)
      continue
    }
    const entrypoint = nonEmptyString(item['entrypoint'])
    const forbidDevMock = item['forbidDevMock'] === true
    const requiresBrowserHost = item['requiresBrowserHost'] === true
    refs.push({
      file,
      name,
      ...(entrypoint !== undefined ? { entrypoint } : {}),
      ...(forbidDevMock ? { forbidDevMock: true } : {}),
      ...(requiresBrowserHost ? { requiresBrowserHost: true } : {}),
    })
  }
  return refs
}

function validateTestRef(
  rootDir: string,
  entryId: string,
  ref: GuaranteeTestRef,
  failures: string[],
): void {
  const info = testInfoForFile(rootDir, ref.file)
  if (info === undefined) {
    failures.push(`Entry "${entryId}" references missing test file "${ref.file}".`)
    return
  }
  if (!info.titles.has(ref.name)) {
    failures.push(`Entry "${entryId}" references missing test name "${ref.name}" in "${ref.file}".`)
    return
  }
  if (ref.entrypoint !== undefined) {
    if (!info.invokedIdentifiers.has(ref.entrypoint)) {
      failures.push(
        `Entry "${entryId}" entrypoint witness "${ref.file}" does not invoke declared entrypoint "${ref.entrypoint}".`,
      )
    }
    if (info.testOnlySafetyFlags.length > 0) {
      failures.push(
        `Entry "${entryId}" entrypoint witness "${ref.file}" passes banned test-only safety flag(s): ${info.testOnlySafetyFlags.join(', ')}.`,
      )
    }
  }
  if (ref.forbidDevMock === true && info.importsDevMock) {
    failures.push(
      `Entry "${entryId}" witness "${ref.file}" imports dev-mock (forbidDevMock: true).`,
    )
  }
  if (ref.requiresBrowserHost === true) {
    if (!/\.browser\.test\.tsx?$/.test(ref.file) || info.usesHappyDom) {
      failures.push(
        `Entry "${entryId}" browser-host witness "${ref.file}" must be a real *.browser.test.ts(x) suite without happy-dom.`,
      )
    }
  }
}

function validateRefs(
  entryId: string,
  values: readonly {
    readonly value: string
    readonly valid: ReadonlySet<string>
    readonly message: string
  }[],
  failures: string[],
): void {
  for (const item of values) {
    if (!item.valid.has(item.value)) {
      failures.push(`Entry "${entryId}" references ${item.message} "${item.value}".`)
    }
  }
}

function readEvidenceField(record: Record<string, unknown>, entryId: string, failures: string[]) {
  const evidenceValue = record['evidence']
  if (evidenceValue === undefined) {
    return {}
  }
  if (!isRecord(evidenceValue)) {
    failures.push(`Entry "${entryId}" evidence must be an object.`)
    return {}
  }
  return evidenceValue
}

function validateGapList(value: unknown, entryId: string, failures: string[]): number {
  if (value === undefined) {
    return 0
  }
  if (!Array.isArray(value)) {
    failures.push(`Entry "${entryId}" gaps must be an array.`)
    return 0
  }
  for (const item of value) {
    const reason = isRecord(item) ? nonEmptyString(item['reason']) : undefined
    if (reason === undefined) {
      failures.push(`Entry "${entryId}" has a gap without a reason.`)
    }
  }
  return value.length
}

interface ParsedEntry {
  readonly id: string
  readonly evidence: GuaranteeEvidence
  readonly gapCount: number
}

function measureEvidence(evidence: GuaranteeEvidence): number {
  return (
    evidence.tests.length +
    evidence.steps.length +
    evidence.matrixCells.length +
    evidence.journeys.length +
    evidence.inventoryWitnesses.length +
    evidence.tier0Kernels.length
  )
}

function checkListReferences(
  input: EvaluationInputs,
  entryId: string,
  evidence: GuaranteeEvidence,
  failures: string[],
): void {
  for (const ref of evidence.tests) {
    validateTestRef(input.rootDir, entryId, ref, failures)
  }
  validateRefs(
    entryId,
    evidence.steps.map((value) => ({
      value,
      valid: input.validStepIds,
      message: 'unknown check-registry step',
    })),
    failures,
  )
  validateRefs(
    entryId,
    evidence.matrixCells.map((value) => ({
      value,
      valid: input.validMatrixCells,
      message: 'unknown contract-matrix cell',
    })),
    failures,
  )
  validateRefs(
    entryId,
    evidence.journeys.map((value) => ({
      value,
      valid: input.journeyIds,
      message: 'removed journey',
    })),
    failures,
  )
  validateRefs(
    entryId,
    evidence.inventoryWitnesses.map((value) => ({
      value,
      valid: input.inventoryWitnessIds,
      message: 'unknown inventory witness',
    })),
    failures,
  )
  validateRefs(
    entryId,
    evidence.tier0Kernels.map((value) => ({
      value,
      valid: input.tier0KernelIds,
      message: 'unknown Tier-0 kernel',
    })),
    failures,
  )
}

function parseEvidenceEntry(
  raw: unknown,
  index: number,
  input: EvaluationInputs,
  failures: string[],
): ParsedEntry | undefined {
  if (!isRecord(raw)) {
    failures.push(`Guarantee evidence entry at index ${index} must be an object.`)
    return undefined
  }
  const id = nonEmptyString(raw['id'])
  if (id === undefined) {
    failures.push(`Guarantee evidence entry at index ${index} must have a non-empty id.`)
    return undefined
  }
  const fields = readEvidenceField(raw, id, failures)
  const evidence: GuaranteeEvidence = {
    tests: readTestRefs(fields['tests'], id, failures),
    steps: readStringList(fields['steps'], 'steps', id, failures),
    matrixCells: readStringList(fields['matrixCells'], 'matrixCells', id, failures),
    journeys: readStringList(fields['journeys'], 'journeys', id, failures),
    inventoryWitnesses: readStringList(
      fields['inventoryWitnesses'],
      'inventoryWitnesses',
      id,
      failures,
    ),
    tier0Kernels: readStringList(fields['tier0Kernels'], 'tier0Kernels', id, failures),
  }
  const gapCount = validateGapList(raw['gaps'], id, failures)
  if (measureEvidence(evidence) === 0 && gapCount === 0) {
    failures.push(`Entry "${id}" has no evidence and no gap.`)
  }
  checkListReferences(input, id, evidence, failures)
  return { id, evidence, gapCount }
}

function addCheckKeys(entry: ParsedEntry, checkKeys: Set<string>): void {
  for (const ref of entry.evidence.tests) {
    checkKeys.add(`test:${ref.file}::${ref.name}`)
  }
  for (const step of entry.evidence.steps) {
    checkKeys.add(`step:${step}`)
  }
  for (const cell of entry.evidence.matrixCells) {
    checkKeys.add(`matrix:${cell}`)
  }
  for (const journey of entry.evidence.journeys) {
    checkKeys.add(`journey:${journey}`)
  }
  for (const witness of entry.evidence.inventoryWitnesses) {
    checkKeys.add(`inventory:${witness}`)
  }
  for (const kernel of entry.evidence.tier0Kernels) {
    checkKeys.add(`tier0:${kernel}`)
  }
}

function readEntries(
  evidenceValue: unknown,
  input: EvaluationInputs,
  failures: string[],
): readonly ParsedEntry[] {
  if (!isRecord(evidenceValue) || evidenceValue['version'] !== 1) {
    failures.push(
      'Guarantee evidence must be a version 1 object with an "entries" array in docs/verifiability/guarantee-evidence.json.',
    )
    return []
  }
  const rawEntries = evidenceValue['entries']
  if (!Array.isArray(rawEntries)) {
    failures.push('Guarantee evidence must contain an "entries" array.')
    return []
  }
  const entries: ParsedEntry[] = []
  const seen = new Set<string>()
  for (let index = 0; index < rawEntries.length; index += 1) {
    const parsed = parseEvidenceEntry(rawEntries[index], index, input, failures)
    if (parsed === undefined) {
      continue
    }
    if (seen.has(parsed.id)) {
      failures.push(`Duplicate guarantee evidence entry "${parsed.id}".`)
      continue
    }
    seen.add(parsed.id)
    entries.push(parsed)
  }
  return entries
}

function declaredItemKindLabel(item: DeclaredItem): string {
  if (item.kind === 'guarantee') {
    return `guarantee "${item.id}"`
  }
  if (item.kind === 'rule') {
    return `rule "${item.id}"`
  }
  return `package promise "${item.id}"`
}

function checkDeclaredCoverage(
  declared: readonly DeclaredItem[],
  entries: readonly ParsedEntry[],
  failures: string[],
): void {
  const entryIds = new Set(entries.map((entry) => entry.id))
  for (const item of declared) {
    if (entryIds.has(item.id)) {
      continue
    }
    failures.push(
      `Missing guarantee-evidence entry for ${declaredItemKindLabel(item)} declared in GUARANTEES.md.`,
    )
  }
}

function checkGapRatchet(rawRatchet: unknown, gaps: number, failures: string[]): void {
  if (!isRecord(rawRatchet) || rawRatchet['version'] !== 1) {
    failures.push(
      'guarantee-evidence-ratchet.json must contain { version: 1, maxGaps: <non-negative integer> }.',
    )
    return
  }
  const maxGaps = rawRatchet['maxGaps']
  if (typeof maxGaps !== 'number' || !Number.isInteger(maxGaps) || maxGaps < 0) {
    failures.push(
      'guarantee-evidence-ratchet.json must contain { version: 1, maxGaps: <non-negative integer> }.',
    )
    return
  }
  if (gaps > maxGaps) {
    failures.push(
      `Guarantee evidence gap ratchet violation: ${gaps} gaps exceeds baseline maxGaps ${maxGaps}.`,
    )
  } else if (gaps < maxGaps) {
    failures.push(
      `Guarantee evidence gap ratchet improvement not recorded: ${gaps} gaps is below baseline maxGaps ${maxGaps}; lower maxGaps to ${gaps}.`,
    )
  }
}

export function evaluateGuaranteeEvidence(input: EvaluationInputs): GuaranteeEvidenceSummary {
  const failures: string[] = []
  const entries = readEntries(input.evidence, input, failures)
  checkDeclaredCoverage(input.declared, entries, failures)
  const checkKeys = new Set<string>()
  let gaps = 0
  for (const entry of entries) {
    addCheckKeys(entry, checkKeys)
    gaps += entry.gapCount
  }
  checkGapRatchet(input.ratchet, gaps, failures)
  return {
    guarantees: input.declared.filter((item) => item.kind === 'guarantee').length,
    rules: input.declared.filter((item) => item.kind === 'rule').length,
    checks: checkKeys.size,
    gaps,
    failures,
  }
}

function readTextFile(
  rootDir: string,
  relativePath: string,
  failures: string[],
): string | undefined {
  const absolutePath = join(rootDir, relativePath)
  if (!existsSync(absolutePath)) {
    failures.push(`Missing ${relativePath}.`)
    return undefined
  }
  try {
    return readFileSync(absolutePath, 'utf8')
  } catch (caught: unknown) {
    failures.push(`Unable to read ${relativePath}: ${String(caught)}`)
    return undefined
  }
}

function readJsonFile(rootDir: string, relativePath: string, failures: string[]): unknown {
  const text = readTextFile(rootDir, relativePath, failures)
  if (text === undefined) {
    return undefined
  }
  try {
    return JSON.parse(text) as unknown
  } catch (caught: unknown) {
    failures.push(`Invalid JSON in ${relativePath}: ${String(caught)}`)
    return undefined
  }
}

function readJsonIfExists(rootDir: string, relativePath: string): unknown {
  const absolutePath = join(rootDir, relativePath)
  if (!existsSync(absolutePath)) {
    return undefined
  }
  try {
    return JSON.parse(readFileSync(absolutePath, 'utf8')) as unknown
  } catch {
    return undefined
  }
}

export function discoverJourneyIds(rootDir: string): ReadonlySet<string> {
  const ids = new Set<string>()
  const journeysDir = join(rootDir, 'e2e', 'journeys')
  if (!existsSync(journeysDir)) {
    return ids
  }
  for (const entry of readdirSync(journeysDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.spec\.tsx?$/.test(entry.name)) {
      continue
    }
    const source = readFileSync(join(journeysDir, entry.name), 'utf8')
    for (const match of source.matchAll(/\b(?:test|it)\s*\(\s*['"`](J\d+)\b/g)) {
      const id = match[1]
      if (id !== undefined) {
        ids.add(id)
      }
    }
  }
  return ids
}

function discoverInventoryWitnessIds(rootDir: string): ReadonlySet<string> {
  const ids = new Set<string>()
  const parsed = readJsonIfExists(rootDir, 'e2e/inventory/witnesses.json')
  if (!isRecord(parsed) || !Array.isArray(parsed['witnesses'])) {
    return ids
  }
  for (const witness of parsed['witnesses']) {
    if (!isRecord(witness)) {
      continue
    }
    const id = nonEmptyString(witness['id'])
    if (id !== undefined) {
      ids.add(id)
    }
  }
  return ids
}

function discoverTier0KernelIds(rootDir: string): ReadonlySet<string> {
  const ids = new Set<string>()
  const parsed = readJsonIfExists(rootDir, 'docs/verifiability/tier0-manifest.json')
  if (!isRecord(parsed) || !Array.isArray(parsed['kernels'])) {
    return ids
  }
  for (const kernel of parsed['kernels']) {
    if (!isRecord(kernel)) {
      continue
    }
    const id = nonEmptyString(kernel['id'])
    if (id !== undefined) {
      ids.add(id)
    }
  }
  return ids
}

function defaultMatrixCellIds(): ReadonlySet<string> {
  return new Set(enumerateContractCells().map(cellId))
}

export function runGuaranteeEvidence(
  rootDir = resolve('.'),
  options: { readonly validStepIds?: ReadonlySet<string> } = {},
): GuaranteeEvidenceSummary {
  const loadFailures: string[] = []
  const guaranteesText = readTextFile(rootDir, GUARANTEES_PATH, loadFailures)
  const evidenceValue = readJsonFile(rootDir, GUARANTEE_EVIDENCE_PATH, loadFailures)
  const ratchetValue = readJsonFile(rootDir, GUARANTEE_EVIDENCE_RATCHET_PATH, loadFailures)
  const declared = guaranteesText === undefined ? [] : parseGuaranteeDeclarations(guaranteesText)
  const input: EvaluationInputs = {
    declared,
    evidence: evidenceValue,
    ratchet: ratchetValue,
    rootDir,
    validStepIds: options.validStepIds ?? new Set(Object.keys(buildCheckCatalog(rootDir))),
    validMatrixCells: defaultMatrixCellIds(),
    journeyIds: discoverJourneyIds(rootDir),
    inventoryWitnessIds: discoverInventoryWitnessIds(rootDir),
    tier0KernelIds: discoverTier0KernelIds(rootDir),
  }
  const summary = evaluateGuaranteeEvidence(input)
  return { ...summary, failures: [...loadFailures, ...summary.failures] }
}

export function formatGuaranteeEvidenceSummary(summary: GuaranteeEvidenceSummary): string {
  return `guarantee evidence: ${summary.guarantees} guarantees, ${summary.rules} rules, ${summary.checks} checks, ${summary.gaps} gaps`
}

function main(): void {
  const rootDir = resolve('.')
  const summary = runGuaranteeEvidence(rootDir)
  for (const failure of summary.failures) {
    process.stderr.write(`FAIL ${failure}\n`)
  }
  process.stdout.write(`${formatGuaranteeEvidenceSummary(summary)}\n`)
  if (summary.failures.length > 0) {
    process.exitCode = 1
  }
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
