import { webLink } from '@tamesystems/rondo-ui/links'

import { evaluatePredicate, formatDisplayValue, readPath, type EvalContext } from './eval.ts'
import type {
  FormFieldSpec,
  MetricItemSpec,
  SelectOptionSpec,
  StackBlock,
  TableColumnSpec,
  TableRowRuleSpec,
} from './spec.ts'
import { computeMetricValue, isNumericFormat } from './table-utils.ts'

// Pure, framework-agnostic Block ViewModels & canonical UI-state key namespace (`@tamesystems/rondo-stacks/core`).
// Shared verbatim across Remix 3 Web (`StackRenderer`), Ignition Perspective HMI, and React Native (`NativeStackRenderer`).

/** Canonical namespace for transient per-block UI keys stored inside StackSession state. */
export const uiStateKey = {
  udc: (sy: string, rt: string): string =>
    `__udc_${sy.trim().toUpperCase()}_${rt.trim().toUpperCase()}`,
  scanClass: (fieldId: string): string => `__scan_class_${fieldId}`,
  watchlist: (metricId: string): string => `__wl_${metricId}`,
  widget: (metricId: string): string => `__wgt_${metricId}`,
  tableSearch: (blockId: string): string => `__search_${blockId}`,
  tableFilter: (blockId: string): string => `__filter_${blockId}`,
  tableQbe: (blockId: string): string => `__qbe_${blockId}`,
  tableQbeOpen: (blockId: string): string => `__qbe_open_${blockId}`,
  tableSort: (blockId: string): string => `__sort_${blockId}`,
  tablePage: (blockId: string): string => `__page_${blockId}`,
  tableSelected: (blockId: string): string => `__selected_${blockId}`,
  tableCollapsedGroups: (blockId: string): string => `__collapsed_groups_${blockId}`,
  tablePrefs: (blockId: string): string => `__table_prefs_${blockId}`,
  tableViewOpen: (blockId: string): string => `__table_view_open_${blockId}`,
  tablePasteMsg: (blockId: string): string => `__paste_msg_${blockId}`,
  tableFillCol: (blockId: string): string => `__fillcol_${blockId}`,
  tableFillVal: (blockId: string): string => `__fillval_${blockId}`,
  tableFillOpen: (blockId: string): string => `__fill_open_${blockId}`,
  savedQueries: (formId: string): string => `__saved_queries_${formId}`,
  uploadMeta: (blockId: string): string => `__upload_${blockId}`,
  attachments: (blockId: string): string => `__attachments_${blockId}`,
  attachmentsDraft: (blockId: string): string => `__attachments_draft_${blockId}`,
} as const

export type WatchlistStatus = 'normal' | 'warning' | 'critical'

export interface AttachmentLinkItem {
  readonly name: string
  readonly url?: string | undefined
  readonly sequence?: number | undefined
  readonly type?: string | undefined
}

export interface HandheldCardFields {
  readonly titleCol: TableColumnSpec | undefined
  readonly subtitleCol: TableColumnSpec | undefined
  readonly badgeCol: TableColumnSpec | undefined
  readonly metricCol: TableColumnSpec | undefined
  readonly detailCols: readonly TableColumnSpec[]
}

/** Normalizes any unknown array value into plain row records (filtering primitives/nulls). */
export function toRowRecords(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.filter(
    (entry): entry is Record<string, unknown> =>
      typeof entry === 'object' && entry !== null && !Array.isArray(entry),
  )
}

/** Resolves hydrated live JDE UDC (`F0005`) dropdown options when present. */
export function resolveUdcSelectOptions(
  field: FormFieldSpec,
  ctx: EvalContext,
): readonly SelectOptionSpec[] | undefined {
  if (!field.udc || field.udc.sy.trim() === '' || field.udc.rt.trim() === '') {
    return undefined
  }
  const raw = readPath(ctx.state, uiStateKey.udc(field.udc.sy, field.udc.rt))
  if (!Array.isArray(raw) || raw.length === 0) {
    return undefined
  }
  return raw as readonly SelectOptionSpec[]
}

/** Resolves dynamic dropdown options from a state array specified by `field.optionsSource`. */
export function resolveDynamicSelectOptions(
  source: NonNullable<FormFieldSpec['optionsSource']>,
  ctx: EvalContext,
): readonly SelectOptionSpec[] | undefined {
  if (source.rowsPath.trim() === '' || source.valueKey.trim() === '') {
    return undefined
  }
  const records = toRowRecords(readPath(ctx.state, source.rowsPath))
  const seen = new Set<string>()
  const dynamic: SelectOptionSpec[] = []
  for (const row of records) {
    const value = formatDisplayValue(readPath(row, source.valueKey)).trim()
    if (value === '' || seen.has(value)) {
      continue
    }
    seen.add(value)
    const labelRaw = source.labelKey
      ? formatDisplayValue(readPath(row, source.labelKey)).trim()
      : ''
    dynamic.push({ value, label: labelRaw !== '' ? labelRaw : value })
  }
  return dynamic.length > 0 ? dynamic : undefined
}

/** Resolves effective dropdown options: live UDC -> dynamic state rows -> static spec options. */
export function resolveSelectOptions(
  field: FormFieldSpec,
  ctx: EvalContext,
): readonly SelectOptionSpec[] {
  const udcOpts = resolveUdcSelectOptions(field, ctx)
  if (udcOpts !== undefined) {
    return udcOpts
  }
  if (field.optionsSource !== undefined) {
    const dynamic = resolveDynamicSelectOptions(field.optionsSource, ctx)
    if (dynamic !== undefined) {
      return dynamic
    }
  }
  return field.options ?? []
}

/** Maps lookup query rows into deduplicated `{ value, label }` select options. */
export function mapRowsToLookupOptions(
  rows: readonly Readonly<Record<string, unknown>>[],
  valueKey: string | undefined,
  labelKey: string | undefined,
): SelectOptionSpec[] {
  const seen = new Set<string>()
  const result: SelectOptionSpec[] = []
  for (const row of rows) {
    const keys = Object.keys(row)
    const vKey = valueKey && valueKey.trim() !== '' ? valueKey : keys[0]
    if (!vKey) {
      continue
    }
    const val = formatDisplayValue(readPath(row, vKey)).trim()
    if (val === '' || seen.has(val)) {
      continue
    }
    seen.add(val)
    const lKey = labelKey && labelKey.trim() !== '' ? labelKey : keys[1]
    const lbl = lKey ? formatDisplayValue(readPath(row, lKey)).trim() : ''
    result.push({
      value: val,
      label: lbl !== '' && lbl !== val ? `${val} — ${lbl}` : val,
    })
  }
  return result
}

/** Clamps a quantity stepper adjustment with floating-point rounding safety (`0` is preserved). */
export function clampQuantityValue(
  current: number,
  delta: number,
  min?: number,
  max?: number,
): number {
  let next = Math.round((current + delta) * 1_000_000) / 1_000_000
  if (min !== undefined && next < min) {
    next = min
  }
  if (max !== undefined && next > max) {
    next = max
  }
  return next
}

/** Resolves the dynamic or static unit of measure for a `quantity` field. */
export function resolveQuantityUnit(field: FormFieldSpec, ctx: EvalContext): string {
  const dynamicUnit = field.unitKey ? formatDisplayValue(readPath(ctx.state, field.unitKey)) : ''
  return dynamicUnit.trim() || field.unit?.trim() || ''
}

/** Reads hydrated live Watchlist or Widget metric overrides when present in session state. */
export function readLiveMetricOverride(
  item: MetricItemSpec,
  ctx: EvalContext,
): { readonly value: number; readonly status?: WatchlistStatus | undefined } | undefined {
  if (item.watchlistId) {
    const wl = readPath(ctx.state, uiStateKey.watchlist(item.id)) as
      | { readonly count?: number; readonly status?: WatchlistStatus }
      | undefined
    if (wl && typeof wl.count === 'number') {
      return { value: wl.count, status: wl.status }
    }
  }
  if (item.widgetId) {
    const wgt = readPath(ctx.state, uiStateKey.widget(item.id))
    if (typeof wgt === 'number') {
      return { value: wgt }
    }
  }
  return undefined
}

/** Evaluates a Watchlist / KPI metric threshold status (`normal` | `warning` | `critical`). */
export function evaluateWatchlistStatus(item: MetricItemSpec, value: number): WatchlistStatus {
  const below = item.thresholdDirection === 'below'
  if (item.criticalThreshold !== undefined) {
    const hit = below ? value <= item.criticalThreshold : value >= item.criticalThreshold
    if (hit) {
      return 'critical'
    }
  }
  if (item.warningThreshold !== undefined) {
    const hit = below ? value <= item.warningThreshold : value >= item.warningThreshold
    if (hit) {
      return 'warning'
    }
  }
  return 'normal'
}

/** Computes a metric card's value (preferring live Watchlist/Widget override, else aggregating rows). */
export function computeMetricDisplayValue(
  item: MetricItemSpec,
  ctx: EvalContext,
  isEditor: boolean,
): number {
  const liveOverride = readLiveMetricOverride(item, ctx)
  if (liveOverride !== undefined) {
    return liveOverride.value
  }
  const rawRows = toRowRecords(readPath(ctx.state, item.rowsPath))
  if (rawRows.length === 0 && isEditor) {
    return item.aggregate === 'count' ? 3 : 26520.5
  }
  const predicate = item.where
  const liveRows =
    predicate !== undefined
      ? rawRows.filter((row) => evaluatePredicate(predicate, { ...ctx, item: row }))
      : rawRows
  return computeMetricValue(liveRows, item.aggregate, item.fieldKey, item.formula)
}

/** Evaluates conditional formatting rules (`rowRules`) for a single table row. */
export function matchTableRowRule(
  rules: readonly TableRowRuleSpec[] | undefined,
  rowCtx: EvalContext,
): TableRowRuleSpec | undefined {
  if (rules === undefined || rules.length === 0) {
    return undefined
  }
  return rules.find((rule) => evaluatePredicate(rule.when, rowCtx))
}

/** Parses Media Object (`F00165`) / attachment orchestration payloads into safe note + links. */
export function selectAttachmentsViewModel(
  block: Extract<StackBlock, { kind: 'attachments' }>,
  loaded: unknown,
): { readonly noteText: string; readonly items: readonly AttachmentLinkItem[] } {
  const noteKey = block.textKey?.trim() || 'text'
  const rawText = typeof loaded === 'string' ? loaded : readPath(loaded, noteKey)
  const noteText = typeof rawText === 'string' ? rawText.trim() : ''
  const rawList =
    block.itemsPath && block.itemsPath.trim() !== ''
      ? readPath(loaded, block.itemsPath)
      : readPath(loaded, 'attachments')
  const nameKey = block.nameKey?.trim() || 'name'
  const urlKey = block.urlKey?.trim() || 'url'
  const items: AttachmentLinkItem[] = toRowRecords(rawList)
    .map((row) => {
      const name = formatDisplayValue(readPath(row, nameKey)).trim()
      const rawUrl = formatDisplayValue(readPath(row, urlKey)).trim()
      const safeUrl = rawUrl !== '' ? webLink(rawUrl) : undefined
      const rawSeq = readPath(row, 'sequence')
      const sequence = typeof rawSeq === 'number' && Number.isFinite(rawSeq) ? rawSeq : undefined
      const rawType = readPath(row, 'type')
      const type = typeof rawType === 'string' && rawType.trim() !== '' ? rawType.trim() : undefined
      return {
        name: name || safeUrl || 'Attachment',
        ...(safeUrl !== undefined ? { url: safeUrl } : {}),
        ...(sequence !== undefined ? { sequence } : {}),
        ...(type !== undefined ? { type } : {}),
      }
    })
    .filter((entry) => entry.name !== '')
  return { noteText, items }
}

function pickCardColumn(
  byKey: ReadonlyMap<string, TableColumnSpec>,
  explicitKey: string | undefined,
  fallback: () => TableColumnSpec | undefined,
): TableColumnSpec | undefined {
  if (explicitKey !== undefined && explicitKey !== '') {
    const found = byKey.get(explicitKey)
    if (found !== undefined) {
      return found
    }
  }
  return fallback()
}

/** Selects title, subtitle, badge, metric, and detail columns for handheld/tablet record cards. */
export function resolveHandheldCardFields(
  block: Extract<StackBlock, { kind: 'table' }>,
  visibleColumns: readonly TableColumnSpec[],
): HandheldCardFields {
  const tpl = block.mobileCardTemplate
  const byKey = new Map(visibleColumns.map((col) => [col.key, col]))
  const titleCol = pickCardColumn(byKey, tpl?.titleKey, () => visibleColumns[0])
  const remaining = visibleColumns.filter((col) => col.key !== titleCol?.key)
  const badgeCol = pickCardColumn(byKey, tpl?.badgeKey, () =>
    remaining.find((col) => col.toneMap !== undefined),
  )
  const metricCol = pickCardColumn(byKey, tpl?.metricKey, () =>
    remaining.find((col) => col.key !== badgeCol?.key && isNumericFormat(col.format)),
  )
  const subtitleCol = pickCardColumn(byKey, tpl?.subtitleKey, () =>
    remaining.find((col) => col.key !== badgeCol?.key && col.key !== metricCol?.key),
  )
  const excluded = new Set([badgeCol?.key, metricCol?.key, subtitleCol?.key])
  const detailCols =
    tpl?.detailKeys !== undefined
      ? tpl.detailKeys.map((k) => byKey.get(k)).filter((c): c is TableColumnSpec => c !== undefined)
      : remaining.filter((col) => !excluded.has(col.key))
  return { titleCol, subtitleCol, badgeCol, metricCol, detailCols }
}
