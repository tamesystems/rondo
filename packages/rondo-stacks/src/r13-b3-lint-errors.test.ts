import { describe, expect, it } from 'vite-plus/test'

import {
  lintStackSpec,
  lintStackSpecForPublish,
  parseStackSpec,
  preflightStackSpecForPublishAsync,
  type LintFinding,
  type StackAction,
  type StackBlock,
  type StackSpec,
} from './core.ts'

type Bindings = StackSpec['orchestrations']
type Footprint = 'read-only' | 'mutates' | 'external-io' | 'unknown-unverified'

const query = (name: string) =>
  ({ name, label: 'Lookup', mode: 'query', inputFormat: 'inputs' }) as const

const provenPost = {
  name: 'ORCH_CUSTOM_POST',
  label: 'Post',
  mode: 'mutation',
  inputFormat: 'inputs',
  confirmationEvidence: { requiredKeys: ['documentNumber'] },
} as const

const unprovenPost = {
  name: 'ORCH_CUSTOM_POST',
  label: 'Post',
  mode: 'mutation',
  inputFormat: 'inputs',
} as const

const recover: readonly StackAction[] = [{ type: 'navigate', cardId: 'main' }]

function actionsBlock(actions: readonly StackAction[], id = 'go'): StackBlock {
  return { kind: 'actions', id: 'acts', buttons: [{ id, label: 'Run', actions }] }
}

function bulkTable(binding: string): StackBlock {
  return {
    kind: 'table',
    id: 'lines',
    title: 'Lines',
    rowsPath: 'rows',
    columns: [{ key: 'id', label: 'ID' }],
    bulkAction: { label: 'Post selected', binding, inputs: {}, confirm: true },
  }
}

function specWith(
  orchestrations: Bindings,
  blocks: readonly StackBlock[] = [],
  overrides: Partial<StackSpec> = {},
): StackSpec {
  return {
    version: 1,
    meta: { id: 'r13-b3', title: 'R13 B3', targets: ['e1'] },
    initialCard: 'main',
    initialState: { rows: [] },
    orchestrations,
    cards: [{ id: 'main', title: 'Main', blocks }],
    ...overrides,
  }
}

const only = (findings: readonly LintFinding[], code: LintFinding['code']) =>
  findings.filter((f) => f.code === code)

const errorsAt = (findings: readonly LintFinding[]) =>
  findings.filter((f) => f.severity === 'error').map((f) => [f.code, f.location])

describe('R13.B3.2: declared binding mode against the real footprint', () => {
  it('rejects a query binding that targets a write in the JDE contract registry', () => {
    const spec = specWith({ read: query('ORCH_P4312_RECEIVE_PO_LINES') })
    for (const lint of [lintStackSpec, lintStackSpecForPublish]) {
      expect(only(lint(spec), 'BINDING_MODE_FOOTPRINT_MISMATCH')).toEqual([
        {
          severity: 'error',
          code: 'BINDING_MODE_FOOTPRINT_MISMATCH',
          message:
            'Binding "Lookup" is set to query, but service "ORCH_P4312_RECEIVE_PO_LINES" writes to EnterpriseOne. Set its mode to mutation.',
          location: 'orchestrations.read',
        },
      ])
    }
  })

  it.each<[Footprint, string]>([
    ['mutates', 'writes to EnterpriseOne'],
    ['external-io', 'calls external systems or sends notifications'],
    ['unknown-unverified', 'could not be verified as read-only'],
  ])('rejects a query binding with a %s footprint', (footprint, reason) => {
    const spec = specWith({ read: query('ORCH_CUSTOM') })
    const orchestrationFootprints = new Map([['ORCH_CUSTOM', footprint]])
    for (const lint of [lintStackSpec, lintStackSpecForPublish]) {
      const found = only(lint(spec, { orchestrationFootprints }), 'BINDING_MODE_FOOTPRINT_MISMATCH')
      expect(found.map((f) => [f.severity, f.location])).toEqual([['error', 'orchestrations.read']])
      expect(found[0]?.message).toContain(reason)
    }
  })

  it.each(['mutates', 'external-io'] as const)(
    'blocks %s query bindings in async publish preflight',
    async (footprint) => {
      const spec = specWith({ read: query('ORCH_CUSTOM') })
      expect((await preflightStackSpecForPublishAsync(spec)).ok).toBe(true)
      const result = await preflightStackSpecForPublishAsync(spec, {
        orchestrationFootprints: new Map([['ORCH_CUSTOM', footprint]]),
      })
      expect(result.ok).toBe(false)
      expect(errorsAt(result.findings)).toEqual([
        ['BINDING_MODE_FOOTPRINT_MISMATCH', 'orchestrations.read'],
      ])
    },
  )

  it('accepts a read-only footprint, a query contract, and a mutation binding on a write', () => {
    const spec = specWith({
      custom: query('ORCH_CUSTOM'),
      contractRead: query('ORCH_F4311_OPEN_PO_LINES'),
      post: provenPost,
    })
    const orchestrationFootprints = new Map<string, Footprint>([
      ['ORCH_CUSTOM', 'read-only'],
      ['ORCH_CUSTOM_POST', 'mutates'],
    ])
    expect(
      only(lintStackSpec(spec, { orchestrationFootprints }), 'BINDING_MODE_FOOTPRINT_MISMATCH'),
    ).toEqual([])
  })

  it('does not let a read-only footprint override a write contract', () => {
    const spec = specWith({ read: query('ORCH_P4114_INVENTORY_ADJUST') })
    const orchestrationFootprints = new Map<string, Footprint>([
      ['ORCH_P4114_INVENTORY_ADJUST', 'read-only'],
    ])
    expect(
      only(lintStackSpec(spec, { orchestrationFootprints }), 'BINDING_MODE_FOOTPRINT_MISMATCH'),
    ).toHaveLength(1)
  })
})

describe('R13.B3.4: contract-backed MISSING_REQUIRED_INPUT', () => {
  const balances = query('ORCH_F41021_ITEM_BALANCES')
  const call = (inputs: Readonly<Record<string, string>>): StackBlock =>
    actionsBlock([{ type: 'callOrchestration', binding: 'read', inputs }])

  it('is a draft error when the contract requires an input the action omits', () => {
    const spec = specWith({ read: balances }, [call({})])
    expect(only(lintStackSpec(spec), 'MISSING_REQUIRED_INPUT')).toEqual([
      {
        severity: 'error',
        code: 'MISSING_REQUIRED_INPUT',
        message:
          'Required input "BranchPlant" for "ORCH_F41021_ITEM_BALANCES" is not mapped in this action.',
        location: 'cards.main.acts.go',
      },
    ])
  })

  it('is a draft error for a declared required input', () => {
    const declared = {
      ...query('ORCH_CUSTOM'),
      declaredInputs: [{ name: 'OrderNo', type: 'String', required: true }],
    } as const
    const findings = lintStackSpec(specWith({ read: declared }, [call({})]))
    expect(only(findings, 'MISSING_REQUIRED_INPUT').map((f) => f.severity)).toEqual(['error'])
  })

  it('keeps contract requirements when declared inputs disagree, without duplicates', () => {
    const declared = {
      ...balances,
      declaredInputs: [
        { name: 'BranchPlant', type: 'String', required: true },
        { name: 'Extra', type: 'String', required: true },
      ],
    } as const
    const findings = lintStackSpec(specWith({ read: declared }, [call({})]))
    expect(only(findings, 'MISSING_REQUIRED_INPUT')).toHaveLength(2)

    const weaker = {
      ...balances,
      declaredInputs: [{ name: 'BranchPlant', type: 'String', required: false }],
    } as const
    const weakened = lintStackSpec(specWith({ read: weaker }, [call({})]))
    expect(only(weakened, 'MISSING_REQUIRED_INPUT')).toHaveLength(1)
  })

  it('passes when every required input is mapped and ignores optional inputs', () => {
    const spec = specWith({ read: balances }, [call({ BranchPlant: '30' })])
    expect(only(lintStackSpec(spec), 'MISSING_REQUIRED_INPUT')).toEqual([])
  })
})

describe('R13.B3.1 / B3.3 / B3.5: publish safety rules', () => {
  const post = (extra: Partial<Extract<StackAction, { type: 'callOrchestration' }>> = {}) =>
    ({
      type: 'callOrchestration',
      binding: 'post',
      inputs: {},
      confirm: true,
      onFailure: recover,
      ...extra,
    }) satisfies StackAction

  const transaction = (extra: Partial<Extract<StackAction, { type: 'runTransaction' }>> = {}) =>
    specWith(
      { post: provenPost },
      [
        actionsBlock([
          {
            type: 'runTransaction',
            transactionId: 'receive',
            confirm: true,
            onFailure: recover,
            ...extra,
          },
        ]),
      ],
      {
        transactions: {
          receive: {
            label: 'Receive',
            steps: [
              { id: 'post', label: 'Post', kind: 'orchestration', binding: 'post', inputs: {} },
            ],
          },
        },
      },
    )

  it('passes a mutation call with confirmation, onFailure and confirmationEvidence opt-out', () => {
    const spec = specWith({ post: provenPost }, [actionsBlock([post()])])
    expect(parseStackSpec(spec).ok).toBe(true)
    expect(errorsAt(lintStackSpecForPublish(spec))).toEqual([])
  })

  it('requires onFailure on a mutation call', () => {
    const spec = specWith({ post: provenPost }, [actionsBlock([post({ onFailure: [] })])])
    expect(errorsAt(lintStackSpecForPublish(spec))).toEqual([
      ['MUTATION_MISSING_ON_FAILURE', 'cards.main.acts.go'],
    ])
  })

  it('does not exempt a button whose id is bulkAction from onFailure', () => {
    const spec = specWith({ post: provenPost }, [
      actionsBlock([post({ onFailure: [] })], 'bulkAction'),
    ])
    expect(errorsAt(lintStackSpecForPublish(spec))).toEqual([
      ['MUTATION_MISSING_ON_FAILURE', 'cards.main.acts.bulkAction'],
    ])
  })

  it('requires onFailure on runTransaction', () => {
    expect(errorsAt(lintStackSpecForPublish(transaction()))).toEqual([])
    expect(errorsAt(lintStackSpecForPublish(transaction({ onFailure: undefined })))).toEqual([
      ['MUTATION_MISSING_ON_FAILURE', 'cards.main.acts.go'],
    ])
  })

  it('requires confirmationEvidence or reconcileBinding on button and bulk mutations', () => {
    for (const block of [actionsBlock([post()]), bulkTable('post')]) {
      const codes = errorsAt(
        lintStackSpecForPublish(specWith({ post: unprovenPost }, [block])),
      ).map(([code]) => code)
      expect(codes).toEqual([
        'MUTATION_MISSING_CONFIRMATION_EVIDENCE',
        'MUTATION_MISSING_RECONCILE',
      ])
    }
  })

  it('exempts a bulk action from onFailure but not from confirmationEvidence', () => {
    const spec = specWith({ post: provenPost }, [bulkTable('post')])
    expect(parseStackSpec(spec).ok).toBe(true)
    expect(errorsAt(lintStackSpecForPublish(spec))).toEqual([])

    const reconciled = {
      ...unprovenPost,
      reconcileBinding: { bindingKey: 'read' },
    } as const
    const withoutEvidence = specWith({ post: reconciled, read: query('ORCH_CUSTOM') }, [
      bulkTable('post'),
    ])
    expect(errorsAt(lintStackSpecForPublish(withoutEvidence))).toEqual([
      ['MUTATION_MISSING_CONFIRMATION_EVIDENCE', 'orchestrations.post'],
    ])
  })

  it('warns about a missing confirmation in draft and blocks publish', () => {
    const spec = specWith({ post: provenPost }, [actionsBlock([post({ confirm: false })])])
    const draft = only(lintStackSpec(spec), 'MUTATION_WITHOUT_CONFIRM')
    expect(draft.map((f) => f.severity)).toEqual(['warning'])
    expect(errorsAt(lintStackSpecForPublish(spec))).toEqual([
      ['MUTATION_WITHOUT_CONFIRM', 'cards.main.acts.go'],
    ])
  })

  it('reports an orphan card in publish only, and a drawer-only orphan in draft too', () => {
    const orphan = { id: 'orphan', title: 'Orphan', blocks: [] }
    const spec = specWith({}, [], {
      cards: [{ id: 'main', title: 'Main', blocks: [] }, orphan],
    })
    expect(only(lintStackSpec(spec), 'UNREACHABLE_CARD')).toEqual([])
    expect(errorsAt(lintStackSpecForPublish(spec))).toEqual([['UNREACHABLE_CARD', 'cards.orphan']])

    const drawer = specWith({}, [], {
      cards: [
        { id: 'main', title: 'Main', blocks: [] },
        {
          ...orphan,
          blocks: [
            actionsBlock([{ type: 'navigate', cardId: 'side', presentation: 'drawer' }], 'open'),
          ],
        },
        { id: 'side', title: 'Side', blocks: [] },
      ],
    })
    expect(only(lintStackSpec(drawer), 'UNREACHABLE_CARD').map((f) => f.location)).toEqual([
      'cards.side',
    ])
  })
})
