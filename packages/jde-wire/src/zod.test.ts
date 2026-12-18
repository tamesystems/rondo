import { describe, expect, expectTypeOf, it } from 'vite-plus/test'
import { z } from 'zod'

import {
  decodeOperationResponse,
  defineOperation,
  encodeOperationInputs,
  isJdeConfigurationError,
  jdeBrowseGrid,
} from './index.ts'
import type { DecodeOperationResult, JdeBrowseGrid, JdeOperation } from './index.ts'
import {
  calendarDateSchema,
  jdeCell,
  jdeCompleteEnvelopeSchema,
  jdeFormlessEnvelopeSchema,
  jdeGridResponse,
  jdeGridSchema,
  jdeIdentifierSchema,
  jdeInputSchema,
  jdeMutationAckSchema,
  jdeNamedFormAck,
  jdeRequiredRowAck,
  jdeSuccessStatusSchema,
} from './zod.ts'

describe('@tamesystems/jde-wire/zod helpers', () => {
  it('validates identifiers, cell codecs, calendar dates, and named input records', () => {
    const branchId = jdeIdentifierSchema(12)
    expect(branchId.parse('   30   ')).toBe('30')
    expect(branchId.safeParse('   ').success).toBe(false)
    expect(() => jdeIdentifierSchema(0)).toThrow(RangeError)

    expect(jdeCell.text.parse('  ITEM-1  ')).toBe('ITEM-1')
    expect(jdeCell.value.parse(42)).toBe('42')
    expect(jdeCell.blank.parse(null)).toBe('')
    expect(jdeCell.blank.parse(undefined)).toBe('')
    expect(jdeCell.key.parse('  1001 ')).toBe('1001')
    expect(jdeCell.key.parse(1001)).toBe('1001')
    expect(jdeCell.number.parse('  12.5 ')).toBe(12.5)
    expect(jdeCell.number.parse(12.5)).toBe(12.5)
    expect(jdeCell.number.safeParse('abc').success).toBe(false)
    expect(jdeCell.yyyymmdd.parse('20260411')).toBe('04/11/2026')

    expect(calendarDateSchema.safeParse('04/11/2026').success).toBe(true)
    expect(calendarDateSchema.safeParse('02/30/2026').success).toBe(false)

    const inputs = jdeInputSchema('Branch', 'Quantity')
    expect(inputs.parse({ Branch: '  30 ', Quantity: 5 })).toEqual({ Branch: '30', Quantity: 5 })
    expect(inputs.safeParse({ Branch: '30' }).success).toBe(false)
    expect(inputs.safeParse({ Branch: '30', Quantity: 5, Extra: 'x' }).success).toBe(false)
  })

  it.each(['hello', '20260230'])(
    'reports a validation issue for invalid compact date %s',
    (raw) => {
      expect(jdeCell.yyyymmdd.safeParse(raw).error?.issues[0]?.message).toBe(
        'Invalid YYYYMMDD calendar date.',
      )
    },
  )

  it('extracts typed browse grids and enforces positive mutation acknowledgements', () => {
    const grid = jdeBrowseGrid('F41021')
    const rowSchema = z.object({
      item: jdeCell.key,
      qty: jdeCell.number,
    })
    const response = jdeGridResponse(grid, rowSchema)
    expect(response.grid).toEqual(grid)

    const parsed = response.schema.parse({
      ServiceRequest1: {
        fs_DATABROWSE_F41021: {
          data: {
            gridData: {
              summary: { records: 1, moreRecords: false },
              rowset: [{ item: '  ITEM-1 ', qty: '25' }],
            },
          },
        },
      },
    })
    expect(parsed).toEqual([{ item: 'ITEM-1', qty: 25 }])

    const truncated = jdeGridSchema(grid, rowSchema).safeParse({
      ServiceRequest1: {
        fs_DATABROWSE_F41021: {
          data: {
            gridData: {
              summary: { records: 1, moreRecords: true },
              rowset: [{ item: 'ITEM-1', qty: 25 }],
            },
          },
        },
      },
    })
    expect(truncated.success).toBe(false)

    expect(jdeCompleteEnvelopeSchema.safeParse({ jde__status: 'SUCCESS' }).success).toBe(true)
    expect(jdeFormlessEnvelopeSchema.safeParse({ jde__status: 'SUCCESS' }).success).toBe(true)
    expect(jdeSuccessStatusSchema.parse({ jde__status: 'SUCCESS' })).toBe(true)
    expect(jdeSuccessStatusSchema.safeParse({}).success).toBe(false)

    expect(jdeMutationAckSchema.safeParse({}).success).toBe(false)
    expect(jdeMutationAckSchema.parse({ jde__status: 'SUCCESS' })).toBe(true)
    expect(
      jdeMutationAckSchema.parse({
        ServiceRequest1: { forms: [{ fs_P4114_W4114A: { errors: [] } }] },
      }),
    ).toBe(true)

    const namedAck = jdeNamedFormAck('fs_P4114_W4114A')
    expect(
      namedAck.parse({
        ServiceRequest1: { forms: [{ fs_P4114_W4114A: { errors: [] } }] },
      }),
    ).toBe(true)
    expect(namedAck.safeParse({ jde__status: 'SUCCESS' }).success).toBe(false)

    const rowAck = jdeRequiredRowAck(response.schema, (row) => row.item === 'ITEM-1')
    expect(
      rowAck.parse({
        ServiceRequest1: {
          fs_DATABROWSE_F41021: {
            data: {
              gridData: {
                summary: { records: 1, moreRecords: false },
                rowset: [{ item: 'ITEM-1', qty: 25 }],
              },
            },
          },
        },
      }),
    ).toBe(true)
  })

  it('catches Zod 4 async .refine(async ...) synchronously on inputs and settles uncertain on mutation responses', () => {
    const asyncInput = z.object({
      item: z.string().refine(async (v) => v.length > 0),
    })
    const op = defineOperation({
      path: 'orchestrator/ORCH_ZOD_ASYNC',
      inputs: asyncInput,
      response: jdeMutationAckSchema,
      effect: 'mutation',
    })
    let caught: unknown
    try {
      encodeOperationInputs(op, { item: 'ITEM-1' })
    } catch (err) {
      caught = err
    }
    expect(isJdeConfigurationError(caught)).toBe(true)

    const asyncOutputOp = defineOperation({
      path: 'orchestrator/ORCH_ZOD_ASYNC_OUT',
      inputs: jdeInputSchema('Item'),
      response: z.unknown().refine(async () => true),
      effect: 'mutation',
    })
    const settled = decodeOperationResponse(asyncOutputOp, { jde__status: 'SUCCESS' })
    expect(settled.outcome).toBe('uncertain')
  })

  it('preserves strict compile-time type inference across index and zod exports', () => {
    const grid = jdeBrowseGrid('F41021')
    const rowSchema = z.object({ item: jdeCell.key, qty: jdeCell.number })
    const gridResp = jdeGridResponse(grid, rowSchema)
    const op = defineOperation({
      path: 'orchestrator/ORCH_STOCK',
      inputs: jdeInputSchema('Branch', 'Item'),
      response: gridResp.schema,
      recoveryGrids: [gridResp.grid],
    })

    expectTypeOf(grid).toEqualTypeOf<JdeBrowseGrid>()
    expectTypeOf(op).toEqualTypeOf<
      JdeOperation<Record<'Branch' | 'Item', string | number>, { item: string; qty: number }[]>
    >()

    const decoded = decodeOperationResponse(op, {
      ServiceRequest1: {
        fs_DATABROWSE_F41021: {
          data: {
            gridData: {
              summary: { records: 0, moreRecords: false },
              rowset: [],
            },
          },
        },
      },
    })
    expectTypeOf(decoded).toEqualTypeOf<DecodeOperationResult<{ item: string; qty: number }[]>>()
    expect(decoded.outcome).toBe('confirmed')

    const ackOp = defineOperation({
      path: 'orchestrator/ORCH_COMMIT',
      inputs: jdeInputSchema('Branch'),
      response: jdeMutationAckSchema,
      effect: 'mutation',
    })
    const ackDecoded = decodeOperationResponse(ackOp, { jde__status: 'SUCCESS' })
    expectTypeOf(ackDecoded).toEqualTypeOf<DecodeOperationResult<true>>()
    expect(ackDecoded.outcome).toBe('confirmed')
  })
})
