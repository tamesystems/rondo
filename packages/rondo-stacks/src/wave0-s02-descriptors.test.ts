import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  actionTreeRequiresFormValidation,
  analyzeStackDataFlow,
  classifyActionEffect,
  extractBindingExprRefs,
  hasBlockChildSlot,
  insertBlockIntoContainerSlot,
  insertBlockIntoSlot,
  projectReadOnlyActions,
  readMutationCheckpointAsync,
  removeBlockFromSlot,
  StackSession,
  type StackAction,
  type StackBlock,
  type StackSpec,
} from './core.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

function baseSpec(overrides?: Partial<StackSpec>): StackSpec {
  return {
    version: 1,
    meta: { id: 's02-test', title: 'S0.2 Test' },
    orchestrations: {
      lookup: { name: 'ORCH_LOOKUP', label: 'Lookup', mode: 'query', inputFormat: 'inputs' },
      postWrite: {
        name: 'ORCH_POST',
        label: 'Post Write',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmMessage: 'Confirm post?',
      },
      failQuery: { name: 'ORCH_FAIL', label: 'Fail Query', mode: 'query', inputFormat: 'inputs' },
    },
    initialState: { qty: '1', scanned: '', afterScanRan: false },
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
                id: 'scan1',
                kind: 'scan',
                label: 'Scan',
                stateKey: 'scanned',
                scanRules: [
                  {
                    id: 'r1',
                    label: 'Item',
                    prefix: 'IT-',
                    onMatch: [{ type: 'callOrchestration', binding: 'failQuery', inputs: {} }],
                  },
                ],
                onScan: [{ type: 'setState', key: 'afterScanRan', value: true }],
              },
            ],
            actions: [],
          },
        ],
      },
    ],
    ...overrides,
  }
}

describe('Wave 0 S0.2 — action/block descriptors, data-flow lineage, and session action outcomes', () => {
  it('recursively strips nested mutations and printLabel from read-only action projections', () => {
    const spec = baseSpec()
    const actions: StackAction[] = [
      {
        type: 'callOrchestration',
        binding: 'lookup',
        inputs: {},
        onSuccess: [
          { type: 'setState', key: 'ok', value: true },
          { type: 'callOrchestration', binding: 'postWrite', inputs: {} },
          { type: 'printLabel', label: 'Pallet Label', format: 'zpl', zplTemplate: '^XA^XZ' },
        ],
      },
      { type: 'printLabel', label: 'Top Label', format: 'zpl', zplTemplate: '^XA^XZ' },
    ]

    expect(classifyActionEffect(spec, actions[0]!)).toBe('mutation')
    expect(classifyActionEffect(spec, actions[1]!)).toBe('print')

    const projected = projectReadOnlyActions(spec, actions)
    expect(projected).toHaveLength(1)
    expect(projected[0]?.type).toBe('callOrchestration')
    if (projected[0]?.type === 'callOrchestration') {
      expect(projected[0].onSuccess).toEqual([{ type: 'setState', key: 'ok', value: true }])
    }
  })

  it('requires form validation for runTransaction, writeTag, printLabel, and runUbe', () => {
    expect(
      actionTreeRequiresFormValidation([{ type: 'runTransaction', transactionId: 'tx1' }]),
    ).toBe(true)
    expect(actionTreeRequiresFormValidation([{ type: 'writeTag', tag: 'ack', value: 1 }])).toBe(
      true,
    )
    expect(
      actionTreeRequiresFormValidation([
        { type: 'printLabel', label: 'Box', format: 'zpl', zplTemplate: '^XA^XZ' },
      ]),
    ).toBe(true)
    expect(
      actionTreeRequiresFormValidation([
        { type: 'runUbe', reportName: 'R42565', reportVersion: 'XJDE0001' },
      ]),
    ).toBe(true)
    expect(actionTreeRequiresFormValidation([{ type: 'setState', key: 'x', value: 1 }])).toBe(false)
  })

  it('extracts state refs inside $cond predicates and repeatingInputs / printLabel.inputs', () => {
    const refs = extractBindingExprRefs({
      $cond: { op: 'gt', left: { $state: 'qty' }, right: 0 },
      whenTrue: { $state: 'branch' },
      whenFalse: 'DEFAULT',
    })
    expect(refs.filter((r) => r.kind === 'state').map((r) => r.rootKey)).toEqual(['qty', 'branch'])

    const spec = baseSpec({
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
                  id: 'b1',
                  label: 'Run',
                  actions: [
                    {
                      type: 'callOrchestration',
                      binding: 'lookup',
                      inputs: {
                        flag: {
                          $cond: { op: 'eq', left: { $state: 'modeFlag' }, right: 'LIVE' },
                          whenTrue: 'Y',
                          whenFalse: 'N',
                        },
                      },
                      repeatingInputs: { lineBranch: { $state: 'repeatBranch' } },
                      onSuccess: [
                        {
                          type: 'printLabel',
                          label: 'Tag',
                          format: 'zpl',
                          zplTemplate: '^XA^XZ',
                          binding: 'postWrite',
                          inputs: { lot: { $state: 'printLot' } },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    })
    const flow = analyzeStackDataFlow(spec)
    expect(flow.byStateKey.modeFlag?.readers.length).toBeGreaterThan(0)
    expect(flow.byStateKey.repeatBranch?.readers.length).toBeGreaterThan(0)
    expect(flow.byStateKey.printLot?.readers.length).toBeGreaterThan(0)
    expect(flow.byOrchestration.postWrite?.length).toBeGreaterThan(0)
  })

  it('inserts and removes child blocks through keyed slot descriptors', () => {
    const split: StackBlock = {
      kind: 'split',
      id: 'sp1',
      left: [{ kind: 'banner', id: 'b-left', tone: 'info', message: 'L' }],
      right: [],
    }
    const inserted: StackBlock = { kind: 'banner', id: 'b-right', tone: 'success', message: 'R' }
    expect(hasBlockChildSlot(split)).toBe(true)
    expect(hasBlockChildSlot(split, 'right')).toBe(true)
    expect(hasBlockChildSlot(split, 'blocks')).toBe(false)

    const withRight = insertBlockIntoSlot(split, inserted, 'right')
    expect(withRight.kind === 'split' && withRight.right.map((b) => b.id)).toEqual(['b-right'])

    const removed = removeBlockFromSlot(withRight, 'b-right', 'right')
    expect(removed.kind === 'split' && removed.right).toEqual([])

    const nested = insertBlockIntoContainerSlot([split], 'sp1', inserted, 'left', 0)
    expect(nested[0]?.kind === 'split' && nested[0].left.map((b) => b.id)).toEqual([
      'b-right',
      'b-left',
    ])
  })

  it('halts scan follow-up onScan when rule.onMatch halts and expires stale confirmations on state change', async () => {
    const run = vi.fn(async (name: string) => {
      if (name === 'ORCH_FAIL') {
        throw new Error('Item not found')
      }
      return { ok: true }
    })
    const { client } = createFakeOrchestrationClient((call) => run(call.orchestration))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client,
    }
    const spec = baseSpec()
    const env = createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)

    const form = spec.cards[0]!.blocks[0]!
    if (form.kind !== 'form') {
      throw new Error('expected form')
    }
    await session.submitScan(form.fields[0]!, 'IT-999\n')
    expect(session.snapshot.state.afterScanRan).toBe(false)

    // Trigger confirmation prompt, then mutate state before confirming -> must fail closed.
    const outcome = await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postWrite',
        inputs: { qty: { $state: 'qty' } },
      },
    ])
    expect(outcome).toBe('suspended')
    const confirm = session.snapshot.pendingConfirm
    expect(confirm).toBeDefined()

    // Mutate state while confirmation modal is open
    session.setState('qty', '999')
    run.mockClear()
    confirm!.onConfirm()

    expect(run).not.toHaveBeenCalled()
    expect(session.snapshot.pendingConfirm).toBeUndefined()
    expect(session.snapshot.notice?.headline).toBe('Confirmation expired')
  })

  it('settles durable mutation checkpoints even if the session is disposed while the call is in flight', async () => {
    let resolveCall!: (reply: unknown) => void
    let markDispatched!: () => void
    const dispatched = new Promise<void>((resolve) => {
      markDispatched = resolve
    })
    const { client } = createFakeOrchestrationClient(
      () =>
        new Promise((resolve) => {
          resolveCall = resolve
          markDispatched()
        }),
    )
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client,
    }
    const spec = baseSpec({
      orchestrations: {
        postDirect: {
          name: 'ORCH_POST_DIRECT',
          label: 'Post Direct',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
    })
    const env = createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)

    const pending = session.runActions([
      { type: 'callOrchestration', binding: 'postDirect', inputs: {} },
    ])
    await dispatched
    expect(await readMutationCheckpointAsync('s02-test', env)).toBeDefined()

    // Dispose session while mutation is in flight, then let JDE confirm success.
    session.dispose()
    resolveCall({ jde__status: 'SUCCESS' })
    await pending

    // Durable checkpoint MUST have been cleared despite disposal.
    expect(await readMutationCheckpointAsync('s02-test', env)).toBeUndefined()
  })
})
