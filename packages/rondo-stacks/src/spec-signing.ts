import { parseStackSpec, type StackSpec } from './spec.ts'

// Optional cryptographic integrity envelope for Mode A StackSpec payloads stored in
// JD Edwards Media Objects (`F00165`). Uses standard WebCrypto HMAC-SHA256 over a
// canonical sorted-key JSON serialization so both browsers, Node, and React Native
// runtimes can verify that a published StackSpec was not tampered with between DV → PY → PD.

export const SIGNED_STACK_FORMAT = 'e1-signed-stack-v1' as const

export interface StackSigningConfig {
  readonly secret: string
  readonly keyId: string
}

export interface SignStackEnvelopeOptions extends StackSigningConfig {
  readonly version: string
  readonly releaseNotes?: string | undefined
  readonly environment?: string | undefined
  readonly signedAt?: string | undefined
}

export interface SignedStackEnvelope {
  readonly format: typeof SIGNED_STACK_FORMAT
  readonly version: string
  readonly releaseNotes?: string | undefined
  readonly environment?: string | undefined
  readonly signedAt: string
  readonly algorithm: 'HMAC-SHA256'
  readonly keyId: string
  readonly signature: string
  readonly spec: StackSpec
}

export interface VerifyStackEnvelopeOptions {
  readonly secret?: string | undefined
  /** When true (e.g. Production PD enforcement), unsigned raw StackSpec payloads are rejected. */
  readonly requireSignature?: boolean | undefined
}

export type VerifyStackEnvelopeResult =
  | {
      readonly ok: true
      readonly spec: StackSpec
      readonly signed: boolean
      readonly version?: string | undefined
      readonly keyId?: string | undefined
    }
  | { readonly ok: false; readonly error: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item))
  }
  if (!isRecord(value)) {
    return value
  }
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(value).toSorted()) {
    const val = value[key]
    if (val !== undefined) {
      sorted[key] = canonicalizeValue(val)
    }
  }
  return sorted
}

/** Produces a deterministic sorted-key JSON representation suitable for signing. */
export function canonicalizeStackSpec(spec: StackSpec): string {
  return JSON.stringify(canonicalizeValue(spec))
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false
  }
  let diff = 0
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

async function computeHmacSha256Hex(secret: string, message: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (subtle === undefined) {
    throw new Error('WebCrypto subtle API is unavailable in this runtime for spec signing.')
  }
  const encoder = new TextEncoder()
  const key = await subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const mac = await subtle.sign('HMAC', key, encoder.encode(message))
  return bytesToHex(new Uint8Array(mac))
}

function buildSigningMessage(fields: {
  readonly version: string
  readonly environment?: string | undefined
  readonly signedAt: string
  readonly keyId: string
  readonly canonicalSpec: string
}): string {
  return [
    SIGNED_STACK_FORMAT,
    fields.version,
    fields.environment ?? '',
    fields.signedAt,
    fields.keyId,
    fields.canonicalSpec,
  ].join('\n')
}

/** Wraps a `StackSpec` in a versioned, HMAC-SHA256 signed envelope for Mode A publishing. */
export async function signStackSpecEnvelope(
  spec: StackSpec,
  options: SignStackEnvelopeOptions,
): Promise<SignedStackEnvelope> {
  const secret = options.secret.trim()
  const keyId = options.keyId.trim()
  const version = options.version.trim()
  if (secret === '' || keyId === '') {
    throw new Error('Signing requires both a non-empty signing secret and key ID.')
  }
  if (version === '') {
    throw new Error('Signing requires a version label (e.g. 1.0.0).')
  }
  const signedAt = options.signedAt ?? new Date().toISOString()
  const env = options.environment?.trim()
  const notes = options.releaseNotes?.trim()
  const message = buildSigningMessage({
    version,
    environment: env,
    signedAt,
    keyId,
    canonicalSpec: canonicalizeStackSpec(spec),
  })
  const signature = await computeHmacSha256Hex(secret, message)
  return {
    format: SIGNED_STACK_FORMAT,
    version,
    ...(notes ? { releaseNotes: notes } : {}),
    ...(env ? { environment: env } : {}),
    signedAt,
    algorithm: 'HMAC-SHA256',
    keyId,
    signature,
    spec,
  }
}

export function isSignedStackEnvelope(raw: unknown): raw is SignedStackEnvelope {
  return (
    isRecord(raw) &&
    raw.format === SIGNED_STACK_FORMAT &&
    typeof raw.signature === 'string' &&
    typeof raw.keyId === 'string' &&
    typeof raw.version === 'string' &&
    typeof raw.signedAt === 'string' &&
    isRecord(raw.spec)
  )
}

/**
 * Unwraps and verifies a Mode A StackSpec payload loaded from JD Edwards `F00165`.
 * Rejects tampered payloads when `secret` is supplied and rejects unsigned payloads
 * when `requireSignature` is enabled.
 */
export async function verifySignedStackEnvelope(
  raw: unknown,
  options: VerifyStackEnvelopeOptions = {},
): Promise<VerifyStackEnvelopeResult> {
  if (!isSignedStackEnvelope(raw)) {
    if (options.requireSignature === true) {
      return {
        ok: false,
        error: 'Unsigned Stack definition rejected by signature verification policy.',
      }
    }
    const parsed = parseStackSpec(raw)
    return parsed.ok
      ? { ok: true, spec: parsed.spec, signed: false }
      : { ok: false, error: parsed.errors.join(' ') }
  }
  const parsedSpec = parseStackSpec(raw.spec)
  if (!parsedSpec.ok) {
    return {
      ok: false,
      error: `Signed Stack definition is invalid: ${parsedSpec.errors.join(' ')}`,
    }
  }
  let verifiedSignature = false
  const secret = options.secret?.trim() ?? ''
  if (secret !== '') {
    const message = buildSigningMessage({
      version: raw.version,
      environment: raw.environment,
      signedAt: raw.signedAt,
      keyId: raw.keyId,
      canonicalSpec: canonicalizeStackSpec(parsedSpec.spec),
    })
    const expected = await computeHmacSha256Hex(secret, message)
    if (!constantTimeEqual(expected, raw.signature)) {
      return {
        ok: false,
        error: `Signature verification failed for Stack "${parsedSpec.spec.meta.title}" (v${raw.version}).`,
      }
    }
    verifiedSignature = true
  } else if (options.requireSignature === true) {
    return {
      ok: false,
      error: 'A verification secret is required when signature enforcement is enabled.',
    }
  }
  return {
    ok: true,
    spec: parsedSpec.spec,
    signed: verifiedSignature,
    version: raw.version,
    keyId: raw.keyId,
  }
}
