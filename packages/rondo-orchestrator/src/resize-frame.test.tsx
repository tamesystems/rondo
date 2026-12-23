// @vitest-environment happy-dom
import { ScrollingTable } from '@tamesystems/rondo-ui'
import { createRoot } from 'remix/component'
import { afterEach, expect, it, vi } from 'vite-plus/test'

import { ConnectorEditor } from './connector-editor.tsx'
import { analyzeOrchestrationGraph, viewOrchestrationDraft } from './core.ts'
import { FlowCanvas } from './FlowCanvas.tsx'
import { openTestOrchestration } from './testing.ts'
import { WireMapper } from './WireMapper.tsx'

CSSStyleSheet.prototype.insertRule = () => 0

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

const opened = openTestOrchestration({
  orchestrationSteps: [{ id: 'form', name: 'Enter an order', type: 'FormRequest' }],
})
const doc = viewOrchestrationDraft(opened)
const views = {
  FlowCanvas: (
    <FlowCanvas
      doc={doc}
      analysis={analyzeOrchestrationGraph(doc)}
      selection={{ kind: 'none' }}
      stepIndex={opened.stepIndex}
    />
  ),
  WireMapper: (
    <WireMapper
      doc={doc}
      step={doc.steps[0]!}
      onUpsertTransformation={vi.fn()}
      onRemoveTransformation={vi.fn()}
      onUpdateIterateOver={vi.fn()}
    />
  ),
  ConnectorEditor: <ConnectorEditor rawSnapshot={{}} onPatchWire={vi.fn()} />,
  ScrollingTable: <ScrollingTable label="Results" summary="Rows" rowCount={0} />,
}

it.each(Object.entries(views))(
  '%s measures a resize burst once next frame and cancels on removal',
  (_, view) => {
    const observers = new Map<HTMLElement, { notify: () => void; disconnect: () => void }>()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        readonly notify: () => void
        readonly disconnect = vi.fn()
        constructor(callback: () => void) {
          this.notify = callback
        }
        observe(node: HTMLElement) {
          observers.set(node, this)
        }
      },
    )
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    root.render(view)
    root.flush()
    // WireMapper also mounts two scrolling tables. Exercise its outer grid.
    const observed = [...observers.keys()].find((node) =>
      [...observers.keys()].every((child) => node.contains(child)),
    )!
    const { notify, disconnect } = observers.get(observed)!
    const measure = vi.fn(() => 0)
    Object.defineProperty(observed, 'clientWidth', { get: measure })
    const bounds = vi.spyOn(observed, 'getBoundingClientRect')
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn))
    const cancel = vi.fn()
    vi.stubGlobal('cancelAnimationFrame', cancel)
    try {
      notify()
      notify()
      const reads = () => measure.mock.calls.length + bounds.mock.calls.length
      expect(reads()).toBe(0)
      expect(frames).toHaveLength(1)
      frames[0]!(16)
      expect(reads()).toBeGreaterThan(0)
      notify()
      expect(frames).toHaveLength(2)
    } finally {
      root.dispose()
    }
    expect(disconnect).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalledExactlyOnceWith(2)
  },
)
