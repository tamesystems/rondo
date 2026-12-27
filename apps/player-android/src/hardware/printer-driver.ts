import { NativeModules, PermissionsAndroid, Platform } from 'react-native'

import type { LabelPrinterDriver } from '@tamesystems/floor-io/zpl'
import { classifyThermalPrintDelivery } from '@tamesystems/rondo-stacks/core'
import {
  createNativeLabelPrinterDriver,
  DEFAULT_ZPL_TCP_PORT,
  formatPrinterSummary,
  listPairedBluetoothPrinters as listFloorPairedBluetoothPrinters,
  resolveNativeLabelPrinterModule,
  validatePrinterSettings as validateFloorPrinterSettings,
  type LabelPrinterSettings,
  type LabelPrinterTransport,
  type NativeLabelPrinterModule,
  type PairedBluetoothPrinter,
} from '@tamesystems/floor-native'

import type { SecureKeyValueStore } from '../auth/secure-session.ts'

export { DEFAULT_ZPL_TCP_PORT, formatPrinterSummary }

function bluetoothIdentifierKind(): 'mac' | 'accessory' {
  return Platform.OS === 'ios' ? 'accessory' : 'mac'
}

export function validatePrinterSettings(settings: LabelPrinterSettings): string | undefined {
  return validateFloorPrinterSettings(settings, bluetoothIdentifierKind())
}
export type {
  LabelPrinterSettings,
  LabelPrinterTransport,
  NativeLabelPrinterModule,
  PairedBluetoothPrinter,
}

const PRINTER_SETTINGS_KEY = 'e1_player_label_printer_v1'

export const TEST_LABEL_ZPL = [
  '^XA',
  '^FO36,32^A0N,34,34^FDRondo Player Label Test^FS',
  '^FO36,80^A0N,24,24^FDZPL Printer Connected^FS',
  '^FO36,120^BY2^BCN,60,Y,N,N^FDE1TEST01^FS',
  '^PQ1',
  '^XZ',
].join('\n')

function readNativePrinterModule(
  override?: NativeLabelPrinterModule,
): NativeLabelPrinterModule | undefined {
  if (override !== undefined) {
    return override
  }
  const modules = NativeModules as Record<string, unknown> | undefined
  return resolveNativeLabelPrinterModule(modules?.['E1LabelPrinter'])
}

export async function loadLabelPrinterSettings(
  store?: SecureKeyValueStore,
): Promise<LabelPrinterSettings | undefined> {
  if (store === undefined) {
    return undefined
  }
  try {
    const raw = await store.getItemAsync(PRINTER_SETTINGS_KEY)
    if (!raw) {
      return undefined
    }
    const parsed = JSON.parse(raw) as Partial<LabelPrinterSettings>
    if (parsed.transport !== 'tcp' && parsed.transport !== 'bluetooth') {
      return undefined
    }
    return {
      transport: parsed.transport,
      ...(typeof parsed.host === 'string' ? { host: parsed.host } : {}),
      ...(typeof parsed.port === 'number' ? { port: parsed.port } : {}),
      ...(typeof parsed.bluetoothAddress === 'string'
        ? { bluetoothAddress: parsed.bluetoothAddress }
        : {}),
      ...(typeof parsed.printerName === 'string' ? { printerName: parsed.printerName } : {}),
    }
  } catch {
    return undefined
  }
}

export async function saveLabelPrinterSettings(
  settings: LabelPrinterSettings,
  store?: SecureKeyValueStore,
): Promise<void> {
  if (store === undefined) {
    return
  }
  await store.setItemAsync(PRINTER_SETTINGS_KEY, JSON.stringify(settings))
}

/**
 * Requests Android 12+ (`API >= 31`) `BLUETOOTH_CONNECT` runtime permission before accessing
 * paired Bluetooth printers or opening an RFCOMM SPP socket. Always resolves `true` on iOS and
 * Android 11 or older where install-time `BLUETOOTH` permission applies.
 */
export async function ensureAndroidBluetoothConnectPermission(
  requestPermission?: (permission: string) => Promise<string>,
): Promise<boolean> {
  if (Platform.OS !== 'android') {
    return true
  }
  const sdkInt = typeof Platform.Version === 'number' ? Platform.Version : Number(Platform.Version)
  if (!Number.isFinite(sdkInt) || sdkInt < 31) {
    return true
  }
  const perm = 'android.permission.BLUETOOTH_CONNECT'
  const requester =
    requestPermission ??
    (typeof PermissionsAndroid?.request === 'function'
      ? (p: string) =>
          PermissionsAndroid.request(p as Parameters<typeof PermissionsAndroid.request>[0], {
            title: 'Bluetooth Printer Permission',
            message: 'Rondo Player needs Bluetooth access to connect to Zebra thermal printers.',
            buttonPositive: 'Allow',
            buttonNegative: 'Cancel',
          })
      : undefined)
  if (requester === undefined) {
    return false
  }
  const result = await requester(perm)
  return result === 'granted'
}

/** Queries Android paired Bluetooth Classic devices via `E1LabelPrinterModule`. */
export async function listPairedBluetoothPrinters(
  nativeModule?: NativeLabelPrinterModule,
): Promise<readonly PairedBluetoothPrinter[]> {
  if (!(await ensureAndroidBluetoothConnectPermission())) {
    return []
  }
  return await listFloorPairedBluetoothPrinters(
    readNativePrinterModule(nativeModule),
    bluetoothIdentifierKind(),
  )
}

/**
 * Creates a `LabelPrinterDriver` routing declarative `printLabel` ZPL output to either a
 * network TCP (:9100) printer or a paired Bluetooth SPP thermal printer (Zebra ZQ/ZT).
 */
export function createAndroidLabelPrinterDriver(
  getSettings: () => LabelPrinterSettings | undefined,
  options?: {
    readonly nativeModule?: NativeLabelPrinterModule | undefined
    readonly timeoutMs?: number | undefined
  },
): LabelPrinterDriver {
  const baseDriver = createNativeLabelPrinterDriver(getSettings, {
    bluetoothIdentifierKind: bluetoothIdentifierKind(),
    getNativeModule: () => readNativePrinterModule(options?.nativeModule),
    timeoutMs: options?.timeoutMs,
    unconfiguredMessage:
      'No thermal label printer configured. Open Printer Setup from the launcher to connect a TCP or Bluetooth printer.',
    unavailableModuleMessage:
      'Native E1LabelPrinter module is unavailable on this runtime. Build the Android native binary via expo prebuild or EAS.',
  })
  return {
    async printZpl(request) {
      const receipt = await baseDriver.printZpl(request)
      const settings = getSettings()
      const verdict = classifyThermalPrintDelivery({
        transport: settings?.transport === 'bluetooth' ? 'bluetooth-spp' : 'tcp-9100',
        bytesSent: true,
        hostVerifyHvConfirmed: receipt.acknowledged,
      })
      return {
        acknowledged: verdict.confirmed,
        detail: receipt.detail ?? verdict.displayLabel,
      }
    },
  }
}
