// ZPL thermal printer driver adapters (TCP :9100, Bluetooth SPP, and in-memory mock)
// implementing @tamesystems/floor-io/zpl's LabelPrinterDriver port.

import {
  LabelPrintNotSentError,
  type LabelPrinterDriver,
  type LabelPrintReceipt,
  type LabelPrintRequest,
} from '@tamesystems/floor-io/zpl'

/**
 * Supported native thermal label printer transports.
 * @alpha
 */
export type LabelPrinterTransport = 'tcp' | 'bluetooth'

/**
 * Persisted connection settings for a TCP raw-socket or Bluetooth SPP ZPL printer.
 * @alpha
 */
export interface LabelPrinterSettings {
  readonly transport: LabelPrinterTransport
  readonly host?: string | undefined
  readonly port?: number | undefined
  readonly bluetoothAddress?: string | undefined
  readonly printerName?: string | undefined
}

/**
 * Bluetooth Classic thermal printer reported by the native device pairing list.
 * @alpha
 */
export interface PairedBluetoothPrinter {
  readonly name: string
  readonly address: string
}

/**
 * Reply from a native label printer bridge after transmitting ZPL. `sent: false` fails the print;
 * `acknowledged: true` is reserved for a real printer acknowledgement (for example a Zebra
 * host-status reply).
 * @alpha
 */
export interface NativeLabelPrinterSendResult {
  readonly sent: boolean
  readonly acknowledged: boolean
}

/**
 * Native React Native module interface for transmitting raw ZPL over TCP or Bluetooth SPP.
 * @alpha
 */
export interface NativeLabelPrinterModule {
  sendZplTcp(
    host: string,
    port: number,
    zpl: string,
    timeoutMs: number,
  ): Promise<NativeLabelPrinterSendResult>
  sendZplBluetooth(macAddress: string, zpl: string): Promise<NativeLabelPrinterSendResult>
  listPairedBluetoothPrinters(): Promise<readonly PairedBluetoothPrinter[]>
}

/**
 * Options for configuring a native ZPL `LabelPrinterDriver`.
 * @alpha
 */
export interface NativeLabelPrinterDriverOptions {
  readonly nativeModule?: NativeLabelPrinterModule | undefined
  readonly getNativeModule?: (() => NativeLabelPrinterModule | undefined) | undefined
  readonly timeoutMs?: number | undefined
  readonly unconfiguredMessage?: string | undefined
  readonly unavailableModuleMessage?: string | undefined
}

/**
 * In-memory mock `LabelPrinterDriver` recording submitted ZPL jobs for simulators and tests.
 * @alpha
 */
export interface MockLabelPrinterDriver extends LabelPrinterDriver {
  readonly jobs: readonly LabelPrintRequest[]
  readonly clear: () => void
}

/**
 * Options for `createMockLabelPrinterDriver`.
 * @alpha
 */
export interface MockLabelPrinterDriverOptions {
  readonly onPrint?: ((request: LabelPrintRequest) => void | Promise<void>) | undefined
  /** When true, the mock reports a printer acknowledgement. Defaults to transport-only. */
  readonly acknowledged?: boolean | undefined
}

/**
 * Standard raw TCP socket port for Zebra ZPL printers.
 * @alpha
 */
export const DEFAULT_ZPL_TCP_PORT: number = 9100

/**
 * Default socket connect/write timeout in milliseconds for raw TCP ZPL delivery.
 * @alpha
 */
export const DEFAULT_ZPL_TCP_TIMEOUT_MS: number = 5_000

/**
 * ERP-agnostic 4x2 ZPL diagnostic test label.
 * @alpha
 */
export const DEFAULT_TEST_LABEL_ZPL: string = [
  '^XA',
  '^FO36,32^A0N,34,34^FDFloor Native Label Test^FS',
  '^FO36,80^A0N,24,24^FDZPL Printer Connected^FS',
  '^FO36,120^BY2^BCN,60,Y,N,N^FDFNTEST01^FS',
  '^PQ1',
  '^XZ',
].join('\n')

const HOST_RE = /^[A-Za-z0-9._:-]+$/
const BT_MAC_RE = /^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$/

const DEFAULT_UNCONFIGURED_MESSAGE =
  'No thermal label printer configured. Configure a TCP or Bluetooth printer before printing.'

const DEFAULT_UNAVAILABLE_MODULE_MESSAGE =
  'Native label printer module is unavailable on this runtime.'

/**
 * Structural guard that validates a React Native `NativeModules` entry as a
 * `NativeLabelPrinterModule`.
 * @alpha
 */
export function resolveNativeLabelPrinterModule(
  candidate: unknown,
): NativeLabelPrinterModule | undefined {
  if (candidate === null || typeof candidate !== 'object') {
    return undefined
  }
  const mod = candidate as Partial<NativeLabelPrinterModule>
  if (
    typeof mod.sendZplTcp === 'function' &&
    typeof mod.sendZplBluetooth === 'function' &&
    typeof mod.listPairedBluetoothPrinters === 'function'
  ) {
    return mod as NativeLabelPrinterModule
  }
  return undefined
}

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

/**
 * Validates TCP or Bluetooth ZPL thermal printer settings and returns an operator-friendly error
 * message when incomplete or invalid.
 * @alpha
 */
export function validatePrinterSettings(settings: LabelPrinterSettings): string | undefined {
  return settings.transport === 'tcp'
    ? validateTcpSettings(settings)
    : validateBluetoothSettings(settings)
}

/**
 * Formats a concise human-readable printer connection summary for settings rows and status badges.
 * @alpha
 */
export function formatPrinterSummary(settings: LabelPrinterSettings | undefined): string {
  if (settings === undefined) {
    return 'Not set'
  }
  if (settings.transport === 'tcp') {
    const host = settings.host?.trim() ?? ''
    const port = settings.port ?? DEFAULT_ZPL_TCP_PORT
    return host !== '' ? `${host}:${port}` : 'Not set'
  }
  return settings.printerName?.trim() || settings.bluetoothAddress?.trim() || 'Bluetooth'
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

/**
 * Lists paired Bluetooth Classic thermal printers via a `NativeLabelPrinterModule`, returning an
 * empty array safely when the native module is absent.
 * @alpha
 */
export async function listPairedBluetoothPrinters(
  nativeModule?: NativeLabelPrinterModule,
): Promise<readonly PairedBluetoothPrinter[]> {
  if (nativeModule === undefined) {
    return []
  }
  const rows: unknown = await nativeModule.listPairedBluetoothPrinters()
  return Array.isArray(rows) ? rows.filter(isPairedBluetoothPrinter) : []
}

async function dispatchZplJob(
  mod: NativeLabelPrinterModule,
  settings: LabelPrinterSettings,
  zpl: string,
  timeoutMs: number,
): Promise<NativeLabelPrinterSendResult> {
  if (settings.transport === 'tcp') {
    return await mod.sendZplTcp(
      settings.host?.trim() ?? '',
      settings.port ?? DEFAULT_ZPL_TCP_PORT,
      zpl,
      timeoutMs,
    )
  }
  return await mod.sendZplBluetooth(settings.bluetoothAddress?.trim() ?? '', zpl)
}

function receiptFromNativeResult(result: NativeLabelPrinterSendResult): LabelPrintReceipt {
  if (result !== null && typeof result === 'object' && !Array.isArray(result)) {
    const { sent, acknowledged } = result
    if (sent === true && typeof acknowledged === 'boolean') {
      return { acknowledged }
    }
    if (sent === false && acknowledged === false) {
      throw new LabelPrintNotSentError(
        'Label print failed: the printer bridge reported the job was not sent.',
      )
    }
  }
  throw new Error('The printer bridge could not confirm whether the label was sent.')
}

/**
 * Creates a `LabelPrinterDriver` routing ZPL output to either a raw TCP (`:9100`) network printer
 * or a paired Bluetooth SPP thermal printer (such as Zebra ZQ521 / ZD621).
 * @alpha
 */
export function createNativeLabelPrinterDriver(
  getSettings: () => LabelPrinterSettings | undefined,
  options?: NativeLabelPrinterDriverOptions,
): LabelPrinterDriver {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_ZPL_TCP_TIMEOUT_MS
  const unconfiguredMessage = options?.unconfiguredMessage ?? DEFAULT_UNCONFIGURED_MESSAGE
  const unavailableModuleMessage =
    options?.unavailableModuleMessage ?? DEFAULT_UNAVAILABLE_MODULE_MESSAGE

  return {
    async printZpl(request: LabelPrintRequest): Promise<LabelPrintReceipt> {
      const settings = getSettings()
      if (settings === undefined) {
        throw new Error(unconfiguredMessage)
      }
      const validationError = validatePrinterSettings(settings)
      if (validationError !== undefined) {
        throw new Error(validationError)
      }
      const mod = options?.nativeModule ?? options?.getNativeModule?.()
      if (mod === undefined) {
        throw new Error(unavailableModuleMessage)
      }
      const result = await dispatchZplJob(mod, settings, request.zpl, timeoutMs)
      return receiptFromNativeResult(result)
    },
  }
}

/**
 * Creates an in-memory mock `LabelPrinterDriver` for simulators, previews, and deterministic tests.
 * @alpha
 */
export function createMockLabelPrinterDriver(
  options?: MockLabelPrinterDriverOptions,
): MockLabelPrinterDriver {
  const recorded: LabelPrintRequest[] = []
  return {
    get jobs(): readonly LabelPrintRequest[] {
      return recorded
    },
    clear(): void {
      recorded.length = 0
    },
    async printZpl(request: LabelPrintRequest): Promise<LabelPrintReceipt> {
      recorded.push(request)
      if (options?.onPrint !== undefined) {
        await options.onPrint(request)
      }
      return { acknowledged: options?.acknowledged === true }
    },
  }
}
