import { fetchWatchlistCount, type WatchlistResult } from './ais-services.ts'
import { DATA_SERVICE, SERVICE_VERSION_2 } from './discover.ts'
import type { AISBinaryDownloadResult, OrchestrationClient } from './orchestration.ts'

// Deep JD Edwards EnterpriseOne AIS v2 services:
// - Binary Media Object upload (/file/upload.ais) & download (/file/download.ais)
// - Direct AIS Form Service (/formservice.ais) & Application Stack (/appstack.ais)
// - UBE Job submission (/report/execute.ais), F986110 polling & PDF download (/report/download.ais)
// - Watchlist & JDE Notification alert polling (/notifications.ais)

export const MEDIA_OBJECT_UPLOAD_SERVICE = '/file/upload.ais'
export const MEDIA_OBJECT_DOWNLOAD_SERVICE = '/file/download.ais'
export const FORM_SERVICE = '/formservice.ais'
export const APP_STACK_SERVICE = '/appstack.ais'
export const REPORT_EXECUTE_SERVICE = '/report/execute.ais'
export const REPORT_STATUS_SERVICE = '/report/status.ais'
export const REPORT_DOWNLOAD_SERVICE = '/report/download.ais'
export const NOTIFICATIONS_SERVICE = '/notification/discover.ais'

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readStr(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim()
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  if (isRecord(value)) {
    return readStr(value.value ?? value.internalValue)
  }
  return ''
}

function readNum(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

function firstStr(rec: Record<string, unknown> | undefined, keys: readonly string[]): string {
  if (rec === undefined) {
    return ''
  }
  for (const key of keys) {
    const val = readStr(rec[key])
    if (val !== '') {
      return val
    }
  }
  return ''
}

function requireAisService(client: OrchestrationClient, label: string) {
  if (client.callAISService === undefined) {
    throw new Error(`AIS ${label} is not exposed in this environment.`)
  }
  return client.callAISService.bind(client)
}

/** Pure JS base64 encoder (safe in Browser, Node, and Hermes/React Native without Buffer). */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0
    const b = bytes[i + 1] ?? 0
    const c = bytes[i + 2] ?? 0
    const triple = (a << 16) | (b << 8) | c
    out += BASE64_CHARS[(triple >> 18) & 0x3f] ?? ''
    out += BASE64_CHARS[(triple >> 12) & 0x3f] ?? ''
    out += i + 1 < bytes.length ? (BASE64_CHARS[(triple >> 6) & 0x3f] ?? '') : '='
    out += i + 2 < bytes.length ? (BASE64_CHARS[triple & 0x3f] ?? '') : '='
  }
  return out
}

/** Builds a data URI (`data:<mime>;base64,...`) suitable for `<img src>` or RN `<Image source={{ uri }}>`. */
export function buildBinaryDataUri(bytes: Uint8Array, mimeType: string): string {
  const safeMime = mimeType.trim() || 'application/octet-stream'
  return `data:${safeMime};base64,${bytesToBase64(bytes)}`
}

// ---------------------------------------------------------------------------
// 1. Binary Media Object Upload (/file/upload.ais) & Download (/file/download.ais)
// ---------------------------------------------------------------------------

export interface MediaObjectUploadRequest {
  readonly moStructure: string
  readonly moKey: readonly string[]
  readonly fileName: string
  readonly mimeType: string
  readonly bytes: Uint8Array
  readonly itemName?: string | undefined
}

export interface MediaObjectUploadResult {
  readonly sequence?: number | undefined
  readonly fileName: string
  readonly itemName: string
  readonly raw: unknown
}

export interface MediaObjectDownloadRequest {
  readonly moStructure: string
  readonly moKey: readonly string[]
  readonly sequence: number
  readonly fileName?: string | undefined
}

export interface MediaObjectDownloadResult extends AISBinaryDownloadResult {
  readonly sequence: number
  readonly dataUri: string
}

/** Uploads a binary photo/document directly to JD Edwards Media Objects (`F00165`) via `/file/upload.ais`. */
export async function uploadMediaObjectFile(
  client: OrchestrationClient,
  request: MediaObjectUploadRequest,
): Promise<MediaObjectUploadResult> {
  const callService = requireAisService(client, 'Media Object Upload (/file/upload.ais)')
  const cleanFileName = request.fileName.trim() || 'attachment.jpg'
  const itemName = request.itemName?.trim() || cleanFileName
  const payload = {
    moStructure: request.moStructure.trim().toUpperCase(),
    moKey: request.moKey.map((part) => part.trim()),
    file: { itemName, fileName: cleanFileName },
  }
  const reply = await callService(MEDIA_OBJECT_UPLOAD_SERVICE, payload, {
    version: SERVICE_VERSION_2,
    payloadField: 'moAdd',
    files: [
      {
        fieldName: 'file',
        fileName: cleanFileName,
        mimeType: request.mimeType.trim() || 'application/octet-stream',
        bytes: request.bytes,
      },
    ],
  })
  const rec = isRecord(reply) ? reply : undefined
  const sequence = readNum(rec?.sequence)
  return {
    ...(sequence !== undefined ? { sequence } : {}),
    fileName: cleanFileName,
    itemName,
    raw: reply,
  }
}

function normalizeBinaryReply(
  reply: unknown,
  fallbackFileName: string,
  fallbackMime: string,
): AISBinaryDownloadResult {
  if (isRecord(reply) && reply.bytes instanceof Uint8Array) {
    return {
      bytes: reply.bytes,
      mimeType: readStr(reply.mimeType) || fallbackMime,
      fileName: readStr(reply.fileName) || fallbackFileName,
    }
  }
  if (reply instanceof Uint8Array) {
    return { bytes: reply, mimeType: fallbackMime, fileName: fallbackFileName }
  }
  if (isRecord(reply) && typeof reply.data === 'string') {
    const encoded = new TextEncoder().encode(reply.data)
    return {
      bytes: encoded,
      mimeType: readStr(reply.mimeType) || fallbackMime,
      fileName: readStr(reply.fileName) || fallbackFileName,
    }
  }
  throw new Error('AIS binary download did not return readable file bytes.')
}

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

function inferMimeFromFileName(fileName: string | undefined, fallback: string): string {
  if (fileName === undefined) {
    return fallback
  }
  const lower = fileName.trim().toLowerCase()
  for (const [ext, mime] of Object.entries(MIME_BY_EXTENSION)) {
    if (lower.endsWith(ext)) {
      return mime
    }
  }
  return fallback
}

/** Downloads a binary Media Object (`F00165`) attachment via `/file/download.ais` with a ready-to-render data URI. */
export async function downloadMediaObjectFile(
  client: OrchestrationClient,
  request: MediaObjectDownloadRequest,
): Promise<MediaObjectDownloadResult> {
  const callService = requireAisService(client, 'Media Object Download (/file/download.ais)')
  const payload = {
    moStructure: request.moStructure.trim().toUpperCase(),
    moKey: request.moKey.map((part) => part.trim()),
    sequence: request.sequence,
  }
  const reply = await callService(MEDIA_OBJECT_DOWNLOAD_SERVICE, payload, {
    version: SERVICE_VERSION_2,
    responseType: 'binary',
  })
  const fallbackMime = inferMimeFromFileName(request.fileName, 'application/octet-stream')
  const binary = normalizeBinaryReply(
    reply,
    request.fileName ?? `attachment-${request.sequence}.bin`,
    fallbackMime,
  )
  const resolvedMime =
    binary.mimeType === 'application/octet-stream' && fallbackMime !== 'application/octet-stream'
      ? fallbackMime
      : binary.mimeType
  return {
    ...binary,
    mimeType: resolvedMime,
    sequence: request.sequence,
    dataUri: buildBinaryDataUri(binary.bytes, resolvedMime),
  }
}

// ---------------------------------------------------------------------------
// 2. Direct AIS Form Service (/formservice.ais) & Application Stack (/appstack.ais)
// ---------------------------------------------------------------------------

export type FormServiceActionCode = 'R' | 'C' | 'U' | 'D'

export type FormServiceCommandType =
  | 'SetControlValue'
  | 'DoAction'
  | 'SetQBEValue'
  | 'SelectRow'
  | 'SelectAllRows'
  | 'UnSelectRow'
  | 'SetCheckboxValue'
  | 'SetRadioButton'
  | 'SetComboValue'

export interface FormServiceCommand {
  readonly command: FormServiceCommandType
  readonly controlID: string
  readonly value?: string | undefined
}

export interface AisFormServiceRequest {
  readonly formName: string
  readonly version?: string | undefined
  readonly formServiceAction: FormServiceActionCode
  readonly formActions?: readonly FormServiceCommand[] | undefined
  readonly formInputs?: readonly { readonly id: string; readonly value: string }[] | undefined
  readonly returnControlIDs?: string | undefined
  readonly maxPageSize?: string | undefined
  readonly findOnEntry?: string | undefined
}

export interface FormServiceMessage {
  readonly code: string
  readonly title: string
  readonly description: string
  readonly controlId?: string | undefined
}

export interface AisFormServiceResult {
  readonly formName: string
  readonly title: string
  readonly fields: Readonly<Record<string, unknown>>
  readonly rows: readonly Readonly<Record<string, unknown>>[]
  readonly errors: readonly FormServiceMessage[]
  readonly warnings: readonly FormServiceMessage[]
  readonly sysErrors: readonly FormServiceMessage[]
  readonly raw: unknown
}

function parseSingleFormMessage(item: unknown): FormServiceMessage | undefined {
  if (!isRecord(item)) {
    return undefined
  }
  const desc = firstStr(item, ['DESC', 'desc', 'MESSAGE', 'message', 'TITLE'])
  const title = firstStr(item, ['TITLE', 'title', 'SHORTDESC']) || desc
  if (title === '' && desc === '') {
    return undefined
  }
  const code = firstStr(item, ['CODE', 'code', 'ERRORCONTROL']) || 'E1'
  const controlId = firstStr(item, ['ERRORCONTROL', 'controlId'])
  return {
    code,
    title,
    description: desc || title,
    ...(controlId !== '' ? { controlId } : {}),
  }
}

function parseFormMessages(raw: unknown): FormServiceMessage[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const out: FormServiceMessage[] = []
  for (const item of raw) {
    const parsed = parseSingleFormMessage(item)
    if (parsed !== undefined) {
      out.push(parsed)
    }
  }
  return out
}

function unwrapFormDataNode(reply: unknown, formName: string): Record<string, unknown> | undefined {
  if (!isRecord(reply)) {
    return undefined
  }
  const directKey = `fs_${formName}`
  if (isRecord(reply[directKey])) {
    return reply[directKey]
  }
  for (const [key, val] of Object.entries(reply)) {
    if (key.startsWith('fs_') && isRecord(val)) {
      return val
    }
  }
  return undefined
}

function appendGridRows(grid: unknown, rows: Record<string, unknown>[]): void {
  if (!isRecord(grid) || !Array.isArray(grid.rowset)) {
    return
  }
  for (const row of grid.rowset) {
    if (isRecord(row)) {
      rows.push(flattenFormRow(row))
    }
  }
}

function extractFormFieldsAndRows(formNode: Record<string, unknown> | undefined): {
  readonly title: string
  readonly fields: Record<string, unknown>
  readonly rows: Record<string, unknown>[]
} {
  const fields: Record<string, unknown> = {}
  const rows: Record<string, unknown>[] = []
  if (formNode === undefined) {
    return { title: '', fields, rows }
  }
  const title = readStr(formNode.title)
  const data = isRecord(formNode.data) ? formNode.data : undefined
  if (data === undefined) {
    return { title, fields, rows }
  }
  for (const [key, val] of Object.entries(data)) {
    if (key === 'gridData') {
      appendGridRows(val, rows)
    } else {
      fields[key] = isRecord(val) && 'value' in val ? val.value : val
    }
  }
  return { title, fields, rows }
}

function flattenFormRow(row: Record<string, unknown>): Record<string, unknown> {
  const flat: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(row)) {
    flat[key] = isRecord(val) && 'value' in val ? val.value : val
  }
  return flat
}

/** Parses a standard AIS `fs_<formName>` Form Service / AppStack response envelope. */
export function parseAisFormServiceResponse(
  reply: unknown,
  requestedFormName: string,
): AisFormServiceResult {
  const formNode = unwrapFormDataNode(reply, requestedFormName)
  const { title, fields, rows } = extractFormFieldsAndRows(formNode)
  const top = isRecord(reply) ? reply : undefined
  const errors = parseFormMessages(formNode?.errors ?? top?.errors)
  const warnings = parseFormMessages(formNode?.warnings ?? top?.warnings)
  const sysErrors = parseFormMessages(top?.sysErrors ?? formNode?.sysErrors)
  return {
    formName: requestedFormName,
    title,
    fields,
    rows,
    errors,
    warnings,
    sysErrors,
    raw: reply,
  }
}

/** Executes a zero-orchestration JD Edwards AIS Form Service request (`/jderest/v2/formservice`). */
export async function callAisFormService(
  client: OrchestrationClient,
  request: AisFormServiceRequest,
): Promise<AisFormServiceResult> {
  const callService = requireAisService(client, 'Form Service (/formservice.ais)')
  const formName = request.formName.trim().toUpperCase()
  const payload = {
    formName,
    formServiceAction: request.formServiceAction,
    ...(request.version ? { version: request.version.trim() } : {}),
    ...(request.formActions ? { formActions: request.formActions } : {}),
    ...(request.formInputs ? { formInputs: request.formInputs } : {}),
    ...(request.returnControlIDs ? { returnControlIDs: request.returnControlIDs } : {}),
    ...(request.maxPageSize ? { maxPageSize: request.maxPageSize } : {}),
    ...(request.findOnEntry ? { findOnEntry: request.findOnEntry } : {}),
  }
  const reply = await callService(FORM_SERVICE, payload, { version: SERVICE_VERSION_2 })
  return parseAisFormServiceResponse(reply, formName)
}

export interface AisAppStackRequest {
  readonly action: 'open' | 'execute' | 'close'
  readonly stackId?: number | undefined
  readonly stateId?: number | undefined
  readonly rid?: string | undefined
  readonly formRequest?: AisFormServiceRequest | undefined
  readonly actionRequest?:
    | {
        readonly formOID: string
        readonly returnControlIDs?: string | undefined
        readonly formActions?: readonly FormServiceCommand[] | undefined
      }
    | undefined
}

export interface AisAppStackResult {
  readonly stackId?: number | undefined
  readonly stateId?: number | undefined
  readonly rid?: string | undefined
  readonly currentApp: string
  readonly formResult: AisFormServiceResult
  readonly raw: unknown
}

function buildAppStackPayload(request: AisAppStackRequest): Record<string, unknown> {
  const payload: Record<string, unknown> = { action: request.action }
  if (request.stackId !== undefined) {
    payload.stackId = request.stackId
  }
  if (request.stateId !== undefined) {
    payload.stateId = request.stateId
  }
  if (request.rid !== undefined) {
    payload.rid = request.rid
  }
  if (request.formRequest !== undefined) {
    payload.formRequest = request.formRequest
  }
  if (request.actionRequest !== undefined) {
    payload.actionRequest = request.actionRequest
  }
  return payload
}

/** Executes a stateful multi-screen JD Edwards AIS Application Stack step (`/jderest/v2/appstack`). */
export async function executeAisAppStack(
  client: OrchestrationClient,
  request: AisAppStackRequest,
): Promise<AisAppStackResult> {
  const callService = requireAisService(client, 'Application Stack (/appstack.ais)')
  const reply = await callService(APP_STACK_SERVICE, buildAppStackPayload(request), {
    version: SERVICE_VERSION_2,
  })
  const rec = isRecord(reply) ? reply : undefined
  const currentApp = firstStr(rec, ['currentApp']) || (request.formRequest?.formName ?? '')
  const stackId = readNum(rec?.stackId)
  const stateId = readNum(rec?.stateId)
  const rid = firstStr(rec, ['rid'])
  return {
    ...(stackId !== undefined ? { stackId } : {}),
    ...(stateId !== undefined ? { stateId } : {}),
    ...(rid !== '' ? { rid } : {}),
    currentApp,
    formResult: parseAisFormServiceResponse(reply, currentApp),
    raw: reply,
  }
}

// ---------------------------------------------------------------------------
// 3. UBE Report Submission, F986110 Status Polling & PDF Retrieval
// ---------------------------------------------------------------------------

export interface UbeSubmitRequest {
  readonly reportName: string
  readonly reportVersion: string
  readonly dataSelection?: unknown
  readonly processingOptions?: Readonly<Record<string, string>> | undefined
}

export interface UbeSubmitResult {
  readonly jobNumber: string
  readonly executionServer: string
  readonly reportName: string
  readonly reportVersion: string
  readonly raw: unknown
}

export type UbeJobPhase = 'waiting' | 'processing' | 'done' | 'error' | 'unknown'

export interface UbeJobStatusResult {
  readonly jobNumber: string
  readonly statusCode: string
  readonly status: UbeJobPhase
  readonly reportName: string
  readonly version: string
  readonly executionServer: string
}

export interface UbePdfDownloadResult extends AISBinaryDownloadResult {
  readonly jobNumber: string
  readonly dataUri: string
}

function classifyUbeStatusCode(code: string): UbeJobPhase {
  const upper = code.trim().toUpperCase()
  if (upper === 'D' || upper === 'S') {
    return 'done'
  }
  if (upper === 'E') {
    return 'error'
  }
  if (upper === 'P') {
    return 'processing'
  }
  if (upper === 'W' || upper === 'H' || upper === 'I') {
    return 'waiting'
  }
  return 'unknown'
}

/** Submits a JD Edwards Batch Application (UBE) via AIS `/jderest/v2/report/execute`. */
export async function submitUbeReport(
  client: OrchestrationClient,
  request: UbeSubmitRequest,
): Promise<UbeSubmitResult> {
  const callService = requireAisService(client, 'Report Execute (/report/execute.ais)')
  const reportName = request.reportName.trim().toUpperCase()
  const reportVersion = request.reportVersion.trim().toUpperCase()
  const payload: Record<string, unknown> = { reportName, reportVersion }
  if (request.dataSelection !== undefined) {
    payload.dataSelection = request.dataSelection
  }
  if (request.processingOptions !== undefined) {
    payload.processingOptions = request.processingOptions
  }
  const reply = await callService(REPORT_EXECUTE_SERVICE, payload, { version: SERVICE_VERSION_2 })
  const rec = isRecord(reply) ? reply : undefined
  const jobNumber = firstStr(rec, ['jobNumber', 'jobNbr', 'JCJOBNBR'])
  const executionServer = firstStr(rec, ['executionServer', 'server', 'JCEXEHOST'])
  return { jobNumber, executionServer, reportName, reportVersion, raw: reply }
}

/** Polls JD Edwards Job Control Status Master (`F986110`) via AIS Data Service for UBE job progress. */
export async function pollUbeJobStatus(
  client: OrchestrationClient,
  jobNumber: string,
): Promise<UbeJobStatusResult> {
  const callService = requireAisService(client, 'Data Service (F986110)')
  const cleanJob = jobNumber.trim()
  const reply = await callService(
    DATA_SERVICE,
    {
      targetName: 'F986110',
      targetType: 'table',
      dataServiceType: 'BROWSE',
      outputType: 'GRID_DATA',
      findOnEntry: 'TRUE',
      maxPageSize: '1',
      returnControlIDs: 'F986110.JCJOBNBR|F986110.JCJOBSTS|F986110.JCFNDFUF2|F986110.JCEXEHOST',
      query: {
        matchType: 'MATCH_ALL',
        condition: [
          {
            controlId: 'F986110.JCJOBNBR',
            operator: 'EQUAL',
            value: [{ content: cleanJob, specialValueId: 'LITERAL' }],
          },
        ],
      },
    },
    { version: SERVICE_VERSION_2 },
  )
  const parsed = parseAisFormServiceResponse(reply, 'DATABROWSE_F986110')
  const row = parsed.rows[0]
  const statusCode = readStr(row?.F986110_JCJOBSTS ?? row?.JCJOBSTS)
  const fnRaw = readStr(row?.F986110_JCFNDFUF2 ?? row?.JCFNDFUF2)
  const [reportName = '', version = ''] = fnRaw.split('_')
  const executionServer = readStr(row?.F986110_JCEXEHOST ?? row?.JCEXEHOST)
  return {
    jobNumber: cleanJob,
    statusCode,
    status: classifyUbeStatusCode(statusCode),
    reportName,
    version,
    executionServer,
  }
}

/** Downloads a completed UBE PDF output via `/jderest/v2/report/download` with a preview data URI. */
export async function downloadUbeReportPdf(
  client: OrchestrationClient,
  request: {
    readonly jobNumber: string
    readonly executionServer: string
    readonly reportName?: string | undefined
    readonly reportVersion?: string | undefined
  },
): Promise<UbePdfDownloadResult> {
  const callService = requireAisService(client, 'Report Download (/report/download.ais)')
  const reply = await callService(
    REPORT_DOWNLOAD_SERVICE,
    {
      jobNumber: request.jobNumber.trim(),
      executionServer: request.executionServer.trim(),
      ...(request.reportName ? { reportName: request.reportName.trim().toUpperCase() } : {}),
      ...(request.reportVersion
        ? { reportVersion: request.reportVersion.trim().toUpperCase() }
        : {}),
    },
    { version: SERVICE_VERSION_2, responseType: 'binary' },
  )
  const fallbackName = `${request.reportName ?? 'UBE'}_${request.jobNumber.trim()}.pdf`
  const binary = normalizeBinaryReply(reply, fallbackName, 'application/pdf')
  return {
    ...binary,
    jobNumber: request.jobNumber.trim(),
    dataUri: buildBinaryDataUri(binary.bytes, binary.mimeType),
  }
}

// ---------------------------------------------------------------------------
// 4. Watchlist & JDE Notification Alert Polling
// ---------------------------------------------------------------------------

export interface JdeNotificationItem {
  readonly id: string
  readonly subject: string
  readonly message: string
  readonly createdAt: string
  readonly unread: boolean
  readonly shortcutAppId?: string | undefined
  readonly shortcutFormId?: string | undefined
}

export interface WatchlistAlertRule {
  readonly watchlistId: string
  readonly label?: string | undefined
  /** Trigger when count reaches or exceeds this value even if JDE did not set status=warning/critical. */
  readonly minCount?: number | undefined
}

export interface WatchlistAlertEvent {
  readonly kind: 'watchlist'
  readonly watchlistId: string
  readonly label: string
  readonly count: number
  readonly previousCount: number | undefined
  readonly status: WatchlistResult['status']
}

function extractNotificationArray(reply: unknown): readonly unknown[] {
  if (!isRecord(reply)) {
    return []
  }
  const list = reply.notifications ?? reply.messages ?? reply.items
  return Array.isArray(list) ? list : []
}

function parseNotificationEntry(item: unknown, idx: number): JdeNotificationItem | undefined {
  if (!isRecord(item)) {
    return undefined
  }
  const subject = firstStr(item, ['subject', 'title', 'name'])
  const message = firstStr(item, ['body', 'message', 'description'])
  if (subject === '' && message === '') {
    return undefined
  }
  const id =
    firstStr(item, ['id', 'omwObjectName', 'messageId', 'notificationId']) || `notif-${idx + 1}`
  const shortcutAppId = firstStr(item, ['appId', 'applicationId'])
  const shortcutFormId = firstStr(item, ['formId'])
  return {
    id,
    subject: subject || message,
    message: message || subject,
    createdAt: firstStr(item, ['createdAt', 'dateCreated', 'timestamp', 'updateTime']),
    unread: item.unread !== false && item.read !== true,
    ...(shortcutAppId !== '' ? { shortcutAppId } : {}),
    ...(shortcutFormId !== '' ? { shortcutFormId } : {}),
  }
}

/** Fetches active JD Edwards Notification definitions/alerts via `/jderest/v2/notification/discover`. */
export async function listJdeNotifications(
  client: OrchestrationClient,
  options?: { readonly maxCount?: number | undefined; readonly unreadOnly?: boolean | undefined },
): Promise<JdeNotificationItem[]> {
  const callService = requireAisService(client, 'Notifications (/notification/discover.ais)')
  const reply = await callService(
    NOTIFICATIONS_SERVICE,
    {
      ...(options?.maxCount !== undefined ? { maxCount: options.maxCount } : {}),
      ...(options?.unreadOnly !== undefined ? { unreadOnly: options.unreadOnly } : {}),
    },
    { version: SERVICE_VERSION_2 },
  )
  const parsed: JdeNotificationItem[] = []
  const rawList = extractNotificationArray(reply)
  for (let i = 0; i < rawList.length; i += 1) {
    const item = parseNotificationEntry(rawList[i], i)
    if (item !== undefined && (options?.unreadOnly !== true || item.unread)) {
      parsed.push(item)
    }
  }
  return parsed
}

/**
 * Evaluates a set of EnterpriseOne Watchlist UDOs and returns triggered alerts
 * (warning/critical status or count >= rule.minCount) with delta tracking.
 */
export async function pollWatchlistAlerts(
  client: OrchestrationClient,
  rules: readonly WatchlistAlertRule[],
  previousCounts: Readonly<Record<string, number>> = {},
): Promise<{
  readonly results: readonly WatchlistResult[]
  readonly alerts: readonly WatchlistAlertEvent[]
  readonly nextCounts: Readonly<Record<string, number>>
}> {
  const results: WatchlistResult[] = []
  const alerts: WatchlistAlertEvent[] = []
  const nextCounts: Record<string, number> = { ...previousCounts }

  for (const rule of rules) {
    const res = await fetchWatchlistCount(client, rule.watchlistId)
    results.push(res)
    const prev = previousCounts[rule.watchlistId]
    nextCounts[rule.watchlistId] = res.count
    const thresholdHit = rule.minCount !== undefined && res.count >= rule.minCount
    const escalated = res.status === 'warning' || res.status === 'critical' || thresholdHit
    if (escalated && (prev === undefined || res.count !== prev)) {
      alerts.push({
        kind: 'watchlist',
        watchlistId: res.watchlistId,
        label: rule.label ?? res.label ?? res.watchlistId,
        count: res.count,
        previousCount: prev,
        status: res.status,
      })
    }
  }
  return { results, alerts, nextCounts }
}
