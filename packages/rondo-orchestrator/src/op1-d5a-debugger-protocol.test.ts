import { describe, expect, it } from 'vite-plus/test'

import { OutcomeUnknownError } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import {
  listUnresolvedStudioClaims,
  reconcileStudioDurableClaim,
  resolveStudioDurableJournalStore,
} from '@tamesystems/rondo-stacks/core'

import {
  admitLiveExecution,
  createDurableLiveDebugController,
  createLiveDebugTicketGuard,
  createLiveStudioDebugController,
  createStepBaseline,
  foldStepIdentity,
  parseOrchestrationMetadata,
} from './core.ts'

const endpoint = 'https://dv.example.test'
const doc = parseOrchestrationMetadata(
  {
    name: 'Debug',
    orchestrationSteps: [
      { name: 'First', type: 'Notification' },
      { name: 'Second', type: 'Notification' },
    ],
  },
  { name: 'Debug', omwObjectName: 'ORC_DEBUG' },
)
const stepIndex = foldStepIdentity(
  createStepBaseline({ namespace: 'debug', snapshot: doc.rawSnapshot }),
  [],
).index
const payload = { ProductCode: '00' }

async function admit(environment = 'JDV920', suite = false) {
  const { client } = createFakeOrchestrationClient(async () => ({}))
  const enterpriseOne = { client, user: { userId: 'JDE', environment }, targetIdentity: endpoint }
  const discoveredOrchestrations = [
    {
      name: doc.name,
      omwObjectName: doc.omwObjectName,
      description: '',
      inputs: [],
      inputFormat: undefined,
    },
  ]
  const admission = await admitLiveExecution(
    { enterpriseOne, discoveredOrchestrations },
    {
      doc,
      policy: {
        allowLiveExecutionEnvironments: environment === 'JPD920' ? ['JPD920'] : undefined,
      },
      target: {
        omwObjectName: doc.omwObjectName,
        orchestrationName: doc.name,
        environment,
        catalogEnvironment: environment,
        hostOrigin: endpoint,
        catalogOrigin: endpoint,
        ambiguousName: false,
        verifiedOmwIdentity: true,
        metadataStale: false,
        hasUnsavedDraftEdits: false,
        confirmedDeployedVersionDespiteDraft: false,
        confirmedByOperator: true,
      },
      ...(suite ? { cases: [] } : { payload }),
    },
  )
  if (admission.status !== 'admitted') {
    throw new Error(JSON.stringify(admission))
  }
  return { enterpriseOne, ticket: admission.ticket, discoveredOrchestrations }
}

async function debug(replies: unknown[] = [], status = 200) {
  const admission = await admit()
  const session = { endpoint, environment: 'JDV920', username: 'JDE', role: '*ALL', token: 'test' }
  const review = { current: true }
  const ticketGuard = createLiveDebugTicketGuard(admission.enterpriseOne, admission.ticket, {
    isTicketStillValid: () => review.current,
  })
  const requests: { url: string; body: Record<string, unknown> }[] = []
  const controller = createLiveStudioDebugController(
    { doc, stepIndex },
    {
      session,
      ticketGuard,
      fetch: async (url, init) => {
        if (typeof url !== 'string' || typeof init?.body !== 'string') {
          throw new Error('Expected a Studio URL and JSON body')
        }
        requests.push({ url, body: JSON.parse(init.body) })
        return Response.json(replies.shift() ?? { jde__debugNextStep: '1' }, { status })
      },
    },
  )
  return { controller, review, requests, session, ticketGuard, ...admission }
}

describe('Studio live debug protocol', () => {
  it('consumes one genuine single-run ticket and rejects forged, copied and suite tickets', async () => {
    const { enterpriseOne, ticket } = await admit()
    const options = { isTicketStillValid: () => true }
    const guard = createLiveDebugTicketGuard(enterpriseOne, ticket, options)
    expect(() => guard.assertBeforeStep()).not.toThrow()
    for (const invalid of [ticket, { ...ticket }, { ...ticket, nonce: 'forged' }]) {
      expect(() => createLiveDebugTicketGuard(enterpriseOne, invalid, options)).toThrow(/ticket/i)
    }
    const suite = await admit('JDV920', true)
    expect(() => createLiveDebugTicketGuard(suite.enterpriseOne, suite.ticket, options)).toThrow(
      /suite/i,
    )
  })

  it('blocks production tickets and rechecks environment policy before dispatch', async () => {
    const { enterpriseOne, ticket } = await admit('JPD920')
    expect(() =>
      createLiveDebugTicketGuard(enterpriseOne, ticket, {
        isTicketStillValid: () => true,
        policy: { allowNonDevEnvironments: true },
      }),
    ).toThrow(/blocked in "JPD920"/)
    const pd2 = await admit('JPD920')
    expect(() =>
      createLiveDebugTicketGuard(pd2.enterpriseOne, pd2.ticket, { isTicketStillValid: () => true }),
    ).toThrow(/blocked in "JPD920"/)
    const dv = await admit()
    const policy = { allowedEnvironmentPattern: /DV/ }
    const guard = createLiveDebugTicketGuard(dv.enterpriseOne, dv.ticket, {
      isTicketStillValid: () => true,
      policy,
    })
    guard.assertBeforeStep()
    policy.allowedEnvironmentPattern = /SANDBOX/
    expect(() => guard.assertBeforeStep()).toThrow(/blocked in "JDV920"/)
  })

  it('rejects changes to the reviewed connection, environment, route and Studio session', async () => {
    for (const change of [
      (run: Awaited<ReturnType<typeof debug>>) => {
        run.enterpriseOne.targetIdentity = 'https://elsewhere.test'
      },
      (run: Awaited<ReturnType<typeof debug>>) => {
        run.enterpriseOne.user.environment = 'JPD920'
      },
      (run: Awaited<ReturnType<typeof debug>>) => {
        run.discoveredOrchestrations.length = 0
      },
      (run: Awaited<ReturnType<typeof debug>>) => {
        run.session.endpoint = 'https://elsewhere.test'
      },
      (run: Awaited<ReturnType<typeof debug>>) => {
        run.session.environment = 'JPD920'
      },
    ]) {
      const run = await debug()
      await run.controller.start(payload)
      change(run)
      await expect(run.controller.stepNext()).rejects.toThrow(/changed|blocked/)
      expect(run.requests).toHaveLength(1)
      expect(run.controller.getSnapshot().status).toBe('error')
    }
  })

  it('prevents replay and substitution of the reviewed inputs', async () => {
    const run = await debug()
    await expect(run.controller.start({ ProductCode: '01' })).rejects.toThrow(/changed/)
    expect(run.requests).toHaveLength(0)
    const second = await debug()
    await second.controller.start(payload)
    await expect(second.controller.start(payload)).rejects.toThrow(/ticket/i)
    expect(second.requests).toHaveLength(1)
  })

  it('rejects stale reviews at start, step and continue without dispatch', async () => {
    for (const action of ['start', 'stepNext', 'continueToBreakpoint'] as const) {
      const { controller, review, requests } = await debug()
      if (action !== 'start') {
        await controller.start(payload)
      }
      review.current = false
      await expect(controller[action](payload)).rejects.toThrow(/reviewed run changed/i)
      expect(requests).toHaveLength(action === 'start' ? 0 : 1)
      expect(controller.getSnapshot()).toMatchObject({
        status: 'error',
        errorMessage: expect.stringMatching(/reviewed run changed/i),
      })
    }
  })

  it('keeps native groups, duplicate names, last output and root trace identity', async () => {
    const inputs = [{ name: 'ProductCode', value: '00' }]
    const outputs = [{ name: 'ProductCode', value: '01' }]
    const { controller } = await debug([
      {
        jde__debugData: [{ 'Orchestration Inputs': inputs, Empty: [] }, { Result: outputs }],
        jde__debugLastStepOutput: { Result: '01' },
        jde__debugTrace: '0|1',
      },
    ])
    const snap = await controller.start(payload)
    expect(snap.variableGroups).toEqual([
      { label: 'Orchestration Inputs', entries: inputs },
      { label: 'Result', entries: outputs },
    ])
    expect(snap.watchVariables).toEqual({ ProductCode: '01' })
    expect(snap.lastStepOutput).toEqual({ Result: '01' })
    expect(snap.executedSteps.map((step) => step.stepKey)).toEqual(stepIndex.keys)
  })

  it('posts native controls and forwards the server debug id through stop', async () => {
    const { controller, requests } = await debug([
      { jde__debugId: 'first', jde__debugNextStep: '0' },
      { jde__debugId: 'second', jde__debugNextStep: '1' },
    ])
    for (const key of stepIndex.keys) {
      controller.toggleBreakpoint(key)
    }
    await controller.start(payload)
    await controller.stepNext()
    await controller.continueToBreakpoint()
    await controller.stop()
    expect(requests.map((r) => r.url)).toEqual(
      Array(4).fill(endpoint + '/jderest/studio/client/orchestrator/ORC_DEBUG'),
    )
    expect(requests.map((r) => r.body)).toEqual([
      {
        ...payload,
        jde__debugInit: true,
        jde__debugBreakpoints: '0,1',
        jde__debugInputsShown: true,
      },
      { ...payload, jde__debugStepInto: true, jde__debugBreakpoints: '0,1', jde__debugId: 'first' },
      {
        ...payload,
        jde__debugStepInto: false,
        jde__debugBreakpoints: '0,1',
        jde__debugId: 'second',
      },
      { ...payload, jde__debugStop: true, jde__debugId: 'second' },
    ])
  })

  it('reports native errors instead of completing a failed debug step', async () => {
    for (const reply of [{ jde__debugError: 'Rejected' }, { error: 'Rejected' }]) {
      const { controller } = await debug([{ jde__debugNextStep: '0' }, reply])
      await controller.start(payload)
      await expect(controller.stepNext()).rejects.toThrow('Rejected')
      expect(controller.getSnapshot()).toMatchObject({ status: 'error', errorMessage: 'Rejected' })
    }
  })

  it('allows cleanup after review expiry and surfaces a rejected stop', async () => {
    const { controller, review, requests } = await debug([
      { jde__debugNextStep: '0', jde__debugId: 42 },
      { error: { message: 'Stop rejected' } },
    ])
    await controller.start(payload)
    review.current = false
    await expect(controller.continueToBreakpoint()).rejects.toThrow(/changed/)
    await expect(controller.stop()).rejects.toThrow('Stop rejected')
    expect(requests[1]?.body).toEqual({ ...payload, jde__debugStop: true, jde__debugId: 42 })
    expect(controller.getSnapshot()).toMatchObject({
      status: 'error',
      errorMessage: 'Stop rejected',
    })
  })

  it('checks the review after serializing the debug inputs', async () => {
    const { controller, review, requests } = await debug()
    await expect(
      controller.start({
        toJSON() {
          review.current = false
          return payload
        },
      }),
    ).rejects.toThrow(/changed/)
    expect(requests).toHaveLength(0)
  })

  it('records an HTTP failure in the debug snapshot', async () => {
    const { controller } = await debug([{}], 503)
    await expect(controller.start(payload)).rejects.toThrow(/503/)
    expect(controller.getSnapshot()).toMatchObject({
      status: 'error',
      errorMessage: expect.stringContaining('503'),
    })
  })

  it('rejects subsequent steps when the live Studio session changes or disconnects', async () => {
    const admission = await admit()
    const initial = { endpoint, environment: 'JDV920', username: 'JDE', role: '*ALL', token: 't1' }
    let liveSession: typeof initial | undefined = initial
    const ticketGuard = createLiveDebugTicketGuard(admission.enterpriseOne, admission.ticket, {
      isTicketStillValid: () => true,
    })
    const requests: string[] = []
    const controller = createLiveStudioDebugController(
      { doc, stepIndex },
      {
        session: initial,
        readLiveSession: () => liveSession,
        ticketGuard,
        fetch: async (url) => {
          requests.push(typeof url === 'string' ? url : '')
          return Response.json({ jde__debugNextStep: '0', jde__debugId: 7 })
        },
      },
    )
    await controller.start(payload)
    expect(requests).toHaveLength(1)
    liveSession = { ...initial, token: 't2' }
    await expect(controller.stepNext()).rejects.toThrow(/Studio connection changed/)
    liveSession = undefined
    await expect(controller.stop()).rejects.toThrow(/Studio connection changed/)
    expect(requests).toHaveLength(1)
  })

  it('persists uncertain live debug claims in the CAS journal and blocks retries until reconciled', async () => {
    const map = new Map<string, string>()
    const fakeLs = {
      get length() {
        return map.size
      },
      key: (i: number) => [...map.keys()][i] ?? null,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    }
    const prev = (globalThis as Record<string, unknown>)['localStorage']
    ;(globalThis as Record<string, unknown>)['localStorage'] = fakeLs
    try {
      const admission = await admit()
      const session = {
        endpoint,
        environment: 'JDV920',
        username: 'JDE',
        role: '*ALL',
        token: 't1',
      }
      const ticketGuard = createLiveDebugTicketGuard(admission.enterpriseOne, admission.ticket, {
        isTicketStillValid: () => true,
      })
      const journalStore = resolveStudioDurableJournalStore()!
      let calls = 0
      const controller = createDurableLiveDebugController(
        { doc, stepIndex },
        {
          session,
          ticketGuard,
          journalStore,
          fetch: async () => {
            calls += 1
            return Response.json({ jde__debugError: 'Ambiguous failure' })
          },
        },
      )
      await expect(controller.start(payload)).rejects.toThrow(/Check JD Edwards before retrying/)
      expect(calls).toBe(1)
      const unresolved = await listUnresolvedStudioClaims(journalStore)
      expect(unresolved).toHaveLength(1)
      await expect(controller.start(payload)).rejects.toThrow(/still unconfirmed/)
      expect(calls).toBe(1)
      expect(
        await reconcileStudioDurableClaim({
          store: journalStore,
          scopeKey: unresolved[0]!.scopeKey,
          verdict: 'absent',
          message: 'Verified absent',
        }),
      ).toBe(true)
      expect(await listUnresolvedStudioClaims(journalStore)).toHaveLength(0)
    } finally {
      ;(globalThis as Record<string, unknown>)['localStorage'] = prev
    }
  })

  function createStrictStudioJournalStore() {
    const map = new Map<string, string>()
    const fakeLs = {
      get length() {
        return map.size
      },
      key: (i: number) => [...map.keys()][i] ?? null,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    }
    const prev = (globalThis as Record<string, unknown>)['localStorage']
    ;(globalThis as Record<string, unknown>)['localStorage'] = fakeLs
    try {
      return resolveStudioDurableJournalStore()!
    } finally {
      ;(globalThis as Record<string, unknown>)['localStorage'] = prev
    }
  }

  it.each(['start', 'stepNext', 'continueToBreakpoint', 'stop'] as const)(
    'rejects empty {} reply on %s as OutcomeUnknownError, retains uncertain claim, and blocks retries until reconciled',
    async (action) => {
      const journalStore = createStrictStudioJournalStore()
      const admission = await admit()
      const session = {
        endpoint,
        environment: 'JDV920',
        username: 'JDE',
        role: '*ALL',
        token: 't1',
      }
      const ticketGuard = createLiveDebugTicketGuard(admission.enterpriseOne, admission.ticket, {
        isTicketStillValid: () => true,
      })
      let calls = 0
      const controller = createDurableLiveDebugController(
        { doc, stepIndex },
        {
          session,
          ticketGuard,
          journalStore,
          fetch: async () => {
            calls += 1
            if (action !== 'start' && calls === 1) {
              return Response.json({ jde__debugId: 'dbg-empty', jde__debugNextStep: '0' })
            }
            return Response.json({})
          },
        },
      )
      if (action !== 'start') {
        await controller.start(payload)
        expect(await listUnresolvedStudioClaims(journalStore)).toHaveLength(0)
      }
      const callsBeforeEmpty = calls
      const rejected = await (
        action === 'start' ? controller.start(payload) : controller[action]()
      ).catch((error: unknown) => error)
      expect(rejected).toBeInstanceOf(OutcomeUnknownError)
      expect(calls).toBe(callsBeforeEmpty + 1)

      const unresolved = await listUnresolvedStudioClaims(journalStore)
      expect(unresolved).toHaveLength(1)
      expect(unresolved[0]?.status).toBe('uncertain')

      const blocked = await (
        action === 'start' ? controller.start(payload) : controller[action]()
      ).catch((error: unknown) => error)
      expect(blocked).toBeInstanceOf(OutcomeUnknownError)
      expect((blocked as Error).message).toMatch(/still unconfirmed/)
      expect(calls).toBe(callsBeforeEmpty + 1)

      expect(
        await reconcileStudioDurableClaim({
          store: journalStore,
          scopeKey: unresolved[0]!.scopeKey,
          verdict: 'absent',
          message: 'Verified absent in JD Edwards.',
        }),
      ).toBe(true)
      expect(await listUnresolvedStudioClaims(journalStore)).toHaveLength(0)
    },
  )

  it('rejects unacknowledged non-empty replies lacking expected debug keys in protocol and durable modes', async () => {
    const protocol = await debug([{ ok: true }])
    await expect(protocol.controller.start(payload)).rejects.toThrow(/acknowledg|debug reply/i)
    expect(protocol.controller.getSnapshot().status).toBe('error')

    const journalStore = createStrictStudioJournalStore()
    const admission = await admit()
    const session = { endpoint, environment: 'JDV920', username: 'JDE', role: '*ALL', token: 't1' }
    const ticketGuard = createLiveDebugTicketGuard(admission.enterpriseOne, admission.ticket, {
      isTicketStillValid: () => true,
    })
    const durable = createDurableLiveDebugController(
      { doc, stepIndex },
      {
        session,
        ticketGuard,
        journalStore,
        fetch: async () => Response.json({ jde__status: 'OK' }),
      },
    )
    await expect(durable.start(payload)).rejects.toBeInstanceOf(OutcomeUnknownError)
    const unresolved = await listUnresolvedStudioClaims(journalStore)
    expect(unresolved).toHaveLength(1)
    expect(unresolved[0]?.status).toBe('uncertain')
  })

  it('confirms and clears durable debug claims when replies carry valid action-specific debug acknowledgements', async () => {
    const journalStore = createStrictStudioJournalStore()
    const admission = await admit()
    const session = { endpoint, environment: 'JDV920', username: 'JDE', role: '*ALL', token: 't1' }
    const ticketGuard = createLiveDebugTicketGuard(admission.enterpriseOne, admission.ticket, {
      isTicketStillValid: () => true,
    })
    const replies: Record<string, unknown>[] = [
      { jde__debugId: 'dbg-ok', jde__debugNextStep: '0' },
      { jde__debugId: 'dbg-ok', jde__debugNextStep: '1', jde__debugData: [], jde__debugTrace: '0' },
      {
        jde__debugId: 'dbg-ok',
        jde__debugTrace: '0|1',
        jde__debugLastStepOutput: { Result: 'OK' },
      },
      { jde__debugStopped: true },
    ]
    const controller = createDurableLiveDebugController(
      { doc, stepIndex },
      {
        session,
        ticketGuard,
        journalStore,
        fetch: async () => Response.json(replies.shift() ?? {}),
      },
    )
    const started = await controller.start(payload)
    expect(started.status).toBe('paused')
    expect(await listUnresolvedStudioClaims(journalStore)).toHaveLength(0)

    const stepped = await controller.stepNext()
    expect(stepped.status).toBe('paused')
    expect(await listUnresolvedStudioClaims(journalStore)).toHaveLength(0)

    const continued = await controller.continueToBreakpoint()
    expect(continued.status).toBe('completed')
    expect(await listUnresolvedStudioClaims(journalStore)).toHaveLength(0)

    const stopped = await controller.stop()
    expect(stopped.status).toBe('stopped')
    expect(await listUnresolvedStudioClaims(journalStore)).toHaveLength(0)
  })
})
