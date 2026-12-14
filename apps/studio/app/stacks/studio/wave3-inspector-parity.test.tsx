// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { describe, expect, it } from 'vite-plus/test'

import { applyStackPatch, type StackPatch, type StackSpec } from '@tamesystems/rondo-stacks/core'

import { renderStepsListEditor } from './ActionStepEditor.tsx'
import { collectBindableValues, renderPredicateRuleEditor } from './InspectorControls.tsx'
import {
  renderBlockInspector,
  renderFieldInspector,
  renderOrchestrationInspector,
  renderStackMetaInspector,
  type InspectorEnv,
} from './InspectorParts.tsx'
import { renderPhase20PrimitivesEditor } from './Phase20Inspectors.tsx'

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

function buildParitySpec(): StackSpec {
  return {
    version: 1,
    meta: {
      id: 'parity-spec',
      title: 'Floor Parity App',
      requiredEntitlements: ['RECEIVING'],
      draft: {
        scopeKey: { $state: 'orderNumber' },
        keys: ['stagedLines'],
        revisioned: true,
        resume: 'prompt',
      },
    },
    orchestrations: {
      loadLines: {
        name: 'ORCH_LOAD_LINES',
        label: 'Load Lines',
        mode: 'query',
        inputFormat: 'inputs',
        cacheOffline: { ttlSeconds: 300 },
      },
      postBatch: {
        name: 'ORCH_POST_BATCH',
        label: 'Post Batch',
        mode: 'mutation',
        inputFormat: 'repeating',
      },
    },
    transactions: {
      submitTx: {
        label: 'Submit Staged Lines',
        steps: [
          {
            id: 'fresh1',
            label: 'Verify Freshness',
            kind: 'freshness',
            binding: 'loadLines',
            inputs: {},
            stagedRowsPath: 'stagedLines',
            keys: ['line'],
          },
          {
            id: 'each1',
            label: 'Post Each Row',
            kind: 'forEach',
            rowsPath: 'stagedLines',
            itemKeyFields: ['line'],
            binding: 'postBatch',
            inputs: {},
          },
        ],
      },
    },
    initialState: {
      orderNumber: '100',
      stagedLines: [],
    },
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
                id: 'fld-lookup',
                label: 'Order Lookup',
                kind: 'lookup',
                stateKey: 'orderNumber',
                lookupBinding: 'loadLines',
                searchModes: [
                  {
                    id: 'part',
                    label: 'Part #',
                    kind: 'scan',
                    binding: 'loadLines',
                    queryInput: 'ITEM',
                  },
                ],
              },
            ],
            actions: [],
          },
          {
            kind: 'tabs',
            id: 'tabs-1',
            stateKey: 'activeTab',
            tabs: [
              {
                key: 'open',
                label: 'Open Lines',
                countExpr: { $count: 'openLines' },
                blocks: [],
              },
              {
                key: 'staged',
                label: 'Staged',
                blocks: [],
              },
            ],
          },
          {
            kind: 'table',
            id: 'tbl-1',
            title: 'Staged Pallets',
            rowsPath: 'stagedLines',
            groupBy: 'pallet',
            groupHeader: {
              aggregates: [{ label: 'Units', op: 'sum', field: 'qty' }],
              actions: [
                {
                  id: 'act-print',
                  label: 'Print Pallet',
                  actions: [{ type: 'callOrchestration', binding: 'postBatch', inputs: {} }],
                },
              ],
            },
            columns: [
              { key: 'pallet', label: 'Pallet' },
              { key: 'qty', label: 'Qty', format: 'number' },
            ],
          },
        ],
      },
    ],
  }
}

function makeEnv(
  spec: StackSpec,
  patches: StackPatch[],
  tab: InspectorEnv['tab'] = 'setup',
): InspectorEnv {
  return {
    spec,
    tab,
    onPatch: (patch) => patches.push(patch),
    onSelect: () => {},
  }
}

describe('Studio Inspector parity for Waves 1-3 primitives', () => {
  it('supports setMeta patches for requiredEntitlements and meta.draft', () => {
    const base = buildParitySpec()
    const updated = applyStackPatch(base, {
      op: 'setMeta',
      requiredEntitlements: ['RECEIVING', 'PICK_PACK'],
      draft: {
        scopeKey: { $state: 'orderNumber' },
        keys: ['stagedLines', 'notes'],
        revisioned: true,
        resume: 'auto',
        maxBytes: 32768,
      },
    })
    expect(updated.ok).toBe(true)
    if (updated.ok) {
      expect(updated.spec.meta.requiredEntitlements).toEqual(['RECEIVING', 'PICK_PACK'])
      expect(updated.spec.meta.draft?.resume).toBe('auto')
      expect(updated.spec.meta.draft?.maxBytes).toBe(32768)
    }

    const cleared = applyStackPatch(base, {
      op: 'setMeta',
      requiredEntitlements: [],
      draft: null,
    })
    expect(cleared.ok).toBe(true)
    if (cleared.ok) {
      expect(cleared.spec.meta.requiredEntitlements).toBeUndefined()
      expect(cleared.spec.meta.draft).toBeUndefined()
    }
  })

  it('exposes user.branchPlant in bindables and renders hasEntitlement predicate rules', () => {
    const spec = buildParitySpec()
    const bindables = collectBindableValues(spec)
    expect(
      bindables.some(
        (entry) => entry.key === 'user.branchPlant' && entry.ruleRef === 'user:branchPlant',
      ),
    ).toBe(true)

    const container = document.createElement('div')
    const root = createRoot(container)
    root.render(
      <div>
        {renderPredicateRuleEditor({
          idPrefix: 'ent-rule',
          label: 'Visible when',
          noneLabel: 'Always visible',
          predicate: { op: 'hasEntitlement', entitlement: 'RECEIVING' },
          spec,
          onChange: () => {},
        })}
      </div>,
    )
    expect(container.textContent).toContain('Operator has entitlement "RECEIVING"')
    root.dispose()
  })

  it('renders Stack meta entitlements/draft, tabs, searchModes, groupHeader, cacheOffline, flow steps, and transaction editors', () => {
    const spec = buildParitySpec()
    const patches: StackPatch[] = []
    const container = document.createElement('div')
    const root = createRoot(container)
    const formBlock = spec.cards[0]!.blocks[0]!
    const tabsBlock = spec.cards[0]!.blocks[1]!
    const tableBlock = spec.cards[0]!.blocks[2]!
    const lookupField = formBlock.kind === 'form' ? formBlock.fields[0]! : undefined

    root.render(
      <div>
        {renderStackMetaInspector(makeEnv(spec, patches, 'advanced'))}
        {renderBlockInspector('main', tabsBlock, makeEnv(spec, patches, 'setup'))}
        {renderBlockInspector('main', tableBlock, makeEnv(spec, patches, 'setup'))}
        {lookupField
          ? renderFieldInspector('main', 'f1', lookupField, makeEnv(spec, patches, 'setup'))
          : null}
        {renderOrchestrationInspector(
          'loadLines',
          spec.orchestrations.loadLines!,
          'main',
          makeEnv(spec, patches, 'advanced'),
        )}
        {renderStepsListEditor({
          idPrefix: 'flow',
          heading: 'Steps',
          emptyText: 'No steps',
          steps: [
            {
              type: 'scanMatch',
              rowsPath: 'openLines',
              keys: ['item', 'upc'],
              pick: 'unique',
              packTablePath: 'conversions',
              packQtyKey: 'multiplier',
            },
            {
              type: 'collection',
              op: 'upsert',
              target: 'stagedLines',
              identity: ['line'],
              onDuplicate: 'merge',
              mergeSumKeys: ['qty'],
              max: 16,
            },
            {
              type: 'freshnessCheck',
              binding: 'loadLines',
              inputs: {},
              stagedRowsPath: 'stagedLines',
              keys: ['line'],
            },
          ],
          env: makeEnv(spec, patches, 'setup'),
          onChange: () => {},
        })}
        {renderPhase20PrimitivesEditor(spec, (p) => patches.push(p))}
      </div>,
    )

    expect(container.textContent).toContain('Required workflow entitlements')
    expect(container.textContent).toContain('Persist revisioned work drafts')
    expect(container.textContent).toContain('Tab panes (2)')
    expect(container.textContent).toContain('Group header totals (1)')
    expect(container.textContent).toContain('Group header actions (1)')
    expect(container.textContent).toContain('Multi-mode search (1)')
    expect(container.textContent).toContain('Cache active-document read snapshot offline')
    expect(container.textContent).toContain('Pack conversion table')
    expect(container.textContent).toContain('Numeric sum fields on merge')
    expect(container.textContent).toContain('Live JDE verification query')
    expect(container.textContent).toContain('Add freshness check')
    expect(container.textContent).toContain('Add for-each step')
    root.dispose()
  })
})
