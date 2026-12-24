// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test'
import { installTestWebLocks } from './test/web-locks.ts'

import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  serializeOrchestrationMetadata,
  type StudioReadClient,
  type StudioWriteClient,
} from './index.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`; retain rule text for assertions.
const insertedRules: string[] = []
CSSStyleSheet.prototype.insertRule = (rule: string) => {
  insertedRules.push(rule)
  return 0
}

function rulesFor(el: Element): string {
  const classes = Array.from(el.classList)
  return insertedRules
    .filter((rule) => classes.some((name) => rule.includes(`.${name}`)))
    .join('\n')
}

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

function customClient(
  lifecycle: 'reserved' | 'shared',
  inputTypes: readonly Record<string, unknown>[],
): StudioReadClient {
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
        lifecycle,
        metaData: { ...single.metaData, inputTypes },
      }
    },
  }
}

async function mountStudio(
  lifecycle: 'reserved' | 'shared',
  inputTypes: readonly Record<string, unknown>[],
) {
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
  const savedSnapshots: Readonly<Record<string, unknown>>[] = []
  const baseWrite = createOfflineStudioWriteClient()
  const writeClient: StudioWriteClient = {
    ...baseWrite,
    async saveUdo(udoType, doc, subType, options) {
      savedSnapshots.push(options?.metaData ?? serializeOrchestrationMetadata(doc))
      return baseWrite.saveUdo(udoType, doc, subType, options)
    },
  }
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  root.render(
    <OrchestratorStudio
      studioClient={customClient(lifecycle, inputTypes)}
      studioWriteClient={writeClient}
    />,
  )
  root.flush()
  async function settle() {
    await new Promise((resolve) => setTimeout(resolve, 25))
    root?.flush()
  }
  await settle()

  const aside = () =>
    container.querySelector<HTMLElement>('aside[aria-label="Step and Orchestration Inspector"]')!
  const allButtons = (scope: ParentNode = container) =>
    Array.from(scope.querySelectorAll<HTMLButtonElement>('button'))
  const button = (label: string, scope: ParentNode = aside()) =>
    allButtons(scope).find(
      (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
    )
  const sectionBody = (title: string) => {
    const header = allButtons(aside()).find(
      (b) =>
        b.getAttribute('aria-controls')?.endsWith('-body') &&
        Array.from(b.querySelectorAll('span')).some((span) => span.textContent === title),
    )
    const id = header?.getAttribute('aria-controls')
    return id ? aside().querySelector<HTMLElement>(`#${CSS.escape(id)}`) : null
  }
  const inputsBody = () => sectionBody('Inputs')!
  const rowButton = (name: string) =>
    Array.from(
      inputsBody().querySelectorAll<HTMLButtonElement>('[data-inspector-row] > button'),
    ).find((b) => b.textContent?.includes(name))
  const openEditor = () => inputsBody().querySelector<HTMLElement>('[id$="-editor"]:not([hidden])')
  const controlsForLabel = <T extends HTMLElement>(labelText: string, scope: ParentNode) =>
    Array.from(scope.querySelectorAll<HTMLLabelElement>('label'))
      .filter((l) => l.textContent?.trim() === labelText)
      .map((l) => {
        const targetId = l.getAttribute('for')
        return targetId ? scope.querySelector<T>(`#${CSS.escape(targetId)}`) : null
      })
      .filter((el): el is T => el !== null)
  const controlForLabel = <T extends HTMLElement>(labelText: string, scope: ParentNode) =>
    controlsForLabel<T>(labelText, scope)[0]

  async function press(el: HTMLElement | null | undefined) {
    expect(el).toBeTruthy()
    el!.click()
    await settle()
  }

  async function typeValue(input: HTMLInputElement | undefined, value: string) {
    expect(input).toBeTruthy()
    input!.value = value
    input!.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
  }

  async function chooseSelect(select: HTMLSelectElement | undefined, value: string) {
    expect(select).toBeTruthy()
    select!.value = value
    select!.dispatchEvent(new Event('change', { bubbles: true }))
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
    inputsBody,
    button,
    rowButton,
    openEditor,
    controlForLabel,
    controlsForLabel,
    press,
    typeValue,
    chooseSelect,
    saveToStudio,
  }
}

describe('op1-a1a-3 Start Inputs row editor', () => {
  it('AT1: blocks duplicate input names with inline error and updates cleanly on unique rename', async () => {
    const ui = await mountStudio('reserved', [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'ItemNumber', type: 'String', required: false },
    ])

    await ui.press(ui.button('View example request'))
    await ui.press(ui.rowButton('ItemNumber'))
    const editor = ui.openEditor()!
    expect(editor).toBeTruthy()

    const nameInput = ui.controlForLabel<HTMLInputElement>('Name', editor)
    await ui.typeValue(nameInput, 'BranchPlant')

    // Duplicate-name error renders and doc.inputs is NOT overwritten.
    expect(editor.querySelector('[role="alert"]')?.textContent).toBe(
      'Another input is already named BranchPlant',
    )
    expect(ui.controlForLabel<HTMLInputElement>('Name', editor)?.getAttribute('aria-invalid')).toBe(
      'true',
    )
    expect(Object.keys(JSON.parse(ui.inputsBody().querySelector('pre')!.textContent!))).toEqual([
      'BranchPlant',
      'ItemNumber',
    ])

    // Changing to a unique name updates cleanly and clears the error.
    await ui.typeValue(ui.controlForLabel<HTMLInputElement>('Name', editor), 'SkuCode')
    expect(editor.querySelector('[role="alert"]')).toBeNull()
    expect(ui.rowButton('SkuCode')).toBeTruthy()
    expect(Object.keys(JSON.parse(ui.inputsBody().querySelector('pre')!.textContent!))).toEqual([
      'BranchPlant',
      'SkuCode',
    ])

    const saved = await ui.saveToStudio()
    const savedInputs = saved['inputTypes'] as readonly Record<string, unknown>[]
    expect(savedInputs.map((r) => r['name'])).toEqual(['BranchPlant', 'SkuCode'])
  })

  it('AT2: persists displayName, explicit required=false, defaultValue, and useBlankDefault to wire and example request', async () => {
    const ui = await mountStudio('reserved', [
      { name: 'BranchPlant', type: 'String', required: true },
    ])

    await ui.press(ui.button('View example request'))
    await ui.press(ui.rowButton('BranchPlant'))
    const editor = ui.openEditor()!

    await ui.typeValue(ui.controlForLabel<HTMLInputElement>('Display name', editor), 'Branch Plant')
    await ui.press(ui.controlForLabel<HTMLButtonElement>('Required', editor))
    await ui.typeValue(ui.controlForLabel<HTMLInputElement>('Default value', editor), 'M30')
    expect(JSON.parse(ui.inputsBody().querySelector('pre')!.textContent!)).toEqual({
      BranchPlant: 'M30',
    })

    await ui.press(ui.controlForLabel<HTMLButtonElement>('Use blank as the default', editor))

    const saved = await ui.saveToStudio()
    const savedRow = (saved['inputTypes'] as readonly Record<string, unknown>[])[0]!
    expect(savedRow['displayName']).toBe('Branch Plant')
    expect(Object.hasOwn(savedRow, 'required')).toBe(true)
    expect(savedRow['required']).toBe(false)
    expect(savedRow['defaultValue']).toBe('M30')
    expect(savedRow['useBlankDefault']).toBe(true)
    // Never writes unverified wire keys.
    expect(savedRow['dateFormat']).toBeUndefined()
    expect(savedRow['defaultValueCode']).toBeUndefined()
    expect(savedRow['defaultRows']).toBeUndefined()
    expect(savedRow['defaultArray']).toBeUndefined()

    // Clearing Display name and Default value while Use blank as the default is on clears wire displayName and emits "".
    await ui.typeValue(ui.controlForLabel<HTMLInputElement>('Display name', ui.openEditor()!), '')
    await ui.typeValue(ui.controlForLabel<HTMLInputElement>('Default value', ui.openEditor()!), '')
    expect(JSON.parse(ui.inputsBody().querySelector('pre')!.textContent!)).toEqual({
      BranchPlant: '',
    })
    const savedCleared = await ui.saveToStudio()
    const clearedRow = (savedCleared['inputTypes'] as readonly Record<string, unknown>[])[0]!
    expect(clearedRow['displayName']).toBeUndefined()
    expect(clearedRow['defaultValue']).toBeUndefined()
    expect(clearedRow['useBlankDefault']).toBe(true)
  })

  it('AT3: preserves unknown saved wire types read-only with Oracle hint and switches known types cleanly', async () => {
    const ui = await mountStudio('reserved', [
      { name: 'OracleCustom', type: 'CustomJdeType', required: false },
      { name: 'Quantity', type: 'String', required: false },
    ])

    expect(ui.rowButton('OracleCustom')?.textContent).toContain('CustomJdeType')
    await ui.press(ui.rowButton('OracleCustom'))
    const customEditor = ui.openEditor()!
    const customTypeControl = ui.controlForLabel<HTMLSelectElement>('Type', customEditor)
    expect(customTypeControl).toBeTruthy()
    expect(customTypeControl?.value).toBe('CustomJdeType')
    expect(customTypeControl?.disabled).toBe(true)
    expect(customEditor.textContent).toContain("Type kept as saved in Oracle's Studio")

    // Edit Display name on the custom-type row so a save diff runs, then change Quantity's known type.
    await ui.typeValue(
      ui.controlForLabel<HTMLInputElement>('Display name', customEditor),
      'Oracle Custom',
    )
    await ui.press(ui.rowButton('Quantity'))
    const qtyEditor = ui.openEditor()!
    const qtyTypeSelect = ui.controlForLabel<HTMLSelectElement>('Type', qtyEditor)
    expect(qtyTypeSelect?.disabled).toBe(false)
    await ui.chooseSelect(qtyTypeSelect, 'Numeric')

    const saved = await ui.saveToStudio()
    const savedInputs = saved['inputTypes'] as readonly Record<string, unknown>[]
    expect(savedInputs[0]?.['type']).toBe('CustomJdeType')
    expect(savedInputs[0]?.['displayName']).toBe('Oracle Custom')
    expect(savedInputs[1]?.['type']).toBe('Numeric')
  })

  it('AT4: manages nested array[] child fields with plural parent summary and live example request', async () => {
    const ui = await mountStudio('reserved', [
      { name: 'OrderLines', type: 'String', required: false },
    ])

    await ui.press(ui.button('View example request'))
    await ui.press(ui.rowButton('OrderLines'))
    const editor = ui.openEditor()!

    await ui.chooseSelect(ui.controlForLabel<HTMLSelectElement>('Type', editor), 'Array')
    expect(ui.rowButton('OrderLines')?.textContent).toContain('Array')
    await ui.press(ui.button('Add field to OrderLines', editor))
    expect(ui.rowButton('OrderLines')?.textContent).toContain('array of 1 field')

    // Child fields live inside an indented nested block (16px) and support chevron disclosure.
    const nested = editor.querySelector<HTMLElement>('[data-array-children]')!
    expect(nested).toBeTruthy()
    expect(rulesFor(nested)).toContain('padding-inline-start: 16px')
    const firstChildToggle = nested.querySelector<HTMLButtonElement>('button[aria-expanded]')!
    expect(firstChildToggle.getAttribute('aria-expanded')).toBe('true')
    await ui.press(firstChildToggle)
    expect(
      ui
        .openEditor()!
        .querySelector<HTMLButtonElement>('[data-array-children] button[aria-expanded]')
        ?.getAttribute('aria-expanded'),
    ).toBe('false')
    await ui.press(
      ui
        .openEditor()!
        .querySelector<HTMLButtonElement>('[data-array-children] button[aria-expanded]'),
    )
    const nestedOpen = ui.openEditor()!.querySelector<HTMLElement>('[data-array-children]')!
    await ui.typeValue(ui.controlForLabel<HTMLInputElement>('Name', nestedOpen), 'ItemNumber')
    await ui.typeValue(
      ui.controlForLabel<HTMLInputElement>('Display name', nestedOpen),
      'Item Number',
    )
    await ui.chooseSelect(ui.controlForLabel<HTMLSelectElement>('Type', nestedOpen), 'String')
    await ui.press(ui.controlForLabel<HTMLButtonElement>('Required', nestedOpen))
    await ui.press(ui.controlForLabel<HTMLButtonElement>('Use blank as the default', nestedOpen))

    // Add a second child field and verify pluralization ("array of 2 fields") and example JSON.
    await ui.press(ui.button('Add field to OrderLines', editor))
    expect(ui.rowButton('OrderLines')?.textContent).toContain('array of 2 fields')
    const nestedAfterSecond = ui.openEditor()!.querySelector<HTMLElement>('[data-array-children]')!
    const childNameInputs = ui.controlsForLabel<HTMLInputElement>('Name', nestedAfterSecond)
    const childTypeSelects = ui.controlsForLabel<HTMLSelectElement>('Type', nestedAfterSecond)
    expect(childNameInputs).toHaveLength(2)
    await ui.typeValue(childNameInputs[1], 'Qty')
    await ui.chooseSelect(childTypeSelects[1], 'Numeric')

    expect(JSON.parse(ui.inputsBody().querySelector('pre')!.textContent!)).toEqual({
      OrderLines: [{ ItemNumber: '', Qty: 0 }],
    })

    // Remove second child field and verify summary and serialized wire array[].
    const removeButtons = ui
      .openEditor()!
      .querySelectorAll<HTMLButtonElement>('button[aria-label="Remove field"]')
    expect(removeButtons).toHaveLength(2)
    await ui.press(removeButtons[1])
    expect(ui.rowButton('OrderLines')?.textContent).toContain('array of 1 field')
    expect(JSON.parse(ui.inputsBody().querySelector('pre')!.textContent!)).toEqual({
      OrderLines: [{ ItemNumber: '' }],
    })

    const saved = await ui.saveToStudio()
    const savedRow = (saved['inputTypes'] as readonly Record<string, unknown>[])[0]!
    expect(savedRow['type']).toBe('Array')
    expect(savedRow['array']).toEqual([
      {
        name: 'ItemNumber',
        displayName: 'Item Number',
        type: 'String',
        required: true,
        useBlankDefault: true,
      },
    ])
    expect(savedRow['defaultRows']).toBeUndefined()
    expect(savedRow['defaultArray']).toBeUndefined()
  })

  it('AT5: renders all parent and child array fields disabled in read-only mode without Add field or Remove buttons', async () => {
    const ui = await mountStudio('shared', [
      {
        name: 'OrderLines',
        displayName: 'Order Lines',
        type: 'Array',
        required: true,
        array: [
          {
            name: 'ItemNumber',
            displayName: 'Item Number',
            type: 'String',
            required: true,
            useBlankDefault: false,
          },
        ],
      },
    ])

    expect(ui.rowButton('OrderLines')?.textContent).toContain('array of 1 field · Required')
    await ui.press(ui.rowButton('OrderLines'))
    const editor = ui.openEditor()!

    const nameInputs = ui.controlsForLabel<HTMLInputElement>('Name', editor)
    const displayInputs = ui.controlsForLabel<HTMLInputElement>('Display name', editor)
    const typeSelects = ui.controlsForLabel<HTMLSelectElement>('Type', editor)
    const requiredSwitches = ui.controlsForLabel<HTMLButtonElement>('Required', editor)
    const blankSwitches = ui.controlsForLabel<HTMLButtonElement>('Use blank as the default', editor)

    expect(nameInputs).toHaveLength(2)
    expect(displayInputs).toHaveLength(2)
    expect(typeSelects).toHaveLength(2)
    expect(requiredSwitches).toHaveLength(2)
    expect(blankSwitches).toHaveLength(1)

    for (const el of [...nameInputs, ...displayInputs, ...typeSelects]) {
      expect(el.disabled).toBe(true)
    }
    for (const sw of [...requiredSwitches, ...blankSwitches]) {
      expect(sw.disabled).toBe(true)
    }
    expect(ui.button('Add field to OrderLines', editor)).toBeUndefined()
    expect(editor.querySelector('button[aria-label="Remove field"]')).toBeNull()
  })
})
