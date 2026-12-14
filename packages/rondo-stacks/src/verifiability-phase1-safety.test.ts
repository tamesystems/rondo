import fc from 'fast-check'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  AttemptConflictError,
  DurabilityPolicyError,
  attestAttempt,
} from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import type { EnterpriseOne } from '@tamesystems/rondo-host'

import {
  applyCollectionAction,
  buildRowIdentityKey,
  buildStackScopeKey,
  canonicalKeyScalar,
  classifyJdeMutationOutcome,
  compareRows,
  createMemoryStackRuntimeEnv,
  createPreparedDispatchUnit,
  createStackMutationJournalStore,
  dispatchPreparedMutation,
  evaluateReconcileEvidence,
  evaluateScanMatch,
  hasVerifiedBranchPlant,
  isTruncatedJdeReply,
  matchesStackScope,
  mutationCheckpointScopeKey,
  resolveStackScope,
  StackSession,
  UNSPECIFIED_BRANCH_PLANT,
  type StackSpec,
} from './core.ts'

describe('Verifiability Phase 1 — Boundary Safety Fixes', () => {
  it('never confirms reconciliation rows whose identity keys are missing or blank', () => {
    const res = compareRows([{}], [{}], { keys: ['id'] })
    expect(res.status).not.toBe('fresh')
    expect(res.diffs.some((d) => d.kind === 'invalid-key')).toBe(true)

    const evidence = evaluateReconcileEvidence(
      {
        specId: 'rec-test',
        bindingKey: 'post',
        orchestration: 'ORCH_POST',
        label: 'Post',
        inputsSummary: '{}',
        resolvedInputs: { id: '   ' },
        status: 'uncertain',
        message: 'Timed out',
        updatedAt: 1_700_000_000_000,
      },
      { rows: [{ id: '' }] },
      [{ id: '' }],
      { keys: ['id'] },
    )
    expect(evidence.verdict).toBe('ambiguous')
    expect(evidence.truncated).toBe(false)
  })

  it('requires positive confirmation evidence for mutation replies (rejects unrecognized { foo: 1 }, { ok: true }, { status: 200 }, truncated SUCCESS, and errorCode drift)', async () => {
    expect(classifyJdeMutationOutcome({ foo: 1 }).status).toBe('unknown')
    expect(classifyJdeMutationOutcome({ ok: true }).status).toBe('unknown')
    expect(classifyJdeMutationOutcome({ status: 200 }).status).toBe('unknown')
    expect(classifyJdeMutationOutcome({ jde__simpleMessage: 'Saved' }).status).toBe('unknown')
    expect(classifyJdeMutationOutcome({ moreRecords: true, jde__status: 'SUCCESS' }).status).toBe(
      'unknown',
    )
    expect(classifyJdeMutationOutcome({ errorCode: '500', ok: true }).status).toBe('failure')
    expect(classifyJdeMutationOutcome({ jde__status: 'SUCCESS' }).status).toBe('success')
    expect(classifyJdeMutationOutcome({ jde__status: 'ERROR', message: 'Bad' }).status).toBe(
      'failure',
    )

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'mut-evidence', title: 'Mutation Evidence' },
      orchestrations: {
        updateOrder: {
          name: 'ORCH_UPDATE',
          label: 'Update Order',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      initialState: {},
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: vi.fn().mockResolvedValue({ foo: 1 }),
      },
    }
    const session = new StackSession(() => {}, createMemoryStackRuntimeEnv('mut-ev'))
    session.sync(spec, e1)

    const outcome = await session.runActions([
      { type: 'callOrchestration', binding: 'updateOrder', inputs: { order: '100' } },
    ])
    expect(outcome).toBe('halted')
    expect(session.snapshot.pendingReconcile?.status).toBe('uncertain')
    expect(session.snapshot.notice?.status).toBe('unknown')
  })

  it('serializes concurrent same-scope fallback claims so two simultaneous dispatches cannot both send', async () => {
    const env = createMemoryStackRuntimeEnv('fallback-race')
    let sendCount = 0
    let releaseFirstSend: (() => void) | undefined
    const firstSendGate = new Promise<void>((resolve) => {
      releaseFirstSend = resolve
    })

    const unit1 = createPreparedDispatchUnit({
      specId: 'race-app',
      bindingKey: 'post',
      orchestration: 'ORCH_POST',
      label: 'Post 1',
      inputsSummary: 'id=1',
      resolvedInputs: { id: '1' },
      mappedPayload: { inputs: [{ name: 'id', value: '1' }] },
      now: 1_700_000_000_001,
    })
    const unit2 = createPreparedDispatchUnit({
      specId: 'race-app',
      bindingKey: 'post',
      orchestration: 'ORCH_POST',
      label: 'Post 2',
      inputsSummary: 'id=2',
      resolvedInputs: { id: '2' },
      mappedPayload: { inputs: [{ name: 'id', value: '2' }] },
      now: 1_700_000_000_002,
    })

    const p1 = dispatchPreparedMutation({
      unit: unit1,
      env,
      send: async () => {
        sendCount += 1
        await firstSendGate
        return { jde__status: 'SUCCESS' }
      },
      classify: (v) => classifyJdeMutationOutcome(v),
    })
    const p2 = dispatchPreparedMutation({
      unit: unit2,
      env,
      send: async () => {
        sendCount += 1
        return { jde__status: 'SUCCESS' }
      },
      classify: (v) => classifyJdeMutationOutcome(v),
    })

    await new Promise((r) => setTimeout(r, 15))
    expect(sendCount).toBe(1)
    releaseFirstSend?.()

    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.outcome).toBe('confirmed')
    expect(r2.outcome).toBe('blocked')
    expect(sendCount).toBe(1)
  })

  it('rejects unpaired UTF-16 surrogates in buildStackScopeKey instead of folding to U+FFFD or throwing URIError', () => {
    const scope = resolveStackScope({
      environment: 'JDV920',
      userId: 'OP\ud8001',
      branchPlant: '00030',
      stackId: 'stack-\udfff',
    })
    expect(() => buildStackScopeKey(scope)).toThrow(/well-formed scalar/)
    const valid = resolveStackScope({
      environment: 'JDV920',
      userId: 'OP1',
      branchPlant: '00030',
      stackId: 'stack-🚀',
    })
    const encoded = buildStackScopeKey(valid)
    expect(encoded).toContain('00030')
    expect(() => decodeURIComponent(encoded)).not.toThrow()
  })

  it('exercises compareRows and evaluateReconcileEvidence verdict boundaries and malformed payloads', () => {
    // compareRows: empty keys, duplicates, fresh, drifted, invalid-key all report exact truncated flag
    const emptyKey = compareRows([{ id: '1' }], [{ id: '1' }], { keys: ['  '] })
    expect(emptyKey.status).toBe('inconclusive')
    expect(emptyKey.truncated).toBe(false)

    const dupFresh = compareRows([{ id: '1' }], [{ id: '1' }, { id: '1' }], { keys: ['id'] })
    expect(dupFresh.status).toBe('inconclusive')
    expect(dupFresh.truncated).toBe(false)

    const freshOk = compareRows([{ id: '1', qty: 5 }], [{ id: '1', qty: 5 }], {
      keys: ['id'],
      expect: [{ field: 'qty', mode: 'eq' }],
    })
    expect(freshOk.status).toBe('fresh')
    expect(freshOk.truncated).toBe(false)

    const drifted = compareRows([{ id: '1', qty: 5 }], [{ id: '1', qty: 9 }], {
      keys: ['id'],
      expect: [{ field: 'qty', mode: 'eq' }],
    })
    expect(drifted.status).toBe('drifted')
    expect(drifted.truncated).toBe(false)

    const mixedInvalidKey = compareRows([{ id: '1' }, { id: '' }], [{ id: '1' }], { keys: ['id'] })
    expect(mixedInvalidKey.status).toBe('inconclusive')
    expect(mixedInvalidKey.truncated).toBe(false)

    // evaluateReconcileEvidence: truncated, empty checkpoint, confirmed, absent (all missing), absent (unchanged baseline), partial ambiguous, repeating payload filtering
    const baseCp = {
      specId: 'cmp',
      bindingKey: 'post',
      orchestration: 'ORCH_POST',
      label: 'Post',
      inputsSummary: 'id=1',
      status: 'uncertain' as const,
      message: 'Timeout',
      updatedAt: 1000,
    }

    const truncEv = evaluateReconcileEvidence(
      { ...baseCp, resolvedInputs: { id: '1' } },
      { moreRecords: true },
      [{ id: '1' }],
      { keys: ['id'] },
    )
    expect(truncEv.verdict).toBe('ambiguous')
    expect(truncEv.truncated).toBe(true)

    const legacyEmpty = evaluateReconcileEvidence(baseCp, {}, [], { keys: ['id'] })
    expect(legacyEmpty.verdict).toBe('ambiguous')
    expect(legacyEmpty.truncated).toBe(false)

    const confirmedEv = evaluateReconcileEvidence(
      { ...baseCp, resolvedInputs: { id: '1', qty: 5 } },
      { moreRecords: false },
      [{ id: '1', qty: 5 }],
      { keys: ['id'], expect: [{ field: 'qty', mode: 'eq' }] },
    )
    expect(confirmedEv.verdict).toBe('confirmed')
    expect(confirmedEv.truncated).toBe(false)

    const absentMissingEv = evaluateReconcileEvidence(
      { ...baseCp, resolvedInputs: { id: '1' } },
      { moreRecords: false },
      [],
      { keys: ['id'] },
    )
    expect(absentMissingEv.verdict).toBe('absent')
    expect(absentMissingEv.truncated).toBe(false)

    const partialAmbiguous = evaluateReconcileEvidence(
      {
        ...baseCp,
        resolvedInputs: {
          rows: [
            { id: '1', qty: 5 },
            { id: '2', qty: 5 },
          ],
        },
      },
      { moreRecords: false },
      [{ id: '1', qty: 5 }],
      { keys: ['id'], attemptedRowsKey: 'rows', expect: [{ field: 'qty', mode: 'eq' }] },
    )
    expect(partialAmbiguous.verdict).toBe('ambiguous')
    expect(partialAmbiguous.truncated).toBe(false)

    // Unchanged baseline vs drifted baseline on decreasedBy expectation
    const unchangedBase = evaluateReconcileEvidence(
      {
        ...baseCp,
        resolvedInputs: { id: '1', qty: 3 },
        baselineRows: [{ id: '1', onHand: 10 }],
      },
      { moreRecords: false },
      [{ id: '1', onHand: 10 }],
      { keys: ['id'], expect: [{ field: 'onHand', stagedField: 'qty', mode: 'decreasedBy' }] },
    )
    expect(unchangedBase.verdict).toBe('absent')
    expect(unchangedBase.truncated).toBe(false)

    const movedDifferently = evaluateReconcileEvidence(
      {
        ...baseCp,
        resolvedInputs: { id: '1', qty: 3 },
        baselineRows: [{ id: '1', onHand: 10 }],
      },
      { moreRecords: false },
      [{ id: '1', onHand: 8 }],
      { keys: ['id'], expect: [{ field: 'onHand', stagedField: 'qty', mode: 'decreasedBy' }] },
    )
    expect(movedDifferently.verdict).toBe('ambiguous')

    // Repeating payload extraction skips malformed entries (including non-iterable repeatingInputs and null/non-string tuples) and keeps valid rows
    const repeatingEv = evaluateReconcileEvidence(
      {
        ...baseCp,
        mappedPayload: {
          detailInputs: [
            'bad-detail',
            { repeatingInputs: 123 },
            {
              repeatingInputs: [
                'bad-entry',
                { inputs: 'not-array' },
                {
                  inputs: [null, { name: 123, value: 'SPOOF' }, { name: 'id', value: 'R1' }],
                },
              ],
            },
          ],
        },
      },
      { moreRecords: false },
      [{ id: 'R1' }],
      { keys: ['id'], expect: [{ field: '123', mode: 'eq' }] },
    )
    expect(repeatingEv.verdict).toBe('confirmed')
    expect(repeatingEv.matchedCount).toBe(1)
  })

  it('enforces compare truncation depth, tolerance, leading-zero codes, lte/gte/delta, and baseline guards', () => {
    // Truncation scanning: non-records, all flags, and exact depth 6 vs 7 boundary.
    expect(isTruncatedJdeReply(null)).toBe(false)
    expect(isTruncatedJdeReply(['not-record'])).toBe(false)
    expect(isTruncatedJdeReply({ hasMoreRecords: true })).toBe(true)
    expect(isTruncatedJdeReply({ hasMoreRecords: false })).toBe(false)
    expect(isTruncatedJdeReply({ truncated: true })).toBe(true)
    expect(isTruncatedJdeReply({ truncated: false })).toBe(false)
    expect(isTruncatedJdeReply({ nextPageLink: '   ' })).toBe(false)
    const nestTrunc = (depth: number): Record<string, unknown> => {
      let node: Record<string, unknown> = { moreRecords: true }
      for (let i = 0; i < depth; i += 1) {
        node = { sub: node }
      }
      return node
    }
    expect(isTruncatedJdeReply(nestTrunc(6))).toBe(true)
    expect(isTruncatedJdeReply(nestTrunc(7))).toBe(false)

    // valuesEqual: leading-zero codes (both directions), decimal zero/fraction equivalence, tolerance & 1e-9 boundaries, strings & mixed types.
    expect(
      compareRows([{ id: '1', code: '001' }], [{ id: '1', code: '1' }], {
        keys: ['id'],
        expect: [{ field: 'code', mode: 'eq' }],
      }).status,
    ).toBe('drifted')
    expect(
      compareRows([{ id: '1', code: '1' }], [{ id: '1', code: '001' }], {
        keys: ['id'],
        expect: [{ field: 'code', mode: 'eq' }],
      }).status,
    ).toBe('drifted')
    expect(
      compareRows([{ id: '1', code: '001' }], [{ id: '1', code: ' 001 ' }], {
        keys: ['id'],
        expect: [{ field: 'code', mode: 'eq' }],
      }).status,
    ).toBe('fresh')
    expect(
      compareRows([{ id: '1', code: '0.5' }], [{ id: '1', code: '0.50' }], {
        keys: ['id'],
        expect: [{ field: 'code', mode: 'eq' }],
      }).status,
    ).toBe('fresh')
    expect(
      compareRows([{ id: '1', code: '001' }], [{ id: '1', code: 1 }], {
        keys: ['id'],
        expect: [{ field: 'code', mode: 'eq' }],
      }).status,
    ).toBe('fresh')
    expect(
      compareRows([{ id: '1', qty: 0 }], [{ id: '1', qty: 1e-9 }], {
        keys: ['id'],
        expect: [{ field: 'qty', mode: 'eq' }],
      }).status,
    ).toBe('fresh')
    expect(
      compareRows([{ id: '1', qty: 10 }], [{ id: '1', qty: 10.5 }], {
        keys: ['id'],
        expect: [{ field: 'qty', mode: 'eq', tolerance: 0.5 }],
      }).status,
    ).toBe('fresh')
    expect(
      compareRows([{ id: '1', qty: 10 }], [{ id: '1', qty: 10.6 }], {
        keys: ['id'],
        expect: [{ field: 'qty', mode: 'eq', tolerance: 0.5 }],
      }).status,
    ).toBe('drifted')
    expect(
      compareRows([{ id: '1', status: 'OPEN' }], [{ id: '1', status: 'OPEN' }], {
        keys: ['id'],
        expect: [{ field: 'status', mode: 'eq' }],
      }).status,
    ).toBe('fresh')
    expect(
      compareRows([{ id: '1', status: 'OPEN' }], [{ id: '1', status: 'CLOSED' }], {
        keys: ['id'],
        expect: [{ field: 'status', mode: 'eq' }],
      }).status,
    ).toBe('drifted')
    expect(
      compareRows([{ id: '1', status: '10' }], [{ id: '1', status: 'OPEN' }], {
        keys: ['id'],
        expect: [{ field: 'status', mode: 'eq' }],
      }).status,
    ).toBe('drifted')
    expect(
      compareRows([{ id: '1', status: 'OPEN' }], [{ id: '1', status: '10' }], {
        keys: ['id'],
        expect: [{ field: 'status', mode: 'eq' }],
      }).status,
    ).toBe('drifted')
    expect(
      compareRows([{ id: '1', sci: '1e-7' }], [{ id: '1', sci: 1e-7 }], {
        keys: ['id'],
        expect: [{ field: 'sci', mode: 'eq' }],
      }).status,
    ).toBe('fresh')
    expect(
      compareRows([{ id: '1', flag: true }], [{ id: '1', flag: 'true' }], {
        keys: ['id'],
        expect: [{ field: 'flag', mode: 'eq' }],
      }).status,
    ).toBe('fresh')
    expect(
      compareRows([{ id: '1', flag: true }], [{ id: '1', flag: false }], {
        keys: ['id'],
        expect: [{ field: 'flag', mode: 'eq' }],
      }).status,
    ).toBe('drifted')
    // Non-scalars, NaN, and ill-formed UTF-16 never match in compareRows valuesEqual
    expect(
      compareRows([{ id: '1', meta: {} }], [{ id: '1', meta: {} }], {
        keys: ['id'],
        expect: [{ field: 'meta', mode: 'eq' }],
      }).status,
    ).toBe('drifted')
    expect(
      compareRows([{ id: '1', meta: [1] }], [{ id: '1', meta: '[1]' }], {
        keys: ['id'],
        expect: [{ field: 'meta', mode: 'eq' }],
      }).status,
    ).toBe('drifted')
    expect(
      compareRows([{ id: '1', qty: Number.NaN }], [{ id: '1', qty: Number.NaN }], {
        keys: ['id'],
        expect: [{ field: 'qty', mode: 'eq' }],
      }).status,
    ).toBe('drifted')
    expect(
      compareRows([{ id: '1', code: 'bad\uD800' }], [{ id: '1', code: 'bad\uD800' }], {
        keys: ['id'],
        expect: [{ field: 'code', mode: 'eq' }],
      }).status,
    ).toBe('drifted')

    // lte / gte boundaries and non-numeric rejections.
    expect(
      compareRows([{ id: '1', qty: 5 }], [{ id: '1', qty: 5 }], {
        keys: ['id'],
        expect: [{ field: 'qty', mode: 'lte' }],
      }).status,
    ).toBe('fresh')
    const lteFail = compareRows([{ id: '1', qty: 5 }], [{ id: '1', qty: 6 }], {
      keys: ['id'],
      expect: [{ field: 'qty', mode: 'lte' }],
    })
    expect(lteFail.status).toBe('drifted')
    expect(lteFail.diffs[0]?.expected).toBe('<= 5')
    expect(
      compareRows([{ id: '1', qty: 5 }], [{ id: '1', qty: 5 }], {
        keys: ['id'],
        expect: [{ field: 'qty', mode: 'gte' }],
      }).status,
    ).toBe('fresh')
    const gteFail = compareRows([{ id: '1', qty: 5 }], [{ id: '1', qty: 4 }], {
      keys: ['id'],
      expect: [{ field: 'qty', mode: 'gte' }],
    })
    expect(gteFail.status).toBe('drifted')
    expect(gteFail.diffs[0]?.expected).toBe('>= 5')
    const nonNumFresh = compareRows([{ id: '1', qty: 5 }], [{ id: '1', qty: 'N/A' }], {
      keys: ['id'],
      expect: [{ field: 'qty', mode: 'lte' }],
    })
    expect(nonNumFresh.status).toBe('drifted')
    expect(nonNumFresh.diffs[0]?.message).toContain('requires numeric values')
    const nonNumStaged = compareRows([{ id: '1', qty: 'N/A' }], [{ id: '1', qty: 5 }], {
      keys: ['id'],
      expect: [{ field: 'qty', mode: 'gte' }],
    })
    expect(nonNumStaged.status).toBe('drifted')
    expect(nonNumStaged.diffs[0]?.message).toContain('requires numeric values')

    // delta / decreasedBy: missing baseline, exact tolerance, detail signs, and isRowAtBaseline guards.
    expect(
      compareRows([{ id: '1', qty: 5 }], [{ id: '1', onHand: 15 }], {
        keys: ['id'],
        expect: [{ field: 'onHand', stagedField: 'qty', mode: 'delta' }],
      }).status,
    ).toBe('drifted')
    expect(
      compareRows([{ id: '1', qty: 5 }], [{ id: '1', onHand: 15.5 }], {
        keys: ['id'],
        baselineRows: [{ id: '1', onHand: 10 }],
        expect: [{ field: 'onHand', stagedField: 'qty', mode: 'delta', tolerance: 0.5 }],
      }).status,
    ).toBe('fresh')
    const deltaFail = compareRows([{ id: '1', qty: 5 }], [{ id: '1', onHand: 12 }], {
      keys: ['id'],
      baselineRows: [{ id: '1', onHand: 10 }],
      expect: [{ field: 'onHand', stagedField: 'qty', mode: 'delta' }],
    })
    expect(deltaFail.status).toBe('drifted')
    expect(deltaFail.diffs[0]?.message).toContain('expected +5')
    const decFail = compareRows([{ id: '1', qty: 5 }], [{ id: '1', onHand: 8 }], {
      keys: ['id'],
      baselineRows: [{ id: '1', onHand: 10 }],
      expect: [{ field: 'onHand', stagedField: 'qty', mode: 'decreasedBy' }],
    })
    expect(decFail.status).toBe('drifted')
    expect(decFail.diffs[0]?.message).toContain('expected -5')

    // isRowAtBaseline: delta unchanged, tolerance boundary, eq-only with baseline, non-numeric fresh/base, missing baseline.
    const baseCp = {
      specId: 'cmp2',
      bindingKey: 'post',
      orchestration: 'ORCH_POST',
      label: 'Post',
      inputsSummary: 'id=1',
      status: 'uncertain' as const,
      message: 'Timeout',
      updatedAt: 1000,
    }
    expect(
      evaluateReconcileEvidence(
        { ...baseCp, resolvedInputs: { id: '1', qty: 5 }, baselineRows: [{ id: '1', onHand: 10 }] },
        {},
        [{ id: '1', onHand: 10 }],
        { keys: ['id'], expect: [{ field: 'onHand', stagedField: 'qty', mode: 'delta' }] },
      ).verdict,
    ).toBe('absent')
    expect(
      evaluateReconcileEvidence(
        { ...baseCp, resolvedInputs: { id: '1', qty: 5 }, baselineRows: [{ id: '1', onHand: 10 }] },
        {},
        [{ id: '1', onHand: 10.5 }],
        {
          keys: ['id'],
          expect: [{ field: 'onHand', stagedField: 'qty', mode: 'delta', tolerance: 0.5 }],
        },
      ).verdict,
    ).toBe('absent')
    expect(
      evaluateReconcileEvidence(
        { ...baseCp, resolvedInputs: { id: '1', qty: 5 }, baselineRows: [{ id: '1', qty: 10 }] },
        {},
        [{ id: '1', qty: 10 }],
        { keys: ['id'], expect: [{ field: 'qty', mode: 'eq' }] },
      ).verdict,
    ).toBe('ambiguous')
    expect(
      evaluateReconcileEvidence(
        { ...baseCp, resolvedInputs: { id: '1', qty: 5 } },
        {},
        [{ id: '1', qty: 10 }],
        { keys: ['id'], expect: [{ field: 'qty', mode: 'eq' }] },
      ).verdict,
    ).toBe('ambiguous')
    expect(
      evaluateReconcileEvidence(
        {
          ...baseCp,
          resolvedInputs: { id: '1', qty: 5 },
          baselineRows: [{ id: '1', onHand: 'bad' }],
        },
        {},
        [{ id: '1', onHand: 10 }],
        { keys: ['id'], expect: [{ field: 'onHand', stagedField: 'qty', mode: 'decreasedBy' }] },
      ).verdict,
    ).toBe('ambiguous')
    expect(
      evaluateReconcileEvidence(
        { ...baseCp, resolvedInputs: { id: '1', qty: 5 }, baselineRows: [{ id: '1', onHand: 10 }] },
        {},
        [{ id: '1', onHand: 'bad' }],
        { keys: ['id'], expect: [{ field: 'onHand', stagedField: 'qty', mode: 'decreasedBy' }] },
      ).verdict,
    ).toBe('ambiguous')
  })

  it('R3.1: enforces strict Tier-0 identity keys, array truncation scanning, invalid-key fresh rows, keyed collection rejection, and unique pack matching', () => {
    // 1. Strict Tier-0 canonicalKeyScalar & buildRowIdentityKey (identity-key.ts)
    expect(canonicalKeyScalar(undefined)).toBeUndefined()
    expect(canonicalKeyScalar(null)).toBeUndefined()
    expect(canonicalKeyScalar(undefined, { allowBlank: true })).toBe('')
    expect(canonicalKeyScalar(null, { allowBlank: true })).toBe('')
    expect(canonicalKeyScalar('   ')).toBeUndefined()
    expect(canonicalKeyScalar('   ', { allowBlank: true })).toBe('')
    expect(canonicalKeyScalar('  0012  ')).toBe('0012')
    expect(canonicalKeyScalar('  ab-01 ', { uppercase: true })).toBe('AB-01')
    expect(canonicalKeyScalar('  ab-01 ', { uppercase: false })).toBe('ab-01')
    expect(canonicalKeyScalar(42)).toBe('42')
    expect(canonicalKeyScalar(-0)).toBe('0')
    expect(canonicalKeyScalar(true)).toBe('true')
    expect(canonicalKeyScalar(false, { uppercase: true })).toBe('FALSE')
    expect(canonicalKeyScalar(Number.NaN)).toBeUndefined()
    expect(canonicalKeyScalar(Number.POSITIVE_INFINITY)).toBeUndefined()
    expect(canonicalKeyScalar(Number.NEGATIVE_INFINITY)).toBeUndefined()
    expect(canonicalKeyScalar({})).toBeUndefined()
    expect(canonicalKeyScalar([1])).toBeUndefined()
    expect(canonicalKeyScalar({}, { allowBlank: true })).toBeUndefined()
    expect(canonicalKeyScalar(Number.NaN, { allowBlank: true })).toBeUndefined()
    expect(canonicalKeyScalar('\uD800')).toBeUndefined()
    expect(canonicalKeyScalar('\uD800', { allowBlank: true })).toBeUndefined()
    expect(canonicalKeyScalar('\uD83D\uDE80')).toBe('\uD83D\uDE80')

    expect(buildRowIdentityKey({ id: '0012', loc: 'A1' }, [])).toBeUndefined()
    expect(buildRowIdentityKey({}, ['id'])).toBeUndefined()
    expect(buildRowIdentityKey({ id: '   ' }, ['id'])).toBeUndefined()
    expect(buildRowIdentityKey({ id: '0012', loc: '' }, ['id', 'loc'])).toBeUndefined()
    expect(buildRowIdentityKey({ id: '0012', loc: 'A/1' }, ['id', 'loc'])).toBe('0012|A%2F1')
    expect(buildRowIdentityKey({ id: 12 }, ['id'])).toBe('12')
    expect(buildRowIdentityKey({ id: {} }, ['id'])).toBeUndefined()
    expect(buildRowIdentityKey({ id: [1] }, ['id'])).toBeUndefined()
    expect(buildRowIdentityKey({ id: Number.NaN }, ['id'])).toBeUndefined()
    expect(() => buildRowIdentityKey({ id: '\uD800' }, ['id'])).not.toThrow()
    expect(buildRowIdentityKey({ id: '\uD800' }, ['id'])).toBeUndefined()

    // 2. compare.ts traverses arrays in scanTruncatedFlag and fails closed on invalid-key fresh rows ([{}])
    expect(isTruncatedJdeReply({ results: [{ moreRecords: true }] })).toBe(true)
    expect(isTruncatedJdeReply([{ moreRecords: false }, { nextPageLink: 'next' }])).toBe(true)
    expect(isTruncatedJdeReply({ results: [{ moreRecords: false }] })).toBe(false)

    const invalidFresh = compareRows([{ id: '1', qty: 5 }], [{}], { keys: ['id'] })
    expect(invalidFresh.status).toBe('inconclusive')
    expect(invalidFresh.truncated).toBe(false)
    expect(invalidFresh.diffs[0]?.kind).toBe('invalid-key')

    const reconcileInvalidFresh = evaluateReconcileEvidence(
      {
        specId: 'rec-invalid-fresh',
        bindingKey: 'post',
        orchestration: 'ORCH_POST',
        label: 'Post',
        inputsSummary: '{}',
        resolvedInputs: { id: '1', qty: 5 },
        status: 'uncertain',
        message: 'Timed out',
        updatedAt: 1_700_000_000_000,
      },
      {},
      [{}],
      { keys: ['id'] },
    )
    expect(reconcileInvalidFresh.verdict).toBe('ambiguous')

    // 3. collections.ts rejects blank identity on keyed append/upsert and never collides {} vs {}
    const ctx = { state: {}, user: { userId: 'OP1' } }
    const blankUpsert = applyCollectionAction(
      [{ item: '' }],
      {
        type: 'collection',
        op: 'upsert',
        target: 'cart',
        identity: ['item'],
        values: { item: '' },
      },
      ctx,
    )
    expect(blankUpsert.ok).toBe(false)
    expect(blankUpsert.changed).toBe(false)
    expect(blankUpsert.rows).toHaveLength(1)

    const blankRemove = applyCollectionAction(
      [{ item: '' }, { item: '0012' }],
      {
        type: 'collection',
        op: 'remove',
        target: 'cart',
        identity: ['item'],
        values: { item: '' },
      },
      ctx,
    )
    expect(blankRemove.changed).toBe(false)
    expect(blankRemove.rows).toHaveLength(2)

    // 4. scan-match.ts respects pick:'unique' when pack conversion table has duplicate barcode entries
    const scanCtx = {
      state: {
        packs: [
          { barcode: 'CASE-DUP', item: 'ITEM-A', packQty: 6 },
          { barcode: 'CASE-DUP', item: 'ITEM-B', packQty: 12 },
        ],
        lines: [
          { item: 'ITEM-A', openQty: 10 },
          { item: 'ITEM-B', openQty: 20 },
        ],
      },
      user: { userId: 'OP1' },
    }
    const ambiguousPack = evaluateScanMatch(
      {
        type: 'scanMatch',
        rowsPath: 'lines',
        keys: ['item'],
        packTablePath: 'packs',
        packBarcodeKey: 'barcode',
        packItemKey: 'item',
        packQtyKey: 'packQty',
        pick: 'unique',
      },
      scanCtx,
      'CASE-DUP',
    )
    expect(ambiguousPack.status).toBe('ambiguous')
    expect(ambiguousPack.status === 'ambiguous' && ambiguousPack.matchCount).toBe(2)

    const firstPack = evaluateScanMatch(
      {
        type: 'scanMatch',
        rowsPath: 'lines',
        keys: ['item'],
        packTablePath: 'packs',
        packBarcodeKey: 'barcode',
        packItemKey: 'item',
        packQtyKey: 'packQty',
        pick: 'first',
      },
      scanCtx,
      'CASE-DUP',
    )
    expect(firstPack.status).toBe('matched')
  })

  it('R1: routes bulk and transaction mutation dispatchers through @tamesystems/jde-wire mutation settlement (rejecting { ok: true } / { status: 200 })', async () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'r1-mut-dispatch', title: 'R1 Mutation Dispatchers' },
      orchestrations: {
        postRow: {
          name: 'ORCH_POST_ROW',
          label: 'Post Row',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      transactions: {
        postTx: {
          label: 'Post Transaction',
          steps: [
            {
              id: 's1',
              kind: 'orchestration',
              label: 'Post Step',
              binding: 'postRow',
              inputs: { id: '1' },
            },
          ],
        },
      },
      initialState: { rows: [{ id: '1' }] },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: vi.fn().mockResolvedValue({ ok: true }),
      },
    }
    const session = new StackSession(() => {}, createMemoryStackRuntimeEnv('r1-mut'))
    session.sync(spec, e1)

    // Bulk dispatcher must stop with unconfirmed recovery notice on `{ ok: true }`
    session.runBulkAction(
      {
        label: 'Post Selected',
        binding: 'postRow',
        inputs: { id: { $item: 'id' } },
      },
      [{ id: '1' }],
    )
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(session.snapshot.recoveredBulk?.status).toBe('uncertain')
    expect(session.snapshot.notice?.status).toBe('unknown')

    // Transaction runner must pause as `paused_unconfirmed` on `{ status: 200 }`
    const txSession = new StackSession(() => {}, createMemoryStackRuntimeEnv('r1-tx'))
    txSession.sync(spec, {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: { invoke: vi.fn().mockResolvedValue({ status: 200 }) },
    })
    const txRun = await txSession.runTransaction('postTx')
    expect(txRun?.status).toBe('paused_unconfirmed')
  })

  it('R5.1 fails closed on best-effort storage unless host explicitly sets mutationDurability: accept-best-effort', async () => {
    const strictEnv = createMemoryStackRuntimeEnv('strict-best-effort-guard', {
      mutationDurability: 'strict',
    })
    const unit = createPreparedDispatchUnit({
      specId: 'guard-app',
      bindingKey: 'post',
      orchestration: 'ORCH_POST',
      label: 'Post',
      inputsSummary: 'id=1',
      resolvedInputs: { id: '1' },
      mappedPayload: { inputs: [{ name: 'id', value: '1' }] },
      now: 1_750_000_000_000,
    })

    const send = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const blocked = await dispatchPreparedMutation({
      unit,
      env: strictEnv,
      send,
      classify: (v) => classifyJdeMutationOutcome(v),
    })

    expect(blocked.outcome).toBe('blocked')
    if (blocked.outcome === 'blocked') {
      expect(blocked.error).toBeInstanceOf(DurabilityPolicyError)
    }
    expect(send).not.toHaveBeenCalled()

    const optedInEnv = createMemoryStackRuntimeEnv('opted-in-guard', {
      mutationDurability: 'accept-best-effort',
    })
    const allowed = await dispatchPreparedMutation({
      unit,
      env: optedInEnv,
      send,
      classify: (v) => classifyJdeMutationOutcome(v),
    })
    expect(allowed.outcome).toBe('confirmed')
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('R5.1 blocks strict JournalStore claims when an unresolved or corrupt legacy v0.1.0 checkpoint exists in env.storage()', async () => {
    const legacyData = new Map<string, string>()
    const key = mutationCheckpointScopeKey('legacy-guard-app')
    legacyData.set(
      key,
      JSON.stringify({
        specId: 'legacy-guard-app',
        bindingKey: 'post',
        orchestration: 'ORCH_POST',
        label: 'Post Order',
        inputsSummary: 'id=42',
        status: 'in-flight',
        message: 'Waiting for confirmation.',
        updatedAt: 1_750_000_000_000,
      }),
    )

    const strictStore = createMemoryJournalStore({ durability: 'strict' })
    const env = {
      ...createMemoryStackRuntimeEnv('strict-with-legacy', { mutationDurability: 'strict' }),
      storage: () => ({
        getItem: (k: string) => legacyData.get(k) ?? null,
        setItem: (k: string, v: string) => {
          legacyData.set(k, v)
        },
        removeItem: (k: string) => {
          legacyData.delete(k)
        },
      }),
      journalStore: strictStore,
    }

    const unit = createPreparedDispatchUnit({
      specId: 'legacy-guard-app',
      bindingKey: 'post',
      orchestration: 'ORCH_POST',
      label: 'Post Order',
      inputsSummary: 'id=42',
      resolvedInputs: { id: '42' },
      mappedPayload: { inputs: [{ name: 'id', value: '42' }] },
      now: 1_750_000_000_100,
    })

    const send = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const blocked = await dispatchPreparedMutation({
      unit,
      env,
      send,
      classify: (v) => classifyJdeMutationOutcome(v),
    })

    expect(blocked.outcome).toBe('blocked')
    if (blocked.outcome === 'blocked') {
      expect(blocked.error).toBeInstanceOf(AttemptConflictError)
      expect((blocked.error as AttemptConflictError).existingStatus).toBe('pending')
    }
    expect(send).not.toHaveBeenCalled()

    // Direct store.clear on non-terminal legacy pending record fails closed; attestAttempt releases cleanly.
    const store = createStackMutationJournalStore(env)
    const legacyRec = await store.read(key)
    expect(legacyRec?.status).toBe('pending')
    await expect(store.clear(key, legacyRec!.revision)).rejects.toBeInstanceOf(AttemptConflictError)
    await attestAttempt({
      store,
      token: {
        scopeKey: key,
        attemptId: legacyRec!.attemptId,
        revision: legacyRec!.revision,
      },
      verdict: 'absent',
    })
    expect(legacyData.has(key)).toBe(false)

    // Corrupt legacy JSON must also quarantine and block strict claims.
    legacyData.set(key, '{corrupt-legacy-json')
    const corruptBlocked = await dispatchPreparedMutation({
      unit,
      env,
      send,
      classify: (v) => classifyJdeMutationOutcome(v),
    })
    expect(corruptBlocked.outcome).toBe('blocked')
    if (corruptBlocked.outcome === 'blocked') {
      expect(corruptBlocked.error).toBeInstanceOf(AttemptConflictError)
      expect((corruptBlocked.error as AttemptConflictError).existingStatus).toBe('quarantined')
    }
    expect(send).not.toHaveBeenCalled()

    // Direct store.clear on quarantined record fails closed; attestAttempt discard-quarantined clears it.
    const quarantined = await store.read(key)
    await expect(store.clear(key, quarantined!.revision)).rejects.toBeInstanceOf(
      AttemptConflictError,
    )
    await attestAttempt({
      store,
      token: {
        scopeKey: key,
        attemptId: quarantined!.attemptId,
        revision: quarantined!.revision,
      },
      verdict: 'discard-quarantined',
    })
    const allowed = await dispatchPreparedMutation({
      unit,
      env,
      send,
      classify: (v) => classifyJdeMutationOutcome(v),
    })
    expect(allowed.outcome).toBe('confirmed')
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('R5.1 enforces durable-effects kernel invariants on createStackMutationJournalStore (clear missing throws, settle overwrites message)', async () => {
    const env = createMemoryStackRuntimeEnv('kv-kernel-invariants')
    const store = createStackMutationJournalStore(env)
    const key = mutationCheckpointScopeKey('inv-app')

    await expect(store.clear(key, 'rev-missing')).rejects.toBeInstanceOf(AttemptConflictError)

    const claimed = await store.claim({
      scopeKey: key,
      attemptId: 'att-1',
      nextRevision: 'rev-1',
      stepIndex: 0,
      steps: [],
      payload: { specId: 'inv-app' },
      message: 'Initial pending message',
      nowMs: 1000,
    })
    const settled = await store.settle({
      scopeKey: key,
      attemptId: claimed.attemptId,
      expectedRevision: claimed.revision,
      nextRevision: 'rev-2',
      status: 'confirmed',
      nowMs: 2000,
    })
    // Kernel overwrites message rather than spreading stale pending message.
    expect(settled.message).toBeUndefined()
  })

  it('exhaustive 72-row decision table & property: buildRowIdentityKey rejects blanks, non-scalars, NaN, and unpaired surrogates while preserving injectivity', () => {
    const idField1Samples = [
      { invalid: true, value: undefined },
      { invalid: true, value: null },
      { invalid: true, value: '   ' },
      { invalid: true, value: {} },
      { invalid: true, value: [1] },
      { invalid: true, value: Number.NaN },
      { invalid: true, value: 'bad\uD800surrogate' },
      { invalid: false, value: '001' },
      { invalid: false, value: '1' },
      { invalid: false, value: 1 },
      { invalid: false, value: 'a|b' },
    ] as const
    const idField2Samples = [
      { invalid: true, value: undefined },
      { invalid: true, value: '' },
      { invalid: false, value: 'c' },
      { invalid: false, value: 'b|c' },
    ] as const

    let validHits = 0
    let rejectedHits = 0

    for (const emptyKeys of [false, true]) {
      for (const f1 of idField1Samples) {
        for (const f2 of idField2Samples) {
          const anyFieldInvalid = f1.invalid || f2.invalid
          const result = buildRowIdentityKey(
            { K1: f1.value, K2: f2.value },
            emptyKeys ? [] : ['K1', 'K2'],
          )
          if (emptyKeys || anyFieldInvalid) {
            expect(result).toBeUndefined()
            if (!emptyKeys && anyFieldInvalid) {
              rejectedHits += 1
            }
          } else {
            expect(result).toBeDefined()
            validHits += 1
          }
        }
      }
    }

    expect(validHits).toBeGreaterThan(0)
    expect(rejectedHits).toBeGreaterThan(0)
    expect(buildRowIdentityKey({ K1: '001', K2: 'c' }, ['K1', 'K2'])).not.toBe(
      buildRowIdentityKey({ K1: '1', K2: 'c' }, ['K1', 'K2']),
    )
    expect(buildRowIdentityKey({ K1: 1, K2: 'c' }, ['K1', 'K2'])).toBe(
      buildRowIdentityKey({ K1: '1', K2: 'c' }, ['K1', 'K2']),
    )
    expect(buildRowIdentityKey({ K1: 'a|b', K2: 'c' }, ['K1', 'K2'])).not.toBe(
      buildRowIdentityKey({ K1: 'a', K2: 'b|c' }, ['K1', 'K2']),
    )

    const nonBlankWellFormed = fc
      .string({ minLength: 1, maxLength: 16 })
      .filter((s) => s.trim().length > 0 && s.isWellFormed())
    fc.assert(
      fc.property(
        nonBlankWellFormed,
        nonBlankWellFormed,
        nonBlankWellFormed,
        nonBlankWellFormed,
        (a1, a2, b1, b2) => {
          const keyA = buildRowIdentityKey({ K1: a1, K2: a2 }, ['K1', 'K2'])
          const keyB = buildRowIdentityKey({ K1: b1, K2: b2 }, ['K1', 'K2'])
          expect(keyA).toBeDefined()
          expect(keyB).toBeDefined()
          if (a1.trim() !== b1.trim() || a2.trim() !== b2.trim()) {
            expect(keyA).not.toBe(keyB)
          } else {
            expect(keyA).toBe(keyB)
          }
        },
      ),
      { numRuns: 100, seed: 2026 },
    )
  })

  it('exhaustive 120-row decision table & property: scope-key encoding rejects unpaired surrogates, validates branch/plant, and refuses blank/ill-formed stored keys', () => {
    const envs = [undefined, 'jdv920'] as const
    const users = [undefined, '00123', 'a|b'] as const
    const branches = [undefined, '  ', UNSPECIFIED_BRANCH_PLANT, '00030', '30'] as const
    const docs = [undefined, ' ', 'doc-1', 'bad\uD800doc'] as const

    let verifiedHits = 0
    let unverifiedHits = 0
    let illFormedRejectedHits = 0

    for (const environment of envs) {
      for (const userId of users) {
        for (const branchPlant of branches) {
          for (const docScope of docs) {
            const trimmedBranch = (branchPlant ?? '').trim()
            const branchVerifiedExpected =
              trimmedBranch !== '' && trimmedBranch !== UNSPECIFIED_BRANCH_PLANT
            const scope = resolveStackScope({
              environment,
              userId,
              branchPlant,
              stackId: 'stack-1',
              docScope,
            })
            const verified = hasVerifiedBranchPlant(scope)
            expect(verified).toBe(branchVerifiedExpected)
            if (docScope !== undefined && !docScope.isWellFormed()) {
              expect(() => buildStackScopeKey(scope)).toThrow(/well-formed scalar/)
              illFormedRejectedHits += 1
              continue
            }
            const key = buildStackScopeKey(scope)
            expect(key.length).toBeGreaterThan(0)
            expect(matchesStackScope(key, key)).toBe(true)
            expect(matchesStackScope(undefined, key)).toBe(false)
            expect(matchesStackScope('  ', key)).toBe(false)
            expect(matchesStackScope('bad\uD800key', key)).toBe(false)
            expect(matchesStackScope(key, 'bad\uD800key')).toBe(false)
            if (verified) {
              verifiedHits += 1
            } else {
              unverifiedHits += 1
            }
          }
        }
      }
    }

    expect(verifiedHits).toBeGreaterThan(0)
    expect(unverifiedHits).toBeGreaterThan(0)
    expect(illFormedRejectedHits).toBeGreaterThan(0)
    expect(
      hasVerifiedBranchPlant(
        resolveStackScope({
          environment: 'JDV',
          userId: 'OP1',
          branchPlant: '00\uD80030',
          stackId: 's',
        }),
      ),
    ).toBe(false)
    expect(
      buildStackScopeKey(
        resolveStackScope({
          environment: 'JDV',
          userId: '001',
          branchPlant: '00030',
          stackId: 's',
        }),
      ),
    ).not.toBe(
      buildStackScopeKey(
        resolveStackScope({ environment: 'JDV', userId: '1', branchPlant: '30', stackId: 's' }),
      ),
    )
    expect(
      buildStackScopeKey(
        resolveStackScope({
          environment: 'JDV',
          userId: 'a|b',
          branchPlant: 'c',
          stackId: 's',
        }),
      ),
    ).not.toBe(
      buildStackScopeKey(
        resolveStackScope({
          environment: 'JDV',
          userId: 'a',
          branchPlant: 'b|c',
          stackId: 's',
        }),
      ),
    )

    const tokenArb = fc
      .string({ minLength: 1, maxLength: 12 })
      .filter((s) => s.trim().length > 0 && s.isWellFormed())
    fc.assert(
      fc.property(tokenArb, tokenArb, tokenArb, tokenArb, (u1, b1, u2, b2) => {
        const k1 = buildStackScopeKey(
          resolveStackScope({ environment: 'JDV', userId: u1, branchPlant: b1, stackId: 's' }),
        )
        const k2 = buildStackScopeKey(
          resolveStackScope({ environment: 'JDV', userId: u2, branchPlant: b2, stackId: 's' }),
        )
        expect(matchesStackScope(k1, k1)).toBe(true)
        if (u1.trim() !== u2.trim() || b1.trim() !== b2.trim()) {
          expect(k1).not.toBe(k2)
        }
      }),
      { numRuns: 100, seed: 2026 },
    )
    expect(canonicalKeyScalar({ nested: 1 }, { uppercase: true })).toBeUndefined()
    expect(canonicalKeyScalar(Number.NaN, { uppercase: true })).toBeUndefined()
  })
})
