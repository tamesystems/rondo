import { describe, expect, it } from 'vite-plus/test'

import {
  areStepPrerequisitesConfirmed,
  buildForEachProjectedOutput,
  captureProjectedStepOutput,
  projectRun,
  type ImmutableRunPlan,
  type ProjectRunOptions,
  type RunClaimInput,
} from './project-run.ts'

type TestUnit = NonNullable<ProjectRunOptions['unitManifests']>[string][number]

function makeFullPlan(overrides: Partial<ImmutableRunPlan> = {}): ImmutableRunPlan {
  return {
    runId: 'run-1',
    specId: 'recv-stack',
    branchPlant: 'M30',
    planHash: 'plan-hash-1',
    transactionId: 'tx-receive',
    label: 'Receive Order',
    initialStatus: 'running',
    createdAt: 1_000,
    steps: [
      {
        stepId: 'checkFresh',
        label: 'Check Freshness',
        kind: 'freshness',
        requiresStepOutput: false,
        requiresServerId: false,
        dependsOnStepIds: [],
      },
      {
        stepId: 'createHeader',
        label: 'Create Header',
        kind: 'orchestration',
        requiresStepOutput: true,
        requiresServerId: false,
        dependsOnStepIds: ['checkFresh'],
      },
      {
        stepId: 'createLines',
        label: 'Create Lines',
        kind: 'forEach',
        requiresStepOutput: false,
        requiresServerId: true,
        dependsOnStepIds: ['createHeader'],
      },
      {
        stepId: 'uploadPhotos',
        label: 'Upload Photos',
        kind: 'mediaUpload',
        requiresStepOutput: false,
        requiresServerId: false,
        dependsOnStepIds: ['createLines'],
      },
      {
        stepId: 'printReceipt',
        label: 'Print Receipt',
        kind: 'printLabel',
        requiresStepOutput: false,
        requiresServerId: false,
        dependsOnStepIds: ['uploadPhotos'],
      },
    ],
    blobRefs: [
      {
        stepId: 'uploadPhotos',
        attachmentIndex: 0,
        blobId: 'blob-a',
        fileName: 'pallet-1.jpg',
        mimeType: 'image/jpeg',
      },
      {
        stepId: 'uploadPhotos',
        attachmentIndex: 1,
        blobId: 'blob-b',
        fileName: 'pallet-2.jpg',
        mimeType: 'image/jpeg',
      },
    ],
    ...overrides,
  }
}

const SAMPLE_UNITS: readonly TestUnit[] = [
  {
    unitKey: 'createLines::L1',
    tempId: 'TMP-1',
    resolvedInputs: { Line: '1' },
    mappedPayload: { inputs: [{ name: 'Line', value: '1' }] },
  },
  {
    unitKey: 'createLines::L2',
    tempId: 'TMP-2',
    resolvedInputs: { Line: '2' },
    mappedPayload: { inputs: [{ name: 'Line', value: '2' }] },
  },
]

function makeConfirmedClaims(): readonly RunClaimInput[] {
  return [
    {
      target: { kind: 'step', stepId: 'createHeader' },
      scopeKey: 'v2|tx-step|recv-stack|M30|run-1|createHeader',
      attemptId: 'att-hdr',
      revision: 'rev-hdr',
      status: 'confirmed',
      attempts: 2,
      output: { reply: { docNo: 'DOC-9' }, extracted: 'DOC-9' },
      message: 'Header created',
      updatedAtMs: 1_100,
    },
    {
      target: { kind: 'unit', stepId: 'createLines', unitKey: 'createLines::L1' },
      scopeKey: 'v2|tx-unit|recv-stack|M30|run-1|createLines|createLines::L1',
      attemptId: 'att-u1',
      revision: 'rev-u1',
      status: 'confirmed',
      attempts: 1,
      output: { serverId: ' SRV-101 ', requiresServerId: true },
      message: 'Line 1 ok',
      updatedAtMs: 1_200,
    },
    {
      target: { kind: 'unit', stepId: 'createLines', unitKey: 'createLines::L2' },
      scopeKey: 'v2|tx-unit|recv-stack|M30|run-1|createLines|createLines::L2',
      attemptId: 'att-u2',
      revision: 'rev-u2',
      status: 'confirmed',
      attempts: 2,
      output: { serverId: 'SRV-102' },
      updatedAtMs: 1_250,
    },
    {
      target: { kind: 'blob', stepId: 'uploadPhotos', attachmentIndex: 0, blobId: 'blob-a' },
      scopeKey: 'v2|tx-blob|recv-stack|M30|run-1|uploadPhotos|0|blob-a',
      attemptId: 'att-b0',
      revision: 'rev-b0',
      status: 'confirmed',
      attempts: 2,
      updatedAtMs: 1_300,
    },
    {
      target: { kind: 'blob', stepId: 'uploadPhotos', attachmentIndex: 1, blobId: 'blob-b' },
      scopeKey: 'v2|tx-blob|recv-stack|M30|run-1|uploadPhotos|1|blob-b',
      attemptId: 'att-b1',
      revision: 'rev-b1',
      status: 'confirmed',
      attempts: 3,
      message: 'Uploaded photo 2',
      updatedAtMs: 1_350,
    },
    {
      target: { kind: 'print', stepId: 'printReceipt' },
      scopeKey: 'v2|tx-print|recv-stack|M30|run-1|printReceipt',
      attemptId: 'att-prt',
      revision: 'rev-prt',
      status: 'confirmed',
      output: { printed: true, jobId: 'JOB-7' },
      message: 'Printed',
      updatedAtMs: 1_400,
    },
  ]
}

describe('Tier-0 projectRun decision kernel', () => {
  describe('captureProjectedStepOutput and buildForEachProjectedOutput', () => {
    it('captures orchestration reply and extracted outputs without mutating inputs', () => {
      const replyObj = { orderNo: 'SO-100', jde__status: 'SUCCESS' }
      expect(captureProjectedStepOutput(replyObj, 'SO-100')).toEqual({
        orderNo: 'SO-100',
        jde__status: 'SUCCESS',
        value: 'SO-100',
      })
      expect(captureProjectedStepOutput(replyObj, replyObj)).toBe(replyObj)
      expect(captureProjectedStepOutput(replyObj, undefined)).toBe(replyObj)
      expect(captureProjectedStepOutput('raw-reply', 'extracted-val')).toBe('extracted-val')
      expect(captureProjectedStepOutput([1, 2], 'extracted-arr')).toBe('extracted-arr')
      expect(captureProjectedStepOutput(null, 'extracted-null')).toBe('extracted-null')
      expect(captureProjectedStepOutput(undefined, 42)).toBe(42)
      expect(captureProjectedStepOutput(undefined, undefined)).toBeUndefined()
    })

    it('builds canonical forEach step output with idMap populated only for confirmed units with non-empty tempId and serverId', () => {
      const out = buildForEachProjectedOutput([
        { unitKey: 'u1', tempId: 'TMP-1', serverId: 'SRV-1', status: 'confirmed' },
        { unitKey: 'u2', tempId: 'TMP-2', serverId: '', status: 'confirmed' },
        { unitKey: 'u3', tempId: '', serverId: 'SRV-3', status: 'confirmed' },
        { unitKey: 'u4', serverId: 'SRV-4', status: 'confirmed' },
        { unitKey: 'u5', tempId: 'TMP-5', serverId: 'SRV-5', status: 'uncertain' },
        { unitKey: 'u6', tempId: 'TMP-6', status: 'pending' },
      ])
      expect(out.idMap).toEqual({ 'TMP-1': 'SRV-1' })
      expect(out.units).toEqual([
        { unitKey: 'u1', tempId: 'TMP-1', serverId: 'SRV-1', status: 'confirmed' },
        { unitKey: 'u2', tempId: 'TMP-2', serverId: '', status: 'confirmed' },
        { unitKey: 'u3', tempId: '', serverId: 'SRV-3', status: 'confirmed' },
        { unitKey: 'u4', serverId: 'SRV-4', status: 'confirmed' },
        { unitKey: 'u5', tempId: 'TMP-5', serverId: 'SRV-5', status: 'uncertain' },
        { unitKey: 'u6', tempId: 'TMP-6', status: 'pending' },
      ])
    })
  })

  describe('AT1: multi-step live and reload projection', () => {
    it('advances currentStepIndex contiguously, populates all step outputs, tracks attempts/timestamps, and completes', () => {
      const plan = makeFullPlan()
      const claims = makeConfirmedClaims()
      const opts: ProjectRunOptions = {
        mode: 'live',
        localSteps: {
          checkFresh: {
            status: 'confirmed',
            output: { fresh: true, verified: 2 },
            message: 'Fresh',
            updatedAtMs: 1_050,
          },
        },
        unitManifests: { createLines: SAMPLE_UNITS },
      }

      const projected = projectRun(plan, claims, opts)
      expect(projected.status).toBe('completed')
      expect(projected.currentStepIndex).toBe(5)
      expect(projected.branchPlant).toBe('M30')
      expect(projected.planHash).toBe('plan-hash-1')
      expect(projected.updatedAt).toBe(1_400)
      expect(projected.steps[0]?.updatedAt).toBe(1_050)
      expect(projected.steps[1]?.attempts).toBe(2)
      expect(projected.steps[2]?.attempts).toBe(3)
      expect(projected.steps[2]?.subUnits?.[1]?.attempts).toBe(2)
      expect(projected.steps[3]?.attempts).toBe(5)
      expect(projected.stepOutputs).toEqual({
        checkFresh: { fresh: true, verified: 2 },
        createHeader: { docNo: 'DOC-9', value: 'DOC-9' },
        createLines: {
          units: [
            {
              unitKey: 'createLines::L1',
              tempId: 'TMP-1',
              serverId: 'SRV-101',
              status: 'confirmed',
            },
            {
              unitKey: 'createLines::L2',
              tempId: 'TMP-2',
              serverId: 'SRV-102',
              status: 'confirmed',
            },
          ],
          idMap: { 'TMP-1': 'SRV-101', 'TMP-2': 'SRV-102' },
        },
        uploadPhotos: { uploadedCount: 2 },
        printReceipt: { printed: true, jobId: 'JOB-7' },
      })
      expect(projected.blobRefs.every((ref) => ref.uploaded && ref.status === 'confirmed')).toBe(
        true,
      )
      expect(projected.steps[1]?.attemptId).toBeUndefined()

      const reloaded = projectRun(plan, claims, { ...opts, mode: 'reload' })
      expect(reloaded.status).toBe('completed')
      expect(reloaded.currentStepIndex).toBe(5)
    })

    it('extracts direct orchestration outputs across stepOutput, reply-only, extracted-only, and scalar formats', () => {
      const plan = makeFullPlan()
      const mkClaim = (output: unknown): RunClaimInput => ({
        target: { kind: 'step', stepId: 'createHeader' },
        scopeKey: 'v2|tx-step|recv-stack|M30|run-1|createHeader',
        attemptId: 'att-1',
        revision: 'rev-1',
        status: 'confirmed',
        output,
        updatedAtMs: 1_100,
      })

      const withStepOut = projectRun(
        plan,
        [mkClaim({ stepOutput: { custom: 1 }, reply: { raw: 2 }, extracted: '2' })],
        { mode: 'live' },
      )
      expect(withStepOut.stepOutputs['createHeader']).toEqual({ custom: 1 })

      const withUndefStepOut = projectRun(
        plan,
        [mkClaim({ stepOutput: undefined, reply: { raw: 2 }, extracted: '2' })],
        { mode: 'live' },
      )
      expect(withUndefStepOut.stepOutputs['createHeader']).toEqual({ raw: 2, value: '2' })

      const replyOnly = projectRun(plan, [mkClaim({ reply: { doc: 'R1' } })], { mode: 'live' })
      expect(replyOnly.stepOutputs['createHeader']).toEqual({ doc: 'R1' })

      const extractedOnly = projectRun(plan, [mkClaim({ extracted: 'E1' })], { mode: 'live' })
      expect(extractedOnly.stepOutputs['createHeader']).toBe('E1')

      const scalar = projectRun(plan, [mkClaim('SCALAR')], { mode: 'live' })
      expect(scalar.stepOutputs['createHeader']).toBe('SCALAR')
    })

    it('keeps pending claims pending in live mode and transitions them to uncertain / paused_unconfirmed on reload', () => {
      const plan = makeFullPlan()
      const claims: readonly RunClaimInput[] = [
        {
          target: { kind: 'step', stepId: 'createHeader' },
          scopeKey: 'v2|tx-step|recv-stack|M30|run-1|createHeader',
          attemptId: 'att-pending-1',
          revision: 'rev-pending-1',
          status: 'pending',
          attempts: 1,
          updatedAtMs: 1_100,
        },
      ]
      const localSteps = {
        checkFresh: { status: 'confirmed' as const, output: { fresh: true }, updatedAtMs: 1_050 },
      }

      const live = projectRun(plan, claims, { mode: 'live', localSteps })
      const liveStep1 = live.steps[1]!
      expect(live.status).toBe('running')
      expect(live.currentStepIndex).toBe(1)
      expect(liveStep1.status).toBe('pending')
      expect(liveStep1.scopeKey).toBe('v2|tx-step|recv-stack|M30|run-1|createHeader')
      expect(liveStep1.attemptId).toBe('att-pending-1')
      expect(liveStep1.revision).toBe('rev-pending-1')
      expect(live.steps[4]!.status).toBe('pending')
      expect(live.blobRefs[0]!.uploaded).toBe(false)
      expect(live.blobRefs[0]!.status).toBe('pending')

      const reload = projectRun(plan, claims, { mode: 'reload', localSteps })
      const reloadStep1 = reload.steps[1]!
      expect(reload.status).toBe('paused_unconfirmed')
      expect(reload.currentStepIndex).toBe(1)
      expect(reloadStep1.status).toBe('uncertain')
      expect(reloadStep1.scopeKey).toBe('v2|tx-step|recv-stack|M30|run-1|createHeader')
      expect(reloadStep1.attemptId).toBe('att-pending-1')
      expect(reloadStep1.revision).toBe('rev-pending-1')
      expect(reloadStep1.message).toContain('Session interrupted')
    })

    it('projects uncertain and quarantined claims with exact messages and priority over rejected claims', () => {
      const plan = makeFullPlan()
      const uncertainRun = projectRun(
        plan,
        [
          {
            target: { kind: 'step', stepId: 'createHeader' },
            scopeKey: 'v2|tx-step|recv-stack|M30|run-1|createHeader',
            attemptId: 'att-unc',
            revision: 'rev-unc',
            status: 'uncertain',
            message: 'Network dropped',
            updatedAtMs: 1_200,
          },
          {
            target: { kind: 'print', stepId: 'printReceipt' },
            scopeKey: 'v2|tx-print|recv-stack|M30|run-1|printReceipt',
            attemptId: 'att-rej',
            revision: 'rev-rej',
            status: 'rejected',
            message: 'Printer offline',
            updatedAtMs: 1_250,
          },
        ],
        { mode: 'live' },
      )
      expect(uncertainRun.status).toBe('paused_unconfirmed')
      expect(uncertainRun.steps[1]?.status).toBe('uncertain')
      expect(uncertainRun.steps[1]?.message).toBe('Network dropped')
      expect(uncertainRun.steps[1]?.attemptId).toBe('att-unc')
      expect(uncertainRun.steps[1]?.revision).toBe('rev-unc')

      const quarantinedRun = projectRun(
        plan,
        [
          {
            target: { kind: 'step', stepId: 'createHeader' },
            scopeKey: 'v2|tx-step|recv-stack|M30|run-1|createHeader',
            attemptId: 'att-q',
            revision: 'rev-q',
            status: 'quarantined',
            updatedAtMs: 1_200,
          },
        ],
        { mode: 'reload' },
      )
      expect(quarantinedRun.status).toBe('paused_unconfirmed')
      expect(quarantinedRun.steps[1]?.status).toBe('uncertain')
      expect(quarantinedRun.steps[1]?.message).toContain('quarantined')
      expect(quarantinedRun.steps[1]?.attemptId).toBe('att-q')
      expect(quarantinedRun.steps[1]?.revision).toBe('rev-q')
    })

    it('projects rejected claims, local failures, discarded runs, and queued activity transitions', () => {
      const plan = makeFullPlan({ initialStatus: 'queued' })
      const untouchedLive = projectRun(plan, [], { mode: 'live' })
      expect(untouchedLive.status).toBe('queued')
      expect(untouchedLive.steps[0]?.status).toBe('pending')
      expect(projectRun(plan, [], { mode: 'reload' }).status).toBe('queued')

      // Each activity source transitions queued -> running (live) / paused_failed (reload)
      expect(projectRun(plan, [], { mode: 'live', lifecycleStatus: 'running' }).status).toBe(
        'running',
      )
      expect(projectRun(plan, [], { mode: 'reload', lifecycleStatus: 'running' }).status).toBe(
        'paused_failed',
      )
      expect(
        projectRun(plan, [], {
          mode: 'live',
          localSteps: { checkFresh: { status: 'confirmed', output: { fresh: true } } },
        }).status,
      ).toBe('running')
      expect(
        projectRun(plan, [], { mode: 'live', unitManifests: { createLines: SAMPLE_UNITS } }).status,
      ).toBe('running')
      expect(
        projectRun(
          plan,
          [
            {
              target: { kind: 'step', stepId: 'createHeader' },
              scopeKey: 'v2|tx-step|recv-stack|M30|run-1|createHeader',
              attemptId: 'att-p',
              revision: 'rev-p',
              status: 'pending',
              updatedAtMs: 1_100,
            },
          ],
          { mode: 'live' },
        ).status,
      ).toBe('running')

      // Local rejected freshness step MUST NOT populate stepOutputs even if output was supplied
      const localRejected = projectRun(plan, [], {
        mode: 'live',
        localSteps: {
          checkFresh: {
            status: 'rejected',
            output: { stale: true },
            message: 'Rows drifted',
            updatedAtMs: 1_080,
          },
        },
      })
      expect(localRejected.status).toBe('paused_failed')
      expect(localRejected.steps[0]?.status).toBe('rejected')
      expect(localRejected.steps[0]?.message).toBe('Rows drifted')
      expect(localRejected.steps[0]?.updatedAt).toBe(1_080)
      expect(localRejected.stepOutputs['checkFresh']).toBeUndefined()

      // Discarded overrides rejected/active state
      expect(
        projectRun(plan, [], {
          mode: 'live',
          lifecycleStatus: 'discarded',
          localSteps: { checkFresh: { status: 'rejected', message: 'Failed' } },
        }).status,
      ).toBe('discarded')
    })

    it('aggregates forEach and mediaUpload child states across empty, pending, rejected, in-flight, and local-failure cases', () => {
      const plan = makeFullPlan()

      // Empty forEach manifest confirms immediately with empty units/idMap
      const emptyForEach = projectRun(plan, [], {
        mode: 'live',
        unitManifests: { createLines: [] },
      })
      expect(emptyForEach.steps[2]?.status).toBe('confirmed')
      expect(emptyForEach.stepOutputs['createLines']).toEqual({ units: [], idMap: {} })

      // Pending forEach manifest with 0 confirmed units does NOT populate stepOutputs yet
      const unstartedForEach = projectRun(plan, [], {
        mode: 'live',
        unitManifests: { createLines: SAMPLE_UNITS },
      })
      expect(unstartedForEach.steps[2]?.status).toBe('pending')
      expect(unstartedForEach.steps[2]?.scopeKey).toBeUndefined()
      expect(unstartedForEach.stepOutputs['createLines']).toBeUndefined()

      // In-flight unit 2 surfaces its token on the pending parent step
      const inFlightForEach = projectRun(
        plan,
        [
          {
            target: { kind: 'unit', stepId: 'createLines', unitKey: 'createLines::L2' },
            scopeKey: 'v2|tx-unit|recv-stack|M30|run-1|createLines|createLines::L2',
            attemptId: 'att-u2',
            revision: 'rev-u2',
            status: 'pending',
            updatedAtMs: 1_210,
          },
        ],
        { mode: 'live', unitManifests: { createLines: SAMPLE_UNITS } },
      )
      expect(inFlightForEach.steps[2]?.status).toBe('pending')
      expect(inFlightForEach.steps[2]?.scopeKey).toBe(
        'v2|tx-unit|recv-stack|M30|run-1|createLines|createLines::L2',
      )

      // Rejected unit projects step to rejected / paused_failed
      const rejectedForEach = projectRun(
        plan,
        [
          {
            target: { kind: 'unit', stepId: 'createLines', unitKey: 'createLines::L1' },
            scopeKey: 'v2|tx-unit|recv-stack|M30|run-1|createLines|createLines::L1',
            attemptId: 'att-u1',
            revision: 'rev-u1',
            status: 'rejected',
            message: 'Unit invalid',
            updatedAtMs: 1_220,
          },
        ],
        { mode: 'live', unitManifests: { createLines: SAMPLE_UNITS } },
      )
      expect(rejectedForEach.status).toBe('paused_failed')
      expect(rejectedForEach.steps[2]?.status).toBe('rejected')
      expect(rejectedForEach.steps[2]?.message).toBe('Unit invalid')
    })

    it('projects mediaUpload empty-blob defaults, pre-claim local failures, and non-confirmed blob claims', () => {
      // 0 planned blobs: pending leaves stepOutputs unset; confirmed locally defaults to { uploadedCount: 0 }
      const noBlobPlan = makeFullPlan({ blobRefs: [] })
      const zeroMediaPending = projectRun(noBlobPlan, [], { mode: 'live' })
      expect(zeroMediaPending.steps[3]?.status).toBe('pending')
      expect(zeroMediaPending.stepOutputs['uploadPhotos']).toBeUndefined()

      const zeroMediaDefault = projectRun(noBlobPlan, [], {
        mode: 'live',
        localSteps: { uploadPhotos: { status: 'confirmed' } },
      })
      expect(zeroMediaDefault.steps[3]?.status).toBe('confirmed')
      expect(zeroMediaDefault.stepOutputs['uploadPhotos']).toEqual({ uploadedCount: 0 })

      const zeroMediaCustom = projectRun(noBlobPlan, [], {
        mode: 'live',
        localSteps: {
          uploadPhotos: { status: 'confirmed', output: { uploadedCount: 0, note: 'skipped' } },
        },
      })
      expect(zeroMediaCustom.stepOutputs['uploadPhotos']).toEqual({
        uploadedCount: 0,
        note: 'skipped',
      })

      // Planned blobs with 0 claims honor local pre-dispatch rejection
      const plan = makeFullPlan()
      const localMediaFail = projectRun(plan, [], {
        mode: 'live',
        localSteps: { uploadPhotos: { status: 'rejected', message: 'Blob unreadable' } },
      })
      expect(localMediaFail.steps[3]?.status).toBe('rejected')
      expect(localMediaFail.steps[3]?.message).toBe('Blob unreadable')

      // Once any blob claim exists, durable claims are authoritative over localSteps
      const claimedBlobPending = projectRun(
        plan,
        [
          {
            target: { kind: 'blob', stepId: 'uploadPhotos', attachmentIndex: 0, blobId: 'blob-a' },
            scopeKey: 'v2|tx-blob|recv-stack|M30|run-1|uploadPhotos|0|blob-a',
            attemptId: 'att-b0',
            revision: 'rev-b0',
            status: 'pending',
            updatedAtMs: 1_300,
          },
        ],
        {
          mode: 'live',
          localSteps: { uploadPhotos: { status: 'rejected', message: 'Stale local' } },
        },
      )
      expect(claimedBlobPending.steps[3]?.status).toBe('pending')
      expect(claimedBlobPending.blobRefs[0]?.uploaded).toBe(false)
      expect(claimedBlobPending.blobRefs[0]?.status).toBe('pending')
      expect(claimedBlobPending.blobRefs[0]?.attemptId).toBe('att-b0')
    })
  })

  describe('AT2: forEach missing-server-id retention and exact-token repair', () => {
    function makeMissingServerIdClaims(): readonly RunClaimInput[] {
      return [
        {
          target: { kind: 'step', stepId: 'createHeader' },
          scopeKey: 'v2|tx-step|recv-stack|M30|run-1|createHeader',
          attemptId: 'att-h',
          revision: 'rev-h',
          status: 'confirmed',
          output: { docNo: 'H-1' },
          updatedAtMs: 1_100,
        },
        {
          target: { kind: 'unit', stepId: 'createLines', unitKey: 'createLines::L1' },
          scopeKey: 'v2|tx-unit|recv-stack|M30|run-1|createLines|createLines::L1',
          attemptId: 'att-u1',
          revision: 'rev-u1',
          status: 'confirmed',
          output: { serverId: '   ', requiresServerId: true },
          updatedAtMs: 1_200,
        },
      ]
    }

    it('retains confirmed token with missing-server-id, prioritizes outputRepair over generic uncertain, and ignores mismatched repairs', () => {
      const plan = makeFullPlan()
      const claims = makeMissingServerIdClaims()
      const baseOptions: ProjectRunOptions = {
        mode: 'live',
        localSteps: { checkFresh: { status: 'confirmed', output: { fresh: true } } },
        unitManifests: { createLines: SAMPLE_UNITS },
      }

      const blocked = projectRun(plan, claims, baseOptions)
      expect(blocked.status).toBe('paused_unconfirmed')
      expect(blocked.currentStepIndex).toBe(2)
      expect(blocked.steps[2]?.status).toBe('uncertain')
      expect(blocked.steps[2]?.outputRepairKind).toBe('missing-server-id')
      expect(blocked.steps[2]?.attemptId).toBe('att-u1')
      expect(blocked.steps[2]?.revision).toBe('rev-u1')
      expect(blocked.steps[2]?.subUnits?.[0]?.outputRepairKind).toBe('missing-server-id')

      // Output repair takes priority over an earlier generic uncertain unit
      const repairPriority = projectRun(
        plan,
        [
          {
            target: { kind: 'unit', stepId: 'createLines', unitKey: 'createLines::L1' },
            scopeKey: 'v2|tx-unit|recv-stack|M30|run-1|createLines|createLines::L1',
            attemptId: 'att-u1-unc',
            revision: 'rev-u1-unc',
            status: 'uncertain',
            message: 'Timeout on unit 1',
            updatedAtMs: 1_190,
          },
          {
            target: { kind: 'unit', stepId: 'createLines', unitKey: 'createLines::L2' },
            scopeKey: 'v2|tx-unit|recv-stack|M30|run-1|createLines|createLines::L2',
            attemptId: 'att-u2-rep',
            revision: 'rev-u2-rep',
            status: 'confirmed',
            output: {},
            updatedAtMs: 1_210,
          },
        ],
        baseOptions,
      )
      expect(repairPriority.steps[2]?.outputRepairKind).toBe('missing-server-id')
      expect(repairPriority.steps[2]?.attemptId).toBe('att-u2-rep')

      // Mismatched kind, stepId, unitKey, attemptId, revision, or blank serverId are all ignored
      const wrongRepairs = projectRun(plan, claims, {
        ...baseOptions,
        outputRepairs: [
          {
            kind: 'missing-step-output',
            stepId: 'createLines',
            unitKey: 'createLines::L1',
            expectedAttemptId: 'att-u1',
            expectedRevision: 'rev-u1',
            repairedServerId: 'SRV-999',
          },
          {
            kind: 'missing-server-id',
            stepId: 'otherStep',
            unitKey: 'createLines::L1',
            expectedAttemptId: 'att-u1',
            expectedRevision: 'rev-u1',
            repairedServerId: 'SRV-999',
          },
          {
            kind: 'missing-server-id',
            stepId: 'createLines',
            unitKey: 'createLines::L2',
            expectedAttemptId: 'att-u1',
            expectedRevision: 'rev-u1',
            repairedServerId: 'SRV-999',
          },
          {
            kind: 'missing-server-id',
            stepId: 'createLines',
            unitKey: 'createLines::L1',
            expectedAttemptId: 'att-wrong',
            expectedRevision: 'rev-u1',
            repairedServerId: 'SRV-999',
          },
          {
            kind: 'missing-server-id',
            stepId: 'createLines',
            unitKey: 'createLines::L1',
            expectedAttemptId: 'att-u1',
            expectedRevision: 'rev-wrong',
            repairedServerId: 'SRV-999',
          },
          {
            kind: 'missing-server-id',
            stepId: 'createLines',
            unitKey: 'createLines::L1',
            expectedAttemptId: 'att-u1',
            expectedRevision: 'rev-u1',
            repairedServerId: '   ',
          },
        ],
      })
      expect(wrongRepairs.status).toBe('paused_unconfirmed')
      expect(wrongRepairs.steps[2]?.outputRepairKind).toBe('missing-server-id')
    })

    it('honors requiresServerId on either planStep or claim.output and repairs with exact token', () => {
      const plan = makeFullPlan()
      const claims = makeMissingServerIdClaims()
      const repaired = projectRun(plan, claims, {
        mode: 'live',
        localSteps: { checkFresh: { status: 'confirmed', output: { fresh: true } } },
        unitManifests: { createLines: SAMPLE_UNITS },
        outputRepairs: [
          {
            kind: 'missing-server-id',
            stepId: 'createLines',
            unitKey: 'createLines::L1',
            expectedAttemptId: 'att-u1',
            expectedRevision: 'rev-u1',
            repairedServerId: ' SRV-1001 ',
          },
        ],
      })
      expect(repaired.status).toBe('running')
      expect(repaired.steps[2]?.status).toBe('pending')
      expect(repaired.steps[2]?.outputRepairKind).toBeUndefined()
      expect(repaired.steps[2]?.subUnits?.[0]?.serverId).toBe('SRV-1001')
      expect(repaired.stepOutputs['createLines']).toEqual({
        units: [
          {
            unitKey: 'createLines::L1',
            tempId: 'TMP-1',
            serverId: 'SRV-1001',
            status: 'confirmed',
          },
          { unitKey: 'createLines::L2', tempId: 'TMP-2', status: 'pending' },
        ],
        idMap: { 'TMP-1': 'SRV-1001' },
      })

      // Plan with requiresServerId: false still blocks if claim.output.requiresServerId === true,
      // and confirms cleanly if claim.output.requiresServerId === false
      const optionalIdPlan = makeFullPlan({
        steps: plan.steps.map((s) =>
          s.stepId === 'createLines' ? { ...s, requiresServerId: false } : s,
        ),
      })
      const claimRequires = projectRun(
        optionalIdPlan,
        [
          {
            target: { kind: 'unit', stepId: 'createLines', unitKey: 'createLines::L1' },
            scopeKey: 'v2|tx-unit|recv-stack|M30|run-1|createLines|createLines::L1',
            attemptId: 'att-u1',
            revision: 'rev-u1',
            status: 'confirmed',
            output: { requiresServerId: true },
            updatedAtMs: 1_200,
          },
        ],
        { mode: 'live', unitManifests: { createLines: SAMPLE_UNITS } },
      )
      expect(claimRequires.steps[2]?.outputRepairKind).toBe('missing-server-id')

      const claimOptional = projectRun(
        optionalIdPlan,
        [
          {
            target: { kind: 'unit', stepId: 'createLines', unitKey: 'createLines::L1' },
            scopeKey: 'v2|tx-unit|recv-stack|M30|run-1|createLines|createLines::L1',
            attemptId: 'att-u1',
            revision: 'rev-u1',
            status: 'confirmed',
            output: { requiresServerId: false },
            updatedAtMs: 1_200,
          },
        ],
        { mode: 'live', unitManifests: { createLines: SAMPLE_UNITS } },
      )
      expect(claimOptional.steps[2]?.subUnits?.[0]?.status).toBe('confirmed')
      expect(claimOptional.steps[2]?.outputRepairKind).toBeUndefined()
    })
  })

  describe('AT3: orchestration missing-step-output retention and exact-token repair', () => {
    it('projects missing orchestration output to uncertain + missing-step-output and repairs only with exact token', () => {
      const plan = makeFullPlan()
      const localSteps = {
        checkFresh: { status: 'confirmed' as const, output: { fresh: true }, updatedAtMs: 1_050 },
      }
      const mkClaim = (output: unknown): readonly RunClaimInput[] => [
        {
          target: { kind: 'step', stepId: 'createHeader' },
          scopeKey: 'v2|tx-step|recv-stack|M30|run-1|createHeader',
          attemptId: 'att-h1',
          revision: 'rev-h1',
          status: 'confirmed',
          output,
          updatedAtMs: 1_100,
        },
      ]

      // 1. requiresStepOutput: true with defined envelope whose reply/extracted are both undefined -> blocks
      const emptyEnvelopeBlocked = projectRun(
        plan,
        mkClaim({ reply: undefined, extracted: undefined }),
        { mode: 'live', localSteps },
      )
      expect(emptyEnvelopeBlocked.steps[1]?.outputRepairKind).toBe('missing-step-output')

      // 2. requiresStepOutput: false with output: undefined still blocks; with empty reply envelope confirms
      const optionalOutPlan = makeFullPlan({
        steps: plan.steps.map((s) =>
          s.stepId === 'createHeader' ? { ...s, requiresStepOutput: false } : s,
        ),
      })
      expect(
        projectRun(optionalOutPlan, mkClaim(undefined), { mode: 'live', localSteps }).steps[1]
          ?.outputRepairKind,
      ).toBe('missing-step-output')
      expect(
        projectRun(optionalOutPlan, mkClaim({ reply: undefined, extracted: undefined }), {
          mode: 'live',
          localSteps,
        }).steps[1]?.status,
      ).toBe('confirmed')

      // 3. Mismatched revision or undefined repairedOutput stays blocked
      const rejectedRepair = projectRun(plan, mkClaim(undefined), {
        mode: 'live',
        localSteps,
        outputRepairs: [
          {
            kind: 'missing-step-output',
            stepId: 'createHeader',
            expectedAttemptId: 'att-h1',
            expectedRevision: 'rev-wrong',
            repairedOutput: { docNo: 'H-99' },
          },
          {
            kind: 'missing-step-output',
            stepId: 'createHeader',
            expectedAttemptId: 'att-h1',
            expectedRevision: 'rev-h1',
            repairedOutput: undefined,
          },
        ],
      })
      expect(rejectedRepair.status).toBe('paused_unconfirmed')
      expect(rejectedRepair.steps[1]?.outputRepairKind).toBe('missing-step-output')

      // 4. Exact token repair confirms step and populates stepOutputs
      const repaired = projectRun(plan, mkClaim(undefined), {
        mode: 'live',
        localSteps,
        outputRepairs: [
          {
            kind: 'missing-step-output',
            stepId: 'createHeader',
            expectedAttemptId: 'att-h1',
            expectedRevision: 'rev-h1',
            repairedOutput: { docNo: 'H-99' },
          },
        ],
      })
      expect(repaired.status).toBe('running')
      expect(repaired.currentStepIndex).toBe(2)
      expect(repaired.steps[1]?.status).toBe('confirmed')
      expect(repaired.steps[1]?.outputRepairKind).toBeUndefined()
      expect(repaired.stepOutputs['createHeader']).toEqual({ docNo: 'H-99' })
    })
  })

  describe('AT4: areStepPrerequisitesConfirmed', () => {
    it('returns missingStepId until every dependency is confirmed with defined stepOutputs', () => {
      const plan = makeFullPlan()
      const initial = projectRun(plan, [], { mode: 'live' })

      expect(areStepPrerequisitesConfirmed(plan, initial, 'checkFresh')).toEqual({ ok: true })
      expect(areStepPrerequisitesConfirmed(plan, initial, 'createHeader')).toEqual({
        ok: false,
        missingStepId: 'checkFresh',
      })
      expect(areStepPrerequisitesConfirmed(plan, initial, 'unknownStep')).toEqual({
        ok: false,
        missingStepId: 'unknownStep',
      })

      // Confirmed step WITHOUT defined output fails prerequisite check
      const confirmedNoOutput = projectRun(plan, [], {
        mode: 'live',
        localSteps: { checkFresh: { status: 'confirmed' } },
      })
      expect(areStepPrerequisitesConfirmed(plan, confirmedNoOutput, 'createHeader')).toEqual({
        ok: false,
        missingStepId: 'checkFresh',
      })

      // Pending forEach step WITH partial stepOutputs STILL fails prerequisite check
      const partialForEach = projectRun(
        plan,
        [
          {
            target: { kind: 'unit', stepId: 'createLines', unitKey: 'createLines::L1' },
            scopeKey: 'v2|tx-unit|recv-stack|M30|run-1|createLines|createLines::L1',
            attemptId: 'att-u1',
            revision: 'rev-u1',
            status: 'confirmed',
            output: { serverId: 'SRV-1' },
            updatedAtMs: 1_200,
          },
        ],
        { mode: 'live', unitManifests: { createLines: SAMPLE_UNITS } },
      )
      expect(partialForEach.stepOutputs['createLines']).toBeDefined()
      expect(areStepPrerequisitesConfirmed(plan, partialForEach, 'uploadPhotos')).toEqual({
        ok: false,
        missingStepId: 'createLines',
      })

      // Confirmed step WITH defined output passes
      const confirmedWithOutput = projectRun(plan, [], {
        mode: 'live',
        localSteps: { checkFresh: { status: 'confirmed', output: { fresh: true } } },
      })
      expect(areStepPrerequisitesConfirmed(plan, confirmedWithOutput, 'createHeader')).toEqual({
        ok: true,
      })
    })
  })
})
