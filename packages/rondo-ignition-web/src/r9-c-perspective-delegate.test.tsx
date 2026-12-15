// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'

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
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

interface SentEvent {
  readonly eventName: string
  readonly eventObject: Readonly<Record<string, unknown>>
}

function mountBridge(): {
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
      fetch: async () => new Response('', { status: 404 }),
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
  it('reports a matching Gateway onTagWriteResult as confirmed', async () => {
    const mounted = mountBridge()
    try {
      const pending = mounted.bridge.writeTag('completeAck', true)
      const requestId = requestIdOf(mounted.sent)
      expect(mounted.sent[0]?.eventObject['tagKey']).toBe('completeAck')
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
})
