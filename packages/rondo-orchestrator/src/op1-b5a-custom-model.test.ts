import { describe, expect, it } from 'vite-plus/test'

import {
  CUSTOM_SCRIPT_LANGUAGES,
  formatScriptLanguageOptions,
  patchBsfnInputField,
  patchBsfnReturnField,
  patchCustomBsfnTarget,
  patchCustomCsvHasHeaders,
  patchCustomGroovyMethod,
  patchCustomInputField,
  patchCustomOutputField,
  patchCustomScriptLanguage,
  patchDeleteBsfnInput,
  patchDeleteBsfnReturn,
  patchDeleteCustomInput,
  patchDeleteCustomOutput,
  patchInsertBsfnInput,
  patchInsertBsfnReturn,
  patchInsertCustomInput,
  patchInsertCustomOutput,
  planCustomModeSwitch,
  readCustomRequestModel,
} from './custom-request-model.ts'
import {
  applyWirePatches,
  diffWireTrees,
  getFamilySchema,
  readWirePath,
  schemaFieldPath,
} from './graph-ir.ts'

function nativeGroovyFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_Groovy',
    shortDesc: 'Groovy script',
    serviceRequestSteps: [
      {
        type: 'customServiceRequest',
        scriptLanguage: 'groovy',
        groovyMethod: 'return [ok: true]',
        csvHasHeaders: true,
        attributesToSet: [
          { name: 'in1', input: 'Var1', defaultValue: { value: '0' } },
          { name: 'in2', input: 'Var2', defaultValue: 'plain-default' },
        ],
        outputs: [{ headerColumn: 'OK_COL', output: 'ok', variableName: 'OkFlag' }],
        isAsynch: false,
      },
    ],
  }
}

function nativeBsfnFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_Bsfn',
    shortDesc: 'Call B4200310',
    serviceRequestSteps: [
      {
        type: 'customServiceRequest',
        objectName: 'B4200310',
        functionName: 'F4211FSBeginDoc',
        dataStructureName: 'D4200310A',
        bsfnInputs: [
          { controlID: '1', defaultValue: '', input: 'Co', name: 'szCo', type: 'S' },
          {
            controlID: '2',
            defaultValue: { value: '100' },
            input: 'Amt',
            name: 'mnAmt',
            type: 'N',
          },
        ],
        bsfnReturnControls: [{ controlID: '3', title: 'Job', type: 'N', variable: 'JobNo' }],
        isAsynch: false,
      },
    ],
  }
}

function flatGs1BarcodeFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_FormatGs1Barcode',
    description: 'Normalizes GS1-128 lot strings and validates check digits in Groovy.',
    scriptType: 'groovy',
    scriptBody: 'HashMap main(orchAttr, inputMap) { return [:] }',
    orchestrationSteps: [],
  }
}

function flatJavaClassFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_JavaCustom',
    scriptType: 'java',
    className: 'com.acme.jde.BarcodeCustom',
  }
}

function assertNoRootScriptShadowKeys(doc: Readonly<Record<string, unknown>>): void {
  expect(Object.hasOwn(doc, 'scriptBody'), 'unexpected root scriptBody').toBe(false)
  expect(Object.hasOwn(doc, 'scriptType'), 'unexpected root scriptType').toBe(false)
  expect(Object.hasOwn(doc, 'groovyMethod'), 'unexpected root groovyMethod').toBe(false)
  expect(Object.hasOwn(doc, 'groovy'), 'unexpected root groovy').toBe(false)
  expect(Object.hasOwn(doc, 'objectName'), 'unexpected root objectName').toBe(false)
  expect(Object.hasOwn(doc, 'className'), 'unexpected root className').toBe(false)
}

describe('op1-b5a pure Custom Request model and FamilySchema-resolved WirePatch builders', () => {
  it('AT1: reads native Groovy, native Business Function, and flat SREQ_FormatGs1Barcode via FamilySchema with accurate mode detection', () => {
    const schema = getFamilySchema('custom_request')

    // 1. Native Groovy Custom Request
    const groovyRaw = nativeGroovyFixture()
    const groovyView = readCustomRequestModel(groovyRaw)
    expect(groovyView.mode).toBe('script')
    expect(groovyView.isFlat).toBe(false)
    expect(groovyView.basePath).toEqual(['serviceRequestSteps', 0])
    expect(groovyView.scriptLanguage).toBe('groovy')
    expect(groovyView.scriptLanguagePath).toEqual(['serviceRequestSteps', 0, 'scriptLanguage'])
    expect(groovyView.groovyMethod).toBe('return [ok: true]')
    expect(groovyView.scriptBodyPath).toEqual(['serviceRequestSteps', 0, 'groovyMethod'])
    expect(groovyView.csvHasHeaders).toBe(true)
    expect(groovyView.attributesToSet).toEqual([
      {
        index: 0,
        rawIndex: 0,
        wirePath: ['serviceRequestSteps', 0, 'attributesToSet', 0],
        name: 'in1',
        input: 'Var1',
        defaultValue: '0',
        defaultValueShape: 'object',
      },
      {
        index: 1,
        rawIndex: 1,
        wirePath: ['serviceRequestSteps', 0, 'attributesToSet', 1],
        name: 'in2',
        input: 'Var2',
        defaultValue: 'plain-default',
        defaultValueShape: 'string',
      },
    ])
    expect(groovyView.outputs).toEqual([
      {
        index: 0,
        rawIndex: 0,
        wirePath: ['serviceRequestSteps', 0, 'outputs', 0],
        output: 'ok',
        variableName: 'OkFlag',
        headerColumn: 'OK_COL',
      },
    ])
    expect(groovyView.objectName).toBe('')
    expect(groovyView.functionName).toBe('')
    expect(groovyView.dataStructureName).toBe('')
    expect(groovyView.bsfnInputs).toEqual([])
    expect(groovyView.bsfnReturnControls).toEqual([])
    expect(groovyView.editableFlags).toEqual({
      scriptLanguage: true,
      groovyMethod: true,
      objectName: true,
      functionName: true,
      dataStructureName: true,
    })

    // 2. Native Business Function Custom Request
    const bsfnRaw = nativeBsfnFixture()
    const bsfnView = readCustomRequestModel(bsfnRaw)
    expect(bsfnView.mode).toBe('business_function')
    expect(bsfnView.isFlat).toBe(false)
    expect(bsfnView.basePath).toEqual(['serviceRequestSteps', 0])
    expect(bsfnView.objectName).toBe('B4200310')
    expect(bsfnView.objectNamePath).toEqual(['serviceRequestSteps', 0, 'objectName'])
    expect(bsfnView.functionName).toBe('F4211FSBeginDoc')
    expect(bsfnView.dataStructureName).toBe('D4200310A')
    expect(bsfnView.bsfnInputs).toEqual([
      {
        index: 0,
        rawIndex: 0,
        wirePath: ['serviceRequestSteps', 0, 'bsfnInputs', 0],
        controlID: '1',
        name: 'szCo',
        type: 'S',
        input: 'Co',
        defaultValue: '',
        defaultValueShape: 'string',
      },
      {
        index: 1,
        rawIndex: 1,
        wirePath: ['serviceRequestSteps', 0, 'bsfnInputs', 1],
        controlID: '2',
        name: 'mnAmt',
        type: 'N',
        input: 'Amt',
        defaultValue: '100',
        defaultValueShape: 'object',
      },
    ])
    expect(bsfnView.bsfnReturnControls).toEqual([
      {
        index: 0,
        rawIndex: 0,
        wirePath: ['serviceRequestSteps', 0, 'bsfnReturnControls', 0],
        controlID: '3',
        title: 'Job',
        type: 'N',
        variable: 'JobNo',
      },
    ])
    expect(bsfnView.scriptLanguage).toBe('')
    expect(bsfnView.groovyMethod).toBe('')
    expect(bsfnView.csvHasHeaders).toBeUndefined()

    // 3. Flat SREQ_FormatGs1Barcode resolved directly via FamilySchema
    const flatRaw = flatGs1BarcodeFixture()
    expect(
      schemaFieldPath(
        schema.fields.find((f) => f.id === 'scriptType')!,
        flatRaw,
      ),
    ).toEqual(['scriptType'])
    expect(
      schemaFieldPath(
        schema.fields.find((f) => f.id === 'scriptBody')!,
        flatRaw,
      ),
    ).toEqual(['scriptBody'])
    const flatView = readCustomRequestModel(flatRaw)
    expect(flatView.mode).toBe('script')
    expect(flatView.isFlat).toBe(true)
    expect(flatView.basePath).toEqual([])
    expect(flatView.scriptLanguage).toBe('groovy')
    expect(flatView.scriptLanguagePath).toEqual(['scriptType'])
    expect(flatView.groovyMethod).toBe('HashMap main(orchAttr, inputMap) { return [:] }')
    expect(flatView.scriptBodyPath).toEqual(['scriptBody'])

    // 4. Flat Java className alias resolves to business_function and className path
    const javaView = readCustomRequestModel(flatJavaClassFixture())
    expect(javaView.mode).toBe('business_function')
    expect(javaView.isFlat).toBe(true)
    expect(javaView.objectName).toBe('com.acme.jde.BarcodeCustom')
    expect(javaView.objectNamePath).toEqual(['className'])

    // 5. Empty document defaults to script on native basePath
    const emptyView = readCustomRequestModel({})
    expect(emptyView.mode).toBe('script')
    expect(emptyView.isFlat).toBe(false)
    expect(emptyView.basePath).toEqual(['serviceRequestSteps', 0])
  })

  it('AT2: surgically patches native, flat alias, empty {}, and opaque/malformed snapshots while preserving defaultValue shapes and emitting [] on no-ops', () => {
    // --- Native Script record: patches ONLY serviceRequestSteps[0].* (never root scriptBody) ---
    const groovy = nativeGroovyFixture()

    expect(patchCustomScriptLanguage(groovy, 'groovy')).toEqual([])
    const langNext = applyWirePatches(groovy, patchCustomScriptLanguage(groovy, 'jython'))
    expect(diffWireTrees(groovy, langNext).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].scriptLanguage',
    ])
    expect(patchCustomScriptLanguage(langNext, 'jython')).toEqual([])
    assertNoRootScriptShadowKeys(langNext)

    const langCleared = applyWirePatches(langNext, patchCustomScriptLanguage(langNext, ''))
    expect(diffWireTrees(langNext, langCleared).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].scriptLanguage',
    ])
    expect(patchCustomScriptLanguage(langCleared, undefined)).toEqual([])

    expect(patchCustomGroovyMethod(groovy, 'return [ok: true]')).toEqual([])
    const scriptNext = applyWirePatches(groovy, patchCustomGroovyMethod(groovy, 'return [ok: 1]'))
    expect(diffWireTrees(groovy, scriptNext).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].groovyMethod',
    ])
    expect(patchCustomGroovyMethod(scriptNext, 'return [ok: 1]')).toEqual([])
    assertNoRootScriptShadowKeys(scriptNext)

    expect(patchCustomCsvHasHeaders(groovy, true)).toEqual([])
    const csvFalse = applyWirePatches(groovy, patchCustomCsvHasHeaders(groovy, false))
    expect(diffWireTrees(groovy, csvFalse).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].csvHasHeaders',
    ])
    expect(readWirePath(csvFalse, ['serviceRequestSteps', 0, 'csvHasHeaders']).value).toBe(false)
    expect(patchCustomCsvHasHeaders(csvFalse, false)).toEqual([])
    const csvCleared = applyWirePatches(csvFalse, patchCustomCsvHasHeaders(csvFalse, undefined))
    expect(diffWireTrees(csvFalse, csvCleared).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].csvHasHeaders',
    ])
    expect(patchCustomCsvHasHeaders(csvCleared, undefined)).toEqual([])

    // Script inputs: insert, edit preserving object & string defaultValue shapes, delete
    const inInserted = applyWirePatches(
      groovy,
      patchInsertCustomInput(groovy, { name: 'in3', input: 'Var3', defaultValue: '7' }),
    )
    expect(readCustomRequestModel(inInserted).attributesToSet).toHaveLength(3)
    expect(
      readWirePath(inInserted, ['serviceRequestSteps', 0, 'attributesToSet', 2]).value,
    ).toEqual({ name: 'in3', input: 'Var3', defaultValue: { value: '7' } })
    assertNoRootScriptShadowKeys(inInserted)

    const inObjEdited = applyWirePatches(
      inInserted,
      patchCustomInputField(inInserted, 0, 'defaultValue', '99'),
    )
    expect(diffWireTrees(inInserted, inObjEdited).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].attributesToSet[0].defaultValue.value',
    ])
    expect(patchCustomInputField(inObjEdited, 0, 'defaultValue', '99')).toEqual([])

    const inStrEdited = applyWirePatches(
      inObjEdited,
      patchCustomInputField(inObjEdited, 1, 'defaultValue', 'updated-plain'),
    )
    expect(diffWireTrees(inObjEdited, inStrEdited).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].attributesToSet[1].defaultValue',
    ])
    expect(
      readWirePath(inStrEdited, ['serviceRequestSteps', 0, 'attributesToSet', 1, 'defaultValue'])
        .value,
    ).toBe('updated-plain')

    const inNameEdited = applyWirePatches(
      inStrEdited,
      patchCustomInputField(inStrEdited, 0, 'name', 'renamed'),
    )
    expect(diffWireTrees(inStrEdited, inNameEdited).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].attributesToSet[0].name',
    ])
    const inDefCleared = applyWirePatches(
      inNameEdited,
      patchCustomInputField(inNameEdited, 0, 'defaultValue', undefined),
    )
    expect(diffWireTrees(inNameEdited, inDefCleared).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].attributesToSet[0].defaultValue',
    ])
    expect(patchCustomInputField(inDefCleared, 0, 'defaultValue', '')).toEqual([])
    const inDefRecreated = applyWirePatches(
      inDefCleared,
      patchCustomInputField(inDefCleared, 0, 'defaultValue', '42'),
    )
    expect(
      readWirePath(inDefRecreated, ['serviceRequestSteps', 0, 'attributesToSet', 0, 'defaultValue'])
        .value,
    ).toEqual({ value: '42' })

    const inDeleted = applyWirePatches(inDefRecreated, patchDeleteCustomInput(inDefRecreated, 1))
    expect(readCustomRequestModel(inDeleted).attributesToSet.map((r) => r.name)).toEqual([
      'renamed',
      'in3',
    ])
    expect(patchDeleteCustomInput(inDeleted, 9)).toEqual([])

    // Script outputs: insert, edit, delete
    const outInserted = applyWirePatches(
      groovy,
      patchInsertCustomOutput(groovy, {
        output: 'lot',
        variableName: 'NormLot',
        headerColumn: 'LOT',
      }),
    )
    expect(readCustomRequestModel(outInserted).outputs).toHaveLength(2)
    expect(readWirePath(outInserted, ['serviceRequestSteps', 0, 'outputs', 1]).value).toEqual({
      output: 'lot',
      variableName: 'NormLot',
      headerColumn: 'LOT',
    })
    const outEdited = applyWirePatches(
      outInserted,
      patchCustomOutputField(outInserted, 0, 'variableName', 'IsOk'),
    )
    expect(diffWireTrees(outInserted, outEdited).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].outputs[0].variableName',
    ])
    expect(patchCustomOutputField(outEdited, 0, 'variableName', 'IsOk')).toEqual([])
    const outDeleted = applyWirePatches(outEdited, patchDeleteCustomOutput(outEdited, 0))
    expect(readCustomRequestModel(outDeleted).outputs.map((r) => r.output)).toEqual(['lot'])
    expect(patchDeleteCustomOutput(outDeleted, 9)).toEqual([])

    // --- Native BSFN record: target, bsfnInputs (string & object defaultValue), bsfnReturnControls ---
    const bsfn = nativeBsfnFixture()

    expect(
      patchCustomBsfnTarget(bsfn, {
        objectName: 'B4200310',
        functionName: 'F4211FSBeginDoc',
        dataStructureName: 'D4200310A',
      }),
    ).toEqual([])
    const targetNext = applyWirePatches(
      bsfn,
      patchCustomBsfnTarget(bsfn, {
        objectName: 'B4200320',
        functionName: 'F4211FSEditLine',
        dataStructureName: 'D4200320A',
      }),
    )
    expect(diffWireTrees(bsfn, targetNext).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].objectName',
      'serviceRequestSteps[0].functionName',
      'serviceRequestSteps[0].dataStructureName',
    ])
    assertNoRootScriptShadowKeys(targetNext)

    const bsfnInAdded = applyWirePatches(
      bsfn,
      patchInsertBsfnInput(bsfn, {
        controlID: '4',
        name: 'szDocType',
        type: 'S',
        input: 'OrderType',
        defaultValue: 'SO',
      }),
    )
    expect(readCustomRequestModel(bsfnInAdded).bsfnInputs).toHaveLength(3)
    expect(readWirePath(bsfnInAdded, ['serviceRequestSteps', 0, 'bsfnInputs', 2]).value).toEqual({
      controlID: '4',
      name: 'szDocType',
      type: 'S',
      input: 'OrderType',
      defaultValue: 'SO',
    })

    // String defaultValue stays string; object defaultValue stays object
    const bsfnStrDef = applyWirePatches(
      bsfnInAdded,
      patchBsfnInputField(bsfnInAdded, 0, 'defaultValue', '00001'),
    )
    expect(diffWireTrees(bsfnInAdded, bsfnStrDef).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].bsfnInputs[0].defaultValue',
    ])
    expect(
      readWirePath(bsfnStrDef, ['serviceRequestSteps', 0, 'bsfnInputs', 0, 'defaultValue']).value,
    ).toBe('00001')

    const bsfnObjDef = applyWirePatches(
      bsfnStrDef,
      patchBsfnInputField(bsfnStrDef, 1, 'defaultValue', '250'),
    )
    expect(diffWireTrees(bsfnStrDef, bsfnObjDef).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].bsfnInputs[1].defaultValue.value',
    ])
    expect(
      readWirePath(bsfnObjDef, ['serviceRequestSteps', 0, 'bsfnInputs', 1, 'defaultValue']).value,
    ).toEqual({ value: '250' })
    expect(patchBsfnInputField(bsfnObjDef, 1, 'defaultValue', '250')).toEqual([])

    const bsfnInDeleted = applyWirePatches(bsfnObjDef, patchDeleteBsfnInput(bsfnObjDef, 0))
    expect(readCustomRequestModel(bsfnInDeleted).bsfnInputs.map((r) => r.name)).toEqual([
      'mnAmt',
      'szDocType',
    ])
    expect(patchDeleteBsfnInput(bsfnInDeleted, 9)).toEqual([])

    const bsfnRetAdded = applyWirePatches(
      bsfn,
      patchInsertBsfnReturn(bsfn, {
        controlID: '5',
        title: 'Status',
        type: 'S',
        variable: 'OutStatus',
      }),
    )
    expect(readCustomRequestModel(bsfnRetAdded).bsfnReturnControls).toHaveLength(2)
    const bsfnRetEdited = applyWirePatches(
      bsfnRetAdded,
      patchBsfnReturnField(bsfnRetAdded, 0, 'variable', 'JobNumber'),
    )
    expect(diffWireTrees(bsfnRetAdded, bsfnRetEdited).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].bsfnReturnControls[0].variable',
    ])
    expect(patchBsfnReturnField(bsfnRetEdited, 0, 'variable', 'JobNumber')).toEqual([])
    const bsfnRetDeleted = applyWirePatches(bsfnRetEdited, patchDeleteBsfnReturn(bsfnRetEdited, 0))
    expect(
      readCustomRequestModel(bsfnRetDeleted).bsfnReturnControls.map((r) => r.variable),
    ).toEqual(['OutStatus'])
    expect(patchDeleteBsfnReturn(bsfnRetDeleted, 9)).toEqual([])

    // --- Flat SREQ_FormatGs1Barcode & flat className: patches ONLY existing flat alias ---
    const flat = flatGs1BarcodeFixture()
    const flatLang = applyWirePatches(flat, patchCustomScriptLanguage(flat, 'jruby'))
    expect(diffWireTrees(flat, flatLang).map((d) => d.path)).toEqual(['scriptType'])
    expect(Object.hasOwn(flatLang, 'serviceRequestSteps')).toBe(false)
    expect(Object.hasOwn(flatLang, 'scriptLanguage')).toBe(false)

    const flatBody = applyWirePatches(flatLang, patchCustomGroovyMethod(flatLang, 'return [a: 1]'))
    expect(diffWireTrees(flatLang, flatBody).map((d) => d.path)).toEqual(['scriptBody'])
    expect(Object.hasOwn(flatBody, 'serviceRequestSteps')).toBe(false)
    expect(Object.hasOwn(flatBody, 'groovyMethod')).toBe(false)

    const flatJava = flatJavaClassFixture()
    const flatClassNext = applyWirePatches(
      flatJava,
      patchCustomBsfnTarget(flatJava, { objectName: 'com.acme.jde.NextCustom' }),
    )
    expect(diffWireTrees(flatJava, flatClassNext).map((d) => d.path)).toEqual(['className'])
    expect(Object.hasOwn(flatClassNext, 'serviceRequestSteps')).toBe(false)
    expect(Object.hasOwn(flatClassNext, 'objectName')).toBe(false)

    // --- Empty {} seeds serviceRequestSteps[0] with { type: 'customServiceRequest' } ---
    const emptySeededScript = applyWirePatches({}, patchCustomGroovyMethod({}, 'return [:]'))
    expect(emptySeededScript).toEqual({
      serviceRequestSteps: [{ type: 'customServiceRequest', groovyMethod: 'return [:]' }],
    })
    expect(patchCustomGroovyMethod({}, '')).toEqual([])

    const emptySeededLang = applyWirePatches({}, patchCustomScriptLanguage({}, 'jython'))
    expect(emptySeededLang).toEqual({
      serviceRequestSteps: [{ type: 'customServiceRequest', scriptLanguage: 'jython' }],
    })

    const emptySeededCsv = applyWirePatches({}, patchCustomCsvHasHeaders({}, true))
    expect(emptySeededCsv).toEqual({
      serviceRequestSteps: [{ type: 'customServiceRequest', csvHasHeaders: true }],
    })

    const emptySeededBsfn = applyWirePatches(
      {},
      patchCustomBsfnTarget(
        {},
        {
          objectName: 'B55',
          functionName: 'Fn',
          dataStructureName: 'D55',
        },
      ),
    )
    expect(emptySeededBsfn).toEqual({
      serviceRequestSteps: [
        {
          type: 'customServiceRequest',
          objectName: 'B55',
          functionName: 'Fn',
          dataStructureName: 'D55',
        },
      ],
    })
    expect(
      patchCustomBsfnTarget(
        {},
        {
          objectName: 'B55',
          functionName: 'Fn',
          dataStructureName: 'D55',
        },
      ).filter((p) => p.op === 'set' && p.path.at(-1) === 'type'),
    ).toHaveLength(1)

    const emptySeededInput = applyWirePatches({}, patchInsertCustomInput({}, { name: 'a' }))
    expect(emptySeededInput).toEqual({
      serviceRequestSteps: [
        { type: 'customServiceRequest', attributesToSet: [{ name: 'a', input: '' }] },
      ],
    })

    // --- Opaque / malformed serviceRequestSteps: [null] fails closed with [] ---
    const malformed: Record<string, unknown> = { serviceRequestSteps: [null] }
    expect(readCustomRequestModel(malformed).mode).toBe('script')
    expect(patchCustomScriptLanguage(malformed, 'jython')).toEqual([])
    expect(patchCustomGroovyMethod(malformed, 'return 1')).toEqual([])
    expect(patchCustomCsvHasHeaders(malformed, true)).toEqual([])
    expect(patchInsertCustomInput(malformed, { name: 'a' })).toEqual([])
    expect(patchInsertCustomOutput(malformed, { output: 'x' })).toEqual([])
    expect(patchCustomBsfnTarget(malformed, { objectName: 'B1' })).toEqual([])
    expect(patchInsertBsfnInput(malformed, { name: 'p' })).toEqual([])
    expect(patchInsertBsfnReturn(malformed, { variable: 'v' })).toEqual([])

    // --- Opaque rows inside arrays stay byte-for-byte untouched ---
    const opaqueRows: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'customServiceRequest',
          scriptLanguage: 'groovy',
          attributesToSet: [null, { name: 'inA', input: 'V1', vendorTag: 7 }, 'opaque'],
          outputs: [null, { output: 'o1', variableName: 'Out1', headerColumn: '' }],
        },
      ],
    }
    const opaqueView = readCustomRequestModel(opaqueRows)
    expect(opaqueView.attributesToSet).toHaveLength(1)
    expect(opaqueView.attributesToSet[0]!.rawIndex).toBe(1)
    const opaqueEdited = applyWirePatches(
      opaqueRows,
      patchCustomInputField(opaqueRows, 0, 'input', 'V2'),
    )
    expect(diffWireTrees(opaqueRows, opaqueEdited).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].attributesToSet[1].input',
    ])
    expect(
      readWirePath(opaqueEdited, ['serviceRequestSteps', 0, 'attributesToSet', 0]).value,
    ).toBeNull()
    expect(readWirePath(opaqueEdited, ['serviceRequestSteps', 0, 'attributesToSet', 2]).value).toBe(
      'opaque',
    )
    expect(
      readWirePath(opaqueEdited, ['serviceRequestSteps', 0, 'attributesToSet', 1, 'vendorTag'])
        .value,
    ).toBe(7)
    const opaqueDeleted = applyWirePatches(opaqueRows, patchDeleteCustomInput(opaqueRows, 0))
    expect(
      readWirePath(opaqueDeleted, ['serviceRequestSteps', 0, 'attributesToSet']).value,
    ).toEqual([null, 'opaque'])
  })

  it('AT3: formats script language options with server runtime availability labels', () => {
    expect(CUSTOM_SCRIPT_LANGUAGES).toEqual([
      { value: 'groovy', label: 'Groovy' },
      { value: 'jruby', label: 'JRuby' },
      { value: 'jython', label: 'Jython' },
    ])

    expect(formatScriptLanguageOptions({ status: 'known', installed: ['jython'] })).toEqual([
      { value: 'groovy', label: 'Groovy (not installed on this server)' },
      { value: 'jruby', label: 'JRuby (not installed on this server)' },
      { value: 'jython', label: 'Jython' },
    ])

    expect(formatScriptLanguageOptions({ status: 'known', installed: [] })).toEqual([
      { value: 'groovy', label: 'Groovy (not installed on this server)' },
      { value: 'jruby', label: 'JRuby (not installed on this server)' },
      { value: 'jython', label: 'Jython (not installed on this server)' },
    ])

    expect(
      formatScriptLanguageOptions({ status: 'known', installed: ['groovy', 'jruby', 'jython'] }),
    ).toEqual([
      { value: 'groovy', label: 'Groovy' },
      { value: 'jruby', label: 'JRuby' },
      { value: 'jython', label: 'Jython' },
    ])

    expect(formatScriptLanguageOptions({ status: 'loading' })).toEqual([
      { value: 'groovy', label: 'Groovy' },
      { value: 'jruby', label: 'JRuby' },
      { value: 'jython', label: 'Jython' },
    ])

    expect(formatScriptLanguageOptions({ status: 'unavailable' })).toEqual([
      { value: 'groovy', label: 'Groovy' },
      { value: 'jruby', label: 'JRuby' },
      { value: 'jython', label: 'Jython' },
    ])

    expect(formatScriptLanguageOptions(undefined, 'beanshell')).toEqual([
      { value: 'groovy', label: 'Groovy' },
      { value: 'jruby', label: 'JRuby' },
      { value: 'jython', label: 'Jython' },
      { value: 'beanshell', label: 'beanshell' },
    ])
  })

  it('AT4: plans destructive mode switches with confirmation, plain-language discard summary, and exact WirePatch[], while empty switches skip confirmation', () => {
    // 1. Populated native Groovy Script -> Business function
    const groovy = nativeGroovyFixture()
    const toBsfn = planCustomModeSwitch(groovy, 'business_function')
    expect(toBsfn.currentMode).toBe('script')
    expect(toBsfn.nextMode).toBe('business_function')
    expect(toBsfn.currentLabel).toBe('Script')
    expect(toBsfn.nextLabel).toBe('Business function')
    expect(toBsfn.needsConfirmation).toBe(true)
    expect(toBsfn.discardSummary).toBe(
      'The saved script, 2 inputs, 1 output and CSV header settings will be removed',
    )
    const afterToBsfn = applyWirePatches(groovy, toBsfn.patches)
    expect(readWirePath(afterToBsfn, ['serviceRequestSteps', 0, 'scriptLanguage']).present).toBe(
      false,
    )
    expect(readWirePath(afterToBsfn, ['serviceRequestSteps', 0, 'groovyMethod']).present).toBe(
      false,
    )
    expect(readWirePath(afterToBsfn, ['serviceRequestSteps', 0, 'attributesToSet']).present).toBe(
      false,
    )
    expect(readWirePath(afterToBsfn, ['serviceRequestSteps', 0, 'outputs']).present).toBe(false)
    expect(readWirePath(afterToBsfn, ['serviceRequestSteps', 0, 'csvHasHeaders']).present).toBe(
      false,
    )
    expect(readWirePath(afterToBsfn, ['serviceRequestSteps', 0, 'isAsynch']).value).toBe(false)
    expect(readWirePath(afterToBsfn, ['serviceRequestSteps', 0, 'type']).value).toBe(
      'customServiceRequest',
    )

    // 2. Populated native Business Function -> Script
    const bsfn = nativeBsfnFixture()
    const toScript = planCustomModeSwitch(bsfn, 'script')
    expect(toScript.currentMode).toBe('business_function')
    expect(toScript.nextMode).toBe('script')
    expect(toScript.currentLabel).toBe('Business function')
    expect(toScript.nextLabel).toBe('Script')
    expect(toScript.needsConfirmation).toBe(true)
    expect(toScript.discardSummary).toBe(
      'The business function target, 2 parameters and 1 returned value will be removed',
    )
    expect(toScript.discardSummary.toLowerCase()).not.toContain('bsfn')
    const afterToScript = applyWirePatches(bsfn, toScript.patches)
    expect(readCustomRequestModel(afterToScript).mode).toBe('script')
    expect(readWirePath(afterToScript, ['serviceRequestSteps', 0, 'objectName']).present).toBe(
      false,
    )
    expect(readWirePath(afterToScript, ['serviceRequestSteps', 0, 'functionName']).present).toBe(
      false,
    )
    expect(
      readWirePath(afterToScript, ['serviceRequestSteps', 0, 'dataStructureName']).present,
    ).toBe(false)
    expect(readWirePath(afterToScript, ['serviceRequestSteps', 0, 'bsfnInputs']).present).toBe(
      false,
    )
    expect(
      readWirePath(afterToScript, ['serviceRequestSteps', 0, 'bsfnReturnControls']).present,
    ).toBe(false)
    expect(readWirePath(afterToScript, ['serviceRequestSteps', 0, 'isAsynch']).value).toBe(false)

    // 3. Flat SREQ_FormatGs1Barcode -> Business function clears flat aliases without creating serviceRequestSteps
    const flat = flatGs1BarcodeFixture()
    const flatToBsfn = planCustomModeSwitch(flat, 'business_function')
    expect(flatToBsfn.needsConfirmation).toBe(true)
    expect(flatToBsfn.discardSummary).toBe('The saved script will be removed')
    const afterFlat = applyWirePatches(flat, flatToBsfn.patches)
    expect(Object.hasOwn(afterFlat, 'scriptType')).toBe(false)
    expect(Object.hasOwn(afterFlat, 'scriptBody')).toBe(false)
    expect(Object.hasOwn(afterFlat, 'serviceRequestSteps')).toBe(false)

    // 4. Switching an empty component returns needsConfirmation: false
    const emptyPlan = planCustomModeSwitch({}, 'business_function')
    expect(emptyPlan.needsConfirmation).toBe(false)
    expect(emptyPlan.discardSummary).toBe('')
    expect(emptyPlan.patches).toEqual([])

    const langOnlyScript: Record<string, unknown> = {
      serviceRequestSteps: [{ type: 'customServiceRequest', scriptLanguage: 'groovy' }],
    }
    const langOnlyPlan = planCustomModeSwitch(langOnlyScript, 'business_function')
    expect(langOnlyPlan.needsConfirmation).toBe(false)
    expect(langOnlyPlan.discardSummary).toBe('')
    expect(langOnlyPlan.patches).toEqual([
      { op: 'clear', path: ['serviceRequestSteps', 0, 'scriptLanguage'] },
    ])

    // 5. Same-mode switch is a no-op
    expect(planCustomModeSwitch(groovy, 'script')).toEqual({
      currentMode: 'script',
      nextMode: 'script',
      currentLabel: 'Script',
      nextLabel: 'Script',
      needsConfirmation: false,
      discardSummary: '',
      patches: [],
    })

    // 6. Opaque rows inside arrays are preserved during mode switch
    const opaqueBsfn: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'customServiceRequest',
          objectName: 'B55',
          bsfnInputs: [
            null,
            { controlID: '1', name: 'p', type: 'S', input: 'A', defaultValue: '' },
          ],
        },
      ],
    }
    const opaquePlan = planCustomModeSwitch(opaqueBsfn, 'script')
    expect(opaquePlan.needsConfirmation).toBe(true)
    expect(opaquePlan.discardSummary).toBe(
      'The business function target and 1 parameter will be removed',
    )
    const afterOpaque = applyWirePatches(opaqueBsfn, opaquePlan.patches)
    expect(readWirePath(afterOpaque, ['serviceRequestSteps', 0, 'bsfnInputs']).value).toEqual([
      null,
    ])
  })

  it('AT5: handles edge shapes cleanly (positional insert with opaque rows, BSFN target clearing, malformed containers, non-schema flat keys, numeric coercion, and single-item discard copy)', () => {
    // Positional insert at 0 respects leading opaque null row
    const opaqueList: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'customServiceRequest',
          attributesToSet: [null, { name: 'second', input: 'V2' }],
        },
      ],
    }
    const insertedAt0 = applyWirePatches(
      opaqueList,
      patchInsertCustomInput(opaqueList, { name: 'first', input: 'V1' }, 0),
    )
    expect(readWirePath(insertedAt0, ['serviceRequestSteps', 0, 'attributesToSet']).value).toEqual([
      null,
      { name: 'first', input: 'V1' },
      { name: 'second', input: 'V2' },
    ])

    // BSFN target clearing with '' vs no-op on already empty & partial updates
    const bsfn = nativeBsfnFixture()
    const clearedObj = applyWirePatches(bsfn, patchCustomBsfnTarget(bsfn, { objectName: '' }))
    expect(diffWireTrees(bsfn, clearedObj).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].objectName',
    ])
    expect(readWirePath(clearedObj, ['serviceRequestSteps', 0, 'objectName']).present).toBe(false)
    expect(readWirePath(clearedObj, ['serviceRequestSteps', 0, 'functionName']).value).toBe(
      'F4211FSBeginDoc',
    )
    expect(patchCustomBsfnTarget(clearedObj, { objectName: '' })).toEqual([])
    expect(patchCustomBsfnTarget({}, { objectName: '', functionName: '' })).toEqual([])

    // BSFN input absent defaultValue creates string shape; undefined clears; out-of-bounds returns []
    const bsfnNoDef: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'customServiceRequest',
          objectName: 'B55',
          bsfnInputs: [{ controlID: 12, name: 'mnId', type: 'N', input: 'Id' }],
          bsfnReturnControls: [{ controlID: 99, title: 'Out', type: 'S', variable: 'V' }],
        },
      ],
    }
    const noDefView = readCustomRequestModel(bsfnNoDef)
    expect(noDefView.bsfnInputs[0]!.controlID).toBe('12')
    expect(noDefView.bsfnInputs[0]!.defaultValue).toBe('')
    expect(noDefView.bsfnInputs[0]!.defaultValueShape).toBe('none')
    expect(noDefView.bsfnReturnControls[0]!.controlID).toBe('99')
    expect(patchBsfnInputField(bsfnNoDef, 0, 'defaultValue', '')).toEqual([])
    const createdStrDef = applyWirePatches(
      bsfnNoDef,
      patchBsfnInputField(bsfnNoDef, 0, 'defaultValue', '5'),
    )
    expect(
      readWirePath(createdStrDef, ['serviceRequestSteps', 0, 'bsfnInputs', 0, 'defaultValue'])
        .value,
    ).toBe('5')
    const clearedStrDef = applyWirePatches(
      createdStrDef,
      patchBsfnInputField(createdStrDef, 0, 'defaultValue', undefined),
    )
    expect(
      readWirePath(clearedStrDef, ['serviceRequestSteps', 0, 'bsfnInputs', 0, 'defaultValue'])
        .present,
    ).toBe(false)
    expect(patchCustomInputField(bsfnNoDef, 5, 'name', 'x')).toEqual([])
    expect(patchCustomOutputField(bsfnNoDef, 5, 'output', 'x')).toEqual([])
    expect(patchBsfnInputField(bsfnNoDef, 5, 'name', 'x')).toEqual([])
    expect(patchBsfnReturnField(bsfnNoDef, 5, 'variable', 'x')).toEqual([])

    // Malformed non-array containers fail closed with []
    const badArrays: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'customServiceRequest',
          attributesToSet: 'bad',
          outputs: 42,
          bsfnInputs: {},
          bsfnReturnControls: true,
        },
      ],
    }
    expect(patchInsertCustomInput(badArrays, { name: 'a' })).toEqual([])
    expect(patchInsertCustomOutput(badArrays, { output: 'a' })).toEqual([])
    expect(patchInsertBsfnInput(badArrays, { name: 'a' })).toEqual([])
    expect(patchInsertBsfnReturn(badArrays, { variable: 'a' })).toEqual([])

    // Flat record with only non-schema flat keys stays flat
    const flatInputsOnly: Record<string, unknown> = {
      attributesToSet: [{ name: 'lot', input: 'LotNo' }],
    }
    expect(readCustomRequestModel(flatInputsOnly).isFlat).toBe(true)
    const flatCsvNext = applyWirePatches(
      flatInputsOnly,
      patchCustomCsvHasHeaders(flatInputsOnly, true),
    )
    expect(flatCsvNext['csvHasHeaders']).toBe(true)
    expect(Object.hasOwn(flatCsvNext, 'serviceRequestSteps')).toBe(false)

    // Case-insensitive saved language in formatScriptLanguageOptions
    expect(
      formatScriptLanguageOptions({ status: 'known', installed: ['jython'] }, 'Groovy'),
    ).toContainEqual({
      value: 'Groovy',
      label: 'Groovy (not installed on this server)',
    })

    // Single-item mode switch summaries (singular grammar & CSV-only)
    const csvOnly: Record<string, unknown> = {
      serviceRequestSteps: [{ type: 'customServiceRequest', csvHasHeaders: true }],
    }
    expect(planCustomModeSwitch(csvOnly, 'business_function').discardSummary).toBe(
      'CSV header settings will be removed',
    )
    const oneInputOnly: Record<string, unknown> = {
      serviceRequestSteps: [
        { type: 'customServiceRequest', attributesToSet: [{ name: 'a', input: 'A' }] },
      ],
    }
    expect(planCustomModeSwitch(oneInputOnly, 'business_function').discardSummary).toBe(
      '1 input will be removed',
    )
    const bsfnReturnsOnly: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'customServiceRequest',
          bsfnReturnControls: [
            { controlID: '1', title: 'A', type: 'S', variable: 'VA' },
            { controlID: '2', title: 'B', type: 'S', variable: 'VB' },
          ],
        },
      ],
    }
    expect(readCustomRequestModel(bsfnReturnsOnly).mode).toBe('business_function')
    expect(planCustomModeSwitch(bsfnReturnsOnly, 'script').discardSummary).toBe(
      '2 returned values will be removed',
    )
  })
})
