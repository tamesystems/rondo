import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  classifyFormServiceReply,
  classifyMediaObjectTextReply,
  classifyMediaObjectUploadReply,
  classifyMutationOutcome,
  classifyUbeSubmitReply,
  combineServletEvidence,
  parseValidUbeJobNumber,
} from './index.ts'

describe('Tier-0 @tamesystems/jde-wire servlet positive-evidence rules (R6.4a)', () => {
  it('keeps endpoint acknowledgements uncertain alongside a server failure', () => {
    expect(classifyMediaObjectUploadReply({ status: 503, fileUploaded: true }).outcome).toBe(
      'uncertain',
    )
    expect(classifyMediaObjectUploadReply({ status: 503, sequence: 1 }).outcome).toBe('uncertain')
    expect(classifyUbeSubmitReply({ status: 503, jobNumber: 42 }).outcome).toBe('uncertain')
    expect(
      classifyFormServiceReply({ status: 503, fs_A: { errors: [] } }, 'mutation').outcome,
    ).toBe('uncertain')
  })

  it('combines raw-wire status, endpoint ack, and contradiction BEFORE retry safety', () => {
    const messages = {
      rejectFallback: 'Rejected',
      uncertainFallback: 'Uncertain',
      contradictionFallback: 'Contradiction',
      missingPositiveFallback: 'Missing positive',
    }

    // Any mutation with BOTH positive and negative signals ALWAYS settles to uncertain (never retryable rejected).
    const wireSuccess = classifyMutationOutcome({ jde__status: 'SUCCESS' })
    const wireError = classifyMutationOutcome({ jde__status: 'ERROR' })
    const wireNeutral = classifyMutationOutcome({ foo: 1 })
    const wireWarning = classifyMutationOutcome({ jde__status: 'WARNING' })

    expect(
      combineServletEvidence({
        effect: 'mutation',
        wire: wireSuccess,
        endpoint: { positive: false, negative: true, ambiguous: false },
        messages,
      }).outcome,
    ).toBe('uncertain')

    expect(
      combineServletEvidence({
        effect: 'mutation',
        wire: wireError,
        endpoint: { positive: true, negative: false, ambiguous: false },
        messages,
      }).outcome,
    ).toBe('uncertain')

    expect(
      combineServletEvidence({
        effect: 'mutation',
        wire: wireNeutral,
        endpoint: { positive: true, negative: true, ambiguous: false },
        messages,
      }).outcome,
    ).toBe('uncertain')

    // Warnings / invalid / ambiguous always settle to uncertain.
    expect(
      combineServletEvidence({
        effect: 'mutation',
        wire: wireWarning,
        endpoint: { positive: true, negative: false, ambiguous: false },
        messages,
      }).outcome,
    ).toBe('uncertain')

    expect(
      combineServletEvidence({
        effect: 'mutation',
        wire: wireSuccess,
        endpoint: { positive: true, negative: false, ambiguous: true },
        messages,
      }).outcome,
    ).toBe('uncertain')

    // Clean rejection (negative only) -> rejected.
    expect(
      combineServletEvidence({
        effect: 'mutation',
        wire: wireError,
        endpoint: { positive: false, negative: false, ambiguous: false },
        messages,
      }).outcome,
    ).toBe('rejected')

    // Clean confirmation (positive only) -> confirmed.
    expect(
      combineServletEvidence({
        effect: 'mutation',
        wire: wireNeutral,
        endpoint: { positive: true, negative: false, ambiguous: false },
        messages,
      }).outcome,
    ).toBe('confirmed')

    // Neither positive nor negative -> uncertain.
    expect(
      combineServletEvidence({
        effect: 'mutation',
        wire: wireNeutral,
        endpoint: { positive: false, negative: false, ambiguous: false },
        messages,
      }).outcome,
    ).toBe('uncertain')
  })

  it('decides servlet outcomes from the full effect/write/error/well-formed table', () => {
    type Key =
      `${'read' | 'mutation'}|${'none' | 'possible' | 'complete'}|${'clean' | 'error'}|${'well-formed' | 'malformed'}`
    const messages = {
      rejectFallback: 'Rejected',
      uncertainFallback: 'Uncertain',
      contradictionFallback: 'Contradiction',
      missingPositiveFallback: 'Missing positive',
    }
    const wireClean = classifyMutationOutcome({ foo: 1 })
    const wireError = classifyMutationOutcome({ jde__status: 'ERROR' })
    const expected: Readonly<Record<Key, string>> = {
      'read|none|clean|well-formed': 'uncertain',
      'read|none|clean|malformed': 'uncertain',
      'read|none|error|well-formed': 'rejected',
      'read|none|error|malformed': 'uncertain',
      'read|possible|clean|well-formed': 'uncertain',
      'read|possible|clean|malformed': 'uncertain',
      'read|possible|error|well-formed': 'rejected',
      'read|possible|error|malformed': 'uncertain',
      'read|complete|clean|well-formed': 'confirmed',
      'read|complete|clean|malformed': 'uncertain',
      'read|complete|error|well-formed': 'rejected',
      'read|complete|error|malformed': 'uncertain',
      'mutation|none|clean|well-formed': 'uncertain',
      'mutation|none|clean|malformed': 'uncertain',
      'mutation|none|error|well-formed': 'rejected',
      'mutation|none|error|malformed': 'uncertain',
      'mutation|possible|clean|well-formed': 'uncertain',
      'mutation|possible|clean|malformed': 'uncertain',
      'mutation|possible|error|well-formed': 'uncertain',
      'mutation|possible|error|malformed': 'uncertain',
      'mutation|complete|clean|well-formed': 'confirmed',
      'mutation|complete|clean|malformed': 'uncertain',
      'mutation|complete|error|well-formed': 'uncertain',
      'mutation|complete|error|malformed': 'uncertain',
    }
    for (const effect of ['read', 'mutation'] as const) {
      for (const writeEvidence of ['none', 'possible', 'complete'] as const) {
        for (const hasError of [false, true]) {
          for (const wellFormed of [true, false]) {
            const key: Key = `${effect}|${writeEvidence}|${hasError ? 'error' : 'clean'}|${wellFormed ? 'well-formed' : 'malformed'}`
            expect(
              combineServletEvidence({
                effect,
                wire: hasError ? wireError : wireClean,
                endpoint: {
                  positive: writeEvidence === 'complete',
                  possibleWrite: writeEvidence === 'possible',
                  negative: false,
                  ambiguous: !wellFormed,
                },
                messages,
              }).outcome,
              key,
            ).toBe(expected[key])
          }
        }
      }
    }
  })

  it('classifies Media Object upload & note replies fail-closed on contradictions and invalid sequences', () => {
    // Audit #5 exact reproduction: positive jde__status + sequence contradicting fileUploaded: false
    expect(
      classifyMediaObjectUploadReply({
        jde__status: 'SUCCESS',
        sequence: 3,
        fileUploaded: false,
      }).outcome,
    ).toBe('uncertain')
    expect(
      classifyMediaObjectUploadReply({
        jde__status: 'SUCCESS',
        fileUploaded: false,
      }).outcome,
    ).toBe('uncertain')
    expect(classifyMediaObjectUploadReply({ sequence: 3, fileUploaded: false }).outcome).toBe(
      'uncertain',
    )
    expect(classifyMediaObjectUploadReply({ sequence: 3, jde__status: 'ERROR' }).outcome).toBe(
      'uncertain',
    )
    expect(
      classifyMediaObjectUploadReply({ fileUploaded: true, jde__status: 'ERROR' }).outcome,
    ).toBe('uncertain')

    // Invalid sequences settle to uncertain even alongside positive flags.
    for (const badSeq of [0, -1, 1.5, '0', '-3', 'abc', true, {}]) {
      expect(classifyMediaObjectUploadReply({ sequence: badSeq, fileUploaded: true }).outcome).toBe(
        'uncertain',
      )
    }

    // Pure rejections remain safely retryable.
    expect(classifyMediaObjectUploadReply({ fileUploaded: false }).outcome).toBe('rejected')
    expect(classifyMediaObjectUploadReply({ fileUploaded: 'FAILED' }).outcome).toBe('rejected')
    expect(classifyMediaObjectUploadReply({ jde__status: 'ERROR' }).outcome).toBe('rejected')

    // Clean confirmations extract sequence.
    expect(classifyMediaObjectUploadReply({ sequence: 4 })).toEqual({
      outcome: 'confirmed',
      sequence: 4,
    })
    expect(classifyMediaObjectUploadReply({ sequence: '7', fileUploaded: true })).toEqual({
      outcome: 'confirmed',
      sequence: 7,
    })

    // AddText contradictions & clean outcomes.
    expect(
      classifyMediaObjectTextReply({
        jde__status: 'SUCCESS',
        addTextStatus: 'Failure',
      }).outcome,
    ).toBe('uncertain')
    expect(classifyMediaObjectTextReply({ sequence: 1, addTextStatus: 'Failure' }).outcome).toBe(
      'uncertain',
    )
    expect(classifyMediaObjectTextReply({ addTextStatus: 'Failure' }).outcome).toBe('rejected')
    expect(classifyMediaObjectTextReply({ addTextStatus: 'Success', sequence: 2 })).toEqual({
      outcome: 'confirmed',
      sequence: 2,
    })
  })

  it('reports an invalid UBE alias even after two valid aliases disagree', () => {
    expect(classifyUbeSubmitReply({ jobNumber: 7, jobNbr: 8, JCJOBNBR: 'bad' })).toEqual({
      outcome: 'uncertain',
      message: 'JD Edwards returned an invalid batch job number ("bad").',
    })
  })

  it('tightens UBE jobNumber domain so non-numeric values like "unknown" never confirm', () => {
    expect(parseValidUbeJobNumber('9001')).toBe('9001')
    expect(parseValidUbeJobNumber('0009001')).toBe('0009001')
    expect(parseValidUbeJobNumber(77001)).toBe('77001')

    for (const invalid of ['unknown', 'N/A', '0', '000', '-5', '9001a', '12.5', 0, -1, 1.5, true]) {
      expect(parseValidUbeJobNumber(invalid)).toBeUndefined()
      expect(classifyUbeSubmitReply({ jobNumber: invalid }).outcome).toBe('uncertain')
      expect(classifyUbeSubmitReply({ jobNumber: invalid, jde__status: 'SUCCESS' }).outcome).toBe(
        'uncertain',
      )
    }

    // Equivalent numeric representations across aliases confirm; disagreeing aliases settle to uncertain.
    expect(classifyUbeSubmitReply({ jobNumber: '9001', jobNbr: 9001 }).outcome).toBe('confirmed')
    expect(classifyUbeSubmitReply({ jobNumber: '0009001', JCJOBNBR: '9001' }).outcome).toBe(
      'confirmed',
    )
    expect(classifyUbeSubmitReply({ jobNumber: '9001', jobNbr: '9002' }).outcome).toBe('uncertain')

    // Contradictory wire/status signals settle to uncertain.
    expect(classifyUbeSubmitReply({ jobNumber: '9001', jde__status: 'ERROR' }).outcome).toBe(
      'uncertain',
    )
    expect(classifyUbeSubmitReply({ submitted: true, jobStatus: 'E' }).outcome).toBe('uncertain')
    expect(classifyUbeSubmitReply({ jobStatus: 'OK', reportStatus: 'ERROR' }).outcome).toBe(
      'uncertain',
    )

    // Pure rejections & confirmations.
    expect(classifyUbeSubmitReply({ submitted: false, message: 'Denied' }).outcome).toBe('rejected')
    expect(classifyUbeSubmitReply({ jobStatus: 'ERROR' }).outcome).toBe('rejected')
    expect(classifyUbeSubmitReply({ jobNumber: '9001', jobStatus: 'W' }).outcome).toBe('confirmed')

    // Possible-write evidence outranks a wire error flag: never report a possible batch write as rejected.
    expect(classifyUbeSubmitReply({ jobStatus: 'QUEUED', jde__status: 'ERROR' }).outcome).toBe(
      'uncertain',
    )
    expect(classifyUbeSubmitReply({ submitted: true, jde__status: 'ERROR' }).outcome).toBe(
      'uncertain',
    )
    expect(classifyUbeSubmitReply({ jobStatus: 'QUEUED' }).outcome).toBe('uncertain')
    expect(classifyUbeSubmitReply({ jobStatus: 'W' }).outcome).toBe('uncertain')

    // Parsed acknowledgement values are returned with the verdict.
    expect(classifyUbeSubmitReply({ jobNumber: '9001' })).toEqual({
      outcome: 'confirmed',
      jobNumber: '9001',
    })
    expect(classifyUbeSubmitReply({ jobNumber: '9001', jde__status: 'ERROR' })).toMatchObject({
      outcome: 'uncertain',
      jobNumber: '9001',
    })
    expect(classifyUbeSubmitReply({ jobNumber: '0009001', JCJOBNBR: '9001' })).toMatchObject({
      outcome: 'confirmed',
      jobNumber: '0009001',
    })
    expect(classifyUbeSubmitReply({ jobNumber: '9001', jobNbr: '9002' })).not.toHaveProperty(
      'jobNumber',
    )
    expect(classifyUbeSubmitReply({ jobNumber: '0' }).outcome).toBe('uncertain')
    expect(classifyUbeSubmitReply({ jobNumber: '0' }).jobNumber).toBeUndefined()

    // Malformed or empty replies never confirm or reject.
    for (const malformed of [null, undefined, [], 'bad', 42, {}]) {
      expect(classifyUbeSubmitReply(malformed).outcome).toBe('uncertain')
    }
  })

  it('classifies Form Service replies fail-closed with fs_* positive evidence and contradiction guards', () => {
    // Clean mutation with explicit empty errors array on all fs_* nodes -> confirmed.
    expect(
      classifyFormServiceReply({ fs_P4101_W4101A: { errors: [], warnings: [] } }, 'mutation')
        .outcome,
    ).toBe('confirmed')

    // Missing fs_* nodes never confirm Form Service, even with jde__status: SUCCESS.
    expect(classifyFormServiceReply({ jde__status: 'SUCCESS' }, 'mutation').outcome).toBe(
      'uncertain',
    )
    expect(classifyFormServiceReply({}, 'read').outcome).toBe('uncertain')

    // Multi-form partial success + error on mutation is contradictory -> uncertain (never retryable rejected).
    expect(
      classifyFormServiceReply(
        {
          fs_P4101_W4101A: { errors: [] },
          fs_P4101_W4101B: { errors: [{ DESC: 'Second form failed' }] },
        },
        'mutation',
      ).outcome,
    ).toBe('uncertain')

    // Single errored form with no clean node -> rejected.
    expect(
      classifyFormServiceReply(
        { fs_P4101_W4101A: { errors: [{ DESC: 'Invalid item' }] } },
        'mutation',
        { errors: ['Invalid item'] },
      ).outcome,
    ).toBe('rejected')
    expect(classifyFormServiceReply({ jde__status: 'ERROR' }, 'mutation').outcome).toBe('rejected')

    // Warnings settle to uncertain.
    expect(
      classifyFormServiceReply(
        { fs_P4101_W4101A: { errors: [], warnings: [{ DESC: 'Watch out' }] } },
        'mutation',
        { warnings: ['Watch out'] },
      ).outcome,
    ).toBe('uncertain')

    // Clean read with fs_* node -> confirmed.
    expect(classifyFormServiceReply({ fs_P4101_W4101A: { data: {} } }, 'read').outcome).toBe(
      'confirmed',
    )

    // A read with form data still rejects an explicit error instead of treating it as uncertain.
    expect(
      classifyFormServiceReply({ jde__status: 'ERROR', fs_A: { data: {} } }, 'read').outcome,
    ).toBe('rejected')

    // A null or malformed fs_* node makes the reply incomplete: never confirmed.
    expect(
      classifyFormServiceReply(
        { fs_P4101_W4101A: { errors: [] }, fs_P4101_W4101B: null },
        'mutation',
      ).outcome,
    ).toBe('uncertain')
    expect(
      classifyFormServiceReply(
        { fs_P4101_W4101A: { errors: [] }, fs_P4101_W4101B: null, jde__status: 'SUCCESS' },
        'mutation',
      ).outcome,
    ).toBe('uncertain')
    expect(
      classifyFormServiceReply({ fs_P4101_W4101A: { data: {} }, fs_P4101_W4101B: null }, 'read')
        .outcome,
    ).toBe('uncertain')
    expect(classifyFormServiceReply({ fs_A: { errors: [] }, fs_B: null }, 'mutation').outcome).toBe(
      'uncertain',
    )
    expect(classifyFormServiceReply({ fs_A: { data: {} }, fs_B: null }, 'read').outcome).toBe(
      'uncertain',
    )
    expect(classifyFormServiceReply({ fs_A: { errors: [] }, fs_B: [] }, 'mutation').outcome).toBe(
      'uncertain',
    )
    expect(classifyFormServiceReply({ fs_A: { data: {} }, fs_B: [] }, 'read').outcome).toBe(
      'uncertain',
    )
    expect(classifyFormServiceReply({ fs_A: null }, 'mutation').outcome).toBe('uncertain')
    expect(classifyFormServiceReply({ fs_A: null }, 'read').outcome).toBe('uncertain')

    // Malformed or empty replies never confirm or reject.
    for (const malformed of [null, undefined, [], 'bad', 42, {}]) {
      expect(classifyFormServiceReply(malformed, 'mutation').outcome).toBe('uncertain')
      expect(classifyFormServiceReply(malformed, 'read').outcome).toBe('uncertain')
      expect(classifyMediaObjectUploadReply(malformed).outcome).toBe('uncertain')
    }
  })

  it('property: non-numeric UBE jobNumber strings never confirm', async () => {
    await fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 24 }).filter((s) => !/^\s*\d{1,15}\s*$/.test(s)),
        (nonNumeric) => {
          expect(parseValidUbeJobNumber(nonNumeric)).toBeUndefined()
          expect(classifyUbeSubmitReply({ jobNumber: nonNumeric }).outcome).not.toBe('confirmed')
        },
      ),
    )
  })
})

describe('servlet write settlement', () => {
  it('keeps endpoint evidence uncertain in an incomplete envelope', () => {
    for (const fileUploaded of [true, false]) {
      expect
        .soft(classifyMediaObjectUploadReply({ fileUploaded, moreRecords: true }).outcome)
        .toBe('uncertain')
    }
    expect.soft(classifyUbeSubmitReply({ jobNumber: 42, forms: [null] }).outcome).toBe('uncertain')
    expect
      .soft(
        classifyFormServiceReply({ fs_A: { errors: [] }, moreRecords: true }, 'mutation').outcome,
      )
      .toBe('uncertain')
  })

  it('reads form acknowledgement evidence after caller-supplied hints', () => {
    const form: { errors?: string[] } = { errors: [] }
    const reply = { fs_A: form }
    const hints = {
      get errors() {
        delete form.errors
        return []
      },
    }
    expect(classifyFormServiceReply(reply, 'mutation', hints).outcome).toBe('uncertain')
  })

  it('preserves evidence of a possible form write alongside a failure', () => {
    expect
      .soft(
        classifyFormServiceReply({ jde__status: 'SUCCESS' }, 'mutation', {
          errors: ['Form failed'],
        }).outcome,
      )
      .toBe('uncertain')
    expect
      .soft(
        classifyFormServiceReply({ fs_A: { errors: [] }, fs_B: { status: 'ERROR' } }, 'mutation')
          .outcome,
      )
      .toBe('uncertain')
  })

  it('requires a valid form name and well-formed diagnostic fields', () => {
    for (const key of ['errors', 'sysErrors', 'warnings']) {
      expect
        .soft(
          classifyFormServiceReply({ jde__status: 'SUCCESS', fs_A: { [key]: '' } }, 'mutation')
            .outcome,
        )
        .toBe('uncertain')
    }
    expect
      .soft(classifyFormServiceReply({ fs_: { errors: [] } }, 'mutation').outcome)
      .toBe('uncertain')
  })

  it('ignores inherited endpoint evidence', () => {
    expect
      .soft(classifyMediaObjectUploadReply(Object.create({ fileUploaded: false })).outcome)
      .toBe('uncertain')
    expect
      .soft(classifyMediaObjectUploadReply(Object.create({ sequence: 7 })).outcome)
      .toBe('uncertain')
    expect
      .soft(classifyUbeSubmitReply(Object.create({ jobNumber: '42' })).outcome)
      .toBe('uncertain')
    expect
      .soft(classifyFormServiceReply({ fs_A: Object.create({ errors: [] }) }, 'mutation').outcome)
      .toBe('uncertain')
  })

  it('classifies endpoint fields without invoking getters', () => {
    const reply = {
      get fileUploaded(): boolean {
        throw new Error('unexpected getter call')
      },
    }
    expect(classifyMediaObjectUploadReply(reply).outcome).toBe('uncertain')
  })

  it('GC-2.1: requires endpoint business evidence on MO upload, MO text, UBE submit, and rejects explicit zero rowsUpdated on Form Service mutations', () => {
    // Bare wire SUCCESS without endpoint positive evidence must settle to uncertain (never confirmed)
    expect(classifyMediaObjectUploadReply({ jde__status: 'SUCCESS' }).outcome).toBe('uncertain')
    expect(classifyMediaObjectTextReply({ jde__status: 'SUCCESS' }).outcome).toBe('uncertain')
    expect(classifyUbeSubmitReply({ jde__status: 'SUCCESS' }).outcome).toBe('uncertain')
    expect(classifyUbeSubmitReply({ jde__status: 'SUCCESS', jobStatus: 'QUEUED' }).outcome).toBe(
      'uncertain',
    )

    // Form Service mutation with explicit rowsUpdated: 0 settles to uncertain even without confirmationEvidence
    expect(
      classifyFormServiceReply({ fs_P4113_W4113A: { errors: [], rowsUpdated: 0 } }, 'mutation')
        .outcome,
    ).toBe('uncertain')
    expect(
      classifyFormServiceReply(
        { fs_P4113_W4113A: { errors: [], data: { rowsUpdated: 0 } } },
        'mutation',
      ).outcome,
    ).toBe('uncertain')
    // Non-zero rowsUpdated or non-record data with empty errors still confirms
    expect(
      classifyFormServiceReply(
        { fs_P4113_W4113A: { errors: [], data: { rowsUpdated: 1 } } },
        'mutation',
      ).outcome,
    ).toBe('confirmed')
    expect(
      classifyFormServiceReply({ fs_P4113_W4113A: { errors: [], data: 'opaque' } }, 'mutation')
        .outcome,
    ).toBe('confirmed')
  })
})
