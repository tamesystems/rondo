import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { parseStackSpec, type StackSpec } from '@tamesystems/rondo-stacks'

import { VisualStudio } from './VisualStudio.tsx'

function nextFrames(count = 3): Promise<void> {
  return new Promise((resolve) => {
    let remaining = count
    const tick = () => {
      remaining -= 1
      if (remaining <= 0) {
        resolve()
      } else {
        requestAnimationFrame(tick)
      }
    }
    requestAnimationFrame(tick)
  })
}

async function waitUntil(predicate: () => boolean, maxAttempts = 25): Promise<void> {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (predicate()) {
      return
    }
    await nextFrames(2)
  }
}

function makeResponsiveSpec(): StackSpec {
  const parsed = parseStackSpec({
    version: 1,
    meta: { id: 'responsive-studio-spec', title: 'Responsive Studio', description: 'Layout check' },
    initialCard: 'card-a',
    initialState: {},
    orchestrations: {},
    cards: [
      {
        id: 'card-a',
        title: 'Card Alpha',
        blocks: [
          {
            kind: 'split',
            id: 'split-a',
            left: [{ kind: 'banner', id: 'banner-left', tone: 'info', message: 'Left split pane' }],
            right: [
              { kind: 'banner', id: 'banner-right', tone: 'success', message: 'Right split pane' },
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

function findElementWithText(root: ParentNode, text: string): HTMLElement {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    if (walker.currentNode.textContent?.trim() === text) {
      const parent = walker.currentNode.parentElement
      if (parent !== null) {
        return parent
      }
    }
  }
  throw new Error(`Could not find element with text "${text}"`)
}

const cleanups: (() => void)[] = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  document.body.innerHTML = ''
  document.body.style.margin = ''
  await page.viewport(1280, 800)
})

function mountRealStudio(options?: {
  readonly initialFocusMode?: boolean
  readonly initialViewport?: 'cafeone'
}) {
  document.body.style.margin = '0'
  const { client } = createFakeOrchestrationClient(() => ({}))
  const enterpriseOne: EnterpriseOne = {
    client,
    user: { userId: 'RESP_TEST', environment: 'JDV920' },
  }
  const container = document.createElement('div')
  Object.assign(container.style, {
    width: '100vw',
    height: '100vh',
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
  })
  document.body.append(container)

  const root = createRoot(container)
  const initialSpec = makeResponsiveSpec()
  const render = (nextSpec: StackSpec) => {
    root.render(
      <VisualStudio
        spec={nextSpec}
        enterpriseOne={enterpriseOne}
        initialFocusMode={options?.initialFocusMode}
        initialViewport={options?.initialViewport}
        onChange={(updated) => render(updated)}
      />,
    )
    root.flush()
  }
  render(initialSpec)

  const dispose = () => {
    root.dispose()
    container.remove()
  }
  cleanups.push(dispose)
  return { container, root, dispose }
}

describe('VisualStudio responsive @container and toolbar focus in real Chromium', () => {
  it('applies real CSS @container split layout and preserves focus across SegmentedControl <-> select between 1000px and 640px', async () => {
    await page.viewport(1000, 800)
    const studio = mountRealStudio({ initialFocusMode: true })

    // Wait for real ResizeObserver to measure controlWidth >= 900 at 1000px viewport.
    await waitUntil(
      () =>
        studio.container.querySelector('div[aria-label="EnterpriseOne canvas viewport width"]') !==
        null,
    )

    // Real CSS @container (min-width: 780px) places split panes side-by-side at 1000px.
    const leftPane1000 = findElementWithText(studio.container, 'Left split pane').closest(
      '[role="status"], [data-block-id], div',
    )!
    const rightPane1000 = findElementWithText(studio.container, 'Right split pane').closest(
      '[role="status"], [data-block-id], div',
    )!
    const leftRect1000 = leftPane1000.getBoundingClientRect()
    const rightRect1000 = rightPane1000.getBoundingClientRect()
    expect(leftRect1000.left).toBeLessThan(rightRect1000.left)
    expect(leftRect1000.right).toBeLessThanOrEqual(rightRect1000.left + 1)
    expect(Math.abs(leftRect1000.top - rightRect1000.top)).toBeLessThan(4)

    // Focus the active viewport SegmentedControl button before shrinking to 640px.
    const viewportGroup = studio.container.querySelector<HTMLElement>(
      'div[aria-label="EnterpriseOne canvas viewport width"]',
    )!
    const activeViewportBtn = viewportGroup.querySelector<HTMLButtonElement>(
      'button[aria-pressed="true"]',
    )!
    activeViewportBtn.focus()
    expect(document.activeElement).toBe(activeViewportBtn)

    // Shrink real Chromium viewport to 640px: controlWidth < 900 swaps SegmentedControl -> <select>
    // and CSS @container collapses the split panes into a single vertical column.
    await page.viewport(640, 800)
    await waitUntil(
      () =>
        studio.container.querySelector(
          'select[aria-label="EnterpriseOne canvas viewport width"]',
        ) !== null,
    )
    await nextFrames(3)

    const viewportSelect = studio.container.querySelector<HTMLSelectElement>(
      'select[aria-label="EnterpriseOne canvas viewport width"]',
    )!
    expect(viewportSelect).not.toBeNull()
    expect(document.activeElement).toBe(viewportSelect)

    const leftRect640 = findElementWithText(studio.container, 'Left split pane')
      .closest('[role="status"], [data-block-id], div')!
      .getBoundingClientRect()
    const rightRect640 = findElementWithText(studio.container, 'Right split pane')
      .closest('[role="status"], [data-block-id], div')!
      .getBoundingClientRect()
    expect(rightRect640.top).toBeGreaterThanOrEqual(leftRect640.bottom - 1)
    expect(Math.abs(leftRect640.left - rightRect640.left)).toBeLessThan(4)

    // Widen back to 1000px: <select> swaps back to SegmentedControl and preserves keyboard focus.
    await page.viewport(1000, 800)
    await waitUntil(
      () =>
        studio.container.querySelector('div[aria-label="EnterpriseOne canvas viewport width"]') !==
        null,
    )
    await nextFrames(3)

    const restoredGroup = studio.container.querySelector<HTMLElement>(
      'div[aria-label="EnterpriseOne canvas viewport width"]',
    )!
    const restoredBtn = restoredGroup.querySelector<HTMLButtonElement>(
      'button[aria-pressed="true"]',
    )!
    expect(document.activeElement).toBe(restoredBtn)
  })

  it('preserves focus across the 1220px scenario SegmentedControl <-> select threshold without stealing unrelated focus', async () => {
    await page.viewport(1360, 800)
    const studio = mountRealStudio({ initialFocusMode: true })

    await waitUntil(
      () =>
        studio.container.querySelector('div[aria-label="Canvas preview data scenario"]') !== null,
    )

    const scenarioGroup = studio.container.querySelector<HTMLElement>(
      'div[aria-label="Canvas preview data scenario"]',
    )!
    expect(scenarioGroup.querySelectorAll('button')).toHaveLength(6)
    const activeScenarioBtn = scenarioGroup.querySelector<HTMLButtonElement>(
      'button[aria-pressed="true"]',
    )!
    activeScenarioBtn.focus()
    expect(document.activeElement).toBe(activeScenarioBtn)

    await page.viewport(1000, 800)
    await waitUntil(
      () =>
        studio.container.querySelector('select[aria-label="Canvas preview data scenario"]') !==
        null,
    )
    await nextFrames(3)

    const scenarioSelect = studio.container.querySelector<HTMLSelectElement>(
      'select[aria-label="Canvas preview data scenario"]',
    )!
    expect(document.activeElement).toBe(scenarioSelect)

    await page.viewport(1360, 800)
    await waitUntil(
      () =>
        studio.container.querySelector('div[aria-label="Canvas preview data scenario"]') !== null,
    )
    await nextFrames(3)

    const restoredScenarioBtn = studio.container.querySelector<HTMLButtonElement>(
      'div[aria-label="Canvas preview data scenario"] button[aria-pressed="true"]',
    )!
    expect(document.activeElement).toBe(restoredScenarioBtn)

    // Unfocused breakpoint swap must never steal focus from another control.
    const externalBtn = document.createElement('button')
    externalBtn.textContent = 'External control'
    document.body.append(externalBtn)
    externalBtn.focus()
    expect(document.activeElement).toBe(externalBtn)

    await page.viewport(1000, 800)
    await waitUntil(
      () =>
        studio.container.querySelector('select[aria-label="Canvas preview data scenario"]') !==
        null,
    )
    await nextFrames(3)
    expect(document.activeElement).toBe(externalBtn)
  })

  it('shows and clears the real ResizeObserver CaféOne narrow-frame warning between narrow and wide viewports', async () => {
    await page.viewport(860, 800)
    const studio = mountRealStudio({ initialFocusMode: false, initialViewport: 'cafeone' })

    // At or below 1000px the inspector starts closed, so the frame only gets too narrow once it opens.
    const inspectorToggle = studio.container.querySelector<HTMLButtonElement>(
      '[data-studio-inspector-toggle="true"]',
    )!
    expect(inspectorToggle.getAttribute('aria-pressed')).toBe('false')
    await nextFrames(3)
    expect(studio.container.textContent).not.toContain('CaféOne is narrower than 640px')
    inspectorToggle.click()
    studio.root.flush()

    await waitUntil(() =>
      (studio.container.textContent ?? '').includes('CaféOne is narrower than 640px'),
    )
    expect(studio.container.textContent).toContain('CaféOne is narrower than 640px')

    await page.viewport(1080, 800)
    await waitUntil(
      () => !(studio.container.textContent ?? '').includes('CaféOne is narrower than 640px'),
    )
    expect(studio.container.textContent).not.toContain('CaféOne is narrower than 640px')
    expect(studio.container.textContent).toContain('640px CaféOne')
  })

  it('switches between all six preview scenarios in a narrow canvas and clears CaféOne warning at full viewport', async () => {
    await page.viewport(860, 800)
    const studio = mountRealStudio({ initialFocusMode: false, initialViewport: 'cafeone' })

    const inspectorToggle = studio.container.querySelector<HTMLButtonElement>(
      '[data-studio-inspector-toggle="true"]',
    )!
    inspectorToggle.click()
    studio.root.flush()
    await waitUntil(() =>
      (studio.container.textContent ?? '').includes('CaféOne is narrower than 640px'),
    )

    const viewport = studio.container.querySelector<HTMLSelectElement>(
      'select[aria-label="EnterpriseOne canvas viewport width"]',
    )!
    viewport.value = 'full'
    viewport.dispatchEvent(new Event('change', { bubbles: true }))
    studio.root.flush()
    await nextFrames(2)
    expect(studio.container.textContent).not.toContain('CaféOne is narrower than 640px')

    const choices = studio.container.querySelector<HTMLSelectElement>(
      'select[aria-label="Canvas preview data scenario"]',
    )!
    expect(choices).not.toBeNull()
    expect(Array.from(choices.options, (option) => option.textContent)).toEqual([
      'Sample',
      'Sandbox live',
      'Empty',
      '25 rows',
      'Error',
      'Unconfirmed',
    ])
    for (const value of ['sandbox', 'empty', 'dense', 'error', 'unknown', 'sample']) {
      choices.value = value
      choices.dispatchEvent(new Event('change', { bubbles: true }))
      studio.root.flush()
      expect(choices.value).toBe(value)
      expect(studio.container.textContent?.includes('Previewing JDE error reply scenario')).toBe(
        value === 'error',
      )
    }
  })
})
