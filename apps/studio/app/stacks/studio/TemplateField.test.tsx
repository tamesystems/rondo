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
  renderBindingPreviewChip,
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

  it('AT1: recognizes spec.derived tokens, evaluates live preview with derivedDefs, and suggests fixes for derived typos', () => {
    const derivedSpec: StackSpec = {
      ...SAMPLE_SPEC,
      derived: {
        totalQty: { $sum: { from: 'lots', field: 'qty' } },
      },
    }
    const previewState = { lots: [{ qty: 4 }, { qty: 6 }] }

    expect(
      findUnknownTemplateTokens(
        'Total: {{derived.totalQty}}',
        derivedSpec,
        undefined,
        previewState,
      ),
    ).toEqual([])
    const bindables = collectBindableValues(derivedSpec, undefined, previewState)
    expect(
      bindables.some((v) => v.key === 'derived.totalQty' && v.token === '{{derived.totalQty}}'),
    ).toBe(true)
    expect(
      findUnknownTemplateTokens(
        'Total: {{derived.totalQyt}}',
        derivedSpec,
        undefined,
        previewState,
      ),
    ).toEqual(['derived.totalQyt'])

    const container = document.createElement('div')
    document.body.appendChild(container)
    let value = 'Total: {{derived.totalQty}}'
    const root = createRoot(container)
    roots.push(root)
    const rerender = () => {
      root.render(
        <div>
          <TemplateField
            id="derived-tpl"
            label="Summary"
            spec={derivedSpec}
            previewState={previewState}
            value={value}
            onChange={(next) => {
              value = next
              rerender()
            }}
          />
          <div data-chip="1">
            {renderBindingPreviewChip({
              spec: derivedSpec,
              expr: { $template: value },
              previewState,
            })}
          </div>
        </div>,
      )
      root.flush()
    }
    rerender()

    expect(container.textContent).not.toContain('Unknown variable')
    expect(container.textContent).toContain('Total: 10')
    expect(container.querySelector('[data-chip="1"]')?.textContent).toContain('Total: 10')

    // Misspelled derived token is reported as unknown and offers a 1-click quick fix
    value = 'Total: {{derived.totalQyt}}'
    rerender()
    expect(container.textContent).toContain('Unknown variable')
    const fixBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Use {{derived.totalQty}}'),
    )
    expect(fixBtn).not.toBeUndefined()
    fixBtn?.click()
    root.flush()
    expect(value).toBe('Total: {{derived.totalQty}}')
    expect(container.textContent).not.toContain('Unknown variable')
    expect(container.textContent).toContain('Total: 10')

    container.remove()
  })

  it('AT2: replaces exact matched {{ ... }} span when quick-fixing a typo with interior whitespace', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    let value = 'Check {{ selectedLot.F4108_LOT }} before shipping'
    const root = createRoot(container)
    roots.push(root)
    const rerender = () => {
      root.render(
        <TemplateField
          id="ws-typo-tpl"
          label="Notice"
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

    expect(container.textContent).toContain('Unknown variable')
    const fixBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Use {{selectedLot.F4108_LOTN}}'),
    )
    expect(fixBtn).not.toBeUndefined()
    fixBtn?.click()
    root.flush()
    expect(value).toBe('Check {{selectedLot.F4108_LOTN}} before shipping')

    container.remove()
  })

  it('AT3: omits dangling aria-controls and sets aria-expanded="false" when {{ trigger matches zero variables', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    let value = ''
    const root = createRoot(container)
    roots.push(root)
    const rerender = () => {
      root.render(
        <TemplateField
          id="empty-trigger-tpl"
          label="Prompt"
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

    const inputEl = container.querySelector('#empty-trigger-tpl') as HTMLInputElement
    inputEl.value = '{{zzzz_missing'
    inputEl.setSelectionRange(14, 14)
    inputEl.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()

    expect(container.querySelector('[role="listbox"]')).toBeNull()
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      'No matching variables in this Stack.',
    )
    expect(inputEl.getAttribute('aria-controls')).toBeNull()
    expect(inputEl.getAttribute('aria-expanded')).toBe('false')
    expect(inputEl.getAttribute('aria-activedescendant')).toBeNull()

    container.remove()
  })

  it('AT4: picker filter input owns combobox ARIA while open and clears aria-controls on zero matches without main input claiming listbox', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    let value = 'Prefix '
    const root = createRoot(container)
    roots.push(root)
    const rerender = () => {
      root.render(
        <TemplateField
          id="picker-a11y-tpl"
          label="Prompt"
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

    const mainInput = container.querySelector('#picker-a11y-tpl') as HTMLInputElement
    const varsBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Variables'),
    )
    expect(varsBtn).not.toBeUndefined()
    varsBtn?.click()
    root.flush()

    const filterInput = container.querySelector(
      'input[aria-label="Filter variables"]',
    ) as HTMLInputElement
    const listbox = container.querySelector('[role="listbox"]') as HTMLElement
    const firstOpt = listbox?.querySelector('[role="option"]') as HTMLElement
    expect(filterInput).not.toBeNull()
    expect(listbox).not.toBeNull()
    expect(filterInput.getAttribute('role')).toBe('combobox')
    expect(filterInput.getAttribute('aria-expanded')).toBe('true')
    expect(filterInput.getAttribute('aria-controls')).toBe(listbox.id)
    expect(filterInput.getAttribute('aria-activedescendant')).toBe(firstOpt.id)
    // Main input must not claim aria-controls while picker search input owns the listbox
    expect(mainInput.getAttribute('aria-controls')).toBeNull()
    expect(mainInput.getAttribute('aria-expanded')).toBe('false')
    expect(mainInput.getAttribute('aria-activedescendant')).toBeNull()

    // Filtering to zero matches clears aria-controls and sets aria-expanded="false"
    filterInput.value = 'zzzz_missing'
    filterInput.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()

    expect(container.querySelector('[role="listbox"]')).toBeNull()
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      'No matching variables in this Stack.',
    )
    expect(filterInput.getAttribute('role')).toBe('combobox')
    expect(filterInput.getAttribute('aria-controls')).toBeNull()
    expect(filterInput.getAttribute('aria-expanded')).toBe('false')
    expect(filterInput.getAttribute('aria-activedescendant')).toBeNull()
    expect(mainInput.getAttribute('aria-controls')).toBeNull()

    container.remove()
  })

  it('AT5: lazily skips option collection on plain closed inputs, avoids duplicate collection, unifies picker transitions, and restores focus/caret on insertion', async () => {
    let cardsReads = 0
    const spySpec: StackSpec = {
      ...SAMPLE_SPEC,
      get cards() {
        cardsReads += 1
        return SAMPLE_SPEC.cards
      },
    }

    const container = document.createElement('div')
    document.body.appendChild(container)
    let value = 'Plain text without tokens'
    const root = createRoot(container)
    roots.push(root)
    const rerender = () => {
      root.render(
        <TemplateField
          id="lazy-picker-tpl"
          label="Prompt"
          spec={spySpec}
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

    // Closed plain-text field must not eagerly collect bindable options
    expect(cardsReads).toBe(0)

    // With a {{ token, options are collected once (shared with unknown-token validation)
    value = 'Branch {{branch}}'
    rerender()
    expect(cardsReads).toBe(1)

    const mainInput = container.querySelector('#lazy-picker-tpl') as HTMLInputElement
    const varsBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Variables'),
    )
    expect(varsBtn).not.toBeUndefined()

    // Open & close via Variables toggle button
    varsBtn?.click()
    root.flush()
    expect(container.querySelector('input[aria-label="Filter variables"]')).not.toBeNull()
    varsBtn?.click()
    root.flush()
    expect(container.querySelector('input[aria-label="Filter variables"]')).toBeNull()

    // Open via Ctrl+Space & close via Escape (focus moves to filter input, then returns to main input on Escape)
    mainInput.focus()
    mainInput.setSelectionRange(3, 3)
    mainInput.dispatchEvent(
      new KeyboardEvent('keydown', { key: ' ', ctrlKey: true, bubbles: true }),
    )
    root.flush()
    await Promise.resolve()
    const filterAfterCtrl = container.querySelector(
      'input[aria-label="Filter variables"]',
    ) as HTMLInputElement
    expect(filterAfterCtrl).not.toBeNull()
    expect(document.activeElement).toBe(filterAfterCtrl)
    filterAfterCtrl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    root.flush()
    await Promise.resolve()
    expect(container.querySelector('input[aria-label="Filter variables"]')).toBeNull()
    expect(document.activeElement).toBe(mainInput)
    expect(mainInput.selectionStart).toBe(3)

    // Open via Variables button & close via Close button -> restores focus to main input
    varsBtn?.click()
    root.flush()
    await Promise.resolve()
    const closeBtn = container.querySelector(
      'button[aria-label="Close variable suggestions"]',
    ) as HTMLButtonElement
    expect(closeBtn).not.toBeNull()
    closeBtn.click()
    root.flush()
    await Promise.resolve()
    expect(container.querySelector('input[aria-label="Filter variables"]')).toBeNull()
    expect(document.activeElement).toBe(mainInput)

    // Insert token via picker and verify focus/caret restoration
    value = 'Hello world'
    rerender()
    mainInput.focus()
    mainInput.setSelectionRange(6, 6)
    varsBtn?.click()
    root.flush()
    const filterInput = container.querySelector(
      'input[aria-label="Filter variables"]',
    ) as HTMLInputElement
    filterInput.value = 'branch'
    filterInput.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()
    filterInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    root.flush()
    await Promise.resolve()

    expect(value).toBe('Hello {{branch}}world')
    expect(container.querySelector('[role="listbox"]')).toBeNull()
    expect(document.activeElement).toBe(mainInput)
    expect(mainInput.selectionStart).toBe('Hello {{branch}}'.length)
    expect(mainInput.selectionEnd).toBe('Hello {{branch}}'.length)

    container.remove()
  })
})
