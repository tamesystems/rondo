import {
  AisSessionExpiredError,
  DEFAULT_TIMEOUT_MS,
  type AbortControllerLike,
  type AbortSignalLike,
  type AisAuthError,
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
  extractAisErrorMessage,
  isInvalidAisTokenReply,
  JdeConfigurationError,
  parseAisEndpoint,
  type ParseAisEndpointOptions,
} from '@tamesystems/jde-wire'

import {
  findComponentDescriptor,
  matchComponentByUdo,
  normalizeLifecycleState,
  type OpenApiOperationSummary,
  type StudioComponentId,
  type StudioUdoSubtype,
  type StudioUdoType,
  type StudioVersionInfo,
  type UdoActionSecurity,
  type UdoCatalogItem,
  type UdoDependencyRef,
  type UdoLifecycleState,
} from './udo-catalog.ts'

export type {
  AbortControllerLike,
  AbortSignalLike,
  AisAuthError,
  AisAuthErrorCode,
  AisAuthErrorDetails,
  AisDispatchState,
  AisSessionExpiredError,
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
 * Any write route (`save`, `reserve`, `delete`, `requestpublish`, `create`, etc.) is refused
 * before network dispatch.
 *
 * @public
 */
export const STUDIO_READ_ROUTE_PREFIXES: readonly string[] = [
  '/jderest/studio/getStudioVersion',
  '/jderest/studio/getAllSecurity',
  '/jderest/studio/getProductCodes',
  '/jderest/studio/getE1LaunchUrl',
  '/jderest/studio/udo/getActionSecurity/',
  '/jderest/studio/udo/getcategories/',
  '/jderest/studio/udo/getList/',
  '/jderest/studio/udo/getTreeList/',
  '/jderest/studio/udo/getTreeListForSubType/',
  '/jderest/studio/udo/getSingle/',
  '/jderest/studio/udo/readSingle/',
  '/jderest/studio/udo/dependencies/',
  '/jderest/studio/udo/getnotes/',
  '/jderest/studio/orchestrator/getInputs',
  '/jderest/studio/orchestrator/getStepInputs',
  '/jderest/studio/orchestrator/getAvailableOutputs',
  '/jderest/studio/datarequest/getTableOrView/',
  '/jderest/studio/formrequest/getFormList/',
  '/jderest/studio/formrequest/getVersionList/',
  '/jderest/studio/formrequest/getFormSpecs/',
  '/jderest/studio/studioFormService',
  '/jderest/studio/connector/getSoftCodingList',
  '/jderest/studio/scheduler/getSchedulerData',
  '/jderest/v2/scheduler/discover',
  '/jderest/v2/scheduler/list',
  '/jderest/v2/scheduler/listJobs',
  '/jderest/v2/scheduler/listExecuting',
  '/jderest/v2/scheduler/view',
  '/jderest/discover',
  '/jderest/v3/open-api-catalog3',
] as const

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
 * Configuration options for `createStudioReadClient`.
 *
 * @public
 */
export interface StudioReadClientOptions extends ParseAisEndpointOptions {
  readonly session: StudioReadSession
  readonly timeoutMs?: number | undefined
  readonly fetch?: FetchLike | undefined
  readonly onSessionExpired?: ((error: AisSessionExpiredError) => void) | undefined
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
  getStudioVersion(): Promise<StudioVersionInfo>
  getActionSecurity(udoType: StudioUdoType): Promise<UdoActionSecurity>
  getCategories(udoType?: StudioUdoType): Promise<readonly string[]>
  listComponentTree(componentId: StudioComponentId): Promise<readonly UdoCatalogItem[]>
  getSingleUdo(udoType: StudioUdoType, omwObjectName: string): Promise<StudioSingleUdoResponse>
  getDependencies(
    udoType: StudioUdoType,
    omwObjectName: string,
  ): Promise<readonly UdoDependencyRef[]>
  discoverOrchestrations(): Promise<readonly DiscoveredOrchestration[]>
  getOpenApiCatalog(): Promise<readonly OpenApiOperationSummary[]>
  getJasMonitorUrl(target: 'monitor' | 'stateful' | 'workflow'): Promise<string | undefined>
  getTableOrViewSchema(tableOrView: string): Promise<readonly StudioTableColumnInfo[]>
  getApplicationForms(application: string): Promise<readonly StudioFormSummary[]>
  getApplicationVersions(application: string): Promise<readonly StudioVersionSummary[]>
  getFormSpecs(
    formName: string,
    version?: string,
    formMode?: string,
  ): Promise<readonly StudioFormControlInfo[]>
}

interface RuntimeGlobals {
  readonly fetch?: FetchLike
  readonly setTimeout?: (callback: () => void, ms: number) => unknown
  readonly clearTimeout?: (handle: unknown) => void
  readonly AbortController?: new () => AbortControllerLike
}

function runtimeGlobals(): RuntimeGlobals {
  return globalThis as unknown as RuntimeGlobals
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

function scheduleTimer(callback: () => void, delayMs: number): unknown {
  const fn = runtimeGlobals().setTimeout
  return typeof fn === 'function' ? fn(callback, delayMs) : undefined
}

function cancelTimer(handle: unknown): void {
  if (handle === undefined) {
    return
  }
  const fn = runtimeGlobals().clearTimeout
  if (typeof fn === 'function') {
    fn(handle)
  }
}

function createAbortController(): AbortControllerLike {
  const Ctor = runtimeGlobals().AbortController
  if (typeof Ctor === 'function') {
    return new Ctor()
  }
  let aborted = false
  let reason: unknown
  const listeners = new Set<() => void>()
  const signal: AbortSignalLike = {
    get aborted() {
      return aborted
    },
    get reason() {
      return reason
    },
    addEventListener(_type, listener) {
      if (aborted) {
        listener()
        return
      }
      listeners.add(listener)
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener)
    },
  }
  return {
    signal,
    abort(nextReason?: unknown) {
      if (aborted) {
        return
      }
      aborted = true
      reason = nextReason ?? new Error('Aborted')
      const snapshot = Array.from(listeners)
      listeners.clear()
      for (const listener of snapshot) {
        listener()
      }
    },
  }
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
  const parsed = parseAisEndpoint(rawEndpoint, { ...options, allowRelative: true })
  return parsed.replace(/\/jderest$/i, '')
}

function parseMetaDataValue(raw: unknown): Record<string, unknown> {
  if (isPlainRecord(raw)) {
    return raw
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (isPlainRecord(parsed)) {
        return parsed
      }
    } catch {
      return { _rawMetaDataText: raw }
    }
  }
  return {}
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
  const group = readString(attr, 'group') || groupName || 'Shared'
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

function collectEntryItems(
  entry: Record<string, unknown>,
  componentId: StudioComponentId,
): readonly UdoCatalogItem[] {
  const groupAttr = isPlainRecord(entry['attr']) ? entry['attr'] : {}
  const groupName = readString(groupAttr, 'group') || readString(entry, 'group') || 'Shared'
  const children = Array.isArray(entry['children']) ? entry['children'] : []
  if (children.length === 0) {
    const direct = parseTreeAttrNode(
      isPlainRecord(entry['attr']) ? entry['attr'] : entry,
      componentId,
      groupName,
    )
    return direct ? [direct] : []
  }
  const items: UdoCatalogItem[] = []
  for (const child of children) {
    if (!isPlainRecord(child)) {
      continue
    }
    const childAttr = isPlainRecord(child['attr']) ? child['attr'] : child
    const parsed = parseTreeAttrNode(childAttr, componentId, groupName)
    if (parsed !== undefined) {
      items.push(parsed)
    }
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
  if (!Array.isArray(payload)) {
    return []
  }
  const items: UdoCatalogItem[] = []
  for (const entry of payload) {
    if (isPlainRecord(entry)) {
      items.push(...collectEntryItems(entry, componentId))
    }
  }
  return items
}

function readGroupOrStatusValue(item: Record<string, unknown>): string | number | undefined {
  const status = item['status']
  if (typeof status === 'string' && status.trim() !== '') {
    return status
  }
  const group = item['group']
  if (typeof group === 'number' || (typeof group === 'string' && group.trim() !== '')) {
    return group
  }
  return undefined
}

function parseSingleDependency(
  item: Record<string, unknown>,
  direction: 'uses' | 'usedBy',
): UdoDependencyRef | undefined {
  const omwObjectName = readFirstString(item, ['omwObjectName', 'udoId', 'id'])
  const name = readFirstString(item, ['name', 'udoName']) || omwObjectName
  if (omwObjectName === '' && name === '') {
    return undefined
  }
  const subType = readFirstString(item, ['udoSubType', 'subTypeLongValue', 'subType'])
  // Live 9.2.26.2 `/udo/dependencies/{type}/{omwObjectName}` returns reverse references (`usedBy`)
  // carrying `typeCode` (e.g. `ORCH`) and numeric `group` (`0`=Personal, `4`=Shared).
  const hasLiveTypeCode = readString(item, 'typeCode') !== ''
  return {
    direction: hasLiveTypeCode ? 'usedBy' : direction,
    omwObjectName: omwObjectName || name,
    name: name || omwObjectName,
    udoType: readFirstString(item, ['typeCode', 'udoType', 'type']) || 'ORCH',
    udoSubtype: subType === '' ? undefined : subType,
    description: readOptionalString(item, 'description'),
    lifecycle: normalizeLifecycleState(readGroupOrStatusValue(item)),
  }
}

function collectDependencyList(
  raw: unknown,
  direction: 'uses' | 'usedBy',
): readonly UdoDependencyRef[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const out: UdoDependencyRef[] = []
  for (const item of raw) {
    if (!isPlainRecord(item)) {
      continue
    }
    const parsed = parseSingleDependency(item, direction)
    if (parsed !== undefined) {
      out.push(parsed)
    }
  }
  return out
}

/**
 * Parses a Studio `/udo/dependencies` response into normalized `UdoDependencyRef` edges.
 *
 * @public
 */
export function parseStudioDependencies(payload: unknown): readonly UdoDependencyRef[] {
  if (Array.isArray(payload)) {
    return collectDependencyList(payload, 'uses')
  }
  if (!isPlainRecord(payload)) {
    return []
  }
  return [
    ...collectDependencyList(
      payload['dependencies'] ?? payload['uses'] ?? payload['children'],
      'uses',
    ),
    ...collectDependencyList(
      payload['dependents'] ?? payload['usedBy'] ?? payload['parents'],
      'usedBy',
    ),
  ]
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
      if (isPlainRecord(op)) {
        results.push(parseOpenApiMethodOp(path, method, op))
      }
    }
  }
  return results
}

const JAS_LAUNCH_OIDS = {
  monitor: 'P980060X_W980060XB',
  stateful: 'P980080_W980080A',
  workflow: 'P98860X_W98860XA',
} as const

const HTTP_ORIGIN_RE = /^(https?:\/\/([^/\s?#]+))(?:\/[^\s#]*)?(?:\?[^\s#]*)?(?:#[^\s]*)?$/i

function isValidHttpHost(host: string): boolean {
  return host !== '' && !host.startsWith('.') && !host.endsWith('.') && !host.includes('..')
}

function isValidHttpPort(portText: string | undefined): boolean {
  if (portText === undefined) {
    return true
  }
  const port = Number(portText)
  return Number.isSafeInteger(port) && port >= 1 && port <= 65535
}

function extractHttpOrigin(rawUrl: string): string | undefined {
  const match = HTTP_ORIGIN_RE.exec(rawUrl)
  if (!match?.[1] || !match[2]) {
    return undefined
  }
  const authority = match[2]
  if (authority.startsWith('[') && authority.includes(']')) {
    return match[1]
  }
  const hostPart = authority.split('@').pop() ?? ''
  const [host = '', portText] = hostPart.split(':')
  return isValidHttpHost(host) && isValidHttpPort(portText) ? match[1] : undefined
}

/**
 * Builds a JAS ShortcutLauncher URL for the EnterpriseOne Monitor, Stateful, or Workflow screen.
 *
 * @public
 */
export function buildJasLaunchUrl(
  baseE1Url: string,
  target: 'monitor' | 'stateful' | 'workflow',
): string | undefined {
  const clean = baseE1Url.trim()
  if (clean === '') {
    return undefined
  }
  const origin = extractHttpOrigin(clean)
  if (origin === undefined) {
    return undefined
  }
  const oid = JAS_LAUNCH_OIDS[target]
  return `${origin}/jde/ShortcutLauncher?OID=${encodeURIComponent(oid)}`
}

function buildSingleUdoResponse(
  raw: unknown,
  udoType: StudioUdoType,
  omwObjectName: string,
): StudioSingleUdoResponse {
  const envelope = isPlainRecord(raw) ? raw : {}
  const active = isPlainRecord(envelope['activeObject']) ? envelope['activeObject'] : envelope
  const metaData = parseMetaDataValue(active['metaData'] ?? envelope['metaData'])
  const group = readString(active, 'group') || readString(envelope, 'group') || 'Shared'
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

async function parseBoundedJsonResponse(response: FetchResponseLike): Promise<unknown> {
  const text = (await response.text()).slice(0, RESPONSE_CHARS_MAX)
  if (text.trim() === '') {
    return undefined
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
  }
}

function buildStudioRequestInit(
  options: StudioReadClientOptions,
  method: 'GET' | 'POST',
  body: unknown,
  signal: AbortSignalLike,
): FetchInitLike {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Accept-Encoding': 'identity',
    ...(options.session.token.trim() !== '' ? { 'jde-AIS-Auth': options.session.token } : {}),
    'jde-AIS-Auth-Device': options.session.deviceName?.trim() || STUDIO_AUTH_DEVICE,
    ...(options.session.username.trim() !== ''
      ? { 'jde-User-Name': options.session.username }
      : {}),
  }
  if (method === 'POST') {
    headers['Content-Type'] = 'application/json'
    return { method, headers, body: JSON.stringify(body ?? {}), signal }
  }
  return { method, headers, signal }
}

async function dispatchStudioReadJson(
  origin: string,
  options: StudioReadClientOptions,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<unknown> {
  if (!isAllowedStudioReadPath(path)) {
    throw new Error(`Studio read client refused non-allowlisted path: ${path}`)
  }
  const fetchFn = resolveFetch(options.fetch)
  const controller = createAbortController()
  const timer = scheduleTimer(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  try {
    const init = buildStudioRequestInit(options, method, body, controller.signal)
    const response = await fetchFn(`${origin}${path}`, init)
    const parsed = await parseBoundedJsonResponse(response)
    if (response.status === 444 || isInvalidAisTokenReply(parsed)) {
      const expired = new AisSessionExpiredError(
        'EnterpriseOne Studio session expired. Re-authenticate to continue.',
        response.status,
      )
      options.onSessionExpired?.(expired)
      throw expired
    }
    if (!response.ok) {
      const detail = extractAisErrorMessage(parsed)
      throw new Error(
        detail
          ? `${detail} (HTTP ${response.status})`
          : `Studio request ${path} failed with HTTP ${response.status}.`,
      )
    }
    return parsed
  } finally {
    cancelTimer(timer)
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
  const gridData = findDataBrowseGridData(payload)
  return gridData && Array.isArray(gridData['rowset']) ? gridData['rowset'] : []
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
    const controlId = readFirstString(item, ['controlId', 'controlID', 'id'])
    if (controlId === '') {
      continue
    }
    out.push({
      controlId,
      label: readFirstString(item, ['label', 'title', 'name']) || controlId,
      dataType: readFirstString(item, ['dataType', 'type']) || 'String',
      editable: item['editable'] !== false,
    })
  }
  return out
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
    const activeFetch = resolveFetch(fetchFn)
    const res = await activeFetch(`${cleanMount}/__status`, {
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) {
      return undefined
    }
    const parsed = await parseBoundedJsonResponse(res)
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

/**
 * Creates a read-only, allowlisted EnterpriseOne Orchestrator Studio client backed by AIS REST.
 * Refuses any non-allowlisted or write path before network dispatch.
 *
 * @public
 */
export function createStudioReadClient(options: StudioReadClientOptions): StudioReadClient {
  const origin = normalizeBaseOrigin(options.session.endpoint, options)
  const requestReadJson = (
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<unknown> => dispatchStudioReadJson(origin, options, method, path, body)
  let e1LaunchBasePromise: Promise<string> | undefined

  return {
    mode: 'live',
    environment: options.session.environment,
    username: options.session.username,
    endpoint: origin,
    requestReadJson,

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

    async listComponentTree(componentId: StudioComponentId): Promise<readonly UdoCatalogItem[]> {
      const desc = findComponentDescriptor(componentId)
      const path = desc.udoSubtype
        ? `/jderest/studio/udo/getTreeListForSubType/${encodeSegment(desc.udoType)}/${encodeSegment(desc.udoSubtype)}`
        : `/jderest/studio/udo/getTreeList/${encodeSegment(desc.udoType)}`
      return parseStudioTreeList(await requestReadJson('POST', path, {}), componentId)
    },

    async getSingleUdo(
      udoType: StudioUdoType,
      omwObjectName: string,
    ): Promise<StudioSingleUdoResponse> {
      const path = `/jderest/studio/udo/getSingle/${encodeSegment(udoType)}/${encodeSegment(omwObjectName)}`
      return buildSingleUdoResponse(await requestReadJson('POST', path, {}), udoType, omwObjectName)
    },

    async getDependencies(
      udoType: StudioUdoType,
      omwObjectName: string,
    ): Promise<readonly UdoDependencyRef[]> {
      const path = `/jderest/studio/udo/dependencies/${encodeSegment(udoType)}/${encodeSegment(omwObjectName)}`
      return parseStudioDependencies(await requestReadJson('POST', path, {}))
    },

    async discoverOrchestrations(): Promise<readonly DiscoveredOrchestration[]> {
      return parseDiscoverResponse(await requestReadJson('GET', '/jderest/discover'))
    },

    async getOpenApiCatalog(): Promise<readonly OpenApiOperationSummary[]> {
      return parseOpenApiCatalog3(await requestReadJson('GET', '/jderest/v3/open-api-catalog3'))
    },

    async getJasMonitorUrl(
      target: 'monitor' | 'stateful' | 'workflow',
    ): Promise<string | undefined> {
      e1LaunchBasePromise ??= requestReadJson('POST', '/jderest/studio/getE1LaunchUrl', {})
        .then((raw) => (isPlainRecord(raw) ? readString(raw, 'genericInput') : ''))
        .catch((err: unknown) => {
          e1LaunchBasePromise = undefined
          throw err
        })
      return buildJasLaunchUrl(await e1LaunchBasePromise, target)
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
  }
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
export {
  createOfflineStudioWriteClient,
  createStudioWriteClient,
  isAllowedStudioWritePath,
  isWriteAllowedEnvironment,
  reconcileAmbiguousStudioWrite,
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
  StudioWriteClient,
  StudioWriteClientOptions,
  StudioWritePolicy,
  StudioWriteResult,
} from './studio-write.ts'
