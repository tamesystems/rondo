import {
  createFaultyJournalStore,
  createMemoryJournalStore,
  type JournalStoreFaults,
} from '@tamesystems/durable-effects/testing'
import { describe, expect, it } from 'vite-plus/test'

import * as scriptLtl from '../../../scripts/ltl.ts'
import {
  always,
  alwaysImpliesEventually,
  alwaysNext,
  buildSupportBundle,
  createFleetTelemetryCollector,
  createStackInvariantMonitor,
  evaluateLtlProperties,
  evaluateStackInvariants,
  generateBaselineStackSuite,
  HELD_ORDERS_STACK,
  lintStackSpec,
  parseStackSpec,
  parseStackTestSuite,
  precedes,
  runStackTestSuite,
  stackSpecSchema,
  type StackSpec,
  type StackTestCase,
  type StackTestSuite,
  type StackTraceStep,
} from './core.ts'

const APPROVAL_STACK: StackSpec = {
  version: 1,
  meta: { id: 'r13-approve-post', title: 'Approve and post batch' },
  orchestrations: {
    loadBatch: {
      name: 'ORCH_LOAD_BATCH',
      label: 'Load batch',
      mode: 'query',
      inputFormat: 'inputs',
    },
    approve: {
      name: 'ORCH_APPROVE_BATCH',
      label: 'Approve batch',
      mode: 'mutation',
      inputFormat: 'inputs',
      confirmMessage: 'Approve this batch in JD Edwards?',
    },
    post: { name: 'ORCH_POST_BATCH', label: 'Post batch', mode: 'mutation', inputFormat: 'inputs' },
  },
  initialState: { approved: false, batch: '00042', note: '' },
  initialCard: 'review',
  cards: [
    {
      id: 'review',
      title: 'Review batch',
      onEnter: [{ type: 'callOrchestration', binding: 'loadBatch', inputs: {} }],
      blocks: [
        {
          kind: 'actions',
          id: 'review-actions',
          buttons: [
            {
              id: 'approve-button',
              label: 'Approve batch',
              actions: [
                {
                  type: 'callOrchestration',
                  binding: 'approve',
                  inputs: { Batch: { $state: 'batch' } },
                  onSuccess: [
                    { type: 'setState', key: 'approved', value: true },
                    { type: 'navigate', cardId: 'post' },
                  ],
                },
              ],
            },
            {
              id: 'skip-button',
              label: 'Go to posting',
              actions: [{ type: 'navigate', cardId: 'post' }],
            },
          ],
        },
      ],
    },
    {
      id: 'post',
      title: 'Post batch',
      blocks: [
        {
          kind: 'actions',
          id: 'post-actions',
          buttons: [
            {
              id: 'post-button',
              label: 'Post batch',
              actions: [
                {
                  type: 'callOrchestration',
                  binding: 'post',
                  inputs: { Batch: { $state: 'batch' } },
                },
              ],
            },
            {
              id: 'locked-button',
              label: 'Locked post',
              disabled: { op: 'eq', left: { $state: 'approved' }, right: false },
              actions: [
                {
                  type: 'callOrchestration',
                  binding: 'post',
                  inputs: { Batch: { $state: 'batch' } },
                },
              ],
            },
          ],
        },
      ],
    },
  ],
}

const GUARDED_STACK: StackSpec = {
  ...APPROVAL_STACK,
  invariants: {
    'approval-before-post': {
      kind: 'precedes',
      before: { when: { op: 'eq', left: { $state: 'approved' }, right: true } },
      after: { mutation: 'post' },
    },
  },
}

function faultyStores(faults: JournalStoreFaults = {}) {
  return () => createFaultyJournalStore(createMemoryJournalStore({ durability: 'strict' }), faults)
}

function suiteOf(spec: StackSpec, cases: readonly StackTestCase[]): StackTestSuite {
  return { specId: spec.meta.id, seed: 7, cases }
}

const APPROVE_THEN_POST: StackTestCase = {
  id: 'approve-then-post',
  title: 'Approve, then post',
  fixture: { replies: { approve: 'success', post: 'success' } },
  steps: [
    { kind: 'press', buttonId: 'approve-button' },
    { kind: 'confirm' },
    { kind: 'press', buttonId: 'post-button' },
  ],
  expect: {
    activeCard: 'post',
    state: { approved: true, batch: '00042' },
    mutations: ['approve', 'post'],
    mutationStatus: { approve: 'success', post: 'success' },
  },
}

const POST_WITHOUT_APPROVAL: StackTestCase = {
  id: 'post-without-approval',
  title: 'Skip approval and post',
  fixture: { replies: { post: 'success' } },
  steps: [
    { kind: 'press', buttonId: 'skip-button' },
    { kind: 'press', buttonId: 'post-button' },
  ],
  expect: { activeCard: 'post', mutations: ['post'], mutationStatus: { post: 'success' } },
}

describe('R13.B5 baseline suite generation', () => {
  it('covers every card and every mutation against success, failure, unknown, and timeout deterministically', () => {
    const suite = generateBaselineStackSuite(APPROVAL_STACK)
    expect(suite.cases.map((c) => c.id)).toEqual([
      'card:review',
      'card:post',
      'mutation:approve:success',
      'mutation:approve:failure',
      'mutation:approve:unknown',
      'mutation:approve:timeout',
      'mutation:post:success',
      'mutation:post:failure',
      'mutation:post:unknown',
      'mutation:post:timeout',
    ])
    expect(generateBaselineStackSuite(APPROVAL_STACK)).toEqual(suite)
    expect(generateBaselineStackSuite(APPROVAL_STACK, { seed: 99 }).seed).toBe(99)
    expect(suite.cases.find((c) => c.id === 'mutation:post:timeout')).toEqual({
      id: 'mutation:post:timeout',
      title: 'Send "Post batch" and settle as timeout',
      fixture: { replies: { post: 'timeout' } },
      steps: [
        { kind: 'navigate', cardId: 'post' },
        {
          kind: 'run',
          actions: [
            { type: 'callOrchestration', binding: 'post', inputs: { Batch: { $state: 'batch' } } },
          ],
        },
      ],
      expect: { mutations: ['post'], mutationStatus: { post: 'unknown' } },
    })
    expect(suite.cases.find((c) => c.id === 'mutation:approve:failure')?.steps.at(-1)).toEqual({
      kind: 'confirm',
    })
    expect(parseStackTestSuite(suite)).toEqual({ ok: true, suite })
  })

  it('builds a full baseline for a sample stack whose write is reached through a confirmed button', () => {
    const suite = generateBaselineStackSuite(HELD_ORDERS_STACK)
    expect(suite.cases.map((c) => c.id)).toEqual([
      'card:search',
      'card:release',
      'mutation:releaseHold:success',
      'mutation:releaseHold:failure',
      'mutation:releaseHold:unknown',
      'mutation:releaseHold:timeout',
    ])
  })

  it('rejects malformed suites at the parse boundary', () => {
    const parsed = parseStackTestSuite({
      specId: 'x',
      seed: 1,
      cases: [
        {
          id: 'bad',
          title: 'Bad',
          fixture: { replies: { post: 'maybe' } },
          steps: [{ kind: 'teleport' }],
          expect: {},
        },
      ],
    })
    expect(parsed.ok).toBe(false)
    expect(parsed.ok ? [] : parsed.errors.join(' ')).toMatch(/replies\.post/)
    expect(parsed.ok ? [] : parsed.errors.join(' ')).toMatch(/mutations/)
  })
})

describe('R13.B5 headless suite runner', () => {
  it('passes the generated baseline headlessly over a faulty journal with a full coverage report', async () => {
    const suite = generateBaselineStackSuite(APPROVAL_STACK)
    const report = await runStackTestSuite({
      spec: APPROVAL_STACK,
      suite,
      createJournalStore: faultyStores(),
    })
    expect(report.cases.filter((c) => !c.ok).map((c) => [c.id, c.diagnostics])).toEqual([])
    expect(report.ok).toBe(true)
    expect(report.seed).toBe(suite.seed)
    expect(report.coverage).toEqual({
      cardsVisited: ['review', 'post'],
      cardsMissed: [],
      mutationOutcomesCovered: [
        'approve:success',
        'approve:failure',
        'approve:unknown',
        'approve:timeout',
        'post:success',
        'post:failure',
        'post:unknown',
        'post:timeout',
      ],
      mutationOutcomesMissed: [],
    })
    const again = await runStackTestSuite({
      spec: APPROVAL_STACK,
      suite,
      createJournalStore: faultyStores(),
    })
    expect(again).toEqual(report)
  })

  it('passes a scripted operator journey and reports partial coverage honestly', async () => {
    const report = await runStackTestSuite({
      spec: APPROVAL_STACK,
      suite: suiteOf(APPROVAL_STACK, [APPROVE_THEN_POST]),
      createJournalStore: faultyStores(),
    })
    expect(report.cases[0]?.diagnostics).toEqual([])
    expect(report.ok).toBe(true)
    expect(report.coverage.mutationOutcomesCovered).toEqual(['approve:success', 'post:success'])
    expect(report.coverage.mutationOutcomesMissed).toContain('post:timeout')
  })

  it('fails negative controls with clear diagnostics', async () => {
    const cases: StackTestCase[] = [
      {
        ...APPROVE_THEN_POST,
        id: 'wrong-state',
        expect: { ...APPROVE_THEN_POST.expect, state: { approved: false } },
      },
      {
        id: 'missing-transition',
        title: 'Failed approval stays on review',
        fixture: { replies: { approve: 'failure' } },
        steps: [{ kind: 'press', buttonId: 'approve-button' }, { kind: 'confirm' }],
        expect: {
          activeCard: 'post',
          mutations: ['approve'],
          mutationStatus: { approve: 'failure' },
        },
      },
      { ...POST_WITHOUT_APPROVAL, id: 'unguarded-write', expect: { mutations: [] } },
      {
        id: 'disabled-button',
        title: 'Locked post stays locked',
        fixture: {},
        steps: [
          { kind: 'navigate', cardId: 'post' },
          { kind: 'press', buttonId: 'locked-button' },
          { kind: 'confirm' },
        ],
        expect: { mutations: [] },
      },
      {
        id: 'unscripted-reply',
        title: 'Post without a scripted reply',
        fixture: {},
        steps: [
          { kind: 'navigate', cardId: 'post' },
          { kind: 'press', buttonId: 'post-button' },
        ],
        expect: { mutations: ['post'] },
      },
    ]
    const report = await runStackTestSuite({
      spec: APPROVAL_STACK,
      suite: suiteOf(APPROVAL_STACK, cases),
      createJournalStore: faultyStores(),
    })
    expect(report.ok).toBe(false)
    expect(Object.fromEntries(report.cases.map((c) => [c.id, c.diagnostics]))).toEqual({
      'wrong-state': ['Expected state "approved" to be false but it was true.'],
      'missing-transition': ['Expected active card "post" but it was "review".'],
      'unguarded-write': [
        'Unguarded write "post" was sent but the case does not expect it.',
        'Expected writes [] but the case sent ["post"].',
      ],
      'disabled-button': [
        'Step 2 (press): button "locked-button" is disabled.',
        'Step 3 (confirm): no confirmation was pending.',
      ],
      'unscripted-reply': ['Write "post" has no scripted reply in the fixture.'],
    })
  })

  it('surfaces injected journal claim faults as a write that was never sent', async () => {
    const report = await runStackTestSuite({
      spec: APPROVAL_STACK,
      suite: suiteOf(APPROVAL_STACK, [APPROVE_THEN_POST]),
      createJournalStore: faultyStores({ failClaim: true }),
    })
    expect(report.ok).toBe(false)
    expect(report.cases[0]?.diagnostics).toContain(
      'Expected writes ["approve","post"] but the case sent [].',
    )
    expect(report.coverage.mutationOutcomesCovered).toEqual([])
  })
})

describe('R13.B6 author temporal invariants', () => {
  it('rejects unknown cards and missing or query-only mutation bindings at each event location', () => {
    const findings = lintStackSpec({
      ...APPROVAL_STACK,
      invariants: {
        valid: { kind: 'precedes', before: { card: 'review' }, after: { mutation: 'approve' } },
        wrongOrder: { kind: 'precedes', before: { mutation: 'missing' }, after: { card: 'gone' } },
        check: { kind: 'always', trigger: { mutation: 'loadBatch' }, holds: { card: 'typo' } },
        move: { kind: 'alwaysNext', trigger: { card: 'post' }, next: { mutation: 'loadBatch' } },
        finish: {
          kind: 'eventually',
          trigger: { mutation: 'post' },
          goal: { card: 'done' },
          withinSteps: 3,
        },
      },
    }).filter((finding) => finding.code === 'UNKNOWN_INVARIANT_TARGET')
    expect(findings.map(({ severity, location }) => [severity, location])).toEqual([
      ['error', 'invariants.wrongOrder.before.mutation'],
      ['error', 'invariants.wrongOrder.after.card'],
      ['error', 'invariants.check.trigger.mutation'],
      ['error', 'invariants.check.holds.card'],
      ['error', 'invariants.move.next.mutation'],
      ['error', 'invariants.finish.goal.card'],
    ])
    expect(lintStackSpec(GUARDED_STACK).filter((finding) => finding.severity === 'error')).toEqual(
      [],
    )
  })

  it('checks every observed state, including an explicitly undefined sample, in both evaluators', () => {
    for (const api of [scriptLtl, { always, evaluateLtlProperties }]) {
      const present = api.always<number | undefined>(
        'present',
        (n) => n !== undefined,
        () => 'missing sample',
      )
      expect(api.evaluateLtlProperties([1, undefined], [present])).toMatchObject([
        { ok: false, atStep: 1, reason: 'missing sample', triggers: 2 },
      ])
    }
  })

  it('parses declared invariants and rejects malformed shapes', () => {
    expect(parseStackSpec(GUARDED_STACK).ok).toBe(true)
    expect(stackSpecSchema['~standard'].validate(GUARDED_STACK).issues).toBeUndefined()
    const bad = parseStackSpec({
      ...APPROVAL_STACK,
      invariants: {
        b: { kind: 'sometimes', trigger: { card: 'post' } },
        c: { kind: 'always', holds: { card: 'post', mutation: 'post' } },
        d: { kind: 'precedes', before: { card: 'post' } },
      },
    })
    expect(bad.ok).toBe(false)
    const errors = bad.ok ? '' : bad.errors.join('\n')
    expect(errors).toMatch(/invariants\.b/)
    expect(errors).toMatch(/invariants\.c\.holds/)
    expect(errors).toMatch(/invariants\.d\.after/)
  })

  it('fails closed when an invariant names a write that no case can send', async () => {
    const dangling: StackSpec = {
      ...APPROVAL_STACK,
      invariants: {
        'typo-guard': { kind: 'precedes', before: { card: 'review' }, after: { mutation: 'psot' } },
      },
    }
    const report = await runStackTestSuite({
      spec: dangling,
      suite: generateBaselineStackSuite(dangling),
      createJournalStore: faultyStores(),
    })
    expect(report.cases.every((c) => c.ok)).toBe(true)
    expect(report.invariants).toEqual([
      {
        id: 'typo-guard',
        ok: false,
        triggers: 0,
        reason: 'Vacuous property: antecedent never triggered in any case.',
      },
    ])
    expect(report.ok).toBe(false)
  })

  it('passes traces that satisfy "approval precedes post" and fails a violating trace at the offending step', async () => {
    const report = await runStackTestSuite({
      spec: GUARDED_STACK,
      suite: suiteOf(GUARDED_STACK, [APPROVE_THEN_POST, POST_WITHOUT_APPROVAL]),
      createJournalStore: faultyStores(),
    })
    const [valid, violating] = report.cases
    expect(valid?.ok).toBe(true)
    expect(valid?.invariants).toMatchObject([
      { name: 'approval-before-post', ok: true, triggers: 1 },
    ])
    expect(violating?.ok).toBe(false)
    const postIndex = violating?.trace.findIndex((t) => t.mutation === 'post')
    expect(postIndex).toBe(2)
    expect(violating?.diagnostics).toEqual([
      'Invariant "approval-before-post" violated at trace step 2: Expected the state condition holds before write "post" is sent.',
    ])
    expect(report.invariants).toEqual([
      {
        id: 'approval-before-post',
        ok: false,
        triggers: 2,
        reason:
          'Case "post-without-approval" violated it at trace step 2: Expected the state condition holds before write "post" is sent.',
      },
    ])
    expect(report.ok).toBe(false)
  })

  it('catches the unguarded post path in the generated baseline', async () => {
    const report = await runStackTestSuite({
      spec: GUARDED_STACK,
      suite: generateBaselineStackSuite(GUARDED_STACK),
      createJournalStore: faultyStores(),
    })
    expect(report.cases.filter((c) => !c.ok).map((c) => c.id)).toEqual([
      'mutation:post:success',
      'mutation:post:failure',
      'mutation:post:unknown',
      'mutation:post:timeout',
    ])
  })

  it('fails closed when an invariant never triggers in any case', async () => {
    const report = await runStackTestSuite({
      spec: GUARDED_STACK,
      suite: suiteOf(GUARDED_STACK, [generateBaselineStackSuite(GUARDED_STACK).cases[0]!]),
      createJournalStore: faultyStores(),
    })
    expect(report.cases.every((c) => c.ok)).toBe(true)
    expect(report.invariants).toEqual([
      {
        id: 'approval-before-post',
        ok: false,
        triggers: 0,
        reason: 'Vacuous property: antecedent never triggered in any case.',
      },
    ])
    expect(report.ok).toBe(false)
  })

  it('matches scripts/ltl.ts verdicts for always, alwaysNext, and alwaysImpliesEventually', () => {
    const traces: number[][] = [[], [1, 2, 3], [1, 5, 2], [4, 4], [2, 1, 3, 2]]
    const pairs = [
      [
        always<number>(
          'pos',
          (n) => n > 0,
          (n) => `bad ${n}`,
        ),
        scriptLtl.always<number>(
          'pos',
          (n) => n > 0,
          (n) => `bad ${n}`,
        ),
      ],
      [
        always<number>(
          'small-when-odd',
          (n) => n < 4,
          (n) => `big ${n}`,
          { trigger: (n) => n % 2 === 1 },
        ),
        scriptLtl.always<number>(
          'small-when-odd',
          (n) => n < 4,
          (n) => `big ${n}`,
          { trigger: (n) => n % 2 === 1 },
        ),
      ],
      [
        alwaysNext<number>(
          'up',
          (n) => n === 1,
          (n) => n > 1,
          () => 'no rise',
        ),
        scriptLtl.alwaysNext<number>(
          'up',
          (n) => n === 1,
          (n) => n > 1,
          () => 'no rise',
        ),
      ],
      [
        alwaysImpliesEventually<number>(
          'reach-3',
          (n) => n === 1,
          (n) => n === 3,
          () => 'never 3',
          1,
        ),
        scriptLtl.alwaysImpliesEventually<number>(
          'reach-3',
          (n) => n === 1,
          (n) => n === 3,
          () => 'never 3',
          1,
        ),
      ],
    ] as const
    for (const trace of traces) {
      for (const [shared, script] of pairs) {
        expect(evaluateLtlProperties(trace, [shared])).toEqual(
          scriptLtl.evaluateLtlProperties(trace, [script]),
        )
      }
    }
    const order = precedes<string>(
      'a-before-b',
      (s) => s === 'a',
      (s) => s === 'b',
      (s) => `early ${s}`,
    )
    expect(order.check(['a', 'b', 'b'])).toEqual({ ok: true, triggers: 2 })
    expect(order.check(['c', 'b', 'a'])).toEqual({
      ok: false,
      atStep: 1,
      reason: 'early b',
      state: 'b',
      triggers: 1,
    })
    expect(order.check(['a', 'c'])).toMatchObject({
      ok: false,
      triggers: 0,
      reason: 'Vacuous property: antecedent never triggered.',
    })
  })

  it('compiles alwaysNext and eventually invariants over card and write events', () => {
    const spec: StackSpec = {
      ...APPROVAL_STACK,
      invariants: {
        'approve-lands-on-post': {
          kind: 'alwaysNext',
          trigger: { mutation: 'approve' },
          next: { card: 'post' },
        },
        'approve-eventually-posts': {
          kind: 'eventually',
          trigger: { mutation: 'approve' },
          goal: { mutation: 'post' },
          withinSteps: 2,
        },
        'never-review-after-approval': {
          kind: 'always',
          trigger: { when: { op: 'eq', left: { $state: 'approved' }, right: true } },
          holds: { card: 'post' },
        },
      },
    }
    const step = (cardId: string, approved: boolean, mutation?: string): StackTraceStep => ({
      operatorStep: 0,
      cardId,
      state: { approved },
      mutation,
    })
    const good = [
      step('review', false),
      step('review', false, 'approve'),
      step('post', true),
      step('post', true, 'post'),
    ]
    expect(evaluateStackInvariants(spec, good).map((v) => [v.name, v.ok])).toEqual([
      ['approve-lands-on-post', true],
      ['approve-eventually-posts', true],
      ['never-review-after-approval', true],
    ])
    const bad = [
      step('review', false),
      step('review', false, 'approve'),
      step('review', true),
      step('review', true),
    ]
    expect(evaluateStackInvariants(spec, bad)).toMatchObject([
      {
        name: 'approve-lands-on-post',
        ok: false,
        atStep: 2,
        reason: 'Expected card "post" is active right after write "approve" is sent.',
      },
      {
        name: 'approve-eventually-posts',
        ok: false,
        atStep: 1,
        reason: 'Expected write "post" is sent after write "approve" is sent.',
      },
      {
        name: 'never-review-after-approval',
        ok: false,
        atStep: 2,
        reason: 'Expected card "post" is active at every step.',
      },
    ])
  })
})

describe('R13.B6 runtime invariant monitor reporting', () => {
  it('exposes PII-free verdict counts in fleet telemetry and a redacted report in the support bundle', () => {
    const secret = 'tok_live_9f82b1c4e7a03d55'
    const monitor = createStackInvariantMonitor(GUARDED_STACK)
    expect(monitor.verdicts()).toMatchObject([
      { name: 'approval-before-post', ok: false, triggers: 0 },
    ])
    monitor.observe({
      operatorStep: 0,
      cardId: 'review',
      state: { approved: false, token: secret },
    })
    const verdicts = monitor.observe({
      operatorStep: 1,
      cardId: 'post',
      state: { approved: false, token: secret, note: `Bearer ${secret}` },
      mutation: 'post',
    })
    expect(verdicts).toMatchObject([
      { name: 'approval-before-post', ok: false, atStep: 1, triggers: 1 },
    ])

    const telemetry = createFleetTelemetryCollector()
    telemetry.recordInvariants(createStackInvariantMonitor(GUARDED_STACK).verdicts())
    telemetry.recordInvariants(verdicts)
    const summary = telemetry.summarize()
    expect(summary.invariants).toEqual([
      { id: 'approval-before-post', checks: 2, violations: 1, vacuous: 1, lastViolationStep: 1 },
    ])
    expect(JSON.stringify(summary)).not.toContain(secret)
    telemetry.clear()
    expect(telemetry.summarize().invariants).toEqual([])

    const bundle = buildSupportBundle({
      spec: GUARDED_STACK,
      user: { userId: 'OP1', environment: 'JPD920' },
      activeCardId: 'post',
      activity: [],
      timestamp: '2026-12-29T00:00:00.000Z',
      invariants: verdicts,
    })
    expect(bundle).toContain('## Invariant Monitor (1)')
    expect(bundle).toContain(
      '- **VIOLATED** `approval-before-post` at step 1 (1 trigger(s)) — Expected the state condition holds before write "post" is sent.',
    )
    expect(bundle).toContain('"approved":false')
    expect(bundle).not.toContain(secret)
    expect(
      buildSupportBundle({
        spec: GUARDED_STACK,
        user: { userId: 'OP1' },
        activeCardId: 'post',
        activity: [],
      }),
    ).not.toContain('Invariant Monitor')
  })
})
