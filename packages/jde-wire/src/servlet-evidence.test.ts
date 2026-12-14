import fc from 'fast-check'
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
  })

  it('property: non-numeric UBE jobNumber strings never confirm', () => {
    fc.assert(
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
