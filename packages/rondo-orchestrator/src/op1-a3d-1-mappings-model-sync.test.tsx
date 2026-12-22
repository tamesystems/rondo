// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  ORCHESTRATION_SYSTEM_VALUES,
  createOfflineStudioClient,
  createOfflineStudioWriteClient,
  parseOrchestrationMetadata,
  type OrchestrationDocument,
  type OrchestrationStepNode,
  type StepTransformation,
  type StudioReadClient,
} from './index.ts'
import type { StudioAvailableOutputInfo, StudioStepInputInfo } from './studio-client.ts'
import type { InspectorProps } from './OrchestratorPanels.tsx'
import { OrchestratorStudio } from './OrchestratorStudio.tsx'
import {
  AVAILABLE_VALUE_GROUPS,
  collectStepAvailableValues,
  computeMatchingNameMappings,
  computeUnmappedInputsToAdd,
  mergeStepMappingRows,
  stepLiveSyncKey,
  type StepLiveSyncState,
} from './step-mappings-model.ts'

const inspectorCapture = vi.hoisted(() => ({
  lastProps: undefined as InspectorProps | undefined,
  syncHistory: [] as (StepLiveSyncState | undefined)[],
}))

vi.mock('./OrchestratorPanels.tsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./OrchestratorPanels.tsx')>()
  return {
    ...actual,
    renderInspector: (props: InspectorProps) => {
      inspectorCapture.lastProps = props
      inspectorCapture.syncHistory.push(props.stepLiveSync)
      return actual.renderInspector(props)
    },
  }
})

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

interface Deferred<T> {
  readonly promise: Promise<T>
  readonly resolve: (value: T) => void
  readonly reject: (reason: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

let root: ReturnType<typeof createRoot> | undefined

beforeEach(() => {
  inspectorCapture.lastProps = undefined
  inspectorCapture.syncHistory = []
})

afterEach(() => {
  root?.dispose()
  root = undefined
  document.body.replaceChildren()
  localStorage.clear()
})

function buildBranchingDoc(): OrchestrationDocument {
  return parseOrchestrationMetadata(
    {
      name: 'ORCH_MappingsFixture',
      description: 'Branching fixture for OP1-A3d-1',
      productCode: '41',
      inputTypes: [
        { name: 'OrderNumber', type: 'Numeric', required: true, defaultValue: '4471' },
        { name: 'BranchPlant', type: 'String', required: true, defaultValue: 'M30' },
        {
          name: 'OrderLines',
          type: 'Array',
          array: [
            { name: 'LineNumber', type: 'Numeric' },
            { name: 'ItemCode', type: 'String' },
          ],
        },
      ],
      variableTypes: [
        { name: 'ApprovalNote', type: 'String', defaultValue: 'Auto' },
        { name: 'TotalQty', type: 'Numeric' },
      ],
      orchestrationSteps: [
        {
          id: 'step_prior',
          name: 'Check lot',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_F41021_Availability',
          outputMappings: {
            outputMappings: [{ id: 'LotStatus', name: 'LotStatus', type: 'String' }],
          },
        },
        {
          id: 'step_async_fire',
          name: 'Audit ping',
          type: 'ServiceRequest',
          subType: 'CONNECTOR',
          omwObjectName: 'SREQ_Audit',
          fireAndForget: true,
          outputMappings: {
            outputMappings: [{ id: 'AuditAck', name: 'AuditAck', type: 'String' }],
          },
        },
        {
          id: 'step_rule',
          name: 'Enough quantity?',
          type: 'Rule',
          omwObjectName: 'RULE_LotActiveAndAvailable',
          outputMappings: {
            ruleOutputMapping: { id: 'RuleResult', name: 'RuleResult', type: 'Boolean' },
          },
          trueActions: [
            {
              id: 'step_true_prep',
              name: 'Prepare transfer',
              type: 'ServiceRequest',
              subType: 'DATA_REQUEST',
              omwObjectName: 'SREQ_Prep',
              outputMappings: {
                outputMappings: [{ id: 'PrepBatch', name: 'PrepBatch', type: 'String' }],
              },
            },
            {
              id: 'step_true_target',
              name: 'Post transfer',
              type: 'ServiceRequest',
              subType: 'FORM_REQUEST',
              omwObjectName: 'SREQ_P4113_Transfer',
              iterateOver: 'OrderLines',
              transformations: [],
            },
          ],
          falseActions: [
            {
              id: 'step_false_hold',
              name: 'Create hold',
              type: 'ServiceRequest',
              subType: 'FORM_REQUEST',
              omwObjectName: 'SREQ_Hold',
              outputMappings: {
                outputMappings: [{ id: 'HoldCode', name: 'HoldCode', type: 'String' }],
              },
            },
          ],
        },
        {
          id: 'step_later',
          name: 'Send confirmation',
          type: 'Notification',
          omwObjectName: 'NTF_Confirm',
          outputMappings: {
            outputMappings: [{ id: 'ConfirmId', name: 'ConfirmId', type: 'String' }],
          },
        },
      ],
    },
    { omwObjectName: 'ORCH_MappingsFixture' },
  )
}

function findStep(doc: OrchestrationDocument, id: string): OrchestrationStepNode {
  const stack = [...doc.steps]
  while (stack.length > 0) {
    const cur = stack.shift()!
    if (cur.id === id) {
      return cur
    }
    stack.push(...cur.trueActions, ...cur.falseActions)
  }
  throw new Error(`Step ${id} not found`)
}

async function mountStudioForSync(client: StudioReadClient) {
  Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  root.render(
    <OrchestratorStudio
      studioClient={client}
      studioWriteClient={createOfflineStudioWriteClient()}
    />,
  )
  root.flush()
  const settle = async (ms = 25) => {
    await new Promise((r) => setTimeout(r, ms))
    root?.flush()
  }
  await settle()
  return {
    container,
    settle,
    async selectStep(stepId: string) {
      const card = container.querySelector<HTMLElement>(`[data-step-id="${stepId}"]`)
      expect(card, `step card ${stepId}`).not.toBeNull()
      card!.click()
      await settle()
    },
  }
}

function createDeferredLiveClient() {
  const base = createOfflineStudioClient()
  const inputCalls: Array<{
    readonly objectId: string
    readonly deferred: Deferred<readonly StudioStepInputInfo[]>
  }> = []
  const outputCalls: Array<{
    readonly deferred: Deferred<readonly StudioAvailableOutputInfo[]>
  }> = []
  const client: StudioReadClient = {
    ...base,
    mode: 'live',
    environment: 'JDV920',
    async getSingleUdo(udoType, id) {
      const single = await base.getSingleUdo(udoType, id)
      return id === 'ORCH_260101001' ? { ...single, lifecycle: 'reserved' } : single
    },
    getStepInputs(req) {
      // The canvas badge prefetch asks by name only; these calls count the inspector's sync.
      if (req.stepType === undefined) {
        return Promise.resolve([])
      }
      const deferred = createDeferred<readonly StudioStepInputInfo[]>()
      inputCalls.push({ objectId: req.omwObjectName, deferred })
      return deferred.promise
    },
    getAvailableOutputs() {
      const deferred = createDeferred<readonly StudioAvailableOutputInfo[]>()
      outputCalls.push({ deferred })
      return deferred.promise
    },
  }
  return { client, inputCalls, outputCalls }
}

async function verifyOfflineSampleSync() {
  root?.dispose()
  document.body.replaceChildren()
  const offlineUi = await mountStudioForSync(createOfflineStudioClient())
  await offlineUi.selectStep('step_lookup_lot')

  const offlineSync = inspectorCapture.lastProps?.stepLiveSync
  expect(offlineSync).toMatchObject({
    status: 'sample',
    key: {
      objectId: 'SREQ_F41021_Availability',
      stepId: 'step_lookup_lot',
      documentRevision: 0,
    },
  })
  expect(offlineSync?.stepInputs.length).toBeGreaterThan(0)
  expect(offlineSync?.availableOutputs.length).toBeGreaterThan(0)
}

function getCapturedSync(): StepLiveSyncState {
  const sync = inspectorCapture.lastProps?.stepLiveSync
  expect(sync).toBeDefined()
  return sync!
}

describe('OP1-A3d-1: Step Mappings pure model & live sync', () => {
  it('AT1: collectStepAvailableValues groups usable values in exact §1.6 order and annotates opposite-branch and later-step whereUsable reasons', () => {
    const doc = buildBranchingDoc()
    const trueTarget = findStep(doc, 'step_true_target')
    const falseTarget = findStep(doc, 'step_false_hold')

    const liveOutputs: readonly StudioAvailableOutputInfo[] = [
      {
        name: 'AvailableQty',
        type: 'Numeric',
        stepId: 'step_prior',
        stepName: 'Check lot',
        scope: 'step',
      },
      {
        name: 'LaterTrackingNo',
        type: 'String',
        stepId: 'step_later',
        stepName: 'Send confirmation',
        scope: 'step',
      },
    ]

    const samplePayload = {
      OrderNumber: 9001,
      BranchPlant: 'M30',
      ApprovalNote: 'Urgent',
      OrderLines: [{ LineNumber: 1, ItemCode: 'BIKE-100', ExtraCol: 'X' }],
    }

    const fromTrue = collectStepAvailableValues(doc, trueTarget, liveOutputs, samplePayload)
    const usableFromTrue = fromTrue.filter((item) => item.whereUsable === undefined)

    // Usable items appear in exact §1.6 group order.
    const seenGroups: string[] = []
    for (const item of usableFromTrue) {
      if (seenGroups.at(-1) !== item.group) {
        seenGroups.push(item.group)
      }
    }
    expect(seenGroups).toEqual([...AVAILABLE_VALUE_GROUPS])

    // Inputs, Variables, earlier steps (including same-branch earlier step and ancestor rule), Current row, and 11 System values.
    expect(
      usableFromTrue.find((i) => i.group === 'Inputs' && i.name === 'OrderNumber'),
    ).toMatchObject({
      path: 'OrderNumber',
      scopeLabel: 'Input',
      type: 'Numeric',
      sample: '9001',
    })
    expect(
      usableFromTrue.find((i) => i.group === 'Variables' && i.name === 'ApprovalNote'),
    ).toMatchObject({
      path: 'ApprovalNote',
      scopeLabel: 'Variable',
      type: 'String',
      sample: 'Urgent',
    })
    expect(
      usableFromTrue.find((i) => i.group === 'Values from earlier steps' && i.name === 'LotStatus'),
    ).toMatchObject({ stepId: 'step_prior', scopeLabel: 'Check lot', type: 'String' })
    expect(
      usableFromTrue.find(
        (i) => i.group === 'Values from earlier steps' && i.name === 'AvailableQty',
      ),
    ).toMatchObject({ stepId: 'step_prior', type: 'Numeric' })
    expect(
      usableFromTrue.find((i) => i.group === 'Values from earlier steps' && i.name === 'PrepBatch'),
    ).toMatchObject({ stepId: 'step_true_prep', whereUsable: undefined })
    expect(
      usableFromTrue.find(
        (i) => i.group === 'Values from earlier steps' && i.name === 'RuleResult',
      ),
    ).toMatchObject({ stepId: 'step_rule', type: 'Boolean' })

    // fireAndForget prior step does not contribute usable values.
    expect(usableFromTrue.some((i) => i.name === 'AuditAck')).toBe(false)

    // Current row includes array child fields and sample-inferred columns.
    const currentRowNames = usableFromTrue
      .filter((i) => i.group === 'Current row')
      .map((i) => i.name)
    expect(currentRowNames).toEqual(expect.arrayContaining(['LineNumber', 'ItemCode', 'ExtraCol']))

    // System values include all 11 native values.
    expect(usableFromTrue.filter((i) => i.group === 'System values').map((i) => i.name)).toEqual(
      ORCHESTRATION_SYSTEM_VALUES.map((s) => s.name),
    )

    // Opposite False branch value carries 'False branch only'.
    expect(fromTrue.find((i) => i.name === 'HoldCode')).toMatchObject({
      group: 'Values from earlier steps',
      stepId: 'step_false_hold',
      whereUsable: 'False branch only',
    })

    // Later step values (both saved and live) carry 'Set by a later step'.
    expect(fromTrue.find((i) => i.name === 'ConfirmId')).toMatchObject({
      stepId: 'step_later',
      whereUsable: 'Set by a later step',
    })
    expect(fromTrue.find((i) => i.name === 'LaterTrackingNo')).toMatchObject({
      stepId: 'step_later',
      whereUsable: 'Set by a later step',
    })

    // From False branch: True branch values carry 'True branch only', and no Current row when iterateOver is unset.
    const fromFalse = collectStepAvailableValues(doc, falseTarget, liveOutputs, samplePayload)
    expect(fromFalse.some((i) => i.group === 'Current row')).toBe(false)
    expect(fromFalse.find((i) => i.name === 'PrepBatch')).toMatchObject({
      stepId: 'step_true_prep',
      whereUsable: 'True branch only',
    })
    expect(fromFalse.find((i) => i.name === 'ConfirmId')).toMatchObject({
      stepId: 'step_later',
      whereUsable: 'Set by a later step',
    })
  })

  it('AT2: mergeStepMappingRows classifies all 8 §5.3 statuses without auto-removing removed inputs or overwriting unsaved mappings', () => {
    const doc = buildBranchingDoc()
    const target = findStep(doc, 'step_true_target')
    const available = collectStepAvailableValues(doc, target)

    const savedTransformations: readonly StepTransformation[] = [
      { source: 'BranchPlant', target: 'BranchPlant', extra: {} },
      { source: '', target: 'Company', defaultValue: '00001', extra: {} },
      { source: '', target: 'BlankDefaultField', defaultValue: '', extra: {} },
      { source: '', target: 'OptionalNote', extra: {} },
      { source: '', target: 'RequiredQty', extra: {} },
      { source: 'DeletedSourceVar', target: 'MissingSrcField', extra: {} },
      { source: 'HoldCode', target: 'WrongBranchField', extra: {} },
      { source: 'BranchPlant', target: 'NumericTarget', extra: {} },
      { source: 'OrderNumber', target: 'RemovedInput', extra: {} },
      // Unsaved draft mapping targeting a newly added component input must be preserved!
      { source: 'ApprovalNote', target: 'UnsavedNewMapped', extra: {} },
    ]

    const liveInputs: readonly StudioStepInputInfo[] = [
      { name: 'BranchPlant', type: 'String', required: true },
      { name: 'Company', type: 'String', required: false },
      { name: 'BlankDefaultField', type: 'String', required: false },
      { name: 'OptionalNote', type: 'String', required: false },
      { name: 'RequiredQty', type: 'Numeric', required: true },
      { name: 'MissingSrcField', type: 'String', required: false },
      { name: 'WrongBranchField', type: 'String', required: false },
      { name: 'NumericTarget', type: 'Numeric', required: true },
      { name: 'BrandNewField', type: 'Date - MM/dd/yyyy', required: false },
      { name: 'UnsavedNewMapped', type: 'String', required: false },
    ]

    const savedInputNames = new Set([
      'BranchPlant',
      'Company',
      'BlankDefaultField',
      'OptionalNote',
      'RequiredQty',
      'MissingSrcField',
      'WrongBranchField',
      'NumericTarget',
      'RemovedInput',
    ])

    const rows = mergeStepMappingRows(savedTransformations, liveInputs, available, {
      savedInputNames,
    })

    const byTarget = new Map(rows.map((r) => [r.target, r]))
    expect(byTarget.get('BranchPlant')?.status).toBe('mapped')
    expect(byTarget.get('Company')?.status).toBe('uses-default')
    expect(byTarget.get('Company')?.defaultValue).toBe('00001')
    expect(byTarget.get('BlankDefaultField')?.status).toBe('uses-default')
    expect(byTarget.get('BlankDefaultField')?.defaultValue).toBe('')
    expect(byTarget.get('OptionalNote')?.status).toBe('optional')
    expect(byTarget.get('RequiredQty')?.status).toBe('required')
    expect(byTarget.get('MissingSrcField')?.status).toBe('missing-source')
    expect(byTarget.get('WrongBranchField')?.status).toBe('missing-source')
    expect(byTarget.get('NumericTarget')?.status).toBe('type-differs')
    expect(byTarget.get('BrandNewField')).toMatchObject({
      status: 'new-in-component',
      type: 'Date',
      inComponent: true,
    })
    // Never auto-removes mapping targeting a removed component input.
    expect(byTarget.get('RemovedInput')).toMatchObject({
      status: 'no-longer-in-component',
      source: 'OrderNumber',
      inComponent: false,
      transformationIndex: 8,
    })
    // Never overwrites an unsaved mapping on a newly added component input.
    expect(byTarget.get('UnsavedNewMapped')).toMatchObject({
      status: 'mapped',
      source: 'ApprovalNote',
      inComponent: true,
      transformationIndex: 9,
    })

    // Without live inputs yet (checking/failed), saved rows still render honestly.
    const fallbackRows = mergeStepMappingRows(savedTransformations, undefined, available)
    expect(fallbackRows).toHaveLength(savedTransformations.length)
    expect(fallbackRows.find((r) => r.target === 'RemovedInput')?.status).toBe('mapped')
  })

  it('AT3: computeMatchingNameMappings matches usable same-name sources and computeUnmappedInputsToAdd builds exact input + transformation pairs', () => {
    const doc = buildBranchingDoc()
    const target = findStep(doc, 'step_true_target')
    const available = collectStepAvailableValues(doc, target)

    const liveInputs: readonly StudioStepInputInfo[] = [
      { name: 'BranchPlant', type: 'String', required: true }, // already mapped
      { name: 'F41021.branch_plant', type: 'String', required: true }, // unmapped, matches BranchPlant by normalized leaf
      { name: 'LotStatus', type: 'String', required: false }, // unmapped, matches earlier step output LotStatus
      { name: 'HoldCode', type: 'String', required: false }, // unmapped, matches ONLY opposite-branch value -> MUST NOT match
      { name: 'ConfirmId', type: 'String', required: false }, // unmapped, matches ONLY later-step value -> MUST NOT match
      { name: 'WarehouseZone', type: 'String', required: true, defaultValue: 'Z1' }, // unmapped, no match
      { name: 'SafetyQty', type: 'Numeric', required: false }, // unmapped, no match
      { name: 'OrderNumber', type: 'Numeric', required: true }, // unmapped, already exists as orchestration input!
    ]

    const saved: readonly StepTransformation[] = [
      { source: 'BranchPlant', target: 'BranchPlant', extra: {} },
      { source: 'DeletedVar', target: 'RemovedParam', extra: {} },
    ]

    const rows = mergeStepMappingRows(saved, liveInputs, available, {
      savedInputNames: new Set([
        'BranchPlant',
        'F41021.branch_plant',
        'LotStatus',
        'HoldCode',
        'ConfirmId',
        'WarehouseZone',
        'OrderNumber',
      ]),
    })

    const matches = computeMatchingNameMappings(rows, available)
    expect(matches.map((m) => ({ target: m.target, source: m.transformation.source }))).toEqual([
      { target: 'F41021.branch_plant', source: 'BranchPlant' },
      { target: 'LotStatus', source: 'step_prior.LotStatus' },
      { target: 'OrderNumber', source: 'OrderNumber' },
    ])
    // Never matches opposite-branch or later-step values.
    expect(matches.some((m) => m.target === 'HoldCode' || m.target === 'ConfirmId')).toBe(false)

    // computeUnmappedInputsToAdd creates OrchestrationInputSpec only for names not already in doc.inputs,
    // and emits StepTransformation pairs for every unmapped component input (never for mapped or removed inputs).
    const addition = computeUnmappedInputsToAdd(rows, doc.inputs)
    expect(
      addition.inputs.map((i) => ({
        name: i.name,
        type: i.type,
        required: i.required,
        defaultValue: i.defaultValue,
      })),
    ).toEqual([
      { name: 'F41021.branch_plant', type: 'String', required: true, defaultValue: undefined },
      { name: 'LotStatus', type: 'String', required: undefined, defaultValue: undefined },
      { name: 'HoldCode', type: 'String', required: undefined, defaultValue: undefined },
      { name: 'ConfirmId', type: 'String', required: undefined, defaultValue: undefined },
      { name: 'WarehouseZone', type: 'String', required: true, defaultValue: 'Z1' },
      { name: 'SafetyQty', type: 'Numeric', required: undefined, defaultValue: undefined },
    ])
    // Does not duplicate existing orchestration input OrderNumber.
    expect(addition.inputs.some((i) => i.name === 'OrderNumber')).toBe(false)
    // Produces exact StepTransformation pairs for every unmapped component row.
    expect(addition.transformations.map((t) => ({ source: t.source, target: t.target }))).toEqual([
      { source: 'F41021.branch_plant', target: 'F41021.branch_plant' },
      { source: 'LotStatus', target: 'LotStatus' },
      { source: 'HoldCode', target: 'HoldCode' },
      { source: 'ConfirmId', target: 'ConfirmId' },
      { source: 'WarehouseZone', target: 'WarehouseZone' },
      { source: 'SafetyQty', target: 'SafetyQty' },
      { source: 'OrderNumber', target: 'OrderNumber' },
    ])
    expect(
      addition.transformations.some(
        (t) => t.target === 'BranchPlant' || t.target === 'RemovedParam',
      ),
    ).toBe(false)
  })

  it('AT4: OrchestratorStudio guards live getStepInputs/getAvailableOutputs against out-of-order step switch and revision bump, handles offline sample mode, and retries after failure', async () => {
    const { client: liveClient, inputCalls, outputCalls } = createDeferredLiveClient()
    const ui = await mountStudioForSync(liveClient)

    // 1. Select Step A (step_lookup_lot) -> immediately enters 'checking'.
    await ui.selectStep('step_lookup_lot')
    expect(inputCalls).toHaveLength(1)
    expect(outputCalls).toHaveLength(1)
    expect(getCapturedSync()).toMatchObject({
      status: 'checking',
      key: { objectId: 'SREQ_F41021_Availability', stepId: 'step_lookup_lot', documentRevision: 0 },
    })

    // 2. Before Step A resolves, switch to Step B (step_rule_lot_ok).
    await ui.selectStep('step_rule_lot_ok')
    expect(inputCalls).toHaveLength(2)
    expect(outputCalls).toHaveLength(2)
    expect(getCapturedSync()).toMatchObject({
      status: 'checking',
      key: {
        objectId: 'RULE_LotActiveAndAvailable',
        stepId: 'step_rule_lot_ok',
        documentRevision: 0,
      },
    })

    // 3. Resolve Step A late (stale!) -> MUST be discarded without clobbering Step B's checking state.
    inputCalls[0]!.deferred.resolve([{ name: 'STALE_STEP_A_INPUT', type: 'String' }])
    outputCalls[0]!.deferred.resolve([
      { name: 'STALE_OUT', type: 'String', stepId: 'step_lookup_lot' },
    ])
    await ui.settle()
    expect(getCapturedSync()).toMatchObject({
      status: 'checking',
      key: {
        objectId: 'RULE_LotActiveAndAvailable',
        stepId: 'step_rule_lot_ok',
        documentRevision: 0,
      },
      stepInputs: [],
    })

    // 4. Edit Step B's name to bump documentRevision (0 -> 1) while Step B rev 0 is still in-flight!
    const nameInput = ui.container.querySelector<HTMLInputElement>(
      '#insp-step-name-step_rule_lot_ok',
    )
    expect(nameInput).not.toBeNull()
    nameInput!.value = 'Enough quantity? (edited)'
    nameInput!.dispatchEvent(new Event('input', { bubbles: true }))
    await ui.settle()

    expect(inputCalls).toHaveLength(3)
    expect(outputCalls).toHaveLength(3)
    expect(getCapturedSync()).toMatchObject({
      status: 'checking',
      key: {
        objectId: 'RULE_LotActiveAndAvailable',
        stepId: 'step_rule_lot_ok',
        documentRevision: 1,
      },
    })

    // Resolve Step B rev 0 late -> MUST be discarded!
    inputCalls[1]!.deferred.resolve([{ name: 'STALE_REV_0', type: 'String' }])
    outputCalls[1]!.deferred.resolve([{ name: 'STALE_REV_0_OUT', type: 'String' }])
    await ui.settle()
    expect(getCapturedSync()).toMatchObject({ status: 'checking', stepInputs: [] })

    // Resolve Step B rev 1 current -> settles to 'current' with timestamp!
    const liveRuleInputs: readonly StudioStepInputInfo[] = [
      { name: 'AvailableQty', type: 'Numeric', required: true },
      { name: 'RequestedQty', type: 'Numeric', required: true },
    ]
    const liveRuleOutputs: readonly StudioAvailableOutputInfo[] = [
      { name: 'AvailableQty', type: 'Numeric', stepId: 'step_lookup_lot', scope: 'step' },
    ]
    inputCalls[2]!.deferred.resolve(liveRuleInputs)
    outputCalls[2]!.deferred.resolve(liveRuleOutputs)
    await ui.settle()

    const currentSync = getCapturedSync()
    expect(currentSync).toMatchObject({
      status: 'current',
      key: {
        objectId: 'RULE_LotActiveAndAvailable',
        stepId: 'step_rule_lot_ok',
        documentRevision: 1,
      },
      stepInputs: liveRuleInputs,
      availableOutputs: liveRuleOutputs,
    })
    expect(currentSync.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)

    // 5. Select Step C (step_p4113_transfer), reject the live call -> settles to 'failed' with error text.
    await ui.selectStep('step_p4113_transfer')
    expect(inputCalls).toHaveLength(4)
    inputCalls[3]!.deferred.reject(new Error('AIS 503 step metadata unavailable'))
    outputCalls[3]!.deferred.resolve([])
    await ui.settle()

    expect(getCapturedSync()).toMatchObject({
      status: 'failed',
      key: { objectId: 'SREQ_P4113_Transfer', stepId: 'step_p4113_transfer', documentRevision: 1 },
      error: 'AIS 503 step metadata unavailable',
    })

    // 6. Trigger retry via onRetryStepLiveSync -> enters 'checking', then settles to 'current'.
    const retry = inspectorCapture.lastProps?.onRetryStepLiveSync
    expect(retry).toBeTypeOf('function')
    retry!()
    await ui.settle()
    expect(inputCalls).toHaveLength(5)
    expect(getCapturedSync().status).toBe('checking')

    const retriedInputs: readonly StudioStepInputInfo[] = [
      { name: 'Quantity', type: 'Numeric', required: true },
    ]
    inputCalls[4]!.deferred.resolve(retriedInputs)
    outputCalls[4]!.deferred.resolve([])
    await ui.settle()

    const retriedSync = getCapturedSync()
    expect(retriedSync).toMatchObject({ status: 'current', stepInputs: retriedInputs })
    expect(stepLiveSyncKey(retriedSync.key)).toBe(
      stepLiveSyncKey({
        objectId: 'SREQ_P4113_Transfer',
        stepId: 'step_p4113_transfer',
        documentRevision: 1,
      }),
    )

    // --- Part B: Offline client settles to status: 'sample' ---
    await verifyOfflineSampleSync()
  })
})
