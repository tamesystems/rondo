// Pure, zero-dependency UHF RFID multi-EPC capture parsing, normalization, and batch merging.
// Preserves leading-zero EPC strings verbatim.

/**
 * Hardware family for a `RfidReaderDriver`.
 * @public
 */
export type RfidReaderDriverKind = 'zebra-rfd40' | 'zebra-rfd8500' | 'generic-rfid'

/**
 * Single UHF RFID tag read emitted by a reader or burst input.
 * @public
 */
export interface RfidTagReading {
  readonly epc: string
  readonly rssiDbm?: number | undefined
  readonly seenAt?: string | undefined
}

/**
 * Filtering, deduplication, and capacity rules for UHF RFID EPC batch capture.
 * @public
 */
export interface RfidBatchOptions {
  /** Optional EPC hex/string prefix filter (e.g. `3034` or `EPC-`). */
  readonly epcPrefix?: string | undefined
  /** Maximum unique EPC tags retained per batch (defaults to 250, capped at 2000). */
  readonly maxTags?: number | undefined
  /** Optional minimum RSSI signal threshold in dBm (e.g. `-65`) to filter distant tags. */
  readonly minRssiDbm?: number | undefined
  /** Deduplicate repeated EPC reads within a burst (defaults to `true`). */
  readonly deduplicate?: boolean | undefined
}

/**
 * Result of merging incoming RFID tag readings into an existing EPC batch.
 * @public
 */
export interface RfidBatchState {
  readonly epcs: readonly string[]
  readonly added: number
  readonly ignored: number
}

/**
 * Platform-neutral UHF RFID reader driver port.
 * @public
 */
export interface RfidReaderDriver {
  readonly kind: RfidReaderDriverKind
  readonly subscribe: (listener: (readings: readonly RfidTagReading[]) => void) => () => void
  readonly emitBurst: (epcs: readonly (string | RfidTagReading)[]) => void
  readonly dispose: () => void
}

const DEFAULT_MAX_RFID_TAGS = 250
const HARD_MAX_RFID_TAGS = 2000

/**
 * Normalizes an EPC string by stripping whitespace and uppercasing while preserving leading zeros.
 * @public
 */
export function normalizeRfidEpc(raw: string): string {
  return raw.trim().replace(/\s+/g, '').toUpperCase()
}

/**
 * Parses newline-, comma-, or semicolon-delimited EPC strings into normalized tag readings.
 * @public
 */
export function parseRfidBurstInput(raw: string): readonly RfidTagReading[] {
  return raw
    .split(/[\r\n,;]+/)
    .map((part) => normalizeRfidEpc(part))
    .filter((epc) => epc !== '')
    .map((epc) => ({ epc }))
}

/**
 * Coerces a persisted or serialized RFID batch value into an array of normalized EPC strings.
 * @public
 */
export function readRfidBatchState(value: unknown): readonly string[] {
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      .map((item) => normalizeRfidEpc(item))
  }
  if (typeof value === 'string' && value.trim() !== '') {
    return parseRfidBurstInput(value).map((reading) => reading.epc)
  }
  return []
}

interface AcceptContext {
  readonly prefix: string
  readonly minRssi: number | undefined
  readonly deduplicate: boolean
  readonly seen: ReadonlySet<string>
  readonly currentCount: number
  readonly maxTags: number
}

function shouldAcceptRfidReading(
  reading: RfidTagReading,
  epc: string,
  context: AcceptContext,
): boolean {
  if (context.prefix !== '' && !epc.startsWith(context.prefix)) {
    return false
  }
  if (
    context.minRssi !== undefined &&
    reading.rssiDbm !== undefined &&
    Number.isFinite(reading.rssiDbm) &&
    reading.rssiDbm < context.minRssi
  ) {
    return false
  }
  if (context.deduplicate && context.seen.has(epc)) {
    return false
  }
  return context.currentCount < context.maxTags
}

/**
 * Merges incoming UHF RFID readings into an existing EPC batch with prefix, RSSI, deduplication,
 * and maximum tag capacity enforcement.
 * @public
 */
export function mergeRfidBatch(
  existing: readonly string[],
  incoming: readonly (string | RfidTagReading)[],
  options?: RfidBatchOptions,
): RfidBatchState {
  const deduplicate = options?.deduplicate !== false
  const prefix = options?.epcPrefix ? normalizeRfidEpc(options.epcPrefix) : ''
  const maxTags = Math.max(
    1,
    Math.min(HARD_MAX_RFID_TAGS, options?.maxTags ?? DEFAULT_MAX_RFID_TAGS),
  )
  const minRssi = options?.minRssiDbm

  const result = existing.map((epc) => normalizeRfidEpc(epc)).filter((epc) => epc !== '')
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
