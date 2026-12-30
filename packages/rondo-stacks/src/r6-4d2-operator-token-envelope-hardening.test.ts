// @vitest-environment happy-dom
import { AttemptConflictError } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'
import { createElement, createRoot } from 'remix/component'
import { afterEach, expect, it, vi } from 'vite-plus/test'

import {
  readBulkLedgerAsync,
  readMutationCheckpoint,
  readMutationCheckpointAsync,
  resolveBulkLedgerAsync,
  resolveMutationCheckpointAsync,
} from './bulk-recovery.ts'
import {
  buildOfflineExecutionEnvelope,
  buildSessionExecutionEnvelope,
} from './execution-envelope.ts'
import {
  bulkLedgerScopeKey,
  createStackMutationJournalStore,
  mutationCheckpointScopeKey,
  tagWriteScopeKey,
} from './mutation-checkpoint-journal.ts'
import {
  enqueueOfflineMutationAsync,
  discardOfflineEntryAsync,
  flushOfflineQueueAsync,
  offlineEntryScopeKey,
  offlineItemScopeKey,
  requeueOfflineEntryAsync,
} from './offline-queue.ts'
import { projectScopeRunsAsync } from './run-store.ts'
import type { StackSpec } from './spec.ts'
import { StackRenderer } from './StackRenderer.tsx'
import { StackSession } from './stack-session.ts'
import { createMemoryBlobStore, createMemoryStackRuntimeEnv } from './testing.ts'

const specId = 'operator'
const spec: StackSpec = {
  version: 1,
  meta: { id: specId, title: 'Operator' },
  orchestrations: {
    post: {
      name: 'POST',
      label: 'Post',
      mode: 'mutation',
      inputFormat: 'inputs',
      offlineQueueable: true,
    },
  },
  transactions: {
    postOrder: {
      label: 'Post order',
      steps: [{ id: 'post', label: 'Post', kind: 'orchestration', binding: 'post', inputs: {} }],
    },
    upload: {
      label: 'Upload',
      offlineQueueable: true,
      steps: [
        {
          id: 'photo',
          label: 'Photo',
          kind: 'mediaUpload',
          structure: 'ABGT',
          keyInputs: ['1'],
          filesStateKey: 'photos',
        },
      ],
    },
  },
  initialState: {
    photos: [{ fileName: 'a.jpg', mimeType: 'image/jpeg', bytes: new Uint8Array([1, 2]) }],
  },
  initialCard: 'main',
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}
const enterpriseOne: EnterpriseOne = {
  user: { userId: 'OP1', environment: 'JDV920' },
  client: {
    invoke: async () => {
      throw new OutcomeUnknownError('No reply')
    },
  },
}
const currentEnvelope = buildSessionExecutionEnvelope({ spec, enterpriseOne })
const entry = {
  specId,
  id: 'item',
  label: 'Order',
  bindingKey: 'post',
  orchestration: 'POST',
  inputsSummary: '1',
  resolvedInputs: {},
  payload: {},
  createdAt: 1,
  executionEnvelope: buildOfflineExecutionEnvelope({
    spec,
    enterpriseOne,
    bindingKey: 'post',
    binding: spec.orchestrations['post']!,
  }),
}
const claimKey = offlineEntryScopeKey(specId, entry.id)
const itemKey = offlineItemScopeKey(specId, entry.id)

function setup() {
  const store = createMemoryJournalStore()
  const blobs = createMemoryBlobStore()
  const env = {
    ...createMemoryStackRuntimeEnv('operator', {
      effectMode: 'live',
      mutationDurability: 'strict',
    }),
    journalStore: store,
    blobStore: () => blobs,
  }
  const session = new StackSession(() => {}, env)
  session.sync(spec, enterpriseOne)
  return { store, blobs, env, session }
}

async function claim(store: ReturnType<typeof createMemoryJournalStore>, scopeKey: string) {
  const token = { scopeKey, attemptId: 'attempt', revision: 'initial' }
  await store.claim({
    ...token,
    nextRevision: token.revision,
    stepIndex: 0,
    steps: [],
    nowMs: 1,
    payload: {
      ...entry,
      schemaVersion: 2,
      executionEnvelope: currentEnvelope,
      ownerId: 'operator',
      total: 1,
      completed: 0,
      succeeded: 0,
      failed: 0,
    },
  })
  return token
}

afterEach(() => {
  vi.restoreAllMocks()
})

it('dispatches each rendered operator action with the displayed claim even after storage changes', async () => {
  const { store, env, session } = setup()
  const run = (await session.runTransaction('postOrder'))!
  expect(run.status).toBe('paused_unconfirmed')
  const step = run.steps[0]!
  const stepToken = {
    scopeKey: step.scopeKey!,
    attemptId: step.attemptId!,
    revision: step.revision!,
  }
  session.dispose()
  await enqueueOfflineMutationAsync(entry, env)
  const token = await claim(store, claimKey)
  const dispatch = vi.spyOn(StackSession.prototype, 'executeOperatorCommand')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
  try {
    root.render(
      createElement(StackRenderer, { spec, enterpriseOne, runtimeEnv: env, effectMode: 'live' }),
    )
    await vi.waitFor(() => {
      root.flush()
      expect(button('Retry Order')).toBeDefined()
      expect(button('Discard')).toBeDefined()
    })
    const newerStep = await store.settle({
      ...stepToken,
      expectedRevision: stepToken.revision,
      nextRevision: 'new-step',
      status: 'uncertain',
      nowMs: env.now(),
    })
    const newerEntry = await store.settle({
      ...token,
      expectedRevision: token.revision,
      nextRevision: 'new',
      status: 'uncertain',
      nowMs: 2,
    })
    for (const [label, kind, displayedToken] of [
      ['Retry Order', 'reconcile-offline-retry', token],
      ['Discard Order', 'discard-offline-entry', token],
      ['Confirmed in JD Edwards — continue', 'reconcile-transaction', stepToken],
      ['Verified Absent — Retry Step 1', 'reconcile-transaction', stepToken],
      ['Confirm discard', 'discard-transaction', stepToken],
    ] as const) {
      if (label === 'Confirm discard') {
        button('Discard')!.click()
        root.flush()
      }
      dispatch.mockClear()
      button(label)!.click()
      expect
        .soft(dispatch, label)
        .toHaveBeenCalledWith(expect.objectContaining({ kind, displayedToken }))
      const result = await dispatch.mock.results[0]!.value
      expect(result).toBe(kind === 'reconcile-transaction' ? undefined : false)
      expect(await store.read(claimKey)).toEqual(newerEntry)
      expect(await store.read(stepToken.scopeKey)).toEqual(newerStep)
      root.flush()
    }
  } finally {
    root.dispose()
    container.remove()
  }
})

it('refuses omitted and stale offline tokens without releasing the live claim', async () => {
  const { env, store } = setup()
  await enqueueOfflineMutationAsync(entry, env)
  const old = await claim(store, claimKey)
  const live = await store.settle({
    ...old,
    expectedRevision: old.revision,
    nextRevision: 'new',
    status: 'uncertain',
    nowMs: 2,
  })
  for (const command of [discardOfflineEntryAsync, requeueOfflineEntryAsync]) {
    for (const expectedToken of [old, undefined]) {
      await expect(
        command(specId, entry.id, env, { currentEnvelope, expectedToken }),
      ).rejects.toThrow(/displayed claim/)
      expect(await store.read(claimKey)).toEqual(live)
    }
  }
})

it('refuses omitted transaction tokens before discarding or reconciling a blocking step', async () => {
  for (const discard of [true, false]) {
    const { session, store } = setup()
    const run = (await session.runTransaction('postOrder'))!
    const step = run.steps[0]!
    const before = await store.read(step.scopeKey!)
    expect(before?.status).toBe('uncertain')
    if (discard) {
      expect.soft(await session.discardJournalRun(run.runId)).toBe(false)
    } else {
      expect
        .soft(await session.resolveUnconfirmedJournalStep(run.runId, 'confirmed-succeeded'))
        .toBeUndefined()
    }
    expect.soft(await store.read(step.scopeKey!)).toEqual(before)
  }
})

it('rejects missing current envelopes before checkpoint or bulk attestation', async () => {
  const { env, store } = setup()
  for (const bulk of [false, true]) {
    const key = bulk ? bulkLedgerScopeKey(specId) : mutationCheckpointScopeKey(specId)
    await claim(store, key)
    const before = store.snapshotRaw(key)
    const args = { verdict: 'absent' as const, env, currentEnvelope: undefined as never }
    const result = bulk
      ? resolveBulkLedgerAsync({ ...args, ledger: (await readBulkLedgerAsync(specId, env))! })
      : resolveMutationCheckpointAsync({
          ...args,
          checkpoint: (await readMutationCheckpointAsync(specId, env))!,
        })
    await expect.soft(result).rejects.toThrow(/current execution envelope/i)
    expect.soft(store.snapshotRaw(key)).toBe(before)
  }
})

it('rejects missing current envelopes before offline retry or discard can touch storage', async () => {
  for (const command of [discardOfflineEntryAsync, requeueOfflineEntryAsync]) {
    const { env, store } = setup()
    await enqueueOfflineMutationAsync(entry, env)
    const before = await store.data.getData(itemKey)
    await expect
      .soft(command(specId, entry.id, env, undefined as never))
      .rejects.toThrow(/current execution envelope/i)
    expect.soft(await store.data.getData(itemKey)).toEqual(before)
  }
})

it('reads and selects tied tag checkpoints in code point order', async () => {
  const env = createMemoryStackRuntimeEnv('operator', { effectMode: 'live' })
  const store = createStackMutationJournalStore(env)
  const keys = ['Z', 'a'].map((tag) => tagWriteScopeKey(specId, 'JDV920', 'station', tag))
  for (const scopeKey of keys.toReversed()) {
    await store.claim({
      scopeKey,
      attemptId: scopeKey,
      nextRevision: 'rev',
      payload: { ...entry, schemaVersion: 2 },
      stepIndex: 0,
      steps: [],
      nowMs: 1,
    })
  }
  const reads = vi.spyOn(env.storage()!, 'getItem')
  expect.soft(readMutationCheckpoint(specId, env)?.scopeKey).toBe(keys[0])
  expect(reads.mock.calls.flat().filter((key) => keys.includes(key))).toEqual(keys)
  expect((await readMutationCheckpointAsync(specId, env))?.scopeKey).toBe(keys[0])
})

it('surfaces pre-claim storage failures without persisting tokenless uncertainty', async () => {
  const { env, store } = setup()
  await enqueueOfflineMutationAsync(entry, env)
  const before = await store.data.getData(itemKey)
  const readError = new Error('journal unavailable')
  vi.spyOn(store, 'read').mockRejectedValueOnce(readError)
  const execute = vi.fn()
  await expect(flushOfflineQueueAsync(specId, env, execute)).rejects.toBe(readError)
  expect(await store.data.getData(itemKey)).toEqual(before)
  const failure = new Error('Claim unavailable')
  vi.spyOn(store, 'claim').mockRejectedValueOnce(failure)
  await expect
    .soft(flushOfflineQueueAsync(specId, env, execute))
    .rejects.toMatchObject({ code: 'CHECKPOINT_WRITE_FAILED', cause: failure })
  expect(execute).not.toHaveBeenCalled()
  expect(await store.data.getData(itemKey)).toEqual(before)
  expect(await store.read(claimKey)).toBeNull()
})

it('retains staged owners after a plan-key conflict when the plan was actually written', async () => {
  const { session, store, env, blobs } = setup()
  const put = store.data.putData.bind(store.data)
  const get = vi.spyOn(store.data, 'getData')
  let planKey = ''
  vi.spyOn(store.data, 'putData').mockImplementation(async (key, value, options) => {
    const result = await put(key, value, options)
    if (key.includes('|tx-run|') && !key.endsWith('|head')) {
      planKey = key
      get.mockClear()
      throw new AttemptConflictError('Plan already exists', { scopeKey: key })
    }
    return result
  })
  await expect(session.runTransaction('upload', { forceOfflineQueue: true })).rejects.toThrow(
    'Plan already exists',
  )
  expect(planKey).not.toBe('')
  expect.soft(get).toHaveBeenCalledWith(planKey)
  const { runs } = await projectScopeRunsAsync(specId, env, 'reload')
  const run = runs[0]!
  expect(await blobs.get(run.blobRefs[0]!.blobId)).toMatchObject({
    owners: [expect.objectContaining({ runId: run.runId })],
  })
})

it('refuses stale commands when another operator has already confirmed the displayed claim', async () => {
  const { env, store, session } = setup()
  const run = (await session.runTransaction('postOrder'))!
  const step = run.steps[0]!
  const expectedToken = {
    scopeKey: step.scopeKey!,
    attemptId: step.attemptId!,
    revision: step.revision!,
  }
  const confirmed = await store.settle({
    ...expectedToken,
    expectedRevision: expectedToken.revision,
    nextRevision: 'confirmed-step',
    status: 'confirmed',
    nowMs: env.now(),
  })
  expect.soft(await session.discardJournalRun(run.runId, { expectedToken })).toBe(false)
  expect.soft(await store.read(expectedToken.scopeKey)).toEqual(confirmed)
  for (const command of [discardOfflineEntryAsync, requeueOfflineEntryAsync]) {
    const offline = setup()
    await enqueueOfflineMutationAsync(entry, offline.env)
    const displayed = await claim(offline.store, claimKey)
    const receipt = await offline.store.settle({
      ...displayed,
      expectedRevision: displayed.revision,
      nextRevision: 'confirmed-entry',
      status: 'confirmed',
      nowMs: 2,
    })
    await expect
      .soft(command(specId, entry.id, offline.env, { currentEnvelope, expectedToken: displayed }))
      .rejects.toThrow(/displayed claim/)
    expect.soft(await offline.store.read(claimKey)).toEqual(receipt)
  }
})
