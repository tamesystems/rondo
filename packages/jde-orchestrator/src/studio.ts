import {
  isAisAuthError,
  isAisSessionExpiredError,
  isOrchestrationTimeoutError,
  isOutcomeUnknownError,
  sendAisJsonRequest,
  AisAuthError,
  AisSessionExpiredError,
  type AbortControllerLike,
  type AbortSignalLike,
  type AisAuthErrorCode,
  type AisAuthErrorDetails,
  type AisDispatchState,
  type DiscoveredInput,
  type DiscoveredInputFormat,
  type DiscoveredOrchestration,
  type DiscoveredOutput,
  type FetchCacheLike,
  type FetchCredentialsLike,
  type FetchHeadersInitLike,
  type FetchInitLike,
  type FetchLike,
  type FetchResponseLike,
  type HeadersLike,
  type ReadableStreamLike,
  type ReadableStreamReaderLike,
} from '@tamesystems/jde-ais'
import { parseDiscoverResponse } from '@tamesystems/jde-ais/discover'
import {
  classifyReply,
  extractJdeGridRows,
  isInvalidAisTokenReply,
  isJdeConfigurationError,
  parseAisEndpoint,
  type ParseAisEndpointOptions,
} from '@tamesystems/jde-wire'

import { classifyFailureKind, isConfirmedNotFoundReply } from './env-failure.ts'
import { STUDIO_CANONICAL_ROUTES } from './studio-routes.ts'
import { extractUdoInputsFromMetaData, resolveStepUdoType } from './udo-inputs.ts'
import {
  findComponentDescriptor,
  matchComponentByUdo,
  normalizeLifecycleState,
  type OpenApiOperationSummary,
  type StudioComponentId,
  type StudioReadCoverage,
  type StudioReadCoverageResult,
  type StudioReadCoverageStatus,
  type StudioReadProvenance,
  type StudioUdoSubtype,
  type StudioUdoType,
  type StudioVersionInfo,
  type UdoActionSecurity,
  type UdoCatalogItem,
  type UdoDependencyRef,
  type UdoLifecycleState,
} from './udo-catalog.ts'

export { AisAuthError, AisSessionExpiredError } from '@tamesystems/jde-ais'

export type {
  AbortControllerLike,
  AbortSignalLike,
  AisAuthErrorCode,
  AisAuthErrorDetails,
  AisDispatchState,
  DiscoveredInput,
  DiscoveredInputFormat,
  DiscoveredOrchestration,
  DiscoveredOutput,
  FetchCacheLike,
  FetchCredentialsLike,
  FetchHeadersInitLike,
  FetchInitLike,
  FetchLike,
  FetchResponseLike,
  HeadersLike,
  OpenApiOperationSummary,
  ParseAisEndpointOptions,
  ReadableStreamLike,
  ReadableStreamReaderLike,
  StudioComponentId,
  StudioReadCoverage,
  StudioReadCoverageResult,
  StudioReadCoverageStatus,
  StudioReadProvenance,
  StudioUdoSubtype,
  StudioUdoType,
  StudioVersionInfo,
  UdoActionSecurity,
  UdoCatalogItem,
  UdoDependencyRef,
  UdoLifecycleState,
}

// Allowlisted read-only adapter for EnterpriseOne Orchestrator Studio (`/jderest/studio`)
// and public AIS discovery/OpenAPI routes (`/jderest/discover`, `/jderest/v3/open-api-catalog3`).
// Gate 2 enforces strict read-only route allowlisting: zero UDO save/delete/reserve/publish
// endpoints are exposed or permitted by this client.

/**
 * Default AIS auth device header used by Orchestrator Studio sessions (`JDE__Studio`).
 *
 * @public
 */
export const STUDIO_AUTH_DEVICE: string = 'JDE__Studio'

/**
 * Explicit allowlist of read-only Studio and public AIS route prefixes permitted by Gate 2.
 * Derived directly from `STUDIO_CANONICAL_ROUTES`; any write or execute route is refused
 * before network dispatch.
 *
 * @public
 */
export const STUDIO_READ_ROUTE_PREFIXES: readonly string[] = STUDIO_CANONICAL_ROUTES.filter(
  (route) => route.kind === 'read' && route.gatewayOnly !== true,
).map((route) => route.path)

/**
 * Canonical read-only routes for the same-origin Studio Gateway (includes login and defaultconfig
 * discovery alongside `STUDIO_READ_ROUTE_PREFIXES`; never includes execute or write routes).
 *
 * @public
 */
export const STUDIO_GATEWAY_READ_ROUTE_PREFIXES: readonly string[] = STUDIO_CANONICAL_ROUTES.filter(
  (route) => route.kind === 'read',
).map((route) => route.path)

/**
 * Table or Business View column descriptor returned by `/datarequest/getTableOrView`.
 *
 * @public
 */
export interface StudioTableColumnInfo {
  readonly alias: string
  readonly title: string
  readonly dataType: string
  readonly table: string
}

/**
 * Summary of an EnterpriseOne application form returned by `/formrequest/getFormList`.
 *
 * @public
 */
export interface StudioFormSummary {
  readonly formName: string
  readonly title: string
}

/**
 * Summary of an EnterpriseOne application version returned by `/formrequest/getVersionList`.
 *
 * @public
 */
export interface StudioVersionSummary {
  readonly version: string
  readonly title: string
}

/**
 * Control descriptor returned by `/formrequest/getFormSpecs`.
 *
 * @public
 */
export interface StudioFormControlInfo {
  readonly controlId: string
  readonly label: string
  readonly dataType: string
  readonly editable: boolean
}

/** Input descriptor returned by `/orchestrator/getInputs` or `/orchestrator/getStepInputs`. @public */
export interface StudioStepInputInfo {
  readonly name: string
  readonly type: string
  readonly required?: boolean | undefined
  readonly defaultValue?: string | undefined
  readonly description?: string | undefined
}

/** Step descriptor passed to `/orchestrator/getStepInputs`. @public */
export interface StudioStepInputsRequest {
  readonly omwObjectName: string
  readonly stepType?: string | undefined
  readonly subType?: string | undefined
  readonly udoType?: StudioUdoType | undefined
  readonly metaData?: Readonly<Record<string, unknown>> | undefined
}

/** Upstream or step output descriptor returned by `/orchestrator/getAvailableOutputs`. @public */
export interface StudioAvailableOutputInfo {
  readonly name: string
  readonly type: string
  readonly stepId?: string | undefined
  readonly stepName?: string | undefined
  readonly scope?: string | undefined
  readonly isArray?: boolean | undefined
  readonly description?: string | undefined
}

/**
 * Authenticated AIS session descriptor supplied to `createStudioReadClient`.
 *
 * @public
 */
export interface StudioReadSession {
  readonly endpoint: string
  readonly token: string
  readonly username: string
  readonly environment: string
  readonly role: string
  readonly deviceName?: string | undefined
}

/**
 * Environment and role reported by `StudioReadStrictIdentityOptions.observe`.
 *
 * @public
 */
export interface StudioObservedIdentity {
  readonly environment: string
  readonly role?: string | undefined
}

/**
 * Identity that must be confirmed before `createStudioReadClient` sends a request.
 * Values are compared after trimming, without regard to ASCII case.
 *
 * @public
 */
export interface StudioReadStrictIdentityOptions {
  /** Environment the session must be signed in to. */
  readonly environment: string
  /** Role the session must use. When omitted, the observed role is not checked. */
  readonly role?: string | undefined
  /**
   * Reads the current identity from an authoritative source. Concurrent reads share one call.
   * Reads wait until it settles, so give it its own timeout. Do not call the guarded client here.
   */
  readonly observe: () => StudioObservedIdentity | Promise<StudioObservedIdentity>
  /** How long a confirmed identity can be reused, in milliseconds. Defaults to `0` (no reuse). */
  readonly maxAgeMs?: number | undefined
}

/**
 * Configuration options for `createStudioReadClient`.
 *
 * @public
 */
export interface StudioReadClientOptions extends ParseAisEndpointOptions {
  readonly session: StudioReadSession
  readonly timeoutMs?: number | undefined
  readonly fetch?: FetchLike | undefined
  readonly onSessionExpired?: ((error: AisSessionExpiredError) => void) | undefined
  /** Refuses every read before dispatch unless the observed identity matches. */
  readonly strictIdentity?: StudioReadStrictIdentityOptions | undefined
}

/**
 * Normalized response returned by `/jderest/studio/udo/getSingle/{udoType}/{omwObjectName}`.
 *
 * @public
 */
export interface StudioSingleUdoResponse {
  readonly omwObjectName: string
  readonly name: string
  readonly udoType: string
  readonly udoSubtype?: string | undefined
  readonly description: string
  readonly productCode: string
  readonly category?: string | undefined
  readonly lifecycle: UdoLifecycleState
  readonly metaData: Record<string, unknown>
  readonly rawEnvelope: Record<string, unknown>
}

/**
 * Same-origin Studio Gateway status payload returned by `probeStudioGatewayStatus`.
 *
 * @public
 */
export interface StudioGatewayStatusInfo {
  readonly mountPath: string
  readonly environment: string
  readonly writesAllowed: boolean
  readonly hasDevAuth: boolean
  readonly username?: string | undefined
}

/** @public */
export type StudioSchedulerEngineStatus = 'running' | 'stopped' | 'unknown'

/** @public */
export interface StudioSchedulerServiceEntry {
  readonly jobName: string
  readonly serviceName: string
  readonly omwObjectName?: string | undefined
  readonly scheduleName?: string | undefined
  readonly intervalLabel?: string | undefined
  readonly status: 'running' | 'scheduled' | 'paused' | 'error' | 'unknown'
  readonly autoStart: boolean | undefined
  readonly lastRun?: string | undefined
  readonly nextRun?: string | undefined
  readonly lastException?: string | undefined
}

/** @public */
export interface StudioSchedulerData {
  readonly provenance: 'live' | 'sample'
  readonly engineStatus: StudioSchedulerEngineStatus
  readonly autoStartScheduler: boolean | undefined
  readonly services: readonly StudioSchedulerServiceEntry[]
}

/**
 * Allowlisted read-only EnterpriseOne Orchestrator Studio client (Gate 2).
 * Structurally satisfies `EnvCompareSource` from the root `@tamesystems/jde-orchestrator` entrypoint.
 *
 * @public
 */
export interface StudioReadClient {
  readonly mode: 'live' | 'offline'
  readonly environment: string
  readonly username: string
  readonly endpoint: string
  requestReadJson(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown>
  getSchedulerData(): Promise<StudioSchedulerData>
  getStudioVersion(): Promise<StudioVersionInfo>
  getActionSecurity(udoType: StudioUdoType): Promise<UdoActionSecurity>
  getCategories(udoType?: StudioUdoType): Promise<readonly string[]>
  listComponentTreeWithCoverage?(
    family: StudioComponentId,
  ): Promise<StudioReadCoverageResult<UdoCatalogItem>>
  getDependenciesWithCoverage?(
    type: StudioUdoType,
    id: string,
  ): Promise<StudioReadCoverageResult<UdoDependencyRef>>
  listComponentTree(componentId: StudioComponentId): Promise<readonly UdoCatalogItem[]>
  getSingleUdo(udoType: StudioUdoType, omwObjectName: string): Promise<StudioSingleUdoResponse>
  getDependencies(
    udoType: StudioUdoType,
    omwObjectName: string,
  ): Promise<readonly UdoDependencyRef[]>
  discoverOrchestrations(): Promise<readonly DiscoveredOrchestration[]>
  getOpenApiCatalog(): Promise<readonly OpenApiOperationSummary[]>
  getJasMonitorUrl(target: JasLaunchTarget): Promise<string | undefined>
  getTableOrViewSchema(tableOrView: string): Promise<readonly StudioTableColumnInfo[]>
  getApplicationForms(application: string): Promise<readonly StudioFormSummary[]>
  getApplicationVersions(application: string): Promise<readonly StudioVersionSummary[]>
  getFormSpecs(
    formName: string,
    version?: string,
    formMode?: string,
  ): Promise<readonly StudioFormControlInfo[]>
  getInputs(omwObjectName: string, udoType?: StudioUdoType): Promise<readonly StudioStepInputInfo[]>
  getStepInputs(request: StudioStepInputsRequest): Promise<readonly StudioStepInputInfo[]>
  getAvailableOutputs(
    orchestrationMetaData: Readonly<Record<string, unknown>>,
  ): Promise<readonly StudioAvailableOutputInfo[]>
}

const RESPONSE_CHARS_MAX = 4 * 1024 * 1024

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readString(record: Record<string, unknown>, key: string): string {
  const val = record[key]
  return typeof val === 'string' ? val.trim() : ''
}

function readBool(record: Record<string, unknown>, key: string): boolean {
  const val = record[key]
  return val === true || val === 'true'
}

/**
 * Returns `true` if and only if `path` matches the Gate 2 read-only Studio allowlist
 * and contains no path traversal, control characters, or query/fragment smuggling.
 *
 * @public
 */
export function isAllowedStudioReadPath(path: string): boolean {
  if (
    path.includes('..') ||
    path.includes('\\') ||
    /[\r\n?#]/.test(path) ||
    /%2e/i.test(path) ||
    /%5c/i.test(path)
  ) {
    return false
  }
  return STUDIO_READ_ROUTE_PREFIXES.some(
    (prefix) => path === prefix || (prefix.endsWith('/') && path.startsWith(prefix)),
  )
}

function encodeSegment(segment: string): string {
  const clean = segment.trim()
  if (clean === '' || clean.includes('/') || clean.includes('..')) {
    throw new Error(`Invalid Studio path segment: "${segment}"`)
  }
  return encodeURIComponent(clean)
}

function normalizeBaseOrigin(rawEndpoint: string, options: ParseAisEndpointOptions): string {
  const parsed = parseAisEndpoint(rawEndpoint, {
    ...options,
    allowRelative: options.allowRelative ?? true,
  })
  return parsed.replace(/\/jderest$/i, '')
}

function parseMetaDataValue(raw: unknown): Record<string, unknown> {
  let value = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw) as unknown
    } catch (cause) {
      throw new Error('Studio returned invalid UDO metadata.', { cause })
    }
  }
  if (!isPlainRecord(value)) {
    throw new Error('Studio did not return a UDO metadata object.')
  }
  return value
}

function readFirstString(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const val = readString(record, key)
    if (val !== '') {
      return val
    }
  }
  return ''
}

function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const val = readString(record, key)
  return val === '' ? undefined : val
}

const INVALID_SCHEDULER_DATA = 'JD Edwards did not return valid scheduler data.'

function schedulerFlag(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') {
    return value
  }
  if (typeof value === 'string') {
    const flag = value.trim().toLowerCase()
    if (flag === 'true' || flag === 'false') {
      return flag === 'true'
    }
  }
  return undefined
}

function rawSchedulerEngineValue(record: Record<string, unknown>): unknown {
  const top = record['schedulerRunning'] ?? record['running'] ?? record['status']
  if (top !== undefined) {
    return top
  }
  const nested = isPlainRecord(record['scheduler']) ? record['scheduler'] : undefined
  return nested?.['isStarted'] ?? nested?.['running'] ?? nested?.['status']
}

function schedulerEngineStatus(record: Record<string, unknown>): StudioSchedulerEngineStatus {
  const value = rawSchedulerEngineValue(record)
  const flag = schedulerFlag(value)
  if (flag !== undefined) {
    return flag ? 'running' : 'stopped'
  }
  const status = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return status === 'running' || status === 'stopped' ? status : 'unknown'
}

function schedulerServiceStatus(
  record: Record<string, unknown>,
): StudioSchedulerServiceEntry['status'] {
  const status = readString(record, 'status').toLowerCase()
  if (status === 'running' || status === 'executing') {
    return 'running'
  }
  if (
    ['error', 'fail', 'failed', 'failure'].includes(status) ||
    readString(record, 'lastException')
  ) {
    return 'error'
  }
  if (status === 'paused' || status === 'stopped') {
    return 'paused'
  }
  return status === 'scheduled' ? status : 'unknown'
}

function schedulerInterval(record: Record<string, unknown>): string | undefined {
  const interval = readFirstString(record, ['intervalLabel', 'interval', 'scheduleCronString'])
  const minutes = record['scheduleIntervalMinutes']
  return (
    interval || (typeof minutes === 'number' && minutes > 0 ? `Every ${minutes} min` : undefined)
  )
}

function parseSchedulerService(row: unknown): StudioSchedulerServiceEntry {
  if (!isPlainRecord(row)) {
    throw new Error(INVALID_SCHEDULER_DATA)
  }
  const scheduleName = readFirstString(row, [
    'scheduleName',
    'omwScheduleLongName',
    'omwScheduleObjectName',
  ])
  const omwObjectName = readFirstString(row, ['omwObjectName', 'omwServiceObjectName'])
  const serviceName =
    readFirstString(row, ['serviceName', 'serviceLongEndpoint', 'orchestrationName', 'endpoint']) ||
    omwObjectName
  const jobName =
    readFirstString(row, ['jobName', 'name', 'jobEndpointRequested']) || scheduleName || serviceName
  if (!jobName) {
    throw new Error(INVALID_SCHEDULER_DATA)
  }
  return {
    jobName,
    serviceName: serviceName || jobName,
    omwObjectName: omwObjectName || undefined,
    scheduleName: scheduleName || undefined,
    intervalLabel: schedulerInterval(row),
    status: schedulerServiceStatus(row),
    autoStart: schedulerFlag(row['autoStart'] ?? row['autoStartJob']),
    lastRun: readOptionalString(row, 'lastRun'),
    nextRun: readOptionalString(row, 'nextRun'),
    lastException: readOptionalString(row, 'lastException'),
  }
}

/**
 * Parse a Studio scheduler read. A missing list cannot confirm an empty scheduler.
 * @public
 */
export function parseStudioSchedulerData(payload: unknown): StudioSchedulerData {
  if (
    !isPlainRecord(payload) ||
    schedulerFlag(payload['success']) === false ||
    payload['provenance'] === 'sample' ||
    payload['errorMessage']
  ) {
    throw new Error(INVALID_SCHEDULER_DATA)
  }
  // Studio also uses status for engine state, which AIS classifies as a warning.
  const { status } = classifyReply(payload)
  const rows =
    payload['scheduledServices'] ??
    payload['scheduledJobs'] ??
    payload['jobs'] ??
    payload['services']
  if ((status !== 'ok' && status !== 'warning') || !Array.isArray(rows)) {
    throw new Error(INVALID_SCHEDULER_DATA)
  }
  return {
    provenance: 'live',
    engineStatus: schedulerEngineStatus(payload),
    autoStartScheduler: schedulerFlag(payload['autoStartScheduler']),
    services: rows.map(parseSchedulerService),
  }
}

function stripTreeStatusPrefix(id: string): string {
  return id.replace(/^\d+:/, '')
}

function resolveTreeOmwId(attr: Record<string, unknown>): string {
  return readString(attr, 'omwObjectName') || stripTreeStatusPrefix(readString(attr, 'id'))
}

function parseTreeAttrNode(
  attr: Record<string, unknown>,
  fallbackComponentId: StudioComponentId,
  groupName: string,
): UdoCatalogItem | undefined {
  const omwObjectName = resolveTreeOmwId(attr)
  const name = readString(attr, 'name') || omwObjectName
  if (name === '') {
    return undefined
  }
  const desc = findComponentDescriptor(fallbackComponentId)
  const matched =
    matchComponentByUdo(desc.udoType, readString(attr, 'subType') || desc.udoSubtype) ?? desc
  const group = readGroupOrStatusValue(attr) || groupName || 'Unknown'
  return {
    componentId: matched.id,
    udoType: matched.udoType,
    udoSubtype: matched.udoSubtype,
    omwObjectName: omwObjectName || name,
    name,
    description: readString(attr, 'description'),
    productCode: readFirstString(attr, ['prodCode', 'productCode']) || '55',
    category: readOptionalString(attr, 'category'),
    group,
    lifecycle: normalizeLifecycleState(group),
    updatedAt: readOptionalString(attr, 'dateTime'),
    owner: readOptionalString(attr, 'user'),
    isDuplicate: readBool(attr, 'dup') ? true : undefined,
  }
}

function isTreeFolder(attr: Record<string, unknown>): boolean {
  const groupId = readScalarId(attr['groupId'])
  return (
    groupId !== '' && groupId === readScalarId(attr['id']) && !readString(attr, 'omwObjectName')
  )
}

const diagnostics: Readonly<Record<StudioReadCoverageStatus, string>> = {
  denied: 'Access denied. Check your Studio permissions.',
  unreachable: 'Could not reach Studio. Check the server connection and try again.',
  malformed: 'Studio returned unreadable data. Check the response format.',
  truncated: 'Studio returned only part of the list.',
  ok: '',
  empty: '',
}

function denied(value: unknown): boolean {
  const row: Record<string, unknown> = isPlainRecord(value) ? value : { message: value }
  const fields = ['status', 'statusCode', 'message', 'error', 'errorMessage']
  const reason = fields.map((k) => readScalarId(row[k])).join(' ')
  return (
    isAisSessionExpiredError(value) ||
    row['objectTypeEnabled'] === false ||
    /\b(?:401|403|forbidden|access denied|not authorized|unauthorized)\b/i.test(reason)
  )
}

const UNREACHABLE_CODE_RE =
  /^(?:network|cancelled|econnrefused|econnreset|etimedout|enotfound|ehostunreach|enetunreach|eai_again|epipe|err_network|aborterror|timeouterror)$/i

const UNREACHABLE_MESSAGE_RE =
  /\b(?:network|offline|timed?\s*out|timeout|aborted|econnrefused|econnreset|etimedout|enotfound|ehostunreach|enetunreach|eai_again|socket hang up|connection refused|connection reset|connection lost|failed to fetch|fetch failed|unreachable|service unavailable|bad gateway|gateway timeout|http\s*(?:408|5\d\d))\b/i

function errorFields(value: unknown): Record<string, unknown> {
  if (isPlainRecord(value)) {
    return value
  }
  if (value instanceof Error) {
    const ext = value as {
      readonly code?: unknown
      readonly status?: unknown
      readonly statusCode?: unknown
    }
    return {
      name: value.name,
      message: value.message,
      code: ext.code,
      status: ext.status,
      statusCode: ext.statusCode,
    }
  }
  return { message: value }
}

function isTransportOutcomeUnknown(value: unknown): boolean {
  if (!isOutcomeUnknownError(value)) {
    return false
  }
  const cause = (value as { readonly cause?: unknown }).cause
  return (
    !(cause instanceof SyntaxError) &&
    !/\b(?:invalid json|exceeded \d+ characters)\b/i.test(value.message)
  )
}

function unreachable(value: unknown): boolean {
  if (isOrchestrationTimeoutError(value) || isTransportOutcomeUnknown(value)) {
    return true
  }
  if (isAisAuthError(value)) {
    return value.code === 'network' || value.code === 'cancelled'
  }
  const row = errorFields(value)
  const status = Number(row['status'] ?? row['statusCode'])
  if (status === 408 || (status >= 500 && status < 600)) {
    return true
  }
  const code = readScalarId(row['code']) || readScalarId(row['name'])
  if (code !== '' && UNREACHABLE_CODE_RE.test(code)) {
    return true
  }
  const reason = ['message', 'error', 'errorMessage'].map((k) => readScalarId(row[k])).join(' ')
  return UNREACHABLE_MESSAGE_RE.test(reason)
}

function readErrorStatus(error: unknown): StudioReadCoverageStatus {
  if (denied(error)) {
    return 'denied'
  }
  return unreachable(error) ? 'unreachable' : 'malformed'
}

/** @public */
export function classifyStudioReadError(
  error: unknown,
  scope: string,
  provenance: StudioReadProvenance,
): StudioReadCoverage {
  const status = readErrorStatus(error)
  return { scope, provenance, status, skippedCount: 0, diagnostic: diagnostics[status] }
}

class ReadAudit {
  skipped = 0
  malformed = false
  restricted = false
  partial = false
  inspect(row: unknown) {
    this.restricted ||= denied(row)
    if (isPlainRecord(row)) {
      this.partial ||= ['moreRecords', 'hasMore', 'truncated'].some((k) => readBool(row, k))
      this.malformed ||= Boolean(row['errorMessage'] || row['error'] || row['success'] === false)
    }
  }
  finish<T>(
    items: readonly T[],
    scope: string,
    direction?: StudioReadCoverage['direction'],
  ): StudioReadCoverageResult<T> {
    let status: StudioReadCoverageStatus = items.length ? 'ok' : 'empty'
    if (this.skipped || this.malformed) {
      status = 'malformed'
    }
    status = this.partial ? 'truncated' : status
    status = this.restricted ? 'denied' : status
    const diagnostic = diagnostics[status]
    const skippedCount = this.skipped
    return {
      items,
      coverage: {
        scope,
        status,
        skippedCount,
        provenance: 'live',
        diagnostic,
        ...(direction !== undefined ? { direction } : {}),
      },
    }
  }
}

const MAX_TREE_DEPTH = 16

function collectLeafAttr(
  audit: ReadAudit,
  attr: Record<string, unknown>,
  componentId: StudioComponentId,
  groupName: string,
): readonly UdoCatalogItem[] {
  if (isTreeFolder(attr)) {
    return []
  }
  const parsed = parseTreeAttrNode(attr, componentId, groupName)
  if (parsed === undefined) {
    audit.skipped += 1
    return []
  }
  return [parsed]
}

function collectChildNode(
  audit: ReadAudit,
  child: unknown,
  componentId: StudioComponentId,
  groupName: string,
  depth: number,
): readonly UdoCatalogItem[] {
  if (!isPlainRecord(child)) {
    audit.skipped += 1
    return []
  }
  audit.malformed ||= 'children' in child && !Array.isArray(child['children'])
  audit.inspect(child)
  if (Array.isArray(child['children']) && child['children'].length > 0) {
    return collectEntryItems(audit, child, componentId, groupName, depth + 1)
  }
  const childAttr = isPlainRecord(child['attr']) ? child['attr'] : child
  audit.inspect(childAttr)
  return collectLeafAttr(audit, childAttr, componentId, groupName)
}

function collectEntryItems(
  audit: ReadAudit,
  entry: Record<string, unknown>,
  componentId: StudioComponentId,
  inheritedGroup = '',
  depth = 0,
): readonly UdoCatalogItem[] {
  const groupAttr = isPlainRecord(entry['attr']) ? entry['attr'] : entry
  audit.inspect(groupAttr)
  const groupName =
    readGroupOrStatusValue(groupAttr) || readGroupOrStatusValue(entry) || inheritedGroup
  const children = Array.isArray(entry['children']) ? entry['children'] : []
  if (children.length === 0) {
    return collectLeafAttr(audit, groupAttr, componentId, groupName)
  }
  if (depth >= MAX_TREE_DEPTH) {
    audit.partial = true
    return []
  }
  const items: UdoCatalogItem[] = []
  for (const child of children) {
    items.push(...collectChildNode(audit, child, componentId, groupName, depth))
  }
  return items
}

/**
 * Parses a Studio `/udo/getTreeList` or `/udo/getTreeListForSubType` response into normalized `UdoCatalogItem` records.
 *
 * @public
 */
export function parseStudioTreeList(
  payload: unknown,
  componentId: StudioComponentId,
): readonly UdoCatalogItem[] {
  return parseStudioTreeListWithCoverage(payload, componentId).items
}

/** @public */
export function parseStudioTreeListWithCoverage(
  payload: unknown,
  componentId: StudioComponentId,
): StudioReadCoverageResult<UdoCatalogItem> {
  const audit = new ReadAudit()
  if (!Array.isArray(payload)) {
    audit.inspect(payload)
    audit.malformed = true
    return audit.finish([], componentId)
  }
  const items: UdoCatalogItem[] = []
  for (const entry of payload) {
    if (isPlainRecord(entry)) {
      audit.malformed ||= 'children' in entry && !Array.isArray(entry['children'])
      audit.inspect(entry)
      items.push(...collectEntryItems(audit, entry, componentId))
    } else {
      audit.skipped++
    }
  }
  return audit.finish(items, componentId)
}

function readGroupOrStatusValue(
  item: Record<string, unknown>,
  preferred: 'group' | 'status' = 'group',
): string {
  const group = readScalarId(item['group'])
  const status = readScalarId(item['status'])
  return preferred === 'status' ? status || group : group || status
}

const ITEM_DIRECTION_MAP: Readonly<Record<string, 'uses' | 'usedBy'>> = {
  uses: 'uses',
  forward: 'uses',
  usedby: 'usedBy',
  reverse: 'usedBy',
}

function parseSingleDependency(
  item: Record<string, unknown>,
  direction?: 'uses' | 'usedBy',
): UdoDependencyRef | undefined {
  const omwObjectName = readFirstString(item, ['omwObjectName', 'udoId', 'id'])
  const name = readFirstString(item, ['name', 'udoName']) || omwObjectName
  if (omwObjectName === '' && name === '') {
    return undefined
  }
  const subType = readFirstString(item, ['udoSubType', 'subTypeLongValue', 'subType'])
  const itemDirection = ITEM_DIRECTION_MAP[readString(item, 'direction').toLowerCase()]
  // Live 9.2.26.2 `/udo/dependencies/{type}/{omwObjectName}` returns reverse references (`usedBy`)
  // carrying `typeCode` (e.g. `ORCH`) and numeric `group` (`0`=Personal, `4`=Shared).
  const hasLiveTypeCode = readString(item, 'typeCode') !== ''
  return {
    direction: direction ?? itemDirection ?? (hasLiveTypeCode ? 'usedBy' : 'uses'),
    omwObjectName: omwObjectName || name,
    name: name || omwObjectName,
    udoType: readFirstString(item, ['typeCode', 'udoType', 'type']) || 'ORCH',
    udoSubtype: subType === '' ? undefined : subType,
    description: readOptionalString(item, 'description'),
    lifecycle: normalizeLifecycleState(readGroupOrStatusValue(item, 'status')),
  }
}

function collectDependencyList(
  audit: ReadAudit,
  raw: unknown,
  direction?: 'uses' | 'usedBy',
): readonly UdoDependencyRef[] {
  if (!Array.isArray(raw)) {
    audit.malformed = true
    return []
  }
  const out: UdoDependencyRef[] = []
  for (const item of raw) {
    if (!isPlainRecord(item)) {
      continue
    }
    audit.inspect(item)
    const parsed = parseSingleDependency(item, direction)
    if (parsed !== undefined) {
      out.push(parsed)
    }
  }
  audit.skipped += raw.length - out.length
  return out
}

/**
 * Parses a Studio `/udo/dependencies` response into normalized `UdoDependencyRef` edges.
 *
 * @public
 */
export function parseStudioDependencies(payload: unknown): readonly UdoDependencyRef[] {
  return parseStudioDependenciesWithCoverage(payload).items
}

function resolveDependencyDirection(
  hasForwardKey: boolean,
  hasReverseKey: boolean,
): StudioReadCoverage['direction'] {
  if (hasForwardKey && hasReverseKey) {
    return 'both'
  }
  if (hasForwardKey) {
    return 'forward'
  }
  return hasReverseKey ? 'reverse' : undefined
}

const FORWARD_DEP_KEYS = ['uses', 'children', 'dependenciesUsed'] as const
const REVERSE_DEP_KEYS = ['dependents', 'usedBy', 'parents'] as const
const PAYLOAD_DIRECTION_MAP: Readonly<Record<string, StudioReadCoverage['direction']>> = {
  forward: 'forward',
  uses: 'forward',
  reverse: 'reverse',
  usedby: 'reverse',
  both: 'both',
}

function explicitKeyDirection(
  isForward: boolean,
  isReverse: boolean,
  payloadDir: StudioReadCoverage['direction'],
): 'uses' | 'usedBy' | undefined {
  if (isForward || (!isReverse && payloadDir === 'forward')) {
    return 'uses'
  }
  if (isReverse || payloadDir === 'reverse') {
    return 'usedBy'
  }
  return undefined
}

/** @public */
export function parseStudioDependenciesWithCoverage(
  payload: unknown,
  scope = 'dependencies',
): StudioReadCoverageResult<UdoDependencyRef> {
  const audit = new ReadAudit()
  audit.inspect(payload)
  if (!isPlainRecord(payload)) {
    // Live Studio `/udo/dependencies` returns a bare array of reverse references (where-used),
    // so bare arrays always parse as reverse-only regardless of item fields like `typeCode`.
    const items = collectDependencyList(audit, payload, 'usedBy')
    const direction = Array.isArray(payload) ? 'reverse' : undefined
    return audit.finish(items, scope, direction)
  }
  const keys = [...FORWARD_DEP_KEYS, 'dependencies', ...REVERSE_DEP_KEYS].filter(
    (key) => key in payload,
  )
  audit.malformed ||= !keys.length || classifyReply(payload).status !== 'ok'
  const payloadDir = PAYLOAD_DIRECTION_MAP[readString(payload, 'direction').toLowerCase()]
  let hasForward = payloadDir === 'forward' || payloadDir === 'both'
  let hasReverse = payloadDir === 'reverse' || payloadDir === 'both'
  const items = keys.flatMap((key) => {
    const isForward = (FORWARD_DEP_KEYS as readonly string[]).includes(key)
    const isReverse = (REVERSE_DEP_KEYS as readonly string[]).includes(key)
    const explicitDir = explicitKeyDirection(isForward, isReverse, payloadDir)
    const parsed = collectDependencyList(audit, payload[key], explicitDir)
    hasForward ||= isForward || (!isReverse && parsed.some((item) => item.direction === 'uses'))
    hasReverse ||= isReverse || (!isForward && parsed.some((item) => item.direction === 'usedBy'))
    return parsed
  })
  const direction = keys.length ? resolveDependencyDirection(hasForward, hasReverse) : undefined
  return audit.finish(items, scope, direction)
}

async function readCovered<T>(
  client: StudioReadClient,
  scope: string,
  read: () => Promise<StudioReadCoverageResult<T>> | Promise<readonly T[]>,
): Promise<StudioReadCoverageResult<T>> {
  const provenance = client.mode === 'offline' ? 'sample' : 'live'
  try {
    const items = await read()
    if ('coverage' in items) {
      return items
    }
    const status = items.length ? 'ok' : 'empty'
    return { items, coverage: { scope, status, provenance, diagnostic: '', skippedCount: 0 } }
  } catch (error) {
    const coverage = classifyStudioReadError(error, scope, provenance)
    return { items: [], coverage }
  }
}

/** @public */
export function readStudioComponentTree(
  client: StudioReadClient,
  family: StudioComponentId,
): Promise<StudioReadCoverageResult<UdoCatalogItem>> {
  const read = () =>
    client.listComponentTreeWithCoverage?.(family) ?? client.listComponentTree(family)
  return readCovered(client, family, read)
}

/** @public */
export function readStudioDependencies(
  client: StudioReadClient,
  type: StudioUdoType,
  id: string,
): Promise<StudioReadCoverageResult<UdoDependencyRef>> {
  const read = () =>
    client.getDependenciesWithCoverage?.(type, id) ?? client.getDependencies(type, id)
  return readCovered(client, `${type}/${id}`, read)
}

function completeItems<T>({ items, coverage }: StudioReadCoverageResult<T>): readonly T[] {
  if (coverage.diagnostic) {
    throw new Error(coverage.diagnostic)
  }
  return items
}

function extractSchemaPropertyNames(schemaContainer: unknown): readonly string[] {
  if (!isPlainRecord(schemaContainer) || !isPlainRecord(schemaContainer['properties'])) {
    return []
  }
  return Object.keys(schemaContainer['properties'])
}

function readNestedRecord(root: unknown, keys: readonly string[]): unknown {
  let cursor = root
  for (const key of keys) {
    if (!isPlainRecord(cursor)) {
      return undefined
    }
    cursor = cursor[key]
  }
  return cursor
}

function parseOpenApiMethodOp(
  path: string,
  method: string,
  op: Record<string, unknown>,
): OpenApiOperationSummary {
  const reqSchema = readNestedRecord(op, ['requestBody', 'content', 'application/json', 'schema'])
  const okSchema = readNestedRecord(op, [
    'responses',
    '200',
    'content',
    'application/json',
    'schema',
  ])
  return {
    path,
    method: method.toUpperCase(),
    summary: readOptionalString(op, 'summary'),
    description: readOptionalString(op, 'description'),
    requestProperties: extractSchemaPropertyNames(reqSchema),
    responseProperties: extractSchemaPropertyNames(okSchema),
  }
}

/**
 * Parses an AIS `/jderest/v3/open-api-catalog3` OpenAPI v3 document into operation summaries.
 *
 * @public
 */
export function parseOpenApiCatalog3(payload: unknown): readonly OpenApiOperationSummary[] {
  if (!isPlainRecord(payload) || !isPlainRecord(payload['paths'])) {
    return []
  }
  const results: OpenApiOperationSummary[] = []
  for (const [path, methods] of Object.entries(payload['paths'])) {
    if (!isPlainRecord(methods)) {
      continue
    }
    for (const [method, op] of Object.entries(methods)) {
      if (/^(get|put|post|delete|options|head|patch|trace)$/.test(method) && isPlainRecord(op)) {
        results.push(parseOpenApiMethodOp(path, method, op))
      }
    }
  }
  return results
}

/**
 * Native EnterpriseOne destinations available from the Studio Tools menu.
 *
 * @public
 */
export type JasLaunchTarget =
  | 'e1Home'
  | 'monitor'
  | 'stateful'
  | 'workflow'
  | 'udoManagement'
  | 'crossReference'
  | 'whiteList'

const JAS_LAUNCH_OIDS: Record<Exclude<JasLaunchTarget, 'e1Home'>, string> = {
  monitor: 'P980060X_W980060XB',
  stateful: 'P980080_W980080A',
  workflow: 'P98860X_W98860XA',
  udoManagement: 'P98220U_W98220UA',
  crossReference: 'P952000_W952000A',
  whiteList: 'P952000_W952000A',
}

function isValidJasHost(host: string): boolean {
  const labels = host.split('.')
  // Reject ambiguous numeric hosts that browsers reinterpret as IPv4.
  if (/(?:^|\.)(?:\d+|0x[\da-f]*)$/i.test(host)) {
    return (
      labels.length === 4 &&
      labels.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)
    )
  }
  return (
    host.length <= 253 &&
    labels.every((part) => part.length <= 63 && !part.startsWith('-') && !part.endsWith('-'))
  )
}

function jasOrigin(raw: string): string | undefined {
  if (/[\p{Cc}\\]/u.test(raw)) {
    return undefined
  }
  const authority = /^https?:\/\/([^/?#\s]+)/i.exec(raw.trim())
  if (!authority?.[1] || /\s/.test(raw.trim())) {
    return undefined
  }
  const host = authority[1].split(':')[0] ?? ''
  if (!host.startsWith('[') && !isValidJasHost(host)) {
    return undefined
  }
  try {
    return parseAisEndpoint(authority[0], { allowInsecureHttp: true })
  } catch (error) {
    if (isJdeConfigurationError(error)) {
      return undefined
    }
    throw error
  }
}

/**
 * Builds a fixed Studio destination using only the validated EnterpriseOne origin.
 *
 * @public
 */
export function buildJasLaunchUrl(baseE1Url: string, target: JasLaunchTarget): string | undefined {
  return jasDestination(jasOrigin(baseE1Url), target)
}

function jasDestination(origin: string | undefined, target: JasLaunchTarget): string | undefined {
  if (origin === undefined) {
    return undefined
  }
  if (target === 'e1Home') {
    return origin + '/jde/E1Menu.maf'
  }
  if (!Object.hasOwn(JAS_LAUNCH_OIDS, target)) {
    return undefined
  }
  return `${origin}/jde/ShortcutLauncher?OID=${JAS_LAUNCH_OIDS[target]}`
}

function requireUdoRecord(raw: unknown): Record<string, unknown> {
  if (!isPlainRecord(raw)) {
    throw new Error('Studio did not return a UDO object.')
  }
  if (['message', 'error', 'detail'].some((key) => UDO_NOT_FOUND_RE.test(readString(raw, key)))) {
    throw readFailure(raw, 200)
  }
  // Studio also uses status for lifecycle codes, which AIS classifies as warnings.
  const { status } = classifyReply(raw)
  if (raw['success'] === false || (status !== 'ok' && status !== 'warning')) {
    throw new Error('Studio reported an error reading the UDO.')
  }
  return raw
}

function buildSingleUdoResponse(
  raw: unknown,
  udoType: StudioUdoType,
  omwObjectName: string,
): StudioSingleUdoResponse {
  const envelope = requireUdoRecord(raw)
  const active = isPlainRecord(envelope['activeObject'])
    ? requireUdoRecord(envelope['activeObject'])
    : envelope
  const metaData = parseMetaDataValue(active['metaData'] ?? envelope['metaData'])
  const group = readGroupOrStatusValue(active) || readGroupOrStatusValue(envelope)
  return {
    omwObjectName: readString(active, 'omwObjectName') || omwObjectName,
    name: readString(active, 'name') || readString(metaData, 'name') || omwObjectName,
    udoType: readString(active, 'udoType') || udoType,
    udoSubtype: readOptionalString(active, 'subType'),
    description: readString(active, 'description') || readString(metaData, 'description'),
    productCode: readFirstString(active, ['productCode', 'prodCode']) || '55',
    category: readOptionalString(active, 'category'),
    lifecycle: normalizeLifecycleState(group),
    metaData,
    rawEnvelope: envelope,
  }
}

function buildStudioReadHeaders(
  session: StudioReadSession,
  origin: string,
): Record<string, string> {
  return {
    'Accept-Encoding': 'identity',
    ...(origin === '' || origin.startsWith('/') ? { 'X-Rondo-Studio-Request': '1' } : {}),
    ...(session.token.trim() ? { 'jde-AIS-Auth': session.token } : {}),
    'jde-AIS-Auth-Device': session.deviceName?.trim() || STUDIO_AUTH_DEVICE,
    ...(session.username.trim() ? { 'jde-User-Name': session.username } : {}),
  }
}

/** Trims and folds ASCII case only, so lookalike letters such as U+212A never match. */
function identityKey(value: unknown): string {
  return typeof value === 'string'
    ? value.trim().replace(/[A-Z]/g, (letter) => letter.toLowerCase())
    : ''
}

function parseStrictIdentity(raw: unknown) {
  const fail = (detail: string): never => {
    throw new AisAuthError('configuration', `Studio strictIdentity ${detail}`, {
      dispatch: 'not-sent',
    })
  }
  if (!isPlainRecord(raw)) {
    return fail('must be an object.')
  }
  const { observe, maxAgeMs = 0 } = raw
  const environment = identityKey(raw['environment'])
  const role = raw['role'] === undefined ? undefined : identityKey(raw['role'])
  if (environment === '') {
    return fail('needs an expected environment.')
  }
  if (role === '') {
    return fail('role must be a non-blank string when provided.')
  }
  if (typeof observe !== 'function') {
    return fail('needs an observe function.')
  }
  if (typeof maxAgeMs !== 'number' || !Number.isFinite(maxAgeMs) || maxAgeMs < 0) {
    return fail('maxAgeMs must be a finite number of at least 0.')
  }
  return { environment, role, maxAgeMs, observe: (): unknown => observe.call(raw) }
}

/** Returns a check that resolves only while the observed identity matches the expected one. */
function createIdentityBarrier(strictIdentity: unknown): () => Promise<void> {
  const expected = parseStrictIdentity(strictIdentity)
  let confirmedAt: number | undefined
  let inFlight: Promise<void> | undefined
  const refuse = (message: string, cause?: unknown): never => {
    throw new AisAuthError('protocol', message, { dispatch: 'not-sent', cause })
  }
  const confirm = async (): Promise<void> => {
    const startedAt = Date.now()
    confirmedAt = undefined
    let observed: unknown
    try {
      observed = await expected.observe()
    } catch (cause) {
      refuse('Studio read not sent. The signed-in identity could not be confirmed.', cause)
    }
    const identity = isPlainRecord(observed) ? observed : {}
    if (identityKey(identity['environment']) !== expected.environment) {
      refuse('Studio read not sent. The signed-in environment is not the expected one.')
    }
    if (expected.role !== undefined && identityKey(identity['role']) !== expected.role) {
      refuse('Studio read not sent. The signed-in role is not the expected one.')
    }
    confirmedAt = startedAt
  }
  return async () => {
    const age = confirmedAt === undefined ? -1 : Date.now() - confirmedAt
    if (age >= 0 && age < expected.maxAgeMs) {
      return
    }
    inFlight ??= confirm().finally(() => {
      inFlight = undefined
    })
    await inFlight
  }
}

interface StudioReadTarget {
  readonly origin: string
  readonly confirmIdentity: (() => Promise<void>) | undefined
}

async function dispatchStudioReadJson(
  { origin, confirmIdentity }: StudioReadTarget,
  options: StudioReadClientOptions,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<unknown> {
  if (!isAllowedStudioReadPath(path)) {
    throw new Error(`Studio read client refused non-allowlisted path: ${path}`)
  }
  if (confirmIdentity !== undefined) {
    await confirmIdentity()
  }
  try {
    return await sendAisJsonRequest({
      url: origin === '/' ? path : `${origin}${path}`,
      label: 'Studio read',
      method,
      fetch: options.fetch,
      timeoutMs: options.timeoutMs,
      maxResponseChars: RESPONSE_CHARS_MAX,
      body: method === 'POST' ? (body ?? {}) : undefined,
      headers: buildStudioReadHeaders(options.session, origin),
    })
  } catch (caught) {
    const error =
      caught instanceof Error && isAisSessionExpiredError(caught.cause) ? caught.cause : caught
    if (isAisSessionExpiredError(error)) {
      // Preserve the typed error for Studio observers, even if notification fails.
      const notify = async () => options.onSessionExpired?.(error)
      void notify().catch(() => undefined)
    }
    throw error
  }
}

function extractArrayPayload(payload: unknown, keys: readonly string[]): readonly unknown[] {
  if (Array.isArray(payload)) {
    return payload
  }
  if (!isPlainRecord(payload)) {
    return []
  }
  for (const key of keys) {
    const val = payload[key]
    if (Array.isArray(val)) {
      return val
    }
  }
  return []
}

const JDE_DATABROWSE_TYPE_LABELS: Readonly<Record<number, string>> = {
  1: 'Character',
  2: 'String',
  9: 'Numeric',
  11: 'Date',
  15: 'UTime',
}

function findDataBrowseGridData(payload: unknown): Record<string, unknown> | undefined {
  if (!isPlainRecord(payload)) {
    return undefined
  }
  for (const [key, val] of Object.entries(payload)) {
    if (!key.startsWith('fs_DATABROWSE_') || !isPlainRecord(val)) {
      continue
    }
    const data = val['data']
    if (isPlainRecord(data) && isPlainRecord(data['gridData'])) {
      return data['gridData']
    }
  }
  return undefined
}

function readDataBrowseType(item: Record<string, unknown>): string {
  const raw = item['dataType'] ?? item['type']
  if (typeof raw === 'number') {
    return JDE_DATABROWSE_TYPE_LABELS[raw] ?? String(raw)
  }
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : 'String'
}

function parseDataBrowseColumnInfo(
  gridData: Record<string, unknown>,
  tableOrView: string,
): readonly StudioTableColumnInfo[] {
  const colInfo = gridData['columnInfo']
  if (!isPlainRecord(colInfo)) {
    return []
  }
  const out: StudioTableColumnInfo[] = []
  for (const [key, entry] of Object.entries(colInfo)) {
    if (!isPlainRecord(entry)) {
      continue
    }
    const alias = readFirstString(entry, ['ddAlias', 'alias', 'column']) || key
    out.push({
      alias,
      title: readFirstString(entry, ['title', 'description', 'label']) || alias,
      dataType: readDataBrowseType(entry),
      table: readFirstString(entry, ['tableName', 'table']) || tableOrView,
    })
  }
  return out
}

function parseTableColumns(
  payload: unknown,
  tableOrView: string,
): readonly StudioTableColumnInfo[] {
  const rawCols = extractArrayPayload(payload, ['columns', 'tableColumns'])
  if (rawCols.length === 0) {
    const gridData = findDataBrowseGridData(payload)
    if (gridData) {
      return parseDataBrowseColumnInfo(gridData, tableOrView)
    }
    return []
  }
  const out: StudioTableColumnInfo[] = []
  for (const item of rawCols) {
    if (!isPlainRecord(item)) {
      continue
    }
    const alias = readFirstString(item, ['ddAlias', 'alias', 'column', 'name', 'id'])
    if (alias === '') {
      continue
    }
    out.push({
      alias,
      title: readFirstString(item, ['title', 'description', 'label']) || alias,
      dataType: readDataBrowseType(item),
      table: readFirstString(item, ['table', 'tableName']) || tableOrView,
    })
  }
  return out
}

function extractGridRowset(payload: unknown): readonly unknown[] {
  if (!isPlainRecord(payload)) {
    return []
  }
  const form = Object.keys(payload).find((key) => key.startsWith('fs_DATABROWSE_'))
  return form ? extractJdeGridRows(payload, [form]) : []
}

function parseFormList(payload: unknown): readonly StudioFormSummary[] {
  const direct = extractArrayPayload(payload, ['forms'])
  const raw = direct.length > 0 ? direct : extractGridRowset(payload)
  const out: StudioFormSummary[] = []
  for (const item of raw) {
    if (typeof item === 'string') {
      out.push({ formName: item, title: item })
    } else if (isPlainRecord(item)) {
      const formName = readFirstString(item, ['formName', 'F9865_FMNM', 'name', 'id', 'value'])
      if (formName !== '') {
        out.push({
          formName,
          title: readFirstString(item, ['title', 'F9865_MD', 'label', 'description']) || formName,
        })
      }
    }
  }
  return out
}

function parseVersionList(payload: unknown): readonly StudioVersionSummary[] {
  const direct = extractArrayPayload(payload, ['versions'])
  const raw = direct.length > 0 ? direct : extractGridRowset(payload)
  const out: StudioVersionSummary[] = []
  for (const item of raw) {
    if (typeof item === 'string') {
      out.push({ version: item, title: item })
    } else if (isPlainRecord(item)) {
      const version = readFirstString(item, ['version', 'F983051_VERS', 'name', 'value'])
      if (version !== '') {
        out.push({
          version,
          title: readFirstString(item, ['title', 'F983051_JD', 'description']) || version,
        })
      }
    }
  }
  return out
}

function findFormSpecSection(payload: unknown): Record<string, unknown> | undefined {
  if (!isPlainRecord(payload)) {
    return undefined
  }
  for (const [key, val] of Object.entries(payload)) {
    if (key.startsWith('fs_') && !key.startsWith('fs_DATABROWSE_') && isPlainRecord(val)) {
      return val
    }
  }
  return undefined
}

function readScalarId(value: unknown, fallback = ''): string {
  if (typeof value === 'string' && value.trim() !== '') {
    return value.trim()
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return fallback
}

function parseFormSpecGridControls(
  gridData: Record<string, unknown>,
): readonly StudioFormControlInfo[] {
  const colInfo = gridData['columnInfo']
  if (!isPlainRecord(colInfo)) {
    return []
  }
  const gridId = readScalarId(gridData['id'], '1')
  const out: StudioFormControlInfo[] = []
  for (const [key, entry] of Object.entries(colInfo)) {
    if (!isPlainRecord(entry)) {
      continue
    }
    const rawId = readScalarId(entry['id'])
    const controlId = rawId !== '' ? `${gridId}[${rawId}]` : key
    out.push({
      controlId,
      label: readFirstString(entry, ['title', 'ddAlias', 'longName']) || controlId,
      dataType: readDataBrowseType(entry),
      editable: entry['qbeEnabled'] !== false,
    })
  }
  return out
}

function parseFormSpecDataSection(
  section: Record<string, unknown>,
): readonly StudioFormControlInfo[] {
  const data = isPlainRecord(section['data']) ? section['data'] : {}
  const gridControls = isPlainRecord(data['gridData'])
    ? parseFormSpecGridControls(data['gridData'])
    : []
  const headerControls: StudioFormControlInfo[] = []
  for (const [key, entry] of Object.entries(data)) {
    if (key === 'gridData' || !isPlainRecord(entry)) {
      continue
    }
    const controlId = readScalarId(entry['id'])
    if (controlId === '') {
      continue
    }
    headerControls.push({
      controlId,
      label: readFirstString(entry, ['title', 'longName']) || key,
      dataType: readDataBrowseType(entry),
      editable: entry['editable'] !== false,
    })
  }
  return [...gridControls, ...headerControls]
}

function parseFormControls(payload: unknown): readonly StudioFormControlInfo[] {
  const raw = extractArrayPayload(payload, ['controls', 'fields'])
  if (raw.length === 0) {
    const section = findFormSpecSection(payload)
    return section ? parseFormSpecDataSection(section) : []
  }
  const out: StudioFormControlInfo[] = []
  for (const item of raw) {
    if (!isPlainRecord(item)) {
      continue
    }
    const controlId =
      readScalarId(item['controlId']) || readScalarId(item['controlID']) || readScalarId(item['id'])
    if (controlId === '') {
      continue
    }
    out.push({
      controlId,
      label: readFirstString(item, ['label', 'title', 'name']) || controlId,
      dataType: readDataBrowseType(item),
      editable: item['editable'] !== false,
    })
  }
  return out
}

const BOOL_STR: Readonly<Record<string, boolean>> = { true: true, false: false }
const optBool = (r: Record<string, unknown>, k: string) =>
  typeof r[k] === 'boolean' ? r[k] : BOOL_STR[String(r[k])]
const fieldType = (r: Record<string, unknown>) =>
  readDataBrowseType({
    dataType: r['type'] ?? r['valueType'] ?? r['dataType'] ?? r['inputType'] ?? r['outputType'],
  })
const uniqueBy = <T>(
  xs: readonly (T | undefined)[],
  key: (x: T) => string,
  s = new Set<string>(),
) => xs.filter((x): x is T => Boolean(x && key(x) && !s.has(key(x)) && s.add(key(x))))

type OutCtx = { readonly stepId?: string; readonly stepName?: string; readonly scope?: string }

const STEP_ID_K = { leaf: ['stepId', 'sourceStepId'], nest: ['stepId', 'id', 'stepKey'] } as const
const STEP_NM_K = {
  leaf: ['stepName', 'sourceStep', 'source'],
  nest: ['stepName', 'name', 'label'],
} as const

function mergeCtx(r: Record<string, unknown>, c: OutCtx, mode: 'leaf' | 'nest'): OutCtx {
  const stepId = readFirstString(r, STEP_ID_K[mode]) || c.stepId
  const stepName = readFirstString(r, STEP_NM_K[mode]) || c.stepName
  const scope =
    readFirstString(r, ['scope', 'category']) || c.scope || (mode === 'nest' ? 'step' : undefined)
  return { ...(stepId && { stepId }), ...(stepName && { stepName }), ...(scope && { scope }) }
}

function parseLeafOutput(item: Record<string, unknown>, ctx: OutCtx) {
  const name = readFirstString(item, ['name', 'outputName', 'variableName', 'alias', 'id'])
  if (!name) {
    return undefined
  }
  const type = fieldType(item)
  const isArray =
    optBool(item, 'isArray') ??
    optBool(item, 'repeating') ??
    (type.toLowerCase() === 'array' ? true : undefined)
  const description = readFirstString(item, ['description', 'label', 'title'])
  return {
    name,
    type,
    ...mergeCtx(item, ctx, 'leaf'),
    ...(isArray !== undefined && { isArray }),
    ...(description && { description }),
  }
}

function collectOutputs(
  raw: readonly unknown[],
  ctx: OutCtx,
): (StudioAvailableOutputInfo | undefined)[] {
  return raw.flatMap((item) => {
    if (typeof item === 'string') {
      return item.trim() ? [{ name: item.trim(), type: 'String', ...ctx }] : []
    }
    if (!isPlainRecord(item)) {
      return []
    }
    const nested = [item['outputs'], item['availableOutputs'], item['stepOutputs']].filter(
      Array.isArray,
    )
    return nested.length === 0
      ? [parseLeafOutput(item, ctx)]
      : nested.flatMap((list) => collectOutputs(list, mergeCtx(item, ctx, 'nest')))
  })
}

const OUT_BUCKETS: readonly [string, OutCtx][] = [
  ['availableOutputs', {}],
  ['outputs', {}],
  ['stepOutputs', { scope: 'step' }],
  ['steps', { scope: 'step' }],
  ['orchestrationSteps', { scope: 'step' }],
]

function studioOutputGroupCtx(
  attr: Record<string, unknown>,
  ctx: OutCtx,
  hasChildren: boolean,
): OutCtx {
  const stepType = readString(attr, 'stepType')
  if (stepType === 'orch_system_values') {
    return { ...ctx, scope: 'system' }
  }
  if (stepType === 'inputs_to_outputs') {
    return { ...ctx, scope: 'orchestration' }
  }
  const groupName = hasChildren ? readString(attr, 'name') : ''
  if (!groupName) {
    return ctx
  }
  const stepId = readString(attr, 'id') || ctx.stepId
  return { ...(stepId && { stepId }), stepName: groupName, scope: 'step' }
}

function parseStudioOutputLeaf(
  attr: Record<string, unknown>,
  ctx: OutCtx,
): StudioAvailableOutputInfo | undefined {
  if (attr['root'] === true) {
    return undefined
  }
  const name = readFirstString(attr, ['outputID', 'field', 'name'])
  if (!name) {
    return undefined
  }
  const type = fieldType(attr)
  const isArray = attr['grid'] === true || type.toLowerCase() === 'array' ? true : undefined
  return { name, type, ...ctx, ...(isArray !== undefined && { isArray }) }
}

function collectStudioOutputTree(
  nodes: readonly unknown[],
  ctx: OutCtx,
): (StudioAvailableOutputInfo | undefined)[] {
  const out: (StudioAvailableOutputInfo | undefined)[] = []
  for (const node of nodes) {
    if (!isPlainRecord(node) || !isPlainRecord(node['attr'])) {
      continue
    }
    const attr = node['attr']
    const children: readonly unknown[] | undefined = Array.isArray(node['children'])
      ? node['children']
      : undefined
    const nextCtx = studioOutputGroupCtx(attr, ctx, children !== undefined)
    out.push(
      ...(children
        ? collectStudioOutputTree(children, nextCtx)
        : [parseStudioOutputLeaf(attr, nextCtx)]),
    )
  }
  return out
}

function parseAvailableOutputs(payload: unknown): readonly StudioAvailableOutputInfo[] {
  const buckets: [unknown, OutCtx][] = Array.isArray(payload) ? [[payload, {}]] : []
  const treeItems: (StudioAvailableOutputInfo | undefined)[] = []
  if (isPlainRecord(payload)) {
    buckets.push(...OUT_BUCKETS.map(([k, c]): [unknown, OutCtx] => [payload[k], c]))
    if (isPlainRecord(payload['stepOutputs'])) {
      buckets.push(
        ...Object.entries(payload['stepOutputs']).map(([stepName, list]): [unknown, OutCtx] => [
          list,
          { stepName, scope: 'step' },
        ]),
      )
    }
    if (Array.isArray(payload['array'])) {
      treeItems.push(...collectStudioOutputTree(payload['array'], {}))
    }
  }
  return uniqueBy(
    [
      ...buckets.flatMap(([list, ctx]) => (Array.isArray(list) ? collectOutputs(list, ctx) : [])),
      ...treeItems,
    ],
    (e) => `${e.stepId ?? ''}\0${e.stepName ?? ''}\0${e.scope ?? ''}\0${e.name}`,
  )
}

function createStudioLiveMetadataMethods(
  requestReadJson: StudioReadClient['requestReadJson'],
  getSingleUdo: StudioReadClient['getSingleUdo'],
): Pick<StudioReadClient, 'getInputs' | 'getStepInputs' | 'getAvailableOutputs'> {
  return {
    async getInputs(omw, udoType) {
      const clean = omw.trim()
      if (!clean) {
        return []
      }
      const targetType = resolveStepUdoType(clean, udoType, undefined, 'ORCH')
      const single = await getSingleUdo(targetType, clean)
      return extractUdoInputsFromMetaData(single.metaData)
    },
    async getStepInputs(req) {
      const clean = req.omwObjectName.trim()
      if (!clean) {
        return []
      }
      const targetType = resolveStepUdoType(clean, req.udoType, req.stepType, 'SREQ')
      const single = await getSingleUdo(targetType, clean)
      const fromServer = extractUdoInputsFromMetaData(single.metaData)
      if (!req.metaData) {
        return fromServer
      }
      const fromDraft = extractUdoInputsFromMetaData(req.metaData)
      return uniqueBy([...fromServer, ...fromDraft], (x) => x.name)
    },
    async getAvailableOutputs(meta) {
      const raw = await requestReadJson(
        'POST',
        '/jderest/studio/orchestrator/getAvailableOutputs',
        {
          genericInput: JSON.stringify(meta),
        },
      )
      return parseAvailableOutputs(raw)
    },
  }
}

/**
 * Probes a same-origin Studio Gateway (`/__status`) without exposing credentials.
 *
 * @public
 */
export async function probeStudioGatewayStatus(
  mountPath = '/api/studio',
  fetchFn?: FetchLike,
): Promise<StudioGatewayStatusInfo | undefined> {
  const cleanMount = mountPath.replace(/\/+$/, '') || '/api/studio'
  try {
    const parsed = await sendAisJsonRequest({
      url: `${cleanMount}/__status`,
      method: 'GET',
      label: 'Studio Gateway status',
      fetch: fetchFn,
      maxResponseChars: RESPONSE_CHARS_MAX,
    })
    if (!isPlainRecord(parsed) || parsed['configured'] !== true) {
      return undefined
    }
    const environment = readString(parsed, 'environment')
    if (environment === '') {
      return undefined
    }
    return {
      mountPath: cleanMount,
      environment,
      writesAllowed: parsed['writesAllowed'] === true,
      hasDevAuth: parsed['hasDevAuth'] === true,
      username: readOptionalString(parsed, 'username'),
    }
  } catch {
    return undefined
  }
}

const UDO_NOT_FOUND_RE =
  /\b(?:not\s+found|does\s+not\s+exist|udo\s+not\s+found|no\s+udo\s+found)\b/i

function createUdoNotFoundError(
  udoType: StudioUdoType,
  omwObjectName: string,
  detail: string,
): Error {
  return Object.assign(new Error(detail), {
    code: 'UDO_NOT_FOUND',
    udoType,
    omwObjectName,
  })
}

function readFailure(raw: unknown, status: number): Error {
  const code = `ENV_READ_${classifyFailureKind([status, raw])}`
  return Object.assign(new Error('Studio could not verify the UDO.'), { code, status })
}

async function readStudioText(response: FetchResponseLike): Promise<string> {
  const limit = response.status === 200 ? RESPONSE_CHARS_MAX * 4 : 256 * 1024
  const reader = response.body?.getReader()
  if (!reader) {
    const text = await response.text()
    if (text.length > limit || encodeURIComponent(text).replace(/%../g, '.').length > limit) {
      throw readFailure(null, response.status)
    }
    return text
  }
  const { TextDecoder } = globalThis as unknown as {
    TextDecoder: new () => { decode(bytes?: Uint8Array, options?: { stream: boolean }): string }
  }
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      const { value } = part
      if (!value || size + value.byteLength > limit) {
        await reader.cancel?.()
        throw readFailure(null, response.status)
      }
      text += decoder.decode(value, { stream: true })
      size += value.byteLength
    }
  } finally {
    reader.releaseLock?.()
  }
  return text + decoder.decode()
}

function parseErrorBody(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
  }
}

function createSingleUdoFetch(
  transport: FetchLike | undefined,
  udoType: StudioUdoType,
  omwObjectName: string,
): FetchLike | undefined {
  if (transport === undefined) {
    return undefined
  }
  return async (url, init) => {
    const response = await transport.call(globalThis, url, init)
    const { status, headers } = response
    if (status === 200 && headers.get('content-type')?.startsWith('text/plain')) {
      const text = await readStudioText(response)
      const body = isConfirmedNotFoundReply(text, udoType, omwObjectName)
        ? JSON.stringify(text)
        : text
      return { status, headers, ok: true, text: async () => body }
    }
    if (![403, 404, 408, 504].includes(status)) {
      return response
    }
    const text = await readStudioText(response)
    const raw = parseErrorBody(text)
    if (isInvalidAisTokenReply(raw) || /\b(?:SESSION_EXPIRED|invalid\s+token)\b/i.test(text)) {
      throw new AisSessionExpiredError(undefined, status)
    }
    if (response.status === 404 && isConfirmedNotFoundReply(raw, udoType, omwObjectName)) {
      throw createUdoNotFoundError(
        udoType,
        omwObjectName,
        `HTTP 404: UDO ${udoType}/${omwObjectName} not found in target environment.`,
      )
    }
    throw readFailure(raw, status)
  }
}

function unwrapStudioSingleError(caught: unknown): Error | undefined {
  let cursor: unknown = caught
  for (let depth = 0; depth < 4 && typeof cursor === 'object' && cursor !== null; depth += 1) {
    // An identity refusal keeps its cause, which says nothing about whether the UDO exists.
    if (isAisAuthError(cursor)) {
      return undefined
    }
    const rec = cursor as Readonly<Record<string, unknown>>
    if (rec['code'] === 'UDO_NOT_FOUND' || String(rec['code']).startsWith('ENV_READ_')) {
      const msg = typeof rec['message'] === 'string' ? rec['message'] : String(rec['code'])
      return cursor instanceof Error ? cursor : new Error(msg)
    }
    cursor = rec['cause']
  }
  return undefined
}

async function fetchSingleUdoWithNotFound(
  target: StudioReadTarget,
  options: StudioReadClientOptions,
  transport: FetchLike | undefined,
  udoType: StudioUdoType,
  omwObjectName: string,
): Promise<StudioSingleUdoResponse> {
  const path = `/jderest/studio/udo/getSingle/${encodeSegment(udoType)}/${encodeSegment(omwObjectName)}`
  const singleFetch = createSingleUdoFetch(transport, udoType, omwObjectName)
  let raw: unknown
  try {
    raw = await dispatchStudioReadJson(
      target,
      singleFetch !== undefined ? { ...options, fetch: singleFetch } : options,
      'POST',
      path,
      {},
    )
  } catch (caught: unknown) {
    const unwrapped = unwrapStudioSingleError(caught)
    if (unwrapped !== undefined) {
      throw unwrapped
    }
    throw caught
  }
  if (isPlainRecord(raw) && ('metaData' in raw || 'activeObject' in raw)) {
    return buildSingleUdoResponse(raw, udoType, omwObjectName)
  }
  const reply = typeof raw === 'string' ? raw.trim() || null : raw
  if (isConfirmedNotFoundReply(reply, udoType, omwObjectName)) {
    throw createUdoNotFoundError(
      udoType,
      omwObjectName,
      `UDO ${udoType}/${omwObjectName} was not found in Studio.`,
    )
  }
  throw readFailure(raw, 200)
}

/**
 * Creates a read-only, allowlisted EnterpriseOne Orchestrator Studio client backed by AIS REST.
 * Refuses any non-allowlisted or write path before network dispatch. With `strictIdentity`, also
 * refuses reads until the observed environment and optional role match.
 *
 * @public
 */
export function createStudioReadClient(options: StudioReadClientOptions): StudioReadClient {
  const origin = normalizeBaseOrigin(options.session.endpoint, options)
  const { strictIdentity } = options
  const target: StudioReadTarget = {
    origin,
    confirmIdentity:
      strictIdentity === undefined ? undefined : createIdentityBarrier(strictIdentity),
  }
  const requestReadJson = (
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<unknown> => dispatchStudioReadJson(target, options, method, path, body)
  // AIS can replace an HTTP 403 with the server message, losing its status.
  const transport = options.fetch ?? (globalThis as { fetch?: FetchLike }).fetch
  const fetch: FetchLike | undefined =
    transport &&
    (async (url, init) => {
      const response = await transport.call(globalThis, url, init)
      if (response.status === 403) {
        throw new Error('HTTP 403')
      }
      return response
    })
  const requestList = (path: string) =>
    dispatchStudioReadJson(target, { ...options, fetch }, 'POST', path, {})
  let e1LaunchBasePromise: Promise<string | undefined> | undefined

  const client: Required<StudioReadClient> = {
    mode: 'live',
    environment: options.session.environment,
    username: options.session.username,
    endpoint: origin,
    requestReadJson,

    async getSchedulerData(): Promise<StudioSchedulerData> {
      const raw = await requestReadJson('POST', '/jderest/studio/scheduler/getSchedulerData', {})
      return parseStudioSchedulerData(raw)
    },

    async getStudioVersion(): Promise<StudioVersionInfo> {
      const raw = await requestReadJson('POST', '/jderest/studio/getStudioVersion', {})
      const rec = isPlainRecord(raw) ? raw : {}
      return {
        version: readString(rec, 'version') || 'unknown',
        defaultThreads: readOptionalString(rec, 'defaultThreads'),
        maxThreads: readOptionalString(rec, 'maxThreads'),
      }
    },

    async getActionSecurity(udoType: StudioUdoType): Promise<UdoActionSecurity> {
      const raw = await requestReadJson(
        'POST',
        `/jderest/studio/udo/getActionSecurity/${encodeSegment(udoType)}`,
        {},
      )
      const rec = isPlainRecord(raw) ? raw : {}
      return {
        udoType: readString(rec, 'udoType') || udoType,
        objectTypeEnabled: readBool(rec, 'objectTypeEnabled'),
        createAuthority: readBool(rec, 'createAuthority'),
        reserveAuthority: readBool(rec, 'reserveAuthority'),
        publishAuthority: readBool(rec, 'publishAuthority'),
      }
    },

    async getCategories(udoType: StudioUdoType = 'ORCH'): Promise<readonly string[]> {
      const raw = await requestReadJson(
        'POST',
        `/jderest/studio/udo/getcategories/${encodeSegment(udoType)}`,
        {},
      )
      if (!isPlainRecord(raw) || !Array.isArray(raw['categories'])) {
        return []
      }
      return raw['categories'].filter((entry): entry is string => typeof entry === 'string')
    },

    listComponentTree: async (family) =>
      completeItems(await client.listComponentTreeWithCoverage(family)),
    async listComponentTreeWithCoverage(componentId: StudioComponentId) {
      const desc = findComponentDescriptor(componentId)
      const path = desc.udoSubtype
        ? `/jderest/studio/udo/getTreeListForSubType/${encodeSegment(desc.udoType)}/${encodeSegment(desc.udoSubtype)}`
        : `/jderest/studio/udo/getTreeList/${encodeSegment(desc.udoType)}`
      return parseStudioTreeListWithCoverage(await requestList(path), componentId)
    },

    getSingleUdo: (udoType, omwObjectName) =>
      fetchSingleUdoWithNotFound(target, options, transport, udoType, omwObjectName),

    getDependencies: async (type, id) =>
      completeItems(await client.getDependenciesWithCoverage(type, id)),
    async getDependenciesWithCoverage(
      udoType: StudioUdoType,
      omwObjectName: string,
    ): Promise<StudioReadCoverageResult<UdoDependencyRef>> {
      const path = `/jderest/studio/udo/dependencies/${encodeSegment(udoType)}/${encodeSegment(omwObjectName)}`
      const scope = `${udoType}/${omwObjectName}`
      return parseStudioDependenciesWithCoverage(await requestList(path), scope)
    },

    async discoverOrchestrations(): Promise<readonly DiscoveredOrchestration[]> {
      return parseDiscoverResponse(await requestReadJson('GET', '/jderest/discover'))
    },

    async getOpenApiCatalog(): Promise<readonly OpenApiOperationSummary[]> {
      return parseOpenApiCatalog3(await requestReadJson('GET', '/jderest/v3/open-api-catalog3'))
    },

    async getJasMonitorUrl(target: JasLaunchTarget): Promise<string | undefined> {
      e1LaunchBasePromise ??= requestReadJson('POST', '/jderest/studio/getE1LaunchUrl', {})
        .then((raw) => {
          const url = isPlainRecord(raw) ? raw['genericInput'] : undefined
          return typeof url === 'string' ? jasOrigin(url) : undefined
        })
        .catch((err: unknown) => {
          e1LaunchBasePromise = undefined
          throw err
        })
      return jasDestination(await e1LaunchBasePromise, target)
    },

    async getTableOrViewSchema(tableOrView: string): Promise<readonly StudioTableColumnInfo[]> {
      const clean = tableOrView.trim().toUpperCase()
      const raw = await requestReadJson(
        'POST',
        `/jderest/studio/datarequest/getTableOrView/${encodeSegment(clean)}`,
        {},
      )
      return parseTableColumns(raw, clean)
    },

    async getApplicationForms(application: string): Promise<readonly StudioFormSummary[]> {
      const clean = application.trim().toUpperCase()
      const raw = await requestReadJson(
        'POST',
        `/jderest/studio/formrequest/getFormList/${encodeSegment(clean)}`,
        {},
      )
      return parseFormList(raw)
    },

    async getApplicationVersions(application: string): Promise<readonly StudioVersionSummary[]> {
      const clean = application.trim().toUpperCase()
      const raw = await requestReadJson(
        'POST',
        `/jderest/studio/formrequest/getVersionList/${encodeSegment(clean)}`,
        {},
      )
      return parseVersionList(raw)
    },

    async getFormSpecs(
      formName: string,
      version = 'ZJDE0001',
      formMode = '1',
    ): Promise<readonly StudioFormControlInfo[]> {
      const path = `/jderest/studio/formrequest/getFormSpecs/${encodeSegment(formName.trim().toUpperCase())}/${encodeSegment(version.trim())}/${encodeSegment(formMode)}/false/false`
      const raw = await requestReadJson('POST', path, {})
      return parseFormControls(raw)
    },

    ...createStudioLiveMetadataMethods(requestReadJson, (t, id) => client.getSingleUdo(t, id)),
  }
  return client
}

export type {
  OrchestrationDataType,
  OrchestrationDocument,
  OrchestrationInputSpec,
  OrchestrationOutputSpec,
  OrchestrationStepNode,
  OrchestrationStepType,
  StepTransformation,
} from './graph-ir.ts'
export { classifyStudioRoute, STUDIO_CANONICAL_ROUTES } from './studio-routes.ts'
export type {
  StudioRouteBody,
  StudioRouteDescriptor,
  StudioRouteKind,
  StudioRouteMethod,
} from './studio-routes.ts'
export {
  assertOutgoingMetaDataSafe,
  createOfflineStudioWriteClient,
  createStudioWriteClient,
  isAllowedStudioExecutePath,
  isAllowedStudioWritePath,
  isLiveExecutionAllowedEnvironment,
  isWriteAllowedEnvironment,
  reconcileAmbiguousStudioWrite,
  STUDIO_EXECUTE_ROUTE_PREFIXES,
  STUDIO_GATEWAY_WRITE_ROUTE_PREFIXES,
  STUDIO_WRITE_ROUTE_PREFIXES,
  StudioConflictError,
} from './studio-write.ts'
export type {
  AmbiguousWriteReconciliation,
  StudioImportStageResult,
  StudioNoteContext,
  StudioSaveAsRequest,
  StudioSaveUdoOptions,
  StudioUdoNote,
  StudioWorkflowActionRequest,
  StudioWorkflowActionResult,
  StudioWorkflowLifecycleAction,
  StudioWriteClient,
  StudioWriteClientOptions,
  StudioWritePolicy,
  StudioWriteResult,
} from './studio-write.ts'
