import { describe, expect, it } from 'vite-plus/test'

import {
  applyWirePatches,
  parseOrchestrationMetadata,
  readWirePath,
  UNVERIFIED_WIRE_SPELLINGS,
} from './graph-ir.ts'
import {
  buildEndOutputsTree,
  buildExampleResponse,
  collectEndValuePickerGroups,
  CONFIRMED_GRID_OPTION_KEYS,
  END_OPTIONS,
  groupCheckState,
  patchGridOptions,
  patchNullDateAsString,
  patchRemoveOutput,
  patchRenameOutput,
  patchToggleOutputGroup,
  patchToggleOutputRow,
  type EndGridOptions,
} from './end-inspector-model.ts'
import { optionMatches } from './inspector-primitives.tsx'

function makeRichDoc() {
  return parseOrchestrationMetadata(
    {
      name: 'ORCH_OrderEndModel',
      nullDateAsString: false,
      inputTypes: [
        { name: 'BranchPlant', type: 'String', required: true },
        { name: 'CustomerNumber', type: 'Numeric', required: false },
      ],
      variableTypes: [
        { name: 'OrderTotal', type: 'Numeric' },
        { name: 'HoldReason', type: 'String' },
      ],
      systemValuesToOutputMappings: [{ id: 'User ID', name: 'OperatorUser', type: 'String' }],
      inputsToOutputMappings: [{ id: 'BranchPlant', name: 'BranchOut', type: 'String' }],
      variablesToOutputMappings: [],
      outputs: [
        { name: 'GhostTotal', source: 'step_deleted.TotalAmt', type: 'Numeric' },
        { name: 'GhostField', source: 'LookupOrder.DoesNotExist', type: 'String' },
      ],
      orchestrationSteps: [
        {
          stepId: 1,
          name: 'LookupOrder',
          omwObjectName: 'SREQ_P4210',
          type: 'ServiceRequest',
          subType: 'FORM_REQUEST',
          outputMappings: {
            formOutputMappings: [
              {
                formIndex: 0,
                name: 'W4210A',
                outputMappings: [
                  { id: 'F4201.DOCO', name: 'OrderNumber', type: 'Numeric' },
                  { id: 'F4201.DCTO', name: 'OrderType', type: 'String' },
                ],
                gridOutputMappings: [
                  {
                    name: 'OrderLines',
                    rowsOnly: false,
                    outputToFile: false,
                    outputMappings: [
                      { id: 'F4211.LITM', name: 'ItemNumber', type: 'String' },
                      { id: 'F4211.UORG', name: 'Quantity', type: 'Numeric' },
                    ],
                  },
                ],
              },
            ],
          },
        },
        {
          stepId: 2,
          name: 'CheckCredit',
          omwObjectName: 'RULE_Credit',
          type: 'Rule',
          outputMappings: {
            ruleOutputMapping: { id: 'RulePassed', name: 'CreditApproved', type: 'Boolean' },
          },
          trueActions: [
            {
              stepId: 3,
              name: 'CalcDiscount',
              omwObjectName: 'SREQ_Calc',
              type: 'ServiceRequest',
              subType: 'CUSTOM',
              outputMappings: {
                outputMappings: [{ id: 'DiscountAmt', name: 'DiscountAmount', type: 'Numeric' }],
              },
            },
          ],
          falseActions: [
            {
              stepId: 4,
              name: 'SilentStep',
              omwObjectName: 'SREQ_Silent',
              type: 'ServiceRequest',
              subType: 'DATA_REQUEST',
            },
          ],
        },
        {
          stepId: 5,
          name: 'FireAudit',
          omwObjectName: 'NTF_Audit',
          type: 'Notification',
          fireAndForget: true,
          outputMappings: {
            outputMappings: [{ id: 'Ignored', name: 'ShouldNotAppear', type: 'String' }],
          },
        },
      ],
    },
    { omwObjectName: 'ORC_END_1' },
  )
}

describe('op1-a2a-1 End Node Inspector option registry, Outputs tree model, and WirePatch builders', () => {
  it('AT1: matches END_OPTIONS across all 5 End sections and Oracle wire keys using optionMatches', () => {
    const ids = END_OPTIONS.map((option) => option.id)
    expect(new Set(ids).size).toBe(END_OPTIONS.length)
    expect(END_OPTIONS.length).toBeGreaterThanOrEqual(14)

    const sections = ['Outputs', 'Assertions', 'Output script', 'Response messages', 'File output']
    for (const section of sections) {
      const matched = END_OPTIONS.filter(
        (option) => option.section === section && optionMatches(option, section),
      )
      expect(matched.length, `section ${section}`).toBeGreaterThan(0)
    }

    const wireKeys = [
      'nullDateAsString',
      'rowsOnly',
      'outputToFile',
      'assertions',
      'groovyOutputScript',
      'scriptLanguage',
      'includeMessage',
      'includeStatus',
      'includeTimestamp',
      'includeExecutionTime',
      'fileOutput',
      'isZipOutput',
      'useResponseBytes',
    ]
    for (const key of wireKeys) {
      const matched = END_OPTIONS.filter((option) => optionMatches(option, key))
      expect(matched.length, `wire key ${key}`).toBeGreaterThan(0)
    }

    expect(END_OPTIONS.filter((option) => optionMatches(option, 'zzzz-no-match'))).toEqual([])
  })

  it('AT2: builds native Outputs hierarchy without inventing empty-step mappings, flags fireAndForget and missing sources, and computes groupCheckState', () => {
    expect(groupCheckState([])).toBe('unchecked')
    expect(groupCheckState([{ returned: false }, { returned: false }])).toBe('unchecked')
    expect(groupCheckState([{ returned: true }, { returned: false }])).toBe('indeterminate')
    expect(groupCheckState([{ returned: true }, { returned: true }])).toBe('checked')

    const doc = makeRichDoc()
    const tree = buildEndOutputsTree(doc)
    const groupOf = (kind: string, stepId?: string) =>
      tree.groups.find((g) => g.kind === kind && (stepId === undefined || g.stepId === stepId))!

    expect(tree.nullDateAsString).toBe(false)
    expect(tree.missingCount).toBe(2)

    // System values: 1 of 11 returned -> indeterminate
    const sysGroup = groupOf('system')
    expect(sysGroup.title).toBe('System values')
    expect(sysGroup.checkState).toBe('indeterminate')
    expect(sysGroup.rows.find((r) => r.fieldId === 'User ID')).toMatchObject({
      outputName: 'OperatorUser',
      returned: true,
      missingSource: false,
      wirePath: ['systemValuesToOutputMappings', 0],
    })
    expect(sysGroup.rows.find((r) => r.fieldId === 'Environment')).toMatchObject({
      returned: false,
      missingSource: false,
    })

    // Inputs: 1 of 2 returned -> indeterminate
    const inputsGroup = groupOf('inputs')
    expect(inputsGroup.title).toBe('Inputs')
    expect(inputsGroup.checkState).toBe('indeterminate')
    expect(inputsGroup.rows.map((r) => [r.fieldId, r.outputName, r.returned])).toEqual([
      ['BranchPlant', 'BranchOut', true],
      ['CustomerNumber', 'CustomerNumber', false],
    ])

    // Variables: 0 of 2 returned -> unchecked
    const varsGroup = groupOf('variables')
    expect(varsGroup.title).toBe('Variables')
    expect(varsGroup.checkState).toBe('unchecked')
    expect(varsGroup.rows.map((r) => [r.fieldId, r.returned])).toEqual([
      ['OrderTotal', false],
      ['HoldReason', false],
    ])

    // FormRequest step with form fields and grid columns -> checked
    const formStep = groupOf('step', '1')
    expect(formStep.title).toBe('LookupOrder')
    expect(formStep.stepTypeLabel).toBe('Form request')
    expect(formStep.checkState).toBe('checked')
    expect(formStep.forms).toHaveLength(1)
    const form0 = formStep.forms[0]!
    expect(form0.formIndex).toBe(0)
    expect(form0.title).toBe('W4210A')
    expect(form0.fields.map((f) => [f.fieldId, f.outputName])).toEqual([
      ['F4201.DOCO', 'OrderNumber'],
      ['F4201.DCTO', 'OrderType'],
    ])
    expect(form0.grids).toHaveLength(1)
    const grid0 = form0.grids[0]!
    expect(grid0.columns.map((c) => [c.fieldId, c.outputName])).toEqual([
      ['F4211.LITM', 'ItemNumber'],
      ['F4211.UORG', 'Quantity'],
    ])
    expect(grid0.options).toEqual({ rowsOnly: false, outputToFile: false })

    // Rule step and nested true-branch custom step
    const ruleStep = groupOf('step', '2')
    expect(ruleStep.checkState).toBe('checked')
    expect(ruleStep.rows[0]).toMatchObject({
      fieldId: 'RulePassed',
      outputName: 'CreditApproved',
      isRuleMapping: true,
      returned: true,
    })
    const branchStep = groupOf('step', '3')
    expect(branchStep.rows[0]).toMatchObject({
      fieldId: 'DiscountAmt',
      outputName: 'DiscountAmount',
      wirePath: ['orchestrationSteps', 1, 'trueActions', 0, 'outputMappings', 'outputMappings', 0],
    })

    // Empty non-fireAndForget step is NOT invented
    expect(tree.groups.find((g) => g.stepId === '4')).toBeUndefined()

    // fireAndForget step is flagged with zero children
    const fireStep = groupOf('step', '5')
    expect(fireStep).toMatchObject({
      title: 'FireAudit',
      fireAndForget: true,
      rows: [],
      forms: [],
      grids: [],
      checkState: 'unchecked',
    })

    // Missing-source root outputs are flagged with missingSource: true
    const missingGroup = groupOf('missing')
    expect(missingGroup.rows.map((r) => [r.outputName, r.missingSource, r.wirePath])).toEqual([
      ['GhostTotal', true, ['outputs', 0]],
      ['GhostField', true, ['outputs', 1]],
    ])

    // Completely empty orchestration invents zero groups
    const emptyDoc = parseOrchestrationMetadata(
      {
        name: 'ORCH_Empty',
        orchestrationSteps: [
          { stepId: 1, name: 'NoOutputs', type: 'Rule', outputMappings: { ruleOutputMapping: {} } },
        ],
      },
      { omwObjectName: 'ORC_EMPTY' },
    )
    expect(buildEndOutputsTree(emptyDoc)).toEqual({
      groups: [],
      returnedCount: 0,
      missingCount: 0,
      nullDateAsString: false,
    })
  })

  it('AT3: emits surgical WirePatches for toggling rows/groups, renaming outputs, removing missing-source outputs, and toggling nullDateAsString with zero shadow keys', () => {
    const doc = makeRichDoc()
    const tree = buildEndOutputsTree(doc)

    // 1. Toggle unchecked input ON -> inserts into inputsToOutputMappings
    const inputsGroup = tree.groups.find((g) => g.kind === 'inputs')!
    const custRow = inputsGroup.rows.find((r) => r.fieldId === 'CustomerNumber')!
    const addInputPatches = patchToggleOutputRow(doc, custRow, true)
    const afterAddInput = applyWirePatches(doc.rawSnapshot, addInputPatches)
    expect(afterAddInput['inputsToOutputMappings']).toEqual([
      { id: 'BranchPlant', name: 'BranchOut', type: 'String' },
      { id: 'CustomerNumber', name: 'CustomerNumber', type: 'Numeric' },
    ])
    expect(Object.keys(afterAddInput)).toEqual(Object.keys(doc.rawSnapshot))

    // 2. Toggle checked input OFF -> deletes from inputsToOutputMappings
    const branchRow = inputsGroup.rows.find((r) => r.fieldId === 'BranchPlant')!
    const rmInputPatches = patchToggleOutputRow(doc, branchRow, false)
    const afterRmInput = applyWirePatches(doc.rawSnapshot, rmInputPatches)
    expect(afterRmInput['inputsToOutputMappings']).toEqual([])

    // 3. Toggle entire Variables group ON -> populates variablesToOutputMappings
    const varsGroup = tree.groups.find((g) => g.kind === 'variables')!
    const checkAllVars = patchToggleOutputGroup(doc, varsGroup, true)
    const afterCheckVars = applyWirePatches(doc.rawSnapshot, checkAllVars)
    expect(afterCheckVars['variablesToOutputMappings']).toEqual([
      { id: 'OrderTotal', name: 'OrderTotal', type: 'Numeric' },
      { id: 'HoldReason', name: 'HoldReason', type: 'String' },
    ])

    // 4. Toggle entire form step OFF -> deletes fields & grid columns in descending index order
    const formStep = tree.groups.find((g) => g.kind === 'step' && g.stepId === '1')!
    const uncheckFormStep = patchToggleOutputGroup(doc, formStep, false)
    const afterUncheckFormStep = applyWirePatches(doc.rawSnapshot, uncheckFormStep)
    expect(
      readWirePath(afterUncheckFormStep, [
        'orchestrationSteps',
        0,
        'outputMappings',
        'formOutputMappings',
        0,
        'outputMappings',
      ]).value,
    ).toEqual([])
    expect(
      readWirePath(afterUncheckFormStep, [
        'orchestrationSteps',
        0,
        'outputMappings',
        'formOutputMappings',
        0,
        'gridOutputMappings',
        0,
        'outputMappings',
      ]).value,
    ).toEqual([])

    // 5. Toggle rule output OFF -> sets ruleOutputMapping to {}
    const ruleStep = tree.groups.find((g) => g.kind === 'step' && g.stepId === '2')!
    const ruleRow = ruleStep.rows[0]!
    const uncheckRule = patchToggleOutputRow(doc, ruleRow, false)
    const afterUncheckRule = applyWirePatches(doc.rawSnapshot, uncheckRule)
    expect(
      readWirePath(afterUncheckRule, [
        'orchestrationSteps',
        1,
        'outputMappings',
        'ruleOutputMapping',
      ]).value,
    ).toEqual({})

    // 6. Rename returned form field output -> mutates only name key
    const orderNumRow = formStep.forms[0]!.fields[0]!
    const renamePatches = patchRenameOutput(doc, orderNumRow, 'SalesOrderNo')
    expect(renamePatches).toEqual([
      {
        op: 'set',
        path: [
          'orchestrationSteps',
          0,
          'outputMappings',
          'formOutputMappings',
          0,
          'outputMappings',
          0,
          'name',
        ],
        value: 'SalesOrderNo',
      },
    ])
    const afterRename = applyWirePatches(doc.rawSnapshot, renamePatches)
    expect(
      readWirePath(afterRename, [
        'orchestrationSteps',
        0,
        'outputMappings',
        'formOutputMappings',
        0,
        'outputMappings',
        0,
      ]).value,
    ).toEqual({ id: 'F4201.DOCO', name: 'SalesOrderNo', type: 'Numeric' })

    // 7. Remove missing-source output -> deletes exact index from root outputs[]
    const missingGroup = tree.groups.find((g) => g.kind === 'missing')!
    const removeMissingPatches = patchRemoveOutput(doc, missingGroup.rows[0]!)
    expect(removeMissingPatches).toEqual([{ op: 'delete', path: ['outputs'], index: 0 }])
    const afterRemoveMissing = applyWirePatches(doc.rawSnapshot, removeMissingPatches)
    expect(afterRemoveMissing['outputs']).toEqual([
      { name: 'GhostField', source: 'LookupOrder.DoesNotExist', type: 'String' },
    ])

    // 8. Toggle nullDateAsString -> mutates only root nullDateAsString
    const nullDatePatches = patchNullDateAsString(doc, true)
    expect(nullDatePatches).toEqual([{ op: 'set', path: ['nullDateAsString'], value: true }])
    const afterNullDate = applyWirePatches(doc.rawSnapshot, nullDatePatches)
    expect(afterNullDate['nullDateAsString']).toBe(true)
    expect(patchNullDateAsString(doc, false)).toEqual([])
  })

  it('AT4: patches only confirmed grid options onto native gridOutputMappings[g] and never writes unverified keys', () => {
    const doc = makeRichDoc()
    const tree = buildEndOutputsTree(doc)
    const grid = tree.groups.find((g) => g.stepId === '1')!.forms[0]!.grids[0]!

    expect(CONFIRMED_GRID_OPTION_KEYS).toEqual([
      'rowsOnly',
      'outputToFile',
      'outputFileName',
      'outputType',
      'csvDelimiter',
      'keepTempFiles',
      'overwriteFile',
      'removeRowsetFromResponse',
    ])

    const maliciousUpdates = {
      rowsOnly: true,
      outputToFile: true,
      outputFileName: 'order_lines.csv',
      outputType: 'CSV',
      csvDelimiter: ',',
      keepTempFiles: true,
      overwriteFile: true,
      removeRowsetFromResponse: true,
      returnAllRows: true,
      returnEveryRow: true,
      allRows: true,
    } as unknown as Partial<EndGridOptions>

    const patches = patchGridOptions(doc, grid.gridPath, maliciousUpdates)
    const segStr = (seg: unknown) =>
      typeof seg === 'object' && seg !== null && 'jsonKey' in seg
        ? String((seg as { jsonKey: string }).jsonKey)
        : String(seg)
    const writtenKeys = patches.map((p) => segStr(p.path.at(-1)))
    expect(writtenKeys).toEqual([...CONFIRMED_GRID_OPTION_KEYS])
    expect(writtenKeys).not.toContain('returnAllRows')
    expect(writtenKeys).not.toContain('returnEveryRow')
    expect(writtenKeys).not.toContain('allRows')

    const gatedPaths = new Set(
      UNVERIFIED_WIRE_SPELLINGS.filter((s) => s.componentId === 'orchestration').flatMap(
        (s) => s.wirePaths,
      ),
    )
    for (const patch of patches) {
      const normalized = patch.path
        .map((seg) => (typeof seg === 'number' ? '[]' : segStr(seg)))
        .join('.')
        .replaceAll('.[]', '[]')
      expect(gatedPaths.has(normalized), normalized).toBe(false)
    }

    const updated = applyWirePatches(doc.rawSnapshot, patches)
    const gridAfter = readWirePath(updated, grid.gridPath).value as Record<string, unknown>
    expect(gridAfter['rowsOnly']).toBe(true)
    expect(gridAfter['outputToFile']).toBe(true)
    expect(gridAfter['outputFileName']).toBe('order_lines.csv')
    expect(gridAfter['outputType']).toBe('CSV')
    expect(gridAfter['csvDelimiter']).toBe(',')
    expect(gridAfter['keepTempFiles']).toBe(true)
    expect(gridAfter['overwriteFile']).toBe(true)
    expect(gridAfter['removeRowsetFromResponse']).toBe(true)
    expect(Object.hasOwn(gridAfter, 'returnAllRows')).toBe(false)
    expect(Object.hasOwn(gridAfter, 'returnEveryRow')).toBe(false)
    expect(Object.hasOwn(gridAfter, 'allRows')).toBe(false)

    // Clearing an existing confirmed option emits clear patch
    const updatedDoc = parseOrchestrationMetadata(updated, { omwObjectName: doc.omwObjectName })
    const clearPatches = patchGridOptions(updatedDoc, grid.gridPath, { csvDelimiter: undefined })
    expect(clearPatches).toEqual([{ op: 'clear', path: [...grid.gridPath, 'csvDelimiter'] }])

    // Sanity-check that unverified grid keys are indeed gated in UNVERIFIED_WIRE_SPELLINGS
    const gridGate = UNVERIFIED_WIRE_SPELLINGS.find((s) => s.id === 'grid-rows')
    expect(gridGate?.verified).toBe(false)
  })

  it('AT5: builds pretty-printed example responses from saved exampleOutput or returned outputs, and collects End value picker groups in §1.6 order', () => {
    // 1. Saved string exampleOutput is pretty-printed
    const savedStrDoc = parseOrchestrationMetadata(
      { name: 'ORCH_SavedEx', exampleOutput: '{"OrderNumber":12345,"Status":"OK"}' },
      { omwObjectName: 'ORC_EX_1' },
    )
    expect(buildExampleResponse(savedStrDoc)).toBe(
      JSON.stringify({ OrderNumber: 12345, Status: 'OK' }, null, 2),
    )

    // 2. Saved object exampleOutput is pretty-printed
    const savedObjDoc = parseOrchestrationMetadata(
      { name: 'ORCH_SavedObjEx', exampleOutput: { Count: 3, Ok: true } },
      { omwObjectName: 'ORC_EX_2' },
    )
    expect(buildExampleResponse(savedObjDoc)).toBe(JSON.stringify({ Count: 3, Ok: true }, null, 2))

    // 3. Generated from currently returned outputs (excluding unreturned and missing-source)
    const richDoc = makeRichDoc()
    const generated = buildExampleResponse(richDoc)
    expect(generated).toContain('\n  ')
    expect(JSON.parse(generated)).toEqual({
      OperatorUser: 'string',
      BranchOut: 'string',
      OrderNumber: 0,
      OrderType: 'string',
      OrderLines: [{ ItemNumber: 'string', Quantity: 0 }],
      CreditApproved: false,
      DiscountAmount: 0,
    })

    // 4. Value picker groups in §1.6 order: Inputs, Variables, Values from earlier steps, System values
    const groups = collectEndValuePickerGroups(richDoc)
    expect(groups.map((g) => g.label)).toEqual([
      'Inputs',
      'Variables',
      'Values from earlier steps',
      'System values',
    ])
    expect(groups[0]?.options).toEqual([
      { value: 'BranchPlant', label: 'BranchPlant (Text)' },
      { value: 'CustomerNumber', label: 'CustomerNumber (Number)' },
    ])
    expect(groups[1]?.options).toEqual([
      { value: 'OrderTotal', label: 'OrderTotal (Number)' },
      { value: 'HoldReason', label: 'HoldReason (Text)' },
    ])
    expect(groups[2]?.options.map((o) => o.value)).toEqual([
      'OrderNumber',
      'OrderType',
      'ItemNumber',
      'Quantity',
      'CreditApproved',
      'DiscountAmount',
    ])
    expect(groups[3]?.options).toHaveLength(11)
    expect(groups[3]?.options[0]).toEqual({
      value: "User's Address Book Number",
      label: "User's Address Book Number (Number)",
    })

    // 5. Empty doc omits empty Inputs/Variables/Step groups and retains non-empty System values
    const minimalDoc = parseOrchestrationMetadata(
      { name: 'ORCH_Minimal' },
      { omwObjectName: 'ORC_MIN' },
    )
    expect(collectEndValuePickerGroups(minimalDoc).map((g) => g.label)).toEqual(['System values'])
  })

  it('handles edge cases: direct grids, alias keys, fireAndForget refs, non-JSON exampleOutput, removeRowsetFromResponse, and no-op patches', () => {
    const edgeDoc = parseOrchestrationMetadata(
      {
        name: 'ORCH_Edge',
        nullDateAsString: true,
        inputTypes: [{ name: 'Plant', type: 'String' }],
        variableTypes: [{ variableName: 'TempVar', type: 'Date - MM/dd/yyyy' }],
        outputs: [
          { name: 'ValidIn', source: 'inputs.Plant', type: 'String' },
          { name: 'ValidVar', source: 'variables.TempVar', type: 'Date' },
          { name: 'ValidSys', source: 'systemValues.User ID', type: 'String' },
          { name: 'ValidStepField', source: 'DataStep.ColA', type: 'String' },
          { name: 'FireRef', source: 'AsyncStep.Result', type: 'String' },
        ],
        steps: [
          {
            id: 's1',
            name: 'DataStep',
            type: 'ServiceRequest',
            subType: 'DATA_REQUEST',
            outputMappings: {
              gridOutputMappings: [
                {
                  rowsOnly: true,
                  removeRowsetFromResponse: false,
                  outputMappings: [{ id: 'F0101.AN8', outputName: 'ColA', type: 'Numeric' }],
                },
              ],
            },
          },
          {
            id: 's2',
            name: 'DirectArrStep',
            type: 'LogicExtension',
            outputMappings: [{ name: 'DirectOut', type: 'UnknownType' }],
          },
          {
            id: 's3',
            name: 'AsyncStep',
            type: 'Notification',
            fireAndForget: true,
          },
        ],
      },
      { omwObjectName: 'ORC_EDGE' },
    )

    const tree = buildEndOutputsTree(edgeDoc)
    expect(tree.nullDateAsString).toBe(true)
    const dataStep = tree.groups.find((g) => g.stepId === 's1')!
    expect(dataStep.grids).toHaveLength(1)
    const colRow = dataStep.grids[0]!.columns[0]!
    expect(colRow.nameKey).toBe('outputName')
    expect(patchRenameOutput(edgeDoc, colRow, 'ColB')).toEqual([
      {
        op: 'set',
        path: [
          'steps',
          0,
          'outputMappings',
          'gridOutputMappings',
          0,
          'outputMappings',
          0,
          'outputName',
        ],
        value: 'ColB',
      },
    ])
    expect(patchRenameOutput(edgeDoc, colRow, '   ')).toEqual([
      {
        op: 'set',
        path: [
          'steps',
          0,
          'outputMappings',
          'gridOutputMappings',
          0,
          'outputMappings',
          0,
          'outputName',
        ],
        value: 'F0101.AN8',
      },
    ])
    expect(patchRenameOutput(edgeDoc, colRow, 'ColA')).toEqual([])

    // Missing source includes references to fireAndForget steps; valid refs stay in outputs group
    const validOutGroup = tree.groups.find((g) => g.kind === 'outputs')!
    expect(validOutGroup.rows.map((r) => r.outputName)).toEqual([
      'ValidIn',
      'ValidVar',
      'ValidSys',
      'ValidStepField',
    ])
    const missingGroup = tree.groups.find((g) => g.kind === 'missing')!
    expect(missingGroup.rows.map((r) => r.outputName)).toEqual(['FireRef'])

    // Toggle variable ON when variablesToOutputMappings is absent -> creates array via set
    const varsGroup = tree.groups.find((g) => g.kind === 'variables')!
    const varRow = varsGroup.rows[0]!
    expect(patchToggleOutputRow(edgeDoc, varRow, false)).toEqual([])
    const setVarPatches = patchToggleOutputRow(edgeDoc, varRow, true)
    expect(setVarPatches).toEqual([
      {
        op: 'set',
        path: ['variablesToOutputMappings'],
        value: [{ id: 'TempVar', name: 'TempVar', type: 'Date' }],
      },
    ])

    // Toggle grid container OFF -> deletes grid column
    const uncheckGrid = patchToggleOutputGroup(edgeDoc, dataStep.grids[0]!, false)
    expect(uncheckGrid).toEqual([
      {
        op: 'delete',
        path: ['steps', 0, 'outputMappings', 'gridOutputMappings', 0, 'outputMappings'],
        index: 0,
      },
    ])

    // patchGridOptions on missing path returns [], unchanged value returns []
    expect(patchGridOptions(edgeDoc, ['steps', 99], { rowsOnly: true })).toEqual([])
    expect(patchGridOptions(edgeDoc, dataStep.grids[0]!.gridPath, { rowsOnly: true })).toEqual([])

    // Unnamed grid emits columns flat; removeRowsetFromResponse omits them
    expect(JSON.parse(buildExampleResponse(edgeDoc))).toMatchObject({
      ColA: 0,
      DirectOut: 'string',
      ValidIn: 'string',
    })
    const removedRowset = applyWirePatches(
      edgeDoc.rawSnapshot,
      patchGridOptions(edgeDoc, dataStep.grids[0]!.gridPath, { removeRowsetFromResponse: true }),
    )
    const removedDoc = parseOrchestrationMetadata(removedRowset, { omwObjectName: 'ORC_EDGE' })
    expect(JSON.parse(buildExampleResponse(removedDoc))).not.toHaveProperty('ColA')

    // Non-JSON saved exampleOutput falls back to trimmed raw text
    const rawTextEx = parseOrchestrationMetadata(
      { name: 'ORCH_RawEx', exampleOutput: '  not-json-text  ' },
      { omwObjectName: 'ORC_RAW_EX' },
    )
    expect(buildExampleResponse(rawTextEx)).toBe('not-json-text')
  })
})
