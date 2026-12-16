// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { installDragResourceLedger, type DragResourceLedger } from '@tamesystems/rondo-ui/testing'

import { FormRecorderPanel } from './FormRecorderPanel.tsx'
import { FlowCanvas } from './FlowCanvas.tsx'
import { LogicExtensionEditor } from './LogicExtensionEditor.tsx'
import type { FormRequestDoc, LogicExtensionDoc } from './component-codecs.ts'
import {
  analyzeOrchestrationGraph,
  createStepBaseline,
  foldStepIdentity,
  type StepIndex,
} from './core.ts'
import type { OrchestrationDocument } from './graph-ir.ts'
import { createOfflineStudioClient } from './sample-studio.ts'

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

function pointerEvent(type: string, clientX: number, clientY: number, button = 0): PointerEvent {
  return new PointerEvent(type, { clientX, clientY, button, bubbles: true, cancelable: true })
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

function waitPastClickSuppression(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 100))
}

function expectClean(ledger: DragResourceLedger): void {
  expect(ledger.listeners).toEqual([])
  expect(ledger.pendingTimeouts).toBe(0)
  expect(ledger.pendingFrames).toBe(0)
  expect(document.querySelector('[data-drag-floating="true"]')).toBeNull()
}

function orchestrationDoc(): OrchestrationDocument {
  const rawSnapshot = {
    name: 'Drag Test',
    description: 'Drag test orchestration',
    productCode: '41',
    orchestrationSteps: [
      { id: 'step-a', name: 'Step A', type: 'Notification' },
      { id: 'step-b', name: 'Step B', type: 'Notification' },
    ],
  }
  return {
    omwObjectName: 'ORCH_Drag',
    name: 'Drag Test',
    description: 'Drag test orchestration',
    productCode: '41',
    lifecycle: 'personal',
    inputs: [],
    outputs: [],
    sourceFingerprint: 'fp',
    rawSnapshot,
    steps: [
      {
        id: 'step-a',
        name: 'Step A',
        type: 'Notification',
        transformations: [],
        trueActions: [],
        falseActions: [],
        extra: {},
      },
      {
        id: 'step-b',
        name: 'Step B',
        type: 'Notification',
        transformations: [],
        trueActions: [],
        falseActions: [],
        extra: {},
      },
    ],
  }
}

function stepIndexFor(doc: OrchestrationDocument): StepIndex {
  return foldStepIdentity(
    createStepBaseline({ namespace: 'consumer-drag', snapshot: doc.rawSnapshot }),
    [],
  ).index
}

function ticketFor(doc: OrchestrationDocument) {
  return {
    sessionId: 1,
    docLoadId: 1,
    family: 'orchestration' as const,
    omwObjectName: doc.omwObjectName,
    revision: 0,
    baseFingerprint: doc.sourceFingerprint,
  }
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

function lexTicket() {
  return {
    sessionId: 1,
    docLoadId: 1,
    family: 'logic_extension' as const,
    omwObjectName: 'LEX_Drag',
    revision: 0,
    baseFingerprint: 'fp',
  }
}

function logicExtensionDoc(): LogicExtensionDoc {
  return {
    kind: 'logic_extension',
    name: 'LEX_Drag',
    description: 'Logic extension drag test',
    parameters: [],
    statements: [
      { id: 'stmt-a', kind: 'assignment', target: 'A', expression: '1', extra: {} },
      { id: 'stmt-b', kind: 'assignment', target: 'B', expression: '2', extra: {} },
    ],
    statementCount: 2,
    sourceFingerprint: 'fp',
    rawSnapshot: {},
  }
}

describe('M10 E5 drag consumers clean up their listeners', () => {
  const roots: { dispose(): void }[] = []
  let ledger: DragResourceLedger | undefined

  afterEach(() => {
    ledger?.restore()
    ledger = undefined
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    document.body.innerHTML = ''
  })

  function mount(node: RemixNode): {
    readonly container: HTMLElement
    readonly root: ReturnType<typeof createRoot>
  } {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(node)
    root.flush()
    return { container, root }
  }

  it('FlowCanvas ends a drag with zero window listeners, timers or frames', async () => {
    const doc = orchestrationDoc()
    const analysis = analyzeOrchestrationGraph(doc)
    const { container, root } = mount(
      <FlowCanvas
        doc={doc}
        analysis={analysis}
        selection={{ kind: 'none' }}
        stepIndex={stepIndexFor(doc)}
        captureDocumentTicket={() => ticketFor(doc)}
        dispatch={vi.fn()}
      />,
    )
    const card = container.querySelector<HTMLElement>('[data-step-id="step-a"]')
    expect(card).not.toBeNull()
    ledger = installDragResourceLedger()
    card?.dispatchEvent(pointerEvent('pointerdown', 50, 30))
    expect(ledger.listenerCount('keydown')).toBe(1)
    window.dispatchEvent(pointerEvent('pointermove', 90, 30))
    window.dispatchEvent(pointerEvent('pointerup', 90, 30))
    await waitPastClickSuppression()
    root.flush()
    expectClean(ledger)
  })

  it('FlowCanvas unmounts mid-drag without leaving listeners or committing', async () => {
    const doc = orchestrationDoc()
    const analysis = analyzeOrchestrationGraph(doc)
    const onCommit = vi.fn()
    const { container, root } = mount(
      <FlowCanvas
        doc={doc}
        analysis={analysis}
        selection={{ kind: 'none' }}
        stepIndex={stepIndexFor(doc)}
        captureDocumentTicket={() => ticketFor(doc)}
        dispatch={onCommit}
      />,
    )
    const card = container.querySelector<HTMLElement>('[data-step-id="step-a"]')
    expect(card).not.toBeNull()
    ledger = installDragResourceLedger()
    card?.dispatchEvent(pointerEvent('pointerdown', 50, 30))
    expect(ledger.listenerCount('keydown')).toBe(1)
    window.dispatchEvent(pointerEvent('pointermove', 90, 30))
    root.dispose()
    root.flush()
    await flushMicrotasks()
    expectClean(ledger)
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('FormRecorderPanel ends a drag with zero window listeners, timers or frames', async () => {
    const { container, root } = mount(
      <FormRecorderPanel
        doc={formRequestDoc()}
        studioClient={createOfflineStudioClient()}
        onApplyCompiled={vi.fn()}
      />,
    )
    const preset = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('P4113_W4113A'),
    )
    expect(preset).toBeDefined()
    preset?.click()
    await flushMicrotasks()
    root.flush()
    const okButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('OK (Post Transfer)'),
    )
    expect(okButton).toBeDefined()
    okButton?.click()
    await flushMicrotasks()
    root.flush()
    okButton?.click()
    await flushMicrotasks()
    root.flush()
    const grip = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Drag to reorder recorded action 1"]',
    )
    expect(grip).not.toBeNull()
    ledger = installDragResourceLedger()
    grip?.dispatchEvent(pointerEvent('pointerdown', 50, 30))
    expect(ledger.listenerCount('keydown')).toBe(1)
    window.dispatchEvent(pointerEvent('pointermove', 90, 30))
    window.dispatchEvent(pointerEvent('pointerup', 90, 30))
    await waitPastClickSuppression()
    root.flush()
    expectClean(ledger)
  })

  it('FormRecorderPanel unmounts mid-drag without leaving listeners', async () => {
    const { container, root } = mount(
      <FormRecorderPanel
        doc={formRequestDoc()}
        studioClient={createOfflineStudioClient()}
        onApplyCompiled={vi.fn()}
      />,
    )
    const preset = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('P4113_W4113A'),
    )
    preset?.click()
    await flushMicrotasks()
    root.flush()
    const okButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('OK (Post Transfer)'),
    )
    okButton?.click()
    await flushMicrotasks()
    root.flush()
    okButton?.click()
    await flushMicrotasks()
    root.flush()
    const grip = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Drag to reorder recorded action 1"]',
    )
    expect(grip).not.toBeNull()
    ledger = installDragResourceLedger()
    grip?.dispatchEvent(pointerEvent('pointerdown', 50, 30))
    expect(ledger.listenerCount('keydown')).toBe(1)
    window.dispatchEvent(pointerEvent('pointermove', 90, 30))
    root.dispose()
    root.flush()
    await flushMicrotasks()
    expectClean(ledger)
  })

  it('LogicExtensionEditor ends a drag with zero window listeners, timers or frames', async () => {
    const { container, root } = mount(
      <LogicExtensionEditor
        doc={logicExtensionDoc()}
        studioClient={createOfflineStudioClient()}
        onChange={vi.fn()}
        captureEditTicket={lexTicket}
        isEditTicketCurrent={() => true}
        commitEdit={() => 'applied'}
      />,
    )
    const card = container.querySelector<HTMLElement>('[data-drag-id="stmt-a"]')
    const grip = card?.querySelector<HTMLElement>(
      '[title="Drag to reorder across root, THEN/ELSE, or While blocks"]',
    )
    expect(grip).not.toBeNull()
    ledger = installDragResourceLedger()
    grip?.dispatchEvent(pointerEvent('pointerdown', 50, 30))
    expect(ledger.listenerCount('keydown')).toBe(1)
    window.dispatchEvent(pointerEvent('pointermove', 90, 30))
    window.dispatchEvent(pointerEvent('pointerup', 90, 30))
    await waitPastClickSuppression()
    root.flush()
    expectClean(ledger)
  })

  it('LogicExtensionEditor unmounts mid-drag without leaving listeners', async () => {
    const { container, root } = mount(
      <LogicExtensionEditor
        doc={logicExtensionDoc()}
        studioClient={createOfflineStudioClient()}
        onChange={vi.fn()}
        captureEditTicket={lexTicket}
        isEditTicketCurrent={() => true}
        commitEdit={() => 'applied'}
      />,
    )
    const card = container.querySelector<HTMLElement>('[data-drag-id="stmt-a"]')
    const grip = card?.querySelector<HTMLElement>(
      '[title="Drag to reorder across root, THEN/ELSE, or While blocks"]',
    )
    expect(grip).not.toBeNull()
    ledger = installDragResourceLedger()
    grip?.dispatchEvent(pointerEvent('pointerdown', 50, 30))
    expect(ledger.listenerCount('keydown')).toBe(1)
    window.dispatchEvent(pointerEvent('pointermove', 90, 30))
    root.dispose()
    root.flush()
    await flushMicrotasks()
    expectClean(ledger)
  })
})
