import { describe, expect, it } from 'vite-plus/test'
import { z } from 'zod'
import {
  classifyFormServiceReply,
  classifyMutationOutcome,
  decodeOperationResponse,
  defineOperation,
  isMutationAck,
  isMutationConfirmationEvidence,
} from './index.ts'

const ok = { jde__status: 'SUCCESS' }
const document = { requiredKeys: ['documentNumber'] }
const count = { minAffectedRows: 1, affectedRowsPath: 'rowsUpdated' }
const fields = { expectFields: { 'result.posted': true, count: 0 } }
const base = {
  path: 'orchestrator/POST',
  effect: 'mutation',
  inputs: z.unknown(),
  response: z.unknown(),
} as const

describe('business confirmation evidence', () => {
  it.each([
    [document, ok, false],
    [document, { ...ok, documentNumber: '' }, false],
    [document, { ...ok, documentNumber: '  ' }, false],
    [document, { ...ok, documentNumber: '240118' }, true],
    [count, { ...ok, rowsUpdated: 0 }, false],
    [count, { ...ok, rowsUpdated: 1.1 }, false],
    [count, { ...ok, rowsUpdated: '2' }, false],
    [count, { ...ok, affectedRows: 3 }, false],
    [document, { ...ok, documentNumber: null }, false],
    [document, { ...ok, documentNumber: {} }, false],
    [document, { ...ok, documentNumber: 240118 }, true],
    [count, { ...ok, rowsUpdated: 2 }, true],
    [{ minAffectedRows: 2 }, { ...ok, affectedRows: 1 }, false],
    [{ minAffectedRows: 2 }, { ...ok, affectedRows: 2 }, true],
    [fields, { ...ok, result: { posted: 'true' }, count: 0 }, false],
    [fields, { ...ok, result: { posted: true }, count: 0 }, true],
    [{ ...count, ...document }, { ...ok, rowsUpdated: 1 }, false],
    [{ requireReadback: true }, ok, false],
  ] as const)('requires %j on %j', (confirmationEvidence, reply, confirmed) => {
    const operation = defineOperation({ ...base, confirmationEvidence })
    expect([
      isMutationAck(reply, confirmationEvidence),
      classifyMutationOutcome(reply, { confirmationEvidence }).outcome,
      decodeOperationResponse(operation, reply).outcome,
    ]).toEqual(confirmed ? [true, 'confirmed', 'confirmed'] : [false, 'uncertain', 'uncertain'])
  })

  it('uses frozen raw reply requirements even when a validator supplies defaults and a callback approves', () => {
    const keys = ['documentNumber']
    const operation = defineOperation({
      ...base,
      confirmationEvidence: { requiredKeys: keys },
      response: z.object({ documentNumber: z.string().default('added') }),
      confirmsMutation: () => true,
    })
    keys[0] = 'jde__status'
    expect(decodeOperationResponse(operation, ok).outcome).toBe('uncertain')
    expect(decodeOperationResponse(operation, { ...ok, documentNumber: '123' }).outcome).toBe(
      'confirmed',
    )
  })

  it('requires an affected count even for a clean Form Service confirmation', () => {
    const confirmationEvidence = {
      minAffectedRows: 1,
      affectedRowsPath: 'fs_P4113_W4113A.data.rowsUpdated',
    }
    const form = (rowsUpdated: number) => ({
      fs_P4113_W4113A: { errors: [], data: { rowsUpdated, gridData: { rowset: [] } } },
    })
    expect(classifyFormServiceReply(form(0), 'mutation', { confirmationEvidence }).outcome).toBe(
      'uncertain',
    )
    expect(classifyFormServiceReply(form(1), 'mutation', { confirmationEvidence }).outcome).toBe(
      'confirmed',
    )
    expect(classifyMutationOutcome(form(0), { confirmationEvidence }).outcome).toBe('uncertain')
  })

  it('preserves default acknowledgements, rejections and ambiguity', () => {
    expect(isMutationAck(ok)).toBe(true)
    expect(
      classifyMutationOutcome({ jde__status: 'ERROR' }, { confirmationEvidence: count }).outcome,
    ).toBe('rejected')
    expect(isMutationAck({ ...ok, rowsUpdated: 1, moreRecords: true }, count)).toBe(false)
    expect(isMutationAck({ rowsUpdated: 1 }, count)).toBe(false)
  })
  it('rejects malformed evidence and resolves only own data properties', () => {
    for (const invalid of [
      null,
      [],
      {},
      { requireReadback: false },
      { requiredKeys: [] },
      { expectFields: { 'x..y': true } },
      { requiredKeys: ['doc'], typo: 1 },
      { minAffectedRows: -1 },
      { affectedRowsPath: 'affectedRows' },
    ]) {
      expect(isMutationConfirmationEvidence(invalid)).toBe(false)
    }
    expect(() =>
      defineOperation({ ...base, confirmationEvidence: { minAffectedRows: 0 } }),
    ).toThrow(/confirmation evidence/)
    expect(isMutationAck(ok, { requiredKeys: ['toString'] })).toBe(false)
    const accessor = Object.defineProperty({ ...ok }, 'documentNumber', {
      get() {
        throw new Error('must not invoke a getter')
      },
    })
    expect(isMutationAck(accessor, document)).toBe(false)
  })
})
