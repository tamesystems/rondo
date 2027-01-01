import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { AisSessionExpiredError, isAisAuthError } from '@tamesystems/jde-ais'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import * as studioRead from './studio-read.ts'
import {
  createStudioReadClient,
  type FetchResponseLike,
  type StudioReadClient,
  type StudioReadStrictIdentityOptions,
} from './studio-read.ts'
import * as studioWrite from './studio-write.ts'
import * as studio from './studio.ts'

const READ_EXPORTS = [
  'AisAuthError',
  'AisSessionExpiredError',
  'buildJasLaunchUrl',
  'classifyStudioReadError',
  'classifyStudioRoute',
  'createStudioReadClient',
  'isAllowedStudioReadPath',
  'parseOpenApiCatalog3',
  'parseStudioDependencies',
  'parseStudioDependenciesWithCoverage',
  'parseStudioSchedulerData',
  'parseStudioTreeList',
  'parseStudioTreeListWithCoverage',
  'probeStudioGatewayStatus',
  'readStudioComponentTree',
  'readStudioDependencies',
  'STUDIO_AUTH_DEVICE',
  'STUDIO_CANONICAL_ROUTES',
  'STUDIO_GATEWAY_READ_ROUTE_PREFIXES',
  'STUDIO_READ_ROUTE_PREFIXES',
].toSorted()

const WRITE_OR_EXECUTE_EXPORTS = [
  'createStudioWriteClient',
  'createOfflineStudioWriteClient',
  'isAllowedStudioWritePath',
  'isAllowedStudioExecutePath',
  'isWriteAllowedEnvironment',
  'isLiveExecutionAllowedEnvironment',
  'assertOutgoingMetaDataSafe',
  'reconcileAmbiguousStudioWrite',
  'STUDIO_WRITE_ROUTE_PREFIXES',
  'STUDIO_GATEWAY_WRITE_ROUTE_PREFIXES',
  'STUDIO_EXECUTE_ROUTE_PREFIXES',
  'StudioConflictError',
]

async function importBuiltEntryIfPresent(): Promise<Record<string, unknown>> {
  const url = new URL('../dist/studio-read.mjs', import.meta.url)
  if (!existsSync(fileURLToPath(url))) {
    // Clean mutation-test worktrees do not contain untracked dist/; built tarball exports
    // are unconditionally verified by scripts/package-witnesses/orchestrator-witness.mjs.
    return studioRead
  }
  return (await import(/* @vite-ignore */ url.href)) as Record<string, unknown>
}

describe('read-only Studio entrypoint conformance (R10.6)', () => {
  it.each([
    ['source', async (): Promise<Record<string, unknown>> => studioRead],
    ['built dist', importBuiltEntryIfPresent],
  ] as const)('exports only read symbols from the %s entry', async (_name, load) => {
    const names = Object.keys(await load())
    expect(names.toSorted()).toEqual(READ_EXPORTS)
    for (const name of [...WRITE_OR_EXECUTE_EXPORTS, ...Object.keys(studioWrite)]) {
      expect(names).not.toContain(name)
    }
  })

  it('splits the combined Studio entry into read exports and write-module exports', () => {
    const writeNames = new Set(Object.keys(studioWrite))
    const combined: Readonly<Record<string, unknown>> = studio
    const read: Readonly<Record<string, unknown>> = studioRead
    expect(WRITE_OR_EXECUTE_EXPORTS.filter((name) => !(name in combined))).toEqual([])
    expect(WRITE_OR_EXECUTE_EXPORTS.filter((name) => !writeNames.has(name))).toEqual([])
    expect(
      Object.keys(combined)
        .filter((name) => !writeNames.has(name))
        .toSorted(),
    ).toEqual(READ_EXPORTS)
    for (const name of READ_EXPORTS) {
      expect(read[name]).toBe(combined[name])
    }
  })
})

const session = {
  endpoint: 'https://ais.example.com/jderest',
  token: 'token',
  username: 'JDE',
  environment: 'JDV920',
  role: '*ALL',
}

function reply(url: string): FetchResponseLike {
  const body = url.includes('/getSingle/')
    ? { omwObjectName: 'ORCH_1', udoType: 'ORCH', metaData: '{}' }
    : { version: '9.2.8' }
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify(body),
  }
}

function setup(strictIdentity?: unknown) {
  const fetch = vi.fn(async (url: string) => reply(url))
  const client = createStudioReadClient({
    session,
    fetch,
    ...(strictIdentity === undefined
      ? {}
      : { strictIdentity: strictIdentity as StudioReadStrictIdentityOptions }),
  })
  return { client, fetch }
}

const READS: readonly [string, (client: StudioReadClient) => Promise<unknown>][] = [
  ['getStudioVersion', (client) => client.getStudioVersion()],
  ['getSingleUdo', (client) => client.getSingleUdo('ORCH', 'ORCH_1')],
  ['listComponentTree', (client) => client.listComponentTree('orchestration')],
  ['getDependencies', (client) => client.getDependencies('ORCH', 'ORCH_1')],
  ['getInputs', (client) => client.getInputs('ORCH_1', 'ORCH')],
  ['getJasMonitorUrl', (client) => client.getJasMonitorUrl('monitor')],
  [
    'requestReadJson',
    (client) => client.requestReadJson('POST', '/jderest/studio/getStudioVersion', {}),
  ],
]

const identityRefusal = expect.objectContaining({
  name: 'AisAuthError',
  code: 'protocol',
  dispatch: 'not-sent',
})

describe('createStudioReadClient strictIdentity', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ['environment only', { environment: 'JDV920' }, { environment: 'JDV920', role: 'OTHER' }],
    [
      'environment and role, trimmed and in any ASCII case',
      { environment: ' jdv920 ', role: ' *all' },
      { environment: 'JDV920\n', role: '*ALL ' },
    ],
  ])('dispatches after a match: %s', async (_name, expected, observed) => {
    const order: string[] = []
    const observe = vi.fn(async () => {
      order.push('observe')
      return observed
    })
    const { client, fetch } = setup({ ...expected, observe })
    fetch.mockImplementation(async (url) => {
      order.push('fetch')
      return reply(url)
    })
    expect((await client.getStudioVersion()).version).toBe('9.2.8')
    expect((await client.getSingleUdo('ORCH', 'ORCH_1')).omwObjectName).toBe('ORCH_1')
    expect(order).toEqual(['observe', 'fetch', 'observe', 'fetch'])
  })

  it.each(READS)('refuses %s before fetch on a mismatch', async (_name, read) => {
    const observe = vi.fn(async () => ({ environment: 'JPD920' }))
    const { client, fetch } = setup({ environment: 'JDV920', observe })
    await expect(read(client)).rejects.toEqual(identityRefusal)
    expect(observe).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledTimes(0)
  })

  it.each<[string, unknown]>([
    ['a different environment', { environment: 'JPD920', role: '*ALL' }],
    ['a different role', { environment: 'JDV920', role: 'GUEST' }],
    ['a missing environment', { role: '*ALL' }],
    ['a blank environment', { environment: '  ', role: '*ALL' }],
    ['a non-string environment', { environment: 920, role: '*ALL' }],
    ['a missing role', { environment: 'JDV920' }],
    ['a blank role', { environment: 'JDV920', role: ' ' }],
    ['a non-string role', { environment: 'JDV920', role: ['*ALL'] }],
    ['a non-ASCII case match', { environment: 'JDV920', role: '*A\u{FF2C}L' }],
    ['no identity', undefined],
    ['a null identity', null],
  ])('refuses %s without calling fetch', async (_name, observed) => {
    const { client, fetch } = setup({
      environment: 'JDV920',
      role: '*ALL',
      observe: async () => observed,
    })
    await expect(client.getStudioVersion()).rejects.toEqual(identityRefusal)
    expect(fetch).toHaveBeenCalledTimes(0)
  })

  it('folds ASCII letters only', async () => {
    const { client, fetch } = setup({
      environment: 'KDEV',
      observe: async () => ({ environment: '\u{212A}DEV' }),
    })
    await expect(client.getStudioVersion()).rejects.toEqual(identityRefusal)
    expect(fetch).toHaveBeenCalledTimes(0)
  })

  it.each<[string, () => unknown, Error]>(
    [
      new Error('offline'),
      new AisSessionExpiredError(undefined, 444),
      // A failed observation must never read as confirmed UDO absence.
      Object.assign(new Error('gone'), { code: 'UDO_NOT_FOUND' }),
    ].flatMap((error): [string, () => unknown, Error][] => [
      [
        `throws ${error.message}`,
        () => {
          throw error
        },
        error,
      ],
      [`rejects with ${error.message}`, async () => Promise.reject(error), error],
    ]),
  )('refuses when observe %s and keeps the cause', async (_name, observe, error) => {
    const { client, fetch } = setup({ environment: 'JDV920', observe })
    for (const read of [client.getStudioVersion(), client.getSingleUdo('ORCH', 'ORCH_1')]) {
      const caught: unknown = await read.catch((cause: unknown) => cause)
      expect(caught).toEqual(identityRefusal)
      expect(isAisAuthError(caught) && caught.cause).toBe(error)
    }
    expect(fetch).toHaveBeenCalledTimes(0)
  })

  it('shares one in-flight observation, then observes again for the next batch', async () => {
    const pending: (() => void)[] = []
    const observe = vi.fn(
      () =>
        new Promise((resolve) => {
          pending.push(() => resolve({ environment: 'JDV920' }))
        }),
    )
    const { client, fetch } = setup({ environment: 'JDV920', observe })
    const batch = Promise.all(READS.slice(0, 2).map(async ([, read]) => read(client)))
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    expect(fetch).toHaveBeenCalledTimes(0)
    pending[0]?.()
    await batch
    expect(observe).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledTimes(2)

    const next = client.getStudioVersion()
    await vi.waitFor(() => expect(pending).toHaveLength(2))
    expect(fetch).toHaveBeenCalledTimes(2)
    pending[1]?.()
    await next
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('recovers after a refusal and never reuses the failed observation', async () => {
    const observe = vi
      .fn()
      .mockResolvedValueOnce({ environment: 'JPD920' })
      .mockResolvedValue({ environment: 'JDV920' })
    const { client, fetch } = setup({ environment: 'JDV920', observe, maxAgeMs: 60_000 })
    await expect(client.getStudioVersion()).rejects.toEqual(identityRefusal)
    await client.getStudioVersion()
    expect(observe).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('reuses a match only within maxAgeMs of the observation start', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 10_000 })
    const observe = vi.fn(async () => {
      vi.setSystemTime(Date.now() + 400)
      return { environment: 'JDV920' }
    })
    const { client } = setup({ environment: 'JDV920', observe, maxAgeMs: 1_000 })
    await client.getStudioVersion()
    vi.setSystemTime(10_999)
    await client.getStudioVersion()
    expect(observe).toHaveBeenCalledTimes(1)
    vi.setSystemTime(11_000)
    await client.getStudioVersion()
    expect(observe).toHaveBeenCalledTimes(2)
    vi.setSystemTime(5_000)
    await client.getStudioVersion()
    expect(observe).toHaveBeenCalledTimes(3)
  })

  it('keeps the expected identity given at construction', async () => {
    const strictIdentity = {
      environment: 'JDV920',
      observe: async () => ({ environment: 'JPD920' }),
    }
    const { client, fetch } = setup(strictIdentity)
    strictIdentity.environment = 'JPD920'
    await expect(client.getStudioVersion()).rejects.toEqual(identityRefusal)
    expect(fetch).toHaveBeenCalledTimes(0)
  })

  it.each<[string, unknown]>([
    ['null options', null],
    ['missing observe', { environment: 'JDV920' }],
    ['non-function observe', { environment: 'JDV920', observe: 'JDV920' }],
    ['missing environment', { observe: vi.fn() }],
    ['blank environment', { environment: ' ', observe: vi.fn() }],
    ['non-string environment', { environment: 920, observe: vi.fn() }],
    ['blank role', { environment: 'JDV920', role: ' ', observe: vi.fn() }],
    ['non-string role', { environment: 'JDV920', role: null, observe: vi.fn() }],
    ['negative maxAgeMs', { environment: 'JDV920', observe: vi.fn(), maxAgeMs: -1 }],
    ['NaN maxAgeMs', { environment: 'JDV920', observe: vi.fn(), maxAgeMs: Number.NaN }],
    ['infinite maxAgeMs', { environment: 'JDV920', observe: vi.fn(), maxAgeMs: Infinity }],
    ['non-number maxAgeMs', { environment: 'JDV920', observe: vi.fn(), maxAgeMs: '5' }],
  ])('throws at construction for %s', (_name, strictIdentity) => {
    expect(() => setup(strictIdentity)).toThrow(
      expect.objectContaining({
        name: 'AisAuthError',
        code: 'configuration',
        dispatch: 'not-sent',
      }),
    )
  })

  it('sends one request per read without strictIdentity', async () => {
    const { client, fetch } = setup()
    await client.getStudioVersion()
    await client.getSingleUdo('ORCH', 'ORCH_1')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://ais.example.com/jderest/studio/getStudioVersion',
      'https://ais.example.com/jderest/studio/udo/getSingle/ORCH/ORCH_1',
    ])
  })

  it('serializes unguarded POST request bodies synchronously before yielding', async () => {
    const bodies: unknown[] = []
    const client = createStudioReadClient({
      session,
      fetch: async (url, init) => {
        bodies.push(init?.body)
        return reply(url)
      },
    })
    const body = { genericInput: '{"name":"A"}' }
    const read = () =>
      client.requestReadJson('POST', '/jderest/studio/orchestrator/getAvailableOutputs', body)

    const first = read()
    body.genericInput = '{"name":"B"}'
    await Promise.all([first, read()])

    expect(bodies).toEqual([
      JSON.stringify({ genericInput: '{"name":"A"}' }),
      JSON.stringify({ genericInput: '{"name":"B"}' }),
    ])
  })
})

it('documents the read-only and combined Studio entrypoints with their real gates', () => {
  const text = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
  const readme = text('../README.md')
  const manifest = JSON.parse(text('../package.json')) as {
    exports: Record<string, string>
    publishConfig: { exports: Record<string, unknown> }
  }
  expect(Object.keys(manifest.publishConfig.exports)).toEqual(Object.keys(manifest.exports))
  const gateRow = (entry: string) =>
    readme
      .split('\n')
      .filter((line) => line.startsWith('|') && line.includes(`\`${entry}\``))
      .join('\n')
  const root = '@tamesystems/jde-orchestrator'
  expect(gateRow(`${root}/studio/read`)).toMatch(/Gate 2 .*read/i)
  expect(gateRow(`${root}/studio/read`)).not.toMatch(/Gate 3/)
  expect(gateRow(`${root}/studio`)).toMatch(/Gate 2 \+ Gate 3/)
  expect(readme).toContain(`import { createStudioReadClient } from '${root}/studio/read'`)
  for (const match of readme.matchAll(/@tamesystems\/jde-orchestrator(\/[a-z/]+)?/g)) {
    expect(Object.keys(manifest.exports)).toContain(`.${match[1] ?? ''}`)
  }
})
