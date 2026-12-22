import {
  createKeyValueJournalStore,
  runDurableEffect,
  type DispatchLockManagerLike,
} from '@tamesystems/durable-effects'
import { describe, expect, it } from 'vite-plus/test'

import {
  createMemoryStackRuntimeEnv,
  type StackLockManager,
  type StackRuntimeEnv,
  type StackStorage,
} from './bulk-recovery.ts'
import { createMemoryBlobStore } from './blob-store.ts'
import { invokeMutation, invokeQuery } from './invoke-binding.ts'
import { enqueueOfflineMutationAsync, flushOfflineQueueAsync } from './offline-queue.ts'
import { buildTransactionExecutionEnvelope } from './execution-envelope.ts'
import { buildPersistedRunPlan } from './run-plan.ts'
import { createRunPlanAsync } from './run-store.ts'
import type { StackSpec, TransactionSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'
import { executeJournalRun } from './transaction-runner.ts'

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function wrapStorageWithCommitGate(
  inner: StackStorage,
  onRunWrite: () => Promise<void>,
): StackStorage {
  let claimed = false
  let gatedOnce = false
  return {
    async getItem(key) {
      if (claimed && !gatedOnce && key.includes('tx-run')) {
        gatedOnce = true
        await onRunWrite()
      }
      return inner.getItem(key)
    },
    removeItem: (key) => inner.removeItem(key),
    ...(inner.keys ? { keys: () => inner.keys!() } : {}),
    async setItem(key, value) {
      await inner.setItem(key, value)
      if (key.includes('tx-step')) {
        claimed = true
      }
    },
  }
}

function createAbortableLockManager(
  controller: AbortController,
): StackLockManager & DispatchLockManagerLike {
  return {
    async request<T>(
      name: string,
      _opts: {
        readonly ifAvailable?: boolean | undefined
        readonly mode?: 'exclusive' | 'shared' | undefined
      },
      callback: (lock: object | null) => Promise<T> | T,
    ): Promise<T> {
      return await callback({ name, signal: controller.signal })
    },
  }
}

function buildTxSpec(steps: TransactionSpec['steps']): StackSpec {
  return {
    version: 1,
    meta: { id: 'r6-4a-tx', title: 'R6.4a Send Barrier Test' },
    orchestrations: {
      postStep: {
        name: 'ORCH_POST_STEP',
        label: 'Post Step',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    transactions: {
      tx1: {
        label: 'Multi-Step Tx',
        steps,
      },
    },
    initialState: {
      items: [{ code: 'A1' }],
      photos: [
        {
          fileName: 'dock.jpg',
          mimeType: 'image/jpeg',
          bytes: new Uint8Array([1, 2, 3]),
        },
      ],
    },
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

describe('R6.4a post-await stale-send barrier and live lease signal propagation', () => {
  it('propagates lock.signal through JournalDispatchOwnership.hold into runDurableEffect and aborts pre-dispatch', async () => {
    const leaseController = new AbortController()
    const locks = createAbortableLockManager(leaseController)
    const backing = new Map<string, string>()
    const store = createKeyValueJournalStore({
      storage: {
        getItem: (k) => backing.get(k) ?? null,
        setItem: (k, v) => {
          backing.set(k, v)
        },
        removeItem: (k) => {
          backing.delete(k)
        },
        keys: () => Array.from(backing.keys()),
      },
      locks: () => locks,
    })

    let remoteSends = 0
    let observedAbortedBeforeWait = true
    let observedAbortedAfterWait = false
    const result = await runDurableEffect({
      store,
      scopeKey: 'v2|mutation|s1|M30',
      allowBestEffortMutations: true,
      payload: { op: 'write' },
      dispatch: async (_attempt, signal) => {
        observedAbortedBeforeWait = signal?.aborted === true
        leaseController.abort(new Error('Ignition lease renewal failed (HTTP 409)'))
        observedAbortedAfterWait = signal?.aborted === true
        if (signal?.aborted === true) {
          return { outcome: 'rejected', dispatch: 'not-sent', message: 'Lease lost before send.' }
        }
        remoteSends += 1
        return { outcome: 'confirmed', output: { ok: true } }
      },
    })

    expect(observedAbortedBeforeWait).toBe(false)
    expect(observedAbortedAfterWait).toBe(true)
    expect(remoteSends).toBe(0)
    expect(result.outcome).toBe('rejected')
    if (result.outcome === 'rejected') {
      expect(result.dispatch).toBe('not-sent')
    }
  })

  it('blocks orchestration step send with 0 remote calls when session branch changes during awaited parent journal commit', async () => {
    const spec = buildTxSpec([
      {
        id: 's1',
        kind: 'orchestration',
        label: 'Post Order',
        binding: 'postStep',
        inputs: { order: '100' },
      },
    ])
    const baseEnv = createMemoryStackRuntimeEnv('r64a-branch', { effectMode: 'live' })
    const baseStorage = baseEnv.storage()!
    const commitEntered = createDeferred<void>()
    const releaseCommit = createDeferred<void>()
    let ticketCurrent = true
    const gatedStorage = wrapStorageWithCommitGate(baseStorage, async () => {
      commitEntered.resolve()
      await releaseCommit.promise
    })
    const env: StackRuntimeEnv = {
      ...baseEnv,
      storage: () => gatedStorage,
    }

    let remoteSends = 0
    const e1 = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: async () => {
          remoteSends += 1
          return { jde__status: 'SUCCESS' }
        },
      },
    }

    const tx = spec.transactions!['tx1']!
    const plan = buildPersistedRunPlan({
      runId: 'run-branch-1',
      spec,
      branchPlant: 'M30',
      executionEnvelope: buildTransactionExecutionEnvelope({
        spec,
        enterpriseOne: e1,
        branchPlant: 'M30',
        transactionId: 'tx1',
        transaction: tx,
      }),
      transactionId: 'tx1',
      transaction: tx,
      evalContext: { state: spec.initialState, user: e1.user },
      blobRefs: [],
      initialStatus: 'running',
      now: env.now(),
    })
    const { run: initialRun } = await createRunPlanAsync(plan, baseEnv)

    const runPromise = executeJournalRun(initialRun, {
      spec,
      transaction: tx,
      plan,
      e1,
      env,
      blobStore: createMemoryBlobStore(env.now),
      beforeStepSend: () => ticketCurrent,
      getEvalContext: (stepOutputs) => ({
        state: spec.initialState,
        user: e1.user,
        steps: stepOutputs,
      }),
      invokeQueryStep: (b, inputs, preparedPayload) =>
        invokeQuery(e1, b, inputs, { preparedPayload: preparedPayload as never }),
      invokeMutationStep: (b, attempt) => invokeMutation(e1, b, attempt),
      onApplyTargetState: () => undefined,
      onRunUpdated: () => undefined,
    })

    // Hold parent journal commit open, switch session branch (invalidating work ticket), then release commit.
    await commitEntered.promise
    ticketCurrent = false
    releaseCommit.resolve()

    const finalRun = await runPromise
    expect(remoteSends).toBe(0)
    expect(finalRun.status).toBe('paused_failed')
  })

  it('blocks forEach unit, mediaUpload blob, and printLabel sends with 0 remote calls when lease signal aborts during parent journal commit', async () => {
    const cases: {
      readonly name: string
      readonly step: TransactionSpec['steps'][number]
    }[] = [
      {
        name: 'forEach',
        step: {
          id: 'fe1',
          kind: 'forEach',
          label: 'Post Lines',
          binding: 'postStep',
          rowsPath: 'items',
          itemKeyFields: ['code'],
          inputs: { code: { $item: 'code' } },
        },
      },
      {
        name: 'mediaUpload',
        step: {
          id: 'mu1',
          kind: 'mediaUpload',
          label: 'Upload Photos',
          structure: 'ABGT',
          keyInputs: ['6001'],
          filesStateKey: 'photos',
        },
      },
      {
        name: 'printLabel',
        step: {
          id: 'pl1',
          kind: 'printLabel',
          label: 'Print Pallet',
          zplTemplate: '^XA^FDTest^FS^XZ',
        },
      },
    ]

    for (const testCase of cases) {
      const leaseController = new AbortController()
      const locks = createAbortableLockManager(leaseController)
      const baseEnv = createMemoryStackRuntimeEnv(`r64a-${testCase.name}`, { effectMode: 'live' })
      const baseStorage = baseEnv.storage()!
      let claimed = false
      let abortedOnClaimCommit = false
      const gatedStorage: StackStorage = {
        async getItem(key) {
          // Abort the Ignition lease signal right as the post-claim projection reads tx-run!
          if (claimed && !abortedOnClaimCommit && key.includes('tx-run')) {
            abortedOnClaimCommit = true
            leaseController.abort(new Error(`Lease lost during ${testCase.name} commit`))
          }
          return baseStorage.getItem(key)
        },
        removeItem: (key) => baseStorage.removeItem(key),
        ...(baseStorage.keys ? { keys: () => baseStorage.keys!() } : {}),
        async setItem(key, value) {
          await baseStorage.setItem(key, value)
          if (
            value.includes('"attemptId":"txu-') ||
            value.includes('"attemptId":"txb-') ||
            value.includes('"attemptId":"txp-')
          ) {
            claimed = true
          }
        },
      }
      let remoteSends = 0
      const env: StackRuntimeEnv = {
        ...baseEnv,
        locks: () => locks,
        storage: () => gatedStorage,
        labelPrinter: {
          printZpl: async () => {
            remoteSends += 1
            return { acknowledged: false }
          },
        },
      }
      const spec = buildTxSpec([testCase.step])
      const tx = spec.transactions!['tx1']!
      const blobStore = createMemoryBlobStore(env.now)
      const blobRefs =
        testCase.name === 'mediaUpload'
          ? [
              {
                stepId: 'mu1',
                attachmentIndex: 0,
                blobId: await blobStore.put({
                  fileName: 'dock.jpg',
                  mimeType: 'image/jpeg',
                  bytes: new Uint8Array([1, 2, 3]),
                }),
                fileName: 'dock.jpg',
                mimeType: 'image/jpeg',
                uploaded: false,
              },
            ]
          : []
      const e1 = {
        user: { userId: 'OP1', environment: 'JDV920' },
        client: {
          invoke: async () => {
            remoteSends += 1
            return { jde__status: 'SUCCESS' }
          },
          callAISService: async () => {
            remoteSends += 1
            return { sequence: 1, fileUploaded: true }
          },
        },
      }

      const plan = buildPersistedRunPlan({
        runId: `run-lease-${testCase.name}`,
        spec,
        branchPlant: 'M30',
        executionEnvelope: buildTransactionExecutionEnvelope({
          spec,
          enterpriseOne: e1,
          branchPlant: 'M30',
          transactionId: 'tx1',
          transaction: tx,
        }),
        transactionId: 'tx1',
        transaction: tx,
        evalContext: { state: spec.initialState, user: e1.user },
        blobRefs,
        initialStatus: 'running',
        now: env.now(),
      })
      const { run: initialRun } = await createRunPlanAsync(plan, baseEnv)

      const finalRun = await executeJournalRun(initialRun, {
        spec,
        transaction: tx,
        plan,
        e1,
        env,
        blobStore,
        beforeStepSend: () => true,
        getEvalContext: (stepOutputs) => ({
          state: spec.initialState,
          user: e1.user,
          steps: stepOutputs,
        }),
        invokeQueryStep: (b, inputs, preparedPayload) =>
          invokeQuery(e1, b, inputs, { preparedPayload: preparedPayload as never }),
        invokeMutationStep: (b, attempt) => invokeMutation(e1, b, attempt),
        onApplyTargetState: () => undefined,
        onRunUpdated: () => undefined,
      })

      expect(abortedOnClaimCommit, `${testCase.name} must trigger post-claim commit abort`).toBe(
        true,
      )
      expect(remoteSends, `${testCase.name} must send 0 remote calls after lease abort`).toBe(0)
      expect(finalRun.status, `${testCase.name} steps=${JSON.stringify(finalRun.steps)}`).toBe(
        'paused_failed',
      )
    }
  })

  it('blocks offline queue flush and StackSession guarded UBE/MO writes when lease aborts before transport', async () => {
    // 1. Offline queue flush: lease aborts during verifyAndMarkEntryPending -> 0 remote sends.
    const leaseController = new AbortController()
    const locks = createAbortableLockManager(leaseController)
    const baseEnv = createMemoryStackRuntimeEnv('r64a-offline', { effectMode: 'live' })
    const baseStorage = baseEnv.storage()!
    let offlineAborted = false
    const env: StackRuntimeEnv = {
      ...baseEnv,
      locks: () => locks,
      storage: () => ({
        getItem: (k) => baseStorage.getItem(k),
        removeItem: (k) => baseStorage.removeItem(k),
        ...(baseStorage.keys ? { keys: () => baseStorage.keys!() } : {}),
        async setItem(k, v) {
          if (!offlineAborted && k.includes('offline-item') && v.includes('"status":"pending"')) {
            offlineAborted = true
            // Trigger lease loss during verifyAndMarkEntryPending write (right before execute).
            leaseController.abort(new Error('Lease expired during offline sync'))
          }
          await baseStorage.setItem(k, v)
        },
      }),
    }

    await enqueueOfflineMutationAsync(
      {
        id: 'off-1',
        specId: 's-off',
        branchPlant: 'M30',
        bindingKey: 'post',
        orchestration: 'ORCH_POST',
        label: 'Post',
        inputsSummary: 'x=1',
        resolvedInputs: { x: 1 },
        payload: { x: 1 },
        createdAt: env.now(),
      },
      env,
    )

    let offlineSends = 0
    const syncRes = await flushOfflineQueueAsync(
      { stackId: 's-off', branchPlant: 'M30' },
      env,
      async () => {
        offlineSends += 1
        return { status: 'success', message: 'OK' }
      },
    )
    expect(offlineAborted).toBe(true)
    expect(offlineSends).toBe(0)
    expect(syncRes.synced).toBe(0)

    // 2. StackSession guarded UBE submit when lease aborts immediately upon claim -> 0 remote sends.
    const ubeController = new AbortController()
    ubeController.abort(new Error('Lease already lapsed'))
    const ubeLocks = createAbortableLockManager(ubeController)
    const ubeEnv: StackRuntimeEnv = {
      ...createMemoryStackRuntimeEnv('r64a-ube', { effectMode: 'live' }),
      locks: () => ubeLocks,
    }
    let ubeSends = 0
    const session = new StackSession(() => undefined, ubeEnv)
    session.sync(buildTxSpec([]), {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: async () => ({}),
        callAISService: async () => {
          ubeSends += 1
          return { jobNumber: '9001' }
        },
      },
    })

    const submitted = await session.runUbeReport({
      reportName: 'R014021',
      reportVersion: 'XJDE0001',
    })
    expect(submitted).toBeUndefined()
    expect(ubeSends).toBe(0)
    session.dispose()
  })
})
