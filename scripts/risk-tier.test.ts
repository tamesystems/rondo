import { resolve } from 'node:path'
import { describe, expect, it } from 'vite-plus/test'

import {
  approvalQuestion,
  changedFiles,
  classifyChange,
  globToRegExp,
  readPolicy,
} from './risk-tier.ts'

const POLICY = readPolicy(resolve(import.meta.dirname, '..'))

describe('globToRegExp', () => {
  it('matches ** across directories and * within one segment', () => {
    expect(globToRegExp('**/*sign*.ts').test('apps/studio/app/stacks/signing-pins.ts')).toBe(true)
    expect(globToRegExp('**/*sign*.ts').test('signing.ts')).toBe(true)
    expect(globToRegExp('packages/x/src/**').test('packages/x/src/a/b.ts')).toBe(true)
    expect(globToRegExp('scripts/*.ts').test('scripts/a/b.ts')).toBe(false)
    expect(globToRegExp('vite.config.ts').test('viteXconfig.ts')).toBe(false)
  })
})

describe('the risk policy', () => {
  it.each([
    ['packages/rondo-stacks/src/spec.ts', 'parsing stacks'],
    ['packages/jde-orchestrator/src/studio-write.ts', 'writes'],
    ['packages/durable-effects/src/internal-utils.ts', 'durable'],
    ['package.json', 'package manifests'],
  ])('%s needs the orchestrator to read it', (file, reason) => {
    const decision = classifyChange(POLICY, [file], [])
    expect(decision.tier).toBe('review')
    expect(decision.reasons.join(' ')).toContain(reason)
  })

  it.each([
    ['apps/studio/app/stacks/signing-pins.ts', 'signing'],
    ['apps/studio/app/stacks/quick-publish.ts', 'publishing'],
    ['packages/rondo-stacks/src/approval-decision.ts', 'approvals'],
    ['apps/player-android/src/auth/secure-session.ts', 'login'],
    ['apps/studio/app/stacks/studio-auth.ts', 'login'],
    ['scripts/delegate-gate.ts', 'approvals, gates'],
    ['docs/GUARANTEES.md', 'approvals, gates'],
    ['.agents/delegation/risk-policy.json', 'approvals, gates'],
    ['.github/workflows/ci.yml', 'CI'],
    ['pnpm-lock.yaml', 'dependencies'],
  ])('%s needs the user', (file, reason) => {
    const decision = classifyChange(POLICY, [file], [])
    expect(decision.tier).toBe('user')
    expect(decision.reasons.join(' ')).toContain(reason)
  })

  it.each([
    'packages/rondo-orchestrator/src/flow-canvas.tsx',
    'packages/rondo-ui/src/drag-choice.ts',
    'packages/rondo-stacks/src/table-utils.test.ts',
    'docs/TESTING.md',
    'scripts/architecture.test.ts',
    'scripts/mutants.ts',
  ])('%s merges on a passing gate', (file) => {
    expect(classifyChange(POLICY, [file], [])).toEqual({ tier: 'auto', reasons: [] })
  })

  it('takes the highest tier any area or waiver asks for', () => {
    const decision = classifyChange(
      POLICY,
      ['packages/rondo-stacks/src/spec.ts', 'pnpm-lock.yaml'],
      [],
    )
    expect(decision.tier).toBe('user')
    expect(decision.reasons).toHaveLength(2)
  })

  it('needs the user when the orchestrator waived an evidence or safety check', () => {
    const file = ['packages/rondo-ui/src/drag-choice.ts']
    expect(classifyChange(POLICY, file, ['swallowed-error@x.ts']).tier).toBe('auto')
    expect(classifyChange(POLICY, file, ['gap-ceiling-changed']).reasons).toEqual([
      'the orchestrator waived the "gap-ceiling-changed" check (gap-ceiling-changed)',
    ])
  })
})

describe('approvalQuestion', () => {
  it('says what it is, why it needs the user, and whether checks passed', () => {
    expect(
      approvalQuestion({
        subjects: ['fix(studio): require the reviewed envelope'],
        decision: {
          tier: 'user',
          reasons: ['publishing or the catalog (M2, M7) (quick-publish.ts)'],
        },
        gatePassed: true,
      }),
    ).toBe(
      'Merge "fix(studio): require the reviewed envelope"?\nIt needs your OK because it changes:\n  - publishing or the catalog (M2, M7) (quick-publish.ts)\nAll automatic checks passed. (merge / leave)',
    )
  })
})

describe('changedFiles', () => {
  it('refuses an unreadable range instead of calling it no change', () => {
    expect(() =>
      changedFiles(resolve(import.meta.dirname, '..'), 'HEAD', 'no-such-ref-xyz'),
    ).toThrow(/Cannot diff/)
  })
})
