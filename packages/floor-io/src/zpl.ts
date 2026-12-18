// Pure Zebra ZPL label rendering with injection sanitization for plant and warehouse printers.

/**
 * Maximum number of label copies permitted per print request.
 * @public
 */
export const MAX_LABEL_COPIES: number = 50

/**
 * Rendered ZPL label job submitted to a `LabelPrinterDriver`.
 * @public
 */
export interface LabelPrintRequest {
  readonly label: string
  readonly zpl: string
  readonly copies: number
  readonly endpoint?: string | undefined
}

/**
 * Outcome reported by a `LabelPrinterDriver` after handing a label job to the printer.
 * `acknowledged` is true only when the printer itself confirmed the job; a transport-only
 * socket flush must resolve with `{ acknowledged: false }`. A malformed receipt leaves the outcome unconfirmed.
 * @public
 */
export interface LabelPrintReceipt {
  readonly acknowledged: boolean
  readonly detail?: string | undefined
}

const LABEL_PRINT_NOT_SENT_ERROR_BRAND = Symbol.for('@tamesystems/floor-io/LabelPrintNotSentError')

/**
 * Thrown by a `LabelPrinterDriver` when a label job definitively failed before reaching the
 * printer (for example a native bridge reported both `sent: false` and `acknowledged: false`).
 * @public
 */
export class LabelPrintNotSentError extends Error {
  readonly dispatch = 'not-sent' as const

  constructor(message: string = 'Label print failed before reaching the printer.') {
    super(message)
    this.name = 'LabelPrintNotSentError'
    Object.defineProperty(this, LABEL_PRINT_NOT_SENT_ERROR_BRAND, {
      value: true,
      enumerable: false,
      configurable: false,
      writable: false,
    })
  }
}

/**
 * Cross-copy safe type guard for `LabelPrintNotSentError`.
 * @public
 */
export function isLabelPrintNotSentError(value: unknown): value is LabelPrintNotSentError {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Readonly<Record<symbol, unknown>>)[LABEL_PRINT_NOT_SENT_ERROR_BRAND] === true
  )
}

/**
 * Pluggable Zebra ZPL printer port (Bluetooth, TCP raw 9100, or USB).
 * @public
 */
export interface LabelPrinterDriver {
  readonly printZpl: (request: LabelPrintRequest) => Promise<LabelPrintReceipt>
}

/**
 * Resolves a template token path (for example `item.sku` or `lot`) to an unsanitized value.
 * @public
 */
export type ZplValueResolver = (path: string) => unknown

const FORBIDDEN_SEGMENTS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

function formatPrimitiveValue(value: unknown): string {
  if (value === undefined || value === null) {
    return ''
  }
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return JSON.stringify(value) ?? ''
}

function readOwnPath(source: unknown, path: string): unknown {
  let current: unknown = source
  for (const segment of path.split('.')) {
    if (FORBIDDEN_SEGMENTS.has(segment) || current === null || current === undefined) {
      return undefined
    }
    if (Array.isArray(current)) {
      const index = Number(segment)
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return undefined
      }
      current = current[index]
    } else if (typeof current === 'object') {
      const record = current as Record<string, unknown>
      if (!Object.hasOwn(record, segment)) {
        return undefined
      }
      current = record[segment]
    } else {
      return undefined
    }
  }
  return current
}

/**
 * Strips ZPL command control prefixes (`^`, `~`) and control characters from dynamic values so
 * scanned barcodes or item descriptions cannot inject raw printer commands.
 * @public
 */
export function sanitizeZplValue(raw: unknown): string {
  return formatPrimitiveValue(raw)
    .replaceAll(/[\r\n\t]+/g, ' ')
    .replaceAll('^', '')
    .replaceAll('~', '')
    .trim()
}

/**
 * Clamps requested label copies into safe warehouse print bounds (`1` through `50`).
 * @public
 */
export function clampLabelCopies(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(num) || num < 1) {
    return 1
  }
  return Math.min(MAX_LABEL_COPIES, Math.floor(num))
}

/**
 * Renders a ZPL label template by substituting `{{path}}` placeholders using a value resolver
 * function or plain record lookup, sanitizing every substituted value, and injecting `^PQ<copies>`
 * before `^XZ` when `copies > 1` and `^PQ` is not already present.
 * @public
 */
export function renderZplLabel(
  template: string,
  values: ZplValueResolver | Readonly<Record<string, unknown>>,
  copies: number = 1,
): string {
  const safeCopies = clampLabelCopies(copies)
  const resolveToken: ZplValueResolver =
    typeof values === 'function' ? values : (path: string): unknown => readOwnPath(values, path)
  const interpolated = template.replaceAll(
    /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g,
    (_match: string, tok: string): string => sanitizeZplValue(resolveToken(tok)),
  )
  if (safeCopies > 1 && !interpolated.includes('^PQ') && interpolated.includes('^XZ')) {
    return interpolated.replace('^XZ', `^PQ${safeCopies}\n^XZ`)
  }
  return interpolated
}
