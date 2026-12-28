import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vite-plus/test'

import { handleOrchestratorMcpRequest } from './mcp-orchestrator.ts'
import {
  createRedactor,
  loadCliStudioEnv,
  openStudio,
  resolveStudioFetch,
  trackTokens,
} from './studio-connection.ts'

const PASSWORD = 'pw-"quoted"-S3cret'
const SESSION_TOKEN = 'session-token-9f8e7d6c'

const LIVE_ENV = {
  E1_STUDIO_URL: 'https://ais.example.test',
  E1_STUDIO_ENV: 'JDV920',
  E1_STUDIO_USERNAME: 'TESTUSER',
  E1_STUDIO_PASSWORD: PASSWORD,
}
const LIVE_CONNECTION = { origin: 'https://ais.example.test', environment: 'JDV920' }

const ORCH = {
  omwObjectName: 'ORCH_LIVE_1',
  name: 'LiveOrch',
  udoType: 'ORCH',
  metaData: { name: 'LiveOrch', orchestrationSteps: [] },
}

interface Override {
  readonly status: number
  readonly body: unknown
}

// Minimal AIS: token sign-in, sign-out and the Studio read routes the MCP tools use.
function mockAis(override: (path: string) => Override | undefined = () => undefined) {
  const paths: string[] = []
  const signedInto: string[] = []
  const fetch = async (url: string, init?: { readonly body?: unknown }): Promise<Response> => {
    const path = new URL(url).pathname
    paths.push(path)
    const forced = override(path)
    if (forced) {
      return Response.json(forced.body, { status: forced.status })
    }
    if (path === '/jderest/v2/tokenrequest') {
      const sent = JSON.parse(String(init?.body)) as { username: string; environment: string }
      signedInto.push(sent.environment)
      return Response.json({
        username: sent.username,
        environment: sent.environment,
        userInfo: { token: SESSION_TOKEN },
      })
    }
    if (path === '/jderest/v2/tokenrequest/logout') {
      return Response.json({})
    }
    if (path === '/jderest/studio/udo/getTreeList/ORCH') {
      return Response.json([{ attr: ORCH }])
    }
    if (path.includes('/udo/getTreeList')) {
      return Response.json([])
    }
    if (path === '/jderest/studio/udo/getSingle/ORCH/ORCH_LIVE_1') {
      return Response.json(ORCH)
    }
    if (path.includes('/udo/dependencies/')) {
      return Response.json({ uses: [] })
    }
    if (path.includes('/studio/datarequest/') || path.includes('/studio/formrequest/')) {
      return Response.json([])
    }
    return Response.json({ message: 'no such route' }, { status: 404 })
  }
  const logouts = () => paths.filter((path) => path.endsWith('/logout')).length
  return { fetch, paths, signedInto, logouts }
}

async function call(
  name: string,
  args: Record<string, unknown> = {},
  env: Record<string, string> = {},
  ais = mockAis(),
  sample?: boolean,
) {
  const response = await handleOrchestratorMcpRequest(
    { id: 1, method: 'tools/call', params: { name, arguments: args } },
    { env, fetch: ais.fetch, sample },
  )
  const result = response.result as {
    readonly content: readonly { readonly text: string }[]
    readonly isError?: boolean
  }
  const text = result.content[0]?.text ?? ''
  expect(JSON.stringify(response)).not.toContain(SESSION_TOKEN)
  expect(text).not.toContain(JSON.stringify(PASSWORD).slice(1, -1))
  return { body: JSON.parse(text) as Record<string, unknown>, isError: result.isError === true }
}

const STUDIO_TOOLS = [
  ['orch_list_catalog', {}],
  ['orch_inventory', {}],
  ['orch_callers', { omwObjectName: 'ORCH_LIVE_1' }],
  ['orch_footprint', { omwObjectName: 'ORCH_LIVE_1' }],
  ['orch_impact', { omwObjectName: 'ORCH_LIVE_1' }],
  ['orch_compare_envs', { rootOmwObjectName: 'ORCH_LIVE_1' }],
  ['orch_synthesize_blueprint', { prompt: 'Check F41021 stock' }],
  ['orch_verify_workspace', {}],
] as const

describe('orchestrator MCP without live configuration', () => {
  it.each(STUDIO_TOOLS)('%s fails closed as live', async (name, args) => {
    const ais = mockAis()
    const { body, isError } = await call(name, args, {}, ais)
    expect(isError).toBe(true)
    expect(body['provenance']).toBe('live')
    expect(body['error']).toContain('E1_STUDIO_URL')
    expect(Object.keys(body).sort()).toEqual(['error', 'provenance'])
    expect(ais.paths).toEqual([])
  })

  it('lets sample: false override a sample-mode server', async () => {
    const { body, isError } = await call(
      'orch_list_catalog',
      { sample: false },
      {},
      mockAis(),
      true,
    )
    expect(isError).toBe(true)
    expect(body['provenance']).toBe('live')
  })

  it('refuses a sample argument that is not a boolean', async () => {
    const { body, isError } = await call('orch_list_catalog', { sample: 'yes' }, LIVE_ENV)
    expect(isError).toBe(true)
    expect(body['error']).toContain('sample')
  })
})

describe('orchestrator MCP sample mode', () => {
  it.each(STUDIO_TOOLS)('%s stamps sample provenance', async (name, args) => {
    const ais = mockAis()
    const { body, isError } = await call(name, { ...args, sample: true }, LIVE_ENV, ais)
    expect(isError).toBe(false)
    expect(body['provenance']).toBe('sample')
    expect(body['connection']).toMatchObject({
      origin: 'offline://studio-sandbox',
      environment: 'SANDBOX',
    })
    expect(ais.paths).toEqual([])
  })

  it('honours RONDO_ORCH_SAMPLE=1 and the server --sample option, with coverage', async () => {
    for (const reply of [
      await call('orch_list_catalog', {}, { RONDO_ORCH_SAMPLE: '1' }),
      await call('orch_verify_workspace', {}, {}, mockAis(), true),
    ]) {
      expect(reply.body['provenance']).toBe('sample')
      expect(reply.body['coverage']).toContainEqual(
        expect.objectContaining({ scope: 'orchestration', status: 'ok' }),
      )
    }
  })

  it('advertises sample on the Studio tools only', async () => {
    const response = await handleOrchestratorMcpRequest({ id: 1, method: 'tools/list' })
    const { tools } = response.result as {
      tools: readonly { name: string; inputSchema: { properties: Record<string, unknown> } }[]
    }
    const withSample = tools.filter((t) => 'sample' in t.inputSchema.properties).map((t) => t.name)
    expect(withSample).toEqual(STUDIO_TOOLS.map(([name]) => name))
  })
})

describe('orchestrator MCP live mode', () => {
  it.each(STUDIO_TOOLS)('%s stamps live provenance and signs out', async (name, args) => {
    const ais = mockAis()
    const { body, isError } = await call(name, args, LIVE_ENV, ais)
    expect(isError).toBe(false)
    expect(body['provenance']).toBe('live')
    expect(body['connection']).toMatchObject(LIVE_CONNECTION)
    expect(ais.signedInto.length).toBeGreaterThan(0)
    expect(ais.logouts()).toBe(ais.signedInto.length)
  })

  it('lists the live catalog with its coverage', async () => {
    const { body } = await call('orch_list_catalog', {}, LIVE_ENV)
    expect(body['items']).toEqual([expect.objectContaining({ omwObjectName: 'ORCH_LIVE_1' })])
    expect(body['coverage']).toEqual([
      expect.objectContaining({ scope: 'orchestration', status: 'ok', provenance: 'live' }),
    ])
  })

  it('refuses an unknown component family', async () => {
    const { body, isError } = await call('orch_list_catalog', { componentId: 'nope' }, LIVE_ENV)
    expect(isError).toBe(true)
    expect(body['error']).toContain('nope')
  })

  it('never passes verification over a family it could not read', async () => {
    const ais = mockAis((path) =>
      path === '/jderest/studio/udo/getTreeList/ORCH' ? { status: 403, body: {} } : undefined,
    )
    const { body, isError } = await call('orch_verify_workspace', {}, LIVE_ENV, ais)
    expect(isError).toBe(true)
    expect(body['ok']).toBe(false)
    expect(body['coverage']).toContainEqual(
      expect.objectContaining({ scope: 'orchestration', status: 'denied' }),
    )
    expect(ais.logouts()).toBe(1)
  })

  it('compares against a live target environment, not sample data', async () => {
    const ais = mockAis()
    const args = { rootOmwObjectName: 'ORCH_LIVE_1', targetEnv: 'JPD920' }
    const { body } = await call('orch_compare_envs', args, LIVE_ENV, ais)
    expect(ais.signedInto).toEqual(['JDV920', 'JPD920'])
    expect(ais.logouts()).toBe(2)
    expect(body['targetEnv']).toBe('JPD920')
    expect(body['targetConnection']).toMatchObject({
      origin: LIVE_CONNECTION.origin,
      environment: 'JPD920',
    })
    expect(body['entries']).toEqual([expect.objectContaining({ status: 'identical' })])
  })

  it('cannot compare with a pre-issued token, which is bound to one environment', async () => {
    const env = { ...LIVE_ENV, E1_STUDIO_PASSWORD: '', E1_STUDIO_TOKEN: SESSION_TOKEN }
    const ais = mockAis()
    const args = { rootOmwObjectName: 'ORCH_LIVE_1' }
    const { body, isError } = await call('orch_compare_envs', args, env, ais)
    expect(isError).toBe(true)
    expect(body['error']).toContain('E1_STUDIO_PASSWORD')
    expect(body['entries']).toBeUndefined()
  })

  it('refuses a live self-comparison when source and target resolve to the same environment', async () => {
    const env = { ...LIVE_ENV, E1_STUDIO_ENV: 'JPY920' }
    const ais = mockAis()
    const args = { rootOmwObjectName: 'ORCH_LIVE_1', targetEnv: 'JPY920' }
    const { body, isError } = await call('orch_compare_envs', args, env, ais)
    expect(isError).toBe(true)
    expect(body['error']).toContain('JPY920')
    expect(body['readyToPromote']).toBeUndefined()
    expect(ais.signedInto).toEqual(['JPY920'])
    expect(ais.logouts()).toBe(1)
  })

  it('redacts tokens sent via Headers instances and tokens returned on failed login responses', async () => {
    const redactor = createRedactor()
    const headerToken = 'hdr-token-abc123'
    const loginToken = 'login-token-xyz789'
    const fetch = async (
      url: string,
      init?: { readonly headers?: unknown; readonly body?: unknown },
    ): Promise<Response> => {
      const path = new URL(url).pathname
      if (path === '/jderest/v2/tokenrequest') {
        return Response.json({
          username: 'WRONGUSER',
          environment: 'JDV920',
          userInfo: { token: loginToken },
        })
      }
      expect(init?.headers).toBeDefined()
      return Response.json({})
    }
    await expect(
      openStudio({
        sample: false,
        runtime: { env: LIVE_ENV, fetch },
        redactor,
      }),
    ).rejects.toThrow()
    expect(redactor.message(`leaked ${loginToken}`)).toBe('leaked [redacted]')

    const customRedactor = createRedactor()
    const tracked = trackTokens(
      {
        env: LIVE_ENV,
        fetch: async () => Response.json({}),
      },
      customRedactor,
    )
    await tracked('https://ais.example.test/jderest/studio/udo/getTreeList/ORCH', {
      headers: new Headers({ 'jde-AIS-Auth': headerToken }),
    })
    await tracked('https://ais.example.test/jderest/studio/udo/getTreeList/ORCH', {
      headers: [['jde-ais-auth', 'tuple-token-456']] as unknown as Readonly<Record<string, string>>,
    })
    await tracked('https://ais.example.test/jderest/studio/udo/getTreeList/ORCH', {
      headers: { 'JDE-AIS-AUTH': 'upper-token-789' },
    })
    expect(customRedactor.message(`auth=${headerToken}`)).toBe('auth=[redacted]')
    expect(customRedactor.message('tuple=tuple-token-456')).toBe('tuple=[redacted]')
    expect(customRedactor.message('upper=upper-token-789')).toBe('upper=[redacted]')
  })

  it.each([
    [{ targetEnv: 'JPY920' }, 'rootOmwObjectName'],
    [{ rootOmwObjectName: 'ORCH_LIVE_1', targetEnv: 'bad env!' }, 'targetEnv'],
  ])('refuses compare arguments %o', async (args, named) => {
    const { body, isError } = await call('orch_compare_envs', args, LIVE_ENV)
    expect(isError).toBe(true)
    expect(body['error']).toContain(named)
  })

  it('fails a blueprint whose JD Edwards metadata could not be read', async () => {
    const ais = mockAis((path) =>
      path.includes('/datarequest/')
        ? { status: 400, body: { message: `no access for ${SESSION_TOKEN}` } }
        : undefined,
    )
    const args = { prompt: 'Check F41021 stock' }
    const { body, isError } = await call('orch_synthesize_blueprint', args, LIVE_ENV, ais)
    expect(isError).toBe(true)
    expect(body['error']).toContain('no access for [redacted]')
    expect(body['orchestration']).toBeUndefined()
    expect(ais.logouts()).toBe(1)
  })

  it('redacts the password from a sign-in failure', async () => {
    const ais = mockAis((path) =>
      path === '/jderest/v2/tokenrequest'
        ? { status: 401, body: { message: `rejected ${PASSWORD}` } }
        : undefined,
    )
    const { body, isError } = await call('orch_list_catalog', {}, LIVE_ENV, ais)
    expect(isError).toBe(true)
    expect(body).toEqual({ error: 'rejected [redacted]', provenance: 'live' })
  })

  it('reports a failed sign-out', async () => {
    const ais = mockAis((path) =>
      path.endsWith('/logout') ? { status: 500, body: {} } : undefined,
    )
    const { body, isError } = await call('orch_list_catalog', {}, LIVE_ENV, ais)
    expect(isError).toBe(true)
    expect(body['disconnectError']).toContain('sign-out')
  })
})

describe('orchestrator MCP local analysis tools', () => {
  it.each([
    ['orch_analyze_graph', { metaData: { orchestrationSteps: [] } }],
    ['orch_lint_groovy', { script: 'return [:]' }],
    ['orch_simulate_lex', { metaData: { lexDefinition: '{"structure":[],"statements":[]}' } }],
  ])('%s runs offline and never claims live provenance', async (name, args) => {
    const ais = mockAis()
    const { body } = await call(name, args, LIVE_ENV, ais)
    expect(body['provenance']).toBe('sample')
    expect(body['connection']).toEqual({ origin: 'local-input', environment: 'none' })
    expect(ais.paths).toEqual([])
  })
})

describe('studio-connection localhost TLS and .env.local loading', () => {
  it('merges .env.local defaults beneath explicit process env vars', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rondo-studio-env-'))
    try {
      const envFile = join(dir, '.env.local')
      writeFileSync(
        envFile,
        'AIS_URL=https://localhost:7077\nAIS_ENV=JPS920\nAIS_INSECURE_TLS=true\n',
        'utf8',
      )
      const merged = loadCliStudioEnv({ AIS_ENV: 'JDV920', UNDEFINED_KEY: undefined }, envFile)
      expect(merged['AIS_URL']).toBe('https://localhost:7077')
      expect(merged['AIS_ENV']).toBe('JDV920')
      expect(merged['AIS_INSECURE_TLS']).toBe('true')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('uses loopback-only insecure TLS fetch only when explicitly opted in for localhost', () => {
    const localOptIn = resolveStudioFetch('https://localhost:7077', {
      env: { AIS_INSECURE_TLS: 'true' },
    })
    expect(localOptIn).not.toBe(globalThis.fetch)

    const studioOptIn = resolveStudioFetch('https://127.0.0.1:7077', {
      env: { E1_STUDIO_INSECURE_TLS: 'true' },
    })
    expect(studioOptIn).not.toBe(globalThis.fetch)

    const localStrict = resolveStudioFetch('https://localhost:7077', {
      env: { AIS_INSECURE_TLS: 'false' },
    })
    expect(localStrict).toBe(globalThis.fetch)

    const remoteStrict = resolveStudioFetch('https://ais.example.test:7077', {
      env: { AIS_INSECURE_TLS: 'true' },
    })
    expect(remoteStrict).toBe(globalThis.fetch)

    const customFetch = (async () => Response.json({})) as unknown as typeof globalThis.fetch
    expect(
      resolveStudioFetch('https://localhost:7077', {
        env: { AIS_INSECURE_TLS: 'true' },
        fetch: customFetch,
      }),
    ).toBe(customFetch)
  })
})
