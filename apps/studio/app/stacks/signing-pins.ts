import {
  buildStackTrustManifest,
  readStackTrustManifestGlobal,
  trustManifestToVerifyOptions,
  type StackTrustManifest,
} from '@tamesystems/rondo-host'
import {
  deriveEd25519PublicKeyHex,
  isNonProductionJdeEnvironment,
  resolveHostTrustPolicy,
  type VerifyStackEnvelopeOptions,
} from '@tamesystems/rondo-stacks'

// Public-only transport from the Promotion wizard's generated key pair to the Classic Page
// export modal. The private key never enters this store or anything persisted by Studio.

const SIGNING_PUBLIC_KEY_STORAGE = 'rondo.ed25519.publicKey.v1'

export interface StoredSigningPublicKey {
  readonly keyId: string
  readonly publicKeyHex: string
}

export interface TrustPinFields {
  readonly keyId: string
  readonly publicKeyHex: string
  readonly environmentsText: string
}

export function saveSigningPublicKey(keyId: string, publicKeyHex: string): void {
  const cleanKeyId = keyId.trim()
  const cleanPublicKey = publicKeyHex.trim()
  if (cleanKeyId === '' || cleanPublicKey === '') {
    return
  }
  if (typeof globalThis.localStorage === 'undefined') {
    return
  }
  try {
    globalThis.localStorage.setItem(
      SIGNING_PUBLIC_KEY_STORAGE,
      JSON.stringify({ keyId: cleanKeyId, publicKeyHex: cleanPublicKey }),
    )
  } catch {
    // Restricted iframe or storage quota: the admin can still paste the public key manually.
  }
}

export function loadSigningPublicKey(): StoredSigningPublicKey | undefined {
  if (typeof globalThis.localStorage === 'undefined') {
    return undefined
  }
  try {
    const raw = globalThis.localStorage.getItem(SIGNING_PUBLIC_KEY_STORAGE)
    if (raw === null) {
      return undefined
    }
    const parsed = JSON.parse(raw) as { readonly keyId?: unknown; readonly publicKeyHex?: unknown }
    if (typeof parsed.keyId !== 'string' || typeof parsed.publicKeyHex !== 'string') {
      return undefined
    }
    const keyId = parsed.keyId.trim()
    const publicKeyHex = parsed.publicKeyHex.trim()
    return keyId !== '' && publicKeyHex !== '' ? { keyId, publicKeyHex } : undefined
  } catch {
    return undefined
  }
}

export function resolveTrustManifestFields(fields: TrustPinFields): {
  readonly manifest?: StackTrustManifest | undefined
  readonly error?: string | undefined
} {
  const keyId = fields.keyId.trim()
  const publicKeyHex = fields.publicKeyHex.trim()
  if (keyId === '' && publicKeyHex === '') {
    return {}
  }
  if (keyId === '') {
    return { error: 'Enter the signing key ID that matches the pinned public key.' }
  }
  if (publicKeyHex === '') {
    return {
      error: `Enter the 64-character hex Ed25519 public key for key ID "${keyId}".`,
    }
  }
  const allowedEnvironments = fields.environmentsText
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
  const parsed = buildStackTrustManifest({
    publicKeys: { [keyId]: publicKeyHex },
    allowedEnvironments,
  })
  return parsed.ok ? { manifest: parsed.manifest } : { error: parsed.error }
}

function resolveActiveDialogPublicKey(options?: {
  readonly signingPrivateKeyHex?: string | undefined
  readonly generatedPublicKeyHex?: string | undefined
}): string | undefined {
  const generated = options?.generatedPublicKeyHex?.trim() ?? ''
  if (/^[0-9a-f]{64}$/i.test(generated)) {
    return generated.toLowerCase()
  }
  const priv = options?.signingPrivateKeyHex?.trim() ?? ''
  if (!/^[0-9a-f]{64}$/i.test(priv)) {
    return undefined
  }
  try {
    return deriveEd25519PublicKeyHex(priv)
  } catch {
    return undefined
  }
}

/**
 * Collects Ed25519 public keys trusted by Studio. Boot-pinned `trust-manifest.js` entries ALWAYS
 * take precedence and can never be overwritten by `localStorage` or dialog keys. Dialog-derived
 * keys are only included when explicitly opted in (`allowSelfDerivedPin: true`, non-prod only).
 */
export function resolveStudioPinnedPublicKeys(options?: {
  readonly signingKeyId?: string | undefined
  readonly signingPrivateKeyHex?: string | undefined
  readonly generatedPublicKeyHex?: string | undefined
  readonly allowSelfDerivedPin?: boolean | undefined
}): Readonly<Record<string, string>> | undefined {
  const keys: Record<string, string> = {}
  const stored = loadSigningPublicKey()
  if (stored !== undefined) {
    keys[stored.keyId] = stored.publicKeyHex
  }
  if (options?.allowSelfDerivedPin === true) {
    const activeKeyId = options.signingKeyId?.trim() ?? ''
    const activePub = activeKeyId !== '' ? resolveActiveDialogPublicKey(options) : undefined
    if (activePub !== undefined) {
      keys[activeKeyId] = activePub
    }
  }
  const manifest = readStackTrustManifestGlobal()
  if (manifest.status === 'ok') {
    // Boot-pinned trust manifest always wins over localStorage or dialog keys.
    Object.assign(keys, manifest.manifest.publicKeys)
  }
  return Object.keys(keys).length > 0 ? keys : undefined
}

/** Reads the boot-pinned `StackTrustManifest` when loaded on the page global. */
export function readBootTrustManifest(): StackTrustManifest | undefined {
  const manifest = readStackTrustManifestGlobal()
  return manifest.status === 'ok' ? manifest.manifest : undefined
}

export type StudioTrustPolicyResult =
  | { readonly ok: true; readonly verifyOptions?: VerifyStackEnvelopeOptions | undefined }
  | { readonly ok: false; readonly error: string }

/**
 * Resolves full `VerifyStackEnvelopeOptions` for Studio review, publish, and rollback paths:
 * - Preserves full boot/explicit trust manifest lifecycle metadata (`keyStates`, `revokedKeyIds`,
 *   `keyNotAfter`, `allowedEnvironments`).
 * - Fails closed when the boot-pinned `trust-manifest.js` is malformed (never treats invalid as absent).
 * - Never self-derives a production trust pin from the entered `signingPrivateKeyHex`.
 */
export function resolveStudioTrustPolicy(
  environment: string,
  options?: {
    readonly trustManifest?: StackTrustManifest | undefined
    readonly signingKeyId?: string | undefined
    readonly signingPrivateKeyHex?: string | undefined
    readonly generatedPublicKeyHex?: string | undefined
    readonly allowSelfDerivedPin?: boolean | undefined
  },
): StudioTrustPolicyResult {
  if (options?.trustManifest !== undefined) {
    return { ok: true, verifyOptions: trustManifestToVerifyOptions(options.trustManifest) }
  }
  const boot = readStackTrustManifestGlobal()
  if (boot.status === 'invalid') {
    return {
      ok: false,
      error: `Boot-pinned trust manifest is invalid: ${boot.error}`,
    }
  }
  if (boot.status === 'ok') {
    return { ok: true, verifyOptions: trustManifestToVerifyOptions(boot.manifest) }
  }
  const nonProd = isNonProductionJdeEnvironment(environment)
  if (!nonProd) {
    // Production without a boot/explicit trust manifest: only allow pre-saved public keys,
    // never self-derive a trust pin from the submitted private key.
    const stored = loadSigningPublicKey()
    return stored !== undefined
      ? {
          ok: true,
          verifyOptions: resolveHostTrustPolicy(environment, {
            publicKeys: { [stored.keyId]: stored.publicKeyHex },
          }),
        }
      : { ok: true, verifyOptions: undefined }
  }
  const pinnedKeys = resolveStudioPinnedPublicKeys({
    ...options,
    allowSelfDerivedPin: options?.allowSelfDerivedPin ?? true,
  })
  return {
    ok: true,
    verifyOptions:
      pinnedKeys !== undefined
        ? resolveHostTrustPolicy(environment, { publicKeys: pinnedKeys })
        : undefined,
  }
}

/**
 * Resolves full `VerifyStackEnvelopeOptions` for Studio publish and rollback paths, throwing
 * fail-closed if the boot-pinned `trust-manifest.js` is malformed.
 */
export function resolveStudioTrustVerifyOptions(
  environment: string,
  options?: {
    readonly trustManifest?: StackTrustManifest | undefined
    readonly signingKeyId?: string | undefined
    readonly signingPrivateKeyHex?: string | undefined
    readonly generatedPublicKeyHex?: string | undefined
  },
): VerifyStackEnvelopeOptions | undefined {
  const resolved = resolveStudioTrustPolicy(environment, options)
  if (!resolved.ok) {
    throw new Error(`${resolved.error} Nothing was sent to JD Edwards.`)
  }
  return resolved.verifyOptions
}
