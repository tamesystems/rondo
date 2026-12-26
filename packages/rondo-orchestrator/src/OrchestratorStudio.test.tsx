// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import {
  listUnresolvedStudioClaims,
  resolveStudioDurableJournalStore,
  SAMPLE_STACKS,
  type CasKv,
  type StackSpec,
} from '@tamesystems/rondo-stacks/core'
import { createMemoryCasKv } from '@tamesystems/rondo-stacks/testing'
import { installTestWebLocks } from './test/web-locks.ts'
import { lifecycleDraftFingerprint } from './LifecycleModal.tsx'
import { openWorkbenchDoc, pushWorkbenchPatches } from './workbench-doc.ts'

import {
  buildScopedDraftStorageKey,
  createOfflineStudioClient,
  readStudioComponentTree,
  readStudioDependencies,
  createOfflineStudioWriteClient,
  createScopedDraftCasStore,
  createStudioWriteClient,
  OrchestratorStudio,
  saveScopedDraft,
  type DraftScope,
  type SanitizedGoldenFixture,
  type StudioReadClient,
  type StudioReadCoverage,
  type StudioWriteClient,
  type StudioWriteResult,
} from './index.ts'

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

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

function waitPastClickSuppression(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 100))
}

function findExact(container: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent?.trim() === text,
  )
}

function clickExact(container: HTMLElement, text: string): void {
  const btn = findExact(container, text)
  expect(btn, `Expected button "${text}"`).toBeDefined()
  btn?.click()
}

function clickButton(container: HTMLElement, text: string, role?: 'tab'): void {
  const selector = role ? `button[role="${role}"]` : 'button'
  const btn = Array.from(container.querySelectorAll<HTMLButtonElement>(selector)).find((b) =>
    b.textContent?.includes(text),
  )
  expect(btn, `Expected button "${text}"`).toBeDefined()
  btn?.click()
}

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, { clientX, clientY, button, bubbles: true, cancelable: true })
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

function stubStageDragRects(): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(makeRect(0, 0, 0, 0))
}

async function addRuleStep(container: HTMLElement): Promise<string> {
  const before = new Set(
    Array.from(container.querySelectorAll<HTMLElement>('[data-step-id]')).map(
      (el) => el.getAttribute('data-step-id') ?? '',
    ),
  )
  clickButton(container, 'Add Step')
  await flushMicrotasks()
  clickButton(container, '+ Rule')
  await flushMicrotasks()
  const added = Array.from(container.querySelectorAll<HTMLElement>('[data-step-id]')).find(
    (el) => !before.has(el.getAttribute('data-step-id') ?? ''),
  )
  expect(added).toBeDefined()
  return added?.getAttribute('aria-label') ?? ''
}

function dragCardToFirstListSlot(container: HTMLElement, stepId: string): void {
  const card = container.querySelector<HTMLElement>(`[data-step-id="${stepId}"]`)
  expect(card).not.toBeNull()
  card?.dispatchEvent(pointerEvent('pointerdown', 50, 30))
  window.dispatchEvent(pointerEvent('pointermove', 50, 160))
}

function redoButton(container: HTMLElement): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent?.trim() === 'Redo',
  )
  expect(button).toBeDefined()
  return button as HTMLButtonElement
}

function undoButton(container: HTMLElement): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent?.trim() === 'Undo',
  )
  expect(button).toBeDefined()
  return button as HTMLButtonElement
}

describe('<OrchestratorStudio />', () => {
  const roots: { dispose(): void }[] = []
  const originalInnerWidth = window.innerWidth

  let restoreLocks: (() => void) | undefined

  beforeEach(() => {
    restoreLocks = installTestWebLocks()
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true, writable: true })
  })

  afterEach(() => {
    restoreLocks?.()
    restoreLocks = undefined
    for (const r of roots.splice(0)) {
      r.dispose()
    }
    vi.restoreAllMocks()
    Object.defineProperty(window, 'innerWidth', {
      value: originalInnerWidth,
      configurable: true,
      writable: true,
    })
    document.body.innerHTML = ''
    globalThis.localStorage?.clear()
  })

  async function mountCatalog(environment = 'JDV920', canWrite = true, live = true, create = true) {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    const base = createOfflineStudioClient()
    const client: StudioReadClient = {
      ...base,
      environment,
      mode: live ? 'live' : 'offline',
      async getActionSecurity(type) {
        return { ...(await base.getActionSecurity(type)), createAuthority: create }
      },
    }
    const writer = createOfflineStudioWriteClient(environment)
    const saveUdo = vi.spyOn(writer, 'saveUdo')
    root.render(
      <OrchestratorStudio
        studioClient={client}
        studioWriteClient={{ ...writer, canWriteInEnvironment: canWrite }}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()
    return { container, root, saveUdo }
  }

  it('opens a blank DV service from the catalog and adopts the assigned ID after one save', async () => {
    const { container, saveUdo } = await mountCatalog()
    clickButton(container, 'Impact', 'tab')
    await flushMicrotasks()
    clickExact(container.querySelector<HTMLElement>('#orch-catalog-sidebar')!, '+ New')
    await flushMicrotasks()
    expect(container.textContent).toContain('No steps yet')
    expect(findExact(container, 'Add the first step')).toBeDefined()
    expect(container.querySelectorAll('[data-step-id]')).toHaveLength(0)
    expect(saveUdo).not.toHaveBeenCalled()
    const name = container.querySelector<HTMLInputElement>('#orch-new-name')!
    name.value = 'ZZ_DV_Transfer'
    name.dispatchEvent(new Event('input', { bubbles: true }))
    await flushMicrotasks()
    expect(name.value).toBe('ZZ_DV_Transfer')
    const save = findExact(container, 'Save to JDV920')!
    save.click()
    save.click()
    await flushMicrotasks()
    expect(saveUdo).toHaveBeenCalledTimes(1)
    expect(saveUdo.mock.calls[0]?.slice(0, 2)).toMatchObject([
      'ORCH',
      { omwObjectName: '', name: name.value, steps: [], rawSnapshot: { name: name.value } },
    ])
    const saved = await saveUdo.mock.results[0]!.value
    expect(saved.omwObjectName).not.toBe('')
    expect(container.textContent).toContain(saved.omwObjectName)
    expect(findExact(container, 'Save to JDV920')).toBeUndefined()
  })

  it('keeps the selected catalog document when a creation reply arrives late', async () => {
    const { container, saveUdo } = await mountCatalog()
    const pending = Promise.withResolvers<StudioWriteResult>()
    saveUdo.mockReturnValueOnce(pending.promise)
    clickExact(container, '+ New')
    await flushMicrotasks()
    expect(findExact(container, 'Save to JDV920')?.disabled).toBe(true)
    const name = container.querySelector<HTMLInputElement>('#orch-new-name')!
    name.value = 'ZZ_DV_Late'
    name.dispatchEvent(new Event('input', { bubbles: true }))
    await flushMicrotasks()
    clickExact(container, 'Save to JDV920')
    await flushMicrotasks()
    expect(saveUdo).toHaveBeenCalledTimes(1)
    clickButton(container, 'ORCH_260101001')
    await flushMicrotasks()
    pending.resolve({
      omwObjectName: 'ORCH_LATE',
      newFingerprint: 'late',
      lifecycle: 'personal',
      message: 'Saved ORCH_LATE',
    })
    await flushMicrotasks()
    expect(container.querySelector('header h2')?.textContent).toBe('ORCH_InventoryTransfer')
    expect(container.textContent).not.toContain('ORCH_LATE')
  })

  it('keeps an unconfirmed creation behind operator reconciliation', async () => {
    const { container, saveUdo } = await mountCatalog()
    saveUdo.mockRejectedValueOnce(new Error('Connection lost'))
    clickExact(container, '+ New')
    await flushMicrotasks()
    const name = container.querySelector<HTMLInputElement>('#orch-new-name')!
    name.value = 'ZZ_DV_Pending'
    name.dispatchEvent(new Event('input', { bubbles: true }))
    await flushMicrotasks()
    clickExact(container, 'Save to JDV920')
    await flushMicrotasks()
    expect(container.textContent).toContain(
      'Save not confirmed. Check JD Edwards and review Lifecycle and publishing.',
    )
    clickExact(container, 'Save to JDV920')
    await flushMicrotasks()
    expect(saveUdo).toHaveBeenCalledTimes(1)
    clickExact(container, 'Lifecycle and publishing')
    await flushMicrotasks()
    expect(container.textContent).toContain('I checked JD Edwards: change not applied')
  })

  it('persists blank-service draft identity and blocks duplicate creates across navigation and reload until reconciled', async () => {
    const firstMount = await mountCatalog()
    const journalStore = resolveStudioDurableJournalStore()!
    firstMount.saveUdo.mockRejectedValueOnce(new Error('Connection lost A'))

    // First blank draft fails unconfirmed -> leaves unresolved new:* claim with aligned fingerprint.
    clickExact(firstMount.container, '+ New')
    await flushMicrotasks()
    const nameA = firstMount.container.querySelector<HTMLInputElement>('#orch-new-name')!
    nameA.value = 'ZZ_DV_DraftA'
    nameA.dispatchEvent(new Event('input', { bubbles: true }))
    await flushMicrotasks()
    clickExact(firstMount.container, 'Save to JDV920')
    await flushMicrotasks()
    expect(firstMount.saveUdo).toHaveBeenCalledTimes(1)

    const claimsAfterA = await listUnresolvedStudioClaims(journalStore)
    expect(claimsAfterA).toHaveLength(1)
    const claimA = claimsAfterA[0]!
    expect(claimA.scopeKey).toContain('new:')
    const expectedDocA = pushWorkbenchPatches(
      openWorkbenchDoc({
        family: 'orchestration',
        single: {
          metaData: { name: '', orchestrationSteps: [] },
          rawEnvelope: {},
          udoType: 'ORCH',
          omwObjectName: '',
          lifecycle: 'personal',
          name: '',
          description: '',
          productCode: '55',
        },
      }),
      [{ op: 'set', path: ['name'], value: 'ZZ_DV_DraftA' }],
    )
    expect(
      (claimA.payload as { readonly intent?: { readonly draftFingerprint?: string } }).intent
        ?.draftFingerprint,
    ).toBe(lifecycleDraftFingerprint(expectedDocA))

    // Navigating away and back to + New surfaces the pending claim and blocks a duplicate create.
    clickButton(firstMount.container, 'ORCH_260101001')
    await flushMicrotasks()
    clickExact(firstMount.container, '+ New')
    await flushMicrotasks()
    expect(firstMount.container.textContent).toContain(
      'An earlier new service creation is still unconfirmed.',
    )
    const nameB = firstMount.container.querySelector<HTMLInputElement>('#orch-new-name')!
    nameB.value = 'ZZ_DV_DraftB'
    nameB.dispatchEvent(new Event('input', { bubbles: true }))
    await flushMicrotasks()
    clickExact(firstMount.container, 'Save to JDV920')
    await flushMicrotasks()
    expect(firstMount.saveUdo).toHaveBeenCalledTimes(1)
    expect(await listUnresolvedStudioClaims(journalStore)).toHaveLength(1)

    // Simulate a full page reload (unmount and remount with fresh memory state).
    firstMount.root.dispose()
    firstMount.container.remove()
    const reloaded = await mountCatalog()
    clickExact(reloaded.container, '+ New')
    await flushMicrotasks()
    expect(reloaded.container.textContent).toContain(
      'An earlier new service creation is still unconfirmed.',
    )
    const nameAfterReload = reloaded.container.querySelector<HTMLInputElement>('#orch-new-name')!
    nameAfterReload.value = 'ZZ_DV_AfterReload'
    nameAfterReload.dispatchEvent(new Event('input', { bubbles: true }))
    await flushMicrotasks()
    clickExact(reloaded.container, 'Save to JDV920')
    await flushMicrotasks()
    expect(reloaded.saveUdo).toHaveBeenCalledTimes(0)
    expect(await listUnresolvedStudioClaims(journalStore)).toHaveLength(1)

    // Reconciling in LifecycleModal after reload clears the persisted new:* claim and unblocks save.
    clickExact(reloaded.container, 'Lifecycle and publishing')
    await flushMicrotasks()
    expect(reloaded.container.textContent).toContain('I checked JD Edwards: change not applied')
    clickExact(reloaded.container, 'I checked JD Edwards: change not applied')
    await flushMicrotasks()
    expect(await listUnresolvedStudioClaims(journalStore)).toHaveLength(0)

    // Closing LifecycleModal and saving now dispatches cleanly with a fresh draft ID.
    clickExact(reloaded.container, 'Close')
    await flushMicrotasks()
    clickExact(reloaded.container, 'Save to JDV920')
    await flushMicrotasks()
    expect(reloaded.saveUdo).toHaveBeenCalledTimes(1)
    expect(await listUnresolvedStudioClaims(journalStore)).toHaveLength(0)
  })

  it('A14-6: two blank tabs contend on one stable creation scope and confirming "It posted" does not re-arm Save', async () => {
    const tabA = await mountCatalog()
    const tabB = await mountCatalog()
    const journalStore = resolveStudioDurableJournalStore()!
    const inFlightA = Promise.withResolvers<unknown>()
    tabA.saveUdo.mockReturnValueOnce(inFlightA.promise as never)

    // Both tabs open + New and prepare different names.
    clickExact(tabA.container, '+ New')
    clickExact(tabB.container, '+ New')
    await flushMicrotasks()
    const nameA = tabA.container.querySelector<HTMLInputElement>('#orch-new-name')!
    nameA.value = 'ZZ_DV_TabA'
    nameA.dispatchEvent(new Event('input', { bubbles: true }))
    const nameB = tabB.container.querySelector<HTMLInputElement>('#orch-new-name')!
    nameB.value = 'ZZ_DV_TabB'
    nameB.dispatchEvent(new Event('input', { bubbles: true }))
    await flushMicrotasks()

    // Tab A starts saving -> holds the single stable blank-creation scope.
    clickExact(tabA.container, 'Save to JDV920')
    await flushMicrotasks()
    expect(tabA.saveUdo).toHaveBeenCalledTimes(1)

    // Tab B tries to save concurrently -> blocked on the same scope with 0 dispatches.
    clickExact(tabB.container, 'Save to JDV920')
    await flushMicrotasks()
    expect(tabB.saveUdo).toHaveBeenCalledTimes(0)
    expect(await listUnresolvedStudioClaims(journalStore)).toHaveLength(1)

    // Tab A's save fails unconfirmed -> operator confirms "change applied" in LifecycleModal.
    inFlightA.reject(new Error('Gateway timeout'))
    await flushMicrotasks()
    clickExact(tabA.container, 'Lifecycle and publishing')
    await flushMicrotasks()
    clickExact(tabA.container, 'I checked JD Edwards: change applied')
    await flushMicrotasks()

    // Claim is cleared, blank draft is closed cleanly, and Save to JDV920 is NOT re-armed.
    expect(await listUnresolvedStudioClaims(journalStore)).toHaveLength(0)
    expect(tabA.container.textContent).toContain('New service confirmed in JD Edwards')
    expect(findExact(tabA.container, 'Save to JDV920')).toBeUndefined()
    expect(tabA.saveUdo).toHaveBeenCalledTimes(1)
    tabA.root.dispose()
    tabA.container.remove()
    tabB.root.dispose()
    tabB.container.remove()
  })

  it.each<[string, boolean, boolean, boolean]>([
    ['JDV920', false, true, true],
    ['JDV920', true, false, true],
    ['JPY920', false, true, true],
    ['JPD920', false, true, true],
    ['JPD920', true, true, true],
    ['JDV920', true, true, false],
  ])('blocks new services in %s (write %s, live %s, create %s)', async (...args) => {
    const { container, saveUdo } = await mountCatalog(...args)
    const sidebar = container.querySelector<HTMLElement>('#orch-catalog-sidebar')!
    expect(sidebar.textContent).toContain('Catalog')
    expect(findExact(sidebar, '+ New')).toBeUndefined()
    expect(saveUdo).not.toHaveBeenCalled()
  })

  it('keeps secondary actions behind More and restores keyboard focus on Escape at 640px', async () => {
    window.innerWidth = 640
    const { container } = await mountCatalog()
    await addRuleStep(container)
    expect(findExact(container, 'Export Git review bundle')).toBeUndefined()
    expect(findExact(container, 'Reset draft')).toBeUndefined()
    clickExact(container, 'More')
    await flushMicrotasks()
    expect(findExact(container, 'More')?.getAttribute('aria-expanded')).toBe('true')
    expect(findExact(container, 'Export Git review bundle')).toBeDefined()
    const reset = findExact(container, 'Reset draft')!
    reset.focus()
    reset.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushMicrotasks()
    expect(document.activeElement).toBe(findExact(container, 'More'))
    expect(findExact(container, 'Reset draft')).toBeUndefined()
    expect(undoButton(container).disabled).toBe(false)
  })

  it('labels sandbox catalog and dependency reads as sample data', async () => {
    const client = createOfflineStudioClient()
    const tree = await readStudioComponentTree(client, 'orchestration')
    expect(tree.coverage).toMatchObject({
      scope: 'orchestration',
      provenance: 'sample',
      status: 'ok',
      skippedCount: 0,
    })
    expect(tree.items).toEqual(await client.listComponentTree('orchestration'))
    const deps = await readStudioDependencies(client, 'ORCH', 'missing')
    expect(deps.coverage).toMatchObject({
      scope: 'ORCH/missing',
      provenance: 'sample',
      status: 'empty',
      skippedCount: 0,
    })
    expect(deps.items).toEqual(await client.getDependencies('ORCH', 'missing'))
  })

  it('marks incomplete catalog and dependency coverage with the read diagnostic', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    const base = createOfflineStudioClient()
    const items = await base.listComponentTree('orchestration')
    const client = {
      ...base,
      async listComponentTreeWithCoverage() {
        return {
          items,
          coverage: {
            status: 'malformed',
            scope: 'orchestration',
            provenance: 'sample',
            diagnostic: 'Skipped an unreadable catalog entry.',
            skippedCount: 1,
          } as const,
        }
      },
      async getDependenciesWithCoverage() {
        return {
          items: [],
          coverage: {
            status: 'truncated',
            scope: 'ORCH/A',
            provenance: 'sample',
            diagnostic: 'More dependencies exist.',
            skippedCount: 0,
          } as const,
        }
      },
    }
    root.render(<OrchestratorStudio studioClient={client} />)
    await flushMicrotasks()
    expect(container.textContent?.includes('Incomplete coverage')).toBe(true)
    expect(container.textContent).toContain('Skipped an unreadable catalog entry.')
    expect(container.textContent).toContain('trail stops here')
    expect(container.textContent).toContain('More dependencies exist.')
    const denied = {
      ...base,
      async listComponentTree() {
        throw new Error('HTTP 403')
      },
    }
    root.render(<OrchestratorStudio studioClient={denied} />)
    await flushMicrotasks()
    expect(container.textContent).toContain('Incomplete coverage')
    expect(container.textContent).toContain('Access denied')
    expect(container.textContent).not.toContain('More dependencies exist.')
    expect(container.textContent).not.toContain('No matching UDO definitions found.')
  })

  it('keeps successful families visible when a global catalog read is denied', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    const base = createOfflineStudioClient()
    const client = {
      ...base,
      async listComponentTree(family: Parameters<typeof base.listComponentTree>[0]) {
        if (family === 'data_request') {
          throw new Error('HTTP 403')
        }
        return base.listComponentTree(family)
      },
    }
    root.render(<OrchestratorStudio studioClient={client} />)
    await flushMicrotasks()
    expect(container.textContent).not.toContain('Incomplete coverage')
    clickButton(container, 'All 19 component types')
    await flushMicrotasks()
    expect(container.textContent).toContain('Incomplete coverage')
    expect(container.textContent).toContain('data_request: Access denied')
    expect(container.textContent).toContain('ORCH_InventoryTransfer')
  })

  it('surfaces incomplete coverage from all 19 families in global search', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    const base = createOfflineStudioClient()
    const [shared] = await base.listComponentTree('orchestration')
    const read = (
      scope: string,
      status: StudioReadCoverage['status'],
      diagnostic = '',
      skippedCount = 0,
    ) => ({ scope, status, diagnostic, skippedCount, provenance: 'live' }) as const
    const families: string[] = []
    const client: StudioReadClient = {
      ...base,
      async listComponentTreeWithCoverage(family) {
        families.push(family)
        if (family === 'connection') {
          return { items: [], coverage: read(family, 'denied', 'Access denied.') }
        }
        if (family === 'cross_reference') {
          return { items: [], coverage: read(family, 'malformed', 'Unreadable rows.', 2) }
        }
        if (family === 'widget') {
          throw new Error('HTTP 403')
        }
        const items = await base.listComponentTree(family)
        const twin = {
          ...shared!,
          componentId: family,
          udoType: 'WLST',
          name: 'Allowed twin',
        } as const
        return { items: family === 'whitelist' ? [twin] : items, coverage: read(family, 'ok') }
      },
    }
    root.render(<OrchestratorStudio studioClient={client} />)
    await flushMicrotasks()
    clickButton(container, 'All 19 component types')
    await flushMicrotasks()
    expect(new Set(families).size).toBe(19)
    expect(families).toHaveLength(19)
    expect(container.textContent).toContain('connection: Access denied.')
    expect(container.textContent).toContain('cross_reference: Unreadable rows. Skipped entries: 2.')
    expect(container.textContent).toContain('widget: Access denied')
    const rows = [...container.querySelectorAll('button')].filter((button) =>
      [...button.querySelectorAll('code')].some((id) => id.textContent === shared!.omwObjectName),
    )
    expect(rows.map((row) => row.querySelector('[title]')?.getAttribute('title'))).toEqual([
      shared!.name,
      'Allowed twin',
    ])
    expect(rows[0]!.className).not.toBe(rows[1]!.className)
  })

  it('shows business functions of linked components on the Impact Map and names them plainly', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    const base = createOfflineStudioClient()
    const client: StudioReadClient = {
      ...base,
      getDependencies: async () => [],
      async getSingleUdo(udoType, id) {
        const single = await base.getSingleUdo(udoType, id)
        if (udoType === 'ORCH') {
          const step = {
            name: 'Begin document',
            type: 'ServiceRequest',
            subType: 'CUSTOM',
            omwObjectName: 'SREQ_BEGIN',
          }
          return { ...single, metaData: { ...single.metaData, orchestrationSteps: [step] } }
        }
        const metaData = { objectName: 'B4200310', functionName: 'F4211FSBeginDoc' }
        return { ...single, lifecycle: 'shared', metaData, rawEnvelope: { id } }
      },
    }
    root.render(<OrchestratorStudio studioClient={client} />)
    await flushMicrotasks()
    clickButton(container, 'Impact', 'tab')
    await flushMicrotasks()
    const objects = container.querySelector('ul[aria-label="JD Edwards objects"]')
    expect(objects?.textContent).toContain('Business functionB4200310')

    const touchpoint = [...container.querySelectorAll('button')].find(
      (button) =>
        button.textContent?.includes('B4200310') && button.textContent.includes('Inspect'),
    )
    expect(touchpoint).toBeDefined()
    touchpoint?.click()
    await flushMicrotasks()
    const peek = container.querySelector('[aria-label="JD Edwards schema for B4200310"]')
    expect(peek?.textContent).toContain('Business function B4200310 is referenced by:')
    expect(peek?.textContent).not.toContain('bsfn')
  })

  it('opens an exact step reference while an unrelated family of the same type is denied', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    const base = createOfflineStudioClient()
    const families: string[] = []
    const client: StudioReadClient = {
      ...base,
      getDependencies: async () => [],
      async getSingleUdo(udoType, id) {
        const single = await base.getSingleUdo(udoType, id)
        const step = {
          id: 'step_exact',
          name: 'Exact reference',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_260101010',
        }
        return udoType === 'ORCH'
          ? { ...single, metaData: { ...single.metaData, orchestrationSteps: [step] } }
          : single
      },
      async listComponentTreeWithCoverage(family) {
        families.push(family)
        const items = await base.listComponentTree(family)
        const coverage = {
          scope: family,
          status: family === 'watchlist_request' ? 'denied' : 'ok',
          diagnostic: family === 'watchlist_request' ? 'Access denied.' : '',
          skippedCount: 0,
          provenance: 'live',
        } as const
        return { items, coverage }
      },
    }
    root.render(<OrchestratorStudio studioClient={client} />)
    await flushMicrotasks()
    container.querySelector<HTMLElement>('[data-step-id="step_exact"]')?.click()
    await flushMicrotasks()
    clickButton(container, 'Open component')
    await flushMicrotasks()
    expect(container.textContent).toContain('← Back')
    expect(container.textContent).not.toContain('Could not look up')
    expect(container.textContent).toContain('watchlist_request: Access denied.')
    expect(families).not.toContain('widget')
    expect(families).toHaveLength(new Set(families).size)
  })

  it('loads the offline Studio catalog, renders FlowCanvas + XState analysis, edits drafts, and traces Stack impact', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const onOpenStack = vi.fn()
    const onCreateStack = vi.fn()
    const consumingStack: StackSpec = {
      version: 1,
      meta: { id: 'wh-transfer', title: 'Warehouse Transfer App', targets: ['e1', 'android'] },
      initialState: {},
      initialCard: 'home',
      orchestrations: {
        transfer: {
          name: 'ORCH_InventoryTransfer',
          label: 'Inventory Transfer',
          mode: 'mutation',
          inputFormat: 'inputs',
        },
      },
      cards: [{ id: 'home', title: 'Home', blocks: [] }],
    }

    const root = createRoot(container)
    roots.push(root)
    root.render(
      <OrchestratorStudio
        studioClient={createOfflineStudioClient()}
        stacks={[consumingStack]}
        onOpenStack={onOpenStack}
        onCreateStackFromOrchestration={onCreateStack}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('ORCH_InventoryTransfer')
    expect(container.textContent).not.toContain('Acyclic Graph')
    expect(container.textContent).toContain('steps')
    expect(container.textContent).toContain('3 paths')
    expect(container.textContent).toContain('Check the lot')

    // Open Add Step palette, add a local draft step, and verify the Review changes count appears
    clickButton(container, 'Add Step')
    await flushMicrotasks()
    clickButton(container, '+ Rule')
    await flushMicrotasks()
    expect(container.textContent).toContain('Review changes (1)')

    // Switch to Diff & Source tab and toggle Mermaid / XState v6 JSON views
    clickButton(container, 'Diff & Source', 'tab')
    await flushMicrotasks()
    expect(container.textContent).toContain('Added step')

    clickButton(container, 'Mermaid Flowchart')
    await flushMicrotasks()
    expect(container.textContent).toContain('flowchart')

    clickButton(container, 'XState v6 JSON')
    await flushMicrotasks()
    expect(container.textContent).toContain('"complete"')

    // Switch to Impact tab and click Open Stack
    clickButton(container, 'Impact', 'tab')
    await flushMicrotasks()
    expect(container.textContent).toContain('Warehouse Transfer App')

    clickButton(container, 'Open Rondo app')
    expect(onOpenStack).toHaveBeenCalledWith('wh-transfer')

    // Switch to Test tab and run dry-run + test suite
    clickButton(container, 'Test', 'tab')
    await flushMicrotasks()
    clickButton(container, 'Start dry run')
    await flushMicrotasks()
    expect(container.querySelector('[title="Local dry-run passed"]')?.textContent).toBe(
      'Local dry-run passed',
    )

    clickButton(container, 'Run all tests locally')
    await flushMicrotasks()
    expect(container.textContent).toMatch(/\d+\/\d+ passed/)

    // Switch to Ops tab
    clickButton(container, 'Ops', 'tab')
    await flushMicrotasks()
    expect(container.textContent).toContain('Scheduled jobs')

    // Click Create stack app handoff
    clickButton(container, 'More')
    await flushMicrotasks()
    clickButton(container, 'Create stack app')
    expect(onCreateStack).toHaveBeenCalledTimes(1)
  })

  it('refuses a stale drop after Ctrl+Z during a drag and keeps Redo available', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={createOfflineStudioClient()} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    const ruleName = await addRuleStep(container)
    root.flush()
    expect(container.textContent).toContain(ruleName)

    stubStageDragRects()
    dragCardToFirstListSlot(container, 'step_lookup_lot')
    expect(document.querySelector('[data-drag-floating="true"]')).not.toBeNull()

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }),
    )
    await flushMicrotasks()
    root.flush()
    expect(redoButton(container).disabled).toBe(false)

    window.dispatchEvent(pointerEvent('pointerup', 50, 160))
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).not.toContain(ruleName)
    expect(redoButton(container).disabled).toBe(false)
    const notice = container.querySelector('[role="status"]')
    expect(notice?.textContent).toContain('Move cancelled')
    expect(notice?.textContent).toContain(
      'The flow changed while you were dragging. The step stayed where it was.',
    )
    expect(container.querySelector('dialog')).toBeNull()
    await waitPastClickSuppression()
  })

  it('keeps every stored field through a cross-branch drag of each valid type and refuses an unknown type on Save', async () => {
    const existingTrue = {
      id: 'existing_true',
      name: 'Existing True',
      type: 'Notification',
      vendorTag: 'existing-true',
      nested: { list: ['t', null, 1] },
    }
    const existingFalse = {
      id: 'existing_false',
      name: 'Existing False',
      type: 'Notification',
      vendorTag: 'existing-false',
      nested: { list: ['f', null, 2] },
    }
    const targetRule = {
      id: 'rule_target',
      name: 'Target Rule',
      type: 'Rule',
      trueActions: [existingTrue],
      falseActions: [existingFalse],
      vendorTag: 'target-rule',
      vendorMeta: { spelling: 'keepMe', flags: [true, null, 3] },
    }
    const rootSibling = {
      id: 'root_sibling',
      name: 'Root Sibling',
      type: 'Notification',
      vendorTag: 'root-sibling',
      nested: { list: ['r', null, 0] },
    }
    const validTypes: readonly {
      readonly id: string
      readonly name: string
      readonly type: string
      readonly subType?: string
    }[] = [
      { id: 'step_data', name: 'Data', type: 'ServiceRequest', subType: 'DATA_REQUEST' },
      { id: 'step_form', name: 'Form', type: 'ServiceRequest', subType: 'FORM_REQUEST' },
      { id: 'step_rule', name: 'Dragged Rule', type: 'Rule' },
      { id: 'step_lex', name: 'Logic Extension', type: 'LogicExtension' },
      { id: 'step_custom', name: 'Custom', type: 'ServiceRequest', subType: 'CUSTOM' },
      { id: 'step_connector', name: 'Connector', type: 'ServiceRequest', subType: 'CONNECTOR' },
      { id: 'step_notify', name: 'Notification', type: 'Notification' },
      { id: 'step_report', name: 'Report', type: 'ServiceRequest', subType: 'REPORT' },
      { id: 'step_message', name: 'Message', type: 'ServiceRequest', subType: 'MESSAGE' },
      { id: 'step_attachment', name: 'Attachment', type: 'ServiceRequest', subType: 'ATTACHMENTS' },
      { id: 'step_watchlist', name: 'Watchlist', type: 'ServiceRequest', subType: 'WATCHLISTS' },
      { id: 'step_xref', name: 'Cross Reference', type: 'CrossReference' },
      { id: 'step_whitelist', name: 'White List', type: 'WhiteList' },
      { id: 'step_orch', name: 'Sub Orchestration', type: 'Orchestration' },
      { id: 'step_pause', name: 'Pause', type: 'Pause' },
    ]
    const validRows = validTypes.map((spec, index) => ({
      ...spec,
      description: `${spec.name} description`,
      transformations: [{ mapFrom: 'Lot', input: `Line${index}`, custom: null }],
      vendorFlag: index % 2 === 0,
      nested: { values: [index, null, `row-${index}`] },
      ...(spec.type === 'Rule' ? { trueActions: [], falseActions: [] } : {}),
    }))
    const unknownRow = {
      id: 'step_unknown',
      name: 'Unknown Future Step',
      type: 'FutureKind',
      transformations: [{ mapFrom: 'Lot', input: 'Line', custom: null }],
      vendorFlag: true,
      nested: { values: ['unknown', null, 42] },
    }

    async function mountW1(rows: readonly Record<string, unknown>[]): Promise<{
      readonly container: HTMLElement
      readonly root: ReturnType<typeof createRoot>
      readonly requests: { readonly url: string; readonly body: Record<string, unknown> }[]
      readonly savedDocs: unknown[]
    }> {
      const name = 'ORCH_W1'
      const base = createOfflineStudioClient()
      const item = {
        componentId: 'orchestration' as const,
        udoType: 'ORCH' as const,
        omwObjectName: name,
        name,
        description: `${name} description`,
        productCode: '41',
        category: 'Warehouse',
        group: 'Shared' as const,
        lifecycle: 'personal' as const,
        updatedAt: '2026-12-15 00:00:00',
        owner: 'JDE_DEV',
      }
      const metaData = {
        name,
        shortDesc: `${name} description`,
        description: `${name} description`,
        productCode: '41',
        orchestrationSteps: rows,
      }
      const readClient = {
        ...base,
        async listComponentTree(componentId: Parameters<typeof base.listComponentTree>[0]) {
          return componentId === 'orchestration' ? [item] : []
        },
        async getSingleUdo(
          udoType: Parameters<typeof base.getSingleUdo>[0],
          omwObjectName: string,
        ) {
          if (omwObjectName !== name) {
            return base.getSingleUdo(udoType, omwObjectName)
          }
          return {
            omwObjectName: name,
            name,
            udoType,
            description: `${name} description`,
            productCode: '41',
            category: 'Warehouse',
            lifecycle: 'personal' as const,
            metaData: structuredClone(metaData),
            rawEnvelope: {},
          }
        },
        async getDependencies() {
          return []
        },
      }
      const requests: { readonly url: string; readonly body: Record<string, unknown> }[] = []
      const liveWrite = createStudioWriteClient({
        allowInsecureHttp: true,
        readClient,
        session: {
          endpoint: 'http://localhost:7077',
          token: 'TOK',
          username: 'JDE',
          environment: 'JDV920',
          role: '*ALL',
        },
        fetch: async (input, init) => {
          const rawBody = init?.body
          requests.push({
            url: String(input),
            body: JSON.parse(typeof rawBody === 'string' ? rawBody : '{}') as Record<
              string,
              unknown
            >,
          })
          return new Response(JSON.stringify({ omwObjectName: name, success: true }), {
            status: 200,
          })
        },
      })
      const savedDocs: unknown[] = []
      const writeClient: StudioWriteClient = {
        ...liveWrite,
        saveUdo: async (udoType, doc, subType, options) => {
          savedDocs.push(doc)
          return liveWrite.saveUdo(udoType, doc, subType, options)
        },
      }
      const container = document.createElement('div')
      document.body.append(container)
      const root = createRoot(container)
      roots.push(root)
      root.render(<OrchestratorStudio studioClient={readClient} studioWriteClient={writeClient} />)
      root.flush()
      await flushMicrotasks()
      root.flush()
      return { container, root, requests, savedDocs }
    }

    async function dragIntoTrueBranch(
      container: HTMLElement,
      root: ReturnType<typeof createRoot>,
      stepId: string,
    ): Promise<void> {
      vi.restoreAllMocks()
      stubStageDragRects()
      const card = container.querySelector<HTMLElement>(`[data-step-id="${stepId}"]`)
      expect(card).not.toBeNull()
      card?.dispatchEvent(pointerEvent('pointerdown', 50, 30))
      window.dispatchEvent(pointerEvent('pointermove', 50, 160))
      window.dispatchEvent(pointerEvent('pointerup', 50, 160))
      await flushMicrotasks()
      root.flush()
    }

    async function saveToStudio(
      container: HTMLElement,
      root: ReturnType<typeof createRoot>,
    ): Promise<void> {
      clickButton(container, 'Lifecycle and publishing')
      await flushMicrotasks()
      root.flush()
      clickButton(container, 'Save to JDV920')
      await flushMicrotasks()
      await flushMicrotasks()
      root.flush()
    }

    const valid = await mountW1([targetRule, ...validRows, rootSibling])
    for (const row of validRows) {
      await dragIntoTrueBranch(valid.container, valid.root, row.id)
    }
    await saveToStudio(valid.container, valid.root)

    expect(valid.requests).toHaveLength(1)
    const posted = JSON.parse(String(valid.requests[0]?.body['metaData'])) as Record<
      string,
      unknown
    >
    const postedSteps = posted['orchestrationSteps'] as Record<string, unknown>[]
    expect(postedSteps.map((row) => row['id'])).toEqual(['rule_target', 'root_sibling'])
    const postedRule = postedSteps[0]
    expect(postedRule).toBeDefined()
    if (!postedRule) {
      throw new Error('Expected posted target rule')
    }
    expect(JSON.stringify({ ...postedRule, trueActions: [] })).toBe(
      JSON.stringify({ ...targetRule, trueActions: [] }),
    )
    const postedTrue = postedRule['trueActions'] as Record<string, unknown>[]
    expect(postedTrue).toHaveLength(1 + validRows.length)
    const postedTrueById = new Map(postedTrue.map((row) => [row['id'], row]))
    expect(JSON.stringify(postedTrueById.get('existing_true'))).toBe(JSON.stringify(existingTrue))
    for (const original of validRows) {
      expect(JSON.stringify(postedTrueById.get(original.id))).toBe(JSON.stringify(original))
    }
    expect(JSON.stringify(postedRule['falseActions'])).toBe(JSON.stringify([existingFalse]))
    expect(JSON.stringify(postedSteps[1])).toBe(JSON.stringify(rootSibling))

    // The read-back never shows the first save, so its claim on ORCH_W1 stays unconfirmed.
    globalThis.localStorage?.clear()
    const unknown = await mountW1([targetRule, unknownRow, rootSibling])
    await dragIntoTrueBranch(unknown.container, unknown.root, 'step_unknown')
    await saveToStudio(unknown.container, unknown.root)

    expect(unknown.requests).toHaveLength(0)
    expect(unknown.savedDocs).toHaveLength(1)
    const savedEnvelope = unknown.savedDocs[0] as {
      readonly rawSnapshot: Record<string, unknown>
    }
    const savedSteps = savedEnvelope.rawSnapshot['orchestrationSteps'] as Record<string, unknown>[]
    expect(savedSteps.map((row) => row['id'])).toEqual(['rule_target', 'root_sibling'])
    const savedRule = savedSteps[0] as Record<string, unknown>
    const savedTrue = savedRule['trueActions'] as Record<string, unknown>[]
    expect(savedTrue.map((row) => row['id'])).toContain('step_unknown')
    expect(JSON.stringify(savedTrue.find((row) => row['id'] === 'step_unknown'))).toBe(
      JSON.stringify(unknownRow),
    )
    expect(JSON.stringify(savedRule['falseActions'])).toBe(JSON.stringify([existingFalse]))
    expect(JSON.stringify(savedSteps[1])).toBe(JSON.stringify(rootSibling))
    expect(unknown.container.textContent).toContain('Unknown Future Step')
    expect(unknown.container.textContent).toContain('Refused to save ORCH payload')
    expect(unknown.container.textContent).toContain('non-native wire discriminator')
  })

  it('shows a plain-language notice when a malformed destination refuses a drop', async () => {
    const base = createOfflineStudioClient()
    const items = await base.listComponentTree('orchestration')
    const first = items[0]
    expect(first).toBeDefined()
    const malformedClient = {
      ...base,
      async getSingleUdo(udoType: Parameters<typeof base.getSingleUdo>[0], id: string) {
        if (id !== first?.omwObjectName) {
          return base.getSingleUdo(udoType, id)
        }
        return {
          omwObjectName: id,
          name: 'ORCH_MalformedBranch',
          udoType: 'ORCH' as const,
          description: 'Malformed branch fixture',
          productCode: '41',
          category: 'Warehouse',
          lifecycle: 'personal' as const,
          metaData: {
            name: 'ORCH_MalformedBranch',
            description: 'Malformed branch fixture',
            productCode: '41',
            orchestrationSteps: [
              { id: 'step_lookup_lot', name: 'Root Step', type: 'Notification' },
              {
                id: 'step_rule_lot_ok',
                name: 'Broken Rule',
                type: 'Rule',
                trueActions: [],
                falseActions: null,
              },
            ],
          },
          rawEnvelope: {},
        }
      },
    }
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={malformedClient} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    const keysInOrder = (): readonly (string | null)[] =>
      Array.from(container.querySelectorAll<HTMLElement>('[data-step-key]')).map((el) =>
        el.getAttribute('data-step-key'),
      )
    const initialKeys = keysInOrder()
    expect(initialKeys).toHaveLength(2)
    const ruleKey = container
      .querySelector<HTMLElement>('[data-step-id="step_rule_lot_ok"]')
      ?.getAttribute('data-step-key')
    const lookupKey = container
      .querySelector<HTMLElement>('[data-step-id="step_lookup_lot"]')
      ?.getAttribute('data-step-key')
    if (ruleKey === undefined || lookupKey === undefined) {
      throw new Error('Expected keys for rule and lookup steps')
    }
    stubStageDragRects()
    const card = container.querySelector<HTMLElement>('[data-step-id="step_lookup_lot"]')
    expect(card).not.toBeNull()
    card?.dispatchEvent(pointerEvent('pointerdown', 50, 30))
    window.dispatchEvent(pointerEvent('pointermove', 50, 160))
    root.flush()

    // The malformed False lane is illegal, so it is never declared; the shown legal target is
    // visible before release instead of a drop being silently refused at commit.
    expect(keysInOrder()).toEqual([ruleKey, lookupKey])
    const shownLookup = container.querySelector<HTMLElement>(`[data-step-key="${lookupKey}"]`)
    expect(shownLookup).not.toBeNull()
    expect(shownLookup?.getAttribute('data-step-id')).toBe('step_lookup_lot')

    window.dispatchEvent(pointerEvent('pointerup', 50, 160))
    await flushMicrotasks()
    root.flush()

    expect(keysInOrder()).toEqual([ruleKey, lookupKey])
    const committedLookup = container.querySelector<HTMLElement>(`[data-step-key="${lookupKey}"]`)
    expect(committedLookup).not.toBeNull()
    expect(container.querySelector('[role="status"]')).toBeNull()
    await waitPastClickSuppression()
  })

  it('commits a fresh drop and keeps the new Rule through one Undo', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={createOfflineStudioClient()} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    const ruleName = await addRuleStep(container)
    root.flush()
    stubStageDragRects()
    dragCardToFirstListSlot(container, 'step_lookup_lot')
    window.dispatchEvent(pointerEvent('pointerup', 50, 160))
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain(ruleName)
    undoButton(container).click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain(ruleName)
    await waitPastClickSuppression()
  })

  it('supports Undo/Redo, transformation mapping, Git bundle export, and Data Request schema lookup', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const onExportGitBundle = vi.fn()
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <OrchestratorStudio
        studioClient={createOfflineStudioClient()}
        onExportGitBundle={onExportGitBundle}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()

    // Open Add Step palette, add a step, then Undo and Redo
    const addStepToggle = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add Step'),
    )
    addStepToggle?.click()
    await flushMicrotasks()
    const addBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('+ Connector'),
    )
    addBtn?.click()
    await flushMicrotasks()
    expect(container.textContent).toContain('Review changes (1)')

    const undoBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Undo',
    )
    undoBtn?.click()
    await flushMicrotasks()
    expect(container.textContent).not.toContain('Review changes (1)')

    const redoBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Redo',
    )
    redoBtn?.click()
    await flushMicrotasks()
    expect(container.textContent).toContain('Review changes (1)')

    // Export Git review bundle
    clickExact(container, 'More')
    await flushMicrotasks()
    const exportBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Export Git review bundle'),
    )
    exportBtn?.click()
    await flushMicrotasks()
    expect(onExportGitBundle).toHaveBeenCalledTimes(1)

    // Switch component family to Data Requests and verify DataRequestEditor auto-loads Table/View schema
    const select = container.querySelector('#orch-component-type') as HTMLSelectElement | null
    expect(select).not.toBeNull()
    if (select) {
      select.value = 'data_request'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Table or view')
    expect(container.textContent).toContain('Save the rows as')
    expect(container.querySelector('[data-data-request-columns]')).not.toBeNull()
    expect(container.textContent).toContain('PQOH')

    // Open Lifecycle and publishing modal, reserve UDO, and inspect OMW checklist
    const lcBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Lifecycle and publishing'),
    )
    lcBtn?.click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Save to EnterpriseOne')

    // The Shared editor behind the dialog has its own Reserve cue, so press the dialog's button.
    const reserveBtn = Array.from(
      container.querySelectorAll<HTMLButtonElement>('dialog button'),
    ).find((b) => b.textContent?.trim() === 'Reserve')
    reserveBtn?.click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Reserved')

    const omwTabBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Promotion checklist'),
    )
    omwTabBtn?.click()
    await flushMicrotasks()
    root.flush()
    const checks = container.querySelector('dialog section[aria-label="Approval checks"]')
    expect(checks?.textContent).toContain('UDO View Security (F00950W)')
    expect(container.querySelector('dialog pre')).toBeNull()
  })

  it('supports variable lineage tracing, 1-click step UDO drill-down + Back breadcrumb, JDE schema peek, Guided Contract Form, and collapsible panes', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={createOfflineStudioClient()} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    // 1. Expand collapsed Inputs ribbon and trace variable lineage on FlowCanvas
    clickButton(container, 'Inputs (6)')
    await flushMicrotasks()
    root.flush()
    const traceBranchBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('BranchPlant'),
    )
    expect(traceBranchBtn).toBeDefined()
    traceBranchBtn?.click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Reads F41021.MCU')

    // 2. Click JDE table footprint chip (F41021) -> opens Dependencies tab with inline JDE Schema Peek
    const f41021Chip = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('F41021'),
    )
    expect(f41021Chip).toBeDefined()
    f41021Chip?.click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('JD Edwards schema for F41021')
    expect(container.textContent).toContain('PQOH')

    // 3. Return to Flow tab, click "Open component" on first step -> drills into Data Request with Back breadcrumb
    clickButton(container, 'Flow', 'tab')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Open component')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('← Back')
    expect(container.textContent).toContain('SREQ_F41021_Availability')

    clickButton(container, '← Back')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('ORCH_InventoryTransfer')

    // 4. Test tab defaults to Guided Form inputs & syncs to Raw JSON
    clickButton(container, 'Test', 'tab')
    await flushMicrotasks()
    root.flush()
    const branchInput = container.querySelector<HTMLInputElement>('#orch-form-input-BranchPlant')
    expect(branchInput).not.toBeNull()

    // 5. Collapse Catalog & Inspector panes for spacious 1000px viewing
    const hideCatalogBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Hide Catalog'),
    )
    hideCatalogBtn?.click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Show Catalog')
  })

  it('renders immediately on getSingleUdo without waiting for getDependencies, caches repeat clicks, and cancels stale switches', async () => {
    const base = createOfflineStudioClient()
    let singleCalls = 0
    const pendingDeps: Array<() => void> = []
    const delayedSingle: Array<() => void> = []
    const items = await base.listComponentTree('orchestration')
    const first = items[0]!
    const second = items[1]!

    const slowDepsClient = {
      ...base,
      async getSingleUdo(udoType: Parameters<typeof base.getSingleUdo>[0], id: string) {
        if (id === first.omwObjectName || id === second.omwObjectName) {
          singleCalls += 1
        }
        const res = await base.getSingleUdo(udoType, id)
        if (id === second.omwObjectName && singleCalls === 2) {
          await new Promise<void>((resolve) => delayedSingle.push(resolve))
        }
        return res
      },
      async getDependencies(udoType: Parameters<typeof base.getDependencies>[0], id: string) {
        const res = await base.getDependencies(udoType, id)
        await new Promise<void>((resolve) => pendingDeps.push(resolve))
        return res
      },
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={slowDepsClient} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    // First UDO rendered immediately even though getDependencies is still unresolved!
    expect(container.textContent).toContain(first.name)
    expect(pendingDeps.length).toBe(1)
    expect(singleCalls).toBe(1)

    // Click second UDO -> loading banner appears immediately while cold getSingleUdo is pending
    clickButton(container, second.name)
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain(`Loading ${second.name}…`)
    expect(singleCalls).toBe(2)

    // Resolve second UDO -> switches immediately without waiting for dependencies
    delayedSingle.shift()?.()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain(second.name)
    expect(container.textContent).not.toContain(`Loading ${second.name}…`)

    // Click back to first UDO -> instant 0-network-call cache hit!
    clickButton(container, first.name)
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain(first.name)
    expect(singleCalls).toBe(2)

    // Drain deferred promises cleanly
    while (pendingDeps.length > 0) {
      pendingDeps.shift()?.()
    }
    await flushMicrotasks()
  })

  it('guards Run live tests behind confirmation, blocks env mismatches, and exports real recorded golden fixtures only after a live run', async () => {
    const invoke = vi.fn<EnterpriseOne['client']['invoke']>(async (_name, _payload, options) => {
      options?.beforeSend?.()
      return { jde__status: 'SUCCESS', DocumentNumber: 'DOC-99812', token: 'secret-live-token' }
    })
    const e1Matching: EnterpriseOne = {
      user: { userId: 'DEV_TEST', environment: 'SANDBOX' },
      client: { invoke, supportsDispatchBarrier: true },
      targetIdentity: 'ais:https://ais.example.invalid/jderest',
    }
    let exportAllowed = false
    const capturedFixtures: SanitizedGoldenFixture[] = []

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <OrchestratorStudio
        studioClient={{
          ...createOfflineStudioClient(),
          mode: 'live',
          endpoint: 'https://ais.example.invalid',
        }}
        enterpriseOne={e1Matching}
        onCaptureGoldenFixture={(fixture, file) => {
          if (!exportAllowed) {
            return { ok: false, detail: 'Download blocked by browser.' }
          }
          capturedFixtures.push(fixture)
          return { ok: true, detail: file.filename }
        }}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()

    // Switch to Test tab
    clickButton(container, 'Test', 'tab')
    await flushMicrotasks()
    root.flush()

    // 1. Export reference response BEFORE any live run refuses to report success
    clickButton(container, 'Export reference response')
    await flushMicrotasks()
    root.flush()
    expect(capturedFixtures.length).toBe(0)
    expect(container.textContent).toContain(
      'Run a live test first to record real response evidence',
    )

    // 2. Run live tests opens confirmation modal instead of firing AIS directly!
    clickButton(container, 'Run live tests')
    await flushMicrotasks()
    root.flush()
    expect(invoke).not.toHaveBeenCalled()
    expect(container.querySelector('dialog')).not.toBeNull()
    expect(container.textContent).toContain('Run live tests now')
    expect(container.textContent).toContain('ORCH_260101001')

    // Cancel modal and verify AIS still wasn't invoked
    clickButton(container, 'Cancel')
    await flushMicrotasks()
    root.flush()
    expect(invoke).not.toHaveBeenCalled()

    // 3. Single Run Live opens confirmation modal, confirms, invokes AIS with deployed name, and records real response
    clickButton(container, 'Run live on SANDBOX')
    await flushMicrotasks()
    root.flush()
    expect(invoke).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Run live now')

    clickButton(container, 'Run live now')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith('ORCH_InventoryTransfer', expect.any(Object), {
      beforeSend: expect.any(Function),
      mode: 'mutation',
    })
    clickButton(container, 'Export reference response')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Could not export golden fixture')
    expect(container.textContent).toContain('Download blocked by browser.')
    expect(container.textContent).not.toContain('Exported sanitized golden fixture')
    exportAllowed = true

    // 4. Now Export reference response succeeds with the REAL recorded response (and redacts secrets!)
    clickButton(container, 'Export reference response')
    await flushMicrotasks()
    root.flush()
    expect(capturedFixtures.length).toBe(1)
    expect(capturedFixtures[0]?.response).toEqual({
      jde__status: 'SUCCESS',
      DocumentNumber: 'DOC-99812',
      token: '[REDACTED]',
    })
    expect(container.textContent).toContain('Exported sanitized golden fixture')
    expect(container.textContent).toContain('orch_260101001.golden-fixture.json')
  })

  it.each(['environment', 'payload', 'discovery'])(
    'refuses confirmation after a change to %s with zero invokes',
    async (drift) => {
      const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
      const catalog = {
        ...createOfflineStudioClient(),
        mode: 'live' as const,
        endpoint: 'https://ais.example.invalid',
      }
      const discovered = [...(await catalog.discoverOrchestrations())]
      const enterpriseOne: EnterpriseOne = {
        user: { userId: 'DEV_TEST', environment: 'SANDBOX' },
        targetIdentity: 'ais:https://ais.example.invalid/jderest',
        client: { supportsDispatchBarrier: true, invoke, discover: async () => discovered },
      }
      const container = document.createElement('div')
      document.body.append(container)
      const root = createRoot(container)
      roots.push(root)
      root.render(<OrchestratorStudio studioClient={catalog} enterpriseOne={enterpriseOne} />)
      root.flush()
      await flushMicrotasks()
      root.flush()
      clickButton(container, 'Test', 'tab')
      await flushMicrotasks()
      root.flush()
      clickButton(container, 'Raw JSON')
      await flushMicrotasks()
      root.flush()
      clickButton(container, 'Run live on SANDBOX')
      await flushMicrotasks()
      root.flush()
      expect(container.textContent).toContain('Run live now')
      expect(invoke).not.toHaveBeenCalled()
      if (drift === 'environment') {
        enterpriseOne.user.environment = 'JPY920'
      } else if (drift === 'payload') {
        const input = container.querySelector<HTMLTextAreaElement>('#orch-contract-payload')!
        input.value = '{"OrderNumber":"changed"}'
        input.dispatchEvent(new Event('input', { bubbles: true }))
      } else {
        discovered.push({
          ...discovered.find((item) => item.name === 'ORCH_InventoryTransfer')!,
          omwObjectName: 'OTHER',
        })
      }
      clickButton(container, 'Run live now')
      await flushMicrotasks()
      root.flush()
      expect(invoke).not.toHaveBeenCalled()
      expect(container.textContent).toContain('Live execution blocked by safety preflight')
    },
  )

  it('blocks live execution when catalog environment does not match EnterpriseOne execution environment', async () => {
    const invoke = vi.fn(async () => ({ jde__status: 'SUCCESS' }))
    const e1Prod: EnterpriseOne = {
      user: { userId: 'PROD_USER', environment: 'JPD920' },
      targetIdentity: 'ais:https://ais.example.invalid/jderest',
      client: { supportsDispatchBarrier: true, invoke },
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <OrchestratorStudio
        studioClient={{
          ...createOfflineStudioClient(),
          mode: 'live',
          endpoint: 'https://ais.example.invalid',
        }}
        enterpriseOne={e1Prod}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()

    clickButton(container, 'Test', 'tab')
    await flushMicrotasks()
    root.flush()

    clickButton(container, 'Run live tests')
    await flushMicrotasks()
    root.flush()
    expect(invoke).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Live execution blocked by safety preflight')
    expect(container.textContent).toContain('does not match execution environment')
  })

  it('retains unconfirmed live mutation outcomes across document switches and blocks duplicate dispatch until reconciled', async () => {
    const pendingInvoke = Promise.withResolvers<Record<string, unknown>>()
    let callCount = 0
    const invoke = vi.fn<EnterpriseOne['client']['invoke']>(async (_name, _payload, options) => {
      options?.beforeSend?.()
      callCount += 1
      if (callCount === 1) {
        return pendingInvoke.promise
      }
      return { jde__status: 'SUCCESS', DocumentNumber: 'DOC-AFTER-RECONCILE' }
    })
    const enterpriseOne: EnterpriseOne = {
      user: { userId: 'DEV_TEST', environment: 'SANDBOX' },
      client: { invoke, supportsDispatchBarrier: true },
      targetIdentity: 'ais:https://ais.example.invalid/jderest',
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <OrchestratorStudio
        studioClient={{
          ...createOfflineStudioClient(),
          mode: 'live',
          endpoint: 'https://ais.example.invalid',
        }}
        enterpriseOne={enterpriseOne}
      />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()

    // Start a live mutation on ORCH_InventoryTransfer
    clickButton(container, 'Test', 'tab')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Run live on SANDBOX')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Run live now')
    await flushMicrotasks()
    root.flush()
    expect(invoke).toHaveBeenCalledTimes(1)

    // Switch to a second document mid-run before the first live call settles
    clickButton(container, 'ORCH_WorkOrderCompletion')
    await flushMicrotasks()
    root.flush()

    // Settle the first document's live mutation with an ambiguous (unknown) reply
    pendingInvoke.resolve({ ok: true })
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('ORCH_InventoryTransfer')
    expect(container.textContent).toMatch(/did not confirm|unconfirmed/i)

    // Switch back to ORCH_InventoryTransfer (reopening the document)
    clickButton(container, 'ORCH_InventoryTransfer')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toMatch(/did not confirm|unconfirmed/i)

    // Attempting duplicate live dispatch on ORCH_InventoryTransfer must be blocked with zero new invokes
    clickButton(container, 'Test', 'tab')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Run live on SANDBOX')
    await flushMicrotasks()
    root.flush()
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('Live execution blocked by safety preflight')

    // Reconcile explicitly and verify a fresh live run can proceed
    clickButton(container, 'Mark reconciled')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Run live on SANDBOX')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Run live now')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    expect(invoke).toHaveBeenCalledTimes(2)
  })

  it('preserves unsaved draft edits across Reserve UDO and sends native component metaData (without orchestrationSteps) on non-ORCH Save', async () => {
    const baseRead = createOfflineStudioClient()
    const cleanReadClient = {
      ...baseRead,
      async getSingleUdo(
        udoType: Parameters<typeof baseRead.getSingleUdo>[0],
        omwObjectName: string,
      ) {
        const res = await baseRead.getSingleUdo(udoType, omwObjectName)
        if (udoType === 'SREQ') {
          const cleanMeta = { ...res.metaData }
          delete cleanMeta['orchestrationSteps']
          delete cleanMeta['inputTypes']
          delete cleanMeta['outputs']
          return { ...res, metaData: cleanMeta }
        }
        return res
      },
    }
    const baseWrite = createOfflineStudioWriteClient()
    const saveCalls: Array<{
      udoType: string
      metaData: Readonly<Record<string, unknown>> | undefined
      tokenProjectName: string | undefined
    }> = []
    const spyWriteClient: StudioWriteClient = {
      ...baseWrite,
      async saveUdo(udoType, doc, subType, options) {
        saveCalls.push({
          udoType,
          metaData: options?.metaData,
          tokenProjectName: options?.tokenProjectName,
        })
        return baseWrite.saveUdo(udoType, doc, subType, options)
      },
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <OrchestratorStudio studioClient={cleanReadClient} studioWriteClient={spyWriteClient} />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()

    // 1. Add an unsaved local step to the orchestration, then Reserve UDO -> draft edit MUST survive!
    clickButton(container, 'Add Step')
    await flushMicrotasks()
    clickButton(container, '+ Report')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Review changes (1)')
    expect(container.textContent).toContain('New Report Step')

    clickButton(container, 'Lifecycle and publishing')
    await flushMicrotasks()
    root.flush()
    clickExact(container, 'Reserve')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Reserved')

    clickButton(container, 'Close')
    await flushMicrotasks()
    root.flush()
    // Unsaved draft step and local-change badge MUST still be present after Reserve!
    expect(container.textContent).toContain('Review changes (1)')
    expect(container.textContent).toContain('New Report Step')

    // 2. Switch to Data Requests (non-ORCH), open Lifecycle and publishing, and Save to Studio
    const select = container.querySelector<HTMLSelectElement>('#orch-component-type')
    expect(select).not.toBeNull()
    if (select) {
      select.value = 'data_request'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Table or view')
    expect(container.textContent).toContain('Save the rows as')

    clickButton(container, 'Lifecycle and publishing')
    await flushMicrotasks()
    root.flush()
    clickExact(container.querySelector<HTMLElement>('dialog')!, 'Reserve')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Save to SANDBOX')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(saveCalls.length).toBe(1)
    expect(saveCalls[0]?.udoType).toBe('SREQ')
    expect(saveCalls[0]?.metaData).toBeDefined()
    expect(saveCalls[0]?.metaData).toHaveProperty('targetName', 'F41021')
    expect(saveCalls[0]?.metaData).not.toHaveProperty('orchestrationSteps')
    expect(saveCalls[0]?.metaData).not.toHaveProperty('inputTypes')
    expect(saveCalls[0]?.metaData).not.toHaveProperty('outputs')
    expect(saveCalls[0]?.tokenProjectName).toContain('PRJ_')
  })

  it('gates unsupported non-ORCH families in read-only inspection mode with write controls disabled', async () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={createOfflineStudioClient()} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    const select = container.querySelector<HTMLSelectElement>('#orch-component-type')
    expect(select).not.toBeNull()
    if (select) {
      expect(select.querySelector('option[value="jet_development"]')?.textContent).toBe(
        'JET Development (inspection only)',
      )
      select.value = 'jet_development'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('JET Development is for inspection only')
    expect(container.querySelector('[title="Inspection only"]')?.textContent).toBe(
      'Inspection only',
    )
    clickButton(container, 'Lifecycle and publishing')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('This component is for inspection only')

    const saveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Save to SANDBOX'),
    )
    const reserveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === 'Reserve',
    )
    expect(saveBtn?.disabled).toBe(true)
    expect(reserveBtn?.disabled).toBe(true)
  })

  it('surfaces baseline conflicts explicitly in UI and resolves via Keep edits or Reset draft', async () => {
    const client = createOfflineStudioClient()
    const items = await client.listComponentTree('orchestration')
    const first = items[0]!
    // Persist a scoped patch draft with an older server baseline fingerprint
    saveScopedDraft({
      scope: {
        serverOrigin: client.endpoint || client.mode,
        environment: client.environment,
        user: 'local',
        componentId: 'orchestration',
        omwObjectName: first.omwObjectName,
      },
      baselineSnapshot: {},
      baseFingerprint: 'stale-fp-v1',
      patches: [{ op: 'set', path: ['description'], value: 'Conflicting local edit' }],
      lifecycle: 'shared',
    })

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={client} />)
    root.flush()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain(
      'Local draft was saved against an older EnterpriseOne snapshot',
    )
    expect(container.textContent).toContain('Baseline conflict')
    expect(container.textContent).toContain('stale-fp-v1')

    // Click "Keep edits on latest baseline" -> conflict clears while local edit remains
    clickButton(container, 'Keep edits on latest baseline')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).not.toContain('Baseline conflict')
    expect(container.textContent).toContain('Review changes (1)')

    // Click "Reset draft" -> edits clear back to server baseline
    clickButton(container, 'More')
    await flushMicrotasks()
    clickButton(container, 'Reset draft')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).not.toContain('Review changes (1)')
  })

  it('supports Start/End canvas selection, uniform non-ORCH Undo/Redo + wire diff, and ticket-gated async lifecycle replies', async () => {
    const baseRead = createOfflineStudioClient()
    const baseWrite = createOfflineStudioWriteClient()
    let resolveDelayedReserve: ((value: StudioWriteResult) => void) | undefined
    const delayedWriteClient: StudioWriteClient = {
      ...baseWrite,
      reserveUdo() {
        return new Promise<StudioWriteResult>((resolve) => {
          resolveDelayedReserve = resolve
        })
      },
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <OrchestratorStudio studioClient={baseRead} studioWriteClient={delayedWriteClient} />,
    )
    root.flush()
    await flushMicrotasks()
    root.flush()

    // 1. Select Start and End nodes on FlowCanvas
    const startBtn = container.querySelector<HTMLButtonElement>('[data-flow-node="start"] button')
    expect(startBtn).not.toBeNull()
    startBtn?.click()
    await flushMicrotasks()
    root.flush()
    expect(startBtn?.getAttribute('aria-pressed')).toBe('true')

    const endBtn = container.querySelector<HTMLButtonElement>('[data-flow-node="end"] button')
    expect(endBtn).not.toBeNull()
    endBtn?.click()
    await flushMicrotasks()
    root.flush()
    expect(endBtn?.getAttribute('aria-pressed')).toBe('true')
    expect(startBtn?.getAttribute('aria-pressed')).toBe('false')

    // 2. Start Reserve UDO on orchestration, close modal & switch family BEFORE Reserve resolves -> stale reply must be ignored!
    clickButton(container, 'Lifecycle and publishing')
    await flushMicrotasks()
    root.flush()
    clickExact(container, 'Reserve')
    await flushMicrotasks()
    clickButton(container, 'Close')
    await flushMicrotasks()
    root.flush()

    const select = container.querySelector<HTMLSelectElement>('#orch-component-type')
    expect(select).not.toBeNull()
    if (select) {
      select.value = 'data_request'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    }
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Table or view')

    // Resolve stale Reserve from the previous orchestration — must NOT overwrite Data Request lifecycle!
    resolveDelayedReserve?.({
      omwObjectName: 'ORCH_260101001',
      lifecycle: 'reserved',
      newFingerprint: 'stale-orch-fp',
      message: 'Reserved stale orchestration',
    })
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Table or view')
    expect(container.textContent).not.toContain('Reserved stale orchestration')

    // 3. Edit a Data Request field, verify the Review changes count + Undo + Redo work uniformly
    const targetInput = container.querySelector<HTMLInputElement>('#dr-target-name')
    expect(targetInput).not.toBeNull()
    if (targetInput) {
      targetInput.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
      targetInput.value = 'F4102'
      targetInput.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((resolve) => setTimeout(resolve, 220))
      root.flush()
      const option = Array.from(container.querySelectorAll<HTMLElement>('[role="option"]')).find(
        (el) => el.textContent?.trim() === 'F4102',
      )
      expect(option).toBeDefined()
      option?.click()
    }
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Review changes (1)')

    // Check Diff & Source shows exact wire diff for Data Request
    clickButton(container, 'Diff & Source', 'tab')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('targetName')
    expect(container.textContent).toContain('"F4102"')

    // Switch back to Editor, Undo, and confirm local change clears
    clickButton(container, 'Editor', 'tab')
    await flushMicrotasks()
    root.flush()
    const undoBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === 'Undo',
    )
    expect(undoBtn?.disabled).toBe(false)
    undoBtn?.click()
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).not.toContain('Review changes (1)')
  })
})

describe('Impact map in Orchestrator Studio', () => {
  const roots: { dispose(): void }[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    document.body.replaceChildren()
    localStorage.clear()
  })

  async function openMap(): Promise<HTMLElement> {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(<OrchestratorStudio initialTab="impact" stacks={SAMPLE_STACKS} />)
    await flushMicrotasks()
    const map = container.querySelector<HTMLElement>(
      'section[aria-labelledby="impact-map-question"]',
    )
    expect(map).not.toBeNull()
    return map!
  }

  it('opens the sample on everything it touches, then lists what a change to its rule reaches', async () => {
    const map = await openMap()
    expect(map.querySelector('h2')?.textContent).toBe('What this orchestration touches')
    expect(map.querySelector('[aria-pressed="true"]')).toBeNull()
    expect(map.querySelector('[aria-live]')?.textContent).toContain(
      '4 steps · 3 JD Edwards objects · Writes 2 · Reads 1 · 3 callers',
    )
    // The map and the card below it count the same objects.
    expect(map.parentElement?.textContent).toContain('JD Edwards objects used (3)')
    Array.from(map.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Enough quantity?'))
      ?.click()
    await flushMicrotasks()
    expect(map.querySelector('h2')?.textContent).toBe('What breaks if I change this?')
    expect(map.querySelector('[aria-pressed="true"]')?.textContent).toContain('Enough quantity?')
    expect(map.querySelector('[aria-live]')?.textContent).toContain(
      '2 later steps · 2 of 3 JD Edwards objects · 3 callers',
    )
    const callers = map.querySelector('ul[aria-label="Used by"]')?.textContent
    for (const name of ['Lot transfer', 'Line 3 staging', 'Nightly restock', 'Trail stops here']) {
      expect(callers).toContain(name)
    }
  })

  it('asks again when another step is selected', async () => {
    const map = await openMap()
    const alert = Array.from(map.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Alert the lead'),
    )
    alert?.click()
    await flushMicrotasks()
    expect(map.querySelector('[aria-pressed="true"]')?.textContent).toContain('Alert the lead')
    expect(map.querySelector('[aria-live]')?.textContent).toContain(
      '0 later steps · 0 of 3 JD Edwards objects · 3 callers',
    )
  })
})

describe('OrchestratorStudio CAS draft persistence', () => {
  const roots: { dispose(): void }[] = []
  let restoreLocks: (() => void) | undefined

  beforeEach(() => {
    restoreLocks = installTestWebLocks()
  })

  afterEach(() => {
    restoreLocks?.()
    restoreLocks = undefined
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    vi.restoreAllMocks()
    document.body.replaceChildren()
    globalThis.localStorage?.clear()
  })

  function offlineFirstScope(omwObjectName: string): DraftScope {
    return {
      serverOrigin: 'offline://studio-sandbox',
      environment: 'SANDBOX',
      user: 'local',
      componentId: 'orchestration',
      omwObjectName,
    }
  }

  function spyCasKv(inner: CasKv) {
    const casCalls: Array<{
      readonly key: string
      readonly expectedRevision: string | null
      readonly value: string | null
      readonly committedRevision: string | null | undefined
    }> = []
    const kv: CasKv = {
      get: (key) => inner.get(key),
      list: (prefix) => inner.list(prefix),
      async cas(key, expectedRevision, value, options) {
        const result = await inner.cas(key, expectedRevision, value, options)
        casCalls.push({
          key,
          expectedRevision,
          value,
          committedRevision: result.status === 'committed' ? result.revision : undefined,
        })
        return result
      },
    }
    return { kv, casCalls }
  }

  it('detects CAS draft conflicts across two Studio sessions sharing a CasKv without overwriting the newer draft', async () => {
    const sharedCasKv = createMemoryCasKv()
    const clientA = createOfflineStudioClient()
    const clientB = createOfflineStudioClient()
    const first = (await clientA.listComponentTree('orchestration'))[0]!
    const scope = offlineFirstScope(first.omwObjectName)
    const storageKey = buildScopedDraftStorageKey(scope)

    const containerA = document.createElement('div')
    const containerB = document.createElement('div')
    document.body.append(containerA, containerB)
    const rootA = createRoot(containerA)
    const rootB = createRoot(containerB)
    roots.push(rootA, rootB)

    rootA.render(<OrchestratorStudio studioClient={clientA} draftCasKv={sharedCasKv} />)
    rootB.render(<OrchestratorStudio studioClient={clientB} draftCasKv={sharedCasKv} />)
    rootA.flush()
    rootB.flush()
    await flushMicrotasks()
    await flushMicrotasks()
    rootA.flush()
    rootB.flush()

    // Tab A edits and saves -> advances revision from null to revA
    clickButton(containerA, 'Add Step')
    await flushMicrotasks()
    clickButton(containerA, '+ Report')
    await flushMicrotasks()
    rootA.flush()
    clickButton(containerA, 'Save draft')
    await flushMicrotasks()
    rootA.flush()

    expect(containerA.textContent).toContain('Saved local draft')
    const afterA = sharedCasKv.snapshotRaw(storageKey)
    expect(afterA).not.toBeNull()
    expect(afterA?.value).toContain('New Report Step')

    // Tab B edits with stale revision (null) and attempts Save draft -> CAS conflict, Tab A's draft preserved
    clickButton(containerB, 'Add Step')
    await flushMicrotasks()
    clickButton(containerB, '+ Rule')
    await flushMicrotasks()
    rootB.flush()
    clickButton(containerB, 'Save draft')
    await flushMicrotasks()
    rootB.flush()

    expect(containerB.textContent).toContain('Local draft conflict')
    expect(containerB.textContent).toContain('A newer draft revision was saved for this scope')
    expect(containerB.textContent).not.toContain('Saved local draft')
    const afterB = sharedCasKv.snapshotRaw(storageKey)
    expect(afterB).toEqual(afterA)
    expect(afterB?.value).toContain('New Report Step')
    expect(afterB?.value).not.toContain('New Rule Step')

    // Tab A can still save a subsequent edit using its updated tracked revision (Add Step tray is still open)
    clickButton(containerA, '+ Rule')
    await flushMicrotasks()
    rootA.flush()
    clickButton(containerA, 'Save draft')
    await flushMicrotasks()
    rootA.flush()

    const afterA2 = sharedCasKv.snapshotRaw(storageKey)
    expect(afterA2).not.toBeNull()
    expect(afterA2?.revision).not.toBe(afterA?.revision)
    expect(afterA2?.value).toContain('New Rule Step')
  })

  it('surfaces corrupt CAS drafts on load and recovers cleanly via Reset Draft or Save Draft using the corrupt revision', async () => {
    const client = createOfflineStudioClient()
    const first = (await client.listComponentTree('orchestration'))[0]!
    const scope = offlineFirstScope(first.omwObjectName)
    const storageKey = buildScopedDraftStorageKey(scope)

    // Path 1: Clear corrupt draft via Reset draft using its CAS revision
    const kvReset = createMemoryCasKv()
    const seededReset = kvReset.seedRaw(storageKey, '{corrupt-json')
    const resetSpy = spyCasKv(kvReset)
    const containerReset = document.createElement('div')
    document.body.append(containerReset)
    const rootReset = createRoot(containerReset)
    roots.push(rootReset)

    rootReset.render(<OrchestratorStudio studioClient={client} draftCasKv={resetSpy.kv} />)
    rootReset.flush()
    await flushMicrotasks()
    await flushMicrotasks()
    rootReset.flush()

    expect(containerReset.textContent).toContain('Saved local draft could not be loaded')
    expect(containerReset.textContent).toContain('JSON is malformed')

    clickButton(containerReset, 'More')
    await flushMicrotasks()
    clickButton(containerReset, 'Reset draft')
    await flushMicrotasks()
    rootReset.flush()

    expect(resetSpy.casCalls).toEqual([
      expect.objectContaining({
        key: storageKey,
        expectedRevision: seededReset.revision,
        value: null,
      }),
    ])
    expect(kvReset.snapshotRaw(storageKey)).toBeNull()
    expect(containerReset.textContent).not.toContain('Saved local draft could not be loaded')

    // Path 2: Overwrite corrupt draft via Save draft using its CAS revision
    const kvOverwrite = createMemoryCasKv()
    const seededOverwrite = kvOverwrite.seedRaw(storageKey, '{also-corrupt')
    const overwriteSpy = spyCasKv(kvOverwrite)
    const containerOverwrite = document.createElement('div')
    document.body.append(containerOverwrite)
    const rootOverwrite = createRoot(containerOverwrite)
    roots.push(rootOverwrite)

    rootOverwrite.render(
      <OrchestratorStudio
        studioClient={createOfflineStudioClient()}
        draftCasKv={overwriteSpy.kv}
      />,
    )
    rootOverwrite.flush()
    await flushMicrotasks()
    await flushMicrotasks()
    rootOverwrite.flush()

    expect(containerOverwrite.textContent).toContain('Saved local draft could not be loaded')
    clickButton(containerOverwrite, 'Add Step')
    await flushMicrotasks()
    clickButton(containerOverwrite, '+ Rule')
    await flushMicrotasks()
    rootOverwrite.flush()
    clickButton(containerOverwrite, 'Save draft')
    await flushMicrotasks()
    rootOverwrite.flush()

    expect(overwriteSpy.casCalls).toHaveLength(1)
    expect(overwriteSpy.casCalls[0]?.expectedRevision).toBe(seededOverwrite.revision)
    expect(overwriteSpy.casCalls[0]?.value).not.toBeNull()
    const inspected = await createScopedDraftCasStore(kvOverwrite).inspect(scope)
    expect(inspected.status).toBe('ok')
    if (inspected.status === 'ok') {
      expect(inspected.revision).not.toBe(seededOverwrite.revision)
      expect(inspected.draft.patches.length).toBeGreaterThan(0)
    }
    expect(containerOverwrite.textContent).toContain('Saved local draft')
  })

  it('warns about unreadable saved drafts and still badges services with valid drafts', async () => {
    const client = createOfflineStudioClient()
    const [, second] = await client.listComponentTree('orchestration')
    const scope = offlineFirstScope(second!.omwObjectName)
    const kv = createMemoryCasKv()
    const saved = await createScopedDraftCasStore(kv).save(
      { scope, baselineSnapshot: {}, baseFingerprint: 'fp', patches: [] },
      { ifMatch: null },
    )
    expect(saved.ok).toBe(true)
    const brokenKey = buildScopedDraftStorageKey(offlineFirstScope('ORCH_BROKEN'))
    const broken = kv.seedRaw(brokenKey, '{corrupt-json')
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)

    root.render(<OrchestratorStudio studioClient={client} draftCasKv={kv} />)
    root.flush()
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(container.textContent).toContain('Some saved local drafts could not be read')
    expect(container.textContent).toContain(
      'ORCH_BROKEN: The saved local draft could not be read because its JSON is malformed.',
    )
    clickButton(container, 'Show Catalog')
    await flushMicrotasks()
    root.flush()
    const badged = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes(second!.name),
    )
    expect(badged?.textContent).toContain('Draft')
    expect(kv.snapshotRaw(brokenKey)).toEqual(broken)

    clickExact(container, 'Dismiss')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).not.toContain('Some saved local drafts could not be read')
  })

  it('routes Reserve, Unreserve, Publish, and Save to Studio draft updates through createScopedDraftCasStore with tracked revisions', async () => {
    const kv = createMemoryCasKv()
    const { kv: spyKv, casCalls } = spyCasKv(kv)
    const baseClient = createOfflineStudioClient()
    const client = {
      ...baseClient,
      getActionSecurity: async (udoType: Parameters<typeof baseClient.getActionSecurity>[0]) => ({
        ...(await baseClient.getActionSecurity(udoType)),
        publishAuthority: true,
      }),
    }
    const writeClient = createOfflineStudioWriteClient()
    const first = (await client.listComponentTree('orchestration'))[0]!
    const scope = offlineFirstScope(first.omwObjectName)
    const inspectLifecycle = async (target: DraftScope) => {
      const inspected = await createScopedDraftCasStore(kv).inspect(target)
      return inspected.status === 'ok' ? inspected.draft.lifecycle : undefined
    }

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    const settle = async () => {
      await flushMicrotasks()
      await flushMicrotasks()
      root.flush()
    }
    const modal = () => {
      const dialog = container.querySelector<HTMLElement>('dialog')
      expect(dialog).not.toBeNull()
      return dialog!
    }

    root.render(
      <OrchestratorStudio
        studioClient={client}
        studioWriteClient={writeClient}
        draftCasKv={spyKv}
      />,
    )
    root.flush()
    await settle()

    // 1. Save draft (null -> rev1)
    clickButton(container, 'Add Step')
    await flushMicrotasks()
    clickButton(container, '+ Report')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Save draft')
    await flushMicrotasks()
    root.flush()
    const rev1 = casCalls[0]!.committedRevision
    expect(casCalls[0]!.expectedRevision).toBeNull()
    expect(rev1).toEqual(expect.any(String))

    // 2. Reserve -> preserveAcrossLifecycle with ifMatch: rev1 -> rev2
    clickButton(container, 'Lifecycle and publishing')
    await flushMicrotasks()
    root.flush()
    clickExact(modal(), 'Reserve')
    await settle()
    const rev2 = casCalls[1]!.committedRevision
    expect(casCalls[1]!.expectedRevision).toBe(rev1)
    expect(rev2).toEqual(expect.any(String))
    expect(rev2).not.toBe(rev1)
    expect(await inspectLifecycle(scope)).toBe('reserved')

    // 3. Unreserve -> preserveAcrossLifecycle with ifMatch: rev2 -> rev3 (becomes personal)
    clickExact(modal(), 'Unreserve')
    await settle()
    const rev3 = casCalls[2]!.committedRevision
    expect(casCalls[2]!.expectedRevision).toBe(rev2)
    expect(rev3).toEqual(expect.any(String))
    expect(rev3).not.toBe(rev2)
    expect(await inspectLifecycle(scope)).toBe('personal')

    // 4. Request Publication -> preserveAcrossLifecycle with ifMatch: rev3 -> rev4
    const noteInput = modal().querySelector<HTMLInputElement>('#lc-approver-note')!
    expect(noteInput).not.toBeNull()
    noteInput.value = 'Ready for review'
    noteInput.dispatchEvent(new Event('input', { bubbles: true }))
    await flushMicrotasks()
    root.flush()
    clickButton(modal(), 'Request publication')
    await settle()
    const rev4 = casCalls[3]!.committedRevision
    expect(casCalls[3]!.expectedRevision).toBe(rev3)
    expect(rev4).toEqual(expect.any(String))
    expect(await inspectLifecycle(scope)).toBe('pendingApproval')

    // 5. Switch to a reserved orchestration (ORCH_WorkOrderCompletion), save draft, then Save to Studio -> CAS delete
    clickButton(modal(), 'Close')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Show Catalog')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'WorkOrderCompletion')
    await settle()
    const secondKey = buildScopedDraftStorageKey(offlineFirstScope('ORCH_260101002'))
    clickButton(container, '+ Rule')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Save draft')
    await flushMicrotasks()
    root.flush()
    const rev5 = casCalls[4]!.committedRevision
    expect(casCalls[4]!.key).toBe(secondKey)
    expect(casCalls[4]!.expectedRevision).toBeNull()
    expect(rev5).toEqual(expect.any(String))

    clickButton(container, 'Lifecycle and publishing')
    await flushMicrotasks()
    root.flush()
    clickButton(modal(), 'Save to SANDBOX')
    await settle()
    expect(casCalls[5]!.key).toBe(secondKey)
    expect(casCalls[5]!.expectedRevision).toBe(rev5)
    expect(casCalls[5]!.value).toBeNull()
    expect(kv.snapshotRaw(secondKey)).toBeNull()
  })
})
