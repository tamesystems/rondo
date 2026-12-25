// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { SAMPLE_STACKS } from '@tamesystems/rondo-stacks'

import { analyzeOrchestrationGraph, viewOrchestrationDraft } from './core.ts'
import { canvasAttentionLines, FlowCanvas } from './FlowCanvas.tsx'
import {
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  LifecycleModal,
  type StudioReadClient,
} from './index.ts'
import { buildOmwPromotionChecklist } from './omw-handoff.ts'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import { openTestOrchestration, stepKeyForStepId, testTicket } from './testing.ts'
import {
  openWorkbenchDoc,
  toBaselineLifecycleEnvelope,
  toLifecycleEnvelope,
} from './workbench-doc.ts'

// happy-dom cannot parse the @layer rules Remix inserts.
CSSStyleSheet.prototype.insertRule = () => 0

const roots: ReturnType<typeof createRoot>[] = []
function mount(node: RemixNode) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  root.render(node)
  root.flush()
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
    root.flush()
  }
  const press = async (label: string) => {
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
    expect(button, label).toBeDefined()
    button!.click()
    await settle()
  }
  return { host, settle, press }
}
afterEach(() => {
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.replaceChildren()
  localStorage.clear()
})

const INVENTORY_TRANSFER = 'ORCH_260101001'

const liveClient = (): StudioReadClient => ({
  ...createOfflineStudioClient(),
  mode: 'live',
  environment: 'JDV920',
  endpoint: 'https://ais.example.test',
})

/** The Validation row of the Approval checks card: its badge, its detail line and its listed issues. */
function validationRow(host: Element) {
  const row = [
    ...host.querySelectorAll<HTMLElement>('section[aria-label="Approval checks"] > ul > li'),
  ].find((li) => li.querySelector('span > span')?.textContent === 'Validation')
  expect(row, 'Validation row').toBeDefined()
  return {
    badges: [...row!.querySelectorAll('span[title]')].map((badge) => badge.getAttribute('title')),
    detail: row!.querySelector('span > span + span')?.textContent,
    items: [...row!.querySelectorAll('ul > li')].map((li) => li.textContent),
  }
}

/** What the canvas marks: each step card's attention pill, and the missing-outputs badge on End. */
function canvasMarks(host: Element): readonly string[] {
  const steps = [...host.querySelectorAll<HTMLElement>('[data-step-id]')].flatMap((card) => {
    const pill = /\d+ needs? attention/.exec(card.textContent ?? '')
    // The step name is the first text-only span that carries its own text as a title.
    const name = [...card.querySelectorAll('span[title]')].find(
      (span) => span.childElementCount === 0 && span.textContent === span.getAttribute('title'),
    )
    return pill ? [`${name?.textContent}: ${pill[0]}`] : []
  })
  const end = /\d+ outputs? missing/.exec(
    host.querySelector('[data-flow-node="end"]')?.textContent ?? '',
  )
  return end ? [...steps, `End: ${end[0]}`] : steps
}

describe('AT2 the promotion checklist reports what the flow canvas marks', () => {
  async function inventoryTransfer(readClient: StudioReadClient) {
    const single = await readClient.getSingleUdo('ORCH', INVENTORY_TRANSFER)
    const dependencies = await readClient.getDependencies('ORCH', INVENTORY_TRANSFER)
    return { doc: openWorkbenchDoc({ family: 'orchestration', single }), dependencies }
  }

  function checklist(
    loaded: Awaited<ReturnType<typeof inventoryTransfer>>,
    canvasAttention: readonly string[],
  ) {
    return buildOmwPromotionChecklist({
      draft: toLifecycleEnvelope(loaded.doc),
      original: toBaselineLifecycleEnvelope(loaded.doc),
      dependencies: loaded.dependencies,
      usages: [],
      canvasAttention,
      sourceEnvironment: 'JDV920',
      sourceMode: 'live',
      targetEnvironment: 'JPY920',
    })
  }

  it('lists the canvas marks under Validation and is not ready for approval', async () => {
    const loaded = await inventoryTransfer(liveClient())
    const marks = ['Enough quantity?: 1 needs attention', 'End: 2 outputs missing']
    const result = checklist(loaded, marks)
    expect(result.lintErrors).toEqual([])
    expect(result.lintWarnings).toEqual([])
    expect(result.approvalChecks[1]).toEqual({
      label: 'Validation',
      status: 'action',
      detail: '2 open flow issues',
      items: marks,
    })
    expect(result.readyForOmwSubmission).toBe(false)
    expect(result.markdownSummary).toContain('- **Ready for approval:** ACTION NEEDED')
    expect(result.markdownSummary).toContain(
      '- [ ] **Validation** — 2 open flow issues\n  - Enough quantity?: 1 needs attention\n  - End: 2 outputs missing',
    )
  })

  it('counts one flow issue in the singular', async () => {
    const result = checklist(await inventoryTransfer(liveClient()), ['End: 1 output missing'])
    expect(result.approvalChecks[1]?.detail).toBe('1 open flow issue')
  })

  it('stays Ready on a live source with no lint issue and nothing marked on the canvas', async () => {
    const result = checklist(await inventoryTransfer(liveClient()), [])
    expect(result.approvalChecks[1]).toEqual({
      label: 'Validation',
      status: 'pass',
      detail: 'No open errors or warnings',
      items: [],
    })
    expect(result.readyForOmwSubmission).toBe(true)
  })

  it('names each marked step and End in the words its card shows', () => {
    const doc = openTestOrchestration(
      {
        name: 'ORCH_Marks',
        productCode: '41',
        orchestrationSteps: [
          { id: 'one', name: 'Check the lot', type: 'Notification', omwObjectName: 'NTF_one' },
          { id: 'two', name: 'Post it', type: 'Notification', omwObjectName: 'NTF_two' },
          { id: 'three', name: 'Tell the lead', type: 'Notification', omwObjectName: 'NTF_three' },
        ],
        outputs: [{ name: 'Gone', source: 'DeletedStep.Value' }],
      },
      'ORCH_Marks',
    )
    const draft = viewOrchestrationDraft(doc)
    const counts = new Map([
      [stepKeyForStepId(doc, 'one')!, 1],
      [stepKeyForStepId(doc, 'three')!, 4],
    ])
    const lines = canvasAttentionLines(draft, doc.stepIndex, counts)
    expect(lines).toEqual([
      'Check the lot: 1 needs attention',
      'Tell the lead: 4 need attention',
      'End: 1 output missing',
    ])
    const { host } = mount(
      <FlowCanvas
        doc={draft}
        analysis={analyzeOrchestrationGraph(draft)}
        stepIndex={doc.stepIndex}
        stepUnmappedCounts={counts}
        captureDocumentTicket={() => testTicket(doc)}
      />,
    )
    expect(canvasMarks(host)).toEqual(lines)
    expect(canvasAttentionLines(draft, doc.stepIndex, new Map()).slice(0, -1)).toEqual([])
  })

  it('shows Action needed and the marks in the Promotion checklist tab', async () => {
    const readClient = liveClient()
    const { doc, dependencies } = await inventoryTransfer(readClient)
    const marks = ['Enough quantity?: 1 needs attention', 'End: 2 outputs missing']
    const ui = mount(
      <LifecycleModal
        doc={doc}
        readClient={readClient}
        writeClient={createOfflineStudioWriteClient(readClient.environment)}
        dependencies={dependencies}
        usages={[]}
        canvasAttention={marks}
        captureTicket={() => ({
          sessionId: 1,
          docLoadId: 1,
          revision: 0,
          family: doc.family,
          omwObjectName: INVENTORY_TRANSFER,
          baseFingerprint: doc.baseFingerprint,
        })}
        isDocumentTicketCurrent={() => true}
        onAppliedWrite={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    await ui.press('Promotion checklist')
    const row = validationRow(ui.host)
    expect(row.badges).toEqual(['Action needed'])
    expect(row.detail).toBe('2 open flow issues')
    expect(row.items).toEqual(marks)
    expect(ui.host.textContent).not.toContain('No open errors or warnings')
  })

  it('never shows Validation as Ready in the Studio while its canvas marks a step or End', async () => {
    const ui = mount(<OrchestratorStudio studioClient={liveClient()} />)
    for (let tries = 0; tries < 20 && canvasMarks(ui.host).length < 2; tries += 1) {
      await ui.settle()
    }
    const marks = canvasMarks(ui.host)
    expect(marks).toEqual(['Enough quantity?: 1 needs attention', 'End: 2 outputs missing'])
    await ui.press('Lifecycle and publishing')
    await ui.press('Promotion checklist')
    const row = validationRow(ui.host)
    expect(row.badges).toEqual(['Action needed'])
    expect(row.badges).not.toContain('Ready')
    expect(row.items).toEqual(marks)
  })
})

describe('AT3 the Impact count chip agrees with the map header', () => {
  async function openImpact() {
    const ui = mount(<OrchestratorStudio initialTab="impact" stacks={SAMPLE_STACKS} />)
    await ui.settle()
    const map = ui.host.querySelector<HTMLElement>('section[aria-labelledby="impact-map-question"]')
    expect(map).not.toBeNull()
    const chip = () =>
      [...map!.parentElement!.querySelectorAll('span[title]')]
        .map((badge) => badge.getAttribute('title') ?? '')
        .filter((title) => /steps?, callers? (and|or) objects?$/.test(title))
    return { ...ui, map: map!, chip }
  }
  const count = (text: string, noun: RegExp) => Number(noun.exec(text)?.[1])

  it('counts 4 steps, 3 JD Edwards objects and 3 callers as 10 on ORCH_InventoryTransfer', async () => {
    const ui = await openImpact()
    const header = ui.map.querySelector('[aria-live]')?.textContent ?? ''
    expect(header).toContain('4 steps · 3 JD Edwards objects · Writes 2 · Reads 1 · 3 callers')
    const total =
      count(header, /(\d+) steps?/) +
      count(header, /(\d+) JD Edwards objects?/) +
      count(header, /(\d+) callers?/)
    expect(total).toBe(10)
    expect(ui.chip()).toEqual([`${total} steps, callers and objects`])
  })

  it('keeps the same total when a step is selected and the header counts what a change reaches', async () => {
    const ui = await openImpact()
    Array.from(ui.map.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Enough quantity?'))
      ?.click()
    await ui.settle()
    expect(ui.map.querySelector('[aria-live]')?.textContent).toContain(
      '2 later steps · 2 of 3 JD Edwards objects · 3 callers',
    )
    expect(ui.chip()).toEqual(['10 steps, callers and objects'])
  })
})
