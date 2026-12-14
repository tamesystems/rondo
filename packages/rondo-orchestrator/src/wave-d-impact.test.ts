import { describe, expect, it } from 'vite-plus/test'

import type { StackSpec } from '@tamesystems/rondo-stacks/core'

import type { OrchestrationDocument } from './graph-ir.ts'
import { traceOrchestrationImpact } from './impact.ts'

describe('Wave D.2: per-call-site orchestration impact drift analysis', () => {
  it('flags missing required inputs per call site instead of hiding gaps behind a cross-site union', () => {
    const doc: OrchestrationDocument = {
      omwObjectName: 'ORCH_RELEASE_HOLD',
      name: 'ORCH_RELEASE_HOLD',
      description: 'Release order hold',
      productCode: '55',
      lifecycle: 'shared',
      inputs: [
        { name: 'Order_Number', type: 'String', required: true, extra: {} },
        { name: 'Order_Type', type: 'String', required: true, extra: {} },
      ],
      outputs: [],
      steps: [],
      sourceFingerprint: 'fp-1',
      rawSnapshot: {},
    }

    const stack: StackSpec = {
      version: 1,
      meta: { id: 'multi-site-stack', title: 'Multi-site Stack' },
      initialState: {},
      initialCard: 'home',
      orchestrations: {
        release: {
          name: 'ORCH_RELEASE_HOLD',
          label: 'Release Hold',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      cards: [
        {
          id: 'home',
          title: 'Home',
          blocks: [
            {
              kind: 'actions',
              id: 'btns',
              buttons: [
                {
                  id: 'b1',
                  label: 'Complete Call',
                  actions: [
                    {
                      type: 'callOrchestration',
                      binding: 'release',
                      inputs: { Order_Number: '100', Order_Type: 'SO' },
                    },
                  ],
                },
                {
                  id: 'b2',
                  label: 'Incomplete Call',
                  actions: [
                    {
                      type: 'callOrchestration',
                      binding: 'release',
                      inputs: { Order_Number: '100' },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }

    const usages = traceOrchestrationImpact(doc, [stack])
    expect(usages).toHaveLength(1)
    expect(
      usages[0]?.driftWarnings.some(
        (w) => w.includes('b2') && w.includes('Required orchestration input "Order_Type"'),
      ),
    ).toBe(true)
  })
})
