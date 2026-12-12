// Pure, zero-dependency shop-floor peripheral parsers & validators (Phase 19):
// - UHF RFID multi-EPC bulk capture (Zebra RFD40 / RFD8500 / Honeywell IH25)
// - Bluetooth / serial weigh scale capture with tare, gross/net weight, unit & stability checks.
// Preserves leading-zero EPC strings and treats net weight `0` as a valid measured value.

export type ScaleWeightUnit = 'LB' | 'KG' | 'G' | 'OZ'

export interface RfidBatchFieldSpec {
  /** Optional EPC hex/string prefix filter (e.g. `3034` or `EPC-`). */
  readonly epcPrefix?: string | undefined
  /** Maximum unique EPC tags retained per batch (defaults to 250). */
  readonly maxTags?: number | undefined
  /** Optional minimum RSSI signal threshold in dBm (e.g. `-65`) to filter distant tags. */
  readonly minRssiDbm?: number | undefined
  /** Deduplicate repeated EPC reads within a burst (defaults to `true`). */
  readonly deduplicate?: boolean | undefined
}

export interface ScaleWeightFieldSpec {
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

export interface RfidTagReading {
  readonly epc: string
  readonly rssiDbm?: number | undefined
  readonly seenAt?: string | undefined
}

export interface ScaleWeightReading {
  readonly grossWeight: number
  readonly tareWeight: number
  readonly netWeight: number
  readonly unit: ScaleWeightUnit
  readonly stable: boolean
  readonly capturedAt?: string | undefined
}

export interface ScaleValidationResult {
  readonly valid: boolean
  readonly reason?: string | undefined
}

const DEFAULT_MAX_RFID_TAGS = 250

export function isScaleWeightUnit(value: string): value is ScaleWeightUnit {
  return value === 'LB' || value === 'KG' || value === 'G' || value === 'OZ'
}

/** Normalizes an EPC string while preserving all leading zeros verbatim. */
export function normalizeRfidEpc(raw: string): string {
  return raw.trim().replace(/\s+/g, '').toUpperCase()
}

/** Parses newline-, comma-, or whitespace-delimited EPC strings into normalized readings. */
export function parseRfidBurstInput(raw: string): readonly RfidTagReading[] {
  const parts = raw
    .split(/[\r\n,;]+/)
    .map((part) => normalizeRfidEpc(part))
    .filter((epc) => epc !== '')
  return parts.map((epc) => ({ epc }))
}

/** Reads an existing RFID batch value from Stack state as an array of EPC strings. */
export function readRfidBatchState(value: unknown): readonly string[] {
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      .map((item) => normalizeRfidEpc(item))
  }
  if (typeof value === 'string' && value.trim() !== '') {
    return parseRfidBurstInput(value).map((r) => r.epc)
  }
  return []
}

function shouldAcceptRfidReading(
  reading: RfidTagReading,
  epc: string,
  options: {
    readonly prefix: string
    readonly minRssi: number | undefined
    readonly deduplicate: boolean
    readonly seen: ReadonlySet<string>
    readonly currentCount: number
    readonly maxTags: number
  },
): boolean {
  if (options.prefix !== '' && !epc.startsWith(options.prefix)) {
    return false
  }
  if (
    options.minRssi !== undefined &&
    reading.rssiDbm !== undefined &&
    Number.isFinite(reading.rssiDbm) &&
    reading.rssiDbm < options.minRssi
  ) {
    return false
  }
  if (options.deduplicate && options.seen.has(epc)) {
    return false
  }
  return options.currentCount < options.maxTags
}

/** Merges incoming UHF RFID readings into an existing EPC batch with prefix, RSSI, dedupe, and cap enforcement. */
export function mergeRfidBatch(
  existing: readonly string[],
  incoming: readonly (string | RfidTagReading)[],
  spec?: RfidBatchFieldSpec,
): {
  readonly epcs: readonly string[]
  readonly added: number
  readonly ignored: number
} {
  const deduplicate = spec?.deduplicate !== false
  const prefix = spec?.epcPrefix ? normalizeRfidEpc(spec.epcPrefix) : ''
  const maxTags = Math.max(1, Math.min(2000, spec?.maxTags ?? DEFAULT_MAX_RFID_TAGS))
  const minRssi = spec?.minRssiDbm

  const result = existing.map((e) => normalizeRfidEpc(e)).filter((e) => e !== '')
  const seen = new Set(result)
  let added = 0
  let ignored = 0

  for (const entry of incoming) {
    const reading: RfidTagReading = typeof entry === 'string' ? { epc: entry } : entry
    const epc = normalizeRfidEpc(reading.epc)
    if (epc === '') {
      continue
    }
    const ok = shouldAcceptRfidReading(reading, epc, {
      prefix,
      minRssi,
      deduplicate,
      seen,
      currentCount: result.length,
      maxTags,
    })
    if (!ok) {
      ignored += 1
      continue
    }
    result.push(epc)
    seen.add(epc)
    added += 1
  }

  return { epcs: result, added, ignored }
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

function parseScaleWeightRecord(rec: Record<string, unknown>): ScaleWeightReading | undefined {
  const unit = typeof rec.unit === 'string' ? normalizeUnitToken(rec.unit) : undefined
  const gross = Number(rec.grossWeight ?? rec.netWeight)
  const tare = Number(rec.tareWeight ?? 0)
  const hasNet = rec.netWeight !== undefined && rec.netWeight !== ''
  const net = hasNet ? Number(rec.netWeight) : roundWeight(gross - tare)
  if (unit === undefined || ![gross, tare, net].every(Number.isFinite)) {
    return undefined
  }
  return {
    grossWeight: roundWeight(gross),
    tareWeight: roundWeight(tare),
    netWeight: roundWeight(net),
    unit,
    stable: rec.stable !== false,
    ...(typeof rec.capturedAt === 'string' ? { capturedAt: rec.capturedAt } : {}),
  }
}

function parseScaleWeightString(trimmed: string): ScaleWeightReading | undefined {
  if (trimmed.startsWith('{')) {
    try {
      return parseScaleWeightValue(JSON.parse(trimmed) as unknown)
    } catch {
      return undefined
    }
  }
  const serialMatch = /^(ST|US)\s*,\s*(GS|NT)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*([A-Za-z]+)$/i.exec(
    trimmed,
  )
  if (serialMatch !== null) {
    const unit = normalizeUnitToken(serialMatch[4] ?? '')
    const weight = Number(serialMatch[3])
    if (unit !== undefined && Number.isFinite(weight)) {
      return {
        grossWeight: roundWeight(weight),
        tareWeight: 0,
        netWeight: roundWeight(weight),
        unit,
        stable: (serialMatch[1] ?? '').toUpperCase() === 'ST',
      }
    }
  }
  const plainMatch = /^([+-]?\d+(?:\.\d+)?)\s*([A-Za-z]+)$/.exec(trimmed)
  if (plainMatch === null) {
    return undefined
  }
  const unit = normalizeUnitToken(plainMatch[2] ?? '')
  const weight = Number(plainMatch[1])
  if (unit === undefined || !Number.isFinite(weight)) {
    return undefined
  }
  return {
    grossWeight: roundWeight(weight),
    tareWeight: 0,
    netWeight: roundWeight(weight),
    unit,
    stable: true,
  }
}

/**
 * Parses a serial / Bluetooth weigh scale packet (e.g. `ST,GS,+00142.50 LB`, `US,NT,12.4 kg`)
 * or a structured JSON/object reading into a normalized `ScaleWeightReading`.
 */
export function parseScaleWeightValue(raw: unknown): ScaleWeightReading | undefined {
  if (raw === null || raw === undefined) {
    return undefined
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return parseScaleWeightRecord(raw as Record<string, unknown>)
  }
  if (typeof raw !== 'string') {
    return undefined
  }
  const trimmed = raw.trim()
  return trimmed === '' ? undefined : parseScaleWeightString(trimmed)
}

function checkScaleWeightBounds(
  reading: ScaleWeightReading,
  spec: ScaleWeightFieldSpec | undefined,
): string | undefined {
  if (reading.netWeight < 0) {
    return 'Net weight cannot be negative. Re-tare the scale.'
  }
  if (spec?.minNetWeight !== undefined && reading.netWeight < spec.minNetWeight) {
    return `Net weight ${reading.netWeight} ${reading.unit} is below minimum ${spec.minNetWeight} ${reading.unit}.`
  }
  if (spec?.maxNetWeight !== undefined && reading.netWeight > spec.maxNetWeight) {
    return `Net weight ${reading.netWeight} ${reading.unit} exceeds maximum ${spec.maxNetWeight} ${reading.unit}.`
  }
  return undefined
}

/** Validates a weigh scale reading against expected unit, stability, tare, and min/max bounds. */
export function validateScaleWeightReading(
  reading: ScaleWeightReading | undefined,
  spec?: ScaleWeightFieldSpec,
): ScaleValidationResult {
  if (reading === undefined) {
    return { valid: false, reason: 'Capture a weigh scale reading before continuing.' }
  }
  if (spec?.requireStable !== false && !reading.stable) {
    return { valid: false, reason: 'Scale reading is unstable. Wait for scale motion to settle.' }
  }
  if (spec !== undefined && reading.unit !== spec.expectedUnit) {
    return {
      valid: false,
      reason: `Scale unit mismatch: received ${reading.unit}, expected ${spec.expectedUnit}.`,
    }
  }
  const boundError = checkScaleWeightBounds(reading, spec)
  return boundError === undefined ? { valid: true } : { valid: false, reason: boundError }
}

/** Formats a scale weight reading concisely for operator badges and summaries. */
export function formatScaleWeightSummary(reading: ScaleWeightReading): string {
  const status = reading.stable ? 'Stable' : 'Unstable'
  const tarePart =
    reading.tareWeight > 0 ? ` (Gross ${reading.grossWeight} − Tare ${reading.tareWeight})` : ''
  return `${reading.netWeight} ${reading.unit}${tarePart} · ${status}`
}
