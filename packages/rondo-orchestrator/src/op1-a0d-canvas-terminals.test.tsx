// @vitest-environment happy-dom
import { createRoot, type Handle } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { FlowCanvas } from './FlowCanvas.tsx'
import {
  analyzeOrchestrationGraph,
  applyCanvasCommand,
  viewOrchestrationDraft,
  type CanvasCommand,
  type OrchestrationWorkbenchDoc,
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

interface MountedCanvas {
  readonly container: HTMLElement
  readonly commands: CanvasCommand[]
  readonly flush: () => Promise<void>
  readonly doc: () => OrchestrationWorkbenchDoc
}

let cleanup: (() => void) | undefined

afterEach(() => {
  cleanup?.()
  cleanup = undefined
})

async function mountCanvas(snapshot: Record<string, unknown>): Promise<MountedCanvas> {
  let current = openTestOrchestration(snapshot)
  const commands: CanvasCommand[] = []
  let update: (() => void) | undefined
  function Host(handle: Handle<Record<string, never>>) {
    update = () => {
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
              update?.()
            }
          }}
        />
      )
    }
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(<Host />)
  root.flush()
  await flushMicrotasks()
  root.flush()
  cleanup = () => {
    root.dispose()
    container.remove()
  }
  const flush = async (): Promise<void> => {
    await flushMicrotasks()
    root.flush()
  }
  return { container, commands, flush, doc: () => current }
}

function terminal(container: HTMLElement, kind: 'start' | 'end'): HTMLElement {
  const node = container.querySelector<HTMLElement>(`[data-flow-node="${kind}"]`)
  expect(node, `Expected the ${kind} terminal`).not.toBeNull()
  if (node === null) {
    throw new Error(`Missing ${kind} terminal`)
  }
  return node
}

function terminalToggle(node: HTMLElement): HTMLButtonElement {
  const button = node.querySelector<HTMLButtonElement>('button')
  expect(button).not.toBeNull()
  if (button === null) {
    throw new Error('Missing terminal toggle')
  }
  return button
}

function stepCard(container: HTMLElement, doc: OrchestrationWorkbenchDoc, id: string): HTMLElement {
  const key = stepKeyForStepId(doc, id)
  const card = container.querySelector<HTMLElement>(`[data-step-key="${key}"]`)
  expect(card, `Expected card ${id}`).not.toBeNull()
  if (card === null) {
    throw new Error(`Missing card ${id}`)
  }
  return card
}

describe('op1-a0d stadium terminals', () => {
  it('renders Start and End as stadium articles with empty-state lines and pressed toggles', async () => {
    const { container, flush, doc } = await mountCanvas({
      name: 'ORCH_Empty_IO',
      orchestrationSteps: [{ id: 'step-a', name: 'Step A', type: 'Notification' }],
    })
    const start = terminal(container, 'start')
    const end = terminal(container, 'end')
    expect(start.tagName).toBe('ARTICLE')
    expect(end.tagName).toBe('ARTICLE')
    expect(start.getAttribute('aria-label')).toBe('Start, Takes no inputs')
    expect(end.getAttribute('aria-label')).toBe('End, No outputs selected')
    expect(start.textContent).toContain('Takes no inputs')
    expect(end.textContent).toContain('No outputs selected')
    expect(end.textContent).toContain('End')
    expect(container.textContent).not.toContain('Complete')
    expect(container.textContent).not.toMatch(/\b0 (inputs|outputs)\b/)
    expect(doc().selection.kind).toBe('start')
    expect(terminalToggle(start).getAttribute('aria-pressed')).toBe('true')
    expect(terminalToggle(end).getAttribute('aria-pressed')).toBe('false')

    terminalToggle(end).click()
    await flush()
    expect(doc().selection.kind).toBe('end')
    expect(terminalToggle(terminal(container, 'end')).getAttribute('aria-pressed')).toBe('true')
    expect(terminalToggle(terminal(container, 'start')).getAttribute('aria-pressed')).toBe('false')
    expect(document.activeElement).toBe(terminal(container, 'end'))
  })

  it('keeps roving focus and Home/End keys on the terminal nodes', async () => {
    const { container } = await mountCanvas({
      name: 'ORCH_Keys',
      orchestrationSteps: [{ id: 'step-a', name: 'Step A', type: 'Notification' }],
    })
    const start = terminal(container, 'start')
    expect(start.getAttribute('tabindex')).toBe('0')
    expect(terminal(container, 'end').getAttribute('tabindex')).toBe('-1')
    expect(terminalToggle(start).getAttribute('tabindex')).toBe('-1')
    start.focus()
    start.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    expect(document.activeElement).toBe(terminal(container, 'end'))
    terminal(container, 'end').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Home', bubbles: true }),
    )
    expect(document.activeElement).toBe(terminal(container, 'start'))
  })

  it('shows non-zero Start and End pills in priority order and names them in the label', async () => {
    const { container } = await mountCanvas({
      name: 'ORCH_Pills',
      stateful: true,
      scheduleUDOName: 'SCH_Nightly',
      inputs: [
        { name: 'Branch', type: 'String', required: true },
        { name: 'Item', type: 'String', required: true },
        { name: 'Qty', type: 'Numeric' },
      ],
      outputs: [{ name: 'OrderNumber' }],
      orchestrationSteps: [{ id: 'step-a', name: 'Step A', type: 'Notification' }],
    })
    const start = terminal(container, 'start')
    const end = terminal(container, 'end')
    expect(start.textContent).toContain('Start3 inputs2 requiredStatefulScheduled')
    expect(start.getAttribute('aria-label')).toBe(
      'Start, 3 inputs, 2 required, Stateful, Scheduled',
    )
    expect(start.textContent).not.toContain('Takes no inputs')
    expect(end.textContent).toContain('End1 output')
    expect(end.getAttribute('aria-label')).toBe('End, 1 output')
    expect(end.textContent).not.toContain('No outputs selected')
  })
})

describe('op1-a0d step card pills', () => {
  it('omits zero mappings and flags unbound, iterating and continue-on-error steps', async () => {
    const { container, doc } = await mountCanvas({
      name: 'ORCH_Step_Pills',
      orchestrationSteps: [
        { id: 'unbound', name: 'Unbound', type: 'DataRequest' },
        { id: 'bare', name: 'Bare', type: 'DataRequest', omwObjectName: 'DR_Bare' },
        {
          id: 'mapped',
          name: 'Mapped',
          type: 'DataRequest',
          omwObjectName: 'DR_Mapped',
          transformations: [
            { input: 'Branch', output: 'MCU' },
            { input: 'Item', output: 'LITM' },
          ],
        },
        {
          id: 'repeat',
          name: 'Repeat',
          type: 'DataRequest',
          omwObjectName: 'DR_Repeat',
          iterateOver: 'Rows',
        },
        {
          id: 'tolerant',
          name: 'Tolerant',
          type: 'DataRequest',
          omwObjectName: 'DR_Tolerant',
          continueOnError: true,
        },
      ],
    })
    const current = doc()
    const text = (id: string) => stepCard(container, current, id).textContent ?? ''
    const badge = (id: string, label: string) =>
      stepCard(container, current, id).querySelector(`span[title="${label}"]`)
    expect(badge('unbound', 'Choose a component')).not.toBeNull()
    expect(text('bare')).not.toContain('mapping')
    expect(text('bare')).not.toContain('Choose a component')
    expect(text('mapped')).toContain('2 mappings')
    expect(text('repeat')).toContain('Repeats per row')
    expect(badge('tolerant', 'Continues on error')).not.toBeNull()
    expect(container.textContent).not.toMatch(/\b0 mappings\b/)
  })
})

describe('op1-a0d empty flow', () => {
  it('offers Add the first step, which opens the insert palette at the start of the root lane', async () => {
    const { container, commands, flush } = await mountCanvas({
      name: 'ORCH_No_Steps',
      orchestrationSteps: [],
    })
    expect(container.textContent).toContain('No steps yet')
    expect(container.textContent).not.toContain('No steps defined')
    const add = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent?.trim() === 'Add the first step',
    )
    expect(add).toBeDefined()
    add?.click()
    await flush()
    const palette = container.querySelector('[aria-label="Choose step type to insert"]')
    expect(palette).not.toBeNull()
    const option = [...(palette?.querySelectorAll<HTMLButtonElement>('button') ?? [])][0]
    option?.click()
    await flush()
    const insert = commands.find((command) => command.action.kind === 'insert')
    expect(insert?.action).toMatchObject({
      kind: 'insert',
      at: { lane: { kind: 'root' }, before: null },
    })
  })
})
