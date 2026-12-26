// Pure, zero-dependency industrial weigh scale packet parsing, validation, and formatting.
// Treats net weight `0` after tare as a valid measured value.

/**
 * Supported weigh scale engineering units.
 * @public
 */
export type ScaleWeightUnit = 'LB' | 'KG' | 'G' | 'OZ'

/**
 * Normalized gross, tare, and net weigh scale measurement.
 * @public
 */
export interface ScaleWeightReading {
  readonly grossWeight: number
  readonly tareWeight: number
  readonly netWeight: number
  readonly unit: ScaleWeightUnit
  readonly stable: boolean
  readonly capturedAt?: string | undefined
}

/**
 * Unit, stability, tare, and inclusive net weight validation bounds for a weigh scale reading.
 * @public
 */
export interface ScaleWeightBounds {
  /** Required engineering unit validated against scale readings (`LB`, `KG`, `G`, `OZ`). */
  readonly expectedUnit: ScaleWeightUnit
  /** Allow operator tare zeroing before capturing net weight (defaults to `true`). */
  readonly allowTare?: boolean | undefined
  /** Require a stable scale lock (`ST`) before accepting the weight (defaults to `true`). */
  readonly requireStable?: boolean | undefined
  /** Optional inclusive minimum net weight bound. */
  readonly minNetWeight?: number | undefined
  /** Optional inclusive maximum net weight bound. */
  readonly maxNetWeight?: number | undefined
}

/**
 * Outcome of validating a captured weigh scale reading.
 * @public
 */
export interface ScaleValidationResult {
  readonly valid: boolean
  readonly reason?: string | undefined
}

/**
 * Hardware transport family behind a `ScaleDriver`.
 * @public
 */
export type ScaleDriverKind = 'bluetooth-spp' | 'serial-rs232'

/**
 * Platform-neutral weigh scale driver port.
 * @public
 */
export interface ScaleDriver {
  readonly kind: ScaleDriverKind
  readonly subscribe: (listener: (reading: ScaleWeightReading) => void) => () => void
  readonly emitRawPacket: (packet: string | ScaleWeightReading) => ScaleWeightReading | undefined
  readonly dispose: () => void
}

/**
 * Type guard verifying whether a string is a canonical `ScaleWeightUnit`.
 * @public
 */
export function isScaleWeightUnit(value: string): value is ScaleWeightUnit {
  return value === 'LB' || value === 'KG' || value === 'G' || value === 'OZ'
}

function normalizeUnitToken(raw: string): ScaleWeightUnit | undefined {
  const upper = raw.trim().toUpperCase().replace(/\.$/, '')
  if (upper === 'LB' || upper === 'LBS') {
    return 'LB'
  }
  if (upper === 'KG' || upper === 'KGS') {
    return 'KG'
  }
  if (upper === 'G' || upper === 'GM' || upper === 'GR') {
    return 'G'
  }
  if (upper === 'OZ') {
    return 'OZ'
  }
  return undefined
}

function roundWeight(val: number): number {
  return Math.round(val * 10_000) / 10_000
}

function parseWeight(value: unknown): number {
  if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) {
    return roundWeight(Number(value))
  }
  return NaN
}

function measurementError(gross: number, tare: number, net: number): string | undefined {
  if (![gross, tare, net].every(Number.isFinite)) {
    return 'Scale weights must be finite. Check the scale.'
  }
  if (roundWeight(gross - tare) !== net) {
    return 'Net weight must equal gross weight minus tare. Check the scale.'
  }
  return undefined
}

/**
 * Parsing options for `parseScaleWeightValue`.
 * @public
 */
export interface ParseScaleWeightOptions {
  /** When true, refuse frames/records that omit explicit stability (`ST`/`US` or boolean `stable`) or tare weight. */
  readonly strict?: boolean | undefined
}

function hasStrictScaleFields(rec: Record<string, unknown>, strict: boolean): boolean {
  return !strict || ('stable' in rec && 'tareWeight' in rec)
}

function parseScaleWeightRecord(
  rec: Record<string, unknown>,
  strict: boolean,
): ScaleWeightReading | undefined {
  const unit = typeof rec.unit === 'string' ? normalizeUnitToken(rec.unit) : undefined
  const stable = 'stable' in rec ? rec.stable : true
  if (unit === undefined || typeof stable !== 'boolean' || !hasStrictScaleFields(rec, strict)) {
    return undefined
  }
  const tare = 'tareWeight' in rec ? parseWeight(rec.tareWeight) : 0
  const suppliedNet = parseWeight(rec.netWeight)
  const gross =
    'grossWeight' in rec ? parseWeight(rec.grossWeight) : roundWeight(suppliedNet + tare)
  const net = 'netWeight' in rec ? suppliedNet : roundWeight(gross - tare)
  if (measurementError(gross, tare, net) !== undefined) {
    return undefined
  }
  return {
    grossWeight: gross,
    tareWeight: tare,
    netWeight: net,
    unit,
    stable,
    ...(typeof rec.capturedAt === 'string' ? { capturedAt: rec.capturedAt } : {}),
  }
}

function parseSerialScalePacket(trimmed: string): ScaleWeightReading | undefined {
  const match = /^(ST|US)\s*,\s*(GS|NT)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*([A-Za-z]+)$/i.exec(trimmed)
  if (match === null) {
    return undefined
  }
  const unit = normalizeUnitToken(match[4] ?? '')
  const weight = roundWeight(Number(match[3]))
  if (unit === undefined || !Number.isFinite(weight)) {
    return undefined
  }
  return {
    grossWeight: weight,
    tareWeight: 0,
    netWeight: weight,
    unit,
    stable: (match[1] ?? '').toUpperCase() === 'ST',
  }
}

function parsePlainScalePacket(trimmed: string): ScaleWeightReading | undefined {
  const match = /^([+-]?\d+(?:\.\d+)?)\s*([A-Za-z]+)$/.exec(trimmed)
  if (match === null) {
    return undefined
  }
  const unit = normalizeUnitToken(match[2] ?? '')
  const weight = roundWeight(Number(match[1]))
  if (unit === undefined || !Number.isFinite(weight)) {
    return undefined
  }
  return {
    grossWeight: weight,
    tareWeight: 0,
    netWeight: weight,
    unit,
    stable: true,
  }
}

function parseScaleWeightString(trimmed: string, strict: boolean): ScaleWeightReading | undefined {
  if (trimmed.startsWith('{')) {
    try {
      return parseScaleWeightValue(JSON.parse(trimmed) as unknown, { strict })
    } catch {
      return undefined
    }
  }
  return parseSerialScalePacket(trimmed) ?? (strict ? undefined : parsePlainScalePacket(trimmed))
}

/**
 * Parses a serial or Bluetooth weigh scale packet (for example `ST,GS,+00142.50 LB` or
 * `US,NT,12.4 kg`) or a structured JSON/object reading into a normalized `ScaleWeightReading`.
 * @public
 */
export function parseScaleWeightValue(
  raw: unknown,
  options?: ParseScaleWeightOptions,
): ScaleWeightReading | undefined {
  const strict = options?.strict === true
  if (raw === null || raw === undefined) {
    return undefined
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return parseScaleWeightRecord(raw as Record<string, unknown>, strict)
  }
  if (typeof raw !== 'string') {
    return undefined
  }
  const trimmed = raw.trim()
  return trimmed === '' ? undefined : parseScaleWeightString(trimmed, strict)
}

function checkScaleWeightBounds(
  reading: ScaleWeightReading,
  bounds: ScaleWeightBounds | undefined,
): string | undefined {
  if (reading.netWeight < 0) {
    return 'Net weight cannot be negative. Re-tare the scale.'
  }
  if (bounds?.minNetWeight !== undefined && reading.netWeight < bounds.minNetWeight) {
    return `Net weight ${reading.netWeight} ${reading.unit} is below minimum ${bounds.minNetWeight} ${reading.unit}.`
  }
  if (bounds?.maxNetWeight !== undefined && reading.netWeight > bounds.maxNetWeight) {
    return `Net weight ${reading.netWeight} ${reading.unit} exceeds maximum ${bounds.maxNetWeight} ${reading.unit}.`
  }
  return undefined
}

/**
 * Validates a weigh scale reading against expected unit, stability lock, and min/max net weight
 * bounds. Net weight `0` is treated as a valid measurement when within bounds.
 * @public
 */
export function validateScaleWeightReading(
  reading: ScaleWeightReading | undefined,
  bounds?: ScaleWeightBounds,
): ScaleValidationResult {
  if (reading === undefined) {
    return { valid: false, reason: 'Capture a weigh scale reading before continuing.' }
  }
  if (bounds?.requireStable !== false && !reading.stable) {
    return { valid: false, reason: 'Scale reading is unstable. Wait for scale motion to settle.' }
  }
  if (bounds !== undefined && reading.unit !== bounds.expectedUnit) {
    return {
      valid: false,
      reason: `Scale unit mismatch: received ${reading.unit}, expected ${bounds.expectedUnit}.`,
    }
  }
  const error = measurementError(
    roundWeight(reading.grossWeight),
    roundWeight(reading.tareWeight),
    roundWeight(reading.netWeight),
  )
  if (error !== undefined) {
    return { valid: false, reason: error }
  }
  const boundError = checkScaleWeightBounds(reading, bounds)
  return boundError === undefined ? { valid: true } : { valid: false, reason: boundError }
}

/**
 * Formats a scale weight reading concisely for operator badges and summaries.
 * @public
 */
export function formatScaleWeightSummary(reading: ScaleWeightReading): string {
  const status = reading.stable ? 'Stable' : 'Unstable'
  const tarePart =
    reading.tareWeight > 0 ? ` (Gross ${reading.grossWeight} − Tare ${reading.tareWeight})` : ''
  return `${reading.netWeight} ${reading.unit}${tarePart} · ${status}`
}
