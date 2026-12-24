// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { installTestWebLocks } from './test/web-locks.ts'

import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  serializeOrchestrationMetadata,
  UNVERIFIED_WIRE_SPELLINGS,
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
})

function baseMetaData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'ORCH_ResponseMessages',
    description: 'End Response messages fixture',
    productCode: '41',
    inputTypes: [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'CustomerNumber', type: 'Numeric', required: false },
    ],
    variableTypes: [{ name: 'OrderTotal', type: 'Numeric' }],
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
              outputMappings: [{ id: 'F4201.DOCO', name: 'OrderNumber', type: 'Numeric' }],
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
          outputMappings: [{ id: 'Ignored', name: 'IgnoredOutput', type: 'String' }],
        },
      },
    ],
    ...overrides,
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
        metaData: options.metaData ?? baseMetaData(),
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
  const sectionHeaders = () =>
    allButtons(aside()).filter((b) => b.getAttribute('aria-controls')?.endsWith('-body'))
  const section = (title: string) =>
    sectionHeaders().find((b) =>
      Array.from(b.querySelectorAll('span')).some((s) => s.textContent === title),
    )
  const sectionBody = (title: string) => {
    const id = section(title)?.getAttribute('aria-controls')
    return id ? aside().querySelector<HTMLElement>(`#${CSS.escape(id)}`) : null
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

  async function typeTextArea(textarea: HTMLTextAreaElement | null | undefined, value: string) {
    expect(textarea).toBeTruthy()
    textarea!.value = value
    textarea!.dispatchEvent(new Event('input', { bubbles: true }))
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
    sectionHeaders,
    section,
    sectionBody,
    controlForLabel,
    press,
    typeTextArea,
    chooseSelect,
    filter,
    saveToStudio,
    liveStatus: () => aside().querySelector<HTMLElement>('[aria-live="polite"]'),
  }
}

function assertNoNewGatedKeys(
  saved: Readonly<Record<string, unknown>>,
  initial: Readonly<Record<string, unknown>>,
) {
  const gatedKeys = UNVERIFIED_WIRE_SPELLINGS.filter(
    (s) => s.componentId === 'orchestration',
  ).flatMap((s) => s.wirePaths.filter((p) => !p.includes('.') && !p.includes('[')))
  for (const key of gatedKeys.filter((k) => !Object.hasOwn(initial, k))) {
    expect(Object.hasOwn(saved, key), key).toBe(false)
  }
}

describe('op1-a2b-1 End Node Inspector Response messages & telemetry switches', () => {
  it('AT1: renders 3 stacked message blocks with persistent hints, disables text areas when switches are off, patches switches and message text, and updates header summary to Custom messages', async () => {
    const ui = await mountEnd()

    // All 5 End sections render in §4 order and Response messages starts with an empty summary.
    const titles = ui.sectionHeaders().map((b) => b.querySelector('span')!.textContent)
    expect(titles).toEqual([
      'Outputs',
      'Assertions',
      'Output script',
      'Response messages',
      'File output',
      "Can't be changed in Rondo. Saved to JD Edwards as it is.",
    ])
    expect(ui.section('Response messages')!.textContent!.trim()).toBe('Response messages')

    await ui.press(ui.section('Response messages'))
    const body = () => ui.sectionBody('Response messages')!
    expect(body()).not.toBeNull()

    // 3 stacked blocks with exact switches and persistent hints.
    const text = body().textContent ?? ''
    expect(text).toContain('Shown when every step succeeds')
    expect(text).toContain('Leave blank to use the warning JD Edwards generates')
    expect(text).toContain('Leave blank to use the error JD Edwards generates')

    const sw = (label: string) => ui.controlForLabel<HTMLButtonElement>(label, body())!
    expect(sw('Include a success message').getAttribute('aria-checked')).toBe('false')
    expect(sw('Include a warning message').getAttribute('aria-checked')).toBe('false')
    expect(sw('Include an error message').getAttribute('aria-checked')).toBe('false')

    const textareas = () => Array.from(body().querySelectorAll<HTMLTextAreaElement>('textarea'))
    expect(textareas()).toHaveLength(3)
    for (const ta of textareas()) {
      expect(ta.getAttribute('rows')).toBe('3')
      expect(ta.disabled).toBe(true)
      expect(ta.placeholder).toBe('')
    }

    // Toggling each switch ON enables its text area and patches its wire key.
    await ui.press(sw('Include a success message'))
    expect(textareas().map((t) => t.disabled)).toEqual([false, true, true])

    await ui.press(sw('Include a warning message'))
    expect(textareas().map((t) => t.disabled)).toEqual([false, false, true])

    await ui.press(sw('Include an error message'))
    expect(textareas().map((t) => t.disabled)).toEqual([false, false, false])

    // Typing message text patches wire keys and updates header summary to Custom messages.
    await ui.typeTextArea(textareas()[0], 'Order processed')
    expect(ui.section('Response messages')!.textContent).toContain('Custom messages')
    await ui.typeTextArea(textareas()[1], 'Completed with warnings')
    await ui.typeTextArea(textareas()[2], 'Failed to update order')

    const saved = await ui.saveToStudio()
    expect(saved['includeMessage']).toBe(true)
    expect(saved['message']).toBe('Order processed')
    expect(saved['includeWarningMessage']).toBe(true)
    expect(saved['warningMessage']).toBe('Completed with warnings')
    expect(saved['includeErrorMessage']).toBe(true)
    expect(saved['errorMessage']).toBe('Failed to update order')
    assertNoNewGatedKeys(saved, baseMetaData())

    // Clearing all message text returns header summary to empty.
    await ui.typeTextArea(textareas()[0], '')
    await ui.typeTextArea(textareas()[1], '')
    await ui.typeTextArea(textareas()[2], '')
    expect(ui.section('Response messages')!.textContent!.trim()).toBe('Response messages')
  })

  it('AT2: inserts ${value} from the grouped Insert a value Select in §1.6 order, patches wire snapshot, and resets the Select cleanly', async () => {
    const ui = await mountEnd({
      metaData: baseMetaData({ includeMessage: true, message: 'Processed ' }),
    })

    await ui.press(ui.section('Response messages'))
    const body = () => ui.sectionBody('Response messages')!

    const selects = () => Array.from(body().querySelectorAll<HTMLSelectElement>('select'))
    expect(selects()).toHaveLength(3)
    // Success switch is ON -> first select enabled; Warning/Error switches are OFF -> disabled.
    expect(selects()[0]?.disabled).toBe(false)
    expect(selects()[1]?.disabled).toBe(true)
    expect(selects()[2]?.disabled).toBe(true)

    const successSelect = selects()[0]!
    expect(successSelect.querySelector('option[value=""]')?.textContent?.trim()).toBe(
      'Insert a value',
    )
    const groupLabels = Array.from(successSelect.querySelectorAll('optgroup')).map((g) => g.label)
    expect(groupLabels).toEqual([
      'Inputs',
      'Variables',
      'Values from earlier steps',
      'System values',
    ])
    const optionValues = Array.from(successSelect.querySelectorAll('option')).map((o) => o.value)
    expect(optionValues).toContain('BranchPlant')
    expect(optionValues).toContain('OrderTotal')
    expect(optionValues).toContain('OrderNumber')
    expect(optionValues).toContain('User ID')
    expect(optionValues).not.toContain('IgnoredOutput')

    // Choosing BranchPlant inserts ${BranchPlant} and resets the select back to placeholder.
    await ui.chooseSelect(successSelect, 'BranchPlant')
    const successTa = () => body().querySelectorAll<HTMLTextAreaElement>('textarea')[0]!
    expect(successTa().value).toBe('Processed ${BranchPlant}')
    expect(selects()[0]?.value).toBe('')

    // Inserting at a specific caret position splices cleanly.
    successTa().setSelectionRange(10, 10)
    await ui.chooseSelect(selects()[0], 'OrderNumber')
    expect(successTa().value).toBe('Processed ${OrderNumber}${BranchPlant}')
    expect(selects()[0]?.value).toBe('')

    const saved = await ui.saveToStudio()
    expect(saved['message']).toBe('Processed ${OrderNumber}${BranchPlant}')
  })

  it('AT3: toggles Status, Timestamp, and Server run time under Include in every response with undo/redo support, and disables all controls in read-only mode', async () => {
    const ui = await mountEnd()
    await ui.press(ui.section('Response messages'))
    const body = () => ui.sectionBody('Response messages')!

    expect(body().textContent).toContain('Include in every response')
    await ui.press(ui.controlForLabel<HTMLButtonElement>('Status', body()))
    await ui.press(ui.controlForLabel<HTMLButtonElement>('Timestamp', body()))
    await ui.press(ui.controlForLabel<HTMLButtonElement>('Server run time', body()))

    expect(
      ui.controlForLabel<HTMLButtonElement>('Status', body())?.getAttribute('aria-checked'),
    ).toBe('true')
    expect(
      ui.controlForLabel<HTMLButtonElement>('Timestamp', body())?.getAttribute('aria-checked'),
    ).toBe('true')
    expect(
      ui
        .controlForLabel<HTMLButtonElement>('Server run time', body())
        ?.getAttribute('aria-checked'),
    ).toBe('true')

    // Undo reverts Server run time; Redo restores it.
    await ui.press(ui.button('Undo', ui.container))
    expect(
      ui
        .controlForLabel<HTMLButtonElement>('Server run time', body())
        ?.getAttribute('aria-checked'),
    ).toBe('false')
    await ui.press(ui.button('Redo', ui.container))
    expect(
      ui
        .controlForLabel<HTMLButtonElement>('Server run time', body())
        ?.getAttribute('aria-checked'),
    ).toBe('true')

    const saved = await ui.saveToStudio()
    expect(saved['includeStatus']).toBe(true)
    expect(saved['includeTimestamp']).toBe(true)
    expect(saved['includeExecutionTime']).toBe(true)

    // Read-only (shared lifecycle) disables every switch, text area, and value picker.
    root?.dispose()
    const ro = await mountEnd({
      lifecycle: 'shared',
      metaData: baseMetaData({
        includeMessage: true,
        message: 'Saved custom message',
        includeStatus: true,
      }),
    })
    expect(ro.section('Response messages')?.textContent).toContain('Custom messages')
    await ro.press(ro.section('Response messages'))
    const roBody = ro.sectionBody('Response messages')!
    const switches = Array.from(roBody.querySelectorAll<HTMLButtonElement>('[role="switch"]'))
    const textareas = Array.from(roBody.querySelectorAll<HTMLTextAreaElement>('textarea'))
    const selects = Array.from(roBody.querySelectorAll<HTMLSelectElement>('select'))
    expect(switches).toHaveLength(6)
    expect(textareas).toHaveLength(3)
    expect(selects).toHaveLength(3)
    for (const el of [...switches, ...textareas, ...selects]) {
      expect(el.disabled).toBe(true)
    }
    expect(textareas[0]?.value).toBe('Saved custom message')
  })

  it('AT4: filters Response messages accurately for includeMessage, includeStatus, includeExecutionTime, and Custom messages with mark highlights and live match counts', async () => {
    const ui = await mountEnd({
      metaData: baseMetaData({ includeMessage: true, message: 'All good' }),
    })

    const cases: readonly (readonly [string, string, string])[] = [
      ['includeMessage', 'includeMessage', 'Server run time'],
      ['includeStatus', 'includeStatus', 'Include a success message'],
      ['includeExecutionTime', 'includeExecutionTime', 'Status'],
      ['Custom messages', 'Custom messages', 'Server run time'],
    ]

    for (const [query, expectedMark, hiddenText] of cases) {
      await ui.filter(query)
      expect(ui.section('Response messages')?.getAttribute('aria-expanded'), query).toBe('true')
      expect(ui.liveStatus()?.textContent, query).toMatch(/^\d+ match(?:es)?$/)
      const body = ui.sectionBody('Response messages')!
      const marks = Array.from(body.querySelectorAll('mark')).map((m) =>
        m.textContent?.toLowerCase(),
      )
      expect(marks, query).toContain(expectedMark.toLowerCase())
      expect(body.textContent, query).not.toContain(hiddenText)
    }
  })
})
