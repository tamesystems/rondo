import {
  createFaultyJournalStore,
  createMemoryJournalStore,
} from '@tamesystems/durable-effects/testing'
import { JdeError } from '@tamesystems/jde-wire'
import {
  MEDIA_OBJECT_UPLOAD_SERVICE,
  OutcomeUnknownError,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { describe, expect, it, vi } from 'vite-plus/test'

import { journalRunTokenOf } from './session-transactions.ts'
import { testSessionEnvelope } from './reconciliation.test-support.ts'
import type { StackRuntimeEnv, StackStorage } from './bulk-recovery.ts'
import type { LabelPrintRequest } from './label-print.ts'
import {
  inspectJournalRunsAsync,
  transactionPrintScopeKey,
  transactionStepScopeKey,
} from './mutation-journal.ts'
import { recoverProjectedRunsAsync } from './run-store.ts'
import {
  discardOfflineEntryAsync,
  enqueueOfflineMutationAsync,
  flushOfflineQueueAsync,
  offlineEntryScopeKey,
  offlineItemScopeKey,
} from './offline-queue.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'
import { createMemoryBlobStore } from './testing.ts'

function createSplitDomainEnv(options?: {
  readonly journalStore?: ReturnType<typeof createMemoryJournalStore>
  readonly sessionMap?: Map<string, string>
  readonly labelPrinter?: StackRuntimeEnv['labelPrinter']
  readonly blobStore?: ReturnType<typeof createMemoryBlobStore>
}) {
  const journalStore = options?.journalStore ?? createMemoryJournalStore({ durability: 'strict' })
  const sessionMap = options?.sessionMap ?? new Map<string, string>()
  const blobStore = options?.blobStore ?? createMemoryBlobStore(() => 1_700_000_000_000)
  let clock = 1_700_000_000_000
  const storage: StackStorage = {
    getItem: (k) => sessionMap.get(k) ?? null,
    setItem: (k, v) => {
      sessionMap.set(k, v)
    },
    removeItem: (k) => {
      sessionMap.delete(k)
    },
    keys: () => Array.from(sessionMap.keys()),
  }
  const env: StackRuntimeEnv = {
    effectMode: 'live',
    ownerId: 'r5-8-frame',
    now: () => {
      clock += 100
      return clock
    },
    locks: () => undefined,
    storage: () => storage,
    journalStore,
    blobStore: () => blobStore,
    ...(options?.labelPrinter !== undefined ? { labelPrinter: options.labelPrinter } : {}),
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (h) => globalThis.clearTimeout(h),
  }
  return { env, journalStore, sessionMap, blobStore }
}

function makeR58Spec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'r5-8-spec', title: 'R5.8 Durable Lifecycle Spec' },
    initialCard: 'main',
    initialState: { orderId: 'SO-5800', photos: [] },
    orchestrations: {
      postOrder: {
        name: 'ORCH_POST_ORDER',
        label: 'Post Order',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: true,
        confirmMessage: 'Post this order?',
      },
      postOrderImmediate: {
        name: 'ORCH_POST_ORDER',
        label: 'Post Order Immediate',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: true,
      },
      fetchOrder: {
        name: 'ORCH_FETCH_ORDER',
        label: 'Fetch Order',
        mode: 'query',
        inputFormat: 'inputs',
      },
    },
    transactions: {
      postAndPrint: {
        label: 'Post and Print',
        offlineQueueable: true,
        steps: [
          {
            id: 'postStep',
            label: 'Post Order',
            kind: 'orchestration',
            binding: 'postOrder',
            inputs: { Order: { $state: 'orderId' } },
          },
          {
            id: 'printStep',
            label: 'Print Pallet Label',
            kind: 'printLabel',
            zplTemplate: '^XA^FD{{state.orderId}}^FS^XZ',
            copies: 1,
          },
        ],
      },
      uploadTwoPhotos: {
        label: 'Upload Two Photos',
        steps: [
          {
            id: 'attachPhotos',
            label: 'Attach Photos',
            kind: 'mediaUpload',
            structure: 'ABGT',
            keyInputs: [{ $state: 'orderId' }],
            filesStateKey: 'photos',
          },
        ],
      },
    },
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

describe('R5.8 — Single Durable Lifecycle, JournalStore.list(prefix), Media/Print Safety & #runWork Tickets', () => {
  it('blocks offline send-after-discard by re-verifying live queued status under lock immediately before dispatch', async () => {
    const baseStore = createMemoryJournalStore({ durability: 'strict' })
    const specId = 'r5-8-discard-race'
    const entryId = 'oq-race-1'
    let discardedMidClaim = false
    const { env: baseEnv } = createSplitDomainEnv({ journalStore: baseStore })

    await enqueueOfflineMutationAsync(
      {
        id: entryId,
        specId,
        bindingKey: 'postOrder',
        orchestration: 'ORCH_POST_ORDER',
        label: 'Post Order',
        resolvedInputs: { Order: 'SO-1' },
        payload: { Order: 'SO-1' },
        inputsSummary: 'Order=SO-1',
        createdAt: 1_700_000_000_100,
      },
      baseEnv,
    )

    // Inject a concurrent discard right when the dispatch claim commits (between peekHeadEntry and execute).
    const racingStore = {
      ...baseStore,
      async claim<P = unknown, O = unknown>(req: Parameters<typeof baseStore.claim>[0]) {
        const claimed = await baseStore.claim<P, O>(req as never)
        if (!discardedMidClaim && req.scopeKey === offlineEntryScopeKey(specId, entryId)) {
          discardedMidClaim = true
          // Simulate concurrent operator discard of the queued item record before dispatch executes.
          await discardOfflineEntryAsync(specId, 'non-matching-noop', baseEnv, {
            currentEnvelope: testSessionEnvelope(specId),
          })
          await baseStore.data.deleteData(offlineItemScopeKey(specId, entryId))
        }
        return claimed
      },
    }
    const racingEnv: StackRuntimeEnv = { ...baseEnv, journalStore: racingStore }

    const execute = vi.fn(async () => ({
      status: 'success' as const,
      message: 'Should never send!',
    }))
    const res = await flushOfflineQueueAsync(specId, racingEnv, execute)

    expect(discardedMidClaim).toBe(true)
    expect(execute).toHaveBeenCalledTimes(0)
    expect(res.synced).toBe(0)
    expect(res.conflicts).toBe(0)
    expect(res.remaining).toEqual([])
    expect(await baseStore.read(offlineEntryScopeKey(specId, entryId))).toBeNull()
  })

  it('stores offline outbox and transaction runs in JournalStore so tab close (sessionStorage wipe) never orphans claims', async () => {
    const { env, journalStore, sessionMap } = createSplitDomainEnv()
    const spec = makeR58Spec()
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' })).client,
    }

    const session1 = new StackSession(() => {}, env)
    session1.sync(spec, e1)
    await session1.enqueueOfflineMutation('postOrder', { Order: 'SO-TAB-1' })
    await session1.runTransaction('postAndPrint', { forceOfflineQueue: true })

    // Simulate abrupt tab close wiping sessionStorage completely while IndexedDB/SQLite JournalStore persists.
    sessionMap.clear()

    const session2 = new StackSession(() => {}, env)
    session2.sync(spec, e1)
    session2.startCurrentCard()
    await vi.waitFor(() => {
      expect(session2.snapshot.offlineQueue).toHaveLength(1)
      expect(session2.snapshot.journalRuns).toHaveLength(1)
    })
    expect(session2.snapshot.offlineQueue[0]?.resolvedInputs).toEqual({ Order: 'SO-TAB-1' })
    expect(session2.snapshot.journalRuns[0]?.status).toBe('queued')

    // Also prove an orphaned blocking tx-step claim (no parent tx-run record) fails closed via JournalStore.list(prefix).
    const orphanSpecId = 'r5-8-orphan-spec'
    await journalStore.claim({
      scopeKey: transactionStepScopeKey(orphanSpecId, 'tx-orphan-run', 'step1'),
      attemptId: 'att-orphan',
      nextRevision: 'rev-orphan',
      payload: { runId: 'tx-orphan-run', stepId: 'step1' },
      stepIndex: 0,
      steps: [],
      nowMs: 1_700_000_000_000,
    })
    const inspected = await inspectJournalRunsAsync(orphanSpecId, env)
    expect(inspected.status).toBe('ok')
    if (inspected.status === 'ok') {
      expect(inspected.runs).toHaveLength(1)
      expect(inspected.runs[0]?.runId).toBe('tx-orphan-run')
      expect(inspected.runs[0]?.status).toBe('paused_unconfirmed')
      expect(inspected.runs[0]?.steps[0]?.message).toContain('Orphaned')
    }
  })

  it('retains confirmed step receipts when parent tx-run commit fails and recovers cleanly without double-dispatch', async () => {
    const baseStore = createMemoryJournalStore({ durability: 'strict' })
    let failParentConfirmWrite = true
    const flakyStore = {
      ...baseStore,
      data: {
        ...baseStore.data,
        async listData<T>(prefix: string) {
          if (failParentConfirmWrite && prefix.startsWith('v2|tx-run|')) {
            const claims = await baseStore.list('v2|tx-step|')
            if (claims.some((c) => c.status === 'confirmed')) {
              throw new Error('Transient SQLite busy error on parent run projection')
            }
          }
          return baseStore.data.listData<T>(prefix)
        },
      },
    }
    const { env: baseEnv } = createSplitDomainEnv({ journalStore: baseStore })
    const flakyEnv: StackRuntimeEnv = { ...baseEnv, journalStore: flakyStore }

    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS', jde__simpleMessage: 'Posted' }))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: { invoke },
    }
    const spec = makeR58Spec()
    const singleStepSpec: StackSpec = {
      ...spec,
      meta: { ...spec.meta, id: 'r5-8-retain-tx' },
      transactions: {
        postOnly: {
          label: 'Post Only',
          steps: [spec.transactions!.postAndPrint!.steps[0]!],
        },
      },
    }

    const session = new StackSession(() => {}, flakyEnv)
    session.sync(singleStepSpec, e1)
    const halted = await session.runTransaction('postOnly')
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(halted?.status).toBe('paused_unconfirmed')

    // Confirmed step receipt MUST still be retained in JournalStore!
    const stepScope = transactionStepScopeKey('r5-8-retain-tx', halted!.runId, 'postStep')
    const retained = await baseStore.read(stepScope)
    expect(retained?.status).toBe('confirmed')

    // Once storage recovers, reload/recovery promotes the confirmed step to completed and releases the receipt with 0 replays!
    failParentConfirmWrite = false
    const recovered = await recoverProjectedRunsAsync('r5-8-retain-tx', baseEnv)
    expect(recovered).toEqual([])
    expect(await baseStore.read(stepScope)).toBeNull()
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it('reconciles mediaUpload one blob at a time without deleting staged bytes before upload confirmation', async () => {
    const { env, blobStore } = createSplitDomainEnv()
    const spec = makeR58Spec()
    const uploadedFiles: string[] = []
    let failFirstUpload = true

    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        async invoke(_name, payload) {
          return { jde__status: 'SUCCESS', payload }
        },
        async callAISService(service, _payload, opts) {
          if (service === MEDIA_OBJECT_UPLOAD_SERVICE) {
            const fileName = opts?.files?.[0]?.fileName ?? ''
            uploadedFiles.push(fileName)
            if (fileName === 'photo-1.jpg' && failFirstUpload) {
              failFirstUpload = false
              throw new OutcomeUnknownError('LTE dropped mid-upload of photo 1')
            }
            return { sequence: uploadedFiles.length }
          }
          return {}
        },
      },
    }

    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)
    session.setState('photos', [
      { fileName: 'photo-1.jpg', mimeType: 'image/jpeg', bytes: new Uint8Array([1, 2, 3]) },
      { fileName: 'photo-2.jpg', mimeType: 'image/jpeg', bytes: new Uint8Array([4, 5, 6]) },
    ])

    const run1 = await session.runTransaction('uploadTwoPhotos')
    expect(run1?.status).toBe('paused_unconfirmed')
    expect(uploadedFiles).toEqual(['photo-1.jpg'])

    // BOTH staged blobs MUST still exist in blobStore (never deleted before upload confirmation!).
    const blob1Id = run1!.blobRefs[0]!.blobId
    const blob2Id = run1!.blobRefs[1]!.blobId
    expect(await blobStore.get(blob1Id)).toBeDefined()
    expect(await blobStore.get(blob2Id)).toBeDefined()

    // Operator verifies photo-1 DID arrive in JDE and confirms ONLY photo-1 ->
    // photo-1 bytes are now deleted, AND execution CONTINUES to upload photo-2 (never skipping photo-2!).
    const run2 = await session.resolveUnconfirmedJournalStep(
      run1!.runId,
      'confirmed-succeeded',
      undefined,
      { expectedToken: journalRunTokenOf(run1!) },
    )
    expect(run2?.status).toBe('completed')
    expect(uploadedFiles).toEqual(['photo-1.jpg', 'photo-2.jpg'])
    expect(await blobStore.get(blob1Id)).toBeUndefined()
    expect(await blobStore.get(blob2Id)).toBeUndefined()
  })

  it('applies claim-before-send to physical printing in both transactions and standalone printLabel actions', async () => {
    const printed: LabelPrintRequest[] = []
    let printerMode: 'drop' | 'not-sent' | 'ok' = 'drop'
    let claimedBeforePrint = false

    const baseStore = createMemoryJournalStore({ durability: 'strict' })
    const { env } = createSplitDomainEnv({
      journalStore: baseStore,
      labelPrinter: {
        async printZpl(req) {
          const printClaims = await baseStore.list('v2|tx-print|')
          if (printClaims.some((r) => r.status === 'pending')) {
            claimedBeforePrint = true
          }
          if (printerMode === 'drop') {
            throw new Error('Bluetooth link dropped mid-ZPL frame')
          }
          if (printerMode === 'not-sent') {
            throw new JdeError('network', {
              dispatch: 'not-sent',
              message: 'Printer offline before send',
            })
          }
          printed.push(req)
          return { acknowledged: true }
        },
      },
    })

    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: createFakeOrchestrationClient(() => ({ jde__status: 'SUCCESS' })).client,
    }
    const spec = makeR58Spec()
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)

    // 1. Transaction printLabel: claim commits BEFORE printZpl, and untyped socket drop halts as paused_unconfirmed!
    const run1 = await session.runTransaction('postAndPrint')
    expect(claimedBeforePrint).toBe(true)
    expect(run1?.status).toBe('paused_unconfirmed')
    expect(run1?.currentStepIndex).toBe(1)
    const printScope = transactionPrintScopeKey(spec.meta.id, run1!.runId, 'printStep')
    expect((await baseStore.read(printScope))?.status).toBe('uncertain')

    // Blind resume MUST be refused while print claim is uncertain (0 duplicate labels!).
    expect(await session.resumeJournalRun(run1!.runId)).toBeUndefined()
    expect(printed).toHaveLength(0)

    // Explicit retry with pre-send not-sent rejection pauses as paused_failed, then succeeds on reconnect.
    printerMode = 'not-sent'
    const run2 = await session.resolveUnconfirmedJournalStep(
      run1!.runId,
      'explicit-retry',
      undefined,
      { expectedToken: journalRunTokenOf(run1!) },
    )
    expect(run2?.status).toBe('paused_failed')
    expect(printed).toHaveLength(0)

    printerMode = 'ok'
    const run3 = await session.resumeJournalRun(run1!.runId)
    expect(run3?.status).toBe('completed')
    expect(printed).toHaveLength(1)

    // 2. Standalone printLabel action also halts in reconciling phase on untyped printer drop!
    printerMode = 'drop'
    const standalone = await session.runActions([
      {
        type: 'printLabel',
        label: 'Standalone Pallet Tag',
        format: 'zpl',
        zplTemplate: '^XA^FDSTANDALONE^FS^XZ',
      },
    ])
    expect(standalone).toBe('halted')
    expect(session.snapshot.sessionPhase).toBe('reconciling')
    expect(session.snapshot.pendingReconcile?.label).toBe('Standalone Pallet Tag')
  })

  it('never hides cross-user offline/journal records via matchesOwnerIdentity and fails closed on hydration read errors', async () => {
    const { env } = createSplitDomainEnv()
    const spec = makeR58Spec()
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const userA: EnterpriseOne = {
      user: { userId: 'USER_A', environment: 'JDV920' },
      client: { invoke },
    }
    const userB: EnterpriseOne = {
      user: { userId: 'USER_B', environment: 'JDV920' },
      client: { invoke },
    }

    const sessionA = new StackSession(() => {}, env)
    sessionA.sync(spec, userA)
    await sessionA.enqueueOfflineMutation('postOrder', { Order: 'SO-CROSS-USER' })
    await sessionA.runTransaction('postAndPrint', { forceOfflineQueue: true })

    // USER_B opening the same durable scope MUST see USER_A's queued offline item and transaction run.
    const sessionB = new StackSession(() => {}, env)
    sessionB.sync(spec, userB)
    sessionB.startCurrentCard()
    await vi.waitFor(() => {
      expect(sessionB.snapshot.offlineQueue).toHaveLength(1)
      expect(sessionB.snapshot.journalRuns).toHaveLength(1)
    })

    // Storage read error during offline hydration MUST fail closed and block mutations (never swallowed by catch {}).
    const failingStore = createFaultyJournalStore(createMemoryJournalStore(), {
      failRead: true,
    })
    const { env: baseFailEnv } = createSplitDomainEnv()
    const failingEnv: StackRuntimeEnv = { ...baseFailEnv, journalStore: failingStore }
    const sessionErr = new StackSession(() => {}, failingEnv)
    sessionErr.sync(spec, userA)
    sessionErr.startCurrentCard()

    const outcome = await sessionErr.runActions([
      {
        type: 'callOrchestration',
        binding: 'postOrderImmediate',
        inputs: { Order: 'SO-BLOCKED' },
      },
    ])
    expect(outcome).toBe('halted')
    expect(invoke).toHaveBeenCalledTimes(0)
    expect(sessionErr.snapshot.sessionPhase).toBe('reconciling')
  })

  it('enforces FSM acceptance via structured #runWork tickets and fixes dismissConfirm FSM transition', async () => {
    const { env } = createSplitDomainEnv()
    const spec = makeR58Spec()
    let releaseQuery!: (val: unknown) => void
    const invoke = vi.fn(
      () =>
        new Promise((resolve) => {
          releaseQuery = resolve
        }),
    )
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: { invoke },
    }
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)

    // 1. dismissConfirm() MUST transition confirming -> idle so subsequent confirm prompts are accepted.
    await session.runActions([
      { type: 'callOrchestration', binding: 'postOrder', inputs: { Order: 'SO-1' } },
    ])
    expect(session.snapshot.sessionPhase).toBe('confirming')
    expect(session.snapshot.pendingConfirm).toBeDefined()
    session.dismissConfirm()
    expect(session.snapshot.sessionPhase).toBe('idle')
    expect(session.snapshot.pendingConfirm).toBeUndefined()

    await session.runActions([
      { type: 'callOrchestration', binding: 'postOrder', inputs: { Order: 'SO-2' } },
    ])
    expect(session.snapshot.sessionPhase).toBe('confirming')
    expect(session.snapshot.pendingConfirm).toBeDefined()
    session.dismissConfirm()

    // 2. Overlapping foreground #runWork is strictly rejected while already running, and disposing mid-flight drops stale commits.
    const inFlight = session.runActions([
      {
        type: 'callOrchestration',
        binding: 'fetchOrder',
        inputs: { Order: 'SO-INFLIGHT' },
        targetStateKey: 'fetched',
      },
    ])
    expect(session.snapshot.sessionPhase).toBe('running')
    expect(invoke).toHaveBeenCalledTimes(1)

    // Second concurrent foreground call while running is rejected by #runWork's tryTransitionSessionFsm check (0 extra calls!).
    const rejected = await session.runActions([
      { type: 'callOrchestration', binding: 'fetchOrder', inputs: { Order: 'SO-OVERLAP' } },
    ])
    expect(rejected).toBe('halted')
    expect(invoke).toHaveBeenCalledTimes(1)

    // Dispose mid-flight: resolving the stale promise MUST NOT commit state!
    session.dispose()
    releaseQuery({ jde__status: 'SUCCESS', result: 'STALE' })
    await inFlight
    expect(session.snapshot.state['fetched']).toBeUndefined()
  })
})
