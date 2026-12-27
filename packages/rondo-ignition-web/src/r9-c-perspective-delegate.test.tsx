// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import type { TagWriteResult } from '@tamesystems/rondo-stacks/core'

import {
  E1StackPlayerBridge,
  E1StackPlayerPerspectiveMeta,
  type E1StackPlayerProps,
  type PerspectiveComponentProps,
  type PerspectiveComponentStore,
  type PerspectiveComponentStoreDelegate,
} from './index.ts'

// R9 backlog item 9 (M1): Perspective Gateway results (`onTagWriteResult` /
// `onTagWriteRejected`) arrive on the client `ComponentStoreDelegate.handleEvent`, which the
// meta creates via `createDelegate(component)`. They must resolve the bridge's pending tag write.

interface PerspectiveClientTestGlobal {
  PerspectiveClient?: {
    readonly ComponentRegistry?: {
      register(meta: E1StackPlayerPerspectiveMeta): void
    }
    readonly ComponentStoreDelegate?: new (
      component: PerspectiveComponentStore,
    ) => PerspectiveComponentStoreDelegate
  }
}

class StubPerspectiveComponentStoreDelegate implements PerspectiveComponentStoreDelegate {
  constructor(_component: PerspectiveComponentStore) {}

  fireEvent(_eventName: string, _eventObject: Readonly<Record<string, unknown>>): void {}

  handleEvent(_eventName: string, _eventObject: Readonly<Record<string, unknown>>): void {}
}

function perspectiveClientTestGlobal(): PerspectiveClientTestGlobal {
  return globalThis as unknown as PerspectiveClientTestGlobal
}

beforeEach(() => {
  perspectiveClientTestGlobal().PerspectiveClient = {
    ComponentStoreDelegate: StubPerspectiveComponentStoreDelegate,
  }
})

beforeAll(() => {
  const desc = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'insertRule')
  const originalInsertRule = desc?.value as
    | ((this: CSSStyleSheet, rule: string, index?: number) => number)
    | undefined
  CSSStyleSheet.prototype.insertRule = function patchedInsertRule(
    rule: string,
    index?: number,
  ): number {
    try {
      return originalInsertRule ? originalInsertRule.call(this, rule, index) : 0
    } catch {
      return 0
    }
  }
})

afterEach(() => {
  delete perspectiveClientTestGlobal().PerspectiveClient
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

interface SentEvent {
  readonly eventName: string
  readonly eventObject: Readonly<Record<string, unknown>>
}

function mountBridge(extraProps?: Partial<E1StackPlayerProps>): {
  readonly bridge: E1StackPlayerBridge
  readonly delegate: PerspectiveComponentStoreDelegate
  readonly sent: SentEvent[]
  readonly unmount: () => void
} {
  const meta = new E1StackPlayerPerspectiveMeta()
  const store: { delegate?: PerspectiveComponentStoreDelegate } = {}
  const delegate = meta.createDelegate(store as PerspectiveComponentStore)
  store.delegate = delegate
  const sent: SentEvent[] = []
  const fireSpy = vi.spyOn(delegate, 'fireEvent').mockImplementation((eventName, eventObject) => {
    sent.push({ eventName, eventObject })
  })
  const View = meta.getViewComponent() as unknown as new (
    props: PerspectiveComponentProps<E1StackPlayerProps>,
  ) => E1StackPlayerBridge
  const bridge = new View({
    props: {
      mode: 'baked',
      fetch: async (input) => {
        const url = input instanceof Request ? input.url : String(input)
        if (url.includes('/stations/') && url.endsWith('/fence')) {
          return new Response(
            JSON.stringify({
              stationKey: extraProps?.stationKey ?? 'hmi-station',
              sessionId: 'sess-1',
              generation: 1,
              updatedAtMs: 1,
            }),
            { status: 200 },
          )
        }
        return new Response('', { status: 404 })
      },
      ...extraProps,
    },
    emit: () => ({}),
    store,
  })
  const container = document.createElement('div')
  document.body.appendChild(container)
  const host = document.createElement('div')
  container.appendChild(host)
  const vnode = bridge.render() as unknown as {
    readonly props: { readonly ref: { current: HTMLDivElement | null } }
  }
  vnode.props.ref.current = host
  bridge.componentDidMount()
  delegate.handleEvent('onSessionIdentity', {
    perspectiveSessionToken: 'persp-session-tok-1',
    userId: 'HMI_OP',
  })
  return {
    bridge,
    delegate,
    sent,
    unmount: () => {
      bridge.componentWillUnmount()
      container.remove()
      fireSpy.mockRestore()
    },
  }
}

function requestIdOf(sent: readonly SentEvent[]): string {
  const write = sent[0]
  expect(write?.eventName).toBe('writeTag')
  const requestId = write?.eventObject['requestId']
  expect(typeof requestId).toBe('string')
  return typeof requestId === 'string' ? requestId : ''
}

describe('R9-C Perspective client ComponentStoreDelegate tag write results', () => {
  it('refuses delegate creation when the Perspective ComponentStoreDelegate global is unavailable', () => {
    delete perspectiveClientTestGlobal().PerspectiveClient
    const meta = new E1StackPlayerPerspectiveMeta()
    expect(() => meta.createDelegate({})).toThrow(
      'Perspective client ComponentStoreDelegate is unavailable; E1 Stack Player cannot send or confirm tag writes.',
    )
  })

  it('refuses tag writes with that explanation when the component has no store delegate', async () => {
    delete perspectiveClientTestGlobal().PerspectiveClient
    const meta = new E1StackPlayerPerspectiveMeta()
    const View = meta.getViewComponent() as unknown as new (
      props: PerspectiveComponentProps<E1StackPlayerProps>,
    ) => E1StackPlayerBridge
    const bridge = new View({
      props: {
        mode: 'baked',
        fetch: async () => new Response('', { status: 404 }),
      },
      emit: () => ({}),
      store: {},
    })
    try {
      await expect(bridge.writeTag('completeAck', true)).resolves.toEqual({
        status: 'rejected',
        message:
          'Perspective client ComponentStoreDelegate is unavailable; E1 Stack Player cannot send or confirm tag writes.',
      })
    } finally {
      bridge.componentWillUnmount()
    }
  })

  it('reports a matching Gateway onTagWriteResult as confirmed', async () => {
    const mounted = mountBridge()
    try {
      const pending = mounted.bridge.writeTag('completeAck', true)
      await vi.waitFor(() => expect(mounted.sent.length).toBeGreaterThan(0))
      const requestId = requestIdOf(mounted.sent)
      expect(mounted.sent[0]?.eventObject['tagKey']).toBe('completeAck')
      expect(mounted.sent[0]?.eventObject['stationFenceGeneration']).toBe(1)
      mounted.delegate.handleEvent('onTagWriteResult', {
        requestId,
        tagKey: 'completeAck',
        ok: true,
      })
      await expect(pending).resolves.toEqual({ status: 'confirmed' })
    } finally {
      mounted.unmount()
    }
  })

  it('reports Gateway onTagWriteRejected as rejected with the Gateway reason', async () => {
    const mounted = mountBridge()
    try {
      const pending = mounted.bridge.writeTag('completeAck', true)
      await vi.waitFor(() => expect(mounted.sent.length).toBeGreaterThan(0))
      const requestId = requestIdOf(mounted.sent)
      mounted.delegate.handleEvent('onTagWriteRejected', {
        requestId,
        tagKey: 'completeAck',
        ok: false,
        reason: 'Tag is read-only.',
      })
      await expect(pending).resolves.toEqual({
        status: 'rejected',
        message: 'Tag is read-only.',
      })
    } finally {
      mounted.unmount()
    }
  })

  it('ignores mismatched requestIds and reports uncertain when the timeout elapses', async () => {
    const mounted = mountBridge()
    vi.useFakeTimers()
    try {
      const pending = mounted.bridge.writeTag('completeAck', true)
      await vi.advanceTimersByTimeAsync(0)
      requestIdOf(mounted.sent)
      let settled: TagWriteResult | undefined
      void pending.then((result) => {
        settled = result
      })
      mounted.delegate.handleEvent('onTagWriteResult', {
        requestId: 'different-request',
        tagKey: 'completeAck',
        ok: true,
      })
      await Promise.resolve()
      expect(settled).toBeUndefined()
      await vi.advanceTimersByTimeAsync(15_000)
      await expect(pending).resolves.toMatchObject({ status: 'uncertain' })
    } finally {
      mounted.unmount()
    }
  })

  it('Round 10 P1-6: delayed STALE_FENCE_TOKEN rejection from a prior station does not clear a replacement station fence with the same generation', async () => {
    let stationBFenceCalls = 0
    const mounted = mountBridge({
      stationKey: 'line-01',
      fetch: async (input) => {
        const url = input instanceof Request ? input.url : String(input)
        if (url.includes('/stations/line-02/fence')) {
          stationBFenceCalls += 1
          return new Response(
            JSON.stringify({
              stationKey: 'line-02',
              sessionId: 'sess-1',
              generation: 1,
              updatedAtMs: Date.now(),
            }),
            { status: 200 },
          )
        }
        if (url.includes('/stations/line-01/fence')) {
          return new Response(
            JSON.stringify({
              stationKey: 'line-01',
              sessionId: 'sess-1',
              generation: 1,
              updatedAtMs: Date.now(),
            }),
            { status: 200 },
          )
        }
        return new Response('', { status: 404 })
      },
    })
    try {
      const pendingA = mounted.bridge.writeTag('completeAck', true)
      await vi.waitFor(() => expect(mounted.sent.length).toBe(1))
      const reqIdA = requestIdOf(mounted.sent)

      // Switch station to line-02 (which also allocates station-local generation 1)
      ;(mounted.bridge.props.props as { stationKey: string }).stationKey = 'line-02'
      mounted.bridge.componentDidUpdate()
      const pendingB1 = mounted.bridge.writeTag('completeAck', true)
      await vi.waitFor(() => expect(mounted.sent.length).toBe(2))
      const reqIdB1 = mounted.sent[1]?.eventObject['requestId'] as string
      mounted.delegate.handleEvent('onTagWriteResult', {
        requestId: reqIdB1,
        tagKey: 'completeAck',
        ok: true,
      })
      await expect(pendingB1).resolves.toEqual({ status: 'confirmed' })
      const callsBeforeDelayedReject = stationBFenceCalls

      // Delayed stale-fence rejection arrives for station A's earlier write (also generation 1)
      mounted.delegate.handleEvent('onTagWriteRejected', {
        requestId: reqIdA,
        tagKey: 'completeAck',
        ok: false,
        reason: 'STALE_FENCE_TOKEN: station fence superseded',
      })
      await expect(pendingA).resolves.toMatchObject({ status: 'rejected' })

      // A subsequent write on line-02 must STILL reuse its cached generation (no re-acquire!).
      const pendingB2 = mounted.bridge.writeTag('completeAck', true)
      await vi.waitFor(() => expect(mounted.sent.length).toBe(3))
      const reqIdB2 = mounted.sent[2]?.eventObject['requestId'] as string
      mounted.delegate.handleEvent('onTagWriteResult', {
        requestId: reqIdB2,
        tagKey: 'completeAck',
        ok: true,
      })
      await expect(pendingB2).resolves.toEqual({ status: 'confirmed' })
      expect(stationBFenceCalls).toBe(callsBeforeDelayedReject)
    } finally {
      mounted.unmount()
    }
  })

  it('Round 11 & 12 P1-6: switching stationKey during in-flight fence acquisition rejects the stale write and never publishes old generation to replacement station', async () => {
    let releaseStationAFence: (() => void) | undefined
    const acquiredGenerations: number[] = []
    const mounted = mountBridge({
      stationKey: 'line-01',
      onStationFenceAcquired: (gen) => {
        acquiredGenerations.push(gen)
      },
      fetch: async (input) => {
        const url = input instanceof Request ? input.url : String(input)
        if (url.includes('/stations/line-01/fence')) {
          await new Promise<void>((resolve) => {
            releaseStationAFence = resolve
          })
          return new Response(
            JSON.stringify({
              stationKey: 'line-01',
              sessionId: 'sess-1',
              generation: 99,
              updatedAtMs: Date.now(),
            }),
            { status: 200 },
          )
        }
        if (url.includes('/stations/line-02/fence')) {
          return new Response(
            JSON.stringify({
              stationKey: 'line-02',
              sessionId: 'sess-1',
              generation: 2,
              updatedAtMs: Date.now(),
            }),
            { status: 200 },
          )
        }
        return new Response('', { status: 404 })
      },
    })
    try {
      // Start tag write on line-01 (pauses inside fence acquisition)
      const staleWrite = mounted.bridge.writeTag('completeAck', true)
      await vi.waitFor(() => expect(releaseStationAFence).toBeDefined())

      // Switch station to line-02 while line-01 fence acquisition is still in flight
      ;(mounted.bridge.props.props as { stationKey: string }).stationKey = 'line-02'
      mounted.bridge.componentDidUpdate()
      await vi.waitFor(() => expect(acquiredGenerations).toContain(2))

      // Resolve line-01 fence acquisition late — MUST reject and MUST NOT publish 99 to onStationFenceAcquired
      releaseStationAFence?.()
      await expect(staleWrite).resolves.toMatchObject({
        status: 'rejected',
        message: expect.stringMatching(/station or perspective session changed/i),
      })
      expect(acquiredGenerations).not.toContain(99)

      // Write on line-02 uses generation 2 (never overwritten by stale 99 from line-01)
      const freshWrite = mounted.bridge.writeTag('completeAck', true)
      await vi.waitFor(() => expect(mounted.sent.length).toBe(1))
      expect(mounted.sent[0]?.eventObject['stationFenceGeneration']).toBe(2)
      mounted.delegate.handleEvent('onTagWriteResult', {
        requestId: mounted.sent[0]?.eventObject['requestId'] as string,
        tagKey: 'completeAck',
        ok: true,
      })
      await expect(freshWrite).resolves.toEqual({ status: 'confirmed' })
    } finally {
      mounted.unmount()
    }
  })

  it('Round 13 P1-6: reused enterpriseOne override across station switch never publishes stale acquisition generation', async () => {
    let releaseFirstAcquire: (() => void) | undefined
    let acquireCalls = 0
    let currentGen: number | undefined
    const acquiredGenerations: number[] = []
    const sharedOverride = {
      connectionProfile: 'default',
      stationKey: 'line-01',
      targetIdentity: 'ignition:/data/e1-stacks|default|shared',
      user: { userId: 'OP1', environment: 'JDV920', role: 'SHOP_FLOOR' },
      client: {
        invoke: async () => ({}),
      },
      setUser: () => undefined,
      authenticateSession: async () => ({
        userId: 'OP1',
        environment: 'JDV920',
        role: 'SHOP_FLOOR',
      }),
      checkHealth: async () => ({
        ok: true,
        connectionProfile: 'default',
        aisReachable: true,
        sqliteReady: true,
      }),
      getStationFenceGeneration: () => currentGen,
      setStationFenceGeneration: (gen: number | undefined) => {
        currentGen = gen
      },
      acquireStationFence: async () => {
        acquireCalls += 1
        if (acquireCalls === 1) {
          await new Promise<void>((resolve) => {
            releaseFirstAcquire = resolve
          })
          return { stationKey: 'line-01', sessionId: 'sess-1', generation: 88, updatedAtMs: 1 }
        }
        currentGen = 3
        return { stationKey: 'line-02', sessionId: 'sess-1', generation: 3, updatedAtMs: 2 }
      },
    }
    const mounted = mountBridge({
      stationKey: 'line-01',
      enterpriseOne: sharedOverride,
      onStationFenceAcquired: (gen) => {
        acquiredGenerations.push(gen)
      },
    })
    try {
      const staleWrite = mounted.bridge.writeTag('completeAck', true)
      await vi.waitFor(() => expect(releaseFirstAcquire).toBeDefined())

      // Switch station A -> B -> A while reusing the exact same enterpriseOne override object
      ;(mounted.bridge.props.props as { stationKey: string }).stationKey = 'line-02'
      mounted.bridge.componentDidUpdate()
      await vi.waitFor(() => expect(acquiredGenerations).toContain(3))
      ;(mounted.bridge.props.props as { stationKey: string }).stationKey = 'line-01'
      mounted.bridge.componentDidUpdate()

      // Late completion of the FIRST line-01 acquire (gen 88) MUST NOT publish 88 even after A -> B -> A!
      releaseFirstAcquire?.()
      await expect(staleWrite).resolves.toMatchObject({
        status: 'rejected',
        message: expect.stringMatching(/station or perspective session changed/i),
      })
      expect(acquiredGenerations).not.toContain(88)
    } finally {
      mounted.unmount()
    }
  })
})
