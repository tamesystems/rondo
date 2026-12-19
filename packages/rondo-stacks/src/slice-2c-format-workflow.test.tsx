// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import * as XLSX from 'xlsx'

import { renderFormBlock } from './blocks/FormBlock.tsx'
import { renderTableBlock } from './blocks/TableBlock.tsx'
import {
  renderActionsBlock,
  renderAttachmentsBlock,
  renderFileUploadBlock,
} from './blocks/WorkflowBlocks.tsx'
import type { BlockCallbacks } from './blocks/block-types.ts'
import type { EvalContext } from './eval.ts'
import type { StackBlock, TableColumnSpec } from './spec.ts'
import { buildTableXlsxBytes, formatCellValue, groupTableRows } from './table-utils.ts'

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

async function flushAsync(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 10))
}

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
    specId: 'spec-slice-2c',
    onSetState: (key, value) => {
      state[key] = value
    },
    onRunActions: () => {},
    ...overrides,
  }
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeControlledCsvFile(name: string, textPromise: Promise<string>): File {
  const file = new File([''], name, { type: 'text/csv' })
  Object.defineProperty(file, 'arrayBuffer', {
    value: () => textPromise.then((text) => new TextEncoder().encode(text).buffer),
  })
  return file
}

function selectFileOnInput(input: HTMLInputElement, file: File): void {
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [file],
  })
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function findButton(container: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find((btn) => btn.textContent?.trim() === label)
}

function renderTableOutput(
  root: ReturnType<typeof createRoot>,
  container: HTMLElement,
  block: Extract<StackBlock, { kind: 'table' }>,
  state: Record<string, unknown>,
): { readonly text: string; readonly footer: string } {
  root.render(renderTableBlock(block, makeCtx(state), makeCallbacks(state)))
  root.flush()
  return {
    text: container.textContent ?? '',
    footer: container.querySelector('tfoot')?.textContent ?? '',
  }
}

describe('slice-2c: unified value/currency formatting, workflow ownership, and F2 scale weight', () => {
  it('AT1: formats fractional 0.5 and whole 50 percentages identically on screen and in XLSX', async () => {
    expect(formatCellValue(0.5, 'percent')).toBe('50%')
    expect(formatCellValue(50, 'percent')).toBe('50%')

    const columns: readonly TableColumnSpec[] = [{ key: 'pct', label: 'Margin', format: 'percent' }]
    const bytes = await buildTableXlsxBytes('Margins', columns, [{ pct: 0.5 }, { pct: 50 }])
    const wb = XLSX.read(bytes, { type: 'array', cellNF: true })
    const sheetName = wb.SheetNames[0]
    expect(sheetName).toBeDefined()
    const sheet = wb.Sheets[sheetName!]!
    expect(sheet['A2']?.t).toBe('n')
    expect(sheet['A2']?.v).toBe(0.5)
    expect(sheet['A2']?.z).toBe('0.0%')
    expect(sheet['A3']?.t).toBe('n')
    expect(sheet['A3']?.v).toBe(0.5)
    expect(sheet['A3']?.z).toBe('0.0%')
  })

  it('AT2: handles EUR-only, mixed-currency, and count summaries honestly across subtotals, footer, selection, and XLSX', async () => {
    const amountCol: TableColumnSpec = {
      key: 'AEXP',
      label: 'Amount',
      format: 'currency',
      decimalShift: 2,
      currencyKey: 'CRCD',
      summary: 'sum',
    }
    const baseCols: readonly TableColumnSpec[] = [
      { key: 'GRP', label: 'Region' },
      amountCol,
      { key: 'CRCD', label: 'Currency' },
    ]
    const eurRows = [
      { GRP: 'EU', AEXP: 12500, CRCD: 'EUR' },
      { GRP: 'EU', AEXP: 7500, CRCD: 'EUR' },
    ]
    const mixedRows = [
      { GRP: 'GLOBAL', AEXP: 10000, CRCD: 'USD' },
      { GRP: 'GLOBAL', AEXP: 20000, CRCD: 'EUR' },
    ]

    // (a) EUR-only rows: group subtotal, footer total, selected subtotal, and XLSX all use EUR
    const eurGroups = groupTableRows(eurRows, 'GRP', baseCols)
    expect(eurGroups[0]?.subtotals['AEXP']).toContain('€')
    expect(eurGroups[0]?.subtotals['AEXP']).not.toContain('$')

    const eurXlsx = await buildTableXlsxBytes('EUR Orders', baseCols, eurRows)
    const eurWb = XLSX.read(eurXlsx, { type: 'array', cellNF: true })
    const eurSheet = eurWb.Sheets[eurWb.SheetNames[0]!]!
    expect(eurSheet['B2']?.v).toBe(125)
    expect(eurSheet['B2']?.z).toContain('EUR')

    const tableBlock: Extract<StackBlock, { kind: 'table' }> = {
      kind: 'table',
      id: 'orders-tbl',
      title: 'Orders',
      rowsPath: 'orders',
      columns: baseCols,
      bulkAction: { label: 'Approve', binding: 'approve', inputs: {} },
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      const eurOut = renderTableOutput(root, container, tableBlock, {
        orders: eurRows,
        '__selected_orders-tbl': [0, 1],
      })
      expect(eurOut.footer).toContain('€')
      expect(eurOut.footer).not.toContain('$')
      expect(eurOut.text).toContain('2 rows selected · €200.00')

      // (b) Mixed USD + EUR rows: never mislabel as USD in group, footer, or selected totals
      const mixedGroups = groupTableRows(mixedRows, 'GRP', baseCols)
      expect(mixedGroups[0]?.subtotals['AEXP']).toBe('Mixed currencies')
      expect(mixedGroups[0]?.subtotals['AEXP']).not.toContain('$')

      const mixedOut = renderTableOutput(root, container, tableBlock, {
        orders: mixedRows,
        '__selected_orders-tbl': [0, 1],
      })
      expect(mixedOut.footer).toContain('Mixed currencies')
      expect(mixedOut.footer).not.toContain('$300')
      expect(mixedOut.text).toContain('2 rows selected · Mixed currencies')

      // (c) summary: 'count' on a shifted currency column renders plain count, not $0.02
      const countTable: Extract<StackBlock, { kind: 'table' }> = {
        ...tableBlock,
        id: 'count-tbl',
        columns: [
          { key: 'GRP', label: 'Region' },
          {
            key: 'AEXP',
            label: 'Lines',
            format: 'currency',
            decimalShift: 2,
            currencyKey: 'CRCD',
            summary: 'count',
          },
        ],
      }
      const countOut = renderTableOutput(root, container, countTable, { orders: mixedRows })
      expect(countOut.footer).toContain('Count 2')
      expect(countOut.footer).not.toContain('$0.02')
      expect(countOut.footer).not.toContain('€0.02')
    } finally {
      root.dispose()
    }
  })

  it('AT3: prevents stale fileUpload imports from overwriting newer files or Clear, keeps committed metadata separate from attempts, and disables mapper when busy', async () => {
    const uploadBlock: Extract<StackBlock, { kind: 'fileUpload' }> = {
      kind: 'fileUpload',
      id: 'upl-1',
      title: 'Import Lines',
      targetStateKey: 'uploadRows',
      requiredColumns: ['ITEM', 'QTY'],
    }
    const state: Record<string, unknown> = {}
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const render = (busy = false) => {
      const callbacks = makeCallbacks(state, {
        busy,
        onSetState: (key, value) => {
          state[key] = value
          render(busy)
        },
      })
      root.render(renderFileUploadBlock(uploadBlock, makeCtx(state), callbacks))
      root.flush()
    }

    try {
      render()
      const input = container.querySelector<HTMLInputElement>('input[type="file"]')!
      expect(input).not.toBeNull()

      // Overlapping import: file A resolves after file B -> file B wins
      const deferredA = createDeferred<string>()
      const fileA = makeControlledCsvFile('slow-a.csv', deferredA.promise)
      const fileB = makeControlledCsvFile('fast-b.csv', Promise.resolve('ITEM,QTY\nFAST-1,9\n'))

      selectFileOnInput(input, fileA)
      selectFileOnInput(input, fileB)
      await flushAsync()
      expect(state['uploadRows']).toEqual([{ ITEM: 'FAST-1', QTY: '9' }])
      expect(container.textContent).toContain('fast-b.csv')

      deferredA.resolve('ITEM,QTY\nSLOW-1,1\n')
      await flushAsync()
      expect(state['uploadRows']).toEqual([{ ITEM: 'FAST-1', QTY: '9' }])
      expect(container.textContent).toContain('fast-b.csv')
      expect(container.textContent).not.toContain('slow-a.csv')

      // Failed or unmapped replacement attempt preserves previously committed rows and Clear button
      const unmappedFile = makeControlledCsvFile(
        'unmapped.csv',
        Promise.resolve('SKU,COUNT\nPART-2,5\n'),
      )
      selectFileOnInput(
        container.querySelector<HTMLInputElement>('input[type="file"]')!,
        unmappedFile,
      )
      await flushAsync()
      expect(container.textContent).toContain('Map columns from unmapped.csv')
      expect(findButton(container, 'Clear')).toBeDefined()

      // When busy is true, mapper selects and Apply button are disabled
      render(true)
      const mapperSelects = [...container.querySelectorAll('select')]
      expect(mapperSelects.length).toBeGreaterThan(0)
      for (const sel of mapperSelects) {
        expect(sel.disabled).toBe(true)
      }
      const applyBtn = [...container.querySelectorAll('button')].find((b) =>
        b.textContent?.includes('Apply mapping'),
      )
      expect(applyBtn?.disabled).toBe(true)

      // Cancel unmapped replacement -> committed rows and Clear button stay intact
      render(false)
      findButton(container, 'Cancel')!.click()
      await flushAsync()
      expect(state['uploadRows']).toEqual([{ ITEM: 'FAST-1', QTY: '9' }])
      expect(findButton(container, 'Clear')).toBeDefined()

      // Overlapping import resolving after Clear does NOT undo Clear
      const deferredC = createDeferred<string>()
      const fileC = makeControlledCsvFile('late-c.csv', deferredC.promise)
      selectFileOnInput(container.querySelector<HTMLInputElement>('input[type="file"]')!, fileC)
      findButton(container, 'Clear')!.click()
      await flushAsync()
      expect(state['uploadRows']).toEqual([])

      deferredC.resolve('ITEM,QTY\nLATE-1,3\n')
      await flushAsync()
      expect(state['uploadRows']).toEqual([])
      expect(container.textContent).not.toContain('late-c.csv')
    } finally {
      root.dispose()
    }
  })

  it('AT4: keys attachment previews by sequence, handles download-only previews, preserves draft on Escape, derives accept from validator, and translates springboard tiles', () => {
    const attachBlock: Extract<StackBlock, { kind: 'attachments' }> = {
      kind: 'attachments',
      id: 'att-1',
      title: 'Order Attachments',
      binding: 'getAtt',
      inputs: {},
      preview: 'inline',
      uploadBinding: 'uploadAtt',
      mediaObject: {
        structure: 'GT4201A',
        keyInputs: ['240118'],
      },
    }
    const stateKey = '__attachments_att-1'
    const draftKey = '__attachments_draft_att-1'
    const composerKey = `__mo_composer_${stateKey}`
    const state: Record<string, unknown> = {
      [stateKey]: {
        text: '',
        attachments: [
          { name: 'invoice.pdf', sequence: 1, type: 'FILE' },
          { name: 'invoice.pdf', sequence: 2, type: 'FILE' },
        ],
      },
      [`__mo_preview_${stateKey}`]: {
        sequence: 1,
        fileName: 'invoice.pdf',
        mimeType: 'application/pdf',
        dataUri: 'data:application/pdf;base64,JVBERi0xLjQ=',
        byteLength: 1024,
      },
      [draftKey]: 'Hold pending credit review',
      [composerKey]: true,
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const renderAttach = () => {
      const callbacks = makeCallbacks(state, {
        onPreviewNativeAttachment: vi.fn(),
        onClearAttachmentPreview: vi.fn(),
        onAddNativeAttachmentNote: vi.fn(),
        onSetState: (key, value) => {
          state[key] = value
          renderAttach()
        },
      })
      root.render(renderAttachmentsBlock(attachBlock, makeCtx(state), callbacks))
      root.flush()
    }

    try {
      renderAttach()

      // Only sequence 1 shows "Hide preview" and renders inline viewer
      const hideBtns = [...container.querySelectorAll('button')].filter(
        (b) => b.textContent?.trim() === 'Hide preview',
      )
      const previewBtns = [...container.querySelectorAll('button')].filter(
        (b) => b.textContent?.trim() === 'Preview',
      )
      expect(hideBtns).toHaveLength(1)
      expect(previewBtns).toHaveLength(1)
      expect(container.querySelectorAll('[data-doc-viewer]')).toHaveLength(1)

      // Accept list includes .txt from shared attachment validator
      const uploadInput = container.querySelector<HTMLInputElement>('input[type="file"]')
      expect(uploadInput?.getAttribute('accept')).toContain('.txt')

      // Pressing Escape closes the note composer while preserving draft text
      const textarea = container.querySelector('textarea')
      expect(textarea).not.toBeNull()
      textarea!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      expect(container.querySelector('textarea')).toBeNull()
      expect(state[draftKey]).toBe('Hold pending credit review')

      // Download-only binary preview (e.g. .xlsx) shows honest notice + Download link
      state[`__mo_preview_${stateKey}`] = {
        sequence: 2,
        fileName: 'schedule.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        dataUri:
          'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,UEsDBAo=',
        byteLength: 2048,
      }
      renderAttach()
      expect(container.querySelectorAll('[data-doc-viewer]')).toHaveLength(1)
      expect(container.querySelector('a[download="schedule.xlsx"]')).not.toBeNull()
      expect(container.querySelector('img')).toBeNull()

      // Springboard tiles use callbacks.t translations
      const tilesBlock: Extract<StackBlock, { kind: 'actions' }> = {
        kind: 'actions',
        id: 'tiles-1',
        layout: 'tiles',
        buttons: [
          {
            id: 'tile-orders',
            label: 'Held Orders',
            description: 'Review credit holds',
            actions: [],
          },
        ],
      }
      const tileState: Record<string, unknown> = {}
      const translations: Record<string, string> = {
        'button.tile-orders.label': 'Pedidos Retenidos',
        'button.tile-orders.description': 'Revisar retenciones de crédito',
      }
      root.render(
        renderActionsBlock(
          tilesBlock,
          makeCtx(tileState),
          makeCallbacks(tileState, {
            t: (key, fallback) => translations[key] ?? fallback,
          }),
        ),
      )
      root.flush()
      expect(container.textContent).toContain('Pedidos Retenidos')
      expect(container.textContent).toContain('Revisar retenciones de crédito')
    } finally {
      root.dispose()
    }
  })

  it('AT5 (F2): omits hardcoded 142.5 Capture Weight demo button in live runtime mode while keeping it in editor preview', () => {
    const formBlock: Extract<StackBlock, { kind: 'form' }> = {
      kind: 'form',
      id: 'scale-form',
      fields: [
        {
          id: 'weight',
          kind: 'scaleWeight',
          label: 'Net Weight',
          stateKey: 'weight',
        },
      ],
      actions: [],
    }
    const state: Record<string, unknown> = {}
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      // Runtime mode (callbacks.editor === undefined)
      root.render(renderFormBlock(formBlock, makeCtx(state), makeCallbacks(state)))
      root.flush()
      expect(findButton(container, 'Capture Weight')).toBeUndefined()
      expect(findButton(container, 'Tare')).toBeDefined()
      expect(container.querySelector('#weight')).not.toBeNull()

      // Editor preview mode (callbacks.editor !== undefined)
      root.render(renderFormBlock(formBlock, makeCtx(state), makeCallbacks(state, { editor: {} })))
      root.flush()
      expect(findButton(container, 'Capture Weight')).toBeDefined()
    } finally {
      root.dispose()
    }
  })
})
