import {
  createInProcessDispatchOwnership,
  createJournalStore,
  createMemoryCasKv,
  runDurableEffect,
} from '@tamesystems/durable-effects'
import { describe, expect, it } from 'vite-plus/test'

import {
  buildForEachProjectedOutput,
  captureProjectedStepOutput,
  createMemoryStackRuntimeEnv,
  EXECUTION_ENVELOPE_SCHEMA_VERSION,
  projectRun,
  recoverInterruptedRunsAsync,
  resolveBlobStore,
  transactionBlobScopeKey,
  transactionStepScopeKey,
  transactionSubUnitScopeKey,
  writeJournalRunsAsync,
  type ImmutableRunPlan,
  type JournalBlobRef,
  type JournalRunRecord,
  type RunClaimInput,
  type StackRuntimeEnv,
} from './core.ts'
import {
  buildForEachStepOutput,
  captureTransactionStepOutput,
  transactionPrintScopeKey,
  type JournalStepRecord,
  type JournalSubUnitRecord,
} from './mutation-journal.ts'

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

function makeForEachRun(
  specId: string,
  runId: string,
  subUnits: readonly JournalSubUnitRecord[],
  options?: {
    readonly stepOverrides?: Partial<JournalRunRecord['steps'][number]>
    readonly secondStep?: boolean
    readonly now?: number
  },
): JournalRunRecord {
  const now = options?.now ?? 1_780_000_000_000
  const steps: JournalRunRecord['steps'] = [
    {
      stepId: 'createUnits',
      label: 'Create Units',
      kind: 'forEach',
      status: 'pending',
      attempts: 1,
      subUnits,
      updatedAt: now,
      ...options?.stepOverrides,
    },
    ...(options?.secondStep
      ? [
          {
            stepId: 'finalize',
            label: 'Finalize',
            kind: 'orchestration' as const,
            status: 'pending' as const,
            attempts: 0,
            updatedAt: now,
          },
        ]
      : []),
  ]
  return {
    schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
    runId,
    specId,
    transactionId: 'tx-foreach',
    label: 'ForEach Transaction',
    status: 'running',
    currentStepIndex: 0,
    steps,
    stepOutputs: {},
    blobRefs: [],
    createdAt: now,
    updatedAt: now,
  }
}

function makeMediaRun(
  specId: string,
  runId: string,
  blobRefs: readonly JournalBlobRef[],
  options?: {
    readonly stepOverrides?: Partial<JournalRunRecord['steps'][number]>
    readonly secondStep?: boolean
    readonly now?: number
  },
): JournalRunRecord {
  const now = options?.now ?? 1_780_000_000_000
  const steps: JournalRunRecord['steps'] = [
    {
      stepId: 'uploadDocs',
      label: 'Upload Attachments',
      kind: 'mediaUpload',
      status: 'pending',
      attempts: 1,
      updatedAt: now,
      ...options?.stepOverrides,
    },
    ...(options?.secondStep
      ? [
          {
            stepId: 'afterUpload',
            label: 'After Upload',
            kind: 'orchestration' as const,
            status: 'pending' as const,
            attempts: 0,
            updatedAt: now,
          },
        ]
      : []),
  ]
  return {
    schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
    runId,
    specId,
    transactionId: 'tx-media',
    label: 'Media Transaction',
    status: 'running',
    currentStepIndex: 0,
    steps,
    stepOutputs: {},
    blobRefs,
    createdAt: now,
    updatedAt: now,
  }
}

function makeBlobRef(
  attachmentIndex: number,
  blobId: string,
  overrides?: Partial<JournalBlobRef>,
): JournalBlobRef {
  return {
    stepId: 'uploadDocs',
    attachmentIndex,
    blobId,
    fileName: `photo-${attachmentIndex}.jpg`,
    mimeType: 'image/jpeg',
    uploaded: false,
    status: 'pending',
    ...overrides,
  }
}

function planForSingleStep(run: JournalRunRecord): ImmutableRunPlan {
  return {
    runId: run.runId,
    specId: run.specId,
    branchPlant: run.branchPlant,
    executionEnvelope: run.executionEnvelope,
    transactionId: run.transactionId,
    label: run.label,
    createdAt: run.createdAt,
    initialStatus: 'running',
    steps: run.steps.map((s) => ({
      stepId: s.stepId,
      label: s.label,
      kind: s.kind,
      requiresStepOutput: false,
      requiresServerId: false,
      dependsOnStepIds: [],
    })),
    blobRefs: run.blobRefs.map(({ stepId, attachmentIndex, blobId, fileName, mimeType }) => ({
      stepId,
      attachmentIndex,
      blobId,
      fileName,
      mimeType,
    })),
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

      const subUnits = [
        makeSubUnit('u0', 'T0', {
          status: 'pending',
          attempts: 1,
          scopeKey: k0,
          attemptId: c0.record.attemptId,
        }),
        makeSubUnit('u1', 'T1', {
          status: 'pending',
          attempts: 1,
          scopeKey: k1,
          attemptId: c1.attemptId,
        }),
        makeSubUnit('u2', 'T2', {
          status: 'pending',
          attempts: 1,
          scopeKey: k2,
          attemptId: c2.record.attemptId,
        }),
        makeSubUnit('u3', 'T3', {
          status: 'pending',
          attempts: 1,
          scopeKey: k3,
          attemptId: c3.attemptId,
        }),
      ]
      const run = makeForEachRun(specId, runId, subUnits, { secondStep: true, now })
      await writeJournalRunsAsync(run.specId, [run], env)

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
      const expected = projectRun(planForSingleStep(run), claims, {
        mode: 'reload',
        unitManifests: {
          createUnits: subUnits.map(({ unitKey, resolvedInputs, mappedPayload, tempId }) => ({
            unitKey,
            resolvedInputs,
            mappedPayload,
            tempId,
          })),
        },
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

      // Confirmed receipt released; pending, uncertain, and quarantined claims retained.
      expect(await store.read(k0)).toBeNull()
      expect((await store.read(k1))?.status).toBe('pending')
      expect((await store.read(k2))?.status).toBe('uncertain')
      expect((await store.read(k3))?.status).toBe('quarantined')
    })

    it('prioritizes missing-server-id outputRepair over uncertain units, retains missing-server-id confirmed receipt, and releases confirmed receipt with serverId', async () => {
      const now = 1_780_000_000_000
      const { env, store } = makeEnv(now)
      const specId = 'proj-fe-repair'
      const runId = 'run-fe-repair'

      const k0 = transactionSubUnitScopeKey(specId, runId, 'createUnits', 'u0')
      const k1 = transactionSubUnitScopeKey(specId, runId, 'createUnits', 'u1')
      const k2 = transactionSubUnitScopeKey(specId, runId, 'createUnits', 'u2')

      const c0 = await runDurableEffect({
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
      const c2 = await runDurableEffect({
        store,
        scopeKey: k2,
        payload: { unitKey: 'u2' },
        terminal: 'retain',
        dispatch: async () => ({
          outcome: 'confirmed',
          output: { serverId: 'SRV-2', requiresServerId: true },
        }),
      })

      const subUnits = [
        makeSubUnit('u0', 'T0', {
          status: 'pending',
          attempts: 1,
          scopeKey: k0,
          attemptId: c0.record.attemptId,
        }),
        makeSubUnit('u1', 'T1', {
          status: 'pending',
          attempts: 1,
          scopeKey: k1,
          attemptId: c1.record.attemptId,
        }),
        makeSubUnit('u2', 'T2', {
          status: 'pending',
          attempts: 1,
          scopeKey: k2,
          attemptId: c2.record.attemptId,
        }),
      ]
      const run = makeForEachRun(specId, runId, subUnits, { secondStep: true, now })
      await writeJournalRunsAsync(run.specId, [run], env)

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

      // Confirmed receipt WITH serverId released; missing-server-id confirmed receipt RETAINED.
      expect(await store.read(k2)).toBeNull()
      expect((await store.read(k1))?.status).toBe('confirmed')
      expect((await store.read(k0))?.status).toBe('uncertain')
    })

    it('projects rejected forEach unit claim as rejected step / paused_failed run (not paused_unconfirmed)', async () => {
      const now = 1_780_000_000_000
      const { env, store } = makeEnv(now)
      const specId = 'proj-fe-rejected'
      const runId = 'run-fe-rej'

      const k0 = transactionSubUnitScopeKey(specId, runId, 'createUnits', 'u0')
      const c0 = await runDurableEffect({
        store,
        scopeKey: k0,
        payload: { unitKey: 'u0' },
        terminal: 'retain',
        dispatch: async () => ({
          outcome: 'rejected',
          message: 'Validation failed on u0',
        }),
      })

      const subUnits = [
        makeSubUnit('u0', 'T0', {
          status: 'pending',
          attempts: 1,
          scopeKey: k0,
          attemptId: c0.record.attemptId,
          revision: c0.record.revision,
        }),
        makeSubUnit('u1', 'T1'),
      ]
      const run = makeForEachRun(specId, runId, subUnits, {
        stepOverrides: {
          scopeKey: k0,
          attemptId: c0.record.attemptId,
          revision: c0.record.revision,
        },
        now,
      })
      await writeJournalRunsAsync(run.specId, [run], env)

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
      const cp0 = await runDurableEffect({
        store,
        scopeKey: kp0,
        payload: { unitKey: 'u0' },
        terminal: 'retain',
        dispatch: async () => ({
          outcome: 'confirmed',
          output: { serverId: 'SRV-10', requiresServerId: true },
        }),
      })
      const partialRun = makeForEachRun(
        partialSpec,
        partialRunId,
        [
          makeSubUnit('u0', 'T0', {
            status: 'pending',
            attempts: 1,
            scopeKey: kp0,
            attemptId: cp0.record.attemptId,
          }),
          makeSubUnit('u1', 'T1'),
        ],
        {
          stepOverrides: { scopeKey: kp0, attemptId: cp0.record.attemptId },
          now,
        },
      )
      await writeJournalRunsAsync(partialRun.specId, [partialRun], env)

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
      expect(await store.read(kp0)).toBeNull()
    })

    it('completes forEach step when previously confirmed unit plus retained confirmed receipt finish all units', async () => {
      const now = 1_780_000_000_000
      const { env, store } = makeEnv(now)
      const doneSpec = 'proj-fe-done'
      const doneRunId = 'run-fe-done'
      const kd1 = transactionSubUnitScopeKey(doneSpec, doneRunId, 'createUnits', 'u1')
      const cd1 = await runDurableEffect({
        store,
        scopeKey: kd1,
        payload: { unitKey: 'u1' },
        terminal: 'retain',
        dispatch: async () => ({
          outcome: 'confirmed',
          output: { serverId: 'SRV-20', requiresServerId: true },
        }),
      })
      const doneRun = makeForEachRun(
        doneSpec,
        doneRunId,
        [
          makeSubUnit('u0', 'T0', { status: 'confirmed', attempts: 1, serverId: 'SRV-10' }),
          makeSubUnit('u1', 'T1', {
            status: 'pending',
            attempts: 1,
            scopeKey: kd1,
            attemptId: cd1.record.attemptId,
          }),
        ],
        { secondStep: true, now },
      )
      await writeJournalRunsAsync(doneRun.specId, [doneRun], env)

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
      expect(await store.read(kd1)).toBeNull()
    })
  })

  describe('AT2: mediaUpload blob recovery parity with projectRun', () => {
    it('projects confirmed, pending in-flight, and uncertain blob claims with exact projectRun parity and releases only confirmed receipts & blob owners', async () => {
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

      const blobRefs = [
        makeBlobRef(0, b0Id, { scopeKey: k0, attemptId: c0.record.attemptId }),
        makeBlobRef(1, b1Id, { scopeKey: k1, attemptId: c1.attemptId }),
        makeBlobRef(2, b2Id, { scopeKey: k2, attemptId: c2.record.attemptId }),
      ]
      const run = makeMediaRun(specId, runId, blobRefs, { secondStep: true, now })
      await writeJournalRunsAsync(run.specId, [run], env)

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
      const expected = projectRun(planForSingleStep(run), claims, { mode: 'reload' })

      const [recovered] = await recoverInterruptedRunsAsync(specId, env)
      expect(recovered).toBeDefined()
      expect(recovered!.status).toBe(expected.status)
      expect(recovered!.blobRefs).toEqual(expected.blobRefs)
      expect(recovered!.steps[0]?.status).toBe(expected.steps[0]?.status)
      expect(recovered!.steps[0]?.scopeKey).toBe(expected.steps[0]?.scopeKey)
      expect(recovered!.steps[0]?.attemptId).toBe(expected.steps[0]?.attemptId)
      expect(recovered!.steps[0]?.revision).toBe(expected.steps[0]?.revision)

      // Confirmed receipt & blob bytes released; pending/uncertain receipts & blobs retained.
      expect(await store.read(k0)).toBeNull()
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
      const kd1 = transactionBlobScopeKey(doneSpec, doneRunId, 'uploadDocs', 1, 'blob-1')
      const cd1 = await runDurableEffect({
        store,
        scopeKey: kd1,
        payload: { blobId: 'blob-1' },
        terminal: 'retain',
        dispatch: async () => ({ outcome: 'confirmed', output: { uploaded: true } }),
      })
      const doneRun = makeMediaRun(
        doneSpec,
        doneRunId,
        [
          makeBlobRef(0, 'blob-0', { uploaded: true, status: 'confirmed' }),
          makeBlobRef(1, 'blob-1', { scopeKey: kd1, attemptId: cd1.record.attemptId }),
        ],
        { secondStep: true, now },
      )
      await writeJournalRunsAsync(doneRun.specId, [doneRun], env)

      const [recDone] = await recoverInterruptedRunsAsync(doneSpec, env)
      const dRun = recDone!
      expect(dRun.status).toBe('paused_failed')
      expect(dRun.currentStepIndex).toBe(1)
      expect(dRun.steps[0]!.status).toBe('confirmed')
      expect(dRun.stepOutputs['uploadDocs']).toEqual({ uploadedCount: 2 })
      expect(dRun.blobRefs.every((ref) => ref.uploaded && ref.status === 'confirmed')).toBe(true)
      expect(await store.read(kd1)).toBeNull()
    })

    it('avoids false paused_unconfirmed on partial confirmed blob with unstarted sibling or rejected blob claim', async () => {
      const now = 1_780_000_000_000
      const { env, store } = makeEnv(now)

      // 1. Partial confirmed blob 0 + unstarted blob 1 with stale step.attemptId -> paused_failed.
      const partialSpec = 'proj-media-partial'
      const partialRunId = 'run-media-partial'
      const kp0 = transactionBlobScopeKey(partialSpec, partialRunId, 'uploadDocs', 0, 'blob-p0')
      const cp0 = await runDurableEffect({
        store,
        scopeKey: kp0,
        payload: { blobId: 'blob-p0' },
        terminal: 'retain',
        dispatch: async () => ({ outcome: 'confirmed', output: { uploaded: true } }),
      })
      const partialRun = makeMediaRun(
        partialSpec,
        partialRunId,
        [
          makeBlobRef(0, 'blob-p0', { scopeKey: kp0, attemptId: cp0.record.attemptId }),
          makeBlobRef(1, 'blob-p1'),
        ],
        {
          stepOverrides: { scopeKey: kp0, attemptId: cp0.record.attemptId },
          now,
        },
      )
      await writeJournalRunsAsync(partialRun.specId, [partialRun], env)

      const [recPartial] = await recoverInterruptedRunsAsync(partialSpec, env)
      const pRun = recPartial!
      expect(pRun.status).toBe('paused_failed')
      expect(pRun.steps[0]!.status).toBe('pending')
      expect(pRun.steps[0]!.attemptId).toBeUndefined()
      expect(pRun.blobRefs[0]!.uploaded).toBe(true)
      expect(pRun.blobRefs[0]!.status).toBe('confirmed')
      expect(pRun.blobRefs[1]!.uploaded).toBe(false)
      expect(pRun.blobRefs[1]!.status).toBe('pending')
      expect(await store.read(kp0)).toBeNull()

      // 2. Rejected blob claim -> rejected step & paused_failed run (not paused_unconfirmed).
      const rejSpec = 'proj-media-rejected'
      const rejRunId = 'run-media-rej'
      const kr0 = transactionBlobScopeKey(rejSpec, rejRunId, 'uploadDocs', 0, 'blob-r0')
      const cr0 = await runDurableEffect({
        store,
        scopeKey: kr0,
        payload: { blobId: 'blob-r0' },
        terminal: 'retain',
        dispatch: async () => ({ outcome: 'rejected', message: 'Attachment rejected by AIS' }),
      })
      const rejRun = makeMediaRun(
        rejSpec,
        rejRunId,
        [makeBlobRef(0, 'blob-r0', { scopeKey: kr0, attemptId: cr0.record.attemptId })],
        {
          stepOverrides: { scopeKey: kr0, attemptId: cr0.record.attemptId },
          now,
        },
      )
      await writeJournalRunsAsync(rejRun.specId, [rejRun], env)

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

function makeDirectRun(
  specId: string,
  runId: string,
  steps: readonly JournalStepRecord[],
  options?: {
    readonly stepOutputs?: Readonly<Record<string, unknown>>
    readonly status?: JournalRunRecord['status']
    readonly currentStepIndex?: number
    readonly now?: number
  },
): JournalRunRecord {
  const now = options?.now ?? 1_780_000_000_000
  return {
    schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
    runId,
    specId,
    transactionId: 'tx-direct',
    label: 'Direct Transaction',
    status: options?.status ?? 'running',
    currentStepIndex: options?.currentStepIndex ?? 0,
    steps,
    stepOutputs: options?.stepOutputs ?? {},
    blobRefs: [],
    createdAt: now,
    updatedAt: now,
  }
}

describe('r6-4e-3c2: mutation-journal direct-step (orchestration & printLabel) recovery delegates to Tier-0 projectRun', () => {
  it('projects confirmed orchestration claims with { stepOutput } and { reply, extracted } through projectRun and releases receipts', async () => {
    const now = 1_780_000_000_000
    const { env, store } = makeEnv(now)
    const specOk = 'proj-direct-confirmed'
    const runIdOk = 'run-direct-ok'
    const k1 = transactionStepScopeKey(specOk, runIdOk, 'createHdr')
    const k2 = transactionStepScopeKey(specOk, runIdOk, 'createLine')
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
    const okRun = makeDirectRun(
      specOk,
      runIdOk,
      [
        {
          stepId: 'createHdr',
          label: 'Create Header',
          kind: 'orchestration',
          status: 'pending',
          attempts: 1,
          scopeKey: k1,
          attemptId: c1.record.attemptId,
          updatedAt: now,
        },
        {
          stepId: 'createLine',
          label: 'Create Line',
          kind: 'orchestration',
          status: 'pending',
          attempts: 1,
          scopeKey: k2,
          attemptId: c2.record.attemptId,
          updatedAt: now,
        },
        {
          stepId: 'finalize',
          label: 'Finalize',
          kind: 'orchestration',
          status: 'pending',
          attempts: 0,
          updatedAt: now,
        },
      ],
      { now },
    )
    await writeJournalRunsAsync(okRun.specId, [okRun], env)

    const expectedOk = projectRun(
      planForSingleStep(okRun),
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
    expect(await store.read(k1)).toBeNull()
    expect(await store.read(k2)).toBeNull()
  })

  it('projects confirmed orchestration claim with undefined output using existing stepOutputs or missing-step-output repair', async () => {
    const now = 1_780_000_000_000
    const { env, store } = makeEnv(now)

    // 1. Existing stepOutputs[stepId] present -> confirms & releases receipt.
    const specExist = 'proj-direct-existing-out'
    const runIdExist = 'run-direct-exist'
    const kExist = transactionStepScopeKey(specExist, runIdExist, 'postHdr')
    const cExist = await runDurableEffect({
      store,
      scopeKey: kExist,
      payload: { step: 'postHdr' },
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'confirmed', output: undefined }),
    })
    const existRun = makeDirectRun(
      specExist,
      runIdExist,
      [
        {
          stepId: 'postHdr',
          label: 'Post Header',
          kind: 'orchestration',
          status: 'pending',
          attempts: 1,
          scopeKey: kExist,
          attemptId: cExist.record.attemptId,
          updatedAt: now,
        },
        {
          stepId: 'nextStep',
          label: 'Next Step',
          kind: 'orchestration',
          status: 'pending',
          attempts: 0,
          updatedAt: now,
        },
      ],
      { stepOutputs: { postHdr: { docNumber: 'EXISTING-77' } }, now },
    )
    await writeJournalRunsAsync(existRun.specId, [existRun], env)

    const [recoveredExist] = await recoverInterruptedRunsAsync(specExist, env)
    const recExist = recoveredExist!
    expect(recExist.status).toBe('paused_failed')
    expect(recExist.currentStepIndex).toBe(1)
    expect(recExist.steps[0]!.status).toBe('confirmed')
    expect(recExist.steps[0]!.outputRepairKind).toBeUndefined()
    expect(recExist.steps[0]!.message).toBeUndefined()
    expect(recExist.stepOutputs['postHdr']).toEqual({ docNumber: 'EXISTING-77' })
    expect(await store.read(kExist)).toBeNull()

    // 2. Missing stepOutputs[stepId] -> enters missing-step-output & retains confirmed receipt.
    const specMiss = 'proj-direct-missing-out'
    const runIdMiss = 'run-direct-miss'
    const kMiss = transactionStepScopeKey(specMiss, runIdMiss, 'postHdr')
    const cMiss = await runDurableEffect({
      store,
      scopeKey: kMiss,
      payload: { step: 'postHdr' },
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'confirmed', output: undefined }),
    })
    const missRun = makeDirectRun(
      specMiss,
      runIdMiss,
      [
        {
          stepId: 'postHdr',
          label: 'Post Header',
          kind: 'orchestration',
          status: 'pending',
          attempts: 1,
          scopeKey: kMiss,
          attemptId: cMiss.record.attemptId,
          updatedAt: now,
        },
      ],
      { now },
    )
    await writeJournalRunsAsync(missRun.specId, [missRun], env)

    const expectedMiss = projectRun(
      planForSingleStep(missRun),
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

    const blkRun = makeDirectRun(
      specBlk,
      runIdBlk,
      [
        {
          stepId: 'sPend',
          label: 'Pending Step',
          kind: 'orchestration',
          status: 'pending',
          attempts: 1,
          scopeKey: kPend,
          attemptId: cPend.attemptId,
          updatedAt: now,
        },
        {
          stepId: 'sUnc',
          label: 'Uncertain Step',
          kind: 'orchestration',
          status: 'pending',
          attempts: 1,
          scopeKey: kUnc,
          attemptId: cUnc.record.attemptId,
          updatedAt: now,
        },
        {
          stepId: 'sQuar',
          label: 'Quarantined Step',
          kind: 'orchestration',
          status: 'pending',
          attempts: 1,
          scopeKey: kQuar,
          attemptId: cQuar.attemptId,
          updatedAt: now,
        },
      ],
      { now },
    )
    await writeJournalRunsAsync(blkRun.specId, [blkRun], env)

    const expectedBlk = projectRun(
      planForSingleStep(blkRun),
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

  it('projects rejected orchestration claim as paused_failed and in-flight attemptId without store claim as paused_unconfirmed', async () => {
    const now = 1_780_000_000_000
    const { env, store } = makeEnv(now)

    const specRej = 'proj-direct-rejected'
    const runIdRej = 'run-direct-rej'
    const kRej = transactionStepScopeKey(specRej, runIdRej, 'postOrder')
    const cRej = await runDurableEffect({
      store,
      scopeKey: kRej,
      payload: { step: 'postOrder' },
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'rejected', message: 'JDE validation failed' }),
    })
    const rejRun = makeDirectRun(
      specRej,
      runIdRej,
      [
        {
          stepId: 'postOrder',
          label: 'Post Order',
          kind: 'orchestration',
          status: 'pending',
          attempts: 1,
          scopeKey: kRej,
          attemptId: cRej.record.attemptId,
          revision: cRej.record.revision,
          updatedAt: now,
        },
      ],
      { now },
    )
    await writeJournalRunsAsync(rejRun.specId, [rejRun], env)

    const [recoveredRej] = await recoverInterruptedRunsAsync(specRej, env)
    const recRej = recoveredRej!
    expect(recRej.status).toBe('paused_failed')
    expect(recRej.steps[0]!.status).toBe('rejected')
    expect(recRej.steps[0]!.message).toBe('JDE validation failed')
    expect(recRej.steps[0]!.attemptId).toBeUndefined()
    expect(recRej.steps[0]!.scopeKey).toBeUndefined()

    const specFly = 'proj-direct-inflight-noclaim'
    const runIdFly = 'run-direct-fly'
    const flyRun = makeDirectRun(
      specFly,
      runIdFly,
      [
        {
          stepId: 'postOrder',
          label: 'Post Order',
          kind: 'orchestration',
          status: 'pending',
          attempts: 1,
          attemptId: 'fly-att-1',
          updatedAt: now,
        },
      ],
      { now },
    )
    await writeJournalRunsAsync(flyRun.specId, [flyRun], env)
    const [recoveredFly] = await recoverInterruptedRunsAsync(specFly, env)
    const recFly = recoveredFly!
    expect(recFly.status).toBe('paused_unconfirmed')
    expect(recFly.steps[0]!.status).toBe('uncertain')
    expect(recFly.steps[0]!.attemptId).toBe('fly-att-1')
  })

  it('projects confirmed printLabel claims (with and without output) through projectRun and releases receipts', async () => {
    const now = 1_780_000_000_000
    const { env, store } = makeEnv(now)

    // 1. Confirmed printLabel with output after confirmed freshness step -> completes run & releases receipt.
    const specDone = 'proj-print-done'
    const runIdDone = 'run-print-done'
    const kPrint = transactionPrintScopeKey(specDone, runIdDone, 'printTag')
    const cPrint = await runDurableEffect({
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
    const doneRun = makeDirectRun(
      specDone,
      runIdDone,
      [
        {
          stepId: 'checkFresh',
          label: 'Check Freshness',
          kind: 'freshness',
          status: 'confirmed',
          attempts: 1,
          updatedAt: now,
        },
        {
          stepId: 'printTag',
          label: 'Print Tag',
          kind: 'printLabel',
          status: 'pending',
          attempts: 1,
          scopeKey: kPrint,
          attemptId: cPrint.record.attemptId,
          updatedAt: now,
        },
      ],
      { currentStepIndex: 1, now },
    )
    await writeJournalRunsAsync(doneRun.specId, [doneRun], env)
    expect(await recoverInterruptedRunsAsync(specDone, env)).toEqual([])
    expect(await store.read(kPrint)).toBeNull()

    // 2. Confirmed printLabel with output: undefined confirms (no missing-step-output) & advances to next step.
    const specNoOut = 'proj-print-no-out'
    const runIdNoOut = 'run-print-no-out'
    const kNoOut = transactionPrintScopeKey(specNoOut, runIdNoOut, 'printTag')
    const cNoOut = await runDurableEffect({
      store,
      scopeKey: kNoOut,
      payload: { step: 'printTag' },
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'confirmed', output: undefined, message: 'Printer ack' }),
    })
    const noOutRun = makeDirectRun(
      specNoOut,
      runIdNoOut,
      [
        {
          stepId: 'printTag',
          label: 'Print Tag',
          kind: 'printLabel',
          status: 'pending',
          attempts: 1,
          scopeKey: kNoOut,
          attemptId: cNoOut.record.attemptId,
          updatedAt: now,
        },
        {
          stepId: 'afterPrint',
          label: 'After Print',
          kind: 'orchestration',
          status: 'pending',
          attempts: 0,
          updatedAt: now,
        },
      ],
      { now },
    )
    await writeJournalRunsAsync(noOutRun.specId, [noOutRun], env)
    const [recoveredNoOut] = await recoverInterruptedRunsAsync(specNoOut, env)
    const recNoOut = recoveredNoOut!
    expect(recNoOut.status).toBe('paused_failed')
    expect(recNoOut.currentStepIndex).toBe(1)
    expect(recNoOut.steps[0]!.status).toBe('confirmed')
    expect(recNoOut.steps[0]!.outputRepairKind).toBeUndefined()
    expect(recNoOut.steps[0]!.message).toBe('Printer ack')
    expect(await store.read(kNoOut)).toBeNull()
  })

  it('projects printLabel uncertain, quarantined, and rejected claims with exact projectRun parity', async () => {
    const now = 1_780_000_000_000
    const { env, casKv, store } = makeEnv(now)

    const specBlk = 'proj-print-blocking'
    const runIdBlk = 'run-print-blk'
    const kPUnc = transactionPrintScopeKey(specBlk, runIdBlk, 'print1')
    const kPQuar = transactionPrintScopeKey(specBlk, runIdBlk, 'print2')
    const cPUnc = await runDurableEffect({
      store,
      scopeKey: kPUnc,
      payload: { step: 'print1' },
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'uncertain', message: 'Bluetooth printer disconnected' }),
    })
    await casKv.cas(kPQuar, null, '{corrupt-print-claim')
    const cPQuar = (await store.read(kPQuar))!
    const pBlkRun = makeDirectRun(
      specBlk,
      runIdBlk,
      [
        {
          stepId: 'print1',
          label: 'Print 1',
          kind: 'printLabel',
          status: 'pending',
          attempts: 1,
          scopeKey: kPUnc,
          attemptId: cPUnc.record.attemptId,
          updatedAt: now,
        },
        {
          stepId: 'print2',
          label: 'Print 2',
          kind: 'printLabel',
          status: 'pending',
          attempts: 1,
          scopeKey: kPQuar,
          attemptId: cPQuar.attemptId,
          updatedAt: now,
        },
      ],
      { now },
    )
    await writeJournalRunsAsync(pBlkRun.specId, [pBlkRun], env)

    const expPBlk = projectRun(
      planForSingleStep(pBlkRun),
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
    const cPRej = await runDurableEffect({
      store,
      scopeKey: kPRej,
      payload: { step: 'printTag' },
      terminal: 'retain',
      dispatch: async () => ({ outcome: 'rejected', message: 'Printer offline before send' }),
    })
    const pRejRun = makeDirectRun(
      specPRej,
      runIdPRej,
      [
        {
          stepId: 'printTag',
          label: 'Print Tag',
          kind: 'printLabel',
          status: 'pending',
          attempts: 1,
          scopeKey: kPRej,
          attemptId: cPRej.record.attemptId,
          revision: cPRej.record.revision,
          updatedAt: now,
        },
      ],
      { now },
    )
    await writeJournalRunsAsync(pRejRun.specId, [pRejRun], env)
    const [recoveredPRej] = await recoverInterruptedRunsAsync(specPRej, env)
    const recPRej = recoveredPRej!
    expect(recPRej.status).toBe('paused_failed')
    expect(recPRej.steps[0]!.status).toBe('rejected')
    expect(recPRej.steps[0]!.message).toBe('Printer offline before send')
    expect(recPRej.steps[0]!.attemptId).toBeUndefined()
  })
})
