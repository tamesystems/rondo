import {
  AttemptConflictError,
  attestAttempt,
  createInProcessDispatchOwnership,
  createJournalStore,
  runDurableEffect,
  type CasKv,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { createMemoryCasKv } from '@tamesystems/durable-effects/testing'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import { releaseBlobOwnerBestEffort } from './blob-store.ts'
import { WriterMayBeLiveError, type StackRuntimeEnv } from './bulk-recovery.ts'
import type { EvalContext } from './eval.ts'
import {
  buildSessionExecutionEnvelope,
  buildTransactionExecutionEnvelope,
} from './execution-envelope.ts'
import {
  JournalCorruptionError,
  transactionBlobScopeKey,
  transactionPrintScopeKey,
  transactionStepScopeKey,
  transactionSubUnitScopeKey,
} from './mutation-journal.ts'
import {
  buildPersistedRunPlan,
  runHeadScopeKey,
  runLocalStepScopeKey,
  runOutputRepairScopeKey,
  runPlanScopeKey,
  runUnitManifestScopeKey,
  type PersistedRunPlan,
  type PlanBlobRef,
  type RunPlanUnitManifestItem,
} from './run-plan.ts'
import {
  assertRunHeadRunningAsync,
  attestOrphanRunClaimAsync,
  createRunPlanAsync,
  discardRunPlanAsync,
  finalizeCompletedRunAsync,
  persistNewRunPlanAsync,
  projectLiveRunAsync,
  projectScopeRunsAsync,
  readRunHeadAsync,
  recordLocalStepOutcomeAsync,
  recordOutputRepairAsync,
  recoverProjectedRunsAsync,
  resumeRunHeadAsync,
  stageForEachUnitManifestAsync,
  transitionRunHeadAsync,
} from './run-store.ts'
import { effectScopeKey, type EffectScopeInput } from './scope-key.ts'
import type { StackSpec, TransactionSpec } from './spec.ts'
import { createMemoryBlobStore } from './testing.ts'

function createTrackingCasKv() {
  const inner = createMemoryCasKv()
  const casWritesByKey = new Map<string, number>()
  const casKv: CasKv = {
    get: (key) => inner.get(key),
    list: (prefix) => inner.list(prefix),
    cas: async (key, expectedRevision, nextValue) => {
      const result = await inner.cas(key, expectedRevision, nextValue)
      if (result.status === 'committed') {
        casWritesByKey.set(key, (casWritesByKey.get(key) ?? 0) + 1)
      }
      return result
    },
  }
  return { casKv, inner, casWritesByKey }
}

function makeTransaction(): TransactionSpec {
  return {
    label: 'Receive & Pack Order',
    offlineQueueable: true,
    steps: [
      {
        id: 'checkFresh',
        label: 'Verify Order Freshness',
        kind: 'freshness',
        binding: 'queryOrder',
        inputs: { orderNo: { $state: 'order.number' } },
        stagedRowsPath: 'stagedLines',
        keys: ['lineNo'],
      },
      {
        id: 'createHeader',
        label: 'Create Receipt Header',
        kind: 'orchestration',
        binding: 'postHeader',
        inputs: { orderNo: { $state: 'order.number' } },
      },
      {
        id: 'createPallets',
        label: 'Create Pallet Containers',
        kind: 'forEach',
        rowsPath: 'pallets',
        itemKeyFields: ['tempId'],
        binding: 'postPallet',
        inputs: {
          docNo: { $step: 'createHeader.docNo' },
          palletCode: { $item: 'code' },
        },
        tempIdField: 'tempId',
        serverIdPath: 'palletServerId',
      },
      {
        id: 'uploadPhotos',
        label: 'Attach Dock Photos',
        kind: 'mediaUpload',
        structure: 'GT4312',
        keyInputs: [{ $step: 'createHeader.docNo' }],
        filesStateKey: 'photoUploads',
      },
      {
        id: 'printPalletLabel',
        label: 'Print Pallet Label',
        kind: 'printLabel',
        zplTemplate: '^XA^FO20,20^FD{{step.createHeader.docNo}}^FS^XZ',
      },
    ],
  }
}

function makeSpec(transaction: TransactionSpec): StackSpec {
  return {
    version: 1,
    meta: { id: 'recv-stack', title: 'Receiving' },
    orchestrations: {
      queryOrder: { name: 'ORCH_QRY_ORDER', mode: 'query', inputFormat: 'json' },
      postHeader: {
        name: 'ORCH_POST_HDR',
        mode: 'mutation',
        inputFormat: 'json',
        offlineQueueable: true,
      },
      postPallet: {
        name: 'ORCH_POST_PLT',
        mode: 'mutation',
        inputFormat: 'json',
        offlineQueueable: true,
      },
    },
    transactions: {
      receiveOrder: transaction,
    },
    cards: [],
  } as unknown as StackSpec
}

function createFixture() {
  const { casKv, inner, casWritesByKey } = createTrackingCasKv()
  const store = createJournalStore(casKv, createInProcessDispatchOwnership(), 'strict')
  let clock = 10_000
  const now = () => {
    clock += 10
    return clock
  }
  const blobStore = createMemoryBlobStore(now)
  const env: StackRuntimeEnv = {
    ownerId: 'test-owner',
    now,
    storage: () => undefined,
    locks: () => undefined,
    blobStore: () => blobStore,
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
    effectMode: 'live',
    journalStore: store,
  }
  const e1: EnterpriseOne = {
    user: { userId: '00421', environment: 'JPD920', displayName: 'Ada' },
  } as unknown as EnterpriseOne
  const transaction = makeTransaction()
  const spec = makeSpec(transaction)
  const branchPlant = '00030'
  const scope: EffectScopeInput = { stackId: spec.meta.id, branchPlant }
  const sessionEnv = buildSessionExecutionEnvelope({ spec, enterpriseOne: e1, branchPlant })
  const executionEnvelope = buildTransactionExecutionEnvelope({
    envelope: sessionEnv,
    spec,
    transactionId: 'receiveOrder',
    transaction,
  })
  const evalContext: EvalContext = {
    state: {
      order: { number: 'PO-9001' },
      stagedLines: [{ lineNo: '1', qty: 10 }],
      pallets: [{ tempId: 'TMP-P1', code: 'PLT-1' }],
    },
    user: e1.user,
    roles: ['WHSE_OPS'],
    operatingContext: { branchPlant, entitlements: ['RECEIVING'] },
  }

  async function stageBlobForRun(
    runId: string,
    stepId = 'uploadPhotos',
    attachmentIndex = 0,
    fileName = 'dock.jpg',
  ): Promise<PlanBlobRef> {
    const blobId = await blobStore.put(
      { fileName, mimeType: 'image/jpeg', bytes: new Uint8Array([1, 2, 3, attachmentIndex]) },
      { runId, stepId, attachmentIndex },
    )
    return { stepId, attachmentIndex, blobId, fileName, mimeType: 'image/jpeg' }
  }

  function buildPlan(overrides?: {
    readonly runId?: string
    readonly initialStatus?: 'running' | 'queued'
    readonly blobRefs?: readonly PlanBlobRef[]
    readonly createdAt?: number
  }): PersistedRunPlan {
    return buildPersistedRunPlan({
      runId: overrides?.runId ?? 'run-1',
      spec,
      transactionId: 'receiveOrder',
      transaction,
      executionEnvelope,
      evalContext,
      initialStatus: overrides?.initialStatus ?? 'running',
      blobRefs: overrides?.blobRefs ?? [],
      branchPlant,
      now: overrides?.createdAt ?? 1_000,
    })
  }

  return {
    casKv,
    inner,
    casWritesByKey,
    store,
    blobStore,
    env,
    spec,
    transaction,
    scope,
    branchPlant,
    stageBlobForRun,
    buildPlan,
  }
}

async function seedClaim(options: {
  readonly store: JournalStore
  readonly scopeKey: string
  readonly attemptId: string
  readonly status: 'pending' | 'confirmed' | 'rejected' | 'uncertain'
  readonly output?: unknown
  readonly message?: string
  readonly nowMs: number
}) {
  const { store, scopeKey, attemptId, status, output, message, nowMs } = options
  if (status === 'pending') {
    return store.claim({
      scopeKey,
      attemptId,
      nextRevision: `rev-${attemptId}-1`,
      payload: { seeded: true },
      stepIndex: 0,
      steps: [],
      nowMs,
      maxHandoffMs: 30_000,
      settleGraceMs: 30_000,
    })
  }
  const result = await runDurableEffect({
    store,
    scopeKey,
    attemptId,
    payload: { seeded: true },
    terminal: 'retain',
    clock: () => nowMs,
    dispatch: async () => {
      if (status === 'confirmed') {
        return { outcome: 'confirmed' as const, output, message }
      }
      if (status === 'rejected') {
        return { outcome: 'rejected' as const, dispatch: 'sent' as const, message }
      }
      return { outcome: 'uncertain' as const, message }
    },
  })
  return result.record
}

const SAMPLE_UNITS: readonly RunPlanUnitManifestItem[] = [
  {
    unitKey: 'createPallets::TMP-P1',
    tempId: 'TMP-P1',
    resolvedInputs: { code: 'PLT-1' },
    mappedPayload: { code: 'PLT-1' },
  },
]

describe('run-store: single-authority plan/claim transaction store facade', () => {
  describe('AT1: write-once plan persistence and pure live/reload projection with zero plan overwrites', () => {
    it('projects step progress, outputs, idMap, and outputRepairKind strictly from claims and sub-records with zero overwrites of the plan key', async () => {
      const fx = createFixture()
      const blobRef = await fx.stageBlobForRun('run-1')
      const plan = fx.buildPlan({ runId: 'run-1', initialStatus: 'queued', blobRefs: [blobRef] })
      const planKey = `d/${runPlanScopeKey(fx.scope, plan.runId)}`

      const created = await createRunPlanAsync(plan, fx.env)
      expect(created.run.status).toBe('queued')
      expect(created.run.currentStepIndex).toBe(0)
      expect(created.activeRuns).toHaveLength(1)
      expect(fx.casWritesByKey.get(planKey)).toBe(1)

      // createRunPlanAsync & persistNewRunPlanAsync are strictly write-once without overwriting
      await expect(createRunPlanAsync(plan, fx.env)).rejects.toBeInstanceOf(AttemptConflictError)
      await expect(persistNewRunPlanAsync(plan, fx.env)).rejects.toBeInstanceOf(
        AttemptConflictError,
      )
      expect(fx.casWritesByKey.get(planKey)).toBe(1)

      // CAS head resume + local freshness step + unit manifest + claims settle without touching plan key
      const started = await resumeRunHeadAsync(fx.scope, plan.runId, fx.env)
      expect(started.run.status).toBe('running')

      const afterFresh = await recordLocalStepOutcomeAsync(
        fx.scope,
        plan.runId,
        'checkFresh',
        { status: 'confirmed', output: { fresh: true, verified: 1 }, message: 'Fresh' },
        fx.env,
      )
      expect(afterFresh.run.currentStepIndex).toBe(1)
      expect(afterFresh.run.stepOutputs['checkFresh']).toEqual({ fresh: true, verified: 1 })

      await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, plan.runId, 'createHeader'),
        attemptId: 'att-hdr',
        status: 'confirmed',
        output: { reply: { docNo: 'DOC-42' }, extracted: { docNo: 'DOC-42' } },
        nowMs: 1_100,
      })

      const staged = await stageForEachUnitManifestAsync(
        fx.scope,
        plan.runId,
        'createPallets',
        SAMPLE_UNITS,
        fx.env,
      )
      expect(staged.run.currentStepIndex).toBe(2)
      expect(staged.run.steps[2]?.subUnits).toHaveLength(1)

      // Staging unit manifest a second time is rejected write-once
      await expect(
        stageForEachUnitManifestAsync(fx.scope, plan.runId, 'createPallets', SAMPLE_UNITS, fx.env),
      ).rejects.toBeInstanceOf(AttemptConflictError)

      await seedClaim({
        store: fx.store,
        scopeKey: transactionSubUnitScopeKey(
          fx.scope,
          plan.runId,
          'createPallets',
          'createPallets::TMP-P1',
        ),
        attemptId: 'att-plt',
        status: 'confirmed',
        output: { serverId: 'LPN-100', requiresServerId: true },
        nowMs: 1_200,
      })

      await seedClaim({
        store: fx.store,
        scopeKey: transactionBlobScopeKey(
          fx.scope,
          plan.runId,
          'uploadPhotos',
          blobRef.attachmentIndex,
          blobRef.blobId,
        ),
        attemptId: 'att-blob',
        status: 'confirmed',
        nowMs: 1_300,
      })

      await seedClaim({
        store: fx.store,
        scopeKey: transactionPrintScopeKey(fx.scope, plan.runId, 'printPalletLabel'),
        attemptId: 'att-print',
        status: 'pending',
        nowMs: 1_400,
      })

      // Live projection keeps in-flight print pending; reload projection demotes it to uncertain
      const live = await projectLiveRunAsync(fx.scope, plan.runId, fx.env)
      expect(live).toBeDefined()
      const liveRun = live!.run
      expect(liveRun.status).toBe('running')
      expect(liveRun.currentStepIndex).toBe(4)
      expect(liveRun.stepOutputs['createHeader']).toEqual({
        docNo: 'DOC-42',
        value: { docNo: 'DOC-42' },
      })
      expect(liveRun.stepOutputs['createPallets']).toEqual({
        units: [
          {
            unitKey: 'createPallets::TMP-P1',
            tempId: 'TMP-P1',
            serverId: 'LPN-100',
            status: 'confirmed',
          },
        ],
        idMap: { 'TMP-P1': 'LPN-100' },
      })
      expect(liveRun.blobRefs[0]!.uploaded).toBe(true)
      expect(liveRun.steps[4]!.status).toBe('pending')

      const reloaded = await projectScopeRunsAsync(fx.scope, fx.env, 'reload')
      expect(reloaded.runs).toHaveLength(1)
      const reloadRun = reloaded.runs[0]!
      expect(reloadRun.status).toBe('paused_unconfirmed')
      expect(reloadRun.currentStepIndex).toBe(4)
      expect(reloadRun.steps[4]!.status).toBe('uncertain')
      expect(reloadRun.steps[4]!.attemptId).toBe('att-print')
      expect(reloaded.plans[plan.runId]!.planHash).toBe(plan.planHash)

      // Plan key was written ONCE at creation and NEVER overwritten through all step transitions
      expect(fx.casWritesByKey.get(planKey)).toBe(1)

      // Missing run projects as undefined
      expect(await projectLiveRunAsync(fx.scope, 'run-missing', fx.env)).toBeUndefined()
    })

    it('persistNewRunPlanAsync commits plan and initial head once, rejects duplicates, and resolves cleanly before any post-write scope read', async () => {
      const fx = createFixture()
      const plan = fx.buildPlan({ runId: 'run-persist-once' })
      const planKey = `d/${runPlanScopeKey(fx.scope, plan.runId)}`

      const first = await persistNewRunPlanAsync(plan, fx.env)
      expect(first.committed).toBe(true)
      expect(first.plan.runId).toBe('run-persist-once')
      expect(first.head.state).toBe('running')
      expect(first.head.epoch).toBe(1)
      expect(fx.casWritesByKey.get(planKey)).toBe(1)

      // Duplicate call for the same runId fails with AttemptConflictError without overwriting
      await expect(persistNewRunPlanAsync(plan, fx.env)).rejects.toBeInstanceOf(
        AttemptConflictError,
      )
      expect(fx.casWritesByKey.get(planKey)).toBe(1)

      // Concurrent persistNewRunPlanAsync calls on a new runId commit strictly once
      const racePlan = fx.buildPlan({ runId: 'run-race' })
      const raceKey = `d/${runPlanScopeKey(fx.scope, racePlan.runId)}`
      const settled = await Promise.allSettled([
        persistNewRunPlanAsync(racePlan, fx.env),
        persistNewRunPlanAsync(racePlan, fx.env),
      ])
      expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      expect(settled.filter((r) => r.status === 'rejected')).toHaveLength(1)
      expect(fx.casWritesByKey.get(raceKey)).toBe(1)

      // Blank stackId scope returns undefined and invalid step mutations fail closed
      expect(await projectLiveRunAsync('', 'run-persist-once', fx.env)).toBeUndefined()
      await expect(
        stageForEachUnitManifestAsync(fx.scope, plan.runId, 'createHeader', SAMPLE_UNITS, fx.env),
      ).rejects.toBeInstanceOf(AttemptConflictError)
      await expect(
        recordLocalStepOutcomeAsync(
          fx.scope,
          plan.runId,
          'noSuchStep',
          { status: 'rejected', message: 'Nope' },
          fx.env,
        ),
      ).rejects.toBeInstanceOf(AttemptConflictError)
    })
  })

  describe('AT2: token-verified output repair for forEach units and orchestration steps', () => {
    it('rejects mismatched attemptId, revision, scopeKey, or empty values without persisting, and projects repaired serverId/stepOutput on exact token', async () => {
      const fx = createFixture()
      const plan = fx.buildPlan({ runId: 'run-repair' })
      await createRunPlanAsync(plan, fx.env)
      await recordLocalStepOutcomeAsync(
        fx.scope,
        plan.runId,
        'checkFresh',
        { status: 'confirmed', output: { fresh: true } },
        fx.env,
      )

      const hdrClaim = await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, plan.runId, 'createHeader'),
        attemptId: 'att-hdr-1',
        status: 'confirmed',
        output: undefined,
        nowMs: 1_100,
      })

      await stageForEachUnitManifestAsync(
        fx.scope,
        plan.runId,
        'createPallets',
        SAMPLE_UNITS,
        fx.env,
      )
      const pltClaim = await seedClaim({
        store: fx.store,
        scopeKey: transactionSubUnitScopeKey(
          fx.scope,
          plan.runId,
          'createPallets',
          'createPallets::TMP-P1',
        ),
        attemptId: 'att-plt-1',
        status: 'confirmed',
        output: { requiresServerId: true },
        nowMs: 1_200,
      })

      // Before repair, both steps surface exact outputRepairKind
      const before = (await projectLiveRunAsync(fx.scope, plan.runId, fx.env))!.run
      expect(before.status).toBe('paused_unconfirmed')
      expect(before.steps[1]!.outputRepairKind).toBe('missing-step-output')
      expect(before.steps[2]!.outputRepairKind).toBe('missing-server-id')

      const hdrRepairKey = runOutputRepairScopeKey(fx.scope, plan.runId, 'createHeader')
      const pltRepairKey = runOutputRepairScopeKey(
        fx.scope,
        plan.runId,
        'createPallets',
        'createPallets::TMP-P1',
      )

      // Mismatched attemptId / revision / scopeKey / missing value all throw AttemptConflictError and persist nothing
      await expect(
        recordOutputRepairAsync({
          scope: fx.scope,
          runId: plan.runId,
          kind: 'missing-step-output',
          stepId: 'createHeader',
          token: {
            scopeKey: hdrClaim.scopeKey,
            attemptId: 'wrong-attempt',
            revision: hdrClaim.revision,
          },
          repairedOutput: { docNo: 'DOC-99' },
          env: fx.env,
        }),
      ).rejects.toBeInstanceOf(AttemptConflictError)

      await expect(
        recordOutputRepairAsync({
          scope: fx.scope,
          runId: plan.runId,
          kind: 'missing-step-output',
          stepId: 'createHeader',
          token: {
            scopeKey: hdrClaim.scopeKey,
            attemptId: hdrClaim.attemptId,
            revision: 'wrong-revision',
          },
          repairedOutput: { docNo: 'DOC-99' },
          env: fx.env,
        }),
      ).rejects.toBeInstanceOf(AttemptConflictError)

      await expect(
        recordOutputRepairAsync({
          scope: fx.scope,
          runId: plan.runId,
          kind: 'missing-server-id',
          stepId: 'createPallets',
          unitKey: 'createPallets::TMP-P1',
          token: {
            scopeKey: hdrClaim.scopeKey,
            attemptId: hdrClaim.attemptId,
            revision: hdrClaim.revision,
          },
          repairedServerId: 'LPN-777',
          env: fx.env,
        }),
      ).rejects.toBeInstanceOf(AttemptConflictError)

      await expect(
        recordOutputRepairAsync({
          scope: fx.scope,
          runId: plan.runId,
          kind: 'missing-server-id',
          stepId: 'createPallets',
          unitKey: 'createPallets::TMP-P1',
          token: {
            scopeKey: pltClaim.scopeKey,
            attemptId: pltClaim.attemptId,
            revision: pltClaim.revision,
          },
          repairedServerId: '   ',
          env: fx.env,
        }),
      ).rejects.toBeInstanceOf(AttemptConflictError)

      expect(await fx.store.data.getData(hdrRepairKey)).toBeNull()
      expect(await fx.store.data.getData(pltRepairKey)).toBeNull()

      // Valid exact-token repairs persist write-once and project both step & unit as confirmed
      const afterHdr = await recordOutputRepairAsync({
        scope: fx.scope,
        runId: plan.runId,
        kind: 'missing-step-output',
        stepId: 'createHeader',
        token: {
          scopeKey: hdrClaim.scopeKey,
          attemptId: hdrClaim.attemptId,
          revision: hdrClaim.revision,
        },
        repairedOutput: { docNo: 'DOC-99' },
        env: fx.env,
      })
      expect(afterHdr.run.steps[1]!.status).toBe('confirmed')
      expect(afterHdr.run.steps[1]!.outputRepairKind).toBeUndefined()
      expect(afterHdr.run.stepOutputs['createHeader']).toEqual({ docNo: 'DOC-99' })

      const afterPlt = await recordOutputRepairAsync({
        scope: fx.scope,
        runId: plan.runId,
        kind: 'missing-server-id',
        stepId: 'createPallets',
        unitKey: 'createPallets::TMP-P1',
        token: {
          scopeKey: pltClaim.scopeKey,
          attemptId: pltClaim.attemptId,
          revision: pltClaim.revision,
        },
        repairedServerId: ' LPN-777 ',
        env: fx.env,
      })
      expect(afterPlt.run.steps[2]!.status).toBe('confirmed')
      expect(afterPlt.run.steps[2]!.outputRepairKind).toBeUndefined()
      expect(afterPlt.run.steps[2]!.subUnits![0]!.serverId).toBe('LPN-777')
      expect(afterPlt.run.stepOutputs['createPallets']).toEqual({
        units: [
          {
            unitKey: 'createPallets::TMP-P1',
            tempId: 'TMP-P1',
            serverId: 'LPN-777',
            status: 'confirmed',
          },
        ],
        idMap: { 'TMP-P1': 'LPN-777' },
      })

      // Retained confirmed claims remain intact in JournalStore (zero duplicate dispatches) and repair is write-once
      expect((await fx.store.read(hdrClaim.scopeKey))!.status).toBe('confirmed')
      expect((await fx.store.read(pltClaim.scopeKey))!.status).toBe('confirmed')
      await expect(
        recordOutputRepairAsync({
          scope: fx.scope,
          runId: plan.runId,
          kind: 'missing-step-output',
          stepId: 'createHeader',
          token: {
            scopeKey: hdrClaim.scopeKey,
            attemptId: hdrClaim.attemptId,
            revision: hdrClaim.revision,
          },
          repairedOutput: { docNo: 'DOC-TAMPER' },
          env: fx.env,
        }),
      ).rejects.toBeInstanceOf(AttemptConflictError)
    })

    it('refuses output repair when the underlying claim is not confirmed (e.g. uncertain)', async () => {
      const fx = createFixture()
      const plan = fx.buildPlan({ runId: 'run-unc-repair' })
      await createRunPlanAsync(plan, fx.env)
      const uncClaim = await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, plan.runId, 'createHeader'),
        attemptId: 'att-unc',
        status: 'uncertain',
        message: 'Timed out',
        nowMs: 1_100,
      })

      await expect(
        recordOutputRepairAsync({
          scope: fx.scope,
          runId: plan.runId,
          kind: 'missing-step-output',
          stepId: 'createHeader',
          token: {
            scopeKey: uncClaim.scopeKey,
            attemptId: uncClaim.attemptId,
            revision: uncClaim.revision,
          },
          repairedOutput: { docNo: 'DOC-1' },
          env: fx.env,
        }),
      ).rejects.toBeInstanceOf(AttemptConflictError)
    })
  })

  describe('AT3: completed run finalization and reload auto-cleanup preserve sibling active runs', () => {
    async function seedCompletedRun(
      fx: ReturnType<typeof createFixture>,
      runId: string,
      createdAt: number,
    ) {
      const blobRef = await fx.stageBlobForRun(runId)
      const plan = fx.buildPlan({ runId, blobRefs: [blobRef], createdAt })
      await createRunPlanAsync(plan, fx.env)
      await recordLocalStepOutcomeAsync(
        fx.scope,
        runId,
        'checkFresh',
        { status: 'confirmed', output: { fresh: true } },
        fx.env,
      )
      await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, runId, 'createHeader'),
        attemptId: `att-${runId}-hdr`,
        status: 'confirmed',
        output: { docNo: `DOC-${runId}` },
        nowMs: 1_100,
      })
      await stageForEachUnitManifestAsync(fx.scope, runId, 'createPallets', SAMPLE_UNITS, fx.env)
      await seedClaim({
        store: fx.store,
        scopeKey: transactionSubUnitScopeKey(
          fx.scope,
          runId,
          'createPallets',
          'createPallets::TMP-P1',
        ),
        attemptId: `att-${runId}-plt`,
        status: 'confirmed',
        output: { serverId: `LPN-${runId}` },
        nowMs: 1_200,
      })
      await seedClaim({
        store: fx.store,
        scopeKey: transactionBlobScopeKey(fx.scope, runId, 'uploadPhotos', 0, blobRef.blobId),
        attemptId: `att-${runId}-blob`,
        status: 'confirmed',
        nowMs: 1_300,
      })
      await seedClaim({
        store: fx.store,
        scopeKey: transactionPrintScopeKey(fx.scope, runId, 'printPalletLabel'),
        attemptId: `att-${runId}-print`,
        status: 'confirmed',
        output: { printed: true },
        nowMs: 1_400,
      })
      return { plan, blobRef }
    }

    it('finalizeCompletedRunAsync cleans up completed run records, claims, and staged blobs while leaving sibling runs untouched', async () => {
      const fx = createFixture()
      const done = await seedCompletedRun(fx, 'run-1', 1_000)

      // Sibling run ('run-10') with an in-flight step and un-uploaded blob must survive untouched
      const siblingBlob = await fx.stageBlobForRun('run-10', 'uploadPhotos', 0, 'sibling.jpg')
      const siblingPlan = fx.buildPlan({
        runId: 'run-10',
        blobRefs: [siblingBlob],
        createdAt: 2_000,
      })
      await createRunPlanAsync(siblingPlan, fx.env)
      await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, 'run-10', 'createHeader'),
        attemptId: 'att-sib-hdr',
        status: 'uncertain',
        message: 'Waiting for verification',
        nowMs: 2_100,
      })

      // Refuses finalizing an incomplete run
      await expect(finalizeCompletedRunAsync(fx.scope, 'run-10', fx.env)).rejects.toBeInstanceOf(
        AttemptConflictError,
      )

      const finalized = await finalizeCompletedRunAsync(fx.scope, 'run-1', fx.env)
      expect(finalized.run.status).toBe('completed')
      expect(finalized.cleanup).toEqual({
        deletedPlan: true,
        deletedSubRecords: 3,
        releasedClaims: 4,
      })
      expect(finalized.activeRuns).toHaveLength(1)
      expect(finalized.activeRuns[0]?.runId).toBe('run-10')

      // Completed run plan, sub-records, claims, and staged blob are all cleaned up
      expect(await fx.store.data.getData(runPlanScopeKey(fx.scope, 'run-1'))).toBeNull()
      expect(
        await fx.store.data.getData(runLocalStepScopeKey(fx.scope, 'run-1', 'checkFresh')),
      ).toBeNull()
      expect(
        await fx.store.data.getData(runUnitManifestScopeKey(fx.scope, 'run-1', 'createPallets')),
      ).toBeNull()
      expect(
        await fx.store.read(transactionStepScopeKey(fx.scope, 'run-1', 'createHeader')),
      ).toBeNull()
      expect(await fx.blobStore.get(done.blobRef.blobId)).toBeUndefined()

      // Sibling run and its un-uploaded blob remain completely intact
      expect(await fx.store.data.getData(runPlanScopeKey(fx.scope, 'run-10'))).not.toBeNull()
      expect(await fx.blobStore.get(siblingBlob.blobId)).toBeDefined()
    })

    it('recoverProjectedRunsAsync auto-cleans completed runs on reload, releases uploaded blobs on active runs, and preserves un-uploaded blobs', async () => {
      const fx = createFixture()
      const done = await seedCompletedRun(fx, 'run-done', 1_000)

      // Active sibling run has 2 blobs: index 0 already uploaded (confirmed), index 1 still pending
      const activeUploaded = await fx.stageBlobForRun('run-active', 'uploadPhotos', 0, 'done.jpg')
      const activePending = await fx.stageBlobForRun('run-active', 'uploadPhotos', 1, 'pending.jpg')
      const activePlan = fx.buildPlan({
        runId: 'run-active',
        blobRefs: [activeUploaded, activePending],
        createdAt: 2_000,
      })
      await createRunPlanAsync(activePlan, fx.env)
      await seedClaim({
        store: fx.store,
        scopeKey: transactionBlobScopeKey(
          fx.scope,
          'run-active',
          'uploadPhotos',
          0,
          activeUploaded.blobId,
        ),
        attemptId: 'att-act-b0',
        status: 'confirmed',
        nowMs: 2_100,
      })
      await seedClaim({
        store: fx.store,
        scopeKey: transactionBlobScopeKey(
          fx.scope,
          'run-active',
          'uploadPhotos',
          1,
          activePending.blobId,
        ),
        attemptId: 'att-act-b1',
        status: 'pending',
        nowMs: 2_200,
      })

      const recovered = await recoverProjectedRunsAsync(fx.scope, fx.env)
      expect(recovered).toHaveLength(1)
      expect(recovered[0]?.runId).toBe('run-active')
      expect(recovered[0]?.status).toBe('paused_unconfirmed')
      expect(recovered[0]?.blobRefs[0]?.uploaded).toBe(true)
      expect(recovered[0]?.blobRefs[1]?.uploaded).toBe(false)
      expect(recovered[0]?.blobRefs[1]?.status).toBe('uncertain')

      // Completed run cleaned up completely
      expect(await fx.store.data.getData(runPlanScopeKey(fx.scope, 'run-done'))).toBeNull()
      expect(
        await fx.store.read(transactionPrintScopeKey(fx.scope, 'run-done', 'printPalletLabel')),
      ).toBeNull()
      expect(await fx.blobStore.get(done.blobRef.blobId)).toBeUndefined()

      // Active run: uploaded blob released, un-uploaded blob preserved for retry/discard
      expect(await fx.blobStore.get(activeUploaded.blobId)).toBeUndefined()
      expect(await fx.blobStore.get(activePending.blobId)).toBeDefined()
    })

    it('recoverProjectedRunsAsync also auto-cleans crashed-mid-discard runs and releases their staged blobs', async () => {
      const fx = createFixture()
      const blobRef = await fx.stageBlobForRun('run-crashed-discard')
      const plan = fx.buildPlan({
        runId: 'run-crashed-discard',
        blobRefs: [blobRef],
        createdAt: 1_000,
      })
      await createRunPlanAsync(plan, fx.env)
      await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, plan.runId, 'createHeader'),
        attemptId: 'att-cd-1',
        status: 'confirmed',
        output: { docNo: 'DOC-CD' },
        nowMs: 1_100,
      })
      await transitionRunHeadAsync(fx.scope, plan.runId, 'discarding', fx.store, fx.env.now())
      await transitionRunHeadAsync(fx.scope, plan.runId, 'discarded', fx.store, fx.env.now())

      const recovered = await recoverProjectedRunsAsync(fx.scope, fx.env)
      expect(recovered).toEqual([])
      expect(await fx.store.data.getData(runPlanScopeKey(fx.scope, plan.runId))).toBeNull()
      expect(await fx.store.data.getData(runHeadScopeKey(fx.scope, plan.runId))).toBeNull()
      expect(
        await fx.store.read(transactionStepScopeKey(fx.scope, plan.runId, 'createHeader')),
      ).toBeNull()
      expect(await fx.blobStore.get(blobRef.blobId)).toBeUndefined()
    })
  })

  describe('AT4: discardRunPlanAsync blocks on active claims and commits cleanup after attestation', () => {
    it('refuses discard with AttemptConflictError while a blocking claim exists, then commits discard cleanup after attestation and leaves blob release to caller', async () => {
      const fx = createFixture()
      const blobRef = await fx.stageBlobForRun('run-discard')
      const plan = fx.buildPlan({ runId: 'run-discard', blobRefs: [blobRef], createdAt: 1_000 })
      await createRunPlanAsync(plan, fx.env)

      const siblingPlan = fx.buildPlan({
        runId: 'run-keep',
        initialStatus: 'queued',
        createdAt: 2_000,
      })
      await createRunPlanAsync(siblingPlan, fx.env)

      const confirmedClaim = await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, plan.runId, 'createHeader'),
        attemptId: 'att-disc-hdr',
        status: 'confirmed',
        output: { docNo: 'DOC-DISC' },
        nowMs: 1_050,
      })

      await stageForEachUnitManifestAsync(
        fx.scope,
        plan.runId,
        'createPallets',
        SAMPLE_UNITS,
        fx.env,
      )
      const uncClaim = await seedClaim({
        store: fx.store,
        scopeKey: transactionSubUnitScopeKey(
          fx.scope,
          plan.runId,
          'createPallets',
          'createPallets::TMP-P1',
        ),
        attemptId: 'att-disc-unc',
        status: 'uncertain',
        message: 'Dropped connection',
        nowMs: 1_100,
      })

      // Blocking claim prevents discardRunPlanAsync, while Dekker Step 1 fences head in 'discarding'
      await expect(discardRunPlanAsync(fx.scope, plan.runId, fx.env)).rejects.toBeInstanceOf(
        AttemptConflictError,
      )
      await expect(
        assertRunHeadRunningAsync(fx.scope, plan.runId, undefined, fx.store),
      ).rejects.toBeInstanceOf(AttemptConflictError)
      await expect(resumeRunHeadAsync(fx.scope, plan.runId, fx.env)).rejects.toBeInstanceOf(
        AttemptConflictError,
      )

      // Plan and staged blob remain intact on refusal while head is fenced in 'discarding'
      expect(await fx.store.data.getData(runPlanScopeKey(fx.scope, plan.runId))).not.toBeNull()
      const fencedHead = await readRunHeadAsync(fx.scope, plan.runId, fx.store)
      expect(fencedHead && fencedHead !== 'corrupt' ? fencedHead.head.state : '').toBe('discarding')
      expect(await fx.blobStore.get(blobRef.blobId)).toBeDefined()

      // Operator attests the blocking claim as absent (clears the blocking claim)
      const attested = await attestAttempt({
        store: fx.store,
        token: {
          scopeKey: uncClaim.scopeKey,
          attemptId: uncClaim.attemptId,
          revision: uncClaim.revision,
        },
        verdict: 'absent',
        message: 'Verified absent in JD Edwards before discard.',
        clock: fx.env.now,
      })
      expect(attested.verdict).toBe('absent')

      // Discard now commits cleanly, removes plan + sub-records + retained terminal claims, keeps sibling run
      const discarded = await discardRunPlanAsync(fx.scope, plan.runId, fx.env)
      expect(discarded.run.status).toBe('discarded')
      expect(discarded.cleanup.deletedPlan).toBe(true)
      expect(discarded.cleanup.releasedClaims).toBe(1)
      expect(discarded.activeRuns).toHaveLength(1)
      expect(discarded.activeRuns[0]?.runId).toBe('run-keep')

      expect(await fx.store.data.getData(runPlanScopeKey(fx.scope, plan.runId))).toBeNull()
      expect(await fx.store.data.getData(runHeadScopeKey(fx.scope, plan.runId))).toBeNull()
      expect(await fx.store.read(confirmedClaim.scopeKey)).toBeNull()
      expect(await fx.store.read(uncClaim.scopeKey)).toBeNull()

      // Staged blob stays readable until caller releases it strictly AFTER discard commits
      expect(await fx.blobStore.get(blobRef.blobId)).toBeDefined()
      for (const ref of discarded.plan?.blobRefs ?? []) {
        await releaseBlobOwnerBestEffort(fx.blobStore, ref.blobId, {
          runId: plan.runId,
          stepId: ref.stepId,
          attachmentIndex: ref.attachmentIndex,
        })
      }
      expect(await fx.blobStore.get(blobRef.blobId)).toBeUndefined()

      // Calling discardRunPlanAsync a second time succeeds idempotently
      const secondDiscard = await discardRunPlanAsync(fx.scope, plan.runId, fx.env)
      expect(secondDiscard.run.status).toBe('discarded')
      expect(secondDiscard.cleanup).toEqual({
        deletedPlan: false,
        deletedSubRecords: 0,
        releasedClaims: 0,
      })
    })
  })

  describe('AT5: fail-closed JournalCorruptionError on corrupt plans and per-run orphan quarantine', () => {
    it('throws JournalCorruptionError when a persisted plan is corrupt JSON', async () => {
      const fx = createFixture()
      await fx.inner.cas(`d/${runPlanScopeKey(fx.scope, 'run-corrupt')}`, null, '{bad-json')

      await expect(recoverProjectedRunsAsync(fx.scope, fx.env)).rejects.toBeInstanceOf(
        JournalCorruptionError,
      )
      await expect(projectScopeRunsAsync(fx.scope, fx.env, 'reload')).rejects.toBeInstanceOf(
        JournalCorruptionError,
      )
      await expect(projectLiveRunAsync(fx.scope, 'run-corrupt', fx.env)).rejects.toBeInstanceOf(
        JournalCorruptionError,
      )
    })

    it('quarantines orphaned blocking claim per-run as paused_unconfirmed while allowing healthy runs in the same scope', async () => {
      const fx = createFixture()
      await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, 'orphan-run', 'createHeader'),
        attemptId: 'att-orphan',
        status: 'pending',
        nowMs: 2_000,
      })

      const recovered = await recoverProjectedRunsAsync(fx.scope, fx.env)
      expect(recovered).toHaveLength(1)
      expect(recovered[0]?.runId).toBe('orphan-run')
      expect(recovered[0]?.status).toBe('paused_unconfirmed')
      expect(recovered[0]?.steps[0]?.message).toContain('Orphaned')

      const created = await createRunPlanAsync(fx.buildPlan({ runId: 'run-new' }), fx.env)
      expect(created.run.runId).toBe('run-new')
      expect(created.activeRuns.map((r) => r.runId).sort()).toEqual(['orphan-run', 'run-new'])
    })
  })

  describe('A10-1b: Dekker discard fence, idempotent not_found finalization, and separated plan commit vs projection', () => {
    it('AT1: discardRunPlanAsync CAS-transitions head to discarding BEFORE scanning claims, keeps head fenced in discarding, and refuses transition back to running', async () => {
      const fx = createFixture()
      const plan = fx.buildPlan({ runId: 'run-dekker' })
      await createRunPlanAsync(plan, fx.env)
      await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, plan.runId, 'createHeader'),
        attemptId: 'att-dekker',
        status: 'pending',
        nowMs: 1_100,
      })

      const headKey = effectScopeKey('tx-run', fx.scope, plan.runId, 'head')
      const events: string[] = []
      const origPutData = fx.store.data.putData.bind(fx.store.data)
      const origList = fx.store.list.bind(fx.store)
      vi.spyOn(fx.store.data, 'putData').mockImplementation(async (key, value, opts) => {
        if (key === headKey) {
          events.push(
            `put-head:${(value as { state?: string }).state}:ifMatch=${String(opts?.ifMatch)}`,
          )
        }
        return origPutData(key, value, opts)
      })
      vi.spyOn(fx.store, 'list').mockImplementation(async (prefix) => {
        events.push(`list:${prefix}`)
        return origList(prefix)
      })

      await expect(discardRunPlanAsync(fx.scope, plan.runId, fx.env)).rejects.toBeInstanceOf(
        AttemptConflictError,
      )
      expect(events[0]).toMatch(/^put-head:discarding:ifMatch=/)
      expect(events[0]).not.toContain('ifMatch=undefined')
      const headEntry = await readRunHeadAsync(fx.scope, plan.runId, fx.store)
      expect(headEntry && headEntry !== 'corrupt' ? headEntry.head.state : '').toBe('discarding')
      expect(headEntry && headEntry !== 'corrupt' ? headEntry.head.epoch : 0).toBe(2)
      await expect(
        assertRunHeadRunningAsync(fx.scope, plan.runId, undefined, fx.store),
      ).rejects.toBeInstanceOf(AttemptConflictError)
      await expect(
        transitionRunHeadAsync(fx.scope, plan.runId, 'running', fx.store, fx.env.now()),
      ).rejects.toBeInstanceOf(AttemptConflictError)
    })

    it('AT3b: finalizeCompletedRunAsync succeeds idempotently when a concurrent tab already cleaned up a confirmed run (not_found)', async () => {
      const fx = createFixture()
      const plan = fx.buildPlan({ runId: 'run-already-done' })
      await createRunPlanAsync(plan, fx.env)
      await recordLocalStepOutcomeAsync(
        fx.scope,
        plan.runId,
        'checkFresh',
        { status: 'confirmed', output: { fresh: true } },
        fx.env,
      )
      await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, plan.runId, 'createHeader'),
        attemptId: 'att-h',
        status: 'confirmed',
        output: { docNo: 'DOC-1' },
        nowMs: 1_100,
      })
      await stageForEachUnitManifestAsync(
        fx.scope,
        plan.runId,
        'createPallets',
        SAMPLE_UNITS,
        fx.env,
      )
      await seedClaim({
        store: fx.store,
        scopeKey: transactionSubUnitScopeKey(
          fx.scope,
          plan.runId,
          'createPallets',
          'createPallets::TMP-P1',
        ),
        attemptId: 'att-p',
        status: 'confirmed',
        output: { serverId: 'LPN-1' },
        nowMs: 1_200,
      })
      await recordLocalStepOutcomeAsync(
        fx.scope,
        plan.runId,
        'uploadPhotos',
        { status: 'confirmed', output: { uploadedCount: 0, moKey: [] } },
        fx.env,
      )
      await seedClaim({
        store: fx.store,
        scopeKey: transactionPrintScopeKey(fx.scope, plan.runId, 'printPalletLabel'),
        attemptId: 'att-pr',
        status: 'confirmed',
        output: { printed: true },
        nowMs: 1_300,
      })

      const first = await finalizeCompletedRunAsync(fx.scope, plan.runId, fx.env)
      expect(first.run.status).toBe('completed')

      // Concurrent second tab calls finalizeCompletedRunAsync after plan was already deleted -> idempotent success
      const second = await finalizeCompletedRunAsync(fx.scope, plan.runId, fx.env)
      expect(second.run.status).toBe('completed')
      expect(second.cleanup).toEqual({
        deletedPlan: false,
        deletedSubRecords: 0,
        releasedClaims: 0,
      })
    })

    it('AT4: persistNewRunPlanAsync commits plan and initial head (ifMatch: null) BEFORE any post-write scope read and rejects duplicate runId with AttemptConflictError', async () => {
      const fx = createFixture()
      const plan = fx.buildPlan({ runId: 'run-init-head' })
      const origListData = fx.store.data.listData.bind(fx.store.data)
      let listCalls = 0
      vi.spyOn(fx.store.data, 'listData').mockImplementation(async (prefix) => {
        listCalls += 1
        if (listCalls > 1) {
          throw new Error('Transient post-write scope reload failure')
        }
        return origListData(prefix)
      })

      const committed = await persistNewRunPlanAsync(plan, fx.env)
      expect(committed.committed).toBe(true)
      expect(committed.plan.runId).toBe('run-init-head')
      expect(committed.head.state).toBe('running')
      expect(committed.head.epoch).toBe(1)

      // Subsequent scope read throws, proving commit was cleanly separated from post-write projection
      await expect(projectScopeRunsAsync(fx.scope, fx.env, 'live')).rejects.toThrow(
        /post-write scope reload failure/,
      )

      vi.restoreAllMocks()
      const headEntry = await readRunHeadAsync(fx.scope, plan.runId, fx.store)
      expect(headEntry && headEntry !== 'corrupt' ? headEntry.head.state : '').toBe('running')
      await expect(persistNewRunPlanAsync(plan, fx.env)).rejects.toBeInstanceOf(
        AttemptConflictError,
      )
    })
  })

  describe('A11-1a: interrupted cleanup and missing heads never re-open a run', () => {
    async function createConfirmedRun(fx: ReturnType<typeof createFixture>, runId: string) {
      const plan = fx.buildPlan({ runId })
      await createRunPlanAsync(plan, fx.env)
      const claim = await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, runId, 'createHeader'),
        attemptId: `att-${runId}`,
        status: 'confirmed',
        output: { docNo: 'DOC-1' },
        nowMs: 1_100,
      })
      return { plan, claim }
    }

    it('AT2: recovery after a discard crashed mid-cleanup offers no run to Resume, whichever removal failed', async () => {
      for (let crashAfter = 1; crashAfter < 3; crashAfter += 1) {
        const fx = createFixture()
        const { plan } = await createConfirmedRun(fx, 'run-crash')
        let removals = 0
        const guard = () => {
          removals += 1
          if (removals > crashAfter) {
            throw new Error('tab closed mid-cleanup')
          }
        }
        const origClear = fx.store.clear.bind(fx.store)
        const origDelete = fx.store.data.deleteData.bind(fx.store.data)
        vi.spyOn(fx.store, 'clear').mockImplementation(async (...args) => {
          guard()
          return origClear(...args)
        })
        vi.spyOn(fx.store.data, 'deleteData').mockImplementation(async (...args) => {
          guard()
          return origDelete(...args)
        })
        await expect(discardRunPlanAsync(fx.scope, plan.runId, fx.env)).rejects.toThrow(
          'tab closed mid-cleanup',
        )
        vi.restoreAllMocks()

        const reloaded = await projectScopeRunsAsync(fx.scope, fx.env, 'reload')
        expect(reloaded.runs).toEqual([])
        expect(await recoverProjectedRunsAsync(fx.scope, fx.env)).toEqual([])
        await expect(resumeRunHeadAsync(fx.scope, plan.runId, fx.env)).rejects.toBeInstanceOf(
          AttemptConflictError,
        )
      }
    })

    it('AT3: resumeRunHeadAsync refuses a run whose head is missing and writes no head', async () => {
      const fx = createFixture()
      const { plan } = await createConfirmedRun(fx, 'run-headless')
      const headKey = runHeadScopeKey(fx.scope, plan.runId)
      const head = await readRunHeadAsync(fx.scope, plan.runId, fx.store)
      const revision = head && head !== 'corrupt' ? head.revision : ''
      await fx.store.data.deleteData(headKey, { ifMatch: revision })

      await expect(resumeRunHeadAsync(fx.scope, plan.runId, fx.env)).rejects.toBeInstanceOf(
        AttemptConflictError,
      )
      expect(await readRunHeadAsync(fx.scope, plan.runId, fx.store)).toBeNull()

      // Discard remains the way out for a run whose head was lost
      const discarded = await discardRunPlanAsync(fx.scope, plan.runId, fx.env)
      expect(discarded.run.status).toBe('discarded')
      expect(discarded.activeRuns).toEqual([])
    })
  })

  describe('A11-1b: attestOrphanRunClaimAsync releases one orphaned claim by its exact token', () => {
    const message = 'Verified in JD Edwards.'

    it('AT3: returns the refreshed active runs and keeps an interrupted sibling run blocking', async () => {
      const fx = createFixture()
      const token = await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, 'run-orphan', 'createHeader'),
        attemptId: 'att-orphan',
        status: 'uncertain',
        nowMs: 1_000,
      })
      const sibling = fx.buildPlan({ runId: 'run-sibling' })
      await createRunPlanAsync(sibling, fx.env)
      await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, sibling.runId, 'createHeader'),
        attemptId: 'att-sibling',
        status: 'pending',
        nowMs: 1_000,
      })

      const activeRuns = await attestOrphanRunClaimAsync({
        scope: fx.scope,
        runId: 'run-orphan',
        token,
        verdict: 'absent',
        message,
        env: fx.env,
      })
      expect(activeRuns.map((r) => [r.runId, r.status])).toEqual([
        ['run-sibling', 'paused_unconfirmed'],
      ])
      expect(await fx.store.read(token.scopeKey)).toBeNull()
    })

    it('AT3: refuses a pending claim whose writer may still be live, then releases it after the window', async () => {
      const fx = createFixture()
      const token = await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, 'run-orphan', 'createHeader'),
        attemptId: 'att-orphan',
        status: 'pending',
        nowMs: 1_000,
      })
      const attest = (nowMs: number) =>
        attestOrphanRunClaimAsync({
          scope: fx.scope,
          runId: 'run-orphan',
          token,
          verdict: 'absent',
          message,
          env: { ...fx.env, now: () => nowMs },
        })

      await expect(attest(60_999)).rejects.toBeInstanceOf(WriterMayBeLiveError)
      expect(await fx.store.read(token.scopeKey)).toEqual(token)
      expect(await attest(61_000)).toEqual([])
      expect(await fx.store.read(token.scopeKey)).toBeNull()
    })

    it('AT4: refuses a run that has a readable or corrupt plan and leaves its claim untouched', async () => {
      for (const corrupt of [false, true]) {
        const fx = createFixture()
        const plan = fx.buildPlan({ runId: 'run-planned' })
        const planKey = runPlanScopeKey(fx.scope, plan.runId)
        await (corrupt
          ? fx.inner.cas(`d/${planKey}`, null, '{bad-json')
          : createRunPlanAsync(plan, fx.env))
        const token = await seedClaim({
          store: fx.store,
          scopeKey: transactionStepScopeKey(fx.scope, plan.runId, 'createHeader'),
          attemptId: 'att-planned',
          status: 'uncertain',
          nowMs: 1_000,
        })

        const refused = attestOrphanRunClaimAsync({
          scope: fx.scope,
          runId: plan.runId,
          token,
          verdict: 'absent',
          message,
          env: fx.env,
        })
        await expect(refused).rejects.toBeInstanceOf(AttemptConflictError)
        await expect(refused).rejects.toMatchObject({ scopeKey: planKey })
        expect(await fx.store.read(token.scopeKey)).toEqual(token)
      }
    })
  })
})
