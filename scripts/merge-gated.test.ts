import { describe, expect, it } from 'vite-plus/test'

import {
  gateSteps,
  pickHygieneBaseline,
  shouldPullAndon,
  type GateReceipt,
} from './delegate-gate.ts'
import { checkMerge, describeRefusal, type MergeCheckInput } from './merge-gated.ts'

const SHA = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)

function receipt(overrides: Partial<GateReceipt> = {}): GateReceipt {
  return {
    version: 1,
    sha: SHA,
    baseRef: 'main',
    mergeBase: HEAD,
    allowances: [],
    steps: [
      { id: 'delegate-hygiene', status: 'passed', durationMs: 1 },
      { id: 'verify', status: 'passed', durationMs: 1 },
    ],
    passed: true,
    finishedAt: '2026-12-15T00:00:00.000Z',
    ...overrides,
  }
}

function input(overrides: Partial<MergeCheckInput> = {}): MergeCheckInput {
  return {
    approved: 'Yes',
    clean: true,
    sha: SHA,
    receipt: receipt(),
    fastForward: true,
    head: HEAD,
    ...overrides,
  }
}

const ANDON = {
  reason: 'main failed its gate at step verify',
  commit: HEAD,
  pulledBy: 'gate' as const,
  pulledAt: '2026-12-16T00:00:00.000Z',
}

describe('checkMerge', () => {
  it('lets only the marked fix through while the line is stopped, and still needs its receipt', () => {
    expect(checkMerge(input({ andon: ANDON, fixesAndon: true }))).toBeUndefined()
    expect(checkMerge(input({ andon: ANDON, fixesAndon: true, receipt: undefined }))?.kind).toBe(
      'no-receipt',
    )
  })

  it('allows a fast-forward to a gated commit the user approved', () => {
    expect(checkMerge(input())).toBeUndefined()
  })

  it('merges a low-risk gated change without asking, but never an ungated one', () => {
    const auto = { tier: 'auto' as const, reasons: [] }
    expect(checkMerge(input({ approved: '', tier: auto }))).toBeUndefined()
    expect(checkMerge(input({ approved: '', tier: auto, receipt: undefined }))?.kind).toBe(
      'no-receipt',
    )
    expect(checkMerge(input({ approved: '', tier: auto, andon: ANDON }))?.kind).toBe('line-stopped')
  })

  it('merges a review-tier change once the orchestrator records what it checked', () => {
    const review = { tier: 'review' as const, reasons: ['writes to JDE'] }
    expect(
      checkMerge(input({ approved: '', tier: review, reviewed: 'read the diff' })),
    ).toBeUndefined()
    const refusal = checkMerge(input({ approved: '', tier: review }))
    expect(refusal === undefined ? '' : describeRefusal(refusal)).toContain('- writes to JDE')
  })

  it('hands the plain-language question back when a high-risk change has no approval', () => {
    const refusal = checkMerge(
      input({ approved: '', tier: { tier: 'user', reasons: ['x'] }, question: 'Merge "a"?' }),
    )
    expect(refusal === undefined ? '' : describeRefusal(refusal)).toContain('Merge "a"?')
  })

  it.each([
    ['no-approval', { approved: '  ' }],
    ['no-approval', { approved: '', tier: { tier: 'user', reasons: ['signing'] } }],
    ['no-review', { approved: '', tier: { tier: 'review', reasons: ['writes'] } }],
    ['dirty', { clean: false }],
    ['no-receipt', { receipt: undefined }],
    ['no-receipt', { receipt: receipt({ sha: 'c'.repeat(40) }) }],
    ['gate-failed', { receipt: receipt({ passed: false }) }],
    ['not-fast-forward', { fastForward: false }],
    ['line-stopped', { andon: ANDON }],
  ] as const)('refuses with %s', (kind, overrides) => {
    const refusal = checkMerge(input(overrides))
    expect(refusal?.kind).toBe(kind)
    expect(describeRefusal(refusal ?? { kind: 'dirty' })).toMatch(/^Refused: /)
  })

  it('names the failed gate step', () => {
    const failed = receipt({
      passed: false,
      steps: [
        { id: 'delegate-hygiene', status: 'passed', durationMs: 1 },
        { id: 'mutation-changed', status: 'failed', durationMs: 1 },
      ],
    })
    const refusal = checkMerge(input({ receipt: failed }))
    expect(refusal === undefined ? '' : describeRefusal(refusal)).toContain('(mutation-changed)')
  })
})

describe('gateSteps', () => {
  it('runs hygiene first, then verify, then mutations scoped to the merge-base', () => {
    const steps = gateSteps('/repo', {
      mergeBase: HEAD,
      allowances: ['swallowed-error@a.ts'],
      task: 'R13-B3',
    })
    expect(steps.map((step) => step.id)).toEqual([
      'delegate-hygiene',
      'verify',
      'browser-ltl',
      'mutation-changed',
      'tier0-ast-mutation-changed',
    ])
    expect(steps[0]?.args).toContain('--allow=swallowed-error@a.ts')
    expect(steps[0]?.args).toContain('--task=R13-B3')
    expect(steps[2]?.args.slice(1)).toEqual(['--verify-digest'])
    expect(steps[3]?.args.slice(1)).toEqual(['--changed', HEAD])
    expect(steps[4]?.args.slice(1)).toEqual(['--changed', `--base=${HEAD}`])
  })
})

describe('shouldPullAndon', () => {
  it('stops the line only when main itself fails its gate', () => {
    expect(shouldPullAndon(receipt({ main: true, passed: false }))).toBe(true)
    expect(shouldPullAndon(receipt({ main: true, passed: true }))).toBe(false)
    expect(shouldPullAndon(receipt({ passed: false }))).toBe(false)
  })
})

describe('gate:main hygiene baseline', () => {
  const hygiene = (status: 'passed' | 'failed') => [
    { id: 'delegate-hygiene', status, durationMs: 1 },
    { id: 'mutation-changed', status: 'failed' as const, durationMs: 1 },
  ]

  it('judges only what landed since the newest ancestor main commit that passed hygiene', () => {
    const receipts = [
      receipt({
        sha: 'old',
        main: true,
        passed: false,
        steps: hygiene('passed'),
        finishedAt: '2026-12-16T00:00:00Z',
      }),
      receipt({
        sha: 'new',
        main: true,
        passed: false,
        steps: hygiene('passed'),
        finishedAt: '2026-12-16T02:00:00Z',
      }),
      receipt({
        sha: 'failed',
        main: true,
        passed: false,
        steps: hygiene('failed'),
        finishedAt: '2026-12-16T03:00:00Z',
      }),
      receipt({ sha: 'branch', passed: true, finishedAt: '2026-12-16T04:00:00Z' }),
      receipt({ sha: 'elsewhere', main: true, passed: true, finishedAt: '2026-12-16T05:00:00Z' }),
    ]
    const ancestors = new Set(['old', 'new', 'failed', 'branch'])
    expect(pickHygieneBaseline(receipts, (sha) => ancestors.has(sha))).toBe('new')
    expect(pickHygieneBaseline(receipts, () => false)).toBeUndefined()
  })

  it('sends hygiene its own base while mutations keep the merge-base', () => {
    const steps = gateSteps('/repo', { mergeBase: HEAD, hygieneBase: SHA, allowances: [] })
    expect(steps[0]?.args).toContain(`--base=${SHA}`)
    expect(steps[3]?.args.slice(1)).toEqual(['--changed', HEAD])
  })
})
