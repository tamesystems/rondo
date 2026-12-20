// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender } from '@tamesystems/rondo-ui'

import {
  ComponentEditorPanel,
  type ComponentEditorPanelProps,
  type EditableComponentCodecDocument,
} from './ComponentEditorPanel.tsx'
import { applyWirePatches, parseComponentDocument, type WirePatch } from './component-codecs.ts'
import {
  patchDataSetVariableName,
  patchInsertFilterCondition,
  patchToggleReturnColumn,
  readDataRequestModel,
} from './data-request-model.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { StudioReadClient, StudioTableColumnInfo } from './studio-client.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

const F41021_COLS: readonly StudioTableColumnInfo[] = [
  { alias: 'MCU', title: 'Business Unit', dataType: 'String', table: 'F41021' },
  { alias: 'LOCN', title: 'Location', dataType: 'String', table: 'F41021' },
  { alias: 'PQOH', title: 'Quantity on Hand - Primary', dataType: 'Numeric', table: 'F41021' },
]

function nestedDataRequestSnapshot(): Record<string, unknown> {
  return {
    name: 'SREQ_F41021_Nested',
    omwObjectName: 'SREQ_NESTED_01',
    vendorExtra: 'keep-me',
    serviceRequestSteps: [
      {
        type: 'dataRequest',
        dataRequest: {
          targetName: 'F41021',
          targetType: 'table',
          dataServiceType: 'BROWSE',
          dataSetVariableName: 'LotRows',
          returnControlIDs: 'F41021.MCU',
          query: {
            matchType: 'MATCH_ALL',
            condition: [
              {
                controlId: 'F41021.MCU',
                operator: 'EQUAL',
                value: [{ content: 'M30', specialValueId: 'LITERAL' }],
              },
            ],
          },
        },
      },
    ],
  }
}

function flatDataRequestSnapshot(): Record<string, unknown> {
  return {
    name: 'SREQ_F41021_Flat',
    targetName: 'F41021',
    targetType: 'table',
    actionType: 'select',
    returnControlIDs: 'F41021.MCU',
    filters: [{ column: 'F41021.MCU', operator: 'EQUAL', value: 'M30' }],
    returnFields: [],
  }
}

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLElement }> = []

function mount(node: RemixNode): {
  container: HTMLElement
  settle: (ms?: number) => Promise<void>
} {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(node)
  root.flush()
  mounted.push({ root, container })
  return {
    container,
    settle: async (ms = 35) => {
      await new Promise((r) => setTimeout(r, ms))
      root.flush()
    },
  }
}

function findButton(container: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.getAttribute('aria-label') === text || b.textContent?.trim() === text,
  )
}

function findInputByLabel(container: ParentNode, labelText: string): HTMLInputElement | undefined {
  const label = Array.from(container.querySelectorAll<HTMLLabelElement>('label')).find(
    (el) => el.textContent?.trim() === labelText,
  )
  const id = label?.getAttribute('for')
  return id
    ? (container.querySelector<HTMLInputElement>(`#${CSS.escape(id)}`) ?? undefined)
    : undefined
}

function setInputValue(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function parseDataDoc(snapshot: Readonly<Record<string, unknown>>, fallbackName: string) {
  const parsed = parseComponentDocument('data_request', snapshot, fallbackName)
  if (parsed.kind !== 'data_request') {
    throw new Error('Expected data_request document')
  }
  return parsed
}

interface PanelHarnessProps {
  readonly initial: Record<string, unknown>
  readonly studioClient: StudioReadClient
  readonly mode: 'patchWire' | 'fallbackOnChange'
  readonly readOnly?: boolean | undefined
  readonly onPatches?: ((patches: readonly WirePatch[]) => void) | undefined
  readonly onDocChange?: ((next: EditableComponentCodecDocument) => void) | undefined
}

function PanelHarness(handle: Handle<PanelHarnessProps>) {
  const initialName = handle.props.initial['name']
  let doc: EditableComponentCodecDocument = parseDataDoc(
    handle.props.initial,
    typeof initialName === 'string' ? initialName : 'SREQ_TEST',
  )
  return () => {
    const p = handle.props
    const props: ComponentEditorPanelProps = {
      doc,
      studioClient: p.studioClient,
      environment: 'JDV920',
      readOnly: p.readOnly,
      onChange: (next) => {
        doc = next
        p.onDocChange?.(next)
        requestRender(handle)
      },
      ...(p.mode === 'patchWire'
        ? {
            onPatchWire: (patches) => {
              p.onPatches?.(patches)
              doc = parseDataDoc(applyWirePatches(doc.rawSnapshot, patches), doc.name)
              requestRender(handle)
            },
          }
        : {}),
      captureEditTicket: () => ({
        sessionId: 1,
        docLoadId: 1,
        family: 'data_request',
        omwObjectName: doc.name,
        revision: 0,
      }),
      isEditTicketCurrent: () => true,
      commitComponentEditWithTicket: () => 'applied',
    }
    return <ComponentEditorPanel {...props} />
  }
}

describe('op1-b2c-data-cutover', () => {
  const originalInnerWidth = window.innerWidth

  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true, writable: true })
  })

  afterEach(() => {
    for (const { root, container } of mounted.splice(0)) {
      root.dispose()
      container.remove()
    }
    vi.restoreAllMocks()
    Object.defineProperty(window, 'innerWidth', {
      value: originalInnerWidth,
      configurable: true,
      writable: true,
    })
    document.body.replaceChildren()
    globalThis.localStorage?.clear()
  })

  it('AT1: OrchestratorStudio renders DataRequestEditor inside ComponentEditorPanel and loads F41021 columns without double surface wrapping', async () => {
    const base = createOfflineStudioClient()
    const getSchema = vi.fn((table: string) => base.getTableOrViewSchema(table))
    const studioClient: StudioReadClient = { ...base, getTableOrViewSchema: getSchema }

    const { container, settle } = mount(<OrchestratorStudio studioClient={studioClient} />)
    await settle()

    const select = container.querySelector<HTMLSelectElement>('#orch-component-type')
    expect(select).not.toBeNull()
    select!.value = 'data_request'
    select!.dispatchEvent(new Event('change', { bubbles: true }))
    await settle(60)

    // DataRequestEditor renders directly (exactly one 5-band surface, zero legacy strings).
    expect(container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(container.textContent).not.toContain('Data Request Configuration')
    expect(container.textContent).not.toContain('Lookup Table/View Schema')

    // Target band + Master columns list + Detail pane from DataRequestEditor
    expect(findInputByLabel(container, 'Table or view')?.value).toBe('F41021')
    expect(findInputByLabel(container, 'Save the rows as')).toBeDefined()
    expect(container.querySelector('[data-data-request-columns]')).not.toBeNull()
    expect(container.querySelector('[data-data-request-detail]')).not.toBeNull()

    // getTableOrViewSchema loads F41021 columns including PQOH
    expect(getSchema).toHaveBeenCalledWith('F41021')
    expect(container.querySelector('[data-column-id="F41021.PQOH"]')).not.toBeNull()
    expect(container.textContent).toContain('PQOH')
  })

  it('AT2: ComponentEditorPanel emits WirePatch[] via onPatchWire for flat and nested data_request docs, falls back to applyWirePatches + onChange when onPatchWire is omitted, and removes all legacy inline code', async () => {
    const client: StudioReadClient = {
      ...createOfflineStudioClient(),
      mode: 'live',
      environment: 'JDV920',
      getTableOrViewSchema: vi.fn(async () => F41021_COLS),
    }

    // 1. Nested data_request with onPatchWire supplied: emits WirePatch[] without calling onChange
    const nestedInitial = nestedDataRequestSnapshot()
    const nestedPatches: Array<readonly WirePatch[]> = []
    const nestedOnChange = vi.fn()
    const nested = mount(
      <PanelHarness
        initial={nestedInitial}
        studioClient={client}
        mode="patchWire"
        onPatches={(ps) => nestedPatches.push(ps)}
        onDocChange={nestedOnChange}
      />,
    )
    await nested.settle()
    expect(nested.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)

    const saveAsInput = findInputByLabel(nested.container, 'Save the rows as')!
    expect(saveAsInput).toBeDefined()
    setInputValue(saveAsInput, 'StockRows')
    await nested.settle()
    expect(nestedPatches.at(-1)).toEqual(patchDataSetVariableName(nestedInitial, 'StockRows'))
    expect(nestedOnChange).not.toHaveBeenCalled()

    const afterVarSnap = applyWirePatches(nestedInitial, nestedPatches.at(-1)!)
    const pqohRow = nested.container.querySelector<HTMLElement>('[data-column-id="F41021.PQOH"]')!
    expect(pqohRow).not.toBeNull()
    pqohRow
      .querySelector<HTMLInputElement>('input[type="checkbox"][aria-label="Return this column"]')!
      .click()
    await nested.settle()
    expect(nestedPatches.at(-1)).toEqual(patchToggleReturnColumn(afterVarSnap, 'F41021.PQOH', true))
    expect(nestedOnChange).not.toHaveBeenCalled()

    const afterColSnap = applyWirePatches(afterVarSnap, nestedPatches.at(-1)!)
    findButton(pqohRow, 'Add a filter on this column')!.click()
    await nested.settle()
    expect(nestedPatches.at(-1)).toEqual(patchInsertFilterCondition(afterColSnap, 'F41021.PQOH'))
    expect(nestedOnChange).not.toHaveBeenCalled()

    // 2. Flat data_request with onPatchWire omitted: falls back to applyWirePatches + onChange
    const flatDocs: EditableComponentCodecDocument[] = []
    const flat = mount(
      <PanelHarness
        initial={flatDataRequestSnapshot()}
        studioClient={client}
        mode="fallbackOnChange"
        onDocChange={(next) => flatDocs.push(next)}
      />,
    )
    await flat.settle()

    const flatSaveAs = findInputByLabel(flat.container, 'Save the rows as')!
    setInputValue(flatSaveAs, 'FlatRows')
    await flat.settle()
    expect(flatDocs.length).toBeGreaterThanOrEqual(1)
    expect(readDataRequestModel(flatDocs.at(-1)!.rawSnapshot).dataSetVariableName).toBe('FlatRows')
    expect(Object.hasOwn(flatDocs.at(-1)!.rawSnapshot, 'serviceRequestSteps')).toBe(false)

    const flatPqoh = flat.container.querySelector<HTMLElement>('[data-column-id="F41021.PQOH"]')!
    flatPqoh
      .querySelector<HTMLInputElement>('input[type="checkbox"][aria-label="Return this column"]')!
      .click()
    await flat.settle()
    expect(readDataRequestModel(flatDocs.at(-1)!.rawSnapshot).returnColumns).toEqual([
      'F41021.MCU',
      'F41021.PQOH',
    ])

    // 3. ComponentEditorPanel.tsx contains zero legacy inline data_request editor code
    const source = readFileSync(resolve(import.meta.dirname, 'ComponentEditorPanel.tsx'), 'utf8')
    expect(source).not.toContain('renderDataRequestEditor')
    expect(source).not.toContain('renderDataFiltersCard')
    expect(source).not.toContain('renderDataReturnFieldsCard')
    expect(source).not.toContain('renderDataFiltersAndReturns')
    expect(source).not.toContain('isDataRequestFieldEditable')
    expect(source).not.toContain('DATA_FILTER_OPERATOR_OPTIONS')
    expect(source).not.toContain('Data Request Configuration')
    expect(source).not.toContain('Lookup Table/View Schema')
  })
})
