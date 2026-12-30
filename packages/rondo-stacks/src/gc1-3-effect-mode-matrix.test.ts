import { runDurableEffect } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { isJdeError, JdeConfigurationError } from '@tamesystems/jde-wire'
import {
  DATA_SERVICE,
  DISCOVER_SERVICE,
  FORM_SERVICE,
  WIDGET_EXECUTE_SERVICE,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { describe, expect, it, vi } from 'vite-plus/test'

import type { StackEffectMode, StackRuntimeEnv } from './bulk-recovery.ts'
import {
  compileFormServiceWriteIntent,
  compileIgnitionProjectPushIntent,
  compileLabelPrintIntent,
  compileMediaObjectTextIntent,
  compileMediaObjectUploadIntent,
  compileOrchestrationWriteIntent,
  compileStudioDebugStepIntent,
  compileStudioGitPullRequestIntent,
  compileStudioImportCommitIntent,
  compileStudioImportStageIntent,
  compileStudioWorkflowActionIntent,
  compileTagWriteIntent,
  compileUbeSubmitIntent,
  executeIntent,
  type DurableWriteIntent,
  type DurableWriteTransports,
} from './durable-write-capability.ts'
import type { StackTagBridge } from './ignition-tags.ts'
import type { LabelPrinterDriver } from './label-print.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'
import { isReadOnlyAisServiceCall, toReadOnlyClient } from './transport-ports.ts'

const WRITE_BLOCKED_MODES: readonly StackEffectMode[] = ['preview', 'design', 'read-only']

type IntentKind = DurableWriteIntent['kind']
type RestrictedMode = Exclude<StackEffectMode, 'live'>

// Both maps are keyed by the whole union: a new mode or intent kind fails `pnpm check` until listed.
const RESTRICTED_MODES: Readonly<Record<RestrictedMode, true>> = {
  preview: true,
  simulation: true,
  design: true,
  'read-only': true,
  demo: true,
}

const UPLOAD_BYTES = new Uint8Array([1, 2, 3, 4])
const GIT_PULL_REQUEST = {
  provider: 'github',
  repository: 'acme/stacks',
  baseBranch: 'main',
  headBranch: 'release/1',
  commitMessage: 'Release 1',
  title: 'Release 1',
  description: '',
  token: 'memory-only',
  files: { 'stack.json': '{}' },
} as const

const MATRIX_INTENTS: {
  readonly [K in IntentKind]: () => Extract<DurableWriteIntent, { readonly kind: K }>
} = {
  orchestration: () => compileOrchestrationWriteIntent('ORCH_RELEASE_HOLD', { inputs: [] }),
  formService: () =>
    compileFormServiceWriteIntent('P4113_FORM', {
      formName: 'P4113_W4113A',
      formServiceAction: 'C',
    }),
  moText: () =>
    compileMediaObjectTextIntent({ moStructure: 'GT4311', moKey: ['1001'], inputText: 'hello' }),
  moUpload: () =>
    compileMediaObjectUploadIntent({
      moStructure: 'GT4311',
      moKey: ['1001'],
      fileName: 'photo.png',
      mimeType: 'image/png',
      bytes: UPLOAD_BYTES,
    }),
  ube: () => compileUbeSubmitIntent({ reportName: 'R43500', reportVersion: 'ZJDE0001' }),
  print: () => compileLabelPrintIntent({ label: 'Pallet', zpl: '^XA^XZ', copies: 1 }),
  tag: () =>
    compileTagWriteIntent({ tagKey: 'startBelt', tagPath: '[default]Line1/Start', value: 1 }),
  studioImportStage: () =>
    compileStudioImportStageIntent({
      fileName: 'udo.zip',
      uniqueId: 'IMPORT1',
      bytes: UPLOAD_BYTES,
    }),
  studioImportCommit: () =>
    compileStudioImportCommitIntent({ uniqueId: 'IMPORT1', selectedFiles: ['a.json'] }),
  studioDebugStep: () =>
    compileStudioDebugStepIntent({
      omwObjectName: 'ORCH_1',
      environment: 'JDV920',
      action: 'start',
    }),
  studioWorkflowAction: () =>
    compileStudioWorkflowActionIntent({
      action: 'activate',
      processName: 'PROC_1',
      version: 'ZJDE0001',
      environment: 'JDV920',
    }),
  studioLifecycleWrite: () => ({
    kind: 'studioLifecycleWrite',
    action: 'reserve',
    udoType: 'ORCH',
    omwObjectName: 'ORCH_1',
    environment: 'JDV920',
    draftFingerprint: 'fp-1',
  }),
  studioGitPullRequest: () =>
    compileStudioGitPullRequestIntent({
      ...GIT_PULL_REQUEST,
      stackId: 'stock',
      version: '1.0.0',
      environment: 'JDV920',
    }),
  ignitionProjectPush: () =>
    compileIgnitionProjectPushIntent({
      gatewayUrl: 'https://gateway.example',
      projectName: 'line1',
      bytes: UPLOAD_BYTES,
    }),
}

const INTENT_KINDS = Object.keys(MATRIX_INTENTS) as IntentKind[]

/** Every transport `executeIntent` can reach, all wired, so only the mode guard can stop a send. */
function makeTransports() {
  const { client, calls, serviceCalls } = createFakeOrchestrationClient(
    () => ({ jde__status: 'SUCCESS' }),
    {
      serviceHandler: () => ({ jde__status: 'SUCCESS' }),
      fileHandler: () => ({ jde__status: 'SUCCESS' }),
    },
  )
  const sent: string[] = []
  const record = <T>(channel: string, reply: T) => {
    sent.push(channel)
    return Promise.resolve(reply)
  }
  const transports = {
    client,
    printer: { printZpl: () => record('printZpl', { acknowledged: true }) },
    tagBridge: {
      getSnapshot: () => ({}),
      subscribe: () => () => {},
      writeTag: () => record('writeTag', { status: 'confirmed' as const, message: 'ok' }),
    },
    studioImport: {
      stageImportFile: (_fileName, uniqueId) =>
        record('stageImportFile', { uniqueId, uploadComplete: true, fileList: ['a.json'] }),
      commitStagedImport: (_uniqueId, files) => record('commitStagedImport', files),
    },
    studioDebug: { dispatchStep: () => record('dispatchStep', {}) },
    studioWorkflow: {
      dispatchWorkflowAction: (request) => record('dispatchWorkflowAction', request),
    },
    studioLifecycle: {
      client: {
        reserveUdo: () => record('reserveUdo', {}),
        unreserveUdo: () => record('unreserveUdo', {}),
        saveUdo: () => record('saveUdo', {}),
        saveAsUdo: () => record('saveAsUdo', {}),
        requestPublish: () => record('requestPublish', {}),
        updateNote: () => record('updateNote', {}),
        deleteNote: () => record('deleteNote', {}),
      },
      args: [],
      isNotSent: () => false,
    },
    studioGitPullRequest: {
      input: GIT_PULL_REQUEST,
      opener: () =>
        record('openGitPullRequest', {
          provider: 'github' as const,
          url: 'https://github.example/pr/1',
          number: 1,
          branch: 'release/1',
          commitSha: 'abc',
          filesCommitted: 1,
        }),
    },
    ignitionProjectPush: {
      gatewayUrl: 'https://gateway.example',
      apiToken: 'memory-only',
      projectName: 'line1',
      pusher: () =>
        record('pushIgnitionProject', {
          gatewayUrl: 'https://gateway.example',
          projectName: 'line1',
          statusCode: 200,
          byteLength: UPLOAD_BYTES.byteLength,
          verifiedReadback: false,
        }),
    },
    mediaUploadBytes: UPLOAD_BYTES,
  } satisfies DurableWriteTransports
  return { transports, dispatches: () => [...sent, ...calls, ...serviceCalls] }
}

/** Claims `kind` durably and hands it to `executeIntent` in `mode`, returning what it threw. */
async function dispatchInMode(kind: IntentKind, mode: StackEffectMode) {
  const { transports, dispatches } = makeTransports()
  const intent = MATRIX_INTENTS[kind]()
  let refusal: unknown
  const result = await runDurableEffect({
    store: createMemoryJournalStore({ durability: 'strict' }),
    scopeKey: `gc1-3:${mode}:${kind}`,
    attemptId: `att-${mode}-${kind}`,
    payload: { intent },
    terminal: 'release',
    dispatch: async (attempt) => {
      try {
        await executeIntent(attempt, { ...transports, expectedKind: kind, effectMode: mode })
        return { outcome: 'confirmed', output: 'sent' }
      } catch (error) {
        refusal = error
        return { outcome: 'rejected', dispatch: 'not-sent', error }
      }
    },
  })
  return { result, refusal, dispatches: dispatches() }
}

function makeRuntimeEnv(
  effectMode: StackEffectMode,
  options: {
    readonly printer?: LabelPrinterDriver
    readonly tagBridge?: StackTagBridge
  } = {},
) {
  const store = createMemoryJournalStore({ durability: 'strict' })
  const env: StackRuntimeEnv = {
    ownerId: `gc1-3-${effectMode}`,
    now: () => 1_700_000_000_000,
    locks: () => undefined,
    storage: () => undefined,
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
    journalStore: store,
    effectMode,
    ...(options.printer !== undefined ? { labelPrinter: options.printer } : {}),
    ...(options.tagBridge !== undefined ? { tagBridge: options.tagBridge } : {}),
  }
  return { env, store }
}

const MATRIX_SPEC: StackSpec = {
  version: 1,
  meta: {
    id: 'gc1-3-matrix',
    title: 'Effect Mode Matrix',
    targets: ['e1', 'ignition'],
  },
  initialCard: 'main',
  initialState: { note: 'hello' },
  tags: {
    startBelt: { label: 'Start belt', defaultPath: '[default]Line1/Start', mode: 'write' },
  },
  orchestrations: {
    releaseHold: {
      name: 'ORCH_RELEASE_HOLD',
      label: 'Release hold',
      mode: 'mutation',
      inputFormat: 'inputs',
    },
    postForm: {
      name: 'P4113_FORM',
      label: 'Post transfer',
      mode: 'mutation',
      inputFormat: 'inputs',
      formService: {
        formName: 'P4113_W4113A',
        version: 'ZJDE0001',
        formServiceAction: 'C',
        submitControlId: '12',
      },
    },
  },
  scripts: {
    mutScript: {
      label: 'Mutating script',
      mutates: true,
      code: 'let x = 1',
    },
  },
  cards: [
    {
      id: 'main',
      title: 'Main',
      blocks: [
        {
          kind: 'metrics',
          id: 'widget-metrics',
          items: [
            {
              id: 'widget-kpi',
              label: 'Widget KPI',
              rowsPath: 'rows',
              aggregate: 'count',
              widgetId: 'WGT_LIVE_ORCH',
            },
          ],
        },
      ],
    },
  ],
}

describe('GC-1.3 / R10.2: capability-layer effectMode enforcement', () => {
  describe.each(Object.keys(RESTRICTED_MODES) as RestrictedMode[])(
    'executeIntent in "%s" mode',
    (mode) => {
      it.each(INTENT_KINDS)('refuses a "%s" intent with zero transport calls', async (kind) => {
        const { result, refusal, dispatches } = await dispatchInMode(kind, mode)
        expect(result.outcome).toBe('rejected')
        if (result.outcome === 'rejected') {
          expect(result.dispatch).toBe('not-sent')
        }
        expect(refusal).toBeInstanceOf(JdeConfigurationError)
        expect(isJdeError(refusal) && refusal.domainCode).toBe('EFFECT_MODE_BLOCKED')
        expect(dispatches).toEqual([])
      })
    },
  )

  // Control: the same intent and transports do send in live mode, so the refusals above are real.
  it.each(INTENT_KINDS)('executeIntent sends a "%s" intent once in "live" mode', async (kind) => {
    const { refusal, dispatches } = await dispatchInMode(kind, 'live')
    expect(refusal).toBeUndefined()
    expect(dispatches).toHaveLength(1)
  })

  it.each(['simulation', 'demo'] as const)(
    'executeIntent rejects physical label print intents in "%s" mode with zero printer calls',
    async (mode) => {
      const store = createMemoryJournalStore({ durability: 'strict' })
      const printZpl = vi.fn(async () => ({ acknowledged: true }))
      const intent = compileLabelPrintIntent({ label: 'Pallet', zpl: '^XA^XZ', copies: 1 })
      const result = await runDurableEffect({
        store,
        scopeKey: `gc1-3:print:${mode}`,
        attemptId: `att-print-${mode}`,
        payload: { intent },
        terminal: 'release',
        dispatch: async (attempt) => {
          try {
            await executeIntent(attempt, {
              printer: { printZpl },
              expectedKind: 'print',
              effectMode: mode,
            })
            return { outcome: 'confirmed', output: 'unexpected' }
          } catch (error) {
            expect(error).toBeInstanceOf(JdeConfigurationError)
            return { outcome: 'rejected', dispatch: 'not-sent', error }
          }
        },
      })
      expect(result.outcome).toBe('rejected')
      expect(printZpl).not.toHaveBeenCalled()
    },
  )

  it.each(WRITE_BLOCKED_MODES)(
    'StackSession blocks every write effect, shell host effect, and /widget.ais hydration in "%s" mode with zero transport calls and zero journal claims',
    async (mode) => {
      const { client, calls, serviceCalls } = createFakeOrchestrationClient(
        () => ({ jde__status: 'SUCCESS' }),
        {
          serviceHandler: () => ({ jde__status: 'SUCCESS', value: 42 }),
          fileHandler: () => ({ jde__status: 'SUCCESS' }),
        },
      )
      const openApp = vi.fn(() => true)
      const runUbe = vi.fn(() => true)
      const openFastPath = vi.fn(() => true)
      const openMessageCenter = vi.fn(() => true)
      const sendE1Email = vi.fn(() => true)
      const sendE1MeetingInvite = vi.fn(() => true)
      const printZpl = vi.fn(async () => ({ acknowledged: true }))
      const writeTag = vi.fn(async () => ({ status: 'confirmed' as const, message: 'ok' }))

      const e1: EnterpriseOne = {
        client,
        user: { userId: 'OPERATOR', environment: 'JPD920' },
        openApp,
        runUbe,
        openFastPath,
        openMessageCenter,
        sendE1Email,
        sendE1MeetingInvite,
      }

      const { env, store } = makeRuntimeEnv(mode, {
        printer: { printZpl },
        tagBridge: {
          getSnapshot: () => ({ startBelt: { value: 0, quality: 'good', timestamp: 1 } }),
          subscribe: () => () => {},
          writeTag,
        },
      })

      const session = new StackSession(() => {}, env)
      session.sync(MATRIX_SPEC, e1)

      // Allow hydration microtasks to flush; /widget.ais must NOT be invoked.
      await Promise.resolve()
      await Promise.resolve()
      expect(serviceCalls.filter((c) => c.service === WIDGET_EXECUTE_SERVICE)).toEqual([])

      // 1. Orchestration mutation
      expect(
        await session.runActions([
          { type: 'callOrchestration', binding: 'releaseHold', inputs: {} },
        ]),
      ).toBe('halted')

      // 2. Form Service mutation
      expect(
        await session.runActions([{ type: 'callOrchestration', binding: 'postForm', inputs: {} }]),
      ).toBe('halted')

      // 3. Media Object text note + binary upload
      expect(await session.addNativeAttachmentNote('att', 'GT4311', ['1001'], 'Blocked note')).toBe(
        false,
      )
      expect(
        await session.uploadNativeAttachmentFile('att', 'GT4311', ['1001'], {
          fileName: 'pic.png',
          mimeType: 'image/png',
          bytes: new Uint8Array([1, 2, 3]),
        }),
      ).toBe(false)

      // 4. UBE submission
      expect(
        await session.runActions([
          { type: 'runUbe', reportName: 'R43500', reportVersion: 'ZJDE0001' },
        ]),
      ).toBe('halted')

      // 5. Physical ZPL label print
      expect(
        await session.runActions([
          { type: 'printLabel', format: 'zpl', label: 'Pallet', zplTemplate: '^XA^XZ' },
        ]),
      ).toBe('halted')

      // 6. Ignition PLC tag write
      expect(await session.runActions([{ type: 'writeTag', tag: 'startBelt', value: 1 }])).toBe(
        'halted',
      )

      // 7. Mutating script
      expect(await session.runActions([{ type: 'runScript', scriptId: 'mutScript' }])).toBe(
        'halted',
      )

      // 8. Shell host effects (openE1Ube, sendE1Email, sendE1MeetingInvite, openE1App, openFastPath, openMessageCenter)
      expect(
        await session.runActions([{ type: 'openE1Ube', ubeId: 'R43500', version: 'ZJDE0001' }]),
      ).toBe('halted')
      expect(
        await session.runActions([
          { type: 'sendE1Email', formTitle: 'Order 1001', parameterizedURL: 'https://e1.example' },
        ]),
      ).toBe('halted')
      expect(
        await session.runActions([
          {
            type: 'sendE1MeetingInvite',
            formTitle: 'Review',
            parameterizedURL: 'https://e1.example',
          },
        ]),
      ).toBe('halted')
      expect(
        await session.runActions([{ type: 'openE1App', appId: 'P4113', formId: 'W4113A' }]),
      ).toBe('halted')
      expect(await session.runActions([{ type: 'openFastPath', command: 'P4113' }])).toBe('halted')
      expect(await session.runActions([{ type: 'openMessageCenter' }])).toBe('halted')

      // Zero transport dispatches across every channel
      expect(calls).toEqual([])
      expect(serviceCalls).toEqual([])
      expect(printZpl).not.toHaveBeenCalled()
      expect(writeTag).not.toHaveBeenCalled()
      expect(openApp).not.toHaveBeenCalled()
      expect(runUbe).not.toHaveBeenCalled()
      expect(openFastPath).not.toHaveBeenCalled()
      expect(openMessageCenter).not.toHaveBeenCalled()
      expect(sendE1Email).not.toHaveBeenCalled()
      expect(sendE1MeetingInvite).not.toHaveBeenCalled()

      // Zero durable claims written
      expect(await store.list('')).toEqual([])

      if (mode === 'preview') {
        expect(session.snapshot.notice?.guidance).toMatch(/blocked \(simulated\)/i)
      }
      session.dispose()
    },
  )
})

describe('GC-1.4: default-deny read-only AIS service allowlist excludes /widget.ais', () => {
  it('refuses /widget.ais and unknown services in toReadOnlyClient and isReadOnlyAisServiceCall', async () => {
    const { client, serviceCalls } = createFakeOrchestrationClient(() => ({}), {
      serviceHandler: () => ({ ok: true }),
    })
    const ro = toReadOnlyClient(client)

    expect(isReadOnlyAisServiceCall(WIDGET_EXECUTE_SERVICE)).toBe(false)
    expect(isReadOnlyAisServiceCall('/custom/mutate.ais')).toBe(false)
    expect(isReadOnlyAisServiceCall(FORM_SERVICE, { formServiceAction: 'C' })).toBe(false)
    expect(isReadOnlyAisServiceCall(FORM_SERVICE, { formServiceAction: 'R' })).toBe(true)
    expect(isReadOnlyAisServiceCall(DATA_SERVICE, { dataServiceType: 'UPDATE' })).toBe(false)
    expect(isReadOnlyAisServiceCall(DATA_SERVICE, { dataServiceType: 'BROWSE' })).toBe(true)
    expect(isReadOnlyAisServiceCall(DISCOVER_SERVICE)).toBe(true)

    await expect(ro.callReadService(WIDGET_EXECUTE_SERVICE, { id: 'W1' })).rejects.toBeInstanceOf(
      JdeConfigurationError,
    )
    await expect(ro.callReadService('/custom/mutate.ais', {})).rejects.toBeInstanceOf(
      JdeConfigurationError,
    )
    expect(serviceCalls).toEqual([])
  })
})
