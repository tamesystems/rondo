// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { JARGON_SERVICE, type EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import type { StackSpec } from '@tamesystems/rondo-stacks'

import { createScopedAsyncGuard } from './document-revision.ts'
import { createHistory, pushHistory, replaceHistoryPresent, undoHistory } from './history.ts'
import { reconcileSelectionAfterSpecChange } from './studio-helpers.ts'
import { VisualStudio } from './VisualStudio.tsx'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
const insertRuleDesc = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'insertRule')
const originalInsertRule = insertRuleDesc?.value as
  | ((this: CSSStyleSheet, rule: string, index?: number) => number)
  | undefined
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return originalInsertRule ? originalInsertRule.call(this, rule, index) : 0
  } catch {
    return 0
  }
}

interface Deferred<T> {
  readonly promise: Promise<T>
  readonly resolve: (value: T) => void
  readonly reject: (reason?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushUi(): Promise<void> {
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 15))
}

function baseSpec(id = 'stack-a', title = 'Stack Alpha'): StackSpec {
  return {
    version: 1,
    meta: { id, title },
    initialCard: 'card-a',
    initialState: { query: '' },
    orchestrations: {},
    cards: [
      {
        id: 'card-a',
        title: 'Card Alpha',
        blocks: [
          {
            kind: 'form',
            id: 'form-a',
            columns: 2,
            fields: [
              {
                id: 'fld-1',
                label: 'Item Number',
                stateKey: 'query',
                kind: 'text',
              },
            ],
            actions: [
              {
                id: 'btn-1',
                label: 'Search',
                variant: 'primary',
                actions: [],
              },
            ],
          },
          {
            kind: 'table',
            id: 'tbl-a',
            title: 'Items',
            rowsPath: 'rows',
            columns: [
              { key: 'LITM', label: 'Item' },
              { key: 'DSC1', label: 'Description' },
            ],
          },
        ],
      },
      {
        id: 'card-b',
        title: 'Card Beta',
        blocks: [],
      },
    ],
  }
}

function findButton(container: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((btn) =>
    btn.textContent?.includes(text),
  )
}

function findButtonByAria(container: ParentNode, label: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (btn) => btn.getAttribute('aria-label') === label,
  )
}

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, { clientX, clientY, button, bubbles: true, cancelable: true })
}

function rectOf(left: number, top = 100, width = 80, height = 32): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect
}

function stubCardDragRects(): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const key = this.dataset?.['dragId']
    if (key === 'card:card-a' || key === 'card:card-b') {
      const parent = this.parentElement
      const siblings = parent
        ? Array.from(parent.querySelectorAll<HTMLElement>('[data-drag-id^="card:"]'))
        : []
      const idx = Math.max(0, siblings.indexOf(this))
      return rectOf((idx + 1) * 100, 100, 80, 32)
    }
    return rectOf(0, 0, 600, 400)
  })
}

function mountControlledStudio(
  initialSpec: StackSpec,
  options: {
    readonly enterpriseOne?: EnterpriseOne
    readonly initialPanel?: 'outline' | 'preflight' | 'history'
  } = {},
) {
  const { client } = createFakeOrchestrationClient(() => ({}))
  const enterpriseOne: EnterpriseOne = options.enterpriseOne ?? {
    client,
    user: { userId: 'REV_TEST', environment: 'JDV920' },
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  let latestSpec = initialSpec
  const onChange = vi.fn<(next: StackSpec) => void>()

  const render = (nextSpec: StackSpec) => {
    latestSpec = nextSpec
    root.render(
      <VisualStudio
        spec={nextSpec}
        enterpriseOne={enterpriseOne}
        initialPanel={options.initialPanel}
        onChange={(updated) => {
          onChange(updated)
          render(updated)
        }}
      />,
    )
    root.flush()
  }

  render(initialSpec)
  return {
    container,
    root,
    onChange,
    getSpec: () => latestSpec,
    rerender: render,
    dispose: () => {
      root.dispose()
      container.remove()
    },
  }
}

describe('Studio Slice 3A-2: unified revision guard, unified history, and copy-toast undo safety', () => {
  const cleanups: (() => void)[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    for (const fn of cleanups.splice(0)) {
      fn()
    }
    document.body.innerHTML = ''
  })

  async function triggerGenerateCard(
    studio: ReturnType<typeof mountControlledStudio>,
  ): Promise<void> {
    const addOrchBtn = findButton(studio.container, '+ Add')
    expect(addOrchBtn).toBeDefined()
    addOrchBtn?.click()
    studio.root.flush()
    await flushUi()
    studio.root.flush()

    const discoverBtn = findButton(studio.container, 'Discover')
    if (discoverBtn) {
      discoverBtn.click()
      await flushUi()
      studio.root.flush()
    }
    const orchItem = findButton(studio.container, 'ORCH_GEN_ITEM')
    expect(orchItem).toBeDefined()
    orchItem?.click()
    studio.root.flush()

    const generateBtn = findButton(studio.container, 'Generate card')
    expect(generateBtn).toBeDefined()
    generateBtn?.click()
    studio.root.flush()
  }

  function makeJargonEnterpriseOne(
    jargonDeferred: Deferred<Record<string, unknown>>,
  ): EnterpriseOne {
    return {
      user: { userId: 'REV_TEST', environment: 'JDV920' },
      client: {
        async invoke() {
          return { jde__status: 'SUCCESS' }
        },
        async discover() {
          return [
            {
              name: 'ORCH_GEN_ITEM',
              description: 'Lookup Item',
              inputFormat: 'JDE Standard',
              inputs: [{ name: 'LITM', type: 'String' }],
            },
          ]
        },
        callAISService(service) {
          if (service === JARGON_SERVICE) {
            return jargonDeferred.promise
          }
          return Promise.resolve({})
        },
      },
    }
  }

  it('AT1: discards stale onGenerateCard after stack edit, stack switch, or unmount and surfaces notice when mounted', async () => {
    // 1a. Stack edited while jargon lookup is in flight
    const deferredEdit = createDeferred<Record<string, unknown>>()
    const studio1 = mountControlledStudio(baseSpec('stack-a', 'Original Title'), {
      enterpriseOne: makeJargonEnterpriseOne(deferredEdit),
      initialPanel: 'outline',
    })
    cleanups.push(studio1.dispose)

    await triggerGenerateCard(studio1)
    const renamedSpec: StackSpec = {
      ...studio1.getSpec(),
      meta: { ...studio1.getSpec().meta, title: 'Renamed Before Jargon' },
    }
    studio1.rerender(renamedSpec)

    deferredEdit.resolve({ requestedItems: [{ szDict: 'LITM', colTitle: '2nd Item Number' }] })
    await flushUi()
    studio1.root.flush()

    expect(studio1.onChange).not.toHaveBeenCalled()
    expect(studio1.getSpec().meta.title).toBe('Renamed Before Jargon')
    expect(studio1.getSpec().cards).toHaveLength(2)
    const toast1 = studio1.container.querySelector('[data-studio-undo-toast="true"]')
    expect(toast1).not.toBeNull()
    expect(findButton(toast1!, 'Undo')).toBeUndefined()

    // 1b. Switched to another stack while jargon lookup is in flight
    const deferredSwitch = createDeferred<Record<string, unknown>>()
    const studio2 = mountControlledStudio(baseSpec('stack-a', 'Stack Alpha'), {
      enterpriseOne: makeJargonEnterpriseOne(deferredSwitch),
      initialPanel: 'outline',
    })
    cleanups.push(studio2.dispose)

    await triggerGenerateCard(studio2)
    studio2.rerender(baseSpec('stack-b', 'Stack Beta'))

    deferredSwitch.resolve({ requestedItems: [{ szDict: 'LITM', colTitle: '2nd Item Number' }] })
    await flushUi()
    studio2.root.flush()

    expect(studio2.onChange).not.toHaveBeenCalled()
    expect(studio2.getSpec().meta.id).toBe('stack-b')
    expect(studio2.getSpec().cards).toHaveLength(2)
    expect(studio2.container.querySelector('[data-studio-undo-toast="true"]')).not.toBeNull()

    // 1c. Unmounted before jargon lookup resolves
    const deferredUnmount = createDeferred<Record<string, unknown>>()
    const studio3 = mountControlledStudio(baseSpec('stack-a', 'Stack Alpha'), {
      enterpriseOne: makeJargonEnterpriseOne(deferredUnmount),
      initialPanel: 'outline',
    })
    await triggerGenerateCard(studio3)
    studio3.dispose()

    deferredUnmount.resolve({ requestedItems: [{ szDict: 'LITM', colTitle: '2nd Item Number' }] })
    await flushUi()
    expect(studio3.onChange).not.toHaveBeenCalled()
  })

  it('AT2: clears dragPreviewSpec and activeDragId immediately on stack switch or revision advance mid-drag and ignores subsequent drag callbacks', () => {
    stubCardDragRects()
    const specA = baseSpec('stack-a', 'Stack Alpha')
    const studio = mountControlledStudio(specA)
    cleanups.push(studio.dispose)

    const pillA = studio.container.querySelector<HTMLElement>('[data-drag-id="card:card-a"]')
    expect(pillA).not.toBeNull()
    pillA?.dispatchEvent(pointerEvent('pointerdown', 120, 110))
    window.dispatchEvent(pointerEvent('pointermove', 220, 110))
    studio.root.flush()

    // Drag preview is active for stack-a; now switch to stack-b mid-drag
    const specB: StackSpec = {
      version: 1,
      meta: { id: 'stack-b', title: 'Stack Gamma Doc' },
      initialCard: 'card-g',
      initialState: {},
      orchestrations: {},
      cards: [{ id: 'card-g', title: 'Card Gamma', blocks: [] }],
    }
    studio.rerender(specB)

    // Canvas must immediately show Stack Gamma Doc / Card Gamma, never Stack Alpha's dragPreviewSpec
    expect(studio.container.textContent).toContain('Stack Gamma Doc')
    expect(studio.container.textContent).not.toContain('Card Alpha')
    expect(studio.container.querySelector('[data-drag-active="true"]')).toBeNull()

    // Subsequent pointermove / pointerup from the old drag must not repaint Stack Alpha or commit
    window.dispatchEvent(pointerEvent('pointermove', 120, 110))
    window.dispatchEvent(pointerEvent('pointerup', 120, 110))
    studio.root.flush()
    expect(studio.container.textContent).toContain('Stack Gamma Doc')
    expect(studio.container.textContent).not.toContain('Card Alpha')
    expect(studio.onChange).not.toHaveBeenCalled()

    // Same-document revision advance mid-drag also clears drag preview and ignores further pointermove
    studio.rerender(specA)
    const pillA2 = studio.container.querySelector<HTMLElement>('[data-drag-id="card:card-a"]')
    pillA2?.dispatchEvent(pointerEvent('pointerdown', 120, 110))
    window.dispatchEvent(pointerEvent('pointermove', 220, 110))
    studio.root.flush()

    const editedA: StackSpec = {
      ...specA,
      meta: { ...specA.meta, title: 'Stack Alpha Mid-Drag Edit' },
    }
    studio.rerender(editedA)
    expect(studio.container.textContent).toContain('Stack Alpha Mid-Drag Edit')
    expect(studio.container.querySelector('[data-drag-active="true"]')).toBeNull()

    window.dispatchEvent(pointerEvent('pointermove', 220, 110))
    studio.root.flush()
    expect(studio.container.textContent).toContain('Stack Alpha Mid-Drag Edit')
    window.dispatchEvent(pointerEvent('pointerup', 220, 110))
    studio.root.flush()
    expect(studio.onChange).not.toHaveBeenCalled()
  })

  it('AT3: clears stale scriptFindings immediately when script is edited or stack switches to another non-empty script while lint is pending', async () => {
    const badScriptSpec: StackSpec = {
      ...baseSpec('stack-script-a', 'Bad Script Stack'),
      scripts: {
        broken: {
          label: 'Broken helper',
          mutates: false,
          code: 'if (',
        },
      },
    }
    const studio = mountControlledStudio(badScriptSpec, { initialPanel: 'preflight' })
    cleanups.push(studio.dispose)

    await vi.waitFor(() => {
      studio.root.flush()
      expect(studio.container.textContent).toContain('Broken helper')
    })

    // Switch to another stack with a different non-empty valid script
    const goodScriptSpec: StackSpec = {
      ...baseSpec('stack-script-b', 'Clean Script Stack'),
      scripts: {
        clean: {
          label: 'Clean helper',
          mutates: false,
          code: "setState('ok', true)",
        },
      },
    }
    studio.rerender(goodScriptSpec)
    // Open preflight immediately synchronously BEFORE async lintStackScripts settles
    const preflightBtn = Array.from(studio.container.querySelectorAll('button')).find((btn) =>
      btn.getAttribute('aria-label')?.startsWith('Safety preflight:'),
    )
    expect(preflightBtn).toBeDefined()
    expect(preflightBtn?.getAttribute('aria-label')).not.toContain('error')
    preflightBtn?.click()
    studio.root.flush()
    expect(studio.container.textContent).not.toContain('Broken helper')

    await flushUi()
    studio.root.flush()
    expect(studio.container.textContent).not.toContain('Broken helper')

    // Also verify editing a broken script on the SAME stack clears stale scriptFindings immediately
    studio.rerender(badScriptSpec)
    await vi.waitFor(() => {
      studio.root.flush()
      const btn = Array.from(studio.container.querySelectorAll('button')).find((b) =>
        b.getAttribute('aria-label')?.startsWith('Safety preflight:'),
      )
      expect(btn?.getAttribute('aria-label')).toContain('1 error')
    })

    const fixedSameStackSpec: StackSpec = {
      ...badScriptSpec,
      scripts: {
        broken: {
          label: 'Broken helper',
          mutates: false,
          code: "setState('fixed', true)",
        },
      },
    }
    studio.rerender(fixedSameStackSpec)
    const preflightAfterFix = Array.from(studio.container.querySelectorAll('button')).find((b) =>
      b.getAttribute('aria-label')?.startsWith('Safety preflight:'),
    )
    expect(preflightAfterFix?.getAttribute('aria-label')).not.toContain('1 error')
    await flushUi()
    studio.root.flush()
    expect(preflightAfterFix?.getAttribute('aria-label')).not.toContain('1 error')
  })

  it('AT5: clears abandoned redo future on same-ID external sync and reconciles selection and activeCardId on undo/redo/jump/commit', () => {
    const spec = baseSpec('stack-hist', 'History Stack')
    const studio = mountControlledStudio(spec)
    cleanups.push(studio.dispose)

    // Add a card (activeCardId and selection move to the new card)
    const addCardBtn = findButton(studio.container, '+ Card')
    expect(addCardBtn).toBeDefined()
    addCardBtn?.click()
    studio.root.flush()
    expect(studio.getSpec().cards).toHaveLength(3)
    const addedCardId = studio.getSpec().cards[2]!.id

    // Undo removing the newly added card -> Redo is enabled, selection reconciles away from vanished card
    const undoBtn = findButtonByAria(studio.container, 'Undo last change')
    const redoBtn = findButtonByAria(studio.container, 'Redo change')
    expect(undoBtn?.disabled).toBe(false)
    undoBtn?.click()
    studio.root.flush()
    expect(studio.getSpec().cards).toHaveLength(2)
    expect(redoBtn?.disabled).toBe(false)
    // Selection must have reconciled to stack (not dangling on vanished card)
    expect(studio.container.textContent).not.toContain(addedCardId)

    // Parent passes a different spec with the SAME meta.id while future redo branch is non-empty
    const externalSync: StackSpec = {
      ...spec,
      meta: { ...spec.meta, title: 'External Synced Title' },
    }
    studio.rerender(externalSync)

    // Abandoned redo branch MUST be cleared so Redo is disabled and cannot resurrect the 3rd card
    const redoBtnAfter = findButtonByAria(studio.container, 'Redo change')
    expect(redoBtnAfter?.disabled).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true }))
    studio.root.flush()
    expect(studio.getSpec().cards).toHaveLength(2)
    expect(studio.getSpec().meta.title).toBe('External Synced Title')

    // Reconcile selection validates all selection kinds and falls back to surviving parent card or stack
    expect(
      reconcileSelectionAfterSpecChange(spec, {
        kind: 'block',
        cardId: 'card-a',
        blockId: 'missing-blk',
      }),
    ).toEqual({ kind: 'card', cardId: 'card-a' })
    expect(
      reconcileSelectionAfterSpecChange(spec, {
        kind: 'column',
        cardId: 'card-a',
        tableId: 'tbl-a',
        columnKey: 'MISSING_COL',
      }),
    ).toEqual({ kind: 'card', cardId: 'card-a' })
    expect(
      reconcileSelectionAfterSpecChange(spec, {
        kind: 'card',
        cardId: 'deleted-card',
      }),
    ).toEqual({ kind: 'stack' })
    expect(
      reconcileSelectionAfterSpecChange(spec, {
        kind: 'orchestration',
        key: 'deleted-orch',
      }),
    ).toEqual({ kind: 'stack' })
    expect(
      reconcileSelectionAfterSpecChange(spec, {
        kind: 'script',
        scriptId: 'deleted-script',
      }),
    ).toEqual({ kind: 'stack' })
  })

  it('AT6: copy toast has no Undo button and delete undo toast is revision-bound and cleared on subsequent edits', () => {
    const spec = baseSpec('stack-toast', 'Toast Stack')
    const studio = mountControlledStudio(spec)
    cleanups.push(studio.dispose)

    // Perform an edit first (add a card) so canUndo(st.history) is true
    const addCardBtn = findButton(studio.container, '+ Card')!
    expect(addCardBtn).toBeDefined()
    addCardBtn.click()
    studio.root.flush()
    expect(studio.getSpec().cards).toHaveLength(3)

    // Switch back to card-a and select block form-a
    studio.container.querySelector<HTMLElement>('[data-drag-id="card:card-a"]')!.click()
    studio.root.flush()
    const formBlock = studio.container.querySelector<HTMLElement>(
      '[data-drag-id="block:card-a:form-a"]',
    )!
    expect(formBlock).not.toBeNull()
    formBlock.click()
    studio.root.flush()

    // Press Ctrl+C to copy block
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }))
    studio.root.flush()

    const copyToast = studio.container.querySelector('[data-studio-undo-toast="true"]')!
    expect(copyToast).not.toBeNull()
    expect(copyToast.textContent).toContain('Copied form block')
    // Copy toast MUST NOT render an Undo button that could undo the prior addCard edit
    expect(findButton(copyToast, 'Undo')).toBeUndefined()

    // Click micro-toolbar Delete on form-a -> undo toast appears with enabled Undo button
    const deleteMicro = studio.container.querySelector<HTMLButtonElement>(
      '[data-canvas-microbar="true"] button[title="Delete"]',
    )!
    expect(deleteMicro).not.toBeNull()
    deleteMicro.click()
    studio.root.flush()

    const deleteToast = studio.container.querySelector('[data-studio-undo-toast="true"]')!
    expect(deleteToast.textContent).toContain('Removed block')
    const undoToastBtn = findButton(deleteToast, 'Undo')!
    expect(undoToastBtn).toBeDefined()
    expect(undoToastBtn.disabled).toBe(false)

    // Subsequent edit clears the delete undo toast so it can never undo the wrong edit
    findButton(studio.container, '+ Card')!.click()
    studio.root.flush()
    expect(studio.container.querySelector('[data-studio-undo-toast="true"]')).toBeNull()

    // Also verify deleting a block and then undoing via top bar clears the undo toast
    studio.container.querySelector<HTMLElement>('[data-drag-id="card:card-a"]')!.click()
    studio.root.flush()
    const tblBlock = studio.container.querySelector<HTMLElement>(
      '[data-drag-id="block:card-a:tbl-a"]',
    )!
    expect(tblBlock).not.toBeNull()
    tblBlock.click()
    studio.root.flush()
    studio.container
      .querySelector<HTMLButtonElement>('[data-canvas-microbar="true"] button[title="Delete"]')!
      .click()
    studio.root.flush()
    expect(studio.container.querySelector('[data-studio-undo-toast="true"]')).not.toBeNull()
    findButtonByAria(studio.container, 'Undo last change')!.click()
    studio.root.flush()
    expect(studio.container.querySelector('[data-studio-undo-toast="true"]')).toBeNull()
  })

  it('enforces ScopedAsyncGuard ownership, replaceHistoryPresent redo clearing, and exhaustive selection reconciliation', () => {
    const controller = new AbortController()
    let scope = { documentId: 'doc-1', revision: 1, ownerKey: 'dd' }
    const guard = createScopedAsyncGuard(() => scope, controller.signal)
    const t1 = guard.begin(scope)
    expect(guard.isPending(scope)).toBe(true)
    expect(guard.isCurrent(t1)).toBe(true)

    scope = { documentId: 'doc-1', revision: 2, ownerKey: 'dd' }
    expect(guard.isPending(scope)).toBe(false)
    expect(guard.isCurrent(t1)).toBe(false)

    const t2 = guard.begin(scope)
    expect(guard.isPending(scope)).toBe(true)
    guard.invalidate()
    expect(guard.isPending(scope)).toBe(false)
    expect(guard.isCurrent(t2)).toBe(false)

    const t3 = guard.begin(scope)
    controller.abort()
    expect(guard.isPending(scope)).toBe(false)
    expect(guard.isCurrent(t3)).toBe(false)

    // replaceHistoryPresent clears future redo branches and coalesce key while preserving past
    const s0 = baseSpec('doc-h', 'V0')
    const s1 = baseSpec('doc-h', 'V1')
    const s2 = baseSpec('doc-h', 'V2')
    const sSync = baseSpec('doc-h', 'Synced')
    let hist = createHistory(s0, 'Opened')
    hist = pushHistory(hist, s1, 'Edit 1', 'title')
    hist = pushHistory(hist, s2, 'Edit 2', 'other')
    hist = undoHistory(hist)
    expect(hist.future).toHaveLength(1)
    const replaced = replaceHistoryPresent(hist, sSync, 'External sync')
    expect(replaced.present).toBe(sSync)
    expect(replaced.past).toHaveLength(1)
    expect(replaced.future).toEqual([])
    expect(replaced.futureLabels).toEqual([])
    expect(replaced.futureTimestamps).toEqual([])
    expect(replaced.presentCoalesceKey).toBeUndefined()

    // reconcileSelectionAfterSpecChange repairs transferred fields and validates action selections
    const twoForms: StackSpec = {
      ...s0,
      cards: [
        {
          id: 'card-a',
          title: 'Card Alpha',
          blocks: [
            { kind: 'form', id: 'form-1', columns: 1, fields: [], actions: [] },
            {
              kind: 'form',
              id: 'form-2',
              columns: 1,
              fields: [{ id: 'fld-moved', label: 'Moved', stateKey: 'moved', kind: 'text' }],
              actions: [{ id: 'btn-keep', label: 'Keep', variant: 'primary', actions: [] }],
            },
          ],
        },
      ],
    }
    expect(
      reconcileSelectionAfterSpecChange(twoForms, {
        kind: 'field',
        cardId: 'card-a',
        formId: 'form-1',
        fieldId: 'fld-moved',
      }),
    ).toEqual({ kind: 'field', cardId: 'card-a', formId: 'form-2', fieldId: 'fld-moved' })
    expect(
      reconcileSelectionAfterSpecChange(twoForms, {
        kind: 'field',
        cardId: 'card-a',
        formId: 'form-1',
        fieldId: 'fld-gone',
      }),
    ).toEqual({ kind: 'card', cardId: 'card-a' })
    expect(
      reconcileSelectionAfterSpecChange(twoForms, {
        kind: 'action',
        cardId: 'card-a',
        blockId: 'form-2',
        buttonId: 'btn-keep',
      }),
    ).toEqual({ kind: 'action', cardId: 'card-a', blockId: 'form-2', buttonId: 'btn-keep' })
    expect(
      reconcileSelectionAfterSpecChange(twoForms, {
        kind: 'action',
        cardId: 'card-a',
        blockId: 'form-2',
        buttonId: 'btn-gone',
      }),
    ).toEqual({ kind: 'card', cardId: 'card-a' })
  })
})
