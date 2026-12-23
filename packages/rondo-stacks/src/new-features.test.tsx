// @vitest-environment happy-dom

import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'

import {
  formatRowsAsCsv,
  formatTemplateCsv,
  lintStackSpec,
  publishJdeStackSpec,
  resolveColumnValue,
  sortTableRows,
  StackRenderer,
  StackSession,
  type StackSpec,
  type TableColumnSpec,
} from './index.ts'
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

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10))
}

function makeTestEnterpriseOne(reply?: (name: string, payload: unknown) => unknown): {
  e1: EnterpriseOne
  calls: Array<{ name: string; payload: unknown }>
} {
  const calls: Array<{ name: string; payload: unknown }> = []
  const { client } = createFakeOrchestrationClient((call) => {
    calls.push({ name: call.orchestration, payload: call.payload })
    if (reply) {
      return reply(call.orchestration, call.payload)
    }
    return { jde__status: 'SUCCESS', jde__simpleMessage: 'OK' }
  })
  return {
    calls,
    e1: { client, user: { userId: 'TEST_BA', environment: 'JDV920' } },
  }
}

describe('derived columns, formulas, and CSV/sort integration', () => {
  it('resolves template and math formula columns cleanly and guards division by zero', () => {
    const row = { DOCO: '240118', DCTO: 'SO', QTY: '12', PRICE: '25.50', ZERO: '0' }
    const tplCol: TableColumnSpec = {
      key: 'ref',
      label: 'Order Ref',
      template: '{{DOCO}}-{{DCTO}}',
    }
    const mulCol: TableColumnSpec = {
      key: 'ext',
      label: 'Extended',
      formula: { op: 'mul', leftKey: 'QTY', rightKey: 'PRICE' },
    }
    const divZeroCol: TableColumnSpec = {
      key: 'bad',
      label: 'Ratio',
      formula: { op: 'div', leftKey: 'QTY', rightKey: 'ZERO' },
    }

    expect(resolveColumnValue(row, tplCol)).toBe('240118-SO')
    expect(resolveColumnValue(row, mulCol)).toBe(306)
    expect(resolveColumnValue(row, divZeroCol)).toBeUndefined()

    const rows = [
      { DOCO: '2', DCTO: 'SO', QTY: '10', PRICE: '5' },
      { DOCO: '1', DCTO: 'SO', QTY: '2', PRICE: '100' },
    ]
    const sorted = sortTableRows(rows, { key: 'ext', dir: 'desc' }, [tplCol, mulCol])
    expect(sorted[0]?.DOCO).toBe('1')
    const csv = formatRowsAsCsv([tplCol, mulCol], sorted)
    expect(csv).toContain('1-SO,200')
    expect(csv).toContain('2-SO,50')
  })
})

describe('StackSession drawer, inline cell edit, live lookup, email, and lint rules', () => {
  it('opens and closes a slide-over drawer without replacing the active card', async () => {
    const { e1, calls } = makeTestEnterpriseOne()
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'drawer-test', title: 'Drawer Test' },
      orchestrations: {
        loadDetail: {
          name: 'ORCH_DETAIL',
          label: 'Load detail',
          mode: 'query',
          inputFormat: 'inputs',
        },
      },
      initialState: {},
      initialCard: 'list',
      cards: [
        { id: 'list', title: 'List', blocks: [] },
        {
          id: 'detail',
          title: 'Order Detail',
          onEnter: [{ type: 'callOrchestration', binding: 'loadDetail', inputs: {} }],
          blocks: [],
        },
      ],
    }

    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)
    await session.runActions([{ type: 'navigate', cardId: 'detail', presentation: 'drawer' }])
    expect(session.snapshot.currentCardId).toBe('list')
    expect(session.snapshot.drawerCardId).toBe('detail')
    expect(calls.some((c) => c.name === 'ORCH_DETAIL')).toBe(true)

    await session.runActions([{ type: 'closeDrawer' }])
    expect(session.snapshot.drawerCardId).toBeUndefined()
  })

  it('edits table cells in place while rejecting prototype pollution keys', () => {
    const { e1 } = makeTestEnterpriseOne()
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'edit-test', title: 'Edit Test' },
      orchestrations: {},
      initialState: {
        rows: [
          { id: '1', reason: 'A' },
          { id: '2', reason: 'B' },
        ],
      },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)
    session.updateTableCell('rows', 1, 'reason', 'UPDATED')
    session.updateTableCell('rows', 1, '__proto__', 'POLLUTED')
    const rows = session.snapshot.state.rows as Array<Record<string, unknown>>
    expect(rows[1]?.reason).toBe('UPDATED')
    expect(Object.hasOwn(rows[1] ?? {}, '__proto__')).toBe(false)
  })

  it('allows live lookup queries on query bindings only and blocks mutations', async () => {
    const { e1, calls } = makeTestEnterpriseOne((name) =>
      name === 'ORCH_CUST' ? [{ AN8: '4242', ALPH: 'Acme Steel' }] : { jde__status: 'SUCCESS' },
    )
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'lookup-test', title: 'Lookup Test' },
      orchestrations: {
        findCust: {
          name: 'ORCH_CUST',
          label: 'Find customer',
          mode: 'query',
          inputFormat: 'inputs',
        },
        writeCust: { name: 'ORCH_WRITE', label: 'Write', mode: 'mutation', inputFormat: 'inputs' },
      },
      initialState: {},
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)
    const rows = await session.runLookupQuery('findCust', 'Search', 'Acme')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.ALPH).toBe('Acme Steel')

    const blocked = await session.runLookupQuery('writeCust', 'Search', 'Acme')
    expect(blocked).toHaveLength(0)
    expect(calls).toHaveLength(1)
  })

  it('publishes valid specs to Mode A catalog and blocks specs with lint errors', async () => {
    const media = new Map<string, string>()
    const calls: Array<{ name: string; payload: unknown }> = []
    const stackList = () => {
      const id = media.get('__id') ?? ''
      const ver = media.get('__ver') ?? ''
      const rowset = id
        ? [
            {
              F55STACKS_KY: id,
              F55STACKS_OBNM: `${id}_v${ver}`,
              F55STACKS_VER: ver,
              F55STACKS_STAT: 'PUBLISHED',
            },
          ]
        : []
      return { ServiceRequest1: { fs_DATABROWSE_F55STACKS: { data: { gridData: { rowset } } } } }
    }
    const { client } = createFakeOrchestrationClient((call) => {
      calls.push({ name: call.orchestration, payload: call.payload })
      const inputs = (call.payload as { inputs?: { name: string; value: string }[] }).inputs ?? []
      const byName = Object.fromEntries(inputs.map((entry) => [entry.name, entry.value]))
      if (call.orchestration === 'E1STACKS_ORCH_PUBLISH') {
        const json = byName.SPEC_JSON ?? ''
        media.set(`${byName.STACK_ID}_v${byName.VERSION}`, json)
        media.set(byName.STACK_ID ?? '', json)
        media.set('__ver', byName.VERSION ?? '')
        media.set('__id', byName.STACK_ID ?? '')
        return { jde__status: 'SUCCESS' }
      }
      if (call.orchestration === 'E1STACKS_ORCH_GETSPEC') {
        return { text: media.get(byName.NAME ?? '') ?? '' }
      }
      if (call.orchestration === 'E1STACKS_ORCH_STACKLIST') {
        return stackList()
      }
      return { jde__status: 'SUCCESS', jde__simpleMessage: 'OK' }
    })
    const good: StackSpec = {
      version: 1,
      meta: { id: 'pub-ok', title: 'Publishable' },
      orchestrations: {},
      initialState: {},
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const options = {
      category: 'Sales',
      role: '*ALL',
      version: '1.0.0',
      environment: 'JDV920',
      journalStore: createMemoryJournalStore({ durability: 'strict' }),
      reviewedLiveText: null,
    }
    const res = await publishJdeStackSpec(client, good, options)
    expect(res.status).toBe('success')
    expect(calls.some((call) => call.name === 'E1STACKS_ORCH_PUBLISH')).toBe(true)

    const bad: StackSpec = { ...good, initialCard: 'missing' }
    await expect(publishJdeStackSpec(client, bad, options)).rejects.toThrow(/preflight/i)
  })

  it('lints lookupBinding mutation misuse and undeclared meta.emailBinding', () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'lint-new', title: 'Lint New', emailBinding: 'missingEmail' },
      orchestrations: {
        mut: { name: 'ORCH_MUT', label: 'Write', mode: 'mutation', inputFormat: 'inputs' },
      },
      initialState: {},
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'form',
              id: 'f1',
              fields: [
                {
                  id: 'cust',
                  kind: 'lookup',
                  label: 'Customer',
                  stateKey: 'cust',
                  lookupBinding: 'mut',
                },
              ],
              actions: [],
            },
          ],
        },
      ],
    }
    const findings = lintStackSpec(spec)
    expect(findings.some((f) => f.location === 'meta.emailBinding' && f.severity === 'error')).toBe(
      true,
    )
    expect(findings.some((f) => f.code === 'MUTATION_ON_ENTER' && f.severity === 'error')).toBe(
      true,
    )
  })
})

describe('StackRenderer UI for lookup, editable table, row disable, drawer, print & email', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('renders searchable lookup, rowActionDisabled, inline edit, drawer, and email modal', async () => {
    const { e1, calls } = makeTestEnterpriseOne()
    const spec: StackSpec = {
      version: 1,
      meta: {
        id: 'ui-all',
        title: 'Full Feature Stack',
        printable: true,
        emailBinding: 'sendMail',
      },
      orchestrations: {
        sendMail: { name: 'ORCH_EMAIL', label: 'Email', mode: 'mutation', inputFormat: 'inputs' },
      },
      initialState: {
        customer: '',
        orders: [
          { doco: '100', status: 'HOLD', reason: 'CHK' },
          { doco: '200', status: 'DONE', reason: 'OK' },
        ],
      },
      initialCard: 'list',
      cards: [
        {
          id: 'list',
          title: 'Queue',
          blocks: [
            {
              kind: 'form',
              id: 'f1',
              fields: [
                {
                  id: 'fld-cust',
                  kind: 'lookup',
                  label: 'Customer',
                  stateKey: 'customer',
                  options: [
                    { value: '4242', label: 'Acme Steel' },
                    { value: '5180', label: 'Midwest Metals' },
                  ],
                },
              ],
              actions: [],
            },
            {
              kind: 'table',
              id: 't1',
              title: 'Orders',
              rowsPath: 'orders',
              columns: [
                { key: 'doco', label: 'Order' },
                { key: 'status', label: 'Status' },
                { key: 'reason', label: 'Reason', editable: true },
              ],
              selectStateKey: 'selectedOrder',
              rowActionLabel: 'Inspect',
              rowActionDisabled: { op: 'eq', left: { $item: 'status' }, right: 'DONE' },
              rowActions: [{ type: 'navigate', cardId: 'drawer', presentation: 'drawer' }],
            },
          ],
        },
        {
          id: 'drawer',
          title: 'Order Drawer',
          blocks: [
            {
              kind: 'facts',
              id: 'facts1',
              items: [{ label: 'Order', value: { $state: 'selectedOrder.doco' } }],
            },
          ],
        },
      ],
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={spec}
        runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
        enterpriseOne={e1}
      />,
    )
    root.flush()

    // 1. LookupField filters and picks an option
    const combo = host.querySelector('#fld-cust') as HTMLInputElement
    expect(combo.getAttribute('role')).toBe('combobox')
    combo.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    root.flush()
    const options = host.querySelectorAll('[role="option"]')
    expect(options.length).toBe(2)

    // 2. rowActionDisabled disables only the DONE row button
    const inspectBtns = [...host.querySelectorAll('button')].filter(
      (b) => b.textContent?.trim() === 'Inspect',
    )
    expect(inspectBtns).toHaveLength(2)
    expect(inspectBtns[0]?.disabled).toBe(false)
    expect(inspectBtns[1]?.disabled).toBe(true)

    // 3. Inline cell editor updates the row value
    const editInput = host.querySelector(
      'input[aria-label="Edit Reason for row 1"]',
    ) as HTMLInputElement
    expect(editInput.value).toBe('CHK')
    editInput.value = 'APPROVED'
    editInput.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()
    expect(
      (host.querySelector('input[aria-label="Edit Reason for row 1"]') as HTMLInputElement).value,
    ).toBe('APPROVED')

    // 4. Clicking enabled row button opens the Slide-Over Detail Drawer
    inspectBtns[0]?.click()
    await flush()
    root.flush()
    const dialog = host.querySelector('[role="dialog"][aria-label="Order Drawer"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('100')

    // Close drawer
    const closeBtn = host.querySelector(
      'button[aria-label="Close Order Drawer"]',
    ) as HTMLButtonElement
    closeBtn.click()
    root.flush()
    expect(host.querySelector('[role="dialog"][aria-label="Order Drawer"]')).toBeNull()

    // 5. Print & Email summary buttons
    const printSpy = vi.fn()
    const origPrint = window.print
    window.print = printSpy
    const printBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Print summary'),
    )
    printBtn?.click()
    expect(printSpy).toHaveBeenCalledTimes(1)
    window.print = origPrint

    const emailBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Email summary'),
    )
    emailBtn?.click()
    root.flush()
    const toInput = host.querySelector('#stack-email-to') as HTMLInputElement
    toInput.value = 'ops@example.com'
    toInput.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()
    const sendBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Send email'),
    )
    sendBtn?.click()
    await flush()
    root.flush()
    expect(calls.some((c) => c.name === 'ORCH_EMAIL')).toBe(true)

    // 6. Activity log drawer opens and displays the recorded email call
    const activityBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Activity (1)'),
    )
    expect(activityBtn).not.toBeUndefined()
    activityBtn?.click()
    root.flush()
    const actDrawer = host.querySelector('[role="dialog"][aria-label="Session activity log"]')
    expect(actDrawer?.textContent).toContain('ORCH_EMAIL')
  })

  it('supports template CSV download, bulk-fill selected rows, dirty tracking, and stepper navigation', async () => {
    expect(formatTemplateCsv(['Order', 'Type', 'Reason'])).toBe('\uFEFFOrder,Type,Reason\r\n')

    const { e1 } = makeTestEnterpriseOne()
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wizard-bulk', title: 'Wizard Bulk', navigation: 'stepper' },
      orchestrations: {
        submit: { name: 'ORCH_SUB', label: 'Submit', mode: 'mutation', inputFormat: 'inputs' },
      },
      initialState: {
        rows: [
          { id: '1', reason: 'A' },
          { id: '2', reason: 'B' },
          { id: '3', reason: 'C' },
        ],
      },
      initialCard: 'step1',
      cards: [
        {
          id: 'step1',
          title: 'Upload & Edit',
          blocks: [
            {
              kind: 'fileUpload',
              id: 'up1',
              title: 'Batch File',
              targetStateKey: 'rows',
              requiredColumns: ['Order', 'Reason'],
            },
          ],
        },
        {
          id: 'step2',
          title: 'Review & Submit',
          blocks: [],
        },
      ],
    }

    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)
    expect(session.snapshot.dirty).toBe(false)
    session.bulkUpdateTableCells('rows', [0, 2], 'reason', 'APPR')
    session.bulkUpdateTableCells('rows', [0], '__proto__', 'BAD')
    expect(session.snapshot.dirty).toBe(true)
    const rows = session.snapshot.state.rows as Array<Record<string, unknown>>
    expect(rows[0]?.reason).toBe('APPR')
    expect(rows[1]?.reason).toBe('B')
    expect(rows[2]?.reason).toBe('APPR')

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={spec}
        runtimeEnv={createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })}
        enterpriseOne={e1}
      />,
    )
    root.flush()

    expect(host.textContent).toContain('Download template (.csv)')
    const nextBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Next: Review & Submit'),
    )
    expect(nextBtn).not.toBeUndefined()
    nextBtn?.click()
    await flush()
    root.flush()
    expect(host.textContent).toContain('Back: Upload & Edit')
  })
})
