import { DATA_SERVICE } from './data-service.ts'
import {
  SERVICE_VERSION_2,
  type AisCapabilities,
  type DiscoveredInput,
  type DiscoveredInputFormat,
  type DiscoveredOrchestration,
  type DiscoveredOutput,
} from './discover.ts'
import { parseAisFormServiceResponse } from './form-service.ts'
import { buildBinaryDataUri } from './media-objects.ts'
import {
  requireAisService,
  type AISBinaryDownloadResult,
  type AISBinaryUploadPart,
  type AISServiceOptions,
  type OrchestrationClient,
  type OrchestrationFileOptions,
  type OrchestrationPayload,
} from './orchestration.ts'
import {
  firstDisplayString,
  isPlainRecord,
  normalizeBinaryReply,
  readDisplayString,
} from './runtime.ts'
import type { BinaryFileLike } from './transport-types.ts'
import { classifyMutationOutcome, type InputsPayload, type NameValue } from '@tamesystems/jde-wire'

/**
 * AIS v2 UBE report submission servlet path (`/report/execute.ais`).
 *
 * @public
 */
export const REPORT_EXECUTE_SERVICE: string = '/report/execute.ais'

/**
 * AIS v2 UBE report status servlet path (`/report/status.ais`).
 *
 * @public
 */
export const REPORT_STATUS_SERVICE: string = '/report/status.ais'

/**
 * AIS v2 UBE report PDF download servlet path (`/report/download.ais`).
 *
 * @public
 */
export const REPORT_DOWNLOAD_SERVICE: string = '/report/download.ais'

/**
 * Request payload for `submitUbeReport`.
 *
 * @public
 */
export interface UbeSubmitRequest {
  readonly reportName: string
  readonly reportVersion: string
  readonly dataSelection?: unknown
  readonly processingOptions?: Readonly<Record<string, string>> | undefined
}

/**
 * Positive-evidence classification for a `/report/execute.ais` UBE submission reply.
 *
 * @public
 */
export interface UbeSubmitOutcome {
  readonly outcome: 'confirmed' | 'rejected' | 'uncertain'
  readonly message?: string | undefined
}

/**
 * Normalized result returned by `submitUbeReport`.
 *
 * @public
 */
export interface UbeSubmitResult {
  readonly outcome: 'confirmed' | 'rejected' | 'uncertain'
  readonly message?: string | undefined
  readonly jobNumber: string
  readonly executionServer: string
  readonly reportName: string
  readonly reportVersion: string
  readonly raw: unknown
}

/**
 * Normalized lifecycle phase of a JD Edwards batch job in `F986110`.
 *
 * @public
 */
export type UbeJobPhase = 'waiting' | 'processing' | 'done' | 'error' | 'unknown'

/**
 * Normalized status snapshot returned by `pollUbeJobStatus`.
 *
 * @public
 */
export interface UbeJobStatusResult {
  readonly jobNumber: string
  readonly statusCode: string
  readonly status: UbeJobPhase
  readonly reportName: string
  readonly version: string
  readonly executionServer: string
}

/**
 * Request payload for `downloadUbeReportPdf`.
 *
 * @public
 */
export interface UbePdfDownloadRequest {
  readonly jobNumber: string
  readonly executionServer: string
  readonly reportName?: string | undefined
  readonly reportVersion?: string | undefined
}

/**
 * Normalized PDF download result returned by `downloadUbeReportPdf`.
 *
 * @public
 */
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

const UBE_JOB_KEYS: readonly string[] = ['jobNumber', 'jobNbr', 'JCJOBNBR']
const UBE_STATUS_KEYS: readonly string[] = [
  'jobStatus',
  'reportStatus',
  'submitStatus',
  'ubeStatus',
]
const UBE_FAIL_STATUS_CODES: ReadonlySet<string> = new Set([
  'E',
  'ERROR',
  'FAIL',
  'FAILED',
  'FAILURE',
  'REJECTED',
  'CANCELLED',
  'CANCELED',
  'FALSE',
])
const UBE_OK_STATUS_CODES: ReadonlySet<string> = new Set([
  'W',
  'H',
  'I',
  'P',
  'D',
  'S',
  'OK',
  'SUCCESS',
  'SUBMITTED',
  'QUEUED',
  'WAITING',
  'PROCESSING',
  'DONE',
  'TRUE',
])

function inspectUbeJobNumberEvidence(
  rec: Readonly<Record<string, unknown>> | undefined,
):
  | { readonly kind: 'valid'; readonly jobNumber: string }
  | { readonly kind: 'absent' }
  | { readonly kind: 'contradictory'; readonly message: string } {
  if (rec === undefined) {
    return { kind: 'absent' }
  }
  const seen: string[] = []
  for (const key of UBE_JOB_KEYS) {
    const raw = readDisplayString(rec[key]).trim()
    if (raw !== '') {
      seen.push(raw)
    }
  }
  if (seen.length === 0) {
    return { kind: 'absent' }
  }
  const unique = new Set(seen)
  if (unique.size > 1) {
    return {
      kind: 'contradictory',
      message: 'JD Edwards returned conflicting batch job numbers in the submission reply.',
    }
  }
  const jobNumber = seen[0] ?? ''
  if (/^0+$/.test(jobNumber) || jobNumber.startsWith('-')) {
    return {
      kind: 'contradictory',
      message: `JD Edwards returned an invalid batch job number ("${jobNumber}").`,
    }
  }
  return { kind: 'valid', jobNumber }
}

function classifySingleUbeStatusValue(raw: unknown): 'ok' | 'failed' | 'ambiguous' {
  if (raw === false) {
    return 'failed'
  }
  if (raw === true) {
    return 'ok'
  }
  const normalized = readDisplayString(raw).trim().toUpperCase()
  if (UBE_FAIL_STATUS_CODES.has(normalized)) {
    return 'failed'
  }
  return UBE_OK_STATUS_CODES.has(normalized) ? 'ok' : 'ambiguous'
}

function inspectUbeStatusEvidence(
  rec: Readonly<Record<string, unknown>> | undefined,
): 'ok' | 'absent' | 'failed' | 'ambiguous' {
  if (rec === undefined) {
    return 'absent'
  }
  for (const boolKey of ['submitted', 'success'] as const) {
    const val = rec[boolKey]
    if (val === false) {
      return 'failed'
    }
    if (val !== undefined && val !== true) {
      return 'ambiguous'
    }
  }
  let sawOk = false
  for (const key of UBE_STATUS_KEYS) {
    const raw = rec[key]
    if (raw === undefined) {
      continue
    }
    const verdict = classifySingleUbeStatusValue(raw)
    if (verdict !== 'ok') {
      return verdict
    }
    sawOk = true
  }
  return sawOk ? 'ok' : 'absent'
}

function classifyFailedUbeStatus(
  hasPositiveSignal: boolean,
  rec: Readonly<Record<string, unknown>> | undefined,
): UbeSubmitOutcome {
  if (hasPositiveSignal) {
    return {
      outcome: 'uncertain',
      message:
        'JD Edwards returned contradictory batch job confirmation and failure status signals.',
    }
  }
  return {
    outcome: 'rejected',
    message:
      readDisplayString(rec?.['message']) || 'JD Edwards rejected the batch report submission.',
  }
}

function resolveNonWireUbeSubmitOutcome(
  wire: ReturnType<typeof classifyMutationOutcome>,
  rec: Readonly<Record<string, unknown>> | undefined,
): UbeSubmitOutcome {
  const jobEvidence = inspectUbeJobNumberEvidence(rec)
  const statusEvidence = inspectUbeStatusEvidence(rec)
  if (jobEvidence.kind === 'contradictory') {
    return { outcome: 'uncertain', message: jobEvidence.message }
  }
  if (statusEvidence === 'failed') {
    return classifyFailedUbeStatus(
      jobEvidence.kind === 'valid' || wire.outcome === 'confirmed',
      rec,
    )
  }
  if (statusEvidence === 'ambiguous') {
    return {
      outcome: 'uncertain',
      message: 'JD Edwards returned an unrecognized batch submission status.',
    }
  }
  if (wire.outcome === 'confirmed' || jobEvidence.kind === 'valid') {
    return {
      outcome: 'confirmed',
      ...(wire.message !== undefined ? { message: wire.message } : {}),
    }
  }
  return {
    outcome: 'uncertain',
    message:
      wire.message ??
      'JD Edwards returned a reply without a job number or batch submission confirmation.',
  }
}

/**
 * Classifies a `/report/execute.ais` UBE submission reply fail-closed: requires a non-empty,
 * non-zero `jobNumber` (`jobNumber`/`jobNbr`/`JCJOBNBR`) or explicit JDE mutation ack with no
 * error, warning, truncation, expiry, or contradictory job/status evidence.
 *
 * @public
 */
export function classifyUbeSubmitReply(reply: unknown): UbeSubmitOutcome {
  const wire = classifyMutationOutcome(reply)
  if (wire.outcome === 'rejected') {
    return {
      outcome: 'rejected',
      message: wire.message ?? 'JD Edwards rejected the batch report submission.',
    }
  }
  if (wire.replyStatus !== 'ok') {
    return {
      outcome: 'uncertain',
      message: wire.message ?? 'JD Edwards did not confirm the batch report submission.',
    }
  }
  return resolveNonWireUbeSubmitOutcome(wire, isPlainRecord(reply) ? reply : undefined)
}

/**
 * Submits a JD Edwards Batch Application (UBE) via AIS `/jderest/v2/report/execute`.
 *
 * @public
 */
export async function submitUbeReport(
  client: OrchestrationClient,
  request: UbeSubmitRequest,
): Promise<UbeSubmitResult> {
  const callService = requireAisService(client, 'Report Execute (/report/execute.ais)')
  const reportName = request.reportName.trim().toUpperCase()
  const reportVersion = request.reportVersion.trim().toUpperCase()
  const payload: Record<string, unknown> = { reportName, reportVersion }
  if (request.dataSelection !== undefined) {
    payload['dataSelection'] = request.dataSelection
  }
  if (request.processingOptions !== undefined) {
    payload['processingOptions'] = request.processingOptions
  }
  const reply = await callService(REPORT_EXECUTE_SERVICE, payload, { version: SERVICE_VERSION_2 })
  const rec = isPlainRecord(reply) ? reply : undefined
  const jobNumber = firstDisplayString(rec, ['jobNumber', 'jobNbr', 'JCJOBNBR'])
  const executionServer = firstDisplayString(rec, ['executionServer', 'server', 'JCEXEHOST'])
  const classified = classifyUbeSubmitReply(reply)
  return {
    outcome: classified.outcome,
    ...(classified.message !== undefined ? { message: classified.message } : {}),
    jobNumber,
    executionServer,
    reportName,
    reportVersion,
    raw: reply,
  }
}

/**
 * Polls JD Edwards Job Control Status Master (`F986110`) via AIS Data Service for UBE job progress.
 *
 * @public
 */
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
  const statusCode = readDisplayString(row?.['F986110_JCJOBSTS'] ?? row?.['JCJOBSTS'])
  const fnRaw = readDisplayString(row?.['F986110_JCFNDFUF2'] ?? row?.['JCFNDFUF2'])
  const [reportName = '', version = ''] = fnRaw.split('_')
  const executionServer = readDisplayString(row?.['F986110_JCEXEHOST'] ?? row?.['JCEXEHOST'])
  return {
    jobNumber: cleanJob,
    statusCode,
    status: classifyUbeStatusCode(statusCode),
    reportName,
    version,
    executionServer,
  }
}

/**
 * Downloads a completed UBE PDF output via `/jderest/v2/report/download` with a preview data URI.
 *
 * @public
 */
export async function downloadUbeReportPdf(
  client: OrchestrationClient,
  request: UbePdfDownloadRequest,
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

export type {
  AISBinaryDownloadResult,
  AISBinaryUploadPart,
  AisCapabilities,
  AISServiceOptions,
  BinaryFileLike,
  DiscoveredInput,
  DiscoveredInputFormat,
  DiscoveredOrchestration,
  DiscoveredOutput,
  InputsPayload,
  NameValue,
  OrchestrationClient,
  OrchestrationFileOptions,
  OrchestrationPayload,
}
