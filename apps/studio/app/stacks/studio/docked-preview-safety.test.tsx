// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  addMediaObjectText,
  callAisFormService,
  DATA_SERVICE,
  FORM_SERVICE,
  MEDIA_OBJECT_ADDTEXT_SERVICE,
  MEDIA_OBJECT_LIST_SERVICE,
  REPORT_EXECUTE_SERVICE,
  submitUbeReport,
  uploadMediaObjectFile,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { lintStackSpec, type DurableWriteIntent, type StackSpec } from '@tamesystems/rondo-stacks'

import { createReadOnlyPreviewHost, VisualStudio } from './VisualStudio.tsx'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
// oxlint-disable-next-line typescript/unbound-method -- re-bound below with .call(this)
const insertRule = CSSStyleSheet.prototype.insertRule
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return insertRule.call(this, rule, index)
  } catch {
    return 0
  }
}

// The docked preview uses the browser runtime env, which needs IndexedDB for strict durable writes.
let restoreIndexedDb: (() => void) | undefined

function installFakeIndexedDb(): () => void {
  const records = new Map<string, unknown>()
  const stores = new Map<string, Map<string, unknown>>()
  const makeRequest = (result: unknown) => ({
    result,
    onsuccess: null as ((event: unknown) => void) | null,
    onerror: null as ((event: unknown) => void) | null,
  })
  const makeObjectStore = (
    backing: Map<string, unknown>,
    tx: { oncomplete: ((e: unknown) => void) | null },
  ) => ({
    get(key: string) {
      const req = makeRequest(backing.get(key))
      queueMicrotask(() => {
        req.onsuccess?.({})
        queueMicrotask(() => tx.oncomplete?.({}))
      })
      return req
    },
    put(value: unknown, key?: string) {
      if (typeof key === 'string') {
        backing.set(key, value)
      }
      const req = makeRequest(key)
      queueMicrotask(() => {
        req.onsuccess?.({})
        queueMicrotask(() => tx.oncomplete?.({}))
      })
      return req
    },
    delete(key: string) {
      backing.delete(key)
      const req = makeRequest(undefined)
      queueMicrotask(() => {
        req.onsuccess?.({})
        queueMicrotask(() => tx.oncomplete?.({}))
      })
      return req
    },
    getAllKeys() {
      const req = makeRequest(Array.from(backing.keys()))
      queueMicrotask(() => {
        req.onsuccess?.({})
        queueMicrotask(() => tx.oncomplete?.({}))
      })
      return req
    },
  })
  const db = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore(name: string) {
      if (!stores.has(name)) {
        stores.set(name, records)
      }
      return makeObjectStore(records, { oncomplete: null })
    },
    transaction(
      storeNames: string | readonly string[],
      _mode?: IDBTransactionMode,
      options?: IDBTransactionOptions,
    ) {
      const target = Array.isArray(storeNames) ? storeNames[0] : storeNames
      const backing = stores.get(target) ?? records
      const tx = {
        durability: options?.durability ?? 'default',
        oncomplete: null as ((e: unknown) => void) | null,
        onerror: null as ((e: unknown) => void) | null,
        onabort: null as ((e: unknown) => void) | null,
        objectStore: () => makeObjectStore(backing, tx),
      }
      return tx
    },
    close() {},
  }
  const fakeFactory = {
    open() {
      const req = {
        result: db,
        onupgradeneeded: null as ((event: unknown) => void) | null,
        onsuccess: null as ((event: unknown) => void) | null,
        onerror: null as ((event: unknown) => void) | null,
      }
      queueMicrotask(() => {
        if (!stores.has('journal_records')) {
          req.onupgradeneeded?.({})
        }
        req.onsuccess?.({})
      })
      return req
    },
  }
  const prevIdb = (globalThis as Record<string, unknown>)['indexedDB']
  const prevLocksDesc = Object.getOwnPropertyDescriptor(navigator, 'locks')
  ;(globalThis as Record<string, unknown>)['indexedDB'] = fakeFactory
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      async request<T>(
        _name: string,
        _options: unknown,
        callback: (lock: unknown) => Promise<T> | T,
      ): Promise<T> {
        return callback({})
      },
    },
  })
  return () => {
    if (prevIdb === undefined) {
      delete (globalThis as Record<string, unknown>)['indexedDB']
    } else {
      ;(globalThis as Record<string, unknown>)['indexedDB'] = prevIdb
    }
    if (prevLocksDesc === undefined) {
      delete (navigator as unknown as Record<string, unknown>)['locks']
    } else {
      Object.defineProperty(navigator, 'locks', prevLocksDesc)
    }
  }
}

beforeEach(() => {
  restoreIndexedDb = installFakeIndexedDb()
})

afterEach(() => {
  restoreIndexedDb?.()
  restoreIndexedDb = undefined
  document.body.innerHTML = ''
  sessionStorage.clear()
})

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function findButton(container: ParentNode, label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === label,
  )
  if (!button) {
    throw new Error(`Button "${label}" not found`)
  }
  return button
}

const PREVIEW_WRITE_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'docked-preview-writes', title: 'Docked Preview Writes', targets: ['e1'] },
  initialCard: 'main',
  initialState: { note: '', key: '1001' },
  orchestrations: {
    loadAttachments: {
      name: 'ORCH_LIST_ATTACHMENTS',
      label: 'Load attachments',
      mode: 'query',
      inputFormat: 'inputs',
    },
    submitTransfer: {
      name: 'P4113_DIRECT',
      label: 'Submit transfer',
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
  cards: [
    {
      id: 'main',
      title: 'Main',
      blocks: [
        {
          kind: 'actions',
          id: 'write-actions',
          buttons: [
            {
              id: 'post-transfer',
              label: 'Post transfer',
              actions: [{ type: 'callOrchestration', binding: 'submitTransfer', inputs: {} }],
            },
            {
              id: 'run-report',
              label: 'Run report',
              actions: [{ type: 'runUbe', reportName: 'R43500', reportVersion: 'ZJDE0001' }],
            },
          ],
        },
        {
          kind: 'attachments',
          id: 'attachments',
          title: 'Attachments',
          binding: 'loadAttachments',
          inputs: {},
          mediaObject: { structure: 'GT4311', keyInputs: ['1001'] },
        },
      ],
    },
  ],
}

const MUTATION_ORCHESTRATION_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'docked-preview-mutation', title: 'Docked Preview Mutation', targets: ['e1'] },
  initialCard: 'main',
  initialState: {},
  orchestrations: {
    releaseHold: {
      name: 'ORCH_RELEASE_HOLD',
      label: 'Release hold',
      mode: 'mutation',
      inputFormat: 'inputs',
    },
  },
  cards: [
    {
      id: 'main',
      title: 'Main',
      blocks: [
        {
          kind: 'actions',
          id: 'hold-actions',
          buttons: [
            {
              id: 'release',
              label: 'Release hold',
              actions: [{ type: 'callOrchestration', binding: 'releaseHold', inputs: {} }],
            },
          ],
        },
      ],
    },
  ],
}

function expectBlockedSimulatedLabel(preview: HTMLElement): void {
  const text = preview.textContent ?? ''
  expect(text).toMatch(/blocked \(simulated\)/i)
  expect(text).not.toMatch(/succeeded/i)
  expect(text).not.toContain('Succeeded')
}

function mountStudio(spec: StackSpec, enterpriseOne: EnterpriseOne) {
  expect(lintStackSpec(spec).filter((finding) => finding.severity === 'error')).toEqual([])
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(<VisualStudio spec={spec} enterpriseOne={enterpriseOne} onChange={vi.fn()} />)
  root.flush()
  findButton(container, 'Live preview').click()
  root.flush()
  const preview = container.querySelector<HTMLElement>('[data-studio-docked-preview="true"]')
  if (!preview) {
    throw new Error('Docked preview pane not rendered')
  }
  return { container, root, preview }
}

describe('Docked preview (M5: previewing causes no effects)', () => {
  it('blocks Form Service writes, Media Object note writes and UBE submits before reaching live JDE', async () => {
    const { client, calls, serviceCalls } = createFakeOrchestrationClient(
      () => ({ jde__status: 'SUCCESS' }),
      {
        serviceHandler: (service) => {
          if (service === FORM_SERVICE) {
            return { fs_P4113_W4113A: { title: 'Transfers', data: {}, errors: [] } }
          }
          if (service === MEDIA_OBJECT_ADDTEXT_SERVICE) {
            return { addTextStatus: 'Success', sequence: 4 }
          }
          if (service === REPORT_EXECUTE_SERVICE) {
            return { jde__status: 'SUCCESS', jobNumber: '77001', executionServer: 'ENT01' }
          }
          return {}
        },
        fileHandler: () => ({ jde__status: 'SUCCESS' }),
      },
    )
    const { root, preview } = mountStudio(PREVIEW_WRITE_SPEC, {
      client,
      user: { userId: 'BAUSER', environment: 'JDV920' },
    })

    findButton(preview, 'Post transfer').click()
    root.flush()
    await flushMicrotasks()
    root.flush()
    expectBlockedSimulatedLabel(preview)

    findButton(preview, 'Add note').click()
    root.flush()
    const note = preview.querySelector<HTMLTextAreaElement>('#attach-note-attachments')
    if (!note) {
      throw new Error('Attachment note textarea not found')
    }
    note.value = 'Live note from preview'
    note.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()
    findButton(preview, 'Save note').click()
    root.flush()
    await flushMicrotasks()
    root.flush()
    expectBlockedSimulatedLabel(preview)

    findButton(preview, 'Run report').click()
    root.flush()
    await flushMicrotasks()
    root.flush()
    expectBlockedSimulatedLabel(preview)

    const writeOrchestrationCalls = calls.filter(
      (call) => call.orchestration !== 'ORCH_LIST_ATTACHMENTS',
    )
    const writeServiceCalls = serviceCalls.filter(
      (call) =>
        call.service === FORM_SERVICE ||
        call.service === MEDIA_OBJECT_ADDTEXT_SERVICE ||
        call.service === REPORT_EXECUTE_SERVICE,
    )
    expect(writeOrchestrationCalls, 'preview dispatched orchestration writes').toEqual([])
    expect(writeServiceCalls, 'preview dispatched AIS service writes').toEqual([])
    expect(serviceCalls.filter((call) => call.service === '/file/upload.ais')).toEqual([])

    root.dispose()
  })

  it('labels blocked preview writes as blocked (simulated) instead of success', async () => {
    const { client } = createFakeOrchestrationClient(() => ({
      jde__status: 'SUCCESS',
      jde__simpleMessage: 'Hold released.',
    }))
    const { root, preview } = mountStudio(MUTATION_ORCHESTRATION_SPEC, {
      client,
      user: { userId: 'BAUSER', environment: 'JDV920' },
    })

    findButton(preview, 'Release hold').click()
    root.flush()
    await flushMicrotasks()
    root.flush()

    expectBlockedSimulatedLabel(preview)

    root.dispose()
  })

  it('blocks every DurableWriteIntent transport kind and keeps read-only calls working', async () => {
    const { client, calls, serviceCalls } = createFakeOrchestrationClient(
      () => ({ jde__status: 'SUCCESS' }),
      {
        serviceHandler: (service) => {
          if (service === FORM_SERVICE) {
            return { fs_P4101_W4101E: { title: 'Items', data: {}, errors: [] } }
          }
          return { jde__status: 'SUCCESS', mediaObjects: [] }
        },
      },
    )
    const readSpec: StackSpec = {
      version: 1,
      meta: { id: 'docked-preview-read-allowlist', title: 'Preview Read Allowlist' },
      initialCard: 'main',
      initialState: {},
      orchestrations: {
        searchOrders: {
          name: 'ORCH_SEARCH_ORDERS',
          label: 'Search orders',
          mode: 'query',
          inputFormat: 'inputs',
        },
        releaseHold: {
          name: 'ORCH_RELEASE_HOLD',
          label: 'Release hold',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      cards: [{ id: 'main', title: 'Main', blocks: [] }],
    }
    const preview = createReadOnlyPreviewHost(
      { client, user: { userId: 'BAUSER', environment: 'JDV920' } },
      readSpec,
    )

    const intentKinds: readonly DurableWriteIntent['kind'][] = [
      'orchestration',
      'formService',
      'moText',
      'moUpload',
      'ube',
      'print',
    ]
    const writeAttempts: readonly {
      readonly kind: Exclude<DurableWriteIntent['kind'], 'print'>
      readonly run: () => Promise<unknown>
    }[] = [
      { kind: 'orchestration', run: () => preview.client.invoke('ORCH_RELEASE_HOLD', {}) },
      { kind: 'orchestration', run: () => preview.client.invoke('ORCH_UNDECLARED_WRITE', {}) },
      {
        kind: 'formService',
        run: () =>
          callAisFormService(preview.client, {
            formName: 'P4113_W4113A',
            formServiceAction: 'C',
          }).then((result) => result.raw),
      },
      {
        kind: 'formService',
        run: () =>
          callAisFormService(preview.client, {
            formName: 'P4113_W4113A',
            formServiceAction: 'U',
          }).then((result) => result.raw),
      },
      {
        kind: 'formService',
        run: () =>
          callAisFormService(preview.client, {
            formName: 'P4113_W4113A',
            formServiceAction: 'D',
          }).then((result) => result.raw),
      },
      {
        kind: 'moText',
        run: () => addMediaObjectText(preview.client, 'GT4311', ['1001'], 'Note'),
      },
      {
        kind: 'moUpload',
        run: () =>
          uploadMediaObjectFile(preview.client, {
            moStructure: 'GT4311',
            moKey: ['1001'],
            fileName: 'photo.png',
            mimeType: 'image/png',
            bytes: new Uint8Array([137, 80, 78, 71]),
          }).then((result) => result.raw),
      },
      {
        kind: 'ube',
        run: () =>
          submitUbeReport(preview.client, {
            reportName: 'R43500',
            reportVersion: 'ZJDE0001',
          }).then((result) => result.raw),
      },
    ]
    const blockedKinds = new Set<DurableWriteIntent['kind']>(
      writeAttempts.map((attempt) => attempt.kind),
    )
    for (const attempt of writeAttempts) {
      const reply = await attempt.run()
      expect(reply, `${attempt.kind} should be blocked`).toMatchObject({
        jde__status: 'ERROR',
        simulated: true,
        message: expect.stringMatching(/blocked \(simulated\)/i),
      })
    }
    // Print dispatches through a label printer, never the AIS client; the docked preview supplies no
    // label printer, so only the side-effect-free ZPL preview path can render.
    const printSpec: StackSpec = {
      version: 1,
      meta: { id: 'docked-preview-print', title: 'Docked Preview Print', targets: ['e1'] },
      initialCard: 'main',
      initialState: {},
      orchestrations: {},
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'actions',
              id: 'print-actions',
              buttons: [
                {
                  id: 'print-label',
                  label: 'Print label',
                  actions: [
                    {
                      type: 'printLabel',
                      label: 'Carton',
                      format: 'zpl',
                      zplTemplate: '^XA^FD{{user.userId}}^FS^XZ',
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }
    const { root: printRoot, preview: printPreview } = mountStudio(printSpec, {
      client,
      user: { userId: 'BAUSER', environment: 'JDV920' },
    })
    findButton(printPreview, 'Print label').click()
    printRoot.flush()
    await flushMicrotasks()
    printRoot.flush()
    expect(printPreview.textContent).toContain('Previewed ZPL label')
    expect(printPreview.textContent).not.toContain('Printed "Carton"')
    printRoot.dispose()

    expect(calls, 'blocked write intents reached the fake transport').toEqual([])
    expect(serviceCalls, 'blocked write intents reached the fake transport').toEqual([])
    expect(blockedKinds.size).toBe(intentKinds.length - 1)
    expect(
      intentKinds.filter((kind) => kind !== 'print').every((kind) => blockedKinds.has(kind)),
    ).toBe(true)
    expect(preview.openApp).toBeUndefined()
    expect(preview.runUbe).toBeUndefined()
    expect(preview.openPage).toBeUndefined()
    expect(preview.openFastPath).toBeUndefined()
    expect(preview.openMessageCenter).toBeUndefined()
    expect(preview.sendE1Email).toBeUndefined()
    expect(preview.sendE1MeetingInvite).toBeUndefined()
    expect(preview.syncRecentReports).toBeUndefined()

    // Negative control: explicitly read-only query, Form Service R and data browse still reach JDE.
    await preview.client.invoke('ORCH_SEARCH_ORDERS', { inputs: [] })
    await callAisFormService(preview.client, {
      formName: 'P4101_W4101E',
      formServiceAction: 'R',
    })
    await preview.client.callAISService?.(
      DATA_SERVICE,
      {
        targetName: 'F4201',
        targetType: 'table',
        dataServiceType: 'BROWSE',
        outputType: 'GRID_DATA',
      },
      { version: 'v2' },
    )
    await preview.client.callAISService?.(MEDIA_OBJECT_LIST_SERVICE, {
      moStructure: 'GT4311',
      moKey: ['1001'],
    })
    expect(calls.map((call) => call.orchestration)).toEqual(['ORCH_SEARCH_ORDERS'])
    expect(serviceCalls.map((call) => call.service)).toEqual([
      FORM_SERVICE,
      DATA_SERVICE,
      MEDIA_OBJECT_LIST_SERVICE,
    ])

    // Explicit mutation mode on a query target is blocked too.
    expect(
      await preview.client.invoke('ORCH_SEARCH_ORDERS', {}, { mode: 'mutation' }),
    ).toMatchObject({
      jde__status: 'ERROR',
      message: expect.stringMatching(/blocked \(simulated\)/i),
    })
    expect(calls).toHaveLength(1)
  })
})
