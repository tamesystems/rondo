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
    expect(report403.hazards.map((h) => h.code)).toContain('ENV_READ_DENIED')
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
    expect(report500.hazards.map((h) => h.code)).toContain('ENV_READ_FAILED')
    expect(report500.entries.some((e) => e.status === 'missing_in_target')).toBe(false)
  })
})

const session = {
  endpoint: 'https://py-ais.example.com',
  environment: 'JPY920',
  username: 'BA1',
  role: '*ALL',
  token: 'py-token',
}

function compareReply(status: number, body: unknown, id = 'BRANCH_504') {
  const targetClient = createStudioReadClient({
    session,
    fetch: async (url) =>
      url.includes('/dependencies/')
        ? Response.json({ uses: [], usedBy: [] })
        : new Response(typeof body === 'string' && status === 404 ? body : JSON.stringify(body), {
            status,
          }),
  })
  return compareEnvironmentClosure({
    sourceClient: {
      ...targetClient,
      environment: 'JDV920',
      async getSingleUdo() {
        return { udoType: 'ORCH', omwObjectName: id, name: id, lifecycle: 'shared', metaData: {} }
      },
    },
    targetClient,
    rootUdoType: 'ORCH',
    rootOmwObjectName: id,
  })
}

it('rejects ambiguous HTTP 200 and 404 absence claims including returned records', async () => {
  for (const status of [200, 404]) {
    for (const body of [
      ...[
        'Session not found',
        'User not found',
        'ORA-00942: table or view does not exist',
        'UDO ORCH/OTHER not found',
        'Service Unavailable',
        'Internal Server Error',
        '<html>Login</html>',
        'Access denied',
        'MY_BRANCH_504 not found',
      ].flatMap((message) => [message, { message }]),
      ...[
        { httpStatus: 403 },
        { httpStatusCode: 500 },
        { status: 'HTTP 500' },
        { status: 'UNAVAILABLE' },
        { statusCode: 408 },
        { code: 'SOME_FAILURE' },
        { errorCode: 'EACCES' },
        { accessDenied: true },
        { error_code: 'SOME_FAILURE' },
        { exceptionClass: 'Unauthorized' },
        { exception: 'failure' },
        { detail: 'Insufficient privileges' },
        { error: 'Internal Server Error' },
        { error: {} },
        { detail: [] },
        { cause: {} },
        { errors: [] },
        { data: {} },
        { ok: true },
        { success: 0 },
        { udoType: 'SREQ' },
        { omwObjectName: 'OTHER' },
        { path: [] },
        { path: '/jderest/studio/udo/getSingle/ORCH/OTHER' },
        { path: '/login?error=access_denied' },
        { path: '/error/403/forbidden' },
        { path: '/error/403/forbidden/ORCH/A' },
        { path: '/udo/getSingle' },
        { path: 'HTTP 503 Service Unavailable' },
        { timestamp: false },
        { timestamp: Number.NaN },
        { timestamp: 'Access denied for user' },
        { metaData: {} },
        { activeObject: { metaData: {} } },
        { udo: {} },
      ].map((extra) => ({ message: 'UDO not found', ...extra })),
      { code: 404 },
      { status: 'Not Found' },
      [{ message: 'Not Found' }],
      {},
      null,
    ]) {
      const report = await compareReply(status, body)
      expect(report.entries[0]?.status, JSON.stringify({ status, body })).toBe('unverified')
      expect(report.manifest.objectsToPromote).toEqual([])
      expect(report.readyToPromote).toBe(false)
    }
  }
  expect((await compareReply(200, '')).readyToPromote).toBe(false)
})

it('accepts only affirmative absence for matching UDO identifiers even with status-like names', async () => {
  for (const status of [200, 404]) {
    for (const id of ['BRANCH_504', 'UPDATE_USER_PERMISSIONS']) {
      for (const body of [
        'UDO ORCH/' + id + ' not found',
        { message: 'UDO not found', omwObjectName: id, udoType: 'ORCH' },
        { code: 404, message: 'UDO not found' },
        { status: 404, error: 'Not Found', path: '/studio/ORCH/' + id },
        {
          message: 'HTTP 404: The object "' + id + '" was not found in Studio.',
          statusCode: '404',
          timestamp: 123,
          success: false,
        },
        { detail: 'ORCH:' + id + ' does not exist.', errorCode: 'udo_not_found', ok: false },
        { message: 'No UDO found', code: 'not_found', status: 'Not Found' },
      ]) {
        const report = await compareReply(status, body, id)
        expect(report.entries[0]?.status, JSON.stringify(body)).toBe('missing_in_target')
        expect(report.manifest.objectsToPromote[0]?.action).toBe('create')
        expect(report.readyToPromote).toBe(true)
      }
    }
  }
  const plain = createStudioReadClient({
    session,
    fetch: async () => new Response('UDO ORCH/UPDATE_USER_PERMISSIONS not found'),
  })
  await expect(plain.getSingleUdo('ORCH', 'UPDATE_USER_PERMISSIONS')).rejects.toMatchObject({
    code: 'UDO_NOT_FOUND',
  })
  expect((await compareReply(404, '  ')).entries[0]?.status).toBe('missing_in_target')
})

it('preserves session expiry through nested error responses and notifies once', async () => {
  for (const status of [404, 403, 408]) {
    for (const message of ['Invalid token', 'SESSION_EXPIRED']) {
      const notified: Error[] = []
      const client = createStudioReadClient({
        session,
        onSessionExpired: (error) => notified.push(error),
        fetch: async () => Response.json({ response: { errors: [{ message }] } }, { status }),
      })
      const failure = await client.getSingleUdo('ORCH', 'A').catch((error: unknown) => error)
      expect(failure).toMatchObject({ name: 'AisSessionExpiredError', status })
      expect(notified).toEqual([failure])
    }
  }
})

it('cancels an oversized 404 stream before a valid absence prefix can be trusted', async () => {
  let cancelled = false
  const client = createStudioReadClient({
    session,
    fetch: async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('Not Found'.padEnd(256 * 1024)))
            controller.enqueue(new Uint8Array([32]))
          },
          cancel() {
            cancelled = true
          },
        }),
        { status: 404 },
      ),
  })
  await expect(client.getSingleUdo('ORCH', 'A')).rejects.toMatchObject({ code: 'ENV_READ_FAILED' })
  expect(cancelled).toBe(true)
})

it('retains denial and timeout evidence even when the response also says not found', async () => {
  for (const status of [200, 404]) {
    for (const [error, code] of [
      ['EPERM', 'ENV_READ_DENIED'],
      ['ETIMEDOUT', 'ENV_READ_TIMEOUT'],
    ]) {
      const report = await compareReply(status, { message: 'Not found', cause: { error } })
      expect(report.hazards.map((h) => h.code)).toEqual([code])
    }
  }
})
