import { type JournalStore } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import { computeBlobContentId } from './blob-store.ts'
import {
  buildSessionExecutionEnvelope,
  StackSession,
  type StackLockManager,
  type StackRuntimeEnv,
  type StackSpec,
  type StackTagBridge,
  type TableBulkActionSpec,
  type TagSnapshot,
  type TagWriteResult,
} from './core.ts'
import { bulkLedgerScopeKey } from './mutation-checkpoint-journal.ts'
import { createMemoryBlobStore, createMemoryStackRuntimeEnv } from './testing.ts'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 15))
}

function makeSpec(overrides?: Partial<StackSpec>): StackSpec {
  return {
    version: 1,
    meta: { id: 'slice-2a-spec', title: 'Slice 2A Test', targets: ['ignition'] },
    tags: {
      lineSpeed: {
        label: 'Line Speed',
        defaultPath: '[default]Line1/Speed',
        mode: 'read',
        dataType: 'number',
      },
      targetAck: {
        label: 'Target Ack',
        defaultPath: '[default]Line1/TargetAck',
        mode: 'write',
        dataType: 'number',
      },
    },
    orchestrations: {
      fetchOrders: {
        name: 'ORCH_FETCH_ORDERS',
        label: 'Fetch Orders',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'rows',
      },
      postWrite: {
        name: 'ORCH_POST_WRITE',
        label: 'Post Write',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
      postConfirmed: {
        name: 'ORCH_POST_CONFIRMED',
        label: 'Post Confirmed',
        mode: 'mutation',
        inputFormat: 'inputs',
        confirmMessage: 'Confirm this post?',
      },
    },
    transactions: {
      txPost: {
        label: 'Post Order Saga',
        steps: [
          {
            id: 'step1',
            label: 'Post Header',
            kind: 'orchestration',
            binding: 'postWrite',
            inputs: { orderNo: { $state: 'orderNo' } },
          },
        ],
      },
      txPhoto: {
        label: 'Photo Upload Saga',
        steps: [
          {
            id: 'upload1',
            label: 'Upload Photo',
            kind: 'mediaUpload',
            structure: 'GT4311',
            keyInputs: [{ $state: 'orderNo' }],
            filesStateKey: 'photos',
          },
          {
            id: 'step2',
            label: 'Post Header',
            kind: 'orchestration',
            binding: 'postWrite',
            inputs: { orderNo: { $state: 'orderNo' } },
          },
        ],
      },
    },
    initialState: {
      orderNo: 'SO-100',
      orders: [],
      selectedOrder: undefined,
      afterRan: false,
      outerRan: false,
      photos: [],
    },
    initialCard: 'main',
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [
          {
            id: 'orders-table',
            kind: 'table',
            title: 'Orders',
            rowsPath: 'orders',
            selectStateKey: 'selectedOrder',
            columns: [
              { key: 'orderNo', label: 'Order', editable: true },
              { key: 'qty', label: 'Qty', editable: true },
            ],
          },
        ],
      },
    ],
    ...overrides,
  }
}

function makeE1(
  invokeImpl?: (name: string, payload?: unknown) => Promise<unknown>,
  serviceImpl?: (service: string, body?: unknown) => Promise<unknown>,
): {
  readonly e1: EnterpriseOne
  readonly invokeSpy: ReturnType<typeof vi.fn>
  readonly serviceSpy: ReturnType<typeof vi.fn>
} {
  const invokeSpy = vi.fn(invokeImpl ?? (async () => ({ jde__status: 'SUCCESS', ok: true })))
  const serviceSpy = vi.fn(serviceImpl ?? (async () => ({ sequence: 1 })))
  const e1: EnterpriseOne = {
    user: { userId: 'OP01', environment: 'JDV920', role: '*ALL' },
    client: {
      invoke: invokeSpy,
      callAISService: serviceSpy,
    },
  }
  return { e1, invokeSpy, serviceSpy }
}

function makeTagBridge(initialSnapshot: TagSnapshot = {}): {
  readonly bridge: StackTagBridge
  readonly writeSpy: ReturnType<typeof vi.fn>
  setSnapshot: (next: TagSnapshot) => void
} {
  let snapshot = initialSnapshot
  const writeSpy = vi.fn(async (_tagKey: string, _value: unknown): Promise<TagWriteResult> => ({
    status: 'confirmed',
    message: 'Wrote tag',
  }))
  const bridge: StackTagBridge = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    writeTag: (tagKey, value) => writeSpy(tagKey, value),
  }
  return {
    bridge,
    writeSpy,
    setSnapshot: (next) => {
      snapshot = next
    },
  }
}

async function seedInterruptedBulkLedger(
  store: JournalStore,
  spec: StackSpec,
  e1: EnterpriseOne,
  branchPlant?: string,
): Promise<string> {
  const scope =
    branchPlant !== undefined ? { stackId: spec.meta.id, branchPlant } : { stackId: spec.meta.id }
  const scopeKey = bulkLedgerScopeKey(scope)
  const envelope = buildSessionExecutionEnvelope({
    spec,
    enterpriseOne: e1,
    branchPlant,
  })
  const claimed = await store.claim({
    scopeKey,
    attemptId: 'bulk-att-interrupted',
    nextRevision: 'rev-1',
    stepIndex: 0,
    steps: [],
    payload: {
      schemaVersion: 1,
      ownerId: 'other-tab',
      executionEnvelope: envelope,
      specId: spec.meta.id,
      ...(branchPlant !== undefined ? { branchPlant } : {}),
      label: 'Release Orders',
      bindingKey: 'postWrite',
      orchestration: 'ORCH_POST_WRITE',
      rowIndex: 0,
      rowKey: 'orderNo=SO-100',
      inputsSummary: 'orderNo=SO-100',
      resolvedInputs: { orderNo: 'SO-100' },
      total: 2,
      completed: 1,
      succeeded: 0,
      failed: 0,
    },
    nowMs: 1_000,
  })
  await store.settle({
    scopeKey,
    attemptId: claimed.attemptId,
    expectedRevision: claimed.revision,
    nextRevision: 'rev-2',
    status: 'uncertain',
    message: 'Connection dropped mid-batch on row 1.',
    nowMs: 1_001,
  })
  return scopeKey
}

function makeEnv(options: {
  readonly journalStore: JournalStore
  readonly tagBridge?: StackTagBridge
  readonly locks?: StackLockManager
  readonly blobStore?: ReturnType<typeof createMemoryBlobStore>
}): StackRuntimeEnv {
  const base = createMemoryStackRuntimeEnv('slice2a-tab', {
    mutationDurability: 'strict',
    effectMode: 'live',
  })
  return {
    ...base,
    storage: () => undefined,
    journalStore: options.journalStore,
    mutationDurability: 'strict',
    ...(options.tagBridge !== undefined ? { tagBridge: options.tagBridge } : {}),
    ...(options.locks !== undefined ? { locks: () => options.locks } : {}),
    ...(options.blobStore !== undefined ? { blobStore: () => options.blobStore } : {}),
  }
}

describe('rondo-stacks-slice-2a: Unified Write Admission, Recovery Barrier, and Confirmation Ownership', () => {
  it('AT1: awaits async bulk recovery before mutating callOrchestration, writeTag, or runTransaction and fails closed when bulk storage throws', async () => {
    const spec = makeSpec()

    for (const kind of ['callOrchestration', 'writeTag', 'runTransaction'] as const) {
      const backing = createMemoryJournalStore({ durability: 'strict' })
      const { e1, invokeSpy } = makeE1()
      const { bridge, writeSpy } = makeTagBridge()
      const bulkKey = await seedInterruptedBulkLedger(backing, spec, e1)
      const gate = deferred<void>()
      const delayedStore: JournalStore = {
        ...backing,
        read: async (scopeKey) => {
          if (scopeKey === bulkKey) {
            await gate.promise
          }
          return backing.read(scopeKey)
        },
      }
      const session = new StackSession(
        () => {},
        makeEnv({ journalStore: delayedStore, tagBridge: bridge }),
      )
      session.sync(spec, e1)
      session.startCurrentCard()

      let pendingAction: Promise<unknown>
      if (kind === 'callOrchestration') {
        pendingAction = session.runActions([
          { type: 'callOrchestration', binding: 'postWrite', inputs: { orderNo: 'SO-100' } },
        ])
      } else if (kind === 'writeTag') {
        pendingAction = session.runActions([{ type: 'writeTag', tag: 'targetAck', value: 1 }])
      } else {
        pendingAction = session.runTransaction('txPost')
      }

      await flushMicrotasks()
      expect(invokeSpy).toHaveBeenCalledTimes(0)
      expect(writeSpy).toHaveBeenCalledTimes(0)

      gate.resolve()
      await pendingAction

      expect(invokeSpy).toHaveBeenCalledTimes(0)
      expect(writeSpy).toHaveBeenCalledTimes(0)
      expect(session.snapshot.recoveredBulk).toBeDefined()
      expect(session.snapshot.notice?.status).toBe('unknown')
      expect(session.snapshot.notice?.headline).toContain('Review stopped batch')
      session.dispose()
    }

    // Storage read throw during bulk recovery must fail closed with a blocking notice.
    const backingErr = createMemoryJournalStore({ durability: 'strict' })
    const { e1: e1Err, invokeSpy: invokeErr } = makeE1()
    const bulkKeyErr = bulkLedgerScopeKey({ stackId: spec.meta.id })
    const errGate = deferred<void>()
    const failingStore: JournalStore = {
      ...backingErr,
      read: async (scopeKey) => {
        if (scopeKey === bulkKeyErr) {
          await errGate.promise
          throw new Error('IndexedDB bulk ledger read failed')
        }
        return backingErr.read(scopeKey)
      },
    }
    const errSession = new StackSession(() => {}, makeEnv({ journalStore: failingStore }))
    errSession.sync(spec, e1Err)
    errSession.startCurrentCard()
    const blockedPromise = errSession.runActions([
      { type: 'callOrchestration', binding: 'postWrite', inputs: { orderNo: 'SO-100' } },
    ])
    errGate.resolve()
    const outcome = await blockedPromise
    expect(outcome).toBe('halted')
    expect(invokeErr).toHaveBeenCalledTimes(0)
    expect(errSession.snapshot.notice?.status).toBe('unknown')
    expect(errSession.snapshot.notice?.guidance).toContain('IndexedDB bulk ledger read failed')
    errSession.dispose()

    // Cross-tab bulk ledger written after initial hydration must still block new bulk runs inside the lock.
    const crossTabStore = createMemoryJournalStore({ durability: 'strict' })
    const { e1: e1Cross, invokeSpy: invokeCross } = makeE1()
    const crossSession = new StackSession(() => {}, makeEnv({ journalStore: crossTabStore }))
    crossSession.sync(spec, e1Cross)
    crossSession.startCurrentCard()
    await flushMicrotasks()
    await seedInterruptedBulkLedger(crossTabStore, spec, e1Cross)
    crossSession.runBulkAction(
      {
        label: 'Approve Selected',
        binding: 'postWrite',
        inputs: { orderNo: { $item: 'orderNo' } },
      },
      [{ orderNo: 'SO-CROSS' }],
    )
    await flushMicrotasks()
    expect(invokeCross).toHaveBeenCalledTimes(0)
    expect(crossSession.snapshot.recoveredBulk).toBeDefined()
    expect(crossSession.snapshot.notice?.headline).toContain('Review previous batch')
    crossSession.dispose()
  })

  it('AT2: enforces single-use confirmToken so captured onConfirm after dismissConfirm or double-invoke dispatches at most once', async () => {
    const spec = makeSpec()
    const store = createMemoryJournalStore({ durability: 'strict' })
    const { e1, invokeSpy } = makeE1()
    const session = new StackSession(() => {}, makeEnv({ journalStore: store }))
    session.sync(spec, e1)

    const suspended1 = await session.runActions([
      { type: 'callOrchestration', binding: 'postConfirmed', inputs: { orderNo: 'SO-100' } },
    ])
    expect(suspended1).toBe('suspended')
    const capturedOnConfirm = session.snapshot.pendingConfirm?.onConfirm
    expect(capturedOnConfirm).toBeTypeOf('function')

    session.dismissConfirm()
    capturedOnConfirm!()
    await flushMicrotasks()
    expect(invokeSpy).toHaveBeenCalledTimes(0)

    const suspended2 = await session.runActions([
      { type: 'callOrchestration', binding: 'postConfirmed', inputs: { orderNo: 'SO-200' } },
    ])
    expect(suspended2).toBe('suspended')
    const doubleConfirm = session.snapshot.pendingConfirm?.onConfirm
    expect(doubleConfirm).toBeTypeOf('function')

    doubleConfirm!()
    doubleConfirm!()
    await flushMicrotasks()
    expect(invokeSpy).toHaveBeenCalledTimes(1)
    session.dispose()
  })

  it('AT3: freezes evaluated payload before confirm/await for callOrchestration, writeTag, and bulk, and aborts with blob release on scope change across awaits', async () => {
    const spec = makeSpec()

    // (a) callOrchestration: mutating item and live tag value between prompt open and confirm must send original frozen payload.
    {
      const store = createMemoryJournalStore({ durability: 'strict' })
      const { e1, invokeSpy } = makeE1()
      const { bridge, setSnapshot } = makeTagBridge({
        lineSpeed: { value: 42, quality: 'good', timestamp: 1_000 },
      })
      const session = new StackSession(
        () => {},
        makeEnv({ journalStore: store, tagBridge: bridge }),
      )
      session.sync(spec, e1)

      const item: Record<string, unknown> = { orderNo: 'ORIG-1', qty: 10 }
      const outcome = await session.runActions(
        [
          {
            type: 'callOrchestration',
            binding: 'postConfirmed',
            inputs: {
              orderNo: { $item: 'orderNo' },
              qty: { $item: 'qty' },
              speed: { $tag: 'lineSpeed' },
            },
          },
        ],
        item,
      )
      expect(outcome).toBe('suspended')

      item['orderNo'] = 'MUTATED-999'
      item['qty'] = 999
      setSnapshot({ lineSpeed: { value: 9999, quality: 'good', timestamp: 2_000 } })

      session.snapshot.pendingConfirm!.onConfirm()
      await flushMicrotasks()

      expect(invokeSpy).toHaveBeenCalledTimes(1)
      expect(invokeSpy.mock.calls[0]?.[1]).toEqual({
        inputs: [
          { name: 'orderNo', value: 'ORIG-1' },
          { name: 'qty', value: '10' },
          { name: 'speed', value: '42' },
        ],
      })
      session.dispose()
    }

    // (b) writeTag: mutating item between prompt open and confirm must send original frozen tag value.
    {
      const store = createMemoryJournalStore({ durability: 'strict' })
      const { e1 } = makeE1()
      const { bridge, writeSpy } = makeTagBridge()
      const session = new StackSession(
        () => {},
        makeEnv({ journalStore: store, tagBridge: bridge }),
      )
      session.sync(spec, e1)

      const item: Record<string, unknown> = { targetVal: 55 }
      const outcome = await session.runActions(
        [{ type: 'writeTag', tag: 'targetAck', value: { $item: 'targetVal' }, confirm: true }],
        item,
      )
      expect(outcome).toBe('suspended')

      item['targetVal'] = 999
      session.snapshot.pendingConfirm!.onConfirm()
      await flushMicrotasks()

      expect(writeSpy).toHaveBeenCalledTimes(1)
      expect(writeSpy).toHaveBeenCalledWith('targetAck', 55)
      session.dispose()
    }

    // (c) runBulkAction: mutating row in place between prompt open and confirm must send original frozen row payload.
    {
      const store = createMemoryJournalStore({ durability: 'strict' })
      const { e1, invokeSpy } = makeE1()
      const session = new StackSession(() => {}, makeEnv({ journalStore: store }))
      session.sync(spec, e1)

      const bulk: TableBulkActionSpec = {
        label: 'Release Selected',
        binding: 'postConfirmed',
        confirm: true,
        rowKeyFields: ['orderNo'],
        inputs: {
          orderNo: { $item: 'orderNo' },
          qty: { $item: 'qty' },
        },
      }
      const rows: Record<string, unknown>[] = [{ orderNo: 'BULK-1', qty: 5 }]
      session.runBulkAction(bulk, rows)
      expect(session.snapshot.pendingConfirm).toBeDefined()

      rows[0]!['orderNo'] = 'BULK-MUTATED'
      rows[0]!['qty'] = 777
      session.snapshot.pendingConfirm!.onConfirm()
      await flushMicrotasks()

      expect(invokeSpy).toHaveBeenCalledTimes(1)
      expect(invokeSpy.mock.calls[0]?.[1]).toEqual({
        inputs: [
          { name: 'orderNo', value: 'BULK-1' },
          { name: 'qty', value: '5' },
        ],
      })
      session.dispose()
    }

    // (d) setBranchPlant while awaiting recovery barrier aborts callOrchestration, writeTag, and runTransaction (releasing staged blobs).
    {
      const backing = createMemoryJournalStore({ durability: 'strict' })
      const { e1, invokeSpy, serviceSpy } = makeE1()
      const { bridge, writeSpy } = makeTagBridge()
      const blobStore = createMemoryBlobStore()
      const gate = deferred<void>()
      let holdReads = true
      const delayedStore: JournalStore = {
        ...backing,
        read: async (scopeKey) => {
          if (holdReads) {
            await gate.promise
          }
          return backing.read(scopeKey)
        },
      }
      const photo = {
        fileName: 'dock.jpg',
        mimeType: 'image/jpeg',
        bytes: new Uint8Array([1, 2, 3, 4]),
      }
      const expectedBlobId = computeBlobContentId(photo)

      const session = new StackSession(
        () => {},
        makeEnv({ journalStore: delayedStore, tagBridge: bridge, blobStore }),
      )
      session.sync(spec, e1)
      session.setBranchPlant('00030')
      session.setState('photos', [photo])

      const txPromise = session.runActions([{ type: 'runTransaction', transactionId: 'txPhoto' }])
      const callPromise = session.runActions([
        { type: 'callOrchestration', binding: 'postWrite', inputs: { orderNo: 'SO-100' } },
      ])
      const tagPromise = session.runActions([{ type: 'writeTag', tag: 'targetAck', value: 7 }])

      await flushMicrotasks()
      // Confirm the transaction staged its blob before hitting the recovery barrier.
      expect(await blobStore.get(expectedBlobId)).toBeDefined()

      holdReads = false
      session.setBranchPlant('00040')
      gate.resolve()
      await Promise.all([txPromise, callPromise, tagPromise])

      expect(invokeSpy).toHaveBeenCalledTimes(0)
      expect(serviceSpy).toHaveBeenCalledTimes(0)
      expect(writeSpy).toHaveBeenCalledTimes(0)
      expect(await blobStore.get(expectedBlobId)).toBeUndefined()
      session.dispose()
    }

    // (e) setBranchPlant while awaiting bulk lock aborts runBulkAction with 0 writes.
    {
      const store = createMemoryJournalStore({ durability: 'strict' })
      const { e1, invokeSpy } = makeE1()
      const lockGate = deferred<void>()
      const delayedLocks: StackLockManager = {
        request: async (_name, _opts, callback) => {
          await lockGate.promise
          return callback({})
        },
      }
      const session = new StackSession(
        () => {},
        makeEnv({ journalStore: store, locks: delayedLocks }),
      )
      session.sync(spec, e1)
      session.setBranchPlant('00030')

      const bulk: TableBulkActionSpec = {
        label: 'Release Selected',
        binding: 'postWrite',
        rowKeyFields: ['orderNo'],
        inputs: { orderNo: { $item: 'orderNo' } },
      }
      session.runBulkAction(bulk, [{ orderNo: 'SO-30' }])
      await flushMicrotasks()

      session.setBranchPlant('00040')
      lockGate.resolve()
      await flushMicrotasks()

      expect(invokeSpy).toHaveBeenCalledTimes(0)
      session.dispose()
    }
  })

  it('AT4: settles notice as unknown (never success) when JDE replies 200 OK but durable journal settle fails', async () => {
    const spec = makeSpec()
    const backing = createMemoryJournalStore({ durability: 'strict' })
    const failingSettleStore: JournalStore = {
      ...backing,
      settle: async () => {
        throw new Error('QuotaExceededError while settling journal')
      },
    }
    const { e1 } = makeE1(async () => ({ jde__status: 'SUCCESS', result: 'posted' }))
    const session = new StackSession(() => {}, makeEnv({ journalStore: failingSettleStore }))
    session.sync(spec, e1)

    const outcome = await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'postWrite',
        inputs: { orderNo: 'SO-100' },
        onSuccess: [{ type: 'setState', key: 'afterRan', value: true }],
      },
    ])

    expect(outcome).toBe('halted')
    expect(session.snapshot.notice?.status).toBe('unknown')
    expect(session.snapshot.notice?.status).not.toBe('success')
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(session.snapshot.state['afterRan']).toBe(false)
    session.dispose()
  })

  it('AT5: propagates halted and suspended outcomes from nested onSuccess in callOrchestration and runTransaction without running outerNext', async () => {
    const spec = makeSpec()

    for (const stepKind of ['callOrchestration', 'runTransaction'] as const) {
      for (const nestedKind of ['assert', 'confirm'] as const) {
        const store = createMemoryJournalStore({ durability: 'strict' })
        const { e1 } = makeE1()
        const session = new StackSession(() => {}, makeEnv({ journalStore: store }))
        session.sync(spec, e1)

        const nestedOnSuccess =
          nestedKind === 'assert'
            ? [
                {
                  type: 'assert' as const,
                  when: { op: 'eq' as const, left: 1, right: 2 },
                  message: 'Post-check failed',
                },
              ]
            : [
                {
                  type: 'confirm' as const,
                  title: 'Continue?',
                  message: 'Proceed to next step?',
                  onConfirm: [{ type: 'setState' as const, key: 'afterRan', value: true }],
                },
              ]

        const stepA =
          stepKind === 'callOrchestration'
            ? {
                type: 'callOrchestration' as const,
                binding: 'postWrite',
                inputs: { orderNo: 'SO-100' },
                onSuccess: nestedOnSuccess,
              }
            : {
                type: 'runTransaction' as const,
                transactionId: 'txPost',
                onSuccess: nestedOnSuccess,
              }

        const outcome = await session.runActions([
          stepA,
          { type: 'setState', key: 'outerRan', value: true },
        ])

        expect(outcome).toBe(nestedKind === 'assert' ? 'halted' : 'suspended')
        expect(session.snapshot.state['outerRan']).toBe(false)
        if (nestedKind === 'confirm') {
          expect(session.snapshot.pendingConfirm).toBeDefined()
        }
        session.dispose()
      }
    }
  })

  it('AT6: invalidates query-loaded rows, pagination cursors, and dirty table baselines when switching branch/plant', async () => {
    const spec = makeSpec()
    const store = createMemoryJournalStore({ durability: 'strict' })
    const { e1 } = makeE1(async () => ({
      jde__status: 'SUCCESS',
      rows: [{ orderNo: '00030-SO-1', qty: 10 }],
      links: [{ rel: 'next', href: '/jderest/v2/dataservice/next?id=cursor-30' }],
    }))
    const session = new StackSession(() => {}, makeEnv({ journalStore: store }))
    session.sync(spec, e1)
    session.setOperatingContext({
      branchPlant: '00030',
      authorizedBranches: [
        { code: '00030', label: 'Plant 00030' },
        { code: '00040', label: 'Plant 00040' },
      ],
    })

    const queryOutcome = await session.runActions([
      {
        type: 'callOrchestration',
        binding: 'fetchOrders',
        inputs: {},
        targetStateKey: 'orders',
      },
    ])
    expect(queryOutcome).toBe('completed')
    expect(session.snapshot.state['orders']).toEqual([{ orderNo: '00030-SO-1', qty: 10 }])
    expect(session.hasMoreRows('orders')).toBe(true)

    session.updateTableCell('orders', 0, 'qty', 25)
    expect(session.snapshot.dirtyTablePaths).toEqual(['orders'])

    expect(session.switchBranchPlant('00040')).toBe(true)
    expect(session.snapshot.state['orders']).toEqual([])
    expect(session.hasMoreRows('orders')).toBe(false)
    expect(session.snapshot.dirtyTablePaths).toEqual([])
    expect(session.snapshot.editedTableRows).toEqual({})
    session.dispose()
  })
})
