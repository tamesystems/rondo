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
