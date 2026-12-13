// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  createListboxController,
  flattenListboxGroups,
  renderAccessibleListbox,
  type ListboxGroup,
} from './listbox.tsx'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

interface Item {
  readonly id: string
  readonly label: string
}

const GROUPS: readonly ListboxGroup<Item>[] = [
  {
    id: 'form',
    label: 'Form fields',
    items: [
      { id: 'branch', label: 'Branch / Plant' },
      { id: 'status', label: 'Lot Status' },
    ],
  },
  {
    id: 'row',
    label: 'Selected row',
    items: [
      { id: 'lot', label: 'Lot #' },
      { id: 'item', label: 'Item #' },
      { id: 'exp', label: 'Expires' },
    ],
  },
  {
    id: 'user',
    label: 'User & E1',
    items: [{ id: 'uid', label: 'User ID' }],
  },
]

describe('WAI-ARIA Listbox / Combobox helper', () => {
  it('enforces visual-order keyboard traversal across groups, scrollIntoView, hover guard, and WAI-ARIA 1.2 roles', async () => {
    const controller = createListboxController('demo')
    const ordered = flattenListboxGroups(GROUPS)
    expect(ordered.map((x) => x.id)).toEqual(['branch', 'status', 'lot', 'item', 'exp', 'uid'])

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const picked: string[] = []
    let open = true

    const rerender = () => {
      root.render(
        renderAccessibleListbox({
          controller,
          ariaLabel: 'Demo options',
          groups: GROUPS,
          getKey: (item) => item.id,
          renderOption: (item) => <span>{item.label}</span>,
          onSelect: (item) => picked.push(item.id),
          onRender: rerender,
        }),
      )
      root.flush()
    }
    rerender()

    const listbox = container.querySelector('[role="listbox"]') as HTMLElement
    expect(listbox.id).toBe('demo-listbox')
    const groupEls = [...listbox.querySelectorAll('[role="group"]')]
    expect(groupEls).toHaveLength(3)
    for (const grp of groupEls) {
      const labelId = grp.getAttribute('aria-labelledby')
      expect(labelId).toBeTruthy()
      expect(container.querySelector(`#${labelId}`)?.textContent).toBeTruthy()
    }

    const optionEls = [...listbox.querySelectorAll('[role="option"]')] as HTMLElement[]
    expect(optionEls).toHaveLength(6)
    const scrolled: string[] = []
    for (const opt of optionEls) {
      expect(opt.tabIndex).toBe(-1)
      opt.scrollIntoView = () => scrolled.push(opt.id)
    }

    // Combobox ARIA props point cleanly at active option
    expect(controller.comboboxProps(open, ordered.length)).toEqual({
      role: 'combobox',
      ariaAutocomplete: 'list',
      ariaExpanded: true,
      ariaControls: 'demo-listbox',
      ariaActiveDescendant: 'demo-opt-0',
    })

    // ArrowDown walks straight across all 3 groups in visual order + wraps
    const dispatchKey = (
      key: string,
      extra?: { selectOnTab?: boolean; allowHomeEnd?: boolean },
    ) => {
      const ev = new KeyboardEvent('keydown', { key, cancelable: true })
      const stopSpy = vi.spyOn(ev, 'stopPropagation')
      const handled = controller.handleKeyDown(ev, {
        open,
        items: ordered,
        selectOnTab: extra?.selectOnTab,
        allowHomeEnd: extra?.allowHomeEnd,
        onSelect: (item) => picked.push(item.id),
        onEscape: () => {
          open = false
        },
        onRender: rerender,
      })
      return { ev, handled, stopSpy }
    }

    dispatchKey('ArrowDown') // 0 -> 1
    dispatchKey('ArrowDown') // 1 -> 2 (crosses into Selected row!)
    expect(controller.getActiveIndex()).toBe(2)
    expect(optionEls[2]?.getAttribute('aria-selected')).toBe('true')

    // Stationary pointermove right after keyboard nav is ignored by the hover guard
    controller.handlePointerMove(0, rerender)
    expect(controller.getActiveIndex()).toBe(2)

    // PageDown / Home / End
    dispatchKey('End', { allowHomeEnd: true })
    expect(controller.getActiveIndex()).toBe(5)
    dispatchKey('ArrowDown') // wraps 5 -> 0
    expect(controller.getActiveIndex()).toBe(0)
    dispatchKey('ArrowUp') // wraps 0 -> 5
    expect(controller.getActiveIndex()).toBe(5)

    await Promise.resolve()
    expect(scrolled).toEqual(['demo-opt-1', 'demo-opt-2', 'demo-opt-5', 'demo-opt-0', 'demo-opt-5'])

    // Enter & Tab select active item
    dispatchKey('Enter')
    expect(picked).toEqual(['uid'])
    dispatchKey('Tab', { selectOnTab: true })
    expect(picked).toEqual(['uid', 'uid'])

    // Escape stops propagation & closes
    const esc = dispatchKey('Escape')
    expect(esc.handled).toBe(true)
    expect(esc.stopSpy).toHaveBeenCalled()
    expect(open).toBe(false)
    expect(controller.comboboxProps(false, ordered.length).ariaActiveDescendant).toBeUndefined()

    container.remove()
  })
})
