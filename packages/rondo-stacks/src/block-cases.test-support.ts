import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { STACK_BLOCK_KINDS, validateStackBlock } from './core.ts'
import type { ApprovalPolicySpec, StackBlock, StackSpec } from './spec.ts'

export interface BlockCaseExpected {
  readonly mustAppear: readonly string[]
  readonly mustNotAppear: readonly string[]
}

export interface BlockCase {
  readonly id: string
  readonly kind: StackBlock['kind']
  readonly block: StackBlock
  readonly state: Readonly<Record<string, unknown>>
  readonly expected: BlockCaseExpected
}

export interface RawBlockCaseFile {
  readonly fileName: string
  readonly raw: string
}

const BLOCK_CASE_DIR = resolve(import.meta.dirname, 'block-cases')
const CASE_KEYS = new Set(['id', 'kind', 'block', 'state', 'expected'])
const EXPECTED_KEYS = new Set(['mustAppear', 'mustNotAppear'])

export const CONFORMANCE_USER = {
  userId: 'CASE_OP',
  environment: 'JDV920',
} as const

export const CONFORMANCE_ROLES: readonly string[] = ['MANAGER']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function checkUnexpectedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
  errors: string[],
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      errors.push(`${label} has unexpected field "${key}".`)
    }
  }
}

function checkStringList(
  value: unknown,
  label: string,
  errors: string[],
  requireNonEmpty: boolean,
): void {
  if (!Array.isArray(value)) {
    errors.push(`${label} must be an array of strings.`)
    return
  }
  if (requireNonEmpty && value.length === 0) {
    errors.push(`${label} must list at least one string.`)
  }
  value.forEach((entry, index) => {
    if (typeof entry !== 'string' || entry.trim() === '') {
      errors.push(`${label}[${index}] must be a non-empty string.`)
    }
  })
}

function validateExpected(raw: unknown, errors: string[]): void {
  if (!isRecord(raw)) {
    errors.push('expected must be an object.')
    return
  }
  checkUnexpectedKeys(raw, EXPECTED_KEYS, 'expected', errors)
  checkStringList(raw['mustAppear'], 'expected.mustAppear', errors, true)
  checkStringList(raw['mustNotAppear'], 'expected.mustNotAppear', errors, true)
}

function validateCaseIdentity(
  raw: Record<string, unknown>,
  fileName: string,
  errors: string[],
): void {
  const id = raw['id']
  const kind = raw['kind']
  const block = raw['block']
  if (typeof id !== 'string' || id.trim() === '') {
    errors.push('id must be a non-empty string.')
  } else if (fileName !== `${id}.json`) {
    errors.push(`orphan case id "${id}": file must be named "${id}.json" (found "${fileName}").`)
  }
  if (typeof kind !== 'string' || !STACK_BLOCK_KINDS.includes(kind as StackBlock['kind'])) {
    errors.push(`orphan case kind "${String(kind)}" is not a StackBlock kind.`)
    return
  }
  if (!isRecord(block)) {
    errors.push('block must be an object.')
    return
  }
  if (block['kind'] !== kind) {
    errors.push(`case kind "${kind}" does not match block.kind "${String(block['kind'])}".`)
  }
  for (const error of validateStackBlock(block)) {
    errors.push(`block: ${error}`)
  }
}

/** Validates one handwritten JSON case object against the shared StackBlock schema. */
export function validateBlockCase(raw: unknown, fileName: string): readonly string[] {
  if (!isRecord(raw)) {
    return [`${fileName}: case must be a JSON object.`]
  }
  const errors: string[] = []
  checkUnexpectedKeys(raw, CASE_KEYS, 'case', errors)
  validateCaseIdentity(raw, fileName, errors)
  if (!isRecord(raw['state'])) {
    errors.push('state must be an object.')
  }
  validateExpected(raw['expected'], errors)
  return errors
}

function parseCaseEntry(
  file: RawBlockCaseFile,
  seenIds: Set<string>,
  errors: string[],
): BlockCase | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(file.raw)
  } catch {
    errors.push(`${file.fileName}: invalid JSON.`)
    return undefined
  }
  const validation = validateBlockCase(parsed, file.fileName)
  if (validation.length > 0) {
    errors.push(...validation.map((error) => `${file.fileName}: ${error}`))
    return undefined
  }
  const entry = parsed as BlockCase
  if (seenIds.has(entry.id)) {
    errors.push(`${file.fileName}: duplicate case id "${entry.id}".`)
  }
  seenIds.add(entry.id)
  return entry
}

function collectCaseFiles(
  files: readonly RawBlockCaseFile[],
  kinds: readonly string[],
): { readonly cases: readonly BlockCase[]; readonly errors: readonly string[] } {
  const errors: string[] = []
  const cases: BlockCase[] = []
  const seenIds = new Set<string>()
  for (const file of files) {
    const entry = parseCaseEntry(file, seenIds, errors)
    if (entry === undefined) {
      continue
    }
    if (!kinds.includes(entry.kind)) {
      errors.push(`${file.fileName}: orphan case id "${entry.id}" has kind "${entry.kind}".`)
      continue
    }
    cases.push(entry)
  }
  for (const kind of kinds) {
    if (!cases.some((entry) => entry.kind === kind)) {
      errors.push(`missing block case for kind "${kind}".`)
    }
  }
  return { cases, errors }
}

/** Returns every corpus problem: malformed JSON/cases, duplicates, orphan kinds and missing kinds. */
export function blockCaseErrors(
  files: readonly RawBlockCaseFile[],
  kinds: readonly string[] = STACK_BLOCK_KINDS,
): readonly string[] {
  return collectCaseFiles(files, kinds).errors
}

/** Reads every `*.json` file under `block-cases/`, sorted by filename. */
export function readRawBlockCaseFiles(directory = BLOCK_CASE_DIR): readonly RawBlockCaseFile[] {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .toSorted()
    .map((fileName) => ({ fileName, raw: readFileSync(resolve(directory, fileName), 'utf8') }))
}

/** Loads and validates all block conformance cases, failing loudly on any inventory problem. */
export function loadBlockCases(directory = BLOCK_CASE_DIR): readonly BlockCase[] {
  const result = collectCaseFiles(readRawBlockCaseFiles(directory), STACK_BLOCK_KINDS)
  if (result.errors.length > 0) {
    throw new Error(`Invalid block cases:\n${result.errors.join('\n')}`)
  }
  return result.cases
}

/** Loads all cases, or only one kind's cases when `pnpm block <kind>` sets its env filter. */
export function loadBlockCasesForKind(kind?: string): readonly BlockCase[] {
  const cases = loadBlockCases()
  if (kind === undefined || kind === '') {
    return cases
  }
  return cases.filter((entry) => entry.kind === kind)
}

/** Returns human-readable failures for one case's expected visible output. */
export function checkBlockCaseOutput(kase: BlockCase, output: string): readonly string[] {
  const failures: string[] = []
  for (const text of kase.expected.mustAppear) {
    if (!output.includes(text)) {
      failures.push(`${kase.id}: missing required text "${text}"`)
    }
  }
  for (const text of kase.expected.mustNotAppear) {
    if (output.includes(text)) {
      failures.push(`${kase.id}: unexpected text "${text}"`)
    }
  }
  return failures
}

/** Approval policy needed by the decisionBar conformance case on both runtimes. */
export function approvalsForCase(block: StackBlock): StackSpec['approvals'] | undefined {
  if (block.kind !== 'decisionBar') {
    return undefined
  }
  const policy: ApprovalPolicySpec = {
    label: 'Order release approval',
    amountExpr: { $state: 'amount' },
    tiers: [{ id: 'manager', label: 'Manager', role: 'MANAGER', maxAmount: 5000 }],
    approveBinding: 'approveOrder',
    rejectBinding: 'rejectOrder',
    approveInputs: {},
    rejectInputs: {},
  }
  return { [block.policyId]: policy }
}
