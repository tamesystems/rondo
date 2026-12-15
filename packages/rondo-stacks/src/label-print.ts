import {
  clampLabelCopies,
  isLabelPrintNotSentError,
  LabelPrintNotSentError,
  renderZplLabel as renderFloorZplLabel,
  sanitizeZplValue,
  type LabelPrinterDriver,
  type LabelPrintReceipt,
  type LabelPrintRequest,
} from '@tamesystems/floor-io/zpl'

import { readPath, type EvalContext } from './eval.ts'

// Zebra ZPL label rendering with injection sanitization for plant & warehouse printers
// (Bluetooth / TCP raw socket 9100 via pluggable `LabelPrinterDriver`).
// Pure ZPL sanitization, copy clamping, and template rendering live in `@tamesystems/floor-io/zpl`.

export {
  clampLabelCopies,
  isLabelPrintNotSentError,
  LabelPrintNotSentError,
  sanitizeZplValue,
  type LabelPrinterDriver,
  type LabelPrintReceipt,
  type LabelPrintRequest,
}

function resolveZplToken(token: string, ctx: EvalContext): unknown {
  if (token.startsWith('state.')) {
    return readPath(ctx.state, token.slice('state.'.length))
  }
  if (token.startsWith('item.')) {
    return readPath(ctx.item, token.slice('item.'.length))
  }
  if (token.startsWith('user.')) {
    return readPath(ctx.user, token.slice('user.'.length))
  }
  return readPath(ctx.state, token)
}

/**
 * Renders a ZPL label template substituting `{{state.*}}`, `{{item.*}}`, and `{{user.*}}`
 * with ZPL-sanitized values, and injects `^PQ<copies>` when copies > 1 and not already present.
 */
export function renderZplLabel(template: string, ctx: EvalContext, copies = 1): string {
  return renderFloorZplLabel(template, (token) => resolveZplToken(token, ctx), copies)
}
