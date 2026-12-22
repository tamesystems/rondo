import {
  createInProcessDispatchOwnership,
  createJournalStore,
  runDurableEffect,
} from '@tamesystems/durable-effects'
import { createMemoryCasKv } from '@tamesystems/durable-effects/testing'
import { describe, expect, it } from 'vite-plus/test'

import {
  buildForEachProjectedOutput,
  captureProjectedStepOutput,
  projectRun,
  recoverInterruptedRunsAsync,
  resolveBlobStore,
  transactionBlobScopeKey,
  transactionStepScopeKey,
  transactionSubUnitScopeKey,
  type RunClaimInput,
  type StackRuntimeEnv,
} from './core.ts'
import type { EnterpriseOne } from '@tamesystems/rondo-host'
import {
  buildSessionExecutionEnvelope,
  buildTransactionExecutionEnvelope,
} from './execution-envelope.ts'
import {
  buildForEachStepOutput,
  captureTransactionStepOutput,
  transactionPrintScopeKey,
  type JournalSubUnitRecord,
} from './mutation-journal.ts'
import {
  buildPersistedRunPlan,
  putLocalStepReceiptAsync,
  type PersistedRunPlan,
  type PlanBlobRef,
  type RunPlanUnitManifestItem,
} from './run-plan.ts'
import {
  createRunPlanAsync,
  recordOutputRepairAsync,
  stageForEachUnitManifestAsync,
} from './run-store.ts'
import type { StackSpec, TransactionStepSpec } from './spec.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

function makeEnv(nowMs = 1_780_000_000_000): {
  readonly env: StackRuntimeEnv
  readonly casKv: ReturnType<typeof createMemoryCasKv>
  readonly store: ReturnType<typeof createJournalStore>
} {
  const casKv = createMemoryCasKv()
  const store = createJournalStore(casKv, createInProcessDispatchOwnership(), 'strict')
  const base = createMemoryStackRuntimeEnv('r6-4e-journal-proj-test', { effectMode: 'live' })
  return {
    casKv,
    store,
    env: {
      ...base,
      journalStore: store,
      mutationDurability: 'strict',
      now: () => nowMs,
    },
  }
}

function makeUnitManifest(unitKey: string, tempId: string): RunPlanUnitManifestItem {
  return {
    unitKey,
    tempId,
    resolvedInputs: { TempId: tempId },
    mappedPayload: { TempId: tempId },
  }
}

function makeSubUnit(
  unitKey: string,
  tempId: string,
  overrides?: Partial<JournalSubUnitRecord>,
): JournalSubUnitRecord {
  return {
    unitKey,
    tempId,
    status: 'pending',
    attempts: 0,
    resolvedInputs: { TempId: tempId },
    mappedPayload: { TempId: tempId },
    updatedAt: 1_780_000_000_000,
    ...overrides,
  }
}

async function seedPlanAsync(options: {
  readonly specId: string
  readonly runId: string
  readonly transactionId: string
  readonly label: string
  readonly steps: readonly TransactionStepSpec[]
  readonly blobRefs?: readonly PlanBlobRef[]
  readonly now?: number
  readonly env: StackRuntimeEnv
}): Promise<PersistedRunPlan> {
  const now = options.now ?? 1_780_000_000_000
  const transaction = { label: options.label, steps: options.steps }
  const spec: StackSpec = {
    version: 1,
    meta: { id: options.specId, title: options.label },
    initialCard: 'main',
    initialState: {},
    orchestrations: {
      queryFresh: { name: 'ORCH_FRESH', label: 'Fresh', mode: 'query', inputFormat: 'inputs' },
      postMutation: { name: 'ORCH_POST', label: 'Post', mode: 'mutation', inputFormat: 'inputs' },
    },
    transactions: { [options.transactionId]: transaction },
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
  const e1: EnterpriseOne = {
    user: { userId: 'OP1', environment: 'JDV920' },
    client: { invoke: async () => ({ jde__status: 'SUCCESS' }) },
  }
  const sessionEnv = buildSessionExecutionEnvelope({ spec, enterpriseOne: e1 })
  const executionEnvelope = buildTransactionExecutionEnvelope({
    envelope: sessionEnv,
    spec,
    transactionId: options.transactionId,
    transaction,
  })
  const plan = buildPersistedRunPlan({
    runId: options.runId,
    spec,
    transactionId: options.transactionId,
    transaction,
    executionEnvelope,
    evalContext: { state: {}, user: e1.user },
    initialStatus: 'running',
    blobRefs: options.blobRefs ?? [],
    now,
  })
  await createRunPlanAsync(plan, options.env)
  return plan
}

function makeForEachStepSpecs(secondStep?: boolean): readonly TransactionStepSpec[] {
  return [
    {
      id: 'createUnits',
      label: 'Create Units',
      kind: 'forEach',
      rowsPath: 'rows',
      itemKeyFields: ['tempId'],
      binding: 'postMutation',
      inputs: {},
      tempIdField: 'tempId',
      serverIdPath: 'serverId',
    },
    ...(secondStep
      ? [
          {
            id: 'finalize',
            label: 'Finalize',
            kind: 'orchestration' as const,
            binding: 'postMutation',
            inputs: {},
          },
        ]
      : []),
  ]
}

function makeMediaStepSpecs(secondStep?: boolean): readonly TransactionStepSpec[] {
  return [
    {
      id: 'uploadDocs',
      label: 'Upload Attachments',
      kind: 'mediaUpload',
      structure: 'GT4312',
      keyInputs: [],
      filesStateKey: 'files',
    },
    ...(secondStep
      ? [
          {
            id: 'afterUpload',
            label: 'After Upload',
            kind: 'orchestration' as const,
            binding: 'postMutation',
            inputs: {},
          },
        ]
      : []),
  ]
}

function makePlanBlobRef(attachmentIndex: number, blobId: string): PlanBlobRef {
  return {
    stepId: 'uploadDocs',
    attachmentIndex,
    blobId,
    fileName: `photo-${attachmentIndex}.jpg`,
    mimeType: 'image/jpeg',
  }
}

describe('r6-4e-3c1: mutation-journal forEach & mediaUpload recovery delegates to Tier-0 projectRun', () => {
  describe('AT1: forEach sub-unit recovery parity with projectRun', () => {
    it('projects confirmed, pending in-flight, uncertain, and quarantined unit claims with exact projectRun parity and releases only confirmed receipts', async () => {
      const now = 1_780_000_000_000
      const { env, casKv, store } = makeEnv(now)
      const specId = 'proj-fe-mixed'
      const runId = 'run-fe-1'

      const k0 = transactionSubUnitScopeKey(specId, runId, 'createUnits', 'u0')
      const k1 = transactionSubUnitScopeKey(specId, runId, 'createUnits', 'u1')
      const k2 = transactionSubUnitScopeKey(specId, runId, 'createUnits', 'u2')
      const k3 = transactionSubUnitScopeKey(specId, runId, 'createUnits', 'u3')

      const plan = await seedPlanAsync({
        specId,
        runId,
        transactionId: 'tx-foreach',
        label: 'ForEach Transaction',
        steps: makeForEachStepSpecs(true),
        now,
        env,
      })
      const units = [
        makeUnitManifest('u0', 'T0'),
        makeUnitManifest('u1', 'T1'),
        makeUnitManifest('u2', 'T2'),
        makeUnitManifest('u3', 'T3'),
      ]
      await stageForEachUnitManifestAsync(specId, runId, 'createUnits', units, env)

      const c0 = await runDurableEffect({
        store,
        scopeKey: k0,
        payload: { unitKey: 'u0' },
        terminal: 'retain',
        dispatch: async () => ({
          outcome: 'confirmed',
          output: { serverId: 'SRV-0', requiresServerId: true },
          message: 'Unit 0 posted',
        }),
      })
      const c1 = await store.claim({
        scopeKey: k1,
        attemptId: 'att-u1',
        nextRevision: 'rev-u1',
        payload: { unitKey: 'u1' },
        stepIndex: 0,
        steps: [],
        nowMs: now,
      })
      const c2 = await runDurableEffect({
        store,
        scopeKey: k2,
        payload: { unitKey: 'u2' },
        terminal: 'retain',
        dispatch: async () => ({
          outcome: 'uncertain',
          message: 'Gateway dropped for u2',
        }),
      })
      await casKv.cas(k3, null, '{corrupt-unit-json')
      const c3 = (await store.read(k3))!
      expect(c3.status).toBe('quarantined')

      const claims: RunClaimInput[] = [
        {
          target: { kind: 'unit', stepId: 'createUnits', unitKey: 'u0' },
          scopeKey: c0.record.scopeKey,
          attemptId: c0.record.attemptId,
          revision: c0.record.revision,
          status: 'confirmed',
          output: c0.record.output,
          message: c0.record.message,
          updatedAtMs: now,
        },
        {
          target: { kind: 'unit', stepId: 'createUnits', unitKey: 'u1' },
          scopeKey: c1.scopeKey,
          attemptId: c1.attemptId,
          revision: c1.revision,
          status: 'pending',
          updatedAtMs: now,
        },
        {
          target: { kind: 'unit', stepId: 'createUnits', unitKey: 'u2' },
          scopeKey: c2.record.scopeKey,
          attemptId: c2.record.attemptId,
          revision: c2.record.revision,
          status: 'uncertain',
          message: c2.record.message,
          updatedAtMs: now,
        },
        {
          target: { kind: 'unit', stepId: 'createUnits', unitKey: 'u3' },
          scopeKey: c3.scopeKey,
          attemptId: c3.attemptId,
          revision: c3.revision,
          status: 'quarantined',
          message: c3.quarantineReason ?? c3.message,
          updatedAtMs: now,
        },
      ]
      const expected = projectRun(plan, claims, {
        mode: 'reload',
        unitManifests: { createUnits: units },
      })

      const [recovered] = await recoverInterruptedRunsAsync(specId, env)
      expect(recovered).toBeDefined()
      expect(recovered!.status).toBe(expected.status)
      expect(recovered!.stepOutputs['createUnits']).toEqual(expected.stepOutputs['createUnits'])

      const recStep = recovered!.steps[0]!
      const expStep = expected.steps[0]!
      expect(recStep.status).toBe(expStep.status)
      expect(recStep.scopeKey).toBe(expStep.scopeKey)
      expect(recStep.attemptId).toBe(expStep.attemptId)
      expect(recStep.revision).toBe(expStep.revision)
      expect(
        recStep.subUnits?.map((u) => ({
          unitKey: u.unitKey,
          status: u.status,
          serverId: u.serverId,
          scopeKey: u.scopeKey,
          attemptId: u.attemptId,
          revision: u.revision,
          message: u.message,
        })),
      ).toEqual(
        expStep.subUnits?.map((u) => ({
          unitKey: u.unitKey,
          status: u.status,
          serverId: u.serverId,
          scopeKey: u.scopeKey,
          attemptId: u.attemptId,
          revision: u.revision,
          message: u.message,
        })),
      )

      // Active run retains confirmed, pending, uncertain, and quarantined claims under write-once plans.
      expect((await store.read(k0))?.status).toBe('confirmed')
      expect((await store.read(k1))?.status).toBe('pending')
      expect((await store.read(k2))?.status).toBe('uncertain')
      expect((await store.read(k3))?.status).toBe('quarantined')
    })

    it('prioritizes missing-server-id outputRepair over uncertain units and retains receipts on active runs', async () => {
      const now = 1_780_000_000_000
      const { env, store } = makeEnv(now)
      const specId = 'proj-fe-repair'
      const runId = 'run-fe-repair'

      const k0 = transactionSubUnitScopeKey(specId, runId, 'createUnits', 'u0')
      const k1 = transactionSubUnitScopeKey(specId, runId, 'createUnits', 'u1')
      const k2 = transactionSubUnitScopeKey(specId, runId, 'createUnits', 'u2')

      await seedPlanAsync({
        specId,
        runId,
        transactionId: 'tx-foreach',
        label: 'ForEach Transaction',
        steps: makeForEachStepSpecs(true),
        now,
        env,
      })
      await stageForEachUnitManifestAsync(
        specId,
        runId,
        'createUnits',
        [makeUnitManifest('u0', 'T0'), makeUnitManifest('u1', 'T1'), makeUnitManifest('u2', 'T2')],
        env,
      )

      await runDurableEffect({
        store,
        scopeKey: k0,
        payload: { unitKey: 'u0' },
        terminal: 'retain',
        dispatch: async () => ({
          outcome: 'uncertain',
          message: 'u0 timeout',
        }),
      })
      const c1 = await runDurableEffect({
        store,
        scopeKey: k1,
        payload: { unitKey: 'u1' },
        terminal: 'retain',
        dispatch: async () => ({
          outcome: 'confirmed',
          output: { requiresServerId: true },
        }),
      })
      await runDurableEffect({
        store,
        scopeKey: k2,
        payload: { unitKey: 'u2' },
        terminal: 'retain',
        dispatch: async () => ({
          outcome: 'confirmed',
          output: { serverId: 'SRV-2', requiresServerId: true },
        }),
      })

      const [recovered] = await recoverInterruptedRunsAsync(specId, env)
      expect(recovered?.status).toBe('paused_unconfirmed')
      const step0 = recovered!.steps[0]!
      expect(step0.status).toBe('uncertain')
      expect(step0.outputRepairKind).toBe('missing-server-id')
      expect(step0.scopeKey).toBe(k1)
      expect(step0.attemptId).toBe(c1.record.attemptId)
      expect(step0.revision).toBe(c1.record.revision)
      expect(step0.subUnits?.[1]?.outputRepairKind).toBe('missing-server-id')
      expect(step0.subUnits?.[2]?.status).toBe('confirmed')
      expect(step0.subUnits?.[2]?.serverId).toBe('SRV-2')
      expect(recovered!.stepOutputs['createUnits']).toEqual({
        units: [
          { unitKey: 'u0', tempId: 'T0', status: 'uncertain' },
          { unitKey: 'u1', tempId: 'T1', status: 'uncertain' },
          { unitKey: 'u2', tempId: 'T2', serverId: 'SRV-2', status: 'confirmed' },
        ],
        idMap: { T2: 'SRV-2' },
      })

      // Active run retains confirmed & uncertain claims until terminal cleanup.
      expect((await store.read(k2))?.status).toBe('confirmed')
      expect((await store.read(k1))?.status).toBe('confirmed')
      expect((await store.read(k0))?.status).toBe('uncertain')
    })

    it('projects rejected forEach unit claim as rejected step / paused_failed run (not paused_unconfirmed)', async () => {
      const now = 1_780_000_000_000
      const { env, store } = makeEnv(now)
      const specId = 'proj-fe-rejected'
      const runId = 'run-fe-rej'

      const k0 = transactionSubUnitScopeKey(specId, runId, 'createUnits', 'u0')
      await seedPlanAsync({
        specId,
        runId,
        transactionId: 'tx-foreach',
        label: 'ForEach Transaction',
        steps: makeForEachStepSpecs(false),
        now,
        env,
      })
      await stageForEachUnitManifestAsync(
        specId,
        runId,
        'createUnits',
        [makeUnitManifest('u0', 'T0'), makeUnitManifest('u1', 'T1')],
        env,
      )
      await runDurableEffect({
        store,
        scopeKey: k0,
        payload: { unitKey: 'u0' },
        terminal: 'retain',
        dispatch: async () => ({
          outcome: 'rejected',
          message: 'Validation failed on u0',
        }),
      })

      const [recovered] = await recoverInterruptedRunsAsync(specId, env)
      const rec = recovered!
      const step0 = rec.steps[0]!
      expect(rec.status).toBe('paused_failed')
      expect(step0.status).toBe('rejected')
      expect(step0.message).toBe('Validation failed on u0')
      expect(step0.attemptId).toBeUndefined()
      expect(step0.subUnits![0]!.status).toBe('rejected')
      expect(step0.subUnits![0]!.message).toBe('Validation failed on u0')
      expect(step0.subUnits![1]!.status).toBe('pending')
    })

    it('promotes partial confirmed forEach unit without false paused_unconfirmed when step.attemptId was mid-dispatch', async () => {
      const now = 1_780_000_000_000
      const { env, store } = makeEnv(now)
      const partialSpec = 'proj-fe-partial'
      const partialRunId = 'run-fe-partial'
      const kp0 = transactionSubUnitScopeKey(partialSpec, partialRunId, 'createUnits', 'u0')
      await seedPlanAsync({
        specId: partialSpec,
        runId: partialRunId,
        transactionId: 'tx-foreach',
        label: 'ForEach Transaction',
        steps: makeForEachStepSpecs(false),
        now,
        env,
      })
      await stageForEachUnitManifestAsync(
        partialSpec,
        partialRunId,
        'createUnits',
        [makeUnitManifest('u0', 'T0'), makeUnitManifest('u1', 'T1')],
        env,
      )
      await runDurableEffect({
        store,
        scopeKey: kp0,
        payload: { unitKey: 'u0' },
        terminal: 'retain',
        dispatch: async () => ({
          outcome: 'confirmed',
          output: { serverId: 'SRV-10', requiresServerId: true },
        }),
      })

      const [recPartial] = await recoverInterruptedRunsAsync(partialSpec, env)
      const pRun = recPartial!
      const pStep = pRun.steps[0]!
      expect(pRun.status).toBe('paused_failed')
      expect(pStep.status).toBe('pending')
      expect(pStep.attemptId).toBeUndefined()
      expect(pStep.subUnits![0]!.status).toBe('confirmed')
      expect(pStep.subUnits![0]!.serverId).toBe('SRV-10')
      expect(pStep.subUnits![1]!.status).toBe('pending')
      expect(pRun.stepOutputs['createUnits']).toEqual({
        units: [
          { unitKey: 'u0', tempId: 'T0', serverId: 'SRV-10', status: 'confirmed' },
          { unitKey: 'u1', tempId: 'T1', status: 'pending' },
        ],
        idMap: { T0: 'SRV-10' },
      })
      expect((await store.read(kp0))?.status).toBe('confirmed')
    })

    it('completes forEach step when previously confirmed unit plus retained confirmed receipt finish all units', async () => {
      const now = 1_780_000_000_000
      const { env, store } = makeEnv(now)
      const doneSpec = 'proj-fe-done'
      const doneRunId = 'run-fe-done'
      const kd0 = transactionSubUnitScopeKey(doneSpec, doneRunId, 'createUnits', 'u0')
      const kd1 = transactionSubUnitScopeKey(doneSpec, doneRunId, 'createUnits', 'u1')
      await seedPlanAsync({
        specId: doneSpec,
        runId: doneRunId,
        transactionId: 'tx-foreach',
        label: 'ForEach Transaction',
        steps: makeForEachStepSpecs(true),
        now,
        env,
      })
      await stageForEachUnitManifestAsync(
        doneSpec,
        doneRunId,
        'createUnits',
        [makeUnitManifest('u0', 'T0'), makeUnitManifest('u1', 'T1')],
        env,
      )
      await runDurableEffect({
        store,
        scopeKey: kd0,
        payload: { unitKey: 'u0' },
        terminal: 'retain',
        dispatch: async () => ({
          outcome: 'confirmed',
          output: { serverId: 'SRV-10', requiresServerId: true },
        }),
      })
      await runDurableEffect({
        store,
        scopeKey: kd1,
        payload: { unitKey: 'u1' },
        terminal: 'retain',
        dispatch: async () => ({
          outcome: 'confirmed',
          output: { serverId: 'SRV-20', requiresServerId: true },
        }),
      })

      const [recDone] = await recoverInterruptedRunsAsync(doneSpec, env)
      const dRun = recDone!
      expect(dRun.status).toBe('paused_failed')
      expect(dRun.currentStepIndex).toBe(1)
      expect(dRun.steps[0]!.status).toBe('confirmed')
      expect(dRun.stepOutputs['createUnits']).toEqual({
        units: [
          { unitKey: 'u0', tempId: 'T0', serverId: 'SRV-10', status: 'confirmed' },
          { unitKey: 'u1', tempId: 'T1', serverId: 'SRV-20', status: 'confirmed' },
        ],
        idMap: { T0: 'SRV-10', T1: 'SRV-20' },
      })
      expect((await store.read(kd1))?.status).toBe('confirmed')
    })
  })

  describe('AT2: mediaUpload blob recovery parity with projectRun', () => {
    it('projects confirmed, pending in-flight, and uncertain blob claims with exact projectRun parity and releases uploaded blob owners', async () => {
      const now = 1_780_000_000_000
      const { env, store } = makeEnv(now)
      const blobStore = resolveBlobStore(env)
      const specId = 'proj-media-mixed'
      const runId = 'run-media-1'

      const b0Id = await blobStore.put(
        { bytes: new Uint8Array([1, 2]), mimeType: 'image/jpeg', fileName: 'photo-0.jpg' },
        { runId, stepId: 'uploadDocs', attachmentIndex: 0 },
      )
      const b1Id = await blobStore.put(
        { bytes: new Uint8Array([3, 4]), mimeType: 'image/jpeg', fileName: 'photo-1.jpg' },
        { runId, stepId: 'uploadDocs', attachmentIndex: 1 },
      )
      const b2Id = await blobStore.put(
        { bytes: new Uint8Array([5, 6]), mimeType: 'image/jpeg', fileName: 'photo-2.jpg' },
        { runId, stepId: 'uploadDocs', attachmentIndex: 2 },
      )

      const k0 = transactionBlobScopeKey(specId, runId, 'uploadDocs', 0, b0Id)
      const k1 = transactionBlobScopeKey(specId, runId, 'uploadDocs', 1, b1Id)
      const k2 = transactionBlobScopeKey(specId, runId, 'uploadDocs', 2, b2Id)

      const plan = await seedPlanAsync({
        specId,
        runId,
        transactionId: 'tx-media',
        label: 'Media Transaction',
        steps: makeMediaStepSpecs(true),
        blobRefs: [makePlanBlobRef(0, b0Id), makePlanBlobRef(1, b1Id), makePlanBlobRef(2, b2Id)],
        now,
        env,
      })

      const c0 = await runDurableEffect({
        store,
        scopeKey: k0,
        payload: { blobId: b0Id },
        terminal: 'retain',
        dispatch: async () => ({
          outcome: 'confirmed',
          output: { uploaded: true },
          message: 'Uploaded photo 0',
        }),
      })
      const c1 = await store.claim({
        scopeKey: k1,
        attemptId: 'att-b1',
        nextRevision: 'rev-b1',
        payload: { blobId: b1Id },
        stepIndex: 0,
        steps: [],
        nowMs: now,
      })
      const c2 = await runDurableEffect({
        store,
        scopeKey: k2,
        payload: { blobId: b2Id },
        terminal: 'retain',
        dispatch: async () => ({ outcome: 'uncertain', message: 'LTE drop on photo 2' }),
      })

      const claims: RunClaimInput[] = [
        {
          target: { kind: 'blob', stepId: 'uploadDocs', attachmentIndex: 0, blobId: b0Id },
          scopeKey: c0.record.scopeKey,
          attemptId: c0.record.attemptId,
          revision: c0.record.revision,
          status: 'confirmed',
          message: c0.record.message,
          updatedAtMs: now,
        },
        {
          target: { kind: 'blob', stepId: 'uploadDocs', attachmentIndex: 1, blobId: b1Id },
          scopeKey: c1.scopeKey,
          attemptId: c1.attemptId,
          revision: c1.revision,
          status: 'pending',
          updatedAtMs: now,
        },
        {
          target: { kind: 'blob', stepId: 'uploadDocs', attachmentIndex: 2, blobId: b2Id },
          scopeKey: c2.record.scopeKey,
          attemptId: c2.record.attemptId,
          revision: c2.record.revision,
          status: 'uncertain',
          message: c2.record.message,
          updatedAtMs: now,
        },
      ]
      const expected = projectRun(plan, claims, { mode: 'reload' })

      const [recovered] = await recoverInterruptedRunsAsync(specId, env)
      expect(recovered).toBeDefined()
      expect(recovered!.status).toBe(expected.status)
      expect(recovered!.blobRefs).toEqual(expected.blobRefs)
      expect(recovered!.steps[0]?.status).toBe(expected.steps[0]?.status)
      expect(recovered!.steps[0]?.scopeKey).toBe(expected.steps[0]?.scopeKey)
      expect(recovered!.steps[0]?.attemptId).toBe(expected.steps[0]?.attemptId)
      expect(recovered!.steps[0]?.revision).toBe(expected.steps[0]?.revision)

      // Uploaded blob bytes released; confirmed, pending, and uncertain receipts & unuploaded blobs retained.
      expect((await store.read(k0))?.status).toBe('confirmed')
      expect((await store.read(k1))?.status).toBe('pending')
      expect((await store.read(k2))?.status).toBe('uncertain')
      expect(await blobStore.get(b0Id)).toBeUndefined()
      expect(await blobStore.get(b1Id)).toBeDefined()
      expect(await blobStore.get(b2Id)).toBeDefined()
    })

    it('completes mediaUpload with uploadedCount when prior uploaded blob plus retained confirmed receipt finish all blobs', async () => {
      const now = 1_780_000_000_000
      const { env, store } = makeEnv(now)
      const doneSpec = 'proj-media-done'
      const doneRunId = 'run-media-done'
      const kd0 = transactionBlobScopeKey(doneSpec, doneRunId, 'uploadDocs', 0, 'blob-0')
      const kd1 = transactionBlobScopeKey(doneSpec, doneRunId, 'uploadDocs', 1, 'blob-1')
      await seedPlanAsync({
        specId: doneSpec,
        runId: doneRunId,
        transactionId: 'tx-media',
        label: 'Media Transaction',
        steps: makeMediaStepSpecs(true),
        blobRefs: [makePlanBlobRef(0, 'blob-0'), makePlanBlobRef(1, 'blob-1')],
        now,
        env,
      })
      await runDurableEffect({
        store,
        scopeKey: kd0,
        payload: { blobId: 'blob-0' },
        terminal: 'retain',
        dispatch: async () => ({ outcome: 'confirmed', output: { uploaded: true } }),
      })
      await runDurableEffect({
        store,
        scopeKey: kd1,
        payload: { blobId: 'blob-1' },
        terminal: 'retain',
        dispatch: async () => ({ outcome: 'confirmed', output: { uploaded: true } }),
      })

      const [recDone] = await recoverInterruptedRunsAsync(doneSpec, env)
      const dRun = recDone!
      expect(dRun.status).toBe('paused_failed')
      expect(dRun.currentStepIndex).toBe(1)
      expect(dRun.steps[0]!.status).toBe('confirmed')
      expect(dRun.stepOutputs['uploadDocs']).toEqual({ uploadedCount: 2, moKey: [] })
      expect(dRun.blobRefs.every((ref) => ref.uploaded && ref.status === 'confirmed')).toBe(true)
      expect((await store.read(kd1))?.status).toBe('confirmed')
    })

    it('avoids false paused_unconfirmed on partial confirmed blob with unstarted sibling or rejected blob claim', async () => {
      const now = 1_780_000_000_000
      const { env, store } = makeEnv(now)

      // 1. Partial confirmed blob 0 + unstarted blob 1 -> paused_failed.
      const partialSpec = 'proj-media-partial'
      const partialRunId = 'run-media-partial'
      const kp0 = transactionBlobScopeKey(partialSpec, partialRunId, 'uploadDocs', 0, 'blob-p0')
      await seedPlanAsync({
        specId: partialSpec,
        runId: partialRunId,
        transactionId: 'tx-media',
        label: 'Media Transaction',
        steps: makeMediaStepSpecs(false),
        blobRefs: [makePlanBlobRef(0, 'blob-p0'), makePlanBlobRef(1, 'blob-p1')],
        now,
        env,
      })
      await runDurableEffect({
        store,
        scopeKey: kp0,
        payload: { blobId: 'blob-p0' },
        terminal: 'retain',
        dispatch: async () => ({ outcome: 'confirmed', output: { uploaded: true } }),
      })

      const [recPartial] = await recoverInterruptedRunsAsync(partialSpec, env)
      const pRun = recPartial!
      expect(pRun.status).toBe('paused_failed')
      expect(pRun.steps[0]!.status).toBe('pending')
      expect(pRun.steps[0]!.attemptId).toBeUndefined()
      expect(pRun.blobRefs[0]!.uploaded).toBe(true)
      expect(pRun.blobRefs[0]!.status).toBe('confirmed')
      expect(pRun.blobRefs[1]!.uploaded).toBe(false)
      expect(pRun.blobRefs[1]!.status).toBe('pending')
      expect((await store.read(kp0))?.status).toBe('confirmed')

      // 2. Rejected blob claim -> rejected step & paused_failed run (not paused_unconfirmed).
      const rejSpec = 'proj-media-rejected'
      const rejRunId = 'run-media-rej'
      const kr0 = transactionBlobScopeKey(rejSpec, rejRunId, 'uploadDocs', 0, 'blob-r0')
      await seedPlanAsync({
        specId: rejSpec,
        runId: rejRunId,
        transactionId: 'tx-media',
        label: 'Media Transaction',
        steps: makeMediaStepSpecs(false),
        blobRefs: [makePlanBlobRef(0, 'blob-r0')],
        now,
        env,
      })
      await runDurableEffect({
        store,
        scopeKey: kr0,
        payload: { blobId: 'blob-r0' },
        terminal: 'retain',
        dispatch: async () => ({ outcome: 'rejected', message: 'Attachment rejected by AIS' }),
      })

      const [recRej] = await recoverInterruptedRunsAsync(rejSpec, env)
      const rRun = recRej!
      expect(rRun.status).toBe('paused_failed')
      expect(rRun.steps[0]!.status).toBe('rejected')
      expect(rRun.steps[0]!.message).toBe('Attachment rejected by AIS')
      expect(rRun.blobRefs[0]!.uploaded).toBe(false)
      expect(rRun.blobRefs[0]!.status).toBe('rejected')
    })
  })

  describe('AT3: output builders match Tier-0 projectRun output builders', () => {
    it('delegates buildForEachStepOutput and captureTransactionStepOutput to Tier-0 helpers', () => {
      const units: JournalSubUnitRecord[] = [
        makeSubUnit('u0', 'T0', { status: 'confirmed', serverId: 'SRV-0' }),
        makeSubUnit('u1', 'T1', { status: 'uncertain', serverId: 'STALE-1' }),
        makeSubUnit('u2', 'T2', { status: 'rejected', serverId: 'STALE-2' }),
      ]
      expect(buildForEachStepOutput(units)).toEqual(buildForEachProjectedOutput(units))
      expect(buildForEachStepOutput(units).idMap).toEqual({ T0: 'SRV-0' })

      const reply = { docNumber: '123' }
      expect(captureTransactionStepOutput(reply, '123')).toEqual(
        captureProjectedStepOutput(reply, '123'),
      )
      expect(captureTransactionStepOutput(reply, undefined)).toEqual(
        captureProjectedStepOutput(reply, undefined),
      )
    })
  })
})

function orchStep(id: string, label: string): TransactionStepSpec {
  return { id, label, kind: 'orchestration', binding: 'postMutation', inputs: {} }
}

function printStep(id: string, label: string): TransactionStepSpec {
  return { id, label, kind: 'printLabel', zplTemplate: '^XA^FDLPN^FS^XZ' }
}

function freshStep(id: string, label: string): TransactionStepSpec {
  return {
    id,
    label,
    kind: 'freshness',
    binding: 'queryFresh',
    inputs: {},
    stagedRowsPath: 'rows',
    keys: ['id'],
  }
}

describe('r6-4e-3c2: mutation-journal direct-step (orchestration & printLabel) recovery delegates to Tier-0 projectRun', () => {
  it('projects confirmed orchestration claims with { stepOutput } and { reply, extracted } through projectRun and retains active receipts', async () => {
    const now = 1_780_000_000_000
    const { env, store } = makeEnv(now)
    const specOk = 'proj-direct-confirmed'
    const runIdOk = 'run-direct-ok'
    const k1 = transactionStepScopeKey(specOk, runIdOk, 'createHdr')
    const k2 = transactionStepScopeKey(specOk, runIdOk, 'createLine')
    const okPlan = await seedPlanAsync({
      specId: specOk,
      runId: runIdOk,
      transactionId: 'tx-direct',
      label: 'Direct Transaction',
      steps: [
        orchStep('createHdr', 'Create Header'),
        orchStep('createLine', 'Create Line'),
        orchStep('finalize', 'Finalize'),
      ],
      now,
      env,
    })
    const c1 = await runDurableEffect({
      store,
      scopeKey: k1,
      payload: { step: 'createHdr' },
      terminal: 'retain',
      dispatch: async () => ({
        outcome: 'confirmed',
        output: { stepOutput: { docNumber: '42001' } },
        message: 'Header created',
      }),
    })
    const c2 = await runDurableEffect({
      store,
      scopeKey: k2,
      payload: { step: 'createLine' },
      terminal: 'retain',
      dispatch: async () => ({
        outcome: 'confirmed',
        output: { reply: { jde__status: 'SUCCESS', lineNo: 10 }, extracted: 'L-10' },
        message: 'Line created',
      }),
    })

    const expectedOk = projectRun(
      okPlan,
      [
        {
          target: { kind: 'step', stepId: 'createHdr' },
          scopeKey: c1.record.scopeKey,
          attemptId: c1.record.attemptId,
          revision: c1.record.revision,
          status: 'confirmed',
          output: c1.record.output,
          message: c1.record.message,
          updatedAtMs: now,
        },
        {
          target: { kind: 'step', stepId: 'createLine' },
          scopeKey: c2.record.scopeKey,
          attemptId: c2.record.attemptId,
          revision: c2.record.revision,
          status: 'confirmed',
          output: c2.record.output,
          message: c2.record.message,
          updatedAtMs: now,
        },
      ],
      { mode: 'reload' },
    )

    const [recovered] = await recoverInterruptedRunsAsync(specOk, env)
    const recOk = recovered!
    expect(recOk.status).toBe(expectedOk.status)
    expect(recOk.currentStepIndex).toBe(expectedOk.currentStepIndex)
    expect(recOk.stepOutputs).toEqual(expectedOk.stepOutputs)
    expect(recOk.steps[0]!.status).toBe('confirmed')
    expect(recOk.steps[0]!.message).toBe('Header created')
    expect(recOk.steps[1]!.status).toBe('confirmed')
    expect(recOk.stepOutputs['createLine']).toEqual({
      jde__status: 'SUCCESS',
      lineNo: 10,
      value: 'L-10',
    })
    expect((await store.read(k1))?.status).toBe('confirmed')
    expect((await store.read(k2))?.status).toBe('confirmed')
  })

  it('projects confirmed orchestration claim with undefined output using recorded outputRepair or missing-step-output repair', async () => {
    const now = 1_780_000_000_000
    const { env, store } = makeEnv(now)

    // 1. Persisted outputRepair present -> confirms & retains confirmed receipt while nextStep is pending.
    const specExist = 'proj-direct-existing-out'
    const runIdExist = 'run-direct-exist'
    const kExist = transactionStepScopeKey(specExist, runIdExist, 'postHdr')
    await seedPlanAsync({
      specId: specExist,
      runId: runIdExist,
      transactionId: 'tx-direct',
      label: 'Direct Transaction',
      steps: [orchStep('postHdr', 'Post Header'), orchStep('nextStep', 'Next Step')],
      now,
      env,
    })
    const cExist = await runDurableEffect({
      store,
      scopeKey: kExist,
      payload: { step: 'postHdr' },
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'confirmed', output: undefined }),
    })
    await recordOutputRepairAsync({
      scope: specExist,
      runId: runIdExist,
      kind: 'missing-step-output',
      stepId: 'postHdr',
      token: cExist.record,
      repairedOutput: { docNumber: 'EXISTING-77' },
      env,
    })

    const [recoveredExist] = await recoverInterruptedRunsAsync(specExist, env)
    const recExist = recoveredExist!
    expect(recExist.status).toBe('paused_failed')
    expect(recExist.currentStepIndex).toBe(1)
    expect(recExist.steps[0]!.status).toBe('confirmed')
    expect(recExist.steps[0]!.outputRepairKind).toBeUndefined()
    expect(recExist.steps[0]!.message).toBeUndefined()
    expect(recExist.stepOutputs['postHdr']).toEqual({ docNumber: 'EXISTING-77' })
    expect((await store.read(kExist))?.status).toBe('confirmed')

    // 2. Missing outputRepair -> enters missing-step-output & retains confirmed receipt.
    const specMiss = 'proj-direct-missing-out'
    const runIdMiss = 'run-direct-miss'
    const kMiss = transactionStepScopeKey(specMiss, runIdMiss, 'postHdr')
    const missPlan = await seedPlanAsync({
      specId: specMiss,
      runId: runIdMiss,
      transactionId: 'tx-direct',
      label: 'Direct Transaction',
      steps: [orchStep('postHdr', 'Post Header')],
      now,
      env,
    })
    const cMiss = await runDurableEffect({
      store,
      scopeKey: kMiss,
      payload: { step: 'postHdr' },
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'confirmed', output: undefined }),
    })

    const expectedMiss = projectRun(
      missPlan,
      [
        {
          target: { kind: 'step', stepId: 'postHdr' },
          scopeKey: cMiss.record.scopeKey,
          attemptId: cMiss.record.attemptId,
          revision: cMiss.record.revision,
          status: 'confirmed',
          output: undefined,
          updatedAtMs: now,
        },
      ],
      { mode: 'reload' },
    )
    const [recoveredMiss] = await recoverInterruptedRunsAsync(specMiss, env)
    const recMiss = recoveredMiss!
    const missStep = recMiss.steps[0]!
    const expMissStep = expectedMiss.steps[0]!
    expect(recMiss.status).toBe(expectedMiss.status)
    expect(missStep.status).toBe(expMissStep.status)
    expect(missStep.outputRepairKind).toBe('missing-step-output')
    expect(missStep.scopeKey).toBe(expMissStep.scopeKey)
    expect(missStep.attemptId).toBe(expMissStep.attemptId)
    expect(missStep.revision).toBe(expMissStep.revision)
    expect(missStep.message).toBe(expMissStep.message)
    expect((await store.read(kMiss))!.status).toBe('confirmed')
  })

  it('projects orchestration pending, uncertain, and quarantined claims with exact projectRun parity', async () => {
    const now = 1_780_000_000_000
    const { env, casKv, store } = makeEnv(now)
    const specBlk = 'proj-direct-blocking'
    const runIdBlk = 'run-direct-blk'
    const kPend = transactionStepScopeKey(specBlk, runIdBlk, 'sPend')
    const kUnc = transactionStepScopeKey(specBlk, runIdBlk, 'sUnc')
    const kQuar = transactionStepScopeKey(specBlk, runIdBlk, 'sQuar')
    const blkPlan = await seedPlanAsync({
      specId: specBlk,
      runId: runIdBlk,
      transactionId: 'tx-direct',
      label: 'Direct Transaction',
      steps: [
        orchStep('sPend', 'Pending Step'),
        orchStep('sUnc', 'Uncertain Step'),
        orchStep('sQuar', 'Quarantined Step'),
      ],
      now,
      env,
    })
    const cPend = await store.claim({
      scopeKey: kPend,
      attemptId: 'att-pend',
      nextRevision: 'rev-pend',
      payload: { step: 'sPend' },
      stepIndex: 0,
      steps: [],
      nowMs: now,
    })
    const cUnc = await runDurableEffect({
      store,
      scopeKey: kUnc,
      payload: { step: 'sUnc' },
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'uncertain', message: 'AIS gateway timed out on sUnc' }),
    })
    await casKv.cas(kQuar, null, '{corrupt-direct-step')
    const cQuar = (await store.read(kQuar))!
    expect(cQuar.status).toBe('quarantined')

    const expectedBlk = projectRun(
      blkPlan,
      [
        {
          target: { kind: 'step', stepId: 'sPend' },
          scopeKey: cPend.scopeKey,
          attemptId: cPend.attemptId,
          revision: cPend.revision,
          status: 'pending',
          updatedAtMs: now,
        },
        {
          target: { kind: 'step', stepId: 'sUnc' },
          scopeKey: cUnc.record.scopeKey,
          attemptId: cUnc.record.attemptId,
          revision: cUnc.record.revision,
          status: 'uncertain',
          message: cUnc.record.message,
          updatedAtMs: now,
        },
        {
          target: { kind: 'step', stepId: 'sQuar' },
          scopeKey: cQuar.scopeKey,
          attemptId: cQuar.attemptId,
          revision: cQuar.revision,
          status: 'quarantined',
          message: cQuar.quarantineReason ?? cQuar.message,
          updatedAtMs: now,
        },
      ],
      { mode: 'reload' },
    )

    const [recoveredBlk] = await recoverInterruptedRunsAsync(specBlk, env)
    const recBlk = recoveredBlk!
    expect(recBlk.status).toBe(expectedBlk.status)
    expect(
      recBlk.steps.map((s) => ({
        status: s.status,
        scopeKey: s.scopeKey,
        attemptId: s.attemptId,
        revision: s.revision,
        message: s.message,
      })),
    ).toEqual(
      expectedBlk.steps.map((s) => ({
        status: s.status,
        scopeKey: s.scopeKey,
        attemptId: s.attemptId,
        revision: s.revision,
        message: s.message,
      })),
    )
    expect((await store.read(kPend))!.status).toBe('pending')
    expect((await store.read(kUnc))!.status).toBe('uncertain')
    expect((await store.read(kQuar))!.status).toBe('quarantined')
  })

  it('projects rejected orchestration claim as paused_failed and in-flight pending claim as paused_unconfirmed', async () => {
    const now = 1_780_000_000_000
    const { env, store } = makeEnv(now)

    const specRej = 'proj-direct-rejected'
    const runIdRej = 'run-direct-rej'
    const kRej = transactionStepScopeKey(specRej, runIdRej, 'postOrder')
    await seedPlanAsync({
      specId: specRej,
      runId: runIdRej,
      transactionId: 'tx-direct',
      label: 'Direct Transaction',
      steps: [orchStep('postOrder', 'Post Order')],
      now,
      env,
    })
    await runDurableEffect({
      store,
      scopeKey: kRej,
      payload: { step: 'postOrder' },
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'rejected', message: 'JDE validation failed' }),
    })

    const [recoveredRej] = await recoverInterruptedRunsAsync(specRej, env)
    const recRej = recoveredRej!
    expect(recRej.status).toBe('paused_failed')
    expect(recRej.steps[0]!.status).toBe('rejected')
    expect(recRej.steps[0]!.message).toBe('JDE validation failed')
    expect(recRej.steps[0]!.attemptId).toBeUndefined()
    expect(recRej.steps[0]!.scopeKey).toBeUndefined()

    const specFly = 'proj-direct-inflight-pending'
    const runIdFly = 'run-direct-fly'
    const kFly = transactionStepScopeKey(specFly, runIdFly, 'postOrder')
    await seedPlanAsync({
      specId: specFly,
      runId: runIdFly,
      transactionId: 'tx-direct',
      label: 'Direct Transaction',
      steps: [orchStep('postOrder', 'Post Order')],
      now,
      env,
    })
    await store.claim({
      scopeKey: kFly,
      attemptId: 'fly-att-1',
      nextRevision: 'rev-fly-1',
      payload: { step: 'postOrder' },
      stepIndex: 0,
      steps: [],
      nowMs: now,
    })
    const [recoveredFly] = await recoverInterruptedRunsAsync(specFly, env)
    const recFly = recoveredFly!
    expect(recFly.status).toBe('paused_unconfirmed')
    expect(recFly.steps[0]!.status).toBe('uncertain')
    expect(recFly.steps[0]!.attemptId).toBe('fly-att-1')
  })

  it('projects confirmed printLabel claims (with and without output) through projectRun and cleans up completed runs', async () => {
    const now = 1_780_000_000_000
    const { env, store } = makeEnv(now)

    // 1. Confirmed printLabel with output after confirmed freshness step -> completes run & releases receipt.
    const specDone = 'proj-print-done'
    const runIdDone = 'run-print-done'
    const kPrint = transactionPrintScopeKey(specDone, runIdDone, 'printTag')
    await seedPlanAsync({
      specId: specDone,
      runId: runIdDone,
      transactionId: 'tx-direct',
      label: 'Direct Transaction',
      steps: [freshStep('checkFresh', 'Check Freshness'), printStep('printTag', 'Print Tag')],
      now,
      env,
    })
    await putLocalStepReceiptAsync(
      specDone,
      runIdDone,
      'checkFresh',
      { status: 'confirmed', updatedAtMs: now },
      store,
    )
    await runDurableEffect({
      store,
      scopeKey: kPrint,
      payload: { step: 'printTag' },
      terminal: 'retain',
      dispatch: async () => ({
        outcome: 'confirmed',
        output: { printed: true, copies: 2, zpl: '^XA^FDLPN^FS^XZ' },
        message: 'Printed 2 labels',
      }),
    })
    expect(await recoverInterruptedRunsAsync(specDone, env)).toEqual([])
    expect(await store.read(kPrint)).toBeNull()

    // 2. Confirmed printLabel with output: undefined confirms (no missing-step-output) & advances to next step.
    const specNoOut = 'proj-print-no-out'
    const runIdNoOut = 'run-print-no-out'
    const kNoOut = transactionPrintScopeKey(specNoOut, runIdNoOut, 'printTag')
    await seedPlanAsync({
      specId: specNoOut,
      runId: runIdNoOut,
      transactionId: 'tx-direct',
      label: 'Direct Transaction',
      steps: [printStep('printTag', 'Print Tag'), orchStep('afterPrint', 'After Print')],
      now,
      env,
    })
    await runDurableEffect({
      store,
      scopeKey: kNoOut,
      payload: { step: 'printTag' },
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'confirmed', output: undefined, message: 'Printer ack' }),
    })
    const [recoveredNoOut] = await recoverInterruptedRunsAsync(specNoOut, env)
    const recNoOut = recoveredNoOut!
    expect(recNoOut.status).toBe('paused_failed')
    expect(recNoOut.currentStepIndex).toBe(1)
    expect(recNoOut.steps[0]!.status).toBe('confirmed')
    expect(recNoOut.steps[0]!.outputRepairKind).toBeUndefined()
    expect(recNoOut.steps[0]!.message).toBe('Printer ack')
    expect((await store.read(kNoOut))?.status).toBe('confirmed')
  })

  it('projects printLabel uncertain, quarantined, and rejected claims with exact projectRun parity', async () => {
    const now = 1_780_000_000_000
    const { env, casKv, store } = makeEnv(now)

    const specBlk = 'proj-print-blocking'
    const runIdBlk = 'run-print-blk'
    const kPUnc = transactionPrintScopeKey(specBlk, runIdBlk, 'print1')
    const kPQuar = transactionPrintScopeKey(specBlk, runIdBlk, 'print2')
    const pBlkPlan = await seedPlanAsync({
      specId: specBlk,
      runId: runIdBlk,
      transactionId: 'tx-direct',
      label: 'Direct Transaction',
      steps: [printStep('print1', 'Print 1'), printStep('print2', 'Print 2')],
      now,
      env,
    })
    const cPUnc = await runDurableEffect({
      store,
      scopeKey: kPUnc,
      payload: { step: 'print1' },
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'uncertain', message: 'Bluetooth printer disconnected' }),
    })
    await casKv.cas(kPQuar, null, '{corrupt-print-claim')
    const cPQuar = (await store.read(kPQuar))!

    const expPBlk = projectRun(
      pBlkPlan,
      [
        {
          target: { kind: 'print', stepId: 'print1' },
          scopeKey: cPUnc.record.scopeKey,
          attemptId: cPUnc.record.attemptId,
          revision: cPUnc.record.revision,
          status: 'uncertain',
          message: cPUnc.record.message,
          updatedAtMs: now,
        },
        {
          target: { kind: 'print', stepId: 'print2' },
          scopeKey: cPQuar.scopeKey,
          attemptId: cPQuar.attemptId,
          revision: cPQuar.revision,
          status: 'quarantined',
          message: cPQuar.quarantineReason ?? cPQuar.message,
          updatedAtMs: now,
        },
      ],
      { mode: 'reload' },
    )
    const [recoveredPBlk] = await recoverInterruptedRunsAsync(specBlk, env)
    const recPBlk = recoveredPBlk!
    expect(recPBlk.status).toBe('paused_unconfirmed')
    expect(recPBlk.steps[0]!.message).toBe(expPBlk.steps[0]!.message)
    expect(recPBlk.steps[0]!.revision).toBe(expPBlk.steps[0]!.revision)
    expect(recPBlk.steps[1]!.message).toBe(expPBlk.steps[1]!.message)
    expect(recPBlk.steps[1]!.revision).toBe(expPBlk.steps[1]!.revision)

    const specPRej = 'proj-print-rejected'
    const runIdPRej = 'run-print-rej'
    const kPRej = transactionPrintScopeKey(specPRej, runIdPRej, 'printTag')
    await seedPlanAsync({
      specId: specPRej,
      runId: runIdPRej,
      transactionId: 'tx-direct',
      label: 'Direct Transaction',
      steps: [printStep('printTag', 'Print Tag')],
      now,
      env,
    })
    await runDurableEffect({
      store,
      scopeKey: kPRej,
      payload: { step: 'printTag' },
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'rejected', message: 'Printer offline before send' }),
    })
    const [recoveredPRej] = await recoverInterruptedRunsAsync(specPRej, env)
    const recPRej = recoveredPRej!
    expect(recPRej.status).toBe('paused_failed')
    expect(recPRej.steps[0]!.status).toBe('rejected')
    expect(recPRej.steps[0]!.message).toBe('Printer offline before send')
    expect(recPRej.steps[0]!.attemptId).toBeUndefined()
  })
})
