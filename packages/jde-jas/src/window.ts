import type {
  CafeOneInterconnectEvent,
  EnterpriseOneHost,
  HostWindowLike,
  PageHelperWindow,
} from './types.ts'

/**
 * Single auditable entry point for reading `globalThis.window` when callers omit an injected
 * `hostWindow` or `pageWindow`.
 */
export function readDefaultBrowserWindow(): (HostWindowLike & PageHelperWindow) | undefined {
  if (typeof window === 'undefined') {
    return undefined
  }
  return window as HostWindowLike & PageHelperWindow
}

/** An inaccessible optional JAS property disables only the feature that needs it. */
export function optional<T>(read: () => T, fallback?: T): T | undefined {
  try {
    return read()
  } catch {
    return fallback
  }
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isEnterpriseOneHost(candidate: unknown): candidate is EnterpriseOneHost {
  if (typeof candidate !== 'object' || candidate === null) {
    return false
  }
  const maybeHost = candidate as Partial<EnterpriseOneHost>
  if (typeof maybeHost.AISProxy?.callOrchestration !== 'function') {
    return false
  }
  return typeof maybeHost.getUserId === 'function'
}

/**
 * Discovers the EnterpriseOne JAS host window (`top.AISProxy` + `getUserId`) from an injected
 * `hostWindow` (or the default browser `window` when omitted).
 *
 * Returns `undefined` when running standalone, when required host methods are absent, or when
 * reading a cross-origin `top` throws a `SecurityError`.
 *
 * @public
 */
export function findHost(hostWindow?: HostWindowLike): EnterpriseOneHost | undefined {
  const target = hostWindow ?? readDefaultBrowserWindow()
  if (target === undefined) {
    return undefined
  }
  try {
    if ('top' in target) {
      const topWindow = target.top
      if (isEnterpriseOneHost(topWindow)) {
        return topWindow
      }
      if (topWindow !== undefined) {
        return undefined
      }
    }
    return isEnterpriseOneHost(target) ? target : undefined
  } catch {
    // Reading a cross-origin `top` throws a SecurityError.
    return undefined
  }
}

function ownData(source: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(source, key)?.value
}

function normalizeCafeOneMap(source: Record<string, unknown>): Record<string, string> {
  const out = Object.create(null) as Record<string, string>
  const seen = new Set<string>()
  for (const key of Object.keys(source)) {
    const cleanKey = key.trim()
    if (cleanKey === '') {
      continue
    }
    if (seen.has(cleanKey)) {
      return {}
    }
    seen.add(cleanKey)
    const val = ownData(source, key)
    if (typeof val === 'string') {
      out[cleanKey] = val
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      out[cleanKey] = String(val)
    }
  }
  return out
}

/**
 * Extracts CafeOne / Form Interconnect key-value maps from same-origin JAS `postMessage` payloads.
 *
 * @public
 */
export function parseCafeOneMessagePayload(
  data: unknown,
): Readonly<Record<string, string>> | undefined {
  return optional(() => parsePayload(data))
}

function unwrapCafeOnePayload(data: unknown): Record<string, unknown> | undefined {
  if (typeof data === 'string') {
    const trimmed = data.trim()
    if (!trimmed.startsWith('{')) {
      return undefined
    }
    try {
      const parsed: unknown = JSON.parse(trimmed)
      return isPlainRecord(parsed) ? parsed : undefined
    } catch {
      return undefined
    }
  }
  return isPlainRecord(data) ? data : undefined
}

function parsePayload(data: unknown) {
  const record = unwrapCafeOnePayload(data)
  if (!record) {
    return undefined
  }
  const nested =
    ownData(record, 'cafeOneParams') ??
    ownData(record, 'formInterconnect') ??
    ownData(record, 'formInterconnectValues') ??
    ownData(record, 'interconnect') ??
    ownData(record, 'cafeone')
  if (isPlainRecord(nested)) {
    const map = normalizeCafeOneMap(nested)
    return Object.keys(map).length > 0 ? map : undefined
  }
  const type = ownData(record, 'type')
  const params = ownData(record, 'params')
  if ((type === 'e1:cafeone' || type === 'cafeone:interconnect') && isPlainRecord(params)) {
    const map = normalizeCafeOneMap(params)
    return Object.keys(map).length > 0 ? map : undefined
  }
  return undefined
}

/**
 * Subscribes to same-origin JAS CafeOne / Form Interconnect `postMessage` updates on an injected
 * `pageWindow` (or the default browser `window` when omitted) and returns an unsubscribe function.
 *
 * Returns a no-op unsubscribe callback when the target window does not expose `addEventListener`
 * and `removeEventListener`.
 *
 * @public
 */
export function subscribeCafeOneInterconnect(
  listener: (params: Readonly<Record<string, string>>) => void,
  pageWindow?: PageHelperWindow,
): () => void {
  const subscribe = resolveCafeOneSubscriber(pageWindow ?? readDefaultBrowserWindow())
  return subscribe ? subscribe(listener) : () => {}
}

export function resolveCafeOneSubscriber(
  target: PageHelperWindow | undefined,
): ((listener: (params: Readonly<Record<string, string>>) => void) => () => void) | undefined {
  const origin = optional(() => target?.location?.origin)
  const add = optional(() => target?.addEventListener)
  const remove = optional(() => target?.removeEventListener)
  if (
    typeof origin !== 'string' ||
    origin.trim() === '' ||
    origin === 'null' ||
    typeof add !== 'function' ||
    typeof remove !== 'function'
  ) {
    return undefined
  }
  return (listener) => subscribe(listener, origin, add.bind(target), remove.bind(target))
}

function subscribe(
  listener: (params: Readonly<Record<string, string>>) => void,
  origin: string,
  add: NonNullable<PageHelperWindow['addEventListener']>,
  remove: NonNullable<PageHelperWindow['removeEventListener']>,
) {
  let active = true
  const handler = (event: CafeOneInterconnectEvent): void => {
    if (!active || optional(() => event.origin) !== origin) {
      return
    }
    const parsed = parseCafeOneMessagePayload(optional(() => event.data))
    if (active && parsed !== undefined) {
      listener(parsed)
    }
  }
  add('message', handler)
  return () => {
    if (active) {
      active = false
      remove('message', handler)
    }
  }
}
