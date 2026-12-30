import {
  isClaimedAttempt,
  runDurableEffect,
  type ClaimedAttempt,
} from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
import { REPORT_EXECUTE_SERVICE, type EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  compileOrchestrationWriteIntent,
  compileUbeSubmitIntent,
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

function ubeSpec(overrides?: Partial<StackSpec['meta']>): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'r11-13b-ube',
      title: 'R11.13b UBE',
      targets: ['e1'],
      ...overrides,
    },
    initialCard: 'main',
    initialState: {},
    orchestrations: {},
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [],
      },
    ],
  }
}

function makeStrictEnv(options?: {
  readonly targetIdentity?: string
  readonly effectMode?: StackRuntimeEnv['effectMode']
  readonly isGatewayConnected?: () => boolean
  readonly store?: ReturnType<typeof createMemoryJournalStore>
}): {
  readonly env: StackRuntimeEnv
  readonly store: ReturnType<typeof createMemoryJournalStore>
} {
  const store = options?.store ?? createMemoryJournalStore({ durability: 'strict' })
  const base = createMemoryStackRuntimeEnv('r11-13b-ube', {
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
      ...(options?.isGatewayConnected !== undefined
        ? { isGatewayConnected: options.isGatewayConnected }
        : {}),
    },
  }
}

function makeUbeE1(options?: {
  readonly environment?: string
  readonly userId?: string
  readonly serviceHandler?: (service: string, payload: unknown) => unknown
  readonly runUbe?: EnterpriseOne['runUbe']
  readonly syncRecentReports?: EnterpriseOne['syncRecentReports']
}) {
  const fake = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' }), {
    serviceHandler: (service, payload) => {
      if (options?.serviceHandler !== undefined) {
        return options.serviceHandler(service, payload)
      }
      if (service === REPORT_EXECUTE_SERVICE) {
        return {
          jobNumber: '42001',
          executionServer: 'ENT01',
          reportName: 'R43500',
          reportVersion: 'ZJDE0001',
        }
      }
      return {}
    },
  })
  const e1: EnterpriseOne = {
    user: {
      userId: options?.userId ?? 'OP1',
      environment: options?.environment ?? 'JPD920',
    },
    client: fake.client,
    ...(options?.runUbe !== undefined ? { runUbe: options.runUbe } : {}),
    ...(options?.syncRecentReports !== undefined
      ? { syncRecentReports: options.syncRecentReports }
      : {}),
  }
  return { e1, ...fake }
}

describe('R11.13b — runUbeReport through executeIntent with uncertain recovery', () => {
  it('claims a durable ube intent, dispatches through executeIntent, and clears on confirmation', async () => {
    const { env, store } = makeStrictEnv()
    const claimSpy = vi.spyOn(store, 'claim')
    const { e1, serviceCalls } = makeUbeE1()
    const session = new StackSession(() => {}, env)
    session.sync(ubeSpec(), e1)

    const submitted = await session.runUbeReport({
      reportName: 'R43500',
      reportVersion: 'ZJDE0001',
    })
    expect(submitted).toMatchObject({
      outcome: 'confirmed',
      jobNumber: '42001',
      executionServer: 'ENT01',
      reportName: 'R43500',
      reportVersion: 'ZJDE0001',
    })
    expect(claimSpy).toHaveBeenCalledTimes(1)
    expect(claimSpy.mock.calls[0]?.[0]?.payload).toMatchObject({
      intent: {
        kind: 'ube',
        request: { reportName: 'R43500', reportVersion: 'ZJDE0001' },
      },
    })
    expect(serviceCalls.filter((call) => call.service === REPORT_EXECUTE_SERVICE)).toHaveLength(1)
    expect(await store.list('v2|mutation-checkpoint|')).toHaveLength(0)
    expect(session.snapshot.pendingReconcile).toBeUndefined()
    expect(session.snapshot.notice?.status).toBe('success')
    session.dispose()
  })

  it('persists uncertain UBE handoff across reload and requires exact token + envelope reconciliation', async () => {
    let mode: 'ambiguous' | 'confirmed' = 'ambiguous'
    const { env, store } = makeStrictEnv({ targetIdentity: 'ais-prod-1' })
    const { e1, serviceCalls } = makeUbeE1({
      serviceHandler: (service) => {
        if (service !== REPORT_EXECUTE_SERVICE) {
          return {}
        }
        if (mode === 'ambiguous') {
          return {}
        }
        return {
          jobNumber: '42002',
          executionServer: 'ENT01',
          reportName: 'R43500',
          reportVersion: 'ZJDE0001',
        }
      },
    })
    const spec = ubeSpec()
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)

    const first = await session.runUbeReport({
      reportName: 'R43500',
      reportVersion: 'ZJDE0001',
    })
    expect(first).toBeUndefined()
    expect(serviceCalls.filter((call) => call.service === REPORT_EXECUTE_SERVICE)).toHaveLength(1)
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(session.snapshot.pendingReconcile?.intent?.kind).toBe('ube')
    expect(session.snapshot.pendingReconcile?.executionEnvelope?.targetIdentity).toBe('ais-prod-1')
    expect(session.snapshot.sessionPhase).toBe('reconciling')
    expect(await store.list('v2|mutation-checkpoint|')).toMatchObject([{ status: 'uncertain' }])

    // Repeat submission in same session is blocked with zero new transport calls.
    expect(
      await session.runUbeReport({ reportName: 'R43500', reportVersion: 'ZJDE0001' }),
    ).toBeUndefined()
    expect(serviceCalls.filter((call) => call.service === REPORT_EXECUTE_SERVICE)).toHaveLength(1)

    // Reloaded session hydrates the uncertain UBE claim and blocks repeat runUbe actions.
    const reloaded = new StackSession(() => {}, env)
    reloaded.sync(spec, e1)
    expect(
      await reloaded.runActions([
        { type: 'runUbe', reportName: 'R43500', reportVersion: 'ZJDE0001' },
      ]),
    ).toBe('halted')
    expect(serviceCalls.filter((call) => call.service === REPORT_EXECUTE_SERVICE)).toHaveLength(1)
    expect(reloaded.snapshot.pendingReconcile?.intent?.kind).toBe('ube')
    expect(reloaded.snapshot.sessionPhase).toBe('reconciling')

    const token = mutationCheckpointTokenOf(reloaded.snapshot.pendingReconcile!)
    expect(token).toBeDefined()

    // Stale revision cannot unlock reconciliation.
    expect(
      await reloaded.acknowledgeReconcile({
        verdict: 'absent',
        expectedToken: { ...token!, revision: 'stale-rev' },
      }),
    ).toBe(false)
    expect(reloaded.snapshot.pendingReconcile).toBeDefined()

    // Wrong destination/environment envelope cannot unlock reconciliation.
    const wrongTarget = new StackSession(() => {}, { ...env, targetIdentity: 'ais-prod-2' })
    wrongTarget.sync(spec, e1)
    expect(
      await reloaded.acknowledgeReconcile({
        verdict: 'absent',
        expectedToken: token!,
        expectedEnvelope: wrongTarget.snapshot.executionEnvelope,
      }),
    ).toBe(false)

    // Exact token + envelope clears reconciliation and allows a fresh submission.
    expect(
      await reloaded.acknowledgeReconcile({
        verdict: 'absent',
        expectedToken: token!,
        expectedEnvelope: reloaded.snapshot.executionEnvelope,
      }),
    ).toBe(true)
    expect(reloaded.snapshot.pendingReconcile).toBeUndefined()

    mode = 'confirmed'
    const retried = await reloaded.runUbeReport({
      reportName: 'R43500',
      reportVersion: 'ZJDE0001',
    })
    expect(retried?.jobNumber).toBe('42002')
    expect(serviceCalls.filter((call) => call.service === REPORT_EXECUTE_SERVICE)).toHaveLength(2)

    session.dispose()
    reloaded.dispose()
    wrongTarget.dispose()
  })

  it('settles durable UBE claim even when the UI session is disposed mid-flight', async () => {
    let rejectNetwork!: (reason?: unknown) => void
    const { env, store } = makeStrictEnv()
    const { e1, serviceCalls } = makeUbeE1({
      serviceHandler: () =>
        new Promise((_resolve, reject) => {
          rejectNetwork = reject
        }),
    })
    const session = new StackSession(() => {}, env)
    session.sync(ubeSpec(), e1)

    const inFlight = session.runUbeReport({ reportName: 'R43500', reportVersion: 'ZJDE0001' })
    await vi.waitFor(() =>
      expect(serviceCalls.filter((call) => call.service === REPORT_EXECUTE_SERVICE)).toHaveLength(
        1,
      ),
    )

    session.dispose()
    rejectNetwork(new Error('network socket closed mid-reply'))
    expect(await inFlight).toBeUndefined()

    const persisted = await store.list('v2|mutation-checkpoint|')
    expect(persisted).toHaveLength(1)
    expect(persisted[0]?.status).toBe('uncertain')
  })

  it('refuses all restricted modes with zero claims and zero transport calls', async () => {
    for (const effectMode of RESTRICTED_MODES) {
      const { env, store } = makeStrictEnv({ effectMode })
      const { e1, serviceCalls } = makeUbeE1()
      const session = new StackSession(() => {}, env)
      session.sync(ubeSpec(), e1)

      const direct = await session.runUbeReport({
        reportName: 'R43500',
        reportVersion: 'ZJDE0001',
      })
      const viaAction = await session.runActions([
        { type: 'runUbe', reportName: 'R43500', reportVersion: 'ZJDE0001' },
      ])
      expect(direct, `${effectMode} must refuse runUbeReport`).toBeUndefined()
      expect(viaAction, `${effectMode} must halt runUbe`).toBe('halted')
      expect(serviceCalls, `${effectMode} must make zero AIS calls`).toEqual([])
      expect(await store.list('v2|mutation-checkpoint|')).toHaveLength(0)
      expect(session.snapshot.pendingReconcile).toBeUndefined()
      expect(session.snapshot.notice?.status).toBe('failure')
      session.dispose()
    }
  })

  it('rejects executeIntent bypasses and kind mismatches for ube intents with zero transport calls', async () => {
    const { store } = makeStrictEnv()
    const { e1, serviceCalls } = makeUbeE1()

    const forged = {
      schemaVersion: 1,
      scopeKey: 'forged',
      attemptId: 'att-forged',
      revision: 'rev-forged',
      status: 'pending',
      stepIndex: 0,
      steps: [],
      payload: {
        intent: compileUbeSubmitIntent({ reportName: 'R43500', reportVersion: 'ZJDE0001' }),
      },
      createdAtMs: 1,
      updatedAtMs: 1,
    } as unknown as ClaimedAttempt
    expect(isClaimedAttempt(forged)).toBe(false)
    await expect(
      executeIntent(forged, { client: e1.client, expectedKind: 'ube', effectMode: 'live' }),
    ).rejects.toBeInstanceOf(JdeConfigurationError)
    expect(serviceCalls).toHaveLength(0)

    const ubeIntent = compileUbeSubmitIntent({ reportName: 'R43500', reportVersion: 'ZJDE0001' })
    await runDurableEffect({
      store,
      scopeKey: 'r11-13b:wrong-expected-kind',
      payload: { intent: ubeIntent },
      dispatch: async (attempt) => {
        await expect(
          executeIntent(attempt, {
            client: e1.client,
            expectedKind: 'orchestration',
            effectMode: 'live',
          }),
        ).rejects.toBeInstanceOf(JdeConfigurationError)
        expect(serviceCalls).toHaveLength(0)
        return { outcome: 'rejected', dispatch: 'not-sent' }
      },
    })

    const orchIntent = compileOrchestrationWriteIntent('ORCH_OTHER', { inputs: [] })
    await runDurableEffect({
      store,
      scopeKey: 'r11-13b:wrong-intent-kind',
      payload: { intent: orchIntent },
      dispatch: async (attempt) => {
        await expect(
          executeIntent(attempt, { client: e1.client, expectedKind: 'ube', effectMode: 'live' }),
        ).rejects.toBeInstanceOf(JdeConfigurationError)
        expect(serviceCalls).toHaveLength(0)
        return { outcome: 'rejected', dispatch: 'not-sent' }
      },
    })
  })
})

describe('R11.13b — openE1Ube preflight mutation gate and restricted-mode refusal', () => {
  it('refuses all restricted modes with zero JAS host calls (including simulation on offline-mock hosts)', async () => {
    for (const effectMode of RESTRICTED_MODES) {
      const runUbe = vi.fn(() => true)
      const syncRecentReports = vi.fn(() => true)
      const { env, store } = makeStrictEnv({ effectMode })
      const { e1 } = makeUbeE1({ runUbe, syncRecentReports })
      const session = new StackSession(() => {}, env)
      session.sync(ubeSpec(), e1)

      const outcome = await session.runActions([
        { type: 'openE1Ube', ubeId: 'R43500', version: 'ZJDE0001', syncRecent: true },
      ])
      expect(outcome, `${effectMode} must refuse openE1Ube`).toBe('halted')
      expect(runUbe, `${effectMode} must not invoke runUbe`).not.toHaveBeenCalled()
      expect(syncRecentReports).not.toHaveBeenCalled()
      expect(await store.list('')).toHaveLength(0)
      expect(session.snapshot.notice?.status).toBe('failure')
      session.dispose()
    }

    // Even if an offline-mock-marked host carries runUbe, simulation mode must refuse it.
    const mockRunUbe = vi.fn(() => true)
    const { env: simEnv } = makeStrictEnv({ effectMode: 'simulation' })
    const { e1: rawMockE1 } = makeUbeE1({ runUbe: mockRunUbe })
    const offlineMockE1 = markOfflineMockEnterpriseOne(rawMockE1)
    const simSession = new StackSession(() => {}, simEnv)
    simSession.sync(ubeSpec(), offlineMockE1)
    expect(
      await simSession.runActions([{ type: 'openE1Ube', ubeId: 'R43500', version: 'ZJDE0001' }]),
    ).toBe('halted')
    expect(mockRunUbe).not.toHaveBeenCalled()
    expect(simSession.snapshot.notice?.status).toBe('failure')
    simSession.dispose()
  })

  it('enforces preflight mutation gate (pending reconcile, missing entitlement, disconnected gateway) with zero host calls', async () => {
    // 1. Disconnected gateway blocks openE1Ube.
    const runUbeGateway = vi.fn(() => true)
    const { env: gwEnv } = makeStrictEnv({ isGatewayConnected: () => false })
    const { e1: gwE1 } = makeUbeE1({ runUbe: runUbeGateway })
    const gwSession = new StackSession(() => {}, gwEnv)
    gwSession.sync(ubeSpec(), gwE1)
    expect(
      await gwSession.runActions([{ type: 'openE1Ube', ubeId: 'R43500', version: 'ZJDE0001' }]),
    ).toBe('halted')
    expect(runUbeGateway).not.toHaveBeenCalled()
    expect(gwSession.snapshot.notice?.status).toBe('failure')
    gwSession.dispose()

    // 2. Missing workflow entitlement blocks openE1Ube.
    const runUbeEnt = vi.fn(() => true)
    const { env: entEnv } = makeStrictEnv()
    const { e1: entE1 } = makeUbeE1({ runUbe: runUbeEnt })
    const entSession = new StackSession(() => {}, entEnv)
    entSession.sync(ubeSpec({ requiredEntitlements: ['UBE_APPROVER'] }), entE1)
    expect(
      await entSession.runActions([{ type: 'openE1Ube', ubeId: 'R43500', version: 'ZJDE0001' }]),
    ).toBe('halted')
    expect(runUbeEnt).not.toHaveBeenCalled()
    expect(entSession.snapshot.notice?.headline).toContain('missing workflow entitlement')
    entSession.dispose()

    // 3. Unresolved pending reconcile checkpoint blocks openE1Ube across reload.
    const { env: recEnv, store } = makeStrictEnv()
    const { e1: uncertainE1 } = makeUbeE1({ serviceHandler: () => ({}) })
    const firstSession = new StackSession(() => {}, recEnv)
    firstSession.sync(ubeSpec(), uncertainE1)
    await firstSession.runUbeReport({ reportName: 'R43500', reportVersion: 'ZJDE0001' })
    expect(await store.list('v2|mutation-checkpoint|')).toHaveLength(1)
    firstSession.dispose()

    const runUbeBlocked = vi.fn(() => true)
    const { e1: blockedE1 } = makeUbeE1({ runUbe: runUbeBlocked })
    const reloaded = new StackSession(() => {}, recEnv)
    reloaded.sync(ubeSpec(), blockedE1)
    expect(
      await reloaded.runActions([{ type: 'openE1Ube', ubeId: 'R43500', version: 'ZJDE0001' }]),
    ).toBe('halted')
    expect(runUbeBlocked).not.toHaveBeenCalled()
    expect(reloaded.snapshot.sessionPhase).toBe('reconciling')
    reloaded.dispose()
  })

  it('aborts openE1Ube with zero host calls if the session is disposed while awaiting recovery hydration', async () => {
    const pendingBulkLists: (() => void)[] = []
    let holdBulkList = true
    const store = createMemoryJournalStore({ durability: 'strict' })
    const origList = store.list.bind(store)
    vi.spyOn(store, 'list').mockImplementation((prefix) => {
      if (holdBulkList && prefix !== undefined && prefix.includes('bulk-ledger')) {
        return new Promise((resolve, reject) => {
          pendingBulkLists.push(() => {
            origList(prefix).then(resolve, reject)
          })
        })
      }
      return origList(prefix)
    })
    const runUbe = vi.fn(() => true)
    const { env } = makeStrictEnv({ store })
    const { e1 } = makeUbeE1({ runUbe })
    const session = new StackSession(() => {}, env)
    session.sync(ubeSpec(), e1)

    const pending = session.runActions([
      { type: 'openE1Ube', ubeId: 'R43500', version: 'ZJDE0001' },
    ])
    await vi.waitFor(() => expect(pendingBulkLists.length).toBeGreaterThan(0))
    session.dispose()
    holdBulkList = false
    while (pendingBulkLists.length > 0) {
      pendingBulkLists.shift()?.()
    }

    expect(await pending).toBe('halted')
    expect(runUbe).not.toHaveBeenCalled()
  })
})
