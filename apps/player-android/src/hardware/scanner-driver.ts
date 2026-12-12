import { DeviceEventEmitter, NativeModules } from 'react-native'

export type ScannerDriverKind = 'keyboard-wedge' | 'zebra-datawedge' | 'honeywell-intent' | 'camera'

export interface ScannerEvent {
  readonly barcode: string
  readonly source: ScannerDriverKind
  readonly symbology?: string | undefined
}

export interface ScannerDriver {
  readonly kind: ScannerDriverKind
  /** True when the hardware scanner suppresses the on-screen keyboard by default. */
  readonly scannerMode: boolean
  readonly subscribe: (listener: (event: ScannerEvent) => void) => () => void
  /** Injects a barcode scan (used by camera fallback or tests). */
  readonly emit: (barcode: string, symbology?: string) => void
  readonly dispose: () => void
}

export interface CapturedPhotoFile {
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
}

export interface PhotoCaptureDriver {
  readonly capturePhoto: () => Promise<CapturedPhotoFile | undefined>
}

const ZEBRA_DATA_KEYS = [
  'com.symbol.datawedge.data_string',
  'com.motorolasolutions.emdk.datawedge.data_string',
  'data',
  'barcode',
] as const

const HONEYWELL_DATA_KEYS = [
  'data',
  'com.honeywell.decode.intent.action.EDIT_DATA',
  'barcode',
] as const

function readFirstNonEmptyString(payload: unknown, keys: readonly string[]): string | undefined {
  if (typeof payload === 'string') {
    const trimmed = payload.trim()
    return trimmed !== '' ? trimmed : undefined
  }
  if (payload === null || typeof payload !== 'object') {
    return undefined
  }
  const rec = payload as Record<string, unknown>
  for (const key of keys) {
    const val = rec[key]
    if (typeof val === 'string' && val.trim() !== '') {
      return val.trim()
    }
  }
  return undefined
}

interface HardwareScannerNativeModule {
  readonly provisionDataWedgeProfile?:
    | ((profileName: string, intentAction: string) => Promise<boolean>)
    | undefined
}

/**
 * Auto-provisions a Zebra DataWedge profile bound to this app with Intent output enabled
 * and keystroke wedge disabled. Returns `false` safely on non-Zebra devices or simulators.
 */
export async function provisionZebraDataWedgeProfile(options?: {
  readonly profileName?: string | undefined
  readonly intentAction?: string | undefined
  readonly nativeModule?: HardwareScannerNativeModule | undefined
}): Promise<boolean> {
  const mod =
    options?.nativeModule ??
    (NativeModules as Record<string, HardwareScannerNativeModule | undefined>).E1HardwareScanner
  if (mod?.provisionDataWedgeProfile === undefined) {
    return false
  }
  const profileName = options?.profileName?.trim() || 'E1PlayerHandheld'
  const intentAction = options?.intentAction?.trim() || 'com.symbol.datawedge.api.RESULT_ACTION'
  return await mod.provisionDataWedgeProfile(profileName, intentAction)
}

/** Extracts a clean barcode string from a Zebra DataWedge or Honeywell Scan-to-Intent broadcast payload. */
export function extractHardwareIntentBarcode(
  kind: 'zebra-datawedge' | 'honeywell-intent',
  payload: unknown,
): ScannerEvent | undefined {
  const keys = kind === 'zebra-datawedge' ? ZEBRA_DATA_KEYS : HONEYWELL_DATA_KEYS
  const barcode = readFirstNonEmptyString(payload, keys)
  if (barcode === undefined) {
    return undefined
  }
  const symbology = readFirstNonEmptyString(payload, [
    'com.symbol.datawedge.label_type',
    'codeId',
    'symbology',
  ])
  return { barcode, source: kind, ...(symbology ? { symbology } : {}) }
}

/**
 * Pluggable Android barcode scanner abstraction supporting:
 * - `keyboard-wedge` (default baseline for all Zebra & Honeywell devices),
 * - `zebra-datawedge` (broadcast intent listener avoiding focus-loss),
 * - `honeywell-intent` (Scan-to-Intent listener), and
 * - `camera` (software barcode fallback).
 */
export function createScannerDriver(
  kind: ScannerDriverKind = 'keyboard-wedge',
  options?: { readonly nativeEventName?: string | undefined },
): ScannerDriver {
  const listeners = new Set<(event: ScannerEvent) => void>()
  let nativeSub: { readonly remove: () => void } | undefined

  const dispatch = (event: ScannerEvent): void => {
    for (const listener of listeners) {
      listener(event)
    }
  }

  if (kind === 'zebra-datawedge' || kind === 'honeywell-intent') {
    const eventName =
      options?.nativeEventName ??
      (kind === 'zebra-datawedge'
        ? 'com.symbol.datawedge.api.RESULT_ACTION'
        : 'com.honeywell.decode.intent.action.SCAN')
    nativeSub = DeviceEventEmitter.addListener(eventName, (payload: unknown) => {
      const parsed = extractHardwareIntentBarcode(kind, payload)
      if (parsed !== undefined) {
        dispatch(parsed)
      }
    })
  }

  return {
    kind,
    scannerMode: kind !== 'camera',
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    emit(barcode, symbology) {
      const clean = barcode.trim()
      if (clean === '') {
        return
      }
      dispatch({ barcode: clean, source: kind, ...(symbology ? { symbology } : {}) })
    },
    dispose() {
      listeners.clear()
      nativeSub?.remove()
      nativeSub = undefined
    },
  }
}
