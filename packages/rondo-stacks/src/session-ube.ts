import {
  assertNever,
  downloadUbeReportPdf,
  pollUbeJobStatus,
  type UbeJobStatusResult,
  type UbePdfDownloadResult,
  type UbeSubmitRequest,
  type UbeSubmitResult,
} from '@tamesystems/rondo-host'

import type { JdeOutcomeStatus } from './classify.ts'
import { compileUbeSubmitIntent, executeIntent } from './durable-write-capability.ts'
import { dispatchGuardedJdeWrite } from './guarded-write.ts'
import type { SessionControllerHost } from './session-controller-host.ts'

// Internal UBE (Batch Application) submission, status polling, and PDF download controller.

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
