/** @jsxImportSource react */
import { act } from 'react'
import { createRoot } from 'test-renderer'
import { expect, it, vi } from 'vite-plus/test'

import { OutcomeUnknownError } from '@tamesystems/rondo-host'
import {
  buildOfflineExecutionEnvelope,
  enqueueOfflineMutationAsync,
  offlineEntryScopeKey,
  StackSession,
  type StackSpec,
} from '@tamesystems/rondo-stacks/core'
import {
  createMemoryJournalStore,
  createMemoryStackRuntimeEnv,
} from '@tamesystems/rondo-stacks/testing'
import { NativeStackRenderer, NativeThemeProvider } from './index.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const binding = {
  name: 'POST',
  label: 'Post',
  mode: 'mutation',
  inputFormat: 'inputs',
  offlineQueueable: true,
} as const
const spec: StackSpec = {
  version: 1,
  meta: { id: 'native-operator', title: 'Operator', targets: ['android'] },
  orchestrations: { post: binding },
  transactions: {
    order: {
      label: 'Post order',
      steps: [{ id: 'post', label: 'Post', kind: 'orchestration', binding: 'post', inputs: {} }],
    },
  },
  initialState: {},
  initialCard: 'main',
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}

it('binds each native reconcile control to its displayed claim and refuses later revisions', async () => {
  const store = createMemoryJournalStore()
  const env = {
    ...createMemoryStackRuntimeEnv('native', { effectMode: 'live' }),
    journalStore: store,
  }
  const invoke = vi.fn(async () => {
    throw new OutcomeUnknownError('No reply')
  })
  const enterpriseOne = { user: { userId: 'OP1', environment: 'JDV920' }, client: { invoke } }
  const session = new StackSession(() => {}, env)
  session.sync(spec, enterpriseOne)
  const run = (await session.runTransaction('order'))!
  expect(run.status).toBe('paused_unconfirmed')
  const step = run.steps[run.currentStepIndex]!
  const journal = { scopeKey: step.scopeKey!, attemptId: step.attemptId!, revision: step.revision! }
  session.dispose()

  const entry = {
    specId: spec.meta.id,
    id: 'item',
    label: 'Order',
    bindingKey: 'post',
    orchestration: binding.name,
    inputsSummary: '1',
    resolvedInputs: {},
    payload: {},
    createdAt: 1,
    executionEnvelope: buildOfflineExecutionEnvelope({
      spec,
      enterpriseOne,
      bindingKey: 'post',
      binding,
    }),
  }
  await enqueueOfflineMutationAsync(entry, env)
  const offline = {
    scopeKey: offlineEntryScopeKey(spec.meta.id, entry.id),
    attemptId: 'attempt',
    revision: 'original',
  }
  await store.claim({
    ...offline,
    nextRevision: offline.revision,
    stepIndex: 0,
    steps: [],
    nowMs: env.now(),
    payload: entry,
  })

  const dispatch = vi.spyOn(StackSession.prototype, 'executeOperatorCommand')
  const root = createRoot({ textComponentTypes: ['Text'] })
  const press = (testID: string) => {
    const control = root.container.queryAll((node) => node.props.testID === testID)[0]
    expect(control, testID).toBeDefined()
    expect(control!.props.disabled).not.toBe(true)
    control!.props.onPress()
  }
  try {
    await act(async () => {
      root.render(
        <NativeThemeProvider>
          <NativeStackRenderer enterpriseOne={enterpriseOne} runtimeEnv={env} spec={spec} />
        </NativeThemeProvider>,
      )
    })
    await act(async () => press('offline-outbox-review'))
    const advance = (token: typeof journal) =>
      store.settle({
        ...token,
        expectedRevision: token.revision,
        nextRevision: 'newer',
        status: 'uncertain',
        nowMs: env.now(),
      })
    const newerJournal = await advance(journal)
    const newerOffline = await advance(offline)
    for (const [testID, kind, displayedToken] of [
      ['offline-retry-item', 'reconcile-offline-retry', offline],
      ['offline-discard-confirm-item', 'discard-offline-entry', offline],
      [`native-journal-confirm-${run.runId}`, 'reconcile-transaction', journal],
      [`native-journal-retry-${run.runId}`, 'reconcile-transaction', journal],
      [`native-journal-discard-confirm-${run.runId}`, 'discard-transaction', journal],
    ] as const) {
      if (testID.includes('-discard-confirm-')) {
        await act(async () => press(testID.replace('-discard-confirm-', '-discard-')))
      }
      dispatch.mockClear()
      await act(async () => {
        press(testID)
        expect
          .soft(dispatch, testID)
          .toHaveBeenCalledWith(expect.objectContaining({ kind, displayedToken }))
        expect(await dispatch.mock.results[0]!.value).toBe(
          kind === 'reconcile-transaction' ? undefined : false,
        )
      })
      expect(await store.read(journal.scopeKey)).toEqual(newerJournal)
      expect(await store.read(offline.scopeKey)).toEqual(newerOffline)
      expect(invoke).toHaveBeenCalledTimes(1)
    }
  } finally {
    act(() => root.unmount())
    dispatch.mockRestore()
  }
})
