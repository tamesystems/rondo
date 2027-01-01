import { defineOperation, jdeBrowseGrid, type StandardSchemaV1 } from '@tamesystems/jde-wire'
import { describe, expect, expectTypeOf, it, vi } from 'vite-plus/test'

import {
  createAisRestClient,
  type AisTokenSession,
  type FetchResponseLike,
  type OrchestrationClient,
} from './index.ts'
import { createTypedSender } from './typed-sender.ts'
import {
  createCorrelationRowMatcher,
  createRecoveryGridReconciler,
  createStrictRecoveryGridReconciler,
  type RecoveryGridReconciler,
} from './reconcile.ts'
import {
  runTransportConformance,
  type TransportConformanceFactory,
  type TransportScenarioKind,
} from './testing.ts'

function jsonReply(body: unknown, status = 200): FetchResponseLike {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: { get: () => null },
    text: async () => text,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  }
}

const ANY_SCHEMA: StandardSchemaV1<unknown, unknown> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (value: unknown) => ({ value }),
  },
}

const ADJUST_OP = defineOperation({
  path: 'orchestrator/ADJUST_INVENTORY',
  effect: 'mutation',
  encoding: 'tuples',
  inputs: ANY_SCHEMA,
  response: ANY_SCHEMA,
  recoveryGrids: [jdeBrowseGrid('F4111', [1])],
})

describe('createRecoveryGridReconciler', () => {
  it('returns confirmed when complete recovery grid contains a matching row', async () => {
    const client: OrchestrationClient = {
      invoke: async () => ({
        ServiceRequest1: {
          fs_DATABROWSE_F4111: {
            moreRecords: false,
            data: {
              gridData: {
                rowset: [{ F4111_DOC: '55100', F4111_LITM: 'WIDGET' }],
                summary: { records: 1 },
              },
            },
          },
        },
      }),
    }

    const reconciler = createRecoveryGridReconciler<
      { readonly doc: string },
      { readonly doc: string }
    >({
      operation: ADJUST_OP,
      client,
      orchestration: 'READ_CARDEX',
      buildPayload: (p) => ({ inputs: [{ name: 'doc', value: p.doc }] }),
      match: (rows, payload) => {
        const hit = rows.find(
          (row) => (row as Record<string, unknown>)['F4111_DOC'] === payload.doc,
        )
        return hit !== undefined
          ? { matched: true, evidence: { doc: payload.doc }, message: 'Found in F4111' }
          : { matched: false }
      },
    })

    const result = await reconciler({ payload: { doc: '55100' } })
    expect(result).toEqual({
      verdict: 'confirmed',
      evidence: { doc: '55100' },
      message: 'Found in F4111',
    })
  })

  it('returns unknown when a direct rowset hides a matching nested record', async () => {
    const reconciler = createRecoveryGridReconciler({
      operation: ADJUST_OP,
      query: async () => ({
        ServiceRequest1: {
          fs_DATABROWSE_F4111: { rowset: [], data: { gridData: { rowset: [{ id: 7 }] } } },
        },
      }),
      match: (rows) => rows.some((row) => (row as { id: number }).id === 7),
    })
    expect((await reconciler({ payload: {} })).verdict).toBe('unknown')
  })

  it('returns absent ONLY when all recovery grids are complete and no row matches', async () => {
    const reconciler = createRecoveryGridReconciler<{ readonly doc: string }>({
      operation: ADJUST_OP,
      query: async () => ({
        ServiceRequest1: {
          fs_DATABROWSE_F4111: {
            moreRecords: false,
            data: {
              gridData: {
                rowset: [{ F4111_DOC: '99999' }],
                summary: { records: 1 },
              },
            },
          },
        },
      }),
      match: (rows, payload) =>
        rows.some((row) => (row as Record<string, unknown>)['F4111_DOC'] === payload.doc),
    })

    expect(await reconciler({ payload: { doc: '55100' } })).toEqual({ verdict: 'absent' })
  })

  it('returns unknown (never absent) on moreRecords: true, summary.records mismatch, or query error', async () => {
    const truncated = createRecoveryGridReconciler<{ readonly doc: string }>({
      operation: ADJUST_OP,
      query: async () => ({
        ServiceRequest1: {
          fs_DATABROWSE_F4111: {
            moreRecords: true,
            data: { gridData: { rowset: [], summary: { records: 0 } } },
          },
        },
      }),
      match: () => false,
    })
    expect((await truncated({ payload: { doc: '1' } })).verdict).toBe('unknown')

    const mismatchedCount = createRecoveryGridReconciler<{ readonly doc: string }>({
      operation: ADJUST_OP,
      query: async () => ({
        ServiceRequest1: {
          fs_DATABROWSE_F4111: {
            moreRecords: false,
            data: { gridData: { rowset: [], summary: { records: 3 } } },
          },
        },
      }),
      match: () => false,
    })
    expect((await mismatchedCount({ payload: { doc: '1' } })).verdict).toBe('unknown')

    const failedQuery = createRecoveryGridReconciler<{ readonly doc: string }>({
      operation: ADJUST_OP,
      query: async () => {
        throw new Error('network lost')
      },
      match: () => false,
    })
    const netResult = await failedQuery({ payload: { doc: '1' } })
    expect(netResult.verdict).toBe('unknown')
    expect(netResult.message).toBe('network lost')

    const noGrids = createRecoveryGridReconciler({
      query: async () => ({}),
      match: () => false,
    })
    expect((await noGrids({ payload: {} })).verdict).toBe('unknown')
  })

  it('dispatches typed reads and refuses a mutation before send', async () => {
    const invoke = vi.fn(async () => ({ fs_DATABROWSE_F4111: { rowset: [] } }))
    const send = createTypedSender({ invoke })
    const options = {
      operation: ADJUST_OP,
      send,
      buildInput: (payload: unknown) => payload,
      match: () => false,
    }
    const record = { payload: { doc: 'A' } }
    const read = createRecoveryGridReconciler({
      ...options,
      readOperation: { ...ADJUST_OP, effect: 'read' },
    })
    expect((await read(record)).verdict).toBe('absent')
    const mutation = createRecoveryGridReconciler({ ...options, readOperation: ADJUST_OP })
    const result = await mutation(record)
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(result.verdict).toBe('unknown')
  })

  it('invokes the raw orchestration with read intent', async () => {
    const invoke = vi.fn(async () => ({ fs_DATABROWSE_F4111: { rowset: [] } }))
    const reconcile = createRecoveryGridReconciler({
      operation: ADJUST_OP,
      client: { invoke },
      orchestration: 'READ_CARDEX',
      buildPayload: () => ({}),
      match: () => false,
    })
    expect((await reconcile({ payload: {} })).verdict).toBe('absent')
    expect(invoke).toHaveBeenCalledWith('READ_CARDEX', {}, { mode: 'read' })
  })

  it('returns unknown when both the root and service contain the requested grid', async () => {
    const reconcile = createRecoveryGridReconciler({
      operation: ADJUST_OP,
      query: async () => ({
        fs_DATABROWSE_F4111: { rowset: [{ doc: 'A' }] },
        ServiceRequest1: { fs_DATABROWSE_F4111: { rowset: [] } },
      }),
      match: (rows) => rows.some((row) => (row as { doc: string }).doc === 'A'),
    })
    expect((await reconcile({ payload: {} })).verdict).toBe('unknown')
  })

  it.each([
    ['promise', Promise.resolve(false)],
    ['empty object', {}],
    ['string', 'false'],
    ['string-valued matched', { matched: 'false' }],
    ['inherited matched', Object.create({ matched: true })],
  ])('returns unknown for a malformed matcher result (%s)', async (_label, decision) => {
    const reconcile = createRecoveryGridReconciler({
      operation: ADJUST_OP,
      query: async () => ({ fs_DATABROWSE_F4111: { rowset: [] } }),
      match: () => decision as boolean,
    })
    expect((await reconcile({ payload: {} })).verdict).toBe('unknown')
  })

  it('returns unknown when the matcher reports missing key fields', async () => {
    const reconcile = createRecoveryGridReconciler({
      operation: ADJUST_OP,
      query: async () => ({ fs_DATABROWSE_F4111: { rowset: [{}] } }),
      match: () => ({ matched: 'inconclusive', message: 'Missing document number' }),
    })
    expect(await reconcile({ payload: {} })).toEqual({
      verdict: 'unknown',
      message: 'Missing document number',
    })
  })

  it.each([
    { form: 'fs_DATABROWSE_F4111', services: [] },
    { form: 'fs_DATABROWSE_F4111', services: [1, 0] },
    { form: 'fs_DATABROWSE_F4111', services: [1.5] },
    { form: 'fs_DATABROWSE_F4111', services: ['1'] },
    { form: 'fs_DATABROWSE_', services: [1] },
    { form: 'F4111', services: [1] },
    { form: 'fs_DATABROWSE_F4 111', services: [1] },
  ])('refuses a malformed descriptor before querying ($form, $services)', async (grid) => {
    const query = vi.fn(async () => ({ jde__status: 'ERROR' }))
    const reconcile = createRecoveryGridReconciler({
      recoveryGrids: JSON.parse(JSON.stringify([grid])),
      query,
      match: () => false,
    })
    const result = await reconcile({ payload: {} })
    expect(query).not.toHaveBeenCalled()
    expect(result.verdict).toBe('unknown')
  })

  it.each([[null], [[]], [1], [new Date(0)]])(
    'returns unknown for a non-record row (%j)',
    async (row) => {
      const reconcile = createRecoveryGridReconciler({
        operation: ADJUST_OP,
        query: async () => ({ fs_DATABROWSE_F4111: { rowset: [row] } }),
        match: (rows) => rows.some((item) => (item as { doc?: string } | null)?.doc === 'A'),
      })
      expect((await reconcile({ payload: {} })).verdict).toBe('unknown')
    },
  )

  it('returns unknown when the rejected query has unreadable diagnostics', async () => {
    const reconcile = createRecoveryGridReconciler({
      operation: ADJUST_OP,
      query: async () => {
        throw {
          get message() {
            throw new Error('Unreadable diagnostic')
          },
        }
      },
      match: () => false,
    })
    expect((await reconcile({ payload: {} })).verdict).toBe('unknown')
  })

  it('is structurally compatible with durable-effects Reconciler', () => {
    type DurableEffectsReconciler<P, E> = (
      record: { readonly payload: P; readonly scopeKey: string; readonly attemptId: string },
      signal?: { readonly aborted: boolean; readonly reason?: unknown },
    ) => Promise<{
      readonly verdict: 'confirmed' | 'absent' | 'unknown'
      readonly evidence?: E | undefined
      readonly message?: string | undefined
    }>

    expectTypeOf<RecoveryGridReconciler<{ readonly id: string }, string>>().toExtend<
      DurableEffectsReconciler<{ readonly id: string }, string>
    >()
  })
})

describe('createStrictRecoveryGridReconciler and createCorrelationRowMatcher', () => {
  const F = 'fs_DATABROWSE_F4111'
  const grid = (...rowset: unknown[]) => ({
    [F]: { rowset, summary: { records: rowset.length, moreRecords: false } },
  })

  it('requires explicit completeness evidence for absence and rejects pagination cursors and invalid policies', async () => {
    const strictRec = createStrictRecoveryGridReconciler({
      operation: ADJUST_OP,
      query: async () => ({ [F]: { rowset: [] } }),
      match: () => false,
    })
    expect((await strictRec({ payload: {} })).verdict).toBe('unknown')

    const cursorRec = createStrictRecoveryGridReconciler({
      operation: ADJUST_OP,
      query: async () => ({
        [F]: { rowset: [], summary: { records: 0, moreRecords: false }, nextPageLink: '/p2' },
      }),
      match: () => false,
    })
    expect((await cursorRec({ payload: {} })).verdict).toBe('unknown')

    const completeRec = createRecoveryGridReconciler({
      operation: ADJUST_OP,
      completenessPolicy: 'strict',
      query: async () => grid(),
      match: () => false,
    })
    expect(await completeRec({ payload: {} })).toEqual({ verdict: 'absent' })

    const querySpy = vi.fn(async () => grid())
    const badPolicy = createRecoveryGridReconciler({
      operation: ADJUST_OP,
      completenessPolicy: 'lenient' as 'strict',
      query: querySpy,
      match: () => false,
    })
    expect((await badPolicy({ payload: {} })).verdict).toBe('unknown')
    expect(querySpy).not.toHaveBeenCalled()
  })

  it('supports unknown and ReconcileResult matcher outcomes and rejects contradictory decisions', async () => {
    const unknownStr = createStrictRecoveryGridReconciler({
      operation: ADJUST_OP,
      query: async () => grid(),
      match: () => 'unknown',
    })
    expect(await unknownStr({ payload: {} })).toEqual({ verdict: 'unknown' })

    const withAmbiguity = createStrictRecoveryGridReconciler({
      operation: ADJUST_OP,
      query: async () => grid({ id: 1 }, { id: 2 }),
      match: () => ({
        verdict: 'unknown',
        ambiguity: { kind: 'multiple-matches', candidateCount: 2 },
        message: 'Two rows matched.',
        evidence: { count: 2 },
      }),
    })
    expect(await withAmbiguity({ payload: {} })).toEqual({
      verdict: 'unknown',
      ambiguity: { kind: 'multiple-matches', candidateCount: 2 },
      message: 'Two rows matched.',
      evidence: { count: 2 },
    })

    for (const contradictory of [
      { matched: true, ambiguity: { kind: 'multiple-matches' as const } },
      { verdict: 'confirmed' as const, ambiguity: { kind: 'missing-fields' as const } },
      { matched: true, verdict: 'confirmed' as const },
      { verdict: 'invalid' as 'unknown' },
    ]) {
      const rec = createStrictRecoveryGridReconciler({
        operation: ADJUST_OP,
        query: async () => grid(),
        match: () => contradictory as unknown as 'unknown',
      })
      expect((await rec({ payload: {} })).verdict).toBe('unknown')
    }
  })

  it('validates raw responses before typed response schemas and requires verbatim recovery rows', async () => {
    const readOp = defineOperation({
      path: 'orchestrator/READ_F4111',
      effect: 'read',
      encoding: 'tuples',
      inputs: ANY_SCHEMA,
      response: {
        '~standard': {
          version: 1,
          vendor: 'test',
          validate: (raw: unknown) => {
            const form = (raw as Record<string, { rowset: unknown[] }>)[F]
            return { value: { [F]: { rowset: structuredClone(form?.rowset ?? []) } } }
          },
        },
      },
      recoveryGrids: [jdeBrowseGrid('F4111', [1])],
    })

    // Passing pass-through/cloned rows when raw reply is complete succeeds even if schema drops summary
    const okSend = createTypedSender({
      invoke: async () => grid({ ref: 'R1', item: 'A' }),
    })
    const okRec = createStrictRecoveryGridReconciler<{ ref: string; item: string }>({
      recoveryGrids: [jdeBrowseGrid('F4111', [1])],
      send: okSend,
      readOperation: readOp,
      buildInput: (p) => p,
      match: createCorrelationRowMatcher({
        correlationPolicy: 'strict',
        correlationField: 'ref',
        correlationKey: (p) => p.ref,
        matchesTuple: (r, p) => (r as { item?: unknown }).item === p.item,
      }),
    })
    expect(await okRec({ payload: { ref: 'R1', item: 'A' } })).toEqual({ verdict: 'confirmed' })

    // Stripping moreRecords: true in the schema cannot hide truncation
    const truncatedSend = createTypedSender({
      invoke: async () => ({
        [F]: { rowset: [], summary: { records: 0, moreRecords: true } },
      }),
    })
    const truncatedRec = createStrictRecoveryGridReconciler({
      recoveryGrids: [jdeBrowseGrid('F4111', [1])],
      send: truncatedSend,
      readOperation: readOp,
      buildInput: (p) => p,
      match: () => false,
    })
    expect((await truncatedRec({ payload: {} })).verdict).toBe('unknown')

    // Schema that strips or transforms a row field fails closed
    const strippingOp = defineOperation({
      ...readOp,
      response: {
        '~standard': {
          version: 1,
          vendor: 'test',
          validate: () => ({ value: { [F]: { rowset: [{ item: 'A' }] } } }),
        },
      },
    })
    const strippingRec = createStrictRecoveryGridReconciler({
      recoveryGrids: [jdeBrowseGrid('F4111', [1])],
      send: okSend,
      readOperation: strippingOp,
      buildInput: (p) => p,
      match: () => false,
    })
    expect((await strippingRec({ payload: {} })).verdict).toBe('unknown')

    // In-place mutating response schema cannot hide a correlation key conflict
    const inPlaceMutatingOp = defineOperation({
      path: 'orchestrator/READ_F4111',
      effect: 'read',
      encoding: 'tuples',
      inputs: ANY_SCHEMA,
      recoveryGrids: [jdeBrowseGrid('F4111', [1])],
      response: {
        '~standard': {
          version: 1,
          vendor: 'test',
          validate: (raw: unknown) => {
            const row = (raw as Record<string, { rowset: { ref: string }[] }>)[F]!.rowset[0]!
            row.ref = row.ref.toLowerCase()
            return { value: raw }
          },
        },
      },
    })
    const conflictSend = createTypedSender({
      invoke: async () => grid({ ref: 'R1', item: 'B' }),
    })
    const inPlaceMutatingRec = createStrictRecoveryGridReconciler<{ ref: string; item: string }>({
      recoveryGrids: [jdeBrowseGrid('F4111', [1])],
      send: conflictSend,
      readOperation: inPlaceMutatingOp,
      buildInput: (p) => p,
      match: createCorrelationRowMatcher({
        correlationPolicy: 'strict',
        correlationField: 'ref',
        correlationKey: (p) => p.ref,
        matchesTuple: (r, p) => (r as { item?: unknown }).item === p.item,
      }),
    })
    expect((await inPlaceMutatingRec({ payload: { ref: 'R1', item: 'A' } })).verdict).toBe(
      'unknown',
    )
  })

  it('enforces all createCorrelationRowMatcher precedence rules under strict and disambiguate policies', () => {
    type Payload = { readonly ref: string; readonly item: string }
    const makeMatcher = (policy: 'strict' | 'disambiguate') =>
      createCorrelationRowMatcher<Payload>({
        correlationPolicy: policy,
        correlationField: 'ref',
        correlationKey: (p) => p.ref,
        matchesTuple: (row, p) => {
          const item = (row as { item?: unknown }).item
          if (item === undefined) {
            return 'unknown'
          }
          return item === p.item
        },
      })
    const strictMatch = makeMatcher('strict')
    const disambiguateMatch = makeMatcher('disambiguate')
    const payload: Payload = { ref: 'R1', item: 'A' }

    // 1. Unusable expected key or invalid config -> unknown
    expect(strictMatch([], { ref: '  ', item: 'A' })).toEqual({
      matched: 'unknown',
      ambiguity: { kind: 'missing-correlation-key' },
    })
    expect(
      createCorrelationRowMatcher<Payload>({
        correlationPolicy: 'other' as 'strict',
        correlationField: 'ref',
        correlationKey: (p) => p.ref,
        matchesTuple: () => true,
      })([], payload),
    ).toEqual({ matched: 'unknown', ambiguity: { kind: 'missing-correlation-key' } })

    // 2. Duplicate correlation key -> unknown (duplicate-correlation-key), even with contradictory cell wrapper on another column
    expect(
      strictMatch(
        [
          { ref: 'R1', item: { value: 'A', internalValue: 'X' } },
          { ref: 'R1', item: 'B' },
        ],
        payload,
      ),
    ).toEqual({
      matched: 'unknown',
      ambiguity: { kind: 'duplicate-correlation-key', candidateCount: 2 },
    })

    // 3. JDE cell wrapper unwrapping and contradiction detection
    expect(
      strictMatch(
        [
          {
            ref: { value: 'R1', internalValue: 'R1' },
            item: 'A',
            qty: { value: 1.5, internalValue: 1.5 },
          },
        ],
        payload,
      ),
    ).toEqual({ matched: true })
    expect(
      strictMatch([{ ref: { value: 'R1', internalValue: 'R2' }, item: 'A' }], payload),
    ).toEqual({ matched: 'unknown' })
    expect(strictMatch([{ ref: 'R2', item: { value: 'A', internalValue: 'B' } }], payload)).toEqual(
      { matched: 'unknown' },
    )

    // 4. Unique matching key: confirmed on tuple match, unknown on mismatch or missing fields
    expect(strictMatch([{ ref: 'R1', item: 'A' }], payload)).toEqual({ matched: true })
    expect(strictMatch([{ ref: 'R1', item: 'B' }], payload)).toMatchObject({ matched: 'unknown' })
    expect(strictMatch([{ ref: 'R1' }], payload)).toEqual({
      matched: 'unknown',
      ambiguity: { kind: 'missing-fields' },
    })

    // 5. Multiple business matches or missing fields -> unknown
    expect(
      disambiguateMatch(
        [
          { ref: '', item: 'A' },
          { ref: '', item: 'A' },
        ],
        payload,
      ),
    ).toEqual({
      matched: 'unknown',
      ambiguity: { kind: 'multiple-matches', candidateCount: 2 },
    })
    expect(strictMatch([{ ref: 'R2' }], payload)).toEqual({
      matched: 'unknown',
      ambiguity: { kind: 'missing-fields' },
    })

    // 6. Business match with different correlation key -> unknown
    expect(strictMatch([{ ref: 'R2', item: 'A' }], payload)).toMatchObject({ matched: 'unknown' })

    // 7. Single blank-key business match: unknown under strict, confirmed under disambiguate
    expect(strictMatch([{ item: 'A' }], payload)).toEqual({
      matched: 'unknown',
      ambiguity: { kind: 'missing-correlation-key', candidateCount: 1 },
    })
    expect(disambiguateMatch([{ item: 'A' }], payload)).toEqual({ matched: true })

    // 8. No match -> absent
    expect(strictMatch([{ ref: 'R2', item: 'B' }], payload)).toEqual({ matched: false })
    expect(strictMatch([], payload)).toEqual({ matched: false })
  })
})

const CONFORMANCE_SESSION: AisTokenSession = {
  version: 1,
  endpoint: 'https://ais.example.com/jderest',
  deviceName: 'conformance-device',
  token: 'tok-conformance',
  user: { userId: 'JDE_OPERATOR', environment: 'JDV920', role: 'WAREHOUSE' },
}

const createAisRestConformanceFixture: TransportConformanceFactory = (
  scenario: TransportScenarioKind,
) => {
  let dispatches = 0
  const client = createAisRestClient({
    auth: { mode: 'token', session: CONFORMANCE_SESSION },
    timeoutMs: scenario === 'timeout' ? 15 : 5_000,
    fetch: async () => {
      dispatches += 1
      switch (scenario) {
        case 'dropped':
          throw new TypeError('connection reset by peer')
        case 'timeout':
          return new Promise<FetchResponseLike>(() => undefined)
        case 'http-444':
          return jsonReply({ message: 'Session Expired' }, 444)
        case 'expired-body':
          return jsonReply({ message: 'Invalid Token' }, 200)
        case 'malformed-sibling':
          return jsonReply({
            ServiceRequest1: {
              forms: [
                {
                  fs_P4114_W4114A: { errors: [] },
                  fs_P4114_W4114B: { errors: [{ DESC: 'Sibling form failed' }] },
                },
              ],
            },
          })
        case 'truncated-grid':
          return jsonReply({
            ServiceRequest1: {
              fs_DATABROWSE_F41021: {
                moreRecords: true,
                data: {
                  gridData: {
                    rowset: [{ F41021_LITM: 'OTHER' }],
                    summary: { records: 1 },
                  },
                },
              },
            },
          })
        case 'confirmed-read':
          return jsonReply({ jde__status: 'SUCCESS', ok: true })
        case 'confirmed-mutation':
          return jsonReply({
            ServiceRequest1: {
              forms: [{ fs_P4114_W4114A: { errors: [] } }],
            },
          })
      }
    },
  })

  return {
    client,
    dispatchCount: () => dispatches,
    capabilities: ['orchestrator', 'dataservice'],
  }
}

runTransportConformance('createAisRestClient', createAisRestConformanceFixture, { describe, it })

describe('runTransportConformance standalone summary mode', () => {
  it('executes all conformance cases sequentially and returns a summary', async () => {
    const summary = await runTransportConformance(
      'createAisRestClient',
      createAisRestConformanceFixture,
    )
    expect(summary.suiteName).toBe('createAisRestClient')
    expect(summary.passed).toBe(8)
    expect(summary.caseNames).toHaveLength(8)
  })
})
