import {
  isClaimedAttempt,
  runDurableEffect,
  type ClaimedAttempt,
} from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
import {
  AisSessionExpiredError,
  classifyMediaObjectTextReply,
  classifyMediaObjectUploadReply,
  classifyUbeSubmitReply,
  FORM_SERVICE,
  MEDIA_OBJECT_ADDTEXT_SERVICE,
  MEDIA_OBJECT_UPLOAD_SERVICE,
  REPORT_EXECUTE_SERVICE,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  bindingResultToDispatchResult,
  classifyThrown,
  compileBindingWriteIntent,
  createMemoryStackRuntimeEnv,
  createPreparedDispatchUnit,
  dispatchPreparedMutation,
  hasNotSentEvidence,
  invokeMutation,
  invokeQuery,
  isMutationBinding,
  isQueryBinding,
  parseStackSpec,
  StackSession,
  validateBindingIntent,
  type MutationBinding,
  type QueryBinding,
  type StackRuntimeEnv,
  type StackSpec,
} from './core.ts'
import { createMemoryBlobStore } from './blob-store.ts'
import { buildTransactionExecutionEnvelope } from './execution-envelope.ts'
import { buildPersistedRunPlan } from './run-plan.ts'
import { createRunPlanAsync } from './run-store.ts'
import { executeJournalRun } from './transaction-runner.ts'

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

function makeBaseSpec(orchestrations: StackSpec['orchestrations']): StackSpec {
  return {
    version: 1,
    meta: { id: 'r5-7-spec', title: 'R5.7 Intent & Dispatch Evidence' },
    orchestrations,
    initialState: { item: 'ITEM-1', qty: '5', photos: [] },
    initialCard: 'main',
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

describe('R5.7: Parse/Type-Enforced Invocation Intent & Unified Fail-Closed Dispatch Evidence', () => {
  it('rejects contradictory mode: "query" + mutating Form Service actions (C/U/A/D) at parseStackSpec and runtime ingress with zero transport calls', async () => {
    for (const action of ['C', 'U', 'D', 'A']) {
      const rawSpec = {
        version: 1,
        meta: { id: `bad-fs-${action}`, title: 'Bad Form Service Query' },
        orchestrations: {
          badRead: {
            name: 'FORMSERVICE_P4113',
            label: 'Bad Read',
            mode: 'query',
            inputFormat: 'inputs',
            formService: {
              formName: 'P4113_W4113A',
              formServiceAction: action,
              submitControlId: '12',
            },
          },
        },
        initialState: {},
        initialCard: 'main',
        cards: [{ id: 'main', title: 'Main', blocks: [] }],
      }

      // 1. parseStackSpec rejects every mutating Form Service action on mode: 'query'.
      const parsed = parseStackSpec(rawSpec)
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) {
        expect(parsed.errors.some((err) => err.includes('cannot use mutating Form Service'))).toBe(
          true,
        )
      }

      // 2. validateBindingIntent & isQueryBinding reject crafted objects at runtime ingress.
      const crafted = rawSpec.orchestrations.badRead as unknown as QueryBinding
      expect(validateBindingIntent(crafted)).toContain('cannot use mutating Form Service')
      expect(isQueryBinding(crafted)).toBe(false)

      // 3. Zero-transport negative control: invokeQuery makes ZERO transport calls.
      const invokeSpy = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
      const serviceSpy = vi.fn(async () => ({ fs_P4113_W4113A: { title: 'P4113', data: {} } }))
      const e1: EnterpriseOne = {
        user: { userId: 'OP1', environment: 'JDV920' },
        client: { invoke: invokeSpy, callAISService: serviceSpy },
      }
      const invoked = await invokeQuery(e1, crafted, { Item: 'A1' })
      expect(invokeSpy).toHaveBeenCalledTimes(0)
      expect(serviceSpy).toHaveBeenCalledTimes(0)
      expect(invoked.kind).toBe('thrown')
      if (invoked.kind === 'thrown') {
        expect(invoked.error).toBeInstanceOf(JdeConfigurationError)
        expect(invoked.thrown.outcome).toBe('rejected')
        expect(invoked.thrown.dispatch).toBe('not-sent')
      }

      // 4. End-to-end StackSession negative control (bypassing parseStackSpec): 0 transport calls!
      const { env } = makeStrictEnv()
      const session = new StackSession(() => undefined, env)
      session.sync(rawSpec as unknown as StackSpec, e1)
      const runResult = await session.runActions([
        { type: 'callOrchestration', binding: 'badRead', inputs: { Item: 'A1' } },
      ])
      expect(runResult).toBe('halted')
      expect(invokeSpy).toHaveBeenCalledTimes(0)
      expect(serviceSpy).toHaveBeenCalledTimes(0)
      expect(session.snapshot.notice?.status).toBe('failure')
      session.dispose()
    }

    // Positive control: mode: 'query' with formServiceAction: 'R' passes parse & invokes FORM_SERVICE.
    const validSpec = makeBaseSpec({
      readForm: {
        name: 'FORMSERVICE_P4113',
        label: 'Read Form',
        mode: 'query',
        inputFormat: 'inputs',
        formService: { formName: 'P4113_W4113A', formServiceAction: 'R' },
      },
    })
    expect(parseStackSpec(validSpec).ok).toBe(true)
    const serviceSpy = vi.fn(async (svc: string) =>
      svc === FORM_SERVICE
        ? { fs_P4113_W4113A: { title: 'Inquiry', data: { gridData: { rowset: [] } } } }
        : {},
    )
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: { invoke: vi.fn(), callAISService: serviceSpy },
    }
    const readRes = await invokeQuery(e1, validSpec.orchestrations['readForm'] as QueryBinding, {})
    expect(readRes.kind).toBe('replied')
    expect(serviceSpy).toHaveBeenCalledTimes(1)
  })

  it('rejects unclaimed or forged attempts and non-mutation bindings in invokeMutation with zero transport calls', async () => {
    const invokeSpy = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const serviceSpy = vi.fn(async () => ({}))
    const e1: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: { invoke: invokeSpy, callAISService: serviceSpy },
    }
    const mutationBinding: MutationBinding = {
      name: 'ORCH_POST_TRANSFER',
      label: 'Post Transfer',
      mode: 'mutation',
      inputFormat: 'inputs',
    }
    expect(isMutationBinding(mutationBinding)).toBe(true)

    // Forged plain object mimicking a ClaimedAttempt MUST fail closed with 0 transport calls!
    const forgedAttempt = {
      schemaVersion: 1,
      scopeKey: 'forged:1',
      attemptId: 'att-forged',
      revision: 'rev-forged',
      status: 'pending',
      stepIndex: 0,
      steps: [],
      payload: {},
      createdAtMs: 1,
      updatedAtMs: 1,
      __claimedAttemptBrand: 'ClaimedAttempt',
    } as unknown as ClaimedAttempt
    expect(isClaimedAttempt(forgedAttempt)).toBe(false)

    const forgedRes = await invokeMutation(e1, mutationBinding, forgedAttempt)
    expect(invokeSpy).toHaveBeenCalledTimes(0)
    expect(serviceSpy).toHaveBeenCalledTimes(0)
    expect(forgedRes.kind).toBe('thrown')
    if (forgedRes.kind === 'thrown') {
      expect(forgedRes.error).toBeInstanceOf(JdeConfigurationError)
      expect(forgedRes.thrown.dispatch).toBe('not-sent')
    }

    // Real ClaimedAttempt minted by runDurableEffect succeeds AND rejects a query binding cast as MutationBinding
    const { store } = makeStrictEnv()
    const queryBinding: QueryBinding = {
      name: 'ORCH_READ_ONLY',
      label: 'Read Only',
      mode: 'query',
      inputFormat: 'inputs',
    }
    await runDurableEffect({
      store,
      scopeKey: 'r5-7:wrong-mode',
      payload: {},
      dispatch: async (attempt) => {
        expect(isClaimedAttempt(attempt)).toBe(true)
        const wrongMode = await invokeMutation(
          e1,
          queryBinding as unknown as MutationBinding,
          attempt,
        )
        expect(wrongMode.kind).toBe('thrown')
        expect(invokeSpy).toHaveBeenCalledTimes(0)
        return bindingResultToDispatchResult(wrongMode)
      },
    })

    const okEffect = await runDurableEffect({
      store,
      scopeKey: 'r5-7:real-mutation',
      payload: { intent: compileBindingWriteIntent(mutationBinding, { Qty: 2 }) },
      dispatch: async (attempt) => {
        const res = await invokeMutation(e1, mutationBinding, attempt)
        return bindingResultToDispatchResult(res)
      },
    })
    expect(okEffect.outcome).toBe('confirmed')
    expect(invokeSpy).toHaveBeenCalledTimes(1)
  })

  it('unifies AisSessionExpiredError.dispatch (444/401 -> not-sent, 200/undefined -> sent) and carries dispatch through DurableEffectResult', async () => {
    const e444 = new AisSessionExpiredError('HTTP 444 auth filter', 444)
    const e401 = new AisSessionExpiredError('HTTP 401 auth filter', 401)
    const e200 = new AisSessionExpiredError('HTTP 200 expired body', 200)
    const eNone = new AisSessionExpiredError('Unknown status expired')

    expect(e444.dispatch).toBe('not-sent')
    expect(e401.dispatch).toBe('not-sent')
    expect(e200.dispatch).toBe('sent')
    expect(eNone.dispatch).toBe('sent')

    expect(hasNotSentEvidence(e444)).toBe(true)
    expect(hasNotSentEvidence(e401)).toBe(true)
    expect(hasNotSentEvidence(e200)).toBe(false)
    expect(hasNotSentEvidence(eNone)).toBe(false)

    expect(classifyThrown(e444).outcome).toBe('rejected')
    expect(classifyThrown(e200).outcome).toBe('uncertain')

    // dispatchPreparedMutation uses effectResult.dispatch === 'not-sent' (NOT error !== undefined!)
    const { env } = makeStrictEnv()
    const unitSent = createPreparedDispatchUnit({
      specId: 'r5-7-dispatch',
      bindingKey: 'post',
      orchestration: 'ORCH_POST',
      label: 'Post',
      inputsSummary: 'ID=1',
      resolvedInputs: { ID: '1' },
      mappedPayload: { inputs: [] },
      now: 1_000,
    })
    const sentReject = await dispatchPreparedMutation({
      unit: unitSent,
      env,
      send: async () => ({ jde__status: 'ERROR', message: 'Duplicate invoice' }),
      classify: () => ({ status: 'failure', message: 'Duplicate invoice' }),
    })
    expect(sentReject.outcome).toBe('rejected')
    if (sentReject.outcome === 'rejected') {
      expect(sentReject.notSent).toBe(false)
    }

    const notSentReject = await dispatchPreparedMutation({
      unit: unitSent,
      env,
      send: async () => {
        throw new AisSessionExpiredError('HTTP 444 rejected at auth filter', 444)
      },
      classify: () => ({ status: 'success', message: 'OK' }),
    })
    expect(notSentReject.outcome).toBe('rejected')
    if (notSentReject.outcome === 'rejected') {
      expect(notSentReject.notSent).toBe(true)
    }

    // Plain duck-typed { dispatch: 'not-sent' } thrown error MUST fail closed to uncertain
    const duckRes = await dispatchPreparedMutation({
      unit: unitSent,
      env,
      send: async () => {
        throw Object.assign(new Error('Forged not-sent'), { dispatch: 'not-sent' })
      },
      classify: () => ({ status: 'success', message: 'OK' }),
    })
    expect(duckRes.outcome).toBe('uncertain')
  })

  it('requires positive confirmation evidence for Media Object uploads/notes and UBE submissions across session and transaction-runner', async () => {
    // Direct classifier boundary assertions
    expect(classifyMediaObjectUploadReply({}).outcome).toBe('uncertain')
    expect(classifyMediaObjectUploadReply({ foo: 1 }).outcome).toBe('uncertain')
    expect(classifyMediaObjectUploadReply({ sequence: 0 }).outcome).toBe('uncertain')
    expect(
      classifyMediaObjectUploadReply({ sequence: 3, warnings: [{ title: 'W' }] }).outcome,
    ).toBe('uncertain')
    expect(
      classifyMediaObjectUploadReply({ fileUploaded: false, message: 'Quota full' }).outcome,
    ).toBe('rejected')
    expect(
      classifyMediaObjectUploadReply({ jde__status: 'ERROR', message: 'Denied' }).outcome,
    ).toBe('rejected')
    expect(
      classifyMediaObjectUploadReply({ sequence: 2, jde__status: 'ERROR', message: 'Denied' })
        .outcome,
    ).toBe('uncertain')
    expect(
      classifyMediaObjectUploadReply({
        jde__status: 'SUCCESS',
        sequence: 3,
        fileUploaded: false,
      }).outcome,
    ).toBe('uncertain')
    expect(classifyMediaObjectUploadReply({ sequence: 2 }).outcome).toBe('confirmed')
    expect(classifyMediaObjectUploadReply({ fileUploaded: true }).outcome).toBe('confirmed')

    expect(classifyMediaObjectTextReply({}).outcome).toBe('uncertain')
    expect(classifyMediaObjectTextReply({ ok: true }).outcome).toBe('uncertain')
    expect(classifyMediaObjectTextReply({ addTextStatus: 'Success' }).outcome).toBe('confirmed')
    expect(classifyMediaObjectTextReply({ jde__status: 'ERROR' }).outcome).toBe('rejected')

    expect(classifyUbeSubmitReply({}).outcome).toBe('uncertain')
    expect(classifyUbeSubmitReply({ jobNumber: '77001' }).outcome).toBe('confirmed')
    expect(classifyUbeSubmitReply({ jde__status: 'ERROR' }).outcome).toBe('rejected')

    // 1. Transaction mediaUpload step: empty `{}` reply MUST halt as paused_unconfirmed (never silently confirm or delete blob!)
    const { env: txEnv } = makeStrictEnv()
    const blobStore = createMemoryBlobStore(txEnv.now)
    const blobId = await blobStore.put({
      fileName: 'proof.jpg',
      mimeType: 'image/jpeg',
      bytes: new Uint8Array([0xff, 0xd8, 0xff]),
    })
    const txSpec: StackSpec = {
      ...makeBaseSpec({}),
      transactions: {
        uploadTx: {
          label: 'Upload Photos',
          steps: [
            {
              id: 'up1',
              label: 'Upload',
              kind: 'mediaUpload',
              structure: 'GT4801',
              keyInputs: ['910001'],
              filesStateKey: 'photos',
            },
          ],
        },
      },
    }
    const e1EmptyUpload: EnterpriseOne = {
      user: { userId: 'OP1', environment: 'JDV920' },
      client: {
        invoke: vi.fn(),
        callAISService: vi.fn(async () => ({})),
      },
    }
    const plan = buildPersistedRunPlan({
      runId: 'run-media-1',
      spec: txSpec,
      executionEnvelope: buildTransactionExecutionEnvelope({
        spec: txSpec,
        enterpriseOne: e1EmptyUpload,
        transactionId: 'uploadTx',
        transaction: txSpec.transactions!['uploadTx']!,
      }),
      transactionId: 'uploadTx',
      transaction: txSpec.transactions!['uploadTx']!,
      evalContext: {
        state: {},
        user: e1EmptyUpload.user,
      },
      blobRefs: [
        {
          stepId: 'up1',
          attachmentIndex: 0,
          blobId,
          fileName: 'proof.jpg',
          mimeType: 'image/jpeg',
        },
      ],
      initialStatus: 'running',
      now: txEnv.now(),
    })
    const { run: initialRun } = await createRunPlanAsync(plan, txEnv)
    const haltedRun = await executeJournalRun(initialRun, {
      spec: txSpec,
      transaction: txSpec.transactions!['uploadTx']!,
      plan,
      e1: e1EmptyUpload,
      env: txEnv,
      blobStore,
      getEvalContext: () => ({ state: {}, user: e1EmptyUpload.user, steps: {} }),
      invokeQueryStep: (b, i) => invokeQuery(e1EmptyUpload, b, i),
      invokeMutationStep: (b, a) => invokeMutation(e1EmptyUpload, b, a),
      onApplyTargetState: () => undefined,
      onRunUpdated: () => undefined,
    })
    expect(haltedRun.status).toBe('paused_unconfirmed')
    expect(haltedRun.steps[0]?.status).toBe('uncertain')
    expect(await blobStore.get(blobId)).toBeDefined()

    // 2. StackSession native attachment note, upload, and UBE report fail closed to unknown on empty `{}` replies
    for (const kind of ['note', 'upload', 'ube'] as const) {
      const { env } = makeStrictEnv()
      const e1Empty: EnterpriseOne = {
        user: { userId: 'OP1', environment: 'JDV920' },
        client: {
          invoke: vi.fn(),
          callAISService: vi.fn(async (svc: string) => {
            if (
              svc === MEDIA_OBJECT_ADDTEXT_SERVICE ||
              svc === MEDIA_OBJECT_UPLOAD_SERVICE ||
              svc === REPORT_EXECUTE_SERVICE
            ) {
              return {}
            }
            return {}
          }),
        },
      }
      const session = new StackSession(() => undefined, env)
      session.sync(makeBaseSpec({}), e1Empty)
      if (kind === 'note') {
        const ok = await session.addNativeAttachmentNote('att', 'GT4311', ['1001'], 'Check item')
        expect(ok).toBe(false)
      } else if (kind === 'upload') {
        const ok = await session.uploadNativeAttachmentFile('att', 'GT4311', ['1001'], {
          fileName: 'a.jpg',
          mimeType: 'image/jpeg',
          bytes: new Uint8Array([1, 2, 3]),
        })
        expect(ok).toBe(false)
      } else {
        const job = await session.runUbeReport({
          reportName: 'R43500',
          reportVersion: 'ZJDE0001',
        })
        expect(job).toBeUndefined()
      }
      expect(session.snapshot.pendingReconcile?.status).toBe('uncertain')
      expect(session.snapshot.notice?.status).toBe('unknown')
      session.dispose()
    }
  })
})
