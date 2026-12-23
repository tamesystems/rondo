import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vite-plus/test'

import {
  appliesTo,
  checkBaseline,
  gapIn,
  killingFile,
  readRun,
  recordKilledInCache,
  selectMutants,
  testMutation,
  type Verdict,
} from './mutation-check.ts'
import { parseChangedFileStatuses } from './mutation-runner.ts'
import { MUTANTS } from './mutants.ts'
import {
  createSafetyMutantHasher,
  SAFETY_MUTANT_CACHE_VERSION,
  safetyMutantCachePath,
  workspacePackageOf,
  type SafetyMutantCache,
} from './safety-mutant-cache.ts'

describe('the mutant list', () => {
  it('still matches the code, so a refactor can’t quietly retire a check', () => {
    const stale = MUTANTS.filter((mutant) => !appliesTo(mutant, readFileSync(mutant.file, 'utf8')))
    expect(stale.map((mutant) => mutant.name)).toEqual([])
  })
})

describe('a break triaged as stopped by a production invariant', () => {
  const mutant = { name: 'm', file: 'f', find: 'a', replace: 'b', crashes: 'is a numeric field' }
  const crash = (detail: string) => ({ kind: 'crashed', by: 'app/a.test.ts > b', detail }) as const

  it('passes only when that invariant is confirmed by reproducing the witness file', () => {
    const confirmed = testMutation(
      'app/price.ts',
      () => crash('Error: Price is a numeric field'),
      undefined,
      mutant.crashes,
    )
    expect(gapIn(mutant, confirmed)).toBeUndefined()
    // An unconfirmed raw crash object that did not reproduce via testMutation must not pass.
    expect(gapIn(mutant, crash('Error: Price is a numeric field'))).toBeDefined()
    // A blank or whitespace crashes triage must never pass even if detail is non-empty.
    for (const blankCrashes of ['', '   ']) {
      const blankMutant = { ...mutant, crashes: blankCrashes }
      const blankVerdict = testMutation(
        'app/price.ts',
        () => crash('Error: Price is a numeric field'),
        undefined,
        blankCrashes,
      )
      expect(gapIn(blankMutant, blankVerdict)).toBeDefined()
      expect(gapIn(blankMutant, crash('Error: anything'))).toBeDefined()
    }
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
    { name: 'a', file: 'packages/pkg-a/src/a.ts', find: 'a', replace: 'b' },
    { name: 'b', file: 'packages/pkg-b/src/b.ts', find: 'a', replace: 'b' },
  ]
  it('selects changed source files, including added files', () => {
    expect(selectMutants(mutants, ['packages/pkg-b/src/b.ts'])).toEqual([mutants[1]])
  })
  it.each([
    'packages/pkg-a/src/a.test.ts',
    'packages/pkg-a/src/testing.ts',
    'scripts/mutants.ts',
    'vite.config.ts',
    'package.json',
  ])('checks all risks when %s changes without a known-killer map', (file) => {
    expect(selectMutants(mutants, [file])).toEqual(mutants)
  })
  it('skips newly added test files since they cannot weaken existing assertions', () => {
    expect(
      selectMutants(mutants, ['packages/pkg-a/src/new-feature.test.tsx'], {
        addedFiles: new Set(['packages/pkg-a/src/new-feature.test.tsx']),
      }),
    ).toEqual([])
  })
  it('scopes modified test files to same-package mutants and cross-package recorded killers', () => {
    const knownKillers = new Map<string, string>([
      ['a', 'packages/pkg-a/src/a.test.ts'],
      ['b', 'packages/pkg-b/src/b.test.ts'],
    ])
    expect(selectMutants(mutants, ['packages/pkg-a/src/a.test.ts'], { knownKillers })).toEqual([
      mutants[0],
    ])

    // Cross-package killer test edit still pulls in the mutant it kills
    const crossKillers = new Map<string, string>([
      ['a', 'packages/pkg-a/src/a.test.ts'],
      ['b', 'apps/player/src/cross.test.tsx'],
    ])
    expect(
      selectMutants(mutants, ['apps/player/src/cross.test.tsx'], { knownKillers: crossKillers }),
    ).toEqual([mutants[1]])

    // Unknown killer falls back conservatively to selecting the mutant
    const partialKillers = new Map<string, string>([['a', 'packages/pkg-a/src/a.test.ts']])
    expect(
      selectMutants(mutants, ['packages/pkg-c/src/c.test.ts'], { knownKillers: partialKillers }),
    ).toEqual([mutants[1]])
  })
  it('still checks all risks on harness or config edits even when addedFiles and knownKillers are set', () => {
    const knownKillers = new Map<string, string>([
      ['a', 'packages/pkg-a/src/a.test.ts'],
      ['b', 'packages/pkg-b/src/b.test.ts'],
    ])
    expect(
      selectMutants(mutants, ['vite.config.ts'], {
        addedFiles: new Set(),
        knownKillers,
      }),
    ).toEqual(mutants)
  })
  it('does not rerun mutations for documentation alone', () => {
    expect(selectMutants(mutants, ['docs/BEHAVIOR.md'])).toEqual([])
  })
})

describe('changed file status parsing and cache hashing', () => {
  it('distinguishes added, modified, deleted, and renamed files', () => {
    const diffZ = [
      'A',
      'packages/a/new.test.ts',
      'M',
      'packages/a/mod.ts',
      'D',
      'packages/a/old.test.ts',
      'R100',
      'packages/b/before.test.ts',
      'packages/b/after.test.ts',
      '',
    ].join('\0')
    const untrackedZ = 'packages/c/untracked.test.ts\0'
    expect(parseChangedFileStatuses(diffZ, untrackedZ)).toEqual([
      { path: 'packages/a/mod.ts', status: 'modified' },
      { path: 'packages/a/new.test.ts', status: 'added' },
      { path: 'packages/a/old.test.ts', status: 'deleted' },
      { path: 'packages/b/after.test.ts', status: 'added' },
      { path: 'packages/b/before.test.ts', status: 'deleted' },
      { path: 'packages/c/untracked.test.ts', status: 'added' },
    ])
  })

  it('invalidates safety-mutant input hash on imported dep or killer change, not unrelated same-package files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'safety-cache-test-'))
    try {
      mkdirSync(join(dir, 'packages/core/src'), { recursive: true })
      mkdirSync(join(dir, 'packages/app/src'), { recursive: true })
      mkdirSync(join(dir, 'packages/other/src'), { recursive: true })
      writeFileSync(
        join(dir, 'packages/core/package.json'),
        JSON.stringify({ name: '@tame/core', exports: { '.': './src/helper.ts' } }),
      )
      writeFileSync(
        join(dir, 'packages/app/package.json'),
        JSON.stringify({ name: '@tame/app', dependencies: { '@tame/core': 'workspace:*' } }),
      )
      writeFileSync(
        join(dir, 'packages/other/package.json'),
        JSON.stringify({ name: '@tame/other' }),
      )
      writeFileSync(join(dir, 'packages/core/src/helper.ts'), 'export const x = 1\n')
      writeFileSync(
        join(dir, 'packages/app/src/target.ts'),
        "import { x } from '@tame/core'\nexport const y = x + 2\n",
      )
      writeFileSync(
        join(dir, 'packages/app/src/target.test.ts'),
        "import { y } from './target.ts'\nexport const t = y\n",
      )
      writeFileSync(join(dir, 'packages/app/src/unrelated-sibling.ts'), 'export const s = 1\n')
      writeFileSync(join(dir, 'packages/other/src/unrelated.ts'), 'export const z = 1\n')

      const mutant = { name: 'm1', file: 'packages/app/src/target.ts', find: '2', replace: '3' }
      const killer = 'packages/app/src/target.test.ts'

      expect(workspacePackageOf(mutant.file)).toBe('packages/app')
      const baseHash = createSafetyMutantHasher(dir).computeInputHash(mutant, killer)
      expect(baseHash).toBeDefined()

      // Unrelated file in the SAME package and in another package must NOT invalidate the hash
      writeFileSync(join(dir, 'packages/app/src/unrelated-sibling.ts'), 'export const s = 999\n')
      writeFileSync(join(dir, 'packages/other/src/unrelated.ts'), 'export const z = 999\n')
      expect(createSafetyMutantHasher(dir).computeInputHash(mutant, killer)).toBe(baseHash)

      // Imported workspace dependency edit MUST invalidate the hash
      writeFileSync(join(dir, 'packages/core/src/helper.ts'), 'export const x = 2\n')
      const afterCore = createSafetyMutantHasher(dir).computeInputHash(mutant, killer)
      expect(afterCore).not.toBe(baseHash)

      // Killer test file edit MUST invalidate the hash
      writeFileSync(
        join(dir, 'packages/app/src/target.test.ts'),
        "import { y } from './target.ts'\nexport const t = y + 1\n",
      )
      const afterKiller = createSafetyMutantHasher(dir).computeInputHash(mutant, killer)
      expect(afterKiller).not.toBe(afterCore)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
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

  it('tries a preferred killer file first and falls back to local/whole-suite when it does not kill', () => {
    const hitScopes: (string | undefined)[] = []
    expect(
      testMutation(
        'app/a/module.ts',
        (scope) => {
          hitScopes.push(scope)
          return KILL
        },
        'app/a/module.test.ts',
      ),
    ).toEqual(KILL)
    expect(hitScopes).toEqual(['app/a/module.test.ts', 'app/a/module.test.ts'])

    const missScopes: (string | undefined)[] = []
    expect(
      testMutation(
        'app/a/module.ts',
        (scope) => {
          missScopes.push(scope)
          return scope === 'app/a/stale.test.ts' ? { kind: 'survived' } : KILL
        },
        'app/a/stale.test.ts',
      ),
    ).toEqual(KILL)
    expect(missScopes).toEqual(['app/a/stale.test.ts', 'app/a', 'app/a/module.test.ts'])
  })

  it('finds the killing test file in a vitest failure name', () => {
    expect(killingFile('|web| apps/web/src/a.test.tsx > b > c')).toBe('apps/web/src/a.test.tsx')
    expect(killingFile('no file here')).toBeUndefined()
  })

  it('short-circuits a confirmed expected-crash mutant locally without escalating to whole-suite runs', () => {
    const scopes: (string | undefined)[] = []
    const expectedCrash = {
      kind: 'crashed',
      by: 'app/a/module.test.ts > rejects ambiguous tags',
      detail: 'Error: more than one release tag',
    } as const
    const verdict = testMutation(
      'app/a/module.ts',
      (scope) => {
        scopes.push(scope)
        return expectedCrash
      },
      undefined,
      'more than one release tag',
    )
    expect(verdict).toEqual(expectedCrash)
    expect(scopes).toEqual(['app/a', 'app/a/module.test.ts'])
  })

  it('still escalates to the full suite when a local crash does not match expectedCrash', () => {
    const scopes: (string | undefined)[] = []
    const verdict = testMutation(
      'app/a/module.ts',
      (scope) => {
        scopes.push(scope)
        return scope === 'app/a'
          ? { kind: 'crashed', by: 'app/a/module.test.ts > x', detail: 'TypeError: boom' }
          : WHOLE
      },
      undefined,
      'more than one release tag',
    )
    expect(verdict).toEqual(WHOLE)
    expect(scopes).toEqual(['app/a', undefined, 'app/w/flow.test.ts'])
  })

  it('caches matching expected-crash verdicts and refuses to cache unexpected crashes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'safety-crash-cache-'))
    try {
      mkdirSync(join(dir, 'packages/demo/src'), { recursive: true })
      writeFileSync(join(dir, 'packages/demo/package.json'), JSON.stringify({ name: '@tame/demo' }))
      writeFileSync(join(dir, 'packages/demo/src/v.ts'), 'export const v = 1\n')
      writeFileSync(
        join(dir, 'packages/demo/src/v.test.ts'),
        "import { v } from './v.ts'\nexport const t = v\n",
      )
      const hasher = createSafetyMutantHasher(dir)
      const cache: SafetyMutantCache = { version: SAFETY_MUTANT_CACHE_VERSION, entries: {} }
      const mutant = {
        name: 'demo: invariant crash',
        file: 'packages/demo/src/v.ts',
        find: '1',
        replace: '2',
        crashes: 'more than one release tag',
      }
      expect(
        recordKilledInCache(
          mutant,
          { kind: 'crashed', by: 'packages/demo/src/v.test.ts > x', detail: 'TypeError: wrong' },
          cache,
          hasher,
        ),
      ).toBe(false)
      expect(cache.entries).toEqual({})

      // An unconfirmed expected-crash verdict constructed directly must never be cached.
      const unconfirmedCrash = {
        kind: 'crashed',
        by: 'packages/demo/src/v.test.ts > x',
        detail: 'Error: more than one release tag',
      } as const
      expect(recordKilledInCache(mutant, unconfirmedCrash, cache, hasher)).toBe(false)
      expect(cache.entries).toEqual({})

      // Once confirmed by reproducing the exact named witness test, caching succeeds.
      const confirmed = testMutation(mutant.file, () => unconfirmedCrash, undefined, mutant.crashes)
      expect(confirmed).toEqual(unconfirmedCrash)
      expect(recordKilledInCache(mutant, confirmed, cache, hasher)).toBe(true)
      expect(cache.entries['demo: invariant crash']?.killerFile).toBe('packages/demo/src/v.test.ts')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects an expected crash whose scoped rerun fails in a different test of the same file', () => {
    const calls: [string | undefined, boolean | undefined][] = []
    const verdict = testMutation(
      'app/a/module.ts',
      (scope, thorough) => {
        calls.push([scope, thorough])
        if (scope === 'app/a') {
          return {
            kind: 'crashed',
            by: 'app/a/module.test.ts > witness A',
            detail: 'Error: more than one release tag',
          }
        }
        if (scope === 'app/a/module.test.ts') {
          return {
            kind: 'crashed',
            by: 'app/a/module.test.ts > unrelated test B',
            detail: 'Error: more than one release tag',
          }
        }
        return { kind: 'survived' }
      },
      undefined,
      'more than one release tag',
    )
    expect(verdict).toEqual({ kind: 'survived' })
    expect(calls).toEqual([
      ['app/a', undefined],
      ['app/a/module.test.ts', true],
      [undefined, undefined],
      [undefined, true],
    ])
  })

  it('rejects an expected crash that does not name a witness test file', () => {
    const noFileCrash = {
      kind: 'crashed',
      by: 'no file here',
      detail: 'Error: more than one release tag',
    } as const
    const verdict = testMutation(
      'app/a/module.ts',
      () => noFileCrash,
      undefined,
      'more than one release tag',
    )
    expect(verdict).toEqual({
      kind: 'inconclusive',
      reason: 'expected crash "no file here" did not name a witness test file',
    })
  })

  it('reproduces a whole-suite expected crash against its named witness test before returning or caching', () => {
    const dir = mkdtempSync(join(tmpdir(), 'safety-whole-crash-cache-'))
    try {
      mkdirSync(join(dir, 'packages/demo/src'), { recursive: true })
      writeFileSync(join(dir, 'packages/demo/package.json'), JSON.stringify({ name: '@tame/demo' }))
      writeFileSync(join(dir, 'packages/demo/src/v.ts'), 'export const v = 1\n')
      writeFileSync(
        join(dir, 'packages/demo/src/flow.test.ts'),
        "import { v } from './v.ts'\nexport const t = v\n",
      )
      const hasher = createSafetyMutantHasher(dir)
      const cache: SafetyMutantCache = { version: SAFETY_MUTANT_CACHE_VERSION, entries: {} }
      const mutant = {
        name: 'demo: whole-suite invariant crash',
        file: 'packages/demo/src/v.ts',
        find: '1',
        replace: '2',
        crashes: 'more than one release tag',
      }
      const witnessCrash = {
        kind: 'crashed',
        by: 'packages/demo/src/flow.test.ts > refuses ambiguous tags',
        detail: 'Error: more than one release tag',
      } as const

      // When the named witness does NOT reproduce on scoped rerun, whole-suite hit stays inconclusive and uncached.
      const unconfirmedCalls: [string | undefined, boolean | undefined][] = []
      const unconfirmedVerdict = testMutation(
        mutant.file,
        (scope, thorough) => {
          unconfirmedCalls.push([scope, thorough])
          if (scope === undefined && thorough === undefined) {
            return witnessCrash
          }
          if (scope === 'packages/demo/src/flow.test.ts') {
            return {
              kind: 'crashed',
              by: 'packages/demo/src/flow.test.ts > different test',
              detail: 'Error: more than one release tag',
            }
          }
          return { kind: 'survived' }
        },
        undefined,
        mutant.crashes,
      )
      expect(unconfirmedVerdict.kind).toBe('inconclusive')
      expect(unconfirmedCalls).toEqual([
        ['packages/demo/src', undefined],
        [undefined, undefined],
        ['packages/demo/src/flow.test.ts', true],
        [undefined, true],
      ])
      expect(recordKilledInCache(mutant, unconfirmedVerdict, cache, hasher)).toBe(false)
      expect(cache.entries).toEqual({})

      // When the named witness DOES reproduce on scoped rerun, verdict is confirmed and cached.
      const confirmedCalls: [string | undefined, boolean | undefined][] = []
      const confirmedVerdict = testMutation(
        mutant.file,
        (scope, thorough) => {
          confirmedCalls.push([scope, thorough])
          if (scope === undefined || scope === 'packages/demo/src/flow.test.ts') {
            return witnessCrash
          }
          return { kind: 'survived' }
        },
        undefined,
        mutant.crashes,
      )
      expect(confirmedVerdict).toEqual(witnessCrash)
      expect(confirmedCalls).toEqual([
        ['packages/demo/src', undefined],
        [undefined, undefined],
        ['packages/demo/src/flow.test.ts', true],
      ])
      expect(recordKilledInCache(mutant, confirmedVerdict, cache, hasher)).toBe(true)
      expect(cache.entries[mutant.name]?.killerFile).toBe('packages/demo/src/flow.test.ts')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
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

describe('safetyMutantCachePath', () => {
  it('writes under .verifiability-cache when CI=true so actions/cache persists it', () => {
    const prevCi = process.env['CI']
    try {
      process.env['CI'] = 'true'
      expect(safetyMutantCachePath(process.cwd())).toBe(
        join(process.cwd(), '.verifiability-cache', `${SAFETY_MUTANT_CACHE_VERSION}.json`),
      )
    } finally {
      if (prevCi === undefined) {
        delete process.env['CI']
      } else {
        process.env['CI'] = prevCi
      }
    }
  })
})
