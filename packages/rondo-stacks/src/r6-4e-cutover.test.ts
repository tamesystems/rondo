import {
  AttemptConflictError,
  createInProcessDispatchOwnership,
  createJournalStore,
  type ClaimRequest,
  type JournalRecord,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { createMemoryCasKv, createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import { journalRunTokenOf } from './session-transactions.ts'
import {
  createMemoryTagBridge,
  StackSession,
  transactionBlobScopeKey,
  transactionStepScopeKey,
  transactionSubUnitScopeKey,
  type StackRuntimeEnv,
  type StackSpec,
} from './core.ts'
import type { LabelPrinterDriver } from './label-print.ts'
import { transactionPrintScopeKey } from './mutation-journal.ts'
import { runHeadScopeKey, runOutputRepairScopeKey, runPlanScopeKey } from './run-plan.ts'
import { discardRunPlanAsync, projectScopeRunsAsync, readRunHeadAsync } from './run-store.ts'
import { createMemoryBlobStore, createMemoryStackRuntimeEnv } from './testing.ts'

function readPayloadInputsMap(payload: unknown): Record<string, unknown> {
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

function makeEnv(options?: { readonly printer?: LabelPrinterDriver }) {
  const store = createMemoryJournalStore()
  let clock = 1_785_000_000_000
  const now = () => {
    clock += 10
    return clock
  }
  const blobStore = createMemoryBlobStore(now)
  const base = createMemoryStackRuntimeEnv('r6-4e-cutover-test', { effectMode: 'live' })
  const env: StackRuntimeEnv = {
    ...base,
    now,
    journalStore: store,
    blobStore: () => blobStore,
    mutationDurability: 'strict',
    targetIdentity: 'ais-cutover-test',
    ...(options?.printer ? { labelPrinter: options.printer } : {}),
  }
  return { store, blobStore, env }
}

function makeFullCutoverSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'cutover-spec', title: 'R6.4e Cutover Spec' },
    orchestrations: {
      postHeader: {
        name: 'ORCH_POST_HEADER',
        label: 'Post Header',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: true,
      },
      postPallet: {
        name: 'ORCH_POST_PALLET',
        label: 'Post Pallet',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: true,
      },
      postFollowup: {
        name: 'ORCH_POST_FOLLOWUP',
        label: 'Post Followup',
        mode: 'mutation',
        inputFormat: 'inputs',
        offlineQueueable: true,
      },
    },
    transactions: {
      fullFlow: {
        label: 'Full Four-Step Flow',
        offlineQueueable: true,
        steps: [
          {
            id: 'createHeader',
            label: 'Create Header',
            kind: 'orchestration',
            binding: 'postHeader',
            inputs: { OrderNumber: { $state: 'orderNo' } },
          },
          {
            id: 'createPallets',
            label: 'Create Pallets',
            kind: 'forEach',
            rowsPath: 'pallets',
            itemKeyFields: ['tempId'],
            binding: 'postPallet',
            inputs: {
              DocNo: { $step: 'createHeader.docNo' },
              Code: { $item: 'code' },
            },
            tempIdField: 'tempId',
            serverIdPath: 'data.palletId',
          },
          {
            id: 'uploadPhoto',
            label: 'Upload Photo',
            kind: 'mediaUpload',
            structure: 'GT4312',
            keyInputs: [{ $step: 'createHeader.docNo' }],
            filesStateKey: 'photos',
          },
          {
            id: 'printPallet',
            label: 'Print Label',
            kind: 'printLabel',
            zplTemplate: '^XA^FD{{state.orderNo}}^FS^XZ',
            copies: 1,
            printerEndpoint: { $state: 'printerHost' },
          },
        ],
      },
      twoStepNoDep: {
        label: 'Two Step Independent',
        offlineQueueable: true,
        steps: [
          {
            id: 'step1',
            label: 'Step One',
            kind: 'orchestration',
            binding: 'postHeader',
            inputs: { OrderNumber: { $state: 'orderNo' } },
          },
          {
            id: 'step2',
            label: 'Step Two',
            kind: 'orchestration',
            binding: 'postFollowup',
            inputs: { Note: { $state: 'followupNote' } },
          },
        ],
      },
      repairFlow: {
        label: 'Repair Flow',
        steps: [
          {
            id: 'createHeader',
            label: 'Create Header',
            kind: 'orchestration',
            binding: 'postHeader',
            inputs: { OrderNumber: { $state: 'orderNo' } },
          },
          {
            id: 'createPallets',
            label: 'Create Pallets',
            kind: 'forEach',
            rowsPath: 'pallets',
            itemKeyFields: ['tempId'],
            binding: 'postPallet',
            inputs: {
              DocNo: { $step: 'createHeader.docNo' },
              Code: { $item: 'code' },
            },
            tempIdField: 'tempId',
            serverIdPath: 'data.palletId',
          },
          {
            id: 'finalizeStep',
            label: 'Finalize',
            kind: 'orchestration',
            binding: 'postFollowup',
            inputs: {
              DocNo: { $step: 'createHeader.docNo' },
              PalletMap: { $step: 'createPallets.idMap' },
            },
          },
        ],
      },
    },
    initialState: {
      orderNo: 'PO-1001',
      followupNote: 'FROZEN-NOTE',
      printerHost: 'http://zebra-1.local',
      pallets: [{ tempId: 'T1', code: 'PLT-FROZEN' }],
      photos: [
        {
          fileName: 'dock.jpg',
          mimeType: 'image/jpeg',
          bytes: new Uint8Array([1, 2, 3, 4]),
        },
      ],
    },
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

describe('R6.4e-3e2a cutover: write-once PersistedRunPlan, frozen inputs, and projectRun single authority', () => {
  it('AT1.1: writes v2|tx-run|<stack>|<branch>|<runId> ONCE with ifMatch: null across orchestration -> forEach -> mediaUpload -> printLabel and cleans up plan, sub-records, and retained claims on completion', async () => {
    const printedLabels: string[] = []
    const printer: LabelPrinterDriver = {
      printZpl: async (req) => {
        printedLabels.push(req.zpl)
        return { acknowledged: true, copies: req.copies, message: 'Printed' }
      },
    }
    const { store, blobStore, env } = makeEnv({ printer })
    const putDataSpy = vi.spyOn(store.data, 'putData')
    const spec = makeFullCutoverSpec()

    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: async (name) => {
          if (name === 'ORCH_POST_HEADER') {
            return { jde__status: 'SUCCESS', docNo: 'DOC-500' }
          }
          if (name === 'ORCH_POST_PALLET') {
            return { jde__status: 'SUCCESS', data: { palletId: 'LPN-900' } }
          }
          return { jde__status: 'SUCCESS' }
        },
        callAISService: async () => ({
          sequence: 1,
          fileUploaded: true,
        }),
      },
    }

    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)
    session.setBranchPlant('00030')

    const finalRun = await session.runTransaction('fullFlow')
    expect(finalRun?.status).toBe('completed')
    expect(printedLabels).toEqual(['^XA^FDPO-1001^FS^XZ'])

    const scope = { stackId: spec.meta.id, branchPlant: '00030' }
    const planKey = runPlanScopeKey(scope, finalRun!.runId)
    const planWrites = putDataSpy.mock.calls.filter(([key]) => key === planKey)
    expect(planWrites).toHaveLength(1)
    expect(planWrites[0]?.[2]).toEqual({ ifMatch: null })

    // Terminal completion cleaned up plan, all sub-records, all retained claims, and staged blobs.
    expect(await store.data.getData(planKey)).toBeNull()
    expect(await store.data.listData(`${planKey}|`)).toEqual([])
    expect(
      await store.read(transactionStepScopeKey(scope, finalRun!.runId, 'createHeader')),
    ).toBeNull()
    expect(
      await store.read(
        transactionSubUnitScopeKey(scope, finalRun!.runId, 'createPallets', 'createPallets::T1'),
      ),
    ).toBeNull()
    const blobId = finalRun!.blobRefs[0]!.blobId
    expect(
      await store.read(transactionBlobScopeKey(scope, finalRun!.runId, 'uploadPhoto', 0, blobId)),
    ).toBeNull()
    expect(
      await store.read(transactionPrintScopeKey(scope, finalRun!.runId, 'printPallet')),
    ).toBeNull()
    expect(await blobStore.get(blobId)).toBeUndefined()
    expect(session.snapshot.journalRuns).toHaveLength(0)
  })

  it('AT1.2: evaluates queued and resumed transactions against deeply frozen external inputs with zero drift from mutated live session.state', async () => {
    const printedLabels: string[] = []
    const printerEndpoints: (string | undefined)[] = []
    const printer: LabelPrinterDriver = {
      printZpl: async (req) => {
        printedLabels.push(req.zpl)
        printerEndpoints.push(req.endpoint)
        return { acknowledged: true, copies: req.copies, message: 'Printed' }
      },
    }
    const { env } = makeEnv({ printer })
    const spec = makeFullCutoverSpec()

    const headerInputs: Record<string, unknown>[] = []
    const palletInputs: Record<string, unknown>[] = []
    const followupInputs: Record<string, unknown>[] = []
    let failStep2Once = true

    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: async (name, payload) => {
          const inputs = readPayloadInputsMap(payload)
          if (name === 'ORCH_POST_HEADER') {
            headerInputs.push(inputs)
            return { jde__status: 'SUCCESS', docNo: 'DOC-FRZ' }
          }
          if (name === 'ORCH_POST_PALLET') {
            palletInputs.push(inputs)
            return { jde__status: 'SUCCESS', data: { palletId: 'LPN-FRZ' } }
          }
          if (name === 'ORCH_POST_FOLLOWUP') {
            followupInputs.push(inputs)
            if (failStep2Once) {
              failStep2Once = false
              return { jde__status: 'ERROR', message: 'Temporary validation error' }
            }
            return { jde__status: 'SUCCESS', done: true }
          }
          return { jde__status: 'SUCCESS' }
        },
        callAISService: async () => ({ sequence: 1, fileUploaded: true }),
      },
    }

    // 1. Queue offline, mutate live session.state, then sync -> dispatches frozen inputs!
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)
    const queued = await session.runTransaction('fullFlow', { forceOfflineQueue: true })
    expect(queued?.status).toBe('queued')

    session.setState('orderNo', 'PO-DRIFTED')
    session.setState('pallets', [{ tempId: 'T1', code: 'PLT-DRIFTED' }])
    session.setState('printerHost', 'http://drifted.local')

    const synced = await session.syncQueuedTransactions()
    expect(synced).toHaveLength(1)
    expect(synced[0]?.status).toBe('completed')
    expect(headerInputs).toEqual([{ OrderNumber: 'PO-1001' }])
    expect(palletInputs).toEqual([{ DocNo: 'DOC-FRZ', Code: 'PLT-FROZEN' }])
    expect(printedLabels).toEqual(['^XA^FDPO-1001^FS^XZ'])
    expect(printerEndpoints).toEqual(['http://zebra-1.local'])

    // 2. Start online, fail step 2, mutate live session.state, then resume -> dispatches frozen step 2 inputs!
    session.setState('orderNo', 'PO-2002')
    session.setState('followupNote', 'FROZEN-BEFORE-PAUSE')
    const paused = await session.runTransaction('twoStepNoDep')
    expect(paused?.status).toBe('paused_failed')
    expect(followupInputs).toEqual([{ Note: 'FROZEN-BEFORE-PAUSE' }])

    session.setState('followupNote', 'DRIFTED-AFTER-PAUSE')
    const resumed = await session.resumeJournalRun(paused!.runId)
    expect(resumed?.status).toBe('completed')
    expect(followupInputs).toEqual([
      { Note: 'FROZEN-BEFORE-PAUSE' },
      { Note: 'FROZEN-BEFORE-PAUSE' },
    ])
  })

  it('AT1.3: attests uncertain steps with terminal retain, projects strictly from projectRun, and records output-repair without releasing confirmed receipts prematurely', async () => {
    const spec = makeFullCutoverSpec()
    await verifyAttestNoDepRetainAsync(spec)
    await verifyOutputRepairRetainAsync(spec)
    await verifyExplicitRetryRetainAsync(spec)
  })
})

async function verifyAttestNoDepRetainAsync(spec: StackSpec) {
  const { store, env } = makeEnv()
  const putDataSpy = vi.spyOn(store.data, 'putData')
  let step2ShouldReject = true
  const step1Calls: string[] = []
  const e1A: EnterpriseOne = {
    user: { userId: 'OP1', environment: 'JDV920' },
    client: {
      invoke: async (name) => {
        if (name === 'ORCH_POST_HEADER') {
          step1Calls.push(name)
          throw new OutcomeUnknownError('Network dropped after send')
        }
        if (name === 'ORCH_POST_FOLLOWUP' && step2ShouldReject) {
          step2ShouldReject = false
          return { jde__status: 'ERROR', message: 'Step 2 rejected' }
        }
        return { jde__status: 'SUCCESS', ok: true }
      },
    },
  }

  const sessionA = new StackSession(() => {}, env)
  sessionA.sync(spec, e1A)
  const uncertainRun = (await sessionA.runTransaction('twoStepNoDep'))!
  expect(uncertainRun.status).toBe('paused_unconfirmed')
  expect(step1Calls).toHaveLength(1)

  const planKeyA = runPlanScopeKey(spec.meta.id, uncertainRun.runId)
  const step1Key = transactionStepScopeKey(spec.meta.id, uncertainRun.runId, 'step1')

  // Attest step1 as confirmed-succeeded with undefined confirmedOutput (no downstream $step dependent -> confirms cleanly).
  const afterAttest = (await sessionA.resolveUnconfirmedJournalStep(
    uncertainRun.runId,
    'confirmed-succeeded',
    undefined,
    { expectedToken: journalRunTokenOf(uncertainRun) },
  ))!
  expect(afterAttest.status).toBe('paused_failed')
  expect(afterAttest.steps[0]!.status).toBe('confirmed')
  expect(afterAttest.steps[1]!.status).toBe('rejected')
  // Retained confirmed claim for step1 MUST still exist in JournalStore until run completes!
  expect((await store.read(step1Key))!.status).toBe('confirmed')
  // Plan key was NEVER overwritten after creation!
  expect(putDataSpy.mock.calls.filter(([k]) => k === planKeyA)).toHaveLength(1)

  // Resume completes step2 and cleans up the retained step1 receipt.
  const completedA = (await sessionA.resumeJournalRun(uncertainRun.runId))!
  expect(completedA.status).toBe('completed')
  expect(await store.read(step1Key)).toBeNull()
}

async function verifyOutputRepairRetainAsync(spec: StackSpec) {
  const { store, env } = makeEnv()
  const putDataSpy = vi.spyOn(store.data, 'putData')
  const headerCalls: number[] = []
  const palletCalls: number[] = []
  const finalizeInputs: Record<string, unknown>[] = []
  const e1B: EnterpriseOne = {
    user: { userId: 'OP1', environment: 'JDV920' },
    client: {
      invoke: async (name, payload) => {
        if (name === 'ORCH_POST_HEADER') {
          headerCalls.push(1)
          throw new OutcomeUnknownError('Header reply lost')
        }
        if (name === 'ORCH_POST_PALLET') {
          palletCalls.push(1)
          return { jde__status: 'SUCCESS', data: {} }
        }
        if (name === 'ORCH_POST_FOLLOWUP') {
          finalizeInputs.push(readPayloadInputsMap(payload))
          return { jde__status: 'SUCCESS', done: true }
        }
        return { jde__status: 'SUCCESS' }
      },
    },
  }

  const sessionB = new StackSession(() => {}, env)
  sessionB.sync(spec, e1B)
  const pausedHdr = (await sessionB.runTransaction('repairFlow'))!
  expect(pausedHdr.status).toBe('paused_unconfirmed')
  const runIdB = pausedHdr.runId
  const planKeyB = runPlanScopeKey(spec.meta.id, runIdB)

  // Attest createHeader as confirmed-succeeded WITHOUT output -> enters missing-step-output because downstream depends on it!
  const missingOut = (await sessionB.resolveUnconfirmedJournalStep(
    runIdB,
    'confirmed-succeeded',
    undefined,
    { expectedToken: journalRunTokenOf(pausedHdr) },
  ))!
  expect(missingOut.status).toBe('paused_unconfirmed')
  expect(missingOut.steps[0]!.outputRepairKind).toBe('missing-step-output')
  const hdrClaimKey = transactionStepScopeKey(spec.meta.id, runIdB, 'createHeader')
  expect((await store.read(hdrClaimKey))!.status).toBe('confirmed')

  // Repair missing-step-output -> persists write-once repair sub-record, retains confirmed receipt, continues to forEach!
  const pausedPlt = (await sessionB.resolveUnconfirmedJournalStep(
    runIdB,
    'confirmed-succeeded',
    {
      docNo: 'DOC-REPAIRED',
    },
    { expectedToken: journalRunTokenOf(missingOut) },
  ))!
  expect(pausedPlt.status).toBe('paused_unconfirmed')
  expect(pausedPlt.steps[0]!.status).toBe('confirmed')
  expect(pausedPlt.steps[1]!.outputRepairKind).toBe('missing-server-id')
  expect(headerCalls).toHaveLength(1)
  expect(palletCalls).toHaveLength(1)
  // Repair sub-record persisted AND confirmed header receipt STILL retained (not released prematurely)!
  const hdrRepairKey = runOutputRepairScopeKey(spec.meta.id, runIdB, 'createHeader')
  expect((await store.data.getData(hdrRepairKey))!.status).toBe('ok')
  expect((await store.read(hdrClaimKey))!.status).toBe('confirmed')

  const pltClaimKey = transactionSubUnitScopeKey(
    spec.meta.id,
    runIdB,
    'createPallets',
    'createPallets::T1',
  )
  expect((await store.read(pltClaimKey))!.status).toBe('confirmed')

  // Repair missing-server-id -> finishes finalizeStep without resending header or pallet, and cleans up everything!
  const finishedB = (await sessionB.resolveUnconfirmedJournalStep(
    runIdB,
    'confirmed-succeeded',
    {
      serverId: 'LPN-REPAIRED',
    },
    { expectedToken: journalRunTokenOf(pausedPlt) },
  ))!
  expect(finishedB.status).toBe('completed')
  expect(headerCalls).toHaveLength(1)
  expect(palletCalls).toHaveLength(1)
  expect(finalizeInputs).toEqual([
    {
      DocNo: 'DOC-REPAIRED',
      PalletMap: '{"T1":"LPN-REPAIRED"}',
    },
  ])
  expect(putDataSpy.mock.calls.filter(([k]) => k === planKeyB)).toHaveLength(1)
  expect(await store.data.getData(planKeyB)).toBeNull()
  expect(await store.data.getData(hdrRepairKey)).toBeNull()
  expect(await store.read(hdrClaimKey)).toBeNull()
  expect(await store.read(pltClaimKey)).toBeNull()
}

async function verifyExplicitRetryRetainAsync(spec: StackSpec) {
  let palletUncertainOnce = true
  let uploadUncertainOnce = true
  let printUncertainOnce = true
  const printerC: LabelPrinterDriver = {
    printZpl: async (req) => {
      if (printUncertainOnce) {
        printUncertainOnce = false
        return { acknowledged: false, copies: req.copies, message: 'No printer ACK' }
      }
      return { acknowledged: true, copies: req.copies, message: 'Printed' }
    },
  }
  const envC = makeEnv({ printer: printerC })
  const putDataSpyC = vi.spyOn(envC.store.data, 'putData')
  const e1C: EnterpriseOne = {
    user: { userId: 'OP1', environment: 'JDV920' },
    client: {
      invoke: async (name) => {
        if (name === 'ORCH_POST_HEADER') {
          return { jde__status: 'SUCCESS', docNo: 'DOC-RETRY' }
        }
        if (name === 'ORCH_POST_PALLET' && palletUncertainOnce) {
          palletUncertainOnce = false
          throw new OutcomeUnknownError('Pallet timeout')
        }
        return { jde__status: 'SUCCESS', data: { palletId: 'LPN-RETRY' } }
      },
      callAISService: async () => {
        if (uploadUncertainOnce) {
          uploadUncertainOnce = false
          throw new OutcomeUnknownError('Upload timeout')
        }
        return { sequence: 1, fileUploaded: true }
      },
    },
  }
  const sessionC = new StackSession(() => {}, envC.env)
  sessionC.sync(spec, e1C)
  const pUnit = (await sessionC.runTransaction('fullFlow'))!
  expect(pUnit.status).toBe('paused_unconfirmed')
  expect(pUnit.currentStepIndex).toBe(1)

  const pBlob = (await sessionC.resolveUnconfirmedJournalStep(
    pUnit.runId,
    'explicit-retry',
    undefined,
    { expectedToken: journalRunTokenOf(pUnit) },
  ))!
  expect(pBlob.status).toBe('paused_unconfirmed')
  expect(pBlob.currentStepIndex).toBe(2)

  const pPrint = (await sessionC.resolveUnconfirmedJournalStep(
    pUnit.runId,
    'explicit-retry',
    undefined,
    { expectedToken: journalRunTokenOf(pBlob) },
  ))!
  expect(pPrint.status).toBe('paused_unconfirmed')
  expect(pPrint.currentStepIndex).toBe(3)

  const doneC = (await sessionC.resolveUnconfirmedJournalStep(
    pUnit.runId,
    'explicit-retry',
    undefined,
    { expectedToken: journalRunTokenOf(pPrint) },
  ))!
  expect(doneC.status).toBe('completed')
  const planKeyC = runPlanScopeKey(spec.meta.id, pUnit.runId)
  expect(putDataSpyC.mock.calls.filter(([k]) => k === planKeyC)).toHaveLength(1)
}

describe('A10-1c: Dekker onClaimed head fence, full-scope halt projection, strict reconcile token, and safe blob ownership', () => {
  it('AT1: blocks JDE transport with ZERO remote calls when Tab B starts discardRunPlanAsync right as Tab A commits a step claim', async () => {
    const inner = createMemoryJournalStore()
    let clock = 1_786_000_000_000
    const now = () => {
      clock += 10
      return clock
    }
    const blobStore = createMemoryBlobStore(now)
    const base = createMemoryStackRuntimeEnv('a10-1c-dekker', { effectMode: 'live' })
    const spec = makeFullCutoverSpec()

    let tabBDiscardError: unknown
    let triggered = false
    const raceStore: JournalStore = {
      durability: inner.durability,
      ownership: inner.ownership,
      data: inner.data,
      read: (scopeKey) => inner.read(scopeKey),
      list: (prefix) => inner.list(prefix),
      settle: (req) => inner.settle(req),
      clear: (scopeKey, expectedRevision, options) =>
        inner.clear(scopeKey, expectedRevision, options),
      async claim<Payload = unknown, Output = unknown>(
        req: ClaimRequest<Payload>,
      ): Promise<JournalRecord<Payload, Output>> {
        const claimed = await inner.claim<Payload, Output>(req)
        if (!triggered && req.scopeKey.includes('|tx-step|')) {
          triggered = true
          // Extract runId from v2|tx-step|<stack>|<branch>|<runId>|<stepId>
          const parts = req.scopeKey.split('|')
          const runId = parts[parts.length - 2]!
          try {
            // Tab B transitions head -> 'discarding' and hits Tab A's newly committed pending claim
            await discardRunPlanAsync(spec.meta.id, runId, tabBEnv)
          } catch (caught: unknown) {
            tabBDiscardError = caught
          }
        }
        return claimed
      },
    }

    const tabAEnv: StackRuntimeEnv = {
      ...base,
      now,
      journalStore: raceStore,
      blobStore: () => blobStore,
      mutationDurability: 'strict',
      targetIdentity: 'ais-dekker-test',
    }
    const tabBEnv: StackRuntimeEnv = {
      ...base,
      now,
      journalStore: inner,
      blobStore: () => blobStore,
      mutationDurability: 'strict',
      targetIdentity: 'ais-dekker-test',
    }

    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS', docNo: 'DOC-SHOULD-NOT-SEND' }))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: { invoke },
    }

    const sessionA = new StackSession(() => {}, tabAEnv)
    sessionA.sync(spec, e1)

    const result = await sessionA.runTransaction('twoStepNoDep')
    expect(triggered).toBe(true)
    // ZERO JDE transport calls!
    expect(invoke).not.toHaveBeenCalled()
    // Tab B's first discard observed Tab A's pending claim and threw AttemptConflictError while leaving head in 'discarding'
    expect(tabBDiscardError).toBeInstanceOf(AttemptConflictError)

    const runId = result!.runId
    const step1Key = transactionStepScopeKey(spec.meta.id, runId, 'step1')
    const step1Claim = await inner.read(step1Key)
    expect(step1Claim?.status).toBe('rejected')

    // Head remained in 'discarding', blocking any further dispatch
    const headEntry = await readRunHeadAsync(spec.meta.id, runId, inner)
    expect(headEntry && headEntry !== 'corrupt' ? headEntry.head.state : '').toBe('discarding')

    // Tab B retrying discardRunPlanAsync now completes cleanly because Tab A settled as rejected (not-sent)
    const discarded = await discardRunPlanAsync(spec.meta.id, runId, tabBEnv)
    expect(discarded.run.status).toBe('discarded')
    expect(await inner.data.getData(runPlanScopeKey(spec.meta.id, runId))).toBeNull()
    expect(await inner.data.getData(runHeadScopeKey(spec.meta.id, runId))).toBeNull()
  })

  it('AT2: preserves sibling active runs when a running transaction halts even if post-halt scope reload fails', async () => {
    const { store, env } = makeEnv()
    const spec = makeFullCutoverSpec()
    let failPostHaltReload = false
    const origListData = store.data.listData.bind(store.data)
    vi.spyOn(store.data, 'listData').mockImplementation(async (prefix) => {
      if (failPostHaltReload) {
        throw new Error('Transient IndexedDB listData failure during post-halt reload')
      }
      return origListData(prefix)
    })

    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: async () => {
          failPostHaltReload = true
          return { jde__status: 'ERROR', message: 'JDE rejected step 1' }
        },
      },
    }

    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)

    // 1. Queue run-1 offline so it sits in activeRuns
    const run1 = (await session.runTransaction('twoStepNoDep', { forceOfflineQueue: true }))!
    expect(run1.status).toBe('queued')
    expect(session.snapshot.journalRuns.map((r) => r.runId)).toEqual([run1.runId])

    // 2. Start run-2 which halts on step 1 while post-halt scope reload throws
    const run2 = (await session.runTransaction('twoStepNoDep'))!
    expect(run2.status).toBe('paused_failed')

    // Sibling run-1 MUST NOT be dropped from activeRuns!
    const visibleIds = session.snapshot.journalRuns.map((r) => r.runId)
    expect(visibleIds).toContain(run1.runId)
    expect(visibleIds).toContain(run2.runId)
    expect(session.snapshot.journalRuns.find((r) => r.runId === run1.runId)?.status).toBe('queued')
    expect(session.snapshot.journalRuns.find((r) => r.runId === run2.runId)?.status).toBe(
      'paused_failed',
    )
  })

  it('AT3: refuses confirmed-succeeded resolution with a conflict error and ZERO re-dispatch when durable claim is cleared, non-blocking, or mutated to a different revision', async () => {
    const spec = makeFullCutoverSpec()

    // Case A: durable claim was already cleared from JournalStore
    {
      const casKv = createMemoryCasKv()
      const store = createJournalStore(casKv, createInProcessDispatchOwnership(), 'strict')
      let clock = 1_786_100_000_000
      const now = () => (clock += 10)
      const base = createMemoryStackRuntimeEnv('a10-1c-reconcile-cleared', { effectMode: 'live' })
      const env: StackRuntimeEnv = {
        ...base,
        now,
        journalStore: store,
        blobStore: () => createMemoryBlobStore(now),
        mutationDurability: 'strict',
        targetIdentity: 'ais-reconcile-test',
      }
      const invoke = vi.fn(async () => {
        throw new OutcomeUnknownError('Network dropped after send')
      })
      const e1: EnterpriseOne = {
        user: { userId: 'OP1', environment: 'JDV920' },
        client: { invoke },
      }
      const session = new StackSession(() => {}, env)
      session.sync(spec, e1)

      const paused = (await session.runTransaction('twoStepNoDep'))!
      expect(paused.status).toBe('paused_unconfirmed')
      expect(invoke).toHaveBeenCalledTimes(1)

      // Clear the underlying durable claim out-of-band (simulating concurrent resolution/cleanup)
      const step1Key = transactionStepScopeKey(spec.meta.id, paused.runId, 'step1')
      const rawEntry = await casKv.get(step1Key)
      expect(rawEntry).not.toBeNull()
      await casKv.cas(step1Key, rawEntry!.revision, null)
      expect(await store.read(step1Key)).toBeNull()

      const res = await session.resolveUnconfirmedJournalStep(
        paused.runId,
        'confirmed-succeeded',
        undefined,
        { expectedToken: journalRunTokenOf(paused) },
      )
      expect(res).toBeUndefined()
      expect(session.snapshot.notice?.status).toBe('failure')
      // MUST NEVER fall through and re-dispatch step 1!
      expect(invoke).toHaveBeenCalledTimes(1)
    }

    // Case B: durable claim was mutated to a non-blocking status (rejected)
    {
      const { store, env } = makeEnv()
      const invoke = vi.fn(async () => {
        throw new OutcomeUnknownError('Network dropped after send')
      })
      const e1: EnterpriseOne = {
        user: { userId: 'OP1', environment: 'JDV920' },
        client: { invoke },
      }
      const session = new StackSession(() => {}, env)
      session.sync(spec, e1)

      const paused = (await session.runTransaction('twoStepNoDep'))!
      expect(paused.status).toBe('paused_unconfirmed')
      expect(invoke).toHaveBeenCalledTimes(1)

      const step1Key = transactionStepScopeKey(spec.meta.id, paused.runId, 'step1')
      const cur = (await store.read(step1Key))!
      await store.settle({
        scopeKey: step1Key,
        attemptId: cur.attemptId,
        expectedRevision: cur.revision,
        nextRevision: 'rev-mutated-rejected',
        status: 'rejected',
        nowMs: env.now(),
        message: 'Settled rejected by another tab',
      })

      const res = await session.resolveUnconfirmedJournalStep(
        paused.runId,
        'confirmed-succeeded',
        undefined,
        { expectedToken: journalRunTokenOf(paused) },
      )
      expect(res).toBeUndefined()
      expect(session.snapshot.notice?.status).toBe('failure')
      expect(invoke).toHaveBeenCalledTimes(1)
    }

    // Case C: durable claim was mutated to a different revision while still uncertain
    {
      const { store, env } = makeEnv()
      const invoke = vi.fn(async () => {
        throw new OutcomeUnknownError('Network dropped after send')
      })
      const e1: EnterpriseOne = {
        user: { userId: 'OP1', environment: 'JDV920' },
        client: { invoke },
      }
      const session = new StackSession(() => {}, env)
      session.sync(spec, e1)

      const paused = (await session.runTransaction('twoStepNoDep'))!
      expect(paused.status).toBe('paused_unconfirmed')
      expect(invoke).toHaveBeenCalledTimes(1)

      const step1Key = transactionStepScopeKey(spec.meta.id, paused.runId, 'step1')
      const cur = (await store.read(step1Key))!
      await store.settle({
        scopeKey: step1Key,
        attemptId: cur.attemptId,
        expectedRevision: cur.revision,
        nextRevision: 'rev-different-uncertain',
        status: 'uncertain',
        nowMs: env.now(),
        message: 'Mutated revision in another tab',
      })

      const res = await session.resolveUnconfirmedJournalStep(
        paused.runId,
        'confirmed-succeeded',
        undefined,
        { expectedToken: journalRunTokenOf(paused) },
      )
      expect(res).toBeUndefined()
      expect(session.snapshot.notice?.status).toBe('failure')
      expect(invoke).toHaveBeenCalledTimes(1)
    }
  })

  it('AT4: preserves staged attachment blobs in blobStore when persistNewRunPlanAsync commits and post-write scope reload throws', async () => {
    const { store, blobStore, env } = makeEnv()
    const spec = makeFullCutoverSpec()

    let planWritten = false
    const origPutData = store.data.putData.bind(store.data)
    vi.spyOn(store.data, 'putData').mockImplementation(async (key, value, options) => {
      const res = await origPutData(key, value, options)
      if (key.includes('|tx-run|') && !key.endsWith('|head')) {
        planWritten = true
      }
      return res
    })
    const origListData = store.data.listData.bind(store.data)
    vi.spyOn(store.data, 'listData').mockImplementation(async (prefix) => {
      if (planWritten) {
        throw new Error('Post-write scope reload failed after plan commit')
      }
      return origListData(prefix)
    })

    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: { invoke: async () => ({ jde__status: 'SUCCESS' }) },
    }
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)

    await expect(session.runTransaction('fullFlow', { forceOfflineQueue: true })).rejects.toThrow(
      /Post-write scope reload failed/,
    )
    expect(planWritten).toBe(true)

    // Restore listData so we can inspect the committed plan & verify staged blobs were NOT released!
    vi.restoreAllMocks()
    const loaded = await projectScopeRunsAsync(spec.meta.id, env, 'reload')
    expect(loaded.runs).toHaveLength(1)
    const committedBlobId = loaded.runs[0]!.blobRefs[0]!.blobId
    const storedBlob = await blobStore.get(committedBlobId)
    expect(storedBlob).toBeDefined()
    expect(storedBlob!.fileName).toBe('dock.jpg')
    expect(Array.from(storedBlob!.bytes)).toEqual([1, 2, 3, 4])
  })

  it('AT5: emits moKey in mediaUpload confirmed receipt so stepOutputs[upload].moKey is available live and across reload', async () => {
    const { env } = makeEnv()
    const baseSpec = makeFullCutoverSpec()
    const spec: StackSpec = {
      ...baseSpec,
      transactions: {
        ...baseSpec.transactions,
        uploadThenFollowup: {
          label: 'Upload Then Followup',
          steps: [
            {
              id: 'uploadPhoto',
              label: 'Upload Photo',
              kind: 'mediaUpload',
              structure: 'GT4312',
              keyInputs: [{ $state: 'orderNo' }, 'DOCK-A'],
              filesStateKey: 'photos',
            },
            {
              id: 'recordKey',
              label: 'Record Key',
              kind: 'orchestration',
              binding: 'postFollowup',
              inputs: {
                MoKey: { $step: 'uploadPhoto.moKey' },
                UploadedCount: { $step: 'uploadPhoto.uploadedCount' },
              },
            },
          ],
        },
      },
    }

    const followupInputs: Record<string, unknown>[] = []
    let failFollowupOnce = true
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        callAISService: async () => ({ sequence: 7, fileUploaded: true }),
        invoke: async (_name, payload) => {
          followupInputs.push(readPayloadInputsMap(payload))
          if (failFollowupOnce) {
            failFollowupOnce = false
            return { jde__status: 'ERROR', message: 'Pause after upload so reload can inspect' }
          }
          return { jde__status: 'SUCCESS', ok: true }
        },
      },
    }

    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)

    // 1. Live run: uploadPhoto succeeds, recordKey reads step.uploadPhoto.moKey and pauses
    const paused = (await session.runTransaction('uploadThenFollowup'))!
    expect(paused.status).toBe('paused_failed')
    expect(paused.stepOutputs['uploadPhoto']).toEqual({
      uploadedCount: 1,
      moKey: ['PO-1001', 'DOCK-A'],
    })
    expect(followupInputs[0]).toEqual({
      MoKey: '["PO-1001","DOCK-A"]',
      UploadedCount: '1',
    })

    // 2. Across reload: projectScopeRunsAsync restores exact { uploadedCount, moKey } from durable receipt
    const reloaded = await projectScopeRunsAsync(spec.meta.id, env, 'reload')
    expect(reloaded.runs).toHaveLength(1)
    expect(reloaded.runs[0]!.stepOutputs['uploadPhoto']).toEqual({
      uploadedCount: 1,
      moKey: ['PO-1001', 'DOCK-A'],
    })

    // 3. Resume in fresh session after reload delivers the exact moKey to downstream step
    const session2 = new StackSession(() => {}, env)
    session2.sync(spec, e1)
    session2.startCurrentCard()
    await new Promise((r) => setTimeout(r, 20))
    const completed = (await session2.resumeJournalRun(paused.runId))!
    expect(completed.status).toBe('completed')
    expect(followupInputs[1]).toEqual({
      MoKey: '["PO-1001","DOCK-A"]',
      UploadedCount: '1',
    })
  })

  it('AT6: mints unique createUniqueToken("tx") runIds and hydrates per-run quarantined orphans without corrupting sibling runs', async () => {
    const { store, env } = makeEnv()
    const spec = makeFullCutoverSpec()
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: { invoke: async () => ({ jde__status: 'SUCCESS' }) },
    }

    const session1 = new StackSession(() => {}, env)
    session1.sync(spec, e1)
    const runA = (await session1.runTransaction('twoStepNoDep', { forceOfflineQueue: true }))!
    const runB = (await session1.runTransaction('twoStepNoDep', { forceOfflineQueue: true }))!
    expect(runA.runId).toMatch(/^tx-/)
    expect(runB.runId).toMatch(/^tx-/)
    expect(runA.runId).not.toBe(runB.runId)

    // Seed an orphaned blocking claim whose parent run plan does not exist
    const orphanKey = transactionStepScopeKey(spec.meta.id, 'tx-orphan-99', 'step1')
    await store.claim({
      scopeKey: orphanKey,
      attemptId: 'att-orphan-1',
      nextRevision: 'rev-orphan-1',
      payload: { orphan: true },
      stepIndex: 0,
      steps: [],
      nowMs: env.now(),
    })

    const session2 = new StackSession(() => {}, env)
    session2.sync(spec, e1)
    session2.startCurrentCard()
    await new Promise((r) => setTimeout(r, 20))

    // Healthy runs survive alongside the per-run quarantined orphan, with unconfirmed review notice and NO corruption block
    const ids = session2.snapshot.journalRuns.map((r) => r.runId)
    expect(ids).toContain(runA.runId)
    expect(ids).toContain(runB.runId)
    expect(ids).toContain('tx-orphan-99')
    expect(session2.snapshot.notice?.status).toBe('unknown')
    expect(session2.snapshot.notice?.headline).toBe('Unconfirmed transaction step requires review')
  })
})

describe('A10-6a: end-to-end frozen clock ($today), transitive derived, tagSpecs, and planHash invalidation in StackSession', () => {
  it('replays queued transaction against frozen plan clock ($today), transitive derived chain, and tagSpecs after clock advances, and blocks resume when referenced derived or tagSpec changes', async () => {
    let clock = new Date(2026, 12 - 1, 20, 12, 0, 0).getTime()
    const now = () => clock
    const store = createMemoryJournalStore()
    const blobStore = createMemoryBlobStore(now)
    const base = createMemoryStackRuntimeEnv('a10-6a-freeze-e2e', { effectMode: 'live' })
    const env: StackRuntimeEnv = {
      ...base,
      now,
      journalStore: store,
      blobStore: () => blobStore,
      mutationDurability: 'strict',
      targetIdentity: 'ais-a10-6a',
    }

    const baseSpec: StackSpec = {
      version: 1,
      meta: { id: 'a10-6a-spec', title: 'A10-6a Freeze Spec' },
      orchestrations: {
        postStep: {
          name: 'ORCH_POST_FREEZE',
          label: 'Post Freeze',
          mode: 'mutation',
          inputFormat: 'inputs',
          offlineQueueable: true,
        },
        postStep2: {
          name: 'ORCH_POST_FREEZE_2',
          label: 'Post Freeze 2',
          mode: 'mutation',
          inputFormat: 'inputs',
          offlineQueueable: true,
        },
      },
      tags: {
        dockScale: { label: 'Dock Scale', mode: 'read', requireGoodQuality: false },
      },
      derived: {
        d1: { $template: '{{derived.d2}}|{{today}}' },
        d2: { $template: 'W={{tag.dockScale}}' },
      },
      transactions: {
        frozenTx: {
          label: 'Frozen Clock & Derived Tx',
          offlineQueueable: true,
          steps: [
            {
              id: 's1',
              label: 'Step 1',
              kind: 'orchestration',
              binding: 'postStep',
              inputs: {
                TxDate: { $today: {} },
                Summary: { $derived: 'd1' },
                Weight: { $tag: 'dockScale' },
              },
            },
            {
              id: 's2',
              label: 'Step 2',
              kind: 'orchestration',
              binding: 'postStep2',
              inputs: {
                Summary: { $derived: 'd1' },
              },
            },
          ],
        },
      },
      initialState: {},
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }

    const sentPayloads: Record<string, unknown>[] = []
    let failStep2 = false
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: async (name, payload) => {
          sentPayloads.push({ name, ...readPayloadInputsMap(payload) })
          if (name === 'ORCH_POST_FREEZE_2' && failStep2) {
            return { jde__status: 'ERROR', message: 'Temporary step 2 failure' }
          }
          return { jde__status: 'SUCCESS', ok: true }
        },
      },
    }

    // 1. Queue offline at 2026-12-20 with uncertain-quality tag allowed by requireGoodQuality: false
    const session = new StackSession(() => {}, env)
    session.sync(baseSpec, e1)
    session.setTagBridge(
      createMemoryTagBridge({
        dockScale: { value: 42.5, quality: 'uncertain', timestamp: clock },
      }),
    )
    const queued = await session.runTransaction('frozenTx', { forceOfflineQueue: true })
    expect(queued?.status).toBe('queued')

    // Move live wall clock to 2026-12-25 before syncing -> MUST still dispatch frozen 2026-12-20!
    clock = new Date(2026, 12 - 1, 25, 12, 0, 0).getTime()
    const synced = await session.syncQueuedTransactions()
    expect(synced).toHaveLength(1)
    expect(synced[0]?.status).toBe('completed')
    expect(sentPayloads).toEqual([
      {
        name: 'ORCH_POST_FREEZE',
        TxDate: '2026-12-20',
        Summary: 'W=42.5|2026-12-20',
        Weight: '42.5',
      },
      {
        name: 'ORCH_POST_FREEZE_2',
        Summary: 'W=42.5|2026-12-20',
      },
    ])

    // 2. Start a run that pauses on step 2, then mutate transitive derived.d2 or referenced tagSpec -> resume MUST be blocked by planHash mismatch!
    failStep2 = true
    const paused = (await session.runTransaction('frozenTx'))!
    expect(paused.status).toBe('paused_failed')
    const countBeforeResume = sentPayloads.length

    const editedDerivedSpec: StackSpec = {
      ...baseSpec,
      derived: {
        ...baseSpec.derived,
        d2: { $template: 'W={{tag.dockScale}}-EDITED' },
      },
    }
    failStep2 = false
    session.sync(editedDerivedSpec, e1)
    const blockedResume = await session.resumeJournalRun(paused.runId)
    expect(blockedResume).toBeUndefined()
    expect(sentPayloads.length).toBe(countBeforeResume)
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.guidance).toMatch(/transaction plan changed/i)

    const editedTagSpec: StackSpec = {
      ...baseSpec,
      tags: {
        dockScale: { label: 'Dock Scale', mode: 'read', requireGoodQuality: true },
      },
    }
    session.sync(editedTagSpec, e1)
    const blockedTagResume = await session.resumeJournalRun(paused.runId)
    expect(blockedTagResume).toBeUndefined()
    expect(sentPayloads.length).toBe(countBeforeResume)
    expect(session.snapshot.notice?.guidance).toMatch(/transaction plan changed/i)
  })
})

describe('A11-1b: token-bound recovery of an orphaned transaction claim through StackSession', () => {
  const RUN_ID = 'tx-orphan-1'

  async function seedOrphan(
    store: JournalStore,
    env: StackRuntimeEnv,
    scopeKey: string,
    status: 'pending' | 'uncertain' = 'uncertain',
  ) {
    const claimed = await store.claim({
      scopeKey,
      attemptId: `att-${status}`,
      nextRevision: `rev-${status}`,
      payload: { orphan: true },
      stepIndex: 0,
      steps: [],
      nowMs: env.now(),
      maxHandoffMs: 10,
      settleGraceMs: 10,
    })
    if (status === 'pending') {
      return claimed
    }
    return store.settle({
      scopeKey,
      attemptId: claimed.attemptId,
      expectedRevision: claimed.revision,
      nextRevision: 'rev-uncertain-settled',
      status: 'uncertain',
      steps: [],
      nowMs: env.now(),
    })
  }

  async function openSession(env: StackRuntimeEnv) {
    const spec = makeFullCutoverSpec()
    const sent: string[] = []
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: async (name) => {
          sent.push(name)
          return { jde__status: 'SUCCESS' }
        },
      },
    }
    const session = new StackSession(() => {}, env)
    session.sync(spec, e1)
    session.startCurrentCard()
    await vi.waitFor(() => expect(session.snapshot.journalRuns.length).toBeGreaterThan(0))
    const write = () =>
      session.runActions([{ type: 'callOrchestration', binding: 'postHeader', inputs: {} }])
    return { session, sent, write }
  }

  const stackId = makeFullCutoverSpec().meta.id
  const stepKey = transactionStepScopeKey(stackId, RUN_ID, 'step1')
  const tokenOf = (r: { scopeKey: string; attemptId: string; revision: string }) => ({
    scopeKey: r.scopeKey,
    attemptId: r.attemptId,
    revision: r.revision,
  })

  it('AT1/AT2: an orphaned claim blocks writes, and discard without its exact live token fails closed and keeps the claim', async () => {
    const { store, env } = makeEnv()
    const token = tokenOf(await seedOrphan(store, env, stepKey))
    const otherRun = await seedOrphan(
      store,
      env,
      transactionStepScopeKey(stackId, 'tx-orphan-2', 'step1'),
    )
    const otherScope = await seedOrphan(
      store,
      env,
      transactionStepScopeKey({ stackId, branchPlant: '00030' }, RUN_ID, 'step1'),
    )
    const { session, sent, write } = await openSession(env)

    const orphan = session.snapshot.journalRuns.find((r) => r.runId === RUN_ID)
    expect(orphan?.transactionId).toBe('__orphaned__')
    expect(orphan?.status).toBe('paused_unconfirmed')
    await write()
    expect(sent).toEqual([])
    expect(session.snapshot.notice?.headline).toContain('Review unconfirmed transaction')

    const before = store.snapshotRaw(stepKey)
    expect(await session.discardJournalRun(RUN_ID)).toBe(false)
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.guidance).toBe(
      'This claim has no saved run plan. Discard it with the exact claim token shown for it after checking JD Edwards.',
    )
    const wrongTokens = [
      { ...token, attemptId: 'att-other' },
      { ...token, revision: 'rev-other' },
      { ...token, revision: '' },
      { ...token, scopeKey: transactionStepScopeKey(stackId, RUN_ID, 'step2') },
      tokenOf(otherRun),
      tokenOf(otherScope),
    ]
    for (const expectedToken of wrongTokens) {
      session.dismissNotice()
      expect(await session.discardJournalRun(RUN_ID, { expectedToken })).toBe(false)
      expect(session.snapshot.notice?.status).toBe('failure')
      expect(session.snapshot.notice?.headline).toBe(`Could not discard Orphaned run (${RUN_ID})`)
    }

    const envelope = session.snapshot.executionEnvelope!
    expect(
      await session.discardJournalRun(RUN_ID, {
        expectedToken: token,
        expectedEnvelope: { ...envelope, userId: 'SOMEONE_ELSE' },
      }),
    ).toBe(false)

    expect(store.snapshotRaw(stepKey)).toBe(before)
    expect(await store.read(otherRun.scopeKey)).toEqual(otherRun)
    expect(await store.read(otherScope.scopeKey)).toEqual(otherScope)
    expect(session.snapshot.journalRuns.map((r) => r.runId)).toContain(RUN_ID)
    await write()
    expect(sent).toEqual([])
  })

  it.each(['uncertain', 'pending', 'quarantined'] as const)(
    'AT3: discard with the exact token of a %s orphaned claim releases it and unblocks writes',
    async (status) => {
      const { store, env } = makeEnv()
      if (status === 'quarantined') {
        store.seedRawRecord(stepKey, '<<<corrupt claim>>>')
      } else {
        await seedOrphan(store, env, stepKey, status)
      }
      const live = (await store.read(stepKey))!
      expect(live.status).toBe(status)
      const { session, sent, write } = await openSession(env)
      await write()
      expect(sent).toEqual([])

      const step = session.snapshot.journalRuns[0]!.steps[0]!
      const shown = {
        scopeKey: step.scopeKey!,
        attemptId: step.attemptId!,
        revision: step.revision!,
      }
      expect(shown).toEqual(tokenOf(live))
      expect(
        await session.discardJournalRun(RUN_ID, {
          expectedToken: shown,
          expectedEnvelope: session.snapshot.executionEnvelope,
          verdict: status === 'quarantined' ? 'discard-quarantined' : 'absent',
        }),
      ).toBe(true)

      expect(await store.read(stepKey)).toBeNull()
      expect(session.snapshot.journalRuns).toEqual([])
      await write()
      expect(sent).toEqual(['ORCH_POST_HEADER'])
      expect(session.snapshot.notice?.status).toBe('success')
    },
  )

  it('AT3: writes stay blocked until every orphaned claim of the run is released by its own token', async () => {
    const { store, env } = makeEnv()
    await seedOrphan(store, env, stepKey)
    await seedOrphan(store, env, transactionSubUnitScopeKey(stackId, RUN_ID, 'pallets', 'T1'))
    const { session, sent, write } = await openSession(env)

    for (const remaining of [1, 0]) {
      const step = session.snapshot.journalRuns[0]!.steps[0]!
      const expectedToken = {
        scopeKey: step.scopeKey!,
        attemptId: step.attemptId!,
        revision: step.revision!,
      }
      expect(await session.discardJournalRun(RUN_ID, { expectedToken, verdict: 'absent' })).toBe(
        true,
      )
      expect(session.snapshot.journalRuns.flatMap((r) => r.steps)).toHaveLength(remaining)
      await write()
      expect(sent).toHaveLength(remaining === 0 ? 1 : 0)
    }
  })
})
