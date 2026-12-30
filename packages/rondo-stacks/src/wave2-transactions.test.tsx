// @vitest-environment happy-dom

import { createRoot } from 'remix/component'
import { describe, expect, it, vi } from 'vite-plus/test'

import { MEDIA_OBJECT_UPLOAD_SERVICE, type EnterpriseOne } from '@tamesystems/rondo-host'

import { journalRunTokenOf } from './session-transactions.ts'
import {
  createStackMutationJournalStore,
  lintStackSpec,
  parseStackSpec,
  StackRenderer,
  StackSession,
  transactionStepScopeKey,
  type StackRuntimeEnv,
  type StackSpec,
} from './index.ts'
import { buildTransactionExecutionEnvelope } from './execution-envelope.ts'
import { buildPersistedRunPlan } from './run-plan.ts'
import { createRunPlanAsync } from './run-store.ts'
import { createMemoryBlobStore } from './testing.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

async function flushUi(ms = 30): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

function createDurableTestEnv(): {
  readonly env: StackRuntimeEnv
  readonly blobStore: ReturnType<typeof createMemoryBlobStore>
} {
  const storageMap = new Map<string, string>()
  let nowVal = 1_700_000_000_000
  const blobStore = createMemoryBlobStore(() => (nowVal += 5))
  const env: StackRuntimeEnv = {
    effectMode: 'live',
    ownerId: 'wave2-test',
    now: () => (nowVal += 50),
    locks: () => undefined,
    storage: () => ({
      getItem: (key) => storageMap.get(key) ?? null,
      setItem: (key, val) => {
        storageMap.set(key, val)
      },
      removeItem: (key) => {
        storageMap.delete(key)
      },
    }),
    blobStore: () => blobStore,
    mutationDurability: 'accept-best-effort',
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h),
  }
  return { env, blobStore }
}

describe('Phase 20 Wave 2 — Durable client Sagas, $step.* chaining, and offline binary photo outbox', () => {
  it('queues offline WO + 2 defect photos, resolves $step.createWo.workOrderNumber on sync, and cleans up blobs', async () => {
    const { env, blobStore } = createDurableTestEnv()
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'cam-offline-saga', title: 'CAM Offline Inspection' },
      orchestrations: {
        createWo: {
          name: 'ORCH_CREATE_CAM_WO',
          label: 'Create WO',
          mode: 'mutation',
          inputFormat: 'inputs',
          resultPath: 'workOrderNumber',
          confirmMessage: 'Create WO?',
        },
      },
      transactions: {
        logInspection: {
          label: 'Log Inspection + Photos',
          offlineQueueable: true,
          confirmMessage: 'Log WO and upload photos?',
          steps: [
            {
              id: 'createWo',
              label: 'Create Equipment WO',
              kind: 'orchestration',
              binding: 'createWo',
              targetStateKey: 'createdWoNumber',
              inputs: { AssetNumber: { $state: 'assetNumber' } },
            },
            {
              id: 'attachPhotos',
              label: 'Upload Defect Photos',
              kind: 'mediaUpload',
              structure: 'GT4801',
              keyInputs: [{ $step: 'createWo.workOrderNumber' }],
              filesStateKey: 'defectPhotos',
            },
          ],
        },
      },
      initialState: {
        assetNumber: '0010482',
        createdWoNumber: '',
        defectPhotos: [
          {
            fileName: 'belt_crack.jpg',
            mimeType: 'image/jpeg',
            bytes: new Uint8Array([0xff, 0xd8, 0xff, 0x01]),
          },
          {
            fileName: 'bearing_leak.jpg',
            mimeType: 'image/jpeg',
            bytes: new Uint8Array([0xff, 0xd8, 0xff, 0x02]),
          },
        ],
      },
      initialCard: 'inspect',
      cards: [{ id: 'inspect', title: 'Inspect', blocks: [] }],
    }

    expect(parseStackSpec(spec).ok).toBe(true)
    expect(lintStackSpec(spec)).toEqual([])

    const uploadedFiles: { readonly moKey: unknown; readonly fileName: string }[] = []
    const e1: EnterpriseOne = {
      user: { userId: 'MECH_1', environment: 'JDV920' },
      client: {
        async invoke(orch) {
          if (orch === 'ORCH_CREATE_CAM_WO') {
            return { jde__status: 'SUCCESS', workOrderNumber: '910488' }
          }
          return {}
        },
        async callAISService(service, payload, opts) {
          if (service === MEDIA_OBJECT_UPLOAD_SERVICE) {
            const p = payload as { readonly moKey: readonly string[] }
            uploadedFiles.push({
              moKey: p.moKey,
              fileName: opts?.files?.[0]?.fileName ?? '',
            })
            return { sequence: uploadedFiles.length }
          }
          return {}
        },
      },
    }

    // Queue offline while in quarry pit (confirmMessage requires explicit WYSIWYS confirmation)
    const session1 = new StackSession(() => {}, env)
    session1.sync(spec, e1)
    const beforeConfirm = await session1.runTransaction('logInspection', {
      forceOfflineQueue: true,
    })
    expect(beforeConfirm).toBeUndefined()
    expect(session1.snapshot.pendingConfirm).toBeDefined()
    session1.snapshot.pendingConfirm?.onConfirm()
    await vi.waitFor(() => {
      expect(session1.snapshot.journalRuns).toHaveLength(1)
    })
    const queued = session1.snapshot.journalRuns[0]
    expect(queued?.status).toBe('queued')
    expect(queued?.blobRefs).toHaveLength(2)
    expect(uploadedFiles).toHaveLength(0)
    const firstBlobId = queued!.blobRefs[0]!.blobId
    expect(await blobStore.get(firstBlobId)).toBeDefined()

    // App restarts / reconnects later — hydrate queued run & sync FIFO
    const session2 = new StackSession(() => {}, env)
    session2.sync(spec, e1)
    session2.startCurrentCard()
    await flushUi()
    expect(session2.snapshot.journalRuns).toHaveLength(1)
    expect(session2.snapshot.journalRuns[0]?.status).toBe('queued')

    const synced = await session2.syncQueuedTransactions()
    expect(synced).toHaveLength(1)
    // Step 1 (createWo) completed under its accepted commitment and produced WO 910488;
    // Step 2 (attachPhotos) pauses before dispatch so the operator confirms the resolved WO key!
    expect(synced[0]?.status).toBe('paused_failed')
    expect(session2.snapshot.state['createdWoNumber']).toBe('910488')
    expect(uploadedFiles).toHaveLength(0)

    const beforeStep2Confirm = await session2.resumeJournalRun(synced[0]!.runId)
    expect(beforeStep2Confirm).toBeUndefined()
    expect(session2.snapshot.pendingConfirm).toBeDefined()
    expect(session2.snapshot.pendingConfirm?.facts?.some((f) => f.value.includes('910488'))).toBe(
      true,
    )
    session2.snapshot.pendingConfirm?.onConfirm()
    await vi.waitFor(() => {
      expect(session2.snapshot.journalRuns).toHaveLength(0)
    })

    // Both photos uploaded using deferred `$step.createWo.workOrderNumber` key ['910488']!
    expect(uploadedFiles).toEqual([
      { moKey: ['910488'], fileName: 'belt_crack.jpg' },
      { moKey: ['910488'], fileName: 'bearing_leak.jpg' },
    ])
    // Blobs removed cleanly after confirmed upload
    expect(await blobStore.get(firstBlobId)).toBeUndefined()
    expect(session2.snapshot.journalRuns).toHaveLength(0)
  })

  it('pauses Customer Onboarding at Step 2 on validation failure and resumes in UI without duplicating AN8 Step 1', async () => {
    const { env } = createDurableTestEnv()
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'onboard-saga', title: 'Customer Onboarding' },
      orchestrations: {
        createAb: {
          name: 'ORCH_P01012',
          label: 'Create Address Book',
          mode: 'mutation',
          inputFormat: 'inputs',
          resultPath: 'addressNumber',
          confirmMessage: 'Create AB?',
        },
        setupCredit: {
          name: 'ORCH_P03013',
          label: 'Setup Credit',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmMessage: 'Setup Credit?',
        },
      },
      transactions: {
        onboard: {
          label: 'Onboard Customer',
          confirmMessage: 'Create Address Book and Credit Master?',
          steps: [
            {
              id: 'ab',
              label: 'Create Address Book',
              kind: 'orchestration',
              binding: 'createAb',
              targetStateKey: 'an8',
              inputs: { AlphaName: { $state: 'alphaName' } },
            },
            {
              id: 'credit',
              label: 'Setup Credit',
              kind: 'orchestration',
              binding: 'setupCredit',
              inputs: {
                AddressNumber: { $step: 'ab.addressNumber' },
                CreditLimit: { $state: 'creditLimit' },
              },
            },
          ],
        },
      },
      initialState: { alphaName: 'Northwind Supply Co.', creditLimit: -10, an8: '' },
      initialCard: 'review',
      cards: [
        {
          id: 'review',
          title: 'Review',
          blocks: [
            {
              kind: 'actions',
              id: 'act-1',
              buttons: [
                {
                  id: 'b-go',
                  label: 'Onboard Now',
                  variant: 'primary',
                  actions: [{ type: 'runTransaction', transactionId: 'onboard', confirm: true }],
                },
              ],
            },
          ],
        },
      ],
    }

    let abCalls = 0
    let creditCalls = 0
    let seenCreditAn8 = ''
    let shouldFailCredit = true

    const e1: EnterpriseOne = {
      user: { userId: 'STEWARD', environment: 'JDV920' },
      client: {
        async invoke(orch, payload) {
          if (orch === 'ORCH_P01012') {
            abCalls += 1
            return { jde__status: 'SUCCESS', addressNumber: '0088412' }
          }
          creditCalls += 1
          const inputs = (payload as { inputs: { name: string; value: string }[] }).inputs
          seenCreditAn8 = inputs.find((i) => i.name === 'AddressNumber')?.value ?? ''
          if (shouldFailCredit) {
            return { status: 'ERROR', message: 'Credit limit exceeds policy threshold.' }
          }
          return { jde__status: 'SUCCESS', jde__simpleMessage: 'Credit saved.' }
        },
      },
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(<StackRenderer effectMode="live" spec={spec} enterpriseOne={e1} runtimeEnv={env} />)
    await flushUi()

    // Click "Onboard Now" and confirm modal
    const startBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Onboard Now'),
    )
    startBtn!.click()
    await flushUi()
    const confirmBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Onboard Customer'),
    )
    confirmBtn!.click()
    await flushUi(40)

    // Step 1 (Create Address Book) completed under its accepted commitment; Step 2 pauses before
    // dispatch until the operator confirms the newly resolved AddressNumber ("0088412").
    expect(abCalls).toBe(1)
    expect(creditCalls).toBe(0)
    expect(host.textContent).toContain('Resume from Step 2')

    const resumeToConfirmBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Resume from Step 2'),
    )
    resumeToConfirmBtn!.click()
    await flushUi()
    expect(host.textContent).toContain('0088412')
    const confirmStep2Btn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Onboard Customer'),
    )
    confirmStep2Btn!.click()
    await flushUi(40)

    expect(abCalls).toBe(1)
    expect(creditCalls).toBe(1)
    expect(host.textContent).toContain('Resume from Step 2')

    const summary = host.querySelector('[data-journal-run]')?.textContent
    expect(summary).toContain('Step 1 (Create Address Book): Completed')
    expect(summary).toContain('Step 2 (Setup Credit): Failed')

    // Fix policy error and click "Resume from Step 2" (Step 2's commitment is now already accepted!)
    shouldFailCredit = false
    const resumeBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Resume from Step 2'),
    )
    expect(resumeBtn).toBeDefined()
    resumeBtn!.click()
    await flushUi(40)

    // Step 1 was NOT re-executed; Step 2 received preserved AN8 "0088412" and succeeded!
    expect(abCalls).toBe(1)
    expect(creditCalls).toBe(2)
    expect(seenCreditAn8).toBe('0088412')
    expect(host.textContent).not.toContain('Resume from Step 2')

    root.dispose()
    host.remove()
  })

  it('recovers an interrupted mid-flight dispatched step as paused_unconfirmed on reload without auto-replay', async () => {
    const { env } = createDurableTestEnv()
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'crash-safe-saga', title: 'Crash Safe Saga' },
      orchestrations: {
        s1: {
          name: 'ORCH_S1',
          label: 'Step 1',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmMessage: 'Ok?',
        },
        s2: {
          name: 'ORCH_S2',
          label: 'Step 2',
          mode: 'mutation',
          inputFormat: 'inputs',
          confirmMessage: 'Ok?',
        },
      },
      transactions: {
        tx1: {
          label: 'Two-Step Write',
          confirmMessage: 'Proceed?',
          steps: [
            { id: 's1', label: 'Step 1', kind: 'orchestration', binding: 's1', inputs: {} },
            { id: 's2', label: 'Step 2', kind: 'orchestration', binding: 's2', inputs: {} },
          ],
        },
      },
      initialState: {},
      initialCard: 'home',
      cards: [{ id: 'home', title: 'Home', blocks: [] }],
    }

    const invoked: string[] = []
    const e1: EnterpriseOne = {
      user: { userId: 'OPS', environment: 'JDV920' },
      client: {
        async invoke(orch) {
          invoked.push(orch)
          return { jde__status: 'SUCCESS' }
        },
      },
    }

    // Seed a run whose Step 1 was `dispatched` right before browser crash
    const crashedPlan = buildPersistedRunPlan({
      runId: 'run-crashed',
      spec,
      executionEnvelope: buildTransactionExecutionEnvelope({
        spec,
        enterpriseOne: e1,
        transactionId: 'tx1',
        transaction: spec.transactions!['tx1']!,
      }),
      transactionId: 'tx1',
      transaction: spec.transactions!['tx1']!,
      evalContext: { state: spec.initialState, user: e1.user },
      blobRefs: [],
      initialStatus: 'running',
      now: env.now(),
    })
    await createRunPlanAsync(crashedPlan, env)
    await createStackMutationJournalStore(env).claim({
      scopeKey: transactionStepScopeKey(spec.meta.id, 'run-crashed', 's1'),
      attemptId: 'crash-att-1',
      nextRevision: 'rev-crash-1',
      payload: { runId: 'run-crashed', stepId: 's1' },
      stepIndex: 0,
      steps: [],
      nowMs: env.now(),
    })

    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)
    session.startCurrentCard()
    await flushUi()

    // Zero automatic replay on reload; halted safely in paused_unconfirmed
    expect(invoked).toEqual([])
    expect(session.snapshot.journalRuns[0]?.status).toBe('paused_unconfirmed')
    expect(session.snapshot.journalRuns[0]?.steps[0]?.status).toBe('uncertain')

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(<StackRenderer effectMode="live" spec={spec} enterpriseOne={e1} runtimeEnv={env} />)
    await flushUi()
    const summary = host.querySelector('[data-journal-run]')?.textContent
    expect(summary).toContain('Step 1 (Step 1): Unconfirmed')
    expect(summary).toContain('Step 2 (Step 2): Waiting')
    expect(invoked).toEqual([])
    root.dispose()
    host.remove()

    // Operator checks JDE, confirms Step 1 posted, then confirms the WYSIWYS re-review prompt
    // (required after a crash/reload for confirmMessage transactions) to advance cleanly to Step 2.
    await session.resolveUnconfirmedJournalStep('run-crashed', 'confirmed-succeeded', undefined, {
      expectedToken: journalRunTokenOf(session.snapshot.journalRuns[0]!),
    })
    expect(invoked).toEqual([])
    expect(session.snapshot.pendingConfirm).toBeDefined()
    session.snapshot.pendingConfirm?.onConfirm()
    await vi.waitFor(() => {
      expect(invoked).toEqual(['ORCH_S2'])
      expect(session.snapshot.journalRuns).toHaveLength(0)
    })
  })
})
