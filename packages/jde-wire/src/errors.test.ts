import { describe, expect, it } from 'vite-plus/test'

import { assert, assertNever } from './assert.ts'
import { isJdeConfigurationError, isJdeError, JdeConfigurationError, JdeError } from './errors.ts'
import { isStandardSchema, validateSync } from './standard-schema.ts'
import type { StandardSchemaV1 } from './standard-schema.ts'

describe('assert helpers', () => {
  it('passes truthy invariants and throws on violations', () => {
    expect(() => assert(true, 'ok')).not.toThrow()
    expect(() => assert(false, 'boom')).toThrow('Invariant violated: boom')
    expect(() => assertNever('unexpected' as never)).toThrow('Unexpected value: unexpected')
  })
})

describe('JdeError and cross-copy Symbol.for branding', () => {
  it('attaches controlled metadata and defaults dispatch safely', () => {
    const uncertain = new JdeError('uncertain')
    expect(uncertain.code).toBe('uncertain')
    expect(uncertain.dispatch).toBe('sent')
    expect(isJdeError(uncertain)).toBe(true)
    expect(isJdeConfigurationError(uncertain)).toBe(false)

    const rejected = new JdeError('rejected', {
      dispatch: 'sent',
      status: 200,
      businessMessage: 'Location is invalid.',
      domainCode: '0147',
    })
    expect(rejected.code).toBe('rejected')
    expect(rejected.dispatch).toBe('sent')
    expect(rejected.status).toBe(200)
    expect(rejected.businessMessage).toBe('Location is invalid.')
    expect(rejected.domainCode).toBe('0147')
    expect(isJdeError(rejected)).toBe(true)
  })

  it('requires explicit not-sent evidence except for configuration errors', () => {
    for (const code of [
      'network',
      'credentials',
      'expired',
      'protocol',
      'cancelled',
      'rejected',
      'uncertain',
      'domain',
    ] as const) {
      expect(new JdeError(code).dispatch).toBe('sent')
      expect(new JdeError(code, { dispatch: 'not-sent' }).dispatch).toBe('not-sent')
    }
    expect(new JdeError('configuration').dispatch).toBe('not-sent')
  })

  it('brands JdeConfigurationError with code configuration and dispatch not-sent', () => {
    const err = new JdeConfigurationError('Bad path')
    expect(err.code).toBe('configuration')
    expect(err.dispatch).toBe('not-sent')
    expect(err.message).toBe('Bad path')
    expect(isJdeError(err)).toBe(true)
    expect(isJdeConfigurationError(err)).toBe(true)
  })

  it('recognizes cross-copy Symbol.for branded errors without relying on instanceof', () => {
    const foreign = Object.assign(new Error('from another copy'), {
      code: 'network',
      dispatch: 'sent',
    })
    Object.defineProperty(foreign, Symbol.for('@tamesystems/jde-wire/JdeError'), { value: true })
    expect(isJdeError(foreign)).toBe(true)
    expect(isJdeConfigurationError(foreign)).toBe(false)

    expect(isJdeError(new Error('plain'))).toBe(false)
    expect(isJdeError(null)).toBe(false)
    expect(isJdeError({})).toBe(false)
  })
})

describe('Standard Schema v1 sync enforcement', () => {
  it('validates synchronous Standard Schema v1 validators', () => {
    const syncSchema: StandardSchemaV1<string, string> = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate(value) {
          if (typeof value === 'string' && value.length > 0) {
            return { value: value.trim() }
          }
          return { issues: [{ message: 'Expected non-empty string' }] }
        },
      },
    }
    expect(isStandardSchema(syncSchema)).toBe(true)
    expect(isStandardSchema({})).toBe(false)
    expect(isStandardSchema(null)).toBe(false)

    expect(validateSync(syncSchema, '  abc  ', 'item')).toEqual({ value: 'abc' })
    expect(validateSync(syncSchema, '', 'item')).toEqual({
      issues: [{ message: 'Expected non-empty string' }],
    })
  })

  it('throws JdeConfigurationError synchronously when a schema returns a Promise or thenable', () => {
    const asyncSchema: StandardSchemaV1<string, string> = {
      '~standard': {
        version: 1,
        vendor: 'test-async',
        async validate(value) {
          return { value: String(value) }
        },
      },
    }

    let caught: unknown
    try {
      validateSync(asyncSchema, 'hello', 'test input')
    } catch (err) {
      caught = err
    }
    expect(isJdeConfigurationError(caught)).toBe(true)
    expect((caught as JdeConfigurationError).dispatch).toBe('not-sent')
    expect((caught as JdeConfigurationError).message).toContain('Asynchronous Standard Schema')

    const rejectingThenableSchema: StandardSchemaV1<string, string> = {
      '~standard': {
        version: 1,
        vendor: 'test-reject',
        validate() {
          return Promise.reject(new Error('async boom'))
        },
      },
    }
    expect(() => validateSync(rejectingThenableSchema, 'x', 'rejecting')).toThrow(
      JdeConfigurationError,
    )
  })

  it('rejects malformed non-standard schemas with JdeConfigurationError', () => {
    expect(() => validateSync({} as StandardSchemaV1, 'x')).toThrow(JdeConfigurationError)
  })
})
