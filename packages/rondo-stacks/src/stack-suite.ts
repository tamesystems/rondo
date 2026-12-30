import type { JournalStore } from '@tamesystems/durable-effects'
import { assertNever, OutcomeUnknownError } from '@tamesystems/rondo-host'

import {
  evaluateStackInvariants,
  type StackInvariantVerdict,
  type StackTraceStep,
} from './stack-invariants.ts'
import {
  STACK_TEST_OUTCOMES,
  type StackTestCase,
  type StackTestExpectation,
  type StackTestOutcome,
  type StackTestStep,
  type StackTestSuite,
} from './stack-suite-spec.ts'
import type { StackRuntimeEnv } from './bulk-recovery.ts'
import type { JdeOutcomeStatus } from './classify.ts'
import { markOfflineMockEnterpriseOne } from './effect-realm.ts'
import { evaluatePredicate, readPath } from './eval.ts'
import type { ActionButtonSpec, MutationBinding, StackSpec } from './spec.ts'
import { walkStackSpec } from './stack-ir.ts'
import { StackSession } from './stack-session.ts'

export {
  generateBaselineStackSuite,
  parseStackTestSuite,
  STACK_TEST_OUTCOMES,
  type ParseStackTestSuiteResult,
  type StackTestCase,
  type StackTestExpectation,
  type StackTestFixture,
  type StackTestOutcome,
  type StackTestStep,
  type StackTestSuite,
} from './stack-suite-spec.ts'

// R13.B5 author test suite runner: executes scripted operator steps headlessly in `StackSession`
// (simulation realm) over an injected journal store with a seeded clock.

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function successReply(binding: MutationBinding): Record<string, unknown> {
  const evidence = binding.confirmationEvidence
  return {
    jde__status: 'SUCCESS',
    jde__simpleMessage: 'Simulated success',
    ...Object.fromEntries((evidence?.requiredKeys ?? []).map((k) => [k, 'Simulated'])),
    ...evidence?.expectFields,
    ...(evidence?.minAffectedRows === undefined
      ? {}
      : { [evidence.affectedRowsPath ?? 'affectedRows']: evidence.minAffectedRows }),
  }
}

function scriptedReply(binding: MutationBinding, outcome: StackTestOutcome): unknown {
  switch (outcome) {
    case 'success':
      return successReply(binding)
    case 'failure':
      return { jde__status: 'ERROR', message: 'Simulated JD Edwards validation error' }
    case 'unknown':
      return { status: 'WARNING', message: 'Simulated unconfirmed JD Edwards warning' }
    case 'timeout':
      throw new OutcomeUnknownError('Simulated AIS timeout')
    default:
      return assertNever(outcome)
  }
}

export interface StackTestCaseResult {
  readonly id: string
  readonly ok: boolean
  readonly diagnostics: readonly string[]
  readonly trace: readonly StackTraceStep[]
  readonly invariants: readonly StackInvariantVerdict[]
}

export interface StackTestCoverage {
  readonly cardsVisited: readonly string[]
  readonly cardsMissed: readonly string[]
  readonly mutationOutcomesCovered: readonly string[]
  readonly mutationOutcomesMissed: readonly string[]
}

export interface StackSuiteInvariantSummary {
  readonly id: string
  readonly ok: boolean
  readonly triggers: number
  readonly reason?: string | undefined
}

export interface StackTestSuiteReport {
  readonly ok: boolean
  readonly seed: number
  readonly cases: readonly StackTestCaseResult[]
  readonly coverage: StackTestCoverage
  readonly invariants: readonly StackSuiteInvariantSummary[]
}

export interface RunStackTestSuiteOptions {
  readonly spec: StackSpec
  readonly suite: StackTestSuite
  /** Fresh journal per case, e.g. `createFaultyJournalStore(createMemoryJournalStore(...), faults)`. */
  readonly createJournalStore: (caseId: string) => JournalStore
}

const SETTLE_ROUNDS = 200

async function settle(session: StackSession): Promise<boolean> {
  let idle = 0
  for (let i = 0; i < SETTLE_ROUNDS && idle < 3; i += 1) {
    await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0))
    idle = session.snapshot.busy ? 0 : idle + 1
  }
  return idle >= 3
}

function findButton(
  spec: StackSpec,
  cardId: string,
  buttonId: string,
): ActionButtonSpec | undefined {
  let found: ActionButtonSpec | undefined
  walkStackSpec(spec, {
    onButton: (button, ctx) => {
      found = found ?? (ctx.card.id === cardId && button.id === buttonId ? button : undefined)
    },
  })
  return found
}

interface CaseRun {
  readonly session: StackSession
  readonly trace: StackTraceStep[]
  readonly diagnostics: string[]
  readonly mutations: string[]
  readonly delivered: Set<string>
}

async function runStep(
  spec: StackSpec,
  run: CaseRun,
  step: StackTestStep,
  index: number,
): Promise<void> {
  const { session } = run
  const where = `Step ${index + 1} (${step.kind})`
  switch (step.kind) {
    case 'navigate':
      await session.runActions([{ type: 'navigate', cardId: step.cardId }])
      return
    case 'setState':
      session.setState(step.key, step.value)
      return
    case 'run':
      await session.runActions(step.actions)
      return
    case 'confirm': {
      const pending = session.snapshot.pendingConfirm
      if (pending === undefined) {
        run.diagnostics.push(`${where}: no confirmation was pending.`)
        return
      }
      pending.onConfirm()
      return
    }
    case 'press': {
      const button = findButton(spec, session.snapshot.currentCardId, step.buttonId)
      if (
        button === undefined ||
        (button.visible !== undefined && !evaluatePredicate(button.visible, session.context()))
      ) {
        run.diagnostics.push(
          `${where}: button "${step.buttonId}" is not shown on card "${session.snapshot.currentCardId}".`,
        )
      } else if (
        button.disabled !== undefined &&
        evaluatePredicate(button.disabled, session.context())
      ) {
        run.diagnostics.push(`${where}: button "${step.buttonId}" is disabled.`)
      } else {
        await session.runActions(button.actions)
      }
      return
    }
    default:
      assertNever(step)
  }
}

function lastMutationStatus(run: CaseRun, binding: MutationBinding): JdeOutcomeStatus | undefined {
  const entry = run.session.snapshot.activity.find(
    (a) => a.mode === 'mutation' && a.orchestration === binding.name,
  )
  return entry?.status
}

function checkWrites(spec: StackSpec, run: CaseRun, expected: StackTestExpectation): void {
  for (const key of run.mutations.filter((k) => !expected.mutations.includes(k))) {
    run.diagnostics.push(`Unguarded write "${key}" was sent but the case does not expect it.`)
  }
  if (JSON.stringify(run.mutations) !== JSON.stringify(expected.mutations)) {
    run.diagnostics.push(
      `Expected writes ${JSON.stringify(expected.mutations)} but the case sent ${JSON.stringify(run.mutations)}.`,
    )
  }
  for (const [key, status] of Object.entries(expected.mutationStatus ?? {})) {
    const binding = spec.orchestrations[key]
    const actual = binding?.mode === 'mutation' ? lastMutationStatus(run, binding) : undefined
    if (actual !== status) {
      const observed = actual === undefined ? 'never settled' : `settled as ${actual}`
      run.diagnostics.push(`Expected write "${key}" to settle as ${status} but it ${observed}.`)
    }
  }
}

function checkExpectations(spec: StackSpec, run: CaseRun, expected: StackTestExpectation): void {
  const snap = run.session.snapshot
  if (expected.activeCard !== undefined && snap.currentCardId !== expected.activeCard) {
    run.diagnostics.push(
      `Expected active card "${expected.activeCard}" but it was "${snap.currentCardId}".`,
    )
  }
  for (const [path, value] of Object.entries(expected.state ?? {})) {
    const actual = JSON.stringify(readPath(snap.state, path)) ?? 'undefined'
    if (actual !== JSON.stringify(value)) {
      run.diagnostics.push(
        `Expected state "${path}" to be ${JSON.stringify(value)} but it was ${actual}.`,
      )
    }
  }
  checkWrites(spec, run, expected)
}

async function runCase(
  options: RunStackTestSuiteOptions,
  testCase: StackTestCase,
  index: number,
  rng: () => number,
): Promise<CaseRun> {
  const { spec, suite } = options
  const keyByName = new Map(Object.entries(spec.orchestrations).map(([key, b]) => [b.name, key]))
  let clock = 1_700_000_000_000
  let operatorStep = 0
  const env: StackRuntimeEnv = {
    ownerId: `suite-${suite.seed}-${index}`,
    effectMode: 'simulation',
    now: () => (clock += 1 + Math.floor(rng() * 50)),
    locks: () => undefined,
    storage: () => undefined,
    journalStore: options.createJournalStore(testCase.id),
    mutationDurability: 'strict',
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
  const session = new StackSession(() => undefined, env)
  const run: CaseRun = { session, trace: [], diagnostics: [], mutations: [], delivered: new Set() }
  const record = (mutation?: string) =>
    run.trace.push({
      operatorStep,
      cardId: session.snapshot.currentCardId,
      state: session.snapshot.state,
      mutation,
    })
  const invoke = async (name: string): Promise<unknown> => {
    const key = keyByName.get(name) ?? name
    const binding = spec.orchestrations[key]
    if (binding?.mode !== 'mutation') {
      return testCase.fixture.queryReplies?.[key] ?? { jde__status: 'SUCCESS' }
    }
    run.mutations.push(key)
    record(key)
    const outcome = testCase.fixture.replies?.[key]
    if (outcome === undefined) {
      run.diagnostics.push(`Write "${key}" has no scripted reply in the fixture.`)
      throw new OutcomeUnknownError('No scripted reply')
    }
    run.delivered.add(`${key}:${outcome}`)
    return scriptedReply(binding, outcome)
  }
  const host = markOfflineMockEnterpriseOne({ user: { userId: 'SUITE' }, client: { invoke } })
  session.sync({ ...spec, initialState: { ...spec.initialState, ...testCase.fixture.state } }, host)
  session.startCurrentCard()
  const settleOrReport = async (label: string) => {
    if (!(await settle(session))) {
      run.diagnostics.push(`${label}: the session did not settle.`)
    }
    record()
  }
  await settleOrReport('Start')
  for (const [i, step] of testCase.steps.entries()) {
    operatorStep = i + 1
    await runStep(spec, run, step, i)
    await settleOrReport(`Step ${i + 1} (${step.kind})`)
  }
  checkExpectations(spec, run, testCase.expect)
  session.dispose()
  return run
}

function summarizeInvariants(
  spec: StackSpec,
  results: readonly StackTestCaseResult[],
): StackSuiteInvariantSummary[] {
  return Object.keys(spec.invariants ?? {}).map((id) => {
    const verdicts = results.flatMap((r) =>
      r.invariants.filter((v) => v.name === id).map((v) => ({ caseId: r.id, v })),
    )
    const triggers = verdicts.reduce((sum, { v }) => sum + (v.triggers ?? 0), 0)
    const violation = verdicts.find(({ v }) => !v.ok && (v.triggers ?? 0) > 0)
    if (violation !== undefined) {
      return {
        id,
        ok: false,
        triggers,
        reason: `Case "${violation.caseId}" violated it at trace step ${violation.v.atStep}: ${violation.v.reason}`,
      }
    }
    return triggers > 0
      ? { id, ok: true, triggers }
      : {
          id,
          ok: false,
          triggers,
          reason: 'Vacuous property: antecedent never triggered in any case.',
        }
  })
}

function summarizeCoverage(spec: StackSpec, runs: readonly CaseRun[]): StackTestCoverage {
  const visited = new Set(runs.flatMap((r) => r.trace.map((t) => t.cardId)))
  const covered = new Set(runs.flatMap((r) => [...r.delivered]))
  const allOutcomes = Object.entries(spec.orchestrations).flatMap(([key, b]) =>
    b.mode === 'mutation' ? STACK_TEST_OUTCOMES.map((o) => `${key}:${o}`) : [],
  )
  return {
    cardsVisited: spec.cards.map((c) => c.id).filter((id) => visited.has(id)),
    cardsMissed: spec.cards.map((c) => c.id).filter((id) => !visited.has(id)),
    mutationOutcomesCovered: allOutcomes.filter((k) => covered.has(k)),
    mutationOutcomesMissed: allOutcomes.filter((k) => !covered.has(k)),
  }
}

/** Runs every case headlessly in a fresh simulation-realm `StackSession` and checks declared invariants. */
export async function runStackTestSuite(
  options: RunStackTestSuiteOptions,
): Promise<StackTestSuiteReport> {
  const { spec, suite } = options
  const rng = createSeededRng(suite.seed)
  const runs: CaseRun[] = []
  const cases: StackTestCaseResult[] = []
  for (const [index, testCase] of suite.cases.entries()) {
    const run = await runCase(options, testCase, index, rng)
    const invariants = evaluateStackInvariants(spec, run.trace)
    for (const v of invariants.filter((iv) => !iv.ok && (iv.triggers ?? 0) > 0)) {
      run.diagnostics.push(`Invariant "${v.name}" violated at trace step ${v.atStep}: ${v.reason}`)
    }
    runs.push(run)
    cases.push({
      id: testCase.id,
      ok: run.diagnostics.length === 0,
      diagnostics: run.diagnostics,
      trace: run.trace,
      invariants,
    })
  }
  const invariants = summarizeInvariants(spec, cases)
  return {
    ok: cases.every((c) => c.ok) && invariants.every((i) => i.ok),
    seed: suite.seed,
    cases,
    coverage: summarizeCoverage(spec, runs),
    invariants,
  }
}
