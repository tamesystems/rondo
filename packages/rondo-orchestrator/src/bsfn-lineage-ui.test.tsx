// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, expect, it } from 'vite-plus/test'

import type { JdeObjectTouchpoint } from './explorer.ts'
import { parseOrchestrationMetadata } from './graph-ir.ts'
import { buildImpactMap } from './impact-map.ts'
import { renderImpactMap } from './ImpactMapView.tsx'
import {
  renderDependenciesAndImpactTab,
  type DependenciesPanelProps,
} from './OrchestratorPanels.tsx'
import { analyzeDependencyGraph } from './stately-graph.ts'
import type { StepKey } from './step-index.ts'

// happy-dom cannot parse the @layer rules Remix inserts.
CSSStyleSheet.prototype.insertRule = () => 0

const JARGON = /bsfn|\bUBE/i

let root: ReturnType<typeof createRoot> | undefined
function mount(node: RemixNode): HTMLElement {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  root.render(node)
  root.flush()
  return host
}
afterEach(() => {
  root?.dispose()
  document.body.replaceChildren()
})

const itemTexts = (host: Element, list: string) =>
  [...host.querySelectorAll(`ul[aria-label="${list}"] > li`)].map((item) => item.textContent ?? '')

it('labels observed and inferred business functions apart on both map layouts', () => {
  const doc = parseOrchestrationMetadata(
    {
      orchestrationSteps: [
        { name: 'Begin', type: 'Custom', objectName: 'B4200310', functionName: 'BeginDoc' },
        { name: 'Script', type: 'Custom', groovyScript: 'callBSFN("B4100120")' },
      ],
    },
    { omwObjectName: 'ORCH_1' },
  )
  const [first, second] = doc.steps.map((step) => step.id as StepKey)
  for (const [focusKey, name, kind] of [
    [first, 'B4200310', 'Business function'],
    [second, 'B4100120', 'Business function · inferred'],
  ] as const) {
    const map = buildImpactMap({
      doc,
      dependencies: [],
      usages: [],
      stepKeyOf: (step) => step.id as StepKey,
      focusKey,
    })
    const host = mount(renderImpactMap({ map: map!, onSelectStep: () => {} }))
    for (const list of ['JD Edwards objects', 'Also affected']) {
      expect.soft(itemTexts(host, list), list).toContain(`${kind}${name}Affected`)
    }
    expect(host.textContent).not.toMatch(JARGON)
    root?.dispose()
  }
})

const panel = (props: Partial<DependenciesPanelProps>) =>
  mount(
    renderDependenciesAndImpactTab({
      dependencies: [],
      depAnalysis: analyzeDependencyGraph('ORCH_1', 'One', []),
      usages: [],
      ...props,
    }),
  )

it('shows where each touchpoint was found', () => {
  const point = (objectId: string, evidence: JdeObjectTouchpoint['evidence']) =>
    ({ objectId, kind: 'bsfn', access: 'write', evidence, sources: ['Begin'] }) as const
  const host = panel({
    footprint: [point('B4200310', 'observed'), point('B4100120', 'inferred')],
    schemaPeek: { objectId: 'B4200310', kind: 'bsfn', loading: false },
  })
  const cards = [...host.querySelectorAll('button')].map((card) => card.textContent ?? '')
  const card = (id: string) => cards.find((text) => text.includes(id))
  expect(card('B4200310')).toContain('Found in metadata')
  expect(card('B4200310')).not.toContain('Inferred')
  expect(card('B4100120')).toContain('Inferred from text')
  expect(card('B4100120')).not.toContain('Found in metadata')
  expect(
    host.querySelector('[aria-label="JD Edwards schema for B4200310"]')?.textContent,
  ).toContain('Business function')
  expect(host.textContent).not.toMatch(JARGON)
})

it('names business functions in the empty footprint', () => {
  const report = { nodes: [], edges: [], touchedPlcTags: [] } as unknown as NonNullable<
    DependenciesPanelProps['fullStackReports']
  >[number]
  expect(panel({ fullStackReports: [report] }).textContent).toContain(
    'No JDE tables (F*), apps (P*), reports (R*), or business functions (B*) detected in metadata.',
  )
})
