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

/**
 * Pluggable UHF RFID multi-EPC reader adapter (Zebra RFD40 / RFD8500 / Honeywell IH25).
 * Listens for native broadcast bursts and normalizes EPC strings while preserving leading zeros.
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
