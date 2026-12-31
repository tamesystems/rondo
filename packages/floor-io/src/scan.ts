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
    rawText.endsWith(accumulateSuffix)
  ) {
    return { kind: 'accumulate' }
  }
  return { kind: 'scan', value }
}

const SCAN_INPUT_MAX_CHARS = 4096

/**
 * A barcode transformation. Guards inspect the current value in UTF-16 code units and ASCII digits.
 * Prefix and suffix removal are case-sensitive.
 * @public
 */
export type ScanNormalizationStep = {
  readonly whenLength?: number | readonly number[] | undefined
  readonly digitsOnly?: boolean | undefined
} & (
  | { readonly kind: 'trim' }
  | { readonly kind: 'stripPrefix'; readonly value: string }
  | { readonly kind: 'stripSuffix'; readonly value: string }
  | { readonly kind: 'padStart'; readonly length: number; readonly fill: string }
  | { readonly kind: 'padEnd'; readonly length: number; readonly fill: string }
  | { readonly kind: 'prepend'; readonly value: string }
  | { readonly kind: 'append'; readonly value: string }
  | { readonly kind: 'case'; readonly to: 'upper' | 'lower' }
)

/** A normalization step that changed the barcode. @public */
export interface ScanNormalizationTrace {
  readonly kind: ScanNormalizationStep['kind']
  readonly before: string
  readonly after: string
}

/** The original barcode and the outcome of its normalization. @public */
export interface ScanNormalizationResult {
  readonly rawValue: string
  readonly normalizedValue: string
  readonly changed: boolean
  readonly appliedSteps: readonly ScanNormalizationTrace[]
}

function validateNormalizationGuards(step: ScanNormalizationStep): void {
  const { whenLength, digitsOnly } = step
  if (whenLength !== undefined) {
    const lengths: readonly unknown[] = Array.isArray(whenLength) ? whenLength : [whenLength]
    for (const length of lengths) {
      if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0) {
        throw new RangeError('Scan normalization guard lengths must be nonnegative safe integers.')
      }
    }
  }
  if (digitsOnly !== undefined && typeof digitsOnly !== 'boolean') {
    throw new RangeError('Scan normalization digitsOnly must be a boolean.')
  }
}

function validateScanPadding(length: number, fill: string): void {
  if (!Number.isInteger(length) || length < 0 || length > SCAN_INPUT_MAX_CHARS) {
    throw new RangeError('Scan padding length must be an integer from 0 to 4096.')
  }
  if (typeof fill !== 'string' || fill.length !== 1) {
    throw new RangeError('Scan padding fill must be a single UTF-16 code unit.')
  }
}

function validateNormalizationStep(step: ScanNormalizationStep): void {
  switch (step.kind) {
    case 'trim':
      return
    case 'stripPrefix':
    case 'stripSuffix':
    case 'prepend':
    case 'append':
      if (typeof step.value !== 'string') {
        throw new RangeError('Scan normalization affixes must be strings.')
      }
      return
    case 'padStart':
    case 'padEnd':
      validateScanPadding(step.length, step.fill)
      return
    case 'case':
      if (step.to !== 'upper' && step.to !== 'lower') {
        throw new RangeError('Scan normalization case must be upper or lower.')
      }
      return
    default:
      throw new RangeError('Unknown scan normalization step.')
  }
}

function validateNormalizationSteps(steps: readonly ScanNormalizationStep[]): void {
  if (!Array.isArray(steps as unknown)) {
    throw new RangeError('Scan normalization requires an array of steps.')
  }
  for (const step of steps) {
    if (step === null || typeof step !== 'object') {
      throw new RangeError('Scan normalization steps must be objects.')
    }
    validateNormalizationGuards(step)
    validateNormalizationStep(step)
  }
}

function matchesNormalizationGuards(value: string, step: ScanNormalizationStep): boolean {
  const { whenLength, digitsOnly } = step
  const matchesLength =
    whenLength === undefined ||
    (typeof whenLength === 'number'
      ? whenLength === value.length
      : whenLength.includes(value.length))
  return matchesLength && (digitsOnly !== true || /^\d+$/.test(value))
}

function applyNormalizationStep(value: string, step: ScanNormalizationStep): string {
  switch (step.kind) {
    case 'trim':
      return value.trim()
    case 'stripPrefix':
      return value.startsWith(step.value) ? value.slice(step.value.length) : value
    case 'stripSuffix':
      return value.endsWith(step.value) ? value.slice(0, value.length - step.value.length) : value
    case 'padStart':
      return value.padStart(step.length, step.fill)
    case 'padEnd':
      return value.padEnd(step.length, step.fill)
    case 'prepend':
      return step.value + value
    case 'append':
      return value + step.value
    case 'case':
      return step.to === 'upper' ? value.toUpperCase() : value.toLowerCase()
  }
}

/**
 * Applies ordered barcode transformations and traces each actual change.
 * Throws RangeError for malformed steps or growth beyond 4096 UTF-16 code units.
 * @public
 */
export function normalizeScannedBarcode(
  rawValue: string,
  steps: readonly ScanNormalizationStep[] | undefined,
): ScanNormalizationResult {
  const configuredSteps = steps === undefined ? [] : steps
  validateNormalizationSteps(configuredSteps)
  let normalizedValue = rawValue
  const appliedSteps: ScanNormalizationTrace[] = []
  for (const step of configuredSteps) {
    if (!matchesNormalizationGuards(normalizedValue, step)) {
      continue
    }
    const after = applyNormalizationStep(normalizedValue, step)
    if (after.length > SCAN_INPUT_MAX_CHARS && after.length > normalizedValue.length) {
      throw new RangeError('Scan normalization exceeds 4096 UTF-16 code units.')
    }
    if (after !== normalizedValue) {
      appliedSteps.push({ kind: step.kind, before: normalizedValue, after })
      normalizedValue = after
    }
  }
  return { rawValue, normalizedValue, changed: rawValue !== normalizedValue, appliedSteps }
}

const BACKREFERENCE_OR_LOOKAROUND_RE = /\\[1-9]|\(\?[=!<]/

function startsChoice(pattern: string, index: number): boolean {
  const char = pattern[index]
  return (
    char === '|' ||
    char === '?' ||
    char === '+' ||
    char === '*' ||
    (char === '{' && /^\{\d+,/.test(pattern.slice(index)))
  )
}

// A repeated group can backtrack through choices made anywhere inside it, even in a
// nested group. Treat escaped characters, character classes and the ?: opener as literals.
function hasRepeatedChoice(pattern: string): boolean {
  const groups: number[] = []
  let lastChoice = -1
  let inClass = false
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]
    if (char === '\\') {
      i++
    } else if (inClass) {
      inClass = char !== ']'
    } else if (char === '[') {
      inClass = true
    } else if (char === '(') {
      groups.push(i)
      if (pattern.startsWith('?:', i + 1)) {
        i += 2
      }
    } else if (char === ')') {
      const start = groups.pop()
      if (start !== undefined && lastChoice > start && /^[+*{]/.test(pattern.slice(i + 1))) {
        return true
      }
    } else if (startsChoice(pattern, i)) {
      lastChoice = i
    }
  }
  return false
}

/**
 * Validates a declarative scan rule regular expression pattern before linting or matching.
 * Rejects oversized patterns, catastrophic backtracking shapes (ReDoS), and syntax errors.
 * Returns `undefined` when valid or a human-readable error message when invalid.
 * @public
 */
export function validateScanRulePattern(pattern: string): string | undefined {
  if (pattern.length > SCAN_PATTERN_MAX_CHARS) {
    return `Scan rule regex exceeds ${SCAN_PATTERN_MAX_CHARS} characters.`
  }
  if (hasRepeatedChoice(pattern)) {
    return 'Remove nested quantifiers or alternatives from repeated scan rule groups.'
  }
  if (BACKREFERENCE_OR_LOOKAROUND_RE.test(pattern)) {
    return 'Scan rule regex may not use backreferences or lookarounds.'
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
  /** Ordered transformations applied after routing and prefix stripping. */
  readonly normalize?: readonly ScanNormalizationStep[] | undefined
}

/**
 * Result of classifying a scanned barcode against a list of `ScanRule` entries.
 * @public
 */
export interface ScanClassification<TRule extends ScanRule = ScanRule> {
  /** Exact scanner input, including whitespace. */
  readonly rawValue: string
  readonly value: string
  readonly normalizedValue?: string | undefined
  readonly appliedSteps?: readonly ScanNormalizationTrace[] | undefined
  readonly rule?: TRule | undefined
}

function matchedPrefixLength(value: string, prefix: string): number | undefined {
  const expected = prefix.toUpperCase()
  let foldedOffset = 0
  let sourceLength = 0
  for (const character of value) {
    if (foldedOffset === expected.length) {
      break
    }
    const folded = character.toUpperCase()
    if (!expected.startsWith(folded, foldedOffset)) {
      return undefined
    }
    foldedOffset += folded.length
    sourceLength += character.length
  }
  return foldedOffset === expected.length ? sourceLength : undefined
}

function matchesPattern(value: string, pattern: string): boolean {
  if (value.length > SCAN_INPUT_MAX_CHARS || validateScanRulePattern(pattern) !== undefined) {
    return false
  }
  return new RegExp(pattern).test(value)
}

function classifyMatchedRule<TRule extends ScanRule>(
  rawValue: string,
  value: string,
  shouldStrip: boolean,
  rule: TRule,
): ScanClassification<TRule> {
  const steps = rule.normalize
  if (steps === undefined || (Array.isArray(steps as unknown) && steps.length === 0)) {
    return { rawValue, value, rule }
  }
  const first = steps[0]
  const tracesTrim =
    !shouldStrip &&
    first?.kind === 'trim' &&
    first.whenLength === undefined &&
    first.digitsOnly !== true
  const input = tracesTrim ? rawValue : value
  const { normalizedValue, appliedSteps } = normalizeScannedBarcode(input, steps)
  return { rawValue, value: normalizedValue, normalizedValue, appliedSteps, rule }
}

function matchSingleRule<TRule extends ScanRule>(
  rawValue: string,
  clean: string,
  rule: TRule,
): ScanClassification<TRule> | undefined {
  const prefix = rule.prefix?.trim() ?? ''
  const pattern = rule.pattern?.trim() ?? ''
  const prefixLength = matchedPrefixLength(clean, prefix)
  if (prefixLength === undefined) {
    return undefined
  }
  if (pattern !== '' && !matchesPattern(clean, pattern)) {
    return undefined
  }
  const shouldStrip = prefix !== '' && rule.stripPrefix === true
  const value = shouldStrip ? clean.slice(prefixLength).trim() : clean
  return classifyMatchedRule(rawValue, value, shouldStrip, rule)
}

/**
 * Classifies a scanned barcode against ordered declarative `ScanRule` entries (first match wins).
 * Matching uses trimmed text. Normalization starts with the trimmed value after prefix stripping.
 * When no prefix is stripped, a first unguarded `trim` step receives the raw input so it can trace whitespace removal.
 * @public
 */
export function classifyScannedBarcode<TRule extends ScanRule = ScanRule>(
  rawValue: string,
  rules: readonly TRule[] | undefined,
): ScanClassification<TRule> {
  const clean = rawValue.trim()
  if (rules !== undefined) {
    for (const rule of rules) {
      const matched = matchSingleRule(rawValue, clean, rule)
      if (matched !== undefined) {
        return matched
      }
    }
  }
  return { rawValue, value: clean }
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

const GS1_VARIABLE_LENGTHS: Readonly<Record<string, number>> = {
  '10': 20,
  '21': 20,
  '240': 30,
  '241': 30,
  '30': 8,
  '37': 8,
}
const GS1_DATE_AIS: ReadonlySet<string> = new Set(['11', '13', '15', '17'])
const GS1_SYMBOLOGY_PREFIX = /^\](?:C1|d2|Q3|e0)/
const GROUP_SEPARATOR = '\u001d'

function normalizeGs1Date(yymmdd: string): string | undefined {
  const yy = Number(yymmdd.slice(0, 2))
  const year = yy >= 80 ? 1900 + yy : 2000 + yy
  const month = Number(yymmdd.slice(2, 4))
  if (month < 1 || month > 12) {
    return undefined
  }
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const day = Number(yymmdd.slice(4)) || lastDay
  if (day > lastDay) {
    return undefined
  }
  return `${year}-${yymmdd.slice(2, 4)}-${String(day).padStart(2, '0')}`
}

function decodeGs1Field(code: string, value: string): string | undefined {
  const fixed = GS1_FIXED_LENGTHS[code]
  if (fixed !== undefined) {
    if (value.length !== fixed || /\D/.test(value)) {
      return undefined
    }
    return GS1_DATE_AIS.has(code) ? normalizeGs1Date(value) : value
  }
  const max = GS1_VARIABLE_LENGTHS[code]
  if (max === undefined || value.length === 0 || value.length > max) {
    return undefined
  }
  if (code === '30' || code === '37') {
    return /\D/.test(value) ? undefined : value
  }
  // GS1 AI encodable character set 82 (digits, letters, and 20 punctuation characters).
  return /[^A-Za-z0-9!"%&'()*+,./:;<=>?_-]/.test(value) ? undefined : value
}

function parseParenthesizedGs1(input: string): Record<string, string> | undefined {
  const delimiter = /\((\d{2,4})\)/g
  const ais: Record<string, string> = {}
  let current = delimiter.exec(input)
  if (current?.index !== 0) {
    return undefined
  }
  while (current !== null) {
    const start = delimiter.lastIndex
    const next = delimiter.exec(input)
    const code = current[1] ?? ''
    const value = decodeGs1Field(code, input.slice(start, next?.index))
    if (value === undefined) {
      return undefined
    }
    ais[code] = value
    current = next
  }
  return ais
}

function parseRawFnc1Gs1(input: string): Record<string, string> | undefined {
  const ais: Record<string, string> = {}
  let cursor = 0
  while (cursor < input.length) {
    const three = input.slice(cursor, cursor + 3)
    const code = three === '240' || three === '241' ? three : input.slice(cursor, cursor + 2)
    const start = cursor + code.length
    const fixed = GS1_FIXED_LENGTHS[code]
    let end: number
    if (fixed === undefined) {
      const separator = input.indexOf(GROUP_SEPARATOR, start)
      end = separator < 0 ? input.length : separator
    } else {
      end = start + fixed
    }
    const value = decodeGs1Field(code, input.slice(start, end))
    if (value === undefined) {
      return undefined
    }
    ais[code] = value
    cursor = input[end] === GROUP_SEPARATOR ? end + 1 : end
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
  const ais = trimmed.startsWith('(')
    ? parseParenthesizedGs1(trimmed)
    : parseRawFnc1Gs1(trimmed.replace(GS1_SYMBOLOGY_PREFIX, ''))
  return ais === undefined || Object.keys(ais).length === 0 ? undefined : buildGs1ParsedBarcode(ais)
}
