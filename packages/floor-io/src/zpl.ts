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

function formatFieldValue(value: unknown, token: string): string | { readonly error: string } {
  if (value === undefined || value === null) {
    return ''
  }
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  const unsupported = { error: `Use a supported value for label field "${token}".` }
  try {
    const json = JSON.stringify(value, (_key, field: unknown) => {
      if (typeof field === 'symbol' || typeof field === 'function') {
        throw new Error('Unsupported label field')
      }
      return field
    })
    return json ?? unsupported
  } catch {
    return unsupported
  }
}

/**
 * Reads an own dot-separated label field, returning undefined for missing paths.
 * @public
 */
export function readZplPath(source: unknown, path: string): unknown {
  let current: unknown = source
  for (const segment of path.split('.')) {
    if (
      segment === '' ||
      FORBIDDEN_SEGMENTS.has(segment) ||
      current === null ||
      typeof current !== 'object' ||
      !Object.hasOwn(current, segment)
    ) {
      return undefined
    }
    if (
      Array.isArray(current) &&
      (!/^(0|[1-9]\d*)$/.test(segment) || Number(segment) >= current.length)
    ) {
      return undefined
    }
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

/**
 * Strips ZPL command control prefixes (`^`, `~`) and control characters from dynamic values so
 * scanned barcodes or item descriptions cannot inject raw printer commands.
 * @public
 */
export function sanitizeZplValue(raw: unknown): string {
  const text = formatFieldValue(raw, 'value')
  return typeof text === 'string' ? sanitizeFieldText(text) : ''
}

function sanitizeFieldText(value: string): string {
  return value
    .replaceAll(/[\r\n\t]+/g, ' ')
    .replaceAll(/[\p{Cc}^~]/gu, '')
    .trim()
}

/**
 * Clamps requested label copies into safe warehouse print bounds (`1` through `50`).
 * @public
 */
export function clampLabelCopies(raw: unknown): number {
  return parseLabelCopies(raw) ?? 1
}

function parseLabelCopies(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || typeof raw === 'boolean') {
    return 1
  }
  if (typeof raw !== 'number' && typeof raw !== 'string') {
    return undefined
  }
  const num = Number(raw)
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
  const job = prepareZplLabel(template, values, copies)
  if ('error' in job) {
    throw new RangeError(job.error)
  }
  return job.zpl
}

/**
 * Prepares the rendered bytes and effective quantity together, or returns a pre-dispatch error.
 * @public
 */
export function prepareZplLabel(
  template: string,
  values: ZplValueResolver | Readonly<Record<string, unknown>>,
  requestedCopies: unknown = 1,
): { readonly zpl: string; readonly copies: number } | { readonly error: string } {
  const requested = parseLabelCopies(requestedCopies)
  if (requested === undefined) {
    return { error: 'Use a number for the requested label copies.' }
  }
  const resolveToken =
    typeof values === 'function' ? values : (path: string) => readZplPath(values, path)
  let error: string | undefined
  const interpolated = template.replaceAll(
    /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g,
    (_match: string, token: string): string => {
      const text = formatFieldValue(resolveToken(token), token)
      if (typeof text !== 'string') {
        error = text.error
        return ''
      }
      return sanitizeFieldText(text)
    },
  )
  if (error !== undefined) {
    return { error }
  }
  // Check the assembled job: a token can complete the command or supply a custom hex marker.
  // Without ^FH, underscores in identifiers such as LOT_5E are literal.
  if (/\^FH/i.test(interpolated)) {
    return { error: 'Remove ^FH from the label template to print field data literally.' }
  }
  let copies = requested
  for (const quantity of interpolated.matchAll(/\^PQ(-?\d+)/g)) {
    copies = Number(quantity[1])
    if (copies < 1 || copies > MAX_LABEL_COPIES) {
      return { error: `Set the label template quantity to a number from 1 to ${MAX_LABEL_COPIES}.` }
    }
  }
  const zpl =
    copies > 1 && !interpolated.includes('^PQ')
      ? interpolated.replace('^XZ', `^PQ${copies}\n^XZ`)
      : interpolated
  return { copies, zpl }
}
