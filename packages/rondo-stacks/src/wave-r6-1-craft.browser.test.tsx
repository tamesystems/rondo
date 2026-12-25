import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page, userEvent } from 'vite-plus/test/browser'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import { LOT_TRANSFER_STACK, StackRenderer, type StackSpec } from './index.ts'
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

const cleanups: (() => void)[] = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  document.body.innerHTML = ''
  document.body.style.margin = ''
  await page.viewport(1280, 800)
})

function mountStack(spec: StackSpec, viewport: 'desktop' | 'handheld') {
  document.body.style.margin = '0'
  const host = document.createElement('div')
  Object.assign(host.style, { width: '100%', padding: '12px', boxSizing: 'border-box' })
  document.body.append(host)
  const { client } = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' }))
  const root = createRoot(host)
  root.render(
    <StackRenderer
      effectMode="live"
      spec={spec}
      viewport={viewport}
      runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
      enterpriseOne={{
        client,
        user: { userId: 'ATLAS_BA', environment: 'JDV920', role: 'WMS_OPER' },
      }}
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

describe('Wave R6-1: handheld confirmation and quantity steppers in real Chromium', () => {
  it('fits a six-fact confirmation on a 360x640 handheld: two fact columns, a tight identity block and no scrolling', async () => {
    await page.viewport(360, 640)
    const { host } = mountStack(LOT_TRANSFER_STACK, 'handheld')
    await nextFrames(2)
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

    const dialog = host.querySelector('dialog')!
    const facts = [...dialog.querySelectorAll('dl[aria-label="Record details"] > div')]
    expect(facts.map((fact) => fact.querySelector('dt')?.textContent)).toEqual([
      'Branch plant',
      'Lot',
      'Item',
      'From location',
      'To location',
      'Quantity',
    ])
    const tops = facts.map((fact) => Math.round(fact.getBoundingClientRect().top))
    expect(new Set(tops).size, `fact rows at ${tops.join(', ')}`).toBe(3)
    expect([tops[0], tops[2], tops[4]]).toEqual([tops[1], tops[3], tops[5]])
    for (const fact of facts) {
      const value = fact.querySelector('dd')!
      expect(value.scrollWidth, value.textContent ?? '').toBeLessThanOrEqual(value.clientWidth)
    }

    const identity = dialog.querySelector<HTMLElement>(
      '[role="group"][aria-label="Target environment and user"]',
    )!
    expect(identity.textContent).toBe('EnvironmentJDV920UserATLAS_BARoleWMS_OPER')
    // Environment and User share a line and a wrapped Role sits tight under them.
    expect(identity.getBoundingClientRect().height).toBeLessThanOrEqual(34)
    for (const item of identity.children) {
      expect(item.getBoundingClientRect().right, item.textContent ?? '').toBeLessThanOrEqual(
        identity.getBoundingClientRect().right,
      )
    }

    const rect = dialog.getBoundingClientRect()
    expect(rect.height).toBeLessThanOrEqual(580)
    expect(rect.top).toBeGreaterThanOrEqual(0)
    expect(rect.bottom).toBeLessThanOrEqual(640)
    // Nothing is clipped: the dialog body shows all of its content without scrolling.
    const body = facts[0]!.closest('dl')!.parentElement!
    expect(body.scrollHeight).toBeLessThanOrEqual(body.clientHeight)
    expect(findButton(dialog, 'Post transfer').getBoundingClientRect().bottom).toBeLessThanOrEqual(
      rect.bottom,
    )
  })

  it.each([390, 360])(
    'makes the quantity steppers as tall as the 52px quantity input and Scan buttons at %ipx',
    async (width) => {
      await page.viewport(width, 844)
      const { host } = mountStack(LOT_TRANSFER_STACK, 'handheld')
      await nextFrames(3)
      const input = host.querySelector<HTMLInputElement>('#quantity')!.getBoundingClientRect()
      const scan = findButton(host, 'Scan').getBoundingClientRect()
      expect([input.height, scan.height]).toEqual([52, 52])
      for (const name of ['Decrease quantity', 'Increase quantity']) {
        const stepper = host
          .querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!
          .getBoundingClientRect()
        expect(stepper.height, name).toBe(52)
        expect(stepper.width, name).toBeGreaterThanOrEqual(52)
        expect(Math.abs(stepper.top - input.top), `${name} top`).toBeLessThanOrEqual(1)
        expect(stepper.left, name).toBeGreaterThan(input.right)
      }
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width)
    },
  )

  it('keeps the desktop quantity steppers at their small size', async () => {
    await page.viewport(1280, 800)
    const { host } = mountStack(LOT_TRANSFER_STACK, 'desktop')
    await nextFrames(3)
    const stepper = host.querySelector<HTMLButtonElement>('button[aria-label="Increase quantity"]')!
    expect(stepper.getBoundingClientRect().height).toBe(32)
  })
})

const AUDIT_ROWS = [
  {
    when: '2026-12-18 08:15',
    event: 'Margin hold M1 placed by order entry because the order margin fell under 12%',
    user: 'SYSTEM',
  },
  {
    when: '2026-12-18 09:02',
    event: 'Reviewed the margin with the branch manager and asked for a revised quote',
    user: 'ATLAS_BA',
  },
  { when: '2026-12-19 14:40', event: 'Credit check passed', user: 'SYSTEM' },
]

function makeHoldSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r6-1-hold-drawer', title: 'Held orders' },
    orchestrations: {
      releaseHold: {
        name: 'ORCH_RELEASE_HOLD',
        label: 'Release order hold',
        mode: 'mutation',
        inputFormat: 'inputs',
        touches: { program: 'P4210', reads: ['F4201'], writes: ['F4201', 'F4211'] },
        confirmTitle: 'Release sales order hold?',
        confirmMessage: 'Release the hold on order {{state.selected.order}}?',
      },
    },
    initialState: {
      orders: Array.from({ length: 12 }, (_unused, index) => ({
        order: String(240118 + index),
        customer: `Customer ${4242 + index}`,
        hold: index % 2 === 0 ? 'M1' : 'C1',
      })),
      audit: AUDIT_ROWS,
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
            filterField: 'hold',
            filterLabel: 'Hold code',
            searchable: true,
            sortable: true,
            selectStateKey: 'selected',
            rowActionLabel: 'Review',
            rowActions: [{ type: 'navigate', cardId: 'hold', presentation: 'drawer' }],
            columns: [
              { key: 'order', label: 'Order' },
              { key: 'customer', label: 'Customer' },
              { key: 'hold', label: 'Hold' },
            ],
          },
        ],
      },
      {
        id: 'hold',
        title: 'Order hold',
        blocks: [
          {
            kind: 'table',
            id: 'audit-table',
            title: 'Audit trail',
            rowsPath: 'audit',
            columns: [
              { key: 'when', label: 'When' },
              { key: 'event', label: 'Event' },
              { key: 'user', label: 'User' },
            ],
          },
          {
            kind: 'form',
            id: 'release-form',
            fields: [],
            actions: [
              {
                id: 'release',
                label: 'Release order hold',
                variant: 'primary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: 'releaseHold',
                    confirm: true,
                    inputs: { Order_Number: { $state: 'selected.order' } },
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

describe('Wave R6-1: audit drawer and phone table in real Chromium', () => {
  it('shows a drawer audit trail whole with no grid toolbar, and the write footprint beside Release', async () => {
    await page.viewport(1280, 800)
    const { host } = mountStack(makeHoldSpec(), 'desktop')
    await nextFrames(2)
    await userEvent.click(findButton(host, 'Review'))
    await nextFrames(3)
    const drawer = host.querySelector<HTMLElement>('[role="dialog"][aria-label="Order hold"]')!
    const table = drawer.querySelector('table')!

    const labels = [...drawer.querySelectorAll('button')].map((b) => b.textContent?.trim() ?? '')
    expect(labels.filter((label) => /^(QBE|View|Excel|CSV|Previous|Next)/.test(label))).toEqual([])
    expect(drawer.querySelector('input[type="search"]')).toBeNull()

    // The long Event text wraps, so the short User column at the end shows whole on one line.
    const scroller = table.parentElement!
    expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth)
    const users = [...table.querySelectorAll<HTMLElement>('tbody td:nth-child(3)')]
    expect(users.map((cell) => cell.textContent)).toEqual(['SYSTEM', 'ATLAS_BA', 'SYSTEM'])
    for (const cell of users) {
      const name = cell.textContent ?? ''
      expect(cell.scrollWidth, name).toBeLessThanOrEqual(cell.clientWidth)
      expect(cell.getBoundingClientRect().right, name).toBeLessThanOrEqual(
        scroller.getBoundingClientRect().right,
      )
      const text = document.createRange()
      text.selectNodeContents(cell)
      expect(text.getClientRects(), `${name} on one line`).toHaveLength(1)
    }
    expect(table.querySelectorAll('tbody tr')).toHaveLength(3)

    const release = findButton(drawer, 'Release order hold')
    const cue = release.nextElementSibling as HTMLElement
    expect(cue.textContent).toBe('Writes F4201, F4211 · you confirm')
    const button = release.getBoundingClientRect()
    const note = cue.getBoundingClientRect()
    // Beside the button, on its line, in the small muted type.
    expect(note.top).toBeGreaterThanOrEqual(button.top)
    expect(note.bottom).toBeLessThanOrEqual(button.bottom)
    expect(Number.parseFloat(getComputedStyle(cue).fontSize)).toBeLessThanOrEqual(12)
    expect(getComputedStyle(cue).color).not.toBe(getComputedStyle(release).color)
    expect(drawer.querySelector('footer')!.contains(cue)).toBe(true)
  })

  it('keeps one row of table tools on a 390x844 phone: search and Tools share it and the first order card follows', async () => {
    await page.viewport(390, 844)
    const { host } = mountStack(makeHoldSpec(), 'handheld')
    await nextFrames(3)
    const order = [...host.querySelectorAll<HTMLElement>('*')].find(
      (el) => el.children.length === 0 && el.textContent === '240118',
    )!
    const tools = findButton(host, 'Tools')
    const search = host.querySelector<HTMLInputElement>('input[type="search"]')!
    const toolsRect = tools.getBoundingClientRect()
    expect(toolsRect.height).toBeGreaterThanOrEqual(44)
    expect(toolsRect.top).toBeLessThan(search.getBoundingClientRect().bottom)
    expect(toolsRect.left).toBeGreaterThan(search.getBoundingClientRect().right)
    const gapToCards = order.getBoundingClientRect().top - toolsRect.bottom
    expect(gapToCards).toBeGreaterThan(0)
    expect(gapToCards).toBeLessThanOrEqual(32)
    expect(order.getBoundingClientRect().top).toBeLessThanOrEqual(380)
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390)

    await userEvent.click(tools)
    await nextFrames(2)
    for (const label of ['QBE', 'View']) {
      expect(findButton(host, label).getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    }
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390)
  })
})
