import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseSync } from 'oxc-parser'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  applyMutantSource,
  checkBaselineMonotonicityAgainstBase,
  classifyVerdictStatus,
  collectKernelRegressions,
  computeKernelCacheSalt,
  computeRatePct,
  enumerateAstMutants,
  evaluateKernelTargets,
  GLOBAL_MUTATION_INPUT_FILES,
  mergeBaselineSummaries,
  selectChangedKernels,
  selectChangedKernelsWithReason,
  summarizeKernel,
  type AstMutantOutcome,
  type KernelRatchetSummary,
} from './ast-mutate.ts'
import { resolveChangedBaseRef, verifyCleanBaselineAsync, type Verdict } from './mutation-runner.ts'
import { formatLiveMutationVerdictSummary } from './th3-qualify.ts'
import {
  checkKernelSourceAst,
  checkTier0Purity,
  computeTransitiveValueClosure,
  createValueDependencyGraph,
  resolveKernelTestFiles,
  type Tier0KernelSpec,
  type Tier0Manifest,
  type Tier0PurityRules,
} from './tier0-purity.ts'

const tempDirs: string[] = []

function makeTempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'e1-pages-r4-test-'))
  tempDirs.push(dir)
  return dir
}

function writeRel(root: string, relPath: string, content: string): void {
  const abs = join(root, relPath)
  mkdirSync(join(abs, '..'), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('oxc-ast-v3 AST mutation operators', () => {
  const allV3Ops = new Set([
    'BooleanLiteral',
    'ConditionalBoundary',
    'EqualityOperator',
    'LogicalOperator',
    'UnaryNegation',
    'ArithmeticOperator',
    'NullishCoalescing',
    'OptionalChaining',
    'GuardDeletion',
    'SetEntryDeletion',
    'PolicyTableEntryDeletion',
    'ReturnValueMutation',
  ])

  it('enumerates syntactically valid v3 operators (arithmetic, nullish, optional chaining, guard deletion, null/undefined returns, policy tables)', () => {
    const sample = `
const ERRORS = new Set(['ERROR', 'FAIL'])
const KEYS = ['DESC', 'TITLE'] as const
const POLICY = { a: 1, b: 2 } as const

export function checkFlag(v: string): boolean {
  return isAllowed(v)
}

export function compute(a: number, b: number, cfg?: { fallback?: number }): number | null | undefined {
  if (a < 0) {
    return undefined
  }
  if (b === 0) {
    return null
  }
  const base = cfg?.fallback ?? 1
  return base + (a - b) * 2
}

export function classify(v: string): { status: string } | string | number {
  if (v === '') {
    return ''
  }
  if (v === 'zero') {
    return 0
  }
  if (v === 'err') {
    return { status: 'rejected' }
  }
  return 'ok'
}
`
    const sites = enumerateAstMutants('sample.ts', sample, allV3Ops)
    const byOp = (op: string) => sites.filter((s) => s.operator === op)

    expect(byOp('SetEntryDeletion')).toHaveLength(2)
    expect(byOp('PolicyTableEntryDeletion')).toHaveLength(4)
    expect(byOp('ArithmeticOperator').length).toBeGreaterThanOrEqual(3)
    expect(byOp('NullishCoalescing')).toHaveLength(1)
    expect(byOp('OptionalChaining')).toHaveLength(1)
    expect(byOp('GuardDeletion').length).toBeGreaterThanOrEqual(5)
    expect(
      byOp('ReturnValueMutation').some(
        (s) => s.original === 'undefined' && s.replacement === 'null',
      ),
    ).toBe(true)
    expect(
      byOp('ReturnValueMutation').some(
        (s) => s.original === 'null' && s.replacement === 'undefined',
      ),
    ).toBe(true)

    // Every single generated v3 mutant must parse cleanly with Oxc
    for (const site of sites) {
      const mutated = applyMutantSource(sample, site)
      expect(parseSync('sample.ts', mutated).errors).toEqual([])
    }
  })

  it('fails closed on zero-mutant summaries and enforces merge-base monotonicity keyed by stable kernel id', () => {
    expect(computeRatePct(0, 0)).toBe(0)
    const empty = summarizeKernel('pkg/empty.ts', [], 'pkg:empty').summary
    expect(empty.killedPct).toBe(0)
    expect(empty.caughtPct).toBe(0)
    expect(
      collectKernelRegressions(empty, undefined).some((msg) => msg.includes('0 AST mutant sites')),
    ).toBe(true)

    const baseEntry: KernelRatchetSummary = {
      id: 'pkg:a',
      file: 'packages/pkg/src/a.ts',
      total: 10,
      killed: 9,
      crashed: 1,
      compileError: 0,
      survived: 0,
      timeout: 0,
      inconclusive: 0,
      killedPct: 90,
      caughtPct: 100,
      maxSurvivedCeiling: 0,
      maxCrashedCeiling: 1,
    }
    const manifest: Tier0Manifest = {
      version: 2,
      operatorVersion: 'oxc-ast-v3',
      operators: ['EqualityOperator'],
      purityRules: {
        forbiddenImportPrefixes: [],
        allowedGlobals: ['Object'],
        forbiddenMemberCalls: [],
        forbiddenPropertyAccesses: [],
      },
      kernels: [
        {
          id: 'pkg:a',
          file: 'packages/pkg/src/a.ts',
          owner: 'pkg',
          tests: ['packages/pkg/src/a.test.ts'],
          tier: 0,
          guarantee: 'truthful-outcomes',
        },
      ],
    }

    // Kernel removal relative to merge-base fails
    expect(
      checkBaselineMonotonicityAgainstBase({
        baseBaseline: { version: 4, operatorVersion: 'oxc-ast-v3', kernels: [baseEntry] },
        currentBaseline: { version: 4, operatorVersion: 'oxc-ast-v3', kernels: [] },
        currentManifest: { ...manifest, kernels: [] },
      }).some((m) => m.includes('was removed relative to merge-base')),
    ).toBe(true)

    // Raised survived or crashed ceiling relative to merge-base fails
    expect(
      checkBaselineMonotonicityAgainstBase({
        baseBaseline: { version: 4, operatorVersion: 'oxc-ast-v3', kernels: [baseEntry] },
        currentBaseline: {
          version: 4,
          operatorVersion: 'oxc-ast-v3',
          kernels: [{ ...baseEntry, maxSurvivedCeiling: 1, maxCrashedCeiling: 2 }],
        },
        currentManifest: manifest,
      }),
    ).toHaveLength(2)

    // Kernel id swap at the same file path MUST fail (no file-path fallback for ID-keyed baselines)
    expect(
      checkBaselineMonotonicityAgainstBase({
        baseBaseline: { version: 4, operatorVersion: 'oxc-ast-v3', kernels: [baseEntry] },
        currentBaseline: {
          version: 4,
          operatorVersion: 'oxc-ast-v3',
          kernels: [{ ...baseEntry, id: 'pkg:a-renamed' }],
        },
        currentManifest: {
          ...manifest,
          kernels: [{ ...manifest.kernels[0]!, id: 'pkg:a-renamed' }],
        },
      }).some((m) => m.includes('was removed relative to merge-base')),
    ).toBe(true)

    // Monotonic tightening (same id, lower crash ceiling) passes
    expect(
      checkBaselineMonotonicityAgainstBase({
        baseBaseline: { version: 4, operatorVersion: 'oxc-ast-v3', kernels: [baseEntry] },
        currentBaseline: {
          version: 4,
          operatorVersion: 'oxc-ast-v3',
          kernels: [{ ...baseEntry, killed: 10, crashed: 0, killedPct: 100, maxCrashedCeiling: 0 }],
        },
        currentManifest: manifest,
      }),
    ).toEqual([])
  })
})

describe('honest verdict separation and clean-suite preflight', () => {
  it('separates killed, crashed, survived, timeout, and inconclusive verdicts cleanly', () => {
    expect(classifyVerdictStatus({ kind: 'killed', by: 'a.test.ts > x' })).toBe('killed')
    expect(
      classifyVerdictStatus({ kind: 'crashed', by: 'a.test.ts > x', detail: 'TypeError: boom' }),
    ).toBe('crashed')
    expect(classifyVerdictStatus({ kind: 'survived' })).toBe('survived')
    expect(classifyVerdictStatus({ kind: 'inconclusive', reason: 'timed out' })).toBe('timeout')
    expect(classifyVerdictStatus({ kind: 'inconclusive', reason: 'a test timed out' })).toBe(
      'timeout',
    )
    expect(
      classifyVerdictStatus({ kind: 'inconclusive', reason: 'exit 1 with no failing test named' }),
    ).toBe('inconclusive')
  })

  it('tracks behavioral killed separately from crashed, fails on compileError, and enforces non-increasing crash ceilings', () => {
    const base = {
      operator: 'EqualityOperator' as const,
      line: 1,
      enclosingSymbol: 'fn',
      original: '===',
      replacement: '!==',
    }
    const outcomes: AstMutantOutcome[] = [
      { ...base, id: '1', status: 'killed', killedBy: 't1' },
      { ...base, id: '2', status: 'crashed', killedBy: 't2', crashDetail: 'TypeError' },
      { ...base, id: '3', status: 'compile-error' },
      { ...base, id: '4', status: 'survived' },
    ]
    const { summary, survivors, crashes, compileErrors } = summarizeKernel('pkg/a.ts', outcomes)
    expect(summary.killed).toBe(1)
    expect(summary.crashed).toBe(1)
    expect(summary.compileError).toBe(1)
    expect(summary.survived).toBe(1)
    expect(summary.total).toBe(4)
    expect(summary.killedPct).toBe(25)
    expect(summary.caughtPct).toBe(50)
    expect(summary.maxCrashedCeiling).toBe(1)
    expect(survivors).toHaveLength(1)
    expect(crashes).toHaveLength(1)
    expect(compileErrors).toHaveLength(1)
    expect('equivalentWithProof' in summary).toBe(false)
    expect('resolvedPct' in summary).toBe(false)

    // Any compileError must fail regression checks
    const prev: KernelRatchetSummary = {
      id: 'pkg:a',
      file: 'pkg/a.ts',
      total: 4,
      killed: 3,
      crashed: 1,
      compileError: 0,
      survived: 0,
      timeout: 0,
      inconclusive: 0,
      killedPct: 75,
      caughtPct: 100,
      maxSurvivedCeiling: 0,
      maxCrashedCeiling: 1,
    }
    expect(collectKernelRegressions(summary, prev).some((r) => r.includes('compile-error'))).toBe(
      true,
    )

    // Raising crashed above prev.maxCrashedCeiling must fail both normal checks AND --update-baseline
    const moreCrashes: KernelRatchetSummary = {
      ...prev,
      killed: 2,
      crashed: 2,
      killedPct: 50,
      caughtPct: 100,
      maxCrashedCeiling: 2,
    }
    expect(
      collectKernelRegressions(moreCrashes, prev).some((r) => r.includes('crash ceiling')),
    ).toBe(true)
    const rejectedMerge = mergeBaselineSummaries(
      new Map([[prev.id, prev]]),
      [moreCrashes],
      'oxc-ast-v3',
    )
    expect(rejectedMerge.regressions.some((r) => r.includes('crash ceiling'))).toBe(true)

    // Reducing crashed monotonically tightens maxCrashedCeiling
    const fewerCrashes: KernelRatchetSummary = {
      ...prev,
      killed: 4,
      crashed: 0,
      killedPct: 100,
      caughtPct: 100,
      maxCrashedCeiling: 0,
    }
    const acceptedMerge = mergeBaselineSummaries(
      new Map([[prev.id, prev]]),
      [fewerCrashes],
      'oxc-ast-v3',
    )
    expect(acceptedMerge.regressions).toEqual([])
    expect(acceptedMerge.baseline.version).toBe(4)
    expect(acceptedMerge.baseline.kernels[0]?.maxCrashedCeiling).toBe(0)
  })

  it('formats live structured verdicts in th3-qualify directly from runAstMutation output with executed vs cached counts', () => {
    const emptyText = formatLiveMutationVerdictSummary({
      mode: 'changed',
      coldSweep: false,
      selectedKernels: [],
      totalManifestKernels: 9,
      executedCount: 0,
      cachedCount: 0,
      executionByKernel: [],
      summaries: [],
      regressions: [],
      ok: true,
    })
    expect(emptyText).toContain('0/9 Tier-0 kernels selected')
    expect(emptyText).toContain('0 executed, 0 cached')

    const liveText = formatLiveMutationVerdictSummary({
      mode: 'changed',
      coldSweep: true,
      coldSweepReason: 'git diff range unavailable',
      selectedKernels: ['pkg/a.ts'],
      totalManifestKernels: 9,
      executedCount: 7,
      cachedCount: 3,
      executionByKernel: [{ id: 'pkg:a', file: 'pkg/a.ts', executed: 7, cached: 3 }],
      summaries: [
        {
          id: 'pkg:a',
          file: 'pkg/a.ts',
          total: 10,
          killed: 8,
          crashed: 2,
          compileError: 0,
          survived: 0,
          timeout: 0,
          inconclusive: 0,
          killedPct: 80,
          caughtPct: 100,
          maxSurvivedCeiling: 0,
          maxCrashedCeiling: 2,
        },
      ],
      regressions: [],
      ok: true,
    })
    expect(liveText).toContain(
      '1/9 Tier-0 kernels (cold sweep (git diff range unavailable); 7 executed, 3 cached)',
    )
    expect(liveText).toContain('8/10 killed (80% behavioral)')
    expect(liveText).toContain('2 crashed (100% caught)')
  })

  it('aborts clean-suite preflight when the unmutated suite fails or crashes', async () => {
    await expect(
      verifyCleanBaselineAsync('/tmp/fake', ['a.test.ts'], async () => ({
        kind: 'killed',
        by: 'a.test.ts > broken baseline',
      })),
    ).rejects.toThrow(/Clean-suite preflight failed.*broken baseline/)

    await expect(
      verifyCleanBaselineAsync('/tmp/fake', ['a.test.ts'], async () => ({
        kind: 'crashed',
        by: 'a.test.ts > exploded',
        detail: 'ReferenceError',
      })),
    ).rejects.toThrow(/Clean-suite preflight failed.*exploded/)

    await expect(
      verifyCleanBaselineAsync('/tmp/fake', ['a.test.ts'], async () => ({ kind: 'survived' })),
    ).resolves.toBeUndefined()
  })

  it('keeps behavioral kills order-independent when --bail 1 hits a crash in another declared kernel test file first', async () => {
    const calls: (readonly string[])[] = []
    const verdict = await evaluateKernelTargets(
      ['packages/jde-wire/src/reply.test.ts', 'packages/jde-wire/src/grid.test.ts'],
      async (targets) => {
        calls.push(targets)
        if (targets.length > 1) {
          return {
            kind: 'crashed',
            by: 'packages/jde-wire/src/grid.test.ts > extracts rows',
            detail: 'RangeError: Failed JDE grid.',
          }
        }
        return {
          kind: 'killed',
          by: 'packages/jde-wire/src/reply.test.ts > classifies envelopes',
        }
      },
    )
    expect(verdict).toEqual({
      kind: 'killed',
      by: 'packages/jde-wire/src/reply.test.ts > classifies envelopes',
    })
    expect(calls).toEqual([
      ['packages/jde-wire/src/reply.test.ts', 'packages/jde-wire/src/grid.test.ts'],
      ['packages/jde-wire/src/reply.test.ts'],
    ])

    // Preserves crash when no other declared kernel test file produces an assertion kill.
    const stillCrashed = await evaluateKernelTargets(['a.test.ts', 'b.test.ts'], async (targets) =>
      targets.length > 1
        ? { kind: 'crashed', by: 'a.test.ts > throws', detail: 'TypeError: boom' }
        : { kind: 'survived' },
    )
    expect(stillCrashed).toEqual({
      kind: 'crashed',
      by: 'a.test.ts > throws',
      detail: 'TypeError: boom',
    })
  })
})

describe('Tier-0 survivor and crash confirmation', () => {
  it('reruns a survivor once, unbailed, and takes a kill from the rerun', async () => {
    const calls: [readonly string[], boolean | undefined][] = []
    const runs: Verdict[] = [
      { kind: 'survived' },
      { kind: 'killed', by: 'a.test.ts > uppercases tokens' },
    ]
    const verdict = await evaluateKernelTargets(['a.test.ts'], async (targets, thorough) => {
      calls.push([targets, thorough])
      return runs.shift() ?? { kind: 'survived' }
    })
    expect(verdict).toEqual({ kind: 'killed', by: 'a.test.ts > uppercases tokens' })
    expect(calls).toEqual([
      [['a.test.ts'], undefined],
      [['a.test.ts'], true],
    ])
  })

  it('keeps a survivor that survives twice', async () => {
    expect(await evaluateKernelTargets(['a.test.ts'], async () => ({ kind: 'survived' }))).toEqual({
      kind: 'survived',
    })
  })

  it('reports a survivor that then crashes as inconclusive', async () => {
    const runs: Verdict[] = [
      { kind: 'survived' },
      { kind: 'crashed', by: 'a.test.ts > x', detail: 'TypeError' },
    ]
    expect(
      await evaluateKernelTargets(['a.test.ts'], async () => runs.shift() ?? { kind: 'survived' }),
    ).toMatchObject({ kind: 'inconclusive' })
  })

  it('keeps the first verdict when the rerun itself is inconclusive', async () => {
    const runs: Verdict[] = [
      { kind: 'crashed', by: 'a.test.ts > x', detail: 'TypeError' },
      { kind: 'inconclusive', reason: 'timed out' },
    ]
    expect(
      await evaluateKernelTargets(['a.test.ts'], async () => runs.shift() ?? { kind: 'survived' }),
    ).toEqual({ kind: 'crashed', by: 'a.test.ts > x', detail: 'TypeError' })
  })

  it('does not rerun a kill', async () => {
    let calls = 0
    await evaluateKernelTargets(['a.test.ts'], async () => {
      calls += 1
      return { kind: 'killed', by: 'a.test.ts > x' }
    })
    expect(calls).toBe(1)
  })
})

describe('transitive Tier-0 scope-aware allowlist purity, per-package test ownership, and cache invalidation', () => {
  const rules: Tier0PurityRules = {
    forbiddenImportPrefixes: ['node:', 'fs', 'child_process'],
    allowedGlobals: ['Array', 'Error', 'Math', 'Number', 'Object', 'Set', 'String', 'undefined'],
    forbiddenMemberCalls: ['Math.random'],
    forbiddenPropertyAccesses: [
      'toLocaleString',
      'toLocaleLowerCase',
      'toLocaleUpperCase',
      'localeCompare',
      'constructor',
      '__proto__',
    ],
  }

  it('enforces scope-aware global allowlist, immutable module bindings, and forbids locale/eval/this bypasses', () => {
    expect(checkKernelSourceAst('a.ts', 'export const x = globalThis.foo', rules)).toHaveLength(1)
    expect(checkKernelSourceAst('a.ts', 'export const x = self.location', rules)).toHaveLength(1)
    expect(checkKernelSourceAst('a.ts', 'export const x = top.AISProxy', rules)).toHaveLength(1)
    expect(
      checkKernelSourceAst('a.ts', "export const x = () => import('./other.ts')", rules),
    ).toHaveLength(1)

    // R6.5 allowlist closes previously permitted ambient globals
    expect(
      checkKernelSourceAst('a.ts', "export const x = Function('return 1')()", rules),
    ).toHaveLength(1)
    expect(checkKernelSourceAst('a.ts', "export const x = eval('1')", rules)).toHaveLength(1)
    expect(
      checkKernelSourceAst('a.ts', 'export const f = () => queueMicrotask(() => {})', rules),
    ).toHaveLength(1)
    expect(
      checkKernelSourceAst(
        'a.ts',
        'export const f = () => new Intl.DateTimeFormat().format()',
        rules,
      ),
    ).toHaveLength(1)
    expect(
      checkKernelSourceAst('a.ts', 'export const f = (v: unknown) => structuredClone(v)', rules),
    ).toHaveLength(1)
    expect(
      checkKernelSourceAst('a.ts', 'export const f = () => new WeakSet<object>()', rules),
    ).toHaveLength(1)
    expect(
      checkKernelSourceAst('a.ts', 'export const f = (n: number) => n.toLocaleString()', rules),
    ).toHaveLength(1)
    expect(
      checkKernelSourceAst(
        'a.ts',
        'export const f = (a: string, b: string) => a.localeCompare(b)',
        rules,
      ),
    ).toHaveLength(1)
    expect(
      checkKernelSourceAst('a.ts', 'export const f = (fn: () => void) => fn.constructor', rules),
    ).toHaveLength(1)
    expect(checkKernelSourceAst('a.ts', 'export function f() { return this }', rules)).toHaveLength(
      1,
    )
    expect(
      checkKernelSourceAst('a.ts', 'let counter = 0; export const next = () => counter', rules),
    ).toHaveLength(1)
    expect(
      checkKernelSourceAst(
        'a.ts',
        'const seen = new Set<string>(); export const f = (s: string) => seen.add(s)',
        rules,
      ),
    ).toHaveLength(1)

    // TS type assertions & non-null wrappers must NOT hide ambient globals
    expect(
      checkKernelSourceAst('a.ts', 'export const x = (Date as any).now()', rules),
    ).toHaveLength(1)
    expect(checkKernelSourceAst('a.ts', 'export const x = fetch!()', rules)).toHaveLength(1)
    expect(
      checkKernelSourceAst('a.ts', 'export const x = (<any>performance).now()', rules),
    ).toHaveLength(1)
    expect(checkKernelSourceAst('a.ts', "export const x = require('fs')", rules)).toHaveLength(1)

    // Re-exports & bare Node built-ins
    expect(
      checkKernelSourceAst('a.ts', "export { readFileSync } from 'node:fs'", rules),
    ).toHaveLength(1)
    expect(checkKernelSourceAst('a.ts', "export * from 'fs'", rules)).toHaveLength(1)
    expect(checkKernelSourceAst('a.ts', "import fs from 'fs'", rules)).toHaveLength(1)
    expect(checkKernelSourceAst('a.ts', "import path from 'path'", rules)).toHaveLength(1)
    expect(checkKernelSourceAst('a.ts', "import fs = require('fs')", rules)).toHaveLength(1)

    // Computed, template-literal, dynamic, destructured, and aliased Math.random escapes
    expect(checkKernelSourceAst('a.ts', "export const x = Math['random']()", rules)).toHaveLength(1)
    expect(checkKernelSourceAst('a.ts', 'export const x = Math[`random`]()', rules)).toHaveLength(1)
    expect(
      checkKernelSourceAst('a.ts', "export const x = (Math as any)['random']()", rules),
    ).toHaveLength(1)
    expect(
      checkKernelSourceAst('a.ts', 'export const f = (k: string) => Math[k]', rules),
    ).toHaveLength(1)
    expect(
      checkKernelSourceAst('a.ts', 'const { random } = Math; export const x = random()', rules),
    ).toHaveLength(1)
    expect(
      checkKernelSourceAst(
        'a.ts',
        "const { ['random']: r } = (Math as any); export const x = r()",
        rules,
      ),
    ).toHaveLength(1)
    expect(
      checkKernelSourceAst('a.ts', 'const { ...rest } = Math; export const x = rest', rules),
    ).toHaveLength(1)
    expect(
      checkKernelSourceAst(
        'a.ts',
        'export function f() { let r: unknown; ({ random: r } = Math); return r }',
        rules,
      ),
    ).toHaveLength(1)
    expect(
      checkKernelSourceAst('a.ts', 'const m = Math; export const x = m.min(1, 2)', rules),
    ).toHaveLength(1)

    // Pure type positions, local lexical bindings, Error subclass constructors, and deterministic Math helpers remain allowed
    expect(
      checkKernelSourceAst(
        'a.ts',
        `
export type T = Date
export class PureError extends Error {
  constructor(msg: string) {
    super(msg)
    this.name = 'PureError'
  }
}
export const n = (x: number): number => {
  let acc = Math.min(x, 10)
  acc += 1
  return acc
}
`,
        rules,
      ),
    ).toEqual([])
  })

  it('fails closed on unresolved import edges in Tier-0 closures and triggers cold sweep on unknown graph/global inputs', () => {
    const root = makeTempWorkspace()
    writeRel(
      root,
      'packages/alpha/src/kernel.ts',
      `import { mystery } from 'nonexistent-external-pkg'\nexport const run = () => mystery()\n`,
    )
    writeRel(root, 'packages/alpha/src/kernel.test.ts', `export const ok = true\n`)
    const manifest: Tier0Manifest = {
      version: 2,
      operatorVersion: 'oxc-ast-v3',
      operators: ['EqualityOperator'],
      purityRules: rules,
      kernels: [
        {
          id: 'alpha:kernel',
          file: 'packages/alpha/src/kernel.ts',
          owner: 'alpha',
          tests: ['packages/alpha/src/kernel.test.ts'],
          tier: 0,
          guarantee: 'truthful-outcomes',
        },
      ],
    }
    writeRel(root, 'docs/verifiability/tier0-manifest.json', JSON.stringify(manifest))

    const graph = createValueDependencyGraph(root)
    const violations = checkTier0Purity(root, graph)
    expect(
      violations.some((v) =>
        v.includes('unresolved external value import "nonexistent-external-pkg"'),
      ),
    ).toBe(true)

    const selection = selectChangedKernelsWithReason(manifest.kernels, ['README.md'], root, graph)
    expect(selection.coldSweep).toBe(true)
    expect(selection.kernels).toEqual(manifest.kernels)
    expect(selection.reason).toContain('unresolved')
  })

  it('enforces transitive value-import purity while ignoring type-only imports and rejecting cross-package tests', () => {
    const root = makeTempWorkspace()
    writeRel(
      root,
      'packages/alpha/src/types-impure.ts',
      `export interface Shape { readonly id: string }\nexport const bad = globalThis\n`,
    )
    writeRel(
      root,
      'packages/alpha/src/helper.ts',
      `export function helper(): unknown { return globalThis }\n`,
    )
    writeRel(
      root,
      'packages/alpha/src/kernel.ts',
      `import type { Shape } from './types-impure.ts'\nimport { helper } from './helper.ts'\nexport function run(s: Shape): unknown { return [s.id, helper()] }\n`,
    )
    writeRel(root, 'packages/alpha/src/kernel.test.ts', `export const ok = true\n`)
    writeRel(root, 'packages/beta/src/other.test.ts', `export const ok = true\n`)

    const manifest: Tier0Manifest = {
      version: 2,
      operatorVersion: 'oxc-ast-v3',
      operators: ['EqualityOperator'],
      purityRules: rules,
      kernels: [
        {
          id: 'alpha:kernel',
          file: 'packages/alpha/src/kernel.ts',
          owner: 'alpha',
          tests: ['packages/alpha/src/kernel.test.ts', 'packages/beta/src/other.test.ts'],
          tier: 0,
          guarantee: 'truthful-outcomes',
        },
      ],
    }
    writeRel(root, 'docs/verifiability/tier0-manifest.json', JSON.stringify(manifest))

    // Transitive value closure follows helper.ts, NOT type-only types-impure.ts
    expect(computeTransitiveValueClosure('packages/alpha/src/kernel.ts', root)).toEqual([
      'packages/alpha/src/helper.ts',
      'packages/alpha/src/kernel.ts',
    ])

    // Cross-package test throws in resolveKernelTestFiles and is flagged by checkTier0Purity
    expect(() => resolveKernelTestFiles(manifest.kernels[0]!, root)).toThrow(/cross-package test/)

    const violations = checkTier0Purity(root)
    expect(violations.some((v) => v.includes('cross-package test'))).toBe(true)
    expect(
      violations.some(
        (v) =>
          v.includes('via packages/alpha/src/helper.ts') &&
          v.includes('forbidden ambient global "globalThis"'),
      ),
    ).toBe(true)
    expect(violations.some((v) => v.includes('types-impure.ts'))).toBe(false)
  })

  it('invalidates cache salts and selects --changed kernels on transitive dependency edits', () => {
    const root = makeTempWorkspace()
    writeRel(root, 'packages/alpha/src/dep.ts', `export const k = 1\n`)
    writeRel(
      root,
      'packages/alpha/src/kernel.ts',
      `import { k } from './dep.ts'\nexport const run = (x: number) => x === k\n`,
    )
    writeRel(root, 'packages/alpha/src/test-helper.ts', `export const fixture = 1\n`)
    writeRel(
      root,
      'packages/alpha/src/kernel.test.ts',
      `import { fixture } from './test-helper.ts'\nimport { run } from './kernel.ts'\nvoid run(fixture)\n`,
    )
    const kernel: Tier0KernelSpec = {
      id: 'alpha:kernel',
      file: 'packages/alpha/src/kernel.ts',
      owner: 'alpha',
      tests: ['packages/alpha/src/kernel.test.ts'],
      tier: 0,
      guarantee: 'truthful-outcomes',
    }

    expect(selectChangedKernels([kernel], ['packages/alpha/src/dep.ts'], root)).toEqual([kernel])
    expect(selectChangedKernels([kernel], ['packages/alpha/src/test-helper.ts'], root)).toEqual([
      kernel,
    ])
    expect(selectChangedKernels([kernel], ['README.md'], root)).toEqual([])

    const saltBefore = computeKernelCacheSalt(kernel, kernel.tests, 'oxc-ast-v2', root)
    writeRel(root, 'packages/alpha/src/dep.ts', `export const k = 2\n`)
    const saltAfterDep = computeKernelCacheSalt(kernel, kernel.tests, 'oxc-ast-v2', root)
    expect(saltAfterDep).not.toBe(saltBefore)

    writeRel(root, 'packages/alpha/src/test-helper.ts', `export const fixture = 2\n`)
    const saltAfterTestHelper = computeKernelCacheSalt(kernel, kernel.tests, 'oxc-ast-v2', root)
    expect(saltAfterTestHelper).not.toBe(saltAfterDep)

    // ratchet-baseline.json must NOT be in GLOBAL_MUTATION_INPUT_FILES or cache salt
    expect(GLOBAL_MUTATION_INPUT_FILES).not.toContain('docs/verifiability/ratchet-baseline.json')
    const beforeBaselineEdit = computeKernelCacheSalt(kernel, kernel.tests, 'oxc-ast-v3', root)
    writeRel(root, 'docs/verifiability/ratchet-baseline.json', '{"version":4}\n')
    const afterBaselineEdit = computeKernelCacheSalt(kernel, kernel.tests, 'oxc-ast-v3', root)
    expect(afterBaselineEdit).toBe(beforeBaselineEdit)
    expect(
      selectChangedKernelsWithReason([kernel], ['docs/verifiability/ratchet-baseline.json'], root)
        .coldSweep,
    ).toBe(false)

    // Global toolchain/config inputs must both trigger cold sweep AND invalidate cache salt
    for (const globalInput of [
      'docs/verifiability/tier0-manifest.json',
      'vite.config.ts',
      'pnpm-lock.yaml',
      'package.json',
      'scripts/test-locale.ts',
      'scripts/mutation-runner.ts',
    ] as const) {
      expect(GLOBAL_MUTATION_INPUT_FILES).toContain(globalInput)
      const before = computeKernelCacheSalt(kernel, kernel.tests, 'oxc-ast-v2', root)
      writeRel(root, globalInput, `// v1 ${globalInput}\n`)
      const after = computeKernelCacheSalt(kernel, kernel.tests, 'oxc-ast-v2', root)
      expect(after).not.toBe(before)

      const sel = selectChangedKernelsWithReason([kernel], [globalInput], root)
      expect(sel.coldSweep).toBe(true)
      expect(sel.kernels).toEqual([kernel])
    }

    // Missing/unknown git diff range fails closed to cold sweep
    const unknownRange = selectChangedKernelsWithReason([kernel], undefined, root)
    expect(unknownRange.coldSweep).toBe(true)
    expect(unknownRange.kernels).toEqual([kernel])
  })
})

describe('resolveChangedBaseRef', () => {
  it('prefers explicit ref, then GITHUB_BASE_REF merge-base, then GITHUB_EVENT_BEFORE push range (cold sweep on unknown CI range), then local tag', () => {
    const calls: string[][] = []
    const fakeGit = (responses: Record<string, string>) => (args: readonly string[]) => {
      calls.push([...args])
      return responses[args.join(' ')]
    }

    expect(
      resolveChangedBaseRef({
        explicitRef: 'abc123',
        env: { GITHUB_BASE_REF: 'main', CI: 'true' },
        git: fakeGit({ 'rev-parse --verify --end-of-options abc123^{commit}': 'deadbeef' }),
      }),
    ).toBe('deadbeef')

    expect(
      resolveChangedBaseRef({
        env: { GITHUB_BASE_REF: 'main', CI: 'true' },
        git: fakeGit({ 'merge-base origin/main HEAD': 'prbase00' }),
      }),
    ).toBe('prbase00')

    expect(
      resolveChangedBaseRef({
        env: { CI: 'true', GITHUB_EVENT_BEFORE: '1111111111111111111111111111111111111111' },
        git: fakeGit({
          'rev-parse --verify --end-of-options 1111111111111111111111111111111111111111^{commit}':
            '1111111111111111111111111111111111111111',
        }),
      }),
    ).toBe('1111111111111111111111111111111111111111')

    // All-zero GITHUB_EVENT_BEFORE (new branch) or missing CI range returns undefined (cold sweep)
    expect(
      resolveChangedBaseRef({
        env: { CI: 'true', GITHUB_EVENT_BEFORE: '0000000000000000000000000000000000000000' },
        git: fakeGit({ 'rev-parse --verify HEAD~1^{commit}': 'parent00' }),
      }),
    ).toBeUndefined()

    expect(
      resolveChangedBaseRef({
        env: { CI: 'true' },
        git: fakeGit({ 'rev-parse --verify HEAD~1^{commit}': 'parent00' }),
      }),
    ).toBeUndefined()

    expect(
      resolveChangedBaseRef({
        env: {},
        git: fakeGit({
          'describe --tags --abbrev=0 --match v[0-9]*': 'v0.4.0',
          'rev-parse --verify --end-of-options v0.4.0^{commit}': 'tagsha00',
        }),
      }),
    ).toBe('tagsha00')
    expect(calls.length).toBeGreaterThan(0)
  })

  it('tracks JSON fixture imports without Oxc parse errors while failing closed on malformed JSON', () => {
    const root = makeTempWorkspace()
    writeRel(
      root,
      'packages/alpha/package.json',
      JSON.stringify({ name: '@test/alpha', exports: { '.': './src/kernel.ts' } }),
    )
    writeRel(root, 'packages/alpha/src/kernel.ts', 'export const double = (n: number) => n * 2\n')
    writeRel(root, 'fixtures/sample.json', '{"value": 21}\n')
    writeRel(
      root,
      'packages/alpha/src/kernel.test.ts',
      `import sample from '../../../fixtures/sample.json' with { type: 'json' }\nimport { double } from './kernel.ts'\nvoid double(sample.value)\n`,
    )
    const kernels: readonly Tier0KernelSpec[] = [
      {
        id: 'alpha:kernel',
        file: 'packages/alpha/src/kernel.ts',
        owner: 'alpha',
        tests: ['packages/alpha/src/kernel.test.ts'],
        tier: 0,
        guarantee: 'truthful-outcomes',
      },
    ]

    const graph = createValueDependencyGraph(root)
    const closure = graph.getValueClosure('packages/alpha/src/kernel.test.ts')
    expect(closure.parseErrors).toEqual([])
    expect(closure.files).toContain('fixtures/sample.json')

    const unrelated = selectChangedKernelsWithReason(kernels, ['README.md'], root, graph)
    expect(unrelated.coldSweep).toBe(false)
    expect(unrelated.kernels).toEqual([])

    const fixtureEdit = selectChangedKernelsWithReason(
      kernels,
      ['fixtures/sample.json'],
      root,
      graph,
    )
    expect(fixtureEdit.coldSweep).toBe(false)
    expect(fixtureEdit.kernels).toEqual(kernels)

    // Corrupt JSON still fails closed to a cold sweep
    writeRel(root, 'fixtures/sample.json', '{"broken": ')
    const brokenGraph = createValueDependencyGraph(root)
    const brokenSelection = selectChangedKernelsWithReason(
      kernels,
      ['README.md'],
      root,
      brokenGraph,
    )
    expect(brokenSelection.coldSweep).toBe(true)
    expect(brokenSelection.reason).toContain('unresolved or unparseable')
  })
})
