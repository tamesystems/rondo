// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { FlowCanvas } from './FlowCanvas.tsx'
import {
  analyzeOrchestrationGraph,
  viewOrchestrationDraft,
  type CanvasSelection,
  type StepKey,
} from './core.ts'
import { openTestOrchestration, stepKeyForStepId } from './testing.ts'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
CSSStyleSheet.prototype.insertRule = () => 0

const leaf = (id: string, name: string) => ({ id, name, type: 'Notification' })

function branchedSteps() {
  return [
    ...Array.from({ length: 12 }, (_, i) => leaf(`root-${i}`, `Root ${i}`)),
    {
      id: 'rule',
      name: 'Credit gate',
      type: 'Rule',
      trueActions: [
        { ...leaf('hit-1', 'Audit approval'), udoName: 'NTF_Approve', description: 'Long note' },
        leaf('other', 'Ship order'),
      ],
      falseActions: [leaf('hit-2', 'Audit rejection')],
    },
  ]
}

describe('OP2-B2a FlowCanvas large graphs', () => {
  const roots: { dispose(): void }[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      root.dispose()
    }
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  function mount(options: { selected?: string; unmapped?: Record<string, number> } = {}) {
    const opened = openTestOrchestration({ orchestrationSteps: branchedSteps() })
    const doc = viewOrchestrationDraft(opened)
    const keyOf = (id: string): StepKey => stepKeyForStepId(opened, id) as StepKey
    const selection: CanvasSelection =
      options.selected === undefined
        ? { kind: 'none' }
        : { kind: 'step', key: keyOf(options.selected) }
    const counts = new Map(
      Object.entries(options.unmapped ?? {}).map(([id, n]) => [keyOf(id), n] as const),
    )
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <FlowCanvas
        doc={doc}
        analysis={analyzeOrchestrationGraph(doc)}
        selection={selection}
        stepIndex={opened.stepIndex}
        stepUnmappedCounts={counts}
        onOpenStepUdo={() => undefined}
      />,
    )
    root.flush()
    const card = (id: string) => container.querySelector<HTMLElement>(`[data-step-id="${id}"]`)!
    const press = (target: Element, key: string, init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
      target.dispatchEvent(event)
      root.flush()
      return event
    }
    return { container, root, card, press }
  }

  function search(ui: ReturnType<typeof mount>, query: string): HTMLInputElement {
    const input = ui.container.querySelector<HTMLInputElement>('input[aria-label="Find a step"]')!
    input.value = query
    input.dispatchEvent(new Event('input', { bubbles: true }))
    ui.root.flush()
    return input
  }

  const counter = (ui: ReturnType<typeof mount>) =>
    ui.container.querySelector('[data-step-search-count]')?.textContent

  it('AT1: searches branch steps, counts matches and moves focus to each one', () => {
    const scrolled: Element[] = []
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (
      this: HTMLElement,
    ) {
      scrolled.push(this)
    })
    const ui = mount()
    const input = search(ui, 'audit')
    expect(counter(ui)).toBe('0/2')
    expect(ui.card('hit-1').getAttribute('data-search-match')).toBe('true')
    expect(ui.card('other').getAttribute('data-search-match')).toBeNull()

    ui.press(input, 'Enter')
    expect(counter(ui)).toBe('1/2')
    expect(document.activeElement).toBe(ui.card('hit-1'))
    expect(ui.card('hit-1').tabIndex).toBe(0)
    expect(scrolled).toContain(ui.card('hit-1'))

    ui.press(input, 'Enter')
    expect(document.activeElement).toBe(ui.card('hit-2'))
    ui.press(input, 'Enter')
    expect(counter(ui)).toBe('1/2')
    ui.press(input, 'Enter', { shiftKey: true })
    expect(document.activeElement).toBe(ui.card('hit-2'))

    const button = (label: string) =>
      ui.container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
    button('Previous match').click()
    ui.root.flush()
    expect(document.activeElement).toBe(ui.card('hit-1'))
    button('Next match').click()
    ui.root.flush()
    expect(document.activeElement).toBe(ui.card('hit-2'))

    search(ui, 'ntf_approve')
    expect(counter(ui)).toBe('0/1')
    search(ui, 'rule')
    expect(ui.card('rule').getAttribute('data-search-match')).toBe('true')
    search(ui, 'no such step')
    expect(counter(ui)).toBe('0/0')
    expect(button('Next match').disabled).toBe(true)
    expect(ui.container.querySelector('[data-search-match]')).toBeNull()
  })

  it('AT2: shows a need attention badge only above zero, and a no-wait pill', () => {
    const ui = mount({ unmapped: { 'hit-1': 2, 'hit-2': 0 } })
    expect(ui.card('hit-1').textContent).toContain('2 need attention')
    expect(ui.card('hit-2').textContent).not.toContain('need attention')
    expect(ui.card('other').textContent).not.toContain('need attention')
    expect(ui.card('other').textContent).not.toContain("Doesn't wait")
  })

  it('AT2: shows the no-wait pill for fire-and-forget steps', () => {
    const opened = openTestOrchestration({
      orchestrationSteps: [{ ...leaf('ff', 'Fire'), fireAndForget: true }],
    })
    const doc = viewOrchestrationDraft(opened)
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    roots.push(root)
    root.render(
      <FlowCanvas
        doc={doc}
        analysis={analyzeOrchestrationGraph(doc)}
        stepIndex={opened.stepIndex}
      />,
    )
    root.flush()
    const more = container.querySelector('[data-step-id="ff"] [data-pill-more]')
    expect(more?.textContent).toBe('+1 more')
    expect(more?.getAttribute('aria-label')).toBe("Doesn't wait")
  })

  it('AT3: reveals Open component by state and keeps full titles', () => {
    const ui = mount({ selected: 'other' })
    const card = ui.card('hit-1')
    const open = [...card.querySelectorAll('button')].find(
      (b) => b.textContent === 'Open component',
    )
    expect(open?.getAttribute('data-reveal-on-active')).toBe('true')
    expect(card.getAttribute('data-selected')).toBeNull()
    expect(ui.card('other').getAttribute('data-selected')).toBe('true')
    expect(card.querySelector('[title="Audit approval"]')?.textContent).toBe('Audit approval')
    expect(card.querySelector('[title="Long note"]')?.textContent).toBe('Long note')
  })

  it('AT4: zooms from the keyboard and leaves inputs and browser zoom alone', () => {
    const ui = mount()
    const zoom = () =>
      ui.container.querySelector('[aria-label="Flow canvas zoom"] [aria-pressed="true"]')
        ?.textContent
    const announced = () =>
      ui.container.querySelector('[data-flow-announcement="true"]')?.textContent
    const card = ui.card('root-0')
    expect(zoom()).toBe('100%')
    for (const [key, level] of [
      ['-', '85%'],
      ['=', '100%'],
      ['=', '115%'],
      ['0', '100%'],
    ] as const) {
      expect(ui.press(card, key).defaultPrevented).toBe(true)
      expect(zoom()).toBe(level)
      expect(announced()).toBe(`Zoom ${level}`)
    }
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
      expect(ui.press(card, '-', modifier).defaultPrevented).toBe(false)
    }
    const input = ui.container.querySelector('input[aria-label="Find a step"]')!
    expect(ui.press(input, '-').defaultPrevented).toBe(false)
    expect(zoom()).toBe('100%')
  })
})
