import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'

import { OidcPkceError, signInWithOidcPkce, type SecureKeyValueStore } from './secure-session.ts'

const PENDING_KEY = 'e1_player_oidc_pkce_pending_v1'
const SESSION_KEY = 'e1_player_ais_session_v1'
const FIXED_NOW_MS = 1_700_000_000_000
const FIXED_NOW_SEC = Math.floor(FIXED_NOW_MS / 1_000)

let signingKey!: CryptoKey
let publicJwk!: Record<string, unknown>

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])
  signingKey = pair.privateKey
  publicJwk = {
    ...((await crypto.subtle.exportKey('jwk', pair.publicKey)) as Record<string, unknown>),
    kty: 'EC',
    kid: 'idp-ec-1',
    use: 'sig',
    alg: 'ES256',
  }
})

function createMemoryStore(): SecureKeyValueStore & { readonly map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    async getItemAsync(key) {
      return map.get(key) ?? null
    },
    async setItemAsync(key, value) {
      map.set(key, value)
    },
    async deleteItemAsync(key) {
      map.delete(key)
    },
  }
}

async function signedJwt(claims: Record<string, unknown>, tamper = false): Promise<string> {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
  const header = { alg: 'ES256', typ: 'JWT', kid: 'idp-ec-1' }
  const input = `${encode(header)}.${encode(claims)}`
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      signingKey,
      new TextEncoder().encode(input),
    ),
  )
  if (tamper && sig.length > 0) {
    sig[0] = (sig[0] ?? 0) ^ 0xff
  }
  return `${input}.${Buffer.from(sig).toString('base64url')}`
}

interface TokenResponseOptions {
  readonly nonceForCode: (code: string) => string | undefined
  readonly token?: string
  readonly tamperSignature?: boolean
  readonly issuerOverride?: string
}

function createOidcFetch(options: TokenResponseOptions) {
  const calls: { readonly code: string; readonly nonce: string | undefined }[] = []
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    let href = ''
    if (typeof url === 'string') {
      href = url
    } else if (url instanceof URL) {
      href = url.href
    } else {
      href = url.url
    }
    if (href.endsWith('/.well-known/openid-configuration')) {
      return new Response(
        JSON.stringify({
          issuer: 'https://idp.example.com',
          authorization_endpoint: 'https://idp.example.com/authorize',
          token_endpoint: 'https://idp.example.com/token',
          jwks_uri: 'https://idp.example.com/jwks.json',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (href === 'https://idp.example.com/jwks.json') {
      return new Response(JSON.stringify({ keys: [publicJwk] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (href === 'https://idp.example.com/token') {
      const body = typeof init?.body === 'string' ? init.body : ''
      const params = new URLSearchParams(body)
      const code = params.get('code') ?? ''
      const nonce = options.nonceForCode(code)
      calls.push({ code, nonce })
      const claims: Record<string, unknown> = {
        iss: options.issuerOverride ?? 'https://idp.example.com',
        aud: 'e1-android',
        sub: 'SUB-1',
        exp: FIXED_NOW_SEC + 3600,
        ...(nonce === undefined ? {} : { nonce }),
      }
      return new Response(
        JSON.stringify({
          access_token: options.token ?? 'access-token-1',
          refresh_token: 'refresh-token-1',
          token_type: 'Bearer',
          expires_in: 3600,
          id_token: await signedJwt(claims, options.tamperSignature),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    return new Response(JSON.stringify({ status: 'ok' }), { status: 404 })
  })
  return { fetch, calls }
}

const baseRequest = {
  baseUrl: 'https://ais.example.com',
  oidc: { issuer: 'https://idp.example.com', clientId: 'e1-android' },
  environment: 'JPD920',
}

function captureNonceFrom(
  launch: (options: { readonly state: string; readonly nonce: string }) => Promise<{
    readonly code: string
    readonly codeVerifier: string
    readonly redirectUri: string
    readonly state?: string | undefined
    readonly iss?: string | undefined
  }>,
): {
  readonly launchAuth: (options: {
    readonly state: string
    readonly nonce: string
    readonly authorizeEndpoint: string
    readonly clientId: string
  }) => Promise<{
    readonly code: string
    readonly codeVerifier: string
    readonly redirectUri: string
    readonly state?: string | undefined
    readonly iss?: string | undefined
  }>
  readonly nonceByCode: Map<string, string>
} {
  const nonceByCode = new Map<string, string>()
  return {
    nonceByCode,
    launchAuth: async (options) => {
      const result = await launch(options)
      nonceByCode.set(result.code, options.nonce)
      return result
    },
  }
}

describe('Android OIDC PKCE state, nonce, and cryptographic JWKS validation', () => {
  it('generates state and nonce, verifies ID token via JWKS, and clears pending state on success', async () => {
    const store = createMemoryStore()
    const observed: { readonly state: string; readonly nonce: string }[] = []
    const { launchAuth, nonceByCode } = captureNonceFrom(async (options) => {
      observed.push({ state: options.state, nonce: options.nonce })
      expect(store.map.has(PENDING_KEY)).toBe(true)
      return {
        code: 'code-happy',
        codeVerifier: 'verifier-happy',
        redirectUri: 'e1player://auth/callback',
        state: options.state,
        iss: 'https://idp.example.com',
      }
    })
    const { fetch } = createOidcFetch({
      nonceForCode: (code) => nonceByCode.get(code),
      token: 'token-happy',
    })

    const signedIn = await signInWithOidcPkce({ ...baseRequest, launchAuth }, store, {
      fetch,
      now: () => FIXED_NOW_MS,
    })

    expect(observed).toHaveLength(1)
    expect(observed[0]?.state).toMatch(/^[0-9a-f]{64}$/)
    expect(observed[0]?.nonce).toMatch(/^[0-9a-f]{64}$/)
    expect(observed[0]?.state).not.toBe(observed[0]?.nonce)
    expect(signedIn.session.token).toBe('token-happy')
    expect(store.map.has(PENDING_KEY)).toBe(false)
    expect(store.map.has(SESSION_KEY)).toBe(true)
  })

  it('refuses a tampered ID token signature and stores nothing', async () => {
    const store = createMemoryStore()
    const { launchAuth, nonceByCode } = captureNonceFrom(async (options) => ({
      code: 'code-tampered',
      codeVerifier: 'verifier-tampered',
      redirectUri: 'e1player://auth/callback',
      state: options.state,
    }))
    const { fetch } = createOidcFetch({
      nonceForCode: (code) => nonceByCode.get(code),
      tamperSignature: true,
    })

    const error = await signInWithOidcPkce({ ...baseRequest, launchAuth }, store, {
      fetch,
      now: () => FIXED_NOW_MS,
    }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(OidcPkceError)
    expect((error as OidcPkceError).code).toBe('id-token-invalid')
    expect(store.map.has(SESSION_KEY)).toBe(false)
  })

  it('refuses a callback issuer mismatch (RFC 9207) before token exchange', async () => {
    const store = createMemoryStore()
    const { fetch, calls } = createOidcFetch({ nonceForCode: () => undefined })

    const error = await signInWithOidcPkce(
      {
        ...baseRequest,
        launchAuth: async (options) => ({
          code: 'code-bad-iss',
          codeVerifier: 'verifier-bad-iss',
          redirectUri: 'e1player://auth/callback',
          state: options.state,
          iss: 'https://attacker-idp.example.com',
        }),
      },
      store,
      { fetch, now: () => FIXED_NOW_MS },
    ).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(OidcPkceError)
    expect((error as OidcPkceError).code).toBe('issuer-mismatch')
    expect(calls).toHaveLength(0)
    expect(store.map.has(SESSION_KEY)).toBe(false)
  })

  it('refuses an expired pending PKCE request', async () => {
    const store = createMemoryStore()
    let clock = FIXED_NOW_MS
    const { fetch, calls } = createOidcFetch({ nonceForCode: () => undefined })

    const error = await signInWithOidcPkce(
      {
        ...baseRequest,
        launchAuth: async (options) => {
          clock += 11 * 60_000
          return {
            code: 'code-expired',
            codeVerifier: 'verifier-expired',
            redirectUri: 'e1player://auth/callback',
            state: options.state,
          }
        },
      },
      store,
      { fetch, now: () => clock },
    ).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(OidcPkceError)
    expect((error as OidcPkceError).code).toBe('state-expired')
    expect(calls).toHaveLength(0)
    expect(store.map.has(SESSION_KEY)).toBe(false)
  })

  it('refuses a response with missing state and stores nothing', async () => {
    const store = createMemoryStore()
    const { fetch, calls } = createOidcFetch({ nonceForCode: () => undefined })

    const error = await signInWithOidcPkce(
      {
        ...baseRequest,
        launchAuth: async () => ({
          code: 'code-missing-state',
          codeVerifier: 'verifier-missing-state',
          redirectUri: 'e1player://auth/callback',
        }),
      },
      store,
      { fetch, now: () => FIXED_NOW_MS },
    ).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(OidcPkceError)
    expect((error as OidcPkceError).code).toBe('state-missing')
    expect((error as Error).message).toMatch(/sign-in could not be verified/i)
    expect(calls).toHaveLength(0)
    expect(store.map.size).toBe(0)
  })

  it('refuses a response with wrong state, clears pending state, and stores nothing', async () => {
    const store = createMemoryStore()
    const { fetch, calls } = createOidcFetch({ nonceForCode: () => undefined })

    const error = await signInWithOidcPkce(
      {
        ...baseRequest,
        launchAuth: async (options) => ({
          code: 'code-wrong-state',
          codeVerifier: 'verifier-wrong-state',
          redirectUri: 'e1player://auth/callback',
          state: `${options.state}-wrong`,
        }),
      },
      store,
      { fetch, now: () => FIXED_NOW_MS },
    ).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(OidcPkceError)
    expect((error as OidcPkceError).code).toBe('state-mismatch')
    expect(calls).toHaveLength(0)
    expect(store.map.has(PENDING_KEY)).toBe(false)
    expect(store.map.has(SESSION_KEY)).toBe(false)
  })

  it('refuses a replayed state on a second use', async () => {
    const store = createMemoryStore()
    let capturedState = ''
    const { launchAuth, nonceByCode } = captureNonceFrom(async (options) => {
      capturedState = options.state
      return {
        code: 'code-first',
        codeVerifier: 'verifier-first',
        redirectUri: 'e1player://auth/callback',
        state: options.state,
      }
    })
    const { fetch } = createOidcFetch({
      nonceForCode: (code) => nonceByCode.get(code),
      token: 'token-first',
    })

    const first = await signInWithOidcPkce({ ...baseRequest, launchAuth }, store, {
      fetch,
      now: () => FIXED_NOW_MS,
    })
    expect(first.session.token).toBe('token-first')
    expect(store.map.has(PENDING_KEY)).toBe(false)

    const { fetch: replayFetch, calls: replayCalls } = createOidcFetch({
      nonceForCode: () => 'unused',
    })
    const replayError = await signInWithOidcPkce(
      {
        ...baseRequest,
        launchAuth: async () => ({
          code: 'code-replay',
          codeVerifier: 'verifier-replay',
          redirectUri: 'e1player://auth/callback',
          state: capturedState,
        }),
      },
      store,
      { fetch: replayFetch, now: () => FIXED_NOW_MS },
    ).catch((caught: unknown) => caught)

    expect(replayError).toBeInstanceOf(OidcPkceError)
    expect((replayError as OidcPkceError).code).not.toBe('')
    expect(replayCalls).toHaveLength(0)
    expect(store.map.has(PENDING_KEY)).toBe(false)
    expect(JSON.parse(store.map.get(SESSION_KEY) ?? '{}').token).toBe('token-first')
  })

  it.each([
    ['wrong', 'nonce-mismatch'],
    ['missing', 'nonce-missing'],
  ] as const)(
    'refuses an ID token with %s nonce and stores nothing',
    async (kind, expectedCode) => {
      const store = createMemoryStore()
      let expectedNonce = ''
      const { fetch } = createOidcFetch({
        nonceForCode: () => (kind === 'wrong' ? `${expectedNonce}-x` : undefined),
      })

      const error = await signInWithOidcPkce(
        {
          ...baseRequest,
          launchAuth: async (options) => {
            expectedNonce = options.nonce
            return {
              code: `code-${kind}-nonce`,
              codeVerifier: `verifier-${kind}-nonce`,
              redirectUri: 'e1player://auth/callback',
              state: options.state,
            }
          },
        },
        store,
        { fetch, now: () => FIXED_NOW_MS },
      ).catch((caught: unknown) => caught)

      expect(error).toBeInstanceOf(OidcPkceError)
      expect((error as OidcPkceError).code).toBe(expectedCode)
      expect(store.map.has(PENDING_KEY)).toBe(false)
      expect(store.map.has(SESSION_KEY)).toBe(false)
    },
  )

  it('refuses state from a different in-flight request without invalidating the active request', async () => {
    const store = createMemoryStore()
    let resolveFirst!: (value: {
      readonly code: string
      readonly codeVerifier: string
      readonly redirectUri: string
      readonly state: string
    }) => void
    let firstState = ''
    let secondState = ''
    let secondNonce = ''
    let secondStarted = false
    let resolveSecond!: (value: {
      readonly code: string
      readonly codeVerifier: string
      readonly redirectUri: string
      readonly state: string
    }) => void
    const firstPromise = signInWithOidcPkce(
      {
        ...baseRequest,
        launchAuth: (options) => {
          firstState = options.state
          return new Promise((resolve) => {
            resolveFirst = () =>
              resolve({
                code: 'code-stale',
                codeVerifier: 'verifier-stale',
                redirectUri: 'e1player://auth/callback',
                state: firstState,
              })
          })
        },
      },
      store,
      { fetch: createOidcFetch({ nonceForCode: () => undefined }).fetch, now: () => FIXED_NOW_MS },
    )
    await vi.waitFor(() => expect(firstState).not.toBe(''))

    const { fetch: secondFetch } = createOidcFetch({
      nonceForCode: (code) => (code === 'code-current' ? secondNonce : undefined),
      token: 'token-current',
    })
    const secondPromise = signInWithOidcPkce(
      {
        ...baseRequest,
        launchAuth: (options) => {
          secondStarted = true
          secondState = options.state
          secondNonce = options.nonce
          return new Promise((resolve) => {
            resolveSecond = () =>
              resolve({
                code: 'code-current',
                codeVerifier: 'verifier-current',
                redirectUri: 'e1player://auth/callback',
                state: secondState,
              })
          })
        },
      },
      store,
      { fetch: secondFetch, now: () => FIXED_NOW_MS },
    )
    await vi.waitFor(() => expect(secondStarted).toBe(true))

    resolveFirst({
      code: 'code-stale',
      codeVerifier: 'verifier-stale',
      redirectUri: 'e1player://auth/callback',
      state: firstState,
    })
    const staleError = await firstPromise.catch((caught: unknown) => caught)
    expect(staleError).toBeInstanceOf(OidcPkceError)
    expect((staleError as OidcPkceError).code).toBe('state-mismatch')

    resolveSecond({
      code: 'code-current',
      codeVerifier: 'verifier-current',
      redirectUri: 'e1player://auth/callback',
      state: secondState,
    })
    const second = await secondPromise
    expect(second.session.token).toBe('token-current')
    expect(store.map.has(PENDING_KEY)).toBe(false)
  })
})
