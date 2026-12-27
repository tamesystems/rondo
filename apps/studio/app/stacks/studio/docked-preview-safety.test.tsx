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
  type OrchestrationClient,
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
      new Set(['ORCH_SEARCH_ORDERS']),
    )
    // P0 #1: without host-verified read-only allowlist, an editable spec marking an unverified
    // orchestration as mode: 'query' MUST be blocked on a live host with zero underlying calls.
    const unverifiedPreview = createReadOnlyPreviewHost(
      { client, user: { userId: 'BAUSER', environment: 'JDV920' } },
      readSpec,
    )
    expect(
      await unverifiedPreview.client.invoke('ORCH_SEARCH_ORDERS', { inputs: [] }),
    ).toMatchObject({
      jde__status: 'ERROR',
      simulated: true,
      message: expect.stringMatching(/blocked \(simulated\)/i),
    })
    expect(calls).toHaveLength(0)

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

const SANDBOX_TEST_VERIFIED_READS: ReadonlySet<string> = new Set([
  'ORCH_LOAD_ORDERS',
  'ORCH_GENERIC_QUERY',
  'ORCH_REPEATING_QUERY',
  'ORCH_CARD_A',
  'ORCH_CARD_B',
  'ORCH_LOAD_A',
  'ORCH_LOAD_B',
  'ORCH_SEARCH_ORDERS',
])

function mountStudioCanvas(spec: StackSpec, enterpriseOne: EnterpriseOne) {
  expect(lintStackSpec(spec).filter((finding) => finding.severity === 'error')).toEqual([])
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const onChange = vi.fn()
  root.render(
    <VisualStudio
      spec={spec}
      enterpriseOne={enterpriseOne}
      verifiedReadOnlyOrchestrations={SANDBOX_TEST_VERIFIED_READS}
      onChange={onChange}
    />,
  )
  root.flush()
  return { container, root, onChange }
}

function getScenarioBar(container: ParentNode): HTMLElement {
  const bar = container.querySelector<HTMLElement>('[data-studio-scenario-bar="true"]')
  if (!bar) {
    throw new Error('Scenario bar not rendered')
  }
  return bar
}

function clickCardPill(container: ParentNode, title: string): void {
  const group = container.querySelector<HTMLElement>('[aria-label="Cards in this app"]')
  if (!group) {
    throw new Error('Card pills group not found')
  }
  const pill = [...group.querySelectorAll('button')].find((btn) =>
    (btn.textContent ?? '').includes(title),
  )
  if (!pill) {
    throw new Error(`Card pill "${title}" not found`)
  }
  pill.click()
}

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const SHARED_NAME_ORDERS_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'sandbox-shared-name', title: 'Shared Name Orders', targets: ['e1'] },
  initialCard: 'main',
  initialState: { orders: [] },
  orchestrations: {
    readOrders: {
      name: 'ORCH_ORDERS',
      label: 'Read orders',
      mode: 'query',
      inputFormat: 'inputs',
    },
    mutateOrders: {
      name: 'ORCH_ORDERS',
      label: 'Mutate orders',
      mode: 'mutation',
      inputFormat: 'inputs',
    },
  },
  cards: [
    {
      id: 'main',
      title: 'Main',
      onEnter: [
        { type: 'callOrchestration', binding: 'readOrders', inputs: {}, targetStateKey: 'orders' },
      ],
      blocks: [
        {
          kind: 'table',
          id: 'orders-table',
          title: 'Orders',
          rowsPath: 'orders',
          columns: [{ key: 'DOCO', label: 'Order' }],
        },
        {
          kind: 'actions',
          id: 'order-actions',
          buttons: [
            {
              id: 'run-read',
              label: 'Reload orders',
              actions: [
                {
                  type: 'callOrchestration',
                  binding: 'readOrders',
                  inputs: {},
                  targetStateKey: 'orders',
                },
              ],
            },
          ],
        },
      ],
    },
  ],
}

const AUTHORED_PAYLOADS_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'sandbox-authored-payloads', title: 'Authored Payloads', targets: ['e1'] },
  initialCard: 'main',
  initialState: {
    plant: '30',
    filterRows: [
      { item: 'ITEM-1', qty: 5 },
      { item: 'ITEM-2', qty: 2 },
    ],
  },
  derived: {
    filterBranch: { $template: 'BP-{{state.plant}}' },
  },
  orchestrations: {
    browseOrders: {
      name: 'F4201_BROWSE',
      label: 'Browse orders',
      mode: 'query',
      inputFormat: 'inputs',
      dataService: {
        targetName: 'F4201',
        targetType: 'table',
        queryConditions: [{ field: 'MCU', operator: 'EQUAL', valueInput: 'branchInput' }],
      },
    },
    genericLookup: {
      name: 'ORCH_GENERIC_QUERY',
      label: 'Generic lookup',
      mode: 'query',
      inputFormat: 'generic',
    },
    repeatingLookup: {
      name: 'ORCH_REPEATING_QUERY',
      label: 'Repeating lookup',
      mode: 'query',
      inputFormat: 'repeating',
      detailName: 'LineItems',
    },
  },
  cards: [
    {
      id: 'main',
      title: 'Main',
      onEnter: [
        {
          type: 'callOrchestration',
          binding: 'browseOrders',
          inputs: { branchInput: { $derived: 'filterBranch' } },
          targetStateKey: 'browseRows',
        },
        {
          type: 'callOrchestration',
          binding: 'genericLookup',
          inputs: { branch: { $derived: 'filterBranch' }, tag: 'LIVE' },
          targetStateKey: 'genericRows',
        },
        {
          type: 'callOrchestration',
          binding: 'repeatingLookup',
          inputs: { headerPlant: { $state: 'plant' } },
          repeatingRowsPath: 'filterRows',
          repeatingInputs: { LITM: { $item: 'item' }, UORG: { $item: 'qty' } },
          targetStateKey: 'repeatingRows',
        },
      ],
      blocks: [
        {
          kind: 'table',
          id: 'browse-table',
          title: 'Browse rows',
          rowsPath: 'browseRows',
          columns: [{ key: 'F4201_DOCO', label: 'Order' }],
        },
      ],
    },
  ],
}

const SINGLE_QUERY_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'sandbox-single-query', title: 'Single Query', targets: ['e1'] },
  initialCard: 'main',
  initialState: {},
  orchestrations: {
    loadOrders: {
      name: 'ORCH_LOAD_ORDERS',
      label: 'Load orders',
      mode: 'query',
      inputFormat: 'inputs',
      resultPath: 'rows',
    },
  },
  cards: [
    {
      id: 'main',
      title: 'Main',
      onEnter: [
        { type: 'callOrchestration', binding: 'loadOrders', inputs: {}, targetStateKey: 'orders' },
      ],
      blocks: [
        {
          kind: 'table',
          id: 'orders-table',
          title: 'Orders',
          rowsPath: 'orders',
          columns: [{ key: 'DOCO', label: 'Order' }],
        },
      ],
    },
  ],
}

const TWO_CARD_SANDBOX_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'sandbox-two-cards', title: 'Two Cards', targets: ['e1'] },
  initialCard: 'card-a',
  initialState: {},
  orchestrations: {
    loadA: {
      name: 'ORCH_LOAD_A',
      label: 'Load A',
      mode: 'query',
      inputFormat: 'inputs',
      resultPath: 'rows',
    },
    loadB: {
      name: 'ORCH_LOAD_B',
      label: 'Load B',
      mode: 'query',
      inputFormat: 'inputs',
      resultPath: 'rows',
    },
  },
  cards: [
    {
      id: 'card-a',
      title: 'Card A',
      onEnter: [
        { type: 'callOrchestration', binding: 'loadA', inputs: {}, targetStateKey: 'rowsA' },
      ],
      blocks: [
        {
          kind: 'table',
          id: 'table-a',
          title: 'Table A',
          rowsPath: 'rowsA',
          columns: [{ key: 'DOCO', label: 'Order A' }],
        },
      ],
    },
    {
      id: 'card-b',
      title: 'Card B',
      onEnter: [
        { type: 'callOrchestration', binding: 'loadB', inputs: {}, targetStateKey: 'rowsB' },
      ],
      blocks: [
        {
          kind: 'table',
          id: 'table-b',
          title: 'Table B',
          rowsPath: 'rowsB',
          columns: [{ key: 'DOCO', label: 'Order B' }],
        },
      ],
    },
  ],
}

describe('Sandbox live preview safety and scenario ownership', () => {
  it('AT1: blocks shared-name query/mutation orchestrations in Sandbox live identically to docked preview', async () => {
    const { client, calls } = createFakeOrchestrationClient(() => ({
      jde__status: 'SUCCESS',
      rows: [{ DOCO: '1001' }],
    }))
    const e1: EnterpriseOne = { client, user: { userId: 'BAUSER', environment: 'JDV920' } }
    const { container, root } = mountStudioCanvas(SHARED_NAME_ORDERS_SPEC, e1)

    findButton(getScenarioBar(container), 'Sandbox live').click()
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(
      calls,
      'sandbox must not call underlying client.invoke for shared mutation name',
    ).toEqual([])
    const errorBanner = container.querySelector<HTMLElement>('[data-studio-sandbox-error="true"]')
    expect(errorBanner).not.toBeNull()
    expect(errorBanner?.textContent).toMatch(/blocked \(simulated\)/i)
    expect(container.textContent).not.toContain('Previewing live JD Edwards data')

    // Docked preview enforces the exact same read-only host policy on the same spec.
    findButton(container, 'Live preview').click()
    root.flush()
    await flushMicrotasks()
    root.flush()
    const preview = container.querySelector<HTMLElement>('[data-studio-docked-preview="true"]')
    expect(preview).not.toBeNull()
    findButton(preview!, 'Reload orders').click()
    root.flush()
    await flushMicrotasks()
    root.flush()
    expect(calls).toEqual([])
    expectBlockedSimulatedLabel(preview!)

    root.dispose()
  })

  it('AT2: forwards evaluated Data Service queryConditions, generic, and repeating payloads via invokeQuery and fails cleanly without callAISService', async () => {
    const { client, calls, serviceCalls } = createFakeOrchestrationClient(
      () => ({ jde__status: 'SUCCESS', rows: [{ DOCO: '2001' }] }),
      {
        serviceHandler: () => ({
          fs_DATABROWSE_F4201: { data: { gridData: { rowset: [{ F4201_DOCO: '9001' }] } } },
        }),
      },
    )
    const { container, root } = mountStudioCanvas(AUTHORED_PAYLOADS_SPEC, {
      client,
      user: { userId: 'BAUSER', environment: 'JDV920' },
    })

    findButton(getScenarioBar(container), 'Sandbox live').click()
    root.flush()
    await flushMicrotasks()
    root.flush()

    const dsCall = serviceCalls.find((call) => call.service === DATA_SERVICE)
    expect(dsCall).toBeDefined()
    expect(dsCall?.payload).toMatchObject({
      targetName: 'F4201',
      dataServiceType: 'BROWSE',
      query: {
        condition: [
          {
            controlId: 'F4201.MCU',
            operator: 'EQUAL',
            value: [{ content: 'BP-30', specialValueId: 'LITERAL' }],
          },
        ],
      },
    })

    const genericCall = calls.find((call) => call.orchestration === 'ORCH_GENERIC_QUERY')
    expect(genericCall?.payload).toEqual({ branch: 'BP-30', tag: 'LIVE' })

    const repeatingCall = calls.find((call) => call.orchestration === 'ORCH_REPEATING_QUERY')
    expect(repeatingCall?.payload).toEqual({
      inputs: [{ name: 'headerPlant', value: '30' }],
      detailInputs: [
        {
          name: 'LineItems',
          repeatingInputs: [
            {
              inputs: [
                { name: 'LITM', value: 'ITEM-1' },
                { name: 'UORG', value: 5 },
              ],
            },
            {
              inputs: [
                { name: 'LITM', value: 'ITEM-2' },
                { name: 'UORG', value: 2 },
              ],
            },
          ],
        },
      ],
    })
    expect(container.textContent).toContain('9001')
    root.dispose()

    // Data Service binding on a client without callAISService must surface an error, never fall through to client.invoke.
    const dsOnlySpec: StackSpec = {
      ...AUTHORED_PAYLOADS_SPEC,
      meta: { id: 'sandbox-ds-no-service', title: 'DS No Service', targets: ['e1'] },
      cards: [
        {
          ...AUTHORED_PAYLOADS_SPEC.cards[0]!,
          onEnter: [AUTHORED_PAYLOADS_SPEC.cards[0]!.onEnter![0]!],
        },
      ],
    }
    const invokeSpy = vi.fn(() => Promise.resolve({ jde__status: 'SUCCESS' }))
    const clientWithoutService: OrchestrationClient = { invoke: invokeSpy }
    const noServiceMount = mountStudioCanvas(dsOnlySpec, {
      client: clientWithoutService,
      user: { userId: 'BAUSER', environment: 'JDV920' },
    })

    findButton(getScenarioBar(noServiceMount.container), 'Sandbox live').click()
    noServiceMount.root.flush()
    await flushMicrotasks()
    noServiceMount.root.flush()

    expect(invokeSpy).not.toHaveBeenCalled()
    expect(
      noServiceMount.container.querySelector('[data-studio-sandbox-error="true"]'),
    ).not.toBeNull()
    noServiceMount.root.dispose()
  })

  it('AT3: surfaces a sandbox error banner on thrown errors and JDE error replies rather than storing empty rows', async () => {
    const thrownClient: OrchestrationClient = {
      invoke: () => Promise.reject(new Error('AIS gateway offline')),
    }
    const thrownMount = mountStudioCanvas(SINGLE_QUERY_SPEC, {
      client: thrownClient,
      user: { userId: 'BAUSER', environment: 'JDV920' },
    })
    findButton(getScenarioBar(thrownMount.container), 'Sandbox live').click()
    thrownMount.root.flush()
    await flushMicrotasks()
    thrownMount.root.flush()
    const thrownBanner = thrownMount.container.querySelector<HTMLElement>(
      '[data-studio-sandbox-error="true"]',
    )
    expect(thrownBanner).not.toBeNull()
    expect(thrownBanner?.textContent).toMatch(/AIS gateway offline/i)
    expect(thrownMount.container.textContent).not.toContain('Previewing live JD Edwards data')
    thrownMount.root.dispose()

    const { client: errorClient } = createFakeOrchestrationClient(() => ({
      jde__status: 'ERROR',
      message: 'Invalid branch plant 999',
    }))
    const errorMount = mountStudioCanvas(SINGLE_QUERY_SPEC, {
      client: errorClient,
      user: { userId: 'BAUSER', environment: 'JDV920' },
    })
    findButton(getScenarioBar(errorMount.container), 'Sandbox live').click()
    errorMount.root.flush()
    await flushMicrotasks()
    errorMount.root.flush()
    const errorBanner = errorMount.container.querySelector<HTMLElement>(
      '[data-studio-sandbox-error="true"]',
    )
    expect(errorBanner).not.toBeNull()
    expect(errorBanner?.textContent).toContain('Invalid branch plant 999')
    expect(errorMount.container.textContent).not.toContain('Previewing live JD Edwards data')
    errorMount.root.dispose()

    // Control: a confirmed zero-row query shows live preview banner and no sandbox error banner.
    const { client: emptySuccessClient } = createFakeOrchestrationClient(() => ({
      jde__status: 'SUCCESS',
      rows: [],
    }))
    const successMount = mountStudioCanvas(SINGLE_QUERY_SPEC, {
      client: emptySuccessClient,
      user: { userId: 'BAUSER', environment: 'JDV920' },
    })
    findButton(getScenarioBar(successMount.container), 'Sandbox live').click()
    successMount.root.flush()
    await flushMicrotasks()
    successMount.root.flush()
    expect(successMount.container.querySelector('[data-studio-sandbox-error="true"]')).toBeNull()
    expect(successMount.container.textContent).toContain('Previewing live JD Edwards data')
    successMount.root.dispose()
  })

  it('AT4: derives Loading… from active revision and card, clearing immediately on card switch or edit and ignoring late replies', async () => {
    const deferredA = createDeferred<unknown>()
    const deferredB = createDeferred<unknown>()
    const client: OrchestrationClient = {
      invoke: (orch) => (orch === 'ORCH_LOAD_A' ? deferredA.promise : deferredB.promise),
    }
    const e1: EnterpriseOne = { client, user: { userId: 'BAUSER', environment: 'JDV920' } }
    const { container, root } = mountStudioCanvas(TWO_CARD_SANDBOX_SPEC, e1)

    findButton(getScenarioBar(container), 'Sandbox live').click()
    root.flush()
    expect(getScenarioBar(container).textContent).toContain('Loading…')

    // Switching to Card B immediately clears Loading…
    clickCardPill(container, 'Card B')
    root.flush()
    expect(getScenarioBar(container).textContent).not.toContain('Loading…')

    // Start a newer sandbox fetch on Card B before Card A resolves.
    findButton(getScenarioBar(container), 'Sample').click()
    root.flush()
    findButton(getScenarioBar(container), 'Sandbox live').click()
    root.flush()
    expect(getScenarioBar(container).textContent).toContain('Loading…')

    // Card A's late reply arrives: must not overwrite previewState or clear Card B's Loading…
    deferredA.resolve({ jde__status: 'SUCCESS', rows: [{ DOCO: 'STALE-A' }] })
    await flushMicrotasks()
    root.flush()
    expect(getScenarioBar(container).textContent).toContain('Loading…')
    expect(container.textContent).not.toContain('STALE-A')

    // Card B resolves cleanly.
    deferredB.resolve({ jde__status: 'SUCCESS', rows: [{ DOCO: 'FRESH-B' }] })
    await flushMicrotasks()
    root.flush()
    expect(getScenarioBar(container).textContent).not.toContain('Loading…')
    expect(container.textContent).toContain('FRESH-B')
    root.dispose()

    // Editing the stack while a sandbox request is in flight immediately clears Loading… and discards the late reply.
    const deferredEdit = createDeferred<unknown>()
    const editClient: OrchestrationClient = { invoke: () => deferredEdit.promise }
    const editE1: EnterpriseOne = {
      client: editClient,
      user: { userId: 'BAUSER', environment: 'JDV920' },
    }
    const editMount = mountStudioCanvas(SINGLE_QUERY_SPEC, editE1)
    findButton(getScenarioBar(editMount.container), 'Sandbox live').click()
    editMount.root.flush()
    expect(getScenarioBar(editMount.container).textContent).toContain('Loading…')

    const editedSpec: StackSpec = {
      ...SINGLE_QUERY_SPEC,
      meta: { ...SINGLE_QUERY_SPEC.meta, title: 'Single Query Edited' },
    }
    editMount.root.render(
      <VisualStudio spec={editedSpec} enterpriseOne={editE1} onChange={editMount.onChange} />,
    )
    editMount.root.flush()
    expect(getScenarioBar(editMount.container).textContent).not.toContain('Loading…')

    deferredEdit.resolve({ jde__status: 'SUCCESS', rows: [{ DOCO: 'STALE-REV' }] })
    await flushMicrotasks()
    editMount.root.flush()
    expect(editMount.container.textContent).not.toContain('STALE-REV')
    expect(editMount.container.textContent).not.toContain('Previewing live JD Edwards data')
    editMount.root.dispose()
  })

  it('AT5: transitions scenario back to sample on Reset to sample data and clears sandbox state when switching to empty, error, or unconfirmed', async () => {
    const { client: liveClient } = createFakeOrchestrationClient(() => ({
      jde__status: 'SUCCESS',
      rows: [{ DOCO: 'LIVE-100' }],
    }))
    const liveMount = mountStudioCanvas(SINGLE_QUERY_SPEC, {
      client: liveClient,
      user: { userId: 'BAUSER', environment: 'JDV920' },
    })

    // Loaded live data -> Reset to sample data transitions previewScenario back to 'sample'.
    findButton(getScenarioBar(liveMount.container), 'Sandbox live').click()
    liveMount.root.flush()
    await flushMicrotasks()
    liveMount.root.flush()
    expect(liveMount.container.textContent).toContain('Previewing live JD Edwards data')
    expect(
      findButton(getScenarioBar(liveMount.container), 'Sandbox live').getAttribute('aria-pressed'),
    ).toBe('true')

    findButton(liveMount.container, 'Reset to sample data').click()
    liveMount.root.flush()
    expect(
      findButton(getScenarioBar(liveMount.container), 'Sample').getAttribute('aria-pressed'),
    ).toBe('true')
    expect(liveMount.container.textContent).not.toContain('Previewing live JD Edwards data')
    expect(liveMount.container.querySelector('[data-studio-sandbox-error="true"]')).toBeNull()

    // Switching from Sandbox live to Empty, Error, or Unconfirmed clears sandbox-owned state so the live banner never lingers.
    for (const label of ['Empty', 'Error', 'Unconfirmed'] as const) {
      findButton(getScenarioBar(liveMount.container), 'Sandbox live').click()
      liveMount.root.flush()
      await flushMicrotasks()
      liveMount.root.flush()
      expect(liveMount.container.textContent).toContain('Previewing live JD Edwards data')

      findButton(getScenarioBar(liveMount.container), label).click()
      liveMount.root.flush()
      expect(liveMount.container.textContent, `after switching to ${label}`).not.toContain(
        'Previewing live JD Edwards data',
      )
      expect(
        liveMount.container.querySelector('[data-studio-sandbox-error="true"]'),
        `error banner after switching to ${label}`,
      ).toBeNull()
    }
    liveMount.root.dispose()

    // In-flight sandbox fetch -> Reset to sample data cancels loading and discards the late reply.
    const deferredReset = createDeferred<unknown>()
    const pendingMount = mountStudioCanvas(SINGLE_QUERY_SPEC, {
      client: { invoke: () => deferredReset.promise },
      user: { userId: 'BAUSER', environment: 'JDV920' },
    })
    findButton(getScenarioBar(pendingMount.container), 'Sandbox live').click()
    pendingMount.root.flush()
    expect(getScenarioBar(pendingMount.container).textContent).toContain('Loading…')

    findButton(pendingMount.container, 'Reset to sample data').click()
    pendingMount.root.flush()
    expect(
      findButton(getScenarioBar(pendingMount.container), 'Sample').getAttribute('aria-pressed'),
    ).toBe('true')
    expect(getScenarioBar(pendingMount.container).textContent).not.toContain('Loading…')

    deferredReset.resolve({ jde__status: 'SUCCESS', rows: [{ DOCO: 'DISCARDED-RESET' }] })
    await flushMicrotasks()
    pendingMount.root.flush()
    expect(pendingMount.container.textContent).not.toContain('DISCARDED-RESET')
    expect(pendingMount.container.textContent).not.toContain('Previewing live JD Edwards data')
    pendingMount.root.dispose()

    // Error state -> Reset to sample data and switching to Empty both clear previewScenarioError.
    const { client: failClient } = createFakeOrchestrationClient(() => ({
      jde__status: 'ERROR',
      message: 'Sandbox failure',
    }))
    const failMount = mountStudioCanvas(SINGLE_QUERY_SPEC, {
      client: failClient,
      user: { userId: 'BAUSER', environment: 'JDV920' },
    })
    findButton(getScenarioBar(failMount.container), 'Sandbox live').click()
    failMount.root.flush()
    await flushMicrotasks()
    failMount.root.flush()
    expect(failMount.container.querySelector('[data-studio-sandbox-error="true"]')).not.toBeNull()

    findButton(failMount.container, 'Reset to sample data').click()
    failMount.root.flush()
    expect(
      findButton(getScenarioBar(failMount.container), 'Sample').getAttribute('aria-pressed'),
    ).toBe('true')
    expect(failMount.container.querySelector('[data-studio-sandbox-error="true"]')).toBeNull()

    findButton(getScenarioBar(failMount.container), 'Sandbox live').click()
    failMount.root.flush()
    await flushMicrotasks()
    failMount.root.flush()
    expect(failMount.container.querySelector('[data-studio-sandbox-error="true"]')).not.toBeNull()

    findButton(getScenarioBar(failMount.container), 'Empty').click()
    failMount.root.flush()
    expect(failMount.container.querySelector('[data-studio-sandbox-error="true"]')).toBeNull()
    failMount.root.dispose()
  })
})
