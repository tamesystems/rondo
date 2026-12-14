import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it } from 'vite-plus/test'

import {
  createMemoryStackRuntimeEnv,
  readMutationCheckpointAsync,
  type StackRuntimeEnv,
} from './bulk-recovery.ts'
import {
  decodeMutationCheckpointJournal,
  journalRecordToMutationCheckpoint,
  mutationCheckpointScopeKey,
} from './mutation-checkpoint-journal.ts'
import {
  createPreparedDispatchUnit,
  dispatchPreparedMutation,
  measureUtf8Bytes,
} from './prepared-dispatch.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'

function createTestSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'wave2-1-receipt', title: 'Wave 2.1 Receipt' },
    orchestrations: {
      postReceipt: {
        name: 'ORCH_POST_RECEIPT',
        label: 'Post Receipt',
        mode: 'mutation',
        inputFormat: 'inputs',
        reconcileBinding: {
          bindingKey: 'checkReceipt',
          baselineRowsPath: 'openLines',
        },
      },
      checkReceipt: {
        name: 'ORCH_CHECK_RECEIPT',
        label: 'Check Receipt',
        mode: 'query',
        inputFormat: 'inputs',
      },
    },
    initialState: {
      orderNumber: '00045120',
      qty: '5',
      openLines: [
        { lineNumber: '1.000', item: '00240118', openQty: 10 },
        { lineNumber: '2.000', item: '00240119', openQty: 4 },
      ],
    },
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

describe('Wave 2-Pre (S2.1) & Wave 2.1: PreparedDispatchUnit and frozen checkpoints', () => {
  it('deeply freezes resolvedInputs, mappedPayload, and baselineRows so later mutations cannot alter them', () => {
    const inputs: Record<string, unknown> = { orderNumber: '00045120', nested: { lot: '001' } }
    const baseline = [{ lineNumber: '1.000', openQty: 10 }]
    const unit = createPreparedDispatchUnit({
      specId: 'wave2-1-receipt',
      bindingKey: 'postReceipt',
      orchestration: 'ORCH_POST_RECEIPT',
      label: 'Post Receipt',
      inputsSummary: 'orderNumber=00045120',
      resolvedInputs: inputs,
      mappedPayload: { inputs: [{ name: 'orderNumber', value: '00045120' }] },
      baselineRows: baseline,
      now: 1_700_000_000_000,
    })

    inputs['orderNumber'] = 'MUTATED'
    ;(inputs['nested'] as Record<string, unknown>)['lot'] = '999'
    baseline[0]!['openQty'] = 999

    expect(unit.resolvedInputs['orderNumber']).toBe('00045120')
    expect((unit.resolvedInputs['nested'] as Record<string, unknown>)['lot']).toBe('001')
    expect(unit.baselineRows?.[0]?.['openQty']).toBe(10)
    expect(Object.isFrozen(unit)).toBe(true)
    expect(Object.isFrozen(unit.resolvedInputs)).toBe(true)
    expect(unit.payloadBytes).toBeGreaterThan(0)
    expect(measureUtf8Bytes('café')).toBe(5)
  })

  it('persists frozen resolvedInputs, mappedPayload, and baselineRows across restart after an uncertain write', async () => {
    const strictStore = createMemoryJournalStore()
    const baseEnv = createMemoryStackRuntimeEnv('frame-1')
    const env: StackRuntimeEnv = {
      ...baseEnv,
      now: () => 1_700_000_001_000,
      journalStore: strictStore,
    }
    const spec = createTestSpec()
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        async invoke() {
          throw new OutcomeUnknownError('AIS gateway timed out after request dispatch')
        },
      },
    }

    const session1 = new StackSession(() => {}, env)
    session1.sync(spec, e1)

    const outcome = await session1.runActions([
      {
        type: 'callOrchestration',
        binding: 'postReceipt',
        inputs: {
          orderNumber: { $state: 'orderNumber' },
          qty: { $state: 'qty' },
        },
      },
    ])
    expect(outcome).toBe('halted')
    expect(session1.snapshot.pendingReconcile?.status).toBe('uncertain')
    expect(session1.snapshot.pendingReconcile?.resolvedInputs).toEqual({
      orderNumber: '00045120',
      qty: '5',
    })
    expect(session1.snapshot.pendingReconcile?.baselineRows).toEqual([
      { lineNumber: '1.000', item: '00240118', openQty: 10 },
      { lineNumber: '2.000', item: '00240119', openQty: 4 },
    ])

    // Mutate live state on session1 — persisted checkpoint remains untouched across a fresh reload.
    session1.setState('orderNumber', '99999999')
    session1.setState('openLines', [])

    const persisted = await readMutationCheckpointAsync(spec.meta.id, env)
    expect(persisted?.status).toBe('uncertain')
    expect(persisted?.resolvedInputs).toEqual({ orderNumber: '00045120', qty: '5' })
    expect(persisted?.baselineRows?.[0]?.['item']).toBe('00240118')

    // A restarted session hydrates the exact frozen checkpoint and blocks new writes until reconciled.
    const session2 = new StackSession(() => {}, env)
    session2.sync(spec, e1)
    session2.startCurrentCard()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(session2.snapshot.pendingReconcile?.resolvedInputs).toEqual({
      orderNumber: '00045120',
      qty: '5',
    })
    expect(session2.snapshot.pendingReconcile?.baselineRows).toHaveLength(2)
  })

  it('blocks before hitting AIS when checkpoint storage fails and supports v0.1.0 legacy upgrade', async () => {
    let calls = 0
    const brokenEnv: StackRuntimeEnv = {
      ...createMemoryStackRuntimeEnv('broken'),
      storage: () => ({
        getItem: () => null,
        setItem: () => {
          throw new Error('QuotaExceededError')
        },
        removeItem: () => {},
      }),
    }
    const unit = createPreparedDispatchUnit({
      specId: 'legacy-test',
      bindingKey: 'postReceipt',
      orchestration: 'ORCH_POST_RECEIPT',
      label: 'Post Receipt',
      inputsSummary: 'orderNumber=1',
      resolvedInputs: { orderNumber: '1' },
      mappedPayload: { inputs: [{ name: 'orderNumber', value: '1' }] },
      now: 1_700_000_002_000,
    })

    const res = await dispatchPreparedMutation({
      unit,
      env: brokenEnv,
      send: async () => {
        calls += 1
        return { ok: true }
      },
      classify: () => ({ status: 'success', message: 'OK' }),
    })
    expect(res.outcome).toBe('blocked')
    expect(calls).toBe(0)

    // v0.1.0 legacy flat MutationCheckpoint still upgrades cleanly with undefined new fields.
    const legacyRaw = JSON.stringify({
      specId: 'legacy-test',
      bindingKey: 'postReceipt',
      orchestration: 'ORCH_POST_RECEIPT',
      label: 'Post Receipt',
      inputsSummary: 'orderNumber=1',
      status: 'unknown',
      message: 'Timed out',
      updatedAt: 1_700_000_000_000,
    })
    const upgraded = decodeMutationCheckpointJournal(
      mutationCheckpointScopeKey('legacy-test'),
      legacyRaw,
    )
    const cp = journalRecordToMutationCheckpoint('legacy-test', upgraded)
    expect(cp?.status).toBe('uncertain')
    expect(cp?.inputsSummary).toBe('orderNumber=1')
    expect(cp?.resolvedInputs).toBeUndefined()
  })
})
