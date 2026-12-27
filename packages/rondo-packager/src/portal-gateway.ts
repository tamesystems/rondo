import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

// Pure, zero-dependency, mountable Rondo Portal Gateway handlers (Phase 20 — Wave 3).
// Completely optional: zero-middleware Classic Page / Mobile / Ignition deployments never need this.
// Customers who want non-JDE-seat Kiosks, External Supplier Invite portals, or signed Microsoft
// Teams / Slack approval callbacks can mount these pure `(req) => res` handlers on any existing
// Node reverse proxy, cloud function, or optional Rivet/DBOS workflow host.

export interface PortalGatewayRequest {
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string | string[] | undefined>>
  readonly body?: string | undefined
}

export interface PortalGatewayResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
}

export interface PortalAuditRecord {
  readonly requestId: string
  readonly timestamp: string
  readonly mode: 'kiosk' | 'invite' | 'approval-callback'
  readonly actorRef: string
  readonly orchestration: string
  readonly status: number
  readonly blockedReason?: string | undefined
}

export interface PortalDispatchContext {
  readonly requestId: string
  readonly mode: 'kiosk' | 'invite' | 'approval-callback'
  readonly actorRef: string
}

/** Pluggable execution adapter (direct AIS call by default, or Rivet Workflows / DBOS for SLA timers). */
export interface GatewayWorkflowAdapter {
  dispatchOrchestration(
    orchestration: string,
    inputs: Readonly<Record<string, unknown>>,
    ctx: PortalDispatchContext,
  ): Promise<{ readonly status: number; readonly body: unknown }>
}

export interface PortalInviteClaims {
  readonly schemaVersion?: 1 | 2 | undefined
  readonly kind: 'invite'
  readonly specId: string
  readonly allowedOrchestration: string
  readonly recipientRef: string
  readonly nonce: string
  readonly iat: number
  readonly exp: number
  /** Optional v2 caveat bindings (GC-10.2 / SOL-05). */
  readonly origin?: string | undefined
  readonly environment?: string | undefined
  readonly specDigest?: string | undefined
  readonly inputsDigest?: string | undefined
  readonly aud?: string | undefined
}

export interface ApprovalCallbackClaims {
  readonly schemaVersion?: 1 | 2 | undefined
  readonly kind: 'approval-callback'
  readonly approvalId: string
  readonly decision: 'APPROVE' | 'REJECT'
  readonly actorId: string
  /** Optional requester ID enforced for SOX separation of duties (`actorId !== requesterId`, GC-10.3). */
  readonly requesterId?: string | undefined
  readonly orchestration: string
  readonly inputs: Readonly<Record<string, unknown>>
  readonly nonce: string
  readonly iat: number
  readonly exp: number
  /** Optional v2 caveat bindings (GC-10.2 / SOL-05). */
  readonly origin?: string | undefined
  readonly environment?: string | undefined
  readonly specDigest?: string | undefined
  readonly inputsDigest?: string | undefined
  readonly aud?: string | undefined
}

/**
 * Durable, single-use nonce port used to refuse replays of signed invite and approval tokens.
 * `consume` must atomically record `nonce` until `expiresAtMs` and return false if it was already
 * consumed and has not expired at `nowMs`.
 */
export interface PortalNonceStore {
  consume(nonce: string, expiresAtMs: number, nowMs: number): Promise<boolean> | boolean
  size?(): Promise<number> | number
  close?(): Promise<void> | void
}

export interface SqlitePortalNonceStoreOptions {
  /** SQLite database path, or ':memory:' for an ephemeral store. */
  readonly path: string
  readonly tableName?: string | undefined
  readonly busyTimeoutMs?: number | undefined
  /** Maximum expired rows pruned per consume call (bounded per-insert work). */
  readonly pruneBatchSize?: number | undefined
}

export interface SqlitePortalNonceStore extends PortalNonceStore {
  consume(nonce: string, expiresAtMs: number, nowMs: number): Promise<boolean>
  size(): Promise<number>
  close(): Promise<void>
}

export interface PortalGatewayOptions {
  /** Secret key used for HMAC-SHA256 signing/verification of invite & approval callback tokens. */
  readonly signingSecret: string
  /** Durable, TTL-bounded single-use nonce store required for replay protection. */
  readonly nonceStore: PortalNonceStore
  /** Bounded clock skew tolerance in milliseconds for token `iat` and `exp` checks (0–300000, default 0). */
  readonly clockSkewMs?: number | undefined
  /** Optional shared station key authenticating Scoped Kiosk stations (`x-e1-kiosk-key`). */
  readonly kioskStationKey?: string | undefined
  /** Strict per-Stack orchestration allowlist for Scoped Kiosk mode. */
  readonly allowedKioskOrchestrations?: readonly string[] | undefined
  /** Strict orchestration allowlist for External Invite staging submissions. */
  readonly allowedInviteOrchestrations?: readonly string[] | undefined
  /** Strict orchestration allowlist for signed Teams/Slack approval callbacks. */
  readonly allowedApprovalOrchestrations?: readonly string[] | undefined
  readonly adapter: GatewayWorkflowAdapter
  readonly mountPath?: string | undefined
  /** Optional deployment origin enforced against v2 token `origin` caveats (GC-10.2). */
  readonly expectedOrigin?: string | undefined
  /** Optional JDE environment enforced against v2 token `environment` caveats and PY/PD write policy (GC-10.2). */
  readonly expectedEnvironment?: string | undefined
  /** Optional audience identifier enforced against v2 token `aud` caveats (GC-10.2). */
  readonly expectedAudience?: string | undefined
  /** Optional StackSpec digest enforced against v2 token `specDigest` caveats (GC-10.2). */
  readonly expectedSpecDigest?: string | undefined
  /** Explicit opt-in allowing Portal Gateway writes targeting PY/PD environments (defaults to DV-only when `expectedEnvironment` is set). */
  readonly allowNonDevEnvironments?: boolean | undefined
  /** Maximum request body size in bytes (default 65,536). Oversized payloads return 413. */
  readonly maxBodyBytes?: number | undefined
  /** Maximum allowed token TTL in milliseconds for signed invites/callbacks (default 7 days). */
  readonly maxTokenTtlMs?: number | undefined
  /** When true, kiosk invocations must carry a single-use `x-e1-kiosk-nonce` (or `body.nonce`) consumed via `nonceStore`. */
  readonly requireKioskNonce?: boolean | undefined
  /** Optional per-orchestration input key allowlist; unexpected keys fail closed with 400. */
  readonly allowedInputKeys?: Readonly<Record<string, readonly string[]>> | undefined
  readonly now?: (() => number) | undefined
  readonly onAudit?: ((record: PortalAuditRecord) => void) | undefined
}

export interface PortalGatewayHandler {
  handle(req: PortalGatewayRequest): Promise<PortalGatewayResponse>
}

const PORTAL_GATEWAY_MAX_CLOCK_SKEW_MS = 300_000
const PORTAL_MIN_SECRET_LENGTH = 32
const PORTAL_DEFAULT_MAX_BODY_BYTES = 65_536
const PORTAL_DEFAULT_MAX_TOKEN_TTL_MS = 7 * 24 * 3_600_000
const PORTAL_KIOSK_NONCE_TTL_MS = 10 * 60_000
const WEAK_SECRET_WORDS: ReadonlySet<string> = new Set([
  'secret',
  'password',
  'changeme',
  'test',
  'default',
  'dev',
])
const DEFAULT_NONCE_TABLE_NAME = 'portal_gateway_nonces'

function assertStrongSigningSecret(secret: string): void {
  const clean = secret.trim()
  if (clean.length < PORTAL_MIN_SECRET_LENGTH) {
    throw new Error(
      `Portal gateway signingSecret must be at least ${PORTAL_MIN_SECRET_LENGTH} characters long.`,
    )
  }
  const uniqueChars = new Set(clean).size
  if (uniqueChars < 8 || WEAK_SECRET_WORDS.has(clean.toLowerCase())) {
    throw new Error(
      'Portal gateway signingSecret has insufficient entropy; provide a high-entropy 256-bit secret.',
    )
  }
}

function checkAllowedInputKeys(
  rt: PortalRuntime,
  orchestration: string,
  inputs: Readonly<Record<string, unknown>>,
): string | undefined {
  const allowed = rt.options.allowedInputKeys?.[orchestration]
  if (allowed === undefined) {
    return undefined
  }
  const allowedSet = new Set(allowed)
  const extra = Object.keys(inputs).filter((k) => !allowedSet.has(k))
  if (extra.length > 0) {
    return `Unexpected input field(s) for "${orchestration}": ${extra.join(', ')}.`
  }
  return undefined
}
const DEFAULT_PRUNE_BATCH_SIZE = 128
const DEFAULT_BUSY_TIMEOUT_MS = 5_000
const SQLITE_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) {
    return false
  }
  return timingSafeEqual(bufA, bufB)
}

function resolveClockSkewMs(value: number | undefined): number {
  const skewMs = value ?? 0
  if (!Number.isInteger(skewMs) || skewMs < 0 || skewMs > PORTAL_GATEWAY_MAX_CLOCK_SKEW_MS) {
    throw new Error(
      `clockSkewMs must be an integer between 0 and ${PORTAL_GATEWAY_MAX_CLOCK_SKEW_MS}.`,
    )
  }
  return skewMs
}

function validateSqliteIdentifier(name: string, label: string): string {
  if (!SQLITE_IDENTIFIER_RE.test(name)) {
    throw new Error(`Invalid SQLite ${label} "${name}".`)
  }
  return name
}

function validateBoundInteger(value: number, min: number, max: number, label: string): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label} must be an integer between ${min} and ${max}.`)
  }
  return value
}

function withImmediateTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (caught: unknown) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // Ignore rollback errors after a failed statement.
    }
    throw caught
  }
}

function readSqliteNumber(row: unknown, column: string): number | undefined {
  if (typeof row !== 'object' || row === null) {
    return undefined
  }
  const value = (row as Readonly<Record<string, unknown>>)[column]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function createSqliteNonceStatements(db: DatabaseSync, tableName: string) {
  const table = `"${tableName}"`
  db.exec(
    `CREATE TABLE IF NOT EXISTS ${table} (nonce TEXT PRIMARY KEY NOT NULL, expires_at_ms INTEGER NOT NULL);`,
  )
  db.exec(`CREATE INDEX IF NOT EXISTS "${tableName}_expires_idx" ON ${table} (expires_at_ms);`)
  return {
    prune: db.prepare(
      `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE expires_at_ms <= ? ORDER BY expires_at_ms ASC LIMIT ?)`,
    ),
    get: db.prepare(`SELECT expires_at_ms FROM ${table} WHERE nonce = ? LIMIT 1`),
    upsert: db.prepare(
      `INSERT INTO ${table} (nonce, expires_at_ms) VALUES (?, ?) ON CONFLICT(nonce) DO UPDATE SET expires_at_ms = excluded.expires_at_ms`,
    ),
    count: db.prepare(`SELECT COUNT(*) AS count FROM ${table}`),
  }
}

/** Creates a durable SQLite-backed {@link PortalNonceStore} with bounded per-insert TTL pruning. */
export function createSqlitePortalNonceStore(
  options: SqlitePortalNonceStoreOptions,
): SqlitePortalNonceStore {
  const path = options.path.trim()
  if (path === '') {
    throw new Error('createSqlitePortalNonceStore requires a non-empty path.')
  }
  const tableName = validateSqliteIdentifier(
    options.tableName ?? DEFAULT_NONCE_TABLE_NAME,
    'nonce table name',
  )
  const busyTimeoutMs = validateBoundInteger(
    options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS,
    0,
    300_000,
    'busyTimeoutMs',
  )
  const pruneBatchSize = validateBoundInteger(
    options.pruneBatchSize ?? DEFAULT_PRUNE_BATCH_SIZE,
    1,
    10_000,
    'pruneBatchSize',
  )
  const db = new DatabaseSync(path)
  db.exec(
    `PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = ${busyTimeoutMs};`,
  )
  const statements = createSqliteNonceStatements(db, tableName)
  let closed = false

  function ensureOpen(): void {
    if (closed) {
      throw new Error('SQLite portal nonce store has been closed.')
    }
  }

  return {
    async consume(nonce: string, expiresAtMs: number, nowMs: number): Promise<boolean> {
      ensureOpen()
      if (nonce.trim() === '') {
        throw new Error('Portal nonce must be a non-empty string.')
      }
      if (!Number.isFinite(expiresAtMs) || !Number.isFinite(nowMs)) {
        throw new Error('Portal nonce timestamps must be finite numbers.')
      }
      if (expiresAtMs <= nowMs) {
        return false
      }
      return withImmediateTransaction(db, () => {
        statements.prune.run(nowMs, pruneBatchSize)
        const row = statements.get.get(nonce)
        const existingExpiresAt = readSqliteNumber(row, 'expires_at_ms')
        if (existingExpiresAt !== undefined && existingExpiresAt > nowMs) {
          return false
        }
        statements.upsert.run(nonce, expiresAtMs)
        return true
      })
    },
    async size(): Promise<number> {
      ensureOpen()
      const row = statements.count.get()
      return readSqliteNumber(row, 'count') ?? 0
    },
    async close(): Promise<void> {
      if (closed) {
        return
      }
      closed = true
      db.close()
    },
  }
}

function signClaims(claims: PortalInviteClaims | ApprovalCallbackClaims, secret: string): string {
  assertStrongSigningSecret(secret)
  const encoded = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')
  const sig = createHmac('sha256', secret).update(encoded).digest('base64url')
  return `${encoded}.${sig}`
}

function hasValidSignedClaimsShape(
  parsed: Record<string, unknown>,
  expectedKind: PortalInviteClaims['kind'] | ApprovalCallbackClaims['kind'],
): boolean {
  const exp = parsed['exp']
  const iat = parsed['iat']
  const nonce = parsed['nonce']
  return (
    parsed['kind'] === expectedKind &&
    typeof exp === 'number' &&
    Number.isFinite(exp) &&
    typeof iat === 'number' &&
    Number.isFinite(iat) &&
    typeof nonce === 'string' &&
    nonce.trim() !== ''
  )
}

function validateSignedClaims<T extends PortalInviteClaims | ApprovalCallbackClaims>(
  parsed: Record<string, unknown>,
  expectedKind: T['kind'],
  nowMs: number,
  clockSkewMs: number,
): { readonly ok: true; readonly claims: T } | { readonly ok: false; readonly reason: string } {
  if (!hasValidSignedClaimsShape(parsed, expectedKind)) {
    return { ok: false, reason: 'Malformed token payload.' }
  }
  if ((parsed['iat'] as number) > nowMs + clockSkewMs) {
    return { ok: false, reason: 'Token is not valid yet.' }
  }
  if ((parsed['exp'] as number) + clockSkewMs <= nowMs) {
    return { ok: false, reason: 'Token has expired.' }
  }
  return { ok: true, claims: parsed as unknown as T }
}

function verifySignedClaims<T extends PortalInviteClaims | ApprovalCallbackClaims>(
  token: string,
  expectedKind: T['kind'],
  secret: string,
  nowMs: number,
  clockSkewMs = 0,
): { readonly ok: true; readonly claims: T } | { readonly ok: false; readonly reason: string } {
  const parts = token.trim().split('.')
  if (parts.length !== 2) {
    return { ok: false, reason: 'Malformed signed token.' }
  }
  const [encoded, sig] = parts
  if (!encoded || !sig) {
    return { ok: false, reason: 'Missing token segments.' }
  }
  const expectedSig = createHmac('sha256', secret).update(encoded).digest('base64url')
  if (!constantTimeEquals(sig, expectedSig)) {
    return { ok: false, reason: 'Invalid token signature.' }
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >
    return validateSignedClaims<T>(parsed, expectedKind, nowMs, clockSkewMs)
  } catch {
    return { ok: false, reason: 'Unreadable token payload.' }
  }
}

function compareStrings(a: string, b: string): number {
  if (a < b) {
    return -1
  }
  return a > b ? 1 : 0
}

function stableCanonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableCanonicalJson(item)).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => compareStrings(a, b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableCanonicalJson(v)}`).join(',')}}`
}

/** Computes a deterministic SHA-256 digest over canonical JSON inputs for v2 portal token caveats. */
export function computePortalInputsDigest(inputs: Readonly<Record<string, unknown>>): string {
  return `sha256:${createHash('sha256').update(stableCanonicalJson(inputs)).digest('hex')}`
}

function isNonDevPortalEnvironment(env: string): boolean {
  return !/^(?:J?DV|DEV)/i.test(env.trim())
}

function caveatMismatch(
  expected: string | undefined,
  actual: string | undefined,
  caseInsensitive = false,
): boolean {
  if (expected === undefined) {
    return false
  }
  if (actual === undefined || actual.trim() === '') {
    return true
  }
  const left = expected.trim()
  const right = actual.trim()
  return caseInsensitive ? left.toUpperCase() !== right.toUpperCase() : left !== right
}

function checkDestinationWritePolicy(
  rt: PortalRuntime,
  claims: PortalInviteClaims | ApprovalCallbackClaims,
): string | undefined {
  const targetEnv = claims.environment?.trim() || rt.options.expectedEnvironment?.trim() || ''
  if (
    targetEnv !== '' &&
    isNonDevPortalEnvironment(targetEnv) &&
    rt.options.allowNonDevEnvironments !== true
  ) {
    return `Portal Gateway writes to non-DV environment "${targetEnv}" are blocked by destination write policy.`
  }
  return undefined
}

function verifyPortalCaveats(
  rt: PortalRuntime,
  claims: PortalInviteClaims | ApprovalCallbackClaims,
  inputs: Readonly<Record<string, unknown>>,
): string | undefined {
  const destErr = checkDestinationWritePolicy(rt, claims)
  if (destErr !== undefined) {
    return destErr
  }
  if (caveatMismatch(rt.options.expectedOrigin, claims.origin)) {
    return 'Token origin caveat does not match this Portal Gateway.'
  }
  if (caveatMismatch(rt.options.expectedEnvironment, claims.environment, true)) {
    return 'Token environment caveat does not match this Portal Gateway.'
  }
  if (caveatMismatch(rt.options.expectedAudience, claims.aud)) {
    return 'Token audience caveat does not match this Portal Gateway.'
  }
  if (caveatMismatch(rt.options.expectedSpecDigest, claims.specDigest)) {
    return 'Token specDigest caveat does not match this Portal Gateway.'
  }
  if (
    claims.inputsDigest !== undefined &&
    claims.inputsDigest !== computePortalInputsDigest(inputs)
  ) {
    return 'Submitted inputs do not match the signed token inputsDigest.'
  }
  return undefined
}

interface PortalV2CaveatInput {
  readonly origin?: string | undefined
  readonly environment?: string | undefined
  readonly specDigest?: string | undefined
  readonly inputsDigest?: string | undefined
  readonly aud?: string | undefined
}

function buildV2CaveatFields(
  options: PortalV2CaveatInput,
  forceV2 = false,
): Partial<PortalV2CaveatInput> & { readonly schemaVersion?: 2 | undefined } {
  const fields: Record<string, unknown> = {}
  for (const key of ['origin', 'environment', 'specDigest', 'inputsDigest', 'aud'] as const) {
    if (options[key] !== undefined) {
      fields[key] = options[key]
    }
  }
  if (forceV2 || Object.keys(fields).length > 0) {
    fields['schemaVersion'] = 2
  }
  return fields as Partial<PortalV2CaveatInput> & { readonly schemaVersion?: 2 | undefined }
}

/** Issues an HMAC-SHA256 signed, expiring, single-use External Invite token (v1 or v2 with caveats). */
export function signPortalInviteToken(
  options: {
    readonly specId: string
    readonly allowedOrchestration: string
    readonly recipientRef: string
    readonly ttlMs?: number | undefined
    readonly nowMs?: number | undefined
    readonly nonce?: string | undefined
    readonly origin?: string | undefined
    readonly environment?: string | undefined
    readonly specDigest?: string | undefined
    readonly inputsDigest?: string | undefined
    readonly aud?: string | undefined
  },
  signingSecret: string,
): string {
  const nowMs = options.nowMs ?? Date.now()
  const claims: PortalInviteClaims = {
    ...buildV2CaveatFields(options),
    kind: 'invite',
    specId: options.specId,
    allowedOrchestration: options.allowedOrchestration,
    recipientRef: options.recipientRef,
    nonce: options.nonce ?? randomUUID(),
    iat: nowMs,
    exp: nowMs + (options.ttlMs ?? 72 * 3_600_000),
  }
  return signClaims(claims, signingSecret)
}

/** Verifies an External Invite token's HMAC signature, issued-at bound, and expiry timestamp. */
export function verifyPortalInviteToken(
  token: string,
  signingSecret: string,
  nowMs = Date.now(),
  clockSkewMs = 0,
):
  | { readonly ok: true; readonly claims: PortalInviteClaims }
  | { readonly ok: false; readonly reason: string } {
  return verifySignedClaims<PortalInviteClaims>(token, 'invite', signingSecret, nowMs, clockSkewMs)
}

/** Issues an HMAC-SHA256 signed actionable approval callback token for Teams/Slack/Push (v1 or v2 with caveats + SoD). */
export function signApprovalCallbackToken(
  options: {
    readonly approvalId: string
    readonly decision: 'APPROVE' | 'REJECT'
    readonly actorId: string
    readonly requesterId?: string | undefined
    readonly orchestration: string
    readonly inputs: Readonly<Record<string, unknown>>
    readonly ttlMs?: number | undefined
    readonly nowMs?: number | undefined
    readonly nonce?: string | undefined
    readonly origin?: string | undefined
    readonly environment?: string | undefined
    readonly specDigest?: string | undefined
    readonly aud?: string | undefined
  },
  signingSecret: string,
): string {
  const nowMs = options.nowMs ?? Date.now()
  const caveats = buildV2CaveatFields(options, options.requesterId !== undefined)
  const claims: ApprovalCallbackClaims = {
    ...caveats,
    ...(caveats.schemaVersion === 2
      ? { inputsDigest: computePortalInputsDigest(options.inputs) }
      : {}),
    kind: 'approval-callback',
    approvalId: options.approvalId,
    decision: options.decision,
    actorId: options.actorId,
    ...(options.requesterId !== undefined ? { requesterId: options.requesterId } : {}),
    orchestration: options.orchestration,
    inputs: options.inputs,
    nonce: options.nonce ?? randomUUID(),
    iat: nowMs,
    exp: nowMs + (options.ttlMs ?? 24 * 3_600_000),
  }
  return signClaims(claims, signingSecret)
}

/** Builds a Microsoft Teams Adaptive Card v1.5 JSON payload with signed Approve/Reject callbacks. */
export function buildTeamsApprovalCard(options: {
  readonly title: string
  readonly summary: string
  readonly facts: readonly { readonly title: string; readonly value: string }[]
  readonly callbackUrl: string
  readonly approveToken: string
  readonly rejectToken: string
}): Record<string, unknown> {
  return {
    type: 'AdaptiveCard',
    $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
    version: '1.5',
    body: [
      { type: 'TextBlock', text: options.title, weight: 'Bolder', size: 'Medium' },
      { type: 'TextBlock', text: options.summary, wrap: true },
      { type: 'FactSet', facts: options.facts },
    ],
    actions: [
      {
        type: 'Action.Http',
        title: 'Approve',
        method: 'POST',
        url: options.callbackUrl,
        body: JSON.stringify({ token: options.approveToken }),
      },
      {
        type: 'Action.Http',
        title: 'Reject',
        method: 'POST',
        url: options.callbackUrl,
        body: JSON.stringify({ token: options.rejectToken }),
      },
    ],
  }
}

function headerValue(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string {
  const target = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return (Array.isArray(v) ? (v[0] ?? '') : (v ?? '')).trim()
    }
  }
  return ''
}

function jsonRes(status: number, payload: unknown, requestId: string): PortalGatewayResponse {
  return {
    status,
    headers: {
      'content-type': 'application/json',
      'x-e1-request-id': requestId,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    },
    body: JSON.stringify(payload),
  }
}

function parseJsonBody(raw: string | undefined): Record<string, unknown> | undefined {
  if (raw === undefined || raw.trim() === '') {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

function isPlainMap(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

interface PortalRuntime {
  readonly options: PortalGatewayOptions
  readonly kioskAllow: ReadonlySet<string>
  readonly inviteAllow: ReadonlySet<string>
  readonly approvalAllow: ReadonlySet<string>
  readonly nonceStore: PortalNonceStore
  readonly clockSkewMs: number
  readonly now: () => number
  readonly audit: (
    requestId: string,
    mode: PortalAuditRecord['mode'],
    actorRef: string,
    orchestration: string,
    status: number,
    blockedReason?: string,
  ) => void
}

async function enforceKioskNonce(options: {
  readonly rt: PortalRuntime
  readonly req: PortalGatewayRequest
  readonly body: Record<string, unknown> | undefined
  readonly badge: string
  readonly orchestration: string
  readonly requestId: string
}): Promise<PortalGatewayResponse | undefined> {
  const { rt, req, body, badge, orchestration, requestId } = options
  const bodyNonce = typeof body?.['nonce'] === 'string' ? body['nonce'].trim() : ''
  const kioskNonce = headerValue(req.headers, 'x-e1-kiosk-nonce') || bodyNonce
  if (rt.options.requireKioskNonce === true && kioskNonce === '') {
    rt.audit(requestId, 'kiosk', badge, orchestration, 400, 'Missing kiosk replay nonce')
    return jsonRes(400, { error: 'Kiosk request requires a single-use nonce.' }, requestId)
  }
  if (kioskNonce === '') {
    return undefined
  }
  const nowMs = rt.now()
  const consumed = await rt.nonceStore.consume(
    `kiosk:${kioskNonce}`,
    nowMs + PORTAL_KIOSK_NONCE_TTL_MS,
    nowMs,
  )
  if (!consumed) {
    rt.audit(requestId, 'kiosk', badge, orchestration, 409, 'Kiosk nonce replay')
    return jsonRes(409, { error: 'Kiosk request nonce has already been used.' }, requestId)
  }
  return undefined
}

function authenticateKioskHeaders(
  rt: PortalRuntime,
  req: PortalGatewayRequest,
  requestId: string,
):
  | { readonly ok: true; readonly badge: string }
  | { readonly ok: false; readonly response: PortalGatewayResponse } {
  const expectedKey = rt.options.kioskStationKey ?? ''
  const providedKey = headerValue(req.headers, 'x-e1-kiosk-key')
  const badge = headerValue(req.headers, 'x-e1-operator-badge')
  if (expectedKey === '' || !constantTimeEquals(providedKey, expectedKey)) {
    rt.audit(requestId, 'kiosk', badge || 'unknown', '', 401, 'Invalid kiosk key')
    return {
      ok: false,
      response: jsonRes(401, { error: 'Unauthorized kiosk station.' }, requestId),
    }
  }
  if (badge === '') {
    rt.audit(requestId, 'kiosk', 'missing-badge', '', 400, 'Missing operator badge')
    return {
      ok: false,
      response: jsonRes(
        400,
        { error: 'Operator badge header (x-e1-operator-badge) is required.' },
        requestId,
      ),
    }
  }
  return { ok: true, badge }
}

async function handleKioskRoute(
  rt: PortalRuntime,
  req: PortalGatewayRequest,
  requestId: string,
): Promise<PortalGatewayResponse> {
  const auth = authenticateKioskHeaders(rt, req, requestId)
  if (!auth.ok) {
    return auth.response
  }
  const { badge } = auth
  const body = parseJsonBody(req.body)
  const orchestration =
    typeof body?.['orchestration'] === 'string' ? body['orchestration'].trim() : ''
  if (orchestration === '' || !rt.kioskAllow.has(orchestration)) {
    rt.audit(requestId, 'kiosk', badge, orchestration, 403, 'Orchestration not in kiosk allowlist')
    return jsonRes(
      403,
      { error: `Orchestration "${orchestration}" is not allowlisted for kiosk mode.` },
      requestId,
    )
  }
  const inputs = isPlainMap(body?.['inputs']) ? body['inputs'] : {}
  const inputKeyError = checkAllowedInputKeys(rt, orchestration, inputs)
  if (inputKeyError !== undefined) {
    rt.audit(requestId, 'kiosk', badge, orchestration, 400, inputKeyError)
    return jsonRes(400, { error: inputKeyError }, requestId)
  }
  const nonceError = await enforceKioskNonce({ rt, req, body, badge, orchestration, requestId })
  if (nonceError !== undefined) {
    return nonceError
  }
  const result = await rt.options.adapter.dispatchOrchestration(
    orchestration,
    { ...inputs, jde__operatorBadge: badge },
    { requestId, mode: 'kiosk', actorRef: badge },
  )
  rt.audit(requestId, 'kiosk', badge, orchestration, result.status)
  return jsonRes(result.status, result.body, requestId)
}

async function handleInviteSubmitRoute(
  rt: PortalRuntime,
  req: PortalGatewayRequest,
  requestId: string,
): Promise<PortalGatewayResponse> {
  const body = parseJsonBody(req.body)
  const token =
    typeof body?.['token'] === 'string'
      ? body['token']
      : headerValue(req.headers, 'x-e1-invite-token')
  const nowMs = rt.now()
  const verified = verifyPortalInviteToken(token, rt.options.signingSecret, nowMs, rt.clockSkewMs)
  if (!verified.ok) {
    rt.audit(requestId, 'invite', 'invalid-token', '', 401, verified.reason)
    return jsonRes(401, { error: verified.reason }, requestId)
  }
  const { claims } = verified
  if (!rt.inviteAllow.has(claims.allowedOrchestration)) {
    rt.audit(
      requestId,
      'invite',
      claims.recipientRef,
      claims.allowedOrchestration,
      403,
      'Orchestration not allowlisted',
    )
    return jsonRes(
      403,
      { error: 'Invite orchestration is not permitted by gateway policy.' },
      requestId,
    )
  }
  const inputs = isPlainMap(body?.['inputs']) ? body['inputs'] : {}
  const inputKeyError = checkAllowedInputKeys(rt, claims.allowedOrchestration, inputs)
  if (inputKeyError !== undefined) {
    rt.audit(
      requestId,
      'invite',
      claims.recipientRef,
      claims.allowedOrchestration,
      400,
      inputKeyError,
    )
    return jsonRes(400, { error: inputKeyError }, requestId)
  }
  const maxTtl = rt.options.maxTokenTtlMs ?? PORTAL_DEFAULT_MAX_TOKEN_TTL_MS
  if (claims.exp - claims.iat > maxTtl) {
    rt.audit(
      requestId,
      'invite',
      claims.recipientRef,
      claims.allowedOrchestration,
      401,
      'Token TTL exceeds gateway cap',
    )
    return jsonRes(401, { error: 'Invite token TTL exceeds maximum allowed duration.' }, requestId)
  }
  const caveatError = verifyPortalCaveats(rt, claims, inputs)
  if (caveatError !== undefined) {
    rt.audit(
      requestId,
      'invite',
      claims.recipientRef,
      claims.allowedOrchestration,
      403,
      caveatError,
    )
    return jsonRes(403, { error: caveatError }, requestId)
  }
  const consumed = await rt.nonceStore.consume(claims.nonce, claims.exp + rt.clockSkewMs, nowMs)
  if (!consumed) {
    rt.audit(
      requestId,
      'invite',
      claims.recipientRef,
      claims.allowedOrchestration,
      409,
      'Invite already used',
    )
    return jsonRes(409, { error: 'Invite link has already been submitted.' }, requestId)
  }
  const result = await rt.options.adapter.dispatchOrchestration(
    claims.allowedOrchestration,
    { ...inputs, jde__inviteRecipient: claims.recipientRef },
    { requestId, mode: 'invite', actorRef: claims.recipientRef },
  )
  rt.audit(requestId, 'invite', claims.recipientRef, claims.allowedOrchestration, result.status)
  return jsonRes(result.status, result.body, requestId)
}

async function handleApprovalCallbackRoute(
  rt: PortalRuntime,
  req: PortalGatewayRequest,
  requestId: string,
): Promise<PortalGatewayResponse> {
  const body = parseJsonBody(req.body)
  const token = typeof body?.['token'] === 'string' ? body['token'] : ''
  const nowMs = rt.now()
  const verified = verifySignedClaims<ApprovalCallbackClaims>(
    token,
    'approval-callback',
    rt.options.signingSecret,
    nowMs,
    rt.clockSkewMs,
  )
  if (!verified.ok) {
    rt.audit(requestId, 'approval-callback', 'invalid-token', '', 401, verified.reason)
    return jsonRes(401, { error: verified.reason }, requestId)
  }
  const { claims } = verified
  if (!rt.approvalAllow.has(claims.orchestration)) {
    rt.audit(
      requestId,
      'approval-callback',
      claims.actorId,
      claims.orchestration,
      403,
      'Orchestration not allowlisted',
    )
    return jsonRes(
      403,
      { error: 'Approval orchestration is not permitted by gateway policy.' },
      requestId,
    )
  }
  if (
    claims.requesterId !== undefined &&
    claims.requesterId.trim() !== '' &&
    claims.requesterId.trim().toUpperCase() === claims.actorId.trim().toUpperCase()
  ) {
    const sodReason =
      'Self-approval is blocked by separation of duties; a different approver must decide.'
    rt.audit(requestId, 'approval-callback', claims.actorId, claims.orchestration, 403, sodReason)
    return jsonRes(403, { error: sodReason }, requestId)
  }
  const maxTtl = rt.options.maxTokenTtlMs ?? PORTAL_DEFAULT_MAX_TOKEN_TTL_MS
  if (claims.exp - claims.iat > maxTtl) {
    rt.audit(
      requestId,
      'approval-callback',
      claims.actorId,
      claims.orchestration,
      401,
      'Token TTL exceeds gateway cap',
    )
    return jsonRes(
      401,
      { error: 'Approval callback token TTL exceeds maximum allowed duration.' },
      requestId,
    )
  }
  const caveatError = verifyPortalCaveats(rt, claims, claims.inputs)
  if (caveatError !== undefined) {
    rt.audit(requestId, 'approval-callback', claims.actorId, claims.orchestration, 403, caveatError)
    return jsonRes(403, { error: caveatError }, requestId)
  }
  const consumed = await rt.nonceStore.consume(claims.nonce, claims.exp + rt.clockSkewMs, nowMs)
  if (!consumed) {
    rt.audit(
      requestId,
      'approval-callback',
      claims.actorId,
      claims.orchestration,
      409,
      'Callback replay',
    )
    return jsonRes(409, { error: 'Approval callback has already been processed.' }, requestId)
  }
  const result = await rt.options.adapter.dispatchOrchestration(
    claims.orchestration,
    { ...claims.inputs, Decision: claims.decision, ApproverId: claims.actorId },
    { requestId, mode: 'approval-callback', actorRef: claims.actorId },
  )
  rt.audit(requestId, 'approval-callback', claims.actorId, claims.orchestration, result.status)
  return jsonRes(result.status, result.body, requestId)
}

function resolvePortalNonceStore(options: PortalGatewayOptions): PortalNonceStore {
  const store: unknown = options.nonceStore
  if (
    typeof store !== 'object' ||
    store === null ||
    typeof (store as { readonly consume?: unknown }).consume !== 'function'
  ) {
    throw new Error('Portal gateway requires a durable nonceStore implementing consume().')
  }
  return store as PortalNonceStore
}

/** Creates a pure, mountable Rondo Portal Gateway handler for optional Kiosk, Invite, and Approval callbacks. */
export function createPortalGatewayHandler(options: PortalGatewayOptions): PortalGatewayHandler {
  assertStrongSigningSecret(options.signingSecret)
  const mount = (options.mountPath ?? '/api/portal').replace(/\/+$/, '')
  const maxBodyBytes = options.maxBodyBytes ?? PORTAL_DEFAULT_MAX_BODY_BYTES
  const now = options.now ?? (() => Date.now())
  const nonceStore = resolvePortalNonceStore(options)
  const clockSkewMs = resolveClockSkewMs(options.clockSkewMs)
  const rt: PortalRuntime = {
    options,
    kioskAllow: new Set(options.allowedKioskOrchestrations ?? []),
    inviteAllow: new Set(options.allowedInviteOrchestrations ?? []),
    approvalAllow: new Set(options.allowedApprovalOrchestrations ?? []),
    nonceStore,
    clockSkewMs,
    now,
    audit: (requestId, mode, actorRef, orchestration, status, blockedReason) => {
      options.onAudit?.({
        requestId,
        timestamp: new Date(now()).toISOString(),
        mode,
        actorRef,
        orchestration,
        status,
        ...(blockedReason !== undefined ? { blockedReason } : {}),
      })
    },
  }

  return {
    async handle(req) {
      const requestId = randomUUID()
      const path = (req.url.split('?')[0] ?? '').replace(/\/+$/, '')
      if (req.method.toUpperCase() !== 'POST') {
        return jsonRes(405, { error: 'Method not allowed.' }, requestId)
      }
      if (req.body !== undefined && Buffer.byteLength(req.body, 'utf8') > maxBodyBytes) {
        return jsonRes(413, { error: 'Request payload exceeds maximum allowed size.' }, requestId)
      }
      if (path === `${mount}/kiosk/invoke`) {
        return handleKioskRoute(rt, req, requestId)
      }
      if (path === `${mount}/invite/submit`) {
        return handleInviteSubmitRoute(rt, req, requestId)
      }
      if (path === `${mount}/approvals/callback`) {
        return handleApprovalCallbackRoute(rt, req, requestId)
      }
      return jsonRes(404, { error: 'Unknown portal gateway route.' }, requestId)
    },
  }
}
