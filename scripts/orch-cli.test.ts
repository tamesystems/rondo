import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { runOrchCli } from './orch-cli.ts'

const PASSWORD = 'pw-"quoted"-S3cret'
const SESSION_TOKEN = 'session-token-9f8e7d6c'

const LIVE_ENV = {
  E1_STUDIO_URL: 'https://ais.example.test/jderest',
  E1_STUDIO_ENV: 'JDV920',
  E1_STUDIO_USERNAME: 'TESTUSER',
  E1_STUDIO_PASSWORD: PASSWORD,
}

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

// Minimal AIS: token sign-in, sign-out and the Studio read routes the CLI uses.
function mockAis(override: (path: string) => Override | undefined = () => undefined) {
  const paths: string[] = []
  const fetch = async (url: string, init?: { readonly body?: unknown }): Promise<Response> => {
    const path = new URL(url).pathname
    paths.push(path)
    const forced = override(path)
    if (forced) {
      return Response.json(forced.body, { status: forced.status })
    }
    if (path === '/jderest/v2/tokenrequest') {
      const sent = JSON.parse(String(init?.body)) as { username: string; environment: string }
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
    return Response.json({ message: 'no such route' }, { status: 404 })
  }
  return { fetch, paths }
}

let dir = ''
let stdout = ''
let stderr = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orch-cli-'))
  stdout = ''
  stderr = ''
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    stdout += String(chunk)
    return true
  })
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderr += String(chunk)
    return true
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

function run(argv: readonly string[], env: Record<string, string> = {}, ais = mockAis()) {
  stdout = ''
  stderr = ''
  return runOrchCli([...argv, `--dir=${dir}`], { env, fetch: ais.fetch })
}

function expectNoSecrets(): void {
  for (const text of [stdout, stderr]) {
    expect(text).not.toContain(PASSWORD)
    expect(text).not.toContain(JSON.stringify(PASSWORD).slice(1, -1))
    expect(text).not.toContain(SESSION_TOKEN)
  }
}

const orchFile = () => join(dir, 'orchestration', 'ORCH_LIVE_1.udo.json')

describe('orch-cli live mode without configuration', () => {
  it.each(['pull', 'diff'])('%s fails closed instead of reading sample data', async (command) => {
    const ais = mockAis()
    expect(await run([command], {}, ais)).not.toBe(0)
    expect(stderr).toContain('provenance: live')
    expect(stderr).toContain('E1_STUDIO_URL')
    expect(stdout).not.toContain('Pulled')
    expect(stdout).not.toContain('No drift')
    expect(ais.paths).toEqual([])
  })

  it.each(['E1_STUDIO_URL', 'E1_STUDIO_ENV', 'E1_STUDIO_USERNAME', 'E1_STUDIO_PASSWORD'] as const)(
    'fails closed without %s',
    async (missing) => {
      const ais = mockAis()
      const env: Record<string, string> = { ...LIVE_ENV }
      delete env[missing]
      expect(await run(['pull', '--live'], env, ais)).not.toBe(0)
      expect(stderr).toContain(missing)
      expect(ais.paths).toEqual([])
      expectNoSecrets()
    },
  )

  it('refuses a relative gateway path', async () => {
    const ais = mockAis()
    const env = { ...LIVE_ENV, E1_STUDIO_URL: '/api/studio' }
    expect(await run(['pull'], env, ais)).not.toBe(0)
    expect(stderr).toContain('https://')
    expect(ais.paths).toEqual([])
  })

  it('refuses --sample together with --live', async () => {
    expect(await run(['pull', '--sample', '--live'])).not.toBe(0)
    expect(existsSync(orchFile())).toBe(false)
  })

  it.each(['verify', 'push'])('%s only checks local files, so it refuses --live', async (cmd) => {
    expect(await run([cmd, '--live', '--env=JDV920'])).not.toBe(0)
    expect(stderr).toContain('local files')
  })

  it('push requires an explicit target environment', async () => {
    expect(await run(['push'])).not.toBe(0)
    expect(stderr).toContain('--env=')
    expect(stdout).not.toContain('JDV920')
  })
})

describe('orch-cli sample mode', () => {
  it('stamps pull and diff with sample provenance and per-family coverage', async () => {
    const ais = mockAis()
    expect(await run(['pull', '--sample'], LIVE_ENV, ais)).toBe(0)
    expect(stdout).toContain('provenance: sample')
    expect(stdout).toContain('origin: offline://studio-sandbox')
    expect(stdout).toContain('environment: SANDBOX')
    expect(stdout).toContain('coverage orchestration: ok')

    expect(await run(['diff', '--sample'], LIVE_ENV, ais)).toBe(0)
    expect(stdout).toContain('provenance: sample')
    expect(stdout).toContain('coverage orchestration: ok')
    expect(stdout).toContain('No drift')
    expect(ais.paths).toEqual([])
  })

  it('writes one JSON document with --json', async () => {
    expect(await run(['pull', '--sample', '--json'])).toBe(0)
    const reply = JSON.parse(stdout) as Record<string, unknown>
    expect(reply).toMatchObject({
      command: 'pull',
      ok: true,
      provenance: 'sample',
      origin: 'offline://studio-sandbox',
      environment: 'SANDBOX',
    })
    expect(reply['coverage']).toContainEqual(
      expect.objectContaining({ scope: 'orchestration', status: 'ok' }),
    )
  })

  it.each(['verify', 'push'])('%s stamps local workspace provenance', async (command) => {
    expect(await run([command, '--env=JDV920', '--json'])).toBe(0)
    expect(JSON.parse(stdout)).toMatchObject({
      provenance: 'sample',
      origin: 'local-workspace',
      environment: 'none',
    })
  })
})

describe('orch-cli live mode', () => {
  it('pulls and diffs through a signed-in session, then signs out', async () => {
    const ais = mockAis()
    expect(await run(['pull'], LIVE_ENV, ais)).toBe(0)
    expect(stdout).toContain('provenance: live')
    expect(stdout).toContain('origin: https://ais.example.test')
    expect(stdout).toContain('environment: JDV920')
    expect(stdout).toContain('coverage orchestration: ok')
    expect(stdout).toContain('coverage logic_extension: empty')
    expect(readFileSync(orchFile(), 'utf8')).toContain('LiveOrch')
    expect(ais.paths.at(-1)).toBe('/jderest/v2/tokenrequest/logout')
    expectNoSecrets()

    expect(await run(['diff'], LIVE_ENV, ais)).toBe(0)
    expect(stdout).toContain('provenance: live')
    expect(stdout).toContain('coverage orchestration: ok')
    expect(stdout).toContain('No drift')
    expect(ais.paths.at(-1)).toBe('/jderest/v2/tokenrequest/logout')
    expectNoSecrets()
  })

  it('reads the AIS_* names and marks a pre-issued token environment as unconfirmed', async () => {
    const ais = mockAis()
    const env = {
      AIS_URL: 'https://ais.example.test',
      AIS_ENV: 'JPS920',
      AIS_USERNAME: 'TESTUSER',
      AIS_TOKEN: SESSION_TOKEN,
    }
    expect(await run(['pull'], env, ais)).toBe(0)
    expect(stdout).toContain('environment: JPS920 (not confirmed by AIS)')
    expect(ais.paths.some((path) => path.includes('tokenrequest'))).toBe(false)
    expectNoSecrets()
  })

  it('reports changed and unlisted local UDOs', async () => {
    expect(await run(['pull'], LIVE_ENV)).toBe(0)
    const envelope = JSON.parse(readFileSync(orchFile(), 'utf8')) as Record<string, unknown>
    writeFileSync(
      orchFile(),
      JSON.stringify({ ...envelope, metaData: { name: 'LiveOrch', shortDesc: 'edited' } }),
    )
    writeFileSync(
      join(dir, 'orchestration', 'ORCH_LOCAL.udo.json'),
      JSON.stringify({ ...envelope, omwObjectName: 'ORCH_LOCAL' }),
    )
    expect(await run(['diff'], LIVE_ENV)).toBe(0)
    expect(stdout).toContain('M  orchestration/ORCH_LIVE_1')
    expect(stdout).toContain('A  orchestration/ORCH_LOCAL')
  })

  it('reports a failed read as unknown, never as a new local UDO', async () => {
    expect(await run(['pull'], LIVE_ENV)).toBe(0)
    const ais = mockAis((path) =>
      path.includes('/getSingle/')
        ? { status: 400, body: { message: `bad token ${SESSION_TOKEN} for ${PASSWORD}` } }
        : undefined,
    )
    expect(await run(['diff'], LIVE_ENV, ais)).not.toBe(0)
    expect(stdout).toContain('?  orchestration/ORCH_LIVE_1')
    expect(stdout).toContain('[redacted]')
    expect(stdout).not.toContain('A  orchestration')
    expect(stdout).not.toContain('No drift')
    expect(ais.paths.at(-1)).toBe('/jderest/v2/tokenrequest/logout')
    expectNoSecrets()
  })

  it('exits non-zero when a family is denied, and says which', async () => {
    const ais = mockAis((path) =>
      path === '/jderest/studio/udo/getTreeList/ORCH' ? { status: 403, body: {} } : undefined,
    )
    expect(await run(['pull'], LIVE_ENV, ais)).not.toBe(0)
    expect(stdout).toContain('coverage orchestration: denied')
    expect(ais.paths.at(-1)).toBe('/jderest/v2/tokenrequest/logout')
  })

  it('redacts the password from a sign-in failure', async () => {
    const ais = mockAis((path) =>
      path === '/jderest/v2/tokenrequest'
        ? { status: 401, body: { message: `rejected ${PASSWORD}` } }
        : undefined,
    )
    expect(await run(['pull'], LIVE_ENV, ais)).not.toBe(0)
    expect(stderr).toContain('provenance: live')
    expect(stderr).toContain('rejected [redacted]')
    expectNoSecrets()
  })

  it('redacts the session token from a failed pull and still signs out', async () => {
    const ais = mockAis((path) =>
      path.includes('/getSingle/')
        ? { status: 400, body: { message: `token ${SESSION_TOKEN}` } }
        : undefined,
    )
    expect(await run(['pull'], LIVE_ENV, ais)).not.toBe(0)
    expect(stderr).toContain('token [redacted]')
    expect(ais.paths.at(-1)).toBe('/jderest/v2/tokenrequest/logout')
    expectNoSecrets()
  })

  it('reports both a failed pull and a failed sign-out, in one JSON document', async () => {
    const ais = mockAis((path) => {
      if (path.includes('/getSingle/')) {
        return { status: 400, body: { message: 'object is locked' } }
      }
      return path.endsWith('/logout') ? { status: 500, body: {} } : undefined
    })
    expect(await run(['pull', '--json'], LIVE_ENV, ais)).not.toBe(0)
    const reply = JSON.parse(stdout) as { ok: boolean; provenance: string; errors: string[] }
    expect(reply.ok).toBe(false)
    expect(reply.provenance).toBe('live')
    expect(reply.errors).toEqual([
      'object is locked',
      expect.stringContaining('sign-out') as unknown,
    ])
  })

  it('exits non-zero when sign-out fails', async () => {
    const ais = mockAis((path) =>
      path.endsWith('/logout') ? { status: 500, body: {} } : undefined,
    )
    expect(await run(['pull'], LIVE_ENV, ais)).not.toBe(0)
    expect(stderr).toContain('sign-out')
    expectNoSecrets()
  })

  it('includes source/target environment and endpoint provenance in compare JSON output', async () => {
    expect(await run(['compare', '--sample', '--id=ORCH_SAMPLE_1', '--json'], {})).toBe(0)
    const reply = JSON.parse(stdout) as {
      ok: boolean
      sourceEnvironment?: string
      targetEnvironment?: string
      targetEndpoint?: string
    }
    expect(reply.sourceEnvironment).toBeTruthy()
    expect(reply.targetEnvironment).toBeTruthy()
    expect(reply.targetEndpoint).toBeTruthy()
  })

  it('enforces --fail-on-drift on chain compare even without --overlay-policy', async () => {
    const code = await run(
      [
        'compare',
        '--sample',
        '--id=ORCH_SAMPLE_1',
        '--chain=JPY920,JPD920',
        '--fail-on-drift',
        '--json',
      ],
      {},
    )
    const reply = JSON.parse(stdout) as {
      hasUnexpectedDrift?: boolean
      stageOverlays?: unknown[]
      targetEnvironments?: string[]
    }
    expect(Array.isArray(reply.stageOverlays)).toBe(true)
    expect(reply.stageOverlays?.length).toBeGreaterThan(0)
    expect(reply.targetEnvironments).toEqual(['JPY920', 'JPD920'])
    if (reply.hasUnexpectedDrift) {
      expect(code).toBe(1)
    }
  })
})
