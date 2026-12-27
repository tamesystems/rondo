import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  checkScriptRuntimeSupport,
  compileExecutablePlan,
  compileExecutablePlanAsync,
  FIELD_DISPOSITION_LEDGER,
  isCompiledExecutablePlan,
  StackSession,
  type StackSpec,
} from './core.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

function makeBaseSpec(overrides?: Partial<StackSpec>): StackSpec {
  return {
    version: 1,
    meta: { id: 'gc9-gates-spec', title: 'GC-9 Gates Spec' },
    initialCard: 'main',
    initialState: { orderNo: 'SO-100', failureFlag: '', lastStatus: '' },
    orchestrations: {
      postOrder: {
        name: 'ORCH_POST_ORDER',
        label: 'Post Order',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmationEvidence: { requiredKeys: ['orderId'] },
        confirmMessage: 'Post this order?',
      },
    },
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'actions',
            id: 'main-actions',
            buttons: [
              {
                id: 'btn-post',
                label: 'Post Order',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'postOrder',
                    confirm: true,
                    inputs: { OrderNo: { $state: 'orderNo' } },
                    onFailure: [{ type: 'setState', key: 'failureFlag', value: 'failed' }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    ...overrides,
  }
}

describe('GC-9.2 / GC-9.3: Certified CompiledExecutablePlan, runTransaction.onFailure, Continue-on-Error, and fail-closed UA', () => {
  it('GC-9.2: compiles valid specs into an unforgeable CompiledExecutablePlan and rejects forged or non-compliant specs', async () => {
    const valid = makeBaseSpec()
    const syncResult = compileExecutablePlan(valid)
    expect(syncResult.ok).toBe(true)
    if (syncResult.ok) {
      expect(isCompiledExecutablePlan(syncResult.plan)).toBe(true)
      expect(Object.keys(syncResult.plan.mutationBindings)).toEqual(['postOrder'])
    }

    const asyncResult = await compileExecutablePlanAsync(valid)
    expect(asyncResult.ok).toBe(true)
    if (asyncResult.ok) {
      expect(isCompiledExecutablePlan(asyncResult.plan)).toBe(true)
    }

    // Structural forgery cannot pass the runtime WeakSet brand check.
    expect(isCompiledExecutablePlan({ spec: valid, findings: [], mutationBindings: {} })).toBe(
      false,
    )
    expect(isCompiledExecutablePlan(null)).toBe(false)

    // Removing confirmationEvidence must fail compilation with MUTATION_MISSING_CONFIRMATION_EVIDENCE.
    const noEvidence = makeBaseSpec({
      orchestrations: {
        postOrder: {
          name: 'ORCH_POST_ORDER',
          label: 'Post Order',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmMessage: 'Post this order?',
        },
      },
    })
    const rejected = await compileExecutablePlanAsync(noEvidence)
    expect(rejected.ok).toBe(false)
    if (!rejected.ok) {
      expect(
        rejected.findings.some((f) => f.code === 'MUTATION_MISSING_CONFIRMATION_EVIDENCE'),
      ).toBe(true)
    }

    expect(FIELD_DISPOSITION_LEDGER['runTransaction.onFailure'].descriptorSlot).toBe(true)
  })

  it('GC-9.2: executes runTransaction.onFailure on paused_failed and skips it on paused_unconfirmed', async () => {
    const txSpec = makeBaseSpec({
      transactions: {
        orderTx: {
          label: 'Order Transaction',
          steps: [
            {
              id: 'post',
              label: 'Post Order',
              kind: 'orchestration',
              binding: 'postOrder',
              inputs: { OrderNo: { $state: 'orderNo' } },
            },
          ],
        },
      },
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'actions',
              id: 'tx-acts',
              buttons: [
                {
                  id: 'btn-run-tx',
                  label: 'Run Tx',
                  variant: 'primary',
                  actions: [
                    {
                      type: 'runTransaction',
                      transactionId: 'orderTx',
                      confirm: true,
                      onFailure: [{ type: 'setState', key: 'failureFlag', value: 'tx-failed' }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    })

    // 1. Explicit JDE rejection -> paused_failed -> runs onFailure.
    const failEnv = {
      ...createMemoryStackRuntimeEnv('gc9-tx-fail', { effectMode: 'live' }),
      journalStore: createMemoryJournalStore({ durability: 'strict' }),
    }
    const failE1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: vi.fn(async () => ({
          jde__status: 'ERROR',
          message: 'Order is locked in P4210.',
        })),
      },
    }
    const failSession = new StackSession(() => {}, failEnv)
    failSession.sync(txSpec, failE1)
    await failSession.runActions([
      {
        type: 'runTransaction',
        transactionId: 'orderTx',
        onFailure: [{ type: 'setState', key: 'failureFlag', value: 'tx-failed' }],
      },
    ])
    failSession.snapshot.pendingConfirm?.onConfirm()
    await vi.waitFor(() => {
      expect(failSession.snapshot.state['failureFlag']).toBe('tx-failed')
    })
    failSession.dispose()

    // 2. Bare SUCCESS (lacking confirmationEvidence) -> paused_unconfirmed -> MUST NOT run onFailure.
    const unconfirmedEnv = {
      ...createMemoryStackRuntimeEnv('gc9-tx-unconfirmed', { effectMode: 'live' }),
      journalStore: createMemoryJournalStore({ durability: 'strict' }),
    }
    const unconfirmedE1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: vi.fn(async () => ({ jde__status: 'SUCCESS' })),
      },
    }
    const unconfirmedSession = new StackSession(() => {}, unconfirmedEnv)
    unconfirmedSession.sync(txSpec, unconfirmedE1)
    await unconfirmedSession.runActions([
      {
        type: 'runTransaction',
        transactionId: 'orderTx',
        onFailure: [{ type: 'setState', key: 'failureFlag', value: 'tx-failed' }],
      },
    ])
    unconfirmedSession.snapshot.pendingConfirm?.onConfirm()
    await vi.waitFor(() => {
      expect(unconfirmedSession.snapshot.journalRuns[0]?.status).toBe('paused_unconfirmed')
    })
    expect(unconfirmedSession.snapshot.state['failureFlag']).toBe('')
    unconfirmedSession.dispose()
  })

  it('GC-9.3: settles JDE error replies to unknown when binding.containsContinueOnError is true', async () => {
    const spec = makeBaseSpec({
      orchestrations: {
        postOrder: {
          name: 'ORCH_POST_ORDER',
          label: 'Post Order',
          mode: 'mutation',
          inputFormat: 'inputs',
          containsContinueOnError: true,
          confirmationEvidence: { requiredKeys: ['orderId'] },
          confirmMessage: 'Post this order?',
        },
      },
    })
    const env = {
      ...createMemoryStackRuntimeEnv('gc9-continue-on-error', { effectMode: 'live' }),
      journalStore: createMemoryJournalStore({ durability: 'strict' }),
    }
    const invoke = vi.fn(async () => ({
      jde__status: 'ERROR',
      message: 'Step 2 failed after Step 1 committed.',
    }))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: { invoke },
    }
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postOrder',
        inputs: { OrderNo: 'SO-100' },
        onFailure: [{ type: 'setState', key: 'failureFlag', value: 'ran-failure' }],
      },
    ])
    if (session.snapshot.pendingConfirm !== undefined) {
      session.snapshot.pendingConfirm.onConfirm()
      await vi.waitFor(() => {
        expect(session.snapshot.notice?.status).toBe('unknown')
      })
    }
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(session.snapshot.notice?.status).toBe('unknown')
    // Must not execute onFailure when outcome is uncertain (partial commit possible).
    expect(session.snapshot.state['failureFlag']).toBe('')
    session.dispose()
  })

  it('GC-9.2: fails closed in checkScriptRuntimeSupport for unrecognized browser user agents', () => {
    const unknown = checkScriptRuntimeSupport({
      userAgent: 'Mozilla/5.0 UnknownEnterpriseBrowser/1.0',
      isSecureContext: true,
      hasRandomUUID: true,
    })
    expect(unknown.supported).toBe(false)
    expect(unknown.reason).toContain('Unrecognized browser runtime')

    const supported = checkScriptRuntimeSupport({
      userAgent: 'Mozilla/5.0 AppleWebKit/537.36 Chrome/142.0.0.0 Safari/537.36',
      isSecureContext: true,
      hasRandomUUID: true,
    })
    expect(supported.supported).toBe(true)
  })
})
