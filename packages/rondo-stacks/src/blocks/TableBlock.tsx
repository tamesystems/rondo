import { css, on, type RemixNode } from 'remix/component'

import {
  Button,
  card,
  Checkbox,
  color,
  FilterBar,
  Icon,
  muted,
  ScrollingTable,
  Select,
  StatusBadge,
  TextInput,
  type FilterOption,
  type IconName,
  type Tone,
} from '@tamesystems/rondo-ui'

import {
  buildGroupActionItem,
  computeGroupHeaderAggregates,
  decodeTableFilterOption,
  matchTableRowRule,
  resolveTableStatusViewModel,
  resolveTableView,
  serializeTableFilterState,
  toRowRecords,
  uiStateKey,
  type ResolvedTableView,
  type TableFilterOption,
} from '../block-viewmodels.ts'
import type { BulkRowOutcome } from '../bulk-recovery.ts'
import { dragTargetKey, type StackDragTarget } from '../drag-candidates.ts'
import { evaluatePredicate, formatDisplayValue, readPath, type EvalContext } from '../eval.ts'
import {
  EMPTY_TABLE_VIEW_PREFS,
  loadTableViewPrefs,
  resetTableViewPrefs,
  saveTableViewPrefs,
  type TableViewPrefs,
} from '../saved-queries.ts'
import type { JdeLocalePreferences } from '../i18n.ts'
import type { StackBlock, TableColumnSpec, TableRowRuleSpec } from '../spec.ts'
import {
  buildTableValidationModel,
  findGridCell,
  resolveDisplayedRowIds,
  type AddressedRow,
} from '../table-row-model.ts'
import {
  downloadTableCsv,
  downloadTableXlsx,
  formatCellValue,
  formatColumnSummaryValue,
  isNumericFormat,
  MIXED_CURRENCIES_LABEL,
  nextTableSort,
  paginateRows,
  parseClipboardGrid,
  resolveColumnValue,
  type PaginatedSlice,
  type TableCellValidationError,
  type TableRowGroup,
  type TableSortState,
} from '../table-utils.ts'
import {
  actionRow,
  bulkBtns,
  bulkCountText,
  bulkFillLabel,
  bulkFillRow,
  checkboxCell,
  dragGhostCell,
  draggableCursor,
  emptyEditorColChip,
  emptyEditorColChips,
  emptyRowWrap,
  emptyState,
  factsTitle,
  gridValidationBar,
  gridValidationText,
  groupColTag,
  groupCountPill,
  groupActionsWrap,
  groupHeaderFlex,
  groupHeaderTd,
  groupHeaderTr,
  groupSubtotalTd,
  groupToggleBtn,
  groupValueLabel,
  inspectInner,
  pagerBar,
  pagerBtns,
  pagerInfo,
  pagerPage,
  pasteDismissBtn,
  pasteNoticeRow,
  qbeCell,
  qbeRowStyle,
  removeRowBtn,
  rowActionGroup,
  searchBoxWrap,
  stackGap,
  tableLeftControls,
  tableRightControls,
  tableStyle,
  tableTopBar,
  tableTopBarSelected,
  tableViewChip,
  tableViewChipActive,
  tableViewCustomDot,
  tableViewColsRow,
  tableViewLabel,
  tableViewPanel,
  tableViewPills,
  tableViewRow,
  tableViewSpacer,
  tdCompact,
  tdNumeric,
  tdStyle,
  tfootCell,
  tfootLabel,
  tfootRow,
  thButton,
  thCompact,
  thEditable,
  thInspectable,
  thNumeric,
  thSelected,
  thSortActive,
  thSortBtn,
  thSortable,
  thStyle,
  thWide,
  trActiveSelected,
  trChecked,
  trClickable,
  trEdited,
  trRuleDanger,
  trRuleInfo,
  trRuleSuccess,
  trRuleWarning,
  trStyle,
} from './block-styles.ts'
import {
  makeDensePreviewRows,
  makePreviewRows,
  TONE_ICONS,
  type BlockCallbacks,
} from './block-types.ts'
import { isColumnSelected } from './canvas-decorator.tsx'
import { renderHandheldTableCards } from './HandheldTableCards.tsx'

function handleGridCellEnter(
  event: KeyboardEvent,
  block: Extract<StackBlock, { kind: 'table' }>,
  column: TableColumnSpec,
  rowId: number,
  sel: ReturnType<typeof buildTableSelectionTools>,
  callbacks: BlockCallbacks,
): void {
  if (event.key !== 'Enter') {
    return
  }
  event.preventDefault()
  const root = (event.currentTarget as HTMLElement | null)?.closest('table')
  const pos = sel.visibleIds.indexOf(rowId)
  const nextRowId = pos >= 0 ? sel.visibleIds[pos + 1] : undefined
  const targetKey = `${block.id}:${nextRowId ?? sel.view.rawRowCount}:${column.key}`
  if (nextRowId !== undefined) {
    findGridCell(root, targetKey)?.focus()
    return
  }
  const atEnd = pos === sel.visibleIds.length - 1 && sel.canAppend
  if (atEnd && block.allowAddRow === true && callbacks.onAddTableRow) {
    callbacks.onAddTableRow(block.rowsPath, block.newRowTemplate)
    queueMicrotask(() => {
      findGridCell(root, targetKey)?.focus()
    })
  }
}

function handleGridCellPaste(
  event: ClipboardEvent,
  block: Extract<StackBlock, { kind: 'table' }>,
  column: TableColumnSpec,
  rowId: number,
  sel: ReturnType<typeof buildTableSelectionTools>,
  callbacks: BlockCallbacks,
): void {
  if (callbacks.onPasteTableCells === undefined) {
    return
  }
  const text = event.clipboardData?.getData('text/plain') ?? ''
  const matrix = parseClipboardGrid(text)
  if (matrix === undefined) {
    return
  }
  const editableCols = sel.vp.visibleColumns.filter(
    (col) => col.editable === true && col.formula === undefined && col.template === undefined,
  )
  const startColIdx = editableCols.findIndex((col) => col.key === column.key)
  const startPos = sel.visibleIds.indexOf(rowId)
  if (startColIdx < 0 || startPos < 0) {
    return
  }
  event.preventDefault()
  const targetKeys = editableCols.slice(startColIdx).map((col) => col.key)
  const pasted = callbacks.onPasteTableCells({
    rowsPath: block.rowsPath,
    startRow: rowId,
    targetRows: sel.visibleIds.slice(startPos),
    columnKeys: targetKeys,
    matrix,
    allowAddRow: block.allowAddRow === true,
    newRowTemplate: block.newRowTemplate,
  })
  if (pasted > 0) {
    const noun = pasted === 1 ? 'row' : 'rows'
    callbacks.onSetState(
      uiStateKey.tablePasteMsg(block.id),
      `Pasted ${pasted} ${noun} from clipboard`,
    )
  }
}

function renderEditableCell(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly column: TableColumnSpec
  readonly rowId: number
  readonly rawText: string
  readonly disabled: boolean
  readonly sel: ReturnType<typeof buildTableSelectionTools>
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { block, column, rowId, rawText, disabled, sel, callbacks } = options
  const ariaLabel = `Edit ${column.label} for row ${rowId + 1}`
  const cellKeyAttr = `${block.id}:${rowId}:${column.key}`
  const cellError = sel.validation.errorByCell.get(`${rowId}:${column.key}`)
  if (column.editType === 'select' && column.editOptions && column.editOptions.length > 0) {
    return (
      <Select
        dataGridCell={cellKeyAttr}
        ariaLabel={ariaLabel}
        invalid={cellError !== undefined}
        title={cellError}
        size="xs"
        value={rawText}
        disabled={disabled}
        options={column.editOptions}
        onKeyDown={(event) => handleGridCellEnter(event, block, column, rowId, sel, callbacks)}
        onChange={(nextVal) =>
          callbacks.onUpdateTableCell?.(block.rowsPath, rowId, column.key, nextVal)
        }
      />
    )
  }
  const numeric = isNumericFormat(column.format)
  return (
    <TextInput
      dataGridCell={cellKeyAttr}
      type={column.editType === 'number' ? 'number' : 'text'}
      ariaLabel={ariaLabel}
      invalid={cellError !== undefined}
      title={cellError}
      size="xs"
      numeric={numeric}
      value={rawText}
      disabled={disabled}
      onKeyDown={(event) => handleGridCellEnter(event, block, column, rowId, sel, callbacks)}
      onPaste={(event) => handleGridCellPaste(event, block, column, rowId, sel, callbacks)}
      onChange={(nextVal) =>
        callbacks.onUpdateTableCell?.(block.rowsPath, rowId, column.key, nextVal)
      }
    />
  )
}

function resolveCellToneBadge(
  column: TableColumnSpec,
  rawText: string,
): { readonly tone: Tone; readonly label: string } | undefined {
  const trimmed = rawText.trim()
  if (trimmed === '') {
    return undefined
  }
  const tone = column.toneMap?.[trimmed] ?? column.toneMap?.[rawText]
  return tone !== undefined ? { tone, label: trimmed } : undefined
}

function renderCell(
  block: Extract<StackBlock, { kind: 'table' }>,
  column: TableColumnSpec,
  row: Readonly<Record<string, unknown>>,
  rowId: number,
  sel: ReturnType<typeof buildTableSelectionTools>,
  callbacks: BlockCallbacks,
): RemixNode {
  const raw = resolveColumnValue(row, column)
  const rawText = formatDisplayValue(raw)
  const canInlineEdit =
    column.editable === true &&
    callbacks.editor === undefined &&
    callbacks.onUpdateTableCell !== undefined &&
    column.formula === undefined &&
    column.template === undefined
  if (canInlineEdit) {
    return renderEditableCell({
      block,
      column,
      rowId,
      rawText,
      disabled: callbacks.busy,
      sel,
      callbacks,
    })
  }
  const badge = resolveCellToneBadge(column, rawText)
  if (badge !== undefined) {
    return <StatusBadge tone={badge.tone} icon={TONE_ICONS[badge.tone]} label={badge.label} />
  }
  const dynamicCurrency =
    column.currencyKey !== undefined
      ? formatDisplayValue(readPath(row, column.currencyKey))
      : undefined
  const formatted = formatCellValue(raw, column.format, {
    decimalShift: column.decimalShift,
    currencyCode: dynamicCurrency || column.currencyCode,
    localePrefs: callbacks.localePrefs,
  })
  return formatted === '' ? <span mix={muted}>—</span> : formatted
}

function toUiFilterOptions(options: readonly TableFilterOption[]): FilterOption[] {
  return options.map((opt) => ({
    value: opt.value,
    label: opt.label,
    count: opt.count,
  }))
}

function ariaSortValue(dir: 'asc' | 'desc' | undefined): 'ascending' | 'descending' | 'none' {
  if (dir === 'asc') {
    return 'ascending'
  }
  return dir === 'desc' ? 'descending' : 'none'
}

function widthStyleForColumn(column: TableColumnSpec) {
  if (column.width === 'compact') {
    return thCompact
  }
  return column.width === 'wide' ? thWide : undefined
}

function renderRuntimeHeaderCell(
  column: TableColumnSpec,
  sortable: boolean,
  sort: TableSortState | undefined,
  onToggleSort: () => void,
): RemixNode {
  const numeric = isNumericFormat(column.format)
  const widthMix = widthStyleForColumn(column)
  if (!sortable) {
    return (
      <th key={column.key} scope="col" mix={[thStyle, widthMix, numeric ? thNumeric : undefined]}>
        {column.label}
      </th>
    )
  }
  const activeDir = sort?.key === column.key ? sort.dir : undefined
  return (
    <th
      key={column.key}
      scope="col"
      aria-sort={ariaSortValue(activeDir)}
      mix={[thStyle, thSortable, widthMix, numeric ? thNumeric : undefined]}
    >
      <button
        type="button"
        mix={[
          thSortBtn,
          activeDir !== undefined ? thSortActive : undefined,
          on('click', onToggleSort),
        ]}
      >
        <span>{column.label}</span>
        {activeDir === 'asc' ? <Icon name="arrowUp" size={12} /> : null}
        {activeDir === 'desc' ? <Icon name="arrowDown" size={12} /> : null}
      </button>
    </th>
  )
}

function renderTableHeaderCell(
  block: Extract<StackBlock, { kind: 'table' }>,
  column: TableColumnSpec,
  sort: TableSortState | undefined,
  onToggleSort: (columnKey: string) => void,
  callbacks: BlockCallbacks,
): RemixNode {
  const editor = callbacks.editor
  if (editor === undefined) {
    if (callbacks.inspectMode && callbacks.onInspectTarget) {
      const numeric = isNumericFormat(column.format)
      const widthMix = widthStyleForColumn(column)
      return (
        <th
          key={column.key}
          scope="col"
          mix={[thStyle, widthMix, numeric ? thNumeric : undefined, thInspectable]}
        >
          <button
            type="button"
            aria-label={`Inspect column ${column.label} in Design mode`}
            mix={[
              thButton,
              on('click', (event) => {
                event.preventDefault()
                event.stopPropagation()
                callbacks.onInspectTarget?.({
                  kind: 'column',
                  cardId: callbacks.cardId,
                  tableId: block.id,
                  columnKey: column.key,
                })
              }),
            ]}
          >
            {column.label}
          </button>
        </th>
      )
    }
    return renderRuntimeHeaderCell(column, block.sortable !== false, sort, () =>
      onToggleSort(column.key),
    )
  }
  const blockId = block.id
  const selected = isColumnSelected(editor.selection, callbacks.cardId, blockId, column.key)
  const colTarget: StackDragTarget = {
    kind: 'column',
    cardId: callbacks.cardId,
    tableId: blockId,
    columnKey: column.key,
  }
  const dragId = dragTargetKey(colTarget)
  const dragging = editor.activeDragId === dragId
  const numeric = isNumericFormat(column.format)
  const widthMix = widthStyleForColumn(column)
  return (
    <th
      key={column.key}
      scope="col"
      mix={[
        thStyle,
        widthMix,
        numeric ? thNumeric : undefined,
        selected ? thSelected : thEditable,
        dragging ? dragGhostCell : undefined,
      ]}
    >
      <button
        type="button"
        aria-label={`Select column ${column.label}`}
        aria-pressed={selected}
        data-drag-id={dragId}
        data-dragging={dragging ? 'true' : undefined}
        mix={[
          thButton,
          draggableCursor,
          on('pointerdown', (event) => {
            if (editor.onDragPointerDown) {
              event.stopPropagation()
              editor.onDragPointerDown(colTarget, event, event.currentTarget)
            }
          }),
          on('click', (event) => {
            event.stopPropagation()
            editor.onSelectColumn?.(callbacks.cardId, blockId, column.key)
          }),
        ]}
      >
        {column.label}
      </button>
    </th>
  )
}

function renderTableViewPanel(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly prefs: TableViewPrefs
  readonly activeGroupBy: string
  readonly onSavePrefs: (next: TableViewPrefs) => void
  readonly onResetPrefs: () => void
}): RemixNode {
  const { block, prefs, activeGroupBy, onSavePrefs, onResetPrefs } = options
  const hiddenSet = new Set(prefs.hiddenKeys)
  const visibleCount = block.columns.filter((col) => !hiddenSet.has(col.key)).length
  return (
    <div role="region" aria-label={`${block.title} view options`} mix={tableViewPanel}>
      <div mix={tableViewRow}>
        <span mix={tableViewLabel}>Density</span>
        <div mix={tableViewPills}>
          <button
            type="button"
            aria-pressed={!prefs.compact}
            mix={[
              tableViewChip,
              !prefs.compact ? tableViewChipActive : undefined,
              on('click', () => onSavePrefs({ ...prefs, compact: false })),
            ]}
          >
            Standard
          </button>
          <button
            type="button"
            aria-pressed={prefs.compact}
            mix={[
              tableViewChip,
              prefs.compact ? tableViewChipActive : undefined,
              on('click', () => onSavePrefs({ ...prefs, compact: true })),
            ]}
          >
            Compact
          </button>
        </div>
        <span mix={tableViewLabel}>Group by</span>
        <Select
          ariaLabel={`Group ${block.title} rows by column`}
          size="xs"
          width="auto"
          value={activeGroupBy}
          options={[
            { value: '', label: 'None (flat list)' },
            ...block.columns.map((col) => ({ value: col.key, label: col.label })),
          ]}
          onChange={(groupBy) => onSavePrefs({ ...prefs, groupBy })}
        />
        <div mix={tableViewSpacer} />
        <Button size="sm" variant="ghost" onPress={onResetPrefs}>
          Reset grid format
        </Button>
      </div>
      <div mix={tableViewColsRow}>
        <span mix={tableViewLabel}>Columns</span>
        <div mix={tableViewPills}>
          {block.columns.map((col) => {
            const shown = !hiddenSet.has(col.key)
            return (
              <button
                key={col.key}
                type="button"
                aria-pressed={shown}
                disabled={shown && visibleCount <= 1}
                mix={[
                  tableViewChip,
                  shown ? tableViewChipActive : undefined,
                  on('click', () => {
                    const nextHidden = shown
                      ? [...prefs.hiddenKeys, col.key]
                      : prefs.hiddenKeys.filter((k) => k !== col.key)
                    onSavePrefs({ ...prefs, hiddenKeys: nextHidden })
                  }),
                ]}
              >
                {col.label}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function renderTableViewToggleButton(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly isEditor: boolean
  readonly viewOpen: boolean
  readonly viewOpenKey: string
  readonly hasCustomView: boolean
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { block, isEditor, viewOpen, viewOpenKey, hasCustomView, callbacks } = options
  if (isEditor || block.columns.length <= 1) {
    return null
  }
  return (
    <Button
      size="sm"
      variant={viewOpen || hasCustomView ? 'secondary' : 'ghost'}
      ariaLabel={`Customize ${block.title} columns and density`}
      onPress={() => callbacks.onSetState(viewOpenKey, !viewOpen)}
    >
      <Icon name="columns" size={13} />
      View
      {hasCustomView ? <span mix={tableViewCustomDot} aria-label="Customized" /> : null}
    </Button>
  )
}

function renderTableRevertButton(
  block: Extract<StackBlock, { kind: 'table' }>,
  isEditor: boolean,
  callbacks: BlockCallbacks,
): RemixNode {
  if (
    isEditor ||
    callbacks.inspectMode ||
    callbacks.onRevertTableEdits === undefined ||
    callbacks.dirtyTablePaths?.includes(block.rowsPath) !== true
  ) {
    return null
  }
  const editedCount = callbacks.editedTableRows?.[block.rowsPath]?.length ?? 0
  const label = editedCount > 0 ? `Revert edits (${editedCount})` : 'Revert edits'
  return (
    <Button
      size="sm"
      variant="secondary"
      disabled={callbacks.busy}
      onPress={() => callbacks.onRevertTableEdits?.(block.rowsPath)}
    >
      <Icon name="undo" size={13} />
      {label}
    </Button>
  )
}

function renderTableQbeToggleButton(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly isEditor: boolean
  readonly qbeOpen: boolean
  readonly onToggleQbe: () => void
  readonly qbeKey: string
  readonly activeQbeCount: number
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { block, isEditor, qbeOpen, onToggleQbe, qbeKey, activeQbeCount, callbacks } = options
  if (isEditor || block.searchable === false) {
    return null
  }
  return (
    <>
      <Button
        size="sm"
        variant={qbeOpen || activeQbeCount > 0 ? 'secondary' : 'ghost'}
        ariaLabel={`Toggle QBE column filters for ${block.title}`}
        onPress={onToggleQbe}
      >
        <Icon name="search" size={13} />
        {activeQbeCount > 0 ? `QBE (${activeQbeCount})` : 'QBE'}
      </Button>
      {activeQbeCount > 0 ? (
        <Button
          size="sm"
          variant="ghost"
          ariaLabel={`Clear QBE filters for ${block.title}`}
          onPress={() => callbacks.onSetState(qbeKey, {})}
        >
          Clear QBE
        </Button>
      ) : null}
    </>
  )
}

function tableHasEditableColumns(block: Extract<StackBlock, { kind: 'table' }>): boolean {
  return block.columns.some(
    (col) => col.editable === true && col.formula === undefined && col.template === undefined,
  )
}

function renderTableFillToggleButton(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly isEditor: boolean
  readonly fillOpen: boolean
  readonly fillOpenKey: string
  readonly visibleRowCount: number
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { block, isEditor, fillOpen, fillOpenKey, visibleRowCount, callbacks } = options
  if (
    isEditor ||
    callbacks.inspectMode ||
    block.bulkAction !== undefined ||
    !tableHasEditableColumns(block) ||
    callbacks.onBulkUpdateTableCells === undefined ||
    visibleRowCount === 0
  ) {
    return null
  }
  return (
    <Button
      size="sm"
      variant={fillOpen ? 'secondary' : 'ghost'}
      ariaLabel={`Mass-fill a column across ${block.title}`}
      onPress={() => callbacks.onSetState(fillOpenKey, !fillOpen)}
    >
      <Icon name="copy" size={13} />
      Fill column
    </Button>
  )
}

function renderIdleBulkButton(
  block: Extract<StackBlock, { kind: 'table' }>,
  isEditor: boolean,
  selectedCount: number,
): RemixNode {
  if (isEditor || block.bulkAction === undefined || selectedCount > 0) {
    return null
  }
  return (
    <Button
      size="sm"
      variant="secondary"
      disabled
      ariaLabel={`Check rows below to ${block.bulkAction.label.toLowerCase()}`}
      onPress={() => undefined}
    >
      {block.bulkAction.label}
    </Button>
  )
}

function renderTableRightTools(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly visibleColumns: readonly TableColumnSpec[]
  readonly visibleRows: readonly Readonly<Record<string, unknown>>[]
  readonly searchQuery: string
  readonly searchKey: string
  readonly qbeOpen: boolean
  readonly onToggleQbe: () => void
  readonly qbeKey: string
  readonly activeQbeCount: number
  readonly fillOpen: boolean
  readonly fillOpenKey: string
  readonly viewOpen: boolean
  readonly viewOpenKey: string
  readonly hasCustomView: boolean
  readonly selectedCount: number
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const {
    block,
    visibleColumns,
    visibleRows,
    searchQuery,
    searchKey,
    qbeOpen,
    onToggleQbe,
    qbeKey,
    activeQbeCount,
    fillOpen,
    fillOpenKey,
    viewOpen,
    viewOpenKey,
    hasCustomView,
    selectedCount,
    callbacks,
  } = options
  const editor = callbacks.editor
  const isEditor = editor !== undefined
  const showSearch = !isEditor && block.searchable !== false
  const showExport = !isEditor && block.exportable !== false
  const showAddRow =
    !isEditor && !callbacks.inspectMode && block.allowAddRow && callbacks.onAddTableRow
  return (
    <div mix={tableRightControls}>
      {showSearch ? (
        <div mix={searchBoxWrap}>
          <TextInput
            type="search"
            size="sm"
            leadingIcon="search"
            dataTableSearch
            ariaLabel={`Search ${block.title}`}
            placeholder="Search rows…"
            value={searchQuery}
            onChange={(nextVal) => callbacks.onSetState(searchKey, nextVal)}
          />
        </div>
      ) : null}
      {showAddRow ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={callbacks.busy}
          onPress={() => callbacks.onAddTableRow?.(block.rowsPath, block.newRowTemplate)}
        >
          + Add row
        </Button>
      ) : null}
      {renderTableFillToggleButton({
        block,
        isEditor,
        fillOpen,
        fillOpenKey,
        visibleRowCount: visibleRows.length,
        callbacks,
      })}
      {renderTableRevertButton(block, isEditor, callbacks)}
      {renderTableQbeToggleButton({
        block,
        isEditor,
        qbeOpen,
        onToggleQbe,
        qbeKey,
        activeQbeCount,
        callbacks,
      })}
      {renderTableViewToggleButton({
        block,
        isEditor,
        viewOpen,
        viewOpenKey,
        hasCustomView,
        callbacks,
      })}
      {renderIdleBulkButton(block, isEditor || callbacks.inspectMode === true, selectedCount)}
      {showExport ? (
        <>
          <Button
            size="sm"
            variant="secondary"
            disabled={visibleRows.length === 0}
            ariaLabel={`Export ${block.title} to Excel`}
            onPress={() => void downloadTableXlsx(block.title, visibleColumns, visibleRows)}
          >
            <Icon name="download" size={14} />
            Excel
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={visibleRows.length === 0}
            ariaLabel={`Export ${block.title} to CSV`}
            onPress={() => downloadTableCsv(block.title, visibleColumns, visibleRows)}
          >
            <Icon name="download" size={14} />
            CSV
          </Button>
        </>
      ) : null}
      {editor?.onQuickAddColumn ? (
        <span mix={on('click', (event) => event.stopPropagation())}>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => editor.onQuickAddColumn?.(callbacks.cardId, block.id)}
          >
            + Add column
          </Button>
        </span>
      ) : null}
    </div>
  )
}

function renderTableLeftContent(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly filterOptions: readonly TableFilterOption[]
  readonly activeFilterEncoded: string
  readonly filterKey: string
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { block, filterOptions, activeFilterEncoded, filterKey, callbacks } = options
  if (block.filterField) {
    return (
      <FilterBar
        label={block.filterLabel ?? `Filter ${block.title}`}
        value={activeFilterEncoded}
        options={toUiFilterOptions(filterOptions)}
        onChange={(next) => {
          if (callbacks.editor === undefined) {
            callbacks.onSetState(
              filterKey,
              serializeTableFilterState(decodeTableFilterOption(next)),
            )
          }
        }}
      />
    )
  }
  if (block.title.trim() !== '') {
    return <h3 mix={factsTitle}>{block.title}</h3>
  }
  return null
}

function formatSelectedSubtotal(
  block: Extract<StackBlock, { kind: 'table' }>,
  selectedRows: readonly Readonly<Record<string, unknown>>[],
  localePrefs?: JdeLocalePreferences,
): string | undefined {
  const sumCol = block.columns.find((col) => col.summary === 'sum')
  if (sumCol === undefined || selectedRows.length === 0) {
    return undefined
  }
  return formatColumnSummaryValue(sumCol, selectedRows, localePrefs, 'sum')
}

function renderActiveSelectionToolbar(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly bulk: NonNullable<Extract<StackBlock, { kind: 'table' }>['bulkAction']>
  readonly selectedRows: readonly Readonly<Record<string, unknown>>[]
  readonly selectKey: string
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { block, bulk, selectedRows, selectKey, callbacks } = options
  const count = selectedRows.length
  const subtotal = formatSelectedSubtotal(block, selectedRows, callbacks.localePrefs)
  return (
    <div mix={[tableTopBar, tableTopBarSelected]}>
      <span mix={bulkCountText}>
        {`${count} ${count === 1 ? 'row' : 'rows'} selected${subtotal ? ` · ${subtotal}` : ''}`}
      </span>
      <div mix={bulkBtns}>
        <Button
          size="sm"
          variant="ghost"
          disabled={callbacks.busy}
          onPress={() => callbacks.onSetState(selectKey, [])}
        >
          Clear
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={callbacks.busy}
          onPress={() =>
            callbacks.onRunBulkAction?.(bulk, selectedRows, () =>
              callbacks.onSetState(selectKey, []),
            )
          }
        >
          {`${bulk.label} (${count})`}
        </Button>
      </div>
    </div>
  )
}

function renderTableControls(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly visibleColumns: readonly TableColumnSpec[]
  readonly allRows: readonly Readonly<Record<string, unknown>>[]
  readonly visibleRows: readonly Readonly<Record<string, unknown>>[]
  readonly filterOptions: readonly TableFilterOption[]
  readonly activeFilterEncoded: string
  readonly filterKey: string
  readonly searchQuery: string
  readonly searchKey: string
  readonly qbeOpen: boolean
  readonly onToggleQbe: () => void
  readonly qbeKey: string
  readonly activeQbeCount: number
  readonly fillOpen: boolean
  readonly fillOpenKey: string
  readonly viewOpen: boolean
  readonly viewOpenKey: string
  readonly hasCustomView: boolean
  readonly selectedRows: readonly Readonly<Record<string, unknown>>[]
  readonly selectKey: string
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { block, selectedRows, selectKey, callbacks } = options
  const editor = callbacks.editor
  const bulk = block.bulkAction
  if (editor === undefined && bulk !== undefined && selectedRows.length > 0) {
    return renderActiveSelectionToolbar({ block, bulk, selectedRows, selectKey, callbacks })
  }
  const filterField = block.filterField
  const hasRuntimeTools =
    editor === undefined &&
    (block.searchable !== false ||
      block.exportable !== false ||
      block.allowAddRow === true ||
      block.columns.length > 1)
  if (!filterField && !hasRuntimeTools && !editor?.onQuickAddColumn) {
    return null
  }
  return (
    <div mix={tableTopBar}>
      <div mix={tableLeftControls}>{renderTableLeftContent(options)}</div>
      {renderTableRightTools({ ...options, selectedCount: selectedRows.length })}
    </div>
  )
}

function readSelectedRowIds(
  state: Readonly<Record<string, unknown>>,
  key: string,
): ReadonlySet<number> {
  const raw = readPath(state, key)
  if (!Array.isArray(raw)) {
    return new Set()
  }
  return new Set(raw.filter((item): item is number => typeof item === 'number'))
}

function renderBulkFillControls(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly ctx: EvalContext
  readonly selectedIds: ReadonlySet<number>
  readonly labelPrefix?: string | undefined
  readonly onApplied?: (() => void) | undefined
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { block, ctx, selectedIds, labelPrefix, onApplied, callbacks } = options
  const editableCols = block.columns.filter(
    (col) => col.editable === true && col.formula === undefined && col.template === undefined,
  )
  const firstEditable = editableCols[0]
  if (
    firstEditable === undefined ||
    selectedIds.size === 0 ||
    callbacks.onBulkUpdateTableCells === undefined
  ) {
    return null
  }
  const colStateKey = uiStateKey.tableFillCol(block.id)
  const valStateKey = uiStateKey.tableFillVal(block.id)
  const chosenKey = formatDisplayValue(readPath(ctx.state, colStateKey)) || firstEditable.key
  const activeCol = editableCols.find((col) => col.key === chosenKey) ?? firstEditable
  const draftVal = formatDisplayValue(readPath(ctx.state, valStateKey))

  return (
    <div mix={bulkFillRow}>
      <span mix={bulkFillLabel}>{labelPrefix ?? 'Fill selected:'}</span>
      <Select
        ariaLabel={`Column to fill in ${block.title}`}
        size="xs"
        width="auto"
        value={activeCol.key}
        disabled={callbacks.busy}
        options={editableCols.map((col) => ({ value: col.key, label: col.label }))}
        onChange={(nextCol) => {
          callbacks.onSetState(colStateKey, nextCol)
          callbacks.onSetState(valStateKey, '')
        }}
      />
      {activeCol.editType === 'select' &&
      activeCol.editOptions &&
      activeCol.editOptions.length > 0 ? (
        <Select
          ariaLabel={`Fill value for ${activeCol.label}`}
          size="xs"
          width="auto"
          value={draftVal}
          disabled={callbacks.busy}
          options={[{ value: '', label: 'Choose value…' }, ...activeCol.editOptions]}
          onChange={(nextVal) => callbacks.onSetState(valStateKey, nextVal)}
        />
      ) : (
        <TextInput
          type="text"
          size="xs"
          width="auto"
          ariaLabel={`Fill value for ${activeCol.label}`}
          value={draftVal}
          placeholder={`New ${activeCol.label}`}
          disabled={callbacks.busy}
          onChange={(nextVal) => callbacks.onSetState(valStateKey, nextVal)}
        />
      )}
      <Button
        size="sm"
        variant="secondary"
        disabled={callbacks.busy}
        onPress={() => {
          callbacks.onBulkUpdateTableCells?.(
            block.rowsPath,
            [...selectedIds],
            activeCol.key,
            draftVal,
          )
          onApplied?.()
        }}
      >
        {`Apply to ${selectedIds.size}`}
      </Button>
    </div>
  )
}

function renderBulkSelectionBar(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly ctx: EvalContext
  readonly selectedIds: ReadonlySet<number>
  readonly selectedRows: readonly Readonly<Record<string, unknown>>[]
  readonly selectKey: string
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { block, ctx, selectedIds, selectedRows, callbacks } = options
  if (
    block.bulkAction === undefined ||
    callbacks.editor !== undefined ||
    selectedRows.length === 0
  ) {
    return null
  }
  return renderBulkFillControls({ block, ctx, selectedIds, callbacks })
}

function renderPaginationFooter(options: {
  readonly slice: PaginatedSlice<unknown>
  readonly totalRows: number
  readonly onPage: (nextPage: number) => void
}): RemixNode {
  const { slice, totalRows, onPage } = options
  if (slice.totalPages <= 1) {
    return null
  }
  return (
    <div mix={pagerBar}>
      <span mix={[muted, pagerInfo]}>
        {`Showing ${slice.startIndex.toLocaleString()}–${slice.endIndex.toLocaleString()} of ${totalRows.toLocaleString()}`}
      </span>
      <div mix={pagerBtns}>
        <Button
          size="sm"
          variant="secondary"
          disabled={slice.page <= 1}
          onPress={() => onPage(slice.page - 1)}
        >
          Previous
        </Button>
        <span mix={pagerPage}>{`Page ${slice.page} of ${slice.totalPages}`}</span>
        <Button
          size="sm"
          variant="secondary"
          disabled={slice.page >= slice.totalPages}
          onPress={() => onPage(slice.page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  )
}

function renderTableRowActions(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly row: Readonly<Record<string, unknown>>
  readonly rowId: number
  readonly ctx: EvalContext
  readonly disabled: boolean
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { block, row, rowId, ctx, disabled, callbacks } = options
  const rowCtx: EvalContext = { ...ctx, item: row }
  const hasRowAction =
    block.rowActions !== undefined ||
    (block.selectStateKey !== undefined && block.rowActionLabel !== undefined)
  const rowActionDisabled =
    disabled ||
    (block.rowActionDisabled !== undefined && evaluatePredicate(block.rowActionDisabled, rowCtx))
  const rowButtons = block.rowButtons ?? []
  const showDelete =
    callbacks.editor === undefined &&
    block.allowDeleteRow === true &&
    callbacks.onDeleteTableRow !== undefined
  return (
    <div mix={rowActionGroup}>
      {hasRowAction ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={rowActionDisabled}
          onPress={() => {
            if (block.selectStateKey !== undefined) {
              callbacks.onSetState(block.selectStateKey, row)
              callbacks.onSetState(uiStateKey.tableActiveRow(block.id), rowId)
            }
            if (block.rowActions !== undefined) {
              callbacks.onRunActions(block.rowActions, row)
            }
          }}
        >
          {block.rowActionLabel ?? 'Select'}
        </Button>
      ) : null}
      {rowButtons.map((btn) => {
        if (btn.visible !== undefined && !evaluatePredicate(btn.visible, rowCtx)) {
          return null
        }
        const btnDisabled =
          disabled || (btn.disabled !== undefined && evaluatePredicate(btn.disabled, rowCtx))
        return (
          <Button
            key={btn.id}
            size="sm"
            variant={btn.variant ?? 'secondary'}
            disabled={btnDisabled}
            onPress={() => {
              if (block.selectStateKey !== undefined) {
                callbacks.onSetState(block.selectStateKey, row)
                callbacks.onSetState(uiStateKey.tableActiveRow(block.id), rowId)
              }
              callbacks.onRunActions(btn.actions, row)
            }}
          >
            {btn.label}
          </Button>
        )
      })}
      {showDelete ? (
        <button
          type="button"
          disabled={disabled}
          aria-label={`Remove row ${rowId + 1}`}
          mix={[
            removeRowBtn,
            on('click', () => callbacks.onDeleteTableRow?.(block.rowsPath, rowId)),
          ]}
        >
          <Icon name="trash" size={13} />
          <span>Remove</span>
        </button>
      ) : null}
    </div>
  )
}

function renderRowBulkStatusCell(
  outcome: BulkRowOutcome | undefined,
  cellDensity: ReturnType<typeof css> | undefined,
): RemixNode {
  if (outcome === undefined) {
    return (
      <td mix={[tdStyle, cellDensity]}>
        <span mix={muted}>—</span>
      </td>
    )
  }
  let toneVal: Tone = 'warning'
  let iconVal: IconName = 'alert'
  let labelVal = 'Unconfirmed'
  if (outcome.status === 'success') {
    toneVal = 'success'
    iconVal = 'check'
    labelVal = 'Done'
  } else if (outcome.status === 'failure') {
    toneVal = 'danger'
    iconVal = 'x'
    labelVal = 'Failed'
  }
  return (
    <td mix={[tdStyle, cellDensity]} title={outcome.message}>
      <StatusBadge tone={toneVal} icon={iconVal} label={labelVal} />
    </td>
  )
}

function rowRuleStyleForTone(tone: TableRowRuleSpec['tone'] | undefined) {
  if (tone === 'danger') {
    return trRuleDanger
  }
  if (tone === 'warning') {
    return trRuleWarning
  }
  if (tone === 'success') {
    return trRuleSuccess
  }
  return tone === 'info' ? trRuleInfo : undefined
}

function isRowActivelySelected(
  row: Readonly<Record<string, unknown>>,
  selectedValue: unknown,
  rowId: number,
  activeRaw: unknown,
  allAddressed: readonly AddressedRow[],
): boolean {
  if (selectedValue === undefined || selectedValue === null || typeof selectedValue !== 'object') {
    return false
  }
  if (row === selectedValue) {
    return true
  }
  if (typeof activeRaw !== 'number' || allAddressed.some((c) => c.row === selectedValue)) {
    return false
  }
  return rowId === activeRaw
}

function isInteractiveRowTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false
  }
  return target.closest('button, input, select, textarea, a, label') !== null
}

function activateTableRowSelection(
  block: Extract<StackBlock, { kind: 'table' }>,
  row: Readonly<Record<string, unknown>>,
  rowId: number,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): void {
  const rowCtx: EvalContext = { ...ctx, item: row }
  if (block.rowActionDisabled !== undefined && evaluatePredicate(block.rowActionDisabled, rowCtx)) {
    return
  }
  if (block.selectStateKey !== undefined) {
    callbacks.onSetState(block.selectStateKey, row)
    callbacks.onSetState(uiStateKey.tableActiveRow(block.id), rowId)
  }
  if (block.rowActions !== undefined) {
    callbacks.onRunActions(block.rowActions, row)
  }
}

function handleTableRowKeyDown(
  event: KeyboardEvent,
  block: Extract<StackBlock, { kind: 'table' }>,
  row: Readonly<Record<string, unknown>>,
  rowId: number,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): void {
  if (isInteractiveRowTarget(event.target)) {
    return
  }
  const tr = event.currentTarget as HTMLElement | null
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    ;(tr?.nextElementSibling as HTMLElement | null)?.focus()
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    ;(tr?.previousElementSibling as HTMLElement | null)?.focus()
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    activateTableRowSelection(block, row, rowId, ctx, callbacks)
  }
}

function resolveTableRowMeta(
  block: Extract<StackBlock, { kind: 'table' }>,
  row: Readonly<Record<string, unknown>>,
  rowId: number,
  ctx: EvalContext,
  disabled: boolean,
  sel: ReturnType<typeof buildTableSelectionTools>,
  callbacks: BlockCallbacks,
) {
  const matchedRule = matchTableRowRule(block.rowRules, { ...ctx, item: row })
  const selectedVal =
    block.selectStateKey !== undefined ? readPath(ctx.state, block.selectStateKey) : undefined
  const activeRaw = readPath(ctx.state, uiStateKey.tableActiveRow(block.id))
  const activelySelected =
    callbacks.editor === undefined &&
    isRowActivelySelected(row, selectedVal, rowId, activeRaw, sel.view.allAddressedRows)
  const clickable =
    !disabled &&
    !callbacks.inspectMode &&
    (block.selectStateKey !== undefined || block.rowActions !== undefined)
  const rowKey = sel.view.addressByRow.get(row)?.rowKey ?? rowId
  return { matchedRule, activelySelected, clickable, rowKey }
}

function buildRowStateMix(options: {
  readonly tone: TableRowRuleSpec['tone'] | undefined
  readonly edited: boolean
  readonly checked: boolean
  readonly activelySelected: boolean
  readonly clickable: boolean
}) {
  return [
    trStyle,
    rowRuleStyleForTone(options.tone),
    options.edited ? trEdited : undefined,
    options.checked ? trChecked : undefined,
    options.activelySelected ? trActiveSelected : undefined,
    options.clickable ? trClickable : undefined,
  ]
}

function handleTableRowClick(
  event: MouseEvent,
  clickable: boolean,
  block: Extract<StackBlock, { kind: 'table' }>,
  row: Readonly<Record<string, unknown>>,
  rowId: number,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): void {
  if (clickable && !isInteractiveRowTarget(event.target)) {
    activateTableRowSelection(block, row, rowId, ctx, callbacks)
  }
}

function renderRowCheckboxCell(
  showCheckboxes: boolean,
  rowId: number,
  checked: boolean,
  disabled: boolean,
  cellDensity: ReturnType<typeof css> | undefined,
  onToggleCheck: () => void,
): RemixNode {
  if (!showCheckboxes) {
    return null
  }
  return (
    <td mix={[tdStyle, cellDensity, checkboxCell]}>
      <Checkbox
        ariaLabel={`Select row ${rowId + 1}`}
        checked={checked}
        disabled={disabled}
        stopPropagation
        onChange={onToggleCheck}
      />
    </td>
  )
}

function resolveRowAriaSelected(
  clickable: boolean,
  activelySelected: boolean,
): 'true' | 'false' | undefined {
  if (!clickable) {
    return undefined
  }
  return activelySelected ? 'true' : 'false'
}

function renderTableRow(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly visibleColumns: readonly TableColumnSpec[]
  readonly compact: boolean
  readonly row: Readonly<Record<string, unknown>>
  readonly rowId: number
  readonly ctx: EvalContext
  readonly hasAction: boolean
  readonly showCheckboxes: boolean
  readonly showBulkStatus: boolean
  readonly bulkOutcome?: BulkRowOutcome | undefined
  readonly edited: boolean
  readonly checked: boolean
  readonly onToggleCheck: () => void
  readonly sel: ReturnType<typeof buildTableSelectionTools>
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const {
    block,
    visibleColumns,
    compact,
    row,
    rowId,
    ctx,
    hasAction,
    showCheckboxes,
    showBulkStatus,
    bulkOutcome,
    edited,
    checked,
    onToggleCheck,
    sel,
    callbacks,
  } = options
  const disabled = callbacks.busy || callbacks.editor !== undefined
  const cellDensity = compact ? tdCompact : undefined
  const { matchedRule, activelySelected, clickable, rowKey } = resolveTableRowMeta(
    block,
    row,
    rowId,
    ctx,
    disabled,
    sel,
    callbacks,
  )
  const stateMix = buildRowStateMix({
    tone: matchedRule?.tone,
    edited,
    checked,
    activelySelected,
    clickable,
  })
  return (
    <tr
      key={rowKey}
      data-row=""
      data-edited={edited ? 'true' : undefined}
      data-selected={activelySelected ? 'true' : undefined}
      aria-selected={resolveRowAriaSelected(clickable, activelySelected)}
      data-row-tone={matchedRule?.tone}
      title={matchedRule?.label}
      tabIndex={clickable ? 0 : undefined}
      mix={[
        ...stateMix,
        on('click', (event) =>
          handleTableRowClick(event, clickable, block, row, rowId, ctx, callbacks),
        ),
        on('keydown', (event) => {
          if (clickable) {
            handleTableRowKeyDown(event, block, row, rowId, ctx, callbacks)
          }
        }),
      ]}
    >
      {renderRowCheckboxCell(showCheckboxes, rowId, checked, disabled, cellDensity, onToggleCheck)}
      {visibleColumns.map((column) => (
        <td
          key={column.key}
          mix={[tdStyle, cellDensity, isNumericFormat(column.format) ? tdNumeric : undefined]}
        >
          {renderCell(block, column, row, rowId, sel, callbacks)}
        </td>
      ))}
      {showBulkStatus ? renderRowBulkStatusCell(bulkOutcome, cellDensity) : null}
      {hasAction ? (
        <td mix={[tdStyle, cellDensity]}>
          {renderTableRowActions({ block, row, rowId, ctx, disabled, callbacks })}
        </td>
      ) : null}
    </tr>
  )
}

function computeTableView(
  block: Extract<StackBlock, { kind: 'table' }>,
  allRows: readonly Readonly<Record<string, unknown>>[] | undefined,
  ctx: EvalContext,
  isEditor: boolean,
  prefs: TableViewPrefs,
  localePrefs?: JdeLocalePreferences,
): ResolvedTableView {
  return resolveTableView({ block, state: ctx.state, allRows, prefs, isEditor, localePrefs })
}

function buildTableSelectionTools(
  block: Extract<StackBlock, { kind: 'table' }>,
  view: ResolvedTableView,
  slice: PaginatedSlice<AddressedRow>,
  vp: ReturnType<typeof resolveTableViewPrefsState>,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
) {
  const isEditor = callbacks.editor !== undefined
  const selectKey = `__selected_${block.id}`
  const groups = isEditor ? [] : (view.groups ?? [])
  const { activeGroupBy } = vp
  const grp = buildTableGroupState({ block, groups, activeGroupBy, ctx, callbacks })
  const isHandheld = callbacks.viewport === 'handheld' && !isEditor
  const shown = isHandheld ? [] : grp.groups
  const { addressByRow: byRow, allAddressedRows: all, rows } = view
  const visibleIds = resolveDisplayedRowIds(shown, grp.collapsedGroups, slice.items, byRow)
  const validIds = new Set(all.map((e) => e.sourceIndex))
  const rawSel = [...readSelectedRowIds(ctx.state, selectKey)]
  const selectedIds = new Set(rawSel.filter((id) => validIds.has(id)))
  const allVisibleChecked = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id))
  const someVisibleChecked = !allVisibleChecked && visibleIds.some((id) => selectedIds.has(id))
  const picked = all.filter((e) => selectedIds.has(e.sourceIndex)).map((e) => e.row)
  const selectedRows = callbacks.inspectMode ? [] : picked
  const atLast = grp.isGrouped ? visibleIds.length === rows.length : slice.page >= slice.totalPages
  const canAppend =
    view.filterSelection.kind === 'none' &&
    !view.searchQuery.trim() &&
    !view.activeQbeCount &&
    atLast
  const validation = buildTableValidationModel(block.columns, all, ctx, isEditor)

  const toggleRow = (id: number) => {
    const next = new Set(selectedIds)
    if (next.has(id)) {
      next.delete(id)
    } else {
      next.add(id)
    }
    callbacks.onSetState(selectKey, [...next])
  }

  const toggleAllVisible = () => {
    const next = new Set(selectedIds)
    for (const id of visibleIds) {
      if (allVisibleChecked) {
        next.delete(id)
      } else {
        next.add(id)
      }
    }
    callbacks.onSetState(selectKey, [...next])
  }

  return {
    selectKey,
    grp,
    isHandheld,
    vp,
    view,
    canAppend,
    validation,
    visibleIds,
    selectedIds,
    allVisibleChecked,
    someVisibleChecked,
    selectedRows,
    toggleRow,
    toggleAllVisible,
  }
}

function summaryPrefix(
  summary: NonNullable<TableColumnSpec['summary']>,
  formatted: string,
): string {
  if (formatted === MIXED_CURRENCIES_LABEL) {
    return ''
  }
  if (summary === 'avg') {
    return 'Avg '
  }
  if (summary === 'count') {
    return 'Count '
  }
  return ''
}

function renderTableSummaryCell(
  col: TableColumnSpec,
  idx: number,
  filteredRows: readonly Readonly<Record<string, unknown>>[],
  localePrefs?: JdeLocalePreferences,
): RemixNode {
  if (col.summary === undefined) {
    return (
      <td key={col.key} mix={tfootCell}>
        {idx === 0 ? <span mix={tfootLabel}>Total</span> : null}
      </td>
    )
  }
  const formatted = formatColumnSummaryValue(col, filteredRows, localePrefs)
  return (
    <td key={col.key} mix={[tfootCell, isNumericFormat(col.format) ? tdNumeric : undefined]}>
      <strong>{`${summaryPrefix(col.summary, formatted)}${formatted}`}</strong>
    </td>
  )
}

function renderTableSummaryFooter(options: {
  readonly visibleColumns: readonly TableColumnSpec[]
  readonly filteredRows: readonly Readonly<Record<string, unknown>>[]
  readonly localePrefs?: JdeLocalePreferences | undefined
  readonly showCheckboxes: boolean
  readonly showBulkStatus: boolean
  readonly hasAction: boolean
}): RemixNode {
  const { visibleColumns, filteredRows, showCheckboxes, showBulkStatus, hasAction } = options
  if (!visibleColumns.some((col) => col.summary !== undefined)) {
    return null
  }
  return (
    <tfoot>
      <tr mix={tfootRow}>
        {showCheckboxes ? <td mix={tfootCell} /> : null}
        {visibleColumns.map((col, idx) =>
          renderTableSummaryCell(col, idx, filteredRows, options.localePrefs),
        )}
        {showBulkStatus ? <td mix={tfootCell} /> : null}
        {hasAction ? <td mix={tfootCell} /> : null}
      </tr>
    </tfoot>
  )
}

function buildBulkOutcomeLookup(
  callbacks: BlockCallbacks,
  filteredRows: readonly Readonly<Record<string, unknown>>[],
): {
  readonly outcomeByRow: ReadonlyMap<Readonly<Record<string, unknown>>, BulkRowOutcome>
  readonly showBulkStatus: boolean
} {
  const outcomeByRow = new Map<Readonly<Record<string, unknown>>, BulkRowOutcome>()
  if (callbacks.editor === undefined && callbacks.bulkOutcomes !== undefined) {
    for (const outcome of callbacks.bulkOutcomes) {
      outcomeByRow.set(outcome.row, outcome)
    }
  }
  const showBulkStatus =
    callbacks.editor === undefined &&
    outcomeByRow.size > 0 &&
    filteredRows.some((row) => outcomeByRow.has(row))
  return { outcomeByRow, showBulkStatus }
}

function qbePlaceholderForFormat(format: TableColumnSpec['format']): string {
  if (format === 'date') {
    return '> 12/01/2026'
  }
  return isNumericFormat(format) ? '>0 / =100' : 'Filter…'
}

function renderTableQbeRow(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly visibleColumns: readonly TableColumnSpec[]
  readonly qbeOpen: boolean
  readonly qbeKey: string
  readonly qbeFilters: Readonly<Record<string, string>>
  readonly showCheckboxes: boolean
  readonly showBulkStatus: boolean
  readonly hasAction: boolean
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const {
    block,
    visibleColumns,
    qbeOpen,
    qbeKey,
    qbeFilters,
    showCheckboxes,
    showBulkStatus,
    hasAction,
    callbacks,
  } = options
  if (!qbeOpen || callbacks.editor !== undefined) {
    return null
  }
  return (
    <tr mix={qbeRowStyle}>
      {showCheckboxes ? <th scope="col" mix={qbeCell} /> : null}
      {visibleColumns.map((col) => {
        const val = qbeFilters[col.key] ?? ''
        return (
          <th key={`qbe-${col.key}`} scope="col" mix={qbeCell}>
            <TextInput
              type="search"
              size="xs"
              dataQbeCol={col.key}
              ariaLabel={`QBE filter ${col.label} in ${block.title}`}
              placeholder={qbePlaceholderForFormat(col.format)}
              value={val}
              onChange={(nextVal) =>
                callbacks.onSetState(qbeKey, {
                  ...qbeFilters,
                  [col.key]: nextVal,
                })
              }
            />
          </th>
        )
      })}
      {showBulkStatus ? <th scope="col" mix={qbeCell} /> : null}
      {hasAction ? <th scope="col" mix={qbeCell} /> : null}
    </tr>
  )
}

function countTableSpanCols(
  colCount: number,
  showCheckboxes: boolean,
  showBulkStatus: boolean,
  hasAction: boolean,
): number {
  return colCount + Number(showCheckboxes) + Number(showBulkStatus) + Number(hasAction)
}

function readCollapsedGroups(
  state: Readonly<Record<string, unknown>>,
  key: string,
): ReadonlySet<string> {
  const raw = readPath(state, key)
  if (!Array.isArray(raw)) {
    return new Set()
  }
  return new Set(raw.filter((item): item is string => typeof item === 'string'))
}

function renderTableGroupHeaderActions(
  block: Extract<StackBlock, { kind: 'table' }>,
  group: TableRowGroup,
  activeGroupBy: string,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const actions = block.groupHeader?.actions ?? []
  if (actions.length === 0) {
    return null
  }
  const groupItem = buildGroupActionItem(group, activeGroupBy)
  const groupCtx: EvalContext = { ...ctx, item: groupItem }
  const visibleButtons = actions.filter(
    (btn) => btn.visible === undefined || evaluatePredicate(btn.visible, groupCtx),
  )
  if (visibleButtons.length === 0) {
    return null
  }
  return (
    <span mix={groupActionsWrap}>
      {visibleButtons.map((btn) => {
        const disabled =
          callbacks.busy ||
          (btn.disabled !== undefined && evaluatePredicate(btn.disabled, groupCtx))
        return (
          <Button
            key={btn.id}
            size="sm"
            variant={btn.variant ?? 'secondary'}
            disabled={disabled}
            onPress={() => callbacks.onRunActions(btn.actions, groupItem)}
          >
            {callbacks.t ? callbacks.t(`button.${btn.id}.label`, btn.label) : btn.label}
          </Button>
        )
      })}
    </span>
  )
}

function firstSub(c: TableColumnSpec | undefined, g: TableRowGroup, i: number, chk: boolean) {
  const s = i === 0 && !chk && c ? g.subtotals[c.key] : undefined
  return c?.summary && s ? `${c.label}: ${summaryPrefix(c.summary, s)}${s}` : ''
}

function renderTableGroupHeaderRow(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly group: TableRowGroup
  readonly activeGroupBy: string
  readonly groupColLabel: string
  readonly collapsed: boolean
  readonly visibleColumns: readonly TableColumnSpec[]
  readonly showCheckboxes: boolean
  readonly showBulkStatus: boolean
  readonly hasAction: boolean
  readonly ctx: EvalContext
  readonly callbacks: BlockCallbacks
  readonly onToggle: () => void
}): RemixNode {
  const {
    block,
    group,
    activeGroupBy,
    groupColLabel,
    collapsed,
    visibleColumns,
    showCheckboxes,
    showBulkStatus,
    hasAction,
    ctx,
    callbacks,
    onToggle,
  } = options
  const rowWord = group.rows.length === 1 ? 'row' : 'rows'
  const aggregates = computeGroupHeaderAggregates(group, block.groupHeader?.aggregates)
  const firstSummaryIdx = visibleColumns.findIndex((col) => group.subtotals[col.key] !== undefined)
  const firstLabel = firstSub(visibleColumns[0], group, firstSummaryIdx, showCheckboxes)
  const labelSpan =
    firstSummaryIdx === -1
      ? countTableSpanCols(visibleColumns.length, showCheckboxes, showBulkStatus, hasAction)
      : Math.max(1, firstSummaryIdx + Number(showCheckboxes))
  return (
    <tr key={`group-${group.key}`} data-group-key={group.key} mix={groupHeaderTr}>
      <td colSpan={labelSpan} mix={groupHeaderTd}>
        <div mix={groupHeaderFlex}>
          <button
            type="button"
            aria-expanded={!collapsed}
            mix={[groupToggleBtn, on('click', onToggle)]}
          >
            <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={13} />
            <span mix={groupColTag}>{`${groupColLabel}:`}</span>
            <strong mix={groupValueLabel}>{group.label}</strong>
            <span mix={groupCountPill}>{`${group.rows.length} ${rowWord}`}</span>
            {firstLabel ? <span mix={groupCountPill}>{firstLabel}</span> : null}
            {aggregates.map((agg) => (
              <span key={agg.label} mix={groupCountPill}>{`${agg.label}: ${agg.formatted}`}</span>
            ))}
          </button>
          {renderTableGroupHeaderActions(block, group, activeGroupBy, ctx, callbacks)}
        </div>
      </td>
      {firstSummaryIdx !== -1
        ? visibleColumns.slice(firstLabel ? 1 : firstSummaryIdx).map((col) => {
            const sub = group.subtotals[col.key]
            const numeric = isNumericFormat(col.format) || col.summary === 'count'
            return (
              <td key={col.key} mix={[groupSubtotalTd, numeric ? tdNumeric : undefined]}>
                {sub !== undefined && col.summary !== undefined
                  ? `${summaryPrefix(col.summary, sub)}${sub}`
                  : ''}
              </td>
            )
          })
        : null}
      {firstSummaryIdx !== -1 && showBulkStatus ? <td mix={groupSubtotalTd} /> : null}
      {firstSummaryIdx !== -1 && hasAction ? <td mix={groupSubtotalTd} /> : null}
    </tr>
  )
}

function renderGroupedTableBody(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly groups: readonly TableRowGroup[]
  readonly groupColLabel: string
  readonly collapsedGroups: ReadonlySet<string>
  readonly onToggleGroup: (groupKey: string) => void
  readonly visibleColumns: readonly TableColumnSpec[]
  readonly compact: boolean
  readonly ctx: EvalContext
  readonly hasAction: boolean
  readonly showCheckboxes: boolean
  readonly showBulkStatus: boolean
  readonly outcomeByRow: ReadonlyMap<Readonly<Record<string, unknown>>, BulkRowOutcome>
  readonly editedRowSet: ReadonlySet<number>
  readonly sel: ReturnType<typeof buildTableSelectionTools>
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const {
    block,
    groups,
    groupColLabel,
    collapsedGroups,
    onToggleGroup,
    visibleColumns,
    compact,
    ctx,
    hasAction,
    showCheckboxes,
    showBulkStatus,
    outcomeByRow,
    editedRowSet,
    sel,
    callbacks,
  } = options
  const rendered: RemixNode[] = []
  for (const group of groups) {
    const collapsed = collapsedGroups.has(group.key)
    rendered.push(
      renderTableGroupHeaderRow({
        block,
        group,
        activeGroupBy: sel.vp.activeGroupBy,
        groupColLabel,
        collapsed,
        visibleColumns,
        showCheckboxes,
        showBulkStatus,
        hasAction,
        ctx,
        callbacks,
        onToggle: () => onToggleGroup(group.key),
      }),
    )
    if (!collapsed) {
      group.rows.forEach((row, idx) => {
        const rowId = sel.view.addressByRow.get(row)?.sourceIndex ?? idx
        rendered.push(
          renderTableRow({
            block,
            visibleColumns,
            compact,
            row,
            rowId,
            ctx,
            hasAction,
            showCheckboxes,
            showBulkStatus,
            bulkOutcome: outcomeByRow.get(row),
            edited: editedRowSet.has(rowId),
            checked: sel.selectedIds.has(rowId),
            onToggleCheck: () => sel.toggleRow(rowId),
            sel,
            callbacks,
          }),
        )
      })
    }
  }
  return rendered
}

function renderTableBodyRows(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly sliceItems: readonly AddressedRow[]
  readonly groups: readonly TableRowGroup[]
  readonly groupColLabel: string
  readonly collapsedGroups: ReadonlySet<string>
  readonly onToggleGroup: (groupKey: string) => void
  readonly visibleColumns: readonly TableColumnSpec[]
  readonly compact: boolean
  readonly ctx: EvalContext
  readonly totalColSpan: number
  readonly hasAction: boolean
  readonly showCheckboxes: boolean
  readonly showBulkStatus: boolean
  readonly outcomeByRow: ReadonlyMap<Readonly<Record<string, unknown>>, BulkRowOutcome>
  readonly editedRowSet: ReadonlySet<number>
  readonly sel: ReturnType<typeof buildTableSelectionTools>
  readonly callbacks: BlockCallbacks
}): RemixNode {
  if (options.sliceItems.length === 0) {
    return (
      <tr>
        <td colSpan={options.totalColSpan} mix={[tdStyle, muted]}>
          No rows match the active column filters.
        </td>
      </tr>
    )
  }
  if (options.groups.length > 0) {
    return renderGroupedTableBody(options)
  }
  return options.sliceItems.map((entry) => {
    const { row, sourceIndex: rowId } = entry
    return renderTableRow({
      block: options.block,
      visibleColumns: options.visibleColumns,
      compact: options.compact,
      row,
      rowId,
      ctx: options.ctx,
      hasAction: options.hasAction,
      showCheckboxes: options.showCheckboxes,
      showBulkStatus: options.showBulkStatus,
      bulkOutcome: options.outcomeByRow.get(row),
      edited: options.editedRowSet.has(rowId),
      checked: options.sel.selectedIds.has(rowId),
      onToggleCheck: () => options.sel.toggleRow(rowId),
      sel: options.sel,
      callbacks: options.callbacks,
    })
  })
}

function renderTableHead(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly visibleColumns: readonly TableColumnSpec[]
  readonly activeSort: TableSortState | undefined
  readonly onToggleSort: (columnKey: string) => void
  readonly qbeOpen: boolean
  readonly qbeKey: string
  readonly qbeFilters: Readonly<Record<string, string>>
  readonly showCheckboxes: boolean
  readonly showBulkStatus: boolean
  readonly hasAction: boolean
  readonly sel: ReturnType<typeof buildTableSelectionTools>
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const {
    block,
    visibleColumns,
    activeSort,
    onToggleSort,
    qbeOpen,
    qbeKey,
    qbeFilters,
    showCheckboxes,
    showBulkStatus,
    hasAction,
    sel,
    callbacks,
  } = options
  return (
    <thead>
      <tr>
        {showCheckboxes ? (
          <th scope="col" mix={[thStyle, checkboxCell]}>
            <Checkbox
              key={sel.someVisibleChecked ? 'indet' : 'det'}
              ariaLabel={`Select all visible rows in ${block.title}`}
              checked={sel.allVisibleChecked}
              indeterminate={sel.someVisibleChecked}
              disabled={callbacks.busy}
              onChange={sel.toggleAllVisible}
            />
          </th>
        ) : null}
        {visibleColumns.map((column) =>
          renderTableHeaderCell(block, column, activeSort, onToggleSort, callbacks),
        )}
        {showBulkStatus ? (
          <th scope="col" mix={thStyle}>
            Run status
          </th>
        ) : null}
        {hasAction ? (
          <th scope="col" mix={thStyle}>
            Action
          </th>
        ) : null}
      </tr>
      {renderTableQbeRow({
        block,
        visibleColumns,
        qbeOpen,
        qbeKey,
        qbeFilters,
        showCheckboxes,
        showBulkStatus,
        hasAction,
        callbacks,
      })}
    </thead>
  )
}

function buildTableGroupState(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly groups: readonly TableRowGroup[]
  readonly activeGroupBy: string
  readonly ctx: EvalContext
  readonly callbacks: BlockCallbacks
}) {
  const { block, groups, activeGroupBy, ctx, callbacks } = options
  const collapsedKey = uiStateKey.tableCollapsedGroups(block.id)
  const collapsedGroups =
    groups.length > 0 ? readCollapsedGroups(ctx.state, collapsedKey) : new Set<string>()
  const groupColLabel =
    block.columns.find((col) => col.key === activeGroupBy)?.label ?? activeGroupBy
  const toggleGroup = (groupKey: string) => {
    const next = new Set(collapsedGroups)
    if (next.has(groupKey)) {
      next.delete(groupKey)
    } else {
      next.add(groupKey)
    }
    callbacks.onSetState(collapsedKey, [...next])
  }
  return { groups, isGrouped: groups.length > 0, collapsedGroups, groupColLabel, toggleGroup }
}

function renderTableGrid(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly visibleColumns: readonly TableColumnSpec[]
  readonly compact: boolean
  readonly filteredRows: readonly Readonly<Record<string, unknown>>[]
  readonly activeGroupBy: string
  readonly ctx: EvalContext
  readonly slice: PaginatedSlice<AddressedRow>
  readonly totalRows: number
  readonly summary: string
  readonly activeSort: TableSortState | undefined
  readonly onToggleSort: (columnKey: string) => void
  readonly qbeOpen: boolean
  readonly qbeKey: string
  readonly qbeFilters: Readonly<Record<string, string>>
  readonly pageKey: string
  readonly showCheckboxes: boolean
  readonly hasAction: boolean
  readonly sel: ReturnType<typeof buildTableSelectionTools>
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const {
    block,
    visibleColumns,
    compact,
    filteredRows,
    ctx,
    slice,
    summary,
    activeSort,
    onToggleSort,
    qbeOpen,
    qbeKey,
    qbeFilters,
    showCheckboxes,
    hasAction,
    sel,
    callbacks,
  } = options
  const editedRowSet = new Set(callbacks.editedTableRows?.[block.rowsPath] ?? [])
  const { outcomeByRow, showBulkStatus } = buildBulkOutcomeLookup(callbacks, filteredRows)
  const inspectInertBody =
    callbacks.editor === undefined && callbacks.inspectMode && callbacks.onInspectTarget
      ? inspectInner
      : undefined
  const totalColSpan = countTableSpanCols(
    visibleColumns.length,
    showCheckboxes,
    showBulkStatus,
    hasAction,
  )
  const { grp } = sel
  return (
    <>
      <ScrollingTable
        label={block.title}
        summary={summary}
        rowCount={grp.isGrouped ? filteredRows.length : slice.items.length}
      >
        <table mix={tableStyle}>
          {renderTableHead({
            block,
            visibleColumns,
            activeSort,
            onToggleSort,
            qbeOpen,
            qbeKey,
            qbeFilters,
            showCheckboxes,
            showBulkStatus,
            hasAction,
            sel,
            callbacks,
          })}
          <tbody mix={inspectInertBody}>
            {renderTableBodyRows({
              block,
              sliceItems: slice.items,
              groups: grp.groups,
              groupColLabel: grp.groupColLabel,
              collapsedGroups: grp.collapsedGroups,
              onToggleGroup: grp.toggleGroup,
              visibleColumns,
              compact,
              ctx,
              totalColSpan,
              hasAction,
              showCheckboxes,
              showBulkStatus,
              outcomeByRow,
              editedRowSet,
              sel,
              callbacks,
            })}
          </tbody>
          {renderTableSummaryFooter({
            visibleColumns,
            filteredRows,
            localePrefs: callbacks.localePrefs,
            showCheckboxes,
            showBulkStatus,
            hasAction,
          })}
        </table>
      </ScrollingTable>
    </>
  )
}

function tableSummaryLabel(rowCount: number, isPreview: boolean): string {
  const rowWord = rowCount === 1 ? 'row' : 'rows'
  const suffix = isPreview ? ' (sample preview)' : ''
  return `${rowCount.toLocaleString()} ${rowWord}${suffix}`
}

function tableHasActionColumn(
  block: Extract<StackBlock, { kind: 'table' }>,
  isEditor: boolean,
  callbacks: BlockCallbacks,
): boolean {
  if (
    block.rowActions !== undefined ||
    (block.selectStateKey !== undefined && block.rowActionLabel !== undefined)
  ) {
    return true
  }
  if (block.rowButtons !== undefined && block.rowButtons.length > 0) {
    return true
  }
  return !isEditor && block.allowDeleteRow === true && callbacks.onDeleteTableRow !== undefined
}

function renderEditorEmptyColumnBar(
  block: Extract<StackBlock, { kind: 'table' }>,
  callbacks: BlockCallbacks,
): RemixNode {
  const editor = callbacks.editor
  if (!editor) {
    return null
  }
  return (
    <div mix={tableTopBar}>
      <div mix={emptyEditorColChips}>
        {block.columns.map((col) => (
          <button
            key={col.key}
            type="button"
            mix={[
              emptyEditorColChip,
              on('click', (event) => {
                event.stopPropagation()
                editor.onSelectColumn?.(callbacks.cardId, block.id, col.key)
              }),
            ]}
          >
            {col.label}
          </button>
        ))}
      </div>
      {editor.onQuickAddColumn ? (
        <Button
          size="sm"
          variant="ghost"
          onPress={() => editor.onQuickAddColumn?.(callbacks.cardId, block.id)}
        >
          + Add column
        </Button>
      ) : null}
    </div>
  )
}

function renderEmptyTableBlock(
  block: Extract<StackBlock, { kind: 'table' }>,
  isEditor: boolean,
  callbacks: BlockCallbacks,
): RemixNode {
  const canAdd = !isEditor && !callbacks.inspectMode && block.allowAddRow && callbacks.onAddTableRow
  const revertBtn = renderTableRevertButton(block, isEditor, callbacks)
  const statusVm = resolveTableStatusViewModel({
    block,
    totalRowCount: 0,
    visibleRowCount: 0,
    busy: !isEditor && callbacks.busy,
    hasLoadError: callbacks.hasLoadError,
  })
  return (
    <section
      key={block.id}
      aria-label={block.title || 'Empty table'}
      aria-busy={statusVm.refreshing ? 'true' : undefined}
      mix={[card, emptyRowWrap]}
    >
      {block.title.trim() !== '' ? <h3 mix={factsTitle}>{block.title}</h3> : null}
      {isEditor ? renderEditorEmptyColumnBar(block, callbacks) : null}
      <p mix={[muted, emptyState]}>{statusVm.emptyMessage}</p>
      {canAdd || revertBtn !== null ? (
        <div mix={actionRow}>
          {canAdd ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={callbacks.busy}
              onPress={() => callbacks.onAddTableRow?.(block.rowsPath, block.newRowTemplate)}
            >
              + Add row
            </Button>
          ) : null}
          {revertBtn}
        </div>
      ) : null}
    </section>
  )
}

function resolveTableViewPrefsState(
  block: Extract<StackBlock, { kind: 'table' }>,
  ctx: EvalContext,
  isEditor: boolean,
  callbacks: BlockCallbacks,
) {
  const prefsKey = uiStateKey.tablePrefs(block.id)
  const viewOpenKey = uiStateKey.tableViewOpen(block.id)
  const tableKey = `${callbacks.specId ?? 'stack'}:${block.id}`
  if (isEditor) {
    return {
      prefsKey,
      viewOpenKey,
      tableKey,
      prefs: EMPTY_TABLE_VIEW_PREFS,
      activeGroupBy: '',
      visibleColumns: block.columns,
      viewOpen: false,
      hasCustomView: false,
    }
  }
  const statePrefs = readPath(ctx.state, prefsKey) as TableViewPrefs | undefined
  const prefs = statePrefs ?? loadTableViewPrefs(ctx.user.userId, tableKey)
  const hiddenSet = new Set(prefs.hiddenKeys)
  const filteredCols = block.columns.filter((col) => !hiddenSet.has(col.key))
  const activeGroupBy = prefs.groupBy !== undefined ? prefs.groupBy : (block.groupBy ?? '')
  const hasCustomView =
    prefs.compact ||
    prefs.hiddenKeys.length > 0 ||
    prefs.sort !== undefined ||
    prefs.groupBy !== undefined
  return {
    prefsKey,
    viewOpenKey,
    tableKey,
    prefs,
    activeGroupBy,
    visibleColumns: filteredCols.length > 0 ? filteredCols : block.columns,
    viewOpen: readPath(ctx.state, viewOpenKey) === true,
    hasCustomView,
  }
}

function renderPasteStatusNotice(pasteMsg: string, onDismiss: () => void): RemixNode {
  if (pasteMsg === '') {
    return null
  }
  return (
    <div mix={pasteNoticeRow} role="status" aria-live="polite">
      <Icon name="check" size={13} color={color.successText} />
      <span>{pasteMsg}</span>
      <button
        type="button"
        aria-label="Dismiss paste notice"
        mix={[pasteDismissBtn, on('click', onDismiss)]}
      >
        <Icon name="x" size={12} />
      </button>
    </div>
  )
}

function renderGridValidationBar(
  blockId: string,
  errors: readonly TableCellValidationError[],
): RemixNode {
  const first = errors[0]
  if (first === undefined) {
    return null
  }
  const noun = errors.length === 1 ? 'grid error' : 'grid errors'
  return (
    <div mix={gridValidationBar} role="alert">
      <span mix={gridValidationText}>
        <Icon name="alert" size={14} color={color.dangerText} />
        <strong>{`${errors.length} ${noun}:`}</strong>
        <span>{`Row ${first.rowIndex + 1} · ${first.message}`}</span>
      </span>
      <Button
        size="sm"
        variant="ghost"
        onPress={() => {
          const el = findGridCell(document, `${blockId}:${first.rowIndex}:${first.columnKey}`)
          el?.focus()
          if (el && typeof el.scrollIntoView === 'function') {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }
        }}
      >
        Jump to first
      </Button>
    </div>
  )
}

function renderTableRuntimeBanners(
  block: Extract<StackBlock, { kind: 'table' }>,
  gridErrors: readonly TableCellValidationError[],
  ctx: EvalContext,
  isEditor: boolean,
  callbacks: BlockCallbacks,
): RemixNode {
  if (isEditor) {
    return null
  }
  const pasteMsgKey = uiStateKey.tablePasteMsg(block.id)
  const pasteMsg = formatDisplayValue(readPath(ctx.state, pasteMsgKey))
  return (
    <>
      {renderPasteStatusNotice(pasteMsg, () => callbacks.onSetState(pasteMsgKey, ''))}
      {renderGridValidationBar(block.id, gridErrors)}
    </>
  )
}

function createTablePrefHandlers(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly userId: string
  readonly vp: ReturnType<typeof resolveTableViewPrefsState>
  readonly view: ReturnType<typeof computeTableView>
  readonly callbacks: BlockCallbacks
}) {
  const { block, userId, vp, view, callbacks } = options
  const savePrefs = (next: TableViewPrefs) => {
    saveTableViewPrefs(userId, vp.tableKey, next)
    callbacks.onSetState(vp.prefsKey, next)
  }
  const onToggleSort = (columnKey: string) => {
    const nextSort = nextTableSort(view.activeSort, columnKey)
    callbacks.onSetState(view.sortKey, nextSort ?? null)
    savePrefs({ ...vp.prefs, sort: nextSort })
  }
  const onToggleQbe = () => {
    const nextQbe = !view.qbeOpen
    callbacks.onSetState(view.qbeOpenKey, nextQbe)
    savePrefs({ ...vp.prefs, qbeOpen: nextQbe })
  }
  const onResetPrefs = () => {
    resetTableViewPrefs(userId, vp.tableKey)
    callbacks.onSetState(vp.prefsKey, EMPTY_TABLE_VIEW_PREFS)
    callbacks.onSetState(view.sortKey, null)
    callbacks.onSetState(view.qbeOpenKey, block.qbeRow === true)
    callbacks.onSetState(vp.viewOpenKey, false)
  }
  return { savePrefs, onToggleSort, onToggleQbe, onResetPrefs }
}

function renderTableOptionalPanels(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly ctx: EvalContext
  readonly fillOpen: boolean
  readonly fillOpenKey: string
  readonly filteredRowIds: ReadonlySet<number>
  readonly vp: ReturnType<typeof resolveTableViewPrefsState>
  readonly handlers: ReturnType<typeof createTablePrefHandlers>
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { block, ctx, fillOpen, fillOpenKey, filteredRowIds, vp, handlers, callbacks } = options
  return (
    <>
      {fillOpen && !callbacks.inspectMode && block.bulkAction === undefined
        ? renderBulkFillControls({
            block,
            ctx,
            selectedIds: filteredRowIds,
            labelPrefix: 'Fill filtered:',
            onApplied: () => callbacks.onSetState(fillOpenKey, false),
            callbacks,
          })
        : null}
      {vp.viewOpen
        ? renderTableViewPanel({
            block,
            prefs: vp.prefs,
            activeGroupBy: vp.activeGroupBy,
            onSavePrefs: handlers.savePrefs,
            onResetPrefs: handlers.onResetPrefs,
          })
        : null}
    </>
  )
}

function renderTableBodySection(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly isEditor: boolean
  readonly isPreview: boolean
  readonly vp: ReturnType<typeof resolveTableViewPrefsState>
  readonly view: ReturnType<typeof computeTableView>
  readonly slice: ReturnType<typeof paginateRows<AddressedRow>>
  readonly ctx: EvalContext
  readonly handlers: ReturnType<typeof createTablePrefHandlers>
  readonly pageKey: string
  readonly sel: ReturnType<typeof buildTableSelectionTools>
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { block, isEditor, isPreview, vp, view, slice, ctx, handlers, pageKey, sel, callbacks } =
    options
  if (view.rows.length === 0 && !view.qbeOpen) {
    const statusVm = resolveTableStatusViewModel({
      block,
      totalRowCount: 1,
      visibleRowCount: 0,
      searchQuery: view.searchQuery,
      busy: !isEditor && callbacks.busy,
      hasLoadError: callbacks.hasLoadError,
    })
    return <p mix={[muted, emptyState]}>{statusVm.emptyMessage}</p>
  }
  if (callbacks.viewport === 'handheld' && !isEditor) {
    return renderHandheldTableCards(block, vp.visibleColumns, slice.items, ctx, callbacks)
  }
  return renderTableGrid({
    block,
    visibleColumns: vp.visibleColumns,
    compact: vp.prefs.compact,
    filteredRows: view.rows,
    activeGroupBy: vp.activeGroupBy,
    ctx,
    slice,
    totalRows: view.rows.length,
    summary: tableSummaryLabel(view.rows.length, isPreview),
    activeSort: view.activeSort,
    onToggleSort: handlers.onToggleSort,
    qbeOpen: view.qbeOpen,
    qbeKey: view.qbeKey,
    qbeFilters: view.qbeFilters,
    pageKey,
    showCheckboxes: !isEditor && !callbacks.inspectMode && block.bulkAction !== undefined,
    hasAction: tableHasActionColumn(block, isEditor, callbacks),
    sel,
    callbacks,
  })
}

function resolveEditorTableRows(
  block: Extract<StackBlock, { kind: 'table' }>,
  liveRows: readonly Readonly<Record<string, unknown>>[],
  editor: BlockCallbacks['editor'],
): {
  readonly allRows: readonly Readonly<Record<string, unknown>>[]
  readonly isPreview: boolean
} {
  if (editor === undefined) {
    return { allRows: liveRows, isPreview: false }
  }
  if (editor.previewScenario === 'empty' || editor.previewScenario === 'error') {
    return { allRows: [], isPreview: false }
  }
  const hasExplicitState =
    editor.previewState !== undefined &&
    Object.prototype.hasOwnProperty.call(editor.previewState, block.rowsPath)
  if (hasExplicitState || liveRows.length > 0) {
    return { allRows: liveRows, isPreview: false }
  }
  if (editor.previewScenario === 'dense') {
    return { allRows: makeDensePreviewRows(block.columns, 25), isPreview: true }
  }
  return { allRows: makePreviewRows(block.columns), isPreview: true }
}

export function renderTableBlock(
  block: Extract<StackBlock, { kind: 'table' }>,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const isEditor = callbacks.editor !== undefined
  const liveRows = toRowRecords(readPath(ctx.state, block.rowsPath))
  const { allRows, isPreview } = resolveEditorTableRows(block, liveRows, callbacks.editor)
  if (allRows.length === 0) {
    return renderEmptyTableBlock(block, isEditor, callbacks)
  }
  const vp = resolveTableViewPrefsState(block, ctx, isEditor, callbacks)
  const previewRows = isPreview ? allRows : undefined
  const view = computeTableView(block, previewRows, ctx, isEditor, vp.prefs, callbacks.localePrefs)
  const pageKey = uiStateKey.tablePage(block.id)
  const fillOpenKey = uiStateKey.tableFillOpen(block.id)
  const fillOpen = !isEditor && readPath(ctx.state, fillOpenKey) === true
  const rawPage = Number(readPath(ctx.state, pageKey))
  const slice = paginateRows(
    view.addressedRows,
    rawPage > 0 ? rawPage : 1,
    isEditor ? 0 : (block.pageSize ?? 25),
  )
  const sel = buildTableSelectionTools(block, view, slice, vp, ctx, callbacks)
  const filteredRowIds = new Set(view.addressedRows.map((entry) => entry.sourceIndex))
  const onPage = (p: number) => callbacks.onSetState(pageKey, p)
  const handlers = createTablePrefHandlers({
    block,
    userId: ctx.user.userId,
    vp,
    view,
    callbacks,
  })

  return (
    <div key={block.id} mix={stackGap}>
      {renderTableControls({
        block,
        visibleColumns: vp.visibleColumns,
        allRows,
        visibleRows: view.rows,
        filterOptions: view.filterOptions,
        activeFilterEncoded: view.activeFilterEncoded,
        filterKey: view.filterKey,
        searchQuery: view.searchQuery,
        searchKey: view.searchKey,
        qbeOpen: view.qbeOpen,
        onToggleQbe: handlers.onToggleQbe,
        qbeKey: view.qbeKey,
        activeQbeCount: view.activeQbeCount,
        fillOpen,
        fillOpenKey,
        viewOpen: vp.viewOpen,
        viewOpenKey: vp.viewOpenKey,
        hasCustomView: vp.hasCustomView,
        selectedRows: sel.selectedRows,
        selectKey: sel.selectKey,
        callbacks,
      })}
      {renderTableRuntimeBanners(block, sel.validation.errors, ctx, isEditor, callbacks)}
      {renderTableOptionalPanels({
        block,
        ctx,
        fillOpen,
        fillOpenKey,
        filteredRowIds,
        vp,
        handlers,
        callbacks,
      })}
      {renderBulkSelectionBar({
        block,
        ctx,
        selectedIds: sel.selectedIds,
        selectedRows: sel.selectedRows,
        selectKey: sel.selectKey,
        callbacks,
      })}
      {renderTableBodySection({
        block,
        isEditor,
        isPreview,
        vp,
        view,
        slice,
        ctx,
        handlers,
        pageKey,
        sel,
        callbacks,
      })}
      {view.rows.length > 0 && (sel.isHandheld || !sel.grp.isGrouped)
        ? renderPaginationFooter({ slice, totalRows: view.rows.length, onPage })
        : null}
      {renderTableLoadMoreFooter(block.rowsPath, isEditor, callbacks)}
    </div>
  )
}

function renderTableLoadMoreFooter(
  rowsPath: string,
  isEditor: boolean,
  callbacks: BlockCallbacks,
): RemixNode {
  if (isEditor || !callbacks.hasMoreRows?.(rowsPath)) {
    return null
  }
  return (
    <div mix={css({ display: 'flex', justifyContent: 'flex-end', paddingTop: '8px' })}>
      <Button
        size="sm"
        variant="secondary"
        disabled={callbacks.busy}
        onPress={() => callbacks.onLoadMoreRows?.(rowsPath)}
      >
        Load more from EnterpriseOne
      </Button>
    </div>
  )
}
