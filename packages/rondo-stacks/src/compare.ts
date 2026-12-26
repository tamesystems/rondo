import type { MutationCheckpoint } from './bulk-recovery.ts'
import { buildRowIdentityKey, canonicalKeyScalar } from './identity-key.ts'
import type { CompareFieldExpectation, ReconcileMatchSpec } from './spec.ts'
import { formatDisplayValue, parseDecimal } from './values.ts'

// Unified pure `compare` engine (Wave 2.2):
// 1. Pre-submit freshness verification (`evaluateFreshnessCheck`): compares staged rows against
//    complete fresh JD Edwards rows, halting as `not-sent` on drift or truncated (`moreRecords`) reads.
// 2. Post-unknown read-back evidence (`evaluateReconcileEvidence`): compares frozen attempted inputs
//    (+ optional pre-write baseline delta) against complete fresh JDE rows to produce
//    `'confirmed' | 'absent' | 'ambiguous'` evidence. Strictly evidence-only — never auto-replays.

export interface CompareRowDiff {
  readonly key: string
  readonly kind: 'missing' | 'mismatch' | 'duplicate' | 'invalid-key' | 'truncated'
  readonly field?: string | undefined
  readonly expected?: unknown
  readonly actual?: unknown
  readonly message: string
}

export interface CompareRowsOptions {
  readonly keys: readonly string[]
  readonly expect?: readonly CompareFieldExpectation[] | undefined
  readonly baselineRows?: readonly Readonly<Record<string, unknown>>[] | undefined
  readonly truncated?: boolean | undefined
}

export interface CompareRowsResult {
  readonly status: 'fresh' | 'drifted' | 'inconclusive'
  readonly matchedCount: number
  readonly unchangedBaselineCount: number
  readonly totalExpected: number
  readonly truncated: boolean
  readonly diffs: readonly CompareRowDiff[]
  readonly summary: string
}

export type ReconcileEvidenceVerdict = 'confirmed' | 'absent' | 'ambiguous'

export interface ReconcileEvidenceResult {
  readonly verdict: ReconcileEvidenceVerdict
  readonly matchedCount: number
  readonly totalAttempted: number
  readonly truncated: boolean
  readonly diffs: readonly CompareRowDiff[]
  readonly summary: string
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasGridSummaryMismatch(value: Record<string, unknown>): boolean {
  const summary = value['summary']
  const rowset = value['rowset']
  if (!isPlainRecord(summary) || !Array.isArray(rowset)) {
    return false
  }
  const reported = summary['records']
  return typeof reported === 'number' && Number.isFinite(reported) && reported > rowset.length
}

function scanTruncatedFlag(value: unknown, depth: number): boolean {
  if (depth > 6) {
    return false
  }
  if (Array.isArray(value)) {
    return value.some((entry) => scanTruncatedFlag(entry, depth + 1))
  }
  if (!isPlainRecord(value)) {
    return false
  }
  if (
    value['moreRecords'] === true ||
    value['hasMoreRecords'] === true ||
    value['truncated'] === true ||
    hasGridSummaryMismatch(value)
  ) {
    return true
  }
  if (typeof value['nextPageLink'] === 'string' && value['nextPageLink'].trim() !== '') {
    return true
  }
  for (const nested of Object.values(value)) {
    if (scanTruncatedFlag(nested, depth + 1)) {
      return true
    }
  }
  return false
}

/**
 * Returns true when an AIS reply indicates pagination truncation (`moreRecords: true` or `nextPageLink`).
 * Truncated reads MUST be treated as inconclusive/ambiguous — never as proof of absence or freshness.
 */
export function isTruncatedJdeReply(reply: unknown): boolean {
  return scanTruncatedFlag(reply, 0)
}

function normalizeStringValue(value: unknown): string {
  return formatDisplayValue(value).trim()
}

const LEADING_ZERO_CODE_RE = /^0\d+$/

function valuesEqual(actual: unknown, expected: unknown, tolerance: number): boolean {
  const actualNum = parseDecimal(actual)
  const expectedNum = parseDecimal(expected)
  if (actualNum.kind === 'number' && expectedNum.kind === 'number') {
    if (tolerance > 0) {
      return Math.abs(actualNum.value - expectedNum.value) <= tolerance
    }
    // Preserve leading-zero distinction when comparing string codes like '001' vs '1'.
    if (
      typeof actual === 'string' &&
      typeof expected === 'string' &&
      (LEADING_ZERO_CODE_RE.test(actual.trim()) || LEADING_ZERO_CODE_RE.test(expected.trim()))
    ) {
      return actual.trim() === expected.trim()
    }
    return Math.abs(actualNum.value - expectedNum.value) <= 1e-9
  }
  const left = canonicalKeyScalar(actual, { allowBlank: true })
  const right = canonicalKeyScalar(expected, { allowBlank: true })
  return left !== undefined && left === right
}

function evaluateDeltaExpectation(
  exp: CompareFieldExpectation,
  mode: 'delta' | 'decreasedBy',
  freshValue: number,
  stagedValue: number,
  baselineRow: Readonly<Record<string, unknown>> | undefined,
  tol: number,
): {
  readonly ok: boolean
  readonly expected: unknown
  readonly actual: unknown
  readonly detail: string
} {
  const baseNum = parseDecimal(baselineRow?.[exp.field])
  if (baseNum.kind !== 'number') {
    return {
      ok: false,
      expected: stagedValue,
      actual: freshValue,
      detail: `${exp.field} has no numeric pre-write baseline for "${mode}" check`,
    }
  }
  const actualDelta =
    mode === 'decreasedBy' ? baseNum.value - freshValue : freshValue - baseNum.value
  const ok = Math.abs(actualDelta - stagedValue) <= Math.max(tol, 1e-9)
  const sign = mode === 'decreasedBy' ? '-' : '+'
  return {
    ok,
    expected: stagedValue,
    actual: actualDelta,
    detail: `${exp.field} delta was ${actualDelta} (baseline ${baseNum.value} -> live ${freshValue}, expected ${sign}${stagedValue})`,
  }
}

function evaluateFieldExpectation(
  exp: CompareFieldExpectation,
  stagedRow: Readonly<Record<string, unknown>>,
  freshRow: Readonly<Record<string, unknown>>,
  baselineRow: Readonly<Record<string, unknown>> | undefined,
): {
  readonly ok: boolean
  readonly expected: unknown
  readonly actual: unknown
  readonly detail: string
} {
  const stagedField = exp.stagedField?.trim() || exp.field
  const stagedVal = stagedRow[stagedField]
  const freshVal = freshRow[exp.field]
  const mode = exp.mode ?? 'eq'
  const tol = Math.max(0, exp.tolerance ?? 0)

  if (mode === 'eq') {
    const ok = valuesEqual(freshVal, stagedVal, tol)
    return {
      ok,
      expected: stagedVal,
      actual: freshVal,
      detail: `${exp.field} expected ${normalizeStringValue(stagedVal)}, found ${normalizeStringValue(freshVal)}`,
    }
  }

  const freshNum = parseDecimal(freshVal)
  const stagedNum = parseDecimal(stagedVal)
  if (freshNum.kind !== 'number' || stagedNum.kind !== 'number') {
    return {
      ok: false,
      expected: stagedVal,
      actual: freshVal,
      detail: `${exp.field} requires numeric values for "${mode}" comparison`,
    }
  }

  if (mode === 'lte' || mode === 'gte') {
    const ok =
      mode === 'lte'
        ? freshNum.value <= stagedNum.value + tol
        : freshNum.value >= stagedNum.value - tol
    const op = mode === 'lte' ? '<=' : '>='
    return {
      ok,
      expected: `${op} ${stagedNum.value}`,
      actual: freshNum.value,
      detail: `${exp.field} is ${freshNum.value} (expected ${op} ${stagedNum.value})`,
    }
  }

  return evaluateDeltaExpectation(exp, mode, freshNum.value, stagedNum.value, baselineRow, tol)
}

function indexRowsByIdentity(
  rows: readonly Readonly<Record<string, unknown>>[],
  keys: readonly string[],
): {
  readonly byKey: Map<string, Readonly<Record<string, unknown>>>
  readonly duplicates: string[]
  readonly invalidKeyCount: number
} {
  const byKey = new Map<string, Readonly<Record<string, unknown>>>()
  const duplicates: string[] = []
  let invalidKeyCount = 0
  for (const row of rows) {
    const key = buildRowIdentityKey(row, keys)
    if (key === undefined) {
      invalidKeyCount += 1
      continue
    }
    if (byKey.has(key)) {
      duplicates.push(key)
    } else {
      byKey.set(key, row)
    }
  }
  return { byKey, duplicates, invalidKeyCount }
}

function isRowAtBaseline(
  freshRow: Readonly<Record<string, unknown>>,
  baselineRow: Readonly<Record<string, unknown>> | undefined,
  expectations: readonly CompareFieldExpectation[],
): boolean {
  if (baselineRow === undefined) {
    return false
  }
  let checkedDelta = false
  for (const exp of expectations) {
    if (exp.mode !== 'delta' && exp.mode !== 'decreasedBy') {
      continue
    }
    checkedDelta = true
    const freshNum = parseDecimal(freshRow[exp.field])
    const baseNum = parseDecimal(baselineRow[exp.field])
    if (freshNum.kind !== 'number' || baseNum.kind !== 'number') {
      return false
    }
    if (Math.abs(freshNum.value - baseNum.value) > Math.max(exp.tolerance ?? 0, 1e-9)) {
      return false
    }
  }
  return checkedDelta
}

interface RowBatchAccumulator {
  matchedCount: number
  unchangedBaselineCount: number
  hadInvalidKey: boolean
  readonly diffs: CompareRowDiff[]
}

function compareSingleExpectedRow(
  row: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  expectations: readonly CompareFieldExpectation[],
  freshIndex: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
  baselineIndex: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
  acc: RowBatchAccumulator,
): void {
  const key = buildRowIdentityKey(row, keys)
  if (key === undefined) {
    acc.diffs.push({
      key: '(missing)',
      kind: 'invalid-key',
      message: `Staged row is missing identity key field(s): ${keys.join(', ')}.`,
    })
    acc.hadInvalidKey = true
    return
  }
  const freshRow = freshIndex.get(key)
  if (freshRow === undefined) {
    acc.diffs.push({
      key,
      kind: 'missing',
      message: `Row "${key}" was not found in live JD Edwards data.`,
    })
    return
  }
  const baselineRow = baselineIndex.get(key)
  let rowOk = true
  for (const exp of expectations) {
    const check = evaluateFieldExpectation(exp, row, freshRow, baselineRow)
    if (!check.ok) {
      rowOk = false
      acc.diffs.push({
        key,
        kind: 'mismatch',
        field: exp.field,
        expected: check.expected,
        actual: check.actual,
        message: `Row "${key}": ${check.detail}.`,
      })
    }
  }
  if (rowOk) {
    acc.matchedCount += 1
    return
  }
  if (isRowAtBaseline(freshRow, baselineRow, expectations)) {
    acc.unchangedBaselineCount += 1
  }
}

function makeInconclusiveCompareResult(
  totalExpected: number,
  truncated: boolean,
  diff: CompareRowDiff,
  summary: string,
): CompareRowsResult {
  return {
    status: 'inconclusive',
    matchedCount: 0,
    unchangedBaselineCount: 0,
    totalExpected,
    truncated,
    diffs: [diff],
    summary,
  }
}

function compareRowBatch(
  stagedOrAttempted: readonly Readonly<Record<string, unknown>>[],
  keys: readonly string[],
  expectations: readonly CompareFieldExpectation[],
  freshIndex: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
  baselineIndex: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
): CompareRowsResult {
  const acc: RowBatchAccumulator = {
    matchedCount: 0,
    unchangedBaselineCount: 0,
    hadInvalidKey: false,
    diffs: [],
  }

  for (const row of stagedOrAttempted) {
    compareSingleExpectedRow(row, keys, expectations, freshIndex, baselineIndex, acc)
  }

  if (acc.diffs.length === 0) {
    return {
      status: 'fresh',
      matchedCount: acc.matchedCount,
      unchangedBaselineCount: acc.unchangedBaselineCount,
      totalExpected: stagedOrAttempted.length,
      truncated: false,
      diffs: [],
      summary: `Verified ${acc.matchedCount} of ${stagedOrAttempted.length} row(s) against live JD Edwards data.`,
    }
  }

  return {
    status: acc.hadInvalidKey ? 'inconclusive' : 'drifted',
    matchedCount: acc.matchedCount,
    unchangedBaselineCount: acc.unchangedBaselineCount,
    totalExpected: stagedOrAttempted.length,
    truncated: false,
    diffs: acc.diffs,
    summary:
      acc.diffs[0]?.message ??
      `${acc.diffs.length} difference(s) detected against live JD Edwards.`,
  }
}

/**
 * Compares staged or attempted rows against a fresh JD Edwards rowset using composite identity
 * keys and optional field expectations (`eq`, `lte`, `gte`, `delta`, `decreasedBy`).
 */
export function compareRows(
  stagedOrAttempted: readonly Readonly<Record<string, unknown>>[],
  freshRows: readonly Readonly<Record<string, unknown>>[],
  options: CompareRowsOptions,
): CompareRowsResult {
  const keys = options.keys.map((k) => k.trim()).filter((k) => k !== '')
  if (options.truncated === true) {
    return makeInconclusiveCompareResult(
      stagedOrAttempted.length,
      true,
      {
        key: '*',
        kind: 'truncated',
        message:
          'Live JD Edwards read was truncated (moreRecords=true); result is incomplete and cannot verify freshness or absence.',
      },
      'Live JD Edwards read was truncated (moreRecords=true); cannot safely confirm completeness.',
    )
  }
  if (keys.length === 0) {
    return makeInconclusiveCompareResult(
      stagedOrAttempted.length,
      false,
      {
        key: '*',
        kind: 'invalid-key',
        message: 'Compare requires at least one identity key field.',
      },
      'Compare configuration is missing identity key fields.',
    )
  }

  const freshIndexed = indexRowsByIdentity(freshRows, keys)
  if (freshIndexed.invalidKeyCount > 0) {
    return makeInconclusiveCompareResult(
      stagedOrAttempted.length,
      false,
      {
        key: '*',
        kind: 'invalid-key',
        message: `Live JD Edwards rows contain ${freshIndexed.invalidKeyCount} row(s) missing identity key field(s): ${keys.join(', ')}.`,
      },
      `Live JD Edwards rows contain ${freshIndexed.invalidKeyCount} row(s) with missing identity key(s); verify manually.`,
    )
  }
  if (freshIndexed.duplicates.length > 0) {
    const dupKey = freshIndexed.duplicates[0] ?? '*'
    return makeInconclusiveCompareResult(
      stagedOrAttempted.length,
      false,
      {
        key: dupKey,
        kind: 'duplicate',
        message: `Live JD Edwards rows contain duplicate identity key "${dupKey}".`,
      },
      `Live JD Edwards rows contain duplicate key "${dupKey}"; verify manually.`,
    )
  }

  const baselineIndexed = indexRowsByIdentity(options.baselineRows ?? [], keys)
  return compareRowBatch(
    stagedOrAttempted,
    keys,
    options.expect ?? [],
    freshIndexed.byKey,
    baselineIndexed.byKey,
  )
}

function extractRepeatingRowsFromPayload(payload: unknown): Readonly<Record<string, unknown>>[] {
  if (!isPlainRecord(payload) || !Array.isArray(payload['detailInputs'])) {
    return []
  }
  const rows: Record<string, unknown>[] = []
  for (const detail of payload['detailInputs']) {
    if (!isPlainRecord(detail) || !Array.isArray(detail['repeatingInputs'])) {
      continue
    }
    for (const entry of detail['repeatingInputs']) {
      if (!isPlainRecord(entry) || !Array.isArray(entry['inputs'])) {
        continue
      }
      const row: Record<string, unknown> = {}
      for (const tuple of entry['inputs']) {
        if (isPlainRecord(tuple) && typeof tuple['name'] === 'string') {
          row[tuple['name']] = tuple['value']
        }
      }
      rows.push(row)
    }
  }
  return rows
}

function extractAttemptedRows(
  checkpoint: MutationCheckpoint,
  matchSpec: ReconcileMatchSpec,
): readonly Readonly<Record<string, unknown>>[] {
  if (matchSpec.attemptedRowsKey?.trim()) {
    const fromInputs = checkpoint.resolvedInputs?.[matchSpec.attemptedRowsKey.trim()]
    if (Array.isArray(fromInputs)) {
      return fromInputs.filter(isPlainRecord)
    }
  }
  const fromPayload = extractRepeatingRowsFromPayload(checkpoint.mappedPayload)
  if (fromPayload.length > 0) {
    const header = checkpoint.resolvedInputs ?? {}
    return fromPayload.map((row) => ({ ...header, ...row }))
  }
  if (checkpoint.resolvedInputs !== undefined) {
    return [checkpoint.resolvedInputs]
  }
  return []
}

/** Normalizes a JDE extracted query payload (array, `{ rows }`, or single record) into row records. */
export function extractRowsForCompare(
  extracted: unknown,
): readonly Readonly<Record<string, unknown>>[] {
  if (Array.isArray(extracted)) {
    return extracted.filter(isPlainRecord)
  }
  if (isPlainRecord(extracted)) {
    if (Array.isArray(extracted['rows'])) {
      return extracted['rows'].filter(isPlainRecord)
    }
    return [extracted]
  }
  return []
}

/**
 * Evaluates post-unknown reconciliation evidence by comparing a checkpoint's frozen attempted
 * inputs (+ optional pre-write baseline) against complete live JD Edwards rows.
 *
 * Strictly evidence-only: never unlocks the session or replays the mutation automatically.
 */
export function evaluateReconcileEvidence(
  checkpoint: MutationCheckpoint,
  freshReply: unknown,
  freshExtracted: unknown,
  matchSpec: ReconcileMatchSpec,
): ReconcileEvidenceResult {
  const truncated = isTruncatedJdeReply(freshReply)
  const attemptedRows = extractAttemptedRows(checkpoint, matchSpec)
  if (truncated) {
    return {
      verdict: 'ambiguous',
      matchedCount: 0,
      totalAttempted: attemptedRows.length,
      truncated: true,
      diffs: [
        {
          key: '*',
          kind: 'truncated',
          message:
            'Live JD Edwards check returned truncated rows (moreRecords=true). Verify directly in JD Edwards.',
        },
      ],
      summary:
        'Ambiguous: live JD Edwards read was truncated (moreRecords=true); verify directly in JD Edwards before unlocking.',
    }
  }
  if (attemptedRows.length === 0) {
    return {
      verdict: 'ambiguous',
      matchedCount: 0,
      totalAttempted: 0,
      truncated: false,
      diffs: [],
      summary:
        'Ambiguous: checkpoint has no frozen attempted inputs. Verify directly in JD Edwards.',
    }
  }

  const freshRows = extractRowsForCompare(freshExtracted)
  const compared = compareRows(attemptedRows, freshRows, {
    keys: matchSpec.keys,
    expect: matchSpec.expect,
    baselineRows: checkpoint.baselineRows,
    truncated: false,
  })

  if (compared.status === 'inconclusive') {
    return {
      verdict: 'ambiguous',
      matchedCount: compared.matchedCount,
      totalAttempted: attemptedRows.length,
      truncated: false,
      diffs: compared.diffs,
      summary: `Ambiguous: ${compared.summary}`,
    }
  }
  if (compared.status === 'fresh') {
    return {
      verdict: 'confirmed',
      matchedCount: compared.matchedCount,
      totalAttempted: attemptedRows.length,
      truncated: false,
      diffs: [],
      summary: `Evidence confirmed in JD Edwards (${compared.matchedCount}/${attemptedRows.length} attempted record(s) matched). Review and acknowledge to unlock.`,
    }
  }

  const allMissing =
    compared.matchedCount === 0 &&
    compared.diffs.length === attemptedRows.length &&
    compared.diffs.every((diff) => diff.kind === 'missing')
  const allUnchangedBaseline =
    compared.matchedCount === 0 && compared.unchangedBaselineCount === attemptedRows.length

  if (allMissing || allUnchangedBaseline) {
    return {
      verdict: 'absent',
      matchedCount: 0,
      totalAttempted: attemptedRows.length,
      truncated: false,
      diffs: compared.diffs,
      summary: `Evidence suggests update is absent in JD Edwards (0/${attemptedRows.length} applied). Confirm in JDE before unlocking — Rondo will never auto-replay.`,
    }
  }

  return {
    verdict: 'ambiguous',
    matchedCount: compared.matchedCount,
    totalAttempted: attemptedRows.length,
    truncated: false,
    diffs: compared.diffs,
    summary: `Ambiguous (${compared.matchedCount}/${attemptedRows.length} matched): ${compared.summary}`,
  }
}
