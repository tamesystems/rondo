import { DeviceEventEmitter, NativeModules } from 'react-native'

import type { ScannerDriver, ScannerDriverKind, ScannerEvent } from '@tamesystems/floor-io'
import type { RfidReaderDriver } from '@tamesystems/floor-io/rfid'
import type { ScaleDriver } from '@tamesystems/floor-io/scale'
import {
  createNativeRfidReaderDriver,
  createNativeScannerDriver,
  createNativeWeighScaleDriver,
  extractHardwareIntentBarcode,
  provisionZebraDataWedgeProfile as provisionFloorDataWedgeProfile,
  type CapturedPhotoFile,
  type HardwareScannerNativeModule,
  type PhotoCaptureDriver,
} from '@tamesystems/floor-native'

export { extractHardwareIntentBarcode }
export type {
  CapturedPhotoFile,
  PhotoCaptureDriver,
  RfidReaderDriver,
  ScannerDriver,
  ScannerDriverKind,
  ScannerEvent,
}

export type WeighScaleDriver = ScaleDriver

/**
 * Auto-provisions a Zebra DataWedge profile bound to this app with Intent output enabled
 * and keystroke wedge disabled. Returns `false` safely on non-Zebra devices or simulators.
 */
export async function provisionZebraDataWedgeProfile(options?: {
  readonly profileName?: string | undefined
  readonly intentAction?: string | undefined
  readonly nativeModule?: HardwareScannerNativeModule | undefined
}): Promise<boolean> {
  const nativeModule =
    options?.nativeModule ??
    (NativeModules as Record<string, HardwareScannerNativeModule | undefined>).E1HardwareScanner
  return await provisionFloorDataWedgeProfile({
    profileName: options?.profileName?.trim() || 'E1PlayerHandheld',
    intentAction: options?.intentAction,
    nativeModule,
  })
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
  return createNativeScannerDriver(kind, {
    nativeEventName: options?.nativeEventName,
    eventEmitter: DeviceEventEmitter,
  })
}

interface HoneywellScannerNativeModule extends HardwareScannerNativeModule {
  readonly claimHoneywellScanner?: ((profileName: string) => Promise<boolean>) | undefined
  readonly releaseHoneywellScanner?: (() => Promise<boolean>) | undefined
}

/** Claims the Honeywell internal imager via `ACTION_CLAIM_SCANNER` when present. */
export async function claimHoneywellScanner(options?: {
  readonly profileName?: string | undefined
  readonly nativeModule?: HoneywellScannerNativeModule | undefined
}): Promise<boolean> {
  const nativeModule =
    options?.nativeModule ??
    (NativeModules as Record<string, HoneywellScannerNativeModule | undefined>).E1HardwareScanner
  if (nativeModule?.claimHoneywellScanner === undefined) {
    return false
  }
  return await nativeModule.claimHoneywellScanner(options?.profileName?.trim() || 'DEFAULT')
}

/** Releases a claimed Honeywell imager session safely when leaving the app or switching presets. */
export async function releaseHoneywellScanner(options?: {
  readonly nativeModule?: HoneywellScannerNativeModule | undefined
}): Promise<boolean> {
  const nativeModule =
    options?.nativeModule ??
    (NativeModules as Record<string, HoneywellScannerNativeModule | undefined>).E1HardwareScanner
  if (nativeModule?.releaseHoneywellScanner === undefined) {
    return false
  }
  return await nativeModule.releaseHoneywellScanner()
}

/**
 * Reports whether a native UHF RFID sled module (`E1RfidReader`) is compiled into this build.
 * Native Zebra RFD40/RFD8500 and Honeywell IH25 sled SDK bridges are not bundled in the
 * baseline Android player; callers should check availability before advertising live RFID reads.
 */
export function isNativeRfidReaderAvailable(
  modules: Readonly<Record<string, unknown>> = NativeModules as Record<string, unknown>,
): boolean {
  const candidate = modules['E1RfidReader']
  return candidate !== null && typeof candidate === 'object'
}

/**
 * Pluggable UHF RFID multi-EPC reader adapter (Zebra RFD40 / RFD8500 / Honeywell IH25).
 * Listens for native broadcast bursts and normalizes EPC strings while preserving leading zeros.
 * Note: requires an external native `E1RfidReader` sled module (check `isNativeRfidReaderAvailable`).
 */
export function createRfidReaderDriver(
  kind: RfidReaderDriver['kind'] = 'zebra-rfd40',
  options?: { readonly nativeEventName?: string | undefined },
): RfidReaderDriver {
  return createNativeRfidReaderDriver(kind, {
    nativeEventName: options?.nativeEventName,
    eventEmitter: DeviceEventEmitter,
  })
}

/**
 * Pluggable Bluetooth SPP / serial weigh scale driver parsing industrial scale frames
 * (`ST,GS,+00142.50 LB`, `US,NT,12.4 kg`) into validated `ScaleWeightReading` events.
 */
export function createWeighScaleDriver(
  kind: WeighScaleDriver['kind'] = 'bluetooth-spp',
  options?: { readonly nativeEventName?: string | undefined },
): WeighScaleDriver {
  return createNativeWeighScaleDriver(kind, {
    nativeEventName: options?.nativeEventName ?? 'com.rondo.scale.WEIGHT_EVENT',
    eventEmitter: DeviceEventEmitter,
  })
}
