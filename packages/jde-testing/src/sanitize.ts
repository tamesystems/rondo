import {
  classifyMutationOutcome,
  type JdeMutationOutcomeStatus,
  type JdeReplyPolicy,
  type JdeReplyStatus,
} from '@tamesystems/jde-wire'

/**
 * Capture environment union of allowed JD Edwards capture environment labels.
 *
 * @public
 */
export type CaptureEnvironment =
  | 'STAGING'
  | 'JDV920'
  | 'PY920'
  | 'DV920'
  | 'JPS920'
  | 'JPD920'
  | 'SYNTHETIC'

/**
 * Capture kind union of allowed fixture capture categories.
 *
 * @public
 */
export type CaptureKind = 'ordinary' | 'grouped' | 'read' | 'mutation'

/**
 * Allowed JD Edwards capture environment labels for saved fixture envelopes.
 *
 * @public
 */
export const CAPTURE_ENVIRONMENTS: readonly CaptureEnvironment[] = [
  'STAGING',
  'JDV920',
  'PY920',
  'DV920',
  'JPS920',
  'JPD920',
  'SYNTHETIC',
] as const

/**
 * Allowed fixture capture kinds.
 *
 * @public
 */
export const CAPTURE_KINDS: readonly CaptureKind[] = [
  'ordinary',
  'grouped',
  'read',
  'mutation',
] as const

/**
 * Allowed expected settlement outcomes for captured JDE fixtures (aligned with
 * `@tamesystems/jde-wire` `JdeMutationOutcomeStatus`).
 *
 * @public
 */
export const CAPTURE_OUTCOMES: readonly JdeMutationOutcomeStatus[] = [
  'confirmed',
  'rejected',
  'uncertain',
] as const

const REPLY_STATUSES: readonly JdeReplyStatus[] = ['ok', 'warning', 'error', 'expired', 'invalid']

/**
 * Expected settlement outcome union aligned with `@tamesystems/jde-wire` `JdeMutationOutcomeStatus`.
 *
 * @public
 */
export type CaptureOutcome = JdeMutationOutcomeStatus

/**
 * Standardized sanitized JD Edwards fixture envelope saved to disk and verified for drift.
 *
 * @public
 */
export interface CapturedFixture {
  readonly page: string
  readonly orchestration: string
  readonly kind: CaptureKind
  readonly expected: CaptureOutcome
  readonly expectedReplyStatus?: JdeReplyStatus | undefined
  readonly status: number
  readonly capturedAt: string
  readonly environment: CaptureEnvironment
  readonly response: unknown
}

/**
 * Inputs to `buildCapturedFixture`.
 *
 * @public
 */
export interface CapturedFixtureOptions {
  readonly page: string
  readonly orchestration: string
  readonly environment: CaptureEnvironment
  readonly kind?: CaptureKind | undefined
  readonly status?: number | undefined
  readonly response: unknown
  readonly capturedAt?: string | undefined
  readonly policy?: JdeReplyPolicy | undefined
}

/**
 * Result of validating an untrusted JSON object against the `CapturedFixture` envelope contract.
 *
 * @public
 */
export type FixtureValidationResult =
  | { readonly valid: true; readonly fixture: CapturedFixture }
  | { readonly valid: false; readonly errors: readonly string[] }

/**
 * Classification result produced by `classifyFixtureReply` using `@tamesystems/jde-wire`.
 *
 * @public
 */
export interface FixtureClassification {
  readonly outcome: CaptureOutcome
  readonly replyStatus: JdeReplyStatus
  readonly message?: string | undefined
  readonly domainCode?: string | undefined
  readonly rawSummary: string
}

const SENSITIVE_KEY_RE =
  /(?:PASSWORD|PASSWD|SECRET|PSTOKEN|TOKEN|AUTHORIZATION|COOKIE|SETCOOKIE|APIKEY|CREDENTIAL|PRIVATEKEY|USERNAME|USERID|WORKSTNID|WORKSTATION(?:ID)?|CLOCK(?:NO|NUM(?:BER)?)|EMPLOYEE(?:ID|NUMBER|NUM)?|EMPID|EMAIL|DEVICENAME|ADDRESSNUMBER|ABNUMBER|AN8|SSN|ALPH|TORG|USER|UPMJ|JASHOST|DEFAULTJASSERVER|HOSTNAME|SERVERHOST|EXEHOST)$/i

const EXACT_SENSITIVE_KEY_RE = /^(?:RID|JOBN)$/i

const PRIVATE_TEXT_RE =
  /\b(?:(?:Bearer|Basic)\s+\S+|eyJ[\w-]+\.[\w-]+\.[\w-]+|PS_TOKEN\s*[:=]\s*[^,;&\s"']+|(?:Authorization\s*:\s*[^\r\n;]+|(?:Cookie|Set-Cookie)\s*:\s*[^\r\n]+)|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?<![?&])(?:user(?:name|[ _]id)?|clock(?:[ _]number)?|employee(?:[ _]id)?|password|passwd|ps_token|access[ _-]?token|refresh[ _-]?token|id[ _-]?token|api[ _-]?key|token|secret)\s*[:=#]\s*[^,;&\s"']+)/gi

const URL_ORIGIN_RE = /\bhttps?:\/\/(?!ais\.example\.com(?![A-Za-z0-9.-]))[^/\s"']+/gi
const URL_QUERY_SECRET_RE =
  /([?&](?:token|ps_token|access_token|refresh_token|id_token|deviceName|password|secret|api_key|rid)=)[^&#\s"']+/gi
const HOSTNAME_RE = /\b(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}\b/g

const SANITIZE_DEPTH_MAX = 32

function isSensitiveKey(name: string): boolean {
  const normalized = name.replace(/\s*\[[^\]]+\]\s*$/, '').replaceAll(/[^a-z0-9]/gi, '')
  return EXACT_SENSITIVE_KEY_RE.test(normalized) || SENSITIVE_KEY_RE.test(normalized)
}

function redactValue(entry: unknown): unknown {
  return typeof entry === 'number' ? 0 : '[REDACTED]'
}

function redactHostname(match: string): string {
  return match.toLowerCase() === 'ais.example.com' ? match : '[REDACTED]'
}

function sanitizeString(text: string): string {
  return text
    .replaceAll(URL_QUERY_SECRET_RE, '$1[REDACTED]')
    .replaceAll(URL_ORIGIN_RE, 'https://ais.example.com')
    .replaceAll(PRIVATE_TEXT_RE, '[REDACTED]')
    .replaceAll(HOSTNAME_RE, redactHostname)
}

function sanitizeRecord(
  record: Record<string, unknown>,
  seen: WeakSet<object>,
  depth: number,
): Record<string, unknown> {
  const isSensitiveTuple = typeof record['name'] === 'string' && isSensitiveKey(record['name'])
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(record)) {
    const entry: unknown = Object.getOwnPropertyDescriptor(record, key)?.value
    Object.defineProperty(out, key, {
      value:
        isSensitiveKey(key) || (isSensitiveTuple && key === 'value')
          ? redactValue(entry)
          : sanitizeNode(entry, seen, depth + 1),
      enumerable: true,
      configurable: true,
      writable: true,
    })
  }
  return out
}

function sanitizeNode(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (typeof value === 'string') {
    return sanitizeString(value)
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  if (depth >= SANITIZE_DEPTH_MAX) {
    return '[REDACTED_DEPTH]'
  }
  if (seen.has(value)) {
    return '[Circular]'
  }
  seen.add(value)
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeNode(item, seen, depth + 1))
  }
  return sanitizeRecord(value as Record<string, unknown>, seen, depth)
}

/**
 * Deterministically strips secrets, tokens (`PS_TOKEN`, JWTs, Bearer/Basic auth), passwords,
 * cookies, emails, auth headers, private URL origins, and personal JDE identifiers from a
 * captured payload while preserving wire structure for replayable contract tests.
 *
 * @public
 */
export function sanitizeCapturedPayload(value: unknown): unknown {
  return sanitizeNode(value, new WeakSet<object>(), 0)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
}

function validateFixtureStringFields(record: Record<string, unknown>, errors: string[]): void {
  if (typeof record['page'] !== 'string' || record['page'].trim() === '') {
    errors.push('page must be a non-empty string')
  }
  if (typeof record['orchestration'] !== 'string' || record['orchestration'].trim() === '') {
    errors.push('orchestration must be a non-empty string')
  }
  if (!isOneOf(record['kind'], CAPTURE_KINDS)) {
    errors.push(`kind must be one of: ${CAPTURE_KINDS.join(', ')}`)
  }
  if (!isOneOf(record['expected'], CAPTURE_OUTCOMES)) {
    errors.push(`expected must be one of: ${CAPTURE_OUTCOMES.join(', ')}`)
  }
  if (!isOneOf(record['environment'], CAPTURE_ENVIRONMENTS)) {
    errors.push(`environment must be one of: ${CAPTURE_ENVIRONMENTS.join(', ')}`)
  }
}

function validateFixtureMetadataFields(record: Record<string, unknown>, errors: string[]): void {
  const status = record['status']
  if (typeof status !== 'number' || !Number.isInteger(status) || status < 100 || status > 599) {
    errors.push('status must be an HTTP status integer between 100 and 599')
  }
  const capturedAt = record['capturedAt']
  if (typeof capturedAt !== 'string' || Number.isNaN(Date.parse(capturedAt))) {
    errors.push('capturedAt must be a valid ISO-8601 timestamp')
  }
  const expectedReplyStatus = record['expectedReplyStatus']
  if (expectedReplyStatus !== undefined && !isOneOf(expectedReplyStatus, REPLY_STATUSES)) {
    errors.push(`expectedReplyStatus must be one of: ${REPLY_STATUSES.join(', ')}`)
  }
  if (!Object.hasOwn(record, 'response')) {
    errors.push('response field is required')
  }
}

/**
 * Validates an untrusted value against the `CapturedFixture` envelope contract without relying
 * on third-party schema libraries.
 *
 * @public
 */
export function validateFixtureEnvelope(raw: unknown): FixtureValidationResult {
  if (!isPlainObject(raw)) {
    return { valid: false, errors: ['fixture envelope must be a JSON object'] }
  }
  const errors: string[] = []
  validateFixtureStringFields(raw, errors)
  validateFixtureMetadataFields(raw, errors)
  if (errors.length > 0) {
    return { valid: false, errors }
  }
  const expectedReplyStatus = raw['expectedReplyStatus'] as JdeReplyStatus | undefined
  const fixture: CapturedFixture = {
    page: raw['page'] as string,
    orchestration: raw['orchestration'] as string,
    kind: raw['kind'] as CaptureKind,
    expected: raw['expected'] as CaptureOutcome,
    ...(expectedReplyStatus === undefined ? {} : { expectedReplyStatus }),
    status: raw['status'] as number,
    capturedAt: raw['capturedAt'] as string,
    environment: raw['environment'] as CaptureEnvironment,
    response: Object.getOwnPropertyDescriptor(raw, 'response')?.value,
  }
  return { valid: true, fixture }
}

/**
 * Classifies a captured or synthetic JD Edwards fixture using `@tamesystems/jde-wire`'s
 * `classifyMutationOutcome` and `classifyReply` semantics alongside HTTP transport status.
 *
 * @public
 */
export function classifyFixtureReply(
  fixture: Pick<CapturedFixture, 'response' | 'status'> & {
    readonly kind?: CaptureKind | undefined
  },
  policy: JdeReplyPolicy = {},
): FixtureClassification {
  const classified = classifyMutationOutcome(fixture.response, policy)
  const shared = {
    ...(classified.message !== undefined ? { message: classified.message } : {}),
    ...(classified.domainCode !== undefined ? { domainCode: classified.domainCode } : {}),
    rawSummary: classified.rawSummary,
  }
  if (fixture.status === 444) {
    return { outcome: 'uncertain', replyStatus: 'expired', ...shared }
  }
  if (fixture.status >= 500) {
    const replyStatus: JdeReplyStatus =
      classified.replyStatus === 'ok' ? 'error' : classified.replyStatus
    return { outcome: 'uncertain', replyStatus, ...shared }
  }
  if (fixture.status >= 400) {
    if (classified.replyStatus === 'expired') {
      return { outcome: 'uncertain', replyStatus: 'expired', ...shared }
    }
    const replyStatus: JdeReplyStatus =
      classified.replyStatus === 'ok' ? 'error' : classified.replyStatus
    return { outcome: 'rejected', replyStatus, ...shared }
  }
  return {
    outcome: classified.outcome,
    replyStatus: classified.replyStatus,
    ...shared,
  }
}

/**
 * Sanitizes a raw captured JD Edwards reply and constructs a validated `CapturedFixture`
 * stamped with `@tamesystems/jde-wire`'s expected classification.
 *
 * @public
 */
export function buildCapturedFixture(options: CapturedFixtureOptions): CapturedFixture {
  const kind = options.kind ?? 'ordinary'
  const status = options.status ?? 200
  const response = sanitizeCapturedPayload(options.response)
  const classified = classifyFixtureReply({ response, status, kind }, options.policy)
  return {
    page: options.page,
    orchestration: options.orchestration,
    kind,
    expected: classified.outcome,
    expectedReplyStatus: classified.replyStatus,
    status,
    capturedAt: options.capturedAt ?? new Date().toISOString(),
    environment: options.environment,
    response,
  }
}

function cleanSlug(value: string): string {
  return value
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
}

/**
 * Computes a deterministic, filesystem-safe filename for a `CapturedFixture`.
 *
 * @public
 */
export function fixtureFilename(
  fixture: Pick<CapturedFixture, 'page' | 'orchestration' | 'kind' | 'expected'>,
): string {
  return `${cleanSlug(fixture.page)}--${cleanSlug(fixture.orchestration)}--${fixture.kind}--${fixture.expected}.json`
}
