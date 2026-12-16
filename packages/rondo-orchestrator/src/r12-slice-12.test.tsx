// @vitest-environment happy-dom
import { createRoot, type Handle } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { FlowCanvas } from './FlowCanvas.tsx'
import {
  analyzeOrchestrationGraph,
  applyCanvasCommand,
  createOfflineStudioClient,
  createStudioWriteClient,
  OrchestratorStudio,
  viewOrchestrationDraft,
  type CanvasCommand,
  type OrchestrationWorkbenchDoc,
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

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

function pressKey(
  target: EventTarget,
  key: string,
  init: { readonly altKey?: boolean; readonly shiftKey?: boolean } = {},
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    altKey: init.altKey === true,
    shiftKey: init.shiftKey === true,
    bubbles: true,
    cancelable: true,
  })
  target.dispatchEvent(event)
  return event
}

function startButton(container: HTMLElement): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>('[data-node="start"] button')
  expect(button).not.toBeNull()
  if (button === null) {
    throw new Error('Missing Start node')
  }
  return button
}

function endButton(container: HTMLElement): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>('[data-node="end"] button')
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

interface MountedFlow {
  readonly container: HTMLElement
  readonly root: ReturnType<typeof createRoot>
  readonly doc: OrchestrationWorkbenchDoc
  readonly commands: CanvasCommand[]
  readonly keyForId: (id: string) => StepKey
  readonly current: () => OrchestrationWorkbenchDoc
}

const roots: { dispose(): void }[] = []
const originalInnerWidth = window.innerWidth

function setViewportWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  })
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  vi.restoreAllMocks()
  setViewportWidth(originalInnerWidth)
  document.body.innerHTML = ''
  globalThis.localStorage?.clear()
})

async function mountFlow(steps: readonly Record<string, unknown>[]): Promise<MountedFlow> {
  const opened = openTestOrchestration({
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
  const commands: CanvasCommand[] = []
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
            if (result.kind === 'applied') {
              current = result.doc
              updateFlow?.()
            }
          }}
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
  return { container, root, doc: opened, commands, keyForId, current: () => current }
}

async function mountStudio(rows: readonly Record<string, unknown>[]): Promise<{
  readonly container: HTMLElement
  readonly root: ReturnType<typeof createRoot>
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
    fetch: async () =>
      new Response(JSON.stringify({ omwObjectName: name, success: true }), { status: 200 }),
  })
  const writeClient: StudioWriteClient = liveWrite
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  root.render(<OrchestratorStudio studioClient={readClient} studioWriteClient={writeClient} />)
  root.flush()
  await flushMicrotasks()
  root.flush()
  return { container, root }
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
    pressKey(stepCard(container, keyRule), 'ArrowLeft')
    expect(document.activeElement).toBe(stepCard(container, keyRule))
    pressKey(stepCard(container, keyRule), 'ArrowRight')
    expect(document.activeElement).toBe(stepCard(container, keyNested))
    pressKey(stepCard(container, keyNested), 'ArrowLeft')
    expect(document.activeElement).toBe(stepCard(container, keyRule))
    expect(flow.commands).toEqual([])
    expect(flow.current().selection).toEqual({ kind: 'start' })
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
})
