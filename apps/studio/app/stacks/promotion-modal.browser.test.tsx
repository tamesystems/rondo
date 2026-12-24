import { createRoot, on, type Handle } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import type { StackSpec } from '@tamesystems/rondo-stacks'
import { requestRender } from '@tamesystems/rondo-ui'

import { PromotionWizardModal, SuggestField } from './PromotionWizardModal.tsx'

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

async function waitUntil(predicate: () => boolean, maxAttempts = 25): Promise<void> {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (predicate()) {
      return
    }
    await nextFrames(2)
  }
}

function expectInsideViewport(rect: DOMRect, label: string): void {
  expect(rect.width, `${label} width`).toBeGreaterThan(0)
  expect(rect.height, `${label} height`).toBeGreaterThan(0)
  expect(rect.left, `${label} left`).toBeGreaterThanOrEqual(-1)
  expect(rect.top, `${label} top`).toBeGreaterThanOrEqual(-1)
  expect(rect.right, `${label} right`).toBeLessThanOrEqual(window.innerWidth + 1)
  expect(rect.bottom, `${label} bottom`).toBeLessThanOrEqual(window.innerHeight + 1)
}

function expectInsideContainer(rect: DOMRect, containerRect: DOMRect, label: string): void {
  expect(rect.width, `${label} width`).toBeGreaterThan(0)
  expect(rect.height, `${label} height`).toBeGreaterThan(0)
  expect(rect.left, `${label} left inside dialog`).toBeGreaterThanOrEqual(containerRect.left - 1)
  expect(rect.right, `${label} right inside dialog`).toBeLessThanOrEqual(containerRect.right + 1)
  expect(rect.top, `${label} top inside dialog`).toBeGreaterThanOrEqual(containerRect.top - 1)
  expect(rect.bottom, `${label} bottom inside dialog`).toBeLessThanOrEqual(containerRect.bottom + 1)
}

function findButton(root: ParentNode, textIncludes: string): HTMLButtonElement {
  const btn = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((el) =>
    el.textContent?.includes(textIncludes),
  )
  if (!btn) {
    throw new Error(`Button containing "${textIncludes}" not found`)
  }
  return btn
}

const SAMPLE_SPEC: StackSpec = {
  version: 1,
  meta: {
    id: 'wh-promo-browser',
    title: 'Warehouse Transfer',
    targets: ['e1', 'android'],
  },
  initialCard: 'main',
  initialState: {},
  orchestrations: {},
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}

const cleanups: (() => void)[] = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  document.body.innerHTML = ''
  document.body.style.margin = ''
  localStorage.clear()
  await page.viewport(1280, 800)
})

function mountPromotionHost(options?: {
  readonly initialOpen?: boolean
  readonly environment?: string
}) {
  document.body.style.margin = '0'
  const host = document.createElement('div')
  Object.assign(host.style, { padding: '20px', boxSizing: 'border-box' })
  document.body.append(host)

  let open = options?.initialOpen ?? false
  const onClose = vi.fn()
  const invoke = vi.fn(async (orchestration: string) => {
    if (orchestration === 'E1STACKS_ORCH_GETSPEC') {
      return { text: '' }
    }
    return { jde__status: 'SUCCESS' }
  })
  const enterpriseOne: EnterpriseOne = {
    user: { userId: 'CNC_BROWSER', environment: options?.environment ?? 'JPY920' },
    client: { invoke },
  }

  function PromoHost(handle: Handle) {
    const rerender = () => requestRender(handle)
    return () => (
      <div>
        <button
          id="open-promo-trigger"
          type="button"
          mix={on('click', () => {
            open = true
            rerender()
          })}
        >
          Promote Stack
        </button>
        {open ? (
          <PromotionWizardModal
            spec={SAMPLE_SPEC}
            enterpriseOne={enterpriseOne}
            onClose={() => {
              open = false
              onClose()
              rerender()
            }}
          />
        ) : null}
      </div>
    )
  }

  const root = createRoot(host)
  root.render(<PromoHost />)
  root.flush()

  cleanups.push(() => {
    root.dispose()
    host.remove()
  })

  return { host, root, onClose, invoke }
}

describe('PromotionWizardModal layout, footer bounds, keyboard focus, and Escape in real Chromium', () => {
  it('fits <dialog> inside desktop (1280x800) and narrow (640x700) viewports with unclipped clickable footer actions even when expanded', async () => {
    await page.viewport(1280, 800)
    const mounted = mountPromotionHost({ initialOpen: true })
    await nextFrames(2)

    const dialog = mounted.host.querySelector<HTMLDialogElement>('dialog')!
    expect(dialog).not.toBeNull()
    expect(dialog.open).toBe(true)
    expect(dialog.matches(':modal')).toBe(true)

    const verifyDialogAndFooter = (label: string) => {
      const dialogRect = dialog.getBoundingClientRect()
      expectInsideViewport(dialogRect, `${label} dialog`)
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth + 1)

      for (const btnLabel of ['Close', 'Evaluate plan']) {
        const btn = findButton(dialog, btnLabel)
        const btnRect = btn.getBoundingClientRect()
        expectInsideViewport(btnRect, `${label} footer "${btnLabel}"`)
        expectInsideContainer(btnRect, dialogRect, `${label} footer "${btnLabel}"`)
        // Verify the button center is not obscured/clipped by another element.
        const hit = document.elementFromPoint(
          btnRect.left + btnRect.width / 2,
          btnRect.top + btnRect.height / 2,
        )
        expect(hit !== null && btn.contains(hit), `${label} "${btnLabel}" hit-testable`).toBe(true)
      }
    }

    verifyDialogAndFooter('desktop 1280x800 default')

    // Git handoff is an advanced section in the body, collapsed behind a chevron button until asked for.
    expect(dialog.querySelector('summary')).toBeNull()
    const gitToggle = findButton(dialog, 'Advanced: Git handoff')
    const gitSection = gitToggle.parentElement!
    expect(gitToggle.getAttribute('aria-expanded')).toBe('false')
    expect(gitToggle.querySelector('svg')!.checkVisibility()).toBe(true)
    expect(dialog.textContent).not.toContain('Copy Git JSON')
    expect(findButton(dialog, 'Close').parentElement!.contains(gitSection)).toBe(false)

    // Switch to narrow 640x700 viewport and expand tall content (PD signing + generated key + Git PR box).
    await page.viewport(640, 700)
    await nextFrames(2)
    verifyDialogAndFooter('narrow 640x700 default')

    await userEvent.click(findButton(dialog, 'PD (JPD920)'))
    await nextFrames(2)
    await userEvent.click(findButton(dialog, 'Generate signing key pair'))
    await nextFrames(2)
    await userEvent.click(gitToggle)
    await nextFrames(2)
    expect(findButton(dialog, 'Advanced: Git handoff').getAttribute('aria-expanded')).toBe('true')
    expect(findButton(gitSection, 'Copy Git JSON').checkVisibility()).toBe(true)
    await userEvent.click(findButton(dialog, 'Open pull request'))
    await nextFrames(2)

    // Even with tall scrolling body content at 640x700, dialog fits viewport, body avoids horizontal overflow, and footer buttons remain unclipped and clickable.
    const dialogRect = dialog.getBoundingClientRect()
    expectInsideViewport(dialogRect, 'narrow 640x700 expanded dialog')
    const scrollBodies = Array.from(dialog.querySelectorAll<HTMLElement>('div')).filter(
      (el) => getComputedStyle(el).overflowY === 'auto',
    )
    expect(scrollBodies.length).toBeGreaterThanOrEqual(1)
    for (const bodyEl of scrollBodies) {
      expect(bodyEl.scrollWidth).toBeLessThanOrEqual(bodyEl.clientWidth + 1)
    }
    for (const btnLabel of [
      'Copy Git JSON',
      'Hide pull request options',
      'Close',
      'Evaluate plan',
      'Promote to PD',
    ]) {
      const btn = findButton(dialog, btnLabel)
      // The Git actions now live in the scrolling body; the footer actions stay pinned.
      btn.scrollIntoView({ block: 'nearest' })
      const btnRect = btn.getBoundingClientRect()
      expectInsideViewport(btnRect, `narrow 640x700 expanded "${btnLabel}"`)
      expectInsideContainer(btnRect, dialogRect, `narrow 640x700 expanded "${btnLabel}"`)
      const hit = document.elementFromPoint(
        btnRect.left + btnRect.width / 2,
        btnRect.top + btnRect.height / 2,
      )
      expect(hit !== null && btn.contains(hit), `narrow expanded "${btnLabel}" hit-testable`).toBe(
        true,
      )
    }

    // Verify footer action button actually works via real pointer click at 640x700.
    await userEvent.click(findButton(dialog, 'Copy Git JSON'))
    await waitUntil(() => dialog.textContent?.includes('Canonical Git stack.json copied') === true)
    expect(dialog.textContent).toContain('Canonical Git stack.json copied')
  })

  it('keeps the Production rollback trigger quiet and reserves the solid danger button for the confirmation', async () => {
    await page.viewport(1280, 800)
    const mounted = mountPromotionHost({ initialOpen: true, environment: 'JPD920' })
    await nextFrames(2)
    const dialog = mounted.host.querySelector<HTMLDialogElement>('dialog')!
    await userEvent.click(findButton(dialog, 'PD (JPD920)'))
    await nextFrames(2)

    await userEvent.fill(
      dialog.querySelector<HTMLInputElement>('#promo-rollback-version')!,
      '1.0.0',
    )
    await userEvent.fill(
      dialog.querySelector<HTMLInputElement>('#promo-rollback-reason')!,
      'Regression',
    )
    await nextFrames(2)
    // The version field is wired to a real datalist and still took a typed, unlisted version.
    const versionInput = dialog.querySelector<HTMLInputElement>('#promo-rollback-version')!
    expect(versionInput.list).toBeInstanceOf(HTMLDataListElement)
    expect(versionInput.value).toBe('1.0.0')
    // The field holds its input in a chevron wrapper, so reach the grid from the field's label.
    const versionField = dialog.querySelector('label[for="promo-rollback-version"]')!.parentElement!
    expect(versionField.contains(versionInput)).toBe(true)
    expect(getComputedStyle(versionField.parentElement!).alignItems).toBe('start')
    // Before a review the trigger waits, and the hint beside it says what to do first.
    expect(findButton(dialog, 'Roll back PD').disabled).toBe(true)
    expect(findButton(dialog, 'Roll back PD').parentElement!.textContent).toContain(
      'Evaluate plan first to verify what is live',
    )
    await userEvent.click(findButton(dialog, 'Evaluate plan'))
    await waitUntil(() => !findButton(dialog, 'Roll back PD').disabled)
    // Park the pointer on a field so no footer button is compared in its hover colour.
    await userEvent.hover(versionInput)
    const trigger = findButton(dialog, 'Roll back PD')
    expect(trigger.disabled).toBe(false)
    expect(trigger.parentElement!.textContent).not.toContain(
      'Evaluate plan first to verify what is live',
    )
    const neutral = getComputedStyle(findButton(dialog, 'Close')).backgroundColor
    expect(getComputedStyle(trigger).backgroundColor).toBe(neutral)
    // The warning mark on the trigger is drawn in the danger colour, not the label colour.
    const mark = trigger.querySelector('svg')!
    expect(getComputedStyle(mark).fill).not.toBe(getComputedStyle(trigger).color)

    await userEvent.click(trigger)
    await nextFrames(2)
    const confirm = findButton(dialog, 'Confirm rollback')
    expect(getComputedStyle(confirm).backgroundColor).not.toBe(neutral)
    expectInsideViewport(confirm.getBoundingClientRect(), 'Confirm rollback')
  })

  it('keeps keyboard focus coherent across stage switching and dismisses cleanly on Escape restoring trigger focus', async () => {
    await page.viewport(1280, 800)
    const mounted = mountPromotionHost({ initialOpen: false })
    await nextFrames(2)

    const triggerBtn = mounted.host.querySelector<HTMLButtonElement>('#open-promo-trigger')!
    triggerBtn.focus()
    expect(document.activeElement).toBe(triggerBtn)

    await userEvent.click(triggerBtn)
    await nextFrames(2)

    const dialog = mounted.host.querySelector<HTMLDialogElement>('dialog')!
    expect(dialog).not.toBeNull()
    expect(dialog.contains(document.activeElement)).toBe(true)

    // Switch environment stages via keyboard activation on the stage buttons and verify focus stays coherent inside the stage switcher.
    const dvBtn = findButton(dialog, 'DV (JDV920)')
    const pyBtn = findButton(dialog, 'PY (JPY920)')
    const pdBtn = findButton(dialog, 'PD (JPD920)')

    expect(pyBtn.getAttribute('aria-pressed')).toBe('true')
    pdBtn.focus()
    expect(document.activeElement).toBe(pdBtn)
    await userEvent.keyboard('{Enter}')
    await nextFrames(2)

    expect(pdBtn.getAttribute('aria-pressed')).toBe('true')
    expect(document.activeElement).toBe(pdBtn)
    expect(dialog.textContent).toContain('Signing key (required for production)')

    dvBtn.focus()
    await userEvent.keyboard(' ')
    await nextFrames(2)
    expect(dvBtn.getAttribute('aria-pressed')).toBe('true')
    expect(document.activeElement).toBe(dvBtn)

    // Tab focus stays trapped inside the modal dialog across header, body, and footer.
    const closeBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close dialog"]')!
    closeBtn.focus()
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}')
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(triggerBtn)

    // Escape dismisses the modal cleanly, invokes onClose once, and restores focus to the triggering button.
    await userEvent.keyboard('{Escape}')
    await nextFrames(2)
    expect(mounted.host.querySelector('dialog')).toBeNull()
    expect(mounted.onClose).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(triggerBtn)
  })

  it('draws the suggestion chevron inside the field, clear of the typed value, and lets clicks reach the input', async () => {
    await page.viewport(1280, 800)
    const host = document.createElement('div')
    Object.assign(host.style, { width: '320px', padding: '20px' })
    document.body.append(host)
    const root = createRoot(host)
    cleanups.push(() => root.dispose())
    root.render(
      <SuggestField
        id="suggest-probe"
        label="Version to restore"
        value="1.0.0"
        options={['1.0.0', '2.0.0']}
        onChange={() => undefined}
      />,
    )
    root.flush()
    await nextFrames(2)

    const field = host.querySelector<HTMLInputElement>('#suggest-probe')!
    const chevron = host.querySelector('svg')!
    const box = field.getBoundingClientRect()
    const mark = chevron.getBoundingClientRect()
    expect(mark.width).toBeGreaterThan(0)
    expect(mark.left).toBeGreaterThan(box.left + box.width / 2)
    expect(mark.right).toBeLessThanOrEqual(box.right - 4)
    expect(Math.abs((mark.top + mark.bottom) / 2 - (box.top + box.bottom) / 2)).toBeLessThanOrEqual(
      1,
    )
    // Typed text stops before the chevron, and a click on the chevron lands on the input.
    expect(box.right - parseFloat(getComputedStyle(field).paddingRight)).toBeLessThanOrEqual(
      mark.left,
    )
    expect(document.elementFromPoint(mark.left + mark.width / 2, mark.top + mark.height / 2)).toBe(
      field,
    )
  })
})
