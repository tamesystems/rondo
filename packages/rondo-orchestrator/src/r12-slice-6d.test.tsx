// @vitest-environment happy-dom
import { createRoot, type Handle } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { FlowCanvas } from './FlowCanvas.tsx'
import {
  analyzeOrchestrationGraph,
  applyCanvasCommand,
  createOfflineStudioClient,
  viewOrchestrationDraft,
  type CanvasCommand,
} from './core.ts'
import { OrchestratorStudio } from './index.ts'
import { TEST_EDIT_CONTEXT, openTestOrchestration, testTicket } from './testing.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
CSSStyleSheet.prototype.insertRule = () => 0

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

function clickButton(container: HTMLElement, text: string, role?: 'tab'): void {
  const selector = role ? `button[role="${role}"]` : 'button'
  const btn = Array.from(container.querySelectorAll<HTMLButtonElement>(selector)).find((b) =>
    b.textContent?.includes(text),
  )
  expect(btn, `Expected button "${text}"`).toBeDefined()
  btn?.click()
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

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, { clientX, clientY, button, bubbles: true, cancelable: true })
}

async function mountStudio(rows: readonly Record<string, unknown>[]): Promise<{
  readonly container: HTMLElement
  readonly root: ReturnType<typeof createRoot>
}> {
  const name = 'ORCH_Slice6d'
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
    inputs: [],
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
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(<OrchestratorStudio studioClient={readClient} />)
  root.flush()
  await flushMicrotasks()
  root.flush()
  return { container, root }
}

describe('R12 slice 6d: Flow canvas identifies dragged and paused cards by StepKey', () => {
  const roots: { dispose(): void }[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    globalThis.localStorage?.clear()
  })

  it('local debugger paused on one duplicate native ID marks only that card as paused', async () => {
    const mounted = await mountStudio([
      { id: 'dup', name: 'First Duplicate', type: 'Notification' },
      { id: 'dup', name: 'Second Duplicate', type: 'Notification' },
    ])
    roots.push(mounted.root)
    clickButton(mounted.container, 'Debugger')
    await flushMicrotasks()
    mounted.root.flush()
    clickButton(mounted.container, 'Start Local Debug')
    await flushMicrotasks()
    await flushMicrotasks()
    mounted.root.flush()

    const cards = Array.from(
      mounted.container.querySelectorAll<HTMLElement>('[data-step-id="dup"]'),
    )
    expect(cards).toHaveLength(2)
    const paused = cards.find((card) => card.textContent?.includes('Paused Here'))
    const other = cards.find((card) => !card.textContent?.includes('Paused Here'))
    expect(paused, 'one duplicate card shows Paused Here').toBeDefined()
    expect(other, 'the other duplicate card has no paused state').toBeDefined()
    if (paused === undefined || other === undefined) {
      return
    }
    expect(paused.getAttribute('aria-label')).toBe('First Duplicate')
    expect(other.getAttribute('aria-label')).toBe('Second Duplicate')
    expect(paused.className).not.toBe(other.className)
  })

  it('dragging one of two cards with the same native ID marks only it, floats only it and commits its key', async () => {
    const rows = [
      { id: 'dup', name: 'First Duplicate', type: 'Notification' },
      { id: 'dup', name: 'Second Duplicate', type: 'Notification' },
    ]
    const opened = openTestOrchestration({ name: 'Duplicate Drag', orchestrationSteps: rows })
    const keyA = opened.stepIndex.keys[0]
    const keyB = opened.stepIndex.keys[1]
    if (keyA === undefined || keyB === undefined) {
      throw new Error('Expected two step keys')
    }
    const commands: CanvasCommand[] = []
    let current = opened
    let updateFlow: (() => void) | undefined
    function ControlledFlow(handle: Handle<Record<string, never>>) {
      updateFlow = () => {
        void handle.update()
      }
      return () => {
        const currentDraft = viewOrchestrationDraft(current)
        return (
          <FlowCanvas
            doc={currentDraft}
            analysis={analyzeOrchestrationGraph(currentDraft)}
            selection={{ kind: 'none' }}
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

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const tag = this.getAttribute('data-flow-stage-scroll')
      if (tag === 'true' || this.getAttribute('data-flow-stage-host') === 'true') {
        return makeRect(0, 0, 600, 400)
      }
      if (this.getAttribute('data-step-key') === keyA) {
        return makeRect(0, 66, 220, 56)
      }
      if (this.getAttribute('data-drag-floating') === 'true') {
        return makeRect(0, 0, 220, 56)
      }
      return makeRect(0, 0, 0, 0)
    })

    const cardA = container.querySelector<HTMLElement>(`[data-step-key="${keyA}"]`)
    const cardB = container.querySelector<HTMLElement>(`[data-step-key="${keyB}"]`)
    expect(cardA).not.toBeNull()
    expect(cardB).not.toBeNull()
    if (cardA === null || cardB === null) {
      return
    }
    const classABefore = cardA.className
    const classBBefore = cardB.className

    cardA.dispatchEvent(pointerEvent('pointerdown', 30, 84))
    window.dispatchEvent(pointerEvent('pointermove', 30, 150))
    await flushMicrotasks()
    root.flush()
    updateFlow?.()
    await flushMicrotasks()
    root.flush()

    const floating = Array.from(
      document.body.querySelectorAll<HTMLElement>('[data-drag-floating="true"]'),
    )
    expect(floating).toHaveLength(1)
    expect(floating[0]?.textContent).toContain('First Duplicate')
    expect(floating[0]?.textContent).not.toContain('Second Duplicate')
    expect(cardA.className).not.toBe(classABefore)
    expect(cardB.className).toBe(classBBefore)

    window.dispatchEvent(pointerEvent('pointerup', 30, 150))
    await flushMicrotasks()
    root.flush()

    expect(commands).toHaveLength(1)
    expect(commands[0]?.action).toEqual({
      kind: 'move',
      key: keyA,
      to: { lane: { kind: 'root' }, before: null },
    })
    const committed = applyCanvasCommand(opened, commands[0] as CanvasCommand, TEST_EDIT_CONTEXT)
    expect(committed.kind).toBe('applied')
    if (committed.kind !== 'applied') {
      return
    }
    expect(viewOrchestrationDraft(committed.doc).steps.map((step) => step.name)).toEqual([
      'Second Duplicate',
      'First Duplicate',
    ])
  })
})
