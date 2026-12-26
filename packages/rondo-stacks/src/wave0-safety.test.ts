import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  analyzeStackDataFlow,
  applyStackPatch,
  lintStackSpec,
  parseStackPatch,
  parseStackPatches,
  parseStackSpec,
  walkStackSpec,
  type StackSpec,
} from './core.ts'

function makeBaseSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'wave0-test', title: 'Wave 0 Safety Test' },
    orchestrations: {
      loadRows: {
        name: 'ORCH_LOAD',
        label: 'Load Rows',
        mode: 'query',
        inputFormat: 'inputs',
      },
    },
    initialState: { rows: [] },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'split',
            id: 'split-outer',
            left: [
              {
                kind: 'section',
                id: 'sec-nested',
                title: 'Nested Section',
                blocks: [
                  {
                    kind: 'banner',
                    id: 'bnr-inside',
                    tone: 'info',
                    message: 'Hello {{step.post.result}}',
                  },
                ],
              },
            ],
            right: [],
          },
        ],
      },
    ],
  }
}

describe('Wave 0 structural safety invariants', () => {
  it('rejects malformed cards[].blocks recursively in parseStackSpec so lint/walk never crash', () => {
    const base = makeBaseSpec()
    const badInputs: readonly unknown[] = [
      { ...base, cards: [{ id: 'c1', title: 'Bad null', blocks: [null] }] },
      { ...base, cards: [{ id: 'c1', title: 'Bad kind', blocks: [{ id: 'b1', kind: 'tabs' }] }] },
      {
        ...base,
        cards: [
          {
            id: 'c1',
            title: 'Section no blocks',
            blocks: [{ id: 's1', kind: 'section', title: 'S' }],
          },
        ],
      },
      {
        ...base,
        cards: [{ id: 'c1', title: 'Table missing fields', blocks: [{ id: 't1', kind: 'table' }] }],
      },
      {
        ...base,
        cards: [
          {
            id: 'c1',
            title: 'Nested bad block',
            blocks: [
              {
                id: 'sp1',
                kind: 'split',
                left: [{ id: 'bad', kind: 'unknown' }],
                right: [],
              },
            ],
          },
        ],
      },
    ]
    for (const candidate of badInputs) {
      const parsed = parseStackSpec(candidate)
      expect(parsed.ok).toBe(false)
    }
  })

  it('keeps schema/stackspec.schema.json aligned on block kind (not type)', () => {
    const schemaPath = resolve(import.meta.dirname, '../schema/stackspec.schema.json')
    const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as {
      $defs?: {
        StackCard?: {
          properties?: {
            blocks?: { items?: { required?: string[]; properties?: Record<string, unknown> } }
          }
        }
      }
    }
    const items = schema.$defs?.StackCard?.properties?.blocks?.items
    expect(items?.required).toEqual(['id', 'kind'])
    expect(items?.properties?.kind).toBeDefined()
    expect(items?.properties?.type).toBeUndefined()
  })

  it('property: any arbitrary JSON that passes parseStackSpec never throws in lintStackSpec or walkStackSpec', async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), (raw) => {
        const parsed = parseStackSpec(raw)
        if (parsed.ok) {
          expect(() => lintStackSpec(parsed.spec)).not.toThrow()
          expect(() => walkStackSpec(parsed.spec, {})).not.toThrow()
        }
      }),
      { numRuns: 200 },
    )
  })

  it('validates untrusted StackPatch payloads cleanly and blocks descendant/missing container moves', () => {
    expect(parseStackPatch(null).ok).toBe(false)
    expect(parseStackPatch({ op: 'nope' }).ok).toBe(false)
    expect(
      parseStackPatch({ op: 'addBlock', cardId: 'main', block: { id: 'b1', kind: 'tabs' } }).ok,
    ).toBe(false)
    expect(parseStackPatches([{ op: 'updateBlock', cardId: 'main' }]).ok).toBe(false)

    const spec = makeBaseSpec()
    // Moving a split into its own descendant section MUST fail and preserve the split intact.
    const selfNested = applyStackPatch(spec, {
      op: 'moveBlockToContainer',
      cardId: 'main',
      blockId: 'split-outer',
      toSectionId: 'sec-nested',
      toIndex: 0,
    })
    expect(selfNested.ok).toBe(false)

    // Moving a block into a nonexistent destination section MUST fail (never strip the block).
    const missingDest = applyStackPatch(spec, {
      op: 'moveBlockToContainer',
      cardId: 'main',
      blockId: 'bnr-inside',
      toSectionId: 'sec-does-not-exist',
      toIndex: 0,
    })
    expect(missingDest.ok).toBe(false)
  })

  it('does not treat {{step.*}} transaction bindings as state reads in analyzeStackDataFlow', () => {
    const report = analyzeStackDataFlow(makeBaseSpec())
    expect(report.byStateKey.step).toBeUndefined()
    expect(report.unwiredReads.some((r) => r.stateKey === 'step')).toBe(false)
  })
})
