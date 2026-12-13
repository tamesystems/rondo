// @vitest-environment happy-dom
import { createRoot, on } from 'remix/component'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  Button,
  SegmentedControl,
  segmentedPanelId,
  segmentedTabId,
  ToggleButton,
} from './index.ts'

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

function pressTabKey(tab: HTMLButtonElement, key: string): void {
  tab.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
}

describe('Wave 2 interactive control primitives', () => {
  it('provides WAI-ARIA Tabs roving tabindex, arrow/Home/End navigation, and tab-panel linkage', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    let active: 'flow' | 'impact' | 'disabledTab' | 'source' = 'flow'

    const render = () => {
      root.render(
        <div>
          <SegmentedControl
            role="tablist"
            idPrefix="studio"
            ariaLabel="Studio views"
            value={active}
            options={[
              { value: 'flow', label: 'Flow' },
              { value: 'impact', label: 'Impact', badge: 2 },
              { value: 'disabledTab', label: 'Disabled', disabled: true },
              { value: 'source', label: 'Source', badge: '!', badgeAlert: true },
            ]}
            onChange={(next) => {
              active = next
              render()
            }}
          />
          <div
            role="tabpanel"
            id={segmentedPanelId('studio', active)}
            aria-labelledby={segmentedTabId('studio', active)}
          >
            Active: {active}
          </div>
        </div>,
      )
      root.flush()
    }

    render()

    const tabs = () => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    const initial = tabs()
    expect(initial).toHaveLength(4)
    expect(initial[0]!.id).toBe('studio-tab-flow')
    expect(initial[0]!.getAttribute('aria-controls')).toBe('studio-panel-flow')
    expect(initial[0]!.getAttribute('aria-selected')).toBe('true')
    expect(initial[0]!.tabIndex).toBe(0)
    expect(initial[1]!.tabIndex).toBe(-1)

    const panel = container.querySelector('[role="tabpanel"]')!
    expect(panel.id).toBe('studio-panel-flow')
    expect(panel.getAttribute('aria-labelledby')).toBe('studio-tab-flow')

    // ArrowRight moves flow -> impact, then skips disabledTab -> source
    tabs()[0]!.focus()
    pressTabKey(tabs()[0]!, 'ArrowRight')
    expect(active).toBe('impact')
    expect(document.activeElement).toBe(tabs()[1])

    pressTabKey(tabs()[1]!, 'ArrowRight')
    expect(active).toBe('source')
    expect(document.activeElement).toBe(tabs()[3])

    // Home -> flow, End -> source, ArrowLeft skips disabledTab -> impact
    pressTabKey(tabs()[3]!, 'Home')
    expect(active).toBe('flow')

    pressTabKey(tabs()[0]!, 'End')
    expect(active).toBe('source')

    pressTabKey(tabs()[3]!, 'ArrowLeft')
    expect(active).toBe('impact')

    container.remove()
  })

  it('renders ToggleButton with aria-pressed, stopPropagation, hover hooks, and Button disclosure semantics', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const onToggle = vi.fn()
    const onParentClick = vi.fn()
    const onHover = vi.fn()
    const onExpand = vi.fn()

    root.render(
      <div mix={[on('click', () => onParentClick())]}>
        <ToggleButton
          variant="chip"
          size="xs"
          tone="danger"
          pressed={true}
          stopPropagation
          onHoverChange={onHover}
          onToggle={onToggle}
        >
          Breakpoint
        </ToggleButton>
        <Button
          variant="ghost"
          size="sm"
          ariaExpanded={false}
          ariaControls="catalog-panel"
          onPress={onExpand}
        >
          Show Catalog
        </Button>
      </div>,
    )
    root.flush()

    const buttons = Array.from(container.querySelectorAll('button'))
    const toggleBtn = buttons[0]!
    const disclosureBtn = buttons[1]!

    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true')
    toggleBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onToggle).toHaveBeenCalledWith(false)
    expect(onParentClick).not.toHaveBeenCalled()

    toggleBtn.dispatchEvent(new Event('focus'))
    toggleBtn.dispatchEvent(new Event('blur'))
    expect(onHover).toHaveBeenCalledWith(true)
    expect(onHover).toHaveBeenCalledWith(false)

    // Disclosure button uses aria-expanded + aria-controls (not aria-pressed)
    expect(disclosureBtn.getAttribute('aria-expanded')).toBe('false')
    expect(disclosureBtn.getAttribute('aria-controls')).toBe('catalog-panel')
    expect(disclosureBtn.getAttribute('aria-pressed')).toBeNull()
    disclosureBtn.click()
    expect(onExpand).toHaveBeenCalledTimes(1)

    container.remove()
  })
})
