import {
  AisAuthError,
  OutcomeUnknownError,
  resolveDiscoveredOrchestration,
  type DiscoveredOrchestration,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'
import {
  classifyBindingOutcome,
  compileOrchestrationWriteIntent,
  createPreparedDispatchUnit,
  dispatchPreparedMutation,
  executeIntent,
  inspectStudioUnresolvedClaim,
  resolveStudioDurableJournalStore,
  toReadOnlyClient,
  type JdeOutcome,
  type JdeOutcomeStatus,
  type JournalStore,
  type StackRuntimeEnv,
} from '@tamesystems/rondo-stacks/core'

import {
  classifyExecutionRisk,
  type DeploymentGraphScope,
  type ExecutionRiskAssessment,
  type ResolvedComponentLookup,
} from './explorer.ts'
import {
  computeSourceFingerprint,
  walkOrchestrationSteps,
  type OrchestrationDocument,
  type OrchestrationStepNode,
} from './graph-ir.ts'
import { buildSampleContractPayload, validateAndSimulateContract } from './impact.ts'
import type { StepKey } from './step-index.ts'
import type { StudioReadSession } from './studio-client.ts'
import { isLiveExecutionAllowedEnvironment, type StudioWritePolicy } from './studio-write-client.ts'

// Declarative Orchestration Contract Test Suites, Unified Execution Safety Preflight,
// Assertion Runner & Sanitized Golden Fixture Capture.

export type OrchestrationAssertion =
  | { readonly kind: 'contractValid'; readonly expected: boolean }
  | { readonly kind: 'traceIncludesStep'; readonly stepId: string }
  | { readonly kind: 'traceExcludesStep'; readonly stepId: string }
  | { readonly kind: 'outcomeStatus'; readonly expected: JdeOutcomeStatus }
  | { readonly kind: 'outputFieldPresent'; readonly field: string }
  | { readonly kind: 'outputFieldEquals'; readonly field: string; readonly expected: unknown }
  | { readonly kind: 'outputSnapshot'; readonly expected: Readonly<Record<string, unknown>> }

export interface OrchestrationTestCase {
  readonly id: string
  readonly name: string
  readonly description?: string | undefined
  readonly payload: Readonly<Record<string, unknown>>
  readonly ruleOverrides: Readonly<Record<string, boolean>>
  readonly assertions: readonly OrchestrationAssertion[]
  /** Optional pinned output fixture evaluated in dry-run & CI contract suite runs. */
  readonly pinnedOutput?: Readonly<Record<string, unknown>> | undefined
}

export interface AssertionOutcome {
  readonly skipped?: boolean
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
  readonly unconfirmedScopeKey?: string | undefined
  readonly haltedAfterPreviousUncertain?: boolean | undefined
  readonly skipReason?: string | undefined
  readonly durationMs: number
  readonly assertions: readonly AssertionOutcome[]
  readonly tracedStepKeys?: readonly StepKey[] | undefined
  readonly liveOutcomeStatus?: JdeOutcomeStatus | undefined
  readonly rawResponse?: unknown
}

export interface ExecutionTargetBinding {
  readonly omwObjectName: string
  readonly orchestrationName: string
  readonly environment: string
  readonly catalogEnvironment: string
  readonly hostOrigin: string
  readonly catalogOrigin: string
  readonly ambiguousName: boolean
  readonly verifiedOmwIdentity: boolean
  readonly metadataStale: boolean
  readonly hasUnsavedDraftEdits: boolean
  readonly confirmedDeployedVersionDespiteDraft: boolean
  readonly confirmedByOperator: boolean
}

export interface LiveExecutionTicket {
  readonly omwObjectName: string
  readonly invokeName: string
  readonly environment: string
  readonly hostOrigin: string
  readonly catalogOrigin: string
  readonly definitionFingerprint: string
  readonly riskHash: string
  readonly payloadHash: string
  readonly nonce: string
  readonly riskAssessment: ExecutionRiskAssessment
  readonly warnings: readonly string[]
}

export interface LiveExecutionPorts {
  readonly enterpriseOne: EnterpriseOne
  readonly discoveredOrchestrations?: readonly DiscoveredOrchestration[] | undefined
}

type Payload = Readonly<Record<string, unknown>>

export type LiveExecutionRequest = {
  readonly policy?: StudioWritePolicy | undefined
  readonly deploymentScope?: DeploymentGraphScope | undefined
  readonly doc: OrchestrationDocument
  readonly target: ExecutionTargetBinding
  readonly resolvedComponents?: ResolvedComponentLookup | undefined
} & ({ readonly payload: Payload } | { readonly cases: readonly OrchestrationTestCase[] })

export type LiveExecutionAdmission =
  | { readonly status: 'blocked'; readonly reasons: readonly string[] }
  | {
      readonly status: 'needs-confirmation'
      readonly decision: ExecutionPreflightDecision
      readonly matches: LiveReviewCheck
    }
  | {
      readonly status: 'admitted'
      readonly ticket: LiveExecutionTicket
      readonly matches: LiveReviewCheck
    }

type LiveReviewCheck = (enterpriseOne: EnterpriseOne, request: LiveExecutionRequest) => boolean

export interface LiveExecutionOptions {
  readonly isTicketStillValid: () => boolean
  readonly journalStore?: JournalStore | undefined
}

export type LiveExecutionResult =
  | {
      readonly status: 'blocked'
      readonly reason: string
      readonly unconfirmedScopeKey?: string | undefined
    }
  | { readonly status: 'sent'; readonly response: unknown; readonly outcome: JdeOutcome }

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
  readonly policy?: StudioWritePolicy | undefined
  readonly ticket?: LiveExecutionTicket | undefined
  readonly isTicketStillValid?: (() => boolean) | undefined
  readonly liveGuard?: ExecutionTargetBinding | undefined
  readonly resolvedComponents?: ResolvedComponentLookup | undefined
  readonly journalStore?: JournalStore | undefined
}

export interface TestSuiteRunReport {
  readonly mode: 'dry-run' | 'live'
  readonly blocked: boolean
  readonly blockReason?: string | undefined
  readonly unconfirmedScopeKey?: string | undefined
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
      readonly stepKeyOf: (step: OrchestrationStepNode) => StepKey | undefined
    }
  | (RunTestSuiteLiveOptions & {
      readonly mode: 'live'
      readonly doc: OrchestrationDocument
      readonly cases: readonly OrchestrationTestCase[]
      readonly enterpriseOne: EnterpriseOne
    })

/** AIS handles prefix their endpoint with "ais:". Relative gateway paths share the page origin. */
export function executionOrigin(endpoint: string | undefined, pageOrigin?: string): string {
  if (!endpoint?.trim()) {
    return ''
  }
  try {
    const url = new URL(
      endpoint.replace(/^ais:/, ''),
      endpoint.startsWith('/') ? pageOrigin : undefined,
    )
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : ''
  } catch {
    return ''
  }
}

function collectEnvAndHostMismatchBlocks(target: ExecutionTargetBinding, blocks: string[]): void {
  if (!target.environment?.trim() || target.catalogEnvironment !== target.environment) {
    blocks.push(
      'Catalog environment is missing or does not match execution environment. Reconnect to the same environment.',
    )
  }
  if (!executionOrigin(target.hostOrigin) || target.hostOrigin !== target.catalogOrigin) {
    blocks.push('Connect the catalog and the live session to the same EnterpriseOne server.')
  }
}

function collectIdentityBlockReasons(
  doc: OrchestrationDocument,
  target: ExecutionTargetBinding,
): string[] {
  const blocks: string[] = []
  if (
    !doc.omwObjectName.trim() ||
    target.omwObjectName !== doc.omwObjectName ||
    target.verifiedOmwIdentity !== true ||
    !doc.name.trim() ||
    target.orchestrationName !== doc.name
  ) {
    blocks.push(
      'Refresh the catalog and select the verified deployed orchestration before running it.',
    )
  }
  collectEnvAndHostMismatchBlocks(target, blocks)
  if (target.ambiguousName !== false) {
    blocks.push(
      'The name does not identify a unique orchestration. Refresh the catalog or use a local dry run.',
    )
  }
  if (
    target.metadataStale !== false ||
    !doc.sourceFingerprint?.trim() ||
    typeof target.hasUnsavedDraftEdits !== 'boolean'
  ) {
    blocks.push('Refresh the deployed definition and review local edits before running it.')
  }
  return blocks
}

export function liveEnvironmentBlock(
  risk: ExecutionRiskAssessment,
  environment: string,
  policy?: StudioWritePolicy,
): string | undefined {
  if (risk.requiresConfirmation && !isLiveExecutionAllowedEnvironment(environment, policy)) {
    return `Live runs that may change data are blocked in protected environment ${environment}. Run a local test or switch to a development environment.`
  }
  return undefined
}

/**
 * Unified preflight safety policy for single-run and test-suite live EnterpriseOne execution.
 * Enforces verified deployed identity, host/environment parity, draft-vs-deployed clarity,
 * and fail-closed risk confirmation.
 */
export function evaluateExecutionPreflight(
  doc: OrchestrationDocument,
  target: ExecutionTargetBinding,
  resolvedComponents?: ResolvedComponentLookup,
  deploymentScope?: DeploymentGraphScope,
  policy?: StudioWritePolicy,
): ExecutionPreflightDecision {
  const riskAssessment = classifyExecutionRisk(doc, { resolvedComponents, deploymentScope })
  const blockReasons = collectIdentityBlockReasons(doc, target)
  const environmentBlock = liveEnvironmentBlock(riskAssessment, target.environment, policy)
  if (environmentBlock) {
    blockReasons.push(environmentBlock)
  }
  const confirmReasons: string[] = []
  const warnings: string[] = []

  if (target.hasUnsavedDraftEdits === true) {
    const draftMsg =
      'Your draft has unsaved changes. A live run uses the deployed EnterpriseOne definition.'
    warnings.push(draftMsg)
    if (target.confirmedDeployedVersionDespiteDraft !== true) {
      confirmReasons.push(draftMsg)
    }
  }

  if (riskAssessment.requiresConfirmation && target.confirmedByOperator !== true) {
    confirmReasons.push(`Review the risk and confirm the live run. ${riskAssessment.riskReason}`)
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
  stepKeyOf: (step: OrchestrationStepNode) => StepKey,
): readonly OrchestrationTestCase[] {
  const sample = buildSampleContractPayload(doc)
  const rules: {
    readonly key: StepKey
    readonly name: string
    readonly firstTrue?: string | undefined
    readonly firstFalse?: string | undefined
  }[] = []
  walkOrchestrationSteps(doc.steps, (step) => {
    if (step.type === 'Rule') {
      rules.push({
        key: stepKeyOf(step),
        name: step.name,
        firstTrue: step.trueActions[0]?.id,
        firstFalse: step.falseActions[0]?.id,
      })
    }
  })

  const cases: OrchestrationTestCase[] = []
  const allTrueOverrides: Record<string, boolean> = {}
  for (const r of rules) {
    allTrueOverrides[r.key] = true
  }
  const happyAssertions: OrchestrationAssertion[] = [
    { kind: 'contractValid', expected: true },
    { kind: 'outcomeStatus', expected: 'success' },
  ]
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
    const falseAssertions: OrchestrationAssertion[] = [
      { kind: 'contractValid', expected: true },
      { kind: 'outcomeStatus', expected: 'success' },
    ]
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
      ruleOverrides: { [firstRule.key]: false },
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
      assertions: [
        { kind: 'contractValid', expected: false },
        { kind: 'outcomeStatus', expected: 'failure' },
      ],
    })
  }
  return cases
}

function readOutputPath(
  obj: Readonly<Record<string, unknown>>,
  path: string,
): { readonly present: boolean; readonly value: unknown } {
  if (Object.hasOwn(obj, path)) {
    return { present: true, value: obj[path] }
  }
  const segments = path.split('.').filter(Boolean)
  let current: unknown = obj
  for (const segment of segments) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) {
      return { present: false, value: undefined }
    }
    if (!Object.hasOwn(current, segment)) {
      return { present: false, value: undefined }
    }
    current = (current as Record<string, unknown>)[segment]
  }
  return { present: segments.length > 0, value: current }
}

function evaluateOutputAssertion(
  assertion: Extract<
    OrchestrationAssertion,
    { kind: 'outputFieldPresent' | 'outputFieldEquals' | 'outputSnapshot' }
  >,
  response: unknown,
): AssertionOutcome {
  const rec =
    response !== null && typeof response === 'object' && !Array.isArray(response)
      ? (response as Record<string, unknown>)
      : {}
  if (assertion.kind === 'outputFieldPresent') {
    const found = readOutputPath(rec, assertion.field)
    return {
      assertion,
      passed: found.present,
      message: found.present
        ? `Response contains field "${assertion.field}".`
        : `Expected response field "${assertion.field}" was absent.`,
    }
  }
  if (assertion.kind === 'outputFieldEquals') {
    const found = readOutputPath(rec, assertion.field)
    const passed =
      found.present && canonicalPayloadKey(found.value) === canonicalPayloadKey(assertion.expected)
    return {
      assertion,
      passed,
      message: passed
        ? `Output field "${assertion.field}" matched pinned value.`
        : `Output field "${assertion.field}" mismatch: expected ${canonicalPayloadKey(assertion.expected)}, got ${found.present ? canonicalPayloadKey(found.value) : 'undefined'}.`,
    }
  }
  const expectedKey = canonicalPayloadKey(assertion.expected)
  const actualKey = canonicalPayloadKey(rec)
  const passed = actualKey === expectedKey
  return {
    assertion,
    passed,
    message: passed
      ? 'Output matched pinned snapshot exactly.'
      : `Output snapshot drift detected (expected ${expectedKey}, got ${actualKey}).`,
  }
}

function evaluateDryRunAssertion(
  assertion: OrchestrationAssertion,
  valid: boolean,
  tracedStepIds: ReadonlySet<string>,
  pinnedOutput?: Readonly<Record<string, unknown>>,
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
    case 'outputFieldPresent':
    case 'outputFieldEquals':
    case 'outputSnapshot':
      if (pinnedOutput !== undefined) {
        return evaluateOutputAssertion(assertion, pinnedOutput)
      }
      return {
        assertion,
        passed: false,
        skipped: true,
        message: 'Live/pinned output assertion skipped (no pinnedOutput supplied in dry-run).',
      }
    case 'outcomeStatus':
      return {
        assertion,
        passed: false,
        skipped: true,
        message: 'Live-only assertion skipped in local dry-run mode.',
      }
  }
}

function scoreAssertions(assertions: readonly AssertionOutcome[]) {
  const evaluated = assertions.filter((result) => !result.skipped)
  return {
    skipped: assertions.length > 0 && evaluated.length === 0,
    passed: evaluated.length > 0 && evaluated.every((result) => result.passed),
  }
}

/** Runs an entire suite of OrchestrationTestCases locally via contract validation & dry-run trace. */
export function runTestSuiteDryRun(
  doc: OrchestrationDocument,
  cases: readonly OrchestrationTestCase[],
  stepKeyOf: (step: OrchestrationStepNode) => StepKey | undefined,
): readonly TestCaseRunResult[] {
  return cases.map((testCase) => {
    const start = Date.now()
    const dry = validateAndSimulateContract(
      doc,
      testCase.payload,
      testCase.ruleOverrides,
      stepKeyOf,
    )
    const tracedIds = new Set(dry.trace.map((t) => t.stepId))
    const tracedStepKeys = dry.trace.flatMap((step) =>
      step.stepKey === undefined ? [] : [step.stepKey],
    )
    const assertions = testCase.assertions.map((a) =>
      evaluateDryRunAssertion(a, dry.valid, tracedIds, testCase.pinnedOutput),
    )
    return {
      caseId: testCase.id,
      caseName: testCase.name,
      mode: 'dry-run',
      ...scoreAssertions(assertions),
      durationMs: Date.now() - start,
      assertions,
      tracedStepKeys,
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
  if (
    assertion.kind === 'outputFieldPresent' ||
    assertion.kind === 'outputFieldEquals' ||
    assertion.kind === 'outputSnapshot'
  ) {
    return evaluateOutputAssertion(assertion, response)
  }
  return {
    assertion,
    passed: false,
    skipped: true,
    message: 'Dry-run assertion skipped in live mode.',
  }
}

const RULE_OVERRIDE_LIVE_SKIP_MSG =
  'Local rule overrides cannot be applied to live EnterpriseOne execution. Run a local simulation instead.'
const DUPLICATE_PAYLOAD_LIVE_SKIP_MSG =
  'Duplicate live payload skipped to avoid repeating the same EnterpriseOne operation.'

export function canonicalPayloadKey(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      return item
    }
    const record = item as Record<string, unknown>
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, record[key]]),
    )
  })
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

const STALE_RUN =
  'The reviewed run changed or expired. Review the deployed orchestration, connection and inputs again.'
const ROUTE_UNVERIFIED =
  'EnterpriseOne could not verify a unique deployed orchestration for this name. Refresh the catalog or use a local dry run.'

function routeIsVerified(
  discovered: readonly DiscoveredOrchestration[],
  target: ExecutionTargetBinding,
): boolean {
  // The transport sends only the name. An ID lookup would conceal collisions.
  const match = resolveDiscoveredOrchestration(discovered, { name: target.orchestrationName })
  return match.status === 'found' && match.orchestration.omwObjectName === target.omwObjectName
}

async function verifyRoute(
  ports: LiveExecutionPorts,
  target: ExecutionTargetBinding,
): Promise<boolean> {
  const { enterpriseOne, discoveredOrchestrations } = ports
  try {
    if (discoveredOrchestrations && !routeIsVerified(discoveredOrchestrations, target)) {
      return false
    }
    if (enterpriseOne.client.discover) {
      return routeIsVerified(await enterpriseOne.client.discover(), target)
    }
    return discoveredOrchestrations !== undefined || target.ambiguousName === false
  } catch {
    return false
  }
}

function reviewedPayload(request: LiveExecutionRequest): Payload {
  return 'cases' in request ? { cases: request.cases } : request.payload
}

function reviewKey(request: LiveExecutionRequest, risk: ExecutionRiskAssessment): string {
  const { doc, target } = request
  return canonicalPayloadKey({
    ...target,
    confirmedByOperator: false,
    confirmedDeployedVersionDespiteDraft: false,
    id: doc.omwObjectName,
    name: doc.name,
    fingerprint: doc.sourceFingerprint,
    risk,
    suite: 'cases' in request,
    payload: reviewedPayload(request),
  })
}

function captureReview(
  enterpriseOne: EnterpriseOne,
  request: LiveExecutionRequest,
  risk: ExecutionRiskAssessment,
): LiveReviewCheck {
  const key = reviewKey(request, risk)
  const { client, targetIdentity } = enterpriseOne
  const { userId, environment } = enterpriseOne.user
  const hadDiscovery = client.discover !== undefined
  return (current, next) => {
    if (
      current.client !== client ||
      client.supportsDispatchBarrier !== true ||
      (client.discover !== undefined) !== hadDiscovery ||
      current.user.userId !== userId ||
      current.user.environment !== environment ||
      current.targetIdentity !== targetIdentity
    ) {
      return false
    }
    const currentRisk = classifyExecutionRisk(next.doc, {
      resolvedComponents: next.resolvedComponents,
      deploymentScope: next.deploymentScope,
    })
    return (
      !liveEnvironmentBlock(currentRisk, next.target.environment, next.policy) &&
      key === reviewKey(next, currentRisk)
    )
  }
}

interface LiveAuthority {
  readonly ports: LiveExecutionPorts
  readonly request: LiveExecutionRequest
  readonly decision: ExecutionPreflightDecision
  readonly matches: LiveReviewCheck
  readonly payloadKey: string
  readonly suite: boolean
}

// Object identity prevents copied/forged tickets from acquiring authority. Consume before any await.
const issuedTickets = new WeakMap<LiveExecutionTicket, LiveAuthority>()

function mintTicket(authority: LiveAuthority): LiveExecutionTicket {
  const { request, decision, payloadKey } = authority
  const { target, doc } = request
  const risk = decision.riskAssessment
  const ticket = Object.freeze({
    omwObjectName: target.omwObjectName,
    invokeName: target.orchestrationName,
    environment: target.environment,
    hostOrigin: target.hostOrigin,
    catalogOrigin: target.catalogOrigin,
    definitionFingerprint: doc.sourceFingerprint,
    riskHash: computeSourceFingerprint({ risk }),
    payloadHash: computeSourceFingerprint({ payloadKey }),
    nonce: crypto.getRandomValues(new Uint32Array(4)).join('-'),
    riskAssessment: Object.freeze({
      ...risk,
      findings: Object.freeze([...risk.findings]),
      unresolvedRefs: Object.freeze([...risk.unresolvedRefs]),
    }),
    warnings: Object.freeze([...decision.warnings]),
  })
  issuedTickets.set(ticket, authority)
  return ticket
}

function takeTicket(ticket: LiveExecutionTicket): LiveAuthority | undefined {
  const authority = issuedTickets.get(ticket)
  issuedTickets.delete(ticket)
  return authority
}

export async function admitLiveExecution(
  ports: LiveExecutionPorts,
  request: LiveExecutionRequest,
): Promise<LiveExecutionAdmission> {
  const { enterpriseOne } = ports
  const { target, doc } = request
  const canResolve =
    ports.discoveredOrchestrations !== undefined || enterpriseOne.client.discover !== undefined
  const decision = evaluateExecutionPreflight(
    doc,
    {
      ...target,
      ambiguousName: canResolve ? false : target.ambiguousName,
    },
    request.resolvedComponents,
    request.deploymentScope,
    request.policy,
  )
  if (decision.status === 'blocked') {
    return { status: 'blocked', reasons: decision.reasons }
  }
  if (
    enterpriseOne.user.environment !== target.environment ||
    (enterpriseOne.targetIdentity !== undefined &&
      executionOrigin(enterpriseOne.targetIdentity) !== target.hostOrigin)
  ) {
    return {
      status: 'blocked',
      reasons: [
        'Connect to the EnterpriseOne server and environment used to review this orchestration.',
      ],
    }
  }
  if (enterpriseOne.client.supportsDispatchBarrier !== true) {
    return {
      status: 'blocked',
      reasons: ['Use a connection that can verify the live run immediately before sending it.'],
    }
  }
  const matches = captureReview(enterpriseOne, request, decision.riskAssessment)
  if (!(await verifyRoute(ports, target))) {
    return { status: 'blocked', reasons: [ROUTE_UNVERIFIED] }
  }
  if (!matches(enterpriseOne, request)) {
    return { status: 'blocked', reasons: [STALE_RUN] }
  }
  if (decision.status === 'needs-confirmation') {
    return { status: 'needs-confirmation', decision, matches }
  }
  const ticket = mintTicket({
    ports,
    request,
    decision,
    matches,
    suite: 'cases' in request,
    payloadKey: canonicalPayloadKey(reviewedPayload(request)),
  })
  return { status: 'admitted', ticket, matches }
}

function authorityIsCurrent(authority: LiveAuthority, enterpriseOne: EnterpriseOne): boolean {
  const { request, matches, ports } = authority
  return (
    matches(enterpriseOne, request) &&
    (!ports.discoveredOrchestrations ||
      routeIsVerified(ports.discoveredOrchestrations, request.target))
  )
}

export interface LiveDebugTicketGuardOptions extends LiveExecutionOptions {
  readonly policy?: StudioWritePolicy | undefined
}

export interface LiveDebugTicketGuard {
  assertBeforeStep(): void
}

// A consumed ticket grants one debugger session. A structural copy of a guard grants none.
const debugGrants = new WeakMap<LiveDebugTicketGuard, LiveAuthority>()

export function assertDebugEnvironment(environment: string, policy?: StudioWritePolicy): void {
  if (!isLiveExecutionAllowedEnvironment(environment, policy)) {
    throw new Error(
      `Live debugging is blocked in "${environment}" because execution can mutate JDE records. Switch to a DV/Sandbox environment.`,
    )
  }
}

export function createLiveDebugTicketGuard(
  enterpriseOne: EnterpriseOne,
  ticket: LiveExecutionTicket,
  options: LiveDebugTicketGuardOptions,
): LiveDebugTicketGuard {
  const authority = takeTicket(ticket)
  if (!authority || authority.suite) {
    throw new Error(
      'Live debugging needs a new single-run ticket. Suite tickets cannot start a debug session.',
    )
  }
  assertDebugEnvironment(ticket.environment, options.policy)
  const guard = Object.freeze({
    assertBeforeStep() {
      if (options.isTicketStillValid() !== true || !authorityIsCurrent(authority, enterpriseOne)) {
        throw new Error(STALE_RUN)
      }
      assertDebugEnvironment(ticket.environment, options.policy)
    },
  })
  debugGrants.set(guard, authority)
  return guard
}

export function claimDebugSession(
  guard: LiveDebugTicketGuard,
  doc: OrchestrationDocument,
  session: StudioReadSession,
  payload: Payload,
): void {
  const grant = debugGrants.get(guard)
  debugGrants.delete(guard)
  if (!grant) {
    throw new Error('Review the run again to get a new live debugging ticket.')
  }
  const { target, doc: reviewed } = grant.request
  if (
    session.environment !== target.environment ||
    executionOrigin(session.endpoint) !== target.hostOrigin ||
    session.username !== grant.ports.enterpriseOne.user.userId ||
    doc.omwObjectName !== target.omwObjectName ||
    doc.sourceFingerprint !== reviewed.sourceFingerprint ||
    canonicalPayloadKey(payload) !== grant.payloadKey ||
    Object.keys(payload).some((key) => key.startsWith('jde__debug'))
  ) {
    throw new Error(STALE_RUN)
  }
}

const UNCONFIRMED_LIVE_RUN =
  'An earlier live run of this orchestration is still unconfirmed. Check JD Edwards and reconcile before running again.'
const DURABLE_STORAGE_UNAVAILABLE =
  'Durable browser storage is unavailable for live mutating runs. Enable site storage or provide a persistent journal store. Nothing was sent to JD Edwards.'

function createStudioLiveRuntimeEnv(userId: string, store: JournalStore): StackRuntimeEnv {
  return {
    ownerId: `studio:${userId}`,
    now: () => Date.now(),
    locks: () => undefined,
    storage: () => undefined,
    journalStore: store,
    mutationDurability: 'strict',
    effectMode: 'live',
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
}

export function studioLiveOrchestrationScopePrefix(target: {
  readonly hostOrigin: string
  readonly environment: string
  readonly userId: string
}): string {
  const prefix = JSON.stringify([
    'studio-v1',
    'studioLiveOrchestration',
    target.hostOrigin.trim().toLowerCase().replace(/\/+$/, ''),
    target.environment.trim().toUpperCase(),
    target.userId.trim().toUpperCase(),
  ])
  return `${prefix.slice(0, -1)},`
}

export function studioLiveOrchestrationScopeKey(
  e1: EnterpriseOne,
  target: {
    readonly hostOrigin?: string
    readonly environment: string
    readonly omwObjectName?: string
  },
  fallbackOmw = '',
): string {
  return JSON.stringify([
    'studio-v1',
    'studioLiveOrchestration',
    (target.hostOrigin || executionOrigin(e1.targetIdentity))
      .trim()
      .toLowerCase()
      .replace(/\/+$/, ''),
    target.environment.trim().toUpperCase(),
    (e1.user?.userId ?? '').trim().toUpperCase(),
    (target.omwObjectName || fallbackOmw).trim(),
  ])
}

async function projectDurableLiveResult(
  store: JournalStore,
  scopeKey: string,
  res: Awaited<ReturnType<typeof dispatchPreparedMutation<unknown>>>,
  outcome: JdeOutcome | undefined,
  isNotSent: () => boolean,
): Promise<LiveExecutionResult> {
  if (res.outcome === 'blocked') {
    const unresolved = await inspectStudioUnresolvedClaim(store, scopeKey)
    return unresolved
      ? { status: 'blocked', reason: UNCONFIRMED_LIVE_RUN, unconfirmedScopeKey: scopeKey }
      : { status: 'blocked', reason: res.message }
  }
  if (res.outcome === 'rejected' && res.notSent) {
    if (isNotSent() || res.error === undefined) {
      return { status: 'blocked', reason: STALE_RUN }
    }
    throw res.error
  }
  if (res.outcome === 'uncertain' && outcome === undefined) {
    throw res.error ?? new OutcomeUnknownError(res.message)
  }
  const value = res.value
  return {
    status: 'sent',
    response: value,
    outcome: outcome ?? classifyBindingOutcome('mutation', value),
  }
}

async function dispatchLiveOrchestration(call: {
  readonly store: JournalStore | undefined
  readonly e1: EnterpriseOne
  readonly ticket: LiveExecutionTicket
  readonly payload: Payload
  readonly valid: () => boolean
}): Promise<LiveExecutionResult> {
  const { store, e1, ticket, payload, valid } = call
  let handedOff = false
  let rejected = false
  const isNotSent = () => rejected && !handedOff
  if (!ticket.riskAssessment.requiresConfirmation) {
    try {
      const response = await toReadOnlyClient(e1.client).invokeReadOrchestration(
        ticket.invokeName,
        payload,
        {
          beforeSend: () => {
            if (handedOff || !valid()) {
              rejected = true
              throw new AisAuthError('cancelled', STALE_RUN, { dispatch: 'not-sent' })
            }
            handedOff = true
          },
        },
      )
      if (!handedOff) {
        throw new Error(
          'The connection did not confirm dispatch. Check EnterpriseOne before running again.',
        )
      }
      return { status: 'sent', response, outcome: classifyBindingOutcome('query', response) }
    } catch (error) {
      if (isNotSent()) {
        return { status: 'blocked', reason: STALE_RUN }
      }
      throw error
    }
  }
  if (store === undefined) {
    return { status: 'blocked', reason: DURABLE_STORAGE_UNAVAILABLE }
  }
  const { invokeName: name, omwObjectName: omw } = ticket
  const scopeKey = studioLiveOrchestrationScopeKey(e1, ticket)
  let outcome: JdeOutcome | undefined
  const env = createStudioLiveRuntimeEnv(e1.user.userId, store)
  const unit = createPreparedDispatchUnit({
    scopeKey,
    specId: omw,
    bindingKey: name,
    orchestration: name,
    label: name,
    inputsSummary: name,
    resolvedInputs: payload,
    mappedPayload: payload,
    intent: compileOrchestrationWriteIntent(name, payload),
    now: Date.now(),
  })
  const res = await dispatchPreparedMutation({
    unit,
    env,
    beforeSend: valid,
    send: async (attempt) => {
      const execution = await executeIntent(attempt, {
        client: e1.client,
        expectedKind: 'orchestration',
        expectedOrchestration: name,
        requireDispatchBarrier: true,
        onHandoffCommitted: () => {
          handedOff = true
        },
      })
      if (execution.kind !== 'orchestration') {
        throw new OutcomeUnknownError(
          'Studio did not confirm orchestration dispatch. Check EnterpriseOne before running again.',
        )
      }
      return execution.reply
    },
    classify: (response) => {
      outcome = classifyBindingOutcome('mutation', response)
      return { status: outcome.status, message: outcome.message }
    },
  })
  return projectDurableLiveResult(store, scopeKey, res, outcome, () => !handedOff)
}

export async function executeLiveOrchestration(
  enterpriseOne: EnterpriseOne,
  ticket: LiveExecutionTicket,
  payload: Payload,
  options: LiveExecutionOptions,
): Promise<LiveExecutionResult> {
  const authority = takeTicket(ticket)
  const blocked = { status: 'blocked', reason: STALE_RUN } as const
  if (!authority || authority.suite) {
    return blocked
  }
  const valid = () =>
    options.isTicketStillValid() === true &&
    authorityIsCurrent(authority, enterpriseOne) &&
    authority.payloadKey === canonicalPayloadKey(payload)
  if (!valid()) {
    return blocked
  }
  const store = ticket.riskAssessment.requiresConfirmation
    ? resolveStudioDurableJournalStore(options.journalStore)
    : undefined
  return dispatchLiveOrchestration({
    store,
    e1: enterpriseOne,
    ticket,
    payload,
    valid,
  })
}

async function executeSingleLiveCase(
  testCase: OrchestrationTestCase,
  enterpriseOne: EnterpriseOne,
  ticket: LiveExecutionTicket,
  options: LiveExecutionOptions,
): Promise<TestCaseRunResult> {
  const start = Date.now()
  try {
    const dispatch = await executeLiveOrchestration(
      enterpriseOne,
      ticket,
      testCase.payload,
      options,
    )
    if (dispatch.status === 'blocked') {
      return {
        ...buildSkippedLiveCase(testCase, dispatch.reason),
        blocked: true,
        ...(dispatch.unconfirmedScopeKey !== undefined
          ? { unconfirmedScopeKey: dispatch.unconfirmedScopeKey }
          : {}),
      }
    }
    const { response, outcome } = dispatch
    const assertions = testCase.assertions.map((a) =>
      evaluateLiveAssertion(a, outcome.status, response),
    )
    const score = scoreAssertions(assertions)
    const expectedFailure = testCase.assertions.some(
      (a) => a.kind === 'outcomeStatus' && a.expected === 'failure',
    )
    return {
      caseId: testCase.id,
      caseName: testCase.name,
      mode: 'live',
      skipped: score.skipped,
      passed:
        score.passed &&
        (outcome.status === 'success' || (outcome.status === 'failure' && expectedFailure)),
      durationMs: Date.now() - start,
      assertions,
      liveOutcomeStatus: outcome.status,
      rawResponse: response,
    }
  } catch {
    return {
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
          message: 'EnterpriseOne did not confirm the run. Check the result before trying again.',
        },
      ],
    }
  }
}

function blockedSuite(cases: readonly OrchestrationTestCase[], reason: string): TestSuiteRunReport {
  return {
    mode: 'live',
    blocked: true,
    blockReason: reason,
    haltedOnUncertainOutcome: false,
    executedCount: 0,
    skippedCount: cases.length,
    passed: false,
    results: buildBlockedLiveResults(cases, reason),
  }
}

function hasRequiredSuiteStorage(
  authority: LiveAuthority,
  journalStore: JournalStore | undefined,
): boolean {
  return (
    !authority.decision.riskAssessment.requiresConfirmation ||
    resolveStudioDurableJournalStore(journalStore) !== undefined
  )
}

async function authorizeSuite(
  doc: OrchestrationDocument,
  cases: readonly OrchestrationTestCase[],
  enterpriseOne: EnterpriseOne,
  options: RunTestSuiteLiveOptions,
): Promise<LiveAuthority | string> {
  let ticket = options.ticket
  if (!ticket) {
    if (!options.liveGuard) {
      return 'Review and confirm the deployed orchestration before running live tests.'
    }
    const admission = await admitLiveExecution(
      { enterpriseOne },
      {
        doc,
        cases,
        target: options.liveGuard,
        policy: options.policy,
        resolvedComponents: options.resolvedComponents,
      },
    )
    if (admission.status === 'blocked') {
      return admission.reasons.join(' ')
    }
    if (admission.status === 'needs-confirmation') {
      return admission.decision.reasons.join(' ')
    }
    ticket = admission.ticket
  }
  const authority = takeTicket(ticket)
  if (
    !authority?.suite ||
    authority.request.doc !== doc ||
    authority.payloadKey !== canonicalPayloadKey({ cases }) ||
    (options.ticket && !options.isTicketStillValid)
  ) {
    return STALE_RUN
  }
  return hasRequiredSuiteStorage(authority, options.journalStore)
    ? authority
    : DURABLE_STORAGE_UNAVAILABLE
}

async function dispatchSuiteCase(
  authority: LiveAuthority,
  enterpriseOne: EnterpriseOne,
  testCase: OrchestrationTestCase,
  options: LiveExecutionOptions & { readonly refreshRoute: boolean; readonly payloadKey: string },
): Promise<TestCaseRunResult> {
  if (!options.isTicketStillValid() || !authorityIsCurrent(authority, enterpriseOne)) {
    return { ...buildSkippedLiveCase(testCase, STALE_RUN), blocked: true }
  }
  if (options.refreshRoute && !(await verifyRoute(authority.ports, authority.request.target))) {
    return { ...buildSkippedLiveCase(testCase, ROUTE_UNVERIFIED), blocked: true }
  }
  const ticket = mintTicket({ ...authority, suite: false, payloadKey: options.payloadKey })
  return executeSingleLiveCase(testCase, enterpriseOne, ticket, options)
}

function preSkipSuiteCase(
  testCase: OrchestrationTestCase,
  seenPayloads: Set<string>,
  haltReason: string | undefined,
  uncertain: boolean,
): { readonly skip: TestCaseRunResult } | { readonly payloadKey: string } {
  if (haltReason !== undefined) {
    return { skip: buildSkippedLiveCase(testCase, haltReason, uncertain) }
  }
  if (Object.keys(testCase.ruleOverrides).length > 0) {
    return { skip: buildSkippedLiveCase(testCase, RULE_OVERRIDE_LIVE_SKIP_MSG) }
  }
  const payloadKey = canonicalPayloadKey(testCase.payload)
  if (seenPayloads.has(payloadKey)) {
    return { skip: buildSkippedLiveCase(testCase, DUPLICATE_PAYLOAD_LIVE_SKIP_MSG) }
  }
  seenPayloads.add(payloadKey)
  return { payloadKey }
}

async function runLiveSuiteGuarded(
  doc: OrchestrationDocument,
  cases: readonly OrchestrationTestCase[],
  enterpriseOne: EnterpriseOne,
  options: RunTestSuiteLiveOptions = {},
): Promise<TestSuiteRunReport> {
  const authority = await authorizeSuite(doc, cases, enterpriseOne, options)
  if (typeof authority === 'string') {
    return blockedSuite(cases, authority)
  }
  const isTicketStillValid = () =>
    (options.isTicketStillValid === undefined || options.isTicketStillValid() === true) &&
    authority.payloadKey === canonicalPayloadKey({ cases })

  const results: TestCaseRunResult[] = []
  const seenPayloads = new Set<string>()
  let haltReason: string | undefined
  let executedCount = 0
  let blockReason: string | undefined
  let unconfirmedScopeKey: string | undefined
  let uncertain = false

  for (const testCase of cases) {
    const step = preSkipSuiteCase(testCase, seenPayloads, haltReason, uncertain)
    if ('skip' in step) {
      results.push(step.skip)
      continue
    }
    const result = await dispatchSuiteCase(authority, enterpriseOne, testCase, {
      isTicketStillValid,
      journalStore: options.journalStore,
      refreshRoute: executedCount > 0,
      payloadKey: step.payloadKey,
    })
    results.push(result)
    if (result.blocked) {
      blockReason = result.skipReason ?? STALE_RUN
      unconfirmedScopeKey ??= result.unconfirmedScopeKey
      haltReason = blockReason
      continue
    }
    executedCount += 1
    if (result.liveOutcomeStatus !== 'success') {
      uncertain = result.liveOutcomeStatus === 'unknown'
      haltReason = uncertain
        ? 'EnterpriseOne did not confirm the previous run. Check its result before continuing.'
        : 'EnterpriseOne reported a failure. Review the previous run before continuing.'
    }
  }

  return {
    mode: 'live',
    blocked: blockReason !== undefined,
    blockReason,
    ...(unconfirmedScopeKey !== undefined ? { unconfirmedScopeKey } : {}),
    preflight: authority.decision,
    haltedOnUncertainOutcome: uncertain,
    executedCount,
    skippedCount: cases.length - executedCount,
    passed: results.length > 0 && results.every((r) => r.passed),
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
    const results = runTestSuiteDryRun(options.doc, options.cases, options.stepKeyOf)
    const skippedCount = results.filter((result) => result.skipped).length
    return {
      mode: 'dry-run',
      blocked: false,
      haltedOnUncertainOutcome: false,
      executedCount: results.length - skippedCount,
      skippedCount,
      passed: results.length > 0 && results.every((r) => r.passed),
      results,
    }
  }
  return runLiveSuiteGuarded(options.doc, options.cases, options.enterpriseOne, options)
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

/** Authorable, Git-friendly contract test suite file with optional pinned outputs for headless CI. */
export interface OrchestrationContractSuiteFile {
  readonly schema: 'rondo-orch-contract-suite-v1'
  readonly omwObjectName: string
  readonly orchestrationName: string
  readonly sourceFingerprint?: string | undefined
  readonly cases: readonly OrchestrationTestCase[]
}

/** Serializes an orchestration contract test suite deterministically for Git / CI (`*.contract.test.json`). */
export function serializeContractTestSuite(
  doc: OrchestrationDocument,
  cases: readonly OrchestrationTestCase[],
): string {
  const file: OrchestrationContractSuiteFile = {
    schema: 'rondo-orch-contract-suite-v1',
    omwObjectName: doc.omwObjectName,
    orchestrationName: doc.name,
    sourceFingerprint: doc.sourceFingerprint,
    cases,
  }
  return `${JSON.stringify(file, null, 2)}\n`
}

/** Parses and validates a persisted `rondo-orch-contract-suite-v1` JSON file. */
export function parseContractTestSuite(rawJson: string): OrchestrationContractSuiteFile {
  const parsed: unknown = JSON.parse(rawJson)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Contract test suite JSON must be an object.')
  }
  const obj = parsed as Record<string, unknown>
  if (obj['schema'] !== 'rondo-orch-contract-suite-v1') {
    throw new Error(`Unsupported contract test suite schema "${String(obj['schema'])}".`)
  }
  const omwObjectName = typeof obj['omwObjectName'] === 'string' ? obj['omwObjectName'].trim() : ''
  const orchestrationName =
    typeof obj['orchestrationName'] === 'string' ? obj['orchestrationName'].trim() : ''
  if (!omwObjectName || !orchestrationName) {
    throw new Error('Contract test suite requires non-empty omwObjectName and orchestrationName.')
  }
  if (!Array.isArray(obj['cases']) || obj['cases'].length === 0) {
    throw new Error('Contract test suite must contain at least one test case.')
  }
  return {
    schema: 'rondo-orch-contract-suite-v1',
    omwObjectName,
    orchestrationName,
    ...(typeof obj['sourceFingerprint'] === 'string'
      ? { sourceFingerprint: obj['sourceFingerprint'] }
      : {}),
    cases: obj['cases'] as readonly OrchestrationTestCase[],
  }
}

/** Runs a parsed `OrchestrationContractSuiteFile` headlessly in dry-run + pinned-output mode. */
export function runContractTestSuiteFile(
  doc: OrchestrationDocument,
  suite: OrchestrationContractSuiteFile,
  stepKeyOf: (step: OrchestrationStepNode) => StepKey | undefined,
): TestSuiteRunReport {
  const results = runTestSuiteDryRun(doc, suite.cases, stepKeyOf)
  const skippedCount = results.filter((result) => result.skipped).length
  return {
    mode: 'dry-run',
    blocked: false,
    haltedOnUncertainOutcome: false,
    executedCount: results.length - skippedCount,
    skippedCount,
    passed: results.length > 0 && results.every((r) => r.passed),
    results,
  }
}

/** Builds a sanitized, drift-test-ready golden fixture stripping tokens, cookies, and hostnames. */
export function buildSanitizedGoldenFixture(options: {
  readonly doc: OrchestrationDocument
  readonly environment: string
  readonly payload: Readonly<Record<string, unknown>>
  readonly rawResponse: unknown
  readonly riskAssessment?: ExecutionRiskAssessment | undefined
}): SanitizedGoldenFixture {
  const risk = options.riskAssessment ?? classifyExecutionRisk(options.doc)
  const outcome = classifyBindingOutcome(
    risk.requiresConfirmation ? 'mutation' : 'query',
    options.rawResponse,
  )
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
