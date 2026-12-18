import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vite-plus/test'

import {
  appliesTo,
  checkBaseline,
  gapIn,
  killingFile,
  readRun,
  selectMutants,
  testMutation,
  type Verdict,
} from './mutation-check.ts'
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

  const classicPageTest = 'packages/rondo-packager/src/classic-page.test.ts > Classic Page package'
  const missing = `${classicPageTest} > rejects no entry file`
  const nested = `${classicPageTest} > rejects a nested entry file`
  const grouped = ` FAIL  ${missing}\n FAIL  ${nested}\n`

  it('credits both named tests when Vitest prints their assertion once', () => {
    const output =
      grouped + "AssertionError: expected '' to match /home\\.html must be at the root/"
    expect(readRun(1, output)).toEqual({ kind: 'killed', by: missing, others: [nested] })
  })

  it('reports the shared runtime crash for grouped failures', () => {
    const error = 'TypeError: paths.includes is not a function'
    expect(readRun(1, grouped + error)).toEqual({ kind: 'crashed', by: missing, detail: error })
  })

  it('uses the shared root cause when a grouped assertion wraps a crash', () => {
    const error = 'TypeError: paths.includes is not a function'
    const output = grouped + `AssertionError: promise rejected unexpectedly\nCaused by: ${error}`
    expect(readRun(1, output)).toEqual({ kind: 'crashed', by: missing, detail: error })
  })

  it('a model-based test divergence with an AssertionError root cause (and fails closed when causeless or wrapping a crash)', () => {
    expect(
      readRun(
        1,
        ' FAIL  app/a.model.test.ts > model > diverges\nModelTestFailureError: observation diverged\n\nCaused by: AssertionError: expected "confirmed" to be "uncertain"',
      ),
    ).toEqual({
      kind: 'killed',
      by: 'app/a.model.test.ts > model > diverges',
    })
    // Causeless ModelTestFailureError must fail closed as crashed, never behavioral killed
    expect(
      readRun(
        1,
        ' FAIL  app/a.model.test.ts > model > diverges\nModelTestFailureError: observation diverged',
      ),
    ).toEqual({
      kind: 'crashed',
      by: 'app/a.model.test.ts > model > diverges',
      detail: 'ModelTestFailureError: observation diverged',
    })
    // ModelTestFailureError wrapping TypeError must classify as crashed
    expect(
      readRun(
        1,
        ' FAIL  app/a.model.test.ts > model > diverges\nModelTestFailureError: step failed\n\nCaused by: TypeError: x is not a function',
      ),
    ).toEqual({
      kind: 'crashed',
      by: 'app/a.model.test.ts > model > diverges',
      detail: 'TypeError: x is not a function',
    })
  })

  it('rejects an outer AssertionError whose deepest root cause is a runtime crash (e.g. TypeError)', () => {
    expect(
      readRun(
        1,
        ' FAIL  app/a.test.ts > rejects > resolves\nAssertionError: promise rejected unexpectedly\n\nCaused by: TypeError: Cannot read properties of undefined',
      ),
    ).toEqual({
      kind: 'crashed',
      by: 'app/a.test.ts > rejects > resolves',
      detail: 'TypeError: Cannot read properties of undefined',
    })
    // Multi-level cause chain: deepest cause wins (AssertionError -> Error -> TypeError => crashed)
    expect(
      readRun(
        1,
        ' FAIL  app/a.test.ts > chain > fails\nAssertionError: wrapper\nCaused by: AssertionError: mid\nCaused by: RangeError: Maximum call stack size exceeded',
      ),
    ).toEqual({
      kind: 'crashed',
      by: 'app/a.test.ts > chain > fails',
      detail: 'RangeError: Maximum call stack size exceeded',
    })
    // Multi-level cause chain ending in AssertionError => killed
    expect(
      readRun(
        1,
        ' FAIL  app/a.test.ts > chain > fails\nError: Property failed after 2 tests\nCaused by: ModelTestFailureError: invariant failed\nCaused by: AssertionError: expected 1 to be 2',
      ),
    ).toEqual({
      kind: 'killed',
      by: 'app/a.test.ts > chain > fails',
    })
  })

  it('a property-based assertion or false-return counterexample from fast-check', () => {
    expect(
      readRun(
        1,
        ' FAIL  app/a.property.test.ts > props > holds\nError: Property failed after 3 tests\n\nCaused by: AssertionError: expected true to be false',
      ),
    ).toEqual({
      kind: 'killed',
      by: 'app/a.property.test.ts > props > holds',
    })
    expect(
      readRun(
        1,
        ' FAIL  app/a.property.test.ts > props > predicate\nError: Property failed after 1 tests\n\nCaused by: Error: Property failed by returning false',
      ),
    ).toEqual({
      kind: 'killed',
      by: 'app/a.property.test.ts > props > predicate',
    })
  })

  it('classifies a TypeError crash wrapped in fast-check as crashed (not a behavioral kill)', () => {
    expect(
      readRun(
        1,
        ' FAIL  app/a.property.test.ts > props > holds\nError: Property failed after 1 tests\n\nCaused by: TypeError: Cannot read properties of undefined',
      ),
    ).toEqual({
      kind: 'crashed',
      by: 'app/a.property.test.ts > props > holds',
      detail: 'TypeError: Cannot read properties of undefined',
    })
    // Fails closed if fast-check output lacks a root cause
    expect(
      readRun(
        1,
        ' FAIL  app/a.property.test.ts > props > holds\nError: Property failed after 3 tests',
      ).kind,
    ).toBe('crashed')
  })

  it('rejects runs containing unhandled errors as inconclusive', () => {
    expect(
      readRun(
        1,
        `${failedTest}\n\n⎯⎯⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯⎯⎯\nUnhandled Rejection: Error: leaked`,
      ),
    ).toEqual({
      kind: 'inconclusive',
      reason: 'unhandled error(s) during test run',
    })
    expect(readRun(0, ' Errors  1 error\nUnhandled Error: boom').kind).toBe('inconclusive')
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

  it('an assertion kill anywhere in an unbailed run, over a crash that failed first', () => {
    const output = [
      ' FAIL  app/ops.test.ts > operator > blocks the command',
      "TypeError: Cannot read properties of undefined (reading 'id')",
      '⎯⎯⎯⎯⎯⎯⎯⎯',
      ' FAIL  app/claims.test.ts > claims > reconciles an unknown outcome',
      'AssertionError: expected "failed" to be "unknown"',
    ].join('\n')
    expect(readRun(1, output)).toEqual({
      kind: 'killed',
      by: 'app/claims.test.ts > claims > reconciles an unknown outcome',
    })
    expect(readRun(1, output.split('⎯⎯⎯⎯⎯⎯⎯⎯')[0] ?? '')).toMatchObject({ kind: 'crashed' })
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
  const KILL = { kind: 'killed', by: 'app/a/module.test.ts > rejects bad data' } as const
  const WHOLE = { kind: 'killed', by: 'app/w/flow.test.ts > notices the break' } as const

  it('accepts a local assertion kill once the killing file repeats it', () => {
    const scopes: (string | undefined)[] = []
    expect(
      testMutation('app/a/module.ts', (scope) => {
        scopes.push(scope)
        return KILL
      }),
    ).toEqual(KILL)
    expect(scopes).toEqual(['app/a', 'app/a/module.test.ts'])
  })

  it.each([
    { kind: 'survived' },
    { kind: 'crashed', by: 'app/a/module.test.ts > x', detail: 'TypeError' },
    { kind: 'inconclusive', reason: 'no local tests' },
  ] as const)('falls back to the full suite after $kind', (local) => {
    const scopes: (string | undefined)[] = []
    const verdict = testMutation('app/a/module.ts', (scope) => {
      scopes.push(scope)
      return scope === 'app/a' ? local : WHOLE
    })
    expect(scopes).toEqual(['app/a', undefined, 'app/w/flow.test.ts'])
    expect(verdict).toEqual(WHOLE)
  })

  it('does not credit a kill by an unrelated test that passes when repeated', () => {
    const verdict = testMutation('app/a/module.ts', (scope) => {
      if (scope === 'app/a') {
        return { kind: 'killed', by: 'app/p/portal.test.ts > refuses expired tokens' }
      }
      return { kind: 'survived' }
    })
    expect(verdict).toEqual({ kind: 'survived' })
  })

  it('reruns the whole suite once, unbailed, before a crash can fail the gate', () => {
    const whole: Verdict[] = [
      { kind: 'crashed', by: 'app/o/ops.test.ts > x', detail: 'TypeError' },
      WHOLE,
    ]
    const thorough: (boolean | undefined)[] = []
    const verdict = testMutation('app/a/module.ts', (scope, unbailed) => {
      if (scope === undefined) {
        thorough.push(unbailed)
        return whole.shift() ?? { kind: 'survived' }
      }
      return scope === 'app/a' ? { kind: 'survived' } : WHOLE
    })
    expect(verdict).toEqual(WHOLE)
    expect(thorough).toEqual([undefined, true])
  })

  it('reports disagreeing runs without a confirmed kill as inconclusive', () => {
    const whole: Verdict[] = [
      { kind: 'crashed', by: 'app/o/ops.test.ts > x', detail: 'TypeError' },
      { kind: 'survived' },
    ]
    const verdict = testMutation('app/a/module.ts', (scope) =>
      scope === undefined ? (whole.shift() ?? { kind: 'survived' }) : { kind: 'survived' },
    )
    expect(verdict).toMatchObject({ kind: 'inconclusive' })
  })

  it('keeps a survivor that survives twice', () => {
    expect(testMutation('app/a/module.ts', () => ({ kind: 'survived' }))).toEqual({
      kind: 'survived',
    })
  })

  it('finds the killing test file in a vitest failure name', () => {
    expect(killingFile('|web| apps/web/src/a.test.tsx > b > c')).toBe('apps/web/src/a.test.tsx')
    expect(killingFile('no file here')).toBeUndefined()
  })
})

describe('mutation baseline', () => {
  const crash = { kind: 'crashed', by: 'app/x.test.ts > y', detail: 'TypeError' } as const

  it('retries one failure and names it as flaky', () => {
    const runs: Verdict[] = [crash, { kind: 'survived' }]
    const warnings: string[] = []
    checkBaseline(
      () => runs.shift() ?? { kind: 'survived' },
      (line) => warnings.push(line),
    )
    expect(warnings).toEqual([
      '[flaky] the unmutated suite failed once, then passed: crashed by app/x.test.ts > y\n',
    ])
  })

  it('stops on two failures in a row, naming the test', () => {
    expect(() =>
      checkBaseline(
        () => crash,
        () => undefined,
      ),
    ).toThrow(/crashed by app\/x.test.ts > y/)
  })
})

describe('whole-suite agreement', () => {
  it('treats two crashes by different tests as agreeing, keeping the first', () => {
    const whole: Verdict[] = [
      { kind: 'crashed', by: 'app/v.test.ts > a', detail: 'Error: ambiguous' },
      { kind: 'crashed', by: 'app/r.test.ts > b', detail: 'Error: other' },
    ]
    const verdict = testMutation('app/a/module.ts', (scope) =>
      scope === undefined ? (whole.shift() ?? { kind: 'survived' }) : { kind: 'survived' },
    )
    expect(verdict).toEqual({
      kind: 'crashed',
      by: 'app/v.test.ts > a',
      detail: 'Error: ambiguous',
    })
  })

  it('confirms a kill with an unbailed run of the killing file', () => {
    const calls: [string | undefined, boolean | undefined][] = []
    testMutation('app/a/module.ts', (scope, thorough) => {
      calls.push([scope, thorough])
      return { kind: 'killed', by: 'app/a/module.test.ts > x' }
    })
    expect(calls).toEqual([
      ['app/a', undefined],
      ['app/a/module.test.ts', true],
    ])
  })
})

describe('kill confirmation across several killing tests', () => {
  it('confirms with the next killing test when the first does not repeat', () => {
    const verdict = testMutation('app/a/module.ts', (scope) => {
      if (scope === 'app/a' || scope === undefined) {
        return {
          kind: 'killed',
          by: 'app/a/flaky.test.ts > x',
          others: ['app/b/solid.test.ts > y'],
        }
      }
      return scope === 'app/b/solid.test.ts'
        ? { kind: 'killed', by: 'app/b/solid.test.ts > y' }
        : { kind: 'survived' }
    })
    expect(verdict).toEqual({ kind: 'killed', by: 'app/b/solid.test.ts > y' })
  })

  it('lists every assertion kill of an unbailed run', () => {
    const output = [
      ' FAIL  app/a.test.ts > first',
      'AssertionError: expected 1 to be 2',
      '⎯⎯⎯⎯⎯⎯⎯⎯',
      ' FAIL  app/b.test.ts > second',
      'AssertionError: expected 3 to be 4',
    ].join('\n')
    expect(readRun(1, output)).toEqual({
      kind: 'killed',
      by: 'app/a.test.ts > first',
      others: ['app/b.test.ts > second'],
    })
  })
})
