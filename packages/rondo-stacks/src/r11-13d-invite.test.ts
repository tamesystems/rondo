import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
import type { E1MeetingInviteRequest, EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  markOfflineMockEnterpriseOne,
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

function inviteSpec(): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'r11-13d-invite',
      title: 'R11.13d Invite',
      targets: ['e1'],
    },
    initialCard: 'main',
    initialState: { orderNumber: '240118', recipient: 'planner@example.com' },
    orchestrations: {},
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

function makeStrictEnv(effectMode: StackRuntimeEnv['effectMode'] = 'live'): {
  readonly env: StackRuntimeEnv
  readonly store: ReturnType<typeof createMemoryJournalStore>
} {
  const store = createMemoryJournalStore({ durability: 'strict' })
  const base = createMemoryStackRuntimeEnv('r11-13d-invite', {
    mutationDurability: 'strict',
    effectMode,
  })
  return {
    store,
    env: {
      ...base,
      journalStore: store,
      mutationDurability: 'strict',
    },
  }
}

function makeInviteE1(sendE1MeetingInvite?: EnterpriseOne['sendE1MeetingInvite']): EnterpriseOne {
  const { client } = createFakeOrchestrationClient(() => ({}))
  return {
    user: { userId: 'OP1', environment: 'JPD920' },
    client,
    ...(sendE1MeetingInvite !== undefined ? { sendE1MeetingInvite } : {}),
  }
}

describe('R11.13d — sendE1MeetingInvite restricted-mode refusal and JAS host safety', () => {
  it('blocks sendE1MeetingInvite in all restricted modes with zero JAS host calls (including simulation on offline-mock hosts)', async () => {
    for (const effectMode of RESTRICTED_MODES) {
      const sendE1MeetingInvite = vi.fn(() => true)
      const { env, store } = makeStrictEnv(effectMode)
      const session = new StackSession(() => {}, env)
      session.sync(inviteSpec(), makeInviteE1(sendE1MeetingInvite))

      const outcome = await session.runActions([
        {
          type: 'sendE1MeetingInvite',
          formTitle: { $template: 'Review {{orderNumber}}' },
          parameterizedURL: { $template: 'https://jde.example/e1?o={{orderNumber}}' },
          recipients: { $state: 'recipient' },
          useThunderbird: true,
        },
        { type: 'setState', key: 'afterBlockedInvite', value: 'ran' },
      ])
      expect(outcome, `${effectMode} must halt sendE1MeetingInvite`).toBe('halted')
      expect(sendE1MeetingInvite, `${effectMode} must make zero JAS calls`).not.toHaveBeenCalled()
      expect(session.snapshot.state['afterBlockedInvite']).toBeUndefined()
      expect(await store.list('')).toHaveLength(0)
      expect(session.snapshot.pendingReconcile).toBeUndefined()
      expect(session.snapshot.notice?.status).toBe('failure')
      session.dispose()
    }

    // Even if an offline-mock-marked host carries sendE1MeetingInvite, simulation mode must refuse it.
    const mockSendInvite = vi.fn(() => true)
    const { env: simEnv } = makeStrictEnv('simulation')
    const simSession = new StackSession(() => {}, simEnv)
    simSession.sync(inviteSpec(), markOfflineMockEnterpriseOne(makeInviteE1(mockSendInvite)))
    expect(
      await simSession.runActions([
        {
          type: 'sendE1MeetingInvite',
          formTitle: 'Review 240118',
          parameterizedURL: 'https://jde.example/e1?o=240118',
        },
      ]),
    ).toBe('halted')
    expect(mockSendInvite).not.toHaveBeenCalled()
    expect(simSession.snapshot.notice?.status).toBe('failure')
    simSession.dispose()
  })

  it('fails closed with JdeConfigurationError when effectMode is omitted at runtime', async () => {
    const sendE1MeetingInvite = vi.fn(() => true)
    const { env } = makeStrictEnv('live')
    const untypedEnv = { ...env } as Record<string, unknown>
    delete untypedEnv['effectMode']
    const session = new StackSession(() => {}, untypedEnv as unknown as StackRuntimeEnv)
    session.sync(inviteSpec(), makeInviteE1(sendE1MeetingInvite))

    await expect(
      session.runActions([
        {
          type: 'sendE1MeetingInvite',
          formTitle: 'Review 240118',
          parameterizedURL: 'https://jde.example/e1?o=240118',
        },
      ]),
    ).rejects.toBeInstanceOf(JdeConfigurationError)
    expect(sendE1MeetingInvite).not.toHaveBeenCalled()
    session.dispose()
  })

  it('dispatches in live mode with evaluated inputs, rejects blank inputs, and distinguishes host refusal from preview', async () => {
    const invites: E1MeetingInviteRequest[] = []
    const { env, store } = makeStrictEnv('live')
    const claimSpy = vi.spyOn(store, 'claim')
    const session = new StackSession(() => {}, env)
    session.sync(
      inviteSpec(),
      makeInviteE1((req) => {
        invites.push(req)
        return true
      }),
    )

    // Blank inputs fail before touching host and halt follow-up actions.
    expect(
      await session.runActions([
        { type: 'sendE1MeetingInvite', formTitle: '   ', parameterizedURL: '' },
        { type: 'setState', key: 'afterBlank', value: 'ran' },
      ]),
    ).toBe('halted')
    expect(invites).toHaveLength(0)
    expect(session.snapshot.state['afterBlank']).toBeUndefined()
    expect(session.snapshot.notice?.status).toBe('failure')

    // Valid invite in live mode calls JAS host with resolved template expressions.
    expect(
      await session.runActions([
        {
          type: 'sendE1MeetingInvite',
          formTitle: { $template: 'Review {{orderNumber}}' },
          parameterizedURL: { $template: 'https://jde.example/e1?o={{orderNumber}}' },
          recipients: { $state: 'recipient' },
          showParameterizedURL: true,
          useThunderbird: false,
        },
      ]),
    ).toBe('completed')
    expect(invites).toEqual([
      {
        formTitle: 'Review 240118',
        parameterizedURL: 'https://jde.example/e1?o=240118',
        recipients: 'planner@example.com',
        showParameterizedURL: true,
        useThunderbird: false,
      },
    ])
    expect(claimSpy).toHaveBeenCalledTimes(0)
    expect(session.snapshot.pendingReconcile).toBeUndefined()
    expect(session.snapshot.notice?.status).toBe('success')
    session.dispose()

    // Host returning false reports refusal without locking session.
    const refusingHost = vi.fn(() => false)
    const refusingSession = new StackSession(() => {}, env)
    refusingSession.sync(inviteSpec(), makeInviteE1(refusingHost))
    expect(
      await refusingSession.runActions([
        {
          type: 'sendE1MeetingInvite',
          formTitle: 'Review 240118',
          parameterizedURL: 'https://jde.example/e1?o=240118',
        },
      ]),
    ).toBe('halted')
    expect(refusingHost).toHaveBeenCalledTimes(1)
    expect(refusingSession.snapshot.notice?.status).toBe('unknown')
    expect(refusingSession.snapshot.notice?.headline).toBe(
      'Could not request meeting invite (.ics)',
    )
    expect(refusingSession.snapshot.pendingReconcile).toBeUndefined()
    refusingSession.dispose()

    // Missing JAS host reports preview notice with zero claims.
    const previewSession = new StackSession(() => {}, env)
    previewSession.sync(inviteSpec(), makeInviteE1(undefined))
    expect(
      await previewSession.runActions([
        {
          type: 'sendE1MeetingInvite',
          formTitle: 'Review 240118',
          parameterizedURL: 'https://jde.example/e1?o=240118',
        },
      ]),
    ).toBe('halted')
    expect(previewSession.snapshot.notice?.headline).toBe('Meeting invite preview')
    expect(previewSession.snapshot.pendingReconcile).toBeUndefined()
    previewSession.dispose()
  })
})
