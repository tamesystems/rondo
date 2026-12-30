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
  REPLY_NODES_MAX,
  type FormServiceEvidenceHints,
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

type Outcome = { readonly returned: unknown } | { readonly threw: string; readonly message: string }

// Records a throw as data so a wrong exception fails an assertion instead of crashing the test.
function outcomeOf(run: () => unknown): Outcome {
  try {
    return { returned: run() }
  } catch (caught: unknown) {
    return caught instanceof Error
      ? { threw: caught.name, message: caught.message }
      : { threw: typeof caught, message: String(caught) }
  }
}

describe('servlet evidence status tables, boundaries, and diagnostic copy', () => {
  const UPLOAD_REJECTED = 'JD Edwards reported that the Media Object file was not uploaded.'
  const UPLOAD_MISSING =
    'JD Edwards returned a reply without Media Object upload confirmation evidence.'
  const UPLOAD_UNCONFIRMED = 'JD Edwards did not confirm the Media Object upload.'
  const UPLOAD_AMBIGUOUS = 'JD Edwards returned an ambiguous Media Object upload status.'
  const UBE_REJECTED = 'JD Edwards rejected the batch report submission.'
  const UBE_MISSING =
    'JD Edwards returned a reply without a job number or batch submission confirmation.'
  const UBE_UNRECOGNIZED = 'JD Edwards returned an unrecognized batch submission status.'
  const FORM_MISSING =
    'JD Edwards Form Service returned a reply without positive form confirmation evidence. Check EnterpriseOne before trying again.'
  const FORM_UNCONFIRMED = 'JD Edwards Form Service did not confirm the request.'
  const FORM_MIXED =
    'JD Edwards Form Service returned contradictory confirmed and errored form nodes.'
  const FORM_MALFORMED = 'JD Edwards Form Service returned a malformed form node.'
  const CLEAN_NODE = { errors: [] }
  const EXPIRED = { status: 'Invalid token' }

  it('classifies numeric job numbers and nodes without diagnostics without throwing', () => {
    expect(outcomeOf(() => classifyUbeSubmitReply({ jobNumber: 42 }))).toEqual({
      returned: { outcome: 'confirmed', jobNumber: '42' },
    })
    expect(outcomeOf(() => classifyFormServiceReply({ fs_A: {} }, 'read'))).toEqual({
      returned: { outcome: 'confirmed' },
    })
  })

  it('reads every explicit Media Object status word for upload and note flags', () => {
    for (const word of ['success', ' OK ', 'True']) {
      expect(classifyMediaObjectUploadReply({ fileUploaded: word }), word).toEqual({
        outcome: 'confirmed',
      })
      expect(classifyMediaObjectTextReply({ addTextStatus: word }), word).toEqual({
        outcome: 'confirmed',
      })
    }
    for (const word of ['fail', 'failed', 'Failure', ' error ', 'false', 'REJECTED']) {
      expect(classifyMediaObjectUploadReply({ fileUploaded: word }), word).toEqual({
        outcome: 'rejected',
        message: UPLOAD_REJECTED,
      })
    }
    expect(classifyMediaObjectUploadReply({ fileUploaded: 'maybe', sequence: 0 })).toEqual({
      outcome: 'uncertain',
      message: UPLOAD_AMBIGUOUS,
    })
  })

  it('uses a trimmed string body message for flag rejections and the fallback otherwise', () => {
    expect(classifyMediaObjectUploadReply({ fileUploaded: false, message: ' nope ' })).toEqual({
      outcome: 'rejected',
      message: 'nope',
    })
    expect(classifyMediaObjectUploadReply({ fileUploaded: false, message: 42 })).toEqual({
      outcome: 'rejected',
      message: UPLOAD_REJECTED,
    })
    expect(classifyMediaObjectUploadReply({ fileUploaded: false })).toEqual({
      outcome: 'rejected',
      message: UPLOAD_REJECTED,
    })
  })

  it('accepts only safe 1-based Media Object sequences', () => {
    for (const sequence of [1, '1', ' 7 ']) {
      expect(classifyMediaObjectUploadReply({ sequence }), String(sequence)).toEqual({
        outcome: 'confirmed',
        sequence: Number(sequence),
      })
    }
    for (const sequence of [0, '1e3', '9007199254740993', Number.MAX_SAFE_INTEGER + 2, 1.5, true]) {
      expect(classifyMediaObjectUploadReply({ sequence }), String(sequence)).toEqual({
        outcome: 'uncertain',
        message: UPLOAD_UNCONFIRMED,
      })
    }
    for (const sequence of [null, '  ']) {
      expect(classifyMediaObjectUploadReply({ sequence }), String(sequence)).toEqual({
        outcome: 'uncertain',
        message: UPLOAD_MISSING,
      })
    }
    // An invalid sequence keeps its own copy even when the reply carries a business message.
    expect(classifyMediaObjectUploadReply({ sequence: 0, message: 'Saved' })).toEqual({
      outcome: 'uncertain',
      message: UPLOAD_UNCONFIRMED,
    })
    // A sequence is reported only on a confirmed upload.
    expect(
      classifyMediaObjectUploadReply({ jde__status: 'ERROR', sequence: 3 }),
    ).not.toHaveProperty('sequence')
  })

  it('reads every UBE status key and status code', () => {
    for (const key of ['jobStatus', 'reportStatus', 'submitStatus', 'ubeStatus']) {
      expect(classifyUbeSubmitReply({ [key]: 'E' }), key).toEqual({
        outcome: 'rejected',
        message: UBE_REJECTED,
      })
    }
    const failCodes = ['E', 'ERROR', 'FAIL', 'FAILED', 'FAILURE', 'REJECTED', 'CANCELLED']
    for (const code of [...failCodes, 'CANCELED', ' false ', false]) {
      expect(classifyUbeSubmitReply({ jobStatus: code }), String(code)).toEqual({
        outcome: 'rejected',
        message: UBE_REJECTED,
      })
    }
    const okCodes = ['W', 'H', 'I', 'P', 'D', 'S', 'OK', 'SUCCESS', 'SUBMITTED', 'QUEUED']
    for (const code of [...okCodes, 'WAITING', 'PROCESSING', 'done', 'TRUE', true]) {
      expect(classifyUbeSubmitReply({ jobStatus: code }), String(code)).toEqual({
        outcome: 'uncertain',
        message: UBE_MISSING,
      })
    }
    for (const code of ['Z', 1, null]) {
      expect(classifyUbeSubmitReply({ jobStatus: code }), String(code)).toEqual({
        outcome: 'uncertain',
        message: UBE_UNRECOGNIZED,
      })
    }
  })

  it('reads both UBE boolean acknowledgement keys', () => {
    for (const key of ['submitted', 'success']) {
      expect(classifyUbeSubmitReply({ [key]: true }), key).toEqual({
        outcome: 'uncertain',
        message: UBE_MISSING,
      })
      expect(classifyUbeSubmitReply({ [key]: false }), key).toEqual({
        outcome: 'rejected',
        message: UBE_REJECTED,
      })
      expect(classifyUbeSubmitReply({ [key]: 'yes' }), key).toEqual({
        outcome: 'uncertain',
        message: UBE_UNRECOGNIZED,
      })
    }
    expect(classifyUbeSubmitReply({ jobStatus: 'E', message: ' Queue full ' })).toEqual({
      outcome: 'rejected',
      message: 'Queue full',
    })
  })

  it('names invalid, conflicting, and absent UBE job numbers', () => {
    expect(parseValidUbeJobNumber(1)).toBe('1')
    expect(classifyUbeSubmitReply({ jobNumber: 1 })).toEqual({
      outcome: 'confirmed',
      jobNumber: '1',
    })
    for (const [raw, token] of [
      ['unknown', 'unknown'],
      [-5, '-5'],
      [{}, 'object'],
      [true, 'boolean'],
    ] as const) {
      expect(classifyUbeSubmitReply({ jobNumber: raw }), token).toEqual({
        outcome: 'uncertain',
        message: `JD Edwards returned an invalid batch job number ("${token}").`,
      })
    }
    expect(classifyUbeSubmitReply({ jobNumber: '9001', jobNbr: '9002' })).toEqual({
      outcome: 'uncertain',
      message: 'JD Edwards returned conflicting batch job numbers in the submission reply.',
    })
    for (const absent of [null, '   ']) {
      expect(classifyUbeSubmitReply({ jobNumber: absent, JCJOBNBR: 42 }), String(absent)).toEqual({
        outcome: 'confirmed',
        jobNumber: '42',
      })
    }
  })

  it('picks combined-evidence copy from the deciding signal', () => {
    const messages = {
      rejectFallback: 'Rejected',
      uncertainFallback: 'Uncertain',
      contradictionFallback: 'Contradiction',
      missingPositiveFallback: 'Missing positive',
    }
    const neutral = classifyMutationOutcome({ foo: 1 })
    const warning = { ...classifyMutationOutcome({ jde__status: 'WARNING' }), message: 'Wire warn' }
    const failed = classifyMutationOutcome({ jde__status: 'ERROR' })
    expect(
      combineServletEvidence({
        effect: 'mutation',
        wire: warning,
        endpoint: { positive: true, negative: false, ambiguous: true, ambiguousMessage: 'Amb' },
        messages,
      }),
    ).toEqual({ outcome: 'uncertain', message: 'Wire warn' })
    expect(
      combineServletEvidence({
        effect: 'mutation',
        wire: { ...neutral, message: 'Wire' },
        endpoint: { positive: true, negative: false, ambiguous: false, message: 'Endpoint' },
        messages,
      }),
    ).toEqual({ outcome: 'confirmed', message: 'Endpoint' })
    expect(
      combineServletEvidence({
        effect: 'mutation',
        wire: { ...failed, message: 'Wire' },
        endpoint: { positive: false, negative: true, ambiguous: false, rejectMessage: 'Endpoint' },
        messages,
      }),
    ).toEqual({ outcome: 'rejected', message: 'Endpoint' })
    expect(
      combineServletEvidence({
        effect: 'mutation',
        wire: { ...neutral, message: 'Wire' },
        endpoint: { positive: false, negative: true, ambiguous: false, possibleWrite: true },
        messages,
      }),
    ).toEqual({ outcome: 'uncertain', message: 'Contradiction' })
  })

  it('names each Form Service error source when a clean node contradicts it', () => {
    const cases: readonly [string, unknown, FormServiceEvidenceHints | undefined][] = [
      ['top-level errors', { fs_A: CLEAN_NODE, errors: ['x'] }, undefined],
      ['top-level sysErrors', { fs_A: CLEAN_NODE, sysErrors: ['x'] }, undefined],
      ['hint errors', { fs_A: CLEAN_NODE }, { errors: ['H'] }],
      ['node errors', { fs_A: CLEAN_NODE, fs_B: { errors: ['x'] } }, undefined],
      ['node sysErrors', { fs_A: CLEAN_NODE, fs_B: { sysErrors: ['x'] } }, undefined],
    ]
    for (const [label, raw, hints] of cases) {
      expect(classifyFormServiceReply(raw, 'mutation', hints), label).toEqual({
        outcome: 'uncertain',
        message: FORM_MIXED,
      })
    }
    // A read has no write to contradict, so the error rejects it.
    expect(classifyFormServiceReply({ fs_A: CLEAN_NODE }, 'read', { errors: ['H'] })).toEqual({
      outcome: 'rejected',
      message: 'H',
    })
    // A node whose only diagnostics are system errors is not clean.
    expect(
      classifyFormServiceReply({ fs_A: { errors: [], sysErrors: ['boom'] } }, 'mutation'),
    ).toEqual({ outcome: 'rejected', message: 'boom' })
  })

  it('reports Form Service warnings and malformed nodes with their own copy', () => {
    expect(
      classifyFormServiceReply({ fs_A: CLEAN_NODE, errors: ['x'] }, 'mutation', {
        warnings: ['W1', 'W2'],
      }),
    ).toEqual({ outcome: 'uncertain', message: 'W1; W2' })
    for (const raw of [{ fs_A: 'x' }, { fs_A: CLEAN_NODE, 'fs_A-B': CLEAN_NODE }]) {
      expect(classifyFormServiceReply(raw, 'mutation')).toEqual({
        outcome: 'uncertain',
        message: FORM_MALFORMED,
      })
    }
    // Expired reads are not wire-uncertain, so form warnings decide them.
    for (const raw of [
      { ...EXPIRED, warnings: ['w'] },
      { ...EXPIRED, fs_A: { warnings: ['w'] } },
    ]) {
      expect(classifyFormServiceReply(raw, 'read')).toEqual({
        outcome: 'uncertain',
        message: FORM_UNCONFIRMED,
      })
    }
  })

  it('stops reading form keys at the reply node budget', () => {
    const reply = (keys: number) => {
      const raw: Record<string, unknown> = { ...EXPIRED }
      for (let index = 1; index < keys; index += 1) {
        raw[`k${index}`] = 1
      }
      return raw
    }
    expect(classifyFormServiceReply(reply(REPLY_NODES_MAX - 1), 'read')).toEqual({
      outcome: 'rejected',
      message: 'JD Edwards Form Service rejected the request.',
    })
    expect(classifyFormServiceReply(reply(REPLY_NODES_MAX), 'read')).toEqual({
      outcome: 'uncertain',
      message: FORM_MALFORMED,
    })
  })

  it('requires form nodes, confirmation evidence, and full cleanliness before confirming', () => {
    expect(classifyFormServiceReply({}, 'read')).toEqual({
      outcome: 'uncertain',
      message: FORM_MISSING,
    })
    expect(classifyFormServiceReply({ fs_A: {} }, 'read')).toEqual({ outcome: 'confirmed' })
    expect(
      classifyFormServiceReply(
        { fs_A: CLEAN_NODE, fs_B: { errors: [], rowsUpdated: 0 } },
        'mutation',
      ),
    ).toEqual({ outcome: 'uncertain', message: FORM_MISSING })
    // A wire acknowledgement confirms a mutation whose nodes carry no diagnostics.
    expect(classifyFormServiceReply({ jde__status: 'SUCCESS', fs_A: {} }, 'mutation')).toEqual({
      outcome: 'confirmed',
    })
    const unmet: FormServiceEvidenceHints = {
      confirmationEvidence: { requiredKeys: ['fs_A.data.x'] },
    }
    expect(classifyFormServiceReply({ fs_A: CLEAN_NODE }, 'read', unmet)).toEqual({
      outcome: 'confirmed',
    })
    expect(
      classifyFormServiceReply({ fs_A: CLEAN_NODE, message: 'Hi' }, 'mutation', unmet),
    ).toEqual({ outcome: 'uncertain', message: FORM_MISSING })
    expect(classifyFormServiceReply({ fs_A: CLEAN_NODE, message: 'Hi' }, 'mutation')).toEqual({
      outcome: 'confirmed',
      message: 'Hi',
    })
  })
})
