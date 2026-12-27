// Deployment-time Ed25519 trust pins for Mode A Stack verification.
// A trust manifest travels inside the shipped Classic Page artifact (never JDE data), so a JDE
// data administrator cannot swap the keys that verify JDE Stacks. Every malformed manifest fails
// closed with an operator-facing error.

export const TRUST_MANIFEST_FILE = 'trust-manifest.js' as const
export const TRUST_MANIFEST_GLOBAL = '__RONDO_TRUST_MANIFEST_JSON__' as const
export const STACK_TRUST_MANIFEST_VERSION = 1 as const

export type TrustManifestKeyState = 'active' | 'retired' | 'compromised'

export interface TrustManifestKeyLifecycleEntry {
  readonly state: TrustManifestKeyState
  readonly revokedAt?: string | undefined
  readonly notAfter?: string | undefined
}

export interface StackTrustManifest {
  readonly version: typeof STACK_TRUST_MANIFEST_VERSION
  readonly publicKeys: Readonly<Record<string, string>>
  readonly allowedEnvironments: readonly string[]
  /** Optional ISO-8601 UTC expiry timestamp per key ID; expired keys fail closed. */
  readonly keyNotAfter?: Readonly<Record<string, string>> | undefined
  /** Optional list of explicitly revoked key IDs; revoked keys fail closed immediately. */
  readonly revokedKeyIds?: readonly string[] | undefined
  /**
   * Optional Uptane/TUF key lifecycle states keyed by key ID (`active` | `retired` | `compromised`)
   * forwarded directly into `verifySignedStackEnvelope` via `trustManifestToVerifyOptions`.
   */
  readonly keyStates?: Readonly<Record<string, TrustManifestKeyLifecycleEntry>> | undefined
}

export type TrustManifestParseResult =
  | { readonly ok: true; readonly manifest: StackTrustManifest }
  | { readonly ok: false; readonly error: string }

export type TrustManifestBootReadResult =
  | { readonly status: 'absent' }
  | { readonly status: 'ok'; readonly manifest: StackTrustManifest }
  | { readonly status: 'invalid'; readonly error: string }

export interface TrustManifestInput {
  readonly publicKeys: Readonly<Record<string, string>>
  readonly allowedEnvironments: readonly string[]
  readonly keyNotAfter?: Readonly<Record<string, string>> | undefined
  readonly revokedKeyIds?: readonly string[] | undefined
  readonly keyStates?: Readonly<Record<string, TrustManifestKeyLifecycleEntry>> | undefined
}

const PUBLIC_KEY_HEX_RE = /^[0-9a-f]{64}$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function compareCodePoints(left: string, right: string): number {
  if (left < right) {
    return -1
  }
  return left > right ? 1 : 0
}

function skipWhitespace(text: string, start: number): number {
  let index = start
  while (index < text.length && /\s/.test(text[index] ?? '')) {
    index += 1
  }
  return index
}

function jsonStringEnd(text: string, start: number): number {
  let index = start + 1
  while (index < text.length) {
    const ch = text[index]
    if (ch === '\\') {
      index += 2
    } else if (ch === '"') {
      return index + 1
    } else {
      index += 1
    }
  }
  return -1
}

const JSON_TOKEN_RE = /"(?:\\[\s\S]|[^"\\])*"|[{}[\],]|[^\s{}[\],]+/g

function jsonValueEnd(text: string, start: number): number {
  JSON_TOKEN_RE.lastIndex = start
  let depth = 0
  let match = JSON_TOKEN_RE.exec(text)
  while (match !== null) {
    const token = match[0]
    if (token === ',' && depth === 0) {
      return match.index
    }
    if (token === '{' || token === '[') {
      depth += 1
    } else if (token === '}' || token === ']') {
      if (depth === 0) {
        return match.index
      }
      depth -= 1
      if (depth === 0) {
        return match.index + token.length
      }
    }
    match = JSON_TOKEN_RE.exec(text)
  }
  return text.length
}

function rootPropertyRange(
  text: string,
  property: string,
): { readonly start: number; readonly end: number } | undefined {
  let index = skipWhitespace(text, 0)
  if (text[index] !== '{') {
    return undefined
  }
  index += 1
  while (index < text.length) {
    index = skipWhitespace(text, index)
    if (text[index] === '}') {
      return undefined
    }
    if (text[index] !== '"') {
      return undefined
    }
    const keyEnd = jsonStringEnd(text, index)
    if (keyEnd < 0) {
      return undefined
    }
    const key = JSON.parse(text.slice(index, keyEnd)) as string
    index = skipWhitespace(text, keyEnd)
    if (text[index] !== ':') {
      return undefined
    }
    const valueStart = skipWhitespace(text, index + 1)
    const valueEnd = jsonValueEnd(text, valueStart)
    if (key === property) {
      return { start: valueStart, end: valueEnd }
    }
    index = skipWhitespace(text, valueEnd)
    if (text[index] === ',') {
      index += 1
    } else if (text[index] === '}') {
      return undefined
    } else {
      return undefined
    }
  }
  return undefined
}

function duplicateObjectKey(
  text: string,
  range: { readonly start: number; readonly end: number },
): string | undefined {
  let index = skipWhitespace(text, range.start)
  if (text[index] !== '{') {
    return undefined
  }
  index += 1
  const seen = new Set<string>()
  while (index < range.end) {
    index = skipWhitespace(text, index)
    if (text[index] === '}') {
      return undefined
    }
    if (text[index] !== '"') {
      return undefined
    }
    const keyEnd = jsonStringEnd(text, index)
    if (keyEnd < 0) {
      return undefined
    }
    const key = JSON.parse(text.slice(index, keyEnd)) as string
    const normalized = key.trim()
    if (seen.has(normalized)) {
      return normalized
    }
    seen.add(normalized)
    index = skipWhitespace(text, keyEnd)
    if (text[index] !== ':') {
      return undefined
    }
    index = skipWhitespace(text, index + 1)
    index = skipWhitespace(text, jsonValueEnd(text, index))
    if (text[index] === ',') {
      index += 1
    } else {
      return undefined
    }
  }
  return undefined
}

function parseManifestJsonText(text: string): TrustManifestParseResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return { ok: false, error: `Trust manifest is not valid JSON: ${detail}` }
  }
  const range = rootPropertyRange(text, 'publicKeys')
  if (range !== undefined) {
    const duplicate = duplicateObjectKey(text, range)
    if (duplicate !== undefined) {
      return { ok: false, error: `Trust manifest contains duplicate key ID "${duplicate}".` }
    }
  }
  return validateManifestRecord(parsed)
}

function validatePublicKeys(raw: unknown): Record<string, string> | string {
  if (!isRecord(raw)) {
    return 'Trust manifest publicKeys must be an object mapping key IDs to Ed25519 public keys.'
  }
  const entries = Object.entries(raw)
  if (entries.length === 0) {
    return 'Trust manifest has no pinned public keys. Add at least one key ID and Ed25519 public key.'
  }
  const publicKeys: Record<string, string> = {}
  const seen = new Set<string>()
  for (const [rawKeyId, rawKey] of entries) {
    const keyId = rawKeyId.trim()
    if (keyId === '' || keyId !== rawKeyId) {
      return 'Trust manifest contains an empty or whitespace-padded key ID.'
    }
    if (seen.has(keyId)) {
      return `Trust manifest contains duplicate key ID "${keyId}".`
    }
    seen.add(keyId)
    const publicKey = typeof rawKey === 'string' ? rawKey.trim() : ''
    if (!PUBLIC_KEY_HEX_RE.test(publicKey)) {
      return `Trust manifest public key for key ID "${keyId}" must be a 64-character hex Ed25519 public key.`
    }
    publicKeys[keyId] = publicKey.toLowerCase()
  }
  return publicKeys
}

function validateEnvironments(raw: unknown): readonly string[] | string {
  if (!Array.isArray(raw) || raw.length === 0) {
    return 'Trust manifest must list at least one allowed JDE environment (for example JPD920).'
  }
  const environments: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string' || entry.trim() === '') {
      return 'Trust manifest contains an invalid allowed environment entry.'
    }
    environments.push(entry.trim())
  }
  return environments
}

function validateKeyNotAfter(raw: unknown): Readonly<Record<string, string>> | string | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (!isRecord(raw)) {
    return 'Trust manifest keyNotAfter must be an object mapping key IDs to ISO-8601 expiry timestamps.'
  }
  const out: Record<string, string> = {}
  for (const [rawKeyId, rawTimestamp] of Object.entries(raw)) {
    const keyId = rawKeyId.trim()
    if (keyId === '' || keyId !== rawKeyId) {
      return 'Trust manifest keyNotAfter contains an empty or whitespace-padded key ID.'
    }
    const ts = typeof rawTimestamp === 'string' ? rawTimestamp.trim() : ''
    if (ts === '' || !Number.isFinite(Date.parse(ts))) {
      return `Trust manifest keyNotAfter for "${keyId}" must be a valid ISO-8601 timestamp.`
    }
    out[keyId] = ts
  }
  return out
}

function validateRevokedKeyIds(raw: unknown): readonly string[] | string | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (!Array.isArray(raw)) {
    return 'Trust manifest revokedKeyIds must be an array of key IDs.'
  }
  const out: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string' || entry.trim() === '') {
      return 'Trust manifest revokedKeyIds contains an invalid key ID.'
    }
    out.push(entry.trim())
  }
  return out
}

function parseOptionalIsoTimestamp(
  rawValue: unknown,
  label: string,
):
  | { readonly ok: true; readonly value: string | undefined }
  | { readonly ok: false; readonly error: string } {
  if (rawValue === undefined) {
    return { ok: true, value: undefined }
  }
  const ts = typeof rawValue === 'string' ? rawValue.trim() : ''
  if (ts === '' || !Number.isFinite(Date.parse(ts))) {
    return { ok: false, error: `${label} must be a valid ISO-8601 timestamp.` }
  }
  return { ok: true, value: ts }
}

function validateKeyStateEntry(
  keyId: string,
  rawEntry: unknown,
): TrustManifestKeyLifecycleEntry | string {
  if (!isRecord(rawEntry)) {
    return `Trust manifest keyStates["${keyId}"] must be an object with a valid state.`
  }
  const state = rawEntry['state']
  if (state !== 'active' && state !== 'retired' && state !== 'compromised') {
    return `Trust manifest keyStates["${keyId}"].state must be "active", "retired", or "compromised".`
  }
  const revokedAt = parseOptionalIsoTimestamp(
    rawEntry['revokedAt'],
    `Trust manifest keyStates["${keyId}"].revokedAt`,
  )
  if (!revokedAt.ok) {
    return revokedAt.error
  }
  const notAfter = parseOptionalIsoTimestamp(
    rawEntry['notAfter'],
    `Trust manifest keyStates["${keyId}"].notAfter`,
  )
  if (!notAfter.ok) {
    return notAfter.error
  }
  return {
    state,
    ...(revokedAt.value !== undefined ? { revokedAt: revokedAt.value } : {}),
    ...(notAfter.value !== undefined ? { notAfter: notAfter.value } : {}),
  }
}

function validateKeyStates(
  raw: unknown,
): Readonly<Record<string, TrustManifestKeyLifecycleEntry>> | string | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (!isRecord(raw)) {
    return 'Trust manifest keyStates must be an object mapping key IDs to lifecycle entries.'
  }
  const out: Record<string, TrustManifestKeyLifecycleEntry> = {}
  for (const [rawKeyId, rawEntry] of Object.entries(raw)) {
    const keyId = rawKeyId.trim()
    if (keyId === '' || keyId !== rawKeyId) {
      return 'Trust manifest keyStates contains an empty or whitespace-padded key ID.'
    }
    const parsed = validateKeyStateEntry(keyId, rawEntry)
    if (typeof parsed === 'string') {
      return parsed
    }
    out[keyId] = parsed
  }
  return out
}

function validateManifestRecord(record: unknown): TrustManifestParseResult {
  if (!isRecord(record)) {
    return { ok: false, error: 'Trust manifest must be a JSON object.' }
  }
  if (record['version'] !== STACK_TRUST_MANIFEST_VERSION) {
    return {
      ok: false,
      error: `Trust manifest version must be ${STACK_TRUST_MANIFEST_VERSION}.`,
    }
  }
  const publicKeys = validatePublicKeys(record['publicKeys'])
  if (typeof publicKeys === 'string') {
    return { ok: false, error: publicKeys }
  }
  const allowedEnvironments = validateEnvironments(record['allowedEnvironments'])
  if (typeof allowedEnvironments === 'string') {
    return { ok: false, error: allowedEnvironments }
  }
  const keyNotAfter = validateKeyNotAfter(record['keyNotAfter'])
  if (typeof keyNotAfter === 'string') {
    return { ok: false, error: keyNotAfter }
  }
  const revokedKeyIds = validateRevokedKeyIds(record['revokedKeyIds'])
  if (typeof revokedKeyIds === 'string') {
    return { ok: false, error: revokedKeyIds }
  }
  const keyStates = validateKeyStates(record['keyStates'])
  if (typeof keyStates === 'string') {
    return { ok: false, error: keyStates }
  }
  return {
    ok: true,
    manifest: {
      version: STACK_TRUST_MANIFEST_VERSION,
      publicKeys,
      allowedEnvironments,
      ...(keyNotAfter !== undefined ? { keyNotAfter } : {}),
      ...(revokedKeyIds !== undefined ? { revokedKeyIds } : {}),
      ...(keyStates !== undefined ? { keyStates } : {}),
    },
  }
}

/** Validates a parsed manifest object or raw JSON string. Duplicate key IDs fail closed. */
export function parseStackTrustManifest(raw: unknown): TrustManifestParseResult {
  if (typeof raw === 'string') {
    return parseManifestJsonText(raw)
  }
  return validateManifestRecord(raw)
}

/** Builds and validates a trust manifest from operator-supplied public keys and environments. */
export function buildStackTrustManifest(input: TrustManifestInput): TrustManifestParseResult {
  return parseStackTrustManifest({
    version: STACK_TRUST_MANIFEST_VERSION,
    publicKeys: input.publicKeys,
    allowedEnvironments: input.allowedEnvironments,
    ...(input.keyNotAfter !== undefined ? { keyNotAfter: input.keyNotAfter } : {}),
    ...(input.revokedKeyIds !== undefined ? { revokedKeyIds: input.revokedKeyIds } : {}),
    ...(input.keyStates !== undefined ? { keyStates: input.keyStates } : {}),
  })
}

function sortRecordEntries(source: Readonly<Record<string, string>>): Record<string, string> {
  const ordered: Record<string, string> = {}
  for (const keyId of Object.keys(source).toSorted(compareCodePoints)) {
    const value = source[keyId]
    if (value !== undefined) {
      ordered[keyId] = value
    }
  }
  return ordered
}

function sortKeyStates(
  source: Readonly<Record<string, TrustManifestKeyLifecycleEntry>>,
): Record<string, TrustManifestKeyLifecycleEntry> {
  const ordered: Record<string, TrustManifestKeyLifecycleEntry> = {}
  for (const keyId of Object.keys(source).toSorted(compareCodePoints)) {
    const value = source[keyId]
    if (value !== undefined) {
      ordered[keyId] = value
    }
  }
  return ordered
}

/** Deterministic JSON text for the manifest (sorted key IDs, trailing newline). */
export function stringifyStackTrustManifest(manifest: unknown): string {
  const parsed = parseStackTrustManifest(manifest)
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  const publicKeys = sortRecordEntries(parsed.manifest.publicKeys)
  const keyNotAfter =
    parsed.manifest.keyNotAfter !== undefined
      ? sortRecordEntries(parsed.manifest.keyNotAfter)
      : undefined
  const keyStates =
    parsed.manifest.keyStates !== undefined ? sortKeyStates(parsed.manifest.keyStates) : undefined
  return `${JSON.stringify(
    {
      version: parsed.manifest.version,
      publicKeys,
      allowedEnvironments: parsed.manifest.allowedEnvironments,
      ...(keyNotAfter !== undefined ? { keyNotAfter } : {}),
      ...(parsed.manifest.revokedKeyIds !== undefined
        ? { revokedKeyIds: parsed.manifest.revokedKeyIds }
        : {}),
      ...(keyStates !== undefined ? { keyStates } : {}),
    },
    null,
    2,
  )}\n`
}

/** Renders the classic script embedded as `trust-manifest.js` in a Classic Page package. */
export function renderStackTrustManifestScript(manifest: unknown): string {
  const jsonText = stringifyStackTrustManifest(manifest)
  const literal = JSON.stringify(jsonText).replaceAll('<', '\\u003c')
  return `globalThis.${TRUST_MANIFEST_GLOBAL} = ${literal};\n`
}

const SCRIPT_ASSIGNMENT_RE = new RegExp(
  `^\\s*globalThis\\.${TRUST_MANIFEST_GLOBAL}\\s*=\\s*("(?:[^"\\\\]|\\\\.)*")\\s*;?\\s*$`,
  's',
)

/** Parses the embedded `trust-manifest.js` script back into a validated manifest. */
export function parseStackTrustManifestScript(source: string): TrustManifestParseResult {
  const match = SCRIPT_ASSIGNMENT_RE.exec(source)
  if (match?.[1] === undefined) {
    return {
      ok: false,
      error: `Trust manifest script must assign a JSON string literal to globalThis.${TRUST_MANIFEST_GLOBAL}.`,
    }
  }
  let rawJson: unknown
  try {
    rawJson = JSON.parse(match[1]) as unknown
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return { ok: false, error: `Trust manifest script contains an invalid JSON string: ${detail}` }
  }
  if (typeof rawJson !== 'string') {
    return { ok: false, error: 'Trust manifest script did not contain a JSON string.' }
  }
  return parseStackTrustManifest(rawJson)
}

/** Reads and validates the manifest loaded by `trust-manifest.js` before Player boot. */
export function readStackTrustManifestGlobal(
  scope: Readonly<Record<string, unknown>> = globalThis as unknown as Readonly<
    Record<string, unknown>
  >,
): TrustManifestBootReadResult {
  const raw = scope[TRUST_MANIFEST_GLOBAL]
  if (raw === undefined) {
    return { status: 'absent' }
  }
  if (typeof raw !== 'string') {
    return {
      status: 'invalid',
      error: `Trust manifest script did not define ${TRUST_MANIFEST_GLOBAL} as a JSON string.`,
    }
  }
  const parsed = parseStackTrustManifest(raw)
  return parsed.ok
    ? { status: 'ok', manifest: parsed.manifest }
    : { status: 'invalid', error: parsed.error }
}

/** Converts a validated manifest into the pin fields consumed by `verifySignedStackEnvelope`. */
export function trustManifestToVerifyOptions(manifest: StackTrustManifest): {
  readonly publicKeys: Readonly<Record<string, string>>
  readonly allowedEnvironments: readonly string[]
  readonly keyNotAfter?: Readonly<Record<string, string>> | undefined
  readonly revokedKeyIds?: readonly string[] | undefined
  readonly keyStates?: Readonly<Record<string, TrustManifestKeyLifecycleEntry>> | undefined
} {
  return {
    publicKeys: manifest.publicKeys,
    allowedEnvironments: manifest.allowedEnvironments,
    ...(manifest.keyNotAfter !== undefined ? { keyNotAfter: manifest.keyNotAfter } : {}),
    ...(manifest.revokedKeyIds !== undefined ? { revokedKeyIds: manifest.revokedKeyIds } : {}),
    ...(manifest.keyStates !== undefined ? { keyStates: manifest.keyStates } : {}),
  }
}
