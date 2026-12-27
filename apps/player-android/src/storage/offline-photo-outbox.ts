import type { StackStorage } from '@tamesystems/rondo-stacks/core'

// Filesystem content-addressed offline photo outbox for JD Edwards F00165 Media Object uploads.
// Binary JPEG payloads live in app-private storage keyed by SHA-256 hex digest (`<dir>/<sha256>.bin`)
// so multi-megabyte base64 blobs are never stuffed into SQLite JSON rows; SQLite stores only
// lightweight metadata & queue state for crash-safe background drain on reconnect.

const OUTBOX_INDEX_KEY = 'e1_player_photo_outbox_v1'
const OUTBOX_CONFIRMED_PREFIX = 'e1_player_photo_outbox_confirmed_v1:'

export type OfflinePhotoStatus = 'queued' | 'uploading' | 'uploaded' | 'failed'

export interface OfflinePhotoSessionIdentity {
  readonly userId: string
  readonly environment: string
  readonly targetIdentity: string
}

export interface OfflinePhotoEntry {
  readonly id: string
  readonly sha256: string
  readonly fileUri: string
  readonly fileName: string
  readonly mimeType: string
  readonly byteLength: number
  readonly moStructure: string
  readonly moKey: readonly string[]
  readonly sessionIdentity?: OfflinePhotoSessionIdentity | undefined
  readonly status: OfflinePhotoStatus
  readonly createdAtMs: number
  readonly updatedAtMs: number
  readonly error?: string | undefined
}

export interface PhotoFileSystemAdapter {
  writeBytes(sha256: string, bytes: Uint8Array): Promise<string>
  readBytes(fileUri: string): Promise<Uint8Array | undefined>
  deleteFile(fileUri: string): Promise<void>
}

export interface EnqueueOfflinePhotoInput {
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
  readonly moStructure: string
  readonly moKey: readonly string[]
  readonly sessionIdentity?: OfflinePhotoSessionIdentity | undefined
}

export interface DrainOfflinePhotoResult {
  readonly uploaded: number
  readonly failed: number
  readonly remaining: number
  readonly skippedWrongSession?: number | undefined
}

export interface OfflinePhotoOutbox {
  enqueue(input: EnqueueOfflinePhotoInput): Promise<OfflinePhotoEntry>
  list(): Promise<readonly OfflinePhotoEntry[]>
  readBytes(entry: OfflinePhotoEntry): Promise<Uint8Array | undefined>
  drain(options: {
    readonly isOnline: boolean
    readonly currentSessionIdentity?: OfflinePhotoSessionIdentity | undefined
    readonly isSessionLive?: (() => boolean) | undefined
    readonly upload: (
      entry: OfflinePhotoEntry,
      bytes: Uint8Array,
    ) => Promise<{ readonly ok: boolean; readonly error?: string | undefined }>
  }): Promise<DrainOfflinePhotoResult>
  purgeUploaded(): Promise<number>
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function encodeBase64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0
    const b1 = bytes[i + 1] ?? 0
    const b2 = bytes[i + 2] ?? 0
    const triple = (b0 << 16) | (b1 << 8) | b2
    out += BASE64_CHARS[(triple >> 18) & 0x3f]
    out += BASE64_CHARS[(triple >> 12) & 0x3f]
    out += i + 1 < bytes.length ? BASE64_CHARS[(triple >> 6) & 0x3f] : '='
    out += i + 2 < bytes.length ? BASE64_CHARS[triple & 0x3f] : '='
  }
  return out
}

function decodeBase64(base64: string): Uint8Array {
  const clean = base64.replaceAll(/[^A-Za-z0-9+/=]/g, '')
  let pad = 0
  if (clean.endsWith('==')) {
    pad = 2
  } else if (clean.endsWith('=')) {
    pad = 1
  }
  const outLen = Math.max(0, Math.floor((clean.length * 3) / 4) - pad)
  const out = new Uint8Array(outLen)
  let outIdx = 0
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64_CHARS.indexOf(clean[i] ?? 'A')
    const c1 = BASE64_CHARS.indexOf(clean[i + 1] ?? 'A')
    const c2 = BASE64_CHARS.indexOf(clean[i + 2] ?? 'A')
    const c3 = BASE64_CHARS.indexOf(clean[i + 3] ?? 'A')
    const triple = (c0 << 18) | (c1 << 12) | ((c2 & 0x3f) << 6) | (c3 & 0x3f)
    if (outIdx < outLen) {
      out[outIdx++] = (triple >> 16) & 0xff
    }
    if (outIdx < outLen) {
      out[outIdx++] = (triple >> 8) & 0xff
    }
    if (outIdx < outLen) {
      out[outIdx++] = triple & 0xff
    }
  }
  return out
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  if (globalThis.crypto?.subtle !== undefined) {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', copy))
    let hex = ''
    for (const b of digest) {
      hex += b.toString(16).padStart(2, '0')
    }
    return hex
  }
  const expoCrypto = (await import('expo-crypto')) as unknown as {
    digestStringAsync?: (algorithm: string, data: string) => Promise<string>
  }
  if (typeof expoCrypto.digestStringAsync === 'function') {
    return (await expoCrypto.digestStringAsync('SHA-256', encodeBase64(bytes))).toLowerCase()
  }
  throw new Error('SHA-256 digest is unavailable on this runtime for photo content addressing.')
}

function createExpoPhotoFileSystemAdapter(): PhotoFileSystemAdapter {
  const resolveModernFs = async () => {
    const fsMod = (await import('expo-file-system')) as unknown as {
      Paths?: { readonly document?: unknown }
      Directory?: new (...uris: unknown[]) => {
        readonly uri: string
        create?: (opts?: { intermediates?: boolean; idempotent?: boolean }) => void
      }
      File?: new (...uris: unknown[]) => {
        readonly uri: string
        readonly exists?: boolean
        write: (content: Uint8Array | string) => void | Promise<void>
        bytes: () => Promise<Uint8Array>
        delete: () => void | Promise<void>
      }
    }
    if (
      fsMod.Paths?.document !== undefined &&
      typeof fsMod.Directory === 'function' &&
      typeof fsMod.File === 'function'
    ) {
      const dir = new fsMod.Directory(fsMod.Paths.document, 'e1-photo-outbox')
      dir.create?.({ intermediates: true, idempotent: true })
      return { kind: 'modern' as const, File: fsMod.File, dir }
    }
    return undefined
  }

  const resolveLegacyFs = async () => {
    const legacySpec = 'expo-file-system/legacy'
    const fsMod = (await import(/* @vite-ignore */ legacySpec)) as unknown as {
      documentDirectory?: string | null
      makeDirectoryAsync?: (uri: string, opts?: { intermediates?: boolean }) => Promise<void>
      writeAsStringAsync?: (
        uri: string,
        contents: string,
        opts?: { encoding?: string },
      ) => Promise<void>
      readAsStringAsync?: (uri: string, opts?: { encoding?: string }) => Promise<string>
      deleteAsync?: (uri: string, opts?: { idempotent?: boolean }) => Promise<void>
    }
    const base = fsMod.documentDirectory
    if (!base) {
      throw new Error('Expo documentDirectory is unavailable for offline photo storage.')
    }
    const dir = `${base}e1-photo-outbox/`
    await fsMod.makeDirectoryAsync?.(dir, { intermediates: true })
    return { fsMod, dir }
  }

  return {
    async writeBytes(sha256: string, bytes: Uint8Array): Promise<string> {
      const modern = await resolveModernFs()
      if (modern !== undefined) {
        const file = new modern.File(modern.dir, `${sha256}.bin`)
        await file.write(bytes)
        return file.uri
      }
      const { fsMod, dir } = await resolveLegacyFs()
      const uri = `${dir}${sha256}.bin`
      if (typeof fsMod.writeAsStringAsync !== 'function') {
        throw new Error('Expo FileSystem writeAsStringAsync is unavailable.')
      }
      await fsMod.writeAsStringAsync(uri, encodeBase64(bytes), { encoding: 'base64' })
      return uri
    },
    async readBytes(fileUri: string): Promise<Uint8Array | undefined> {
      const modern = await resolveModernFs()
      if (modern !== undefined) {
        try {
          const file = new modern.File(fileUri)
          if (file.exists === false) {
            return undefined
          }
          return await file.bytes()
        } catch {
          return undefined
        }
      }
      const { fsMod } = await resolveLegacyFs()
      if (typeof fsMod.readAsStringAsync !== 'function') {
        return undefined
      }
      try {
        const b64 = await fsMod.readAsStringAsync(fileUri, { encoding: 'base64' })
        return decodeBase64(b64)
      } catch {
        return undefined
      }
    },
    async deleteFile(fileUri: string): Promise<void> {
      const modern = await resolveModernFs()
      if (modern !== undefined) {
        try {
          const file = new modern.File(fileUri)
          await file.delete()
        } catch {
          // Best-effort post-persist cleanup.
        }
        return
      }
      const { fsMod } = await resolveLegacyFs()
      await fsMod.deleteAsync?.(fileUri, { idempotent: true })
    },
  }
}

function parseEntries(raw: string | null): OfflinePhotoEntry[] {
  if (!raw) {
    return []
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as OfflinePhotoEntry[]) : []
  } catch {
    return []
  }
}

function matchesPhotoSession(
  entrySession: OfflinePhotoSessionIdentity | undefined,
  currentSession: OfflinePhotoSessionIdentity | undefined,
): boolean {
  if (currentSession === undefined) {
    return true
  }
  if (entrySession === undefined) {
    return false
  }
  const entryUser = entrySession.userId.trim().toUpperCase()
  const currentUser = currentSession.userId.trim().toUpperCase()
  const entryEnv = entrySession.environment.trim().toUpperCase()
  const currentEnv = currentSession.environment.trim().toUpperCase()
  const entryTarget = entrySession.targetIdentity.trim().replace(/^ais:/i, '').replace(/\/+$/, '')
  const currentTarget = currentSession.targetIdentity
    .trim()
    .replace(/^ais:/i, '')
    .replace(/\/+$/, '')
  if (
    entryUser === '' ||
    currentUser === '' ||
    entryEnv === '' ||
    currentEnv === '' ||
    entryTarget === '' ||
    currentTarget === ''
  ) {
    return false
  }
  return entryUser === currentUser && entryEnv === currentEnv && entryTarget === currentTarget
}

function hasOtherPendingFileRef(
  entries: readonly OfflinePhotoEntry[],
  processedIds: ReadonlySet<string>,
  currentEntry: OfflinePhotoEntry,
): boolean {
  return entries.some(
    (other) =>
      other.id !== currentEntry.id &&
      !processedIds.has(other.id) &&
      other.status !== 'uploaded' &&
      other.fileUri === currentEntry.fileUri,
  )
}

async function verifyPhotoBytes(
  fs: PhotoFileSystemAdapter,
  entry: OfflinePhotoEntry,
): Promise<Uint8Array | undefined> {
  const bytes = await fs.readBytes(entry.fileUri)
  if (bytes === undefined) {
    return undefined
  }
  return (await computeSha256Hex(bytes)) === entry.sha256 ? bytes : undefined
}

async function hasDurableConfirmedMarker(
  store: StackStorage | undefined,
  entryId: string,
): Promise<boolean> {
  if (store === undefined) {
    return false
  }
  try {
    return (await store.getItem(`${OUTBOX_CONFIRMED_PREFIX}${entryId}`)) === '1'
  } catch {
    return false
  }
}

async function persistDurableConfirmedMarkerBestEffort(
  store: StackStorage | undefined,
  entryId: string,
): Promise<void> {
  if (store === undefined) {
    return
  }
  try {
    await store.setItem(`${OUTBOX_CONFIRMED_PREFIX}${entryId}`, '1')
  } catch {
    // Fallback in-memory confirmation set remains active for same-process retries.
  }
}

async function clearDurableConfirmedMarkerBestEffort(
  store: StackStorage | undefined,
  entryId: string,
): Promise<void> {
  if (store === undefined) {
    return
  }
  try {
    await store.removeItem(`${OUTBOX_CONFIRMED_PREFIX}${entryId}`)
  } catch {
    // Best-effort cleanup after index save already persisted status='uploaded'.
  }
}

async function drainSinglePhotoEntry(options: {
  readonly entry: OfflinePhotoEntry
  readonly store: StackStorage | undefined
  readonly uploadedIds: Set<string>
  readonly confirmedUploadedIds: Set<string>
  readonly fs: PhotoFileSystemAdapter
  readonly now: () => number
  readonly currentSessionIdentity?: OfflinePhotoSessionIdentity | undefined
  readonly isSessionLive?: (() => boolean) | undefined
  readonly upload: (
    entry: OfflinePhotoEntry,
    bytes: Uint8Array,
  ) => Promise<{ readonly ok: boolean; readonly error?: string | undefined }>
}): Promise<{
  readonly nextEntry: OfflinePhotoEntry
  readonly status: 'noop' | 'skipped' | 'uploaded' | 'failed'
}> {
  const {
    entry,
    store,
    uploadedIds,
    confirmedUploadedIds,
    fs,
    now,
    currentSessionIdentity,
    isSessionLive,
    upload,
  } = options
  if (entry.status === 'uploaded' || (isSessionLive !== undefined && !isSessionLive())) {
    return { nextEntry: entry, status: 'noop' }
  }
  if (confirmedUploadedIds.has(entry.id) || (await hasDurableConfirmedMarker(store, entry.id))) {
    // Upload was already confirmed in an earlier drain whose index persistence failed; never
    // re-upload duplicate bytes to JD Edwards, just settle its index status to 'uploaded'.
    confirmedUploadedIds.add(entry.id)
    uploadedIds.add(entry.id)
    return {
      status: 'uploaded',
      nextEntry: { ...entry, status: 'uploaded', updatedAtMs: now(), error: undefined },
    }
  }
  if (!matchesPhotoSession(entry.sessionIdentity, currentSessionIdentity)) {
    return { nextEntry: entry, status: 'skipped' }
  }
  const bytes = await verifyPhotoBytes(fs, entry)
  if (bytes === undefined) {
    return {
      status: 'failed',
      nextEntry: {
        ...entry,
        status: 'failed',
        updatedAtMs: now(),
        error: 'Local photo file is missing or failed SHA-256 integrity verification.',
      },
    }
  }
  try {
    const outcome = await upload(entry, bytes)
    if (outcome.ok) {
      confirmedUploadedIds.add(entry.id)
      uploadedIds.add(entry.id)
      await persistDurableConfirmedMarkerBestEffort(store, entry.id)
      return {
        status: 'uploaded',
        nextEntry: { ...entry, status: 'uploaded', updatedAtMs: now(), error: undefined },
      }
    }
    return {
      status: 'failed',
      nextEntry: {
        ...entry,
        status: 'failed',
        updatedAtMs: now(),
        error: outcome.error ?? 'Photo upload did not confirm.',
      },
    }
  } catch (caught: unknown) {
    return {
      status: 'failed',
      nextEntry: {
        ...entry,
        status: 'failed',
        updatedAtMs: now(),
        error: caught instanceof Error ? caught.message : String(caught),
      },
    }
  }
}

const STORAGE_OUTBOX_MUTEXES = new WeakMap<StackStorage, Promise<unknown>>()
const STORAGE_CONFIRMED_UPLOADS = new WeakMap<StackStorage, Set<string>>()
const fallbackConfirmedUploads = new Set<string>()
let globalPhotoEntrySeq = 0
let fallbackOutboxMutex: Promise<unknown> = Promise.resolve()

function confirmedUploadsForStorage(storageGetter: () => StackStorage | undefined): Set<string> {
  const store = storageGetter()
  if (store === undefined) {
    return fallbackConfirmedUploads
  }
  let set = STORAGE_CONFIRMED_UPLOADS.get(store)
  if (set === undefined) {
    set = new Set<string>()
    STORAGE_CONFIRMED_UPLOADS.set(store, set)
  }
  return set
}

function nextUniquePhotoEntryId(ts: number): string {
  globalPhotoEntrySeq += 1
  const nonce = Math.random().toString(36).slice(2, 8)
  return `photo-${ts}-${globalPhotoEntrySeq}-${nonce}`
}

function runSerializedForStorage<T>(
  storageGetter: () => StackStorage | undefined,
  work: () => Promise<T>,
): Promise<T> {
  const store = storageGetter()
  const prev =
    store !== undefined
      ? (STORAGE_OUTBOX_MUTEXES.get(store) ?? Promise.resolve())
      : fallbackOutboxMutex
  const nextOp = prev.then(work, work)
  const settled = nextOp.then(
    () => undefined,
    () => undefined,
  )
  if (store !== undefined) {
    STORAGE_OUTBOX_MUTEXES.set(store, settled)
  } else {
    fallbackOutboxMutex = settled
  }
  return nextOp
}

export function createOfflinePhotoOutbox(options: {
  readonly storage: () => StackStorage | undefined
  readonly fs?: PhotoFileSystemAdapter | undefined
  readonly now?: (() => number) | undefined
}): OfflinePhotoOutbox {
  const fs = options.fs ?? createExpoPhotoFileSystemAdapter()
  const now = options.now ?? (() => Date.now())

  const runSerialized = <T>(work: () => Promise<T>): Promise<T> =>
    runSerializedForStorage(options.storage, work)

  const loadEntries = async (): Promise<OfflinePhotoEntry[]> => {
    const store = options.storage()
    if (store === undefined) {
      return []
    }
    return parseEntries(await store.getItem(OUTBOX_INDEX_KEY))
  }

  const saveEntries = async (entries: readonly OfflinePhotoEntry[]): Promise<void> => {
    const store = options.storage()
    if (store === undefined) {
      throw new Error('Durable storage is unavailable for offline photo outbox metadata.')
    }
    await store.setItem(OUTBOX_INDEX_KEY, JSON.stringify(entries))
  }

  return {
    enqueue(input: EnqueueOfflinePhotoInput): Promise<OfflinePhotoEntry> {
      return runSerialized(async () => {
        const sha256 = await computeSha256Hex(input.bytes)
        const fileUri = await fs.writeBytes(sha256, input.bytes)
        const ts = now()
        const entry: OfflinePhotoEntry = {
          id: nextUniquePhotoEntryId(ts),
          sha256,
          fileUri,
          fileName: input.fileName,
          mimeType: input.mimeType,
          byteLength: input.bytes.byteLength,
          moStructure: input.moStructure,
          moKey: [...input.moKey],
          ...(input.sessionIdentity !== undefined
            ? { sessionIdentity: input.sessionIdentity }
            : {}),
          status: 'queued',
          createdAtMs: ts,
          updatedAtMs: ts,
        }
        const entries = await loadEntries()
        entries.push(entry)
        await saveEntries(entries)
        return entry
      })
    },

    async list(): Promise<readonly OfflinePhotoEntry[]> {
      return await loadEntries()
    },

    async readBytes(entry: OfflinePhotoEntry): Promise<Uint8Array | undefined> {
      const bytes = await fs.readBytes(entry.fileUri)
      if (bytes === undefined) {
        return undefined
      }
      const digest = await computeSha256Hex(bytes)
      return digest === entry.sha256 ? bytes : undefined
    },

    drain({
      isOnline,
      currentSessionIdentity,
      isSessionLive,
      upload,
    }): Promise<DrainOfflinePhotoResult> {
      return runSerialized(async () => {
        const entries = await loadEntries()
        if (!isOnline) {
          const remaining = entries.filter((e) => e.status !== 'uploaded').length
          return { uploaded: 0, failed: 0, remaining }
        }
        const store = options.storage()
        const confirmedUploadedIds = confirmedUploadsForStorage(options.storage)
        const uploadedIds = new Set<string>()
        let uploaded = 0
        let failed = 0
        let skippedWrongSession = 0
        const next: OfflinePhotoEntry[] = []
        for (const entry of entries) {
          const res = await drainSinglePhotoEntry({
            entry,
            store,
            uploadedIds,
            confirmedUploadedIds,
            fs,
            now,
            currentSessionIdentity,
            isSessionLive,
            upload,
          })
          next.push(res.nextEntry)
          if (res.status === 'uploaded') {
            uploaded += 1
          } else if (res.status === 'failed') {
            failed += 1
          } else if (res.status === 'skipped') {
            skippedWrongSession += 1
          }
        }
        await saveEntries(next)
        for (const id of uploadedIds) {
          confirmedUploadedIds.delete(id)
          await clearDurableConfirmedMarkerBestEffort(store, id)
        }
        // Delete local binary files ONLY AFTER durable index persistence succeeds, and only when
        // no remaining unuploaded entry still references the same content-addressed fileUri.
        const deletedUris = new Set<string>()
        for (const entry of next) {
          if (
            uploadedIds.has(entry.id) &&
            !deletedUris.has(entry.fileUri) &&
            !hasOtherPendingFileRef(next, uploadedIds, entry)
          ) {
            deletedUris.add(entry.fileUri)
            await fs.deleteFile(entry.fileUri).catch(() => undefined)
          }
        }
        const remaining = next.filter((e) => e.status !== 'uploaded').length
        return {
          uploaded,
          failed,
          remaining,
          ...(skippedWrongSession > 0 ? { skippedWrongSession } : {}),
        }
      })
    },

    purgeUploaded(): Promise<number> {
      return runSerialized(async () => {
        const entries = await loadEntries()
        const kept = entries.filter((e) => e.status !== 'uploaded')
        const removed = entries.length - kept.length
        if (removed > 0) {
          await saveEntries(kept)
        }
        return removed
      })
    },
  }
}
