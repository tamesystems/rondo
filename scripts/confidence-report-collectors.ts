import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

import { deriveFeatureInventory, type FeatureInventory } from '../e2e/inventory/derive.ts'
import {
  listWorldBehaviors,
  type WorldBehaviorProvenance,
} from '../packages/e2e-world/src/provenance.ts'
import { auditCapturedFixtures } from './check-jde-drift.ts'
import {
  GUARANTEE_EVIDENCE_PATH,
  GUARANTEES_PATH,
  parseGuaranteeDeclarations,
  runGuaranteeEvidence,
  type DeclaredItem,
  type DeclaredItemKind,
} from './guarantee-evidence.ts'
import {
  evaluateInventoryGate,
  type PendingFile,
  type RatchetFile,
  type WitnessDeclaration,
  type WitnessResults,
} from './inventory-gate.ts'
import {
  compareCodePoints,
  isEstreeNode,
  parseModuleAst,
  readIdentifierName,
  staticStringValue,
  unwrapExpression,
  walkAstNodes,
  type EstreeNode,
} from './oxc-ast.ts'

// Deterministic per-lane confidence report section collectors (R8-P5).
// Reads existing manifests, witness caches, provenance registry, and drift/guarantee gates
// without duplicating their rules or adding noticeable verify wall time.

export type ConfidenceLane = 'hermetic' | 'live'
export type SectionStatus = 'passed' | 'failed' | 'incomplete' | 'not-run'

export const REQUIRED_JOURNEY_IDS = [
  'J1',
  'J2',
  'J3',
  'J4',
  'J5',
  'J6',
  'J7',
  'J8',
  'J9',
  'J10',
] as const

export interface FeatureInventorySection {
  readonly status: SectionStatus
  readonly total: number
  readonly witnessed: number
  readonly pending: number
  readonly pendingIds: readonly string[]
  readonly orphanedIds: readonly string[]
  readonly unwitnessedIds: readonly string[]
  readonly failedWitnesses: readonly string[]
  readonly missingResults: readonly string[]
  readonly failures: readonly string[]
}

export interface PackageApiSection {
  readonly status: SectionStatus
  readonly packages: number
  readonly entryPoints: number
  readonly totalSymbols: number
  readonly runtimeSymbols: number
  readonly typeSymbols: number
  readonly witnessedRuntimeSymbols: number
  readonly witnessedTypeSymbols: number
  readonly tscPassed: boolean
  readonly missingResults: readonly string[]
  readonly failures: readonly string[]
}

export interface JourneyTestEntry {
  readonly file: string
  readonly title: string
  readonly status: string
}

export interface JourneyEntry {
  readonly id: string
  readonly status: 'passed' | 'failed' | 'missing' | 'not-run'
  readonly files: readonly string[]
  readonly tests: readonly JourneyTestEntry[]
}

export interface JourneysSection {
  readonly status: SectionStatus
  readonly required: number
  readonly passed: number
  readonly failed: number
  readonly missing: number
  readonly notRun: number
  readonly items: readonly JourneyEntry[]
  readonly missingResults: readonly string[]
  readonly failures: readonly string[]
}

export interface Tier0KernelEntry {
  readonly id: string
  readonly file: string
  readonly guarantee: string
  readonly total: number
  readonly killed: number
  readonly crashed: number
  readonly survived: number
  readonly killedPct: number
  readonly caughtPct: number
  readonly maxSurvivedCeiling: number
  readonly maxCrashedCeiling: number
  readonly status: 'passed' | 'failed'
}

export interface Tier0Section {
  readonly status: 'passed' | 'failed'
  readonly operatorVersion: string
  readonly floor: string
  readonly z3Status: 'retired' | 'present'
  readonly z3Note: string
  readonly kernelCount: number
  readonly totalMutants: number
  readonly killed: number
  readonly crashed: number
  readonly survived: number
  readonly killedPct: number
  readonly caughtPct: number
  readonly kernels: readonly Tier0KernelEntry[]
  readonly failures: readonly string[]
}

export interface GuaranteeEntrySummary {
  readonly id: string
  readonly kind: DeclaredItemKind
  readonly title: string
  readonly checkCount: number
  readonly gapCount: number
}

export interface GuaranteeGapItem {
  readonly id: string
  readonly title: string
  readonly reason: string
}

export interface GuaranteesSection {
  readonly status: 'passed' | 'failed'
  readonly guaranteesCount: number
  readonly rulesCount: number
  readonly packagePromisesCount: number
  readonly totalChecks: number
  readonly totalGaps: number
  readonly entries: readonly GuaranteeEntrySummary[]
  readonly openGaps: readonly GuaranteeGapItem[]
  readonly failures: readonly string[]
}

export interface WorldAssumptionEntry {
  readonly id: string
  readonly provenance: string
  readonly description: string
}

export interface ProvenanceSection {
  readonly status: 'passed' | 'failed'
  readonly total: number
  readonly documented: number
  readonly recorded: number
  readonly assumed: number
  readonly assumptions: readonly WorldAssumptionEntry[]
  readonly failures: readonly string[]
}

export interface JdeDriftSection {
  readonly status: 'passed' | 'failed'
  readonly checked: number
  readonly failures: readonly string[]
}

export type LiveLaneStatus = 'passed' | 'failed' | 'not-run' | 'not-run-in-hermetic-lane'

export interface LiveLaneEntry {
  readonly id: string
  readonly label: string
  readonly status: LiveLaneStatus
  readonly note: string
}

export interface CollectorOptions {
  readonly root: string
  readonly cacheDir: string
  readonly lane: ConfidenceLane
  readonly featureInventory?: FeatureInventory | undefined
  readonly worldBehaviors?: readonly WorldBehaviorProvenance[] | undefined
  readonly validStepIds?: ReadonlySet<string> | undefined
}

const LIVE_LANE_SPECS = [
  {
    id: 'rondo-qa:live-jde',
    label: 'Live JDE AIS/JAS contract suite (JDV920/JPS920)',
  },
  {
    id: 'rondo-qa:ignition-modl',
    label: 'Real Ignition Gateway .modl two-station lease and CAS suite',
  },
  {
    id: 'rondo-qa:android-device',
    label: 'Android APK emulator and Zebra/Honeywell hardware lane',
  },
] as const

const TEST_CALLEES: ReadonlySet<string> = new Set(['test', 'it'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function roundPct(numerator: number, denominator: number): number {
  if (denominator <= 0) {
    return 0
  }
  return Math.round((numerator / denominator) * 10_000) / 100
}

function readJsonChecked(
  path: string,
  label: string,
  failures: string[],
  required = true,
): { readonly exists: boolean; readonly value: unknown } {
  if (!existsSync(path)) {
    if (required) {
      failures.push(`Missing ${label}: ${path}`)
    }
    return { exists: false, value: undefined }
  }
  try {
    return { exists: true, value: JSON.parse(readFileSync(path, 'utf8')) as unknown }
  } catch (caught: unknown) {
    failures.push(`Malformed JSON in ${label} (${path}): ${String(caught)}`)
    return { exists: true, value: undefined }
  }
}

export interface ParsedPlaywrightResults {
  readonly exists: boolean
  readonly results: readonly {
    readonly file: string
    readonly title: string
    readonly status: string
  }[]
}

export function readCachedPlaywrightResults(
  cacheDir: string,
  failures: string[],
): ParsedPlaywrightResults {
  const path = join(cacheDir, 'e2e-witness-results.json')
  const loaded = readJsonChecked(path, 'Playwright witness report', failures, false)
  if (!loaded.exists) {
    return { exists: false, results: [] }
  }
  if (!isRecord(loaded.value) || !Array.isArray(loaded.value['results'])) {
    failures.push(`Malformed Playwright witness report (${path}): expected { results: [] }.`)
    return { exists: true, results: [] }
  }
  const results: { file: string; title: string; status: string }[] = []
  for (const entry of loaded.value['results']) {
    if (!isRecord(entry)) {
      failures.push(`Malformed entry in Playwright witness report (${path}).`)
      continue
    }
    const file = asNonEmptyString(entry['file'])
    const title = asNonEmptyString(entry['title'])
    const status = asNonEmptyString(entry['status'])
    if (file === undefined || title === undefined || status === undefined) {
      failures.push(`Incomplete entry in Playwright witness report (${path}).`)
      continue
    }
    results.push({ file, title, status })
  }
  return { exists: true, results }
}

function readCachedVitestResults(
  root: string,
  cacheDir: string,
  failures: string[],
): { readonly exists: boolean; readonly results: WitnessResults['results'] } {
  const path = join(cacheDir, 'inventory-witness-vitest.json')
  const loaded = readJsonChecked(path, 'Vitest witness report', failures, false)
  if (!loaded.exists) {
    return { exists: false, results: [] }
  }
  if (!isRecord(loaded.value) || !Array.isArray(loaded.value['testResults'])) {
    failures.push(`Malformed Vitest witness report (${path}): expected { testResults: [] }.`)
    return { exists: true, results: [] }
  }
  const results: WitnessResults['results'][number][] = []
  for (const fileResult of loaded.value['testResults']) {
    if (!isRecord(fileResult) || !Array.isArray(fileResult['assertionResults'])) {
      failures.push(`Malformed testResults entry in Vitest witness report (${path}).`)
      continue
    }
    const rawName = asNonEmptyString(fileResult['name'])
    if (rawName === undefined) {
      failures.push(`Missing file name in Vitest witness report (${path}).`)
      continue
    }
    const normalized = relative(root, resolve(root, rawName)).replaceAll('\\', '/')
    for (const assertion of fileResult['assertionResults']) {
      if (!isRecord(assertion)) {
        continue
      }
      const title = asNonEmptyString(assertion['title'])
      const status = asNonEmptyString(assertion['status'])
      if (title !== undefined && status !== undefined) {
        results.push({ runner: 'vitest', file: normalized, title, status })
      }
    }
  }
  return { exists: true, results }
}

function resultKey(runner: string, file: string, title: string): string {
  return `${runner}::${file}::${title}`
}

function parseWitnessList(raw: unknown, failures: string[]): readonly WitnessDeclaration[] {
  if (!isRecord(raw) || !Array.isArray(raw['witnesses'])) {
    failures.push('e2e/inventory/witnesses.json must contain a "witnesses" array.')
    return []
  }
  return raw['witnesses'] as readonly WitnessDeclaration[]
}

function parsePendingFile(raw: unknown, failures: string[]): PendingFile {
  if (!isRecord(raw) || !isRecord(raw['items'])) {
    failures.push('e2e/inventory/pending.json must contain an "items" object.')
    return { items: {} }
  }
  return raw as unknown as PendingFile
}

function parseRatchetFile(raw: unknown, failures: string[]): RatchetFile {
  if (
    !isRecord(raw) ||
    !Array.isArray(raw['baselineInventory']) ||
    !Array.isArray(raw['baselinePending'])
  ) {
    failures.push('e2e/inventory/ratchet.json must contain baseline arrays.')
    return { baselineInventory: [], baselinePending: [] }
  }
  return raw as unknown as RatchetFile
}

function verifyInventorySnapshot(
  root: string,
  inventory: FeatureInventory,
  failures: string[],
): void {
  const path = join(root, 'e2e', 'inventory', 'inventory.json')
  const loaded = readJsonChecked(path, 'feature inventory snapshot', failures)
  if (!isRecord(loaded.value) || !Array.isArray(loaded.value['items'])) {
    if (loaded.exists && loaded.value !== undefined) {
      failures.push('e2e/inventory/inventory.json must contain an "items" array.')
    }
    return
  }
  const snapshotIds = loaded.value['items']
    .map((entry) => (isRecord(entry) ? asNonEmptyString(entry['id']) : undefined))
    .filter((id): id is string => id !== undefined)
  const derivedIds = inventory.items.map((item) => item.id)
  if (derivedIds.join('\n') !== snapshotIds.join('\n')) {
    failures.push('e2e/inventory/inventory.json is stale relative to derived product inventory.')
  }
}

function collectOrphanedFeatureIds(
  pendingIds: readonly string[],
  witnesses: readonly WitnessDeclaration[],
  itemIds: ReadonlySet<string>,
): readonly string[] {
  const orphaned = new Set<string>()
  for (const id of pendingIds) {
    if (!itemIds.has(id)) {
      orphaned.add(id)
    }
  }
  for (const witness of witnesses) {
    for (const id of witness.items) {
      if (!itemIds.has(id)) {
        orphaned.add(id)
      }
    }
  }
  return [...orphaned].toSorted(compareCodePoints)
}

function evaluateWitnessCoverage(
  witnesses: readonly WitnessDeclaration[],
  results: WitnessResults['results'],
  itemIds: ReadonlySet<string>,
): { readonly covered: ReadonlySet<string>; readonly failedWitnesses: readonly string[] } {
  const passed = new Set(
    results
      .filter((entry) => entry.status === 'passed')
      .map((entry) => resultKey(entry.runner, entry.file, entry.title)),
  )
  const covered = new Set<string>()
  const failedWitnesses: string[] = []
  for (const witness of witnesses) {
    const posOk = passed.has(
      resultKey(witness.positive.runner, witness.positive.file, witness.positive.title),
    )
    const negOk = passed.has(
      resultKey(
        witness.negativeControl.runner,
        witness.negativeControl.file,
        witness.negativeControl.title,
      ),
    )
    const hasOrphan = witness.items.some((id) => !itemIds.has(id))
    if (posOk && negOk && !hasOrphan) {
      for (const id of witness.items) {
        covered.add(id)
      }
    } else if (!posOk || !negOk) {
      failedWitnesses.push(witness.id)
    }
  }
  return { covered, failedWitnesses: failedWitnesses.toSorted(compareCodePoints) }
}

function loadFeatureInventory(options: CollectorOptions, failures: string[]): FeatureInventory {
  if (options.featureInventory !== undefined) {
    return options.featureInventory
  }
  try {
    return deriveFeatureInventory(options.root)
  } catch (caught: unknown) {
    failures.push(`Failed to derive feature inventory: ${String(caught)}`)
    return { items: [] }
  }
}

function featureSectionStatus(failureCount: number, pendingCount: number): SectionStatus {
  if (failureCount > 0) {
    return 'failed'
  }
  if (pendingCount > 0) {
    return 'incomplete'
  }
  return 'passed'
}

export function collectFeatureInventorySection(
  options: CollectorOptions,
  playwrightCache: ParsedPlaywrightResults,
): FeatureInventorySection {
  const failures: string[] = []
  const missingResults: string[] = []
  const inventory = loadFeatureInventory(options, failures)
  verifyInventorySnapshot(options.root, inventory, failures)
  const witnesses = parseWitnessList(
    readJsonChecked(join(options.root, 'e2e', 'inventory', 'witnesses.json'), 'witnesses', failures)
      .value,
    failures,
  )
  const pending = parsePendingFile(
    readJsonChecked(join(options.root, 'e2e', 'inventory', 'pending.json'), 'pending', failures)
      .value,
    failures,
  )
  const ratchet = parseRatchetFile(
    readJsonChecked(join(options.root, 'e2e', 'inventory', 'ratchet.json'), 'ratchet', failures)
      .value,
    failures,
  )
  const itemIds = new Set(inventory.items.map((item) => item.id))
  const pendingIds = Object.keys(pending.items).toSorted(compareCodePoints)
  const orphanedIds = collectOrphanedFeatureIds(pendingIds, witnesses, itemIds)
  const needsPlaywright = witnesses.some(
    (w) => w.positive.runner === 'playwright' || w.negativeControl.runner === 'playwright',
  )
  const needsVitest = witnesses.some(
    (w) => w.positive.runner === 'vitest' || w.negativeControl.runner === 'vitest',
  )
  const vitestCache = readCachedVitestResults(options.root, options.cacheDir, failures)
  if (needsPlaywright && !playwrightCache.exists) {
    missingResults.push('.verifiability-cache/e2e-witness-results.json')
  }
  if (needsVitest && !vitestCache.exists) {
    missingResults.push('.verifiability-cache/inventory-witness-vitest.json')
  }
  for (const id of orphanedIds) {
    failures.push(`Orphaned inventory item referenced by witness or pending list: "${id}".`)
  }
  if (missingResults.length > 0 && failures.length === 0) {
    return {
      status: 'not-run',
      total: inventory.items.length,
      witnessed: 0,
      pending: pendingIds.length,
      pendingIds,
      orphanedIds,
      unwitnessedIds: [],
      failedWitnesses: [],
      missingResults,
      failures,
    }
  }
  const combinedResults: WitnessResults['results'] = [
    ...playwrightCache.results.map((entry) => ({ ...entry, runner: 'playwright' as const })),
    ...vitestCache.results,
  ]
  failures.push(
    ...evaluateInventoryGate({
      inventory,
      witnesses,
      pending,
      ratchet,
      results: { results: combinedResults },
    }),
  )
  const { covered, failedWitnesses } = evaluateWitnessCoverage(witnesses, combinedResults, itemIds)
  const unwitnessedIds = inventory.items
    .map((item) => item.id)
    .filter((id) => !Object.hasOwn(pending.items, id) && !covered.has(id))
    .toSorted(compareCodePoints)
  return {
    status: featureSectionStatus(failures.length, pendingIds.length),
    total: inventory.items.length,
    witnessed: covered.size,
    pending: pendingIds.length,
    pendingIds,
    orphanedIds,
    unwitnessedIds,
    failedWitnesses,
    missingResults,
    failures,
  }
}

interface PackageApiCounts {
  readonly packages: number
  readonly entryPoints: number
  readonly totalSymbols: number
  readonly runtimeSymbols: number
  readonly typeSymbols: number
}

function readPackageApiCounts(root: string, failures: string[]): PackageApiCounts | undefined {
  const loaded = readJsonChecked(
    join(root, 'e2e', 'inventory', 'package-api.json'),
    'package API inventory',
    failures,
  )
  const summary =
    isRecord(loaded.value) && isRecord(loaded.value['summary'])
      ? loaded.value['summary']
      : undefined
  if (summary === undefined) {
    failures.push('Malformed e2e/inventory/package-api.json: missing summary counts.')
    return undefined
  }
  const values = [
    asFiniteNumber(summary['packages']),
    asFiniteNumber(summary['entryPoints']),
    asFiniteNumber(summary['total']),
    asFiniteNumber(summary['runtime']),
    asFiniteNumber(summary['type']),
  ]
  if (values.some((v) => v === undefined)) {
    failures.push('Malformed e2e/inventory/package-api.json: missing numeric summary fields.')
    return undefined
  }
  const [packages = 0, entryPoints = 0, totalSymbols = 0, runtimeSymbols = 0, typeSymbols = 0] =
    values
  return { packages, entryPoints, totalSymbols, runtimeSymbols, typeSymbols }
}

function emptyPackageApiSection(
  counts: PackageApiCounts | undefined,
  status: SectionStatus,
  missingResults: readonly string[],
  failures: readonly string[],
): PackageApiSection {
  return {
    status,
    packages: counts?.packages ?? 0,
    entryPoints: counts?.entryPoints ?? 0,
    totalSymbols: counts?.totalSymbols ?? 0,
    runtimeSymbols: counts?.runtimeSymbols ?? 0,
    typeSymbols: counts?.typeSymbols ?? 0,
    witnessedRuntimeSymbols: 0,
    witnessedTypeSymbols: 0,
    tscPassed: false,
    missingResults,
    failures,
  }
}

function verifyPackageApiGateCounts(
  gate: Record<string, unknown>,
  counts: PackageApiCounts,
  failures: string[],
): void {
  const matches =
    gate['packages'] === counts.packages &&
    gate['entryPoints'] === counts.entryPoints &&
    gate['totalSymbols'] === counts.totalSymbols &&
    gate['runtimeSymbols'] === counts.runtimeSymbols &&
    gate['typeSymbols'] === counts.typeSymbols
  if (!matches) {
    failures.push(
      'Stale package-api-gate.json: counts do not match e2e/inventory/package-api.json.',
    )
  }
}

interface ParsedPackageApiGate {
  readonly gate: Record<string, unknown>
  readonly witnessedRuntime: number
  readonly witnessedType: number
  readonly tsc: Record<string, unknown>
  readonly gateFailures: readonly unknown[]
}

function parsePackageApiGateReport(
  raw: unknown,
  failures: string[],
): ParsedPackageApiGate | undefined {
  if (!isRecord(raw)) {
    failures.push('Malformed package-api-gate.json: expected JSON object.')
    return undefined
  }
  const witnessedRuntime = asFiniteNumber(raw['witnessedRuntimeSymbols'])
  const witnessedType = asFiniteNumber(raw['witnessedTypeSymbols'])
  const tsc = isRecord(raw['tsc']) ? raw['tsc'] : undefined
  const gateFailures = Array.isArray(raw['failures']) ? raw['failures'] : undefined
  if (
    witnessedRuntime === undefined ||
    witnessedType === undefined ||
    tsc === undefined ||
    gateFailures === undefined
  ) {
    failures.push('Malformed package-api-gate.json: missing required summary or tsc fields.')
    return undefined
  }
  return { gate: raw, witnessedRuntime, witnessedType, tsc, gateFailures }
}

function collectPackageApiGateFailures(
  parsed: ParsedPackageApiGate,
  counts: PackageApiCounts,
  failures: string[],
): boolean {
  verifyPackageApiGateCounts(parsed.gate, counts, failures)
  const tscPassed = parsed.tsc['passed'] === true && parsed.tsc['negativeControlPassed'] === true
  if (!tscPassed) {
    failures.push('Package API TypeScript consumer witness or negative control did not pass.')
  }
  for (const item of parsed.gateFailures) {
    failures.push(String(item))
  }
  if (parsed.witnessedRuntime < counts.runtimeSymbols) {
    failures.push(
      `Package API runtime symbols incomplete: ${parsed.witnessedRuntime}/${counts.runtimeSymbols} witnessed.`,
    )
  }
  if (parsed.witnessedType < counts.typeSymbols) {
    failures.push(
      `Package API type symbols incomplete: ${parsed.witnessedType}/${counts.typeSymbols} witnessed.`,
    )
  }
  return tscPassed
}

export function collectPackageApiSection(options: CollectorOptions): PackageApiSection {
  const failures: string[] = []
  const missingResults: string[] = []
  const counts = readPackageApiCounts(options.root, failures)
  if (counts === undefined) {
    return emptyPackageApiSection(undefined, 'failed', missingResults, failures)
  }
  const gatePath = join(options.cacheDir, 'package-api-gate.json')
  const gateLoaded = readJsonChecked(gatePath, 'package API gate report', failures, false)
  if (!gateLoaded.exists) {
    missingResults.push('.verifiability-cache/package-api-gate.json')
    return emptyPackageApiSection(
      counts,
      failures.length > 0 ? 'failed' : 'not-run',
      missingResults,
      failures,
    )
  }
  const parsed = parsePackageApiGateReport(gateLoaded.value, failures)
  if (parsed === undefined) {
    return emptyPackageApiSection(counts, 'failed', missingResults, failures)
  }
  const tscPassed = collectPackageApiGateFailures(parsed, counts, failures)
  return {
    status: failures.length > 0 ? 'failed' : 'passed',
    ...counts,
    witnessedRuntimeSymbols: parsed.witnessedRuntime,
    witnessedTypeSymbols: parsed.witnessedType,
    tscPassed,
    missingResults,
    failures,
  }
}

function isJourneyTestCallee(node: EstreeNode): boolean {
  if (node.type === 'Identifier') {
    const name = readIdentifierName(node)
    return name !== undefined && TEST_CALLEES.has(name)
  }
  if (node.type === 'MemberExpression') {
    return isEstreeNode(node.object) && isJourneyTestCallee(node.object)
  }
  if (node.type === 'CallExpression') {
    return isEstreeNode(node.callee) && isJourneyTestCallee(unwrapExpression(node.callee))
  }
  return false
}

function collectJourneyTestsFromAst(
  relFile: string,
  program: EstreeNode,
  byJourney: Map<string, { file: string; title: string }[]>,
): void {
  walkAstNodes(program, (node) => {
    if (node.type !== 'CallExpression' || !isEstreeNode(node.callee)) {
      return
    }
    if (!isJourneyTestCallee(node.callee)) {
      return
    }
    const first: unknown = Array.isArray(node.arguments) ? node.arguments[0] : undefined
    if (!isEstreeNode(first)) {
      return
    }
    const title = staticStringValue(first)
    if (title === undefined) {
      return
    }
    const id = /^(J\d+)\b/.exec(title)?.[1]
    if (id === undefined) {
      return
    }
    const list = byJourney.get(id) ?? []
    list.push({ file: relFile, title })
    byJourney.set(id, list)
  })
}

function discoverJourneyTests(
  root: string,
): ReadonlyMap<string, readonly { readonly file: string; readonly title: string }[]> {
  const byJourney = new Map<string, { file: string; title: string }[]>()
  const dir = join(root, 'e2e', 'journeys')
  if (!existsSync(dir)) {
    return byJourney
  }
  const entries = readdirSync(dir, { withFileTypes: true }).toSorted((a, b) =>
    compareCodePoints(a.name, b.name),
  )
  for (const entry of entries) {
    if (!entry.isFile() || !/\.spec\.tsx?$/.test(entry.name)) {
      continue
    }
    const relFile = `e2e/journeys/${entry.name}`
    const parsed = parseModuleAst(relFile, readFileSync(join(dir, entry.name), 'utf8'))
    if (parsed.program !== undefined) {
      collectJourneyTestsFromAst(relFile, parsed.program, byJourney)
    }
  }
  return byJourney
}

function evaluateSingleJourney(
  id: string,
  declared: readonly { readonly file: string; readonly title: string }[],
  playwrightExists: boolean,
  resultMap: ReadonlyMap<string, string>,
  failures: string[],
): JourneyEntry {
  const files = [...new Set(declared.map((d) => d.file))].toSorted(compareCodePoints)
  if (declared.length === 0) {
    failures.push(`Missing required failure journey ${id} in e2e/journeys/.`)
    return { id, status: 'missing', files: [], tests: [] }
  }
  if (!playwrightExists) {
    return {
      id,
      status: 'not-run',
      files,
      tests: declared.map((d) => ({ file: d.file, title: d.title, status: 'not-run' })),
    }
  }
  const tests: JourneyTestEntry[] = declared.map((d) => ({
    file: d.file,
    title: d.title,
    status: resultMap.get(`${d.file}::${d.title}`) ?? 'missing-result',
  }))
  const failedTests = tests.filter((test) => test.status !== 'passed')
  for (const failed of failedTests) {
    failures.push(`Journey ${id} failed: "${failed.title}" (${failed.status}).`)
  }
  return {
    id,
    status: failedTests.length === 0 ? 'passed' : 'failed',
    files,
    tests,
  }
}

function collectExtraJourneyFailures(
  playwrightCache: ParsedPlaywrightResults,
  items: readonly JourneyEntry[],
  failures: string[],
): void {
  if (!playwrightCache.exists) {
    return
  }
  for (const entry of playwrightCache.results) {
    if (!entry.file.startsWith('e2e/journeys/') || entry.status === 'passed') {
      continue
    }
    const alreadyReported = items.some((j) =>
      j.tests.some((t) => t.file === entry.file && t.title === entry.title),
    )
    if (!alreadyReported) {
      failures.push(
        `Additional journey spec failed: ${entry.file} :: "${entry.title}" (${entry.status}).`,
      )
    }
  }
}

function journeySectionStatus(failureCount: number, notRunCount: number): SectionStatus {
  if (failureCount > 0) {
    return 'failed'
  }
  if (notRunCount > 0) {
    return 'not-run'
  }
  return 'passed'
}

export function collectJourneysSection(
  options: CollectorOptions,
  playwrightCache: ParsedPlaywrightResults,
): JourneysSection {
  const failures: string[] = []
  const missingResults: string[] = []
  const discovered = discoverJourneyTests(options.root)
  const resultMap = new Map(
    playwrightCache.results.map((entry) => [`${entry.file}::${entry.title}`, entry.status]),
  )
  if (!playwrightCache.exists) {
    missingResults.push('.verifiability-cache/e2e-witness-results.json')
  }
  const items = REQUIRED_JOURNEY_IDS.map((id) =>
    evaluateSingleJourney(
      id,
      discovered.get(id) ?? [],
      playwrightCache.exists,
      resultMap,
      failures,
    ),
  )
  collectExtraJourneyFailures(playwrightCache, items, failures)
  const passed = items.filter((j) => j.status === 'passed').length
  const failed = items.filter((j) => j.status === 'failed').length
  const missing = items.filter((j) => j.status === 'missing').length
  const notRun = items.filter((j) => j.status === 'not-run').length
  return {
    status: journeySectionStatus(failures.length, notRun),
    required: REQUIRED_JOURNEY_IDS.length,
    passed,
    failed,
    missing,
    notRun,
    items,
    missingResults,
    failures,
  }
}

interface BaselineMetrics {
  readonly total: number
  readonly killed: number
  readonly crashed: number
  readonly survived: number
  readonly compileError: number
  readonly timeout: number
  readonly inconclusive: number
  readonly maxSurvivedCeiling: number
  readonly maxCrashedCeiling: number
}

function readBaselineMetrics(base: Record<string, unknown>): BaselineMetrics {
  return {
    total: asFiniteNumber(base['total']) ?? 0,
    killed: asFiniteNumber(base['killed']) ?? 0,
    crashed: asFiniteNumber(base['crashed']) ?? 0,
    survived: asFiniteNumber(base['survived']) ?? 0,
    compileError: asFiniteNumber(base['compileError']) ?? 0,
    timeout: asFiniteNumber(base['timeout']) ?? 0,
    inconclusive: asFiniteNumber(base['inconclusive']) ?? 0,
    maxSurvivedCeiling: asFiniteNumber(base['maxSurvivedCeiling']) ?? 0,
    maxCrashedCeiling: asFiniteNumber(base['maxCrashedCeiling']) ?? 0,
  }
}

function checkBaselineKernelFailures(
  id: string,
  file: string,
  baseFile: unknown,
  metrics: BaselineMetrics,
): readonly string[] {
  const kernelFailures: string[] = []
  if (baseFile !== file) {
    kernelFailures.push(`Tier-0 baseline file mismatch for "${id}".`)
  }
  if (metrics.total <= 0) {
    kernelFailures.push(`Tier-0 kernel "${id}" has 0 recorded mutants.`)
  }
  if (metrics.survived > metrics.maxSurvivedCeiling || metrics.survived > 0) {
    kernelFailures.push(`Tier-0 kernel "${id}" has ${metrics.survived} surviving mutant(s).`)
  }
  if (metrics.crashed > metrics.maxCrashedCeiling) {
    kernelFailures.push(
      `Tier-0 kernel "${id}" crashed count ${metrics.crashed} exceeds ceiling ${metrics.maxCrashedCeiling}.`,
    )
  }
  if (metrics.compileError > 0 || metrics.timeout > 0 || metrics.inconclusive > 0) {
    kernelFailures.push(
      `Tier-0 kernel "${id}" has unresolved compileError/timeout/inconclusive verdicts.`,
    )
  }
  return kernelFailures
}

function evaluateTier0Kernel(
  rawKernel: unknown,
  baselineById: ReadonlyMap<string, Record<string, unknown>>,
  seenIds: Set<string>,
  failures: string[],
): Tier0KernelEntry | undefined {
  if (!isRecord(rawKernel)) {
    failures.push('Malformed kernel entry in tier0-manifest.json.')
    return undefined
  }
  const id = asNonEmptyString(rawKernel['id'])
  const file = asNonEmptyString(rawKernel['file'])
  const guarantee = asNonEmptyString(rawKernel['guarantee']) ?? 'unspecified'
  if (id === undefined || file === undefined) {
    failures.push('Tier-0 manifest kernel missing id or file.')
    return undefined
  }
  seenIds.add(id)
  const base = baselineById.get(id)
  if (base === undefined) {
    failures.push(`Tier-0 kernel "${id}" is missing from ratchet-baseline.json.`)
    return {
      id,
      file,
      guarantee,
      total: 0,
      killed: 0,
      crashed: 0,
      survived: 0,
      killedPct: 0,
      caughtPct: 0,
      maxSurvivedCeiling: 0,
      maxCrashedCeiling: 0,
      status: 'failed',
    }
  }
  const metrics = readBaselineMetrics(base)
  const kernelFailures = checkBaselineKernelFailures(id, file, base['file'], metrics)
  failures.push(...kernelFailures)
  return {
    id,
    file,
    guarantee,
    total: metrics.total,
    killed: metrics.killed,
    crashed: metrics.crashed,
    survived: metrics.survived,
    killedPct: roundPct(metrics.killed, metrics.total),
    caughtPct: roundPct(metrics.killed + metrics.crashed, metrics.total),
    maxSurvivedCeiling: metrics.maxSurvivedCeiling,
    maxCrashedCeiling: metrics.maxCrashedCeiling,
    status: kernelFailures.length === 0 ? 'passed' : 'failed',
  }
}

function indexBaselineById(
  baselineKernels: readonly unknown[],
): ReadonlyMap<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>()
  for (const entry of baselineKernels) {
    if (!isRecord(entry)) {
      continue
    }
    const id = asNonEmptyString(entry['id'])
    if (id !== undefined) {
      map.set(id, entry)
    }
  }
  return map
}

function readTier0Z3Status(root: string): {
  readonly z3Status: 'retired' | 'present'
  readonly z3Note: string
} {
  const z3Exists = existsSync(join(root, 'docs', 'verifiability', 'z3-proofs.json'))
  if (z3Exists) {
    return {
      z3Status: 'present',
      z3Note: 'Z3 proof ledger present at docs/verifiability/z3-proofs.json.',
    }
  }
  return {
    z3Status: 'retired',
    z3Note:
      'Finite-table Z3 wrapper retired in R6.1; replaced by exhaustive decision tables, fast-check properties, and Tier-0 AST mutation.',
  }
}

function evaluateTier0KernelsList(
  manifestKernels: readonly unknown[],
  baselineKernels: readonly unknown[],
  failures: string[],
): readonly Tier0KernelEntry[] {
  const baselineById = indexBaselineById(baselineKernels)
  const seenIds = new Set<string>()
  const kernels: Tier0KernelEntry[] = []
  for (const rawKernel of manifestKernels) {
    const evaluated = evaluateTier0Kernel(rawKernel, baselineById, seenIds, failures)
    if (evaluated !== undefined) {
      kernels.push(evaluated)
    }
  }
  for (const id of baselineById.keys()) {
    if (!seenIds.has(id)) {
      failures.push(`Stale Tier-0 baseline entry "${id}" is not in tier0-manifest.json.`)
    }
  }
  return kernels.toSorted((a, b) => compareCodePoints(a.id, b.id))
}

interface LoadedTier0Docs {
  readonly operatorVersion: string
  readonly manifestKernels: readonly unknown[]
  readonly baselineKernels: readonly unknown[]
}

function readTier0Documents(root: string, failures: string[]): LoadedTier0Docs | undefined {
  const manifestLoaded = readJsonChecked(
    join(root, 'docs', 'verifiability', 'tier0-manifest.json'),
    'Tier-0 manifest',
    failures,
  )
  const baselineLoaded = readJsonChecked(
    join(root, 'docs', 'verifiability', 'ratchet-baseline.json'),
    'Tier-0 ratchet baseline',
    failures,
  )
  if (!isRecord(manifestLoaded.value) || !isRecord(baselineLoaded.value)) {
    failures.push('Tier-0 manifest or ratchet baseline is not a JSON object.')
    return undefined
  }
  const manifestKernels = manifestLoaded.value['kernels']
  const baselineKernels = baselineLoaded.value['kernels']
  const operatorVersion = asNonEmptyString(manifestLoaded.value['operatorVersion']) ?? 'unknown'
  if (!Array.isArray(manifestKernels) || !Array.isArray(baselineKernels)) {
    failures.push('Tier-0 manifest or ratchet baseline is missing a kernels array.')
    return undefined
  }
  if (baselineLoaded.value['operatorVersion'] !== operatorVersion) {
    failures.push(
      `Tier-0 baseline operatorVersion "${String(baselineLoaded.value['operatorVersion'])}" does not match manifest "${operatorVersion}".`,
    )
  }
  return { operatorVersion, manifestKernels, baselineKernels }
}

export function collectTier0Section(options: CollectorOptions): Tier0Section {
  const failures: string[] = []
  const { z3Status, z3Note } = readTier0Z3Status(options.root)
  const docs = readTier0Documents(options.root, failures)
  if (docs === undefined) {
    return {
      status: 'failed',
      operatorVersion: 'unknown',
      floor: '100% caught / 0 survived',
      z3Status,
      z3Note,
      kernelCount: 0,
      totalMutants: 0,
      killed: 0,
      crashed: 0,
      survived: 0,
      killedPct: 0,
      caughtPct: 0,
      kernels: [],
      failures,
    }
  }
  const kernels = evaluateTier0KernelsList(docs.manifestKernels, docs.baselineKernels, failures)
  const totalMutants = kernels.reduce((sum, k) => sum + k.total, 0)
  const killed = kernels.reduce((sum, k) => sum + k.killed, 0)
  const crashed = kernels.reduce((sum, k) => sum + k.crashed, 0)
  const survived = kernels.reduce((sum, k) => sum + k.survived, 0)
  return {
    status: failures.length > 0 ? 'failed' : 'passed',
    operatorVersion: docs.operatorVersion,
    floor: '100% caught / 0 survived',
    z3Status,
    z3Note,
    kernelCount: kernels.length,
    totalMutants,
    killed,
    crashed,
    survived,
    killedPct: roundPct(killed, totalMutants),
    caughtPct: roundPct(killed + crashed, totalMutants),
    kernels,
    failures,
  }
}

function countEvidenceChecks(evidence: unknown): number {
  if (!isRecord(evidence)) {
    return 0
  }
  const fields = [
    'tests',
    'steps',
    'matrixCells',
    'journeys',
    'inventoryWitnesses',
    'tier0Kernels',
  ] as const
  let count = 0
  for (const field of fields) {
    const list = evidence[field]
    if (Array.isArray(list)) {
      count += list.length
    }
  }
  return count
}

function appendGuaranteeEntry(
  raw: unknown,
  declaredById: ReadonlyMap<string, DeclaredItem>,
  entries: GuaranteeEntrySummary[],
  openGaps: GuaranteeGapItem[],
): void {
  if (!isRecord(raw)) {
    return
  }
  const id = asNonEmptyString(raw['id'])
  if (id === undefined) {
    return
  }
  const decl = declaredById.get(id)
  const kind: DeclaredItemKind = decl?.kind ?? 'guarantee'
  const title = decl?.title ?? asNonEmptyString(raw['title']) ?? id
  const gaps = Array.isArray(raw['gaps']) ? raw['gaps'] : []
  for (const gap of gaps) {
    const reason = isRecord(gap) ? asNonEmptyString(gap['reason']) : undefined
    if (reason !== undefined) {
      openGaps.push({ id, title, reason })
    }
  }
  entries.push({
    id,
    kind,
    title,
    checkCount: countEvidenceChecks(raw['evidence']),
    gapCount: gaps.length,
  })
}

function extractGuaranteeEntries(
  loadedValue: unknown,
  declaredById: ReadonlyMap<string, DeclaredItem>,
): {
  readonly entries: readonly GuaranteeEntrySummary[]
  readonly openGaps: readonly GuaranteeGapItem[]
} {
  const entries: GuaranteeEntrySummary[] = []
  const openGaps: GuaranteeGapItem[] = []
  if (!isRecord(loadedValue) || !Array.isArray(loadedValue['entries'])) {
    return { entries, openGaps }
  }
  for (const raw of loadedValue['entries']) {
    appendGuaranteeEntry(raw, declaredById, entries, openGaps)
  }
  return {
    entries: entries.toSorted((a, b) => compareCodePoints(a.id, b.id)),
    openGaps: openGaps.toSorted((a, b) =>
      compareCodePoints(`${a.id}::${a.reason}`, `${b.id}::${b.reason}`),
    ),
  }
}

export function collectGuaranteesSection(options: CollectorOptions): GuaranteesSection {
  const summary =
    options.validStepIds === undefined
      ? runGuaranteeEvidence(options.root)
      : runGuaranteeEvidence(options.root, { validStepIds: options.validStepIds })
  const guaranteesPath = join(options.root, GUARANTEES_PATH)
  const declared = existsSync(guaranteesPath)
    ? parseGuaranteeDeclarations(readFileSync(guaranteesPath, 'utf8'))
    : []
  const declaredById = new Map(declared.map((item) => [item.id, item]))
  const loadFailures: string[] = []
  const loaded = readJsonChecked(
    join(options.root, GUARANTEE_EVIDENCE_PATH),
    'guarantee evidence map',
    loadFailures,
    false,
  )
  const { entries, openGaps } = extractGuaranteeEntries(loaded.value, declaredById)
  const failures = [...summary.failures, ...loadFailures]
  return {
    status: failures.length > 0 ? 'failed' : 'passed',
    guaranteesCount: summary.guarantees,
    rulesCount: summary.rules,
    packagePromisesCount: declared.filter((item) => item.kind === 'package').length,
    totalChecks: summary.checks,
    totalGaps: summary.gaps,
    entries,
    openGaps,
    failures,
  }
}

export function collectProvenanceSection(options: CollectorOptions): ProvenanceSection {
  const failures: string[] = []
  const behaviors = (options.worldBehaviors ?? listWorldBehaviors()).toSorted((a, b) =>
    compareCodePoints(a.id, b.id),
  )
  let documented = 0
  let recorded = 0
  const assumptions: WorldAssumptionEntry[] = []
  for (const behavior of behaviors) {
    const prov: string = behavior.provenance
    if (prov === 'documented') {
      documented += 1
    } else if (prov.startsWith('recorded:')) {
      const fixtureRel = prov.slice('recorded:'.length).trim()
      if (fixtureRel === '' || !existsSync(resolve(options.root, fixtureRel))) {
        failures.push(
          `World behavior "${behavior.id}" references missing recorded fixture "${fixtureRel}".`,
        )
      }
      recorded += 1
    } else if (prov === 'assumed' || prov === 'inferred') {
      assumptions.push({
        id: behavior.id,
        provenance: prov,
        description: behavior.description,
      })
    } else {
      failures.push(`World behavior "${behavior.id}" has unrecognized provenance "${prov}".`)
    }
  }
  return {
    status: failures.length > 0 ? 'failed' : 'passed',
    total: behaviors.length,
    documented,
    recorded,
    assumed: assumptions.length,
    assumptions,
    failures,
  }
}

export function collectJdeDriftSection(options: CollectorOptions): JdeDriftSection {
  const result = auditCapturedFixtures(join(options.root, 'fixtures', 'jde'))
  return {
    status: result.failures.length === 0 ? 'passed' : 'failed',
    checked: result.checked,
    failures: result.failures,
  }
}

export function collectLiveLanes(
  options: CollectorOptions,
  failures: string[] = [],
): readonly LiveLaneEntry[] {
  if (options.lane === 'hermetic') {
    return LIVE_LANE_SPECS.map((spec) => ({
      id: spec.id,
      label: spec.label,
      status: 'not-run-in-hermetic-lane' as const,
      note: 'External rondo-qa lane; hermetic verification never claims live-target coverage.',
    }))
  }
  const loaded = readJsonChecked(
    join(options.cacheDir, 'live-lane-results.json'),
    'live lane results',
    failures,
    false,
  )
  const record =
    isRecord(loaded.value) && isRecord(loaded.value['lanes']) ? loaded.value['lanes'] : {}
  return LIVE_LANE_SPECS.map((spec) => {
    const entry = record[spec.id]
    if (!isRecord(entry)) {
      return {
        id: spec.id,
        label: spec.label,
        status: 'not-run' as const,
        note: 'No live-lane result recorded in .verifiability-cache/live-lane-results.json.',
      }
    }
    const rawStatus = asNonEmptyString(entry['status'])
    const status: LiveLaneStatus =
      rawStatus === 'passed' || rawStatus === 'failed' ? rawStatus : 'not-run'
    const note = asNonEmptyString(entry['note']) ?? `Recorded live-lane status: ${status}.`
    return { id: spec.id, label: spec.label, status, note }
  })
}
