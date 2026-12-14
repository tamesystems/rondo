import * as ed from '@noble/ed25519'
import { sha512 } from '@noble/hashes/sha2.js'

import { parseStackSpec, type StackSpec } from './spec.ts'

// Cryptographic integrity envelopes for Mode A StackSpec payloads stored in JD Edwards
// Media Objects (`F00165`).
// - v2 (`e1-signed-stack-v2`): asymmetric Ed25519 signatures verified against bake-time pinned
//   public keys (`keyId -> 32-byte hex public key`) using `@noble/ed25519` + `@noble/hashes/sha2`
//   so browsers, Node, and React Native Hermes verify identically with zero shared secrets.
// - v1 (`e1-signed-stack-v1`): legacy HMAC-SHA256 retained strictly for DV/PY migration tooling
//   and rejected in Production (`PD*` / `JPD*` or `allowLegacyHmac: false`).

ed.hashes.sha512 = sha512

export const SIGNED_STACK_FORMAT = 'e1-signed-stack-v1' as const
export const SIGNED_STACK_FORMAT_V2 = 'e1-signed-stack-v2' as const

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

export interface SignStackEd25519Options {
  /** 32-byte RFC 8032 Ed25519 private key seed encoded as 64 hex characters. */
  readonly privateKeyHex: string
  readonly keyId: string
  readonly version: string
  readonly releaseNotes?: string | undefined
  readonly environment?: string | undefined
  readonly signedAt?: string | undefined
}

export interface Ed25519SigningKeyPair {
  readonly privateKeyHex: string
  readonly publicKeyHex: string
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

export interface SignedStackEnvelopeV2 {
  readonly format: typeof SIGNED_STACK_FORMAT_V2
  readonly version: string
  readonly releaseNotes?: string | undefined
  readonly environment?: string | undefined
  readonly signedAt: string
  readonly algorithm: 'Ed25519'
  readonly keyId: string
  readonly signature: string
  readonly spec: StackSpec
}

export type AnySignedStackEnvelope = SignedStackEnvelope | SignedStackEnvelopeV2

export interface VerifyStackEnvelopeOptions {
  /** Legacy v1 HMAC shared secret (permitted only in non-PD migration workflows). */
  readonly secret?: string | undefined
  /** Bake-time pinned Ed25519 public keys keyed by `keyId` (64-char hex per 32-byte key). */
  readonly publicKeys?: Readonly<Record<string, string>> | undefined
  /** When true (e.g. Production PD enforcement), unsigned raw StackSpec payloads are rejected. */
  readonly requireSignature?: boolean | undefined
  /**
   * Explicitly allow or reject legacy v1 HMAC envelopes. Defaults to `false` automatically
   * when `environment` is a Production JDE environment (`PD*`, `JPD*`, `PROD`, `PRODUCTION`).
   */
  readonly allowLegacyHmac?: boolean | undefined
  /** Target JDE environment (e.g. `JDV920`, `JPY920`, `JPD920`) used for PD trust policy. */
  readonly environment?: string | undefined
}

export type VerifyStackEnvelopeResult =
  | {
      readonly ok: true
      readonly spec: StackSpec
      readonly signed: boolean
      readonly version?: string | undefined
      readonly keyId?: string | undefined
      readonly algorithm?: 'HMAC-SHA256' | 'Ed25519' | undefined
    }
  | { readonly ok: false; readonly error: string }

const HEX_RE = /^[0-9a-f]+$/i
const PRODUCTION_ENV_RE = /^(?:j?pd\d*|prod|production)$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isProductionJdeEnvironment(environment: string | undefined): boolean {
  const trimmed = environment?.trim() ?? ''
  return trimmed !== '' && PRODUCTION_ENV_RE.test(trimmed)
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

function decodeHexBytes(hex: string, expectedBytes: number): Uint8Array | undefined {
  const clean = hex.trim()
  if (clean.length !== expectedBytes * 2 || !HEX_RE.test(clean)) {
    return undefined
  }
  const out = new Uint8Array(expectedBytes)
  for (let i = 0; i < expectedBytes; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  }
  return out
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
  readonly format: typeof SIGNED_STACK_FORMAT | typeof SIGNED_STACK_FORMAT_V2
  readonly version: string
  readonly environment?: string | undefined
  readonly signedAt: string
  readonly keyId: string
  readonly canonicalSpec: string
}): string {
  return [
    fields.format,
    fields.version,
    fields.environment ?? '',
    fields.signedAt,
    fields.keyId,
    fields.canonicalSpec,
  ].join('\n')
}

/** Generates a fresh RFC 8032 Ed25519 key pair (hex-encoded 32-byte seed & 32-byte public key). */
export function generateEd25519SigningKeyPair(): Ed25519SigningKeyPair {
  const privateKey = ed.utils.randomSecretKey()
  const publicKey = ed.getPublicKey(privateKey)
  return {
    privateKeyHex: bytesToHex(privateKey),
    publicKeyHex: bytesToHex(publicKey),
  }
}

/** Derives the 32-byte hex Ed25519 public key from a 32-byte hex private key seed. */
export function deriveEd25519PublicKeyHex(privateKeyHex: string): string {
  const privateKey = decodeHexBytes(privateKeyHex, 32)
  if (privateKey === undefined) {
    throw new Error('Ed25519 private key must be a 64-character hex string (32-byte seed).')
  }
  return bytesToHex(ed.getPublicKey(privateKey))
}

/**
 * Wraps a `StackSpec` in a v2 asymmetric Ed25519 signed envelope (`e1-signed-stack-v2`).
 * Intended for trusted Node/CI publishing tooling; clients pin only the public key by `keyId`.
 */
export function signStackSpecEd25519(
  spec: StackSpec,
  options: SignStackEd25519Options,
): SignedStackEnvelopeV2 {
  const privateKey = decodeHexBytes(options.privateKeyHex, 32)
  const keyId = options.keyId.trim()
  const version = options.version.trim()
  if (privateKey === undefined || keyId === '') {
    throw new Error(
      'Ed25519 signing requires a valid 64-char hex private key and non-empty key ID.',
    )
  }
  if (version === '') {
    throw new Error('Signing requires a version label (e.g. 1.0.0).')
  }
  const signedAt = options.signedAt ?? new Date().toISOString()
  const env = options.environment?.trim()
  const notes = options.releaseNotes?.trim()
  const message = buildSigningMessage({
    format: SIGNED_STACK_FORMAT_V2,
    version,
    environment: env,
    signedAt,
    keyId,
    canonicalSpec: canonicalizeStackSpec(spec),
  })
  const sigBytes = ed.sign(new TextEncoder().encode(message), privateKey)
  return {
    format: SIGNED_STACK_FORMAT_V2,
    version,
    ...(notes ? { releaseNotes: notes } : {}),
    ...(env ? { environment: env } : {}),
    signedAt,
    algorithm: 'Ed25519',
    keyId,
    signature: bytesToHex(sigBytes),
    spec,
  }
}

/** Wraps a `StackSpec` in a legacy v1 HMAC-SHA256 signed envelope (DV/PY migration only). */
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
    format: SIGNED_STACK_FORMAT,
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

export function isSignedStackEnvelopeV2(raw: unknown): raw is SignedStackEnvelopeV2 {
  return (
    isRecord(raw) &&
    raw.format === SIGNED_STACK_FORMAT_V2 &&
    raw.algorithm === 'Ed25519' &&
    typeof raw.signature === 'string' &&
    typeof raw.keyId === 'string' &&
    typeof raw.version === 'string' &&
    typeof raw.signedAt === 'string' &&
    isRecord(raw.spec)
  )
}

function verifyV2Ed25519Envelope(
  raw: SignedStackEnvelopeV2,
  options: VerifyStackEnvelopeOptions,
): VerifyStackEnvelopeResult {
  const parsedSpec = parseStackSpec(raw.spec)
  if (!parsedSpec.ok) {
    return {
      ok: false,
      error: `Signed Stack definition is invalid: ${parsedSpec.errors.join(' ')}`,
    }
  }
  const pinnedKeys = options.publicKeys
  if (pinnedKeys === undefined) {
    if (options.requireSignature === true) {
      return {
        ok: false,
        error: 'Pinned Ed25519 public keys are required when signature enforcement is enabled.',
      }
    }
    return {
      ok: true,
      spec: parsedSpec.spec,
      signed: false,
      version: raw.version,
      keyId: raw.keyId,
      algorithm: 'Ed25519',
    }
  }
  const pubKeyHex = pinnedKeys[raw.keyId]
  if (pubKeyHex === undefined) {
    return {
      ok: false,
      error: `Unknown Ed25519 signing key "${raw.keyId}" for Stack "${parsedSpec.spec.meta.title}" (v${raw.version}).`,
    }
  }
  const pubKeyBytes = decodeHexBytes(pubKeyHex, 32)
  const sigBytes = decodeHexBytes(raw.signature, 64)
  if (pubKeyBytes === undefined || sigBytes === undefined) {
    return {
      ok: false,
      error: `Malformed Ed25519 signature or public key for Stack "${parsedSpec.spec.meta.title}" (v${raw.version}).`,
    }
  }
  const message = buildSigningMessage({
    format: SIGNED_STACK_FORMAT_V2,
    version: raw.version,
    environment: raw.environment,
    signedAt: raw.signedAt,
    keyId: raw.keyId,
    canonicalSpec: canonicalizeStackSpec(parsedSpec.spec),
  })
  const verified = ed.verify(sigBytes, new TextEncoder().encode(message), pubKeyBytes, {
    zip215: false,
  })
  if (!verified) {
    return {
      ok: false,
      error: `Ed25519 signature verification failed for Stack "${parsedSpec.spec.meta.title}" (v${raw.version}).`,
    }
  }
  return {
    ok: true,
    spec: parsedSpec.spec,
    signed: true,
    version: raw.version,
    keyId: raw.keyId,
    algorithm: 'Ed25519',
  }
}

async function verifyV1HmacEnvelope(
  raw: SignedStackEnvelope,
  options: VerifyStackEnvelopeOptions,
): Promise<VerifyStackEnvelopeResult> {
  const legacyAllowed =
    options.allowLegacyHmac !== false &&
    !isProductionJdeEnvironment(options.environment) &&
    (options.publicKeys === undefined || options.allowLegacyHmac === true)
  if (!legacyAllowed) {
    return {
      ok: false,
      error:
        'Legacy HMAC-SHA256 Stack envelopes are not accepted in Production. Re-sign with Ed25519 (e1-signed-stack-v2).',
    }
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
      format: SIGNED_STACK_FORMAT,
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
    algorithm: 'HMAC-SHA256',
  }
}

/**
 * Unwraps and verifies a Mode A StackSpec payload loaded from JD Edwards `F00165`.
 * Supports asymmetric v2 Ed25519 envelopes (`publicKeys` pinned by `keyId`) and legacy v1
 * HMAC envelopes (DV/PY migration only; rejected in Production PD). Never reports
 * `signed: true` unless cryptographic verification actually succeeded.
 */
export async function verifySignedStackEnvelope(
  raw: unknown,
  options: VerifyStackEnvelopeOptions = {},
): Promise<VerifyStackEnvelopeResult> {
  if (isSignedStackEnvelopeV2(raw)) {
    return verifyV2Ed25519Envelope(raw, options)
  }
  if (isSignedStackEnvelope(raw)) {
    return verifyV1HmacEnvelope(raw, options)
  }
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
