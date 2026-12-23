// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, expect, it } from 'vite-plus/test'

import { zIndex } from '@tamesystems/rondo-ui'

import { createOfflineStudioClient } from './index.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'

// happy-dom cannot parse `@layer` rules Remix inserts for `css()`, so record them to verify layout rules.
const insertedRules: string[] = []
CSSStyleSheet.prototype.insertRule = (rule: string) => {
  insertedRules.push(rule)
  return 0
}

function rulesFor(el: Element | null): string {
  if (el === null) {
    return ''
  }
  const classes = Array.from(el.classList)
  return insertedRules
    .filter((rule) => classes.some((name) => rule.includes(`.${name}`)))
    .join('\n')
}

const originalInnerWidth = window.innerWidth
let root: ReturnType<typeof createRoot> | undefined

function setViewportWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', {
    value: width,
    configurable: true,
    writable: true,
  })
}

afterEach(() => {
  root?.dispose()
  root = undefined
  document.body.replaceChildren()
  localStorage.clear()
  setViewportWidth(originalInnerWidth)
})

async function mountAt(width: number, editable = false) {
  setViewportWidth(width)
  const base = createOfflineStudioClient()
  const studioClient = editable
    ? {
        ...base,
        async getSingleUdo(udoType: Parameters<typeof base.getSingleUdo>[0], id: string) {
          return { ...(await base.getSingleUdo(udoType, id)), lifecycle: 'reserved' as const }
        },
      }
    : base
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
    container.querySelector<HTMLElement>('aside[aria-label="Step and Orchestration Inspector"]')
  const grid = () => container.querySelector('main')?.parentElement ?? null
  const filterInput = () => container.querySelector<HTMLInputElement>('#orch-inspector-filter')

  return {
    container,
    aside,
    grid,
    filterInput,
    settle,
    widenBtn: () => aside()?.querySelector<HTMLButtonElement>('[aria-label="Widen inspector"]'),
    narrowBtn: () => aside()?.querySelector<HTMLButtonElement>('[aria-label="Narrow inspector"]'),
    closeBtn: () => aside()?.querySelector<HTMLButtonElement>('[aria-label="Close inspector"]'),
    async press(el: HTMLElement | null | undefined) {
      expect(el).toBeTruthy()
      el!.click()
      await settle()
    },
    async select(kind: 'start' | 'end' | 'step', stepId = 'step_lookup_lot') {
      const el =
        kind === 'step'
          ? container.querySelector<HTMLElement>(`[data-step-id="${stepId}"]`)
          : container.querySelector<HTMLElement>(`[data-flow-node="${kind}"] button`)
      expect(el, kind).not.toBeNull()
      el!.click()
      await settle()
    },
    async typeFilter(query: string) {
      const input = filterInput()
      expect(input).not.toBeNull()
      input!.value = query
      input!.dispatchEvent(new Event('input', { bubbles: true }))
      await settle()
    },
    async pressKey(target: EventTarget, key: string) {
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      await settle()
    },
    async resizeTo(nextWidth: number) {
      setViewportWidth(nextWidth)
      window.dispatchEvent(new Event('resize'))
      await settle()
    },
  }
}

it('toggles between 400px standard and 640px wide inspector dock and remembers wide state across nodes and UDOs', async () => {
  const ui = await mountAt(1440)
  expect(ui.aside()?.querySelector('header h2')?.textContent).toBe('Start')

  const widen = ui.widenBtn()
  const close = ui.closeBtn()
  expect(widen).not.toBeNull()
  expect(close).not.toBeNull()
  // Widen inspector sits immediately before Close inspector in the header.
  expect(widen!.compareDocumentPosition(close!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(rulesFor(ui.grid())).toContain('248px minmax(0, 1fr) 400px')
  expect(rulesFor(ui.aside())).toContain('container-type: inline-size')

  // Widen to 640px.
  await ui.press(widen)
  expect(ui.widenBtn()).toBeNull()
  expect(ui.narrowBtn()).not.toBeNull()
  expect(rulesFor(ui.grid())).toContain('248px minmax(0, 1fr) 640px')

  // Switching to another node remembers the wide state.
  await ui.select('step')
  expect(ui.aside()?.querySelector('header h2')?.textContent).toBe('Check the lot')
  expect(ui.narrowBtn()).not.toBeNull()
  expect(rulesFor(ui.grid())).toContain('248px minmax(0, 1fr) 640px')

  await ui.select('end')
  expect(ui.aside()?.querySelector('header h2')?.textContent).toBe('End')
  expect(ui.narrowBtn()).not.toBeNull()

  // Switching to another orchestration UDO remembers the wide state for the session.
  const catalogButtons = Array.from(
    ui.container.querySelectorAll<HTMLButtonElement>('#orch-catalog-sidebar button'),
  ).filter((btn) => btn.textContent?.includes('ORCH_'))
  expect(catalogButtons.length).toBeGreaterThanOrEqual(2)
  await ui.press(catalogButtons[1])
  expect(ui.aside()?.querySelector('header h2')?.textContent).toBe('Start')
  expect(ui.narrowBtn()).not.toBeNull()
  expect(rulesFor(ui.grid())).toContain('248px minmax(0, 1fr) 640px')

  // Narrow returns to 400px standard width.
  await ui.press(ui.narrowBtn())
  expect(ui.narrowBtn()).toBeNull()
  expect(ui.widenBtn()).not.toBeNull()
  expect(rulesFor(ui.grid())).toContain('248px minmax(0, 1fr) 400px')
})

it('hides the widen toggle and uses standard 400px width at 920px viewport or after resizing from 1440px to 920px', async () => {
  const narrow = await mountAt(920)
  expect(narrow.aside()).not.toBeNull()
  expect(narrow.aside()?.querySelector('header h2')?.textContent).toBe('Start')
  expect(narrow.widenBtn()).toBeNull()
  expect(narrow.narrowBtn()).toBeNull()
  expect(rulesFor(narrow.grid())).toContain('minmax(0, 1fr) 400px')
  expect(rulesFor(narrow.grid())).not.toContain('640px')

  root?.dispose()
  root = undefined
  document.body.replaceChildren()

  const resized = await mountAt(1440)
  await resized.press(resized.widenBtn())
  expect(resized.narrowBtn()).not.toBeNull()
  expect(rulesFor(resized.grid())).toContain('640px')

  await resized.resizeTo(920)
  expect(resized.aside()).not.toBeNull()
  expect(resized.widenBtn()).toBeNull()
  expect(resized.narrowBtn()).toBeNull()
  expect(rulesFor(resized.grid())).toContain('minmax(0, 1fr) 400px')
  expect(rulesFor(resized.grid())).not.toContain('640px')
})

it('starts with catalog collapsed and 400px widenable inspector at 1000px Classic Page width with overlay catalog rail', async () => {
  const ui = await mountAt(1000)
  const showCatalogBtn = Array.from(ui.container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('Show Catalog'),
  )
  expect(showCatalogBtn).toBeDefined()
  expect(ui.container.querySelector('#orch-catalog-sidebar')).toBeNull()

  expect(ui.aside()).not.toBeNull()
  expect(rulesFor(ui.grid())).toContain('minmax(0, 1fr) 400px')
  expect(ui.widenBtn()).not.toBeNull()

  // Widening is available at 1000px (1000 - 640 = 360 >= 320).
  await ui.press(ui.widenBtn())
  expect(ui.narrowBtn()).not.toBeNull()
  expect(rulesFor(ui.grid())).toContain('minmax(0, 1fr) 640px')

  expect(rulesFor(ui.aside())).toContain('max-width: 899px')

  // Opening the catalog rail at 1000px overlays over the canvas at zIndex.drawer without adding a 248px grid column below 1360px, and collapses the inspector so the two never collide.
  await ui.press(showCatalogBtn)
  const sidebar = ui.container.querySelector('#orch-catalog-sidebar')
  expect(sidebar).not.toBeNull()
  const sidebarCss = rulesFor(sidebar)
  expect(sidebarCss).toContain('max-width: 1359px')
  expect(sidebarCss).toContain('position: absolute')
  expect(sidebarCss).toContain(`z-index: ${zIndex.drawer}`)
  expect(rulesFor(ui.grid())).toContain('max-width: 1359px')
  expect(ui.aside()).toBeNull()
})

it('focuses the inspector filter on slash outside text controls and leaves focus in text inputs', async () => {
  const ui = await mountAt(1440, true)
  const filter = ui.filterInput()!
  expect(filter.getAttribute('data-inspector-filter')).toBe('true')

  // From a button inside the inspector.
  const closeBtn = ui.closeBtn()!
  closeBtn.focus()
  expect(document.activeElement).toBe(closeBtn)
  await ui.pressKey(closeBtn, '/')
  expect(document.activeElement).toBe(filter)

  // From a non-node button inside the canvas main pane.
  const canvasBtn = Array.from(
    ui.container.querySelectorAll<HTMLButtonElement>('main button'),
  ).find((b) => !b.hasAttribute('data-flow-node') && b.closest('[data-flow-node]') === null)
  expect(canvasBtn).toBeDefined()
  canvasBtn!.focus()
  expect(document.activeElement).toBe(canvasBtn)
  await ui.pressKey(canvasBtn!, '/')
  expect(document.activeElement).toBe(filter)

  // From inside a text input, select, textarea, or contentEditable, focus stays put.
  await ui.select('step')
  const stepNameInput = ui
    .aside()
    ?.querySelector<HTMLInputElement>('#insp-step-name-step_lookup_lot')
  expect(stepNameInput).not.toBeNull()
  stepNameInput!.focus()
  expect(document.activeElement).toBe(stepNameInput)
  await ui.pressKey(stepNameInput!, '/')
  expect(document.activeElement).toBe(stepNameInput)

  const familySelect = ui.container.querySelector<HTMLSelectElement>('#orch-component-type')
  expect(familySelect).not.toBeNull()
  familySelect!.focus()
  await ui.pressKey(familySelect!, '/')
  expect(document.activeElement).toBe(familySelect)

  const editable = document.createElement('div')
  editable.setAttribute('contenteditable', 'true')
  editable.tabIndex = 0
  ui.container.append(editable)
  editable.focus()
  await ui.pressKey(editable, '/')
  expect(document.activeElement).toBe(editable)

  const area = document.createElement('textarea')
  ui.container.append(area)
  area.focus()
  await ui.pressKey(area, '/')
  expect(document.activeElement).toBe(area)
})

it('handles layered Escape: clears non-empty filter, returns focus to selected node, then clears selection', async () => {
  const ui = await mountAt(1440)
  const startNode = ui.container.querySelector<HTMLElement>('[data-flow-node="start"]')!
  expect(startNode).not.toBeNull()
  expect(startNode.querySelector('[aria-pressed="true"]')).not.toBeNull()

  const filter = ui.filterInput()!
  await ui.typeFilter('Lot')
  filter.focus()
  expect(filter.value).toBe('Lot')
  expect(document.activeElement).toBe(filter)

  // First Escape: clears filter while Start stays selected and focus stays in the inspector.
  await ui.pressKey(filter, 'Escape')
  expect(ui.filterInput()!.value).toBe('')
  expect(startNode.querySelector('[aria-pressed="true"]')).not.toBeNull()
  expect(ui.aside()?.querySelector('header h2')?.textContent).toBe('Start')
  expect(ui.aside()?.contains(document.activeElement)).toBe(true)

  // Second Escape: filter is empty and focus is inside inspector -> focus returns to Start node while Start stays selected.
  await ui.pressKey(document.activeElement!, 'Escape')
  expect(document.activeElement).toBe(startNode)
  expect(startNode.querySelector('[aria-pressed="true"]')).not.toBeNull()
  expect(ui.aside()?.querySelector('header h2')?.textContent).toBe('Start')

  // Third Escape on the Start node: clears selection to none.
  await ui.pressKey(startNode, 'Escape')
  expect(startNode.querySelector('[aria-pressed="true"]')).toBeNull()
  expect(ui.aside()?.querySelector('header h2')).toBeNull()
  expect(ui.aside()?.textContent).toContain('Identity')
})
