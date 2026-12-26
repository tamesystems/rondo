import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import { hasLintErrors, lintStackSpec } from './lint.ts'
import { HELD_ORDERS_STACK, SAMPLE_STACKS } from './samples.ts'
import { parseStackSpec, type StackSpec } from './spec.ts'
import { createStarterStack } from './starter.ts'
import { applyStackPatch, type StackPatch } from './stack-patch.ts'

// Property-based fuzzing for `applyStackPatch`, `parseStackSpec`, `lintStackSpec`, and
// `createStarterStack`: every accepted patch must round-trip through JSON + `parseStackSpec`
// without throwing or corrupting the StackSpec structure.

const safeIdent = fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9_]{1,14}$/)
const safeText = fc.string({ minLength: 1, maxLength: 30 }).filter((s) => s.trim().length > 0)

function patchArbitrary(): fc.Arbitrary<StackPatch> {
  return fc.oneof(
    fc.record({
      op: fc.constant('setMeta' as const),
      title: safeText,
      subtitle: fc.option(safeText, { nil: undefined }),
      description: fc.option(safeText, { nil: undefined }),
    }),
    fc.record({
      op: fc.constant('setUrlParams' as const),
      keys: fc.array(safeIdent, { maxLength: 4 }),
    }),
    fc.record({
      op: fc.constant('setInitialValue' as const),
      key: safeIdent,
      value: fc.oneof(fc.string({ maxLength: 20 }), fc.integer({ min: 0, max: 100 }), fc.boolean()),
    }),
    fc.record({
      op: fc.constant('addCard' as const),
      card: fc.record({
        id: safeIdent,
        title: safeText,
        blocks: fc.constant([] as const),
      }),
    }),
    fc.record({
      op: fc.constant('addBlock' as const),
      cardId: fc.constant('held-orders'),
      block: fc.oneof(
        fc.record({
          kind: fc.constant('banner' as const),
          id: safeIdent,
          tone: fc.constantFrom('info' as const, 'warning' as const, 'success' as const),
          message: safeText,
        }),
        fc.record({
          kind: fc.constant('metrics' as const),
          id: safeIdent,
          items: fc.constant([
            {
              id: 'm1',
              label: 'Total',
              rowsPath: 'orders',
              aggregate: 'count' as const,
              format: 'number' as const,
            },
          ]),
        }),
        fc.record({
          kind: fc.constant('fileUpload' as const),
          id: safeIdent,
          title: safeText,
          targetStateKey: safeIdent,
        }),
      ),
    }),
    fc.record({
      op: fc.constant('setOrchestration' as const),
      key: safeIdent,
      binding: fc.record({
        name: safeIdent,
        label: safeText,
        mode: fc.constantFrom('query' as const, 'mutation' as const),
        inputFormat: fc.constantFrom('inputs' as const, 'generic' as const),
        confirmMessage: fc.constant('Confirm action?'),
      }),
    }),
    fc.record({
      op: fc.constant('addFormField' as const),
      cardId: fc.constant('held-orders'),
      formId: fc.constant('filter-form'),
      field: fc.record({
        id: safeIdent,
        kind: fc.constantFrom(
          'text' as const,
          'textarea' as const,
          'number' as const,
          'date' as const,
          'switch' as const,
        ),
        label: safeText,
        stateKey: safeIdent,
      }),
    }),
    fc.record({
      op: fc.constant('addTableColumn' as const),
      cardId: fc.constant('held-orders'),
      tableId: fc.constant('orders-table'),
      column: fc.record({
        key: safeIdent,
        label: safeText,
        format: fc.constantFrom(
          undefined,
          'currency' as const,
          'number' as const,
          'percent' as const,
          'date' as const,
        ),
      }),
    }),
  )
}

describe('StackSpec patch & starter property-based fuzzing', () => {
  it('never throws on arbitrary patch sequences and every accepted result round-trips through parseStackSpec', async () => {
    await fc.assert(
      fc.property(fc.array(patchArbitrary(), { minLength: 1, maxLength: 15 }), (patches) => {
        let current: StackSpec = HELD_ORDERS_STACK
        for (const patch of patches) {
          const result = applyStackPatch(current, patch)
          if (result.ok) {
            const cloned: unknown = JSON.parse(JSON.stringify(result.spec))
            const parsed = parseStackSpec(cloned)
            expect(parsed.ok).toBe(true)
            current = result.spec
          } else {
            expect(result.errors.length).toBeGreaterThan(0)
          }
        }
      }),
      { numRuns: 100, seed: 2026 },
    )
  })

  it('guarantees every built-in sample and every generated starter Stack passes parseStackSpec and lintStackSpec with zero errors', async () => {
    for (const sample of SAMPLE_STACKS) {
      expect(parseStackSpec(sample).ok).toBe(true)
      expect(hasLintErrors(lintStackSpec(sample))).toBe(false)
    }

    await fc.assert(
      fc.property(
        safeIdent,
        safeText,
        fc.constantFrom('query' as const, 'mutation' as const),
        fc.constantFrom('inputs' as const, 'generic' as const),
        fc.array(
          fc.record({
            name: safeIdent,
            type: fc.constantFrom('String', 'Numeric', 'Date', 'Boolean'),
          }),
          { maxLength: 6 },
        ),
        (orchName, title, mode, inputFormat, inputs) => {
          const spec = createStarterStack(
            {
              name: orchName,
              description: '',
              inputFormat,
              inputs,
            },
            { mode, title },
          )
          expect(parseStackSpec(spec).ok).toBe(true)
          expect(hasLintErrors(lintStackSpec(spec))).toBe(false)
        },
      ),
      { numRuns: 80, seed: 2027 },
    )
  })
})
