import {
  computeOpaqueCasRevision,
  createCasKeyValueJournalStore,
  type CasKeyValueStorageLike,
  type CasKv,
  type CasKvEntry,
  type CasKvMutationOptions,
  type CasKvValue,
  type CasResult,
} from '@tamesystems/durable-effects'
import {
  parseStackTrustManifest,
  trustManifestToVerifyOptions,
  type IgnitionLockLease,
} from '@tamesystems/rondo-host'
import {
  defaultStackRuntimeEnv,
  isTagWriteResult,
  normalizeTagQuality,
  type StackLockManager,
  type StackRuntimeEnv,
  type StackStorage,
  type StackStorageMutationOptions,
  type StackTagBridge,
  type TagSnapshot,
  type TagValueEntry,
  type TagWriteResult,
} from '@tamesystems/rondo-stacks/core'

import {
  createStationFenceCoordinator,
  verifyGatewayTagSnapshot,
  type HeartbeatSample,
  type ServerSnapshotGuardResult,
  type ServerTagReading,
  type StationFenceCoordinator,
} from './gateway-cps-coordinator.ts'
// - `createPerspectiveTagBridge`: adapts Designer `props.tagInputs` + `writeTag` delegate into `StackTagBridge`
// - `createIgnitionRuntimeEnv`: wires strict Gateway SQLite CAS + native prefix `list`
//   (`/data/e1-stacks/checkpoints/*`) and operation-bound server-fenced Gateway lock leases.

const IGNITION_LOCK_PREFIX = 'e1-stacks.ignition.'

export interface PerspectiveTagInputObject {
  readonly value: unknown
  readonly quality?: unknown
  readonly timestamp?: number | undefined
  readonly sourcePath?: string | undefined
}

export type PerspectiveTagInputMap = Readonly<
  Record<string, PerspectiveTagInputObject | string | number | boolean | null | undefined>
>

export interface PerspectiveTagBridge extends StackTagBridge {
  syncInputs(inputs: PerspectiveTagInputMap | undefined): void
  verifySnapshot(options: {
    readonly previousHeartbeat: HeartbeatSample | undefined
    readonly currentHeartbeat: HeartbeatSample
    readonly maxHeartbeatAgeMs: number
    readonly nowMs: number
    readonly serverTags: Readonly<Record<string, ServerTagReading>>
  }): ServerSnapshotGuardResult
}

export interface IgnitionRuntimeEnv extends StackRuntimeEnv {
  readonly stationFence: StationFenceCoordinator
}

export type IgnitionTrustConfigResult =
  | { readonly status: 'absent' }
  | {
      readonly status: 'ok'
      readonly verifyOptions: ReturnType<typeof trustManifestToVerifyOptions>
    }
  | { readonly status: 'invalid'; readonly error: string }

export interface IgnitionTrustConfigOptions {
  readonly basePath?: string | undefined
  readonly connectionProfile?: string | undefined
  readonly stationKey?: string | undefined
  readonly csrfToken?: string | (() => string | undefined) | undefined
  readonly perspectiveSessionToken?: string | (() => string | undefined) | undefined
  readonly fetch?: typeof fetch | undefined
}

/**
 * Fetches the Gateway-side `trust.json` manifest (`GET <basePath>/trust`). The returned pins are
 * authoritative for the Ignition host; Perspective view/page scripts cannot supply or override them.
 */
function invalidIgnitionTrust(error: string): IgnitionTrustConfigResult {
  return { status: 'invalid', error }
}

function parseIgnitionTrustPayload(payload: unknown): IgnitionTrustConfigResult {
  const candidate =
    typeof payload === 'object' &&
    payload !== null &&
    !Array.isArray(payload) &&
    'trustManifest' in payload
      ? (payload as { readonly trustManifest?: unknown }).trustManifest
      : payload
  const parsed = parseStackTrustManifest(candidate)
  if (!parsed.ok) {
    return invalidIgnitionTrust(`Ignition Gateway trust configuration is invalid: ${parsed.error}`)
  }
  return { status: 'ok', verifyOptions: trustManifestToVerifyOptions(parsed.manifest) }
}

function parseIgnitionTrustJson(text: string): IgnitionTrustConfigResult {
  let payload: unknown
  try {
    payload = JSON.parse(text) as unknown
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return invalidIgnitionTrust(`Ignition Gateway trust configuration is not valid JSON: ${detail}`)
  }
  return parseIgnitionTrustPayload(payload)
}

/**
 * Fetches the Gateway-side `trust.json` manifest (`GET <basePath>/trust`). The returned pins are
 * authoritative for the Ignition host; Perspective view/page scripts cannot supply or override them.
 */
export async function loadIgnitionTrustConfig(
  options: IgnitionTrustConfigOptions = {},
): Promise<IgnitionTrustConfigResult> {
  const basePath = normalizePath(options.basePath)
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis)
  let res: Response
  try {
    res = await fetchFn(`${basePath}/trust`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: gatewayHeaders(
        {
          stationKey: options.stationKey ?? 'hmi-station',
          connectionProfile: options.connectionProfile,
          csrfToken: options.csrfToken,
          perspectiveSessionToken: options.perspectiveSessionToken,
        },
        false,
      ),
    })
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return invalidIgnitionTrust(`Could not read Gateway trust configuration: ${detail}`)
  }
  if (res.status === 404) {
    return { status: 'absent' }
  }
  if (!res.ok) {
    return invalidIgnitionTrust(
      `Ignition Gateway trust configuration request failed (HTTP ${res.status}).`,
    )
  }
  let text: string
  try {
    text = await res.text()
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return invalidIgnitionTrust(`Could not read Gateway trust configuration: ${detail}`)
  }
  return parseIgnitionTrustJson(text)
}

let fallbackNonceSeq = 0

function secureClientNonce(): string | undefined {
  const cryptoObj = globalThis.crypto
  if (cryptoObj !== undefined && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID()
  }
  if (cryptoObj !== undefined && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    cryptoObj.getRandomValues(bytes)
    let hex = ''
    for (const b of bytes) {
      hex += b.toString(16).padStart(2, '0')
    }
    return hex
  }
  return undefined
}

function createClientNonce(): string {
  const nonce = secureClientNonce()
  if (nonce !== undefined) {
    return nonce
  }
  fallbackNonceSeq += 1
  return `${Date.now().toString(36)}-${fallbackNonceSeq.toString(36)}`
}

function toTagValueEntry(raw: unknown): TagValueEntry {
  if (typeof raw === 'object' && raw !== null && 'value' in raw) {
    const obj = raw as PerspectiveTagInputObject
    return {
      value: obj.value,
      quality: normalizeTagQuality(obj.quality),
      timestamp: typeof obj.timestamp === 'number' ? obj.timestamp : undefined,
      sourcePath: typeof obj.sourcePath === 'string' ? obj.sourcePath : undefined,
    }
  }
  return {
    value: raw ?? null,
    quality: 'unknown',
  }
}

function snapshotsEqual(a: TagSnapshot, b: TagSnapshot): boolean {
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) {
    return false
  }
  for (const key of keysA) {
    const ea = a[key]
    const eb = b[key]
    if (
      ea === undefined ||
      eb === undefined ||
      ea.value !== eb.value ||
      ea.quality !== eb.quality
    ) {
      return false
    }
  }
  return true
}

export type PerspectiveTagWriteHandler = (
  tagKey: string,
  value: unknown,
  context?: { readonly scopeKey: string; readonly attemptId: string },
) => Promise<TagWriteResult> | TagWriteResult

export interface PerspectiveTagBridgeOptions {
  /** Maximum time to wait for the Gateway's `onTagWriteResult`/`onTagWriteRejected` event. */
  readonly writeTimeoutMs?: number | undefined
}

const DEFAULT_TAG_WRITE_TIMEOUT_MS = 15_000

function errorMessage(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}

function awaitTagWriteResult(
  pending: Promise<TagWriteResult>,
  tagKey: string,
  timeoutMs: number,
): Promise<TagWriteResult> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return pending
  }
  return new Promise<TagWriteResult>((resolve) => {
    const timer = globalThis.setTimeout(() => {
      resolve({
        status: 'uncertain',
        message: `Ignition Gateway did not return a write result for tag "${tagKey}" within ${timeoutMs} ms. Verify the tag value before retrying.`,
      })
    }, timeoutMs)
    pending.then(
      (result) => {
        globalThis.clearTimeout(timer)
        resolve(result)
      },
      (caught: unknown) => {
        globalThis.clearTimeout(timer)
        resolve({
          status: 'uncertain',
          message: `PLC tag write result channel failed for "${tagKey}": ${errorMessage(caught)}`,
        })
      },
    )
  })
}

/**
 * Adapts Ignition Perspective component `props.tagInputs` and `ComponentModelDelegate.writeTag`
 * into the platform-neutral `StackTagBridge` consumed by `StackSession`.
 */
export function createPerspectiveTagBridge(
  onWriteTag?: PerspectiveTagWriteHandler,
  options?: PerspectiveTagBridgeOptions,
): PerspectiveTagBridge {
  let snapshot: TagSnapshot = {}
  const listeners = new Set<() => void>()
  const timeoutMs = options?.writeTimeoutMs ?? DEFAULT_TAG_WRITE_TIMEOUT_MS

  return {
    getSnapshot(): TagSnapshot {
      return snapshot
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    syncInputs(inputs: PerspectiveTagInputMap | undefined): void {
      const next: Record<string, TagValueEntry> = {}
      for (const [key, raw] of Object.entries(inputs ?? {})) {
        next[key] = toTagValueEntry(raw)
      }
      if (snapshotsEqual(snapshot, next)) {
        return
      }
      snapshot = next
      for (const listener of Array.from(listeners)) {
        listener()
      }
    },
    verifySnapshot(verifyOpts) {
      const browserTagInputs: Record<string, unknown> = {}
      for (const [k, entry] of Object.entries(snapshot)) {
        browserTagInputs[k] = entry.value
      }
      return verifyGatewayTagSnapshot({
        ...verifyOpts,
        browserTagInputs,
      })
    },
    async writeTag(
      tagKey: string,
      value: unknown,
      context?: { readonly scopeKey: string; readonly attemptId: string },
    ): Promise<TagWriteResult> {
      if (onWriteTag === undefined) {
        return {
          status: 'rejected',
          message: `Ignition ComponentModelDelegate writeTag handler is not connected for tag "${tagKey}".`,
        }
      }
      const pending = Promise.resolve()
        .then(() => onWriteTag(tagKey, value, context))
        .then((raw): TagWriteResult =>
          isTagWriteResult(raw)
            ? raw
            : {
                status: 'uncertain',
                message: `PLC tag bridge did not report a Gateway result for tag "${tagKey}".`,
              },
        )
      return await awaitTagWriteResult(pending, tagKey, timeoutMs)
    },
  }
}

export interface IgnitionRuntimeEnvOptions {
  readonly basePath?: string | undefined
  readonly connectionProfile?: string | undefined
  readonly stationKey: string
  readonly csrfToken?: string | (() => string | undefined) | undefined
  readonly perspectiveSessionToken?: string | (() => string | undefined) | undefined
  readonly tagBridge?: StackTagBridge | undefined
  readonly isGatewayConnected?: (() => boolean) | undefined
  readonly fetch?: typeof fetch | undefined
  /** Dev-only opt-in allowing station-local lock fallback when Gateway lock endpoint is unreachable. */
  readonly allowInsecureLocalLockFallback?: boolean | undefined
  /** Periodic Gateway lock lease renewal interval in ms (default 45s, well under 120s TTL). */
  readonly lockRenewIntervalMs?: number | undefined
  /** Optional notification invoked if an active Gateway lock lease renewal fails. */
  readonly onLeaseLost?: ((lockName: string, reason: Error) => void) | undefined
}

function resolveCsrf(opt: string | (() => string | undefined) | undefined): string | undefined {
  if (typeof opt === 'function') {
    return opt()
  }
  return opt
}

function normalizePath(raw: string | undefined): string {
  const clean = (raw ?? '/data/e1-stacks').trim()
  return clean.endsWith('/') ? clean.slice(0, -1) : clean
}

function appendOptionalHeaders(
  headers: Record<string, string>,
  entries: Readonly<Record<string, string | undefined>>,
): void {
  for (const [k, v] of Object.entries(entries)) {
    if (v !== undefined && v !== '') {
      headers[k] = v
    }
  }
}

interface GatewayHeaderContext {
  readonly stationKey: string
  readonly connectionProfile?: string | undefined
  readonly csrfToken?: string | (() => string | undefined) | undefined
  readonly perspectiveSessionToken?: string | (() => string | undefined) | undefined
}

function gatewayHeaders(
  ctx: GatewayHeaderContext,
  json: boolean,
  lease?: IgnitionLockLease,
  extra?: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-E1-Connection-Profile': ctx.connectionProfile?.trim() || 'default',
    'X-E1-Station-Key': ctx.stationKey,
  }
  if (json) {
    headers['Content-Type'] = 'application/json'
  }
  appendOptionalHeaders(headers, {
    'X-CSRF-Token': resolveCsrf(ctx.csrfToken),
    'X-E1-Perspective-Token': resolveCsrf(ctx.perspectiveSessionToken)?.trim(),
    ...(lease !== undefined
      ? {
          'X-E1-Lock-Name': lease.lockName,
          'X-E1-Lock-Owner': lease.ownerId,
          'X-E1-Lock-Fence': lease.fenceToken,
          'X-E1-Scope-Key': lease.scopeKey,
          'X-E1-Attempt-Id': lease.attemptId,
          'X-E1-Revision': lease.revision,
        }
      : {}),
    ...extra,
  })
  return headers
}

function extractRevisionFromValueJson(rawJson: string): string {
  try {
    const parsed: unknown = JSON.parse(rawJson)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const rev = (parsed as Record<string, unknown>)['revision']
      if (typeof rev === 'string' && rev.trim() !== '') {
        return rev.trim()
      }
    }
  } catch {
    // Non-JSON or corrupt snapshot falls back to empty revision string.
  }
  return ''
}

function requireActiveCheckpointLease(
  fence: IgnitionLockLease | undefined,
  op: 'write' | 'delete',
  key: string,
): IgnitionLockLease {
  if (fence === undefined) {
    throw new Error(
      `Ignition Gateway checkpoint ${op} for "${key}" requires an active server-fenced lock lease.`,
    )
  }
  if (fence.signal?.aborted === true) {
    throw new Error(
      `Ignition Gateway lock lease "${fence.lockName}" was lost; refusing checkpoint ${op} for "${key}".`,
    )
  }
  return fence
}

function checkOptionalCheckpointLease(
  fence: IgnitionLockLease | undefined,
  op: 'write' | 'delete',
  key: string,
): IgnitionLockLease | undefined {
  if (fence === undefined) {
    return undefined
  }
  if (fence.signal?.aborted === true) {
    throw new Error(
      `Ignition Gateway lock lease "${fence.lockName}" was lost; refusing checkpoint ${op} for "${key}".`,
    )
  }
  return fence
}

let gatewayCasWriteSeq = 0

export interface IgnitionGatewayCasKvOptions {
  readonly basePath?: string | undefined
  readonly connectionProfile?: string | undefined
  readonly stationKey: string
  readonly csrfToken?: string | (() => string | undefined) | undefined
  readonly perspectiveSessionToken?: string | (() => string | undefined) | undefined
  readonly fetch?: typeof fetch | undefined
}

async function classifyGatewayCasError(
  res: Response,
  op: 'write' | 'delete',
  key: string,
): Promise<CasResult> {
  if (op === 'delete' && res.status === 404) {
    return { status: 'conflict' }
  }
  let text = ''
  try {
    text = (await res.clone().text()).trim()
  } catch (caught: unknown) {
    text = errorMessage(caught)
  }
  let detail = text
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as { readonly error?: unknown; readonly message?: unknown }
      const code = nonBlankStr(parsed.error)
      if (res.status === 409 && code === 'REVISION_CONFLICT') {
        return { status: 'conflict' }
      }
      detail = [code, nonBlankStr(parsed.message)].filter(Boolean).join(': ')
    } catch (caught: unknown) {
      detail = `${text} (${errorMessage(caught)})`
    }
  }
  const suffix = detail !== '' ? ` (${detail})` : ''
  const cause = new Error(
    `Gateway checkpoint ${op} failed (HTTP ${res.status})${suffix} for "${key}".`,
  )
  return { status: 'ambiguous', message: cause.message, cause }
}

function toGatewayMalformedValue(rawPayload: unknown, key: string): CasKvValue {
  const record =
    typeof rawPayload === 'object' && rawPayload !== null && !Array.isArray(rawPayload)
      ? (rawPayload as Record<string, unknown>)
      : undefined
  const raw = record === undefined ? rawPayload : record['value']
  const revision = record?.['revision']
  const valueType = raw === null ? 'null' : typeof raw
  return {
    value: valueType,
    revision:
      typeof revision === 'string' && revision !== ''
        ? revision
        : `gateway:non-string:${valueType}`,
    corruptReason: `Gateway checkpoint value for "${key}" is not a string (got ${valueType}).`,
  }
}

function parseCasEntries(rawEntries: unknown, prefix: string): readonly CasKvEntry[] {
  if (!Array.isArray(rawEntries)) {
    throw new Error(`Gateway checkpoint list payload for "${prefix}" is missing an entries array.`)
  }
  const out: CasKvEntry[] = []
  for (const item of rawEntries) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error(`Gateway checkpoint list for "${prefix}" contained a malformed entry.`)
    }
    const rec = item as Record<string, unknown>
    if (typeof rec['key'] !== 'string' || rec['key'] === '') {
      throw new Error(
        `Gateway checkpoint list for "${prefix}" contained an entry without a valid string key.`,
      )
    }
    if (typeof rec['value'] !== 'string') {
      out.push({ key: rec['key'], ...toGatewayMalformedValue(rec, rec['key']) })
      continue
    }
    const rev =
      typeof rec['revision'] === 'string' && rec['revision'] !== ''
        ? rec['revision']
        : extractRevisionFromValueJson(rec['value'])
    out.push({ key: rec['key'], value: rec['value'], revision: rev })
  }
  return out
}

async function executeGatewayCasDelete(
  options: GatewayHeaderContext & {
    readonly fetchFn: typeof fetch
  },
  endpointUrl: string,
  key: string,
  expectedRevision: string | null,
  lease: IgnitionLockLease,
  readEntry: (k: string) => Promise<CasKvValue | null>,
): Promise<CasResult> {
  if (expectedRevision === null) {
    return (await readEntry(key)) === null
      ? { status: 'committed', revision: null }
      : { status: 'conflict' }
  }
  const delUrl = `${endpointUrl}?expectedRevision=${encodeURIComponent(expectedRevision)}`
  const res = await options.fetchFn(delUrl, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: gatewayHeaders(options, false, lease, {
      'X-E1-Expected-Revision': expectedRevision,
      'X-E1-Scope-Key': key,
    }),
  })
  if (!res.ok) {
    return classifyGatewayCasError(res, 'delete', key)
  }
  return { status: 'committed', revision: null }
}

async function executeGatewayCasPut(
  options: GatewayHeaderContext & {
    readonly fetchFn: typeof fetch
  },
  endpointUrl: string,
  key: string,
  expectedRevision: string | null,
  value: string,
  lease: IgnitionLockLease,
  mutOpts?: CasKvMutationOptions,
): Promise<CasResult> {
  let nextRevision = nonBlankStr(mutOpts?.revision)
  if (nextRevision === undefined) {
    const nonce = secureClientNonce()
    if (nonce === undefined) {
      throw new Error('Cannot generate a Gateway CAS revision without Web Crypto.')
    }
    gatewayCasWriteSeq += 1
    nextRevision = computeOpaqueCasRevision(value, `${gatewayCasWriteSeq}:${nonce}`)
  }
  const res = await options.fetchFn(endpointUrl, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: gatewayHeaders(options, true, lease, {
      'X-E1-Expected-Revision': expectedRevision ?? undefined,
      'X-E1-Revision': nextRevision,
      'X-E1-Scope-Key': key,
      'X-E1-Attempt-Id': mutOpts?.attemptId,
    }),
    body: JSON.stringify({
      value,
      ...(expectedRevision !== null ? { expectedRevision } : {}),
      nextRevision,
      ...(mutOpts?.attemptId !== undefined ? { attemptId: mutOpts.attemptId } : {}),
      lockName: lease.lockName,
      lockOwnerId: lease.ownerId,
      lockFenceToken: lease.fenceToken,
    }),
  })
  if (!res.ok) {
    return classifyGatewayCasError(res, 'write', key)
  }
  const text = (await res.text()).trim()
  if (text === '') {
    return { status: 'committed', revision: nextRevision }
  }
  const parsed = JSON.parse(text) as { readonly revision?: unknown }
  return { status: 'committed', revision: nonBlankStr(parsed.revision) ?? nextRevision }
}

/**
 * Creates a `CasKv` adapter over Ignition 8.3 Gateway SQLite `BEGIN IMMEDIATE` checkpoint
 * endpoints with zero-lock `get`/`list`, operation-bound lease fencing on `cas`, and explicit
 * `{ status: 'ambiguous' }` reporting for HTTP 5xx, `LOCK_LOST`, and transport failures.
 */
export function createIgnitionGatewayCasKv(options: IgnitionGatewayCasKvOptions): CasKv {
  const basePath = normalizePath(options.basePath)
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis)
  const reqOpts = {
    stationKey: options.stationKey,
    connectionProfile: options.connectionProfile,
    csrfToken: options.csrfToken,
    perspectiveSessionToken: options.perspectiveSessionToken,
    fetchFn,
  }
  const endpointFor = (key: string) =>
    `${basePath}/checkpoints/${encodeURIComponent(options.stationKey)}/${encodeURIComponent(key)}`
  const listEndpointFor = (prefix: string) =>
    `${basePath}/checkpoints/${encodeURIComponent(options.stationKey)}?prefix=${encodeURIComponent(prefix)}`

  const casKv: CasKv = {
    async get(key: string): Promise<CasKvValue | null> {
      const res = await fetchFn(endpointFor(key), {
        method: 'GET',
        credentials: 'same-origin',
        headers: gatewayHeaders(reqOpts, false),
      })
      if (res.status === 404) {
        return null
      }
      if (!res.ok) {
        throw new Error(`Gateway checkpoint read failed (HTTP ${res.status}) for "${key}".`)
      }
      const parsed = (await res.json()) as {
        readonly value?: unknown
        readonly revision?: unknown
      } | null
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        Array.isArray(parsed) ||
        typeof parsed.value !== 'string'
      ) {
        return toGatewayMalformedValue(parsed, key)
      }
      const revision =
        typeof parsed.revision === 'string' && parsed.revision !== ''
          ? parsed.revision
          : extractRevisionFromValueJson(parsed.value)
      return { value: parsed.value, revision }
    },
    async list(prefix: string): Promise<readonly CasKvEntry[]> {
      const res = await fetchFn(listEndpointFor(prefix), {
        method: 'GET',
        credentials: 'same-origin',
        headers: gatewayHeaders(reqOpts, false),
      })
      if (res.status === 404) {
        return []
      }
      if (!res.ok) {
        throw new Error(`Gateway checkpoint list failed (HTTP ${res.status}) for "${prefix}".`)
      }
      const parsed = (await res.json()) as { readonly entries?: unknown }
      return parseCasEntries(parsed.entries, prefix)
        .filter((entry) => entry.key.startsWith(prefix))
        .sort((a, b) => Number(a.key > b.key) - Number(a.key < b.key))
    },
    async cas(
      key: string,
      expectedRevision: string | null,
      value: string | null,
      mutOpts?: CasKvMutationOptions,
    ): Promise<CasResult> {
      try {
        const lease = requireActiveCheckpointLease(
          mutOpts?.fence,
          value === null ? 'delete' : 'write',
          key,
        )
        return value === null
          ? await executeGatewayCasDelete(
              reqOpts,
              endpointFor(key),
              key,
              expectedRevision,
              lease,
              (k) => casKv.get(k),
            )
          : await executeGatewayCasPut(
              reqOpts,
              endpointFor(key),
              key,
              expectedRevision,
              value,
              lease,
              mutOpts,
            )
      } catch (caught: unknown) {
        return { status: 'ambiguous', message: errorMessage(caught), cause: caught }
      }
    },
  }
  return casKv
}

function createGatewayCasStorage(options: IgnitionGatewayCasKvOptions): CasKeyValueStorageLike {
  const casKv = createIgnitionGatewayCasKv(options)
  return {
    get: async (key) => {
      const entry = await casKv.get(key)
      return entry === null ? null : { key, value: entry.value, revision: entry.revision }
    },
    list: (prefix) => casKv.list(prefix),
    async cas(key, expectedRevision, value, mutOpts) {
      const result = await casKv.cas(key, expectedRevision, value, {
        fence: mutOpts?.fence,
        attemptId: mutOpts?.attemptId,
        revision: mutOpts?.nextRevision,
      })
      if (result.status === 'committed') {
        return true
      }
      if (result.status === 'conflict') {
        return false
      }
      throw result.cause instanceof Error ? result.cause : new Error(result.message)
    },
  }
}

function createGatewayCheckpointStorage(
  options: GatewayHeaderContext & {
    readonly basePath: string
    readonly fetchFn: typeof fetch
  },
): StackStorage {
  const endpointFor = (key: string) =>
    `${options.basePath}/checkpoints/${encodeURIComponent(options.stationKey)}/${encodeURIComponent(key)}`

  const readEntry = async (
    key: string,
  ): Promise<{ readonly value: string; readonly revision: string } | null> => {
    const res = await options.fetchFn(endpointFor(key), {
      method: 'GET',
      credentials: 'same-origin',
      headers: gatewayHeaders(options, false),
    })
    if (res.status === 404) {
      return null
    }
    if (!res.ok) {
      throw new Error(`Gateway checkpoint read failed (HTTP ${res.status}) for "${key}".`)
    }
    const parsed = (await res.json()) as {
      readonly value?: unknown
      readonly revision?: unknown
    }
    if (typeof parsed.value !== 'string') {
      return null
    }
    const revision =
      typeof parsed.revision === 'string' && parsed.revision.trim() !== ''
        ? parsed.revision.trim()
        : extractRevisionFromValueJson(parsed.value)
    return { value: parsed.value, revision }
  }

  return {
    async getItem(key: string): Promise<string | null> {
      const found = await readEntry(key)
      return found?.value ?? null
    },
    async setItem(
      key: string,
      value: string,
      mutOpts?: StackStorageMutationOptions,
    ): Promise<void> {
      const lease = checkOptionalCheckpointLease(mutOpts?.fence, 'write', key)
      const current = await readEntry(key)
      gatewayCasWriteSeq += 1
      const nextRevision =
        extractRevisionFromValueJson(value) ||
        computeOpaqueCasRevision(value, `${gatewayCasWriteSeq}:${createClientNonce()}`)
      const expectedRevision =
        current?.revision && current.revision !== '' ? current.revision : undefined
      const res = await options.fetchFn(endpointFor(key), {
        method: 'PUT',
        credentials: 'same-origin',
        headers: gatewayHeaders(options, true, lease, {
          'X-E1-Expected-Revision': expectedRevision,
          'X-E1-Revision': nextRevision,
          'X-E1-Scope-Key': key,
        }),
        body: JSON.stringify({
          value,
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
          nextRevision,
          ...(lease !== undefined
            ? {
                lockName: lease.lockName,
                lockOwnerId: lease.ownerId,
                lockFenceToken: lease.fenceToken,
              }
            : {}),
        }),
      })
      if (!res.ok) {
        throw new Error(`Gateway checkpoint write failed (HTTP ${res.status}) for "${key}".`)
      }
    },
    async removeItem(key: string, mutOpts?: StackStorageMutationOptions): Promise<void> {
      const lease = checkOptionalCheckpointLease(mutOpts?.fence, 'delete', key)
      const current = await readEntry(key)
      const expectedRevision =
        current?.revision && current.revision !== '' ? current.revision : undefined
      const delUrl =
        expectedRevision !== undefined
          ? `${endpointFor(key)}?expectedRevision=${encodeURIComponent(expectedRevision)}`
          : endpointFor(key)
      const res = await options.fetchFn(delUrl, {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: gatewayHeaders(options, false, lease, {
          'X-E1-Expected-Revision': expectedRevision,
          'X-E1-Scope-Key': key,
        }),
      })
      if (!res.ok && res.status !== 404) {
        throw new Error(`Gateway checkpoint delete failed (HTTP ${res.status}) for "${key}".`)
      }
    },
  }
}

function parseOperationScopeFromLockName(lockName: string): {
  readonly scopeKey?: string | undefined
  readonly attemptId?: string | undefined
} {
  const dispatchPrefix = `${IGNITION_LOCK_PREFIX}dispatch.`
  if (lockName.startsWith(dispatchPrefix)) {
    const rest = lockName.slice(dispatchPrefix.length)
    const sep = rest.indexOf(':')
    if (sep > 0) {
      try {
        return {
          scopeKey: decodeURIComponent(rest.slice(0, sep)),
          attemptId: decodeURIComponent(rest.slice(sep + 1)),
        }
      } catch {
        return { scopeKey: rest.slice(0, sep), attemptId: rest.slice(sep + 1) }
      }
    }
  }
  if (lockName.startsWith(IGNITION_LOCK_PREFIX)) {
    const scopeKey = lockName.slice(IGNITION_LOCK_PREFIX.length)
    return scopeKey !== '' ? { scopeKey } : {}
  }
  return {}
}

type RemoteLockOutcome =
  | {
      readonly kind: 'remote'
      readonly ownerId: string
      readonly fenceToken: string
      readonly scopeKey?: string | undefined
      readonly attemptId?: string | undefined
      readonly revision?: string | undefined
    }
  | { readonly kind: 'local-fallback'; readonly ownerId: string }
  | { readonly kind: 'denied'; readonly status?: number | undefined; readonly reason: string }

function nonBlankStr(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function parseRemoteLockResponse(
  parsed: Readonly<Record<string, unknown>>,
  status: number,
  clientNonce: string,
  opBinding: { readonly scopeKey?: string | undefined; readonly attemptId?: string | undefined },
): RemoteLockOutcome {
  const fenceToken = nonBlankStr(parsed['fenceToken'])
  if (fenceToken === undefined) {
    return {
      kind: 'denied',
      status,
      reason: 'Ignition Gateway lock response did not include a server fencing token.',
    }
  }
  return {
    kind: 'remote',
    ownerId: nonBlankStr(parsed['ownerId']) ?? clientNonce,
    fenceToken,
    scopeKey: nonBlankStr(parsed['scopeKey']) ?? opBinding.scopeKey,
    attemptId: nonBlankStr(parsed['attemptId']) ?? opBinding.attemptId,
    revision: nonBlankStr(parsed['revision']),
  }
}

async function acquireRemoteGatewayLock(
  options: GatewayHeaderContext & {
    readonly lockName: string
    readonly lockUrl: string
    readonly clientNonce: string
    readonly ifAvailable: boolean | undefined
    readonly fetchFn: typeof fetch
    readonly allowInsecureLocalLockFallback: boolean
  },
): Promise<RemoteLockOutcome> {
  const opBinding = parseOperationScopeFromLockName(options.lockName)
  try {
    const res = await options.fetchFn(options.lockUrl, {
      method: 'POST',
      credentials: 'same-origin',
      headers: gatewayHeaders(options, true),
      body: JSON.stringify({
        ownerId: options.clientNonce,
        clientNonce: options.clientNonce,
        ifAvailable: options.ifAvailable,
        ...(opBinding.scopeKey !== undefined ? { scopeKey: opBinding.scopeKey } : {}),
        ...(opBinding.attemptId !== undefined ? { attemptId: opBinding.attemptId } : {}),
      }),
    })
    if (!res.ok) {
      return {
        kind: 'denied',
        status: res.status,
        reason: `Ignition Gateway denied lock acquisition (HTTP ${res.status}).`,
      }
    }
    const parsed = (await res.json().catch(() => ({}))) as Readonly<Record<string, unknown>>
    return parseRemoteLockResponse(parsed, res.status, options.clientNonce, opBinding)
  } catch (caught: unknown) {
    if (options.allowInsecureLocalLockFallback) {
      return { kind: 'local-fallback', ownerId: options.clientNonce }
    }
    const detail = caught instanceof Error ? caught.message : String(caught)
    return {
      kind: 'denied',
      reason: `Ignition Gateway lock acquisition failed (${detail}).`,
    }
  }
}

const DEFAULT_LOCK_RENEW_INTERVAL_MS = 45_000

function startLockLeaseRenewal(
  options: GatewayHeaderContext & {
    readonly lockName: string
    readonly lockUrl: string
    readonly lease: IgnitionLockLease
    readonly fetchFn: typeof fetch
    readonly renewIntervalMs: number
    readonly setTimeoutFn: StackRuntimeEnv['setTimeout']
    readonly clearTimeoutFn: StackRuntimeEnv['clearTimeout']
    readonly onLeaseLost: (reason: Error) => void
  },
): () => void {
  if (options.renewIntervalMs <= 0) {
    return () => undefined
  }
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const failLease = (reason: Error) => {
    if (stopped) {
      return
    }
    stopped = true
    if (timer !== undefined) {
      options.clearTimeoutFn(timer)
      timer = undefined
    }
    options.onLeaseLost(reason)
  }
  const schedule = () => {
    if (stopped) {
      return
    }
    timer = options.setTimeoutFn(() => {
      if (stopped) {
        return
      }
      void options
        .fetchFn(`${options.lockUrl}/renew`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: gatewayHeaders(options, true, options.lease),
          body: JSON.stringify({
            ownerId: options.lease.ownerId,
            fenceToken: options.lease.fenceToken,
          }),
        })
        .then(
          (res) => {
            if (stopped) {
              return
            }
            if (!res.ok) {
              failLease(
                new Error(
                  `Ignition Gateway lock lease renewal failed for "${options.lockName}" (HTTP ${res.status}).`,
                ),
              )
              return
            }
            schedule()
          },
          (caught: unknown) => {
            const detail = caught instanceof Error ? caught.message : String(caught)
            failLease(
              new Error(
                `Ignition Gateway lock lease renewal failed for "${options.lockName}" (${detail}).`,
              ),
            )
          },
        )
    }, options.renewIntervalMs)
  }
  schedule()
  return () => {
    stopped = true
    if (timer !== undefined) {
      options.clearTimeoutFn(timer)
      timer = undefined
    }
  }
}

async function runDevFallbackLock<T>(
  devFallbackLocks: Set<string>,
  name: string,
  ownerId: string,
  isProbe: boolean,
  callback: (lock: object | null) => Promise<T> | T,
): Promise<T> {
  if (devFallbackLocks.has(name)) {
    if (isProbe) {
      return await callback(null)
    }
    throw new Error(
      `Dev fallback lock "${name}" is already held locally; blocking acquisition denied.`,
    )
  }
  devFallbackLocks.add(name)
  try {
    return await callback({ name, ownerId })
  } finally {
    devFallbackLocks.delete(name)
  }
}

function buildLeaseFromOutcome(
  name: string,
  outcome: Extract<RemoteLockOutcome, { readonly kind: 'remote' }>,
  signal: AbortSignal | undefined,
): IgnitionLockLease {
  return {
    lockName: name,
    ownerId: outcome.ownerId,
    fenceToken: outcome.fenceToken,
    ...(outcome.scopeKey !== undefined ? { scopeKey: outcome.scopeKey } : {}),
    ...(outcome.attemptId !== undefined ? { attemptId: outcome.attemptId } : {}),
    ...(outcome.revision !== undefined ? { revision: outcome.revision } : {}),
    ...(signal !== undefined ? { signal } : {}),
  }
}

function createGatewayLockManager(
  options: GatewayHeaderContext & {
    readonly basePath: string
    readonly clientId: string
    readonly fetchFn: typeof fetch
    readonly allowInsecureLocalLockFallback: boolean
    readonly renewIntervalMs: number
    readonly setTimeoutFn: StackRuntimeEnv['setTimeout']
    readonly clearTimeoutFn: StackRuntimeEnv['clearTimeout']
    readonly onLeaseLost?: ((lockName: string, reason: Error) => void) | undefined
  },
): StackLockManager {
  const devFallbackLocks = new Set<string>()
  return {
    async request<T>(
      name: string,
      lockOpts: { readonly ifAvailable?: boolean | undefined },
      callback: (lock: object | null) => Promise<T> | T,
    ): Promise<T> {
      const isProbe = lockOpts.ifAvailable === true
      const clientNonce = `${options.clientId}:${createClientNonce()}`
      const lockUrl = `${options.basePath}/locks/${encodeURIComponent(options.stationKey)}/${encodeURIComponent(name)}`
      let remoteLease: IgnitionLockLease | undefined
      let stopRenewal: (() => void) | undefined
      try {
        const outcome = await acquireRemoteGatewayLock({
          lockName: name,
          lockUrl,
          stationKey: options.stationKey,
          connectionProfile: options.connectionProfile,
          clientNonce,
          ifAvailable: lockOpts.ifAvailable,
          csrfToken: options.csrfToken,
          perspectiveSessionToken: options.perspectiveSessionToken,
          fetchFn: options.fetchFn,
          allowInsecureLocalLockFallback: options.allowInsecureLocalLockFallback,
        })
        if (outcome.kind === 'denied') {
          if (isProbe) {
            return await callback(null)
          }
          throw new Error(outcome.reason)
        }
        if (outcome.kind === 'local-fallback') {
          return await runDevFallbackLock(
            devFallbackLocks,
            name,
            outcome.ownerId,
            isProbe,
            callback,
          )
        }
        const leaseController =
          typeof AbortController !== 'undefined' ? new AbortController() : undefined
        const lease = buildLeaseFromOutcome(name, outcome, leaseController?.signal)
        remoteLease = lease
        stopRenewal = startLockLeaseRenewal({
          lockName: name,
          lockUrl,
          stationKey: options.stationKey,
          connectionProfile: options.connectionProfile,
          lease,
          csrfToken: options.csrfToken,
          perspectiveSessionToken: options.perspectiveSessionToken,
          fetchFn: options.fetchFn,
          renewIntervalMs: options.renewIntervalMs,
          setTimeoutFn: options.setTimeoutFn,
          clearTimeoutFn: options.clearTimeoutFn,
          onLeaseLost: (reason) => {
            leaseController?.abort(reason)
            options.onLeaseLost?.(name, reason)
          },
        })
        return await callback({ name, ...lease })
      } finally {
        stopRenewal?.()
        if (remoteLease !== undefined) {
          const releaseUrl = `${lockUrl}?ownerId=${encodeURIComponent(remoteLease.ownerId)}&fenceToken=${encodeURIComponent(remoteLease.fenceToken)}`
          void options
            .fetchFn(releaseUrl, {
              method: 'DELETE',
              credentials: 'same-origin',
              headers: gatewayHeaders(options, false, remoteLease),
            })
            .catch(() => undefined)
        }
      }
    },
  }
}

/**
 * Builds a strict `IgnitionRuntimeEnv` backed by Ignition 8.3 Gateway SQLite WAL+FULL
 * server-side revision-CAS checkpoints, native prefix listing, operation-bound server-fenced
 * Gateway lock leases (with automatic renewal and `AbortSignal` loss propagation), and the
 * Perspective OPC-UA `StackTagBridge`.
 */
export function createIgnitionRuntimeEnv(options: IgnitionRuntimeEnvOptions): IgnitionRuntimeEnv {
  const base = defaultStackRuntimeEnv(`ign-${createClientNonce()}`, 'live')
  const basePath = normalizePath(options.basePath)
  const connectionProfile = options.connectionProfile?.trim() || 'default'
  const targetIdentity = `ignition:${basePath}|${connectionProfile}|${options.stationKey}`
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis)

  const headerCtx: GatewayHeaderContext = {
    stationKey: options.stationKey,
    connectionProfile,
    csrfToken: options.csrfToken,
    perspectiveSessionToken: options.perspectiveSessionToken,
  }
  const storage = createGatewayCheckpointStorage({
    ...headerCtx,
    basePath,
    fetchFn,
  })
  const casStorage = createGatewayCasStorage({
    ...headerCtx,
    basePath,
    fetch: fetchFn,
  })
  const locks = createGatewayLockManager({
    ...headerCtx,
    basePath,
    clientId: base.ownerId,
    fetchFn,
    allowInsecureLocalLockFallback: options.allowInsecureLocalLockFallback === true,
    renewIntervalMs: options.lockRenewIntervalMs ?? DEFAULT_LOCK_RENEW_INTERVAL_MS,
    setTimeoutFn: base.setTimeout,
    clearTimeoutFn: base.clearTimeout,
    onLeaseLost: options.onLeaseLost,
  })
  const gatewayJournalStore = createCasKeyValueJournalStore({
    storage: casStorage,
    locks: () => locks,
    lockPrefix: IGNITION_LOCK_PREFIX,
    durability: 'strict',
  })
  const stationFence = createStationFenceCoordinator(options.stationKey)
  return {
    ...base,
    targetIdentity,
    storage: () => storage,
    locks: () => locks,
    journalStore: gatewayJournalStore,
    tagBridge: options.tagBridge,
    isGatewayConnected: options.isGatewayConnected,
    stationFence,
  }
}
