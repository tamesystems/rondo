import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import { classifyJdeOutcome } from './classify.ts'

// Property-based fuzzing for Stacks' JDE outcome classifier safety boundary:
// WARNINGs, non-SUCCESS jde__status, non-empty errors, bare { message }, non-objects, and
// oversized replies must NEVER be classified as `success`.

const nonSuccessJdeStatus = fc.constantFrom(
  'WARNING',
  'PARTIAL',
  'UNKNOWN',
  'PENDING',
  'INCOMPLETE',
)
const errorStatus = fc.constantFrom('ERROR', 'FAIL', 'FAILED', 'FAILURE', 'error', '  Failed  ')
const safeMessage = fc.constantFrom('Completed cleanly', 'Order updated', 'Row processed', '')

describe('classifyJdeOutcome property-based safety invariants', () => {
  it('never throws on arbitrary JSON-like replies and always returns a valid status', () => {
    fc.assert(
      fc.property(fc.anything(), (payload) => {
        const result = classifyJdeOutcome(payload)
        expect(['success', 'failure', 'unknown']).toContain(result.status)
        expect(typeof result.message).toBe('string')
      }),
      { numRuns: 200, seed: 42 },
    )
  })

  it('never classifies non-object replies (primitives, null, undefined, arrays) as success', () => {
    const nonObject = fc.oneof(
      fc.constant(null),
      fc.constant(undefined),
      fc.string(),
      fc.integer(),
      fc.boolean(),
      fc.array(fc.jsonValue(), { maxLength: 4 }),
    )
    fc.assert(
      fc.property(nonObject, (payload) => {
        expect(classifyJdeOutcome(payload).status).toBe('unknown')
      }),
      { numRuns: 100, seed: 43 },
    )
  })

  it('always classifies HTTP >= 400 or ERROR/FAIL status at top level or nested ServiceRequest as failure', () => {
    const statusOrHttp = fc.oneof(errorStatus, fc.integer({ min: 400, max: 599 }))
    fc.assert(
      fc.property(statusOrHttp, fc.boolean(), (badStatus, nested) => {
        const reply = nested
          ? { ServiceRequest1: { fs_FORM: { status: badStatus } } }
          : { status: badStatus }
        expect(classifyJdeOutcome(reply).status).toBe('failure')
      }),
      { numRuns: 100, seed: 44 },
    )
  })

  it('always treats WARNING (even with exception), non-SUCCESS jde__status, non-empty errors, or bare message as unknown', () => {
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
        ServiceRequest1: fc.record({
          fs_FORM: fc.record({
            errors: fc.array(fc.string({ minLength: 1 }), { minLength: 1, maxLength: 3 }),
          }),
        }),
      }),
      fc.record({
        message: fc.string({ minLength: 1 }),
      }),
    )
    fc.assert(
      fc.property(inconclusiveReply, (reply) => {
        expect(classifyJdeOutcome(reply).status).toBe('unknown')
      }),
      { numRuns: 150, seed: 45 },
    )
  })

  it('never classifies empty `{}` object replies as success', () => {
    expect(classifyJdeOutcome({}).status).toBe('unknown')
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
    expect(classifyJdeOutcome({ status: '  WARNING  ' }).status).toBe('unknown')
  })

  it('classifies clean SUCCESS replies without problem signals as success', () => {
    fc.assert(
      fc.property(safeMessage, (msg) => {
        const reply = {
          jde__status: 'SUCCESS',
          jde__simpleMessage: msg,
          ServiceRequest1: { fs_FORM: { errors: [], data: { row: 1 } } },
        }
        expect(classifyJdeOutcome(reply).status).toBe('success')
      }),
      { numRuns: 80, seed: 46 },
    )
  })
})
