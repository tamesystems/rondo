import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { classifyJdeOutcome, type JdeOutcomeStatus } from '@tamesystems/rondo-stacks/core'

import { walkOrchestrationSteps, type OrchestrationDocument } from './graph-ir.ts'
import { buildSampleContractPayload, validateAndSimulateContract } from './impact.ts'

// Declarative Orchestration Contract Test Suites, Assertion Runner & Sanitized Golden Fixture
// Capture (Phase O-4). Lets BAs and engineers verify every branch locally or against AIS and
// export sanitized golden fixtures with zero credentials or hostnames.

export type OrchestrationAssertion =
  | { readonly kind: 'contractValid'; readonly expected: boolean }
  | { readonly kind: 'traceIncludesStep'; readonly stepId: string }
  | { readonly kind: 'traceExcludesStep'; readonly stepId: string }
  | { readonly kind: 'outcomeStatus'; readonly expected: JdeOutcomeStatus }
  | { readonly kind: 'outputFieldPresent'; readonly field: string }

export interface OrchestrationTestCase {
  readonly id: string
  readonly name: string
  readonly description?: string | undefined
  readonly payload: Readonly<Record<string, unknown>>
  readonly ruleOverrides: Readonly<Record<string, boolean>>
  readonly assertions: readonly OrchestrationAssertion[]
}

export interface AssertionOutcome {
  readonly assertion: OrchestrationAssertion
  readonly passed: boolean
  readonly message: string
}

export interface TestCaseRunResult {
  readonly caseId: string
  readonly caseName: string
  readonly mode: 'dry-run' | 'live'
  readonly passed: boolean
  readonly durationMs: number
  readonly assertions: readonly AssertionOutcome[]
  readonly liveOutcomeStatus?: JdeOutcomeStatus | undefined
  readonly rawResponse?: unknown
}

/** Auto-generates starter contract test cases from an OrchestrationDocument's schema & Rules. */
export function generateDefaultTestSuite(
  doc: OrchestrationDocument,
): readonly OrchestrationTestCase[] {
  const sample = buildSampleContractPayload(doc)
  const rules: {
    readonly id: string
    readonly name: string
    readonly firstTrue?: string | undefined
    readonly firstFalse?: string | undefined
  }[] = []
  walkOrchestrationSteps(doc.steps, (step) => {
    if (step.type === 'Rule') {
      rules.push({
        id: step.id,
        name: step.name,
        firstTrue: step.trueActions[0]?.id,
        firstFalse: step.falseActions[0]?.id,
      })
    }
  })

  const cases: OrchestrationTestCase[] = []
  const allTrueOverrides: Record<string, boolean> = {}
  for (const r of rules) {
    allTrueOverrides[r.id] = true
  }
  const happyAssertions: OrchestrationAssertion[] = [{ kind: 'contractValid', expected: true }]
  if (rules[0]?.firstTrue) {
    happyAssertions.push({ kind: 'traceIncludesStep', stepId: rules[0].firstTrue })
  }
  cases.push({
    id: 'case_happy_path',
    name: 'Happy Path (Valid Inputs)',
    description: 'Validates default contract payload and primary branch execution.',
    payload: sample,
    ruleOverrides: allTrueOverrides,
    assertions: happyAssertions,
  })

  if (rules[0] !== undefined) {
    const firstRule = rules[0]
    const falseAssertions: OrchestrationAssertion[] = [{ kind: 'contractValid', expected: true }]
    if (firstRule.firstFalse) {
      falseAssertions.push({ kind: 'traceIncludesStep', stepId: firstRule.firstFalse })
    }
    if (firstRule.firstTrue) {
      falseAssertions.push({ kind: 'traceExcludesStep', stepId: firstRule.firstTrue })
    }
    cases.push({
      id: 'case_false_branch',
      name: `Fallback Path (${firstRule.name} = FALSE)`,
      description: 'Verifies alternate branch handling when primary business rule fails.',
      payload: sample,
      ruleOverrides: { [firstRule.id]: false },
      assertions: falseAssertions,
    })
  }

  const requiredInput = doc.inputs.find((i) => i.required === true)
  if (requiredInput) {
    const missingPayload: Record<string, unknown> = { ...sample, [requiredInput.name]: '' }
    cases.push({
      id: 'case_missing_required',
      name: `Reject Missing Required (${requiredInput.name})`,
      description: 'Ensures contract validator flags omitted required inputs before AIS dispatch.',
      payload: missingPayload,
      ruleOverrides: allTrueOverrides,
      assertions: [{ kind: 'contractValid', expected: false }],
    })
  }
  return cases
}

function evaluateDryRunAssertion(
  assertion: OrchestrationAssertion,
  valid: boolean,
  tracedStepIds: ReadonlySet<string>,
): AssertionOutcome {
  switch (assertion.kind) {
    case 'contractValid': {
      const passed = valid === assertion.expected
      return {
        assertion,
        passed,
        message: passed
          ? `Contract valid=${String(valid)} matched expected.`
          : `Expected contract valid=${String(assertion.expected)}, got ${String(valid)}.`,
      }
    }
    case 'traceIncludesStep': {
      const passed = tracedStepIds.has(assertion.stepId)
      return {
        assertion,
        passed,
        message: passed
          ? `Trace executed step "${assertion.stepId}".`
          : `Expected trace to execute step "${assertion.stepId}".`,
      }
    }
    case 'traceExcludesStep': {
      const passed = !tracedStepIds.has(assertion.stepId)
      return {
        assertion,
        passed,
        message: passed
          ? `Trace skipped step "${assertion.stepId}" as expected.`
          : `Step "${assertion.stepId}" unexpectedly executed in trace.`,
      }
    }
    case 'outcomeStatus':
    case 'outputFieldPresent':
      return {
        assertion,
        passed: true,
        message: 'Live-only assertion skipped in local dry-run mode.',
      }
  }
}

/** Runs an entire suite of OrchestrationTestCases locally via contract validation & dry-run trace. */
export function runTestSuiteDryRun(
  doc: OrchestrationDocument,
  cases: readonly OrchestrationTestCase[],
): readonly TestCaseRunResult[] {
  return cases.map((testCase) => {
    const start = Date.now()
    const dry = validateAndSimulateContract(doc, testCase.payload, testCase.ruleOverrides)
    const tracedIds = new Set(dry.trace.map((t) => t.stepId))
    const assertions = testCase.assertions.map((a) =>
      evaluateDryRunAssertion(a, dry.valid, tracedIds),
    )
    return {
      caseId: testCase.id,
      caseName: testCase.name,
      mode: 'dry-run',
      passed: assertions.every((a) => a.passed),
      durationMs: Date.now() - start,
      assertions,
    }
  })
}

function evaluateLiveAssertion(
  assertion: OrchestrationAssertion,
  status: JdeOutcomeStatus,
  response: unknown,
): AssertionOutcome {
  if (assertion.kind === 'outcomeStatus') {
    const passed = status === assertion.expected
    return {
      assertion,
      passed,
      message: passed
        ? `AIS outcome "${status}" matched expected.`
        : `Expected AIS outcome "${assertion.expected}", got "${status}".`,
    }
  }
  if (assertion.kind === 'outputFieldPresent') {
    const rec =
      response !== null && typeof response === 'object' && !Array.isArray(response)
        ? (response as Record<string, unknown>)
        : {}
    const passed = Object.hasOwn(rec, assertion.field)
    return {
      assertion,
      passed,
      message: passed
        ? `Response contains field "${assertion.field}".`
        : `Expected response field "${assertion.field}" was absent.`,
    }
  }
  return {
    assertion,
    passed: true,
    message: 'Dry-run assertion skipped in live mode.',
  }
}

/** Runs test cases against a live EnterpriseOne AIS client, classifying outcomes strictly. */
export async function runTestSuiteLive(
  doc: OrchestrationDocument,
  cases: readonly OrchestrationTestCase[],
  enterpriseOne: EnterpriseOne,
): Promise<readonly TestCaseRunResult[]> {
  const results: TestCaseRunResult[] = []
  for (const testCase of cases) {
    const start = Date.now()
    try {
      const response = await enterpriseOne.client.invoke(doc.name, testCase.payload)
      const outcome = classifyJdeOutcome(response)
      const explicitLive = testCase.assertions.filter(
        (a) => a.kind === 'outcomeStatus' || a.kind === 'outputFieldPresent',
      )
      const assertions = testCase.assertions.map((a) =>
        evaluateLiveAssertion(a, outcome.status, response),
      )
      if (explicitLive.length === 0) {
        const expectedStatus: JdeOutcomeStatus = testCase.id.includes('missing')
          ? 'failure'
          : 'success'
        assertions.push({
          assertion: { kind: 'outcomeStatus', expected: expectedStatus },
          passed: outcome.status === expectedStatus,
          message:
            outcome.status === expectedStatus
              ? `Live AIS outcome "${outcome.status}" matched expected.`
              : `Live AIS returned "${outcome.status}" (expected "${expectedStatus}"): ${outcome.message}`,
        })
      }
      results.push({
        caseId: testCase.id,
        caseName: testCase.name,
        mode: 'live',
        passed: assertions.every((a) => a.passed),
        durationMs: Date.now() - start,
        assertions,
        liveOutcomeStatus: outcome.status,
        rawResponse: response,
      })
    } catch (caught: unknown) {
      results.push({
        caseId: testCase.id,
        caseName: testCase.name,
        mode: 'live',
        passed: false,
        durationMs: Date.now() - start,
        liveOutcomeStatus: 'unknown',
        assertions: [
          {
            assertion: { kind: 'outcomeStatus', expected: 'success' },
            passed: false,
            message: caught instanceof Error ? caught.message : String(caught),
          },
        ],
      })
    }
  }
  return results
}

const SECRET_KEY_RE = /(?:token|password|secret|cookie|authorization|jasserver|hostname|host)/i

function sanitizeUnknown(value: unknown, depth = 0): unknown {
  if (depth > 10 || value === null || value === undefined) {
    return value
  }
  if (typeof value === 'string') {
    return value
      .replaceAll(/https?:\/\/[^/\s"'?]+/gi, 'https://redacted.invalid')
      .replaceAll(/([?&](?:token|deviceName)=)[^&\s]+/gi, '$1[REDACTED]')
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeUnknown(item, depth + 1))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY_RE.test(k) ? '[REDACTED]' : sanitizeUnknown(v, depth + 1)
    }
    return out
  }
  return value
}

export interface SanitizedGoldenFixture {
  readonly schemaVersion: 1
  readonly capturedAt: string
  readonly environment: string
  readonly orchestration: string
  readonly omwObjectName: string
  readonly expectedStatus: JdeOutcomeStatus
  readonly request: Readonly<Record<string, unknown>>
  readonly response: unknown
}

/** Builds a sanitized, drift-test-ready golden fixture stripping tokens, cookies, and hostnames. */
export function buildSanitizedGoldenFixture(options: {
  readonly doc: OrchestrationDocument
  readonly environment: string
  readonly payload: Readonly<Record<string, unknown>>
  readonly rawResponse: unknown
}): SanitizedGoldenFixture {
  const outcome = classifyJdeOutcome(options.rawResponse)
  return {
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    environment: options.environment,
    orchestration: options.doc.name,
    omwObjectName: options.doc.omwObjectName,
    expectedStatus: outcome.status,
    request: sanitizeUnknown(options.payload) as Record<string, unknown>,
    response: sanitizeUnknown(options.rawResponse),
  }
}
