// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { FlowCanvas } from './FlowCanvas.tsx'
import {
  analyzeOrchestrationGraph,
  createStepBaseline,
  foldStepIdentity,
  type CanvasCommand,
  type CanvasSelection,
  type StepKey,
} from './core.ts'
import type { OrchestrationDocument } from './graph-ir.ts'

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

function orchestrationSnapshot(): Record<string, unknown> {
  return {
    name: 'Selection Test',
    orchestrationSteps: [
      { id: 'step-a', name: 'Step A', type: 'Notification', tag: 'A' },
      { id: 'step-b', name: 'Step B', type: 'Notification', tag: 'B' },
    ],
  }
}

function orchestrationDoc(): OrchestrationDocument {
  const rawSnapshot = orchestrationSnapshot()
  return {
    omwObjectName: 'ORCH_Select',
    name: 'Selection Test',
    description: 'Selection test orchestration',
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

describe('M10 E6 FlowCanvas single selection path', () => {
  const roots: { dispose(): void }[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    document.body.innerHTML = ''
  })

  function mount(selectedKey?: StepKey): {
    readonly container: HTMLElement
    readonly commands: CanvasCommand[]
    readonly keyA: StepKey
    readonly keyB: StepKey
  } {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    const commands: CanvasCommand[] = []
    const doc = orchestrationDoc()
    const stepIndex = foldStepIdentity(
      createStepBaseline({ namespace: 'selection-test', snapshot: orchestrationSnapshot() }),
      [],
    ).index
    const byTag = new Map<string, StepKey>()
    for (const entry of stepIndex.entries) {
      const raw = (orchestrationSnapshot()['orchestrationSteps'] as Record<string, unknown>[])[
        entry.path[1] as number
      ]
      const tag = raw?.['tag']
      if (typeof tag === 'string') {
        byTag.set(tag, entry.key)
      }
    }
    const keyA = byTag.get('A') as StepKey
    const keyB = byTag.get('B') as StepKey
    const selection: CanvasSelection =
      selectedKey === undefined ? { kind: 'none' } : { kind: 'step', key: selectedKey }
    root.render(
      <FlowCanvas
        doc={doc}
        analysis={analyzeOrchestrationGraph(doc)}
        selection={selection}
        stepIndex={stepIndex}
        captureDocumentTicket={() => ({
          sessionId: 1,
          docLoadId: 1,
          family: 'orchestration',
          omwObjectName: 'ORCH_Select',
          revision: 0,
        })}
        dispatch={(command) => commands.push(command)}
      />,
    )
    root.flush()
    return { container, commands, keyA, keyB }
  }

  it('emits exactly one dispatch command for one click', () => {
    const { container, commands, keyA } = mount()
    const card = container.querySelector<HTMLElement>('[data-step-id="step-a"]')
    expect(card).not.toBeNull()
    card?.click()
    expect(commands).toHaveLength(1)
    expect(commands[0]?.action).toEqual({ kind: 'select', to: { kind: 'step', key: keyA } })
    expect(commands[0]?.ticket.omwObjectName).toBe('ORCH_Select')
  })

  it('emits zero commands when clicking the already-selected step', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    const commands: CanvasCommand[] = []
    const doc = orchestrationDoc()
    const stepIndex = foldStepIdentity(
      createStepBaseline({
        namespace: 'selection-test-selected',
        snapshot: orchestrationSnapshot(),
      }),
      [],
    ).index
    const keyA = stepIndex.keys[0] as StepKey
    root.render(
      <FlowCanvas
        doc={doc}
        analysis={analyzeOrchestrationGraph(doc)}
        selection={{ kind: 'step', key: keyA }}
        stepIndex={stepIndex}
        captureDocumentTicket={() => ({
          sessionId: 1,
          docLoadId: 1,
          family: 'orchestration',
          omwObjectName: 'ORCH_Select',
          revision: 0,
        })}
        dispatch={(command) => commands.push(command)}
      />,
    )
    root.flush()
    const card = container.querySelector<HTMLElement>('[data-step-id="step-a"]')
    expect(card).not.toBeNull()
    card?.click()
    expect(commands).toEqual([])
  })

  it('routes / and Tab from a focused flow node to onFocusInspectorFilter or [data-inspector-filter]', () => {
    const { container } = mount()
    const filterInput = document.createElement('input')
    filterInput.setAttribute('data-inspector-filter', 'true')
    document.body.append(filterInput)

    const card = container.querySelector<HTMLElement>('[data-step-id="step-a"]')
    expect(card).not.toBeNull()
    card?.focus()
    card?.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(filterInput)

    card?.focus()
    card?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
    )
    expect(document.activeElement).toBe(filterInput)

    let callbackCalls = 0
    const container2 = document.createElement('div')
    document.body.append(container2)
    const root2 = createRoot(container2)
    roots.push(root2)
    const doc = orchestrationDoc()
    const stepIndex = foldStepIdentity(
      createStepBaseline({
        namespace: 'selection-test-filter-cb',
        snapshot: orchestrationSnapshot(),
      }),
      [],
    ).index
    root2.render(
      <FlowCanvas
        doc={doc}
        analysis={analyzeOrchestrationGraph(doc)}
        selection={{ kind: 'none' }}
        stepIndex={stepIndex}
        onFocusInspectorFilter={() => {
          callbackCalls += 1
        }}
      />,
    )
    root2.flush()
    const card2 = container2.querySelector<HTMLElement>('[data-step-id="step-a"]')
    card2?.focus()
    card2?.dispatchEvent(
      new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }),
    )
    card2?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
    )
    expect(callbackCalls).toBe(2)
  })
})
