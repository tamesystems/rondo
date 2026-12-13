import {
  defineOperation,
  isJdeConfigurationError,
  isJdeError,
  isNamedFormAck,
  jdeBrowseGrid,
  type InputsPayload,
  type NameValue,
  type StandardSchemaV1,
} from '@tamesystems/jde-wire'

import type {
  AisCapabilities,
  DiscoveredInput,
  DiscoveredInputFormat,
  DiscoveredOrchestration,
  DiscoveredOutput,
} from './discover.ts'
import { isAisSessionExpiredError, isOutcomeUnknownError } from './errors.ts'
import type {
  AISBinaryUploadPart,
  AISServiceOptions,
  OrchestrationClient,
  OrchestrationFileOptions,
  OrchestrationPayload,
} from './orchestration.ts'
import { createRecoveryGridReconciler } from './reconcile.ts'
import type { BinaryFileLike } from './transport-types.ts'
import { createTypedSender, withIdentity, type IdentitySnapshot } from './typed-sender.ts'

/**
 * Transport failure or wire scenario provisioned by a `TransportConformanceFactory`.
 *
 * @public
 */
export type TransportScenarioKind =
  | 'dropped'
  | 'timeout'
  | 'http-444'
  | 'expired-body'
  | 'malformed-sibling'
  | 'truncated-grid'
  | 'confirmed-read'
  | 'confirmed-mutation'

/**
 * Isolated transport fixture returned by a `TransportConformanceFactory`.
 *
 * @public
 */
export interface TransportConformanceFixture {
  readonly client: OrchestrationClient
  /** Returns how many wire dispatches reached the underlying transport. */
  readonly dispatchCount: () => number
  readonly capabilities?: readonly string[] | undefined
  readonly cleanup?: (() => void | Promise<void>) | undefined
}

/**
 * Factory creating a fresh `TransportConformanceFixture` for a given scenario.
 *
 * @public
 */
export type TransportConformanceFactory = (
  scenario: TransportScenarioKind,
) => TransportConformanceFixture | Promise<TransportConformanceFixture>

/**
 * Single executable transport conformance test case.
 *
 * @public
 */
export interface TransportConformanceTestCase {
  readonly name: string
  readonly run: () => Promise<void>
}

/**
 * Minimal runner adapter compatible with Vitest, Jest, Node `test`, and Bun test runners.
 *
 * @public
 */
export interface TransportConformanceTestRunner {
  describe(name: string, fn: () => void): void
  it(name: string, fn: () => void | Promise<void>): void
}

/**
 * Summary returned when `runTransportConformance` runs directly without a runner adapter.
 *
 * @public
 */
export interface TransportConformanceRunSummary {
  readonly suiteName: string
  readonly passed: number
  readonly caseNames: readonly string[]
}

function assertConformance(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Transport conformance failure: ${message}`)
  }
}

async function captureRejection(task: () => Promise<unknown>): Promise<unknown> {
  try {
    await task()
  } catch (caught: unknown) {
    return caught
  }
  throw new Error('Transport conformance failure: expected promise to reject, but it resolved.')
}

async function withScenario(
  factory: TransportConformanceFactory,
  scenario: TransportScenarioKind,
  fn: (fixture: TransportConformanceFixture) => Promise<void>,
): Promise<void> {
  const fixture = await factory(scenario)
  try {
    await fn(fixture)
  } finally {
    await fixture.cleanup?.()
  }
}

function makeSimpleSchema<T>(
  predicate: (value: unknown) => value is T,
  failureMessage: string,
): StandardSchemaV1<T, T> {
  return {
    '~standard': {
      version: 1,
      vendor: 'jde-ais-conformance',
      validate(value: unknown) {
        if (predicate(value)) {
          return { value }
        }
        return { issues: [{ message: failureMessage }] }
      },
    },
  }
}

function isSimpleRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const CONFORMANCE_READ_OP = defineOperation({
  path: 'orchestrator/CONFORMANCE_READ',
  effect: 'read',
  encoding: 'tuples',
  inputs: makeSimpleSchema<Record<string, string>>(
    (v): v is Record<string, string> => isSimpleRecord(v),
    'Expected object inputs.',
  ),
  response: makeSimpleSchema<Record<string, unknown>>(
    (v): v is Record<string, unknown> => isSimpleRecord(v),
    'Expected object response.',
  ),
})

const CONFORMANCE_MUTATION_OP = defineOperation({
  path: 'orchestrator/CONFORMANCE_WRITE',
  effect: 'mutation',
  encoding: 'tuples',
  inputs: makeSimpleSchema<Record<string, string>>(
    (v): v is Record<string, string> => isSimpleRecord(v),
    'Expected object inputs.',
  ),
  response: makeSimpleSchema<Record<string, unknown>>(
    (v): v is Record<string, unknown> => isNamedFormAck(v, 'fs_P4114_W4114A'),
    'Expected confirmed named form acknowledgement.',
  ),
  recoveryGrids: [jdeBrowseGrid('F41021', [1])],
})

async function testDroppedReplyOutcomeUnknown(fixture: TransportConformanceFixture): Promise<void> {
  const err = await captureRejection(() =>
    fixture.client.invoke('CONFORMANCE_WRITE', { inputs: [] }),
  )
  assertConformance(
    isOutcomeUnknownError(err),
    `dropped reply must throw OutcomeUnknownError, got ${String(err)}`,
  )
}

async function testTimeoutReplyOutcomeUnknown(fixture: TransportConformanceFixture): Promise<void> {
  const err = await captureRejection(() =>
    fixture.client.invoke('CONFORMANCE_WRITE', { inputs: [] }),
  )
  assertConformance(
    isOutcomeUnknownError(err),
    `timeout reply must throw OutcomeUnknownError, got ${String(err)}`,
  )
}

async function testHttp444SessionExpired(fixture: TransportConformanceFixture): Promise<void> {
  const err = await captureRejection(() =>
    fixture.client.invoke('CONFORMANCE_WRITE', { inputs: [] }),
  )
  assertConformance(
    isAisSessionExpiredError(err),
    `HTTP 444 must throw AisSessionExpiredError, got ${String(err)}`,
  )
  assertConformance(
    !isOutcomeUnknownError(err),
    'AisSessionExpiredError must NEVER extend or satisfy OutcomeUnknownError',
  )
}

async function testExpiredTokenBodySessionExpired(
  fixture: TransportConformanceFixture,
): Promise<void> {
  const sender = createTypedSender(fixture.client)
  const err = await captureRejection(() => sender(CONFORMANCE_MUTATION_OP, { item: 'ITEM1' }))
  assertConformance(
    isAisSessionExpiredError(err),
    `expired token body must throw AisSessionExpiredError, got ${String(err)}`,
  )
  assertConformance(
    !isOutcomeUnknownError(err),
    'expired token body must NEVER surface as OutcomeUnknownError',
  )
}

async function testMissingCapabilityFailsPreDispatch(
  fixture: TransportConformanceFixture,
): Promise<void> {
  const sender = createTypedSender(fixture.client, {
    capabilities: fixture.capabilities ?? [],
    requiredCapabilities: ['jde-conformance-required-capability'],
  })
  const err = await captureRejection(() => sender(CONFORMANCE_MUTATION_OP, { item: 'ITEM1' }))
  assertConformance(
    isJdeConfigurationError(err) && err.dispatch === 'not-sent',
    `missing capability must throw JdeConfigurationError with dispatch: 'not-sent', got ${String(err)}`,
  )
  assertConformance(
    fixture.dispatchCount() === 0,
    `missing capability must fail BEFORE dispatch, but dispatchCount() was ${fixture.dispatchCount()}`,
  )
}

async function testMalformedSiblingEnvelopeRejected(
  fixture: TransportConformanceFixture,
): Promise<void> {
  const sender = createTypedSender(fixture.client)
  const err = await captureRejection(() => sender(CONFORMANCE_MUTATION_OP, { item: 'ITEM1' }))
  assertConformance(
    isJdeError(err),
    `malformed sibling envelope must never confirm; expected JdeError, got ${String(err)}`,
  )
}

async function testTruncatedGridRefusesAbsence(
  fixture: TransportConformanceFixture,
): Promise<void> {
  const reconciler = createRecoveryGridReconciler<{ readonly item: string }>({
    operation: CONFORMANCE_MUTATION_OP,
    client: fixture.client,
    orchestration: 'CONFORMANCE_READ',
    buildPayload: (payload) => ({ inputs: [{ name: 'item', value: payload.item }] }),
    match: () => false,
  })
  const result = await reconciler({ payload: { item: 'MISSING' } })
  assertConformance(
    result.verdict === 'unknown',
    `truncated grid (moreRecords/summary mismatch) must return verdict 'unknown', got '${result.verdict}'`,
  )
}

async function testWithIdentityCrossAwaitExpiry(
  fixture: TransportConformanceFixture,
): Promise<void> {
  const expected: IdentitySnapshot = {
    userId: 'JDE_OPERATOR',
    environment: 'JDV920',
    role: 'WAREHOUSE',
  }
  let liveIdentity: IdentitySnapshot | undefined = expected
  const sender = createTypedSender(fixture.client)
  const guarded = withIdentity(sender, {
    getCurrentIdentity: () => liveIdentity,
    expected,
    requiredRole: 'WAREHOUSE',
  })

  await guarded(CONFORMANCE_READ_OP, { item: 'ITEM1' })
  const countAfterRead = fixture.dispatchCount()
  assertConformance(countAfterRead === 1, `expected 1 dispatch after read, got ${countAfterRead}`)

  // Simulate session expiry across the `await` boundary before the next dispatch.
  liveIdentity = undefined
  const err = await captureRejection(() => guarded(CONFORMANCE_MUTATION_OP, { item: 'ITEM1' }))
  assertConformance(
    isAisSessionExpiredError(err),
    `withIdentity must throw AisSessionExpiredError after cross-await expiry, got ${String(err)}`,
  )
  assertConformance(
    fixture.dispatchCount() === countAfterRead,
    `withIdentity must block dispatch after expiry; expected ${countAfterRead} dispatches, got ${fixture.dispatchCount()}`,
  )
}

/**
 * Returns the framework-agnostic list of JD Edwards transport conformance test cases covering:
 * - dropped reply settles as `OutcomeUnknownError`
 * - timeout reply settles as `OutcomeUnknownError`
 * - HTTP 444 throws `AisSessionExpiredError` (never `OutcomeUnknownError`)
 * - expired token reply body throws `AisSessionExpiredError` (never `OutcomeUnknownError`)
 * - missing transport capability fails before dispatch with `JdeConfigurationError` (`dispatch: 'not-sent'`)
 * - malformed sibling form envelope is never confirmed
 * - truncated recovery grid refuses `'absent'` and returns `'unknown'`
 * - `withIdentity` cross-`await` expiry blocks second dispatch with `AisSessionExpiredError`
 *
 * @public
 */
export function getTransportConformanceCases(
  createFixture: TransportConformanceFactory,
): readonly TransportConformanceTestCase[] {
  return [
    {
      name: 'dropped reply settles as OutcomeUnknownError',
      run: () => withScenario(createFixture, 'dropped', testDroppedReplyOutcomeUnknown),
    },
    {
      name: 'timed-out reply settles as OutcomeUnknownError',
      run: () => withScenario(createFixture, 'timeout', testTimeoutReplyOutcomeUnknown),
    },
    {
      name: 'HTTP 444 throws AisSessionExpiredError and never OutcomeUnknownError',
      run: () => withScenario(createFixture, 'http-444', testHttp444SessionExpired),
    },
    {
      name: 'expired token JSON envelope throws AisSessionExpiredError and never OutcomeUnknownError',
      run: () => withScenario(createFixture, 'expired-body', testExpiredTokenBodySessionExpired),
    },
    {
      name: 'missing transport capability fails before dispatch with dispatch: not-sent',
      run: () =>
        withScenario(createFixture, 'confirmed-mutation', testMissingCapabilityFailsPreDispatch),
    },
    {
      name: 'malformed sibling envelope is rejected and never confirmed',
      run: () =>
        withScenario(createFixture, 'malformed-sibling', testMalformedSiblingEnvelopeRejected),
    },
    {
      name: 'truncated recovery grid refuses absence and returns unknown',
      run: () => withScenario(createFixture, 'truncated-grid', testTruncatedGridRefusesAbsence),
    },
    {
      name: 'withIdentity blocks dispatch after cross-await session expiry',
      run: () => withScenario(createFixture, 'confirmed-read', testWithIdentityCrossAwaitExpiry),
    },
  ]
}

/**
 * Registers the full JD Edwards transport conformance suite with a test runner (`{ describe, it }`).
 *
 * @public
 */
export function runTransportConformance(
  name: string,
  createFixture: TransportConformanceFactory,
  runner: TransportConformanceTestRunner,
): void
/**
 * Runs the full JD Edwards transport conformance suite sequentially and returns a summary.
 *
 * @public
 */
export function runTransportConformance(
  name: string,
  createFixture: TransportConformanceFactory,
): Promise<TransportConformanceRunSummary>
export function runTransportConformance(
  name: string,
  createFixture: TransportConformanceFactory,
  runner?: TransportConformanceTestRunner,
): void | Promise<TransportConformanceRunSummary> {
  const cases = getTransportConformanceCases(createFixture)
  if (runner !== undefined) {
    runner.describe(`Transport conformance: ${name}`, () => {
      for (const testCase of cases) {
        runner.it(testCase.name, testCase.run)
      }
    })
    return
  }
  return (async () => {
    const caseNames: string[] = []
    for (const testCase of cases) {
      await testCase.run()
      caseNames.push(testCase.name)
    }
    return {
      suiteName: name,
      passed: caseNames.length,
      caseNames,
    }
  })()
}

export type {
  AISBinaryUploadPart,
  AisCapabilities,
  AISServiceOptions,
  BinaryFileLike,
  DiscoveredInput,
  DiscoveredInputFormat,
  DiscoveredOrchestration,
  DiscoveredOutput,
  InputsPayload,
  NameValue,
  OrchestrationClient,
  OrchestrationFileOptions,
  OrchestrationPayload,
}
