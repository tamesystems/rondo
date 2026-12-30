// Single Tier-0 authority for locale-independent canonical JSON serialization, deep-frozen
// canonical clones, and deterministic FNV-1a string/byte digests. Pure and zero-dependency.

const FNV1A_OFFSET_BASIS = 0x811c9dc5
const FNV1A_SECONDARY_SEED = 0x9e3779b1
const FNV1A_PRIME = 0x01000193

const DEFAULT_WIRE_MAX_DEPTH = 32
const DEFAULT_WIRE_MAX_NODES = 10_000

/**
 * Validated primitive value accepted by `parseWireJsonValue`.
 *
 * @public
 */
export type WireJsonPrimitive = string | number | boolean | null

/**
 * Validated, deeply frozen, canonical wire JSON object preserving own keys including `"__proto__"`.
 *
 * @public
 */
export interface WireJsonObject {
  readonly [key: string]: WireJsonValue
}

/**
 * Validated, deeply frozen, canonical wire JSON array.
 *
 * @public
 */
export type WireJsonArray = readonly WireJsonValue[]

/**
 * Validated, deeply frozen, bounded wire JSON value accepted at durable write boundaries.
 *
 * @public
 */
export type WireJsonValue = WireJsonPrimitive | WireJsonArray | WireJsonObject

/**
 * Bounds configuration for `parseWireJsonValue`. The node limit counts the root, array entries
 * and object properties, including omitted undefined values.
 *
 * @public
 */
export interface ParseWireJsonOptions {
  readonly maxDepth?: number | undefined
  readonly maxNodes?: number | undefined
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function defineOwnDataProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

/**
 * Recursively clones arrays and plain objects into a deterministic, locale-independent
 * key order (ordinary objects enumerate integer indices numerically), preserving own data keys and
 * omitting `undefined` object properties (matching `JSON.stringify`).
 *
 * @public
 */
export function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJsonValue)
  }
  if (!isPlainRecord(value)) {
    return value
  }
  const sorted: Record<string, unknown> = {}
  // The default sort compares UTF-16 code units, independent of locale.
  for (const key of Object.keys(value).sort()) {
    const entry = value[key]
    if (entry !== undefined) {
      defineOwnDataProperty(sorted, key, canonicalizeJsonValue(entry))
    }
  }
  return sorted
}

// Serializes one member exactly as `JSON.stringify` would inside its parent, including the key
// passed to `toJSON`. Returns `undefined` when `JSON.stringify` would omit the member.
function serializeNativeMember(key: string, value: unknown): string | undefined {
  const holder = JSON.stringify({ [key]: value })
  return holder === '{}' ? undefined : holder.slice(JSON.stringify(key).length + 2, -1)
}

// Writes plain-object members in UTF-16 key order. `JSON.stringify` alone would list
// integer-like keys first, because ordinary objects enumerate them numerically.
function serializeCanonical(key: string, value: unknown): string | undefined {
  if (Array.isArray(value)) {
    const items: string[] = []
    for (let index = 0; index < value.length; index += 1) {
      items.push(serializeCanonical(String(index), value[index]) ?? 'null')
    }
    return `[${items.join(',')}]`
  }
  if (!isPlainRecord(value) || typeof value['toJSON'] === 'function') {
    return serializeNativeMember(key, value)
  }
  const members: string[] = []
  for (const name of Object.keys(value).sort()) {
    const encoded = serializeCanonical(name, value[name])
    if (encoded !== undefined) {
      members.push(`${JSON.stringify(name)}:${encoded}`)
    }
  }
  return `{${members.join(',')}}`
}

interface WireParseState {
  readonly maxDepth: number
  readonly maxNodes: number
  nodes: number
  readonly ancestors: Set<object>
}

function parseWirePrimitive(value: unknown): WireJsonPrimitive {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError(`Wire JSON value cannot contain non-finite number (${String(value)}).`)
    }
    return value
  }
  throw new TypeError(`Unsupported wire JSON value of type "${typeof value}".`)
}

function reserveWireNodes(state: WireParseState, count: number): void {
  state.nodes += count
  if (state.nodes > state.maxNodes) {
    throw new RangeError(`Wire JSON value exceeds maximum node count (${state.maxNodes}).`)
  }
}

function parseWireNode(value: unknown, depth: number, state: WireParseState): WireJsonValue {
  if (depth > state.maxDepth) {
    throw new RangeError(`Wire JSON value exceeds maximum nesting depth (${state.maxDepth}).`)
  }
  if (value === null || typeof value !== 'object') {
    return parseWirePrimitive(value)
  }
  if (state.ancestors.has(value)) {
    throw new TypeError('Wire JSON value contains a circular reference.')
  }
  if (Array.isArray(value)) {
    state.ancestors.add(value)
    try {
      const items: WireJsonValue[] = []
      for (const item of value) {
        reserveWireNodes(state, 1)
        if (item === undefined) {
          throw new TypeError('Wire JSON array cannot contain undefined entries.')
        }
        items.push(parseWireNode(item, depth + 1, state))
      }
      return Object.freeze(items)
    } finally {
      state.ancestors.delete(value)
    }
  }
  if (!isPlainRecord(value)) {
    throw new TypeError(
      'Wire JSON value contains an unsupported non-plain object (such as Uint8Array, Date, Map, or Set).',
    )
  }
  state.ancestors.add(value)
  try {
    const keys = Object.keys(value)
    reserveWireNodes(state, keys.length)
    keys.sort()
    const out: Record<string, WireJsonValue> = {}
    for (const key of keys) {
      const entry = value[key]
      if (entry !== undefined) {
        defineOwnDataProperty(out, key, parseWireNode(entry, depth + 1, state))
      }
    }
    return Object.freeze(out)
  } finally {
    state.ancestors.delete(value)
  }
}

/**
 * Parses `value` into a bounded, canonical, deeply frozen JSON wire value at the durable write
 * boundary. Preserves all own enumerable data keys (including `"__proto__"`), omits `undefined`
 * object properties, and fails closed (`TypeError` / `RangeError`) on non-finite numbers,
 * `undefined` top-level/array values, functions, symbols, bigints, typed arrays (`Uint8Array`),
 * `Date`/`Map`/`Set`/class instances, cycles, and depth/size overflows.
 *
 * @public
 */
export function parseWireJsonValue(value: unknown, options?: ParseWireJsonOptions): WireJsonValue {
  const maxDepth = options?.maxDepth ?? DEFAULT_WIRE_MAX_DEPTH
  const maxNodes = options?.maxNodes ?? DEFAULT_WIRE_MAX_NODES
  if (!Number.isInteger(maxDepth) || maxDepth < 1) {
    throw new RangeError('Wire JSON maxDepth must be a positive integer.')
  }
  if (!Number.isInteger(maxNodes) || maxNodes < 1) {
    throw new RangeError('Wire JSON maxNodes must be a positive integer.')
  }
  return parseWireNode(value, 0, {
    maxDepth,
    maxNodes,
    nodes: 1,
    ancestors: new Set<object>(),
  })
}

/**
 * Serializes `value` to a deterministic, locale-independent canonical JSON string with keys
 * sorted by UTF-16 code units.
 *
 * @public
 */
export function canonicalJson(value: unknown): string {
  return serializeCanonical('', value) ?? 'null'
}

/**
 * Recursively freezes arrays and plain objects in place without throwing on typed arrays or
 * already-frozen graphs.
 *
 * @public
 */
export function deepFreezeValue<T>(value: T): T {
  const visited = new Set<object>()
  function freeze(node: unknown): void {
    if ((!Array.isArray(node) && !isPlainRecord(node)) || visited.has(node)) {
      return
    }
    visited.add(node)
    for (const child of Object.values(node)) {
      freeze(child)
    }
    Object.freeze(node)
  }
  freeze(value)
  return value
}

/**
 * Returns a fresh, validated, canonicalized, deeply frozen wire JSON clone of `value` with zero
 * shared mutable references back to the caller. Rejects unsupported non-JSON values (such as
 * `Uint8Array`, `Date`, `Map`, `Set`, `NaN`/`Infinity`, functions, symbols, or cycles) before
 * durable persistence or dispatch.
 *
 * @public
 */
export function freezeCanonicalJson<T>(value: T): T {
  return parseWireJsonValue(value) as T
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
