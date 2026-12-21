import { describe, expect, it } from 'vite-plus/test'

import {
  applyWirePatches,
  diffWireTrees,
  formatWirePath,
  getFamilySchema,
  isWirePathEditable,
  isWirePathVerified,
  readWirePath,
  schemaFieldPath,
  UNVERIFIED_WIRE_SPELLINGS,
} from './graph-ir.ts'
import {
  patchDeleteReportLanguage,
  patchDeleteReportRiValue,
  patchInsertReportLanguage,
  patchInsertReportRiValue,
  patchMoveReportLanguage,
  patchMoveReportRiValue,
  patchReportAllowVars,
  patchReportDownloadImmediately,
  patchReportFireAndForget,
  patchReportJdeDebugLog,
  patchReportJdeLog,
  patchReportJobQueue,
  patchReportKeepTempFiles,
  patchReportLanguage,
  patchReportLoggingLevel,
  patchReportMode,
  patchReportName,
  patchReportOverrideJobQueue,
  patchReportOverwriteFile,
  patchReportPrintOption,
  patchReportRiValueField,
  patchReportVersion,
  planReportModeSwitch,
  readReportEditorModel,
} from './report-editor-model.ts'

const STEP0 = ['serviceRequestSteps', 0] as const
const UBE0 = ['serviceRequestSteps', 0, 'launchUBERequest'] as const

function nativeNestedReportFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_RunR42565',
    omwObjectName: 'SREQ_27JDE',
    shortDesc: 'Print invoice UBE',
    productCode: '42',
    studioVersion: '9.2.26.2',
    vendorRootTag: 'keep-root',
    serviceRequestSteps: [
      {
        type: 'launchUBERequest',
        downloadImmediately: false,
        keepTempFiles: false,
        overwriteFile: true,
        vendorStepTag: 'keep-step',
        launchUBERequest: {
          reportName: 'R42565',
          reportVersion: 'XJDE0001',
          allowVars: false,
          fireAndForget: false,
          overrideJobQueue: true,
          jobQueue: 'QBATCH',
          riValues: [{ id: '1', value: '1001', vendorRi: 'keep-ri' }],
          printOptions: {
            printer: 'PRT01',
            numberCopies: 1,
            orientation: 'Portrait',
            paperType: 'Letter',
            printImmediate: false,
            saveCSV: true,
            savePDL: false,
            vendorPrint: 'keep-print',
          },
          jdeLog: false,
          jdeDebugLog: false,
          reportLoggingLevel: '0',
          biReportLanguages: ['E'],
          vendorUbeTag: 'keep-ube',
        },
      },
    ],
  }
}

function flatAliasedReportFixture(): Record<string, unknown> {
  return {
    name: 'R1',
    ubeName: 'R42565',
    version: 'XJDE0001',
    fireAndForget: false,
    vendorFlat: 'keep-flat',
  }
}

function downloadModeReportFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_DownloadR42565',
    shortDesc: 'Download existing report output',
    serviceRequestSteps: [
      {
        type: 'launchUBERequest',
        downloadImmediately: true,
        keepTempFiles: true,
        overwriteFile: false,
        vendorDownloadStep: 'keep-dl',
        launchUBERequest: {
          reportName: 'R42565',
          reportVersion: 'XJDE0001',
        },
      },
    ],
  }
}

function assertNoRootShadowKeys(doc: Readonly<Record<string, unknown>>): void {
  for (const key of [
    'reportName',
    'ubeName',
    'reportVersion',
    'version',
    'allowVars',
    'fireAndForget',
    'overrideJobQueue',
    'jobQueue',
    'downloadImmediately',
    'keepTempFiles',
    'overwriteFile',
    'riValues',
    'printOptions',
    'jdeLog',
    'jdeDebugLog',
    'reportLoggingLevel',
    'biReportLanguages',
  ]) {
    expect(Object.hasOwn(doc, key), `unexpected root shadow key ${key}`).toBe(false)
  }
}

describe('op1-c1a pure FamilySchema-resolved Report (UBE) editor model and WirePatch builders', () => {
  it('AT1: reads native nested Report snapshot faithfully and emits [] (zero delta) on every unchanged edit', () => {
    const raw = nativeNestedReportFixture()
    const view = readReportEditorModel(raw)

    expect(view.mode).toBe('run')
    expect(view.isFlat).toBe(false)
    expect(view.stepPath).toEqual([...STEP0])
    expect(view.basePath).toEqual([...UBE0])

    expect(view.reportName).toBe('R42565')
    expect(view.reportNamePath).toEqual([...UBE0, 'reportName'])
    expect(view.reportVersion).toBe('XJDE0001')
    expect(view.reportVersionPath).toEqual([...UBE0, 'reportVersion'])
    expect(view.allowVars).toBe(false)
    expect(view.allowVarsPath).toEqual([...UBE0, 'allowVars'])
    expect(view.fireAndForget).toBe(false)
    expect(view.fireAndForgetPath).toEqual([...UBE0, 'fireAndForget'])
    expect(view.overrideJobQueue).toBe(true)
    expect(view.overrideJobQueuePath).toEqual([...UBE0, 'overrideJobQueue'])
    expect(view.jobQueue).toBe('QBATCH')
    expect(view.jobQueuePath).toEqual([...UBE0, 'jobQueue'])

    expect(view.downloadImmediately).toBe(false)
    expect(view.downloadImmediatelyPath).toEqual([...STEP0, 'downloadImmediately'])
    expect(view.keepTempFiles).toBe(false)
    expect(view.keepTempFilesPath).toEqual([...STEP0, 'keepTempFiles'])
    expect(view.overwriteFile).toBe(true)
    expect(view.overwriteFilePath).toEqual([...STEP0, 'overwriteFile'])

    expect(view.riValues).toEqual([
      { index: 0, rawIndex: 0, wirePath: [...UBE0, 'riValues', 0], id: '1', value: '1001' },
    ])
    expect(view.printOptions).toEqual({
      printer: 'PRT01',
      numberCopies: 1,
      orientation: 'Portrait',
      paperType: 'Letter',
      printImmediate: false,
      saveCSV: true,
      savePDL: false,
    })
    expect(view.logging).toEqual({
      jdeLog: false,
      jdeDebugLog: false,
      reportLoggingLevel: '0',
    })
    expect(view.biReportLanguages).toEqual([
      { index: 0, rawIndex: 0, wirePath: [...UBE0, 'biReportLanguages', 0], language: 'E' },
    ])

    // Every setter / patch builder called with the unchanged value emits [] (zero delta)
    expect(planReportModeSwitch(raw, 'run')).toEqual({
      currentMode: 'run',
      nextMode: 'run',
      currentLabel: 'Run a report',
      nextLabel: 'Run a report',
      needsConfirmation: false,
      discardSummary: '',
      patches: [],
    })
    expect(patchReportMode(raw, 'run')).toEqual([])
    expect(patchReportName(raw, 'R42565')).toEqual([])
    expect(patchReportVersion(raw, 'XJDE0001')).toEqual([])
    expect(patchReportAllowVars(raw, false)).toEqual([])
    expect(patchReportFireAndForget(raw, false)).toEqual([])
    expect(patchReportOverrideJobQueue(raw, true)).toEqual([])
    expect(patchReportJobQueue(raw, 'QBATCH')).toEqual([])
    expect(patchReportDownloadImmediately(raw, false)).toEqual([])
    expect(patchReportKeepTempFiles(raw, false)).toEqual([])
    expect(patchReportOverwriteFile(raw, true)).toEqual([])
    expect(patchReportRiValueField(raw, 0, 'id', '1')).toEqual([])
    expect(patchReportRiValueField(raw, 0, 'value', '1001')).toEqual([])
    expect(patchMoveReportRiValue(raw, 0, 0)).toEqual([])
    expect(patchReportPrintOption(raw, 'printer', 'PRT01')).toEqual([])
    expect(patchReportPrintOption(raw, 'numberCopies', 1)).toEqual([])
    expect(patchReportPrintOption(raw, 'orientation', 'Portrait')).toEqual([])
    expect(patchReportPrintOption(raw, 'paperType', 'Letter')).toEqual([])
    expect(patchReportPrintOption(raw, 'printImmediate', false)).toEqual([])
    expect(patchReportPrintOption(raw, 'saveCSV', true)).toEqual([])
    expect(patchReportPrintOption(raw, 'savePDL', false)).toEqual([])
    expect(patchReportJdeLog(raw, false)).toEqual([])
    expect(patchReportJdeDebugLog(raw, false)).toEqual([])
    expect(patchReportLoggingLevel(raw, '0')).toEqual([])
    expect(patchReportLanguage(raw, 0, 'E')).toEqual([])
    expect(patchMoveReportLanguage(raw, 0, 0)).toEqual([])
  })

  it('AT2: resolves and patches flat/aliased Report snapshots in place without creating a shadow serviceRequestSteps container', () => {
    const schema = getFamilySchema('report')
    const raw = flatAliasedReportFixture()

    expect(
      schemaFieldPath(
        schema.fields.find((f) => f.id === 'reportName')!,
        raw,
      ),
    ).toEqual(['ubeName'])
    expect(
      schemaFieldPath(
        schema.fields.find((f) => f.id === 'reportVersion')!,
        raw,
      ),
    ).toEqual(['version'])
    expect(
      schemaFieldPath(
        schema.fields.find((f) => f.id === 'fireAndForget')!,
        raw,
      ),
    ).toEqual(['fireAndForget'])

    const view = readReportEditorModel(raw)
    expect(view.mode).toBe('run')
    expect(view.isFlat).toBe(true)
    expect(view.stepPath).toEqual([])
    expect(view.basePath).toEqual([])
    expect(view.reportName).toBe('R42565')
    expect(view.reportNamePath).toEqual(['ubeName'])
    expect(view.reportVersion).toBe('XJDE0001')
    expect(view.reportVersionPath).toEqual(['version'])
    expect(view.fireAndForget).toBe(false)
    expect(view.fireAndForgetPath).toEqual(['fireAndForget'])

    // No-op edits on flat snapshot emit []
    expect(patchReportName(raw, 'R42565')).toEqual([])
    expect(patchReportVersion(raw, 'XJDE0001')).toEqual([])
    expect(patchReportFireAndForget(raw, false)).toEqual([])

    const pName = patchReportName(raw, 'R43500')
    expect(pName).toEqual([{ op: 'set', path: ['ubeName'], value: 'R43500' }])
    let cur = applyWirePatches(raw, pName)

    const pVer = patchReportVersion(cur, 'ZJDE0002')
    expect(pVer).toEqual([{ op: 'set', path: ['version'], value: 'ZJDE0002' }])
    cur = applyWirePatches(cur, pVer)

    const pFaf = patchReportFireAndForget(cur, true)
    expect(pFaf).toEqual([{ op: 'set', path: ['fireAndForget'], value: true }])
    cur = applyWirePatches(cur, pFaf)

    // Flat edits never fabricate serviceRequestSteps or duplicate reportName/reportVersion keys
    expect(Object.hasOwn(cur, 'serviceRequestSteps')).toBe(false)
    expect(Object.hasOwn(cur, 'reportName')).toBe(false)
    expect(Object.hasOwn(cur, 'reportVersion')).toBe(false)
    expect(cur).toEqual({
      name: 'R1',
      ubeName: 'R43500',
      version: 'ZJDE0002',
      fireAndForget: true,
      vendorFlat: 'keep-flat',
    })

    // Root reportName/reportVersion snapshot also patches in place
    const rootCanonical: Record<string, unknown> = {
      name: 'R2',
      reportName: 'R014021',
      reportVersion: 'XJDE0001',
    }
    const rootEdited = applyWirePatches(rootCanonical, patchReportName(rootCanonical, 'R014022'))
    expect(Object.hasOwn(rootEdited, 'serviceRequestSteps')).toBe(false)
    expect(Object.hasOwn(rootEdited, 'ubeName')).toBe(false)
    expect(rootEdited['reportName']).toBe('R014022')
    expect(rootEdited['reportVersion']).toBe('XJDE0001')

    // Nested aliased ubeName/version under launchUBERequest also patches in place
    const nestedAliased: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'launchUBERequest',
          launchUBERequest: { ubeName: 'R42565', version: 'XJDE0001' },
        },
      ],
    }
    const nestedAfter = applyWirePatches(
      nestedAliased,
      patchReportVersion(nestedAliased, 'XJDE0009'),
    )
    expect(diffWireTrees(nestedAliased, nestedAfter).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].launchUBERequest.version',
    ])
    expect(readWirePath(nestedAfter, [...UBE0, 'reportVersion']).present).toBe(false)
  })

  it('AT3: seeds serviceRequestSteps[0].type = launchUBERequest on empty {} and writes nested request and step-level paths', () => {
    const empty: Record<string, unknown> = {}
    const emptyView = readReportEditorModel(empty)

    expect(emptyView.mode).toBe('run')
    expect(emptyView.isFlat).toBe(false)
    expect(emptyView.stepPath).toEqual([...STEP0])
    expect(emptyView.basePath).toEqual([...UBE0])
    expect(emptyView.reportName).toBe('')
    expect(emptyView.reportVersion).toBe('')
    expect(emptyView.riValues).toEqual([])
    expect(emptyView.biReportLanguages).toEqual([])

    // Unchanged empty values on {} emit [] (do not fabricate empty containers)
    expect(patchReportName(empty, '')).toEqual([])
    expect(patchReportVersion(empty, '')).toEqual([])
    expect(patchReportJobQueue(empty, '')).toEqual([])
    expect(patchReportAllowVars(empty, undefined)).toEqual([])
    expect(patchReportFireAndForget(empty, undefined)).toEqual([])
    expect(patchReportOverrideJobQueue(empty, undefined)).toEqual([])
    expect(patchReportDownloadImmediately(empty, undefined)).toEqual([])
    expect(patchReportKeepTempFiles(empty, undefined)).toEqual([])
    expect(patchReportOverwriteFile(empty, undefined)).toEqual([])
    expect(patchReportPrintOption(empty, 'printer', '')).toEqual([])
    expect(patchReportPrintOption(empty, 'numberCopies', undefined)).toEqual([])
    expect(patchReportJdeLog(empty, undefined)).toEqual([])
    expect(patchReportJdeDebugLog(empty, undefined)).toEqual([])
    expect(patchReportLoggingLevel(empty, '')).toEqual([])

    // Patching reportName on {} seeds type and writes under launchUBERequest.reportName
    const pName = patchReportName(empty, 'R42565')
    expect(pName).toEqual([
      { op: 'set', path: [...STEP0, 'type'], value: 'launchUBERequest' },
      { op: 'set', path: [...UBE0, 'reportName'], value: 'R42565' },
    ])
    const afterName = applyWirePatches(empty, pName)
    expect(afterName).toEqual({
      serviceRequestSteps: [
        {
          type: 'launchUBERequest',
          launchUBERequest: { reportName: 'R42565' },
        },
      ],
    })
    assertNoRootShadowKeys(afterName)

    // Inserting an riValues row on {} seeds type and inserts under launchUBERequest.riValues
    const pRi = patchInsertReportRiValue(empty, { id: '1', value: '1001' })
    expect(pRi).toEqual([
      { op: 'set', path: [...STEP0, 'type'], value: 'launchUBERequest' },
      {
        op: 'insert',
        path: [...UBE0, 'riValues'],
        index: 0,
        value: { id: '1', value: '1001' },
      },
    ])
    const afterRi = applyWirePatches(empty, pRi)
    expect(afterRi).toEqual({
      serviceRequestSteps: [
        {
          type: 'launchUBERequest',
          launchUBERequest: { riValues: [{ id: '1', value: '1001' }] },
        },
      ],
    })
    assertNoRootShadowKeys(afterRi)

    // Patching downloadImmediately on {} seeds type and writes at step level (not under launchUBERequest)
    const pDl = patchReportDownloadImmediately(empty, true)
    expect(pDl).toEqual([
      { op: 'set', path: [...STEP0, 'type'], value: 'launchUBERequest' },
      { op: 'set', path: [...STEP0, 'downloadImmediately'], value: true },
    ])
    const afterDl = applyWirePatches(empty, pDl)
    expect(afterDl).toEqual({
      serviceRequestSteps: [
        {
          type: 'launchUBERequest',
          downloadImmediately: true,
        },
      ],
    })
    expect(readWirePath(afterDl, [...UBE0, 'downloadImmediately']).present).toBe(false)
    assertNoRootShadowKeys(afterDl)
  })

  it('AT4: switches between run and download modes and surgically edits riValues[], printOptions.*, logging, and biReportLanguages[] preserving unrelated keys', () => {
    // 1. Mode detection and switching between 'run' and 'download'
    const runRaw = nativeNestedReportFixture()
    expect(readReportEditorModel(runRaw).mode).toBe('run')

    const dlRaw = downloadModeReportFixture()
    expect(readReportEditorModel(dlRaw).mode).toBe('download')

    // Run snapshot with downloadImmediately: true AND fireAndForget: false stays in 'run' mode
    const runWithDl = applyWirePatches(runRaw, patchReportDownloadImmediately(runRaw, true))
    expect(readReportEditorModel(runWithDl).mode).toBe('run')
    expect(readReportEditorModel(runWithDl).downloadImmediately).toBe(true)

    // Switching run -> download sets downloadImmediately: true and clears fireAndForget
    const toDownload = planReportModeSwitch(runRaw, 'download')
    expect(toDownload.currentMode).toBe('run')
    expect(toDownload.nextMode).toBe('download')
    expect(toDownload.currentLabel).toBe('Run a report')
    expect(toDownload.nextLabel).toBe('Download an existing report')
    expect(toDownload.needsConfirmation).toBe(false)
    expect(toDownload.discardSummary).toBe('')
    const afterDownload = applyWirePatches(runRaw, toDownload.patches)
    expect(
      diffWireTrees(runRaw, afterDownload)
        .map((d) => d.path)
        .sort(),
    ).toEqual([
      'serviceRequestSteps[0].downloadImmediately',
      'serviceRequestSteps[0].launchUBERequest.fireAndForget',
    ])
    expect(readReportEditorModel(afterDownload).mode).toBe('download')
    expect(readReportEditorModel(afterDownload).downloadImmediately).toBe(true)
    expect(readReportEditorModel(afterDownload).fireAndForget).toBeUndefined()
    expect(patchReportMode(afterDownload, 'download')).toEqual([])

    // Switching run (with fireAndForget: true) -> download flags confirmation
    const fafRun = applyWirePatches(runRaw, patchReportFireAndForget(runRaw, true))
    const fafToDl = planReportModeSwitch(fafRun, 'download')
    expect(fafToDl.needsConfirmation).toBe(true)
    expect(fafToDl.discardSummary.length).toBeGreaterThan(0)

    // Switching download -> run sets downloadImmediately: false and preserves unrelated keys
    const toRun = planReportModeSwitch(dlRaw, 'run')
    expect(toRun.currentMode).toBe('download')
    expect(toRun.nextMode).toBe('run')
    expect(toRun.currentLabel).toBe('Download an existing report')
    expect(toRun.nextLabel).toBe('Run a report')
    expect(toRun.needsConfirmation).toBe(false)
    const afterBackRun = applyWirePatches(dlRaw, toRun.patches)
    expect(diffWireTrees(dlRaw, afterBackRun).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].downloadImmediately',
    ])
    expect(readReportEditorModel(afterBackRun).mode).toBe('run')
    expect(readWirePath(afterBackRun, [...STEP0, 'vendorDownloadStep']).value).toBe('keep-dl')
    expect(readWirePath(afterBackRun, [...UBE0, 'reportName']).value).toBe('R42565')

    // 2. riValues[]: insert, edit id/value, move, delete (with opaque item preservation)
    let cur = runRaw
    const riIns = patchInsertReportRiValue(cur, { id: '2', value: '2002' })
    cur = applyWirePatches(cur, riIns)
    expect(readReportEditorModel(cur).riValues.map((r) => `${r.id}=${r.value}`)).toEqual([
      '1=1001',
      '2=2002',
    ])

    const riEditId = patchReportRiValueField(cur, 1, 'id', '3')
    const riEditVal = patchReportRiValueField(cur, 1, 'value', '3003')
    cur = applyWirePatches(cur, [...riEditId, ...riEditVal])
    expect(readReportEditorModel(cur).riValues.map((r) => `${r.id}=${r.value}`)).toEqual([
      '1=1001',
      '3=3003',
    ])
    expect(readWirePath(cur, [...UBE0, 'riValues', 0, 'vendorRi']).value).toBe('keep-ri')

    cur = applyWirePatches(cur, patchMoveReportRiValue(cur, 1, 0))
    expect(readReportEditorModel(cur).riValues.map((r) => `${r.id}=${r.value}`)).toEqual([
      '3=3003',
      '1=1001',
    ])

    cur = applyWirePatches(cur, patchDeleteReportRiValue(cur, 0))
    expect(readReportEditorModel(cur).riValues.map((r) => `${r.id}=${r.value}`)).toEqual(['1=1001'])
    expect(patchDeleteReportRiValue(cur, 5)).toEqual([])
    expect(patchMoveReportRiValue(cur, 0, 5)).toEqual([])

    // 3. printOptions.* surgical edits
    const beforePrint = cur
    cur = applyWirePatches(cur, [
      ...patchReportPrintOption(cur, 'printer', 'PRT02'),
      ...patchReportPrintOption(cur, 'numberCopies', 3),
      ...patchReportPrintOption(cur, 'orientation', 'Landscape'),
      ...patchReportPrintOption(cur, 'paperType', 'A4'),
      ...patchReportPrintOption(cur, 'printImmediate', true),
      ...patchReportPrintOption(cur, 'saveCSV', false),
      ...patchReportPrintOption(cur, 'savePDL', true),
    ])
    expect(
      diffWireTrees(beforePrint, cur)
        .map((d) => d.path)
        .sort(),
    ).toEqual([
      'serviceRequestSteps[0].launchUBERequest.printOptions.numberCopies',
      'serviceRequestSteps[0].launchUBERequest.printOptions.orientation',
      'serviceRequestSteps[0].launchUBERequest.printOptions.paperType',
      'serviceRequestSteps[0].launchUBERequest.printOptions.printImmediate',
      'serviceRequestSteps[0].launchUBERequest.printOptions.printer',
      'serviceRequestSteps[0].launchUBERequest.printOptions.saveCSV',
      'serviceRequestSteps[0].launchUBERequest.printOptions.savePDL',
    ])
    expect(readReportEditorModel(cur).printOptions).toEqual({
      printer: 'PRT02',
      numberCopies: 3,
      orientation: 'Landscape',
      paperType: 'A4',
      printImmediate: true,
      saveCSV: false,
      savePDL: true,
    })
    expect(readWirePath(cur, [...UBE0, 'printOptions', 'vendorPrint']).value).toBe('keep-print')

    // 4. Logging fields: jdeLog, jdeDebugLog, reportLoggingLevel
    const beforeLog = cur
    cur = applyWirePatches(cur, [
      ...patchReportJdeLog(cur, true),
      ...patchReportJdeDebugLog(cur, true),
      ...patchReportLoggingLevel(cur, '2'),
    ])
    expect(
      diffWireTrees(beforeLog, cur)
        .map((d) => d.path)
        .sort(),
    ).toEqual([
      'serviceRequestSteps[0].launchUBERequest.jdeDebugLog',
      'serviceRequestSteps[0].launchUBERequest.jdeLog',
      'serviceRequestSteps[0].launchUBERequest.reportLoggingLevel',
    ])
    expect(readReportEditorModel(cur).logging).toEqual({
      jdeLog: true,
      jdeDebugLog: true,
      reportLoggingLevel: '2',
    })

    // 5. biReportLanguages[]: insert, edit, move, delete
    const beforeLang = cur
    cur = applyWirePatches(cur, patchInsertReportLanguage(cur, 'F'))
    expect(readReportEditorModel(cur).biReportLanguages.map((l) => l.language)).toEqual(['E', 'F'])

    cur = applyWirePatches(cur, patchReportLanguage(cur, 1, 'S'))
    expect(readReportEditorModel(cur).biReportLanguages.map((l) => l.language)).toEqual(['E', 'S'])

    cur = applyWirePatches(cur, patchMoveReportLanguage(cur, 1, 0))
    expect(readReportEditorModel(cur).biReportLanguages.map((l) => l.language)).toEqual(['S', 'E'])

    cur = applyWirePatches(cur, patchDeleteReportLanguage(cur, 0))
    expect(readReportEditorModel(cur).biReportLanguages.map((l) => l.language)).toEqual(['E'])
    expect(diffWireTrees(beforeLang, cur)).toEqual([])

    // 6. All unrelated vendor keys remain completely untouched
    expect(cur['vendorRootTag']).toBe('keep-root')
    expect(readWirePath(cur, [...STEP0, 'vendorStepTag']).value).toBe('keep-step')
    expect(readWirePath(cur, [...UBE0, 'vendorUbeTag']).value).toBe('keep-ube')
    assertNoRootShadowKeys(cur)

    // 7. Opaque entries inside riValues and biReportLanguages are preserved byte-for-byte
    const opaque: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'launchUBERequest',
          launchUBERequest: {
            reportName: 'R42565',
            riValues: [null, { id: '1', value: 'A' }, 'raw-token'],
            biReportLanguages: [null, 'E', 99],
          },
        },
      ],
    }
    const opaqueView = readReportEditorModel(opaque)
    expect(opaqueView.riValues).toHaveLength(1)
    expect(opaqueView.riValues[0]?.rawIndex).toBe(1)
    expect(opaqueView.biReportLanguages).toHaveLength(1)
    expect(opaqueView.biReportLanguages[0]?.rawIndex).toBe(1)

    const opaqueEdited = applyWirePatches(opaque, [
      ...patchReportRiValueField(opaque, 0, 'value', 'B'),
      ...patchReportLanguage(opaque, 0, 'D'),
    ])
    expect(readWirePath(opaqueEdited, [...UBE0, 'riValues']).value).toEqual([
      null,
      { id: '1', value: 'B' },
      'raw-token',
    ])
    expect(readWirePath(opaqueEdited, [...UBE0, 'biReportLanguages']).value).toEqual([
      null,
      'D',
      99,
    ])
  })

  it('AT5: matches every editableFlags entry against isWirePathEditable and isWirePathVerified from FamilySchema and UNVERIFIED_WIRE_SPELLINGS', () => {
    for (const fixture of [nativeNestedReportFixture(), flatAliasedReportFixture(), {}]) {
      const view = readReportEditorModel(fixture)
      const checks: readonly (readonly [
        keyof typeof view.editableFlags,
        keyof typeof view.editableFlags,
        readonly (string | number | { readonly jsonKey: string })[],
      ])[] = [
        ['reportName', 'reportNameVerified', view.reportNamePath],
        ['reportVersion', 'reportVersionVerified', view.reportVersionPath],
        ['fireAndForget', 'fireAndForgetVerified', view.fireAndForgetPath],
        ['overrideJobQueue', 'overrideJobQueueVerified', view.overrideJobQueuePath],
        ['jobQueue', 'jobQueueVerified', view.jobQueuePath],
        ['allowVars', 'allowVarsVerified', view.allowVarsPath],
        ['downloadImmediately', 'downloadImmediatelyVerified', view.downloadImmediatelyPath],
        ['keepTempFiles', 'keepTempFilesVerified', view.keepTempFilesPath],
        ['overwriteFile', 'overwriteFileVerified', view.overwriteFilePath],
        ['riValues', 'riValuesVerified', [...view.basePath, 'riValues']],
        ['printOptions', 'printOptionsVerified', [...view.basePath, 'printOptions']],
        ['jdeLog', 'jdeLogVerified', [...view.basePath, 'jdeLog']],
        ['jdeDebugLog', 'jdeDebugLogVerified', [...view.basePath, 'jdeDebugLog']],
        [
          'reportLoggingLevel',
          'reportLoggingLevelVerified',
          [...view.basePath, 'reportLoggingLevel'],
        ],
        ['biReportLanguages', 'biReportLanguagesVerified', [...view.basePath, 'biReportLanguages']],
      ]

      for (const [editKey, verifiedKey, wirePath] of checks) {
        const formatted = formatWirePath(wirePath)
        expect(view.editableFlags[editKey], `editable mismatch for ${formatted}`).toBe(
          isWirePathEditable('report', formatted),
        )
        expect(view.editableFlags[verifiedKey], `verified mismatch for ${formatted}`).toBe(
          isWirePathVerified('report', formatted),
        )
      }

      // The 5 schema-modeled Report fields are verified and editable
      expect(view.editableFlags.reportName).toBe(true)
      expect(view.editableFlags.reportNameVerified).toBe(true)
      expect(view.editableFlags.reportVersion).toBe(true)
      expect(view.editableFlags.reportVersionVerified).toBe(true)
      expect(view.editableFlags.fireAndForget).toBe(true)
      expect(view.editableFlags.fireAndForgetVerified).toBe(true)
      expect(view.editableFlags.overrideJobQueue).toBe(true)
      expect(view.editableFlags.overrideJobQueueVerified).toBe(true)
      expect(view.editableFlags.jobQueue).toBe(true)
      expect(view.editableFlags.jobQueueVerified).toBe(true)
    }

    // Confirm UNVERIFIED_WIRE_SPELLINGS agrees with FamilySchema for report
    const reportGates = UNVERIFIED_WIRE_SPELLINGS.filter((s) => s.componentId === 'report')
    expect(reportGates).toEqual([])
  })

  it('handles clears, positional inserts, numeric string preservation, flat non-schema keys, and malformed containers safely', () => {
    const raw = nativeNestedReportFixture()

    // Clears remove targeted keys cleanly
    const cleared = applyWirePatches(raw, [
      ...patchReportName(raw, undefined),
      ...patchReportVersion(raw, undefined),
      ...patchReportAllowVars(raw, undefined),
      ...patchReportFireAndForget(raw, undefined),
      ...patchReportOverrideJobQueue(raw, undefined),
      ...patchReportJobQueue(raw, undefined),
      ...patchReportDownloadImmediately(raw, undefined),
      ...patchReportKeepTempFiles(raw, undefined),
      ...patchReportOverwriteFile(raw, undefined),
      ...patchReportPrintOption(raw, 'printer', undefined),
      ...patchReportPrintOption(raw, 'numberCopies', undefined),
      ...patchReportPrintOption(raw, 'printImmediate', undefined),
      ...patchReportJdeLog(raw, undefined),
      ...patchReportJdeDebugLog(raw, undefined),
      ...patchReportLoggingLevel(raw, undefined),
      ...patchReportRiValueField(raw, 0, 'value', undefined),
    ])
    expect(readWirePath(cleared, [...UBE0, 'reportName']).present).toBe(false)
    expect(readWirePath(cleared, [...UBE0, 'fireAndForget']).present).toBe(false)
    expect(readWirePath(cleared, [...STEP0, 'downloadImmediately']).present).toBe(false)
    expect(readWirePath(cleared, [...UBE0, 'printOptions', 'numberCopies']).present).toBe(false)
    expect(readWirePath(cleared, [...UBE0, 'jdeLog']).present).toBe(false)
    expect(readWirePath(cleared, [...UBE0, 'reportLoggingLevel']).present).toBe(false)
    expect(readWirePath(cleared, [...UBE0, 'riValues', 0, 'value']).present).toBe(false)
    // Re-clearing absent fields emits []
    expect(patchReportName(cleared, undefined)).toEqual([])
    expect(patchReportPrintOption(cleared, 'printer', undefined)).toEqual([])
    expect(patchReportPrintOption(cleared, 'numberCopies', undefined)).toEqual([])
    expect(patchReportLoggingLevel(cleared, undefined)).toEqual([])

    // Positional insert at 0 and negative clamps to first row; out-of-range edits return []
    const ins0 = applyWirePatches(
      raw,
      patchInsertReportRiValue(raw, { id: '0', value: 'FIRST' }, 0),
    )
    expect(readReportEditorModel(ins0).riValues.map((r) => r.id)).toEqual(['0', '1'])
    const insNeg = applyWirePatches(raw, patchInsertReportLanguage(raw, 'D', -2))
    expect(readReportEditorModel(insNeg).biReportLanguages.map((l) => l.language)).toEqual([
      'D',
      'E',
    ])
    expect(patchInsertReportLanguage(raw)).toEqual([
      { op: 'insert', path: [...UBE0, 'biReportLanguages'], index: 1, value: '' },
    ])
    expect(patchReportRiValueField(raw, 9, 'id', 'x')).toEqual([])
    expect(patchReportRiValueField(raw, 0, 'bad' as 'id', 'x')).toEqual([])
    expect(patchReportLanguage(raw, 9, 'Z')).toEqual([])
    expect(patchMoveReportLanguage(raw, 0, 9)).toEqual([])
    expect(patchDeleteReportLanguage(raw, 9)).toEqual([])

    // Numeric string preservation for numberCopies and numeric reportLoggingLevel
    const strNumRaw: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'launchUBERequest',
          launchUBERequest: {
            reportName: 'R42565',
            printOptions: { numberCopies: '2' },
            reportLoggingLevel: 3,
          },
        },
      ],
    }
    const strNumView = readReportEditorModel(strNumRaw)
    expect(strNumView.printOptions.numberCopies).toBe(2)
    expect(strNumView.logging.reportLoggingLevel).toBe('3')
    expect(patchReportPrintOption(strNumRaw, 'numberCopies', 2)).toEqual([])
    expect(patchReportPrintOption(strNumRaw, 'numberCopies', Number.NaN)).toEqual([])
    expect(patchReportPrintOption(strNumRaw, 'bad' as 'printer', 'x')).toEqual([])
    expect(patchReportLoggingLevel(strNumRaw, '3')).toEqual([])
    const strNumAfter = applyWirePatches(
      strNumRaw,
      patchReportPrintOption(strNumRaw, 'numberCopies', 4),
    )
    expect(readWirePath(strNumAfter, [...UBE0, 'printOptions', 'numberCopies']).value).toBe('4')

    // Invalid string numberCopies reads as undefined
    const badCopiesRaw: Record<string, unknown> = {
      serviceRequestSteps: [
        { type: 'launchUBERequest', launchUBERequest: { printOptions: { numberCopies: 'abc' } } },
      ],
    }
    expect(readReportEditorModel(badCopiesRaw).printOptions.numberCopies).toBeUndefined()

    // Empty {} mode switch to download seeds type and sets downloadImmediately: true
    const emptyToDl = planReportModeSwitch({}, 'download')
    expect(emptyToDl.needsConfirmation).toBe(false)
    expect(applyWirePatches({}, emptyToDl.patches)).toEqual({
      serviceRequestSteps: [{ type: 'launchUBERequest', downloadImmediately: true }],
    })

    // Flat snapshot with only non-schema report key stays flat without shadow serviceRequestSteps
    const flatDl: Record<string, unknown> = { name: 'R_DL', downloadImmediately: true }
    const flatDlView = readReportEditorModel(flatDl)
    expect(flatDlView.isFlat).toBe(true)
    expect(flatDlView.mode).toBe('download')
    const flatBackRun = applyWirePatches(flatDl, patchReportMode(flatDl, 'run'))
    expect(Object.hasOwn(flatBackRun, 'serviceRequestSteps')).toBe(false)
    expect(flatBackRun['downloadImmediately']).toBe(false)

    // Malformed containers never throw and emit []
    const malformed: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'launchUBERequest',
          launchUBERequest: { riValues: 'bad', printOptions: 'bad', biReportLanguages: 42 },
        },
      ],
    }
    expect(patchInsertReportRiValue(malformed, { id: '1', value: 'A' })).toEqual([])
    expect(patchReportPrintOption(malformed, 'printer', 'P1')).toEqual([])
    expect(patchReportPrintOption(malformed, 'numberCopies', 2)).toEqual([])
    expect(patchInsertReportLanguage(malformed, 'E')).toEqual([])

    const malformedStep: Record<string, unknown> = { serviceRequestSteps: [null] }
    expect(patchReportName(malformedStep, 'R1')).toEqual([])
    expect(patchReportFireAndForget(malformedStep, true)).toEqual([])
    expect(patchReportDownloadImmediately(malformedStep, true)).toEqual([])
    expect(patchReportLoggingLevel(malformedStep, '1')).toEqual([])
  })
})
