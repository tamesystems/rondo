import { createKeyValueJournalStore, type JournalStore } from '@tamesystems/durable-effects'
import { JdeError } from '@tamesystems/jde-wire'
import {
  assertNever,
  MEDIA_OBJECT_UPLOAD_SERVICE,
  OutcomeUnknownError,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import { journalRunTokenOf } from './session-transactions.ts'
import type { StackRuntimeEnv, StackStorage } from './bulk-recovery.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'
import { resolveBlobStore } from './transaction-runner.ts'

// Seeded action-sequence model through the public `StackSession` API with shared durable storage
// and a mock AIS Media Object transport. Proves blob ownership lifetime invariants across queue,
// sync (confirmed / rejected / uncertain), reconcile, discard, restart, storage faults, and durable
// journal-commit failures.

const BLOB_PREFIX = 'e1-stacks.blob.'
const STEP_KEYS = ['DOC-1', 'DOC-2'] as const
const STEP_IDS = ['stepA', 'stepB'] as const

interface ModelFile {
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
}

const FILES: readonly ModelFile[] = [
  { fileName: 'photo-a.jpg', mimeType: 'image/jpeg', bytes: new Uint8Array([1, 2, 3, 4]) },
  { fileName: 'photo-b.jpg', mimeType: 'image/jpeg', bytes: new Uint8Array([5, 6, 7, 8]) },
  { fileName: 'photo-c.png', mimeType: 'image/png', bytes: new Uint8Array([9, 10, 11, 12]) },
]

function makeSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'blob-lifetime-model', title: 'Blob Lifetime Model' },
    orchestrations: {},
    transactions: {
      queueInspection: {
        label: 'Queue Inspection Photos',
        offlineQueueable: true,
        steps: [
          {
            id: STEP_IDS[0],
            label: 'Upload First Photo',
            kind: 'mediaUpload',
            structure: 'ABGT',
            keyInputs: [STEP_KEYS[0]],
            filesStateKey: 'photos',
          },
          {
            id: STEP_IDS[1],
            label: 'Upload Second Photo',
            kind: 'mediaUpload',
            structure: 'ABGT',
            keyInputs: [STEP_KEYS[1]],
            filesStateKey: 'photos',
          },
        ],
      },
    },
    initialState: { photos: [] },
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

interface FaultState {
  failNextBlobOp: boolean
  failNextTxRunOp: boolean
  blobFailures: number
  journalFailures: number
}

type ModelUploadRef = {
  readonly fileName: string
  readonly mimeType: string
}

interface UploadCall {
  readonly runId: string | undefined
  readonly stepId: string | undefined
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
  readonly expectedFileName: string | undefined
  readonly expectedMimeType: string | undefined
  readonly expectedBytes: Uint8Array | undefined
}

interface ModelHarness {
  session: StackSession
  readonly env: StackRuntimeEnv
  readonly storageMap: Map<string, string>
  readonly faults: FaultState
  readonly uploads: UploadCall[]
  readonly aisMode: { value: 'ok' | 'reject' | 'uncertain' }
  uploadSeq: number
  readonly counts: Record<string, number>
}

function createHarness(): ModelHarness {
  let clock = 1_700_000_000_000
  const now = (): number => {
    clock += 10
    return clock
  }
  const storageMap = new Map<string, string>()
  const faults: FaultState = {
    failNextBlobOp: false,
    failNextTxRunOp: false,
    blobFailures: 0,
    journalFailures: 0,
  }
  const storage: StackStorage = {
    getItem(key) {
      if (key.startsWith(BLOB_PREFIX) && faults.failNextBlobOp) {
        faults.failNextBlobOp = false
        faults.blobFailures += 1
        throw new Error('Injected blob storage read failure')
      }
      return storageMap.get(key) ?? null
    },
    setItem(key, value) {
      if (key.startsWith(BLOB_PREFIX) && faults.failNextBlobOp) {
        faults.failNextBlobOp = false
        faults.blobFailures += 1
        throw new Error('Injected blob storage write failure')
      }
      storageMap.set(key, value)
    },
    removeItem(key) {
      if (key.startsWith(BLOB_PREFIX) && faults.failNextBlobOp) {
        faults.failNextBlobOp = false
        faults.blobFailures += 1
        throw new Error('Injected blob storage remove failure')
      }
      storageMap.delete(key)
    },
    keys() {
      return Array.from(storageMap.keys())
    },
  }
  const baseJournalStore = createKeyValueJournalStore({
    storage: () => storage,
    locks: () => undefined,
    lockPrefix: 'e1-stacks.claim.',
  })
  const maybeFailTxRun = (scopeKey: string): void => {
    if (faults.failNextTxRunOp && scopeKey.startsWith('v2|tx-run|')) {
      faults.failNextTxRunOp = false
      faults.journalFailures += 1
      throw new Error('Injected journal commit failure')
    }
  }
  const baseData = baseJournalStore.data!
  const journalStore: JournalStore = {
    ...baseJournalStore,
    data: {
      ...baseData,
      putData(key, value, options) {
        maybeFailTxRun(key)
        return baseData.putData(key, value, options)
      },
      deleteData(key, options) {
        maybeFailTxRun(key)
        return baseData.deleteData(key, options)
      },
    },
    claim(request) {
      maybeFailTxRun(request.scopeKey)
      return baseJournalStore.claim(request)
    },
    settle(request) {
      maybeFailTxRun(request.scopeKey)
      return baseJournalStore.settle(request)
    },
    clear(scopeKey, expectedRevision, clearOptions) {
      maybeFailTxRun(scopeKey)
      return baseJournalStore.clear(scopeKey, expectedRevision, clearOptions)
    },
  }
  const env: StackRuntimeEnv = {
    ownerId: 'blob-lifetime-model',
    effectMode: 'live',
    now,
    locks: () => undefined,
    storage: () => storage,
    journalStore,
    mutationDurability: 'accept-best-effort',
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
  const harness: ModelHarness = {
    session: undefined as unknown as StackSession,
    env,
    storageMap,
    faults,
    uploads: [],
    aisMode: { value: 'ok' },
    uploadSeq: 0,
    counts: {},
  }
  harness.session = createSession(harness, createEnterpriseOne(harness))
  return harness
}

interface UploadFilePart {
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
}

function resolveUploadStepId(payload: unknown): string | undefined {
  const moKey = (payload as { readonly moKey?: readonly string[] }).moKey ?? []
  const stepIndex = STEP_KEYS.indexOf((moKey[0] ?? '') as (typeof STEP_KEYS)[number])
  return stepIndex >= 0 ? STEP_IDS[stepIndex] : undefined
}

function uploadFileFields(file: UploadFilePart | undefined): {
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
} {
  return {
    fileName: file?.fileName ?? '',
    mimeType: file?.mimeType ?? '',
    bytes: new Uint8Array(file?.bytes ?? []),
  }
}

function expectedUploadFields(ref: ModelUploadRef | undefined): {
  readonly expectedFileName: string | undefined
  readonly expectedMimeType: string | undefined
  readonly expectedBytes: Uint8Array | undefined
} {
  if (ref === undefined) {
    return { expectedFileName: undefined, expectedMimeType: undefined, expectedBytes: undefined }
  }
  const fixture = FILES.find((candidate) => candidate.fileName === ref.fileName)
  return {
    expectedFileName: ref.fileName,
    expectedMimeType: ref.mimeType,
    expectedBytes: fixture === undefined ? undefined : new Uint8Array(fixture.bytes),
  }
}

function recordUploadCall(
  harness: ModelHarness,
  payload: unknown,
  file: UploadFilePart | undefined,
): void {
  const stepId = resolveUploadStepId(payload)
  const activeRun = harness.session.snapshot.journalRuns.find((run) => run.status === 'running')
  const ref = activeRun?.blobRefs.find(
    (candidate) => candidate.stepId === stepId && !candidate.uploaded,
  )
  harness.uploads.push({
    runId: activeRun?.runId,
    stepId,
    ...uploadFileFields(file),
    ...expectedUploadFields(ref),
  })
}

function applyUploadMode(harness: ModelHarness): { readonly sequence: number } {
  switch (harness.aisMode.value) {
    case 'reject':
      throw new JdeError('rejected', { dispatch: 'not-sent', message: 'Upload rejected' })
    case 'uncertain':
      throw new OutcomeUnknownError('Upload outcome unknown')
    case 'ok':
      harness.uploadSeq += 1
      return { sequence: harness.uploadSeq }
    default:
      return assertNever(harness.aisMode.value)
  }
}

function createEnterpriseOne(harness: ModelHarness): EnterpriseOne {
  return {
    user: { userId: 'OP1', environment: 'JDV920' },
    client: {
      async invoke() {
        return { jde__status: 'SUCCESS' }
      },
      async callAISService(service, payload, options) {
        if (service !== MEDIA_OBJECT_UPLOAD_SERVICE) {
          return {}
        }
        recordUploadCall(harness, payload, options?.files?.[0])
        return applyUploadMode(harness)
      },
    },
  }
}

function createSession(harness: ModelHarness, e1: EnterpriseOne): StackSession {
  const session = new StackSession(() => {}, harness.env)
  session.sync(makeSpec(), e1)
  session.startCurrentCard()
  return session
}

async function restartHarness(harness: ModelHarness): Promise<void> {
  harness.session.dispose()
  harness.session = createSession(harness, createEnterpriseOne(harness))
  // `syncOfflineQueue` awaits durable journal/offline checkpoint hydration without mutating.
  await harness.session.syncOfflineQueue()
}

function blobKeys(harness: ModelHarness): string[] {
  return Array.from(harness.storageMap.keys()).filter((key) => key.startsWith(BLOB_PREFIX))
}

async function assertInvariants(harness: ModelHarness, label: string): Promise<void> {
  const runs = harness.session.snapshot.journalRuns
  const blobStore = resolveBlobStore(harness.env)
  const armedBlobFault = harness.faults.failNextBlobOp
  harness.faults.failNextBlobOp = false
  try {
    for (const run of runs) {
      for (const ref of run.blobRefs) {
        if (ref.uploaded) {
          continue
        }
        const stored = await blobStore.get(ref.blobId)
        expect(
          stored,
          `${label}: unconfirmed attachment ${run.runId}/${ref.stepId}/${ref.blobId} must stay readable`,
        ).toBeDefined()
        const expected = FILES.find((file) => file.fileName === ref.fileName)
        expect(expected, `${label}: unknown fixture file ${ref.fileName}`).toBeDefined()
        expect(stored?.fileName, `${label}: stored file name`).toBe(ref.fileName)
        expect(stored?.mimeType, `${label}: stored MIME type`).toBe(ref.mimeType)
        expect(stored?.bytes, `${label}: stored bytes for ${ref.fileName}`).toEqual(expected?.bytes)
      }
    }
  } finally {
    harness.faults.failNextBlobOp = armedBlobFault
  }
  for (const call of harness.uploads) {
    expect(call.expectedFileName, `${label}: upload must map to a live run/step ref`).toBeDefined()
    expect(call.fileName, `${label}: upload file name`).toBe(call.expectedFileName)
    expect(call.mimeType, `${label}: upload MIME type`).toBe(call.expectedMimeType)
    expect(call.bytes, `${label}: upload bytes for ${call.runId}/${call.stepId}`).toEqual(
      call.expectedBytes,
    )
  }
  if (runs.length === 0) {
    expect(blobKeys(harness), `${label}: terminal runs must leave no blobs`).toEqual([])
  }
}

type ModelAction =
  | { readonly kind: 'queue'; readonly file: 0 | 1 | 2 }
  | { readonly kind: 'sync' }
  | { readonly kind: 'reject' }
  | { readonly kind: 'uncertain' }
  | {
      readonly kind: 'reconcile'
      readonly resolution: 'confirmed-succeeded' | 'explicit-retry'
    }
  | { readonly kind: 'discard' }
  | { readonly kind: 'restart' }
  | { readonly kind: 'storage-failure' }
  | { readonly kind: 'journal-commit-failure' }

function count(harness: ModelHarness, key: string): void {
  harness.counts[key] = (harness.counts[key] ?? 0) + 1
}

function failureCount(harness: ModelHarness): number {
  return harness.faults.blobFailures + harness.faults.journalFailures
}

async function applyQueueAction(harness: ModelHarness, file: 0 | 1 | 2): Promise<void> {
  const failuresBefore = failureCount(harness)
  harness.session.setState('photos', [FILES[file]!])
  try {
    const run = await harness.session.runTransaction('queueInspection', {
      forceOfflineQueue: true,
    })
    expect(run?.status).toBe('queued')
    count(harness, 'queue')
  } catch (error: unknown) {
    if (failureCount(harness) === failuresBefore) {
      throw error
    }
    count(harness, 'queue-failed')
  }
}

async function applySyncAction(
  harness: ModelHarness,
  kind: 'sync' | 'reject' | 'uncertain',
): Promise<void> {
  const failuresBefore = failureCount(harness)
  harness.aisMode.value = kind === 'sync' ? 'ok' : kind
  try {
    await harness.session.syncQueuedTransactions()
    count(harness, kind)
  } catch (error: unknown) {
    if (failureCount(harness) === failuresBefore) {
      throw error
    }
    count(harness, `${kind}-failed`)
  } finally {
    harness.aisMode.value = 'ok'
  }
}

async function applyReconcileAction(
  harness: ModelHarness,
  resolution: 'confirmed-succeeded' | 'explicit-retry',
): Promise<void> {
  const target = harness.session.snapshot.journalRuns.find(
    (run) => run.status === 'paused_unconfirmed',
  )
  if (target === undefined) {
    return
  }
  const failuresBefore = failureCount(harness)
  harness.aisMode.value = 'ok'
  try {
    await harness.session.resolveUnconfirmedJournalStep(target.runId, resolution, undefined, {
      expectedToken: journalRunTokenOf(target),
    })
    count(harness, `reconcile-${resolution}`)
  } catch (error: unknown) {
    if (failureCount(harness) === failuresBefore) {
      throw error
    }
    count(harness, 'reconcile-failed')
  }
}

async function applyDiscardAction(harness: ModelHarness): Promise<void> {
  const target = harness.session.snapshot.journalRuns[0]
  if (target === undefined) {
    return
  }
  const discarded = await harness.session.discardJournalRun(target.runId, {
    expectedToken: journalRunTokenOf(target),
  })
  count(harness, discarded ? 'discard' : 'discard-failed')
}

async function applyAction(harness: ModelHarness, action: ModelAction): Promise<void> {
  switch (action.kind) {
    case 'queue':
      return applyQueueAction(harness, action.file)
    case 'sync':
    case 'reject':
    case 'uncertain':
      return applySyncAction(harness, action.kind)
    case 'reconcile':
      return applyReconcileAction(harness, action.resolution)
    case 'discard':
      return applyDiscardAction(harness)
    case 'restart':
      await restartHarness(harness)
      count(harness, 'restart')
      return
    case 'storage-failure':
      harness.faults.failNextBlobOp = true
      count(harness, 'storage-failure')
      return
    case 'journal-commit-failure':
      harness.faults.failNextTxRunOp = true
      count(harness, 'journal-commit-failure')
      return
  }
}

async function queueRun(harness: ModelHarness, fileIndex: number): Promise<string> {
  harness.session.setState('photos', [FILES[fileIndex]!])
  const run = await harness.session.runTransaction('queueInspection', { forceOfflineQueue: true })
  expect(run?.status).toBe('queued')
  return run!.runId
}

const MODEL_ACTION_ARB: fc.Arbitrary<ModelAction> = fc.oneof(
  fc.record({
    kind: fc.constant('queue' as const),
    file: fc.integer({ min: 0, max: 2 }) as fc.Arbitrary<0 | 1 | 2>,
  }),
  fc.constant({ kind: 'sync' as const }),
  fc.constant({ kind: 'reject' as const }),
  fc.constant({ kind: 'uncertain' as const }),
  fc.record({
    kind: fc.constant('reconcile' as const),
    resolution: fc.constantFrom('confirmed-succeeded' as const, 'explicit-retry' as const),
  }),
  fc.constant({ kind: 'discard' as const }),
  fc.constant({ kind: 'restart' as const }),
  fc.constant({ kind: 'storage-failure' as const }),
  fc.constant({ kind: 'journal-commit-failure' as const }),
)

function assertPositiveControls(totals: Readonly<Record<string, number>>): void {
  const required = [
    'queue',
    'sync',
    'reject',
    'uncertain',
    'reconcile-confirmed-succeeded',
    'reconcile-explicit-retry',
    'discard',
    'restart',
    'storage-failure',
    'journal-commit-failure',
    'uploads',
    'blob-faults',
    'journal-faults',
  ]
  for (const key of required) {
    expect(totals[key] ?? 0, `model must exercise ${key}`).toBeGreaterThan(0)
  }
}

describe('blob lifetime model (StackSession + shared storage + mock AIS)', () => {
  it('seeded fc.asyncProperty action-sequence model upholds attachment lifetime, upload fidelity and terminal cleanup', async () => {
    const seed = Number.parseInt(process.env['BLOB_MODEL_SEED'] ?? '20261215', 10)
    const runs = Number.parseInt(process.env['BLOB_MODEL_RUNS'] ?? '120', 10)
    const totals: Record<string, number> = {}

    await fc.assert(
      fc.property(fc.array(MODEL_ACTION_ARB, { maxLength: 20 }), async (actions) => {
        const harness = createHarness()
        try {
          for (let index = 0; index < actions.length; index += 1) {
            const action = actions[index]!
            await applyAction(harness, action)
            await assertInvariants(
              harness,
              `action ${index + 1}/${actions.length} ${JSON.stringify(action)}`,
            )
          }
          await assertInvariants(harness, 'final')
          for (const [key, value] of Object.entries(harness.counts)) {
            totals[key] = (totals[key] ?? 0) + value
          }
          totals['uploads'] = (totals['uploads'] ?? 0) + harness.uploads.length
          totals['blob-faults'] = (totals['blob-faults'] ?? 0) + harness.faults.blobFailures
          totals['journal-faults'] =
            (totals['journal-faults'] ?? 0) + harness.faults.journalFailures
        } finally {
          harness.session.dispose()
        }
      }),
      { seed, numRuns: runs },
    )

    if (
      process.env['BLOB_MODEL_SEED'] === undefined &&
      process.env['BLOB_MODEL_RUNS'] === undefined
    ) {
      assertPositiveControls(totals)
    }
  })

  it('pinned B1: queue twice, discard the first, sync the second uploads the shared photo', async () => {
    const harness = createHarness()
    try {
      const first = await queueRun(harness, 0)
      const second = await queueRun(harness, 0)
      expect(await harness.session.discardJournalRun(first)).toBe(true)
      const synced = await harness.session.syncQueuedTransactions()
      expect(synced.map((run) => run.runId)).toEqual([second])
      expect(synced[0]?.status).toBe('completed')
      expect(harness.uploads.map((call) => call.fileName)).toEqual([
        FILES[0]!.fileName,
        FILES[0]!.fileName,
      ])
      expect(blobKeys(harness)).toEqual([])
    } finally {
      harness.session.dispose()
    }
  })

  it('pinned B2: queue twice, sync both uploads the shared photo for both runs', async () => {
    const harness = createHarness()
    try {
      await queueRun(harness, 1)
      await queueRun(harness, 1)
      const synced = await harness.session.syncQueuedTransactions()
      expect(synced.map((run) => run.status)).toEqual(['completed', 'completed'])
      expect(harness.uploads.map((call) => call.fileName)).toEqual([
        FILES[1]!.fileName,
        FILES[1]!.fileName,
        FILES[1]!.fileName,
        FILES[1]!.fileName,
      ])
      expect(blobKeys(harness)).toEqual([])
    } finally {
      harness.session.dispose()
    }
  })

  it('pinned B3: two media steps in one run sharing a file upload both copies', async () => {
    const harness = createHarness()
    try {
      await queueRun(harness, 2)
      const synced = await harness.session.syncQueuedTransactions()
      expect(synced).toHaveLength(1)
      expect(synced[0]?.status).toBe('completed')
      expect(harness.uploads.map((call) => call.stepId)).toEqual([STEP_IDS[0], STEP_IDS[1]])
      expect(blobKeys(harness)).toEqual([])
    } finally {
      harness.session.dispose()
    }
  })

  it('pinned B2: discard deletes the photo only after its discard journal commit succeeds', async () => {
    const harness = createHarness()
    try {
      const runId = await queueRun(harness, 0)
      const run = harness.session.snapshot.journalRuns.find((entry) => entry.runId === runId)
      expect(run).toBeDefined()
      const blobId = run!.blobRefs[0]!.blobId
      const blobStore = resolveBlobStore(harness.env)
      expect(await blobStore.get(blobId)).toBeDefined()

      harness.faults.failNextTxRunOp = true
      expect(await harness.session.discardJournalRun(runId)).toBe(false)
      expect(harness.session.snapshot.journalRuns.some((entry) => entry.runId === runId)).toBe(true)
      expect(await blobStore.get(blobId)).toBeDefined()

      expect(await harness.session.discardJournalRun(runId)).toBe(true)
      expect(await blobStore.get(blobId)).toBeUndefined()
      expect(blobKeys(harness)).toEqual([])
    } finally {
      harness.session.dispose()
    }
  })
})
