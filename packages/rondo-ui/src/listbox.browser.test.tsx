import { createRoot, on, ref, type Handle } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import { DetailDrawer } from './DetailDrawer.tsx'
import { LookupField } from './LookupField.tsx'
import { ModalDialog } from './ModalDialog.tsx'
import {
  createListboxController,
  flattenListboxGroups,
  renderAccessibleListbox,
  type ListboxGroup,
} from './listbox.tsx'
import { requestRender } from './render.ts'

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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

interface DemoOption {
  readonly id: string
  readonly label: string
}

const GROUPED_OPTIONS: readonly ListboxGroup<DemoOption>[] = [
  {
    id: 'branch',
    label: 'Branch Plants',
    items: [
      { id: 'bp-1', label: 'M30 — Eastern Distribution' },
      { id: 'bp-2', label: 'M40 — Midwest Assembly' },
      { id: 'bp-3', label: 'M50 — Western Cold Storage' },
      { id: 'bp-4', label: 'M60 — Gulf Packaging' },
      { id: 'bp-5', label: 'M70 — Mountain Logistics' },
    ],
  },
  {
    id: 'item',
    label: 'Master Items',
    items: [
      { id: 'it-1', label: '220 — Touring Bike Frame' },
      { id: 'it-2', label: '230 — Hydraulic Brake Kit' },
      { id: 'it-3', label: '240 — Alloy Wheelset' },
      { id: 'it-4', label: '250 — Carbon Handlebar' },
      { id: 'it-5', label: '260 — Drivetrain Assembly' },
    ],
  },
  {
    id: 'lot',
    label: 'Lot Statuses',
    items: [
      { id: 'lt-1', label: 'Q — Quarantine Hold' },
      { id: 'lt-2', label: 'H — Quality Inspection' },
      { id: 'lt-3', label: 'X — Expired Scrap' },
      { id: 'lt-4', label: 'R — Released Available' },
      { id: 'lt-5', label: 'P — Pending Lab Signoff' },
    ],
  },
]

const LOOKUP_OPTIONS = Array.from({ length: 24 }, (_, idx) => ({
  value: `BP${String(idx + 1).padStart(2, '0')}`,
  label: `Branch Plant ${idx + 1} — Warehouse Zone ${String.fromCharCode(65 + (idx % 6))}`,
}))

const cleanups: (() => void)[] = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  document.body.innerHTML = ''
  document.body.style.margin = ''
  await page.viewport(1280, 800)
})

function mountContainer(): HTMLElement {
  document.body.style.margin = '0'
  const host = document.createElement('div')
  Object.assign(host.style, {
    padding: '24px',
    boxSizing: 'border-box',
    width: '100%',
  })
  document.body.append(host)
  cleanups.push(() => host.remove())
  return host
}

function expectInsideViewport(rect: DOMRect, label: string): void {
  expect(rect.width, `${label} width`).toBeGreaterThan(0)
  expect(rect.height, `${label} height`).toBeGreaterThan(0)
  expect(rect.left, `${label} left`).toBeGreaterThanOrEqual(0)
  expect(rect.top, `${label} top`).toBeGreaterThanOrEqual(0)
  expect(rect.right, `${label} right`).toBeLessThanOrEqual(window.innerWidth + 1)
  expect(rect.bottom, `${label} bottom`).toBeLessThanOrEqual(window.innerHeight + 1)
}

function expectOptionVisibleInScrollBox(option: HTMLElement, list: HTMLElement): void {
  const listRect = list.getBoundingClientRect()
  const optRect = option.getBoundingClientRect()
  expect(optRect.height).toBeGreaterThan(14)
  expect(optRect.top).toBeGreaterThanOrEqual(listRect.top - 1.5)
  expect(optRect.bottom).toBeLessThanOrEqual(listRect.bottom + 1.5)
}

describe('rondo-ui Listbox, LookupField, ModalDialog & DetailDrawer in real Chromium', () => {
  it('scrolls grouped Listbox options via real scrollIntoView on Arrow/Page/Home/End keys without option squish', async () => {
    const host = mountContainer()
    const controller = createListboxController('real-listbox')
    const ordered = flattenListboxGroups(GROUPED_OPTIONS)
    const picked: string[] = []
    let open = true

    const root = createRoot(host)
    cleanups.push(() => root.dispose())

    const render = () => {
      const combo = controller.comboboxProps(open, ordered.length)
      root.render(
        <div style={{ width: '320px' }}>
          <input
            type="text"
            aria-label="Search grouped items"
            role={combo.role}
            aria-autocomplete={combo.ariaAutocomplete}
            aria-expanded={combo.ariaExpanded}
            aria-controls={combo.ariaControls}
            aria-activedescendant={combo.ariaActiveDescendant}
            mix={on('keydown', (event) => {
              controller.handleKeyDown(event, {
                open,
                items: ordered,
                allowHomeEnd: true,
                onSelect: (item) => picked.push(item.id),
                onEscape: () => {
                  open = false
                  render()
                },
                onRender: render,
              })
            })}
          />
          {open
            ? renderAccessibleListbox({
                controller,
                ariaLabel: 'Grouped master data',
                groups: GROUPED_OPTIONS,
                getKey: (item) => item.id,
                renderOption: (item) => (
                  <span style={{ display: 'block', padding: '6px 10px' }}>{item.label}</span>
                ),
                onSelect: (item) => picked.push(item.id),
                onRender: render,
                maxHeight: '140px',
              })
            : null}
        </div>,
      )
      root.flush()
    }
    render()
    await nextFrames(2)

    const input = host.querySelector<HTMLInputElement>('input')!
    const listbox = host.querySelector<HTMLElement>('[role="listbox"]')!
    const options = Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]'))
    expect(options).toHaveLength(15)

    // Real overflow-scrolling container with non-overlapping, non-squished options.
    expect(listbox.scrollHeight).toBeGreaterThan(listbox.clientHeight + 80)
    expectInsideViewport(listbox.getBoundingClientRect(), 'listbox')
    for (let i = 0; i < options.length - 1; i += 1) {
      const currentRect = options[i]!.getBoundingClientRect()
      const nextRect = options[i + 1]!.getBoundingClientRect()
      expect(currentRect.height).toBeGreaterThan(18)
      expect(currentRect.bottom).toBeLessThanOrEqual(nextRect.top + 1)
    }

    input.focus()
    expect(document.activeElement).toBe(input)
    expect(listbox.scrollTop).toBe(0)

    // PageDown twice + End scrolls real scrollTop so active options stay visible inside the 140px viewport.
    await userEvent.keyboard('{PageDown}')
    await nextFrames(2)
    expect(controller.getActiveIndex()).toBe(5)
    expectOptionVisibleInScrollBox(options[5]!, listbox)

    await userEvent.keyboard('{End}')
    await nextFrames(2)
    expect(controller.getActiveIndex()).toBe(14)
    expect(listbox.scrollTop).toBeGreaterThan(0)
    expectOptionVisibleInScrollBox(options[14]!, listbox)

    // Hover guard ignores stationary pointermove right after keyboard navigation
    // (dispatch synchronously to avoid CDP round-trip latency exceeding the 140ms guard window).
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }),
    )
    root.flush()
    expect(controller.getActiveIndex()).toBe(13)
    options[0]!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    root.flush()
    expect(controller.getActiveIndex()).toBe(13)

    // Home scrolls all the way back to the top option.
    await userEvent.keyboard('{Home}')
    await nextFrames(2)
    expect(controller.getActiveIndex()).toBe(0)
    expectOptionVisibleInScrollBox(options[0]!, listbox)

    // After the 140ms hover guard window, pointermove updates active index cleanly.
    await sleep(165)
    options[2]!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    root.flush()
    expect(controller.getActiveIndex()).toBe(2)

    await userEvent.keyboard('{Enter}')
    expect(picked).toEqual(['bp-3'])

    // Escape closes the listbox while leaving focus on the combobox input.
    await userEvent.keyboard('{Escape}')
    await nextFrames(2)
    expect(host.querySelector('[role="listbox"]')).toBeNull()
    expect(document.activeElement).toBe(input)
  })

  it('positions LookupField dropdown below input, scrolls overflow options on keyboard nav, and commits/cancels cleanly', async () => {
    const host = mountContainer()
    let selected = ''
    const onChange = vi.fn<(value: string) => void>()

    function Host(handle: Handle) {
      return () => (
        <div style={{ width: '360px' }}>
          <LookupField
            id="real-lookup"
            label="Branch / Plant"
            value={selected}
            options={LOOKUP_OPTIONS}
            onChange={(next) => {
              selected = next
              onChange(next)
              requestRender(handle)
            }}
          />
        </div>
      )
    }

    const root = createRoot(host)
    cleanups.push(() => root.dispose())
    root.render(<Host />)
    root.flush()
    await nextFrames(2)

    const input = host.querySelector<HTMLInputElement>('#real-lookup')!
    input.focus()
    await nextFrames(2)

    const listbox = host.querySelector<HTMLElement>('[role="listbox"]')!
    expect(listbox).not.toBeNull()
    const inputRect = input.getBoundingClientRect()
    const listRect = listbox.getBoundingClientRect()
    expectInsideViewport(listRect, 'lookup listbox')
    expect(listRect.top).toBeGreaterThanOrEqual(inputRect.bottom)
    expect(Math.abs(listRect.width - inputRect.width)).toBeLessThan(2)

    const options = Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]'))
    expect(options).toHaveLength(24)
    expect(listbox.scrollHeight).toBeGreaterThan(listbox.clientHeight + 100)

    // Every rendered option keeps full readable height (never squished by maxHeight: 240px).
    for (const opt of options.slice(0, 10)) {
      expect(opt.getBoundingClientRect().height).toBeGreaterThan(22)
    }

    // Walk down 10 rows with real keyboard PageDown x2 -> real scrollTop advances and option stays visible.
    await userEvent.keyboard('{PageDown}{PageDown}')
    await nextFrames(2)
    expect(input.getAttribute('aria-activedescendant')).toBe('real-lookup-opt-10')
    expect(listbox.scrollTop).toBeGreaterThan(0)
    expectOptionVisibleInScrollBox(options[10]!, listbox)

    // Enter selects BP11, closes the dropdown, and keeps focus on the input.
    await userEvent.keyboard('{Enter}')
    await nextFrames(2)
    expect(onChange).toHaveBeenCalledWith('BP11')
    expect(host.querySelector('[role="listbox"]')).toBeNull()
    expect(document.activeElement).toBe(input)

    // Clear button resets selection; typing filters the list and Escape dismisses the dropdown without losing focus.
    const clearBtn = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Clear Branch / Plant"]',
    )!
    expect(clearBtn).not.toBeNull()
    await userEvent.click(clearBtn)
    await nextFrames(2)
    expect(onChange).toHaveBeenLastCalledWith('')

    await userEvent.type(input, 'Zone F')
    await nextFrames(2)
    const filteredOptions = host.querySelectorAll<HTMLElement>('[role="option"]')
    expect(filteredOptions.length).toBeGreaterThan(0)
    expect(filteredOptions.length).toBeLessThan(24)

    await userEvent.keyboard('{Escape}')
    await nextFrames(2)
    expect(host.querySelector('[role="listbox"]')).toBeNull()
    expect(document.activeElement).toBe(input)
  })

  it('traps focus, stacks Escape over nested LookupField, restores trigger focus, and avoids viewport clipping in ModalDialog and DetailDrawer', async () => {
    const host = mountContainer()
    let modalOpen = false
    let drawerOpen = false
    let modalLookupVal = ''
    let initialInputEl: HTMLInputElement | undefined

    function OverlayHost(handle: Handle) {
      const rerender = () => requestRender(handle)
      return () => (
        <div>
          <button
            id="outside-btn"
            type="button"
            mix={on('click', () => {
              modalOpen = true
              rerender()
            })}
          >
            Open Modal
          </button>
          <button
            id="open-drawer-btn"
            type="button"
            mix={on('click', () => {
              drawerOpen = true
              rerender()
            })}
          >
            Open Drawer
          </button>

          {drawerOpen ? (
            <DetailDrawer
              title="Order Line Detail"
              subtitle="Real Chromium focus trap check"
              onClose={() => {
                drawerOpen = false
                rerender()
              }}
              footer={
                <button
                  id="drawer-open-modal"
                  type="button"
                  mix={on('click', () => {
                    modalOpen = true
                    rerender()
                  })}
                >
                  Confirm in Modal
                </button>
              }
            >
              <input id="drawer-input" type="text" placeholder="Line notes" />
            </DetailDrawer>
          ) : null}

          {modalOpen ? (
            <ModalDialog
              title="Assign Branch Plant"
              size="lg"
              initialFocus={() => initialInputEl}
              onCancel={() => {
                modalOpen = false
                rerender()
              }}
              footer={
                <button
                  id="modal-cancel-btn"
                  type="button"
                  mix={on('click', () => {
                    modalOpen = false
                    rerender()
                  })}
                >
                  Cancel
                </button>
              }
            >
              <input
                id="modal-initial-input"
                type="text"
                placeholder="Reason"
                mix={[
                  ref((el: HTMLInputElement) => {
                    initialInputEl = el
                  }),
                  on('input', () => rerender()),
                ]}
              />
              <LookupField
                id="modal-branch-lookup"
                label="Target Branch"
                value={modalLookupVal}
                options={LOOKUP_OPTIONS.slice(0, 8)}
                onChange={(next) => {
                  modalLookupVal = next
                  rerender()
                }}
              />
            </ModalDialog>
          ) : null}
        </div>
      )
    }

    const root = createRoot(host)
    cleanups.push(() => root.dispose())
    root.render(<OverlayHost />)
    root.flush()
    await nextFrames(2)

    // 1. Open ModalDialog from trigger button and check viewport bounds on desktop AND narrow 480px viewport.
    const openModalBtn = host.querySelector<HTMLButtonElement>('#outside-btn')!
    openModalBtn.focus()
    expect(document.activeElement).toBe(openModalBtn)

    await userEvent.click(openModalBtn)
    await nextFrames(2)

    const dialog = host.querySelector<HTMLDialogElement>('dialog')!
    expect(dialog).not.toBeNull()
    expect(dialog.open).toBe(true)
    expectInsideViewport(dialog.getBoundingClientRect(), 'desktop modal dialog')
    expect(document.activeElement).toBe(initialInputEl)

    // Shrink viewport to 480x700 -> size="lg" (min(760px, calc(100vw - 32px))) stays completely inside viewport.
    await page.viewport(480, 700)
    await nextFrames(2)
    expectInsideViewport(dialog.getBoundingClientRect(), 'narrow 480px modal dialog')
    await page.viewport(1280, 800)
    await nextFrames(2)

    // 2. Open nested LookupField inside ModalDialog: selecting an option re-renders ModalDialog
    //    without stealing focus back to initialFocus, and first Escape closes ONLY LookupField.
    const nestedLookup = host.querySelector<HTMLInputElement>('#modal-branch-lookup')!
    nestedLookup.focus()
    await nextFrames(2)
    expect(host.querySelector('[role="listbox"]')).not.toBeNull()

    await userEvent.keyboard('{ArrowDown}{Enter}')
    await nextFrames(2)
    expect(modalLookupVal).toBe('BP02')
    expect(document.activeElement).toBe(nestedLookup)

    // Reopen nested LookupField via ArrowDown, then Escape closes ONLY LookupField while ModalDialog stays open.
    await userEvent.keyboard('{ArrowDown}')
    await nextFrames(2)
    expect(host.querySelector('[role="listbox"]')).not.toBeNull()

    await userEvent.keyboard('{Escape}')
    await nextFrames(2)
    expect(host.querySelector('[role="listbox"]')).toBeNull()
    expect(host.querySelector('dialog')).not.toBeNull()
    expect(document.activeElement).toBe(nestedLookup)

    await userEvent.keyboard('{Escape}')
    await nextFrames(2)
    expect(host.querySelector('dialog')).toBeNull()
    expect(document.activeElement).toBe(openModalBtn)

    // 3. Open DetailDrawer: verify right-edge viewport bounds, Tab trapping inside drawer, nested ModalDialog Escape layering, and trigger focus restore.
    const openDrawerBtn = host.querySelector<HTMLButtonElement>('#open-drawer-btn')!
    openDrawerBtn.focus()
    openDrawerBtn.click()
    await nextFrames(2)

    const drawer = host.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]')!
    expect(drawer).not.toBeNull()
    const drawerRect = drawer.getBoundingClientRect()
    expectInsideViewport(drawerRect, 'detail drawer')
    expect(Math.abs(drawerRect.right - window.innerWidth)).toBeLessThan(2)

    // Initial focus lands inside the drawer (close button), and Tab cycles strictly inside the drawer without escaping.
    const drawerCloseBtn = drawer.querySelector<HTMLButtonElement>(
      'button[aria-label="Close Order Line Detail"]',
    )!
    const drawerInput = drawer.querySelector<HTMLInputElement>('#drawer-input')!
    const drawerModalBtn = drawer.querySelector<HTMLButtonElement>('#drawer-open-modal')!
    expect(document.activeElement).toBe(drawerCloseBtn)

    await userEvent.keyboard('{Shift>}{Tab}{/Shift}')
    expect(document.activeElement).toBe(drawerModalBtn)
    await userEvent.keyboard('{Tab}')
    expect(document.activeElement).toBe(drawerCloseBtn)
    await userEvent.keyboard('{Tab}')
    expect(document.activeElement).toBe(drawerInput)

    // Open ModalDialog on top of DetailDrawer: first Escape closes ONLY ModalDialog, second closes DetailDrawer and restores trigger focus.
    await userEvent.click(drawerModalBtn)
    await nextFrames(2)
    expect(host.querySelector('dialog')).not.toBeNull()
    expect(host.querySelector('[role="dialog"][aria-modal="true"]')).not.toBeNull()

    await userEvent.keyboard('{Escape}')
    await nextFrames(2)
    expect(host.querySelector('dialog')).toBeNull()
    expect(host.querySelector('[role="dialog"][aria-modal="true"]')).not.toBeNull()
    expect(document.activeElement).toBe(drawerModalBtn)

    await userEvent.keyboard('{Escape}')
    await nextFrames(2)
    expect(host.querySelector('[role="dialog"][aria-modal="true"]')).toBeNull()
    expect(document.activeElement).toBe(openDrawerBtn)
  })
})
