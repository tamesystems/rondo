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
  readonly bluetoothIdentifierKind?: 'mac' | 'accessory' | undefined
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

/**
 * Parsed Zebra Link-OS Host Status (`~HS`) acknowledgement verdict.
 * @alpha
 */
export interface ZebraHostStatusVerdict {
  readonly acknowledged: boolean
  readonly fault?: string | undefined
}

const STX_CHAR = String.fromCharCode(2)
const ETX_CHAR = String.fromCharCode(3)

function extractZebraHsFrames(raw: string): string[][] {
  const frames: string[][] = []
  let cursor = 0
  while (cursor < raw.length) {
    const start = raw.indexOf(STX_CHAR, cursor)
    if (start < 0) {
      break
    }
    const end = raw.indexOf(ETX_CHAR, start + 1)
    if (end < 0) {
      break
    }
    const body = raw.slice(start + 1, end).trim()
    if (body !== '') {
      frames.push(body.split(',').map((part) => part.trim()))
    }
    cursor = end + 1
  }
  return frames
}

function collectZebraHsFaults(line1: readonly string[], line2: readonly string[]): string[] {
  const checks: readonly (readonly [boolean, string])[] = [
    [line1[1] === '1', 'paper out'],
    [line1[2] === '1', 'paused'],
    [line1[5] === '1', 'receive buffer full'],
    [line2[2] === '1', 'printhead open'],
    [line2[3] === '1', 'ribbon out'],
  ]
  return checks.filter(([failed]) => failed).map(([, label]) => label)
}

/**
 * Parses a Zebra Link-OS `~HS` Host Status Return (3 STX/ETX-delimited CSV frames) to determine
 * whether the printer positively acknowledged readiness without paper-out, pause, head-up,
 * ribbon-out, or buffer-full faults. Returns `acknowledged: false` on incomplete or faulted frames.
 * @alpha
 */
export function parseZebraHostStatusReply(raw: string): ZebraHostStatusVerdict {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { acknowledged: false, fault: 'No Zebra host status (~HS) reply received.' }
  }
  const frames = extractZebraHsFrames(raw)
  if (frames.length < 2) {
    return { acknowledged: false, fault: 'Incomplete Zebra host status (~HS) reply.' }
  }
  const line1 = frames[0] ?? []
  const line2 = frames[1] ?? []
  if (line1.length < 6 || line2.length < 4) {
    return { acknowledged: false, fault: 'Malformed Zebra host status (~HS) fields.' }
  }
  const faults = collectZebraHsFaults(line1, line2)
  return faults.length > 0
    ? { acknowledged: false, fault: `Zebra printer reported fault: ${faults.join(', ')}.` }
    : { acknowledged: true }
}

const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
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

type PrinterDestination =
  | { transport: 'tcp'; host: string; port: number }
  | { transport: 'bluetooth'; address: string }

function isIpv4(host: string): boolean {
  const octets = host.split('.')
  return (
    octets.length === 4 &&
    octets.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)
  )
}

function isIpv6(host: string): boolean {
  if (host.includes('.')) {
    const tail = host.lastIndexOf(':') + 1
    if (!isIpv4(host.slice(tail))) {
      return false
    }
    // An embedded IPv4 address occupies the final two groups.
    host = host.slice(0, tail) + '0:0'
  }
  const halves = host.split('::')
  const groups = halves.flatMap((half) => (half === '' ? [] : half.split(':')))
  return (
    groups.every((part) => /^[a-f0-9]{1,4}$/i.test(part)) &&
    (halves.length === 1 ? groups.length === 8 : halves.length === 2 && groups.length < 8)
  )
}

function parseHost(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const host = value.trim()
  if (host.startsWith('[') && host.endsWith(']')) {
    const literal = host.slice(1, -1)
    return isIpv6(literal) ? literal : undefined
  }
  if (host.includes(':')) {
    return isIpv6(host) ? host : undefined
  }
  if (/^[\d.]+$/.test(host)) {
    return isIpv4(host) ? host : undefined
  }
  const name = host.endsWith('.') ? host.slice(0, -1) : host
  return name.length <= 253 && name.split('.').every((part) => DNS_LABEL_RE.test(part))
    ? host
    : undefined
}

type BluetoothIdentifierKind = NonNullable<
  NativeLabelPrinterDriverOptions['bluetoothIdentifierKind']
>

function validAddress(address: unknown, kind: BluetoothIdentifierKind): address is string {
  return (
    typeof address === 'string' &&
    (kind === 'accessory' ? address.trim() !== '' : BT_MAC_RE.test(address.trim()))
  )
}

const ADDRESS_ERRORS = {
  accessory: 'Select a connected Bluetooth printer or enter its accessory identifier.',
  mac: 'Select a paired Bluetooth printer or enter a valid MAC address (AA:BB:CC:DD:EE:FF).',
}

function parseDestination(
  settings: LabelPrinterSettings,
  kind: BluetoothIdentifierKind = 'mac',
): PrinterDestination | string {
  if (settings?.transport === 'tcp') {
    const host = parseHost(settings.host)
    if (host === undefined) {
      return 'Enter a valid printer IP address or hostname.'
    }
    const { port = DEFAULT_ZPL_TCP_PORT } = settings
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return 'Enter a TCP port between 1 and 65535 (typically 9100).'
    }
    return { transport: 'tcp', host, port }
  }
  if (settings?.transport === 'bluetooth') {
    const address = settings.bluetoothAddress
    if (!validAddress(address, kind)) {
      return ADDRESS_ERRORS[kind]
    }
    return { transport: 'bluetooth', address: address.trim() }
  }
  return 'Select a TCP or Bluetooth printer.'
}

function parseEndpoint(
  endpoint: string,
  kind: BluetoothIdentifierKind,
): PrinterDestination | string {
  let settings: LabelPrinterSettings | undefined
  if (typeof endpoint === 'string' && !/\s/.test(endpoint)) {
    if (endpoint.startsWith('bt://')) {
      settings = { transport: 'bluetooth', bluetoothAddress: endpoint.slice(5) }
    } else {
      const tcp = /^tcp:\/\/(\[[\da-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::(\d+))?$/.exec(endpoint)
      if (tcp) {
        settings = {
          transport: 'tcp',
          host: tcp[1],
          port: tcp[2] === undefined ? undefined : Number(tcp[2]),
        }
      }
    }
  }
  if (settings !== undefined) {
    const destination = parseDestination(settings, kind)
    if (typeof destination !== 'string') {
      return destination
    }
  }
  return `Invalid printer endpoint "${endpoint}". Enter a TCP or Bluetooth printer endpoint.`
}

/**
 * Validates TCP or Bluetooth ZPL thermal printer settings and returns an operator-friendly error
 * message when incomplete or invalid.
 * @alpha
 */
export function validatePrinterSettings(
  settings: LabelPrinterSettings,
  kind: 'mac' | 'accessory' = 'mac',
): string | undefined {
  const destination = parseDestination(settings, kind)
  return typeof destination === 'string' ? destination : undefined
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
    const destination = parseDestination(settings)
    if (typeof destination === 'string' || destination.transport !== 'tcp') {
      return 'Not set'
    }
    const { host, port } = destination
    return `${host.includes(':') ? `[${host}]` : host}:${port}`
  }
  if (settings.transport !== 'bluetooth') {
    return 'Not set'
  }
  const { printerName, bluetoothAddress } = settings
  return (
    (typeof printerName === 'string' && printerName.trim()) ||
    (typeof bluetoothAddress === 'string' && bluetoothAddress.trim()) ||
    'Bluetooth'
  )
}

function isPairedBluetoothPrinter(
  item: unknown,
  kind: BluetoothIdentifierKind,
): item is PairedBluetoothPrinter {
  if (item === null || typeof item !== 'object') {
    return false
  }
  const rec = item as { readonly address?: unknown; readonly name?: unknown }
  return validAddress(rec.address, kind) && typeof rec.name === 'string'
}

/**
 * Lists paired Bluetooth Classic thermal printers via a `NativeLabelPrinterModule`, returning an
 * empty array safely when the native module is absent.
 * @alpha
 */
export async function listPairedBluetoothPrinters(
  nativeModule?: NativeLabelPrinterModule,
  kind: 'mac' | 'accessory' = 'mac',
): Promise<readonly PairedBluetoothPrinter[]> {
  if (nativeModule === undefined) {
    return []
  }
  const rows: unknown = await nativeModule.listPairedBluetoothPrinters()
  return Array.isArray(rows)
    ? rows.filter((item: unknown) => isPairedBluetoothPrinter(item, kind))
    : []
}

const UNCERTAIN_MESSAGE = 'The printer bridge could not confirm whether the label was sent.'

function readNativeEvidence(result: NativeLabelPrinterSendResult): NativeLabelPrinterSendResult {
  if (
    result !== null &&
    typeof result === 'object' &&
    !Array.isArray(result) &&
    (Object.getPrototypeOf(result) === Object.prototype ||
      Object.getPrototypeOf(result) === null) &&
    Object.hasOwn(result, 'sent') &&
    Object.hasOwn(result, 'acknowledged')
  ) {
    const { sent, acknowledged } = result
    if (typeof acknowledged === 'boolean' && (sent === true || (sent === false && !acknowledged))) {
      return { sent, acknowledged }
    }
  }
  throw new Error(UNCERTAIN_MESSAGE)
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
  const { timeoutMs = DEFAULT_ZPL_TCP_TIMEOUT_MS, bluetoothIdentifierKind = 'mac' } = options ?? {}
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    throw new RangeError('Printer timeout must be an integer between 1 and 120000 milliseconds.')
  }
  const unconfiguredMessage = options?.unconfiguredMessage ?? DEFAULT_UNCONFIGURED_MESSAGE
  const unavailableModuleMessage =
    options?.unavailableModuleMessage ?? DEFAULT_UNAVAILABLE_MODULE_MESSAGE

  function resolveDestination(endpoint: string | undefined): PrinterDestination | string {
    if (endpoint !== undefined) {
      return parseEndpoint(endpoint, bluetoothIdentifierKind)
    }
    const settings = getSettings()
    return settings === undefined
      ? unconfiguredMessage
      : parseDestination(settings, bluetoothIdentifierKind)
  }

  return {
    async printZpl(request: LabelPrintRequest): Promise<LabelPrintReceipt> {
      let send: () => Promise<NativeLabelPrinterSendResult>
      try {
        const { endpoint, zpl } = request
        const destination = resolveDestination(endpoint)
        if (typeof destination === 'string') {
          throw new Error(destination)
        }
        const mod = options?.nativeModule ?? options?.getNativeModule?.()
        if (!mod) {
          throw new Error(unavailableModuleMessage)
        }
        send =
          destination.transport === 'tcp'
            ? mod.sendZplTcp.bind(mod, destination.host, destination.port, zpl, timeoutMs)
            : mod.sendZplBluetooth.bind(mod, destination.address, zpl)
      } catch (cause) {
        throw new LabelPrintNotSentError(
          cause instanceof Error ? cause.message : 'Could not prepare the printer connection.',
        )
      }
      let result: NativeLabelPrinterSendResult
      try {
        result = readNativeEvidence(await send())
      } catch (cause) {
        throw new Error(UNCERTAIN_MESSAGE, { cause })
      }
      if (!result.sent) {
        throw new LabelPrintNotSentError(
          'Label print failed: the printer bridge reported the job was not sent.',
        )
      }
      return { acknowledged: result.acknowledged }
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
