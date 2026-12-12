import { describe, expect, it, vi } from 'vite-plus/test'

import {
  buildBinaryDataUri,
  bytesToBase64,
  callAisFormService,
  createAisRestClient,
  downloadMediaObjectFile,
  downloadUbeReportPdf,
  executeAisAppStack,
  listJdeNotifications,
  pollUbeJobStatus,
  pollWatchlistAlerts,
  submitUbeReport,
  uploadMediaObjectFile,
} from './index.ts'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function binaryResponse(bytes: Uint8Array, contentType: string, fileName: string): Response {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new Response(copy, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${fileName}"`,
    },
  })
}

function extractRequestUrl(input: string | URL | Request): string {
  if (typeof input === 'string') {
    return input
  }
  return input instanceof URL ? input.href : input.url
}

function createRestWithMockFetch(handler: (url: string, init?: RequestInit) => Response) {
  const calls: { readonly url: string; readonly init?: RequestInit | undefined }[] = []
  const fetcher: typeof globalThis.fetch = vi.fn(async (input, init) => {
    const url = extractRequestUrl(input)
    calls.push({ url, init })
    return handler(url, init)
  })
  const client = createAisRestClient({
    baseUrl: 'https://ais.example.com',
    auth: {
      mode: 'token',
      session: {
        endpoint: 'https://ais.example.com',
        version: 1,
        token: 'TOK123',
        deviceName: 'E1TEST',
        user: { userId: 'JDE_OP', environment: 'JPD920' },
      },
    },
    fetch: fetcher,
  })
  return { client, calls }
}

describe('Phase 13 — Deep EnterpriseOne AIS v2 services (@tamesystems/rondo-host)', () => {
  it('uploads and downloads binary Media Objects (/file/upload & /file/download) via multipart FormData and binary Response', async () => {
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
    const { client, calls } = createRestWithMockFetch((url) => {
      if (url.endsWith('/jderest/v2/file/upload')) {
        return jsonResponse({ sequence: 7, fileName: 'pallet.jpg' })
      }
      if (url.endsWith('/jderest/v2/file/download')) {
        return binaryResponse(jpegBytes, 'image/jpeg', 'pallet.jpg')
      }
      return jsonResponse({})
    })

    const uploaded = await uploadMediaObjectFile(client, {
      moStructure: 'gt4311',
      moKey: ['1001', 'OP', '00001'],
      fileName: 'pallet.jpg',
      mimeType: 'image/jpeg',
      bytes: jpegBytes,
    })
    expect(uploaded.sequence).toBe(7)
    expect(calls[0]?.url).toBe('https://ais.example.com/jderest/v2/file/upload')
    expect(calls[0]?.init?.body).toBeInstanceOf(FormData)
    const sentForm = calls[0]?.init?.body as FormData
    const rawMoAdd = sentForm.get('moAdd')
    expect(typeof rawMoAdd).toBe('string')
    const moAddJson = JSON.parse(rawMoAdd as string) as Record<string, unknown>
    expect(moAddJson['moStructure']).toBe('GT4311')
    expect(moAddJson['token']).toBe('TOK123')

    const downloaded = await downloadMediaObjectFile(client, {
      moStructure: 'GT4311',
      moKey: ['1001', 'OP', '00001'],
      sequence: 7,
    })
    expect(downloaded.fileName).toBe('pallet.jpg')
    expect(downloaded.mimeType).toBe('image/jpeg')
    expect(Array.from(downloaded.bytes)).toEqual(Array.from(jpegBytes))
    expect(downloaded.dataUri).toBe(buildBinaryDataUri(jpegBytes, 'image/jpeg'))
    expect(bytesToBase64(new Uint8Array([72, 105]))).toBe('SGk=')
  })

  it('calls AIS Form Service (/formservice) and Application Stack (/appstack) parsing fields, rows, and JDE errors', async () => {
    const { client } = createRestWithMockFetch((url) => {
      if (url.endsWith('/jderest/v2/formservice')) {
        return jsonResponse({
          fs_P4113_W4113A: {
            title: 'Inventory Transfers',
            data: {
              txtDocNumber_15: { value: '99812' },
              gridData: {
                rowset: [{ sItemNumber_19: { value: 'WIDGET-1' }, mnQty_26: { value: 12 } }],
              },
            },
            errors: [
              {
                CODE: '0042',
                TITLE: 'Invalid Location',
                DESC: 'Location A99 does not exist',
                ERRORCONTROL: '22',
              },
            ],
            warnings: [],
          },
        })
      }
      if (url.endsWith('/jderest/v2/appstack')) {
        return jsonResponse({
          stackId: 4,
          stateId: 2,
          rid: 'rid-abc',
          currentApp: 'P4312_W4312A',
          fs_P4312_W4312A: {
            title: 'PO Receipts',
            data: { txtOrder_11: { value: '45001' } },
          },
        })
      }
      return jsonResponse({})
    })

    const formRes = await callAisFormService(client, {
      formName: 'P4113_W4113A',
      version: 'ZJDE0001',
      formServiceAction: 'C',
      formActions: [
        { command: 'SetControlValue', controlID: '18', value: 'WIDGET-1' },
        { command: 'DoAction', controlID: '12' },
      ],
    })
    expect(formRes.title).toBe('Inventory Transfers')
    expect(formRes.fields['txtDocNumber_15']).toBe('99812')
    expect(formRes.rows).toEqual([{ sItemNumber_19: 'WIDGET-1', mnQty_26: 12 }])
    expect(formRes.errors[0]?.description).toBe('Location A99 does not exist')
    expect(formRes.errors[0]?.controlId).toBe('22')

    const stackRes = await executeAisAppStack(client, {
      action: 'open',
      formRequest: { formName: 'P4312_W4312A', formServiceAction: 'R' },
    })
    expect(stackRes.stackId).toBe(4)
    expect(stackRes.stateId).toBe(2)
    expect(stackRes.rid).toBe('rid-abc')
    expect(stackRes.formResult.fields['txtOrder_11']).toBe('45001')
  })

  it('submits UBE reports, polls F986110 status, and downloads binary PDFs', async () => {
    const pdfHeader = new TextEncoder().encode('%PDF-1.7\n')
    const { client } = createRestWithMockFetch((url) => {
      if (url.endsWith('/jderest/v2/report/execute')) {
        return jsonResponse({ jobNumber: '55120', executionServer: 'ENTSRV01' })
      }
      if (url.endsWith('/jderest/v2/dataservice')) {
        return jsonResponse({
          fs_DATABROWSE_F986110: {
            data: {
              gridData: {
                rowset: [
                  {
                    F986110_JCJOBNBR: '55120',
                    F986110_JCJOBSTS: 'D',
                    F986110_JCFNDFUF2: 'R42565_XJDE0001',
                    F986110_JCEXEHOST: 'ENTSRV01',
                  },
                ],
              },
            },
          },
        })
      }
      if (url.endsWith('/jderest/v2/report/download')) {
        return binaryResponse(pdfHeader, 'application/pdf', 'R42565_55120.pdf')
      }
      return jsonResponse({})
    })

    const sub = await submitUbeReport(client, {
      reportName: 'R42565',
      reportVersion: 'XJDE0001',
    })
    expect(sub.jobNumber).toBe('55120')
    expect(sub.executionServer).toBe('ENTSRV01')

    const status = await pollUbeJobStatus(client, '55120')
    expect(status.status).toBe('done')
    expect(status.reportName).toBe('R42565')
    expect(status.version).toBe('XJDE0001')

    const pdf = await downloadUbeReportPdf(client, {
      jobNumber: '55120',
      executionServer: 'ENTSRV01',
      reportName: 'R42565',
    })
    expect(pdf.mimeType).toBe('application/pdf')
    expect(pdf.fileName).toBe('R42565_55120.pdf')
    expect(pdf.dataUri.startsWith('data:application/pdf;base64,')).toBe(true)
  })

  it('lists JDE Notifications and polls Watchlist alert deltas', async () => {
    let heldCount = 5
    const { client } = createRestWithMockFetch((url) => {
      if (url.endsWith('/jderest/v2/notification/discover')) {
        return jsonResponse({
          notifications: [
            {
              id: 'N-1',
              subject: 'PO Hold Approval',
              body: 'Order 45001 requires supervisor release.',
              unread: true,
              appId: 'P43081',
              formId: 'W43081A',
            },
            {
              id: 'N-2',
              subject: 'Old Notice',
              body: 'Already read.',
              unread: false,
            },
          ],
        })
      }
      if (url.endsWith('/jderest/v2/watchlist')) {
        return jsonResponse({
          records: heldCount,
          warningThreshold: 3,
          criticalThreshold: 10,
          watchlistName: 'Held Orders',
        })
      }
      return jsonResponse({})
    })

    const unread = await listJdeNotifications(client, { unreadOnly: true })
    expect(unread).toHaveLength(1)
    expect(unread[0]?.shortcutAppId).toBe('P43081')

    const first = await pollWatchlistAlerts(client, [
      { watchlistId: 'WL_HELD', label: 'Held Orders' },
    ])
    expect(first.alerts).toHaveLength(1)
    expect(first.alerts[0]?.status).toBe('warning')

    // Same count on next poll -> no duplicate alert
    const second = await pollWatchlistAlerts(
      client,
      [{ watchlistId: 'WL_HELD', label: 'Held Orders' }],
      first.nextCounts,
    )
    expect(second.alerts).toHaveLength(0)

    // Escalated count -> emits new critical alert
    heldCount = 12
    const third = await pollWatchlistAlerts(
      client,
      [{ watchlistId: 'WL_HELD', label: 'Held Orders' }],
      second.nextCounts,
    )
    expect(third.alerts).toHaveLength(1)
    expect(third.alerts[0]?.status).toBe('critical')
    expect(third.alerts[0]?.previousCount).toBe(5)
  })
})
