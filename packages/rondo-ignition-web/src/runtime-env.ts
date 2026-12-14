import type { IgnitionLockLease } from '@tamesystems/rondo-host'
import {
  createStackMutationJournalStore,
  defaultStackRuntimeEnv,
  normalizeTagQuality,
  type StackLockManager,
  type StackRuntimeEnv,
  type StackStorage,
  type StackTagBridge,
  type TagSnapshot,
  type TagValueEntry,
} from '@tamesystems/rondo-stacks/core'

// Ignition Perspective runtime environment:
// - `createPerspectiveTagBridge`: adapts Designer `props.tagInputs` + `writeTag` delegate into `StackTagBridge`
// - `createIgnitionRuntimeEnv`: wires Gateway SQLite `/data/e1-stacks/checkpoints/*` storage &
//   server-fenced Gateway lock leases (propagating active lease fencing tokens and `AbortSignal`s)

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
}

export interface IgnitionRuntimeEnv extends StackRuntimeEnv {
  /** Returns the innermost active Gateway lock lease for server-side AIS & checkpoint fencing. */
  readonly getActiveLockLease: () => IgnitionLockLease | undefined
}

let fallbackNonceSeq = 0

function createClientNonce(): string {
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
  fallbackNonceSeq += 1
  return `${Date.now().toString(36)}-${fallbackNonceSeq.toString(36)}`
}

function toTagValueEntry(raw: unknown): TagValueEntry {
  if (typeof raw === 'object' && raw !== null && 'value' in raw) {
    const obj = raw as PerspectiveTagInputObject
    return {
      value: obj.value,
      quality: obj.quality === undefined ? 'good' : normalizeTagQuality(obj.quality),
      timestamp: typeof obj.timestamp === 'number' ? obj.timestamp : undefined,
      sourcePath: typeof obj.sourcePath === 'string' ? obj.sourcePath : undefined,
    }
  }
  return {
    value: raw ?? null,
    quality: raw === undefined ? 'unknown' : 'good',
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

/**
 * Adapts Ignition Perspective component `props.tagInputs` and `ComponentModelDelegate.writeTag`
 * into the platform-neutral `StackTagBridge` consumed by `StackSession`.
 */
export function createPerspectiveTagBridge(
  onWriteTag?: (tagKey: string, value: unknown) => Promise<void> | void,
): PerspectiveTagBridge {
  let snapshot: TagSnapshot = {}
  const listeners = new Set<() => void>()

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
    async writeTag(tagKey: string, value: unknown): Promise<void> {
      if (onWriteTag === undefined) {
        throw new Error(
          `Ignition ComponentModelDelegate writeTag handler is not connected for tag "${tagKey}".`,
        )
      }
      await onWriteTag(tagKey, value)
    },
  }
}

export interface IgnitionRuntimeEnvOptions {
  readonly basePath?: string | undefined
  readonly connectionProfile?: string | undefined
  readonly stationKey: string
  readonly csrfToken?: string | (() => string | undefined) | undefined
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

function gatewayHeaders(
  stationKey: string,
  csrfOption: string | (() => string | undefined) | undefined,
  json: boolean,
  lease?: IgnitionLockLease,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-E1-Station-Key': stationKey,
  }
  if (json) {
    headers['Content-Type'] = 'application/json'
  }
  const csrf = resolveCsrf(csrfOption)
  if (csrf !== undefined && csrf !== '') {
    headers['X-CSRF-Token'] = csrf
  }
  if (lease !== undefined) {
    headers['X-E1-Lock-Name'] = lease.lockName
    headers['X-E1-Lock-Owner'] = lease.ownerId
    headers['X-E1-Lock-Fence'] = lease.fenceToken
  }
  return headers
}

function readActiveLeaseForCheckpoint(
  getActiveLockLease: () => IgnitionLockLease | undefined,
  op: 'write' | 'delete',
  key: string,
): IgnitionLockLease | undefined {
  const lease = getActiveLockLease()
  if (lease === undefined) {
    return undefined
  }
  if (lease.signal?.aborted === true) {
    throw new Error(
      `Ignition Gateway lock lease "${lease.lockName}" was lost; refusing checkpoint ${op} for "${key}".`,
    )
  }
  return lease
}

function createGatewayCheckpointStorage(options: {
  readonly basePath: string
  readonly stationKey: string
  readonly csrfToken: string | (() => string | undefined) | undefined
  readonly fetchFn: typeof fetch
  readonly getActiveLockLease: () => IgnitionLockLease | undefined
}): StackStorage {
  const endpointFor = (key: string) =>
    `${options.basePath}/checkpoints/${encodeURIComponent(options.stationKey)}/${encodeURIComponent(key)}`

  return {
    async getItem(key: string): Promise<string | null> {
      const res = await options.fetchFn(endpointFor(key), {
        method: 'GET',
        credentials: 'same-origin',
        headers: gatewayHeaders(options.stationKey, options.csrfToken, false),
      })
      if (res.status === 404) {
        return null
      }
      if (!res.ok) {
        throw new Error(`Gateway checkpoint read failed (HTTP ${res.status}) for "${key}".`)
      }
      const parsed = (await res.json()) as { readonly value?: unknown }
      return typeof parsed.value === 'string' ? parsed.value : null
    },
    async setItem(key: string, value: string): Promise<void> {
      const lease = readActiveLeaseForCheckpoint(options.getActiveLockLease, 'write', key)
      const res = await options.fetchFn(endpointFor(key), {
        method: 'PUT',
        credentials: 'same-origin',
        headers: gatewayHeaders(options.stationKey, options.csrfToken, true, lease),
        body: JSON.stringify({
          value,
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
    async removeItem(key: string): Promise<void> {
      const lease = readActiveLeaseForCheckpoint(options.getActiveLockLease, 'delete', key)
      const res = await options.fetchFn(endpointFor(key), {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: gatewayHeaders(options.stationKey, options.csrfToken, false, lease),
      })
      if (!res.ok && res.status !== 404) {
        throw new Error(`Gateway checkpoint delete failed (HTTP ${res.status}) for "${key}".`)
      }
    },
  }
}

type RemoteLockOutcome =
  | {
      readonly kind: 'remote'
      readonly ownerId: string
      readonly fenceToken: string
    }
  | { readonly kind: 'local-fallback'; readonly ownerId: string }
  | { readonly kind: 'denied'; readonly status?: number | undefined; readonly reason: string }

async function acquireRemoteGatewayLock(options: {
  readonly lockUrl: string
  readonly stationKey: string
  readonly clientNonce: string
  readonly ifAvailable: boolean | undefined
  readonly csrfToken: string | (() => string | undefined) | undefined
  readonly fetchFn: typeof fetch
  readonly allowInsecureLocalLockFallback: boolean
}): Promise<RemoteLockOutcome> {
  try {
    const res = await options.fetchFn(options.lockUrl, {
      method: 'POST',
      credentials: 'same-origin',
      headers: gatewayHeaders(options.stationKey, options.csrfToken, true),
      body: JSON.stringify({
        ownerId: options.clientNonce,
        clientNonce: options.clientNonce,
        ifAvailable: options.ifAvailable,
      }),
    })
    if (!res.ok) {
      return {
        kind: 'denied',
        status: res.status,
        reason: `Ignition Gateway denied lock acquisition (HTTP ${res.status}).`,
      }
    }
    const parsed = (await res.json().catch(() => ({}))) as {
      readonly ownerId?: unknown
      readonly fenceToken?: unknown
    }
    const fenceToken =
      typeof parsed.fenceToken === 'string' && parsed.fenceToken.trim() !== ''
        ? parsed.fenceToken.trim()
        : ''
    if (fenceToken === '') {
      return {
        kind: 'denied',
        status: res.status,
        reason: 'Ignition Gateway lock response did not include a server fencing token.',
      }
    }
    const ownerId =
      typeof parsed.ownerId === 'string' && parsed.ownerId.trim() !== ''
        ? parsed.ownerId.trim()
        : options.clientNonce
    return { kind: 'remote', ownerId, fenceToken }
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

function startLockLeaseRenewal(options: {
  readonly lockName: string
  readonly lockUrl: string
  readonly stationKey: string
  readonly lease: IgnitionLockLease
  readonly csrfToken: string | (() => string | undefined) | undefined
  readonly fetchFn: typeof fetch
  readonly renewIntervalMs: number
  readonly setTimeoutFn: StackRuntimeEnv['setTimeout']
  readonly clearTimeoutFn: StackRuntimeEnv['clearTimeout']
  readonly onLeaseLost: (reason: Error) => void
}): () => void {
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
          headers: gatewayHeaders(options.stationKey, options.csrfToken, true, options.lease),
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

function createGatewayLockManager(options: {
  readonly basePath: string
  readonly stationKey: string
  readonly clientId: string
  readonly csrfToken: string | (() => string | undefined) | undefined
  readonly fetchFn: typeof fetch
  readonly allowInsecureLocalLockFallback: boolean
  readonly renewIntervalMs: number
  readonly setTimeoutFn: StackRuntimeEnv['setTimeout']
  readonly clearTimeoutFn: StackRuntimeEnv['clearTimeout']
  readonly onLeaseLost?: ((lockName: string, reason: Error) => void) | undefined
  readonly activeLeases: IgnitionLockLease[]
}): StackLockManager {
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
          lockUrl,
          stationKey: options.stationKey,
          clientNonce,
          ifAvailable: lockOpts.ifAvailable,
          csrfToken: options.csrfToken,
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
        const lease: IgnitionLockLease = {
          lockName: name,
          ownerId: outcome.ownerId,
          fenceToken: outcome.fenceToken,
          ...(leaseController !== undefined ? { signal: leaseController.signal } : {}),
        }
        remoteLease = lease
        options.activeLeases.push(lease)
        stopRenewal = startLockLeaseRenewal({
          lockName: name,
          lockUrl,
          stationKey: options.stationKey,
          lease,
          csrfToken: options.csrfToken,
          fetchFn: options.fetchFn,
          renewIntervalMs: options.renewIntervalMs,
          setTimeoutFn: options.setTimeoutFn,
          clearTimeoutFn: options.clearTimeoutFn,
          onLeaseLost: (reason) => {
            leaseController?.abort(reason)
            options.onLeaseLost?.(name, reason)
          },
        })
        return await callback({
          name,
          ownerId: lease.ownerId,
          fenceToken: lease.fenceToken,
          ...(leaseController !== undefined ? { signal: leaseController.signal } : {}),
        })
      } finally {
        stopRenewal?.()
        if (remoteLease !== undefined) {
          const idx = options.activeLeases.indexOf(remoteLease)
          if (idx >= 0) {
            options.activeLeases.splice(idx, 1)
          }
          const releaseUrl = `${lockUrl}?ownerId=${encodeURIComponent(remoteLease.ownerId)}&fenceToken=${encodeURIComponent(remoteLease.fenceToken)}`
          void options
            .fetchFn(releaseUrl, {
              method: 'DELETE',
              credentials: 'same-origin',
              headers: gatewayHeaders(options.stationKey, options.csrfToken, false, remoteLease),
            })
            .catch(() => undefined)
        }
      }
    },
  }
}

/**
 * Builds an `IgnitionRuntimeEnv` backed by Ignition 8.3 Gateway SQLite durable checkpoints,
 * server-fenced Gateway lock leases (with automatic renewal and `AbortSignal` loss propagation),
 * and the Perspective OPC-UA `StackTagBridge`.
 */
export function createIgnitionRuntimeEnv(options: IgnitionRuntimeEnvOptions): IgnitionRuntimeEnv {
  const base = defaultStackRuntimeEnv(`ign-${createClientNonce()}`)
  const basePath = normalizePath(options.basePath)
  const connectionProfile = options.connectionProfile?.trim() || 'default'
  const targetIdentity = `ignition:${basePath}|${connectionProfile}|${options.stationKey}`
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis)
  const activeLeases: IgnitionLockLease[] = []
  const getActiveLockLease = (): IgnitionLockLease | undefined =>
    activeLeases.length > 0 ? activeLeases[activeLeases.length - 1] : undefined

  const storage = createGatewayCheckpointStorage({
    basePath,
    stationKey: options.stationKey,
    csrfToken: options.csrfToken,
    fetchFn,
    getActiveLockLease,
  })
  const locks = createGatewayLockManager({
    basePath,
    stationKey: options.stationKey,
    clientId: base.ownerId,
    csrfToken: options.csrfToken,
    fetchFn,
    allowInsecureLocalLockFallback: options.allowInsecureLocalLockFallback === true,
    renewIntervalMs: options.lockRenewIntervalMs ?? DEFAULT_LOCK_RENEW_INTERVAL_MS,
    setTimeoutFn: base.setTimeout,
    clearTimeoutFn: base.clearTimeout,
    onLeaseLost: options.onLeaseLost,
    activeLeases,
  })
  const gatewayJournalStore = createStackMutationJournalStore({
    ...base,
    journalStore: undefined,
    storage: () => storage,
    locks: () => locks,
  })
  return {
    ...base,
    targetIdentity,
    storage: () => storage,
    locks: () => locks,
    journalStore: gatewayJournalStore,
    getActiveLockLease,
    // Ignition Perspective persists checkpoints via Gateway SQLite KV + Gateway station lock leases.
    mutationDurability: 'accept-best-effort',
    tagBridge: options.tagBridge,
    isGatewayConnected: options.isGatewayConnected,
  }
}
