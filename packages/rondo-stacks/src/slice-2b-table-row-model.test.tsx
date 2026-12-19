// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { uiStateKey } from './block-viewmodels.ts'
import { renderTableBlock } from './blocks/TableBlock.tsx'
import type { BlockCallbacks } from './blocks/block-types.ts'
import { createMemoryStackRuntimeEnv } from './bulk-recovery.ts'
import type { EvalContext } from './eval.ts'
import type { StackBlock, StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'
import { collectTableValidationErrors } from './table-utils.ts'

const sheetProto = CSSStyleSheet.prototype as unknown as {
  insertRule: (rule: string, index?: number) => number
}
const rawInsertRule = Reflect.get(sheetProto, 'insertRule') as (
  rule: string,
  index?: number,
) => number
sheetProto.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return Reflect.apply(rawInsertRule, this, [rule, index])
  } catch {
    return 0
  }
}

afterEach(() => {
  document.body.innerHTML = ''
})

function makeCtx(state: Record<string, unknown> = {}): EvalContext {
  return {
    state,
    user: { userId: 'OP1', environment: 'JDV920' },
  }
}

function makeCallbacks(
  state: Record<string, unknown>,
  overrides: Partial<BlockCallbacks> = {},
): BlockCallbacks {
  return {
    busy: false,
    cardId: 'card-1',
    specId: 'spec-slice-2b1',
    onSetState: (key, value) => {
      state[key] = value
    },
    onRunActions: () => {},
    ...overrides,
  }
}

function makeSessionCallbacks(
  session: StackSession,
  overrides: Partial<BlockCallbacks> = {},
): BlockCallbacks {
  return {
    busy: session.snapshot.busy,
    cardId: 'card-1',
    specId: session.snapshot.activeSpecId || 'spec-slice-2b1',
    editedTableRows: session.snapshot.editedTableRows,
    dirtyTablePaths: session.snapshot.dirtyTablePaths,
    onSetState: (key, value) => session.setState(key, value),
    onRunActions: (actions, item) => {
      void session.runActions(actions, item)
    },
    onRunBulkAction: (bulk, rows, onClear) => session.runBulkAction(bulk, rows, onClear),
    onUpdateTableCell: (rowsPath, rowIndex, columnKey, value) =>
      session.updateTableCell(rowsPath, rowIndex, columnKey, value),
    onBulkUpdateTableCells: (rowsPath, rowIndices, columnKey, value) =>
      session.bulkUpdateTableCells(rowsPath, rowIndices, columnKey, value),
    onPasteTableCells: (options) => session.pasteTableCells(options),
    onAddTableRow: (rowsPath, template) => session.addTableRow(rowsPath, template),
    onDeleteTableRow: (rowsPath, rowIndex) => session.deleteTableRow(rowsPath, rowIndex),
    onRevertTableEdits: (rowsPath) => session.revertTableEdits(rowsPath),
    ...overrides,
  }
}

function createTableSpec(
  blocks: readonly StackBlock[],
  initialState: Record<string, unknown> = {},
): StackSpec {
  return {
    version: 1,
    meta: { id: 'slice-2b1', title: 'Slice 2B1' },
    initialCard: 'card-1',
    orchestrations: {
      bulkOp: {
        name: 'ORCH_APPROVE',
        label: 'Approve',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    initialState,
    cards: [{ id: 'card-1', title: 'Main', blocks }],
  }
}

function startSession(spec: StackSpec): StackSession {
  const session = new StackSession(
    () => {},
    createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
  )
  const { client } = createFakeOrchestrationClient(() => ({ status: 'ok' }))
  session.sync(spec, {
    user: { userId: 'OP1', environment: 'JDV920' },
    client,
  })
  return session
}

function renderBlock(
  root: ReturnType<typeof createRoot>,
  block: Extract<StackBlock, { kind: 'table' }>,
  state: Record<string, unknown>,
  callbacks: BlockCallbacks,
): void {
  root.render(renderTableBlock(block, makeCtx(state), callbacks))
  root.flush()
}

function findButton(container: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find((btn) => btn.textContent?.trim() === label)
}

describe('slice-2b1: single row address, selection model, and grouping/validation consolidation', () => {
  it('AT1: addresses raw rows before dropping non-records so editing/deleting row B targets sourceIndex 2', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)

    const block: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'sparse-tbl',
      title: 'Sparse',
      rowsPath: 'rows',
      allowDeleteRow: true,
      columns: [
        { key: 'id', label: 'ID' },
        { key: 'qty', label: 'Qty', editable: true, editType: 'number' },
      ],
    }
    const rawRows: unknown[] = [null, { id: 'A', qty: 1 }, { id: 'B', qty: 2 }]
    const state: Record<string, unknown> = { rows: rawRows }
    const onUpdateTableCell = vi.fn()
    const onDeleteTableRow = vi.fn()

    renderBlock(root, block, state, makeCallbacks(state, { onUpdateTableCell, onDeleteTableRow }))

    const inputs = [...container.querySelectorAll<HTMLInputElement>('tbody input')]
    expect(inputs).toHaveLength(2)
    expect(inputs[1]?.value).toBe('2')
    inputs[1]!.value = '9'
    inputs[1]!.dispatchEvent(new Event('input', { bubbles: true }))
    expect(onUpdateTableCell).toHaveBeenCalledWith('rows', 2, 'qty', '9')

    const removeButtons = [...container.querySelectorAll<HTMLButtonElement>('tbody button')].filter(
      (btn) => btn.textContent?.includes('Remove'),
    )
    expect(removeButtons).toHaveLength(2)
    removeButtons[1]!.click()
    expect(onDeleteTableRow).toHaveBeenCalledWith('rows', 2)
  })

  it('AT2: clears stale selections for nested tables on delete/setState and tracks active highlight by row address', async () => {
    const tableBlock: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'nested-tbl',
      title: 'Nested Orders',
      rowsPath: 'rows',
      selectStateKey: 'selectedOrder',
      allowDeleteRow: true,
      bulkAction: { label: 'Approve', binding: 'bulkOp', inputs: { id: { $item: 'id' } } },
      columns: [
        { key: 'id', label: 'ID' },
        { key: 'qty', label: 'Qty', editable: true, editType: 'number' },
      ],
    }
    const spec = createTableSpec(
      [
        {
          kind: 'tabs',
          id: 'tabs-1',
          tabs: [
            {
              key: 'main',
              label: 'Main',
              blocks: [
                {
                  kind: 'section',
                  id: 'sec-1',
                  title: 'Orders Section',
                  blocks: [tableBlock],
                },
              ],
            },
          ],
        },
      ],
      {
        rows: [
          { id: 'A', qty: 1 },
          { id: 'B', qty: 2 },
          { id: 'C', qty: 3 },
        ],
      },
    )
    const session = startSession(spec)
    const selectKey = uiStateKey.tableSelected('nested-tbl')

    // Check row B (sourceIndex 1), then delete row A (sourceIndex 0).
    session.setState(selectKey, [1])
    session.deleteTableRow('rows', 0)
    expect(session.snapshot.state[selectKey]).toBeUndefined()

    // Check row B (now at index 0), then replace dataset via setState (e.g. spreadsheet import).
    session.setState(selectKey, [0])
    session.setState('rows', [
      { id: 'X', qty: 10 },
      { id: 'Y', qty: 20 },
    ])
    expect(session.snapshot.state[selectKey]).toBeUndefined()

    // Revert edits and collection actions also clear stale selections on nested tables.
    session.updateTableCell('rows', 0, 'qty', 11)
    session.setState(selectKey, [1])
    session.revertTableEdits('rows')
    expect(session.snapshot.state[selectKey]).toBeUndefined()

    session.setState(selectKey, [1])
    await session.runActions([
      {
        type: 'collection',
        op: 'remove',
        target: 'rows',
        where: { op: 'eq', left: { $item: 'id' }, right: 'X' },
      },
    ])
    expect(session.snapshot.state[selectKey]).toBeUndefined()

    // Duplicate records: active highlight targets only the clicked row and survives inline cell edit.
    const dupSession = startSession(
      createTableSpec([tableBlock], {
        rows: [
          { id: 'DUP', qty: 5 },
          { id: 'DUP', qty: 5 },
        ],
      }),
    )
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const renderDup = () => {
      root.render(
        renderTableBlock(tableBlock, dupSession.context(), makeSessionCallbacks(dupSession)),
      )
      root.flush()
    }
    renderDup()

    const rowsBefore = [...container.querySelectorAll<HTMLTableRowElement>('tbody tr[data-row]')]
    expect(rowsBefore).toHaveLength(2)
    rowsBefore[0]!.click()
    renderDup()

    const rowsAfterClick = [
      ...container.querySelectorAll<HTMLTableRowElement>('tbody tr[data-row]'),
    ]
    expect(rowsAfterClick[0]?.getAttribute('data-selected')).toBe('true')
    expect(rowsAfterClick[1]?.getAttribute('data-selected')).toBeNull()

    dupSession.updateTableCell('rows', 0, 'qty', 99)
    renderDup()
    const rowsAfterEdit = [...container.querySelectorAll<HTMLTableRowElement>('tbody tr[data-row]')]
    expect(rowsAfterEdit[0]?.getAttribute('data-selected')).toBe('true')
    expect(rowsAfterEdit[1]?.getAttribute('data-selected')).toBeNull()
  })

  it('AT3: scopes select-all and indeterminate tri-state strictly to displayed page/expanded rows', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)

    const block: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'paged-tbl',
      title: 'Paged Orders',
      rowsPath: 'rows',
      pageSize: 25,
      bulkAction: { label: 'Approve', binding: 'bulkOp', inputs: { id: { $item: 'id' } } },
      columns: [{ key: 'id', label: 'ID' }],
    }
    const rows = Array.from({ length: 30 }, (_, idx) => ({ id: `ORD-${idx + 1}` }))
    const state: Record<string, unknown> = { rows }
    const selectKey = uiStateKey.tableSelected('paged-tbl')
    const pageKey = uiStateKey.tablePage('paged-tbl')
    const callbacks = makeCallbacks(state)

    renderBlock(root, block, state, callbacks)

    const selectAllP1 = container.querySelector<HTMLInputElement>('thead input[type="checkbox"]')!
    expect(selectAllP1).not.toBeNull()
    selectAllP1.click()
    renderBlock(root, block, state, callbacks)

    const selected = state[selectKey] as number[]
    expect(selected).toHaveLength(25)
    expect(selected[0]).toBe(0)
    expect(selected[24]).toBe(24)

    // Navigating to page 2 must NOT show indeterminate for page-1-only selections.
    state[pageKey] = 2
    renderBlock(root, block, state, callbacks)
    const selectAllP2 = container.querySelector<HTMLInputElement>('thead input[type="checkbox"]')!
    expect(selectAllP2.checked).toBe(false)
    expect(selectAllP2.indeterminate).toBe(false)

    // Checking one row on page 2 makes page 2 indeterminate.
    const firstP2RowCheck = container.querySelector<HTMLInputElement>(
      'tbody input[type="checkbox"]',
    )!
    firstP2RowCheck.click()
    renderBlock(root, block, state, callbacks)
    const selectAllP2Partial = container.querySelector<HTMLInputElement>(
      'thead input[type="checkbox"]',
    )!
    expect(selectAllP2Partial.checked).toBe(false)
    expect(selectAllP2Partial.indeterminate).toBe(true)

    // Grouped table with a collapsed group: select-all only toggles expanded rows,
    // and checked rows inside a collapsed group do not trigger indeterminate.
    const groupedBlock: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'grp-sel-tbl',
      title: 'Grouped Select',
      rowsPath: 'rows',
      groupBy: 'grp',
      bulkAction: { label: 'Approve', binding: 'bulkOp', inputs: { id: { $item: 'id' } } },
      columns: [
        { key: 'id', label: 'ID' },
        { key: 'grp', label: 'Group' },
      ],
    }
    const gState: Record<string, unknown> = {
      rows: [
        { id: 'G1', grp: 'A' },
        { id: 'G2', grp: 'B' },
      ],
      [uiStateKey.tableCollapsedGroups('grp-sel-tbl')]: ['A'],
      [uiStateKey.tableSelected('grp-sel-tbl')]: [0],
    }
    const gCallbacks = makeCallbacks(gState)
    renderBlock(root, groupedBlock, gState, gCallbacks)
    const grpHeaderCheck = container.querySelector<HTMLInputElement>(
      'thead input[type="checkbox"]',
    )!
    expect(grpHeaderCheck.checked).toBe(false)
    expect(grpHeaderCheck.indeterminate).toBe(false)
    grpHeaderCheck.click()
    expect(gState[uiStateKey.tableSelected('grp-sel-tbl')]).toEqual([0, 1])
  })

  it('AT4: pastes 2x2 matrix strictly along visible filtered rows and visible editable columns', () => {
    const block: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'paste-tbl',
      title: 'Paste Grid',
      rowsPath: 'rows',
      filterField: 'status',
      columns: [
        { key: 'id', label: 'ID' },
        { key: 'status', label: 'Status' },
        { key: 'colA', label: 'Col A', editable: true },
        { key: 'colB', label: 'Col B', editable: true },
        { key: 'colC', label: 'Col C', editable: true },
      ],
    }
    const spec = createTableSpec([block], {
      rows: [
        { id: 'A', status: 'Open', colA: 'a0', colB: 'b0', colC: 'c0' },
        { id: 'B', status: 'Closed', colA: 'a1', colB: 'b1', colC: 'c1' },
        { id: 'C', status: 'Open', colA: 'a2', colB: 'b2', colC: 'c2' },
      ],
      [uiStateKey.tableFilter('paste-tbl')]: 'Open',
      [uiStateKey.tablePrefs('paste-tbl')]: {
        compact: false,
        hiddenKeys: ['colB'],
      },
    })
    const session = startSession(spec)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(renderTableBlock(block, session.context(), makeSessionCallbacks(session)))
    root.flush()

    const firstInput = container.querySelector<HTMLInputElement>(
      '[data-grid-cell="paste-tbl:0:colA"]',
    )
    expect(firstInput).not.toBeNull()
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        getData: (type: string) => (type === 'text/plain' ? 'NEW_A1\tNEW_C1\nNEW_A2\tNEW_C2' : ''),
      },
    })
    firstInput!.dispatchEvent(pasteEvent)

    const updated = session.snapshot.state.rows as Record<string, unknown>[]
    expect(updated[0]).toMatchObject({ id: 'A', colA: 'NEW_A1', colB: 'b0', colC: 'NEW_C1' })
    expect(updated[1]).toMatchObject({ id: 'B', colA: 'a1', colB: 'b1', colC: 'c1' })
    expect(updated[2]).toMatchObject({ id: 'C', colA: 'NEW_A2', colB: 'b2', colC: 'NEW_C2' })
  })

  it('AT5: Enter advances along displayed rows and only appends at the true end of the dataset', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)

    const block: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'enter-tbl',
      title: 'Enter Grid',
      rowsPath: 'rows',
      pageSize: 25,
      allowAddRow: true,
      filterField: 'status',
      columns: [
        { key: 'id', label: 'ID' },
        { key: 'status', label: 'Status' },
        { key: 'qty', label: 'Qty', editable: true, editType: 'number' },
      ],
    }
    const rows = Array.from({ length: 30 }, (_, idx) => ({
      id: `R-${idx + 1}`,
      status: idx < 5 ? 'Open' : 'Closed',
      qty: idx + 1,
    }))
    const state: Record<string, unknown> = { rows }
    const onAddTableRow = vi.fn()
    const callbacks = makeCallbacks(state, {
      onUpdateTableCell: () => {},
      onAddTableRow,
    })

    // Page 1, row 25 (index 24): NOT end of dataset -> must not append.
    renderBlock(root, block, state, callbacks)
    const row25Input = container.querySelector<HTMLInputElement>(
      '[data-grid-cell="enter-tbl:24:qty"]',
    )!
    expect(row25Input).not.toBeNull()
    row25Input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    expect(onAddTableRow).not.toHaveBeenCalled()

    // Filtered to 5 rows, Enter on 5th filtered row (index 4): filter active -> must not append.
    state[uiStateKey.tableFilter('enter-tbl')] = 'Open'
    renderBlock(root, block, state, callbacks)
    const lastFilteredInput = container.querySelector<HTMLInputElement>(
      '[data-grid-cell="enter-tbl:4:qty"]',
    )!
    expect(lastFilteredInput).not.toBeNull()
    lastFilteredInput.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    expect(onAddTableRow).not.toHaveBeenCalled()

    // Unfiltered, page 2, row 30 (index 29): true end of dataset -> DOES append.
    state[uiStateKey.tableFilter('enter-tbl')] = ''
    state[uiStateKey.tablePage('enter-tbl')] = 2
    renderBlock(root, block, state, callbacks)
    const trueLastInput = container.querySelector<HTMLInputElement>(
      '[data-grid-cell="enter-tbl:29:qty"]',
    )!
    expect(trueLastInput).not.toBeNull()
    trueLastInput.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    expect(onAddTableRow).toHaveBeenCalledTimes(1)

    // Enter advances along displayed (sorted) order using escaped attribute selectors.
    const sortedBlock: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'sort-tbl',
      title: 'Sorted Grid',
      rowsPath: 'rows',
      columns: [{ key: 'qty"1', label: 'Qty', editable: true, editType: 'number' }],
    }
    const sState: Record<string, unknown> = {
      rows: [{ 'qty"1': 10 }, { 'qty"1': 30 }, { 'qty"1': 20 }],
      [uiStateKey.tableSort('sort-tbl')]: { key: 'qty"1', dir: 'desc' },
    }
    renderBlock(root, sortedBlock, sState, makeCallbacks(sState, { onUpdateTableCell: () => {} }))
    const sortedInputs = [...container.querySelectorAll<HTMLInputElement>('tbody input')]
    expect(sortedInputs.map((i) => i.value)).toEqual(['30', '20', '10'])
    sortedInputs[0]!.focus()
    sortedInputs[0]!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    expect(document.activeElement).toBe(sortedInputs[1])
  })

  it('AT6: keeps hidden computed column grouping intact, passes activeGroupBy to group actions, and aligns first-column subtotals', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)

    const block: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'grp-tbl',
      title: 'Grouped Orders',
      rowsPath: 'rows',
      groupBy: 'legacyRegion',
      groupHeader: {
        actions: [
          {
            id: 'grp-act',
            label: 'Act Group',
            actions: [{ type: 'setState', key: 'acted', value: true }],
          },
        ],
      },
      columns: [
        { key: 'amount', label: 'Amount', format: 'currency', summary: 'sum' },
        { key: 'id', label: 'Order' },
        { key: 'groupTag', label: 'Tag', template: '{{plant}}-{{tier}}' },
      ],
    }
    const state: Record<string, unknown> = {
      rows: [
        { id: '101', plant: 'M30', tier: 'VIP', amount: 100 },
        { id: '102', plant: 'M30', tier: 'VIP', amount: 250 },
        { id: '103', plant: 'S10', tier: 'STD', amount: 50 },
      ],
      [uiStateKey.tablePrefs('grp-tbl')]: {
        compact: false,
        hiddenKeys: ['groupTag'],
        groupBy: 'groupTag',
      },
    }
    const onRunActions = vi.fn()
    renderBlock(root, block, state, makeCallbacks(state, { onRunActions }))

    const groupRows = [...container.querySelectorAll<HTMLTableRowElement>('tr[data-group-key]')]
    expect(groupRows.map((tr) => tr.getAttribute('data-group-key'))).toEqual(['M30-VIP', 'S10-STD'])

    // Without checkboxes and with first visible column ('amount') summarized,
    // total colSpan across cells in group header row must match visible column count (2).
    const firstGroupCells = [...groupRows[0]!.querySelectorAll('td')]
    const totalSpan = firstGroupCells.reduce((sum, td) => sum + (td.colSpan || 1), 0)
    expect(totalSpan).toBe(2)

    // Group header action must receive activeGroupBy ('groupTag'), not stale block.groupBy ('legacyRegion').
    const actBtn = findButton(groupRows[0]!, 'Act Group')
    expect(actBtn).toBeDefined()
    actBtn!.click()
    expect(onRunActions).toHaveBeenCalledTimes(1)
    const passedItem = onRunActions.mock.calls[0]?.[1] as Record<string, unknown>
    expect(passedItem.groupTag).toBe('M30-VIP')
    expect(passedItem.legacyRegion).toBeUndefined()
  })

  it('AT7: evaluates $item validation rules identically to bulk submit, paginates handheld cards, honors rowActionDisabled, and gates inspectMode toolbar', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)

    const validatedBlock: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'val-tbl',
      title: 'Validated Lines',
      rowsPath: 'rows',
      allowAddRow: true,
      bulkAction: { label: 'Submit', binding: 'bulkOp', inputs: { qty: { $item: 'qty' } } },
      columns: [
        { key: 'id', label: 'ID' },
        {
          key: 'qty',
          label: 'Qty',
          editable: true,
          editType: 'number',
          minExpr: { $item: 'minAllowed' },
          maxExpr: { $item: 'maxAllowed' },
        },
        {
          key: 'reason',
          label: 'Reason',
          editable: true,
          requiredWhen: { op: 'eq', left: { $item: 'needsReason' }, right: true },
        },
      ],
    }
    const valRows = [
      { id: 'L1', qty: 15, minAllowed: 1, maxAllowed: 10, needsReason: true, reason: '' },
    ]
    const valState: Record<string, unknown> = { rows: valRows }
    const expectedBulkErrors = collectTableValidationErrors(
      validatedBlock.columns,
      valRows,
      makeCtx(valState),
    )
    expect(expectedBulkErrors).toHaveLength(2)

    renderBlock(
      root,
      validatedBlock,
      valState,
      makeCallbacks(valState, { onUpdateTableCell: () => {}, onAddTableRow: () => {} }),
    )

    const alertBar = container.querySelector('[role="alert"]')
    expect(alertBar?.textContent).toContain('2 grid errors')
    expect(alertBar?.textContent).toContain(expectedBulkErrors[0]!.message)
    const qtyInput = container.querySelector<HTMLInputElement>('[data-grid-cell="val-tbl:0:qty"]')
    const reasonInput = container.querySelector<HTMLInputElement>(
      '[data-grid-cell="val-tbl:0:reason"]',
    )
    expect(qtyInput?.getAttribute('aria-invalid')).toBe('true')
    expect(qtyInput?.title).toBe(expectedBulkErrors[0]!.message)
    expect(reasonInput?.getAttribute('aria-invalid')).toBe('true')
    expect(reasonInput?.title).toBe(expectedBulkErrors[1]!.message)

    // Inspect mode hides toolbar bulk/add controls.
    renderBlock(
      root,
      validatedBlock,
      valState,
      makeCallbacks(valState, {
        inspectMode: true,
        onUpdateTableCell: () => {},
        onAddTableRow: () => {},
      }),
    )
    expect(findButton(container, '+ Add row')).toBeUndefined()
    expect(findButton(container, 'Submit')).toBeUndefined()

    // Handheld viewport: pagination reaches page 2 and card body click honors rowActionDisabled.
    const handheldBlock: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'hh-tbl',
      title: 'Handheld Orders',
      rowsPath: 'rows',
      pageSize: 25,
      selectStateKey: 'picked',
      rowActionDisabled: { op: 'eq', left: { $item: 'locked' }, right: true },
      columns: [{ key: 'id', label: 'ID' }],
    }
    const hhRows = Array.from({ length: 30 }, (_, idx) => ({
      id: `HH-${idx + 1}`,
      locked: idx === 0,
    }))
    const hhState: Record<string, unknown> = { rows: hhRows }
    const hhCallbacks = makeCallbacks(hhState, { viewport: 'handheld' })
    renderBlock(root, handheldBlock, hhState, hhCallbacks)

    expect(container.textContent).toContain('Page 1 of 2')
    const nextBtn = findButton(container, 'Next')
    expect(nextBtn).toBeDefined()

    // Clicking locked card body (HH-1) must NOT set picked.
    const firstCardTitle = [...container.querySelectorAll('strong')].find(
      (el) => el.textContent === 'HH-1',
    )
    expect(firstCardTitle).toBeDefined()
    firstCardTitle!.click()
    expect(hhState.picked).toBeUndefined()

    // Navigate to page 2 and verify HH-26 is rendered.
    nextBtn!.click()
    renderBlock(root, handheldBlock, hhState, hhCallbacks)
    expect(container.textContent).toContain('Page 2 of 2')
    expect(container.textContent).toContain('HH-26')
  })
})
