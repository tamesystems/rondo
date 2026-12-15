import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { classifyJdeOutcome, type JdeOutcomeStatus } from '@tamesystems/rondo-stacks/core'

import {
  classifyExecutionRisk,
  type ExecutionRiskAssessment,
  type ResolvedComponentLookup,
} from './explorer.ts'
import { walkOrchestrationSteps, type OrchestrationDocument } from './graph-ir.ts'
import { buildSampleContractPayload, validateAndSimulateContract } from './impact.ts'

// Declarative Orchestration Contract Test Suites, Unified Execution Safety Preflight,
// Assertion Runner & Sanitized Golden Fixture Capture.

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
  readonly skipped?: boolean | undefined
  readonly blocked?: boolean | undefined
  readonly haltedAfterPreviousUncertain?: boolean | undefined
  readonly skipReason?: string | undefined
  readonly durationMs: number
  readonly assertions: readonly AssertionOutcome[]
  readonly liveOutcomeStatus?: JdeOutcomeStatus | undefined
  readonly rawResponse?: unknown
}

export interface ExecutionTargetBinding {
  /** Verified deployed OMW object ID (must match the reviewed orchestration). */
  readonly omwObjectName: string
  /** Display name of the orchestration being targeted. */
  readonly orchestrationName: string
  /** Execution AIS client environment (e.g. `JDV920`). */
  readonly environment: string
  /** Studio catalog environment where metadata was read (must match `environment` when set). */
  readonly catalogEnvironment?: string | undefined
  /** Execution client origin (e.g. `https://ais.corp:7077`). */
  readonly hostOrigin?: string | undefined
  /** Studio catalog origin (must match `hostOrigin` when set). */
  readonly catalogHostOrigin?: string | undefined
  /** True when multiple deployed orchestrations share `orchestrationName`. */
  readonly ambiguousName?: boolean | undefined
  /** True when `omwObjectName` was verified against live catalog/discovery metadata. */
  readonly verifiedOmwIdentity?: boolean | undefined
  /** True when the editor holds unsaved local edits relative to the deployed UDO. */
  readonly hasUnsavedDraftEdits?: boolean | undefined
  /** Explicit operator confirmation to invoke the deployed version despite unsaved local edits. */
  readonly confirmedDeployedVersionDespiteDraft?: boolean | undefined
  /** Precomputed fail-closed execution risk assessment. */
  readonly riskAssessment?: ExecutionRiskAssessment | undefined
  /** Explicit operator confirmation for risky, mutating, or unverified live execution. */
  readonly confirmedByOperator?: boolean | undefined
  /** True when metadata is known stale and must be refreshed before execution. */
  readonly metadataStale?: boolean | undefined
}

export type ExecutionPreflightStatus = 'allowed' | 'needs-confirmation' | 'blocked'

export interface ExecutionPreflightDecision {
  readonly status: ExecutionPreflightStatus
  readonly allowed: boolean
  readonly requiresConfirmation: boolean
  readonly reasons: readonly string[]
  readonly warnings: readonly string[]
  readonly riskAssessment: ExecutionRiskAssessment
}

export interface RunTestSuiteLiveOptions {
  readonly liveGuard?: ExecutionTargetBinding | undefined
  readonly resolvedComponents?: ResolvedComponentLookup | undefined
}

export interface TestSuiteRunReport {
  readonly mode: 'dry-run' | 'live'
  readonly blocked: boolean
  readonly blockReason?: string | undefined
  readonly preflight?: ExecutionPreflightDecision | undefined
  readonly haltedOnUncertainOutcome: boolean
  readonly executedCount: number
  readonly skippedCount: number
  readonly passed: boolean
  readonly results: readonly TestCaseRunResult[]
}

export type RunOrchestrationTestSuiteOptions =
  | {
      readonly mode: 'dry-run'
      readonly doc: OrchestrationDocument
      readonly cases: readonly OrchestrationTestCase[]
    }
  | {
      readonly mode: 'live'
      readonly doc: OrchestrationDocument
      readonly cases: readonly OrchestrationTestCase[]
      readonly enterpriseOne: EnterpriseOne
      readonly liveGuard?: ExecutionTargetBinding | undefined
      readonly resolvedComponents?: ResolvedComponentLookup | undefined
    }

function normalizeEnv(value: string): string {
  return value.trim().toUpperCase()
}

function normalizeOrigin(value: string): string {
  return value.trim().toLowerCase().replace(/\/+$/, '')
}

function collectEnvAndHostMismatchBlocks(target: ExecutionTargetBinding, blocks: string[]): void {
  const execEnv = normalizeEnv(target.environment)
  if (execEnv === '') {
    blocks.push('Target EnterpriseOne environment is required before live execution.')
  }
  const catEnv = target.catalogEnvironment ? normalizeEnv(target.catalogEnvironment) : ''
  if (execEnv !== '' && catEnv !== '' && catEnv !== execEnv) {
    blocks.push(
      `Catalog environment (${catEnv}) does not match execution environment (${execEnv}).`,
    )
  }
  const hostOrigin = target.hostOrigin ? normalizeOrigin(target.hostOrigin) : ''
  const catOrigin = target.catalogHostOrigin ? normalizeOrigin(target.catalogHostOrigin) : ''
  if (hostOrigin !== '' && catOrigin !== '' && hostOrigin !== catOrigin) {
    blocks.push(`Catalog host (${catOrigin}) does not match execution host (${hostOrigin}).`)
  }
}

function collectIdentityBlockReasons(
  doc: OrchestrationDocument,
  target: ExecutionTargetBinding,
): string[] {
  const blocks: string[] = []
  const targetOmw = target.omwObjectName.trim()
  const docOmw = doc.omwObjectName.trim()
  if (targetOmw === '' || (docOmw !== '' && targetOmw !== docOmw)) {
    blocks.push(
      `Verified deployed omwObjectName is required and must match "${docOmw || 'selected orchestration'}".`,
    )
  }
  collectEnvAndHostMismatchBlocks(target, blocks)
  if (target.ambiguousName === true && target.verifiedOmwIdentity !== true) {
    blocks.push(
      `Multiple orchestrations share the name "${target.orchestrationName}"; verify an exact deployed OMW object ID before live execution.`,
    )
  }
  if (target.metadataStale === true) {
    blocks.push(
      'Orchestration metadata is stale; refresh from EnterpriseOne before live execution.',
    )
  }
  return blocks
}

/**
 * Unified preflight safety policy for single-run and test-suite live EnterpriseOne execution.
 * Enforces verified deployed identity, host/environment parity, draft-vs-deployed clarity,
 * and fail-closed risk confirmation.
 */
export function evaluateExecutionPreflight(
  doc: OrchestrationDocument,
  target: ExecutionTargetBinding,
): ExecutionPreflightDecision {
  const riskAssessment = target.riskAssessment ?? classifyExecutionRisk(doc)
  const blockReasons = collectIdentityBlockReasons(doc, target)
  const confirmReasons: string[] = []
  const warnings: string[] = []

  if (target.hasUnsavedDraftEdits === true) {
    const draftMsg =
      'Editor has unsaved local edits; live execution invokes the deployed EnterpriseOne definition, not local draft edits.'
    warnings.push(draftMsg)
    if (target.confirmedDeployedVersionDespiteDraft !== true) {
      confirmReasons.push(draftMsg)
    }
  }

  if (riskAssessment.requiresConfirmation && target.confirmedByOperator !== true) {
    confirmReasons.push(
      `Explicit operator confirmation is required before live execution: ${riskAssessment.riskReason}`,
    )
  }

  if (blockReasons.length > 0) {
    return {
      status: 'blocked',
      allowed: false,
      requiresConfirmation: riskAssessment.requiresConfirmation || confirmReasons.length > 0,
      reasons: [...blockReasons, ...confirmReasons],
      warnings,
      riskAssessment,
    }
  }
  if (confirmReasons.length > 0) {
    return {
      status: 'needs-confirmation',
      allowed: false,
      requiresConfirmation: true,
      reasons: confirmReasons,
      warnings,
      riskAssessment,
    }
  }
  return {
    status: 'allowed',
    allowed: true,
    requiresConfirmation: riskAssessment.requiresConfirmation,
    reasons: [],
    warnings,
    riskAssessment,
  }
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

const RULE_OVERRIDE_LIVE_SKIP_MSG =
  'Local rule overrides cannot be applied to live EnterpriseOne execution; run in dry-run simulation instead.'
const DUPLICATE_PAYLOAD_LIVE_SKIP_MSG =
  'Duplicate live payload skipped to avoid repeating the same EnterpriseOne operation.'

function canonicalPayloadKey(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalPayloadKey(item)).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  )
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalPayloadKey(v)}`).join(',')}}`
}

function buildBlockedLiveResults(
  cases: readonly OrchestrationTestCase[],
  reason: string,
): readonly TestCaseRunResult[] {
  if (cases.length === 0) {
    return [
      {
        caseId: '__preflight__',
        caseName: 'Live Execution Preflight',
        mode: 'live',
        passed: false,
        blocked: true,
        skipReason: reason,
        durationMs: 0,
        assertions: [
          {
            assertion: { kind: 'outcomeStatus', expected: 'success' },
            passed: false,
            message: reason,
          },
        ],
      },
    ]
  }
  return cases.map((testCase) => ({
    caseId: testCase.id,
    caseName: testCase.name,
    mode: 'live',
    passed: false,
    blocked: true,
    skipReason: reason,
    durationMs: 0,
    assertions: [
      {
        assertion: { kind: 'outcomeStatus', expected: 'success' },
        passed: false,
        message: reason,
      },
    ],
  }))
}

function buildSkippedLiveCase(
  testCase: OrchestrationTestCase,
  reason: string,
  haltedAfterPreviousUncertain = false,
): TestCaseRunResult {
  return {
    caseId: testCase.id,
    caseName: testCase.name,
    mode: 'live',
    passed: false,
    skipped: true,
    haltedAfterPreviousUncertain,
    skipReason: reason,
    durationMs: 0,
    assertions: [
      {
        assertion: { kind: 'outcomeStatus', expected: 'success' },
        passed: false,
        message: reason,
      },
    ],
  }
}

function buildEffectiveLiveGuard(
  doc: OrchestrationDocument,
  clientEnv: string,
  options?: RunTestSuiteLiveOptions,
): ExecutionTargetBinding {
  const riskAssessment =
    options?.liveGuard?.riskAssessment ??
    classifyExecutionRisk(doc, { resolvedComponents: options?.resolvedComponents })
  if (options?.liveGuard !== undefined) {
    return {
      ...options.liveGuard,
      riskAssessment,
      catalogEnvironment:
        options.liveGuard.catalogEnvironment ?? (clientEnv.trim() !== '' ? clientEnv : undefined),
    }
  }
  return {
    omwObjectName: doc.omwObjectName,
    orchestrationName: doc.name,
    environment: clientEnv,
    riskAssessment,
    confirmedByOperator: false,
  }
}

function evaluateEffectiveLivePreflight(
  doc: OrchestrationDocument,
  enterpriseOne: EnterpriseOne,
  options?: RunTestSuiteLiveOptions,
): ExecutionPreflightDecision {
  const clientEnv = enterpriseOne.user.environment ?? ''
  const guard = buildEffectiveLiveGuard(doc, clientEnv, options)
  const decision = evaluateExecutionPreflight(doc, guard)
  const guardEnv = options?.liveGuard ? normalizeEnv(options.liveGuard.environment) : ''
  const normClientEnv = normalizeEnv(clientEnv)
  if (guardEnv !== '' && normClientEnv !== '' && guardEnv !== normClientEnv) {
    const mismatchMsg = `Guard environment (${guardEnv}) does not match EnterpriseOne client environment (${normClientEnv}).`
    return {
      ...decision,
      status: 'blocked',
      allowed: false,
      reasons: [mismatchMsg, ...decision.reasons],
    }
  }
  return decision
}

async function executeSingleLiveCase(
  doc: OrchestrationDocument,
  testCase: OrchestrationTestCase,
  enterpriseOne: EnterpriseOne,
): Promise<{ readonly result: TestCaseRunResult; readonly uncertainReason?: string | undefined }> {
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
    const result: TestCaseRunResult = {
      caseId: testCase.id,
      caseName: testCase.name,
      mode: 'live',
      passed: outcome.status !== 'unknown' && assertions.every((a) => a.passed),
      durationMs: Date.now() - start,
      assertions,
      liveOutcomeStatus: outcome.status,
      rawResponse: response,
    }
    if (outcome.status === 'unknown') {
      return {
        result,
        uncertainReason: `Live suite halted after uncertain EnterpriseOne outcome on "${testCase.name}": ${outcome.message}`,
      }
    }
    return { result }
  } catch (caught: unknown) {
    const errMsg = caught instanceof Error ? caught.message : String(caught)
    return {
      result: {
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
            message: errMsg,
          },
        ],
      },
      uncertainReason: `Live suite halted after uncertain network/execution error on "${testCase.name}": ${errMsg}`,
    }
  }
}

async function runLiveSuiteGuarded(
  doc: OrchestrationDocument,
  cases: readonly OrchestrationTestCase[],
  enterpriseOne: EnterpriseOne,
  options?: RunTestSuiteLiveOptions,
): Promise<TestSuiteRunReport> {
  const preflight = evaluateEffectiveLivePreflight(doc, enterpriseOne, options)
  if (!preflight.allowed) {
    const blockReason = preflight.reasons.join(' ')
    return {
      mode: 'live',
      blocked: true,
      blockReason,
      preflight,
      haltedOnUncertainOutcome: false,
      executedCount: 0,
      skippedCount: cases.length,
      passed: false,
      results: buildBlockedLiveResults(cases, blockReason),
    }
  }

  const results: TestCaseRunResult[] = []
  const seenPayloads = new Set<string>()
  let haltReason: string | undefined
  let executedCount = 0
  let skippedCount = 0

  for (const testCase of cases) {
    if (haltReason !== undefined) {
      skippedCount += 1
      results.push(buildSkippedLiveCase(testCase, haltReason, true))
      continue
    }
    if (Object.keys(testCase.ruleOverrides).length > 0) {
      skippedCount += 1
      results.push(buildSkippedLiveCase(testCase, RULE_OVERRIDE_LIVE_SKIP_MSG))
      continue
    }
    const payloadKey = canonicalPayloadKey(testCase.payload)
    if (seenPayloads.has(payloadKey)) {
      skippedCount += 1
      results.push(buildSkippedLiveCase(testCase, DUPLICATE_PAYLOAD_LIVE_SKIP_MSG))
      continue
    }
    seenPayloads.add(payloadKey)
    executedCount += 1
    const step = await executeSingleLiveCase(doc, testCase, enterpriseOne)
    results.push(step.result)
    if (step.uncertainReason !== undefined) {
      haltReason = step.uncertainReason
    }
  }

  return {
    mode: 'live',
    blocked: false,
    preflight,
    haltedOnUncertainOutcome: haltReason !== undefined,
    executedCount,
    skippedCount,
    passed: haltReason === undefined && results.length > 0 && results.every((r) => r.passed),
    results,
  }
}

/**
 * Unified orchestration test suite runner supporting both local `'dry-run'` simulation and
 * guarded `'live'` EnterpriseOne execution.
 */
export async function runOrchestrationTestSuite(
  options: RunOrchestrationTestSuiteOptions,
): Promise<TestSuiteRunReport> {
  if (options.mode === 'dry-run') {
    const results = runTestSuiteDryRun(options.doc, options.cases)
    return {
      mode: 'dry-run',
      blocked: false,
      haltedOnUncertainOutcome: false,
      executedCount: results.length,
      skippedCount: 0,
      passed: results.every((r) => r.passed),
      results,
    }
  }
  return runLiveSuiteGuarded(options.doc, options.cases, options.enterpriseOne, {
    liveGuard: options.liveGuard,
    resolvedComponents: options.resolvedComponents,
  })
}

/**
 * Runs test cases against a live EnterpriseOne AIS client under the unified execution preflight
 * policy: blocks unconfirmed risky/unverified targets, rejects local-only `ruleOverrides`,
 * deduplicates identical payloads, and halts immediately after any uncertain outcome.
 */
export async function runTestSuiteLive(
  doc: OrchestrationDocument,
  cases: readonly OrchestrationTestCase[],
  enterpriseOne: EnterpriseOne,
  options?: RunTestSuiteLiveOptions,
): Promise<readonly TestCaseRunResult[]> {
  const report = await runLiveSuiteGuarded(doc, cases, enterpriseOne, options)
  return report.results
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
