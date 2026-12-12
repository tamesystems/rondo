import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vite-plus/test'

import { appliesTo, gapIn, readRun, selectMutants, testMutation } from './mutation-check.ts'
import { MUTANTS } from './mutants.ts'

describe('the mutant list', () => {
  it('still matches the code, so a refactor can’t quietly retire a check', () => {
    const stale = MUTANTS.filter((mutant) => !appliesTo(mutant, readFileSync(mutant.file, 'utf8')))
    expect(stale.map((mutant) => mutant.name)).toEqual([])
  })
})

describe('a break triaged as stopped by a production invariant', () => {
  const mutant = { name: 'm', file: 'f', find: 'a', replace: 'b', crashes: 'is a numeric field' }
  const crash = (detail: string) => ({ kind: 'crashed', by: 'a > b', detail }) as const

  it('passes only when that invariant is what stopped it', () => {
    expect(gapIn(mutant, crash('Error: Price is a numeric field'))).toBeUndefined()
  })

  it.each([
    ['a different crash', crash('TypeError: x is undefined')],
    ['a timeout', { kind: 'inconclusive', reason: 'timed out' } as const],
    ['a survivor', { kind: 'survived' } as const],
  ])('%s still needs attention', (_, verdict) => {
    expect(gapIn(mutant, verdict)).toBeDefined()
  })
})

describe('what counts as a kill', () => {
  const failedTest = ' FAIL  app/a.test.ts > the workflow > stops\nAssertionError: nope'

  it('a named test that failed', () => {
    expect(readRun(1, failedTest)).toEqual({
      kind: 'killed',
      by: 'app/a.test.ts > the workflow > stops',
    })
  })

  it('a model-based test divergence from @xstate/test', () => {
    expect(
      readRun(
        1,
        ' FAIL  app/a.model.test.ts > model > diverges\nModelTestFailureError: observation diverged',
      ),
    ).toEqual({
      kind: 'killed',
      by: 'app/a.model.test.ts > model > diverges',
    })
  })

  it('a property-based counterexample from fast-check', () => {
    expect(
      readRun(
        1,
        ' FAIL  app/a.property.test.ts > props > holds\nError: Property failed after 3 tests',
      ),
    ).toEqual({
      kind: 'killed',
      by: 'app/a.property.test.ts > props > holds',
    })
  })

  it.each([
    ['a timeout', null, ''],
    ['a crash with no test named', 1, 'Segmentation fault'],
    ['a test file that wouldn’t load', 1, ' FAIL  app/a.test.ts [ app/a.test.ts ]\nSyntaxError'],
    ['a signal or other exit', 137, failedTest],
    ['a named test that crashed', 1, ' FAIL  app/a.test.ts > stops\nTypeError: x is undefined'],
    [
      'a named test that hung',
      1,
      ' FAIL  app/a.test.ts > stops\nError: Test timed out in 30000ms.',
    ],
  ])('not %s, which proves nothing about the tests', (_, status, output) => {
    expect(readRun(status, output).kind).not.toBe('killed')
  })

  it('a named test that failed, in Windows line endings', () => {
    expect(readRun(1, failedTest.replace('\n', '\r\n'))).toEqual({
      kind: 'killed',
      by: 'app/a.test.ts > the workflow > stops',
    })
  })

  it('a clean exit is a survivor', () => {
    expect(readRun(0, '')).toEqual({ kind: 'survived' })
  })
})

describe('targeted mutation selection', () => {
  const mutants = [
    { name: 'a', file: 'app/a.ts', find: 'a', replace: 'b' },
    { name: 'b', file: 'app/b.ts', find: 'a', replace: 'b' },
  ]
  it('selects changed source files, including added files', () => {
    expect(selectMutants(mutants, ['app/b.ts'])).toEqual([mutants[1]])
  })
  it.each([
    'app/a.test.ts',
    'app/testing.ts',
    'scripts/mutants.ts',
    'vite.config.ts',
    'package.json',
  ])('checks all risks when %s changes', (file) => {
    expect(selectMutants(mutants, [file])).toEqual(mutants)
  })
  it('does not rerun mutations for documentation alone', () => {
    expect(selectMutants(mutants, ['docs/BEHAVIOR.md'])).toEqual([])
  })
})

describe('mutation test scope', () => {
  it('accepts a named local assertion failure without repeating the full suite', () => {
    const scopes: (string | undefined)[] = []
    expect(
      testMutation('app/a/module.ts', (scope) => {
        scopes.push(scope)
        return { kind: 'killed', by: 'a > rejects bad data' }
      }),
    ).toEqual({ kind: 'killed', by: 'a > rejects bad data' })
    expect(scopes).toEqual(['app/a'])
  })

  it.each([
    { kind: 'survived' },
    { kind: 'crashed', by: 'a', detail: 'TypeError' },
    { kind: 'inconclusive', reason: 'no local tests' },
  ] as const)('falls back to the full suite after $kind', (local) => {
    const scopes: (string | undefined)[] = []
    const verdict = testMutation('app/a/module.ts', (scope) => {
      scopes.push(scope)
      return scope === undefined ? { kind: 'killed', by: 'workflow > notices the break' } : local
    })
    expect(scopes).toEqual(['app/a', undefined])
    expect(verdict).toEqual({ kind: 'killed', by: 'workflow > notices the break' })
  })
})
