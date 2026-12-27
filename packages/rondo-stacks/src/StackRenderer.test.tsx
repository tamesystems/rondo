// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { browseResponse, createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  buildSessionExecutionEnvelope,
  HELD_ORDERS_STACK,
  LINE_STAGING_STACK,
  LOT_TRANSFER_STACK,
  StackRenderer,
  StackSession,
  type BindingTouchesSpec,
  type PredicateExpr,
  type StackSpec,
} from './index.ts'
import { createStackMutationJournalStore } from './mutation-checkpoint-journal.ts'
import { transactionStepScopeKey } from './mutation-journal.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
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

function clickButton(container: HTMLElement, label: string): void {
  const button = [...container.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === label,
  )
  if (!button) {
    throw new Error(`Button "${label}" not found`)
  }
  button.click()
}

describe('StackRenderer', () => {
  it('runs a multi-card query -> inspect -> confirm -> mutation workflow', async () => {
    const { client, calls } = createFakeOrchestrationClient((call) => {
      if (call.orchestration === 'DEMO_ORCH_HELD_ORDERS_GET') {
        return browseResponse('fs_DATABROWSE_F4201', [
          {
            F4201_DOCO: '240118',
            F4201_DCTO: 'SO',
            F4201_AN8: '4242',
            F4201_MCU: '00030',
            F4201_HOLD: 'C1',
            F4201_OTOT: '14850.00',
          },
        ])
      }
      return { jde__status: 'SUCCESS', jde__simpleMessage: 'Hold released for order 240118.' }
    })

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={HELD_ORDERS_STACK}
        runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
        enterpriseOne={{ client, user: { userId: 'BAUSER', environment: 'JDV920' } }}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(calls[0]?.orchestration).toBe('DEMO_ORCH_HELD_ORDERS_GET')
    expect(container.textContent).toContain('240118')

    clickButton(container, 'Review')
    root.flush()
    expect(container.textContent).toContain('Selected sales order')
    expect(container.textContent).toContain('00030')

    const select = container.querySelector<HTMLSelectElement>('select')!
    select.value = 'CREDIT_APPROVED'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    root.flush()

    clickButton(container, 'Release order hold')
    root.flush()
    expect(container.textContent).toContain('Release sales order hold?')
    expect(calls).toHaveLength(1)

    clickButton(container, 'Release hold')
    await flushMicrotasks()
    root.flush()

    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual({
      orchestration: 'DEMO_ORCH_RELEASE_HOLD',
      payload: {
        inputs: [
          { name: 'Order_Number', value: '240118' },
          { name: 'Order_Type', value: 'SO' },
          { name: 'Release_Reason', value: 'CREDIT_APPROVED' },
        ],
      },
    })
    expect(container.textContent).toContain('Hold released for order 240118.')
    root.dispose()
  })

  it('refuses to run a Stack that violates safety preflight rules', () => {
    const { client, calls } = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' }))
    const broken: StackSpec = {
      ...HELD_ORDERS_STACK,
      cards: [
        {
          ...HELD_ORDERS_STACK.cards[0]!,
          onEnter: [{ type: 'callOrchestration', binding: 'releaseHold', inputs: {} }],
        },
        HELD_ORDERS_STACK.cards[1]!,
      ],
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={broken}
        enterpriseOne={{ client, user: { userId: 'BAUSER', environment: 'JDV920' } }}
      />,
    )
    root.flush()

    expect(container.textContent).toContain('This Stack cannot run')
    expect(calls).toEqual([])
    root.dispose()
  })

  it('blocks submission when the captured gross weight is below tare', async () => {
    const { client, calls } = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' }))
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'scale-check', title: 'Scale Check' },
      initialState: { weight: '150.0001 LB' },
      initialCard: 'main',
      orchestrations: {
        save: { name: 'SAVE_WEIGHT', label: 'Save', mode: 'query', inputFormat: 'inputs' },
      },
      cards: [
        {
          id: 'main',
          title: 'Weigh',
          blocks: [
            {
              kind: 'form',
              id: 'weigh',
              fields: [{ id: 'weight', label: 'Weight', kind: 'scaleWeight', stateKey: 'weight' }],
              actions: [
                {
                  id: 'save',
                  label: 'Save weight',
                  actions: [
                    {
                      type: 'callOrchestration',
                      binding: 'save',
                      inputs: { weight: { $state: 'weight' } },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      root.render(
        <StackRenderer
          effectMode="live"
          spec={spec}
          enterpriseOne={{ client, user: { userId: 'BAUSER', environment: 'JDV920' } }}
        />,
      )
      root.flush()
      clickButton(container, 'Tare')
      root.flush()
      const weightInput = container.querySelector<HTMLInputElement>('#weight')!
      weightInput.value = JSON.stringify({
        grossWeight: 142.5,
        tareWeight: 150.0001,
        netWeight: -7.5001,
        unit: 'LB',
        stable: true,
      })
      weightInput.dispatchEvent(new Event('input', { bubbles: true }))
      root.flush()
      expect(container.querySelector<HTMLInputElement>('#weight')?.value).toContain('-7.5001 LB')
      expect(container.textContent).toContain('Check Scale')
      expect(container.textContent).toContain('Net weight cannot be negative. Re-tare the scale.')
      clickButton(container, 'Save weight')
      await flushMicrotasks()
      expect(calls).toHaveLength(0)
      clickButton(container, 'Tare')
      root.flush()
      clickButton(container, 'Save weight')
      await flushMicrotasks()
      expect(calls).toHaveLength(1)
    } finally {
      root.dispose()
    }
  })

  it('blocks JDE calls and shows inline field errors when required fields are empty', async () => {
    const { client, calls } = createFakeOrchestrationClient(() => ({
      jde__status: 'SUCCESS',
      jde__simpleMessage: 'Saved.',
    }))
    const specWithRequired: StackSpec = {
      version: 1,
      meta: { id: 'required-check', title: 'Required Check' },
      orchestrations: {
        saveItem: {
          name: 'ORCH_SAVE_ITEM',
          label: 'Save item',
          mode: 'query',
          inputFormat: 'inputs',
        },
      },
      initialState: { itemCode: '', reasonCode: '' },
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'form',
              id: 'req-form',
              fields: [
                {
                  id: 'f-item',
                  kind: 'text',
                  label: 'Item number',
                  stateKey: 'itemCode',
                  required: true,
                },
                {
                  id: 'f-reason',
                  kind: 'select',
                  label: 'Reason',
                  stateKey: 'reasonCode',
                  required: true,
                  options: [{ value: 'OK', label: 'Approved' }],
                },
              ],
              actions: [
                {
                  id: 'btn-save',
                  label: 'Save item',
                  variant: 'primary',
                  actions: [{ type: 'callOrchestration', binding: 'saveItem', inputs: {} }],
                },
              ],
            },
          ],
        },
      ],
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={specWithRequired}
        enterpriseOne={{ client, user: { userId: 'BAUSER', environment: 'JDV920' } }}
      />,
    )
    root.flush()

    clickButton(container, 'Save item')
    root.flush()
    const alerts = [...container.querySelectorAll('[role="alert"]')].map((el) => el.textContent)
    expect(alerts).toContain('Enter Item number.')
    expect(alerts).toContain('Choose Reason.')
    expect(calls).toHaveLength(0)

    const input = container.querySelector<HTMLInputElement>('#f-item')!
    input.value = '1001'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    const select = container.querySelector<HTMLSelectElement>('#f-reason')!
    select.value = 'OK'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    root.flush()
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0)

    clickButton(container, 'Save item')
    await flushMicrotasks()
    root.flush()
    expect(calls).toHaveLength(1)
    root.dispose()
  })

  it('supports table search, column sorting, and dynamic JDE dropdown options', async () => {
    const { client } = createFakeOrchestrationClient((call) => {
      if (call.orchestration === 'ORCH_HOLD_CODES') {
        return browseResponse('fs_DATABROWSE_F0005', [
          { F0005_KY: 'C1', F0005_DL01: 'Credit limit' },
          { F0005_KY: 'M1', F0005_DL01: 'Margin review' },
        ])
      }
      return browseResponse('fs_DATABROWSE_F4201', [
        { F4201_DOCO: '240145', F4201_OTOT: '8,420.50' },
        { F4201_DOCO: '240118', F4201_OTOT: '14,850.00' },
      ])
    })

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'table-and-dynamic-select', title: 'Dynamic Options & Table' },
      orchestrations: {
        loadCodes: {
          name: 'ORCH_HOLD_CODES',
          label: 'Load hold codes',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'ServiceRequest1.fs_DATABROWSE_F0005.data.gridData.rowset',
        },
        loadOrders: {
          name: 'ORCH_ORDERS',
          label: 'Load orders',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'ServiceRequest1.fs_DATABROWSE_F4201.data.gridData.rowset',
        },
      },
      initialState: { holdCode: '', holdCodes: [], orders: [] },
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Main',
          onEnter: [
            {
              type: 'callOrchestration',
              binding: 'loadCodes',
              inputs: {},
              targetStateKey: 'holdCodes',
            },
            {
              type: 'callOrchestration',
              binding: 'loadOrders',
              inputs: {},
              targetStateKey: 'orders',
            },
          ],
          blocks: [
            {
              kind: 'form',
              id: 'filter-form',
              fields: [
                {
                  id: 'f-hold',
                  kind: 'select',
                  label: 'Hold code',
                  stateKey: 'holdCode',
                  optionsSource: {
                    rowsPath: 'holdCodes',
                    valueKey: 'F0005_KY',
                    labelKey: 'F0005_DL01',
                  },
                },
              ],
              actions: [],
            },
            {
              kind: 'table',
              id: 'orders-tbl',
              title: 'Held orders',
              rowsPath: 'orders',
              columns: [
                { key: 'F4201_DOCO', label: 'Order' },
                { key: 'F4201_OTOT', label: 'Total' },
              ],
            },
          ],
        },
      ],
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={spec}
        runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
        enterpriseOne={{ client, user: { userId: 'BAUSER', environment: 'JDV920' } }}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()

    // Dynamic dropdown options populated from JDE lookup
    const optionValues = [...container.querySelectorAll('#f-hold option')].map((o) => ({
      value: (o as HTMLOptionElement).value,
      text: o.textContent?.trim(),
    }))
    expect(optionValues).toEqual([
      { value: 'C1', text: 'Credit limit' },
      { value: 'M1', text: 'Margin review' },
    ])

    // Column sorting (numeric ascending then descending on Total)
    const totalSortBtn = [...container.querySelectorAll<HTMLButtonElement>('th button')].find(
      (b) => b.textContent?.trim() === 'Total',
    )!
    totalSortBtn.click()
    root.flush()
    let rows = [...container.querySelectorAll('tbody tr')].map((tr) => tr.textContent)
    expect(rows[0]).toContain('8,420.50')
    expect(rows[1]).toContain('14,850.00')

    totalSortBtn.click()
    root.flush()
    rows = [...container.querySelectorAll('tbody tr')].map((tr) => tr.textContent)
    expect(rows[0]).toContain('14,850.00')
    expect(rows[1]).toContain('8,420.50')

    // Search filters rows cleanly
    const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]')!
    searchInput.value = '240145'
    searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()
    expect(container.querySelectorAll('tbody tr')).toHaveLength(1)
    expect(container.querySelector('[aria-label="Export Held orders to CSV"]')).not.toBeNull()

    root.dispose()
  })

  it('supports KPI metrics, column formatting, pagination, URL deep-links, and multi-row bulk actions', async () => {
    const { client, calls } = createFakeOrchestrationClient((call) => {
      if (call.orchestration === 'ORCH_LIST') {
        return browseResponse('fs_DATABROWSE_F4201', [
          { DOCO: '101', OTOT: '1000' },
          { DOCO: '102', OTOT: '2500' },
          { DOCO: '103', OTOT: '500' },
        ])
      }
      return { jde__status: 'SUCCESS', jde__simpleMessage: 'Approved.' }
    })

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'bulk-and-metrics', title: 'Bulk & Metrics' },
      orchestrations: {
        list: {
          name: 'ORCH_LIST',
          label: 'List',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'ServiceRequest1.fs_DATABROWSE_F4201.data.gridData.rowset',
        },
        approve: {
          name: 'ORCH_APPROVE',
          label: 'Approve order',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmTitle: 'Approve checked orders?',
          confirmMessage: 'Runs in JD Edwards immediately.',
          confirmActionLabel: 'Approve now',
        },
      },
      initialState: { branch: '10', rows: [] },
      urlParams: ['branch'],
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Main',
          onEnter: [
            { type: 'callOrchestration', binding: 'list', inputs: {}, targetStateKey: 'rows' },
          ],
          blocks: [
            {
              kind: 'form',
              id: 'f1',
              fields: [{ id: 'fld-branch', kind: 'text', label: 'Branch', stateKey: 'branch' }],
              actions: [],
            },
            {
              kind: 'metrics',
              id: 'kpis',
              items: [
                {
                  id: 'm1',
                  label: 'Orders',
                  rowsPath: 'rows',
                  aggregate: 'count',
                  format: 'number',
                },
                {
                  id: 'm2',
                  label: 'Total',
                  rowsPath: 'rows',
                  aggregate: 'sum',
                  fieldKey: 'OTOT',
                  format: 'currency',
                },
              ],
            },
            {
              kind: 'table',
              id: 't1',
              title: 'Orders',
              rowsPath: 'rows',
              pageSize: 2,
              columns: [
                { key: 'DOCO', label: 'Order' },
                { key: 'OTOT', label: 'Amount', format: 'currency' },
              ],
              bulkAction: {
                label: 'Approve selected',
                binding: 'approve',
                confirm: true,
                inputs: { Order_Number: { $item: 'DOCO' } },
              },
            },
          ],
        },
      ],
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={spec}
        urlSearch="?branch=99"
        runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
        enterpriseOne={{ client, user: { userId: 'BAUSER', environment: 'JDV920' } }}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()

    // URL deep-link pre-populated branch=99
    expect(container.querySelector<HTMLInputElement>('#fld-branch')!.value).toBe('99')

    // KPI metrics & formatted currency cells
    expect(container.textContent).toContain('$4,000.00')
    expect(container.textContent).toContain('$1,000.00')

    // Pagination: page 1 shows 2 of 3 rows; Next moves to page 2
    expect(container.querySelectorAll('tbody tr')).toHaveLength(2)
    expect(container.textContent).toContain('Page 1 of 2')
    clickButton(container, 'Next')
    root.flush()
    expect(container.querySelectorAll('tbody tr')).toHaveLength(1)
    expect(container.textContent).toContain('103')
    clickButton(container, 'Previous')
    root.flush()

    // Check 2 rows on page 1 and run bulk action with single confirmation
    const cb1 = container.querySelector<HTMLInputElement>('[aria-label="Select row 1"]')!
    const cb2 = container.querySelector<HTMLInputElement>('[aria-label="Select row 2"]')!
    cb1.click()
    root.flush()
    cb2.click()
    root.flush()

    clickButton(container, 'Approve selected (2)')
    root.flush()
    expect(container.textContent).toContain('Approve checked orders?')
    clickButton(container, 'Approve now')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    const approveCalls = calls.filter((c) => c.orchestration === 'ORCH_APPROVE')
    expect(approveCalls).toHaveLength(2)
    expect(container.textContent).toContain('All 2 selected rows succeeded in JD Edwards.')

    root.dispose()
  })

  it('validates textarea maxLength, number min/max bounds, and treats zero as entered (not blank)', async () => {
    const { client, calls } = createFakeOrchestrationClient(async () => ({ ok: true }))
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'num-notes-spec', title: 'Quantity & Notes' },
      orchestrations: {
        save: { name: 'ORCH_SAVE', label: 'Save', mode: 'mutation', inputFormat: 'inputs' },
      },
      initialState: { qty: '', notes: '' },
      initialCard: 'entry',
      cards: [
        {
          id: 'entry',
          title: 'Entry',
          blocks: [
            {
              kind: 'form',
              id: 'f1',
              fields: [
                {
                  id: 'fld-qty',
                  kind: 'number',
                  label: 'Quantity',
                  stateKey: 'qty',
                  required: true,
                  min: 0,
                  max: 10,
                },
                {
                  id: 'fld-notes',
                  kind: 'textarea',
                  label: 'Notes',
                  stateKey: 'notes',
                  maxLength: 5,
                },
              ],
              actions: [
                {
                  id: 'btn-save',
                  label: 'Save now',
                  variant: 'primary',
                  actions: [{ type: 'callOrchestration', binding: 'save', inputs: {} }],
                },
              ],
            },
          ],
        },
      ],
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={spec}
        runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
        enterpriseOne={{ client, user: { userId: 'BAUSER', environment: 'JDV920' } }}
      />,
    )
    root.flush()

    // Blank quantity -> required error
    clickButton(container, 'Save now')
    root.flush()
    expect(container.textContent).toContain('Enter Quantity.')
    expect(calls).toHaveLength(0)

    // Out-of-bounds number & too-long textarea
    const qtyInput = container.querySelector<HTMLInputElement>('#fld-qty')!
    qtyInput.value = '25'
    qtyInput.dispatchEvent(new Event('input', { bubbles: true }))
    const notesArea = container.querySelector<HTMLTextAreaElement>('#fld-notes')!
    notesArea.value = '123456'
    notesArea.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()
    clickButton(container, 'Save now')
    root.flush()
    expect(container.textContent).toContain('Must be at most 10.')
    expect(container.textContent).toContain('Must be at most 5 characters.')
    expect(calls).toHaveLength(0)

    // Zero is valid (not blank) & short note passes
    qtyInput.value = '0'
    qtyInput.dispatchEvent(new Event('input', { bubbles: true }))
    notesArea.value = 'OK'
    notesArea.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()
    clickButton(container, 'Save now')
    await flushMicrotasks()
    root.flush()
    expect(calls).toHaveLength(1)

    root.dispose()
  })

  it('recovers interrupted bulk ledger, retries failed rows only, and runs onSuccess table refresh', async () => {
    const { bulkLedgerScopeKey, createStackMutationJournalStore, createUniqueToken } =
      await import('./mutation-checkpoint-journal.ts')
    let failSecondRowOnce = true
    const { client, calls } = createFakeOrchestrationClient(async ({ orchestration, payload }) => {
      if (orchestration === 'ORCH_REFRESH') {
        return browseResponse('fs_Q', [{ ID: '999', STATUS: 'DONE' }])
      }
      if (orchestration === 'ORCH_APPROVE') {
        const inputs = (payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
        const id = inputs.find((i) => i.name === 'ID')?.value
        if (id === '2' && failSecondRowOnce) {
          failSecondRowOnce = false
          return { jde__status: 'ERROR', message: 'Record locked by another user' }
        }
        return { jde__status: 'SUCCESS' }
      }
      return {}
    })

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'durable-bulk-spec', title: 'Durable Bulk' },
      orchestrations: {
        refresh: {
          name: 'ORCH_REFRESH',
          label: 'Refresh queue',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'ServiceRequest1.fs_Q.data.gridData.rowset',
        },
        approve: {
          name: 'ORCH_APPROVE',
          label: 'Approve',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      initialState: {
        rows: [
          { ID: '1', STATUS: 'OPEN' },
          { ID: '2', STATUS: 'OPEN' },
        ],
      },
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'table',
              id: 't1',
              title: 'Queue',
              rowsPath: 'rows',
              columns: [
                { key: 'ID', label: 'ID' },
                { key: 'STATUS', label: 'Status' },
              ],
              bulkAction: {
                label: 'Approve selected',
                binding: 'approve',
                inputs: { ID: { $item: 'ID' } },
                onSuccess: [
                  {
                    type: 'callOrchestration',
                    binding: 'refresh',
                    inputs: {},
                    targetStateKey: 'rows',
                  },
                ],
              },
            },
          ],
        },
      ],
    }

    const runtimeEnv = createMemoryStackRuntimeEnv('bulk-ui-test', { effectMode: 'live' })
    const enterpriseOne = { client, user: { userId: 'BAUSER', environment: 'JDV920' } }
    const store = createStackMutationJournalStore(runtimeEnv)
    await store.claim({
      scopeKey: bulkLedgerScopeKey('durable-bulk-spec'),
      attemptId: createUniqueToken('bl-att'),
      nextRevision: createUniqueToken('bl-rev'),
      payload: {
        schemaVersion: 2,
        ownerId: 'previous-tab',
        executionEnvelope: buildSessionExecutionEnvelope({
          spec,
          enterpriseOne,
        }),
        specId: 'durable-bulk-spec',
        label: 'Approve selected',
        total: 4,
        completed: 2,
        succeeded: 2,
        failed: 0,
        rowIndex: 1,
        rowKey: '2',
        inputsSummary: 'ID=2',
        resolvedInputs: { ID: '2' },
      },
      stepIndex: 0,
      steps: [],
      message: 'Interrupted mid-run.',
      nowMs: Date.now(),
    })

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={spec}
        runtimeEnv={runtimeEnv}
        enterpriseOne={enterpriseOne}
      />,
    )
    root.flush()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    // Recovered bulk ledger banner shown on mount & requires explicit manual check
    expect(container.textContent).toContain('was interrupted (2 of 4 rows processed)')
    clickButton(container, 'Confirmed in JD Edwards — clear notice')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).not.toContain('was interrupted')

    // Select both rows and run: row 1 succeeds, row 2 fails -> Retry failed rows (1) appears
    container.querySelector<HTMLInputElement>('[aria-label="Select row 1"]')!.click()
    root.flush()
    container.querySelector<HTMLInputElement>('[aria-label="Select row 2"]')!.click()
    root.flush()
    clickButton(container, 'Approve selected (2)')
    await flushMicrotasks()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('1 succeeded, 1 failed out of 2 selected rows.')
    expect(container.textContent).toContain('Retry failed rows (1)')

    // Click Retry failed rows (1): only row 2 runs, succeeds, and triggers ORCH_REFRESH!
    clickButton(container, 'Retry failed rows (1)')
    await flushMicrotasks()
    await flushMicrotasks()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(calls.filter((c) => c.orchestration === 'ORCH_APPROVE')).toHaveLength(3)
    expect(calls.filter((c) => c.orchestration === 'ORCH_REFRESH')).toHaveLength(1)
    expect(container.textContent).toContain('999')
    expect(container.textContent).toContain('All 1 selected row succeeded in JD Edwards.')

    root.dispose()
  })

  it('stops bulk execution on OutcomeUnknownError and Retry failed rows never re-sends the unconfirmed row', async () => {
    const { OutcomeUnknownError } = await import('@tamesystems/rondo-host')
    let row1FailedOnce = true
    const sentIds: string[] = []
    const { client } = createFakeOrchestrationClient(async ({ payload }) => {
      const inputs = (payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
      const id = inputs.find((i) => i.name === 'ID')?.value ?? ''
      sentIds.push(id)
      if (id === 'R1' && row1FailedOnce) {
        row1FailedOnce = false
        return { jde__status: 'ERROR', message: 'Row 1 rejected' }
      }
      if (id === 'R2') {
        throw new OutcomeUnknownError('AIS connection dropped on Row 2')
      }
      return { jde__status: 'SUCCESS' }
    })

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'stop-unknown-retry-spec', title: 'Stop Unknown Retry' },
      orchestrations: {
        approve: {
          name: 'ORCH_APPROVE',
          label: 'Approve',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      initialState: {
        rows: [{ ID: 'R1' }, { ID: 'R2' }, { ID: 'R3' }],
      },
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'table',
              id: 't1',
              title: 'Queue',
              rowsPath: 'rows',
              columns: [{ key: 'ID', label: 'ID' }],
              bulkAction: {
                label: 'Approve batch',
                binding: 'approve',
                inputs: { ID: { $item: 'ID' } },
              },
            },
          ],
        },
      ],
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={spec}
        runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
        enterpriseOne={{ client, user: { userId: 'BAUSER', environment: 'JDV920' } }}
      />,
    )
    root.flush()

    container.querySelector<HTMLInputElement>('[aria-label="Select row 1"]')!.click()
    root.flush()
    container.querySelector<HTMLInputElement>('[aria-label="Select row 2"]')!.click()
    root.flush()
    container.querySelector<HTMLInputElement>('[aria-label="Select row 3"]')!.click()
    root.flush()
    clickButton(container, 'Approve batch (3)')
    await flushMicrotasks()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    // Stopped at Row 2 (OutcomeUnknownError), never touched Row 3!
    expect(sentIds).toEqual(['R1', 'R2'])
    expect(container.textContent).toContain('Approve batch stopped at row 2 of 3')
    expect(container.textContent).toContain('Key: R2')
    expect(container.textContent).toContain('Retry failed rows (1)')

    // Explicitly confirm the frozen unconfirmed row (never silent dismiss), then retry failed rows: ONLY R1 is sent, NEVER R2!
    clickButton(container, 'Verified absent in JD Edwards — clear notice')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Retry failed rows (1)')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(sentIds).toEqual(['R1', 'R2', 'R1'])
    expect(container.textContent).toContain('All 1 selected row succeeded in JD Edwards.')

    root.dispose()
  })

  it('lets operators enter a missing JD Edwards document number and continue a paused transaction without resending', async () => {
    const calls: { orchestration: string; payload: unknown }[] = []
    const { client } = createFakeOrchestrationClient(async ({ orchestration, payload }) => {
      calls.push({ orchestration, payload })
      if (orchestration === 'ORCH_CREATE_LINE') {
        // Confirmed in JDE, but response omits the required serverId at docNumber
        return { jde__status: 'SUCCESS' }
      }
      return { jde__status: 'SUCCESS', finalized: true }
    })

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'missing-id-ui-repair-spec', title: 'Missing ID Repair UI' },
      orchestrations: {
        createLine: {
          name: 'ORCH_CREATE_LINE',
          label: 'Create Line',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
        finalize: {
          name: 'ORCH_FINALIZE',
          label: 'Finalize Order',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      transactions: {
        createAndFinalize: {
          label: 'Create and Finalize',
          steps: [
            {
              id: 'lines',
              label: 'Create lines',
              kind: 'forEach',
              rowsPath: 'lines',
              itemKeyFields: ['lineNo'],
              tempIdField: 'lineNo',
              binding: 'createLine',
              inputs: { lineNo: { $item: 'lineNo' } },
              serverIdPath: 'docNumber',
            },
            {
              id: 'finish',
              label: 'Finalize order',
              kind: 'orchestration',
              binding: 'finalize',
              inputs: { doc: { $step: 'lines.idMap.L1' } },
            },
          ],
        },
      },
      initialState: { lines: [{ lineNo: 'L1' }] },
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'actions',
              id: 'a1',
              buttons: [
                {
                  id: 'run-order',
                  label: 'Run order',
                  variant: 'primary',
                  actions: [
                    { type: 'runTransaction', transactionId: 'createAndFinalize', confirm: true },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={spec}
        runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
        enterpriseOne={{ client, user: { userId: 'BAUSER', environment: 'JDV920' } }}
      />,
    )
    root.flush()

    clickButton(container, 'Run order')
    root.flush()
    clickButton(container, 'Create and Finalize')
    await new Promise((r) => setTimeout(r, 30))
    root.flush()

    expect(calls.map((c) => c.orchestration)).toEqual(['ORCH_CREATE_LINE'])
    expect(container.textContent).toContain('Paused — enter confirmed number from JD Edwards')
    expect(container.textContent).toContain('Document number from JD Edwards')
    expect(container.textContent).not.toContain('repair this receipt')

    const inputEl = container.querySelector<HTMLInputElement>('input[id^="journal-repair-"]')
    expect(inputEl).not.toBeNull()
    inputEl!.value = 'DOC-7741'
    inputEl!.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()

    clickButton(container, 'Save and continue')
    await new Promise((r) => setTimeout(r, 30))
    root.flush()

    // Step 2 (ORCH_FINALIZE) depends on the newly repaired DOC-7741, so continuing opens
    // WYSIWYS confirmation showing the resolved document number before dispatching!
    expect(container.textContent).toContain('DOC-7741')
    clickButton(container, 'Create and Finalize')
    await new Promise((r) => setTimeout(r, 30))
    root.flush()

    // Never resent ORCH_CREATE_LINE; proceeded straight to ORCH_FINALIZE with repaired ID!
    expect(calls.map((c) => c.orchestration)).toEqual(['ORCH_CREATE_LINE', 'ORCH_FINALIZE'])
    expect(JSON.stringify(calls[1]?.payload)).toContain('DOC-7741')
    expect(container.querySelector('[data-journal-run]')).toBeNull()

    root.dispose()
  })

  it('requires explicit operator verification before attesting an orphaned claim as posted or not posted', async () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'orphan-attest-stack', title: 'Orphan Attest Stack' },
      orchestrations: {},
      initialState: {},
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const { client, calls } = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' }))

    for (const choice of [
      { label: 'It posted — clear claim', verdict: 'confirmed' },
      { label: 'Not posted — discard', verdict: 'absent' },
    ] as const) {
      const env = createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })
      const store = createStackMutationJournalStore(env)
      const scopeKey = transactionStepScopeKey(
        { stackId: spec.meta.id },
        `run-orphan-${choice.verdict}`,
        'postStep',
      )
      const claimed = await store.claim({
        scopeKey,
        attemptId: `att-${choice.verdict}`,
        nextRevision: 'rev-1',
        nowMs: 1_000,
        payload: { label: 'Post order' },
        stepIndex: 0,
        steps: [],
        maxHandoffMs: 30_000,
        settleGraceMs: 30_000,
      })
      await store.settle({
        scopeKey,
        attemptId: claimed.attemptId,
        expectedRevision: claimed.revision,
        nextRevision: 'rev-2',
        status: 'uncertain',
        nowMs: 1_001,
        message: 'Lost connection before reply.',
      })
      const recordedStatuses: string[] = []
      const origSettle = store.settle.bind(store)
      vi.spyOn(store, 'settle').mockImplementation(async (req) => {
        recordedStatuses.push(`${req.status}:${req.message ?? ''}`)
        return origSettle(req)
      })
      const envWithSpy = { ...env, journalStore: store }

      const container = document.createElement('div')
      document.body.append(container)
      const root = createRoot(container)
      root.render(
        <StackRenderer
          effectMode="live"
          spec={spec}
          runtimeEnv={envWithSpy}
          enterpriseOne={{ client, user: { userId: 'BAUSER', environment: 'JDV920' } }}
        />,
      )
      await new Promise((r) => setTimeout(r, 30))
      root.flush()

      expect(container.querySelector('[data-journal-run]')).not.toBeNull()
      expect(container.textContent).toContain(
        'I verified in JD Edwards whether this update already posted',
      )
      const postedBtn = [...container.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === 'It posted — clear claim',
      )
      const discardBtn = [...container.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === 'Not posted — discard',
      )
      expect(postedBtn?.disabled).toBe(true)
      expect(discardBtn?.disabled).toBe(true)
      expect(
        [...container.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Discard'),
      ).toBe(false)

      // Clicking before checking the attestation box leaves the claim intact.
      postedBtn!.click()
      discardBtn!.click()
      await new Promise((r) => setTimeout(r, 20))
      root.flush()
      expect(await store.read(scopeKey)).not.toBeNull()

      // Check the attestation box to enable both verdicts, then attest.
      const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')
      expect(checkbox).not.toBeNull()
      checkbox!.click()
      root.flush()
      expect(postedBtn?.disabled).toBe(false)
      expect(discardBtn?.disabled).toBe(false)

      clickButton(container, choice.label)
      await new Promise((r) => setTimeout(r, 30))
      root.flush()

      expect(await store.read(scopeKey)).toBeNull()
      expect(container.querySelector('[data-journal-run]')).toBeNull()
      expect(recordedStatuses).toEqual([
        expect.stringContaining(
          choice.verdict === 'confirmed'
            ? 'confirmed:Operator confirmed orphaned transaction claim posted in JD Edwards.'
            : 'rejected:Operator verified orphaned transaction claim did not post in JD Edwards and discarded it.',
        ),
      ])
      expect(calls).toEqual([])
      root.dispose()
    }
  })

  it('gives quarantined orphaned claims dedicated copy and a single discard-quarantined action, and refuses omitted verdict in StackSession', async () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'orphan-quarantine-stack', title: 'Orphan Quarantine Stack' },
      orchestrations: {},
      initialState: {},
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const { client, calls } = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' }))
    const env = createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })
    const store = createStackMutationJournalStore(env)
    const scopeKey = transactionStepScopeKey({ stackId: spec.meta.id }, 'run-quarantined', 'step1')
    // Seed a corrupt claim entry so the durable store surfaces it as quarantined.
    await env.storage()!.setItem(scopeKey, '<<<corrupt>>>')
    const quarantined = await store.read(scopeKey)
    expect(quarantined?.status).toBe('quarantined')

    // Session discard without verdict must fail closed and leave the quarantined claim intact.
    const probeSession = new StackSession(() => {}, env)
    probeSession.sync(spec, { client, user: { userId: 'BAUSER', environment: 'JDV920' } })
    await new Promise((r) => setTimeout(r, 25))
    expect(
      await probeSession.discardJournalRun('run-quarantined', {
        expectedEnvelope: probeSession.snapshot.executionEnvelope,
        expectedToken: {
          scopeKey,
          attemptId: quarantined!.attemptId,
          revision: quarantined!.revision,
        },
      }),
    ).toBe(false)
    expect((await store.read(scopeKey))?.status).toBe('quarantined')

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={spec}
        runtimeEnv={env}
        enterpriseOne={{ client, user: { userId: 'BAUSER', environment: 'JDV920' } }}
      />,
    )
    await new Promise((r) => setTimeout(r, 30))
    root.flush()

    expect(container.textContent).toContain(
      'I checked JD Edwards and confirmed this quarantined record can be cleared',
    )
    expect(container.textContent).not.toContain('It posted')
    const clearBtn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Clear quarantined claim',
    )
    expect(clearBtn?.disabled).toBe(true)

    const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    checkbox.click()
    root.flush()
    expect(clearBtn?.disabled).toBe(false)

    clickButton(container, 'Clear quarantined claim')
    await new Promise((r) => setTimeout(r, 30))
    root.flush()

    expect(await store.read(scopeKey)).toBeNull()
    expect(container.querySelector('[data-journal-run]')).toBeNull()
    expect(calls).toEqual([])
    root.dispose()
  })

  it('shows binding touches and resolved record facts in confirmation and names touches.program in recovery', async () => {
    const { client } = createFakeOrchestrationClient((call) => {
      if (call.orchestration === 'DEMO_ORCH_HELD_ORDERS_GET') {
        return browseResponse('fs_DATABROWSE_F4201', [
          {
            F4201_DOCO: '240118',
            F4201_DCTO: 'SO',
            F4201_AN8: '4242',
            F4201_MCU: '00030',
            F4201_HOLD: 'C1',
            F4201_OTOT: '14850.00',
          },
        ])
      }
      if (call.orchestration === 'DEMO_ORCH_RELEASE_HOLD') {
        return { message: 'Timeout from AIS' }
      }
      return {}
    })

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={HELD_ORDERS_STACK}
        runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
        enterpriseOne={{ client, user: { userId: 'JDOE', environment: 'JDV920', role: 'BUYER' } }}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()

    clickButton(container, 'Review')
    root.flush()
    const select = container.querySelector<HTMLSelectElement>('#release-reason')!
    select.value = 'CREDIT_APPROVED'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    root.flush()

    clickButton(container, 'Release order hold')
    root.flush()

    expect(
      container.querySelector('[role="group"][aria-label="JD Edwards objects"]')?.textContent,
    ).toBe('JDE objectsP4210 · Reads F4201 · Writes F4201, F4211')
    const facts = container.querySelector('dl[aria-label="Record details"]')?.textContent
    expect(facts).toContain('Order number240118')
    expect(facts).toContain('Order typeSO')
    expect(facts).toContain('Release reasonCredit override approved')

    // Confirm and trigger an ambiguous reply -> recovery headline names P4210.
    clickButton(container, 'Release hold')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain(
      'Confirm "Release order hold" in P4210 before continuing',
    )
    root.dispose()
  })
})

describe('StackRenderer recovery copy and sample apps (Wave R3-2b)', () => {
  it('words the unconfirmed-update banner plainly and names what its checkbox enables', async () => {
    const { client } = createFakeOrchestrationClient((call) => {
      if (call.orchestration === 'DEMO_ORCH_HELD_ORDERS_GET') {
        return browseResponse('fs_DATABROWSE_F4201', [{ F4201_DOCO: '240118', F4201_DCTO: 'SO' }])
      }
      return call.orchestration === 'DEMO_ORCH_RELEASE_HOLD' ? { message: 'Timeout from AIS' } : {}
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={HELD_ORDERS_STACK}
        runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
        enterpriseOne={{ client, user: { userId: 'JDOE', environment: 'JDV920' } }}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Review')
    root.flush()
    const select = container.querySelector<HTMLSelectElement>('#release-reason')!
    select.value = 'CREDIT_APPROVED'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    root.flush()
    clickButton(container, 'Release order hold')
    root.flush()
    clickButton(container, 'Release hold')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    const banner = container.querySelector('section[aria-label="Reconcile unconfirmed update"]')!
    const text = banner.textContent ?? ''
    expect(text).toContain(
      'Check EnterpriseOne to confirm whether this update completed before sending another.',
    )
    expect(text).not.toContain('this write')
    expect(text).toContain('Tick the box above to enable confirmation buttons')
    expect([...banner.querySelectorAll('button')].at(-1)?.textContent?.trim()).toBe(
      'Copy details for support',
    )
    expect(container.textContent).not.toContain('support bundle')
    root.dispose()
  })

  it('names the tables a confirmed write touches beside its button on HMI and handheld, not desktop', () => {
    const cueOf = (spec: StackSpec, viewport: 'hmi' | 'handheld' | 'desktop') => {
      const container = document.createElement('div')
      document.body.append(container)
      const { client } = createFakeOrchestrationClient(() => ({}))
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
      const cue = [...container.querySelectorAll('p')].find((p) =>
        p.textContent?.startsWith('Writes '),
      )?.textContent
      root.dispose()
      container.remove()
      return cue
    }
    const binding = LINE_STAGING_STACK.orchestrations['postTransfer']!
    const card = LINE_STAGING_STACK.cards[0]!
    /** The sample with its `Post transfer` button or its `postTransfer` service changed. */
    const variant = (change: {
      readonly touches?: BindingTouchesSpec
      readonly confirm?: boolean
      readonly visible?: PredicateExpr
    }): StackSpec => ({
      ...LINE_STAGING_STACK,
      orchestrations: {
        postTransfer: { ...binding, touches: change.touches ?? binding.touches },
      },
      cards: [
        {
          ...card,
          blocks: card.blocks.map((block) =>
            block.kind === 'form'
              ? {
                  ...block,
                  actions: block.actions.map((button) => ({
                    ...button,
                    visible: change.visible,
                    actions: button.actions.map((action) =>
                      action.type === 'callOrchestration'
                        ? { ...action, confirm: change.confirm ?? action.confirm }
                        : action,
                    ),
                  })),
                }
              : block,
          ),
        },
      ],
    })

    expect(cueOf(LINE_STAGING_STACK, 'hmi')).toBe('Writes F4111 · you confirm')
    expect(cueOf(LINE_STAGING_STACK, 'handheld')).toBe('Writes F4111 · you confirm')
    expect(cueOf(LOT_TRANSFER_STACK, 'handheld')).toBe('Writes F4111 · you confirm')
    expect(cueOf(LINE_STAGING_STACK, 'desktop')).toBeUndefined()
    expect(
      cueOf(variant({ touches: { program: 'P4113', writes: ['F4111', 'F41021'] } }), 'hmi'),
    ).toBe('Writes F4111, F41021 · you confirm')
    // No cue without a confirmation step, without declared tables, or for a button that is not shown.
    expect(cueOf(variant({ confirm: false }), 'hmi')).toBeUndefined()
    expect(cueOf(variant({ touches: { program: 'P4113' } }), 'hmi')).toBeUndefined()
    expect(
      cueOf(variant({ visible: { op: 'nonEmpty', value: { $state: 'lotNumber' } } }), 'hmi'),
    ).toBeUndefined()
  })

  it('shows the line status once on the HMI sample and declares what both transfer samples write', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const { client } = createFakeOrchestrationClient(() => ({}))
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={LINE_STAGING_STACK}
        viewport="hmi"
        runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
        enterpriseOne={{ client, user: { userId: 'JDOE', environment: 'JDV920' } }}
      />,
    )
    root.flush()
    expect(container.querySelector('[data-hmi-tag="lineStatus"]')?.textContent).toContain(
      'Line status',
    )
    expect(container.textContent?.match(/Line status/g)).toHaveLength(1)
    for (const spec of [LOT_TRANSFER_STACK, LINE_STAGING_STACK]) {
      expect(spec.orchestrations?.['postTransfer']?.touches, spec.meta.id).toEqual({
        program: 'P4113',
        writes: ['F4111'],
      })
    }
    root.dispose()
  })
})

describe('StackRenderer operator craft (Wave R5-2)', () => {
  function mountLotTransfer(
    props: {
      readonly roles?: readonly string[]
      readonly offlineNote?: string
    } = {},
  ) {
    const container = document.createElement('div')
    document.body.append(container)
    const { client } = createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' }))
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={LOT_TRANSFER_STACK}
        viewport="handheld"
        runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
        enterpriseOne={{ client, user: { userId: 'JDOE', environment: 'JDV920' } }}
        {...props}
      />,
    )
    root.flush()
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
    clickButton(container, 'Post transfer')
    root.flush()
    return { container, root, dialog: container.querySelector('dialog')! }
  }

  it('lists every acting role in the confirmation dialog when the sign-in carries none', () => {
    const two = mountLotTransfer({ roles: ['BUYER', 'ORDER_RELEASE'] })
    const identity = '[role="group"][aria-label="Target environment and user"]'
    expect(two.dialog.querySelector(identity)?.textContent).toBe(
      'EnvironmentJDV920UserJDOERoleBUYER, ORDER_RELEASE',
    )
    two.root.dispose()
    two.container.remove()

    const one = mountLotTransfer({ roles: ['BUYER'] })
    expect(one.dialog.querySelector(identity)?.textContent).toBe(
      'EnvironmentJDV920UserJDOERoleBUYER',
    )
    one.root.dispose()
  })

  it('reads Record details in the form field order, with a camelCase wire key spelled as words', () => {
    const { dialog, root } = mountLotTransfer()
    const facts = [...dialog.querySelectorAll('dl[aria-label="Record details"] > div')].map(
      (row) => [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent],
    )
    expect(facts).toEqual([
      ['Branch plant', 'M30'],
      ['Lot', 'LOT-2291'],
      ['Item', '220-BIKE-FRAME'],
      ['From location', 'A-01-04'],
      ['To location', 'LINE-3'],
      ['Quantity', '24'],
    ])
    expect(dialog.textContent).not.toContain('BranchPlant')
    root.dispose()
  })

  it('shows the offline note inside the confirmation dialog, above the question, only when one is given', () => {
    const offline = mountLotTransfer({
      offlineNote: 'Offline · 2 queued. This transfer posts when the device reconnects.',
    })
    const note = offline.dialog.querySelector<HTMLElement>('section[aria-label="Offline status"]')
    expect(note?.textContent).toBe(
      'Offline · 2 queued. This transfer posts when the device reconnects.',
    )
    expect(note?.querySelector('[role="status"]')).not.toBeNull()
    const question = [...offline.dialog.querySelectorAll('p')].find((p) =>
      p.textContent?.startsWith('Move 24 of lot LOT-2291'),
    )!
    expect(
      note!.compareDocumentPosition(question) & Node.DOCUMENT_POSITION_FOLLOWING,
      'note comes before the question',
    ).toBeTruthy()
    const confirm = [...offline.dialog.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Post transfer',
    )!
    expect(
      note!.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING,
      'note comes before the confirm button',
    ).toBeTruthy()
    offline.root.dispose()
    offline.container.remove()

    const online = mountLotTransfer()
    expect(online.dialog.querySelector('section[aria-label="Offline status"]')).toBeNull()
    expect(online.dialog.textContent).not.toContain('Offline')
    online.root.dispose()
  })

  async function mountHeldOrders(props: {
    readonly release: unknown
    readonly onActivityControl?: (count: number, open: () => void) => void
  }) {
    const { client } = createFakeOrchestrationClient((call) => {
      if (call.orchestration === 'DEMO_ORCH_HELD_ORDERS_GET') {
        return browseResponse('fs_DATABROWSE_F4201', [{ F4201_DOCO: '240118', F4201_DCTO: 'SO' }])
      }
      return call.orchestration === 'DEMO_ORCH_RELEASE_HOLD' ? props.release : {}
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={HELD_ORDERS_STACK}
        runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
        enterpriseOne={{ client, user: { userId: 'JDOE', environment: 'JDV920' } }}
        onActivityControl={props.onActivityControl}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()
    return { container, root }
  }

  it.each([
    ['a silent HTTP 200 reply', {}, 'JD Edwards replied without confirming the update.'],
    ['a reply carrying a JDE message', { message: 'Timeout from AIS' }, 'Timeout from AIS'],
  ])(
    'shows what was sent and what JD Edwards replied under Technical details in the unconfirmed-update banner after %s',
    async (_name, release, reply) => {
      const { container, root } = await mountHeldOrders({ release })
      clickButton(container, 'Review')
      root.flush()
      const select = container.querySelector<HTMLSelectElement>('#release-reason')!
      select.value = 'CREDIT_APPROVED'
      select.dispatchEvent(new Event('change', { bubbles: true }))
      root.flush()
      clickButton(container, 'Release order hold')
      root.flush()
      clickButton(container, 'Release hold')
      await flushMicrotasks()
      await flushMicrotasks()
      root.flush()

      const banner = container.querySelector<HTMLElement>(
        'section[aria-label="Reconcile unconfirmed update"]',
      )!
      const copy = [...banner.querySelectorAll('button')].at(-1)!
      const details = banner.querySelector('details')!
      const summary = details.querySelector('summary')!
      // The disclosure sits in the banner's button row, straight after Copy details for support.
      expect(copy.textContent?.trim()).toBe('Copy details for support')
      expect(summary.textContent?.trim()).toBe('Technical details')
      expect(copy.nextElementSibling).toBe(details)
      expect(details.open).toBe(false)
      expect(details.querySelector('pre')).toBeNull()
      expect(banner.textContent).not.toContain('DEMO_ORCH_RELEASE_HOLD')

      details.open = true
      details.dispatchEvent(new Event('toggle'))
      root.flush()
      expect(details.open).toBe(true)
      expect(details.querySelector('pre')?.textContent).toBe(
        `Service: DEMO_ORCH_RELEASE_HOLD\nSent: Order_Number=240118, Order_Type=SO, Release_Reason=CREDIT_APPROVED\nReply: ${reply}`,
      )

      details.open = false
      details.dispatchEvent(new Event('toggle'))
      root.flush()
      expect(details.open).toBe(false)
      expect(details.querySelector('pre')).toBeNull()
      root.dispose()
    },
  )

  it('hands the Activity button to a host slot, and keeps its own when no slot is given', async () => {
    const controls: { count: number; open: () => void }[] = []
    const slotted = await mountHeldOrders({
      release: {},
      onActivityControl: (count, open) => controls.push({ count, open }),
    })
    const activityButtons = (container: HTMLElement) =>
      [...container.querySelectorAll('button')].filter((b) =>
        b.textContent?.trim().startsWith('Activity ('),
      )
    expect(controls.map((control) => control.count)).toEqual([1])
    expect(activityButtons(slotted.container)).toHaveLength(0)
    expect(slotted.container.textContent).not.toContain('Session activity log')
    controls[0]!.open()
    slotted.root.flush()
    expect(slotted.container.textContent).toContain('Session activity log')
    expect(slotted.container.textContent).toContain('DEMO_ORCH_HELD_ORDERS_GET')
    // Clearing the log tells the host the button is no longer needed.
    clickButton(slotted.container, 'Clear log')
    slotted.root.flush()
    expect(controls.map((control) => control.count)).toEqual([1, 0])
    slotted.root.dispose()
    slotted.container.remove()

    const standalone = await mountHeldOrders({ release: {} })
    expect(activityButtons(standalone.container).map((b) => b.textContent?.trim())).toEqual([
      'Activity (1)',
    ])
    standalone.root.dispose()
  })

  it('stops reporting to the host Activity slot once the renderer is unmounted', async () => {
    let reply: (value: unknown) => void = () => {}
    const pending = new Promise((resolve) => {
      reply = resolve
    })
    const counts: number[] = []
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={HELD_ORDERS_STACK}
        runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
        enterpriseOne={{
          client: { invoke: () => pending },
          user: { userId: 'JDOE', environment: 'JDV920' },
        }}
        onActivityControl={(count) => counts.push(count)}
      />,
    )
    root.flush()
    await flushMicrotasks()
    expect(counts).toEqual([])
    // The app is closed while its first query is still in flight.
    root.dispose()
    reply(browseResponse('fs_DATABROWSE_F4201', [{ F4201_DOCO: '240118', F4201_DCTO: 'SO' }]))
    await flushMicrotasks()
    await flushMicrotasks()
    expect(counts).toEqual([])
  })
})
