import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

// Shared local `.env.local` reader and localhost-only transport helpers for live JDE scripts.

const LOCALHOST_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

export function parseDotEnvFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) {
    return {}
  }
  const out: Record<string, string> = {}
  for (const rawLine of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) {
      continue
    }
    const eq = line.indexOf('=')
    if (eq <= 0) {
      continue
    }
    const key = line.slice(0, eq).trim()
    let val = line.slice(eq + 1).trim()
    if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
      val = val.slice(1, -1)
    }
    out[key] = val
  }
  return out
}

export function isLocalhostUrl(rawUrl: string): boolean {
  try {
    const { hostname } = new URL(rawUrl)
    return LOCALHOST_HOSTS.has(hostname.toLowerCase())
  } catch {
    return false
  }
}

export function isLocalhostHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'http:' && LOCALHOST_HOSTS.has(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

function extractRequestUrlString(input: string | URL | Request): string {
  if (typeof input === 'string') {
    return input
  }
  if (input instanceof URL) {
    return input.href
  }
  return input.url
}

export function createLocalhostInsecureCurlFetch(): typeof globalThis.fetch {
  return async (input, init) => {
    const url = extractRequestUrlString(input)
    if (!isLocalhostUrl(url)) {
      throw new Error(`Refusing insecure TLS for non-localhost URL: ${url}`)
    }
    const method = (init?.method ?? 'GET').toUpperCase()
    const args: string[] = ['-sS', '-k', '-w', '\n%{http_code}', '-X', method]
    for (const [k, v] of new Headers(init?.headers).entries()) {
      args.push('-H', `${k}: ${v}`)
    }
    const bodyText = typeof init?.body === 'string' ? init.body : undefined
    if (bodyText !== undefined) {
      args.push('--data-binary', '@-')
    }
    args.push(url)
    const raw = execFileSync('curl', args, {
      encoding: 'utf8',
      input: bodyText,
      maxBuffer: 16 * 1024 * 1024,
    })
    const split = raw.lastIndexOf('\n')
    const body = split >= 0 ? raw.slice(0, split) : ''
    const status = Number(split >= 0 ? raw.slice(split + 1).trim() : '0')
    return new Response(body, {
      status: status || 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}

export function resolveLocalhostFetch(
  endpointUrl: string,
  insecureLocalTls: boolean,
): typeof globalThis.fetch {
  return insecureLocalTls && isLocalhostUrl(endpointUrl)
    ? createLocalhostInsecureCurlFetch()
    : globalThis.fetch
}
