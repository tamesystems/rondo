import { describe, expect, it, vi } from 'vite-plus/test'

import {
  CheckpointWriteError,
  runDurableEffect,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import type {
  E1EmailRequest,
  E1MeetingInviteRequest,
  E1UbeLaunchRequest,
  EnterpriseOne,
} from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  compileJasShellIntent,
  executeIntent,
  isDurableWriteIntent,
  StackSession,
  type StackRuntimeEnv,
  type StackSpec,
} from './core.ts'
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
  meta: { id: 'wave-s2-jas-shell', title: 'Wave S2 JAS Shell', targets: ['e1'] },
  initialState: { orderNumber: '240118', recipient: 'buyer@example.com' },
  initialCard: 'main',
  orchestrations: {},
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}

describe('Wave S2 R10.1 durable JAS shell gateway', () => {
  it('compiles, validates, and guards jasShell intents inside durable-write-capability', async () => {
    expect(() => compileJasShellIntent({ action: 'openUbe', request: { ubeId: '   ' } })).toThrow(
      /ubeId/i,
    )

    const ubeIntent = compileJasShellIntent({
      action: 'openUbe',
      request: { ubeId: 'R42565', version: 'ZJDE0001' },
    })
    const emailIntent = compileJasShellIntent({
      action: 'sendEmail',
      request: { formTitle: 'Order 1', parameterizedURL: 'https://jde.example/1' },
    })
    const inviteIntent = compileJasShellIntent({
      action: 'sendMeetingInvite',
      request: { formTitle: 'Review 1', parameterizedURL: 'https://jde.example/2' },
    })

    expect(isDurableWriteIntent(ubeIntent)).toBe(true)
    expect(isDurableWriteIntent(emailIntent)).toBe(true)
    expect(isDurableWriteIntent(inviteIntent)).toBe(true)
    expect(
      isDurableWriteIntent({ kind: 'jasShell', action: 'openUbe', request: { ubeId: '' } }),
    ).toBe(false)
    expect(isDurableWriteIntent({ kind: 'jasShell', action: 'sendEmail', request: {} })).toBe(false)
    expect(isDurableWriteIntent({ kind: 'jasShell', action: 'openUbe', request: null })).toBe(false)

    const { client } = createFakeOrchestrationClient(() => ({}))
    const bareE1: EnterpriseOne = { user: { userId: 'OP1', environment: 'JDV920' }, client }
    const { store } = createStrictStore()
    await expect(
      runDurableEffect({
        store,
        scopeKey: 's2-missing-transport',
        payload: { intent: ubeIntent },
        allowBestEffortMutations: false,
        terminal: 'release',
        dispatch: async (attempt) => {
          await executeIntent(attempt, { e1: bareE1, expectedKind: 'jasShell' })
          return { outcome: 'confirmed', output: true }
        },
      }),
    ).resolves.toMatchObject({ outcome: 'uncertain' })
  })

  it('routes openE1Ube, sendE1Email, and sendE1MeetingInvite through durable claim/settlement and syncs recent reports', async () => {
    const { store, claimSpy } = createStrictStore()
    const ubes: E1UbeLaunchRequest[] = []
    const emails: E1EmailRequest[] = []
    const invites: E1MeetingInviteRequest[] = []
    let recentSynced = 0
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JPD920' },
      client,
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

    const outcome = await session.runActions([
      { type: 'openE1Ube', ubeId: 'R42565', version: 'ZJDE0001', syncRecent: true },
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
    expect(claimSpy).toHaveBeenCalledTimes(3)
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
    session.dispose()
  })

  it('negative control: durable claim failure produces zero JAS shell transport calls across all three actions', async () => {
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

    expect(
      await session.runActions([{ type: 'openE1Ube', ubeId: 'R42565', version: 'ZJDE0001' }]),
    ).toBe('halted')
    expect(
      await session.runActions([
        {
          type: 'sendE1Email',
          formTitle: 'Order 1',
          parameterizedURL: 'https://jde.example/1',
        },
      ]),
    ).toBe('halted')
    expect(
      await session.runActions([
        {
          type: 'sendE1MeetingInvite',
          formTitle: 'Review 1',
          parameterizedURL: 'https://jde.example/2',
        },
      ]),
    ).toBe('halted')

    expect(runUbe).toHaveBeenCalledTimes(0)
    expect(sendE1Email).toHaveBeenCalledTimes(0)
    expect(sendE1MeetingInvite).toHaveBeenCalledTimes(0)
    expect(session.snapshot.notice?.status).toBe('failure')
    session.dispose()
  })

  it('unconfirmed JAS shell launch settles behind pendingReconcile and blocks silent retries', async () => {
    const { store } = createStrictStore()
    const sendE1Email = vi.fn(() => false)
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JPD920' },
      client,
      sendE1Email,
    }
    const session = new StackSession(() => {}, createEnvWithStore(store))
    session.sync(TEST_SPEC, e1)

    const action = {
      type: 'sendE1Email' as const,
      formTitle: 'Order 240118',
      parameterizedURL: 'https://jde.example/e1?o=240118',
    }
    expect(await session.runActions([action])).toBe('halted')
    expect(sendE1Email).toHaveBeenCalledTimes(1)
    expect(session.snapshot.pendingReconcile?.status).toBe('uncertain')
    expect(session.snapshot.notice?.headline).toBe('Could not confirm EnterpriseOne email')

    // Second attempt while reconciliation is pending MUST NOT dispatch again.
    expect(await session.runActions([action])).toBe('halted')
    expect(sendE1Email).toHaveBeenCalledTimes(1)
    session.dispose()
  })

  it('rejects blank JAS email and invite inputs before claiming or calling host (A14-8)', async () => {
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
    expect(session.snapshot.pendingReconcile).toBeUndefined()
    expect(session.snapshot.state['afterBlank']).toBeUndefined()

    expect(
      await session.runActions([
        { type: 'sendE1MeetingInvite', formTitle: '', parameterizedURL: '   ' },
      ]),
    ).toBe('halted')
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.pendingReconcile).toBeUndefined()
    expect(claimSpy).toHaveBeenCalledTimes(0)
    expect(sendE1Email).toHaveBeenCalledTimes(0)
    expect(sendE1MeetingInvite).toHaveBeenCalledTimes(0)
    session.dispose()
  })

  it('aborts JAS collaborate when host scope switches during hydration and halts follow-up actions when session switches during settlement (A14-8)', async () => {
    const hydrationGate = Promise.withResolvers<void>()
    const { store, claimSpy } = createStrictStore()
    const baseList = store.list.bind(store)
    let firstList = true
    vi.spyOn(store, 'list').mockImplementation(async (...args) => {
      if (firstList) {
        firstList = false
        await hydrationGate.promise
      }
      return baseList(...args)
    })

    const sendE1Email = vi.fn(() => true)
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1A: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JPD920' },
      client,
      sendE1Email,
    }
    const specB: StackSpec = {
      ...TEST_SPEC,
      meta: { id: 'wave-s2-other-spec', title: 'Other Spec', targets: ['e1'] },
      initialState: { orderNumber: '999999' },
    }
    const session = new StackSession(() => {}, createEnvWithStore(store))
    session.sync(TEST_SPEC, e1A)

    const duringHydration = session.runActions([
      {
        type: 'sendE1Email',
        formTitle: { $template: 'Order {{orderNumber}}' },
        parameterizedURL: 'https://jde.example/a',
      },
      { type: 'setState', key: 'staleFollowUp', value: 'bad' },
    ])
    // Host switches spec before hydration completes: old inputs must not dispatch on new ticket.
    session.sync(specB, e1A)
    hydrationGate.resolve()
    expect(await duringHydration).toBe('halted')
    expect(claimSpy).toHaveBeenCalledTimes(0)
    expect(sendE1Email).toHaveBeenCalledTimes(0)
    expect(session.snapshot.state['staleFollowUp']).toBeUndefined()
    session.dispose()

    // Part 2: Session switches mid-settlement of a guarded write -> ticket.commit() does not apply
    // and dispatchGuardedJdeWrite returns ok: false so runActions halts instead of running follow-up actions.
    const { store: store2 } = createStrictStore()
    const session2 = new StackSession(() => {}, createEnvWithStore(store2))
    const e1Switch: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JPD920' },
      client,
      sendE1Email: () => {
        session2.sync(specB, e1A)
        return true
      },
    }
    session2.sync(TEST_SPEC, e1Switch)
    const outcome = await session2.runActions([
      {
        type: 'sendE1Email',
        formTitle: 'Order 240118',
        parameterizedURL: 'https://jde.example/e1',
      },
      { type: 'setState', key: 'shouldNotRun', value: 'leaked' },
    ])
    expect(outcome).toBe('halted')
    expect(session2.snapshot.state['shouldNotRun']).toBeUndefined()
    session2.dispose()
  })
})
