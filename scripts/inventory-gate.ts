import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { deriveFeatureInventory, type FeatureInventory } from '../e2e/inventory/derive.ts'

// R8 P2 feature-coverage gate. It derives the inventory from product code, requires every item
// to map to a passing black-box witness (positive + negative control) unless it is on the
// shrinking pending ratchet, and fails when a witness references a removed item.

export type WitnessRunner = 'playwright' | 'vitest'

export interface WitnessTestRef {
  readonly runner: WitnessRunner
  readonly file: string
  readonly title: string
}

export interface WitnessDeclaration {
  readonly id: string
  readonly items: readonly string[]
  readonly positive: WitnessTestRef
  readonly negativeControl: WitnessTestRef
}

export interface WitnessResults {
  readonly results: readonly {
    readonly runner: WitnessRunner
    readonly file: string
    readonly title: string
    readonly status: string
  }[]
}

export interface PendingFile {
  readonly items: Readonly<Record<string, string>>
}

export interface RatchetFile {
  readonly baselineInventory: readonly string[]
  readonly baselinePending: readonly string[]
}

export interface GateInputs {
  readonly inventory: FeatureInventory
  readonly witnesses: readonly WitnessDeclaration[]
  readonly pending: PendingFile
  readonly ratchet: RatchetFile
  readonly results: WitnessResults
}

function resultKey(runner: WitnessRunner, file: string, title: string): string {
  return `${runner}::${file}::${title}`
}

function validReason(reason: unknown): reason is string {
  return typeof reason === 'string' && reason.trim() !== ''
}

function validatePending(
  pending: PendingFile,
  ratchet: RatchetFile,
  itemIds: ReadonlySet<string>,
  failures: string[],
): void {
  const baselineInventory = new Set(ratchet.baselineInventory)
  const baselinePending = new Set(ratchet.baselinePending)
  for (const [id, reason] of Object.entries(pending.items)) {
    if (!validReason(reason)) {
      failures.push(`Pending item "${id}" must carry a non-empty reason.`)
    }
    if (!itemIds.has(id)) {
      failures.push(`Pending entry references removed inventory item "${id}".`)
    }
    if (baselineInventory.has(id) && !baselinePending.has(id)) {
      failures.push(
        `Pending ratchet violation: inventory item "${id}" already existed at baseline and cannot be added to pending.`,
      )
    }
  }
}

function validateWitnessItems(
  witnesses: readonly WitnessDeclaration[],
  itemIds: ReadonlySet<string>,
  failures: string[],
): void {
  const seenWitnessIds = new Set<string>()
  for (const witness of witnesses) {
    if (seenWitnessIds.has(witness.id)) {
      failures.push(`Duplicate witness id "${witness.id}".`)
    }
    seenWitnessIds.add(witness.id)
    if (witness.items.length === 0) {
      failures.push(`Witness "${witness.id}" maps no inventory items.`)
    }
    for (const item of witness.items) {
      if (!itemIds.has(item)) {
        failures.push(`Witness "${witness.id}" references removed inventory item "${item}".`)
      }
    }
  }
}

interface EvaluatedWitness {
  readonly covered: readonly string[]
  readonly failures: readonly string[]
}

function evaluateWitness(
  witness: WitnessDeclaration,
  passed: ReadonlySet<string>,
  itemIds: ReadonlySet<string>,
): EvaluatedWitness {
  const failures: string[] = []
  const positiveKey = resultKey(
    witness.positive.runner,
    witness.positive.file,
    witness.positive.title,
  )
  const negativeKey = resultKey(
    witness.negativeControl.runner,
    witness.negativeControl.file,
    witness.negativeControl.title,
  )
  const missing = witness.items.filter((item) => !itemIds.has(item))
  for (const item of missing) {
    failures.push(`Witness "${witness.id}" references removed inventory item "${item}".`)
  }
  if (!passed.has(positiveKey)) {
    failures.push(
      `Witness "${witness.id}" did not pass (${witness.positive.file} :: ${witness.positive.title}).`,
    )
  }
  if (!passed.has(negativeKey)) {
    failures.push(
      `Witness "${witness.id}" negative control did not pass (${witness.negativeControl.file} :: ${witness.negativeControl.title}).`,
    )
  }
  const covered = failures.length === 0 ? witness.items.filter((item) => itemIds.has(item)) : []
  return { covered, failures }
}

export function evaluateInventoryGate(inputs: GateInputs): readonly string[] {
  const failures: string[] = []
  const itemIds = new Set(inputs.inventory.items.map((item) => item.id))
  validatePending(inputs.pending, inputs.ratchet, itemIds, failures)
  validateWitnessItems(inputs.witnesses, itemIds, failures)
  const passed = new Set(
    inputs.results.results
      .filter((result) => result.status === 'passed')
      .map((result) => resultKey(result.runner, result.file, result.title)),
  )
  const covered = new Set<string>()
  for (const witness of inputs.witnesses) {
    const evaluated = evaluateWitness(witness, passed, itemIds)
    failures.push(...evaluated.failures)
    for (const item of evaluated.covered) {
      covered.add(item)
    }
  }
  for (const item of inputs.inventory.items) {
    if (Object.hasOwn(inputs.pending.items, item.id)) {
      continue
    }
    if (!covered.has(item.id)) {
      failures.push(
        `Inventory item "${item.id}" (${item.category}) has no passing black-box witness.`,
      )
    }
  }
  return failures
}

function parseJsonFile<T>(path: string, label: string): T {
  if (!existsSync(path)) {
    throw new Error(`Missing ${label}: ${path}`)
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch (error: unknown) {
    throw new Error(`Invalid JSON in ${label} (${path}): ${String(error)}`)
  }
}

function readWitnesses(root: string): readonly WitnessDeclaration[] {
  const file = parseJsonFile<unknown>(
    join(root, 'e2e', 'inventory', 'witnesses.json'),
    'witness registry',
  )
  if (typeof file !== 'object' || file === null) {
    throw new Error('witnesses.json must contain an object with a "witnesses" array.')
  }
  const witnesses = (file as { readonly witnesses?: unknown }).witnesses
  if (!Array.isArray(witnesses)) {
    throw new Error('witnesses.json must contain a "witnesses" array.')
  }
  return (file as { readonly witnesses: readonly WitnessDeclaration[] }).witnesses
}

function writeInventorySnapshot(root: string, inventory: FeatureInventory): void {
  const path = join(root, 'e2e', 'inventory', 'inventory.json')
  const snapshot = parseJsonFile<{ readonly items: readonly { readonly id: string }[] }>(
    path,
    'inventory snapshot',
  )
  const derivedIds = inventory.items.map((item) => item.id)
  const snapshotIds = snapshot.items.map((item) => item.id)
  if (derivedIds.join('\n') !== snapshotIds.join('\n')) {
    throw new Error(
      'e2e/inventory/inventory.json is stale. Run `node scripts/derive-inventory.ts`.',
    )
  }
}

function runVitestWitnesses(
  root: string,
  witnesses: readonly WitnessDeclaration[],
): WitnessResults['results'] {
  const files = [
    ...new Set(
      witnesses
        .flatMap((witness) => [witness.positive, witness.negativeControl])
        .filter((ref) => ref.runner === 'vitest')
        .map((ref) => ref.file),
    ),
  ].toSorted()
  if (files.length === 0) {
    return []
  }
  const cache = join(root, '.verifiability-cache')
  mkdirSync(cache, { recursive: true })
  const outputFile = join(cache, 'inventory-witness-vitest.json')
  rmSync(outputFile, { force: true })
  const vp = join(root, 'node_modules', 'vite-plus', 'bin', 'vp')
  const run = spawnSync(
    process.execPath,
    [vp, 'test', 'run', ...files, '--reporter=json', `--outputFile=${outputFile}`],
    { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } },
  )
  if (run.status !== 0) {
    const detail = `${run.stdout ?? ''}\n${run.stderr ?? ''}`
      .trim()
      .split('\n')
      .slice(-20)
      .join('\n')
    throw new Error(`Inventory witness tests failed (${files.join(', ')}):\n${detail}`)
  }
  const report = parseJsonFile<{
    readonly testResults: readonly {
      readonly name: string
      readonly assertionResults: readonly { readonly title: string; readonly status: string }[]
    }[]
  }>(outputFile, 'vitest witness report')
  const results: WitnessResults['results'][number][] = []
  for (const fileResult of report.testResults) {
    const normalized = relative(root, fileResult.name).replaceAll('\\', '/')
    for (const assertion of fileResult.assertionResults) {
      results.push({
        runner: 'vitest',
        file: normalized,
        title: assertion.title,
        status: assertion.status,
      })
    }
  }
  return results
}

function readPlaywrightResults(root: string): WitnessResults['results'] {
  const path = join(root, '.verifiability-cache', 'e2e-witness-results.json')
  if (!existsSync(path)) {
    return []
  }
  const parsed = parseJsonFile<{
    readonly results: readonly {
      readonly file: string
      readonly title: string
      readonly status: string
    }[]
  }>(path, 'Playwright witness report')
  return parsed.results.map((entry) => ({ ...entry, runner: 'playwright' as const }))
}

export function runInventoryGate(root = resolve(import.meta.dirname, '..')): readonly string[] {
  const inventory = deriveFeatureInventory(root)
  writeInventorySnapshot(root, inventory)
  const witnesses = readWitnesses(root)
  const pending = parseJsonFile<PendingFile>(
    join(root, 'e2e', 'inventory', 'pending.json'),
    'pending ratchet',
  )
  const ratchet = parseJsonFile<RatchetFile>(
    join(root, 'e2e', 'inventory', 'ratchet.json'),
    'ratchet baseline',
  )
  const vitestResults = runVitestWitnesses(root, witnesses)
  const playwrightResults = readPlaywrightResults(root)
  const failures = evaluateInventoryGate({
    inventory,
    witnesses,
    pending,
    ratchet,
    results: { results: [...playwrightResults, ...vitestResults] },
  })
  return failures
}

function printSummary(root: string, failures: readonly string[]): void {
  const inventory = deriveFeatureInventory(root)
  const pending = parseJsonFile<PendingFile>(
    join(root, 'e2e', 'inventory', 'pending.json'),
    'pending ratchet',
  )
  const pendingCount = Object.keys(pending.items).length
  const pendingIds = new Set(Object.keys(pending.items))
  const witnessed = inventory.items.filter((item) => !pendingIds.has(item.id)).length
  const file = join(root, '.verifiability-cache', 'inventory-gate.json')
  mkdirSync(join(root, '.verifiability-cache'), { recursive: true })
  const report = {
    generatedAt: new Date().toISOString(),
    total: inventory.items.length,
    witnessed: failures.length === 0 ? witnessed : 0,
    pending: pendingCount,
    failures,
  }
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`)
  if (failures.length === 0) {
    process.stdout.write(
      `ok  feature inventory coverage: ${inventory.items.length} items, ${witnessed} witnessed, ${pendingCount} pending ratchet\n`,
    )
    return
  }
  for (const failure of failures) {
    process.stderr.write(`FAIL ${failure}\n`)
  }
  process.exitCode = 1
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  const root = resolve(import.meta.dirname, '..')
  const failures = runInventoryGate(root)
  printSummary(root, failures)
}
