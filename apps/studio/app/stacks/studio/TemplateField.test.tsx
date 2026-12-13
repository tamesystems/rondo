// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { describe, expect, it } from 'vite-plus/test'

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
})
