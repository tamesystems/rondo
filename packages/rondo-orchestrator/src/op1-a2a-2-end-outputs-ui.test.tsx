// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { installTestWebLocks } from './test/web-locks.ts'

import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  serializeOrchestrationMetadata,
  type StudioReadClient,
  type StudioWriteClient,
} from './index.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

let root: ReturnType<typeof createRoot> | undefined
let restoreLocks: (() => void) | undefined
beforeEach(() => {
  restoreLocks = installTestWebLocks()
})
afterEach(() => {
  restoreLocks?.()
  restoreLocks = undefined
  root?.dispose()
  root = undefined
  document.body.replaceChildren()
  localStorage.clear()
  vi.restoreAllMocks()
})

function richMetaData(): Record<string, unknown> {
  return {
    name: 'ORCH_InventoryTransfer',
    description: 'Rich End Outputs fixture',
    productCode: '41',
    nullDateAsString: false,
    inputTypes: [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'CustomerNumber', type: 'Numeric', required: false },
    ],
    variableTypes: [{ name: 'OrderTotal', type: 'Numeric' }],
    inputsToOutputMappings: [{ id: 'BranchPlant', name: 'BranchOut', type: 'String' }],
    outputs: [{ name: 'GhostTotal', source: 'step_deleted.TotalAmt', type: 'Numeric' }],
    orchestrationSteps: [
      {
        stepId: 1,
        name: 'LookupOrder',
        omwObjectName: 'SREQ_260101010',
        type: 'ServiceRequest',
        subType: 'FORM_REQUEST',
        outputMappings: {
          formOutputMappings: [
            {
              formIndex: 0,
              name: 'W4210A',
              outputMappings: [
                { id: 'F4201.DOCO', name: 'OrderNumber', type: 'Numeric' },
                { id: 'F4201.DCTO', name: 'OrderType', type: 'String' },
              ],
              gridOutputMappings: [
                {
                  name: 'OrderLines',
                  rowsOnly: false,
                  outputToFile: false,
                  outputMappings: [
                    { id: 'F4211.LITM', name: 'ItemNumber', type: 'String' },
                    { id: 'F4211.UORG', name: 'Quantity', type: 'Numeric' },
                  ],
                },
              ],
            },
          ],
        },
      },
      {
        stepId: 2,
        name: 'FireAudit',
        omwObjectName: 'NTF_Audit',
        type: 'Notification',
        fireAndForget: true,
        outputMappings: {
          outputMappings: [{ id: 'Ignored', name: 'ShouldNotAppear', type: 'String' }],
        },
      },
    ],
  }
}

interface MountOptions {
  readonly lifecycle?: 'reserved' | 'shared'
  readonly metaData?: Record<string, unknown>
}

function customClient(options: MountOptions = {}): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    async getSingleUdo(udoType, id) {
      const single = await base.getSingleUdo(udoType, id)
      if (id !== 'ORCH_260101001') {
        return single
      }
      return {
        ...single,
        lifecycle: options.lifecycle ?? 'reserved',
        metaData: options.metaData ?? richMetaData(),
      }
    },
  }
}

async function mountEnd(options: MountOptions = {}) {
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
  const savedSnapshots: Readonly<Record<string, unknown>>[] = []
  const baseWrite = createOfflineStudioWriteClient()
  const writeClient: StudioWriteClient = {
    ...baseWrite,
    async saveUdo(udoType, doc, subType, saveOpts) {
      savedSnapshots.push(saveOpts?.metaData ?? serializeOrchestrationMetadata(doc))
      return baseWrite.saveUdo(udoType, doc, subType, saveOpts)
    },
  }
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  root.render(
    <OrchestratorStudio studioClient={customClient(options)} studioWriteClient={writeClient} />,
  )
  root.flush()
  async function settle() {
    await new Promise((resolve) => setTimeout(resolve, 25))
    root?.flush()
  }
  await settle()

  const endBtn = container.querySelector<HTMLButtonElement>('[data-flow-node="end"] button')!
  expect(endBtn).not.toBeNull()
  endBtn.click()
  await settle()

  const aside = () =>
    container.querySelector<HTMLElement>('aside[aria-label="Step and Orchestration Inspector"]')!
  const allButtons = (scope: ParentNode = aside()) =>
    Array.from(scope.querySelectorAll<HTMLButtonElement>('button'))
  const button = (label: string, scope: ParentNode = aside()) =>
    allButtons(scope).find(
      (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
    )
  const section = (title: string) =>
    allButtons(aside()).find(
      (b) =>
        b.getAttribute('aria-controls')?.endsWith('-body') &&
        Array.from(b.querySelectorAll('span')).some((s) => s.textContent === title),
    )
  const outputsBody = () => {
    const id = section('Outputs')?.getAttribute('aria-controls')
    return id ? aside().querySelector<HTMLElement>(`#${CSS.escape(id)}`)! : aside()
  }
  const controlForLabel = <T extends HTMLElement>(labelText: string, scope: ParentNode) =>
    Array.from(scope.querySelectorAll<HTMLLabelElement>('label'))
      .filter((l) => l.textContent?.trim() === labelText)
      .map((l) => {
        const targetId = l.getAttribute('for')
        return targetId ? scope.querySelector<T>(`#${CSS.escape(targetId)}`) : null
      })
      .find((el): el is T => el !== null)

  async function press(el: HTMLElement | null | undefined) {
    expect(el).toBeTruthy()
    el!.click()
    await settle()
  }

  async function toggleCheckbox(cb: HTMLInputElement | null | undefined) {
    expect(cb).toBeTruthy()
    cb!.click()
    await settle()
  }

  async function typeValue(input: HTMLInputElement | null | undefined, value: string) {
    expect(input).toBeTruthy()
    input!.value = value
    input!.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
  }

  async function chooseSelect(select: HTMLSelectElement | null | undefined, value: string) {
    expect(select).toBeTruthy()
    select!.value = value
    select!.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
  }

  async function filter(query: string) {
    const input = container.querySelector<HTMLInputElement>('#orch-inspector-filter')!
    input.value = query
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
  }

  async function saveToStudio(): Promise<Readonly<Record<string, unknown>>> {
    const before = savedSnapshots.length
    await press(button('Lifecycle and publishing', container))
    await press(button('Save to SANDBOX', container))
    await press(button('Close', container))
    expect(savedSnapshots.length).toBe(before + 1)
    return savedSnapshots[savedSnapshots.length - 1]!
  }

  return {
    container,
    aside,
    button,
    section,
    outputsBody,
    controlForLabel,
    press,
    toggleCheckbox,
    typeValue,
    chooseSelect,
    filter,
    saveToStudio,
    liveStatus: () => aside().querySelector<HTMLElement>('[aria-live="polite"]'),
  }
}

describe('op1-a2a-2 End Node Inspector Outputs UI', () => {
  it('puts missing outputs first, jumps to them, and collapses unchecked System values', async () => {
    const ui = await mountEnd()
    const body = ui.outputsBody()
    const first = body.querySelector('[data-outputs-tree]')?.firstElementChild
    const jump = ui.button('Jump to 1 missing', body)
    const system = ui.button('System values', body)

    expect.soft(first?.textContent).toContain('GhostTotal')
    expect.soft(jump).toBeDefined()
    expect.soft(system?.getAttribute('aria-expanded')).toBe('false')
    const systemRow = () => body.querySelector('[aria-label="Return User ID"]')
    expect.soft(systemRow()).toBeNull()
    if (jump) {
      await ui.press(jump)
      expect(document.activeElement?.textContent).toContain('GhostTotal')
    }
    if (system) {
      await ui.press(system)
      expect(system.getAttribute('aria-expanded')).toBe('true')
      expect(systemRow()).not.toBeNull()
    }
  })

  it('AT1: filters All vs Returned via FilterBar with non-zero counts, previews and copies example response, and patches nullDateAsString', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    const ui = await mountEnd()
    const body = () => ui.outputsBody()

    // FilterBar with label="Show" has All and Returned pills with non-zero counts.
    const filterBar = body().querySelector<HTMLElement>('[role="group"][aria-label="Show"]')
    expect(filterBar).not.toBeNull()
    const pills = Array.from(filterBar!.querySelectorAll<HTMLButtonElement>('button'))
    expect(pills.map((p) => p.querySelector('span')?.textContent?.trim())).toEqual([
      'All',
      'Returned',
    ])
    expect(pills[0]?.getAttribute('aria-pressed')).toBe('true')
    expect(pills[0]?.textContent).toContain('19')
    expect(pills[1]?.textContent).toContain('6')

    // All shows unreturned outputs (CustomerNumber, OrderTotal); Returned hides them.
    expect(body().textContent).toContain('CustomerNumber')
    expect(body().textContent).toContain('OrderTotal')
    await ui.press(pills[1])
    expect(pills[1]?.getAttribute('aria-pressed')).toBe('true')
    expect(body().textContent).not.toContain('CustomerNumber')
    expect(body().textContent).not.toContain('OrderTotal')
    expect(body().textContent).toContain('BranchOut')
    expect(body().textContent).toContain('OrderNumber')

    // View example response opens inline JSON preview with Copy example.
    const viewBtn = ui.button('View example response', body())
    expect(viewBtn?.getAttribute('aria-expanded')).toBe('false')
    await ui.press(viewBtn)
    expect(ui.button('View example response', body())?.getAttribute('aria-expanded')).toBe('true')
    const pre = body().querySelector('pre')
    expect(pre).not.toBeNull()
    const previewJson = JSON.parse(pre!.textContent ?? '{}') as Record<string, unknown>
    expect(previewJson).toMatchObject({
      BranchOut: 'string',
      OrderNumber: 0,
      OrderType: 'string',
      OrderLines: [{ ItemNumber: 'string', Quantity: 0 }],
    })
    const copyBtn = ui.button('Copy example', body())
    expect(copyBtn).toBeDefined()
    await ui.press(copyBtn)
    expect(writeText).toHaveBeenCalledWith(pre!.textContent)

    // Toggling "Return empty dates as text" patches nullDateAsString onto wire snapshot.
    const nullDateSwitch = ui.controlForLabel<HTMLButtonElement>(
      'Return empty dates as text',
      body(),
    )
    expect(nullDateSwitch).toBeTruthy()
    expect(nullDateSwitch?.getAttribute('aria-checked')).toBe('false')
    await ui.press(nullDateSwitch)
    expect(
      ui
        .controlForLabel<HTMLButtonElement>('Return empty dates as text', body())
        ?.getAttribute('aria-checked'),
    ).toBe('true')

    const saved = await ui.saveToStudio()
    expect(saved['nullDateAsString']).toBe(true)
  })

  it('AT2: shows indeterminate group checkboxes, toggles rows and groups cleanly, and renames returned outputs inline', async () => {
    const ui = await mountEnd()
    const body = () => ui.outputsBody()

    // ScrollingTable wraps the Outputs tree.
    expect(body().querySelector('[role="region"][aria-label^="Outputs"]')).not.toBeNull()

    // Inputs group has 1 of 2 returned -> indeterminate === true.
    const inputsGroupCb = body().querySelector<HTMLInputElement>(
      'input[type="checkbox"][aria-label="Return all from Inputs"]',
    )
    expect(inputsGroupCb).not.toBeNull()
    expect(inputsGroupCb!.indeterminate).toBe(true)
    expect(inputsGroupCb!.checked).toBe(false)

    // Unchecked row's inline rename input is disabled; checked row's is enabled.
    const custRename = body().querySelector<HTMLInputElement>(
      'input[aria-label="Output name for CustomerNumber"]',
    )
    const branchRename = body().querySelector<HTMLInputElement>(
      'input[aria-label="Output name for BranchPlant"]',
    )
    expect(custRename?.disabled).toBe(true)
    expect(branchRename?.disabled).toBe(false)

    // Toggling CustomerNumber row ON makes Inputs group fully checked.
    const custCb = body().querySelector<HTMLInputElement>(
      'input[type="checkbox"][aria-label="Return CustomerNumber"]',
    )
    await ui.toggleCheckbox(custCb)
    const inputsGroupAfterRow = body().querySelector<HTMLInputElement>(
      'input[type="checkbox"][aria-label="Return all from Inputs"]',
    )!
    expect(inputsGroupAfterRow.checked).toBe(true)
    expect(inputsGroupAfterRow.indeterminate).toBe(false)

    // Toggling Variables group ON checks OrderTotal.
    const varsGroupCb = body().querySelector<HTMLInputElement>(
      'input[type="checkbox"][aria-label="Return all from Variables"]',
    )
    await ui.toggleCheckbox(varsGroupCb)

    // Renaming a checked output patches its wire name.
    const orderRename = body().querySelector<HTMLInputElement>(
      'input[aria-label="Output name for F4201.DOCO"]',
    )
    await ui.typeValue(orderRename, 'SalesOrderNo')

    const saved = await ui.saveToStudio()
    expect(saved['inputsToOutputMappings']).toEqual([
      { id: 'BranchPlant', name: 'BranchOut', type: 'String' },
      { id: 'CustomerNumber', name: 'CustomerNumber', type: 'Numeric' },
    ])
    expect(saved['variablesToOutputMappings']).toEqual([
      { id: 'OrderTotal', name: 'OrderTotal', type: 'Numeric' },
    ])
    const steps = saved['orchestrationSteps'] as Record<string, unknown>[]
    const om = steps[0]!['outputMappings'] as Record<string, unknown>
    const form0 = (om['formOutputMappings'] as Record<string, unknown>[])[0]!
    const fields = form0['outputMappings'] as Record<string, unknown>[]
    expect(fields[0]).toEqual({ id: 'F4201.DOCO', name: 'SalesOrderNo', type: 'Numeric' })
  })

  it('AT3: expands grid options and patches only confirmed gridOutputMappings keys without returnAllRows', async () => {
    const ui = await mountEnd()
    const body = () => ui.outputsBody()

    // Grid options panel starts collapsed; clicking grid disclosure expands it.
    const gridToggle = Array.from(body().querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.hasAttribute('aria-expanded') && b.textContent?.includes('OrderLines'),
    )
    expect(gridToggle).toBeDefined()
    expect(gridToggle?.getAttribute('aria-expanded')).toBe('false')
    await ui.press(gridToggle)

    const gridPanelId = gridToggle!.getAttribute('aria-controls')!
    const gridPanel = () => body().querySelector<HTMLElement>(`#${CSS.escape(gridPanelId)}`)!
    expect(gridPanel()).not.toBeNull()

    // Toggle Return rows only, then Save the rows to a file to reveal file options.
    await ui.press(ui.controlForLabel<HTMLButtonElement>('Return rows only', gridPanel()))
    await ui.press(ui.controlForLabel<HTMLButtonElement>('Save the rows to a file', gridPanel()))

    await ui.typeValue(ui.controlForLabel<HTMLInputElement>('File name', gridPanel()), 'lines.csv')
    await ui.chooseSelect(ui.controlForLabel<HTMLSelectElement>('File type', gridPanel()), 'CSV')
    await ui.typeValue(ui.controlForLabel<HTMLInputElement>('CSV delimiter', gridPanel()), ',')
    await ui.press(ui.controlForLabel<HTMLButtonElement>('Keep temporary files', gridPanel()))
    await ui.press(ui.controlForLabel<HTMLButtonElement>('Overwrite existing files', gridPanel()))
    await ui.press(
      ui.controlForLabel<HTMLButtonElement>('Leave the rows out of the response', gridPanel()),
    )

    const saved = await ui.saveToStudio()
    const steps = saved['orchestrationSteps'] as Record<string, unknown>[]
    const om = steps[0]!['outputMappings'] as Record<string, unknown>
    const form0 = (om['formOutputMappings'] as Record<string, unknown>[])[0]!
    const grid0 = (form0['gridOutputMappings'] as Record<string, unknown>[])[0]!

    expect(grid0).toMatchObject({
      name: 'OrderLines',
      rowsOnly: true,
      outputToFile: true,
      outputFileName: 'lines.csv',
      outputType: 'CSV',
      csvDelimiter: ',',
      keepTempFiles: true,
      overwriteFile: true,
      removeRowsetFromResponse: true,
    })
    for (const unverified of ['returnAllRows', 'returnEveryRow', 'allRows']) {
      expect(Object.hasOwn(grid0, unverified)).toBe(false)
    }
  })

  it('AT4: shows Missing source with Remove from outputs, fireAndForget note with zero children, read-only enforcement, and empty state', async () => {
    const ui = await mountEnd({ lifecycle: 'reserved' })
    const body = () => ui.outputsBody()

    // Header summary shows non-zero returned & missing counts.
    expect(ui.section('Outputs')?.textContent).toContain('6 returned')
    expect(ui.section('Outputs')?.textContent).toContain('1 missing')

    // Missing source badge + Remove from outputs action.
    expect(body().textContent).toContain('GhostTotal')
    expect(body().textContent).toContain('Missing source')
    const removeBtn = ui.button('Remove from outputs', body())
    expect(removeBtn).toBeDefined()

    // fireAndForget step renders note with zero child rows.
    expect(body().textContent).toContain('FireAudit')
    expect(body().textContent).toContain("This step doesn't wait, so it returns nothing")
    expect(body().textContent).not.toContain('ShouldNotAppear')

    // Removing the missing-source output deletes it from wire outputs[].
    await ui.press(removeBtn)
    expect(body().textContent).not.toContain('GhostTotal')
    const saved = await ui.saveToStudio()
    expect(saved['outputs']).toEqual([])

    // Read-only (shared lifecycle) keeps Missing source visible but omits Remove from outputs.
    root?.dispose()
    const ro = await mountEnd({ lifecycle: 'shared' })
    const roBody = ro.outputsBody()
    expect(roBody.textContent).toContain('Missing source')
    expect(ro.button('Remove from outputs', roBody)).toBeUndefined()
    for (const el of roBody.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
      'input, [role="switch"]',
    )) {
      expect(el.disabled).toBe(true)
    }

    // Empty orchestration shows exact empty state and no zero counts.
    root?.dispose()
    const empty = await mountEnd({
      lifecycle: 'reserved',
      metaData: {
        name: 'ORCH_Empty',
        productCode: '41',
        inputTypes: [],
        outputs: [],
        orchestrationSteps: [],
      },
    })
    expect(empty.section('Outputs')?.textContent?.trim()).toBe('Outputs')
    expect(empty.outputsBody().textContent).toContain(
      'No step produces a value yet. Add a step, then choose what to return',
    )
    const emptyPills = Array.from(
      empty.outputsBody().querySelectorAll<HTMLButtonElement>('[aria-label="Show"] button'),
    )
    expect(emptyPills.map((p) => p.textContent?.trim())).toEqual(['All', 'Returned'])
  })

  it('AT5: filters Outputs for nullDateAsString, rowsOnly, and output names with mark highlights and live match counts', async () => {
    const ui = await mountEnd()

    for (const [query, expectedMark] of [
      ['nullDateAsString', 'nullDateAsString'],
      ['rowsOnly', 'rowsOnly'],
      ['OrderNumber', 'OrderNumber'],
    ] as const) {
      await ui.filter(query)
      expect(ui.section('Outputs')?.getAttribute('aria-expanded'), query).toBe('true')
      expect(ui.liveStatus()?.textContent, query).toMatch(/^\d+ match(?:es)?$/)
      const marks = Array.from(ui.aside().querySelectorAll('mark')).map((m) =>
        m.textContent?.toLowerCase(),
      )
      expect(marks, query).toContain(expectedMark.toLowerCase())
    }

    // Filtering for OrderNumber hides unrelated output rows like BranchOut.
    expect(ui.outputsBody().textContent).toContain('OrderNumber')
    expect(ui.outputsBody().textContent).not.toContain('BranchOut')
  })
})
