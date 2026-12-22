import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vite-plus/test'

import {
  batchFindings,
  diffFindings,
  lockedTestFindings,
  effectAllowlistFindings,
  gapCeilingFindings,
  guaranteeEvidenceFindings,
  isProductionSource,
  isTestFile,
  mutationBaselineFindings,
  parseAllowances,
  parseUnifiedDiff,
  runHygiene,
  tier0Findings,
  workflowFindings,
  type DiffFile,
  type HygieneRule,
} from './delegate-hygiene.ts'
import { sha256 } from './line-state.ts'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function added(
  path: string,
  lines: readonly string[],
  status: DiffFile['status'] = 'modified',
): DiffFile {
  return {
    path,
    oldPath: path,
    status,
    added: lines.map((text, index) => ({ line: index + 1, text })),
    removed: [],
  }
}

function rules(files: readonly DiffFile[]): HygieneRule[] {
  return diffFindings(files).map((finding) => finding.rule)
}

const SRC = 'packages/rondo-stacks/src/thing.ts'
const TEST = 'packages/rondo-stacks/src/thing.test.ts'

describe('parseUnifiedDiff', () => {
  it('tracks added line numbers, removed lines, new, deleted and renamed files', () => {
    const files = parseUnifiedDiff(
      [
        'diff --git a/src/a.ts b/src/a.ts',
        'index 1..2 100644',
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -3,1 +3,2 @@',
        '-old',
        '+new one',
        '+new two',
        '@@ -10 +11 @@',
        '+later',
        'diff --git a/x.test.ts b/x.test.ts',
        'deleted file mode 100644',
        '--- a/x.test.ts',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        '-expect(1)',
        'diff --git a/old.ts b/new.ts',
        'similarity index 90%',
        'rename from old.ts',
        'rename to new.ts',
      ].join('\n'),
    )
    expect(files).toHaveLength(3)
    expect(files[0]).toMatchObject({
      path: 'src/a.ts',
      status: 'modified',
      removed: ['old'],
      added: [
        { line: 3, text: 'new one' },
        { line: 4, text: 'new two' },
        { line: 11, text: 'later' },
      ],
    })
    expect(files[1]).toMatchObject({ path: 'x.test.ts', status: 'deleted', removed: ['expect(1)'] })
    expect(files[2]).toMatchObject({ path: 'new.ts', oldPath: 'old.ts', status: 'renamed' })
  })
})

describe('file classes', () => {
  it('separates production source, tests and tooling', () => {
    expect(isProductionSource(SRC)).toBe(true)
    expect(isProductionSource('apps/studio/app/stacks/Modal.tsx')).toBe(true)
    expect(isProductionSource(TEST)).toBe(false)
    expect(isProductionSource('packages/rondo-stacks/src/testing.ts')).toBe(false)
    expect(isProductionSource('scripts/release.ts')).toBe(false)
    expect(isTestFile(TEST)).toBe(true)
    expect(isTestFile('packages/x/src/fixtures/doc.ts')).toBe(true)
    expect(isTestFile(SRC)).toBe(false)
  })
})

describe('line rules on production source', () => {
  it.each([
    ['legacy-name', 'export function startLegacyDrag() {}'],
    ['legacy-name', '/** @deprecated use dispatch */'],
    ['test-hook-global', 'globalThis.__RONDO_QUALIFY_OBSERVE__ = hook'],
    ['test-hook-global', 'if (window.__observe) {'],
    ['live-default', "const mode = options.mode ?? 'live'"],
    ['live-default', "environment: session.user.environment ?? 'JDV920',"],
    ['live-default', "const env = supplied || 'sandbox'"],
    ['optional-safety-option', '  readonly reviewedRevision?: string'],
    ['optional-safety-option', '  readonly effectMode?: EffectMode'],
    ['optional-safety-option', '  readonly requiredRole?: string'],
    ['lint-suppression', `// ${'oxlint'}-disable-next-line complexity`],
    ['lint-suppression', '// @ts-expect-error wrong on purpose'],
  ] as const)('%s: %s', (rule, line) => {
    expect(rules([added(SRC, [line])])).toEqual([rule])
  })

  it('reports one finding per rule and file, with the count of further lines', () => {
    const findings = diffFindings([
      added(SRC, ['const legacyA = 1', 'const ok = 2', 'const legacyB = 3']),
    ])
    expect(findings).toEqual([
      { rule: 'legacy-name', file: SRC, line: 1, detail: 'legacyA (+1 more line(s))' },
    ])
  })

  it('leaves ordinary code, required options and tests alone', () => {
    expect(
      rules([
        added(SRC, [
          '  readonly reviewedRevision: string',
          '  readonly required?: boolean',
          "const mode = 'preview'",
        ]),
        added(TEST, [
          'const legacyFixture = 1',
          '// @ts-expect-error negative type test',
          'globalThis.__X__ = 1',
        ]),
      ]),
    ).toEqual([])
  })
})

describe('swallowed errors', () => {
  it('flags empty catches, comment-only catches and bare returns across lines', () => {
    const findings = diffFindings([
      added(SRC, [
        'try { a() } catch {}',
        'try {',
        '  b()',
        '} catch (error) {',
        '  // Ignore storage quota errors gracefully.',
        '}',
        'try { c() } catch { return undefined }',
      ]),
    ])
    expect(findings.map((finding) => [finding.rule, finding.line])).toEqual([
      ['swallowed-error', 1],
      ['swallowed-error', 4],
      ['swallowed-error', 7],
    ])
  })

  it('accepts a catch that returns a structured failure or rethrows', () => {
    expect(
      rules([
        added(SRC, [
          "try { a() } catch { return { ok: false, reason: 'storage-failed' } }",
          'try { b() } catch (error) { throw new WrappedError(error) }',
        ]),
      ]),
    ).toEqual([])
  })
})

describe('test rules', () => {
  it('flags focused and skipped tests, deleted tests and net assertion loss', () => {
    const weakened: DiffFile = {
      path: TEST,
      oldPath: TEST,
      status: 'modified',
      added: [{ line: 1, text: `it.${'skip'}("x", () => {})` }],
      removed: ['expect(a).toBe(1)', 'expect(b).toBe(2)'],
    }
    expect(rules([weakened, added('packages/a/src/gone.test.ts', [], 'deleted')])).toEqual([
      'focused-or-skipped-test',
      'assertions-removed',
      'test-file-deleted',
    ])
  })

  it('accepts a test that swaps one assertion for another', () => {
    const swapped: DiffFile = {
      path: TEST,
      oldPath: TEST,
      status: 'modified',
      added: [{ line: 4, text: 'expect(result.status).toBe("failed")' }],
      removed: ['expect(result.status).toBe("ok")'],
    }
    expect(rules([swapped])).toEqual([])
  })
})

describe('guard files', () => {
  it('flags removed guard lines but not additions', () => {
    const guard: DiffFile = {
      path: 'scripts/architecture.test.ts',
      oldPath: 'scripts/architecture.test.ts',
      status: 'modified',
      added: [{ line: 9, text: "  'packages/new-thing'," }],
      removed: [],
    }
    expect(rules([guard])).toEqual([])
    expect(rules([{ ...guard, removed: ["  forbid('startLegacyDrag')"] }])).toEqual([
      'guard-weakened',
    ])
  })
})

describe('verifiability data', () => {
  const evidence = (gaps: unknown[], tests: unknown[]) => ({
    version: 1,
    entries: [{ id: 'M11', evidence: { tests }, gaps }],
  })
  const gap = { reason: 'R13.B3 and R13.B4 are open' }
  const test = { file: 'a.test.ts', name: 'refuses empty role' }

  it('flags a removed or reworded gap and a removed evidence reference', () => {
    expect(
      guaranteeEvidenceFindings(evidence([gap], [test]), evidence([], [test])).map((f) => f.rule),
    ).toEqual(['evidence-gap-removed'])
    expect(
      guaranteeEvidenceFindings(
        evidence([gap], [test]),
        evidence([{ reason: 'R13.B4 is open' }], [test]),
      ).map((f) => f.rule),
    ).toEqual(['evidence-gap-removed'])
    expect(
      guaranteeEvidenceFindings(evidence([gap], [test]), evidence([gap], [])).map((f) => f.rule),
    ).toEqual(['evidence-ref-removed'])
  })

  it('accepts added evidence and added gaps', () => {
    const more = { file: 'b.test.ts', name: 'refuses abc' }
    expect(
      guaranteeEvidenceFindings(
        evidence([gap], [test]),
        evidence([gap, { reason: 'new' }], [test, more]),
      ),
    ).toEqual([])
  })

  it('flags any maxGaps change', () => {
    expect(
      gapCeilingFindings({ version: 1, maxGaps: 18 }, { version: 1, maxGaps: 17 }),
    ).toHaveLength(1)
    expect(gapCeilingFindings({ version: 1, maxGaps: 18 }, { version: 1, maxGaps: 18 })).toEqual([])
  })

  it('flags removed Tier-0 kernels, lost kernel tests and changed operators', () => {
    const manifest = (operators: string[], tests: string[]) => ({
      operators,
      purityRules: {},
      kernels: [{ id: 'k', tests }],
    })
    expect(
      tier0Findings(manifest(['A'], ['t1', 't2']), manifest(['A'], ['t1', 't2', 't3'])),
    ).toEqual([])
    expect(
      tier0Findings(manifest(['A', 'B'], ['t1', 't2']), manifest(['A'], ['t1'])).map(
        (f) => f.detail,
      ),
    ).toEqual(['operators changed', 'kernel k lost test t2'])
  })

  it('flags raised ceilings, removed kernels and new kernels that allow crashes', () => {
    const baseline = (kernels: unknown[]) => ({ kernels })
    const kernel = (id: string, crashed: number) => ({
      id,
      maxSurvivedCeiling: 0,
      maxCrashedCeiling: crashed,
    })
    expect(
      mutationBaselineFindings(
        baseline([kernel('a', 1)]),
        baseline([kernel('a', 0), kernel('b', 0)]),
      ),
    ).toEqual([])
    expect(
      mutationBaselineFindings(
        baseline([kernel('a', 1), kernel('gone', 0)]),
        baseline([kernel('a', 2), kernel('new', 44)]),
      ).map((f) => f.detail),
    ).toEqual([
      'kernel gone removed',
      'a: raised maxCrashedCeiling 2',
      'new: new kernel allows maxCrashedCeiling 44',
    ])
  })

  it('flags new effect gateway allowlist entries only', () => {
    const entry = { file: 'a.ts', symbol: 'print', locator: 'x' }
    expect(effectAllowlistFindings({ entries: [entry] }, { entries: [] })).toEqual([])
    expect(effectAllowlistFindings({ entries: [] }, { entries: [entry] })).toHaveLength(1)
  })
})

describe('workflow scripts', () => {
  const emulatorWorkflow = `
jobs:
  smoke:
    steps:
      - name: Device smoke
        uses: reactivecircus/android-emulator-runner@v2
        with:
          script: |
            if [[ -f out.apk ]]; then
              adb install out.apk
            fi
      - run: echo \${{ github.sha }}
`

  it('flags multi-line shell in android-emulator-runner scripts and reports shellcheck problems', () => {
    const findings = workflowFindings('.github/workflows/native.yml', emulatorWorkflow, (script) =>
      script.includes('GHEXPR') ? undefined : 'SC2000 example',
    )
    expect(findings.map((finding) => finding.detail)).toEqual([
      'jobs.smoke.steps[0] (Device smoke): android-emulator-runner runs each script line separately; move multi-line shell into a script file',
      'jobs.smoke.steps[0] (Device smoke): SC2000 example',
    ])
  })
})

describe('allowances', () => {
  it('parses rule and rule@path, and rejects unknown rules', () => {
    expect(parseAllowances(['swallowed-error@a.ts,gap-ceiling-changed', ''])).toEqual([
      { rule: 'swallowed-error', path: 'a.ts' },
      { rule: 'gap-ceiling-changed', path: undefined },
    ])
    expect(() => parseAllowances(['no-such-rule'])).toThrow('Unknown hygiene rule')
  })
})

describe('runHygiene against a real repository', () => {
  function gitIn(dir: string, args: readonly string[]): void {
    const run = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], {
      cwd: dir,
      encoding: 'utf8',
    })
    if (run.status !== 0) {
      throw new Error(run.stderr)
    }
  }

  function write(dir: string, path: string, text: string): void {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }

  it('fails a branch that closes a gap on its own, and passes it once the orchestrator allows it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'delegate-hygiene-repo-'))
    tempDirs.push(dir)
    const evidencePath = 'docs/verifiability/guarantee-evidence.json'
    const entry = (gaps: unknown[]) =>
      JSON.stringify({ version: 1, entries: [{ id: 'M11', evidence: {}, gaps }] })
    gitIn(dir, ['init', '-q', '-b', 'main'])
    write(dir, evidencePath, entry([{ reason: 'B3 and B4 open' }]))
    write(dir, SRC, 'export const a = 1\n')
    gitIn(dir, ['add', '.'])
    gitIn(dir, ['commit', '-qm', 'base'])
    gitIn(dir, ['checkout', '-qb', 'agent'])
    write(dir, evidencePath, entry([]))
    write(
      dir,
      SRC,
      'export const a = 1\nexport function load() {\n  try { return read() } catch { return undefined }\n}\n',
    )
    gitIn(dir, ['commit', '-qam', 'agent work'])
    // main moves on after the branch point; its changes must not count against the branch.
    gitIn(dir, ['checkout', '-q', 'main'])
    write(dir, 'packages/rondo-stacks/src/later.ts', 'const legacyThing = 1\n')
    gitIn(dir, ['add', '.'])
    gitIn(dir, ['commit', '-qm', 'main moves on'])
    gitIn(dir, ['checkout', '-q', 'agent'])

    const report = runHygiene(dir, 'main', { allowances: [] })
    expect(report.blocking.map((finding) => [finding.rule, finding.file, finding.line])).toEqual([
      ['swallowed-error', SRC, 3],
      ['evidence-gap-removed', evidencePath, undefined],
    ])
    const allowed = runHygiene(dir, 'main', {
      allowances: parseAllowances(['swallowed-error@' + SRC, 'evidence-gap-removed']),
    })
    expect(allowed.blocking).toEqual([])
    expect(allowed.allowed).toHaveLength(2)
  })
})

describe('small batches and locked tests', () => {
  it('flags a task that changes more production lines than the limit, ignoring tests', () => {
    const big = added(
      SRC,
      Array.from({ length: 6 }, (_, index) => `const v${index} = ${index}`),
    )
    const tests = added(
      TEST,
      Array.from({ length: 50 }, () => 'expect(1).toBe(1)'),
    )
    expect(batchFindings([big, tests], 6)).toEqual([])
    expect(batchFindings([{ ...big, removed: ['old'] }, tests], 6)).toEqual([
      {
        rule: 'batch-too-large',
        file: '(production source)',
        detail: '7 production lines changed; the limit is 6',
      },
    ])
  })

  it('flags locked acceptance tests that were edited or deleted', () => {
    const locked = { 'a.test.ts': sha256('expect(a)'), 'b.test.ts': sha256('expect(b)') }
    const files: Record<string, string> = {
      'a.test.ts': 'expect(a)',
      'b.test.ts': 'expect(b) // tweak',
    }
    expect(lockedTestFindings(locked, (path) => files[path])).toEqual([
      { rule: 'locked-test-edited', file: 'b.test.ts', detail: 'content changed' },
    ])
    expect(lockedTestFindings(locked, () => undefined).map((finding) => finding.detail)).toEqual([
      'deleted',
      'deleted',
    ])
  })
})
