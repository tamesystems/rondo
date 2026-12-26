import { isJdeUnsetDate, parseJdeDateIso } from '@tamesystems/rondo-host'

import { classifyTemplateToken, TEMPLATE_TOKEN_RE } from './binding-refs.ts'
import {
  evaluateExpr,
  evaluatePredicate,
  formatDisplayValue,
  readPath,
  type EvalContext,
} from './eval.ts'
import { validateValue } from './field-rules.ts'
import {
  formatLocalizedJdeDate,
  formatLocalizedJdeNumber,
  type JdeLocalePreferences,
} from './i18n.ts'
import type { ColumnFormat, ColumnFormulaSpec, MetricAggregate, TableColumnSpec } from './spec.ts'
import {
  aggregate,
  decimalAdd,
  decimalDiv,
  decimalMul,
  decimalSub,
  parseDecimalNumber,
} from './values.ts'

export type SortDirection = 'asc' | 'desc'

export interface TableSortState {
  readonly key: string
  readonly dir: SortDirection
}

function parseComparableNumber(text: string): number | undefined {
  return parseDecimalNumber(text, { allowCurrencyAndCommas: true })
}

function computeFormula(
  row: Readonly<Record<string, unknown>>,
  formula: ColumnFormulaSpec,
): number | undefined {
  const left = parseComparableNumber(formatDisplayValue(readPath(row, formula.leftKey)))
  const right = parseComparableNumber(formatDisplayValue(readPath(row, formula.rightKey)))
  if (left === undefined || right === undefined) {
    return undefined
  }
  switch (formula.op) {
    case 'add':
      return decimalAdd(left, right)
    case 'sub':
      return decimalSub(left, right)
    case 'mul':
      return decimalMul(left, right)
    case 'div':
      return decimalDiv(left, right)
  }
}

/** Resolves a table column's value, supporting flat keys, `{{token}}` templates, and binary math formulas. */
export function resolveColumnValue(
  row: Readonly<Record<string, unknown>>,
  column: TableColumnSpec,
): unknown {
  if (column.formula !== undefined) {
    return computeFormula(row, column.formula)
  }
  if (column.template !== undefined && column.template.trim() !== '') {
    return column.template.replaceAll(TEMPLATE_TOKEN_RE, (_, token: string) => {
      const ref = classifyTemplateToken(token)
      const path = ref.kind === 'item' ? ref.path : token
      return formatDisplayValue(readPath(row, path))
    })
  }
  return readPath(row, column.key)
}

/** Filters rows by case-insensitive substring match across all displayed table columns. */
export function searchTableRows(
  rows: readonly Readonly<Record<string, unknown>>[],
  columns: readonly TableColumnSpec[],
  query: string,
): readonly Readonly<Record<string, unknown>>[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') {
    return rows
  }
  return rows.filter((row) =>
    columns.some((col) =>
      formatDisplayValue(resolveColumnValue(row, col)).toLowerCase().includes(needle),
    ),
  )
}

const LEADING_ZERO_CODE_RE = /^0\d+$/

function isLeadingZeroCode(text: string): boolean {
  return LEADING_ZERO_CODE_RE.test(text)
}

/** Sorts rows by a column key using numeric ordering when both values are numbers (preserving lexical order for leading-zero text codes). */
export function sortTableRows(
  rows: readonly Readonly<Record<string, unknown>>[],
  sort: TableSortState | undefined,
  columns?: readonly TableColumnSpec[],
): readonly Readonly<Record<string, unknown>>[] {
  if (sort === undefined || sort.key === '') {
    return rows
  }
  const matchedColumn = columns?.find((col) => col.key === sort.key)
  const numericColumn = isNumericFormat(matchedColumn?.format)
  const readSortValue = (row: Readonly<Record<string, unknown>>): string =>
    formatDisplayValue(
      matchedColumn !== undefined
        ? resolveColumnValue(row, matchedColumn)
        : readPath(row, sort.key),
    ).trim()
  const factor = sort.dir === 'desc' ? -1 : 1
  return [...rows].sort((a, b) => {
    const aText = readSortValue(a)
    const bText = readSortValue(b)
    if (aText === '' && bText === '') {
      return 0
    }
    if (aText === '') {
      return 1
    }
    if (bText === '') {
      return -1
    }
    if (!numericColumn && (isLeadingZeroCode(aText) || isLeadingZeroCode(bText))) {
      return aText.localeCompare(bText, undefined, { sensitivity: 'base' }) * factor
    }
    const aNum = parseComparableNumber(aText)
    const bNum = parseComparableNumber(bText)
    if (aNum !== undefined && bNum !== undefined) {
      return (aNum - bNum) * factor
    }
    return aText.localeCompare(bText, undefined, { numeric: true, sensitivity: 'base' }) * factor
  })
}

/** Cycles sort state for a clicked column: none -> asc -> desc -> none. */
export function nextTableSort(
  current: TableSortState | undefined,
  columnKey: string,
): TableSortState | undefined {
  if (current === undefined || current.key !== columnKey) {
    return { key: columnKey, dir: 'asc' }
  }
  if (current.dir === 'asc') {
    return { key: columnKey, dir: 'desc' }
  }
  return undefined
}

const FORMULA_PREFIX = /^[=+\-@\t\r\n]/
const FORBIDDEN_URL_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])
const JDE_JULIAN_TEXT = /^([012]?)(\d{2})(\d{3})$/

/** Converts a JD Edwards 5- or 6-digit CYYDDD Julian date (e.g. `126101`) to localized date text. */
export function formatJdeJulianDate(
  raw: unknown,
  localePrefs?: Pick<JdeLocalePreferences, 'dateFormat'>,
): string | undefined {
  const text = formatDisplayValue(raw).trim()
  if (isJdeUnsetDate(text) || !JDE_JULIAN_TEXT.test(text)) {
    return undefined
  }
  const iso = parseJdeDateIso(text)
  return iso !== undefined
    ? formatLocalizedJdeDate(iso, localePrefs ?? { dateFormat: 'MDY' })
    : undefined
}

export function isNumericFormat(format: ColumnFormat | undefined): boolean {
  return format === 'currency' || format === 'number' || format === 'percent'
}

export interface CellFormatOptions {
  readonly decimalShift?: number | undefined
  readonly currencyCode?: string | undefined
  readonly localePrefs?: JdeLocalePreferences | undefined
}

const ISO_CURRENCY_RE = /^[A-Z]{3}$/

function normalizeCurrencyCode(raw: string | undefined): string {
  const clean = raw?.trim().toUpperCase() ?? ''
  return ISO_CURRENCY_RE.test(clean) ? clean : 'USD'
}

function decimalPlaces(shift: number | undefined): number {
  return shift !== undefined && Number.isInteger(shift) && shift > 0 ? Math.min(shift, 8) : 0
}

function applyDecimalShift(num: number, decimalShift: number | undefined): number {
  return num / 10 ** decimalPlaces(decimalShift)
}

function formatCurrencyCell(scaled: number, options?: CellFormatOptions): string {
  const rawCode = options?.currencyCode
  if (rawCode !== undefined) {
    const clean = rawCode.trim().toUpperCase()
    if (!ISO_CURRENCY_RE.test(clean)) {
      return formatNumberWithLocale(scaled, 2, options?.localePrefs)
    }
  }
  const currency = normalizeCurrencyCode(rawCode)
  const intlLocale = options?.localePrefs?.locale || 'en-US'
  try {
    return new Intl.NumberFormat(intlLocale, { style: 'currency', currency }).format(scaled)
  } catch {
    return formatNumberWithLocale(scaled, 2, options?.localePrefs)
  }
}

function formatNumberWithLocale(
  value: number,
  maxFractionDigits: number,
  prefs?: JdeLocalePreferences,
): string {
  if (prefs?.decimalSeparator === ',') {
    const scale = 10 ** maxFractionDigits
    return formatLocalizedJdeNumber(Math.round(value * scale) / scale, prefs)
  }
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: maxFractionDigits }).format(value)
}

function isFractionalPercent(text: string, scaled: number): boolean {
  return Math.abs(scaled) <= 1 && text.includes('.')
}

function resolveRowCurrency(
  row: Readonly<Record<string, unknown>>,
  column: Pick<TableColumnSpec, 'currencyCode' | 'currencyKey'>,
): string | undefined {
  if (column.currencyKey) {
    const rowCode = formatDisplayValue(readPath(row, column.currencyKey)).trim()
    if (rowCode !== '') {
      return rowCode
    }
    return column.currencyCode ?? ''
  }
  return column.currencyCode
}

function formatNumericCell(
  text: string,
  num: number,
  format: ColumnFormat,
  options?: CellFormatOptions,
): string {
  const scaled = applyDecimalShift(num, options?.decimalShift)
  if (format === 'currency') {
    return formatCurrencyCell(scaled, options)
  }
  if (format === 'percent') {
    const pct = isFractionalPercent(text, scaled) ? decimalMul(scaled, 100) : scaled
    return `${formatNumberWithLocale(pct, 2, options?.localePrefs)}%`
  }
  return formatNumberWithLocale(scaled, 4, options?.localePrefs)
}

function formatDateCell(
  text: string,
  localePrefs?: Pick<JdeLocalePreferences, 'dateFormat'>,
): string {
  if (isJdeUnsetDate(text)) {
    return ''
  }
  const order = localePrefs?.dateFormat ?? 'MDY'
  const iso = parseJdeDateIso(text, order)
  if (iso !== undefined) {
    return formatLocalizedJdeDate(iso, { dateFormat: order })
  }
  return text
}

/** Formats a raw JDE cell or fact value with optional JDE CDEC decimal shift, CRCD currency code, and JDE locale preferences. */
export function formatCellValue(
  raw: unknown,
  format: ColumnFormat | undefined,
  options?: CellFormatOptions,
): string {
  const text = formatDisplayValue(raw).trim()
  if (text === '' || format === undefined || format === 'text') {
    return text
  }
  if (format === 'jdeJulian') {
    if (isJdeUnsetDate(text)) {
      return ''
    }
    return formatJdeJulianDate(text, options?.localePrefs) ?? text
  }
  if (format === 'date') {
    return formatDateCell(text, options?.localePrefs)
  }
  const num = parseComparableNumber(text)
  return num === undefined ? text : formatNumericCell(text, num, format, options)
}

function readMetricRowNumber(
  row: Readonly<Record<string, unknown>>,
  fieldKey: string | undefined,
  formula: ColumnFormulaSpec | undefined,
): number | undefined {
  if (formula !== undefined) {
    return computeFormula(row, formula)
  }
  return parseComparableNumber(formatDisplayValue(readPath(row, fieldKey ?? '')))
}

/** Computes a pure client-side KPI aggregate (`count`, `sum`, `avg`, `min`, `max`) over table rows or row formulas. */
export function computeMetricValue(
  rows: readonly Readonly<Record<string, unknown>>[],
  aggregateOp: MetricAggregate,
  fieldKey?: string,
  formula?: ColumnFormulaSpec,
): number {
  if (aggregateOp === 'count') {
    return rows.length
  }
  if (formula === undefined && (!fieldKey || fieldKey.trim() === '')) {
    return 0
  }
  return aggregate(rows, aggregateOp, (row) => readMetricRowNumber(row, fieldKey, formula), {
    allowCurrencyAndCommas: true,
  })
}

export interface PaginatedSlice<T> {
  readonly items: readonly T[]
  readonly page: number
  readonly totalPages: number
  readonly startIndex: number
  readonly endIndex: number
}

/** Slices a row array into a clamped 1-based page (`pageSize <= 0` returns all rows). */
export function paginateRows<T>(
  rows: readonly T[],
  requestedPage: number,
  pageSize: number,
): PaginatedSlice<T> {
  if (pageSize <= 0 || rows.length <= pageSize) {
    return {
      items: rows,
      page: 1,
      totalPages: 1,
      startIndex: rows.length === 0 ? 0 : 1,
      endIndex: rows.length,
    }
  }
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize))
  const page = Math.max(1, Math.min(totalPages, Math.floor(requestedPage) || 1))
  const offset = (page - 1) * pageSize
  const items = rows.slice(offset, offset + pageSize)
  return {
    items,
    page,
    totalPages,
    startIndex: offset + 1,
    endIndex: offset + items.length,
  }
}

/** Safely extracts allowlisted URL query parameters (`?branchPlant=30`) into initial state overrides. */
export function readAllowedUrlParams(
  search: string | undefined,
  allowedKeys: readonly string[] | undefined,
): Record<string, string> {
  if (!search || !allowedKeys || allowedKeys.length === 0) {
    return {}
  }
  const allowed = new Set(allowedKeys.map((k) => k.trim()).filter((k) => k !== ''))
  const params = new URLSearchParams(search)
  const overrides: Record<string, string> = {}
  for (const [key, value] of params.entries()) {
    if (allowed.has(key) && !FORBIDDEN_URL_KEYS.has(key)) {
      overrides[key] = value
    }
  }
  return overrides
}

export type ExportValueStyle = 'formatted' | 'raw'

export interface TableExportOptions {
  readonly localePrefs?: JdeLocalePreferences | undefined
  readonly valueStyle?: ExportValueStyle | undefined
}

export interface ExportedTableCell {
  readonly rawText: string
  readonly formattedText: string
  readonly isNumeric: boolean
  readonly excelNumber: number | undefined
  readonly excelFormat: string
}

/** Shared export cell contract unifying display, CSV, and XLSX decimal shift, currency, date, and leading-zero semantics. */
export function resolveExportCell(
  column: TableColumnSpec,
  row: Readonly<Record<string, unknown>>,
  localePrefs?: JdeLocalePreferences,
): ExportedTableCell {
  const raw = resolveColumnValue(row, column)
  const rawText = formatDisplayValue(raw)
  const trimmedText = rawText.trim()
  const currencyCode = resolveRowCurrency(row, column)
  const formattedText =
    column.format === undefined || column.format === 'text'
      ? trimmedText
      : formatCellValue(raw, column.format, {
          decimalShift: column.decimalShift,
          currencyCode,
          localePrefs,
        })
  if (isNumericFormat(column.format)) {
    const parsed = parseExportNumber(raw)
    if (parsed !== undefined) {
      const scaled = applyDecimalShift(parsed, column.decimalShift)
      const excelNumber =
        column.format === 'percent' && !isFractionalPercent(trimmedText, scaled)
          ? scaled / 100
          : scaled
      return {
        rawText,
        formattedText,
        isNumeric: true,
        excelNumber,
        excelFormat: excelNumberFormat(column, currencyCode),
      }
    }
  }
  return {
    rawText,
    formattedText,
    isNumeric: false,
    excelNumber: undefined,
    excelFormat: '@',
  }
}

function quoteCsvIfNeeded(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n') || value.includes('\r')) {
    return `"${value.replaceAll('"', '""')}"`
  }
  return value
}

function escapeCsvCell(raw: string, isNumericValue = false): string {
  if (isNumericValue && raw.startsWith('-')) {
    return quoteCsvIfNeeded(raw)
  }
  const safe = FORMULA_PREFIX.test(raw) ? `'${raw}` : raw
  return quoteCsvIfNeeded(safe)
}

/** Formats visible table rows as Excel-friendly UTF-8 BOM CSV using the shared display/export formatting contract. */
export function formatRowsAsCsv(
  columns: readonly TableColumnSpec[],
  rows: readonly Readonly<Record<string, unknown>>[],
  options?: TableExportOptions,
): string {
  const header = columns.map((col) => escapeCsvCell(col.label)).join(',')
  const useRaw = options?.valueStyle === 'raw'
  const lines = rows.map((row) =>
    columns
      .map((col) => {
        const cell = resolveExportCell(col, row, options?.localePrefs)
        return escapeCsvCell(useRaw ? cell.rawText : cell.formattedText, cell.isNumeric)
      })
      .join(','),
  )
  return `\uFEFF${[header, ...lines].join('\r\n')}\r\n`
}

/** Builds a clean download filename like `held-sales-orders-2026-12-10.csv`. */
export function csvFilenameForTable(title: string, now = new Date()): string {
  const slug = title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-|-$/g, '')
  const stamp = now.toISOString().slice(0, 10)
  return `${slug || 'table-export'}-${stamp}.csv`
}

/** Formats a blank Excel-friendly UTF-8 BOM CSV template containing only the required column headers. */
export function formatTemplateCsv(columns: readonly string[]): string {
  const clean = columns.map((col) => col.trim()).filter((col) => col !== '')
  return `\uFEFF${clean.map((col) => escapeCsvCell(col)).join(',')}\r\n`
}

export interface ExportFilePayload {
  readonly filename: string
  readonly mimeType: string
  readonly data: string | Uint8Array
}

export type FileExportHandler = (payload: ExportFilePayload) => void | Promise<void>

function toBlobPart(data: string | Uint8Array): BlobPart {
  if (typeof data === 'string') {
    return data
  }
  const copy = new Uint8Array(data.byteLength)
  copy.set(data)
  return copy.buffer
}

/** Delivers an export file via an injected host adapter (e.g. Android Share Sheet) or browser download. */
export function deliverExportFile(
  payload: ExportFilePayload,
  onExport?: FileExportHandler,
): void | Promise<void> {
  if (onExport !== undefined) {
    return onExport(payload)
  }
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    return
  }
  const blob = new Blob([toBlobPart(payload.data)], { type: payload.mimeType })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = payload.filename
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

/** Triggers a download (or invokes `onExport`) of a starter CSV template for a `fileUpload` block. */
export function downloadTemplateCsv(
  title: string,
  columns: readonly string[],
  onExport?: FileExportHandler,
): void {
  const slug = title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-|-$/g, '')
  void deliverExportFile(
    {
      filename: `${slug || 'upload'}-template.csv`,
      mimeType: 'text/csv;charset=utf-8',
      data: formatTemplateCsv(columns),
    },
    onExport,
  )
}

export const MIXED_CURRENCIES_LABEL = 'Mixed currencies'

/** Formats a table column summary (`count`, `sum`, `avg`) with honest currency and count semantics. */
export function formatColumnSummaryValue(
  column: TableColumnSpec,
  rows: readonly Readonly<Record<string, unknown>>[],
  localePrefs?: JdeLocalePreferences,
  summaryOverride?: NonNullable<TableColumnSpec['summary']>,
): string {
  const summary = summaryOverride ?? column.summary
  if (summary === undefined) {
    return ''
  }
  const value = computeMetricValue(rows, summary, column.key, column.formula)
  if (summary === 'count') {
    return formatNumberWithLocale(value, 0, localePrefs)
  }
  let currencyCode = column.currencyCode
  const currencyKey = column.currencyKey
  if (column.format === 'currency' && currencyKey !== undefined) {
    const codes = new Set(
      rows
        .map((row) => formatDisplayValue(readPath(row, currencyKey)).trim().toUpperCase())
        .filter(Boolean),
    )
    if (codes.size > 1) {
      return MIXED_CURRENCIES_LABEL
    }
    currencyCode = codes.values().next().value ?? column.currencyCode
  }
  return formatCellValue(value, column.format ?? 'number', {
    decimalShift: column.decimalShift,
    currencyCode,
    localePrefs,
  })
}

function excelNumberFormat(column: TableColumnSpec, currencyCode?: string): string {
  if (column.format === 'currency') {
    const code = normalizeCurrencyCode(currencyCode ?? column.currencyCode)
    return code === 'USD' ? '$#,##0.00' : `#,##0.00 "${code}"`
  }
  if (column.format === 'percent') {
    return '0.0%'
  }
  const places = decimalPlaces(column.decimalShift)
  return places > 0 ? `#,##0.${'0'.repeat(places)}` : '#,##0.##'
}

function parseExportNumber(raw: unknown): number | undefined {
  return parseDecimalNumber(raw, { allowCurrencyAndCommas: true })
}

export function buildXlsxCell(
  column: TableColumnSpec,
  row: Readonly<Record<string, unknown>>,
  options?: TableExportOptions,
): { readonly t: 's' | 'n'; readonly v: string | number; readonly z: string } {
  const cell = resolveExportCell(column, row, options?.localePrefs)
  if (options?.valueStyle === 'raw') {
    return { t: 's', v: cell.rawText, z: '@' }
  }
  if (cell.excelNumber !== undefined) {
    return { t: 'n', v: cell.excelNumber, z: cell.excelFormat }
  }
  return { t: 's', v: cell.formattedText, z: '@' }
}

/** Builds a native `.xlsx` workbook buffer via lazy SheetJS preserving JDE leading zeros as explicit text cells. */
export async function buildTableXlsxBytes(
  title: string,
  columns: readonly TableColumnSpec[],
  rows: readonly Readonly<Record<string, unknown>>[],
  options?: TableExportOptions,
): Promise<Uint8Array> {
  const XLSX = await import('xlsx')
  const aoa: { readonly t: 's' | 'n'; readonly v: string | number; readonly z: string }[][] = [
    columns.map((col) => ({ t: 's', v: col.label, z: '@' })),
    ...rows.map((row) => columns.map((col) => buildXlsxCell(col, row, options))),
  ]
  const sheet = XLSX.utils.aoa_to_sheet(aoa)
  sheet['!cols'] = columns.map((col, colIdx) => {
    let maxLen = col.label.length
    for (const row of aoa.slice(1, 51)) {
      const cellLen = String(row[colIdx]?.v ?? '').length
      if (cellLen > maxLen) {
        maxLen = cellLen
      }
    }
    return { wch: Math.min(Math.max(maxLen + 3, 10), 40) }
  })
  const workbook = XLSX.utils.book_new()
  const sheetName = (title.replaceAll(/[\\/?*[\]:]/g, ' ').trim() || 'Export').slice(0, 31)
  XLSX.utils.book_append_sheet(workbook, sheet, sheetName)
  const buffer = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
  return new Uint8Array(buffer)
}

/** Triggers a native Excel `.xlsx` download (or invokes `onExport`) preserving leading zeros on JDE IDs. */
export async function downloadTableXlsx(
  title: string,
  columns: readonly TableColumnSpec[],
  rows: readonly Readonly<Record<string, unknown>>[],
  onExport?: FileExportHandler,
  options?: TableExportOptions,
): Promise<void> {
  const bytes = await buildTableXlsxBytes(title, columns, rows, options)
  await deliverExportFile(
    {
      filename: csvFilenameForTable(title).replace(/\.csv$/, '.xlsx'),
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      data: bytes,
    },
    onExport,
  )
}

/** Parses multi-cell TSV/Excel clipboard text into a 2D matrix; returns `undefined` for plain single-cell text. */
export function parseClipboardGrid(rawText: string): string[][] | undefined {
  if (!rawText.includes('\t') && !rawText.includes('\n') && !rawText.includes('\r')) {
    return undefined
  }
  const normalized = rawText.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
  const lines = normalized.split('\n')
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }
  if (lines.length === 0) {
    return undefined
  }
  const matrix = lines.map((line) => line.split('\t').map((cell) => cell.trim()))
  const isSingleCell = matrix.length === 1 && (matrix[0]?.length ?? 0) <= 1
  return isSingleCell ? undefined : matrix
}

function compareQbeNumeric(op: '>=' | '<=' | '>' | '<', rawText: string, rhsText: string): boolean {
  const lhs = parseComparableNumber(rawText)
  const rhs = parseComparableNumber(rhsText)
  if (lhs === undefined || rhs === undefined) {
    return false
  }
  if (op === '>=') {
    return lhs >= rhs
  }
  if (op === '<=') {
    return lhs <= rhs
  }
  return op === '>' ? lhs > rhs : lhs < rhs
}

const QBE_NUM_PREFIXES: readonly ('>=' | '<=' | '>' | '<')[] = ['>=', '<=', '>', '<']

/** Evaluates a JD Edwards QBE (Query By Example) column filter (`=`, `!=`, `<>`, `>`, `<`, `>=`, `<=`, `*wild*`). */
export function matchesQbeFilter(rawValue: unknown, filterExpr: string): boolean {
  const needle = filterExpr.trim()
  if (needle === '') {
    return true
  }
  const text = formatDisplayValue(rawValue).trim()
  for (const op of QBE_NUM_PREFIXES) {
    if (needle.startsWith(op)) {
      return compareQbeNumeric(op, text, needle.slice(op.length).trim())
    }
  }
  if (needle.startsWith('!=') || needle.startsWith('<>')) {
    return text.toLowerCase() !== needle.slice(2).trim().toLowerCase()
  }
  if (needle.startsWith('=')) {
    return text.toLowerCase() === needle.slice(1).trim().toLowerCase()
  }
  const cleaned = needle.replaceAll('*', '').trim().toLowerCase()
  return cleaned === '' ? true : text.toLowerCase().includes(cleaned)
}

/** Filters rows against per-column JD Edwards QBE expressions (`AND` across all active column filters). */
export function filterRowsByQbe(
  rows: readonly Readonly<Record<string, unknown>>[],
  columns: readonly TableColumnSpec[],
  qbeFilters: Readonly<Record<string, string>>,
): readonly Readonly<Record<string, unknown>>[] {
  const active = columns
    .map((col) => ({ col, expr: (qbeFilters[col.key] ?? '').trim() }))
    .filter((entry) => entry.expr !== '')
  if (active.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    active.every(({ col, expr }) => matchesQbeFilter(resolveColumnValue(row, col), expr)),
  )
}

export interface TableCellValidationError {
  readonly rowIndex: number
  readonly columnKey: string
  readonly columnLabel: string
  readonly message: string
}

function resolveColumnBound(
  staticBound: number | undefined,
  expr: import('./spec.ts').BindingExpr | undefined,
  ctx: EvalContext | undefined,
): number | undefined {
  if (expr !== undefined && ctx !== undefined) {
    const evaluated = parseDecimalNumber(evaluateExpr(expr, ctx), { allowCurrencyAndCommas: true })
    if (evaluated !== undefined) {
      return evaluated
    }
  }
  return staticBound
}

/** Validates a single editable table cell against declarative `TableColumnSpec` constraints (including `$item`-bound bounds). */
export function validateEditableCell(
  column: TableColumnSpec,
  rawValue: unknown,
  ctx?: EvalContext,
): string | undefined {
  if (column.editable !== true) {
    return undefined
  }
  const required =
    column.required === true ||
    (column.requiredWhen !== undefined &&
      ctx !== undefined &&
      evaluatePredicate(column.requiredWhen, ctx))
  const issue = validateValue(
    {
      label: column.label,
      kind: column.editType === 'number' ? 'number' : 'text',
      required,
      min: resolveColumnBound(column.min, column.minExpr, ctx),
      max: resolveColumnBound(column.max, column.maxExpr, ctx),
      maxLength: column.maxLength,
      pattern: column.pattern,
    },
    rawValue,
  )
  return issue?.message
}

/** Collects every editable-cell validation error across a table's current rows. */
export function collectTableValidationErrors(
  columns: readonly TableColumnSpec[],
  rows: readonly Readonly<Record<string, unknown>>[],
  baseCtx?: EvalContext,
): TableCellValidationError[] {
  const editableCols = columns.filter(
    (col) => col.editable === true && col.formula === undefined && col.template === undefined,
  )
  if (editableCols.length === 0) {
    return []
  }
  const errors: TableCellValidationError[] = []
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex]
    if (row === undefined) {
      continue
    }
    const rowCtx: EvalContext | undefined =
      baseCtx !== undefined ? { ...baseCtx, item: row } : undefined
    for (const col of editableCols) {
      const message = validateEditableCell(col, readPath(row, col.key), rowCtx)
      if (message !== undefined) {
        errors.push({ rowIndex, columnKey: col.key, columnLabel: col.label, message })
      }
    }
  }
  return errors
}

export interface TableRowGroup {
  readonly key: string
  readonly label: string
  readonly rows: readonly Readonly<Record<string, unknown>>[]
  /** Formatted per-column summary values (`sum`, `avg`, `count`) for this group. */
  readonly subtotals: Readonly<Record<string, string>>
}

function formatGroupSubtotals(
  columns: readonly TableColumnSpec[],
  rows: readonly Readonly<Record<string, unknown>>[],
  localePrefs?: JdeLocalePreferences,
): Readonly<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const col of columns) {
    if (col.summary !== undefined) {
      out[col.key] = formatColumnSummaryValue(col, rows, localePrefs)
    }
  }
  return out
}

function formatGroupBucketLabel(
  row: Readonly<Record<string, unknown>>,
  cleanKey: string,
  groupCol: TableColumnSpec | undefined,
): string {
  const rawVal =
    groupCol !== undefined ? resolveColumnValue(row, groupCol) : readPath(row, cleanKey)
  return formatCellValue(rawVal, groupCol?.format, {
    decimalShift: groupCol?.decimalShift,
    currencyCode: groupCol?.currencyCode,
  }).trim()
}

/** Groups table rows by a column key and computes per-group summary subtotals (`sum`, `avg`, `count`). */
export function groupTableRows(
  rows: readonly Readonly<Record<string, unknown>>[],
  groupByKey: string | undefined,
  columns: readonly TableColumnSpec[],
  localePrefs?: JdeLocalePreferences,
): TableRowGroup[] {
  const cleanKey = groupByKey?.trim() ?? ''
  if (cleanKey === '' || rows.length === 0) {
    return []
  }
  const groupCol = columns.find((col) => col.key === cleanKey)
  const buckets = new Map<string, { label: string; rows: Readonly<Record<string, unknown>>[] }>()
  for (const row of rows) {
    const formatted = formatGroupBucketLabel(row, cleanKey, groupCol)
    const key = formatted === '' ? '__blank__' : formatted
    const label = formatted === '' ? '(Blank)' : formatted
    const existing = buckets.get(key)
    if (existing !== undefined) {
      existing.rows.push(row)
    } else {
      buckets.set(key, { label, rows: [row] })
    }
  }
  return [...buckets.entries()].map(([key, bucket]) => ({
    key,
    label: bucket.label,
    rows: bucket.rows,
    subtotals: formatGroupSubtotals(columns, bucket.rows, localePrefs),
  }))
}

/** Triggers a CSV download (or invokes `onExport`) that opens cleanly in Excel. */
export function downloadTableCsv(
  title: string,
  columns: readonly TableColumnSpec[],
  rows: readonly Readonly<Record<string, unknown>>[],
  onExport?: FileExportHandler,
  options?: TableExportOptions,
): void {
  void deliverExportFile(
    {
      filename: csvFilenameForTable(title),
      mimeType: 'text/csv;charset=utf-8',
      data: formatRowsAsCsv(columns, rows, options),
    },
    onExport,
  )
}
