import { describe, expect, it } from 'vite-plus/test'

import {
  buildFlowStepTimingsMap,
  buildSampleContractPayload,
  captureGoldenTrace,
  isRecordedGoldenTrace,
  parseGoldenTraceJson,
  parseOrchestrationMetadata,
  sanitizeTracePayload,
  serializeGoldenTraceJson,
  validateAndSimulateContract,
} from './index.ts'

describe('golden-trace capture, serialization, and secret redaction', () => {
  it('recursively redacts sensitive credential, token, and PII keys', () => {
    const sanitized = sanitizeTracePayload({
      branchPlant: '   M30',
      password: 'hunter2',
      api_key: 'live-key-123',
      nested: {
        authorization: 'Bearer eyJhbGciOi',
        clientSecret: 's3cr3t',
        safeField: 'ITEM-210',
        entries: [{ bearerToken: 'tok-99', privateKey: 'pem', quantity: 5 }],
      },
      employeeSsn: '123-45-6789',
    })

    expect(sanitized['branchPlant']).toBe('   M30')
    expect(sanitized['password']).toBe('[REDACTED]')
    expect(sanitized['api_key']).toBe('[REDACTED]')
    expect(sanitized['employeeSsn']).toBe('[REDACTED]')
    const nested = sanitized['nested'] as Record<string, unknown>
    expect(nested['authorization']).toBe('[REDACTED]')
    expect(nested['clientSecret']).toBe('[REDACTED]')
    expect(nested['safeField']).toBe('ITEM-210')
    const entries = nested['entries'] as Record<string, unknown>[]
    expect(entries[0]).toEqual({
      bearerToken: '[REDACTED]',
      privateKey: '[REDACTED]',
      quantity: 5,
    })
  })

  it('captures spans, flags bottlenecks, redacts step resolvedInputs, and round-trips JSON', () => {
    const doc = parseOrchestrationMetadata(
      {
        name: 'ORCH_AuthDispatch',
        inputTypes: [
          { name: 'ItemNumber', type: 'String', required: true },
          { name: 'apiToken', type: 'String', required: true },
        ],
        orchestrationSteps: [
          {
            id: 'step_lookup',
            name: 'Read Item',
            type: 'DataRequest',
            transformations: [{ input: 'LITM', mapFrom: 'ItemNumber' }],
          },
          {
            id: 'step_post',
            name: 'Call Partner API',
            type: 'Connector',
            transformations: [{ input: 'authToken', mapFrom: 'apiToken' }],
          },
        ],
      },
      { omwObjectName: 'ORCH_AUTH_1' },
    )

    const trace = captureGoldenTrace(
      doc,
      { ItemNumber: '210', apiToken: 'super-secret-bearer' },
      {
        environment: 'JPY920',
        capturedAt: '2026-12-13T12:00:00.000Z',
        measuredStepMs: { step_lookup: 18, step_post: 520 },
      },
    )

    expect(trace.status).toBe('ok')
    expect(trace.environment).toBe('JPY920')
    expect(trace.totalDurationMs).toBe(538)
    expect(trace.payload['apiToken']).toBe('[REDACTED]')
    expect(trace.payload['ItemNumber']).toBe('210')
    expect(trace.spans[0]?.bottleneck).toBe(false)
    expect(trace.spans[1]?.bottleneck).toBe(true)
    expect(trace.spans[1]?.resolvedInputs['authToken']).toBe('[REDACTED]')

    const stepKeys: readonly string[] = ['key_lookup', 'key_post']
    const timings = buildFlowStepTimingsMap(trace, stepKeys)
    expect(timings.get('key_post')).toEqual({
      durationMs: 520,
      status: 'ok',
      bottleneck: true,
    })
    expect(timings.has('step_post')).toBe(false)

    const json = serializeGoldenTraceJson(trace)
    expect(json).not.toContain('super-secret-bearer')
    const parsed = parseGoldenTraceJson(json)
    expect(parsed).toEqual({ ok: true, trace })
  })

  it('marks trace status as error when a step fails and rejects invalid trace JSON', () => {
    const doc = parseOrchestrationMetadata(
      {
        name: 'ORCH_Single',
        orchestrationSteps: [{ id: 's1', name: 'Run Form', type: 'FormRequest' }],
      },
      { omwObjectName: 'ORCH_S_1' },
    )
    const trace = captureGoldenTrace(doc, {}, { failedStepId: 's1' })
    expect(trace.status).toBe('error')
    expect(trace.spans[0]?.status).toBe('error')

    expect(parseGoldenTraceJson('not-json').ok).toBe(false)
    expect(parseGoldenTraceJson(JSON.stringify({ schemaVersion: 2, spans: [] })).ok).toBe(false)
  })

  it('enforces recorded vs synthetic provenance and rejects fabricated empty recorded traces', () => {
    const doc = parseOrchestrationMetadata(
      {
        name: 'ORCH_Evidence',
        orchestrationSteps: [
          { id: 's1', name: 'Pause Wait', type: 'Pause' },
          { id: 's2', name: 'Run Form', type: 'ServiceRequest', subType: 'FORM_REQUEST' },
        ],
      },
      { omwObjectName: 'ORCH_EV_1' },
    )

    const synthetic = captureGoldenTrace(doc, { Item: '210' })
    expect(synthetic.provenance).toBe('synthetic')
    expect(isRecordedGoldenTrace(synthetic)).toBe(false)

    expect(() => captureGoldenTrace(doc, { Item: '210' }, { provenance: 'recorded' })).toThrow(
      /observedResponse/i,
    )
    expect(() =>
      captureGoldenTrace(doc, { Item: '210' }, { provenance: 'recorded', observedResponse: {} }),
    ).toThrow(/observedResponse/i)

    const recorded = captureGoldenTrace(
      doc,
      { Item: '210' },
      {
        provenance: 'recorded',
        observedResponse: { jde__status: 'SUCCESS', docNumber: '9001', apiToken: 'secret-tok' },
      },
    )
    expect(recorded.provenance).toBe('recorded')
    expect(isRecordedGoldenTrace(recorded)).toBe(true)
    expect(recorded.observedResponse).toEqual({
      jde__status: 'SUCCESS',
      docNumber: '9001',
      apiToken: '[REDACTED]',
    })

    const json = serializeGoldenTraceJson(recorded)
    expect(json).not.toContain('secret-tok')
    expect(parseGoldenTraceJson(json)).toEqual({ ok: true, trace: recorded })

    // Reject a recorded fixture whose observedResponse is empty or omitted
    expect(
      parseGoldenTraceJson(
        JSON.stringify({
          schemaVersion: 1,
          provenance: 'recorded',
          observedResponse: {},
          spans: [],
        }),
      ).ok,
    ).toBe(false)
    expect(
      parseGoldenTraceJson(JSON.stringify({ schemaVersion: 1, provenance: 'recorded', spans: [] }))
        .ok,
    ).toBe(false)
  })
})

function orchestration(metadata: Record<string, unknown>) {
  return parseOrchestrationMetadata(metadata, { omwObjectName: 'ORCH_TEST' })
}

const twoSteps = orchestration({
  steps: [
    { id: 'one', type: 'Notification' },
    { id: 'two', type: 'Pause' },
  ],
})

describe('trace fixture boundaries', () => {
  it('redacts renamed sensitive inputs and defaults without changing the dry run', () => {
    const doc = orchestration({
      inputs: [{ name: 'apiToken' }],
      steps: [
        {
          type: 'Notification',
          transformations: [
            { input: 'apiToken', output: 'arg' },
            { input: 'apiToken', output: 'value' },
            { input: 'password', output: 'fallback', defaultValue: 'SAMPLE_PRIVATE' },
            { input: 'nested', output: 'copy' },
          ],
        },
      ],
    })
    const payload = { apiToken: 'SAMPLE_PRIVATE', nested: { cookie: 'SAMPLE_PRIVATE', ok: 1 } }
    const trace = captureGoldenTrace(doc, payload)
    expect(trace.spans[0]?.resolvedInputs).toEqual({
      arg: '[REDACTED]',
      value: '[REDACTED]',
      fallback: '[REDACTED]',
      copy: { cookie: '[REDACTED]', ok: 1 },
    })
    expect(serializeGoldenTraceJson(trace)).not.toContain('SAMPLE_PRIVATE')
    expect(
      validateAndSimulateContract(doc, payload, {}, () => undefined).trace[0]?.resolvedInputs[
        'arg'
      ],
    ).toBe('SAMPLE_PRIVATE')
  })

  it('filters cookie, email and credential key variants at every depth', () => {
    expect(
      sanitizeTracePayload({
        cookie: 'DEMO',
        email: 'person@example.test',
        rows: [
          {
            'X-API-Key': 'SAMPLE_PRIVATE',
            'private-key': 'DEMO',
            client_credentials: 'DEMO',
            safe: 0,
          },
        ],
      }),
    ).toEqual({
      cookie: '[REDACTED]',
      email: '[REDACTED]',
      rows: [
        {
          'X-API-Key': '[REDACTED]',
          'private-key': '[REDACTED]',
          client_credentials: '[REDACTED]',
          safe: 0,
        },
      ],
    })
  })

  it('sanitizes complete fixtures on import and again on direct export', () => {
    const base = captureGoldenTrace(twoSteps, {})
    const fixture = {
      ...base,
      payload: { password: 'SAMPLE_PRIVATE' },
      observedResponse: { 'X-API-Key': 'SAMPLE_PRIVATE' },
      debug: 'SAMPLE_PRIVATE',
      spans: base.spans.map((span) => ({
        ...span,
        extra: 'SAMPLE_PRIVATE',
        resolvedInputs: { authorization: 'SAMPLE_PRIVATE', id: '001' },
      })),
    }
    const parsed = parseGoldenTraceJson(JSON.stringify(fixture))
    expect(parsed.ok).toBe(true)
    expect(JSON.stringify(parsed)).not.toContain('SAMPLE_PRIVATE')
    const exported = serializeGoldenTraceJson(fixture)
    expect(exported).not.toContain('SAMPLE_PRIVATE')
    expect(exported).toContain('001')
    expect(parseGoldenTraceJson(exported)).toEqual(parsed)
  })

  it('requires complete trace and span fields and supports omitted provenance', () => {
    const trace = captureGoldenTrace(twoSteps, {})
    const span = trace.spans[0]
    expect(parseGoldenTraceJson(JSON.stringify({ ...trace, provenance: undefined }))).toEqual({
      ok: true,
      trace,
    })
    const invalid = [
      { schemaVersion: 1, spans: [], payload: { password: 'SAMPLE_PRIVATE' } },
      { schemaVersion: 1, spans: [null] },
      { ...trace, spans: [null] },
      ...Object.keys(trace)
        .filter((k) => k !== 'provenance' && k !== 'pathSource')
        .map((k) => ({ ...trace, [k]: undefined })),
      ...Object.keys(span!)
        .filter((k) => k !== 'timingSource')
        .map((k) => ({ ...trace, spans: [{ ...span, [k]: undefined }, trace.spans[1]] })),
      { ...trace, status: 'unknown' },
      { ...trace, payload: [] },
      { ...trace, observedResponse: [] },
      { ...trace, totalDurationMs: -1 },
      { ...trace, totalDurationMs: trace.totalDurationMs + 1 },
      { ...trace, pathSource: 'observed' },
      { ...trace, pathSource: 'unresolved' },
      { ...trace, spans: [{ ...span, timingSource: 'skipped' }, trace.spans[1]] },
      { ...trace, spans: [{ ...span, status: 'skipped' }, trace.spans[1]] },
      { ...trace, observedResponse: { jde__status: 'ERROR' } },
      { ...trace, spans: [{ ...span, timingSource: 'other' }, trace.spans[1]] },
      { ...trace, spans: [{ ...span, durationMs: '5' }] },
      { ...trace, spans: [{ ...span, status: 'unknown' }] },
      { ...trace, spans: [{ ...span, resolvedInputs: null }] },
    ]
    expect(invalid.filter((item) => parseGoldenTraceJson(JSON.stringify(item)).ok)).toEqual([])
  })

  it('rejects non-JSON evidence before recording or exporting it', () => {
    for (const answer of [undefined, NaN, Infinity, () => 1, [undefined], new Date()]) {
      const options = { provenance: 'recorded' as const, observedResponse: { answer } }
      expect(() => captureGoldenTrace(twoSteps, {}, options)).toThrow(/JSON/)
      const fixture = { ...captureGoldenTrace(twoSteps, {}), ...options }
      expect(isRecordedGoldenTrace(fixture)).toBe(false)
      expect(() => serializeGoldenTraceJson(fixture)).toThrow(/JSON/)
    }
  })

  it('bounds recursion and accepts shared acyclic values', () => {
    const cycle: Record<string, unknown> = {}
    cycle['self'] = cycle
    let deep = {}
    for (let i = 0; i < 100; i++) {
      deep = { child: deep }
    }
    expect(() => sanitizeTracePayload(cycle)).toThrow(/depth|cyclic/i)
    expect(() => sanitizeTracePayload(deep)).toThrow(/depth/i)
    const shared = { id: 1 }
    expect(sanitizeTracePayload({ a: shared, b: shared })).toEqual({ a: { id: 1 }, b: { id: 1 } })
  })

  it('rejects duplicate timing keys', () => {
    expect(() => buildFlowStepTimingsMap(captureGoldenTrace(twoSteps, {}), ['k', 'k'])).toThrow(
      /duplicate/i,
    )
  })
})

describe('observed outcomes and simulated paths', () => {
  it('keeps an observed ERROR distinct from simulated steps and estimates', () => {
    const trace = captureGoldenTrace(
      twoSteps,
      {},
      { observedResponse: { jde__status: 'ERROR' }, measuredStepMs: { one: 12 } },
    )
    expect(trace).toMatchObject({ status: 'error', pathSource: 'simulated' })
    expect(trace.spans).toMatchObject([
      { durationMs: 12, timingSource: 'measured' },
      { timingSource: 'estimated' },
    ])
    expect(parseGoldenTraceJson(serializeGoldenTraceJson(trace))).toEqual({ ok: true, trace })
  })

  it('marks an unselected failure path unresolved and skips steps after failure', () => {
    const doc = orchestration({
      steps: [
        {
          id: 'r',
          type: 'Rule',
          trueActions: [{ id: 'a', type: 'Pause' }],
          falseActions: [{ id: 'b', type: 'Pause' }],
        },
      ],
    })
    const unresolved = captureGoldenTrace(doc, {}, { failedStepId: 'b' })
    expect(unresolved).toMatchObject({ status: 'error', pathSource: 'unresolved' })
    expect(unresolved.spans.map((s) => s.status)).toEqual(['skipped', 'skipped'])
    const failed = captureGoldenTrace(twoSteps, {}, { failedStepId: 'one' })
    expect(failed.spans).toMatchObject([
      { status: 'error' },
      { status: 'skipped', durationMs: 0, bottleneck: false },
    ])
    expect(failed.totalDurationMs).toBe(failed.spans[0]?.durationMs)
  })

  it('ignores inherited overrides and refuses ambiguous IDs across branches', () => {
    const doc = orchestration({
      steps: [
        {
          id: 'rule',
          type: 'Rule',
          trueActions: [{ id: 's', name: 'a', type: 'Pause' }],
          falseActions: [{ id: 's', name: 'b', type: 'Pause' }],
        },
      ],
    })
    const stepKeyOf = (step: { name: string }) => step.name
    const ruleOverrides = Object.create({ 'Step 1': false })
    const trace = captureGoldenTrace(doc, {}, { stepKeyOf, ruleOverrides, failedStepId: 's' })
    expect(trace.spans.map((s) => s.stepName)).toEqual(['Step 1', 'a'])
    expect(trace).toMatchObject({ status: 'error', pathSource: 'unresolved' })
    const selected = captureGoldenTrace(
      doc,
      {},
      { stepKeyOf, ruleOverrides: { 'Step 1': false }, failedStepId: 'b' },
    )
    expect(selected.spans[1]).toMatchObject({ stepName: 'b', status: 'error' })
  })

  it('binds measurements and failures to stable keys even with duplicate IDs', () => {
    const doc = orchestration({
      steps: [
        { id: 's', name: 'a', type: 'Pause' },
        { id: 's', name: 'b', type: 'Pause' },
      ],
    })
    const stepKeyOf = (step: { name: string }) => step.name
    const trace = captureGoldenTrace(
      doc,
      {},
      { stepKeyOf, measuredStepMs: { a: 11, b: 22 }, failedStepId: 'b' },
    )
    expect(trace.spans).toMatchObject([
      { durationMs: 11, status: 'ok' },
      { durationMs: 22, status: 'error' },
    ])
    const ambiguous = captureGoldenTrace(
      doc,
      {},
      { stepKeyOf, measuredStepMs: { s: 123 }, failedStepId: 's' },
    )
    expect(ambiguous.status).toBe('error')
    expect(ambiguous.spans).toMatchObject([
      { status: 'skipped', durationMs: 0 },
      { status: 'skipped', durationMs: 0 },
    ])
    expect(
      captureGoldenTrace(doc, {}, { stepKeyOf, measuredStepMs: { s: 123 } }).spans.map(
        (s) => s.durationMs,
      ),
    ).toEqual([5, 5])
  })
})

describe('contract input shapes and own properties', () => {
  it.each([
    ['Numeric', []],
    ['Numeric', '  '],
    ['Array', 'text'],
    ['Object', false],
    ['String', { key: 1 }],
    ['String', 12],
  ] as const)('rejects the wrong JSON shape for %s (%j)', (type, value) => {
    const doc = orchestration({ inputs: [{ name: 'field', type, required: true }] })
    const result = validateAndSimulateContract(doc, { field: value }, {}, () => undefined)
    expect(result.valid).toBe(false)
    expect(result.issues[0]?.message).toContain(type)
  })

  it('generates matching Object samples and accepts numeric strings', () => {
    const doc = orchestration({
      inputs: [
        { name: 'data', type: 'Object' },
        { name: 'count', type: 'Numeric' },
      ],
    })
    const sample = buildSampleContractPayload(doc)
    expect(sample).toEqual({ data: {}, count: 1 })
    expect(
      validateAndSimulateContract(doc, { ...sample, count: '0' }, {}, () => undefined).valid,
    ).toBe(true)
  })

  it('ignores inherited inputs and uses mapping and input defaults', () => {
    const steps = [
      {
        type: 'Pause',
        transformations: [{ input: 'constructor', output: 'arg', defaultValue: 'fallback' }],
      },
    ]
    const input = { name: 'constructor', type: 'String', required: true }
    const run = (field: typeof input & { defaultValue?: string }) =>
      validateAndSimulateContract(
        orchestration({ inputs: [field], steps }),
        {},
        {},
        () => undefined,
      )
    const missing = run(input)
    expect(missing.valid).toBe(false)
    expect(missing.trace[0]?.resolvedInputs).toEqual({ arg: 'fallback' })
    const withDefault = run({ ...input, defaultValue: 'default' })
    expect(withDefault.valid).toBe(true)
    expect(withDefault.trace[0]?.resolvedInputs).toEqual({ arg: 'default' })
  })
})
