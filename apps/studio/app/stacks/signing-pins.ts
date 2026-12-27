import {
  buildStackTrustManifest,
  readStackTrustManifestGlobal,
  trustManifestToVerifyOptions,
  type StackTrustManifest,
} from '@tamesystems/rondo-host'
import {
  deriveEd25519PublicKeyHex,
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
 * Collects all Ed25519 public keys trusted by Studio for verifying live PD revisions during
 * second-publish review and rollback: boot-pinned `trust-manifest.js`, saved Studio public key,
 * and the public key derived from the dialog's active signing key.
 */
export function resolveStudioPinnedPublicKeys(options?: {
  readonly signingKeyId?: string | undefined
  readonly signingPrivateKeyHex?: string | undefined
  readonly generatedPublicKeyHex?: string | undefined
}): Readonly<Record<string, string>> | undefined {
  const keys: Record<string, string> = {}
  const manifest = readStackTrustManifestGlobal()
  if (manifest.status === 'ok') {
    Object.assign(keys, manifest.manifest.publicKeys)
  }
  const stored = loadSigningPublicKey()
  if (stored !== undefined) {
    keys[stored.keyId] = stored.publicKeyHex
  }
  const activeKeyId = options?.signingKeyId?.trim() ?? ''
  const activePub = activeKeyId !== '' ? resolveActiveDialogPublicKey(options) : undefined
  if (activePub !== undefined) {
    keys[activeKeyId] = activePub
  }
  return Object.keys(keys).length > 0 ? keys : undefined
}

/** Reads the boot-pinned `StackTrustManifest` when loaded on the page global. */
export function readBootTrustManifest(): StackTrustManifest | undefined {
  const manifest = readStackTrustManifestGlobal()
  return manifest.status === 'ok' ? manifest.manifest : undefined
}

/**
 * Resolves full `VerifyStackEnvelopeOptions` for Studio publish and rollback paths, always
 * preserving boot-pinned `trust-manifest.js` key lifecycle metadata (`keyStates`, `revokedKeyIds`,
 * `keyNotAfter`, `allowedEnvironments`) whenever a boot or explicit trust manifest is present.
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
  const manifest = options?.trustManifest ?? readBootTrustManifest()
  if (manifest !== undefined) {
    return trustManifestToVerifyOptions(manifest)
  }
  const pinnedKeys = resolveStudioPinnedPublicKeys(options)
  return pinnedKeys !== undefined
    ? resolveHostTrustPolicy(environment, { publicKeys: pinnedKeys })
    : undefined
}
