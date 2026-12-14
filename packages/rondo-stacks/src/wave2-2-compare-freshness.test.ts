import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it } from 'vite-plus/test'

import { createMemoryStackRuntimeEnv } from './bulk-recovery.ts'
import { compareRows, evaluateReconcileEvidence, isTruncatedJdeReply } from './compare.ts'
import { lintStackSpec } from './lint.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'

describe('Wave 2.2: Unified compare primitive (freshness guard + bounded read-back evidence)', () => {
  it('detects truncated AIS replies (moreRecords / nextPageLink) as inconclusive and preserves leading zeros', () => {
    expect(isTruncatedJdeReply({ data: { gridData: { summary: { moreRecords: true } } } })).toBe(
      true,
    )
    expect(isTruncatedJdeReply({ nextPageLink: '/jderest/v2/dataservice?page=2' })).toBe(true)
    expect(isTruncatedJdeReply({ rows: [{ item: '00240118' }] })).toBe(false)

    const truncated = compareRows(
      [{ item: '00240118', openQty: 10 }],
      [{ item: '00240118', openQty: 10 }],
      { keys: ['item'], expect: [{ field: 'openQty' }], truncated: true },
    )
    expect(truncated.status).toBe('inconclusive')
    expect(truncated.truncated).toBe(true)

    // Leading zeros must not falsely match stripped numbers.
    const leadingZero = compareRows(
      [{ item: '00240118', openQty: 10 }],
      [{ item: '240118', openQty: 10 }],
      { keys: ['item'] },
    )
    expect(leadingZero.status).toBe('drifted')
  })

  it('aborts pre-submit freshnessCheck as not-sent on drift or truncation before any mutation fires', async () => {
    let liveReply: unknown = {
      rows: [{ lineNumber: '1.000', item: '00240118', openQty: 7 }],
    }
    let postCalls = 0

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wave2-2-freshness', title: 'Wave 2.2 Freshness' },
      orchestrations: {
        getLines: {
          name: 'ORCH_GET_LINES',
          label: 'Get Open Lines',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'rows',
        },
        postReceipt: {
          name: 'ORCH_POST_RECEIPT',
          label: 'Post Receipt',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      initialState: {
        orderNumber: '45120',
        staged: [{ lineNumber: '1.000', item: '00240118', openQty: 10, receiveQty: 5 }],
      },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }

    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        async invoke(name) {
          if (name === 'ORCH_GET_LINES') {
            return liveReply
          }
          postCalls += 1
          return { jde__status: 'SUCCESS' }
        },
      },
    }

    const session = new StackSession(() => {}, createMemoryStackRuntimeEnv('freshness'))
    session.sync(spec, e1)
    session.startCurrentCard()

    const submitActions = [
      {
        type: 'freshnessCheck' as const,
        binding: 'getLines',
        inputs: { orderNumber: { $state: 'orderNumber' } },
        stagedRowsPath: 'staged',
        keys: ['lineNumber', 'item'],
        expect: [{ field: 'openQty', mode: 'eq' as const }],
      },
      {
        type: 'callOrchestration' as const,
        binding: 'postReceipt',
        inputs: { orderNumber: { $state: 'orderNumber' } },
      },
    ]

    // 1. Drift (openQty dropped 10 -> 7): halts as not-sent; postReceipt never called.
    const driftOutcome = await session.runActions(submitActions)
    expect(driftOutcome).toBe('halted')
    expect(postCalls).toBe(0)
    expect(session.snapshot.notice?.headline).toContain('not sent')

    // 2. Truncated live reply (moreRecords: true): halts as not-sent; postReceipt never called.
    liveReply = {
      moreRecords: true,
      rows: [{ lineNumber: '1.000', item: '00240118', openQty: 10 }],
    }
    const truncatedOutcome = await session.runActions(submitActions)
    expect(truncatedOutcome).toBe('halted')
    expect(postCalls).toBe(0)
    expect(session.snapshot.notice?.headline).toContain('incomplete')

    // 3. Complete matching reply: freshness passes and postReceipt executes!
    liveReply = {
      moreRecords: false,
      rows: [{ lineNumber: '1.000', item: '00240118', openQty: 10 }],
    }
    const okOutcome = await session.runActions(submitActions)
    expect(okOutcome).toBe('completed')
    expect(postCalls).toBe(1)
  })

  it('produces confirmed / absent / ambiguous evidence in reconcileBinding.match without ever auto-replaying', async () => {
    let checkReply: unknown = {
      rows: [{ lineNumber: '1.000', item: '00240118', openQty: 5 }],
    }
    let writeCalls = 0

    const spec: StackSpec = {
      version: 1,
      meta: { id: 'wave2-2-reconcile', title: 'Wave 2.2 Reconcile' },
      orchestrations: {
        postReceipt: {
          name: 'ORCH_POST_RECEIPT',
          label: 'Post Receipt',
          mode: 'mutation',
          inputFormat: 'inputs',
          reconcileBinding: {
            bindingKey: 'checkLines',
            baselineRowsPath: 'openLines',
            match: {
              keys: ['lineNumber', 'item'],
              expect: [{ field: 'openQty', stagedField: 'receiveQty', mode: 'decreasedBy' }],
            },
          },
        },
        checkLines: {
          name: 'ORCH_CHECK_LINES',
          label: 'Check Open Lines',
          mode: 'query',
          inputFormat: 'inputs',
          resultPath: 'rows',
        },
      },
      initialState: {
        openLines: [{ lineNumber: '1.000', item: '00240118', openQty: 10 }],
      },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }

    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        async invoke(name) {
          if (name === 'ORCH_POST_RECEIPT') {
            writeCalls += 1
            throw new OutcomeUnknownError('Connection dropped mid-post')
          }
          return checkReply
        },
      },
    }

    const session = new StackSession(() => {}, createMemoryStackRuntimeEnv('reconcile'))
    session.sync(spec, e1)
    session.startCurrentCard()

    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postReceipt',
        inputs: { lineNumber: '1.000', item: '00240118', receiveQty: 5 },
      },
    ])
    expect(writeCalls).toBe(1)
    expect(session.snapshot.pendingReconcile?.status).toBe('uncertain')

    // Case A: Baseline 10 -> live 5 (decreasedBy 5) => confirmed evidence, still locked until operator unlocks!
    await session.checkPendingReconcile()
    expect(session.snapshot.reconcileCheck.phase).toBe('checked')
    expect(session.snapshot.reconcileCheck.verdict).toBe('confirmed')
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(writeCalls).toBe(1)

    // Case B: Baseline 10 -> live 10 (unchanged) => absent evidence, NEVER auto-replays!
    checkReply = { rows: [{ lineNumber: '1.000', item: '00240118', openQty: 10 }] }
    await session.checkPendingReconcile()
    expect(session.snapshot.reconcileCheck.verdict).toBe('absent')
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(writeCalls).toBe(1)

    // Case C: Truncated check reply => ambiguous evidence!
    checkReply = {
      moreRecords: true,
      rows: [{ lineNumber: '1.000', item: '00240118', openQty: 10 }],
    }
    await session.checkPendingReconcile()
    expect(session.snapshot.reconcileCheck.verdict).toBe('ambiguous')

    // Direct helper check: legacy checkpoint without frozen inputs -> ambiguous.
    const legacy = evaluateReconcileEvidence(
      {
        specId: 'legacy',
        bindingKey: 'postReceipt',
        orchestration: 'ORCH_POST_RECEIPT',
        label: 'Post',
        inputsSummary: 'qty=5',
        status: 'uncertain',
        message: 'Timeout',
        updatedAt: 1,
      },
      { rows: [] },
      [],
      { keys: ['lineNumber'] },
    )
    expect(legacy.verdict).toBe('ambiguous')
  })

  it('lints freshnessCheck bindings to forbid mutations', () => {
    const badSpec: StackSpec = {
      version: 1,
      meta: { id: 'bad-freshness', title: 'Bad Freshness' },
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
              kind: 'actions',
              id: 'acts',
              buttons: [
                {
                  id: 'go',
                  label: 'Go',
                  actions: [
                    {
                      type: 'freshnessCheck',
                      binding: 'writeOp',
                      inputs: {},
                      stagedRowsPath: 'staged',
                      keys: ['id'],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }
    const findings = lintStackSpec(badSpec)
    expect(findings.some((f) => f.code === 'MUTATION_IN_FRESHNESS_CHECK')).toBe(true)
  })
})
