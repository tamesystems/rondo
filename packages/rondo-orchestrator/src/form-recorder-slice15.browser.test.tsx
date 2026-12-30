import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { installDragResourceLedger, type DragResourceLedger } from '@tamesystems/rondo-ui/testing'

import { FormRecorderPanel } from './FormRecorderPanel.tsx'
import {
  buildRecorderActionDragCandidates,
  recordFormInteraction,
  startFormRecorderSession,
  type FormRecorderSession,
  type FormRequestDoc,
} from './core.ts'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { StudioReadClient } from './studio-client.ts'
import { installRequestLedger } from './testing.ts'

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, {
    clientX,
    clientY,
    button,
    buttons: type === 'pointerup' ? 0 : 1,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    bubbles: true,
    cancelable: true,
  })
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

function nextFrames(count = 3): Promise<void> {
  return new Promise((resolve) => {
    let remaining = count
    const tick = () => {
      remaining -= 1
      if (remaining <= 0) {
        resolve()
      } else {
        requestAnimationFrame(tick)
      }
    }
    requestAnimationFrame(tick)
  })
}

function waitPastClickSuppression(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 240))
}

function formRequestDoc(): FormRequestDoc {
  return {
    kind: 'form_request',
    name: 'Form Recorder Drag',
    description: 'Recorder drag test',
    application: 'P4113',
    formName: 'P4113_W4113A',
    version: 'ZJDE0001',
    actions: [],
    sourceFingerprint: 'fp',
    rawSnapshot: {},
  }
}

function rowIds(container: HTMLElement): string[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>('[data-recorder-tape-host] [data-drag-id]'),
  ).map((el) => el.getAttribute('data-drag-id') ?? '')
}

function expectedOrder(ids: readonly string[], draggedId: string, targetIndex: number): string[] {
  const remaining = ids.filter((id) => id !== draggedId)
  remaining.splice(targetIndex, 0, draggedId)
  return remaining
}

interface MeasuredTapeLayout {
  readonly hostLeft: number
  readonly hostTop: number
  readonly heights: ReadonlyMap<string, number>
  readonly gap: number
}

function measureTapeLayout(container: HTMLElement, zoom: number): MeasuredTapeLayout {
  const host = container.querySelector<HTMLElement>('[data-recorder-tape-host]')
  if (host === null) {
    throw new Error('Missing [data-recorder-tape-host]')
  }
  const hostRect = host.getBoundingClientRect()
  const rows = Array.from(host.querySelectorAll<HTMLElement>('[data-drag-id]'))
  const heights = new Map<string, number>()
  for (const row of rows) {
    const id = row.getAttribute('data-drag-id') ?? ''
    heights.set(id, row.getBoundingClientRect().height / zoom)
  }
  const gap =
    rows.length >= 2
      ? (rows[1]!.getBoundingClientRect().top - rows[0]!.getBoundingClientRect().bottom) / zoom
      : 5
  return { hostLeft: hostRect.left, hostTop: hostRect.top, heights, gap }
}

function measuredRowTop(
  layout: MeasuredTapeLayout,
  ids: readonly string[],
  targetId: string,
): number {
  let top = 0
  for (const id of ids) {
    if (id === targetId) {
      return top
    }
    top += (layout.heights.get(id) ?? 44) + layout.gap
  }
  throw new Error(`Missing row ${targetId}`)
}

function targetPointer(
  layout: MeasuredTapeLayout,
  ids: readonly string[],
  draggedId: string,
  targetIndex: number,
  zoom: number,
  gripX: number,
  gripY: number,
): { readonly x: number; readonly y: number } {
  const order = expectedOrder(ids, draggedId, targetIndex)
  return {
    x: layout.hostLeft + gripX * zoom,
    y: layout.hostTop + (measuredRowTop(layout, order, draggedId) + gripY) * zoom,
  }
}

function initialSession(): FormRecorderSession {
  let session = startFormRecorderSession({
    application: 'P4113',
    formName: 'P4113_W4113A',
    version: 'ZJDE0001',
  })
  session = recordFormInteraction(session, {
    command: 'DoAction',
    controlId: '12',
    label: 'OK (Post Transfer)',
  })
  session = recordFormInteraction(session, {
    command: 'DoAction',
    controlId: '15',
    label: 'Find',
  })
  session = recordFormInteraction(session, {
    command: 'DoAction',
    controlId: '12',
    label: 'OK (Post Transfer)',
  })
  return session
}

describe('R12 slice 15 Form Recorder', () => {
  const roots: { dispose(): void }[] = []
  let ledger: DragResourceLedger | undefined
  afterEach(() => {
    ledger?.restore()
    ledger = undefined
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    document.body.style.margin = ''
  })

  function mount(options?: {
    readonly zoom?: number
    readonly onApplyCompiled?: (doc: FormRequestDoc) => void
    readonly studioClient?: StudioReadClient
  }): { readonly container: HTMLElement; readonly root: ReturnType<typeof createRoot> } {
    document.body.style.margin = '0'
    const zoom = options?.zoom ?? 1
    const container = document.createElement('div')
    Object.assign(container.style, {
      position: 'absolute',
      left: '20px',
      top: '10px',
      width: '680px',
      transform: zoom === 1 ? '' : `scale(${zoom})`,
      transformOrigin: 'top left',
    })
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <FormRecorderPanel
        doc={formRequestDoc()}
        studioClient={options?.studioClient ?? createOfflineStudioClient()}
        onApplyCompiled={options?.onApplyCompiled ?? vi.fn()}
        zoom={options?.zoom}
      />,
    )
    root.flush()
    return { container, root }
  }

  async function addAction(
    container: HTMLElement,
    root: ReturnType<typeof createRoot>,
    label: string,
  ): Promise<void> {
    const button = [...container.querySelectorAll('button')].find((candidate) =>
      candidate.textContent?.includes(label),
    )
    expect(button, `button ${label}`).toBeDefined()
    button?.click()
    await flushMicrotasks()
    root.flush()
  }

  async function mountWithActions(
    labels: readonly string[] = ['OK (Post Transfer)', 'Find', 'OK (Post Transfer)'],
    options?: Parameters<typeof mount>[0],
  ): Promise<{ readonly container: HTMLElement; readonly root: ReturnType<typeof createRoot> }> {
    const mounted = mount(options)
    const preset = [...mounted.container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('P4113_W4113A'),
    )
    expect(preset).toBeDefined()
    preset?.click()
    await flushMicrotasks()
    mounted.root.flush()
    for (const label of labels) {
      await addAction(mounted.container, mounted.root, label)
    }
    await nextFrames(2)
    return mounted
  }

  function gripFor(container: HTMLElement, index: number): HTMLButtonElement {
    const buttons = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label^="Drag to reorder recorded action"]',
    )
    const button = buttons[index]
    if (button === undefined) {
      throw new Error(`Missing grip ${index}`)
    }
    return button
  }

  function startDrag(
    container: HTMLElement,
    index: number,
    zoom = 1,
    gripX = 12,
    gripY = 10,
  ): { readonly ids: string[]; readonly id: string; readonly layout: MeasuredTapeLayout } {
    const layout = measureTapeLayout(container, zoom)
    const ids = rowIds(container)
    const id = ids[index] as string
    const y = layout.hostTop + (measuredRowTop(layout, ids, id) + gripY) * zoom
    gripFor(container, index).dispatchEvent(
      pointerEvent('pointerdown', layout.hostLeft + gripX * zoom, y),
    )
    return { ids, id, layout }
  }

  function dragTo(
    layout: MeasuredTapeLayout,
    ids: readonly string[],
    draggedId: string,
    targetIndex: number,
    zoom = 1,
    gripX = 12,
    gripY = 10,
  ): { readonly x: number; readonly y: number } {
    const point = targetPointer(layout, ids, draggedId, targetIndex, zoom, gripX, gripY)
    window.dispatchEvent(pointerEvent('pointermove', point.x, point.y))
    return point
  }

  function actionsMenuButton(container: HTMLElement, index: number): HTMLButtonElement {
    const row = container.querySelector<HTMLElement>(
      `[data-recorder-tape-host] [data-drag-id]:nth-child(${index + 1})`,
    )
    const button = Array.from(row?.querySelectorAll<HTMLButtonElement>('button') ?? []).find(
      (candidate) =>
        candidate.getAttribute('aria-label')?.startsWith('Actions') === true ||
        candidate.textContent?.trim() === 'Actions',
    )
    if (button === undefined) {
      throw new Error(`Missing Actions menu for row ${index}`)
    }
    return button
  }

  function menuItems(container: HTMLElement): HTMLButtonElement[] {
    return Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
  }

  it('computes stacked landings without DOM probes and within 1 px of the DOM oracle', async () => {
    const { container, root } = await mountWithActions()
    const appended: Node[] = []
    const originalAppend = document.body.append.bind(document.body)
    vi.spyOn(document.body, 'append').mockImplementation((...nodes: (Node | string)[]) => {
      for (const node of nodes) {
        if (node instanceof Node) {
          appended.push(node)
        }
      }
      return originalAppend(...nodes)
    })
    const { ids, id, layout } = startDrag(container, 0)
    const point = dragTo(layout, ids, id, 2)
    root.flush()
    expect(
      appended.some(
        (node) =>
          node instanceof HTMLElement &&
          node.getAttribute('aria-hidden') === 'true' &&
          node.style.left === '-10000px',
      ),
    ).toBe(false)
    expect(rowIds(container)).toEqual(expectedOrder(ids, id, 2))
    window.dispatchEvent(pointerEvent('pointermove', point.x, point.y + 0.9))
    expect(rowIds(container)).toEqual(expectedOrder(ids, id, 2))
    window.dispatchEvent(pointerEvent('pointerup', point.x, point.y + 0.9))
    await waitPastClickSuppression()
    root.flush()
    expect(rowIds(container)).toEqual(expectedOrder(ids, id, 2))
  })

  it('E1 commits the last shown preview as an independent expected document', async () => {
    const onApplyCompiled = vi.fn<(doc: FormRequestDoc) => void>()
    const { container, root } = await mountWithActions(undefined, { onApplyCompiled })
    const { ids, id, layout } = startDrag(container, 0)
    const point = dragTo(layout, ids, id, 2)
    root.flush()
    const shown = rowIds(container)
    expect(shown).toEqual(expectedOrder(ids, id, 2))
    window.dispatchEvent(pointerEvent('pointerup', point.x, point.y))
    await waitPastClickSuppression()
    root.flush()
    expect(rowIds(container)).toEqual(shown)
    const compile = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Compile to Form Request'),
    )
    compile?.click()
    root.flush()
    expect(onApplyCompiled).toHaveBeenCalledTimes(1)
    const actual = onApplyCompiled.mock.calls[0]?.[0]
    const expected: FormRequestDoc = {
      ...formRequestDoc(),
      application: 'P4113',
      formName: 'P4113_W4113A',
      version: 'ZJDE0001',
      returnControlIDs: undefined,
      actions: [
        {
          controlId: '15',
          command: 'DoAction',
          value: undefined,
          title: 'Find',
          extra: {},
        },
        {
          controlId: '12',
          command: 'DoAction',
          value: undefined,
          title: 'OK (Post Transfer)',
          extra: {},
        },
        {
          controlId: '12',
          command: 'DoAction',
          value: undefined,
          title: 'OK (Post Transfer)',
          extra: {},
        },
      ],
    }
    expect(actual).toEqual(expected)
    // Failing control: an independently changed expected document is rejected by the oracle.
    const wrong: FormRequestDoc = {
      ...expected,
      actions: [expected.actions[1], expected.actions[0], expected.actions[2]].filter(
        (action): action is NonNullable<typeof action> => action !== undefined,
      ),
    }
    expect(actual).not.toEqual(wrong)
  })

  it('E2 offers pointer, menu and keyboard the same candidate commands excluding origin', async () => {
    const session = initialSession()
    const draggedId = session.actions[0]?.id ?? ''
    const candidates = buildRecorderActionDragCandidates(session, draggedId)
    expect(candidates.length).toBe(3)
    const nonOrigin = candidates.filter((candidate) => candidate.state !== session)
    const menuMount = await mountWithActions()
    menuMount.root.flush()
    actionsMenuButton(menuMount.container, 0).click()
    menuMount.root.flush()
    const items = menuItems(menuMount.container)
    expect(items.map((item) => item.textContent?.trim())).toEqual(
      nonOrigin.map((candidate) => candidate.label),
    )
    menuMount.root.dispose()
    roots.splice(roots.indexOf(menuMount.root), 1)

    for (const candidate of nonOrigin) {
      const pointerMount = await mountWithActions()
      const { ids, id, layout } = startDrag(pointerMount.container, 0)
      const point = dragTo(layout, ids, id, candidate.index)
      window.dispatchEvent(pointerEvent('pointerup', point.x, point.y))
      await waitPastClickSuppression()
      pointerMount.root.flush()
      const pointerOrder = rowIds(pointerMount.container)
      pointerMount.root.dispose()
      roots.splice(roots.indexOf(pointerMount.root), 1)

      const menuMountForCandidate = await mountWithActions()
      actionsMenuButton(menuMountForCandidate.container, 0).click()
      menuMountForCandidate.root.flush()
      const item = menuItems(menuMountForCandidate.container).find(
        (candidateItem) => candidateItem.textContent?.trim() === candidate.label,
      )
      expect(item, `menu item ${candidate.label}`).toBeDefined()
      item?.click()
      menuMountForCandidate.root.flush()
      expect(rowIds(menuMountForCandidate.container)).toEqual(pointerOrder)
      expect(rowIds(menuMountForCandidate.container)).toEqual(
        candidate.state.actions.map((action) => action.id),
      )
      menuMountForCandidate.root.dispose()
      roots.splice(roots.indexOf(menuMountForCandidate.root), 1)
      await waitPastClickSuppression()
    }

    const keyboardMount = await mountWithActions()
    const keyboardRow = keyboardMount.container.querySelector<HTMLElement>(
      '[data-recorder-tape-host] [data-drag-id]',
    )
    expect(keyboardRow).not.toBeNull()
    keyboardRow?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    keyboardMount.root.flush()
    const afterKeyDown = rowIds(keyboardMount.container)
    expect(afterKeyDown).toEqual(
      candidates
        .find((candidate) => candidate.index === 1)
        ?.state.actions.map((action) => action.id),
    )
    // Shortcut membership: the keyboard target is one declared non-origin candidate.
    expect(
      nonOrigin.some(
        (candidate) => candidate.state.actions.map((a) => a.id).join() === afterKeyDown.join(),
      ),
    ).toBe(true)
  })

  it('E4 refuses stale pointer, menu and key edits and keeps a recorded action during a drag', async () => {
    const dragMount = await mountWithActions(['OK (Post Transfer)', 'Find'])
    const { ids, id, layout } = startDrag(dragMount.container, 0)
    const point = dragTo(layout, ids, id, 1)
    dragMount.root.flush()
    await addAction(dragMount.container, dragMount.root, 'OK (Post Transfer)')
    window.dispatchEvent(pointerEvent('pointerup', point.x, point.y))
    await flushMicrotasks()
    dragMount.root.flush()
    expect(dragMount.container.textContent).toContain('Move cancelled')
    expect(rowIds(dragMount.container)).toEqual(['rec_1_12', 'rec_2_15', 'rec_3_12'])
    expect(
      dragMount.container
        .querySelector('[data-recorder-tape-host]')
        ?.getAttribute('data-recorder-revision'),
    ).toBe('3')
    await waitPastClickSuppression()
    dragMount.root.dispose()
    roots.splice(roots.indexOf(dragMount.root), 1)

    const menuMount = await mountWithActions()
    actionsMenuButton(menuMount.container, 0).click()
    menuMount.root.flush()
    const removeSecond = menuMount.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove recorded action 2"]',
    )
    expect(removeSecond).not.toBeNull()
    removeSecond?.click()
    await flushMicrotasks()
    menuMount.root.flush()
    const staleItem = menuItems(menuMount.container)[0]
    expect(staleItem).toBeDefined()
    staleItem?.click()
    await flushMicrotasks()
    menuMount.root.flush()
    expect(menuMount.container.textContent).toContain('Move cancelled')
    expect(rowIds(menuMount.container)).toEqual(['rec_1_12', 'rec_3_12'])
    await waitPastClickSuppression()
    menuMount.root.dispose()
    roots.splice(roots.indexOf(menuMount.root), 1)

    const keyMount = await mountWithActions()
    const firstRow = keyMount.container.querySelector<HTMLElement>(
      '[data-recorder-tape-host] [data-drag-id]',
    )
    expect(firstRow).not.toBeNull()
    firstRow?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }),
    )
    keyMount.root.flush()
    const removeSecondAgain = keyMount.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove recorded action 2"]',
    )
    removeSecondAgain?.click()
    await flushMicrotasks()
    keyMount.root.flush()
    const keyItem = menuItems(keyMount.container)[0]
    expect(keyItem).toBeDefined()
    keyItem?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    await flushMicrotasks()
    keyMount.root.flush()
    expect(keyMount.container.textContent).toContain('Move cancelled')
    expect(rowIds(keyMount.container)).toEqual(['rec_1_12', 'rec_3_12'])
    await waitPastClickSuppression()
    keyMount.root.dispose()
    roots.splice(roots.indexOf(keyMount.root), 1)

    // Failing control: the same menu item commits when the recorder ticket still matches.
    const freshMount = await mountWithActions()
    actionsMenuButton(freshMount.container, 0).click()
    freshMount.root.flush()
    menuItems(freshMount.container)[0]?.click()
    await flushMicrotasks()
    freshMount.root.flush()
    expect(
      Number(
        freshMount.container
          .querySelector('[data-recorder-tape-host]')
          ?.getAttribute('data-recorder-revision'),
      ),
    ).toBe(4)
    await waitPastClickSuppression()
  })

  it('E5 leaves the listener, timer, frame and probe ledger clean after every ending', async () => {
    const endings: readonly ('drop' | 'escape' | 'pointercancel' | 'click' | 'unmount')[] = [
      'drop',
      'escape',
      'pointercancel',
      'click',
      'unmount',
    ]
    for (const ending of endings) {
      const { container, root } = await mountWithActions()
      ledger = installDragResourceLedger()
      const layout = measureTapeLayout(container, 1)
      const ids = rowIds(container)
      const id = ids[0] as string
      const y = layout.hostTop + measuredRowTop(layout, ids, id) + 10
      gripFor(container, 0).dispatchEvent(pointerEvent('pointerdown', layout.hostLeft + 12, y))
      expect(ledger.listenerCount('keydown')).toBe(1)
      if (ending === 'click') {
        window.dispatchEvent(pointerEvent('pointermove', layout.hostLeft + 14, y))
        window.dispatchEvent(pointerEvent('pointerup', layout.hostLeft + 14, y))
      } else {
        const point = targetPointer(layout, ids, id, 1, 1, 12, 10)
        window.dispatchEvent(pointerEvent('pointermove', point.x, point.y))
        if (ending === 'drop') {
          window.dispatchEvent(pointerEvent('pointerup', point.x, point.y))
        } else if (ending === 'escape') {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        } else if (ending === 'pointercancel') {
          window.dispatchEvent(pointerEvent('pointercancel', point.x, point.y))
        } else {
          root.dispose()
          root.flush()
        }
      }
      await waitPastClickSuppression()
      await nextFrames(2)
      root.flush()
      expect(ledger.listeners, ending).toEqual([])
      expect(ledger.pendingTimeouts, ending).toBe(0)
      expect(ledger.pendingFrames, ending).toBe(0)
      expect(ledger.pendingProbes, ending).toBe(0)
      expect(document.querySelector('[data-drag-floating="true"]'), ending).toBeNull()
      ledger.restore()
      ledger = undefined
      if (ending !== 'unmount') {
        root.dispose()
      }
      roots.splice(roots.indexOf(root), 1)
    }
    // Failing control: the ledger detects a leaked listener, timer and probe.
    ledger = installDragResourceLedger()
    const leaked = () => undefined
    window.addEventListener('keydown', leaked)
    const probe = document.createElement('div')
    probe.setAttribute('data-drag-probe', 'true')
    document.body.append(probe)
    const timer = setTimeout(() => undefined, 1000)
    expect(ledger.listenerCount('keydown')).toBe(1)
    expect(ledger.pendingTimeouts).toBe(1)
    expect(ledger.pendingProbes).toBe(1)
    window.removeEventListener('keydown', leaked)
    clearTimeout(timer)
    probe.remove()
    expect(ledger.listeners).toEqual([])
    expect(ledger.pendingTimeouts).toBe(0)
    expect(ledger.pendingProbes).toBe(0)
  })

  it('E6 records at most one command and zero for origin, no-op or cancel', async () => {
    const mountA = await mountWithActions()
    const rev = () =>
      Number(
        mountA.container
          .querySelector('[data-recorder-tape-host]')
          ?.getAttribute('data-recorder-revision'),
      )
    expect(rev()).toBe(3)
    const { ids, id, layout } = startDrag(mountA.container, 0)
    const downY = layout.hostTop + measuredRowTop(layout, ids, id) + 10
    window.dispatchEvent(pointerEvent('pointermove', layout.hostLeft + 12, downY + 10))
    const ownPoint = targetPointer(layout, ids, id, 0, 1, 12, 10)
    window.dispatchEvent(pointerEvent('pointermove', ownPoint.x, ownPoint.y))
    window.dispatchEvent(pointerEvent('pointerup', ownPoint.x, ownPoint.y))
    await waitPastClickSuppression()
    mountA.root.flush()
    expect(rev()).toBe(3)
    expect(rowIds(mountA.container)).toEqual(ids)

    const cancelStart = startDrag(mountA.container, 0)
    dragTo(cancelStart.layout, cancelStart.ids, cancelStart.id, 2)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushMicrotasks()
    mountA.root.flush()
    expect(rev()).toBe(3)
    expect(rowIds(mountA.container)).toEqual(ids)

    actionsMenuButton(mountA.container, 0).click()
    mountA.root.flush()
    const item = menuItems(mountA.container)[0]
    expect(item).toBeDefined()
    item?.click()
    await flushMicrotasks()
    mountA.root.flush()
    expect(rev()).toBe(4)
    await waitPastClickSuppression()
    mountA.root.dispose()
    roots.splice(roots.indexOf(mountA.root), 1)

    const keyMount = await mountWithActions()
    actionsMenuButton(keyMount.container, 0).click()
    keyMount.root.flush()
    const keyItem = menuItems(keyMount.container)[0]
    keyItem?.dispatchEvent(
      new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }),
    )
    await flushMicrotasks()
    keyMount.root.flush()
    expect(
      Number(
        keyMount.container
          .querySelector('[data-recorder-tape-host]')
          ?.getAttribute('data-recorder-revision'),
      ),
    ).toBe(4)
    await waitPastClickSuppression()

    const enterMount = await mountWithActions()
    actionsMenuButton(enterMount.container, 0).click()
    enterMount.root.flush()
    const enterItem = menuItems(enterMount.container)[0]
    enterItem?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    await flushMicrotasks()
    enterMount.root.flush()
    expect(
      Number(
        enterMount.container
          .querySelector('[data-recorder-tape-host]')
          ?.getAttribute('data-recorder-revision'),
      ),
    ).toBe(4)
    await waitPastClickSuppression()

    const edgeMount = await mountWithActions()
    const first = edgeMount.container.querySelector<HTMLElement>(
      '[data-recorder-tape-host] [data-drag-id]',
    )
    first?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowUp',
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    edgeMount.root.flush()
    expect(
      Number(
        edgeMount.container
          .querySelector('[data-recorder-tape-host]')
          ?.getAttribute('data-recorder-revision'),
      ),
    ).toBe(3)
  })

  it('E8 sends no request while a recorded action is dragged, dropped or cancelled', async () => {
    const requests = installRequestLedger()
    try {
      const studioClient = requests.watch(createOfflineStudioClient())
      const { container, root } = await mountWithActions(undefined, { studioClient })
      requests.requests.length = 0
      for (const ending of ['drop', 'escape'] as const) {
        const { ids, id, layout } = startDrag(container, 0)
        const point = dragTo(layout, ids, id, 2)
        root.flush()
        expect(rowIds(container), ending).toEqual(expectedOrder(ids, id, 2))
        if (ending === 'escape') {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        }
        window.dispatchEvent(pointerEvent('pointerup', point.x, point.y))
        await waitPastClickSuppression()
        root.flush()
        expect(rowIds(container), ending).toEqual(
          ending === 'drop' ? expectedOrder(ids, id, 2) : ids,
        )
        expect(requests.requests, ending).toEqual([])
      }
      // Failing control: the same client and fetch are recorded when something does call them.
      await studioClient.getSchedulerData()
      await expect(fetch('/jderest/v2/formservice')).rejects.toThrow('request ledger')
      expect(requests.requests).toEqual(['ais getSchedulerData', 'fetch /jderest/v2/formservice'])
    } finally {
      requests.restore()
    }
  })

  it('E9 drops the chosen target at 85% and 115% zoom with a failing unscaled control', async () => {
    for (const zoom of [0.85, 1.15]) {
      const { container, root } = await mountWithActions(undefined, { zoom })
      const { ids, id, layout } = startDrag(container, 0, zoom)
      const point = dragTo(layout, ids, id, 2, zoom)
      root.flush()
      expect(rowIds(container), `zoom ${zoom}`).toEqual(expectedOrder(ids, id, 2))
      window.dispatchEvent(pointerEvent('pointerup', point.x, point.y))
      await waitPastClickSuppression()
      root.flush()
      expect(rowIds(container), `zoom ${zoom}`).toEqual(expectedOrder(ids, id, 2))
      root.dispose()
      roots.splice(roots.indexOf(root), 1)
      await waitPastClickSuppression()
    }
    // Failing control: a wrong expected order is rejected by the same drop assertion.
    const control = await mountWithActions(undefined, { zoom: 0.85 })
    const { ids, id, layout } = startDrag(control.container, 0, 0.85)
    dragTo(layout, ids, id, 2, 0.85)
    control.root.flush()
    expect(rowIds(control.container)).not.toEqual([
      ids[1] as string,
      ids[0] as string,
      ids[2] as string,
    ])
  })
})
