import { runDurableEffect } from '@tamesystems/durable-effects'
import { createMemoryJournalStore } from '@tamesystems/durable-effects/testing'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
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
  compileLabelPrintIntent,
  compileMediaObjectTextIntent,
  compileMediaObjectUploadIntent,
  compileOrchestrationWriteIntent,
  compileTagWriteIntent,
  compileUbeSubmitIntent,
  executeIntent,
  type DurableWriteIntent,
} from './durable-write-capability.ts'
import type { StackTagBridge } from './ignition-tags.ts'
import type { LabelPrinterDriver } from './label-print.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'
import { isReadOnlyAisServiceCall, toReadOnlyClient } from './transport-ports.ts'

const WRITE_BLOCKED_MODES: readonly StackEffectMode[] = ['preview', 'design', 'read-only']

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
  it.each(WRITE_BLOCKED_MODES)(
    'executeIntent rejects every durable write intent kind in "%s" mode with zero transport calls',
    async (mode) => {
      const store = createMemoryJournalStore({ durability: 'strict' })
      const { client, calls, serviceCalls } = createFakeOrchestrationClient(() => ({
        jde__status: 'SUCCESS',
      }))
      const printZpl = vi.fn(async () => ({ acknowledged: true }))
      const writeTag = vi.fn(async () => ({ status: 'confirmed' as const, message: 'ok' }))
      const uploadBytes = new Uint8Array([1, 2, 3, 4])

      const intents: readonly DurableWriteIntent[] = [
        compileOrchestrationWriteIntent('ORCH_RELEASE_HOLD', { inputs: [] }),
        compileFormServiceWriteIntent('P4113_FORM', {
          formName: 'P4113_W4113A',
          formServiceAction: 'C',
        }),
        compileMediaObjectTextIntent({
          moStructure: 'GT4311',
          moKey: ['1001'],
          inputText: 'hello',
        }),
        compileMediaObjectUploadIntent({
          moStructure: 'GT4311',
          moKey: ['1001'],
          fileName: 'photo.png',
          mimeType: 'image/png',
          bytes: uploadBytes,
        }),
        compileUbeSubmitIntent({ reportName: 'R43500', reportVersion: 'ZJDE0001' }),
        compileLabelPrintIntent({ label: 'Pallet', zpl: '^XA^XZ', copies: 1 }),
        compileTagWriteIntent({ tagKey: 'startBelt', tagPath: '[default]Line1/Start', value: 1 }),
      ]

      for (const [idx, intent] of intents.entries()) {
        const result = await runDurableEffect({
          store,
          scopeKey: `gc1-3:${mode}:${intent.kind}:${idx}`,
          attemptId: `att-${idx}`,
          payload: { intent },
          terminal: 'release',
          dispatch: async (attempt) => {
            try {
              await executeIntent(attempt, {
                client,
                printer: { printZpl },
                tagBridge: {
                  getSnapshot: () => ({}),
                  subscribe: () => () => {},
                  writeTag,
                },
                mediaUploadBytes: uploadBytes,
                expectedKind: intent.kind,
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
        if (result.outcome === 'rejected') {
          expect(result.dispatch).toBe('not-sent')
        }
      }

      expect(calls).toEqual([])
      expect(serviceCalls).toEqual([])
      expect(printZpl).not.toHaveBeenCalled()
      expect(writeTag).not.toHaveBeenCalled()
    },
  )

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
