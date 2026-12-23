import { describe, expect, it, vi } from 'vite-plus/test'

import { CheckpointWriteError, type JournalStore } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import type {
  E1EmailRequest,
  E1MeetingInviteRequest,
  E1UbeLaunchRequest,
  EnterpriseOne,
} from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import { StackSession, type StackRuntimeEnv, type StackSpec } from './core.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

function createStrictStore() {
  const store = createMemoryJournalStore({ durability: 'strict' })
  const claimSpy = vi.spyOn(store, 'claim')
  return { store, claimSpy }
}

function createFailingClaimStore(): JournalStore {
  const store = createMemoryJournalStore({ durability: 'strict' })
  vi.spyOn(store, 'claim').mockRejectedValue(
    new CheckpointWriteError('QuotaExceededError: durable claim storage full'),
  )
  return store
}

function createEnvWithStore(journalStore: JournalStore): StackRuntimeEnv {
  return {
    ...createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    journalStore,
    mutationDurability: 'strict',
  }
}

const TEST_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'wave-s3-jas-shell', title: 'Wave S3 JAS Shell', targets: ['e1'] },
  initialState: { orderNumber: '240118', recipient: 'buyer@example.com' },
  initialCard: 'main',
  orchestrations: {},
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}

describe('JAS shell UI navigation (openE1Ube, sendE1Email, sendE1MeetingInvite)', () => {
  it('runs openE1Ube, sendE1Email, and sendE1MeetingInvite synchronously with zero durable claims or session lockouts', async () => {
    const { store, claimSpy } = createStrictStore()
    const ubes: E1UbeLaunchRequest[] = []
    const emails: E1EmailRequest[] = []
    const invites: E1MeetingInviteRequest[] = []
    const closeGuards: boolean[] = []
    let recentSynced = 0
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JPD920' },
      client,
      setCloseGuard: (allow) => closeGuards.push(allow),
      runUbe: (req) => {
        ubes.push(req)
        return true
      },
      syncRecentReports: () => {
        recentSynced += 1
        return true
      },
      sendE1Email: (req) => {
        emails.push(req)
        return true
      },
      sendE1MeetingInvite: (req) => {
        invites.push(req)
        return true
      },
    }

    const session = new StackSession(() => {}, createEnvWithStore(store))
    session.sync(TEST_SPEC, e1)

    expect(
      await session.runActions([
        { type: 'openE1Ube', ubeId: 'R42565', version: 'ZJDE0001', syncRecent: true },
      ]),
    ).toBe('completed')
    expect(session.snapshot.notice).toEqual({
      status: 'success',
      headline: 'Requested R42565',
      guidance: 'Requested R42565 / ZJDE0001 in EnterpriseOne.',
    })

    const outcome = await session.runActions([
      {
        type: 'sendE1Email',
        formTitle: { $template: 'Order {{orderNumber}}' },
        parameterizedURL: { $template: 'https://jde.example/e1?o={{orderNumber}}' },
        recipients: { $state: 'recipient' },
        mailtoInNewWindow: true,
      },
      {
        type: 'sendE1MeetingInvite',
        formTitle: { $template: 'Review {{orderNumber}}' },
        parameterizedURL: { $template: 'https://jde.example/e1?o={{orderNumber}}' },
        recipients: { $state: 'recipient' },
        useThunderbird: true,
      },
    ])

    expect(outcome).toBe('completed')
    expect(claimSpy).toHaveBeenCalledTimes(0)
    expect(ubes).toEqual([{ ubeId: 'R42565', version: 'ZJDE0001' }])
    expect(recentSynced).toBe(1)
    expect(emails).toEqual([
      {
        formTitle: 'Order 240118',
        parameterizedURL: 'https://jde.example/e1?o=240118',
        recipients: 'buyer@example.com',
        showParameterizedURL: undefined,
        mailtoInNewWindow: true,
      },
    ])
    expect(invites).toEqual([
      {
        formTitle: 'Review 240118',
        parameterizedURL: 'https://jde.example/e1?o=240118',
        recipients: 'buyer@example.com',
        showParameterizedURL: undefined,
        useThunderbird: true,
      },
    ])
    expect(session.snapshot.pendingReconcile).toBeUndefined()
    expect(closeGuards).toEqual([])
    session.dispose()
  })

  it('shows preview notices with zero durable claims when JAS shell host methods are absent', async () => {
    const { store, claimSpy } = createStrictStore()
    const { client } = createFakeOrchestrationClient(() => ({}))
    const bareE1: EnterpriseOne = { user: { userId: 'OP1', environment: 'JPD920' }, client }
    const session = new StackSession(() => {}, createEnvWithStore(store))
    session.sync(TEST_SPEC, bareE1)

    expect(
      await session.runActions([{ type: 'openE1Ube', ubeId: 'R42565', version: 'ZJDE0001' }]),
    ).toBe('halted')
    expect(session.snapshot.notice?.status).toBe('unknown')
    expect(session.snapshot.notice?.headline).toBe('EnterpriseOne UBE preview (R42565)')
    expect(session.snapshot.pendingReconcile).toBeUndefined()

    expect(
      await session.runActions([
        { type: 'sendE1Email', formTitle: 'Order 1', parameterizedURL: 'https://jde.example/1' },
      ]),
    ).toBe('halted')
    expect(session.snapshot.notice?.headline).toBe('Email action preview')

    expect(
      await session.runActions([
        {
          type: 'sendE1MeetingInvite',
          formTitle: 'Review 1',
          parameterizedURL: 'https://jde.example/2',
        },
      ]),
    ).toBe('halted')
    expect(session.snapshot.notice?.headline).toBe('Meeting invite preview')
    expect(session.snapshot.pendingReconcile).toBeUndefined()
    expect(claimSpy).toHaveBeenCalledTimes(0)
    session.dispose()
  })

  it('does not depend on durable journal storage for synchronous JAS shell navigation', async () => {
    const runUbe = vi.fn(() => true)
    const sendE1Email = vi.fn(() => true)
    const sendE1MeetingInvite = vi.fn(() => true)
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JPD920' },
      client,
      runUbe,
      sendE1Email,
      sendE1MeetingInvite,
    }

    const session = new StackSession(() => {}, createEnvWithStore(createFailingClaimStore()))
    session.sync(TEST_SPEC, e1)

    const outcome = await session.runActions([
      { type: 'openE1Ube', ubeId: 'R42565', version: 'ZJDE0001' },
      {
        type: 'sendE1Email',
        formTitle: 'Order 1',
        parameterizedURL: 'https://jde.example/1',
      },
      {
        type: 'sendE1MeetingInvite',
        formTitle: 'Review 1',
        parameterizedURL: 'https://jde.example/2',
      },
    ])

    expect(outcome).toBe('completed')
    expect(runUbe).toHaveBeenCalledTimes(1)
    expect(sendE1Email).toHaveBeenCalledTimes(1)
    expect(sendE1MeetingInvite).toHaveBeenCalledTimes(1)
    expect(session.snapshot.pendingReconcile).toBeUndefined()
    session.dispose()
  })

  it('distinguishes host refusal from preview without locking the session behind pendingReconcile', async () => {
    const { store, claimSpy } = createStrictStore()
    const sendE1Email = vi.fn(() => false)
    const sendE1MeetingInvite = vi.fn(() => false)
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JPD920' },
      client,
      sendE1Email,
      sendE1MeetingInvite,
    }
    const session = new StackSession(() => {}, createEnvWithStore(store))
    session.sync(TEST_SPEC, e1)

    const emailAction = {
      type: 'sendE1Email' as const,
      formTitle: 'Order 240118',
      parameterizedURL: 'https://jde.example/e1?o=240118',
    }
    expect(await session.runActions([emailAction])).toBe('halted')
    expect(sendE1Email).toHaveBeenCalledTimes(1)
    expect(session.snapshot.pendingReconcile).toBeUndefined()
    expect(session.snapshot.notice?.status).toBe('unknown')
    expect(session.snapshot.notice?.headline).toBe('Could not open EnterpriseOne email')

    // Zero session lockout: operator can immediately retry opening the dialog.
    expect(await session.runActions([emailAction])).toBe('halted')
    expect(sendE1Email).toHaveBeenCalledTimes(2)

    expect(
      await session.runActions([
        {
          type: 'sendE1MeetingInvite',
          formTitle: 'Review 240118',
          parameterizedURL: 'https://jde.example/e1?o=240118',
        },
      ]),
    ).toBe('halted')
    expect(sendE1MeetingInvite).toHaveBeenCalledTimes(1)
    expect(session.snapshot.pendingReconcile).toBeUndefined()
    expect(session.snapshot.notice?.headline).toBe('Could not request meeting invite (.ics)')
    expect(claimSpy).toHaveBeenCalledTimes(0)
    session.dispose()
  })

  it('rejects blank JAS email and invite inputs with a failure notice and halts follow-up actions', async () => {
    const { store, claimSpy } = createStrictStore()
    const sendE1Email = vi.fn(() => true)
    const sendE1MeetingInvite = vi.fn(() => true)
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JPD920' },
      client,
      sendE1Email,
      sendE1MeetingInvite,
    }
    const session = new StackSession(() => {}, createEnvWithStore(store))
    session.sync(TEST_SPEC, e1)

    expect(
      await session.runActions([
        { type: 'sendE1Email', formTitle: '   ', parameterizedURL: '' },
        { type: 'setState', key: 'afterBlank', value: 'ran' },
      ]),
    ).toBe('halted')
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.headline).toBe('Cannot open EnterpriseOne email')
    expect(session.snapshot.pendingReconcile).toBeUndefined()
    expect(session.snapshot.state['afterBlank']).toBeUndefined()

    expect(
      await session.runActions([
        { type: 'sendE1MeetingInvite', formTitle: '', parameterizedURL: '   ' },
      ]),
    ).toBe('halted')
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.headline).toBe('Cannot request meeting invite')
    expect(session.snapshot.pendingReconcile).toBeUndefined()
    expect(
      await session.runActions([
        { type: 'openE1Ube', ubeId: 'bad ube!' },
        { type: 'setState', key: 'afterInvalidUbe', value: 'ran' },
      ]),
    ).toBe('halted')
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.headline).toBe('Cannot run bad ube!')
    expect(session.snapshot.state['afterInvalidUbe']).toBeUndefined()
    expect(claimSpy).toHaveBeenCalledTimes(0)
    expect(sendE1Email).toHaveBeenCalledTimes(0)
    expect(sendE1MeetingInvite).toHaveBeenCalledTimes(0)
    session.dispose()
  })
})
