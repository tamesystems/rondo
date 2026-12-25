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

const disposers: (() => void)[] = []

afterEach(async () => {
  for (const dispose of disposers.splice(0)) {
    dispose()
  }
  document.body.innerHTML = ''
  document.body.style.margin = ''
  await page.viewport(1280, 800)
})

/** A table-led app: a card description, then hold code chips, search and the grid tools. */
const HELD_QUEUE_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'held-queue', title: 'Held order queue', subtitle: 'Review held sales orders' },
  orchestrations: {},
  initialState: {
    orders: Array.from({ length: 12 }, (_unused, index) => ({
      order: String(240118 + index),
      customer: `Customer ${4242 + index}`,
      hold: index % 2 === 0 ? 'M1' : 'C1',
    })),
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

/** Offline host whose catalog holds the one held order queue app. */
function heldQueueHost(): EnterpriseOne {
  const base = createOfflinePlayerHost('JDOE')
  const { stackListForm, stackListOrchestration, stackSpecOrchestration } =
    DEFAULT_STACK_CATALOG_CONFIG
  const rowset = [
    {
      F55STACKS_KY: HELD_QUEUE_SPEC.meta.id,
      F55STACKS_DL01: HELD_QUEUE_SPEC.meta.title,
      F55STACKS_DESC: HELD_QUEUE_SPEC.meta.subtitle,
      F55STACKS_CAT: 'Order Management',
      F55STACKS_OBNM: 'STACK|HELD_QUEUE',
      F55STACKS_MODE: 'QUERY',
      F55STACKS_OBJ: 'P4210 · Reads F4201',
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
          return { text: JSON.stringify(HELD_QUEUE_SPEC) }
        }
        return base.client.invoke(name, payload)
      },
    },
  }
}

describe('Wave R6-1: Rondo Player phone table in real Chromium', () => {
  it('starts the first order card within 380px of the top of a 390x844 phone by folding the grid tools behind Tools', async () => {
    await page.viewport(390, 844)
    document.body.style.margin = '0'
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StackPlayerApp enterpriseOne={heldQueueHost()} embedded={false} />)
    root.flush()
    disposers.push(() => root.dispose())
    const buttons = (label: string) =>
      [...container.querySelectorAll<HTMLButtonElement>('button')].filter(
        (button) => button.textContent?.trim() === label,
      )
    await waitUntil(() => buttons('Open').length > 0)
    buttons('Open')[0]!.click()
    await waitUntil(() => container.textContent?.includes('240118') === true)
    await nextFrames(4)

    expect(container.querySelector('[data-e1-viewport]')?.getAttribute('data-e1-viewport')).toBe(
      'handheld',
    )
    const firstOrder = [...container.querySelectorAll<HTMLElement>('*')].find(
      (el) => el.children.length === 0 && el.textContent === '240118',
    )!
    expect(firstOrder.getBoundingClientRect().top).toBeLessThanOrEqual(380)
    expect(buttons('Tools')).toHaveLength(1)
    expect(container.querySelector('input[type="search"]')).not.toBeNull()
    for (const label of ['QBE', 'View', 'Excel (12)', 'CSV (12)']) {
      expect(buttons(label), label).toHaveLength(0)
    }
    expect(container.scrollWidth).toBeLessThanOrEqual(container.clientWidth + 1)
  })
})
