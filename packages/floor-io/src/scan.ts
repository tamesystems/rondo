// Pure, zero-DOM hardware barcode scan submission, rule classification, and GS1 AI parsing.

/**
 * Maximum character length allowed for a declarative `ScanRule.pattern` regular expression.
 * @public
 */
export const SCAN_PATTERN_MAX_CHARS: number = 200

/**
 * Outcome of evaluating a raw scan input upon wedge terminator or Enter key submission.
 * @public
 */
export type ScanSubmission =
  | { readonly kind: 'ignore' }
  | { readonly kind: 'accumulate' }
  | { readonly kind: 'scan'; readonly value: string }

/**
 * Decides what an Enter or wedge terminator means for a scan input buffer.
 * @public
 */
export function evaluateScanSubmission(rawText: string, accumulateSuffix?: string): ScanSubmission {
  const value = rawText.trim()
  if (value === '') {
    return { kind: 'ignore' }
  }
  if (
    accumulateSuffix !== undefined &&
    accumulateSuffix !== '' &&
    value.endsWith(accumulateSuffix)
  ) {
    return { kind: 'accumulate' }
  }
  return { kind: 'scan', value }
}

/**
 * Validates a declarative scan rule regular expression pattern before linting or matching.
 * Returns `undefined` when valid or a human-readable error message when invalid.
 * @public
 */
export function validateScanRulePattern(pattern: string): string | undefined {
  if (pattern.length > SCAN_PATTERN_MAX_CHARS) {
    return `Scan rule regex exceeds ${SCAN_PATTERN_MAX_CHARS} characters.`
  }
  try {
    new RegExp(pattern)
    return undefined
  } catch (caught: unknown) {
    return caught instanceof Error ? caught.message : 'Invalid scan rule regular expression.'
  }
}

/**
 * Declarative barcode matching rule used by `classifyScannedBarcode`.
 * Callers may extend this interface with product-specific metadata.
 * @public
 */
export interface ScanRule {
  readonly id: string
  readonly label: string
  /** Case-insensitive prefix matched against trimmed barcode text (e.g. `LOC-`, `LOT:`). */
  readonly prefix?: string | undefined
  /** Optional regular expression pattern matched against trimmed barcode text. */
  readonly pattern?: string | undefined
  /** Strips `prefix` before returning the matched barcode value. */
  readonly stripPrefix?: boolean | undefined
}

/**
 * Result of classifying a scanned barcode against a list of `ScanRule` entries.
 * @public
 */
export interface ScanClassification<TRule extends ScanRule = ScanRule> {
  readonly rawValue: string
  readonly value: string
  readonly rule?: TRule | undefined
}

function matchesPrefix(value: string, prefix: string): boolean {
  return value.toUpperCase().startsWith(prefix.toUpperCase())
}

function matchesPattern(value: string, pattern: string): boolean {
  if (validateScanRulePattern(pattern) !== undefined) {
    return false
  }
  return new RegExp(pattern).test(value)
}

function matchSingleRule<TRule extends ScanRule>(
  rawValue: string,
  rule: TRule,
): ScanClassification<TRule> | undefined {
  const prefix = rule.prefix?.trim() ?? ''
  const pattern = rule.pattern?.trim() ?? ''
  if (prefix !== '' && !matchesPrefix(rawValue, prefix)) {
    return undefined
  }
  if (pattern !== '' && !matchesPattern(rawValue, pattern)) {
    return undefined
  }
  const shouldStrip = prefix !== '' && rule.stripPrefix === true
  const value = shouldStrip ? rawValue.slice(prefix.length).trim() : rawValue
  return { rawValue, value, rule }
}

/**
 * Classifies a scanned barcode against ordered declarative `ScanRule` entries (first match wins).
 * @public
 */
export function classifyScannedBarcode<TRule extends ScanRule = ScanRule>(
  rawValue: string,
  rules: readonly TRule[] | undefined,
): ScanClassification<TRule> {
  const clean = rawValue.trim()
  if (rules !== undefined) {
    for (const rule of rules) {
      const matched = matchSingleRule(clean, rule)
      if (matched !== undefined) {
        return matched
      }
    }
  }
  return { rawValue: clean, value: clean }
}

// ---------------------------------------------------------------------------
// GS1-128 / GS1 DataMatrix Composite Barcode Parser
// ---------------------------------------------------------------------------

/**
 * Structured Application Identifiers extracted from a GS1-128 or GS1 DataMatrix barcode.
 * @public
 */
export interface Gs1ParsedBarcode {
  /** Extracted Application Identifier values keyed by AI code (`01`, `10`, `17`, `37`, etc.). */
  readonly ais: Readonly<Record<string, string>>
  readonly gtin?: string | undefined
  readonly sscc?: string | undefined
  readonly lot?: string | undefined
  readonly serial?: string | undefined
  /** Normalized `YYYY-MM-DD` expiry date from AI `17`. */
  readonly expiryDate?: string | undefined
  /** Normalized `YYYY-MM-DD` production date from AI `11`. */
  readonly productionDate?: string | undefined
  readonly quantity?: string | undefined
}

const GS1_FIXED_LENGTHS: Readonly<Record<string, number>> = {
  '00': 18,
  '01': 14,
  '02': 14,
  '11': 6,
  '13': 6,
  '15': 6,
  '17': 6,
  '20': 2,
}

const GS1_VARIABLE_AI_PREFIXES: readonly string[] = ['240', '241', '10', '21', '30', '37']
const GS1_DATE_AIS: ReadonlySet<string> = new Set(['11', '13', '15', '17'])
const GS1_SYMBOLOGY_PREFIX = /^\](?:C1|d2|Q3|e0)/
const GROUP_SEPARATOR = '\u001d'

function normalizeGs1Date(yymmdd: string): string {
  if (!/^\d{6}$/.test(yymmdd)) {
    return yymmdd
  }
  const yy = Number(yymmdd.slice(0, 2))
  const mm = yymmdd.slice(2, 4)
  const dd = yymmdd.slice(4, 6)
  const year = yy >= 80 ? 1900 + yy : 2000 + yy
  const day = dd === '00' ? '01' : dd
  return `${year}-${mm}-${day}`
}

function parseParenthesizedGs1(input: string): Record<string, string> {
  const ais: Record<string, string> = {}
  const pattern = /\((\d{2,4})\)([^()]+)/g
  let match = pattern.exec(input)
  while (match !== null) {
    const code = match[1]
    const rawVal = match[2]?.trim()
    if (code && rawVal) {
      ais[code] = GS1_DATE_AIS.has(code) ? normalizeGs1Date(rawVal) : rawVal
    }
    match = pattern.exec(input)
  }
  return ais
}

function matchRawGs1Ai(rest: string): { readonly code: string; readonly len: number } | undefined {
  const two = rest.slice(0, 2)
  const fixedLen = GS1_FIXED_LENGTHS[two]
  if (fixedLen !== undefined) {
    return { code: two, len: fixedLen }
  }
  for (const prefix of GS1_VARIABLE_AI_PREFIXES) {
    if (rest.startsWith(prefix)) {
      return { code: prefix, len: -1 }
    }
  }
  return undefined
}

function readRawAiField(
  stripped: string,
  valStart: number,
  found: { readonly code: string; readonly len: number },
): { readonly value: string; readonly nextCursor: number } | undefined {
  if (found.len > 0) {
    const rawVal = stripped.slice(valStart, valStart + found.len)
    if (rawVal.length < found.len) {
      return undefined
    }
    const value = GS1_DATE_AIS.has(found.code) ? normalizeGs1Date(rawVal) : rawVal
    return { value, nextCursor: valStart + found.len }
  }
  const gsIdx = stripped.indexOf(GROUP_SEPARATOR, valStart)
  const valEnd = gsIdx === -1 ? stripped.length : gsIdx
  const nextCursor = gsIdx === -1 ? stripped.length : gsIdx + 1
  return { value: stripped.slice(valStart, valEnd).trim(), nextCursor }
}

function parseRawFnc1Gs1(input: string): Record<string, string> {
  const stripped = input.replace(GS1_SYMBOLOGY_PREFIX, '')
  const ais: Record<string, string> = {}
  let cursor = 0
  while (cursor < stripped.length) {
    if (stripped[cursor] === GROUP_SEPARATOR) {
      cursor += 1
      continue
    }
    const found = matchRawGs1Ai(stripped.slice(cursor))
    if (found === undefined) {
      break
    }
    const read = readRawAiField(stripped, cursor + found.code.length, found)
    if (read === undefined) {
      break
    }
    ais[found.code] = read.value
    cursor = read.nextCursor
  }
  return ais
}

function buildGs1ParsedBarcode(ais: Record<string, string>): Gs1ParsedBarcode {
  const out: {
    ais: Readonly<Record<string, string>>
    gtin?: string
    sscc?: string
    lot?: string
    serial?: string
    expiryDate?: string
    productionDate?: string
    quantity?: string
  } = { ais }
  const fieldMap: readonly [string, keyof Omit<typeof out, 'ais'>][] = [
    ['01', 'gtin'],
    ['00', 'sscc'],
    ['10', 'lot'],
    ['21', 'serial'],
    ['17', 'expiryDate'],
    ['11', 'productionDate'],
    ['30', 'quantity'],
    ['37', 'quantity'],
  ]
  for (const [ai, key] of fieldMap) {
    if (ais[ai]) {
      out[key] = ais[ai]
    }
  }
  return out
}

/**
 * Parses a GS1-128 or GS1 DataMatrix composite barcode into structured Application Identifiers
 * (`01` GTIN, `10` lot, `17` ISO expiry date, `37` quantity, `21` serial, `00` SSCC).
 * Supports both parenthesized human-readable barcodes and raw FNC1 (`\x1d` / `]C1`) scanner payloads.
 * @public
 */
export function parseGs1Barcode(raw: string): Gs1ParsedBarcode | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return undefined
  }
  const ais =
    trimmed.includes('(') && trimmed.includes(')')
      ? parseParenthesizedGs1(trimmed)
      : parseRawFnc1Gs1(trimmed)
  return Object.keys(ais).length === 0 ? undefined : buildGs1ParsedBarcode(ais)
}
