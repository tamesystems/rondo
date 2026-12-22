// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vite-plus/test'
import { connectStandaloneAis } from './DirectAisConnectModal.tsx'
import { buildDirectStudioClients } from './studio-auth.ts'

afterEach(() => vi.unstubAllGlobals())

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
