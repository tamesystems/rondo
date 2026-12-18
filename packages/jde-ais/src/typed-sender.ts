import {
  decodeOperationResponse,
  encodeOperationInputs,
  evaluatePartialCommit,
  isJdeError,
  JdeConfigurationError,
  JdeError,
  RESPONSE_BYTES_MAX,
  type JdeOperation,
  type PartialCommitEvidence,
} from '@tamesystems/jde-wire'

import { createDispatchDeadline } from './client-middleware.ts'
import { AisSessionExpiredError } from './errors.ts'
import type { OrchestrationClient } from './orchestration.ts'
import { utf8ByteLength } from './runtime.ts'
import type { AbortSignalLike } from './transport-types.ts'

const DEFAULT_REQUEST_BYTES_MAX = 1_048_576
const DEFAULT_METADATA_BYTES_OVERHEAD = 512

/**
 * Typed JD Edwards operation dispatcher rejecting unknown extra input keys at compile time.
 *
 * @public
 */
export type JdeSend = <Input, Output, Actual extends NoInfer<Input>>(
  operation: JdeOperation<Input, Output>,
  inputs: Actual & Record<Exclude<keyof Actual, keyof Input>, never>,
  signal?: AbortSignalLike,
) => Promise<Output>

/**
 * Typed JD Edwards operation dispatcher paired with synchronous `fits()` payload sizing.
 *
 * @public
 */
export type JdeRequest = JdeSend & {
  /** Synchronously checks whether the encoded body (plus reserved metadata) fits the transport limit. */
  readonly fits: <Input>(operation: JdeOperation<Input, unknown>, inputs: NoInfer<Input>) => boolean
}

/**
 * Configuration options for `createTypedSender`.
 *
 * @public
 */
export interface TypedSenderOptions {
  /** Maximum encoded request payload bytes (defaults to 1,048,576). */
  readonly requestBytesMax?: number | undefined
  /** Bytes reserved for session metadata (`token`, `deviceName`, etc.) during `fits()` checks (defaults to 512). */
  readonly metadataBytesOverhead?: number | undefined
  /** Advertised transport capabilities checked against `requiredCapabilities` before dispatch. */
  readonly capabilities?: readonly string[] | undefined
  /** Capabilities that must be present on the transport before any operation is dispatched. */
  readonly requiredCapabilities?: readonly string[] | undefined
  /** Optional per-operation capability predicate returning an error message when unsupported. */
  readonly checkCapability?:
    | ((operation: JdeOperation<unknown, unknown>) => string | undefined)
    | undefined
  /** Optional per-call timeout in milliseconds. */
  readonly timeoutMs?: number | undefined
}

/**
 * Minimal session identity snapshot checked by `withIdentity` across `await` boundaries.
 *
 * @public
 */
export interface IdentitySnapshot {
  readonly userId: string
  readonly environment?: string | undefined
  readonly role?: string | undefined
  readonly roles?: readonly string[] | undefined
  readonly scopeKey?: string | undefined
}

/**
 * Options for `withIdentity`.
 *
 * @public
 */
export interface WithIdentityOptions<Identity extends IdentitySnapshot = IdentitySnapshot> {
  /** Reads the live identity before every dispatch (return `undefined` when signed out or expired). */
  readonly getCurrentIdentity: () => Identity | undefined
  /** Expected identity captured before the workflow started. */
  readonly expected: Identity
  /** Optional role required on every dispatched operation. */
  readonly requiredRole?: string | undefined
  /** Optional custom equality check between live and expected identity (defaults to `sameIdentitySnapshot`). */
  readonly isSameIdentity?: ((actual: Identity, expected: Identity) => boolean) | undefined
  /** Optional custom error when live identity is `undefined` (defaults to `AisSessionExpiredError`). */
  readonly expiredError?: (() => Error) | undefined
  /** Optional custom error when live identity differs from `expected`. */
  readonly mismatchError?: (() => Error) | undefined
  /** Optional custom error when `requiredRole` is absent from the live identity. */
  readonly missingRoleError?: (() => Error) | undefined
}

/**
 * A `JdeRequest` guarded by `withIdentity` that verifies live identity before every dispatch.
 *
 * @public
 */
export interface IdentityGuardedRequest extends JdeRequest {
  /** Synchronously re-verifies that the live identity still matches `expected` and holds `requiredRole`. */
  readonly assertCurrent: () => void
}

function orchestrationNameFromPath(
  path: `orchestrator/${string}` | `v3/orchestrator/${string}`,
): string {
  return path.replace(/^(?:v3\/)?orchestrator\//, '')
}

function assertCapabilities(
  operation: JdeOperation<unknown, unknown>,
  options: TypedSenderOptions,
): void {
  const required = options.requiredCapabilities
  if (required !== undefined && required.length > 0) {
    const available = new Set(options.capabilities ?? [])
    for (const cap of required) {
      if (!available.has(cap)) {
        throw new JdeConfigurationError(
          `Transport is missing required capability "${cap}" for "${operation.path}".`,
        )
      }
    }
  }
  if (options.checkCapability !== undefined) {
    const issue = options.checkCapability(operation)
    if (issue !== undefined) {
      throw new JdeConfigurationError(issue)
    }
  }
}

function serializePayload(payload: Record<string, unknown>): string {
  try {
    const serialized = JSON.stringify(payload)
    if (serialized?.startsWith('{')) {
      return serialized
    }
  } catch (cause) {
    throw new JdeConfigurationError('The operation inputs cannot be serialized.', { cause })
  }
  throw new JdeConfigurationError('The operation inputs must serialize to an object.')
}

function parseFrozenJson(serialized: string): unknown {
  return JSON.parse(serialized, (_key, value: unknown) =>
    typeof value === 'object' && value !== null ? Object.freeze(value) : value,
  )
}

function preparedPartialCommit<Input>(
  operation: JdeOperation<Input>,
  input: Input,
  serialized: string,
): PartialCommitEvidence | undefined {
  if (operation.effect !== 'mutation') {
    return undefined
  }
  const policy = operation.partialCommit
  if (typeof policy !== 'function') {
    return evaluatePartialCommit(policy, input)
  }
  // The predicate accepts the caller's input type. Trust its atomic verdict only if that
  // input, without the schema transformation, represents exactly the prepared transmission.
  try {
    const untransformed = encodeOperationInputs(
      {
        ...operation,
        inputs: {
          '~standard': { version: 1, vendor: 'identity', validate: (value) => ({ value }) },
        },
      },
      input,
    )
    if (JSON.stringify(untransformed) !== serialized) {
      return { partial: true }
    }
    return evaluatePartialCommit(policy, input)
  } catch (cause) {
    return { partial: true, cause }
  }
}

function assertBeforeInvoke(signal?: AbortSignalLike): void {
  if (signal?.aborted) {
    throw new JdeError('cancelled', { dispatch: 'not-sent', cause: signal.reason })
  }
}

function prepareHandoff(
  client: OrchestrationClient,
  deadline: ReturnType<typeof createDispatchDeadline>,
  signal?: AbortSignalLike,
  checkIdentity?: () => void,
): (() => void) | undefined {
  assertBeforeInvoke(signal)
  deadline.check()
  if (client.supportsDispatchBarrier !== true) {
    if (checkIdentity) {
      throw new JdeConfigurationError('This transport cannot verify identity at dispatch.')
    }
    // Without a barrier, invoke itself is the last point where we know nothing was sent.
    deadline.handOff()
    return undefined
  }
  return () => {
    assertBeforeInvoke(signal)
    deadline.check()
    checkIdentity?.()
    assertBeforeInvoke(signal)
    deadline.handOff()
  }
}

function raceWithAbort<T>(
  promise: Promise<T>,
  handedOff: () => boolean,
  signal?: AbortSignalLike,
): Promise<T> {
  if (signal === undefined) {
    return promise
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(
        new JdeError('cancelled', {
          dispatch: handedOff() ? 'sent' : 'not-sent',
          cause: signal.reason,
        }),
      )
    }
    signal.addEventListener?.('abort', onAbort, { once: true })
    if (signal.aborted) {
      onAbort()
    }
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener?.('abort', onAbort)
    })
  })
}

function rethrowAfterInvoke(cause: unknown): never {
  if (isJdeError(cause) && cause.code === 'cancelled' && cause.dispatch !== 'sent') {
    throw new JdeError('cancelled', { dispatch: 'sent', cause })
  }
  throw cause
}

function decodeOrThrow<Input, Output>(
  operation: JdeOperation<Input, Output>,
  raw: unknown,
  partialCommit: PartialCommitEvidence | undefined,
): Output {
  const decoded = decodeOperationResponse(operation, raw, partialCommit)
  if (decoded.outcome === 'confirmed') {
    return decoded.value
  }
  if (decoded.error.code === 'expired') {
    throw new AisSessionExpiredError(
      decoded.error.businessMessage ?? decoded.error.message,
      decoded.error.status,
    )
  }
  throw decoded.error
}

// Only senders that carry a check through to beforeSend can be identity guarded.
type BarrierSend = <Input, Output>(
  operation: JdeOperation<Input, Output>,
  inputs: Input,
  signal?: AbortSignalLike,
  checkIdentity?: () => void,
) => Promise<Output>

const barrierSenders = new WeakMap<JdeRequest, BarrierSend>()

/**
 * Wraps an `OrchestrationClient` into a typed `JdeRequest` enforcing pre-dispatch capability
 * checks, synchronous Standard Schema v1 input validation, payload byte limits (`fits()`), and
 * positive-evidence response decoding.
 *
 * @public
 */
export function createTypedSender(
  client: OrchestrationClient,
  options: TypedSenderOptions = {},
): JdeRequest {
  const requestBytesMax = options.requestBytesMax ?? DEFAULT_REQUEST_BYTES_MAX
  const metadataOverhead = options.metadataBytesOverhead ?? DEFAULT_METADATA_BYTES_OVERHEAD

  if (!Number.isInteger(requestBytesMax) || requestBytesMax <= 0) {
    throw new JdeConfigurationError('requestBytesMax must be a positive integer.')
  }
  if (!Number.isInteger(metadataOverhead) || metadataOverhead < 0) {
    throw new JdeConfigurationError('metadataBytesOverhead must be a nonnegative integer.')
  }

  const fits: JdeRequest['fits'] = (operation, inputs) => {
    try {
      const encoded = encodeOperationInputs(operation, inputs)
      return utf8ByteLength(serializePayload(encoded)) + metadataOverhead <= requestBytesMax
    } catch {
      return false
    }
  }

  const send: BarrierSend = async (operation, inputs, signal, checkIdentity) => {
    assertBeforeInvoke(signal)
    const orchName = orchestrationNameFromPath(operation.path)
    const deadline = createDispatchDeadline(orchName, options.timeoutMs)
    assertCapabilities(operation as JdeOperation<unknown, unknown>, options)
    const encoded = encodeOperationInputs(operation, inputs)
    const serialized = serializePayload(encoded)
    if (utf8ByteLength(serialized) + metadataOverhead > requestBytesMax) {
      throw new JdeConfigurationError(
        `Encoded inputs for "${operation.path}" exceed the ${requestBytesMax}-byte transport limit.`,
      )
    }
    const requiresByteLimit =
      operation.responseBytesMaxExplicit || operation.responseBytesMax !== RESPONSE_BYTES_MAX
    if (requiresByteLimit && client.supportsResponseByteLimit !== true) {
      throw new JdeConfigurationError(
        'This transport cannot enforce the operation response byte limit.',
      )
    }
    const version = operation.path.startsWith('v3/') ? 'v3' : undefined
    if (version && client.supportsOrchestrationVersion !== true) {
      throw new JdeConfigurationError('This transport cannot dispatch a versioned orchestration.')
    }
    const payload = parseFrozenJson(serialized) as Record<string, unknown>
    const partialCommit = preparedPartialCommit(operation, inputs, serialized)
    const beforeSend = prepareHandoff(client, deadline, signal, checkIdentity)
    let raw: unknown
    try {
      const invoked = client.invoke(orchName, payload, {
        beforeSend,
        orchestrationVersion: version,
        responseBytesMax: operation.responseBytesMax,
      })
      raw = await raceWithAbort(deadline.wait(invoked), deadline.handedOff, signal)
    } catch (cause) {
      if (deadline.handedOff()) {
        rethrowAfterInvoke(cause)
      }
      throw cause
    } finally {
      deadline.close()
    }
    return decodeOrThrow(operation, raw, partialCommit)
  }

  const request = Object.assign(send, { fits })
  barrierSenders.set(request, send)
  return request
}

function sameRoles(
  actual: readonly string[] | undefined,
  expected: readonly string[] | undefined,
): boolean {
  const a = new Set(actual ?? [])
  const e = new Set(expected ?? [])
  if (a.size !== e.size) {
    return false
  }
  for (const role of e) {
    if (!a.has(role)) {
      return false
    }
  }
  return true
}

/**
 * Default identity comparator checking `userId`, `environment`, `role`, `scopeKey`, and `roles`.
 *
 * @public
 */
export function sameIdentitySnapshot(
  actual: IdentitySnapshot,
  expected: IdentitySnapshot,
): boolean {
  return (
    actual.userId === expected.userId &&
    actual.environment === expected.environment &&
    actual.role === expected.role &&
    actual.scopeKey === expected.scopeKey &&
    sameRoles(actual.roles, expected.roles)
  )
}

function hasRequiredRole(identity: IdentitySnapshot, requiredRole: string): boolean {
  if (identity.role === requiredRole) {
    return true
  }
  return identity.roles?.includes(requiredRole) === true
}

function captureCustomComparison<Identity>(
  expected: Identity,
  compare: (actual: Identity, expected: Identity) => boolean,
): (actual: Identity) => boolean {
  try {
    const serialized = JSON.stringify(expected, (_key, value: unknown) => {
      if (
        value === null ||
        typeof value === 'string' ||
        typeof value === 'boolean' ||
        Number.isFinite(value) ||
        Array.isArray(value) ||
        Object.prototype.toString.call(value) === '[object Object]'
      ) {
        return value
      }
      throw new TypeError('Invalid JSON value in identity.')
    })
    const snapshot = parseFrozenJson(serialized) as Identity
    return (actual) => compare(actual, snapshot)
  } catch (cause) {
    throw new JdeConfigurationError(
      'Custom identity comparison requires a JSON-serializable identity.',
      {
        cause,
      },
    )
  }
}

/**
 * Guards a `JdeRequest` so every dispatch re-verifies the live identity before sending over the
 * wire — blocking cross-`await` session expiry, user/environment switches, or role revocation
 * with zero unintended dispatch.
 *
 * @public
 */
export function withIdentity<Identity extends IdentitySnapshot>(
  request: JdeRequest,
  options: WithIdentityOptions<Identity>,
): IdentityGuardedRequest {
  const expected = options.expected
  const customCompare = options.isSameIdentity
  const snapshot: IdentitySnapshot = {
    userId: expected.userId,
    environment: expected.environment,
    role: expected.role,
    scopeKey: expected.scopeKey,
    roles: expected.roles && [...expected.roles],
  }
  const matches =
    customCompare === undefined
      ? (actual: Identity) => sameIdentitySnapshot(actual, snapshot)
      : captureCustomComparison(expected, customCompare)

  const assertCurrent = (): void => {
    const actual = options.getCurrentIdentity()
    if (actual === undefined) {
      throw (
        options.expiredError?.() ??
        new AisSessionExpiredError(
          'Your EnterpriseOne session expired before the operation could be sent. Sign in again.',
          444,
        )
      )
    }
    if (!matches(actual)) {
      throw (
        options.mismatchError?.() ??
        new JdeError('credentials', {
          dispatch: 'not-sent',
          message: 'Active EnterpriseOne identity changed during the operation.',
        })
      )
    }
    if (options.requiredRole !== undefined && !hasRequiredRole(actual, options.requiredRole)) {
      throw (
        options.missingRoleError?.() ??
        new JdeError('credentials', {
          dispatch: 'not-sent',
          message: `EnterpriseOne role "${options.requiredRole}" is required for this operation.`,
        })
      )
    }
  }

  const send = barrierSenders.get(request)
  const guarded: BarrierSend = async (operation, inputs, signal, outerCheck) => {
    assertCurrent()
    if (!send) {
      throw new JdeConfigurationError('This sender cannot verify identity at dispatch.')
    }
    return send(operation, inputs, signal, () => {
      assertCurrent()
      outerCheck?.()
    })
  }

  const result = Object.assign(guarded, { fits: request.fits, assertCurrent })
  barrierSenders.set(result, guarded)
  return result
}
