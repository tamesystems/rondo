import {
  createKeyValueJournalStore,
  runDurableEffect,
  type DispatchLockFence,
  type DispatchLockManagerLike,
} from '@tamesystems/durable-effects'
import { isJdeError, JdeConfigurationError } from '@tamesystems/jde-wire'
import {
  connectAisRest,
  createIgnitionGatewayClient,
  MEDIA_OBJECT_ADDTEXT_SERVICE,
  MEDIA_OBJECT_UPLOAD_SERVICE,
  REPORT_EXECUTE_SERVICE,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  compileOrchestrationWriteIntent,
  executeIntent,
  extractClaimedWriteIntent,
} from './durable-write-capability.ts'
import { compileBindingWriteIntent, invokeMutation } from './invoke-binding.ts'
import { publishJdeStackSpec, rollbackJdeStackVersion } from './jde-catalog.ts'
import { createPreparedDispatchUnit, dispatchPreparedMutation } from './prepared-dispatch.ts'
import type { MutationBinding, StackSpec } from './spec.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'
import { toReadOnlyClient } from './transport-ports.ts'

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const SAMPLE_MUTATION_BINDING: MutationBinding = {
  name: 'ORCH_RELEASE_WO',
  label: 'Release Work Order',
  mode: 'mutation',
  inputFormat: 'inputs',
}

const SAMPLE_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'r64d0-catalog-spec', title: 'R6.4d-0 Catalog Spec' },
  orchestrations: {
    releaseWo: {
      ...SAMPLE_MUTATION_BINDING,
      confirmationEvidence: { requiredKeys: ['workOrderNumber'] },
    },
  },
  initialState: {},
  initialCard: 'main',
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}

describe('R6.4d-0: Transport-handoff dispatch authority, explicit lease threading, wire codec & read/write ports', () => {
  it('blocks AIS REST send with 0 fetch calls when session ticket expires DURING async OIDC Bearer token retrieval, while preserving post-handoff uncertain semantics', async () => {
    const tokenGate = createDeferred<string>()
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ jde__status: 'SUCCESS' })))

    const e1 = connectAisRest({
      baseUrl: 'https://ais.example.com/jderest',
      fetch: fetchSpy as unknown as typeof fetch,
      auth: {
        mode: 'bearer',
        getAccessToken: () => tokenGate.promise,
        user: { userId: 'OP01', environment: 'JPD920' },
      },
    })

    const env = createMemoryStackRuntimeEnv('r64d0-oidc-barrier', { effectMode: 'live' })
    let ticketCurrent = true
    const intent = compileBindingWriteIntent(SAMPLE_MUTATION_BINDING, { wo: '5001' })
    if (intent.kind !== 'orchestration') {
      throw new Error('Expected orchestration write intent')
    }
    const unit = createPreparedDispatchUnit({
      specId: 'r64d0-oidc',
      branchPlant: 'M30',
      bindingKey: 'releaseWo',
      orchestration: SAMPLE_MUTATION_BINDING.name,
      label: SAMPLE_MUTATION_BINDING.label,
      inputsSummary: 'wo=5001',
      resolvedInputs: { wo: '5001' },
      mappedPayload: intent.payload,
      intent,
      now: env.now(),
    })

    const dispatchPromise = dispatchPreparedMutation({
      unit,
      env,
      beforeSend: () => ticketCurrent,
      send: async (attempt) => {
        const invoked = await invokeMutation(e1, SAMPLE_MUTATION_BINDING, attempt)
        if (invoked.kind === 'thrown') {
          throw invoked.error
        }
        return invoked
      },
      classify: (invoked) => invoked.outcome,
    })

    // Allow claim & executeIntent to enter createAisRestClient and suspend on getAccessToken().
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(fetchSpy).toHaveBeenCalledTimes(0)

    // Session switches branch while Bearer token refresh is in flight!
    ticketCurrent = false
    tokenGate.resolve('fresh-bearer-token')

    const result = await dispatchPromise
    expect(fetchSpy).toHaveBeenCalledTimes(0)
    expect(result.outcome).toBe('rejected')
    if (result.outcome === 'rejected') {
      expect(result.notSent).toBe(true)
    }

    // Contrast: once fetch HAS been handed off, a stale ticket + dropped network reply MUST settle uncertain (not not-sent).
    const fetchEntered = createDeferred<void>()
    const releaseFetch = createDeferred<Response>()
    let ticketCurrent2 = true
    const e1PostHandoff = connectAisRest({
      baseUrl: 'https://ais.example.com/jderest',
      fetch: (async () => {
        fetchEntered.resolve()
        return await releaseFetch.promise
      }) as unknown as typeof fetch,
      auth: {
        mode: 'bearer',
        getAccessToken: async () => 'valid-token-2',
        user: { userId: 'OP01', environment: 'JPD920' },
      },
    })
    const unit2 = createPreparedDispatchUnit({
      specId: 'r64d0-oidc-post',
      branchPlant: 'M30',
      bindingKey: 'releaseWo',
      orchestration: SAMPLE_MUTATION_BINDING.name,
      label: SAMPLE_MUTATION_BINDING.label,
      inputsSummary: 'wo=5002',
      resolvedInputs: { wo: '5002' },
      mappedPayload: intent.payload,
      intent,
      now: env.now(),
    })
    const postPromise = dispatchPreparedMutation({
      unit: unit2,
      env,
      beforeSend: () => ticketCurrent2,
      send: async (attempt) => {
        const invoked = await invokeMutation(e1PostHandoff, SAMPLE_MUTATION_BINDING, attempt)
        if (invoked.kind === 'thrown') {
          throw invoked.error
        }
        return invoked
      },
      classify: (invoked) => invoked.outcome,
    })

    await fetchEntered.promise
    ticketCurrent2 = false
    releaseFetch.reject(new Error('TCP reset after send'))

    const postResult = await postPromise
    expect(postResult.outcome).toBe('uncertain')
  })

  it('blocks Ignition Gateway multipart file upload with 0 fetch calls when lease aborts during async file body read', async () => {
    const fileReadGate = createDeferred<ArrayBuffer>()
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    const leaseController = new AbortController()
    const fence: DispatchLockFence = {
      lockName: 'e1-stacks.dispatch.files',
      ownerId: 'sess-1::n1',
      fenceToken: 'ft-files-1',
      signal: leaseController.signal,
    }
    const e1 = createIgnitionGatewayClient({
      stationKey: 'line-files',
      user: { userId: 'OP01' },
      fetch: fetchSpy as unknown as typeof fetch,
    })

    const sendPromise = e1.client.invokeWithFiles!(
      'ORCH_UPLOAD',
      { inputs: [] },
      [
        {
          name: 'photo.jpg',
          type: 'image/jpeg',
          arrayBuffer: () => fileReadGate.promise,
        },
      ],
      { fence },
    )

    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(fetchSpy).toHaveBeenCalledTimes(0)
    leaseController.abort(new Error('Gateway lease expired during file read'))
    fileReadGate.resolve(new Uint8Array([1, 2, 3]).buffer)

    const caught = await sendPromise.catch((err: unknown) => err)
    expect(fetchSpy).toHaveBeenCalledTimes(0)
    expect(isJdeError(caught)).toBe(true)
    expect(isJdeError(caught) && caught.dispatch).toBe('not-sent')
    expect(isJdeError(caught) && caught.domainCode).toBe('LOCK_LOST')
  })

  it('threads explicit per-attempt DispatchLockFence without cross-fencing concurrent leases (Opus P0-1 Counterexamples 1 & 2)', async () => {
    const leaseAController = new AbortController()
    const leaseBController = new AbortController()
    const fenceByLock = new Map<
      string,
      { ownerId: string; fenceToken: string; signal: AbortSignal }
    >()
    const releasedLocks: string[] = []
    const lockManager: DispatchLockManagerLike = {
      async request(name, _opts, callback) {
        const isTaskA = name.includes('scope-A')
        const lease = isTaskA
          ? { ownerId: 'sess-A::n1', fenceToken: 'ft-A', signal: leaseAController.signal }
          : { ownerId: 'sess-B::n2', fenceToken: 'ft-B', signal: leaseBController.signal }
        fenceByLock.set(name, lease)
        try {
          return await callback({ name, lockName: name, ...lease })
        } finally {
          releasedLocks.push(name)
        }
      },
    }

    const backing = new Map<string, string>()
    const writeFences: { key: string; fenceToken: string | undefined }[] = []
    const store = createKeyValueJournalStore({
      storage: {
        getItem: (key) => backing.get(key) ?? null,
        setItem: (key, value, mutOpts) => {
          writeFences.push({ key, fenceToken: mutOpts?.fence?.fenceToken })
          backing.set(key, value)
        },
        removeItem: (key) => {
          backing.delete(key)
        },
        keys: () => Array.from(backing.keys()),
      },
      locks: () => lockManager,
    })

    const aisInvokeFences: { name: string; fence: string | null }[] = []
    const e1 = createIgnitionGatewayClient({
      stationKey: 'line-concurrent',
      user: { userId: 'OP01' },
      fetch: (async (_input, init) => {
        const headers = new Headers(init?.headers)
        const rawBody = typeof init?.body === 'string' ? init.body : '{}'
        const body = JSON.parse(rawBody) as { name?: string }
        aisInvokeFences.push({
          name: body.name ?? '',
          fence: headers.get('X-E1-Lock-Fence'),
        })
        return new Response(JSON.stringify({ jde__status: 'SUCCESS' }), { status: 200 })
      }) as typeof fetch,
    })

    const taskAEntered = createDeferred<void>()
    const resumeTaskA = createDeferred<void>()
    const intentA = compileOrchestrationWriteIntent('ORCH_A', { inputs: [] })
    const intentB = compileOrchestrationWriteIntent('ORCH_B', { inputs: [] })

    const taskAPromise = runDurableEffect({
      store,
      scopeKey: 'v2|mutation-checkpoint|scope-A|*NONE',
      allowBestEffortMutations: true,
      payload: { intent: intentA },
      dispatch: async (attempt) => {
        expect(attempt.fence?.fenceToken).toBe('ft-A')
        taskAEntered.resolve()
        await resumeTaskA.promise
        const executed = await executeIntent(attempt, { e1, expectedKind: 'orchestration' })
        expect(executed.kind).toBe('orchestration')
        return { outcome: 'confirmed', output: executed }
      },
    })

    await taskAEntered.promise

    // While Task A is paused holding LA, Task B acquires LB, writes, invokes AIS, and releases LB.
    const taskBResult = await runDurableEffect({
      store,
      scopeKey: 'v2|mutation-checkpoint|scope-B|*NONE',
      allowBestEffortMutations: true,
      payload: { intent: intentB },
      dispatch: async (attempt) => {
        expect(attempt.fence?.fenceToken).toBe('ft-B')
        const executed = await executeIntent(attempt, { e1, expectedKind: 'orchestration' })
        return { outcome: 'confirmed', output: executed }
      },
    })
    expect(taskBResult.outcome).toBe('confirmed')

    // Resume Task A AFTER Task B acquired and released LB -> Task A MUST still carry ft-A (never ft-B)!
    resumeTaskA.resolve()
    const taskAResult = await taskAPromise
    expect(taskAResult.outcome).toBe('confirmed')

    expect(aisInvokeFences).toEqual([
      { name: 'ORCH_B', fence: 'ft-B' },
      { name: 'ORCH_A', fence: 'ft-A' },
    ])
    expect(writeFences.some((w) => w.key.includes('scope-A') && w.fenceToken === 'ft-A')).toBe(true)
    expect(writeFences.some((w) => w.key.includes('scope-B') && w.fenceToken === 'ft-B')).toBe(true)
    expect(writeFences.some((w) => w.key.includes('scope-A') && w.fenceToken === 'ft-B')).toBe(
      false,
    )

    // Counterexample 1: If Task A's lease LA aborts while Task B holds a valid lease LB, Task A MUST fail closed with 0 AIS calls!
    const a2Entered = createDeferred<void>()
    const a2Resume = createDeferred<void>()
    const b2Hold = createDeferred<void>()
    const b2Entered = createDeferred<void>()
    const preCount = aisInvokeFences.length

    const taskA2 = runDurableEffect({
      store,
      scopeKey: 'v2|mutation-checkpoint|scope-A|*NONE|second',
      allowBestEffortMutations: true,
      payload: { intent: intentA },
      isRejectedError: (err) => isJdeError(err) && err.dispatch === 'not-sent',
      dispatch: async (attempt) => {
        a2Entered.resolve()
        await a2Resume.promise
        await executeIntent(attempt, { e1, expectedKind: 'orchestration' })
        return { outcome: 'confirmed', output: 'should-not-run' }
      },
    })
    await a2Entered.promise

    const taskB2 = store.ownership.hold('scope-B-concurrent', async () => {
      b2Entered.resolve()
      await b2Hold.promise
    })
    await b2Entered.promise

    leaseAController.abort(new Error('Lease LA lapsed'))
    a2Resume.resolve()
    const resA2 = await taskA2
    b2Hold.resolve()
    await taskB2

    expect(resA2.outcome).toBe('rejected')
    if (resA2.outcome === 'rejected') {
      expect(resA2.dispatch).toBe('not-sent')
    }
    expect(aisInvokeFences).toHaveLength(preCount)
  })

  it('enforces single { intent } envelope, durable publish/rollback single-flight claims, and read-only port rejection', async () => {
    // 1. Bare DurableWriteIntent without { intent } wrapper is rejected by extractClaimedWriteIntent.
    const bareIntent = compileOrchestrationWriteIntent('ORCH_BARE', { inputs: [] })
    expect(extractClaimedWriteIntent(bareIntent)).toBeUndefined()
    expect(extractClaimedWriteIntent({ intent: bareIntent })).toEqual(bareIntent)

    // 2. publishJdeStackSpec & rollbackJdeStackVersion route through durable claims + executeIntent with single-flight protection.
    const publishGate = createDeferred<void>()
    const publishEntered = createDeferred<void>()
    const media = new Map<string, string>()
    media.set(
      `${SAMPLE_SPEC.meta.id}_v1.0.0`,
      JSON.stringify({ ...SAMPLE_SPEC, meta: { ...SAMPLE_SPEC.meta, title: 'Previous' } }),
    )
    const inputMap = (payload: unknown): Record<string, string> => {
      const inputs = (payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
      return Object.fromEntries(inputs.map((entry) => [entry.name, entry.value]))
    }
    const stackListReply = () => {
      const id = media.get('__row_id') ?? ''
      const ver = media.get('__row_ver') ?? ''
      const rowset = id
        ? [
            {
              F55STACKS_KY: id,
              F55STACKS_OBNM: `${id}_v${ver}`,
              F55STACKS_VER: ver,
              F55STACKS_STAT: 'PUBLISHED',
            },
          ]
        : []
      return { ServiceRequest1: { fs_DATABROWSE_F55STACKS: { data: { gridData: { rowset } } } } }
    }
    const storePublished = (byName: Record<string, string>) => {
      const id = byName.STACK_ID ?? ''
      const ver = byName.VERSION ?? ''
      const json = byName.SPEC_JSON ?? ''
      media.set(`${id}_v${ver}`, json)
      media.set(id, json)
      media.set('__row_id', id)
      media.set('__row_ver', ver)
    }
    const applyRollback = (byName: Record<string, string>) => {
      const id = byName.STACK_ID ?? ''
      const ver = byName.TARGET_VERSION ?? ''
      media.set(id, media.get(`${id}_v${ver}`) ?? '')
      media.set('__row_id', id)
      media.set('__row_ver', ver)
    }
    const invokeSpy = vi.fn(async (name: string, payload: unknown) => {
      const byName = inputMap(payload)
      if (name === 'E1STACKS_ORCH_PUBLISH') {
        publishEntered.resolve()
        await publishGate.promise
        storePublished(byName)
        return { jde__status: 'SUCCESS' }
      }
      if (name === 'E1STACKS_ORCH_GETSPEC') {
        return { text: media.get(byName.NAME ?? '') ?? '' }
      }
      if (name === 'E1STACKS_ORCH_ROLLBACK') {
        applyRollback(byName)
        return { jde__status: 'SUCCESS' }
      }
      return name === 'E1STACKS_ORCH_STACKLIST' ? stackListReply() : { jde__status: 'SUCCESS' }
    })
    const client = { invoke: invokeSpy, supportsDispatchBarrier: true as const }
    const env = createMemoryStackRuntimeEnv('r64d0-catalog', { effectMode: 'live' })
    const writeCalls = (name: string) =>
      invokeSpy.mock.calls.filter(([calledName]) => calledName === name)

    const firstPublish = publishJdeStackSpec(client, SAMPLE_SPEC, {
      category: 'Operations',
      role: '*ALL',
      version: '2.0.0',
      environment: 'JDV920',
      env,
      reviewedLiveText: null,
    })
    await publishEntered.promise

    // Concurrent duplicate publish on the same (stackId, version) is blocked fail-closed with 0 extra calls!
    const duplicatePublish = await publishJdeStackSpec(client, SAMPLE_SPEC, {
      category: 'Operations',
      role: '*ALL',
      version: '2.0.0',
      environment: 'JDV920',
      env,
      reviewedLiveText: null,
    })
    expect(duplicatePublish.status).toBe('failure')
    expect(writeCalls('E1STACKS_ORCH_PUBLISH')).toHaveLength(1)

    publishGate.resolve()
    const firstResult = await firstPublish
    expect(firstResult.status).toBe('success')

    const rollbackResult = await rollbackJdeStackVersion(client, {
      stackId: SAMPLE_SPEC.meta.id,
      targetVersion: '1.0.0',
      role: '*ALL',
      environment: 'JDV920',
      reason: 'Revert',
      env,
      reviewedLiveText: JSON.stringify(SAMPLE_SPEC),
    })
    expect(rollbackResult.status).toBe('success')
    expect(writeCalls('E1STACKS_ORCH_PUBLISH')).toHaveLength(1)
    expect(writeCalls('E1STACKS_ORCH_ROLLBACK')).toHaveLength(1)

    // 3. ReadOnlyOrchestrationClient refuses mutating Form Service actions and mutating AIS servlets with 0 calls.
    const rawServiceSpy = vi.fn(async () => ({}))
    const rawClient: EnterpriseOne['client'] = {
      invoke: vi.fn(async () => ({})),
      callAISService: rawServiceSpy,
    }
    const readOnly = toReadOnlyClient(rawClient)
    await expect(
      readOnly.callReadFormService({
        formName: 'P4113_W4113A',
        formServiceAction: 'U' as 'R',
      }),
    ).rejects.toBeInstanceOf(JdeConfigurationError)
    await expect(readOnly.callReadService(MEDIA_OBJECT_ADDTEXT_SERVICE, {})).rejects.toBeInstanceOf(
      JdeConfigurationError,
    )
    await expect(readOnly.callReadService(MEDIA_OBJECT_UPLOAD_SERVICE, {})).rejects.toBeInstanceOf(
      JdeConfigurationError,
    )
    await expect(readOnly.callReadService(REPORT_EXECUTE_SERVICE, {})).rejects.toBeInstanceOf(
      JdeConfigurationError,
    )
    expect(rawServiceSpy).toHaveBeenCalledTimes(0)
  })
})
