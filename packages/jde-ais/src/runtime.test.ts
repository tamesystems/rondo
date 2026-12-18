import { JdeConfigurationError } from '@tamesystems/jde-wire'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { decodeJwtClaims } from './auth.ts'
import { parseLink } from './dev-proxy.ts'
import { createAisRestClient, describeError, errorMessage, type FetchLike } from './index.ts'
import { downloadMediaObjectFile, getMediaObjectText } from './media-objects.ts'
import { utf8Decode } from './runtime.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('parseLink', () => {
  it.each([
    'host:80:90',
    'host:',
    'host:1e2',
    '[::1]:65536',
    '[::1]:0',
    '[::1]:abc',
    '[::1]junk',
    '[1::2::3]',
  ])('rejects malformed authority %s', (authority) => {
    expect(() => parseLink({ U: 'https://' + authority }, 'U')).toThrow(
      'U must be an http or https URL',
    )
  })

  it.each([
    'http://host:80?x=1#ref',
    'https://[2001:db8::1]:65535/a?x=:80#part',
    'https://[::1]#ref',
  ])('preserves the entire link %s', (url) => {
    expect(parseLink({ U: url }, 'U')).toBe(url)
  })
})

describe('diagnostics', () => {
  it('normalizes line breaks before truncating the log line', () => {
    expect(describeError(new Error('line one\nline two'))).toBe('Error: line one line two')
    const error = new Error('a\r\nb\rc\u2028d\u2029e' + 'x'.repeat(500))
    error.name = 'One\nTwo'
    expect(describeError(error)).toBe(('One Two: a b c d e' + 'x'.repeat(500)).slice(0, 500))
  })

  it('falls back when a rejection has a throwing message getter', () => {
    const rejection = {
      get message(): string {
        throw new Error('unreadable')
      },
    }
    expect(errorMessage(rejection)).toBe('Unknown error')
    expect(describeError(rejection)).toBe('Unknown error')
  })

  it('handles unreadable error names and revoked proxies', () => {
    const error = Object.defineProperty(new Error('detail'), 'name', {
      get() {
        throw new Error('unreadable')
      },
    })
    expect(describeError(error)).toBe('detail')
    const { proxy, revoke } = Proxy.revocable({}, {})
    revoke()
    expect(describeError(proxy)).toBe('Unknown error')
    expect(errorMessage(proxy)).toBe('Unknown error')
  })
})

describe('UTF-8 without native codecs', () => {
  it('encodes isolated surrogates like TextEncoder', async () => {
    const data = '\ud800A\udfff é水😀'
    const expected = new TextEncoder().encode(data)
    vi.stubGlobal('TextEncoder', undefined)
    const reply = await downloadMediaObjectFile(
      { invoke: async () => ({}), callAISService: async () => ({ data }) },
      { moStructure: 'GT', moKey: ['1'], sequence: 1 },
    )
    expect(reply.bytes).toEqual(expected)
  })

  it.each([
    { bytes: [0xc2, 0x41] },
    { bytes: [0xf4, 0x90, 0x80, 0x80] },
    { bytes: [0xed, 0xa0, 0x80, 0xe0, 0x80, 0xaf, 0xc0, 0x80] },
    { bytes: [0xe2, 0x82, 0x41, 0xf0, 0x90, 0x80, 0x41] },
    { bytes: [0xf0, 0x9f, 0x98, 0x80, 0xe6, 0xb0, 0xb4, 0xc3, 0xa9] },
  ])('decodes claim bytes $bytes like TextDecoder', ({ bytes }) => {
    const payload = Buffer.concat([Buffer.from('{"sub":"'), Buffer.from(bytes), Buffer.from('"}')])
    const expected = new TextDecoder().decode(new Uint8Array(bytes))
    vi.stubGlobal('TextDecoder', undefined)
    expect(decodeJwtClaims('a.' + payload.toString('base64url') + '.c')).toEqual({ sub: expected })
  })

  it('strips only a leading BOM and replaces a truncated prefix once', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 0xf0, 0x90, 0x80])
    const expected = new TextDecoder().decode(bytes)
    vi.stubGlobal('TextDecoder', undefined)
    expect(utf8Decode(bytes)).toBe(expected)
  })
})

function readNote(text: unknown) {
  return getMediaObjectText(
    { invoke: async () => ({}), callAISService: async () => ({ text }) },
    'GT',
    ['1'],
  )
}

it('treats excessive display nesting as malformed but reads ordinary wrappers', async () => {
  const deep: unknown = JSON.parse('{"value":'.repeat(20000) + '"hidden"' + '}'.repeat(20000))
  await expect(readNote(deep)).resolves.toBe('')
  await expect(readNote({ value: { internalValue: ' note ' } })).resolves.toBe('note')
  await expect(readNote({ internalValue: 0 })).resolves.toBe('0')
})

it('treats cyclic display wrappers as malformed', async () => {
  const cycle: Record<string, unknown> = {}
  cycle['internalValue'] = cycle
  await expect(readNote(cycle)).resolves.toBe('')
})

function uploader(fetch: FetchLike) {
  return createAisRestClient({
    auth: {
      mode: 'token',
      session: {
        version: 1,
        endpoint: 'https://ais.example',
        deviceName: 'test',
        token: 'test',
        user: { userId: 'A' },
      },
    },
    fetch,
  })
}

function acceptingFetch() {
  return vi.fn<FetchLike>(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => '{}',
  }))
}

const boundary = '----jdeAisBoundary7MA4YWxkTrZu0gW'
const file = {
  fieldName: 'file',
  fileName: 'note.bin',
  mimeType: 'application/octet-stream',
  bytes: new Uint8Array([1]),
}

describe('manual multipart uploads', () => {
  it('round trips a delimiter line inside a binary attachment', async () => {
    const bytes = Buffer.from('\0\r\n--' + boundary + '\r\ntrailing bytes\xff', 'latin1')
    const fetch = acceptingFetch()
    vi.stubGlobal('FormData', undefined)
    await uploader(fetch).callAISService!(
      '/file/upload.ais',
      { note: 'hello' },
      { payloadField: 'moAdd', files: [{ ...file, bytes }] },
    )
    vi.unstubAllGlobals()
    const init = fetch.mock.calls[0]![1]!
    const headers = init.headers as Record<string, string>
    const form = await new Response(init.body as Uint8Array<ArrayBuffer>, { headers }).formData()
    if (!('get' in form) || typeof form.get !== 'function') {
      throw new Error('Expected a readable multipart form')
    }
    expect(JSON.parse(String(form.get('moAdd')))).toMatchObject({ note: 'hello' })
    const attachment = form.get('file') as File
    expect(attachment.name).toBe('note.bin')
    expect(Buffer.from(await attachment.arrayBuffer())).toEqual(bytes)
  })

  it('keeps the boundary out of JSON and accepts media type parameters', async () => {
    const fetch = acceptingFetch()
    vi.stubGlobal('FormData', undefined)
    await uploader(fetch).callAISService!(
      '/file/upload.ais',
      { note: boundary },
      { files: [{ ...file, mimeType: 'text/plain; charset="UTF-8"' }] },
    )
    const headers = fetch.mock.calls[0]![1]!.headers as Record<string, string>
    const selected = headers['Content-Type']!.split('boundary=')[1]!
    expect(selected).toBeTruthy()
    expect(boundary).not.toContain(selected)
  })

  it.each([
    { payloadField: 'input"\r\nExtra: yes' },
    { fieldName: 'file"' },
    { fileName: 'a\\' },
    { fileName: 'a\r\nb' },
    { mimeType: 'text/plain\r\nExtra: yes' },
    { mimeType: 'invalid' },
    { mimeType: 'text/plain; charset="unterminated' },
    { fileName: ' ' },
  ])('rejects malformed headers before dispatch %j', async (overrides) => {
    const fetch = acceptingFetch()
    vi.stubGlobal('FormData', undefined)
    await expect(
      uploader(fetch).callAISService!(
        '/file/upload.ais',
        {},
        {
          payloadField: 'payloadField' in overrides ? overrides.payloadField : 'input',
          files: [{ ...file, ...overrides }],
        },
      ),
    ).rejects.toBeInstanceOf(JdeConfigurationError)
    expect(fetch).not.toHaveBeenCalled()
  })
})
