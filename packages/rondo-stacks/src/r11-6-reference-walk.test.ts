import { describe, expect, it } from 'vite-plus/test'

import { analyzeStackDataFlow } from './data-flow.ts'
import type { StackSpec } from './spec.ts'
import { collectStackStateRefs, compileStackIR } from './stack-ir.ts'

function buildNestedProbeSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r11-6-nested-probe', title: 'Nested Reference Probe', targets: ['e1'] },
    orchestrations: {},
    initialState: {},
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'tabs',
            id: 'tabs1',
            stateKey: 'activeTab',
            visible: { op: 'eq', left: { $state: 'showTabs' }, right: true },
            tabs: [
              {
                key: 'overview',
                label: 'Overview',
                countExpr: { $state: 'tabCount' },
                blocks: [
                  {
                    kind: 'split',
                    id: 'split1',
                    visible: { op: 'eq', left: { $state: 'showSplit' }, right: true },
                    left: [
                      {
                        kind: 'decisionBar',
                        id: 'decide1',
                        policyId: 'approvalPolicy',
                        submittedAtExpr: { $state: 'submittedAt' },
                      },
                    ],
                    right: [
                      {
                        kind: 'chart',
                        id: 'chart1',
                        title: 'Chart',
                        rowsPath: 'chartRows',
                        labelKey: 'id',
                        filterStateKey: 'chartFilter',
                        visible: { op: 'eq', left: { $state: 'showChart' }, right: true },
                      },
                      {
                        kind: 'rawResponse',
                        id: 'raw1',
                        label: 'Raw response',
                        valuePath: 'rawPayload',
                        visible: { op: 'eq', left: { $state: 'showRaw' }, right: true },
                      },
                      {
                        kind: 'banner',
                        id: 'banner1',
                        tone: 'info',
                        message: { $state: 'bannerMsg' },
                        visible: { op: 'eq', left: { $state: 'showBanner' }, right: true },
                      },
                    ],
                  },
                ],
              },
              {
                key: 'other',
                label: 'Other',
                countExpr: { $state: 'otherCount' },
                blocks: [],
              },
            ],
          },
        ],
      },
    ],
  }
}

const EXPECTED_REFS = [
  'read:showTabs@cards.main.tabs1',
  'read:tabCount@cards.main.tabs1.overview.countExpr',
  'read:otherCount@cards.main.tabs1.other.countExpr',
  'read:showSplit@cards.main.tabs1.overview.split1',
  'read:submittedAt@cards.main.tabs1.overview.split1.left.decide1',
  'read:showChart@cards.main.tabs1.overview.split1.right.chart1',
  'read:chartRows@cards.main.tabs1.overview.split1.right.chart1.rowsPath',
  'read:showRaw@cards.main.tabs1.overview.split1.right.raw1',
  'read:rawPayload@cards.main.tabs1.overview.split1.right.raw1.valuePath',
  'read:showBanner@cards.main.tabs1.overview.split1.right.banner1',
  'read:bannerMsg@cards.main.tabs1.overview.split1.right.banner1.message',
  'write:activeTab@cards.main.tabs1.stateKey',
  'write:chartFilter@cards.main.tabs1.overview.split1.right.chart1.filterStateKey',
].toSorted()

function lineageRefs(spec: StackSpec): string[] {
  const report = analyzeStackDataFlow(spec)
  const refs: string[] = []
  for (const lineage of Object.values(report.byStateKey)) {
    for (const ref of lineage.writers) {
      refs.push(`write:${ref.path ?? ''}@${ref.location ?? ''}`)
    }
    for (const ref of lineage.readers) {
      refs.push(`read:${ref.path ?? ''}@${ref.location ?? ''}`)
    }
  }
  return refs.toSorted()
}

describe('R11.6 reference walk emits every state read and write with location', () => {
  it('IR walker emits the exact nested state reads/writes, including tabs, decisionBar, chart, rawResponse, and visible', () => {
    const spec = buildNestedProbeSpec()
    const ir = compileStackIR(spec)
    const refs = collectStackStateRefs(spec).map((ref) => `${ref.kind}:${ref.path}@${ref.at}`)

    expect(refs.toSorted()).toEqual(EXPECTED_REFS)
    expect(ir.stateRefs.map((ref) => `${ref.kind}:${ref.path}@${ref.at}`).toSorted()).toEqual(
      EXPECTED_REFS,
    )
    expect(
      collectStackStateRefs(spec).every((ref) => ref.via === 'expr' || ref.via === 'state'),
    ).toBe(true)
  })

  it('lineage consumes the walker and reports the exact same nested reads/writes with path and location', () => {
    expect(lineageRefs(buildNestedProbeSpec())).toEqual(EXPECTED_REFS)
  })
})
