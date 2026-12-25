import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { browseResponse, createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  HELD_ORDERS_STACK,
  LOT_TRANSFER_STACK,
  StackRenderer,
  type StackBlock,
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

async function waitUntil(predicate: () => boolean, maxAttempts = 40): Promise<void> {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (predicate()) {
      return
    }
    await nextFrames(2)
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

const OFFLINE_NOTE =
  'Device is offline — this write queues locally and will not be sent to JD Edwards until you reconnect.'
const QUEUED_REPLY = 'Queued on this simulated device. Nothing was sent to JD Edwards.'
const HELD_ORDER = {
  F4201_DOCO: '240118',
  F4201_DCTO: 'SO',
  F4201_AN8: '4242',
  F4201_MCU: '00030',
  F4201_HOLD: 'C1',
  F4201_OTOT: '14850.00',
}

function mountStack(
  spec: StackSpec,
  viewport: 'desktop' | 'handheld',
  options: { readonly client?: EnterpriseOne['client']; readonly offlineNote?: string } = {},
) {
  document.body.style.margin = '0'
  const host = document.createElement('div')
  // The Player's phone page padding.
  Object.assign(host.style, { width: '100%', padding: '14px 16px', boxSizing: 'border-box' })
  document.body.append(host)
  const { client } = createFakeOrchestrationClient(() => ({
    jde__status: 'SUCCESS',
    jde__simpleMessage: QUEUED_REPLY,
  }))
  const root = createRoot(host)
  root.render(
    <StackRenderer
      effectMode="live"
      spec={spec}
      viewport={viewport}
      runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
      enterpriseOne={{
        client: options.client ?? client,
        user: { userId: 'ATLAS_BA', environment: 'JDV920', role: 'WMS_OPER' },
      }}
      offlineNote={options.offlineNote}
    />,
  )
  root.flush()
  cleanups.push(() => {
    root.dispose()
    host.remove()
  })
  return { host, root }
}

function findButton(scope: ParentNode, label: string): HTMLButtonElement {
  const button = [...scope.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === label,
  )
  if (!button) {
    throw new Error(`Button "${label}" not found`)
  }
  return button
}

/** A held order table whose rows carry one action, or two with `secondAction`. */
function makeActionTableSpec(secondAction: boolean): StackSpec {
  return {
    version: 1,
    meta: { id: 'r7-4-action-column', title: 'Held orders' },
    orchestrations: {},
    initialState: {
      orders: Array.from({ length: 6 }, (_unused, index) => ({
        order: String(240118 + index),
        customer: `Customer ${4242 + index}`,
        hold: index % 2 === 0 ? 'M1' : 'C1',
      })),
      selected: undefined,
    },
    initialCard: 'orders',
    cards: [
      {
        id: 'orders',
        title: 'Held orders',
        blocks: [
          {
            kind: 'table',
            id: 'orders-table',
            title: 'Held orders',
            rowsPath: 'orders',
            selectStateKey: 'selected',
            rowActionLabel: 'Review hold',
            rowButtons: secondAction
              ? [
                  {
                    id: 'notes',
                    label: 'Notes',
                    actions: [{ type: 'navigate', cardId: 'orders' }],
                  },
                ]
              : undefined,
            columns: [
              { key: 'order', label: 'Order' },
              { key: 'customer', label: 'Customer' },
              { key: 'hold', label: 'Hold' },
            ],
          },
        ],
      },
    ],
  }
}

describe('Wave R7-4: the desktop Action column fits its buttons in real Chromium', () => {
  it.each([
    [1280, 800],
    [1000, 760],
  ] as const)(
    'ends the Action column just after Review hold at %ix%i and gives the spare width to the data columns',
    async (width, height) => {
      await page.viewport(width, height)
      const { host } = mountStack(makeActionTableSpec(false), 'desktop')
      await nextFrames(3)
      const table = host.querySelector('table')!
      const headers = [...table.querySelectorAll('th')]
      const action = headers.find((th) => th.textContent?.trim() === 'Action')!
      const review = findButton(table, 'Review hold').getBoundingClientRect()
      const column = action.getBoundingClientRect()
      // The column is its button plus the cell padding, with no dead band after the button.
      expect(column.right - review.right, 'space after Review hold').toBeLessThanOrEqual(12)
      expect(column.width).toBeLessThanOrEqual(review.width + 24)
      expect(column.right).toBeCloseTo(table.getBoundingClientRect().right, 0)
      expect(review.height).toBe(32)
      // The data columns take what the Action column gave up.
      const order = headers.find((th) => th.textContent?.trim() === 'Order')!
      expect(order.getBoundingClientRect().width).toBeGreaterThan(column.width)
      expect(host.scrollWidth).toBeLessThanOrEqual(host.clientWidth)
    },
  )

  it('keeps two row buttons on one line in the fitted Action column', async () => {
    await page.viewport(1000, 760)
    const { host } = mountStack(makeActionTableSpec(true), 'desktop')
    await nextFrames(3)
    const table = host.querySelector('table')!
    const review = findButton(table, 'Review hold').getBoundingClientRect()
    const notes = findButton(table, 'Notes').getBoundingClientRect()
    expect(notes.top).toBe(review.top)
    expect(notes.left).toBeGreaterThan(review.right)
    const action = [...table.querySelectorAll('th')].find(
      (th) => th.textContent?.trim() === 'Action',
    )!
    expect(action.getBoundingClientRect().right - notes.right).toBeLessThanOrEqual(12)
  })
})

describe('Wave R7-4: a handheld table with no search keeps Tools at the row end in real Chromium', () => {
  it('puts Tools on the hold code row, flush with the right edge, when the table is not searchable', async () => {
    await page.viewport(390, 844)
    const spec = makeActionTableSpec(false)
    const table = spec.cards[0]!.blocks[0] as Extract<StackBlock, { kind: 'table' }>
    const { host } = mountStack(
      {
        ...spec,
        cards: [
          {
            ...spec.cards[0]!,
            blocks: [
              { ...table, searchable: false, filterField: 'hold', filterLabel: 'Hold code' },
            ],
          },
        ],
      },
      'handheld',
    )
    await nextFrames(3)
    expect(host.querySelector('input[type="search"]')).toBeNull()
    const tools = findButton(host, 'Tools').getBoundingClientRect()
    const all = [...host.querySelectorAll('button')]
      .find((button) => button.textContent?.startsWith('All'))!
      .getBoundingClientRect()
    expect(tools.top).toBe(all.top)
    expect(tools.right).toBe(390 - 16)
    expect(tools.height).toBeGreaterThanOrEqual(44)
  })

  it.each([
    [390, 'handheld', 'Search…'],
    [1280, 'desktop', 'Search rows…'],
  ] as const)(
    'labels the search box of a %ipx %s table "%s" and names the table for a screen reader',
    async (width, viewport, placeholder) => {
      await page.viewport(width, 800)
      const spec = makeActionTableSpec(false)
      const table = spec.cards[0]!.blocks[0] as Extract<StackBlock, { kind: 'table' }>
      const { host } = mountStack(
        { ...spec, cards: [{ ...spec.cards[0]!, blocks: [{ ...table, searchable: true }] }] },
        viewport,
      )
      await nextFrames(3)
      const search = host.querySelector<HTMLInputElement>('input[type="search"]')!
      expect(search.placeholder).toBe(placeholder)
      expect(search.getAttribute('aria-label')).toBe('Search Held orders')
    },
  )
})

describe('Wave R7-4: the handheld queued-locally banner stays compact in real Chromium', () => {
  it.each([
    [360, 640],
    [390, 844],
  ] as const)(
    'shows Post transfer above the 640px fold at rest and a queued banner of 115px or less at %ix%i',
    async (width, height) => {
      await page.viewport(width, height)
      const { host } = mountStack(LOT_TRANSFER_STACK, 'handheld', { offlineNote: OFFLINE_NOTE })
      await nextFrames(3)
      expect(findButton(host, 'Post transfer').getBoundingClientRect().bottom).toBeLessThanOrEqual(
        640,
      )

      for (const [id, value] of [
        ['lot', 'LOT-2291'],
        ['item', '220-BIKE-FRAME'],
        ['from', 'A-01-04'],
        ['to', 'LINE-3'],
        ['quantity', '24'],
      ] as const) {
        await userEvent.fill(host.querySelector<HTMLInputElement>(`#${id}`)!, value)
      }
      await userEvent.click(findButton(host, 'Post transfer'))
      await nextFrames(3)
      await userEvent.click(findButton(host.querySelector('dialog')!, 'Post transfer'))
      await waitUntil(() => host.textContent?.includes('queued locally') === true)
      await nextFrames(3)

      const banner = [...host.querySelectorAll<HTMLElement>('[role="status"]')].find((el) =>
        el.textContent?.includes('queued locally'),
      )!
      expect(banner.textContent).toBe(`Post transfer queued locally${QUEUED_REPLY}Dismiss`)
      const box = banner.getBoundingClientRect()
      expect(box.height).toBeLessThanOrEqual(115)

      // Dismiss keeps its touch size on the headline's row; the guidance reads whole under both.
      const dismiss = findButton(banner, 'Dismiss').getBoundingClientRect()
      const [headline, guidance] = [...banner.children[1]!.children].map((el) =>
        el.getBoundingClientRect(),
      )
      expect(dismiss.height).toBeGreaterThanOrEqual(44)
      expect(dismiss.top).toBeLessThan(headline!.bottom)
      expect(dismiss.left).toBeGreaterThanOrEqual(headline!.right)
      expect(dismiss.right).toBeLessThanOrEqual(box.right)
      expect(guidance!.top).toBeGreaterThanOrEqual(dismiss.bottom - 1)
      expect(guidance!.bottom).toBeLessThanOrEqual(box.bottom)
      expect(guidance!.right).toBeGreaterThan(dismiss.left)
      expect(banner.scrollWidth).toBeLessThanOrEqual(banner.clientWidth)
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width)
    },
  )

  it('leaves a failed read notice with Copy details for support and Dismiss on a row under the message', async () => {
    await page.viewport(390, 844)
    const client: EnterpriseOne['client'] = {
      async invoke() {
        throw new Error('DEMO_ORCH_HELD_ORDERS_GET is not available in JDV920')
      },
    }
    const { host } = mountStack(HELD_ORDERS_STACK, 'handheld', { client })
    await waitUntil(() => host.textContent?.includes('is not available in JDV920') === true)
    await nextFrames(3)
    const banner = findButton(host, 'Dismiss').closest<HTMLElement>(
      '[role="alert"], [role="status"]',
    )!
    const body = banner.children[1]!.getBoundingClientRect()
    const copy = findButton(banner, 'Copy details for support').getBoundingClientRect()
    const dismiss = findButton(banner, 'Dismiss').getBoundingClientRect()
    expect(copy.top).toBeGreaterThanOrEqual(body.bottom)
    expect(dismiss.top).toBe(copy.top)
    expect(dismiss.left).toBeGreaterThanOrEqual(copy.right)
  })
})

/** Opens the held order release card and leaves the release unconfirmed, so the recovery banner shows. */
async function releaseUntilRecovery(viewport: 'desktop' | 'handheld') {
  const client: EnterpriseOne['client'] = {
    async invoke(name) {
      if (name === 'DEMO_ORCH_RELEASE_HOLD') {
        throw new OutcomeUnknownError('504 Gateway Timeout')
      }
      return browseResponse('fs_DATABROWSE_F4201', [HELD_ORDER])
    },
  }
  const mounted = mountStack(HELD_ORDERS_STACK, viewport, { client })
  await waitUntil(() => mounted.host.textContent?.includes('240118') === true)
  await userEvent.click(findButton(mounted.host, 'Review'))
  await nextFrames(3)
  return mounted
}

describe('Wave R7-4: the recovery banner on a 390x844 phone in real Chromium', () => {
  it('starts Copy details for support and Technical details at the same left edge in a banner with compact padding', async () => {
    await page.viewport(390, 844)
    const { host } = await releaseUntilRecovery('handheld')
    await userEvent.selectOptions(
      host.querySelector<HTMLSelectElement>('#release-reason')!,
      'CREDIT_APPROVED',
    )
    await nextFrames(2)
    await userEvent.click(findButton(host, 'Release order hold'))
    await nextFrames(3)
    await userEvent.click(findButton(host.querySelector('dialog')!, 'Release hold'))
    const recovery = 'section[aria-label="Reconcile unconfirmed update"]'
    await waitUntil(() => host.querySelector(recovery) !== null)
    await nextFrames(3)
    const banner = host.querySelector<HTMLElement>(recovery)!

    const copy = findButton(banner, 'Copy details for support')
    const summary = banner.querySelector('summary')!
    expect(summary.textContent?.trim()).toBe('Technical details')
    const copyIcon = copy.querySelector('svg')!.getBoundingClientRect()
    const summaryIcon = summary.querySelector('svg')!.getBoundingClientRect()
    // Both tertiary rows start at one left edge, near the banner's own; neither is centred.
    expect(Math.abs(copyIcon.left - summaryIcon.left)).toBeLessThanOrEqual(1)
    const check = findButton(banner, 'Check JD Edwards').getBoundingClientRect()
    expect(copyIcon.left - check.left).toBeLessThanOrEqual(12)
    for (const row of [copy, summary]) {
      expect(row.getBoundingClientRect().height, row.textContent ?? '').toBeGreaterThanOrEqual(44)
    }
    expect(summary.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      copy.getBoundingClientRect().bottom,
    )

    // Five 44px rows, the attestation and seven lines of copy need 463px before any padding.
    expect(banner.getBoundingClientRect().height).toBeLessThanOrEqual(500)
    const padding = getComputedStyle(banner.firstElementChild!)
    expect([padding.paddingTop, padding.paddingBottom, padding.paddingLeft]).toEqual([
      '8px',
      '8px',
      '12px',
    ])
    expect(banner.textContent).toContain('504 Gateway Timeout')
    expect(banner.scrollWidth).toBeLessThanOrEqual(banner.clientWidth)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390)
  })
})

describe('Wave R7-4: required fields carry their asterisk at every width in real Chromium', () => {
  it.each([
    [1280, 800, 'desktop'],
    [390, 844, 'handheld'],
  ] as const)(
    'marks the required Release reason select with * at %ix%i (%s) and leaves an optional field unmarked',
    async (width, height, viewport) => {
      await page.viewport(width, height)
      const { host } = await releaseUntilRecovery(viewport)
      const required = host.querySelector<HTMLElement>('label[for="release-reason"]')!
      expect(required.textContent).toBe('Release reason')
      expect(getComputedStyle(required, '::after').content).toBe('" *"')

      await userEvent.click(findButton(host, 'Back to held orders'))
      await nextFrames(3)
      const optional = host.querySelector<HTMLElement>('label[for="hold-code"]')!
      expect(optional.textContent).toBe('Hold code')
      expect(getComputedStyle(optional, '::after').content).toBe('none')
    },
  )
})
