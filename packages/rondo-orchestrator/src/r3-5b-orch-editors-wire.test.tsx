// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { Icon, StatusBadge, type IconName } from '@tamesystems/rondo-ui'

import { createOfflineStudioClient, type StudioUdoType } from './core.ts'
import { readCustomRequestModel } from './custom-request-model.ts'
import { createOfflineFailedRuns } from './debugger-scheduler.ts'
import { extractJdeFootprint } from './explorer.ts'
import { FormRequestEditor } from './form-request-editor.tsx'
import { parseOrchestrationMetadata } from './graph-ir.ts'
import { LifecycleModal } from './LifecycleModal.tsx'
import { renderOperationsTab } from './OperationsAndDebugPanels.tsx'
import { buildSchedulerViewState } from './scheduler-view-model.ts'
import type { StepLiveSyncState } from './step-mappings-model.ts'
import { renderStepMappingsSection } from './step-mappings-section.tsx'
import { createOfflineStudioWriteClient } from './studio-write-client.ts'
import { installTestWebLocks } from './test/web-locks.ts'
import { openWorkbenchDoc } from './workbench-doc.ts'
import { readWorkflowEditorModel, WORKFLOW_TASK_VARIANTS } from './workflow-editor-model.ts'
import { WorkflowEditor } from './workflow-editor.tsx'

// happy-dom cannot parse the `@layer` rules Remix inserts for `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

const roots: ReturnType<typeof createRoot>[] = []
let restoreLocks: (() => void) | undefined
beforeEach(() => {
  restoreLocks = installTestWebLocks()
})
afterEach(() => {
  restoreLocks?.()
  for (const root of roots.splice(0)) {
    root.dispose()
  }
  document.body.replaceChildren()
})

function mount(node: RemixNode): HTMLElement {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  root.render(node)
  root.flush()
  return host
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 25))
const iconPath = (name: IconName) =>
  mount(<Icon name={name} />)
    .querySelector('path')!
    .getAttribute('d')
const hasIcon = (el: Element, name: IconName) =>
  [...el.querySelectorAll('path')].some((path) => path.getAttribute('d') === iconPath(name))
/** The innermost element whose whole text is `text`. */
const labelled = (host: Element, text: string) =>
  [...host.querySelectorAll<HTMLElement>('*')].find(
    (el) => el.childElementCount === 0 && el.textContent === text,
  )
const buttons = (host: Element, label: string) =>
  [...host.querySelectorAll('button')].filter((el) => el.textContent?.trim() === label)
const sample = async (udoType: StudioUdoType, name: string) =>
  (await createOfflineStudioClient().getSingleUdo(udoType, name)).metaData as Record<
    string,
    unknown
  >

describe('AT3: workflow, Groovy and notification samples', () => {
  it('seeds WF_CreditApproval with three or four named tasks of known types', async () => {
    const { tasks } = readWorkflowEditorModel(await sample('WORKFLOW', 'WF_CreditApproval'))
    expect(tasks.length).toBeGreaterThanOrEqual(3)
    expect(tasks.length).toBeLessThanOrEqual(4)
    for (const task of tasks) {
      expect(WORKFLOW_TASK_VARIANTS, task.id).toContain(task.variant)
      expect(task.name.trim(), task.id).not.toBe('')
    }
    expect(new Set(tasks.map((task) => task.id)).size).toBe(tasks.length)
    const linked = tasks.flatMap((task) => task.transitions)
    expect(linked.every((id) => tasks.some((task) => task.id === id))).toBe(true)
    expect(linked.length).toBe(tasks.length - 1)
  })

  const emptyWorkflow = (readOnly: boolean) =>
    mount(
      <WorkflowEditor
        rawSnapshot={{ processName: 'K0801', version: '1', status: 'Active', tasks: [] }}
        environment="JDV920"
        omwObjectName="WF_K0801"
        writeClient={createOfflineStudioWriteClient('JDV920')}
        readOnly={readOnly}
        onPatchWire={vi.fn()}
      />,
    )

  it('shows an icon, an explanation and one Add task button when there are no tasks', () => {
    const host = emptyWorkflow(false)
    const title = labelled(host, 'No tasks yet')!
    const empty = title.closest('[role="status"]')!
    expect(empty.querySelector('svg')).not.toBeNull()
    expect(empty.textContent).toContain(
      'Tasks are the approvals, notices and updates this workflow runs, in order',
    )
    expect(buttons(empty, 'Add task')).toHaveLength(1)
    expect(buttons(host, 'Add task')).toHaveLength(1)
  })

  it('adds the first task from the empty state', () => {
    const onPatchWire = vi.fn()
    const host = mount(
      <WorkflowEditor
        rawSnapshot={{ processName: 'K0801', version: '1', status: 'Active', tasks: [] }}
        environment="JDV920"
        omwObjectName="WF_K0801"
        writeClient={createOfflineStudioWriteClient('JDV920')}
        onPatchWire={onPatchWire}
      />,
    )
    buttons(host, 'Add task')[0]!.click()
    expect(JSON.stringify(onPatchWire.mock.calls[0])).toContain('"name":"New task"')
  })

  it('offers no Add task button in a read-only empty workflow', () => {
    const host = emptyWorkflow(true)
    expect(labelled(host, 'No tasks yet')).toBeDefined()
    expect(buttons(host, 'Add task')).toHaveLength(0)
  })

  it('declares the Groovy sample input and both outputs its script uses', async () => {
    const view = readCustomRequestModel(await sample('SREQ', 'SREQ_FormatGs1Barcode'))
    expect(view.attributesToSet.map((row) => row.name)).toEqual(['LotNumber'])
    expect(view.outputs.map((row) => row.output)).toEqual(['normalizedLot', 'isValid'])
    for (const name of ['LotNumber', 'normalizedLot', 'isValid']) {
      expect(view.groovyMethod).toContain(`"${name}"`)
    }
  })

  it('does not claim the notification sample reads P4113', async () => {
    const doc = parseOrchestrationMetadata(await sample('NTF', 'NTF_InventoryShortage'), {
      omwObjectName: 'NTF_260101013',
    })
    expect(extractJdeFootprint(doc).map((touch) => touch.objectId)).not.toContain('P4113')
  })
})

describe('AT4: form request and mappings copy', () => {
  it('reads the sample press action as "Press OK" and labels both control buttons', async () => {
    const client = createOfflineStudioClient()
    const raw = await sample('SREQ', 'SREQ_P4113_Transfer')
    const host = mount(
      <FormRequestEditor
        rawSnapshot={raw}
        studioClient={client}
        readOnly={false}
        onPatchWire={vi.fn()}
      />,
    )
    await settle()
    roots.at(-1)!.flush()
    expect(labelled(host, 'Press OK')).toBeDefined()
    expect(host.textContent).not.toContain('Press 12')
    const rows = [...host.querySelectorAll('[data-form-request-controls] [data-control-id]')]
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      expect([...row.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual([
        'Add an action for this control',
        'Return this control',
      ])
    }
  })

  it.each([
    [1, '1 needs attention'],
    [2, '2 need attention'],
  ])('summarises %i unmapped required input as "%s"', (count, text) => {
    const names = ['BranchPlant', 'Qty'].slice(0, count)
    const doc = parseOrchestrationMetadata(
      {
        orchestrationSteps: [
          { id: 'target', name: 'Post order', type: 'ServiceRequest', omwObjectName: 'SREQ_Post' },
        ],
      },
      { omwObjectName: 'ORCH_Attention' },
    )
    const step = doc.steps[0]!
    const stepLiveSync: StepLiveSyncState = {
      key: { objectId: 'SREQ_Post', stepId: step.id, documentRevision: 1 },
      status: 'current',
      stepInputs: names.map((name) => ({ name, type: 'String', required: true })),
      availableOutputs: [],
    }
    const section = renderStepMappingsSection({
      doc,
      step,
      readOnly: true,
      stepLiveSync,
      onUpsertTransformation: vi.fn(),
      onRemoveTransformation: vi.fn(),
    })
    expect(section.summary).toContain(text)
  })
})

describe('AT5: lifecycle, ZIP and Ops', () => {
  async function lifecycle() {
    const readClient = createOfflineStudioClient()
    const single = await readClient.getSingleUdo('ORCH', 'ORCH_260101001')
    const doc = openWorkbenchDoc({ family: 'orchestration', single })
    return mount(
      <LifecycleModal
        canvasAttention={[]}
        doc={doc}
        readClient={readClient}
        writeClient={createOfflineStudioWriteClient()}
        security={await readClient.getActionSecurity('ORCH')}
        securityState="ready"
        dependencies={[]}
        usages={[]}
        captureTicket={() => ({
          sessionId: 1,
          docLoadId: 1,
          revision: 0,
          family: doc.family,
          omwObjectName: 'ORCH_260101001',
          baseFingerprint: doc.baseFingerprint,
        })}
        isDocumentTicketCurrent={() => true}
        onAppliedWrite={vi.fn()}
        onClose={vi.fn()}
      />,
    )
  }

  it('names the lifecycle tabs in sentence case', async () => {
    const host = await lifecycle()
    const tabs = host.querySelector('[aria-label="Lifecycle and publishing views"]')!
    expect([...tabs.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Reserve and save',
      'Promotion checklist',
      'Compare environments',
      'Import diff',
      'Studio ZIP',
    ])
    buttons(host, 'Import diff')[0]!.click()
    await settle()
    roots.at(-1)!.flush()
    expect(buttons(host, 'Preview import diff')).toHaveLength(1)
    expect(host.textContent).not.toMatch(/Import Diff|Reserve & Save/)
  })

  it('marks the Import heading with a warning icon and keeps its name', async () => {
    const host = await lifecycle()
    buttons(host, 'Studio ZIP')[0]!.click()
    await settle()
    roots.at(-1)!.flush()
    const headings = [...host.querySelectorAll('dialog section h3')]
    const importHeading = headings.find((h) => h.textContent?.startsWith('Import into '))!
    const exportHeading = headings.find((h) => h.textContent?.startsWith('Export from '))!
    expect(importHeading.textContent).toMatch(/^Import into \S+ \(writes UDOs\)$/)
    expect(hasIcon(importHeading, 'alert')).toBe(true)
    expect(importHeading.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    expect(exportHeading.querySelector('svg')).toBeNull()
  })

  it('badges an unconfirmed run as a warning and a rejected run as failed', () => {
    const scheduler = buildSchedulerViewState({
      clientMode: 'offline',
      samplePreview: true,
      capabilityAvailable: true,
      readOnlyEnv: undefined,
      loadState: 'loaded',
    })
    const runs = createOfflineFailedRuns()
    const host = mount(
      renderOperationsTab({
        scheduler: { ...scheduler, errorBanner: undefined, jobs: [] },
        checking: false,
        detail: undefined,
        failedRuns: runs,
        isLiveMode: false,
        tools: [],
        onLaunch: vi.fn(),
        onRefresh: vi.fn(),
        onTogglePreview: vi.fn(),
        onToggleJobPause: vi.fn(),
        onDebugFailedRun: vi.fn(),
      }),
    )
    const row = (runId: string) => {
      let el = [...host.querySelectorAll('code')].find(
        (c) => c.textContent === runId,
      )!.parentElement!
      while (buttons(el, 'Replay recorded payload (no JDE call)').length === 0) {
        el = el.parentElement!
      }
      return el
    }
    const silent = runs.find((run) => /HTTP 200/.test(run.errorMessage))!
    const rejected = runs.find((run) => /Form Error/.test(run.errorMessage))!
    const warning = mount(<StatusBadge tone="warning" icon="alert" label="Unconfirmed" />)
    const [silentRow, rejectedRow] = [row(silent.runId), row(rejected.runId)]
    expect(silentRow.innerHTML).toContain(warning.innerHTML)
    expect(rejectedRow.innerHTML).not.toContain(warning.innerHTML)
    expect(labelled(rejectedRow, 'Unconfirmed')).toBeUndefined()
    expect(silentRow.className).not.toBe(rejectedRow.className)
    expect(
      labelled(silentRow, 'Outcome unconfirmed — check JD Edwards before retrying'),
    ).toBeDefined()
  })
})
