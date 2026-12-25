// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { browseResponse, createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { tone } from '@tamesystems/rondo-ui'

import {
  HELD_ORDERS_STACK,
  LOT_TRANSFER_STACK,
  StackRenderer,
  type StackBlock,
  type StackSpec,
} from './index.ts'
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

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function buttonNamed(scope: ParentNode, label: string): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === label,
  )
}

function clickButton(scope: ParentNode, label: string): void {
  const button = buttonNamed(scope, label)
  if (!button) {
    throw new Error(`Button "${label}" not found`)
  }
  button.click()
}

const OFFLINE_NOTE = 'Device is offline — writes queue locally.'
const QUEUED_REPLY = 'Queued on this simulated device. Nothing was sent to JD Edwards.'

describe('Wave R6-1: an offline-queued write never reads as a JD Edwards success', () => {
  function mountLotTransfer(initialNote: string | undefined, reply: string) {
    const container = document.createElement('div')
    document.body.append(container)
    const { client, calls } = createFakeOrchestrationClient(() => ({
      jde__status: 'SUCCESS',
      jde__simpleMessage: reply,
    }))
    const runtimeEnv = createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })
    const root = createRoot(container)
    const render = (offlineNote: string | undefined) => {
      root.render(
        <StackRenderer
          effectMode="live"
          spec={LOT_TRANSFER_STACK}
          viewport="handheld"
          runtimeEnv={runtimeEnv}
          enterpriseOne={{ client, user: { userId: 'JDOE', environment: 'JDV920' } }}
          offlineNote={offlineNote}
        />,
      )
      root.flush()
    }
    render(initialNote)
    const fill = (id: string, value: string) => {
      const input = container.querySelector<HTMLInputElement>(`#${id}`)!
      input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
      root.flush()
    }
    fill('lot', 'LOT-2291')
    fill('item', '220-BIKE-FRAME')
    fill('from', 'A-01-04')
    fill('to', 'LINE-3')
    fill('quantity', '24')
    const confirmPost = async () => {
      clickButton(container, 'Post transfer')
      root.flush()
      clickButton(container.querySelector('dialog')!, 'Post transfer')
      await flushMicrotasks()
      root.flush()
    }
    /** The outcome banner: its headline, its guidance and the fill of its tone icon. */
    const outcome = () => {
      const banner = [...container.querySelectorAll<HTMLElement>('[role="status"]')].find((el) =>
        el.textContent?.includes('Post transfer'),
      )
      const [headline, guidance] = banner?.children[1]?.children ?? []
      return {
        headline: headline?.textContent,
        guidance: guidance?.textContent,
        icon: banner?.querySelector('svg')?.getAttribute('fill'),
      }
    }
    return { container, root, render, calls, confirmPost, outcome }
  }

  it('shows a write confirmed while the device is offline as queued locally in the warning tone, and keeps it so after the device reconnects', async () => {
    const stack = mountLotTransfer(OFFLINE_NOTE, QUEUED_REPLY)
    await stack.confirmPost()
    expect(stack.calls).toHaveLength(1)

    const queued = {
      headline: 'Post transfer queued locally',
      guidance: QUEUED_REPLY,
      icon: tone.warning.icon,
    }
    expect(stack.outcome()).toEqual(queued)
    expect(stack.container.textContent).not.toContain('Post transfer succeeded')
    expect(tone.warning.icon).not.toBe(tone.success.icon)

    // The device reconnects: the same notice still says the write was only queued.
    stack.render(undefined)
    expect(stack.outcome()).toEqual(queued)
    expect(stack.container.textContent).not.toContain('Post transfer succeeded')

    // The next write goes out online and reads as a JD Edwards success again.
    await stack.confirmPost()
    expect(stack.calls).toHaveLength(2)
    expect(stack.outcome()).toEqual({
      headline: 'Post transfer succeeded',
      guidance: QUEUED_REPLY,
      icon: tone.success.icon,
    })
    stack.root.dispose()
  })

  it('keeps a success JD Edwards confirmed while online green when the device goes offline afterwards', async () => {
    const stack = mountLotTransfer(undefined, 'Transfer posted.')
    await stack.confirmPost()
    const posted = {
      headline: 'Post transfer succeeded',
      guidance: 'Transfer posted.',
      icon: tone.success.icon,
    }
    expect(stack.outcome()).toEqual(posted)

    stack.render(OFFLINE_NOTE)
    expect(stack.outcome()).toEqual(posted)
    stack.root.dispose()
  })

  it('leaves a script that writes nothing to JD Edwards green while the device is offline', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const { client } = createFakeOrchestrationClient(() =>
      browseResponse('fs_DATABROWSE_F4201', [{ F4201_DOCO: '240118', F4201_OTOT: '14850.00' }]),
    )
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={HELD_ORDERS_STACK}
        runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
        enterpriseOne={{ client, user: { userId: 'JDOE', environment: 'JDV920' } }}
        offlineNote={OFFLINE_NOTE}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Summarize held total')
    const banner = await vi.waitFor(() => {
      root.flush()
      const found = [...container.querySelectorAll<HTMLElement>('[role="status"]')].find((el) =>
        el.textContent?.includes('Summarize held total'),
      )
      expect(found).toBeDefined()
      return found!
    })
    expect(banner.children[1]?.children[0]?.textContent).toBe('Summarize held total succeeded')
    expect(banner.querySelector('svg')?.getAttribute('fill')).toBe(tone.success.icon)
    root.dispose()
  })
})

const AUDIT_COLUMNS = [
  { key: 'when', label: 'When' },
  { key: 'user', label: 'User' },
  { key: 'event', label: 'Event' },
]

function auditRows(count: number): Record<string, string>[] {
  return Array.from({ length: count }, (_unused, index) => ({
    when: `2026-12-${String(index + 1).padStart(2, '0')} 08:15`,
    user: index % 2 === 0 ? 'SYSTEM' : 'ATLAS_BA',
    event: `Hold event ${index + 1}`,
  }))
}

type TableBlockSpec = Extract<StackBlock, { kind: 'table' }>

/** One audit table, on the first card or on a card that `Open audit` shows in a drawer. */
function makeTableSpec(
  table: Partial<TableBlockSpec>,
  rows: number,
  placement: 'card' | 'drawer' = 'card',
): StackSpec {
  const auditTable: TableBlockSpec = {
    kind: 'table',
    id: 'audit-table',
    title: 'Audit trail',
    rowsPath: 'audit',
    columns: AUDIT_COLUMNS,
    ...table,
  }
  const openAudit: StackBlock = {
    kind: 'actions',
    id: 'open',
    buttons: [
      {
        id: 'open-audit',
        label: 'Open audit',
        actions: [{ type: 'navigate', cardId: 'audit', presentation: 'drawer' }],
      },
    ],
  }
  return {
    version: 1,
    meta: { id: 'r6-1-table', title: 'Hold audit' },
    orchestrations: {
      ack: { name: 'ORCH_ACK', label: 'Acknowledge', mode: 'mutation', inputFormat: 'inputs' },
    },
    initialState: { audit: auditRows(rows) },
    initialCard: placement === 'card' ? 'audit' : 'orders',
    cards: [
      { id: 'orders', title: 'Orders', blocks: [openAudit] },
      { id: 'audit', title: 'Hold audit', blocks: [auditTable] },
    ],
  }
}

function mountSpec(spec: StackSpec, viewport: 'desktop' | 'handheld') {
  const container = document.createElement('div')
  document.body.append(container)
  const { client } = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' }))
  const root = createRoot(container)
  root.render(
    <StackRenderer
      effectMode="live"
      spec={spec}
      viewport={viewport}
      runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
      enterpriseOne={{ client, user: { userId: 'JDOE', environment: 'JDV920' } }}
    />,
  )
  root.flush()
  return { container, root }
}

/** Mounts the audit table in its drawer and returns the drawer. */
function mountAuditDrawer(table: Partial<TableBlockSpec>, rows: number) {
  const { container, root } = mountSpec(makeTableSpec(table, rows, 'drawer'), 'desktop')
  clickButton(container, 'Open audit')
  root.flush()
  const drawer = container.querySelector<HTMLElement>('[role="dialog"][aria-label="Hold audit"]')!
  return { drawer, root }
}

/** The grid tools a table shows, by their visible words with any row count dropped. */
function gridTools(container: HTMLElement): string[] {
  return [...container.querySelectorAll('button')]
    .map((button) => button.textContent?.trim().replace(/ \(\d+\)$/, '') ?? '')
    .filter((label) => ['QBE', 'View', 'Excel', 'CSV', 'Tools', 'Previous', 'Next'].includes(label))
}

describe('Wave R6-1: a short read-only table in a drawer drops the grid toolbar', () => {
  it('renders a ten-row audit trail with every row and no search, QBE, View, export or pager', () => {
    const { drawer, root } = mountAuditDrawer({ pageSize: 4 }, 10)
    expect(gridTools(drawer)).toEqual([])
    expect(drawer.querySelector('input[type="search"]')).toBeNull()
    expect([...drawer.querySelectorAll('h3')].map((title) => title.textContent)).toContain(
      'Audit trail',
    )
    expect(drawer.querySelectorAll('tbody tr')).toHaveLength(10)
    expect(drawer.textContent).toContain('ATLAS_BA')
    root.dispose()
  })

  it.each<[string, Partial<TableBlockSpec>, number]>([
    ['an eleventh row', {}, 11],
    ['search asked for', { searchable: true }, 3],
    ['sorting asked for', { sortable: true }, 3],
    ['export asked for', { exportable: true }, 3],
    ['a QBE row asked for', { qbeRow: true }, 3],
    ['a filter', { filterField: 'user' }, 3],
    ['rows that can be added', { allowAddRow: true }, 3],
    [
      'an editable column',
      { columns: [...AUDIT_COLUMNS, { key: 'note', label: 'Note', editable: true }] },
      3,
    ],
    ['a bulk action', { bulkAction: { label: 'Acknowledge', binding: 'ack', inputs: {} } }, 3],
  ])('keeps the grid toolbar in a drawer with %s', (_name, table, rows) => {
    const { drawer, root } = mountAuditDrawer(table, rows)
    expect(gridTools(drawer)).toEqual(expect.arrayContaining(['View', 'Excel', 'CSV']))
    root.dispose()
  })

  it('pages a longer drawer table as before', () => {
    const { drawer, root } = mountAuditDrawer({ pageSize: 4 }, 11)
    expect(drawer.querySelectorAll('tbody tr')).toHaveLength(4)
    expect(gridTools(drawer)).toEqual(expect.arrayContaining(['Previous', 'Next']))
    root.dispose()
  })

  it('keeps search, the grid tools and the pager on the same short table outside a drawer', () => {
    const { container, root } = mountSpec(makeTableSpec({ pageSize: 4 }, 10), 'desktop')
    expect(gridTools(container)).toEqual(['QBE', 'View', 'Excel', 'CSV', 'Previous', 'Next'])
    expect(container.querySelector('input[type="search"]')).not.toBeNull()
    expect(container.querySelectorAll('tbody tr')).toHaveLength(4)
    root.dispose()
  })
})

describe('Wave R6-1: a handheld table folds its grid tools behind Tools', () => {
  const searchable = { searchable: true, sortable: true, filterField: 'user', filterLabel: 'User' }

  it('shows search, the filter and a collapsed Tools button first, and the grid tools once Tools is pressed', () => {
    const { container, root } = mountSpec(makeTableSpec(searchable, 12), 'handheld')
    expect(gridTools(container)).toEqual(['Tools'])
    expect(container.querySelector('input[type="search"]')).not.toBeNull()
    const tools = buttonNamed(container, 'Tools')!
    expect(tools.getAttribute('aria-expanded')).toBe('false')
    expect(tools.getAttribute('aria-label')).toBe('Show table tools for Audit trail')

    tools.click()
    root.flush()
    expect(gridTools(container)).toEqual(['Tools', 'QBE', 'View', 'Excel', 'CSV'])
    expect(buttonNamed(container, 'Tools')!.getAttribute('aria-expanded')).toBe('true')

    clickButton(container, 'Tools')
    root.flush()
    expect(gridTools(container)).toEqual(['Tools'])
    root.dispose()
  })

  it('leaves the desktop toolbar open with no Tools button', () => {
    const { container, root } = mountSpec(makeTableSpec(searchable, 12), 'desktop')
    expect(gridTools(container)).toEqual(['QBE', 'View', 'Excel', 'CSV'])
    root.dispose()
  })
})

function makeHoldDrawerSpec(change: { readonly confirm?: boolean } = {}): StackSpec {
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
    initialState: { orders: [{ order: '240118', hold: 'M1' }], selected: undefined },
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
            rowActionLabel: 'Review',
            rowActions: [{ type: 'navigate', cardId: 'hold', presentation: 'drawer' }],
            columns: [
              { key: 'order', label: 'Order' },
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
                    confirm: change.confirm ?? true,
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

describe('Wave R6-1: a drawer names what its confirmed write touches', () => {
  const CUE = 'Writes F4201, F4211 · you confirm'

  it('shows the write footprint in the desktop drawer footer beside the mutation button, and none on the desktop card', () => {
    const { container, root } = mountSpec(makeHoldDrawerSpec(), 'desktop')
    expect(container.textContent).not.toContain(CUE)
    clickButton(container, 'Review')
    root.flush()
    const footer = container.querySelector('[role="dialog"][aria-label="Order hold"] footer')!
    const release = buttonNamed(footer, 'Release order hold')!
    expect(release.nextElementSibling?.tagName).toBe('P')
    expect(release.nextElementSibling?.textContent).toBe(CUE)
    expect(container.textContent?.match(/you confirm/g)).toHaveLength(1)
    root.dispose()
  })

  it('shows no footprint in the drawer for a write that asks for no confirmation', () => {
    const base = makeHoldDrawerSpec({ confirm: false })
    const {
      confirmTitle: _title,
      confirmMessage: _message,
      ...binding
    } = base.orchestrations['releaseHold']!
    const { container, root } = mountSpec(
      { ...base, orchestrations: { releaseHold: binding } },
      'desktop',
    )
    clickButton(container, 'Review')
    root.flush()
    expect(
      container.querySelector('[role="dialog"][aria-label="Order hold"] footer'),
    ).not.toBeNull()
    expect(container.textContent).not.toContain('you confirm')
    root.dispose()
  })
})

describe('Wave R6-1: sample copy', () => {
  function findBlocks(blocks: readonly StackBlock[]): StackBlock[] {
    return blocks.flatMap((block) =>
      block.kind === 'section' ? [block, ...findBlocks(block.blocks)] : [block],
    )
  }

  it('marks an open M1 margin hold as a warning, never as a failure', () => {
    const table = HELD_ORDERS_STACK.cards
      .flatMap((card) => findBlocks(card.blocks))
      .find((block): block is TableBlockSpec => block.kind === 'table')!
    const hold = table.columns.find((column) => column.key === 'F4201_HOLD')!
    expect(hold.toneMap).toEqual({ C1: 'warning', M1: 'warning', A1: 'info' })
  })

  it('labels the lot transfer locations From location and To location', () => {
    const form = LOT_TRANSFER_STACK.cards[0]!.blocks.find(
      (block): block is Extract<StackBlock, { kind: 'form' }> => block.kind === 'form',
    )!
    expect(form.fields.map((field) => field.label)).toEqual([
      'Lot',
      'Item',
      'From location',
      'To location',
      'Quantity',
    ])
  })
})
