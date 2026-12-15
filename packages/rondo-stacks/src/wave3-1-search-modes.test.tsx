// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it } from 'vite-plus/test'

import { createMemoryStackRuntimeEnv } from './bulk-recovery.ts'
import { lintStackSpec } from './lint.ts'
import type { StackSpec } from './spec.ts'
import { StackRenderer } from './StackRenderer.tsx'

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

describe('Wave 3.1: Multi-mode lookup searchModes (web Redwood & lint)', () => {
  it('switches between Scan, Supplier, and Date search modes and invokes the matching query binding', async () => {
    const calls: { readonly name: string; readonly payload: unknown }[] = []
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wave3-1-search', title: 'PO Search' },
      orchestrations: {
        findByPo: {
          name: 'ORCH_FIND_PO',
          label: 'Find PO',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'rows',
        },
        findBySupplier: {
          name: 'ORCH_FIND_SUPPLIER',
          label: 'Find by Supplier',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'rows',
        },
        findByDate: {
          name: 'ORCH_FIND_DATE',
          label: 'Find by Date',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'rows',
        },
      },
      initialState: { orderId: '' },
      initialCard: 'search',
      cards: [
        {
          id: 'search',
          title: 'Find Order',
          blocks: [
            {
              kind: 'form',
              id: 'search-form',
              fields: [
                {
                  id: 'poLookup',
                  kind: 'lookup',
                  label: 'Purchase Order',
                  stateKey: 'orderId',
                  lookupValueKey: 'orderNumber',
                  lookupLabelKey: 'supplierName',
                  searchModes: [
                    {
                      id: 'scan',
                      label: 'PO Scan',
                      kind: 'scan',
                      binding: 'findByPo',
                      queryInput: 'OrderNumber',
                    },
                    {
                      id: 'supplier',
                      label: 'Supplier',
                      kind: 'text',
                      binding: 'findBySupplier',
                      queryInput: 'SupplierName',
                    },
                    {
                      id: 'date',
                      label: 'Promised Date',
                      kind: 'date',
                      binding: 'findByDate',
                      queryInput: 'PromisedDate',
                    },
                  ],
                },
              ],
              actions: [],
            },
          ],
        },
      ],
    }

    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        async invoke(name, payload) {
          calls.push({ name, payload })
          return {
            rows: [{ orderNumber: '45120', supplierName: 'Acme Steel' }],
          }
        },
      },
    }

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    root.render(
      <StackRenderer
        effectMode="live"
        spec={spec}
        enterpriseOne={e1}
        runtimeEnv={createMemoryStackRuntimeEnv('search-modes', { effectMode: 'live' })}
      />,
    )
    root.flush()

    const supplierBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Supplier',
    )
    expect(supplierBtn).toBeDefined()
    supplierBtn!.click()
    root.flush()

    const input = container.querySelector<HTMLInputElement>('#poLookup')
    expect(input).not.toBeNull()
    expect(input!.placeholder).toContain('Supplier')
    input!.value = 'Acme'
    input!.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 260))
    root.flush()

    expect(calls.some((c) => c.name === 'ORCH_FIND_SUPPLIER')).toBe(true)
    expect(JSON.stringify(calls[calls.length - 1]?.payload)).toContain('SupplierName')
    expect(JSON.stringify(calls[calls.length - 1]?.payload)).toContain('Acme')

    // Switch to Date mode and verify YYYY-MM-DD placeholder!
    const dateBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Promised Date',
    )
    dateBtn!.click()
    root.flush()
    expect(container.querySelector<HTMLInputElement>('#poLookup')?.placeholder).toBe('YYYY-MM-DD')

    root.dispose()
    container.remove()
  })

  it('lints searchModes against mutation or undeclared bindings', () => {
    const badSpec: StackSpec = {
      version: 1,
      meta: { id: 'bad-search', title: 'Bad Search' },
      orchestrations: {
        writeOp: { name: 'ORCH_WRITE', label: 'Write', mode: 'mutation', inputFormat: 'inputs' },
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
                  id: 'lookup1',
                  kind: 'lookup',
                  label: 'Order',
                  stateKey: 'order',
                  searchModes: [
                    {
                      id: 'bad',
                      label: 'Bad',
                      kind: 'text',
                      binding: 'writeOp',
                      queryInput: 'Q',
                    },
                  ],
                },
              ],
              actions: [],
            },
          ],
        },
      ],
    }
    const findings = lintStackSpec(badSpec)
    expect(findings.some((f) => f.code === 'MUTATION_ON_ENTER')).toBe(true)
  })
})
