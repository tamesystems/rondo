import { describe, expect, it } from 'vite-plus/test'

import {
  buildFlowStepTimingsMap,
  captureGoldenTrace,
  parseGoldenTraceJson,
  parseOrchestrationMetadata,
  sanitizeTracePayload,
  serializeGoldenTraceJson,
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

    const timings = buildFlowStepTimingsMap(trace)
    expect(timings.get('step_post')).toEqual({
      durationMs: 520,
      status: 'ok',
      bottleneck: true,
    })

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
})
