import type { RemixNode } from 'remix/component'

import { Button, card, StatusBadge, type Tone } from '@tamesystems/rondo-ui'

import { resolveHandheldCardFields, type HandheldCardFields } from '../block-viewmodels.ts'
import { evaluatePredicate, formatDisplayValue, type EvalContext } from '../eval.ts'
import type { JdeLocalePreferences } from '../i18n.ts'
import type { StackBlock, TableColumnSpec } from '../spec.ts'
import { formatCellValue, resolveColumnValue } from '../table-utils.ts'
import {
  handheldCardActions,
  handheldCardHead,
  handheldCardList,
  handheldCardMetric,
  handheldCardRight,
  handheldCardSub,
  handheldCardTitle,
  handheldCardTitleGroup,
  handheldDetailGrid,
  handheldDetailItem,
  handheldDetailLabel,
  handheldRowCard,
} from './block-styles.ts'
import { TONE_ICONS, tr, type BlockCallbacks } from './block-types.ts'

function renderHandheldCardActions(
  block: Extract<StackBlock, { kind: 'table' }>,
  row: Readonly<Record<string, unknown>>,
  rowCtx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const rowActions = block.rowActions ?? []
  const rowButtons = (block.rowButtons ?? []).filter(
    (btn) => btn.visible === undefined || evaluatePredicate(btn.visible, rowCtx),
  )
  if (rowActions.length === 0 && rowButtons.length === 0) {
    return null
  }
  const primaryDisabled =
    callbacks.busy ||
    (block.rowActionDisabled !== undefined && evaluatePredicate(block.rowActionDisabled, rowCtx))
  return (
    <div mix={handheldCardActions}>
      {rowActions.length > 0 ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={primaryDisabled}
          onPress={() => callbacks.onRunActions(rowActions, row)}
        >
          {block.rowActionLabel ?? 'Open'}
        </Button>
      ) : null}
      {rowButtons.map((btn) => (
        <Button
          key={btn.id}
          size="sm"
          variant={btn.variant ?? 'secondary'}
          disabled={
            callbacks.busy ||
            (btn.disabled !== undefined && evaluatePredicate(btn.disabled, rowCtx))
          }
          onPress={() => callbacks.onRunActions(btn.actions, row)}
        >
          {btn.label}
        </Button>
      ))}
    </div>
  )
}

function formatHandheldColumnText(
  row: Readonly<Record<string, unknown>>,
  col: TableColumnSpec | undefined,
  localePrefs?: JdeLocalePreferences,
): string {
  if (col === undefined) {
    return ''
  }
  return formatCellValue(resolveColumnValue(row, col), col.format, {
    decimalShift: col.decimalShift,
    currencyCode: col.currencyCode,
    localePrefs,
  })
}

function renderHandheldCardRow(
  block: Extract<StackBlock, { kind: 'table' }>,
  fields: HandheldCardFields,
  row: Readonly<Record<string, unknown>>,
  idx: number,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const rowCtx: EvalContext = { ...ctx, item: row }
  const titleText =
    fields.titleCol !== undefined
      ? formatDisplayValue(resolveColumnValue(row, fields.titleCol))
      : `Row ${idx + 1}`
  const subtitleText =
    fields.subtitleCol !== undefined
      ? formatDisplayValue(resolveColumnValue(row, fields.subtitleCol))
      : ''
  const badgeRaw =
    fields.badgeCol !== undefined
      ? formatDisplayValue(resolveColumnValue(row, fields.badgeCol))
      : ''
  const badgeTone: Tone = fields.badgeCol?.toneMap?.[badgeRaw] ?? 'neutral'
  const metricText = formatHandheldColumnText(row, fields.metricCol, callbacks.localePrefs)
  return (
    <div key={idx} mix={[card, handheldRowCard]}>
      <div mix={handheldCardHead}>
        <div mix={handheldCardTitleGroup}>
          <strong mix={handheldCardTitle}>{titleText || '—'}</strong>
          {subtitleText ? <span mix={handheldCardSub}>{subtitleText}</span> : null}
        </div>
        <div mix={handheldCardRight}>
          {metricText ? <strong mix={handheldCardMetric}>{metricText}</strong> : null}
          {badgeRaw ? (
            <StatusBadge tone={badgeTone} icon={TONE_ICONS[badgeTone]} label={badgeRaw} />
          ) : null}
        </div>
      </div>
      {fields.detailCols.length > 0 ? (
        <div mix={handheldDetailGrid}>
          {fields.detailCols.slice(0, 4).map((col) => (
            <span key={col.key} mix={handheldDetailItem}>
              <span mix={handheldDetailLabel}>
                {tr(callbacks, `column.${col.key}.label`, col.label)}:
              </span>{' '}
              {formatHandheldColumnText(row, col, callbacks.localePrefs) || '—'}
            </span>
          ))}
        </div>
      ) : null}
      {renderHandheldCardActions(block, row, rowCtx, callbacks)}
    </div>
  )
}

export function renderHandheldTableCards(
  block: Extract<StackBlock, { kind: 'table' }>,
  visibleColumns: readonly TableColumnSpec[],
  rows: readonly Readonly<Record<string, unknown>>[],
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const fields = resolveHandheldCardFields(block, visibleColumns)
  return (
    <div mix={handheldCardList}>
      {rows.map((row, idx) => renderHandheldCardRow(block, fields, row, idx, ctx, callbacks))}
    </div>
  )
}
