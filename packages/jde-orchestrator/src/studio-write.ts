import {
  AisSessionExpiredError,
  DEFAULT_TIMEOUT_MS,
  OutcomeUnknownError,
  sendAisJsonRequest,
  withTimeout,
  type AbortControllerLike,
  type FetchLike,
} from '@tamesystems/jde-ais'
import {
  classifyReply,
  extractAisErrorMessage,
  isInvalidAisTokenReply,
  JdeConfigurationError,
  parseAisEndpoint,
  type ParseAisEndpointOptions,
} from '@tamesystems/jde-wire'

import {
  computeSourceFingerprint,
  isValidNativeWireStepType,
  parseOrchestrationMetadata,
  serializeOrchestrationMetadata,
  type OrchestrationDocument,
} from './graph-ir.ts'
import { STUDIO_CANONICAL_ROUTES } from './studio-routes.ts'
import type { StudioReadClient, StudioReadSession, StudioSingleUdoResponse } from './studio.ts'
import {
  normalizeLifecycleState,
  type StudioUdoType,
  type UdoLifecycleState,
} from './udo-catalog.ts'
import {
  diffWireTrees,
  formatWirePath,
  isMaskedServerSecret,
  MASKED_SERVER_SECRET_LABEL,
  type WirePathSegment,
} from './wire-patch.ts'

// Guarded online EnterpriseOne Orchestrator Studio write adapter (Gate 3 — verified live against
// Oracle EnterpriseOne Tools 9.2.26.2 with zero-residue round-trip, conflict, and reconciliation).
// Enforces four safety gates on every UDO mutation:
//   1. Environment Policy Gate (DV / Sandbox environments only by default — blocks PY/PD)
//   2. Live Action Security Gate (`getActionSecurity/{udoType}`)
//   3. Pre-Save Re-Read & `sourceFingerprint` optimistic concurrency guard
//   4. Ambiguous-Write Reconciliation (`OutcomeUnknownError` -> inspect server before retrying)

const WRITE_AUTH_DEVICE = 'JDE__Studio'

/**
 * Explicit allowlist of EnterpriseOne Orchestrator Studio write route prefixes permitted by Gate 3.
 * Derived directly from `STUDIO_CANONICAL_ROUTES`.
 *
 * @public
 */
export const STUDIO_WRITE_ROUTE_PREFIXES: readonly string[] = STUDIO_CANONICAL_ROUTES.filter(
  (route) => route.kind === 'write' || route.writeClientAllowed === true,
).map((route) => route.path)

/**
 * Canonical Studio write routes for the same-origin Studio Gateway (excludes read-only `getnotes`).
 * Derived directly from `STUDIO_CANONICAL_ROUTES`.
 *
 * @public
 */
export const STUDIO_GATEWAY_WRITE_ROUTE_PREFIXES: readonly string[] =
  STUDIO_CANONICAL_ROUTES.filter((route) => route.kind === 'write').map((route) => route.path)

/**
 * Canonical Studio live-execution routes (e.g. interactive debugger stepping). Must always require
 * write authorization, a confirmed environment, and zero automatic replay.
 * Derived directly from `STUDIO_CANONICAL_ROUTES`.
 *
 * @public
 */
export const STUDIO_EXECUTE_ROUTE_PREFIXES: readonly string[] = STUDIO_CANONICAL_ROUTES.filter(
  (route) => route.kind === 'execute',
).map((route) => route.path)

/**
 * Returns `true` when `path` matches an allowlisted Orchestrator Studio execute route and contains
 * no path traversal or header-injection characters.
 *
 * @public
 */
export function isAllowedStudioExecutePath(path: string): boolean {
  if (/[\r\n\\]/.test(path) || path.includes('..')) {
    return false
  }
  return STUDIO_EXECUTE_ROUTE_PREFIXES.some(
    (prefix) => path === prefix || (prefix.endsWith('/') && path.startsWith(prefix)),
  )
}

/**
 * Environment safety policy controlling where Orchestrator Studio writes are permitted.
 *
 * @public
 */
export interface StudioWritePolicy {
  /** Regex matching environments where authoring writes are permitted. Defaults to DV/DEV/SANDBOX. */
  readonly allowedEnvironmentPattern?: RegExp | undefined
  /** Explicit admin override permitting authoring writes to non-DV environments (default: false). Never unlocks live execution, debugging, or scheduler mutations. */
  readonly allowNonDevEnvironments?: boolean | undefined
  /** Explicit allowlist of non-DV environments (case-insensitive exact match) permitted for live execution, step debugging, and scheduler mutations. */
  readonly allowLiveExecutionEnvironments?: readonly string[] | undefined
}

const DEFAULT_DV_ENV_RE = /^(?:J?DV|DEV|SANDBOX)/i

/**
 * Returns `true` when authoring writes are permitted for `environment` under `policy`.
 * Blocks PY/PD environments by default.
 *
 * @public
 */
export function isWriteAllowedEnvironment(
  environment: string,
  policy: StudioWritePolicy = {},
): boolean {
  if (!environment.trim()) {
    return false
  }
  if (policy.allowNonDevEnvironments === true) {
    return true
  }
  const pattern = new RegExp(policy.allowedEnvironmentPattern ?? DEFAULT_DV_ENV_RE)
  return pattern.test(environment.trim())
}

/**
 * Returns `true` when live execution, step debugging, or scheduler mutations are permitted for
 * `environment` under `policy`. Authoring overrides (`allowNonDevEnvironments`) never unlock live
 * execution; non-DV environments require an explicit match in `allowLiveExecutionEnvironments`.
 *
 * @public
 */
export function isLiveExecutionAllowedEnvironment(
  environment: string,
  policy: StudioWritePolicy = {},
): boolean {
  const trimmed = environment.trim()
  if (!trimmed) {
    return false
  }
  const allowed = policy.allowLiveExecutionEnvironments
  if (Array.isArray(allowed) && allowed.length > 0) {
    const upper = trimmed.toUpperCase()
    if (
      allowed.some((entry) => typeof entry === 'string' && entry.trim().toUpperCase() === upper)
    ) {
      return true
    }
  }
  if (!DEFAULT_DV_ENV_RE.test(trimmed)) {
    return false
  }
  return policy.allowedEnvironmentPattern === undefined
    ? true
    : new RegExp(policy.allowedEnvironmentPattern).test(trimmed)
}

/**
 * Returns `true` when `path` matches an allowlisted Orchestrator Studio write route and contains
 * no path traversal or header-injection characters.
 *
 * @public
 */
export function isAllowedStudioWritePath(path: string): boolean {
  if (path.includes('..') || path.includes('\\') || /[\r\n]/.test(path)) {
    return false
  }
  return STUDIO_WRITE_ROUTE_PREFIXES.some(
    (prefix) => path === prefix || (prefix.endsWith('/') && path.startsWith(prefix)),
  )
}

/**
 * Optimistic concurrency error thrown before saving when the server's `sourceFingerprint` differs
 * from the caller's baseline snapshot.
 *
 * @public
 */
export class StudioConflictError extends Error {
  readonly omwObjectName: string
  readonly expectedFingerprint: string
  readonly actualFingerprint: string
  readonly serverDoc: OrchestrationDocument

  constructor(options: {
    readonly omwObjectName: string
    readonly expectedFingerprint: string
    readonly actualFingerprint: string
    readonly serverDoc: OrchestrationDocument
  }) {
    super(
      options.expectedFingerprint === options.actualFingerprint
        ? `Studio returned a different object or changed fields for ${options.omwObjectName}. Refresh and review changes before retrying.`
        : `Conflict detected saving ${options.omwObjectName}: expected fingerprint ${options.expectedFingerprint}, but server has ${options.actualFingerprint}. Refresh and review changes before retrying.`,
    )
    this.name = 'StudioConflictError'
    this.omwObjectName = options.omwObjectName
    this.expectedFingerprint = options.expectedFingerprint
    this.actualFingerprint = options.actualFingerprint
    this.serverDoc = options.serverDoc
  }
}

/**
 * Result returned by Orchestrator Studio write lifecycle calls (`reserveUdo`, `saveUdo`, `requestPublish`).
 *
 * @public
 */
export interface StudioWriteResult {
  readonly omwObjectName: string
  readonly lifecycle: UdoLifecycleState
  readonly newFingerprint: string
  readonly message: string
}

/**
 * UDO authoring note returned by `StudioWriteClient.getNotes` / `updateNote`.
 *
 * @public
 */
export interface StudioUdoNote {
  readonly noteId: string
  readonly noteSequence?: number | undefined
  readonly author: string
  readonly updatedAt: string
  readonly text: string
}

/**
 * Contextual OMW project, product code, and note sequence supplied to note mutations.
 *
 * @public
 */
export interface StudioNoteContext {
  readonly noteSequence?: number | undefined
  readonly tokenProjectName?: string | undefined
  readonly productCode?: string | undefined
  readonly description?: string | undefined
  readonly name?: string | undefined
  readonly beforeSend?: (() => void) | undefined
}

/**
 * Optional OMW project and pre-serialized family metadata supplied to `StudioWriteClient.saveUdo`.
 *
 * @public
 */
export interface StudioSaveUdoOptions {
  readonly tokenProjectName?: string | undefined
  readonly metaData?: Readonly<Record<string, unknown>> | undefined
  readonly beforeSend?: (() => void) | undefined
}

/**
 * Payload for `StudioWriteClient.saveAsUdo`.
 *
 * @public
 */
export interface StudioSaveAsRequest {
  readonly sourceOmwObjectName: string
  readonly newName: string
  readonly description: string
  readonly productCode: string
  readonly category?: string | undefined
  readonly udoType: StudioUdoType
  readonly subType?: string | undefined
  readonly tokenProjectName?: string | undefined
  readonly metaData?: Readonly<Record<string, unknown>> | undefined
  readonly doc: OrchestrationDocument
  readonly beforeSend?: (() => void) | undefined
}

/**
 * Result returned when staging an import archive via `StudioWriteClient.stageImportFile`.
 *
 * @public
 */
export interface StudioImportStageResult {
  readonly uniqueId: string
  readonly uploadComplete: boolean
  readonly fileList: readonly string[]
}

/**
 * Dedicated EnterpriseOne Orchestrator Studio workflow lifecycle action.
 *
 * @public
 */
export type StudioWorkflowLifecycleAction = 'create' | 'activate' | 'deactivate'

/**
 * Payload for `StudioWriteClient.dispatchWorkflowAction`.
 *
 * @public
 */
export interface StudioWorkflowActionRequest {
  readonly action: StudioWorkflowLifecycleAction
  readonly processName: string
  readonly version: string
  readonly omwObjectName?: string | undefined
  readonly sourceFingerprint?: string | undefined
  readonly description?: string | undefined
  readonly productCode?: string | undefined
  readonly tokenProjectName?: string | undefined
  readonly metaData?: Readonly<Record<string, unknown>> | undefined
  /** Synchronous final admission/TOCTOU check executed immediately before HTTP dispatch. */
  readonly beforeSend?: (() => void) | undefined
}

/**
 * Confirmed result returned by `StudioWriteClient.dispatchWorkflowAction`.
 *
 * @public
 */
export interface StudioWorkflowActionResult {
  readonly action: StudioWorkflowLifecycleAction
  readonly processName: string
  readonly version: string
  readonly omwObjectName?: string | undefined
  readonly active: boolean
  readonly message: string
}

/**
 * Guarded EnterpriseOne Orchestrator Studio write adapter (Gate 3).
 *
 * @public
 */
export interface StudioWriteClient {
  readonly environment: string
  readonly canWriteInEnvironment: boolean
  /** True when live workflow and lifecycle writes run `beforeSend` synchronously right before `fetch`. */
  readonly supportsDispatchBarrier?: true | undefined
  reserveUdo(
    udoType: StudioUdoType,
    doc: OrchestrationDocument,
    project?: string,
    dispatchOptions?: { readonly beforeSend?: (() => void) | undefined },
  ): Promise<StudioWriteResult>
  unreserveUdo(
    udoType: StudioUdoType,
    doc: OrchestrationDocument,
    project?: string,
    dispatchOptions?: { readonly beforeSend?: (() => void) | undefined },
  ): Promise<StudioWriteResult>
  saveUdo(
    udoType: StudioUdoType,
    doc: OrchestrationDocument,
    subType?: string,
    options?: StudioSaveUdoOptions,
  ): Promise<StudioWriteResult>
  saveAsUdo(request: StudioSaveAsRequest): Promise<StudioWriteResult>
  requestPublish(
    udoType: StudioUdoType,
    doc: OrchestrationDocument,
    noteToApprover: string,
    project?: string,
    dispatchOptions?: { readonly beforeSend?: (() => void) | undefined },
  ): Promise<StudioWriteResult>
  getNotes(udoType: StudioUdoType, omwObjectName: string): Promise<readonly StudioUdoNote[]>
  updateNote(
    udoType: StudioUdoType,
    omwObjectName: string,
    text: string,
    context?: StudioNoteContext,
  ): Promise<StudioUdoNote>
  deleteNote(
    udoType: StudioUdoType,
    omwObjectName: string,
    context?: StudioNoteContext,
  ): Promise<void>
  exportUdoZip(
    omwObjectNames: readonly string[],
    primaryOnly: boolean,
    udoType?: StudioUdoType,
  ): Promise<Uint8Array>
  stageImportFile(
    fileName: string,
    uniqueId: string,
    base64Content: string,
  ): Promise<StudioImportStageResult>
  commitStagedImport(uniqueId: string, selectedFiles: readonly string[]): Promise<readonly string[]>
  dispatchWorkflowAction(request: StudioWorkflowActionRequest): Promise<StudioWorkflowActionResult>
}

/**
 * Reconciliation status returned by `reconcileAmbiguousStudioWrite`.
 *
 * @public
 */
export interface AmbiguousWriteReconciliation {
  readonly status: 'committed' | 'not_committed' | 'diverged' | 'unreachable'
  readonly serverFingerprint?: string | undefined
  readonly serverLifecycle?: UdoLifecycleState | undefined
  readonly detail: string
}

function saveEnvelope(doc: OrchestrationDocument | StudioSingleUdoResponse) {
  return {
    name: doc.name,
    description: doc.description,
    productCode: doc.productCode,
    category: doc.category ?? '',
  }
}

function originalDocument(doc: OrchestrationDocument) {
  // Parsed documents retain their original catalog overrides. Component wrappers without
  // parse context supply their envelope directly, separately from the family metadata.
  return doc.viewContext ? parseOrchestrationMetadata(doc.rawSnapshot, doc.viewContext) : doc
}

function matchesObject(live: StudioSingleUdoResponse, udoType: StudioUdoType, id: string) {
  return live.omwObjectName === id && live.udoType === udoType
}

interface SaveSnapshot {
  readonly envelope: ReturnType<typeof saveEnvelope>
  readonly metaData: Readonly<Record<string, unknown>>
}

const STUDIO_VERSION_RE = /^\d+\.\d+(?:\.\d+){1,2}$/

function isStudioVersionString(value: unknown): boolean {
  return typeof value === 'string' && STUDIO_VERSION_RE.test(value)
}

interface ServerStampContext {
  readonly udoType: StudioUdoType
  readonly expected: SaveSnapshot
  readonly savedId: string | undefined
  readonly before: unknown
  readonly after: unknown
}

const ROOT_META_STAMP_RULES: Readonly<Record<string, (ctx: ServerStampContext) => boolean>> = {
  updateTime: ({ udoType, before, after }) =>
    udoType === 'ORCH' &&
    (before === undefined || typeof before === 'number') &&
    typeof after === 'number',
  omwObjectName: ({ savedId, before, after }) =>
    savedId !== undefined && (before === undefined || before === '') && after === savedId,
  studioVersion: ({ before, after }) =>
    (before === undefined || isStudioVersionString(before)) && isStudioVersionString(after),
  productCode: ({ expected, after }) =>
    expected.envelope.productCode !== '' && after === expected.envelope.productCode,
}

function isAllowedServerStamp(
  udoType: StudioUdoType,
  expected: SaveSnapshot,
  savedId: string | undefined,
  diff: ReturnType<typeof diffWireTrees>[number],
): boolean {
  const field = diff.segments[1]
  const rule = typeof field === 'string' ? ROOT_META_STAMP_RULES[field] : undefined
  return (
    diff.segments.length === 2 &&
    diff.segments[0] === 'metaData' &&
    rule !== undefined &&
    rule({ udoType, expected, savedId, before: diff.before, after: diff.after })
  )
}

function matchesSave(
  udoType: StudioUdoType,
  expected: SaveSnapshot,
  observed: SaveSnapshot,
  savedId?: string,
): boolean {
  return diffWireTrees(expected, observed).every((diff) =>
    isAllowedServerStamp(udoType, expected, savedId, diff),
  )
}

function compareStudioWrite(
  udoType: StudioUdoType,
  baseline: SaveSnapshot,
  intended: SaveSnapshot,
  server: SaveSnapshot,
  savedId?: string,
): 'committed' | 'not_committed' | 'diverged' {
  if (matchesSave(udoType, baseline, intended, savedId)) {
    return 'diverged'
  }
  if (matchesSave(udoType, intended, server, savedId)) {
    return matchesSave(udoType, baseline, server, savedId) ? 'diverged' : 'committed'
  }
  // A changed stamp alone is insufficient evidence that a retry is safe.
  return diffWireTrees(baseline, server).length === 0 ? 'not_committed' : 'diverged'
}

/**
 * Re-reads a UDO after an ambiguous save. Preserve the original rawSnapshot and viewContext
 * on the edited document and pass the same explicit family metadata supplied to saveUdo.
 *
 * @public
 */
export async function reconcileAmbiguousStudioWrite(
  readClient: Pick<StudioReadClient, 'getSingleUdo'>,
  udoType: StudioUdoType,
  omwObjectName: string,
  expectedDoc: OrchestrationDocument,
  intendedMetaData?: Readonly<Record<string, unknown>>,
): Promise<AmbiguousWriteReconciliation> {
  try {
    const original = originalDocument(expectedDoc)
    const baseline = { envelope: saveEnvelope(original), metaData: original.rawSnapshot }
    const hasBaseline =
      computeSourceFingerprint(baseline.metaData) === expectedDoc.sourceFingerprint
    const intended = {
      envelope: saveEnvelope(expectedDoc),
      metaData: prepareStudioWritePayload(udoType, expectedDoc, intendedMetaData, true),
    }
    const single = await readClient.getSingleUdo(udoType, omwObjectName)
    const serverFingerprint = computeSourceFingerprint(single.metaData)
    if (
      !matchesObject(single, udoType, omwObjectName) ||
      (expectedDoc.omwObjectName !== '' && expectedDoc.omwObjectName !== omwObjectName)
    ) {
      return {
        status: 'diverged',
        serverFingerprint,
        serverLifecycle: single.lifecycle,
        detail: `Studio returned a different object. Reload ${omwObjectName} before retrying.`,
      }
    }
    const observed = { envelope: saveEnvelope(single), metaData: single.metaData }
    const status = hasBaseline
      ? compareStudioWrite(udoType, baseline, intended, observed, omwObjectName)
      : 'diverged'
    if (status === 'committed') {
      return {
        status: 'committed',
        serverFingerprint,
        serverLifecycle: single.lifecycle,
        detail: `Server already reflects the intended changes (fp:${serverFingerprint}). Do not re-submit.`,
      }
    }
    if (status === 'not_committed') {
      return {
        status: 'not_committed',
        serverFingerprint,
        serverLifecycle: single.lifecycle,
        detail: `Server still matches the pre-edit snapshot (fp:${serverFingerprint}). Review the changes before retrying.`,
      }
    }
    return {
      status: 'diverged',
      serverFingerprint,
      serverLifecycle: single.lifecycle,
      detail: 'Studio could not confirm the save. Reload and compare the changes before retrying.',
    }
  } catch (caught: unknown) {
    return {
      status: 'unreachable',
      detail: `Could not reach Studio server to reconcile ${omwObjectName}: ${caught instanceof Error ? caught.message : String(caught)}`,
    }
  }
}

/**
 * Options for `createStudioWriteClient`.
 *
 * @public
 */
export interface StudioWriteClientOptions extends ParseAisEndpointOptions {
  readonly session: StudioReadSession
  readonly readClient: Pick<StudioReadClient, 'getActionSecurity' | 'getSingleUdo'>
  readonly policy?: StudioWritePolicy | undefined
  readonly timeoutMs?: number | undefined
  readonly fetch?: FetchLike | undefined
  readonly onSessionExpired?: ((error: AisSessionExpiredError) => void) | undefined
}

interface WriteRuntimeGlobals {
  readonly fetch?: FetchLike
  readonly TextDecoder?: new () => { decode(bytes: Uint8Array): string }
  readonly AbortController?: new () => AbortControllerLike
}

function runtimeGlobals(): WriteRuntimeGlobals {
  return globalThis as unknown as WriteRuntimeGlobals
}

function resolveFetch(provided?: FetchLike): FetchLike {
  if (provided !== undefined) {
    return provided
  }
  const globalFetch = runtimeGlobals().fetch
  if (typeof globalFetch !== 'function') {
    throw new JdeConfigurationError(
      'No fetch implementation is available in this runtime; pass options.fetch explicitly.',
    )
  }
  return (input, init) => globalFetch.call(globalThis, input, init)
}

function encodeFormUrlEncoded(fields: Readonly<Record<string, string>>): string {
  return Object.entries(fields)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&')
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readStr(rec: Record<string, unknown>, key: string): string {
  const val = rec[key]
  return typeof val === 'string' ? val.trim() : ''
}

function encodeSeg(segment: string): string {
  const clean = segment.trim()
  if (clean === '' || clean.includes('/') || clean.includes('..')) {
    throw new Error(`Invalid Studio segment: "${segment}"`)
  }
  return encodeURIComponent(clean)
}

function assertWriteEnvironmentAllowed(environment: string, policy?: StudioWritePolicy): void {
  if (!isWriteAllowedEnvironment(environment, policy)) {
    throw new Error(
      `Online Studio writes are blocked for environment "${environment}". Switch to a DV/Sandbox environment or enable explicit admin override.`,
    )
  }
}

async function assertActionAuthority(
  readClient: Pick<StudioReadClient, 'getActionSecurity'>,
  udoType: StudioUdoType,
  required: 'create' | 'reserve' | 'publish',
): Promise<void> {
  const sec = await readClient.getActionSecurity(udoType)
  if (!sec.objectTypeEnabled) {
    throw new Error(`UDO type ${udoType} is disabled by EnterpriseOne Studio security.`)
  }
  if (required === 'create' && !sec.createAuthority) {
    throw new Error(`Current EnterpriseOne user lacks Create/Save authority for ${udoType}.`)
  }
  if (required === 'reserve' && !sec.reserveAuthority) {
    throw new Error(`Current EnterpriseOne user lacks Reserve/Unreserve authority for ${udoType}.`)
  }
  if (required === 'publish' && !sec.publishAuthority) {
    throw new Error(
      `Current EnterpriseOne user lacks Request Publication authority for ${udoType}.`,
    )
  }
}

async function assertPreSaveFingerprint(
  readClient: Pick<StudioReadClient, 'getSingleUdo'>,
  udoType: StudioUdoType,
  doc: OrchestrationDocument,
): Promise<Readonly<Record<string, unknown>>> {
  const original = saveEnvelope(originalDocument(doc))
  const live = await readClient.getSingleUdo(udoType, doc.omwObjectName)
  const actualFingerprint = computeSourceFingerprint(live.metaData)
  if (
    !matchesObject(live, udoType, doc.omwObjectName) ||
    actualFingerprint !== doc.sourceFingerprint ||
    diffWireTrees(original, saveEnvelope(live)).length
  ) {
    const serverDoc = parseOrchestrationMetadata(live.metaData, {
      omwObjectName: live.omwObjectName,
      name: live.name,
      description: live.description,
      productCode: live.productCode,
      category: live.category,
      lifecycle: live.lifecycle,
    })
    throw new StudioConflictError({
      omwObjectName: doc.omwObjectName,
      expectedFingerprint: doc.sourceFingerprint,
      actualFingerprint,
      serverDoc,
    })
  }
  return live.metaData
}

async function refreshSaveFingerprint(
  readClient: Pick<StudioReadClient, 'getSingleUdo'>,
  udoType: StudioUdoType,
  id: string,
  submitted: SaveSnapshot,
): Promise<string> {
  // Do not adopt another writer's intervening change as the baseline for our submission.
  try {
    const live = await readClient.getSingleUdo(udoType, id)
    if (
      matchesObject(live, udoType, id) &&
      matchesSave(udoType, submitted, { envelope: saveEnvelope(live), metaData: live.metaData }, id)
    ) {
      return computeSourceFingerprint(live.metaData)
    }
  } catch (cause: unknown) {
    throw new OutcomeUnknownError(
      'Could not read the saved object. Check JD Edwards before retrying.',
      { cause },
    )
  }
  throw new OutcomeUnknownError(
    'The saved object differs from the submission. Reload and review the changes before retrying.',
  )
}

function reportExpiry(
  options: StudioWriteClientOptions,
  error: AisSessionExpiredError,
  mutation = false,
): never {
  const notify = async () => options.onSessionExpired?.(error)
  void notify().catch(() => undefined)
  if (mutation && error.dispatch === 'sent') {
    throw new OutcomeUnknownError('Studio session expired. Check JD Edwards before retrying.', {
      cause: error,
    })
  }
  throw error
}

function isSameOriginGateway(origin: string): boolean {
  return origin === '' || origin.startsWith('/')
}

function buildStudioWriteHeaders(
  session: StudioReadSession,
  origin: string,
): Record<string, string> {
  return {
    Accept: 'application/json',
    'Accept-Encoding': 'identity',
    'Content-Type': 'application/json',
    ...(isSameOriginGateway(origin) ? { 'X-Rondo-Studio-Request': '1' } : {}),
    ...(session.token.trim() !== '' ? { 'jde-AIS-Auth': session.token } : {}),
    'jde-AIS-Auth-Device': session.deviceName?.trim() || WRITE_AUTH_DEVICE,
    ...(session.username.trim() !== '' ? { 'jde-User-Name': session.username } : {}),
  }
}

function redactStudioSecretText(text: string, secrets?: readonly string[]): string {
  const ordered = [...new Set((secrets ?? []).filter(Boolean))].sort((a, b) => b.length - a.length)
  return ordered.reduce(
    (acc, s) =>
      acc.replaceAll(s, '[REDACTED]').replaceAll(JSON.stringify(s).slice(1, -1), '[REDACTED]'),
    text.replace(/(authorization\s*:\s*(?:basic|bearer)\s+)\S+/gi, '$1[REDACTED]'),
  )
}

function redactStudioError(cause: unknown, secrets?: readonly string[]): unknown {
  if (!(cause instanceof Error)) {
    return cause
  }
  const msg = redactStudioSecretText(cause.message, secrets)
  if (msg === cause.message) {
    return cause
  }
  if (cause instanceof OutcomeUnknownError) {
    return new OutcomeUnknownError(msg)
  }
  return Object.isFrozen(cause)
    ? new Error(msg)
    : Object.defineProperty(cause, 'message', { value: msg, configurable: true, writable: true })
}

function collectOutgoingSecretValues(v: unknown, seen = new WeakSet<object>()): string[] {
  if (v === null || typeof v !== 'object' || seen.has(v)) {
    return []
  }
  seen.add(v)
  if (Array.isArray(v)) {
    return v.flatMap((item) => collectOutgoingSecretValues(item, seen))
  }
  const rec = v as Record<string, unknown>
  const rowSecret = hasMaskFlag(rec) || isSecretKey(propRowKey(rec))
  const keep = (val: unknown) =>
    typeof val === 'string' && val.length > 0 && !isMaskedServerSecret(val) ? [val] : []
  return Object.entries(rec).flatMap(([k, child]) => [
    ...(isSecretKey(k) || (rowSecret && k === 'value') ? keep(child) : []),
    ...collectOutgoingSecretValues(child, seen),
  ])
}

type StudioPostWrite = (
  path: string,
  body: unknown,
  beforeSend?: () => void,
  secrets?: readonly string[],
) => Promise<unknown>

async function dispatchStudioWriteJson(
  origin: string,
  options: StudioWriteClientOptions,
  path: string,
  body: unknown,
  beforeSend?: () => void,
  redactSecrets?: readonly string[],
): Promise<unknown> {
  if (!isAllowedStudioWritePath(path)) {
    throw new Error(`Studio write client refused non-allowlisted path: ${path}`)
  }
  const readingNotes = path.startsWith('/jderest/studio/udo/getnotes/')
  let parsed: unknown
  try {
    parsed = await sendAisJsonRequest({
      url: origin + path,
      label: `Studio ${path}`,
      headers: buildStudioWriteHeaders(options.session, origin),
      body,
      fetch: options.fetch,
      timeoutMs: options.timeoutMs,
      ...(beforeSend ? { beforeSend } : {}),
    })
  } catch (cause) {
    if (cause instanceof AisSessionExpiredError) {
      reportExpiry(options, cause, !readingNotes)
    }
    throw redactStudioError(cause, redactSecrets)
  }
  if (isPlainRecord(parsed) && readStr(parsed, 'error')) {
    const rawDetail = extractAisErrorMessage(parsed) ?? readStr(parsed, 'error')
    const message = `Studio reported an error: ${redactStudioSecretText(rawDetail, redactSecrets)}`
    throw readingNotes ? new Error(message) : new OutcomeUnknownError(message)
  }
  return parsed
}

function readOptFiniteNum(rec: Record<string, unknown>, key: string): number | undefined {
  const val = rec[key]
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val
  }
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
    return Number(val.trim())
  }
  return undefined
}

function assertValidOrchWireSteps(rawSteps: unknown, path: string): void {
  if (rawSteps === undefined) {
    return
  }
  if (!Array.isArray(rawSteps)) {
    throw new Error(`Refused to save ORCH payload: ${path} must be an array.`)
  }
  for (let i = 0; i < rawSteps.length; i += 1) {
    const item: unknown = rawSteps[i]
    if (!isPlainRecord(item)) {
      throw new Error(`Refused to save ORCH payload: ${path}[${i}] must be a step.`)
    }
    const stepType = item['type']
    const rawSubType = typeof item['subType'] === 'string' ? item['subType'] : undefined
    if (
      typeof stepType !== 'string' ||
      item['subType'] !== rawSubType?.trim() ||
      !isValidNativeWireStepType(stepType, rawSubType)
    ) {
      throw new Error(
        `Refused to save ORCH payload: ${path}[${i}] uses a non-native wire discriminator. Check the step type and subtype.`,
      )
    }
    assertValidOrchWireSteps(item['trueActions'], `${path}[${i}].trueActions`)
    assertValidOrchWireSteps(item['falseActions'], `${path}[${i}].falseActions`)
  }
}

type WPath = readonly WirePathSegment[]
const UI_MASKED_LABELS: ReadonlySet<string> = new Set([
  MASKED_SERVER_SECRET_LABEL.toLowerCase(),
  'masked on server — enter a new value to replace',
  'masked on server - enter a new value to replace',
])
const SECRET_KEY_RE =
  /(?:password|passwd|secret|token|api[-_]?key|private[-_]?key|signing[-_]?key|access[-_]?key|auth[-_]?key|passphrase|credential)/i
const MASK_FLAGS = ['masked', 'isMasked', 'encrypted', 'isSecret'] as const
const isSecretKey = (key: string) =>
  SECRET_KEY_RE.test(key) && !/(?:url|uri|endpoint|project)$/i.test(key)
const hasMaskFlag = (v: unknown): v is Record<string, unknown> =>
  isPlainRecord(v) && MASK_FLAGS.some((k) => v[k] === true)
const propRowKey = (rec: Record<string, unknown>) => readStr(rec, 'key') || readStr(rec, 'name')
const dropVal = (r: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'value'))

function findUiMaskedPath(
  v: unknown,
  path: WPath = [],
  seen = new WeakSet<object>(),
): WPath | undefined {
  if (typeof v === 'string') {
    return UI_MASKED_LABELS.has(v.trim().toLowerCase()) ? path : undefined
  }
  if (v === null || typeof v !== 'object' || seen.has(v)) {
    return undefined
  }
  seen.add(v)
  for (const [k, child] of Array.isArray(v) ? v.entries() : Object.entries(v)) {
    const hit = findUiMaskedPath(child, [...path, k], seen)
    if (hit !== undefined) {
      return hit
    }
  }
  return undefined
}

function isWrappedReplacement(out: unknown, base: unknown): boolean {
  const v = hasMaskFlag(out) && hasMaskFlag(base) ? out['value'] : undefined
  return (
    typeof v === 'string' &&
    v.trim() !== '' &&
    !isMaskedServerSecret(v) &&
    diffWireTrees(dropVal(base as Record<string, unknown>), dropVal(out as Record<string, unknown>))
      .length === 0
  )
}

function matchesBaselineMasked(out: unknown, base: unknown): boolean {
  if (base === undefined || !isMaskedServerSecret(base)) {
    return false
  }
  return (
    diffWireTrees(base, out).length === 0 ||
    isWrappedReplacement(out, base) ||
    (isPlainRecord(out) &&
      isPlainRecord(base) &&
      isWrappedReplacement(out['value'], base['value']) &&
      diffWireTrees(dropVal(base), dropVal(out)).length === 0)
  )
}

const shouldWalkPropEntry = ([k, v]: [string, unknown]) =>
  k !== 'key' && k !== 'name' && (k !== 'value' || (v !== null && typeof v === 'object'))

/**
 * Fail-closed outgoing metadata safety guard blocking UI masked-secret display placeholders,
 * newly injected or mismatched masked sentinels, and masked non-secret property rows.
 *
 * @public
 */
export function assertOutgoingMetaDataSafe(
  udoType: StudioUdoType,
  metaData: Readonly<Record<string, unknown>>,
  baselineMetaData?: Readonly<Record<string, unknown>>,
): void {
  const fail = (detail: string): never => {
    throw new Error(`Refused to save ${udoType} metadata: ${detail}`)
  }
  const uiHit = findUiMaskedPath(metaData)
  if (uiHit !== undefined) {
    fail(`field "${formatWirePath(uiHit)}" contains a masked-secret UI placeholder.`)
  }
  const seen = new WeakSet<object>()
  const isConn = udoType === 'CONNECTIONS'
  const badNonSec = (at: string) =>
    fail(`non-secret ${at} cannot contain a masked secret placeholder.`)
  const badBase = (at: string) =>
    fail(`${at} contains a masked placeholder that does not match the server baseline.`)
  function checkPropRow(
    row: Record<string, unknown>,
    baseList: readonly unknown[],
    used: Set<number>,
    rp: WPath,
  ): void {
    const key = propRowKey(row)
    const secret = isSecretKey(key)
    if (isMaskedServerSecret(row)) {
      if (!key || (!secret && isMaskedServerSecret(row['value']))) {
        badNonSec(`property "${key || formatWirePath(rp)}"`)
      }
      const match = baseList.findIndex(
        (b, idx) =>
          !used.has(idx) &&
          isPlainRecord(b) &&
          propRowKey(b) === key &&
          (secret || hasMaskFlag(b)) &&
          matchesBaselineMasked(row, b),
      )
      if (match === -1) {
        badBase(`property "${key}"`)
      }
      used.add(match)
      return
    }
    Object.entries(row)
      .filter(shouldWalkPropEntry)
      .forEach(([k, v]) => walk(v, undefined, [...rp, k]))
  }
  function checkProps(rows: readonly unknown[], baseRows: unknown, path: WPath) {
    const used = new Set<number>()
    const baseList = Array.isArray(baseRows) ? baseRows : []
    rows.forEach((row, i) => {
      const rp: WPath = [...path, i]
      if (isPlainRecord(row)) {
        checkPropRow(row, baseList, used, rp)
      } else {
        walk(row, undefined, rp)
      }
    })
  }
  function checkEntry(key: string, child: unknown, baseline: unknown, cp: WPath): void {
    const base = isPlainRecord(baseline) && Object.hasOwn(baseline, key) ? baseline[key] : undefined
    if (key === 'properties' && Array.isArray(child)) {
      checkProps(child, base, cp)
    } else if (isSecretKey(key) && isMaskedServerSecret(child)) {
      if (!matchesBaselineMasked(child, base)) {
        badBase(`secret field "${formatWirePath(cp)}"`)
      }
    } else {
      walk(child, base, cp)
    }
  }
  function walk(value: unknown, baseline: unknown, path: WPath): void {
    const isNonSecMasked =
      typeof value === 'string' ? isMaskedServerSecret(value) : hasMaskFlag(value)
    if (isConn && isNonSecMasked) {
      badNonSec(`field "${formatWirePath(path)}"`)
    }
    if (value === null || typeof value !== 'object' || seen.has(value)) {
      return
    }
    seen.add(value)
    if (Array.isArray(value)) {
      const baseArr = Array.isArray(baseline) ? baseline : undefined
      value.forEach((x, i) => walk(x, baseArr?.[i], [...path, i]))
      return
    }
    for (const [key, child] of Object.entries(value)) {
      checkEntry(key, child, baseline, [...path, key])
    }
  }
  walk(metaData, baselineMetaData, [])
}

function wireRecord(source: Readonly<Record<string, unknown>>) {
  const payload: unknown = JSON.parse(JSON.stringify(source))
  if (!isPlainRecord(payload)) {
    throw new Error('Refused to save malformed Studio metadata.')
  }
  return payload
}

function prepareStudioWritePayload(
  udoType: StudioUdoType,
  doc: OrchestrationDocument,
  explicitMetaData: Readonly<Record<string, unknown>> | undefined,
  enforceNativeWireSteps: boolean,
): Record<string, unknown> {
  const source =
    explicitMetaData ?? (udoType === 'ORCH' ? serializeOrchestrationMetadata(doc) : doc.rawSnapshot)
  const serialized = enforceNativeWireSteps ? wireRecord(source) : { ...source }
  if (udoType !== 'ORCH') {
    const payload = serialized
    const steps = payload['steps']
    if (
      enforceNativeWireSteps &&
      Array.isArray(steps) &&
      steps.some(
        (step: unknown) =>
          isPlainRecord(step) &&
          isValidNativeWireStepType(readStr(step, 'type'), readStr(step, 'subType')),
      )
    ) {
      throw new Error(`Refused to save ${udoType} payload containing orchestration steps.`)
    }
    if (
      'orchestrationSteps' in payload ||
      (explicitMetaData === undefined && doc.steps.length > 0)
    ) {
      throw new Error(
        `Refused to save ${udoType} payload contaminated with ORCH-only field "orchestrationSteps". Serialize non-orchestration families with their dedicated component codec.`,
      )
    }
    return payload
  }
  if (enforceNativeWireSteps) {
    assertValidOrchWireSteps(serialized['orchestrationSteps'], 'orchestrationSteps')
    assertValidOrchWireSteps(serialized['steps'], 'steps')
  }
  return serialized
}

function hasWriteFailure(record: Record<string, unknown>, save: boolean): boolean {
  const normalized =
    save && /^(?:saved|ok)$/i.test(readStr(record, 'status'))
      ? { ...record, status: 'SUCCESS' }
      : record
  const failure =
    /\b(?:warnings?|errors?|fail(?:ed|ure)?|rejected|denied|invalid|unsuccessful|not saved|unable to save|cannot save|could not save)\b/i
  return (
    classifyReply(normalized).status !== 'ok' ||
    record['processing'] === true ||
    record['ok'] === false ||
    ('success' in record && record['success'] !== true) ||
    readStr(record, 'errorMessage') !== '' ||
    failure.test(readStr(record, 'status')) ||
    failure.test(readStr(record, 'message'))
  )
}

function writeEvidence(raw: unknown, save = false) {
  const rec = isPlainRecord(raw) ? raw : {}
  const active = isPlainRecord(rec['activeObject']) ? rec['activeObject'] : {}
  if (hasWriteFailure(rec, save) || hasWriteFailure(active, save)) {
    throw new OutcomeUnknownError(
      'Studio did not confirm the change. Check JD Edwards before retrying.',
    )
  }
  const positive = save ? /^(?:saved|ok|success)$/i : /^success$/i
  const confirmed = rec['success'] === true || positive.test(readStr(rec, 'status'))
  return { rec, active, confirmed }
}

function confirmAction(raw: unknown, id: string, expected: UdoLifecycleState | number) {
  const { rec, active, confirmed } = writeEvidence(raw)
  const lifecycle = typeof expected === 'string'
  const activeId = readStr(active, 'omwObjectName')
  const mismatch = [rec, active].some((record) => {
    const object = readStr(record, 'omwObjectName')
    if (object && object !== id) {
      return true
    }
    if (!lifecycle) {
      const sequence = readOptFiniteNum(record, 'noteSequence')
      return expected !== 0 && 'noteSequence' in record && sequence !== expected
    }
    return [record['group'], record['lifecycle']].some(
      (group) =>
        group !== undefined &&
        ((typeof group !== 'string' && typeof group !== 'number') ||
          normalizeLifecycleState(group) !== expected),
    )
  })
  // Gate 3 lifecycle replies can identify the active object without a success flag.
  const identified = lifecycle && activeId === id
  if (mismatch || !(confirmed || identified)) {
    throw new OutcomeUnknownError(
      `Studio did not confirm the change to ${id}. Check JD Edwards before retrying.`,
    )
  }
  return rec
}

function confirmedImport(raw: unknown, uniqueId: string, selected?: readonly string[]): string[] {
  const { rec } = writeEvidence(raw)
  const files: unknown = rec['fileList']
  const selection = new Set(selected)
  if (
    !Array.isArray(files) ||
    !files.length ||
    rec['uploadComplete'] === false ||
    !files.every(
      (file: unknown): file is string => typeof file === 'string' && file.trim() !== '',
    ) ||
    (rec['uniqueId'] !== undefined && rec['uniqueId'] !== uniqueId) ||
    (selected === undefined
      ? rec['uploadComplete'] !== true
      : files.length !== selected.length || files.some((file) => !selection.delete(file)))
  ) {
    throw new OutcomeUnknownError(
      'Studio did not confirm the import files. Check JD Edwards before retrying.',
    )
  }
  return files
}

function confirmedSaveId(
  raw: unknown,
  udoType: StudioUdoType,
  doc: OrchestrationDocument,
  copySource?: string,
): string {
  const { rec, active, confirmed } = writeEvidence(raw, true)
  const existingId = copySource === undefined ? doc.omwObjectName.trim() : ''
  const returnedIds = [readStr(rec, 'omwObjectName'), readStr(active, 'omwObjectName')].filter(
    Boolean,
  )
  const matchesName = [active, rec['metaData']].some(
    (value) => doc.name && isPlainRecord(value) && readStr(value, 'name') === doc.name,
  )
  if (!returnedIds.length && !confirmed && !matchesName) {
    throw new OutcomeUnknownError(
      `Studio did not confirm the save for "${doc.name}". Check the server before retrying.`,
    )
  }
  const savedId = existingId || returnedIds[0]
  if (returnedIds.some((id) => id !== savedId || id === copySource?.trim())) {
    throw new OutcomeUnknownError(
      `Studio returned a different object ID while saving "${doc.name}". Check the server catalog before retrying.`,
    )
  }
  if (!savedId) {
    throw new OutcomeUnknownError(
      `Studio save for new ${udoType} "${doc.name}" returned no omwObjectName. Inspect the server catalog before retrying to avoid duplicate objects.`,
    )
  }
  return savedId
}

function parseSingleNoteItem(item: Record<string, unknown>, index: number): StudioUdoNote {
  const seq = readOptFiniteNum(item, 'noteSequence')
  return {
    noteId: readStr(item, 'noteId') || `note_${index + 1}`,
    ...(seq !== undefined ? { noteSequence: seq } : {}),
    author: readStr(item, 'user') || readStr(item, 'author') || 'JDE',
    updatedAt: readStr(item, 'dateTime') || readStr(item, 'updatedAt') || '',
    text: readStr(item, 'note') || readStr(item, 'text'),
  }
}

function extractNotesArray(raw: unknown): readonly unknown[] {
  if (Array.isArray(raw)) {
    return raw
  }
  if (isPlainRecord(raw) && Array.isArray(raw['notes'])) {
    return raw['notes']
  }
  return []
}

function parseNotesPayload(raw: unknown): readonly StudioUdoNote[] {
  const list = extractNotesArray(raw)
  const out: StudioUdoNote[] = []
  for (let i = 0; i < list.length; i += 1) {
    const item: unknown = list[i]
    if (isPlainRecord(item)) {
      out.push(parseSingleNoteItem(item, i))
    }
  }
  return out
}

const WORKFLOW_VERBS: Readonly<Record<StudioWorkflowLifecycleAction, string>> = {
  create: 'Created',
  activate: 'Activated',
  deactivate: 'Deactivated',
}

type WorkflowActionKey = Pick<
  StudioWorkflowActionRequest,
  'action' | 'processName' | 'version' | 'omwObjectName'
>

function validateWorkflowRequest(request: StudioWorkflowActionRequest) {
  if (!Object.hasOwn(WORKFLOW_VERBS, request.action)) {
    throw new Error(`Unsupported Studio workflow action: "${String(request.action)}"`)
  }
  const processName = request.processName.trim()
  const version = request.version.trim()
  if (processName === '' || version === '') {
    throw new Error('Workflow action requires a non-empty processName and version.')
  }
  return {
    action: request.action,
    processName,
    version,
    omwObjectName: request.omwObjectName?.trim() || undefined,
    sourceFingerprint: request.sourceFingerprint?.trim() || undefined,
    description: request.description,
    productCode: request.productCode,
    tokenProjectName: request.tokenProjectName,
    metaData: request.metaData,
    beforeSend: request.beforeSend,
  }
}

function readScalarStr(rec: Record<string, unknown>, key: string): string {
  const val = rec[key]
  if (typeof val === 'string') {
    return val.trim()
  }
  return typeof val === 'number' && Number.isFinite(val) ? String(val) : ''
}

const WF_STATE_MAP: Readonly<Record<string, 'active' | 'inactive'>> = {
  active: 'active',
  a: 'active',
  inactive: 'inactive',
  inactivated: 'inactive',
  deactivated: 'inactive',
  i: 'inactive',
}

function readWfState(value: unknown): 'active' | 'inactive' | undefined {
  if (typeof value === 'boolean') {
    return value ? 'active' : 'inactive'
  }
  return typeof value === 'string' ? WF_STATE_MAP[value.trim().toLowerCase()] : undefined
}

const WF_WANT: Readonly<Partial<Record<StudioWorkflowLifecycleAction, 'active' | 'inactive'>>> = {
  activate: 'active',
  deactivate: 'inactive',
}
const wantWfState = (action: StudioWorkflowLifecycleAction) => WF_WANT[action]

const readWfProc = (rec: Record<string, unknown>) =>
  readStr(rec, 'processName') || readStr(rec, 'workflowName')

function hasWorkflowActiveMismatch(value: unknown, action: StudioWorkflowLifecycleAction): boolean {
  if (value === undefined) {
    return false
  }
  return typeof value !== 'boolean' || (action !== 'create' && value !== (action === 'activate'))
}

function hasWorkflowRecordMismatch(rec: Record<string, unknown>, exp: WorkflowActionKey): boolean {
  const [proc, ver, omw, act] = [
    readWfProc(rec),
    readScalarStr(rec, 'version'),
    readStr(rec, 'omwObjectName'),
    readStr(rec, 'action').toLowerCase(),
  ]
  const want = wantWfState(exp.action)
  const st = readWfState(rec['status'])
  return [
    proc !== '' && proc !== exp.processName,
    ver !== '' && ver !== exp.version,
    Boolean(exp.omwObjectName) && omw !== '' && omw !== exp.omwObjectName,
    act !== '' && act !== exp.action,
    hasWorkflowActiveMismatch(rec['active'], exp.action),
    Boolean(want && st && st !== want),
  ].some(Boolean)
}

function hasExplicitWorkflowConfirm(
  rec: Record<string, unknown>,
  active: Record<string, unknown>,
  exp: WorkflowActionKey,
): boolean {
  const entries = [rec, active]
  const targetOk = entries.some(
    (e) =>
      readWfProc(e) === exp.processName ||
      (Boolean(exp.omwObjectName) && readStr(e, 'omwObjectName') === exp.omwObjectName),
  )
  const want = wantWfState(exp.action)
  const stateOk =
    !want ||
    entries.some((e) => readWfState(e['active']) === want || readWfState(e['status']) === want)
  return targetOk && stateOk
}

function resolveWorkflowActive(
  rec: Record<string, unknown>,
  active: Record<string, unknown>,
  action: StudioWorkflowLifecycleAction,
): boolean {
  const st =
    readWfState(rec['active'] ?? rec['status']) ?? readWfState(active['active'] ?? active['status'])
  return st !== undefined ? st === 'active' : action === 'activate'
}

async function verifyWorkflowActionReadback(
  readClient: Pick<StudioReadClient, 'getSingleUdo'>,
  exp: WorkflowActionKey,
): Promise<boolean> {
  if (!exp.omwObjectName) {
    return false
  }
  let server: StudioSingleUdoResponse
  try {
    server = await readClient.getSingleUdo('WORKFLOW', exp.omwObjectName)
  } catch (cause: unknown) {
    throw new OutcomeUnknownError(
      `Studio did not confirm workflow ${exp.action} for ${exp.processName} (${exp.version}) and readback failed. Check JD Edwards before retrying.`,
      { cause },
    )
  }
  const meta = isPlainRecord(server.metaData) ? server.metaData : {}
  const [proc, ver, want] = [
    readWfProc(meta),
    readScalarStr(meta, 'version'),
    wantWfState(exp.action),
  ]
  const actual =
    readWfState(meta['active'] ?? meta['status']) ??
    (server.lifecycle === 'inactive' ? 'inactive' : undefined)
  return (
    server.omwObjectName === exp.omwObjectName &&
    proc === exp.processName &&
    (ver === '' || ver === exp.version) &&
    (!want || actual === want)
  )
}

async function assertSavedWorkflowBeforeDispatch(
  readClient: Pick<StudioReadClient, 'getSingleUdo'>,
  req: WorkflowActionKey & { readonly sourceFingerprint?: string | undefined },
): Promise<void> {
  if (!req.omwObjectName || !req.sourceFingerprint) {
    return
  }
  const latest = await readClient.getSingleUdo('WORKFLOW', req.omwObjectName)
  const actualFp = computeSourceFingerprint(latest.metaData)
  if (actualFp !== req.sourceFingerprint) {
    throw new StudioConflictError({
      omwObjectName: req.omwObjectName,
      expectedFingerprint: req.sourceFingerprint,
      actualFingerprint: actualFp,
      serverDoc: parseOrchestrationMetadata(latest.metaData, latest),
    })
  }
  const meta = isPlainRecord(latest.metaData) ? latest.metaData : {}
  const [proc, ver] = [readWfProc(meta), readScalarStr(meta, 'version')]
  if ((proc !== '' && proc !== req.processName) || (ver !== '' && ver !== req.version)) {
    throw new Error(
      `Saved workflow ${req.omwObjectName} identity (${proc} v${ver}) does not match requested ${req.processName} v${req.version}.`,
    )
  }
}

async function confirmWorkflowAction(
  readClient: Pick<StudioReadClient, 'getSingleUdo'>,
  raw: unknown,
  expected: WorkflowActionKey,
  env: string,
): Promise<StudioWorkflowActionResult> {
  const { rec, active, confirmed } = writeEvidence(raw)
  const valid =
    confirmed &&
    !hasWorkflowRecordMismatch(rec, expected) &&
    !hasWorkflowRecordMismatch(active, expected)
  const ok =
    (valid && hasExplicitWorkflowConfirm(rec, active, expected)) ||
    (valid && (await verifyWorkflowActionReadback(readClient, expected)))
  if (!ok) {
    throw new OutcomeUnknownError(
      `Studio did not confirm workflow ${expected.action} for ${expected.processName} (${expected.version}). Check JD Edwards before retrying.`,
    )
  }
  const returnedOmw =
    expected.omwObjectName ??
    (readStr(rec, 'omwObjectName') || readStr(active, 'omwObjectName') || undefined)
  return {
    action: expected.action,
    processName: expected.processName,
    version: expected.version,
    ...(returnedOmw !== undefined ? { omwObjectName: returnedOmw } : {}),
    active: resolveWorkflowActive(rec, active, expected.action),
    message: `${WORKFLOW_VERBS[expected.action]} workflow ${expected.processName} version ${expected.version} in ${env}.`,
  }
}

async function dispatchOfflineWorkflowAction(
  request: StudioWorkflowActionRequest,
  environment: string,
  policy: StudioWritePolicy | undefined,
): Promise<StudioWorkflowActionResult> {
  assertWriteEnvironmentAllowed(environment, policy)
  const { action, processName, version, omwObjectName } = validateWorkflowRequest(request)
  return {
    action,
    processName,
    version,
    ...(omwObjectName !== undefined ? { omwObjectName } : {}),
    active: action === 'activate',
    message: `${WORKFLOW_VERBS[action]} workflow ${processName} version ${version} in ${environment}.`,
  }
}

const ALL_STUDIO_UDO_TYPES: readonly StudioUdoType[] = [
  'ORCH',
  'NTF',
  'SCHEDULE',
  'SREQ',
  'CONNECTIONS',
  'XREF',
  'RULE',
  'WORKFLOW',
  'WIDGET',
  'LEX',
  'WLST',
]

const IMPORT_TYPE_MAP: Readonly<Record<string, StudioUdoType>> = Object.fromEntries(
  (
    [
      ['ORCH', 'orch orchestration orchestrations'],
      ['NTF', 'ntf notification notifications'],
      ['SCHEDULE', 'schedule schedules sch'],
      [
        'SREQ',
        'sreq servicerequest servicerequests formrequest formrequests datarequest datarequests connector connectors custom customrequest customrequests report reports message messages attachment attachments watchlist watchlists',
      ],
      ['CONNECTIONS', 'connection connections conn'],
      ['XREF', 'xref crossreference crossreferences'],
      ['RULE', 'rule rules'],
      ['WORKFLOW', 'workflow workflows wf'],
      ['WIDGET', 'widget widgets'],
      ['LEX', 'lex logicextension logicextensions'],
      ['WLST', 'wlst whitelist whitelists'],
    ] as const
  ).flatMap(([udoType, aliases]) => aliases.split(' ').map((alias) => [alias, udoType])),
)

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function decodeBase64Bytes(base64: string): Uint8Array | undefined {
  const clean = base64.replaceAll(/\s+/g, '')
  if (!clean || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) {
    return undefined
  }
  const out: number[] = []
  for (let i = 0; i < clean.length; i += 4) {
    const [a, b, c, d] = [0, 1, 2, 3].map((k) => {
      const ch = clean.charAt(i + k)
      return ch === '=' ? 0 : BASE64_ALPHABET.indexOf(ch)
    }) as [number, number, number, number]
    const n = (a << 18) | (b << 12) | (c << 6) | d
    out.push((n >> 16) & 0xff)
    if (clean.charAt(i + 2) !== '=') {
      out.push((n >> 8) & 0xff)
    }
    if (clean.charAt(i + 3) !== '=') {
      out.push(n & 0xff)
    }
  }
  return new Uint8Array(out)
}

function extractZipEntryNames(base64Content: string): readonly string[] {
  const bytes = decodeBase64Bytes(base64Content)
  if (!bytes || bytes.length < 30) {
    return []
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const Decoder = runtimeGlobals().TextDecoder
  const decode = (slice: Uint8Array) =>
    Decoder ? new Decoder().decode(slice) : String.fromCharCode(...slice)
  const scan = (sig: number, headerMin: number, lenOff: number, nameOff: number) => {
    const names = new Set<string>()
    for (let i = 0; i + headerMin <= bytes.length; i += 1) {
      if (view.getUint32(i, true) !== sig) {
        continue
      }
      const len = view.getUint16(i + lenOff, true)
      if (len > 0 && i + nameOff + len <= bytes.length) {
        const name = decode(bytes.subarray(i + nameOff, i + nameOff + len)).trim()
        if (name !== '' && !name.endsWith('/')) {
          names.add(name)
        }
      }
    }
    return [...names]
  }
  const central = scan(0x02014b50, 46, 28, 46)
  return central.length > 0 ? central : scan(0x04034b50, 30, 26, 30)
}

function inferImportUdoType(entryName: string): StudioUdoType | undefined {
  for (const seg of entryName.replaceAll('\\', '/').split('/').filter(Boolean)) {
    const bare = seg.trim().replace(/\.[^.]+$/, '')
    const hit =
      IMPORT_TYPE_MAP[bare.toLowerCase().replaceAll(/[\s_-]/g, '')] ??
      IMPORT_TYPE_MAP[(bare.split(/[_-]/, 1)[0] ?? '').toLowerCase()]
    if (hit !== undefined) {
      return hit
    }
  }
  return undefined
}

async function assertImportAuthority(
  readClient: Pick<StudioReadClient, 'getActionSecurity'>,
  entries: readonly string[],
  knownTypes?: ReadonlyMap<string, StudioUdoType>,
): Promise<ReadonlyMap<string, StudioUdoType>> {
  const mapped = new Map<string, StudioUdoType>()
  const types = new Set<StudioUdoType>()
  let unknown = entries.length === 0
  for (const entry of entries) {
    const udoType = knownTypes?.get(entry) ?? inferImportUdoType(entry)
    if (udoType === undefined) {
      unknown = true
    } else {
      mapped.set(entry, udoType)
      types.add(udoType)
    }
  }
  for (const udoType of unknown ? ALL_STUDIO_UDO_TYPES : types) {
    await assertActionAuthority(readClient, udoType, 'create')
  }
  return mapped
}

function createStudioNotesAndImportOps(
  origin: string,
  env: string,
  options: StudioWriteClientOptions,
  postWrite: StudioPostWrite,
): Pick<
  StudioWriteClient,
  | 'getNotes'
  | 'updateNote'
  | 'deleteNote'
  | 'exportUdoZip'
  | 'stageImportFile'
  | 'commitStagedImport'
> {
  const stagedTypesById = new Map<string, ReadonlyMap<string, StudioUdoType>>()
  return {
    async getNotes(udoType, omwObjectName) {
      const path = `/jderest/studio/udo/getnotes/${encodeSeg(udoType)}/${encodeSeg(omwObjectName)}`
      return parseNotesPayload(await postWrite(path, {}))
    },

    async updateNote(udoType, omwObjectName, text, context = {}) {
      assertWriteEnvironmentAllowed(env, options.policy)
      const noteSequence = context.noteSequence ?? 0
      const reply = await postWrite(
        `/jderest/studio/udo/updatenote/${encodeSeg(udoType)}/${encodeSeg(omwObjectName)}`,
        {
          name: context.name ?? omwObjectName,
          description: context.description ?? '',
          productCode: context.productCode ?? '55',
          newNote: text,
          note: text,
          noteSequence,
          user: options.session.username,
          tokenProjectName: context.tokenProjectName ?? '',
        },
        context.beforeSend,
      )
      const rec = confirmAction(reply, omwObjectName, noteSequence)
      const note = parseSingleNoteItem(rec, 0)
      if (!readStr(rec, 'noteId') || (note.text && note.text !== text.trim())) {
        throw new OutcomeUnknownError(
          'Studio did not confirm the note. Check JD Edwards before retrying.',
        )
      }
      return { ...note, noteSequence: note.noteSequence ?? noteSequence, text }
    },

    async deleteNote(udoType, omwObjectName, context) {
      assertWriteEnvironmentAllowed(env, options.policy)
      const noteSequence = context?.noteSequence ?? 0
      const reply = await postWrite(
        `/jderest/studio/udo/deletenote/${encodeSeg(udoType)}/${encodeSeg(omwObjectName)}`,
        {
          name: context?.name ?? omwObjectName,
          description: context?.description ?? '',
          productCode: context?.productCode ?? '55',
          noteSequence,
          user: options.session.username,
          tokenProjectName: context?.tokenProjectName ?? '',
        },
        context?.beforeSend,
      )
      confirmAction(reply, omwObjectName, noteSequence)
    },

    async exportUdoZip(omwObjectNames, primaryOnly, udoType = 'ORCH') {
      if (!omwObjectNames.length || omwObjectNames.some((name) => !name.trim())) {
        throw new Error('Select objects with valid IDs to export.')
      }
      const path = `/jderest/studio/importexport/export/${primaryOnly ? 'true' : 'false'}`
      const fetchFn = resolveFetch(options.fetch)
      const deviceName = options.session.deviceName?.trim() || WRITE_AUTH_DEVICE
      const formBody = encodeFormUrlEncoded({
        token: options.session.token,
        deviceName,
        omwObjectName: omwObjectNames.join(','),
        type: udoType,
      })
      const Controller = runtimeGlobals().AbortController
      const controller = Controller && new Controller()
      const download = fetchFn(`${origin}${path}`, {
        signal: controller?.signal,
        method: 'POST',
        headers: {
          'Accept-Encoding': 'identity',
          'Content-Type': 'application/x-www-form-urlencoded',
          ...(isSameOriginGateway(origin) ? { 'X-Rondo-Studio-Request': '1' } : {}),
          'jde-AIS-Auth': options.session.token,
          'jde-AIS-Auth-Device': deviceName,
          'jde-User-Name': options.session.username,
        },
        body: formBody,
      }).then(async (response) => {
        if (response.status === 401 || response.status === 444) {
          reportExpiry(options, new AisSessionExpiredError(undefined, response.status))
        }
        if (!response.ok) {
          throw new Error(`Studio export ${path} rejected with HTTP ${response.status}.`)
        }
        if (typeof response.arrayBuffer !== 'function') {
          throw new Error(`Studio export ${path} response does not support binary arrayBuffer().`)
        }
        const bytes = new Uint8Array(await response.arrayBuffer())
        // A JSON business error can arrive as application/octet-stream.
        const signature = String.fromCharCode(...bytes.subarray(0, 4))
        if (!['PK\x03\x04', 'PK\x05\x06'].includes(signature)) {
          const Decoder = runtimeGlobals().TextDecoder
          if (Decoder && bytes.find((byte) => byte > 32) === 123) {
            const body: unknown = JSON.parse(new Decoder().decode(bytes))
            const expired =
              isPlainRecord(body) && [body['code'], body['errorCode']].includes('SESSION_EXPIRED')
            if (isInvalidAisTokenReply(body) || expired) {
              reportExpiry(options, new AisSessionExpiredError(undefined, response.status))
            }
          }
          throw new Error('Studio did not return a ZIP archive. Check the export in JD Edwards.')
        }
        return bytes
      })
      try {
        return await withTimeout(download, 'Studio export', options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
      } finally {
        controller?.abort()
      }
    },

    async stageImportFile(fileName, uniqueId, base64Content) {
      assertWriteEnvironmentAllowed(env, options.policy)
      const archiveTypes = await assertImportAuthority(
        options.readClient,
        extractZipEntryNames(base64Content),
      )
      const path = `/jderest/studio/importexport/uploadFile/${encodeSeg(fileName)}/${encodeSeg(uniqueId)}/ZIP/true/1`
      const raw = await postWrite(path, { metaData: base64Content })
      const fileList = confirmedImport(raw, uniqueId)
      const verifiedTypes = await assertImportAuthority(options.readClient, fileList, archiveTypes)
      stagedTypesById.set(uniqueId, new Map([...archiveTypes, ...verifiedTypes]))
      return { uniqueId, uploadComplete: true, fileList }
    },

    async commitStagedImport(uniqueId, selectedFiles) {
      assertWriteEnvironmentAllowed(env, options.policy)
      await assertImportAuthority(options.readClient, selectedFiles, stagedTypesById.get(uniqueId))
      const path = `/jderest/studio/importexport/saveUploadedFile/${encodeSeg(uniqueId)}`
      const raw = await postWrite(path, {
        user: options.session.username,
        metaData: JSON.stringify({ selectedFiles }),
      })
      stagedTypesById.delete(uniqueId)
      return confirmedImport(raw, uniqueId, selectedFiles)
    },
  }
}

function createStudioReserveOps(
  env: string,
  options: StudioWriteClientOptions,
  postWrite: StudioPostWrite,
): Pick<StudioWriteClient, 'reserveUdo' | 'unreserveUdo' | 'requestPublish'> {
  return {
    async reserveUdo(udoType, doc, project, dispatchOptions) {
      assertWriteEnvironmentAllowed(env, options.policy)
      await assertActionAuthority(options.readClient, udoType, 'reserve')
      const reply = await postWrite(
        `/jderest/studio/udo/reserve/${encodeSeg(udoType)}/${encodeSeg(doc.omwObjectName)}`,
        {
          name: doc.name,
          description: doc.description,
          productCode: doc.productCode,
          user: options.session.username,
          ...(project ? { tokenProjectName: project } : {}),
        },
        dispatchOptions?.beforeSend,
      )
      confirmAction(reply, doc.omwObjectName, 'reserved')
      return {
        omwObjectName: doc.omwObjectName,
        lifecycle: 'reserved',
        newFingerprint: doc.sourceFingerprint,
        message: `Reserved ${doc.omwObjectName} in ${env}.`,
      }
    },

    async unreserveUdo(udoType, doc, project, dispatchOptions) {
      assertWriteEnvironmentAllowed(env, options.policy)
      await assertActionAuthority(options.readClient, udoType, 'reserve')
      const reply = await postWrite(
        `/jderest/studio/udo/unreserve/${encodeSeg(udoType)}/${encodeSeg(doc.omwObjectName)}`,
        {
          name: doc.name,
          description: doc.description,
          productCode: doc.productCode,
          user: options.session.username,
          ...(project ? { tokenProjectName: project } : {}),
        },
        dispatchOptions?.beforeSend,
      )
      confirmAction(reply, doc.omwObjectName, 'personal')
      return {
        omwObjectName: doc.omwObjectName,
        lifecycle: 'personal',
        newFingerprint: doc.sourceFingerprint,
        message: `Released reservation on ${doc.omwObjectName}.`,
      }
    },

    async requestPublish(udoType, doc, noteToApprover, project, dispatchOptions) {
      assertWriteEnvironmentAllowed(env, options.policy)
      await assertActionAuthority(options.readClient, udoType, 'publish')
      await assertPreSaveFingerprint(options.readClient, udoType, doc)
      const reply = await postWrite(
        `/jderest/studio/udo/requestpublish/${encodeSeg(udoType)}/${encodeSeg(doc.omwObjectName)}`,
        {
          name: doc.name,
          description: doc.description,
          productCode: doc.productCode,
          user: options.session.username,
          noteToApprover,
          ...(project ? { tokenProjectName: project } : {}),
        },
        dispatchOptions?.beforeSend,
      )
      confirmAction(reply, doc.omwObjectName, 'pendingApproval')
      return {
        omwObjectName: doc.omwObjectName,
        lifecycle: 'pendingApproval',
        newFingerprint: doc.sourceFingerprint,
        message: `Requested OMW publication for ${doc.omwObjectName}.`,
      }
    },
  }
}

/**
 * Creates a guarded online EnterpriseOne Orchestrator Studio write adapter (Gate 3).
 *
 * @public
 */
export function createStudioWriteClient(options: StudioWriteClientOptions): StudioWriteClient {
  const origin = parseAisEndpoint(options.session.endpoint, {
    ...options,
    allowRelative: options.allowRelative ?? true,
  }).replace(/\/(?:jderest)?$/i, '')
  const env = options.session.environment
  const canWrite = isWriteAllowedEnvironment(env, options.policy)
  const postWrite: StudioPostWrite = (path, body, beforeSend, secrets) =>
    dispatchStudioWriteJson(origin, options, path, body, beforeSend, secrets)

  return {
    environment: env,
    canWriteInEnvironment: canWrite,
    supportsDispatchBarrier: true,
    ...createStudioReserveOps(env, options, postWrite),

    async saveUdo(udoType, draft, subType, saveOptions) {
      assertWriteEnvironmentAllowed(env, options.policy)
      const doc = { ...draft }
      const envelope = saveEnvelope(doc)
      const serialized = prepareStudioWritePayload(udoType, doc, saveOptions?.metaData, true)
      const hasExistingId = doc.omwObjectName.trim() !== ''
      assertOutgoingMetaDataSafe(udoType, serialized, hasExistingId ? doc.rawSnapshot : undefined)
      await assertActionAuthority(options.readClient, udoType, 'create')
      if (hasExistingId) {
        const serverBaseline = await assertPreSaveFingerprint(options.readClient, udoType, doc)
        assertOutgoingMetaDataSafe(udoType, serialized, serverBaseline)
      }
      const redactSecrets =
        udoType === 'CONNECTIONS' ? collectOutgoingSecretValues(serialized) : undefined
      const raw = await postWrite(
        `/jderest/studio/udo/save/${encodeSeg(udoType)}`,
        {
          omwObjectName: doc.omwObjectName,
          ...envelope,
          subType: subType ?? '',
          user: options.session.username,
          tokenProjectName: saveOptions?.tokenProjectName ?? '',
          metaData: JSON.stringify(serialized),
        },
        saveOptions?.beforeSend,
        redactSecrets,
      )
      const savedId = confirmedSaveId(raw, udoType, doc)
      return {
        omwObjectName: savedId,
        lifecycle: doc.lifecycle === 'unknown' ? 'personal' : doc.lifecycle,
        newFingerprint: await refreshSaveFingerprint(options.readClient, udoType, savedId, {
          envelope,
          metaData: serialized,
        }),
        message: `Saved ${savedId} to ${env} cleanly.`,
      }
    },

    async saveAsUdo(input) {
      assertWriteEnvironmentAllowed(env, options.policy)
      const request = { ...input }
      const updatedDoc: OrchestrationDocument = {
        ...request.doc,
        name: request.newName,
        description: request.description,
        productCode: request.productCode,
        category: request.category,
      }
      const serialized = prepareStudioWritePayload(
        request.udoType,
        updatedDoc,
        request.metaData,
        true,
      )
      assertOutgoingMetaDataSafe(request.udoType, serialized)
      const envelope = saveEnvelope(updatedDoc)
      await assertActionAuthority(options.readClient, request.udoType, 'create')
      const raw = await postWrite(
        `/jderest/studio/udo/saveas/${encodeSeg(request.udoType)}/${encodeSeg(request.sourceOmwObjectName)}`,
        {
          omwObjectName: request.sourceOmwObjectName,
          ...envelope,
          subType: request.subType ?? '',
          user: options.session.username,
          tokenProjectName: request.tokenProjectName ?? '',
          metaData: JSON.stringify(serialized),
        },
        request.beforeSend,
      )
      const newId = confirmedSaveId(raw, request.udoType, updatedDoc, request.sourceOmwObjectName)
      return {
        omwObjectName: newId,
        lifecycle: 'personal',
        newFingerprint: await refreshSaveFingerprint(options.readClient, request.udoType, newId, {
          envelope,
          metaData: serialized,
        }),
        message: `Created copy ${newId} from ${request.sourceOmwObjectName}.`,
      }
    },

    ...createStudioNotesAndImportOps(origin, env, options, postWrite),

    async dispatchWorkflowAction(request) {
      assertWriteEnvironmentAllowed(env, options.policy)
      const validated = validateWorkflowRequest(request)
      const serializedMeta =
        validated.metaData !== undefined ? wireRecord(validated.metaData) : undefined
      await assertActionAuthority(
        options.readClient,
        'WORKFLOW',
        validated.action === 'create' ? 'create' : 'publish',
      )
      await assertSavedWorkflowBeforeDispatch(options.readClient, validated)
      const beforeSend = () => {
        assertWriteEnvironmentAllowed(env, options.policy)
        if (options.session.environment.trim().toUpperCase() !== env.trim().toUpperCase()) {
          throw new Error(
            `Studio session environment drifted outside "${env}" before workflow ${validated.action} could be sent.`,
          )
        }
        validated.beforeSend?.()
      }
      const reply = await postWrite(
        `/jderest/studio/workflow/${validated.action}`,
        {
          processName: validated.processName,
          version: validated.version,
          ...(validated.omwObjectName ? { omwObjectName: validated.omwObjectName } : {}),
          ...(validated.description !== undefined ? { description: validated.description } : {}),
          ...(validated.productCode !== undefined ? { productCode: validated.productCode } : {}),
          user: options.session.username,
          ...(validated.tokenProjectName ? { tokenProjectName: validated.tokenProjectName } : {}),
          ...(serializedMeta !== undefined ? { metaData: JSON.stringify(serializedMeta) } : {}),
        },
        beforeSend,
      )
      return confirmWorkflowAction(options.readClient, reply, validated, env)
    },
  }
}

function sandboxKey(type: StudioUdoType, id: string): string {
  return `${type}:${id}`
}

function sandboxSnapshot(
  doc: OrchestrationDocument,
  id: string,
  metaData: Readonly<Record<string, unknown>>,
  lifecycle: UdoLifecycleState,
) {
  return parseOrchestrationMetadata(metaData, {
    ...saveEnvelope(doc),
    omwObjectName: id,
    lifecycle,
  })
}

function assertSandboxBaseline(
  current: OrchestrationDocument | undefined,
  doc: OrchestrationDocument,
) {
  const currentFp = current?.sourceFingerprint
  if (!current) {
    return
  }
  const conflict = () => {
    return new StudioConflictError({
      omwObjectName: doc.omwObjectName,
      expectedFingerprint: doc.sourceFingerprint,
      actualFingerprint: current.sourceFingerprint,
      serverDoc: {
        ...sandboxSnapshot(current, current.omwObjectName, current.rawSnapshot, current.lifecycle),
        sourceFingerprint: current.sourceFingerprint,
      },
    })
  }
  if (currentFp !== undefined && currentFp !== doc.sourceFingerprint) {
    throw conflict()
  }
  // A draft may carry edited wire or a previous revision alongside the latest fingerprint.
  // Only compare catalog fields when the original snapshot is available.
  if (
    doc.viewContext &&
    computeSourceFingerprint(doc.rawSnapshot) === doc.sourceFingerprint &&
    diffWireTrees(saveEnvelope(originalDocument(doc)), saveEnvelope(current)).length
  ) {
    throw conflict()
  }
}

interface SandboxNotes {
  lastSequence: number
  readonly entries: Map<number, StudioUdoNote>
}

function writeSandboxNote(
  notesMap: Map<string, SandboxNotes>,
  key: string,
  text: string,
  sequence?: number,
) {
  const notes = notesMap.get(key) ?? {
    lastSequence: 0,
    entries: new Map<number, StudioUdoNote>(),
  }
  if (sequence !== undefined && !notes.entries.has(sequence)) {
    throw new Error('This note no longer exists. Reload the notes and try again.')
  }
  const noteSequence = sequence ?? ++notes.lastSequence
  const note = {
    noteId: `note_${noteSequence}`,
    noteSequence,
    author: 'STUDIO_SANDBOX',
    updatedAt: new Date().toISOString(),
    text,
  }
  notes.entries.set(noteSequence, note)
  notesMap.set(key, notes)
  return { ...note }
}

/**
 * Creates an in-memory sandbox with environment and fingerprint checks. It skips live action
 * security and native step validation. ZIP export is unavailable. Deleting a note requires its sequence.
 *
 * @public
 */
export function createOfflineStudioWriteClient(
  environment = 'SANDBOX',
  policy?: StudioWritePolicy,
): StudioWriteClient {
  const records = new Map<string, OrchestrationDocument>()
  const notesMap = new Map<string, SandboxNotes>()
  const canWrite = isWriteAllowedEnvironment(environment, policy)
  let nextId = 1

  function allocateId(type: StudioUdoType, prefix: string) {
    let id: string
    do {
      id = `${prefix}_${nextId++}`
    } while (records.has(sandboxKey(type, id)) || notesMap.has(sandboxKey(type, id)))
    return id
  }

  function setLifecycle(key: string, doc: OrchestrationDocument, lifecycle: UdoLifecycleState) {
    const current = records.get(key)
    if (current) {
      records.set(key, { ...current, lifecycle })
    } else {
      const baseline = sandboxSnapshot(
        originalDocument(doc),
        doc.omwObjectName,
        doc.rawSnapshot,
        lifecycle,
      )
      records.set(key, { ...baseline, sourceFingerprint: doc.sourceFingerprint })
    }
  }

  function save(
    type: StudioUdoType,
    doc: OrchestrationDocument,
    id: string,
    metaData?: Readonly<Record<string, unknown>>,
    baselineMetaData?: Readonly<Record<string, unknown>>,
  ) {
    const serialized = prepareStudioWritePayload(type, doc, metaData, false)
    assertOutgoingMetaDataSafe(type, serialized, baselineMetaData)
    const saved = sandboxSnapshot(doc, id, serialized, 'personal')
    records.set(sandboxKey(type, id), saved)
    return saved.sourceFingerprint
  }

  return {
    environment,
    canWriteInEnvironment: canWrite,

    async reserveUdo(udoType, doc) {
      assertWriteEnvironmentAllowed(environment, policy)
      setLifecycle(sandboxKey(udoType, doc.omwObjectName), doc, 'reserved')
      return {
        omwObjectName: doc.omwObjectName,
        lifecycle: 'reserved',
        newFingerprint: doc.sourceFingerprint,
        message: `Reserved ${doc.omwObjectName} in ${environment}.`,
      }
    },

    async unreserveUdo(udoType, doc) {
      assertWriteEnvironmentAllowed(environment, policy)
      setLifecycle(sandboxKey(udoType, doc.omwObjectName), doc, 'personal')
      return {
        omwObjectName: doc.omwObjectName,
        lifecycle: 'personal',
        newFingerprint: doc.sourceFingerprint,
        message: `Released reservation on ${doc.omwObjectName}.`,
      }
    },

    async saveUdo(udoType, doc, _subType, saveOptions) {
      assertWriteEnvironmentAllowed(environment, policy)
      const id = doc.omwObjectName.trim() ? doc.omwObjectName : allocateId(udoType, 'SANDBOX')
      assertSandboxBaseline(records.get(sandboxKey(udoType, id)), doc)
      const base = doc.omwObjectName.trim() ? doc.rawSnapshot : undefined
      const nextFp = save(udoType, doc, id, saveOptions?.metaData, base)
      return {
        omwObjectName: id,
        lifecycle: 'personal',
        newFingerprint: nextFp,
        message: `Saved ${id} to ${environment} (fp:${nextFp}).`,
      }
    },

    async saveAsUdo(request) {
      assertWriteEnvironmentAllowed(environment, policy)
      const updatedDoc: OrchestrationDocument = {
        ...request.doc,
        name: request.newName,
        description: request.description,
        productCode: request.productCode,
        category: request.category,
      }
      const newId = allocateId(request.udoType, `${request.sourceOmwObjectName}_COPY`)
      const nextFp = save(request.udoType, updatedDoc, newId, request.metaData)
      return {
        omwObjectName: newId,
        lifecycle: 'personal',
        newFingerprint: nextFp,
        message: `Created copy ${newId} in ${environment}.`,
      }
    },

    async requestPublish(udoType, doc, noteToApprover) {
      assertWriteEnvironmentAllowed(environment, policy)
      const key = sandboxKey(udoType, doc.omwObjectName)
      assertSandboxBaseline(records.get(key), doc)
      setLifecycle(key, doc, 'pendingApproval')
      if (noteToApprover.trim() !== '') {
        writeSandboxNote(notesMap, key, `OMW Request: ${noteToApprover.trim()}`)
      }
      return {
        omwObjectName: doc.omwObjectName,
        lifecycle: 'pendingApproval',
        newFingerprint: doc.sourceFingerprint,
        message: `Submitted ${doc.omwObjectName} for OMW approval.`,
      }
    },

    async getNotes(udoType, omwObjectName) {
      const notes = notesMap.get(sandboxKey(udoType, omwObjectName))
      return notes ? Array.from(notes.entries.values(), (note) => ({ ...note })) : []
    },

    async updateNote(udoType, omwObjectName, text, context) {
      assertWriteEnvironmentAllowed(environment, policy)
      return writeSandboxNote(
        notesMap,
        sandboxKey(udoType, omwObjectName),
        text,
        context?.noteSequence,
      )
    },

    async deleteNote(udoType, omwObjectName, context) {
      assertWriteEnvironmentAllowed(environment, policy)
      if (context?.noteSequence === undefined) {
        throw new Error('Select a note to delete.')
      }
      notesMap.get(sandboxKey(udoType, omwObjectName))?.entries.delete(context.noteSequence)
    },

    async exportUdoZip() {
      throw new Error(
        'ZIP export is unavailable in the offline sandbox. Connect to JD Edwards to export.',
      )
    },

    async stageImportFile(fileName, uniqueId) {
      assertWriteEnvironmentAllowed(environment, policy)
      return { uniqueId, uploadComplete: true, fileList: [fileName] }
    },

    async commitStagedImport(_uniqueId, selectedFiles) {
      assertWriteEnvironmentAllowed(environment, policy)
      return selectedFiles
    },

    dispatchWorkflowAction: (request) =>
      dispatchOfflineWorkflowAction(request, environment, policy),
  }
}
