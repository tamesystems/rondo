import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { page } from 'vite-plus/test/browser'

import type { EnterpriseOne, OrchestrationPayload } from '@tamesystems/rondo-host'
import { DEFAULT_STACK_CATALOG_CONFIG, type StackSpec } from '@tamesystems/rondo-stacks/core'

import { StackPlayerApp } from './App.tsx'
import { createOfflinePlayerHost } from './dev-mock.ts'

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

const THEME_STORAGE_KEY = 'e1-pages.theme.v1'
const disposers: (() => void)[] = []

afterEach(async () => {
  for (const dispose of disposers.splice(0)) {
    dispose()
  }
  localStorage.removeItem(THEME_STORAGE_KEY)
  document.body.innerHTML = ''
  document.body.style.margin = ''
  await page.viewport(1280, 800)
})

/** A write app with the longest header the Player shows: a long title, a two-line subtitle and three JDE objects. */
function exceptionQueueSpec(holdCodes: readonly string[]): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'exception-queue',
      title: 'Operational Exception Queue',
      subtitle:
        'Review held sales orders, compare credit limits and release approved holds for the branch',
    },
    orchestrations: {},
    initialState: {
      orders: Array.from({ length: 12 }, (_unused, index) => ({
        order: String(240118 + index),
        customer: `Customer ${4242 + index}`,
        hold: holdCodes[index % holdCodes.length],
      })),
      selected: undefined,
    },
    initialCard: 'orders',
    cards: [
      {
        id: 'orders',
        title: 'Held orders',
        description: 'Review each held sales order and release the ones your branch has approved.',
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
            rowActionLabel: 'Review hold',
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

/** Offline host whose catalog holds the one exception queue app. */
function exceptionQueueHost(spec: StackSpec): EnterpriseOne {
  const base = createOfflinePlayerHost('JDOE')
  const { stackListForm, stackListOrchestration, stackSpecOrchestration } =
    DEFAULT_STACK_CATALOG_CONFIG
  const rowset = [
    {
      F55STACKS_KY: spec.meta.id,
      F55STACKS_DL01: spec.meta.title,
      F55STACKS_DESC: spec.meta.subtitle,
      F55STACKS_CAT: 'Order Management',
      F55STACKS_OBNM: 'STACK|EXCEPTION_QUEUE',
      F55STACKS_MODE: 'MUTATION',
      F55STACKS_OBJ: 'P4210 · Reads F4201 · Writes F4201, F4211',
    },
  ]
  return {
    ...base,
    client: {
      async invoke(name: string, payload: OrchestrationPayload) {
        if (name === stackListOrchestration) {
          return { ServiceRequest1: { [stackListForm]: { data: { gridData: { rowset } } } } }
        }
        if (name === stackSpecOrchestration) {
          return { text: JSON.stringify(spec) }
        }
        return base.client.invoke(name, payload)
      },
    },
  }
}

function mountPlayer(enterpriseOne: EnterpriseOne) {
  document.body.style.margin = '0'
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(<StackPlayerApp enterpriseOne={enterpriseOne} embedded={false} />)
  root.flush()
  disposers.push(() => root.dispose())
  const buttons = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].filter(
      (button) => button.textContent?.trim() === label,
    )
  return { container, buttons }
}

async function openQueue(width: number, height: number, holdCodes: readonly string[]) {
  await page.viewport(width, height)
  const player = mountPlayer(exceptionQueueHost(exceptionQueueSpec(holdCodes)))
  await waitUntil(() => player.buttons('Open').length > 0)
  player.buttons('Open')[0]!.click()
  await waitUntil(() => player.container.textContent?.includes('240118') === true)
  await nextFrames(4)
  const { container, buttons } = player
  const search = container.querySelector<HTMLInputElement>('input[type="search"]')!
  const tools = buttons('Tools')[0]!
  const all = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
    button.textContent?.startsWith('All'),
  )!
  const lastChip = [...all.parentElement!.querySelectorAll('button')].at(-1)!
  expect(all.parentElement!.querySelectorAll('button')).toHaveLength(holdCodes.length + 1)
  // The first order's card: the widest box that holds order 240118 and not the next order.
  const firstCard = [...container.querySelectorAll<HTMLElement>('*')].find(
    (el) => el.textContent?.includes('240118') === true && !el.textContent.includes('240119'),
  )!
  return { ...player, search, tools, all, lastChip, firstCard }
}

describe('Wave R7-4: the Rondo Player phone queue in real Chromium', () => {
  it('puts search and Tools on the hold code row of a 390x844 phone, so the first order card starts within 380px', async () => {
    const queue = await openQueue(390, 844, ['M1', 'C1'])
    expect(
      queue.container.querySelector('[data-e1-viewport]')?.getAttribute('data-e1-viewport'),
    ).toBe('handheld')
    const search = queue.search.getBoundingClientRect()
    const tools = queue.tools.getBoundingClientRect()
    const all = queue.all.getBoundingClientRect()
    const lastChip = queue.lastChip.getBoundingClientRect()

    // One row: hold code chips, then a search box that takes everything up to Tools.
    expect(search.top).toBe(all.top)
    expect(tools.top).toBe(all.top)
    expect(search.left - lastChip.right, 'gap before search').toBeLessThanOrEqual(8)
    expect(tools.left - search.right, 'gap before Tools').toBeLessThanOrEqual(8)
    expect(tools.right).toBe(390 - 16)
    expect(search.width).toBeGreaterThanOrEqual(104)
    expect([search.height, tools.height, all.height]).toEqual([44, 44, 44])
    expect(queue.search.placeholder).toBe('Search…')

    const card = queue.firstCard.getBoundingClientRect()
    expect(card.top).toBeGreaterThan(tools.bottom)
    expect(card.top).toBeLessThanOrEqual(380)
    expect(queue.container.scrollWidth).toBeLessThanOrEqual(queue.container.clientWidth + 1)

    // Opened, the folded tools take the next row from the left edge and Tools stays where it was.
    queue.tools.click()
    await nextFrames(3)
    expect(queue.buttons('Tools')[0]!.getBoundingClientRect().top).toBe(tools.top)
    expect(queue.buttons('Tools')[0]!.getBoundingClientRect().right).toBe(tools.right)
    const qbe = queue.buttons('QBE')[0]!.getBoundingClientRect()
    expect(qbe.top).toBeGreaterThanOrEqual(tools.bottom)
    expect(qbe.left).toBe(all.left)
    expect(queue.container.scrollWidth).toBeLessThanOrEqual(queue.container.clientWidth + 1)
  })

  it.each([
    [390, 844, ['M1', 'C1', 'A1', 'S1', 'H1']],
    [320, 700, ['M1', 'C1']],
  ] as const)(
    'fills the search row from the left edge to Tools at %ix%i when the hold codes leave no room beside them',
    async (width, height, holdCodes) => {
      const queue = await openQueue(width, height, holdCodes)
      const search = queue.search.getBoundingClientRect()
      const tools = queue.tools.getBoundingClientRect()
      const all = queue.all.getBoundingClientRect()
      expect(search.top).toBeGreaterThanOrEqual(queue.lastChip.getBoundingClientRect().bottom)
      // No dead gap: the search box starts under the first chip and ends at Tools.
      expect(search.left - all.left, 'space left of search').toBeLessThanOrEqual(1)
      expect(tools.top).toBe(search.top)
      expect(tools.left - search.right, 'gap before Tools').toBeLessThanOrEqual(8)
      expect(tools.right).toBe(width - 16)
      expect(queue.container.scrollWidth).toBeLessThanOrEqual(queue.container.clientWidth + 1)
    },
  )
})

describe('Wave R7-4: the Rondo Player dark theme in real Chromium', () => {
  it('turns the page root dark with the theme, so the viewport scrollbar is not left white', async () => {
    await page.viewport(1280, 800)
    const { container } = mountPlayer(createOfflinePlayerHost('JDOE'))
    await nextFrames(3)
    const rootScheme = () => getComputedStyle(document.documentElement).colorScheme
    const toggle = () =>
      container.querySelector<HTMLButtonElement>('button[aria-label^="Switch to"]')!
    expect(rootScheme()).not.toContain('dark')

    expect(toggle().getAttribute('aria-label')).toBe('Switch to Oracle Redwood Dark theme')
    toggle().click()
    await nextFrames(3)
    expect(container.querySelector('[data-theme]')?.getAttribute('data-theme')).toBe('dark')
    expect(rootScheme()).toContain('dark')

    // Past high contrast and back to light, the root is light again.
    toggle().click()
    await nextFrames(3)
    expect(rootScheme()).not.toContain('dark')
    toggle().click()
    await nextFrames(3)
    expect(container.querySelector('[data-theme]')?.getAttribute('data-theme')).toBe('light')
    expect(rootScheme()).not.toContain('dark')
  })
})
