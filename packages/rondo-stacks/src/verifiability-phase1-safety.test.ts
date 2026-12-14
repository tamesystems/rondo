import { describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'

import {
  buildStackScopeKey,
  classifyJdeMutationOutcome,
  compareRows,
  createMemoryStackRuntimeEnv,
  createPreparedDispatchUnit,
  dispatchPreparedMutation,
  evaluateReconcileEvidence,
  resolveStackScope,
  StackSession,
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
        status: 'unknown',
        message: 'Timed out',
        updatedAt: 1_700_000_000_000,
      },
      { rows: [{ id: '' }] },
      [{ id: '' }],
      { keys: ['id'] },
    )
    expect(evidence.verdict).toBe('ambiguous')
  })

  it('requires positive confirmation evidence for mutation replies (rejects unrecognized { foo: 1 } as unknown)', async () => {
    expect(classifyJdeMutationOutcome({ foo: 1 }).status).toBe('unknown')
    expect(classifyJdeMutationOutcome({ ok: true }).status).toBe('success')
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
    expect(session.snapshot.pendingReconcile?.status).toBe('unknown')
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

  it('handles unpaired UTF-16 surrogates safely in buildStackScopeKey without throwing URIError', () => {
    const scope = resolveStackScope({
      environment: 'JDV920',
      userId: 'OP\ud8001',
      branchPlant: '00030',
      stackId: 'stack-\udfff',
    })
    const encoded = buildStackScopeKey(scope)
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
      status: 'unknown' as const,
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

    // Repeating payload extraction skips malformed entries and keeps valid rows
    const repeatingEv = evaluateReconcileEvidence(
      {
        ...baseCp,
        mappedPayload: {
          detailInputs: [
            'bad-detail',
            {
              repeatingInputs: [
                'bad-entry',
                { inputs: ['bad-tuple', { name: 'id', value: 'R1' }] },
              ],
            },
          ],
        },
      },
      { moreRecords: false },
      [{ id: 'R1' }],
      { keys: ['id'] },
    )
    expect(repeatingEv.verdict).toBe('confirmed')
    expect(repeatingEv.matchedCount).toBe(1)
  })
})
