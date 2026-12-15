import { buildStackTrustManifest, type StackTrustManifest } from '@tamesystems/rondo-host'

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
