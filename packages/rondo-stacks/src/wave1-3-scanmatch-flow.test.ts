import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { describe, expect, it } from 'vite-plus/test'

import { evaluateScanMatch, parseStackSpec, StackSession, type StackSpec } from './core.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

describe('Wave 1.3 — scanMatch and conditional action flow (if, assert, confirm, onFailure, feedback, focusField)', () => {
  it('matches barcodes against loaded rows and pack-conversion tables with first/unique pick semantics', () => {
    const ctx = {
      user: { userId: 'OP1' },
      state: {
        openLines: [
          { lineNo: '1', item: '00500', upc: '000123456', status: 'OPEN', qty: 10 },
          { lineNo: '2', item: '00500', upc: '000123456', status: 'CLOSED', qty: 5 },
          { lineNo: '3', item: '00900', upc: '000999999', status: 'OPEN', qty: 2 },
        ],
        packs: [{ barcode: 'CASE-500', item: '00500', packQty: 12 }],
      },
    }

    // Pack conversion maps CASE-500 -> item 00500 with packQty 12, filtered by status=OPEN
    const packHit = evaluateScanMatch(
      {
        type: 'scanMatch',
        value: 'CASE-500',
        rowsPath: 'openLines',
        keys: ['item', 'upc'],
        packTablePath: 'packs',
        packBarcodeKey: 'barcode',
        packItemKey: 'item',
        packQtyKey: 'packQty',
        where: { op: 'eq', left: { $item: 'status' }, right: 'OPEN' },
        pick: 'unique',
      },
      ctx,
    )
    expect(packHit.status).toBe('matched')
    if (packHit.status === 'matched') {
      expect(packHit.row.lineNo).toBe('1')
      expect(packHit.quantity).toBe(12)
    }

    // Without status filter, unique pick rejects ambiguous 2-row match
    const ambiguous = evaluateScanMatch(
      {
        type: 'scanMatch',
        value: '00500',
        rowsPath: 'openLines',
        keys: ['item'],
        pick: 'unique',
      },
      ctx,
    )
    expect(ambiguous.status).toBe('ambiguous')
  })

  it('executes scanMatch + if/then/else + assert + confirm + feedback + focusField end to end', async () => {
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'w13-flow', title: 'W1.3 Flow' },
      orchestrations: {},
      initialState: {
        scanned: '',
        openLines: [{ lineNo: '1', item: '00500', openQty: 5 }],
        staged: [],
        matchedLine: null,
        matchedQty: 0,
        afterConfirm: false,
      },
      initialCard: 'main',
      cards: [
        {
          id: 'main',
          title: 'Pick',
          blocks: [
            {
              kind: 'split',
              id: 'sp1',
              left: [
                {
                  kind: 'form',
                  id: 'f-left',
                  fields: [{ id: 'scan-box', kind: 'scan', label: 'Scan', stateKey: 'scanned' }],
                  actions: [],
                },
              ],
              right: [
                {
                  kind: 'form',
                  id: 'f-right',
                  fields: [
                    { id: 'qty-box', kind: 'quantity', label: 'Qty', stateKey: 'matchedQty' },
                  ],
                  actions: [],
                },
              ],
            },
          ],
        },
      ],
    }
    expect(parseStackSpec(spec).ok).toBe(true)

    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = { user: { userId: 'OP1', environment: 'JDV920' }, client }
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)

    // Run scanMatch -> if -> collection upsert -> feedback -> focusField (switches split slot to right!)
    const outcome = await session.runActions([
      {
        type: 'scanMatch',
        value: '00500',
        rowsPath: 'openLines',
        keys: ['item'],
        quantityFrom: 'openQty',
        targetStateKey: 'matchedLine',
        quantityStateKey: 'matchedQty',
        onMatch: [
          {
            type: 'if',
            when: { op: 'gt', left: { $item: 'openQty' }, right: 0 },
            onTrue: [
              {
                type: 'collection',
                op: 'upsert',
                target: 'staged',
                identity: ['item'],
                values: { item: { $item: 'item' }, qty: { $item: '__matchedQty' } },
              },
              { type: 'feedback', tone: 'success', speak: 'Matched item 00500' },
              { type: 'focusField', fieldId: 'qty-box' },
            ],
            onFalse: [{ type: 'feedback', tone: 'error' }],
          },
        ],
      },
    ])
    expect(outcome).toBe('completed')
    expect(session.snapshot.state.staged).toEqual([{ item: '00500', qty: 5 }])
    expect(session.snapshot.lastFeedback?.tone).toBe('success')
    expect(session.snapshot.lastFeedback?.speak).toBe('Matched item 00500')
    expect(session.snapshot.lastFocusRequest?.fieldId).toBe('qty-box')
    expect(session.activeTabFor('sp1')).toBe('right')

    // Assert block halts remaining steps
    const blocked = await session.runActions([
      { type: 'assert', when: { op: 'eq', left: 1, right: 2 }, message: 'Line not open.' },
      { type: 'setState', key: 'afterConfirm', value: true },
    ])
    expect(blocked).toBe('halted')
    expect(session.snapshot.state.afterConfirm).toBe(false)

    // Nested confirm inside if.onTrue preserves outer remaining continuation
    const suspended = await session.runActions([
      {
        type: 'if',
        when: { op: 'eq', left: 1, right: 1 },
        onTrue: [
          {
            type: 'confirm',
            title: 'Post Cart?',
            message: 'Ready to post staged items?',
            actionLabel: 'Post',
          },
        ],
      },
      { type: 'setState', key: 'afterConfirm', value: true },
    ])
    expect(suspended).toBe('suspended')
    session.snapshot.pendingConfirm!.onConfirm()
    await new Promise((r) => setTimeout(r, 15))
    expect(session.snapshot.state.afterConfirm).toBe(true)
  })

  it('runs callOrchestration.onFailure on definitive failures but NEVER on uncertain (OutcomeUnknownError) writes', async () => {
    let mode: 'fail' | 'unknown' = 'fail'
    const { client } = createFakeOrchestrationClient(() => {
      if (mode === 'fail') {
        return { jde__status: 'ERROR', message: 'Invalid lot number' }
      }
      throw new OutcomeUnknownError('Gateway timeout after write')
    })
    const e1: EnterpriseOne = { user: { userId: 'OP1', environment: 'JDV920' }, client }
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'w13-onfailure', title: 'W1.3 onFailure' },
      orchestrations: {
        postLine: {
          name: 'ORCH_POST',
          label: 'Post Line',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      initialState: { failureCount: 0 },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }

    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)

    // Known failure -> onFailure runs
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postLine',
        inputs: {},
        onFailure: [{ type: 'setState', key: 'failureCount', value: 1 }],
      },
    ])
    expect(session.snapshot.state.failureCount).toBe(1)

    // Unknown outcome -> enters reconciliation, onFailure MUST NOT run!
    mode = 'unknown'
    await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postLine',
        inputs: {},
        onFailure: [{ type: 'setState', key: 'failureCount', value: 2 }],
      },
    ])
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(session.snapshot.state.failureCount).toBe(1)
  })

  it('resets quantityStateKey to 1 when a single-unit barcode follows a pack-conversion barcode', async () => {
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = { user: { userId: 'OP1', environment: 'JDV920' }, client }
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'w13-qty-reset', title: 'W1.3 Qty Reset' },
      orchestrations: {},
      initialState: {
        openLines: [
          { lineNo: '1', item: 'ITEM-A', upc: '111111' },
          { lineNo: '2', item: 'ITEM-B', upc: '222222' },
        ],
        packs: [{ barcode: 'CASE-A-6', item: 'ITEM-A', packQty: 6 }],
        matchedQty: 0,
        staged: [],
      },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)

    const scanAction = (barcode: string) =>
      ({
        type: 'scanMatch' as const,
        value: barcode,
        rowsPath: 'openLines',
        keys: ['item', 'upc'],
        packTablePath: 'packs',
        packBarcodeKey: 'barcode',
        packItemKey: 'item',
        packQtyKey: 'packQty',
        quantityStateKey: 'matchedQty',
        onMatch: [
          {
            type: 'collection' as const,
            op: 'append' as const,
            target: 'staged',
            values: { item: { $item: 'item' }, qty: { $state: 'matchedQty' } },
          },
        ],
      }) as const

    await session.runActions([scanAction('CASE-A-6')])
    expect(session.snapshot.state.matchedQty).toBe(6)

    await session.runActions([scanAction('222222')])
    expect(session.snapshot.state.matchedQty).toBe(1)
    expect(session.snapshot.state.staged).toEqual([
      { item: 'ITEM-A', qty: 6 },
      { item: 'ITEM-B', qty: 1 },
    ])
  })

  it('halts and leaves matched state untouched when a configured pack quantity is unusable', async () => {
    const { client } = createFakeOrchestrationClient(() => ({}))
    const e1: EnterpriseOne = { user: { userId: 'OP1', environment: 'JDV920' }, client }
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'w13-pack-qty-fail', title: 'W1.3 Pack Qty Fail' },
      orchestrations: {},
      initialState: {
        openLines: [{ lineNo: '1', item: 'ITEM-A', upc: '111111' }],
        packs: [
          { barcode: 'CASE-A-6', item: 'ITEM-A', packQty: 6 },
          { barcode: 'CASE-A-BAD', item: 'ITEM-A', packQty: 'abc' },
          { barcode: 'CASE-A-ZERO', item: 'ITEM-A', packQty: 0 },
          { barcode: 'CASE-A-MISSING', item: 'ITEM-A' },
        ],
        matchedLine: null,
        matchedQty: 0,
        staged: [],
        afterScan: false,
      },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const session = new StackSession(
      () => {},
      createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' }),
    )
    session.sync(spec, e1)

    const scanAction = (barcode: string) =>
      ({
        type: 'scanMatch' as const,
        value: barcode,
        rowsPath: 'openLines',
        keys: ['item', 'upc'],
        packTablePath: 'packs',
        packBarcodeKey: 'barcode',
        packItemKey: 'item',
        packQtyKey: 'packQty',
        targetStateKey: 'matchedLine',
        quantityStateKey: 'matchedQty',
        onMatch: [
          {
            type: 'collection' as const,
            op: 'append' as const,
            target: 'staged',
            values: { item: { $item: 'item' }, qty: { $state: 'matchedQty' } },
          },
        ],
      }) as const

    const validOutcome = await session.runActions([scanAction('CASE-A-6')])
    expect(validOutcome).toBe('completed')
    const matchedLine = session.snapshot.state.matchedLine
    expect(matchedLine).toEqual({ lineNo: '1', item: 'ITEM-A', upc: '111111', __matchedQty: 6 })
    expect(session.snapshot.state.matchedQty).toBe(6)
    expect(session.snapshot.state.staged).toEqual([{ item: 'ITEM-A', qty: 6 }])

    for (const barcode of ['CASE-A-BAD', 'CASE-A-ZERO', 'CASE-A-MISSING']) {
      const outcome = await session.runActions([
        scanAction(barcode),
        { type: 'setState', key: 'afterScan', value: true },
      ])
      expect(outcome).toBe('halted')
      expect(session.snapshot.state.matchedLine).toEqual(matchedLine)
      expect(session.snapshot.state.matchedQty).toBe(6)
      expect(session.snapshot.state.staged).toEqual([{ item: 'ITEM-A', qty: 6 }])
      expect(session.snapshot.state.afterScan).toBe(false)
    }
  })
})
