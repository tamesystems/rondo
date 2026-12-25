// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import { Icon, tone, type IconName } from '@tamesystems/rondo-ui'

import { analyzeOrchestrationGraph, viewOrchestrationDraft } from './core.ts'
import { FlowCanvas } from './FlowCanvas.tsx'
import { createOfflineStudioClient } from './index.ts'
import {
  renderDependenciesAndImpactTab,
  riskPreflightCopy,
  type DependenciesPanelProps,
} from './OrchestratorPanels.tsx'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import { OutgoingWireDiffDrawer } from './OutgoingWireDiffDrawer.tsx'
import { analyzeDependencyGraph } from './stately-graph.ts'
import { openTestOrchestration, stepKeyForStepId, testTicket } from './testing.ts'
import { openWorkbenchDoc, pushWorkbenchPatches } from './workbench-doc.ts'

// happy-dom cannot parse the @layer rules Remix inserts.
CSSStyleSheet.prototype.insertRule = () => 0

const roots: ReturnType<typeof createRoot>[] = []
function mount(node: RemixNode): HTMLElement {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  root.render(node)
  root.flush()
  return host
}
afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.replaceChildren()
  localStorage.clear()
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 30))
const paths = (el: Element) =>
  [...el.querySelectorAll('svg path')].map((path) => path.getAttribute('d'))
/** The path data the shared icon set draws for one icon name. */
const iconPaths = (name: IconName) => paths(mount(<Icon name={name} />))

describe('AT4 attention pill grammar on step cards', () => {
  function cards(attention: Readonly<Record<string, number>>) {
    const steps = ['one', 'two'].map((id) => ({
      id,
      name: `Step ${id}`,
      type: 'Notification',
      omwObjectName: `NTF_${id}`,
    }))
    const doc = openTestOrchestration(
      { name: 'ORCH_Pills', productCode: '41', orchestrationSteps: steps },
      'ORCH_Pills',
    )
    const draft = viewOrchestrationDraft(doc)
    const host = mount(
      <FlowCanvas
        doc={draft}
        analysis={analyzeOrchestrationGraph(draft)}
        stepIndex={doc.stepIndex}
        stepUnmappedCounts={
          new Map(
            Object.entries(attention).map(([id, count]) => [stepKeyForStepId(doc, id)!, count]),
          )
        }
        captureDocumentTicket={() => testTicket(doc)}
      />,
    )
    return (id: string) => host.querySelector(`[data-step-id="${id}"]`)!.textContent ?? ''
  }

  it('says "1 needs attention" for one issue and "N need attention" for more', () => {
    const card = cards({ one: 1, two: 4 })
    expect(card('one')).toContain('1 needs attention')
    expect(card('one')).not.toContain('1 need attention')
    expect(card('two')).toContain('4 need attention')
    expect(card('two')).not.toContain('needs attention')
  })
})

describe('AT5 impact panel copy, PLC tag icon and risk tone', () => {
  function panel(nodes: number, edges: number, tags: readonly string[]) {
    const report = {
      nodes: Array.from({ length: nodes }, () => ({})),
      edges: Array.from({ length: edges }, () => ({})),
      touchedPlcTags: tags,
    } as unknown as NonNullable<DependenciesPanelProps['fullStackReports']>[number]
    return mount(
      renderDependenciesAndImpactTab({
        dependencies: [],
        depAnalysis: analyzeDependencyGraph('ORCH_1', 'One', []),
        usages: [],
        fullStackReports: [report],
        graphItemCount: nodes,
        footprint: [],
      }),
    )
  }

  it('reads "13 steps, callers and objects" and "11 connections" with no graph nouns', () => {
    const text = panel(13, 11, []).textContent ?? ''
    expect(text).toContain('13 steps, callers and objects')
    expect(text).toContain('11 connections')
    expect(text).not.toMatch(/graph items?|\d+ links?\b|\d+ nodes?\b/)
  })

  it('keeps the count grammatical for one item and one connection', () => {
    const text = panel(1, 1, []).textContent ?? ''
    expect(text).toContain('1 step, caller or object')
    expect(text).toContain('1 connection')
    expect(text).not.toContain('1 connections')
  })

  it('gives the neutral "1 PLC tag" badge a neutral icon, never the warning triangle', () => {
    const tag = panel(13, 11, ['N7:0']).querySelector<HTMLElement>('[title="1 PLC tag"]')!
    expect(tag.textContent).toBe('1 PLC tag')
    expect(tag.getAttribute('style')).toContain(tone.neutral.bg)
    expect(paths(tag)).not.toEqual(iconPaths('alert'))
    expect(paths(tag)).toEqual(iconPaths('activity'))
  })

  it('shows external calls in the same amber as JD Edwards writes, never danger red', () => {
    const external = riskPreflightCopy('external-io')
    expect(external.tone).toBe(riskPreflightCopy('mutates-jde').tone)
    expect(external).toMatchObject({
      tone: 'warning',
      icon: 'external',
      badgeLabel: 'Calls external systems',
    })
  })
})

describe('AT5 unsaved changes drawer disclosure', () => {
  it('opens Technical details from a chevron summary instead of the native marker', () => {
    const opened = openWorkbenchDoc({
      family: 'orchestration',
      single: {
        omwObjectName: 'ORC_ID',
        name: 'Order intake',
        description: 'Fixture',
        udoType: 'ORCH',
        productCode: '41',
        lifecycle: 'personal',
        metaData: { shortDesc: 'Old text', steps: [] },
        rawEnvelope: {},
      },
    })
    const doc = pushWorkbenchPatches(opened, [
      { op: 'set', path: ['shortDesc'], value: 'New text' },
    ])
    const host = mount(<OutgoingWireDiffDrawer doc={doc} open onClose={() => {}} />)
    const summary = host.querySelector('details > summary')!
    expect(summary.textContent).toBe('Technical details')
    expect(paths(summary)).toEqual(iconPaths('chevronRight'))
  })
})

describe('AT3 sandbox pill', () => {
  it('reads "Sandbox · sample data" offline and never names an environment', async () => {
    const host = mount(<OrchestratorStudio studioClient={createOfflineStudioClient()} />)
    await settle()
    const pill = host.querySelector('[data-env-mode="sandbox"]')!
    expect(pill.textContent).toBe('Sandbox · sample data')
    expect(pill.textContent).not.toMatch(/JDV920|Offline Sandbox/)
  })
})
