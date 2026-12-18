import {
  clampLabelCopies,
  isLabelPrintNotSentError,
  LabelPrintNotSentError,
  prepareZplLabel as prepareFloorZplLabel,
  readZplPath,
  renderZplLabel as renderFloorZplLabel,
  sanitizeZplValue,
  type LabelPrinterDriver,
  type LabelPrintReceipt,
  type LabelPrintRequest,
} from '@tamesystems/floor-io/zpl'

import type { EvalContext } from './eval.ts'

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
    return readZplPath(ctx.state, token.slice('state.'.length))
  }
  if (token.startsWith('item.')) {
    return readZplPath(ctx.item, token.slice('item.'.length))
  }
  if (token.startsWith('user.')) {
    return readZplPath(ctx.user, token.slice('user.'.length))
  }
  return readZplPath(ctx.state, token)
}

/**
 * Renders a ZPL label template substituting `{{state.*}}`, `{{item.*}}`, and `{{user.*}}`
 * with ZPL-sanitized values, and injects `^PQ<copies>` when copies > 1 and not already present.
 */
export function renderZplLabel(template: string, ctx: EvalContext, copies = 1): string {
  return renderFloorZplLabel(template, (token) => resolveZplToken(token, ctx), copies)
}

export function prepareZplLabel(template: string, ctx: EvalContext, copies: unknown) {
  return prepareFloorZplLabel(template, (token) => resolveZplToken(token, ctx), copies)
}
