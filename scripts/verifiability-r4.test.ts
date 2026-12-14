import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseSync } from 'oxc-parser'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  applyMutantSource,
  classifyVerdictStatus,
  computeKernelCacheSalt,
  enumerateAstMutants,
  selectChangedKernels,
  summarizeKernel,
  type AstMutantOutcome,
} from './ast-mutate.ts'
import { resolveChangedBaseRef, verifyCleanBaselineAsync } from './mutation-runner.ts'
import {
  checkKernelSourceAst,
  checkTier0Purity,
  computeTransitiveValueClosure,
  resolveKernelTestFiles,
  type Tier0KernelSpec,
  type Tier0Manifest,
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

describe('oxc-ast-v2 AST mutation operators', () => {
  const allV2Ops = new Set([
    'BooleanLiteral',
    'ConditionalBoundary',
    'EqualityOperator',
    'LogicalOperator',
    'UnaryNegation',
    'SetEntryDeletion',
    'PolicyTableEntryDeletion',
    'ReturnValueMutation',
  ])

  it('enumerates syntactically valid SetEntryDeletion, PolicyTableEntryDeletion, and ReturnValueMutation sites', () => {
    const sample = `
const ERRORS = new Set(['ERROR', 'FAIL'])
const KEYS = ['DESC', 'TITLE'] as const
const POLICY = { a: 1, b: 2 } as const

export function checkFlag(v: string): boolean {
  return isAllowed(v)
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
    const sites = enumerateAstMutants('sample.ts', sample, allV2Ops)
    const byOp = (op: string) => sites.filter((s) => s.operator === op)

    // SetEntryDeletion: 2 entries in ERRORS (and not duplicated as PolicyTableEntryDeletion)
    expect(byOp('SetEntryDeletion')).toHaveLength(2)
    // PolicyTableEntryDeletion: 2 entries in KEYS + 2 entries in POLICY
    expect(byOp('PolicyTableEntryDeletion')).toHaveLength(4)
    // ReturnValueMutation: call in boolean fn + '' + 0 + { status: 'rejected' } + 'ok'
    expect(byOp('ReturnValueMutation')).toHaveLength(5)

    // Every single generated v2 mutant must parse cleanly with Oxc
    for (const site of sites) {
      const mutated = applyMutantSource(sample, site)
      expect(parseSync('sample.ts', mutated).errors).toEqual([])
    }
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

  it('tracks crashed separately from killed in KernelRatchetSummary', () => {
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
      { ...base, id: '3', status: 'survived' },
    ]
    const { summary, survivors, crashes } = summarizeKernel('pkg/a.ts', outcomes)
    expect(summary.killed).toBe(1)
    expect(summary.crashed).toBe(1)
    expect(summary.survived).toBe(1)
    expect(summary.total).toBe(3)
    expect(survivors).toHaveLength(1)
    expect(crashes).toHaveLength(1)
    expect('equivalentWithProof' in summary).toBe(false)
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
})

describe('transitive Tier-0 purity, per-package test ownership, and cache invalidation', () => {
  const rules: Tier0Manifest['purityRules'] = {
    forbiddenImportPrefixes: ['node:fs'],
    forbiddenGlobals: ['Date', 'globalThis', 'self', 'top'],
    forbiddenMemberCalls: ['Math.random'],
  }

  it('forbids globalThis, self, top, and dynamic import() in Tier-0 kernels', () => {
    expect(checkKernelSourceAst('a.ts', 'export const x = globalThis.foo', rules)).toHaveLength(1)
    expect(checkKernelSourceAst('a.ts', 'export const x = self.location', rules)).toHaveLength(1)
    expect(checkKernelSourceAst('a.ts', 'export const x = top.AISProxy', rules)).toHaveLength(1)
    expect(
      checkKernelSourceAst('a.ts', "export const x = () => import('./other.ts')", rules),
    ).toHaveLength(1)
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
      version: 1,
      operatorVersion: 'oxc-ast-v2',
      operators: ['EqualityOperator'],
      purityRules: rules,
      kernels: [
        {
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
  })
})

describe('resolveChangedBaseRef', () => {
  it('prefers explicit ref, then GITHUB_BASE_REF merge-base, then CI HEAD~1, then local tag', () => {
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
        env: { CI: 'true' },
        git: fakeGit({ 'rev-parse --verify HEAD~1^{commit}': 'parent00' }),
      }),
    ).toBe('parent00')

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
})
