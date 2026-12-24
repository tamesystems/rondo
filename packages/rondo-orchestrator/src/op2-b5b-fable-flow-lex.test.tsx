// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { Icon } from '@tamesystems/rondo-ui'

import { FlowCanvas } from './FlowCanvas.tsx'
import { analyzeOrchestrationGraph, viewOrchestrationDraft, type StepKey } from './core.ts'
import { renderLexOutlineMaster } from './lex-outline-detail.tsx'
import { openTestOrchestration, stepKeyForStepId } from './testing.ts'

// happy-dom cannot parse Remix's layered styles.
const rules: string[] = []
CSSStyleSheet.prototype.insertRule = (rule) => {
  rules.push(rule)
  return 0
}

const roots: { dispose(): void }[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.innerHTML = ''
})

function mount(node: RemixNode): HTMLElement {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  root.render(node)
  root.flush()
  return container
}

function mountCanvas(): HTMLElement {
  const opened = openTestOrchestration({
    orchestrationSteps: [
      {
        id: 'busy',
        name: 'Busy step',
        type: 'Notification',
        udoName: 'NTF_Approve',
        continueOnError: true,
        transformations: [
          { input: 'a', output: 'b' },
          { input: 'c', output: 'd' },
        ],
      },
      {
        id: 'handled',
        name: 'Handled',
        type: 'ServiceRequest',
        subType: 'FORM_REQUEST',
        omwObjectName: 'SREQ_Transfer',
        retryCount: 10000,
        errorHandler: 'NTF_TransferFailureAlert',
      },
    ],
  })
  const doc = viewOrchestrationDraft(opened)
  const busy = stepKeyForStepId(opened, 'busy') as StepKey
  return mount(
    <FlowCanvas
      doc={doc}
      analysis={analyzeOrchestrationGraph(doc)}
      selection={{ kind: 'none' }}
      stepIndex={opened.stepIndex}
      stepUnmappedCounts={new Map([[busy, 1]])}
      onOpenStepUdo={() => undefined}
    />,
  )
}

describe('op2-b5b flow canvas and logic extension layout', () => {
  it('keeps badges whole, folds the excess into +N, and words the failure handler plainly', () => {
    const container = mountCanvas()
    const busy = container.querySelector('[data-step-id="busy"]')!
    const shown = [...busy.querySelectorAll('[data-pill-no-clip="true"]')].map(
      (el) => el.textContent,
    )
    expect(shown).toContain('1 needs attention')
    const more = busy.querySelector('[data-pill-more]')!
    const folded = more.getAttribute('title')!
    expect(more.textContent).toBe(`+${folded.split(', ').length} more`)
    for (const label of ['1 needs attention', '2 mappings', 'Continues on error']) {
      expect(shown.includes(label) || folded.includes(label), label).toBe(true)
    }
    const handled = container.querySelector('[data-step-id="handled"]')!
    expect(handled.textContent).toContain('Has failure handler')
    expect(handled.textContent).not.toContain('Runs NTF_TransferFailureAlert on failure')
    expect(handled.textContent).not.toContain('On Error')
    expect(
      handled.querySelector('[title="Runs NTF_TransferFailureAlert on failure"]')?.textContent,
    ).toBe('Has failure handler')
    // A failure handler is information, so it carries the info icon and never the warning triangle.
    const iconOf = (el: Element) => el.querySelector('svg path')?.getAttribute('d')
    const [info, alert] = (['info', 'alert'] as const).map((name) =>
      iconOf(mount(<Icon name={name} />)),
    )
    expect(info).toBeDefined()
    expect(alert).not.toBe(info)
    expect(
      iconOf(handled.querySelector('[title="Runs NTF_TransferFailureAlert on failure"]')!),
    ).toBe(info)
    const attention = [...busy.querySelectorAll('[data-pill-no-clip="true"]')].find(
      (el) => el.textContent === '1 needs attention',
    )!
    expect(iconOf(attention)).toBe(alert)
    const kind = handled.querySelector('[title="Form request"]')!
    expect(kind.textContent).toBe('Form request')
    const group = kind.parentElement!
    expect(group.textContent).toContain('Retry ×10000')
    expect(
      rules.some(
        (rule) =>
          [...group.classList].some((name) => rule.includes(`.${name}`)) &&
          /flex-wrap:\s*nowrap/.test(rule),
      ),
    ).toBe(true)
  })

  it('measures a sample card holding the inline actions and both meta lines', () => {
    const sample = mountCanvas().querySelector('[data-flow-card-sample]')!
    expect(sample.textContent).toContain('Open component')
    expect(sample.textContent).toContain('Has failure handler')
    expect(sample.textContent).toContain('Choose a component')
  })

  const outline = () =>
    mount(
      renderLexOutlineMaster({
        rawSnapshot: {
          statements: [
            {
              type: 'if',
              condition: 'A = 1',
              thenStatements: [{ type: 'assign', assignments: [{ target: 'A', source: '2' }] }],
              elseStatements: [],
            },
          ],
        },
        onPatchWire: () => undefined,
      }),
    )

  it('gives every outline row the same chevron gutter and a non-shrinking icon', () => {
    const rows = [...outline().querySelectorAll('[data-lex-stmt-row]')]
    expect(rows.map((row) => row.getAttribute('data-lex-depth'))).toEqual(['0', '1'])
    for (const row of rows) {
      expect(row.firstElementChild?.getAttribute('data-lex-chevron-slot')).toBe('true')
      expect(row.querySelector('[data-lex-stmt-icon] svg')).not.toBeNull()
    }
  })

  it('lets the outline and field grids shrink below their content', async () => {
    outline()
    const source = await import('./LogicExtensionEditor.tsx?raw')
    for (const name of ['fieldGrid', 'nestedGrid', 'simInputRow']) {
      const body = source.default.split(`const ${name} = css({`)[1]!.split('\n})')[0]
      expect(body, name).toContain('minWidth: 0')
    }
  })
})
