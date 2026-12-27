import {
  isSensitiveFieldKey,
  JdeConfigurationError,
  REDACTED_VALUE,
  redactDiagnosticValue,
  redactInlineSecrets,
} from '@tamesystems/jde-wire'

// GC-11.3 (SOL-06 / M8): Information-Flow Control (IFC) `SecretBox`, allowlist `serializeSafe`,
// and Non-Interference contract verification helper.

const SECRET_BOX_STORE = new WeakMap<object, string>()
const SECRET_BOX_BRAND: unique symbol = Symbol('rondo.SecretBox')

export type AuthSinkTag =
  | 'ais-auth-header'
  | 'oidc-token-exchange'
  | 'portal-hmac-sign'
  | 'ed25519-sign'

const ALLOWED_AUTH_SINKS: ReadonlySet<string> = new Set<AuthSinkTag>([
  'ais-auth-header',
  'oidc-token-exchange',
  'portal-hmac-sign',
  'ed25519-sign',
])

/**
 * Opaque secret container that stores raw secret bytes ONLY in a module-private `WeakMap`.
 * Serialization (`JSON.stringify`), stringification, and inspection always yield `'[REDACTED]'`.
 */
export interface SecretBox {
  readonly [SECRET_BOX_BRAND]: true
  readonly label: string
  toJSON(): string
  toString(): string
}

/** Wraps a raw secret in an opaque `SecretBox` that cannot leak through JSON or string coercion. */
export function createSecretBox(secret: string, label = 'secret'): SecretBox {
  if (typeof secret !== 'string' || secret === '') {
    throw new JdeConfigurationError('createSecretBox requires a non-empty secret string.', {
      domainCode: 'INVALID_SECRET_BOX',
    })
  }
  const cleanLabel = label.trim() || 'secret'
  const box: SecretBox = Object.freeze({
    [SECRET_BOX_BRAND]: true as const,
    label: cleanLabel,
    toJSON: () => REDACTED_VALUE,
    toString: () => REDACTED_VALUE,
    [Symbol.toPrimitive]: () => REDACTED_VALUE,
  }) as SecretBox
  SECRET_BOX_STORE.set(box, secret)
  return box
}

/** True only for genuine `SecretBox` instances created by `createSecretBox`. */
export function isSecretBox(value: unknown): value is SecretBox {
  return typeof value === 'object' && value !== null && SECRET_BOX_STORE.has(value)
}

/**
 * Unboxes a `SecretBox` strictly at an allowlisted `AuthSinkTag` boundary.
 * Rejects forged objects or unapproved sink identifiers fail-closed.
 */
export function unboxSecret(box: SecretBox, sink: AuthSinkTag): string {
  if (!ALLOWED_AUTH_SINKS.has(sink)) {
    throw new JdeConfigurationError(
      `Secret unboxing refused for unapproved sink "${String(sink)}".`,
      {
        domainCode: 'SECRET_SINK_DENIED',
      },
    )
  }
  const raw = SECRET_BOX_STORE.get(box)
  if (raw === undefined) {
    throw new JdeConfigurationError('Invalid or forged SecretBox cannot be unboxed.', {
      domainCode: 'INVALID_SECRET_BOX',
    })
  }
  return raw
}

const SENSITIVE_QUERY_PARAM_RE =
  /([?&](?:token|access_token|id_token|refresh_token|jde-?ais-?auth|password|passwd|pwd|secret|api_key|apikey|auth|authorization|sig|signature|x-api-key)=)([^&#\s]+)/gi
const URL_CREDENTIALS_RE = /(https?:\/\/)([^:/@\s]+):([^@\s]+)@/gi

function scrubUrlSecrets(text: string): string {
  return text
    .replace(URL_CREDENTIALS_RE, `$1${REDACTED_VALUE}:${REDACTED_VALUE}@`)
    .replace(SENSITIVE_QUERY_PARAM_RE, `$1${REDACTED_VALUE}`)
}

function scrubString(text: string, knownSecrets?: readonly string[]): string {
  let cleaned = scrubUrlSecrets(text)
  if (knownSecrets !== undefined && knownSecrets.length > 0) {
    for (const secret of knownSecrets) {
      if (secret !== '') {
        cleaned = cleaned.replaceAll(secret, REDACTED_VALUE)
        const encoded = encodeURIComponent(secret)
        if (encoded !== secret && encoded !== '') {
          cleaned = cleaned.replaceAll(encoded, REDACTED_VALUE)
        }
      }
    }
  }
  return redactInlineSecrets(cleaned, knownSecrets)
}

function isHeaderTupleObject(rec: Record<string, unknown>): boolean {
  const keys = Object.keys(rec)
  const nameKey = keys.find((k) => k === 'name' || k === 'key' || k === 'header')
  const valKey = keys.find((k) => k === 'value')
  if (nameKey === undefined || valKey === undefined) {
    return false
  }
  const headerName = rec[nameKey]
  return typeof headerName === 'string' && isSensitiveFieldKey(headerName)
}

export interface SerializeSafeOptions {
  readonly knownSecrets?: readonly string[] | undefined
  readonly boxedSecrets?: readonly SecretBox[] | undefined
  readonly maxDepth?: number | undefined
}

function collectKnownSecrets(options: SerializeSafeOptions): readonly string[] | undefined {
  const plain = options.knownSecrets ?? []
  const boxed = options.boxedSecrets ?? []
  if (plain.length === 0 && boxed.length === 0) {
    return undefined
  }
  const out: string[] = [...plain]
  for (const box of boxed) {
    const raw = SECRET_BOX_STORE.get(box)
    if (raw !== undefined && raw !== '') {
      out.push(raw)
    }
  }
  return out.length > 0 ? out : undefined
}

function isSafePrimitive(value: unknown): boolean {
  return (
    value === null || value === undefined || typeof value === 'boolean' || typeof value === 'number'
  )
}

function projectSafeRecord(
  rec: Record<string, unknown>,
  knownSecrets: readonly string[] | undefined,
  depth: number,
  maxDepth: number,
  seen: WeakSet<object>,
): Record<string, unknown> {
  const sensitiveTuple = isHeaderTupleObject(rec)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(rec)) {
    out[k] =
      isSensitiveFieldKey(k) || (sensitiveTuple && k === 'value')
        ? REDACTED_VALUE
        : projectSafeValue(v, knownSecrets, depth + 1, maxDepth, seen)
  }
  return out
}

function projectSafeValue(
  value: unknown,
  knownSecrets: readonly string[] | undefined,
  depth: number,
  maxDepth: number,
  seen: WeakSet<object>,
): unknown {
  if (isSecretBox(value)) {
    return REDACTED_VALUE
  }
  if (isSafePrimitive(value)) {
    return value
  }
  if (typeof value === 'string') {
    return scrubString(value, knownSecrets)
  }
  if (value === null || typeof value !== 'object') {
    return REDACTED_VALUE
  }
  if (depth >= maxDepth || seen.has(value)) {
    return '[TRUNCATED]'
  }
  seen.add(value)
  if (Array.isArray(value)) {
    return value.map((item) => projectSafeValue(item, knownSecrets, depth + 1, maxDepth, seen))
  }
  return projectSafeRecord(value as Record<string, unknown>, knownSecrets, depth, maxDepth, seen)
}

/**
 * Allowlist-oriented safe projection for persistence, diagnostics, diffs, and support bundles.
 * Redacts `SecretBox` values, sensitive object keys, `{ name: 'Authorization', value }` tuples,
 * credentialed/tokenized URLs, inline tokens, and verbatim `knownSecrets`.
 */
export function serializeSafe(value: unknown, options: SerializeSafeOptions = {}): unknown {
  const maxDepth = options.maxDepth ?? 16
  const knownSecrets = collectKnownSecrets(options)
  const projected = projectSafeValue(value, knownSecrets, 0, maxDepth, new WeakSet())
  return redactDiagnosticValue(projected, { knownSecrets })
}

export interface NonInterferenceResult {
  readonly ok: boolean
  readonly outputA: string
  readonly outputB: string
  readonly violation?: string | undefined
}

/**
 * Verifies IFC non-interference (`output(secretA) === output(secretB)`) for a serializer,
 * storage adapter, diff engine, or support bundle producer across two distinct canary secrets.
 */
export async function checkNonInterference(
  produce: (secret: string, box: SecretBox) => string | Promise<string>,
  options?: {
    readonly secretA?: string | undefined
    readonly secretB?: string | undefined
  },
): Promise<NonInterferenceResult> {
  const secretA = options?.secretA ?? 'CANARY_ALPHA_9f82b1c4e7a03d55'
  const secretB = options?.secretB ?? 'CANARY_BETA_1299ff04bc88e110_LONGER'
  const outputA = await produce(secretA, createSecretBox(secretA, 'canary-a'))
  const outputB = await produce(secretB, createSecretBox(secretB, 'canary-b'))
  if (outputA.includes(secretA) || outputA.includes(encodeURIComponent(secretA))) {
    return { ok: false, outputA, outputB, violation: 'Output A leaked canary secret A.' }
  }
  if (outputB.includes(secretB) || outputB.includes(encodeURIComponent(secretB))) {
    return { ok: false, outputA, outputB, violation: 'Output B leaked canary secret B.' }
  }
  if (outputA !== outputB) {
    return {
      ok: false,
      outputA,
      outputB,
      violation: 'Non-interference violated: output depends on secret input.',
    }
  }
  return { ok: true, outputA, outputB }
}
