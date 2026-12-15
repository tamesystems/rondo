import {
  AisSessionExpiredError,
  DEFAULT_TIMEOUT_MS,
  OutcomeUnknownError,
  type AbortControllerLike,
  type FetchLike,
  type FetchResponseLike,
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
import type { StudioReadClient, StudioReadSession } from './studio.ts'
import type { StudioUdoType, UdoLifecycleState } from './udo-catalog.ts'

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
 *
 * @public
 */
export const STUDIO_WRITE_ROUTE_PREFIXES: readonly string[] = [
  '/jderest/studio/udo/reserve/',
  '/jderest/studio/udo/unreserve/',
  '/jderest/studio/udo/save/',
  '/jderest/studio/udo/saveas/',
  '/jderest/studio/udo/requestpublish/',
  '/jderest/studio/udo/getnotes/',
  '/jderest/studio/udo/updatenote/',
  '/jderest/studio/udo/deletenote/',
  '/jderest/studio/clearAllUserCaches',
  '/jderest/studio/importexport/export/',
  '/jderest/studio/importexport/uploadFile/',
  '/jderest/studio/importexport/saveUploadedFile/',
] as const

/**
 * Environment safety policy controlling where Orchestrator Studio writes are permitted.
 *
 * @public
 */
export interface StudioWritePolicy {
  /** Regex matching environments where authoring writes are permitted. Defaults to DV/DEV/SANDBOX. */
  readonly allowedEnvironmentPattern?: RegExp | undefined
  /** Explicit admin override permitting writes to non-DV environments (default: false). */
  readonly allowNonDevEnvironments?: boolean | undefined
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
  if (policy.allowNonDevEnvironments === true) {
    return environment.trim() !== ''
  }
  const pattern = policy.allowedEnvironmentPattern ?? DEFAULT_DV_ENV_RE
  return pattern.test(environment.trim())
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
      `Conflict detected saving ${options.omwObjectName}: expected fingerprint ${options.expectedFingerprint}, but server has ${options.actualFingerprint}. Refresh and review changes before retrying.`,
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
}

/**
 * Optional OMW project and pre-serialized family metadata supplied to `StudioWriteClient.saveUdo`.
 *
 * @public
 */
export interface StudioSaveUdoOptions {
  readonly tokenProjectName?: string | undefined
  readonly metaData?: Readonly<Record<string, unknown>> | undefined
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
 * Guarded EnterpriseOne Orchestrator Studio write adapter (Gate 3).
 *
 * @public
 */
export interface StudioWriteClient {
  readonly environment: string
  readonly canWriteInEnvironment: boolean
  reserveUdo(
    udoType: StudioUdoType,
    doc: OrchestrationDocument,
    project?: string,
  ): Promise<StudioWriteResult>
  unreserveUdo(
    udoType: StudioUdoType,
    doc: OrchestrationDocument,
    project?: string,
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
  exportUdoZip(omwObjectNames: readonly string[], primaryOnly: boolean): Promise<Uint8Array>
  stageImportFile(
    fileName: string,
    uniqueId: string,
    base64Content: string,
  ): Promise<StudioImportStageResult>
  commitStagedImport(uniqueId: string, selectedFiles: readonly string[]): Promise<readonly string[]>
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

function computeSemanticDocFingerprint(doc: OrchestrationDocument): string {
  return computeSourceFingerprint({
    name: doc.name,
    description: doc.description,
    productCode: doc.productCode,
    inputs: doc.inputs.map((i) => ({ name: i.name, type: i.type, required: i.required === true })),
    outputs: doc.outputs.map((o) => ({ name: o.name, source: o.source ?? '' })),
    steps: doc.steps.map((s) => ({
      name: s.name,
      type: s.type,
      udoName: s.udoName ?? '',
      trueCount: s.trueActions.length,
      falseCount: s.falseActions.length,
    })),
  })
}

// Only an orchestration with a visible change in its summary can tolerate server stamps.
// Compare all three metadata records using the same header defaults, without envelope overrides.
function compareOrchestrationSummaries(
  expectedDoc: OrchestrationDocument,
  intended: Readonly<Record<string, unknown>>,
  server: Readonly<Record<string, unknown>>,
): 'committed' | 'not_committed' | 'diverged' {
  const summarize = (metaData: Readonly<Record<string, unknown>>) =>
    computeSemanticDocFingerprint(
      parseOrchestrationMetadata(metaData, { omwObjectName: expectedDoc.omwObjectName }),
    )
  const baselineSemantic = summarize(expectedDoc.rawSnapshot)
  const intendedSemantic = summarize(intended)
  if (intendedSemantic === baselineSemantic) {
    return 'diverged'
  }
  const serverSemantic = summarize(server)
  if (serverSemantic === intendedSemantic) {
    return 'committed'
  }
  return serverSemantic === baselineSemantic ? 'not_committed' : 'diverged'
}

function compareStudioWrite(
  udoType: StudioUdoType,
  expectedDoc: OrchestrationDocument,
  intended: Readonly<Record<string, unknown>>,
  server: Readonly<Record<string, unknown>>,
  serverFingerprint: string,
): 'committed' | 'not_committed' | 'diverged' {
  const intendedFingerprint = computeSourceFingerprint(intended)
  if (
    intendedFingerprint !== expectedDoc.sourceFingerprint &&
    serverFingerprint === expectedDoc.sourceFingerprint
  ) {
    return 'not_committed'
  }
  if (serverFingerprint === intendedFingerprint) {
    return 'committed'
  }
  return udoType === 'ORCH'
    ? compareOrchestrationSummaries(expectedDoc, intended, server)
    : 'diverged'
}

/**
 * Re-reads a UDO after an ambiguous save. Pass the same pre-serialized metadata supplied to
 * saveUdo when editing a component through its family codec. Only ORCH supports semantic
 * comparison, and only when the summary distinguishes the edit from its baseline.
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
    const single = await readClient.getSingleUdo(udoType, omwObjectName)
    const serverFingerprint = computeSourceFingerprint(single.metaData)
    if (
      single.omwObjectName !== omwObjectName ||
      single.udoType !== udoType ||
      (expectedDoc.omwObjectName !== '' && expectedDoc.omwObjectName !== omwObjectName)
    ) {
      return {
        status: 'diverged',
        serverFingerprint,
        serverLifecycle: single.lifecycle,
        detail: `Studio returned a different object. Reload ${omwObjectName} before retrying.`,
      }
    }
    const intended = prepareStudioWritePayload(udoType, expectedDoc, intendedMetaData, false)
    const status = compareStudioWrite(
      udoType,
      expectedDoc,
      intended,
      single.metaData,
      serverFingerprint,
    )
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
      detail: `Server metadata diverged (fp:${serverFingerprint}, expected baseline ${expectedDoc.sourceFingerprint}). Reload and diff before retrying.`,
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
  readonly setTimeout?: (callback: () => void, ms: number) => unknown
  readonly clearTimeout?: (handle: unknown) => void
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

function encodeUtf8Bytes(text: string): Uint8Array {
  const bytes: number[] = []
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 0x80) {
      bytes.push(code)
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      const cp = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      )
      i += 1
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    }
  }
  return new Uint8Array(bytes)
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
): Promise<void> {
  const live = await readClient.getSingleUdo(udoType, doc.omwObjectName)
  const actualFingerprint = computeSourceFingerprint(live.metaData)
  if (actualFingerprint !== doc.sourceFingerprint) {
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
}

async function parseJsonOrText(response: FetchResponseLike): Promise<unknown> {
  const text = await response.text()
  if (text.trim() === '') {
    return {}
  }
  try {
    return JSON.parse(text)
  } catch {
    return { raw: text }
  }
}

function handleStudioWriteResponse(
  response: FetchResponseLike,
  parsed: unknown,
  path: string,
  onSessionExpired?: (error: AisSessionExpiredError) => void,
): unknown {
  if (response.status === 444 || isInvalidAisTokenReply(parsed)) {
    const expired = new AisSessionExpiredError(
      'EnterpriseOne Studio session expired before write completed.',
      response.status,
    )
    onSessionExpired?.(expired)
    throw expired
  }
  if (response.status >= 500) {
    const detail = extractAisErrorMessage(parsed)
    throw new OutcomeUnknownError(
      detail
        ? `${detail} (HTTP ${response.status}). Reconcile server state before retrying.`
        : `Studio write ${path} returned HTTP ${response.status}. Reconcile server state before retrying.`,
    )
  }
  if (!response.ok) {
    const detail = extractAisErrorMessage(parsed)
    throw new Error(
      detail
        ? `Studio write ${path} rejected: ${detail}`
        : `Studio write ${path} rejected with HTTP ${response.status}.`,
    )
  }
  // Oracle 9.2.26.2 Studio returns HTTP 200 with `{ error: "..." }` on validation/duplicate-name failures.
  if (
    isPlainRecord(parsed) &&
    typeof parsed['error'] === 'string' &&
    parsed['error'].trim() !== ''
  ) {
    const message = `Studio write ${path} rejected: ${parsed['error'].trim()}`
    if (path.startsWith('/jderest/studio/udo/save/')) {
      throw new OutcomeUnknownError(message)
    }
    throw new Error(message)
  }
  return parsed
}

function buildStudioWriteHeaders(session: StudioReadSession): Record<string, string> {
  return {
    Accept: 'application/json',
    'Accept-Encoding': 'identity',
    'Content-Type': 'application/json',
    ...(session.token.trim() !== '' ? { 'jde-AIS-Auth': session.token } : {}),
    'jde-AIS-Auth-Device': session.deviceName?.trim() || WRITE_AUTH_DEVICE,
    ...(session.username.trim() !== '' ? { 'jde-User-Name': session.username } : {}),
  }
}

async function dispatchStudioWriteJson(
  origin: string,
  options: StudioWriteClientOptions,
  path: string,
  body: unknown,
): Promise<unknown> {
  if (!isAllowedStudioWritePath(path)) {
    throw new Error(`Studio write client refused non-allowlisted path: ${path}`)
  }
  const fetchFn = resolveFetch(options.fetch)
  const globals = runtimeGlobals()
  const controller =
    typeof globals.AbortController === 'function' ? new globals.AbortController() : undefined
  const timer =
    controller !== undefined && typeof globals.setTimeout === 'function'
      ? globals.setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
      : undefined
  try {
    const response = await fetchFn(`${origin}${path}`, {
      method: 'POST',
      headers: buildStudioWriteHeaders(options.session),
      body: JSON.stringify(body),
      ...(controller !== undefined ? { signal: controller.signal } : {}),
    })
    const parsed = await parseJsonOrText(response)
    return handleStudioWriteResponse(response, parsed, path, options.onSessionExpired)
  } catch (caught: unknown) {
    if (caught instanceof Error && caught.name === 'AbortError') {
      throw new OutcomeUnknownError(
        `Studio write ${path} timed out. Reconcile server state before retrying.`,
      )
    }
    throw caught
  } finally {
    if (timer !== undefined) {
      globals.clearTimeout?.(timer)
    }
  }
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
  if (!Array.isArray(rawSteps)) {
    return
  }
  for (let i = 0; i < rawSteps.length; i += 1) {
    const item: unknown = rawSteps[i]
    if (!isPlainRecord(item)) {
      continue
    }
    const stepType = readStr(item, 'type')
    const rawSubType = typeof item['subType'] === 'string' ? item['subType'] : undefined
    if (!isValidNativeWireStepType(stepType, rawSubType)) {
      const label = readStr(item, 'name') || `${path}[${i}]`
      throw new Error(
        `Refused to save ORCH payload: step "${label}" uses non-native wire discriminator "${stepType || '(empty)'}"${rawSubType ? `/${rawSubType}` : ''}. EnterpriseOne 9.2 requires ServiceRequest + subType or one of the 8 native step types.`,
      )
    }
    assertValidOrchWireSteps(item['trueActions'], `${path}[${i}].trueActions`)
    assertValidOrchWireSteps(item['falseActions'], `${path}[${i}].falseActions`)
  }
}

function prepareStudioWritePayload(
  udoType: StudioUdoType,
  doc: OrchestrationDocument,
  explicitMetaData: Readonly<Record<string, unknown>> | undefined,
  enforceNativeWireSteps: boolean,
): Record<string, unknown> {
  if (udoType !== 'ORCH') {
    const payload: Record<string, unknown> =
      explicitMetaData !== undefined ? { ...explicitMetaData } : { ...doc.rawSnapshot }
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
  const serialized: Record<string, unknown> =
    explicitMetaData !== undefined ? { ...explicitMetaData } : serializeOrchestrationMetadata(doc)
  if (enforceNativeWireSteps) {
    assertValidOrchWireSteps(serialized['orchestrationSteps'], 'orchestrationSteps')
    assertValidOrchWireSteps(serialized['steps'], 'steps')
  }
  return serialized
}

function hasSaveFailure(record: Record<string, unknown>): boolean {
  const { status } = classifyReply(record)
  const failure =
    /\b(?:errors?|fail(?:ed|ure)?|rejected|denied|invalid|unsuccessful|not saved|unable to save|cannot save|could not save)\b/i
  return (
    status === 'error' ||
    status === 'expired' ||
    status === 'invalid' ||
    record['success'] === false ||
    readStr(record, 'errorMessage') !== '' ||
    failure.test(readStr(record, 'status')) ||
    failure.test(readStr(record, 'message'))
  )
}

function hasSaveAcknowledgement(
  rec: Record<string, unknown>,
  active: Record<string, unknown>,
): boolean {
  if (hasSaveFailure(rec) || hasSaveFailure(active)) {
    return false
  }
  return (
    readStr(rec, 'omwObjectName') !== '' ||
    rec['success'] === true ||
    /^(?:saved|ok|success)$/i.test(readStr(rec, 'status')) ||
    Object.values(active).some((value) =>
      typeof value === 'string' ? value.trim() !== '' : value != null,
    ) ||
    isPlainRecord(rec['metaData']) ||
    readStr(rec, 'metaData') !== ''
  )
}

function confirmedSaveId(raw: unknown, udoType: StudioUdoType, doc: OrchestrationDocument): string {
  const rec = isPlainRecord(raw) ? raw : {}
  const active = isPlainRecord(rec['activeObject']) ? rec['activeObject'] : {}
  if (!hasSaveAcknowledgement(rec, active)) {
    throw new OutcomeUnknownError(
      `Studio did not confirm the save for "${doc.name}". Check the server before retrying.`,
    )
  }
  const existingId = doc.omwObjectName.trim()
  const returnedIds = [readStr(rec, 'omwObjectName'), readStr(active, 'omwObjectName')].filter(
    Boolean,
  )
  const savedId = existingId || returnedIds[0]
  if (returnedIds.some((id) => id !== savedId)) {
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

function createStudioNotesAndImportOps(
  origin: string,
  env: string,
  options: StudioWriteClientOptions,
  postWrite: (path: string, body: unknown) => Promise<unknown>,
): Pick<
  StudioWriteClient,
  | 'getNotes'
  | 'updateNote'
  | 'deleteNote'
  | 'exportUdoZip'
  | 'stageImportFile'
  | 'commitStagedImport'
> {
  return {
    async getNotes(udoType, omwObjectName) {
      const raw = await postWrite(
        `/jderest/studio/udo/getnotes/${encodeSeg(udoType)}/${encodeSeg(omwObjectName)}`,
        {},
      )
      return parseNotesPayload(raw)
    },

    async updateNote(udoType, omwObjectName, text, context) {
      assertWriteEnvironmentAllowed(env, options.policy)
      const noteSequence = context?.noteSequence ?? 0
      await postWrite(
        `/jderest/studio/udo/updatenote/${encodeSeg(udoType)}/${encodeSeg(omwObjectName)}`,
        {
          name: context?.name ?? omwObjectName,
          description: context?.description ?? '',
          productCode: context?.productCode ?? '55',
          newNote: text,
          note: text,
          noteSequence,
          user: options.session.username,
          tokenProjectName: context?.tokenProjectName ?? '',
        },
      )
      return {
        noteId: `note_${Date.now().toString(36)}`,
        noteSequence,
        author: options.session.username,
        updatedAt: new Date().toISOString(),
        text,
      }
    },

    async deleteNote(udoType, omwObjectName, context) {
      assertWriteEnvironmentAllowed(env, options.policy)
      await postWrite(
        `/jderest/studio/udo/deletenote/${encodeSeg(udoType)}/${encodeSeg(omwObjectName)}`,
        {
          name: context?.name ?? omwObjectName,
          description: context?.description ?? '',
          productCode: context?.productCode ?? '55',
          noteSequence: context?.noteSequence ?? 0,
          user: options.session.username,
          tokenProjectName: context?.tokenProjectName ?? '',
        },
      )
    },

    async exportUdoZip(omwObjectNames, primaryOnly) {
      const path = `/jderest/studio/importexport/export/${primaryOnly ? 'true' : 'false'}`
      const fetchFn = resolveFetch(options.fetch)
      const formBody = encodeFormUrlEncoded({
        token: options.session.token,
        deviceName: options.session.deviceName?.trim() || WRITE_AUTH_DEVICE,
        omwObjectName: omwObjectNames.join(','),
        type: 'ORCH',
      })
      const response = await fetchFn(`${origin}${path}`, {
        method: 'POST',
        headers: {
          'Accept-Encoding': 'identity',
          'Content-Type': 'application/x-www-form-urlencoded',
          'jde-AIS-Auth': options.session.token,
          'jde-AIS-Auth-Device': options.session.deviceName?.trim() || WRITE_AUTH_DEVICE,
          'jde-User-Name': options.session.username,
        },
        body: formBody,
      })
      if (!response.ok) {
        throw new Error(`Studio export ${path} rejected with HTTP ${response.status}.`)
      }
      if (typeof response.arrayBuffer !== 'function') {
        throw new Error(`Studio export ${path} response does not support binary arrayBuffer().`)
      }
      return new Uint8Array(await response.arrayBuffer())
    },

    async stageImportFile(fileName, uniqueId, base64Content) {
      assertWriteEnvironmentAllowed(env, options.policy)
      const path = `/jderest/studio/importexport/uploadFile/${encodeSeg(fileName)}/${encodeSeg(uniqueId)}/ZIP/true/1`
      const raw = await postWrite(path, { metaData: base64Content })
      const rec = isPlainRecord(raw) ? raw : {}
      const files = Array.isArray(rec['fileList'])
        ? rec['fileList'].filter((x): x is string => typeof x === 'string')
        : [fileName]
      return {
        uniqueId,
        uploadComplete: rec['uploadComplete'] !== false,
        fileList: files,
      }
    },

    async commitStagedImport(uniqueId, selectedFiles) {
      assertWriteEnvironmentAllowed(env, options.policy)
      const path = `/jderest/studio/importexport/saveUploadedFile/${encodeSeg(uniqueId)}`
      const raw = await postWrite(path, {
        user: options.session.username,
        metaData: JSON.stringify({ selectedFiles }),
      })
      const rec = isPlainRecord(raw) ? raw : {}
      return Array.isArray(rec['fileList'])
        ? rec['fileList'].filter((x): x is string => typeof x === 'string')
        : selectedFiles
    },
  }
}

function createStudioReserveOps(
  env: string,
  options: StudioWriteClientOptions,
  postWrite: (path: string, body: unknown) => Promise<unknown>,
): Pick<StudioWriteClient, 'reserveUdo' | 'unreserveUdo' | 'requestPublish'> {
  return {
    async reserveUdo(udoType, doc, project) {
      assertWriteEnvironmentAllowed(env, options.policy)
      await assertActionAuthority(options.readClient, udoType, 'reserve')
      await postWrite(
        `/jderest/studio/udo/reserve/${encodeSeg(udoType)}/${encodeSeg(doc.omwObjectName)}`,
        {
          name: doc.name,
          description: doc.description,
          productCode: doc.productCode,
          user: options.session.username,
          ...(project ? { tokenProjectName: project } : {}),
        },
      )
      return {
        omwObjectName: doc.omwObjectName,
        lifecycle: 'reserved',
        newFingerprint: doc.sourceFingerprint,
        message: `Reserved ${doc.omwObjectName} in ${env}.`,
      }
    },

    async unreserveUdo(udoType, doc, project) {
      assertWriteEnvironmentAllowed(env, options.policy)
      await assertActionAuthority(options.readClient, udoType, 'reserve')
      await postWrite(
        `/jderest/studio/udo/unreserve/${encodeSeg(udoType)}/${encodeSeg(doc.omwObjectName)}`,
        {
          name: doc.name,
          description: doc.description,
          productCode: doc.productCode,
          user: options.session.username,
          ...(project ? { tokenProjectName: project } : {}),
        },
      )
      return {
        omwObjectName: doc.omwObjectName,
        lifecycle: 'personal',
        newFingerprint: doc.sourceFingerprint,
        message: `Released reservation on ${doc.omwObjectName}.`,
      }
    },

    async requestPublish(udoType, doc, noteToApprover, project) {
      assertWriteEnvironmentAllowed(env, options.policy)
      await assertActionAuthority(options.readClient, udoType, 'publish')
      await assertPreSaveFingerprint(options.readClient, udoType, doc)
      await postWrite(
        `/jderest/studio/udo/requestpublish/${encodeSeg(udoType)}/${encodeSeg(doc.omwObjectName)}`,
        {
          name: doc.name,
          description: doc.description,
          productCode: doc.productCode,
          user: options.session.username,
          noteToApprover,
          ...(project ? { tokenProjectName: project } : {}),
        },
      )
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
    allowRelative: true,
  }).replace(/\/jderest$/i, '')
  const env = options.session.environment
  const canWrite = isWriteAllowedEnvironment(env, options.policy)
  const postWrite = (path: string, body: unknown) =>
    dispatchStudioWriteJson(origin, options, path, body)

  return {
    environment: env,
    canWriteInEnvironment: canWrite,
    ...createStudioReserveOps(env, options, postWrite),

    async saveUdo(udoType, doc, subType, saveOptions) {
      assertWriteEnvironmentAllowed(env, options.policy)
      await assertActionAuthority(options.readClient, udoType, 'create')
      if (doc.omwObjectName.trim() !== '') {
        await assertPreSaveFingerprint(options.readClient, udoType, doc)
      }
      const serialized = prepareStudioWritePayload(udoType, doc, saveOptions?.metaData, true)
      const raw = await postWrite(`/jderest/studio/udo/save/${encodeSeg(udoType)}`, {
        omwObjectName: doc.omwObjectName,
        name: doc.name,
        description: doc.description,
        productCode: doc.productCode,
        category: doc.category ?? '',
        subType: subType ?? '',
        user: options.session.username,
        tokenProjectName: saveOptions?.tokenProjectName ?? '',
        metaData: JSON.stringify(serialized),
      })
      const savedId = confirmedSaveId(raw, udoType, doc)
      return {
        omwObjectName: savedId,
        lifecycle: doc.lifecycle === 'unknown' ? 'personal' : doc.lifecycle,
        newFingerprint: computeSourceFingerprint(serialized),
        message: `Saved ${savedId} to ${env} cleanly.`,
      }
    },

    async saveAsUdo(request) {
      assertWriteEnvironmentAllowed(env, options.policy)
      await assertActionAuthority(options.readClient, request.udoType, 'create')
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
      const raw = await postWrite(
        `/jderest/studio/udo/saveas/${encodeSeg(request.udoType)}/${encodeSeg(request.sourceOmwObjectName)}`,
        {
          omwObjectName: request.sourceOmwObjectName,
          name: request.newName,
          description: request.description,
          productCode: request.productCode,
          category: request.category ?? '',
          subType: request.subType ?? '',
          user: options.session.username,
          tokenProjectName: request.tokenProjectName ?? '',
          metaData: JSON.stringify(serialized),
        },
      )
      const rec = isPlainRecord(raw) ? raw : {}
      const active = isPlainRecord(rec['activeObject']) ? rec['activeObject'] : rec
      const newId = readStr(active, 'omwObjectName')
      if (newId === '') {
        throw new OutcomeUnknownError(
          `Studio Save As for "${request.sourceOmwObjectName}" returned no new omwObjectName. Inspect the server catalog before retrying to avoid duplicate copies.`,
        )
      }
      return {
        omwObjectName: newId,
        lifecycle: 'personal',
        newFingerprint: computeSourceFingerprint(serialized),
        message: `Created copy ${newId} from ${request.sourceOmwObjectName}.`,
      }
    },

    ...createStudioNotesAndImportOps(origin, env, options, postWrite),
  }
}

/**
 * Creates an in-memory writable sandbox client implementing all Gate 3 lifecycle and conflict gates.
 *
 * @public
 */
export function createOfflineStudioWriteClient(
  environment = 'SANDBOX',
  policy?: StudioWritePolicy,
): StudioWriteClient {
  const fingerprints = new Map<string, string>()
  const notesMap = new Map<string, StudioUdoNote[]>()
  const canWrite = isWriteAllowedEnvironment(environment, policy)

  return {
    environment,
    canWriteInEnvironment: canWrite,

    async reserveUdo(_udoType, doc) {
      assertWriteEnvironmentAllowed(environment, policy)
      fingerprints.set(doc.omwObjectName, doc.sourceFingerprint)
      return {
        omwObjectName: doc.omwObjectName,
        lifecycle: 'reserved',
        newFingerprint: doc.sourceFingerprint,
        message: `Reserved ${doc.omwObjectName} in ${environment}.`,
      }
    },

    async unreserveUdo(_udoType, doc) {
      assertWriteEnvironmentAllowed(environment, policy)
      return {
        omwObjectName: doc.omwObjectName,
        lifecycle: 'personal',
        newFingerprint: doc.sourceFingerprint,
        message: `Released reservation on ${doc.omwObjectName}.`,
      }
    },

    async saveUdo(udoType, doc, _subType, saveOptions) {
      assertWriteEnvironmentAllowed(environment, policy)
      const currentFp = fingerprints.get(doc.omwObjectName)
      if (currentFp !== undefined && currentFp !== doc.sourceFingerprint) {
        throw new StudioConflictError({
          omwObjectName: doc.omwObjectName,
          expectedFingerprint: doc.sourceFingerprint,
          actualFingerprint: currentFp,
          serverDoc: doc,
        })
      }
      const serialized = prepareStudioWritePayload(udoType, doc, saveOptions?.metaData, false)
      const nextFp = computeSourceFingerprint(serialized)
      fingerprints.set(doc.omwObjectName, nextFp)
      return {
        omwObjectName: doc.omwObjectName,
        lifecycle: 'personal',
        newFingerprint: nextFp,
        message: `Saved ${doc.omwObjectName} to ${environment} (fp:${nextFp}).`,
      }
    },

    async saveAsUdo(request) {
      assertWriteEnvironmentAllowed(environment, policy)
      const serialized = prepareStudioWritePayload(
        request.udoType,
        request.doc,
        request.metaData,
        false,
      )
      const newId = `${request.sourceOmwObjectName}_COPY`
      const nextFp = computeSourceFingerprint(serialized)
      fingerprints.set(newId, nextFp)
      return {
        omwObjectName: newId,
        lifecycle: 'personal',
        newFingerprint: nextFp,
        message: `Created copy ${newId} in ${environment}.`,
      }
    },

    async requestPublish(_udoType, doc, noteToApprover) {
      assertWriteEnvironmentAllowed(environment, policy)
      const existingNotes = notesMap.get(doc.omwObjectName) ?? []
      if (noteToApprover.trim() !== '') {
        notesMap.set(doc.omwObjectName, [
          ...existingNotes,
          {
            noteId: `note_${existingNotes.length + 1}`,
            author: 'STUDIO_SANDBOX',
            updatedAt: new Date().toISOString(),
            text: `OMW Request: ${noteToApprover.trim()}`,
          },
        ])
      }
      return {
        omwObjectName: doc.omwObjectName,
        lifecycle: 'pendingApproval',
        newFingerprint: doc.sourceFingerprint,
        message: `Submitted ${doc.omwObjectName} for OMW approval.`,
      }
    },

    async getNotes(_udoType, omwObjectName) {
      return notesMap.get(omwObjectName) ?? []
    },

    async updateNote(_udoType, omwObjectName, text, context) {
      assertWriteEnvironmentAllowed(environment, policy)
      const existing = notesMap.get(omwObjectName) ?? []
      const noteSequence = context?.noteSequence ?? existing.length + 1
      const note: StudioUdoNote = {
        noteId: `note_${existing.length + 1}`,
        noteSequence,
        author: 'STUDIO_SANDBOX',
        updatedAt: new Date().toISOString(),
        text,
      }
      notesMap.set(omwObjectName, [...existing, note])
      return note
    },

    async deleteNote(_udoType, omwObjectName, context) {
      assertWriteEnvironmentAllowed(environment, policy)
      if (context?.noteSequence !== undefined) {
        const existing = notesMap.get(omwObjectName) ?? []
        notesMap.set(
          omwObjectName,
          existing.filter((n) => n.noteSequence !== context.noteSequence),
        )
        return
      }
      notesMap.delete(omwObjectName)
    },

    async exportUdoZip(omwObjectNames, primaryOnly) {
      return encodeUtf8Bytes(
        JSON.stringify({ exported: omwObjectNames, primaryOnly, environment }, null, 2),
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
  }
}
