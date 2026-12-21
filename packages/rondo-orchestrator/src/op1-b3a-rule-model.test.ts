import { describe, expect, it } from 'vite-plus/test'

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
import {
  formatRuleConditionSentence,
  patchDeleteRuleCondition,
  patchDeleteRuleScriptInput,
  patchInsertRuleCondition,
  patchInsertRuleScriptInput,
  patchMoveRuleCondition,
  patchRuleConditionLiteral,
  patchRuleConditionValue1,
  patchRuleConditionValue2,
  patchRuleGroovyMethod,
  patchRuleMatchType,
  patchRuleScriptInputField,
  patchRuleScriptLanguage,
  planRuleModeSwitch,
  readRuleEditorModel,
  RULE_COMPARE_TYPE_LABELS,
  type RuleConditionView,
} from './rule-editor-model.ts'

function sample15Fixture(): Record<string, unknown> {
  return {
    name: 'RULE_CreditCheck',
    omwObjectName: 'RULE_15JDE',
    shortDesc: 'Check credit limit',
    productCode: '42',
    matchType: 'MATCH_ALL',
    scriptLanguage: 'groovy',
    studioVersion: '9.2.26.2',
    conditions: [
      {
        operator: '>',
        type: 'Numeric',
        value1: { value: 'OrderAmount' },
        value2: { literalValue: true, type: 'Numeric', value: '10000' },
      },
    ],
  }
}

function flatAliasedFixture(): Record<string, unknown> {
  return {
    name: 'R_Flat',
    matchType: 'matchAll',
    customGroovy: true,
    groovy: 'return true',
    conditions: [{ left: 'A', operator: '==', right: 'B' }],
  }
}

function nativeScriptFixture(): Record<string, unknown> {
  return {
    name: 'RULE_ScriptCheck',
    customGroovy: true,
    scriptLanguage: 'groovy',
    groovyMethod: 'return true',
    attributesToSet: [{ name: 'in1', input: 'Var1', defaultValue: { value: '0' } }],
  }
}

function assertNoNativeShadowKeys(doc: Readonly<Record<string, unknown>>): void {
  expect(Object.hasOwn(doc, 'scriptBody'), 'unexpected shadow scriptBody key').toBe(false)
  expect(Object.hasOwn(doc, 'groovy'), 'unexpected shadow groovy key').toBe(false)
  const conditions = doc['conditions']
  if (Array.isArray(conditions)) {
    for (const [idx, item] of conditions.entries()) {
      if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>
        expect(Object.hasOwn(rec, 'left'), `unexpected flat left on conditions[${idx}]`).toBe(false)
        expect(Object.hasOwn(rec, 'right'), `unexpected flat right on conditions[${idx}]`).toBe(
          false,
        )
        expect(Object.hasOwn(rec, 'literal'), `unexpected flat literal on conditions[${idx}]`).toBe(
          false,
        )
      }
    }
  }
}

describe('op1-b3a pure Rule model and FamilySchema-resolved WirePatch builders', () => {
  it('AT1: reads Sample 15 native Rule fixture, detects conditions mode, exposes read-only operator/type flags, and formats sentence summary', () => {
    const raw = sample15Fixture()
    const view = readRuleEditorModel(raw)

    expect(view.mode).toBe('conditions')
    expect(view.matchType).toBe('MATCH_ALL')
    expect(view.customGroovy).toBeUndefined()
    expect(view.scriptLanguage).toBe('groovy')
    expect(view.groovyMethod).toBe('')
    expect(view.scriptKey).toBe('groovyMethod')
    expect(view.scriptInputs).toEqual([])
    expect(view.conditions).toHaveLength(1)

    const c0 = view.conditions[0]!
    expect(c0.index).toBe(0)
    expect(c0.rawIndex).toBe(0)
    expect(c0.wirePath).toEqual(['conditions', 0])
    expect(c0.value1).toBe('OrderAmount')
    expect(c0.value1Path).toEqual(['value1', 'value'])
    expect(c0.operator).toBe('>')
    expect(c0.type).toBe('Numeric')
    expect(c0.typeLabel).toBe('Number')
    expect(c0.value2).toBe('10000')
    expect(c0.value2Path).toEqual(['value2', 'value'])
    expect(c0.value2Literal).toBe(true)
    expect(c0.value2Type).toBe('Numeric')
    expect(c0.isFlatAlias).toBe(false)
    expect(formatRuleConditionSentence(c0)).toBe('OrderAmount > 10000')

    // Compare type labels follow §6.4
    expect(RULE_COMPARE_TYPE_LABELS).toEqual({
      String: 'Text',
      Numeric: 'Number',
      Date: 'Date',
      Boolean: 'True or false',
    })

    // Read-only flags backed directly by FamilySchema + UNVERIFIED_WIRE_SPELLINGS
    expect(c0.operatorEditable).toBe(isWirePathEditable('rule', 'conditions[0].operator'))
    expect(c0.operatorVerified).toBe(isWirePathVerified('rule', 'conditions[0].operator'))
    expect(c0.operatorEditable).toBe(false)
    expect(c0.operatorVerified).toBe(false)

    expect(c0.typeEditable).toBe(isWirePathEditable('rule', 'conditions[0].type'))
    expect(c0.typeVerified).toBe(isWirePathVerified('rule', 'conditions[0].type'))
    expect(c0.typeEditable).toBe(false)
    expect(c0.typeVerified).toBe(false)

    expect(view.editableFlags.conditionOperator).toBe(false)
    expect(view.editableFlags.conditionOperatorVerified).toBe(false)
    expect(view.editableFlags.conditionType).toBe(false)
    expect(view.editableFlags.conditionTypeVerified).toBe(false)
    expect(view.editableFlags.matchType).toBe(true)
    expect(view.editableFlags.customGroovy).toBe(true)
    expect(view.editableFlags.scriptLanguage).toBe(true)
    expect(view.editableFlags.groovyMethod).toBe(true)
    expect(view.editableFlags.conditionValue1).toBe(true)
    expect(view.editableFlags.conditionValue2).toBe(true)
    expect(view.editableFlags.conditionLiteral).toBe(true)
    expect(view.editableFlags.conditionValue2Type).toBe(true)

    const ruleGate = UNVERIFIED_WIRE_SPELLINGS.find((spec) => spec.componentId === 'rule')
    expect(ruleGate?.wirePaths).toEqual(['conditions[].operator', 'conditions[].type'])
  })

  it('AT2: surgically patches native conditions, flat/aliased groovy and matchType casing in place, preserves opaque rows byte-for-byte, and emits [] on no-ops', () => {
    const sample15 = sample15Fixture()

    // Native value1 / value2 / literalValue / value2.type edits — zero flat left/right writes
    const pV1 = patchRuleConditionValue1(sample15, 0, 'CreditTotal')
    const afterV1 = applyWirePatches(sample15, pV1)
    expect(diffWireTrees(sample15, afterV1).map((d) => d.path)).toEqual([
      'conditions[0].value1.value',
    ])
    expect(patchRuleConditionValue1(afterV1, 0, 'CreditTotal')).toEqual([])
    assertNoNativeShadowKeys(afterV1)

    const pV2 = patchRuleConditionValue2(afterV1, 0, '25000', 'String')
    const afterV2 = applyWirePatches(afterV1, pV2)
    expect(diffWireTrees(afterV1, afterV2).map((d) => d.path)).toEqual([
      'conditions[0].value2.type',
      'conditions[0].value2.value',
    ])
    expect(patchRuleConditionValue2(afterV2, 0, '25000', 'String')).toEqual([])
    expect(patchRuleConditionValue2(afterV2, 0, '25000')).toEqual([])

    const pLit = patchRuleConditionLiteral(afterV2, 0, false)
    const afterLit = applyWirePatches(afterV2, pLit)
    expect(diffWireTrees(afterV2, afterLit).map((d) => d.path)).toEqual([
      'conditions[0].value2.literalValue',
    ])
    expect(patchRuleConditionLiteral(afterLit, 0, false)).toEqual([])

    // Unverified operator and type stay completely untouched
    expect(readWirePath(afterLit, ['conditions', 0, 'operator']).value).toBe('>')
    expect(readWirePath(afterLit, ['conditions', 0, 'type']).value).toBe('Numeric')
    assertNoNativeShadowKeys(afterLit)

    // matchType preserves UPPER_SNAKE casing on native record and emits [] on no-op
    expect(patchRuleMatchType(sample15, 'MATCH_ALL')).toEqual([])
    expect(patchRuleMatchType(sample15, 'matchAll')).toEqual([])
    const matchAny = applyWirePatches(sample15, patchRuleMatchType(sample15, 'matchAny'))
    expect(diffWireTrees(sample15, matchAny).map((d) => d.path)).toEqual(['matchType'])
    expect(matchAny['matchType']).toBe('MATCH_ANY')
    expect(patchRuleMatchType(matchAny, 'MATCH_ANY')).toEqual([])

    // Insert, move, delete conditions on native record without writing left/right/operator/type
    const inserted = applyWirePatches(
      sample15,
      patchInsertRuleCondition(sample15, {
        value1: 'HoldCode',
        value2: '',
        value2Literal: true,
        value2Type: 'String',
      }),
    )
    expect(readRuleEditorModel(inserted).conditions).toHaveLength(2)
    expect(readWirePath(inserted, ['conditions', 1]).value).toEqual({
      value1: { value: 'HoldCode' },
      value2: { literalValue: true, type: 'String', value: '' },
    })
    assertNoNativeShadowKeys(inserted)

    const moved = applyWirePatches(inserted, patchMoveRuleCondition(inserted, 1, 0))
    expect(readRuleEditorModel(moved).conditions.map((c) => c.value1)).toEqual([
      'HoldCode',
      'OrderAmount',
    ])
    expect(patchMoveRuleCondition(moved, 0, 0)).toEqual([])
    expect(patchMoveRuleCondition(moved, 0, 99)).toEqual([])

    const deleted = applyWirePatches(moved, patchDeleteRuleCondition(moved, 0))
    expect(readRuleEditorModel(deleted).conditions.map((c) => c.value1)).toEqual(['OrderAmount'])
    expect(patchDeleteRuleCondition(deleted, 5)).toEqual([])

    // Flat/aliased Rule fixture
    const flat = flatAliasedFixture()
    const flatView = readRuleEditorModel(flat)
    expect(flatView.mode).toBe('script')
    expect(flatView.matchType).toBe('matchAll')
    expect(flatView.groovyMethod).toBe('return true')
    expect(flatView.scriptKey).toBe('groovy')
    expect(flatView.conditions).toHaveLength(1)
    expect(flatView.conditions[0]?.value1).toBe('A')
    expect(flatView.conditions[0]?.operator).toBe('==')
    expect(flatView.conditions[0]?.value2).toBe('B')
    expect(flatView.conditions[0]?.isFlatAlias).toBe(true)
    expect(formatRuleConditionSentence(flatView.conditions[0]!)).toBe('A == B')

    // Verify FamilySchema resolves groovy alias directly
    const schema = getFamilySchema('rule')
    const groovySpec = schema.fields.find((f) => f.id === 'groovyScript')!
    expect(schemaFieldPath(groovySpec, flat)).toEqual(['groovy'])

    // Aliased groovy edits in place without fabricating groovyMethod or scriptBody
    const flatScriptNext = applyWirePatches(flat, patchRuleGroovyMethod(flat, 'return A == B'))
    expect(diffWireTrees(flat, flatScriptNext).map((d) => d.path)).toEqual(['groovy'])
    expect(flatScriptNext['groovy']).toBe('return A == B')
    expect(Object.hasOwn(flatScriptNext, 'groovyMethod')).toBe(false)
    expect(Object.hasOwn(flatScriptNext, 'scriptBody')).toBe(false)
    expect(patchRuleGroovyMethod(flatScriptNext, 'return A == B')).toEqual([])

    // matchType preserves camelCase on flat fixture
    expect(patchRuleMatchType(flat, 'MATCH_ALL')).toEqual([])
    const flatMatchNext = applyWirePatches(flat, patchRuleMatchType(flat, 'MATCH_ANY'))
    expect(diffWireTrees(flat, flatMatchNext).map((d) => d.path)).toEqual(['matchType'])
    expect(flatMatchNext['matchType']).toBe('matchAny')

    // Flat condition edits left/right in place without fabricating sibling value1/value2
    const flatLeftNext = applyWirePatches(flat, patchRuleConditionValue1(flat, 0, 'X'))
    expect(diffWireTrees(flat, flatLeftNext).map((d) => d.path)).toEqual(['conditions[0].left'])
    expect(
      Object.hasOwn((flatLeftNext['conditions'] as Record<string, unknown>[])[0]!, 'value1'),
    ).toBe(false)
    const flatRightNext = applyWirePatches(
      flatLeftNext,
      patchRuleConditionValue2(flatLeftNext, 0, 'Y', 'String'),
    )
    expect(diffWireTrees(flatLeftNext, flatRightNext).map((d) => d.path)).toEqual([
      'conditions[0].right',
    ])
    expect(
      Object.hasOwn((flatRightNext['conditions'] as Record<string, unknown>[])[0]!, 'value2'),
    ).toBe(false)

    // Opaque / malformed condition items stay byte-for-byte intact
    const opaque: Record<string, unknown> = {
      name: 'RULE_Opaque',
      vendorRoot: { keep: 1 },
      matchType: 'MATCH_ALL',
      conditions: [
        null,
        {
          operator: '>',
          type: 'Numeric',
          vendorCondTag: 'keep-me',
          value1: { value: 'OrderAmount', vendorV1: true },
          value2: { literalValue: true, type: 'Numeric', value: '500', vendorV2: 7 },
        },
        'opaque-token',
      ],
    }
    const opaqueView = readRuleEditorModel(opaque)
    expect(opaqueView.conditions).toHaveLength(1)
    expect(opaqueView.conditions[0]!.index).toBe(0)
    expect(opaqueView.conditions[0]!.rawIndex).toBe(1)
    expect(opaqueView.conditions[0]!.wirePath).toEqual(['conditions', 1])
    expect(opaqueView.conditions[0]!.operatorEditable).toBe(false)
    expect(opaqueView.conditions[0]!.typeEditable).toBe(false)

    const opaqueEdited = applyWirePatches(opaque, patchRuleConditionValue2(opaque, 0, '999'))
    expect(diffWireTrees(opaque, opaqueEdited).map((d) => d.path)).toEqual([
      'conditions[1].value2.value',
    ])
    expect(readWirePath(opaqueEdited, ['conditions', 0]).value).toBeNull()
    expect(readWirePath(opaqueEdited, ['conditions', 2]).value).toBe('opaque-token')
    expect(readWirePath(opaqueEdited, ['conditions', 1, 'vendorCondTag']).value).toBe('keep-me')
    expect(readWirePath(opaqueEdited, ['conditions', 1, 'value1', 'vendorV1']).value).toBe(true)
    expect(readWirePath(opaqueEdited, ['conditions', 1, 'value2', 'vendorV2']).value).toBe(7)
    expect(readWirePath(opaqueEdited, ['vendorRoot', 'keep']).value).toBe(1)

    const opaqueInserted = applyWirePatches(
      opaque,
      patchInsertRuleCondition(opaque, { value1: 'Status', value2: 'OK' }, 0),
    )
    expect(readWirePath(opaqueInserted, ['conditions', 0]).value).toBeNull()
    expect(readWirePath(opaqueInserted, ['conditions', 1, 'value1', 'value']).value).toBe('Status')
    expect(readWirePath(opaqueInserted, ['conditions', 2, 'value1', 'value']).value).toBe(
      'OrderAmount',
    )
    expect(readWirePath(opaqueInserted, ['conditions', 3]).value).toBe('opaque-token')

    const opaqueDeleted = applyWirePatches(opaque, patchDeleteRuleCondition(opaque, 0))
    expect(opaqueDeleted['conditions']).toEqual([null, 'opaque-token'])
  })

  it('AT3: patches native Script mode scriptLanguage, groovyMethod, and attributesToSet[] directly with zero shadow scriptBody writes', () => {
    const raw = nativeScriptFixture()
    const view = readRuleEditorModel(raw)

    expect(view.mode).toBe('script')
    expect(view.customGroovy).toBe(true)
    expect(view.scriptLanguage).toBe('groovy')
    expect(view.groovyMethod).toBe('return true')
    expect(view.scriptKey).toBe('groovyMethod')
    expect(view.scriptInputs).toEqual([
      {
        index: 0,
        rawIndex: 0,
        wirePath: ['attributesToSet', 0],
        name: 'in1',
        input: 'Var1',
        defaultValue: '0',
        defaultValueShape: 'object',
      },
    ])

    // Patch scriptLanguage
    expect(patchRuleScriptLanguage(raw, 'groovy')).toEqual([])
    const langNext = applyWirePatches(raw, patchRuleScriptLanguage(raw, 'jruby'))
    expect(diffWireTrees(raw, langNext).map((d) => d.path)).toEqual(['scriptLanguage'])
    expect(langNext['scriptLanguage']).toBe('jruby')
    assertNoNativeShadowKeys(langNext)

    const langCleared = applyWirePatches(langNext, patchRuleScriptLanguage(langNext, ''))
    expect(diffWireTrees(langNext, langCleared).map((d) => d.path)).toEqual(['scriptLanguage'])
    expect(Object.hasOwn(langCleared, 'scriptLanguage')).toBe(false)
    expect(patchRuleScriptLanguage(langCleared, undefined)).toEqual([])

    // Patch groovyMethod on native record AND on empty new record — zero shadow scriptBody
    expect(patchRuleGroovyMethod(raw, 'return true')).toEqual([])
    const scriptNext = applyWirePatches(raw, patchRuleGroovyMethod(raw, 'return in1 > 0'))
    expect(diffWireTrees(raw, scriptNext).map((d) => d.path)).toEqual(['groovyMethod'])
    expect(scriptNext['groovyMethod']).toBe('return in1 > 0')
    assertNoNativeShadowKeys(scriptNext)

    const brandNew: Record<string, unknown> = {}
    expect(patchRuleGroovyMethod(brandNew, '')).toEqual([])
    const seededScript = applyWirePatches(brandNew, patchRuleGroovyMethod(brandNew, 'return true'))
    expect(diffWireTrees(brandNew, seededScript).map((d) => d.path)).toEqual(['groovyMethod'])
    expect(seededScript['groovyMethod']).toBe('return true')
    assertNoNativeShadowKeys(seededScript)

    // Patch script inputs: insert, edit name/input/defaultValue, delete
    const withSecond = applyWirePatches(
      raw,
      patchInsertRuleScriptInput(raw, { name: 'in2', input: 'Var2', defaultValue: '42' }),
    )
    expect(readRuleEditorModel(withSecond).scriptInputs).toHaveLength(2)
    expect(readWirePath(withSecond, ['attributesToSet', 1]).value).toEqual({
      name: 'in2',
      input: 'Var2',
      defaultValue: { value: '42' },
    })
    assertNoNativeShadowKeys(withSecond)

    const editedName = applyWirePatches(
      withSecond,
      patchRuleScriptInputField(withSecond, 0, 'name', 'amount'),
    )
    expect(diffWireTrees(withSecond, editedName).map((d) => d.path)).toEqual([
      'attributesToSet[0].name',
    ])
    expect(patchRuleScriptInputField(editedName, 0, 'name', 'amount')).toEqual([])

    const editedInput = applyWirePatches(
      editedName,
      patchRuleScriptInputField(editedName, 0, 'input', 'OrderAmount'),
    )
    expect(diffWireTrees(editedName, editedInput).map((d) => d.path)).toEqual([
      'attributesToSet[0].input',
    ])

    const editedDef = applyWirePatches(
      editedInput,
      patchRuleScriptInputField(editedInput, 0, 'defaultValue', '100'),
    )
    expect(diffWireTrees(editedInput, editedDef).map((d) => d.path)).toEqual([
      'attributesToSet[0].defaultValue.value',
    ])
    expect(patchRuleScriptInputField(editedDef, 0, 'defaultValue', '100')).toEqual([])

    const clearedDef = applyWirePatches(
      editedDef,
      patchRuleScriptInputField(editedDef, 0, 'defaultValue', undefined),
    )
    expect(diffWireTrees(editedDef, clearedDef).map((d) => d.path)).toEqual([
      'attributesToSet[0].defaultValue',
    ])
    expect(patchRuleScriptInputField(clearedDef, 0, 'defaultValue', '')).toEqual([])
    const recreatedDef = applyWirePatches(
      clearedDef,
      patchRuleScriptInputField(clearedDef, 0, 'defaultValue', '7'),
    )
    expect(readWirePath(recreatedDef, ['attributesToSet', 0, 'defaultValue']).value).toEqual({
      value: '7',
    })

    const afterDel = applyWirePatches(recreatedDef, patchDeleteRuleScriptInput(recreatedDef, 0))
    expect(readRuleEditorModel(afterDel).scriptInputs.map((i) => i.name)).toEqual(['in2'])
    expect(patchDeleteRuleScriptInput(afterDel, 9)).toEqual([])
    assertNoNativeShadowKeys(afterDel)
  })

  it('AT4: plans Rule mode switches with confirmation + plain-language discard summary when populated and no confirmation when empty', () => {
    // 2 conditions -> Script requires confirmation and clears conditions
    const twoConds: Record<string, unknown> = {
      name: 'RULE_TwoConds',
      matchType: 'MATCH_ALL',
      scriptLanguage: 'groovy',
      conditions: [
        {
          operator: '>',
          type: 'Numeric',
          value1: { value: 'OrderAmount' },
          value2: { literalValue: true, type: 'Numeric', value: '10000' },
        },
        {
          operator: '==',
          type: 'String',
          value1: { value: 'HoldCode' },
          value2: { literalValue: true, type: 'String', value: '' },
        },
      ],
    }

    const toScript = planRuleModeSwitch(twoConds, 'script')
    expect(toScript.currentMode).toBe('conditions')
    expect(toScript.nextMode).toBe('script')
    expect(toScript.currentLabel).toBe('Conditions')
    expect(toScript.nextLabel).toBe('Script')
    expect(toScript.needsConfirmation).toBe(true)
    expect(toScript.discardSummary).toBe('The 2 saved conditions will be removed')
    expect(toScript.patches).toEqual([
      { op: 'set', path: ['customGroovy'], value: true },
      { op: 'clear', path: ['conditions'] },
    ])
    const switchedToScript = applyWirePatches(twoConds, toScript.patches)
    expect(readRuleEditorModel(switchedToScript).mode).toBe('script')
    expect(readRuleEditorModel(switchedToScript).conditions).toEqual([])
    assertNoNativeShadowKeys(switchedToScript)

    // 1 condition -> Script uses singular grammar
    const oneCondPlan = planRuleModeSwitch(sample15Fixture(), 'script')
    expect(oneCondPlan.needsConfirmation).toBe(true)
    expect(oneCondPlan.discardSummary).toBe('The 1 saved condition will be removed')

    // Non-empty script + 1 input -> Conditions requires confirmation and clears script + inputs
    const scriptWithInput = nativeScriptFixture()
    const toConds = planRuleModeSwitch(scriptWithInput, 'conditions')
    expect(toConds.currentMode).toBe('script')
    expect(toConds.nextMode).toBe('conditions')
    expect(toConds.currentLabel).toBe('Script')
    expect(toConds.nextLabel).toBe('Conditions')
    expect(toConds.needsConfirmation).toBe(true)
    expect(toConds.discardSummary).toBe('The saved script and 1 script input will be removed')
    expect(toConds.patches).toEqual([
      { op: 'set', path: ['customGroovy'], value: false },
      { op: 'clear', path: ['groovyMethod'] },
      { op: 'clear', path: ['attributesToSet'] },
    ])
    const switchedToConds = applyWirePatches(scriptWithInput, toConds.patches)
    expect(readRuleEditorModel(switchedToConds).mode).toBe('conditions')
    expect(readRuleEditorModel(switchedToConds).groovyMethod).toBe('')
    expect(readRuleEditorModel(switchedToConds).scriptInputs).toEqual([])
    assertNoNativeShadowKeys(switchedToConds)

    // Non-empty script only (0 inputs) -> Conditions
    const scriptOnly: Record<string, unknown> = {
      customGroovy: true,
      groovyMethod: 'return false',
    }
    const scriptOnlyPlan = planRuleModeSwitch(scriptOnly, 'conditions')
    expect(scriptOnlyPlan.needsConfirmation).toBe(true)
    expect(scriptOnlyPlan.discardSummary).toBe('The saved script will be removed')
    expect(scriptOnlyPlan.patches).toEqual([
      { op: 'set', path: ['customGroovy'], value: false },
      { op: 'clear', path: ['groovyMethod'] },
    ])

    // Empty script + 2 inputs -> Conditions
    const inputsOnly: Record<string, unknown> = {
      customGroovy: true,
      attributesToSet: [
        { name: 'a', input: 'A' },
        { name: 'b', input: 'B' },
      ],
    }
    const inputsOnlyPlan = planRuleModeSwitch(inputsOnly, 'conditions')
    expect(inputsOnlyPlan.needsConfirmation).toBe(true)
    expect(inputsOnlyPlan.discardSummary).toBe('The 2 saved script inputs will be removed')

    // Switching from empty Conditions mode -> Script does NOT need confirmation
    const emptyConds: Record<string, unknown> = { matchType: 'MATCH_ALL', conditions: [] }
    const emptyToScript = planRuleModeSwitch(emptyConds, 'script')
    expect(emptyToScript.needsConfirmation).toBe(false)
    expect(emptyToScript.discardSummary).toBe('')
    expect(emptyToScript.patches).toEqual([{ op: 'set', path: ['customGroovy'], value: true }])

    // Switching from empty Script mode -> Conditions does NOT need confirmation
    const emptyScript: Record<string, unknown> = { customGroovy: true, scriptLanguage: 'groovy' }
    const emptyToConds = planRuleModeSwitch(emptyScript, 'conditions')
    expect(emptyToConds.needsConfirmation).toBe(false)
    expect(emptyToConds.discardSummary).toBe('')
    expect(emptyToConds.patches).toEqual([{ op: 'set', path: ['customGroovy'], value: false }])

    // Same-mode switch is a no-op
    const noopPlan = planRuleModeSwitch(twoConds, 'conditions')
    expect(noopPlan.needsConfirmation).toBe(false)
    expect(noopPlan.discardSummary).toBe('')
    expect(noopPlan.patches).toEqual([])
  })

  it('AT5: handles edge shapes cleanly (loaded scriptBody alias, string defaultValue, opaque script inputs, malformed containers, sentence variants, and implicit script mode)', () => {
    // Loaded scriptBody alias edits in place without fabricating groovyMethod
    const loadedScriptBody: Record<string, unknown> = {
      customGroovy: true,
      scriptBody: 'return 1 == 1',
    }
    expect(readRuleEditorModel(loadedScriptBody).scriptKey).toBe('scriptBody')
    expect(readRuleEditorModel(loadedScriptBody).groovyMethod).toBe('return 1 == 1')
    const sbNext = applyWirePatches(
      loadedScriptBody,
      patchRuleGroovyMethod(loadedScriptBody, 'return 2 == 2'),
    )
    expect(diffWireTrees(loadedScriptBody, sbNext).map((d) => d.path)).toEqual(['scriptBody'])
    expect(Object.hasOwn(sbNext, 'groovyMethod')).toBe(false)

    // Implicit script mode when customGroovy omitted, conditions empty, and groovyMethod non-empty
    const implicitScript = { groovyMethod: 'return true' }
    expect(readRuleEditorModel(implicitScript).mode).toBe('script')
    // Explicit customGroovy: false keeps conditions mode even if leftover groovyMethod exists
    expect(readRuleEditorModel({ customGroovy: false, groovyMethod: 'return true' }).mode).toBe(
      'conditions',
    )

    // Empty record defaults and matchType on {}
    const emptyView = readRuleEditorModel({})
    expect(emptyView.mode).toBe('conditions')
    expect(emptyView.matchType).toBe('MATCH_ALL')
    expect(emptyView.conditions).toEqual([])
    expect(applyWirePatches({}, patchRuleMatchType({}, 'matchAny'))['matchType']).toBe('MATCH_ANY')
    expect(applyWirePatches({}, patchInsertRuleCondition({}))['conditions']).toEqual([
      { value1: { value: '' }, value2: { literalValue: true, value: '' } },
    ])

    // String defaultValue on attributesToSet preserves string shape, and opaque entries stay intact
    const mixedInputs: Record<string, unknown> = {
      customGroovy: true,
      attributesToSet: [null, { name: 'inStr', input: 'V1', defaultValue: 'abc' }],
    }
    const mixedView = readRuleEditorModel(mixedInputs)
    expect(mixedView.scriptInputs).toHaveLength(1)
    expect(mixedView.scriptInputs[0]!.rawIndex).toBe(1)
    expect(mixedView.scriptInputs[0]!.defaultValue).toBe('abc')
    expect(mixedView.scriptInputs[0]!.defaultValueShape).toBe('string')
    const strDefNext = applyWirePatches(
      mixedInputs,
      patchRuleScriptInputField(mixedInputs, 0, 'defaultValue', 'xyz'),
    )
    expect(diffWireTrees(mixedInputs, strDefNext).map((d) => d.path)).toEqual([
      'attributesToSet[1].defaultValue',
    ])
    expect(readWirePath(strDefNext, ['attributesToSet', 0]).value).toBeNull()

    // Mode switch on opaque conditions/inputs deletes only valid entries and keeps opaque items
    const opaqueCondSwitch: Record<string, unknown> = {
      matchType: 'MATCH_ALL',
      conditions: [null, { value1: { value: 'A' }, value2: { literalValue: true, value: '1' } }],
    }
    const opaqueToScript = planRuleModeSwitch(opaqueCondSwitch, 'script')
    expect(opaqueToScript.needsConfirmation).toBe(true)
    const afterOpaqueToScript = applyWirePatches(opaqueCondSwitch, opaqueToScript.patches)
    expect(afterOpaqueToScript['conditions']).toEqual([null])

    const opaqueInputSwitch = planRuleModeSwitch(mixedInputs, 'conditions')
    expect(opaqueInputSwitch.needsConfirmation).toBe(true)
    expect(opaqueInputSwitch.discardSummary).toBe('The 1 saved script input will be removed')
    const afterOpaqueToConds = applyWirePatches(mixedInputs, opaqueInputSwitch.patches)
    expect(afterOpaqueToConds['attributesToSet']).toEqual([null])

    // Malformed non-array containers & non-object value1/value2 fail closed with []
    const malformed: Record<string, unknown> = {
      conditions: 'not-an-array',
      attributesToSet: 42,
    }
    expect(readRuleEditorModel(malformed).conditions).toEqual([])
    expect(readRuleEditorModel(malformed).scriptInputs).toEqual([])
    expect(patchInsertRuleCondition(malformed, { value1: 'A' })).toEqual([])
    expect(patchInsertRuleScriptInput(malformed, { name: 'a' })).toEqual([])

    const malformedChild: Record<string, unknown> = {
      conditions: [{ value1: 'bad-primitive', value2: 'bad-primitive' }],
    }
    expect(patchRuleConditionValue1(malformedChild, 0, 'X')).toEqual([])
    expect(patchRuleConditionValue2(malformedChild, 0, 'Y')).toEqual([])
    expect(patchRuleConditionLiteral(malformedChild, 0, true)).toEqual([])
    expect(patchRuleConditionValue1(malformedChild, 9, 'X')).toEqual([])
    expect(patchRuleScriptInputField(mixedInputs, 9, 'name', 'x')).toEqual([])

    // Flat literal alias edits in place
    const flatLit: Record<string, unknown> = {
      conditions: [{ left: 'A', operator: '==', right: 'B', literal: false }],
    }
    const flatLitNext = applyWirePatches(flatLit, patchRuleConditionLiteral(flatLit, 0, true))
    expect(diffWireTrees(flatLit, flatLitNext).map((d) => d.path)).toEqual([
      'conditions[0].literal',
    ])

    // Sentence formatting edge cases: empty literal string, unknown type label, empty condition
    const makeCond = (overrides: Partial<RuleConditionView>): RuleConditionView => ({
      index: 0,
      rawIndex: 0,
      wirePath: ['conditions', 0],
      value1: '',
      value1Path: ['value1', 'value'],
      operator: '',
      operatorEditable: false,
      operatorVerified: false,
      type: '',
      typeLabel: '',
      typeEditable: false,
      typeVerified: false,
      value2: '',
      value2Path: ['value2', 'value'],
      value2Literal: undefined,
      value2Type: '',
      isFlatAlias: false,
      ...overrides,
    })
    expect(
      formatRuleConditionSentence(
        makeCond({ value1: 'LotStatus', operator: '==', value2: '', value2Literal: true }),
      ),
    ).toBe('LotStatus == ""')
    expect(formatRuleConditionSentence(makeCond({}))).toBe('Empty condition')
    expect(
      readRuleEditorModel({
        conditions: [{ type: 'CustomType', value1: { value: 42 }, value2: { value: 99 } }],
      }).conditions[0],
    ).toMatchObject({
      type: 'CustomType',
      typeLabel: 'CustomType',
      value1: '42',
      value2: '99',
    })
  })
})
