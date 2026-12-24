// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { OutcomeUnknownError } from '@tamesystems/rondo-host'
import * as gateway from '@tamesystems/rondo-stacks/core'
import { Button, requestRender } from '@tamesystems/rondo-ui'
import { installTestWebLocks } from './test/web-locks.ts'

import { applyWirePatches, readWirePath, type WirePatch } from './graph-ir.ts'
import {
  createOfflineStudioWriteClient,
  type StudioWriteClient,
  type StudioWritePolicy,
} from './studio-write-client.ts'
import type { UdoLifecycleState } from './udo-catalog.ts'
import {
  patchWorkflowGraphAlignment,
  readWorkflowEditorModel,
  type WorkflowCatalogEntry,
} from './workflow-editor-model.ts'
import {
  WorkflowEditor,
  type WorkflowEditorProps,
  type WorkflowEditorViewMode,
} from './workflow-editor.tsx'

CSSStyleSheet.prototype.insertRule = () => 0

function mixedWorkflowSnapshot(
  nameKey: 'processName' | 'workflowName' = 'processName',
  tasksKey: 'tasks' | 'workflowTasks' = 'tasks',
): Record<string, unknown> {
  return {
    [nameKey]: 'K43APPR',
    version: '1',
    action: 'START',
    status: 'Draft',
    vendorEnvelope: { tag: 'preserve-me', flags: [1, 2] },
    auditMetadata: { createdBy: 'JDE', revision: 4 },
    [tasksKey]: [
      {
        id: 't-act',
        name: 'Open Order',
        type: 'action',
        application: 'P4310',
        formName: 'W4310A',
        version: 'ZJDE0001',
        recipient: 'BUYER',
        customTag: 'keep-act',
        transitions: ['t-app'],
      },
      {
        id: 't-app',
        name: 'Manager Approval',
        type: 'approval',
        recipient: 'MGR_GROUP',
        message: 'Review purchase order',
        escalationMinutes: 60,
        transitions: ['t-esc'],
      },
      {
        id: 't-esc',
        name: 'Escalate Late Approval',
        type: 'escalation',
        recipient: 'DIRECTOR',
        timeoutMinutes: 120,
        message: 'Approval is overdue',
        transitions: ['t-info'],
      },
      {
        id: 't-info',
        name: 'Notify Requester',
        type: 'information',
        recipient: 'REQUESTER',
        subject: 'Order submitted',
        message: 'Your order is in review',
        transitions: ['t-orch'],
      },
      {
        id: 't-orch',
        name: 'Post Order',
        type: 'orchestration',
        orchestrationName: 'ORCH_ReleasePO',
        version: '1',
        transitions: ['t-batch'],
      },
      {
        id: 't-batch',
        name: 'Print Purchase Order',
        type: 'batch',
        reportName: 'R43500',
        reportVersion: 'XJDE0001',
        jobQueue: 'QBATCH',
        transitions: ['t-rule'],
      },
      {
        id: 't-rule',
        name: 'Check Amount Threshold',
        type: 'rule',
        ruleName: 'RULE_HighValue',
        expression: 'amount > 5000',
        transitions: [],
      },
      {
        id: 't-custom',
        name: 'External Wait Gate',
        taskType: 'customSignalGate',
        signalChannel: 'ERP_SYNC',
        retryPolicy: { attempts: 3, backoffMs: 500 },
        transitions: [],
      },
    ],
  }
}

function unalignedGraphSnapshot(): Record<string, unknown> {
  return {
    processName: 'K42GRAPH',
    version: '1',
    status: 'Draft',
    tasks: [
      { id: 't-start', name: 'Start Review', type: 'action', transitions: ['t-approve'] },
      {
        id: 't-approve',
        name: 'Approve Order',
        type: 'approval',
        position: { x: 999, y: 500 },
        transitions: [],
      },
      { id: 't-orphan', name: 'Detached Audit', type: 'information', transitions: [] },
    ],
  }
}

function sampleCatalogItems(): readonly WorkflowCatalogEntry[] {
  return [
    {
      omwObjectName: 'WF_CREDIT_1',
      name: 'Credit Approval',
      status: 'Active',
      version: '1',
      processName: 'K03BCRED',
      componentId: 'workflow',
    },
    {
      omwObjectName: 'WF_CREDIT_2',
      name: 'Credit Approval',
      status: 'Inactive',
      version: '2',
      processName: 'K03BCRED',
      componentId: 'workflow',
    },
    {
      omwObjectName: 'WF_ORDER_HOLD',
      name: 'Order Hold Review',
      status: 'Active',
      version: '1',
      processName: 'K42HOLD',
      componentId: 'workflow',
    },
    {
      omwObjectName: 'WF_DRAFT_PO',
      name: 'Purchase Draft',
      status: 'Draft',
      version: '1',
      processName: 'K43DRAFT',
      componentId: 'workflow',
    },
  ]
}

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLElement }> = []

function mount(node: RemixNode): {
  container: HTMLElement
  settle: (ms?: number) => Promise<void>
} {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(node)
  root.flush()
  mounted.push({ root, container })
  return {
    container,
    settle: async (ms = 25) => {
      await new Promise((r) => setTimeout(r, ms))
      root.flush()
    },
  }
}

let restoreLocks: (() => void) | undefined
beforeEach(() => {
  restoreLocks = installTestWebLocks()
})
afterEach(() => {
  restoreLocks?.()
  restoreLocks = undefined
  for (const { root, container } of mounted.splice(0)) {
    root.dispose()
    container.remove()
  }
  document.body.replaceChildren()
  localStorage.clear()
  vi.restoreAllMocks()
})

function findButton(container: ParentNode, label: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
  )
}

function findButtonContaining(container: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    (b.textContent ?? '').includes(text),
  )
}

function findControlByLabel<T extends HTMLElement>(
  container: ParentNode,
  labelText: string,
): T | undefined {
  const label = Array.from(container.querySelectorAll<HTMLLabelElement>('label')).find(
    (el) => el.textContent?.trim() === labelText,
  )
  const id = label?.getAttribute('for')
  if (id) {
    return (container.querySelector<T>(`#${CSS.escape(id)}`) ?? undefined) as T | undefined
  }
  return (label?.querySelector<T>('input, select, textarea, button') ?? undefined) as T | undefined
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

interface HarnessProps {
  readonly initial: Record<string, unknown>
  readonly readOnly?: boolean | undefined
  readonly canReserve?: boolean | undefined
  readonly onReserve?: (() => void) | undefined
  readonly environment?: string | undefined
  readonly omwObjectName?: string | undefined
  readonly lifecycle?: UdoLifecycleState | undefined
  readonly writePolicy?: StudioWritePolicy | undefined
  readonly writeClient?: StudioWriteClient | undefined
  readonly workflowItems?: readonly WorkflowCatalogEntry[] | undefined
  readonly onOpenWorkflow?: ((item: WorkflowCatalogEntry) => void) | undefined
  readonly onWorkflowActionConfirmed?:
    | ((receipt: gateway.StudioWorkflowActionReceipt) => void)
    | undefined
  readonly initialView?: WorkflowEditorViewMode | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], nextSnapshot: Record<string, unknown>) => void)
    | undefined
}

function WorkflowHarness(handle: Handle<HarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: WorkflowEditorProps = {
      rawSnapshot: snapshot,
      readOnly: p.readOnly,
      canReserve: p.canReserve,
      onReserve: p.onReserve,
      environment: p.environment,
      omwObjectName: p.omwObjectName,
      lifecycle: p.lifecycle,
      writePolicy: p.writePolicy,
      writeClient: p.writeClient,
      workflowItems: p.workflowItems,
      onOpenWorkflow: p.onOpenWorkflow,
      onWorkflowActionConfirmed: p.onWorkflowActionConfirmed,
      initialView: p.initialView,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onPatches?.(patches, snapshot)
        requestRender(handle)
      },
    }
    return <WorkflowEditor {...props} />
  }
}

describe('op2-a1b-workflow-editor-ui', () => {
  it('shows the saved activation status when the workflow has no status field', () => {
    const { container } = mount(
      <WorkflowEditor
        rawSnapshot={{ processName: 'K0801', version: '1', tasks: [] }}
        lifecycle="shared"
        onPatchWire={vi.fn()}
      />,
    )
    const target = container.querySelector<HTMLElement>('[data-editor-band="target"]')!
    expect(findControlByLabel<HTMLInputElement>(target, 'Status')?.value).toBe('Active')
    expect(target.textContent).toContain("Can't be changed in Rondo. Saved to JD Edwards as it is.")
  })

  it.each(['Active', 'Inactive'])('hides Create workflow for an %s workflow', (status) => {
    const { container } = mount(
      <WorkflowHarness initial={{ processName: 'K0801', version: '1', status, tasks: [] }} />,
    )
    expect(findButton(container, 'Create workflow')).toBeUndefined()
  })

  it('uses the calm secondary button style for Deactivate workflow', () => {
    const { container } = mount(
      <>
        <WorkflowHarness
          initial={{ processName: 'K0801', version: '1', status: 'Active', tasks: [] }}
        />
        <Button variant="secondary" size="sm" disabled>
          Secondary reference
        </Button>
        <Button variant="danger" size="sm" disabled>
          Danger reference
        </Button>
      </>,
    )
    const deactivate = findButton(container, 'Deactivate workflow')
    expect(deactivate?.className).toBe(findButton(container, 'Secondary reference')!.className)
    expect(deactivate?.className).not.toBe(findButton(container, 'Danger reference')!.className)
  })

  it('AT1: emits minimal WirePatches for native & aliased fields and all 7 task variants, keeps unknown task variant read-only, and lists unknown keys in KeptAsSavedSection', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <WorkflowHarness
        initial={mixedWorkflowSnapshot('processName', 'tasks')}
        environment="JDV920"
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    expect(container.querySelector('[data-component-editor-surface]')).not.toBeNull()
    const targetBand = container.querySelector<HTMLElement>('[data-editor-band="target"]')
    expect(targetBand).not.toBeNull()

    // Edit Process name and Version in Band 2
    const procInput = findControlByLabel<HTMLInputElement>(targetBand!, 'Process name')
    expect(procInput?.value).toBe('K43APPR')
    setFieldValue(procInput!, 'K43APPR_V2')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['processName'], value: 'K43APPR_V2' },
    ])

    const verInput = findControlByLabel<HTMLInputElement>(targetBand!, 'Version')
    expect(verInput?.value).toBe('1')
    setFieldValue(verInput!, '2')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([{ op: 'set', path: ['version'], value: '2' }])

    // Edit each of the 7 known task variants in Tasks mode
    const workBand = container.querySelector<HTMLElement>('[data-editor-band="work"]')!
    const openTaskRow = async (name: string) => {
      const btn = findButtonContaining(workBand, name)
      expect(btn, `task row ${name}`).toBeDefined()
      if (btn!.getAttribute('aria-expanded') !== 'true') {
        btn!.click()
        await settle()
      }
    }

    // 1. action
    await openTaskRow('Open Order')
    const appInput = findControlByLabel<HTMLInputElement>(workBand, 'Application')
    expect(appInput?.value).toBe('P4310')
    setFieldValue(appInput!, 'P4310E')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['tasks', 0, 'application'], value: 'P4310E' },
    ])
    expect(readWirePath(emitted.at(-1)!.next, ['tasks', 0, 'customTag']).value).toBe('keep-act')

    // 2. approval
    await openTaskRow('Manager Approval')
    const escMin = findControlByLabel<HTMLInputElement>(workBand, 'Escalation minutes')
    expect(escMin?.value).toBe('60')
    setFieldValue(escMin!, '90')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['tasks', 1, 'escalationMinutes'], value: 90 },
    ])

    // 3. escalation
    await openTaskRow('Escalate Late Approval')
    const timeoutMin = findControlByLabel<HTMLInputElement>(workBand, 'Timeout minutes')
    expect(timeoutMin?.value).toBe('120')
    setFieldValue(timeoutMin!, '180')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['tasks', 2, 'timeoutMinutes'], value: 180 },
    ])

    // 4. information
    await openTaskRow('Notify Requester')
    const subjectInput = findControlByLabel<HTMLInputElement>(workBand, 'Subject')
    expect(subjectInput?.value).toBe('Order submitted')
    setFieldValue(subjectInput!, 'Order updated')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['tasks', 3, 'subject'], value: 'Order updated' },
    ])

    // 5. orchestration
    await openTaskRow('Post Order')
    const orchInput = findControlByLabel<HTMLInputElement>(workBand, 'Orchestration')
    expect(orchInput?.value).toBe('ORCH_ReleasePO')
    setFieldValue(orchInput!, 'ORCH_ReleasePO_V2')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['tasks', 4, 'orchestrationName'], value: 'ORCH_ReleasePO_V2' },
    ])

    // 6. batch
    await openTaskRow('Print Purchase Order')
    const reportInput = findControlByLabel<HTMLInputElement>(workBand, 'Report')
    expect(reportInput?.value).toBe('R43500')
    setFieldValue(reportInput!, 'R43500A')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['tasks', 5, 'reportName'], value: 'R43500A' },
    ])

    // 7. rule
    await openTaskRow('Check Amount Threshold')
    const exprInput = findControlByLabel<HTMLTextAreaElement>(workBand, 'Expression')
    expect(exprInput?.value).toBe('amount > 5000')
    setFieldValue(exprInput!, 'amount > 10000')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['tasks', 6, 'expression'], value: 'amount > 10000' },
    ])

    // 8. unknown open-domain task variant displays read-only notice without overwriting
    const patchCountBeforeUnknown = emitted.length
    await openTaskRow('External Wait Gate')
    const unknownEditor = workBand.querySelector<HTMLElement>('[data-unknown-task-notice]')
    expect(unknownEditor).not.toBeNull()
    expect(workBand.textContent).toContain('customSignalGate')
    expect(workBand.textContent).toContain(
      "Can't be changed in Rondo. Saved to JD Edwards as it is.",
    )
    expect(unknownEditor!.querySelectorAll('input, textarea, select')).toHaveLength(0)
    expect(emitted).toHaveLength(patchCountBeforeUnknown)
    expect(readWirePath(emitted.at(-1)!.next, ['tasks', 7]).value).toEqual({
      id: 't-custom',
      name: 'External Wait Gate',
      taskType: 'customSignalGate',
      signalChannel: 'ERP_SYNC',
      retryPolicy: { attempts: 3, backoffMs: 500 },
      transitions: [],
    })

    // Extra unknown root wire keys appear read-only in KeptAsSavedSection and stay untouched
    const kept = container.querySelector<HTMLElement>(
      '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
    )
    expect(kept).not.toBeNull()
    kept!.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click()
    await settle()
    expect(kept!.textContent).toContain('Vendor envelope')
    expect(kept!.textContent).toContain('Audit metadata')
    expect(emitted.at(-1)!.next['vendorEnvelope']).toEqual({ tag: 'preserve-me', flags: [1, 2] })
    expect(emitted.at(-1)!.next['auditMetadata']).toEqual({ createdBy: 'JDE', revision: 4 })

    // Aliased workflowName + workflowTasks snapshot preserves existing wire spellings
    const aliasedEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> =
      []
    const { container: aliasC, settle: aliasS } = mount(
      <WorkflowHarness
        initial={mixedWorkflowSnapshot('workflowName', 'workflowTasks')}
        environment="JDV920"
        onPatches={(patches, next) => aliasedEmitted.push({ patches, next })}
      />,
    )
    setFieldValue(findControlByLabel<HTMLInputElement>(aliasC, 'Process name')!, 'K42ALIAS')
    await aliasS()
    expect(aliasedEmitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['workflowName'], value: 'K42ALIAS' },
    ])
    expect(Object.hasOwn(aliasedEmitted.at(-1)!.next, 'processName')).toBe(false)

    const aliasWork = aliasC.querySelector<HTMLElement>('[data-editor-band="work"]')!
    const aliasTaskBtn = findButtonContaining(aliasWork, 'Open Order')!
    if (aliasTaskBtn.getAttribute('aria-expanded') !== 'true') {
      aliasTaskBtn.click()
      await aliasS()
    }
    setFieldValue(findControlByLabel<HTMLInputElement>(aliasWork, 'Form')!, 'W4310B')
    await aliasS()
    expect(aliasedEmitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['workflowTasks', 0, 'formName'], value: 'W4310B' },
    ])
    expect(Object.hasOwn(aliasedEmitted.at(-1)!.next, 'tasks')).toBe(false)
  })

  it('AT2: partitions active and inactive workflow tree branches, shows every distinct omwObjectName, and opens clicked workflow via onOpenWorkflow', async () => {
    const opened: WorkflowCatalogEntry[] = []
    const items = sampleCatalogItems()
    const { container, settle } = mount(
      <WorkflowHarness
        initial={mixedWorkflowSnapshot()}
        environment="JDV920"
        omwObjectName="WF_CREDIT_1"
        workflowItems={items}
        onOpenWorkflow={(item) => opened.push(item)}
      />,
    )

    const treeBtn = findButton(container, 'Workflow tree')
    expect(treeBtn).toBeDefined()
    treeBtn!.click()
    await settle()

    const activeBranch = container.querySelector<HTMLElement>('[data-workflow-branch="active"]')
    const inactiveBranch = container.querySelector<HTMLElement>('[data-workflow-branch="inactive"]')
    expect(activeBranch).not.toBeNull()
    expect(inactiveBranch).not.toBeNull()

    // Active branch contains active workflows only
    expect(activeBranch!.textContent).toContain('WF_CREDIT_1')
    expect(activeBranch!.textContent).toContain('WF_ORDER_HOLD')
    expect(activeBranch!.textContent).not.toContain('WF_CREDIT_2')
    expect(activeBranch!.textContent).not.toContain('WF_DRAFT_PO')

    // Inactive branch contains inactive + draft workflows, including duplicate display name
    expect(inactiveBranch!.textContent).toContain('WF_CREDIT_2')
    expect(inactiveBranch!.textContent).toContain('WF_DRAFT_PO')
    expect(inactiveBranch!.textContent).not.toContain('WF_CREDIT_1')
    expect(inactiveBranch!.textContent).not.toContain('WF_ORDER_HOLD')

    // Every distinct omwObjectName is rendered
    for (const id of ['WF_CREDIT_1', 'WF_CREDIT_2', 'WF_ORDER_HOLD', 'WF_DRAFT_PO']) {
      expect(container.querySelector(`[data-workflow-id="${id}"]`)).not.toBeNull()
    }

    // Clicking a workflow opens it via onOpenWorkflow
    const dupInactiveBtn = findButtonContaining(inactiveBranch!, 'WF_CREDIT_2')
    expect(dupInactiveBtn).toBeDefined()
    dupInactiveBtn!.click()
    await settle()
    expect(opened).toEqual([items[1]])
  })

  it('AT3: renders aligned coordinates, transition edges, orphan warning in Diagram layout mode, and emits patchWorkflowGraphAlignment on Align graph layout', async () => {
    const initial = unalignedGraphSnapshot()
    const expectedPatches = patchWorkflowGraphAlignment(initial)
    expect(expectedPatches.length).toBeGreaterThan(0)

    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <WorkflowHarness
        initial={initial}
        environment="JDV920"
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    const graphBtn = findButton(container, 'Diagram layout')
    expect(graphBtn).toBeDefined()
    graphBtn!.click()
    await settle()

    const workBand = container.querySelector<HTMLElement>('[data-editor-band="work"]')!
    // Aligned coordinates shown
    expect(workBand.textContent).toContain('(80, 80)')
    expect(workBand.textContent).toContain('(320, 80)')
    expect(workBand.textContent).toContain('(80, 220)')
    // Transition edge shown
    const edgesEl = workBand.querySelector<HTMLElement>('[data-workflow-graph-edges]')
    expect(edgesEl?.textContent).toContain('t-start')
    expect(edgesEl?.textContent).toContain('t-approve')
    // Orphan warning shown for t-orphan
    const orphanWarning = workBand.querySelector<HTMLElement>('[data-workflow-orphan-warning]')
    expect(orphanWarning).not.toBeNull()
    expect(orphanWarning!.textContent).toContain('t-orphan')

    // Clicking Align graph layout emits exact patchWorkflowGraphAlignment patches
    const alignBtn = findButton(workBand, 'Align graph layout')
    expect(alignBtn).toBeDefined()
    expect(alignBtn!.disabled).toBe(false)
    alignBtn!.click()
    await settle()

    expect(emitted.at(-1)!.patches).toEqual(expectedPatches)
    expect(patchWorkflowGraphAlignment(emitted.at(-1)!.next)).toEqual([])
    expect(readWorkflowEditorModel(emitted.at(-1)!.next).tasks.map((t) => t.position)).toEqual([
      { x: 80, y: 80 },
      { x: 320, y: 80 },
      { x: 80, y: 220 },
    ])
  })

  it('AT4: routes create, activate, and deactivate strictly through runStudioDurableIntent and shows confirmed or warning unconfirmed Banners', async () => {
    const compileSpy = vi.spyOn(gateway, 'compileStudioWorkflowActionIntent')
    const runSpy = vi.spyOn(gateway, 'runStudioDurableIntent')
    const writeClient = createOfflineStudioWriteClient('JDV920')
    const transportSpy = vi.spyOn(writeClient, 'dispatchWorkflowAction')
    const confirmedReceipts: gateway.StudioWorkflowActionReceipt[] = []

    // 1. Create a draft workflow and activate it
    const { container, settle } = mount(
      <WorkflowHarness
        initial={{ processName: 'K0801', version: '1', status: 'Draft', tasks: [] }}
        environment="JDV920"
        omwObjectName="WF_K0801"
        writeClient={writeClient}
        onWorkflowActionConfirmed={(r) => confirmedReceipts.push(r)}
      />,
    )

    findButton(container, 'Create workflow')!.click()
    await settle()
    expect(compileSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'create',
        processName: 'K0801',
        version: '1',
        environment: 'JDV920',
        omwObjectName: 'WF_K0801',
      }),
    )
    expect(runSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        intent: expect.objectContaining({ kind: 'studioWorkflowAction', action: 'create' }),
        transports: { studioWorkflow: writeClient },
      }),
    )
    const notices = container.querySelector<HTMLElement>('[data-editor-band="notices"]')!
    expect(notices.querySelector('[role="status"]')?.textContent).toContain('Workflow created')

    findButton(container, 'Activate workflow')!.click()
    await settle()
    expect(runSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        intent: expect.objectContaining({ kind: 'studioWorkflowAction', action: 'activate' }),
        transports: { studioWorkflow: writeClient },
      }),
    )
    expect(notices.querySelector('[role="status"]')?.textContent).toContain('Workflow activated')

    // 2. Deactivate workflow on an Active workflow
    const { container: actC, settle: actS } = mount(
      <WorkflowHarness
        initial={{ processName: 'K0801', version: '1', status: 'Active', tasks: [] }}
        environment="JDV920"
        omwObjectName="WF_K0801"
        writeClient={writeClient}
        onWorkflowActionConfirmed={(r) => confirmedReceipts.push(r)}
      />,
    )
    findButton(actC, 'Deactivate workflow')!.click()
    await actS()
    expect(runSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        intent: expect.objectContaining({ kind: 'studioWorkflowAction', action: 'deactivate' }),
        transports: { studioWorkflow: writeClient },
      }),
    )
    expect(actC.querySelector('[data-editor-band="notices"]')?.textContent).toContain(
      'Workflow deactivated',
    )
    expect(confirmedReceipts.map((r) => r.action)).toEqual(['create', 'activate', 'deactivate'])
    expect(transportSpy).toHaveBeenCalledTimes(3)

    // 3. OutcomeUnknownError displays warning unconfirmed Banner with Check JD Edwards before retrying
    const uncertainClient = createOfflineStudioWriteClient('JDV920')
    vi.spyOn(uncertainClient, 'dispatchWorkflowAction').mockRejectedValueOnce(
      new OutcomeUnknownError('Gateway timeout waiting for Studio'),
    )
    const { container: unkC, settle: unkS } = mount(
      <WorkflowHarness
        initial={{ processName: 'K0801_UNK', version: '1', status: 'Inactive', tasks: [] }}
        environment="JDV920"
        omwObjectName="WF_K0801_UNK"
        writeClient={uncertainClient}
      />,
    )
    findButton(unkC, 'Activate workflow')!.click()
    await unkS()
    const unkNotices = unkC.querySelector<HTMLElement>('[data-editor-band="notices"]')!
    expect(unkNotices.textContent).toContain('unconfirmed')
    expect(unkNotices.textContent).toContain('Check JD Edwards before retrying')
  })

  it('AT5: blocks workflow lifecycle actions in PY/PD, blank env, readOnly, or invalid transitions with zero runStudioDurableIntent calls and Band 1 explanation, and upholds §7 guardrails', async () => {
    const runSpy = vi.spyOn(gateway, 'runStudioDurableIntent')
    const dvClient = createOfflineStudioWriteClient('JDV920')

    const blockedAllCases: ReadonlyArray<{
      readonly label: string
      readonly env: string
      readonly readOnly: boolean
      readonly client: StudioWriteClient
      readonly expectedBand1: RegExp
    }> = [
      {
        label: 'PY environment',
        env: 'JPY920',
        readOnly: false,
        client: createOfflineStudioWriteClient('JPY920'),
        expectedBand1: /blocked in this environment/i,
      },
      {
        label: 'PD environment',
        env: 'JPD920',
        readOnly: false,
        client: createOfflineStudioWriteClient('JPD920'),
        expectedBand1: /blocked in this environment/i,
      },
      {
        label: 'blank environment',
        env: '',
        readOnly: false,
        client: dvClient,
        expectedBand1: /confirm a development or sandbox environment/i,
      },
      {
        label: 'readOnly session',
        env: 'JDV920',
        readOnly: true,
        client: dvClient,
        expectedBand1: /reserve this component|view this component/i,
      },
    ]

    for (const c of blockedAllCases) {
      const { container, settle } = mount(
        <WorkflowHarness
          initial={{ processName: 'K0801', version: '1', status: 'Draft', tasks: [] }}
          environment={c.env}
          readOnly={c.readOnly}
          writeClient={c.client}
        />,
      )
      const notices = container.querySelector<HTMLElement>('[data-editor-band="notices"]')
      expect(notices, c.label).not.toBeNull()
      expect(notices!.textContent, c.label).toMatch(c.expectedBand1)

      for (const actionLabel of ['Create workflow', 'Activate workflow', 'Deactivate workflow']) {
        const btn = findButton(container, actionLabel)
        expect(btn, `${c.label}: ${actionLabel}`).toBeDefined()
        expect(btn!.disabled, `${c.label}: ${actionLabel} disabled`).toBe(true)
        btn!.click()
      }
      await settle()
    }

    // Invalid transition: activating an already active workflow
    const { container: activeC, settle: activeS } = mount(
      <WorkflowHarness
        initial={{ processName: 'K0801', version: '1', status: 'Active', tasks: [] }}
        environment="JDV920"
        readOnly={false}
        writeClient={dvClient}
      />,
    )
    const activateBtn = findButton(activeC, 'Activate workflow')!
    expect(activateBtn.disabled).toBe(true)
    activateBtn.click()
    await activeS()
    const activeNotices = activeC.querySelector<HTMLElement>('[data-editor-band="notices"]')
    expect(activeNotices?.textContent).toContain('already active')

    // Dirty draft refuses workflow actions and read-only status field is disabled
    const { container: dirtyC, settle: dirtyS } = mount(
      <WorkflowEditor
        rawSnapshot={{ processName: 'DRAFT_OTHER', version: '9', status: 'Inactive', tasks: [] }}
        serverSnapshot={{ processName: 'K0801', version: '1', status: 'Draft', tasks: [] }}
        sourceFingerprint="fp-saved-1"
        hasUnsavedChanges={true}
        environment="JDV920"
        readOnly={false}
        writeClient={dvClient}
        onPatchWire={vi.fn()}
      />,
    )
    expect(dirtyC.querySelector<HTMLInputElement>('#wf-status')?.disabled).toBe(true)
    for (const actionLabel of ['Create workflow', 'Activate workflow', 'Deactivate workflow']) {
      const btn = findButton(dirtyC, actionLabel)!
      expect(btn.disabled).toBe(true)
      btn.click()
    }
    await dirtyS()
    expect(dirtyC.querySelector('[data-editor-band="notices"]')?.textContent).toContain(
      'Save or discard',
    )

    expect(runSpy).not.toHaveBeenCalled()

    // §7 guardrails & WRITING_STYLE.md & R10.1 static checks on workflow-editor.tsx
    const srcPath = resolve(import.meta.dirname, 'workflow-editor.tsx')
    const source = readFileSync(srcPath, 'utf8')
    const lines = source.split('\n')
    expect(lines.length).toBeLessThanOrEqual(340)
    expect(source).not.toMatch(/\.dispatchWorkflowAction\s*\(/)
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(source).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    expect(source).not.toMatch(/fontSize\s*:\s*['"][\d.]+(?:px|rem)['"]/)
    expect(source).not.toMatch(/text-transform|textTransform/)
    expect(source).not.toMatch(/\b(?:Section|card)\b/)
    expect(source).not.toMatch(/<(?:select|input|button|dialog)\b/)
    expect(source).not.toMatch(/(['"`])(?:(?!\1)[^\\\n])*\.\.\.(?:(?!\1)[^\\\n])*\1/)
    expect(lines.every((line) => (line.match(/`/g)?.length ?? 0) % 2 === 0)).toBe(true)
    expect(activeC.textContent ?? '').not.toMatch(
      /\b(?:UDO|OMW|SREQ|XREF|WLST|BSFN|UBE|BLOB|QBE)\b/,
    )
  })
})
