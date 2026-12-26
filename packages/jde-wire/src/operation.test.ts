import { runInNewContext } from 'node:vm'
import { z } from 'zod'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import { isJdeConfigurationError, isJdeError, JdeConfigurationError } from './errors.ts'
import { isNamedFormAck, jdeBrowseGrid } from './grid.ts'
import {
  buildAisOrchestrationUrl,
  commitsRowsSeparately,
  decodeOperationResponse,
  defineOperation,
  encodeOperationInputs,
  mapAisServiceUrl,
  parseAisEndpoint,
  toInputs,
} from './operation.ts'
import { classifyMutationOutcome, RESPONSE_BYTES_MAX } from './reply.ts'
import { isStandardSchema } from './standard-schema.ts'
import type { StandardSchemaV1 } from './standard-schema.ts'

function syncSchema<Input, Output = Input>(
  check: (value: unknown) => { ok: true; value: Output } | { ok: false; message: string },
): StandardSchemaV1<Input, Output> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate(value) {
        const result = check(value)
        return result.ok ? { value: result.value } : { issues: [{ message: result.message }] }
      },
    },
  }
}

const anyObjectSchema = syncSchema<Record<string, unknown>>((value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? { ok: true, value: value as Record<string, unknown> }
    : { ok: false, message: 'Expected object' },
)

const asyncSchema: StandardSchemaV1<Record<string, unknown>, Record<string, unknown>> = {
  '~standard': {
    version: 1,
    vendor: 'test-async',
    async validate(value) {
      return { value: value as Record<string, unknown> }
    },
  },
}

describe('defineOperation and encodeOperationInputs', () => {
  it('requires a Standard Schema vendor', () => {
    expect(isStandardSchema({ '~standard': { version: 1, validate: () => ({}) } })).toBe(false)
  })

  it('accepts callable Standard Schema validators', () => {
    const schema = Object.assign(() => undefined, anyObjectSchema)
    expect(isStandardSchema(schema)).toBe(true)
  })

  it('reports a throwing input validator as a pre-dispatch configuration error', () => {
    const cause = new Error('Invalid input')
    const inputs = syncSchema(() => {
      throw cause
    })
    const op = defineOperation({ path: 'orchestrator/WRITE', inputs, response: anyObjectSchema })
    expect(() => encodeOperationInputs(op, {})).toThrowError(
      expect.objectContaining({
        name: 'JdeConfigurationError',
        dispatch: 'not-sent',
        cause,
      }),
    )
  })

  it('validates operation configuration and freezes the descriptor', () => {
    const op = defineOperation({
      path: 'orchestrator/ORCH_STOCK_LOOKUP',
      inputs: anyObjectSchema,
      response: anyObjectSchema,
      recoveryGrids: [jdeBrowseGrid('F41021')],
    })
    expect(op.effect).toBe('read')
    expect(op.encoding).toBe('tuples')
    expect(op.responseBytesMax).toBe(RESPONSE_BYTES_MAX)
    expect(Object.isFrozen(op)).toBe(true)

    expect(() =>
      defineOperation({
        path: 'orchestrator/BAD/PATH' as `orchestrator/${string}`,
        inputs: anyObjectSchema,
        response: anyObjectSchema,
      }),
    ).toThrow(JdeConfigurationError)

    expect(() =>
      defineOperation({
        path: 'orchestrator/OK',
        inputs: anyObjectSchema,
        response: anyObjectSchema,
        responseBytesMax: RESPONSE_BYTES_MAX + 1,
      }),
    ).toThrow(JdeConfigurationError)
  })

  it.each(['tuples', 'fields'] as const)('requires plain records for %s encoding', (encoding) => {
    const op = defineOperation({
      path: 'orchestrator/WRITE',
      encoding,
      inputs: z.unknown(),
      response: anyObjectSchema,
    })
    const expected =
      encoding === 'tuples' ? { inputs: [{ name: 'Item', value: 'A' }] } : { Item: 'A' }
    for (const input of [
      Object.assign(Object.create(null), { Item: 'A' }),
      runInNewContext('({ Item: "A" })'),
    ]) {
      expect(encodeOperationInputs(op, input)).toEqual(expected)
    }
    expect(() => encodeOperationInputs(op, new Date(2026, 0, 1))).toThrowError(
      expect.objectContaining({ name: 'JdeConfigurationError', dispatch: 'not-sent' }),
    )
  })

  it.each([
    { header: new Date(2026, 0, 1), rows: [{}] },
    { header: {}, rows: [new Date(2026, 0, 1)] },
  ])('requires record headers and rows for repeating inputs', (input) => {
    const op = defineOperation({
      path: 'orchestrator/WRITE',
      inputs: z.unknown(),
      response: anyObjectSchema,
      encoding: 'repeating',
    })
    expect(() => encodeOperationInputs(op, input)).toThrow(JdeConfigurationError)
  })

  it('encodes tuples, fields, repeating, and inputs wire formats', () => {
    const tupleOp = defineOperation({
      path: 'orchestrator/ORCH_TUPLE',
      inputs: anyObjectSchema,
      response: anyObjectSchema,
      encoding: 'tuples',
    })
    expect(encodeOperationInputs(tupleOp, { Branch: '30', Item: '1001' })).toEqual({
      inputs: [
        { name: 'Branch', value: '30' },
        { name: 'Item', value: '1001' },
      ],
    })

    const fieldsOp = defineOperation({
      path: 'v3/orchestrator/ORCH_FIELDS',
      inputs: anyObjectSchema,
      response: anyObjectSchema,
      encoding: 'fields',
    })
    expect(encodeOperationInputs(fieldsOp, { Branch: '30' })).toEqual({ Branch: '30' })
    expect(() => encodeOperationInputs(fieldsOp, { token: 'leaked' })).toThrow(
      JdeConfigurationError,
    )

    const repeatingSchema = syncSchema<{
      header: Record<string, unknown>
      rows: Record<string, unknown>[]
    }>((value) =>
      value !== null && typeof value === 'object' && !Array.isArray(value)
        ? {
            ok: true,
            value: value as { header: Record<string, unknown>; rows: Record<string, unknown>[] },
          }
        : { ok: false, message: 'Expected repeating payload' },
    )
    const repeatingOp = defineOperation({
      path: 'orchestrator/ORCH_REPEAT',
      inputs: repeatingSchema,
      response: anyObjectSchema,
      encoding: 'repeating',
      partialCommit: commitsRowsSeparately,
    })
    expect(
      encodeOperationInputs(repeatingOp, {
        header: { Branch: '30' },
        rows: [{ Item: 'A' }, { Item: 'B' }],
      }),
    ).toEqual({
      detailInputs: [
        {
          name: 'GridData',
          repeatingInputs: [
            { inputs: [{ name: 'Item', value: 'A' }] },
            { inputs: [{ name: 'Item', value: 'B' }] },
          ],
        },
      ],
      inputs: [{ name: 'Branch', value: '30' }],
    })
    expect(commitsRowsSeparately({ rows: [{ a: 1 }] })).toBe(false)
    expect(commitsRowsSeparately({ rows: [{ a: 1 }, { a: 2 }] })).toBe(true)

    const rawInputsOp = defineOperation({
      path: 'orchestrator/ORCH_RAW',
      inputs: anyObjectSchema,
      response: anyObjectSchema,
      encoding: 'inputs',
    })
    expect(encodeOperationInputs(rawInputsOp, { nested: [1, 2] })).toEqual({
      inputs: { nested: [1, 2] },
    })
  })

  it('rejects invalid input and async schemas synchronously before dispatch', () => {
    const asyncInputOp = defineOperation({
      path: 'orchestrator/ORCH_ASYNC_IN',
      inputs: asyncSchema,
      response: anyObjectSchema,
      effect: 'mutation',
    })
    let caught: unknown
    try {
      encodeOperationInputs(asyncInputOp, { a: 1 })
    } catch (err) {
      caught = err
    }
    expect(isJdeConfigurationError(caught)).toBe(true)
    expect((caught as JdeConfigurationError).dispatch).toBe('not-sent')

    const strictOp = defineOperation({
      path: 'orchestrator/ORCH_STRICT',
      inputs: syncSchema<{ id: number }>((v) =>
        typeof (v as { id?: unknown })?.id === 'number'
          ? { ok: true, value: v as { id: number } }
          : { ok: false, message: 'id must be a number' },
      ),
      response: anyObjectSchema,
    })
    expect(() => encodeOperationInputs(strictOp, { id: 'bad' as unknown as number })).toThrow(
      JdeConfigurationError,
    )
  })
})

describe('decodeOperationResponse mutation asymmetry', () => {
  it('requires acknowledgement even with a permissive response schema', () => {
    const op = defineOperation({
      path: 'orchestrator/WRITE',
      effect: 'mutation',
      inputs: anyObjectSchema,
      response: z.unknown(),
    })
    const raw = { message: 'Still processing' }
    expect(classifyMutationOutcome(raw).outcome).toBe('uncertain')
    expect(decodeOperationResponse(op, raw)).toMatchObject({
      outcome: 'uncertain',
      error: { dispatch: 'sent' },
    })
  })

  it.each([
    ['missing value', {}],
    ['inherited value', Object.create({ value: 42 }) as unknown],
    ['non-array issues', { issues: 'invalid' }],
    ['missing issue message', { issues: [{}] }],
  ] as const)('settles a malformed schema result as uncertain (%s)', (_label, result) => {
    const response = {
      '~standard': { version: 1, vendor: 'test', validate: () => result },
    } as StandardSchemaV1
    const op = defineOperation({
      path: 'orchestrator/WRITE',
      effect: 'mutation',
      inputs: anyObjectSchema,
      response,
    })
    expect(decodeOperationResponse(op, { jde__status: 'SUCCESS' })).toMatchObject({
      outcome: 'uncertain',
      error: { dispatch: 'sent' },
    })
  })

  it('accepts an own undefined value on schema success', () => {
    const op = defineOperation({
      path: 'orchestrator/WRITE',
      effect: 'mutation',
      inputs: anyObjectSchema,
      response: z.unknown().transform(() => undefined),
    })
    expect(decodeOperationResponse(op, { status: 'SUCCESS' })).toMatchObject({
      outcome: 'confirmed',
      value: undefined,
    })
  })

  it('uses a validated document number as declared write evidence', () => {
    const op = defineOperation({
      ...transferMutation,
      confirmsMutation: (value) => value.documentNumber > 0,
    })
    expect(decodeOperationResponse(transferMutation, { DocumentNumber: 42 }).outcome).toBe(
      'uncertain',
    )
    expect(decodeOperationResponse(op, { DocumentNumber: 42 })).toMatchObject({
      outcome: 'confirmed',
      value: { documentNumber: 42 },
    })
    for (const raw of [{ DocumentNumber: 0 }, { DocumentNumber: 42, moreRecords: true }]) {
      expect(decodeOperationResponse(op, raw).outcome).toBe('uncertain')
    }
  })

  it('keeps sent provenance when the evidence predicate throws', () => {
    const op = defineOperation({
      ...transferMutation,
      confirmsMutation: () => {
        throw new Error('Unreadable evidence')
      },
    })
    expect(decodeOperationResponse(op, { DocumentNumber: 42 })).toMatchObject({
      outcome: 'uncertain',
      error: { dispatch: 'sent' },
    })
  })

  it('requires the declared named form even when a sibling form acknowledges', () => {
    const op = defineOperation({
      path: 'orchestrator/WRITE',
      effect: 'mutation',
      inputs: anyObjectSchema,
      response: anyObjectSchema,
      confirmsMutation: (value) => isNamedFormAck(value, 'fs_A'),
    })
    expect(
      decodeOperationResponse(op, { status: 'SUCCESS', forms: [{ fs_A: { errors: [] } }] }).outcome,
    ).toBe('confirmed')
    expect(
      decodeOperationResponse(op, { status: 'SUCCESS', forms: [{ fs_B: { errors: [] } }] }).outcome,
    ).toBe('uncertain')
  })

  it('keeps sent reply evidence when the business message callback throws', () => {
    const op = defineOperation({
      path: 'orchestrator/WRITE',
      inputs: anyObjectSchema,
      response: anyObjectSchema,
      effect: 'mutation',
      businessMessage: () => {
        throw new JdeConfigurationError('missing field')
      },
    })
    expect(decodeOperationResponse(op, { jde__status: 'SUCCESS' }).outcome).toBe('confirmed')
    expect(decodeOperationResponse(op, { status: 503, message: 'Offline' })).toMatchObject({
      outcome: 'uncertain',
      error: { dispatch: 'sent', businessMessage: 'Offline' },
    })
  })

  it('decodes explicit success with a configured domain exception', () => {
    const op = defineOperation({
      path: 'orchestrator/WRITE',
      inputs: anyObjectSchema,
      response: anyObjectSchema,
      effect: 'mutation',
      domainExceptions: ['INFO'],
    })
    expect(decodeOperationResponse(op, { jde__status: 'SUCCESS', errorCode: 'INFO' }).outcome).toBe(
      'confirmed',
    )
    expect(decodeOperationResponse(op, { errorCode: 'INFO' })).toMatchObject({
      outcome: 'uncertain',
      error: { dispatch: 'sent' },
    })
  })

  it.each([
    [
      'mixed service statuses',
      { ServiceRequest1: { status: 'SUCCESS' }, ServiceRequest2: { status: 'ERROR' } },
    ],
    ['truncated error', { errors: ['Bad item'], moreRecords: true }],
    ['upstream unavailable', { status: 503 }],
    ['auth status in body', { status: 444 }],
    ['null error', { errors: [null] }],
    ['blank error', { errors: ['   '] }],
    ['conflicting status zero', { status: 0, jde__status: 'SUCCESS' }],
  ] as const)('settles %s as unconfirmed', (_label, raw) => {
    const op = defineOperation({
      path: 'orchestrator/WRITE',
      inputs: anyObjectSchema,
      response: anyObjectSchema,
      effect: 'mutation',
    })
    expect(decodeOperationResponse(op, raw)).toMatchObject({
      outcome: 'uncertain',
      error: { code: 'uncertain', dispatch: 'sent' },
    })
  })

  it.each([true, commitsRowsSeparately, false] as const)(
    'preserves possible prefix commits for partialCommit %s',
    (partialCommit) => {
      const op = defineOperation({
        path: 'orchestrator/REPEAT',
        effect: 'mutation',
        encoding: 'repeating',
        inputs: syncSchema<{ rows: unknown[] }>(() => ({ ok: true, value: { rows: ['A', 'B'] } })),
        response: anyObjectSchema,
        partialCommit,
      })
      const expected = partialCommit === false ? 'rejected' : 'uncertain'
      expect(
        decodeOperationResponse(op, { jde__status: 'ERROR', message: 'Second row failed' }),
      ).toMatchObject({
        outcome: expected,
        error: { code: expected, dispatch: 'sent' },
      })
    },
  )

  const confirmedDocSchema = syncSchema<unknown, { documentNumber: number }>((raw) => {
    const doc = (raw as { DocumentNumber?: unknown } | null)?.DocumentNumber
    if (typeof doc === 'number') {
      return { ok: true, value: { documentNumber: doc } }
    }
    return { ok: false, message: 'Missing DocumentNumber' }
  })

  const transferMutation = defineOperation({
    path: 'orchestrator/ORCH_TRANSFER',
    inputs: anyObjectSchema,
    response: confirmedDocSchema,
    effect: 'mutation',
  })

  it('confirms valid mutation responses and rejects only explicit JDE errors', () => {
    const ok = decodeOperationResponse(transferMutation, {
      jde__status: 'SUCCESS',
      DocumentNumber: 840129,
    })
    expect(ok.outcome).toBe('confirmed')
    if (ok.outcome === 'confirmed') {
      expect(ok.value).toEqual({ documentNumber: 840129 })
    }

    const rejected = decodeOperationResponse(transferMutation, {
      jde__status: 'ERROR',
      jde__simpleMessage: 'Invalid location',
    })
    expect(rejected.outcome).toBe('rejected')
    if (rejected.outcome === 'rejected') {
      expect(isJdeError(rejected.error)).toBe(true)
      expect(rejected.error.code).toBe('rejected')
      expect(rejected.error.dispatch).toBe('sent')
    }
  })

  it('settles {} and any mutation response-side schema or async error as uncertain, never rejected', () => {
    const permissiveMutation = defineOperation({
      path: 'orchestrator/ORCH_PERMISSIVE',
      inputs: anyObjectSchema,
      response: syncSchema<unknown, unknown>((v) => ({ ok: true, value: v })),
      effect: 'mutation',
    })
    expect(decodeOperationResponse(permissiveMutation, {}).outcome).toBe('uncertain')

    const malformed = decodeOperationResponse(transferMutation, {
      jde__status: 'SUCCESS',
      DocumentNumber: 'not-a-number',
    })
    expect(malformed.outcome).toBe('uncertain')
    if (malformed.outcome === 'uncertain') {
      expect(malformed.error.code).toBe('uncertain')
      expect(malformed.error.dispatch).toBe('sent')
    }

    const asyncRespMutation = defineOperation({
      path: 'orchestrator/ORCH_ASYNC_OUT',
      inputs: anyObjectSchema,
      response: asyncSchema,
      effect: 'mutation',
    })
    const asyncSettled = decodeOperationResponse(asyncRespMutation, { jde__status: 'SUCCESS' })
    expect(asyncSettled.outcome).toBe('uncertain')
    if (asyncSettled.outcome === 'uncertain') {
      expect(asyncSettled.error.code).toBe('uncertain')
      expect(isJdeConfigurationError(asyncSettled.error.cause)).toBe(true)
    }

    const asyncRespRead = defineOperation({
      path: 'orchestrator/ORCH_ASYNC_READ',
      inputs: anyObjectSchema,
      response: asyncSchema,
      effect: 'read',
    })
    expect(() => decodeOperationResponse(asyncRespRead, { jde__status: 'SUCCESS' })).toThrow(
      JdeConfigurationError,
    )
  })

  it('property: response-side schema failure on a mutation ALWAYS settles uncertain', async () => {
    const failingSchema = syncSchema<unknown, never>(() => ({
      ok: false,
      message: 'Always fails response decode',
    }))
    const mutationOp = defineOperation({
      path: 'orchestrator/ORCH_PROP_MUTATION',
      inputs: anyObjectSchema,
      response: failingSchema,
      effect: 'mutation',
    })

    await fc.assert(
      fc.property(
        fc.dictionary(
          fc
            .string({ minLength: 1, maxLength: 10 })
            .filter((k) => !/error|warn|status|exception/i.test(k)),
          fc.oneof(fc.integer(), fc.boolean(), fc.constant('ok')),
        ),
        (extra) => {
          const result = decodeOperationResponse(mutationOp, {
            jde__status: 'SUCCESS',
            ...extra,
          })
          expect(result.outcome).toBe('uncertain')
        },
      ),
    )
  })
})

describe('AIS URL and input helpers', () => {
  it.each(['[1234]', '[1::2::3]', '[1:2:3:4:5:6:7:8:9]', '[::ffff:192.0.2.256]'])(
    'rejects malformed IPv6 authority %s',
    (authority) => {
      expect(() => parseAisEndpoint(`https://${authority}`)).toThrow(JdeConfigurationError)
    },
  )

  it.each(['[2001:DB8::1]', '[1:2:3:4:5:6:7:8]', '[::ffff:192.0.2.1]'])(
    'accepts IPv6 authority %s',
    (authority) => {
      expect(parseAisEndpoint(`https://${authority}`)).toBe(`https://${authority.toLowerCase()}`)
    },
  )

  it.each(['', 'https://ais.example'])('checks traversal by path segment under %s', (base) => {
    expect(parseAisEndpoint(`${base}/release..2`, { allowRelative: true })).toBe(
      `${base}/release..2`,
    )
    expect(() => parseAisEndpoint(`${base}/../admin`, { allowRelative: true })).toThrow(
      JdeConfigurationError,
    )
  })

  it.each(['', 'https://ais.example'])('rejects encoded parent segments under %s', (base) => {
    expect(() => parseAisEndpoint(`${base}/.%2E/admin`, { allowRelative: true })).toThrow(
      JdeConfigurationError,
    )
  })

  it.each(['data?x', 'data#x', 'file\\list', 'file/./list', 'v2//list', 'file/%2e%2e/list'])(
    'rejects malformed service slug %s',
    (slug) => {
      expect(() => mapAisServiceUrl('https://ais.example', slug)).toThrow(JdeConfigurationError)
    },
  )

  it('validates and normalizes AIS endpoints without relying on DOM URL', () => {
    expect(parseAisEndpoint('https://AIS.Example.COM:443/jderest/')).toBe(
      'https://ais.example.com/jderest',
    )
    expect(parseAisEndpoint('https://ais.example.com:9443/jderest')).toBe(
      'https://ais.example.com:9443/jderest',
    )
    expect(parseAisEndpoint('https://[::1]:9443/jderest/')).toBe('https://[::1]:9443/jderest')
    expect(parseAisEndpoint('http://localhost:9080/jderest/', { allowInsecureHttp: true })).toBe(
      'http://localhost:9080/jderest',
    )
    expect(parseAisEndpoint('/api/ais/', { allowRelative: true })).toBe('/api/ais')

    expect(() => parseAisEndpoint('http://localhost:9080/jderest')).toThrow(JdeConfigurationError)
    expect(() => parseAisEndpoint('https://user:pass@ais.example.com/jderest')).toThrow(
      JdeConfigurationError,
    )
    expect(() => parseAisEndpoint('https://ais.example.com/jderest?x=1')).toThrow(
      JdeConfigurationError,
    )
    expect(() => parseAisEndpoint('https://ais.example.com/jderest#frag')).toThrow(
      JdeConfigurationError,
    )
    expect(() => parseAisEndpoint('https://ais.example.com/jderest/../admin')).toThrow(
      JdeConfigurationError,
    )
    expect(() => parseAisEndpoint('//evil.example.com/jderest', { allowRelative: true })).toThrow(
      JdeConfigurationError,
    )
    expect(() => parseAisEndpoint('https://ais.example.com:99999/jderest')).toThrow(
      JdeConfigurationError,
    )
  })

  it('builds orchestration and AIS service URLs and converts toInputs', () => {
    expect(buildAisOrchestrationUrl('https://ais.example.com', 'ORCH_STOCK')).toBe(
      'https://ais.example.com/jderest/orchestrator/ORCH_STOCK',
    )
    expect(buildAisOrchestrationUrl('https://ais.example.com/jderest/', 'ORCH_STOCK', 'v3')).toBe(
      'https://ais.example.com/jderest/v3/orchestrator/ORCH_STOCK',
    )
    expect(() => buildAisOrchestrationUrl('https://ais.example.com', '../bad')).toThrow(
      JdeConfigurationError,
    )

    expect(mapAisServiceUrl('https://ais.example.com', '/dataservice.ais')).toBe(
      'https://ais.example.com/jderest/v2/dataservice',
    )
    expect(mapAisServiceUrl('https://ais.example.com', '/discover.ais')).toBe(
      'https://ais.example.com/jderest/discover',
    )
    expect(mapAisServiceUrl('https://ais.example.com', '/capabilities.ais')).toBe(
      'https://ais.example.com/jderest/v2/defaultconfig',
    )
    expect(
      mapAisServiceUrl('https://ais.example.com/jderest', '/file/list.ais', {
        version: 'v2',
        path: ['GT4101', '123'],
      }),
    ).toBe('https://ais.example.com/jderest/v2/file/list/GT4101/123')
    expect(() =>
      mapAisServiceUrl('https://ais.example.com', '/dataservice.ais', { version: 'v9' }),
    ).toThrow(JdeConfigurationError)
    expect(() =>
      mapAisServiceUrl('https://ais.example.com', '/file/list.ais', { path: ['..'] }),
    ).toThrow(JdeConfigurationError)

    expect(toInputs({ Branch: '30', Item: 'ITEM-1' })).toEqual({
      inputs: [
        { name: 'Branch', value: '30' },
        { name: 'Item', value: 'ITEM-1' },
      ],
    })
  })
})
