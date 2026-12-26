// Pure JS React Native hardware scanner, UHF RFID, and weigh scale bridge adapters
// implementing @tamesystems/floor-io ports without hard-binding to react-native globals.

import type {
  ScannerDriver,
  ScannerDriverKind,
  ScannerEvent,
  ScanSymbology,
} from '@tamesystems/floor-io'
import {
  normalizeRfidEpc,
  type RfidReaderDriver,
  type RfidReaderDriverKind,
  type RfidTagReading,
} from '@tamesystems/floor-io/rfid'
import {
  parseScaleWeightValue,
  type ScaleDriver,
  type ScaleDriverKind,
  type ScaleWeightReading,
} from '@tamesystems/floor-io/scale'

/**
 * Subscription handle returned by a React Native event emitter.
 * @alpha
 */
export interface NativeEventSubscription {
  readonly remove: () => void
}

/**
 * Minimal structural contract matching React Native's `DeviceEventEmitter` or a `NativeEventEmitter`.
 * @alpha
 */
export interface NativeEventEmitterLike {
  readonly addListener: (
    eventName: string,
    listener: (payload: unknown) => void,
  ) => NativeEventSubscription
}

/**
 * Optional native bridge module exposing Zebra DataWedge profile provisioning.
 * @alpha
 */
export interface HardwareScannerNativeModule {
  readonly provisionDataWedgeProfile?:
    | ((profileName: string, intentAction: string) => Promise<boolean>)
    | undefined
}

/**
 * Options for auto-provisioning a Zebra DataWedge Intent profile via a native bridge module.
 * @alpha
 */
export interface ProvisionZebraDataWedgeOptions {
  readonly profileName?: string | undefined
  readonly intentAction?: string | undefined
  readonly nativeModule?: HardwareScannerNativeModule | undefined
}

/**
 * Options for binding a barcode `ScannerDriver` to a native broadcast intent emitter.
 * @alpha
 */
export interface ScannerDriverOptions {
  readonly nativeEventName?: string | undefined
  readonly eventEmitter?: NativeEventEmitterLike | undefined
}

/**
 * Options for binding an `RfidReaderDriver` to a native UHF RFID broadcast emitter.
 * @alpha
 */
export interface RfidReaderDriverOptions {
  readonly nativeEventName?: string | undefined
  readonly eventEmitter?: NativeEventEmitterLike | undefined
}

/**
 * Options for binding a `ScaleDriver` to a native Bluetooth SPP or serial weight event emitter.
 * @alpha
 */
export interface ScaleDriverOptions {
  readonly nativeEventName?: string | undefined
  readonly eventEmitter?: NativeEventEmitterLike | undefined
}

/**
 * Dedicated Android broadcast intent action configured on Zebra DataWedge profiles for scan
 * delivery. Never uses `com.symbol.datawedge.api.RESULT_ACTION` (which is reserved for DataWedge
 * API command receipts).
 * @alpha
 */
export const DEFAULT_ZEBRA_DATAWEDGE_ACTION: string = 'com.tamesystems.floor.action.SCAN'

/**
 * Default Android broadcast intent action emitted by Honeywell Scan-to-Intent.
 * @alpha
 */
export const DEFAULT_HONEYWELL_SCAN_ACTION: string = 'com.honeywell.decode.intent.action.SCAN'

/**
 * Default Android broadcast event name emitted by UHF RFID reader bridges.
 * @alpha
 */
export const DEFAULT_ZEBRA_RFID_ACTION: string = 'com.zebra.rfid.ACTION_READ'

/**
 * Default native event name for weigh scale weight frame broadcasts.
 * @alpha
 */
export const DEFAULT_SCALE_WEIGHT_EVENT: string = 'com.tamesystems.floor.SCALE_WEIGHT_EVENT'

const DATAWEDGE_API_RESULT_ACTION = 'com.symbol.datawedge.api.RESULT_ACTION'
const DEFAULT_DATAWEDGE_PROFILE_NAME = 'FloorNativeHandheld'

const ZEBRA_DATA_KEYS: readonly string[] = [
  'com.symbol.datawedge.data_string',
  'com.motorolasolutions.emdk.datawedge.data_string',
  'data',
  'barcode',
]

const HONEYWELL_DATA_KEYS: readonly string[] = ['data', 'barcode']

const SYMBOLOGY_KEYS: readonly string[] = ['com.symbol.datawedge.label_type', 'codeId', 'symbology']

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === null || prototype === Object.prototype
}

function ownField(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function readFirstNonEmptyString(payload: unknown, keys: readonly string[]): string | undefined {
  if (typeof payload === 'string') {
    const trimmed = payload.trim()
    return trimmed !== '' ? trimmed : undefined
  }
  if (!isPlainRecord(payload)) {
    return undefined
  }
  for (const key of keys) {
    const val = ownField(payload, key)
    if (typeof val === 'string' && val.trim() !== '') {
      return val.trim()
    }
  }
  return undefined
}

/**
 * Auto-provisions a Zebra DataWedge profile bound to the host app with Intent output enabled
 * and keystroke wedge disabled. Returns `false` safely when the native module is absent.
 * @alpha
 */
export async function provisionZebraDataWedgeProfile(
  options?: ProvisionZebraDataWedgeOptions,
): Promise<boolean> {
  const mod = options?.nativeModule
  if (mod?.provisionDataWedgeProfile === undefined) {
    return false
  }
  const profileName = options?.profileName?.trim() || DEFAULT_DATAWEDGE_PROFILE_NAME
  const intentAction = options?.intentAction?.trim() || DEFAULT_ZEBRA_DATAWEDGE_ACTION
  if (intentAction === DATAWEDGE_API_RESULT_ACTION) {
    return false
  }
  return await mod.provisionDataWedgeProfile(profileName, intentAction)
}

/**
 * Extracts a normalized `ScannerEvent` from a Zebra DataWedge or Honeywell Scan-to-Intent
 * broadcast payload. Returns `undefined` when the payload has no non-empty barcode string.
 * @alpha
 */
export function extractHardwareIntentBarcode(
  kind: 'zebra-datawedge' | 'honeywell-intent',
  payload: unknown,
): ScannerEvent | undefined {
  const keys = kind === 'zebra-datawedge' ? ZEBRA_DATA_KEYS : HONEYWELL_DATA_KEYS
  const barcode = readFirstNonEmptyString(payload, keys)
  if (barcode === undefined) {
    return undefined
  }
  const symbology =
    payload !== null && typeof payload === 'object'
      ? readFirstNonEmptyString(payload, SYMBOLOGY_KEYS)
      : undefined
  return {
    barcode,
    source: kind,
    ...(symbology !== undefined ? { symbology } : {}),
  }
}

/**
 * Creates a platform-neutral `ScannerDriver` backed by keyboard-wedge input, Zebra DataWedge
 * broadcast intents, Honeywell Scan-to-Intent broadcasts, or camera fallback injection.
 * @alpha
 */
export function createNativeScannerDriver(
  kind: ScannerDriverKind = 'keyboard-wedge',
  options?: ScannerDriverOptions,
): ScannerDriver {
  const listeners = new Set<(event: ScannerEvent) => void>()
  let nativeSub: NativeEventSubscription | undefined

  const dispatch = (event: ScannerEvent): void => {
    const recipients = [...listeners]
    for (const listener of recipients) {
      listener(event)
    }
  }

  if (
    (kind === 'zebra-datawedge' || kind === 'honeywell-intent') &&
    options?.eventEmitter !== undefined
  ) {
    const defaultAction =
      kind === 'zebra-datawedge' ? DEFAULT_ZEBRA_DATAWEDGE_ACTION : DEFAULT_HONEYWELL_SCAN_ACTION
    const eventName = options.nativeEventName ?? defaultAction
    nativeSub = options.eventEmitter.addListener(eventName, (payload: unknown) => {
      const parsed = extractHardwareIntentBarcode(kind, payload)
      if (parsed !== undefined) {
        dispatch(parsed)
      }
    })
  }

  return {
    kind,
    scannerMode: kind !== 'camera',
    subscribe(listener: (event: ScannerEvent) => void): () => void {
      listeners.add(listener)
      return (): void => {
        listeners.delete(listener)
      }
    },
    emit(barcode: string, symbology?: ScanSymbology): void {
      const clean = barcode.trim()
      if (clean === '') {
        return
      }
      dispatch({
        barcode: clean,
        source: kind,
        ...(symbology !== undefined && symbology !== '' ? { symbology } : {}),
      })
    },
    dispose(): void {
      listeners.clear()
      nativeSub?.remove()
      nativeSub = undefined
    },
  }
}

/**
 * Convenience factory for a Zebra DataWedge Intent `ScannerDriver`.
 * @alpha
 */
export function createZebraDataWedgeDriver(options?: ScannerDriverOptions): ScannerDriver {
  return createNativeScannerDriver('zebra-datawedge', options)
}

/**
 * Convenience factory for a Honeywell Scan-to-Intent `ScannerDriver`.
 * @alpha
 */
export function createHoneywellIntentDriver(options?: ScannerDriverOptions): ScannerDriver {
  return createNativeScannerDriver('honeywell-intent', options)
}

/**
 * Convenience factory for a keyboard-wedge `ScannerDriver`.
 * @alpha
 */
export function createKeyboardWedgeDriver(): ScannerDriver {
  return createNativeScannerDriver('keyboard-wedge')
}

function normalizeRfidPayloadItem(item: unknown): RfidTagReading | undefined {
  if (typeof item === 'string') {
    const epc = normalizeRfidEpc(item)
    return epc !== '' ? { epc } : undefined
  }
  if (!isPlainRecord(item)) {
    return undefined
  }
  const rawEpc = ownField(item, 'epc')
  const epc = typeof rawEpc === 'string' ? normalizeRfidEpc(rawEpc) : ''
  if (epc === '') {
    return undefined
  }
  const seenAt = ownField(item, 'seenAt')
  const reading = { epc, ...(typeof seenAt === 'string' ? { seenAt } : {}) }
  const rssiDbm = ownField(item, 'rssiDbm')
  if (rssiDbm === undefined) {
    return reading
  }
  return typeof rssiDbm === 'number' && Number.isFinite(rssiDbm)
    ? { ...reading, rssiDbm }
    : undefined
}

/**
 * Creates a pluggable UHF RFID multi-EPC reader adapter (Zebra RFD40 / RFD8500 / generic RFID)
 * implementing `@tamesystems/floor-io/rfid`'s `RfidReaderDriver`. Preserves leading-zero EPCs.
 * @alpha
 */
export function createNativeRfidReaderDriver(
  kind: RfidReaderDriverKind = 'zebra-rfd40',
  options?: RfidReaderDriverOptions,
): RfidReaderDriver {
  const listeners = new Set<(readings: readonly RfidTagReading[]) => void>()
  let nativeSub: NativeEventSubscription | undefined

  const dispatch = (readings: readonly RfidTagReading[]): void => {
    if (readings.length === 0) {
      return
    }
    const recipients = [...listeners]
    for (const listener of recipients) {
      listener(readings)
    }
  }

  if (options?.eventEmitter !== undefined) {
    const eventName = options.nativeEventName ?? DEFAULT_ZEBRA_RFID_ACTION
    nativeSub = options.eventEmitter.addListener(eventName, (payload: unknown) => {
      if (!Array.isArray(payload)) {
        return
      }
      const readings = payload
        .map(normalizeRfidPayloadItem)
        .filter((reading): reading is RfidTagReading => reading !== undefined)
      dispatch(readings)
    })
  }

  return {
    kind,
    subscribe(listener: (readings: readonly RfidTagReading[]) => void): () => void {
      listeners.add(listener)
      return (): void => {
        listeners.delete(listener)
      }
    },
    emitBurst(epcs: readonly (string | RfidTagReading)[]): void {
      const readings = epcs
        .map(normalizeRfidPayloadItem)
        .filter((reading): reading is RfidTagReading => reading !== undefined)
      dispatch(readings)
    },
    dispose(): void {
      listeners.clear()
      nativeSub?.remove()
      nativeSub = undefined
    },
  }
}

/**
 * Creates a pluggable Bluetooth SPP / serial weigh scale driver implementing
 * `@tamesystems/floor-io/scale`'s `ScaleDriver`, parsing raw frames into `ScaleWeightReading`s.
 * @alpha
 */
export function createNativeWeighScaleDriver(
  kind: ScaleDriverKind = 'bluetooth-spp',
  options?: ScaleDriverOptions,
): ScaleDriver {
  const listeners = new Set<(reading: ScaleWeightReading) => void>()
  let nativeSub: NativeEventSubscription | undefined

  const dispatch = (reading: ScaleWeightReading): void => {
    const recipients = [...listeners]
    for (const listener of recipients) {
      listener(reading)
    }
  }

  if (options?.eventEmitter !== undefined) {
    const eventName = options.nativeEventName ?? DEFAULT_SCALE_WEIGHT_EVENT
    nativeSub = options.eventEmitter.addListener(eventName, (payload: unknown) => {
      const parsed = parseScaleWeightValue(payload)
      if (parsed !== undefined) {
        dispatch(parsed)
      }
    })
  }

  return {
    kind,
    subscribe(listener: (reading: ScaleWeightReading) => void): () => void {
      listeners.add(listener)
      return (): void => {
        listeners.delete(listener)
      }
    },
    emitRawPacket(packet: string | ScaleWeightReading): ScaleWeightReading | undefined {
      const parsed = parseScaleWeightValue(packet)
      if (parsed !== undefined) {
        dispatch(parsed)
      }
      return parsed
    },
    dispose(): void {
      listeners.clear()
      nativeSub?.remove()
      nativeSub = undefined
    },
  }
}
