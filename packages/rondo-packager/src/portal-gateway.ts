import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'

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
  readonly kind: 'invite'
  readonly specId: string
  readonly allowedOrchestration: string
  readonly recipientRef: string
  readonly nonce: string
  readonly exp: number
}

export interface ApprovalCallbackClaims {
  readonly kind: 'approval-callback'
  readonly approvalId: string
  readonly decision: 'APPROVE' | 'REJECT'
  readonly actorId: string
  readonly orchestration: string
  readonly inputs: Readonly<Record<string, unknown>>
  readonly nonce: string
  readonly exp: number
}

export interface PortalGatewayOptions {
  /** Secret key used for HMAC-SHA256 signing/verification of invite & approval callback tokens. */
  readonly signingSecret: string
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
  readonly now?: (() => number) | undefined
  readonly onAudit?: ((record: PortalAuditRecord) => void) | undefined
}

export interface PortalGatewayHandler {
  handle(req: PortalGatewayRequest): Promise<PortalGatewayResponse>
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) {
    return false
  }
  return timingSafeEqual(bufA, bufB)
}

function signClaims(claims: PortalInviteClaims | ApprovalCallbackClaims, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')
  const sig = createHmac('sha256', secret).update(encoded).digest('base64url')
  return `${encoded}.${sig}`
}

function verifySignedClaims<T extends PortalInviteClaims | ApprovalCallbackClaims>(
  token: string,
  expectedKind: T['kind'],
  secret: string,
  nowMs: number,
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
    if (parsed['kind'] !== expectedKind || typeof parsed['exp'] !== 'number') {
      return { ok: false, reason: 'Unexpected token kind.' }
    }
    if (parsed['exp'] <= nowMs) {
      return { ok: false, reason: 'Token has expired.' }
    }
    return { ok: true, claims: parsed as unknown as T }
  } catch {
    return { ok: false, reason: 'Unreadable token payload.' }
  }
}

/** Issues an HMAC-SHA256 signed, expiring, single-use External Invite token. */
export function signPortalInviteToken(
  options: {
    readonly specId: string
    readonly allowedOrchestration: string
    readonly recipientRef: string
    readonly ttlMs?: number | undefined
    readonly nowMs?: number | undefined
    readonly nonce?: string | undefined
  },
  signingSecret: string,
): string {
  const nowMs = options.nowMs ?? Date.now()
  const claims: PortalInviteClaims = {
    kind: 'invite',
    specId: options.specId,
    allowedOrchestration: options.allowedOrchestration,
    recipientRef: options.recipientRef,
    nonce: options.nonce ?? randomUUID(),
    exp: nowMs + (options.ttlMs ?? 72 * 3_600_000),
  }
  return signClaims(claims, signingSecret)
}

/** Verifies an External Invite token's HMAC signature and expiry timestamp. */
export function verifyPortalInviteToken(
  token: string,
  signingSecret: string,
  nowMs = Date.now(),
):
  | { readonly ok: true; readonly claims: PortalInviteClaims }
  | { readonly ok: false; readonly reason: string } {
  return verifySignedClaims<PortalInviteClaims>(token, 'invite', signingSecret, nowMs)
}

/** Issues an HMAC-SHA256 signed actionable approval callback token for Teams/Slack/Push. */
export function signApprovalCallbackToken(
  options: {
    readonly approvalId: string
    readonly decision: 'APPROVE' | 'REJECT'
    readonly actorId: string
    readonly orchestration: string
    readonly inputs: Readonly<Record<string, unknown>>
    readonly ttlMs?: number | undefined
    readonly nowMs?: number | undefined
    readonly nonce?: string | undefined
  },
  signingSecret: string,
): string {
  const nowMs = options.nowMs ?? Date.now()
  const claims: ApprovalCallbackClaims = {
    kind: 'approval-callback',
    approvalId: options.approvalId,
    decision: options.decision,
    actorId: options.actorId,
    orchestration: options.orchestration,
    inputs: options.inputs,
    nonce: options.nonce ?? randomUUID(),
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
    headers: { 'content-type': 'application/json', 'x-e1-request-id': requestId },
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
  readonly consumedNonces: Set<string>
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

async function handleKioskRoute(
  rt: PortalRuntime,
  req: PortalGatewayRequest,
  requestId: string,
): Promise<PortalGatewayResponse> {
  const expectedKey = rt.options.kioskStationKey ?? ''
  const providedKey = headerValue(req.headers, 'x-e1-kiosk-key')
  const badge = headerValue(req.headers, 'x-e1-operator-badge')
  if (expectedKey === '' || !constantTimeEquals(providedKey, expectedKey)) {
    rt.audit(requestId, 'kiosk', badge || 'unknown', '', 401, 'Invalid kiosk key')
    return jsonRes(401, { error: 'Unauthorized kiosk station.' }, requestId)
  }
  if (badge === '') {
    rt.audit(requestId, 'kiosk', 'missing-badge', '', 400, 'Missing operator badge')
    return jsonRes(
      400,
      { error: 'Operator badge header (x-e1-operator-badge) is required.' },
      requestId,
    )
  }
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
  const verified = verifyPortalInviteToken(token, rt.options.signingSecret, rt.now())
  if (!verified.ok) {
    rt.audit(requestId, 'invite', 'invalid-token', '', 401, verified.reason)
    return jsonRes(401, { error: verified.reason }, requestId)
  }
  const { claims } = verified
  if (rt.consumedNonces.has(claims.nonce)) {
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
  rt.consumedNonces.add(claims.nonce)
  const inputs = isPlainMap(body?.['inputs']) ? body['inputs'] : {}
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
  const verified = verifySignedClaims<ApprovalCallbackClaims>(
    token,
    'approval-callback',
    rt.options.signingSecret,
    rt.now(),
  )
  if (!verified.ok) {
    rt.audit(requestId, 'approval-callback', 'invalid-token', '', 401, verified.reason)
    return jsonRes(401, { error: verified.reason }, requestId)
  }
  const { claims } = verified
  if (rt.consumedNonces.has(claims.nonce)) {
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
  rt.consumedNonces.add(claims.nonce)
  const result = await rt.options.adapter.dispatchOrchestration(
    claims.orchestration,
    { ...claims.inputs, Decision: claims.decision, ApproverId: claims.actorId },
    { requestId, mode: 'approval-callback', actorRef: claims.actorId },
  )
  rt.audit(requestId, 'approval-callback', claims.actorId, claims.orchestration, result.status)
  return jsonRes(result.status, result.body, requestId)
}

/** Creates a pure, mountable Rondo Portal Gateway handler for optional Kiosk, Invite, and Approval callbacks. */
export function createPortalGatewayHandler(options: PortalGatewayOptions): PortalGatewayHandler {
  const mount = (options.mountPath ?? '/api/portal').replace(/\/+$/, '')
  const now = options.now ?? (() => Date.now())
  const rt: PortalRuntime = {
    options,
    kioskAllow: new Set(options.allowedKioskOrchestrations ?? []),
    inviteAllow: new Set(options.allowedInviteOrchestrations ?? []),
    approvalAllow: new Set(options.allowedApprovalOrchestrations ?? []),
    consumedNonces: new Set<string>(),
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
