import { ownEnumerableKeys } from './inspection-budget.ts'

/**
 * Canonical replacement token emitted whenever sensitive material is redacted from diagnostics.
 *
 * @public
 */
export const REDACTED_VALUE = '[REDACTED]'

/**
 * Opaque wrapper for secret strings that never serializes or coerces to plaintext accidentally.
 * Callers must explicitly invoke `exposeSecret()` at the sole transport/crypto boundary.
 *
 * @public
 */
export interface SecretString {
  exposeSecret(): string
  toString(): string
  toJSON(): string
  valueOf(): string
  [Symbol.toPrimitive](): string
}

/**
 * Wraps a secret string in an opaque container whose stringification and JSON serialization
 * always produce `[REDACTED]`.
 *
 * @public
 */
export function createSecretString(value: string): SecretString {
  return Object.freeze({
    exposeSecret: () => value,
    toString: () => REDACTED_VALUE,
    toJSON: () => REDACTED_VALUE,
    valueOf: () => REDACTED_VALUE,
    [Symbol.toPrimitive]: () => REDACTED_VALUE,
  })
}

const SAFE_EXACT_KEYS: ReadonlySet<string> = new Set(['tokenprojectname', 'tokenproject'])

const SENSITIVE_FIELD_KEY_RE =
  /(?:password|passwd|secret|pstoken|accesstoken|refreshtoken|idtoken|sessiontoken|authtoken|jdetoken|jdeaisauth|apikey|privatekey|signingkey|accesskey|clientsecret|authorization|setcookie|cookie|credential|bearer|privatepem|signingpem)$/i

const SENSITIVE_EXACT_KEY_RE = /^(?:token|pwd|pat|auth|jwt|key)$/i

const PEM_MARKER_RE = /-----(BEGIN|END) [A-Z0-9 ]*PRIVATE KEY-----/g

/** Pair the first open marker with the next end without rescanning an unterminated suffix. */
function redactPrivateKeys(text: string): string {
  let start: number | undefined
  let cursor = 0
  let out = ''
  for (const marker of text.matchAll(PEM_MARKER_RE)) {
    if (marker[1] === 'BEGIN') {
      start ??= marker.index
    } else if (start !== undefined) {
      out += text.slice(cursor, start) + REDACTED_VALUE
      cursor = marker.index + marker[0].length
      start = undefined
    }
  }
  return out + text.slice(cursor)
}

const AUTH_HEADER_RE =
  /\b(Authorization|Proxy-Authorization|jde-AIS-Auth|Cookie|Set-Cookie|X-API-Key)\s*:\s*[^\r\n;]+/gi

const AUTH_SCHEME_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi

const JWT_RE = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g

const PROVIDER_TOKEN_RE =
  /\b(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16})\b/g

const URL_USERINFO_RE = /\b(https?:\/\/)([^/\s:@"'`]+):([^/\s@"'`]+)@/gi

const URL_QUERY_SECRET_RE =
  /([?&](?:token|ps_?token|access_?token|refresh_?token|id_?token|jde-?ais-?auth|password|passwd|secret|api_?key|client_?secret|private_?key|authorization|code|rid)=)(?:\[REDACTED\]|[^&#\s"'`]+)/gi

const QUOTED_SECRET_KV_RE =
  /("(?:[^"\\]*(?:password|passwd|secret|ps_?token|access_?token|refresh_?token|id_?token|jde-?ais-?auth|api_?key|private_?key|client_?secret|authorization|cookie|credential|token))"\s*:\s*")([^"\\]*)(")/gi

const NAME_VALUE_RE = /("name"\s*:\s*"([^"\\]*)"\s*,\s*"value"\s*:\s*")(?:[^"\\]|\\.)*"/gi

// A comma inside an unquoted value is sensitive unless it separates fields or ends the word.
const PLAIN_SECRET_KV_RE =
  /\b(password|passwd|ps_?token|access_?token|refresh_?token|id_?token|session_?token|jde-?ais-?auth|api_?key|client_?secret|private_?key|secret|token)(\s*[:=]\s*)(\[REDACTED\]|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?:[^,\s;&"'`}\]]|,(?!\s|$|[\w.-]+\s*[:=]))+)/gi

const REDACT_DEPTH_MAX = 24
const KNOWN_SECRET_MIN_LEN = 6

/**
 * Returns true when an object property or input field name denotes credential or secret material.
 *
 * @public
 */
export function isSensitiveFieldKey(key: string): boolean {
  const normalized = key
    .replace(/\s*\[[^\]]+\]\s*$/, '')
    .replaceAll(/[^a-z0-9]/gi, '')
    .toLowerCase()
  if (normalized === '' || SAFE_EXACT_KEYS.has(normalized)) {
    return false
  }
  return SENSITIVE_EXACT_KEY_RE.test(normalized) || SENSITIVE_FIELD_KEY_RE.test(normalized)
}

function replaceKnownSecrets(text: string, knownSecrets: readonly string[] | undefined): string {
  if (!knownSecrets || knownSecrets.length === 0) {
    return text
  }
  let out = text
  for (const secret of knownSecrets) {
    if (secret.length >= KNOWN_SECRET_MIN_LEN && out.includes(secret)) {
      out = out.replaceAll(secret, REDACTED_VALUE)
    }
  }
  return out
}

function replaceQuotedSecret(
  _match: string,
  prefix: string,
  value: string,
  suffix: string,
): string {
  if (value === REDACTED_VALUE || prefix.toLowerCase().includes('tokenproject')) {
    return `${prefix}${value}${suffix}`
  }
  return `${prefix}${REDACTED_VALUE}${suffix}`
}

function replacePlainSecret(_match: string, key: string, sep: string, value: string): string {
  if (
    value === REDACTED_VALUE ||
    (key.toLowerCase() === 'token' &&
      /^(?:expired|invalid|missing|required|valid|none|null|undefined)$/i.test(value))
  ) {
    return `${key}${sep}${value}`
  }
  const quote = value.startsWith('"') || value.startsWith("'") ? value[0] : ''
  return `${key}${sep}${quote}${REDACTED_VALUE}${quote}`
}

/**
 * Deterministically scrubs inline credentials, JWTs, `PS_TOKEN`, Bearer/Basic auth headers,
 * PEM private keys, embedded URL credentials/query secrets, and optional known session secrets
 * from free-form text while keeping operational diagnostics readable.
 *
 * @public
 */
export function redactInlineSecrets(text: string, knownSecrets?: readonly string[]): string {
  if (text === '') {
    return text
  }
  let out = replaceKnownSecrets(text, knownSecrets)
  out = redactPrivateKeys(out)
  out = out.replaceAll(NAME_VALUE_RE, (match, prefix: string, name: string) =>
    isSensitiveFieldKey(name) ? `${prefix}${REDACTED_VALUE}"` : match,
  )
  out = out.replaceAll(AUTH_HEADER_RE, `$1: ${REDACTED_VALUE}`)
  out = out.replaceAll(URL_USERINFO_RE, `$1${REDACTED_VALUE}:${REDACTED_VALUE}@`)
  out = out.replaceAll(URL_QUERY_SECRET_RE, `$1${REDACTED_VALUE}`)
  out = out.replaceAll(AUTH_SCHEME_RE, `$1 ${REDACTED_VALUE}`)
  out = out.replaceAll(JWT_RE, REDACTED_VALUE)
  out = out.replaceAll(PROVIDER_TOKEN_RE, REDACTED_VALUE)
  out = out.replaceAll(QUOTED_SECRET_KV_RE, replaceQuotedSecret)
  out = out.replaceAll(PLAIN_SECRET_KV_RE, replacePlainSecret)
  return out
}

/**
 * Options for `redactDiagnosticValue`.
 *
 * @public
 */
export interface RedactDiagnosticOptions {
  readonly knownSecrets?: readonly string[] | undefined
  readonly maxDepth?: number | undefined
}

function redactRecord(
  record: Record<string, unknown>,
  seen: Set<object>,
  depth: number,
  maxDepth: number,
  knownSecrets?: readonly string[],
): Record<string, unknown> {
  const nameVal: unknown = Object.getOwnPropertyDescriptor(record, 'name')?.value
  const isSensitiveTuple = typeof nameVal === 'string' && isSensitiveFieldKey(nameVal)
  const out: Record<string, unknown> = {}
  for (const key of ownEnumerableKeys(record)) {
    const val: unknown = Object.getOwnPropertyDescriptor(record, key)?.value
    if (isSensitiveFieldKey(key) || (isSensitiveTuple && key === 'value')) {
      out[key] = REDACTED_VALUE
    } else {
      out[key] = redactNode(val, seen, depth + 1, maxDepth, knownSecrets)
    }
  }
  return out
}

function redactNode(
  value: unknown,
  seen: Set<object>,
  depth: number,
  maxDepth: number,
  knownSecrets?: readonly string[],
): unknown {
  if (typeof value === 'string') {
    return redactInlineSecrets(value, knownSecrets)
  }
  if (value === null || typeof value !== 'object') {
    return value
  }
  if (depth >= maxDepth) {
    return '[Truncated]'
  }
  if (seen.has(value)) {
    return '[Circular]'
  }
  seen.add(value)
  if (Array.isArray(value)) {
    return value.map((item) => redactNode(item, seen, depth + 1, maxDepth, knownSecrets))
  }
  return redactRecord(value as Record<string, unknown>, seen, depth, maxDepth, knownSecrets)
}

/**
 * Recursively redacts sensitive keys, `{ name, value }` credential tuples, and inline secrets
 * from arbitrary diagnostic values (objects, arrays, and strings).
 *
 * @public
 */
export function redactDiagnosticValue(value: unknown, options?: RedactDiagnosticOptions): unknown {
  const maxDepth = options?.maxDepth ?? REDACT_DEPTH_MAX
  return redactNode(value, new Set<object>(), 0, maxDepth, options?.knownSecrets)
}

/**
 * Produces a deterministic, non-reversible keyed pseudonym for a low-entropy identifier
 * (such as a handheld `deviceId`) so diagnostics correlate devices without emitting raw IDs.
 *
 * @public
 */
export function pseudonymizeIdentifier(value: string, salt: string, prefix = 'id'): string {
  const input = `${salt}\0${value.trim()}`
  let h1 = 0xcbf29ce484222325n
  let h2 = 0x84222325cbf29ce4n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (let i = 0; i < input.length; i += 1) {
    const code = BigInt(input.charCodeAt(i))
    h1 = ((h1 ^ code) * prime) & mask
    h2 = ((h2 ^ (code + BigInt(i * 31 + 17))) * prime) & mask
  }
  const hex = `${h1.toString(16).padStart(16, '0')}${h2.toString(16).padStart(16, '0')}`.slice(
    0,
    16,
  )
  return `${prefix}-${hex}`
}
