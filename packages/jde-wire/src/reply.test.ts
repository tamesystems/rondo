import fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  classifyMutationOutcome,
  classifyReply,
  extractAisErrorMessage,
  hasContinueOnErrorWarning,
  isInvalidAisTokenReply,
  isJdeSuccess,
  REPLY_DEPTH_MAX,
  REPLY_NODES_MAX,
} from './reply.ts'

describe('classifyReply and envelope helpers', () => {
  it('classifies success, error, warning, expired, and invalid envelopes accurately', () => {
    const transferOk = {
      jde__status: 'SUCCESS',
      DocumentNumber: 840129,
    }
    expect(classifyReply(transferOk).status).toBe('ok')
    expect(isJdeSuccess(transferOk)).toBe(true)

    const validationError = {
      jde__status: 'ERROR',
      jde__simpleMessage: 'ERROR: Location Z-99-99 is not valid for Branch/Plant 30.',
      ServiceRequest1: {
        fs_P4113_W4113A: {
          errors: [{ CODE: '0147', DESC: 'Location Z-99-99 does not exist in F4100.' }],
        },
      },
    }
    const errResult = classifyReply(validationError)
    expect(errResult.status).toBe('error')
    expect(errResult.message).toBe('ERROR: Location Z-99-99 is not valid for Branch/Plant 30.')
    expect(isJdeSuccess(validationError)).toBe(false)

    const continueOnError = {
      jde__status: 'WARNING',
      jde__simpleMessage: 'WARNING: Orchestration continued on error after step FormRequest_P4312.',
      ServiceRequest1: {
        status: 'WARNING',
        errors: [{ CODE: '4140', TITLE: 'Warning: Over-Receipt Tolerance Exceeded' }],
      },
    }
    expect(classifyReply(continueOnError).status).toBe('warning')
    expect(hasContinueOnErrorWarning(continueOnError)).toBe(true)

    const expired = {
      message: 'Invalid Token. JAS session is invalid or expired.',
    }
    expect(classifyReply(expired).status).toBe('expired')
    expect(isInvalidAisTokenReply(expired)).toBe(true)

    expect(classifyReply(null).status).toBe('invalid')
    expect(classifyReply(undefined).status).toBe('invalid')
    expect(classifyReply([]).status).toBe('invalid')
    expect(classifyReply('plain text').status).toBe('invalid')
    expect(classifyReply('JAS session is invalid')).toMatchObject({
      status: 'expired',
      message: 'JAS session is invalid',
    })
    expect(classifyReply('Continued on error')).toMatchObject({
      status: 'warning',
      message: 'Continued on error',
    })
    expect(classifyReply({ error: {} }).status).toBe('ok')
    expect(classifyReply({ error: { detail: 'bad' } }).status).toBe('error')
    expect(classifyReply({ status: 'Invalid Token' }).status).toBe('expired')
    expect(classifyReply({ warnings: ['Over-tolerance'] }).status).toBe('warning')
    expect(hasContinueOnErrorWarning({ CONTINUE_ON_ERROR: true })).toBe(true)
  })

  it('honors domainExceptions and custom businessMessage policy', () => {
    const domainReply = {
      errorCode: 'ITEM_LOCKED',
      detail: 'Held by batch 91',
    }
    expect(classifyReply(domainReply).status).toBe('error')
    expect(
      classifyReply(domainReply, {
        domainExceptions: ['ITEM_LOCKED'],
        businessMessage: () => 'Item is temporarily locked.',
      }),
    ).toMatchObject({
      status: 'ok',
      domainCode: 'ITEM_LOCKED',
      message: 'Item is temporarily locked.',
    })
  })

  it('never scans grid rowset or gridData business text as envelope errors or expiry', () => {
    const browseWithScaryRowText = {
      fs_DATABROWSE_F41021: {
        errors: [],
        warnings: [],
        data: {
          gridData: {
            summary: { records: 1, moreRecords: false },
            rowset: [
              {
                F41021_DESC: 'Invalid Token. JAS session is invalid. Continued on error.',
                status: 'ERROR',
                errors: ['Not an envelope error'],
              },
            ],
          },
        },
      },
    }
    expect(classifyReply(browseWithScaryRowText).status).toBe('ok')
    expect(isInvalidAisTokenReply(browseWithScaryRowText)).toBe(false)
    expect(hasContinueOnErrorWarning(browseWithScaryRowText)).toBe(false)
  })

  it('enforces REPLY_DEPTH_MAX and REPLY_NODES_MAX bounds', () => {
    let deep: Record<string, unknown> = { message: 'leaf' }
    for (let i = 0; i <= REPLY_DEPTH_MAX + 2; i += 1) {
      deep = { results: deep }
    }
    expect(classifyReply(deep).status).toBe('invalid')

    const wideErrors = Array.from({ length: REPLY_NODES_MAX + 10 }, () => 'e')
    expect(classifyReply({ errors: wideErrors }).status).toBe('invalid')
  })

  it('redacts sensitive fields and handles circular structures in rawSummary', () => {
    const payload: Record<string, unknown> = {
      jde__status: 'SUCCESS',
      token: 'super-secret-ais-token',
      password: 'do-not-log-password',
      authorization: 'Bearer secret',
    }
    payload.self = payload
    const classified = classifyReply(payload)
    expect(classified.rawSummary).toContain('[REDACTED]')
    expect(classified.rawSummary).toContain('[Circular]')
    expect(classified.rawSummary).not.toContain('super-secret-ais-token')
    expect(classified.rawSummary).not.toContain('do-not-log-password')
    expect(classified.rawSummary.length).toBeLessThanOrEqual(512)
  })

  it('extracts concise messages from sysErrors and nested form errors', () => {
    expect(
      extractAisErrorMessage({
        sysErrors: [{ TITLE: 'Record Locked', DESC: 'Row locked by another user.' }],
      }),
    ).toBe('Row locked by another user.')
    expect(
      extractAisErrorMessage({
        ServiceRequest1: { fs_P4114_W4114A: { errors: ['Invalid quantity'] } },
      }),
    ).toBe('Invalid quantity')
  })
})

describe('classifyMutationOutcome', () => {
  it('requires positive confirmation evidence and never treats {} as confirmed', () => {
    expect(classifyMutationOutcome({}).outcome).toBe('uncertain')
    expect(classifyMutationOutcome(null).outcome).toBe('uncertain')
    expect(classifyMutationOutcome({ DocumentNumber: 42 }).outcome).toBe('uncertain')
    expect(classifyMutationOutcome({ jde__status: 'SUCCESS' }).outcome).toBe('confirmed')
    expect(
      classifyMutationOutcome({
        ServiceRequest1: { forms: [{ fs_P4114_W4114A: { errors: [] } }] },
      }).outcome,
    ).toBe('confirmed')
    const errOutcome = classifyMutationOutcome({ jde__status: 'ERROR', message: 'Bad item' })
    expect(errOutcome.outcome).toBe('rejected')
    expect(errOutcome.message).toBe('Bad item')
    expect('domainCode' in errOutcome).toBe(false)

    const domainOutcome = classifyMutationOutcome(
      { errorCode: 'ITEM_LOCKED', detail: 'Held' },
      { domainExceptions: ['ITEM_LOCKED'], businessMessage: () => 'Locked' },
    )
    expect(domainOutcome.outcome).toBe('uncertain')
    expect(domainOutcome.domainCode).toBe('ITEM_LOCKED')
    expect(domainOutcome.message).toBe('Locked')

    const cleanSuccess = classifyMutationOutcome({ jde__status: 'SUCCESS' })
    expect(cleanSuccess.outcome).toBe('confirmed')
    expect('message' in cleanSuccess).toBe(false)
    expect('domainCode' in cleanSuccess).toBe(false)
    expect(
      classifyMutationOutcome({
        jde__status: 'WARNING',
        errors: ['Partial'],
      }).outcome,
    ).toBe('uncertain')
    expect(
      classifyMutationOutcome({ message: 'Invalid Token. JAS session is invalid.' }).outcome,
    ).toBe('uncertain')
  })

  it('property: {} and arbitrary objects without explicit SUCCESS or forms are never confirmed', () => {
    const safeKey = fc
      .string({ minLength: 1, maxLength: 16 })
      .filter(
        (key) =>
          key !== 'jde__status' && key !== 'status' && key !== 'ServiceRequest1' && key !== 'forms',
      )
    const arbitraryPayload = fc.dictionary(
      safeKey,
      fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.constant(null)),
    )

    fc.assert(
      fc.property(arbitraryPayload, (payload) => {
        expect(classifyMutationOutcome(payload).outcome).not.toBe('confirmed')
      }),
    )
  })

  it('property: warning/continue-on-error replies always settle uncertain', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 40 }), (detail) => {
        const reply = {
          jde__status: 'WARNING',
          jde__simpleMessage: `Continue on error: ${detail}`,
          errors: [detail],
        }
        expect(classifyMutationOutcome(reply).outcome).toBe('uncertain')
      }),
    )
  })
})
