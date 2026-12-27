import { canonicalJson } from '@tamesystems/durable-effects'
import * as ed from '@noble/ed25519'
import { sha512 } from '@noble/hashes/sha2.js'

import { parseStackSpec, type StackSpec } from './spec.ts'

// Cryptographic integrity envelopes for Mode A StackSpec payloads stored in JD Edwards
// Media Objects (`F00165`).
// - (`e1-signed-stack-v2`): asymmetric Ed25519 signatures verified against bake-time pinned
//   public keys (`keyId -> 32-byte hex public key`) using `@noble/ed25519` + `@noble/hashes/sha2`
//   so browsers, Node, and React Native Hermes verify identically with zero shared secrets.

ed.hashes.sha512 = sha512

export const SIGNED_STACK_FORMAT_V2 = 'e1-signed-stack-v2' as const

export interface StackSigningConfig {
  /** 32-byte RFC 8032 Ed25519 private key seed encoded as 64 hex characters. */
  readonly privateKeyHex: string
  readonly keyId: string
}

export interface SignStackEd25519Options extends StackSigningConfig {
  readonly version: string
  readonly releaseNotes?: string | undefined
  readonly environment?: string | undefined
  readonly signedAt?: string | undefined
}

export interface Ed25519SigningKeyPair {
  readonly privateKeyHex: string
  readonly publicKeyHex: string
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

export type SigningKeyState = 'active' | 'retired' | 'compromised'

export interface SigningKeyLifecycleEntry {
  readonly state: SigningKeyState
  readonly revokedAt?: string | undefined
  readonly notAfter?: string | undefined
}

export type EnvelopeVerificationPurpose = 'publish' | 'verify' | 'rollback'

export interface RootKeyRotationStatement {
  readonly format: 'e1-root-key-rotation-v1'
  readonly oldKeyId: string
  readonly newKeyId: string
  readonly newPublicKeyHex: string
  readonly rotatedAt: string
  readonly environment?: string | undefined
  readonly oldKeySignature: string
  readonly newKeySignature: string
}

export interface VerifyStackEnvelopeOptions {
  /** Bake-time pinned Ed25519 public keys keyed by `keyId` (64-char hex per 32-byte key). */
  readonly publicKeys?: Readonly<Record<string, string>> | undefined
  /** When true, unsigned raw StackSpec payloads are rejected. Production environments enforce this. */
  readonly requireSignature?: boolean | undefined
  /** Target JDE environment (e.g. `JDV920`, `JPY920`, `JPD920`) bound into the signed envelope. */
  readonly environment?: string | undefined
  /** Environments allowed by the pinned trust manifest; any other environment fails closed. */
  readonly allowedEnvironments?: readonly string[] | undefined
  /** Optional ISO-8601 UTC expiry timestamps keyed by `keyId`; expired keys fail closed. */
  readonly keyNotAfter?: Readonly<Record<string, string>> | undefined
  /** Optional revoked key IDs; revoked keys fail closed immediately. */
  readonly revokedKeyIds?: readonly string[] | undefined
  /**
   * Optional Uptane/TUF key lifecycle states keyed by `keyId` (GC-11.2 / SOL-07):
   * - `active`: valid for publish, verify, and rollback (subject to `notAfter`).
   * - `retired`: valid for historical verify and rollback, forbidden for new publishes.
   * - `compromised`: rejected unless backed by a verified pre-revocation `trustedTimestampAt`
   *   strictly earlier than `revokedAt` (and never permitted for new publishes).
   */
  readonly keyStates?: Readonly<Record<string, SigningKeyLifecycleEntry>> | undefined
  /** Operation context governing `retired` vs `active` key acceptance (defaults to `'verify'`). */
  readonly verificationPurpose?: EnvelopeVerificationPurpose | undefined
  /** Externally verified ISO-8601 UTC timestamp proving when the envelope existed prior to revocation. */
  readonly trustedTimestampAt?: string | undefined
  /** Optional clock override (ms since epoch) used for deterministic expiry tests. */
  readonly now?: (() => number) | undefined
}

export type VerifyStackEnvelopeResult =
  | {
      readonly ok: true
      readonly spec: StackSpec
      readonly signed: boolean
      readonly version?: string | undefined
      readonly keyId?: string | undefined
      readonly algorithm?: 'Ed25519' | undefined
    }
  | { readonly ok: false; readonly error: string }

const HEX_RE = /^[0-9a-f]+$/i
const PRODUCTION_ENV_RE =
  /^(?:j?pd\d*[a-z0-9_-]*|prod[a-z0-9_-]*|.*(?:^|[_-])prod(?:[_-]|$).*|.*production.*|[a-z0-9_-]*pd\d+[a-z0-9_-]*|[a-z0-9_-]+[_-]pd)$/i
const NON_PRODUCTION_ENV_RE = /^j?(?:dv|py)\d*$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isProductionJdeEnvironment(environment: string | undefined): boolean {
  const trimmed = environment?.trim() ?? ''
  if (trimmed === '' || NON_PRODUCTION_ENV_RE.test(trimmed)) {
    return false
  }
  return PRODUCTION_ENV_RE.test(trimmed)
}

/** True only for explicitly named JDE development/prototype environments (DV* / PY*). */
export function isNonProductionJdeEnvironment(environment: string | undefined): boolean {
  const trimmed = environment?.trim() ?? ''
  return trimmed !== '' && NON_PRODUCTION_ENV_RE.test(trimmed)
}

/** Signatures are required unless the environment is explicitly known to be non-production. */
export function stackSignatureRequired(
  environment: string | undefined,
  explicitRequireSignature?: boolean,
): boolean {
  return explicitRequireSignature === true || !isNonProductionJdeEnvironment(environment)
}

/** Produces a deterministic sorted-key JSON representation suitable for signing. */
export function canonicalizeStackSpec(spec: StackSpec): string {
  return canonicalJson(spec)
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

function buildSigningMessage(fields: {
  readonly version: string
  readonly environment?: string | undefined
  readonly signedAt: string
  readonly keyId: string
  readonly canonicalSpec: string
}): string {
  return [
    SIGNED_STACK_FORMAT_V2,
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
 * Wraps a `StackSpec` in an asymmetric Ed25519 signed envelope (`e1-signed-stack-v2`).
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

function allowedEnvironmentError(options: VerifyStackEnvelopeOptions): string | undefined {
  const allowed = options.allowedEnvironments
  if (allowed === undefined) {
    return undefined
  }
  const current = options.environment?.trim() ?? ''
  if (
    current !== '' &&
    allowed.some((entry) => entry.trim().toLowerCase() === current.toLowerCase())
  ) {
    return undefined
  }
  const list = allowed
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .join(', ')
  return `Environment "${current || 'unknown'}" is not allowed by the pinned trust manifest (allowed: ${list || 'none'}).`
}

function environmentBindingError(
  raw: SignedStackEnvelopeV2,
  options: VerifyStackEnvelopeOptions,
  title: string,
): string | undefined {
  const expected = options.environment?.trim() ?? ''
  if (expected === '') {
    return undefined
  }
  const actual = raw.environment?.trim() ?? ''
  if (actual.toLowerCase() === expected.toLowerCase()) {
    return undefined
  }
  return `Signed Stack envelope environment "${actual || 'none'}" does not match expected environment "${expected}" for Stack "${title}" (v${raw.version}).`
}

function checkKeyExpiry(
  keyId: string,
  notAfter: string | undefined,
  now: (() => number) | undefined,
  title: string,
  version: string,
): string | undefined {
  if (notAfter === undefined) {
    return undefined
  }
  const expiryMs = Date.parse(notAfter)
  const nowMs = now ? now() : Date.now()
  if (!Number.isFinite(expiryMs) || nowMs > expiryMs) {
    return `Signing key "${keyId}" expired at ${notAfter} and cannot verify Stack "${title}" (v${version}).`
  }
  return undefined
}

function checkCompromisedKeyState(
  keyId: string,
  entry: SigningKeyLifecycleEntry,
  options: VerifyStackEnvelopeOptions,
  title: string,
  version: string,
): string | undefined {
  const purpose = options.verificationPurpose ?? 'verify'
  if (purpose === 'publish') {
    return `Signing key "${keyId}" is compromised and cannot sign Stack "${title}" (v${version}).`
  }
  const revokedMs = entry.revokedAt !== undefined ? Date.parse(entry.revokedAt) : Number.NaN
  const trustedMs =
    options.trustedTimestampAt !== undefined ? Date.parse(options.trustedTimestampAt) : Number.NaN
  if (Number.isFinite(revokedMs) && Number.isFinite(trustedMs) && trustedMs < revokedMs) {
    return undefined
  }
  return `Signing key "${keyId}" is compromised and cannot verify Stack "${title}" (v${version}) without a verified pre-revocation timestamp.`
}

function keyStateError(
  keyId: string,
  entry: SigningKeyLifecycleEntry,
  options: VerifyStackEnvelopeOptions,
  title: string,
  version: string,
): string | undefined {
  const purpose = options.verificationPurpose ?? 'verify'
  if (entry.state === 'retired') {
    return purpose === 'publish'
      ? `Signing key "${keyId}" is retired and cannot sign new publishes for Stack "${title}" (v${version}).`
      : undefined
  }
  if (entry.state === 'compromised') {
    return checkCompromisedKeyState(keyId, entry, options, title, version)
  }
  return checkKeyExpiry(
    keyId,
    entry.notAfter ?? options.keyNotAfter?.[keyId],
    options.now,
    title,
    version,
  )
}

function keyLifecycleError(
  keyId: string,
  options: VerifyStackEnvelopeOptions,
  title: string,
  version: string,
): string | undefined {
  if (options.revokedKeyIds?.some((entry) => entry.trim() === keyId) === true) {
    return `Signing key "${keyId}" has been revoked and cannot verify Stack "${title}" (v${version}).`
  }
  const explicitState = options.keyStates?.[keyId]
  if (explicitState !== undefined) {
    return keyStateError(keyId, explicitState, options, title, version)
  }
  const notAfter = options.keyNotAfter?.[keyId]
  if (notAfter !== undefined) {
    const expiryMs = Date.parse(notAfter)
    const nowMs = options.now ? options.now() : Date.now()
    if (!Number.isFinite(expiryMs) || nowMs > expiryMs) {
      return `Signing key "${keyId}" expired at ${notAfter} and cannot verify Stack "${title}" (v${version}).`
    }
  }
  return undefined
}

function buildRootRotationMessage(fields: {
  readonly oldKeyId: string
  readonly newKeyId: string
  readonly newPublicKeyHex: string
  readonly rotatedAt: string
  readonly environment?: string | undefined
}): string {
  return [
    'e1-root-key-rotation-v1',
    fields.oldKeyId,
    fields.newKeyId,
    fields.newPublicKeyHex.toLowerCase(),
    fields.rotatedAt,
    fields.environment ?? '',
  ].join('\n')
}

/**
 * Signs an Uptane/TUF threshold root key rotation statement using BOTH the outgoing active key
 * and the incoming new key so rotation proves continuity and key possession.
 */
export function signRootKeyRotation(options: {
  readonly oldKeyId: string
  readonly oldPrivateKeyHex: string
  readonly newKeyId: string
  readonly newPrivateKeyHex: string
  readonly rotatedAt?: string | undefined
  readonly environment?: string | undefined
}): RootKeyRotationStatement {
  const oldKeyId = options.oldKeyId.trim()
  const newKeyId = options.newKeyId.trim()
  const oldPrivate = decodeHexBytes(options.oldPrivateKeyHex, 32)
  const newPrivate = decodeHexBytes(options.newPrivateKeyHex, 32)
  if (oldKeyId === '' || newKeyId === '' || oldKeyId === newKeyId) {
    throw new Error('Root key rotation requires distinct non-empty oldKeyId and newKeyId.')
  }
  if (oldPrivate === undefined || newPrivate === undefined) {
    throw new Error('Root key rotation requires valid 64-character hex Ed25519 private keys.')
  }
  const newPublicKeyHex = bytesToHex(ed.getPublicKey(newPrivate))
  const rotatedAt = options.rotatedAt ?? new Date().toISOString()
  const env = options.environment?.trim()
  const msg = new TextEncoder().encode(
    buildRootRotationMessage({
      oldKeyId,
      newKeyId,
      newPublicKeyHex,
      rotatedAt,
      environment: env,
    }),
  )
  return {
    format: 'e1-root-key-rotation-v1',
    oldKeyId,
    newKeyId,
    newPublicKeyHex,
    rotatedAt,
    ...(env ? { environment: env } : {}),
    oldKeySignature: bytesToHex(ed.sign(msg, oldPrivate)),
    newKeySignature: bytesToHex(ed.sign(msg, newPrivate)),
  }
}

/**
 * Verifies a dual-signed Uptane/TUF root key rotation statement against the pinned outgoing public
 * key and incoming public key, returning updated `publicKeys` and `keyStates` (`oldKeyId -> retired`,
 * `newKeyId -> active`).
 */
export function verifyRootKeyRotation(
  statement: RootKeyRotationStatement,
  pinnedPublicKeys: Readonly<Record<string, string>>,
  existingKeyStates?: Readonly<Record<string, SigningKeyLifecycleEntry>>,
):
  | {
      readonly ok: true
      readonly publicKeys: Readonly<Record<string, string>>
      readonly keyStates: Readonly<Record<string, SigningKeyLifecycleEntry>>
    }
  | { readonly ok: false; readonly error: string } {
  if (statement.format !== 'e1-root-key-rotation-v1') {
    return { ok: false, error: 'Unsupported root key rotation format.' }
  }
  const oldPubHex = pinnedPublicKeys[statement.oldKeyId]
  if (oldPubHex === undefined) {
    return { ok: false, error: `Unknown outgoing root key "${statement.oldKeyId}".` }
  }
  const priorState = existingKeyStates?.[statement.oldKeyId]?.state
  if (priorState === 'compromised') {
    return {
      ok: false,
      error: `Compromised key "${statement.oldKeyId}" cannot authorize a root key rotation.`,
    }
  }
  const oldPub = decodeHexBytes(oldPubHex, 32)
  const newPub = decodeHexBytes(statement.newPublicKeyHex, 32)
  const oldSig = decodeHexBytes(statement.oldKeySignature, 64)
  const newSig = decodeHexBytes(statement.newKeySignature, 64)
  if (!oldPub || !newPub || !oldSig || !newSig) {
    return {
      ok: false,
      error: 'Malformed Ed25519 key or signature in root key rotation statement.',
    }
  }
  const msg = new TextEncoder().encode(
    buildRootRotationMessage({
      oldKeyId: statement.oldKeyId,
      newKeyId: statement.newKeyId,
      newPublicKeyHex: statement.newPublicKeyHex,
      rotatedAt: statement.rotatedAt,
      environment: statement.environment,
    }),
  )
  const oldOk = ed.verify(oldSig, msg, oldPub, { zip215: false })
  const newOk = ed.verify(newSig, msg, newPub, { zip215: false })
  if (!oldOk || !newOk) {
    return {
      ok: false,
      error:
        'Root key rotation requires valid Ed25519 signatures from both outgoing and incoming keys.',
    }
  }
  return {
    ok: true,
    publicKeys: {
      ...pinnedPublicKeys,
      [statement.newKeyId]: statement.newPublicKeyHex.toLowerCase(),
    },
    keyStates: {
      ...existingKeyStates,
      [statement.oldKeyId]: { state: 'retired' },
      [statement.newKeyId]: { state: 'active' },
    },
  }
}

function verifyV2Ed25519Envelope(
  raw: SignedStackEnvelopeV2,
  options: VerifyStackEnvelopeOptions,
  requireSignature: boolean,
): VerifyStackEnvelopeResult {
  const parsedSpec = parseStackSpec(raw.spec)
  if (!parsedSpec.ok) {
    return {
      ok: false,
      error: `Signed Stack definition is invalid: ${parsedSpec.errors.join(' ')}`,
    }
  }
  const bindingError = environmentBindingError(raw, options, parsedSpec.spec.meta.title)
  if (bindingError !== undefined) {
    return { ok: false, error: bindingError }
  }
  const lifecycleError = keyLifecycleError(
    raw.keyId,
    options,
    parsedSpec.spec.meta.title,
    raw.version,
  )
  if (lifecycleError !== undefined) {
    return { ok: false, error: lifecycleError }
  }
  const pinnedKeys = options.publicKeys
  if (pinnedKeys === undefined) {
    if (requireSignature) {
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

/**
 * Unwraps and verifies a Mode A StackSpec payload loaded from JD Edwards `F00165`.
 * Verifies asymmetric Ed25519 envelopes (`publicKeys` pinned by `keyId`). Production, empty,
 * and unknown environments always require a valid signature; only explicitly named DV/PY
 * environments may honor an optional policy. Never reports `signed: true` unless cryptographic
 * verification actually succeeded.
 */
export async function verifySignedStackEnvelope(
  raw: unknown,
  options: VerifyStackEnvelopeOptions,
): Promise<VerifyStackEnvelopeResult> {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    return {
      ok: false,
      error: 'Stack signature verification requires explicit verification options.',
    }
  }
  const allowedError = allowedEnvironmentError(options)
  if (allowedError !== undefined) {
    return { ok: false, error: allowedError }
  }
  const requireSignature = stackSignatureRequired(options.environment, options.requireSignature)
  if (isSignedStackEnvelopeV2(raw)) {
    return verifyV2Ed25519Envelope(raw, options, requireSignature)
  }
  if (requireSignature) {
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
