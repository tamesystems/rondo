import { DATA_SERVICE } from './data-service.ts'
import {
  SERVICE_VERSION_2,
  type AisCapabilities,
  type DiscoveredInput,
  type DiscoveredInputFormat,
  type DiscoveredOrchestration,
  type DiscoveredOutput,
} from './discover.ts'
import { AisSessionExpiredError } from './errors.ts'
import { parseAisFormServiceResponse } from './form-service.ts'
import { buildBinaryDataUri } from './media-objects.ts'
import {
  requireAisService,
  type AISBinaryDownloadResult,
  type AISBinaryUploadPart,
  type AISServiceOptions,
  type OrchestrationClient,
  type OrchestrationDispatchOptions,
  type OrchestrationFileOptions,
  type OrchestrationPayload,
  type TransportLockFence,
} from './orchestration.ts'
import {
  firstDisplayString,
  isPlainRecord,
  normalizeBinaryReply,
  readDisplayString,
} from './runtime.ts'
import type { BinaryFileLike } from './transport-types.ts'
import {
  classifyReply,
  classifyUbeSubmitReply as classifyWireUbeSubmitReply,
  parseValidUbeJobNumber,
  type InputsPayload,
  type NameValue,
} from '@tamesystems/jde-wire'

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
  readonly jobNumber?: string | undefined
}

/**
 * Classifies a `/report/execute.ais` UBE submission reply fail-closed via `@tamesystems/jde-wire`.
 *
 * @public
 */
export function classifyUbeSubmitReply(reply: unknown): UbeSubmitOutcome {
  return classifyWireUbeSubmitReply(reply)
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

/**
 * Submits a JD Edwards Batch Application (UBE) via AIS `/jderest/v2/report/execute`.
 *
 * @public
 */
export async function submitUbeReport(
  client: OrchestrationClient,
  request: UbeSubmitRequest,
  dispatchOptions?: OrchestrationDispatchOptions,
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
  const reply = await callService(REPORT_EXECUTE_SERVICE, payload, {
    version: SERVICE_VERSION_2,
    ...(dispatchOptions !== undefined ? dispatchOptions : {}),
  })
  const rec = isPlainRecord(reply) ? reply : undefined
  const executionServer = firstDisplayString(rec, ['executionServer', 'server', 'JCEXEHOST'])
  const classified = classifyUbeSubmitReply(reply)
  return {
    outcome: classified.outcome,
    ...(classified.message !== undefined ? { message: classified.message } : {}),
    jobNumber: classified.jobNumber ?? '',
    executionServer,
    reportName,
    reportVersion,
    raw: reply,
  }
}

function requireUbeJobNumber(raw: string): string {
  const jobNumber = parseValidUbeJobNumber(raw)
  if (jobNumber === undefined) {
    throw new Error('A valid batch job number is required to check job status.')
  }
  return jobNumber
}

function formatParsedFormErrors(errors: readonly unknown[]): string {
  return errors
    .map((entry) => {
      if (typeof entry === 'string') {
        return entry
      }
      if (typeof entry === 'object' && entry !== null) {
        const rec = entry as Record<string, unknown>
        const desc = rec['DESC'] ?? rec['TITLE'] ?? rec['message'] ?? rec['CODE']
        if (typeof desc === 'string' && desc.trim() !== '') {
          return desc.trim()
        }
      }
      return 'EnterpriseOne error'
    })
    .join('; ')
}

function assertUbePollReplyClean(reply: unknown): ReturnType<typeof parseAisFormServiceResponse> {
  const wire = classifyReply(reply)
  if (wire.status === 'expired') {
    throw new AisSessionExpiredError(
      wire.message ?? 'Your EnterpriseOne session expired while checking batch job status.',
    )
  }
  if (wire.status === 'error' || wire.status === 'invalid') {
    throw new Error(
      wire.message ?? 'EnterpriseOne returned an error while checking batch job status in F986110.',
    )
  }
  const parsed = parseAisFormServiceResponse(reply, 'DATABROWSE_F986110')
  if (parsed.errors.length > 0) {
    throw new Error(formatParsedFormErrors(parsed.errors))
  }
  return parsed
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
  const cleanJob = requireUbeJobNumber(jobNumber)
  const callService = requireAisService(client, 'Data Service (F986110)')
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
  const parsed = assertUbePollReplyClean(reply)
  const row =
    parsed.formName === 'DATABROWSE_F986110'
      ? parsed.rows.find(
          (candidate) =>
            parseValidUbeJobNumber(candidate['F986110_JCJOBNBR'] ?? candidate['JCJOBNBR']) ===
            cleanJob,
        )
      : undefined
  const statusCode = readDisplayString(row?.['F986110_JCJOBSTS'] ?? row?.['JCJOBSTS'])
  const fnRaw = readDisplayString(row?.['F986110_JCFNDFUF2'] ?? row?.['JCFNDFUF2'])
  const [reportName = '', ...versionParts] = fnRaw.split('_')
  const executionServer = readDisplayString(row?.['F986110_JCEXEHOST'] ?? row?.['JCEXEHOST'])
  return {
    jobNumber: cleanJob,
    statusCode,
    status: classifyUbeStatusCode(statusCode),
    reportName,
    version: versionParts.join('_'),
    executionServer,
  }
}

const PDF_SIGNATURE = '%PDF-'

function describeNonPdfReply(head: string): string {
  const text = head.trimStart()
  if (text.startsWith('<')) {
    return 'an HTML or XML page'
  }
  return text.startsWith('{') || text.startsWith('[') ? 'a JSON reply' : 'content that is not a PDF'
}

/** Servers answer a failed download with an HTTP 200 error page, so only the bytes prove a PDF. */
function requirePdfBytes(bytes: Uint8Array, jobNumber: string): void {
  if (bytes.byteLength === 0) {
    throw new Error(`EnterpriseOne returned an empty PDF for job ${jobNumber}.`)
  }
  const head = String.fromCharCode(...bytes.subarray(0, 64))
  if (!head.startsWith(PDF_SIGNATURE)) {
    const received = describeNonPdfReply(head)
    throw new Error(`EnterpriseOne returned ${received} instead of the PDF for job ${jobNumber}.`)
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
  requirePdfBytes(binary.bytes, request.jobNumber.trim())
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
  OrchestrationDispatchOptions,
  OrchestrationFileOptions,
  OrchestrationPayload,
  TransportLockFence,
}
