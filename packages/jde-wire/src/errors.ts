/**
 * Controlled error categories produced at the JD Edwards wire boundary.
 *
 * @public
 */
export type JdeErrorCode =
  | 'configuration'
  | 'credentials'
  | 'expired'
  | 'network'
  | 'protocol'
  | 'cancelled'
  | 'rejected'
  | 'uncertain'
  | 'domain'

/**
 * Whether a request may have been dispatched to JD Edwards before failing.
 *
 * @public
 */
export type JdeDispatchState = 'sent' | 'not-sent'

/**
 * Optional metadata attached to a {@link JdeError}.
 *
 * @public
 */
export interface JdeErrorOptions {
  readonly message?: string | undefined
  readonly dispatch?: JdeDispatchState | undefined
  readonly status?: number | undefined
  readonly businessMessage?: string | undefined
  readonly domainCode?: string | undefined
  readonly cause?: unknown
}

const JDE_ERROR_BRAND: symbol = Symbol.for('@tamesystems/jde-wire/JdeError')
const JDE_CONFIG_ERROR_BRAND: symbol = Symbol.for('@tamesystems/jde-wire/JdeConfigurationError')

const DEFAULT_MESSAGES: Readonly<Record<JdeErrorCode, string>> = {
  configuration: 'JD Edwards operation or endpoint configuration is invalid.',
  credentials: 'JD Edwards did not accept the provided credentials.',
  expired: 'The JD Edwards session has expired.',
  network: 'Unable to reach JD Edwards over the network.',
  protocol: 'JD Edwards returned an unexpected or unreadable response.',
  cancelled: 'The JD Edwards request was cancelled.',
  rejected: 'JD Edwards rejected the request.',
  uncertain: 'JD Edwards did not confirm the request outcome.',
  domain: 'JD Edwards reported a domain error.',
}

function defaultDispatchFor(code: JdeErrorCode): JdeDispatchState {
  if (code === 'uncertain') {
    return 'sent'
  }
  return 'not-sent'
}

/**
 * Cross-copy branded error thrown or returned at the JD Edwards wire boundary.
 *
 * @public
 */
export class JdeError extends Error {
  readonly code: JdeErrorCode
  readonly dispatch: JdeDispatchState
  readonly status?: number | undefined
  readonly businessMessage?: string | undefined
  readonly domainCode?: string | undefined

  constructor(code: JdeErrorCode, options: JdeErrorOptions = {}) {
    const message = options.message ?? DEFAULT_MESSAGES[code]
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'JdeError'
    this.code = code
    this.dispatch = options.dispatch ?? defaultDispatchFor(code)
    if (options.status !== undefined) {
      this.status = options.status
    }
    if (options.businessMessage !== undefined) {
      this.businessMessage = options.businessMessage
    }
    if (options.domainCode !== undefined) {
      this.domainCode = options.domainCode
    }
    Object.defineProperty(this, JDE_ERROR_BRAND, {
      value: true,
      enumerable: false,
      configurable: false,
      writable: false,
    })
  }
}

/**
 * Configuration or pre-dispatch contract error (always `code: 'configuration'`, `dispatch: 'not-sent'`).
 *
 * @public
 */
export class JdeConfigurationError extends JdeError {
  override readonly code = 'configuration' as const
  override readonly dispatch = 'not-sent' as const

  constructor(message: string, options: Omit<JdeErrorOptions, 'message' | 'dispatch'> = {}) {
    super('configuration', {
      ...options,
      message,
      dispatch: 'not-sent',
    })
    this.name = 'JdeConfigurationError'
    Object.defineProperty(this, JDE_CONFIG_ERROR_BRAND, {
      value: true,
      enumerable: false,
      configurable: false,
      writable: false,
    })
  }
}

/**
 * Cross-copy safe type guard for {@link JdeError}.
 *
 * @public
 */
export function isJdeError(value: unknown): value is JdeError {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  return Object.getOwnPropertyDescriptor(value, JDE_ERROR_BRAND)?.value === true
}

/**
 * Cross-copy safe type guard for {@link JdeConfigurationError}.
 *
 * @public
 */
export function isJdeConfigurationError(value: unknown): value is JdeConfigurationError {
  if (!isJdeError(value)) {
    return false
  }
  return Object.getOwnPropertyDescriptor(value, JDE_CONFIG_ERROR_BRAND)?.value === true
}
