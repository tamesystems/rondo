import {
  assertNever,
  describeError,
  downloadUbeReportPdf,
  pollUbeJobStatus,
  type UbeJobStatusResult,
  type UbePdfDownloadResult,
  type UbeSubmitRequest,
  type UbeSubmitResult,
} from '@tamesystems/rondo-host'

import type { JdeOutcomeStatus } from './classify.ts'
import { compileUbeSubmitIntent, executeIntent } from './durable-write-capability.ts'
import type { SessionExecutionEnvelope } from './execution-envelope.ts'
import { assembleVerifiedBase64PdfChunks, type Base64PdfChunk } from './exact-field-codec.ts'
import { dispatchGuardedJdeWrite } from './guarded-write.ts'
import { invokeQuery } from './invoke-binding.ts'
import type { SessionControllerHost } from './session-controller-host.ts'

// Internal UBE (Batch Application) submission, bounded status polling, and isolated PDF download controller.

export const DEFAULT_UBE_POLL_MAX_ATTEMPTS = 5
export const DEFAULT_UBE_POLL_INTERVAL_MS = 1_500

export type UbeTrackedJobStatus =
  | 'submitted'
  | 'running'
  | 'completed'
  | 'failed'
  | 'pdf-unavailable'

export interface UbeTrackedJobState {
  readonly jobNumber: string
  readonly executionServer: string
  readonly reportName: string
  readonly reportVersion: string
  readonly status: UbeTrackedJobStatus
  readonly statusCode?: string | undefined
  readonly pdfFileName?: string | undefined
  readonly pollError?: string | undefined
  readonly pdfError?: string | undefined
}

/** The one UBE action a session is submitting, polling, or downloading right now. */
export interface ActiveUbeRun {
  readonly jobKey: string
  readonly reportName: string
  readonly isCurrent: () => boolean
}

export interface UbePollOptions {
  readonly maxAttempts?: number | undefined
  readonly intervalMs?: number | undefined
  readonly isCurrent?: (() => boolean) | undefined
  readonly onPoll?: ((polled: UbeJobStatusResult, attempt: number) => void) | undefined
}

export interface UbePollOutcome {
  readonly kind: 'completed' | 'failed' | 'running' | 'aborted' | 'poll-error'
  readonly latest: UbeJobStatusResult | undefined
  readonly attempts: number
  readonly error?: string | undefined
}

export type UbePdfFetchOutcome =
  | { readonly ok: true; readonly fileName: string; readonly dataUri: string }
  | { readonly ok: false; readonly error: string }

export function formatUbeStageError(caught: unknown): string {
  return caught instanceof Error && caught.message.trim() !== ''
    ? caught.message
    : describeError(caught)
}

/** Identifies repeat runs of one report action within one stack, user, and JDE environment. */
export function ubeJobKey(
  envelope: SessionExecutionEnvelope | undefined,
  request: UbeSubmitRequest,
  targetKey: string,
): string {
  return JSON.stringify([
    envelope?.specId,
    envelope?.environment,
    envelope?.targetIdentity,
    envelope?.userId,
    request.reportName.trim().toUpperCase(),
    request.reportVersion.trim().toUpperCase(),
    targetKey,
  ])
}

export function ubeRunInProgressNotice(
  label: string,
  active: ActiveUbeRun,
  jobNumber: string | undefined,
) {
  const progress =
    jobNumber === undefined
      ? `${active.reportName} is still being submitted.`
      : `Job ${jobNumber} for ${active.reportName} is still being checked.`
  return {
    status: 'failure' as const,
    headline: `${label} not submitted — another report is in progress`,
    guidance: `${progress} Wait for it to finish, then try again.`,
  }
}

export function buildUbeTrackedJobState(
  submitted: UbeSubmitResult,
  status: UbeTrackedJobStatus,
  latest?: UbeJobStatusResult,
  extra?: Partial<UbeTrackedJobState>,
): UbeTrackedJobState {
  return {
    ...extra,
    jobNumber: submitted.jobNumber,
    executionServer: latest?.executionServer || submitted.executionServer,
    reportName: submitted.reportName,
    reportVersion: submitted.reportVersion,
    status,
    ...(latest?.statusCode ? { statusCode: latest.statusCode } : {}),
  }
}

function describeUnfinishedPoll(
  label: string,
  job: string,
  server: string,
  active: UbeTrackedJobStatus,
  poll: UbePollOutcome,
) {
  if (job === '') {
    return {
      headline: `Submitted ${label} — no job number returned`,
      guidance:
        'EnterpriseOne accepted the report but returned no job number, so its status cannot be checked here. Check Submitted Jobs (WSJ) before resubmitting.',
      technicalDetail: poll.error,
    }
  }
  const recheck = `Run this report again to check job ${job}; it will not be submitted twice.`
  if (poll.kind === 'poll-error') {
    return {
      headline: `Submitted ${label} — status check unavailable`,
      guidance: `Job ${job} was submitted, but EnterpriseOne status polling failed. Check Submitted Jobs (WSJ). ${recheck}`,
      technicalDetail: poll.error,
    }
  }
  if (active === 'running') {
    return {
      headline: `Submitted ${label} — job ${job} still running`,
      guidance: `Job ${job} is still running on ${server}. Check Submitted Jobs (WSJ). ${recheck}`,
    }
  }
  const code = poll.latest?.statusCode ?? ''
  return {
    headline: `Submitted ${label} — job ${job} status not confirmed`,
    guidance: `Job ${job} was submitted, but its status could not be confirmed in EnterpriseOne. Check Submitted Jobs (WSJ). ${recheck} If the job is not there, close and reopen this page to submit a new one.`,
    technicalDetail:
      code === ''
        ? `No F986110 row was found for job ${job}.`
        : `F986110 returned the unrecognized status "${code}" for job ${job}.`,
  }
}

export function resolveUbePollNotice(
  label: string,
  submitted: UbeSubmitResult,
  poll: UbePollOutcome,
) {
  const server = poll.latest?.executionServer || submitted.executionServer || 'EnterpriseOne'
  const job = submitted.jobNumber
  if (poll.kind === 'failed') {
    const notice = {
      status: 'failure' as const,
      headline: `Submitted job ${job} failed in EnterpriseOne`,
      guidance: `${label} was submitted as job ${job}, then ended in error during EnterpriseOne execution. Check Submitted Jobs (WSJ) before resubmitting.`,
    }
    return {
      jobState: buildUbeTrackedJobState(submitted, 'failed', poll.latest),
      notice,
      ok: false,
    }
  }
  const active: UbeTrackedJobStatus =
    poll.latest?.status === 'waiting' || poll.latest?.status === 'processing'
      ? 'running'
      : 'submitted'
  const notice = {
    status: 'unknown' as const,
    ...describeUnfinishedPoll(label, job, server, active, poll),
  }
  const jobState = buildUbeTrackedJobState(submitted, active, poll.latest, {
    pollError: poll.error,
  })
  return { jobState, notice, ok: true }
}

function mapUbeSubmitOutcome(submitted: UbeSubmitResult): {
  readonly status: JdeOutcomeStatus
  readonly message: string
} {
  switch (submitted.outcome) {
    case 'confirmed':
      return {
        status: 'success',
        message:
          submitted.message ??
          (submitted.jobNumber ? `Job ${submitted.jobNumber} submitted.` : 'Report submitted.'),
      }
    case 'rejected':
      return {
        status: 'failure',
        message: submitted.message ?? 'JD Edwards rejected the batch report submission.',
      }
    case 'uncertain':
      return {
        status: 'unknown',
        message: submitted.message ?? 'JD Edwards did not confirm the batch report submission.',
      }
    default:
      return assertNever(submitted.outcome)
  }
}

export async function runSessionUbeReport(
  host: SessionControllerHost,
  request: UbeSubmitRequest,
): Promise<UbeSubmitResult | undefined> {
  const e1 = host.getEnterpriseOne()
  if (host.isDisposed() || e1 === undefined) {
    return undefined
  }
  const versionLabel = request.reportVersion ? ` (${request.reportVersion})` : ''
  const intent = compileUbeSubmitIntent(request)
  const result = await dispatchGuardedJdeWrite(host, {
    bindingKey: `ube:${request.reportName}`,
    orchestration: `${request.reportName}${versionLabel}`,
    label: `Submit ${request.reportName}`,
    mode: 'mutation',
    inputsSummary: `${request.reportName}${versionLabel}`,
    failureHeadline: `Could not submit ${request.reportName}`,
    intent,
    invoke: async (attempt, ticket) => {
      const activeE1 = ticket.e1 ?? e1
      const executed = await executeIntent(attempt, {
        client: activeE1.client,
        expectedKind: 'ube',
        effectMode: host.env.effectMode,
      })
      if (executed.kind !== 'ube') {
        throw new Error(`Unexpected write intent kind "${executed.kind}" for UBE submission.`)
      }
      return executed.result
    },
    classifyResult: mapUbeSubmitOutcome,
    formatSuccessNotice: (submitted) => ({
      headline: `Submitted ${submitted.reportName}`,
      guidance: submitted.jobNumber
        ? `Job ${submitted.jobNumber} queued on ${submitted.executionServer || 'EnterpriseOne'}.`
        : 'Report submitted to JD Edwards.',
    }),
  })
  return result.ok ? result.value : undefined
}

export async function checkSessionUbeJobStatus(
  host: SessionControllerHost,
  jobNumber: string,
): Promise<UbeJobStatusResult | undefined> {
  const e1 = host.getEnterpriseOne()
  if (host.isDisposed() || e1 === undefined) {
    return undefined
  }
  return pollUbeJobStatus(e1.client, jobNumber)
}

async function runPollStep(
  host: SessionControllerHost,
  jobNumber: string,
  latest: UbeJobStatusResult | undefined,
  attempt: number,
  isCurrent: () => boolean,
): Promise<
  | { readonly done: UbePollOutcome }
  | { readonly done?: undefined; readonly latest: UbeJobStatusResult }
> {
  if (!isCurrent()) {
    return { done: { kind: 'aborted', latest, attempts: attempt - 1 } }
  }
  let result: UbeJobStatusResult | undefined
  try {
    result = await checkSessionUbeJobStatus(host, jobNumber)
  } catch (caught: unknown) {
    const kind = isCurrent() ? 'poll-error' : 'aborted'
    return { done: { kind, latest, attempts: attempt, error: formatUbeStageError(caught) } }
  }
  if (!isCurrent()) {
    return { done: { kind: 'aborted', latest, attempts: attempt } }
  }
  if (result === undefined) {
    const error = 'EnterpriseOne connection became unavailable while checking batch job status.'
    return { done: { kind: 'poll-error', latest, attempts: attempt, error } }
  }
  if (result.status === 'done' || result.status === 'error') {
    const kind = result.status === 'done' ? 'completed' : 'failed'
    return { done: { kind, latest: result, attempts: attempt } }
  }
  return { latest: result }
}

export async function pollSessionUbeJob(
  host: SessionControllerHost,
  jobNumber: string,
  options?: UbePollOptions,
): Promise<UbePollOutcome> {
  const max = Math.max(1, Math.trunc(options?.maxAttempts ?? DEFAULT_UBE_POLL_MAX_ATTEMPTS))
  const ms = Math.max(0, options?.intervalMs ?? DEFAULT_UBE_POLL_INTERVAL_MS)
  const isCurrent = options?.isCurrent ?? (() => !host.isDisposed())
  let latest: UbeJobStatusResult | undefined
  for (let attempt = 1; attempt <= max; attempt += 1) {
    const step = await runPollStep(host, jobNumber, latest, attempt, isCurrent)
    if (step.done !== undefined) {
      return step.done
    }
    latest = step.latest
    options?.onPoll?.(latest, attempt)
    if (attempt < max) {
      await new Promise<void>((resolve) => host.env.setTimeout(resolve, ms))
    }
  }
  return { kind: 'running', latest, attempts: max }
}

export async function fetchSessionUbePdf(
  host: SessionControllerHost,
  request: {
    readonly jobNumber: string
    readonly executionServer: string
    readonly reportName?: string | undefined
    readonly reportVersion?: string | undefined
    /** Optional Classic Page chunked base64 PDF orchestration fallback when JSON proxy rejects binary. */
    readonly chunkedPdfOrchestration?: string | undefined
  },
): Promise<UbePdfDownloadResult | undefined> {
  const e1 = host.getEnterpriseOne()
  if (host.isDisposed() || e1 === undefined) {
    return undefined
  }
  return downloadUbeReportPdf(e1.client, request)
}

const CLASSIC_PAGE_JSON_PROXY_RE = /(?:only\s+support\s+json|json\s+requests\s+and\s+replies)/i

function formatUbePdfError(caught: unknown): string {
  const msg = formatUbeStageError(caught)
  if (CLASSIC_PAGE_JSON_PROXY_RE.test(msg)) {
    return 'Inline PDF download is not supported directly through the EnterpriseOne Classic Page JSON proxy. Open Submitted Jobs (WSJ) in EnterpriseOne to view the report PDF.'
  }
  return msg
}

async function fetchChunkedClassicPagePdf(
  host: SessionControllerHost,
  orchestration: string,
  request: {
    readonly jobNumber: string
    readonly executionServer: string
    readonly reportName?: string | undefined
    readonly reportVersion?: string | undefined
  },
): Promise<UbePdfFetchOutcome> {
  const e1 = host.getEnterpriseOne()
  if (e1 === undefined) {
    return { ok: false, error: 'EnterpriseOne session is unavailable for chunked PDF download.' }
  }
  const invoked = await invokeQuery(
    e1,
    {
      name: orchestration,
      label: 'Download chunked PDF',
      mode: 'query',
      inputFormat: 'generic',
    },
    {
      jobNumber: request.jobNumber,
      executionServer: request.executionServer,
      ...(request.reportName !== undefined ? { reportName: request.reportName } : {}),
      ...(request.reportVersion !== undefined ? { reportVersion: request.reportVersion } : {}),
    },
  )
  if (invoked.kind !== 'replied') {
    return {
      ok: false,
      error: invoked.thrown.message,
    }
  }
  const reply = invoked.reply as {
    readonly chunks?: readonly Base64PdfChunk[] | undefined
    readonly sha256Hex?: string | undefined
    readonly fileName?: string | undefined
  }
  if (!Array.isArray(reply?.chunks) || typeof reply.sha256Hex !== 'string') {
    return {
      ok: false,
      error: 'Chunked PDF orchestration reply is missing verified chunks or sha256Hex.',
    }
  }
  const assembled = await assembleVerifiedBase64PdfChunks({
    chunks: reply.chunks,
    expectedSha256Hex: reply.sha256Hex,
  })
  if (!assembled.ok) {
    return { ok: false, error: assembled.message }
  }
  const fallbackName = `${request.reportName ?? 'UBE'}_${request.jobNumber}.pdf`
  return {
    ok: true,
    fileName:
      typeof reply.fileName === 'string' && reply.fileName.trim() ? reply.fileName : fallbackName,
    dataUri: assembled.dataUri,
  }
}

export async function downloadSessionUbePdf(
  host: SessionControllerHost,
  request: Parameters<typeof fetchSessionUbePdf>[1],
): Promise<UbePdfFetchOutcome> {
  if (!request.jobNumber.trim() || !request.executionServer.trim()) {
    const error = 'EnterpriseOne did not return a job number and execution server for PDF download.'
    return { ok: false, error }
  }
  try {
    const fetched = await fetchSessionUbePdf(host, request)
    if (fetched === undefined) {
      return { ok: false, error: 'EnterpriseOne PDF output is unavailable.' }
    }
    return { ok: true, fileName: fetched.fileName, dataUri: fetched.dataUri }
  } catch (caught: unknown) {
    const msg = formatUbeStageError(caught)
    if (CLASSIC_PAGE_JSON_PROXY_RE.test(msg) && request.chunkedPdfOrchestration?.trim()) {
      return fetchChunkedClassicPagePdf(host, request.chunkedPdfOrchestration.trim(), request)
    }
    return { ok: false, error: formatUbePdfError(caught) }
  }
}
