import fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  classifyMutationOutcome,
  classifyOutcome,
  classifyReadOutcome,
  classifyReply,
  extractAisErrorMessage,
  hasContinueOnErrorWarning,
  isInvalidAisTokenReply,
  isJdeSuccess,
  REPLY_DEPTH_MAX,
  REPLY_NODES_MAX,
} from './reply.ts'
import { summarizeReply } from './reply-scan.ts'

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

  it('treats blank error/status strings as unpopulated and descends envelope containers & error contexts', () => {
    expect(classifyReply({ error: '', status: '   ' }).status).toBe('ok')
    expect(classifyReply({ error: '   ' }).status).toBe('ok')

    // Envelope descent keys
    expect(classifyReply({ errorDescription: 'JAS session is invalid' }).status).toBe('expired')
    expect(classifyReply({ 'JAS Response': { status: 'ERROR' } }).status).toBe('error')
    expect(classifyReply({ forms: [{ status: 'ERROR' }] }).status).toBe('error')
    expect(classifyReply({ results: { status: 'ERROR' } }).status).toBe('error')
    expect(classifyReply({ userInfo: { message: 'Invalid Token' } }).status).toBe('expired')
    expect(classifyReply({ fs_P4114_W4114A: { status: 'ERROR' } }).status).toBe('error')
    expect(classifyReply({ ServiceRequest1: { status: 'ERROR' } }).status).toBe('error')

    // Nested arbitrary keys are descended once inside error or warning context (propagating across depths)
    expect(classifyReply({ error: { detail: { inner: 'Invalid Token' } } }).status).toBe('expired')
    expect(classifyReply({ warnings: { detail: { inner: 'Invalid Token' } } }).status).toBe(
      'expired',
    )
  })

  it('enforces exact depth, record-key, array-budget, and stop-on-invalid bounds in classifyReply', () => {
    // Exact depth REPLY_DEPTH_MAX (12) is valid; REPLY_DEPTH_MAX + 1 (13) is invalid
    let atMaxDepth: Record<string, unknown> = { status: 'SUCCESS' }
    for (let i = 0; i < REPLY_DEPTH_MAX; i += 1) {
      atMaxDepth = { results: atMaxDepth }
    }
    expect(classifyReply(atMaxDepth).status).toBe('ok')
    expect(classifyReply({ results: atMaxDepth }).status).toBe('invalid')

    // Wide record exact own-key budget: root pop uses 1, leaving REPLY_NODES_MAX - 1 keys valid
    const maxRecord: Record<string, unknown> = {}
    for (let i = 0; i < REPLY_NODES_MAX - 1; i += 1) {
      maxRecord[`k${i}`] = i
    }
    expect(classifyReply(maxRecord).status).toBe('ok')
    maxRecord[`k${REPLY_NODES_MAX}`] = REPLY_NODES_MAX
    expect(classifyReply(maxRecord).status).toBe('invalid')

    // Wide array exact budget: root pop (1) + 'forms' key (1) + array pop (1) = 3, leaving REPLY_NODES_MAX - 3 elements
    const exactArray = Array.from({ length: REPLY_NODES_MAX - 3 }, () => 0)
    expect(classifyReply({ forms: exactArray }).status).toBe('ok')
    const overArray = Array.from({ length: REPLY_NODES_MAX - 2 }, () => 0)
    expect(classifyReply({ forms: overArray }).status).toBe('invalid')

    // Stop-on-invalid short-circuits before scanning remaining siblings on the LIFO stack
    expect(
      classifyReply({
        message: 'Invalid Token',
        errors: Array.from({ length: REPLY_NODES_MAX + 1 }, () => 'e'),
      }).status,
    ).toBe('invalid')
  })

  it('bounds summarizeReply primitives, strings, arrays, record keys, depth, node budget, and char cap', () => {
    expect(summarizeReply(undefined)).toBe('undefined')
    expect(summarizeReply(null)).toBe('null')
    expect(summarizeReply(true)).toBe('true')
    expect(summarizeReply(42)).toBe('42')
    expect(summarizeReply(Symbol('opaque'))).toBe('"[symbol]"')

    // String length 160 untouched vs 161 truncated
    const str160 = 'a'.repeat(160)
    expect(summarizeReply(str160)).toBe(JSON.stringify(str160))
    const str161 = 'a'.repeat(161)
    expect(summarizeReply(str161)).toBe(JSON.stringify(`${'a'.repeat(157)}...`))

    // Array 8 items untouched vs 9 items truncated with ...(1 more)
    const arr8 = [1, 2, 3, 4, 5, 6, 7, 8]
    expect(summarizeReply(arr8)).toBe(JSON.stringify(arr8))
    const arr9 = [1, 2, 3, 4, 5, 6, 7, 8, 9]
    expect(summarizeReply(arr9)).toBe(JSON.stringify([...arr8, '...(1 more)']))

    // Record 12 keys untouched vs 13 keys truncated
    const rec12: Record<string, number> = {}
    for (let i = 0; i < 12; i += 1) {
      rec12[`k${i}`] = i
    }
    expect(summarizeReply(rec12)).toBe(JSON.stringify(rec12))
    const rec13 = { ...rec12, k12: 12 }
    expect(summarizeReply(rec13)).toBe(JSON.stringify({ ...rec12, '...': 'truncated' }))

    // Depth 4 untouched vs depth 5 truncated
    const depth4 = { a: { b: { c: { d: 1 } } } }
    expect(summarizeReply(depth4)).toBe(JSON.stringify(depth4))
    const depth5 = { a: { b: { c: { d: { e: 1 } } } } }
    expect(summarizeReply(depth5)).toBe(
      JSON.stringify({ a: { b: { c: { d: { e: '[Truncated]' } } } } }),
    )

    // Node budget 64 exact: root (1) + 7 groups * (1 array + 8 items) = 1 + 63 = 64 nodes -> untouched
    const makeBudgetTree = (extra: boolean): Record<string, unknown> => {
      const obj: Record<string, unknown> = {}
      for (let g = 0; g < 7; g += 1) {
        obj[`g${g}`] = [1, 2, 3, 4, 5, 6, 7, 8]
      }
      if (extra) {
        obj.g7 = 9
      }
      return obj
    }
    expect(summarizeReply(makeBudgetTree(false))).not.toContain('[Truncated]')
    expect(summarizeReply(makeBudgetTree(true))).toContain('"g7":"[Truncated]"')

    // Encoded JSON exact 512 chars untouched vs 513 chars truncated
    // {"a":"<160>","b":"<160>","c":"<160>","d":"<len>"}
    const base = { a: 'a'.repeat(160), b: 'b'.repeat(160), c: 'c'.repeat(160), d: '' }
    const padLen = 512 - JSON.stringify(base).length
    const exact512 = { ...base, d: 'd'.repeat(padLen) }
    expect(JSON.stringify(exact512).length).toBe(512)
    expect(summarizeReply(exact512)).toBe(JSON.stringify(exact512))

    const over513 = { ...base, d: 'd'.repeat(padLen + 1) }
    expect(JSON.stringify(over513).length).toBe(513)
    const truncated = summarizeReply(over513)
    expect(truncated.length).toBe(512)
    expect(truncated.endsWith('...')).toBe(true)
  })

  it('isolates grid containers and enforces exact bounds in extractAisErrorMessage and pattern scanners', () => {
    // Grid/data containers never leak into extractAisErrorMessage
    expect(extractAisErrorMessage({ data: { message: 'Row text' } })).toBeUndefined()
    expect(extractAisErrorMessage({ gridData: { message: 'Row text' } })).toBeUndefined()
    expect(extractAisErrorMessage({ rowset: { message: 'Row text' } })).toBeUndefined()

    // forms[] and results[] arrays are descended; arbitrary arrays are not
    expect(extractAisErrorMessage({ forms: [{ message: 'Form error' }] })).toBe('Form error')
    expect(extractAisErrorMessage({ results: [{ message: 'Result error' }] })).toBe('Result error')
    expect(extractAisErrorMessage({ items: [{ message: 'Not an error' }] })).toBeUndefined()

    // extractAisErrorMessage exact depth boundary (12 ok, 13 undefined)
    let deepMsg: Record<string, unknown> = { message: 'Deep error' }
    for (let i = 0; i < REPLY_DEPTH_MAX; i += 1) {
      deepMsg = { results: deepMsg }
    }
    expect(extractAisErrorMessage(deepMsg)).toBe('Deep error')
    expect(extractAisErrorMessage({ results: deepMsg })).toBeUndefined()

    // extractAisErrorMessage exact budget boundary (root + 2046 empty + 1 match = 2048 ok; +1 empty = undefined)
    const exactBudgetMsg: Record<string, unknown> = {}
    for (let i = 0; i < REPLY_NODES_MAX - 2; i += 1) {
      exactBudgetMsg[`k${i}`] = {}
    }
    exactBudgetMsg.last = { message: 'At budget' }
    expect(extractAisErrorMessage(exactBudgetMsg)).toBe('At budget')

    const overBudgetMsg: Record<string, unknown> = {}
    for (let i = 0; i < REPLY_NODES_MAX - 1; i += 1) {
      overBudgetMsg[`k${i}`] = {}
    }
    overBudgetMsg.last = { message: 'Over budget' }
    expect(extractAisErrorMessage(overBudgetMsg)).toBeUndefined()

    // Pattern scanner non-record primitives stay false
    expect(isInvalidAisTokenReply({ DocumentNumber: 42, ok: true, empty: null })).toBe(false)
    expect(hasContinueOnErrorWarning({ DocumentNumber: 42, ok: true, empty: null })).toBe(false)
    expect(isInvalidAisTokenReply(null)).toBe(false)
    expect(isInvalidAisTokenReply(42)).toBe(false)

    // Pattern scanner exact depth boundary (12 true, 13 false)
    let deepToken: unknown = 'Invalid Token'
    for (let i = 0; i < REPLY_DEPTH_MAX; i += 1) {
      deepToken = { nested: deepToken }
    }
    expect(isInvalidAisTokenReply(deepToken)).toBe(true)
    expect(isInvalidAisTokenReply({ nested: deepToken })).toBe(false)

    // Pattern scanner exact budget boundary (root array = 1, plus 2047 items = 2048 total pops -> index 0 popped last)
    const exactBudgetTokens: unknown[] = [
      'Invalid Token',
      ...Array.from({ length: REPLY_NODES_MAX - 2 }, () => 0),
    ]
    expect(isInvalidAisTokenReply(exactBudgetTokens)).toBe(true)
    const overBudgetTokens: unknown[] = [
      'Invalid Token',
      ...Array.from({ length: REPLY_NODES_MAX - 1 }, () => 0),
    ]
    expect(isInvalidAisTokenReply(overBudgetTokens)).toBe(false)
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

  it('distinguishes explicit read vs. mutation intent and closes status/message/errorCode drift', () => {
    // Explicit numeric status boundaries
    expect(classifyReply({ status: 199 }).status).toBe('warning')
    expect(classifyReply({ status: 200 }).status).toBe('ok')
    expect(classifyReply({ status: 299 }).status).toBe('ok')
    expect(classifyReply({ status: 300 }).status).toBe('warning')
    expect(classifyReply({ status: 399 }).status).toBe('warning')
    expect(classifyReply({ status: 400 }).status).toBe('error')
    expect(classifyReply({ status: 500 }).status).toBe('error')
    expect(classifyReply({ jde__status: 200 }).status).toBe('warning')

    // String status normalization, unrecognized non-SUCCESS statuses, and errorCode
    expect(classifyReply({ status: '  SUCCESS  ' }).status).toBe('ok')
    expect(classifyReply({ status: '  WARNING  ' }).status).toBe('warning')
    expect(classifyReply({ status: 'Continued on error' }).status).toBe('warning')
    expect(classifyReply({ status: '  Failed  ' }).status).toBe('error')
    expect(classifyReply({ jde__status: 'PENDING' }).status).toBe('warning')
    expect(classifyReply({ jde__status: 'UNKNOWN' }).status).toBe('warning')
    expect(classifyReply({ errorCode: '500', ok: true }).status).toBe('error')
    expect(classifyReply({ errorCode: 500 }).status).toBe('error')
    expect(
      classifyReply(
        { errorCode: 'ITEM_LOCKED', status: 'ERROR' },
        { domainExceptions: ['ITEM_LOCKED'] },
      ).status,
    ).toBe('ok')

    // jde__simpleMessage prefix and type checks
    expect(classifyReply({ jde__simpleMessage: undefined }).status).toBe('ok')
    expect(classifyReply({ jde__simpleMessage: 123 }).status).toBe('warning')
    expect(
      classifyReply({ jde__status: 'SUCCESS', jde__simpleMessage: 'ERROR: Bad lot' }).status,
    ).toBe('error')
    expect(
      classifyReply({ jde__status: 'SUCCESS', jde__simpleMessage: 'WARNING: Tolerance' }).status,
    ).toBe('warning')
    expect(classifyReply({ jde__simpleMessage: 'Order updated' }).status).toBe('ok')

    // Explicit read vs. mutation settlement (classifyReadOutcome / classifyMutationOutcome / classifyOutcome)
    expect(classifyReadOutcome({}).outcome).toBe('uncertain')
    expect(classifyReadOutcome({ message: 'Bare error text' }).outcome).toBe('uncertain')
    expect(classifyReadOutcome({ Count: '28' }).outcome).toBe('confirmed')
    expect(classifyReadOutcome({ Count: '28', message: 'Info' }).outcome).toBe('confirmed')
    expect(classifyReadOutcome({ message: 'Invalid Token' }).outcome).toBe('rejected')
    expect(classifyOutcome({ Count: '28' }, 'read').outcome).toBe('confirmed')
    expect(classifyOutcome({ Count: '28' }, 'mutation').outcome).toBe('uncertain')

    // Live rondo-stacks drift cases MUST never confirm as mutations
    expect(classifyMutationOutcome({ errorCode: '500', ok: true }).outcome).toBe('rejected')
    expect(classifyMutationOutcome({ moreRecords: true, jde__status: 'SUCCESS' }).outcome).toBe(
      'uncertain',
    )
    expect(classifyMutationOutcome({ status: 200 }).outcome).toBe('uncertain')
    expect(classifyMutationOutcome({ ok: true }).outcome).toBe('uncertain')
    expect(classifyMutationOutcome({ jde__simpleMessage: 'Saved' }).outcome).toBe('uncertain')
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

  it('exercises every policy table entry across status, error, warning, message, pattern-isolation, and error-extraction lists', () => {
    // FAILED_STATUSES entries: ERROR, FAIL, FAILED, FAILURE
    for (const status of ['ERROR', 'FAIL', 'FAILED', 'FAILURE']) {
      expect(classifyReply({ status }).status).toBe('error')
    }

    // ERROR_FIELDS entries: error, errors, jde__errors, sysErrors, exception
    expect(classifyReply({ jde__errors: ['Locked'] }).status).toBe('error')
    expect(classifyReply({ sysErrors: [{ DESC: 'JDE fault' }] }).status).toBe('error')
    expect(classifyReply({ exception: 'NullPointerException' }).status).toBe('error')

    // WARNING_FIELDS entries: warnings, jde__warnings, CONTINUED_ON_ERROR, CONTINUE_ON_ERROR
    expect(classifyReply({ jde__warnings: ['Partial batch'] }).status).toBe('warning')
    expect(classifyReply({ CONTINUED_ON_ERROR: true }).status).toBe('warning')
    expect(classifyReply({ CONTINUE_ON_ERROR: true }).status).toBe('warning')

    // MESSAGE_FIELDS descent for token-expiry / continue-on-error detection
    expect(classifyReply({ errorText: 'Invalid token' }).status).toBe('expired')
    expect(classifyReply({ jde__message: 'Session has expired' }).status).toBe('expired')
    expect(classifyReply({ jde__simpleMessage: 'Invalid token' }).status).toBe('expired')

    // IGNORED_PATTERN_KEYS isolation in isInvalidAisTokenReply and hasContinueOnErrorWarning
    expect(isInvalidAisTokenReply({ rowset: [{ note: 'Session has expired' }] })).toBe(false)
    expect(isInvalidAisTokenReply({ gridData: { rows: [{ note: 'Invalid token' }] } })).toBe(false)
    expect(hasContinueOnErrorWarning({ rowset: [{ note: 'Continue on error' }] })).toBe(false)
    expect(hasContinueOnErrorWarning({ gridData: { note: 'Continue on error' } })).toBe(false)

    // CONTINUE_ON_ERROR_KEYS entries
    expect(hasContinueOnErrorWarning({ CONTINUED_ON_ERROR: true })).toBe(true)
    expect(hasContinueOnErrorWarning({ CONTINUE_ON_ERROR: true })).toBe(true)

    // Error array object key priority: DESC, TITLE, message, errorText
    expect(extractAisErrorMessage({ sysErrors: [{ TITLE: 'Batch lock' }] })).toBe('Batch lock')
    expect(extractAisErrorMessage({ errors: [{ message: 'Invalid branch' }] })).toBe(
      'Invalid branch',
    )
    expect(extractAisErrorMessage({ errors: [{ errorText: 'Qty exceeds on-hand' }] })).toBe(
      'Qty exceeds on-hand',
    )

    // Direct record message keys: errorText, jde__message, error, exception
    expect(extractAisErrorMessage({ errorText: 'Direct errorText' })).toBe('Direct errorText')
    expect(extractAisErrorMessage({ jde__message: 'Direct jde__message' })).toBe(
      'Direct jde__message',
    )
    expect(extractAisErrorMessage({ error: 'Direct error' })).toBe('Direct error')
    expect(extractAisErrorMessage({ exception: 'Direct exception' })).toBe('Direct exception')

    // Error array keys: jde__errors
    expect(extractAisErrorMessage({ jde__errors: ['Orchestration failure'] })).toBe(
      'Orchestration failure',
    )

    // summarizeReply catch path on throwing Proxy ownKeys returns exact sentinel
    const unserializable = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('ownKeys failed')
        },
      },
    )
    expect(summarizeReply(unserializable)).toBe('[Unserializable reply]')
  })
})
