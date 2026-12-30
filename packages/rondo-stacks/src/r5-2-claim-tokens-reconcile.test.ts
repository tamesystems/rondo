import { AttemptConflictError, CheckpointWriteError } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import { testSessionEnvelope } from './reconciliation.test-support.ts'
import {
  mutationCheckpointTokenOf,
  readMutationCheckpointAsync,
  resolveMutationCheckpointAsync,
  type MutationCheckpoint,
  type StackRuntimeEnv,
  type StackStorage,
} from './bulk-recovery.ts'
import {
  buildSessionExecutionEnvelope,
  type SessionExecutionEnvelope,
} from './execution-envelope.ts'
import { createPreparedDispatchUnit, dispatchPreparedMutation } from './prepared-dispatch.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

async function dispatchUncertainCheckpoint(
  env: StackRuntimeEnv,
  overrides: {
    readonly specId: string
    readonly executionEnvelope?: SessionExecutionEnvelope | undefined
    readonly inputsSummary?: string | undefined
    readonly message: string
    readonly now: number
  },
): Promise<MutationCheckpoint> {
  const unit = createPreparedDispatchUnit({
    specId: overrides.specId,
    bindingKey: 'postReceipt',
    orchestration: 'ORCH_POST_RECEIPT',
    label: 'Post Receipt',
    inputsSummary: overrides.inputsSummary ?? 'OrderNumber=ORD-100',
    resolvedInputs: { OrderNumber: 'ORD-100' },
    mappedPayload: {},
    ...(overrides.executionEnvelope !== undefined
      ? { executionEnvelope: overrides.executionEnvelope }
      : {}),
    now: overrides.now,
  })
  const res = await dispatchPreparedMutation({
    unit,
    env,
    send: async () => ({ status: 'WARNING', message: overrides.message }),
    classify: () => ({ status: 'unknown', message: overrides.message }),
  })
  if (res.outcome !== 'uncertain') {
    throw new Error(`Expected uncertain checkpoint outcome, got ${res.outcome}`)
  }
  return res.checkpoint
}

function createFrozenEnv(options?: {
  readonly backing?: Map<string, string>
  readonly failGet?: () => boolean
  readonly failSet?: () => boolean
  readonly failRemove?: () => boolean
  readonly journalStore?: StackRuntimeEnv['journalStore']
}): { readonly env: StackRuntimeEnv; readonly backing: Map<string, string> } {
  const backing = options?.backing ?? new Map<string, string>()
  const storage: StackStorage = {
    async getItem(key) {
      await Promise.resolve()
      if (options?.failGet?.()) {
        throw new Error('Injected storage read error')
      }
      return backing.get(key) ?? null
    },
    async setItem(key, value) {
      await Promise.resolve()
      if (options?.failSet?.()) {
        throw new Error('Injected storage write error')
      }
      backing.set(key, value)
    },
    async removeItem(key) {
      await Promise.resolve()
      if (options?.failRemove?.()) {
        throw new Error('Injected storage remove error')
      }
      backing.delete(key)
    },
  }
  const env: StackRuntimeEnv = {
    effectMode: 'live',
    ownerId: 'r5-2-owner',
    now: () => 1_750_000_000_000,
    locks: () => undefined,
    storage: () => storage,
    ...(options?.journalStore !== undefined
      ? { journalStore: options.journalStore }
      : { mutationDurability: 'accept-best-effort' as const }),
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
  return { env, backing }
}

function makeReconcileSpec(overrides?: Partial<StackSpec>): StackSpec {
  return {
    version: 1,
    meta: { id: 'r5-2-spec', title: 'R5.2 Safety Spec' },
    orchestrations: {
      postReceipt: {
        name: 'ORCH_POST_RECEIPT',
        label: 'Post Receipt',
        mode: 'mutation',
        inputFormat: 'inputs',
        reconcileBinding: {
          bindingKey: 'checkOrder',
          inputs: { OrderNumber: { $state: 'orderNo' } },
          targetStateKey: 'reconcileView',
          baselineRowsPath: 'openLines',
          match: {
            keys: ['lineNumber'],
            expect: [{ field: 'openQty', stagedField: 'receiveQty', mode: 'decreasedBy' }],
          },
        },
      },
      checkOrder: {
        name: 'ORCH_CHECK_ORDER',
        label: 'Check Order',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'rows',
      },
    },
    initialState: {
      orderNo: 'ORD-100',
      openLines: [{ lineNumber: '1.000', openQty: 10 }],
      reconcileView: [{ keep: 'existing' }],
    },
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
    ...overrides,
  }
}

describe('R5.2: immutable claim tokens, active-ownership reconcile guard, and live defect fixes', () => {
  it('generates collision-resistant tokens under frozen clocks and rejects stale revision clears/resolves', async () => {
    const { env } = createFrozenEnv()

    const unit1 = createPreparedDispatchUnit({
      specId: 'r5-2-spec',
      bindingKey: 'postReceipt',
      orchestration: 'ORCH_POST_RECEIPT',
      label: 'Post Receipt',
      inputsSummary: 'OrderNumber=ORD-100',
      resolvedInputs: { OrderNumber: 'ORD-100' },
      mappedPayload: {},
      now: 1_750_000_000_000,
    })
    const unit2 = createPreparedDispatchUnit({
      specId: 'r5-2-spec',
      bindingKey: 'postReceipt',
      orchestration: 'ORCH_POST_RECEIPT',
      label: 'Post Receipt',
      inputsSummary: 'OrderNumber=ORD-100',
      resolvedInputs: { OrderNumber: 'ORD-100' },
      mappedPayload: {},
      now: 1_750_000_000_000,
    })
    expect(unit1.unitId).not.toBe(unit2.unitId)
    expect(unit1.unitId).not.toMatch(/^mc-\d+-\d+$/)

    const currentEnvelope = testSessionEnvelope('r5-2-spec')
    const cp1 = await dispatchUncertainCheckpoint(env, {
      executionEnvelope: currentEnvelope,
      specId: 'r5-2-spec',
      message: 'Timed out',
      now: 1_750_000_000_000,
    })
    const token1 = mutationCheckpointTokenOf(cp1)
    expect(token1).toBeDefined()
    expect(token1!.attemptId).not.toMatch(/^mc-\d+/)

    // Stale revision resolve fails closed with AttemptConflictError and preserves the stored checkpoint.
    await expect(
      resolveMutationCheckpointAsync({
        currentEnvelope,
        checkpoint: { ...cp1, revision: 'stale-rev' },
        verdict: 'absent',
        env,
      }),
    ).rejects.toBeInstanceOf(AttemptConflictError)
    expect(await readMutationCheckpointAsync('r5-2-spec', env)).toBeDefined()

    // Exact token resolves cleanly, then a second checkpoint at the same frozen timestamp gets distinct IDs.
    await resolveMutationCheckpointAsync({
      checkpoint: cp1,
      currentEnvelope,
      verdict: 'absent',
      env,
    })
    expect(await readMutationCheckpointAsync('r5-2-spec', env)).toBeUndefined()

    const cp2 = await dispatchUncertainCheckpoint(env, {
      executionEnvelope: currentEnvelope,
      specId: 'r5-2-spec',
      message: 'Timed out again',
      now: 1_750_000_000_000,
    })
    const token2 = mutationCheckpointTokenOf(cp2)
    expect(token2).toBeDefined()
    expect(token2!.attemptId).not.toBe(token1!.attemptId)
    expect(token2!.revision).not.toBe(token1!.revision)

    // Resolving cp2 with cp1's stale token rejects with AttemptConflictError.
    await expect(
      resolveMutationCheckpointAsync({ checkpoint: cp1, currentEnvelope, verdict: 'absent', env }),
    ).rejects.toBeInstanceOf(AttemptConflictError)
    expect(await readMutationCheckpointAsync('r5-2-spec', env)).toBeDefined()
  })

  it('prevents concurrent reconciliation of an actively in-flight pending mutation attempt', async () => {
    const strictStore = createMemoryJournalStore({ durability: 'strict' })
    const { env } = createFrozenEnv({ journalStore: strictStore })
    const spec = makeReconcileSpec()

    let releaseWrite!: (reply: unknown) => void
    let markSent!: () => void
    const sent = new Promise<void>((resolve) => {
      markSent = resolve
    })
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: async () => {
          markSent()
          return new Promise((resolve) => {
            releaseWrite = resolve
          })
        },
      },
    }

    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)

    const inFlight = session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postReceipt',
        inputs: { lineNumber: '1.000', receiveQty: 5 },
      },
    ])
    await sent

    const livePending = await readMutationCheckpointAsync(spec.meta.id, env)
    expect(livePending?.status).toBe('pending')
    expect(mutationCheckpointTokenOf(livePending!)).toBeDefined()

    // While the mutation is still actively dispatching, reconcileAttempt MUST reject with AttemptConflictError.
    await expect(
      resolveMutationCheckpointAsync({
        checkpoint: livePending!,
        currentEnvelope: session.snapshot.executionEnvelope!,
        verdict: 'absent',
        env,
      }),
    ).rejects.toBeInstanceOf(AttemptConflictError)
    expect((await readMutationCheckpointAsync(spec.meta.id, env))?.status).toBe('pending')

    releaseWrite({ jde__status: 'SUCCESS' })
    expect(await inFlight).toBe('completed')
    expect(await readMutationCheckpointAsync(spec.meta.id, env)).toBeUndefined()
  })

  it('keeps UI locked if revision-checked resolution fails and rejects stale expectedToken', async () => {
    let blockSettleWrite = false
    const { env } = createFrozenEnv({ failSet: () => blockSettleWrite })
    const spec = makeReconcileSpec()
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: async () => {
          throw new OutcomeUnknownError('Gateway 504 after send')
        },
      },
    }

    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postReceipt',
        inputs: { lineNumber: '1.000', receiveQty: 5 },
      },
    ])

    const pending = session.snapshot.pendingReconcile
    expect(pending).toBeDefined()
    const token = mutationCheckpointTokenOf(pending!)
    expect(token).toBeDefined()

    // Stale expectedToken refuses to unlock.
    expect(
      await session.acknowledgeReconcile({
        verdict: 'absent',
        expectedToken: { ...token!, revision: 'wrong-revision' },
      }),
    ).toBe(false)
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(session.snapshot.sessionPhase).toBe('reconciling')

    // Storage failure during settlement keeps UI locked in reconciling with an error message.
    blockSettleWrite = true
    expect(await session.acknowledgeReconcile({ verdict: 'absent', expectedToken: token! })).toBe(
      false,
    )
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(session.snapshot.sessionPhase).toBe('reconciling')
    expect(session.snapshot.reconcileCheck.error).toContain('Failed to write journal record')

    // Once storage recovers, revision-checked resolution unlocks cleanly with the original token.
    blockSettleWrite = false
    expect(await session.acknowledgeReconcile({ verdict: 'absent', expectedToken: token! })).toBe(
      true,
    )
    expect(session.snapshot.pendingReconcile).toBeUndefined()
    expect(session.snapshot.sessionPhase).toBe('idle')
  })

  it('uses captured attempt reconcileInputs/baseline and never writes error-reply data into targetStateKey', async () => {
    const observedCheckInputs: Record<string, unknown>[] = []
    let checkReply: unknown = {
      jde__status: 'ERROR',
      message: 'AIS query unavailable',
      rows: [{ corrupted: true }],
    }
    const spec = makeReconcileSpec()
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: async (name, inputs) => {
          if (name === 'ORCH_POST_RECEIPT') {
            throw new OutcomeUnknownError('Socket reset mid-write')
          }
          observedCheckInputs.push({ ...(inputs as Record<string, unknown>) })
          return checkReply
        },
      },
    }

    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv('capture-inputs', { effectMode: 'live' }),
    )
    session.sync(spec, e1)
    session.startCurrentCard()

    // Dispatch while orderNo='ORD-100' and openLines=[{ lineNumber: '1.000', openQty: 10 }]
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postReceipt',
        inputs: { lineNumber: '1.000', receiveQty: 5 },
      },
    ])
    expect(session.snapshot.pendingReconcile?.reconcileInputs).toEqual({ OrderNumber: 'ORD-100' })

    // Mutate live form state AFTER timeout so current session state diverges from the attempted write.
    session.setState('orderNo', 'ORD-999')
    session.setState('openLines', [])

    // 1. Error reply from reconcile query MUST NOT overwrite targetStateKey ('reconcileView').
    expect(await session.checkPendingReconcile()).toBe(false)
    expect(observedCheckInputs[0]).toEqual({
      inputs: [{ name: 'OrderNumber', value: 'ORD-100' }],
    })
    expect(session.snapshot.state.reconcileView).toEqual([{ keep: 'existing' }])
    expect(session.snapshot.reconcileCheck.phase).toBe('unchecked')
    expect(session.snapshot.reconcileCheck.error).toContain('AIS query unavailable')

    // 2. Successful reply updates targetStateKey and confirms against captured baseline (10 -> 5).
    checkReply = { jde__status: 'SUCCESS', rows: [{ lineNumber: '1.000', openQty: 5 }] }
    expect(await session.checkPendingReconcile()).toBe(true)
    expect(observedCheckInputs[1]).toEqual({
      inputs: [{ name: 'OrderNumber', value: 'ORD-100' }],
    })
    expect(session.snapshot.state.reconcileView).toEqual([{ lineNumber: '1.000', openQty: 5 }])
    expect(session.snapshot.reconcileCheck.verdict).toBe('confirmed')
  })

  it('fixes branch-scoped mutating Psychoscript claim/clear so scripts never leak branch checkpoints', async () => {
    let throwUnknown = false
    let writeCalls = 0
    const spec = makeReconcileSpec({
      scripts: {
        postViaScript: {
          label: 'Script Post',
          mutates: true,
          code: "const r = await call('postReceipt', { lineNumber: '1.000', receiveQty: 1 }); return r;",
        },
      },
    })
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: async () => {
          writeCalls += 1
          if (throwUnknown) {
            throw new OutcomeUnknownError('Script write timed out')
          }
          return { jde__status: 'SUCCESS' }
        },
      },
    }

    const env = createMemoryStackRuntimeEnv('branch-script-test', { effectMode: 'live' })
    const session = new StackSession(() => {}, env)
    session.setOperatingContext({
      branchPlant: '00030',
      authorizedBranches: [
        { code: '00030', label: 'Dallas' },
        { code: '00040', label: 'Chicago' },
      ],
    })
    session.sync(spec, e1)
    session.startCurrentCard()

    // 1. Successful mutating script clears its branch-scoped checkpoint (`v2|mutation-checkpoint|r5-2-spec|00030`).
    const first = await session.runActions([{ type: 'runScript', scriptId: 'postViaScript' }])
    expect(first).toBe('completed')
    expect(writeCalls).toBe(1)
    expect(
      await readMutationCheckpointAsync({ stackId: 'r5-2-spec', branchPlant: '00030' }, env),
    ).toBeUndefined()

    // 2. Follow-up mutation in the same branch is NOT blocked by a leaked in-flight checkpoint.
    const second = await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postReceipt',
        inputs: { lineNumber: '1.000', receiveQty: 1 },
      },
    ])
    expect(second).toBe('completed')
    expect(writeCalls).toBe(2)

    // 3. Unknown mutating script persists a token-bound branch-scoped checkpoint and unlocks cleanly.
    throwUnknown = true
    await session.runActions([{ type: 'runScript', scriptId: 'postViaScript' }])
    expect(session.snapshot.pendingReconcile?.scopeKey).toBe(
      'v2|mutation-checkpoint|r5-2-spec|00030',
    )
    expect(session.snapshot.sessionPhase).toBe('reconciling')
    const scriptToken = mutationCheckpointTokenOf(session.snapshot.pendingReconcile!)!
    expect(
      await session.acknowledgeReconcile({ verdict: 'absent', expectedToken: scriptToken }),
    ).toBe(true)
    expect(
      await readMutationCheckpointAsync({ stackId: 'r5-2-spec', branchPlant: '00030' }, env),
    ).toBeUndefined()
  })

  it('propagates readMutationCheckpointAsync errors and blocks StackSession mutations fail-closed', async () => {
    const { env } = createFrozenEnv({ failGet: () => true })
    await expect(readMutationCheckpointAsync('r5-2-spec', env)).rejects.toBeInstanceOf(
      CheckpointWriteError,
    )

    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const session = new StackSession(() => {}, env)
    session.sync(makeReconcileSpec(), {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: { invoke },
    })
    session.startCurrentCard()

    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postReceipt',
        inputs: { lineNumber: '1.000', receiveQty: 1 },
      },
    ])
    expect(invoke).not.toHaveBeenCalled()
    expect(session.snapshot.notice?.status).toBe('unknown')
    expect(session.snapshot.notice?.headline).toContain('checkpoint unreadable')
  })

  it('never hides a blocking checkpoint on the active durable scope when executionEnvelope user differs', async () => {
    const { env } = createFrozenEnv()
    const spec = makeReconcileSpec()
    const userAEnvelope = buildSessionExecutionEnvelope({
      spec,
      enterpriseOne: {
        user: { userId: 'USER_A', environment: 'JPD920' },
        client: { invoke: async () => ({}) },
      },
    })

    await dispatchUncertainCheckpoint(env, {
      specId: spec.meta.id,
      executionEnvelope: userAEnvelope,
      message: 'User A unconfirmed write',
      now: 1_750_000_000_000,
    })

    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const session = new StackSession(() => {}, env)
    session.sync(spec, {
      user: { userId: 'USER_B', environment: 'JPD920' },
      client: { invoke },
    })
    session.startCurrentCard()

    await vi.waitFor(() => {
      expect(session.snapshot.pendingReconcile?.executionEnvelope?.userId).toBe('USER_A')
      expect(session.snapshot.pendingReconcile?.executionEnvelope?.environment).toBe('JPD920')
    })
    expect(session.snapshot.sessionPhase).toBe('reconciling')

    // User B cannot silently bypass the lock OR attest User A's mismatched envelope!
    const userAToken = mutationCheckpointTokenOf(session.snapshot.pendingReconcile!)!
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postReceipt',
        inputs: { lineNumber: '1.000', receiveQty: 1 },
      },
    ])
    expect(invoke).not.toHaveBeenCalled()
    expect(
      await session.acknowledgeReconcile({ verdict: 'absent', expectedToken: userAToken }),
    ).toBe(false)
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(session.snapshot.sessionPhase).toBe('reconciling')

    // When User A resumes with matching executionEnvelope, explicit revision-checked reconcile unlocks cleanly.
    const sessionA = new StackSession(() => {}, env)
    sessionA.sync(spec, {
      user: { userId: 'USER_A', environment: 'JPD920' },
      client: { invoke },
    })
    sessionA.startCurrentCard()
    await vi.waitFor(() => {
      expect(sessionA.snapshot.pendingReconcile).toBeDefined()
    })
    expect(
      await sessionA.acknowledgeReconcile({
        verdict: 'absent',
        expectedToken: userAToken,
        expectedEnvelope: userAEnvelope,
      }),
    ).toBe(true)
    expect(sessionA.snapshot.pendingReconcile).toBeUndefined()
    expect(sessionA.snapshot.sessionPhase).toBe('idle')
  })
})
