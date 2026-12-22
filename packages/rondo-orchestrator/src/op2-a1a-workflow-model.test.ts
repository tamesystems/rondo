import { describe, expect, it } from 'vite-plus/test'

import {
  applyWirePatches,
  diffWireTrees,
  formatWirePath,
  getFamilySchema,
  isWirePathEditable,
  schemaFieldPath,
} from './graph-ir.ts'
import {
  alignWorkflowGraph,
  evaluateWorkflowLifecycleGuard,
  normalizeWorkflowStatus,
  partitionWorkflowTree,
  patchWorkflowField,
  patchWorkflowGraphAlignment,
  patchWorkflowTask,
  readWorkflowEditorModel,
  WORKFLOW_TASK_VARIANTS,
  type WorkflowCatalogEntry,
} from './workflow-editor-model.ts'

function nativeWorkflowFixture(): Record<string, unknown> {
  return {
    name: 'WF_CreditApproval',
    processName: 'K03BCRED',
    version: '1',
    action: 'START',
    status: 'Active',
    productCode: '03B',
    auditMetadata: { createdBy: 'JDE', revision: 4 },
  }
}

function aliasedWorkflowFixture(): Record<string, unknown> {
  return {
    name: 'WF_OrderHold',
    workflowName: 'K42HOLD',
    version: '2',
    action: 'REVIEW',
    status: 'Inactive',
    customHeader: { owner: 'FINANCE' },
  }
}

function mixedTasksFixture(arrayKey: 'tasks' | 'workflowTasks'): Record<string, unknown> {
  return {
    name: 'WF_MixedTasks',
    processName: 'K43APPR',
    version: '1',
    status: 'Draft',
    vendorEnvelope: { tag: 'preserve-me', flags: [1, 2, 3] },
    [arrayKey]: [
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
        message: 'Review purchase order amount',
        escalationMinutes: 60,
        transitions: ['t-esc', 't-info'],
      },
      {
        id: 't-esc',
        name: 'Escalate Late Approval',
        type: 'escalation',
        recipient: 'DIRECTOR',
        timeoutMinutes: 120,
        message: 'Approval is overdue',
        transitions: ['t-orch'],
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
        transitions: ['t-custom'],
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

function verifyTasksRoundTrip(arrayKey: 'tasks' | 'workflowTasks') {
  const otherKey = arrayKey === 'tasks' ? 'workflowTasks' : 'tasks'
  const raw = mixedTasksFixture(arrayKey)
  const view = readWorkflowEditorModel(raw)

  expect(view.tasksKey).toBe(arrayKey)
  expect(view.tasksPath).toEqual([arrayKey])
  expect(view.tasks.map((t) => t.variant)).toEqual([
    'action',
    'approval',
    'escalation',
    'information',
    'orchestration',
    'batch',
    'rule',
    'unknown',
  ])

  expect(view.tasks[0]?.properties).toEqual({
    variant: 'action',
    application: 'P4310',
    formName: 'W4310A',
    version: 'ZJDE0001',
    recipient: 'BUYER',
  })
  expect(view.tasks[1]?.properties).toEqual({
    variant: 'approval',
    recipient: 'MGR_GROUP',
    message: 'Review purchase order amount',
    escalationMinutes: 60,
  })
  expect(view.tasks[2]?.properties).toEqual({
    variant: 'escalation',
    recipient: 'DIRECTOR',
    timeoutMinutes: 120,
    message: 'Approval is overdue',
  })
  expect(view.tasks[3]?.properties).toEqual({
    variant: 'information',
    recipient: 'REQUESTER',
    subject: 'Order submitted',
    message: 'Your order is in review',
  })
  expect(view.tasks[4]?.properties).toEqual({
    variant: 'orchestration',
    orchestrationName: 'ORCH_ReleasePO',
    version: '1',
  })
  expect(view.tasks[5]?.properties).toEqual({
    variant: 'batch',
    reportName: 'R43500',
    reportVersion: 'XJDE0001',
    jobQueue: 'QBATCH',
  })
  expect(view.tasks[6]?.properties).toEqual({
    variant: 'rule',
    ruleName: 'RULE_HighValue',
    expression: 'amount > 5000',
  })
  expect(view.tasks[7]?.properties).toEqual({
    variant: 'unknown',
    rawType: 'customSignalGate',
    raw: (raw[arrayKey] as readonly Record<string, unknown>[])[7],
  })

  // Insert a new task and verify native array key + sibling preservation
  const insertPatches = patchWorkflowTask(raw, {
    op: 'insert',
    index: 1,
    task: { id: 't-inserted', name: 'Inserted Info', type: 'information', recipient: 'AUDIT' },
  })
  expect(insertPatches[0]?.path).toEqual([arrayKey])
  let cur = applyWirePatches(raw, insertPatches)
  expect(Object.hasOwn(cur, otherKey)).toBe(false)
  expect(readWorkflowEditorModel(cur).tasks[1]?.id).toBe('t-inserted')

  // Update a task surgically: preserves unknown sibling keys and no-ops when unchanged
  expect(
    patchWorkflowTask(cur, { op: 'update', index: 0, changes: { name: 'Open Order' } }),
  ).toEqual([])
  const updatePatches = patchWorkflowTask(cur, {
    op: 'update',
    index: 0,
    changes: { name: 'Open Purchase Order', application: 'P4310E' },
  })
  cur = applyWirePatches(cur, updatePatches)
  const updatedFirst = (cur[arrayKey] as readonly Record<string, unknown>[])[0]!
  expect(updatedFirst['name']).toBe('Open Purchase Order')
  expect(updatedFirst['application']).toBe('P4310E')
  expect(updatedFirst['customTag']).toBe('keep-act')

  // Move unknown variant task to index 2 and verify it stays verbatim
  const unknownIdx = readWorkflowEditorModel(cur).tasks.findIndex((t) => t.id === 't-custom')
  const movePatches = patchWorkflowTask(cur, {
    op: 'move',
    fromIndex: unknownIdx,
    toIndex: 2,
  })
  cur = applyWirePatches(cur, movePatches)
  const movedUnknown = (cur[arrayKey] as readonly Record<string, unknown>[])[2]!
  expect(movedUnknown).toEqual({
    id: 't-custom',
    name: 'External Wait Gate',
    taskType: 'customSignalGate',
    signalChannel: 'ERP_SYNC',
    retryPolicy: { attempts: 3, backoffMs: 500 },
    transitions: [],
  })

  // Updating name on unknown variant preserves taskType and custom properties verbatim
  cur = applyWirePatches(
    cur,
    patchWorkflowTask(cur, {
      op: 'update',
      index: 2,
      changes: { name: 'External Wait Gate v2' },
    }),
  )
  const editedUnknown = (cur[arrayKey] as readonly Record<string, unknown>[])[2]!
  expect(editedUnknown['taskType']).toBe('customSignalGate')
  expect(editedUnknown['signalChannel']).toBe('ERP_SYNC')
  expect(editedUnknown['retryPolicy']).toEqual({ attempts: 3, backoffMs: 500 })

  // Delete inserted task and verify sibling root keys and native array key survive
  cur = applyWirePatches(cur, patchWorkflowTask(cur, { op: 'delete', index: 1 }))
  expect(readWorkflowEditorModel(cur).tasks.some((t) => t.id === 't-inserted')).toBe(false)
  expect(Object.hasOwn(cur, otherKey)).toBe(false)
  expect(cur['vendorEnvelope']).toEqual({ tag: 'preserve-me', flags: [1, 2, 3] })
}

describe('op2-a1a pure FamilySchema-resolved Workflow Editor model', () => {
  it('AT1: resolves processName and aliased workflowName via FamilySchema with zero shadow writes and [] on no-op edits', () => {
    const schema = getFamilySchema('workflow')
    const native = nativeWorkflowFixture()
    const aliased = aliasedWorkflowFixture()

    const procSpec = schema.fields.find((f) => f.id === 'processName')!
    expect(schemaFieldPath(procSpec, native)).toEqual(['processName'])
    expect(schemaFieldPath(procSpec, aliased)).toEqual(['workflowName'])

    // Native processName read and no-op checks
    const nativeView = readWorkflowEditorModel(native)
    expect(nativeView.processName).toBe('K03BCRED')
    expect(nativeView.processNamePath).toEqual(['processName'])
    expect(nativeView.isAliasedProcessName).toBe(false)
    expect(nativeView.version).toBe('1')
    expect(nativeView.versionPath).toEqual(['version'])
    expect(nativeView.action).toBe('START')
    expect(nativeView.actionPath).toEqual(['action'])
    expect(nativeView.status).toBe('Active')
    expect(nativeView.statusPath).toEqual(['status'])
    expect(nativeView.normalizedStatus).toBe('active')
    expect(nativeView.editableFlags).toEqual({
      processName: isWirePathEditable('workflow', formatWirePath(nativeView.processNamePath)),
      version: isWirePathEditable('workflow', formatWirePath(nativeView.versionPath)),
      action: isWirePathEditable('workflow', formatWirePath(nativeView.actionPath)),
      status: isWirePathEditable('workflow', formatWirePath(nativeView.statusPath)),
    })

    expect(patchWorkflowField(native, 'processName', 'K03BCRED')).toEqual([])
    expect(patchWorkflowField(native, 'version', '1')).toEqual([])
    expect(patchWorkflowField(native, 'action', 'START')).toEqual([])
    expect(patchWorkflowField(native, 'status', 'Active')).toEqual([])
    expect(diffWireTrees(native, applyWirePatches(native, []))).toEqual([])

    // Patching native preserves processName and never shadows workflowName
    const pNativeProc = patchWorkflowField(native, 'processName', 'K03BNEW')
    expect(pNativeProc).toEqual([{ op: 'set', path: ['processName'], value: 'K03BNEW' }])
    let nCur = applyWirePatches(native, pNativeProc)
    nCur = applyWirePatches(nCur, patchWorkflowField(nCur, 'version', '2'))
    nCur = applyWirePatches(nCur, patchWorkflowField(nCur, 'action', 'UPDATE'))
    // status is read-only in FamilySchema: patching status emits [] and preserves saved status
    expect(patchWorkflowField(nCur, 'status', 'Inactive')).toEqual([])
    expect(nCur['processName']).toBe('K03BNEW')
    expect(Object.hasOwn(nCur, 'workflowName')).toBe(false)
    expect(nCur['version']).toBe('2')
    expect(nCur['action']).toBe('UPDATE')
    expect(nCur['status']).toBe('Active')
    expect(nCur['auditMetadata']).toEqual({ createdBy: 'JDE', revision: 4 })

    // Aliased workflowName read and patch preserves workflowName with zero shadow processName
    const aliasedView = readWorkflowEditorModel(aliased)
    expect(aliasedView.processName).toBe('K42HOLD')
    expect(aliasedView.processNamePath).toEqual(['workflowName'])
    expect(aliasedView.isAliasedProcessName).toBe(true)
    expect(aliasedView.normalizedStatus).toBe('inactive')

    expect(patchWorkflowField(aliased, 'processName', 'K42HOLD')).toEqual([])
    const pAliasProc = patchWorkflowField(aliased, 'processName', 'K42HOLD_V2')
    expect(pAliasProc).toEqual([{ op: 'set', path: ['workflowName'], value: 'K42HOLD_V2' }])
    const aCur = applyWirePatches(aliased, pAliasProc)
    expect(aCur['workflowName']).toBe('K42HOLD_V2')
    expect(Object.hasOwn(aCur, 'processName')).toBe(false)
    expect(aCur['customHeader']).toEqual({ owner: 'FINANCE' })

    // Numeric version wire value reads as string and no-ops when patched with same text
    const numVer: Record<string, unknown> = { processName: 'K01', version: 1 }
    expect(readWorkflowEditorModel(numVer).version).toBe('1')
    expect(patchWorkflowField(numVer, 'version', '1')).toEqual([])

    // Clearing fields and empty snapshot defaults
    expect(patchWorkflowField({}, 'processName', '')).toEqual([])
    expect(
      evaluateWorkflowLifecycleGuard({
        action: 'activate',
        environment: 'JDV920',
        readOnly: false,
        processName: 'K03BCRED',
        version: '1',
        status: 'Draft',
        hasUnsavedChanges: true,
      }),
    ).toMatchObject({ allowed: false, reason: expect.stringMatching(/Save or discard/i) })
    expect(patchWorkflowField({}, 'processName', undefined)).toEqual([])
    const cleared = applyWirePatches(aliased, patchWorkflowField(aliased, 'action', undefined))
    expect(Object.hasOwn(cleared, 'action')).toBe(false)
    const emptyCreated = applyWirePatches({}, patchWorkflowField({}, 'processName', 'K99NEW'))
    expect(emptyCreated).toEqual({ processName: 'K99NEW' })
  })

  it('AT2: partitions active, inactive, and draft workflows while preserving distinct omwObjectName identities for duplicate names', () => {
    const items: readonly WorkflowCatalogEntry[] = [
      {
        componentId: 'workflow',
        omwObjectName: 'WF_1001',
        name: 'Credit Approval',
        status: 'Active',
        lifecycle: 'shared',
        version: '1',
      },
      {
        componentId: 'workflow',
        omwObjectName: 'WF_1002',
        name: 'Credit Approval',
        status: 'Active',
        lifecycle: 'shared',
        version: '2',
      },
      {
        componentId: 'workflow',
        omwObjectName: 'WF_1003',
        name: 'Credit Approval',
        status: 'Inactive',
        lifecycle: 'inactive',
        version: '3',
      },
      {
        componentId: 'workflow',
        omwObjectName: 'WF_2001',
        name: 'PO Escalation',
        status: 'Draft',
        lifecycle: 'draft',
        version: '1',
      },
      {
        componentId: 'workflow',
        omwObjectName: 'WF_2002',
        name: 'Vendor Onboarding',
        lifecycle: 'shared',
      },
      {
        componentId: 'workflow',
        omwObjectName: 'WF_2003',
        name: 'Expense Audit',
        lifecycle: 'personal',
      },
      {
        componentId: 'report',
        omwObjectName: 'R43500',
        name: 'Non Workflow Report',
        lifecycle: 'shared',
      },
    ]

    const partition = partitionWorkflowTree(items)
    expect(partition.total).toBe(6)
    expect(partition.active.map((e) => e.omwObjectName)).toEqual(['WF_1001', 'WF_1002', 'WF_2002'])
    expect(partition.inactive.map((e) => e.omwObjectName)).toEqual([
      'WF_1003',
      'WF_2003',
      'WF_2001',
    ])

    // Every duplicate-named entry keeps its distinct omwObjectName and flags duplicate name
    const dupCredit = [...partition.active, ...partition.inactive].filter(
      (e) => e.name === 'Credit Approval',
    )
    expect(dupCredit.map((e) => e.omwObjectName)).toEqual(['WF_1001', 'WF_1002', 'WF_1003'])
    expect(dupCredit.every((e) => e.hasDuplicateName)).toBe(true)

    // Unique names are not flagged as duplicates
    const poEntry = partition.inactive.find((e) => e.omwObjectName === 'WF_2001')
    expect(poEntry?.state).toBe('draft')
    expect(poEntry?.branch).toBe('inactive')
    expect(poEntry?.hasDuplicateName).toBe(false)

    // Explicit inactive status overrides shared lifecycle (fail-closed)
    expect(normalizeWorkflowStatus('Inactive', 'shared')).toBe('inactive')
    expect(normalizeWorkflowStatus('Draft', 'shared')).toBe('draft')
    expect(normalizeWorkflowStatus('UnrecognizedStatus', 'shared')).toBe('unknown')
  })

  it('AT3: reads all 7 task variants plus unknown open-domain variant and patches tasks[] and workflowTasks[] losslessly', () => {
    expect(WORKFLOW_TASK_VARIANTS).toEqual([
      'action',
      'approval',
      'escalation',
      'information',
      'orchestration',
      'batch',
      'rule',
    ])

    for (const arrayKey of ['tasks', 'workflowTasks'] as const) {
      verifyTasksRoundTrip(arrayKey)
    }

    // Non-array opaque tasks container never clobbers or fabricates workflowTasks
    const opaque: Record<string, unknown> = { processName: 'K01', tasks: { start: {} } }
    expect(readWorkflowEditorModel(opaque).tasks).toEqual([])
    expect(patchWorkflowTask(opaque, { op: 'insert', task: { id: 't1', type: 'action' } })).toEqual(
      [],
    )

    // Opaque non-object slots and taskType spelling preserved across task operations
    const withSlots: Record<string, unknown> = {
      processName: 'K02',
      tasks: [null, { id: 's1', taskType: 'approval', name: 'Approve' }, 'opaque-slot'],
    }
    const updType = patchWorkflowTask(withSlots, {
      op: 'update',
      index: 0,
      changes: { type: 'escalation' },
    })
    expect(updType).toEqual([{ op: 'set', path: ['tasks', 1, 'taskType'], value: 'escalation' }])
    const appliedSlots = applyWirePatches(withSlots, updType)
    const slotArr = appliedSlots['tasks'] as readonly unknown[]
    expect(slotArr[0]).toBeNull()
    expect(slotArr[2]).toBe('opaque-slot')
    expect(Object.hasOwn(slotArr[1] as Record<string, unknown>, 'type')).toBe(false)
  })

  it('AT4: aligns unaligned workflow tasks deterministically with edges and orphan IDs, and re-running returns []', () => {
    const raw: Record<string, unknown> = {
      processName: 'K42ALIGN',
      version: '1',
      status: 'Draft',
      workflowTasks: [
        {
          id: 'start',
          name: 'Start Action',
          type: 'action',
          position: { x: 999, y: 777, pinned: true },
          transitions: ['branch-a', 'branch-b'],
        },
        {
          id: 'branch-a',
          name: 'Approve',
          type: 'approval',
          x: -40,
          y: 512,
          transitions: ['finish'],
        },
        {
          id: 'branch-b',
          name: 'Notify',
          type: 'information',
          transitions: ['finish'],
        },
        {
          id: 'finish',
          name: 'Run UBE',
          type: 'batch',
          position: { x: 12, y: 19 },
          transitions: [],
        },
        {
          id: 'orphan-1',
          name: 'Unlinked Escalation',
          type: 'escalation',
          position: { x: 420, y: 310 },
          transitions: [],
        },
      ],
    }

    const alignedA = alignWorkflowGraph(raw)
    const alignedB = alignWorkflowGraph(raw)
    expect(alignedA).toEqual(alignedB)

    expect(alignedA.edges).toEqual([
      { from: 'start', to: 'branch-a' },
      { from: 'start', to: 'branch-b' },
      { from: 'branch-a', to: 'finish' },
      { from: 'branch-b', to: 'finish' },
    ])
    expect(alignedA.orphanIds).toEqual(['orphan-1'])

    const byId = new Map(alignedA.nodes.map((n) => [n.id, n]))
    // Connected graph flows left-to-right by rank with non-overlapping branch rows
    expect(byId.get('start')?.rank).toBe(0)
    expect(byId.get('branch-a')?.rank).toBe(1)
    expect(byId.get('branch-b')?.rank).toBe(1)
    expect(byId.get('finish')?.rank).toBe(2)
    expect(byId.get('branch-a')!.x).toBe(byId.get('branch-b')!.x)
    expect(byId.get('branch-a')!.y).not.toBe(byId.get('branch-b')!.y)
    expect(byId.get('start')!.x).toBeLessThan(byId.get('branch-a')!.x)
    expect(byId.get('branch-a')!.x).toBeLessThan(byId.get('finish')!.x)

    // Orphan placed cleanly below connected rows
    expect(byId.get('orphan-1')?.isOrphan).toBe(true)
    expect(byId.get('orphan-1')!.y).toBeGreaterThan(byId.get('branch-b')!.y)

    // Minimal alignment patches apply cleanly and preserve coordinate shapes + unknown keys
    const patches = patchWorkflowGraphAlignment(raw)
    expect(patches.length).toBeGreaterThan(0)
    const alignedSnapshot = applyWirePatches(raw, patches)
    expect(Object.hasOwn(alignedSnapshot, 'tasks')).toBe(false)

    const tasks = alignedSnapshot['workflowTasks'] as readonly Record<string, unknown>[]
    // Nested position preserves sibling `pinned: true`
    expect(tasks[0]?.['position']).toEqual({
      x: byId.get('start')!.x,
      y: byId.get('start')!.y,
      pinned: true,
    })
    // Flat x/y preserves flat spelling without adding shadow position object
    expect(tasks[1]?.['x']).toBe(byId.get('branch-a')!.x)
    expect(tasks[1]?.['y']).toBe(byId.get('branch-a')!.y)
    expect(Object.hasOwn(tasks[1] ?? {}, 'position')).toBe(false)
    // Task with no initial coords receives position
    expect(tasks[2]?.['position']).toEqual({
      x: byId.get('branch-b')!.x,
      y: byId.get('branch-b')!.y,
    })

    // Idempotent: re-running patchWorkflowGraphAlignment on the aligned snapshot returns []
    expect(patchWorkflowGraphAlignment(alignedSnapshot)).toEqual([])

    // Also accepts WorkflowTaskView[] directly and terminates deterministically on cycles
    expect(alignWorkflowGraph(readWorkflowEditorModel(raw).tasks)).toEqual(alignedA)
    const cyclic: Record<string, unknown> = {
      processName: 'K42CYC',
      tasks: [
        { id: 'c1', type: 'rule', transitions: ['c2'] },
        { id: 'c2', type: 'action', transitions: ['c1'] },
      ],
    }
    const cycAligned = alignWorkflowGraph(cyclic)
    expect(cycAligned.orphanIds).toEqual([])
    expect(cycAligned.edges).toEqual([
      { from: 'c1', to: 'c2' },
      { from: 'c2', to: 'c1' },
    ])
    const cycPatched = applyWirePatches(cyclic, patchWorkflowGraphAlignment(cyclic))
    expect(patchWorkflowGraphAlignment(cycPatched)).toEqual([])
  })

  it('AT5: fails closed in PY/PD or blank environments, missing fields, readOnly, and invalid state transitions with single-line reasons', () => {
    const validBase = {
      environment: 'JDV920',
      readOnly: false,
      processName: 'K03BCRED',
      version: '1',
      status: 'Inactive',
    } as const

    // 1. Blocked in PY/PD and blank environments for all three actions
    for (const action of ['create', 'activate', 'deactivate'] as const) {
      for (const env of ['', '   ', 'JPY920', 'JPD920', 'PY920', 'PD920']) {
        const res = evaluateWorkflowLifecycleGuard({
          ...validBase,
          action,
          environment: env,
          status: action === 'deactivate' ? 'Active' : 'Inactive',
        })
        expect(res.allowed, `${action} in "${env}"`).toBe(false)
        expect(res.reason).toBeTruthy()
        expect(res.reason).not.toContain('\n')
      }
    }

    // 2. Missing processName or version fails closed
    const missingProc = evaluateWorkflowLifecycleGuard({
      ...validBase,
      action: 'create',
      processName: '   ',
    })
    expect(missingProc.allowed).toBe(false)
    expect(missingProc.reason).toBe('Enter a workflow process name before continuing.')

    const missingVer = evaluateWorkflowLifecycleGuard({
      ...validBase,
      action: 'activate',
      version: '',
    })
    expect(missingVer.allowed).toBe(false)
    expect(missingVer.reason).toBe('Enter a workflow version before continuing.')

    // 3. readOnly: true fails closed
    const ro = evaluateWorkflowLifecycleGuard({
      ...validBase,
      action: 'create',
      readOnly: true,
    })
    expect(ro.allowed).toBe(false)
    expect(ro.reason).toBe(
      'This workflow is read-only. Switch to an editable session before making changes.',
    )

    // 4. Invalid state transitions fail closed
    const doubleActivate = evaluateWorkflowLifecycleGuard({
      ...validBase,
      action: 'activate',
      status: 'Active',
    })
    expect(doubleActivate.allowed).toBe(false)
    expect(doubleActivate.reason).toBe(
      'This workflow is already active. Deactivate it before activating again.',
    )

    const deactivateInactive = evaluateWorkflowLifecycleGuard({
      ...validBase,
      action: 'deactivate',
      status: 'Inactive',
    })
    expect(deactivateInactive.allowed).toBe(false)
    expect(deactivateInactive.reason).toBe(
      'This workflow is already inactive. Activate it before deactivating.',
    )

    const deactivateDraft = evaluateWorkflowLifecycleGuard({
      ...validBase,
      action: 'deactivate',
      status: 'Draft',
    })
    expect(deactivateDraft.allowed).toBe(false)
    expect(deactivateDraft.reason).toBe(
      'This workflow is already inactive. Activate it before deactivating.',
    )

    const activateUnknown = evaluateWorkflowLifecycleGuard({
      ...validBase,
      action: 'activate',
      status: undefined,
    })
    expect(activateUnknown.allowed).toBe(false)
    expect(activateUnknown.reason).toBe(
      'Check the workflow status in JD Edwards before activating it.',
    )

    const deactivateUnknown = evaluateWorkflowLifecycleGuard({
      ...validBase,
      action: 'deactivate',
      status: 'UnrecognizedWireState',
    })
    expect(deactivateUnknown.allowed).toBe(false)
    expect(deactivateUnknown.reason).toBe(
      'Check the workflow status in JD Edwards before deactivating it.',
    )

    // Blank environment fails closed even with admin override policy
    const blankOverride = evaluateWorkflowLifecycleGuard({
      ...validBase,
      action: 'create',
      environment: '  ',
      policy: { allowNonDevEnvironments: true },
    })
    expect(blankOverride.allowed).toBe(false)

    // Explicit admin override permits confirmed non-DV environment
    expect(
      evaluateWorkflowLifecycleGuard({
        ...validBase,
        action: 'activate',
        environment: 'JPD920',
        status: 'Inactive',
        policy: { allowNonDevEnvironments: true },
      }),
    ).toEqual({ allowed: true, action: 'activate', normalizedStatus: 'inactive' })

    // 5. Valid DV/Sandbox actions pass
    expect(
      evaluateWorkflowLifecycleGuard({ ...validBase, action: 'create', environment: 'DV920' }),
    ).toEqual({ allowed: true, action: 'create', normalizedStatus: 'inactive' })

    expect(
      evaluateWorkflowLifecycleGuard({
        ...validBase,
        action: 'activate',
        environment: 'SANDBOX',
        status: 'Draft',
      }),
    ).toEqual({ allowed: true, action: 'activate', normalizedStatus: 'draft' })

    expect(
      evaluateWorkflowLifecycleGuard({
        ...validBase,
        action: 'deactivate',
        environment: 'JDV920',
        status: 'Active',
      }),
    ).toEqual({ allowed: true, action: 'deactivate', normalizedStatus: 'active' })
  })
})
