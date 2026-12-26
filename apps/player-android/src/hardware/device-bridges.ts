import { DeviceEventEmitter } from 'react-native'

import type { GeoPoint } from '@tamesystems/rondo-stacks/core'

// Pluggable Expo & OS hardware bridges for rugged handhelds (Android Zebra/Honeywell & iOS).
// Every bridge lazily imports optional Expo modules so Node/Vitest tests and stripped builds
// stay fast and never crash on missing native binaries.

export const HARDWARE_KEY_EVENT = 'E1HardwareKey'

export interface SpreadsheetImportResult {
  readonly fileName: string
  readonly rows: readonly Readonly<Record<string, unknown>>[]
}

export interface BiometricAuthResult {
  readonly ok: boolean
  readonly error?: string | undefined
}

interface ExpoLocationLike {
  requestForegroundPermissionsAsync(): Promise<{ readonly status: string }>
  getCurrentPositionAsync(options?: { readonly accuracy?: number }): Promise<{
    readonly coords: {
      readonly latitude: number
      readonly longitude: number
      readonly accuracy?: number | null | undefined
    }
  }>
}

interface ExpoSpeechLike {
  speak(text: string, options?: { readonly language?: string; readonly rate?: number }): void
  stop?: () => void
}

interface ExpoDocumentPickerLike {
  getDocumentAsync(options?: {
    readonly type?: string | readonly string[]
    readonly copyToCacheDirectory?: boolean
  }): Promise<{
    readonly canceled?: boolean | undefined
    readonly assets?: readonly { readonly name?: string; readonly uri?: string }[] | undefined
  }>
}

interface ExpoLocalAuthLike {
  hasHardwareAsync(): Promise<boolean>
  isEnrolledAsync(): Promise<boolean>
  authenticateAsync(options?: {
    readonly promptMessage?: string
    readonly cancelLabel?: string
  }): Promise<{ readonly success: boolean; readonly error?: string | undefined }>
}

async function tryImportOptionalModule<T>(specifier: string): Promise<T | undefined> {
  try {
    return (await import(/* @vite-ignore */ specifier)) as T
  } catch {
    return undefined
  }
}

/** Captures a GPS fix via `expo-location` (with optional injected module for deterministic tests). */
export async function captureExpoLocation(
  overrideModule?: ExpoLocationLike,
): Promise<GeoPoint | undefined> {
  const mod = overrideModule ?? (await tryImportOptionalModule<ExpoLocationLike>('expo-location'))
  if (mod === undefined) {
    return undefined
  }
  const perm = await mod.requestForegroundPermissionsAsync()
  if (perm.status !== 'granted') {
    throw new Error('Location permission denied. Enable location access to verify site geofence.')
  }
  const pos = await mod.getCurrentPositionAsync()
  const accuracy = pos.coords.accuracy
  return {
    latitude: pos.coords.latitude,
    longitude: pos.coords.longitude,
    ...(typeof accuracy === 'number' && Number.isFinite(accuracy)
      ? { accuracyMeters: accuracy }
      : {}),
  }
}

export interface VoiceReadbackAvailability {
  readonly available: boolean
  readonly reason?: string | undefined
}

/** Reports honestly whether optional `expo-speech` voice readback is available in this runtime. */
export async function getVoiceReadbackAvailability(
  overrideModule?: ExpoSpeechLike,
): Promise<VoiceReadbackAvailability> {
  const mod = overrideModule ?? (await tryImportOptionalModule<ExpoSpeechLike>('expo-speech'))
  if (mod === undefined || typeof mod.speak !== 'function') {
    return {
      available: false,
      reason: 'Optional expo-speech module is not installed in this handheld build.',
    }
  }
  return { available: true }
}

/** Speaks a hands-free picking prompt via `expo-speech` (best-effort; returns `false` when uninstalled). */
export async function speakExpoText(
  text: string,
  options?: {
    readonly language?: string | undefined
    readonly overrideModule?: ExpoSpeechLike | undefined
  },
): Promise<boolean> {
  const clean = text.trim()
  if (clean === '') {
    return false
  }
  const mod =
    options?.overrideModule ?? (await tryImportOptionalModule<ExpoSpeechLike>('expo-speech'))
  if (mod === undefined || typeof mod.speak !== 'function') {
    return false
  }
  try {
    mod.stop?.()
    mod.speak(clean, options?.language ? { language: options.language } : undefined)
    return true
  } catch {
    return false
  }
}

function parseSimpleCsvRows(text: string): Readonly<Record<string, unknown>>[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
  if (lines.length < 2) {
    return []
  }
  const headers = (lines[0] ?? '').split(',').map((h) => h.trim().replaceAll(/^"|"$/g, ''))
  const rows: Record<string, unknown>[] = []
  for (let i = 1; i < lines.length; i += 1) {
    const cells = (lines[i] ?? '').split(',').map((c) => c.trim().replaceAll(/^"|"$/g, ''))
    const row: Record<string, unknown> = {}
    for (let c = 0; c < headers.length; c += 1) {
      const key = headers[c]
      if (key) {
        row[key] = cells[c] ?? ''
      }
    }
    rows.push(row)
  }
  return rows
}

/** Picks a CSV file via `expo-document-picker` and parses rows for tablet/mobile bulk workflows. */
export async function pickExpoSpreadsheet(options?: {
  readonly pickerModule?: ExpoDocumentPickerLike | undefined
  readonly readFileText?: ((uri: string) => Promise<string>) | undefined
}): Promise<SpreadsheetImportResult | undefined> {
  const picker =
    options?.pickerModule ??
    (await tryImportOptionalModule<ExpoDocumentPickerLike>('expo-document-picker'))
  if (picker === undefined) {
    return undefined
  }
  const picked = await picker.getDocumentAsync({
    type: ['text/csv', 'text/comma-separated-values', 'text/plain'],
    copyToCacheDirectory: true,
  })
  const asset = picked.canceled ? undefined : picked.assets?.[0]
  if (asset?.uri === undefined) {
    return undefined
  }
  let text = ''
  if (options?.readFileText !== undefined) {
    text = await options.readFileText(asset.uri)
  } else {
    const fsMod = (await import('expo-file-system')) as unknown as {
      readAsStringAsync?: (uri: string) => Promise<string>
    }
    if (typeof fsMod.readAsStringAsync === 'function') {
      text = await fsMod.readAsStringAsync(asset.uri)
    }
  }
  return {
    fileName: asset.name ?? 'import.csv',
    rows: parseSimpleCsvRows(text),
  }
}

/** Authenticates an operator via Face ID / Fingerprint (`expo-local-authentication`) on idle unlock. */
export async function authenticateExpoBiometric(
  promptMessage = 'Unlock Rondo Player shift session',
  overrideModule?: ExpoLocalAuthLike,
): Promise<BiometricAuthResult> {
  const mod =
    overrideModule ??
    (await tryImportOptionalModule<ExpoLocalAuthLike>('expo-local-authentication'))
  if (mod === undefined) {
    return { ok: false, error: 'Biometric authentication is not available on this device.' }
  }
  const [hasHw, enrolled] = await Promise.all([mod.hasHardwareAsync(), mod.isEnrolledAsync()])
  if (!hasHw || !enrolled) {
    return { ok: false, error: 'No biometric credentials enrolled on this device.' }
  }
  const res = await mod.authenticateAsync({ promptMessage, cancelLabel: 'Use Password' })
  return res.success
    ? { ok: true }
    : { ok: false, error: res.error ?? 'Biometric verification was cancelled.' }
}

/** Saves a base64 PDF data URI into app cache and opens the OS share/preview sheet (`expo-sharing`). */
export async function shareExpoPdfDataUri(
  fileName: string,
  dataUri: string,
  options?: {
    readonly writeBase64File?: ((path: string, base64: string) => Promise<string>) | undefined
    readonly shareFile?: ((uri: string, mimeType: string) => Promise<void>) | undefined
  },
): Promise<boolean> {
  const comma = dataUri.indexOf(',')
  const base64 = comma >= 0 ? dataUri.slice(comma + 1) : dataUri
  const safeName = fileName.replaceAll(/[^A-Za-z0-9._-]+/g, '_') || 'report.pdf'
  if (options?.writeBase64File !== undefined && options?.shareFile !== undefined) {
    const uri = await options.writeBase64File(safeName, base64)
    await options.shareFile(uri, 'application/pdf')
    return true
  }
  try {
    const fsMod = (await import('expo-file-system')) as unknown as {
      cacheDirectory?: string | null
      writeAsStringAsync?: (
        uri: string,
        contents: string,
        opts?: { encoding?: string },
      ) => Promise<void>
    }
    const sharing = await import('expo-sharing')
    if (
      !fsMod.cacheDirectory ||
      typeof fsMod.writeAsStringAsync !== 'function' ||
      !(await sharing.isAvailableAsync())
    ) {
      return false
    }
    const targetUri = `${fsMod.cacheDirectory}${safeName}`
    await fsMod.writeAsStringAsync(targetUri, base64, { encoding: 'base64' })
    await sharing.shareAsync(targetUri, { mimeType: 'application/pdf', dialogTitle: safeName })
    return true
  } catch {
    return false
  }
}

function extractHardwareKey(payload: unknown): string {
  if (typeof payload === 'string') {
    return payload.trim()
  }
  if (payload !== null && typeof payload === 'object') {
    const raw = (payload as { readonly key?: unknown }).key
    return typeof raw === 'string' ? raw.trim() : ''
  }
  return ''
}

/** Subscribes to native Android `MainActivity.dispatchKeyEvent` rugged keypad presses (`F1`–`F10`, `Enter`, `Escape`). */
export function subscribeHardwareKeys(listener: (key: string) => void): () => void {
  const sub = DeviceEventEmitter.addListener(HARDWARE_KEY_EVENT, (payload: unknown) => {
    const key = extractHardwareKey(payload)
    if (key !== '') {
      listener(key)
    }
  })
  return () => sub.remove()
}
