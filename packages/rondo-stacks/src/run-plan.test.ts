import {
  AttemptConflictError,
  createInProcessDispatchOwnership,
  createJournalStore,
  runDurableEffect,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { createMemoryCasKv } from '@tamesystems/durable-effects/testing'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import type { StackRuntimeEnv } from './bulk-recovery.ts'
import { evaluateExpr, evaluateText, type EvalContext } from './eval.ts'
import {
  buildSessionExecutionEnvelope,
  buildTransactionExecutionEnvelope,
  computeTransactionPlanHash,
  verifyTransactionExecutionEnvelope,
} from './execution-envelope.ts'
import {
  journalRunEffectScope,
  transactionBlobScopeKey,
  transactionPrintScopeKey,
  transactionStepScopeKey,
  transactionSubUnitScopeKey,
  updateJournalStep,
} from './mutation-journal.ts'
import { createRunPlanAsync } from './run-store.ts'
import { executeJournalRun } from './transaction-runner.ts'
import {
  attestOrphanRunClaimAsync,
  assertRunHeadRunningAsync,
  buildFrozenEvalContext,
  buildPersistedRunPlan,
  cleanupTerminalRunRecordsAsync,
  extractStepDependencies,
  initRunHeadOnceAsync,
  loadScopeProjectedRunsAsync,
  loadSingleProjectedRunAsync,
  persistOutputRepairOnceAsync,
  persistRunPlanOnceAsync,
  persistUnitManifestOnceAsync,
  putLocalStepReceiptAsync,
  readRunHeadAsync,
  runHeadScopeKey,
  runLocalStepScopeKey,
  runOutputRepairScopeKey,
  runPlanScopeKey,
  runUnitManifestScopeKey,
  transitionRunHeadAsync,
  type PersistedRunPlan,
  type RunPlanUnitManifestItem,
} from './run-plan.ts'
import { effectScopeKey, type EffectScopeInput } from './scope-key.ts'
import type { StackSpec, TransactionSpec } from './spec.ts'
import { createMemoryBlobStore } from './testing.ts'

function createFixture() {
  const casKv = createMemoryCasKv()
  const store = createJournalStore(casKv, createInProcessDispatchOwnership(), 'strict')
  let clock = 10_000
  const env: StackRuntimeEnv = {
    ownerId: 'test-owner',
    now: () => {
      clock += 10
      return clock
    },
    storage: () => undefined,
    locks: () => undefined,
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
    effectMode: 'live',
    journalStore: store,
  }
  const e1: EnterpriseOne = {
    user: { userId: '00421', environment: 'JPD920', displayName: 'Ada' },
  } as unknown as EnterpriseOne
  return { casKv, store, env, e1 }
}

function makeFullTransaction(): TransactionSpec {
  return {
    label: 'Receive & Pack Order',
    offlineQueueable: true,
    steps: [
      {
        id: 'checkFresh',
        label: 'Verify Order Freshness',
        kind: 'freshness',
        binding: 'queryOrder',
        inputs: { orderNo: { $state: 'order.number' }, branch: { $user: 'branchPlant' } },
        stagedRowsPath: 'stagedLines',
        keys: ['lineNo'],
        message: { $template: 'Order {{state.order.number}} changed in JDE' },
      },
      {
        id: 'createHeader',
        label: 'Create Receipt Header',
        kind: 'orchestration',
        binding: 'postHeader',
        inputs: {
          orderNo: { $state: 'order.number' },
          operator: { $user: 'userId' },
          scaleWeight: { $tag: 'dockScale' },
          derivedSummary: { $derived: 'headerTag' },
        },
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
        id: 'createLines',
        label: 'Post Pallet Lines',
        kind: 'forEach',
        rowsPath: 'palletLines',
        itemKeyFields: ['lineId'],
        binding: 'postLine',
        parentStepId: 'createPallets',
        parentKeyField: 'parentTempId',
        childRowsPath: 'lineSerials',
        inputs: {
          docNo: { $step: 'createHeader.docNo' },
          parentLpn: { $item: '__parentServerId' },
          sku: { $item: 'sku' },
        },
        repeatingInputs: {
          serial: { $item: 'serialNo' },
          headerNote: { $template: 'H-{{step.createHeader.docNo}}' },
        },
      },
      {
        id: 'uploadPhotos',
        label: 'Attach Dock Photos',
        kind: 'mediaUpload',
        structure: 'GT4312',
        keyInputs: [{ $step: 'createHeader.docNo' }, '{{step.createPallets.idMap}}'],
        filesStateKey: 'photoUploads',
      },
      {
        id: 'printPalletLabel',
        label: 'Print Pallet Label',
        kind: 'printLabel',
        zplTemplate:
          '^XA^FO20,20^FD{{step.createHeader.docNo}} {{state.order.number}} {{user.branchPlant}} {{tag.dockScale}}^FS^XZ',
        copies: { $step: 'createHeader.labelCopies' },
        printerEndpoint: { $template: '{{state.printerHost}}/{{step.createLines.lane}}' },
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
      postLine: {
        name: 'ORCH_POST_LINE',
        mode: 'mutation',
        inputFormat: 'repeating',
        detailName: 'lines',
        offlineQueueable: true,
      },
    },
    tags: {
      dockScale: { label: 'Dock Scale', requireGoodQuality: true },
    },
    derived: {
      headerTag: { $template: '{{state.facility.code}}-{{tag.dockScale}}' },
    },
    transactions: {
      receiveOrder: transaction,
    },
    cards: [],
  } as unknown as StackSpec
}

function makePlanFixture(overrides?: {
  readonly runId?: string
  readonly branchPlant?: string
  readonly initialStatus?: 'running' | 'queued'
  readonly createdAt?: number
}) {
  const transaction = makeFullTransaction()
  const spec = makeSpec(transaction)
  const { casKv, store, env, e1 } = createFixture()
  const branchPlant = overrides?.branchPlant ?? '00030'
  const sessionEnv = buildSessionExecutionEnvelope({ spec, enterpriseOne: e1, branchPlant })
  const executionEnvelope = buildTransactionExecutionEnvelope({
    envelope: sessionEnv,
    spec,
    transactionId: 'receiveOrder',
    transaction,
  })
  const mutableState: Record<string, unknown> = {
    order: { number: 'PO-9001', notes: ['fragile'] },
    facility: { code: 'DOCK-A' },
    stagedLines: [{ lineNo: '1', qty: 10 }],
    pallets: [{ tempId: 'TMP-P1', code: 'PLT-1' }],
    palletLines: [{ lineId: 'L1', parentTempId: 'TMP-P1', sku: 'WIDGET' }],
    lineSerials: [{ parentTempId: 'TMP-P1', serialNo: 'SER-1' }],
    printerHost: 'http://zebra.local',
    photoUploads: [{ fileName: 'dock.jpg', mimeType: 'image/jpeg', bytes: new Uint8Array([1, 2]) }],
    unreferencedSecret: { token: 'should-not-capture', raw: new Uint8Array([9]) },
  }
  const mutableUser = { userId: '00421', environment: 'JPD920', displayName: 'Ada' }
  const mutableTags = {
    dockScale: { value: 42.5, quality: 'good' as const, timestamp: 9_000 },
    unrelatedTag: { value: 'ignore', quality: 'bad' as const, timestamp: 9_000 },
  }
  const mutableOperatingContext = {
    branchPlant,
    entitlements: ['RECEIVING'],
    workCenter: 'WC-01',
  }
  const evalContext: EvalContext = {
    state: mutableState,
    user: mutableUser,
    roles: ['WHSE_OPS'],
    tags: mutableTags,
    tagSpecs: spec.tags,
    derivedDefs: spec.derived,
    operatingContext: mutableOperatingContext,
  }
  const plan = buildPersistedRunPlan({
    runId: overrides?.runId ?? 'run-1',
    spec,
    transactionId: 'receiveOrder',
    transaction,
    executionEnvelope,
    evalContext,
    initialStatus: overrides?.initialStatus ?? 'running',
    blobRefs: [
      {
        stepId: 'uploadPhotos',
        attachmentIndex: 0,
        blobId: 'blob-dock-1',
        fileName: 'dock.jpg',
        mimeType: 'image/jpeg',
      },
    ],
    branchPlant,
    now: overrides?.createdAt ?? 1_000,
  })
  const scope: EffectScopeInput = { stackId: spec.meta.id, branchPlant }
  return {
    casKv,
    store,
    env,
    e1,
    spec,
    transaction,
    scope,
    plan,
    mutableState,
    mutableUser,
    mutableTags,
    mutableOperatingContext,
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

describe('run-plan: immutable run plan, dependency extraction, write-once persistence, and projectRun loader', () => {
  describe('AT1: step dependency extraction, plan metadata, and deeply frozen external inputs', () => {
    it('extracts $step, {{step.*}}, and parentStepId dependencies across all 5 step kinds and builds frozen eval context', () => {
      const fx = makePlanFixture()
      const [sFresh, sHeader, sPallets, sLines, sMedia, sPrint] = fx.transaction.steps

      expect(extractStepDependencies(sFresh!)).toEqual([])
      expect(extractStepDependencies(sHeader!)).toEqual([])
      expect(extractStepDependencies(sPallets!)).toEqual(['createHeader'])
      expect(extractStepDependencies(sLines!)).toEqual(['createPallets', 'createHeader'])
      expect(extractStepDependencies(sMedia!)).toEqual(['createHeader', 'createPallets'])
      expect(extractStepDependencies(sPrint!)).toEqual(['createHeader', 'createLines'])

      // Verify PersistedRunPlan step metadata
      const byId = new Map(fx.plan.steps.map((s) => [s.stepId, s]))
      expect(byId.get('createHeader')?.requiresStepOutput).toBe(true)
      expect(byId.get('createHeader')?.requiresServerId).toBe(false)
      expect(byId.get('createPallets')?.requiresServerId).toBe(true)
      expect(byId.get('createPallets')?.requiresStepOutput).toBe(false)
      expect(byId.get('createLines')?.requiresServerId).toBe(false)
      expect(byId.get('createLines')?.dependsOnStepIds).toEqual(['createPallets', 'createHeader'])
      expect(byId.get('uploadPhotos')?.dependsOnStepIds).toEqual(['createHeader', 'createPallets'])
      expect(byId.get('printPalletLabel')?.dependsOnStepIds).toEqual([
        'createHeader',
        'createLines',
      ])
      expect(fx.plan.planHash).toBe(fx.plan.executionEnvelope.planHash)
      expect(fx.plan.frozenInputs.state).not.toHaveProperty('unreferencedSecret')
      expect(fx.plan.frozenInputs.state).not.toHaveProperty('photoUploads')
      expect(fx.plan.frozenInputs.tags).toHaveProperty('dockScale')
      expect(fx.plan.frozenInputs.tags).not.toHaveProperty('unrelatedTag')

      // Mutate ALL original live session objects AFTER building the plan
      ;(fx.mutableState['order'] as { number: string; notes: string[] }).number = 'PO-DRIFTED'
      ;(fx.mutableState['order'] as { number: string; notes: string[] }).notes.push('mutated')
      ;(fx.mutableState['facility'] as { code: string }).code = 'DRIFT-DOCK'
      ;(fx.mutableState['pallets'] as { tempId: string; code: string }[])[0]!.code = 'PLT-DRIFT'
      fx.mutableUser.userId = '99999'
      fx.mutableTags.dockScale.value = 999
      fx.mutableOperatingContext.branchPlant = '99999'
      fx.mutableOperatingContext.entitlements.push('ADMIN')

      // Frozen eval context must stay 100% immune to live session mutations
      const stepOutputs = {
        createHeader: { docNo: 'DOC-77', labelCopies: 3 },
        createLines: { lane: 'L4' },
      }
      const frozenCtx = buildFrozenEvalContext(fx.plan, stepOutputs, fx.spec)

      expect(Object.isFrozen(fx.plan.frozenInputs)).toBe(true)
      expect(Object.isFrozen(fx.plan.frozenInputs.state)).toBe(true)
      expect(Object.isFrozen(fx.plan.frozenInputs.state['order'])).toBe(true)
      expect(evaluateExpr({ $state: 'order.number' }, frozenCtx)).toBe('PO-9001')
      expect(evaluateExpr({ $derived: 'headerTag' }, frozenCtx)).toBe('DOCK-A-42.5')
      expect(evaluateExpr({ $user: 'userId' }, frozenCtx)).toBe('00421')
      expect(evaluateExpr({ $user: 'branchPlant' }, frozenCtx)).toBe('00030')
      expect(evaluateExpr({ $tag: 'dockScale' }, frozenCtx)).toBe(42.5)
      expect(evaluateExpr({ $step: 'createHeader.docNo' }, frozenCtx)).toBe('DOC-77')
      expect(
        evaluateText(
          { $template: '{{step.createHeader.docNo}}/{{state.order.number}}/{{user.branchPlant}}' },
          frozenCtx,
        ),
      ).toBe('DOC-77/PO-9001/00030')
      expect(frozenCtx.operatingContext?.entitlements).toEqual(['RECEIVING'])
    })

    it('extracts step dependencies from freshness inputs/message and orchestration reconcile inputs', () => {
      const orchWithReconcile = {
        id: 'step2',
        label: 'Post Followup',
        kind: 'orchestration' as const,
        binding: 'postHeader',
        inputs: {
          a: {
            $cond: { op: 'nonEmpty' as const, value: { $step: 's1.flag' } },
            whenTrue: 'Y',
            whenFalse: 'N',
          },
        },
        reconcile: {
          bindingKey: 'queryOrder',
          inputs: { ref: { $step: 's0.refNo' } },
          summaryTemplate: 'Matched {{step.s0.refNo}}',
        },
      }
      expect(extractStepDependencies(orchWithReconcile)).toEqual(['s1', 's0'])

      const freshWithStep = {
        id: 'fresh2',
        label: 'Recheck',
        kind: 'freshness' as const,
        binding: 'queryOrder',
        inputs: { doc: { $step: 'createHeader.docNo' } },
        stagedRowsPath: 'stagedLines',
        keys: ['lineNo'],
        message: { $template: 'Changed for {{step.createPallets.id}}' },
      }
      expect(extractStepDependencies(freshWithStep)).toEqual(['createHeader', 'createPallets'])

      // Cyclic derived definitions terminate cleanly without infinite recursion
      const cyclicDerived = {
        loopA: { $derived: 'loopB' },
        loopB: { $derived: 'loopA' },
        usesStep: { $template: '{{step.prior.id}}-{{derived.loopA}}' },
      }
      expect(
        extractStepDependencies(
          {
            id: 'afterLoop',
            label: 'After Loop',
            kind: 'orchestration',
            binding: 'postHeader',
            inputs: { v: { $derived: 'usesStep' } },
          },
          cyclicDerived,
        ),
      ).toEqual(['prior'])
    })

    it('sets requiresStepOutput false for unreferenced orchestration and requiresServerId false for blank serverIdPath', () => {
      const fx = makePlanFixture()
      const simpleTx: TransactionSpec = {
        label: 'Unreferenced steps',
        steps: [
          {
            id: 'soloOrch',
            label: 'Solo Orch',
            kind: 'orchestration',
            binding: 'postHeader',
            inputs: { x: '1' },
          },
          {
            id: 'blankServerId',
            label: 'Blank Server Id',
            kind: 'forEach',
            rowsPath: 'pallets',
            itemKeyFields: ['tempId'],
            binding: 'postPallet',
            inputs: { code: { $item: 'code' } },
            serverIdPath: '   ',
          },
        ],
      }
      const plan = buildPersistedRunPlan({
        runId: 'run-simple',
        spec: fx.spec,
        transactionId: 'simple',
        transaction: simpleTx,
        executionEnvelope: fx.plan.executionEnvelope,
        evalContext: { state: fx.mutableState, user: fx.mutableUser },
        initialStatus: 'running',
        now: 500,
      })
      expect(plan.steps[0]?.requiresStepOutput).toBe(false)
      expect(plan.steps[1]?.requiresServerId).toBe(false)
    })
  })

  describe('AT2: write-once immutable plan persistence', () => {
    it('writes PersistedRunPlan once at v2|tx-run|<scope>|<runId> with ifMatch: null and rejects overwrite with AttemptConflictError', async () => {
      const fx = makePlanFixture()
      const first = await persistRunPlanOnceAsync(fx.plan, fx.store)
      expect(first.key).toBe(effectScopeKey('tx-run', fx.scope, fx.plan.runId))
      expect(first.revision).toBeTruthy()

      const mutatedDuplicate: PersistedRunPlan = {
        ...fx.plan,
        label: 'Tampered Label',
      }
      await expect(persistRunPlanOnceAsync(mutatedDuplicate, fx.store)).rejects.toBeInstanceOf(
        AttemptConflictError,
      )

      // Stored plan remains untouched
      const stored = await fx.store.data.getData<PersistedRunPlan>(first.key)
      expect(stored?.status).toBe('ok')
      if (stored?.status === 'ok') {
        expect(stored.value.label).toBe('Receive & Pack Order')
      }
    })
  })

  describe('AT3: single-authority projectRun loaders with claims and single-key sub-records', () => {
    async function seedAndRepairFullRun() {
      const fx = makePlanFixture({ initialStatus: 'queued' })
      await persistRunPlanOnceAsync(fx.plan, fx.store)
      await initRunHeadOnceAsync(fx.scope, fx.plan.runId, 1, 1_020, fx.store)
      await putLocalStepReceiptAsync(
        fx.scope,
        fx.plan.runId,
        'checkFresh',
        { status: 'confirmed', output: { fresh: true, verified: 1 }, updatedAtMs: 1_050 },
        fx.store,
      )
      const hdrClaim = await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, fx.plan.runId, 'createHeader'),
        attemptId: 'att-hdr',
        status: 'confirmed',
        output: undefined,
        nowMs: 1_100,
      })
      const palletUnits: readonly RunPlanUnitManifestItem[] = [
        {
          unitKey: 'createPallets::TMP-P1',
          tempId: 'TMP-P1',
          resolvedInputs: { code: 'PLT-1' },
          mappedPayload: { code: 'PLT-1' },
        },
      ]
      const lineUnits: readonly RunPlanUnitManifestItem[] = [
        {
          unitKey: 'createLines::L1',
          resolvedInputs: { sku: 'WIDGET' },
          mappedPayload: { sku: 'WIDGET' },
        },
      ]
      await persistUnitManifestOnceAsync(
        fx.scope,
        fx.plan.runId,
        'createPallets',
        palletUnits,
        fx.store,
      )
      await persistUnitManifestOnceAsync(
        fx.scope,
        fx.plan.runId,
        'createLines',
        lineUnits,
        fx.store,
      )
      await expect(
        persistUnitManifestOnceAsync(
          fx.scope,
          fx.plan.runId,
          'createPallets',
          palletUnits,
          fx.store,
        ),
      ).rejects.toBeInstanceOf(AttemptConflictError)

      const pltClaim = await seedClaim({
        store: fx.store,
        scopeKey: transactionSubUnitScopeKey(
          fx.scope,
          fx.plan.runId,
          'createPallets',
          'createPallets::TMP-P1',
        ),
        attemptId: 'att-plt-1',
        status: 'confirmed',
        output: { requiresServerId: true },
        nowMs: 1_200,
      })
      return { fx, hdrClaim, pltClaim }
    }

    it('projects missing-output repair state before repair and resolves it after write-once repair receipts', async () => {
      const { fx, hdrClaim, pltClaim } = await seedAndRepairFullRun()

      const beforeSingle = await loadSingleProjectedRunAsync(
        fx.scope,
        fx.plan.runId,
        fx.store,
        'live',
      )
      if (beforeSingle.status !== 'ok') {
        throw new Error('Expected ok single projected run before repair')
      }
      expect(beforeSingle.run.status).toBe('paused_unconfirmed')
      expect(beforeSingle.run.currentStepIndex).toBe(1)
      expect(beforeSingle.run.steps[1]?.outputRepairKind).toBe('missing-step-output')
      expect(beforeSingle.run.steps[2]?.outputRepairKind).toBe('missing-server-id')

      await persistOutputRepairOnceAsync(
        fx.scope,
        fx.plan.runId,
        {
          kind: 'missing-step-output',
          stepId: 'createHeader',
          expectedAttemptId: hdrClaim.attemptId,
          expectedRevision: hdrClaim.revision,
          repairedOutput: { docNo: 'DOC-888', labelCopies: 2 },
        },
        fx.store,
      )
      await persistOutputRepairOnceAsync(
        fx.scope,
        fx.plan.runId,
        {
          kind: 'missing-server-id',
          stepId: 'createPallets',
          unitKey: 'createPallets::TMP-P1',
          expectedAttemptId: pltClaim.attemptId,
          expectedRevision: pltClaim.revision,
          repairedServerId: 'LPN-555',
        },
        fx.store,
      )
      await expect(
        persistOutputRepairOnceAsync(
          fx.scope,
          fx.plan.runId,
          {
            kind: 'missing-step-output',
            stepId: 'createHeader',
            expectedAttemptId: hdrClaim.attemptId,
            expectedRevision: hdrClaim.revision,
            repairedOutput: { docNo: 'DOC-TAMPER' },
          },
          fx.store,
        ),
      ).rejects.toBeInstanceOf(AttemptConflictError)

      const afterRepair = await loadSingleProjectedRunAsync(
        fx.scope,
        fx.plan.runId,
        fx.store,
        'live',
      )
      if (afterRepair.status !== 'ok') {
        throw new Error('Expected ok projected run after repair')
      }
      expect(afterRepair.run.steps[1]?.outputRepairKind).toBeUndefined()
      expect(afterRepair.run.steps[2]?.outputRepairKind).toBeUndefined()
      expect(afterRepair.run.stepOutputs['createHeader']).toEqual({
        docNo: 'DOC-888',
        labelCopies: 2,
      })
      expect(afterRepair.run.stepOutputs['createPallets']).toEqual({
        units: [
          {
            unitKey: 'createPallets::TMP-P1',
            tempId: 'TMP-P1',
            serverId: 'LPN-555',
            status: 'confirmed',
          },
        ],
        idMap: { 'TMP-P1': 'LPN-555' },
      })
    })

    it('projects live vs reload differences across step, unit, blob, and print claims and returns not_found for missing runs', async () => {
      const { fx, hdrClaim, pltClaim } = await seedAndRepairFullRun()
      await persistOutputRepairOnceAsync(
        fx.scope,
        fx.plan.runId,
        {
          kind: 'missing-step-output',
          stepId: 'createHeader',
          expectedAttemptId: hdrClaim.attemptId,
          expectedRevision: hdrClaim.revision,
          repairedOutput: { docNo: 'DOC-888', labelCopies: 2 },
        },
        fx.store,
      )
      await persistOutputRepairOnceAsync(
        fx.scope,
        fx.plan.runId,
        {
          kind: 'missing-server-id',
          stepId: 'createPallets',
          unitKey: 'createPallets::TMP-P1',
          expectedAttemptId: pltClaim.attemptId,
          expectedRevision: pltClaim.revision,
          repairedServerId: 'LPN-555',
        },
        fx.store,
      )
      await seedClaim({
        store: fx.store,
        scopeKey: transactionSubUnitScopeKey(
          fx.scope,
          fx.plan.runId,
          'createLines',
          'createLines::L1',
        ),
        attemptId: 'att-line-1',
        status: 'confirmed',
        output: { lane: 'L9' },
        nowMs: 1_300,
      })
      await seedClaim({
        store: fx.store,
        scopeKey: transactionBlobScopeKey(
          fx.scope,
          fx.plan.runId,
          'uploadPhotos',
          0,
          'blob-dock-1',
        ),
        attemptId: 'att-blob-0',
        status: 'confirmed',
        nowMs: 1_400,
      })
      await seedClaim({
        store: fx.store,
        scopeKey: transactionPrintScopeKey(fx.scope, fx.plan.runId, 'printPalletLabel'),
        attemptId: 'att-print',
        status: 'pending',
        nowMs: 1_500,
      })

      const liveSingle = await loadSingleProjectedRunAsync(
        fx.scope,
        fx.plan.runId,
        fx.store,
        'live',
      )
      if (liveSingle.status !== 'ok') {
        throw new Error('Expected ok live projected run')
      }
      expect(liveSingle.run.status).toBe('running')
      expect(liveSingle.run.currentStepIndex).toBe(5)
      expect(liveSingle.run.steps[5]?.status).toBe('pending')
      expect(liveSingle.run.blobRefs[0]?.uploaded).toBe(true)
      expect(liveSingle.run.blobRefs[0]?.status).toBe('confirmed')

      const reloadScope = await loadScopeProjectedRunsAsync(fx.scope, fx.store, 'reload')
      if (reloadScope.status !== 'ok') {
        throw new Error('Expected ok reload scope projected runs')
      }
      expect(reloadScope.runs).toHaveLength(1)
      const reloadRun = reloadScope.runs[0]!
      expect(reloadRun.status).toBe('paused_unconfirmed')
      expect(reloadRun.currentStepIndex).toBe(5)
      expect(reloadRun.steps[5]?.status).toBe('uncertain')
      expect(reloadRun.steps[5]?.attemptId).toBe('att-print')
      expect(reloadScope.plans[fx.plan.runId]?.planHash).toBe(fx.plan.planHash)

      const missing = await loadSingleProjectedRunAsync(
        fx.scope,
        'run-does-not-exist',
        fx.store,
        'live',
      )
      expect(missing).toEqual({ status: 'not_found' })
    })

    it('supports updating local step receipts on retry and transitioning lifecycle marker to discarded', async () => {
      const fx = makePlanFixture({ initialStatus: 'queued' })
      await persistRunPlanOnceAsync(fx.plan, fx.store)
      await putLocalStepReceiptAsync(
        fx.scope,
        fx.plan.runId,
        'checkFresh',
        { status: 'rejected', message: 'Stale rows', updatedAtMs: 1_010 },
        fx.store,
      )
      const failed = await loadSingleProjectedRunAsync(fx.scope, fx.plan.runId, fx.store, 'live')
      expect(failed.status === 'ok' ? failed.run.status : '').toBe('paused_failed')

      await putLocalStepReceiptAsync(
        fx.scope,
        fx.plan.runId,
        'checkFresh',
        { status: 'confirmed', output: { fresh: true }, updatedAtMs: 1_020 },
        fx.store,
      )
      await transitionRunHeadAsync(fx.scope, fx.plan.runId, 'discarding', fx.store, 1_030)
      await transitionRunHeadAsync(fx.scope, fx.plan.runId, 'discarded', fx.store, 1_040)
      const discarded = await loadSingleProjectedRunAsync(fx.scope, fx.plan.runId, fx.store, 'live')
      expect(discarded.status === 'ok' ? discarded.run.status : '').toBe('discarded')
    })
  })

  describe('AT4: fail-closed corruption and orphaned blocking claim detection', () => {
    it('fails closed with { status: "corrupt" } on corrupt JSON at a v2|tx-run|... key', async () => {
      const fx = makePlanFixture()
      const planKey = runPlanScopeKey(fx.scope, 'run-corrupt-json')
      await fx.casKv.cas(`d/${planKey}`, null, '{not valid json')

      const res = await loadScopeProjectedRunsAsync(fx.scope, fx.store, 'reload')
      expect(res.status).toBe('corrupt')
      if (res.status === 'corrupt') {
        expect(res.message.length).toBeGreaterThan(0)
      }
    })

    it('fails closed with { status: "corrupt" } on malformed PersistedRunPlan shape', async () => {
      const fx = makePlanFixture()
      const planKey = runPlanScopeKey(fx.scope, 'run-bad-shape')
      await fx.store.data.putData(planKey, {
        schemaVersion: 2,
        runId: 'run-bad-shape',
        bogus: true,
      })

      const res = await loadScopeProjectedRunsAsync(fx.scope, fx.store, 'reload')
      expect(res.status).toBe('corrupt')
      if (res.status === 'corrupt') {
        expect(res.message).toContain('malformed')
      }
    })

    it.each([
      {
        label: 'pending tx-step',
        runId: 'orphan-1',
        key: (scope: EffectScopeInput) =>
          transactionStepScopeKey(scope, 'orphan-1', 'createHeader'),
        status: 'pending' as const,
      },
      {
        label: 'uncertain tx-unit',
        runId: 'orphan-2',
        key: (scope: EffectScopeInput) =>
          transactionSubUnitScopeKey(scope, 'orphan-2', 'createPallets', 'u1'),
        status: 'uncertain' as const,
      },
      {
        label: 'pending tx-blob',
        runId: 'orphan-3',
        key: (scope: EffectScopeInput) =>
          transactionBlobScopeKey(scope, 'orphan-3', 'uploadPhotos', 0, 'blob-1'),
        status: 'pending' as const,
      },
      {
        label: 'uncertain tx-print',
        runId: 'orphan-4',
        key: (scope: EffectScopeInput) =>
          transactionPrintScopeKey(scope, 'orphan-4', 'printPalletLabel'),
        status: 'uncertain' as const,
      },
    ])('fails closed on orphaned blocking $label claim with no parent plan', async (entry) => {
      const fx = makePlanFixture()
      await seedClaim({
        store: fx.store,
        scopeKey: entry.key(fx.scope),
        attemptId: 'att-orphan',
        status: entry.status,
        message: 'Orphaned in flight',
        nowMs: 2_000,
      })

      const scopeRes = await loadScopeProjectedRunsAsync(fx.scope, fx.store, 'reload')
      expect(scopeRes.status).toBe('ok')
      if (scopeRes.status === 'ok') {
        expect(scopeRes.orphans).toHaveLength(1)
        expect(scopeRes.orphans[0]?.runId).toBe(entry.runId)
        expect(scopeRes.orphans[0]?.message).toContain('Orphaned')
        expect(scopeRes.runs).toHaveLength(1)
        expect(scopeRes.runs[0]?.status).toBe('paused_unconfirmed')
        expect(scopeRes.runs[0]?.steps[0]?.message).toContain('Orphaned')
      }

      const singleRes = await loadSingleProjectedRunAsync(fx.scope, entry.runId, fx.store, 'reload')
      expect(singleRes.status).toBe('corrupt')
    })

    it('quarantines quarantined orphaned claim per-run in scope load and fails closed on single-run load', async () => {
      const fx = makePlanFixture()
      const orphanKey = transactionStepScopeKey(fx.scope, 'orphan-quar', 'createHeader')
      await fx.casKv.cas(orphanKey, null, '<<<corrupt claim>>>')

      const scopeRes = await loadScopeProjectedRunsAsync(fx.scope, fx.store, 'reload')
      expect(scopeRes.status).toBe('ok')
      if (scopeRes.status === 'ok') {
        expect(scopeRes.orphans).toHaveLength(1)
        expect(scopeRes.orphans[0]?.runId).toBe('orphan-quar')
        expect(scopeRes.orphans[0]?.message).toContain('Orphaned')
        expect(scopeRes.runs[0]?.status).toBe('paused_unconfirmed')
      }

      const singleRes = await loadSingleProjectedRunAsync(
        fx.scope,
        'orphan-quar',
        fx.store,
        'reload',
      )
      expect(singleRes.status).toBe('corrupt')
    })

    it('fails closed on corrupt or malformed sub-records and ignores non-blocking orphaned terminal claims', async () => {
      const fx = makePlanFixture()
      await persistRunPlanOnceAsync(fx.plan, fx.store)

      // Non-blocking retained terminal claim for an already-deleted run does NOT trigger corruption
      await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, 'run-cleaned-up', 'createHeader'),
        attemptId: 'att-done',
        status: 'confirmed',
        output: { docNo: 'OLD' },
        nowMs: 1_500,
      })
      const cleanRes = await loadScopeProjectedRunsAsync(fx.scope, fx.store, 'reload')
      expect(cleanRes.status).toBe('ok')

      // Malformed output-repair receipt fails closed
      await fx.store.data.putData(
        runOutputRepairScopeKey(fx.scope, fx.plan.runId, 'createHeader'),
        {
          kind: 'missing-step-output',
          stepId: 'wrongStep',
          expectedAttemptId: 'a',
          expectedRevision: 'r',
        },
      )
      const badRepair = await loadSingleProjectedRunAsync(fx.scope, fx.plan.runId, fx.store, 'live')
      expect(badRepair.status).toBe('corrupt')

      // Corrupt JSON at a sub-record fails closed
      await fx.casKv.cas(`d/${runHeadScopeKey(fx.scope, 'run-corrupt-sub')}`, null, '{bad')
      const badSub = await loadScopeProjectedRunsAsync(fx.scope, fx.store, 'reload')
      expect(badSub.status).toBe('corrupt')
    })
  })

  describe('AT5: terminal run cleanup scoped strictly to target runId', () => {
    it('deletes plan, all sub-records, and releases all retained terminal claims for target runId without touching sibling runs', async () => {
      const fx = makePlanFixture({ runId: 'run-1', createdAt: 1_000 })
      const siblingPlan = buildPersistedRunPlan({
        runId: 'run-10',
        spec: fx.spec,
        transactionId: 'receiveOrder',
        transaction: fx.transaction,
        executionEnvelope: fx.plan.executionEnvelope,
        evalContext: {
          state: fx.mutableState,
          user: fx.mutableUser,
          tags: fx.mutableTags,
          operatingContext: fx.mutableOperatingContext,
        },
        initialStatus: 'running',
        blobRefs: fx.plan.blobRefs,
        branchPlant: fx.plan.branchPlant,
        now: 2_000,
      })

      // Persist both target run ('run-1') and prefix-similar sibling run ('run-10')
      await persistRunPlanOnceAsync(fx.plan, fx.store)
      await persistRunPlanOnceAsync(siblingPlan, fx.store)

      // Target run sub-records: head, units, repair, local
      await transitionRunHeadAsync(fx.scope, 'run-1', 'discarding', fx.store, 1_890)
      await transitionRunHeadAsync(fx.scope, 'run-1', 'discarded', fx.store, 1_900)
      await putLocalStepReceiptAsync(
        fx.scope,
        'run-1',
        'checkFresh',
        { status: 'confirmed', output: { fresh: true }, updatedAtMs: 1_050 },
        fx.store,
      )
      await persistUnitManifestOnceAsync(
        fx.scope,
        'run-1',
        'createPallets',
        [{ unitKey: 'u1', resolvedInputs: {}, mappedPayload: {} }],
        fx.store,
      )
      const stepClaim = await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, 'run-1', 'createHeader'),
        attemptId: 'att-r1-hdr',
        status: 'confirmed',
        output: { docNo: 'D1' },
        nowMs: 1_100,
      })
      await persistOutputRepairOnceAsync(
        fx.scope,
        'run-1',
        {
          kind: 'missing-step-output',
          stepId: 'createHeader',
          expectedAttemptId: stepClaim.attemptId,
          expectedRevision: stepClaim.revision,
          repairedOutput: { docNo: 'D1' },
        },
        fx.store,
      )
      await seedClaim({
        store: fx.store,
        scopeKey: transactionSubUnitScopeKey(fx.scope, 'run-1', 'createPallets', 'u1'),
        attemptId: 'att-r1-u1',
        status: 'confirmed',
        output: { serverId: 'S1' },
        nowMs: 1_200,
      })
      await seedClaim({
        store: fx.store,
        scopeKey: transactionBlobScopeKey(fx.scope, 'run-1', 'uploadPhotos', 0, 'blob-dock-1'),
        attemptId: 'att-r1-b0',
        status: 'rejected',
        message: 'Discarded',
        nowMs: 1_300,
      })
      await seedClaim({
        store: fx.store,
        scopeKey: transactionPrintScopeKey(fx.scope, 'run-1', 'printPalletLabel'),
        attemptId: 'att-r1-p',
        status: 'confirmed',
        output: { printed: true },
        nowMs: 1_400,
      })

      // Sibling run ('run-10') sub-records and claims must survive untouched
      await initRunHeadOnceAsync(fx.scope, 'run-10', 1, 2_050, fx.store)
      await putLocalStepReceiptAsync(
        fx.scope,
        'run-10',
        'checkFresh',
        { status: 'confirmed', output: { fresh: true }, updatedAtMs: 2_060 },
        fx.store,
      )
      await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, 'run-10', 'createHeader'),
        attemptId: 'att-r10-hdr',
        status: 'confirmed',
        output: { docNo: 'D10' },
        nowMs: 2_100,
      })

      const cleaned = await cleanupTerminalRunRecordsAsync(fx.scope, 'run-1', fx.store, fx.env)
      expect(cleaned.deletedPlan).toBe(true)
      expect(cleaned.deletedSubRecords).toBe(4)
      expect(cleaned.releasedClaims).toBe(4)

      // Target plan, all sub-records, and all claims are completely removed
      expect(await fx.store.data.getData(runPlanScopeKey(fx.scope, 'run-1'))).toBeNull()
      expect(await fx.store.data.getData(runHeadScopeKey(fx.scope, 'run-1'))).toBeNull()
      expect(
        await fx.store.data.getData(runLocalStepScopeKey(fx.scope, 'run-1', 'checkFresh')),
      ).toBeNull()
      expect(
        await fx.store.data.getData(runUnitManifestScopeKey(fx.scope, 'run-1', 'createPallets')),
      ).toBeNull()
      expect(
        await fx.store.data.getData(runOutputRepairScopeKey(fx.scope, 'run-1', 'createHeader')),
      ).toBeNull()
      expect(
        await fx.store.read(transactionStepScopeKey(fx.scope, 'run-1', 'createHeader')),
      ).toBeNull()
      expect(
        await fx.store.read(transactionSubUnitScopeKey(fx.scope, 'run-1', 'createPallets', 'u1')),
      ).toBeNull()
      expect(
        await fx.store.read(
          transactionBlobScopeKey(fx.scope, 'run-1', 'uploadPhotos', 0, 'blob-dock-1'),
        ),
      ).toBeNull()
      expect(
        await fx.store.read(transactionPrintScopeKey(fx.scope, 'run-1', 'printPalletLabel')),
      ).toBeNull()

      // Sibling run ('run-10') is completely untouched and still projects cleanly
      const remaining = await loadScopeProjectedRunsAsync(fx.scope, fx.store, 'live')
      expect(remaining.status).toBe('ok')
      if (remaining.status === 'ok') {
        expect(remaining.runs).toHaveLength(1)
        expect(remaining.runs[0]?.runId).toBe('run-10')
        expect(remaining.runs[0]?.stepOutputs['createHeader']).toEqual({ docNo: 'D10' })
      }
    })

    it('refuses to delete a plan if any blocking claim still exists for that runId', async () => {
      const fx = makePlanFixture({ runId: 'run-blocked' })
      await persistRunPlanOnceAsync(fx.plan, fx.store)
      await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, 'run-blocked', 'createHeader'),
        attemptId: 'att-unc',
        status: 'uncertain',
        message: 'Still unconfirmed',
        nowMs: 1_100,
      })

      await expect(
        cleanupTerminalRunRecordsAsync(fx.scope, 'run-blocked', fx.store, fx.env),
      ).rejects.toBeInstanceOf(AttemptConflictError)

      // Plan remains intact
      expect(await fx.store.data.getData(runPlanScopeKey(fx.scope, 'run-blocked'))).not.toBeNull()
    })

    it('cleans leftover sub-records and retained terminal claims even if the plan was already deleted', async () => {
      const fx = makePlanFixture({ runId: 'run-partial' })
      await transitionRunHeadAsync(fx.scope, 'run-partial', 'discarding', fx.store, 1_490)
      await transitionRunHeadAsync(fx.scope, 'run-partial', 'discarded', fx.store, 1_500)
      await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, 'run-partial', 'createHeader'),
        attemptId: 'att-part',
        status: 'confirmed',
        output: { docNo: 'P1' },
        nowMs: 1_200,
      })

      const cleaned = await cleanupTerminalRunRecordsAsync(
        fx.scope,
        'run-partial',
        fx.store,
        fx.env,
      )
      expect(cleaned).toEqual({
        deletedPlan: false,
        deletedSubRecords: 1,
        releasedClaims: 1,
      })
      expect(await fx.store.data.getData(runHeadScopeKey(fx.scope, 'run-partial'))).toBeNull()
      expect(
        await fx.store.read(transactionStepScopeKey(fx.scope, 'run-partial', 'createHeader')),
      ).toBeNull()
    })
  })

  describe('AT3 (R6.4e-3b2): optional executionEnvelope in parsePlan', () => {
    it('loads a persisted plan with executionEnvelope undefined so envelope verification fails closed on resume, while rejecting malformed or mismatched envelopes as corrupt', async () => {
      const fx = makePlanFixture({ runId: 'run-no-env' })
      const { executionEnvelope: _omitted, ...planWithoutEnvelope } = fx.plan
      await fx.store.data.putData(runPlanScopeKey(fx.scope, 'run-no-env'), planWithoutEnvelope)

      const loadedScope = await loadScopeProjectedRunsAsync(fx.scope, fx.store, 'reload')
      expect(loadedScope.status).toBe('ok')
      if (loadedScope.status === 'ok') {
        expect(loadedScope.runs).toHaveLength(1)
        const loadedRun = loadedScope.runs[0]!
        expect(loadedRun.runId).toBe('run-no-env')
        expect(loadedRun.executionEnvelope).toBeUndefined()
        const sessionEnvelope = buildSessionExecutionEnvelope({
          spec: fx.spec,
          enterpriseOne: fx.e1,
          branchPlant: fx.plan.branchPlant,
        })
        const check = verifyTransactionExecutionEnvelope({
          persisted: loadedRun.executionEnvelope,
          transactionId: loadedRun.transactionId,
          spec: fx.spec,
          currentEnvelope: sessionEnvelope,
        })
        expect(check.ok).toBe(false)
        if (!check.ok) {
          expect(check.message).toMatch(/missing persisted execution envelope/i)
        }
      }

      const loadedSingle = await loadSingleProjectedRunAsync(
        fx.scope,
        'run-no-env',
        fx.store,
        'live',
      )
      expect(loadedSingle.status).toBe('ok')

      // Malformed non-undefined executionEnvelope MUST fail closed as corrupt
      const badEnvFx = makePlanFixture({ runId: 'run-bad-env' })
      await badEnvFx.store.data.putData(runPlanScopeKey(badEnvFx.scope, 'run-bad-env'), {
        ...badEnvFx.plan,
        executionEnvelope: { bogus: true },
      })
      const badEnvRes = await loadScopeProjectedRunsAsync(badEnvFx.scope, badEnvFx.store, 'reload')
      expect(badEnvRes.status).toBe('corrupt')

      // Mismatched planHash with valid executionEnvelope MUST fail closed as corrupt
      const mismatchFx = makePlanFixture({ runId: 'run-bad-hash' })
      await mismatchFx.store.data.putData(runPlanScopeKey(mismatchFx.scope, 'run-bad-hash'), {
        ...mismatchFx.plan,
        planHash: '0000000000000000',
      })
      const mismatchRes = await loadScopeProjectedRunsAsync(
        mismatchFx.scope,
        mismatchFx.store,
        'reload',
      )
      expect(mismatchRes.status).toBe('corrupt')
    })
  })

  describe('AT1 & AT2 (R6.4e-3b2): binding-refs prerequisite gating and runChildEffect consolidation in executeJournalRun', () => {
    function makeRunnerFixture(
      transaction: TransactionSpec,
      options?: {
        readonly derived?: StackSpec['derived']
        readonly state?: Record<string, unknown>
      },
    ) {
      const fx = createFixture()
      const blobStore = createMemoryBlobStore(fx.env.now)
      const printCalls: string[] = []
      const uploadCalls: unknown[] = []
      const env: StackRuntimeEnv = {
        ...fx.env,
        blobStore: () => blobStore,
        labelPrinter: {
          printZpl: vi.fn(async (req: { readonly zpl: string }) => {
            printCalls.push(req.zpl)
            return { acknowledged: true, copies: 1 }
          }),
        },
      }
      const e1 = {
        user: fx.e1.user,
        client: {
          invoke: vi.fn(async () => ({ jde__status: 'SUCCESS' })),
          uploadMediaObject: vi.fn(async (req: unknown) => {
            uploadCalls.push(req)
            return { status: 'success', sequence: 1, message: 'Uploaded' }
          }),
        },
      } as unknown as EnterpriseOne
      const spec = {
        ...makeSpec(transaction),
        derived: options?.derived ?? {
          derivedOrderId: { $step: 's1.orderId' },
        },
        transactions: { tx: transaction },
      } as unknown as StackSpec
      const invokeQueryStep = vi.fn(async () => ({
        kind: 'replied' as const,
        mode: 'query' as const,
        reply: { jde__status: 'SUCCESS', ok: true },
        extracted: { ok: true },
        outcome: { status: 'success' as const, message: 'OK', rawBody: '{}' },
      }))
      const invokeMutationStep = vi.fn(async () => ({
        kind: 'replied' as const,
        mode: 'mutation' as const,
        reply: { jde__status: 'SUCCESS', ok: true },
        extracted: { ok: true },
        outcome: { status: 'success' as const, message: 'OK', rawBody: '{}' },
      }))
      const hooks = {
        spec,
        transaction,
        e1,
        env,
        blobStore,
        getEvalContext: (stepOutputs: Readonly<Record<string, unknown>>): EvalContext => ({
          state: options?.state ?? {
            pallets: [{ tempId: 'TMP-1', code: 'PLT-1' }],
            palletLines: [{ lineId: 'L1', parentTempId: 'TMP-1', sku: 'SKU-1' }],
          },
          user: fx.e1.user,
          derivedDefs: spec.derived,
          steps: stepOutputs,
        }),
        invokeQueryStep,
        invokeMutationStep,
        onApplyTargetState: vi.fn(),
        onRunUpdated: vi.fn(),
      }
      return {
        ...fx,
        env,
        e1,
        blobStore,
        spec,
        hooks,
        invokeQueryStep,
        invokeMutationStep,
        printCalls,
        uploadCalls,
      }
    }

    it.each([
      {
        name: '$step expression in orchestration inputs (missing stepOutputs)',
        step2: {
          id: 's2',
          label: 'Post Followup',
          kind: 'orchestration' as const,
          binding: 'postPallet',
          inputs: { orderId: { $step: 's1.orderId' } },
        },
        s1Status: 'confirmed' as const,
        stepOutputs: {} as Record<string, unknown>,
      },
      {
        name: '$step expression in orchestration inputs (prerequisite step not confirmed)',
        step2: {
          id: 's2',
          label: 'Post Followup',
          kind: 'orchestration' as const,
          binding: 'postPallet',
          inputs: { orderId: { $step: 's1.orderId' } },
        },
        s1Status: 'pending' as const,
        stepOutputs: { s1: { orderId: 'ORD-1' } } as Record<string, unknown>,
      },
      {
        name: '{{step.s1.orderId}} template in orchestration inputs',
        step2: {
          id: 's2',
          label: 'Post Template Input',
          kind: 'orchestration' as const,
          binding: 'postPallet',
          inputs: { note: { $template: 'Order {{step.s1.orderId}}' } },
        },
        s1Status: 'confirmed' as const,
        stepOutputs: {} as Record<string, unknown>,
      },
      {
        name: '{{step.s1.orderId}} template in mediaUpload keyInputs',
        step2: {
          id: 's2',
          label: 'Upload Photo',
          kind: 'mediaUpload' as const,
          structure: 'GT4312',
          keyInputs: ['{{step.s1.orderId}}'],
          filesStateKey: 'photos',
        },
        s1Status: 'confirmed' as const,
        stepOutputs: {} as Record<string, unknown>,
      },
      {
        name: '{{step.s1.orderId}} template in printLabel zplTemplate',
        step2: {
          id: 's2',
          label: 'Print Order Label',
          kind: 'printLabel' as const,
          zplTemplate: '^XA^FO20,20^FD{{step.s1.orderId}}^FS^XZ',
        },
        s1Status: 'confirmed' as const,
        stepOutputs: {} as Record<string, unknown>,
      },
      {
        name: '$derived expression referencing $step in orchestration inputs',
        step2: {
          id: 's2',
          label: 'Post Derived Followup',
          kind: 'orchestration' as const,
          binding: 'postPallet',
          inputs: { orderRef: { $derived: 'derivedOrderId' } },
        },
        s1Status: 'confirmed' as const,
        stepOutputs: {} as Record<string, unknown>,
      },
      {
        name: 'forEach.parentStepId when parent step is not confirmed even if stepOutputs has partial idMap',
        step2: {
          id: 's2',
          label: 'Post Child Lines',
          kind: 'forEach' as const,
          rowsPath: 'palletLines',
          itemKeyFields: ['lineId'],
          parentStepId: 's1',
          parentKeyField: 'parentTempId',
          binding: 'postLine',
          inputs: { parentLpn: { $item: '__parentServerId' }, sku: { $item: 'sku' } },
        },
        s1Status: 'rejected' as const,
        stepOutputs: { s1: { idMap: { 'TMP-1': 'SRV-1' }, units: [] } } as Record<string, unknown>,
      },
    ])(
      'halts paused_unconfirmed with zero dispatches for $name',
      async ({ step2, s1Status, stepOutputs }) => {
        const transaction: TransactionSpec = {
          label: 'Gated Saga',
          steps: [
            {
              id: 's1',
              label: 'Create Header',
              kind: 'orchestration',
              binding: 'postHeader',
              inputs: { orderNo: 'PO-1' },
            },
            step2,
          ],
        }
        const fx = makeRunnerFixture(transaction)
        const blobId =
          step2.kind === 'mediaUpload'
            ? await fx.blobStore.put(
                { fileName: 'a.jpg', mimeType: 'image/jpeg', bytes: new Uint8Array([1, 2, 3]) },
                { runId: 'run-gate', stepId: 's2', attachmentIndex: 0 },
              )
            : undefined
        const plan = buildPersistedRunPlan({
          runId: 'run-gate',
          spec: fx.spec,
          executionEnvelope: buildTransactionExecutionEnvelope({
            spec: fx.spec,
            enterpriseOne: {
              user: { userId: 'OP1', environment: 'JDV920' },
              client: { invoke: async () => ({}) },
            },
            transactionId: 'tx',
            transaction,
          }),
          transactionId: 'tx',
          transaction,
          evalContext: {
            state: fx.spec.initialState,
            user: { userId: 'OP1', environment: 'JDV920' },
          },
          blobRefs:
            blobId !== undefined
              ? [
                  {
                    stepId: 's2',
                    attachmentIndex: 0,
                    blobId,
                    fileName: 'a.jpg',
                    mimeType: 'image/jpeg',
                  },
                ]
              : [],
          initialStatus: 'running',
          now: fx.env.now(),
        })
        const { run: initial } = await createRunPlanAsync(plan, fx.env)
        const seededRun = updateJournalStep(
          initial,
          0,
          { status: s1Status, attempts: 1 },
          { currentStepIndex: 1, stepOutputs },
          fx.env.now(),
        )

        const result = await executeJournalRun(seededRun, { ...fx.hooks, plan })
        expect(result.status).toBe('paused_unconfirmed')
        expect(result.currentStepIndex).toBe(1)
        expect(result.steps[1]?.status).toBe('uncertain')
        expect(result.steps[1]?.message).toContain('s1')
        expect(fx.invokeMutationStep).not.toHaveBeenCalled()
        expect(fx.invokeQueryStep).not.toHaveBeenCalled()
        expect(fx.printCalls).toHaveLength(0)
        expect(fx.uploadCalls).toHaveLength(0)
      },
    )

    it('short-circuits retained confirmed orchestration and mediaUpload receipts via runChildEffect with zero remote dispatches and preserves blockingToken on blob claim conflict', async () => {
      const transaction: TransactionSpec = {
        label: 'Orchestration + MediaUpload',
        steps: [
          {
            id: 's1',
            label: 'Create Header',
            kind: 'orchestration',
            binding: 'postHeader',
            inputs: { orderNo: 'PO-77' },
          },
          {
            id: 's2',
            label: 'Attach Photo',
            kind: 'mediaUpload',
            structure: 'GT4312',
            keyInputs: [{ $step: 's1.docNo' }],
            filesStateKey: 'photos',
          },
        ],
      }
      const fx = makeRunnerFixture(transaction)
      const blobId = await fx.blobStore.put(
        { fileName: 'dock.jpg', mimeType: 'image/jpeg', bytes: new Uint8Array([7, 8, 9]) },
        { runId: 'run-idemp', stepId: 's2', attachmentIndex: 0 },
      )
      const idempPlan = buildPersistedRunPlan({
        runId: 'run-idemp',
        spec: fx.spec,
        executionEnvelope: buildTransactionExecutionEnvelope({
          spec: fx.spec,
          enterpriseOne: {
            user: { userId: 'OP1', environment: 'JDV920' },
            client: { invoke: async () => ({}) },
          },
          transactionId: 'tx',
          transaction,
        }),
        transactionId: 'tx',
        transaction,
        evalContext: {
          state: fx.spec.initialState,
          user: { userId: 'OP1', environment: 'JDV920' },
        },
        blobRefs: [
          {
            stepId: 's2',
            attachmentIndex: 0,
            blobId,
            fileName: 'dock.jpg',
            mimeType: 'image/jpeg',
          },
        ],
        initialStatus: 'running',
        now: fx.env.now(),
      })
      const committed = await createRunPlanAsync(idempPlan, fx.env)
      const scope = journalRunEffectScope(committed.run)

      // Seed retained 'confirmed' receipts for BOTH s1 and s2 blob before executeJournalRun runs
      await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(scope, 'run-idemp', 's1'),
        attemptId: 'att-s1-prev',
        status: 'confirmed',
        output: {
          reply: { jde__status: 'SUCCESS', docNo: 'DOC-77' },
          extracted: { docNo: 'DOC-77' },
          stepOutput: { jde__status: 'SUCCESS', docNo: 'DOC-77', value: { docNo: 'DOC-77' } },
        },
        message: 'Already confirmed header',
        nowMs: fx.env.now(),
      })
      await seedClaim({
        store: fx.store,
        scopeKey: transactionBlobScopeKey(scope, 'run-idemp', 's2', 0, blobId),
        attemptId: 'att-blob-prev',
        status: 'confirmed',
        output: { uploaded: true, sequence: 1 },
        message: 'Already uploaded blob',
        nowMs: fx.env.now(),
      })

      const finished = await executeJournalRun(committed.run, { ...fx.hooks, plan: idempPlan })
      expect(finished.status).toBe('completed')
      expect(finished.stepOutputs['s1']).toEqual({
        jde__status: 'SUCCESS',
        docNo: 'DOC-77',
        value: { docNo: 'DOC-77' },
      })
      expect(finished.blobRefs[0]?.uploaded).toBe(true)
      expect(await fx.blobStore.get(blobId)).toBeUndefined()
      expect(fx.invokeMutationStep).not.toHaveBeenCalled()
      expect(fx.uploadCalls).toHaveLength(0)

      // Blocking uncertain blob claim MUST halt paused_unconfirmed with exact blockingToken and intact staged bytes
      const conflictFx = makeRunnerFixture(transaction)
      const cBlobId = await conflictFx.blobStore.put(
        { fileName: 'blocked.jpg', mimeType: 'image/jpeg', bytes: new Uint8Array([4, 5, 6]) },
        { runId: 'run-blob-conflict', stepId: 's2', attachmentIndex: 0 },
      )
      const cPlan = buildPersistedRunPlan({
        runId: 'run-blob-conflict',
        spec: conflictFx.spec,
        executionEnvelope: buildTransactionExecutionEnvelope({
          spec: conflictFx.spec,
          enterpriseOne: {
            user: { userId: 'OP1', environment: 'JDV920' },
            client: { invoke: async () => ({}) },
          },
          transactionId: 'tx',
          transaction,
        }),
        transactionId: 'tx',
        transaction,
        evalContext: {
          state: conflictFx.spec.initialState,
          user: { userId: 'OP1', environment: 'JDV920' },
        },
        blobRefs: [
          {
            stepId: 's2',
            attachmentIndex: 0,
            blobId: cBlobId,
            fileName: 'blocked.jpg',
            mimeType: 'image/jpeg',
          },
        ],
        initialStatus: 'running',
        now: conflictFx.env.now(),
      })
      const cCreated = await createRunPlanAsync(cPlan, conflictFx.env)
      const cScope = journalRunEffectScope(cCreated.run)
      await seedClaim({
        store: conflictFx.store,
        scopeKey: transactionStepScopeKey(cScope, 'run-blob-conflict', 's1'),
        attemptId: 'att-s1-done',
        status: 'confirmed',
        output: { stepOutput: { docNo: 'DOC-88' } },
        message: 'Confirmed header',
        nowMs: conflictFx.env.now(),
      })
      const cStep1Done = updateJournalStep(
        cCreated.run,
        0,
        { status: 'confirmed', attempts: 1 },
        { currentStepIndex: 1, stepOutputs: { s1: { docNo: 'DOC-88' } } },
        conflictFx.env.now(),
      )
      const blockingRecord = await seedClaim({
        store: conflictFx.store,
        scopeKey: transactionBlobScopeKey(cScope, 'run-blob-conflict', 's2', 0, cBlobId),
        attemptId: 'att-blob-uncertain',
        status: 'uncertain',
        message: 'Upload timed out in prior tab',
        nowMs: conflictFx.env.now(),
      })

      const halted = await executeJournalRun(cStep1Done, { ...conflictFx.hooks, plan: cPlan })
      expect(halted.status).toBe('paused_unconfirmed')
      expect(halted.steps[1]?.status).toBe('uncertain')
      expect(halted.steps[1]?.attemptId).toBe(blockingRecord.attemptId)
      expect(halted.steps[1]?.revision).toBe(blockingRecord.revision)
      expect(halted.steps[1]?.scopeKey).toBe(blockingRecord.scopeKey)
      expect(halted.blobRefs[0]?.status).toBe('uncertain')
      expect(halted.blobRefs[0]?.attemptId).toBe(blockingRecord.attemptId)
      expect(halted.blobRefs[0]?.revision).toBe(blockingRecord.revision)
      expect(await conflictFx.blobStore.get(cBlobId)).toBeDefined()
      expect(conflictFx.uploadCalls).toHaveLength(0)
    })
  })

  describe('A10-1b: per-run orphan quarantine and cleanup order', () => {
    it('AT2: quarantines orphaned blocking claim per-run without failing healthy sibling run in the same scope', async () => {
      const fx = makePlanFixture({ runId: 'run-good', createdAt: 1_000 })
      await persistRunPlanOnceAsync(fx.plan, fx.store)
      await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, 'run-orphan', 'createHeader'),
        attemptId: 'att-orphan-1',
        status: 'uncertain',
        message: 'Orphaned claim without plan',
        nowMs: 2_000,
      })

      const res = await loadScopeProjectedRunsAsync(fx.scope, fx.store, 'reload')
      expect(res.status).toBe('ok')
      if (res.status === 'ok') {
        const good = res.runs.find((r) => r.runId === 'run-good')
        const orphan = res.runs.find((r) => r.runId === 'run-orphan')
        expect(good?.runId).toBe('run-good')
        expect(res.plans['run-good']?.planHash).toBe(fx.plan.planHash)
        expect(res.plans['run-orphan']).toBeUndefined()
        expect(res.orphans).toHaveLength(1)
        expect(res.orphans[0]?.runId).toBe('run-orphan')
        expect(orphan?.status).toBe('paused_unconfirmed')
        expect(orphan?.steps[0]?.status).toBe('uncertain')
        expect(orphan?.steps[0]?.message).toContain('Orphaned')
      }
    })

    it('enforces CAS head state machine transitions, monotonic epoch, and assertRunHeadRunningAsync fencing', async () => {
      const fx = makePlanFixture({ runId: 'run-head-fsm' })
      expect(await readRunHeadAsync(fx.scope, 'run-head-fsm', fx.store)).toBeNull()
      await expect(
        assertRunHeadRunningAsync(fx.scope, 'run-head-fsm', undefined, fx.store),
      ).rejects.toBeInstanceOf(AttemptConflictError)

      // Illegal initial transitions fail closed
      await expect(
        transitionRunHeadAsync(fx.scope, 'run-head-fsm', 'completed', fx.store, 1_000),
      ).rejects.toBeInstanceOf(AttemptConflictError)
      await expect(
        transitionRunHeadAsync(fx.scope, 'run-head-fsm', 'discarded', fx.store, 1_000),
      ).rejects.toBeInstanceOf(AttemptConflictError)
      await expect(
        transitionRunHeadAsync(fx.scope, 'run-head-fsm', 'gc', fx.store, 1_000),
      ).rejects.toBeInstanceOf(AttemptConflictError)

      // A missing head is never resurrected as running, and the refusal writes nothing
      await expect(
        transitionRunHeadAsync(fx.scope, 'run-head-fsm', 'running', fx.store, 1_000),
      ).rejects.toBeInstanceOf(AttemptConflictError)
      expect(await readRunHeadAsync(fx.scope, 'run-head-fsm', fx.store)).toBeNull()

      // initRunHeadOnceAsync (epoch 1) -> running (epoch 2)
      const t1 = await initRunHeadOnceAsync(fx.scope, 'run-head-fsm', 1, 1_010, fx.store)
      expect(t1.head).toEqual({ epoch: 1, state: 'running', updatedAtMs: 1_010 })
      const ok1 = await assertRunHeadRunningAsync(fx.scope, 'run-head-fsm', 1, fx.store)
      expect(ok1.head.epoch).toBe(1)
      await expect(
        assertRunHeadRunningAsync(fx.scope, 'run-head-fsm', 2, fx.store),
      ).rejects.toBeInstanceOf(AttemptConflictError)

      // Stale ifMatch or wrong expectedEpoch is rejected
      await expect(
        transitionRunHeadAsync(fx.scope, 'run-head-fsm', 'running', fx.store, 1_015, {
          ifMatch: 'stale-rev',
        }),
      ).rejects.toBeInstanceOf(AttemptConflictError)
      await expect(
        transitionRunHeadAsync(fx.scope, 'run-head-fsm', 'running', fx.store, 1_015, {
          expectedEpoch: 99,
        }),
      ).rejects.toBeInstanceOf(AttemptConflictError)

      const t2 = await transitionRunHeadAsync(
        fx.scope,
        'run-head-fsm',
        'running',
        fx.store,
        1_020,
        {
          expectedEpoch: 1,
        },
      )
      expect(t2.head.epoch).toBe(2)

      // running -> discarding (epoch 3) fences out assertRunHeadRunningAsync and refuses -> running
      const t3 = await transitionRunHeadAsync(
        fx.scope,
        'run-head-fsm',
        'discarding',
        fx.store,
        1_030,
      )
      expect(t3.head).toEqual({ epoch: 3, state: 'discarding', updatedAtMs: 1_030 })
      await expect(
        assertRunHeadRunningAsync(fx.scope, 'run-head-fsm', undefined, fx.store),
      ).rejects.toBeInstanceOf(AttemptConflictError)
      await expect(
        transitionRunHeadAsync(fx.scope, 'run-head-fsm', 'running', fx.store, 1_035),
      ).rejects.toBeInstanceOf(AttemptConflictError)

      // discarding -> discarded (epoch 4) -> gc (epoch 5), refusing -> running at every step
      const t4 = await transitionRunHeadAsync(
        fx.scope,
        'run-head-fsm',
        'discarded',
        fx.store,
        1_040,
      )
      expect(t4.head.epoch).toBe(4)
      await expect(
        transitionRunHeadAsync(fx.scope, 'run-head-fsm', 'running', fx.store, 1_045),
      ).rejects.toBeInstanceOf(AttemptConflictError)
      const t5 = await transitionRunHeadAsync(fx.scope, 'run-head-fsm', 'gc', fx.store, 1_050)
      expect(t5.head.epoch).toBe(5)
      await expect(
        transitionRunHeadAsync(fx.scope, 'run-head-fsm', 'running', fx.store, 1_055),
      ).rejects.toBeInstanceOf(AttemptConflictError)

      // completed -> gc is legal, completed -> running is forbidden
      await initRunHeadOnceAsync(fx.scope, 'run-head-done', 1, 2_000, fx.store)
      const tc = await transitionRunHeadAsync(
        fx.scope,
        'run-head-done',
        'completed',
        fx.store,
        2_010,
      )
      expect(tc.head.epoch).toBe(2)
      await expect(
        transitionRunHeadAsync(fx.scope, 'run-head-done', 'running', fx.store, 2_015),
      ).rejects.toBeInstanceOf(AttemptConflictError)
      const tgc = await transitionRunHeadAsync(fx.scope, 'run-head-done', 'gc', fx.store, 2_020)
      expect(tgc.head.epoch).toBe(3)

      // Corrupt head returns 'corrupt' and fails closed
      await fx.casKv.cas(`d/${runHeadScopeKey(fx.scope, 'run-head-corrupt')}`, null, '{bad')
      expect(await readRunHeadAsync(fx.scope, 'run-head-corrupt', fx.store)).toBe('corrupt')
      await expect(
        assertRunHeadRunningAsync(fx.scope, 'run-head-corrupt', undefined, fx.store),
      ).rejects.toBeInstanceOf(AttemptConflictError)
    })

    // The guarantee evidence map pins this title. A11-1a reversed the order: the plan goes FIRST.
    it('AT3: cleanupTerminalRunRecordsAsync releases terminal claims FIRST, deletes sub-records SECOND, and deletes plan LAST', async () => {
      const fx = makePlanFixture({ runId: 'run-order', createdAt: 1_000 })
      await persistRunPlanOnceAsync(fx.plan, fx.store)
      await putLocalStepReceiptAsync(
        fx.scope,
        'run-order',
        'checkFresh',
        { status: 'confirmed', output: { fresh: true }, updatedAtMs: 1_050 },
        fx.store,
      )
      await seedClaim({
        store: fx.store,
        scopeKey: transactionStepScopeKey(fx.scope, 'run-order', 'createHeader'),
        attemptId: 'att-order-1',
        status: 'confirmed',
        output: { docNo: 'DOC-ORD' },
        nowMs: 1_100,
      })

      const events: string[] = []
      const planKey = runPlanScopeKey(fx.scope, 'run-order')
      const origClear = fx.store.clear.bind(fx.store)
      const origDeleteData = fx.store.data.deleteData.bind(fx.store.data)
      vi.spyOn(fx.store, 'clear').mockImplementation(async (scopeKey, expectedRevision, opts) => {
        events.push(`clear:${scopeKey}`)
        return origClear(scopeKey, expectedRevision, opts)
      })
      vi.spyOn(fx.store.data, 'deleteData').mockImplementation(async (key, opts) => {
        events.push(key === planKey ? `delete-plan:${key}` : `delete-sub:${key}`)
        return origDeleteData(key, opts)
      })

      const first = await cleanupTerminalRunRecordsAsync(fx.scope, 'run-order', fx.store, fx.env)
      expect(first.deletedPlan).toBe(true)
      expect(first.releasedClaims).toBe(1)
      expect(events[0]).toBe(`delete-plan:${planKey}`)
      expect(events[1]).toMatch(/^clear:/)
      const firstSubIdx = events.findIndex((e) => e.startsWith('delete-sub:'))
      const lastClearIdx = events.findLastIndex((e) => e.startsWith('clear:'))
      expect(lastClearIdx).toBeGreaterThan(0)
      expect(firstSubIdx).toBeGreaterThan(lastClearIdx)

      const second = await cleanupTerminalRunRecordsAsync(fx.scope, 'run-order', fx.store, fx.env)
      expect(second).toEqual({ deletedPlan: false, deletedSubRecords: 0, releasedClaims: 0 })
    })
  })

  describe('A11-1a: plan-first, head-last terminal cleanup', () => {
    const RUN = 'run-term'

    /** A completed run at the point cleanup starts: plan, claim, sub-records and a `gc` head. */
    async function seedTerminalRun() {
      const fx = makePlanFixture({ runId: RUN, createdAt: 1_000 })
      await persistRunPlanOnceAsync(fx.plan, fx.store)
      await initRunHeadOnceAsync(fx.scope, RUN, 1, 1_010, fx.store)
      await putLocalStepReceiptAsync(
        fx.scope,
        RUN,
        'checkFresh',
        { status: 'confirmed', output: { fresh: true }, updatedAtMs: 1_050 },
        fx.store,
      )
      await persistUnitManifestOnceAsync(
        fx.scope,
        RUN,
        'createPallets',
        [{ unitKey: 'u1', resolvedInputs: {}, mappedPayload: {} }],
        fx.store,
      )
      const claimKey = transactionStepScopeKey(fx.scope, RUN, 'createHeader')
      await seedClaim({
        store: fx.store,
        scopeKey: claimKey,
        attemptId: 'att-term',
        status: 'confirmed',
        output: { docNo: 'DOC-T' },
        nowMs: 1_100,
      })
      await transitionRunHeadAsync(fx.scope, RUN, 'completed', fx.store, 1_200)
      await transitionRunHeadAsync(fx.scope, RUN, 'gc', fx.store, 1_210)
      const keys = {
        plan: runPlanScopeKey(fx.scope, RUN),
        claim: claimKey,
        local: runLocalStepScopeKey(fx.scope, RUN, 'checkFresh'),
        units: runUnitManifestScopeKey(fx.scope, RUN, 'createPallets'),
        head: runHeadScopeKey(fx.scope, RUN),
      }
      return { ...fx, keys }
    }

    /** Records each committed removal; every removal attempted after the first `crashAfter` throws. */
    function spyRemovals(
      store: ReturnType<typeof createFixture>['store'],
      crashAfter = Number.POSITIVE_INFINITY,
    ) {
      const removed: string[] = []
      const origClear = store.clear.bind(store)
      const origDelete = store.data.deleteData.bind(store.data)
      let attempts = 0
      const guard = () => {
        attempts += 1
        if (attempts > crashAfter) {
          throw new Error('tab closed mid-cleanup')
        }
      }
      vi.spyOn(store, 'clear').mockImplementation(async (scopeKey, revision, opts) => {
        guard()
        await origClear(scopeKey, revision, opts)
        removed.push(scopeKey)
      })
      vi.spyOn(store.data, 'deleteData').mockImplementation(async (key, opts) => {
        guard()
        await origDelete(key, opts)
        removed.push(key)
      })
      return removed
    }

    it('AT1: deletes the plan FIRST, then claims and non-head sub-records, and the terminal head LAST', async () => {
      const fx = await seedTerminalRun()
      const removed = spyRemovals(fx.store)

      const first = await cleanupTerminalRunRecordsAsync(fx.scope, RUN, fx.store, fx.env)
      expect(first).toEqual({ deletedPlan: true, deletedSubRecords: 3, releasedClaims: 1 })
      expect(removed[0]).toBe(fx.keys.plan)
      expect(removed.at(-1)).toBe(fx.keys.head)
      expect([...removed].sort()).toEqual(Object.values(fx.keys).sort())

      const second = await cleanupTerminalRunRecordsAsync(fx.scope, RUN, fx.store, fx.env)
      expect(second).toEqual({ deletedPlan: false, deletedSubRecords: 0, releasedClaims: 0 })
    })

    it('AT2: a crash after any number of removals never reloads as resumable and never loses the head early', async () => {
      for (let crashAfter = 0; crashAfter < 5; crashAfter += 1) {
        const fx = await seedTerminalRun()
        const removed = spyRemovals(fx.store, crashAfter)
        await expect(
          cleanupTerminalRunRecordsAsync(fx.scope, RUN, fx.store, fx.env),
        ).rejects.toThrow('tab closed mid-cleanup')
        // Sub-records go in parallel, so one may still be committing when another rejects
        await vi.waitFor(() => expect(removed).toHaveLength(crashAfter))
        vi.restoreAllMocks()

        const head = await readRunHeadAsync(fx.scope, RUN, fx.store)
        expect(head && head !== 'corrupt' ? head.head.state : 'missing').toBe('gc')
        const reloaded = await loadScopeProjectedRunsAsync(fx.scope, fx.store, 'reload')
        const statuses = reloaded.status === 'ok' ? reloaded.runs.map((r) => r.status) : ['corrupt']
        expect(statuses).toEqual(crashAfter === 0 ? ['discarded'] : [])

        // The next cleanup finishes whatever the crash left behind
        await cleanupTerminalRunRecordsAsync(fx.scope, RUN, fx.store, fx.env)
        expect(await fx.store.data.listData(fx.keys.plan)).toEqual([])
        expect(await fx.store.read(fx.keys.claim)).toBeNull()
      }
    })
  })

  describe('A10-6a: immutable run plan freeze (clock, transitive derived, tagSpecs, planHash, plan.steps authority)', () => {
    function makeFreezeSpec(): { readonly spec: StackSpec; readonly tx: TransactionSpec } {
      const tx: TransactionSpec = {
        label: 'Freeze Clock Derived Tag Tx',
        offlineQueueable: true,
        steps: [
          {
            id: 'postFrozen',
            label: 'Post Frozen Step',
            kind: 'orchestration',
            binding: 'postHeader',
            inputs: {
              isoDate: { $today: {} },
              nextDay: { $today: { offsetDays: 1 } },
              tmplDate: { $template: 'D:{{today}}' },
              chainVal: { $derived: 'd1' },
              strictVal: { $tag: 'strictScale' },
            },
          },
        ],
      }
      const spec = {
        ...makeSpec(tx),
        tags: {
          dockScale: { label: 'Dock Scale', mode: 'read', requireGoodQuality: false },
          strictScale: { label: 'Strict Scale', mode: 'read', requireGoodQuality: true },
          unusedTag: { label: 'Unused Tag', mode: 'read', requireGoodQuality: false },
        },
        derived: {
          d1: { $template: 'CHAIN-{{derived.d2}}-{{today}}' },
          d2: { $template: 'W={{tag.dockScale}}' },
          unusedDerived: { $template: 'UNUSED' },
        },
        transactions: { freezeTx: tx },
      } as unknown as StackSpec
      return { spec, tx }
    }

    it('AT1: freezes clock (plan.createdAt), transitive derived chain (d1 -> d2), and referenced tagSpecs against live clock and spec drift', async () => {
      vi.useFakeTimers()
      try {
        const frozenNow = new Date(2026, 12 - 1, 20, 12, 0, 0).getTime()
        vi.setSystemTime(frozenNow)

        const { spec, tx } = makeFreezeSpec()
        const { store, e1 } = createFixture()
        const scope: EffectScopeInput = { stackId: spec.meta.id, branchPlant: '00030' }
        const sessionEnv = buildSessionExecutionEnvelope({
          spec,
          enterpriseOne: e1,
          branchPlant: '00030',
        })
        const executionEnvelope = buildTransactionExecutionEnvelope({
          envelope: sessionEnv,
          spec,
          transactionId: 'freezeTx',
          transaction: tx,
        })
        const evalContext: EvalContext = {
          state: {},
          user: e1.user,
          tags: {
            dockScale: { value: 42.5, quality: 'uncertain', timestamp: frozenNow },
            strictScale: { value: 99.9, quality: 'bad', timestamp: frozenNow },
            unusedTag: { value: 7, quality: 'good', timestamp: frozenNow },
          },
          tagSpecs: spec.tags,
          derivedDefs: spec.derived,
        }

        const plan = buildPersistedRunPlan({
          runId: 'run-freeze-at1',
          spec,
          transactionId: 'freezeTx',
          transaction: tx,
          executionEnvelope,
          evalContext,
          initialStatus: 'queued',
          branchPlant: '00030',
          now: frozenNow,
        })

        // Persist and reload to verify JSON round-trip preserves frozen derived & tag specs
        await persistRunPlanOnceAsync(plan, store)
        const reloaded = await loadSingleProjectedRunAsync(scope, 'run-freeze-at1', store, 'reload')
        expect(reloaded.status).toBe('ok')
        if (reloaded.status !== 'ok') {
          throw new Error('Expected ok reloaded plan')
        }
        const loadedPlan = reloaded.plan

        // Advance live wall clock to 2026-12-25 AND mutate live spec derived/tags
        const driftedNow = new Date(2026, 12 - 1, 25, 12, 0, 0).getTime()
        vi.setSystemTime(driftedNow)
        const driftedSpec = {
          ...spec,
          derived: {
            d1: { $template: 'DRIFTED-{{derived.d2}}' },
            d2: { $template: 'MUTATED' },
          },
          tags: {
            dockScale: { label: 'Dock Scale', mode: 'read', requireGoodQuality: true },
            strictScale: { label: 'Strict Scale', mode: 'read', requireGoodQuality: false },
          },
        } as unknown as StackSpec

        // 1. Evaluate with NO meta: strictly uses frozen clock, frozen derived chain, frozen tagSpecs
        const frozenCtx = buildFrozenEvalContext(loadedPlan, {})
        expect(evaluateExpr({ $today: {} }, frozenCtx)).toBe('2026-12-20')
        expect(evaluateExpr({ $today: { offsetDays: 1 } }, frozenCtx)).toBe('2026-12-21')
        expect(evaluateText({ $template: 'D:{{today}}' }, frozenCtx)).toBe('D:2026-12-20')
        expect(evaluateExpr({ $derived: 'd1' }, frozenCtx)).toBe('CHAIN-W=42.5-2026-12-20')
        expect(evaluateExpr({ $tag: 'dockScale' }, frozenCtx)).toBe(42.5)
        expect(evaluateExpr({ $tag: 'strictScale' }, frozenCtx)).toBeNull()
        expect(evaluateExpr({ $derived: 'unusedDerived' }, frozenCtx)).toBeUndefined()

        // 2. Evaluate WITH drifted live spec & drifted clock in meta: frozen plan STILL wins!
        const frozenWithDriftedMeta = buildFrozenEvalContext(
          loadedPlan,
          {},
          {
            ...driftedSpec,
            now: new Date(driftedNow),
          },
        )
        expect(evaluateExpr({ $today: {} }, frozenWithDriftedMeta)).toBe('2026-12-20')
        expect(evaluateText({ $template: 'D:{{today}}' }, frozenWithDriftedMeta)).toBe(
          'D:2026-12-20',
        )
        expect(evaluateExpr({ $derived: 'd1' }, frozenWithDriftedMeta)).toBe(
          'CHAIN-W=42.5-2026-12-20',
        )
        expect(evaluateExpr({ $tag: 'dockScale' }, frozenWithDriftedMeta)).toBe(42.5)
        expect(evaluateExpr({ $tag: 'strictScale' }, frozenWithDriftedMeta)).toBeNull()

        // 3. Malformed frozenDerivedDefs or frozenTagSpecs in persisted storage fails closed as corrupt
        const badDerivedKey = runPlanScopeKey(scope, 'run-bad-frozen-derived')
        await store.data.putData(badDerivedKey, {
          ...plan,
          runId: 'run-bad-frozen-derived',
          frozenDerivedDefs: 'not-a-record',
        })
        expect(
          (await loadSingleProjectedRunAsync(scope, 'run-bad-frozen-derived', store, 'reload'))
            .status,
        ).toBe('corrupt')
        const badTagsKey = runPlanScopeKey(scope, 'run-bad-frozen-tags')
        await store.data.putData(badTagsKey, {
          ...plan,
          runId: 'run-bad-frozen-tags',
          frozenTagSpecs: { dockScale: 'not-a-tag-spec' },
        })
        expect(
          (await loadSingleProjectedRunAsync(scope, 'run-bad-frozen-tags', store, 'reload')).status,
        ).toBe('corrupt')
      } finally {
        vi.useRealTimers()
      }
    })

    it('AT2: invalidates computeTransactionPlanHash when a transitively referenced derived expression or referenced tagSpec changes, while ignoring unreferenced entries', () => {
      const { spec, tx } = makeFreezeSpec()
      const baseHash = computeTransactionPlanHash(spec, 'freezeTx', tx)

      // Mutating transitively referenced derived.d2 MUST change planHash
      const changedTransitiveDerived = {
        ...spec,
        derived: {
          ...spec.derived,
          d2: { $template: 'W={{tag.dockScale}}-v2' },
        },
      } as unknown as StackSpec
      expect(computeTransactionPlanHash(changedTransitiveDerived, 'freezeTx', tx)).not.toBe(
        baseHash,
      )

      // Mutating referenced tagSpec (via transitive d2) MUST change planHash
      const changedTransitiveTag = {
        ...spec,
        tags: {
          ...spec.tags,
          dockScale: { label: 'Dock Scale', mode: 'read', requireGoodQuality: true },
        },
      } as unknown as StackSpec
      expect(computeTransactionPlanHash(changedTransitiveTag, 'freezeTx', tx)).not.toBe(baseHash)

      // Mutating directly referenced tagSpec MUST change planHash
      const changedDirectTag = {
        ...spec,
        tags: {
          ...spec.tags,
          strictScale: { label: 'Strict Scale', mode: 'read', requireGoodQuality: false },
        },
      } as unknown as StackSpec
      expect(computeTransactionPlanHash(changedDirectTag, 'freezeTx', tx)).not.toBe(baseHash)

      // Mutating unreferenced derived or tag MUST NOT change planHash
      const changedUnreferenced = {
        ...spec,
        derived: { ...spec.derived, unusedDerived: { $template: 'CHANGED-UNUSED' } },
        tags: {
          ...spec.tags,
          unusedTag: { label: 'Changed Unused', mode: 'read', requireGoodQuality: true },
        },
      } as unknown as StackSpec
      expect(computeTransactionPlanHash(changedUnreferenced, 'freezeTx', tx)).toBe(baseHash)
    })

    it('AT3: executeJournalRun iterates plan.steps as single authority by planStep.stepId and halts cleanly when a planned step is missing', async () => {
      const stepA: TransactionSpec['steps'][number] = {
        id: 'stepA',
        label: 'Step A',
        kind: 'orchestration',
        binding: 'postHeader',
        inputs: { tag: 'A' },
      }
      const stepB: TransactionSpec['steps'][number] = {
        id: 'stepB',
        label: 'Step B',
        kind: 'orchestration',
        binding: 'postPallet',
        inputs: { tag: 'B' },
      }
      // Plan was built with order [stepB, stepA], while live transaction.steps has [stepA, stepB]
      const planTx: TransactionSpec = { label: 'Plan Order Tx', steps: [stepB, stepA] }
      const reorderedTx: TransactionSpec = { label: 'Plan Order Tx', steps: [stepA, stepB] }

      const fx = createFixture()
      const blobStore = createMemoryBlobStore(fx.env.now)
      const spec = {
        ...makeSpec(reorderedTx),
        transactions: { orderTx: reorderedTx },
      } as unknown as StackSpec
      const plan = buildPersistedRunPlan({
        runId: 'run-plan-order',
        spec,
        executionEnvelope: buildTransactionExecutionEnvelope({
          spec,
          enterpriseOne: fx.e1,
          transactionId: 'orderTx',
          transaction: planTx,
        }),
        transactionId: 'orderTx',
        transaction: planTx,
        evalContext: { state: {}, user: fx.e1.user },
        initialStatus: 'running',
        now: fx.env.now(),
      })
      const { run: initialRun } = await createRunPlanAsync(plan, fx.env)
      const dispatchedOrder: string[] = []
      const invokeMutationStep = vi.fn(async (binding: { readonly name: string }) => {
        dispatchedOrder.push(binding.name)
        return {
          kind: 'replied' as const,
          mode: 'mutation' as const,
          reply: { jde__status: 'SUCCESS', ok: true },
          extracted: { ok: true },
          outcome: { status: 'success' as const, message: 'OK', rawBody: '{}' },
        }
      })

      const finished = await executeJournalRun(initialRun, {
        spec,
        transaction: reorderedTx,
        plan,
        e1: fx.e1,
        env: fx.env,
        blobStore,
        getEvalContext: (stepOutputs) => buildFrozenEvalContext(plan, stepOutputs),
        invokeQueryStep: vi.fn(),
        invokeMutationStep,
        onApplyTargetState: vi.fn(),
        onRunUpdated: vi.fn(),
      })

      // Round 9 P0-3: executeJournalRun fails closed when persisted plan.steps / planHash
      // does not match the current Stack transaction definition (zero dispatches).
      expect(finished.status).toBe('paused_failed')
      expect(dispatchedOrder).toEqual([])

      // When spec matches planTx, executeJournalRun iterates plan.steps in order cleanly.
      const matchingSpec = {
        ...makeSpec(planTx),
        transactions: { orderTx: planTx },
      } as unknown as StackSpec
      const fxMatch = createFixture()
      const matchingPlan = buildPersistedRunPlan({
        runId: 'run-plan-order-match',
        spec: matchingSpec,
        executionEnvelope: buildTransactionExecutionEnvelope({
          spec: matchingSpec,
          enterpriseOne: fxMatch.e1,
          transactionId: 'orderTx',
          transaction: planTx,
        }),
        transactionId: 'orderTx',
        transaction: planTx,
        evalContext: { state: {}, user: fxMatch.e1.user },
        initialStatus: 'running',
        now: fxMatch.env.now(),
      })
      const { run: matchInitial } = await createRunPlanAsync(matchingPlan, fxMatch.env)
      const matchFinished = await executeJournalRun(matchInitial, {
        spec: matchingSpec,
        transaction: planTx,
        plan: matchingPlan,
        e1: fxMatch.e1,
        env: fxMatch.env,
        blobStore,
        getEvalContext: (stepOutputs) => buildFrozenEvalContext(matchingPlan, stepOutputs),
        invokeQueryStep: vi.fn(),
        invokeMutationStep,
        onApplyTargetState: vi.fn(),
        onRunUpdated: vi.fn(),
      })
      expect(matchFinished.status).toBe('completed')
      expect(dispatchedOrder).toEqual(['ORCH_POST_PLT', 'ORCH_POST_HDR'])

      // Missing step in hooks.transaction.steps halts cleanly with zero remote dispatches
      const missingTx: TransactionSpec = { label: 'Missing Step Tx', steps: [stepA] }
      const fx2 = createFixture()
      const planWithMissing = buildPersistedRunPlan({
        runId: 'run-missing-step',
        spec,
        executionEnvelope: buildTransactionExecutionEnvelope({
          spec,
          enterpriseOne: fx2.e1,
          transactionId: 'orderTx',
          transaction: planTx,
        }),
        transactionId: 'orderTx',
        transaction: planTx,
        evalContext: { state: {}, user: fx2.e1.user },
        initialStatus: 'running',
        now: fx2.env.now(),
      })
      const { run: missingInitial } = await createRunPlanAsync(planWithMissing, fx2.env)
      const invokeMissing = vi.fn()
      const halted = await executeJournalRun(missingInitial, {
        spec,
        transaction: missingTx,
        plan: planWithMissing,
        e1: fx2.e1,
        env: fx2.env,
        blobStore: createMemoryBlobStore(fx2.env.now),
        getEvalContext: (stepOutputs) => buildFrozenEvalContext(planWithMissing, stepOutputs),
        invokeQueryStep: vi.fn(),
        invokeMutationStep: invokeMissing,
        onApplyTargetState: vi.fn(),
        onRunUpdated: vi.fn(),
      })

      expect(halted.status).toBe('paused_failed')
      expect(halted.steps[0]?.status).toBe('rejected')
      expect(halted.steps[0]?.message).toContain('stepB')
      expect(invokeMissing).not.toHaveBeenCalled()
    })
  })

  describe('A11-1b: attestOrphanRunClaimAsync binds the release to scope, run and live token', () => {
    const message = 'Verified in JD Edwards.'
    const runId = 'run-orphan'

    it.each([
      ['tx-step', (s: EffectScopeInput) => transactionStepScopeKey(s, runId, 'createHeader')],
      ['tx-unit', (s: EffectScopeInput) => transactionSubUnitScopeKey(s, runId, 'pallets', 'u1')],
      ['tx-blob', (s: EffectScopeInput) => transactionBlobScopeKey(s, runId, 'photos', 0, 'b1')],
      ['tx-print', (s: EffectScopeInput) => transactionPrintScopeKey(s, runId, 'label')],
    ] as const)('releases an uncertain and a quarantined %s claim', async (_kind, keyOf) => {
      const fx = makePlanFixture()
      const scopeKey = keyOf(fx.scope)
      for (const status of ['uncertain', 'quarantined'] as const) {
        await (status === 'quarantined'
          ? fx.casKv.cas(scopeKey, null, '<<<corrupt claim>>>')
          : seedClaim({ store: fx.store, scopeKey, attemptId: 'att-1', status, nowMs: 2_000 }))
        const token = (await fx.store.read(scopeKey))!
        expect(token.status).toBe(status)
        const verdict = status === 'quarantined' ? 'discard-quarantined' : 'absent'
        await attestOrphanRunClaimAsync(
          fx.scope,
          runId,
          { token, message, verdict },
          fx.store,
          fx.env,
        )
        expect(await fx.store.read(scopeKey)).toBeNull()
      }
    })

    it('rejects omitted or mismatched verdict for uncertain and quarantined claims', async () => {
      const fx = makePlanFixture()
      const uncertainKey = transactionStepScopeKey(fx.scope, runId, 'uncertainStep')
      const uncertain = await seedClaim({
        store: fx.store,
        scopeKey: uncertainKey,
        attemptId: 'att-u',
        status: 'uncertain',
        nowMs: 2_000,
      })
      for (const badVerdict of [undefined, 'discard-quarantined'] as const) {
        await expect(
          attestOrphanRunClaimAsync(
            fx.scope,
            runId,
            { token: uncertain, message, verdict: badVerdict as 'absent' },
            fx.store,
            fx.env,
          ),
        ).rejects.toBeInstanceOf(AttemptConflictError)
      }
      expect(await fx.store.read(uncertainKey)).toEqual(uncertain)

      const quarantinedKey = transactionStepScopeKey(fx.scope, runId, 'quarantinedStep')
      await fx.casKv.cas(quarantinedKey, null, '<<<corrupt claim>>>')
      const quarantined = (await fx.store.read(quarantinedKey))!
      for (const badVerdict of [undefined, 'confirmed', 'absent'] as const) {
        await expect(
          attestOrphanRunClaimAsync(
            fx.scope,
            runId,
            { token: quarantined, message, verdict: badVerdict as 'discard-quarantined' },
            fx.store,
            fx.env,
          ),
        ).rejects.toBeInstanceOf(AttemptConflictError)
      }
      expect(await fx.store.read(quarantinedKey)).toEqual(quarantined)
    })

    it('AT2: refuses blank attestations, foreign or malformed keys, stale tokens, and missing or settled claims', async () => {
      const fx = makePlanFixture()
      const seed = (scopeKey: string, status: 'uncertain' | 'confirmed' = 'uncertain') =>
        seedClaim({ store: fx.store, scopeKey, attemptId: 'att-1', status, nowMs: 2_000 })
      const live = await seed(transactionStepScopeKey(fx.scope, runId, 'createHeader'))
      const otherRun = await seed(transactionStepScopeKey(fx.scope, 'run-other', 'createHeader'))
      const otherScope = await seed(transactionStepScopeKey('other-stack', runId, 'createHeader'))
      const otherKind = await seed(effectScopeKey('script-call', fx.scope, runId, 'createHeader'))
      const extraSegment = await seed(effectScopeKey('tx-step', fx.scope, runId, 'a', 'b'))
      const settled = await seed(transactionStepScopeKey(fx.scope, runId, 'done'), 'confirmed')
      const seeded = [live, otherRun, otherScope, otherKind, extraSegment, settled]

      const refusals = [
        { token: live, message: '  ', verdict: 'absent' as const },
        { token: { ...live, attemptId: ' ' }, message, verdict: 'absent' as const },
        { token: { ...live, revision: ' ' }, message, verdict: 'absent' as const },
        { token: { ...live, attemptId: 'att-stale' }, message, verdict: 'absent' as const },
        { token: { ...live, revision: 'rev-stale' }, message, verdict: 'absent' as const },
        { token: { ...live, scopeKey: '' }, message, verdict: 'absent' as const },
        {
          token: { ...live, scopeKey: transactionStepScopeKey(fx.scope, runId, 'gone') },
          message,
          verdict: 'absent' as const,
        },
        ...[otherRun, otherScope, otherKind, extraSegment, settled].map((token) => ({
          token,
          message,
          verdict: 'absent' as const,
        })),
      ]
      for (const attestation of refusals) {
        await expect(
          attestOrphanRunClaimAsync(fx.scope, runId, attestation, fx.store, fx.env),
        ).rejects.toBeInstanceOf(AttemptConflictError)
      }
      for (const stale of [{ attemptId: 'att-stale' }, { revision: 'rev-stale' }]) {
        const token = { ...live, ...stale }
        await expect(
          attestOrphanRunClaimAsync(
            fx.scope,
            runId,
            { token, message, verdict: 'absent' },
            fx.store,
            fx.env,
          ),
        ).rejects.toThrow('changed or was already released')
      }
      for (const record of seeded) {
        expect(await fx.store.read(record.scopeKey)).toEqual(record)
      }
    })
  })
})
