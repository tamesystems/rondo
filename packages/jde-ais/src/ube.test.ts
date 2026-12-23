import { describe, expect, it, vi } from 'vite-plus/test'

import type { OrchestrationClient } from './orchestration.ts'
import { downloadUbeReportPdf, pollUbeJobStatus } from './ube.ts'

function clientReplying(reply: unknown) {
  const callAISService = vi.fn(async () => reply)
  const client: OrchestrationClient = { invoke: async () => ({}), callAISService }
  return { client, callAISService }
}

const PDF_REQUEST = { jobNumber: '42001', executionServer: 'ENT01', reportName: 'R42565' }

describe('pollUbeJobStatus job number guard', () => {
  it.each(['', '   ', '0', '-4', 'unknown'])(
    'rejects the job number "%s" without querying AIS',
    async (jobNumber) => {
      const { client, callAISService } = clientReplying({})
      await expect(pollUbeJobStatus(client, jobNumber)).rejects.toThrow(
        'A valid batch job number is required to check job status.',
      )
      expect(callAISService).not.toHaveBeenCalled()
    },
  )

  it('trims a valid job number before querying', async () => {
    const { client, callAISService } = clientReplying({})
    expect(await pollUbeJobStatus(client, ' 42001 ')).toMatchObject({
      jobNumber: '42001',
      status: 'unknown',
    })
    expect(callAISService).toHaveBeenCalledTimes(1)
  })
})

describe('downloadUbeReportPdf payload check', () => {
  it.each([
    ['an HTML page', '<html>Error</html>', 'an HTML or XML page'],
    ['an indented HTML page', '\n  <!DOCTYPE html><p>%PDF-1.4</p>', 'an HTML or XML page'],
    ['a JSON object', '{"message":"Not found"}', 'a JSON reply'],
    ['a JSON list', '[]', 'a JSON reply'],
    ['plain text', 'Spool file missing', 'content that is not a PDF'],
    ['a truncated signature', '%PDF', 'content that is not a PDF'],
  ])('rejects %s returned with HTTP 200', async (_label, body, described) => {
    const { client } = clientReplying({
      bytes: new TextEncoder().encode(body),
      mimeType: 'application/pdf',
      fileName: 'R42565_42001.pdf',
    })
    await expect(downloadUbeReportPdf(client, PDF_REQUEST)).rejects.toThrow(
      `EnterpriseOne returned ${described} instead of the PDF for job 42001.`,
    )
  })

  it('rejects an empty payload', async () => {
    const { client } = clientReplying(new Uint8Array(0))
    await expect(downloadUbeReportPdf(client, PDF_REQUEST)).rejects.toThrow(
      'EnterpriseOne returned an empty PDF for job 42001.',
    )
  })

  it('returns a payload that starts with the PDF signature', async () => {
    const { client } = clientReplying(new TextEncoder().encode('%PDF-1.7'))
    expect(await downloadUbeReportPdf(client, PDF_REQUEST)).toMatchObject({
      jobNumber: '42001',
      fileName: 'R42565_42001.pdf',
      dataUri: 'data:application/pdf;base64,JVBERi0xLjc=',
    })
  })
})
