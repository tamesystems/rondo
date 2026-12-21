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
  patchCrossReferenceObjectType,
  patchCrossReferenceOutbound,
  patchCrossReferenceThirdPartyAppId,
  patchDeleteCrossReferenceKey,
  patchDeleteWhiteListKey,
  patchInsertCrossReferenceKey,
  patchInsertWhiteListKey,
  patchMoveCrossReferenceKey,
  patchMoveWhiteListKey,
  patchUpdateCrossReferenceKey,
  patchUpdateWhiteListKey,
  patchWhiteListObjectType,
  readCrossReferenceEditorModel,
  readWhiteListEditorModel,
  type CrossReferenceKeyBucket,
} from './xref-whitelist-model.ts'

function nativeCrossReferenceFixture(): Record<string, unknown> {
  return {
    name: 'XREF_ItemMap',
    objectType: 'ITEM',
    outbound: false,
    thirdPartyAppId: 'WMS',
    inputKeys: ['EXT_SKU'],
    outputKeys: ['JDE_LITM'],
    productCode: '41',
  }
}

function nativeWhiteListFixture(): Record<string, unknown> {
  return {
    name: 'WLST_AllowedPlants',
    objectType: 'MCU',
    inputKeys: ['BranchPlant'],
    productCode: '41',
  }
}

function aliasedWhiteListFixture(): Record<string, unknown> {
  return {
    name: 'WLST_Legacy',
    entries: ['A', 'B'],
  }
}

describe('op1-c4a pure FamilySchema-resolved Cross Reference & White List models', () => {
  it('AT1: reads native Cross Reference snapshot via FamilySchema and emits [] on no-op edits', () => {
    const raw = nativeCrossReferenceFixture()
    const view = readCrossReferenceEditorModel(raw)

    expect(view.objectType).toBe('ITEM')
    expect(view.objectTypePath).toEqual(['objectType'])
    expect(view.outbound).toBe(false)
    expect(view.outboundPath).toEqual(['outbound'])
    expect(view.direction).toBe('into_jde')
    expect(view.thirdPartyAppId).toBe('WMS')
    expect(view.thirdPartyAppIdPath).toEqual(['thirdPartyAppId'])
    expect(view.thirdPartyMode).toBe('fixed')
    expect(view.thirdPartyValueName).toBe('')
    expect(view.inputKeysPath).toEqual(['inputKeys'])
    expect(view.outputKeysPath).toEqual(['outputKeys'])
    expect(view.inputKeys).toEqual([
      { index: 0, rawIndex: 0, wirePath: ['inputKeys', 0], value: 'EXT_SKU' },
    ])
    expect(view.outputKeys).toEqual([
      { index: 0, rawIndex: 0, wirePath: ['outputKeys', 0], value: 'JDE_LITM' },
    ])

    // Outbound true maps to out_of_jde; ${Var} maps to value mode
    const outView = readCrossReferenceEditorModel({
      ...raw,
      outbound: true,
      thirdPartyAppId: '${AppId}',
    })
    expect(outView.outbound).toBe(true)
    expect(outView.direction).toBe('out_of_jde')
    expect(outView.thirdPartyAppId).toBe('${AppId}')
    expect(outView.thirdPartyMode).toBe('value')
    expect(outView.thirdPartyValueName).toBe('AppId')

    // Partial or empty brace strings stay fixed
    for (const fixedSample of ['${}', '${   }', 'prefix_${AppId}', '${A}_${B}']) {
      const sampleView = readCrossReferenceEditorModel({ ...raw, thirdPartyAppId: fixedSample })
      expect(sampleView.thirdPartyMode, fixedSample).toBe('fixed')
      expect(sampleView.thirdPartyValueName, fixedSample).toBe('')
    }

    // No-op edits emit []
    expect(patchCrossReferenceObjectType(raw, 'ITEM')).toEqual([])
    expect(patchCrossReferenceOutbound(raw, false)).toEqual([])
    expect(patchCrossReferenceThirdPartyAppId(raw, 'WMS')).toEqual([])
    expect(patchCrossReferenceThirdPartyAppId(raw, 'WMS', 'fixed')).toEqual([])
    expect(patchUpdateCrossReferenceKey(raw, 'inputKeys', 0, 'EXT_SKU')).toEqual([])
    expect(patchUpdateCrossReferenceKey(raw, 'outputKeys', 0, 'JDE_LITM')).toEqual([])
    expect(patchMoveCrossReferenceKey(raw, 'inputKeys', 0, 0)).toEqual([])
    expect(patchMoveCrossReferenceKey(raw, 'outputKeys', 0, 0)).toEqual([])
    expect(diffWireTrees(raw, applyWirePatches(raw, []))).toEqual([])
  })

  it('AT2: patches Cross Reference fields and ordered key lists surgically while preserving sibling keys and opaque non-string slots (B19)', () => {
    const raw: Record<string, unknown> = {
      ...nativeCrossReferenceFixture(),
      crossReferenceType: 'ITEM_MAP',
      mappings: [{ inputKey: 'EXT_1', outputValue: 'LITM_1' }],
      inputKeys: ['A', null, { vendor: 1 }, 'B'],
      outputKeys: [null, 'X', 42, 'Y'],
    }

    // Scalar edits target exact root paths only
    const pObj = patchCrossReferenceObjectType(raw, 'ADDRESS')
    expect(pObj).toEqual([{ op: 'set', path: ['objectType'], value: 'ADDRESS' }])
    let cur = applyWirePatches(raw, pObj)

    const pOut = patchCrossReferenceOutbound(cur, true)
    expect(pOut).toEqual([{ op: 'set', path: ['outbound'], value: true }])
    cur = applyWirePatches(cur, pOut)
    expect(readCrossReferenceEditorModel(cur).direction).toBe('out_of_jde')

    const pBackIn = patchCrossReferenceOutbound(cur, false)
    expect(pBackIn).toEqual([{ op: 'set', path: ['outbound'], value: false }])
    cur = applyWirePatches(cur, pBackIn)
    expect(readCrossReferenceEditorModel(cur).direction).toBe('into_jde')

    // thirdPartyAppId: value mode wraps bare variable name, avoids double-wrapping ${AppId}, and switches back to fixed
    const pVarBare = patchCrossReferenceThirdPartyAppId(cur, 'AppId', 'value')
    expect(pVarBare).toEqual([{ op: 'set', path: ['thirdPartyAppId'], value: '${AppId}' }])
    cur = applyWirePatches(cur, pVarBare)
    expect(readCrossReferenceEditorModel(cur).thirdPartyMode).toBe('value')
    expect(readCrossReferenceEditorModel(cur).thirdPartyValueName).toBe('AppId')
    expect(patchCrossReferenceThirdPartyAppId(cur, 'AppId', 'value')).toEqual([])
    expect(patchCrossReferenceThirdPartyAppId(cur, '${AppId}', 'value')).toEqual([])

    const pVarWrapped = patchCrossReferenceThirdPartyAppId(cur, '${SourceSystem}', 'value')
    expect(pVarWrapped).toEqual([
      { op: 'set', path: ['thirdPartyAppId'], value: '${SourceSystem}' },
    ])
    cur = applyWirePatches(cur, pVarWrapped)

    const pFixed = patchCrossReferenceThirdPartyAppId(cur, 'ERP_EU', 'fixed')
    expect(pFixed).toEqual([{ op: 'set', path: ['thirdPartyAppId'], value: 'ERP_EU' }])
    cur = applyWirePatches(cur, pFixed)
    expect(readCrossReferenceEditorModel(cur).thirdPartyMode).toBe('fixed')

    // Clear thirdPartyAppId and objectType
    const clearedId = applyWirePatches(cur, patchCrossReferenceThirdPartyAppId(cur, '', 'value'))
    expect(Object.hasOwn(clearedId, 'thirdPartyAppId')).toBe(false)
    const clearedObj = applyWirePatches(cur, patchCrossReferenceObjectType(cur, undefined))
    expect(Object.hasOwn(clearedObj, 'objectType')).toBe(false)
    const clearedOut = applyWirePatches(cur, patchCrossReferenceOutbound(cur, undefined))
    expect(Object.hasOwn(clearedOut, 'outbound')).toBe(false)

    // Reading skips opaque non-string slots and preserves rawIndex
    const mixedView = readCrossReferenceEditorModel(cur)
    expect(mixedView.inputKeys).toEqual([
      { index: 0, rawIndex: 0, wirePath: ['inputKeys', 0], value: 'A' },
      { index: 1, rawIndex: 3, wirePath: ['inputKeys', 3], value: 'B' },
    ])
    expect(mixedView.outputKeys).toEqual([
      { index: 0, rawIndex: 1, wirePath: ['outputKeys', 1], value: 'X' },
      { index: 1, rawIndex: 3, wirePath: ['outputKeys', 3], value: 'Y' },
    ])

    // Update string entry at logical index 1 -> targets rawIndex 3 without touching null or { vendor: 1 }
    const pUpdIn = patchUpdateCrossReferenceKey(cur, 'inputKeys', 1, 'B_EDITED')
    expect(pUpdIn).toEqual([{ op: 'set', path: ['inputKeys', 3], value: 'B_EDITED' }])
    cur = applyWirePatches(cur, pUpdIn)
    expect(cur['inputKeys']).toEqual(['A', null, { vendor: 1 }, 'B_EDITED'])

    // Insert at end and at logical position 1 on inputKeys
    cur = applyWirePatches(cur, patchInsertCrossReferenceKey(cur, 'inputKeys', 'C'))
    expect(cur['inputKeys']).toEqual(['A', null, { vendor: 1 }, 'B_EDITED', 'C'])

    cur = applyWirePatches(cur, patchInsertCrossReferenceKey(cur, 'inputKeys', 'MID', 1))
    expect(cur['inputKeys']).toEqual(['A', null, { vendor: 1 }, 'MID', 'B_EDITED', 'C'])

    // Move string entries forward and backward while keeping opaque non-string slots intact
    cur = applyWirePatches(cur, patchMoveCrossReferenceKey(cur, 'inputKeys', 0, 2))
    expect(readCrossReferenceEditorModel(cur).inputKeys.map((k) => k.value)).toEqual([
      'MID',
      'B_EDITED',
      'A',
      'C',
    ])
    expect(cur['inputKeys']).toContainEqual(null)
    expect(cur['inputKeys']).toContainEqual({ vendor: 1 })

    cur = applyWirePatches(cur, patchMoveCrossReferenceKey(cur, 'inputKeys', 2, 0))
    expect(readCrossReferenceEditorModel(cur).inputKeys.map((k) => k.value)).toEqual([
      'A',
      'MID',
      'B_EDITED',
      'C',
    ])

    // Delete string entry at logical index 1 ('MID') without disturbing opaque slots
    cur = applyWirePatches(cur, patchDeleteCrossReferenceKey(cur, 'inputKeys', 1))
    expect(readCrossReferenceEditorModel(cur).inputKeys.map((k) => k.value)).toEqual([
      'A',
      'B_EDITED',
      'C',
    ])
    expect(cur['inputKeys']).toContainEqual(null)
    expect(cur['inputKeys']).toContainEqual({ vendor: 1 })

    // Output keys insert, update, move, delete with opaque slots [null, 'X', 42, 'Y']
    cur = applyWirePatches(cur, patchInsertCrossReferenceKey(cur, 'outputKeys', 'Z'))
    expect(cur['outputKeys']).toEqual([null, 'X', 42, 'Y', 'Z'])
    cur = applyWirePatches(cur, patchUpdateCrossReferenceKey(cur, 'outputKeys', 0, 'X2'))
    expect(cur['outputKeys']).toEqual([null, 'X2', 42, 'Y', 'Z'])
    cur = applyWirePatches(cur, patchMoveCrossReferenceKey(cur, 'outputKeys', 2, 0))
    expect(readCrossReferenceEditorModel(cur).outputKeys.map((k) => k.value)).toEqual([
      'Z',
      'X2',
      'Y',
    ])
    expect(cur['outputKeys']).toContain(null)
    expect(cur['outputKeys']).toContain(42)
    cur = applyWirePatches(cur, patchDeleteCrossReferenceKey(cur, 'outputKeys', 1))
    expect(readCrossReferenceEditorModel(cur).outputKeys.map((k) => k.value)).toEqual(['Z', 'Y'])
    expect(cur['outputKeys']).toContain(null)
    expect(cur['outputKeys']).toContain(42)

    // Sibling keys remain untouched
    expect(cur['mappings']).toEqual([{ inputKey: 'EXT_1', outputValue: 'LITM_1' }])
    expect(cur['crossReferenceType']).toBe('ITEM_MAP')
    expect(cur['productCode']).toBe('41')
    expect(cur['name']).toBe('XREF_ItemMap')

    // Opaque non-array containers and out-of-bounds / invalid buckets emit []
    const corrupt: Record<string, unknown> = { inputKeys: 'not-an-array', outputKeys: null }
    expect(readCrossReferenceEditorModel(corrupt).inputKeys).toEqual([])
    expect(patchInsertCrossReferenceKey(corrupt, 'inputKeys', 'K')).toEqual([])
    expect(patchUpdateCrossReferenceKey(corrupt, 'inputKeys', 0, 'K')).toEqual([])
    expect(patchMoveCrossReferenceKey(corrupt, 'inputKeys', 0, 1)).toEqual([])
    expect(patchDeleteCrossReferenceKey(corrupt, 'inputKeys', 0)).toEqual([])
    expect(patchUpdateCrossReferenceKey(cur, 'inputKeys', 99, 'K')).toEqual([])
    expect(patchMoveCrossReferenceKey(cur, 'inputKeys', 0, 99)).toEqual([])
    expect(patchDeleteCrossReferenceKey(cur, 'inputKeys', -1)).toEqual([])
    expect(
      patchInsertCrossReferenceKey(cur, 'unknownBucket' as CrossReferenceKeyBucket, 'K'),
    ).toEqual([])
  })

  it('AT3: resolves White List inputKeys natively and entries when aliased, preserving opaque slots without shadow keys', () => {
    const wlSchema = getFamilySchema('whitelist')
    const native = nativeWhiteListFixture()
    const aliased = aliasedWhiteListFixture()

    // Confirm FamilySchema path resolution
    expect(
      schemaFieldPath(
        wlSchema.fields.find((f) => f.id === 'inputKeys')!,
        native,
      ),
    ).toEqual(['inputKeys'])
    expect(
      schemaFieldPath(
        wlSchema.fields.find((f) => f.id === 'entries')!,
        aliased,
      ),
    ).toEqual(['entries'])

    // 1. Native White List snapshot
    const nativeView = readWhiteListEditorModel(native)
    expect(nativeView.objectType).toBe('MCU')
    expect(nativeView.objectTypePath).toEqual(['objectType'])
    expect(nativeView.isAliased).toBe(false)
    expect(nativeView.inputKeysPath).toEqual(['inputKeys'])
    expect(nativeView.inputKeys).toEqual([
      { index: 0, rawIndex: 0, wirePath: ['inputKeys', 0], value: 'BranchPlant' },
    ])

    // No-op checks
    expect(patchWhiteListObjectType(native, 'MCU')).toEqual([])
    expect(patchUpdateWhiteListKey(native, 0, 'BranchPlant')).toEqual([])
    expect(patchMoveWhiteListKey(native, 0, 0)).toEqual([])

    let nCur = applyWirePatches(native, patchWhiteListObjectType(native, 'CO'))
    expect(nCur['objectType']).toBe('CO')
    nCur = applyWirePatches(nCur, patchInsertWhiteListKey(nCur, 'Company'))
    nCur = applyWirePatches(nCur, patchUpdateWhiteListKey(nCur, 1, 'CompanyCode'))
    nCur = applyWirePatches(nCur, patchMoveWhiteListKey(nCur, 1, 0))
    expect(nCur['inputKeys']).toEqual(['CompanyCode', 'BranchPlant'])
    nCur = applyWirePatches(nCur, patchDeleteWhiteListKey(nCur, 1))
    expect(nCur['inputKeys']).toEqual(['CompanyCode'])
    expect(Object.hasOwn(nCur, 'entries')).toBe(false)
    expect(nCur['productCode']).toBe('41')
    expect(nCur['name']).toBe('WLST_AllowedPlants')

    // 2. Aliased White List snapshot using entries without inputKeys
    const aliasedView = readWhiteListEditorModel(aliased)
    expect(aliasedView.isAliased).toBe(true)
    expect(aliasedView.inputKeysPath).toEqual(['entries'])
    expect(aliasedView.inputKeys).toEqual([
      { index: 0, rawIndex: 0, wirePath: ['entries', 0], value: 'A' },
      { index: 1, rawIndex: 1, wirePath: ['entries', 1], value: 'B' },
    ])

    let aCur = applyWirePatches(aliased, patchInsertWhiteListKey(aliased, 'C'))
    expect(aCur['entries']).toEqual(['A', 'B', 'C'])
    aCur = applyWirePatches(aCur, patchUpdateWhiteListKey(aCur, 0, 'A1'))
    expect(aCur['entries']).toEqual(['A1', 'B', 'C'])
    aCur = applyWirePatches(aCur, patchMoveWhiteListKey(aCur, 2, 0))
    expect(aCur['entries']).toEqual(['C', 'A1', 'B'])
    aCur = applyWirePatches(aCur, patchDeleteWhiteListKey(aCur, 1))
    expect(aCur['entries']).toEqual(['C', 'B'])
    expect(Object.hasOwn(aCur, 'inputKeys')).toBe(false)

    // 3. Aliased White List with opaque non-string slot: entries: ['OK', null]
    const opaqueAliased: Record<string, unknown> = { name: 'WLST_Mixed', entries: ['OK', null] }
    const oView = readWhiteListEditorModel(opaqueAliased)
    expect(oView.isAliased).toBe(true)
    expect(oView.inputKeys).toEqual([
      { index: 0, rawIndex: 0, wirePath: ['entries', 0], value: 'OK' },
    ])

    let oCur = applyWirePatches(opaqueAliased, patchInsertWhiteListKey(opaqueAliased, 'NEXT'))
    expect(oCur['entries']).toEqual(['OK', null, 'NEXT'])
    oCur = applyWirePatches(oCur, patchUpdateWhiteListKey(oCur, 1, 'NEXT_2'))
    expect(oCur['entries']).toEqual(['OK', null, 'NEXT_2'])
    oCur = applyWirePatches(oCur, patchMoveWhiteListKey(oCur, 1, 0))
    expect(readWhiteListEditorModel(oCur).inputKeys.map((k) => k.value)).toEqual(['NEXT_2', 'OK'])
    expect(oCur['entries']).toContain(null)
    oCur = applyWirePatches(oCur, patchDeleteWhiteListKey(oCur, 0))
    expect(readWhiteListEditorModel(oCur).inputKeys.map((k) => k.value)).toEqual(['OK'])
    expect(oCur['entries']).toContain(null)
    expect(Object.hasOwn(oCur, 'inputKeys')).toBe(false)

    // 4. Snapshot with both inputKeys and entries prioritizes native inputKeys and leaves entries untouched
    const both: Record<string, unknown> = { inputKeys: ['Native'], entries: ['Alias'] }
    expect(readWhiteListEditorModel(both).inputKeysPath).toEqual(['inputKeys'])
    const bothNext = applyWirePatches(both, patchInsertWhiteListKey(both, 'Second'))
    expect(bothNext['inputKeys']).toEqual(['Native', 'Second'])
    expect(bothNext['entries']).toEqual(['Alias'])

    // 5. Non-array opaque entries does not clobber or fabricate inputKeys
    const badEntries: Record<string, unknown> = { entries: 'not-an-array' }
    expect(patchInsertWhiteListKey(badEntries, 'X')).toEqual([])
    expect(patchUpdateWhiteListKey(badEntries, 0, 'X')).toEqual([])
    expect(patchMoveWhiteListKey(badEntries, 0, 1)).toEqual([])
    expect(patchDeleteWhiteListKey(badEntries, 0)).toEqual([])
  })

  it('AT4: writes native inputKeys/outputKeys and objectType on empty {} snapshots and aligns editableFlags with isWirePathEditable', () => {
    // 1. Empty Cross Reference snapshot
    const emptyXrefView = readCrossReferenceEditorModel({})
    expect(emptyXrefView.objectType).toBe('')
    expect(emptyXrefView.objectTypePath).toEqual(['objectType'])
    expect(emptyXrefView.outbound).toBeUndefined()
    expect(emptyXrefView.outboundPath).toEqual(['outbound'])
    expect(emptyXrefView.direction).toBe('into_jde')
    expect(emptyXrefView.thirdPartyAppId).toBe('')
    expect(emptyXrefView.thirdPartyAppIdPath).toEqual(['thirdPartyAppId'])
    expect(emptyXrefView.thirdPartyMode).toBe('fixed')
    expect(emptyXrefView.inputKeys).toEqual([])
    expect(emptyXrefView.inputKeysPath).toEqual(['inputKeys'])
    expect(emptyXrefView.outputKeys).toEqual([])
    expect(emptyXrefView.outputKeysPath).toEqual(['outputKeys'])
    expect(emptyXrefView.editableFlags).toEqual({
      objectType: isWirePathEditable(
        'cross_reference',
        formatWirePath(emptyXrefView.objectTypePath),
      ),
      outbound: isWirePathEditable('cross_reference', formatWirePath(emptyXrefView.outboundPath)),
      thirdPartyAppId: isWirePathEditable(
        'cross_reference',
        formatWirePath(emptyXrefView.thirdPartyAppIdPath),
      ),
      inputKeys: isWirePathEditable('cross_reference', formatWirePath(emptyXrefView.inputKeysPath)),
      outputKeys: isWirePathEditable(
        'cross_reference',
        formatWirePath(emptyXrefView.outputKeysPath),
      ),
    })
    expect(emptyXrefView.editableFlags).toEqual({
      objectType: true,
      outbound: true,
      thirdPartyAppId: true,
      inputKeys: true,
      outputKeys: true,
    })

    // Clearing absent fields on {} emits []
    expect(patchCrossReferenceObjectType({}, '')).toEqual([])
    expect(patchCrossReferenceObjectType({}, undefined)).toEqual([])
    expect(patchCrossReferenceOutbound({}, undefined)).toEqual([])
    expect(patchCrossReferenceThirdPartyAppId({}, '')).toEqual([])
    expect(patchCrossReferenceThirdPartyAppId({}, undefined)).toEqual([])

    let xrefCur = applyWirePatches({}, patchCrossReferenceObjectType({}, 'ITEM'))
    xrefCur = applyWirePatches(xrefCur, patchInsertCrossReferenceKey(xrefCur, 'inputKeys', 'SKU'))
    xrefCur = applyWirePatches(xrefCur, patchInsertCrossReferenceKey(xrefCur, 'outputKeys', 'LITM'))
    expect(xrefCur).toEqual({
      objectType: 'ITEM',
      inputKeys: ['SKU'],
      outputKeys: ['LITM'],
    })

    // Empty-string key insert works for "Add key" UI flow
    const emptySlotXref = applyWirePatches({}, patchInsertCrossReferenceKey({}, 'inputKeys'))
    expect(emptySlotXref).toEqual({ inputKeys: [''] })
    expect(readCrossReferenceEditorModel(emptySlotXref).inputKeys).toEqual([
      { index: 0, rawIndex: 0, wirePath: ['inputKeys', 0], value: '' },
    ])

    // 2. Empty White List snapshot writes native inputKeys (never entries)
    const emptyWlView = readWhiteListEditorModel({})
    expect(emptyWlView.objectType).toBe('')
    expect(emptyWlView.isAliased).toBe(false)
    expect(emptyWlView.inputKeysPath).toEqual(['inputKeys'])
    expect(emptyWlView.inputKeys).toEqual([])
    expect(emptyWlView.editableFlags).toEqual({
      objectType: isWirePathEditable('whitelist', formatWirePath(emptyWlView.objectTypePath)),
      inputKeys: isWirePathEditable('whitelist', formatWirePath(emptyWlView.inputKeysPath)),
    })

    // Aliased White List editableFlags also match isWirePathEditable for entries path
    const aliasedWlView = readWhiteListEditorModel(aliasedWhiteListFixture())
    expect(aliasedWlView.editableFlags).toEqual({
      objectType: isWirePathEditable('whitelist', formatWirePath(aliasedWlView.objectTypePath)),
      inputKeys: isWirePathEditable('whitelist', formatWirePath(aliasedWlView.inputKeysPath)),
    })

    // Clearing absent objectType on {} emits []
    expect(patchWhiteListObjectType({}, '')).toEqual([])
    expect(patchWhiteListObjectType({}, undefined)).toEqual([])

    let wlCur = applyWirePatches({}, patchWhiteListObjectType({}, 'MCU'))
    wlCur = applyWirePatches(wlCur, patchInsertWhiteListKey(wlCur, 'BranchPlant'))
    expect(wlCur).toEqual({
      objectType: 'MCU',
      inputKeys: ['BranchPlant'],
    })
    expect(Object.hasOwn(wlCur, 'entries')).toBe(false)
  })
})
