import { webLink } from '@tamesystems/rondo-ui/links'

import {
  evaluateApprovalDecision,
  type ApprovalSlaStatus,
  type EvaluatedApprovalDecision,
} from './approvals.ts'
import { getBlockChildLists } from './block-descriptors.ts'
import {
  evaluateExpr,
  evaluatePredicate,
  formatDisplayValue,
  readPath,
  type EvalContext,
} from './eval.ts'
import type { JdeLocalePreferences } from './i18n.ts'
import type { TableViewPrefs } from './saved-queries.ts'
import type {
  ActionButtonSpec,
  ApprovalPolicySpec,
  FormFieldSpec,
  MetricItemSpec,
  SelectOptionSpec,
  StackAction,
  StackBlock,
  TableColumnSpec,
  TableGroupAggregateSpec,
  TableRowRuleSpec,
  TabsPaneSpec,
} from './spec.ts'
import { addressRawTableRows, type AddressedRow, type RowAddress } from './table-row-model.ts'
import {
  computeMetricValue,
  filterRowsByQbe,
  formatCellValue,
  groupTableRows,
  isNumericFormat,
  resolveColumnValue,
  searchTableRows,
  sortTableRows,
  type TableRowGroup,
  type TableSortState,
} from './table-utils.ts'
import { aggregate, parseDecimalNumber } from './values.ts'

// Pure, framework-agnostic Block ViewModels & canonical UI-state key namespace (`@tamesystems/rondo-stacks/core`).
// Shared verbatim across Remix 3 Web (`StackRenderer`), Ignition Perspective HMI, and React Native (`NativeStackRenderer`).

/** Canonical namespace for transient per-block UI keys stored inside StackSession state. */
export const uiStateKey = {
  udc: (sy: string, rt: string): string =>
    `__udc_${sy.trim().toUpperCase()}_${rt.trim().toUpperCase()}`,
  udcError: (sy: string, rt: string): string =>
    `__udc_err_${sy.trim().toUpperCase()}_${rt.trim().toUpperCase()}`,
  scanClass: (fieldId: string): string => `__scan_class_${fieldId}`,
  watchlist: (metricId: string): string => `__wl_${metricId}`,
  watchlistError: (metricId: string): string => `__wl_err_${metricId}`,
  widget: (metricId: string): string => `__wgt_${metricId}`,
  widgetError: (metricId: string): string => `__wgt_err_${metricId}`,
  tableSearch: (blockId: string): string => `__search_${blockId}`,
  tableFilter: (blockId: string): string => `__filter_${blockId}`,
  tableQbe: (blockId: string): string => `__qbe_${blockId}`,
  tableQbeOpen: (blockId: string): string => `__qbe_open_${blockId}`,
  tableSort: (blockId: string): string => `__sort_${blockId}`,
  tablePage: (blockId: string): string => `__page_${blockId}`,
  tableSelected: (blockId: string): string => `__selected_${blockId}`,
  tableActiveRow: (blockId: string): string => `__active_row_${blockId}`,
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

export type TableViewStatus = 'ready' | 'loading' | 'error' | 'filteredEmpty' | 'empty'

export interface TableStatusViewModel {
  readonly status: TableViewStatus
  readonly refreshing: boolean
  readonly emptyMessage: string
}

export const ATTACHMENT_LOAD_FAILURE_HEADLINE = 'Could not load attachments'

export const RAW_RESPONSE_UNAVAILABLE_MESSAGE = 'Raw response unavailable.'

export interface RawResponseViewModel {
  readonly status: 'ready' | 'unavailable'
  readonly text: string
}

function formatRawResponse(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    return raw
  }
  try {
    return JSON.stringify(raw, null, 2)
  } catch {
    return undefined
  }
}

/** Resolves a `rawResponse` block's formatted reply, or its unavailable message when unreadable. */
export function resolveRawResponseViewModel(
  block: Extract<StackBlock, { kind: 'rawResponse' }>,
  ctx: EvalContext,
): RawResponseViewModel {
  const raw = readPath(ctx.state, block.valuePath)
  if (raw === undefined) {
    return { status: 'unavailable', text: RAW_RESPONSE_UNAVAILABLE_MESSAGE }
  }
  const text = formatRawResponse(raw)
  if (text === undefined) {
    return { status: 'unavailable', text: RAW_RESPONSE_UNAVAILABLE_MESSAGE }
  }
  return { status: 'ready', text }
}

/** True when the active notice reports a failed attachment load, even with an unknown JDE outcome. */
export function isAttachmentLoadErrorNotice(
  notice: { readonly headline: string } | undefined,
): boolean {
  return notice?.headline === ATTACHMENT_LOAD_FAILURE_HEADLINE
}

export type AttachmentsViewStatus = 'ready' | 'loading' | 'error' | 'unloaded' | 'empty'

export interface AttachmentsStatusViewModel {
  readonly status: AttachmentsViewStatus
  readonly refreshing: boolean
  readonly noteText: string
  readonly items: readonly AttachmentLinkItem[]
  readonly emptyMessage: string
  readonly actionLabel: 'Load attachments' | 'Refresh'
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

/** Reads a UDC hydration diagnostic error recorded for a UDC-backed field, if any. */
export function resolveUdcError(field: FormFieldSpec, ctx: EvalContext): string | undefined {
  if (!field.udc || field.udc.sy.trim() === '' || field.udc.rt.trim() === '') {
    return undefined
  }
  const raw = readPath(ctx.state, uiStateKey.udcError(field.udc.sy, field.udc.rt))
  return typeof raw === 'string' && raw.trim() !== '' ? raw : undefined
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

/** Reads a Watchlist or Widget hydration diagnostic error recorded for a live metric, if any. */
export function readLiveMetricError(item: MetricItemSpec, ctx: EvalContext): string | undefined {
  if (item.watchlistId) {
    const raw = readPath(ctx.state, uiStateKey.watchlistError(item.id))
    if (typeof raw === 'string' && raw.trim() !== '') {
      return raw
    }
  }
  if (item.widgetId) {
    const raw = readPath(ctx.state, uiStateKey.widgetError(item.id))
    if (typeof raw === 'string' && raw.trim() !== '') {
      return raw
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

function resolveRawAttachmentList(
  block: Extract<StackBlock, { kind: 'attachments' }>,
  loaded: unknown,
): unknown {
  if (block.itemsPath && block.itemsPath.trim() !== '') {
    return readPath(loaded, block.itemsPath)
  }
  const primary = readPath(loaded, 'attachments')
  return Array.isArray(primary) ? primary : readPath(loaded, 'items')
}

function firstDefinedPath(
  row: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): unknown {
  for (const key of keys) {
    const val = readPath(row, key)
    if (val !== undefined) {
      return val
    }
  }
  return undefined
}

function normalizeAttachmentLinkItem(
  row: Readonly<Record<string, unknown>>,
  nameKey: string,
  urlKey: string,
): AttachmentLinkItem {
  const name = formatDisplayValue(firstDefinedPath(row, [nameKey, 'itemName', 'fileName'])).trim()
  const rawUrl = formatDisplayValue(readPath(row, urlKey)).trim()
  const safeUrl = rawUrl !== '' ? webLink(rawUrl) : undefined
  const rawSeq = readPath(row, 'sequence')
  const sequence = typeof rawSeq === 'number' && Number.isFinite(rawSeq) ? rawSeq : undefined
  const rawType = firstDefinedPath(row, ['type', 'itemType', 'moType'])
  const type = typeof rawType === 'string' && rawType.trim() !== '' ? rawType.trim() : undefined
  return {
    name: name || safeUrl || 'Attachment',
    ...(safeUrl !== undefined ? { url: safeUrl } : {}),
    ...(sequence !== undefined ? { sequence } : {}),
    ...(type !== undefined ? { type } : {}),
  }
}

/** Parses Media Object (`F00165`) / attachment orchestration payloads into safe note + links. */
export function selectAttachmentsViewModel(
  block: Extract<StackBlock, { kind: 'attachments' }>,
  loaded: unknown,
): { readonly noteText: string; readonly items: readonly AttachmentLinkItem[] } {
  const noteKey = block.textKey?.trim() || 'text'
  const rawText = typeof loaded === 'string' ? loaded : readPath(loaded, noteKey)
  const noteText = typeof rawText === 'string' ? rawText.trim() : ''
  const rawList = resolveRawAttachmentList(block, loaded)
  const nameKey = block.nameKey?.trim() || 'name'
  const urlKey = block.urlKey?.trim() || 'url'
  const items = toRowRecords(rawList)
    .map((row) => normalizeAttachmentLinkItem(row, nameKey, urlKey))
    .filter((entry) => entry.name !== '')
  return { noteText, items }
}

/**
 * Resolves table loading, load-error, filtered-empty, empty, and ready-while-refreshing status.
 * Shared across Web, Ignition HMI, and React Native so load errors are never masked as empty results.
 */
export function resolveTableStatusViewModel(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly totalRowCount: number
  readonly visibleRowCount: number
  readonly searchQuery?: string | undefined
  readonly busy?: boolean | undefined
  readonly hasLoadError?: boolean | undefined
}): TableStatusViewModel {
  const refreshing = options.busy === true
  if (options.visibleRowCount > 0) {
    return { status: 'ready', refreshing, emptyMessage: '' }
  }
  if (options.totalRowCount > 0) {
    const trimmed = options.searchQuery?.trim() ?? ''
    const emptyMessage =
      trimmed !== ''
        ? `No rows match "${trimmed}".`
        : (options.block.emptyMessage ?? 'No rows to display.')
    return { status: 'filteredEmpty', refreshing, emptyMessage }
  }
  if (options.hasLoadError === true) {
    return {
      status: 'error',
      refreshing: false,
      emptyMessage: 'Not loaded',
    }
  }
  if (refreshing) {
    return { status: 'loading', refreshing: true, emptyMessage: 'Loading data…' }
  }
  return {
    status: 'empty',
    refreshing: false,
    emptyMessage: options.block.emptyMessage ?? 'No rows to display.',
  }
}

/**
 * Resolves attachment loading, load-error, unloaded, loaded-empty, and ready status across
 * Web, Ignition HMI, and React Native.
 */
export function resolveAttachmentsStatusViewModel(options: {
  readonly block: Extract<StackBlock, { kind: 'attachments' }>
  readonly loaded: unknown
  readonly busy?: boolean | undefined
  readonly hasLoadError?: boolean | undefined
  readonly promptLoadMessage?: string | undefined
}): AttachmentsStatusViewModel {
  const { block, loaded, busy, hasLoadError, promptLoadMessage } = options
  const { noteText, items } = selectAttachmentsViewModel(block, loaded)
  const refreshing = busy === true
  const actionLabel = loaded === undefined ? 'Load attachments' : 'Refresh'
  if (noteText !== '' || items.length > 0) {
    return { status: 'ready', refreshing, noteText, items, emptyMessage: '', actionLabel }
  }
  if (hasLoadError === true) {
    return {
      status: 'error',
      refreshing: false,
      noteText,
      items,
      emptyMessage: 'Couldn’t load attachments — check the error banner above.',
      actionLabel,
    }
  }
  if (loaded === undefined) {
    return {
      status: refreshing ? 'loading' : 'unloaded',
      refreshing,
      noteText,
      items,
      emptyMessage: refreshing
        ? 'Loading attachments…'
        : (block.emptyMessage ??
          promptLoadMessage ??
          'Click Load attachments to view notes and files from JD Edwards.'),
      actionLabel,
    }
  }
  const customMessage = block.emptyMessage
  const emptyMessage =
    customMessage !== undefined && !/\bselect\b/i.test(customMessage)
      ? customMessage
      : 'No notes or attachments found for this record.'
  return { status: 'empty', refreshing, noteText, items, emptyMessage, actionLabel }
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

/**
 * Formats a table column value with per-row `currencyKey` resolution, `decimalShift`,
 * and JDE locale preferences. Shared identically across Desktop Table, Web Handheld Cards,
 * Ignition HMI, and React Native renderers.
 */
export function formatTableColumnValue(
  row: Readonly<Record<string, unknown>>,
  col: TableColumnSpec | undefined,
  localePrefs?: JdeLocalePreferences,
): string {
  if (col === undefined) {
    return ''
  }
  const rowCurrency =
    col.currencyKey !== undefined ? formatDisplayValue(readPath(row, col.currencyKey)).trim() : ''
  const currencyCode = rowCurrency !== '' ? rowCurrency : col.currencyCode
  return formatCellValue(resolveColumnValue(row, col), col.format, {
    decimalShift: col.decimalShift,
    currencyCode,
    localePrefs,
  })
}

/** Resolves the canonical state key for a table's active filter (honoring `filterStateKey`). */
export function resolveTableFilterStateKey(block: Extract<StackBlock, { kind: 'table' }>): string {
  const custom = block.filterStateKey?.trim()
  return custom !== undefined && custom !== '' ? custom : uiStateKey.tableFilter(block.id)
}

/** Resolves a stable row identity key combining the primary column value (when present) and index. */
export function resolveTableRowIdentityKey(
  block: Extract<StackBlock, { kind: 'table' }>,
  row: Readonly<Record<string, unknown>>,
  index: number,
): string {
  const primaryKey = block.mobileCardTemplate?.titleKey?.trim() || block.columns[0]?.key?.trim()
  if (primaryKey !== undefined && primaryKey !== '') {
    const val = formatDisplayValue(readPath(row, primaryKey)).trim()
    if (val !== '') {
      return `${block.id}:${val}:${index}`
    }
  }
  return `${block.id}:${index}`
}

export interface ActionAvailability {
  readonly visible: boolean
  readonly disabled: boolean
}

/** Evaluates visibility and disabled state for an `ActionButtonSpec` consistently across hosts. */
export function resolveActionAvailability(
  button: ActionButtonSpec,
  ctx: EvalContext,
  busy: boolean,
): ActionAvailability {
  const visible = button.visible === undefined || evaluatePredicate(button.visible, ctx)
  const disabled =
    busy || (button.disabled !== undefined && evaluatePredicate(button.disabled, ctx))
  return { visible, disabled }
}

export interface DecisionSlaBadgeViewModel {
  readonly visible: boolean
  readonly tone: 'danger' | 'warning' | 'success' | 'neutral'
  readonly label: string
}

export interface DecisionBarViewModel {
  readonly title: string
  readonly decision: EvaluatedApprovalDecision
  readonly tierLabel: string
  readonly escalationNote: string | undefined
  readonly slaBadge: DecisionSlaBadgeViewModel
  /** Explicit client-only SLA disclosure when SLA countdown is displayed (GC-10.3). */
  readonly slaAdvisoryNote?: string | undefined
  readonly reasonKey: string
  readonly reasonText: string
  readonly requireReason: boolean
  readonly missingRejectReason: boolean
  readonly rejectBinding: string
  readonly canApprove: boolean
  readonly canReject: boolean
  readonly approveActions: readonly StackAction[]
  readonly rejectActions: readonly StackAction[]
}

function resolveDecisionSlaTone(status: ApprovalSlaStatus): DecisionSlaBadgeViewModel['tone'] {
  if (status === 'breached') {
    return 'danger'
  }
  if (status === 'warning') {
    return 'warning'
  }
  if (status === 'ok') {
    return 'success'
  }
  return 'neutral'
}

function resolveDecisionSlaLabel(
  status: ApprovalSlaStatus,
  hoursRemaining: number | undefined,
): string {
  if (status === 'breached') {
    return 'SLA Breached'
  }
  if (hoursRemaining !== undefined) {
    return `${Math.max(0, Math.ceil(hoursRemaining))}h SLA left`
  }
  return 'SLA Active'
}

function buildDecisionActionSequence(
  policy: ApprovalPolicySpec,
  binding: string,
  inputs: ApprovalPolicySpec['approveInputs'],
  reasonKey: string,
  approvalDecision: 'approve' | 'reject',
): readonly StackAction[] {
  const callAction: StackAction = {
    type: 'callOrchestration',
    binding,
    inputs,
    approvalDecision,
    confirm: true,
    onSuccess: [{ type: 'setState', key: reasonKey, value: '' }],
  }
  const refresh = policy.refreshBeforeDecision
  if (refresh === undefined) {
    return [callAction]
  }
  return [
    {
      type: 'callOrchestration',
      binding: refresh.binding,
      inputs: refresh.inputs ?? {},
      targetStateKey: refresh.targetStateKey,
    },
    callAction,
  ]
}

function formatDecisionEscalationNote(
  decision: EvaluatedApprovalDecision,
  localePrefs: JdeLocalePreferences | undefined,
): string | undefined {
  if (decision.authorized) {
    return undefined
  }
  if (decision.blockedReason !== undefined) {
    return decision.blockedReason
  }
  if (decision.requiredTier === undefined) {
    return undefined
  }
  const role = decision.requiredTier.role ?? ''
  if (decision.hasAmount) {
    const formatted = formatCellValue(decision.amount, 'currency', { localePrefs })
    return `Role "${role}" is required to approve ${formatted}.`
  }
  return `Approval requires the "${role}" role (${decision.requiredTier.label}).`
}

function buildRejectActions(
  policy: ApprovalPolicySpec,
  rejectBinding: string,
  reasonKey: string,
): readonly StackAction[] {
  if (rejectBinding === '') {
    return []
  }
  return buildDecisionActionSequence(
    policy,
    rejectBinding,
    policy.rejectInputs ?? policy.approveInputs,
    reasonKey,
    'reject',
  )
}

function buildDecisionSlaBadge(
  block: Extract<StackBlock, { kind: 'decisionBar' }>,
  decision: EvaluatedApprovalDecision,
): DecisionSlaBadgeViewModel {
  return {
    visible: block.showSla !== false && decision.slaStatus !== 'none',
    tone: resolveDecisionSlaTone(decision.slaStatus),
    label: resolveDecisionSlaLabel(decision.slaStatus, decision.hoursRemaining),
  }
}

function resolveDecisionTierLabel(decision: EvaluatedApprovalDecision): string {
  const tier = decision.requiredTier
  if (tier === undefined) {
    return 'Default Tier'
  }
  if (tier.anyone === true) {
    return `${tier.label} (anyone)`
  }
  const role = typeof tier.role === 'string' ? tier.role.trim() : ''
  return role !== '' ? `${tier.label} (${role})` : tier.label
}

function resolveDecisionReasonState(
  blockId: string,
  policy: ApprovalPolicySpec,
  ctx: EvalContext,
): {
  readonly reasonKey: string
  readonly reasonText: string
  readonly requireReason: boolean
  readonly missingRejectReason: boolean
  readonly rejectBinding: string
} {
  const reasonKey = policy.reasonStateKey?.trim() || `__approval_reason_${blockId}`
  const reasonText = formatDisplayValue(readPath(ctx.state, reasonKey))
  const requireReason = policy.requireReasonOnReject !== false
  const rejectBinding = policy.rejectBinding?.trim() ?? ''
  return {
    reasonKey,
    reasonText,
    requireReason,
    missingRejectReason: requireReason && reasonText.trim() === '',
    rejectBinding,
  }
}

/**
 * Pure headless ViewModel for `decisionBar` blocks shared identically across Web, Ignition HMI,
 * and React Native renderers (locale currency formatting, SLA rounding/tone, and post-decision
 * justification reset).
 */
export function resolveDecisionBarViewModel(
  block: Extract<StackBlock, { kind: 'decisionBar' }>,
  policy: ApprovalPolicySpec,
  ctx: EvalContext,
  options?: {
    readonly disabled?: boolean | undefined
    readonly localePrefs?: JdeLocalePreferences | undefined
    readonly nowMs?: number | undefined
  },
): DecisionBarViewModel {
  const decision = evaluateApprovalDecision(policy, ctx, {
    submittedAtExpr: block.submittedAtExpr,
    nowMs: options?.nowMs,
  })
  const reason = resolveDecisionReasonState(block.id, policy, ctx)
  const canApprove = options?.disabled !== true && decision.authorized
  const canReject = canApprove && reason.rejectBinding !== '' && !reason.missingRejectReason
  const slaBadge = buildDecisionSlaBadge(block, decision)
  return {
    title: block.title ?? policy.label,
    decision,
    tierLabel: resolveDecisionTierLabel(decision),
    escalationNote: formatDecisionEscalationNote(decision, options?.localePrefs),
    slaBadge,
    ...(slaBadge.visible
      ? { slaAdvisoryNote: 'Advisory only — escalation is not enforced in this deployment.' }
      : {}),
    ...reason,
    canApprove,
    canReject,
    approveActions: buildDecisionActionSequence(
      policy,
      policy.approveBinding,
      policy.approveInputs,
      reason.reasonKey,
      'approve',
    ),
    rejectActions: buildRejectActions(policy, reason.rejectBinding, reason.reasonKey),
  }
}

export interface ActiveInteractionScope {
  readonly cardId: string
  readonly drawerCardId?: string | undefined
  readonly activeTabs: Readonly<Record<string, string>>
}

export interface ActiveHotkeyMatch {
  readonly button: ActionButtonSpec
  readonly form?: Extract<StackBlock, { kind: 'form' }> | undefined
}

function isBlockVisibleInScope(block: StackBlock, ctx: EvalContext): boolean {
  if ('visible' in block && block.visible !== undefined) {
    return evaluatePredicate(block.visible, ctx)
  }
  return true
}

function activeChildListsForBlock(
  block: StackBlock,
  activeTabs?: Readonly<Record<string, string>>,
): readonly (readonly StackBlock[])[] {
  const slots = getBlockChildLists(block)
  if (slots.length === 0) {
    return []
  }
  const activeKey = activeTabs?.[block.id]
  if (activeKey !== undefined) {
    const matched = slots.find((slot) => slot.slot === activeKey)
    if (matched !== undefined) {
      return [matched.blocks]
    }
  }
  if (block.kind === 'tabs') {
    const first = slots[0]
    return first !== undefined ? [first.blocks] : []
  }
  return slots.map((slot) => slot.blocks)
}

export interface TabsOptionViewModel {
  readonly key: string
  readonly label: string
  readonly count?: number | undefined
}

export interface TabsBlockViewModel {
  readonly activeKey: string
  readonly activePane: TabsPaneSpec | undefined
  readonly options: readonly TabsOptionViewModel[]
}

/**
 * Pure ViewModel for in-card `tabs` container blocks shared by Web and Native renderers.
 * Evaluates live `countExpr` badges and resolves active pane without triggering card lifecycle resets.
 */
export function resolveTabsBlockViewModel(
  block: Extract<StackBlock, { kind: 'tabs' }>,
  ctx: EvalContext,
  sessionActiveKey?: string,
): TabsBlockViewModel {
  const stateKeyVal =
    block.stateKey !== undefined && block.stateKey.trim() !== ''
      ? formatDisplayValue(readPath(ctx.state, block.stateKey)).trim()
      : ''
  const candidate = sessionActiveKey ?? (stateKeyVal !== '' ? stateKeyVal : undefined)
  const activePane =
    (candidate !== undefined ? block.tabs.find((pane) => pane.key === candidate) : undefined) ??
    block.tabs[0]
  const options: TabsOptionViewModel[] = block.tabs.map((pane) => {
    const count =
      pane.countExpr !== undefined
        ? parseDecimalNumber(evaluateExpr(pane.countExpr, ctx), { allowCurrencyAndCommas: true })
        : undefined
    return {
      key: pane.key,
      label: pane.label,
      ...(count !== undefined ? { count } : {}),
    }
  })
  return {
    activeKey: activePane?.key ?? '',
    activePane,
    options,
  }
}

function isFieldInteractive(field: FormFieldSpec, ctx: EvalContext): boolean {
  if (field.visible !== undefined && !evaluatePredicate(field.visible, ctx)) {
    return false
  }
  if (field.disabled !== undefined && evaluatePredicate(field.disabled, ctx)) {
    return false
  }
  return true
}

/**
 * Finds the first visible, enabled `scan` field in the currently active card/pane scope.
 * Prunes hidden containers, inactive tab panes, and hidden/disabled fields.
 */
export function findActiveScanField(
  blocks: readonly StackBlock[],
  ctx: EvalContext,
  activeTabs?: Readonly<Record<string, string>>,
): FormFieldSpec | undefined {
  for (const block of blocks) {
    if (!isBlockVisibleInScope(block, ctx)) {
      continue
    }
    if (block.kind === 'form') {
      const scanField = block.fields.find(
        (field) => field.kind === 'scan' && isFieldInteractive(field, ctx),
      )
      if (scanField !== undefined) {
        return scanField
      }
      continue
    }
    for (const childBlocks of activeChildListsForBlock(block, activeTabs)) {
      const nested = findActiveScanField(childBlocks, ctx, activeTabs)
      if (nested !== undefined) {
        return nested
      }
    }
  }
  return undefined
}

function isButtonInteractive(button: ActionButtonSpec, ctx: EvalContext): boolean {
  if (button.visible !== undefined && !evaluatePredicate(button.visible, ctx)) {
    return false
  }
  if (button.disabled !== undefined && evaluatePredicate(button.disabled, ctx)) {
    return false
  }
  return true
}

function findMatchingButton(
  buttons: readonly ActionButtonSpec[],
  normalizedKey: string,
  ctx: EvalContext,
): ActionButtonSpec | undefined {
  return buttons.find(
    (btn) => btn.hotkey?.trim().toUpperCase() === normalizedKey && isButtonInteractive(btn, ctx),
  )
}

/**
 * Finds the first visible, enabled action button matching `normalizedKey` in the active card/pane scope.
 */
export function findActiveHotkeyButton(
  blocks: readonly StackBlock[],
  normalizedKey: string,
  ctx: EvalContext,
  activeTabs?: Readonly<Record<string, string>>,
): ActiveHotkeyMatch | undefined {
  for (const block of blocks) {
    if (!isBlockVisibleInScope(block, ctx)) {
      continue
    }
    if (block.kind === 'actions') {
      const matched = findMatchingButton(block.buttons, normalizedKey, ctx)
      if (matched !== undefined) {
        return { button: matched }
      }
      continue
    }
    if (block.kind === 'form') {
      const matched = findMatchingButton(block.actions, normalizedKey, ctx)
      if (matched !== undefined) {
        return { button: matched, form: block }
      }
      continue
    }
    for (const childBlocks of activeChildListsForBlock(block, activeTabs)) {
      const nested = findActiveHotkeyButton(childBlocks, normalizedKey, ctx, activeTabs)
      if (nested !== undefined) {
        return nested
      }
    }
  }
  return undefined
}

export type TableFilterSelection =
  | { readonly kind: 'none' }
  | { readonly kind: 'blank' }
  | { readonly kind: 'value'; readonly value: string }

export interface TableFilterOption {
  readonly selection: TableFilterSelection
  readonly value: string
  readonly label: string
  readonly count: number
}

const FILTER_ALL_ENCODED = '__rondo_filter_all__'
const FILTER_BLANK_ENCODED = '__rondo_filter_blank__'
const FILTER_VALUE_PREFIX = 'v:'

/** Encodes a tagged `TableFilterSelection` into a collision-free UI option string. */
export function encodeTableFilterOption(selection: TableFilterSelection): string {
  if (selection.kind === 'none') {
    return FILTER_ALL_ENCODED
  }
  if (selection.kind === 'blank') {
    return FILTER_BLANK_ENCODED
  }
  return `${FILTER_VALUE_PREFIX}${selection.value}`
}

/** Decodes a UI option string produced by `encodeTableFilterOption` back into a `TableFilterSelection`. */
export function decodeTableFilterOption(encoded: string): TableFilterSelection {
  if (encoded === '' || encoded === FILTER_ALL_ENCODED) {
    return { kind: 'none' }
  }
  if (encoded === FILTER_BLANK_ENCODED) {
    return { kind: 'blank' }
  }
  if (encoded.startsWith(FILTER_VALUE_PREFIX)) {
    return { kind: 'value', value: encoded.slice(FILTER_VALUE_PREFIX.length) }
  }
  return { kind: 'value', value: encoded }
}

/** Parses persisted/session table filter state into a canonical tagged `TableFilterSelection`. */
export function parseTableFilterSelection(raw: unknown): TableFilterSelection {
  if (raw === undefined || raw === null || raw === '') {
    return { kind: 'none' }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>
    if (rec.kind === 'none') {
      return { kind: 'none' }
    }
    if (rec.kind === 'blank') {
      return { kind: 'blank' }
    }
    if (rec.kind === 'value' && typeof rec.value === 'string') {
      return { kind: 'value', value: rec.value }
    }
  }
  const text = formatDisplayValue(raw).trim()
  if (text === '') {
    return { kind: 'none' }
  }
  if (text === '(Blank)') {
    return { kind: 'blank' }
  }
  return { kind: 'value', value: text }
}

/** Serializes a `TableFilterSelection` for session state without colliding on literal `'all'` or `'(Blank)'`. */
export function serializeTableFilterState(selection: TableFilterSelection): unknown {
  if (selection.kind === 'none') {
    return ''
  }
  if (selection.kind === 'blank') {
    return { kind: 'blank' }
  }
  return selection.value === '(Blank)' ? { kind: 'value', value: selection.value } : selection.value
}

function filterRowsBySelection(
  allRows: readonly Readonly<Record<string, unknown>>[],
  filterField: string | undefined,
  selection: TableFilterSelection,
): readonly Readonly<Record<string, unknown>>[] {
  if (!filterField || selection.kind === 'none') {
    return allRows
  }
  if (selection.kind === 'blank') {
    return allRows.filter((row) => formatDisplayValue(readPath(row, filterField)).trim() === '')
  }
  const target = selection.value.trim()
  return allRows.filter((row) => formatDisplayValue(readPath(row, filterField)).trim() === target)
}

function buildTaggedFilterOptions(
  rows: readonly Readonly<Record<string, unknown>>[],
  filterField: string | undefined,
): readonly TableFilterOption[] {
  if (!filterField) {
    return []
  }
  const counts = new Map<string, number>()
  let blankCount = 0
  for (const row of rows) {
    const val = formatDisplayValue(readPath(row, filterField)).trim()
    if (val === '') {
      blankCount += 1
    } else {
      counts.set(val, (counts.get(val) ?? 0) + 1)
    }
  }
  const options: TableFilterOption[] = [
    {
      selection: { kind: 'none' },
      value: encodeTableFilterOption({ kind: 'none' }),
      label: 'All',
      count: rows.length,
    },
  ]
  for (const [val, count] of [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const selection: TableFilterSelection = { kind: 'value', value: val }
    options.push({
      selection,
      value: encodeTableFilterOption(selection),
      label: val,
      count,
    })
  }
  if (blankCount > 0) {
    const selection: TableFilterSelection = { kind: 'blank' }
    options.push({
      selection,
      value: encodeTableFilterOption(selection),
      label: '(Blank)',
      count: blankCount,
    })
  }
  return options
}

function readTableSortFromState(
  state: Readonly<Record<string, unknown>>,
  key: string,
): TableSortState | undefined {
  const raw = readPath(state, key)
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined
  }
  const candidate = raw as Record<string, unknown>
  if (typeof candidate.key === 'string' && (candidate.dir === 'asc' || candidate.dir === 'desc')) {
    return { key: candidate.key, dir: candidate.dir }
  }
  return undefined
}

function readQbeFiltersFromState(
  state: Readonly<Record<string, unknown>>,
  qbeKey: string,
): Readonly<Record<string, string>> {
  const raw = readPath(state, qbeKey)
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {}
  }
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') {
      out[k] = v
    }
  }
  return out
}

function resolveTableQbeView(
  block: Extract<StackBlock, { kind: 'table' }>,
  state: Readonly<Record<string, unknown>>,
  searchable: boolean,
  savedQbeOpen: boolean | undefined,
) {
  const qbeKey = uiStateKey.tableQbe(block.id)
  const qbeOpenKey = uiStateKey.tableQbeOpen(block.id)
  if (!searchable) {
    return { qbeKey, qbeOpenKey, qbeFilters: {}, activeQbeCount: 0, qbeOpen: false }
  }
  const qbeFilters = readQbeFiltersFromState(state, qbeKey)
  const activeQbeCount = Object.values(qbeFilters).filter((v) => v.trim() !== '').length
  const qbeOpenState = readPath(state, qbeOpenKey)
  let qbeOpen: boolean
  if (qbeOpenState !== undefined) {
    qbeOpen = qbeOpenState === true
  } else if (savedQbeOpen !== undefined) {
    qbeOpen = savedQbeOpen || activeQbeCount > 0
  } else {
    qbeOpen = block.qbeRow === true || activeQbeCount > 0
  }
  return { qbeKey, qbeOpenKey, qbeFilters, activeQbeCount, qbeOpen }
}

export interface ResolveTableViewOptions {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly state: Readonly<Record<string, unknown>>
  readonly allRows?: readonly Readonly<Record<string, unknown>>[] | undefined
  readonly prefs?: TableViewPrefs | undefined
  readonly isEditor?: boolean | undefined
  readonly localePrefs?: JdeLocalePreferences | undefined
}

export interface ResolvedTableView {
  readonly filterKey: string
  readonly searchKey: string
  readonly sortKey: string
  readonly qbeKey: string
  readonly qbeOpenKey: string
  readonly allRows: readonly Readonly<Record<string, unknown>>[]
  readonly rawRowCount: number
  readonly allAddressedRows: readonly AddressedRow[]
  readonly addressByRow: ReadonlyMap<Readonly<Record<string, unknown>>, RowAddress>
  readonly filterSelection: TableFilterSelection
  readonly activeFilterEncoded: string
  readonly filterOptions: readonly TableFilterOption[]
  readonly searchable: boolean
  readonly searchQuery: string
  readonly qbeFilters: Readonly<Record<string, string>>
  readonly activeQbeCount: number
  readonly qbeOpen: boolean
  readonly activeSort: TableSortState | undefined
  readonly rows: readonly Readonly<Record<string, unknown>>[]
  readonly addressedRows: readonly AddressedRow[]
  readonly groups: readonly TableRowGroup[] | undefined
}

function resolveActiveSort(
  block: Extract<StackBlock, { kind: 'table' }>,
  state: Readonly<Record<string, unknown>>,
  sortKey: string,
  prefs: TableViewPrefs | undefined,
  isEditor: boolean,
): TableSortState | undefined {
  if (isEditor || block.sortable === false) {
    return undefined
  }
  const stateSort = readPath(state, sortKey)
  return stateSort === undefined ? prefs?.sort : readTableSortFromState(state, sortKey)
}

function resolveTableGroups(
  block: Extract<StackBlock, { kind: 'table' }>,
  rows: readonly Readonly<Record<string, unknown>>[],
  prefs: TableViewPrefs | undefined,
  localePrefs: JdeLocalePreferences | undefined,
): readonly TableRowGroup[] | undefined {
  const groupByKey = prefs?.groupBy ?? block.groupBy
  if (groupByKey === undefined || groupByKey.trim() === '') {
    return undefined
  }
  return groupTableRows(rows, groupByKey, block.columns, localePrefs)
}

export interface ResolvedGroupAggregate {
  readonly label: string
  readonly value: number
  readonly formatted: string
}

/** Computes bound header aggregates for a grouped table/list section via canonical `aggregate()`. */
export function computeGroupHeaderAggregates(
  group: TableRowGroup,
  specs: readonly TableGroupAggregateSpec[] | undefined,
): readonly ResolvedGroupAggregate[] {
  if (specs === undefined || specs.length === 0) {
    return []
  }
  return specs.map((spec) => {
    const field = spec.field?.trim()
    const raw = aggregate(group.rows, spec.op, field ? (row) => row[field] : undefined)
    const value = raw ?? 0
    let formatted: string
    if (spec.format !== undefined) {
      formatted = formatCellValue(value, spec.format)
    } else if (Number.isInteger(value)) {
      formatted = String(value)
    } else {
      formatted = value.toFixed(2).replace(/\.?0+$/, '')
    }
    return { label: spec.label, value, formatted }
  })
}

/** Builds the `$item` context record passed to group-scoped action buttons on `groupBy` headers. */
export function buildGroupActionItem(
  group: TableRowGroup,
  groupByKey: string,
): Record<string, unknown> {
  const first = group.rows[0] ?? {}
  return {
    ...first,
    ...(groupByKey.trim() !== '' ? { [groupByKey.trim()]: group.key } : {}),
    groupKey: group.key,
    groupValue: group.label,
    count: group.rows.length,
    rows: group.rows,
  }
}

/**
 * Shared headless Table ViewModel unifying Web (`TableBlock`) and Native (`NativeStackBlocks`)
 * filtering, tagged filter selections, search defaults, QBE filters, sorting, and grouping.
 */
export function resolveTableView(options: ResolveTableViewOptions): ResolvedTableView {
  const { block, state, prefs, isEditor = false, localePrefs } = options
  const keyOf = (r: Readonly<Record<string, unknown>>, i: number) =>
    resolveTableRowIdentityKey(block, r, i)
  const rawSource = options.allRows ?? readPath(state, block.rowsPath)
  const rawRowCount = Array.isArray(rawSource) ? rawSource.length : 0
  const allAddressedRows = addressRawTableRows(rawSource, keyOf)
  const allRows = allAddressedRows.map((entry) => entry.row)
  const addressByRow = new Map(allAddressedRows.map((e) => [e.row, e]))
  const filterKey = resolveTableFilterStateKey(block)
  const searchKey = uiStateKey.tableSearch(block.id)
  const sortKey = uiStateKey.tableSort(block.id)
  const searchable = !isEditor && block.searchable !== false
  const filterSelection: TableFilterSelection = block.filterField
    ? parseTableFilterSelection(readPath(state, filterKey))
    : { kind: 'none' }
  const filterOptions = buildTaggedFilterOptions(allRows, block.filterField)
  const searchQuery = searchable ? formatDisplayValue(readPath(state, searchKey)) : ''
  const qbe = resolveTableQbeView(block, state, searchable, prefs?.qbeOpen)
  const activeSort = resolveActiveSort(block, state, sortKey, prefs, isEditor)

  const filtered = filterRowsBySelection(allRows, block.filterField, filterSelection)
  const qbeFiltered = filterRowsByQbe(filtered, block.columns, qbe.qbeFilters)
  const searched = searchTableRows(qbeFiltered, block.columns, searchQuery)
  const rows = sortTableRows(searched, activeSort, block.columns)
  const addressedRows = rows.map(
    (row, i) => addressByRow.get(row) ?? { sourceIndex: i, rowKey: keyOf(row, i), row },
  )
  const groups = isEditor ? undefined : resolveTableGroups(block, rows, prefs, localePrefs)

  return {
    filterKey,
    searchKey,
    sortKey,
    ...qbe,
    allRows,
    rawRowCount,
    allAddressedRows,
    addressByRow,
    filterSelection,
    activeFilterEncoded: encodeTableFilterOption(filterSelection),
    filterOptions,
    searchable,
    searchQuery,
    activeSort,
    rows,
    addressedRows,
    groups,
  }
}
