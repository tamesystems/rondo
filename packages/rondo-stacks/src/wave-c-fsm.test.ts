import { describe, expect, it } from 'vite-plus/test'

import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import { mutationCheckpointTokenOf, type StackRuntimeEnv } from './bulk-recovery.ts'
import {
  canTransitionSessionFsm,
  isSessionBusyPhase,
  sessionPhaseOf,
  stackSessionFSM,
  tryTransitionSessionFsm,
} from './session-fsm.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'

function createMemEnv(): StackRuntimeEnv {
  const data = new Map<string, string>()
  return {
    effectMode: 'live',
    ownerId: 'wave-c-frame',
    now: () => 1_770_000_000_000,
    locks: () => undefined,
    storage: () => ({
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => {
        data.set(key, value)
      },
      removeItem: (key) => {
        data.delete(key)
      },
    }),
    mutationDurability: 'accept-best-effort',
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
}

function makeSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'wave-c-spec', title: 'Wave C FSM Stack' },
    initialState: {},
    initialCard: 'main',
    orchestrations: {
      mutate: { name: 'ORCH_MUTATE', label: 'Mutate', mode: 'mutation', inputFormat: 'inputs' },
      failCall: { name: 'ORCH_FAIL', label: 'Fail Call', mode: 'mutation', inputFormat: 'inputs' },
    },
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [],
      },
    ],
  }
}

describe('Wave C.1: authoritative StackSession FSM & derived busy/confirm/reconcile', () => {
  it('explicitly rejects disallowed transitions while reconciling and derives busy from phase', () => {
    const idle = stackSessionFSM.getInitialSnapshot()
    expect(sessionPhaseOf(idle)).toBe('idle')
    expect(isSessionBusyPhase(sessionPhaseOf(idle))).toBe(false)

    const running = tryTransitionSessionFsm(idle, { type: 'START_WORK' })
    expect(running.accepted).toBe(true)
    expect(isSessionBusyPhase(sessionPhaseOf(running.snapshot))).toBe(true)

    const reconciling = tryTransitionSessionFsm(running.snapshot, { type: 'REQUIRE_RECONCILE' })
    expect(reconciling.accepted).toBe(true)
    expect(sessionPhaseOf(reconciling.snapshot)).toBe('reconciling')
    expect(isSessionBusyPhase(sessionPhaseOf(reconciling.snapshot))).toBe(false)

    // Reconciling MUST reject START_WORK, START_BULK, PROMPT_CONFIRM, and FINISH_WORK
    for (const disallowed of [
      { type: 'START_WORK' } as const,
      { type: 'START_BULK' } as const,
      { type: 'PROMPT_CONFIRM' } as const,
      { type: 'FINISH_WORK' } as const,
    ]) {
      expect(canTransitionSessionFsm(reconciling.snapshot, disallowed)).toBe(false)
      const res = tryTransitionSessionFsm(reconciling.snapshot, disallowed)
      expect(res.accepted).toBe(false)
      expect(sessionPhaseOf(res.snapshot)).toBe('reconciling')
    }

    const acked = tryTransitionSessionFsm(reconciling.snapshot, { type: 'ACK_RECONCILE' })
    expect(acked.accepted).toBe(true)
    expect(sessionPhaseOf(acked.snapshot)).toBe('idle')
  })

  it('transitions cleanly back to idle on definitive call failure and to reconciling on unknown failure without sticking in running', async () => {
    const spec = makeSpec()
    let mode: 'fail' | 'unknown' = 'fail'
    const fake = createFakeOrchestrationClient(() => {
      if (mode === 'unknown') {
        throw new OutcomeUnknownError('Socket closed mid-write')
      }
      return { jde__status: 'ERROR', message: 'Validation failed in JDE' }
    })
    const e1: EnterpriseOne = {
      user: { userId: 'OP01', environment: 'JDV920', role: '*ALL' },
      client: fake.client,
    }

    const session = new StackSession(() => undefined, createMemEnv())
    session.sync(spec, e1)

    // Definitive failure must return FSM to idle and busy to false
    await session.runActions([{ type: 'callOrchestration', binding: 'failCall', inputs: {} }])
    expect(session.snapshot.sessionPhase).toBe('idle')
    expect(session.snapshot.busy).toBe(false)

    // Unknown failure must transition FSM to reconciling and busy to false
    mode = 'unknown'
    await session.runActions([{ type: 'callOrchestration', binding: 'mutate', inputs: {} }])
    expect(session.snapshot.sessionPhase).toBe('reconciling')
    expect(session.snapshot.busy).toBe(false)
    expect(session.snapshot.pendingReconcile?.status).toBe('uncertain')

    // Acknowledge returns cleanly to idle
    const token = mutationCheckpointTokenOf(session.snapshot.pendingReconcile!)!
    expect(await session.acknowledgeReconcile({ verdict: 'absent', expectedToken: token })).toBe(
      true,
    )
    expect(session.snapshot.sessionPhase).toBe('idle')
    expect(session.snapshot.pendingReconcile).toBeUndefined()
  })
})
