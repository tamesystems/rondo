import type { EvalContext } from './eval.ts'
import type { TableColumnSpec } from './spec.ts'
import {
  collectTableValidationErrors,
  type TableCellValidationError,
  type TableRowGroup,
} from './table-utils.ts'

export interface RowAddress {
  readonly sourceIndex: number
  readonly rowKey: string
}

export type AddressedRow = RowAddress & { readonly row: Readonly<Record<string, unknown>> }

export function addressRawTableRows(
  raw: unknown,
  keyOf: (row: Readonly<Record<string, unknown>>, idx: number) => string,
): readonly AddressedRow[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const out: AddressedRow[] = []
  for (const [sourceIndex, entry] of raw.entries()) {
    if (typeof entry === 'object' && entry !== null && !Array.isArray(entry)) {
      const row = entry as Readonly<Record<string, unknown>>
      out.push({ sourceIndex, rowKey: keyOf(row, sourceIndex), row })
    }
  }
  return out
}

export function findGridCell(root: ParentNode | null | undefined, cellKey: string) {
  const els = root?.querySelectorAll<HTMLElement>('[data-grid-cell]') ?? []
  return [...els].find((el) => el.getAttribute('data-grid-cell') === cellKey) ?? null
}

export function pasteTargetRow(t: readonly number[] | undefined, s: number, i: number, n: number) {
  return t === undefined ? s + i : (t[i] ?? n)
}

export function buildTableValidationModel(
  cols: readonly TableColumnSpec[],
  rows: readonly AddressedRow[],
  ctx: EvalContext,
  skip?: boolean,
) {
  const errors: TableCellValidationError[] = []
  const errorByCell = new Map<string, string>()
  const plain = skip ? [] : rows.map((e) => e.row)
  for (const err of collectTableValidationErrors(cols, plain, ctx)) {
    const idx = rows[err.rowIndex]?.sourceIndex ?? err.rowIndex
    errors.push({ ...err, rowIndex: idx })
    errorByCell.set(`${idx}:${err.columnKey}`, err.message)
  }
  return { errors, errorByCell }
}

export function resolveDisplayedRowIds(
  groups: readonly TableRowGroup[],
  collapsed: ReadonlySet<string>,
  items: readonly AddressedRow[],
  byRow: ReadonlyMap<Readonly<Record<string, unknown>>, RowAddress>,
): readonly number[] {
  if (groups.length === 0) {
    return items.map((e) => e.sourceIndex)
  }
  return groups.flatMap((g) =>
    collapsed.has(g.key) ? [] : g.rows.map((r, i) => byRow.get(r)?.sourceIndex ?? i),
  )
}
