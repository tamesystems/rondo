// Single Tier-0 authority for locale-independent canonical JSON serialization, deep-frozen
// canonical clones, and deterministic FNV-1a string/byte digests. Pure and zero-dependency.

const FNV1A_OFFSET_BASIS = 0x811c9dc5
const FNV1A_SECONDARY_SEED = 0x9e3779b1
const FNV1A_PRIME = 0x01000193

function compareCodeUnits(a: string, b: string): number {
  if (a < b) {
    return -1
  }
  return a > b ? 1 : 0
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Recursively clones arrays and plain objects into a deterministic, locale-independent
 * UTF-16 code-unit key order, omitting `undefined` object properties (matching `JSON.stringify`).
 *
 * @public
 */
export function canonicalizeJsonValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonValue(item))
  }
  if (!isPlainRecord(value)) {
    return value
  }
  const keys = Object.keys(value).sort(compareCodeUnits)
  const sorted: Record<string, unknown> = {}
  for (const key of keys) {
    const entry = value[key]
    if (entry !== undefined) {
      sorted[key] = canonicalizeJsonValue(entry)
    }
  }
  return sorted
}

/**
 * Serializes `value` to a deterministic, locale-independent canonical JSON string with keys
 * sorted by UTF-16 code units.
 *
 * @public
 */
export function canonicalJson(value: unknown): string {
  const encoded = JSON.stringify(canonicalizeJsonValue(value))
  return encoded ?? 'null'
}

/**
 * Recursively freezes arrays and plain objects in place without throwing on typed arrays or
 * already-frozen graphs.
 *
 * @public
 */
export function deepFreezeValue<T>(value: T): T {
  if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value)) {
    return value
  }
  if (Object.isFrozen(value)) {
    return value
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreezeValue(item)
    }
    return Object.freeze(value)
  }
  if (isPlainRecord(value)) {
    for (const entry of Object.values(value)) {
      deepFreezeValue(entry)
    }
    return Object.freeze(value)
  }
  return value
}

/**
 * Returns a fresh, canonicalized, deeply frozen clone of `value` with zero shared mutable
 * array/object references back to the caller.
 *
 * @public
 */
export function freezeCanonicalJson<T>(value: T): T {
  return deepFreezeValue(canonicalizeJsonValue(value)) as T
}

/**
 * Computes a deterministic 32-bit FNV-1a digest over a string's UTF-16 code units as 8 lowercase
 * hex characters.
 *
 * @public
 */
export function fnv1aHex(input: string, seed: number = FNV1A_OFFSET_BASIS): string {
  let hash = seed >>> 0
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, FNV1A_PRIME)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * Computes a deterministic 64-bit dual-pass FNV-1a digest over a string as 16 lowercase hex
 * characters.
 *
 * @public
 */
export function stableHash64(input: string, domain = 'r62a'): string {
  const hi = fnv1aHex(input, FNV1A_OFFSET_BASIS)
  const lo = fnv1aHex(`${domain}|${input}`, FNV1A_SECONDARY_SEED)
  return `${hi}${lo}`
}

/**
 * Computes a deterministic, pure content digest over raw binary bytes (`Uint8Array`) binding
 * exact byte length and dual-pass FNV-1a hashes.
 *
 * @public
 */
export function stableBytesDigest(bytes: Uint8Array): string {
  let hi = FNV1A_OFFSET_BASIS >>> 0
  let lo = (FNV1A_SECONDARY_SEED ^ bytes.byteLength) >>> 0
  for (let i = 0; i < bytes.byteLength; i += 1) {
    const b = bytes[i] ?? 0
    hi ^= b
    hi = Math.imul(hi, FNV1A_PRIME)
    lo ^= (b + ((i + 1) & 0xff)) & 0xff
    lo = Math.imul(lo, FNV1A_PRIME)
  }
  const hiHex = (hi >>> 0).toString(16).padStart(8, '0')
  const loHex = (lo >>> 0).toString(16).padStart(8, '0')
  return `fnv1a64:${bytes.byteLength}:${hiHex}${loHex}`
}
