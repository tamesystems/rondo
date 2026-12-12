import {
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
// - `createIgnitionRuntimeEnv`: wires Gateway SQLite `/data/e1-stacks/checkpoints/*` storage & lock leases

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
  readonly stationKey: string
  readonly csrfToken?: string | (() => string | undefined) | undefined
  readonly tagBridge?: StackTagBridge | undefined
  readonly isGatewayConnected?: (() => boolean) | undefined
  readonly fetch?: typeof fetch | undefined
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
  return headers
}

function createGatewayCheckpointStorage(options: {
  readonly basePath: string
  readonly stationKey: string
  readonly csrfToken: string | (() => string | undefined) | undefined
  readonly fetchFn: typeof fetch
}): StackStorage {
  const endpointFor = (key: string) =>
    `${options.basePath}/checkpoints/${encodeURIComponent(options.stationKey)}/${encodeURIComponent(key)}`

  return {
    async getItem(key: string): Promise<string | null> {
      try {
        const res = await options.fetchFn(endpointFor(key), {
          method: 'GET',
          credentials: 'same-origin',
          headers: gatewayHeaders(options.stationKey, options.csrfToken, false),
        })
        if (res.status === 404 || !res.ok) {
          return null
        }
        const parsed = (await res.json()) as { readonly value?: unknown }
        return typeof parsed.value === 'string' ? parsed.value : null
      } catch {
        return null
      }
    },
    async setItem(key: string, value: string): Promise<void> {
      await options.fetchFn(endpointFor(key), {
        method: 'PUT',
        credentials: 'same-origin',
        headers: gatewayHeaders(options.stationKey, options.csrfToken, true),
        body: JSON.stringify({ value }),
      })
    },
    async removeItem(key: string): Promise<void> {
      await options.fetchFn(endpointFor(key), {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: gatewayHeaders(options.stationKey, options.csrfToken, false),
      })
    },
  }
}

function createGatewayLockManager(options: {
  readonly basePath: string
  readonly stationKey: string
  readonly ownerId: string
  readonly csrfToken: string | (() => string | undefined) | undefined
  readonly fetchFn: typeof fetch
}): StackLockManager {
  const localLocks = new Set<string>()
  return {
    async request<T>(
      name: string,
      lockOpts: { readonly ifAvailable?: boolean | undefined },
      callback: (lock: object | null) => Promise<T> | T,
    ): Promise<T> {
      const lockUrl = `${options.basePath}/locks/${encodeURIComponent(options.stationKey)}/${encodeURIComponent(name)}`
      if (localLocks.has(name) && lockOpts.ifAvailable === true) {
        return callback(null)
      }
      let remoteAcquired = false
      try {
        const res = await options.fetchFn(lockUrl, {
          method: 'POST',
          credentials: 'same-origin',
          headers: gatewayHeaders(options.stationKey, options.csrfToken, true),
          body: JSON.stringify({ ownerId: options.ownerId, ifAvailable: lockOpts.ifAvailable }),
        })
        if (res.status === 409 || res.status === 423) {
          return callback(null)
        }
        remoteAcquired = res.ok
      } catch {
        // Fallback to station-local mutual exclusion when Gateway lock endpoint is absent in dev.
      }
      localLocks.add(name)
      try {
        return await callback({ name, ownerId: options.ownerId })
      } finally {
        localLocks.delete(name)
        if (remoteAcquired) {
          void options
            .fetchFn(lockUrl, {
              method: 'DELETE',
              credentials: 'same-origin',
              headers: gatewayHeaders(options.stationKey, options.csrfToken, false),
            })
            .catch(() => undefined)
        }
      }
    },
  }
}

/**
 * Builds a `StackRuntimeEnv` backed by Ignition 8.3 Gateway SQLite durable checkpoints,
 * Gateway lock leases, and the Perspective OPC-UA `StackTagBridge`.
 */
export function createIgnitionRuntimeEnv(options: IgnitionRuntimeEnvOptions): StackRuntimeEnv {
  const base = defaultStackRuntimeEnv()
  const basePath = normalizePath(options.basePath)
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis)
  const storage = createGatewayCheckpointStorage({
    basePath,
    stationKey: options.stationKey,
    csrfToken: options.csrfToken,
    fetchFn,
  })
  const locks = createGatewayLockManager({
    basePath,
    stationKey: options.stationKey,
    ownerId: base.ownerId,
    csrfToken: options.csrfToken,
    fetchFn,
  })
  return {
    ...base,
    storage: () => storage,
    locks: () => locks,
    tagBridge: options.tagBridge,
    isGatewayConnected: options.isGatewayConnected,
  }
}
