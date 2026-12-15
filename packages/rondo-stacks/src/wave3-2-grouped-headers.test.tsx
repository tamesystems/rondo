// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it } from 'vite-plus/test'

import { createMemoryStackRuntimeEnv } from './bulk-recovery.ts'
import { analyzeStackDataFlow } from './data-flow.ts'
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

describe('Wave 3.2: Interactive groupBy headers with bound totals and group-scoped actions', () => {
  it('renders bound aggregates and fires group-scoped actions with $item.groupKey and $item.count', async () => {
    const calls: { readonly name: string; readonly payload: unknown }[] = []
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wave3-2-groups', title: 'Pallets' },
      orchestrations: {
        printPallet: {
          name: 'ORCH_PRINT_PALLET',
          label: 'Print Pallet Label',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      initialState: {
        lastActionPallet: '',
        cartons: [
          { palletId: 'PLT-01', item: '00240118', qty: 4 },
          { palletId: 'PLT-01', item: '00240119', qty: 6 },
          { palletId: 'PLT-02', item: '00240120', qty: 3 },
        ],
      },
      initialCard: 'pallets',
      cards: [
        {
          id: 'pallets',
          title: 'Staged Pallets',
          blocks: [
            {
              kind: 'table',
              id: 'pallet-table',
              title: 'Cartons by Pallet',
              rowsPath: 'cartons',
              groupBy: 'palletId',
              groupHeader: {
                aggregates: [
                  { label: 'Total Qty', op: 'sum', field: 'qty', format: 'number' },
                  { label: 'Lines', op: 'count' },
                ],
                actions: [
                  {
                    id: 'print-pallet',
                    label: 'Print pallet label',
                    actions: [
                      {
                        type: 'callOrchestration',
                        binding: 'printPallet',
                        inputs: {
                          palletId: { $item: 'groupKey' },
                          lineCount: { $item: 'count' },
                        },
                      },
                    ],
                  },
                ],
              },
              columns: [
                { key: 'palletId', label: 'Pallet' },
                { key: 'item', label: 'Item' },
                { key: 'qty', label: 'Qty', format: 'number' },
              ],
            },
          ],
        },
      ],
    }

    // Verify data-flow lineage discovers groupHeader.actions orchestration usage.
    const lineage = analyzeStackDataFlow(spec)
    expect(lineage.byOrchestration['printPallet']?.length).toBeGreaterThan(0)

    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        async invoke(name, payload) {
          calls.push({ name, payload })
          return { status: 'OK' }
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
        runtimeEnv={createMemoryStackRuntimeEnv('groups', { effectMode: 'live' })}
      />,
    )
    root.flush()

    // Bound aggregates render on each group header (PLT-01: Total Qty 10, PLT-02: Total Qty 3).
    expect(container.textContent).toContain('Total Qty: 10')
    expect(container.textContent).toContain('Lines: 2')
    expect(container.textContent).toContain('Total Qty: 3')

    // Click "Print pallet label" on the first group (PLT-01).
    const printButtons = Array.from(container.querySelectorAll('button')).filter(
      (btn) => btn.textContent?.trim() === 'Print pallet label',
    )
    expect(printButtons).toHaveLength(2)
    printButtons[0]!.click()
    await new Promise((r) => setTimeout(r, 20))
    root.flush()

    expect(calls).toHaveLength(1)
    expect(calls[0]!.name).toBe('ORCH_PRINT_PALLET')
    expect(JSON.stringify(calls[0]!.payload)).toContain('PLT-01')
    expect(JSON.stringify(calls[0]!.payload)).toContain('"2"')

    root.dispose()
    container.remove()
  })
})
