// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import { ADDRESS_BOOK_STACK } from '@tamesystems/rondo-stacks'

import { resolveConfirmedStudioDebugSession, StacksWorkbenchApp } from './App.tsx'
import { createOfflineEnterpriseOne } from './dev-mock.ts'
import { DRAFT_STORAGE_KEY } from './draft-storage.ts'

// happy-dom lacks `indexedDB`; install a minimal in-memory IndexedDB shim so browser tests
// exercise the real strict `createBrowserJournalStore()` durability path.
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

let restoreIndexedDb: (() => void) | undefined

beforeEach(() => {
  restoreIndexedDb = installFakeIndexedDb()
})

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

afterEach(() => {
  restoreIndexedDb?.()
  restoreIndexedDb = undefined
  document.body.innerHTML = ''
  localStorage.clear()
})

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function clickButton(container: HTMLElement, label: string): void {
  const button = [...container.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === label,
  )
  if (!button) {
    throw new Error(`Button "${label}" not found`)
  }
  button.click()
}

describe('StacksWorkbenchApp', () => {
  it('runs a Stack and creates a new starter Stack manually even without /discover.ais', async () => {
    const { client, calls } = createFakeOrchestrationClient(() => ({
      jde__status: 'SUCCESS',
      jde__simpleMessage: 'Manual orchestration completed.',
    }))
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StacksWorkbenchApp
        enterpriseOne={{ client, user: { userId: 'BAUSER', environment: 'JDV920' } }}
      />,
    )
    root.flush()

    clickButton(container, '+ New')
    root.flush()
    clickButton(container, 'From JDE Data / Orchestration')
    root.flush()
    expect(container.textContent).toContain('AIS discovery is not exposed in this environment')

    const nameInput = container.querySelector<HTMLInputElement>('#manual-orch-name')!
    nameInput.value = 'ORCH_CUSTOM_CHECK'
    nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()

    clickButton(container, 'Build starter Stack')
    root.flush()

    expect(container.textContent).toContain('ORCH CUSTOM CHECK')
    clickButton(container, 'Send ORCH CUSTOM CHECK')
    root.flush()
    clickButton(container, 'Run ORCH CUSTOM CHECK')
    await flushMicrotasks()
    root.flush()

    expect(calls.some((call) => call.orchestration === 'ORCH_CUSTOM_CHECK')).toBe(true)
    expect(container.textContent).toContain('Manual orchestration completed.')
    root.dispose()
  })

  it('discovers orchestrations via /discover.ais when the host supports it', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StacksWorkbenchApp enterpriseOne={createOfflineEnterpriseOne('BAUSER')} />)
    root.flush()

    clickButton(container, '+ New')
    root.flush()
    clickButton(container, 'From JDE Data / Orchestration')
    root.flush()
    clickButton(container, 'Browse EnterpriseOne Orchestrations')
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('DEMO_ORCH_HELD_ORDERS_GET')
    expect(container.textContent).toContain('DEMO_ORCH_RELEASE_HOLD')
    root.dispose()
  })

  it('runs a confined Psychoscript action from the Held Orders Stack and edits title visually', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StacksWorkbenchApp enterpriseOne={createOfflineEnterpriseOne('BAUSER')} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    clickButton(container, 'Summarize held total')
    await vi.waitFor(() => {
      root.flush()
      expect(container.textContent).toContain('3 held order(s) totaling $26520.50')
    })

    clickButton(container, 'Design')
    root.flush()

    // Open Stack settings from the Outline drawer and update the Stack title
    clickButton(container, 'Outline')
    root.flush()
    clickButton(container, 'Stack settings & targets')
    root.flush()
    const titleInput = container.querySelector<HTMLInputElement>('#visual-stack-title')!
    titleInput.value = 'Buyer Credit Hold Desk'
    titleInput.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()

    // Add a new field inline on the live canvas, then configure it as a JDE Date field
    clickButton(container, '+ Add field')
    root.flush()
    const fieldLabel = container.querySelector<HTMLInputElement>('#insp-field-label')!
    fieldLabel.value = 'Requested Date'
    fieldLabel.dispatchEvent(new Event('input', { bubbles: true }))
    const fieldKind = container.querySelector<HTMLSelectElement>('#insp-field-kind')!
    fieldKind.value = 'date'
    fieldKind.dispatchEvent(new Event('change', { bubbles: true }))
    root.flush()

    // Verify Undo + Redo preserve the edit cleanly
    clickButton(container, 'Undo')
    root.flush()
    expect(container.querySelector<HTMLSelectElement>('#insp-field-kind')!.value).toBe('text')
    clickButton(container, 'Redo')
    root.flush()
    expect(container.querySelector<HTMLSelectElement>('#insp-field-kind')!.value).toBe('date')

    // Add a Notice Banner block and edit its headline, message, and tone live
    clickButton(container, '+ Add block')
    root.flush()
    const bannerBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Notice Banner'),
    )!
    bannerBtn.click()
    root.flush()
    const bannerTitle = container.querySelector<HTMLInputElement>('#insp-banner-title')!
    bannerTitle.value = 'Quarter-end cutoff'
    bannerTitle.dispatchEvent(new Event('input', { bubbles: true }))
    const bannerMsg = container.querySelector<HTMLTextAreaElement>('#insp-banner-message')!
    bannerMsg.value = 'Release orders before 4pm EST.'
    bannerMsg.dispatchEvent(new Event('input', { bubbles: true }))
    const bannerTone = container.querySelector<HTMLSelectElement>('#insp-banner-tone')!
    bannerTone.value = 'warning'
    bannerTone.dispatchEvent(new Event('change', { bubbles: true }))
    root.flush()
    expect(container.textContent).toContain('Quarter-end cutoff')
    expect(container.textContent).toContain('Release orders before 4pm EST.')

    // Add a JDE Orchestration directly from the Outline rail and inspect it
    clickButton(container, '+ Add')
    root.flush()
    const addOrchName = container.querySelector<HTMLInputElement>('#add-orch-name')!
    addOrchName.value = 'ORCH_ITEM_BALANCE'
    addOrchName.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()
    clickButton(container, 'Add orchestration')
    root.flush()
    expect(container.textContent).toContain('ITEM BALANCE')
    expect(container.querySelector<HTMLInputElement>('#insp-orch-name')!.value).toBe(
      'ORCH_ITEM_BALANCE',
    )

    // Add a button inline on the Form and visually wire a JDE call + input mapping + Go to card
    clickButton(container, '+ Add button')
    root.flush()
    clickButton(container, '+ Run orchestration')
    root.flush()
    clickButton(container, '+ Add input')
    root.flush()
    expect(container.querySelector('#insp-step-0-orch')).not.toBeNull()
    expect(container.querySelector('#insp-step-0-target')).not.toBeNull()
    clickButton(container, '+ Go to card')
    root.flush()
    expect(container.querySelector('#insp-step-1-card')).not.toBeNull()

    // Select the Data Table and configure its Master-Detail row action label visually
    container.querySelector<HTMLElement>('[aria-label="Select table block orders-table"]')!.click()
    root.flush()
    const rowLabelInput = container.querySelector<HTMLInputElement>('#insp-tbl-row-label')!
    rowLabelInput.value = 'Inspect order'
    rowLabelInput.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()

    clickButton(container, 'Run')
    root.flush()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Buyer Credit Hold Desk')
    expect(container.textContent).toContain('Requested Date')
    expect(container.textContent).toContain('Inspect order')
    expect(container.querySelector('input[type="date"]')).not.toBeNull()

    // Reloading a fresh Workbench instance restores the auto-saved draft from localStorage
    root.dispose()
    const reloaded = document.createElement('div')
    document.body.append(reloaded)
    const freshRoot = createRoot(reloaded)
    freshRoot.render(<StacksWorkbenchApp enterpriseOne={createOfflineEnterpriseOne('BAUSER')} />)
    freshRoot.flush()
    await flushMicrotasks()
    freshRoot.flush()
    expect(reloaded.textContent).toContain('Buyer Credit Hold Desk')
    expect(reloaded.textContent).toContain('Inspect order')

    // Hold code filter slices the loaded held orders table to M1 only
    const holdSelect = reloaded.querySelector<HTMLSelectElement>('#hold-code')!
    holdSelect.value = 'M1'
    holdSelect.dispatchEvent(new Event('change', { bubbles: true }))
    freshRoot.flush()
    clickButton(reloaded, 'Load held orders')
    await flushMicrotasks()
    freshRoot.flush()
    expect(reloaded.textContent).toContain('240145')
    expect(reloaded.textContent).not.toContain('240118')
    freshRoot.dispose()
  })

  it('renders only the standalone Stack with zero workbench chrome in baked Classic Page mode', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(
      <StacksWorkbenchApp
        bakedSpec={ADDRESS_BOOK_STACK}
        enterpriseOne={createOfflineEnterpriseOne('BAUSER')}
      />,
    )
    root.flush()

    expect(container.textContent).toContain('Address Book Name Update')
    expect(container.textContent).not.toContain('JSON')
    expect(container.textContent).not.toContain('Export Classic Page')
    root.dispose()
  })

  it('supports test lookup auto-detect, default field values, Show when rules, and card auto-load', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StacksWorkbenchApp enterpriseOne={createOfflineEnterpriseOne('BAUSER')} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    clickButton(container, 'Design')
    root.flush()

    // 1. Test lookup & auto-detect columns on a read-only orchestration
    clickButton(container, 'Outline')
    root.flush()
    const findOrdersBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Find held orders'),
    )!
    findOrdersBtn.click()
    root.flush()
    clickButton(container, 'Test lookup')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('F4201_DOCO')
    expect(container.textContent).toContain('Path matched')

    // 2. Configure Default value and a visual Show when rule on a Field
    const branchBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Branch / Plant'),
    )!
    branchBtn.click()
    root.flush()
    const defaultInput = container.querySelector<HTMLInputElement>('#insp-field-default')!
    defaultInput.value = '40'
    defaultInput.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()

    clickButton(container, 'Advanced')
    root.flush()
    const visSelect = container.querySelector<HTMLSelectElement>(
      '[id^="insp-fld-vis-"][id$="-mode"]',
    )!
    visSelect.value = 'single'
    visSelect.dispatchEvent(new Event('change', { bubbles: true }))
    root.flush()
    expect(container.textContent).toContain('Advanced (1)')
    expect(container.textContent).toContain('JD Edwards environment')

    // 3. Configure Card auto-load ("When this card opens")
    const cardBtn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.includes('Held Orders') && b.textContent?.includes('card'),
    )!
    cardBtn.click()
    root.flush()
    const onLoadSelect = container.querySelector<HTMLSelectElement>('#insp-card-onload')!
    expect(onLoadSelect.value).toBe('listHeldOrders')
    onLoadSelect.value = ''
    onLoadSelect.dispatchEvent(new Event('change', { bubbles: true }))
    root.flush()
    expect(container.querySelector<HTMLSelectElement>('#insp-card-onload')!.value).toBe('')

    // 4. Interactive Preflight Popover: open checklist and verify passing checks
    const preflightBtn = container.querySelector<HTMLButtonElement>(
      '[aria-label^="Safety preflight"]',
    )!
    preflightBtn.click()
    root.flush()
    expect(
      container.querySelector('[role="dialog"][aria-label="Safety preflight checklist"]'),
    ).not.toBeNull()
    expect(container.textContent).toContain('Safe to export as an EnterpriseOne Classic Page')

    // 5. Inline dropdown options editor & dynamic JDE lookup toggle
    const holdFieldBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Hold code'),
    )!
    holdFieldBtn.click()
    root.flush()
    clickButton(container, '+ Add choice')
    root.flush()
    expect(container.querySelector('[aria-label="Choice 4 label"]')).not.toBeNull()

    const optMode = container.querySelector<HTMLSelectElement>('#insp-field-opt-mode')!
    optMode.value = 'dynamic'
    optMode.dispatchEvent(new Event('change', { bubbles: true }))
    root.flush()
    expect(container.querySelector('#insp-field-opt-valkey')).not.toBeNull()

    // 6. Inline Facts item editor
    clickButton(container, '2Review & Release Hold')
    root.flush()
    const factsBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Selected sales order'),
    )!
    factsBtn.click()
    root.flush()
    clickButton(container, '+ Add fact')
    root.flush()
    expect(container.querySelector('[aria-label="Fact 6 label"]')).not.toBeNull()

    // 7. Create a Stack from the Approval Queue template in + New
    clickButton(container, '+ New')
    root.flush()
    const approvalTpl = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Approval Queue'),
    )!
    approvalTpl.click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Approval Queue (Bulk Action)')
    expect(container.textContent).toContain('Approve selected')

    // 8. Design mode: Table Advanced tab shows only Data source name (no duplicated Setup fields)
    clickButton(container, 'Design')
    root.flush()
    const tableBlockEl = container.querySelector<HTMLElement>(
      '[aria-label="Select table block queue-table"]',
    )!
    tableBlockEl.click()
    root.flush()
    expect(container.querySelector('#insp-tbl-title')).not.toBeNull()
    clickButton(container, 'Advanced')
    root.flush()
    expect(container.querySelector('#insp-tbl-rows')).not.toBeNull()
    expect(container.querySelector('#insp-tbl-title')).toBeNull()

    // 9. Visual status-badge highlight editor on Hold column
    const holdColBtn = container.querySelector<HTMLButtonElement>(
      '[aria-label="Select column Hold"]',
    )!
    holdColBtn.click()
    root.flush()
    expect(container.textContent).toContain('Status badge highlights (3)')
    clickButton(container, '+ Add highlight rule')
    root.flush()
    expect(container.textContent).toContain('Status badge highlights (4)')

    // 10. Multi-lookup Card auto-load with inputs
    clickButton(container, '1Pending Queue')
    root.flush()
    expect(container.textContent).toContain('When this card opens (1)')
    clickButton(container, '+ Add auto-load lookup')
    root.flush()
    expect(container.textContent).toContain('When this card opens (2)')

    // 11. Create a Stack from the Spreadsheet Upload template
    clickButton(container, '+ New')
    root.flush()
    const uploadTpl = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Spreadsheet Upload'),
    )!
    uploadTpl.click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Spreadsheet Upload & Bulk Run')
    expect(container.textContent).toContain('Choose CSV or Excel file')

    root.dispose()
  })

  it('provides 3-tab Create launcher, Orchestrator keepalive, Phase 20 outline shortcuts, Design viewports, and block micro-toolbar Undo toast', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StacksWorkbenchApp enterpriseOne={createOfflineEnterpriseOne('BAUSER')} />)
    root.flush()

    // 1. 3-tab Create launcher with target pills & clean jargon-free template copy
    clickButton(container, '+ New')
    root.flush()
    expect(
      container.querySelector('[role="tablist"][aria-label="Create Stack source"]'),
    ).not.toBeNull()
    expect(container.textContent).not.toContain('BLUEPRINT 4D')
    expect(container.textContent).not.toContain('INFOCUS')
    clickButton(container, 'Ignition HMI')
    root.flush()
    expect(container.textContent).toContain('Work Order Completion + Scale Weight')

    // 2. Keep OrchestratorStudio mounted across workspace switches
    clickButton(container, 'Orchestrations')
    root.flush()
    expect(container.querySelector('[data-orchestrator-keepalive="true"]')).not.toBeNull()
    clickButton(container, 'Design')
    root.flush()
    const keepalive = container.querySelector<HTMLElement>('[data-orchestrator-keepalive="true"]')
    expect(keepalive).not.toBeNull()
    expect(keepalive?.style.display).toBe('none')

    // 3. Design mode unified Handheld & Ignition HMI viewport preview + Phase 20 Outline items
    clickButton(container, 'Android Handheld')
    root.flush()
    expect(container.querySelector('[data-e1-viewport="handheld"]')).not.toBeNull()
    clickButton(container, 'Ignition HMI')
    root.flush()
    expect(container.querySelector('[data-e1-viewport="hmi"]')).not.toBeNull()

    clickButton(container, 'Outline')
    root.flush()
    expect(container.textContent).toContain('Reactive Resources')
    expect(container.textContent).toContain('Multi-Step Flows')
    expect(container.textContent).toContain('Approval Rules')

    // 4. Canvas micro-toolbar Delete triggers Undo Toast that restores the block
    const deleteMicro = container.querySelector<HTMLButtonElement>(
      '[data-canvas-microbar="true"] button[title="Delete"]',
    )
    expect(deleteMicro).not.toBeNull()
    deleteMicro!.click()
    root.flush()
    const toast = container.querySelector('[data-studio-undo-toast="true"]')
    expect(toast?.textContent).toContain('Removed block')
    const undoBtn = toast?.querySelector<HTMLButtonElement>('button')
    undoBtn?.click()
    root.flush()
    expect(container.querySelector('[data-studio-undo-toast="true"]')).toBeNull()

    root.dispose()
  })

  it('keeps the sample apps on the impact map of a workspace saved without them', async () => {
    const saved = {
      version: 1,
      selectedId: ADDRESS_BOOK_STACK.meta.id,
      catalog: [ADDRESS_BOOK_STACK],
    }
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(saved))
    window.history.replaceState(null, '', '/studio?mode=orchestrator&tab=impact')
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    root.render(<StacksWorkbenchApp defaultOfflineSandbox initialMode="orchestrator" />)

    await vi.waitFor(() => {
      const callers = container.querySelector('ul[aria-label="Used by"]')?.textContent
      expect(callers).toContain('Lot transfer')
      expect(callers).toContain('Line 3 staging')
    })

    const openLotTransfer = Array.from(container.querySelectorAll('button')).filter(
      (button) => button.textContent?.trim() === 'Open Stack',
    )[0]
    openLotTransfer?.click()
    root.flush()
    expect(container.textContent).toContain('Moves a scanned lot between warehouse locations.')

    root.dispose()
    window.history.replaceState(null, '', '/')
  })

  it('exposes studioDebugSession only when AIS or dev gateway environment is confirmed', () => {
    expect(resolveConfirmedStudioDebugSession(undefined, undefined, 'DEV')).toBeUndefined()
    expect(
      resolveConfirmedStudioDebugSession(
        {
          endpoint: 'https://ais.example.com',
          token: 'tok-1',
          version: 1,
          deviceName: 'JDE__Studio',
          user: { userId: 'BA', environment: '  ', role: '*ALL' },
        },
        undefined,
        'DEV',
      ),
    ).toBeUndefined()
    expect(
      resolveConfirmedStudioDebugSession(
        {
          endpoint: 'https://ais.example.com',
          token: 'tok-1',
          version: 1,
          deviceName: 'JDE__Studio',
          user: { userId: 'BA', environment: 'JDV920', role: '*ALL' },
        },
        undefined,
        'DEV',
      ),
    ).toMatchObject({
      endpoint: 'https://ais.example.com',
      environment: 'JDV920',
      username: 'BA',
    })
    expect(
      resolveConfirmedStudioDebugSession(
        undefined,
        {
          mountPath: '/api/studio',
          environment: 'JDV920',
          writesAllowed: false,
          hasDevAuth: true,
          username: 'DEV',
        },
        'DEV',
      ),
    ).toBeUndefined()
    expect(
      resolveConfirmedStudioDebugSession(
        undefined,
        {
          mountPath: '/api/studio',
          environment: 'JDV920',
          writesAllowed: true,
          hasDevAuth: true,
          username: 'DEV',
        },
        'DEV',
      ),
    ).toMatchObject({
      endpoint: '/api/studio',
      environment: 'JDV920',
      username: 'DEV',
    })
  })
})
