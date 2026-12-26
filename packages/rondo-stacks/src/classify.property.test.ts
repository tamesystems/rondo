import {
  classifyMutationOutcome,
  classifyOutcome,
  classifyReadOutcome,
  type JdeMutationOutcomeStatus,
  type JdeOperationEffect,
} from '@tamesystems/jde-wire'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  classifyJdeMutationOutcome,
  classifyJdeOutcome,
  type JdeOutcomeStatus,
} from './classify.ts'

// Property-based fuzzing and differential parity tests proving `@tamesystems/rondo-stacks`
// (`classifyJdeOutcome`, `classifyJdeMutationOutcome`) is a strict, zero-drift adapter over
// `@tamesystems/jde-wire` (`classifyReadOutcome`, `classifyMutationOutcome`).

const nonSuccessJdeStatus = fc.constantFrom(
  'WARNING',
  'PARTIAL',
  'UNKNOWN',
  'PENDING',
  'INCOMPLETE',
)
const errorStatus = fc.constantFrom('ERROR', 'FAIL', 'FAILED', 'FAILURE', 'error', '  Failed  ')
const safeMessage = fc.constantFrom('Completed cleanly', 'Order updated', 'Row processed', '')

function mapExpectedWireOutcome(outcome: JdeMutationOutcomeStatus): JdeOutcomeStatus {
  if (outcome === 'confirmed') {
    return 'success'
  }
  return outcome === 'rejected' ? 'failure' : 'unknown'
}

const jdeEnvelopeArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.jsonValue(),
  fc.record(
    {
      jde__status: fc.oneof(
        fc.constant('SUCCESS'),
        errorStatus,
        nonSuccessJdeStatus,
        fc.constant('Invalid Token'),
      ),
      status: fc.oneof(
        fc.constant('SUCCESS'),
        errorStatus,
        nonSuccessJdeStatus,
        fc.integer({ min: 100, max: 599 }),
      ),
      errorCode: fc.oneof(fc.constant(''), fc.constant('500'), fc.constant('ITEM_LOCKED')),
      ok: fc.boolean(),
      moreRecords: fc.boolean(),
      jde__simpleMessage: fc.oneof(
        safeMessage,
        fc.constant('ERROR: Rejected'),
        fc.constant('WARNING: Over-tolerance'),
        fc.constant('Continued on error'),
        fc.integer(),
      ),
      message: fc.oneof(safeMessage, fc.constant('JAS session is invalid')),
      errors: fc.array(fc.string({ minLength: 1, maxLength: 16 }), { maxLength: 2 }),
      warnings: fc.array(fc.string({ minLength: 1, maxLength: 16 }), { maxLength: 2 }),
      ServiceRequest1: fc.oneof(
        fc.record({ status: fc.constantFrom('SUCCESS', 'ERROR', 'WARNING') }),
        fc.record({
          forms: fc.array(
            fc.record({
              fs_P4114_W4114A: fc.record({
                errors: fc.array(fc.string({ minLength: 1, maxLength: 12 }), { maxLength: 2 }),
              }),
            }),
            { minLength: 0, maxLength: 2 },
          ),
        }),
      ),
    },
    { requiredKeys: [] },
  ),
)

describe('classifyJdeOutcome and classifyJdeMutationOutcome safety & parity invariants', () => {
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
    expect(classifyJdeMutationOutcome(raw).status).toBe('unknown')
  })

  it('says in one sentence that a mutation reply carried no confirmation', () => {
    expect(classifyJdeMutationOutcome({})).toMatchObject({
      status: 'unknown',
      message: 'JD Edwards replied without confirming the update.',
    })
    // A read with nothing to confirm keeps its own wording.
    expect(classifyJdeOutcome({ status: 503 }).message).not.toContain('confirming the update')
  })

  it('keeps a second-row error unknown when the attempt could commit a prefix', () => {
    const reply = { jde__status: 'ERROR', message: 'Second row failed' }
    expect(classifyJdeMutationOutcome(reply, true).status).toBe('unknown')
    expect(classifyJdeMutationOutcome(reply, false).status).toBe('failure')
  })

  it('never throws on arbitrary JS values and always returns a valid status', async () => {
    await fc.assert(
      fc.property(fc.anything(), (payload) => {
        const readRes = classifyJdeOutcome(payload)
        const mutRes = classifyJdeMutationOutcome(payload)
        expect(['success', 'failure', 'unknown']).toContain(readRes.status)
        expect(['success', 'failure', 'unknown']).toContain(mutRes.status)
        expect(typeof readRes.message).toBe('string')
        expect(typeof mutRes.message).toBe('string')
      }),
      { numRuns: 200, seed: 42 },
    )
  })

  it('differential parity: rondo-stacks read & mutation classifiers match @tamesystems/jde-wire 1:1', async () => {
    await fc.assert(
      fc.property(jdeEnvelopeArb, (reply) => {
        const expectedRead = mapExpectedWireOutcome(classifyReadOutcome(reply).outcome)
        const expectedMutation = mapExpectedWireOutcome(classifyMutationOutcome(reply).outcome)
        expect(classifyJdeOutcome(reply).status).toBe(expectedRead)
        expect(classifyJdeMutationOutcome(reply).status).toBe(expectedMutation)
      }),
      { numRuns: 400, seed: 2026 },
    )
  })

  it('never classifies non-object replies (primitives, null, undefined, arrays) as success', async () => {
    const nonObject = fc.oneof(
      fc.constant(null),
      fc.constant(undefined),
      fc.string(),
      fc.integer(),
      fc.boolean(),
      fc.array(fc.jsonValue(), { maxLength: 4 }),
    )
    await fc.assert(
      fc.property(nonObject, (payload) => {
        expect(classifyJdeOutcome(payload).status).not.toBe('success')
        expect(classifyJdeMutationOutcome(payload).status).toBe('unknown')
      }),
      { numRuns: 100, seed: 43 },
    )
  })

  it('keeps numeric HTTP errors distinct from business rejections', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 400, max: 599 }), fc.boolean(), (status, nested) => {
        const reply = nested ? { ServiceRequest1: { fs_FORM: { status } } } : { status }
        expect(classifyJdeOutcome(reply).status).toBe('failure')
        expect(classifyJdeMutationOutcome(reply).status).toBe('unknown')
      }),
    )
  })

  it('classifies business failures as failure for reads and mutations', async () => {
    const failedReply = fc.oneof(
      fc
        .tuple(errorStatus, fc.boolean())
        .map(([badStatus, nested]) =>
          nested ? { ServiceRequest1: { fs_FORM: { status: badStatus } } } : { status: badStatus },
        ),
      fc.record({
        ServiceRequest1: fc.record({
          fs_FORM: fc.record({
            errors: fc.array(fc.stringMatching(/^[A-Za-z]+$/), { minLength: 1, maxLength: 3 }),
          }),
        }),
      }),
      fc.record({
        errorCode: fc.constantFrom('500', '0147', 'ITEM_LOCKED'),
        ok: fc.boolean(),
      }),
    )
    await fc.assert(
      fc.property(failedReply, (reply) => {
        expect(classifyJdeOutcome(reply).status).toBe('failure')
        expect(classifyJdeMutationOutcome(reply).status).toBe('failure')
      }),
      { numRuns: 150, seed: 44 },
    )
  })

  it('always treats WARNING (even with exception or errors), non-SUCCESS jde__status, or bare message as unknown', async () => {
    const inconclusiveReply = fc.oneof(
      fc.record({
        status: fc.constant('WARNING'),
        exception: fc.constant('com.oracle.e1.WarningException'),
      }),
      fc.record({
        jde__status: nonSuccessJdeStatus,
        jde__simpleMessage: safeMessage,
      }),
      fc.record({
        status: fc.constant('WARNING'),
        ServiceRequest1: fc.record({
          fs_FORM: fc.record({
            errors: fc.array(fc.string({ minLength: 1 }), { minLength: 1, maxLength: 3 }),
          }),
        }),
      }),
      fc.record({
        message: fc.string({ minLength: 1 }).filter((m) => !/token|session/i.test(m)),
      }),
    )
    await fc.assert(
      fc.property(inconclusiveReply, (reply) => {
        expect(classifyJdeOutcome(reply).status).toBe('unknown')
        expect(classifyJdeMutationOutcome(reply).status).toBe('unknown')
      }),
      { numRuns: 150, seed: 45 },
    )
  })

  it('never classifies empty `{}` or unacknowledged mutation drift payloads as success', () => {
    expect(classifyJdeOutcome({}).status).toBe('unknown')
    expect(classifyJdeMutationOutcome({}).status).toBe('unknown')
    expect(classifyJdeMutationOutcome({ ok: true }).status).toBe('unknown')
    expect(classifyJdeMutationOutcome({ status: 200 }).status).toBe('unknown')
    expect(classifyJdeMutationOutcome({ jde__simpleMessage: 'Saved' }).status).toBe('unknown')
    expect(classifyJdeMutationOutcome({ moreRecords: true, jde__status: 'SUCCESS' }).status).toBe(
      'unknown',
    )
    expect(classifyJdeMutationOutcome({ errorCode: '500', ok: true }).status).toBe('failure')
  })

  it('treats nested and whitespace-padded WARNING status as unknown rather than success', () => {
    const nestedReply = {
      jde__status: 'SUCCESS',
      ServiceRequest1: {
        fs_P4210_W4210A: {
          status: 'WARNING',
          data: { row: 1 },
        },
      },
    }
    expect(classifyJdeOutcome(nestedReply).status).toBe('unknown')
    expect(classifyJdeMutationOutcome(nestedReply).status).toBe('unknown')
    expect(classifyJdeOutcome({ status: '  WARNING  ' }).status).toBe('unknown')
  })

  it('classifies clean SUCCESS replies without problem signals as success for both read and mutation', async () => {
    await fc.assert(
      fc.property(safeMessage, (msg) => {
        const reply = {
          jde__status: 'SUCCESS',
          jde__simpleMessage: msg,
          ServiceRequest1: { fs_FORM: { errors: [], data: { row: 1 } } },
        }
        expect(classifyJdeOutcome(reply).status).toBe('success')
        expect(classifyJdeMutationOutcome(reply).status).toBe('success')
      }),
      { numRuns: 80, seed: 46 },
    )
  })
})

const PARITY_ENVELOPE_SHAPES = [
  'empty',
  'bare-message',
  'unrecognized',
  'explicit-success',
  'sr1-form-ack',
  'root-form-ack',
  'root-form-ack-with-success',
] as const

function buildParityMatrixReply(
  shape: (typeof PARITY_ENVELOPE_SHAPES)[number],
  hasError: boolean,
  hasWarning: boolean,
  isExpired: boolean,
  isTruncated: boolean,
): Record<string, unknown> {
  const baseByShape: Readonly<
    Record<(typeof PARITY_ENVELOPE_SHAPES)[number], Record<string, unknown>>
  > = {
    empty: {},
    'bare-message': { message: 'Info note' },
    unrecognized: { foo: 1 },
    'explicit-success': { jde__status: 'SUCCESS' },
    'sr1-form-ack': { ServiceRequest1: { forms: [{ fs_P4114_W4114A: { errors: [] } }] } },
    'root-form-ack': { forms: [{ fs_P4114_W4114A: { errors: [] } }] },
    'root-form-ack-with-success': {
      jde__status: 'SUCCESS',
      forms: [{ fs_P4114_W4114A: { errors: [] } }],
    },
  }
  const reply: Record<string, unknown> = { ...baseByShape[shape] }
  if (hasError) {
    reply['errors'] = ['Business error']
  }
  if (hasWarning) {
    reply['warnings'] = ['Business warning']
  }
  if (isExpired) {
    reply['message'] = 'JAS session is invalid'
  }
  if (isTruncated) {
    reply['moreRecords'] = true
  }
  return reply
}

describe('exhaustive 224-row parity decision table', () => {
  it('rondo-stacks preserves 1:1 outcome parity with @tamesystems/jde-wire', () => {
    const effects: readonly JdeOperationEffect[] = ['read', 'mutation']
    const counts = new Map<JdeOutcomeStatus, number>()

    for (const effect of effects) {
      for (const shape of PARITY_ENVELOPE_SHAPES) {
        for (const hasError of [false, true]) {
          for (const hasWarning of [false, true]) {
            for (const isExpired of [false, true]) {
              for (const isTruncated of [false, true]) {
                const reply = buildParityMatrixReply(
                  shape,
                  hasError,
                  hasWarning,
                  isExpired,
                  isTruncated,
                )
                const expected = mapExpectedWireOutcome(classifyOutcome(reply, effect).outcome)
                const actual = (
                  effect === 'mutation'
                    ? classifyJdeMutationOutcome(reply)
                    : classifyJdeOutcome(reply)
                ).status
                expect(actual).toBe(expected)
                counts.set(actual, (counts.get(actual) ?? 0) + 1)
              }
            }
          }
        }
      }
    }

    expect(counts.get('success')).toBeGreaterThan(0)
    expect(counts.get('failure')).toBeGreaterThan(0)
    expect(counts.get('unknown')).toBeGreaterThan(0)
  })
})
