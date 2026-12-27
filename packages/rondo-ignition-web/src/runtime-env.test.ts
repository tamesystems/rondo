import { describe, expect, it, vi } from 'vite-plus/test'

import { createIgnitionGatewayCasKv } from './runtime-env.ts'

const fence = { lockName: 'draft', ownerId: 'owner', fenceToken: 'token' }
const stationKey = 'line-1'

function expectedDeleteRevision(input: RequestInfo | URL): string | null {
  const url = new URL(input instanceof Request ? input.url : input, 'https://gateway.test')
  return url.searchParams.get('expectedRevision')
}

describe('Gateway CAS revisions', () => {
  it('uses the server revision to delete malformed rows returned by GET and LIST', async () => {
    const row = { key: 'draft', value: 42, revision: 'srv-rev-99' }
    for (const op of ['GET', 'LIST']) {
      const deletes: { query: string | null; header: string | null }[] = []
      const kv = createIgnitionGatewayCasKv({
        stationKey,
        fetch: async (input, init) => {
          if (init?.method === 'DELETE') {
            deletes.push({
              query: expectedDeleteRevision(input),
              header: new Headers(init.headers).get('X-E1-Expected-Revision'),
            })
            return new Response(null, { status: 204 })
          }
          return Response.json(op === 'GET' ? row : { entries: [row] })
        },
      })
      const entry = op === 'GET' ? await kv.get(row.key) : (await kv.list(''))[0]
      expect(entry?.corruptReason).toContain('not a string')
      expect(entry?.revision).toBe(row.revision)
      expect(await kv.cas(row.key, entry!.revision, null, { fence })).toEqual({
        status: 'committed',
        revision: null,
      })
      expect(deletes).toEqual([{ query: row.revision, header: row.revision }])
    }
  })

  it('marks malformed rows with a type revision only when a server revision is unavailable', async () => {
    for (const revision of [undefined, '', 99]) {
      const kv = createIgnitionGatewayCasKv({
        stationKey,
        fetch: async () => Response.json({ value: 42, revision }),
      })
      expect(await kv.get('draft')).toMatchObject({
        revision: 'gateway:non-string:number',
        corruptReason: expect.stringContaining('not a string'),
      })
    }
  })

  it('generates distinct direct Gateway revisions across fresh clients and requires secure randomness', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }))
    const write = async () => {
      vi.resetModules()
      const runtime = await import('./runtime-env.ts')
      return runtime
        .createIgnitionGatewayCasKv({ stationKey, fetch })
        .cas('draft', null, 'same', { fence })
    }
    const first = await write()
    const second = await write()
    expect(first).toEqual({ status: 'committed', revision: expect.any(String) })
    expect(second).toEqual({ status: 'committed', revision: expect.any(String) })
    expect(second).not.toEqual(first)
    vi.stubGlobal('crypto', undefined)
    try {
      const kv = createIgnitionGatewayCasKv({ stationKey, fetch })
      expect(await kv.cas('draft', null, 'same', { fence })).toMatchObject({
        status: 'ambiguous',
        message: expect.stringContaining('Web Crypto'),
      })
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('preserves journal revisions and rejects stale ifMatch across fresh Gateway client realms', async () => {
    let row: { value: string; revision: string } | null = null
    const gateway: typeof fetch = async (input, init) => {
      const deleting = init?.method === 'DELETE'
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        value: string
        nextRevision: string
        expectedRevision: string | undefined
      }
      const expected = deleting ? expectedDeleteRevision(input) : (body.expectedRevision ?? null)
      if (expected !== (row?.revision ?? null)) {
        return Response.json({ error: 'REVISION_CONFLICT' }, { status: 409 })
      }
      row = deleting ? null : { value: body.value, revision: body.nextRevision }
      return Response.json(row)
    }
    const open = async () => {
      vi.resetModules()
      const realm = await import('@tamesystems/durable-effects')
      const runtime = await import('./runtime-env.ts')
      const kv = runtime.createIgnitionGatewayCasKv({ stationKey, fetch: gateway })
      const writes = vi.spyOn(kv, 'cas')
      const data = realm.createJournalDataStore(kv, { withWriteLock: (_, work) => work(fence) })
      return { data, writes, conflict: realm.AttemptConflictError }
    }

    const first = await open()
    const created = await first.data.putData('draft', { step: 1 }, { ifMatch: null })
    expect(row).toEqual({ value: '{"step":1}', revision: created.revision })
    await first.data.deleteData('draft', { ifMatch: created.revision })
    expect(row).toBeNull()
    const second = await open()
    const recreated = await second.data.putData('draft', { step: 1 }, { ifMatch: null })
    expect(recreated.revision).not.toBe(created.revision)
    await expect(
      first.data.putData('draft', { step: 2 }, { ifMatch: created.revision }),
    ).rejects.toBeInstanceOf(first.conflict)
    expect(row).toEqual({ value: '{"step":1}', revision: recreated.revision })
    expect(first.writes.mock.calls[0]?.[3]?.revision).toBe(created.revision)
    expect(second.writes.mock.calls[0]?.[3]?.revision).toBe(recreated.revision)
  })

  it('Round 4 P0-1: threads X-E1-Connection-Profile and X-E1-Perspective-Token into trust, lock, and checkpoint requests', async () => {
    const seen: Array<{
      readonly url: string
      readonly profile: string | null
      readonly token: string | null
    }> = []
    const fetchSpy: typeof fetch = async (input, init) => {
      let url = ''
      if (typeof input === 'string') {
        url = input
      } else if (input instanceof URL) {
        url = input.toString()
      } else {
        url = input.url
      }
      const headers = new Headers(init?.headers)
      seen.push({
        url,
        profile: headers.get('X-E1-Connection-Profile'),
        token: headers.get('X-E1-Perspective-Token'),
      })
      if (url.includes('/trust')) {
        return new Response(null, { status: 404 })
      }
      if (url.includes('/locks/')) {
        return Response.json({
          ownerId: 'own-1',
          fenceToken: 'ft-1',
          expiresAtMs: Date.now() + 60_000,
        })
      }
      return Response.json({ value: null, revision: null })
    }
    const runtime = await import('./runtime-env.ts')
    await runtime.loadIgnitionTrustConfig({
      stationKey: 'line-01',
      connectionProfile: 'prod-ais',
      perspectiveSessionToken: () => 'persp-tok-xyz',
      fetch: fetchSpy,
    })
    const env = runtime.createIgnitionRuntimeEnv({
      stationKey: 'line-01',
      connectionProfile: 'prod-ais',
      perspectiveSessionToken: () => 'persp-tok-xyz',
      fetch: fetchSpy,
    })
    await env.locks()?.request('op-lock', { ifAvailable: true }, async () => 'ok')
    expect(seen.length).toBeGreaterThanOrEqual(2)
    for (const call of seen) {
      expect(call.profile).toBe('prod-ais')
      expect(call.token).toBe('persp-tok-xyz')
    }
  })
})
