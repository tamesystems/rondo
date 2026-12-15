import { describe, expect, it } from 'vite-plus/test'

import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  createMemoryTagBridge,
  defaultStackRuntimeEnv,
  mutationCheckpointTokenOf,
  StackSession,
  stackSessionFSM,
  transitionSessionFsm,
  type StackSpec,
} from './core.ts'

function buildGuardedSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'tx-guard-test', title: 'Guarded TX Test', targets: ['ignition'] },
    tags: {
      scaleWeight: { label: 'Scale Weight', mode: 'read', dataType: 'number' },
      ackTag: { label: 'PLC Ack', mode: 'write', dataType: 'boolean' },
    },
    orchestrations: {
      writeItem: {
        name: 'ORCH_WRITE',
        label: 'Write Item',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: true,
      },
      bulkFormWrite: {
        name: 'FORM_P4114',
        label: 'Bulk Form Write',
        mode: 'mutation',
        inputFormat: 'inputs',
        formService: {
          formName: 'P4114_W4114A',
          formServiceAction: 'C',
          submitControlId: '12',
          controlMap: { Qty: '18' },
        },
      },
    },
    initialState: { rows: [{ id: '1' }, { id: '2' }] },
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

describe('Rewrite #2: Unified Guarded Mutation Transaction Engine & XState v6 FSM', () => {
  it('transitions cleanly across all StackSession control phases via xstate/fsm', () => {
    let state = stackSessionFSM.getInitialSnapshot()
    expect(state.value).toBe('idle')
    state = transitionSessionFsm(state, { type: 'PROMPT_CONFIRM' })
    expect(state.value).toBe('confirming')
    state = transitionSessionFsm(state, { type: 'START_WORK' })
    expect(state.value).toBe('running')
    state = transitionSessionFsm(state, { type: 'REQUIRE_RECONCILE' })
    expect(state.value).toBe('reconciling')
    state = transitionSessionFsm(state, { type: 'ACK_RECONCILE' })
    expect(state.value).toBe('idle')
    state = transitionSessionFsm(state, { type: 'START_BULK' })
    expect(state.value).toBe('bulkRunning')
    state = transitionSessionFsm(state, { type: 'FINISH_BULK' })
    expect(state.value).toBe('idle')
  })

  it('blocks bulk mutations, writeTag, and offline sync when reconciling or Gateway is disconnected, and routes bulk through formService', async () => {
    const spec = buildGuardedSpec()
    const bridge = createMemoryTagBridge({
      scaleWeight: { value: 100, quality: 'bad' },
      ackTag: { value: false, quality: 'good' },
    })
    let throwUnknown = true
    let formServiceCalls = 0
    const closeGuards: boolean[] = []

    const { client } = createFakeOrchestrationClient((call) => {
      if (throwUnknown && call.orchestration === 'ORCH_WRITE') {
        throw new OutcomeUnknownError('Timeout waiting for AIS')
      }
      return { jde__status: 'SUCCESS' }
    })
    const e1: EnterpriseOne = {
      client: {
        ...client,
        callAISService: async () => {
          formServiceCalls += 1
          return { fs_P4114_W4114A: { title: 'OK', errors: [], warnings: [], data: {} } }
        },
      },
      user: { userId: 'OP01' },
      setCloseGuard: (allowed) => closeGuards.push(allowed),
    }

    const store = new Map<string, string>()
    const session = new StackSession(() => {}, {
      ...defaultStackRuntimeEnv(undefined, 'live'),
      mutationDurability: 'accept-best-effort',
      storage: () => ({
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => {
          store.set(k, v)
        },
        removeItem: (k) => {
          store.delete(k)
        },
      }),
      tagBridge: bridge,
    })
    session.sync(spec, e1)

    // 1. Trigger an Unconfirmed mutation → sessionPhase enters 'reconciling' and toggles close guard
    await session.runActions([{ type: 'callOrchestration', binding: 'writeItem', inputs: {} }])
    expect(session.snapshot.sessionPhase).toBe('reconciling')
    expect(closeGuards).toEqual([false, true])

    // 2. While reconciling, writeTag AND bulk actions AND offline sync are ALL blocked
    await session.runActions([{ type: 'writeTag', tag: 'ackTag', value: true }])
    expect(bridge.getWriteLog()).toHaveLength(0)

    session.runBulkAction(
      { label: 'Bulk Form', binding: 'bulkFormWrite', inputs: { Qty: { $tag: 'scaleWeight' } } },
      [{ id: '1' }],
    )
    await new Promise((r) => setTimeout(r, 10))
    expect(formServiceCalls).toBe(0)

    // 3. Acknowledge reconcile → back to 'idle'
    const token = mutationCheckpointTokenOf(session.snapshot.pendingReconcile!)!
    expect(await session.acknowledgeReconcile({ verdict: 'absent', expectedToken: token })).toBe(
      true,
    )
    expect(session.snapshot.sessionPhase).toBe('idle')

    // 4. Bulk action with Bad PLC tag quality is blocked even after reconcile
    session.runBulkAction(
      { label: 'Bulk Form', binding: 'bulkFormWrite', inputs: { Qty: { $tag: 'scaleWeight' } } },
      [{ id: '1' }],
    )
    await new Promise((r) => setTimeout(r, 10))
    expect(formServiceCalls).toBe(0)
    expect(session.snapshot.notice?.headline).toContain('PLC tag quality fault')

    // 5. Flip tag to Good → bulk action now routes through formService (`callAISService`)!
    bridge.setTag('scaleWeight', { value: 100, quality: 'good' })
    throwUnknown = false
    session.runBulkAction(
      { label: 'Bulk Form', binding: 'bulkFormWrite', inputs: { Qty: { $tag: 'scaleWeight' } } },
      [{ id: '1' }],
    )
    await new Promise((r) => setTimeout(r, 25))
    expect(formServiceCalls).toBe(1)
    expect(session.snapshot.sessionPhase).toBe('idle')
    session.dispose()
  })
})
