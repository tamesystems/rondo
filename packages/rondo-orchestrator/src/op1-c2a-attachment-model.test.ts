import { describe, expect, it } from 'vite-plus/test'

import {
  ATTACHMENT_BLOB_CRUD_LABELS,
  ATTACHMENT_BLOB_CRUD_OPTIONS,
  ATTACHMENT_MODE_LABELS,
  ATTACHMENT_MUTATES_JDE_LABEL,
  changesJdeData,
  patchAttachmentBlobColumnAlias,
  patchAttachmentBlobCrudOp,
  patchAttachmentBlobField,
  patchAttachmentBlobFileName,
  patchAttachmentBlobNumRowsVariable,
  patchAttachmentBlobRemoveFile,
  patchAttachmentBlobStatusVariable,
  patchAttachmentBlobTableName,
  patchAttachmentBlobTargetType,
  patchAttachmentMoSwitch,
  patchDeleteAttachmentBlobField,
  patchInsertAttachmentBlobField,
  patchMoveAttachmentBlobField,
  planAttachmentModeSwitch,
  readAttachmentEditorModel,
  type AttachmentBlobCrudOp,
  type AttachmentMoSwitchKey,
} from './attachment-editor-model.ts'
import { effectsOf } from './effects.ts'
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

function sample51Fixture(): Record<string, unknown> {
  return {
    name: 'SREQ_BlobInsert51',
    omwObjectName: 'SREQ_51JDE',
    shortDesc: 'Insert invoice PDF into BLOB table',
    serviceRequestSteps: [
      {
        type: 'attachments',
        appendOnNewLine: false,
        blobTable: true,
        htmlText: false,
        richText: false,
        blobTableDetails: {
          tableName: 'F55BLOB',
          targetType: 'table',
          blobColumnAlias: 'BLOBDATA',
          crudOp: 'INSERT',
          fileName: '${InvoiceFile}',
          removeFile: false,
          statusVariable: 'InsertStatus',
          numRowsChangedVariable: 'RowsInserted',
          blobTableFields: [{ ddAlias: 'DOCO', type: 'Numeric', value: '${OrderNo}' }],
        },
      },
    ],
  }
}

function moNativeFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_MoList',
    shortDesc: 'List MO attachments',
    serviceRequestSteps: [
      {
        type: 'attachments',
        moStructure: 'GT4211A',
        action: 'list',
        moKey: '1001|SO|00001',
        appendOnNewLine: false,
        htmlText: false,
        richText: false,
        keepTempFiles: false,
        overwriteFile: false,
      },
    ],
  }
}

function moGtFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_MoGt',
    serviceRequestSteps: [
      {
        type: 'attachments',
        gtStructureName: 'GT4211A',
        action: 'upload',
        moKeys: [{ name: 'DOCO', value: '1001' }, { name: 'DCTO', value: 'SO' }, '00001'],
        appendOnNewLine: true,
        htmlText: false,
        richText: true,
        keepTempFiles: true,
        overwriteFile: false,
      },
    ],
  }
}

function flatMoFixture(): Record<string, unknown> {
  return {
    name: 'ATT_FlatMo',
    structureName: 'GT2',
    action: 'get',
  }
}

function flatBlobFixture(): Record<string, unknown> {
  return {
    name: 'ATT_FlatBlob',
    isBlobTable: true,
    blobTableName: 'F55',
    blobCrudOp: 'SELECT',
    blobColumnAlias: 'DATA',
    blobFileName: 'a.pdf',
  }
}

describe('op1-c2a pure FamilySchema-resolved Attachments (MO + BLOB) model and WirePatch builders', () => {
  it('AT1: reads Audit Sample 51 BLOB INSERT attachment, recovers all fields and matches effectsOf write-jde', () => {
    const raw = sample51Fixture()
    const view = readAttachmentEditorModel(raw)

    expect(view.mode).toBe('blob_table')
    expect(view.isFlat).toBe(false)
    expect(view.basePath).toEqual(['serviceRequestSteps', 0])
    expect(view.isBlobTable).toBe(true)

    expect(view.blob.crudOp).toBe('INSERT')
    expect(view.blob.crudOpLabel).toBe('Add')
    expect(view.blob.tableName).toBe('F55BLOB')
    expect(view.blob.targetType).toBe('table')
    expect(view.blob.blobColumnAlias).toBe('BLOBDATA')
    expect(view.blob.fileName).toBe('${InvoiceFile}')
    expect(view.blob.removeFile).toBe(false)
    expect(view.blob.statusVariable).toBe('InsertStatus')
    expect(view.blob.numRowsChangedVariable).toBe('RowsInserted')
    expect(view.blob.blobTableFields).toEqual([
      {
        index: 0,
        rawIndex: 0,
        wirePath: ['serviceRequestSteps', 0, 'blobTableDetails', 'blobTableFields', 0],
        ddAlias: 'DOCO',
        type: 'Numeric',
        value: '${OrderNo}',
      },
    ])

    // Labels follow §6.10 plain vocabulary
    expect(ATTACHMENT_MODE_LABELS).toEqual({
      media_object: 'Attachments on a record',
      blob_table: 'File stored in a table',
    })
    expect(ATTACHMENT_BLOB_CRUD_LABELS).toEqual({
      SELECT: 'Read',
      INSERT: 'Add',
      UPDATE: 'Replace',
      DELETE: 'Delete',
    })
    expect(ATTACHMENT_BLOB_CRUD_OPTIONS).toEqual([
      { value: 'SELECT', label: 'Read' },
      { value: 'INSERT', label: 'Add' },
      { value: 'UPDATE', label: 'Replace' },
      { value: 'DELETE', label: 'Delete' },
    ])
    expect(ATTACHMENT_MUTATES_JDE_LABEL).toBe('Changes JD Edwards data')

    // Exact risk-classifier agreement with effectsOf('attachment_request', raw)
    const effects = effectsOf('attachment_request', raw)
    expect(effects.some((e) => e.kind === 'write-jde')).toBe(true)
    expect(changesJdeData(raw)).toBe(true)
    expect(view.changesJdeData).toBe(true)

    // BLOB table fields do not leak into Media Object view
    expect(view.mediaObject.structureName).toBe('')
    expect(view.mediaObject.action).toBe('')
  })

  it('AT2: changesJdeData agrees 1:1 with effectsOf across BLOB SELECT, INSERT, UPDATE, DELETE and MO read/write actions', () => {
    const base = sample51Fixture()
    const cases: readonly [AttachmentBlobCrudOp, boolean, string][] = [
      ['SELECT', false, 'Read'],
      ['INSERT', true, 'Add'],
      ['UPDATE', true, 'Replace'],
      ['DELETE', true, 'Delete'],
    ]

    for (const [op, expectedMutates, expectedLabel] of cases) {
      const patches = patchAttachmentBlobCrudOp(base, op)
      const next = applyWirePatches(base, patches)
      const view = readAttachmentEditorModel(next)
      const effectWrites = effectsOf('attachment_request', next).some((e) => e.kind === 'write-jde')

      expect(view.blob.crudOp).toBe(op)
      expect(view.blob.crudOpLabel).toBe(expectedLabel)
      expect(changesJdeData(next)).toBe(expectedMutates)
      expect(view.changesJdeData).toBe(expectedMutates)
      expect(changesJdeData(next)).toBe(effectWrites)
      expect(patchAttachmentBlobCrudOp(next, op)).toEqual([])
    }

    // Also agrees 1:1 on Media Object read vs write actions and missing action
    const moRead = moNativeFixture()
    expect(changesJdeData(moRead)).toBe(false)
    expect(changesJdeData(moRead)).toBe(
      effectsOf('attachment_request', moRead).some((e) => e.kind === 'write-jde'),
    )

    const moWrite = moGtFixture()
    expect(changesJdeData(moWrite)).toBe(true)
    expect(changesJdeData(moWrite)).toBe(
      effectsOf('attachment_request', moWrite).some((e) => e.kind === 'write-jde'),
    )

    const empty: Record<string, unknown> = {}
    expect(changesJdeData(empty)).toBe(
      effectsOf('attachment_request', empty).some((e) => e.kind === 'write-jde'),
    )
    expect(changesJdeData(empty)).toBe(false)
  })

  it('AT3: reads Media Object snapshots (moStructure/moKey and gtStructureName/moKeys), gates §8 unverified MO fields read-only, and patches verified MO switches cleanly', () => {
    const mo = moNativeFixture()
    const moView = readAttachmentEditorModel(mo)

    expect(moView.mode).toBe('media_object')
    expect(moView.isFlat).toBe(false)
    expect(moView.mediaObject.structureName).toBe('GT4211A')
    expect(moView.mediaObject.moStructure).toBe('GT4211A')
    expect(moView.mediaObject.gtStructureName).toBe('')
    expect(moView.mediaObject.action).toBe('list')
    expect(moView.mediaObject.moKey).toBe('1001|SO|00001')
    expect(moView.mediaObject.moKeys).toEqual([])
    expect(moView.mediaObject.appendOnNewLine).toBe(false)
    expect(moView.mediaObject.htmlText).toBe(false)
    expect(moView.mediaObject.richText).toBe(false)
    expect(moView.mediaObject.keepTempFiles).toBe(false)
    expect(moView.mediaObject.overwriteFile).toBe(false)

    // §8 unverified Media Object wire spellings gated via isWirePathVerified / isWirePathEditable
    expect(moView.editableFlags.gtStructureName).toBe(
      isWirePathEditable('attachment_request', 'serviceRequestSteps[0].gtStructureName'),
    )
    expect(moView.editableFlags.gtStructureNameVerified).toBe(
      isWirePathVerified('attachment_request', 'serviceRequestSteps[0].gtStructureName'),
    )
    expect(moView.editableFlags.moKeys).toBe(
      isWirePathEditable('attachment_request', 'serviceRequestSteps[0].moKeys'),
    )
    expect(moView.editableFlags.moKeysVerified).toBe(
      isWirePathVerified('attachment_request', 'serviceRequestSteps[0].moKeys'),
    )
    expect(moView.editableFlags.action).toBe(
      isWirePathEditable('attachment_request', 'serviceRequestSteps[0].action'),
    )
    expect(moView.editableFlags.actionVerified).toBe(
      isWirePathVerified('attachment_request', 'serviceRequestSteps[0].action'),
    )
    expect(moView.editableFlags.gtStructureName).toBe(false)
    expect(moView.editableFlags.moKeys).toBe(false)
    expect(moView.editableFlags.action).toBe(false)

    const moGate = UNVERIFIED_WIRE_SPELLINGS.find(
      (spec) => spec.componentId === 'attachment_request',
    )
    expect(moGate?.wirePaths).toEqual([
      'serviceRequestSteps[].gtStructureName',
      'serviceRequestSteps[].moKeys',
      'serviceRequestSteps[].action',
    ])

    // Verified MO switches remain editable and patch cleanly on step path
    const switches: readonly AttachmentMoSwitchKey[] = [
      'appendOnNewLine',
      'htmlText',
      'richText',
      'keepTempFiles',
      'overwriteFile',
    ]
    let cur = mo
    for (const sw of switches) {
      expect(moView.editableFlags[sw]).toBe(true)
      expect(patchAttachmentMoSwitch(cur, sw, false)).toEqual([])
      const next = applyWirePatches(cur, patchAttachmentMoSwitch(cur, sw, true))
      expect(diffWireTrees(cur, next).map((d) => d.path)).toEqual([`serviceRequestSteps[0].${sw}`])
      expect(readAttachmentEditorModel(next).mediaObject[sw]).toBe(true)
      cur = next
    }

    // Also clears a switch cleanly when set to undefined
    const clearedSw = applyWirePatches(
      cur,
      patchAttachmentMoSwitch(cur, 'appendOnNewLine', undefined),
    )
    expect(diffWireTrees(cur, clearedSw).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].appendOnNewLine',
    ])
    expect(patchAttachmentMoSwitch(clearedSw, 'appendOnNewLine', undefined)).toEqual([])

    // Recovers gtStructureName and moKeys shapes (both object rows and string rows)
    const moGt = moGtFixture()
    const gtView = readAttachmentEditorModel(moGt)
    expect(gtView.mode).toBe('media_object')
    expect(gtView.mediaObject.structureName).toBe('GT4211A')
    expect(gtView.mediaObject.gtStructureName).toBe('GT4211A')
    expect(gtView.mediaObject.action).toBe('upload')
    expect(gtView.mediaObject.moKeys).toEqual([
      {
        index: 0,
        rawIndex: 0,
        wirePath: ['serviceRequestSteps', 0, 'moKeys', 0],
        name: 'DOCO',
        value: '1001',
      },
      {
        index: 1,
        rawIndex: 1,
        wirePath: ['serviceRequestSteps', 0, 'moKeys', 1],
        name: 'DCTO',
        value: 'SO',
      },
      {
        index: 2,
        rawIndex: 2,
        wirePath: ['serviceRequestSteps', 0, 'moKeys', 2],
        name: '',
        value: '00001',
      },
    ])
    expect(gtView.mediaObject.appendOnNewLine).toBe(true)
    expect(gtView.mediaObject.richText).toBe(true)
    expect(gtView.mediaObject.keepTempFiles).toBe(true)
    expect(gtView.editableFlags.gtStructureName).toBe(false)
    expect(gtView.editableFlags.moKeys).toBe(false)
    expect(gtView.editableFlags.action).toBe(false)
  })

  it('AT4: reads and patches flat/aliased MO and BLOB snapshots in place via schemaFieldPath without fabricating serviceRequestSteps', () => {
    const schema = getFamilySchema('attachment_request')

    // Flat MO snapshot
    const flatMo = flatMoFixture()
    const flatMoView = readAttachmentEditorModel(flatMo)
    expect(flatMoView.mode).toBe('media_object')
    expect(flatMoView.isFlat).toBe(true)
    expect(flatMoView.basePath).toEqual([])
    expect(flatMoView.mediaObject.structureName).toBe('GT2')
    expect(flatMoView.mediaObject.moStructure).toBe('GT2')
    expect(flatMoView.mediaObject.action).toBe('get')
    expect(flatMoView.editableFlags.action).toBe(false)
    expect(flatMoView.editableFlags.gtStructureName).toBe(false)
    expect(flatMoView.editableFlags.moKeys).toBe(false)
    expect(flatMoView.editableFlags.appendOnNewLine).toBe(true)

    const flatMoNext = applyWirePatches(flatMo, patchAttachmentMoSwitch(flatMo, 'htmlText', true))
    expect(diffWireTrees(flatMo, flatMoNext).map((d) => d.path)).toEqual(['htmlText'])
    expect(Object.hasOwn(flatMoNext, 'serviceRequestSteps')).toBe(false)
    expect(flatMoNext['structureName']).toBe('GT2')
    expect(flatMoNext['action']).toBe('get')

    // Flat BLOB snapshot
    const flatBlob = flatBlobFixture()
    const flatBlobView = readAttachmentEditorModel(flatBlob)
    expect(flatBlobView.mode).toBe('blob_table')
    expect(flatBlobView.isFlat).toBe(true)
    expect(flatBlobView.basePath).toEqual([])
    expect(flatBlobView.isBlobTable).toBe(true)
    expect(flatBlobView.blob.tableName).toBe('F55')
    expect(flatBlobView.blob.crudOp).toBe('SELECT')
    expect(flatBlobView.blob.crudOpLabel).toBe('Read')
    expect(flatBlobView.blob.blobColumnAlias).toBe('DATA')
    expect(flatBlobView.blob.fileName).toBe('a.pdf')
    expect(flatBlobView.editableFlags.blobTable).toBe(true)
    expect(flatBlobView.editableFlags.blobTableName).toBe(true)
    expect(flatBlobView.editableFlags.blobColumnAlias).toBe(true)
    expect(flatBlobView.editableFlags.blobCrudOp).toBe(true)
    expect(flatBlobView.editableFlags.blobFileName).toBe(true)

    expect(
      schemaFieldPath(
        schema.fields.find((f) => f.id === 'blobTableName')!,
        flatBlob,
      ),
    ).toEqual(['blobTableName'])
    expect(
      schemaFieldPath(
        schema.fields.find((f) => f.id === 'blobCrudOp')!,
        flatBlob,
      ),
    ).toEqual(['blobCrudOp'])

    const b1 = applyWirePatches(flatBlob, patchAttachmentBlobTableName(flatBlob, 'F5599'))
    expect(diffWireTrees(flatBlob, b1).map((d) => d.path)).toEqual(['blobTableName'])
    expect(Object.hasOwn(b1, 'serviceRequestSteps')).toBe(false)
    expect(patchAttachmentBlobTableName(b1, 'F5599')).toEqual([])

    const b2 = applyWirePatches(b1, patchAttachmentBlobCrudOp(b1, 'UPDATE'))
    expect(diffWireTrees(b1, b2).map((d) => d.path)).toEqual(['blobCrudOp'])
    expect(Object.hasOwn(b2, 'serviceRequestSteps')).toBe(false)

    const b3 = applyWirePatches(b2, patchAttachmentBlobColumnAlias(b2, 'DOCBLOB'))
    expect(diffWireTrees(b2, b3).map((d) => d.path)).toEqual(['blobColumnAlias'])
    expect(Object.hasOwn(b3, 'serviceRequestSteps')).toBe(false)

    const b4 = applyWirePatches(b3, patchAttachmentBlobFileName(b3, 'invoice.pdf'))
    expect(diffWireTrees(b3, b4).map((d) => d.path)).toEqual(['blobFileName'])
    expect(Object.hasOwn(b4, 'serviceRequestSteps')).toBe(false)

    // Flat mode switch updates isBlobTable in place and clears flat BLOB keys without fabricating serviceRequestSteps
    const flatSwitch = planAttachmentModeSwitch(b4, 'media_object')
    expect(flatSwitch.needsConfirmation).toBe(true)
    const flatSwitched = applyWirePatches(b4, flatSwitch.patches)
    expect(Object.hasOwn(flatSwitched, 'serviceRequestSteps')).toBe(false)
    expect(flatSwitched['isBlobTable']).toBe(false)
    expect(Object.hasOwn(flatSwitched, 'blobTableName')).toBe(false)
    expect(Object.hasOwn(flatSwitched, 'blobCrudOp')).toBe(false)
    expect(readAttachmentEditorModel(flatSwitched).mode).toBe('media_object')
  })

  it('AT5: plans mode switches with plain-English confirmation + surgical patches, and edits blobTableDetails.* and blobTableFields[] with zero delta on no-op and untouched unrelated keys', () => {
    const raw = sample51Fixture()
    const withVendor: Record<string, unknown> = {
      ...raw,
      vendorRoot: { keep: 1 },
      serviceRequestSteps: [
        {
          ...(raw['serviceRequestSteps'] as Record<string, unknown>[])[0]!,
          vendorStepTag: 'preserve-step',
          blobTableDetails: {
            ...((raw['serviceRequestSteps'] as Record<string, unknown>[])[0]![
              'blobTableDetails'
            ] as Record<string, unknown>),
            vendorBlobTag: 'preserve-blob',
          },
        },
      ],
    }

    // 1a. Mode switch BLOB -> MO is BLOCKED when blobTableDetails contains opaque vendor/server keys
    const blockedToMo = planAttachmentModeSwitch(withVendor, 'media_object')
    expect(blockedToMo.blocked).toBe(true)
    expect(blockedToMo.blockedReason).toContain('Keep File stored in a table mode')
    expect(blockedToMo.needsConfirmation).toBe(false)
    expect(blockedToMo.patches).toEqual([])

    // 1b. Mode switch BLOB -> MO on clean modeled blobTableDetails requires confirmation with plain-English summary (no BLOB/crudOp jargon)
    const cleanBlob: Record<string, unknown> = {
      ...raw,
      vendorRoot: { keep: 1 },
      serviceRequestSteps: [
        {
          ...(raw['serviceRequestSteps'] as Record<string, unknown>[])[0]!,
          vendorStepTag: 'preserve-step',
        },
      ],
    }
    const toMo = planAttachmentModeSwitch(cleanBlob, 'media_object')
    expect(toMo.blocked).toBe(false)
    expect(toMo.currentMode).toBe('blob_table')
    expect(toMo.nextMode).toBe('media_object')
    expect(toMo.currentLabel).toBe('File stored in a table')
    expect(toMo.nextLabel).toBe('Attachments on a record')
    expect(toMo.needsConfirmation).toBe(true)
    expect(toMo.discardSummary).toMatch(/file table settings/i)
    expect(toMo.discardSummary).toMatch(/1 row key/i)
    expect(toMo.discardSummary).not.toMatch(/\bBLOB\b|crudOp/)

    const afterToMo = applyWirePatches(cleanBlob, toMo.patches)
    expect(readAttachmentEditorModel(afterToMo).mode).toBe('media_object')
    expect(readWirePath(afterToMo, ['serviceRequestSteps', 0, 'blobTable']).value).toBe(false)
    expect(readWirePath(afterToMo, ['serviceRequestSteps', 0, 'blobTableDetails']).present).toBe(
      false,
    )
    expect(readWirePath(afterToMo, ['vendorRoot', 'keep']).value).toBe(1)
    expect(readWirePath(afterToMo, ['serviceRequestSteps', 0, 'vendorStepTag']).value).toBe(
      'preserve-step',
    )

    // 2a. Mode switch MO -> BLOB is BLOCKED when schema-gated read-only MO fields (gtStructureName/moKeys/action) are present
    const mo = moGtFixture()
    const blockedToBlob = planAttachmentModeSwitch(mo, 'blob_table')
    expect(blockedToBlob.blocked).toBe(true)
    expect(blockedToBlob.blockedReason).toContain('Keep Attachments on a record mode')
    expect(blockedToBlob.patches).toEqual([])

    // 2b. Mode switch MO -> BLOB on editable MO settings requires confirmation and clears MO settings
    const editableMo: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'attachments',
          moStructure: 'ABGT',
          moKey: 'AN8',
          appendOnNewLine: true,
        },
      ],
    }
    const toBlob = planAttachmentModeSwitch(editableMo, 'blob_table')
    expect(toBlob.blocked).toBe(false)
    expect(toBlob.currentMode).toBe('media_object')
    expect(toBlob.nextMode).toBe('blob_table')
    expect(toBlob.needsConfirmation).toBe(true)
    expect(toBlob.discardSummary).toMatch(/record attachment settings/i)
    expect(toBlob.discardSummary).toMatch(/text and file options/i)
    const afterToBlob = applyWirePatches(editableMo, toBlob.patches)
    expect(readAttachmentEditorModel(afterToBlob).mode).toBe('blob_table')
    expect(readWirePath(afterToBlob, ['serviceRequestSteps', 0, 'blobTable']).value).toBe(true)
    expect(readWirePath(afterToBlob, ['serviceRequestSteps', 0, 'moStructure']).present).toBe(false)
    expect(readWirePath(afterToBlob, ['serviceRequestSteps', 0, 'moKey']).present).toBe(false)
    expect(readWirePath(afterToBlob, ['serviceRequestSteps', 0, 'appendOnNewLine']).present).toBe(
      false,
    )

    // Switching onto nested MO->BLOB then setting blobTableDetails.crudOp writes to blobTableDetails, never shadow step.blobCrudOp
    const blobOpAfterSwitch = applyWirePatches(
      afterToBlob,
      patchAttachmentBlobCrudOp(afterToBlob, 'INSERT'),
    )
    expect(
      readWirePath(blobOpAfterSwitch, ['serviceRequestSteps', 0, 'blobTableDetails', 'crudOp'])
        .value,
    ).toBe('INSERT')
    expect(readWirePath(blobOpAfterSwitch, ['serviceRequestSteps', 0, 'blobCrudOp']).present).toBe(
      false,
    )
    expect(changesJdeData(blobOpAfterSwitch)).toBe(true)

    // Empty mode switch does not require confirmation, same-mode switch is a no-op
    const emptyToBlob = planAttachmentModeSwitch({}, 'blob_table')
    expect(emptyToBlob.needsConfirmation).toBe(false)
    expect(emptyToBlob.discardSummary).toBe('')
    expect(readAttachmentEditorModel(applyWirePatches({}, emptyToBlob.patches)).mode).toBe(
      'blob_table',
    )

    const noopSwitch = planAttachmentModeSwitch(withVendor, 'blob_table')
    expect(noopSwitch.needsConfirmation).toBe(false)
    expect(noopSwitch.discardSummary).toBe('')
    expect(noopSwitch.patches).toEqual([])

    // 3. Edit blobTableDetails.* scalars with zero delta on no-op and vendor tags untouched
    expect(patchAttachmentBlobTableName(withVendor, 'F55BLOB')).toEqual([])
    expect(patchAttachmentBlobTargetType(withVendor, 'table')).toEqual([])
    expect(patchAttachmentBlobColumnAlias(withVendor, 'BLOBDATA')).toEqual([])
    expect(patchAttachmentBlobFileName(withVendor, '${InvoiceFile}')).toEqual([])
    expect(patchAttachmentBlobRemoveFile(withVendor, false)).toEqual([])
    expect(patchAttachmentBlobStatusVariable(withVendor, 'InsertStatus')).toEqual([])
    expect(patchAttachmentBlobNumRowsVariable(withVendor, 'RowsInserted')).toEqual([])

    const s1 = applyWirePatches(withVendor, patchAttachmentBlobTableName(withVendor, 'F55DOCS'))
    expect(diffWireTrees(withVendor, s1).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].blobTableDetails.tableName',
    ])

    const s2 = applyWirePatches(s1, patchAttachmentBlobTargetType(s1, 'view'))
    expect(diffWireTrees(s1, s2).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].blobTableDetails.targetType',
    ])

    const s3 = applyWirePatches(s2, patchAttachmentBlobColumnAlias(s2, 'DOCPDF'))
    expect(diffWireTrees(s2, s3).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].blobTableDetails.blobColumnAlias',
    ])

    const s4 = applyWirePatches(s3, patchAttachmentBlobFileName(s3, '${PdfName}'))
    expect(diffWireTrees(s3, s4).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].blobTableDetails.fileName',
    ])

    const s5 = applyWirePatches(s4, patchAttachmentBlobRemoveFile(s4, true))
    expect(diffWireTrees(s4, s5).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].blobTableDetails.removeFile',
    ])

    const s6 = applyWirePatches(s5, patchAttachmentBlobStatusVariable(s5, 'OutStatus'))
    expect(diffWireTrees(s5, s6).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].blobTableDetails.statusVariable',
    ])

    const s7 = applyWirePatches(s6, patchAttachmentBlobNumRowsVariable(s6, 'OutCount'))
    expect(diffWireTrees(s6, s7).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].blobTableDetails.numRowsChangedVariable',
    ])

    expect(readWirePath(s7, ['vendorRoot', 'keep']).value).toBe(1)
    expect(readWirePath(s7, ['serviceRequestSteps', 0, 'vendorStepTag']).value).toBe(
      'preserve-step',
    )
    expect(
      readWirePath(s7, ['serviceRequestSteps', 0, 'blobTableDetails', 'vendorBlobTag']).value,
    ).toBe('preserve-blob')

    // 4. Edit blobTableFields[]: insert, edit ddAlias/type/value, move, delete, plus opaque item preservation
    const ins1 = applyWirePatches(
      s7,
      patchInsertAttachmentBlobField(s7, {
        ddAlias: 'DCTO',
        type: 'String',
        value: '${OrderType}',
      }),
    )
    expect(readAttachmentEditorModel(ins1).blob.blobTableFields).toHaveLength(2)
    expect(readAttachmentEditorModel(ins1).blob.blobTableFields[1]).toMatchObject({
      index: 1,
      rawIndex: 1,
      ddAlias: 'DCTO',
      type: 'String',
      value: '${OrderType}',
    })

    const edAlias = applyWirePatches(ins1, patchAttachmentBlobField(ins1, 1, 'ddAlias', 'KCOO'))
    expect(diffWireTrees(ins1, edAlias).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].blobTableDetails.blobTableFields[1].ddAlias',
    ])
    expect(patchAttachmentBlobField(edAlias, 1, 'ddAlias', 'KCOO')).toEqual([])

    const edType = applyWirePatches(edAlias, patchAttachmentBlobField(edAlias, 1, 'type', 'Date'))
    expect(diffWireTrees(edAlias, edType).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].blobTableDetails.blobTableFields[1].type',
    ])

    const edVal = applyWirePatches(
      edType,
      patchAttachmentBlobField(edType, 1, 'value', '${Company}'),
    )
    expect(diffWireTrees(edType, edVal).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].blobTableDetails.blobTableFields[1].value',
    ])

    const moved = applyWirePatches(edVal, patchMoveAttachmentBlobField(edVal, 1, 0))
    expect(readAttachmentEditorModel(moved).blob.blobTableFields.map((r) => r.ddAlias)).toEqual([
      'KCOO',
      'DOCO',
    ])
    expect(patchMoveAttachmentBlobField(moved, 0, 0)).toEqual([])
    expect(patchMoveAttachmentBlobField(moved, 0, 99)).toEqual([])

    const deleted = applyWirePatches(moved, patchDeleteAttachmentBlobField(moved, 0))
    expect(readAttachmentEditorModel(deleted).blob.blobTableFields.map((r) => r.ddAlias)).toEqual([
      'DOCO',
    ])
    expect(patchDeleteAttachmentBlobField(deleted, 9)).toEqual([])

    // Opaque items in blobTableFields[] and malformed containers fail closed cleanly
    const withOpaque: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'attachments',
          blobTable: true,
          blobTableDetails: {
            tableName: 'F55BLOB',
            crudOp: 'INSERT',
            blobTableFields: [null, { ddAlias: 'DOCO', type: 'Numeric', value: '1', vendorRow: 9 }],
          },
        },
      ],
    }
    const opView = readAttachmentEditorModel(withOpaque)
    expect(opView.blob.blobTableFields).toHaveLength(1)
    expect(opView.blob.blobTableFields[0]!.rawIndex).toBe(1)
    const opEdited = applyWirePatches(
      withOpaque,
      patchAttachmentBlobField(withOpaque, 0, 'value', '2'),
    )
    expect(
      readWirePath(opEdited, ['serviceRequestSteps', 0, 'blobTableDetails', 'blobTableFields', 0])
        .value,
    ).toBeNull()
    expect(
      readWirePath(opEdited, [
        'serviceRequestSteps',
        0,
        'blobTableDetails',
        'blobTableFields',
        1,
        'vendorRow',
      ]).value,
    ).toBe(9)

    const malformed: Record<string, unknown> = {
      serviceRequestSteps: [{ type: 'attachments', blobTable: true, blobTableDetails: 'bad' }],
    }
    expect(readAttachmentEditorModel(malformed).blob.blobTableFields).toEqual([])
    expect(patchInsertAttachmentBlobField(malformed, { ddAlias: 'DOCO' })).toEqual([])
    expect(patchAttachmentBlobTableName(malformed, 'F55')).toEqual([])

    // Positional insert at 0 preserves opaque slot 0; clear field with undefined; empty string on absent key is no-op
    const opPosIns = applyWirePatches(
      withOpaque,
      patchInsertAttachmentBlobField(
        withOpaque,
        { ddAlias: 'DCTO', type: 'String', value: 'SO' },
        0,
      ),
    )
    expect(
      readWirePath(opPosIns, ['serviceRequestSteps', 0, 'blobTableDetails', 'blobTableFields', 0])
        .value,
    ).toBeNull()
    expect(readAttachmentEditorModel(opPosIns).blob.blobTableFields.map((r) => r.ddAlias)).toEqual([
      'DCTO',
      'DOCO',
    ])
    const clearedField = applyWirePatches(
      opPosIns,
      patchAttachmentBlobField(opPosIns, 0, 'value', undefined),
    )
    expect(
      readWirePath(clearedField, [
        'serviceRequestSteps',
        0,
        'blobTableDetails',
        'blobTableFields',
        1,
        'value',
      ]).present,
    ).toBe(false)
    expect(patchAttachmentBlobStatusVariable({}, '')).toEqual([])
    expect(patchAttachmentBlobRemoveFile(withVendor, undefined)).toEqual([
      { op: 'clear', path: ['serviceRequestSteps', 0, 'blobTableDetails', 'removeFile'] },
    ])

    // Empty BLOB -> MO requires no confirmation; MO with only switches on -> BLOB confirms
    const emptyBlob = { serviceRequestSteps: [{ type: 'attachments', blobTable: true }] }
    const emptyBlobToMo = planAttachmentModeSwitch(emptyBlob, 'media_object')
    expect(emptyBlobToMo.needsConfirmation).toBe(false)
    expect(emptyBlobToMo.discardSummary).toBe('')

    const switchesOnlyMo = {
      serviceRequestSteps: [{ type: 'attachments', appendOnNewLine: true }],
    }
    const switchesToBlob = planAttachmentModeSwitch(switchesOnlyMo, 'blob_table')
    expect(switchesToBlob.needsConfirmation).toBe(true)
    expect(switchesToBlob.discardSummary).toBe('Text and file options will be removed')

    // Unknown crudOp falls back to raw value as label; flat root blobTableDetails patches inside blobTableDetails
    const flatDetails: Record<string, unknown> = {
      blobTable: true,
      blobTableDetails: { tableName: 'F55', crudOp: 'UPSERT' },
    }
    expect(readAttachmentEditorModel(flatDetails).blob.crudOpLabel).toBe('UPSERT')
    const flatDetailsCol = applyWirePatches(
      flatDetails,
      patchAttachmentBlobColumnAlias(flatDetails, 'BLOB1'),
    )
    expect(diffWireTrees(flatDetails, flatDetailsCol).map((d) => d.path)).toEqual([
      'blobTableDetails.blobColumnAlias',
    ])
    expect(Object.hasOwn(flatDetailsCol, 'serviceRequestSteps')).toBe(false)
  })
})
