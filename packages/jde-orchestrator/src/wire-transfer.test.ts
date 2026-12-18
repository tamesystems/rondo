import { describe, expect, expectTypeOf, it } from 'vite-plus/test'

import {
  applyWirePatch,
  applyWirePatches,
  diffWireTrees,
  type WirePatch,
  type WirePathSegment,
} from './index.ts'

const movedRow = {
  name: 'Moved Step',
  type: 'FutureKind',
  transformations: [{ mapFrom: 'Lot', input: 'Line', custom: null }],
  vendorFlag: true,
  nested: { list: [1, null, 'x'] },
}

const laterRule = {
  name: 'Later Rule',
  type: 'Rule',
  trueActions: [],
}

describe('M10 E3 WirePatch transfer', () => {
  it('moves a raw row verbatim and resolves the destination after removal', () => {
    const raw = { steps: [movedRow, laterRule] }
    const patch: WirePatch = {
      op: 'transfer',
      fromPath: ['steps'],
      fromIndex: 0,
      path: ['steps', 0, 'falseActions'],
      index: 0,
    }
    const next = applyWirePatch(raw, patch)
    expect(next).toEqual({
      steps: [{ ...laterRule, falseActions: [movedRow] }],
    })
    const moved = (next['steps'] as Record<string, unknown>[])[0]?.['falseActions'] as Record<
      string,
      unknown
    >[]
    expect(moved[0]).toEqual(movedRow)
    expect(Object.hasOwn(moved[0] ?? {}, 'id')).toBe(false)
    expect(raw).toEqual({ steps: [movedRow, laterRule] })
  })

  it('moves from a Rule true list to its false list without re-encoding the row', () => {
    const raw = {
      orchestrationSteps: [
        {
          id: 'r1',
          name: 'Rule',
          type: 'Rule',
          trueActions: [movedRow],
          falseActions: [],
        },
      ],
    }
    const next = applyWirePatch(raw, {
      op: 'transfer',
      fromPath: ['orchestrationSteps', 0, 'trueActions'],
      fromIndex: 0,
      path: ['orchestrationSteps', 0, 'falseActions'],
      index: 0,
    })
    expect(next).toEqual({
      orchestrationSteps: [
        {
          id: 'r1',
          name: 'Rule',
          type: 'Rule',
          trueActions: [],
          falseActions: [movedRow],
        },
      ],
    })
  })

  it('uses post-removal indices for same-list transfers', () => {
    const raw = { items: ['A', 'B', 'C'] }
    expect(
      applyWirePatch(raw, {
        op: 'transfer',
        fromPath: ['items'],
        fromIndex: 0,
        path: ['items'],
        index: 2,
      }),
    ).toEqual({ items: ['B', 'C', 'A'] })
  })

  it('creates an absent destination list only at index 0 and rejects other indices', () => {
    const raw = { steps: [movedRow, laterRule] }
    expect(
      applyWirePatch(raw, {
        op: 'transfer',
        fromPath: ['steps'],
        fromIndex: 0,
        path: ['steps', 0, 'falseActions'],
        index: 0,
      }),
    ).toEqual({ steps: [{ ...laterRule, falseActions: [movedRow] }] })
    expect(() =>
      applyWirePatch(raw, {
        op: 'transfer',
        fromPath: ['steps'],
        fromIndex: 0,
        path: ['steps', 0, 'falseActions'],
        index: 1,
      }),
    ).toThrow(RangeError)
  })

  it('rejects malformed sources, missing rows, phantom parents, malformed lists and unsafe bounds', () => {
    const invalidRaw = (patch: WirePatch, raw: Record<string, unknown>): void => {
      expect(() => applyWirePatch(raw, patch)).toThrow()
    }
    invalidRaw(
      {
        op: 'transfer',
        fromPath: ['steps'],
        fromIndex: 0,
        path: ['steps', 1, 'falseActions'],
        index: 0,
      },
      { steps: [movedRow, laterRule] },
    )
    invalidRaw(
      {
        op: 'transfer',
        fromPath: ['missing'],
        fromIndex: 0,
        path: ['steps', 0, 'falseActions'],
        index: 0,
      },
      { steps: [movedRow, laterRule] },
    )
    invalidRaw(
      {
        op: 'transfer',
        fromPath: ['steps'],
        fromIndex: 1,
        path: ['steps'],
        index: 0,
      },
      { steps: [movedRow] },
    )
    invalidRaw(
      {
        op: 'transfer',
        fromPath: ['steps'],
        fromIndex: -1,
        path: ['steps'],
        index: 0,
      },
      { steps: [movedRow] },
    )
    invalidRaw(
      {
        op: 'transfer',
        fromPath: ['steps'],
        fromIndex: 0,
        path: ['steps'],
        index: 0,
      },
      { steps: null },
    )
    invalidRaw(
      {
        op: 'transfer',
        fromPath: ['steps'],
        fromIndex: 0,
        path: ['steps', 0, 'falseActions'],
        index: 0,
      },
      { steps: [movedRow, { ...laterRule, falseActions: null }] },
    )
    invalidRaw(
      {
        op: 'transfer',
        fromPath: ['steps'],
        fromIndex: 0,
        path: ['steps', 0, 'ghost', 'falseActions'],
        index: 0,
      },
      { steps: [movedRow, laterRule] },
    )
    invalidRaw(
      {
        op: 'transfer',
        fromPath: ['steps'],
        fromIndex: 0,
        path: ['steps', Number.MAX_SAFE_INTEGER + 1],
        index: 0,
      },
      { steps: [movedRow, laterRule] },
    )
    invalidRaw(
      {
        op: 'transfer',
        fromPath: [{ jsonKey: 'lexDefinition' }, 'items'],
        fromIndex: 0,
        path: ['items'],
        index: 0,
      },
      { items: [movedRow], lexDefinition: '{"items":[{"a":1}]}' },
    )
    invalidRaw(
      {
        op: 'transfer',
        fromPath: ['items'],
        fromIndex: 0,
        path: ['items', { jsonKey: 'x' }],
        index: 0,
      },
      { items: [movedRow] },
    )
    invalidRaw(
      {
        op: 'transfer',
        fromPath: ['items'],
        fromIndex: Number.MAX_SAFE_INTEGER + 1,
        path: ['items'],
        index: 0,
      },
      { items: [movedRow] },
    )
    const encodedPath: readonly WirePathSegment[] = [{ jsonKey: 'lexDefinition' }]
    expect(encodedPath).toHaveLength(1)
  })

  it('moves between lists inside the same JSON string field without touching other keys', () => {
    const raw = {
      name: 'kept',
      lexDefinition: JSON.stringify({
        structure: [{ dict: 'Item' }],
        statements: [
          { type: 'assign', lineNumber: 1, parameters: { target: { dict: 'A' } } },
          { type: 'if', lineNumber: 3, parameters: { if: {} } },
        ],
        opaque: [1, null],
      }),
    }
    const patch: WirePatch = {
      op: 'transfer',
      fromPath: [{ jsonKey: 'lexDefinition' }, 'statements'],
      fromIndex: 0,
      path: [{ jsonKey: 'lexDefinition' }, 'statements', 0, 'parameters', 'if', 'statements'],
      index: 0,
    }
    const next = applyWirePatch(raw, patch)
    expect(next['name']).toBe('kept')
    const decoded = JSON.parse(String(next['lexDefinition'])) as Record<string, unknown>
    expect(decoded).toEqual({
      structure: [{ dict: 'Item' }],
      statements: [
        {
          type: 'if',
          lineNumber: 3,
          parameters: {
            if: {
              statements: [
                { type: 'assign', lineNumber: 1, parameters: { target: { dict: 'A' } } },
              ],
            },
          },
        },
      ],
      opaque: [1, null],
    })
    expect(raw['lexDefinition']).toContain('"lineNumber":1')
  })

  it('publishes nothing when a later patch fails in the same sequence', () => {
    const raw = { steps: [movedRow, laterRule] }
    expect(() =>
      applyWirePatches(raw, [
        { op: 'set', path: ['name'], value: 'changed' },
        {
          op: 'transfer',
          fromPath: ['steps'],
          fromIndex: 99,
          path: ['steps'],
          index: 0,
        },
      ]),
    ).toThrow()
    expect(raw).toEqual({ steps: [movedRow, laterRule] })
  })

  it('exactly inverts only when both lists already existed', () => {
    const raw = {
      steps: [
        {
          id: 'r',
          name: 'Rule',
          type: 'Rule',
          trueActions: [movedRow],
          falseActions: [{ name: 'False Step', type: 'Notification' }],
        },
      ],
    }
    const forward = applyWirePatch(raw, {
      op: 'transfer',
      fromPath: ['steps', 0, 'trueActions'],
      fromIndex: 0,
      path: ['steps', 0, 'falseActions'],
      index: 1,
    })
    const back = applyWirePatch(forward, {
      op: 'transfer',
      fromPath: ['steps', 0, 'falseActions'],
      fromIndex: 1,
      path: ['steps', 0, 'trueActions'],
      index: 0,
    })
    expect(back).toEqual(raw)

    const withAbsent = {
      steps: [{ id: 'r', name: 'Rule', type: 'Rule', trueActions: [movedRow] }],
    }
    const created = applyWirePatch(withAbsent, {
      op: 'transfer',
      fromPath: ['steps', 0, 'trueActions'],
      fromIndex: 0,
      path: ['steps', 0, 'falseActions'],
      index: 0,
    })
    const returned = applyWirePatch(created, {
      op: 'transfer',
      fromPath: ['steps', 0, 'falseActions'],
      fromIndex: 0,
      path: ['steps', 0, 'trueActions'],
      index: 0,
    })
    expect(returned).toEqual({
      steps: [
        {
          id: 'r',
          name: 'Rule',
          type: 'Rule',
          trueActions: [movedRow],
          falseActions: [],
        },
      ],
    })
  })

  it('exposes transfer as an additive public WirePatch union member', () => {
    expectTypeOf<Extract<WirePatch, { readonly op: 'transfer' }>>().toEqualTypeOf<{
      readonly op: 'transfer'
      readonly fromPath: readonly WirePathSegment[]
      readonly fromIndex: number
      readonly path: readonly WirePathSegment[]
      readonly index: number
    }>()
  })
})

describe('wire edit integrity', () => {
  const path = [{ jsonKey: 'j' }, 'items']
  const transfer = { op: 'transfer', fromPath: path, fromIndex: 0, path, index: 0 } as const
  it('validates a no-op transfer without rewriting saved JSON', () => {
    const raw = { j: '{ "items": [1] }' }
    expect(applyWirePatch(raw, transfer)).toEqual(raw)
    expect(() => applyWirePatch(raw, { ...transfer, fromIndex: 1 })).toThrow(RangeError)
  })

  it('refuses to round unrelated embedded integers on edit or transfer', () => {
    const raw = { lexDefinition: '{"vendor":9007199254740993,"x":1}' }
    const patch = { op: 'set', path: [{ jsonKey: 'lexDefinition' }, 'x'], value: 2 } as const
    expect.soft(() => applyWirePatch(raw, patch)).toThrow(/precision/i)
    expect
      .soft(() =>
        applyWirePatch(
          { j: '{"vendor":-9007199254740993,"items":[1,2]}' },
          { ...transfer, index: 1 },
        ),
      )
      .toThrow(/precision/i)
    expect(applyWirePatch(raw, { ...patch, value: 1 })).toEqual(raw)
    expect(applyWirePatch({ lexDefinition: '{"vendor":"9007199254740993","x":1}' }, patch)).toEqual(
      { lexDefinition: '{"vendor":"9007199254740993","x":2}' },
    )
  })

  it('rejects undefined set and insert values explicitly', () => {
    expect
      .soft(() => applyWirePatch({ x: 1 }, { op: 'set', path: ['x'], value: undefined }))
      .toThrow(/undefined/)
    expect
      .soft(() =>
        applyWirePatch({ x: [] }, { op: 'insert', path: ['x'], index: 0, value: undefined }),
      )
      .toThrow(/undefined/)
  })

  it('rejects active cycles but permits shared noncyclic children', () => {
    const cycle = () => {
      const x: Record<string, unknown> = {}
      x.self = x
      return x
    }
    expect.soft(() => diffWireTrees(cycle(), cycle())).toThrow(/cycl/i)
    expect.soft(() => applyWirePatches(cycle(), [])).toThrow(/cycl/i)
    const shared = { n: 1 }
    expect(
      applyWirePatch({ a: shared, b: shared }, { op: 'set', path: ['a', 'n'], value: 2 }),
    ).toEqual({ a: { n: 2 }, b: { n: 1 } })
  })

  it('bounds deeply nested input, embedded documents and patch paths', () => {
    const deep = '['.repeat(100000) + '0' + ']'.repeat(100000)
    expect.soft(() => applyWirePatches({ x: JSON.parse(deep) }, [])).toThrow(/depth/i)
    expect
      .soft(() => applyWirePatch({ j: deep }, { op: 'set', path: [{ jsonKey: 'j' }, 0], value: 1 }))
      .toThrow(/depth/i)
    expect
      .soft(() =>
        applyWirePatch({}, { op: 'set', path: Array<string>(100000).fill('x'), value: 1 }),
      )
      .toThrow(/depth/i)
  })
})
