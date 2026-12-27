import {
  createMemoryJournalStore,
  type MemoryJournalStore,
} from '@tamesystems/durable-effects/testing'
import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  bulkLedgerTokenOf,
  effectScopeKey,
  generateEd25519SigningKeyPair,
  mutationCheckpointTokenOf,
  offlineEntryScopeKey,
  offlineItemScopeKey,
  readBulkLedgerAsync,
  readMutationCheckpointAsync,
  readOfflineQueueAsync,
  recoverProjectedRunsAsync,
  signStackSpecEd25519,
  StackSession,
  type JournalDataStore,
  type JournalStore,
  type MutationCheckpointToken,
  type PublishStackResult,
  type SessionExecutionEnvelope,
  type SessionOperatorCommand,
  type StackRuntimeEnv,
  type StackSpec,
  type TableBulkActionSpec,
} from './core.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

interface TrackedWrite {
  readonly op: 'claim' | 'settle' | 'clear' | 'data.put' | 'data.delete'
  readonly key: string
}

interface TrackedJournalStore {
  readonly store: JournalStore
  readonly raw: MemoryJournalStore
  readonly writes: () => number
  readonly writeLog: () => readonly TrackedWrite[]
  readonly resetWriteTracking: () => void
}

function createTrackedStrictJournalStore(): TrackedJournalStore {
  const raw = createMemoryJournalStore({ durability: 'strict' })
  const log: TrackedWrite[] = []
  const rawData = raw.data

  const trackedData: JournalDataStore | undefined =
    rawData === undefined
      ? undefined
      : {
          getData: (key) => rawData.getData(key),
          listData: (prefix) => rawData.listData(prefix),
          putData: async (key, value, options) => {
            log.push({ op: 'data.put', key })
            return rawData.putData(key, value, options)
          },
          deleteData: async (key, options) => {
            log.push({ op: 'data.delete', key })
            return rawData.deleteData(key, options)
          },
        }

  const store: JournalStore = {
    get durability() {
      return raw.durability
    },
    get ownership() {
      return raw.ownership
    },
    get data() {
      return trackedData
    },
    read: (scopeKey) => raw.read(scopeKey),
    list: (prefix) => raw.list(prefix),
    claim: async (request) => {
      log.push({ op: 'claim', key: request.scopeKey })
      return raw.claim(request)
    },
    settle: async (request) => {
      log.push({ op: 'settle', key: request.scopeKey })
      return raw.settle(request)
    },
    clear: async (scopeKey, expectedRevision, options) => {
      log.push({ op: 'clear', key: scopeKey })
      return raw.clear(scopeKey, expectedRevision, options)
    },
  }

  return {
    store,
    raw,
    writes: () => log.length,
    writeLog: () => [...log],
    resetWriteTracking: () => {
      log.length = 0
    },
  }
}

interface RecordedCall {
  readonly orchestration: string
  readonly payload: unknown
}

function readPayloadInputsMap(payload: unknown): Readonly<Record<string, unknown>> {
  if (typeof payload !== 'object' || payload === null) {
    return {}
  }
  const raw = (payload as { readonly inputs?: unknown }).inputs
  if (!Array.isArray(raw)) {
    return {}
  }
  return Object.fromEntries(
    raw.map((entry: { readonly name: string; readonly value: unknown }) => [
      entry.name,
      entry.value,
    ]),
  )
}

function makeWitnessSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r8-op-cmd-spec', title: 'R8 Operator Command Witness Stack' },
    orchestrations: {
      postOrder: {
        name: 'ORCH_POST_ORDER',
        label: 'Post Order',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: true,
        reconcileBinding: {
          bindingKey: 'checkOrder',
          inputs: { OrderNumber: { $state: 'orderNo' } },
          targetStateKey: 'reconcileRows',
          match: {
            keys: ['orderNo'],
            expect: [{ field: 'status', stagedField: 'status', mode: 'eq' }],
          },
        },
      },
      postNonQueueable: {
        name: 'ORCH_POST_DIRECT_ONLY',
        label: 'Post Direct Only',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
      postLine: {
        name: 'ORCH_POST_LINE',
        label: 'Post Line',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
      checkOrder: {
        name: 'ORCH_CHECK_ORDER',
        label: 'Check Order',
        mode: 'query',
        inputFormat: 'inputs',
        resultPath: 'rows',
      },
    },
    transactions: {
      orderSaga: {
        label: 'Order Release Saga',
        steps: [
          {
            id: 's1',
            label: 'Post Header',
            kind: 'orchestration',
            binding: 'postOrder',
            inputs: { OrderNumber: { $state: 'orderNo' } },
          },
          {
            id: 's2',
            label: 'Post Line',
            kind: 'orchestration',
            binding: 'postLine',
            inputs: {
              Header: { $step: 's1.orderId' },
              Note: { $state: 'lineNote' },
            },
          },
        ],
      },
    },
    initialState: {
      orderNo: 'SO-4201',
      status: 'RELEASED',
      lineNote: 'Dock 4',
    },
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

const BULK_POST_SPEC: TableBulkActionSpec = {
  label: 'Post Selected Orders',
  binding: 'postOrder',
  confirm: false,
  rowKeyFields: ['orderNo'],
  inputs: { OrderNumber: { $item: 'orderNo' } },
}

function makeEnv(tracked: TrackedJournalStore, targetIdentity = 'ais:prod-east'): StackRuntimeEnv {
  const base = createMemoryStackRuntimeEnv('r8-op-witness', {
    effectMode: 'live',
    mutationDurability: 'strict',
  })
  return {
    ...base,
    journalStore: tracked.store,
    mutationDurability: 'strict',
    targetIdentity,
    now: () => 1_790_000_000_000,
  }
}

function createFakeE1(
  handler: (orchestration: string, payload: unknown) => Promise<unknown>,
  user = { userId: 'OP_ALPHA', environment: 'JPD920' },
): {
  readonly e1: EnterpriseOne
  readonly calls: RecordedCall[]
  readonly setHandler: (next: (orchestration: string, payload: unknown) => Promise<unknown>) => void
  readonly resetCalls: () => void
} {
  const calls: RecordedCall[] = []
  let currentHandler = handler
  const e1: EnterpriseOne = {
    user,
    client: {
      invoke: async (orchestration, payload) => {
        calls.push({ orchestration, payload })
        return currentHandler(orchestration, payload)
      },
    },
  }
  return {
    e1,
    calls,
    setHandler: (next) => {
      currentHandler = next
    },
    resetCalls: () => {
      calls.length = 0
    },
  }
}

function mismatchedEnvelopes(
  current: SessionExecutionEnvelope,
): readonly { readonly label: string; readonly envelope: SessionExecutionEnvelope }[] {
  return [
    { label: 'wrong userId', envelope: { ...current, userId: 'OP_OTHER' } },
    { label: 'wrong environment', envelope: { ...current, environment: 'JDV920' } },
    { label: 'wrong targetIdentity', envelope: { ...current, targetIdentity: 'ais:prod-west' } },
  ]
}

function staleTokens(
  token: MutationCheckpointToken,
): readonly { readonly label: string; readonly token: MutationCheckpointToken }[] {
  return [
    { label: 'stale revision', token: { ...token, revision: `${token.revision}-stale` } },
    { label: 'stale attemptId', token: { ...token, attemptId: `${token.attemptId}-stale` } },
  ]
}

interface FakeCatalogDestination {
  readonly e1: EnterpriseOne
  readonly allCalls: RecordedCall[]
  readonly mutationCalls: RecordedCall[]
  readonly objects: Map<string, string>
  readonly resetCalls: () => void
}

function readInputString(inputs: Readonly<Record<string, unknown>>, key: string): string {
  const value = inputs[key]
  return typeof value === 'string' ? value : ''
}

function createFakeCatalogDestination(
  initialObjects: Readonly<Record<string, string>>,
  user = { userId: 'ADMIN_ALPHA', environment: 'JPD920' },
): FakeCatalogDestination {
  const objects = new Map<string, string>(Object.entries(initialObjects))
  const rows = new Map<string, { version: string; mediaObjectKey: string }>()
  const allCalls: RecordedCall[] = []
  const mutationCalls: RecordedCall[] = []
  const setRow = (id: string, version: string) =>
    rows.set(id, { version, mediaObjectKey: `${id}_v${version}` })
  const listReply = () => ({
    ServiceRequest1: {
      fs_DATABROWSE_F55STACKS: {
        data: {
          gridData: {
            rowset: [...rows.entries()].map(([id, row]) => ({
              F55STACKS_KY: id,
              F55STACKS_OBNM: row.mediaObjectKey,
              F55STACKS_VER: row.version,
              F55STACKS_STAT: 'PUBLISHED',
            })),
          },
        },
      },
    },
  })

  const e1: EnterpriseOne = {
    user,
    client: {
      invoke: async (orchestration, payload) => {
        const record: RecordedCall = { orchestration, payload }
        allCalls.push(record)
        const inputs = readPayloadInputsMap(payload)
        if (orchestration === 'E1STACKS_ORCH_GETSPEC') {
          return { text: objects.get(readInputString(inputs, 'NAME')) ?? '' }
        }
        if (orchestration === 'E1STACKS_ORCH_STACKLIST') {
          return listReply()
        }
        if (orchestration === 'E1STACKS_ORCH_PUBLISH') {
          mutationCalls.push(record)
          const stackId = readInputString(inputs, 'STACK_ID')
          const version = readInputString(inputs, 'VERSION')
          const specJson = readInputString(inputs, 'SPEC_JSON')
          objects.set(stackId, specJson)
          objects.set(`${stackId}_v${version}`, specJson)
          setRow(stackId, version)
          return { jde__status: 'SUCCESS', message: `Published ${stackId} v${version}` }
        }
        if (orchestration === 'E1STACKS_ORCH_ROLLBACK') {
          mutationCalls.push(record)
          const stackId = readInputString(inputs, 'STACK_ID')
          const targetVersion = readInputString(inputs, 'TARGET_VERSION')
          const archived = objects.get(`${stackId}_v${targetVersion}`)
          if (archived === undefined) {
            return { jde__status: 'ERROR', message: `Version ${targetVersion} missing` }
          }
          objects.set(stackId, archived)
          setRow(stackId, targetVersion)
          return {
            jde__status: 'SUCCESS',
            message: `Rolled back ${stackId} to v${targetVersion}`,
          }
        }
        return { jde__status: 'SUCCESS' }
      },
    },
  }

  return {
    e1,
    allCalls,
    mutationCalls,
    objects,
    resetCalls: () => {
      allCalls.length = 0
      mutationCalls.length = 0
    },
  }
}

async function seedPendingCheckpoint() {
  const tracked = createTrackedStrictJournalStore()
  const env = makeEnv(tracked)
  const spec = makeWitnessSpec()
  const fake = createFakeE1(async () => {
    throw new OutcomeUnknownError('AIS gateway timeout on postOrder')
  })
  const session = new StackSession(() => {}, env)
  session.sync(spec, fake.e1)
  await session.runActions([
    {
      type: 'callOrchestration',
      binding: 'postOrder',
      inputs: { orderNo: 'SO-4201', status: 'RELEASED' },
    },
  ])
  const pending = session.snapshot.pendingReconcile!
  const token = mutationCheckpointTokenOf(pending)!
  const envelope = session.snapshot.executionEnvelope!
  expect(tracked.store.durability).toBe('strict')
  expect(pending).toBeDefined()
  expect(token).toBeDefined()
  expect((await tracked.raw.read(token.scopeKey))?.status).toBe('uncertain')
  tracked.resetWriteTracking()
  fake.resetCalls()
  return { tracked, env, spec, fake, session, pending, token, envelope }
}

async function seedUncertainBulkLedger() {
  const tracked = createTrackedStrictJournalStore()
  const env = makeEnv(tracked)
  const spec = makeWitnessSpec()
  const fake = createFakeE1(async () => {
    throw new OutcomeUnknownError('AIS gateway timeout on bulk row')
  })
  const session = new StackSession(() => {}, env)
  session.sync(spec, fake.e1)
  session.runBulkAction(BULK_POST_SPEC, [{ orderNo: 'SO-4201' }])
  await vi.waitFor(() => {
    expect(session.snapshot.recoveredBulk).toBeDefined()
    expect(session.snapshot.busy).toBe(false)
  })
  const recovered = session.snapshot.recoveredBulk!
  const token = bulkLedgerTokenOf(recovered)!
  const envelope = session.snapshot.executionEnvelope!
  expect(tracked.store.durability).toBe('strict')
  expect(token).toBeDefined()
  expect((await tracked.raw.read(token.scopeKey))?.status).toBe('uncertain')
  tracked.resetWriteTracking()
  fake.resetCalls()
  return { tracked, env, spec, fake, session, recovered, token, envelope }
}

async function seedUnconfirmedTransactionRun() {
  const tracked = createTrackedStrictJournalStore()
  const env = makeEnv(tracked)
  const spec = makeWitnessSpec()
  const fake = createFakeE1(async (orchestration) => {
    if (orchestration === 'ORCH_POST_ORDER') {
      throw new OutcomeUnknownError('AIS gateway timeout during saga step 1')
    }
    return { jde__status: 'SUCCESS', data: { lineOk: true } }
  })
  const session = new StackSession(() => {}, env)
  session.sync(spec, fake.e1)
  const paused = await session.runTransaction('orderSaga')
  expect(paused?.status).toBe('paused_unconfirmed')
  const step0 = paused!.steps[0]!
  const token: MutationCheckpointToken = {
    scopeKey: step0.scopeKey!,
    attemptId: step0.attemptId!,
    revision: step0.revision!,
  }
  const envelope = session.snapshot.executionEnvelope!
  expect(tracked.store.durability).toBe('strict')
  expect((await tracked.raw.read(token.scopeKey))?.status).toBe('uncertain')
  tracked.resetWriteTracking()
  fake.resetCalls()
  return { tracked, env, spec, fake, session, run: paused!, token, envelope }
}

async function seedUncertainOfflineEntry() {
  const tracked = createTrackedStrictJournalStore()
  const env = makeEnv(tracked)
  const spec = makeWitnessSpec()
  const fake = createFakeE1(async () => {
    throw new OutcomeUnknownError('AIS timeout while draining offline entry')
  })
  const session = new StackSession(() => {}, env)
  session.sync(spec, fake.e1)
  const envelope = session.snapshot.executionEnvelope!
  expect(
    await session.executeOperatorCommand({
      kind: 'enqueue-offline',
      bindingKey: 'postOrder',
      inputs: { OrderNumber: { $state: 'orderNo' } },
      expectedEnvelope: envelope,
    }),
  ).toBe(true)
  const syncResult = await session.syncOfflineQueue()
  expect(syncResult.conflicts).toBe(1)
  const entry = session.snapshot.offlineQueue[0]!
  expect(entry.status).toBe('uncertain')
  const token: MutationCheckpointToken = {
    scopeKey: entry.scopeKey!,
    attemptId: entry.attemptId!,
    revision: entry.revision!,
  }
  const itemKey = offlineItemScopeKey(spec.meta.id, entry.id)
  expect(tracked.store.durability).toBe('strict')
  expect((await tracked.raw.read(token.scopeKey))?.status).toBe('uncertain')
  expect(await tracked.raw.data?.getData(itemKey)).not.toBeNull()
  tracked.resetWriteTracking()
  fake.resetCalls()
  return { tracked, env, spec, fake, session, entry, token, itemKey, envelope }
}

describe('R8 P2 SessionOperatorCommand black-box witnesses', () => {
  // 1. discard-offline-entry
  it('command:discard-offline-entry removes a blocked offline entry and releases its durable journal claim', async () => {
    const { tracked, env, spec, fake, session, entry, token, itemKey, envelope } =
      await seedUncertainOfflineEntry()

    const cmd: SessionOperatorCommand = {
      kind: 'discard-offline-entry',
      entryId: entry.id,
      displayedToken: token,
      expectedEnvelope: envelope,
    }
    expect(await session.executeOperatorCommand(cmd)).toBe(true)

    expect(await tracked.raw.read(offlineEntryScopeKey(spec.meta.id, entry.id))).toBeNull()
    expect(await tracked.raw.data?.getData(itemKey)).toBeNull()
    expect(await readOfflineQueueAsync(spec.meta.id, env)).toEqual([])
    expect(session.snapshot.offlineQueue).toEqual([])
    expect(tracked.writes()).toBeGreaterThan(0)
    expect(fake.calls).toEqual([])
  })

  it('command:discard-offline-entry negative control refuses stale token or mismatched envelope with zero storage writes and zero E1 calls', async () => {
    const { tracked, fake, session, entry, token, itemKey, envelope } =
      await seedUncertainOfflineEntry()
    const rawClaimBefore = tracked.raw.snapshotRaw(token.scopeKey)
    const rawItemBefore = tracked.raw.snapshotRawData(itemKey)

    for (const stale of staleTokens(token)) {
      expect(
        await session.executeOperatorCommand({
          kind: 'discard-offline-entry',
          entryId: entry.id,
          displayedToken: stale.token,
          expectedEnvelope: envelope,
        }),
      ).toBe(false)
    }
    for (const wrong of mismatchedEnvelopes(envelope)) {
      expect(
        await session.executeOperatorCommand({
          kind: 'discard-offline-entry',
          entryId: entry.id,
          displayedToken: token,
          expectedEnvelope: wrong.envelope,
        }),
      ).toBe(false)
    }

    expect(tracked.writes()).toBe(0)
    expect(fake.calls).toEqual([])
    expect(tracked.raw.snapshotRaw(token.scopeKey)).toBe(rawClaimBefore)
    expect(tracked.raw.snapshotRawData(itemKey)).toBe(rawItemBefore)
    expect(session.snapshot.offlineQueue).toHaveLength(1)
    expect(session.snapshot.offlineQueue[0]?.status).toBe('uncertain')
  })

  // 2. discard-transaction
  it('command:discard-transaction releases blocking step claims and discards the durable transaction run', async () => {
    const { tracked, env, spec, fake, session, run, token, envelope } =
      await seedUnconfirmedTransactionRun()

    const cmd: SessionOperatorCommand = {
      kind: 'discard-transaction',
      runId: run.runId,
      displayedToken: token,
      expectedEnvelope: envelope,
    }
    expect(await session.executeOperatorCommand(cmd)).toBe(true)

    expect(await tracked.raw.read(token.scopeKey)).toBeNull()
    expect(await recoverProjectedRunsAsync({ stackId: spec.meta.id }, env)).toEqual([])
    expect(session.snapshot.journalRuns).toEqual([])
    expect(tracked.writes()).toBeGreaterThan(0)
    expect(fake.calls).toEqual([])
  })

  it('command:discard-transaction negative control refuses stale token or mismatched envelope with zero storage writes and zero E1 calls', async () => {
    const { tracked, fake, session, run, token, envelope } = await seedUnconfirmedTransactionRun()
    const rawClaimBefore = tracked.raw.snapshotRaw(token.scopeKey)

    for (const stale of staleTokens(token)) {
      expect(
        await session.executeOperatorCommand({
          kind: 'discard-transaction',
          runId: run.runId,
          displayedToken: stale.token,
          expectedEnvelope: envelope,
        }),
      ).toBe(false)
    }
    for (const wrong of mismatchedEnvelopes(envelope)) {
      expect(
        await session.executeOperatorCommand({
          kind: 'discard-transaction',
          runId: run.runId,
          displayedToken: token,
          expectedEnvelope: wrong.envelope,
        }),
      ).toBe(false)
    }

    expect(tracked.writes()).toBe(0)
    expect(fake.calls).toEqual([])
    expect(tracked.raw.snapshotRaw(token.scopeKey)).toBe(rawClaimBefore)
    expect(session.snapshot.journalRuns).toHaveLength(1)
    expect(session.snapshot.journalRuns[0]?.status).toBe('paused_unconfirmed')
  })

  // 3. dismiss
  it('command:dismiss clears ephemeral notice and bulk summary while preserving durable journal records intact', async () => {
    const tracked = createTrackedStrictJournalStore()
    const env = makeEnv(tracked)
    const spec = makeWitnessSpec()
    const fake = createFakeE1(async (_orchestration, payload) => {
      const inputs = readPayloadInputsMap(payload)
      if (inputs['OrderNumber'] === 'SO-4202') {
        return { jde__status: 'ERROR', message: 'Order SO-4202 locked' }
      }
      return { jde__status: 'SUCCESS', message: 'Posted' }
    })
    const session = new StackSession(() => {}, env)
    session.sync(spec, fake.e1)

    // Populate ephemeral bulkSummary (requires at least one failed row) through public bulk execution.
    session.runBulkAction(BULK_POST_SPEC, [{ orderNo: 'SO-4201' }, { orderNo: 'SO-4202' }])
    await vi.waitFor(() => {
      expect(session.snapshot.bulkSummary).toBeDefined()
      expect(session.snapshot.busy).toBe(false)
    })

    // Seed durable unconfirmed checkpoint (sets notice + pendingReconcile + reconciling phase)
    // and an offline outbox entry.
    const envelope = session.snapshot.executionEnvelope!
    expect(
      await session.executeOperatorCommand({
        kind: 'enqueue-offline',
        bindingKey: 'postOrder',
        inputs: { OrderNumber: 'SO-4202' },
        expectedEnvelope: envelope,
      }),
    ).toBe(true)
    fake.setHandler(async () => {
      throw new OutcomeUnknownError('Timeout leaving durable checkpoint')
    })
    await session.runActions([
      { type: 'callOrchestration', binding: 'postOrder', inputs: { OrderNumber: 'SO-4201' } },
    ])

    const checkpointToken = mutationCheckpointTokenOf(session.snapshot.pendingReconcile!)!
    const offlineEntry = session.snapshot.offlineQueue[0]!
    const offlineItemKey = offlineItemScopeKey(spec.meta.id, offlineEntry.id)
    expect(session.snapshot.notice).toBeDefined()
    expect(session.snapshot.bulkSummary).toBeDefined()
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(session.snapshot.sessionPhase).toBe('reconciling')

    const rawCheckpointBefore = tracked.raw.snapshotRaw(checkpointToken.scopeKey)
    const rawOfflineBefore = tracked.raw.snapshotRawData(offlineItemKey)
    tracked.resetWriteTracking()
    fake.resetCalls()

    expect(await session.executeOperatorCommand({ kind: 'dismiss', target: 'notice' })).toBe(true)
    expect(session.snapshot.notice).toBeUndefined()
    expect(session.snapshot.bulkSummary).toBeDefined()

    expect(await session.executeOperatorCommand({ kind: 'dismiss', target: 'bulk-summary' })).toBe(
      true,
    )
    expect(session.snapshot.bulkSummary).toBeUndefined()

    expect(tracked.writes()).toBe(0)
    expect(fake.calls).toEqual([])
    expect(tracked.raw.snapshotRaw(checkpointToken.scopeKey)).toBe(rawCheckpointBefore)
    expect(tracked.raw.snapshotRawData(offlineItemKey)).toBe(rawOfflineBefore)
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(session.snapshot.offlineQueue).toHaveLength(1)
    expect(session.snapshot.sessionPhase).toBe('reconciling')
  })

  it('command:dismiss negative control cannot clear blocking durable recovery locks or bypass reconciliation phase', async () => {
    const { tracked, fake, session, token } = await seedPendingCheckpoint()
    const rawCheckpointBefore = tracked.raw.snapshotRaw(token.scopeKey)

    expect(await session.executeOperatorCommand({ kind: 'dismiss', target: 'notice' })).toBe(true)
    expect(await session.executeOperatorCommand({ kind: 'dismiss', target: 'bulk-summary' })).toBe(
      true,
    )

    // Attempt a subsequent mutation to prove dismiss did not unlock or bypass the durable gate.
    const outcome = await session.runActions([
      { type: 'callOrchestration', binding: 'postOrder', inputs: { OrderNumber: 'SO-9999' } },
    ])
    expect(outcome).toBe('halted')
    expect(tracked.writes()).toBe(0)
    expect(fake.calls).toEqual([])
    expect(tracked.raw.snapshotRaw(token.scopeKey)).toBe(rawCheckpointBefore)
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(session.snapshot.sessionPhase).toBe('reconciling')

    // Also prove dismissing bulk-summary never clears a durable blocking recoveredBulk ledger.
    const bulkSeed = await seedUncertainBulkLedger()
    const rawBulkBefore = bulkSeed.tracked.raw.snapshotRaw(bulkSeed.token.scopeKey)
    expect(
      await bulkSeed.session.executeOperatorCommand({ kind: 'dismiss', target: 'bulk-summary' }),
    ).toBe(true)
    expect(
      await bulkSeed.session.executeOperatorCommand({ kind: 'dismiss', target: 'notice' }),
    ).toBe(true)
    expect(bulkSeed.tracked.writes()).toBe(0)
    expect(bulkSeed.fake.calls).toEqual([])
    expect(bulkSeed.tracked.raw.snapshotRaw(bulkSeed.token.scopeKey)).toBe(rawBulkBefore)
    expect(bulkSeed.session.snapshot.recoveredBulk).toBeDefined()
    expect(bulkSeed.session.snapshot.sessionPhase).toBe('reconciling')
  })

  // 4. enqueue-offline
  it('command:enqueue-offline persists an offlineQueueable mutation with its execution envelope into durable storage', async () => {
    const tracked = createTrackedStrictJournalStore()
    const env = makeEnv(tracked)
    const spec = makeWitnessSpec()
    const fake = createFakeE1(async () => ({ jde__status: 'SUCCESS' }))
    const session = new StackSession(() => {}, env)
    session.sync(spec, fake.e1)
    const envelope = session.snapshot.executionEnvelope!
    tracked.resetWriteTracking()
    fake.resetCalls()

    const cmd: SessionOperatorCommand = {
      kind: 'enqueue-offline',
      bindingKey: 'postOrder',
      inputs: { OrderNumber: { $state: 'orderNo' } },
      expectedEnvelope: envelope,
    }
    expect(await session.executeOperatorCommand(cmd)).toBe(true)

    expect(session.snapshot.offlineQueue).toHaveLength(1)
    const entry = session.snapshot.offlineQueue[0]!
    expect(entry.status).toBe('queued')
    expect(entry.bindingKey).toBe('postOrder')
    expect(entry.orchestration).toBe('ORCH_POST_ORDER')
    expect(entry.resolvedInputs).toEqual({ OrderNumber: 'SO-4201' })
    expect(entry.executionEnvelope?.userId).toBe('OP_ALPHA')
    expect(entry.executionEnvelope?.environment).toBe('JPD920')
    expect(entry.executionEnvelope?.targetIdentity).toBe('ais:prod-east')

    const persisted = await tracked.raw.data?.getData(offlineItemScopeKey(spec.meta.id, entry.id))
    expect(persisted?.status).toBe('ok')
    expect(await readOfflineQueueAsync(spec.meta.id, env)).toHaveLength(1)
    expect(tracked.writes()).toBeGreaterThan(0)
    expect(fake.calls).toEqual([])
  })

  it('command:enqueue-offline negative control refuses mismatched envelope or non-offlineQueueable binding with zero storage writes and zero E1 calls', async () => {
    const tracked = createTrackedStrictJournalStore()
    const env = makeEnv(tracked)
    const spec = makeWitnessSpec()
    const fake = createFakeE1(async () => ({ jde__status: 'SUCCESS' }))
    const session = new StackSession(() => {}, env)
    session.sync(spec, fake.e1)
    const envelope = session.snapshot.executionEnvelope!
    tracked.resetWriteTracking()
    fake.resetCalls()

    for (const wrong of mismatchedEnvelopes(envelope)) {
      expect(
        await session.executeOperatorCommand({
          kind: 'enqueue-offline',
          bindingKey: 'postOrder',
          inputs: { OrderNumber: 'SO-4201' },
          expectedEnvelope: wrong.envelope,
        }),
      ).toBe(false)
    }

    // Binding without `offlineQueueable: true` must also be refused.
    expect(
      await session.executeOperatorCommand({
        kind: 'enqueue-offline',
        bindingKey: 'postNonQueueable',
        inputs: { OrderNumber: 'SO-4201' },
        expectedEnvelope: envelope,
      }),
    ).toBe(false)

    expect(tracked.writes()).toBe(0)
    expect(fake.calls).toEqual([])
    expect(session.snapshot.offlineQueue).toEqual([])
    expect(await readOfflineQueueAsync(spec.meta.id, env)).toEqual([])
  })

  function makePublishableWitnessSpec(): StackSpec {
    const base = makeWitnessSpec()
    return {
      ...base,
      orchestrations: Object.fromEntries(
        Object.entries(base.orchestrations).map(([key, binding]) => [
          key,
          binding.mode === 'mutation'
            ? { ...binding, confirmationEvidence: { requiredKeys: ['orderId'] } }
            : binding,
        ]),
      ),
    }
  }

  // 5. publish
  it('command:publish durably publishes a signed Stack revision to the E1 catalog and verifies readback', async () => {
    const tracked = createTrackedStrictJournalStore()
    const env = makeEnv(tracked)
    const spec = makePublishableWitnessSpec()
    const keys = generateEd25519SigningKeyPair()
    const catalog = createFakeCatalogDestination({})
    const session = new StackSession(() => {}, env)
    session.sync(spec, catalog.e1)
    const envelope = session.snapshot.executionEnvelope!
    tracked.resetWriteTracking()
    catalog.resetCalls()

    const cmd: SessionOperatorCommand = {
      kind: 'publish',
      options: {
        category: 'Operations',
        role: '*ALL',
        version: '1.0.0',
        notes: 'R8 witness release',
        env,
        signing: { privateKeyHex: keys.privateKeyHex, keyId: 'rel-key-1' },
        verifyOptions: {
          publicKeys: { 'rel-key-1': keys.publicKeyHex },
          environment: 'JPD920',
          requireSignature: true,
        },
        reviewedLiveText: null,
      },
      expectedEnvelope: envelope,
    }
    const result = (await session.executeOperatorCommand(cmd)) as PublishStackResult | undefined

    expect(result?.status).toBe('success')
    expect(catalog.mutationCalls).toHaveLength(1)
    expect(catalog.mutationCalls[0]?.orchestration).toBe('E1STACKS_ORCH_PUBLISH')

    const archivedRaw = catalog.objects.get(`${spec.meta.id}_v1.0.0`)
    expect(archivedRaw).toBeDefined()
    const parsed = JSON.parse(archivedRaw!) as {
      readonly format: string
      readonly version: string
      readonly keyId: string
    }
    expect(parsed.format).toBe('e1-signed-stack-v2')
    expect(parsed.version).toBe('1.0.0')
    expect(parsed.keyId).toBe('rel-key-1')
    expect(catalog.objects.get(spec.meta.id)).toBe(archivedRaw)

    const catalogScopeKey = effectScopeKey(
      'mutation-checkpoint',
      { stackId: spec.meta.id },
      'catalog',
      'JPD920',
      'ais:prod-east',
    )
    expect(await tracked.raw.read(catalogScopeKey)).toBeNull()
    expect(tracked.writes()).toBeGreaterThan(0)
    expect(session.snapshot.notice?.status).toBe('success')
  })

  it('command:publish negative control refuses mismatched expectedEnvelope with zero storage writes and zero E1 calls', async () => {
    const tracked = createTrackedStrictJournalStore()
    const env = makeEnv(tracked)
    const spec = makePublishableWitnessSpec()
    const keys = generateEd25519SigningKeyPair()
    const catalog = createFakeCatalogDestination({})
    const session = new StackSession(() => {}, env)
    session.sync(spec, catalog.e1)
    const envelope = session.snapshot.executionEnvelope!
    tracked.resetWriteTracking()
    catalog.resetCalls()

    for (const wrong of mismatchedEnvelopes(envelope)) {
      const result = (await session.executeOperatorCommand({
        kind: 'publish',
        options: {
          category: 'Operations',
          role: '*ALL',
          version: '1.0.0',
          env,
          signing: { privateKeyHex: keys.privateKeyHex, keyId: 'rel-key-1' },
          reviewedLiveText: null,
        },
        expectedEnvelope: wrong.envelope,
      })) as PublishStackResult | undefined
      expect(result?.status).toBe('failure')
    }

    expect(tracked.writes()).toBe(0)
    expect(catalog.allCalls).toEqual([])
    expect(catalog.objects.size).toBe(0)
  })

  // 6. reconcile-bulk
  it('command:reconcile-bulk resolves a recovered durable bulk ledger and releases its storage claim', async () => {
    const { tracked, env, spec, fake, session, token, envelope } = await seedUncertainBulkLedger()

    const cmd: SessionOperatorCommand = {
      kind: 'reconcile-bulk',
      displayedToken: token,
      expectedEnvelope: envelope,
      verdict: 'confirmed',
      message: 'Verified bulk row applied in JD Edwards',
    }
    expect(await session.executeOperatorCommand(cmd)).toBe(true)

    expect(await tracked.raw.read(token.scopeKey)).toBeNull()
    expect(await readBulkLedgerAsync(spec.meta.id, env)).toBeUndefined()
    expect(session.snapshot.recoveredBulk).toBeUndefined()
    expect(session.snapshot.sessionPhase).toBe('idle')
    expect(tracked.writes()).toBeGreaterThan(0)
    expect(fake.calls).toEqual([])
  })

  it('command:reconcile-bulk negative control refuses stale token or mismatched envelope with zero storage writes and zero E1 calls', async () => {
    const { tracked, fake, session, token, envelope } = await seedUncertainBulkLedger()
    const rawLedgerBefore = tracked.raw.snapshotRaw(token.scopeKey)

    for (const stale of staleTokens(token)) {
      expect(
        await session.executeOperatorCommand({
          kind: 'reconcile-bulk',
          displayedToken: stale.token,
          expectedEnvelope: envelope,
          verdict: 'confirmed',
        }),
      ).toBe(false)
    }
    for (const wrong of mismatchedEnvelopes(envelope)) {
      expect(
        await session.executeOperatorCommand({
          kind: 'reconcile-bulk',
          displayedToken: token,
          expectedEnvelope: wrong.envelope,
          verdict: 'confirmed',
        }),
      ).toBe(false)
    }

    expect(tracked.writes()).toBe(0)
    expect(fake.calls).toEqual([])
    expect(tracked.raw.snapshotRaw(token.scopeKey)).toBe(rawLedgerBefore)
    expect(session.snapshot.recoveredBulk).toBeDefined()
    expect(session.snapshot.sessionPhase).toBe('reconciling')
  })

  // 7. reconcile-check
  it('command:reconcile-check queries the read-only reconcileBinding for evidence without mutating durable storage or replaying the write', async () => {
    const { tracked, fake, session, token, envelope } = await seedPendingCheckpoint()
    const rawCheckpointBefore = tracked.raw.snapshotRaw(token.scopeKey)
    fake.setHandler(async (orchestration) => {
      if (orchestration === 'ORCH_CHECK_ORDER') {
        return {
          jde__status: 'SUCCESS',
          rows: [{ orderNo: 'SO-4201', status: 'RELEASED' }],
        }
      }
      throw new Error(`Unexpected orchestration during reconcile-check: ${orchestration}`)
    })

    const cmd: SessionOperatorCommand = {
      kind: 'reconcile-check',
      displayedToken: token,
      expectedEnvelope: envelope,
    }
    expect(await session.executeOperatorCommand(cmd)).toBe(true)

    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.orchestration).toBe('ORCH_CHECK_ORDER')
    expect(session.snapshot.reconcileCheck.phase).toBe('checked')
    expect(session.snapshot.reconcileCheck.verdict).toBe('confirmed')
    expect(session.snapshot.state['reconcileRows']).toEqual([
      { orderNo: 'SO-4201', status: 'RELEASED' },
    ])
    expect(tracked.writes()).toBe(0)
    expect(tracked.raw.snapshotRaw(token.scopeKey)).toBe(rawCheckpointBefore)
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(session.snapshot.sessionPhase).toBe('reconciling')
  })

  it('command:reconcile-check negative control refuses stale token or mismatched envelope before calling E1 with zero storage writes', async () => {
    const { tracked, fake, session, token, envelope } = await seedPendingCheckpoint()
    const rawCheckpointBefore = tracked.raw.snapshotRaw(token.scopeKey)
    fake.setHandler(async () => ({
      jde__status: 'SUCCESS',
      rows: [{ orderNo: 'SO-4201', status: 'RELEASED' }],
    }))

    for (const stale of staleTokens(token)) {
      expect(
        await session.executeOperatorCommand({
          kind: 'reconcile-check',
          displayedToken: stale.token,
          expectedEnvelope: envelope,
        }),
      ).toBe(false)
    }
    for (const wrong of mismatchedEnvelopes(envelope)) {
      expect(
        await session.executeOperatorCommand({
          kind: 'reconcile-check',
          displayedToken: token,
          expectedEnvelope: wrong.envelope,
        }),
      ).toBe(false)
    }

    expect(fake.calls).toEqual([])
    expect(tracked.writes()).toBe(0)
    expect(tracked.raw.snapshotRaw(token.scopeKey)).toBe(rawCheckpointBefore)
    expect(session.snapshot.reconcileCheck.phase).toBe('unchecked')
    expect(session.snapshot.pendingReconcile).toBeDefined()
  })

  // 8. reconcile-checkpoint
  it('command:reconcile-checkpoint attests an unconfirmed mutation checkpoint and releases the durable claim', async () => {
    const { tracked, env, spec, fake, session, token, envelope } = await seedPendingCheckpoint()

    const cmd: SessionOperatorCommand = {
      kind: 'reconcile-checkpoint',
      displayedToken: token,
      expectedEnvelope: envelope,
      verdict: 'confirmed',
      evidence: { orderNo: 'SO-4201', status: 'RELEASED' },
      message: 'Verified in JD Edwards',
    }
    expect(await session.executeOperatorCommand(cmd)).toBe(true)

    expect(await tracked.raw.read(token.scopeKey)).toBeNull()
    expect(await readMutationCheckpointAsync(spec.meta.id, env)).toBeUndefined()
    expect(session.snapshot.pendingReconcile).toBeUndefined()
    expect(session.snapshot.sessionPhase).toBe('idle')
    expect(tracked.writes()).toBeGreaterThan(0)
    expect(fake.calls).toEqual([])
  })

  it('command:reconcile-checkpoint negative control refuses stale token or mismatched envelope with zero storage writes and zero E1 calls', async () => {
    const { tracked, fake, session, token, envelope } = await seedPendingCheckpoint()
    const rawCheckpointBefore = tracked.raw.snapshotRaw(token.scopeKey)

    for (const stale of staleTokens(token)) {
      expect(
        await session.executeOperatorCommand({
          kind: 'reconcile-checkpoint',
          displayedToken: stale.token,
          expectedEnvelope: envelope,
          verdict: 'confirmed',
        }),
      ).toBe(false)
    }
    for (const wrong of mismatchedEnvelopes(envelope)) {
      expect(
        await session.executeOperatorCommand({
          kind: 'reconcile-checkpoint',
          displayedToken: token,
          expectedEnvelope: wrong.envelope,
          verdict: 'absent',
        }),
      ).toBe(false)
    }

    expect(tracked.writes()).toBe(0)
    expect(fake.calls).toEqual([])
    expect(tracked.raw.snapshotRaw(token.scopeKey)).toBe(rawCheckpointBefore)
    expect(session.snapshot.pendingReconcile).toBeDefined()
    expect(session.snapshot.sessionPhase).toBe('reconciling')
  })

  // 9. reconcile-offline-retry
  it('command:reconcile-offline-retry releases the blocking durable claim and returns the offline entry to queued status', async () => {
    const { tracked, env, spec, fake, session, entry, token, itemKey, envelope } =
      await seedUncertainOfflineEntry()

    const cmd: SessionOperatorCommand = {
      kind: 'reconcile-offline-retry',
      entryId: entry.id,
      displayedToken: token,
      expectedEnvelope: envelope,
    }
    expect(await session.executeOperatorCommand(cmd)).toBe(true)

    expect(await tracked.raw.read(token.scopeKey)).toBeNull()
    const storedItem = await tracked.raw.data?.getData(itemKey)
    expect(storedItem?.status).toBe('ok')
    const queueAfter = await readOfflineQueueAsync(spec.meta.id, env)
    expect(queueAfter).toHaveLength(1)
    expect(queueAfter[0]?.id).toBe(entry.id)
    expect(queueAfter[0]?.status).toBe('queued')
    expect(queueAfter[0]?.attemptId).toBeUndefined()
    expect(queueAfter[0]?.revision).toBeUndefined()
    expect(session.snapshot.offlineQueue[0]?.status).toBe('queued')
    expect(tracked.writes()).toBeGreaterThan(0)
    expect(fake.calls).toEqual([])
  })

  it('command:reconcile-offline-retry negative control refuses stale token or mismatched envelope with zero storage writes and zero E1 calls', async () => {
    const { tracked, fake, session, entry, token, itemKey, envelope } =
      await seedUncertainOfflineEntry()
    const rawClaimBefore = tracked.raw.snapshotRaw(token.scopeKey)
    const rawItemBefore = tracked.raw.snapshotRawData(itemKey)

    for (const stale of staleTokens(token)) {
      expect(
        await session.executeOperatorCommand({
          kind: 'reconcile-offline-retry',
          entryId: entry.id,
          displayedToken: stale.token,
          expectedEnvelope: envelope,
        }),
      ).toBe(false)
    }
    for (const wrong of mismatchedEnvelopes(envelope)) {
      expect(
        await session.executeOperatorCommand({
          kind: 'reconcile-offline-retry',
          entryId: entry.id,
          displayedToken: token,
          expectedEnvelope: wrong.envelope,
        }),
      ).toBe(false)
    }

    expect(tracked.writes()).toBe(0)
    expect(fake.calls).toEqual([])
    expect(tracked.raw.snapshotRaw(token.scopeKey)).toBe(rawClaimBefore)
    expect(tracked.raw.snapshotRawData(itemKey)).toBe(rawItemBefore)
    expect(session.snapshot.offlineQueue[0]?.status).toBe('uncertain')
  })

  // 10. reconcile-transaction
  it('command:reconcile-transaction confirms an unconfirmed saga step and continues remaining steps without replaying step 1', async () => {
    const { tracked, env, spec, fake, session, run, token, envelope } =
      await seedUnconfirmedTransactionRun()
    fake.setHandler(async (orchestration) => {
      if (orchestration === 'ORCH_POST_ORDER') {
        throw new Error('Step 1 must never be replayed after confirmed-succeeded reconciliation')
      }
      return { jde__status: 'SUCCESS', data: { lineOk: true } }
    })

    const cmd: SessionOperatorCommand = {
      kind: 'reconcile-transaction',
      runId: run.runId,
      resolution: 'confirmed-succeeded',
      displayedToken: token,
      expectedEnvelope: envelope,
      confirmedOutput: { orderId: 'ORD-777' },
    }
    const result = (await session.executeOperatorCommand(cmd)) as
      | { readonly status: string }
      | undefined

    expect(result?.status).toBe('completed')
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.orchestration).toBe('ORCH_POST_LINE')
    expect(readPayloadInputsMap(fake.calls[0]?.payload)).toEqual({
      Header: 'ORD-777',
      Note: 'Dock 4',
    })
    expect(session.snapshot.journalRuns).toEqual([])
    expect(await recoverProjectedRunsAsync({ stackId: spec.meta.id }, env)).toEqual([])
    expect(await tracked.raw.read(token.scopeKey)).toBeNull()
    expect(tracked.writes()).toBeGreaterThan(0)
  })

  it('command:reconcile-transaction negative control refuses stale token or mismatched envelope with zero storage writes and zero E1 calls', async () => {
    const { tracked, fake, session, run, token, envelope } = await seedUnconfirmedTransactionRun()
    const rawClaimBefore = tracked.raw.snapshotRaw(token.scopeKey)

    for (const stale of staleTokens(token)) {
      expect(
        await session.executeOperatorCommand({
          kind: 'reconcile-transaction',
          runId: run.runId,
          resolution: 'confirmed-succeeded',
          displayedToken: stale.token,
          expectedEnvelope: envelope,
          confirmedOutput: { orderId: 'ORD-777' },
        }),
      ).toBeUndefined()
    }
    for (const wrong of mismatchedEnvelopes(envelope)) {
      expect(
        await session.executeOperatorCommand({
          kind: 'reconcile-transaction',
          runId: run.runId,
          resolution: 'confirmed-succeeded',
          displayedToken: token,
          expectedEnvelope: wrong.envelope,
          confirmedOutput: { orderId: 'ORD-777' },
        }),
      ).toBeUndefined()
      expect(
        await session.executeOperatorCommand({
          kind: 'reconcile-transaction',
          runId: run.runId,
          resolution: 'explicit-retry',
          displayedToken: token,
          expectedEnvelope: wrong.envelope,
        }),
      ).toBeUndefined()
    }

    expect(tracked.writes()).toBe(0)
    expect(fake.calls).toEqual([])
    expect(tracked.raw.snapshotRaw(token.scopeKey)).toBe(rawClaimBefore)
    expect(session.snapshot.journalRuns).toHaveLength(1)
    expect(session.snapshot.journalRuns[0]?.status).toBe('paused_unconfirmed')
  })

  // 11. rollback
  it('command:rollback durably restores an archived Stack version in the E1 catalog and verifies readback', async () => {
    const tracked = createTrackedStrictJournalStore()
    const env = makeEnv(tracked)
    const spec = makeWitnessSpec()
    const keys = generateEd25519SigningKeyPair()
    const signedV1 = JSON.stringify(
      signStackSpecEd25519(spec, {
        privateKeyHex: keys.privateKeyHex,
        keyId: 'rel-key-1',
        version: '1.0.0',
        environment: 'JPD920',
      }),
    )
    const signedV2 = JSON.stringify(
      signStackSpecEd25519(spec, {
        privateKeyHex: keys.privateKeyHex,
        keyId: 'rel-key-1',
        version: '2.0.0',
        environment: 'JPD920',
      }),
    )
    const catalog = createFakeCatalogDestination({
      [spec.meta.id]: signedV2,
      [`${spec.meta.id}_v1.0.0`]: signedV1,
      [`${spec.meta.id}_v2.0.0`]: signedV2,
    })
    const session = new StackSession(() => {}, env)
    session.sync(spec, catalog.e1)
    const envelope = session.snapshot.executionEnvelope!
    tracked.resetWriteTracking()
    catalog.resetCalls()

    const cmd: SessionOperatorCommand = {
      kind: 'rollback',
      options: {
        stackId: spec.meta.id,
        targetVersion: '1.0.0',
        role: '*ALL',
        reason: 'Revert bad release',
        env,
        reviewedLiveText: signedV2,
        verifyOptions: {
          publicKeys: { 'rel-key-1': keys.publicKeyHex },
          environment: 'JPD920',
          requireSignature: true,
        },
      },
      expectedEnvelope: envelope,
    }
    const result = (await session.executeOperatorCommand(cmd)) as PublishStackResult | undefined

    expect(result?.status).toBe('success')
    expect(catalog.mutationCalls).toHaveLength(1)
    expect(catalog.mutationCalls[0]?.orchestration).toBe('E1STACKS_ORCH_ROLLBACK')
    const rollbackInputs = readPayloadInputsMap(catalog.mutationCalls[0]?.payload)
    expect(rollbackInputs).toMatchObject({
      STACK_ID: spec.meta.id,
      TARGET_VERSION: '1.0.0',
      REASON: 'Revert bad release',
    })
    expect(rollbackInputs['EXPECTED_LIVE_SHA256']).toMatch(/^[0-9a-f]{64}$/)
    expect(catalog.objects.get(spec.meta.id)).toBe(signedV1)

    const catalogScopeKey = effectScopeKey(
      'mutation-checkpoint',
      { stackId: spec.meta.id },
      'catalog',
      'JPD920',
      'ais:prod-east',
    )
    expect(await tracked.raw.read(catalogScopeKey)).toBeNull()
    expect(tracked.writes()).toBeGreaterThan(0)
    expect(session.snapshot.notice?.status).toBe('success')
  })

  it('command:rollback negative control refuses mismatched expectedEnvelope with zero storage writes and zero E1 calls', async () => {
    const tracked = createTrackedStrictJournalStore()
    const env = makeEnv(tracked)
    const spec = makeWitnessSpec()
    const keys = generateEd25519SigningKeyPair()
    const signedV1 = JSON.stringify(
      signStackSpecEd25519(spec, {
        privateKeyHex: keys.privateKeyHex,
        keyId: 'rel-key-1',
        version: '1.0.0',
        environment: 'JPD920',
      }),
    )
    const signedV2 = JSON.stringify(
      signStackSpecEd25519(spec, {
        privateKeyHex: keys.privateKeyHex,
        keyId: 'rel-key-1',
        version: '2.0.0',
        environment: 'JPD920',
      }),
    )
    const catalog = createFakeCatalogDestination({
      [spec.meta.id]: signedV2,
      [`${spec.meta.id}_v1.0.0`]: signedV1,
      [`${spec.meta.id}_v2.0.0`]: signedV2,
    })
    const session = new StackSession(() => {}, env)
    session.sync(spec, catalog.e1)
    const envelope = session.snapshot.executionEnvelope!
    tracked.resetWriteTracking()
    catalog.resetCalls()

    for (const wrong of mismatchedEnvelopes(envelope)) {
      const result = (await session.executeOperatorCommand({
        kind: 'rollback',
        options: {
          stackId: spec.meta.id,
          targetVersion: '1.0.0',
          role: '*ALL',
          reason: 'Revert bad release',
          env,
          reviewedLiveText: signedV2,
        },
        expectedEnvelope: wrong.envelope,
      })) as PublishStackResult | undefined
      expect(result?.status).toBe('failure')
    }

    expect(tracked.writes()).toBe(0)
    expect(catalog.allCalls).toEqual([])
    expect(catalog.objects.get(spec.meta.id)).toBe(signedV2)
  })
})
