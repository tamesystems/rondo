// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  ActionLink,
  Banner,
  Button,
  DateField,
  DetailDrawer,
  FilterBar,
  LookupField,
  ModalDialog,
  PageHeader,
  PageShell,
  RondoMark,
  SelectField,
  StateScreen,
  SwitchField,
  TextField,
  tokens,
  Tooltip,
  toIsoDateValue,
  toJdeDateValue,
} from './index.ts'
import { redwoodIcons } from './redwood-icons.ts'

// Capture the rendered styles because happy-dom can't parse Remix's `@layer` rules.
const insertedRules: string[] = []
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  insertedRules.push(rule)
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

/** The header chip that names the signed-in user: the only header `span` holding their user id. */
function identityChip(el: HTMLElement): HTMLSpanElement | undefined {
  return [...el.querySelectorAll<HTMLSpanElement>('header span')].find((span) =>
    /\bJ(?:SMITH|DOE)\b/.test(span.textContent),
  )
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

  it('separates the pinned dialog tabs from the scrolling body', () => {
    const el = mount(
      <ModalDialog title="Lifecycle" subheader={<nav>Versions</nav>}>
        <p>Version history</p>
      </ModalDialog>,
    )
    const subheader = el.querySelector('nav')!.parentElement!
    const styles = insertedRules.filter((rule) => rule.includes(`.${subheader.className}`))
    expect(styles.join('')).toMatch(/border-bottom:\s*1px solid var\(--e1-border/)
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
      [tokens['palette.neutral.190'], tokens['palette.brand.120']],
      [tokens['palette.neutral.0'], tokens['palette.brand.80']],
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

    const topEl = mount(
      <Tooltip label="Saved snapshots" placement="top" align="start">
        <Button size="sm" variant="ghost">
          History
        </Button>
      </Tooltip>,
    )
    const topWrap = topEl.querySelector('span')!
    topWrap.dispatchEvent(new Event('focusin', { bubbles: true }))
    await vi.waitFor(() => {
      expect(topEl.querySelector('[role="tooltip"]')?.textContent).toBe('Saved snapshots')
    })
    topWrap.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await vi.waitFor(() => {
      expect(topEl.querySelector('[role="tooltip"]')).toBeNull()
    })
  })

  it('TextField masks secrets when type="password" and fields wire aria-describedby', () => {
    const el = mount(
      <div>
        <TextField id="jde-pass" label="Password" type="password" value="secret123" />
        <DateField id="req-date" label="Requested" value="2026-12-10" hint="JDE date" error="Bad" />
        <SwitchField id="auto-rel" label="Auto release" checked={false} hint="Immediate" />
        <LookupField
          id="cust-lk"
          label="Customer"
          value="4242"
          hint="Address Book"
          options={[{ value: '4242', label: 'Capital Systems' }]}
          onChange={() => {}}
        />
      </div>,
    )

    const passInput = el.querySelector<HTMLInputElement>('#jde-pass')!
    expect(passInput.type).toBe('password')

    const dateInput = el.querySelector<HTMLInputElement>('#req-date')!
    expect(dateInput.getAttribute('aria-describedby')).toBe('req-date-hint req-date-error')

    const sw = el.querySelector<HTMLButtonElement>('#auto-rel')!
    expect(sw.getAttribute('aria-describedby')).toBe('auto-rel-hint')
    expect(el.querySelector('#auto-rel-hint')?.textContent).toBe('Immediate')

    const combo = el.querySelector<HTMLInputElement>('#cust-lk')!
    expect(combo.getAttribute('aria-describedby')).toBe('cust-lk-hint')
  })

  it('Banner renders a semantic tone icon and uses role="alert" for danger banners', () => {
    const el = mount(
      <div>
        <Banner tone="info" headline="Heads up" />
        <Banner tone="danger" headline="Connection failed" />
      </div>,
    )
    const status = el.querySelector('[role="status"]')
    const alert = el.querySelector('[role="alert"]')
    expect(status).not.toBeNull()
    expect(status?.querySelector('svg')).not.toBeNull()
    expect(alert).not.toBeNull()
    expect(alert?.querySelector('svg')).not.toBeNull()
  })

  it('DetailDrawer handles global Escape and restores trigger focus on unmount', () => {
    const trigger = document.createElement('button')
    trigger.textContent = 'Open drawer'
    document.body.append(trigger)
    trigger.focus()
    expect(document.activeElement).toBe(trigger)

    const onClose = vi.fn()
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <DetailDrawer title="Order Detail" onClose={onClose}>
        <p>Body</p>
      </DetailDrawer>,
    )

    // Focus moved inside drawer (close button)
    expect(container.contains(document.activeElement)).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onClose).toHaveBeenCalledOnce()

    // Unmount restores focus back to the trigger
    root.render(null)
    expect(document.activeElement).toBe(trigger)

    container.remove()
    trigger.remove()
  })

  it('PageHeader compact mode omits version and the long signed-in wording for embedded JAS pages', () => {
    const el = mount(
      <PageHeader
        title="Lot Expiration QA"
        subtitle="F4108 Workbench"
        version="0.0.0+dirty"
        user={{ userId: 'JDE', environment: 'JPS920' }}
        compact
      />,
    )
    expect(el.querySelector('header')?.getAttribute('data-compact')).toBe('true')
    expect(el.textContent).toContain('Lot Expiration QA')
    expect(el.textContent).not.toContain('Version 0.0.0+dirty')
    expect(el.textContent).not.toContain('Signed in as')
    expect(el.textContent).toContain('JPS920 · JDE')
  })

  it('PageHeader compact mode keeps a compact environment, user and role identity chip inside JAS', () => {
    const el = mount(
      <PageShell
        compact
        header={
          <PageHeader
            title="Purchase Order Workbench"
            user={{ userId: 'JSMITH', environment: 'JPD920', role: 'BUYER' }}
            compact
          />
        }
      >
        <p>Main content</p>
      </PageShell>,
    )
    const chip = identityChip(el)
    expect(chip?.textContent).toBe('JPD920 · JSMITH · BUYER')
    expect(chip?.getAttribute('title')).toBe('Production environment')
    expect(el.textContent).not.toContain('Signed in as')
  })

  it('PageHeader identity chip omits missing parts and marks only PD environments as production', () => {
    const chipFor = (user: { userId: string; environment?: string; role?: string }) =>
      identityChip(mount(<PageHeader title="Workbench" user={user} compact />))
    const dev = chipFor({ userId: 'JDOE', environment: 'JDV920' })
    expect(dev?.textContent).toBe('JDV920 · JDOE')
    expect(dev?.hasAttribute('title')).toBe(false)
    expect(chipFor({ userId: 'JDOE' })?.textContent).toBe('JDOE')
    expect(chipFor({ userId: 'JDOE', role: 'BUYER' })?.textContent).toBe('JDOE · BUYER')
    for (const environment of ['PD920', 'jpd920']) {
      expect(chipFor({ userId: 'JDOE', environment })?.getAttribute('title')).toBe(
        'Production environment',
      )
    }
    for (const environment of ['JPY920', 'JPS920', 'NONPD920']) {
      expect(chipFor({ userId: 'JDOE', environment })?.hasAttribute('title')).toBe(false)
    }
  })

  it('PageHeader theme toggle shows a different icon in light, dark and high-contrast modes', () => {
    const iconFor = (theme: 'light' | 'dark' | 'high-contrast') =>
      [
        ...mount(
          <PageHeader title="Workbench" theme={theme} onToggleTheme={() => {}} />,
        ).querySelectorAll('button[aria-pressed] svg path'),
      ]
        .map((path) => path.getAttribute('d'))
        .join(' ')
    const [light, dark, highContrast] = [
      iconFor('light'),
      iconFor('dark'),
      iconFor('high-contrast'),
    ]
    expect(dark).not.toBe('')
    expect(highContrast).not.toBe('')
    expect(highContrast).not.toBe(dark)
    expect(highContrast).not.toBe(light)
    expect(dark).not.toBe(light)
  })

  it('ModalDialog traps Tab and Shift+Tab focus cleanly across its focusable controls', () => {
    const el = mount(
      <ModalDialog
        title="Confirm action"
        onCancel={() => {}}
        footer={
          <>
            <button id="md-cancel" type="button">
              Cancel
            </button>
            <button id="md-confirm" type="button">
              Confirm
            </button>
          </>
        }
      >
        <p>Proceed?</p>
      </ModalDialog>,
    )
    const dialog = el.querySelector<HTMLDialogElement>('dialog')!
    const closeBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close dialog"]')!
    const confirmBtn = dialog.querySelector<HTMLButtonElement>('#md-confirm')!

    // Tab on last focusable wraps to first focusable.
    confirmBtn.focus()
    const fwd = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    dialog.dispatchEvent(fwd)
    expect(fwd.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(closeBtn)

    // Shift+Tab on first focusable wraps to last focusable.
    const back = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    dialog.dispatchEvent(back)
    expect(back.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(confirmBtn)

    // Already-prevented Tab event (e.g. combobox selectOnTab) is not hijacked.
    const prePrevented = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    })
    prePrevented.preventDefault()
    dialog.dispatchEvent(prePrevented)
    expect(document.activeElement).toBe(confirmBtn)
  })

  it('PageHeader uses the half-circle contrast icon in high-contrast mode instead of sliders', () => {
    const el = mount(
      <PageHeader title="Rondo Player" theme="high-contrast" onToggleTheme={() => {}} />,
    )
    const toggleBtn = el.querySelector<HTMLButtonElement>(
      'button[aria-label="Switch to Oracle Redwood Light theme"]',
    )!
    expect(toggleBtn).not.toBeNull()
    const renderedPaths = [...toggleBtn.querySelectorAll('svg path')].map((p) =>
      p.getAttribute('d'),
    )
    expect(renderedPaths).toEqual(redwoodIcons.contrast.paths.map((p) => p.d))
    expect(renderedPaths).not.toEqual(redwoodIcons.sliders.paths.map((p) => p.d))
  })
})
