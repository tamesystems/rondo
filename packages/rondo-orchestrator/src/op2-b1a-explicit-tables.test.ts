import { readFileSync } from 'node:fs'
import { expect, it } from 'vite-plus/test'
import {
  LEX_STATEMENT_PALETTE,
  patchLexInsertStatement,
  readLexDefinitionModel,
} from './lex-editor-model.ts'

it.each(['lex-editor-model.ts', 'connector-editor.tsx', 'workflow-editor.tsx'])(
  '%s has no packed editor tables',
  (file) => {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8')
    expect(source.match(/(?:\.split\(|\bd = |, )['"](?:\||;;|###)['"]/g)).toBeNull()
  },
)
it('preserves all native palette entries and insertion parameters', () => {
  expect(LEX_STATEMENT_PALETTE).toEqual([
    {
      nativeType: 'assign',
      label: 'Assignment',
      description: 'Set one or more variables or outputs',
      icon: 'pencil',
      keywords: ['assign', 'assignment', 'set', 'variable'],
      supported: true,
    },
    {
      nativeType: 'arrayFunction',
      label: 'Array function',
      description: 'Add, clear, or count items in an array',
      icon: 'list',
      keywords: ['arrayFunction', 'array', 'append', 'clear'],
      supported: true,
    },
    {
      nativeType: 'if',
      label: 'If else',
      description: 'Run statements only when a condition is met',
      icon: 'sliders',
      keywords: ['if', 'else', 'elseif', 'ifElse', 'branch'],
      supported: true,
    },
    {
      nativeType: 'switch',
      label: 'Switch',
      description: 'Choose a branch from matching values',
      icon: 'columns',
      keywords: ['switch', 'case', 'default', 'branch'],
      supported: false,
    },
    {
      nativeType: 'while',
      label: 'While',
      description: 'Repeat statements while a condition stays true',
      icon: 'rotate',
      keywords: ['while', 'loop', 'repeat', 'iterate'],
      supported: true,
    },
    {
      nativeType: 'tableIO',
      label: 'Table I/O',
      description: 'Read, insert, update, or delete rows in a table',
      icon: 'database',
      keywords: ['tableIO', 'table', 'fetchSingle', 'select', 'insert'],
      supported: true,
    },
    {
      nativeType: 'aggregate',
      label: 'Aggregation',
      description: 'Calculate totals, counts, or averages from a table',
      icon: 'hash',
      keywords: ['aggregate', 'aggregation', 'sum', 'count'],
      supported: false,
    },
    {
      nativeType: 'bsfn',
      label: 'Business function',
      description: 'Call an EnterpriseOne business function',
      icon: 'code',
      keywords: ['bsfn', 'businessFunction', 'call'],
      supported: true,
    },
    {
      nativeType: 'lex',
      label: 'Logic extension',
      description: 'Call another logic extension',
      icon: 'alignLeft',
      keywords: ['lex', 'logicExtension', 'call', 'reuse'],
      supported: false,
    },
    {
      nativeType: 'report',
      label: 'Report',
      description: 'Run a batch report from this logic',
      icon: 'printer',
      keywords: ['report', 'ube', 'batch', 'print'],
      supported: false,
    },
    {
      nativeType: 'workflow',
      label: 'Workflow',
      description: 'Start or act on a workflow process',
      icon: 'flow',
      keywords: ['workflow', 'process', 'approval'],
      supported: false,
    },
    {
      nativeType: 'formControl',
      label: 'Form control function',
      description: 'Run a form control function',
      icon: 'layout',
      keywords: ['formControl', 'form', 'control'],
      supported: false,
    },
    {
      nativeType: 'error',
      label: 'Error',
      description: 'Stop or log an error or warning message',
      icon: 'alert',
      keywords: ['error', 'warning', 'info', 'diagnostics'],
      supported: true,
    },
    {
      nativeType: 'return',
      label: 'Return',
      description: 'Exit this logic extension immediately',
      icon: 'arrowLeft',
      keywords: ['return', 'exit', 'stop', 'end'],
      supported: false,
    },
  ])
  const starters = {
    assign: { target: { dict: '' }, source: { value: '' } },
    arrayFunction: { name: '', action: 'append', value: '' },
    if: { condition: { operation: '=' }, if: { statements: [] }, else: { statements: [] } },
    switch: { expression: '', cases: [] },
    while: { condition: { operation: '<' }, statements: [] },
    tableIO: { name: '', operation: 'fetchSingle', where: [], output: [] },
    aggregate: { name: '', aggregations: [] },
    bsfn: { templateName: '', name: '', input: [] },
    lex: { omwObjectName: '', input: [] },
    report: { reportName: '', reportVersion: '' },
    workflow: { processName: '', version: '' },
    formControl: { functionName: '' },
    error: { level: 'error' },
    return: {},
  }
  const raw = { lexDefinition: JSON.stringify({ statements: [] }) }
  for (const { nativeType } of LEX_STATEMENT_PALETTE) {
    const patch = patchLexInsertStatement(raw, nativeType)[0]
    expect(patch).toMatchObject({ op: 'insert', value: { type: nativeType } })
    if (patch?.op === 'insert') {
      expect((patch.value as { parameters: unknown }).parameters).toEqual(starters[nativeType])
    }
  }
})
it('resolves every alternate LEX statement spelling', () => {
  const aliases = {
    assignment: 'assign',
    arrayop: 'arrayFunction',
    array: 'arrayFunction',
    ifelse: 'if',
    whileloop: 'while',
    loop: 'while',
    foreach: 'while',
    table: 'tableIO',
    aggregation: 'aggregate',
    businessfunction: 'bsfn',
    logicextension: 'lex',
    ube: 'report',
    formcontrolfunction: 'formControl',
    diagnostics: 'error',
    diagnostic: 'error',
  }
  const statements = Object.keys(aliases).map((type) => ({ type }))
  expect(readLexDefinitionModel({ statements }).statements.map((s) => s.paletteType)).toEqual(
    Object.values(aliases),
  )
})
