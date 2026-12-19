// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { resolveTableStatusViewModel, uiStateKey } from './block-viewmodels.ts'
import { renderTableBlock } from './blocks/TableBlock.tsx'
import type { BlockCallbacks } from './blocks/block-types.ts'
import type { EvalContext } from './eval.ts'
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
})
