// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import type { StackSpec } from '@tamesystems/rondo-stacks'

import {
  collectBindableValues,
  filterBindableValues,
  findActiveTemplateQuery,
  findUnknownTemplateTokens,
  insertTemplateTokenAt,
  suggestClosestTemplateToken,
} from './InspectorControls.tsx'
import { TemplateField } from './TemplateField.tsx'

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

const roots: ReturnType<typeof createRoot>[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.innerHTML = ''
})

const SAMPLE_SPEC: StackSpec = {
  version: 1,
  initialCard: 'main',
  meta: { id: 'lot-qa', title: 'Lot QA', targets: ['e1', 'android', 'ignition'] },
  initialState: {
    branch: 'M30',
    selectedLot: { F4108_LOTN: 'LOT-4108', F4108_MMEJ: '2026-12-10' },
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
            { id: 'f-qty', label: 'Sample Qty', stateKey: 'sampleQty', kind: 'quantity' },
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

describe('TemplateField & typed variable autocomplete', () => {
  it('detects active {{ triggers, filters by type/prefix, inserts cleanly, and suggests typo fixes', () => {
    expect(findActiveTemplateQuery('Scan bin {{', 11)).toEqual({ start: 9, end: 11, query: '' })
    expect(findActiveTemplateQuery('Scan bin {{lot', 14)).toEqual({
      start: 9,
      end: 14,
      query: 'lot',
    })
    expect(findActiveTemplateQuery('Scan {{branch}} done', 20)).toBeUndefined()

    const values = collectBindableValues(SAMPLE_SPEC)
    expect(values.find((v) => v.key === 'sampleQty')?.valueType).toBe('number')
    expect(values.find((v) => v.key === 'selectedLot.F4108_MMEJ')?.valueType).toBe('date')
    expect(values.find((v) => v.key === 'tag.scaleWeight')?.valueType).toBe('number')

    // Filtering by type ("date") or state. prefix works seamlessly
    const dates = filterBindableValues(values, 'date')
    expect(dates.some((v) => v.key === 'selectedLot.F4108_MMEJ')).toBe(true)
    expect(dates.some((v) => v.key === 'today')).toBe(true)
    expect(filterBindableValues(values, 'state.bran').some((v) => v.key === 'branch')).toBe(true)

    // Inserting replaces active {{query without double braces
    expect(insertTemplateTokenAt('Scan {{lot', 10, '{{selectedLot.F4108_LOTN}}')).toEqual({
      value: 'Scan {{selectedLot.F4108_LOTN}}',
      caret: 31,
    })

    // Typo detection + state. prefix acceptance + closest suggestion
    expect(findUnknownTemplateTokens('Bin {{state.branch}}', SAMPLE_SPEC)).toEqual([])
    expect(findUnknownTemplateTokens('Lot {{selectedLot.F4108_LOT}}', SAMPLE_SPEC)).toEqual([
      'selectedLot.F4108_LOT',
    ])
    const fix = suggestClosestTemplateToken('selectedLot.F4108_LOT', values)
    expect(fix?.token).toBe('{{selectedLot.F4108_LOTN}}')
  })

  it('opens live {{ autocomplete on input, inserts on Enter, and offers 1-click typo fixes in the DOM', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    let value = ''
    const root = createRoot(container)
    roots.push(root)
    const rerender = () => {
      root.render(
        <TemplateField
          id="test-tpl"
          label="Voice prompt"
          spec={SAMPLE_SPEC}
          value={value}
          onChange={(next) => {
            value = next
            rerender()
          }}
        />,
      )
      root.flush()
    }
    rerender()

    const inputEl = container.querySelector('#test-tpl') as HTMLInputElement
    expect(inputEl).not.toBeNull()

    // Typing `Scan {{lot` opens the typed suggestion listbox
    inputEl.value = 'Scan {{lot'
    inputEl.setSelectionRange(10, 10)
    inputEl.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()

    const listbox = container.querySelector('[role="listbox"]')
    expect(listbox).not.toBeNull()
    expect(listbox?.textContent).toContain('{{selectedLot.F4108_LOTN}}')
    expect(listbox?.textContent).toContain('LOT-4108')

    // Pressing Enter inserts the highlighted variable cleanly
    inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    root.flush()
    expect(value).toContain('{{selectedLot')
    expect(container.querySelector('[role="listbox"]')).toBeNull()
    expect(container.textContent).toContain('Preview')

    // Unknown variable surfaces warning + 1-click quick-fix button
    value = 'Check {{selectedLot.F4108_LOT}}'
    rerender()
    expect(container.textContent).toContain('Unknown variable')
    const fixBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Use {{selectedLot.F4108_LOTN}}'),
    )
    expect(fixBtn).not.toBeUndefined()
    fixBtn?.click()
    root.flush()
    expect(value).toBe('Check {{selectedLot.F4108_LOTN}}')

    container.remove()
  })

  it('walks strictly in visual group order on ArrowDown/ArrowUp, scrolls active option into view, and satisfies WAI-ARIA combobox semantics', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    let value = ''
    const root = createRoot(container)
    roots.push(root)
    const rerender = () => {
      root.render(
        <TemplateField
          id="a11y-tpl"
          label="Voice prompt"
          spec={SAMPLE_SPEC}
          value={value}
          onChange={(next) => {
            value = next
            rerender()
          }}
        />,
      )
      root.flush()
    }
    rerender()

    const inputEl = container.querySelector('#a11y-tpl') as HTMLInputElement
    expect(inputEl.getAttribute('role')).toBe('combobox')
    expect(inputEl.getAttribute('aria-autocomplete')).toBe('list')
    expect(inputEl.getAttribute('aria-expanded')).toBe('false')

    inputEl.value = '{{'
    inputEl.setSelectionRange(2, 2)
    inputEl.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()

    expect(inputEl.getAttribute('aria-expanded')).toBe('true')
    const listbox = container.querySelector('[role="listbox"]') as HTMLElement
    expect(listbox).not.toBeNull()
    expect(inputEl.getAttribute('aria-controls')).toBe(listbox.id)
    // Close button lives outside role="listbox"; groups use role="group"
    expect(listbox.querySelector('button[aria-label="Close variable suggestions"]')).toBeNull()
    expect(listbox.querySelectorAll('[role="group"]').length).toBeGreaterThanOrEqual(3)

    const domOptions = [...listbox.querySelectorAll('[role="option"]')] as HTMLElement[]
    expect(domOptions.length).toBeGreaterThanOrEqual(6)

    // Spy on scrollIntoView across all rendered options
    const scrolledIds: string[] = []
    for (const opt of domOptions) {
      opt.scrollIntoView = () => {
        scrolledIds.push(opt.id)
      }
    }

    // Walk across multiple groups (Form fields -> Selected row -> PLC tags) strictly in DOM order
    for (let step = 0; step < 5; step++) {
      const activeId = inputEl.getAttribute('aria-activedescendant')
      expect(activeId).toBe(domOptions[step]?.id)
      expect(domOptions[step]?.getAttribute('aria-selected')).toBe('true')
      inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      root.flush()
    }
    await Promise.resolve()
    expect(scrolledIds).toEqual([
      domOptions[1]?.id,
      domOptions[2]?.id,
      domOptions[3]?.id,
      domOptions[4]?.id,
      domOptions[5]?.id,
    ])
    expect(inputEl.getAttribute('aria-activedescendant')).toBe(domOptions[5]?.id)
    expect(domOptions[5]?.getAttribute('aria-selected')).toBe('true')

    container.remove()
  })
})
