// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { resolveTableStatusViewModel, uiStateKey } from './block-viewmodels.ts'
import { renderTableBlock } from './blocks/TableBlock.tsx'
import type { BlockCallbacks } from './blocks/block-types.ts'
import type { BulkRowOutcome } from './bulk-recovery.ts'
import type { EvalContext } from './eval.ts'
import { EMPTY_TABLE_VIEW_PREFS } from './saved-queries.ts'
import type { StackBlock } from './spec.ts'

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
    specId: 'spec-slice-2b2a',
    onSetState: (key, value) => {
      state[key] = value
    },
    onRunActions: () => {},
    ...overrides,
  }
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

describe('slice-2b2a: TableBlock toolbar existence and shared empty-result messaging', () => {
  it('AT1: renders title, mass-fill, and revert-edits controls on a single-column table even when search, export, and add-row are disabled', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)

    const editableSingleColBlock: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'single-col-edit',
      title: 'Approval Notes',
      rowsPath: 'rows',
      searchable: false,
      exportable: false,
      allowAddRow: false,
      columns: [{ key: 'note', label: 'Note', editable: true }],
    }
    const state: Record<string, unknown> = {
      rows: [{ note: 'Hold until Friday' }, { note: 'Verified' }],
    }
    const onRevertTableEdits = vi.fn()
    const onBulkUpdateTableCells = vi.fn()

    renderBlock(
      root,
      editableSingleColBlock,
      state,
      makeCallbacks(state, {
        dirtyTablePaths: ['rows'],
        editedTableRows: { rows: [0] },
        onRevertTableEdits,
        onBulkUpdateTableCells,
      }),
    )

    const heading = container.querySelector('h3')
    expect(heading?.textContent).toBe('Approval Notes')

    const fillBtn = findButton(container, 'Fill column')
    expect(fillBtn).toBeDefined()

    const revertBtn = findButton(container, 'Revert edits (1)')
    expect(revertBtn).toBeDefined()
    revertBtn!.click()
    expect(onRevertTableEdits).toHaveBeenCalledWith('rows')

    // A read-only titled single-column table also keeps its title in the toolbar.
    const readonlySingleColBlock: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'single-col-readonly',
      title: 'Single Metric',
      rowsPath: 'rows',
      searchable: false,
      exportable: false,
      allowAddRow: false,
      columns: [{ key: 'note', label: 'Note' }],
    }
    renderBlock(root, readonlySingleColBlock, state, makeCallbacks(state))
    expect(container.querySelector('h3')?.textContent).toBe('Single Metric')
    expect(container.querySelectorAll('button')).toHaveLength(1) // only the column sort header button

    // An untitled single-column read-only table with no controls omits the toolbar wrapper.
    const bareBlock: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'single-col-bare',
      title: '   ',
      rowsPath: 'rows',
      searchable: false,
      exportable: false,
      allowAddRow: false,
      sortable: false,
      columns: [{ key: 'note', label: 'Note' }],
    }
    renderBlock(root, bareBlock, state, makeCallbacks(state))
    expect(container.querySelector('h3')).toBeNull()
    expect(container.querySelectorAll('button')).toHaveLength(0)
  })

  it('AT2: uses resolveTableStatusViewModel for empty-result messaging when QBE is open across desktop and handheld viewports', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)

    const block: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'qbe-empty-tbl',
      title: 'Open Orders',
      rowsPath: 'rows',
      qbeRow: true,
      emptyMessage: 'No open orders available.',
      columns: [
        { key: 'orderNo', label: 'Order' },
        { key: 'customer', label: 'Customer' },
      ],
    }
    const rows = [
      { orderNo: '1001', customer: 'Acme' },
      { orderNo: '1002', customer: 'Contoso' },
    ]
    const searchQuery = 'NO_SUCH_CUSTOMER'
    const expected = resolveTableStatusViewModel({
      block,
      totalRowCount: rows.length,
      visibleRowCount: 0,
      searchQuery,
      busy: false,
      hasLoadError: false,
    })

    const state: Record<string, unknown> = {
      rows,
      [uiStateKey.tableSearch(block.id)]: searchQuery,
    }

    // Desktop with QBE open: keeps QBE row visible and displays resolveTableStatusViewModel message.
    renderBlock(root, block, state, makeCallbacks(state))
    expect(container.querySelector('[data-qbe-col="orderNo"]')).not.toBeNull()
    const emptyCell = container.querySelector('tbody td')
    expect(emptyCell?.textContent).toBe(expected.emptyMessage)
    expect(container.textContent).not.toContain('No rows match the active column filters.')

    // Handheld with QBE open: displays the same empty-result explanation instead of a blank list.
    renderBlock(root, block, state, makeCallbacks(state, { viewport: 'handheld' }))
    expect(container.textContent).toContain(expected.emptyMessage)
    expect(container.textContent).not.toContain('No rows match the active column filters.')

    // QBE column filter with no text search also uses resolveTableStatusViewModel across both viewports.
    const qbeState: Record<string, unknown> = {
      rows,
      [uiStateKey.tableQbe(block.id)]: { orderNo: '=9999' },
    }
    const expectedQbeEmpty = resolveTableStatusViewModel({
      block,
      totalRowCount: rows.length,
      visibleRowCount: 0,
      searchQuery: '',
      busy: false,
      hasLoadError: false,
    })

    renderBlock(root, block, qbeState, makeCallbacks(qbeState))
    expect(container.querySelector('tbody td')?.textContent).toBe(expectedQbeEmpty.emptyMessage)
    expect(container.textContent).not.toContain('No rows match the active column filters.')

    renderBlock(root, block, qbeState, makeCallbacks(qbeState, { viewport: 'handheld' }))
    expect(container.textContent).toContain(expectedQbeEmpty.emptyMessage)
  })

  it('AT3: renders identical row state attributes (data-edited, checkbox state, bulk status badge, and row actions) in grouped and flat modes through the shared row renderer', () => {
    const block: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'shared-row-tbl',
      title: 'Regional Orders',
      rowsPath: 'rows',
      groupBy: 'region',
      allowDeleteRow: true,
      rowActionLabel: 'Inspect',
      rowActions: [{ type: 'setState', key: 'inspectedOrder', value: { $item: 'orderNo' } }],
      rowButtons: [
        {
          id: 'flag',
          label: 'Flag',
          actions: [{ type: 'setState', key: 'flaggedOrder', value: { $item: 'orderNo' } }],
        },
      ],
      bulkAction: {
        label: 'Approve',
        binding: 'bulkOp',
        inputs: { orderNo: { $item: 'orderNo' } },
      },
      columns: [
        { key: 'orderNo', label: 'Order' },
        { key: 'region', label: 'Region' },
        { key: 'qty', label: 'Qty', editable: true, editType: 'number' },
      ],
    }

    const row0 = { orderNo: '1001', region: 'North', qty: 5 }
    const row1 = { orderNo: '1002', region: 'South', qty: 10 }
    const row2 = { orderNo: '1003', region: 'North', qty: 15 }
    const rows = [row0, row1, row2]
    const bulkOutcomes: readonly BulkRowOutcome[] = [
      { rowIndex: 0, row: row0, status: 'success', message: 'Approved' },
      { rowIndex: 1, row: row1, status: 'failure', message: 'Credit hold' },
      { rowIndex: 2, row: row2, status: 'unknown', message: 'Gateway timeout' },
    ]
    const selectKey = uiStateKey.tableSelected(block.id)

    function snapshotRows(el: HTMLElement) {
      const byOrder: Record<
        string,
        {
          edited: string | null
          checked: boolean
          checkboxAria: string | null
          qtyValue: string
          gridCell: string | null
          bulkStatus: string
          bulkTitle: string | null
          actionLabels: string[]
          removeAria: string | null
        }
      > = {}
      for (const tr of el.querySelectorAll<HTMLTableRowElement>('tbody tr[data-row]')) {
        const cells = [...tr.querySelectorAll('td')]
        const orderNo = cells[1]?.textContent?.trim() ?? ''
        const checkbox = tr.querySelector<HTMLInputElement>('input[type="checkbox"]')!
        const qtyInput = tr.querySelector<HTMLInputElement>('input[data-grid-cell]')!
        const statusCell = cells[4]!
        const actionCell = cells[5]!
        const actionButtons = [...actionCell.querySelectorAll('button')]
        const removeBtn = actionButtons.find((btn) =>
          btn.getAttribute('aria-label')?.startsWith('Remove row'),
        )
        byOrder[orderNo] = {
          edited: tr.getAttribute('data-edited'),
          checked: checkbox.checked,
          checkboxAria: checkbox.getAttribute('aria-label'),
          qtyValue: qtyInput.value,
          gridCell: qtyInput.getAttribute('data-grid-cell'),
          bulkStatus: statusCell.textContent?.trim() ?? '',
          bulkTitle: statusCell.getAttribute('title'),
          actionLabels: actionButtons.map((btn) => btn.textContent?.trim() ?? ''),
          removeAria: removeBtn?.getAttribute('aria-label') ?? null,
        }
      }
      return byOrder
    }

    function runModeCheck(grouped: boolean) {
      const container = document.createElement('div')
      document.body.append(container)
      const root = createRoot(container)
      const state: Record<string, unknown> = {
        rows,
        [selectKey]: [0, 2],
        ...(grouped
          ? {}
          : { [uiStateKey.tablePrefs(block.id)]: { ...EMPTY_TABLE_VIEW_PREFS, groupBy: '' } }),
      }
      const onRunActions = vi.fn()
      const onDeleteTableRow = vi.fn()
      const onUpdateTableCell = vi.fn()

      renderBlock(
        root,
        block,
        state,
        makeCallbacks(state, {
          editedTableRows: { rows: [0, 2] },
          bulkOutcomes,
          onRunActions,
          onDeleteTableRow,
          onUpdateTableCell,
        }),
      )

      const groupHeaders = container.querySelectorAll('tbody tr[data-group-key]')
      expect(groupHeaders).toHaveLength(grouped ? 2 : 0)
      const snapshot = snapshotRows(container)

      // Exercise row interactions on row2 (sourceIndex 2, placed inside North group when grouped)
      const row2Tr = [
        ...container.querySelectorAll<HTMLTableRowElement>('tbody tr[data-row]'),
      ].find((tr) => tr.querySelectorAll('td')[1]?.textContent?.trim() === '1003')!
      const inspectBtn = [...row2Tr.querySelectorAll('button')].find(
        (btn) => btn.textContent?.trim() === 'Inspect',
      )!
      inspectBtn.click()
      expect(onRunActions).toHaveBeenCalledWith(block.rowActions, row2)

      const removeBtn = row2Tr.querySelector<HTMLButtonElement>(
        'button[aria-label="Remove row 3"]',
      )!
      removeBtn.click()
      expect(onDeleteTableRow).toHaveBeenCalledWith('rows', 2)

      const checkbox = row2Tr.querySelector<HTMLInputElement>('input[type="checkbox"]')!
      checkbox.click()
      expect(state[selectKey]).toEqual([0])

      return snapshot
    }

    const groupedSnapshot = runModeCheck(true)
    const flatSnapshot = runModeCheck(false)

    expect(groupedSnapshot).toEqual({
      '1001': {
        edited: 'true',
        checked: true,
        checkboxAria: 'Select row 1',
        qtyValue: '5',
        gridCell: 'shared-row-tbl:0:qty',
        bulkStatus: 'Done',
        bulkTitle: 'Approved',
        actionLabels: ['Inspect', 'Flag', 'Remove'],
        removeAria: 'Remove row 1',
      },
      '1002': {
        edited: null,
        checked: false,
        checkboxAria: 'Select row 2',
        qtyValue: '10',
        gridCell: 'shared-row-tbl:1:qty',
        bulkStatus: 'Failed',
        bulkTitle: 'Credit hold',
        actionLabels: ['Inspect', 'Flag', 'Remove'],
        removeAria: 'Remove row 2',
      },
      '1003': {
        edited: 'true',
        checked: true,
        checkboxAria: 'Select row 3',
        qtyValue: '15',
        gridCell: 'shared-row-tbl:2:qty',
        bulkStatus: 'Unconfirmed',
        bulkTitle: 'Gateway timeout',
        actionLabels: ['Inspect', 'Flag', 'Remove'],
        removeAria: 'Remove row 3',
      },
    })
    expect(flatSnapshot).toEqual(groupedSnapshot)
  })
})
