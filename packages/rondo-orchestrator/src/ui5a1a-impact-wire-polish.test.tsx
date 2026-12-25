// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { SAMPLE_STACKS } from '@tamesystems/rondo-stacks/core'
import { tone } from '@tamesystems/rondo-ui'

import { parseOrchestrationMetadata } from './graph-ir.ts'
import { buildImpactMap, type ImpactMap } from './impact-map.ts'
import { traceOrchestrationImpact } from './impact.ts'
import { renderImpactMap } from './ImpactMapView.tsx'
import {
  renderDependenciesAndImpactTab,
  riskPreflightCopy,
  type DependenciesPanelProps,
} from './OrchestratorPanels.tsx'
import { OutgoingWireDiffDrawer } from './OutgoingWireDiffDrawer.tsx'
import { createOfflineStudioClient } from './sample-studio.ts'
import { analyzeDependencyGraph } from './stately-graph.ts'
import type { StepKey } from './step-index.ts'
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
})

async function sampleMap(focusKey?: string): Promise<ImpactMap> {
  const client = createOfflineStudioClient()
  const udo = await client.getSingleUdo('ORCH', 'ORCH_260101001')
  const doc = parseOrchestrationMetadata(udo.metaData, { omwObjectName: 'ORCH_260101001' })
  const map = buildImpactMap({
    doc,
    dependencies: await client.getDependencies('ORCH', 'ORCH_260101001'),
    usages: traceOrchestrationImpact(doc, SAMPLE_STACKS),
    stepKeyOf: (step) => step.id as StepKey,
    focusKey: focusKey as StepKey | undefined,
  })
  return map!
}

const RECEIPT_STEPS = [
  {
    id: 'form',
    name: 'Post receipt',
    type: 'ServiceRequest',
    subType: 'FORM_REQUEST',
    description: 'Submits P4312, which writes F43121.',
  },
  {
    id: 'view',
    name: 'Read item',
    type: 'ServiceRequest',
    subType: 'DATA_REQUEST',
    description: 'Reads V4101A.',
  },
  {
    id: 'report',
    name: 'Print labels',
    type: 'ServiceRequest',
    subType: 'FORM_REQUEST',
    description: 'Submits R42565.',
  },
]

function receiptMap(focusKey?: string): ImpactMap {
  const doc = parseOrchestrationMetadata(
    { name: 'ORCH_Receipt', orchestrationSteps: RECEIPT_STEPS },
    { omwObjectName: 'ORCH_1' },
  )
  return buildImpactMap({
    doc,
    dependencies: [],
    usages: [],
    stepKeyOf: (step) => step.id as StepKey,
    focusKey: focusKey as StepKey | undefined,
  })!
}

const view = (map: ImpactMap) => mount(renderImpactMap({ map, onSelectStep: () => {} }))
const items = (host: Element, list: string) =>
  [...host.querySelectorAll(`ul[aria-label="${list}"] > li`)].map((item) => item.textContent ?? '')
const buttonNamed = (host: Element, label: string) =>
  [...host.querySelectorAll('button')].find((button) => button.textContent?.trim() === label)

describe('impact map whole-orchestration scope', () => {
  it('opens on what the orchestration touches when no step is selected', async () => {
    const host = view(await sampleMap())
    expect(host.querySelector('h2')?.textContent).toBe('What this orchestration touches')
    expect(host.querySelector('[aria-pressed="true"]')).toBeNull()
    expect(host.querySelector('[aria-live]')?.textContent).toBe(
      'ORCH_InventoryTransfer4 steps · 3 JD Edwards objects · Writes 2 · Reads 1 · 3 callers',
    )
    for (const list of ['JD Edwards objects', 'Touched objects and callers']) {
      const text = items(host, list).join('|')
      for (const id of ['F41021', 'P4113', 'F4111']) {
        expect.soft(text, list).toContain(id)
      }
    }
    for (const list of ['Used by', 'Touched objects and callers']) {
      const text = items(host, list).join('|')
      for (const name of ['Lot transfer', 'Line 3 staging', 'Nightly restock']) {
        expect.soft(text, list).toContain(name)
      }
    }
    expect(host.textContent).not.toContain('Affected')
    expect(host.textContent).not.toContain('What breaks if I change this?')
  })

  it('asks what breaks once a step is selected and counts reached objects out of all', async () => {
    const host = view(await sampleMap('step_rule_lot_ok'))
    expect(host.querySelector('h2')?.textContent).toBe('What breaks if I change this?')
    expect(host.querySelector('[aria-live]')?.textContent).toBe(
      'Enough quantity?2 later steps · 2 of 3 JD Edwards objects · 3 callers',
    )
  })
})

describe('impact map legend, access labels and audit export', () => {
  it('explains each marking in a visible legend', () => {
    expect(items(view(receiptMap('form')), 'Legend')).toEqual([
      'Changed',
      'Affected',
      'Can’t trace',
      'Writes',
      'Reads',
    ])
    expect(items(view(receiptMap()), 'Legend')).toEqual(['Can’t trace', 'Writes', 'Reads'])
  })

  it('says whether the orchestration reads or writes each form, report, view and table', () => {
    const host = view(receiptMap())
    expect(items(host, 'JD Edwards objects').filter((text) => !text.startsWith('Trail'))).toEqual([
      'Form · writesP4312',
      'Table · writesF43121',
      'View · readsV4101A',
      'Report · writesR42565',
    ])
  })

  it('offers the whole map as a CSV download that matches the screen', () => {
    const host = view(receiptMap('form'))
    const link = [...host.querySelectorAll('a')].find((a) => a.textContent === 'Download CSV')
    expect(link?.getAttribute('download')).toBe('ORCH_Receipt-impact.csv')
    const href = link?.getAttribute('href') ?? ''
    expect(href.startsWith('data:text/csv;charset=utf-8,')).toBe(true)
    const rows = decodeURIComponent(href.slice(href.indexOf(',') + 1)).split('\r\n')
    expect(rows).toEqual([
      '"What breaks if I change this?","Post receipt","","",""',
      '"Section","Kind","Name","Impact","Steps"',
      '"Used by","Trail stops here","Outside callers","Can’t trace",""',
      '"Step","Form request","Post receipt","Changed",""',
      '"Step","Data request","Read item","Not affected",""',
      '"Step","Form request","Print labels","Not affected",""',
      '"JD Edwards object","Form · writes","P4312","Affected","Post receipt"',
      '"JD Edwards object","Table · writes","F43121","Affected","Post receipt"',
      '"JD Edwards object","View · reads","V4101A","Not affected","Read item"',
      '"JD Edwards object","Report · writes","R42565","Not affected","Print labels"',
      '"JD Edwards object","Trail stops here","P4312 business functions","Can’t trace","Post receipt"',
      '"JD Edwards object","Trail stops here","Form business functions","Can’t trace","Print labels"',
    ])
  })

  it('keeps spreadsheet formulas in step names inert', () => {
    const doc = parseOrchestrationMetadata(
      { name: 'ORCH_X', orchestrationSteps: [{ id: 'a', name: '=HYPERLINK("x")', type: 'Rule' }] },
      { omwObjectName: 'ORCH_1' },
    )
    const map = buildImpactMap({
      doc,
      dependencies: [],
      usages: [],
      stepKeyOf: (step) => step.id as StepKey,
    })!
    const href = view(map).querySelector('a[download]')?.getAttribute('href') ?? ''
    expect(decodeURIComponent(href)).toContain('"Step","Rule","\'=HYPERLINK(""x"")","",""')
  })

  it('copies the same rows and says so, or says why it could not', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const host = view(receiptMap())
    buttonNamed(host, 'Copy impact list')?.click()
    await Promise.resolve()
    await Promise.resolve()
    roots.at(-1)?.flush()
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0]?.[0]).toContain('"JD Edwards object","Form · writes","P4312"')
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Copied')

    writeText.mockImplementation(() => Promise.reject(new Error('denied')))
    buttonNamed(host, 'Copy impact list')?.click()
    await Promise.resolve()
    await Promise.resolve()
    roots.at(-1)?.flush()
    expect(host.querySelector('[role="status"]')?.textContent).toBe(
      'The browser blocked copying. Download the CSV instead.',
    )
  })
})

describe('dependencies and impact panel copy', () => {
  const panel = (props: Partial<DependenciesPanelProps>) =>
    mount(
      renderDependenciesAndImpactTab({
        dependencies: [],
        depAnalysis: analyzeDependencyGraph('ORCH_1', 'One', []),
        usages: [],
        ...props,
      }),
    )

  it('labels a service that only reads in neutral words', () => {
    expect(riskPreflightCopy('read-only')).toMatchObject({
      tone: 'neutral',
      badgeLabel: 'Reads JDE data only',
    })
  })

  it('counts graph items and links, and labels each object Writes, Reads or Calls', () => {
    const report = {
      nodes: [{}, {}, {}],
      edges: [{}, {}],
      touchedPlcTags: [],
    } as unknown as NonNullable<DependenciesPanelProps['fullStackReports']>[number]
    const point = (objectId: string, access: 'read' | 'write' | 'external') =>
      ({ objectId, kind: 'table', access, evidence: 'observed', sources: ['Step'] }) as const
    const host = panel({
      fullStackReports: [report],
      graphItemCount: 3,
      footprint: [point('F4111', 'write'), point('F41021', 'read'), point('REST_A', 'external')],
    })
    const text = host.textContent ?? ''
    expect(text).toContain('3 steps, callers and objects')
    expect(text).not.toContain('3 objects')
    expect(text).toContain('2 connections')
    expect(text).not.toMatch(/\d nodes?|\d links?|graph items?/)
    const cards = [...host.querySelectorAll('button')].map((card) => card.textContent ?? '')
    expect(cards.find((card) => card.includes('F4111'))).toContain('F4111Writes')
    expect(cards.find((card) => card.includes('F41021'))).toContain('F41021Reads')
    expect(cards.find((card) => card.includes('REST_A'))).toContain('REST_ACalls')
  })

  it('counts 13 graph items plainly and keeps a PLC tag count neutral', () => {
    const report = {
      nodes: Array.from({ length: 13 }, () => ({})),
      edges: [{}],
      touchedPlcTags: ['N7:0'],
    } as unknown as NonNullable<DependenciesPanelProps['fullStackReports']>[number]
    const host = panel({ fullStackReports: [report], graphItemCount: 13, footprint: [] })
    expect(host.querySelector('[title="13 steps, callers and objects"]')?.textContent).toBe(
      '13 steps, callers and objects',
    )
    const tag = host.querySelector<HTMLElement>('[title="1 PLC tag"]')!
    expect(tag.textContent).toBe('1 PLC tag')
    expect(tag.getAttribute('style')).toContain(tone.neutral.bg)
    expect(tag.getAttribute('style')).not.toContain(tone.warning.bg)
  })

  it('calls a Stack a Rondo app', () => {
    const empty = panel({ onCreateStack: () => {} })
    expect(buttonNamed(empty, 'Create Rondo app')).toBeDefined()
    expect(empty.textContent).toContain(
      'No Rondo app uses this orchestration name or OMW object ID.',
    )
    const usage = traceOrchestrationImpact(
      parseOrchestrationMetadata(
        { name: 'ORCH_InventoryTransfer', orchestrationSteps: [] },
        { omwObjectName: 'ORCH_260101001' },
      ),
      SAMPLE_STACKS,
    )
    expect(usage.length).toBeGreaterThan(0)
    const used = panel({ usages: usage, onOpenStack: () => {} })
    expect(buttonNamed(used, 'Open Rondo app')).toBeDefined()
    expect(used.textContent).not.toMatch(/\bStacks?\b/)
  })
})

describe('outgoing wire diff drawer copy', () => {
  function drawer(patches: Parameters<typeof pushWorkbenchPatches>[1]): HTMLElement {
    const opened = openWorkbenchDoc({
      family: 'orchestration',
      single: {
        omwObjectName: 'ORC_ID',
        name: 'Order intake',
        description: 'Fixture',
        udoType: 'ORCH',
        productCode: '41',
        lifecycle: 'personal',
        metaData: { shortDesc: 'Old text', vendorBlob: { a: 1 }, steps: [] },
        rawEnvelope: {},
      },
    })
    const doc = patches.length > 0 ? pushWorkbenchPatches(opened, patches) : opened
    return mount(<OutgoingWireDiffDrawer doc={doc} open onClose={() => {}} />)
  }

  it('counts unsaved changes and other settings in plain words', () => {
    const text = drawer([{ op: 'set', path: ['shortDesc'], value: 'New text' }]).textContent ?? ''
    expect(text).toContain('1 unsaved change')
    expect(text).toContain('1 other setting unchanged')
    expect(text).not.toContain('kept as saved')
    expect(text).not.toContain('outgoing wire change')
  })

  it('leads each change with the field label, then before and after', () => {
    const host = drawer([{ op: 'set', path: ['shortDesc'], value: 'New text' }])
    const row = host.querySelector('[data-wire-path="shortDesc"]')
    expect(row?.firstElementChild?.tagName).toBe('STRONG')
    expect(row?.firstElementChild?.textContent).toBe('Short description')
    const texts = (tag: string) => [...(row?.querySelectorAll(tag) ?? [])].map((n) => n.textContent)
    expect(texts('dt')).toEqual(['Before', 'After'])
    expect(texts('dd')).toEqual(['"Old text"', '"New text"'])
  })

  it('says there is nothing to save when nothing changed', () => {
    expect(drawer([]).textContent).toContain('No unsaved changes')
  })
})
