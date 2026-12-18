import {
  commitsRowsSeparately,
  defineOperation,
  isJdeConfigurationError,
  isJdeError,
  isNamedFormAck,
  type StandardSchemaV1,
} from '@tamesystems/jde-wire'
import { describe, expect, it } from 'vite-plus/test'

import {
  createTypedSender,
  createAisRestClient,
  isAisSessionExpiredError,
  sameIdentitySnapshot,
  withIdentity,
  type IdentitySnapshot,
  type OrchestrationClient,
} from './index.ts'

function makeSchema<T>(check: (v: unknown) => v is T, msg: string): StandardSchemaV1<T, T> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate(value: unknown) {
        return check(value) ? { value } : { issues: [{ message: msg }] }
      },
    },
  }
}

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const READ_OP = defineOperation({
  path: 'orchestrator/READ_STOCK',
  effect: 'read',
  encoding: 'tuples',
  inputs: makeSchema<{ readonly item: string }>(
    (v): v is { readonly item: string } =>
      isObj(v) && typeof v['item'] === 'string' && v['item'].length > 0,
    'item must be a non-empty string',
  ),
  response: makeSchema<{ readonly qty: number }>(
    (v): v is { readonly qty: number } => isObj(v) && typeof v['qty'] === 'number',
    'expected qty',
  ),
})

const WRITE_OP = defineOperation({
  path: 'v3/orchestrator/ADJUST_STOCK',
  effect: 'mutation',
  encoding: 'tuples',
  inputs: makeSchema<{ readonly item: string; readonly qty: string }>(
    (v): v is { readonly item: string; readonly qty: string } =>
      isObj(v) && typeof v['item'] === 'string' && typeof v['qty'] === 'string',
    'invalid adjustment input',
  ),
  response: makeSchema<Record<string, unknown>>(
    (v): v is Record<string, unknown> => isNamedFormAck(v, 'fs_P4114_W4114A'),
    'expected P4114 acknowledgement',
  ),
})

describe('createTypedSender', () => {
  const policyError = new Error('Unknown commit policy')
  it.each([
    ['one row', [{ item: 'A' }], commitsRowsSeparately, 'rejected'],
    ['two rows', [{ item: 'A' }, { item: 'B' }], commitsRowsSeparately, 'uncertain'],
    [
      'throwing predicate',
      [{ item: 'A' }],
      () => {
        throw policyError
      },
      'uncertain',
    ],
  ] as const)(
    'settles a dispatched repeating write with %s',
    async (label, rows, partialCommit, code) => {
      type Input = { header: Record<string, unknown>; rows: readonly { item: string }[] }
      const evaluated: Input[] = []
      const operation = defineOperation({
        path: WRITE_OP.path,
        effect: 'mutation',
        response: WRITE_OP.response,
        encoding: 'repeating',
        inputs: makeSchema(
          (v): v is Input => isObj(v) && Array.isArray(v['rows']),
          'expected rows',
        ),
        partialCommit: (input) => {
          evaluated.push(input)
          return partialCommit(input)
        },
      })
      let dispatched = 0
      const send = createTypedSender({
        invoke: async () => {
          dispatched += 1
          return { jde__status: 'ERROR', message: 'Second row failed' }
        },
      })
      const input = { header: {}, rows }
      const error = await send(operation, input).catch((caught: unknown) => caught)
      expect(error).toMatchObject({ code, dispatch: 'sent', businessMessage: 'Second row failed' })
      if (label === 'throwing predicate') {
        expect(isJdeError(error) && error.cause).toBe(policyError)
      }
      expect(dispatched).toBe(1)
      expect(evaluated).toEqual([input])
    },
  )

  const limitedWrite = defineOperation({
    ...WRITE_OP,
    response: makeSchema(isObj, 'expected object'),
    responseBytesMax: 1,
  })

  it('refuses a byte-limited write before dispatch on a parsed-only transport', async () => {
    let sent = 0
    const send = createTypedSender({
      invoke: async () => {
        sent += 1
        return { jde__status: 'SUCCESS' }
      },
    })
    await expect(send(limitedWrite, { item: 'A', qty: '1' })).rejects.toMatchObject({
      code: 'configuration',
      dispatch: 'not-sent',
    })
    await expect(
      send({ ...limitedWrite, responseBytesMax: 2_097_152 }, { item: 'A', qty: '1' }),
    ).rejects.toMatchObject({ code: 'configuration', dispatch: 'not-sent' })
    expect(sent).toBe(0)
  })

  it('enforces the operation byte limit on the REST response before decoding', async () => {
    let body = '{"jde__status":"SUCCESS","note":"é"}'
    let status = 200
    const client = createAisRestClient({
      baseUrl: 'https://ais.example.com',
      auth: {
        mode: 'bearer',
        getAccessToken: () => 'token',
        user: { userId: 'OP', userName: 'Operator' },
      },
      fetch: async () => new Response(body, { status }),
    })
    const send = createTypedSender(client)
    const inputs = { item: 'A', qty: '1' }
    for (const max of [1, body.length]) {
      await expect(send({ ...limitedWrite, responseBytesMax: max }, inputs)).rejects.toMatchObject({
        code: 'uncertain',
        dispatch: 'sent',
      })
    }
    expect(await send({ ...limitedWrite, responseBytesMax: body.length + 1 }, inputs)).toEqual({
      jde__status: 'SUCCESS',
      note: 'é',
    })
    status = 400
    await expect(send(limitedWrite, inputs)).rejects.toMatchObject({
      code: 'uncertain',
      dispatch: 'sent',
    })
    status = 200
    body = ' '.repeat(2_097_152) + body
    await expect(send(WRITE_OP, inputs)).rejects.toMatchObject({
      message: 'The response exceeds the operation byte limit.',
      code: 'uncertain',
      dispatch: 'sent',
    })
  })

  it('checks fits() synchronously and rejects oversized payloads before dispatch', async () => {
    let dispatched = 0
    const client: OrchestrationClient = {
      invoke: async () => {
        dispatched += 1
        return { qty: 5 }
      },
    }
    const send = createTypedSender(client, {
      requestBytesMax: 80,
      metadataBytesOverhead: 20,
    })

    expect(send.fits(READ_OP, { item: 'ABC' })).toBe(true)
    expect(send.fits(READ_OP, { item: '' })).toBe(false)
    expect(send.fits(READ_OP, { item: 'X'.repeat(100) })).toBe(false)

    const err = await send(READ_OP, { item: 'X'.repeat(100) }).catch((e: unknown) => e)
    expect(isJdeConfigurationError(err)).toBe(true)
    expect(isJdeError(err) && err.dispatch).toBe('not-sent')
    expect(dispatched).toBe(0)
  })

  it('enforces requiredCapabilities and checkCapability BEFORE dispatch', async () => {
    let dispatched = 0
    const client: OrchestrationClient = {
      invoke: async () => {
        dispatched += 1
        return { qty: 1 }
      },
    }
    const send = createTypedSender(client, {
      capabilities: ['orchestrator'],
      requiredCapabilities: ['orchestrator', 'v3'],
    })

    const err = await send(READ_OP, { item: 'A' }).catch((e: unknown) => e)
    expect(isJdeConfigurationError(err)).toBe(true)
    expect(isJdeError(err) && err.dispatch).toBe('not-sent')
    expect(dispatched).toBe(0)

    const customSend = createTypedSender(client, {
      checkCapability: (op) => (op.path.startsWith('v3/') ? 'v3 not supported' : undefined),
    })
    const err2 = await customSend(WRITE_OP, { item: 'A', qty: '1' }).catch((e: unknown) => e)
    expect(isJdeConfigurationError(err2)).toBe(true)
    expect(dispatched).toBe(0)
  })

  it('decodes confirmed reads and mutations, and settles ambiguous mutation replies as uncertain', async () => {
    let lastOrch = ''
    const client: OrchestrationClient = {
      invoke: async (orch) => {
        lastOrch = orch
        if (orch === 'READ_STOCK') {
          return { jde__status: 'SUCCESS', qty: 42 }
        }
        return { ServiceRequest1: { forms: [{ fs_P4114_W4114A: { errors: [] } }] } }
      },
    }
    const send = createTypedSender(client)
    expect(await send(READ_OP, { item: 'ITEM1' })).toEqual({ jde__status: 'SUCCESS', qty: 42 })
    expect(lastOrch).toBe('READ_STOCK')

    const writeReply = await send(WRITE_OP, { item: 'ITEM1', qty: '3' })
    expect(lastOrch).toBe('ADJUST_STOCK')
    expect(writeReply).toHaveProperty('ServiceRequest1')

    const emptyClient: OrchestrationClient = {
      invoke: async () => ({}),
    }
    const emptySender = createTypedSender(emptyClient)
    const err = await emptySender(WRITE_OP, { item: 'ITEM1', qty: '3' }).catch((e: unknown) => e)
    expect(isJdeError(err)).toBe(true)
    expect(isJdeError(err) && err.code).toBe('uncertain')
  })

  it('converts invalid-token replies to AisSessionExpiredError and respects pre-aborted signal', async () => {
    let dispatched = 0
    const client: OrchestrationClient = {
      invoke: async () => {
        dispatched += 1
        return { message: 'Invalid Token' }
      },
    }
    const send = createTypedSender(client)
    const ac = new AbortController()
    ac.abort()
    const abortErr = await send(READ_OP, { item: 'A' }, ac.signal).catch((e: unknown) => e)
    expect(
      isJdeError(abortErr) && abortErr.code === 'cancelled' && abortErr.dispatch === 'not-sent',
    ).toBe(true)
    expect(dispatched).toBe(0)

    const expiredErr = await send(READ_OP, { item: 'A' }).catch((e: unknown) => e)
    expect(isAisSessionExpiredError(expiredErr)).toBe(true)
  })
})

describe('withIdentity', () => {
  it('blocks dispatch across await boundaries when identity expires, changes, or loses role', async () => {
    let dispatched = 0
    const client: OrchestrationClient = {
      invoke: async () => {
        dispatched += 1
        return { jde__status: 'SUCCESS', qty: 10 }
      },
    }
    const expected: IdentitySnapshot = {
      userId: 'OP1',
      environment: 'JDV920',
      roles: ['PICKER', 'RECEIVER'],
    }
    let live: IdentitySnapshot | undefined = {
      userId: 'OP1',
      environment: 'JDV920',
      roles: ['RECEIVER', 'PICKER'],
    }

    expect(sameIdentitySnapshot(live, expected)).toBe(true)

    const guarded = withIdentity(createTypedSender(client), {
      getCurrentIdentity: () => live,
      expected,
      requiredRole: 'PICKER',
    })

    expect(await guarded(READ_OP, { item: 'A' })).toEqual({ jde__status: 'SUCCESS', qty: 10 })
    expect(dispatched).toBe(1)

    // Switch user across await -> blocked before dispatch
    live = { userId: 'OP2', environment: 'JDV920', roles: ['PICKER', 'RECEIVER'] }
    const mismatchErr = await guarded(READ_OP, { item: 'B' }).catch((e: unknown) => e)
    expect(
      isJdeError(mismatchErr) &&
        mismatchErr.code === 'credentials' &&
        mismatchErr.dispatch === 'not-sent',
    ).toBe(true)
    expect(dispatched).toBe(1)

    // Expire session across await -> AisSessionExpiredError before dispatch
    live = undefined
    const expiredErr = await guarded(READ_OP, { item: 'C' }).catch((e: unknown) => e)
    expect(isAisSessionExpiredError(expiredErr)).toBe(true)
    expect(dispatched).toBe(1)
    expect(() => guarded.assertCurrent()).toThrow()

    // Missing required role -> blocked before dispatch
    const roleExpected: IdentitySnapshot = {
      userId: 'OP1',
      environment: 'JDV920',
      roles: ['VIEWER'],
    }
    const roleGuarded = withIdentity(createTypedSender(client), {
      getCurrentIdentity: () => roleExpected,
      expected: roleExpected,
      requiredRole: 'APPROVER',
    })
    const roleErr = await roleGuarded(READ_OP, { item: 'D' }).catch((e: unknown) => e)
    expect(isJdeError(roleErr) && roleErr.dispatch === 'not-sent').toBe(true)
    expect(dispatched).toBe(1)
  })
})
