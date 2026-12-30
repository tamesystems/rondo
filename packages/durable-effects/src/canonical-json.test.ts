import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  canonicalJson,
  canonicalizeJsonValue,
  deepFreezeValue,
  fnv1aHex,
  freezeCanonicalJson,
  parseWireJsonValue,
  runDurableEffect,
  stableBytesDigest,
  stableHash64,
} from './index.ts'
import { createMemoryJournalStore } from './testing.ts'

type Outcome = { readonly returned: unknown } | { readonly threw: string; readonly message: string }

// Records a throw as data so a wrong exception fails an assertion instead of crashing the test.
function outcomeOf(run: () => unknown): Outcome {
  try {
    return { returned: run() }
  } catch (caught: unknown) {
    return caught instanceof Error
      ? { threw: caught.name, message: caught.message }
      : { threw: typeof caught, message: String(caught) }
  }
}

describe('Tier-0 canonical-json & frozen claim payload authority (R6.4b)', () => {
  it('sorts object keys by locale-independent UTF-16 code units and omits undefined properties', () => {
    const a = { b: 1, A: 2, a: 3, drop: undefined, nested: { z: true, Z: false } }
    const b = { nested: { Z: false, z: true }, a: 3, A: 2, b: 1 }
    expect(canonicalJson(a)).toBe('{"A":2,"a":3,"b":1,"nested":{"Z":false,"z":true}}')
    expect(canonicalJson(a)).toBe(canonicalJson(b))
    expect(canonicalJson(undefined)).toBe('null')
  })

  it('serializes nested integer-like keys in UTF-16 order', () => {
    expect(canonicalJson([{ '2': true, '10': false }])).toBe('[{"10":false,"2":true}]')
  })

  it('serializes top-level integer-like, "__proto__" and string keys in UTF-16 order', () => {
    const value = JSON.parse('{"b":1,"10":2,"__proto__":{"2":3,"1":4},"2":5,"A":6}') as unknown
    expect(canonicalJson(value)).toBe('{"10":2,"2":5,"A":6,"__proto__":{"1":4,"2":3},"b":1}')
    expect(canonicalJson(Object.assign(Object.create(null), { '2': 'x', '1': 'y' }))).toBe(
      '{"1":"y","2":"x"}',
    )
    expect(canonicalJson({})).toBe('{}')
    expect(canonicalJson([])).toBe('[]')
  })

  it('serializes primitives and omitted members with JSON.stringify semantics', () => {
    expect(canonicalJson('a"b')).toBe('"a\\"b"')
    expect(canonicalJson(-0)).toBe('0')
    expect(canonicalJson(Number.NaN)).toBe('null')
    expect(canonicalJson(true)).toBe('true')
    expect(canonicalJson(null)).toBe('null')
    expect(canonicalJson(() => 1)).toBe('null')
    expect(canonicalJson(Symbol('s'))).toBe('null')
    expect(canonicalJson({ f: () => 1, s: Symbol('s'), u: undefined, k: 1 })).toBe('{"k":1}')
    expect(canonicalJson({ f: () => 1 })).toBe('{}')
    expect(canonicalJson([undefined, () => 1, Symbol('s'), Number.POSITIVE_INFINITY])).toBe(
      '[null,null,null,null]',
    )
    const sparse: number[] = []
    sparse[0] = 1
    sparse[2] = 2
    expect(canonicalJson(sparse)).toBe('[1,null,2]')
    expect(() => canonicalJson({ n: 1n })).toThrow(TypeError)
  })

  it('serializes non-plain objects natively and passes the member key to toJSON', () => {
    const date = new Date(Date.UTC(2026, 0, 2))
    expect(canonicalJson({ d: date, a: [date] })).toBe(
      '{"a":["2026-01-02T00:00:00.000Z"],"d":"2026-01-02T00:00:00.000Z"}',
    )
    const bytes = new Uint8Array(Array.from({ length: 11 }, (_, index) => index))
    expect(canonicalJson({ bytes })).toBe(`{"bytes":${JSON.stringify(bytes)}}`)
    expect(canonicalJson([new Map([['k', 1]]), Object(2), Object('s')])).toBe('[{},2,"s"]')

    class Keyed {
      readonly z = 1
      readonly a = 2
      toJSON(key: string): string {
        return `key:${key}`
      }
    }
    expect(canonicalJson({ __proto__x: new Keyed(), list: [new Keyed()] })).toBe(
      '{"__proto__x":"key:__proto__x","list":["key:0"]}',
    )
    expect(canonicalJson(new Keyed())).toBe('"key:"')
    expect(canonicalJson({ out: { z: 1, toJSON: (key: string) => ({ key }) } })).toBe(
      '{"out":{"key":"out"}}',
    )
    expect(canonicalJson({ out: { toJSON: () => undefined }, k: 1 })).toBe('{"k":1}')
  })

  it('matches JSON.stringify over a code-unit-ordered view for arbitrary values (fast-check)', async () => {
    // Test-only reference: the previous Proxy-based serializer, which the kernel may not use.
    function orderedView(value: unknown): unknown {
      if (value === null || typeof value !== 'object') {
        return value
      }
      if (Array.isArray(value)) {
        return value.map(orderedView)
      }
      const proto: unknown = Object.getPrototypeOf(value)
      if (proto !== Object.prototype && proto !== null) {
        return value
      }
      const record = value as Record<string, unknown>
      const keys = Object.keys(record).sort()
      const view: Record<string, unknown> = {}
      for (const key of keys) {
        if (record[key] !== undefined) {
          Object.defineProperty(view, key, {
            value: orderedView(record[key]),
            enumerable: true,
            writable: true,
            configurable: true,
          })
        }
      }
      return new Proxy(view, { ownKeys: () => keys })
    }
    await fc.assert(
      fc.property(
        fc.anything({
          key: fc.oneof(
            fc.string(),
            fc.constantFrom('__proto__', '0', '1', '2', '10', '-1', '01', '4294967295'),
          ),
          withBoxedValues: true,
          withDate: true,
          withMap: true,
          withNullPrototype: true,
          withObjectString: true,
          withSet: true,
          withSparseArray: true,
          withTypedArray: true,
          withBigInt: true,
        }),
        (value) => {
          const expected = outcomeOf(() => JSON.stringify(orderedView(value)) ?? 'null')
          expect(outcomeOf(() => canonicalJson(value))).toEqual(expected)
        },
      ),
      { numRuns: 500 },
    )
  })

  it('canonicalizes into fresh ordinary objects and arrays while returning non-plain values as-is', () => {
    const date = new Date(0)
    const nested = { b: 1, a: undefined }
    const source = { z: [nested, date], '10': 'ten', '2': 'two', y: undefined }
    const canonical = canonicalizeJsonValue(source) as Record<string, unknown>
    expect(Object.keys(canonical)).toEqual(['2', '10', 'z'])
    const list = canonical['z'] as unknown[]
    expect(list).not.toBe(source.z)
    expect(list[0]).not.toBe(nested)
    expect(list[0]).toEqual({ b: 1 })
    expect(Object.keys(list[0] as object)).toEqual(['b'])
    expect(list[1]).toBe(date)
    expect(Object.isFrozen(canonical)).toBe(false)
    expect(canonicalizeJsonValue('s')).toBe('s')
    expect(canonicalizeJsonValue(null)).toBeNull()
    const protoKey = canonicalizeJsonValue(JSON.parse('{"__proto__":1}')) as object
    expect(Object.hasOwn(protoKey, '__proto__')).toBe(true)
    expect(Object.getPrototypeOf(protoKey)).toBe(Object.prototype)
  })

  it('accepts primitives in every entry point without throwing', () => {
    for (const [value, encoded] of [
      [undefined, 'null'],
      [null, 'null'],
      ['s', '"s"'],
      [1.5, '1.5'],
      [false, 'false'],
    ] as const) {
      expect(outcomeOf(() => canonicalJson(value))).toEqual({ returned: encoded })
      expect(outcomeOf(() => canonicalizeJsonValue(value))).toEqual({ returned: value })
      expect(outcomeOf(() => deepFreezeValue(value))).toEqual({ returned: value })
    }
    for (const value of [null, 's', 1.5, false, 0]) {
      expect(outcomeOf(() => parseWireJsonValue(value))).toEqual({ returned: value })
    }
    expect(outcomeOf(() => parseWireJsonValue({ a: [1, 'x', false, null] }))).toEqual({
      returned: { a: [1, 'x', false, null] },
    })
  })

  it('enforces wire depth and node limits at their exact boundaries', () => {
    const depthError = (limit: number) => ({
      threw: 'RangeError',
      message: `Wire JSON value exceeds maximum nesting depth (${limit}).`,
    })
    const nodeError = (limit: number) => ({
      threw: 'RangeError',
      message: `Wire JSON value exceeds maximum node count (${limit}).`,
    })
    expect(outcomeOf(() => parseWireJsonValue({ a: { b: 1 } }, { maxDepth: 2 }))).toEqual({
      returned: { a: { b: 1 } },
    })
    expect(outcomeOf(() => parseWireJsonValue({ a: { b: { c: 1 } } }, { maxDepth: 2 }))).toEqual(
      depthError(2),
    )
    expect(outcomeOf(() => parseWireJsonValue([[1]], { maxDepth: 2 }))).toEqual({
      returned: [[1]],
    })
    expect(outcomeOf(() => parseWireJsonValue([[1]], { maxDepth: 1 }))).toEqual(depthError(1))
    expect(outcomeOf(() => parseWireJsonValue(1, { maxDepth: 1, maxNodes: 1 }))).toEqual({
      returned: 1,
    })
    expect(outcomeOf(() => parseWireJsonValue([1, 2], { maxNodes: 3 }))).toEqual({
      returned: [1, 2],
    })
    expect(outcomeOf(() => parseWireJsonValue([1, 2, 3], { maxNodes: 3 }))).toEqual(nodeError(3))
    expect(outcomeOf(() => parseWireJsonValue({ a: 1, b: 2 }, { maxNodes: 3 }))).toEqual({
      returned: { a: 1, b: 2 },
    })
    for (const invalid of [0, -1, 1.5, Number.NaN]) {
      expect(outcomeOf(() => parseWireJsonValue(1, { maxDepth: invalid }))).toEqual({
        threw: 'RangeError',
        message: 'Wire JSON maxDepth must be a positive integer.',
      })
      expect(outcomeOf(() => parseWireJsonValue(1, { maxNodes: invalid }))).toEqual({
        threw: 'RangeError',
        message: 'Wire JSON maxNodes must be a positive integer.',
      })
    }
    expect(outcomeOf(() => parseWireJsonValue([1, undefined]))).toEqual({
      threw: 'TypeError',
      message: 'Wire JSON array cannot contain undefined entries.',
    })
  })

  it('returns canonical clones whose properties stay writable and configurable', () => {
    const canonical = canonicalizeJsonValue({ b: 1, a: 2 }) as Record<string, unknown>
    expect(Reflect.set(canonical, 'a', 3)).toBe(true)
    expect(Reflect.deleteProperty(canonical, 'b')).toBe(true)
    expect(canonical).toEqual({ a: 3 })
  })

  it('matches pinned FNV-1a digests for strings and bytes', () => {
    expect(fnv1aHex('')).toBe('811c9dc5')
    expect(fnv1aHex('a')).toBe('e40c292c')
    expect(fnv1aHex('foobar')).toBe('bf9cf968')
    expect(fnv1aHex('hello', 0x9e3779b1)).toBe('0652fb1f')
    expect(stableHash64('hello')).toBe('4f9f2cabf509cd40')
    expect(stableHash64('hello', 'x')).toBe('4f9f2caba2c3ffbb')
    expect(stableBytesDigest(new Uint8Array([]))).toBe('fnv1a64:0:811c9dc59e3779b1')
    expect(stableBytesDigest(new Uint8Array([10, 20, 30, 40]))).toBe('fnv1a64:4:d762f3057e625649')
    const wrapping = new Uint8Array(Array.from({ length: 300 }, (_, index) => index & 0xff))
    expect(stableBytesDigest(wrapping)).toBe('fnv1a64:300:32b4a3f9324e22d5')
  })

  it('freezes children reached through a frozen parent', () => {
    const child = {}
    deepFreezeValue(Object.freeze({ child }))
    expect(Object.isFrozen(child)).toBe(true)
  })

  it('freezes a cyclic graph in place', () => {
    const children: unknown[] = []
    const parent = { children }
    children.push(parent)
    expect(deepFreezeValue(parent)).toBe(parent)
    expect(Object.isFrozen(parent)).toBe(true)
    expect(Object.isFrozen(children)).toBe(true)
  })

  it('counts omitted properties against the traversal budget', () => {
    const wide = Object.fromEntries(Array.from({ length: 256 }, (_, i) => [String(i), undefined]))
    expect(() => parseWireJsonValue(wide, { maxNodes: 1 })).toThrow(RangeError)
    expect(parseWireJsonValue({ x: undefined }, { maxNodes: 2 })).toEqual({})
  })

  it('rejects an over-budget object before reading its properties', () => {
    const wide = {
      get a() {
        throw new Error('read before checking width')
      },
      b: true,
    }
    expect(() => parseWireJsonValue(wide, { maxNodes: 1 })).toThrow(RangeError)
  })

  it('produces identical canonicalJson across arbitrary key permutations (fast-check)', async () => {
    await fc.assert(
      fc.property(
        fc.dictionary(
          fc.string({ minLength: 1, maxLength: 8 }),
          fc.oneof(fc.integer(), fc.string(), fc.boolean()),
        ),
        (obj) => {
          const reversed: Record<string, unknown> = {}
          for (const key of Object.keys(obj).reverse()) {
            reversed[key] = obj[key]
          }
          expect(canonicalJson(obj)).toBe(canonicalJson(reversed))
        },
      ),
      { numRuns: 100 },
    )
  })

  it('deeply clones and freezes canonical JSON without sharing mutable references or throwing on Uint8Array', () => {
    const source = { b: [1, { y: 'orig', x: 2 }], a: 'hello' }
    const frozen = freezeCanonicalJson(source)
    source.a = 'mutated'
    ;(source.b[1] as { y: string }).y = 'mutated'

    expect(frozen).toEqual({ a: 'hello', b: [1, { x: 2, y: 'orig' }] })
    expect(Object.isFrozen(frozen)).toBe(true)
    expect(Object.isFrozen(frozen.b)).toBe(true)
    expect(Object.isFrozen(frozen.b[1])).toBe(true)
    expect(() => {
      ;(frozen as { a: string }).a = 'tamper'
    }).toThrow(TypeError)

    const bytes = new Uint8Array([1, 2, 3])
    expect(deepFreezeValue(bytes)).toBe(bytes)
    expect(canonicalizeJsonValue(bytes)).toBe(bytes)
  })

  it('computes deterministic FNV-1a string and binary byte digests sensitive to single-byte edits', () => {
    expect(fnv1aHex('hello')).toMatch(/^[0-9a-f]{8}$/)
    expect(stableHash64('hello')).toMatch(/^[0-9a-f]{16}$/)
    expect(stableHash64('hello')).not.toBe(stableHash64('hello!'))

    const orig = new Uint8Array([10, 20, 30, 40])
    const flipped = new Uint8Array([10, 21, 30, 40])
    const swapped = new Uint8Array([20, 10, 30, 40])
    const truncated = new Uint8Array([10, 20, 30])
    const dOrig = stableBytesDigest(orig)
    expect(dOrig).toMatch(/^fnv1a64:4:[0-9a-f]{16}$/)
    expect(dOrig).toBe(stableBytesDigest(new Uint8Array([10, 20, 30, 40])))
    expect(dOrig).not.toBe(stableBytesDigest(flipped))
    expect(dOrig).not.toBe(stableBytesDigest(swapped))
    expect(dOrig).not.toBe(stableBytesDigest(truncated))
  })

  it('freezes claim payloads inside runDurableEffect so caller mutations cannot alter persisted or in-flight attempts', async () => {
    const store = createMemoryJournalStore({ durability: 'strict' })
    const mutablePayload = { order: 'SO-1', nested: { qty: 5 } }
    let observedInDispatch: unknown
    await runDurableEffect({
      store,
      scopeKey: 'canon:freeze-claim',
      payload: mutablePayload,
      dispatch: async (attempt) => {
        mutablePayload.order = 'TAMPERED'
        mutablePayload.nested.qty = 999
        observedInDispatch = attempt.payload
        expect(Object.isFrozen(attempt)).toBe(true)
        expect(Object.isFrozen(attempt.payload)).toBe(true)
        expect(Object.isFrozen(attempt.payload.nested)).toBe(true)
        expect(attempt.payload).toEqual({ nested: { qty: 5 }, order: 'SO-1' })
        return { outcome: 'confirmed', output: 'ok' }
      },
    })
    expect(observedInDispatch).toEqual({ nested: { qty: 5 }, order: 'SO-1' })
  })

  it('preserves own "__proto__" keys without prototype pollution and fails closed on non-JSON wire values (R6.4d-0)', () => {
    const parsedProto = JSON.parse('{"__proto__":{"x":1},"a":2}') as Record<string, unknown>
    expect(canonicalJson(parsedProto)).toBe('{"__proto__":{"x":1},"a":2}')

    const wire = parseWireJsonValue(parsedProto) as Record<string, unknown>
    expect(Object.hasOwn(wire, '__proto__')).toBe(true)
    expect(Object.getPrototypeOf(wire)).toBe(Object.prototype)
    expect(Object.isFrozen(wire)).toBe(true)
    expect(JSON.stringify(wire)).toBe('{"__proto__":{"x":1},"a":2}')
    expect(({} as Record<string, unknown>)['x']).toBeUndefined()

    // Rejects mutable Uint8Array, Date, Map, Set, non-finite numbers, undefined in arrays, cycles, and depth overflow.
    expect(() => parseWireJsonValue(new Uint8Array([1, 2]))).toThrow(TypeError)
    expect(() => freezeCanonicalJson({ bytes: new Uint8Array([1, 2]) })).toThrow(TypeError)
    expect(() => parseWireJsonValue(new Date())).toThrow(TypeError)
    expect(() => parseWireJsonValue(new Map())).toThrow(TypeError)
    expect(() => parseWireJsonValue(new Set())).toThrow(TypeError)
    expect(() => parseWireJsonValue(Number.NaN)).toThrow(TypeError)
    expect(() => parseWireJsonValue(Number.POSITIVE_INFINITY)).toThrow(TypeError)
    expect(() => parseWireJsonValue([1, undefined, 2])).toThrow(TypeError)
    expect(() => parseWireJsonValue(() => 1)).toThrow(TypeError)
    expect(() => parseWireJsonValue(Symbol('s'))).toThrow(TypeError)

    const cyclic: Record<string, unknown> = {}
    cyclic['self'] = cyclic
    expect(() => parseWireJsonValue(cyclic)).toThrow(/circular/i)

    expect(() => parseWireJsonValue({ a: { b: { c: 1 } } }, { maxDepth: 2 })).toThrow(RangeError)
    expect(() => parseWireJsonValue([1, 2, 3, 4], { maxNodes: 3 })).toThrow(RangeError)
  })
})
