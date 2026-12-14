import {
  downloadUbeReportPdf,
  pollUbeJobStatus,
  submitUbeReport,
  type UbeJobStatusResult,
  type UbePdfDownloadResult,
  type UbeSubmitRequest,
  type UbeSubmitResult,
} from '@tamesystems/rondo-host'

import { dispatchGuardedJdeWrite } from './guarded-write.ts'
import type { SessionControllerHost } from './session-controller-host.ts'

// Internal UBE (Batch Application) submission, status polling, and PDF download controller.

export async function runSessionUbeReport(
  host: SessionControllerHost,
  request: UbeSubmitRequest,
): Promise<UbeSubmitResult | undefined> {
  const e1 = host.getEnterpriseOne()
  if (host.isDisposed() || e1 === undefined) {
    return undefined
  }
  const versionLabel = request.reportVersion ? ` (${request.reportVersion})` : ''
  const result = await dispatchGuardedJdeWrite(host, {
    bindingKey: `ube:${request.reportName}`,
    orchestration: `${request.reportName}${versionLabel}`,
    label: `Submit ${request.reportName}`,
    mode: 'mutation',
    inputsSummary: `${request.reportName}${versionLabel}`,
    failureHeadline: `Could not submit ${request.reportName}`,
    invoke: () => submitUbeReport(e1.client, request),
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

export async function fetchSessionUbePdf(
  host: SessionControllerHost,
  request: {
    readonly jobNumber: string
    readonly executionServer: string
    readonly reportName?: string | undefined
    readonly reportVersion?: string | undefined
  },
): Promise<UbePdfDownloadResult | undefined> {
  const e1 = host.getEnterpriseOne()
  if (host.isDisposed() || e1 === undefined) {
    return undefined
  }
  return downloadUbeReportPdf(e1.client, request)
}
