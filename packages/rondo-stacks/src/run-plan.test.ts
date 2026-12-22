import {
  AttemptConflictError,
  createInProcessDispatchOwnership,
  createJournalStore,
  createMemoryCasKv,
  runDurableEffect,
  type JournalStore,
} from '@tamesystems/durable-effects'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it } from 'vite-plus/test'

import type { StackRuntimeEnv } from './bulk-recovery.ts'
import { evaluateExpr, evaluateText, type EvalContext } from './eval.ts'
import {
  buildSessionExecutionEnvelope,
  buildTransactionExecutionEnvelope,
} from './execution-envelope.ts'
import {
  transactionBlobScopeKey,
  transactionPrintScopeKey,
  transactionStepScopeKey,
  transactionSubUnitScopeKey,
} from './mutation-journal.ts'
import {
  buildFrozenEvalContext,
  buildPersistedRunPlan,
  cleanupTerminalRunRecordsAsync,
  extractStepDependencies,
  loadScopeProjectedRunsAsync,
  loadSingleProjectedRunAsync,
  persistOutputRepairOnceAsync,
  persistRunPlanOnceAsync,
  persistUnitManifestOnceAsync,
  putLocalStepReceiptAsync,
  putRunLifecycleAsync,
  runLifecycleScopeKey,
  runLocalStepScopeKey,
  runOutputRepairScopeKey,
  runPlanScopeKey,
  runUnitManifestScopeKey,
  type PersistedRunPlan,
  type RunPlanUnitManifestItem,
} from './run-plan.ts'
import { effectScopeKey, type EffectScopeInput } from './scope-key.ts'
import type { StackSpec, TransactionSpec } from './spec.ts'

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
      await putRunLifecycleAsync(fx.scope, fx.plan.runId, 'running', 1_020, fx.store)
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
      await putRunLifecycleAsync(fx.scope, fx.plan.runId, 'discarded', 1_030, fx.store)
      const discarded = await loadSingleProjectedRunAsync(fx.scope, fx.plan.runId, fx.store, 'live')
      expect(discarded.status === 'ok' ? discarded.run.status : '').toBe('discarded')
    })
  })

  describe('AT4: fail-closed corruption and orphaned blocking claim detection', () => {
    it('fails closed with { status: "corrupt" } on corrupt JSON at a v2|tx-run|... key', async () => {
      const fx = makePlanFixture()
      const planKey = runPlanScopeKey(fx.scope, 'run-corrupt-json')
      await fx.casKv.cas(planKey, null, '{not valid json')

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
      expect(scopeRes.status).toBe('corrupt')
      if (scopeRes.status === 'corrupt') {
        expect(scopeRes.message).toContain('Orphaned')
      }

      const singleRes = await loadSingleProjectedRunAsync(fx.scope, entry.runId, fx.store, 'reload')
      expect(singleRes.status).toBe('corrupt')
    })

    it('fails closed on quarantined orphaned claim with no parent plan', async () => {
      const fx = makePlanFixture()
      const orphanKey = transactionStepScopeKey(fx.scope, 'orphan-quar', 'createHeader')
      await fx.casKv.cas(orphanKey, null, '<<<corrupt claim>>>')

      const scopeRes = await loadScopeProjectedRunsAsync(fx.scope, fx.store, 'reload')
      expect(scopeRes.status).toBe('corrupt')
      if (scopeRes.status === 'corrupt') {
        expect(scopeRes.message).toContain('Orphaned')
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
      await fx.casKv.cas(runLifecycleScopeKey(fx.scope, 'run-corrupt-sub'), null, '{bad')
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

      // Target run sub-records: state, units, repair, local
      await putRunLifecycleAsync(fx.scope, 'run-1', 'discarded', 1_900, fx.store)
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
      await putRunLifecycleAsync(fx.scope, 'run-10', 'running', 2_050, fx.store)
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
      expect(await fx.store.data.getData(runLifecycleScopeKey(fx.scope, 'run-1'))).toBeNull()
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
      await putRunLifecycleAsync(fx.scope, 'run-partial', 'discarded', 1_500, fx.store)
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
      expect(await fx.store.data.getData(runLifecycleScopeKey(fx.scope, 'run-partial'))).toBeNull()
      expect(
        await fx.store.read(transactionStepScopeKey(fx.scope, 'run-partial', 'createHeader')),
      ).toBeNull()
    })
  })
})
