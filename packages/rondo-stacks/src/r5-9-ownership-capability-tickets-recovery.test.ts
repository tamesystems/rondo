import {
  isClaimedAttempt,
  runDurableEffect,
  type ClaimedAttempt,
} from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
import {
  FORM_SERVICE,
  MEDIA_OBJECT_ADDTEXT_SERVICE,
  MEDIA_OBJECT_UPLOAD_SERVICE,
  REPORT_EXECUTE_SERVICE,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  buildSessionExecutionEnvelope,
  compileBindingWriteIntent,
  compileLabelPrintIntent,
  compileMediaObjectTextIntent,
  compileMediaObjectUploadIntent,
  compileOrchestrationWriteIntent,
  compileUbeSubmitIntent,
  createMemoryStackRuntimeEnv,
  executeIntent,
  invokeMutation,
  invokeQuery,
  parseStackSpec,
  StackSession,
  validateBindingIntent,
  type MutationBinding,
  type QueryBinding,
  type StackRuntimeEnv,
  type StackSpec,
} from './core.ts'
import { createMemoryBlobStore } from './blob-store.ts'
import { dispatchGuardedJdeWrite } from './guarded-write.ts'
import {
  commitJournalRunAsync,
  recoverInterruptedRunsAsync,
  transactionStepScopeKey,
  transactionSubUnitScopeKey,
} from './mutation-journal.ts'
import type { SessionControllerHost } from './session-controller-host.ts'
import { buildNewJournalRun, executeJournalRun } from './transaction-runner.ts'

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
      storage: () => undefined,
      journalStore: store,
      mutationDurability: 'strict',
    },
  }
}

describe('R5.9: Revocable Write Capability, Raw Servlet Classification, Ticket-Governed Sessions & Step Output Recovery', () => {
  it('blocks forged Symbol.for, post-settlement, reused, and payload-mismatched ClaimedAttempt permits with zero transport calls', async () => {
    const { store } = makeStrictEnv()
    const invokeSpy = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const serviceSpy = vi.fn(async () => ({
      fs_P4113_W4113A: { title: 'OK', errors: [], data: {} },
    }))
    const printSpy = vi.fn(async () => ({ acknowledged: false }))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: { invoke: invokeSpy, callAISService: serviceSpy },
    }
    const binding: MutationBinding = {
      name: 'ORCH_POST_RECEIPT',
      label: 'Post Receipt',
      mode: 'mutation',
      inputFormat: 'inputs',
    }

    // 1. Forged Symbol.for brand fails closed with 0 transport calls.
    const forged: Record<string | symbol, unknown> = {
      schemaVersion: 1,
      scopeKey: 'r59:forged',
      attemptId: 'att-forged',
      revision: 'rev-forged',
      status: 'pending',
      stepIndex: 0,
      steps: [],
      payload: { orchestration: 'ORCH_POST_RECEIPT' },
      createdAtMs: 1,
      updatedAtMs: 1,
      [Symbol.for('@tamesystems/durable-effects/ClaimedAttempt')]: true,
    }
    const forgedRes = await invokeMutation(e1, binding, forged as unknown as ClaimedAttempt)
    expect(forgedRes.kind).toBe('thrown')
    if (forgedRes.kind === 'thrown') {
      expect(forgedRes.error).toBeInstanceOf(JdeConfigurationError)
      expect(forgedRes.thrown.dispatch).toBe('not-sent')
    }

    // 2. Single-use & post-settlement revocation: 1st call succeeds, 2nd call inside dispatch
    //    AND post-settlement replay both fail closed with 0 extra transport calls.
    let savedAttempt!: ClaimedAttempt
    let secondCallInDispatch!: Awaited<ReturnType<typeof invokeMutation>>
    await runDurableEffect({
      store,
      scopeKey: 'r59:single-use',
      payload: { intent: compileBindingWriteIntent(binding, { Qty: 1 }) },
      dispatch: async (attempt) => {
        savedAttempt = attempt
        const first = await invokeMutation(e1, binding, attempt)
        expect(first.kind).toBe('replied')
        secondCallInDispatch = await invokeMutation(e1, binding, attempt)
        return { outcome: 'confirmed', output: 'ok' }
      },
    })
    expect(invokeSpy).toHaveBeenCalledTimes(1)
    expect(secondCallInDispatch.kind).toBe('thrown')
    expect(isClaimedAttempt(savedAttempt)).toBe(false)

    // Post-settlement replay on executeIntent & invokeMutation -> 0 transport calls!
    const postRes = await invokeMutation(e1, binding, savedAttempt)
    expect(postRes.kind).toBe('thrown')
    await expect(
      executeIntent(savedAttempt, {
        client: e1.client,
        mediaUploadBytes: new Uint8Array([1, 2]),
        expectedKind: 'moUpload',
      }),
    ).rejects.toBeInstanceOf(JdeConfigurationError)
    await expect(
      executeIntent(savedAttempt, { client: e1.client, expectedKind: 'moText' }),
    ).rejects.toBeInstanceOf(JdeConfigurationError)
    await expect(
      executeIntent(savedAttempt, { client: e1.client, expectedKind: 'ube' }),
    ).rejects.toBeInstanceOf(JdeConfigurationError)
    await expect(
      executeIntent(savedAttempt, { printer: { printZpl: printSpy }, expectedKind: 'print' }),
    ).rejects.toBeInstanceOf(JdeConfigurationError)
    expect(invokeSpy).toHaveBeenCalledTimes(1)
    expect(serviceSpy).toHaveBeenCalledTimes(0)
    expect(printSpy).toHaveBeenCalledTimes(0)

    // 3. Payload-binding mismatch: permit claimed for ORCH_OTHER cannot dispatch ORCH_POST_RECEIPT (0 calls).
    await runDurableEffect({
      store,
      scopeKey: 'r59:mismatch',
      payload: { intent: compileOrchestrationWriteIntent('ORCH_OTHER', { Qty: 1 }) },
      dispatch: async (attempt) => {
        const mismatched = await invokeMutation(e1, binding, attempt)
        expect(mismatched.kind).toBe('thrown')
        if (mismatched.kind === 'thrown') {
          expect(mismatched.error).toBeInstanceOf(JdeConfigurationError)
          expect(mismatched.thrown.message).toContain('ORCH_OTHER')
        }
        return { outcome: 'rejected', dispatch: 'not-sent' }
      },
    })
    expect(invokeSpy).toHaveBeenCalledTimes(1)

    // 4. Positive controls for media upload, media addText, UBE submit, and ZPL print intents.
    const positiveServiceSpy = vi.fn(async (svc: string) => {
      if (svc === MEDIA_OBJECT_UPLOAD_SERVICE) {
        return { sequence: 7 }
      }
      if (svc === MEDIA_OBJECT_ADDTEXT_SERVICE) {
        return { addTextStatus: 'Success' }
      }
      if (svc === REPORT_EXECUTE_SERVICE) {
        return { jobNumber: '55123' }
      }
      return {}
    })
    const posClient = { invoke: vi.fn(), callAISService: positiveServiceSpy }
    const uploadBytes = new Uint8Array([9])
    await runDurableEffect({
      store,
      scopeKey: 'r59:pos-media',
      payload: {
        intent: compileMediaObjectUploadIntent({
          moStructure: 'GT4311',
          moKey: ['100'],
          fileName: 'p.jpg',
          mimeType: 'image/jpeg',
          bytes: uploadBytes,
        }),
      },
      dispatch: async (attempt) => {
        const res = await executeIntent(attempt, {
          client: posClient,
          mediaUploadBytes: uploadBytes,
          expectedKind: 'moUpload',
        })
        expect(res.kind).toBe('moUpload')
        if (res.kind === 'moUpload') {
          expect(res.result.outcome).toBe('confirmed')
        }
        return { outcome: 'confirmed', output: res }
      },
    })
    await runDurableEffect({
      store,
      scopeKey: 'r59:pos-motext',
      payload: {
        intent: compileMediaObjectTextIntent({
          moStructure: 'GT4311',
          moKey: ['100'],
          inputText: 'note',
        }),
      },
      dispatch: async (attempt) => {
        const res = await executeIntent(attempt, { client: posClient, expectedKind: 'moText' })
        expect(res.kind).toBe('moText')
        return { outcome: 'confirmed', output: res }
      },
    })
    await runDurableEffect({
      store,
      scopeKey: 'r59:pos-ube',
      payload: {
        intent: compileUbeSubmitIntent({ reportName: 'R014021', reportVersion: 'XJDE0001' }),
      },
      dispatch: async (attempt) => {
        const res = await executeIntent(attempt, { client: posClient, expectedKind: 'ube' })
        expect(res.kind).toBe('ube')
        return { outcome: 'confirmed', output: res }
      },
    })
    await runDurableEffect({
      store,
      scopeKey: 'r59:pos-print',
      payload: {
        intent: compileLabelPrintIntent({ label: 'Pallet', zpl: '^XA^XZ', copies: 2 }),
      },
      dispatch: async (attempt) => {
        const res = await executeIntent(attempt, {
          printer: { printZpl: printSpy },
          expectedKind: 'print',
        })
        expect(res.kind).toBe('print')
        return { outcome: 'confirmed', output: true }
      },
    })
    expect(positiveServiceSpy).toHaveBeenCalledTimes(3)
    expect(printSpy).toHaveBeenCalledTimes(1)
  })

  it('classifies raw Form Service replies fail-closed (never confirming {}) and rejects submitControlId on mode: "query"', async () => {
    // 1. Reject submitControlId (DoAction) on mode: 'query' at parseStackSpec AND invokeQuery.
    const badQuerySpec = {
      version: 1,
      meta: { id: 'r59-bad-query-submit', title: 'Bad Query Submit' },
      orchestrations: {
        badFind: {
          name: 'FORMSERVICE_P4101',
          label: 'Find Items',
          mode: 'query',
          inputFormat: 'inputs',
          formService: {
            formName: 'P4101_W4101E',
            formServiceAction: 'R',
            submitControlId: '15',
          },
        },
      },
      initialState: {},
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const parsed = parseStackSpec(badQuerySpec)
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      expect(parsed.errors.some((e) => e.includes('submitControlId'))).toBe(true)
    }
    const crafted = badQuerySpec.orchestrations.badFind as unknown as QueryBinding
    expect(validateBindingIntent(crafted)).toContain('submitControlId')

    const serviceSpy = vi.fn(async () => ({}))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1' },
      client: { invoke: vi.fn(), callAISService: serviceSpy },
    }
    const blockedQuery = await invokeQuery(e1, crafted, {})
    expect(blockedQuery.kind).toBe('thrown')
    expect(serviceSpy).toHaveBeenCalledTimes(0)

    // 2. Empty `{}` raw Form Service reply MUST settle to `unknown` (NEVER `success`) on both query and mutation.
    const validQuery: QueryBinding = {
      name: 'FORMSERVICE_P4101',
      label: 'Find Items',
      mode: 'query',
      inputFormat: 'inputs',
      formService: { formName: 'P4101_W4101E', formServiceAction: 'R' },
    }
    const emptyQueryRes = await invokeQuery(e1, validQuery, {})
    expect(emptyQueryRes.kind).toBe('replied')
    if (emptyQueryRes.kind === 'replied') {
      expect(emptyQueryRes.outcome.status).toBe('unknown')
    }

    const { store } = makeStrictEnv()
    const validMutation: MutationBinding = {
      name: 'FORMSERVICE_P4113',
      label: 'Post Transfer',
      mode: 'mutation',
      inputFormat: 'inputs',
      formService: { formName: 'P4113_W4113A', formServiceAction: 'C', submitControlId: '12' },
    }

    let rawReply: unknown = {}
    const fsE1: EnterpriseOne = {
      user: { userId: 'OP1' },
      client: {
        invoke: vi.fn(),
        callAISService: async (svc) => (svc === FORM_SERVICE ? rawReply : {}),
      },
    }

    // Empty `{}` -> unknown!
    await runDurableEffect({
      store,
      scopeKey: 'r59:fs-empty',
      payload: { intent: compileBindingWriteIntent(validMutation, {}) },
      dispatch: async (attempt) => {
        const res = await invokeMutation(fsE1, validMutation, attempt)
        expect(res.kind).toBe('replied')
        if (res.kind === 'replied') {
          expect(res.outcome.status).toBe('unknown')
        }
        return { outcome: 'uncertain' }
      },
    })

    // Form without explicit `errors: []` on mutation -> unknown!
    rawReply = { fs_P4113_W4113A: { title: 'Transfer', data: {} } }
    await runDurableEffect({
      store,
      scopeKey: 'r59:fs-no-errors-arr',
      payload: { intent: compileBindingWriteIntent(validMutation, {}) },
      dispatch: async (attempt) => {
        const res = await invokeMutation(fsE1, validMutation, attempt)
        expect(res.kind).toBe('replied')
        if (res.kind === 'replied') {
          expect(res.outcome.status).toBe('unknown')
        }
        return { outcome: 'uncertain' }
      },
    })

    // Form with warning -> unknown!
    rawReply = {
      fs_P4113_W4113A: {
        title: 'Transfer',
        data: {},
        errors: [],
        warnings: [{ DESC: 'Negative inventory warning' }],
      },
    }
    await runDurableEffect({
      store,
      scopeKey: 'r59:fs-warn',
      payload: { intent: compileBindingWriteIntent(validMutation, {}) },
      dispatch: async (attempt) => {
        const res = await invokeMutation(fsE1, validMutation, attempt)
        expect(res.kind).toBe('replied')
        if (res.kind === 'replied') {
          expect(res.outcome.status).toBe('unknown')
        }
        return { outcome: 'uncertain' }
      },
    })

    // Form with explicit `errors: []` and zero warnings -> success!
    rawReply = {
      fs_P4113_W4113A: {
        title: 'Transfer',
        data: { txtDoc_15: { value: '77100' } },
        errors: [],
      },
    }
    await runDurableEffect({
      store,
      scopeKey: 'r59:fs-ok',
      payload: { intent: compileBindingWriteIntent(validMutation, {}) },
      dispatch: async (attempt) => {
        const res = await invokeMutation(fsE1, validMutation, attempt)
        expect(res.kind).toBe('replied')
        if (res.kind === 'replied') {
          expect(res.outcome.status).toBe('success')
          expect((res.reply as { fields?: { txtDoc_15?: string } }).fields?.txtDoc_15).toBe('77100')
        }
        return { outcome: 'confirmed', output: res }
      },
    })
  })

  it('retires FSM cleanly on mid-work branch change (no running wedge), gates stale tx sends, enforces unified preflight, and returns truthful stale guarded-write outcomes', async () => {
    const { env } = makeStrictEnv()
    let releaseFirstCall!: (val: unknown) => void
    const calls: string[] = []
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: vi.fn(async (name: string) => {
          calls.push(name)
          if (name === 'ORCH_STEP1') {
            return await new Promise((resolve) => {
              releaseFirstCall = resolve
            })
          }
          return { jde__status: 'SUCCESS', doc: '99' }
        }),
      },
    }
    const spec: StackSpec = {
      version: 1,
      meta: {
        id: 'r59-session-tickets',
        title: 'Ticket Governance',
        requiredEntitlements: ['WH_POST'],
      },
      orchestrations: {
        step1: { name: 'ORCH_STEP1', label: 'Step 1', mode: 'mutation', inputFormat: 'inputs' },
        step2: { name: 'ORCH_STEP2', label: 'Step 2', mode: 'mutation', inputFormat: 'inputs' },
      },
      transactions: {
        twoStep: {
          label: 'Two-Step Receipt',
          offlineQueueable: true,
          steps: [
            {
              id: 's1',
              label: 'Create Header',
              kind: 'orchestration',
              binding: 'step1',
              inputs: {},
              targetStateKey: 'headerOut',
            },
            { id: 's2', label: 'Post Lines', kind: 'orchestration', binding: 'step2', inputs: {} },
          ],
        },
      },
      initialState: { headerOut: 'initial' },
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }

    const session = new StackSession(() => undefined, env)
    session.sync(spec, e1)
    session.setOperatingContext({ branchPlant: 'M30', entitlements: ['WH_POST'] })

    // 1. Start multi-step transaction; while step 1 is in flight, switch branch to M40.
    const txPromise = session.runTransaction('twoStep')
    await new Promise((r) => setTimeout(r, 10))
    expect(session.snapshot.sessionPhase).toBe('running')
    expect(calls).toEqual(['ORCH_STEP1'])

    // Branch change emits CHANGE_CONTEXT -> FSM cleanly retires to 'idle' (never wedged in 'running'!)
    session.setOperatingContext({ branchPlant: 'M40', entitlements: ['WH_POST'] })
    expect(session.snapshot.sessionPhase).toBe('idle')
    expect(session.snapshot.busy).toBe(false)

    // Complete step 1 reply AFTER branch switch: step 2 MUST NOT send and M40 state MUST NOT be polluted!
    releaseFirstCall({ jde__status: 'SUCCESS', doc: '101' })
    await txPromise
    expect(calls).toEqual(['ORCH_STEP1'])
    expect(session.snapshot.state['headerOut']).toBe('initial')
    expect(session.snapshot.sessionPhase).toBe('idle')

    // 2. Unified preflight across queued sync and resume: removing entitlement blocks sync & resume with 0 calls.
    const queued = await session.runTransaction('twoStep', { forceOfflineQueue: true })
    expect(queued?.status).toBe('queued')
    session.setOperatingContext({ branchPlant: 'M40', entitlements: [] })
    const synced = await session.syncQueuedTransactions()
    expect(synced).toEqual([])
    expect(calls).toEqual(['ORCH_STEP1'])
    expect(session.snapshot.notice?.headline).toContain('missing workflow entitlement')

    // 3. Truthful stale outcome from dispatchGuardedJdeWrite: if branch changes mid-send and JDE
    //    confirms (or settles uncertain), caller gets truthful `status: 'success'` / `'unknown'`
    //    instead of lying `status: 'blocked'`, while stale UI notice is NOT written to the new branch.
    let releaseGuarded!: (val: { readonly ok: true }) => void
    let guardedCurrent = true
    const setNoticeSpy = vi.fn()
    const guardedSession = new StackSession(() => undefined, env)
    guardedSession.sync(spec, e1)
    guardedSession.setOperatingContext({ branchPlant: 'M30', entitlements: ['WH_POST'] })
    const hostEnvelope = buildSessionExecutionEnvelope({
      spec,
      enterpriseOne: e1,
      branchPlant: 'M30',
      targetIdentity: env.targetIdentity,
    })
    const host: SessionControllerHost = {
      env,
      resourceCache: {
        load: async () => undefined,
        invalidate: () => undefined,
        clear: () => undefined,
      } as never,
      previewBlobUrls: new Map(),
      isDisposed: () => false,
      getSpec: () => spec,
      getActiveSpecId: () => 'r59-guarded::M30',
      getActiveEnvelope: () => hostEnvelope,
      getEnterpriseOne: () => e1,
      getState: () => ({}),
      setStateRecord: () => undefined,
      nextActivitySeq: () => 1,
      nextTxSeq: () => 1,
      runWork: async (kind, fn) => {
        const ticket = {
          kind,
          epoch: 1,
          runSeq: 1,
          scopeId: 'r59-guarded::M30',
          effectScope: { stackId: 'r59-guarded', branchPlant: 'M30' },
          envelope: hostEnvelope,
          spec,
          e1,
          isCurrent: () => guardedCurrent,
          commit: <R>(apply: () => R): R | undefined => (guardedCurrent ? apply() : undefined),
          requireReconcile: () => undefined,
        }
        return await fn(ticket)
      },
      getNotice: () => undefined,
      setNotice: setNoticeSpy,
      setLastResponse: () => undefined,
      getJournalRuns: () => [],
      setJournalRuns: () => undefined,
      getOfflineQueue: () => [],
      setOfflineQueue: () => undefined,
      getBulkSummary: () => undefined,
      setBulkSummary: () => undefined,
      setBulkProgress: () => undefined,
      setRecoveredBulk: () => undefined,
      setPendingReconcile: () => undefined,
      getTagSnapshot: () => ({}),
      context: () => ({ state: {}, user: { userId: 'OP1' } }),
      notify: () => undefined,
      revokePreviewBlobUrl: () => undefined,
      recordActivity: () => undefined,
      preflightMutationGate: () => true,
      awaitHydration: async () => undefined,
      clearOfflineSnapshotGuard: () => undefined,
      blockIfBulkGridInvalid: () => false,
      withCloseGuard: (_active, task) => task(),
      promptConfirm: () => undefined,
      invalidateResources: () => undefined,
      runActions: async () => 'completed',
      executeCallAction: async () => false,
    }
    const guardedPromise = dispatchGuardedJdeWrite(host, {
      bindingKey: 'step1',
      orchestration: 'ORCH_STEP1',
      label: 'Guarded Update',
      mode: 'mutation',
      inputsSummary: 'x=1',
      failureHeadline: 'Failed',
      invoke: () =>
        new Promise<{ readonly ok: true }>((resolve) => {
          // Simulate branch switch right after send begins
          guardedCurrent = false
          releaseGuarded = resolve
        }),
      classifyResult: () => ({ status: 'success', message: 'Confirmed by JDE' }),
    })
    await new Promise((r) => setTimeout(r, 15))
    releaseGuarded({ ok: true })
    const guardedResult = await guardedPromise
    expect(guardedResult.ok).toBe(true)
    expect(guardedResult.status).toBe('success')
    // Only the initial clear-notice before send ran; stale success notice was NOT written to new branch!
    expect(setNoticeSpy).toHaveBeenCalledTimes(1)
    expect(setNoticeSpy).toHaveBeenCalledWith(undefined)

    session.dispose()
    guardedSession.dispose()
  })

  it('preserves confirmed orchestration step outputs and forEach server IDs across crash recovery, pausing if required output is missing', async () => {
    const { env, store } = makeStrictEnv()

    // Case 1: Orchestration step 1 confirmed in durable receipt before parent run committed.
    const orchSpec: StackSpec = {
      version: 1,
      meta: { id: 'r59-recover-out', title: 'Recover Step Output' },
      orchestrations: {
        createHdr: {
          name: 'ORCH_HDR',
          label: 'Create Header',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
        addLine: { name: 'ORCH_LINE', label: 'Add Line', mode: 'mutation', inputFormat: 'inputs' },
      },
      transactions: {
        orderTx: {
          label: 'Order Saga',
          steps: [
            {
              id: 'hdr',
              label: 'Create Header',
              kind: 'orchestration',
              binding: 'createHdr',
              inputs: {},
            },
            {
              id: 'line',
              label: 'Add Line',
              kind: 'orchestration',
              binding: 'addLine',
              inputs: { DocNo: { $step: 'hdr.docNumber' } },
            },
          ],
        },
      },
      initialState: {},
      initialCard: 'main',
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const run = buildNewJournalRun({
      runId: 'tx-rec-1',
      specId: orchSpec.meta.id,
      transactionId: 'orderTx',
      transaction: orchSpec.transactions!['orderTx']!,
      blobRefs: [],
      initialStatus: 'running',
      now: 1000,
    })
    const step1Scope = transactionStepScopeKey(orchSpec.meta.id, run.runId, 'hdr')
    // Simulate durable confirmed receipt persisted right before tab crash (parent run still has step 0 pending).
    const receipt = await runDurableEffect({
      store,
      scopeKey: step1Scope,
      payload: { runId: run.runId, stepId: 'hdr' },
      terminal: 'retain',
      dispatch: async () => ({
        outcome: 'confirmed',
        output: {
          stepOutput: { jde__status: 'SUCCESS', docNumber: '42001' },
        },
      }),
    })
    expect(receipt.outcome).toBe('confirmed')
    await commitJournalRunAsync(
      {
        ...run,
        steps: run.steps.map((s, idx) =>
          idx === 0
            ? {
                ...s,
                status: 'pending',
                attempts: 1,
                scopeKey: step1Scope,
                attemptId: receipt.record.attemptId,
              }
            : s,
        ),
      },
      env,
    )

    const recovered = await recoverInterruptedRunsAsync(orchSpec.meta.id, env)
    expect(recovered).toHaveLength(1)
    expect(recovered[0]!.steps[0]!.status).toBe('confirmed')
    expect(recovered[0]!.currentStepIndex).toBe(1)
    expect(recovered[0]!.stepOutputs['hdr']).toEqual({ jde__status: 'SUCCESS', docNumber: '42001' })
    // Receipt released ONLY AFTER stepOutputs was durably restored into the parent run!
    expect(await store.read(step1Scope)).toBeNull()

    // Resuming step 2 passes the restored docNumber '42001' to JDE!
    const receivedInputs: Record<string, unknown>[] = []
    const e1: EnterpriseOne = {
      user: { userId: 'OP1' },
      client: {
        invoke: vi.fn(async (_name, payload) => {
          receivedInputs.push(payload as Record<string, unknown>)
          return { jde__status: 'SUCCESS' }
        }),
      },
    }
    const finished = await executeJournalRun(recovered[0]!, {
      spec: orchSpec,
      transaction: orchSpec.transactions!['orderTx']!,
      e1,
      env,
      blobStore: createMemoryBlobStore(env.now),
      getEvalContext: (stepOutputs) => ({ state: {}, user: { userId: 'OP1' }, steps: stepOutputs }),
      invokeQueryStep: async () => {
        throw new Error('unused')
      },
      invokeMutationStep: async (b, attempt) => invokeMutation(e1, b, attempt),
      onApplyTargetState: () => undefined,
      onRunUpdated: () => undefined,
    })
    expect(finished.status).toBe('completed')
    expect(JSON.stringify(receivedInputs)).toContain('42001')

    // Case 2: forEach unit confirmed with serverId in durable receipt before parent run committed.
    const feSpecId = 'r59-recover-foreach'
    const feTx = {
      label: 'Container Saga',
      steps: [
        {
          id: 'containers',
          label: 'Create Containers',
          kind: 'forEach' as const,
          binding: 'createHdr',
          rowsPath: 'containers',
          itemKeyFields: ['tmpId'],
          tempIdField: 'tmpId',
          serverIdPath: 'serverLpn',
          inputs: {},
        },
        {
          id: 'assignLines',
          label: 'Assign Lines to Container',
          kind: 'orchestration' as const,
          binding: 'addLine',
          inputs: { Lpn: { $step: 'containers.idMap.TMP-1' } },
        },
      ],
    }
    const feRun = buildNewJournalRun({
      runId: 'tx-fe-1',
      specId: feSpecId,
      transactionId: 'containerTx',
      transaction: feTx,
      blobRefs: [],
      initialStatus: 'running',
      now: 2000,
    })
    const unitKey = 'containers::TMP-1'
    const unitScope = transactionSubUnitScopeKey(feSpecId, feRun.runId, 'containers', unitKey)
    const feReceipt = await runDurableEffect({
      store,
      scopeKey: unitScope,
      payload: { runId: feRun.runId, stepId: 'containers', unitKey },
      terminal: 'retain',
      dispatch: async () => ({
        outcome: 'confirmed',
        output: { serverId: 'LPN-9001', requiresServerId: true },
      }),
    })
    await commitJournalRunAsync(
      {
        ...feRun,
        steps: [
          {
            ...feRun.steps[0]!,
            subUnits: [
              {
                unitKey,
                tempId: 'TMP-1',
                status: 'pending',
                attempts: 1,
                scopeKey: unitScope,
                attemptId: feReceipt.record.attemptId,
                revision: feReceipt.record.revision,
                resolvedInputs: {},
                mappedPayload: {},
                updatedAt: 2000,
              },
            ],
          },
          feRun.steps[1]!,
        ],
      },
      env,
    )
    const feRecovered = await recoverInterruptedRunsAsync(feSpecId, env)
    expect(feRecovered[0]?.steps[0]?.status).toBe('confirmed')
    expect(feRecovered[0]?.currentStepIndex).toBe(1)
    expect(feRecovered[0]?.steps[0]?.subUnits?.[0]?.serverId).toBe('LPN-9001')
    expect(
      (feRecovered[0]?.stepOutputs['containers'] as { idMap?: Record<string, string> })?.idMap,
    ).toEqual({ 'TMP-1': 'LPN-9001' })
    expect(await store.read(unitScope)).toBeNull()

    // Case 3 (Negative control): confirmed receipt with MISSING required output pauses as
    // `paused_unconfirmed` and retains the receipt instead of advancing dependent steps!
    const missingSpecId = 'r59-missing-output'
    const missingRun = buildNewJournalRun({
      runId: 'tx-miss-1',
      specId: missingSpecId,
      transactionId: 'orderTx',
      transaction: orchSpec.transactions!['orderTx']!,
      blobRefs: [],
      initialStatus: 'running',
      now: 3000,
    })
    const missScope = transactionStepScopeKey(missingSpecId, missingRun.runId, 'hdr')
    const missReceipt = await runDurableEffect({
      store,
      scopeKey: missScope,
      payload: { runId: missingRun.runId, stepId: 'hdr' },
      terminal: 'retain',
      dispatch: async () => ({
        outcome: 'confirmed',
        output: undefined,
      }),
    })
    await commitJournalRunAsync(
      {
        ...missingRun,
        steps: missingRun.steps.map((s, idx) =>
          idx === 0
            ? {
                ...s,
                status: 'pending',
                attempts: 1,
                scopeKey: missScope,
                attemptId: missReceipt.record.attemptId,
              }
            : s,
        ),
      },
      env,
    )
    const missRecovered = await recoverInterruptedRunsAsync(missingSpecId, env)
    expect(missRecovered[0]?.status).toBe('paused_unconfirmed')
    expect(missRecovered[0]?.currentStepIndex).toBe(0)
    expect(await store.read(missScope)).not.toBeNull()
  })
})
