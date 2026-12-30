import {
  isClaimedAttempt,
  runDurableEffect,
  type ClaimedAttempt,
} from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  compileOrchestrationWriteIntent,
  executeIntent,
  markOfflineMockEnterpriseOne,
  mutationCheckpointTokenOf,
  StackSession,
  type StackRuntimeEnv,
  type StackSpec,
} from './core.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

const RESTRICTED_MODES: readonly Exclude<StackRuntimeEnv['effectMode'], 'live'>[] = [
  'preview',
  'design',
  'read-only',
  'simulation',
  'demo',
]

function emailSpec(): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'r11-13c-email',
      title: 'R11.13c Email',
      targets: ['e1'],
      emailBinding: 'sendSummary',
    },
    initialCard: 'main',
    initialState: { orderNumber: '240118', recipient: 'buyer@example.com' },
    orchestrations: {
      sendSummary: {
        name: 'ORCH_EMAIL_SUMMARY',
        label: 'Send summary email',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
      readOnlySummary: {
        name: 'ORCH_EMAIL_QUERY_MISCONFIG',
        label: 'Misconfigured query email',
        mode: 'query',
        inputFormat: 'inputs',
      },
    },
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

function makeStrictEnv(options?: {
  readonly targetIdentity?: string
  readonly effectMode?: StackRuntimeEnv['effectMode']
}): {
  readonly env: StackRuntimeEnv
  readonly store: ReturnType<typeof createMemoryJournalStore>
} {
  const store = createMemoryJournalStore({ durability: 'strict' })
  const base = createMemoryStackRuntimeEnv('r11-13c-email', {
    mutationDurability: 'strict',
    effectMode: options?.effectMode ?? 'live',
  })
  return {
    store,
    env: {
      ...base,
      journalStore: store,
      mutationDurability: 'strict',
      ...(options?.targetIdentity !== undefined ? { targetIdentity: options.targetIdentity } : {}),
    },
  }
}

function makeEmailE1(options?: {
  readonly invokeHandler?: (orchestration: string, payload: unknown) => unknown
  readonly sendE1Email?: EnterpriseOne['sendE1Email']
}) {
  const fake = createFakeOrchestrationClient((call) => {
    if (options?.invokeHandler !== undefined) {
      return options.invokeHandler(call.orchestration, call.payload)
    }
    return { jde__status: 'SUCCESS', jde__simpleMessage: 'Email queued.' }
  })
  const e1: EnterpriseOne = {
    user: { userId: 'OP1', environment: 'JPD920' },
    client: fake.client,
    ...(options?.sendE1Email !== undefined ? { sendE1Email: options.sendE1Email } : {}),
  }
  return { e1, ...fake }
}

describe('R11.13c — sendEmailSummary through executeIntent and restricted-mode refusal', () => {
  it('dispatches mutation email summaries only through executeIntent and clears on confirmation', async () => {
    const { env, store } = makeStrictEnv()
    const claimSpy = vi.spyOn(store, 'claim')
    const { e1, calls } = makeEmailE1()
    const session = new StackSession(() => {}, env)
    session.sync(emailSpec(), e1)

    const ok = await session.sendEmailSummary('sendSummary', {
      Recipient: 'ops@example.com',
      Subject: 'Shift Summary',
      Body: 'All lines complete.',
    })
    expect(ok).toBe(true)
    expect(claimSpy).toHaveBeenCalledTimes(1)
    expect(claimSpy.mock.calls[0]?.[0]?.payload).toMatchObject({
      intent: {
        kind: 'orchestration',
        orchestration: 'ORCH_EMAIL_SUMMARY',
      },
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.orchestration).toBe('ORCH_EMAIL_SUMMARY')
    expect(await store.list('v2|mutation-checkpoint|')).toHaveLength(0)
    expect(session.snapshot.notice?.headline).toBe('Summary email sent')
    session.dispose()
  })

  it('refuses a mode:"query" email binding with zero claims and zero transport calls (never bypasses executeIntent via invokeQuery)', async () => {
    const { env, store } = makeStrictEnv()
    const claimSpy = vi.spyOn(store, 'claim')
    const { e1, calls } = makeEmailE1()
    const session = new StackSession(() => {}, env)
    session.sync(emailSpec(), e1)

    const ok = await session.sendEmailSummary('readOnlySummary', {
      Recipient: 'ops@example.com',
      Subject: 'Misconfigured',
      Body: 'Should never send via invokeQuery',
    })
    expect(ok).toBe(false)
    expect(calls).toHaveLength(0)
    expect(claimSpy).toHaveBeenCalledTimes(0)
    expect(await store.list('v2|mutation-checkpoint|')).toHaveLength(0)
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.headline).toBe('Could not send summary email')
    session.dispose()
  })

  it('persists uncertain email summary across reload and requires exact token + envelope reconciliation', async () => {
    let mode: 'uncertain' | 'confirmed' = 'uncertain'
    const { env, store } = makeStrictEnv({ targetIdentity: 'ais-mail-1' })
    const { e1, calls } = makeEmailE1({
      invokeHandler: () => {
        if (mode === 'uncertain') {
          return {}
        }
        return { jde__status: 'SUCCESS', jde__simpleMessage: 'Email delivered.' }
      },
    })
    const spec = emailSpec()
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)

    expect(
      await session.sendEmailSummary('sendSummary', {
        Recipient: 'ops@example.com',
        Subject: 'Shift Summary',
        Body: 'Line 1',
      }),
    ).toBe(false)
    expect(calls).toHaveLength(1)
    expect(session.snapshot.pendingReconcile?.intent?.kind).toBe('orchestration')
    expect(session.snapshot.sessionPhase).toBe('reconciling')
    expect(await store.list('v2|mutation-checkpoint|')).toMatchObject([{ status: 'uncertain' }])

    // Reloaded session blocks repeat email send until reconciled.
    const reloaded = new StackSession(() => {}, env)
    reloaded.sync(spec, e1)
    expect(
      await reloaded.sendEmailSummary('sendSummary', {
        Recipient: 'ops@example.com',
        Subject: 'Shift Summary',
        Body: 'Line 1',
      }),
    ).toBe(false)
    expect(calls).toHaveLength(1)

    const token = mutationCheckpointTokenOf(reloaded.snapshot.pendingReconcile!)
    expect(token).toBeDefined()
    expect(
      await reloaded.acknowledgeReconcile({
        verdict: 'absent',
        expectedToken: { ...token!, revision: 'wrong-revision' },
      }),
    ).toBe(false)
    expect(
      await reloaded.acknowledgeReconcile({
        verdict: 'absent',
        expectedToken: token!,
        expectedEnvelope: reloaded.snapshot.executionEnvelope,
      }),
    ).toBe(true)

    mode = 'confirmed'
    expect(
      await reloaded.sendEmailSummary('sendSummary', {
        Recipient: 'ops@example.com',
        Subject: 'Shift Summary',
        Body: 'Line 1',
      }),
    ).toBe(true)
    expect(calls).toHaveLength(2)

    session.dispose()
    reloaded.dispose()
  })

  it('refuses all restricted modes with zero claims and zero transport calls', async () => {
    for (const effectMode of RESTRICTED_MODES) {
      const { env, store } = makeStrictEnv({ effectMode })
      const { e1, calls } = makeEmailE1()
      const session = new StackSession(() => {}, env)
      session.sync(emailSpec(), e1)

      const ok = await session.sendEmailSummary('sendSummary', {
        Recipient: 'ops@example.com',
        Subject: 'Blocked',
        Body: 'Must not send',
      })
      expect(ok, `${effectMode} must refuse sendEmailSummary`).toBe(false)
      expect(calls, `${effectMode} must make zero AIS calls`).toEqual([])
      expect(await store.list('v2|mutation-checkpoint|')).toHaveLength(0)
      expect(session.snapshot.pendingReconcile).toBeUndefined()
      expect(session.snapshot.notice?.status).toBe('failure')
      session.dispose()
    }
  })

  it('rejects forged attempts and orchestration mismatches at executeIntent with zero transport calls', async () => {
    const { store } = makeStrictEnv()
    const { e1, calls } = makeEmailE1()

    const forged = {
      schemaVersion: 1,
      scopeKey: 'forged',
      attemptId: 'att-forged',
      revision: 'rev-forged',
      status: 'pending',
      stepIndex: 0,
      steps: [],
      payload: { intent: compileOrchestrationWriteIntent('ORCH_EMAIL_SUMMARY', { inputs: [] }) },
      createdAtMs: 1,
      updatedAtMs: 1,
    } as unknown as ClaimedAttempt
    expect(isClaimedAttempt(forged)).toBe(false)
    await expect(
      executeIntent(forged, {
        e1,
        expectedKind: 'orchestration',
        expectedOrchestration: 'ORCH_EMAIL_SUMMARY',
        effectMode: 'live',
      }),
    ).rejects.toBeInstanceOf(JdeConfigurationError)
    expect(calls).toHaveLength(0)

    const wrongOrchIntent = compileOrchestrationWriteIntent('ORCH_OTHER', { inputs: [] })
    await runDurableEffect({
      store,
      scopeKey: 'r11-13c:wrong-orchestration',
      payload: { intent: wrongOrchIntent },
      dispatch: async (attempt) => {
        await expect(
          executeIntent(attempt, {
            e1,
            expectedKind: 'orchestration',
            expectedOrchestration: 'ORCH_EMAIL_SUMMARY',
            effectMode: 'live',
          }),
        ).rejects.toBeInstanceOf(JdeConfigurationError)
        expect(calls).toHaveLength(0)
        return { outcome: 'rejected', dispatch: 'not-sent' }
      },
    })
  })
})

describe('R11.13c — sendE1Email restricted-mode refusal and zero JAS host calls', () => {
  it('blocks sendE1Email in all restricted modes with zero JAS host calls (including simulation on offline-mock hosts)', async () => {
    for (const effectMode of RESTRICTED_MODES) {
      const sendE1Email = vi.fn(() => true)
      const { env, store } = makeStrictEnv({ effectMode })
      const { e1 } = makeEmailE1({ sendE1Email })
      const session = new StackSession(() => {}, env)
      session.sync(emailSpec(), e1)

      const outcome = await session.runActions([
        {
          type: 'sendE1Email',
          formTitle: { $template: 'Order {{orderNumber}}' },
          parameterizedURL: 'https://jde.example/e1?o=240118',
          recipients: { $state: 'recipient' },
        },
        { type: 'setState', key: 'afterBlockedEmail', value: 'ran' },
      ])
      expect(outcome, `${effectMode} must halt sendE1Email`).toBe('halted')
      expect(sendE1Email, `${effectMode} must make zero JAS calls`).not.toHaveBeenCalled()
      expect(session.snapshot.state['afterBlockedEmail']).toBeUndefined()
      expect(await store.list('')).toHaveLength(0)
      expect(session.snapshot.notice?.status).toBe('failure')
      session.dispose()
    }

    // Even if an offline-mock-marked host carries sendE1Email, simulation mode must refuse it.
    const mockSendEmail = vi.fn(() => true)
    const { env: simEnv } = makeStrictEnv({ effectMode: 'simulation' })
    const { e1: rawMockE1 } = makeEmailE1({ sendE1Email: mockSendEmail })
    const simSession = new StackSession(() => {}, simEnv)
    simSession.sync(emailSpec(), markOfflineMockEnterpriseOne(rawMockE1))
    expect(
      await simSession.runActions([
        {
          type: 'sendE1Email',
          formTitle: 'Order 240118',
          parameterizedURL: 'https://jde.example/e1?o=240118',
        },
      ]),
    ).toBe('halted')
    expect(mockSendEmail).not.toHaveBeenCalled()
    expect(simSession.snapshot.notice?.status).toBe('failure')
    simSession.dispose()
  })

  it('fails closed with JdeConfigurationError when effectMode is omitted at runtime', async () => {
    const sendE1Email = vi.fn(() => true)
    const { env } = makeStrictEnv()
    const untypedEnv = { ...env } as Record<string, unknown>
    delete untypedEnv['effectMode']
    const { e1 } = makeEmailE1({ sendE1Email })
    const session = new StackSession(() => {}, untypedEnv as unknown as StackRuntimeEnv)
    session.sync(emailSpec(), e1)

    await expect(
      session.runActions([
        {
          type: 'sendE1Email',
          formTitle: 'Order 240118',
          parameterizedURL: 'https://jde.example/e1?o=240118',
        },
      ]),
    ).rejects.toBeInstanceOf(JdeConfigurationError)
    expect(sendE1Email).not.toHaveBeenCalled()
    session.dispose()
  })
})
