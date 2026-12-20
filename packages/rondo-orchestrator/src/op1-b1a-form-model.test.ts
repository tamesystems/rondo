import { describe, expect, it } from 'vite-plus/test'

import {
  FORM_ACTION_FRIENDLY_LABELS,
  formatFormActionSentence,
  patchDeleteFormAction,
  patchDeleteFormInterconnect,
  patchDeleteFormStep,
  patchFormActionControl,
  patchFormActionMappedTo,
  patchFormActionValue,
  patchFormInterconnectField,
  patchFormRootFlag,
  patchFormStepFlag,
  patchFormStepTarget,
  patchInsertFormAction,
  patchInsertFormInterconnect,
  patchInsertFormStep,
  patchMoveFormAction,
  patchMoveFormStep,
  patchToggleReturnControl,
  readFormRequestModel,
  summarizeFormMoreOptions,
  type FormStepFlags,
} from './form-request-model.ts'
import {
  applyWirePatches,
  diffWireTrees,
  getFamilySchema,
  isWirePathEditable,
  isWirePathVerified,
  readWirePath,
  schemaFieldPath,
  UNVERIFIED_WIRE_SPELLINGS,
} from './graph-ir.ts'
import { factTexts, summaryText } from './inspector-primitives.tsx'

function sample12Fixture(): Record<string, unknown> {
  return {
    name: 'SREQ_MultiForm',
    omwObjectName: 'SREQ_12JDE',
    shortDesc: 'Three-form address update',
    productCode: '01',
    appStack: true,
    bypassER: false,
    returnFromAllForms: false,
    studioVersion: '9.2.26.2',
    serviceRequestSteps: [
      {
        type: 'formRequest',
        appOID: 'P01012_W01012B_ZJDE0001',
        formTitle: 'Work With Addresses',
        bypassER: false,
        formActions: [
          {
            action: 'SetControlValue',
            controlID: '54',
            title: 'Package Name',
            input: 'Package_Name',
            defaultValue: 'PLAIN_DEFAULT',
          },
          { action: 'SetControlValue', controlID: '1[19]', input: 'AN8', value: '1001' },
          { action: 'DoAction', controlID: '15', title: 'Find' },
          { action: 'SelectRow', controlID: '1.0' },
        ],
      },
      {
        type: 'formRequest',
        appOID: 'P01012_W01012A',
        version: 'ZJDE0001',
        formTitle: 'Address Book Revision',
        bypassER: false,
        formActions: [
          {
            action: 'SetControlValue',
            controlID: '28',
            input: 'AlphaName',
            defaultValue: { literalValue: true, value: 'DEFAULT' },
          },
          { action: 'SetControlValue', controlID: '34', input: 'TaxId' },
          { action: 'SetControlValue', controlID: '40', input: 'Address1' },
          { action: 'SetControlValue', controlID: '42', input: 'City' },
          { action: 'SetControlValue', controlID: '44', input: 'Postal' },
          { action: 'DoAction', controlID: '12', title: 'OK' },
        ],
      },
      {
        type: 'formRequest',
        appOID: 'P01012_W01012C_ZJDE0001',
        formTitle: 'Confirmation',
        bypassER: false,
        formActions: [],
      },
    ],
  }
}

function flatFixture(): Record<string, unknown> {
  return {
    name: 'FR_Flat',
    application: 'P4113',
    formName: 'W4113A',
    version: 'ZJDE0001',
    actions: [{ controlId: '1[20]', command: 'SetControlValue', value: 'M30' }],
  }
}

function assertNoFlatRootShadows(doc: Readonly<Record<string, unknown>>): void {
  for (const shadow of [
    'application',
    'formName',
    'version',
    'formTitle',
    'formMode',
    'returnControlIDs',
    'formActions',
    'actions',
    'formInterconnects',
    'turboMode',
    'stopOnWarning',
    'forceUpdate',
    'allowCache',
    'cacheTime',
    'pageSize',
    'maxPageSize',
  ]) {
    expect(Object.hasOwn(doc, shadow), `unexpected flat shadow key ${shadow}`).toBe(false)
  }
}

function assertRootAndStepFlags(base: Record<string, unknown>): void {
  let flagDoc: Record<string, unknown> = base
  const rootUpdates = [
    ['appStack', false],
    ['bypassER', true],
    ['returnFromAllForms', true],
  ] as const
  for (const [k, v] of rootUpdates) {
    const next = applyWirePatches(flagDoc, patchFormRootFlag(flagDoc, k, v))
    expect(diffWireTrees(flagDoc, next).map((d) => d.path)).toEqual([k])
    expect(patchFormRootFlag(next, k, v)).toEqual([])
    flagDoc = next
  }
  assertNoFlatRootShadows(flagDoc)

  const stepUpdates: readonly [keyof FormStepFlags, FormStepFlags[keyof FormStepFlags]][] = [
    ['bypassFormServiceEREvent', true],
    ['enableAsyncEvents', true],
    ['turboMode', true],
    ['stopOnWarning', true],
    ['forceUpdate', true],
    ['excludeSummaryRow', true],
    ['repeatingForm', true],
    ['pageSize', 50],
    ['maxPageSize', 500],
    ['outputType', 'GRID_DATA'],
    ['queryObjectName', 'QRY_OPEN'],
    ['allowCache', true],
    ['cacheTime', 120],
  ]
  for (const [k, v] of stepUpdates) {
    const next = applyWirePatches(flagDoc, patchFormStepFlag(flagDoc, 0, k, v as never))
    expect(diffWireTrees(flagDoc, next).map((d) => d.path)).toEqual([`serviceRequestSteps[0].${k}`])
    expect(patchFormStepFlag(next, 0, k, v as never)).toEqual([])
    flagDoc = next
  }
  assertNoFlatRootShadows(flagDoc)
}

function assertOpaqueAndMalformed(): void {
  const opaque: Record<string, unknown> = {
    name: 'FR_Opaque',
    vendorRoot: { keep: 1 },
    serviceRequestSteps: [
      null,
      {
        type: 'formRequest',
        appOID: 'P01012_W01012B_ZJDE0001',
        vendorStepTag: 'preserve-step',
        formActions: [
          'opaque-action-token',
          {
            action: 'SetControlValue',
            controlID: '54',
            defaultValue: { literalValue: true, value: 'OLD', vendorDefaultMeta: 9 },
            vendorActionTag: 'preserve-action',
          },
        ],
        formInterconnects: [null, { id: '1', value: 'V1', vendorIcTag: true }],
      },
    ],
  }
  const opView = readFormRequestModel(opaque)
  expect(opView.forms).toHaveLength(1)
  expect(opView.forms[0]!.rawIndex).toBe(1)
  expect(opView.forms[0]!.actions).toHaveLength(1)
  expect(opView.forms[0]!.actions[0]!.rawIndex).toBe(1)
  expect(opView.forms[0]!.interconnects).toHaveLength(1)
  expect(opView.forms[0]!.interconnects[0]!.rawIndex).toBe(1)

  const op1 = applyWirePatches(
    opaque,
    patchFormActionValue(opaque, 0, 0, { kind: 'default', value: 'NEW' }),
  )
  expect(diffWireTrees(opaque, op1).map((d) => d.path)).toEqual([
    'serviceRequestSteps[1].formActions[1].defaultValue.value',
  ])
  expect(readWirePath(op1, ['serviceRequestSteps', 0]).value).toBeNull()
  expect(readWirePath(op1, ['serviceRequestSteps', 1, 'vendorStepTag']).value).toBe('preserve-step')
  expect(readWirePath(op1, ['serviceRequestSteps', 1, 'formActions', 0]).value).toBe(
    'opaque-action-token',
  )
  expect(
    readWirePath(op1, ['serviceRequestSteps', 1, 'formActions', 1, 'vendorActionTag']).value,
  ).toBe('preserve-action')
  expect(
    readWirePath(op1, [
      'serviceRequestSteps',
      1,
      'formActions',
      1,
      'defaultValue',
      'vendorDefaultMeta',
    ]).value,
  ).toBe(9)
  expect(readWirePath(op1, ['serviceRequestSteps', 1, 'formInterconnects', 0]).value).toBeNull()
  expect(
    readWirePath(op1, ['serviceRequestSteps', 1, 'formInterconnects', 1, 'vendorIcTag']).value,
  ).toBe(true)

  const nullOnly: Record<string, unknown> = {
    name: 'FR_NullOnly',
    serviceRequestSteps: [null],
    vendorExtra: 'untouched',
  }
  expect(readFormRequestModel(nullOnly).forms).toEqual([])
  for (const patches of [
    patchFormStepTarget(nullOnly, 0, { version: 'ZJDE0002' }),
    patchFormStepFlag(nullOnly, 0, 'turboMode', true),
    patchFormActionValue(nullOnly, 0, 0, { kind: 'literal', value: 'X' }),
    patchToggleReturnControl(nullOnly, 0, '54', true),
    patchInsertFormInterconnect(nullOnly, 0, { id: '1', value: 'X' }),
  ]) {
    expect(patches).toEqual([])
    expect(applyWirePatches(nullOnly, patches)).toEqual(nullOnly)
  }
}

describe('op1-b1a pure Form Request model and FamilySchema-resolved WirePatch builders', () => {
  it('AT1: reads Sample 12 with 3 forms (4, 6, 0 actions), preserves string and object defaultValue shapes, and formats action sentences', () => {
    const sample12 = sample12Fixture()
    const view = readFormRequestModel(sample12)

    expect(view.isFlat).toBe(false)
    expect(view.rootFlags).toEqual({
      appStack: true,
      bypassER: false,
      returnFromAllForms: false,
    })
    expect(view.forms).toHaveLength(3)
    expect(view.forms.map((f) => f.actions.length)).toEqual([4, 6, 0])

    // Form 0: 3-part appOID with no separate version key
    const f0 = view.forms[0]!
    expect(f0.appOID).toBe('P01012_W01012B_ZJDE0001')
    expect(f0.application).toBe('P01012')
    expect(f0.formName).toBe('W01012B')
    expect(f0.version).toBe('ZJDE0001')
    expect(f0.formTitle).toBe('Work With Addresses')
    expect(f0.bypassER).toBe(false)

    // Form 1: 2-part appOID + separate version key
    const f1 = view.forms[1]!
    expect(f1.appOID).toBe('P01012_W01012A')
    expect(f1.application).toBe('P01012')
    expect(f1.formName).toBe('W01012A')
    expect(f1.version).toBe('ZJDE0001')
    expect(f1.formTitle).toBe('Address Book Revision')

    // Form 2: empty actions
    const f2 = view.forms[2]!
    expect(f2.appOID).toBe('P01012_W01012C_ZJDE0001')
    expect(f2.formTitle).toBe('Confirmation')
    expect(f2.actions).toEqual([])

    // Both defaultValue shapes preserved
    const strDefault = f0.actions[0]!
    expect(strDefault.defaultValue).toBe('PLAIN_DEFAULT')
    expect(strDefault.defaultValueShape).toBe('string')
    expect(strDefault.defaultValueLiteral).toBeUndefined()
    expect(strDefault.controlId).toBe('54')
    expect(strDefault.controlKey).toBe('controlID')
    expect(strDefault.actionEditable).toBe(false)
    expect(strDefault.actionVerified).toBe(false)

    const objDefault = f1.actions[0]!
    expect(objDefault.defaultValue).toBe('DEFAULT')
    expect(objDefault.defaultValueShape).toBe('object')
    expect(objDefault.defaultValueLiteral).toBe(true)

    // Human-readable action sentences and friendly label table
    expect(FORM_ACTION_FRIENDLY_LABELS['SetControlValue']).toBe('Set value')
    expect(FORM_ACTION_FRIENDLY_LABELS['SetQBEValue']).toBe('Set filter value')
    expect(FORM_ACTION_FRIENDLY_LABELS['DoAction']).toBe('Press')
    expect(FORM_ACTION_FRIENDLY_LABELS['SelectRow']).toBe('Select row')

    expect(formatFormActionSentence(f0.actions[0]!)).toBe('Set Package Name from Package_Name')
    expect(formatFormActionSentence(f0.actions[2]!)).toBe('Press Find')
    expect(formatFormActionSentence(f0.actions[3]!)).toBe('Select row 1')

    // Editable flags reflect FamilySchema + UNVERIFIED_WIRE_SPELLINGS
    expect(view.editableFlags.formActionCommand).toBe(false)
    expect(view.editableFlags.appOID).toBe(true)
    expect(view.editableFlags.actionControlId).toBe(true)
    expect(view.editableFlags.actionValue).toBe(true)
  })

  it('AT2: reads flat Form Request via FamilySchema and patches only existing flat paths with zero serviceRequestSteps fabrication and zero no-op deltas', () => {
    const flat = flatFixture()
    const schema = getFamilySchema('form_request')
    expect(
      schemaFieldPath(
        schema.fields.find((f) => f.id === 'actions')!,
        flat,
      ),
    ).toEqual(['actions'])

    const view = readFormRequestModel(flat)
    expect(view.isFlat).toBe(true)
    expect(view.forms).toHaveLength(1)
    const step = view.forms[0]!
    expect(step.application).toBe('P4113')
    expect(step.formName).toBe('W4113A')
    expect(step.version).toBe('ZJDE0001')
    expect(step.actions).toHaveLength(1)
    expect(step.actions[0]?.controlId).toBe('1[20]')
    expect(step.actions[0]?.controlKey).toBe('controlId')
    expect(step.actions[0]?.action).toBe('SetControlValue')
    expect(step.actions[0]?.commandKey).toBe('command')
    expect(step.actions[0]?.value).toBe('M30')
    expect(step.actions[0]?.actionEditable).toBe(false)
    expect(step.actions[0]?.actionVerified).toBe(false)
    expect(view.editableFlags.formActionCommand).toBe(false)
    expect(formatFormActionSentence(step.actions[0]!)).toBe('Set 1[20] to M30')

    // No-op edits emit []
    expect(
      patchFormStepTarget(flat, 0, {
        application: 'P4113',
        formName: 'W4113A',
        version: 'ZJDE0001',
      }),
    ).toEqual([])
    expect(patchFormActionControl(flat, 0, 0, { controlId: '1[20]' })).toEqual([])
    expect(patchFormActionValue(flat, 0, 0, { kind: 'literal', value: 'M30' })).toEqual([])
    expect(patchFormActionMappedTo(flat, 0, 0, undefined)).toEqual([])

    // Single-leaf flat edits touch ONLY the existing flat path
    const p1 = applyWirePatches(flat, patchFormStepTarget(flat, 0, { application: 'P4114' }))
    expect(diffWireTrees(flat, p1).map((d) => d.path)).toEqual(['application'])
    expect(Object.hasOwn(p1, 'serviceRequestSteps')).toBe(false)
    expect(Object.hasOwn(p1, 'appOID')).toBe(false)

    const p2 = applyWirePatches(p1, patchFormStepTarget(p1, 0, { formName: 'W4114B' }))
    expect(diffWireTrees(p1, p2).map((d) => d.path)).toEqual(['formName'])

    const p3 = applyWirePatches(p2, patchFormStepTarget(p2, 0, { version: 'ZJDE0002' }))
    expect(diffWireTrees(p2, p3).map((d) => d.path)).toEqual(['version'])

    const p4 = applyWirePatches(p3, patchFormActionControl(p3, 0, 0, { controlId: '1[25]' }))
    expect(diffWireTrees(p3, p4).map((d) => d.path)).toEqual(['actions[0].controlId'])
    expect(
      Object.hasOwn(readWirePath(p4, ['actions', 0]).value as Record<string, unknown>, 'controlID'),
    ).toBe(false)

    const p5 = applyWirePatches(
      p4,
      patchFormActionValue(p4, 0, 0, { kind: 'literal', value: 'M40' }),
    )
    expect(diffWireTrees(p4, p5).map((d) => d.path)).toEqual(['actions[0].value'])
    expect(readWirePath(p5, ['actions', 0, 'command']).value).toBe('SetControlValue')

    const p6 = applyWirePatches(p5, patchFormActionMappedTo(p5, 0, 0, 'OutBranch'))
    expect(diffWireTrees(p5, p6).map((d) => d.path)).toEqual(['actions[0].mappedTo'])

    const p7 = applyWirePatches(p6, patchToggleReturnControl(p6, 0, '1[25]', true))
    expect(diffWireTrees(p6, p7).map((d) => d.path)).toEqual(['returnControlIDs'])

    // Flat action insert/move/delete stay inside actions[] without fabricating formActions or serviceRequestSteps
    const p8 = applyWirePatches(p7, patchInsertFormAction(p7, 0, { controlId: '12', title: 'OK' }))
    expect(Object.hasOwn(p8, 'serviceRequestSteps')).toBe(false)
    expect(Object.hasOwn(p8, 'formActions')).toBe(false)
    expect(readWirePath(p8, ['actions', 1]).value).toEqual({ controlId: '12', title: 'OK' })
    const p9 = applyWirePatches(p8, patchMoveFormAction(p8, 0, 1, 0))
    expect(readFormRequestModel(p9).forms[0]?.actions.map((a) => a.controlId)).toEqual([
      '12',
      '1[25]',
    ])
    const p10 = applyWirePatches(p9, patchDeleteFormAction(p9, 0, 0))
    expect(p10).toEqual(p7)

    // Step list mutations refuse to fabricate serviceRequestSteps on flat docs
    expect(patchInsertFormStep(flat, { appOID: 'P01012_W01012B' })).toEqual([])
    expect(patchMoveFormStep(flat, 0, 0)).toEqual([])
    expect(patchDeleteFormStep(flat, 0)).toEqual([])
  })

  it('AT3: surgically patches nested Sample 12 steps, actions, defaultValue shapes, interconnects, return controls, all 3 root flags, all 13 step flags, empty seed, and preserves opaque/vendor rows byte-for-byte', () => {
    const base = sample12Fixture()

    // Cross-check UNVERIFIED_WIRE_SPELLINGS guard
    expect(UNVERIFIED_WIRE_SPELLINGS.some((s) => s.componentId === 'form_request')).toBe(true)
    expect(isWirePathVerified('form_request', 'serviceRequestSteps[0].formActions[0].action')).toBe(
      false,
    )
    expect(isWirePathEditable('form_request', 'serviceRequestSteps[0].formActions[0].action')).toBe(
      false,
    )
    expect(isWirePathVerified('form_request', 'actions[0].command')).toBe(false)
    expect(isWirePathEditable('form_request', 'actions[0].command')).toBe(false)

    // Step target edits preserve 3-part appOID vs separate version
    const t0 = applyWirePatches(base, patchFormStepTarget(base, 0, { version: 'ZJDE0002' }))
    expect(diffWireTrees(base, t0).map((d) => d.path)).toEqual(['serviceRequestSteps[0].appOID'])
    expect(readWirePath(t0, ['serviceRequestSteps', 0, 'appOID']).value).toBe(
      'P01012_W01012B_ZJDE0002',
    )
    expect(readWirePath(t0, ['serviceRequestSteps', 0, 'version']).present).toBe(false)

    const t1 = applyWirePatches(t0, patchFormStepTarget(t0, 1, { version: 'ZJDE0003' }))
    expect(diffWireTrees(t0, t1).map((d) => d.path)).toEqual(['serviceRequestSteps[1].version'])
    expect(readWirePath(t1, ['serviceRequestSteps', 1, 'appOID']).value).toBe('P01012_W01012A')

    // Insert, move, delete form step
    const inserted = applyWirePatches(
      base,
      patchInsertFormStep(base, { appOID: 'P4113_W4113A_ZJDE0001', formTitle: 'Transfer' }),
    )
    expect(readFormRequestModel(inserted).forms).toHaveLength(4)
    expect(readFormRequestModel(inserted).forms[3]?.formTitle).toBe('Transfer')
    const moved = applyWirePatches(inserted, patchMoveFormStep(inserted, 3, 1))
    expect(readFormRequestModel(moved).forms[1]?.formTitle).toBe('Transfer')
    const deleted = applyWirePatches(moved, patchDeleteFormStep(moved, 1))
    expect(deleted).toEqual(base)

    // Action value edits preserve string defaultValue vs { literalValue, value } object defaultValue and leave unverified action untouched
    const editStrDef = applyWirePatches(
      base,
      patchFormActionValue(base, 0, 0, { kind: 'default', value: 'UPDATED_STR' }),
    )
    expect(diffWireTrees(base, editStrDef).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].formActions[0].defaultValue',
    ])
    expect(
      readWirePath(editStrDef, ['serviceRequestSteps', 0, 'formActions', 0, 'defaultValue']).value,
    ).toBe('UPDATED_STR')
    expect(
      readWirePath(editStrDef, ['serviceRequestSteps', 0, 'formActions', 0, 'action']).value,
    ).toBe('SetControlValue')

    const editObjDef = applyWirePatches(
      editStrDef,
      patchFormActionValue(editStrDef, 1, 0, { kind: 'default', value: 'UPDATED_OBJ' }),
    )
    expect(diffWireTrees(editStrDef, editObjDef).map((d) => d.path)).toEqual([
      'serviceRequestSteps[1].formActions[0].defaultValue.value',
    ])
    expect(
      readWirePath(editObjDef, ['serviceRequestSteps', 1, 'formActions', 0, 'defaultValue']).value,
    ).toEqual({ literalValue: true, value: 'UPDATED_OBJ' })
    expect(
      readWirePath(editObjDef, ['serviceRequestSteps', 1, 'formActions', 0, 'action']).value,
    ).toBe('SetControlValue')

    // Action control preserves controlID spelling; insert omits unverified action/command
    const editCtrl = applyWirePatches(
      base,
      patchFormActionControl(base, 0, 0, { controlId: '99', title: 'New Label' }),
    )
    expect(diffWireTrees(base, editCtrl).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].formActions[0].controlID',
      'serviceRequestSteps[0].formActions[0].title',
    ])
    const insAct = applyWirePatches(
      base,
      patchInsertFormAction(base, 2, { controlId: '20', input: 'Memo' }),
    )
    const insertedActionRow = readWirePath(insAct, ['serviceRequestSteps', 2, 'formActions', 0])
      .value as Record<string, unknown>
    expect(insertedActionRow).toEqual({ controlID: '20', input: 'Memo' })
    expect(Object.hasOwn(insertedActionRow, 'action')).toBe(false)
    expect(Object.hasOwn(insertedActionRow, 'command')).toBe(false)

    // Interconnects: insert, edit field, delete
    const icIns = applyWirePatches(
      base,
      patchInsertFormInterconnect(base, 0, { id: '1', value: 'AN8_VAL' }),
    )
    expect(readFormRequestModel(icIns).forms[0]?.interconnects).toHaveLength(1)
    const icEdit = applyWirePatches(
      icIns,
      patchFormInterconnectField(icIns, 0, 0, 'value', 'AN8_NEXT'),
    )
    expect(diffWireTrees(icIns, icEdit).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].formInterconnects[0].value',
    ])
    const icDel = applyWirePatches(icEdit, patchDeleteFormInterconnect(icEdit, 0, 0))
    expect(readFormRequestModel(icDel).forms[0]?.interconnects).toEqual([])

    // Return controls toggle on/off and zero-delta no-op
    const ret1 = applyWirePatches(base, patchToggleReturnControl(base, 0, '54', true))
    expect(diffWireTrees(base, ret1).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].returnControlIDs',
    ])
    expect(patchToggleReturnControl(ret1, 0, '54', true)).toEqual([])
    const ret2 = applyWirePatches(ret1, patchToggleReturnControl(ret1, 0, '1[19]', true))
    expect(readFormRequestModel(ret2).forms[0]?.returnControlIds).toEqual(['54', '1[19]'])
    const ret3 = applyWirePatches(ret2, patchToggleReturnControl(ret2, 0, '54', false))
    expect(readFormRequestModel(ret3).forms[0]?.returnControlIDs).toBe('1[19]')
    const ret4 = applyWirePatches(ret3, patchToggleReturnControl(ret3, 0, '1[19]', false))
    expect(ret4).toEqual(base)

    // All 3 root flags and all 13 per-form step flags
    assertRootAndStepFlags(base)

    // Empty seed {} inserts native serviceRequestSteps[] cleanly
    const seeded = applyWirePatches(
      {},
      patchInsertFormStep({}, { appOID: 'P01012_W01012B_ZJDE0001', formTitle: 'Addresses' }),
    )
    expect(seeded).toEqual({
      serviceRequestSteps: [
        {
          type: 'formRequest',
          appOID: 'P01012_W01012B_ZJDE0001',
          formTitle: 'Addresses',
          formActions: [],
        },
      ],
    })
    assertNoFlatRootShadows(seeded)

    // Opaque rows, extra vendor keys, and malformed serviceRequestSteps: [null]
    assertOpaqueAndMalformed()
  })

  it('AT4: summarizeFormMoreOptions returns only active facts with zero false or zero-count entries', () => {
    const view = readFormRequestModel({
      name: 'SREQ_Flags',
      appStack: false,
      bypassER: false,
      returnFromAllForms: false,
      serviceRequestSteps: [
        {
          type: 'formRequest',
          appOID: 'P01012_W01012B_ZJDE0001',
          turboMode: true,
          stopOnWarning: true,
          forceUpdate: false,
          allowCache: false,
          pageSize: 0,
          maxPageSize: 0,
          cacheTime: 0,
          outputType: '',
          queryObjectName: '',
          formActions: [],
        },
      ],
    })

    const facts = summarizeFormMoreOptions(view, 0)
    expect(factTexts(facts)).toEqual(['Turbo mode', 'Stop on warnings'])
    expect(summaryText(facts)).toBe('Turbo mode · Stop on warnings')

    // All flags false/zero/blank/absent produce []
    const quiet = readFormRequestModel({
      serviceRequestSteps: [
        {
          type: 'formRequest',
          appOID: 'P01012_W01012B_ZJDE0001',
          turboMode: false,
          stopOnWarning: false,
          pageSize: 0,
          maxPageSize: 0,
          cacheTime: 0,
          outputType: '   ',
          queryObjectName: '',
        },
      ],
    })
    expect(summarizeFormMoreOptions(quiet, 0)).toEqual([])
  })

  it('AT5: handles edge shapes cleanly (string numeric preservation, comma returnControlIDs, action value modes, sentence variants, interconnect object defaultValue, malformed containers, and root flag summaries)', () => {
    // String-typed numeric step flags preserved as strings; comma returnControlIDs preserved as comma
    const strFlags: Record<string, unknown> = {
      name: 'FR_Edge',
      appStack: true,
      bypassER: true,
      returnFromAllForms: true,
      serviceRequestSteps: [
        {
          type: 'formRequest',
          appOID: 'P4113_W4113A_ZJDE0001',
          returnControlIDs: '14,28',
          pageSize: '25',
          maxPageSize: '500',
          cacheTime: '60',
          allowCache: true,
          outputType: 'GRID_DATA',
          queryObjectName: 'QRY_1',
          bypassFormServiceEREvent: true,
          enableAsyncEvents: true,
          turboMode: true,
          stopOnWarning: true,
          forceUpdate: true,
          excludeSummaryRow: true,
          repeatingForm: true,
          formActions: [
            { action: 'SetQBEValue', controlID: '1[20]', title: 'Item', input: 'LITM' },
            { action: 'SetGridCellValue', controlID: '1[30]', title: 'Qty', value: '5' },
            { action: 'SelectRow', controlID: '1.2' },
            { action: 'UnSelectRow', controlID: '1.1' },
            { action: 'SelectAllRows', controlID: '1' },
            { action: 'UnSelectAllRows', controlID: '1' },
            { action: 'SelectRow', controlID: '1', input: 'RowIdx' },
            { action: 'CustomVerb', controlID: '99' },
          ],
          formInterconnects: [
            {
              id: '1',
              name: 'AN8',
              value: '1001',
              defaultValue: { literalValue: true, value: 'D1' },
            },
          ],
        },
      ],
    }

    const v = readFormRequestModel(strFlags)
    const s0 = v.forms[0]!
    expect(s0.returnControlIds).toEqual(['14', '28'])
    expect(s0.flags.pageSize).toBe(25)
    expect(s0.flags.maxPageSize).toBe(500)
    expect(s0.flags.cacheTime).toBe(60)
    expect(s0.interconnects[0]?.defaultValue).toBe('D1')

    // Sentence formatting across all action types
    expect(formatFormActionSentence(s0.actions[0]!)).toBe('Set filter Item from LITM')
    expect(formatFormActionSentence(s0.actions[1]!)).toBe('Set Qty to 5')
    expect(formatFormActionSentence(s0.actions[2]!)).toBe('Select row 3')
    expect(formatFormActionSentence(s0.actions[3]!)).toBe('Unselect row 2')
    expect(formatFormActionSentence(s0.actions[4]!)).toBe('Select all rows')
    expect(formatFormActionSentence(s0.actions[5]!)).toBe('Unselect all rows')
    expect(formatFormActionSentence(s0.actions[6]!)).toBe('Select row from RowIdx')
    expect(formatFormActionSentence(s0.actions[7]!)).toBe('CustomVerb 99')

    // All 3 root + all 13 step flags summarized when active, including Cached (60s)
    const allFacts = factTexts(summarizeFormMoreOptions(v, 0))
    expect(allFacts).toContain('Keep forms open')
    expect(allFacts).toContain('Skip event rules')
    expect(allFacts).toContain('Return values from every form')
    expect(allFacts).toContain('Skip form service event')
    expect(allFacts).toContain('Async events')
    expect(allFacts).toContain('Turbo mode')
    expect(allFacts).toContain('Stop on warnings')
    expect(allFacts).toContain('Force update')
    expect(allFacts).toContain('No summary row')
    expect(allFacts).toContain('Repeating form')
    expect(allFacts).toContain('Page size 25')
    expect(allFacts).toContain('Max 500 rows')
    expect(allFacts).toContain('GRID_DATA')
    expect(allFacts).toContain('Query QRY_1')
    expect(allFacts).toContain('Cached (60s)')
    // Out-of-range step still returns active root facts
    expect(factTexts(summarizeFormMoreOptions(v, 9))).toEqual([
      'Keep forms open',
      'Skip event rules',
      'Return values from every form',
    ])

    // String-typed numeric preservation on edit & clear on undefined
    const editedMax = applyWirePatches(strFlags, patchFormStepFlag(strFlags, 0, 'maxPageSize', 750))
    expect(readWirePath(editedMax, ['serviceRequestSteps', 0, 'maxPageSize']).value).toBe('750')
    const clearedFlag = applyWirePatches(
      editedMax,
      patchFormStepFlag(editedMax, 0, 'maxPageSize', undefined),
    )
    expect(readWirePath(clearedFlag, ['serviceRequestSteps', 0, 'maxPageSize']).present).toBe(false)

    // Comma delimiter preserved in returnControlIDs
    const addedRet = applyWirePatches(strFlags, patchToggleReturnControl(strFlags, 0, '34', true))
    expect(readWirePath(addedRet, ['serviceRequestSteps', 0, 'returnControlIDs']).value).toBe(
      '14,28,34',
    )
    expect(patchToggleReturnControl(strFlags, 0, '   ', true)).toEqual([])

    // Action value update modes: input, clear, default with literalValue, literal on object default
    const inEdit = applyWirePatches(
      strFlags,
      patchFormActionValue(strFlags, 0, 0, { kind: 'input', input: 'ITM2' }),
    )
    expect(diffWireTrees(strFlags, inEdit).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].formActions[0].input',
    ])
    const inClear = applyWirePatches(inEdit, patchFormActionValue(inEdit, 0, 0, { kind: 'clear' }))
    expect(
      readWirePath(inClear, ['serviceRequestSteps', 0, 'formActions', 0, 'input']).present,
    ).toBe(false)
    const defObjNew = applyWirePatches(
      inClear,
      patchFormActionValue(inClear, 0, 0, { kind: 'default', value: 'DEF1', literalValue: true }),
    )
    expect(
      readWirePath(defObjNew, ['serviceRequestSteps', 0, 'formActions', 0, 'defaultValue']).value,
    ).toEqual({
      literalValue: true,
      value: 'DEF1',
    })
    const defLitToggle = applyWirePatches(
      defObjNew,
      patchFormActionValue(defObjNew, 0, 0, {
        kind: 'default',
        value: 'DEF2',
        literalValue: false,
      }),
    )
    expect(
      readWirePath(defLitToggle, ['serviceRequestSteps', 0, 'formActions', 0, 'defaultValue'])
        .value,
    ).toEqual({
      literalValue: false,
      value: 'DEF2',
    })
    const litOnObjDef = applyWirePatches(
      defLitToggle,
      patchFormActionValue(defLitToggle, 0, 0, { kind: 'literal', value: 'DEF3' }),
    )
    expect(diffWireTrees(defLitToggle, litOnObjDef).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].formActions[0].defaultValue.value',
    ])

    // Interconnect object defaultValue preserved & clear via undefined
    const icObj = applyWirePatches(
      strFlags,
      patchFormInterconnectField(strFlags, 0, 0, 'defaultValue', 'D2'),
    )
    expect(diffWireTrees(strFlags, icObj).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].formInterconnects[0].defaultValue.value',
    ])
    const icCleared = applyWirePatches(
      icObj,
      patchFormInterconnectField(icObj, 0, 0, 'name', undefined),
    )
    expect(
      readWirePath(icCleared, ['serviceRequestSteps', 0, 'formInterconnects', 0, 'name']).present,
    ).toBe(false)

    // Root flag clear via undefined & flat target with appOID split + formTitle
    const clearedRoot = applyWirePatches(
      strFlags,
      patchFormRootFlag(strFlags, 'appStack', undefined),
    )
    expect(readWirePath(clearedRoot, ['appStack']).present).toBe(false)
    const flatWithOid = applyWirePatches(
      flatFixture(),
      patchFormStepTarget(flatFixture(), 0, {
        appOID: 'P4210_W4210A_ZJDE0002',
        formTitle: 'Orders',
      }),
    )
    expect(flatWithOid['application']).toBe('P4210')
    expect(flatWithOid['formName']).toBe('W4210A')
    expect(flatWithOid['version']).toBe('ZJDE0002')
    expect(flatWithOid['formTitle']).toBe('Orders')
    expect(Object.hasOwn(flatWithOid, 'serviceRequestSteps')).toBe(false)

    // Nested step direct appOID + formTitle set/clear, insert at index 0, malformed non-array container
    const directOid = applyWirePatches(
      strFlags,
      patchFormStepTarget(strFlags, 0, { appOID: 'P01012_W01012B', formTitle: 'Addresses' }),
    )
    expect(readWirePath(directOid, ['serviceRequestSteps', 0, 'appOID']).value).toBe(
      'P01012_W01012B',
    )
    expect(readWirePath(directOid, ['serviceRequestSteps', 0, 'formTitle']).value).toBe('Addresses')
    const ins0 = applyWirePatches(
      directOid,
      patchInsertFormStep(directOid, { appOID: 'P0001_W0001A' }, 0),
    )
    expect(readFormRequestModel(ins0).forms[0]?.appOID).toBe('P0001_W0001A')

    // Malformed non-array serviceRequestSteps refuses step insert cleanly
    const badSteps: Record<string, unknown> = { serviceRequestSteps: 'not-an-array' }
    expect(patchInsertFormStep(badSteps, { appOID: 'P1_W1' })).toEqual([])
    // Malformed serviceRequestSteps: [null] alongside flat application edits flat application cleanly
    const nullWithFlat: Record<string, unknown> = {
      name: 'FR_NullFlat',
      application: 'P4113',
      serviceRequestSteps: [null],
    }
    const editedNullFlat = applyWirePatches(
      nullWithFlat,
      patchFormStepTarget(nullWithFlat, 0, { application: 'P4114' }),
    )
    expect(diffWireTrees(nullWithFlat, editedNullFlat).map((d) => d.path)).toEqual(['application'])
    expect(editedNullFlat['serviceRequestSteps']).toEqual([null])
  })
})
