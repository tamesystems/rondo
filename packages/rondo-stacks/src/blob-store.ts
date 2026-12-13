import type { StackStorage } from './bulk-recovery.ts'

// Content-addressed binary blob store for offline Media Object photo/PDF uploads (Phase 20 — Wave 2).
// Keeps large binary payloads out of JSON state & journal records; mobile targets can plug in
// `expo-file-system` and web targets can use IndexedDB or the built-in StackStorage fallback.

const BLOB_STORAGE_PREFIX = 'e1-stacks.blob.'

export interface BlobUploadInput {
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
}

export interface StoredBlobRecord {
  readonly blobId: string
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
  readonly sizeBytes: number
  readonly createdAt: number
}

export interface StackBlobStore {
  put(input: BlobUploadInput): Promise<string>
  get(blobId: string): Promise<StoredBlobRecord | undefined>
  remove(blobId: string): Promise<void>
}

/** Deterministic FNV-1a 32-bit hex content fingerprint (strict-CSP, zero WebCrypto dependency). */
export function computeBlobContentId(bytes: Uint8Array, fileName: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < bytes.byteLength; i += 1) {
    hash ^= bytes[i] ?? 0
    hash = Math.imul(hash, 0x01000193)
  }
  for (let i = 0; i < fileName.length; i += 1) {
    hash ^= fileName.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0')
  return `blob_${hex}_${bytes.byteLength}`
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0)
  }
  return btoa(binary)
}

function base64ToBytes(encoded: string): Uint8Array {
  const binary = atob(encoded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

/** Fast in-memory content-addressed blob store (used in tests and ephemeral sessions). */
export function createMemoryBlobStore(now: () => number = () => Date.now()): StackBlobStore {
  const map = new Map<string, StoredBlobRecord>()
  return {
    async put(input) {
      const blobId = computeBlobContentId(input.bytes, input.fileName)
      const copy = new Uint8Array(input.bytes.byteLength)
      copy.set(input.bytes)
      map.set(blobId, {
        blobId,
        fileName: input.fileName,
        mimeType: input.mimeType,
        bytes: copy,
        sizeBytes: copy.byteLength,
        createdAt: now(),
      })
      return blobId
    },
    async get(blobId) {
      return map.get(blobId)
    },
    async remove(blobId) {
      map.delete(blobId)
    },
  }
}

/** Durable fallback blob store persisted via any async/sync `StackStorage` (e.g. SQLite / sessionStorage). */
export function createStorageBlobStore(
  storage: StackStorage,
  now: () => number = () => Date.now(),
): StackBlobStore {
  return {
    async put(input) {
      const blobId = computeBlobContentId(input.bytes, input.fileName)
      const payload = JSON.stringify({
        blobId,
        fileName: input.fileName,
        mimeType: input.mimeType,
        base64: bytesToBase64(input.bytes),
        sizeBytes: input.bytes.byteLength,
        createdAt: now(),
      })
      await storage.setItem(`${BLOB_STORAGE_PREFIX}${blobId}`, payload)
      return blobId
    },
    async get(blobId) {
      const raw = await storage.getItem(`${BLOB_STORAGE_PREFIX}${blobId}`)
      if (raw === null || raw.trim() === '') {
        return undefined
      }
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>
        if (
          typeof parsed['fileName'] !== 'string' ||
          typeof parsed['mimeType'] !== 'string' ||
          typeof parsed['base64'] !== 'string'
        ) {
          return undefined
        }
        const bytes = base64ToBytes(parsed['base64'])
        return {
          blobId,
          fileName: parsed['fileName'],
          mimeType: parsed['mimeType'],
          bytes,
          sizeBytes: bytes.byteLength,
          createdAt: typeof parsed['createdAt'] === 'number' ? parsed['createdAt'] : 0,
        }
      } catch {
        return undefined
      }
    },
    async remove(blobId) {
      await storage.removeItem(`${BLOB_STORAGE_PREFIX}${blobId}`)
    },
  }
}
