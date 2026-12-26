import { describe, expect, it, vi } from 'vite-plus/test'

import { isTagReadingStale, normalizeTagQuality } from '@tamesystems/rondo-stacks/core'

import { E1StackPlayerPerspectiveMeta } from './E1StackPlayerBridge.ts'
import { createIgnitionRuntimeEnv, createPerspectiveTagBridge } from './runtime-env.ts'

function requestUrlString(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    return input
  }
  return input instanceof URL ? input.toString() : input.url
}

function handleMockCheckpointRequest(
  store: Map<string, { value: string; revision: string }>,
  url: string,
  method: string,
  rawBody: string,
): Response {
  const keyPart = url.split('/checkpoints/line-1/')[1]?.split('?')[0] ?? ''
  const key = decodeURIComponent(keyPart)
  if (method === 'GET') {
    const entry = store.get(key)
    return entry
      ? new Response(JSON.stringify(entry), { status: 200 })
      : new Response('{}', { status: 404 })
  }
  if (method === 'PUT') {
    const body = JSON.parse(rawBody) as {
      value: string
      nextRevision?: string
      expectedRevision?: string
    }
    expect(body.nextRevision).toBeTruthy()
    const existing = store.get(key)
    if (existing !== undefined) {
      expect(body.expectedRevision).toBe(existing.revision)
    }
    store.set(key, { value: body.value, revision: body.nextRevision ?? '' })
    return new Response(JSON.stringify({ ok: true, revision: body.nextRevision }), { status: 200 })
  }
  if (method === 'DELETE') {
    const expected = new URL(url, 'https://gw.local').searchParams.get('expectedRevision')
    const existing = store.get(key)
    expect(expected).toBe(existing?.revision)
    store.delete(key)
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }
  return new Response('{}', { status: 404 })
}

describe('Wave GC-6 Ignition 8.3 HMI readiness (GC-6.3)', () => {
  it('enforces exact-192 OPC-UA quality and rejects unsafe Ignition Good subcodes and stale timestamps', () => {
    const bridge = createPerspectiveTagBridge()
    bridge.syncInputs({
      exactGood: { value: 42.5, quality: 192, timestamp: 1000 },
      writePending: { value: 42.5, quality: 2, timestamp: 1000 },
      provisional: { value: 42.5, quality: 200, timestamp: 1000 },
      initial: { value: 42.5, quality: 201, timestamp: 1000 },
      overload: { value: 42.5, quality: 202, timestamp: 1000 },
      localOverride: { value: 42.5, quality: 'Good_LocalOverride', timestamp: 1000 },
    })

    const snap = bridge.getSnapshot()
    expect(snap['exactGood']?.quality).toBe('good')
    expect(snap['writePending']?.quality).toBe('uncertain')
    expect(snap['provisional']?.quality).toBe('uncertain')
    expect(snap['initial']?.quality).toBe('uncertain')
    expect(snap['overload']?.quality).toBe('uncertain')
    expect(snap['localOverride']?.quality).toBe('uncertain')

    expect(normalizeTagQuality('Good')).toBe('good')
    expect(normalizeTagQuality(192)).toBe('good')
    expect(isTagReadingStale(snap['exactGood'], 500, 1400)).toBe(false)
    expect(isTagReadingStale(snap['exactGood'], 500, 1600)).toBe(true)
    expect(isTagReadingStale({ value: 1, quality: 'good' }, 500, 1600)).toBe(true)
  })

  it('sends nextRevision and expectedRevision through createGatewayCheckpointStorage', async () => {
    const store = new Map<string, { value: string; revision: string }>()
    const seenMethods: string[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      seenMethods.push(method)
      const bodyStr = typeof init?.body === 'string' ? init.body : '{}'
      return handleMockCheckpointRequest(store, requestUrlString(input), method, bodyStr)
    })

    const env = createIgnitionRuntimeEnv({
      stationKey: 'line-1',
      fetch: fetchMock as unknown as typeof fetch,
    })
    const storage = env.storage()!
    await storage.setItem('scope-a', JSON.stringify({ step: 1 }))
    expect(await storage.getItem('scope-a')).toBe(JSON.stringify({ step: 1 }))
    await storage.setItem('scope-a', JSON.stringify({ step: 2 }))
    await storage.removeItem('scope-a')
    expect(await storage.getItem('scope-a')).toBeNull()
    expect(seenMethods).toContain('PUT')
    expect(seenMethods).toContain('DELETE')
  })

  it('forwards Perspective user and roles through E1StackPlayerPerspectiveMeta.getPropsReducer', () => {
    const meta = new E1StackPlayerPerspectiveMeta()
    const props = meta.getPropsReducer({
      read(path?: string) {
        if (path === 'mode') {
          return 'catalog'
        }
        if (path === 'user') {
          return { userId: 'OP_LINE1', environment: 'JPD920', role: 'MES_OP' }
        }
        if (path === 'roles') {
          return ['MES_OP', 'QA_LEAD']
        }
        return undefined
      },
      readString(_path: string, fallback = '') {
        return fallback
      },
    })
    expect(props.mode).toBe('catalog')
    expect(props.user).toEqual({ userId: 'OP_LINE1', environment: 'JPD920', role: 'MES_OP' })
    expect(props.roles).toEqual(['MES_OP', 'QA_LEAD'])
  })
})
