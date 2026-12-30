import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { expect, it } from 'vite-plus/test'
import { testOfflineEnvelope, testSessionEnvelope } from './reconciliation.test-support.ts'
import {
  bulkLedgerScopeKey,
  mutationCheckpointScopeKey,
  enqueueOfflineMutationAsync,
  offlineEntryScopeKey,
  discardOfflineEntryAsync,
  requeueOfflineEntryAsync,
  readOfflineQueueAsync,
  resolveBulkLedgerAsync,
  resolveMutationCheckpointAsync,
} from './core.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

const currentEnvelope = testSessionEnvelope('s')
async function fixture(scopeKey: string) {
  const store = createMemoryJournalStore()
  const env = {
    ...createMemoryStackRuntimeEnv('operator', { effectMode: 'live' }),
    journalStore: store,
    now: () => 101,
  }
  const token = { scopeKey, attemptId: 'a', revision: 'r' }
  const item = {
    ...token,
    specId: 's',
    id: 'i',
    label: 'Post',
    bindingKey: 'post',
    orchestration: 'POST',
    inputsSummary: '',
    resolvedInputs: {},
    payload: {},
    createdAt: 100,
  }
  if (scopeKey === offlineEntryScopeKey('s', 'i')) {
    await enqueueOfflineMutationAsync(
      { ...item, executionEnvelope: testOfflineEnvelope('s', 'post', 'POST') },
      env,
    )
  }
  const record = await store.claim({
    ...token,
    nextRevision: 'r',
    payload: null,
    steps: [],
    stepIndex: 0,
    nowMs: 100,
  })
  return { env, store, item, record }
}

it.each(['bulk', 'mutation'])(
  'keeps %s recovery unresolved until the writer window closes',
  async (kind) => {
    const { env, store, item, record } = await fixture(
      kind === 'bulk' ? bulkLedgerScopeKey('s') : mutationCheckpointScopeKey('s'),
    )
    const checkpoint = {
      ...item,
      executionEnvelope: currentEnvelope,
      status: 'pending' as const,
      message: '',
      updatedAt: 100,
    }
    const result =
      kind === 'bulk'
        ? await resolveBulkLedgerAsync({
            ledger: {
              ...checkpoint,
              ownerId: 'o',
              total: 1,
              completed: 0,
              succeeded: 0,
              failed: 0,
            },
            verdict: 'absent',
            currentEnvelope,
            env,
          })
        : await resolveMutationCheckpointAsync({
            checkpoint,
            verdict: 'absent',
            currentEnvelope,
            env,
          })
    expect(result).toEqual({ resolved: false, retryAfterMs: 60100, record })
    expect(await store.read(record.scopeKey)).toEqual(record)
  },
)

it.each([
  { name: 'discard', command: discardOfflineEntryAsync },
  { name: 'requeue', command: requeueOfflineEntryAsync },
])('keeps the outbox entry and token when $name is deferred', async ({ command }) => {
  const { env, store, record } = await fixture(offlineEntryScopeKey('s', 'i'))
  const before = await readOfflineQueueAsync('s', env)
  await expect(
    command('s', 'i', env, { currentEnvelope, expectedToken: record }),
  ).rejects.toMatchObject({ retryAfterMs: 60100 })
  expect(await readOfflineQueueAsync('s', env)).toEqual(before)
  expect(await store.read(record.scopeKey)).toEqual(record)
})
