import { describe, expect, it } from 'vite-plus/test'

import { applyWirePatches } from './graph-ir.ts'
import {
  formatLexStatementSentence,
  LEX_STATEMENT_PALETTE,
  patchLexDeleteStatement,
  patchLexDeleteStructureItem,
  patchLexDeleteVariable,
  patchLexIndentStatement,
  patchLexInsertStatement,
  patchLexInsertStructureItem,
  patchLexInsertVariable,
  patchLexMoveStatement,
  patchLexUpdateAssignmentRows,
  patchLexUpdateStatementBody,
  patchLexUpdateStatementLabel,
  patchLexUpdateStatementMeta,
  patchLexUpdateStructureItem,
  patchLexUpdateVariable,
  readLexDefinitionModel,
} from './lex-editor-model.ts'

const UNSUPPORTED_WORKFLOW = {
  type: 'workflow',
  lineNumber: 7,
  title: 'Start WF',
  parameters: { opaque: 42, nested: { keep: ['a', null, true] } },
}

const UNSUPPORTED_SWITCH = {
  type: 'switch',
  lineNumber: 8,
  title: 'Route Status',
  parameters: { expression: 'EV01', cases: [] },
}

function makeSample23Wire(extraStatements: readonly Record<string, unknown>[] = []) {
  const lexDef = {
    isValid: true,
    specVersion: '2',
    maxControlId: 10,
    maxStructId: 2,
    maxVarId: 2,
    name: 'LEX_Sample23',
    structure: [
      { id: 1, name: 'InputAmt', dataType: 'Numeric', ioType: 'IN', dict: 'AEXP', required: true },
      { id: 2, name: 'OutStatus', dataType: 'String', ioType: 'OUT', dict: 'EV01' },
    ],
    variables: [
      { id: 1, name: 'WhileLoop1', dataType: 'Numeric', dict: 'MATH01', defaultValue: '0' },
      { id: 2, name: 'TempNote', dataType: 'String', dict: 'DL01' },
    ],
    statements: [
      {
        type: 'assign',
        lineNumber: 1,
        title: 'Init',
        parameters: { target: { dict: 'EV01' }, source: { value: '0' } },
      },
      {
        type: 'tableIO',
        lineNumber: 2,
        title: 'Fetch F0101',
        parameters: { name: 'F0101', operation: 'fetchSingle' },
      },
      {
        type: 'if',
        lineNumber: 3,
        title: 'Check Amt',
        parameters: {
          condition: {
            left: { dict: 'InputAmt' },
            operation: '>',
            right: { value: '0' },
          },
          if: { statements: [] },
          else: { statements: [] },
        },
      },
      {
        type: 'while',
        lineNumber: 4,
        title: 'Loop Rows',
        parameters: {
          condition: {
            left: { dict: 'WhileLoop1' },
            operation: '<',
            right: { value: '10' },
          },
          statements: [],
        },
      },
      {
        type: 'bsfn',
        lineNumber: 5,
        title: 'Call BSFN',
        parameters: { templateName: 'B4200310', name: 'BeginDoc' },
      },
      {
        type: 'error',
        lineNumber: 6,
        title: 'Emit Error',
        description: 'Invalid input',
        parameters: { level: 'error' },
      },
      ...extraStatements,
    ],
    testSuite: [
      {
        name: 'Smoke Test',
        description: 'Checks default input',
        inputs: { InputAmt: 100 },
        expected: { OutStatus: '0' },
      },
    ],
  }
  return {
    name: 'LEX_Sample23',
    shortDesc: 'Six-statement LEX',
    description: 'Native lexDefinition fixture',
    studioVersion: '9.2.26.2',
    udoDependencies: [],
    lexDefinition: JSON.stringify(lexDef),
  }
}

function makeFlatFixture() {
  return {
    name: 'LEX_CreditExposure',
    parameters: [
      { name: 'CustomerAN8', dataType: 'String', ioType: 'in' },
      { name: 'AvailableCredit', dataType: 'Numeric', ioType: 'out' },
    ],
    statements: [
      {
        id: 'lex_1',
        kind: 'table_io',
        operation: 'fetchSingle',
        table: 'F03012',
        label: 'Fetch Credit',
      },
      {
        id: 'lex_2',
        kind: 'assignment',
        target: 'AvailableCredit',
        expression: 'CreditLimit - OpenAR',
      },
      {
        id: 'lex_3',
        kind: 'if_else',
        condition: 'AvailableCredit < 0',
        thenStatements: [
          { id: 'lex_3_t1', kind: 'diagnostics', level: 'warning', message: 'Over limit' },
        ],
        elseStatements: [],
      },
    ],
  }
}

function decodeLex(wire: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return JSON.parse(String(wire['lexDefinition'])) as Record<string, unknown>
}

function assertSample23StructureAndMeta(view: ReturnType<typeof readLexDefinitionModel>) {
  expect(view.format).toBe('lexDefinition')
  expect(view.isValid).toBe(true)
  expect(view.specVersion).toBe('2')
  expect(view.parseError).toBeUndefined()

  // ID counters are codec-owned and never exposed on the view
  expect('maxControlId' in view).toBe(false)
  expect('maxStructId' in view).toBe(false)
  expect('maxVarId' in view).toBe(false)

  // Structure, variables, and read-only testSuite
  expect(view.structure).toHaveLength(2)
  expect(view.structure[0]).toMatchObject({
    name: 'InputAmt',
    dict: 'AEXP',
    dataType: 'Numeric',
    ioType: 'IN',
    required: true,
  })
  expect(view.structure[1]).toMatchObject({
    name: 'OutStatus',
    dict: 'EV01',
    dataType: 'String',
    ioType: 'OUT',
    required: false,
  })
  expect(view.variables).toHaveLength(2)
  expect(view.variables[0]).toMatchObject({
    name: 'WhileLoop1',
    dict: 'MATH01',
    dataType: 'Numeric',
    defaultValue: '0',
  })
  expect(view.testSuite).toHaveLength(1)
  expect(view.testSuite[0]).toMatchObject({
    name: 'Smoke Test',
    inputs: { InputAmt: 100 },
    expected: { OutStatus: '0' },
  })
}

function assertSample23Statements(view: ReturnType<typeof readLexDefinitionModel>) {
  // 6 Sample 23 statements + 2 unsupported native statements = 8 top-level outline nodes
  expect(view.statements).toHaveLength(8)
  expect(view.totalStatements).toBe(8)
  expect(view.statements.map((s) => s.lineNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])

  // One-line sentence summaries matching §6.8 and AT1
  expect(view.statements[0]?.summary).toBe('Set EV01 to "0"')
  expect(formatLexStatementSentence(view.statements[0]!)).toBe('Set EV01 to "0"')
  expect(view.statements[1]?.summary).toBe('Read from F0101')
  expect(view.statements[2]?.summary).toBe('If InputAmt is greater than "0"')
  expect(view.statements[3]?.summary).toBe('Repeat while WhileLoop1 is less than "10"')
  expect(view.statements[4]?.summary).toBe('Call B4200310.BeginDoc')
  expect(view.statements[5]?.summary).toBe('Error: Invalid input')

  // Supported vs unsupported editable flags
  for (let i = 0; i < 6; i += 1) {
    expect(view.statements[i]?.editable).toBe(true)
  }
  expect(view.statements[6]).toMatchObject({
    nativeType: 'workflow',
    editable: false,
    title: 'Start WF',
  })
  expect(view.statements[7]).toMatchObject({
    nativeType: 'switch',
    editable: false,
    title: 'Route Status',
  })
}

function assertFlatAndBrokenFixtures() {
  // Never fails on non-lexDefinition flat fixtures (statements[] / parameters[])
  const flatView = readLexDefinitionModel(makeFlatFixture())
  expect(flatView.format).toBe('flat')
  expect(flatView.structure).toHaveLength(2)
  expect(flatView.structure[0]?.ioType).toBe('IN')
  expect(flatView.structure[1]?.ioType).toBe('OUT')
  expect(flatView.statements).toHaveLength(3)
  expect(flatView.totalStatements).toBe(4)
  expect(flatView.statements[0]?.summary).toBe('Read from F03012')
  expect(flatView.statements[1]?.summary).toBe('Set AvailableCredit to CreditLimit - OpenAR')
  expect(flatView.statements[2]?.branches[0]?.statements[0]?.lineNumber).toBe(4)

  // Surfaces malformed lexDefinition JSON honestly as parseError + isValid=false
  const broken = readLexDefinitionModel({ name: 'LEX_Broken', lexDefinition: '{not-json' })
  expect(broken.isValid).toBe(false)
  expect(broken.parseError).toBeTruthy()
}

function assertAll14PaletteInserts(
  base: Record<string, unknown>,
  origUnsupportedJson: string,
): void {
  let cur: Record<string, unknown> = base
  let expectedMaxControl = 10
  for (const entry of LEX_STATEMENT_PALETTE) {
    const patches = patchLexInsertStatement(cur, entry.nativeType)
    expect(patches.length).toBeGreaterThan(0)
    cur = applyWirePatches(cur, patches)
    expectedMaxControl += 1
    const def = decodeLex(cur)
    expect(def['maxControlId']).toBe(expectedMaxControl)
    const stmts = def['statements'] as Record<string, unknown>[]
    const inserted = stmts[stmts.length - 1]
    expect(inserted?.['type']).toBe(entry.nativeType)
    expect(inserted?.['lineNumber']).toBe(expectedMaxControl)
    expect(inserted?.['id']).toBe(expectedMaxControl)
    expect(JSON.stringify(stmts[6])).toBe(origUnsupportedJson)
  }
}

function assertMetaAssignAndBodyEdits(
  base: Record<string, unknown>,
  origUnsupportedJson: string,
): Record<string, unknown> {
  const view0 = readLexDefinitionModel(base)
  const metaPatches = patchLexUpdateStatementMeta(base, view0.statements[0]!.path, {
    title: 'Initialize EV01',
    description: 'Sets EV01 to zero',
  })
  const afterMeta = applyWirePatches(base, metaPatches)
  const labelPatches = patchLexUpdateStatementLabel(
    afterMeta,
    view0.statements[0]!.path,
    'Reset EV01',
  )
  const afterLabel = applyWirePatches(afterMeta, labelPatches)
  const stmtsAfterLabel = decodeLex(afterLabel)['statements'] as Record<string, unknown>[]
  expect(stmtsAfterLabel[0]?.['title']).toBe('Reset EV01')
  expect(stmtsAfterLabel[0]?.['description']).toBe('Sets EV01 to zero')
  expect(JSON.stringify(stmtsAfterLabel[6])).toBe(origUnsupportedJson)

  const assignPatches = patchLexUpdateAssignmentRows(afterLabel, view0.statements[0]!.path, [
    { target: 'EV01', source: '"1"' },
    { target: 'WhileLoop1', source: 'InputAmt' },
  ])
  const afterAssign = applyWirePatches(afterLabel, assignPatches)
  const bodyPatches = patchLexUpdateStatementBody(afterAssign, view0.statements[1]!.path, {
    kind: 'tableIO',
    tableName: 'F0116',
    operation: 'select',
  })
  const afterBody = applyWirePatches(afterAssign, bodyPatches)
  const viewAfterBody = readLexDefinitionModel(afterBody)
  expect(viewAfterBody.statements[0]?.assignmentRows).toEqual([
    { target: 'EV01', source: '"1"' },
    { target: 'WhileLoop1', source: 'InputAmt' },
  ])
  expect(viewAfterBody.statements[1]?.summary).toBe('Read from F0116')
  expect(JSON.stringify((decodeLex(afterBody)['statements'] as unknown[])[6])).toBe(
    origUnsupportedJson,
  )

  expect(
    patchLexUpdateStatementBody(afterBody, viewAfterBody.statements[6]!.path, {
      kind: 'error',
      message: 'Must not overwrite workflow',
    }),
  ).toEqual([])
  return afterBody
}

function assertMoveIndentOutdentDelete(
  afterBody: Record<string, unknown>,
  origUnsupportedJson: string,
): void {
  const viewAfterBody = readLexDefinitionModel(afterBody)
  const rootPath = viewAfterBody.statements[0]!.listPath
  const afterMove = applyWirePatches(afterBody, patchLexMoveStatement(afterBody, rootPath, 1, 0))
  const stmtsAfterMove = decodeLex(afterMove)['statements'] as Record<string, unknown>[]
  expect(stmtsAfterMove[0]?.['type']).toBe('tableIO')
  expect(stmtsAfterMove[1]?.['type']).toBe('assign')
  expect(JSON.stringify(stmtsAfterMove[6])).toBe(origUnsupportedJson)

  const afterIndent = applyWirePatches(
    afterMove,
    patchLexIndentStatement(afterMove, rootPath, 4, 'indent'),
  )
  const viewIndented = readLexDefinitionModel(afterIndent)
  expect(viewIndented.statements).toHaveLength(6)
  const whileStmt = viewIndented.statements[3]!
  expect(whileStmt.branches[0]?.statements).toHaveLength(1)
  expect(whileStmt.branches[0]?.statements[0]?.nativeType).toBe('bsfn')
  expect(JSON.stringify((decodeLex(afterIndent)['statements'] as unknown[])[5])).toBe(
    origUnsupportedJson,
  )

  const whileBodyPath = whileStmt.branches[0]!.statementsPath
  const afterOutdent = applyWirePatches(
    afterIndent,
    patchLexIndentStatement(afterIndent, whileBodyPath, 0, 'outdent'),
  )
  const viewOutdented = readLexDefinitionModel(afterOutdent)
  expect(viewOutdented.statements).toHaveLength(7)
  expect(viewOutdented.statements[4]?.nativeType).toBe('bsfn')
  expect(JSON.stringify((decodeLex(afterOutdent)['statements'] as unknown[])[6])).toBe(
    origUnsupportedJson,
  )

  const afterDelete = applyWirePatches(
    afterOutdent,
    patchLexDeleteStatement(afterOutdent, rootPath, 5),
  )
  const defAfterDelete = decodeLex(afterDelete)
  const stmtsAfterDelete = defAfterDelete['statements'] as Record<string, unknown>[]
  expect(stmtsAfterDelete).toHaveLength(6)
  expect(JSON.stringify(stmtsAfterDelete[5])).toBe(origUnsupportedJson)
  expect(defAfterDelete['maxControlId']).toBe(10)
}

describe('op1-b7a-lex-model: pure Logic Extension lexDefinition model and surgical WirePatch builders', () => {
  it('AT1: decodes Sample 23 native lexDefinition with sequential line numbers, sentence summaries, unsupported read-only flags, and flat fixture fallback', () => {
    const wire = makeSample23Wire([UNSUPPORTED_WORKFLOW, UNSUPPORTED_SWITCH])
    const view = readLexDefinitionModel(wire)
    assertSample23StructureAndMeta(view)
    assertSample23Statements(view)
    assertFlatAndBrokenFixtures()
  })

  it('AT2: surgically patches structure[] and variables[] via jsonKey lexDefinition with automatic ID counters while preserving specVersion, testSuite[], and statements[] byte-for-byte', () => {
    const base = makeSample23Wire([UNSUPPORTED_WORKFLOW])
    const baseDef = decodeLex(base)
    const origStatementsJson = JSON.stringify(baseDef['statements'])
    const origTestSuiteJson = JSON.stringify(baseDef['testSuite'])

    // Insert structure item -> increments maxStructId to 3, assigns id: 3
    const insStructPatches = patchLexInsertStructureItem(base, {
      name: 'CurrencyCode',
      dict: 'CRCD',
      dataType: 'String',
      ioType: 'BOTH',
      isRequired: true,
    })
    expect(insStructPatches.every((p) => 'path' in p && typeof p.path[0] === 'object')).toBe(true)
    const afterInsStruct = applyWirePatches(base, insStructPatches)
    const defAfterInsStruct = decodeLex(afterInsStruct)
    expect(defAfterInsStruct['maxStructId']).toBe(3)
    const structAfterIns = defAfterInsStruct['structure'] as Record<string, unknown>[]
    expect(structAfterIns).toHaveLength(3)
    expect(structAfterIns[2]).toMatchObject({
      id: 3,
      name: 'CurrencyCode',
      dict: 'CRCD',
      dataType: 'String',
      ioType: 'BOTH',
      required: true,
    })

    // Update structure item -> preserves id: 3 and touches only patched keys
    const viewAfterIns = readLexDefinitionModel(afterInsStruct)
    const updStructPatches = patchLexUpdateStructureItem(
      afterInsStruct,
      viewAfterIns.structure[2]!.path,
      { name: 'BaseCurrency', ioType: 'OUT', isRequired: false },
    )
    const afterUpdStruct = applyWirePatches(afterInsStruct, updStructPatches)
    const structAfterUpd = decodeLex(afterUpdStruct)['structure'] as Record<string, unknown>[]
    expect(structAfterUpd[2]).toMatchObject({
      id: 3,
      name: 'BaseCurrency',
      dict: 'CRCD',
      ioType: 'OUT',
      required: false,
    })

    // Delete structure item -> removes row, keeps maxStructId monotonic (3)
    const delStructPatches = patchLexDeleteStructureItem(
      afterUpdStruct,
      [{ jsonKey: 'lexDefinition' }, 'structure'],
      2,
    )
    const afterDelStruct = applyWirePatches(afterUpdStruct, delStructPatches)
    expect((decodeLex(afterDelStruct)['structure'] as unknown[]).length).toBe(2)
    expect(decodeLex(afterDelStruct)['maxStructId']).toBe(3)

    // Insert variable -> increments maxVarId to 3, assigns id: 3
    const insVarPatches = patchLexInsertVariable(afterDelStruct, {
      name: 'TotalAmt',
      dict: 'AEXP',
      dataType: 'Numeric',
      defaultValue: '0',
    })
    const afterInsVar = applyWirePatches(afterDelStruct, insVarPatches)
    const defAfterInsVar = decodeLex(afterInsVar)
    expect(defAfterInsVar['maxVarId']).toBe(3)
    const varsAfterIns = defAfterInsVar['variables'] as Record<string, unknown>[]
    expect(varsAfterIns).toHaveLength(3)
    expect(varsAfterIns[2]).toMatchObject({
      id: 3,
      name: 'TotalAmt',
      dict: 'AEXP',
      dataType: 'Numeric',
      defaultValue: '0',
    })

    // Update variable -> preserves id: 3
    const viewAfterInsVar = readLexDefinitionModel(afterInsVar)
    const updVarPatches = patchLexUpdateVariable(afterInsVar, viewAfterInsVar.variables[2]!.path, {
      name: 'NetTotalAmt',
      defaultValue: '10',
    })
    const afterUpdVar = applyWirePatches(afterInsVar, updVarPatches)
    const varsAfterUpd = decodeLex(afterUpdVar)['variables'] as Record<string, unknown>[]
    expect(varsAfterUpd[2]).toMatchObject({
      id: 3,
      name: 'NetTotalAmt',
      dict: 'AEXP',
      defaultValue: '10',
    })

    // Delete variable -> removes row, keeps maxVarId monotonic
    const delVarPatches = patchLexDeleteVariable(
      afterUpdVar,
      [{ jsonKey: 'lexDefinition' }, 'variables'],
      2,
    )
    const finalWire = applyWirePatches(afterUpdVar, delVarPatches)
    const finalDef = decodeLex(finalWire)
    expect((finalDef['variables'] as unknown[]).length).toBe(2)
    expect(finalDef['maxVarId']).toBe(3)

    // specVersion, testSuite[], and sibling statements[] are byte-for-byte untouched
    expect(finalDef['specVersion']).toBe('2')
    expect(JSON.stringify(finalDef['testSuite'])).toBe(origTestSuiteJson)
    expect(JSON.stringify(finalDef['statements'])).toBe(origStatementsJson)
    expect(finalWire['structure']).toBeUndefined()
    expect(finalWire['variables']).toBeUndefined()
  })

  it('AT3: supports all 14 statement inserts, label/meta/body/assignment edits, delete, move, and Tab/Shift+Tab indent while keeping maxControlId/lineNumber consistent and preserving unsupported siblings byte-for-byte', () => {
    const base = makeSample23Wire([UNSUPPORTED_WORKFLOW])
    const origUnsupportedJson = JSON.stringify(UNSUPPORTED_WORKFLOW)
    assertAll14PaletteInserts(base, origUnsupportedJson)
    const afterBody = assertMetaAssignAndBodyEdits(base, origUnsupportedJson)
    assertMoveIndentOutdentDelete(afterBody, origUnsupportedJson)
  })

  it('AT4: exports all 14 native Logic Extension statement palette entries with searchable keywords and plain descriptions', () => {
    expect(LEX_STATEMENT_PALETTE).toHaveLength(14)
    expect(LEX_STATEMENT_PALETTE.map((e) => e.label)).toEqual([
      'Assignment',
      'Array function',
      'If else',
      'Switch',
      'While',
      'Table I/O',
      'Aggregation',
      'Business function',
      'Logic extension',
      'Report',
      'Workflow',
      'Form control function',
      'Error',
      'Return',
    ])

    const uniqueNativeTypes = new Set(LEX_STATEMENT_PALETTE.map((e) => e.nativeType))
    expect(uniqueNativeTypes.size).toBe(14)

    for (const entry of LEX_STATEMENT_PALETTE) {
      expect(entry.description.trim().length).toBeGreaterThan(8)
      expect(entry.description).not.toContain('\n')
      expect(entry.keywords.length).toBeGreaterThanOrEqual(2)
      expect(entry.icon.length).toBeGreaterThan(0)
      expect(typeof entry.supported).toBe('boolean')
    }

    // Supported vs unsupported split matches AT1
    const byType = new Map(LEX_STATEMENT_PALETTE.map((e) => [e.nativeType, e]))
    expect(byType.get('assign')?.supported).toBe(true)
    expect(byType.get('tableIO')?.supported).toBe(true)
    expect(byType.get('if')?.supported).toBe(true)
    expect(byType.get('while')?.supported).toBe(true)
    expect(byType.get('bsfn')?.supported).toBe(true)
    expect(byType.get('error')?.supported).toBe(true)
    expect(byType.get('arrayFunction')?.supported).toBe(true)
    expect(byType.get('workflow')?.supported).toBe(false)
    expect(byType.get('switch')?.supported).toBe(false)
  })
})
