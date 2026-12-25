import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import { JdeConfigurationError } from '@tamesystems/jde-wire'
import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { browseResponse, createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { Button, PageShell, StatusBadge, color, type ThemeMode } from '@tamesystems/rondo-ui'

import {
  HELD_ORDERS_STACK,
  LINE_STAGING_STACK,
  LOT_TRANSFER_STACK,
  StackRenderer,
  type StackBlock,
  type StackRuntimeEnv,
  type StackSpec,
} from './index.ts'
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
  readonly onConnectAis?: () => void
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
        onConnectAis={options.onConnectAis}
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
    const absentBtn = findButton(bannerSection, 'Not posted in JD Edwards — allow retry')
    const copyBtn = findButton(bannerSection, 'Copy details for support')

    expectInsideViewport(checkbox.getBoundingClientRect(), 'reconcile checkbox narrow')
    expectInsideViewport(checkBtn.getBoundingClientRect(), 'reconcile check button narrow')
    expectInsideViewport(confirmedBtn.getBoundingClientRect(), 'reconcile confirmed button narrow')
    expectInsideViewport(absentBtn.getBoundingClientRect(), 'reconcile absent button narrow')
    expectInsideViewport(copyBtn.getBoundingClientRect(), 'reconcile copy button narrow')

    // Before attestation, verdict buttons are disabled; keyboard Tab navigates checkbox -> Check JD Edwards -> Copy details for support.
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

    // Press Enter on "Not posted in JD Edwards — allow retry" -> clears pending reconcile banner.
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

const RELEASE_INPUTS = {
  Branch_Plant: { $state: 'branch' },
  Order_Number: { $state: 'orderNo' },
} as const

/** Wave UI-3b fixture: the workbench plus a read button, a drawer card with its own write form, and a metric strip. */
function makeUi3bStackSpec(): StackSpec {
  const base = makeBrowserStackSpec()
  const [workbench, notes] = base.cards
  const releaseForm = workbench!.blocks[0] as Extract<StackBlock, { kind: 'form' }>
  const metrics: StackBlock = {
    kind: 'metrics',
    id: 'order-metrics',
    items: [
      { id: 'm-open', label: 'Open orders', rowsPath: 'orders', aggregate: 'count' },
      { id: 'm-staged', label: 'Staged orders', rowsPath: 'stagedOrders', aggregate: 'count' },
    ],
  }
  return {
    ...base,
    cards: [
      {
        ...workbench!,
        blocks: [
          {
            ...releaseForm,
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
                    inputs: { ...RELEASE_INPUTS, Reason_Code: { $state: 'branch' } },
                  },
                ],
              },
              {
                id: 'btn-reload',
                label: 'Reload Orders',
                actions: [{ type: 'callOrchestration', binding: 'loadOrders', inputs: {} }],
              },
              {
                id: 'btn-detail',
                label: 'Open detail',
                actions: [{ type: 'navigate', cardId: 'order-detail', presentation: 'drawer' }],
              },
            ],
          },
          metrics,
          {
            kind: 'table',
            id: 'tbl-order-actions',
            title: 'Order Actions',
            rowsPath: 'orders',
            columns: [
              { key: 'DOCO', label: 'Order #' },
              { key: 'STATUS', label: 'Status' },
            ],
            rowActionLabel: 'Inspect',
            rowActions: [{ type: 'navigate', cardId: 'order-detail', presentation: 'drawer' }],
          },
          ...workbench!.blocks.slice(1),
        ],
      },
      notes!,
      {
        id: 'order-detail',
        title: 'Order Detail',
        blocks: [
          {
            kind: 'form',
            id: 'detail-form',
            fields: [
              { id: 'fld-detail-order', kind: 'text', label: 'Order Number', stateKey: 'orderNo' },
            ],
            actions: [
              {
                id: 'btn-detail-release',
                label: 'Release from detail',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'releaseOrder',
                    confirm: true,
                    inputs: {
                      ...RELEASE_INPUTS,
                      Reason_Code: { $state: 'orderNo' },
                      Source: 'DETAIL',
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

const RECONCILE_SECTION = 'section[aria-label="Reconcile unconfirmed update"]'

function reconcileSection(host: HTMLElement): HTMLElement | null {
  return host.querySelector<HTMLElement>(RECONCILE_SECTION)
}

/** Computed paint of a reference rondo-ui `Button` per variant, so tests compare real CSS rather than class names. */
function mountVariantReferences(): Record<'primary' | 'secondary' | 'danger', string> {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  root.render(
    <>
      <Button size="sm" variant="primary">
        ref-primary
      </Button>
      <Button size="sm" variant="secondary">
        ref-secondary
      </Button>
      <Button size="sm" variant="danger">
        ref-danger
      </Button>
    </>,
  )
  root.flush()
  cleanups.push(() => {
    root.dispose()
    host.remove()
  })
  return {
    primary: paintOf(findButton(host, 'ref-primary')),
    secondary: paintOf(findButton(host, 'ref-secondary')),
    danger: paintOf(findButton(host, 'ref-danger')),
  }
}

function paintOf(el: HTMLElement): string {
  const style = getComputedStyle(el)
  return `${style.backgroundColor} | ${style.color}`
}

async function releaseUntilReconcile(
  host: HTMLElement,
  triggerLabel: string,
): Promise<HTMLElement> {
  await userEvent.click(findButton(host, triggerLabel))
  await nextFrames(2)
  await userEvent.click(findButton(host.querySelector('dialog')!, 'Release now'))
  await waitUntil(() => reconcileSection(host) !== null)
  await nextFrames(2)
  const section = reconcileSection(host)
  if (section === null) {
    throw new Error('Reconcile banner did not appear')
  }
  return section
}

describe('Wave UI-3b: reconcile visibility, confirm facts, and density in real Chromium', () => {
  it('hides an open detail drawer and visibly locks write-form submit buttons while a reconcile is pending', async () => {
    await page.viewport(1280, 800)
    const invoke = vi.fn(async (name: string) => {
      if (name === 'ORCH_RELEASE_ORDER') {
        throw new OutcomeUnknownError('504 Gateway Timeout')
      }
      return { jde__status: 'SUCCESS' }
    })
    const mounted = mountStack({
      spec: makeUi3bStackSpec(),
      viewport: 'desktop',
      enterpriseOne: { user: { userId: 'OP_DRAWER', environment: 'JDV920' }, client: { invoke } },
    })
    await nextFrames(2)
    const drawer = () =>
      mounted.host.querySelector<HTMLElement>('[role="dialog"][aria-label="Order Detail"]')

    await userEvent.click(findButton(mounted.host, 'Open detail'))
    await nextFrames(2)
    expect(drawer()).not.toBeNull()

    const banner = await releaseUntilReconcile(mounted.host, 'Release from detail')

    expect(banner.textContent).toContain(
      'Order Number: WO-1042, Reason code: WO-1042, Source: DETAIL',
    )

    // The drawer is suppressed, so the point at the centre of the banner hits the banner itself.
    expect(drawer()).toBeNull()
    const rect = banner.getBoundingClientRect()
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    expect(banner.contains(hit)).toBe(true)

    // The write form's submit is disabled and painted disabled; the read-only action stays usable.
    const releaseBtn = findButton(mounted.host, 'Release Order')
    expect(releaseBtn.disabled).toBe(true)
    expect(Number(getComputedStyle(releaseBtn).opacity)).toBeLessThan(1)
    expect(findButton(mounted.host, 'Reload Orders').disabled).toBe(false)

    // Resolving the reconcile unlocks the form and brings the drawer back.
    await userEvent.click(banner.querySelector<HTMLInputElement>('input[type="checkbox"]')!)
    await nextFrames(2)
    await userEvent.click(findButton(banner, 'Not posted in JD Edwards — allow retry'))
    await waitUntil(() => reconcileSection(mounted.host) === null)
    await nextFrames(2)
    expect(reconcileSection(mounted.host)).toBeNull()
    expect(drawer()).not.toBeNull()
    expect(findButton(mounted.host, 'Release Order').disabled).toBe(false)
  })

  it('reconcile banner says "Check EnterpriseOne" once, shows field labels, and keeps one primary button', async () => {
    await page.viewport(1280, 800)
    const invoke = vi.fn(async (name: string) =>
      name === 'ORCH_RELEASE_ORDER' ? {} : { status: 'Inconclusive' },
    )
    const mounted = mountStack({
      spec: makeUi3bStackSpec(),
      viewport: 'desktop',
      enterpriseOne: { user: { userId: 'OP_COPY', environment: 'JDV920' }, client: { invoke } },
    })
    await nextFrames(2)
    const banner = await releaseUntilReconcile(mounted.host, 'Release Order')
    const text = banner.textContent ?? ''

    expect(text.split('Check EnterpriseOne')).toHaveLength(2)
    expect(text).toContain('Branch / Plant: M30')
    expect(text).toContain('Order Number: WO-1042')
    expect(text).not.toContain('Branch_Plant')
    expect(text).not.toContain('Order_Number')
    // An input with no single form field behind it (bound to two different fields here) keeps its key, made readable.
    expect(text).toContain('Reason code: M30')
    expect(text).not.toContain('Reason_Code')

    // Unticked attestation: verdict buttons are locked and the hint says how to unlock them.
    const checkbox = banner.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    const checkBtn = findButton(banner, 'Check JD Edwards')
    const confirmedBtn = findButton(banner, 'Confirmed in JD Edwards — continue')
    const absentBtn = findButton(banner, 'Not posted in JD Edwards — allow retry')
    expect(absentBtn.disabled).toBe(true)
    expect(text).toContain('Tick the box above to enable confirmation buttons')

    await userEvent.click(checkbox)
    await nextFrames(2)
    expect(banner.textContent).not.toContain('Tick the box above to enable')
    expect(absentBtn.disabled).toBe(false)

    const paint = mountVariantReferences()
    await userEvent.hover(checkbox)
    expect(new Set(Object.values(paint)).size).toBe(3)
    expect(paintOf(checkBtn)).toBe(paint.primary)
    expect(paintOf(confirmedBtn)).toBe(paint.secondary)
    expect(paintOf(absentBtn)).toBe(paint.danger)

    // An inconclusive live check leaves "Check JD Edwards" as the only primary button.
    await userEvent.click(checkBtn)
    await waitUntil(() => !findButton(banner, 'Check JD Edwards').disabled)
    await userEvent.hover(checkbox)
    await nextFrames(2)
    expect(paintOf(findButton(banner, 'Check JD Edwards'))).toBe(paint.primary)
    expect(paintOf(findButton(banner, 'Confirmed in JD Edwards — continue'))).toBe(paint.secondary)
  })

  it('confirmation dialog shows environment, user and role above the message and a write icon on confirm', async () => {
    await page.viewport(1280, 800)
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const mounted = mountStack({
      viewport: 'desktop',
      enterpriseOne: {
        user: { userId: 'OP_CONFIRM', environment: 'JPD920', role: 'WHSE_LEAD' },
        client: { invoke },
      },
    })
    await nextFrames(2)
    await userEvent.click(findButton(mounted.host, 'Release Order'))
    await nextFrames(2)

    const dialog = mounted.host.querySelector<HTMLDialogElement>('dialog')!
    const facts = dialog.querySelector<HTMLElement>(
      '[role="group"][aria-label="Target environment and user"]',
    )
    expect(facts).not.toBeNull()
    expect(facts!.textContent).toBe('EnvironmentJPD920UserOP_CONFIRMRoleWHSE_LEAD')

    const message = Array.from(dialog.querySelectorAll('p')).find((p) =>
      p.textContent?.includes('Release order WO-1042 in branch M30?'),
    )!
    expect(message).not.toBeUndefined()
    expect(facts!.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(facts!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      message.getBoundingClientRect().top,
    )
    expectInsideViewport(facts!.getBoundingClientRect(), 'confirm facts')

    expect(findButton(dialog, 'Release now').querySelector('svg')).not.toBeNull()
    expect(findButton(dialog, 'Cancel').querySelector('svg')).toBeNull()
  })

  it('caps metric tiles at 240px in an inline strip and keeps desktop table rows near 36px', async () => {
    await page.viewport(1280, 800)
    const mounted = mountStack({ spec: makeUi3bStackSpec(), viewport: 'desktop' })
    await nextFrames(3)

    const tiles = ['Open orders', 'Staged orders'].map((label) => {
      const labelEl = Array.from(mounted.host.querySelectorAll('span')).find(
        (el) => el.textContent === label,
      )!
      return labelEl.parentElement!.parentElement!.getBoundingClientRect()
    })
    for (const tile of tiles) {
      expect(tile.width).toBeGreaterThanOrEqual(120)
      expect(tile.width).toBeLessThanOrEqual(240)
    }
    expect(tiles[1]!.top).toBe(tiles[0]!.top)
    expect(tiles[1]!.left).toBeGreaterThanOrEqual(tiles[0]!.right)

    // Plain rows and rows carrying an "Inspect" row button share the same ~36px rhythm.
    const rows = Array.from(mounted.host.querySelectorAll<HTMLElement>('table tbody tr'))
    expect(rows).toHaveLength(6)
    expect(rows.filter((row) => row.querySelector('button') !== null)).toHaveLength(3)
    for (const row of rows) {
      const height = row.getBoundingClientRect().height
      expect(height).toBeGreaterThanOrEqual(35)
      expect(height).toBeLessThanOrEqual(37)
    }
  })
})

/** Wave R2-3a fixture: UI-3b plus a third metric, a select-backed input and handheld row buttons. */
function makeR2StackSpec(): StackSpec {
  const base = makeUi3bStackSpec()
  const [workbench, notes, detail] = base.cards
  const blocks = workbench!.blocks.map((block): StackBlock => {
    if (block.kind === 'metrics') {
      return {
        ...block,
        items: [
          ...block.items,
          {
            id: 'm-history',
            label: 'History orders',
            rowsPath: 'historyOrders',
            aggregate: 'count',
          },
        ],
      }
    }
    if (block.kind === 'table' && block.id === 'tbl-order-actions') {
      return {
        ...block,
        columns: [
          { key: 'DOCO', label: 'Order #' },
          { key: 'STATUS', label: 'Status', toneMap: { Open: 'info' } },
          { key: 'UORG', label: 'Quantity', format: 'number' },
          { key: 'DESC', label: 'Description' },
          { key: 'LOCN', label: 'Primary Location' },
        ],
        rowButtons: [
          {
            id: 'rb-reload',
            label: 'Reload this order from JD Edwards',
            actions: [{ type: 'callOrchestration', binding: 'loadOrders', inputs: {} }],
          },
        ],
      }
    }
    if (block.kind === 'form') {
      return {
        ...block,
        fields: [
          ...block.fields,
          {
            id: 'fld-priority',
            kind: 'select',
            label: 'Priority',
            stateKey: 'priority',
            options: [
              { value: 'H', label: 'High — expedite' },
              { value: 'N', label: 'Normal' },
            ],
          },
        ],
        actions: block.actions.map((button) =>
          button.id === 'btn-release'
            ? {
                ...button,
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'releaseOrder',
                    confirm: true,
                    inputs: {
                      ...RELEASE_INPUTS,
                      Priority_Code: { $state: 'priority' },
                      Reason_Code: { $state: 'branch' },
                    },
                  },
                ],
              }
            : button,
        ),
      }
    }
    return block
  })
  return {
    ...base,
    initialState: {
      ...base.initialState,
      priority: 'H',
      orders: [
        {
          DOCO: 'WO-1042-REWORK-SUBASSEMBLY-LINE-4',
          MCU: 'M30',
          DESC: 'Touring Bike Frame Assembly with reinforced head tube',
          UORG: 1234567,
          STATUS: 'Awaiting-supervisor-release-approval',
          LOCN: 'A-01-04-MEZZANINE-OVERFLOW-RACK-WEST-SIDE-LEVEL-3-BIN-17',
        },
        ...(base.initialState.orders as readonly Record<string, unknown>[]).slice(1),
      ],
    },
    cards: [
      {
        ...workbench!,
        description: 'Inspect open orders, switch views, and release work orders to JD Edwards.',
        blocks,
      },
      notes!,
      detail!,
    ],
  }
}

const TOUCH_TARGET_PX = 44

function overflowingElements(root: HTMLElement): string[] {
  const limit = root.getBoundingClientRect().right + 1
  return Array.from(root.querySelectorAll<HTMLElement>('*'))
    .filter(
      (el) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().right > limit,
    )
    .map((el) => `${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 40)}"`)
}

function expectNoHorizontalOverflow(root: HTMLElement, label: string): void {
  expect(overflowingElements(root), `${label} elements past the right edge`).toEqual([])
  expect(root.scrollWidth, `${label} scrollWidth`).toBeLessThanOrEqual(root.clientWidth)
  expect(document.documentElement.scrollWidth, `${label} page`).toBeLessThanOrEqual(
    window.innerWidth,
  )
}

function metricTileRects(host: HTMLElement, labels: readonly string[]): DOMRect[] {
  return labels.map((label) => {
    const labelEl = Array.from(host.querySelectorAll('span')).find(
      (el) => el.textContent === label,
    )!
    return labelEl.parentElement!.parentElement!.getBoundingClientRect()
  })
}

const R2_METRIC_LABELS = ['Open orders', 'Staged orders', 'History orders'] as const

describe('Wave R2-3a: 390px handheld layout, recovery clarity and drawer footer in real Chromium', () => {
  it('keeps a 390px handheld StackRenderer free of horizontal overflow with 44px touch targets', async () => {
    await page.viewport(390, 800)
    const invoke = vi.fn(async (name: string) => {
      if (name === 'ORCH_RELEASE_ORDER') {
        throw new OutcomeUnknownError('504 Gateway Timeout')
      }
      if (name === 'ORCH_LOAD_ORDERS') {
        throw new JdeConfigurationError(
          'ORCH_LOAD_ORDERS_FOR_BRANCH_PLANT_M30_WITH_OPEN_STATUS_FILTER is not available in JDV920',
          { domainCode: 'ais_data_service_unavailable' },
        )
      }
      return { status: 'Inconclusive' }
    })
    const mounted = mountStack({
      spec: makeR2StackSpec(),
      viewport: 'handheld',
      enterpriseOne: { user: { userId: 'OP_HANDHELD', environment: 'JDV920' }, client: { invoke } },
      onConnectAis: () => undefined,
    })
    await nextFrames(3)
    const root = mounted.host.querySelector<HTMLElement>('[data-e1-viewport="handheld"]')!
    expect(root.clientWidth).toBe(390 - 24)
    expectNoHorizontalOverflow(root, 'handheld idle')

    // Every interactive control is a 44px touch target.
    const controls = Array.from(
      root.querySelectorAll<HTMLElement>('button, select, input:not([type="checkbox"])'),
    )
    expect(controls.length).toBeGreaterThan(10)
    const tooShort = controls
      .filter((control) => control.getBoundingClientRect().height < TOUCH_TARGET_PX)
      .map((control) => {
        const name = control.textContent?.trim() || control.getAttribute('aria-label') || control.id
        return `${name} (${control.getBoundingClientRect().height}px)`
      })
    expect(tooShort, 'controls under 44px').toEqual([])

    // Handheld row cards stack their action buttons at the full card width.
    const inspect = findButton(root, 'Inspect')
    const rowReload = findButton(root, 'Reload this order from JD Edwards')
    const cardEl = inspect.parentElement!.parentElement!
    const cardInner =
      cardEl.clientWidth -
      parseFloat(getComputedStyle(cardEl).paddingLeft) -
      parseFloat(getComputedStyle(cardEl).paddingRight)
    expect(inspect.getBoundingClientRect().width).toBeCloseTo(cardInner, 0)
    expect(rowReload.getBoundingClientRect().width).toBeCloseTo(cardInner, 0)
    expect(rowReload.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      inspect.getBoundingClientRect().bottom,
    )

    // Metric tiles sit two to a row at equal widths; the third wraps under the first.
    const tiles = metricTileRects(mounted.host, R2_METRIC_LABELS)
    expect(tiles[1]!.top).toBe(tiles[0]!.top)
    expect(tiles[1]!.width).toBeCloseTo(tiles[0]!.width, 0)
    expect(tiles[0]!.width + tiles[1]!.width + 8).toBeCloseTo(root.clientWidth, 0)
    expect(tiles[2]!.top).toBeGreaterThanOrEqual(tiles[0]!.bottom)
    expect(tiles[2]!.left).toBe(tiles[0]!.left)

    // A failed read raises a notice whose support row stays inside the card.
    await userEvent.click(findButton(root, 'Reload Orders'))
    await waitUntil(() => root.textContent?.includes('is not available in JDV920') === true)
    await nextFrames(2)
    for (const label of ['Connect AIS', 'Copy details for support', 'Dismiss']) {
      expectInsideViewport(findButton(root, label).getBoundingClientRect(), `notice ${label}`)
    }
    expectNoHorizontalOverflow(root, 'handheld notice')

    // So does the reconcile banner after an unconfirmed write.
    await releaseUntilReconcile(mounted.host, 'Release Order')
    expectNoHorizontalOverflow(root, 'handheld reconcile')

    // The same content still fits the narrowest supported handheld.
    await page.viewport(320, 800)
    await nextFrames(3)
    expect(root.clientWidth).toBe(320 - 24)
    expectNoHorizontalOverflow(root, 'handheld 320px')
  })

  it('keeps the desktop metric cap: three tiles of at most 240px share one row from 420px up', async () => {
    await page.viewport(420, 800)
    const mounted = mountStack({ spec: makeR2StackSpec(), viewport: 'desktop' })
    await nextFrames(3)
    const tiles = metricTileRects(mounted.host, R2_METRIC_LABELS)
    for (const tile of tiles) {
      expect(tile.width).toBeGreaterThanOrEqual(120)
      expect(tile.width).toBeLessThanOrEqual(240)
      expect(tile.top).toBe(tiles[0]!.top)
    }
    // Desktop controls keep desktop density.
    expect(findButton(mounted.host, 'Reload Orders').getBoundingClientRect().height).toBeLessThan(
      TOUCH_TARGET_PX,
    )
  })

  it('reconcile banner reads plainly: one sentence, readable inputs, the hint under its checkbox and a retry outlined only once unlocked', async () => {
    await page.viewport(1280, 800)
    const invoke = vi.fn(async (name: string) =>
      name === 'ORCH_RELEASE_ORDER' ? {} : { status: 'Inconclusive' },
    )
    const mounted = mountStack({
      spec: makeR2StackSpec(),
      viewport: 'desktop',
      enterpriseOne: { user: { userId: 'OP_COPY', environment: 'JDV920' }, client: { invoke } },
    })
    await nextFrames(2)
    const banner = await releaseUntilReconcile(mounted.host, 'Release Order')
    const text = banner.textContent ?? ''

    // One sentence from the classifier, then the inputs, then the single "Check EnterpriseOne" instruction.
    // A select-backed input shows its option label; an input with no single field shows a readable key.
    expect(text).toContain(
      'JD Edwards replied without confirming the update (Branch / Plant: M30, Order Number: WO-1042, Priority: High — expedite, Reason code: M30). Check EnterpriseOne to confirm whether this update completed before sending another.',
    )
    expect(text).not.toContain('explicit confirmation evidence')
    expect(text.split('Check EnterpriseOne')).toHaveLength(2)

    // The unlock hint sits under the checkbox it refers to, not in the button row.
    const checkbox = banner.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    const attestRow = checkbox.closest('label')!.parentElement!
    const hint = Array.from(attestRow.querySelectorAll('span')).find(
      (el) => el.textContent === 'Tick the box above to enable confirmation buttons',
    )!
    expect(hint).not.toBeUndefined()
    expect(hint.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      checkbox.getBoundingClientRect().bottom,
    )
    const retryBtn = findButton(banner, 'Not posted in JD Edwards — allow retry')
    expect(retryBtn.parentElement!.parentElement!.textContent).not.toContain('Tick the box above')
    expect(text).not.toContain('Verified absent')
    expect(text).not.toContain('unlock form')

    // Wrapping support must not shrink the buttons: they keep the height of any small button.
    const reference = mountVariantReferences()
    expect(reference.danger).not.toBe('')
    const smallHeight = findButton(document.body, 'ref-danger').getBoundingClientRect().height
    expect(smallHeight).toBeGreaterThanOrEqual(32)
    for (const label of ['Check JD Edwards', 'Not posted in JD Edwards — allow retry']) {
      expect(findButton(banner, label).getBoundingClientRect().height, label).toBe(smallHeight)
    }

    // Locked, the retry button fades and carries no danger outline: nothing loud around a button that cannot be pressed.
    expect(retryBtn.disabled).toBe(true)
    expect(getComputedStyle(retryBtn.parentElement!).outlineStyle).toBe('none')
    // Ticking the verification box unlocks it, and the danger outline arrives with it.
    await userEvent.click(checkbox)
    await nextFrames(2)
    const unlocked = findButton(banner, 'Not posted in JD Edwards — allow retry')
    expect(unlocked.disabled).toBe(false)
    const probe = document.createElement('span')
    probe.style.color = color.dangerText
    mounted.host.append(probe)
    const outline = getComputedStyle(unlocked.parentElement!)
    expect(outline.outlineStyle).toBe('solid')
    expect(outline.outlineWidth).toBe('1px')
    expect(outline.outlineColor).toBe(getComputedStyle(probe).color)

    // The card subtitle introduces the card before any recovery banner.
    const subtitle = Array.from(mounted.host.querySelectorAll('p')).find((p) =>
      p.textContent?.startsWith('Inspect open orders'),
    )!
    expect(subtitle.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(subtitle.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      banner.getBoundingClientRect().top,
    )
  })

  it('keeps a drawer-only card out of the tab strip and pins its form actions in the drawer footer', async () => {
    await page.viewport(1280, 800)
    const mounted = mountStack({ spec: makeR2StackSpec(), viewport: 'desktop' })
    await nextFrames(2)

    const strip = mounted.host.querySelector<HTMLElement>(
      '[role="tablist"][aria-label="App sections"]',
    )!
    expect(strip).not.toBeNull()
    expect(
      Array.from(strip.querySelectorAll('[role="tab"]')).map((tab) => tab.textContent),
    ).toEqual(['Release Workbench', 'Shift Notes'])

    // Buttons that write to JD Edwards lead with a 14px pencil; reads and navigation do not.
    const pencil = findButton(mounted.host, 'Release Order').querySelector('svg')!
    expect(pencil).not.toBeNull()
    expect(pencil.getBoundingClientRect().width).toBe(14)
    expect(pencil.getBoundingClientRect().right).toBeLessThanOrEqual(
      findButton(mounted.host, 'Release Order').getBoundingClientRect().left + 40,
    )
    expect(findButton(mounted.host, 'Reload Orders').querySelector('svg')).toBeNull()
    expect(findButton(mounted.host, 'Open detail').querySelector('svg')).toBeNull()

    await userEvent.click(findButton(mounted.host, 'Open detail'))
    await nextFrames(2)
    const drawer = mounted.host.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Order Detail"]',
    )!
    const footer = drawer.querySelector('footer')!
    expect(footer).not.toBeNull()
    const release = findButton(drawer, 'Release from detail')
    expect(footer.contains(release)).toBe(true)
    expect(release.querySelector('svg')).not.toBeNull()
    expect(drawer.querySelectorAll('button[type="button"]')).toHaveLength(2)
    // The field stays in the scrolling body, above a footer pinned to the drawer's bottom edge.
    const field = drawer.querySelector<HTMLInputElement>('input')!
    expect(footer.contains(field)).toBe(false)
    expect(field.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      footer.getBoundingClientRect().top,
    )
    expect(footer.getBoundingClientRect().bottom).toBe(drawer.getBoundingClientRect().bottom)

    // The hoisted button still runs the form's write through its confirmation.
    await userEvent.click(release)
    await nextFrames(2)
    expect(mounted.host.querySelector('dialog')?.textContent).toContain('Release work order?')
  })
})

function makeTabbedDrawerSpec(): StackSpec {
  const base = makeUi3bStackSpec()
  const [workbench, notes, detail] = base.cards
  return {
    ...base,
    cards: [
      workbench!,
      notes!,
      {
        ...detail!,
        blocks: [
          {
            kind: 'tabs',
            id: 'detail-tabs',
            tabs: [
              { key: 'release', label: 'Release', blocks: detail!.blocks },
              {
                key: 'history',
                label: 'History',
                blocks: [
                  {
                    kind: 'facts',
                    id: 'detail-history',
                    items: [{ label: 'Last released', value: 'WO-1001' }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }
}

function fontPx(el: Element): number {
  return Number.parseFloat(getComputedStyle(el).fontSize)
}

const REQUIRED_HINT = 'Fill in every field marked * to continue'

describe('Wave R3-2b: drawer tab footer, touch form targets, inline filters and sample touches in real Chromium', () => {
  it('pins the active tab trailing form actions in the drawer footer and drops the footer on a tab without a form', async () => {
    await page.viewport(1280, 800)
    const mounted = mountStack({ spec: makeTabbedDrawerSpec(), viewport: 'desktop' })
    await nextFrames(2)
    await userEvent.click(findButton(mounted.host, 'Open detail'))
    await nextFrames(2)
    const drawer = mounted.host.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Order Detail"]',
    )!

    const footer = drawer.querySelector('footer')!
    expect(footer).not.toBeNull()
    const release = findButton(drawer, 'Release from detail')
    expect(footer.contains(release)).toBe(true)
    expect(
      Array.from(drawer.querySelectorAll('button')).filter((button) =>
        button.textContent?.includes('Release from detail'),
      ),
    ).toHaveLength(1)
    // The field stays in the tab panel, above a footer pinned to the drawer's bottom edge.
    const field = drawer.querySelector<HTMLInputElement>('[role="tabpanel"] input')!
    expect(field.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      footer.getBoundingClientRect().top,
    )
    expect(footer.getBoundingClientRect().bottom).toBe(drawer.getBoundingClientRect().bottom)

    // A tab that does not end in a form has nothing to pin.
    await userEvent.click(
      Array.from(drawer.querySelectorAll<HTMLElement>('[role="tab"]')).find(
        (tab) => tab.textContent === 'History',
      )!,
    )
    await nextFrames(2)
    expect(drawer.textContent).toContain('Last released')
    expect(drawer.querySelector('footer')).toBeNull()
    expect(drawer.textContent).not.toContain('Release from detail')
  })

  it('stretches the handheld primary button, sizes and names quantity steppers, and marks required fields', async () => {
    await page.viewport(390, 844)
    const mounted = mountStack({ spec: LOT_TRANSFER_STACK, viewport: 'handheld' })
    await nextFrames(2)

    const post = findButton(mounted.host, 'Post transfer')
    expect(post.disabled).toBe(true)
    expect(post.getBoundingClientRect().width).toBeCloseTo(post.parentElement!.clientWidth, 0)

    for (const name of ['Decrease quantity', 'Increase quantity']) {
      const stepper = mounted.host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!
      expect(stepper, name).not.toBeNull()
      expect(stepper.getBoundingClientRect().width, name).toBeGreaterThanOrEqual(TOUCH_TARGET_PX)
      expect(stepper.getBoundingClientRect().height, name).toBeGreaterThanOrEqual(TOUCH_TARGET_PX)
    }

    const lotLabel = mounted.host.querySelector<HTMLElement>('label[for="lot"]')!
    expect(getComputedStyle(lotLabel, '::after').content).toContain('*')
    expect(post.parentElement!.textContent).toContain(REQUIRED_HINT)
    expectNoHorizontalOverflow(mounted.host, 'handheld lot transfer')
  })

  it('gives the HMI form 52px steppers, 16px body text, one line status and a hint that clears once required fields are filled', async () => {
    await page.viewport(1000, 760)
    const mounted = mountStack({ spec: LINE_STAGING_STACK, viewport: 'hmi' })
    await nextFrames(2)

    // The live tag strip is the only place the line status shows.
    expect(mounted.host.querySelector('[data-hmi-tag="lineStatus"]')).not.toBeNull()
    expect(mounted.host.textContent?.match(/Line status/g)).toHaveLength(1)

    const post = findButton(mounted.host, 'Post transfer')
    const row = post.parentElement!
    expect(post.getBoundingClientRect().width).toBeCloseTo(row.clientWidth, 0)
    for (const name of ['Decrease quantity', 'Increase quantity']) {
      const stepper = mounted.host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!
      expect(stepper, name).not.toBeNull()
      expect(stepper.getBoundingClientRect().width, name).toBeGreaterThanOrEqual(52)
    }

    const form = row.parentElement!
    const hint = Array.from(row.querySelectorAll('p')).find(
      (el) => el.textContent === REQUIRED_HINT,
    )!
    expect(hint).not.toBeUndefined()
    for (const el of [...form.querySelectorAll('label, input, button'), hint]) {
      expect(fontPx(el), el.textContent || el.id).toBeGreaterThanOrEqual(16)
    }
    expect(
      getComputedStyle(form.querySelector('label[for="quantity"]')!, '::after').content,
    ).toContain('*')

    for (const [id, value] of [
      ['lot', 'LOT-7'],
      ['item', '220-BIKE-FRAME'],
      ['from', 'A-01-04'],
      ['quantity', '4'],
    ] as const) {
      await userEvent.fill(form.querySelector<HTMLInputElement>(`#${id}`)!, value)
    }
    await nextFrames(2)
    expect(findButton(mounted.host, 'Post transfer').disabled).toBe(false)
    expect(mounted.host.textContent).not.toContain(REQUIRED_HINT)
  })

  it('lays the held orders filter fields and buttons on one row at 1000x760 and stacks them without overflow at 480px', async () => {
    await page.viewport(1000, 760)
    const { client } = createFakeOrchestrationClient(() =>
      browseResponse('fs_DATABROWSE_F4201', [
        { F4201_DOCO: '240118', F4201_DCTO: 'SO', F4201_HOLD: 'C1', F4201_OTOT: '14850.00' },
      ]),
    )
    const mounted = mountStack({
      spec: HELD_ORDERS_STACK,
      viewport: 'desktop',
      enterpriseOne: { user: { userId: 'OP_FILTER', environment: 'JDV920' }, client },
    })
    await waitUntil(() => mounted.host.textContent?.includes('240118') === true)

    const holdCode = mounted.host.querySelector<HTMLElement>('#hold-code')!
    const load = findButton(mounted.host, 'Load held orders')
    expect(load.getBoundingClientRect().top).toBeLessThan(holdCode.getBoundingClientRect().bottom)
    expect(load.getBoundingClientRect().left).toBeGreaterThanOrEqual(
      holdCode.getBoundingClientRect().right,
    )
    expect(
      Math.abs(load.getBoundingClientRect().bottom - holdCode.getBoundingClientRect().bottom),
    ).toBeLessThanOrEqual(2)
    const filterForm = load.parentElement!.parentElement!
    expect(filterForm.contains(holdCode)).toBe(true)
    expectNoHorizontalOverflow(filterForm, 'held orders filter 1000')

    await page.viewport(480, 800)
    await nextFrames(2)
    expect(load.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      holdCode.getBoundingClientRect().bottom,
    )
    expectNoHorizontalOverflow(filterForm, 'held orders filter 480')
  })

  it('declares the JDE program and table each sample transfer writes', () => {
    for (const spec of [LOT_TRANSFER_STACK, LINE_STAGING_STACK]) {
      expect(spec.orchestrations?.['postTransfer']?.touches, spec.meta.id).toEqual({
        program: 'P4113',
        writes: ['F4111'],
      })
    }
  })
})

/** How many lines the given text takes inside `root`, measured on the text itself. */
function lineCountOf(root: HTMLElement, text: string): number {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const start = node.textContent?.indexOf(text) ?? -1
    if (start >= 0) {
      const range = document.createRange()
      range.setStart(node, start)
      range.setEnd(node, start + text.length)
      return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size
    }
  }
  throw new Error(`Text "${text}" not found in one text node`)
}

type Rgb = readonly [number, number, number]

function parseRgb(value: string): Rgb {
  const parts = /^rgba?\(([^)]+)\)$/.exec(value)![1]!.split(',').map(Number)
  return [parts[0]!, parts[1]!, parts[2]!]
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((channel) => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

function contrast(first: Rgb, second: Rgb): number {
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a)
  return (lighter! + 0.05) / (darker! + 0.05)
}

const HELD_ORDER_ROW = {
  F4201_DOCO: '240118',
  F4201_DCTO: 'SO',
  F4201_HOLD: 'C1',
  F4201_OTOT: '14850.00',
}

describe('Wave R4-6: confirm objects, quiet locked retry, tight Activity row, HMI staging panel and scan border in real Chromium', () => {
  it.each([390, 360])(
    'keeps each JDE objects entry of the confirmation dialog on one line at %ipx, with the value under its label',
    async (width) => {
      await page.viewport(width, 800)
      const base = makeR2StackSpec()
      const spec: StackSpec = {
        ...base,
        orchestrations: {
          ...base.orchestrations,
          releaseOrder: {
            ...base.orchestrations!['releaseOrder']!,
            touches: { program: 'P4210', reads: ['F4201'], writes: ['F4201', 'F4211'] },
          },
        },
      }
      const mounted = mountStack({ spec, viewport: 'handheld' })
      await nextFrames(2)
      await userEvent.click(findButton(mounted.host, 'Release Order'))
      await nextFrames(2)

      const dialog = mounted.host.querySelector<HTMLDialogElement>('dialog')!
      const objects = dialog.querySelector<HTMLElement>(
        '[role="group"][aria-label="JD Edwards objects"]',
      )!
      expect(objects.textContent).toBe('JDE objectsP4210 · Reads F4201 · Writes F4201, F4211')
      for (const entry of ['P4210', 'Reads F4201', 'Writes F4201, F4211']) {
        expect(lineCountOf(objects, entry), `"${entry}" lines at ${width}px`).toBe(1)
      }
      // The value does not fit beside its label on a phone, so it starts on the line below it.
      const label = Array.from(objects.querySelectorAll('span')).find(
        (el) => el.textContent === 'JDE objects',
      )!
      const value = objects.querySelector('strong')!
      expect(value.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        label.getBoundingClientRect().bottom,
      )
      expect(value.getBoundingClientRect().left).toBe(label.getBoundingClientRect().left)
      expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth)
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth)
    },
  )

  it('stacks the handheld reconcile banner buttons one a row at full width, each 44px or taller', async () => {
    await page.viewport(390, 844)
    const invoke = vi.fn(async (name: string) =>
      name === 'ORCH_RELEASE_ORDER' ? {} : { status: 'Inconclusive' },
    )
    const mounted = mountStack({
      spec: makeR2StackSpec(),
      viewport: 'handheld',
      enterpriseOne: { user: { userId: 'OP_STACKED', environment: 'JDV920' }, client: { invoke } },
    })
    await nextFrames(2)
    const banner = await releaseUntilReconcile(mounted.host, 'Release Order')
    const labels = [
      'Check JD Edwards',
      'Confirmed in JD Edwards — continue',
      'Not posted in JD Edwards — allow retry',
      'Copy details for support',
    ]
    const rects = labels.map((label) => findButton(banner, label).getBoundingClientRect())
    const row = findButton(banner, 'Check JD Edwards').parentElement!
    expect(row.clientWidth).toBeGreaterThan(280)
    rects.forEach((rect, index) => {
      expect(rect.width, `${labels[index]} width`).toBeGreaterThanOrEqual(row.clientWidth * 0.9)
      expect(rect.height, `${labels[index]} height`).toBeGreaterThanOrEqual(TOUCH_TARGET_PX)
      if (index > 0) {
        expect(rect.top, `${labels[index]} row`).toBeGreaterThanOrEqual(rects[index - 1]!.bottom)
      }
    })
    expectNoHorizontalOverflow(banner, 'handheld reconcile buttons')
  })

  it.each([
    ['under a tab strip it cannot fit beside', HELD_ORDERS_STACK],
    [
      'alone above a single card with no description',
      {
        ...LOT_TRANSFER_STACK,
        orchestrations: {
          ...LOT_TRANSFER_STACK.orchestrations,
          listLots: {
            name: 'ORCH_LIST_LOTS',
            label: 'List lots',
            mode: 'query',
            inputFormat: 'inputs',
          },
        },
        cards: [
          {
            ...LOT_TRANSFER_STACK.cards[0]!,
            onEnter: [{ type: 'callOrchestration', binding: 'listLots', inputs: {} }],
          },
        ],
      },
    ],
  ] as const satisfies readonly (readonly [string, StackSpec])[])(
    'gives the handheld Activity button %s no more than its own 44px of height',
    async (_name, spec) => {
      await page.viewport(390, 844)
      const { client } = createFakeOrchestrationClient(() =>
        browseResponse('fs_DATABROWSE_F4201', [HELD_ORDER_ROW]),
      )
      const mounted = mountStack({
        spec,
        viewport: 'handheld',
        enterpriseOne: { user: { userId: 'OP_ACTIVITY', environment: 'JDV920' }, client },
      })
      await waitUntil(() => mounted.host.textContent?.includes('Activity (1)') === true)
      await nextFrames(2)

      const root = mounted.host.querySelector<HTMLElement>('[data-e1-viewport="handheld"]')!
      const activity = findButton(root, 'Activity (1)')
      // The card's blocks follow the row of tabs and utilities.
      const firstBlock = activity.closest('[data-e1-viewport] > *')!.nextElementSibling!
      const tabs = root.querySelector<HTMLElement>('[role="tablist"][aria-label="App sections"]')
      // What sits above the Activity row: the tab strip, or the top of the app.
      const above = tabs ? tabs.getBoundingClientRect().bottom : root.getBoundingClientRect().top
      expect(activity.getBoundingClientRect().height).toBeGreaterThanOrEqual(TOUCH_TARGET_PX)
      expect(firstBlock.getBoundingClientRect().top - above).toBeLessThanOrEqual(TOUCH_TARGET_PX)
      // The button still clears the block below it.
      expect(activity.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        firstBlock.getBoundingClientRect().top,
      )
      expectNoHorizontalOverflow(root, 'handheld activity row')
    },
  )

  it('fills at least 65% of a 1280x800 HMI panel with the Line 3 staging context strip, form, write cue and recent transfers', async () => {
    await page.viewport(1280, 800)
    const mounted = mountStack({ spec: LINE_STAGING_STACK, viewport: 'hmi' })
    await nextFrames(3)
    const root = mounted.host.querySelector<HTMLElement>('[data-e1-viewport="hmi"]')!

    // The context strip says where the lot goes and what the screen writes.
    const facts = Array.from(root.querySelectorAll('dt'), (dt) => [
      dt.textContent,
      dt.nextElementSibling?.textContent,
    ])
    expect(facts).toEqual([
      ['Branch / Plant', 'M30'],
      ['Destination', 'LINE-3'],
      ['Writes JD Edwards', 'P4113 · F4111'],
    ])

    // The write cue sits with the button it describes, at the panel's body size.
    const post = findButton(root, 'Post transfer')
    const cue = Array.from(post.parentElement!.querySelectorAll('p')).find(
      (el) => el.textContent === 'Writes F4111 · you confirm',
    )!
    expect(cue).not.toBeUndefined()
    expect(fontPx(cue)).toBeGreaterThanOrEqual(16)
    expect(cue.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      post.getBoundingClientRect().bottom,
    )
    expect(post.getBoundingClientRect().width).toBeCloseTo(post.parentElement!.clientWidth, 0)

    // Three staged lots are on screen before the operator does anything.
    const table = root.querySelector<HTMLElement>('table')!
    expect(root.textContent).toContain('Recent transfers to Line 3')
    const rows = Array.from(table.querySelectorAll('tbody tr'))
    expect(rows).toHaveLength(3)
    for (const row of rows) {
      expect(row.textContent).toMatch(/LOT-\d{4}/)
      expectInsideViewport(row.getBoundingClientRect(), row.textContent ?? 'row')
    }

    // Content covers 65% or more of the panel and still fits it without scrolling.
    const used = root.getBoundingClientRect().bottom
    expect(used / window.innerHeight).toBeGreaterThanOrEqual(0.65)
    expect(used).toBeLessThanOrEqual(window.innerHeight)
    expectNoHorizontalOverflow(root, 'hmi staging panel')
  })

  it.each([
    [360, 'light'],
    [390, 'light'],
    [390, 'dark'],
    [390, 'high-contrast'],
  ] as const satisfies readonly (readonly [number, ThemeMode])[])(
    'draws the handheld Scan button border at 3:1 or better against the page at %ipx, empty or filled (%s theme)',
    async (width, theme) => {
      await page.viewport(width, 800)
      document.body.style.margin = '0'
      const host = document.createElement('div')
      document.body.append(host)
      const { client } = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' }))
      const root = createRoot(host)
      cleanups.push(() => {
        root.dispose()
        host.remove()
      })
      root.render(
        <PageShell compact theme={theme} header={null}>
          <StackRenderer
            effectMode="live"
            spec={LOT_TRANSFER_STACK}
            viewport="handheld"
            runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
            enterpriseOne={{ user: { userId: 'OP_SCAN', environment: 'JDV920' }, client }}
          />
        </PageShell>,
      )
      root.flush()
      await nextFrames(3)

      const pageRgb = parseRgb(getComputedStyle(host.firstElementChild!).backgroundColor)
      const input = host.querySelector<HTMLInputElement>('#lot')!
      const scan = findButton(input.closest('div[class]')!.parentElement!.parentElement!, 'Scan')
      const borderContrast = () => {
        const style = getComputedStyle(scan)
        expect(style.borderTopStyle).toBe('solid')
        expect(Number.parseFloat(style.borderTopWidth)).toBeGreaterThanOrEqual(1)
        const opacity = Number(style.opacity)
        const border = parseRgb(style.borderTopColor)
        // As painted: the border is faded by the button's opacity over the page behind it.
        const painted = border.map(
          (channel, index) => channel * opacity + pageRgb[index]! * (1 - opacity),
        ) as unknown as Rgb
        return contrast(painted, pageRgb)
      }
      expect(scan.disabled).toBe(true)
      expect(borderContrast(), 'empty field').toBeGreaterThanOrEqual(3)
      await userEvent.fill(input, 'LOT-2291')
      await nextFrames(2)
      expect(scan.disabled).toBe(false)
      expect(borderContrast(), 'filled field').toBeGreaterThanOrEqual(3)
      expect(scan.getBoundingClientRect().height).toBeGreaterThanOrEqual(TOUCH_TARGET_PX)
    },
  )
})

describe('Wave R5-2: handheld Scan row, HMI tag quality tone and arm-length type in real Chromium', () => {
  it.each([
    [390, 'handheld'],
    [360, 'handheld'],
    [1280, 'hmi'],
  ] as const)(
    'makes Scan as tall as the touch input beside it and lines both up at %ipx (%s)',
    async (width, viewport) => {
      await page.viewport(width, 800)
      const mounted = mountStack({ spec: LOT_TRANSFER_STACK, viewport })
      await nextFrames(3)
      for (const id of ['lot', 'item', 'from', 'to']) {
        const input = mounted.host.querySelector<HTMLInputElement>(`#${id}`)!
        const row = input.closest('div[class]')!.parentElement!.parentElement!
        const field = input.getBoundingClientRect()
        const scan = findButton(row, 'Scan').getBoundingClientRect()
        expect(field.height, `${id} input height`).toBe(52)
        expect(Math.abs(scan.height - field.height), `${id} Scan height`).toBeLessThanOrEqual(2)
        expect(Math.abs(scan.top - field.top), `${id} Scan top`).toBeLessThanOrEqual(2)
        expect(Math.abs(scan.bottom - field.bottom), `${id} Scan bottom`).toBeLessThanOrEqual(2)
        expect(scan.left).toBeGreaterThan(field.right)
      }
      expectNoHorizontalOverflow(mounted.host, `${viewport} scan rows`)
    },
  )

  it('keeps the desktop Scan button at its small size, centred on the input', async () => {
    await page.viewport(1280, 800)
    const mounted = mountStack({ spec: LOT_TRANSFER_STACK, viewport: 'desktop' })
    await nextFrames(3)
    const input = mounted.host.querySelector<HTMLInputElement>('#lot')!
    const field = input.getBoundingClientRect()
    const scan = findButton(
      input.closest('div[class]')!.parentElement!.parentElement!,
      'Scan',
    ).getBoundingClientRect()
    expect([field.height, scan.height]).toEqual([36, 32])
    expect(scan.top + scan.height / 2).toBe(field.top + field.height / 2)
  })

  it('paints an UNKNOWN PLC tag quality in the warning tone and steps HMI titles and context labels up', async () => {
    await page.viewport(1280, 800)
    const mounted = mountStack({ spec: LINE_STAGING_STACK, viewport: 'hmi' })
    await nextFrames(3)
    const root = mounted.host.querySelector<HTMLElement>('[data-e1-viewport="hmi"]')!

    const reference = document.createElement('div')
    document.body.append(reference)
    const referenceRoot = createRoot(reference)
    referenceRoot.render(
      <>
        <StatusBadge tone="warning" icon="alert" label="warning reference" />
        <StatusBadge tone="neutral" icon="alert" label="neutral reference" />
      </>,
    )
    referenceRoot.flush()
    cleanups.push(() => {
      referenceRoot.dispose()
      reference.remove()
    })
    const paint = (scope: ParentNode, title: string) => {
      const style = getComputedStyle(scope.querySelector<HTMLElement>(`[title="${title}"]`)!)
      return { background: style.backgroundColor, color: style.color }
    }
    const chip = root.querySelector<HTMLElement>('[data-hmi-tag="lineStatus"]')!
    expect(chip.textContent).toBe('Line status—UNKNOWN')
    expect(paint(chip, 'UNKNOWN')).toEqual(paint(reference, 'warning reference'))
    expect(paint(chip, 'UNKNOWN')).not.toEqual(paint(reference, 'neutral reference'))

    // Context labels read at the panel's 16px body size; titles sit one step above it.
    const tagLabel = Array.from(chip.querySelectorAll('span')).find(
      (el) => el.textContent === 'Line status',
    )!
    expect(fontPx(tagLabel), 'tag label').toBe(16)
    const contextLabels = Array.from(root.querySelectorAll<HTMLElement>('dt'))
    expect(contextLabels.map((dt) => dt.textContent)).toEqual([
      'Branch / Plant',
      'Destination',
      'Writes JD Edwards',
    ])
    for (const label of contextLabels) {
      expect(fontPx(label), `${label.textContent} label`).toBe(16)
    }
    const title = Array.from(root.querySelectorAll<HTMLElement>('h2, h3')).find(
      (el) => el.textContent === 'Recent transfers to Line 3',
    )!
    expect(fontPx(title), 'card title').toBe(18)
    // The panel still fits the screen with the larger type.
    expect(root.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight)
    expectNoHorizontalOverflow(root, 'hmi staging panel')
  })

  it.each([
    [1280, 'desktop'],
    [1000, 'desktop'],
    [390, 'handheld'],
  ] as const)(
    'opens Technical details in place under the unconfirmed-update banner buttons at %ipx (%s)',
    async (width, viewport) => {
      await page.viewport(width, 800)
      const invoke = vi.fn(async (name: string) =>
        name === 'ORCH_RELEASE_ORDER' ? {} : { status: 'Inconclusive' },
      )
      const mounted = mountStack({
        viewport,
        enterpriseOne: { user: { userId: 'OP_RAW', environment: 'JDV920' }, client: { invoke } },
      })
      await nextFrames(2)
      const banner = await releaseUntilReconcile(mounted.host, 'Release Order')
      const copy = findButton(banner, 'Copy details for support')
      const details = banner.querySelector('details')!
      const summary = details.querySelector('summary')!
      expect(summary.textContent.trim()).toBe('Technical details')
      expect(details.open).toBe(false)
      expect(banner.textContent).not.toContain('ORCH_RELEASE_ORDER')
      // The disclosure follows Copy details for support in the banner's button row.
      expect(copy.nextElementSibling).toBe(details)
      const closed = summary.getBoundingClientRect()
      expectInsideViewport(closed, 'Technical details')
      if (width === 1280) {
        // With room on the row it sits beside the button; a narrower banner wraps it below.
        expect(closed.left).toBeGreaterThanOrEqual(copy.getBoundingClientRect().right)
        expect(closed.top).toBeLessThan(copy.getBoundingClientRect().bottom)
        expect(closed.bottom).toBeGreaterThan(copy.getBoundingClientRect().top)
      }
      if (viewport === 'handheld') {
        expect(closed.top).toBeGreaterThanOrEqual(copy.getBoundingClientRect().bottom)
        expect(closed.height).toBeGreaterThanOrEqual(TOUCH_TARGET_PX)
      }

      await userEvent.click(summary)
      await waitUntil(() => details.querySelector('pre') !== null)
      const raw = details.querySelector('pre')!
      expect(details.open).toBe(true)
      expect(raw.textContent).toBe(
        'Service: ORCH_RELEASE_ORDER\nSent: Branch_Plant=M30, Order_Number=WO-1042\nReply: JD Edwards replied without confirming the update.',
      )
      // Open, it reads under the buttons, inside the banner, with nothing running off the side.
      expect(raw.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        copy.getBoundingClientRect().bottom,
      )
      expect(raw.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        banner.getBoundingClientRect().bottom,
      )
      expect(raw.scrollWidth).toBeLessThanOrEqual(raw.clientWidth)
      expectNoHorizontalOverflow(banner, `${viewport} technical details`)

      // The keyboard closes it again, and the reply leaves the page.
      summary.focus()
      await userEvent.keyboard('{Enter}')
      await waitUntil(() => details.querySelector('pre') === null)
      expect(details.open).toBe(false)
      expect(banner.textContent).not.toContain('ORCH_RELEASE_ORDER')
    },
  )

  it('leaves desktop context labels and titles at their compact sizes', async () => {
    await page.viewport(1280, 800)
    const mounted = mountStack({ spec: LINE_STAGING_STACK, viewport: 'desktop' })
    await nextFrames(3)
    const root = mounted.host.querySelector<HTMLElement>('[data-e1-viewport="desktop"]')!
    expect(fontPx(root.querySelector<HTMLElement>('dt')!)).toBe(12)
    const title = Array.from(root.querySelectorAll<HTMLElement>('h2, h3')).find(
      (el) => el.textContent === 'Recent transfers to Line 3',
    )!
    expect(fontPx(title)).toBe(14)
  })
})
