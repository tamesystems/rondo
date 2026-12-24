// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { PageShell } from '@tamesystems/rondo-ui'

import { createOfflineStudioClient } from './index.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import type { StudioReadClient } from './studio-client.ts'

// happy-dom cannot parse `@layer` rules Remix inserts for `css()`, so record them to verify layout rules.
const insertedRules: string[] = []
CSSStyleSheet.prototype.insertRule = (rule: string) => {
  insertedRules.push(rule)
  return 0
}

function rulesFor(el: Element | null | undefined): string {
  const classes = Array.from(el?.classList ?? [])
  return insertedRules
    .filter((rule) => classes.some((name) => rule.includes(`.${name}`)))
    .join('\n')
}

const originalInnerWidth = window.innerWidth
const roots: ReturnType<typeof createRoot>[] = []

function setViewportWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', {
    value: width,
    configurable: true,
    writable: true,
  })
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.replaceChildren()
  localStorage.clear()
  setViewportWidth(originalInnerWidth)
})

async function mountAt(width: number, overrides: Partial<StudioReadClient> = {}) {
  setViewportWidth(width)
  const base = createOfflineStudioClient()
  const client: StudioReadClient = {
    ...base,
    async getSingleUdo(udoType, id) {
      return { ...(await base.getSingleUdo(udoType, id)), lifecycle: 'reserved' }
    },
    ...overrides,
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  root.render(<OrchestratorStudio studioClient={client} />)
  root.flush()
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 25))
    root.flush()
  }
  await settle()

  const button = (label: string) =>
    Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (node) => node.textContent?.trim() === label || node.getAttribute('aria-label') === label,
    )
  const press = async (el: HTMLElement | null | undefined) => {
    expect(el).toBeTruthy()
    el!.focus()
    el!.click()
    await settle()
  }
  const dialog = () => container.querySelector<HTMLElement>('[role="dialog"]')
  const escape = async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await settle()
  }
  const selectedTab = () =>
    container.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? ''
  return { container, settle, button, press, dialog, escape, selectedTab }
}

describe('Review changes', () => {
  async function editedStudio() {
    const ui = await mountAt(1440)
    await ui.press(ui.container.querySelector<HTMLElement>('[data-step-id="step_lookup_lot"]'))
    const name = ui.container.querySelector<HTMLInputElement>('#insp-step-name-step_lookup_lot')!
    name.value = 'Verify the lot'
    name.dispatchEvent(new Event('input', { bubbles: true }))
    name.dispatchEvent(new Event('change', { bubbles: true }))
    await ui.settle()
    await ui.press(ui.button('Review changes (1)'))
    return ui
  }

  it('offers no review button until there is a local wire change', async () => {
    const ui = await mountAt(1440)
    const reviewButtons = () =>
      Array.from(ui.container.querySelectorAll('button')).filter((node) =>
        node.textContent?.includes('Review'),
      )
    expect(reviewButtons()).toHaveLength(0)
  })

  it('shows the outgoing wire diff and continues to the Lifecycle modal', async () => {
    const ui = await editedStudio()
    expect(ui.dialog()?.textContent).toContain('Outgoing wire changes')
    expect(ui.dialog()?.textContent).toContain('Verify the lot')

    await ui.press(ui.button('Continue to Lifecycle & Save'))
    expect(ui.container.textContent).not.toContain('Outgoing wire changes')
    expect(ui.container.querySelector('dialog')).not.toBeNull()
  })

  it('switches to Diff & Source', async () => {
    const ui = await editedStudio()
    await ui.press(ui.button('Inspect in Diff & Source'))
    expect(ui.dialog()).toBeNull()
    expect(ui.selectedTab()).toContain('Diff & Source')
  })

  it('closes on Escape without clearing the canvas selection', async () => {
    const ui = await editedStudio()
    await ui.escape()
    expect(ui.dialog()).toBeNull()
    expect(ui.container.querySelector('#insp-step-name-step_lookup_lot')).not.toBeNull()
  })

  it('shows kept-as-saved details in Diff & Source for a non-orchestration component', async () => {
    const base = createOfflineStudioClient()
    const ui = await mountAt(1440, {
      async getSingleUdo(udoType, id) {
        const single = await base.getSingleUdo(udoType, id)
        return { ...single, metaData: { ...single.metaData, vendorBlob: { a: 1 } } }
      },
    })
    const family = ui.container.querySelector<HTMLSelectElement>('#orch-component-type')!
    family.value = 'data_request'
    family.dispatchEvent(new Event('change', { bubbles: true }))
    await ui.settle()
    await ui.press(
      Array.from(ui.container.querySelectorAll<HTMLElement>('#orch-catalog-sidebar button')).find(
        (item) => item.textContent?.includes('SREQ_'),
      ),
    )
    expect(ui.container.querySelector('h2')?.textContent).not.toContain('ORCH_')
    await ui.press(
      Array.from(ui.container.querySelectorAll<HTMLElement>('[role="tab"]')).find((tab) =>
        tab.textContent?.includes('Diff & Source'),
      ),
    )
    expect(ui.container.querySelector('main')?.textContent).toContain('Kept as saved')
  })
})

describe('need attention badges on unselected steps', () => {
  it('badges an unselected step from the step inputs cache', async () => {
    const ui = await mountAt(1440, {
      getStepInputs: async () => [{ name: 'szNeverMapped', type: 'String', required: true }],
    })
    const card = ui.container.querySelector('[data-step-id="step_lookup_lot"]')
    expect(card?.getAttribute('aria-pressed')).not.toBe('true')
    expect(card?.closest('[data-flow-node="step"]')?.textContent).toContain('1 need attention')
  })

  it('counts a mapping whose source is missing beside a required unmapped input', async () => {
    const base = createOfflineStudioClient()
    const ui = await mountAt(1440, {
      getStepInputs: async () => [
        { name: 'szNeverMapped', type: 'String', required: true },
        { name: 'F41021.GONE', type: 'String', required: false },
      ],
      async getSingleUdo(udoType, id) {
        const single = await base.getSingleUdo(udoType, id)
        const steps = single.metaData['orchestrationSteps'] as readonly Record<string, unknown>[]
        const orchestrationSteps = steps.map((step) =>
          step['id'] === 'step_lookup_lot'
            ? { ...step, transformations: [{ input: 'NoSuchValue', output: 'F41021.GONE' }] }
            : step,
        )
        return { ...single, metaData: { ...single.metaData, orchestrationSteps } }
      },
    })
    const card = ui.container.querySelector('[data-step-id="step_lookup_lot"]')
    const text = card?.closest('[data-flow-node="step"]')?.textContent
    expect(text).toContain('2 need attention')
    expect(text).not.toContain('unmapped')
  })

  it('reports a failed step inputs request instead of silently omitting badges', async () => {
    const ui = await mountAt(1440, {
      getStepInputs: async () => Promise.reject(new Error('AIS said no')),
    })
    expect(ui.container.textContent).toContain('Unmapped counts are incomplete')
    await ui.press(ui.button('Show error details'))
    expect(ui.container.textContent).toContain('AIS said no')
  })
})

describe('640px overlays', () => {
  it('moves secondary flow actions into More and restores them across the 1200px boundary', async () => {
    const ui = await mountAt(640)
    const header = ui.container.querySelector('h2')!.closest('header')!
    const secondary = () =>
      header.textContent?.match(/Walkthrough|Reorder|Draft from description/g) ?? []
    const labels = ['Walkthrough', 'Reorder', 'Draft from description']
    expect(secondary()).toEqual([])
    expect(ui.button('Debugger')).toBeDefined()
    expect(ui.button('Add Step')).toBeDefined()
    await ui.press(ui.button('More'))
    expect(secondary()).toEqual(labels)
    await ui.press(ui.button('Reorder'))
    expect(ui.button('More')?.getAttribute('aria-expanded')).toBe('false')
    await ui.press(ui.button('More'))
    await ui.press(ui.button('Done'))
    for (const width of [1201, 1200, 721, 720]) {
      setViewportWidth(width)
      window.dispatchEvent(new Event('resize'))
      await ui.settle()
      expect(secondary()).toEqual(width === 1201 ? labels : [])
    }
  })

  it('keeps named icon-only history buttons beside the tabs without stray dividers', async () => {
    const ui = await mountAt(640)
    const bar = ui.container.querySelector('h2')!.closest('header')!.lastElementChild!
    expect(bar.querySelectorAll('span[aria-hidden="true"]:empty')).toHaveLength(0)
    for (const label of ['Undo', 'Redo']) {
      const button = ui.button(label)!
      expect(button.getAttribute('aria-label')).toBe(label)
      expect(button.querySelector('svg')).not.toBeNull()
      expect(button.querySelector('[hidden]')?.textContent).toBe(label)
      expect(bar.contains(button)).toBe(true)
    }
  })

  it('uses the drawer heading as the only Catalog title and retains the status', async () => {
    const ui = await mountAt(640)
    await ui.press(ui.button('Show Catalog'))
    const drawer = ui.dialog()!
    expect(drawer.textContent?.match(/Catalog/g)).toHaveLength(1)
    expect(drawer.querySelector('#orch-catalog-sidebar')?.textContent).toContain('Sandbox')
  })

  it.each([
    ['Show Inspector', 'Start', 'aside[aria-label="Step and Orchestration Inspector"]'],
    ['Show Catalog', 'Catalog', '#orch-catalog-sidebar'],
  ])('%s opens a modal drawer that Escape and the scrim dismiss', async (show, title, content) => {
    const ui = await mountAt(640)
    const toggle = ui.button(show)
    await ui.press(toggle)
    expect(ui.dialog()?.getAttribute('aria-label')).toBe(title)
    expect(ui.dialog()?.querySelector(content)).not.toBeNull()
    expect(ui.dialog()?.contains(document.activeElement)).toBe(true)

    await ui.escape()
    expect(ui.dialog()).toBeNull()
    expect(document.activeElement).toBe(toggle)

    await ui.press(toggle)
    await ui.press(ui.dialog()?.parentElement)
    expect(ui.dialog()).toBeNull()
  })

  it('moves an open catalog rail into a drawer when the window narrows', async () => {
    const ui = await mountAt(920)
    await ui.press(ui.button('Hide Inspector'))
    await ui.press(ui.button('Show Catalog'))
    setViewportWidth(640)
    window.dispatchEvent(new Event('resize'))
    await ui.settle()
    // The narrow breakpoint may close the rail or drawer it, but never leave it docked.
    const rail = ui.container.querySelector('#orch-catalog-sidebar')
    expect(rail === null || rail.closest('[role="dialog"]') !== null).toBe(true)
  })

  it('keeps the panes docked without a drawer at 1000px', async () => {
    const ui = await mountAt(1000)
    expect(ui.container.querySelector('aside')).not.toBeNull()
    expect(ui.dialog()).toBeNull()
  })
})

describe('full-height layout', () => {
  it('sizes the workbench by flex, not by a fixed viewport calculation', async () => {
    const ui = await mountAt(1440)
    const grid = ui.container.querySelector('main')?.parentElement
    expect(rulesFor(grid)).not.toContain('100dvh')
    expect(rulesFor(grid)).not.toContain('520px')
    expect(rulesFor(grid)).toContain('flex: 1 1 auto')
    expect(rulesFor(grid?.parentElement)).toContain('flex: 1 1 auto')
  })

  it('reclaims the gutter on the full-height page', () => {
    const container = document.createElement('div')
    const root = createRoot(container)
    roots.push(root)
    root.render(<PageShell header={null} fullHeight children={null} />)
    root.flush()
    const rules = rulesFor(container.querySelector('main'))
    expect(rules).not.toContain('scrollbar-gutter')
    expect(rules).toContain('padding: 6px 8px')
  })
})
