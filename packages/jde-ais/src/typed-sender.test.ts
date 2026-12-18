import {
  commitsRowsSeparately,
  defineOperation,
  isJdeConfigurationError,
  JdeConfigurationError,
  JdeError,
  isJdeError,
  isNamedFormAck,
  type StandardSchemaV1,
} from '@tamesystems/jde-wire'
import { describe, expect, it, vi } from 'vite-plus/test'

import {
  createTypedSender,
  createAisRestClient,
  connectAisRest,
  observeEnterpriseOneExpiry,
  isAisSessionExpiredError,
  sameIdentitySnapshot,
  withIdentity,
  wrapOrchestrationClient,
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
  path: 'orchestrator/ADJUST_STOCK',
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
  it('keeps a synchronous abort inside invoke sent and observes the late rejection', async () => {
    const controller = new AbortController()
    const reason = new Error('Operator cancelled')
    const reply = Promise.withResolvers<unknown>()
    let calls = 0
    const send = createTypedSender({
      invoke: () => {
        calls++
        controller.abort(reason)
        return reply.promise
      },
    })
    const pending = send(WRITE_OP, { item: 'A', qty: '1' }, controller.signal)
    await expect(pending).rejects.toBeInstanceOf(JdeError)
    await expect(pending).rejects.toMatchObject({
      code: 'cancelled',
      dispatch: 'sent',
      cause: reason,
    })
    expect(calls).toBe(1)
    reply.reject(new Error('Late transport failure'))
  })

  it('keeps cancellation sent when fetch aborts the typed call at handoff', async () => {
    const controller = new AbortController()
    const fetch = vi.fn(async () => {
      controller.abort()
      return new Response('{}')
    })
    const send = createTypedSender(
      createAisRestClient({
        baseUrl: 'https://ais.example',
        auth: { mode: 'bearer', user: { userId: 'A' }, getAccessToken: () => 'token' },
        fetch,
      }),
    )
    await expect(send(WRITE_OP, { item: 'A', qty: '1' }, controller.signal)).rejects.toMatchObject({
      code: 'cancelled',
      dispatch: 'sent',
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each(['throw', 'reject'] as const)(
    'keeps a client cancellation sent on %s',
    async (failure) => {
      const send = createTypedSender({
        invoke: () => {
          const error = new JdeError('cancelled', { dispatch: 'not-sent' })
          if (failure === 'throw') {
            throw error
          }
          return Promise.reject(error)
        },
      })
      await expect(send(WRITE_OP, { item: 'A', qty: '1' })).rejects.toMatchObject({
        code: 'cancelled',
        dispatch: 'sent',
      })
    },
  )

  it('refuses an abort during input preparation before handoff', async () => {
    const controller = new AbortController()
    let calls = 0
    const send = createTypedSender(
      {
        invoke: async () => {
          calls++
          return {}
        },
      },
      {
        checkCapability: () => {
          controller.abort()
          return undefined
        },
      },
    )
    await expect(send(WRITE_OP, { item: 'A', qty: '1' }, controller.signal)).rejects.toMatchObject({
      code: 'cancelled',
      dispatch: 'not-sent',
    })
    expect(calls).toBe(0)
  })

  it('uses the transmitted rows when a schema expands a repeating write', async () => {
    const operation = defineOperation({
      path: 'orchestrator/POST',
      encoding: 'repeating',
      effect: 'mutation',
      inputs: {
        '~standard': {
          version: 1,
          vendor: 'test',
          validate: () => ({ value: { header: {}, rows: [{ item: 'A' }, { item: 'B' }] } }),
        },
      } as StandardSchemaV1<{ header: object; rows: { item: string }[] }>,
      response: WRITE_OP.response,
      partialCommit: commitsRowsSeparately,
    })
    const send = createTypedSender({
      invoke: async (_name, payload) => {
        expect(payload).toHaveProperty('detailInputs.0.repeatingInputs.length', 2)
        return { jde__status: 'ERROR', message: 'Second row failed' }
      },
    })
    await expect(send(operation, { header: {}, rows: [{ item: 'A' }] })).rejects.toMatchObject({
      code: 'uncertain',
      dispatch: 'sent',
    })
  })

  it('sends a versioned operation to its explicit REST URL', async () => {
    let url = ''
    const client = createAisRestClient({
      baseUrl: 'https://ais.example.com',
      auth: { mode: 'bearer', getAccessToken: () => 'token', user: { userId: 'A', userName: 'A' } },
      fetch: async (target) => {
        url = target
        return new Response('{"qty":1,"jde__status":"SUCCESS"}')
      },
    })
    await createTypedSender(client)({ ...READ_OP, path: 'v3/orchestrator/ADJUST' }, { item: 'A' })
    expect(url).toBe('https://ais.example.com/jderest/v3/orchestrator/ADJUST')
    url = ''
    const wrapped = wrapOrchestrationClient(client, (_call, next) => next())
    await createTypedSender(wrapped)({ ...READ_OP, path: 'v3/orchestrator/ADJUST' }, { item: 'A' })
    expect(url).toBe('https://ais.example.com/jderest/v3/orchestrator/ADJUST')
  })

  it('refuses versioned operations on an unversioned client before handoff', async () => {
    let calls = 0
    const send = createTypedSender({
      invoke: async () => {
        calls++
        return {}
      },
    })
    await expect(
      send({ ...WRITE_OP, path: 'v3/orchestrator/ADJUST_STOCK' }, { item: 'A', qty: '1' }),
    ).rejects.toBeInstanceOf(JdeConfigurationError)
    expect(calls).toBe(0)
  })

  it('sends the sized fields while bearer preparation is pending', async () => {
    const token = Promise.withResolvers<string>()
    const bodies: unknown[] = []
    const client = createAisRestClient({
      baseUrl: 'https://ais.example.com',
      auth: {
        mode: 'bearer',
        getAccessToken: () => token.promise,
        user: { userId: 'A', userName: 'A' },
      },
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)))
        return new Response('{"qty":1,"jde__status":"SUCCESS"}')
      },
    })
    const send = createTypedSender(client, { requestBytesMax: 64, metadataBytesOverhead: 0 })
    const fields = { items: ['A'] }
    const pending = send(
      defineOperation({
        path: READ_OP.path,
        response: READ_OP.response,
        effect: 'read',
        encoding: 'fields',
        inputs: makeSchema(isObj, 'expected fields'),
      }),
      fields,
    )
    fields.items.push('B'.repeat(100))
    token.resolve('token')
    await pending
    expect(bodies).toEqual([expect.objectContaining({ items: ['A'] })])
  })

  it.each([NaN, Infinity, 0, -1, 1.5])(
    'rejects requestBytesMax %s at construction',
    (requestBytesMax) => {
      expect(() => createTypedSender({ invoke: async () => ({}) }, { requestBytesMax })).toThrow(
        JdeConfigurationError,
      )
    },
  )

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

  it.each([444, 401])(
    'recognizes HTTP %i before reading an oversized diagnostic',
    async (status) => {
      const onSessionExpired = vi.fn()
      const client = createAisRestClient({
        baseUrl: 'https://ais.example',
        auth: { mode: 'bearer', user: { userId: 'A' }, getAccessToken: () => 'token' },
        fetch: async () => new Response('{}', { status }),
        onSessionExpired,
      })
      await expect(
        createTypedSender(client)(limitedWrite, { item: 'A', qty: '1' }),
      ).rejects.toMatchObject({
        code: 'expired',
        dispatch: 'not-sent',
        status,
      })
      expect(onSessionExpired).toHaveBeenCalledTimes(1)
    },
  )

  it('enforces explicit byte limits through the expiry wrapper', async () => {
    const fetch = vi.fn(async () => new Response('{}'))
    const e1 = observeEnterpriseOneExpiry(
      connectAisRest({
        baseUrl: 'https://ais.example',
        auth: { mode: 'bearer', user: { userId: 'A' }, getAccessToken: () => 'token' },
        fetch,
      }),
      vi.fn(),
    )
    const send = createTypedSender(e1.client)
    await expect(send(limitedWrite, { item: 'A', qty: '1' })).rejects.toMatchObject({
      code: 'uncertain',
      dispatch: 'sent',
    })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(e1.client.supportsOrchestrationVersion).toBe(true)
  })

  it.each(['abort', 'timeout'])(
    'prevents late fetch after typed %s during bearer preparation',
    async (stop) => {
      vi.useFakeTimers()
      try {
        const token = Promise.withResolvers<string>()
        const controller = new AbortController()
        const fetch = vi.fn(async () => new Response('{}'))
        const client = createAisRestClient({
          baseUrl: 'https://ais.example',
          auth: { mode: 'bearer', user: { userId: 'A' }, getAccessToken: () => token.promise },
          fetch,
        })
        const send = createTypedSender(client, { timeoutMs: 10 })
        const pending = send(WRITE_OP, { item: 'A', qty: '1' }, controller.signal).catch((e) => e)
        if (stop === 'abort') {
          controller.abort()
        } else {
          await vi.advanceTimersByTimeAsync(10)
        }
        const error = await pending
        token.resolve('token')
        await vi.advanceTimersByTimeAsync(0)
        expect(fetch).not.toHaveBeenCalled()
        expect(error).toMatchObject({
          code: stop === 'abort' ? 'cancelled' : 'network',
          dispatch: 'not-sent',
        })
      } finally {
        vi.useRealTimers()
      }
    },
  )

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
    const err2 = await customSend(
      { ...WRITE_OP, path: 'v3/orchestrator/ADJUST_STOCK' },
      { item: 'A', qty: '1' },
    ).catch((e: unknown) => e)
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
  it.each(['switch', 'sign out'])(
    'blocks a write after %s during bearer preparation',
    async (change) => {
      const token = Promise.withResolvers<string>()
      const expected = { userId: 'A' }
      let live: IdentitySnapshot | undefined = expected
      const fetch = vi.fn(async () => new Response('{}'))
      const client = createAisRestClient({
        baseUrl: 'https://ais.example',
        auth: { mode: 'bearer', user: expected, getAccessToken: () => token.promise },
        fetch,
      })
      const send = withIdentity(createTypedSender(client), {
        expected,
        getCurrentIdentity: () => live,
      })
      const pending = send(WRITE_OP, { item: 'A', qty: '1' }).catch((e) => e)
      live = change === 'switch' ? { userId: 'B' } : undefined
      token.resolve('token')
      const error = await pending
      expect(fetch).not.toHaveBeenCalled()
      expect(error).toMatchObject({ code: live ? 'credentials' : 'expired', dispatch: 'not-sent' })
    },
  )

  it('refuses guarded operations without a dispatch barrier', async () => {
    const invoke = vi.fn(async () => ({ qty: 1, jde__status: 'SUCCESS' }))
    const send = withIdentity(createTypedSender({ invoke }), {
      expected: { userId: 'A' },
      getCurrentIdentity: () => ({ userId: 'A' }),
    })
    await expect(send(READ_OP, { item: 'A' })).rejects.toMatchObject({
      code: 'configuration',
      dispatch: 'not-sent',
    })
    expect(invoke).not.toHaveBeenCalled()
  })

  it('compares against the identity before an in-place session edit', async () => {
    const identity = { userId: 'A', roles: ['picker'] }
    let calls = 0
    const guarded = withIdentity(
      createTypedSender({
        invoke: async () => {
          calls++
          return { qty: 1, jde__status: 'SUCCESS' }
        },
      }),
      {
        expected: identity,
        getCurrentIdentity: () => identity,
      },
    )
    identity.userId = 'B'
    await expect(guarded(READ_OP, { item: 'A' })).rejects.toMatchObject({
      code: 'credentials',
      dispatch: 'not-sent',
    })
    identity.userId = 'A'
    identity.roles.push('admin')
    await expect(guarded(READ_OP, { item: 'A' })).rejects.toMatchObject({
      code: 'credentials',
      dispatch: 'not-sent',
    })
    expect(calls).toBe(0)
  })

  it('preserves atomic evidence and a frozen custom identity without structuredClone', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'structuredClone')
    Reflect.deleteProperty(globalThis, 'structuredClone')
    try {
      const send = createTypedSender({
        invoke: async () => ({ jde__status: 'ERROR', message: 'Adjustment rejected' }),
      })
      const operation = { ...WRITE_OP, partialCommit: () => false }
      await expect(send(operation, { item: 'A', qty: '1' })).rejects.toMatchObject({
        code: 'rejected',
        dispatch: 'sent',
      })
      const session = { userId: 'A', station: { id: 1 } }
      const guarded = withIdentity(send, {
        expected: session,
        getCurrentIdentity: () => session,
        isSameIdentity: (actual, expected) => {
          expect(Object.isFrozen(expected)).toBe(true)
          expect(Object.isFrozen(expected.station)).toBe(true)
          return actual.station.id === expected.station.id
        },
      })
      guarded.assertCurrent()
      session.station.id = 2
      expect(() => guarded.assertCurrent()).toThrow('Active EnterpriseOne identity changed')
    } finally {
      if (descriptor) {
        Object.defineProperty(globalThis, 'structuredClone', descriptor)
      }
    }
  })

  it('rejects non-JSON custom identity data at construction', () => {
    const send = createTypedSender({ invoke: async () => ({}) })
    for (const station of [1n, () => 1, new Map([['id', 1]])]) {
      const session = { userId: 'A', station }
      expect(() =>
        withIdentity(send, {
          expected: session,
          getCurrentIdentity: () => session,
          isSameIdentity: () => true,
        }),
      ).toThrow(JdeConfigurationError)
    }
  })

  it('snapshots nested identity values used by a custom comparator', () => {
    const session = { userId: 'A', station: { id: 1 } }
    const guarded = withIdentity(createTypedSender({ invoke: async () => ({}) }), {
      expected: session,
      getCurrentIdentity: () => session,
      isSameIdentity: (current, expected) => current.station.id === expected.station.id,
    })
    guarded.assertCurrent()
    session.station.id = 2
    expect(() => guarded.assertCurrent()).toThrow('Active EnterpriseOne identity changed')
  })

  it('blocks dispatch across await boundaries when identity expires, changes, or loses role', async () => {
    let dispatched = 0
    const client: OrchestrationClient = {
      supportsDispatchBarrier: true,
      invoke: async (_name, _payload, options) => {
        options?.beforeSend?.()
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
