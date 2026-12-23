import { createRoot, type Handle } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import type { StackSpec } from '@tamesystems/rondo-stacks'
import { requestRender } from '@tamesystems/rondo-ui'

import { TemplateField } from './TemplateField.tsx'

function nextFrames(count = 2): Promise<void> {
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

function expectInsideViewport(rect: DOMRect, label: string): void {
  expect(rect.width, `${label} width`).toBeGreaterThan(0)
  expect(rect.height, `${label} height`).toBeGreaterThan(0)
  expect(rect.left, `${label} left`).toBeGreaterThanOrEqual(-1)
  expect(rect.top, `${label} top`).toBeGreaterThanOrEqual(-1)
  expect(rect.right, `${label} right`).toBeLessThanOrEqual(window.innerWidth + 1)
  expect(rect.bottom, `${label} bottom`).toBeLessThanOrEqual(window.innerHeight + 1)
}

function expectOptionVisibleInScrollBox(option: HTMLElement, list: HTMLElement): void {
  const listRect = list.getBoundingClientRect()
  const optRect = option.getBoundingClientRect()
  expect(optRect.height).toBeGreaterThan(16)
  expect(optRect.top).toBeGreaterThanOrEqual(listRect.top - 1.5)
  expect(optRect.bottom).toBeLessThanOrEqual(listRect.bottom + 1.5)
}

function makeRichTemplateSpec(extraFieldCount = 0): StackSpec {
  const extraFields = Array.from({ length: extraFieldCount }, (_, idx) => ({
    id: `f-extra-${idx + 1}`,
    label: `Warehouse Field ${String(idx + 1).padStart(2, '0')}`,
    stateKey: `whField${String(idx + 1).padStart(2, '0')}`,
    kind: 'text' as const,
  }))
  const extraInitial: Record<string, unknown> = {}
  for (let i = 0; i < extraFieldCount; i += 1) {
    extraInitial[`whField${String(i + 1).padStart(2, '0')}`] = `VAL-${i + 1}`
  }
  return {
    version: 1,
    initialCard: 'main',
    meta: { id: 'tpl-browser-spec', title: 'Lot QA', targets: ['e1', 'android', 'ignition'] },
    initialState: {
      branch: 'M30',
      orderNumber: 'WO-4108',
      selectedLot: { F4108_LOTN: 'LOT-4108', F4108_MMEJ: '2026-12-10' },
      ...extraInitial,
    },
    tags: {
      scaleWeight: { label: 'Scale Weight', mode: 'read', dataType: 'number' },
    },
    orchestrations: {},
    cards: [
      {
        id: 'main',
        title: 'Expiring Lots',
        blocks: [
          {
            kind: 'form',
            id: 'frm',
            fields: [
              { id: 'f-branch', label: 'Branch / Plant', stateKey: 'branch', kind: 'text' },
              { id: 'f-order', label: 'Order Number', stateKey: 'orderNumber', kind: 'text' },
              { id: 'f-qty', label: 'Sample Qty', stateKey: 'sampleQty', kind: 'quantity' },
              ...extraFields,
            ],
            actions: [],
          },
          {
            kind: 'table',
            id: 'tbl',
            title: 'Lot Master',
            rowsPath: 'lots',
            selectStateKey: 'selectedLot',
            columns: [
              { key: 'F4108_LOTN', label: 'Lot #' },
              { key: 'F4108_MMEJ', label: 'Expires', format: 'date' },
            ],
          },
        ],
      },
    ],
  }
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

function mountTemplateField(options: {
  readonly id?: string
  readonly initialValue?: string
  readonly spec?: StackSpec
  readonly multiline?: boolean
}) {
  document.body.style.margin = '0'
  const host = document.createElement('div')
  Object.assign(host.style, {
    padding: '24px',
    width: '440px',
    boxSizing: 'border-box',
  })
  document.body.append(host)

  let value = options.initialValue ?? ''
  const spec = options.spec ?? makeRichTemplateSpec()
  const id = options.id ?? 'browser-tpl-field'

  function FieldHost(handle: Handle) {
    return () => (
      <TemplateField
        id={id}
        label="Operator message"
        spec={spec}
        value={value}
        multiline={options.multiline}
        onChange={(next) => {
          value = next
          requestRender(handle)
        }}
      />
    )
  }

  const root = createRoot(host)
  root.render(<FieldHost />)
  root.flush()

  cleanups.push(() => {
    root.dispose()
    host.remove()
  })

  return {
    host,
    root,
    getValue: () => value,
    getInput: () => host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`)!,
  }
}

describe('TemplateField caret insertion, positioning, keyboard nav, and overflow in real Chromium', () => {
  it('positions autocomplete popover below input inside viewport, inserts token at real DOM caret on ArrowDown/Enter, and keeps focus on input on Escape', async () => {
    const mounted = mountTemplateField({ initialValue: 'Order  ready' })
    await nextFrames(2)

    const input = mounted.getInput() as HTMLInputElement
    expect(input).not.toBeNull()
    input.focus()
    input.setSelectionRange(6, 6)
    expect(document.activeElement).toBe(input)

    // Type `{{` mid-string (at caret index 6 between "Order " and " ready"); double-escape braces for userEvent.keyboard.
    await userEvent.keyboard('{{{{')
    await nextFrames(2)

    expect(mounted.getValue()).toBe('Order {{ ready')
    const listbox = mounted.host.querySelector<HTMLElement>('[role="listbox"]')!
    expect(listbox).not.toBeNull()

    // Autocomplete popover sits directly below the input, aligned horizontally, non-zero, and inside viewport.
    const inputRect = input.getBoundingClientRect()
    const popoverEl = listbox.parentElement!
    const popoverRect = popoverEl.getBoundingClientRect()
    expectInsideViewport(popoverRect, 'template autocomplete popover')
    expect(popoverRect.top).toBeGreaterThanOrEqual(inputRect.bottom)
    expect(Math.abs(popoverRect.left - inputRect.left)).toBeLessThan(2)
    expect(Math.abs(popoverRect.width - inputRect.width)).toBeLessThan(2)

    // ArrowDown moves highlight to the second option and Enter inserts its {{token}} right at the caret without disturbing trailing text.
    const options = Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]'))
    expect(options.length).toBeGreaterThanOrEqual(3)
    const secondTokenText = options[1]!.querySelector('code')!.textContent!.trim()
    expect(secondTokenText).toMatch(/^\{\{.+\}\}$/)

    await userEvent.keyboard('{ArrowDown}')
    await nextFrames(2)
    expect(input.getAttribute('aria-activedescendant')).toBe(options[1]!.id)

    await userEvent.keyboard('{Enter}')
    await nextFrames(2)

    const expectedAfterInsert = `Order ${secondTokenText} ready`
    expect(mounted.getValue()).toBe(expectedAfterInsert)
    expect(mounted.host.querySelector('[role="listbox"]')).toBeNull()
    expect(document.activeElement).toBe(input)
    const expectedCaret = `Order ${secondTokenText}`.length
    expect(input.selectionStart).toBe(expectedCaret)
    expect(input.selectionEnd).toBe(expectedCaret)

    // Trigger autocomplete again with `{{` and dismiss with Escape -> dropdown closes while focus stays on input.
    await userEvent.keyboard(' {{{{')
    await nextFrames(2)
    expect(mounted.host.querySelector('[role="listbox"]')).not.toBeNull()

    await userEvent.keyboard('{Escape}')
    await nextFrames(2)
    expect(mounted.host.querySelector('[role="listbox"]')).toBeNull()
    expect(document.activeElement).toBe(input)
  })

  it('restores focus to main input on Escape from Variables picker mode and inserts at saved mid-string caret', async () => {
    const mounted = mountTemplateField({ initialValue: 'Ship to  today' })
    await nextFrames(2)

    const input = mounted.getInput() as HTMLInputElement
    input.focus()
    input.setSelectionRange(8, 8)

    // Open Variables picker via Ctrl+Space -> focus lands on Filter variables input.
    await userEvent.keyboard('{Control>} {/Control}')
    await nextFrames(2)

    const filterInput = mounted.host.querySelector<HTMLInputElement>(
      'input[aria-label="Filter variables"]',
    )!
    expect(filterInput).not.toBeNull()
    expect(document.activeElement).toBe(filterInput)

    // Press Escape in picker mode -> dropdown closes AND focus returns cleanly to the main template input.
    await userEvent.keyboard('{Escape}')
    await nextFrames(2)
    expect(mounted.host.querySelector('[role="listbox"]')).toBeNull()
    expect(mounted.host.querySelector('input[aria-label="Filter variables"]')).toBeNull()
    expect(document.activeElement).toBe(input)

    // Reopen Variables picker via button click, filter to "branch", and press Enter to insert at caret index 8.
    input.setSelectionRange(8, 8)
    const varsBtn = Array.from(mounted.host.querySelectorAll<HTMLButtonElement>('button')).find(
      (btn) => btn.textContent?.includes('Variables'),
    )!
    await userEvent.click(varsBtn)
    await nextFrames(2)

    const reopenedFilter = mounted.host.querySelector<HTMLInputElement>(
      'input[aria-label="Filter variables"]',
    )!
    expect(document.activeElement).toBe(reopenedFilter)
    await userEvent.type(reopenedFilter, 'branch')
    await nextFrames(2)
    await userEvent.keyboard('{Enter}')
    await nextFrames(2)

    expect(mounted.getValue()).toBe('Ship to {{branch}} today')
    expect(document.activeElement).toBe(input)
    expect(input.selectionStart).toBe('Ship to {{branch}}'.length)
    expect(input.selectionEnd).toBe('Ship to {{branch}}'.length)
  })

  it('scrolls real overflow listbox smoothly across many tokens via keyboard navigation without option squish', async () => {
    const mounted = mountTemplateField({
      initialValue: '',
      spec: makeRichTemplateSpec(24),
    })
    await nextFrames(2)

    const input = mounted.getInput() as HTMLInputElement
    input.focus()
    await userEvent.keyboard('{{{{')
    await nextFrames(2)

    const listbox = mounted.host.querySelector<HTMLElement>('[role="listbox"]')!
    expect(listbox).not.toBeNull()
    const options = Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]'))
    expect(options.length).toBeGreaterThanOrEqual(25)

    // Real overflow scrolling: scrollHeight exceeds maxHeight (240px) and options keep readable height.
    expect(listbox.scrollHeight).toBeGreaterThan(listbox.clientHeight + 200)
    expectInsideViewport(listbox.getBoundingClientRect(), 'overflow template listbox')
    for (const opt of options.slice(0, 12)) {
      expect(opt.getBoundingClientRect().height).toBeGreaterThan(24)
    }
    expect(listbox.scrollTop).toBe(0)

    // Walk down via PageDown x3 -> scrollTop increases and active option scrolls into visible area.
    await userEvent.keyboard('{PageDown}{PageDown}{PageDown}')
    await nextFrames(3)
    const activeId = input.getAttribute('aria-activedescendant')!
    const activeOption = options.find((opt) => opt.id === activeId)!
    expect(activeOption).toBeDefined()
    expect(listbox.scrollTop).toBeGreaterThan(0)
    expectOptionVisibleInScrollBox(activeOption, listbox)

    // Press Enter to insert the scrolled-into-view token cleanly.
    const expectedToken = activeOption.querySelector('code')!.textContent!.trim()
    await userEvent.keyboard('{Enter}')
    await nextFrames(2)
    expect(mounted.getValue()).toBe(expectedToken)
    expect(mounted.host.querySelector('[role="listbox"]')).toBeNull()
    expect(document.activeElement).toBe(input)
  })
})
