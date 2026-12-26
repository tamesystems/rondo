import * as fc from 'fast-check'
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
  it.each(['errors', 'forms', 'pattern', 'primitive acknowledgement'] as const)(
    'bounds array reads for %s',
    (shape) => {
      let reads = 0
      const entries = new Proxy(Array<unknown>(5000).fill(shape === 'errors' ? null : 0), {
        get(target, key, receiver) {
          if (typeof key === 'string' && /^\d+$/.test(key)) {
            reads += 1
          }
          return Reflect.get(target, key, receiver)
        },
      })
      if (shape === 'errors') {
        expect(classifyMutationOutcome({ errors: entries }).outcome).toBe('uncertain')
      } else if (shape === 'forms') {
        expect(extractAisErrorMessage({ forms: entries })).toBeUndefined()
      } else if (shape === 'pattern') {
        expect(isInvalidAisTokenReply(entries)).toBe(false)
      } else {
        expect(classifyMutationOutcome({ jde__status: 'SUCCESS', extra: entries }).outcome).toBe(
          'uncertain',
        )
      }
      expect(reads).toBeLessThanOrEqual(REPLY_NODES_MAX)
    },
  )

  it('skips key discovery on non-record message and pattern inputs', () => {
    let enumerations = 0
    const handler: ProxyHandler<object> = {
      ownKeys(target) {
        enumerations += 1
        return Reflect.ownKeys(target)
      },
    }
    expect(extractAisErrorMessage(new Proxy([], handler))).toBeUndefined()
    expect(enumerations).toBe(0)
    const callback = Object.assign(() => undefined, { CONTINUE_ON_ERROR: true })
    expect(hasContinueOnErrorWarning(new Proxy(callback, handler))).toBe(false)
    expect(enumerations).toBe(0)
  })

  it('reserves the remaining budget before inspecting a record for pattern markers', () => {
    const record = Object.fromEntries(Array.from({ length: REPLY_NODES_MAX - 1 }, (_, i) => [i, 0]))
    expect(hasContinueOnErrorWarning({ ...record, CONTINUE_ON_ERROR: true })).toBe(false)
    delete record[0]
    expect(hasContinueOnErrorWarning({ ...record, CONTINUE_ON_ERROR: true })).toBe(true)
  })

  it('uses the reply message when the custom diagnostic is blank', () => {
    expect(classifyReply({ message: 'Bad item' }, { businessMessage: () => '   ' }).message).toBe(
      'Bad item',
    )
  })

  it('recognizes padded success in each acknowledgement status field', () => {
    for (const raw of [
      { status: ' SUCCESS ' },
      { jde__status: ' success ' },
      { ServiceRequest1: { status: ' Success ' } },
    ]) {
      expect(classifyMutationOutcome(raw)).toMatchObject({
        outcome: 'confirmed',
        replyStatus: 'ok',
      })
    }
  })

  it.each(['rowset', 'gridData'])(
    'ignores %s inside an error when inspecting token expiry',
    (key) => {
      expect(
        classifyReply({ errors: [{ DESC: 'Bad item', [key]: [{ note: 'Invalid Token' }] }] })
          .status,
      ).toBe('error')
      expect(classifyReply({ errors: [{ DESC: 'Invalid Token' }] }).status).toBe('expired')
    },
  )

  it('requires independent acknowledgement for a configured domain exception', () => {
    const policy = { domainExceptions: ['INFO'] }
    const raw = { jde__status: 'SUCCESS', errorCode: 'INFO' }
    expect(classifyMutationOutcome(raw, policy).outcome).toBe('confirmed')
    expect(classifyMutationOutcome({ ...raw, rowset: [] }, policy).outcome).toBe('confirmed')
    const nestedGrid = { rowset: [], errorCode: 'INFO' }
    expect(classifyMutationOutcome({ ...raw, report: nestedGrid }, policy).outcome).toBe(
      'uncertain',
    )
    let metadata: Record<string, unknown> = {}
    for (let level = 0; level < 9; level++) {
      metadata = { nested: metadata }
    }
    expect(classifyMutationOutcome({ ...raw, rowset: [], metadata }, policy).outcome).toBe(
      'uncertain',
    )
    expect(classifyMutationOutcome({ ...raw, moreRecords: true }, policy).outcome).toBe('uncertain')
    expect(classifyMutationOutcome({ errorCode: 'INFO' }, policy).outcome).toBe('uncertain')
    expect(classifyMutationOutcome(raw).outcome).toBe('uncertain')
  })

  it('inspects missing, malformed, and structured diagnostics without throwing', () => {
    for (const raw of [
      null,
      undefined,
      [],
      'text',
      {},
      { errors: [null, { DESC: 'Bad item' }] },
      { status: 400, jde__simpleMessage: false },
      { error: { detail: 'Bad item' } },
    ]) {
      expect(() => classifyMutationOutcome(raw)).not.toThrow()
      expect(() => extractAisErrorMessage(raw)).not.toThrow()
      expect(() => isInvalidAisTokenReply(raw)).not.toThrow()
    }
  })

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

    // Inherited prototype properties are ignored (own-property isolation)
    const protoCarrier = Object.create({
      status: 'ERROR',
      errors: ['Inherited prototype error'],
    }) as Record<string, unknown>
    protoCarrier.jde__status = 'SUCCESS'
    expect(classifyReply(protoCarrier).status).toBe('ok')

    // Array pre-check fails fast as 'invalid' before popping LIFO tail elements and accounts for queued work.length
    const tailExpired = [...Array.from({ length: REPLY_NODES_MAX - 5 }, () => 0), 'Invalid Token']
    // Root (1) + 2 keys (2) + forms array pop (1) = 4 consumed -> remaining budget = REPLY_NODES_MAX - 4,
    // with 1 sibling ('results') queued -> allowed length = REPLY_NODES_MAX - 5.
    // Adding one extra element (length REPLY_NODES_MAX - 4) exceeds budget - work.length and must fail as 'invalid', not 'expired'.
    expect(
      classifyReply({
        results: 'ok',
        forms: [0, ...tailExpired],
      }).status,
    ).toBe('invalid')

    // Nested arrays inside envelope containers also enforce REPLY_DEPTH_MAX
    let deepArray: unknown = { status: 'ERROR' }
    for (let i = 0; i < REPLY_DEPTH_MAX; i += 1) {
      deepArray = [deepArray]
    }
    expect(classifyReply({ forms: deepArray }).status).toBe('invalid')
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

    // Depth 4 untouched vs depth 5 truncated (both objects and nested arrays)
    const depth4 = { a: { b: { c: { d: 1 } } } }
    expect(summarizeReply(depth4)).toBe(JSON.stringify(depth4))
    const depth5 = { a: { b: { c: { d: { e: 1 } } } } }
    expect(summarizeReply(depth5)).toBe(
      JSON.stringify({ a: { b: { c: { d: { e: '[Truncated]' } } } } }),
    )
    expect(summarizeReply([[[[[1]]]]])).toBe(JSON.stringify([[[[['[Truncated]']]]]]))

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
    // Grid/data containers and non-record values never leak into extractAisErrorMessage
    expect(extractAisErrorMessage(null)).toBeUndefined()
    expect(extractAisErrorMessage('plain string')).toBeUndefined()
    expect(extractAisErrorMessage([{ message: 'Array item' }])).toBeUndefined()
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
  it('settles errors using the partial commit evidence for the attempt', () => {
    const error = { jde__status: 'ERROR', message: 'Second row failed' }
    expect(classifyMutationOutcome(error, {}, true).outcome).toBe('uncertain')
    expect(classifyOutcome(error, 'mutation', {}, false).outcome).toBe('rejected')
    expect(classifyOutcome({ status: 503 }, 'mutation', {}, false).outcome).toBe('uncertain')
  })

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
    expect(classifyMutationOutcome(raw).outcome).toBe('uncertain')
    expect(classifyOutcome(raw, 'mutation').outcome).toBe('uncertain')
  })

  it.each(['DESC', 'TITLE', 'message', 'errorText'])(
    'recognizes a structured business error with %s',
    (key) => {
      expect(classifyMutationOutcome({ errors: [{ [key]: 'Bad item' }] }).outcome).toBe('rejected')
    },
  )

  it('rejects complete business errors and preserves envelope diagnostics for ambiguous errors', () => {
    const badForm = { fs_A: { errors: [{ CODE: '0147' }] } }
    expect(classifyMutationOutcome({ forms: [badForm] }).outcome).toBe('rejected')
    expect(classifyMutationOutcome({ forms: [badForm, { fs_B: { errors: [] } }] }).outcome).toBe(
      'uncertain',
    )
    expect(classifyMutationOutcome({ forms: [badForm, { fs_B: {} }] }).outcome).toBe('uncertain')
    expect(classifyMutationOutcome({ errors: ['Bad item'], moreRecords: false }).outcome).toBe(
      'rejected',
    )
    expect(classifyMutationOutcome({ status: 503 })).toMatchObject({
      replyStatus: 'error',
      outcome: 'uncertain',
    })
    expect(classifyReadOutcome({ status: 503 }).outcome).toBe('rejected')
    expect(classifyMutationOutcome({ errors: [{}] }).outcome).toBe('uncertain')
    expect(classifyMutationOutcome({ error: { detail: 'Bad item' } }).outcome).toBe('rejected')
    expect(classifyMutationOutcome({ error: true }).outcome).toBe('uncertain')
  })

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

  it('property: {} and arbitrary objects without explicit SUCCESS or forms are never confirmed', async () => {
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

    await fc.assert(
      fc.property(arbitraryPayload, (payload) => {
        expect(classifyMutationOutcome(payload).outcome).not.toBe('confirmed')
      }),
    )
  })

  it('property: warning/continue-on-error replies always settle uncertain', async () => {
    await fc.assert(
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

const WIRE_MATRIX_SHAPES = [
  'empty',
  'bare-message',
  'unrecognized',
  'explicit-success',
  'sr1-form-ack',
  'root-form-ack',
  'root-form-ack-with-success',
] as const

type WireMatrixShape = (typeof WIRE_MATRIX_SHAPES)[number]

function buildWireMatrixEnvelope(
  shape: WireMatrixShape,
  hasError: boolean,
  hasWarning: boolean,
  isExpired: boolean,
  isTruncated: boolean,
): Record<string, unknown> {
  const envelope: Record<string, unknown> = {}
  if (shape === 'bare-message') {
    envelope['message'] = 'Info note'
  } else if (shape === 'unrecognized') {
    envelope['foo'] = 1
  } else if (shape === 'explicit-success') {
    envelope['jde__status'] = 'SUCCESS'
  } else if (shape === 'sr1-form-ack') {
    envelope['ServiceRequest1'] = { forms: [{ fs_P4114_W4114A: { errors: [] } }] }
  } else if (shape === 'root-form-ack') {
    envelope['forms'] = [{ fs_P4114_W4114A: { errors: [] } }]
  } else if (shape === 'root-form-ack-with-success') {
    envelope['jde__status'] = 'SUCCESS'
    envelope['forms'] = [{ fs_P4114_W4114A: { errors: [] } }]
  }
  if (hasError) {
    envelope['errors'] = ['Business error']
  }
  if (hasWarning) {
    envelope['warnings'] = ['Business warning']
  }
  if (isExpired) {
    envelope['message'] = 'JAS session is invalid'
  }
  if (isTruncated) {
    envelope['moreRecords'] = true
  }
  return envelope
}

const NO_MUTATION_ACK_SHAPES = new Set<WireMatrixShape>([
  'empty',
  'bare-message',
  'unrecognized',
  'root-form-ack',
])

function assertWireMatrixRow(params: {
  readonly effect: 'read' | 'mutation'
  readonly shape: WireMatrixShape
  readonly hasError: boolean
  readonly hasWarning: boolean
  readonly isExpired: boolean
  readonly isTruncated: boolean
}): 'mut-confirmed' | 'mut-rejected' | 'mut-uncertain' | 'read-confirmed' | 'read-other' {
  const { effect, shape, hasError, hasWarning, isExpired, isTruncated } = params
  const reply = buildWireMatrixEnvelope(shape, hasError, hasWarning, isExpired, isTruncated)
  const { outcome } = classifyOutcome(reply, effect)
  const hasProblem = hasError || hasWarning || isExpired
  if (effect === 'mutation') {
    if (outcome === 'confirmed') {
      expect(hasProblem || isTruncated).toBe(false)
      expect(NO_MUTATION_ACK_SHAPES.has(shape)).toBe(false)
      return 'mut-confirmed'
    }
    if (outcome === 'rejected') {
      expect(hasError).toBe(true)
      return 'mut-rejected'
    }
    return 'mut-uncertain'
  }
  if (outcome === 'confirmed') {
    const lacksReadPayload = (shape === 'empty' || shape === 'bare-message') && !isTruncated
    expect(hasProblem || lacksReadPayload).toBe(false)
    return 'read-confirmed'
  }
  return 'read-other'
}

function buildRowsetIsolationPayload(
  envExpired: boolean,
  envWarning: boolean,
  envFailure: boolean,
  scaryRowset: boolean,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    fs_DATABROWSE_F41021: {
      errors: [],
      warnings: [],
      data: {
        message: 'Row business message',
        gridData: {
          message: 'Grid business message',
          rowset: scaryRowset
            ? [
                {
                  F41021_DESC: 'Invalid Token. JAS session is invalid. Continued on error.',
                  status: 'ERROR',
                  message: 'Rowset business message',
                },
              ]
            : [{ F41021_DESC: 'Clean row' }],
        },
      },
    },
  }
  if (envExpired) {
    payload['message'] = 'JAS session is invalid'
  }
  if (envWarning) {
    payload['warnings'] = ['Continued on error']
  }
  if (envFailure) {
    payload['errors'] = ['Envelope failure']
  }
  return payload
}

function assertRowsetIsolationCase(
  envExpired: boolean,
  envWarning: boolean,
  envFailure: boolean,
  scaryRowset: boolean,
): 'isolated' | 'expired-precedence' | 'other' {
  const payload = buildRowsetIsolationPayload(envExpired, envWarning, envFailure, scaryRowset)
  const status = classifyReply(payload).status
  if (envExpired) {
    expect(status).toBe('expired')
    return envFailure && envWarning ? 'expired-precedence' : 'other'
  }
  if (envWarning) {
    expect(status).toBe('warning')
    return 'other'
  }
  if (envFailure) {
    expect(status).toBe('error')
    return 'other'
  }
  expect(status).toBe('ok')
  if (scaryRowset) {
    expect(extractAisErrorMessage(payload)).toBeUndefined()
    expect(isInvalidAisTokenReply(payload)).toBe(false)
    expect(hasContinueOnErrorWarning(payload)).toBe(false)
    return 'isolated'
  }
  return 'other'
}

describe('exhaustive decision tables & bounds for reply and reply-scan', () => {
  it('enforces positive-evidence confirmation lattice across all 224 effect x envelope combinations', () => {
    const counts = new Map<string, number>()
    for (const effect of ['read', 'mutation'] as const) {
      for (const shape of WIRE_MATRIX_SHAPES) {
        for (const hasError of [false, true]) {
          for (const hasWarning of [false, true]) {
            for (const isExpired of [false, true]) {
              for (const isTruncated of [false, true]) {
                const tag = assertWireMatrixRow({
                  effect,
                  shape,
                  hasError,
                  hasWarning,
                  isExpired,
                  isTruncated,
                })
                counts.set(tag, (counts.get(tag) ?? 0) + 1)
              }
            }
          }
        }
      }
    }
    expect(counts.get('mut-confirmed')).toBeGreaterThan(0)
    expect(counts.get('mut-rejected')).toBeGreaterThan(0)
    expect(counts.get('mut-uncertain')).toBeGreaterThan(0)
    expect(counts.get('read-confirmed')).toBeGreaterThan(0)
  })

  it('isolates rowset/gridData text and enforces expired > warning > error precedence across all 16 combinations', () => {
    const tags: string[] = []
    for (const envExpired of [false, true]) {
      for (const envWarning of [false, true]) {
        for (const envFailure of [false, true]) {
          for (const scaryRowset of [false, true]) {
            tags.push(assertRowsetIsolationCase(envExpired, envWarning, envFailure, scaryRowset))
          }
        }
      }
    }
    expect(tags.filter((t) => t === 'isolated').length).toBeGreaterThan(0)
    expect(tags.filter((t) => t === 'expired-precedence').length).toBeGreaterThan(0)
  })

  it('verifies exact REPLY_DEPTH_MAX, REPLY_NODES_MAX boundaries and arbitrary scary rowset isolation', async () => {
    for (let depth = REPLY_DEPTH_MAX - 2; depth <= REPLY_DEPTH_MAX + 4; depth += 1) {
      let nested: Record<string, unknown> = { status: 'SUCCESS' }
      for (let i = 0; i < depth; i += 1) {
        nested = { results: nested }
      }
      expect(classifyReply(nested).status).toBe(depth <= REPLY_DEPTH_MAX ? 'ok' : 'invalid')
    }

    for (let keys = REPLY_NODES_MAX - 2; keys <= REPLY_NODES_MAX + 1; keys += 1) {
      const record: Record<string, unknown> = {}
      for (let i = 0; i < keys; i += 1) {
        record[`k${i}`] = i
      }
      expect(classifyReply(record).status).toBe(keys >= REPLY_NODES_MAX ? 'invalid' : 'ok')
    }

    await fc.assert(
      fc.property(
        fc.constantFrom(
          'Invalid Token',
          'JAS session is invalid',
          'Continued on error',
          'FAILED: simulated row note',
          'ERROR: business text',
        ),
        fc.string({ maxLength: 32 }),
        (scaryToken, extra) => {
          const payload = {
            fs_DATABROWSE_F41021: {
              errors: [],
              warnings: [],
              data: {
                gridData: {
                  rowset: [{ DESC: `${scaryToken} ${extra}`, status: 'ERROR' }],
                },
              },
            },
          }
          expect(classifyReply(payload).status).toBe('ok')
          expect(isInvalidAisTokenReply(payload)).toBe(false)
          expect(hasContinueOnErrorWarning(payload)).toBe(false)
        },
      ),
      { numRuns: 60, seed: 2026 },
    )
  })
})
