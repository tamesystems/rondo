// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { font } from '@tamesystems/rondo-ui'

import {
  createOfflineStudioClient,
  ORCHESTRATION_SYSTEM_VALUES,
  type StudioReadClient,
} from './index.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import { buildExampleRequest } from './start-inspector-model.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`; retain text to assert mono styling.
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
afterEach(() => {
  root?.dispose()
  root = undefined
  document.body.replaceChildren()
  localStorage.clear()
  vi.restoreAllMocks()
})

function customClient(
  overrides: {
    readonly lifecycle?: 'reserved' | 'shared'
    readonly inputTypes?: readonly Record<string, unknown>[]
    readonly withStepOutputs?: boolean
  } = {},
): StudioReadClient {
  const base = createOfflineStudioClient()
  return {
    ...base,
    async getSingleUdo(udoType, id) {
      const single = await base.getSingleUdo(udoType, id)
      if (id !== 'ORCH_260101001') {
        return single
      }
      const baseSteps = single.metaData['orchestrationSteps'] as Record<string, unknown>[]
      const steps = overrides.withStepOutputs
        ? baseSteps.map((step) => {
            if (step['id'] === 'step_lookup_lot') {
              return {
                ...step,
                outputMappings: {
                  formOutputMappings: [
                    {
                      formIndex: 0,
                      outputMappings: [{ id: 'F41021.PQOH', name: 'OnHandQty', type: 'Numeric' }],
                    },
                  ],
                },
              }
            }
            if (step['id'] === 'step_rule_lot_ok') {
              const trueActions = (step['trueActions'] as Record<string, unknown>[]).map((child) =>
                child['id'] === 'step_p4113_transfer'
                  ? {
                      ...child,
                      outputMappings: {
                        outputMappings: [{ id: 'F4111.DOC', name: 'TransferDoc', type: 'String' }],
                      },
                    }
                  : child,
              )
              return { ...step, trueActions }
            }
            return step
          })
        : baseSteps
      return {
        ...single,
        lifecycle: overrides.lifecycle ?? single.lifecycle,
        metaData: {
          ...single.metaData,
          ...(overrides.inputTypes !== undefined ? { inputTypes: overrides.inputTypes } : {}),
          orchestrationSteps: steps,
        },
      }
    },
  }
}

async function mount(studioClient: StudioReadClient) {
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  root.render(<OrchestratorStudio studioClient={studioClient} />)
  root.flush()
  async function settle() {
    await new Promise((resolve) => setTimeout(resolve, 25))
    root?.flush()
  }
  await settle()
  const aside = () =>
    container.querySelector<HTMLElement>('aside[aria-label="Step and Orchestration Inspector"]')!
  const buttons = () => Array.from(aside().querySelectorAll<HTMLButtonElement>('button'))
  const section = (title: string) =>
    buttons().find(
      (b) =>
        b.getAttribute('aria-controls')?.endsWith('-body') &&
        Array.from(b.querySelectorAll('span')).some((span) => span.textContent === title),
    )
  const sectionBody = (title: string) => {
    const id = section(title)?.getAttribute('aria-controls')
    return id ? aside().querySelector<HTMLElement>(`#${id}`) : null
  }
  return {
    container,
    aside,
    buttons,
    section,
    sectionBody,
    button: (label: string) =>
      buttons().find(
        (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
      ),
    async press(el: HTMLElement | null | undefined) {
      expect(el).toBeTruthy()
      el!.click()
      await settle()
    },
    async filter(query: string) {
      const input = container.querySelector<HTMLInputElement>('#orch-inspector-filter')!
      input.value = query
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await settle()
    },
    liveStatus: () => aside().querySelector<HTMLElement>('[aria-live="polite"]'),
  }
}

describe('op1-a1a-2 Start inspector sections', () => {
  it('AT1: renders Inputs row list, updating font.mono example request preview with Copy example, empty state, and read-only enforcement', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    const ui = await mount(
      customClient({
        lifecycle: 'reserved',
        inputTypes: [
          { name: 'Input_1', type: 'String', required: true, defaultValue: 'M30' },
          { name: 'Input_3', type: 'Numeric', required: false, defaultValue: '5' },
        ],
      }),
    )

    expect(ui.section('Inputs')?.getAttribute('aria-expanded')).toBe('true')
    const viewBtn = ui.button('View example request')
    expect(viewBtn).toBeDefined()
    expect(viewBtn?.getAttribute('aria-expanded')).toBe('false')
    expect(ui.sectionBody('Inputs')?.querySelector('pre')).toBeNull()

    await ui.press(viewBtn)
    expect(ui.button('View example request')?.getAttribute('aria-expanded')).toBe('true')
    const pre = () => ui.sectionBody('Inputs')?.querySelector('pre')
    expect(pre()).not.toBeNull()
    expect(rulesFor(pre()!)).toContain(font.mono)

    const expectedInitial = buildExampleRequest([
      { name: 'Input_1', type: 'String', required: true, defaultValue: 'M30', extra: {} },
      { name: 'Input_3', type: 'Numeric', required: false, defaultValue: '5', extra: {} },
    ])
    expect(pre()?.textContent).toBe(expectedInitial)

    await ui.press(ui.button('Copy example'))
    expect(writeText).toHaveBeenCalledWith(expectedInitial)

    // Add input allocates first unused Input_N (Input_2, skipping Input_1 and Input_3) and updates preview.
    await ui.press(ui.button('Add input'))
    expect(Object.keys(JSON.parse(pre()!.textContent!))).toEqual(['Input_1', 'Input_3', 'Input_2'])

    // Reorder moves Input_2 up above Input_3 and updates preview order.
    const moveUpButtons = ui
      .sectionBody('Inputs')!
      .querySelectorAll<HTMLButtonElement>('button[aria-label="Move up"]')
    expect(moveUpButtons).toHaveLength(3)
    await ui.press(moveUpButtons[2])
    expect(Object.keys(JSON.parse(pre()!.textContent!))).toEqual(['Input_1', 'Input_2', 'Input_3'])

    // Remove all inputs updates preview to {} and displays empty state copy.
    for (let i = 0; i < 3; i += 1) {
      const removeBtn = ui
        .sectionBody('Inputs')!
        .querySelector<HTMLButtonElement>('button[aria-label="Remove input"]')
      await ui.press(removeBtn)
    }
    expect(JSON.parse(pre()!.textContent!)).toEqual({})
    expect(ui.sectionBody('Inputs')?.textContent).toContain('This orchestration takes no inputs')

    // Read-only (shared) hides Add/Move/Remove controls while keeping preview readable.
    root?.dispose()
    const readOnlyUi = await mount(customClient({ lifecycle: 'shared' }))
    expect(readOnlyUi.button('Add input')).toBeUndefined()
    expect(readOnlyUi.aside().querySelector('button[aria-label="Move up"]')).toBeNull()
    expect(readOnlyUi.aside().querySelector('button[aria-label="Move down"]')).toBeNull()
    expect(readOnlyUi.aside().querySelector('button[aria-label="Remove input"]')).toBeNull()
    await readOnlyUi.press(readOnlyUi.button('View example request'))
    expect(readOnlyUi.sectionBody('Inputs')?.querySelector('pre')?.textContent).toContain(
      '"BranchPlant"',
    )
  })

  it('AT2: renders all 11 native System values read-only with types, hint, no header summary, and zero edit controls', async () => {
    const ui = await mount(customClient({ lifecycle: 'reserved' }))
    const header = ui.section('System values')
    expect(header).toBeDefined()
    expect(header?.getAttribute('aria-expanded')).toBe('false')
    expect(header?.textContent?.trim()).toBe('System values')

    await ui.press(header)
    const body = ui.sectionBody('System values')
    expect(body).not.toBeNull()
    expect(body?.textContent).toContain(
      'JD Edwards fills these in on every run. Use them in mappings, messages and outputs',
    )

    const rows = Array.from(body!.querySelectorAll('tbody tr'))
    expect(rows).toHaveLength(ORCHESTRATION_SYSTEM_VALUES.length)
    expect(rows).toHaveLength(11)

    const typeLabels: Readonly<Record<string, string>> = {
      String: 'Text',
      Numeric: 'Number',
      Boolean: 'Yes/No',
      Date: 'Date',
      Array: 'Array',
      Object: 'Object',
      File: 'File',
    }
    const rendered = rows.map((tr) =>
      Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim() ?? ''),
    )
    expect(rendered).toEqual(
      ORCHESTRATION_SYSTEM_VALUES.map((sv) => [sv.name, typeLabels[sv.type] ?? sv.type]),
    )

    expect(
      body!.querySelectorAll('input, select, textarea, button, [role="switch"], [contenteditable]'),
    ).toHaveLength(0)
  })

  it('AT3: lists Values from steps, selects the producing step on click, and shows empty copy when no step produces values', async () => {
    const ui = await mount(customClient({ lifecycle: 'reserved', withStepOutputs: true }))
    const header = ui.section('Values from steps')
    expect(header).toBeDefined()
    expect(header?.getAttribute('aria-expanded')).toBe('false')
    expect(header?.textContent).toContain('2 values')

    await ui.press(header)
    const body = ui.sectionBody('Values from steps')
    expect(body?.textContent).toContain('OnHandQty')
    expect(body?.textContent).toContain('Check the lot')
    expect(body?.textContent).toContain('TransferDoc')
    expect(body?.textContent).toContain('Post the transfer')

    // Click the branch-produced value row to select its producing step on canvas and in inspector.
    const transferRow = Array.from(body!.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('TransferDoc'),
    )
    await ui.press(transferRow)
    expect(
      ui.container.querySelector('[data-step-id="step_p4113_transfer"] [aria-pressed="true"]'),
    ).not.toBeNull()
    expect(ui.aside().querySelector('header h2')?.textContent).toBe('Post the transfer')

    // Empty case: orchestration with no step outputs.
    root?.dispose()
    const emptyUi = await mount(customClient({ lifecycle: 'reserved', withStepOutputs: false }))
    const emptyHeader = emptyUi.section('Values from steps')
    expect(emptyHeader?.textContent?.trim()).toBe('Values from steps')
    await emptyUi.press(emptyHeader)
    expect(emptyUi.sectionBody('Values from steps')?.textContent).toContain(
      'No step produces a value yet',
    )
  })

  it('AT4: filters Start options, section titles, input names, system value names, and step value names with mark highlights and live match counts', async () => {
    const ui = await mount(customClient({ lifecycle: 'reserved', withStepOutputs: true }))

    // Input name match with <mark> highlight
    await ui.filter('BranchPlant')
    expect(ui.section('Inputs')?.getAttribute('aria-expanded')).toBe('true')
    expect(ui.section('System values')).toBeUndefined()
    expect(ui.section('Values from steps')).toBeUndefined()
    expect(ui.liveStatus()?.textContent).toBe('1 match')
    expect(Array.from(ui.aside().querySelectorAll('mark')).map((m) => m.textContent)).toContain(
      'BranchPlant',
    )

    // START_OPTIONS wire keyword match
    await ui.filter('useBlankDefault')
    expect(ui.section('Inputs')?.getAttribute('aria-expanded')).toBe('true')
    expect(ui.section('System values')).toBeUndefined()
    expect(ui.liveStatus()?.textContent).toBe('1 match')

    // Section title match with <mark> inside section header
    await ui.filter('System values')
    expect(ui.section('System values')?.getAttribute('aria-expanded')).toBe('true')
    expect(
      Array.from(ui.section('System values')!.querySelectorAll('mark')).map((m) => m.textContent),
    ).toEqual(['System values'])
    expect(ui.liveStatus()?.textContent).toBe('1 match')

    // System value name match with <mark>
    await ui.filter('User ID')
    expect(ui.section('System values')?.getAttribute('aria-expanded')).toBe('true')
    expect(ui.section('Inputs')).toBeUndefined()
    expect(ui.liveStatus()?.textContent).toBe('2 matches')
    expect(
      Array.from(ui.sectionBody('System values')!.querySelectorAll('mark')).map(
        (m) => m.textContent,
      ),
    ).toEqual(['User ID', 'User ID'])

    // Step value name match with <mark>
    await ui.filter('OnHandQty')
    expect(ui.section('Values from steps')?.getAttribute('aria-expanded')).toBe('true')
    expect(ui.section('Inputs')).toBeUndefined()
    expect(ui.section('System values')).toBeUndefined()
    expect(ui.liveStatus()?.textContent).toBe('1 match')
    expect(
      Array.from(ui.sectionBody('Values from steps')!.querySelectorAll('mark')).map(
        (m) => m.textContent,
      ),
    ).toEqual(['OnHandQty'])
  })
})
