import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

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

function pointerEvent(type: string, clientX: number, clientY: number): PointerEvent {
  return new PointerEvent(type, {
    clientX,
    clientY,
    button: 0,
    buttons: type === 'pointerup' ? 0 : 1,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    bubbles: true,
    cancelable: true,
  })
}

function keyEvent(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  return new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
}

function makeMovesSpec(): StackSpec {
  const parsed = parseStackSpec({
    version: 1,
    meta: { id: 'visual-studio-real-moves', title: 'Real Chromium Moves' },
    initialCard: 'card-a',
    initialState: {},
    orchestrations: {},
    cards: [
      {
        id: 'card-a',
        title: 'Card Alpha',
        blocks: [
          {
            kind: 'section',
            id: 'section-a',
            title: 'Section Alpha',
            description: 'First draggable section',
            blocks: [
              {
                kind: 'banner',
                id: 'banner-nested',
                tone: 'info',
                message: 'Nested inside Section Alpha',
              },
            ],
          },
          {
            kind: 'banner',
            id: 'banner-b',
            tone: 'warning',
            message: 'Middle banner block',
          },
          {
            kind: 'banner',
            id: 'banner-c',
            tone: 'success',
            message: 'Bottom banner block',
          },
        ],
      },
      {
        id: 'card-b',
        title: 'Card Beta',
        blocks: [
          {
            kind: 'banner',
            id: 'banner-beta',
            tone: 'info',
            message: 'Beta card content',
          },
        ],
      },
      {
        id: 'card-c',
        title: 'Card Gamma',
        blocks: [],
      },
    ],
  })
  if (!parsed.ok) {
    throw new Error(`Invalid test fixture: ${parsed.errors.join(', ')}`)
  }
  return parsed.spec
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

function mountStudio(
  initialSpec: StackSpec = makeMovesSpec(),
  options?: { readonly focusMode?: boolean },
) {
  document.body.style.margin = '0'
  const { client } = createFakeOrchestrationClient(() => ({}))
  const enterpriseOne: EnterpriseOne = {
    client,
    user: { userId: 'MOVES_BROWSER_TEST', environment: 'JDV920' },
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
  let latestSpec = initialSpec
  const onChange = vi.fn<(next: StackSpec) => void>()
  const render = (spec: StackSpec) => {
    latestSpec = spec
    root.render(
      <VisualStudio
        spec={spec}
        enterpriseOne={enterpriseOne}
        initialFocusMode={options?.focusMode ?? true}
        onChange={(updated) => {
          onChange(updated)
          render(updated)
        }}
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

  return {
    container,
    root,
    onChange,
    rerender: render,
    currentSpec: () => latestSpec,
    dispose,
  }
}

function centerOf(el: HTMLElement): { x: number; y: number } {
  const rect = el.getBoundingClientRect()
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

async function waitForStudioSettled(container: HTMLElement): Promise<void> {
  // Wait for the toolbar ResizeObserver to measure the real viewport width before recording rects.
  await waitUntil(
    () =>
      container.querySelector('select[aria-label="Canvas preview data scenario"]') !== null ||
      container.querySelector('div[aria-label="Canvas preview data scenario"]') !== null,
  )
  await nextFrames(4)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('VisualStudio pointer drag, Escape cancel, keyboard moves & focus in real Chromium', () => {
  it('reorders blocks and cards via real pointer drag with flush floating clone geometry', async () => {
    await page.viewport(1360, 860)
    const studio = mountStudio()
    await waitForStudioSettled(studio.container)

    const sectionEl = studio.container.querySelector<HTMLElement>(
      '[data-drag-id="block:card-a:section-a"]',
    )!
    const middleEl = studio.container.querySelector<HTMLElement>(
      '[data-drag-id="block:card-a:banner-b"]',
    )!
    const bottomEl = studio.container.querySelector<HTMLElement>(
      '[data-drag-id="block:card-a:banner-c"]',
    )!
    expect(sectionEl).not.toBeNull()
    expect(middleEl).not.toBeNull()
    expect(bottomEl).not.toBeNull()

    const sectionRect = sectionEl.getBoundingClientRect()
    const middleRect = middleEl.getBoundingClientRect()
    const bottomRect = bottomEl.getBoundingClientRect()

    // Real Chromium layout places blocks vertically in spec order with non-zero heights.
    expect(sectionRect.height).toBeGreaterThan(40)
    expect(sectionRect.width).toBeGreaterThan(200)
    expect(sectionRect.bottom).toBeLessThanOrEqual(middleRect.top + 2)
    expect(middleRect.bottom).toBeLessThanOrEqual(bottomRect.top + 2)

    // Drag Section Alpha down onto the bottom banner block.
    const startX = sectionRect.left + 48
    const startY = sectionRect.top + 20
    const dropX = bottomRect.left + 48
    const dropY = bottomRect.bottom - 10

    sectionEl.dispatchEvent(pointerEvent('pointerdown', startX, startY))
    window.dispatchEvent(pointerEvent('pointermove', dropX, dropY))
    studio.root.flush()
    await nextFrames(3)

    const floating = document.querySelector<HTMLElement>('[data-drag-floating="true"]')
    expect(floating).not.toBeNull()
    const floatingRect = floating!.getBoundingClientRect()
    const clone = floating!.firstElementChild as HTMLElement
    expect(clone).not.toBeNull()
    const cloneRect = clone.getBoundingClientRect()

    // Floating wrapper scales grabbed card by 1.015x (no collapse) and clone sits flush inside it.
    expect(floatingRect.width).toBeCloseTo(sectionRect.width * 1.015, 0)
    expect(floatingRect.height).toBeCloseTo(sectionRect.height * 1.015, 0)
    expect(Math.abs(cloneRect.left - floatingRect.left)).toBeLessThan(2)
    expect(Math.abs(cloneRect.top - floatingRect.top)).toBeLessThan(2)
    expect(Math.abs(cloneRect.width - floatingRect.width)).toBeLessThan(2)
    expect(Math.abs(cloneRect.height - floatingRect.height)).toBeLessThan(2)

    window.dispatchEvent(pointerEvent('pointerup', dropX, dropY))
    studio.root.flush()
    await sleep(240)
    await nextFrames(2)

    expect(studio.onChange).toHaveBeenCalledTimes(1)
    expect(studio.currentSpec().cards[0]!.blocks.map((block) => block.id)).toEqual([
      'banner-b',
      'banner-c',
      'section-a',
    ])
    expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
    expect(document.querySelector('[data-drag-probe="true"]')).toBeNull()

    // Real DOM rects now match the committed order.
    const nextMiddleRect = studio.container
      .querySelector<HTMLElement>('[data-drag-id="block:card-a:banner-b"]')!
      .getBoundingClientRect()
    const nextBottomRect = studio.container
      .querySelector<HTMLElement>('[data-drag-id="block:card-a:banner-c"]')!
      .getBoundingClientRect()
    const nextSectionRect = studio.container
      .querySelector<HTMLElement>('[data-drag-id="block:card-a:section-a"]')!
      .getBoundingClientRect()
    expect(nextMiddleRect.bottom).toBeLessThanOrEqual(nextBottomRect.top + 2)
    expect(nextBottomRect.bottom).toBeLessThanOrEqual(nextSectionRect.top + 2)

    // Reorder a card pill horizontally in the top bar too.
    const cardA = studio.container.querySelector<HTMLElement>('[data-drag-id="card:card-a"]')!
    const cardC = studio.container.querySelector<HTMLElement>('[data-drag-id="card:card-c"]')!
    const cardARect = cardA.getBoundingClientRect()
    const cardCCenter = centerOf(cardC)
    expect(cardARect.right).toBeLessThan(cardCCenter.x)

    const cardAStart = centerOf(cardA)
    cardA.dispatchEvent(pointerEvent('pointerdown', cardAStart.x, cardAStart.y))
    window.dispatchEvent(pointerEvent('pointermove', cardCCenter.x, cardCCenter.y))
    studio.root.flush()
    await nextFrames(3)

    const cardFloating = document.querySelector<HTMLElement>('[data-drag-floating="true"]')
    expect(cardFloating).not.toBeNull()
    expect(cardFloating!.getBoundingClientRect().width).toBeCloseTo(cardARect.width * 1.015, 0)
    expect(cardFloating!.getBoundingClientRect().height).toBeCloseTo(cardARect.height * 1.015, 0)

    window.dispatchEvent(pointerEvent('pointerup', cardCCenter.x, cardCCenter.y))
    studio.root.flush()
    await nextFrames(3)

    expect(studio.currentSpec().cards.map((card) => card.id)).toEqual([
      'card-b',
      'card-c',
      'card-a',
    ])
    expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
  })

  it('Escape cancel mid-drag restores exact rest layout with zero leftover floating or probe nodes', async () => {
    await page.viewport(1360, 860)
    const studio = mountStudio()
    await waitForStudioSettled(studio.container)

    const sectionEl = studio.container.querySelector<HTMLElement>(
      '[data-drag-id="block:card-a:section-a"]',
    )!
    const middleEl = studio.container.querySelector<HTMLElement>(
      '[data-drag-id="block:card-a:banner-b"]',
    )!
    const bottomEl = studio.container.querySelector<HTMLElement>(
      '[data-drag-id="block:card-a:banner-c"]',
    )!

    // Select Section Alpha first so we also prove Escape during drag does not leak to studio Escape selection step-up.
    sectionEl.click()
    studio.root.flush()
    await nextFrames(2)
    expect(sectionEl.getAttribute('data-edit-selected')).toBe('true')

    const restSection = sectionEl.getBoundingClientRect()
    const restMiddle = middleEl.getBoundingClientRect()
    const restBottom = bottomEl.getBoundingClientRect()

    sectionEl.dispatchEvent(
      pointerEvent('pointerdown', restSection.left + 40, restSection.top + 18),
    )
    window.dispatchEvent(pointerEvent('pointermove', restBottom.left + 40, restBottom.bottom - 8))
    studio.root.flush()
    await nextFrames(3)

    expect(document.querySelectorAll('[data-drag-floating="true"]')).toHaveLength(1)

    await userEvent.keyboard('{Escape}')
    studio.root.flush()
    await sleep(240)
    await nextFrames(2)

    expect(studio.onChange).not.toHaveBeenCalled()
    expect(studio.currentSpec().cards[0]!.blocks.map((block) => block.id)).toEqual([
      'section-a',
      'banner-b',
      'banner-c',
    ])
    expect(document.querySelectorAll('[data-drag-floating="true"]')).toHaveLength(0)
    expect(document.querySelectorAll('[data-drag-probe="true"]')).toHaveLength(0)
    // Escape cancelled the active drag without leaking to VisualStudio's selection step-up handler.
    expect(
      studio.container
        .querySelector<HTMLElement>('[data-drag-id="block:card-a:section-a"]')
        ?.getAttribute('data-edit-selected'),
    ).toBe('true')

    const afterSection = studio.container
      .querySelector<HTMLElement>('[data-drag-id="block:card-a:section-a"]')!
      .getBoundingClientRect()
    const afterMiddle = studio.container
      .querySelector<HTMLElement>('[data-drag-id="block:card-a:banner-b"]')!
      .getBoundingClientRect()
    const afterBottom = studio.container
      .querySelector<HTMLElement>('[data-drag-id="block:card-a:banner-c"]')!
      .getBoundingClientRect()

    expect(Math.abs(afterSection.top - restSection.top)).toBeLessThan(2)
    expect(Math.abs(afterMiddle.top - restMiddle.top)).toBeLessThan(2)
    expect(Math.abs(afterBottom.top - restBottom.top)).toBeLessThan(2)
    expect(sectionEl.style.transform).toBe('')
    expect(middleEl.style.transform).toBe('')
    expect(bottomEl.style.transform).toBe('')
  })

  it('commits keyboard Alt+Arrow moves and Shift+F10 Move to menu while preserving focus', async () => {
    await page.viewport(1360, 860)
    const studio = mountStudio()
    await waitForStudioSettled(studio.container)

    // 1. Alt+ArrowDown on a focused block moves it down and keeps focus on the moved block.
    const sectionEl = studio.container.querySelector<HTMLElement>(
      '[data-drag-id="block:card-a:section-a"]',
    )!
    sectionEl.focus()
    expect(document.activeElement).toBe(sectionEl)

    sectionEl.dispatchEvent(keyEvent('ArrowDown', { altKey: true }))
    studio.root.flush()
    await nextFrames(3)

    expect(studio.currentSpec().cards[0]!.blocks.map((block) => block.id)).toEqual([
      'banner-b',
      'section-a',
      'banner-c',
    ])
    const movedSectionAfterDown = studio.container.querySelector<HTMLElement>(
      '[data-drag-id="block:card-a:section-a"]',
    )!
    expect(document.activeElement).toBe(movedSectionAfterDown)

    // Alt+ArrowUp relocates the focused DOM node upward and still preserves focus on it.
    movedSectionAfterDown.dispatchEvent(keyEvent('ArrowUp', { altKey: true }))
    studio.root.flush()
    await nextFrames(3)

    expect(studio.currentSpec().cards[0]!.blocks.map((block) => block.id)).toEqual([
      'section-a',
      'banner-b',
      'banner-c',
    ])
    const movedSectionAfterUp = studio.container.querySelector<HTMLElement>(
      '[data-drag-id="block:card-a:section-a"]',
    )!
    expect(document.activeElement).toBe(movedSectionAfterUp)

    // Move back to index 1 before testing Move to... menu.
    movedSectionAfterUp.dispatchEvent(keyEvent('ArrowDown', { altKey: true }))
    studio.root.flush()
    await nextFrames(3)
    const movedSectionAfterAlt = studio.container.querySelector<HTMLElement>(
      '[data-drag-id="block:card-a:section-a"]',
    )!
    expect(document.activeElement).toBe(movedSectionAfterAlt)

    // 2. Shift+F10 opens Move to... menu inside the viewport and focuses its first menuitem.
    movedSectionAfterAlt.dispatchEvent(keyEvent('F10', { shiftKey: true }))
    studio.root.flush()
    await waitUntil(
      () =>
        studio.container.querySelector('[data-visual-studio-move-menu="true"]') !== null &&
        document.activeElement?.getAttribute('role') === 'menuitem',
    )

    const menu = studio.container.querySelector<HTMLElement>(
      '[data-visual-studio-move-menu="true"]',
    )!
    expect(menu).not.toBeNull()
    const menuRect = menu.getBoundingClientRect()
    expect(menuRect.width).toBeGreaterThan(100)
    expect(menuRect.height).toBeGreaterThan(24)
    expect(menuRect.left).toBeGreaterThanOrEqual(0)
    expect(menuRect.right).toBeLessThanOrEqual(window.innerWidth)
    expect(menuRect.top).toBeGreaterThanOrEqual(0)
    expect(menuRect.bottom).toBeLessThanOrEqual(window.innerHeight)

    const firstItem = menu.querySelector<HTMLElement>('[role="menuitem"]')!
    expect(document.activeElement).toBe(firstItem)

    // Escape closes the Move to... menu without committing and restores focus to the block.
    firstItem.dispatchEvent(keyEvent('Escape'))
    studio.root.flush()
    await nextFrames(3)

    expect(studio.container.querySelector('[data-visual-studio-move-menu="true"]')).toBeNull()
    expect(document.activeElement).toBe(
      studio.container.querySelector<HTMLElement>('[data-drag-id="block:card-a:section-a"]'),
    )

    // 3. Reopen Move to... menu, navigate with ArrowDown to position 3, and commit with Enter.
    const blockForMenu = studio.container.querySelector<HTMLElement>(
      '[data-drag-id="block:card-a:section-a"]',
    )!
    blockForMenu.dispatchEvent(keyEvent('F10', { shiftKey: true }))
    studio.root.flush()
    await waitUntil(
      () =>
        studio.container.querySelector('[data-visual-studio-move-menu="true"]') !== null &&
        document.activeElement?.getAttribute('role') === 'menuitem',
    )

    const reopenedMenu = studio.container.querySelector<HTMLElement>(
      '[data-visual-studio-move-menu="true"]',
    )!
    const items = Array.from(reopenedMenu.querySelectorAll<HTMLElement>('[role="menuitem"]'))
    expect(items.length).toBeGreaterThanOrEqual(2)
    expect(document.activeElement).toBe(items[0])

    items[0]!.dispatchEvent(keyEvent('ArrowDown'))
    studio.root.flush()
    expect(document.activeElement).toBe(items[1])

    items[1]!.dispatchEvent(keyEvent('Enter'))
    studio.root.flush()
    await nextFrames(3)

    expect(studio.container.querySelector('[data-visual-studio-move-menu="true"]')).toBeNull()
    expect(studio.currentSpec().cards[0]!.blocks.map((block) => block.id)).toEqual([
      'banner-b',
      'banner-c',
      'section-a',
    ])
    // Focus is preserved on the moved block after menu commit!
    expect(document.activeElement).toBe(
      studio.container.querySelector<HTMLElement>('[data-drag-id="block:card-a:section-a"]'),
    )
    const status = studio.container.querySelector<HTMLElement>(
      '[role="status"][aria-live="polite"]',
    )
    expect(status?.textContent ?? '').toContain('Moved to')
  })

  it('selects a draggable form field on real pointer single-click and opens the right-side Inspector', async () => {
    await page.viewport(1280, 900)
    const parsed = parseStackSpec({
      version: 1,
      meta: { id: 'address-book-click', title: 'Address Book' },
      initialCard: 'details',
      initialState: { an8: '4242', alph: 'Acme Manufacturing' },
      orchestrations: {},
      cards: [
        {
          id: 'details',
          title: 'Address Book details',
          blocks: [
            {
              kind: 'form',
              id: 'ab-form',
              columns: 2,
              fields: [
                { id: 'an8', label: 'Address Number', kind: 'text', stateKey: 'an8' },
                { id: 'alph', label: 'Alpha Name', kind: 'text', stateKey: 'alph' },
              ],
              actions: [{ id: 'clear', label: 'Clear form', actions: [] }],
            },
          ],
        },
      ],
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      throw new Error(parsed.errors.join('; '))
    }

    const studio = mountStudio(parsed.spec, { focusMode: false })
    await nextFrames(4)

    // 1. Single-click a draggable field with real browser pointer events (pointerdown -> pointerup -> click).
    const an8Field = studio.container.querySelector<HTMLElement>(
      '[data-drag-id="field:details:an8"]',
    )!
    expect(an8Field).not.toBeNull()
    await userEvent.click(an8Field)
    await nextFrames(3)

    expect(
      studio.container
        .querySelector('[data-drag-id="field:details:an8"]')
        ?.getAttribute('data-edit-selected'),
    ).toBe('true')
    const inspector = studio.container.querySelector<HTMLElement>('aside[aria-label="Inspector"]')!
    expect(inspector).not.toBeNull()
    expect(inspector.textContent).toContain('Address Number')

    // 2. Close the Inspector, then single-click Alpha Name -> selects it AND re-opens the right-side Inspector.
    const inspectorToggle = studio.container.querySelector<HTMLButtonElement>(
      'button[data-studio-inspector-toggle="true"]',
    )!
    await userEvent.click(inspectorToggle)
    await nextFrames(3)
    expect(studio.container.querySelector('aside[aria-label="Inspector"]')).toBeNull()

    const alphField = studio.container.querySelector<HTMLElement>(
      '[data-drag-id="field:details:alph"]',
    )!
    await userEvent.click(alphField)
    await nextFrames(3)

    expect(
      studio.container
        .querySelector('[data-drag-id="field:details:alph"]')
        ?.getAttribute('data-edit-selected'),
    ).toBe('true')
    const reopened = studio.container.querySelector<HTMLElement>('aside[aria-label="Inspector"]')!
    expect(reopened).not.toBeNull()
    expect(reopened.textContent).toContain('Alpha Name')
  })

  it('AT2: clears dragPreviewSpec and activeDragId immediately on stack switch or revision advance mid-drag and ignores subsequent drag callbacks', async () => {
    await page.viewport(1360, 860)
    const specA: StackSpec = {
      version: 1,
      meta: { id: 'stack-a', title: 'Stack Alpha' },
      initialCard: 'card-a',
      initialState: { query: '' },
      orchestrations: {},
      cards: [
        {
          id: 'card-a',
          title: 'Card Alpha',
          blocks: [],
        },
        {
          id: 'card-b',
          title: 'Card Beta',
          blocks: [],
        },
      ],
    }
    const studio = mountStudio(specA, { focusMode: false })
    await waitForStudioSettled(studio.container)

    const pillA = studio.container.querySelector<HTMLElement>('[data-drag-id="card:card-a"]')!
    const pillB = studio.container.querySelector<HTMLElement>('[data-drag-id="card:card-b"]')!
    expect(pillA).not.toBeNull()
    expect(pillB).not.toBeNull()
    const startA = centerOf(pillA)
    const destB = centerOf(pillB)
    pillA.dispatchEvent(pointerEvent('pointerdown', startA.x, startA.y))
    window.dispatchEvent(pointerEvent('pointermove', destB.x, destB.y))
    studio.root.flush()

    // Drag preview is active for stack-a; now switch to stack-b mid-drag
    const specB: StackSpec = {
      version: 1,
      meta: { id: 'stack-b', title: 'Stack Gamma Doc' },
      initialCard: 'card-g',
      initialState: {},
      orchestrations: {},
      cards: [{ id: 'card-g', title: 'Card Gamma', blocks: [] }],
    }
    studio.rerender(specB)

    // Canvas must immediately show Stack Gamma Doc / Card Gamma, never Stack Alpha's dragPreviewSpec
    expect(studio.container.textContent).toContain('Stack Gamma Doc')
    expect(studio.container.textContent).not.toContain('Card Alpha')
    expect(studio.container.querySelector('[data-drag-active="true"]')).toBeNull()

    // Subsequent pointermove / pointerup from the old drag must not repaint Stack Alpha or commit
    window.dispatchEvent(pointerEvent('pointermove', startA.x, startA.y))
    window.dispatchEvent(pointerEvent('pointerup', startA.x, startA.y))
    studio.root.flush()
    expect(studio.container.textContent).toContain('Stack Gamma Doc')
    expect(studio.container.textContent).not.toContain('Card Alpha')
    expect(studio.onChange).not.toHaveBeenCalled()

    // Same-document revision advance mid-drag also clears drag preview and ignores further pointermove
    studio.rerender(specA)
    await nextFrames(2)
    const pillA2 = studio.container.querySelector<HTMLElement>('[data-drag-id="card:card-a"]')!
    const pillB2 = studio.container.querySelector<HTMLElement>('[data-drag-id="card:card-b"]')!
    const startA2 = centerOf(pillA2)
    const destB2 = centerOf(pillB2)
    pillA2.dispatchEvent(pointerEvent('pointerdown', startA2.x, startA2.y))
    window.dispatchEvent(pointerEvent('pointermove', destB2.x, destB2.y))
    studio.root.flush()

    const editedA: StackSpec = {
      ...specA,
      meta: { ...specA.meta, title: 'Stack Alpha Mid-Drag Edit' },
    }
    studio.rerender(editedA)
    expect(studio.container.textContent).toContain('Stack Alpha Mid-Drag Edit')
    expect(studio.container.querySelector('[data-drag-active="true"]')).toBeNull()

    window.dispatchEvent(pointerEvent('pointermove', destB2.x, destB2.y))
    studio.root.flush()
    expect(studio.container.textContent).toContain('Stack Alpha Mid-Drag Edit')
    window.dispatchEvent(pointerEvent('pointerup', destB2.x, destB2.y))
    studio.root.flush()
    expect(studio.onChange).not.toHaveBeenCalled()
  })
})
