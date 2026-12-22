import { runDurableEffect } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import * as wire from '@tamesystems/jde-wire'
import { JdeConfigurationError, JdeError } from '@tamesystems/jde-wire'
import {
  AisAuthError,
  AisSessionExpiredError,
  OutcomeUnknownError,
  RESPONSE_CHARS_MAX,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  bindingResultToDispatchResult,
  buildSupportBundle,
  classifyBindingOutcome,
  classifyJdeMutationOutcome,
  classifyJdeOutcome,
  classifyThrown,
  compileBindingWriteIntent,
  createPreparedDispatchUnit,
  dispatchPreparedMutation,
  enqueueOfflineMutationAsync,
  flushOfflineQueueAsync,
  hasNotSentEvidence,
  invokeMutation,
  invokeQuery,
  isThrownNotSentRejection,
  mutationCheckpointScopeKey,
  StackSession,
  type MutationBinding,
  type QueryBinding,
  type StackRuntimeEnv,
  type StackSpec,
  type TableBulkActionSpec,
} from './core.ts'
import { createMemoryStackRuntimeEnv } from './testing.ts'

function flushTicks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 15))
}

function makeStrictEnv(): {
  readonly env: StackRuntimeEnv
  readonly store: ReturnType<typeof createMemoryJournalStore>
} {
  const store = createMemoryJournalStore({ durability: 'strict' })
  const base = createMemoryStackRuntimeEnv(undefined, { effectMode: 'live' })
  return {
    store,
    env: {
      ...base,
      journalStore: store,
      mutationDurability: 'strict',
    },
  }
}

describe('R5.4: intent-typed invokeBinding, fail-closed classifyThrown & post-policy diagnostics', () => {
  it.each([
    ['atomic', 1, 'failure', 'rejected'],
    ['possible prefix', 2, 'unknown', 'uncertain'],
    ['throwing predicate', 1, 'unknown', 'uncertain'],
  ] as const)(
    'settles the claimed repeating write with %s',
    async (policy, count, status, outcome) => {
      const policyError = new JdeConfigurationError('Unavailable row count')
      using predicate = vi.spyOn(wire, 'commitsRowsSeparately')
      if (policy === 'throwing predicate') {
        predicate.mockImplementationOnce(() => {
          throw policyError
        })
      }
      const binding: MutationBinding = {
        name: 'ORCH_POST',
        label: 'Post',
        mode: 'mutation',
        inputFormat: 'repeating',
      }
      const invoke = vi.fn(async () => ({ jde__status: 'ERROR', message: 'Second row failed' }))
      const e1: EnterpriseOne = { user: { userId: 'OP1' }, client: { invoke } }
      const intent = compileBindingWriteIntent(
        binding,
        {},
        {
          repeatingRows: [{ item: 'A' }, { item: 'B' }].slice(0, count),
        },
      )
      let reply: Awaited<ReturnType<typeof invokeMutation>> | undefined
      const settled = await runDurableEffect({
        store: makeStrictEnv().store,
        scopeKey: 'repeating',
        payload: { intent },
        dispatch: async (attempt) => {
          const result = await invokeMutation(e1, binding, attempt)
          reply = result
          return bindingResultToDispatchResult(result)
        },
      })
      expect(reply).toMatchObject({ kind: 'replied', outcome: { status } })
      if (policy === 'throwing predicate') {
        const error = settled.outcome === 'uncertain' && settled.error
        expect(error).toMatchObject({ code: 'uncertain', dispatch: 'sent' })
        expect(wire.isJdeError(error) && error.cause).toBe(policyError)
      }
      expect(invoke).toHaveBeenCalledTimes(1)
      expect(settled).toMatchObject(
        outcome === 'rejected' ? { outcome, dispatch: 'sent' } : { outcome },
      )
    },
  )

  it('switches exhaustively on binding.mode so query bulk rows succeed on read payloads while mutations require positive ack', async () => {
    const queryBinding: QueryBinding = {
      name: 'ORCH_GET_COUNT',
      label: 'Get Count',
      mode: 'query',
      inputFormat: 'inputs',
    }
    const mutationBinding: MutationBinding = {
      name: 'ORCH_UPDATE_ROW',
      label: 'Update Row',
      mode: 'mutation',
      inputFormat: 'inputs',
    }
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: async () => ({ Count: '28', rows: [{ id: '1' }] }),
      },
    }

    const qRes = await invokeQuery(e1, queryBinding, { ITEM: 'A1' })
    expect(qRes.kind).toBe('replied')
    if (qRes.kind === 'replied') {
      expect(qRes.outcome.status).toBe('success')
    }

    const { store: claimStore } = makeStrictEnv()
    let mRes: Awaited<ReturnType<typeof invokeMutation>> | undefined
    await runDurableEffect({
      store: claimStore,
      scopeKey: 'r5-4:test-mutation',
      payload: { intent: compileBindingWriteIntent(mutationBinding, { ITEM: 'A1' }) },
      dispatch: async (attempt) => {
        mRes = await invokeMutation(e1, mutationBinding, attempt)
        return bindingResultToDispatchResult(mRes)
      },
    })
    expect(mRes?.kind).toBe('replied')
    if (mRes?.kind === 'replied') {
      expect(mRes.outcome.status).toBe('unknown')
    }

    // End-to-end bulk query action: previously misrouted through classifyJdeMutationOutcome and failed.
    const { env } = makeStrictEnv()
    const spec: StackSpec = {
      version: 1,
      meta: { id: 'r5-4-bulk-query', title: 'Bulk Query Stack' },
      orchestrations: { lookupRow: queryBinding },
      initialState: {},
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const session = new StackSession(() => undefined, env)
    session.sync(spec, e1)
    const bulk: TableBulkActionSpec = {
      label: 'Verify rows',
      binding: 'lookupRow',
      inputs: { ID: { $item: 'id' } },
    }
    session.runBulkAction(bulk, [{ id: 'R1' }, { id: 'R2' }])
    await flushTicks()
    expect(session.snapshot.notice?.status).toBe('success')
    expect(session.snapshot.bulkSummary).toBeUndefined()
    expect(session.snapshot.recoveredBulk).toBeUndefined()
    session.dispose()
  })

  it('classifies thrown errors fail-closed: rejected ONLY on positive not-sent evidence, uncertain otherwise', () => {
    const notSentCases: readonly unknown[] = [
      new JdeConfigurationError('Invalid orchestration name'),
      new JdeError('cancelled', { dispatch: 'not-sent', message: 'Cancelled before send' }),
      new JdeError('credentials', { dispatch: 'not-sent', message: 'No credentials' }),
      new AisAuthError('configuration', 'Missing baseUrl', { dispatch: 'not-sent' }),
      new AisAuthError('expired', 'Token fetch failed before request', { dispatch: 'not-sent' }),
      new AisSessionExpiredError('HTTP 444 auth filter rejection', 444),
      new AisSessionExpiredError('HTTP 401 bearer rejection', 401),
    ]
    for (const err of notSentCases) {
      expect(hasNotSentEvidence(err)).toBe(true)
      expect(isThrownNotSentRejection(err)).toBe(true)
      const classified = classifyThrown(err)
      expect(classified.outcome).toBe('rejected')
      expect(classified.dispatch).toBe('not-sent')
      expect(classified.status).toBe('failure')
    }

    const uncertainCases: readonly unknown[] = [
      new Error('Socket reset'),
      new JdeError('network'),
      new JdeError('cancelled', { dispatch: 'sent', cause: new Error('Operator cancelled') }),
      new TypeError('Failed to fetch'),
      new OutcomeUnknownError('Timeout waiting for AIS'),
      new AisSessionExpiredError('HTTP 200 expired-token envelope', 200),
      new AisSessionExpiredError('Unscoped expired-token throw'),
      new AisAuthError('network', 'Connection dropped mid-flight', { dispatch: 'sent' }),
      new JdeError('rejected', { dispatch: 'sent', message: 'Ambiguous post-send throw' }),
      new JdeError('uncertain', { dispatch: 'sent', message: 'Uncertain' }),
      'bare string error',
      null,
      undefined,
      { detail: 'plain object throw' },
    ]
    for (const err of uncertainCases) {
      expect(hasNotSentEvidence(err)).toBe(false)
      expect(isThrownNotSentRejection(err)).toBe(false)
      const classified = classifyThrown(err)
      expect(classified.outcome).toBe('uncertain')
      expect(classified.dispatch).toBe('sent')
      expect(classified.status).toBe('unknown')
    }
  })

  it('keeps durable checkpoints, offline queue entries, and bulk ledgers in uncertain on untyped throws, while clearing not-sent rejections', async () => {
    const { env, store } = makeStrictEnv()

    // 1. dispatchPreparedMutation: untyped Error -> uncertain (checkpoint preserved)
    const unit1 = createPreparedDispatchUnit({
      specId: 'r5-4-thrown',
      bindingKey: 'post',
      orchestration: 'ORCH_POST',
      label: 'Post',
      inputsSummary: 'ID=1',
      resolvedInputs: { ID: '1' },
      mappedPayload: { inputs: [{ name: 'ID', value: '1' }] },
      now: 1_000,
    })
    const resUnknown = await dispatchPreparedMutation({
      unit: unit1,
      env,
      send: async () => {
        throw new Error('ECONNRESET mid-write')
      },
      classify: (v) => classifyBindingOutcome('mutation', v),
    })
    expect(resUnknown.outcome).toBe('uncertain')
    const persisted = await store.read(mutationCheckpointScopeKey('r5-4-thrown'))
    expect(persisted?.status).toBe('uncertain')

    // 2. dispatchPreparedMutation: positive not-sent JdeConfigurationError -> rejected + cleared
    const unit2 = createPreparedDispatchUnit({
      specId: 'r5-4-notsent',
      bindingKey: 'post',
      orchestration: 'ORCH_POST',
      label: 'Post',
      inputsSummary: 'ID=2',
      resolvedInputs: { ID: '2' },
      mappedPayload: { inputs: [{ name: 'ID', value: '2' }] },
      now: 2_000,
    })
    const resNotSent = await dispatchPreparedMutation({
      unit: unit2,
      env,
      send: async () => {
        throw new JdeConfigurationError('Invalid orchestration name')
      },
      classify: (v) => classifyBindingOutcome('mutation', v),
    })
    expect(resNotSent.outcome).toBe('rejected')
    if (resNotSent.outcome === 'rejected') {
      expect(resNotSent.notSent).toBe(true)
    }
    expect(await store.read(mutationCheckpointScopeKey('r5-4-notsent'))).toBeNull()

    // 3. invokeQuery + bindingResultToDispatchResult preserves not-sent for missing callAISService
    const dataBinding: QueryBinding = {
      name: 'DS_ITEMS',
      label: 'Items',
      mode: 'query',
      inputFormat: 'inputs',
      dataService: { targetName: 'F4101', targetType: 'table' },
    }
    const e1NoService: EnterpriseOne = {
      user: { userId: 'OP1' },
      client: { invoke: async () => ({}) },
    }
    const invokedMissing = await invokeQuery(e1NoService, dataBinding, {})
    expect(invokedMissing.kind).toBe('thrown')
    if (invokedMissing.kind === 'thrown') {
      expect(invokedMissing.thrown.message).toBe(
        "This EnterpriseOne session can't read tables directly. Connect AIS to load live rows.",
      )
      expect(invokedMissing.thrown.message).not.toContain('/dataservice.ais')
      const cause =
        invokedMissing.error instanceof Error && typeof invokedMissing.error.cause === 'string'
          ? invokedMissing.error.cause
          : undefined
      expect(cause).toContain('/dataservice.ais')
      const bundle = buildSupportBundle({
        spec: {
          version: 1,
          meta: { id: 'r5-4-bundle', title: 'Bundle Check' },
          initialState: {},
          initialCard: 'main',
          orchestrations: { items: dataBinding },
          cards: [{ id: 'main', title: 'Main', blocks: [] }],
        },
        user: { userId: 'OP1' },
        activeCardId: 'main',
        activity: [],
        notice: {
          status: invokedMissing.thrown.status,
          headline: 'Items failed',
          guidance: invokedMissing.thrown.message,
          technicalDetail: cause,
          actionHint: 'connect-ais',
        },
      })
      expect(bundle).toContain('Technical Detail:')
      expect(bundle).toContain('/dataservice.ais')
    }
    const dispatchRes = bindingResultToDispatchResult(invokedMissing)
    expect(dispatchRes.outcome).toBe('rejected')
    if (dispatchRes.outcome === 'rejected') {
      expect(dispatchRes.dispatch).toBe('not-sent')
    }

    // 4. Offline queue: untyped throw settles entry to uncertain (never rejected)
    await enqueueOfflineMutationAsync(
      {
        id: 'oq-r54',
        specId: 'r5-4-oq',
        bindingKey: 'post',
        orchestration: 'ORCH_POST',
        label: 'Post',
        resolvedInputs: { ID: '1' },
        payload: { inputs: [{ name: 'ID', value: '1' }] },
        inputsSummary: 'ID=1',
        createdAt: 1_000,
      },
      env,
    )
    const syncRes = await flushOfflineQueueAsync('r5-4-oq', env, async () => {
      throw new TypeError('Failed to fetch')
    })
    expect(syncRes.conflicts).toBe(1)
    expect(syncRes.remaining[0]?.status).toBe('uncertain')
  })

  it('fails closed on empty spec/scope ID instead of falling through to query or unscoped mutation dispatch', async () => {
    const invokeSpy = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: { invoke: invokeSpy },
    }
    const { env } = makeStrictEnv()
    const emptyIdSpec: StackSpec = {
      version: 1,
      meta: { id: '', title: 'Empty Scope Spec' },
      orchestrations: {
        postOrder: {
          name: 'ORCH_POST_ORDER',
          label: 'Post Order',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      scripts: {
        mutScript: {
          label: 'Mutating Script',
          mutates: true,
          code: 'return await call("postOrder", {});',
        },
      },
      initialState: {},
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const session = new StackSession(() => undefined, env)
    session.sync(emptyIdSpec, e1)

    // 1. Direct callOrchestration mutation must block before sending (0 remote calls)
    const callOutcome = await session.runActions([
      { type: 'callOrchestration', binding: 'postOrder', inputs: {} },
    ])
    expect(callOutcome).toBe('halted')
    expect(invokeSpy).not.toHaveBeenCalled()
    expect(session.snapshot.notice?.status).toBe('failure')
    expect(session.snapshot.notice?.headline).toContain('blocked before sending')
    expect(session.snapshot.sessionPhase).toBe('idle')

    // 2. Mutating Psychoscript must also block before sending
    const scriptOutcome = await session.runActions([{ type: 'runScript', scriptId: 'mutScript' }])
    expect(scriptOutcome).toBe('halted')
    expect(invokeSpy).not.toHaveBeenCalled()
    expect(session.snapshot.notice?.headline).toContain('blocked before sending')
    expect(session.snapshot.sessionPhase).toBe('idle')

    // 3. Guarded write (sendEmailSummary) must also block before sending (no unscoped fallback)
    const emailOk = await session.sendEmailSummary('postOrder', { TO: 'ops@example.com' })
    expect(emailOk).toBe(false)
    expect(invokeSpy).not.toHaveBeenCalled()
    expect(session.snapshot.notice?.headline).toContain('blocked before sending')
    expect(session.snapshot.sessionPhase).toBe('idle')
    session.dispose()
  })

  it('runs wire classification strictly before diagnostics serialization so non-JSON/oversized debug fields never override wire policy', () => {
    // 1. A circular error reply cannot prove completeness. Preserve the diagnostic message.
    const circularError: Record<string, unknown> = {
      jde__status: 'ERROR',
      message: 'Order 1001 is locked',
    }
    circularError['self'] = circularError
    const errRes = classifyJdeMutationOutcome(circularError)
    expect(errRes.status).toBe('unknown')
    expect(errRes.message).toBe('Order 1001 is locked')
    expect(typeof errRes.rawBody).toBe('string')

    // 2. BigInt field on explicit JDE SUCCESS reply -> wire confirmation still wins
    const bigIntSuccess = {
      jde__status: 'SUCCESS',
      jde__simpleMessage: 'Posted cleanly',
      traceId: 9007199254740993n,
    }
    const okRes = classifyJdeMutationOutcome(bigIntSuccess)
    expect(okRes.status).toBe('success')
    expect(okRes.message).toBe('Posted cleanly')
    expect(typeof okRes.rawBody).toBe('string')

    // 3. Oversized (> RESPONSE_CHARS_MAX) diagnostic payload on read reply -> wire outcome still wins
    const hugeRead = {
      Count: '12',
      debugBlob: 'x'.repeat(RESPONSE_CHARS_MAX + 100),
    }
    const readRes = classifyJdeOutcome(hugeRead)
    expect(readRes.status).toBe('success')
    expect(readRes.rawBody.length).toBeLessThanOrEqual(512)
  })
})
