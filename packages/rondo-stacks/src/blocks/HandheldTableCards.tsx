import { on, type RemixNode } from 'remix/component'

import { Button, card, StatusBadge, type Tone } from '@tamesystems/rondo-ui'

import {
  formatTableColumnValue,
  resolveActionAvailability,
  resolveHandheldCardFields,
  type HandheldCardFields,
} from '../block-viewmodels.ts'
import type { AddressedRow } from '../table-row-model.ts'
import { evaluatePredicate, formatDisplayValue, type EvalContext } from '../eval.ts'
import type { JdeLocalePreferences } from '../i18n.ts'
import type { StackBlock, TableColumnSpec } from '../spec.ts'
import { resolveColumnValue } from '../table-utils.ts'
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

function runHandheldRowSelection(
  block: Extract<StackBlock, { kind: 'table' }>,
  row: Readonly<Record<string, unknown>>,
  callbacks: BlockCallbacks,
): void {
  if (block.selectStateKey) {
    callbacks.onSetState(block.selectStateKey, row)
  }
  const rowActions = block.rowActions ?? []
  if (rowActions.length > 0) {
    callbacks.onRunActions(rowActions, row)
  }
}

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
  const hasPrimary = rowActions.length > 0 || Boolean(block.selectStateKey)
  if (!hasPrimary && rowButtons.length === 0) {
    return null
  }
  const primaryDisabled =
    callbacks.busy ||
    (block.rowActionDisabled !== undefined && evaluatePredicate(block.rowActionDisabled, rowCtx))
  const primaryLabel = block.rowActionLabel ?? (rowActions.length > 0 ? 'Open' : 'Select')
  return (
    <div mix={handheldCardActions}>
      {hasPrimary ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={primaryDisabled}
          onPress={() => runHandheldRowSelection(block, row, callbacks)}
        >
          {primaryLabel}
        </Button>
      ) : null}
      {rowButtons.map((btn) => {
        const availability = resolveActionAvailability(btn, rowCtx, callbacks.busy)
        return (
          <Button
            key={btn.id}
            size="sm"
            variant={btn.variant ?? 'secondary'}
            disabled={availability.disabled}
            onPress={() => {
              if (block.selectStateKey) {
                callbacks.onSetState(block.selectStateKey, row)
              }
              callbacks.onRunActions(btn.actions, row)
            }}
          >
            {btn.label}
          </Button>
        )
      })}
    </div>
  )
}

function formatHandheldColumnText(
  row: Readonly<Record<string, unknown>>,
  col: TableColumnSpec | undefined,
  localePrefs?: JdeLocalePreferences,
): string {
  return formatTableColumnValue(row, col, localePrefs)
}

function readHandheldColText(
  row: Readonly<Record<string, unknown>>,
  col: TableColumnSpec | undefined,
  fallback = '',
): string {
  return col !== undefined ? formatDisplayValue(resolveColumnValue(row, col)).trim() : fallback
}

function handleHandheldCardClick(
  event: Event,
  block: Extract<StackBlock, { kind: 'table' }>,
  row: Readonly<Record<string, unknown>>,
  rowCtx: EvalContext,
  callbacks: BlockCallbacks,
): void {
  const disabled =
    callbacks.busy ||
    callbacks.inspectMode === true ||
    (block.rowActionDisabled !== undefined && evaluatePredicate(block.rowActionDisabled, rowCtx))
  if (!block.selectStateKey || (block.rowActions?.length ?? 0) > 0 || disabled) {
    return
  }
  if (!(event.target as HTMLElement | null)?.closest('button')) {
    runHandheldRowSelection(block, row, callbacks)
  }
}

function renderHandheldCardRow(
  block: Extract<StackBlock, { kind: 'table' }>,
  fields: HandheldCardFields,
  entry: AddressedRow,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const { row, sourceIndex: idx, rowKey } = entry
  const rowCtx: EvalContext = { ...ctx, item: row }
  const titleText = readHandheldColText(row, fields.titleCol, `Row ${idx + 1}`)
  const subtitleText = readHandheldColText(row, fields.subtitleCol)
  const badgeRaw = readHandheldColText(row, fields.badgeCol)
  const badgeTone: Tone = fields.badgeCol?.toneMap?.[badgeRaw] ?? 'neutral'
  const metricText = formatHandheldColumnText(row, fields.metricCol, callbacks.localePrefs)
  return (
    <div
      key={rowKey}
      mix={[
        card,
        handheldRowCard,
        on('click', (event) => handleHandheldCardClick(event, block, row, rowCtx, callbacks)),
      ]}
    >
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
  rows: readonly AddressedRow[],
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const fields = resolveHandheldCardFields(block, visibleColumns)
  return (
    <div mix={handheldCardList}>
      {rows.map((entry) => renderHandheldCardRow(block, fields, entry, ctx, callbacks))}
    </div>
  )
}
