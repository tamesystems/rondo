import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import { createMemoryBlobStore } from './blob-store.ts'
import {
  createMemoryStackRuntimeEnv,
  StackSession,
  transactionBlobScopeKey,
  transactionStepScopeKey,
  transactionSubUnitScopeKey,
  type StackRuntimeEnv,
  type StackSpec,
} from './core.ts'
import type { LabelPrinterDriver } from './label-print.ts'
import { transactionPrintScopeKey } from './mutation-journal.ts'
import { runOutputRepairScopeKey, runPlanScopeKey } from './run-plan.ts'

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
  ))!
  expect(missingOut.status).toBe('paused_unconfirmed')
  expect(missingOut.steps[0]!.outputRepairKind).toBe('missing-step-output')
  const hdrClaimKey = transactionStepScopeKey(spec.meta.id, runIdB, 'createHeader')
  expect((await store.read(hdrClaimKey))!.status).toBe('confirmed')

  // Repair missing-step-output -> persists write-once repair sub-record, retains confirmed receipt, continues to forEach!
  const pausedPlt = (await sessionB.resolveUnconfirmedJournalStep(runIdB, 'confirmed-succeeded', {
    docNo: 'DOC-REPAIRED',
  }))!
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
  const finishedB = (await sessionB.resolveUnconfirmedJournalStep(runIdB, 'confirmed-succeeded', {
    serverId: 'LPN-REPAIRED',
  }))!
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

  const pBlob = (await sessionC.resolveUnconfirmedJournalStep(pUnit.runId, 'explicit-retry'))!
  expect(pBlob.status).toBe('paused_unconfirmed')
  expect(pBlob.currentStepIndex).toBe(2)

  const pPrint = (await sessionC.resolveUnconfirmedJournalStep(pUnit.runId, 'explicit-retry'))!
  expect(pPrint.status).toBe('paused_unconfirmed')
  expect(pPrint.currentStepIndex).toBe(3)

  const doneC = (await sessionC.resolveUnconfirmedJournalStep(pUnit.runId, 'explicit-retry'))!
  expect(doneC.status).toBe('completed')
  const planKeyC = runPlanScopeKey(spec.meta.id, pUnit.runId)
  expect(putDataSpyC.mock.calls.filter(([k]) => k === planKeyC)).toHaveLength(1)
}
