import { describe, expect, it } from 'vite-plus/test'

import { parseStackSpec, type StackSpec } from './spec.ts'

function makeSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r13-b1', title: 'R13 B1' },
    orchestrations: {
      loadRows: {
        name: 'ORCH_LOAD_ROWS',
        label: 'Load rows',
        mode: 'query',
        inputFormat: 'inputs',
      },
      postOrder: {
        name: 'ORCH_POST_ORDER',
        label: 'Post order',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    initialState: { rows: [], amount: 10 },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            kind: 'banner',
            id: 'note',
            tone: 'info',
            message: { $template: 'Hello {{amount}}' },
          },
        ],
      },
    ],
  }
}

function mutate(base: StackSpec, mutateRaw: (raw: Record<string, unknown>) => void): unknown {
  const raw = structuredClone(base) as unknown as Record<string, unknown>
  mutateRaw(raw)
  return raw
}

function firstError(raw: unknown): readonly string[] {
  const parsed = parseStackSpec(raw)
  expect(parsed.ok).toBe(false)
  if (parsed.ok) {
    return []
  }
  return parsed.errors
}

describe('R13 B1 total spec validation', () => {
  it('rejects the original malformed-expression crash before compileStackIR can reach assertNever', () => {
    const raw = mutate(makeSpec(), (spec) => {
      const cards = spec['cards'] as Array<Record<string, unknown>>
      const blocks = cards[0]!['blocks'] as Array<Record<string, unknown>>
      blocks[0]!['message'] = {
        $cond: { op: 'xor', value: { $state: 'amount' } },
        whenTrue: 'yes',
        whenFalse: 'no',
      }
    })
    expect(() => parseStackSpec(raw)).not.toThrow()
    const errors = firstError(raw)
    expect(errors.join(' ')).toContain('cards[0].blocks[0].message.$cond.op')
  })

  it('rejects unknown keys at every object level with a precise path', () => {
    const cases: readonly [string, (raw: Record<string, unknown>) => void, string][] = [
      ['root key', (raw) => (raw['extraRoot'] = true), 'extraRoot'],
      [
        'meta key',
        (raw) => ((raw['meta'] as Record<string, unknown>)['extraMeta'] = true),
        'meta.extraMeta',
      ],
      [
        'orchestration key',
        (raw) => {
          const orchestrations = raw['orchestrations'] as Record<string, Record<string, unknown>>
          orchestrations['loadRows']!['extraBinding'] = true
        },
        'orchestrations.loadRows.extraBinding',
      ],
      [
        'dataService key',
        (raw) => {
          const orchestrations = raw['orchestrations'] as Record<string, Record<string, unknown>>
          orchestrations['loadRows']!['dataService'] = {
            targetName: 'F4201',
            targetType: 'table',
            extraDataService: true,
          }
        },
        'orchestrations.loadRows.dataService.extraDataService',
      ],
      [
        'card key',
        (raw) => {
          const cards = raw['cards'] as Array<Record<string, unknown>>
          cards[0]!['extraCard'] = true
        },
        'cards[0].extraCard',
      ],
      [
        'block key',
        (raw) => {
          const cards = raw['cards'] as Array<Record<string, unknown>>
          const blocks = cards[0]!['blocks'] as Array<Record<string, unknown>>
          blocks[0]!['extraBlock'] = true
        },
        'cards[0].blocks[0].extraBlock',
      ],
      [
        'expression key',
        (raw) => {
          const cards = raw['cards'] as Array<Record<string, unknown>>
          const blocks = cards[0]!['blocks'] as Array<Record<string, unknown>>
          blocks[0]!['message'] = { $state: 'amount', extraExpr: 1 }
        },
        'cards[0].blocks[0].message.extraExpr',
      ],
      [
        'predicate key',
        (raw) => {
          const cards = raw['cards'] as Array<Record<string, unknown>>
          const blocks = cards[0]!['blocks'] as Array<Record<string, unknown>>
          blocks[0]!['visible'] = {
            op: 'eq',
            left: { $state: 'amount' },
            right: 10,
            extraPredicate: true,
          }
        },
        'cards[0].blocks[0].visible.extraPredicate',
      ],
      [
        'action key',
        (raw) => {
          const cards = raw['cards'] as Array<Record<string, unknown>>
          const blocks = cards[0]!['blocks'] as Array<Record<string, unknown>>
          cards[0]!['onEnter'] = [
            { type: 'callOrchestration', binding: 'loadRows', inputs: {}, extraAction: 1 },
          ]
          blocks[0]!['visible'] = { op: 'nonEmpty', value: { $state: 'amount' } }
        },
        'cards[0].onEnter[0].extraAction',
      ],
      [
        'approval key',
        (raw) => {
          raw['approvals'] = {
            po: {
              label: 'PO',
              amountExpr: { $state: 'amount' },
              tiers: [{ id: 'mgr', label: 'Manager', role: 'MGR', extraTier: true }],
              approveBinding: 'postOrder',
              approveInputs: {},
            },
          }
        },
        'approvals.po.tiers[0].extraTier',
      ],
      [
        'transaction step key',
        (raw) => {
          raw['transactions'] = {
            tx: {
              label: 'Tx',
              steps: [
                {
                  id: 's1',
                  label: 'Step',
                  kind: 'orchestration',
                  binding: 'postOrder',
                  inputs: {},
                  extraStep: true,
                },
              ],
            },
          }
        },
        'transactions.tx.steps[0].extraStep',
      ],
      [
        'resource key',
        (raw) => {
          raw['resources'] = {
            rows: { binding: 'loadRows', extraResource: true },
          }
        },
        'resources.rows.extraResource',
      ],
      [
        'signal key',
        (raw) => {
          raw['signals'] = {
            live: { label: 'Live', source: 'opcua', extraSignal: true },
          }
        },
        'signals.live.extraSignal',
      ],
      [
        'tag key',
        (raw) => {
          raw['tags'] = {
            temp: {
              label: 'Temp',
              defaultPath: '[default]Line/Temp',
              mode: 'read',
              extraTag: true,
            },
          }
        },
        'tags.temp.extraTag',
      ],
    ]

    for (const [label, mutateRaw, expectedPath] of cases) {
      const errors = firstError(mutate(makeSpec(), mutateRaw))
      expect(errors.join(' '), label).toContain(expectedPath)
    }
  })

  it('validates every BindingExpr and PredicateExpr variant including nested forms', () => {
    const validExpressions: readonly unknown[] = [
      'text',
      42,
      true,
      null,
      { $state: 'rows' },
      { $user: 'userId' },
      { $item: 'LITM' },
      { $template: 'x' },
      { $count: 'rows' },
      { $count: { from: 'rows', where: { op: 'eq', left: { $item: 'qty' }, right: 1 } } },
      {
        $sum: { from: 'rows', field: 'qty', where: { op: 'gt', left: { $item: 'qty' }, right: 0 } },
      },
      { $find: { from: 'rows', where: { op: 'nonEmpty', value: { $item: 'id' } } } },
      { $math: { op: 'add', left: { $state: 'amount' }, right: 1 } },
      { $derived: 'total' },
      { $today: { offsetDays: 1, format: 'jdeJulian' } },
      { $tag: 'temp' },
      { $tagQuality: 'temp' },
      { $step: 's1.id' },
      {
        $cond: { op: 'and', clauses: [{ op: 'hasRole', role: 'MGR' }] },
        whenTrue: { $math: { op: 'mul', left: 2, right: { $state: 'amount' } } },
        whenFalse: 'none',
      },
      {
        $cond: {
          op: 'or',
          clauses: [
            { op: 'not', clause: { op: 'empty', value: { $state: 'rows' } } },
            { op: 'in', value: { $state: 'amount' }, list: [1, '2', true, null] },
            {
              op: 'some',
              from: 'rows',
              where: { op: 'startsWith', left: { $item: 'id' }, right: 'A' },
            },
            {
              op: 'every',
              from: 'rows',
              where: { op: 'contains', left: { $item: 'id' }, right: 'B' },
            },
            { op: 'hasEntitlement', entitlement: 'POST_ORDER' },
            { op: 'tagGood', tag: 'temp' },
            { op: 'endsWith', left: { $state: 'amount' }, right: '0' },
            { op: 'gte', left: { $state: 'amount' }, right: 1 },
            { op: 'lt', left: { $state: 'amount' }, right: 1 },
            { op: 'lte', left: { $state: 'amount' }, right: 1 },
            { op: 'ne', left: { $state: 'amount' }, right: 1 },
          ],
        },
        whenTrue: 'ok',
        whenFalse: 'no',
      },
    ]

    for (const expr of validExpressions) {
      const raw = mutate(makeSpec(), (spec) => {
        const cards = spec['cards'] as Array<Record<string, unknown>>
        const blocks = cards[0]!['blocks'] as Array<Record<string, unknown>>
        blocks[0]!['message'] = expr
      })
      expect(parseStackSpec(raw).ok, JSON.stringify(expr)).toBe(true)
    }

    const malformed: readonly [unknown, string][] = [
      [{ $state: 42 }, 'message.$state'],
      [{ $user: 'notAField' }, 'message.$user'],
      [{ $math: { op: 'pow', left: 1, right: 2 } }, 'message.$math.op'],
      [{ $math: { op: 'add', left: 1 } }, 'message.$math.right'],
      [{ $count: { from: 1 } }, 'message.$count.from'],
      [{ $sum: { from: 'rows', field: 1 } }, 'message.$sum.field'],
      [{ $find: { from: 'rows', where: { op: 'nope', value: 1 } } }, 'message.$find.where.op'],
      [{ $today: { format: 'weird' } }, 'message.$today.format'],
      [{ $cond: { op: 'eq', left: 1 }, whenTrue: 'a', whenFalse: 'b' }, 'message.$cond.right'],
      [{ $unknown: 1 }, 'message'],
    ]

    for (const [expr, expectedPath] of malformed) {
      const raw = mutate(makeSpec(), (spec) => {
        const cards = spec['cards'] as Array<Record<string, unknown>>
        const blocks = cards[0]!['blocks'] as Array<Record<string, unknown>>
        blocks[0]!['message'] = expr
      })
      const errors = firstError(raw)
      expect(errors.join(' '), JSON.stringify(expr)).toContain(expectedPath)
    }
  })

  it('rejects malformed card blocks and onEnter actions with errors inside the card', () => {
    const cases: readonly [string, (raw: Record<string, unknown>) => void, string][] = [
      [
        'blocks wrong type',
        (raw) => {
          const cards = raw['cards'] as Array<Record<string, unknown>>
          cards[0]!['blocks'] = 'not-an-array'
        },
        'cards[0].blocks',
      ],
      [
        'nested block unknown key',
        (raw) => {
          const cards = raw['cards'] as Array<Record<string, unknown>>
          cards[0]!['blocks'] = [
            {
              kind: 'section',
              id: 'sec',
              title: 'Section',
              blocks: [
                {
                  kind: 'banner',
                  id: 'note',
                  tone: 'info',
                  message: 'Hello',
                  extraNested: true,
                },
              ],
            },
          ]
        },
        'cards[0].blocks[0].blocks[0].extraNested',
      ],
      [
        'nested block malformed expression',
        (raw) => {
          const cards = raw['cards'] as Array<Record<string, unknown>>
          cards[0]!['blocks'] = [
            {
              kind: 'section',
              id: 'sec',
              title: 'Section',
              blocks: [
                {
                  kind: 'banner',
                  id: 'note',
                  tone: 'info',
                  message: { $math: { op: 'pow', left: 1, right: 2 } },
                },
              ],
            },
          ]
        },
        'cards[0].blocks[0].blocks[0].message.$math.op',
      ],
      [
        'nested block bad onSuccess',
        (raw) => {
          const cards = raw['cards'] as Array<Record<string, unknown>>
          cards[0]!['blocks'] = [
            {
              kind: 'actions',
              id: 'act',
              buttons: [
                {
                  id: 'send',
                  label: 'Send',
                  actions: [
                    {
                      type: 'callOrchestration',
                      binding: 'loadRows',
                      inputs: {},
                      onSuccess: [{ type: 'setState', key: 'amount' }],
                    },
                  ],
                },
              ],
            },
          ]
        },
        'cards[0].blocks[0].buttons[0].actions[0].onSuccess[0].value',
      ],
      [
        'onEnter wrong type',
        (raw) => {
          const cards = raw['cards'] as Array<Record<string, unknown>>
          cards[0]!['onEnter'] = { type: 'closeDrawer' }
        },
        'cards[0].onEnter',
      ],
      [
        'nested onEnter malformed expression',
        (raw) => {
          const cards = raw['cards'] as Array<Record<string, unknown>>
          cards[0]!['onEnter'] = [{ type: 'setState', key: 'amount', value: { $state: 42 } }]
        },
        'cards[0].onEnter[0].value.$state',
      ],
      [
        'nested onEnter onSuccess action',
        (raw) => {
          const cards = raw['cards'] as Array<Record<string, unknown>>
          cards[0]!['onEnter'] = [
            {
              type: 'callOrchestration',
              binding: 'loadRows',
              inputs: {},
              onSuccess: [{ type: 'setState', key: 'amount' }],
            },
          ]
        },
        'cards[0].onEnter[0].onSuccess[0].value',
      ],
    ]

    for (const [label, mutateRaw, expectedPath] of cases) {
      const errors = firstError(mutate(makeSpec(), mutateRaw))
      expect(errors.join(' '), label).toContain(expectedPath)
    }
  })

  it('rejects duplicate tab keys inside card blocks', () => {
    const raw = mutate(makeSpec(), (spec) => {
      const cards = spec['cards'] as Array<Record<string, unknown>>
      cards[0]!['blocks'] = [
        {
          kind: 'tabs',
          id: 'tabs',
          tabs: [
            { key: 'details', label: 'Details', blocks: [] },
            { key: 'details', label: 'Details again', blocks: [] },
          ],
        },
      ]
    })
    const errors = firstError(raw)
    expect(errors.join(' ')).toContain(
      'cards[0].blocks[0].tabs[1].key "details" is duplicated inside cards[0].blocks[0]',
    )
  })

  it('requires a focusField onEnter action to name fieldId or stateKey', () => {
    const raw = mutate(makeSpec(), (spec) => {
      const cards = spec['cards'] as Array<Record<string, unknown>>
      cards[0]!['onEnter'] = [{ type: 'focusField' }]
    })
    const errors = firstError(raw)
    expect(errors.join(' ')).toContain('cards[0].onEnter[0] must specify fieldId or stateKey')
  })
})
