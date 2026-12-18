import { describe, expect, it, vi } from 'vite-plus/test'

import { AIS_AUTH_RESPONSE_BYTES_MAX, discoverOidcProvider } from './auth.ts'
import { createHttpOrchestrationClient } from './dev-proxy.ts'
import {
  type AisSessionExpiredError,
  createAisRestClient,
  OrchestrationTimeoutError,
  OutcomeUnknownError,
  sendAisJsonRequest,
  type FetchLike,
  type FetchResponseLike,
} from './index.ts'

const url = 'https://ais.example'
const label = 'REPORT'
const service = '/file/download.ais'
const binary = { responseType: 'binary' } as const

function reply(
  text: string,
  status = 200,
  headers: Record<string, string> = {},
): FetchResponseLike {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name) => headers[name] ?? null },
    text: async () => text,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  }
}

function rest(fetch: FetchLike, onSessionExpired?: (error: AisSessionExpiredError) => void) {
  return createAisRestClient({
    baseUrl: url,
    auth: { mode: 'bearer', getAccessToken: () => 'token', user: { userId: 'OP' } },
    fetch,
    onSessionExpired,
  })
}

function proxy(fetch: FetchLike) {
  return createHttpOrchestrationClient(url, { fetch })
}

describe('JSON body lifetime', () => {
  it.each(['AIS', 'OIDC timeout', 'OIDC cancellation'])(
    'bounds stalled reads after headers for %s',
    async (kind) => {
      vi.useFakeTimers()
      try {
        const started = Promise.withResolvers<void>()
        const body = Promise.withResolvers<string>()
        const controller = new AbortController()
        const aborted = vi.fn()
        const fetch: FetchLike = async (_, init) => ({
          ...reply(''),
          text: () => {
            init?.signal?.addEventListener?.('abort', aborted)
            started.resolve()
            return body.promise
          },
        })
        const options = { fetch, timeoutMs: 10 }
        const pending =
          kind === 'AIS'
            ? sendAisJsonRequest({ ...options, url, label, body: {} })
            : discoverOidcProvider(url, { ...options, signal: controller.signal })
        const result = pending.catch((error: unknown) => error)
        await started.promise
        if (kind === 'OIDC cancellation') {
          controller.abort()
        }
        await vi.advanceTimersByTimeAsync(10)
        const settled = await Promise.race([result, Promise.resolve('still reading')])
        body.resolve('{}')
        expect(aborted).toHaveBeenCalledOnce()
        if (kind === 'AIS') {
          expect(settled).toBeInstanceOf(OrchestrationTimeoutError)
        } else {
          expect(settled).toMatchObject({
            code: kind === 'OIDC cancellation' ? 'cancelled' : 'network',
            dispatch: 'sent',
          })
        }
      } finally {
        vi.useRealTimers()
      }
    },
  )

  const cause = new Error('reader dropped')
  const fetch = async () => ({
    ...reply(''),
    text: async () => {
      throw cause
    },
  })

  it('keeps a failed AIS body read after dispatch uncertain', async () => {
    const result = sendAisJsonRequest({ url, label, fetch, body: {} })
    await expect(result).rejects.toBeInstanceOf(OutcomeUnknownError)
    await expect(result).rejects.toMatchObject({ cause, code: 'uncertain', dispatch: 'sent' })
  })

  it('types an OIDC reader failure as a sent network failure', async () => {
    await expect(discoverOidcProvider(url, { fetch })).rejects.toMatchObject({
      cause,
      code: 'network',
      dispatch: 'sent',
    })
  })

  it('preserves OIDC size failures as protocol errors', async () => {
    await expect(
      discoverOidcProvider(url, {
        fetch: async () =>
          reply('', 200, { 'content-length': String(AIS_AUTH_RESPONSE_BYTES_MAX + 1) }),
      }),
    ).rejects.toMatchObject({ code: 'protocol', dispatch: 'sent', status: 200 })
  })

  it.each(['JSON', 'REST', 'bounded REST'])(
    'rejects whitespace on 200 and accepts explicit 204 for %s',
    async (kind) => {
      const send = (fetch: FetchLike) =>
        kind === 'JSON'
          ? sendAisJsonRequest({ url, label, fetch, body: {} })
          : rest(fetch).invoke(label, {}, kind === 'REST' ? {} : { responseBytesMax: 4 })
      await expect(send(async () => reply('   '))).rejects.toBeInstanceOf(OutcomeUnknownError)
      await expect(send(async () => reply('', 204))).resolves.toEqual({})
    },
  )
})

describe.each([
  ['REST', rest],
  ['proxy', proxy],
] as const)('%s downloads', (_, create) => {
  function download(response: FetchResponseLike, responseBytesMax?: number) {
    return create(async () => response).callAISService!(
      service,
      {},
      { ...binary, responseBytesMax },
    )
  }

  it('classifies an invalid-token JSON download as sent expiry', async () => {
    const response = reply('{"message":"Invalid Token"}', 200, {
      'content-type': 'application/json',
    })
    await expect(download(response)).rejects.toMatchObject({
      name: 'AisSessionExpiredError',
      status: 200,
      dispatch: 'sent',
    })
  })

  it('keeps JSON service errors out of file bytes', async () => {
    await expect(
      download(
        reply('{"jde__status":"ERROR"}', 200, {
          'content-type': 'application/json; charset=utf-8',
        }),
      ),
    ).rejects.toBeInstanceOf(OutcomeUnknownError)
  })

  it('reports a failed binary reader as unknown', async () => {
    const cause = new Error('disconnected')
    await expect(
      download({
        ...reply(''),
        arrayBuffer: async () => {
          throw cause
        },
      }),
    ).rejects.toMatchObject({
      name: 'OutcomeUnknownError',
      cause,
    })
  })

  it('applies the byte limit on streamless responses including the exact boundary', async () => {
    await expect(download(reply('ab'), 1)).rejects.toBeInstanceOf(OutcomeUnknownError)
    await expect(download(reply('ab'), 2)).resolves.toMatchObject({
      bytes: new Uint8Array([97, 98]),
    })
  })

  it('rejects excessive Content-Length before reading even with a larger negotiated limit', async () => {
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(0))
    const cancel = vi.fn(async () => undefined)
    const getReader = vi.fn()
    await expect(
      download(
        {
          ...reply('', 200, { 'content-length': '26214401' }),
          arrayBuffer,
          body: { cancel, getReader },
        },
        30_000_000,
      ),
    ).rejects.toBeInstanceOf(OutcomeUnknownError)
    expect(cancel).toHaveBeenCalledOnce()
    expect(getReader).not.toHaveBeenCalled()
    expect(arrayBuffer).not.toHaveBeenCalled()
  })

  it('assembles exact-limit chunks without a second read of the body', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce({ done: false, value: new Uint8Array([123]) })
      .mockResolvedValueOnce({ done: false, value: new Uint8Array([255]) })
      .mockResolvedValue({ done: true })
    const releaseLock = vi.fn()
    const response = { ...reply(''), body: { getReader: () => ({ read, releaseLock }) } }
    await expect(download(response, 2)).resolves.toMatchObject({
      bytes: new Uint8Array([123, 255]),
    })
    expect(releaseLock).toHaveBeenCalledOnce()
  })

  it('cancels on the first oversized chunk and releases the reader', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce({ done: false, value: new Uint8Array([1, 2]) })
      .mockResolvedValue({ done: true })
    const cancel = vi.fn(async () => undefined)
    const releaseLock = vi.fn()
    const response = { ...reply('ab'), body: { getReader: () => ({ read, cancel, releaseLock }) } }
    await expect(download(response, 1)).rejects.toBeInstanceOf(OutcomeUnknownError)
    expect(read).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalledOnce()
    expect(releaseLock).toHaveBeenCalledOnce()
  })
})

it('notifies the REST expiry observer once even for an unlabelled JSON download', async () => {
  const onExpired = vi.fn()
  const client = rest(async () => reply(' {"message":"Invalid Token"}'), onExpired)
  await expect(
    client.invokeWithFiles!(label, {}, null, { isDownload: true }),
  ).rejects.toMatchObject({
    code: 'expired',
    dispatch: 'sent',
  })
  expect(onExpired).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: 200 }))
})

it('honors direct orchestration download intent in one multipart request', async () => {
  const fetch = vi.fn(async () =>
    reply('%PDF', 200, {
      'content-type': 'application/pdf',
      'content-disposition': 'attachment; filename="report.pdf"',
    }),
  )
  await expect(
    rest(fetch).invokeWithFiles!(label, {}, null, { isDownload: true }),
  ).resolves.toEqual({
    bytes: new Uint8Array([37, 80, 68, 70]),
    mimeType: 'application/pdf',
    fileName: 'report.pdf',
  })
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    'https://ais.example/jderest/orchestrator/REPORT',
    expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ Accept: '*/*' }),
    }),
  )
})

it.each([
  [444, 'not-sent'],
  [200, 'sent'],
] as const)('preserves proxy expiry evidence on HTTP %i', async (status, dispatch) => {
  const client = proxy(async () =>
    reply(status === 444 ? '' : '{"message":"Invalid Token"}', status),
  )
  await expect(client.invoke(label, {})).rejects.toMatchObject({
    name: 'AisSessionExpiredError',
    status,
    dispatch,
  })
})
