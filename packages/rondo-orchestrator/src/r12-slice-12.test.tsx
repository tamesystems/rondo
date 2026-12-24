// @vitest-environment happy-dom
import { createRoot, type Handle } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { installTestWebLocks } from './test/web-locks.ts'

import { FlowCanvas } from './FlowCanvas.tsx'
import {
  analyzeOrchestrationGraph,
  applyCanvasCommand,
  arrangementForWidth,
  buildFlowTree,
  createOfflineStudioClient,
  createStudioWriteClient,
  currentWireSnapshot,
  declareMoves,
  flowCardWidth,
  layoutFlow,
  OrchestratorStudio,
  undoWorkbenchDoc,
  viewOrchestrationDraft,
  type CanvasCommand,
  type OrchestrationWorkbenchDoc,
  type Slot,
  type StepKey,
  type StudioWriteClient,
} from './index.ts'
import {
  TEST_EDIT_CONTEXT,
  openTestOrchestration,
  stepKeyForStepId,
  testTicket,
} from './testing.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
CSSStyleSheet.prototype.insertRule = () => 0

const STAGE_METRICS = {
  rowGap: 10,
  laneGap: 16,
  branchGap: 8,
  horizontalPadding: 10,
  laneLabelHeight: 16,
  cardHeight: 56,
} as const
const STAGE_WIDTH = 800
const HOST_LEFT = 40
const HOST_TOP = 20
const GRAB_X = 30
const GRAB_Y = 18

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

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, { clientX, clientY, button, bubbles: true, cancelable: true })
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

function pressKey(
  target: EventTarget,
  key: string,
  init: {
    readonly altKey?: boolean
    readonly shiftKey?: boolean
    readonly ctrlKey?: boolean
    readonly metaKey?: boolean
  } = {},
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    altKey: init.altKey === true,
    shiftKey: init.shiftKey === true,
    ctrlKey: init.ctrlKey === true,
    metaKey: init.metaKey === true,
    bubbles: true,
    cancelable: true,
  })
  target.dispatchEvent(event)
  return event
}

function clickButton(container: HTMLElement, text: string): void {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((item) =>
    item.textContent?.includes(text),
  )
  expect(button, `Expected button "${text}"`).toBeDefined()
  button?.click()
}

function startButton(container: HTMLElement): HTMLElement {
  const button = container.querySelector<HTMLElement>('[data-flow-node="start"]')
  expect(button).not.toBeNull()
  if (button === null) {
    throw new Error('Missing Start node')
  }
  return button
}

function endButton(container: HTMLElement): HTMLElement {
  const button = container.querySelector<HTMLElement>('[data-flow-node="end"]')
  expect(button).not.toBeNull()
  if (button === null) {
    throw new Error('Missing End node')
  }
  return button
}

function stepCard(container: HTMLElement, key: StepKey): HTMLElement {
  const card = container.querySelector<HTMLElement>(`[data-step-key="${key}"]`)
  expect(card, `Expected card ${key}`).not.toBeNull()
  if (card === null) {
    throw new Error(`Missing card ${key}`)
  }
  return card
}

function activeInside(container: ParentNode): HTMLElement | null {
  const active = document.activeElement
  return active instanceof HTMLElement && container.contains(active) ? active : null
}

function menuItems(container: ParentNode): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
}

function actionsButton(container: HTMLElement, key: StepKey): HTMLButtonElement {
  const card = stepCard(container, key)
  const button = Array.from(card.querySelectorAll<HTMLButtonElement>('button')).find(
    (item) =>
      item.getAttribute('aria-label')?.startsWith('Actions') === true ||
      item.textContent?.trim() === 'Actions',
  )
  expect(button, `Expected visible Actions menu on ${key}`).toBeDefined()
  if (button === undefined) {
    throw new Error(`Missing Actions button for ${key}`)
  }
  return button
}

interface MountedFlow {
  readonly container: HTMLElement
  readonly root: ReturnType<typeof createRoot>
  readonly doc: OrchestrationWorkbenchDoc
  readonly commands: CanvasCommand[]
  readonly outcomes: readonly { readonly command: CanvasCommand; readonly result: string }[]
  readonly keyForId: (id: string) => StepKey
  readonly current: () => OrchestrationWorkbenchDoc
  readonly setCurrent: (next: OrchestrationWorkbenchDoc) => void
  readonly tree: () => ReturnType<typeof buildFlowTree>
}

const roots: { dispose(): void }[] = []
const originalConfirm = window.confirm
const originalInnerWidth = window.innerWidth

function setViewportWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  })
}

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
  window.confirm = originalConfirm
  setViewportWidth(originalInnerWidth)
  document.body.innerHTML = ''
  globalThis.localStorage?.clear()
})

async function mountFlow(
  steps: readonly Record<string, unknown>[],
  options?: {
    readonly doc?: OrchestrationWorkbenchDoc | undefined
    readonly beforeRender?: (context: {
      readonly doc: OrchestrationWorkbenchDoc
      readonly keyForId: (id: string) => StepKey
      readonly tree: () => ReturnType<typeof buildFlowTree>
    }) => void
    readonly onFocusInspectorFilter?: () => void
    readonly onOpenInsertPalette?: (at: Slot) => void
  },
): Promise<MountedFlow> {
  const opened =
    options?.doc ??
    openTestOrchestration({
      name: 'ORCH_Slice12',
      orchestrationSteps: steps,
    })
  let current = opened
  const keyForId = (id: string): StepKey => {
    const key = stepKeyForStepId(current, id)
    if (key === undefined) {
      throw new Error(`Missing step id ${id}`)
    }
    return key
  }
  const baseTree = (): ReturnType<typeof buildFlowTree> =>
    buildFlowTree(viewOrchestrationDraft(current).rawSnapshot, current.stepIndex)
  const tree = (): ReturnType<typeof buildFlowTree> =>
    buildFlowTree(viewOrchestrationDraft(current).rawSnapshot, current.stepIndex)
  options?.beforeRender?.({ doc: opened, keyForId, tree })
  const commands: CanvasCommand[] = []
  const outcomes: { readonly command: CanvasCommand; readonly result: string }[] = []
  let updateFlow: (() => void) | undefined
  function ControlledFlow(handle: Handle<Record<string, never>>) {
    updateFlow = () => {
      void handle.update()
    }
    return () => {
      const draft = viewOrchestrationDraft(current)
      return (
        <FlowCanvas
          doc={draft}
          analysis={analyzeOrchestrationGraph(draft)}
          selection={current.selection}
          stepIndex={current.stepIndex}
          captureDocumentTicket={() => testTicket(current)}
          dispatch={(command) => {
            commands.push(command)
            const result = applyCanvasCommand(current, command, TEST_EDIT_CONTEXT)
            outcomes.push({ command, result: result.kind })
            if (result.kind === 'applied') {
              current = result.doc
              updateFlow?.()
            }
          }}
          onFocusInspectorFilter={options?.onFocusInspectorFilter}
          onOpenInsertPalette={options?.onOpenInsertPalette}
        />
      )
    }
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  root.render(<ControlledFlow />)
  root.flush()
  await flushMicrotasks()
  root.flush()
  return {
    container,
    root,
    doc: opened,
    commands,
    outcomes,
    keyForId,
    current: () => current,
    setCurrent: (next) => {
      current = next
      updateFlow?.()
      root.flush()
    },
    tree: baseTree,
  }
}

function cardBox(
  tree: ReturnType<typeof buildFlowTree>,
  key: StepKey,
): {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
} {
  const arrangement = arrangementForWidth(STAGE_WIDTH)
  const cardWidth = flowCardWidth({ tree, metrics: STAGE_METRICS, width: STAGE_WIDTH, arrangement })
  const layout = layoutFlow({ tree, metrics: STAGE_METRICS, cardWidth, arrangement })
  const box = layout.boxes.find((item) => item.ref.kind === 'step' && item.ref.key === key)
  if (box === undefined) {
    throw new Error(`Missing layout box for ${key}`)
  }
  return box
}

function stubDragGeometry(
  sourceKey: StepKey,
  sourceBox: { readonly x: number; readonly y: number },
): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (
      this.getAttribute('data-flow-stage-host') === 'true' ||
      this.getAttribute('data-flow-stage-scroll') === 'true'
    ) {
      return makeRect(HOST_LEFT, HOST_TOP, STAGE_WIDTH, 700)
    }
    if (this.getAttribute('data-step-key') === sourceKey) {
      return makeRect(
        HOST_LEFT + sourceBox.x,
        HOST_TOP + sourceBox.y,
        220,
        STAGE_METRICS.cardHeight,
      )
    }
    return makeRect(0, 0, 0, 0)
  })
}

async function dragCommandTo(
  steps: readonly Record<string, unknown>[],
  sourceId: string,
  targetTree: ReturnType<typeof buildFlowTree>,
  doc?: OrchestrationWorkbenchDoc,
): Promise<CanvasCommand | undefined> {
  let sourceKey: StepKey | undefined
  let sourceBox: { readonly x: number; readonly y: number } | undefined
  const flow = await mountFlow(steps, {
    doc,
    beforeRender: ({ keyForId, tree }) => {
      sourceKey = keyForId(sourceId)
      sourceBox = cardBox(tree(), sourceKey)
      stubDragGeometry(sourceKey, sourceBox)
    },
  })
  if (sourceKey === undefined || sourceBox === undefined) {
    throw new Error('Expected drag source geometry')
  }
  const sourceCard = stepCard(flow.container, sourceKey)
  const origin = {
    x: HOST_LEFT + sourceBox.x + GRAB_X,
    y: HOST_TOP + sourceBox.y + GRAB_Y,
  }
  const target = cardBox(targetTree, sourceKey)
  const destination = {
    x: HOST_LEFT + target.x + GRAB_X,
    y: HOST_TOP + target.y + GRAB_Y,
  }
  sourceCard.dispatchEvent(pointerEvent('pointerdown', origin.x, origin.y))
  window.dispatchEvent(pointerEvent('pointermove', destination.x, destination.y))
  flow.root.flush()
  window.dispatchEvent(pointerEvent('pointerup', destination.x, destination.y))
  flow.root.flush()
  await Promise.resolve()
  flow.root.flush()
  expect(flow.commands).toHaveLength(1)
  return flow.commands[0]
}

async function mountStudio(rows: readonly Record<string, unknown>[]): Promise<{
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
    async getSingleUdo(udoType: Parameters<typeof base.getSingleUdo>[0], omwObjectName: string) {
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
        body: JSON.parse(typeof rawBody === 'string' ? rawBody : '{}') as Record<string, unknown>,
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

describe('R12 slice 12 keyboard canvas', () => {
  it('focuses Start when an orchestration opens, and Tab or / reaches the inspector filter', async () => {
    setViewportWidth(1400)
    const { container, root } = await mountStudio([
      { id: 'step-a', name: 'Step A', type: 'Notification' },
    ])
    expect(document.activeElement).toBe(startButton(container))

    pressKey(document.activeElement as Element, 'Tab')
    root.flush()
    const filter = container.querySelector<HTMLInputElement>('[data-inspector-filter="true"]')
    expect(filter).not.toBeNull()
    expect(filter?.getAttribute('aria-label')).toBe('Find an option')
    expect(document.activeElement).toBe(filter)

    startButton(container).focus()
    pressKey(startButton(container), '/')
    root.flush()
    expect(document.activeElement).toBe(filter)
  })

  it('Tab leaves the canvas for the inspector filter from a selected read-only child', async () => {
    setViewportWidth(1400)
    const { container, root } = await mountStudio([
      {
        id: 'service-step',
        name: 'Service Step',
        type: 'Notification',
        trueActions: [{ id: 'stored-child', name: 'Stored Child', type: 'Notification' }],
      },
      { id: 'root-step', name: 'Root Step', type: 'Notification' },
    ])
    pressKey(document.activeElement as Element, 'ArrowDown')
    pressKey(document.activeElement as Element, 'ArrowDown')
    const child = container.querySelector<HTMLElement>('[data-step-id="stored-child"]')
    expect(child).not.toBeNull()
    expect(document.activeElement).toBe(child)
    pressKey(child as Element, 'Enter')
    root.flush()
    expect(document.activeElement).toBe(child)
    pressKey(child as Element, 'Tab')
    root.flush()
    const filter = container.querySelector<HTMLInputElement>('[data-inspector-filter="true"]')
    expect(filter).not.toBeNull()
    expect(document.activeElement).toBe(filter)
  })

  it('§2.5 rows: arrows, left, home and end move focus without selecting', async () => {
    const flow = await mountFlow([
      { id: 'step-a', name: 'Step A', type: 'Notification' },
      {
        id: 'rule-1',
        name: 'Rule One',
        type: 'Rule',
        trueActions: [
          {
            id: 'nested-rule',
            name: 'Nested Rule',
            type: 'Rule',
            trueActions: [{ id: 'nested-true', name: 'Nested True', type: 'Notification' }],
            falseActions: [{ id: 'nested-false', name: 'Nested False', type: 'Notification' }],
          },
          { id: 'step-t2', name: 'Step T2', type: 'Notification' },
        ],
        falseActions: [{ id: 'step-f', name: 'Step F', type: 'Notification' }],
      },
      { id: 'step-b', name: 'Step B', type: 'Notification' },
    ])
    const { container } = flow
    const keyA = flow.keyForId('step-a')
    const keyRule = flow.keyForId('rule-1')
    const keyNested = flow.keyForId('nested-rule')
    const keyB = flow.keyForId('step-b')
    expect(document.activeElement).toBe(startButton(container))

    pressKey(document.activeElement as Element, 'ArrowDown')
    expect(document.activeElement).toBe(stepCard(container, keyA))
    pressKey(document.activeElement as Element, 'ArrowDown')
    expect(document.activeElement).toBe(stepCard(container, keyRule))
    pressKey(document.activeElement as Element, 'ArrowDown')
    expect(document.activeElement).toBe(stepCard(container, keyNested))
    pressKey(document.activeElement as Element, 'ArrowUp')
    expect(document.activeElement).toBe(stepCard(container, keyRule))
    pressKey(document.activeElement as Element, 'End')
    expect(document.activeElement).toBe(endButton(container))
    pressKey(document.activeElement as Element, 'Home')
    expect(document.activeElement).toBe(startButton(container))
    pressKey(document.activeElement as Element, 'Home')
    expect(document.activeElement).toBe(startButton(container))

    pressKey(startButton(container), 'ArrowDown')
    pressKey(stepCard(container, keyA), 'ArrowDown')
    // Left inside a branch focuses the parent rule; left on the root does nothing.
    pressKey(stepCard(container, keyRule), 'ArrowLeft')
    expect(document.activeElement).toBe(stepCard(container, keyRule))
    pressKey(stepCard(container, keyRule), 'ArrowRight')
    expect(document.activeElement).toBe(stepCard(container, keyNested))
    pressKey(stepCard(container, keyNested), 'ArrowLeft')
    expect(document.activeElement).toBe(stepCard(container, keyRule))
    expect(flow.commands).toEqual([])
    expect(flow.current().selection).toEqual({ kind: 'start' })
    // End clamps at End; Start clamps at Start.
    pressKey(document.activeElement as Element, 'End')
    pressKey(document.activeElement as Element, 'ArrowDown')
    expect(document.activeElement).toBe(endButton(container))
    pressKey(document.activeElement as Element, 'ArrowDown')
    expect(document.activeElement).toBe(endButton(container))
    pressKey(document.activeElement as Element, 'ArrowUp')
    expect(document.activeElement).toBe(stepCard(container, keyB))
    pressKey(document.activeElement as Element, 'Home')
    pressKey(document.activeElement as Element, 'ArrowUp')
    expect(document.activeElement).toBe(startButton(container))
    // Focus alone never selects.
    expect(flow.commands).toEqual([])
  })

  it('§2.5 row: a second → on a rule reaches its False branch and a nested rule cannot capture it', async () => {
    const flow = await mountFlow([
      {
        id: 'rule-1',
        name: 'Rule One',
        type: 'Rule',
        trueActions: [
          {
            id: 'nested-rule',
            name: 'Nested Rule',
            type: 'Rule',
            trueActions: [{ id: 'nested-true', name: 'Nested True', type: 'Notification' }],
            falseActions: [],
          },
          { id: 'step-t2', name: 'Step T2', type: 'Notification' },
        ],
        falseActions: [{ id: 'step-f', name: 'Step F', type: 'Notification' }],
      },
      { id: 'step-b', name: 'Step B', type: 'Notification' },
    ])
    const { container } = flow
    const keyRule = flow.keyForId('rule-1')
    const keyNested = flow.keyForId('nested-rule')
    const keyNestedTrue = flow.keyForId('nested-true')
    const keyF = flow.keyForId('step-f')
    pressKey(startButton(container), 'ArrowDown')
    expect(document.activeElement).toBe(stepCard(container, keyRule))
    pressKey(document.activeElement as Element, 'ArrowRight')
    expect(document.activeElement).toBe(stepCard(container, keyNested))
    pressKey(document.activeElement as Element, 'ArrowRight')
    expect(document.activeElement).toBe(stepCard(container, keyF))

    // The memory is for one keystroke only: a later → on the nested rule descends normally.
    pressKey(stepCard(container, keyRule), 'ArrowRight')
    expect(document.activeElement).toBe(stepCard(container, keyNested))
    pressKey(document.activeElement as Element, 'ArrowDown')
    expect(document.activeElement).toBe(stepCard(container, keyNestedTrue))
    pressKey(document.activeElement as Element, 'Home')
    pressKey(startButton(container), 'ArrowDown')
    pressKey(stepCard(container, keyRule), 'ArrowDown')
    expect(document.activeElement).toBe(stepCard(container, keyNested))
    pressKey(document.activeElement as Element, 'ArrowRight')
    expect(document.activeElement).toBe(stepCard(container, keyNestedTrue))
    expect(flow.commands).toEqual([])
  })

  it('§2.5 rows: Enter and Space select the focused node and keep focus on it', async () => {
    const flow = await mountFlow([
      { id: 'step-a', name: 'Step A', type: 'Notification' },
      { id: 'step-b', name: 'Step B', type: 'Notification' },
    ])
    const { container } = flow
    const keyA = flow.keyForId('step-a')
    const keyB = flow.keyForId('step-b')

    pressKey(document.activeElement as Element, 'ArrowDown')
    expect(document.activeElement).toBe(stepCard(container, keyA))
    pressKey(document.activeElement as Element, 'Enter')
    flow.root.flush()
    expect(flow.commands).toHaveLength(1)
    expect(flow.commands[0]?.action).toEqual({ kind: 'select', to: { kind: 'step', key: keyA } })
    expect(document.activeElement).toBe(stepCard(container, keyA))
    expect(flow.current().selection).toEqual({ kind: 'step', key: keyA })

    pressKey(document.activeElement as Element, 'ArrowDown')
    expect(document.activeElement).toBe(stepCard(container, keyB))
    pressKey(document.activeElement as Element, ' ')
    flow.root.flush()
    expect(flow.commands).toHaveLength(2)
    expect(flow.commands[1]?.action).toEqual({ kind: 'select', to: { kind: 'step', key: keyB } })
    expect(document.activeElement).toBe(stepCard(container, keyB))

    pressKey(document.activeElement as Element, 'End')
    expect(document.activeElement).toBe(endButton(container))
    pressKey(document.activeElement as Element, 'Enter')
    flow.root.flush()
    expect(flow.commands).toHaveLength(3)
    expect(flow.commands[2]?.action).toEqual({ kind: 'select', to: { kind: 'end' } })
    expect(document.activeElement).toBe(endButton(container))
  })

  it('read-only child ignores Move to… and Shift+F10 while keeping focus and selection', async () => {
    const flow = await mountFlow([
      {
        id: 'service-step',
        name: 'Service Step',
        type: 'Notification',
        trueActions: [{ id: 'stored-child', name: 'Stored Child', type: 'Notification' }],
      },
      { id: 'root-step', name: 'Root Step', type: 'Notification' },
    ])
    const { container } = flow
    const childKey = flow.keyForId('stored-child')
    pressKey(document.activeElement as Element, 'ArrowDown')
    pressKey(document.activeElement as Element, 'ArrowDown')
    const child = stepCard(container, childKey)
    expect(document.activeElement).toBe(child)
    expect(child.querySelector('button[aria-label^="Actions"]')).toBeNull()

    pressKey(child, 'F10', { shiftKey: true })
    flow.root.flush()
    expect(menuItems(container)).toEqual([])
    expect(flow.commands).toEqual([])
    expect(document.activeElement).toBe(child)

    pressKey(child, 'Enter')
    flow.root.flush()
    expect(flow.commands).toHaveLength(1)
    expect(flow.commands[0]?.action).toEqual({
      kind: 'select',
      to: { kind: 'step', key: childKey },
    })
  })

  it('§2.5 rows: an Escape that clears the selection stops there, and the next one reaches the host', async () => {
    const flow = await mountFlow([{ id: 'step-a', name: 'Step A', type: 'Notification' }])
    const keyA = flow.keyForId('step-a')
    const hostEscapes = vi.fn()
    const onHostKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        hostEscapes()
      }
    }
    window.addEventListener('keydown', onHostKey)
    try {
      pressKey(document.activeElement as Element, 'ArrowDown')
      pressKey(stepCard(flow.container, keyA), 'Enter')
      flow.root.flush()
      const first = pressKey(stepCard(flow.container, keyA), 'Escape')
      flow.root.flush()
      expect(flow.current().selection).toEqual({ kind: 'none' })
      expect(first.defaultPrevented).toBe(true)
      expect(hostEscapes).not.toHaveBeenCalled()

      const second = pressKey(stepCard(flow.container, keyA), 'Escape')
      expect(second.defaultPrevented).toBe(false)
      expect(hostEscapes).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('keydown', onHostKey)
    }
  })

  it('§2.5 rows: Escape clears selection; Delete confirms, dispatches once and focuses the previous node', async () => {
    const flow = await mountFlow([
      { id: 'step-a', name: 'Step A', type: 'Notification' },
      { id: 'step-b', name: 'Step B', type: 'Notification' },
    ])
    const { container } = flow
    const keyA = flow.keyForId('step-a')
    const keyB = flow.keyForId('step-b')

    pressKey(document.activeElement as Element, 'ArrowDown')
    pressKey(stepCard(container, keyA), 'Enter')
    flow.root.flush()
    expect(flow.commands).toHaveLength(1)
    pressKey(stepCard(container, keyA), 'Escape')
    flow.root.flush()
    expect(flow.commands).toHaveLength(2)
    expect(flow.commands[1]?.action).toEqual({ kind: 'select', to: { kind: 'none' } })
    expect(flow.current().selection).toEqual({ kind: 'none' })

    pressKey(stepCard(container, keyA), 'ArrowDown')
    expect(document.activeElement).toBe(stepCard(container, keyB))
    const confirm = vi.fn(() => true)
    window.confirm = confirm
    pressKey(stepCard(container, keyB), 'Delete')
    await flushMicrotasks()
    flow.root.flush()
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(flow.commands).toHaveLength(3)
    expect(flow.commands[2]?.action).toEqual({ kind: 'delete', key: keyB })
    expect(document.activeElement).toBe(stepCard(container, keyA))

    // Delete has no effect on Start or End.
    pressKey(startButton(container), 'Delete')
    pressKey(endButton(container), 'Delete')
    expect(flow.commands).toHaveLength(3)
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('§2.5 rows: Alt+arrows move one lane neighbour and announce the lane edge', async () => {
    const flow = await mountFlow([
      { id: 'step-a', name: 'Step A', type: 'Notification' },
      { id: 'step-b', name: 'Step B', type: 'Notification' },
      { id: 'step-c', name: 'Step C', type: 'Notification' },
    ])
    const { container } = flow
    const keyA = flow.keyForId('step-a')
    const keyC = flow.keyForId('step-c')

    pressKey(document.activeElement as Element, 'ArrowDown')
    pressKey(stepCard(container, keyA), 'ArrowUp', { altKey: true })
    flow.root.flush()
    expect(flow.commands).toEqual([])
    expect(container.querySelector('[data-flow-announcement="true"]')?.textContent).toContain(
      'start',
    )

    pressKey(stepCard(container, keyA), 'ArrowDown', { altKey: true })
    await flushMicrotasks()
    flow.root.flush()
    expect(flow.commands).toHaveLength(1)
    expect(flow.commands[0]?.action).toEqual({
      kind: 'move',
      key: keyA,
      to: { lane: { kind: 'root' }, before: keyC },
    })
    expect(flow.tree().rows.map((row) => row.key)).toEqual([flow.keyForId('step-b'), keyA, keyC])

    // Alt+arrows have no effect on Start and End.
    pressKey(startButton(container), 'ArrowDown', { altKey: true })
    pressKey(endButton(container), 'ArrowUp', { altKey: true })
    expect(flow.commands).toHaveLength(1)
  })

  it('§2.5 rows: + and Insert open the palette except on End', async () => {
    const calls: Slot[] = []
    const flow = await mountFlow([{ id: 'step-a', name: 'Step A', type: 'Notification' }], {
      onOpenInsertPalette: (at) => {
        calls.push(at)
      },
    })
    const { container } = flow
    pressKey(document.activeElement as Element, 'ArrowDown')
    expect(document.activeElement).toBe(stepCard(container, flow.keyForId('step-a')))
    pressKey(document.activeElement as Element, '+')
    expect(calls).toEqual([{ lane: { kind: 'root' }, before: null }])
    pressKey(document.activeElement as Element, 'Insert')
    expect(calls).toHaveLength(2)
    // Ctrl and Cmd with + are the browser's zoom keys.
    const zoomIn = pressKey(document.activeElement as Element, '+', { ctrlKey: true })
    const zoomInMac = pressKey(document.activeElement as Element, '+', { metaKey: true })
    expect(calls).toHaveLength(2)
    expect(zoomIn.defaultPrevented || zoomInMac.defaultPrevented).toBe(false)
    pressKey(document.activeElement as Element, 'End')
    expect(document.activeElement).toBe(endButton(container))
    pressKey(document.activeElement as Element, '+')
    pressKey(document.activeElement as Element, 'Insert')
    expect(calls).toHaveLength(2)
  })

  it('§2.5 rows: + opens the existing insert palette in Studio', async () => {
    const { container, root } = await mountStudio([
      { id: 'step-a', name: 'Step A', type: 'Notification' },
    ])
    pressKey(document.activeElement as Element, 'ArrowDown')
    pressKey(document.activeElement as Element, '+')
    await flushMicrotasks()
    root.flush()
    expect(container.textContent).toContain('Insert step:')
  })

  it('+ on a branch step adds the new step right after it, in the same branch', async () => {
    const { container, root } = await mountStudio([
      {
        id: 'rule',
        name: 'Rule',
        type: 'Rule',
        trueActions: [
          { id: 'first', name: 'First', type: 'Notification' },
          { id: 'second', name: 'Second', type: 'Notification' },
        ],
      },
      { id: 'tail', name: 'Tail', type: 'Notification' },
    ])
    const idsIn = (selector: string) =>
      Array.from(container.querySelectorAll<HTMLElement>(selector)).map((el) =>
        el.getAttribute('data-step-id'),
      )
    const before = idsIn('[data-step-id]')
    pressKey(document.activeElement as Element, 'ArrowDown')
    pressKey(document.activeElement as Element, 'ArrowRight')
    expect(document.activeElement?.getAttribute('data-step-id')).toBe('first')
    pressKey(document.activeElement as Element, '+')
    await flushMicrotasks()
    root.flush()
    clickButton(container, '+ Notification')
    await flushMicrotasks()
    root.flush()

    const after = idsIn('[data-step-id]')
    const added = after.find((id) => !before.includes(id))
    expect(added).toBeDefined()
    expect(after).toEqual(['rule', 'first', added, 'second', 'tail'])
  })

  it('read-only child ignores Alt+arrows, Delete and insert shortcuts', async () => {
    const paletteCalls = vi.fn()
    const flow = await mountFlow(
      [
        {
          id: 'service-step',
          name: 'Service Step',
          type: 'Notification',
          trueActions: [{ id: 'stored-child', name: 'Stored Child', type: 'Notification' }],
        },
        { id: 'root-step', name: 'Root Step', type: 'Notification' },
      ],
      { onOpenInsertPalette: paletteCalls },
    )
    const { container } = flow
    const childKey = flow.keyForId('stored-child')
    pressKey(document.activeElement as Element, 'ArrowDown')
    pressKey(document.activeElement as Element, 'ArrowDown')
    const child = stepCard(container, childKey)
    expect(document.activeElement).toBe(child)

    pressKey(child, 'ArrowDown', { altKey: true })
    pressKey(child, 'ArrowUp', { altKey: true })
    flow.root.flush()
    expect(flow.commands).toEqual([])
    expect(container.querySelector('[data-flow-announcement="true"]')?.textContent).toBe('')
    expect(document.activeElement).toBe(child)

    const confirm = vi.fn(() => true)
    window.confirm = confirm
    pressKey(child, 'Delete')
    await flushMicrotasks()
    flow.root.flush()
    expect(confirm).not.toHaveBeenCalled()
    expect(flow.commands).toEqual([])

    pressKey(child, '+')
    pressKey(child, 'Insert')
    expect(paletteCalls).not.toHaveBeenCalled()
    expect(flow.commands).toEqual([])
    expect(document.activeElement).toBe(child)

    pressKey(child, 'Enter')
    flow.root.flush()
    expect(flow.commands).toHaveLength(1)
    expect(flow.commands[0]?.action).toEqual({
      kind: 'select',
      to: { kind: 'step', key: childKey },
    })
  })

  it('W4: W1 valid case moved across branches by keyboard only and saved field for field', async () => {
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
    const { container, root, requests } = await mountStudio([targetRule, ...validRows, rootSibling])

    const focusRow = async (name: string): Promise<HTMLElement> => {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const active = activeInside(container)
        if (active !== null) {
          const card = active.closest<HTMLElement>('[data-step-key]')
          if (card?.getAttribute('aria-label') === name && card === active) {
            return card
          }
        }
        pressKey(active ?? container, 'ArrowDown')
        root.flush()
        await Promise.resolve()
      }
      throw new Error(`Could not focus ${name} using arrow keys`)
    }

    for (const row of validRows) {
      const card = await focusRow(row.name)
      pressKey(card, 'F10', { shiftKey: true })
      root.flush()
      const item = menuItems(container).find(
        (candidate) => candidate.textContent?.trim() === 'Move to end of True branch',
      )
      expect(item, `Move to end of True branch for ${row.name}`).toBeDefined()
      if (item !== undefined) {
        pressKey(item, 'Enter')
      }
      await flushMicrotasks()
      root.flush()
    }

    // Alt+arrows where they apply: swap the last moved step up then back down in the same lane.
    const lastCard = await focusRow('Pause')
    pressKey(lastCard, 'ArrowUp', { altKey: true })
    await flushMicrotasks()
    root.flush()
    pressKey(lastCard, 'ArrowDown', { altKey: true })
    await flushMicrotasks()
    root.flush()

    clickButton(container, 'Lifecycle and publishing')
    await flushMicrotasks()
    root.flush()
    clickButton(container, 'Save to JDV920')
    await flushMicrotasks()
    await flushMicrotasks()
    root.flush()

    expect(requests).toHaveLength(1)
    const posted = JSON.parse(String(requests[0]?.body['metaData'])) as Record<string, unknown>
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
  })

  it('E2 offers pointer drag and Move to… the same commands excluding origin', async () => {
    const steps = [
      { id: 'drag-me', name: 'Drag Me', type: 'Notification' },
      {
        id: 'rule-1',
        name: 'Rule One',
        type: 'Rule',
        trueActions: [{ id: 'true-a', name: 'True A', type: 'Notification' }],
        falseActions: [{ id: 'false-a', name: 'False A', type: 'Notification' }],
      },
      { id: 'root-b', name: 'Root B', type: 'Notification' },
    ]
    const opened = openTestOrchestration({ name: 'ORCH_Slice12', orchestrationSteps: steps })
    const sourceKey = stepKeyForStepId(opened, 'drag-me')
    if (sourceKey === undefined) {
      throw new Error('Missing drag-me key')
    }
    const openedTree = buildFlowTree(viewOrchestrationDraft(opened).rawSnapshot, opened.stepIndex)
    const declared = declareMoves(openedTree, sourceKey).filter(
      (candidate) => candidate.move !== null,
    )
    expect(declared.length).toBeGreaterThan(1)

    const menuLabelMount = await mountFlow(steps, { doc: opened })
    actionsButton(menuLabelMount.container, sourceKey).click()
    menuLabelMount.root.flush()
    expect(menuItems(menuLabelMount.container).map((item) => item.textContent?.trim())).toEqual(
      declared.map((candidate) => candidate.label),
    )
    menuLabelMount.root.dispose()
    roots.splice(roots.indexOf(menuLabelMount.root), 1)

    const menuCommands: string[] = []
    for (const candidate of declared) {
      const flow = await mountFlow(steps, { doc: opened })
      actionsButton(flow.container, sourceKey).click()
      flow.root.flush()
      const item = menuItems(flow.container).find(
        (menuItem) => menuItem.textContent?.trim() === candidate.label,
      )
      expect(item, `Move to… item ${candidate.label}`).toBeDefined()
      item?.click()
      flow.root.flush()
      expect(flow.commands).toHaveLength(1)
      menuCommands.push(
        JSON.stringify({
          key: sourceKey,
          to: flow.commands[0]?.action.kind === 'move' ? flow.commands[0].action.to : null,
        }),
      )
      flow.root.dispose()
      roots.splice(roots.indexOf(flow.root), 1)
    }

    const pointerCandidateCommands = declared.map((candidate) =>
      JSON.stringify({ key: sourceKey, to: candidate.move }),
    )
    expect(new Set(menuCommands)).toEqual(new Set(pointerCandidateCommands))
    expect(menuCommands).toHaveLength(declared.length)

    // Spot-check that a real pointer drag dispatches the same declared command.
    for (const label of ['Move before True A', 'Move to end of False branch'] as const) {
      const candidate = declared.find((item) => item.label === label)
      expect(candidate).toBeDefined()
      if (candidate === undefined) {
        throw new Error(`Missing declared candidate ${label}`)
      }
      const command = await dragCommandTo(steps, 'drag-me', candidate.state(), opened)
      expect(command?.action.kind).toBe('move')
      expect(
        JSON.stringify({
          key: sourceKey,
          to: command?.action.kind === 'move' ? command.action.to : null,
        }),
      ).toBe(JSON.stringify({ key: sourceKey, to: candidate.move }))
    }
  })

  it('E6 records one command per key gesture and zero for cancel or a lane edge', async () => {
    const steps = [
      { id: 'step-a', name: 'Step A', type: 'Notification' },
      { id: 'step-b', name: 'Step B', type: 'Notification' },
    ]
    const focusFirst = async (flow: MountedFlow): Promise<HTMLElement> => {
      pressKey(document.activeElement as Element, 'ArrowDown')
      const key = flow.keyForId('step-a')
      expect(document.activeElement).toBe(stepCard(flow.container, key))
      return stepCard(flow.container, key)
    }

    const enter = await mountFlow(steps)
    pressKey(await focusFirst(enter), 'Enter')
    enter.root.flush()
    expect(enter.commands).toHaveLength(1)

    const space = await mountFlow(steps)
    pressKey(await focusFirst(space), ' ')
    space.root.flush()
    expect(space.commands).toHaveLength(1)

    const altMove = await mountFlow(steps)
    pressKey(await focusFirst(altMove), 'ArrowDown', { altKey: true })
    altMove.root.flush()
    expect(altMove.commands).toHaveLength(1)
    expect(altMove.commands[0]?.action.kind).toBe('move')

    const edge = await mountFlow(steps)
    const edgeCard = await focusFirst(edge)
    pressKey(edgeCard, 'ArrowUp', { altKey: true })
    edge.root.flush()
    expect(edge.commands).toEqual([])
    expect(edge.container.querySelector('[data-flow-announcement="true"]')?.textContent).toContain(
      'start',
    )

    const del = await mountFlow(steps)
    window.confirm = vi.fn(() => true)
    pressKey(await focusFirst(del), 'Delete')
    await flushMicrotasks()
    del.root.flush()
    expect(del.commands).toHaveLength(1)
    expect(del.commands[0]?.action.kind).toBe('delete')

    const cancelled = await mountFlow(steps)
    window.confirm = vi.fn(() => false)
    pressKey(await focusFirst(cancelled), 'Delete')
    await flushMicrotasks()
    cancelled.root.flush()
    expect(cancelled.commands).toEqual([])

    const menuChoice = await mountFlow(steps)
    const menuCard = await focusFirst(menuChoice)
    pressKey(menuCard, 'F10', { shiftKey: true })
    menuChoice.root.flush()
    const menuItem = menuItems(menuChoice.container)[0]
    expect(menuItem).toBeDefined()
    if (menuItem !== undefined) {
      pressKey(menuItem, 'Enter')
    }
    menuChoice.root.flush()
    expect(menuChoice.commands).toHaveLength(1)
    expect(menuChoice.commands[0]?.action.kind).toBe('move')

    const escape = await mountFlow(steps)
    const escapeCard = await focusFirst(escape)
    pressKey(escapeCard, 'F10', { shiftKey: true })
    escape.root.flush()
    expect(menuItems(escape.container).length).toBeGreaterThan(0)
    pressKey(document.activeElement as Element, 'Escape')
    escape.root.flush()
    expect(escape.commands).toEqual([])
    expect(menuItems(escape.container)).toEqual([])
  })

  it('E4 refuses a stale Move to… choice after undo and leaves the document unchanged', async () => {
    const steps = [
      { id: 'step-a', name: 'Step A', type: 'Notification' },
      { id: 'step-b', name: 'Step B', type: 'Notification' },
      { id: 'step-c', name: 'Step C', type: 'Notification' },
    ]
    const flow = await mountFlow(steps)
    const keyA = flow.keyForId('step-a')
    pressKey(document.activeElement as Element, 'ArrowDown')
    expect(document.activeElement).toBe(stepCard(flow.container, keyA))
    pressKey(stepCard(flow.container, keyA), 'ArrowDown', { altKey: true })
    await flushMicrotasks()
    flow.root.flush()
    expect(flow.commands).toHaveLength(1)
    expect(flow.current().revision).toBeGreaterThan(flow.doc.revision)

    pressKey(stepCard(flow.container, keyA), 'F10', { shiftKey: true })
    flow.root.flush()
    const firstLabel = menuItems(flow.container)[0]?.textContent?.trim()
    expect(firstLabel).toBeDefined()

    const changed = undoWorkbenchDoc(flow.current())
    flow.setCurrent(changed)
    await flushMicrotasks()
    flow.root.flush()
    const snapshotBefore = currentWireSnapshot(flow.current())
    const selectionBefore = flow.current().selection
    const staleItem = menuItems(flow.container).find(
      (item) => item.textContent?.trim() === firstLabel,
    )
    expect(staleItem).toBeDefined()
    if (staleItem !== undefined) {
      pressKey(staleItem, 'Enter')
    }
    await flushMicrotasks()
    flow.root.flush()
    expect(flow.outcomes.at(-1)?.result).toBe('rejected')
    expect(currentWireSnapshot(flow.current())).toEqual(snapshotBefore)
    expect(flow.current().selection).toEqual(selectionBefore)
  })
})
