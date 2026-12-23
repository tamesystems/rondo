// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { isSameDirectConnectionScope, shouldHandleDirectConnectionExpiry } from './App.tsx'
import { connectStandaloneAis, type DirectAisConnection } from './DirectAisConnectModal.tsx'
import { buildDirectStudioClients } from './studio-auth.ts'

afterEach(() => vi.unstubAllGlobals())

function fakeDirectConnection(overrides: {
  readonly endpoint?: string
  readonly userId?: string
  readonly environment?: string
  readonly role?: string
}): DirectAisConnection {
  return {
    mode: 'token',
    endpoint: overrides.endpoint ?? 'https://ais.example.com',
    enterpriseOne: {
      user: {
        userId: overrides.userId ?? 'OP1',
        environment: overrides.environment ?? 'JDV920',
        ...(overrides.role !== undefined ? { role: overrides.role } : {}),
      },
      client: { invoke: async () => ({}) },
    },
  }
}

it('includes effective role in same-scope reauth and ignores expiry callbacks from replaced connections', () => {
  const defaultRoleConn = fakeDirectConnection({})
  const starAllConn = fakeDirectConnection({ role: '*ALL' })
  const clerkConn = fakeDirectConnection({ role: 'CLERK' })
  const clerkReauthConn = fakeDirectConnection({ role: 'CLERK' })
  const approverConn = fakeDirectConnection({ role: 'APPROVER' })

  expect(isSameDirectConnectionScope(defaultRoleConn, starAllConn)).toBe(true)
  expect(isSameDirectConnectionScope(clerkConn, clerkReauthConn)).toBe(true)
  expect(isSameDirectConnectionScope(clerkConn, approverConn)).toBe(false)
  expect(isSameDirectConnectionScope(defaultRoleConn, approverConn)).toBe(false)

  expect(shouldHandleDirectConnectionExpiry(clerkConn, clerkConn)).toBe(true)
  expect(shouldHandleDirectConnectionExpiry(approverConn, clerkConn)).toBe(false)
  expect(shouldHandleDirectConnectionExpiry(undefined, clerkConn)).toBe(false)
})

it.each([undefined, null, '', '  ', 'JPY920', 'JPD920', 'JDV920'])(
  'keeps AIS login environment %j bound to Studio write authorization',
  async (environment) => {
    const login = vi.fn(async () =>
      Response.json({ username: 'BA', userInfo: { token: 'test' }, environment }),
    )
    const connection = await connectStandaloneAis({
      baseUrl: 'https://ais.example.com',
      mode: 'token',
      username: 'BA',
      password: 'test',
      fetch: login,
    })
    const transport = vi.fn(async () => Response.json({}))
    vi.stubGlobal('fetch', transport)
    const { readClient, writeClient } = buildDirectStudioClients(connection.tokenSession!, vi.fn())
    expect(readClient.environment).toBe(environment?.trim() ?? '')
    expect(writeClient.environment).toBe(readClient.environment)
    expect(writeClient.canWriteInEnvironment).toBe(environment === 'JDV920')
    if (environment !== 'JDV920') {
      await expect(writeClient.stageImportFile('test.zip', 'test', 'data')).rejects.toThrow(
        /blocked/,
      )
      await expect(writeClient.commitStagedImport('test', ['A'])).rejects.toThrow(/blocked/)
      await expect(writeClient.deleteNote('ORCH', 'A', { noteSequence: 1 })).rejects.toThrow(
        /blocked/,
      )
      expect(transport).not.toHaveBeenCalled()
    }
    expect(login).toHaveBeenCalledOnce()
  },
)
