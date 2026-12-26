import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import { type MutationCheckpoint } from './bulk-recovery.ts'
import {
  compareRows,
  evaluateReconcileEvidence,
  extractRowsForCompare,
  isTruncatedJdeReply,
} from './compare.ts'
import { lintStackSpec } from './lint.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

describe('Wave 2.2: Unified compare primitive (freshness guard + bounded read-back evidence)', () => {
  it('detects truncated AIS replies (moreRecords / nextPageLink) as inconclusive and preserves leading zeros', () => {
    expect(isTruncatedJdeReply({ data: { gridData: { summary: { moreRecords: true } } } })).toBe(
      true,
    )
    expect(isTruncatedJdeReply({ nextPageLink: '/jderest/v2/dataservice?page=2' })).toBe(true)
    expect(isTruncatedJdeReply({ rows: [{ item: '00240118' }] })).toBe(false)

    const truncated = compareRows(
      [{ item: '00240118', openQty: 10 }],
      [{ item: '00240118', openQty: 10 }],
      { keys: ['item'], expect: [{ field: 'openQty' }], truncated: true },
    )
    expect(truncated.status).toBe('inconclusive')
    expect(truncated.truncated).toBe(true)

    // Leading zeros must not falsely match stripped numbers.
    const leadingZero = compareRows(
      [{ item: '00240118', openQty: 10 }],
      [{ item: '240118', openQty: 10 }],
      { keys: ['item'] },
    )
    expect(leadingZero.status).toBe('drifted')
  })

  it('aborts pre-submit freshnessCheck as not-sent on drift or truncation before any mutation fires', async () => {
    let liveReply: unknown = {
      rows: [{ lineNumber: '1.000', item: '00240118', openQty: 7 }],
    }
    let postCalls = 0

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wave2-2-freshness', title: 'Wave 2.2 Freshness' },
      orchestrations: {
        getLines: {
          name: 'ORCH_GET_LINES',
          label: 'Get Open Lines',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'rows',
        },
        postReceipt: {
          name: 'ORCH_POST_RECEIPT',
          label: 'Post Receipt',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      initialState: {
        orderNumber: '45120',
        staged: [{ lineNumber: '1.000', item: '00240118', openQty: 10, receiveQty: 5 }],
      },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }

    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        async invoke(name) {
          if (name === 'ORCH_GET_LINES') {
            return liveReply
          }
          postCalls += 1
          return { jde__status: 'SUCCESS' }
        },
      },
    }

    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv('freshness', { effectMode: 'live' }),
    )
    session.sync(spec, e1)
    session.startCurrentCard()

    const submitActions = [
      {
        type: 'freshnessCheck' as const,
        binding: 'getLines',
        inputs: { orderNumber: { $state: 'orderNumber' } },
        stagedRowsPath: 'staged',
        keys: ['lineNumber', 'item'],
        expect: [{ field: 'openQty', mode: 'eq' as const }],
      },
      {
        type: 'callOrchestration' as const,
        binding: 'postReceipt',
        inputs: { orderNumber: { $state: 'orderNumber' } },
      },
    ]

    // 1. Drift (openQty dropped 10 -> 7): halts as not-sent; postReceipt never called.
    const driftOutcome = await session.runActions(submitActions)
    expect(driftOutcome).toBe('halted')
    expect(postCalls).toBe(0)
    expect(session.snapshot.notice?.headline).toContain('not sent')

    // 2. Truncated live reply (moreRecords: true): halts as not-sent; postReceipt never called.
    liveReply = {
      moreRecords: true,
      rows: [{ lineNumber: '1.000', item: '00240118', openQty: 10 }],
    }
    const truncatedOutcome = await session.runActions(submitActions)
    expect(truncatedOutcome).toBe('halted')
    expect(postCalls).toBe(0)
    expect(session.snapshot.notice?.headline).toContain('incomplete')

    // 3. Complete matching reply: freshness passes and postReceipt executes!
    liveReply = {
      moreRecords: false,
      rows: [{ lineNumber: '1.000', item: '00240118', openQty: 10 }],
    }
    const okOutcome = await session.runActions(submitActions)
    expect(okOutcome).toBe('completed')
    expect(postCalls).toBe(1)
  })

  it('produces confirmed / absent / ambiguous evidence in reconcileBinding.match without ever auto-replaying', async () => {
    let checkReply: unknown = {
      rows: [{ lineNumber: '1.000', item: '00240118', openQty: 5 }],
    }
    let writeCalls = 0

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wave2-2-reconcile', title: 'Wave 2.2 Reconcile' },
      orchestrations: {
        postReceipt: {
          name: 'ORCH_POST_RECEIPT',
          label: 'Post Receipt',
          mode: 'mutation',
          inputFormat: 'inputs',
          reconcileBinding: {
            bindingKey: 'checkLines',
            baselineRowsPath: 'openLines',
            match: {
              keys: ['lineNumber', 'item'],
              expect: [{ field: 'openQty', stagedField: 'receiveQty', mode: 'decreasedBy' }],
            },
          },
        },
        checkLines: {
          name: 'ORCH_CHECK_LINES',
          label: 'Check Open Lines',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'rows',
        },
      },
      initialState: {
        openLines: [{ lineNumber: '1.000', item: '00240118', openQty: 10 }],
      },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }

    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        async invoke(name) {
          if (name === 'ORCH_POST_RECEIPT') {
            writeCalls += 1
            throw new OutcomeUnknownError('Connection dropped mid-post')
          }
          return checkReply
        },
      },
    }

    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv('reconcile', { effectMode: 'live' }),
    )
    session.sync(spec, e1)
    session.startCurrentCard()

    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postReceipt',
        inputs: { lineNumber: '1.000', item: '00240118', receiveQty: 5 },
      },
    ])
    expect(writeCalls).toBe(1)
    expect(session.snapshot.pendingReconcile?.status).toBe('uncertain')

    // Case A: Baseline 10 -> live 5 (decreasedBy 5) => confirmed evidence, still locked until operator unlocks!
    await session.checkPendingReconcile()
    expect(session.snapshot.reconcileCheck.phase).toBe('checked')
    expect(session.snapshot.reconcileCheck.verdict).toBe('confirmed')
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(writeCalls).toBe(1)

    // Case B: Baseline 10 -> live 10 (unchanged) => absent evidence, NEVER auto-replays!
    checkReply = { rows: [{ lineNumber: '1.000', item: '00240118', openQty: 10 }] }
    await session.checkPendingReconcile()
    expect(session.snapshot.reconcileCheck.verdict).toBe('absent')
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(writeCalls).toBe(1)

    // Case C: Truncated check reply => ambiguous evidence!
    checkReply = {
      moreRecords: true,
      rows: [{ lineNumber: '1.000', item: '00240118', openQty: 10 }],
    }
    await session.checkPendingReconcile()
    expect(session.snapshot.reconcileCheck.verdict).toBe('ambiguous')

    // Direct helper check: checkpoint without frozen inputs -> ambiguous.
    const withoutInputs = evaluateReconcileEvidence(
      {
        specId: 'without-inputs',
        bindingKey: 'postReceipt',
        orchestration: 'ORCH_POST_RECEIPT',
        label: 'Post',
        inputsSummary: 'qty=5',
        status: 'uncertain',
        message: 'Timeout',
        updatedAt: 1,
      },
      { rows: [] },
      [],
      { keys: ['lineNumber'] },
    )
    expect(withoutInputs.verdict).toBe('ambiguous')
  })

  it('lints freshnessCheck bindings to forbid mutations', () => {
    const badSpec: StackSpec = {
      version: 1,
      meta: { id: 'bad-freshness', title: 'Bad Freshness' },
      orchestrations: {
        writeOp: { name: 'ORCH_WRITE', label: 'Write', mode: 'mutation', inputFormat: 'inputs' },
      },
      initialState: {},
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'actions',
              id: 'acts',
              buttons: [
                {
                  id: 'go',
                  label: 'Go',
                  actions: [
                    {
                      type: 'freshnessCheck',
                      binding: 'writeOp',
                      inputs: {},
                      stagedRowsPath: 'staged',
                      keys: ['id'],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }
    const findings = lintStackSpec(badSpec)
    expect(findings.some((f) => f.code === 'MUTATION_IN_FRESHNESS_CHECK')).toBe(true)
  })

  it('enforces depth caps, tolerance bounds, key validation, payload merging, and inconclusive summaries', () => {
    // Array nesting depth cap in isTruncatedJdeReply (max depth 6).
    const atDepth6 = [[[[[[{ moreRecords: true }]]]]]]
    const beyondDepth6 = [[[[[[[{ moreRecords: true }]]]]]]]
    expect(isTruncatedJdeReply(atDepth6)).toBe(true)
    expect(isTruncatedJdeReply(beyondDepth6)).toBe(false)

    // Non-numeric pre-write baseline fails delta expectation with explicit diagnostic.
    const missingBaseline = compareRows([{ DOCO: '1', QTY: 5 }], [{ DOCO: '1', QTY: 15 }], {
      keys: ['DOCO'],
      baselineRows: [{ DOCO: '1', QTY: 'N/A' }],
      expect: [{ field: 'QTY', mode: 'delta' }],
    })
    expect(missingBaseline.status).toBe('drifted')
    expect(missingBaseline.diffs[0]?.message).toContain('has no numeric pre-write baseline')
    expect(missingBaseline.summary).toBe(missingBaseline.diffs[0]?.message)

    // lte / gte respect non-zero tolerance bounds in both directions.
    expect(
      compareRows([{ DOCO: '1', QTY: 10 }], [{ DOCO: '1', QTY: 10.4 }], {
        keys: ['DOCO'],
        expect: [{ field: 'QTY', mode: 'lte', tolerance: 0.5 }],
      }).status,
    ).toBe('fresh')
    expect(
      compareRows([{ DOCO: '1', QTY: 10 }], [{ DOCO: '1', QTY: 10.6 }], {
        keys: ['DOCO'],
        expect: [{ field: 'QTY', mode: 'lte', tolerance: 0.5 }],
      }).status,
    ).toBe('drifted')
    expect(
      compareRows([{ DOCO: '1', QTY: 10 }], [{ DOCO: '1', QTY: 9.6 }], {
        keys: ['DOCO'],
        expect: [{ field: 'QTY', mode: 'gte', tolerance: 0.5 }],
      }).status,
    ).toBe('fresh')
    expect(
      compareRows([{ DOCO: '1', QTY: 10 }], [{ DOCO: '1', QTY: 9.4 }], {
        keys: ['DOCO'],
        expect: [{ field: 'QTY', mode: 'gte', tolerance: 0.5 }],
      }).status,
    ).toBe('drifted')

    // Empty identity key list is inconclusive rather than silently matching.
    const emptyKeys = compareRows([], [], { keys: [] })
    expect(emptyKeys.status).toBe('inconclusive')
    expect(emptyKeys.diffs[0]?.kind).toBe('invalid-key')
    expect(emptyKeys.summary).toContain('missing identity key')

    // Duplicate fresh identity keys surface the exact colliding key in diffs and summary.
    const dupKeys = compareRows([{ DOCO: '1' }], [{ DOCO: '9999' }, { DOCO: '9999' }], {
      keys: ['DOCO'],
    })
    expect(dupKeys.status).toBe('inconclusive')
    expect(dupKeys.diffs[0]?.kind).toBe('duplicate')
    expect(dupKeys.diffs[0]?.key).toBe('9999')
    expect(dupKeys.summary).toContain('"9999"')

    // extractRowsForCompare normalizes `{ rows }`, single plain record, and non-record inputs.
    expect(extractRowsForCompare({ rows: [{ id: '1' }, 'skip'] })).toEqual([{ id: '1' }])
    expect(extractRowsForCompare({ id: '1' })).toEqual([{ id: '1' }])
    expect(extractRowsForCompare(42)).toEqual([])

    // Repeating mappedPayload rows inherit header fields from resolvedInputs.
    const mergedRepeating = evaluateReconcileEvidence(
      {
        specId: 'repeat',
        bindingKey: 'post',
        orchestration: 'ORCH_POST',
        label: 'Post',
        inputsSummary: 'MCU=30',
        resolvedInputs: { MCU: '30' },
        mappedPayload: {
          detailInputs: [
            {
              repeatingInputs: [{ inputs: [{ name: 'DOCO', value: '1001' }] }],
            },
          ],
        },
        status: 'uncertain',
        message: 'Timeout',
        updatedAt: 1,
      },
      { moreRecords: false },
      [{ MCU: '30', DOCO: '1001' }],
      { keys: ['MCU', 'DOCO'] },
    )
    expect(mergedRepeating.verdict).toBe('confirmed')
    expect(mergedRepeating.matchedCount).toBe(1)

    // Inconclusive compareRows result keeps the concise 'Ambiguous: ' prefix without match counts.
    const inconclusiveEvidence = evaluateReconcileEvidence(
      {
        specId: 'inc',
        bindingKey: 'post',
        orchestration: 'ORCH_POST',
        label: 'Post',
        inputsSummary: 'DOCO=1001',
        resolvedInputs: { DOCO: '1001' },
        status: 'uncertain',
        message: 'Timeout',
        updatedAt: 1,
      },
      { moreRecords: false },
      [{}],
      { keys: ['DOCO'] },
    )
    expect(inconclusiveEvidence.verdict).toBe('ambiguous')
    expect(inconclusiveEvidence.summary.startsWith('Ambiguous: ')).toBe(true)
  })
})

type CompareMatchPattern =
  | 'empty'
  | 'all-match'
  | 'partial-match'
  | 'all-missing'
  | 'all-baseline'
  | 'drifted'

function patternsForCompareCount(attemptedCount: number): readonly CompareMatchPattern[] {
  if (attemptedCount === 0) {
    return ['empty']
  }
  if (attemptedCount === 1) {
    return ['all-match', 'all-missing', 'all-baseline', 'drifted']
  }
  return ['all-match', 'partial-match', 'all-missing', 'all-baseline', 'drifted']
}

function buildCompareMatrixFreshRows(
  attemptedCount: number,
  matchPattern: CompareMatchPattern,
): Record<string, unknown>[] {
  if (matchPattern === 'partial-match') {
    return [
      { DOCO: '1001', QTY: 15 },
      { DOCO: '1002', QTY: 12 },
    ]
  }
  const qtyByPattern: Readonly<Partial<Record<CompareMatchPattern, number>>> = {
    'all-match': 15,
    'all-baseline': 10,
    drifted: 12,
  }
  const qty = qtyByPattern[matchPattern]
  if (qty === undefined) {
    return []
  }
  return Array.from({ length: attemptedCount }, (_, i) => ({ DOCO: `100${i + 1}`, QTY: qty }))
}

function buildCompareMatrixScenario(
  attemptedCount: number,
  invalidAttemptedKey: boolean,
  invalidFreshKey: boolean,
  duplicateFreshKey: boolean,
  matchPattern: CompareMatchPattern,
): { readonly checkpoint: MutationCheckpoint; readonly freshRows: Record<string, unknown>[] } {
  const attemptedRows = Array.from({ length: attemptedCount }, (_, i) =>
    invalidAttemptedKey && i === 0 ? { QTY: 5 } : { DOCO: `100${i + 1}`, QTY: 5 },
  )
  const baselineRows = Array.from({ length: attemptedCount }, (_, i) => ({
    DOCO: `100${i + 1}`,
    QTY: 10,
  }))
  const freshRows = buildCompareMatrixFreshRows(attemptedCount, matchPattern)
  if (invalidFreshKey) {
    freshRows.push({ QTY: 15 })
  }
  if (duplicateFreshKey) {
    freshRows.push({ DOCO: '9999', QTY: 1 }, { DOCO: '9999', QTY: 2 })
  }
  const checkpoint: MutationCheckpoint = {
    specId: 'test',
    bindingKey: 'submit',
    orchestration: 'ORCH_TEST',
    label: 'Submit',
    inputsSummary: 'DOCO=1001',
    ...(attemptedCount > 0 ? { resolvedInputs: { items: attemptedRows } } : {}),
    baselineRows,
    status: 'uncertain',
    message: 'Unconfirmed timeout',
    updatedAt: 1000,
  }
  return { checkpoint, freshRows }
}

function assertCompareMatrixRow(params: {
  readonly truncated: boolean
  readonly attemptedCount: number
  readonly invalidAttemptedKey: boolean
  readonly invalidFreshKey: boolean
  readonly duplicateFreshKey: boolean
  readonly pattern: CompareMatchPattern
}): 'confirmed' | 'trunc-ambiguous' | 'absent-missing' | 'absent-baseline' | 'other' {
  const {
    truncated,
    attemptedCount,
    invalidAttemptedKey,
    invalidFreshKey,
    duplicateFreshKey,
    pattern,
  } = params
  const { checkpoint, freshRows } = buildCompareMatrixScenario(
    attemptedCount,
    invalidAttemptedKey,
    invalidFreshKey,
    duplicateFreshKey,
    pattern,
  )
  const freshReply = truncated ? { results: [{ moreRecords: true }] } : { moreRecords: false }
  const res = evaluateReconcileEvidence(checkpoint, freshReply, freshRows, {
    keys: ['DOCO'],
    attemptedRowsKey: 'items',
    expect: [{ field: 'QTY', mode: 'delta' }],
  })
  const badInputs =
    truncated || attemptedCount === 0 || invalidAttemptedKey || invalidFreshKey || duplicateFreshKey
  if (res.verdict === 'confirmed') {
    expect(badInputs).toBe(false)
    expect(pattern).toBe('all-match')
    return 'confirmed'
  }
  if (res.verdict === 'absent') {
    expect(badInputs).toBe(false)
    expect(pattern === 'all-missing' || pattern === 'all-baseline').toBe(true)
    return pattern === 'all-missing' ? 'absent-missing' : 'absent-baseline'
  }
  if (truncated && pattern === 'all-match') {
    expect(res.verdict).toBe('ambiguous')
    return 'trunc-ambiguous'
  }
  return 'other'
}

describe('exhaustive decision table & properties for compare/reconcile evidence', () => {
  it('enforces confirmed and absent safety across all 216 reconcile evidence combinations', () => {
    const counts = new Map<string, number>()

    for (const truncated of [false, true]) {
      for (const attemptedCount of [0, 1, 2]) {
        const invalidAttemptedValues = attemptedCount === 0 ? [false] : [false, true]
        for (const invalidAttemptedKey of invalidAttemptedValues) {
          for (const invalidFreshKey of [false, true]) {
            for (const duplicateFreshKey of [false, true]) {
              for (const pattern of patternsForCompareCount(attemptedCount)) {
                const tag = assertCompareMatrixRow({
                  truncated,
                  attemptedCount,
                  invalidAttemptedKey,
                  invalidFreshKey,
                  duplicateFreshKey,
                  pattern,
                })
                counts.set(tag, (counts.get(tag) ?? 0) + 1)
              }
            }
          }
        }
      }
    }

    expect(counts.get('confirmed')).toBeGreaterThan(0)
    expect(counts.get('trunc-ambiguous')).toBeGreaterThan(0)
    expect(counts.get('absent-missing')).toBeGreaterThan(0)
    expect(counts.get('absent-baseline')).toBeGreaterThan(0)
  })

  it('property: compareRows delta and decreasedBy verify fresh within tolerance and drift strictly beyond tolerance', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 10, max: 100 }),
        fc.integer({ min: 1, max: 25 }),
        fc.integer({ min: 0, max: 3 }),
        fc.integer({ min: 1, max: 5 }),
        (base, delta, tol, excess) => {
          const over = tol + excess
          const okDelta = compareRows(
            [{ DOCO: '1', QTY: delta }],
            [{ DOCO: '1', QTY: base + delta + tol }],
            {
              keys: ['DOCO'],
              baselineRows: [{ DOCO: '1', QTY: base }],
              expect: [{ field: 'QTY', mode: 'delta', tolerance: tol }],
            },
          )
          expect(okDelta.status).toBe('fresh')

          const badDelta = compareRows(
            [{ DOCO: '1', QTY: delta }],
            [{ DOCO: '1', QTY: base + delta + over }],
            {
              keys: ['DOCO'],
              baselineRows: [{ DOCO: '1', QTY: base }],
              expect: [{ field: 'QTY', mode: 'delta', tolerance: tol }],
            },
          )
          expect(badDelta.status).toBe('drifted')

          const okDec = compareRows(
            [{ DOCO: '1', QTY: delta }],
            [{ DOCO: '1', QTY: base - delta - tol }],
            {
              keys: ['DOCO'],
              baselineRows: [{ DOCO: '1', QTY: base }],
              expect: [{ field: 'QTY', mode: 'decreasedBy', tolerance: tol }],
            },
          )
          expect(okDec.status).toBe('fresh')

          const badDec = compareRows(
            [{ DOCO: '1', QTY: delta }],
            [{ DOCO: '1', QTY: base - delta - over }],
            {
              keys: ['DOCO'],
              baselineRows: [{ DOCO: '1', QTY: base }],
              expect: [{ field: 'QTY', mode: 'decreasedBy', tolerance: tol }],
            },
          )
          expect(badDec.status).toBe('drifted')
        },
      ),
      { numRuns: 80, seed: 2026 },
    )
  })
})
