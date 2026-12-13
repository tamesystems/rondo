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

function normalizeCafeOneMap(source: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, val] of Object.entries(source)) {
    const cleanKey = key.trim()
    if (cleanKey === '') {
      continue
    }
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
  if (!isPlainRecord(data)) {
    return undefined
  }
  const nested = data['cafeOneParams'] ?? data['formInterconnect']
  if (isPlainRecord(nested)) {
    const map = normalizeCafeOneMap(nested)
    return Object.keys(map).length > 0 ? map : undefined
  }
  if (
    (data['type'] === 'e1:cafeone' || data['type'] === 'cafeone:interconnect') &&
    isPlainRecord(data['params'])
  ) {
    const map = normalizeCafeOneMap(data['params'])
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
  const target = pageWindow ?? readDefaultBrowserWindow()
  if (
    typeof target?.addEventListener !== 'function' ||
    typeof target?.removeEventListener !== 'function'
  ) {
    return () => {}
  }
  const add = target.addEventListener.bind(target)
  const remove = target.removeEventListener.bind(target)
  const expectedOrigin = target.location?.origin ?? ''
  const handler = (event: CafeOneInterconnectEvent): void => {
    const eventOrigin = event.origin ?? ''
    if (expectedOrigin !== '' && eventOrigin !== '' && eventOrigin !== expectedOrigin) {
      return
    }
    const parsed = parseCafeOneMessagePayload(event.data)
    if (parsed !== undefined) {
      listener(parsed)
    }
  }
  add('message', handler)
  return () => remove('message', handler)
}
