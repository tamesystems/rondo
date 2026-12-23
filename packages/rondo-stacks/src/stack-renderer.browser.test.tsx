import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import { StackRenderer, type StackRuntimeEnv, type StackSpec } from './index.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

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

function makeBrowserStackSpec(): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'browser-warehouse-orders',
      title: 'Warehouse Release Workbench',
    },
    orchestrations: {
      loadOrders: {
        name: 'ORCH_LOAD_ORDERS',
        label: 'Load Orders',
        mode: 'query',
        inputFormat: 'inputs',
      },
      releaseOrder: {
        name: 'ORCH_RELEASE_ORDER',
        label: 'Release Order',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmTitle: 'Release work order?',
        confirmMessage: 'Release order {{orderNo}} in branch {{branch}}?',
        confirmActionLabel: 'Release now',
        reconcileBinding: {
          bindingKey: 'checkOrderStatus',
          inputs: { Order_Number: { $state: 'orderNo' } },
        },
      },
      checkOrderStatus: {
        name: 'ORCH_CHECK_ORDER_STATUS',
        label: 'Check Order Status',
        mode: 'query',
        inputFormat: 'inputs',
      },
    },
    initialState: {
      branch: 'M30',
      orderNo: 'WO-1042',
      orders: [
        {
          DOCO: 'WO-1042',
          MCU: 'M30',
          LITM: '220-BIKE-FRAME',
          DESC: 'Touring Bike Frame Assembly',
          UORG: 24,
          STATUS: 'Open',
          LOCN: 'A-01-04',
        },
        {
          DOCO: 'WO-1043',
          MCU: 'M30',
          LITM: '230-BRAKE-KIT',
          DESC: 'Hydraulic Disc Brake Kit',
          UORG: 18,
          STATUS: 'Staged',
          LOCN: 'B-02-11',
        },
        {
          DOCO: 'WO-1044',
          MCU: 'M40',
          LITM: '240-WHEELSET',
          DESC: 'Alloy 700c Wheelset',
          UORG: 12,
          STATUS: 'Open',
          LOCN: 'C-04-02',
        },
      ],
      stagedOrders: [{ DOCO: 'WO-1043', MCU: 'M30', UORG: 18 }],
      historyOrders: [{ DOCO: 'WO-1001', MCU: 'M30', UORG: 10 }],
    },
    initialCard: 'workbench',
    cards: [
      {
        id: 'workbench',
        title: 'Release Workbench',
        description: 'Inspect open orders, switch views, and release work orders to JD Edwards.',
        blocks: [
          {
            kind: 'form',
            id: 'release-form',
            fields: [
              { id: 'fld-branch', kind: 'text', label: 'Branch / Plant', stateKey: 'branch' },
              { id: 'fld-order', kind: 'text', label: 'Order Number', stateKey: 'orderNo' },
            ],
            actions: [
              {
                id: 'btn-release',
                label: 'Release Order',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'releaseOrder',
                    confirm: true,
                    inputs: {
                      Branch_Plant: { $state: 'branch' },
                      Order_Number: { $state: 'orderNo' },
                    },
                  },
                ],
              },
            ],
          },
          {
            kind: 'tabs',
            id: 'order-views',
            tabs: [
              {
                key: 'open',
                label: 'Open Orders',
                countExpr: { $count: 'orders' },
                blocks: [
                  {
                    kind: 'table',
                    id: 'tbl-orders',
                    title: 'Open Work Orders',
                    rowsPath: 'orders',
                    columns: [
                      { key: 'DOCO', label: 'Order #' },
                      { key: 'MCU', label: 'Branch' },
                      { key: 'LITM', label: 'Item Number' },
                      { key: 'DESC', label: 'Description' },
                      { key: 'UORG', label: 'Quantity', format: 'number' },
                      { key: 'LOCN', label: 'Primary Location' },
                      { key: 'STATUS', label: 'Status' },
                    ],
                  },
                ],
              },
              {
                key: 'staged',
                label: 'Staged',
                countExpr: { $count: 'stagedOrders' },
                blocks: [
                  {
                    kind: 'banner',
                    id: 'ban-staged',
                    tone: 'info',
                    message: 'Staged work orders ready for floor dispatch.',
                  },
                ],
              },
              {
                key: 'history',
                label: 'History',
                countExpr: { $count: 'historyOrders' },
                blocks: [
                  {
                    kind: 'banner',
                    id: 'ban-history',
                    tone: 'success',
                    message: 'Completed work orders archived this shift.',
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        id: 'notes',
        title: 'Shift Notes',
        blocks: [
          {
            kind: 'banner',
            id: 'ban-notes',
            tone: 'info',
            message: 'Second card shift handoff instructions.',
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

function mountStack(options: {
  readonly spec?: StackSpec
  readonly viewport?: 'desktop' | 'handheld' | 'hmi'
  readonly runtimeEnv?: StackRuntimeEnv
  readonly enterpriseOne?: EnterpriseOne
}) {
  document.body.style.margin = '0'
  const host = document.createElement('div')
  Object.assign(host.style, {
    width: '100%',
    padding: '12px',
    boxSizing: 'border-box',
  })
  document.body.append(host)

  const { client } = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' }))
  const enterpriseOne: EnterpriseOne = options.enterpriseOne ?? {
    user: { userId: 'OP_BROWSER', environment: 'JDV920' },
    client,
  }
  const spec = options.spec ?? makeBrowserStackSpec()
  const runtimeEnv =
    options.runtimeEnv ?? createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })

  const root = createRoot(host)
  const render = (vp: 'desktop' | 'handheld' | 'hmi' | undefined = options.viewport) => {
    root.render(
      <StackRenderer
        effectMode="live"
        spec={spec}
        enterpriseOne={enterpriseOne}
        runtimeEnv={runtimeEnv}
        viewport={vp}
      />,
    )
    root.flush()
  }
  render(options.viewport)

  cleanups.push(() => {
    root.dispose()
    host.remove()
  })
  return { host, root, render }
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

describe('StackRenderer layout, tabs, confirmation dialog, and reconcile banner in real Chromium', () => {
  it('renders real Redwood card/table geometry across desktop (1280x800) and narrow Classic Page / handheld (480x800) without horizontal page overflow', async () => {
    await page.viewport(1280, 800)
    const mounted = mountStack({ viewport: 'desktop' })
    await nextFrames(3)

    // Real CSS @layer / container-type styles applied on the renderer root.
    const rendererRoot = mounted.host.querySelector<HTMLElement>('[data-e1-viewport="desktop"]')!
    expect(rendererRoot).not.toBeNull()
    expect(getComputedStyle(rendererRoot).containerType).toBe('inline-size')
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth + 1)

    // Desktop table headers, cells, and release action button have real non-zero rects inside viewport.
    const ths = Array.from(mounted.host.querySelectorAll<HTMLElement>('table thead th'))
    const tds = Array.from(mounted.host.querySelectorAll<HTMLElement>('table tbody td'))
    expect(ths.length).toBeGreaterThanOrEqual(7)
    expect(tds.length).toBeGreaterThanOrEqual(21)
    for (const cell of [...ths, ...tds.slice(0, 7)]) {
      const rect = cell.getBoundingClientRect()
      expect(rect.width).toBeGreaterThan(20)
      expect(rect.height).toBeGreaterThan(16)
    }
    const releaseBtn = findButton(mounted.host, 'Release Order')
    expectInsideViewport(releaseBtn.getBoundingClientRect(), 'desktop release button')

    // Narrow Classic Page iframe (480x800) in desktop mode: table scrolls inside its region without overflowing page.
    await page.viewport(480, 800)
    await nextFrames(3)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth + 1)
    expectInsideViewport(releaseBtn.getBoundingClientRect(), 'narrow desktop release button')
    const scrollRegion = mounted.host.querySelector<HTMLElement>('[role="region"]')!
    expect(scrollRegion).not.toBeNull()
    expect(scrollRegion.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth + 1)

    // Handheld viewport (480x800): switches table to stacked cards with non-zero rects and zero page overflow.
    mounted.render('handheld')
    await nextFrames(3)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth + 1)
    expect(mounted.host.querySelector('[data-e1-viewport="handheld"]')).not.toBeNull()
    expect(mounted.host.textContent).toContain('WO-1042')
    expectInsideViewport(
      findButton(mounted.host, 'Release Order').getBoundingClientRect(),
      'handheld release button',
    )
  })

  it('switches in-card tabs with ArrowRight/ArrowLeft keys and preserves coherent tab focus', async () => {
    await page.viewport(1280, 800)
    const mounted = mountStack({ viewport: 'desktop' })
    await nextFrames(2)

    const tabsBlock = mounted.host.querySelector<HTMLElement>('[data-tabs-block="order-views"]')!
    expect(tabsBlock).not.toBeNull()

    const getTabs = () => Array.from(tabsBlock.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    const tabs = getTabs()
    expect(tabs).toHaveLength(3)
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true')
    expect(tabs[0]!.tabIndex).toBe(0)
    expect(tabs[1]!.tabIndex).toBe(-1)
    expect(tabs[2]!.tabIndex).toBe(-1)
    expect(tabsBlock.querySelector('[role="tabpanel"]')?.textContent).toContain('WO-1042')

    tabs[0]!.focus()
    expect(document.activeElement).toBe(tabs[0])

    // ArrowRight moves selection & focus to Staged tab and updates tabpanel.
    await userEvent.keyboard('{ArrowRight}')
    await nextFrames(2)
    expect(getTabs()[1]!.getAttribute('aria-selected')).toBe('true')
    expect(getTabs()[1]!.tabIndex).toBe(0)
    expect(getTabs()[0]!.tabIndex).toBe(-1)
    expect(document.activeElement).toBe(getTabs()[1])
    expect(tabsBlock.querySelector('[role="tabpanel"]')?.textContent).toContain(
      'Staged work orders ready for floor dispatch.',
    )

    // ArrowRight again moves to History tab.
    await userEvent.keyboard('{ArrowRight}')
    await nextFrames(2)
    expect(getTabs()[2]!.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(getTabs()[2])
    expect(tabsBlock.querySelector('[role="tabpanel"]')?.textContent).toContain(
      'Completed work orders archived this shift.',
    )

    // ArrowLeft returns to Staged, then Open Orders, keeping focus on the active tab button.
    await userEvent.keyboard('{ArrowLeft}')
    await nextFrames(2)
    expect(getTabs()[1]!.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(getTabs()[1])

    await userEvent.keyboard('{ArrowLeft}')
    await nextFrames(2)
    expect(getTabs()[0]!.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(getTabs()[0])
    expect(tabsBlock.querySelector('[role="tabpanel"]')?.textContent).toContain('WO-1042')
  })

  it('opens mutation confirmation <dialog>.showModal() inside viewport bounds, traps Tab focus, and restores trigger focus on Escape', async () => {
    await page.viewport(1280, 800)
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const mounted = mountStack({
      viewport: 'desktop',
      enterpriseOne: {
        user: { userId: 'OP_CONFIRM', environment: 'JDV920' },
        client: { invoke },
      },
    })
    await nextFrames(2)

    const releaseBtn = findButton(mounted.host, 'Release Order')
    releaseBtn.focus()
    expect(document.activeElement).toBe(releaseBtn)

    await userEvent.click(releaseBtn)
    await nextFrames(2)

    const dialog = mounted.host.querySelector<HTMLDialogElement>('dialog')!
    expect(dialog).not.toBeNull()
    expect(dialog.open).toBe(true)
    expect(dialog.matches(':modal')).toBe(true)
    expect(dialog.textContent).toContain('Release work order?')
    expect(dialog.textContent).toContain('Release order WO-1042 in branch M30?')

    // Real viewport bounds at desktop 1280x800 and narrow 480x800.
    expectInsideViewport(dialog.getBoundingClientRect(), 'confirm dialog desktop')
    const cancelBtn = findButton(dialog, 'Cancel')
    const confirmBtn = findButton(dialog, 'Release now')
    expectInsideViewport(cancelBtn.getBoundingClientRect(), 'confirm cancel button desktop')
    expectInsideViewport(confirmBtn.getBoundingClientRect(), 'confirm submit button desktop')

    await page.viewport(480, 800)
    await nextFrames(2)
    expectInsideViewport(dialog.getBoundingClientRect(), 'confirm dialog narrow')
    expectInsideViewport(cancelBtn.getBoundingClientRect(), 'confirm cancel button narrow')
    expectInsideViewport(confirmBtn.getBoundingClientRect(), 'confirm submit button narrow')
    await page.viewport(1280, 800)
    await nextFrames(2)

    // Tab focus trap inside <dialog>: cycling Tab and Shift+Tab stays inside the modal dialog and never escapes to outside controls.
    expect(dialog.contains(document.activeElement)).toBe(true)
    const closeBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close dialog"]')!
    expect(closeBtn).not.toBeNull()

    closeBtn.focus()
    await userEvent.keyboard('{Tab}')
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(cancelBtn)

    await userEvent.keyboard('{Tab}')
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(confirmBtn)

    await userEvent.keyboard('{Tab}')
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(closeBtn)

    await userEvent.keyboard('{Shift>}{Tab}{/Shift}')
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(confirmBtn)

    // Escape closes the dialog without invoking the mutation and restores focus to the triggering action button.
    await userEvent.keyboard('{Escape}')
    await nextFrames(2)
    expect(mounted.host.querySelector('dialog')).toBeNull()
    expect(invoke).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(releaseBtn)
  })

  it('renders pending-reconcile banner visibly across viewports with full keyboard action reachability', async () => {
    await page.viewport(1280, 800)
    const invoke = vi.fn(async (name: string) => {
      if (name === 'ORCH_RELEASE_ORDER') {
        throw new OutcomeUnknownError('504 Gateway Timeout')
      }
      return { status: 'Inconclusive' }
    })

    const mounted = mountStack({
      viewport: 'desktop',
      enterpriseOne: {
        user: { userId: 'OP_RECONCILE', environment: 'JDV920' },
        client: { invoke },
      },
    })
    await nextFrames(2)

    // Trigger release -> confirm -> OutcomeUnknownError surfaces the pending-reconcile banner.
    const releaseBtn = findButton(mounted.host, 'Release Order')
    await userEvent.click(releaseBtn)
    await nextFrames(2)
    const confirmBtn = findButton(mounted.host.querySelector('dialog')!, 'Release now')
    await userEvent.click(confirmBtn)

    await waitUntil(
      () =>
        mounted.host.querySelector('section[aria-label="Reconcile unconfirmed update"]') !== null,
    )
    await nextFrames(2)

    const bannerSection = mounted.host.querySelector<HTMLElement>(
      'section[aria-label="Reconcile unconfirmed update"]',
    )!
    expect(bannerSection).not.toBeNull()
    expectInsideViewport(bannerSection.getBoundingClientRect(), 'reconcile banner desktop')
    expect(bannerSection.textContent).toContain('504 Gateway Timeout')

    // Check narrow 480x800 viewport: banner and all action controls stay inside viewport with no horizontal page overflow.
    await page.viewport(480, 800)
    await nextFrames(2)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth + 1)
    expectInsideViewport(bannerSection.getBoundingClientRect(), 'reconcile banner narrow')

    const checkbox = bannerSection.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    const checkBtn = findButton(bannerSection, 'Check JD Edwards')
    const confirmedBtn = findButton(bannerSection, 'Confirmed in JD Edwards — continue')
    const absentBtn = findButton(bannerSection, 'Verified absent in JD Edwards — unlock form')
    const copyBtn = findButton(bannerSection, 'Copy support bundle')

    expectInsideViewport(checkbox.getBoundingClientRect(), 'reconcile checkbox narrow')
    expectInsideViewport(checkBtn.getBoundingClientRect(), 'reconcile check button narrow')
    expectInsideViewport(confirmedBtn.getBoundingClientRect(), 'reconcile confirmed button narrow')
    expectInsideViewport(absentBtn.getBoundingClientRect(), 'reconcile absent button narrow')
    expectInsideViewport(copyBtn.getBoundingClientRect(), 'reconcile copy button narrow')

    // Before attestation, verdict buttons are disabled; keyboard Tab navigates checkbox -> Check JD Edwards -> Copy support bundle.
    expect(confirmedBtn.disabled).toBe(true)
    expect(absentBtn.disabled).toBe(true)

    checkbox.focus()
    expect(document.activeElement).toBe(checkbox)
    await userEvent.keyboard('{Tab}')
    expect(document.activeElement).toBe(checkBtn)
    await userEvent.keyboard('{Tab}')
    expect(document.activeElement).toBe(copyBtn)

    // Activate attestation checkbox with Space via keyboard -> verdict buttons unlock and become keyboard-reachable.
    checkbox.focus()
    await userEvent.keyboard(' ')
    await nextFrames(2)
    expect(checkbox.checked).toBe(true)
    expect(confirmedBtn.disabled).toBe(false)
    expect(absentBtn.disabled).toBe(false)

    await userEvent.keyboard('{Tab}')
    expect(document.activeElement).toBe(checkBtn)
    await userEvent.keyboard('{Tab}')
    expect(document.activeElement).toBe(confirmedBtn)
    await userEvent.keyboard('{Tab}')
    expect(document.activeElement).toBe(absentBtn)

    // Press Enter on "Verified absent in JD Edwards — unlock form" -> clears pending reconcile banner.
    await userEvent.keyboard('{Enter}')
    await waitUntil(
      () =>
        mounted.host.querySelector('section[aria-label="Reconcile unconfirmed update"]') === null,
    )
    expect(
      mounted.host.querySelector('section[aria-label="Reconcile unconfirmed update"]'),
    ).toBeNull()
  })
})
