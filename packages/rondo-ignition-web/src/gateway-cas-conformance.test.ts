import { runDurableEffect, type CasKv } from '@tamesystems/durable-effects'
import {
  runCasKvConformance,
  runJournalStoreConformance,
} from '@tamesystems/durable-effects/testing'
import { createIgnitionGatewayClient } from '@tamesystems/rondo-host'
import {
  compileOrchestrationWriteIntent,
  executeIntent,
  toReadOnlyClient,
} from '@tamesystems/rondo-stacks/core'
import { describe, expect, it } from 'vite-plus/test'

import { createIgnitionGatewayCasKv, createIgnitionRuntimeEnv } from './runtime-env.ts'

// Faithful TypeScript mirror of `CheckpointStore.java` + `E1StacksRouteCore.java` enforcing:
// - Strict server-side revision CAS on PUT/DELETE (no unfenced fallback)
// - Native prefix listing without secondary index keys or lock acquisition
// - Operation-bound fences `(stationKey, scopeKey, attemptId, revision)`
// - Atomic durable AIS dispatch admission (rejecting missing/mismatched pending checkpoint or duplicates)

interface GatewayLockRow {
  readonly ownerId: string
  readonly fenceToken: string
  scopeKey: string
  attemptId: string
  checkpointRevision: string
}

interface GatewayCheckpointRow {
  readonly key: string
  readonly value: string
  readonly revision: string
}

interface GatewayDispatchRow {
  readonly scopeKey: string
  readonly attemptId: string
  readonly revision: string
  readonly status: string
}

interface GatewaySimState {
  readonly checkpoints: Map<string, GatewayCheckpointRow>
  readonly locks: Map<string, GatewayLockRow>
  readonly dispatches: Map<string, GatewayDispatchRow>
  lockSeq: number
  lockRequests: number
  aisInvokes: number
}

interface ParsedFenceParams {
  readonly lockName: string
  readonly ownerId: string
  readonly fenceToken: string
  readonly scopeKey: string
  readonly attemptId: string
  readonly revision: string
}

function cpKey(station: string, key: string): string {
  return `${station}::${key}`
}

function lockKey(station: string, name: string): string {
  return `${station}::${name}`
}

function dispKey(station: string, scope: string, attemptId: string): string {
  return `${station}::${scope}::${attemptId}`
}

function compareKeys(a: string, b: string): number {
  if (a < b) {
    return -1
  }
  return a > b ? 1 : 0
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

function urlOf(input: RequestInfo | URL): URL {
  if (typeof input === 'string') {
    return new URL(input, 'http://localhost')
  }
  return input instanceof URL ? input : new URL(input.url, 'http://localhost')
}

function bodyObjOf(body: BodyInit | null | undefined): Record<string, unknown> {
  if (typeof body !== 'string' || body.trim() === '') {
    return {}
  }
  return JSON.parse(body) as Record<string, unknown>
}

function strField(obj: Record<string, unknown>, key: string): string {
  const val = obj[key]
  return typeof val === 'string' ? val.trim() : ''
}

function readHeaderOrBody(
  body: Record<string, unknown>,
  headers: Headers,
  bodyKey: string,
  headerKey: string,
): string {
  return strField(body, bodyKey) || (headers.get(headerKey) ?? '')
}

function parseFenceParams(headers: Headers, body: Record<string, unknown>): ParsedFenceParams {
  return {
    lockName: readHeaderOrBody(body, headers, 'lockName', 'X-E1-Lock-Name'),
    ownerId: readHeaderOrBody(body, headers, 'lockOwnerId', 'X-E1-Lock-Owner'),
    fenceToken: readHeaderOrBody(body, headers, 'lockFenceToken', 'X-E1-Lock-Fence'),
    scopeKey: readHeaderOrBody(body, headers, 'scopeKey', 'X-E1-Scope-Key'),
    attemptId: readHeaderOrBody(body, headers, 'attemptId', 'X-E1-Attempt-Id'),
    revision: readHeaderOrBody(body, headers, 'revision', 'X-E1-Revision'),
  }
}

function bindingMatches(bound: string, actual: string): boolean {
  return bound === '' || actual === '' || bound === actual
}

function validateActiveLock(
  state: GatewaySimState,
  station: string,
  fence: ParsedFenceParams,
  scopeKey: string,
  attemptId: string,
  revision: string,
): GatewayLockRow | null {
  const row = state.locks.get(lockKey(station, fence.lockName))
  if (row === undefined || row.ownerId !== fence.ownerId || row.fenceToken !== fence.fenceToken) {
    return null
  }
  const boundOk =
    bindingMatches(row.scopeKey, scopeKey) &&
    bindingMatches(row.attemptId, attemptId) &&
    bindingMatches(row.checkpointRevision, revision)
  return boundOk ? row : null
}

function handleLockAcquire(
  state: GatewaySimState,
  key: string,
  name: string,
  body: Record<string, unknown>,
): Response {
  state.lockRequests += 1
  if (state.locks.has(key)) {
    return jsonRes({ error: 'LOCKED' }, 409)
  }
  state.lockSeq += 1
  const nonce = strField(body, 'clientNonce') || strField(body, 'ownerId') || 'anon'
  const ownerId = `sess-1::${nonce}`
  const fenceToken = `ft-sim-${state.lockSeq}`
  const scopeKey = strField(body, 'scopeKey')
  const attemptId = strField(body, 'attemptId')
  const revision = strField(body, 'revision')
  state.locks.set(key, { ownerId, fenceToken, scopeKey, attemptId, checkpointRevision: revision })
  return jsonRes({
    acquired: true,
    lockName: name,
    ownerId,
    fenceToken,
    ...(scopeKey !== '' ? { scopeKey } : {}),
    ...(attemptId !== '' ? { attemptId } : {}),
    ...(revision !== '' ? { revision } : {}),
  })
}

function handleLockRelease(state: GatewaySimState, key: string, url: URL): Response {
  const existing = state.locks.get(key)
  const owner = url.searchParams.get('ownerId') ?? ''
  const fence = url.searchParams.get('fenceToken') ?? ''
  if (existing !== undefined && existing.ownerId === owner && existing.fenceToken === fence) {
    state.locks.delete(key)
  }
  return jsonRes({ released: true })
}

function handleLockRoute(
  state: GatewaySimState,
  url: URL,
  method: string,
  body: Record<string, unknown>,
): Response {
  const match = /^\/data\/e1-stacks\/locks\/([^/]+)\/([^/]+)(\/renew)?$/.exec(url.pathname)
  if (match === null) {
    return new Response('not found', { status: 404 })
  }
  const name = decodeURIComponent(match[2]!)
  const key = lockKey(decodeURIComponent(match[1]!), name)
  if (method === 'POST' && match[3] === '/renew') {
    const existing = state.locks.get(key)
    const ok =
      existing !== undefined &&
      existing.ownerId === strField(body, 'ownerId') &&
      existing.fenceToken === strField(body, 'fenceToken')
    return ok ? jsonRes({ renewed: true }) : jsonRes({ error: 'LOCK_LOST' }, 409)
  }
  if (method === 'POST') {
    return handleLockAcquire(state, key, name, body)
  }
  return method === 'DELETE'
    ? handleLockRelease(state, key, url)
    : new Response('method not allowed', { status: 405 })
}

function handleCheckpointList(state: GatewaySimState, station: string, prefix: string): Response {
  const stationPrefix = `${station}::`
  const entries = Array.from(state.checkpoints.entries())
    .filter(([k, row]) => k.startsWith(stationPrefix) && row.key.startsWith(prefix))
    .map(([, row]) => ({ key: row.key, value: row.value, revision: row.revision }))
    .sort((a, b) => compareKeys(a.key, b.key))
  return jsonRes({ entries, dispatches: [] })
}

function handleCheckpointPut(
  state: GatewaySimState,
  fullKey: string,
  key: string,
  lock: GatewayLockRow,
  headers: Headers,
  body: Record<string, unknown>,
): Response {
  const value = strField(body, 'value')
  const expectedRev = readHeaderOrBody(body, headers, 'expectedRevision', 'X-E1-Expected-Revision')
  const nextRev = readHeaderOrBody(body, headers, 'nextRevision', 'X-E1-Revision')
  const existing = state.checkpoints.get(fullKey)
  const expectedMatches =
    expectedRev === '' ? existing === undefined : existing?.revision === expectedRev
  if (!expectedMatches) {
    return jsonRes({ error: 'REVISION_CONFLICT' }, 409)
  }
  state.checkpoints.set(fullKey, { key, value, revision: nextRev })
  if (lock.scopeKey === '') {
    lock.scopeKey = key
  }
  return jsonRes({ ok: true, revision: nextRev })
}

function handleCheckpointDelete(
  state: GatewaySimState,
  fullKey: string,
  url: URL,
  headers: Headers,
): Response {
  const expectedRev =
    url.searchParams.get('expectedRevision') ?? headers.get('X-E1-Expected-Revision') ?? ''
  const existing = state.checkpoints.get(fullKey)
  if (existing === undefined || existing.revision !== expectedRev) {
    return jsonRes({ error: 'REVISION_CONFLICT' }, 409)
  }
  state.checkpoints.delete(fullKey)
  return jsonRes({ ok: true })
}

function handleCheckpointRoute(
  state: GatewaySimState,
  url: URL,
  method: string,
  headers: Headers,
  body: Record<string, unknown>,
): Response {
  const rest = url.pathname.slice('/data/e1-stacks/checkpoints/'.length)
  const slash = rest.indexOf('/')
  if (method === 'GET' && slash < 0) {
    return handleCheckpointList(
      state,
      decodeURIComponent(rest),
      url.searchParams.get('prefix') ?? '',
    )
  }
  const station = decodeURIComponent(rest.slice(0, slash))
  const key = decodeURIComponent(rest.slice(slash + 1))
  const fullKey = cpKey(station, key)
  if (method === 'GET') {
    const found = state.checkpoints.get(fullKey)
    return found === undefined
      ? jsonRes({ error: 'NOT_FOUND' }, 404)
      : jsonRes({ key: found.key, value: found.value, revision: found.revision })
  }
  const fence = parseFenceParams(headers, body)
  const lock = validateActiveLock(state, station, fence, key, fence.attemptId, '')
  if (lock === null) {
    return jsonRes({ error: 'LOCK_LOST' }, 409)
  }
  if (method === 'PUT') {
    return handleCheckpointPut(state, fullKey, key, lock, headers, body)
  }
  return method === 'DELETE'
    ? handleCheckpointDelete(state, fullKey, url, headers)
    : new Response('method not allowed', { status: 405 })
}

function hasAnyFenceField(fence: ParsedFenceParams): boolean {
  return [
    fence.lockName,
    fence.ownerId,
    fence.fenceToken,
    fence.scopeKey,
    fence.attemptId,
    fence.revision,
  ].some((v) => v !== '')
}

function hasCompleteOperationFence(station: string, fence: ParsedFenceParams): boolean {
  return [
    station,
    fence.lockName,
    fence.ownerId,
    fence.fenceToken,
    fence.scopeKey,
    fence.attemptId,
    fence.revision,
  ].every((v) => v !== '')
}

function handleInvokeRoute(
  state: GatewaySimState,
  headers: Headers,
  body: Record<string, unknown>,
): Response {
  const station = readHeaderOrBody(body, headers, 'stationKey', 'X-E1-Station-Key')
  const mode = strField(body, 'mode')
  const fence = parseFenceParams(headers, body)
  if (mode === 'read' && !hasAnyFenceField(fence)) {
    state.aisInvokes += 1
    return jsonRes({ jde__status: 'SUCCESS', read: true })
  }
  if (!hasCompleteOperationFence(station, fence)) {
    return jsonRes({ error: 'LOCK_LOST' }, 409)
  }
  const lock = validateActiveLock(
    state,
    station,
    fence,
    fence.scopeKey,
    fence.attemptId,
    fence.revision,
  )
  if (lock === null) {
    return jsonRes({ error: 'LOCK_LOST' }, 409)
  }
  const existing = state.checkpoints.get(cpKey(station, fence.scopeKey))
  const parsedCp =
    existing !== undefined
      ? (JSON.parse(existing.value) as { status?: string; attemptId?: string })
      : undefined
  if (
    existing?.revision !== fence.revision ||
    parsedCp?.status !== 'pending' ||
    parsedCp.attemptId !== fence.attemptId
  ) {
    return jsonRes({ error: 'ATTEMPT_CONFLICT' }, 409)
  }
  const dKey = dispKey(station, fence.scopeKey, fence.attemptId)
  if (state.dispatches.has(dKey)) {
    return jsonRes({ error: 'DISPATCH_ALREADY_ADMITTED' }, 409)
  }
  state.dispatches.set(dKey, {
    scopeKey: fence.scopeKey,
    attemptId: fence.attemptId,
    revision: fence.revision,
    status: 'completed',
  })
  state.aisInvokes += 1
  return jsonRes({ jde__status: 'SUCCESS', admitted: true })
}

function createStrictGatewaySimulator() {
  const state: GatewaySimState = {
    checkpoints: new Map(),
    locks: new Map(),
    dispatches: new Map(),
    lockSeq: 0,
    lockRequests: 0,
    aisInvokes: 0,
  }
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = urlOf(input)
    const method = init?.method ?? 'GET'
    const headers = new Headers(init?.headers)
    const body = bodyObjOf(init?.body)
    if (url.pathname.startsWith('/data/e1-stacks/locks/')) {
      return handleLockRoute(state, url, method, body)
    }
    if (url.pathname.startsWith('/data/e1-stacks/checkpoints/')) {
      return handleCheckpointRoute(state, url, method, headers, body)
    }
    if (url.pathname === '/data/e1-stacks/ais/invoke') {
      return handleInvokeRoute(state, headers, body)
    }
    return new Response('not found', { status: 404 })
  }

  return {
    fetch: fetchImpl,
    checkpoints: state.checkpoints,
    dispatches: state.dispatches,
    get lockRequests() {
      return state.lockRequests
    },
    get aisInvokes() {
      return state.aisInvokes
    },
    seedCorruptRaw(station: string, scopeKey: string, rawJson: string) {
      state.checkpoints.set(cpKey(station, scopeKey), {
        key: scopeKey,
        value: rawJson,
        revision: 'corrupt-seed',
      })
    },
  }
}

runJournalStoreConformance(
  'Ignition Gateway strict CAS JournalStore',
  () => {
    const sim = createStrictGatewaySimulator()
    const env = createIgnitionRuntimeEnv({
      stationKey: 'line-conformance',
      csrfToken: 'csrf-conf',
      fetch: sim.fetch,
    })
    return {
      store: env.journalStore!,
      seedCorruptRaw: (scopeKey, rawJson) => {
        sim.seedCorruptRaw('line-conformance', scopeKey, rawJson)
      },
    }
  },
  { describe, it },
)

describe('R6.4d-1: Ignition strict CAS store, zero read-lease overhead & operation-bound fencing', () => {
  it('graduates Ignition to durability: strict, runs read/list with 0 Gateway locks, and admits operation-bound durable invokes', async () => {
    const sim = createStrictGatewaySimulator()
    const env = createIgnitionRuntimeEnv({
      stationKey: 'line-strict',
      csrfToken: 'csrf-strict',
      fetch: sim.fetch,
    })
    const e1 = createIgnitionGatewayClient({
      stationKey: 'line-strict',
      csrfToken: 'csrf-strict',
      user: { userId: 'OP01', environment: 'JPD920' },
      fetch: sim.fetch,
    })

    expect(env.journalStore?.durability).toBe('strict')
    expect(env.mutationDurability).toBeUndefined()

    // Reads and native prefix lists acquire ZERO Gateway locks and create ZERO secondary index rows.
    expect(await env.journalStore!.read('v2|mutation-checkpoint|wo|M30')).toBeNull()
    expect(await env.journalStore!.list('v2|mutation-checkpoint|')).toEqual([])
    expect(sim.lockRequests).toBe(0)
    expect(sim.checkpoints.size).toBe(0)

    // Unfenced direct invoke without mode:'read' is rejected fail-closed with 409 LOCK_LOST & 0 AIS calls.
    const unfencedErr = await e1.client.invoke('ORCH_WO_COMPLETE', {}).catch((e: unknown) => e)
    expect(unfencedErr).toMatchObject({ dispatch: 'not-sent', domainCode: 'LOCK_LOST' })
    expect(sim.aisInvokes).toBe(0)

    // Read-only port sends mode:'read' and succeeds without a mutation lease fence.
    const readClient = toReadOnlyClient(e1.client)
    const readReply = await readClient.invokeReadOrchestration('ORCH_WO_QUERY', {})
    expect(readReply).toEqual({ jde__status: 'SUCCESS', read: true })
    expect(sim.aisInvokes).toBe(1)

    // Strict durable mutation runs WITHOUT allowBestEffortMutations, binds (scopeKey, attemptId, revision)
    // onto ClaimedAttempt.fence, passes Gateway atomic admission, and leaves zero secondary index keys.
    const scopeKey = 'v2|mutation-checkpoint|wo-complete|M30'
    const intent = compileOrchestrationWriteIntent('ORCH_WO_COMPLETE', { inputs: [] })
    const res = await runDurableEffect({
      store: env.journalStore!,
      scopeKey,
      payload: { intent },
      terminal: 'retain',
      dispatch: async (attempt) => {
        expect(attempt.fence?.scopeKey).toBe(scopeKey)
        expect(attempt.fence?.attemptId).toBe(attempt.attemptId)
        expect(attempt.fence?.revision).toBe(attempt.revision)
        const executed = await executeIntent(attempt, { e1, expectedKind: 'orchestration' })
        return { outcome: 'confirmed', output: executed }
      },
    })
    expect(res.outcome).toBe('confirmed')
    expect(sim.aisInvokes).toBe(2)
    expect(sim.dispatches.size).toBe(1)
    expect(
      Array.from(sim.checkpoints.values()).some((row) => row.key.includes('__durable_effects_kv')),
    ).toBe(false)

    // Post-write list() sees the persisted checkpoint with zero additional Gateway lock acquisitions.
    const locksBeforeList = sim.lockRequests
    const listed = await env.journalStore!.list('v2|mutation-checkpoint|')
    expect(listed).toHaveLength(1)
    expect(listed[0]?.scopeKey).toBe(scopeKey)
    expect(sim.lockRequests).toBe(locksBeforeList)
  })
})

function createFencedGatewayCasKv(
  sim: ReturnType<typeof createStrictGatewaySimulator>,
  stationKey: string,
  csrfToken: string,
  fetchOverride?: typeof fetch,
): CasKv {
  const rawKv = createIgnitionGatewayCasKv({
    stationKey,
    csrfToken,
    fetch: fetchOverride ?? sim.fetch,
  })
  let opSeq = 0
  return {
    get: (key) => rawKv.get(key),
    list: (prefix) => rawKv.list(prefix),
    async cas(key, expectedRevision, value, options) {
      opSeq += 1
      const lockName = `cas-conformance-${opSeq}`
      const lockUrl = `/data/e1-stacks/locks/${encodeURIComponent(stationKey)}/${encodeURIComponent(lockName)}`
      const acqRes = await sim.fetch(lockUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify({ clientNonce: `c-${opSeq}`, scopeKey: key }),
      })
      const acq = (await acqRes.json()) as {
        readonly ownerId: string
        readonly fenceToken: string
      }
      const fence = {
        lockName,
        ownerId: acq.ownerId,
        fenceToken: acq.fenceToken,
        scopeKey: key,
      }
      try {
        return await rawKv.cas(key, expectedRevision, value, {
          ...options,
          fence: options?.fence ?? fence,
        })
      } finally {
        await sim.fetch(
          `${lockUrl}?ownerId=${encodeURIComponent(acq.ownerId)}&fenceToken=${encodeURIComponent(acq.fenceToken)}`,
          { method: 'DELETE', headers: { 'X-CSRF-Token': csrfToken } },
        )
      }
    },
  }
}

runCasKvConformance(
  'Ignition Gateway CasKv',
  () => {
    const sim = createStrictGatewaySimulator()
    const stationKey = 'line-caskv-conformance'
    const csrfToken = 'csrf-caskv'
    return {
      kv: createFencedGatewayCasKv(sim, stationKey, csrfToken),
      createLostResponseKv: () =>
        createFencedGatewayCasKv(sim, stationKey, csrfToken, async (input, init) => {
          const response = await sim.fetch(input, init)
          if (init?.method === 'PUT') {
            throw new Error('Gateway socket closed after commit')
          }
          return response
        }),
    }
  },
  { describe, it },
)

describe('R6.4d-3: createIgnitionGatewayCasKv explicit conflict vs ambiguous classification', () => {
  const activeFence = {
    lockName: 'e1-stacks.ignition.scope-1',
    ownerId: 'sess-1::nonce-1',
    fenceToken: 'ft-1',
    scopeKey: 'scope-1',
  }

  it('AT2: surfaces HTTP 500, HTTP 503, LOCK_LOST, and network drops as { status: ambiguous, message, cause } on PUT and DELETE', async () => {
    const networkDrop = new Error('Gateway socket closed before response')
    const cases: readonly {
      readonly label: string
      readonly op: 'put' | 'delete'
      readonly fetchImpl: typeof fetch
      readonly matchMessage: RegExp
      readonly exactCause?: Error | undefined
    }[] = [
      {
        label: 'PUT HTTP 500',
        op: 'put',
        fetchImpl: async () => new Response('sqlite busy', { status: 500 }),
        matchMessage: /500/,
      },
      {
        label: 'DELETE HTTP 500',
        op: 'delete',
        fetchImpl: async () => new Response('sqlite busy', { status: 500 }),
        matchMessage: /500/,
      },
      {
        label: 'PUT HTTP 503',
        op: 'put',
        fetchImpl: async () => new Response('gateway unavailable', { status: 503 }),
        matchMessage: /503/,
      },
      {
        label: 'DELETE HTTP 503',
        op: 'delete',
        fetchImpl: async () => new Response('gateway unavailable', { status: 503 }),
        matchMessage: /503/,
      },
      {
        label: 'PUT 409 LOCK_LOST',
        op: 'put',
        fetchImpl: async () => jsonRes({ error: 'LOCK_LOST', message: 'lease expired' }, 409),
        matchMessage: /LOCK_LOST/,
      },
      {
        label: 'DELETE 409 LOCK_LOST',
        op: 'delete',
        fetchImpl: async () => jsonRes({ error: 'LOCK_LOST', message: 'lease expired' }, 409),
        matchMessage: /LOCK_LOST/,
      },
      {
        label: 'PUT network drop',
        op: 'put',
        fetchImpl: async () => {
          throw networkDrop
        },
        matchMessage: /Gateway socket closed before response/,
        exactCause: networkDrop,
      },
      {
        label: 'DELETE network drop',
        op: 'delete',
        fetchImpl: async () => {
          throw networkDrop
        },
        matchMessage: /Gateway socket closed before response/,
        exactCause: networkDrop,
      },
    ]

    for (const testCase of cases) {
      const kv = createIgnitionGatewayCasKv({
        stationKey: 'line-ambig',
        csrfToken: 'csrf-ambig',
        fetch: testCase.fetchImpl,
      })
      const result =
        testCase.op === 'put'
          ? await kv.cas('scope-1', null, '{"step":1}', { fence: activeFence })
          : await kv.cas('scope-1', 'rev-1', null, { fence: activeFence })
      expect(result.status, testCase.label).toBe('ambiguous')
      if (result.status !== 'ambiguous') {
        throw new Error(`Expected ambiguous for ${testCase.label}`)
      }
      expect(result.message, testCase.label).toMatch(testCase.matchMessage)
      expect(result.cause, testCase.label).toBeDefined()
      if (testCase.exactCause !== undefined) {
        expect(result.cause, testCase.label).toBe(testCase.exactCause)
      }
    }

    // Missing or aborted fence also surfaces ambiguous (never silent conflict) without calling fetch.
    let fetchCalls = 0
    const guardedKv = createIgnitionGatewayCasKv({
      stationKey: 'line-ambig',
      fetch: async () => {
        fetchCalls += 1
        return jsonRes({ ok: true })
      },
    })
    const unfenced = await guardedKv.cas('scope-1', null, '{"step":1}')
    expect(unfenced.status).toBe('ambiguous')
    const aborted = await guardedKv.cas('scope-1', null, '{"step":1}', {
      fence: { ...activeFence, signal: { aborted: true } },
    })
    expect(aborted.status).toBe('ambiguous')
    expect(fetchCalls).toBe(0)
  })

  it('AT3: returns { status: conflict } on HTTP 409 REVISION_CONFLICT for PUT/DELETE and HTTP 404 on DELETE', async () => {
    const putConflictKv = createIgnitionGatewayCasKv({
      stationKey: 'line-conflict',
      fetch: async () => jsonRes({ error: 'REVISION_CONFLICT' }, 409),
    })
    expect(await putConflictKv.cas('scope-1', 'rev-1', '{"v":2}', { fence: activeFence })).toEqual({
      status: 'conflict',
    })
    expect(await putConflictKv.cas('scope-1', 'rev-1', null, { fence: activeFence })).toEqual({
      status: 'conflict',
    })

    const notFoundKv = createIgnitionGatewayCasKv({
      stationKey: 'line-conflict',
      fetch: async () => jsonRes({ error: 'NOT_FOUND' }, 404),
    })
    expect(await notFoundKv.cas('scope-1', 'rev-1', null, { fence: activeFence })).toEqual({
      status: 'conflict',
    })
    const putNotFound = await notFoundKv.cas('scope-1', null, '{"v":1}', { fence: activeFence })
    expect(putNotFound.status).toBe('ambiguous')
  })

  it('runs get and list on createIgnitionGatewayCasKv with zero Gateway lock acquisitions', async () => {
    const sim = createStrictGatewaySimulator()
    const kv = createIgnitionGatewayCasKv({
      stationKey: 'line-zero-lock',
      csrfToken: 'csrf-zl',
      fetch: sim.fetch,
    })
    expect(await kv.get('absent')).toBeNull()
    expect(await kv.list('')).toEqual([])
    expect(sim.lockRequests).toBe(0)
  })

  it('A10-4b AT2: cas(key, null, null) verifies absence via GET without issuing DELETE ?expectedRevision= and rejects when present', async () => {
    const sim = createStrictGatewaySimulator()
    const lockRes = await sim.fetch('/data/e1-stacks/locks/line-absent-del/cas-absent-lock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf-ad' },
      body: JSON.stringify({ clientNonce: 'n-ad' }),
    })
    const lockBody = (await lockRes.json()) as { ownerId: string; fenceToken: string }
    const registeredFence = {
      lockName: 'cas-absent-lock',
      ownerId: lockBody.ownerId,
      fenceToken: lockBody.fenceToken,
    }
    const seenRequests: { method: string; url: string }[] = []
    const recordingFetch: typeof fetch = async (input, init) => {
      seenRequests.push({
        method: init?.method ?? 'GET',
        url: urlOf(input).pathname + urlOf(input).search,
      })
      return sim.fetch(input, init)
    }
    const kv = createIgnitionGatewayCasKv({
      stationKey: 'line-absent-del',
      csrfToken: 'csrf-ad',
      fetch: recordingFetch,
    })

    // Absent key: commits { status: 'committed', revision: null } without issuing DELETE.
    const absentResult = await kv.cas('absent-key', null, null, { fence: registeredFence })
    expect(absentResult).toEqual({ status: 'committed', revision: null })
    expect(seenRequests.some((req) => req.method === 'DELETE')).toBe(false)
    expect(seenRequests.some((req) => req.url.includes('expectedRevision='))).toBe(false)

    // Present key: returns { status: 'conflict' } without issuing DELETE and leaves row intact.
    sim.checkpoints.set(cpKey('line-absent-del', 'present-key'), {
      key: 'present-key',
      value: '{"ok":true}',
      revision: 'rev-live',
    })
    seenRequests.length = 0
    const presentResult = await kv.cas('present-key', null, null, { fence: registeredFence })
    expect(presentResult).toEqual({ status: 'conflict' })
    expect(seenRequests.some((req) => req.method === 'DELETE')).toBe(false)
    expect(sim.checkpoints.has(cpKey('line-absent-del', 'present-key'))).toBe(true)

    // Missing fence still fails closed as ambiguous without calling fetch.
    seenRequests.length = 0
    const unfenced = await kv.cas('absent-key', null, null)
    expect(unfenced.status).toBe('ambiguous')
    expect(seenRequests).toEqual([])
  })

  it('A10-4b AT3: surfaces corruptReason on non-string GET value and never silently drops malformed LIST entries', async () => {
    const malformedGetKv = createIgnitionGatewayCasKv({
      stationKey: 'line-corrupt',
      fetch: async () => jsonRes({ value: 123, revision: 'r1' }, 200),
    })
    const got = await malformedGetKv.get('k-num')
    expect(got).not.toBeNull()
    expect(got?.corruptReason).toBeTypeOf('string')
    expect(got?.corruptReason?.trim().length).toBeGreaterThan(0)

    const malformedListValueKv = createIgnitionGatewayCasKv({
      stationKey: 'line-corrupt',
      fetch: async () => jsonRes({ entries: [{ key: 'k', value: null, revision: 'r1' }] }, 200),
    })
    const listed = await malformedListValueKv.list('')
    expect(listed).toHaveLength(1)
    expect(listed[0]?.key).toBe('k')
    expect(listed[0]?.corruptReason).toBeTypeOf('string')
    expect(listed[0]?.corruptReason?.trim().length).toBeGreaterThan(0)

    const malformedListKeylessKv = createIgnitionGatewayCasKv({
      stationKey: 'line-corrupt',
      fetch: async () => jsonRes({ entries: [{ key: 42, value: 'ok' }] }, 200),
    })
    await expect(malformedListKeylessKv.list('')).rejects.toThrow(/malformed|key/i)
  })
})
