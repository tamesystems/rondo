import { DeviceEventEmitter, NativeModules } from 'react-native'

// Native Android/iOS connectivity bridge + same-origin JDE AIS health probe.
// Air-gapped warehouse Wi-Fi networks block internet checks (such as Google generate_204),
// so reachability is determined from OS network transport events plus a bounded same-origin
// probe to `<aisBaseUrl>/jderest/v2/defaultconfig` where HTTP 200-499 (including 401/403/444)
// confirms the AIS server is reachable.

export const CONNECTIVITY_EVENT = 'E1ConnectivityChanged'

export interface NativeConnectivityModule {
  isConnected(): Promise<boolean>
}

export interface ConnectivityProbeResult {
  readonly reachable: boolean
  readonly statusCode?: number | undefined
  readonly error?: string | undefined
}

export interface ConnectivityProbeOptions {
  readonly fetch?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
}

const DEFAULT_PROBE_TIMEOUT_MS = 3_000

function normalizeAisBaseUrl(baseUrl: string): string | undefined {
  const clean = baseUrl.trim()
  if (clean === '') {
    return undefined
  }
  return clean.endsWith('/') ? clean.slice(0, -1) : clean
}

function readNativeConnectivityModule(
  override?: NativeConnectivityModule,
): NativeConnectivityModule | undefined {
  if (override !== undefined) {
    return override
  }
  const candidate = (NativeModules as Record<string, unknown> | undefined)?.['E1Connectivity']
  if (
    candidate !== null &&
    typeof candidate === 'object' &&
    typeof (candidate as Partial<NativeConnectivityModule>).isConnected === 'function'
  ) {
    return candidate as NativeConnectivityModule
  }
  return undefined
}

async function runBoundedAisProbe(
  url: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<ConnectivityProbeResult> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined
  const timer =
    controller !== undefined
      ? globalThis.setTimeout(() => controller.abort(), timeoutMs)
      : undefined
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      ...(controller !== undefined ? { signal: controller.signal } : {}),
    })
    const reachable = res.status >= 200 && res.status < 500
    return {
      reachable,
      statusCode: res.status,
      ...(reachable ? {} : { error: `AIS health probe returned HTTP ${res.status}.` }),
    }
  } catch (caught: unknown) {
    return {
      reachable: false,
      error: caught instanceof Error ? caught.message : String(caught),
    }
  } finally {
    if (timer !== undefined) {
      globalThis.clearTimeout(timer)
    }
  }
}

/**
 * Probes same-origin JD Edwards AIS reachability without touching any public internet endpoint.
 * HTTP 200-499 (including 401, 403, and 444) proves the warehouse LAN can reach AIS.
 * Network errors, aborts/timeouts, and 5xx gateway failures report `reachable: false`.
 */
export async function probeAisReachability(
  baseUrl: string,
  options?: ConnectivityProbeOptions,
): Promise<ConnectivityProbeResult> {
  const normalized = normalizeAisBaseUrl(baseUrl)
  const fetchFn = options?.fetch ?? globalThis.fetch
  if (normalized === undefined || typeof fetchFn !== 'function') {
    return { reachable: true }
  }
  return await runBoundedAisProbe(
    `${normalized}/jderest/v2/defaultconfig`,
    fetchFn,
    options?.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
  )
}

function extractNativeOnlineFlag(payload: unknown): boolean | undefined {
  if (typeof payload === 'boolean') {
    return payload
  }
  if (payload !== null && typeof payload === 'object') {
    const rec = payload as { readonly connected?: unknown; readonly isConnected?: unknown }
    if (typeof rec.connected === 'boolean') {
      return rec.connected
    }
    if (typeof rec.isConnected === 'boolean') {
      return rec.isConnected
    }
  }
  return undefined
}

function bindBrowserOnlineEvents(onStatus: (online: boolean) => void): () => void {
  const win = globalThis as {
    readonly addEventListener?: (type: string, fn: () => void) => void
    readonly removeEventListener?: (type: string, fn: () => void) => void
  }
  if (typeof win.addEventListener !== 'function') {
    return () => undefined
  }
  const onOnline = () => onStatus(true)
  const onOffline = () => onStatus(false)
  win.addEventListener('online', onOnline)
  win.addEventListener('offline', onOffline)
  return () => {
    win.removeEventListener?.('online', onOnline)
    win.removeEventListener?.('offline', onOffline)
  }
}

export interface NativeConnectivitySubscriptionOptions {
  readonly aisBaseUrl?: string | undefined
  readonly nativeModule?: NativeConnectivityModule | undefined
  readonly fetch?: typeof fetch | undefined
  readonly probeTimeoutMs?: number | undefined
  readonly probeIntervalMs?: number | undefined
}

/**
 * Subscribes to native OS network transport changes (`E1Connectivity` / `ConnectivityManager`)
 * with browser `online`/`offline` fallback and optional same-origin AIS reachability probing.
 */
export function subscribeNativeConnectivity(
  onChange: (online: boolean) => void,
  options?: NativeConnectivitySubscriptionOptions,
): () => void {
  let disposed = false
  let osOnline = true
  const aisBaseUrl = options?.aisBaseUrl?.trim() ?? ''

  const evaluate = async (): Promise<void> => {
    if (disposed) {
      return
    }
    if (!osOnline) {
      onChange(false)
      return
    }
    if (aisBaseUrl === '') {
      onChange(true)
      return
    }
    const probe = await probeAisReachability(aisBaseUrl, {
      fetch: options?.fetch,
      timeoutMs: options?.probeTimeoutMs,
    })
    if (!disposed) {
      onChange(probe.reachable)
    }
  }

  const updateOs = (next: boolean) => {
    osOnline = next
    void evaluate()
  }

  const nativeMod = readNativeConnectivityModule(options?.nativeModule)
  if (nativeMod !== undefined) {
    void nativeMod
      .isConnected()
      .then(updateOs)
      .catch(() => evaluate())
  } else {
    const win = globalThis as { readonly navigator?: { readonly onLine?: boolean } }
    updateOs(typeof win.navigator?.onLine === 'boolean' ? win.navigator.onLine : true)
  }

  const nativeSub = DeviceEventEmitter.addListener(CONNECTIVITY_EVENT, (payload: unknown) => {
    const next = extractNativeOnlineFlag(payload)
    if (next !== undefined) {
      updateOs(next)
    }
  })
  const unbindBrowser = bindBrowserOnlineEvents(updateOs)

  const intervalMs = options?.probeIntervalMs ?? 0
  const intervalHandle =
    intervalMs > 0 && aisBaseUrl !== ''
      ? globalThis.setInterval(() => void evaluate(), intervalMs)
      : undefined

  return () => {
    disposed = true
    nativeSub.remove()
    unbindBrowser()
    if (intervalHandle !== undefined) {
      globalThis.clearInterval(intervalHandle)
    }
  }
}
