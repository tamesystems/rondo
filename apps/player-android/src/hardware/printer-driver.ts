import { NativeModules } from 'react-native'

import type { LabelPrinterDriver } from '@tamesystems/rondo-stacks/core'

import type { SecureKeyValueStore } from '../auth/secure-session.ts'

export type LabelPrinterTransport = 'tcp' | 'bluetooth'

export interface LabelPrinterSettings {
  readonly transport: LabelPrinterTransport
  readonly host?: string | undefined
  readonly port?: number | undefined
  readonly bluetoothAddress?: string | undefined
  readonly printerName?: string | undefined
}

export interface PairedBluetoothPrinter {
  readonly name: string
  readonly address: string
}

export interface NativeLabelPrinterModule {
  sendZplTcp(host: string, port: number, zpl: string, timeoutMs: number): Promise<boolean>
  sendZplBluetooth(macAddress: string, zpl: string): Promise<boolean>
  listPairedBluetoothPrinters(): Promise<readonly PairedBluetoothPrinter[]>
}

export const DEFAULT_ZPL_TCP_PORT = 9100
const DEFAULT_TCP_TIMEOUT_MS = 5_000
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
  const mod = modules?.['E1LabelPrinter']
  if (mod !== null && typeof mod === 'object') {
    const candidate = mod as Partial<NativeLabelPrinterModule>
    if (
      typeof candidate.sendZplTcp === 'function' &&
      typeof candidate.sendZplBluetooth === 'function' &&
      typeof candidate.listPairedBluetoothPrinters === 'function'
    ) {
      return candidate as NativeLabelPrinterModule
    }
  }
  return undefined
}

const HOST_RE = /^[A-Za-z0-9._:-]+$/
const BT_MAC_RE = /^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$/

function validateTcpSettings(settings: LabelPrinterSettings): string | undefined {
  const host = settings.host?.trim() ?? ''
  if (host === '' || !HOST_RE.test(host)) {
    return 'Enter a valid printer IP address or hostname.'
  }
  const port = settings.port ?? DEFAULT_ZPL_TCP_PORT
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return 'Enter a TCP port between 1 and 65535 (typically 9100).'
  }
  return undefined
}

function validateBluetoothSettings(settings: LabelPrinterSettings): string | undefined {
  const mac = settings.bluetoothAddress?.trim() ?? ''
  if (mac === '' || !BT_MAC_RE.test(mac)) {
    return 'Select a paired Bluetooth printer or enter a valid MAC address (AA:BB:CC:DD:EE:FF).'
  }
  return undefined
}

/** Validates ZPL thermal printer settings and returns an operator-friendly error if incomplete. */
export function validatePrinterSettings(settings: LabelPrinterSettings): string | undefined {
  return settings.transport === 'tcp'
    ? validateTcpSettings(settings)
    : validateBluetoothSettings(settings)
}

export function formatPrinterSummary(settings: LabelPrinterSettings | undefined): string {
  if (settings === undefined) {
    return 'Not set'
  }
  if (settings.transport === 'tcp') {
    const host = settings.host?.trim() ?? ''
    const port = settings.port ?? DEFAULT_ZPL_TCP_PORT
    return host ? `${host}:${port}` : 'Not set'
  }
  return settings.printerName?.trim() || settings.bluetoothAddress?.trim() || 'Bluetooth'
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

function isPairedBluetoothPrinter(item: unknown): item is PairedBluetoothPrinter {
  if (item === null || typeof item !== 'object') {
    return false
  }
  const rec = item as { readonly address?: unknown; readonly name?: unknown }
  return (
    typeof rec.address === 'string' && rec.address.trim() !== '' && typeof rec.name === 'string'
  )
}

/** Queries Android paired Bluetooth Classic devices via `E1LabelPrinterModule`. */
export async function listPairedBluetoothPrinters(
  nativeModule?: NativeLabelPrinterModule,
): Promise<readonly PairedBluetoothPrinter[]> {
  const mod = readNativePrinterModule(nativeModule)
  if (mod === undefined) {
    return []
  }
  const rows: unknown = await mod.listPairedBluetoothPrinters()
  return Array.isArray(rows) ? rows.filter(isPairedBluetoothPrinter) : []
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
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TCP_TIMEOUT_MS
  return {
    async printZpl(request): Promise<void> {
      const settings = getSettings()
      if (settings === undefined) {
        throw new Error(
          'No thermal label printer configured. Open Printer Setup from the launcher to connect a TCP or Bluetooth printer.',
        )
      }
      const err = validatePrinterSettings(settings)
      if (err !== undefined) {
        throw new Error(err)
      }
      const mod = readNativePrinterModule(options?.nativeModule)
      if (mod === undefined) {
        throw new Error(
          'Native E1LabelPrinter module is unavailable on this runtime. Build the Android native binary via expo prebuild or EAS.',
        )
      }
      if (settings.transport === 'tcp') {
        await mod.sendZplTcp(
          settings.host?.trim() ?? '',
          settings.port ?? DEFAULT_ZPL_TCP_PORT,
          request.zpl,
          timeoutMs,
        )
        return
      }
      await mod.sendZplBluetooth(settings.bluetoothAddress?.trim() ?? '', request.zpl)
    },
  }
}
