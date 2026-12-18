const LOG_MESSAGE_CHARS_MAX = 500
const MAY_HAVE_RUN = 'The request may still have been processed by EnterpriseOne.'

const OUTCOME_UNKNOWN_BRAND: symbol = Symbol.for('@tamesystems/jde-ais/OutcomeUnknownError')
const ORCHESTRATION_TIMEOUT_BRAND: symbol = Symbol.for(
  '@tamesystems/jde-ais/OrchestrationTimeoutError',
)
const AIS_AUTH_ERROR_BRAND: symbol = Symbol.for('@tamesystems/jde-ais/AisAuthError')
const AIS_SESSION_EXPIRED_BRAND: symbol = Symbol.for('@tamesystems/jde-ais/AisSessionExpiredError')

function defineBrand(target: object, brand: symbol): void {
  Object.defineProperty(target, brand, {
    value: true,
    enumerable: false,
    configurable: false,
    writable: false,
  })
}

function hasBrand(value: unknown, brand: symbol): boolean {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  return Object.getOwnPropertyDescriptor(value, brand)?.value === true
}

/**
 * Extracts a safe human-readable error message from an unknown rejection value.
 *
 * @public
 */
export function errorMessage(error: unknown): string {
  try {
    if (typeof error === 'object' && error !== null && 'message' in error) {
      const message: unknown = error.message
      if (typeof message === 'string' && message !== '') {
        return message
      }
    }
    return 'Unknown error'
  } catch {
    // A rejection may be a proxy or expose a throwing getter.
    return 'Unknown error'
  }
}

function errorPrefix(error: unknown): string {
  try {
    const name = error instanceof Error ? error.name : undefined
    return typeof name === 'string' && name !== '' ? `${name}: ` : ''
  } catch {
    return ''
  }
}

/**
 * Formats a bounded single-line description (`Name: message`) safe for logs and diagnostics.
 *
 * @public
 */
export function describeError(error: unknown): string {
  return (errorPrefix(error) + errorMessage(error))
    .replaceAll(/[\r\n\u0085\u2028\u2029]+/g, ' ')
    .slice(0, LOG_MESSAGE_CHARS_MAX)
}

/**
 * Thrown when a request may have reached JD Edwards, but the transport cannot confirm whether
 * EnterpriseOne committed or rejected it (dropped connection, timeout, HTTP 5xx, unreadable body).
 *
 * @public
 */
export class OutcomeUnknownError extends Error {
  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'OutcomeUnknownError'
    defineBrand(this, OUTCOME_UNKNOWN_BRAND)
  }
}

/**
 * Cross-copy safe type guard for `OutcomeUnknownError`.
 *
 * @public
 */
export function isOutcomeUnknownError(value: unknown): value is OutcomeUnknownError {
  return hasBrand(value, OUTCOME_UNKNOWN_BRAND) || value instanceof OutcomeUnknownError
}

/**
 * Constructs an `OutcomeUnknownError` combining a specific `problem` description with the
 * standard EnterpriseOne ambiguity notice.
 *
 * @public
 */
export function outcomeUnknown(problem: string, cause?: unknown): OutcomeUnknownError {
  return new OutcomeUnknownError(`${problem} ${MAY_HAVE_RUN}`, { cause })
}

/**
 * Thrown when an orchestration or AIS service call exceeds its deadline without a reply.
 * Extends `OutcomeUnknownError` because EnterpriseOne may still complete the request.
 *
 * @public
 */
export class OrchestrationTimeoutError extends OutcomeUnknownError {
  readonly orchestration: string
  readonly timeoutMs: number

  constructor(orchestration: string, timeoutMs: number) {
    const seconds = Math.round(timeoutMs / 1000)
    super(`No response from ${orchestration} after ${seconds} seconds. ${MAY_HAVE_RUN}`)
    this.name = 'OrchestrationTimeoutError'
    this.orchestration = orchestration
    this.timeoutMs = timeoutMs
    defineBrand(this, ORCHESTRATION_TIMEOUT_BRAND)
  }
}

/**
 * Cross-copy safe type guard for `OrchestrationTimeoutError`.
 *
 * @public
 */
export function isOrchestrationTimeoutError(value: unknown): value is OrchestrationTimeoutError {
  return hasBrand(value, ORCHESTRATION_TIMEOUT_BRAND) || value instanceof OrchestrationTimeoutError
}

/**
 * Error category codes for AIS authentication and token lifecycle failures.
 *
 * @public
 */
export type AisAuthErrorCode =
  | 'configuration'
  | 'credentials'
  | 'expired'
  | 'network'
  | 'protocol'
  | 'cancelled'

/**
 * Whether an authentication request left the client before failing.
 *
 * @public
 */
export type AisDispatchState = 'not-sent' | 'sent'

/**
 * Metadata attached to an `AisAuthError`.
 *
 * @public
 */
export interface AisAuthErrorDetails {
  readonly dispatch: AisDispatchState
  readonly status?: number | undefined
  readonly cause?: unknown
}

/**
 * Cross-copy branded error for AIS authentication and token lifecycle failures.
 *
 * @public
 */
export class AisAuthError extends Error {
  readonly code: AisAuthErrorCode
  readonly dispatch: AisDispatchState
  readonly status: number | undefined

  constructor(code: AisAuthErrorCode, message: string, details: AisAuthErrorDetails) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause })
    this.name = 'AisAuthError'
    this.code = code
    this.dispatch = details.dispatch
    this.status = details.status
    defineBrand(this, AIS_AUTH_ERROR_BRAND)
  }
}

/**
 * Cross-copy safe type guard for `AisAuthError`.
 *
 * @public
 */
export function isAisAuthError(value: unknown): value is AisAuthError {
  return hasBrand(value, AIS_AUTH_ERROR_BRAND) || value instanceof AisAuthError
}

/**
 * Thrown when AIS explicitly rejects a session token (HTTP 444 / 401 or invalid-token envelope).
 * Never extends `OutcomeUnknownError`. Sets `dispatch: 'not-sent'` when rejected at the AIS HTTP
 * auth filter (`status === 444 || status === 401`) before orchestration execution, and `'sent'`
 * when the expired-token envelope arrived on an HTTP 200 or unknown-status reply.
 *
 * @public
 */
export class AisSessionExpiredError extends AisAuthError {
  constructor(
    message = 'Your EnterpriseOne session expired. Sign in again to continue.',
    status?: number,
  ) {
    const dispatch: AisDispatchState = status === 444 || status === 401 ? 'not-sent' : 'sent'
    super('expired', message, { dispatch, status })
    this.name = 'AisSessionExpiredError'
    defineBrand(this, AIS_SESSION_EXPIRED_BRAND)
  }
}

/**
 * Cross-copy safe type guard for `AisSessionExpiredError`.
 *
 * @public
 */
export function isAisSessionExpiredError(value: unknown): value is AisSessionExpiredError {
  return hasBrand(value, AIS_SESSION_EXPIRED_BRAND) || value instanceof AisSessionExpiredError
}
