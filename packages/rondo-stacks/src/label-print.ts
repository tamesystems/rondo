import { formatDisplayValue, readPath, type EvalContext } from './eval.ts'

// Zebra ZPL label rendering with injection sanitization for plant & warehouse printers
// (Bluetooth / TCP raw socket 9100 via pluggable `LabelPrinterDriver`).

const MAX_LABEL_COPIES = 50

export interface LabelPrintRequest {
  readonly label: string
  readonly zpl: string
  readonly copies: number
  readonly endpoint?: string | undefined
}

export interface LabelPrinterDriver {
  readonly printZpl: (request: LabelPrintRequest) => Promise<void>
}

/**
 * Strips ZPL command control prefixes (`^`, `~`) and control chars from dynamic values
 * so scanned barcodes or JDE item descriptions cannot inject raw printer commands.
 */
export function sanitizeZplValue(raw: unknown): string {
  return formatDisplayValue(raw)
    .replaceAll(/[\r\n\t]+/g, ' ')
    .replaceAll('^', '')
    .replaceAll('~', '')
    .trim()
}

function resolveZplToken(token: string, ctx: EvalContext): string {
  if (token.startsWith('state.')) {
    return sanitizeZplValue(readPath(ctx.state, token.slice('state.'.length)))
  }
  if (token.startsWith('item.')) {
    return sanitizeZplValue(readPath(ctx.item, token.slice('item.'.length)))
  }
  if (token.startsWith('user.')) {
    return sanitizeZplValue(readPath(ctx.user, token.slice('user.'.length)))
  }
  return sanitizeZplValue(readPath(ctx.state, token))
}

/** Clamps label copies into safe warehouse print bounds (1..50). */
export function clampLabelCopies(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(num) || num < 1) {
    return 1
  }
  return Math.min(MAX_LABEL_COPIES, Math.floor(num))
}

/**
 * Renders a ZPL label template substituting `{{state.*}}`, `{{item.*}}`, and `{{user.*}}`
 * with ZPL-sanitized values, and injects `^PQ<copies>` when copies > 1 and not already present.
 */
export function renderZplLabel(template: string, ctx: EvalContext, copies = 1): string {
  const safeCopies = clampLabelCopies(copies)
  const interpolated = template.replaceAll(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, tok) =>
    resolveZplToken(String(tok), ctx),
  )
  if (safeCopies > 1 && !interpolated.includes('^PQ') && interpolated.includes('^XZ')) {
    return interpolated.replace('^XZ', `^PQ${safeCopies}\n^XZ`)
  }
  return interpolated
}
