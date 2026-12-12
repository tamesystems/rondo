// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  ActionLink,
  Button,
  DateField,
  FilterBar,
  ModalDialog,
  PageHeader,
  PageShell,
  RondoMark,
  SelectField,
  StateScreen,
  SwitchField,
  TextField,
  Tooltip,
  toIsoDateValue,
  toJdeDateValue,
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

const roots: Array<{ root: ReturnType<typeof createRoot>; container: HTMLDivElement }> = []

function mount(node: RemixNode): HTMLDivElement {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(node)
  roots.push({ root, container })
  return container
}

afterEach(() => {
  for (const { root, container } of roots.splice(0)) {
    root.render(null)
    container.remove()
  }
})

describe('@tamesystems/rondo-ui components', () => {
  it('Button disables itself and sets aria-busy while loading, and fires onPress when enabled', () => {
    const onPress = vi.fn()
    const el = mount(
      <div>
        <Button variant="primary" onPress={onPress}>
          Save
        </Button>
        <Button variant="danger" loading onPress={onPress}>
          Deleting
        </Button>
      </div>,
    )
    const buttons = el.querySelectorAll('button')
    expect(buttons).toHaveLength(2)
    expect(buttons[0]?.disabled).toBe(false)
    buttons[0]?.click()
    expect(onPress).toHaveBeenCalledOnce()

    expect(buttons[1]?.disabled).toBe(true)
    expect(buttons[1]?.getAttribute('aria-busy')).toBe('true')
    buttons[1]?.click()
    expect(onPress).toHaveBeenCalledOnce()
  })

  it('ActionLink marks external links with target, rel, and accessible new-tab label', () => {
    const el = mount(<ActionLink href="https://example.com" label="Guide" external />)
    const anchor = el.querySelector('a')
    expect(anchor?.getAttribute('target')).toBe('_blank')
    expect(anchor?.getAttribute('rel')).toBe('noreferrer')
    expect(anchor?.textContent).toContain('Guide')
  })

  it('TextField and SelectField wire label, hint, error alert, and aria-invalid', () => {
    const onText = vi.fn()
    const onSelect = vi.fn()
    const el = mount(
      <div>
        <TextField
          id="order-po"
          label="Customer PO"
          value="PO-1"
          hint="Optional reference"
          error="PO is too long"
          onChange={onText}
        />
        <SelectField
          id="plant"
          label="Branch plant"
          value="30"
          placeholder="Choose a plant"
          options={[
            { value: '30', label: 'Columbus (30)' },
            { value: '40', label: 'Cleveland (40)' },
          ]}
          onChange={onSelect}
        />
      </div>,
    )

    const inputEl = el.querySelector('input') as HTMLInputElement
    expect(inputEl.getAttribute('aria-invalid')).toBe('true')
    expect(inputEl.getAttribute('aria-describedby')).toBe('order-po-hint order-po-error')
    expect(el.querySelector('[role="alert"]')?.textContent).toBe('PO is too long')
    inputEl.value = 'PO-2'
    inputEl.dispatchEvent(new Event('input', { bubbles: true }))
    expect(onText).toHaveBeenCalledWith('PO-2')

    const selectEl = el.querySelector('select') as HTMLSelectElement
    expect(selectEl.value).toBe('30')
    selectEl.value = '40'
    selectEl.dispatchEvent(new Event('change', { bubbles: true }))
    expect(onSelect).toHaveBeenCalledWith('40')
  })

  it('ModalDialog opens modally and intercepts Escape via onCancel', () => {
    const onCancel = vi.fn()
    const showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '')
    })
    HTMLDialogElement.prototype.showModal = showModal

    const el = mount(
      <ModalDialog title="Submitting rows" subtitle="Keep open" onCancel={onCancel}>
        <p>Progress body</p>
      </ModalDialog>,
    )

    const dialog = el.querySelector('dialog')!
    expect(showModal).toHaveBeenCalledOnce()
    const cancel = new Event('cancel', { cancelable: true })
    dialog.dispatchEvent(cancel)
    expect(cancel.defaultPrevented).toBe(true)
    expect(onCancel).toHaveBeenCalledOnce()
  })

  it('StateScreen picks alert vs status role and renders collapsible technical details', () => {
    const el = mount(
      <StateScreen
        icon="alert"
        tone="warning"
        title="Session missing"
        message="Open from JD Edwards."
        technicalDetails="top.AISProxy unavailable"
      />,
    )
    expect(el.querySelector('[role="alert"]')).not.toBeNull()
    expect(el.querySelector('details')?.textContent).toContain('top.AISProxy unavailable')
  })

  it('PageShell and PageHeader render title, version, help links, and signed-in user chip', () => {
    const el = mount(
      <PageShell
        header={
          <PageHeader
            title="Inventory Lookup"
            subtitle="Read-only inquiry"
            version="1.2.0"
            links={[{ label: 'Docs', href: 'https://example.com/docs' }]}
            user={{ userId: 'JDOE', environment: 'JDV920' }}
          />
        }
      >
        <p>Main content</p>
      </PageShell>,
    )
    expect(el.querySelector('h1')?.textContent).toBe('Inventory Lookup')
    expect(el.textContent).toContain('Version 1.2.0')
    expect(el.textContent).toContain('JDOE · JDV920')
    expect(el.querySelector('main')?.textContent).toContain('Main content')
    expect(el.querySelector('header svg')?.getAttribute('viewBox')).toBe('0 0 100 100')
  })

  it('RondoMark renders Quadrant Shift paths across light, dark, and mono tones', () => {
    const el = mount(
      <div>
        <RondoMark tone="light" label="Rondo" />
        <RondoMark tone="dark" />
        <RondoMark tone="mono" />
      </div>,
    )
    const svgs = [...el.querySelectorAll('svg')]
    expect(svgs).toHaveLength(3)
    expect(svgs[0]!.getAttribute('aria-label')).toBe('Rondo')
    const fills = svgs.map((svg) =>
      [...svg.querySelectorAll('path')].map((p) => p.getAttribute('fill')),
    )
    expect(fills).toEqual([
      ['#161513', '#00688c'],
      ['#ffffff', '#38a3c7'],
      ['currentColor', 'currentColor'],
    ])
  })

  it('DateField converts between ISO input and JDE MM/DD/YYYY dates', () => {
    expect(toIsoDateValue('11/5/2026')).toBe('2026-11-05')
    expect(toJdeDateValue('2026-11-05')).toBe('11/05/2026')
    const onChange = vi.fn()
    const el = mount(<DateField label="Requested Date" value="11/05/2026" onChange={onChange} />)
    const input = el.querySelector<HTMLInputElement>('input[type="date"]')!
    expect(input.value).toBe('2026-11-05')
    input.value = '2026-12-10'
    input.dispatchEvent(new Event('change', { bubbles: true }))
    expect(onChange).toHaveBeenCalledWith('12/10/2026')
  })

  it('SwitchField toggles aria-checked and invokes onChange', () => {
    const onChange = vi.fn()
    const el = mount(
      <SwitchField label="Require confirmation" checked={false} onChange={onChange} />,
    )
    const sw = el.querySelector<HTMLButtonElement>('[role="switch"]')!
    expect(sw.getAttribute('aria-checked')).toBe('false')
    sw.click()
    expect(onChange).toHaveBeenCalledWith(true)
  })

  it('FilterBar renders counts, active aria-pressed state, and emits selection', () => {
    const onChange = vi.fn()
    const el = mount(
      <FilterBar
        label="Filter by hold"
        value="C1"
        options={[
          { value: '', label: 'All', count: 3 },
          { value: 'C1', label: 'Credit', count: 2 },
        ]}
        onChange={onChange}
      />,
    )
    const buttons = [...el.querySelectorAll('button')]
    expect(buttons[1]!.getAttribute('aria-pressed')).toBe('true')
    buttons[0]!.click()
    expect(onChange).toHaveBeenCalledWith('')
  })

  it('Tooltip shows label and shortcut keycap on hover/focus and hides on leave', async () => {
    const el = mount(
      <Tooltip label="Undo" shortcut="⌘Z">
        <Button size="sm" variant="ghost">
          Undo
        </Button>
      </Tooltip>,
    )
    const wrap = el.querySelector('span')!
    expect(el.querySelector('[role="tooltip"]')).toBeNull()

    wrap.dispatchEvent(new Event('focusin', { bubbles: true }))
    await vi.waitFor(() => {
      expect(el.querySelector('[role="tooltip"]')?.textContent).toBe('Undo⌘Z')
    })

    wrap.dispatchEvent(new Event('focusout', { bubbles: true }))
    await vi.waitFor(() => {
      expect(el.querySelector('[role="tooltip"]')).toBeNull()
    })
  })
})
