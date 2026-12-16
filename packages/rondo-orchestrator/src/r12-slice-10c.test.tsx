// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { FlowCanvas } from './FlowCanvas.tsx'
import {
  analyzeOrchestrationGraph,
  createOfflineStudioClient,
  openWorkbenchDoc,
  viewOrchestrationDraft,
  type CanvasCommand,
  type WorkbenchAsyncTicket,
} from './core.ts'
import { OrchestratorStudio } from './index.ts'
import type { StudioSingleUdoResponse } from './studio-client.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
CSSStyleSheet.prototype.insertRule = () => 0

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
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

function pointerEvent(type: string, clientX: number, clientY: number): PointerEvent {
  return new PointerEvent(type, { clientX, clientY, button: 0, bubbles: true, cancelable: true })
}

function readOnlyChildRows(): readonly Record<string, unknown>[] {
  return [
    {
      id: 'service-step',
      name: 'Service Step',
      type: 'Notification',
      trueActions: [{ id: 'stored-child', name: 'Stored Child', type: 'Notification' }],
    },
    { id: 'root-step', name: 'Root Step', type: 'Notification' },
  ]
}

function openDoc(rows: readonly Record<string, unknown>[], name: string) {
  const single: StudioSingleUdoResponse = {
    omwObjectName: name,
    name,
    description: `${name} description`,
    udoType: 'ORCH',
    productCode: '41',
    lifecycle: 'personal',
    metaData: {
      name,
      shortDesc: `${name} description`,
      description: `${name} description`,
      productCode: '41',
      orchestrationSteps: rows,
    },
    rawEnvelope: {},
  }
  const opened = openWorkbenchDoc({ family: 'orchestration', single })
  if (opened.family !== 'orchestration') {
    throw new Error('Expected orchestration workbench doc')
  }
  return opened
}

function testTicket(doc: ReturnType<typeof openDoc>): WorkbenchAsyncTicket {
  return {
    sessionId: 1,
    docLoadId: 1,
    family: 'orchestration',
    omwObjectName: doc.server.omwObjectName,
    revision: doc.revision,
    baseFingerprint: doc.baseFingerprint,
  }
}

describe('R12 slice 10c read-only children of non-Rule steps', () => {
  const roots: { dispose(): void }[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('draws stored children of a non-Rule read-only with no drag and no lane insert control', async () => {
    const opened = openDoc(readOnlyChildRows(), 'ORCH_ReadOnlyChild')
    const doc = viewOrchestrationDraft(opened)
    const commands: CanvasCommand[] = []
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <FlowCanvas
        doc={doc}
        analysis={analyzeOrchestrationGraph(doc)}
        selection={{ kind: 'none' }}
        stepIndex={opened.stepIndex}
        showEditControls
        captureDocumentTicket={() => testTicket(opened)}
        dispatch={(command) => commands.push(command)}
      />,
    )
    root.flush()
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (
        this.getAttribute('data-flow-stage-scroll') === 'true' ||
        this.getAttribute('data-flow-stage-host') === 'true'
      ) {
        return makeRect(0, 0, 600, 400)
      }
      if (this.getAttribute('data-step-id') === 'stored-child') {
        return makeRect(0, 138, 220, 56)
      }
      return makeRect(0, 0, 0, 0)
    })

    const child = container.querySelector<HTMLElement>('[data-step-id="stored-child"]')
    expect(child).not.toBeNull()
    if (child === null) {
      return
    }
    const marking = 'Read-only: stored under a non-Rule step'
    expect(child.textContent).toContain(marking)
    expect(child.getAttribute('aria-label')).toContain('Stored Child')
    expect(child.getAttribute('aria-label')).toContain(marking)
    expect(child.hasAttribute('data-drag-id')).toBe(false)
    expect(child.querySelector('[draggable="true"]')).toBeNull()
    expect(child.querySelector('[title="Drag step to reorder"]')).toBeNull()
    expect(child.textContent).not.toContain('Drag')
    expect(child.querySelector('[aria-label^="Move "]')).toBeNull()
    expect(child.querySelector('[aria-label^="Delete "]')).toBeNull()

    const insertButtons = [...container.querySelectorAll<HTMLElement>('button')].filter((button) =>
      (button.getAttribute('aria-label') ?? '').startsWith('Insert step at '),
    )
    expect(insertButtons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Insert step at root:0',
      'Insert step at root:1',
      'Insert step at root:2',
    ])
    expect(container.querySelector('[aria-label*=":true:"]')).toBeNull()
    expect(container.querySelector('[aria-label*=":false:"]')).toBeNull()

    const parentCard = container.querySelector<HTMLElement>('[data-step-id="service-step"]')
    expect(parentCard?.hasAttribute('data-drag-id')).toBe(true)
    expect(parentCard?.querySelector('[title="Drag step to reorder"]')).not.toBeNull()

    child.dispatchEvent(pointerEvent('pointerdown', 30, 150))
    window.dispatchEvent(pointerEvent('pointermove', 30, 250))
    window.dispatchEvent(pointerEvent('pointerup', 30, 250))
    root.flush()
    await flushMicrotasks()
    root.flush()
    expect(commands).toEqual([])
    expect(container.querySelector('[data-drag-floating="true"]')).toBeNull()
    expect(container.querySelector('[data-dragging="true"]')).toBeNull()
  })

  it('shows selected read-only child in the inspector without editable fields', async () => {
    const name = 'ORCH_ReadOnlyInspector'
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
      updatedAt: '2026-12-16 00:00:00',
      owner: 'JDE_DEV',
    }
    const metaData = {
      name,
      shortDesc: `${name} description`,
      description: `${name} description`,
      productCode: '41',
      inputs: [],
      orchestrationSteps: readOnlyChildRows(),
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
    roots.push(root)
    root.render(<OrchestratorStudio studioClient={readClient} />)
    root.flush()
    await flushMicrotasks()
    root.flush()
    if (container.textContent?.includes('Show Inspector')) {
      const show = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
        button.textContent?.includes('Show Inspector'),
      )
      expect(show).toBeDefined()
      show?.click()
      await flushMicrotasks()
      root.flush()
    }

    const child = container.querySelector<HTMLElement>('[data-step-id="stored-child"]')
    expect(child).not.toBeNull()
    child?.click()
    await flushMicrotasks()
    root.flush()

    const inspector = container.querySelector<HTMLElement>(
      'aside[aria-label="Step and Orchestration Inspector"]',
    )
    expect(inspector).not.toBeNull()
    expect(inspector?.textContent).toContain('Read-only: stored under a non-Rule step')
    const editableFields = [
      ...(inspector?.querySelectorAll<HTMLElement>('input, textarea, select') ?? []),
    ].filter((field) => field.getAttribute('data-inspector-filter') !== 'true')
    expect(editableFields).toHaveLength(0)
    expect(inspector?.querySelector('[data-inspector-filter="true"]')).not.toBeNull()
    expect(inspector?.textContent).not.toContain('Step Name')
    expect(inspector?.textContent).not.toContain('Add mapping')
  })
})
