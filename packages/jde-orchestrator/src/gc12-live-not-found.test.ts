import { describe, expect, it } from 'vite-plus/test'

import { compareEnvironmentClosure } from './env-compare.ts'
import { createStudioReadClient } from './studio.ts'

function statusTextFor(status: number): string {
  if (status === 404) {
    return 'Not Found'
  }
  if (status === 403) {
    return 'Forbidden'
  }
  return 'OK'
}

function jsonResponse(status: number, body: unknown) {
  const text = JSON.stringify(body)
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: statusTextFor(status),
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
    json: async () => body,
  }
}

describe('GC-12.3: Live Studio getSingleUdo UDO_NOT_FOUND classification vs 403/5xx', () => {
  const sourceClient = createStudioReadClient({
    session: {
      endpoint: 'https://dv-ais.example.com',
      environment: 'JDV920',
      username: 'BA1',
      role: '*ALL',
      token: 'dv-token',
    },
    fetch: async (url) => {
      if (url.includes('/udo/getSingle/ORCH/ORCH_NEW_FEATURE')) {
        return jsonResponse(200, {
          omwObjectName: 'ORCH_NEW_FEATURE',
          name: 'New Feature',
          udoType: 'ORCH',
          status: '08',
          metaData: { name: 'New Feature', orchestrationSteps: [] },
        })
      }
      if (url.includes('/udo/dependencies/')) {
        return jsonResponse(200, [])
      }
      return jsonResponse(404, { message: 'Not found' })
    },
  })

  it('GC-12.3: classifies live HTTP 404 on target /udo/getSingle as missing_in_target + create', async () => {
    const target404 = createStudioReadClient({
      session: {
        endpoint: 'https://py-ais.example.com',
        environment: 'JPY920',
        username: 'BA1',
        role: '*ALL',
        token: 'py-token',
      },
      fetch: async () => jsonResponse(404, { message: 'UDO not found' }),
    })

    const report = await compareEnvironmentClosure({
      sourceClient,
      targetClient: target404,
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_NEW_FEATURE',
    })
    expect(report.entries).toHaveLength(1)
    expect(report.entries[0]?.status).toBe('missing_in_target')
    expect(report.manifest.objectsToPromote[0]?.action).toBe('create')
    expect(report.hazards.some((h) => h.code === 'ENV_READ_DENIED')).toBe(false)
  })

  it('GC-12.3: keeps live HTTP 403 as ENV_READ_DENIED and HTTP 500 as read failure (never missing_in_target)', async () => {
    const target403 = createStudioReadClient({
      session: {
        endpoint: 'https://py-ais.example.com',
        environment: 'JPY920',
        username: 'BA1',
        role: '*ALL',
        token: 'py-token',
      },
      fetch: async () => jsonResponse(403, { message: 'Forbidden' }),
    })

    const report403 = await compareEnvironmentClosure({
      sourceClient,
      targetClient: target403,
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_NEW_FEATURE',
    })
    expect(report403.readyToPromote).toBe(false)
    expect(report403.entries.some((e) => e.status === 'missing_in_target')).toBe(false)

    const target500 = createStudioReadClient({
      session: {
        endpoint: 'https://py-ais.example.com',
        environment: 'JPY920',
        username: 'BA1',
        role: '*ALL',
        token: 'py-token',
      },
      fetch: async () => jsonResponse(500, { message: 'Internal Server Error' }),
    })
    const report500 = await compareEnvironmentClosure({
      sourceClient,
      targetClient: target500,
      rootUdoType: 'ORCH',
      rootOmwObjectName: 'ORCH_NEW_FEATURE',
    })
    expect(report500.readyToPromote).toBe(false)
    expect(report500.entries.some((e) => e.status === 'missing_in_target')).toBe(false)
  })
})
