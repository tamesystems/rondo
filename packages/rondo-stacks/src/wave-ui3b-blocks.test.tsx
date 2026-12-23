// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import { StackRenderer, type StackSpec } from './index.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
const originalInsertRule = Reflect.get(CSSStyleSheet.prototype, 'insertRule') as (
  rule: string,
  index?: number,
) => number
CSSStyleSheet.prototype.insertRule = function safeInsertRule(rule: string, index?: number) {
  try {
    return originalInsertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

afterEach(() => {
  document.body.innerHTML = ''
})

async function flushUi(ms = 30): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

const ORDER_ROWS = [
  { DOCO: 'WO-1', STATUS: 'Open' },
  { DOCO: 'WO-2', STATUS: 'Open' },
  { DOCO: 'WO-3', STATUS: 'Staged' },
  { DOCO: 'WO-4', STATUS: 'Staged' },
  { DOCO: 'WO-5', STATUS: 'Closed' },
]

function makeSpec(options: { readonly rows: readonly object[]; readonly loadOnEnter: boolean }) {
  const spec: StackSpec = {
    version: 1,
    meta: { id: 'ui3b-blocks', title: 'Orders' },
    orchestrations: {
      loadOrders: {
        name: 'ORCH_LOAD_ORDERS',
        label: 'Load Orders',
        mode: 'query',
        inputFormat: 'inputs',
      },
    },
    initialState: { orders: options.rows },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        onEnter: options.loadOnEnter
          ? [{ type: 'callOrchestration', binding: 'loadOrders', inputs: {} }]
          : [],
        blocks: [
          {
            kind: 'table',
            id: 'tbl-orders',
            title: 'Orders',
            rowsPath: 'orders',
            searchable: true,
            columns: [
              { key: 'DOCO', label: 'Order #' },
              { key: 'STATUS', label: 'Status' },
            ],
          },
          {
            kind: 'chart',
            id: 'chart-status',
            title: 'Orders by status',
            rowsPath: 'orders',
            labelKey: 'STATUS',
          },
        ],
      },
    ],
  }
  return spec
}

function mount(spec: StackSpec, reply: () => unknown) {
  const container = document.createElement('div')
  document.body.append(container)
  const { client } = createFakeOrchestrationClient(reply)
  const root = createRoot(container)
  root.render(
    <StackRenderer
      effectMode="live"
      spec={spec}
      enterpriseOne={{ user: { userId: 'OP1', environment: 'JDV920' }, client }}
      runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
    />,
  )
  root.flush()
  return { container, root }
}

function exportLabels(container: HTMLElement): readonly (string | undefined)[] {
  return ['Excel', 'CSV'].map((kind) =>
    container
      .querySelector(`button[aria-label="Export Orders to ${kind}"]`)
      ?.textContent?.replace(/\s+/g, ' ')
      .trim(),
  )
}

describe('Wave UI-3b: table export row counts', () => {
  it('labels the export buttons with the number of rows they will export', async () => {
    const { container, root } = mount(
      makeSpec({ rows: ORDER_ROWS, loadOnEnter: false }),
      () => ({}),
    )
    await flushUi()
    root.flush()
    expect(exportLabels(container)).toEqual(['Excel (5)', 'CSV (5)'])

    // Search narrows the visible rows, and the count follows what would be exported.
    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!
    search.value = 'Staged'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()
    expect(container.querySelectorAll('tbody tr[data-row]')).toHaveLength(2)
    expect(exportLabels(container)).toEqual(['Excel (2)', 'CSV (2)'])
    root.dispose()
  })
})

describe('Wave UI-3b: blocks do not repeat the shared load error', () => {
  it('shows "Not loaded" in each data block under the single failure banner', async () => {
    const { container, root } = mount(makeSpec({ rows: [], loadOnEnter: true }), () => ({
      status: 'ERROR',
      message: 'Unable to read orders',
    }))
    await flushUi()
    root.flush()

    const text = container.textContent ?? ''
    const alerts = [...container.querySelectorAll('[role="alert"]')]
    expect(alerts).toHaveLength(1)
    expect(alerts[0]!.textContent).toContain('Unable to read orders')
    expect(text.split('Not loaded')).toHaveLength(3)
    expect(text).not.toContain('check the error banner above')
    expect(text).not.toContain('No rows to display')
    expect(text).not.toContain('No chart data to display')
    root.dispose()
  })
})
