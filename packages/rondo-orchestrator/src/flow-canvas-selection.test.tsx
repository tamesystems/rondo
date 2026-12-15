// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { FlowCanvas } from './FlowCanvas.tsx'
import { analyzeOrchestrationGraph } from './core.ts'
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

function orchestrationDoc(): OrchestrationDocument {
  return {
    omwObjectName: 'ORCH_Select',
    name: 'Selection Test',
    description: 'Selection test orchestration',
    productCode: '41',
    lifecycle: 'personal',
    inputs: [],
    outputs: [],
    sourceFingerprint: 'fp',
    rawSnapshot: {},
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

  function mount(selectedStepId?: string): {
    readonly container: HTMLElement
    readonly calls: unknown[]
  } {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    const calls: unknown[] = []
    const doc = orchestrationDoc()
    root.render(
      <FlowCanvas
        doc={doc}
        analysis={analyzeOrchestrationGraph(doc)}
        selection={
          selectedStepId === undefined
            ? { kind: 'none' }
            : { kind: 'step', stepId: selectedStepId }
        }
        onSelect={(selection) => calls.push(selection)}
        onSelectStep={(stepId) => calls.push({ kind: 'step', stepId })}
      />,
    )
    root.flush()
    return { container, calls }
  }

  it('emits exactly one command for one click when both props are wired', () => {
    const { container, calls } = mount()
    const card = container.querySelector<HTMLElement>('[data-step-id="step-a"]')
    expect(card).not.toBeNull()
    card?.click()
    expect(calls).toHaveLength(1)
  })

  it('emits zero commands when clicking the already-selected step', () => {
    const { container, calls } = mount('step-a')
    const card = container.querySelector<HTMLElement>('[data-step-id="step-a"]')
    expect(card).not.toBeNull()
    card?.click()
    expect(calls).toEqual([])
  })
})
