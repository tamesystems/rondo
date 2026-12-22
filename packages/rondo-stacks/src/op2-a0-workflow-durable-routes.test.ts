import {
  AttemptConflictError,
  CheckpointWriteError,
  dispatchOwnershipKey,
  isClaimedAttempt,
  runDurableEffect,
  type ClaimedAttempt,
} from '@tamesystems/durable-effects'
import {
  createFaultyJournalStore,
  createMemoryJournalStore,
} from '@tamesystems/durable-effects/testing'
import { JdeConfigurationError, JdeError } from '@tamesystems/jde-wire'
import { OutcomeUnknownError } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import * as gateway from './core.ts'

const workflowActions = ['create', 'activate', 'deactivate'] as const

const baseWorkflow = {
  kind: 'studioWorkflowAction',
  action: 'activate',
  processName: 'K0801',
  version: '1',
  environment: 'JDV920',
  omwObjectName: 'WF_K0801',
} as const

function workflowPorts() {
  const dispatchWorkflowAction = vi.fn(
    async (
      request: Omit<gateway.StudioWorkflowActionWriteIntent, 'kind' | 'environment'>,
    ): Promise<gateway.StudioWorkflowActionReceipt> => ({
      action: request.action,
      processName: request.processName,
      version: request.version,
      omwObjectName: request.omwObjectName,
      active: request.action === 'activate',
      message: `Confirmed ${request.action}`,
    }),
  )
  return {
    studioWorkflow: { dispatchWorkflowAction },
  }
}

describe('Studio durable workflow action gateway', () => {
  it('freezes and validates studioWorkflowAction intents for create, activate and deactivate', () => {
    for (const action of workflowActions) {
      const metaData = { tasks: ['Approve'] }
      const intent = gateway.compileStudioWorkflowActionIntent({
        action,
        processName: 'K0801',
        version: '1',
        environment: 'JDV920',
        omwObjectName: 'WF_K0801',
        metaData,
      })
      metaData.tasks.push('Mutated')
      expect(intent).toEqual({
        kind: 'studioWorkflowAction',
        action,
        processName: 'K0801',
        version: '1',
        environment: 'JDV920',
        omwObjectName: 'WF_K0801',
        metaData: { tasks: ['Approve'] },
      })
      expect(gateway.isDurableWriteIntent(intent)).toBe(true)
      expect(Object.isFrozen(intent)).toBe(true)
      expect(Object.isFrozen(intent.metaData)).toBe(true)
    }

    for (const invalid of [
      { processName: ' ' },
      { version: '' },
      { environment: '   ' },
      { action: 'delete' as gateway.StudioWorkflowAction },
    ]) {
      const candidate = { ...baseWorkflow, ...invalid }
      expect(gateway.isDurableWriteIntent(candidate)).toBe(false)
      expect(() => gateway.compileStudioWorkflowActionIntent(candidate)).toThrow(
        JdeConfigurationError,
      )
    }
  })

  it('consumes a single-use ClaimedAttempt permit atomically before dispatching studioWorkflowAction', async () => {
    const transports = workflowPorts()
    for (const action of workflowActions) {
      const intent = gateway.compileStudioWorkflowActionIntent({
        action,
        processName: 'K0801',
        version: '1',
        environment: 'JDV920',
        omwObjectName: 'WF_K0801',
      })
      const result = await runDurableEffect({
        store: createMemoryJournalStore(),
        scopeKey: `workflow-${action}`,
        payload: { intent },
        dispatch: async (attempt) => {
          const handoff = vi.fn(() => expect(isClaimedAttempt(attempt)).toBe(false))
          const execution = gateway.executeIntent(attempt, {
            ...transports,
            onHandoffCommitted: handoff,
          })
          const synchronousCalls = handoff.mock.calls.length
          const output = await execution
          expect(synchronousCalls).toBe(1)
          await expect(gateway.executeIntent(attempt, transports)).rejects.toMatchObject({
            dispatch: 'not-sent',
          })
          return { outcome: 'confirmed', output }
        },
      })
      expect(result).toMatchObject({
        outcome: 'confirmed',
        output: {
          kind: 'studioWorkflowAction',
          receipt: { action, processName: 'K0801', version: '1', active: action === 'activate' },
        },
      })
    }
    expect(transports.studioWorkflow.dispatchWorkflowAction.mock.calls).toEqual([
      [{ action: 'create', processName: 'K0801', version: '1', omwObjectName: 'WF_K0801' }],
      [{ action: 'activate', processName: 'K0801', version: '1', omwObjectName: 'WF_K0801' }],
      [{ action: 'deactivate', processName: 'K0801', version: '1', omwObjectName: 'WF_K0801' }],
    ])
  })

  it('rejects forged, revoked, wrong-kind, missing-transport and unadmitted workflow claims with zero transport calls', async () => {
    const transports = workflowPorts()
    let revoked: ClaimedAttempt | undefined
    let current = true
    const result = await runDurableEffect({
      store: createMemoryJournalStore(),
      scopeKey: 'workflow-guards',
      payload: { intent: baseWorkflow },
      admit: () => current,
      dispatch: async (attempt) => {
        revoked = attempt
        await expect(gateway.executeIntent({ ...attempt }, transports)).rejects.toMatchObject({
          dispatch: 'not-sent',
        })
        await expect(
          gateway.executeIntent(attempt, { ...transports, expectedKind: 'tag' }),
        ).rejects.toThrow(/bound to/)
        await expect(gateway.executeIntent(attempt, {})).rejects.toMatchObject({
          dispatch: 'not-sent',
        })
        expect(isClaimedAttempt(attempt)).toBe(true)
        current = false
        await expect(gateway.executeIntent(attempt, transports)).rejects.toMatchObject({
          domainCode: 'SESSION_CHANGED',
        })
        return { outcome: 'rejected', dispatch: 'not-sent' }
      },
    })
    expect(result.outcome).toBe('rejected')
    current = true
    await expect(gateway.executeIntent(revoked!, transports)).rejects.toMatchObject({
      dispatch: 'not-sent',
    })
    expect(transports.studioWorkflow.dispatchWorkflowAction).not.toHaveBeenCalled()
  })

  it('holds the pending claim during runStudioDurableIntent and rejects unconfirmed workflow receipts', async () => {
    const journalStore = createMemoryJournalStore()
    const scopeKey = 'workflow-activate-live'
    const transports = workflowPorts()
    transports.studioWorkflow.dispatchWorkflowAction.mockImplementationOnce(async (request) => {
      const record = await journalStore.read(scopeKey)
      expect(record).toMatchObject({ status: 'pending', payload: { intent: baseWorkflow } })
      expect(
        await journalStore.ownership.isHeld(dispatchOwnershipKey(scopeKey, record!.attemptId)),
      ).toBe(true)
      return {
        action: request.action,
        processName: request.processName,
        version: request.version,
        omwObjectName: request.omwObjectName,
        active: true,
        message: 'Activated',
      }
    })
    const confirmed = await gateway.runStudioDurableIntent({
      scopeKey,
      intent: baseWorkflow,
      journalStore,
      transports,
    })
    expect(confirmed).toEqual({
      kind: 'studioWorkflowAction',
      receipt: {
        action: 'activate',
        processName: 'K0801',
        version: '1',
        omwObjectName: 'WF_K0801',
        active: true,
        message: 'Activated',
      },
    })
    expect(await journalStore.read(scopeKey)).toMatchObject({ status: 'confirmed' })

    const mismatchedReceipts = [
      { action: 'deactivate' as const, processName: 'K0801', version: '1', active: true },
      { action: 'activate' as const, processName: 'OTHER', version: '1', active: true },
      { action: 'activate' as const, processName: 'K0801', version: '2', active: true },
      {
        action: 'activate' as const,
        processName: 'K0801',
        version: '1',
        omwObjectName: 'WF_OTHER',
        active: true,
      },
      { action: 'activate' as const, processName: 'K0801', version: '1', active: false },
    ]
    for (const [index, badReceipt] of mismatchedReceipts.entries()) {
      const badJournal = createMemoryJournalStore()
      const badTransports = workflowPorts()
      badTransports.studioWorkflow.dispatchWorkflowAction.mockResolvedValueOnce(badReceipt)
      const options = {
        scopeKey: `workflow-bad-${index}`,
        intent: baseWorkflow,
        journalStore: badJournal,
        transports: badTransports,
      }
      await expect(gateway.runStudioDurableIntent(options)).rejects.toBeInstanceOf(
        OutcomeUnknownError,
      )
      expect(await badJournal.read(options.scopeKey)).toMatchObject({ status: 'uncertain' })
      await expect(gateway.runStudioDurableIntent(options)).rejects.toThrow(AttemptConflictError)
      expect(badTransports.studioWorkflow.dispatchWorkflowAction).toHaveBeenCalledOnce()
    }
  })

  it('sends nothing when checkpointing fails or admission expires and preserves explicit rejections', async () => {
    const transports = workflowPorts()
    const failClaimJournal = createFaultyJournalStore(createMemoryJournalStore(), {
      failClaim: true,
    })
    await expect(
      gateway.runStudioDurableIntent({
        scopeKey: 'workflow-fail-claim',
        intent: baseWorkflow,
        journalStore: failClaimJournal,
        transports,
      }),
    ).rejects.toThrow(CheckpointWriteError)
    await expect(
      gateway.runStudioDurableIntent({
        scopeKey: 'workflow-unadmitted',
        intent: baseWorkflow,
        journalStore: createMemoryJournalStore({ durability: 'strict' }),
        admit: () => false,
        transports,
      }),
    ).rejects.toMatchObject({ dispatch: 'not-sent' })
    expect(transports.studioWorkflow.dispatchWorkflowAction).not.toHaveBeenCalled()

    await expect(
      gateway.runStudioDurableIntent({
        scopeKey: gateway.studioScopeKey({
          kind: 'studioWorkflowAction',
          endpoint: 'https://ais.example.com/',
          environment: 'jdv920',
          username: 'jde',
          targetId: 'WF_K0801',
          detail: '1:activate',
        }),
        intent: baseWorkflow,
        transports,
      }),
    ).rejects.toThrow(JdeConfigurationError)
    expect(transports.studioWorkflow.dispatchWorkflowAction).not.toHaveBeenCalled()

    const scopeA = gateway.studioScopeKey({
      kind: 'studioImportCommit',
      endpoint: 'https://ais.example.com/',
      environment: 'jdv920',
      username: 'jde',
      targetId: 'uid-1',
    })
    const scopeB = gateway.studioScopeKey({
      kind: 'studioImportCommit',
      endpoint: 'https://ais.example.com',
      environment: 'JDV920',
      username: 'JDE',
      targetId: 'uid-2',
    })
    expect(scopeA).not.toBe(scopeB)
    expect(scopeA).toContain('uid-1')

    const rejectJournal = createMemoryJournalStore()
    const rejection = new JdeError('rejected', { dispatch: 'not-sent', message: 'Denied' })
    transports.studioWorkflow.dispatchWorkflowAction.mockRejectedValueOnce(rejection)
    await expect(
      gateway.runStudioDurableIntent({
        scopeKey: 'workflow-denied',
        intent: baseWorkflow,
        journalStore: rejectJournal,
        transports,
      }),
    ).rejects.toBe(rejection)
    expect(await rejectJournal.read('workflow-denied')).toMatchObject({ status: 'rejected' })

    const lostSettleJournal = createFaultyJournalStore(createMemoryJournalStore(), {
      killBeforeSettle: true,
    })
    const settleOptions = {
      scopeKey: 'workflow-lost-settle',
      intent: baseWorkflow,
      journalStore: lostSettleJournal,
      transports: workflowPorts(),
    }
    await expect(gateway.runStudioDurableIntent(settleOptions)).rejects.toThrow(OutcomeUnknownError)
    await expect(gateway.runStudioDurableIntent(settleOptions)).rejects.toThrow(
      AttemptConflictError,
    )
    expect(settleOptions.transports.studioWorkflow.dispatchWorkflowAction).toHaveBeenCalledOnce()

    const reconcileJournal = createMemoryJournalStore({ durability: 'strict' })
    const recScope = gateway.studioScopeKey({
      kind: 'studioWorkflowAction',
      endpoint: 'https://ais.example.com',
      environment: 'JDV920',
      username: 'JDE',
      targetId: 'WF_K0801',
      detail: '1:activate',
    })
    const failingTransports = workflowPorts()
    failingTransports.studioWorkflow.dispatchWorkflowAction.mockRejectedValueOnce(
      new OutcomeUnknownError('Timeout'),
    )
    await expect(
      gateway.runStudioDurableIntent({
        scopeKey: recScope,
        intent: baseWorkflow,
        journalStore: reconcileJournal,
        releaseOnTerminal: true,
        transports: failingTransports,
      }),
    ).rejects.toThrow(OutcomeUnknownError)
    expect(await gateway.inspectStudioUnresolvedClaim(reconcileJournal, recScope)).toMatchObject({
      status: 'uncertain',
    })
    expect(
      await gateway.reconcileStudioDurableClaim({
        store: reconcileJournal,
        scopeKey: recScope,
        verdict: 'absent',
        message: 'Verified absent in JDE.',
      }),
    ).toBe(true)
    expect(await gateway.inspectStudioUnresolvedClaim(reconcileJournal, recScope)).toBeUndefined()
  })
})
