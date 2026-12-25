import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  createLocalhostInsecureCurlFetch,
  isLocalhostHttpUrl,
  isLocalhostUrl,
  parseDotEnvFile,
  resolveLocalhostFetch,
} from './live-jde-transport.ts'

let dir = ''

afterEach(() => {
  if (dir !== '') {
    rmSync(dir, { recursive: true, force: true })
    dir = ''
  }
})

describe('live-jde-transport helpers', () => {
  it('parses .env files with comments, blanks, and quoted values', () => {
    dir = mkdtempSync(join(tmpdir(), 'live-jde-env-'))
    const file = join(dir, '.env.local')
    writeFileSync(
      file,
      [
        '# comment',
        '',
        'AIS_URL=https://localhost:7077',
        'AIS_ENV="JPS920"',
        "AIS_USER='JDE'",
        'INVALID_LINE_NO_EQUALS',
      ].join('\n'),
      'utf8',
    )
    expect(parseDotEnvFile(file)).toEqual({
      AIS_URL: 'https://localhost:7077',
      AIS_ENV: 'JPS920',
      AIS_USER: 'JDE',
    })
    expect(parseDotEnvFile(join(dir, 'missing.env'))).toEqual({})
  })

  it('recognizes only loopback hosts for localhost URL checks', () => {
    expect(isLocalhostUrl('https://localhost:7077')).toBe(true)
    expect(isLocalhostUrl('http://127.0.0.1:8080/jderest')).toBe(true)
    expect(isLocalhostUrl('https://[::1]:7077')).toBe(true)
    expect(isLocalhostUrl('https://localhost.evil.test:7077')).toBe(false)
    expect(isLocalhostUrl('https://ais.example.com')).toBe(false)
    expect(isLocalhostUrl('not-a-url')).toBe(false)

    expect(isLocalhostHttpUrl('http://localhost:7077')).toBe(true)
    expect(isLocalhostHttpUrl('http://127.0.0.1:7077')).toBe(true)
    expect(isLocalhostHttpUrl('https://localhost:7077')).toBe(false)
    expect(isLocalhostHttpUrl('http://ais.example.com')).toBe(false)
  })

  it('refuses insecure TLS transport for non-localhost endpoints', async () => {
    expect(resolveLocalhostFetch('https://ais.example.com', true)).toBe(globalThis.fetch)
    expect(resolveLocalhostFetch('https://localhost:7077', false)).toBe(globalThis.fetch)
    expect(resolveLocalhostFetch('https://localhost:7077', true)).not.toBe(globalThis.fetch)

    const insecureFetch = createLocalhostInsecureCurlFetch()
    await expect(insecureFetch('https://ais.example.com/jderest')).rejects.toThrow(
      'Refusing insecure TLS for non-localhost URL',
    )
  })
})
