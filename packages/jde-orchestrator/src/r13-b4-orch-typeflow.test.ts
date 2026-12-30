import { describe, expect, it } from 'vite-plus/test'
import { lintOrchestrationDocument, parseOrchestrationMetadata } from './graph-ir.ts'

const producer = {
  type: 'Pause',
  stepId: 'first',
  name: 'Load',
  outputs: [{ name: 'id', type: 'String' }],
  outputMappings: { outputMappings: [{ name: 'amount', id: 'AA', type: 'Numeric' }] },
}
function consumer(mapFrom: string, type: string) {
  return {
    type: 'Pause',
    stepId: 'consume',
    inputs: [{ name: 'value', type }],
    transformations: [{ input: 'value', mapFrom }],
  }
}
function lint(steps: unknown[]) {
  return lintOrchestrationDocument(
    parseOrchestrationMetadata(
      { inputs: [{ name: 'item', type: 'String' }], steps },
      { omwObjectName: 'Test' },
    ),
  )
}

describe('M11 ordered orchestration type flow', () => {
  it.each(['first.missing', 'later.id', 'missing.id', 'consume.value'])(
    'rejects unavailable %s',
    (source) => {
      expect(
        lint([
          producer,
          consumer(source, 'String'),
          { ...producer, stepId: 'later', name: 'Later' },
        ]),
      ).toMatchObject([
        {
          code: 'UNKNOWN_STEP_OUTPUT',
          path: 'steps[1].transformations[0]',
          severity: 'error',
          message: expect.stringContaining(source),
        },
      ])
    },
  )
  it.each([
    ['first.id', 'Numeric'],
    ['Load.id', 'Date'],
    ['item', 'Numeric'],
    ['inputs.item', 'Date'],
    ['Load.AA', 'String'],
    ['amount', 'Date'],
  ])('rejects %s as %s', (source, type) => {
    expect(lint([producer, consumer(source, type)])).toMatchObject([
      {
        code: 'TYPE_MISMATCH',
        path: 'steps[1].transformations[0]',
        severity: 'error',
        message: expect.stringContaining(type),
      },
    ])
  })
  it('allows matching input, step and native mapping types, and leaves unknown types open', () => {
    for (const [source, type] of [
      ['first.id', 'String'],
      ['item', 'String'],
      ['Load.AA', 'Numeric'],
      ['amount', 'Numeric'],
      ['first.id', 'Unknown'],
    ] as const) {
      expect(lint([producer, consumer(source, type)])).toEqual([])
    }
  })
  it('uses mapping input types, ignores literals, and rejects a forward bare output', () => {
    expect(
      lint([
        {
          type: 'Pause',
          transformations: [
            { value: 'first.id', input: 'literal' },
            { input: 'item', output: 'quantity', inputType: 'Numeric' },
            { input: 'charge', mapFrom: 'amount' },
          ],
        },
        producer,
      ]),
    ).toMatchObject([
      { code: 'TYPE_MISMATCH', path: 'steps[0].transformations[1]' },
      { code: 'UNKNOWN_STEP_OUTPUT', path: 'steps[0].transformations[2]' },
    ])
  })
  it('leaves an earlier external component without published output metadata open', () => {
    const opaque = {
      type: 'ServiceRequest',
      subType: 'DATA_REQUEST',
      omwObjectName: 'SREQ_Lot',
      stepId: 'lookup',
    }
    expect(lint([opaque, consumer('lookup.PQOH', 'Numeric')])).toEqual([])
    expect(lint([consumer('lookup.PQOH', 'Numeric'), opaque])).toMatchObject([
      { code: 'UNKNOWN_STEP_OUTPUT' },
    ])
    expect(lint([{ ...opaque, outputs: [] }, consumer('lookup.PQOH', 'Numeric')])).toMatchObject([
      { code: 'UNKNOWN_STEP_OUTPUT' },
    ])
  })
  it('uses declared array input members as typed sources', () => {
    const inputs = [{ name: 'lines', type: 'Array', array: [{ name: 'amount', type: 'Numeric' }] }]
    const document = parseOrchestrationMetadata(
      { inputs, steps: [consumer('lines.amount', 'String')] },
      { omwObjectName: 'Test' },
    )
    expect(lintOrchestrationDocument(document)).toMatchObject([
      { code: 'TYPE_MISMATCH', message: expect.stringContaining('Numeric') },
    ])
  })
  it('keeps outputs from one rule branch out of its sibling', () => {
    expect(
      lint([
        {
          type: 'Rule',
          udoName: 'RULE',
          trueActions: [producer],
          falseActions: [consumer('first.id', 'String')],
        },
      ]),
    ).toMatchObject([
      { code: 'UNKNOWN_STEP_OUTPUT', path: 'steps[0].falseActions[0].transformations[0]' },
    ])
  })
})
