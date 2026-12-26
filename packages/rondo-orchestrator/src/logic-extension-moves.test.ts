import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  buildLexStatementDragCandidates,
  countLogicExtensionStatements,
  currentWireSnapshot,
  diffComponentToPatches,
  editComponentDoc,
  openWorkbenchDoc,
  parseComponentDocument,
  redoWorkbenchDoc,
  serializeComponentDocument,
  undoWorkbenchDoc,
  viewEditableComponentDraft,
  type LogicExtensionDoc,
  type LogicExtensionStatement,
  type StudioSingleUdoResponse,
} from './core.ts'

type Row = Record<string, unknown>

const row = (value: unknown): Row => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Expected a record')
  }
  return value as Row
}

const rows = (value: unknown): Row[] => {
  if (!Array.isArray(value)) {
    throw new Error('Expected an array')
  }
  return value.map(row)
}

function assignment(lineNumber: number): Row {
  return {
    type: 'assign',
    lineNumber,
    title: `Assign ${lineNumber}`,
    parameters: {
      target: { dict: `TARGET_${lineNumber}` },
      source: { value: `SOURCE_${lineNumber}` },
      vendorOption: `vendor-assign-${lineNumber}`,
    },
    vendorExtra: { lineNumber, kept: [1, null, 'text'] },
  }
}

function table(lineNumber: number): Row {
  return {
    type: 'tableIO',
    lineNumber,
    title: `Table ${lineNumber}`,
    parameters: {
      operation: 'fetchSingle',
      name: `F0${lineNumber}`,
      vendorOption: `vendor-table-${lineNumber}`,
      where: [{ column: 'K', object: { dict: 'Item' }, vendorWhere: true }],
      output: [{ column: 'V', object: { value: 'Status' } }],
    },
    vendorFlags: { table: true },
  }
}

function ifStatement(
  lineNumber: number,
  thenStatements: readonly Row[],
  elseStatements?: readonly Row[],
  includeElseObject = true,
): Row {
  const parameters: Row = {
    condition: { operation: '>' },
    if: { statements: thenStatements },
    vendorOption: `vendor-if-${lineNumber}`,
  }
  if (includeElseObject) {
    parameters['else'] = elseStatements === undefined ? {} : { statements: elseStatements }
  }
  return {
    type: 'if',
    lineNumber,
    title: `If ${lineNumber}`,
    parameters,
    vendorIfExtra: { lineNumber },
  }
}

function whileStatement(lineNumber: number, bodyStatements: readonly Row[]): Row {
  return {
    type: 'while',
    lineNumber,
    title: `While ${lineNumber}`,
    parameters: {
      condition: { operation: '<' },
      statements: bodyStatements,
      vendorOption: `vendor-while-${lineNumber}`,
    },
    vendorWhileExtra: 'while-kept',
  }
}

function lexDefinition(statements: readonly Row[]): Row {
  return {
    structure: [{ dict: 'Item', type: 'String', ioType: 'IN' }],
    statements,
    opaque: [1, null, { kept: true }],
  }
}

function lexMeta(statements: readonly Row[]): Row {
  return {
    name: 'LEX_Moves',
    shortDesc: 'Logic Extension moves',
    description: 'Logic Extension move preservation fixture',
    vendorMeta: { keep: true },
    lexDefinition: JSON.stringify(lexDefinition(statements)),
  }
}

function makeSingle(metaData: Row): StudioSingleUdoResponse {
  return {
    omwObjectName: 'LEX_Moves',
    name: 'LEX_Moves',
    description: 'Logic Extension moves',
    udoType: 'LEX',
    productCode: '41',
    lifecycle: 'personal',
    metaData,
    rawEnvelope: metaData,
  }
}

function viewOf(metaData: Row): LogicExtensionDoc {
  const parsed = parseComponentDocument('logic_extension', metaData, 'LEX_Moves')
  if (parsed.kind !== 'logic_extension') {
    throw new Error('Expected a logic extension document')
  }
  return parsed
}

function candidateFor(
  statements: readonly LogicExtensionStatement[],
  draggedId: string,
  candidateId: string,
): readonly LogicExtensionStatement[] {
  const found = buildLexStatementDragCandidates(statements, draggedId).find(
    (candidate) => candidate.id === candidateId,
  )
  if (!found) {
    throw new Error(`Expected drag candidate ${candidateId} for ${draggedId}`)
  }
  return found.state
}

function serializeMoved(metaData: Row, draggedId: string, candidateId: string): Row {
  const view = viewOf(metaData)
  const statements = candidateFor(view.statements, draggedId, candidateId)
  const next: LogicExtensionDoc = {
    ...view,
    statements,
    statementCount: countLogicExtensionStatements(statements),
  }
  return serializeComponentDocument(next)
}

function expectSerializedLex(wire: Row, expectedMeta: Row, expectedDefinition: Row): void {
  const actualDefinition = JSON.parse(String(wire['lexDefinition'])) as unknown
  expect(actualDefinition).toEqual(expectedDefinition)
  const actualRest: Row = { ...wire }
  const expectedRest: Row = { ...expectedMeta }
  delete actualRest['lexDefinition']
  delete expectedRest['lexDefinition']
  expect(actualRest).toEqual(expectedRest)
}

function applyMoveInWorkbench(
  metaData: Row,
  draggedId: string,
  candidateId: string,
  expected: Row,
): {
  readonly opened: ReturnType<typeof openWorkbenchDoc>
  readonly moved: ReturnType<typeof openWorkbenchDoc>
  readonly expected: Row
} {
  const opened = openWorkbenchDoc({ family: 'logic_extension', single: makeSingle(metaData) })
  if (opened.family !== 'logic_extension') {
    throw new Error('Expected a logic extension workbench document')
  }
  const view = viewEditableComponentDraft(opened)
  if (view.kind !== 'logic_extension') {
    throw new Error('Expected a logic extension view')
  }
  const statements = candidateFor(view.statements, draggedId, candidateId)
  const moved = editComponentDoc(opened, {
    ...view,
    statements,
    statementCount: countLogicExtensionStatements(statements),
  })
  return { opened, moved, expected }
}

function statementPayload(statement: Row): Row {
  const payload = JSON.parse(JSON.stringify(statement)) as Row
  const parameters = payload['parameters']
  if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters)) {
    return payload
  }
  const params = parameters as Row
  for (const key of ['if', 'else']) {
    const branch = params[key]
    if (typeof branch === 'object' && branch !== null && !Array.isArray(branch)) {
      delete (branch as Row)['statements']
    }
  }
  if (Array.isArray(params['statements'])) {
    delete params['statements']
  }
  return payload
}

function childStatementLists(statement: Row): Row[][] {
  const parameters = statement['parameters']
  if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters)) {
    return []
  }
  const params = parameters as Row
  const lists: Row[][] = []
  for (const key of ['if', 'else']) {
    const branch = params[key]
    if (typeof branch !== 'object' || branch === null || Array.isArray(branch)) {
      continue
    }
    const statements = (branch as Row)['statements']
    if (Array.isArray(statements)) {
      lists.push(rows(statements))
    }
  }
  const body = params['statements']
  if (Array.isArray(body)) {
    lists.push(rows(body))
  }
  return lists
}

function collectRawStatements(definition: Row): Row[] {
  const out: Row[] = []
  const visit = (statementRows: readonly Row[]) => {
    for (const statement of statementRows) {
      out.push(statementPayload(statement))
      for (const children of childStatementLists(statement)) {
        visit(children)
      }
    }
  }
  const rootStatements = definition['statements']
  if (Array.isArray(rootStatements)) {
    visit(rows(rootStatements))
  }
  return out
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Row).sort(([a], [b]) => a.localeCompare(b))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function statementMultiset(definition: Row): string[] {
  return collectRawStatements(definition).map(canonical).sort()
}

function typedStatementIds(statements: readonly LogicExtensionStatement[]): string[] {
  const out: string[] = []
  for (const statement of statements) {
    out.push(statement.id)
    if (statement.kind === 'if_else') {
      out.push(...typedStatementIds(statement.thenStatements))
      out.push(...typedStatementIds(statement.elseStatements))
    } else if (statement.kind === 'while_loop') {
      out.push(...typedStatementIds(statement.bodyStatements))
    }
  }
  return out
}

describe('M10 E3 Logic Extension moves are verbatim', () => {
  it('moves a root statement into Then keeping every stored field and spelling', () => {
    const metaData = lexMeta([assignment(1), ifStatement(3, [], []), table(2)])
    const wire = serializeMoved(metaData, 'line_1', 'line_3:then:0')
    expectSerializedLex(
      wire,
      metaData,
      lexDefinition([ifStatement(3, [assignment(1)], []), table(2)]),
    )
  })

  it('moves a root statement into Else keeping every stored field and spelling', () => {
    const metaData = lexMeta([assignment(1), ifStatement(3, [], []), table(2)])
    const wire = serializeMoved(metaData, 'line_2', 'line_3:else:0')
    expectSerializedLex(
      wire,
      metaData,
      lexDefinition([assignment(1), ifStatement(3, [], [table(2)])]),
    )
  })

  it('moves a Then statement into Else keeping siblings unchanged', () => {
    const metaData = lexMeta([ifStatement(3, [assignment(1), table(2)], [])])
    const wire = serializeMoved(metaData, 'line_1', 'line_3:else:0')
    expectSerializedLex(
      wire,
      metaData,
      lexDefinition([ifStatement(3, [table(2)], [assignment(1)])]),
    )
  })

  it('moves an Else statement into Then keeping siblings unchanged', () => {
    const metaData = lexMeta([ifStatement(3, [], [assignment(1), table(2)])])
    const wire = serializeMoved(metaData, 'line_1', 'line_3:then:0')
    expectSerializedLex(
      wire,
      metaData,
      lexDefinition([ifStatement(3, [assignment(1)], [table(2)])]),
    )
  })

  it('moves a root statement into a nested If branch inside While', () => {
    const metaData = lexMeta([whileStatement(4, [ifStatement(5, [assignment(1)], [])]), table(2)])
    const wire = serializeMoved(metaData, 'line_2', 'line_5:else:0')
    expectSerializedLex(
      wire,
      metaData,
      lexDefinition([whileStatement(4, [ifStatement(5, [assignment(1)], [table(2)])])]),
    )
  })

  it('moves a nested statement back out to root', () => {
    const metaData = lexMeta([whileStatement(4, [ifStatement(5, [assignment(1)], [table(2)])])])
    const wire = serializeMoved(metaData, 'line_2', 'root:1')
    expectSerializedLex(
      wire,
      metaData,
      lexDefinition([whileStatement(4, [ifStatement(5, [assignment(1)], [])]), table(2)]),
    )
  })

  it('creates an absent branch list only at index 0 and keeps the moved statement verbatim', () => {
    const metaData = lexMeta([assignment(1), ifStatement(3, [], undefined, false)])
    const wire = serializeMoved(metaData, 'line_1', 'line_3:else:0')
    expectSerializedLex(wire, metaData, lexDefinition([ifStatement(3, [], [assignment(1)])]))
  })

  it('undoes and redoes exact snapshots including an absent branch list', () => {
    const metaData = lexMeta([assignment(1), ifStatement(3, [], undefined, false)])
    const expected = {
      ...metaData,
      lexDefinition: JSON.stringify(lexDefinition([ifStatement(3, [], [assignment(1)])])),
    }
    const { opened, moved } = applyMoveInWorkbench(metaData, 'line_1', 'line_3:else:0', expected)
    expect(currentWireSnapshot(moved)).toEqual(expected)
    const undone = undoWorkbenchDoc(moved)
    expect(currentWireSnapshot(undone)).toEqual(metaData)
    const redone = redoWorkbenchDoc(undone)
    expect(currentWireSnapshot(redone)).toEqual(expected)
    expect(opened.family).toBe('logic_extension')
    if (opened.family !== 'logic_extension') {
      throw new Error('Expected a logic extension workbench document')
    }
    expect(moved.revision).toBe(1)
    expect(undone.revision).toBe(2)
    expect(redone.revision).toBe(3)
  })

  it('undoes and redoes root-to-Then, root-to-Else and nested moves exactly', () => {
    const baseMeta = lexMeta([
      assignment(1),
      ifStatement(3, [], []),
      whileStatement(4, [ifStatement(5, [assignment(14)], [])]),
      table(2),
    ])
    const cases: readonly {
      readonly draggedId: string
      readonly candidateId: string
      readonly expectedRows: readonly Row[]
    }[] = [
      {
        draggedId: 'line_1',
        candidateId: 'line_3:then:0',
        expectedRows: [
          ifStatement(3, [assignment(1)], []),
          whileStatement(4, [ifStatement(5, [assignment(14)], [])]),
          table(2),
        ],
      },
      {
        draggedId: 'line_1',
        candidateId: 'line_3:else:0',
        expectedRows: [
          ifStatement(3, [], [assignment(1)]),
          whileStatement(4, [ifStatement(5, [assignment(14)], [])]),
          table(2),
        ],
      },
      {
        draggedId: 'line_1',
        candidateId: 'line_5:then:0',
        expectedRows: [
          ifStatement(3, [], []),
          whileStatement(4, [ifStatement(5, [assignment(1), assignment(14)], [])]),
          table(2),
        ],
      },
    ]
    for (const testCase of cases) {
      const expectedMeta = {
        ...baseMeta,
        lexDefinition: JSON.stringify(lexDefinition(testCase.expectedRows)),
      }
      const { opened, moved } = applyMoveInWorkbench(
        baseMeta,
        testCase.draggedId,
        testCase.candidateId,
        expectedMeta,
      )
      expect(currentWireSnapshot(moved)).toEqual(expectedMeta)
      const undone = undoWorkbenchDoc(moved)
      expect(currentWireSnapshot(undone)).toEqual(baseMeta)
      const redone = redoWorkbenchDoc(undone)
      expect(currentWireSnapshot(redone)).toEqual(expectedMeta)
      expect(opened.revision).toBe(0)
      expect(moved.revision).toBe(1)
      expect(undone.revision).toBe(2)
      expect(redone.revision).toBe(3)
      // Untouched siblings keep every stored field and spelling.
      const expectedDefinition = JSON.parse(String(expectedMeta['lexDefinition'])) as Row
      const resultDefinition = JSON.parse(
        String(currentWireSnapshot(redone)['lexDefinition']),
      ) as Row
      expect(resultDefinition).toEqual(expectedDefinition)
    }
  })

  it('refuses malformed destination branch lists with a reason and publishes nothing', () => {
    const malformedIf = ifStatement(3, [], [])
    row(row(malformedIf['parameters'])['if'])['statements'] = null
    const metaData = lexMeta([assignment(1), malformedIf])
    const opened = openWorkbenchDoc({ family: 'logic_extension', single: makeSingle(metaData) })
    if (opened.family !== 'logic_extension') {
      throw new Error('Expected a logic extension workbench document')
    }
    const view = viewEditableComponentDraft(opened)
    if (view.kind !== 'logic_extension') {
      throw new Error('Expected a logic extension view')
    }
    const statements = candidateFor(view.statements, 'line_1', 'line_3:then:0')
    const next: LogicExtensionDoc = {
      ...view,
      statements,
      statementCount: countLogicExtensionStatements(statements),
    }
    const reason = 'The destination branch is malformed, so the statement was not moved.'
    expect(() => diffComponentToPatches(next)).toThrow(reason)
    expect(() => editComponentDoc(opened, next)).toThrow(reason)
    expect(() => serializeComponentDocument(next)).toThrow(reason)
    expect(opened.revision).toBe(0)
    expect(opened.patches).toEqual([])
    expect(opened.undoStops).toEqual([0])
    expect(currentWireSnapshot(opened)).toEqual(metaData)

    const brokenParent = { type: 'if', lineNumber: 3, title: 'If 3', parameters: null }
    const brokenMeta = lexMeta([assignment(1), brokenParent])
    const brokenView = viewOf(brokenMeta)
    const brokenStatements = candidateFor(brokenView.statements, 'line_1', 'line_3:then:0')
    expect(() =>
      serializeComponentDocument({
        ...brokenView,
        statements: brokenStatements,
        statementCount: countLogicExtensionStatements(brokenStatements),
      }),
    ).toThrow(reason)
  })

  it('propagates unexpected exceptions instead of swallowing them', () => {
    const view = viewOf(lexMeta([assignment(1), ifStatement(3, [], [])]))
    const statements = candidateFor(view.statements, 'line_1', 'line_3:then:0')
    const rawSnapshot: Row = {}
    Object.defineProperty(rawSnapshot, 'lexDefinition', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('Injected raw access failure')
      },
    })
    const next: LogicExtensionDoc = {
      ...view,
      statements,
      statementCount: countLogicExtensionStatements(statements),
      rawSnapshot,
    }
    expect(() => diffComponentToPatches(next)).toThrow('Injected raw access failure')
    expect(() => serializeComponentDocument(next)).toThrow('Injected raw access failure')
  })

  it('encodes only newly created statements while moving existing ones verbatim', () => {
    const metaData = lexMeta([assignment(1), ifStatement(3, [], [])])
    const view = viewOf(metaData)
    const added: LogicExtensionStatement = {
      id: 'draft_new',
      kind: 'assignment',
      target: 'NEW_TARGET',
      expression: 'NEW_SOURCE',
      extra: {},
    }
    const moved = candidateFor(view.statements, 'line_1', 'line_3:then:0')
    const attached = moved.map((statement) =>
      statement.kind === 'if_else'
        ? { ...statement, thenStatements: [added, ...statement.thenStatements] }
        : statement,
    )
    const wire = serializeComponentDocument({
      ...view,
      statements: attached,
      statementCount: countLogicExtensionStatements(attached),
    })
    expectSerializedLex(
      wire,
      metaData,
      lexDefinition([
        ifStatement(
          3,
          [
            {
              type: 'assign',
              parameters: { target: { dict: 'NEW_TARGET' }, source: { dict: 'NEW_SOURCE' } },
            },
            assignment(1),
          ],
          [],
        ),
      ]),
    )
  })

  it('moves statements verbatim when the definition lives in top-level statements', () => {
    const metaData = {
      name: 'LEX_Moves',
      shortDesc: 'Logic Extension moves',
      statements: [assignment(1), ifStatement(3, [], [])],
    }
    const wire = serializeMoved(metaData, 'line_1', 'line_3:then:0')
    expect(wire['lexDefinition']).toBeUndefined()
    expect(wire['statements']).toEqual([ifStatement(3, [assignment(1)], [])])
  })

  it('preserves the multiset of statements field-for-field across any sequence of legal moves', async () => {
    const baseMeta = lexMeta([
      assignment(1),
      ifStatement(3, [assignment(11), table(12)], [table(13)]),
      whileStatement(4, [ifStatement(5, [assignment(14)], [])]),
      table(2),
    ])
    const baseDefinition = JSON.parse(String(baseMeta['lexDefinition'])) as Row
    const baseMultiset = statementMultiset(baseDefinition)

    await fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.nat(1000), fc.nat(1000)), { minLength: 1, maxLength: 10 }),
        (operations) => {
          const opened = openWorkbenchDoc({
            family: 'logic_extension',
            single: makeSingle(baseMeta),
          })
          if (opened.family !== 'logic_extension') {
            throw new Error('Expected a logic extension workbench document')
          }
          let doc = opened
          for (const [dragPick, candidatePick] of operations) {
            const view = viewEditableComponentDraft(doc)
            if (view.kind !== 'logic_extension') {
              throw new Error('Expected a logic extension view')
            }
            const ids = typedStatementIds(view.statements)
            const draggedId = ids[dragPick % ids.length]
            if (draggedId === undefined) {
              continue
            }
            const candidates = buildLexStatementDragCandidates(view.statements, draggedId)
            const chosen = candidates[candidatePick % candidates.length]
            if (chosen === undefined) {
              continue
            }
            doc = editComponentDoc(doc, {
              ...view,
              statements: chosen.state,
              statementCount: countLogicExtensionStatements(chosen.state),
            })
          }
          const wire = currentWireSnapshot(doc)
          const definition = JSON.parse(String(wire['lexDefinition'])) as Row
          expect(statementMultiset(definition)).toEqual(baseMultiset)
        },
      ),
      { numRuns: 25, seed: 20261215 },
    )
  })
})

describe('M10 E3 Logic Extension raw move and transfer patches inside decoded lexDefinition', () => {
  function moveDoc(metaData: Row, draggedId: string, candidateId: string): LogicExtensionDoc {
    const view = viewOf(metaData)
    const statements = candidateFor(view.statements, draggedId, candidateId)
    return {
      ...view,
      statements,
      statementCount: countLogicExtensionStatements(statements),
    }
  }

  it('moves a root statement into Then with a raw transfer resolved after removal', () => {
    const metaData = lexMeta([assignment(1), ifStatement(3, [], []), table(2)])
    const next = moveDoc(metaData, 'line_1', 'line_3:then:0')
    const patches = diffComponentToPatches(next)
    expect(patches).toContainEqual({
      op: 'transfer',
      fromPath: [{ jsonKey: 'lexDefinition' }, 'statements'],
      fromIndex: 0,
      path: [{ jsonKey: 'lexDefinition' }, 'statements', 0, 'parameters', 'if', 'statements'],
      index: 0,
    })
    expect(serializeComponentDocument(next)).toEqual({
      ...metaData,
      lexDefinition: JSON.stringify(lexDefinition([ifStatement(3, [assignment(1)], []), table(2)])),
    })
    expect(metaData).toEqual(lexMeta([assignment(1), ifStatement(3, [], []), table(2)]))
  })

  it('moves a root statement into Else with a raw transfer resolved after removal', () => {
    const metaData = lexMeta([assignment(1), ifStatement(3, [], []), table(2)])
    const next = moveDoc(metaData, 'line_2', 'line_3:else:0')
    expect(diffComponentToPatches(next)).toContainEqual({
      op: 'transfer',
      fromPath: [{ jsonKey: 'lexDefinition' }, 'statements'],
      fromIndex: 2,
      path: [{ jsonKey: 'lexDefinition' }, 'statements', 1, 'parameters', 'else', 'statements'],
      index: 0,
    })
    expectSerializedLex(
      serializeComponentDocument(next),
      metaData,
      lexDefinition([assignment(1), ifStatement(3, [], [table(2)])]),
    )
  })

  it('moves a root statement into a nested branch with a raw transfer resolved after removal', () => {
    const metaData = lexMeta([whileStatement(4, [ifStatement(5, [assignment(1)], [])]), table(2)])
    const next = moveDoc(metaData, 'line_2', 'line_5:else:0')
    expect(diffComponentToPatches(next)).toContainEqual({
      op: 'transfer',
      fromPath: [{ jsonKey: 'lexDefinition' }, 'statements'],
      fromIndex: 1,
      path: [
        { jsonKey: 'lexDefinition' },
        'statements',
        0,
        'parameters',
        'statements',
        0,
        'parameters',
        'else',
        'statements',
      ],
      index: 0,
    })
    expectSerializedLex(
      serializeComponentDocument(next),
      metaData,
      lexDefinition([whileStatement(4, [ifStatement(5, [assignment(1)], [table(2)])])]),
    )
  })

  it('emits a raw move inside decoded lexDefinition for a same-list reorder', () => {
    const metaData = lexMeta([assignment(1), ifStatement(3, [], []), table(2)])
    const next = moveDoc(metaData, 'line_1', 'root:1')
    expect(diffComponentToPatches(next)).toContainEqual({
      op: 'move',
      path: [{ jsonKey: 'lexDefinition' }, 'statements'],
      fromIndex: 1,
      toIndex: 0,
    })
    expectSerializedLex(
      serializeComponentDocument(next),
      metaData,
      lexDefinition([ifStatement(3, [], []), assignment(1), table(2)]),
    )
  })

  it('emits raw transfer patches at top level when statements live outside lexDefinition', () => {
    const metaData = {
      name: 'LEX_Moves',
      shortDesc: 'Logic Extension moves',
      statements: [assignment(1), ifStatement(3, [], [])],
    }
    const next = moveDoc(metaData, 'line_1', 'line_3:then:0')
    expect(diffComponentToPatches(next)).toContainEqual({
      op: 'transfer',
      fromPath: ['statements'],
      fromIndex: 0,
      path: ['statements', 0, 'parameters', 'if', 'statements'],
      index: 0,
    })
    expect(serializeComponentDocument(next)).toEqual({
      ...metaData,
      statements: [ifStatement(3, [assignment(1)], [])],
    })
  })
})
