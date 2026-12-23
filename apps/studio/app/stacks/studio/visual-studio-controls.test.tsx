// @vitest-environment happy-dom
import { createRoot, type Handle } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { parseStackSpec, type StackSelection, type StackSpec } from '@tamesystems/rondo-stacks'

import type { CommandPaletteModalProps, PaletteCommand } from './CommandPaletteModal.tsx'
import { VisualStudio } from './VisualStudio.tsx'

const insertedCssRules: string[] = []
const insertRuleDesc = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'insertRule')
const originalInsertRule = insertRuleDesc?.value as
  | ((this: CSSStyleSheet, rule: string, index?: number) => number)
  | undefined
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  insertedCssRules.push(rule)
  try {
    return originalInsertRule ? originalInsertRule.call(this, rule, index) : 0
  } catch {
    return 0
  }
}

const paletteSpy = vi.hoisted<{
  onRunAction?: ((actionId: NonNullable<PaletteCommand['actionId']>) => void) | undefined
}>(() => ({}))

vi.mock('./CommandPaletteModal.tsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./CommandPaletteModal.tsx')>()
  return {
    ...actual,
    CommandPaletteModal(handle: Handle<CommandPaletteModalProps>) {
      const renderReal = actual.CommandPaletteModal(handle)
      return () => {
        paletteSpy.onRunAction = handle.props.onRunAction
        return renderReal()
      }
    },
  }
})

function makeSpec(cardDescription?: string): StackSpec {
  const parsed = parseStackSpec({
    version: 1,
    meta: { id: 'studio-controls-spec', title: 'Stack Alpha', description: 'App notes' },
    initialCard: 'card-a',
    initialState: { query: '' },
    orchestrations: {},
    cards: [
      {
        id: 'card-a',
        title: 'Card Alpha',
        ...(cardDescription !== undefined ? { description: cardDescription } : {}),
        blocks: [
          {
            kind: 'form',
            id: 'form-a',
            columns: 2,
            fields: [
              {
                id: 'fld-1',
                label: 'Item Number',
                stateKey: 'query',
                kind: 'text',
              },
            ],
            actions: [
              {
                id: 'btn-1',
                label: 'Search',
                variant: 'primary',
                actions: [],
              },
            ],
          },
        ],
      },
    ],
  })
  if (!parsed.ok) {
    throw new Error(`Invalid test fixture: ${parsed.errors.join(', ')}`)
  }
  return parsed.spec
}

function mountStudio(
  initialSpec: StackSpec,
  options: {
    readonly initialViewport?: 'cafeone'
    readonly initialFocusMode?: boolean | undefined
    readonly initialPanel?: 'outline' | 'flowMap' | undefined
    readonly initialSelection?: StackSelection | undefined
  } = {},
) {
  const { client } = createFakeOrchestrationClient(() => ({}))
  const enterpriseOne: EnterpriseOne = {
    client,
    user: { userId: 'CTRL_TEST', environment: 'JDV920' },
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  let currentSpec = initialSpec
  let currentSelection = options.initialSelection
  const onChange = vi.fn<(next: StackSpec) => void>()

  const render = (nextSpec: StackSpec, nextSelection = currentSelection) => {
    currentSpec = nextSpec
    currentSelection = nextSelection
    root.render(
      <VisualStudio
        spec={nextSpec}
        enterpriseOne={enterpriseOne}
        initialFocusMode={options.initialFocusMode}
        initialViewport={options.initialViewport}
        initialPanel={options.initialPanel}
        initialSelection={nextSelection}
        onChange={(updated) => {
          onChange(updated)
          render(updated)
        }}
      />,
    )
    root.flush()
  }

  render(initialSpec)
  return {
    container,
    root,
    onChange,
    getSpec: () => currentSpec,
    rerender: render,
    dispose: () => {
      root.dispose()
      container.remove()
    },
  }
}

function dispatchKey(
  target: EventTarget,
  key: string,
  init: Partial<KeyboardEventInit> = {},
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  })
  target.dispatchEvent(event)
  return event
}

describe('Studio Slice 3B-2: inline description clear, Escape propagation, rail toggles, and narrow grid', () => {
  const cleanups: (() => void)[] = []

  afterEach(() => {
    paletteSpy.onRunAction = undefined
    vi.restoreAllMocks()
    for (const fn of cleanups.splice(0)) {
      fn()
    }
    document.body.innerHTML = ''
  })

  it('switches between all six preview scenarios in a narrow canvas', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 600, 400),
    )
    const studio = mountStudio(makeSpec())
    cleanups.push(studio.dispose)
    await Promise.resolve()
    studio.root.flush()
    const choices = studio.container.querySelector<HTMLSelectElement>(
      'select[aria-label="Canvas preview data scenario"]',
    )
    expect(choices).not.toBeNull()
    expect(Array.from(choices!.options, (option) => option.textContent)).toEqual([
      'Sample',
      'Sandbox live',
      'Empty',
      '25 rows',
      'Error',
      'Unconfirmed',
    ])
    for (const value of ['sandbox', 'empty', 'dense', 'error', 'unknown', 'sample']) {
      choices!.value = value
      choices!.dispatchEvent(new Event('change', { bubbles: true }))
      studio.root.flush()
      expect(choices!.value).toBe(value)
      expect(studio.container.textContent?.includes('Previewing JDE error reply scenario')).toBe(
        value === 'error',
      )
    }
  })

  it('preserves keyboard focus when the scenario control swaps across the 1220px threshold', async () => {
    let width = 1320
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 0, width, 400),
    )
    const resize = new Set<() => void>()
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      queueMicrotask(() => callback(0))
      return 1
    })
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resize.add(callback)
        }
        observe() {}
        disconnect() {}
      },
    )
    cleanups.push(() => vi.unstubAllGlobals())
    const studio = mountStudio(makeSpec())
    cleanups.push(studio.dispose)
    await Promise.resolve()
    studio.root.flush()

    // Wide layout: focus a scenario SegmentedControl button.
    const group = studio.container.querySelector<HTMLElement>(
      '[aria-label="Canvas preview data scenario"]',
    )
    expect(group?.tagName).toBe('DIV')
    const sampleBtn = group!.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')!
    sampleBtn.focus()
    expect(document.activeElement).toBe(sampleBtn)

    // Narrow below 1220px: SegmentedControl swaps to <select> and keeps focus on the <select>.
    width = 1000
    for (const cb of resize) {
      cb()
    }
    await Promise.resolve()
    studio.root.flush()
    const select = studio.container.querySelector<HTMLSelectElement>(
      'select[aria-label="Canvas preview data scenario"]',
    )
    expect(select).not.toBeNull()
    expect(document.activeElement).toBe(select)

    // Widen back above 1220px: <select> swaps back to SegmentedControl and focuses the active button.
    width = 1320
    for (const cb of resize) {
      cb()
    }
    await Promise.resolve()
    studio.root.flush()
    const restoredGroup = studio.container.querySelector<HTMLElement>(
      '[aria-label="Canvas preview data scenario"]',
    )
    const restoredBtn = restoredGroup!.querySelector<HTMLButtonElement>(
      'button[aria-pressed="true"]',
    )
    expect(document.activeElement).toBe(restoredBtn)

    // Unfocused swap does not steal focus from another element.
    const otherButton = document.createElement('button')
    document.body.append(otherButton)
    otherButton.focus()
    width = 1000
    for (const cb of resize) {
      cb()
    }
    await Promise.resolve()
    studio.root.flush()
    expect(document.activeElement).toBe(otherButton)
  })

  it('warns only below the CaféOne target and clears the warning at full width', async () => {
    let width = 639
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 0, width, 400),
    )
    const resize = new Set<() => void>()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resize.add(callback)
        }
        observe() {}
        disconnect() {}
      },
    )
    cleanups.push(() => vi.unstubAllGlobals())
    const studio = mountStudio(makeSpec(), { initialViewport: 'cafeone' })
    cleanups.push(studio.dispose)
    const warning = 'CaféOne is narrower than 640px (639px). Use Focus mode or hide a panel.'
    await Promise.resolve()
    studio.root.flush()
    expect(studio.container.textContent).toContain(warning)
    const viewport = studio.container.querySelector<HTMLSelectElement>(
      'select[aria-label="EnterpriseOne canvas viewport width"]',
    )!
    viewport.value = 'full'
    viewport.dispatchEvent(new Event('change', { bubbles: true }))
    studio.root.flush()
    expect(studio.container.textContent).not.toContain(warning)
    viewport.value = 'cafeone'
    viewport.dispatchEvent(new Event('change', { bubbles: true }))
    studio.root.flush()
    expect(studio.container.textContent).toContain(warning)
    // Resize delivery must finish before a render can change the observed layout.
    width = 640
    for (const notify of resize) {
      notify()
    }
    await Promise.resolve()
    studio.root.flush()
    expect(studio.container.textContent).toContain(warning)
    await new Promise(requestAnimationFrame)
    studio.root.flush()
    expect(studio.container.textContent).not.toContain(warning)
    expect(studio.container.textContent).not.toContain('CaféOne is narrower')
    expect(studio.container.textContent).toContain('640px CaféOne')
    width = 1400
    for (const notify of resize) {
      notify()
    }
    await new Promise(requestAnimationFrame)
    studio.root.flush()
    const scenarios = studio.container.querySelector('[aria-label="Canvas preview data scenario"]')
    expect(scenarios?.querySelectorAll('button')).toHaveLength(6)
  })

  it('exposes each full outline label on hover, including fields and workflow sections', () => {
    const studio = mountStudio(makeSpec(), { initialPanel: 'outline' })
    cleanups.push(studio.dispose)
    const rail = studio.container.querySelector('aside[aria-label="Stack outline and resources"]')!
    const labels = Array.from(rail.querySelectorAll('button span'))
    for (const text of [
      'Card Alpha',
      'Form (1)',
      'Item Number',
      'Search',
      'Reactive Resources',
      'Stack settings & targets',
    ]) {
      const label = labels.find((node) => node.textContent === text && !node.firstElementChild)
      expect(label, text).toBeDefined()
      expect(label?.getAttribute('title'), text).toBe(text)
    }
  })

  it('AT1: clears card description when inline edit is submitted blank or blurred', () => {
    const studio = mountStudio(makeSpec('Initial card notes'))
    cleanups.push(studio.dispose)

    // Clear description to whitespace and press Enter -> clears description on spec
    const descBtnForEnter = studio.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Select card Card Alpha"]',
    )
    expect(descBtnForEnter).not.toBeNull()
    descBtnForEnter?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    studio.root.flush()

    const clearEnterInput = studio.container.querySelector<HTMLInputElement>(
      'input[aria-label="Edit card description inline"]',
    )
    expect(clearEnterInput).not.toBeNull()
    clearEnterInput!.value = '   '
    dispatchKey(clearEnterInput!, 'Enter')
    studio.root.flush()

    expect(studio.onChange).toHaveBeenCalledTimes(1)
    expect(studio.getSpec().cards[0]?.description).toBeUndefined()

    // Restore non-empty description, clear via blur -> clears description on spec
    studio.rerender(makeSpec('Restored card notes'))
    const descBtnForBlur = studio.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Select card Card Alpha"]',
    )
    descBtnForBlur?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    studio.root.flush()

    const clearBlurInput = studio.container.querySelector<HTMLInputElement>(
      'input[aria-label="Edit card description inline"]',
    )
    expect(clearBlurInput).not.toBeNull()
    clearBlurInput!.value = ''
    clearBlurInput!.dispatchEvent(new FocusEvent('blur', { bubbles: false }))
    studio.root.flush()

    expect(studio.onChange).toHaveBeenCalledTimes(2)
    expect(studio.getSpec().cards[0]?.description).toBeUndefined()
  })

  it('AT1 (unchanged): emits no patch when inline card description is committed unchanged', () => {
    const studio = mountStudio(makeSpec('Initial card notes'))
    cleanups.push(studio.dispose)

    const cardDescBtn = studio.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Select card Card Alpha"]',
    )
    expect(cardDescBtn).not.toBeNull()
    cardDescBtn?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    studio.root.flush()

    const unchangedInput = studio.container.querySelector<HTMLInputElement>(
      'input[aria-label="Edit card description inline"]',
    )
    expect(unchangedInput).not.toBeNull()
    expect(unchangedInput?.value).toBe('Initial card notes')
    dispatchKey(unchangedInput!, 'Enter')
    studio.root.flush()

    expect(studio.onChange).toHaveBeenCalledTimes(0)
    expect(studio.getSpec().cards[0]?.description).toBe('Initial card notes')
  })

  it('AT2: Escape in inline header editor cancels edit and stops propagation so selection does not step up', () => {
    const studio = mountStudio(makeSpec('Editable description'))
    cleanups.push(studio.dispose)

    // Case 1: block selected while stack title inline editor is open
    const stackTitleBtn = studio.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Select app Stack Alpha"]',
    )
    expect(stackTitleBtn).not.toBeNull()
    stackTitleBtn?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    studio.root.flush()

    // Keep inline header editor open while a block inside the card is selected
    studio.rerender(studio.getSpec(), {
      kind: 'block',
      cardId: 'card-a',
      blockId: 'form-a',
    })
    const titleInput = studio.container.querySelector<HTMLInputElement>(
      'input[aria-label="Edit app title inline"]',
    )
    expect(titleInput).not.toBeNull()
    expect(studio.container.querySelector('aside[aria-label="Inspector"]')?.textContent).toContain(
      'Form',
    )

    const windowEscSpy = vi.fn()
    window.addEventListener('keydown', windowEscSpy)
    cleanups.push(() => window.removeEventListener('keydown', windowEscSpy))

    dispatchKey(titleInput!, 'Escape')
    studio.root.flush()

    // Inline edit cancelled, event did not propagate to window, and selection stayed on the block
    expect(studio.container.querySelector('input[aria-label="Edit app title inline"]')).toBeNull()
    expect(windowEscSpy).not.toHaveBeenCalled()
    expect(
      studio.container.querySelector('button[aria-label="Select card Card Alpha"]')?.textContent,
    ).not.toContain('Card')
    expect(studio.container.querySelector('aside[aria-label="Inspector"]')?.textContent).toContain(
      'Form',
    )

    // Case 2: card description inline editor does not step card selection up to stack
    const cardDescBtn = studio.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Select card Card Alpha"]',
    )
    cardDescBtn?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    studio.root.flush()

    const descInput = studio.container.querySelector<HTMLInputElement>(
      'input[aria-label="Edit card description inline"]',
    )
    expect(descInput).not.toBeNull()
    dispatchKey(descInput!, 'Escape')
    studio.root.flush()

    expect(
      studio.container.querySelector('input[aria-label="Edit card description inline"]'),
    ).toBeNull()
    expect(windowEscSpy).not.toHaveBeenCalled()
    expect(
      studio.container.querySelector('button[aria-label="Select card Card Alpha"]')?.textContent,
    ).toContain('Card')
    expect(
      studio.container.querySelector('button[aria-label="Select app Stack Alpha"] span'),
    ).toBeNull()
  })

  it('AT3: Command Palette outline toggle and rail toggles share focus-mode exit behavior', () => {
    const studio = mountStudio(makeSpec('Card notes'), { initialFocusMode: true })
    cleanups.push(studio.dispose)

    const focusStage = () => studio.container.querySelector('[data-studio-focus-mode="true"]')
    const outlineAside = () =>
      studio.container.querySelector('aside[aria-label="Stack outline and resources"]')
    const inspectorAside = () => studio.container.querySelector('aside[aria-label="Inspector"]')

    expect(focusStage()).not.toBeNull()
    expect(outlineAside()).toBeNull()
    expect(inspectorAside()).toBeNull()

    // Open Command Palette via Ctrl+K and invoke its Outline toggle action
    dispatchKey(window, 'k', { ctrlKey: true })
    studio.root.flush()
    expect(paletteSpy.onRunAction).toBeTypeOf('function')

    paletteSpy.onRunAction?.('outline')
    studio.root.flush()

    expect(outlineAside()).not.toBeNull()
    expect(focusStage()).toBeNull()

    // Re-enter focus mode, then open inspector via Ctrl+\ shortcut -> exits focus mode cleanly
    const focusBtn = studio.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Focus true-size canvas mode"]',
    )
    expect(focusBtn).not.toBeNull()
    focusBtn?.click()
    studio.root.flush()
    expect(focusStage()).not.toBeNull()
    expect(inspectorAside()).toBeNull()

    dispatchKey(window, '\\', { ctrlKey: true })
    studio.root.flush()
    expect(inspectorAside()).not.toBeNull()
    expect(focusStage()).toBeNull()
  })

  it('AT4: outline-only workspace grid reserves a single canvas column below 960px', () => {
    const studio = mountStudio(makeSpec('Card notes'), { initialPanel: 'outline' })
    cleanups.push(studio.dispose)

    // Close inspector so outlineOpen=true and inspectorOpen=false
    const inspectorToggle = studio.container.querySelector<HTMLButtonElement>(
      'button[data-studio-inspector-toggle="true"]',
    )
    expect(inspectorToggle).not.toBeNull()
    inspectorToggle?.click()
    studio.root.flush()

    expect(
      studio.container.querySelector('aside[aria-label="Stack outline and resources"]'),
    ).not.toBeNull()
    expect(studio.container.querySelector('aside[aria-label="Inspector"]')).toBeNull()

    const canvasStageEl = studio.container
      .querySelector('[data-studio-scenario-bar="true"]')
      ?.closest('div')?.parentElement
    const workspaceGridEl = canvasStageEl?.parentElement
    expect(workspaceGridEl).not.toBeNull()

    const classes = Array.from(workspaceGridEl?.classList ?? [])
    expect(classes.length).toBeGreaterThanOrEqual(2)

    const outlineOnlyClass = classes.find((cls) =>
      insertedCssRules.some(
        (rule) => rule.includes(`.${cls}`) && rule.includes('200px minmax(0, 1fr)'),
      ),
    )
    expect(outlineOnlyClass).toBeDefined()

    const rulesForOutlineOnly = insertedCssRules.filter((rule) =>
      rule.includes(`.${outlineOnlyClass}`),
    )
    const hasNarrowSingleColumnBase = rulesForOutlineOnly.some((rule) => {
      const beforeMedia = rule.split('@media')[0] ?? ''
      return /grid-template-columns\s*:\s*minmax\(0,\s*1fr\)/.test(beforeMedia)
    })
    const hasWideOutlineMediaRule = rulesForOutlineOnly.some(
      (rule) =>
        rule.includes('@media (min-width: 960px)') &&
        /grid-template-columns\s*:\s*200px minmax\(0,\s*1fr\)/.test(rule),
    )

    expect(hasNarrowSingleColumnBase).toBe(true)
    expect(hasWideOutlineMediaRule).toBe(true)
  })

  it('AT5: shared addCard handler works from top bar and palette and block picker renders enabled/disabled options cleanly', () => {
    const studio = mountStudio(makeSpec('Card notes'))
    cleanups.push(studio.dispose)

    // Add card via top bar "+ Card" button
    const addCardBtn = Array.from(
      studio.container.querySelectorAll<HTMLButtonElement>('button'),
    ).find(
      (btn) =>
        btn.textContent?.trim() === '+ Card' ||
        btn.getAttribute('aria-label')?.includes('Add a new card'),
    )
    expect(addCardBtn).toBeDefined()
    addCardBtn?.click()
    studio.root.flush()
    expect(studio.getSpec().cards).toHaveLength(2)

    // Add another card via Command Palette's addCard action
    dispatchKey(window, 'k', { ctrlKey: true })
    studio.root.flush()
    paletteSpy.onRunAction?.('addCard')
    studio.root.flush()
    expect(studio.getSpec().cards).toHaveLength(3)

    // Open block picker and verify both enabled (form) and disabled (decisionBar) options render properly
    const addBlockBtn = Array.from(
      studio.container.querySelectorAll<HTMLButtonElement>('button'),
    ).find((btn) => btn.textContent?.includes('+ Add block'))
    expect(addBlockBtn).toBeDefined()
    addBlockBtn?.click()
    studio.root.flush()

    const formOption = studio.container.querySelector<HTMLButtonElement>(
      'button[data-block-picker-option="form"]',
    )
    expect(formOption).not.toBeNull()
    expect(formOption?.disabled).toBe(false)
    expect(formOption?.querySelector('[data-block-picker-reason]')).toBeNull()

    const decisionOption = studio.container.querySelector<HTMLButtonElement>(
      'button[data-block-picker-option="decisionBar"]',
    )
    expect(decisionOption).not.toBeNull()
    expect(decisionOption?.disabled).toBe(true)
    expect(decisionOption?.getAttribute('aria-disabled')).toBe('true')
    expect(
      (decisionOption?.querySelector('[data-block-picker-reason]')?.textContent ?? '').trim(),
    ).not.toBe('')
  })
})
