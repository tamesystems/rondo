import { describe, expect, it, vi } from 'vite-plus/test'

import { fetchDataServiceNextPage } from './data-service.ts'
import { parseAisFormServiceResponse } from './form-service.ts'
import { fetchJargonLabels } from './jargon.ts'
import { listMediaObjects } from './media-objects.ts'
import type { OrchestrationClient } from './orchestration.ts'
import { pollUbeJobStatus } from './ube.ts'
import { fetchUdcOptions } from './udc.ts'
import { pollWatchlistAlerts } from './watchlist.ts'

function clientWith(reply: unknown) {
  return { invoke: vi.fn(), callAISService: vi.fn(async () => reply) } satisfies OrchestrationClient
}

function grid(rowset: unknown[]) {
  return { data: { gridData: { rowset } } }
}

describe('servlet result decoding', () => {
  it('identifies the form that supplied the fields', () => {
    const result = parseAisFormServiceResponse({ fs_B: { data: { item: 'B1' } } }, 'A')
    expect(result.formName).toBe('B')
    expect(result.fields).toEqual({ item: 'B1' })
  })

  it('retains form and envelope diagnostics with the requested fields', () => {
    const result = parseAisFormServiceResponse(
      {
        fs_B: { data: { item: 'B1' } },
        fs_bad: null,
        fs_A: {
          data: { item: 'A1' },
          errors: [],
          warnings: [{ TITLE: 'Form warning' }],
          sysErrors: [{ TITLE: 'Form system error' }],
        },
        errors: [{ TITLE: 'Envelope error' }],
        warnings: [{ TITLE: 'Envelope warning' }],
        sysErrors: [{ TITLE: 'Envelope system error' }],
      },
      'A',
    )
    expect(result.formName).toBe('A')
    expect(result.fields).toEqual({ item: 'A1' })
    expect(result.errors.map((m) => m.title)).toEqual(['Envelope error'])
    expect(result.warnings.map((m) => m.title)).toEqual(['Form warning', 'Envelope warning'])
    expect(result.sysErrors.map((m) => m.title)).toEqual([
      'Form system error',
      'Envelope system error',
    ])
  })

  it.each([{}, { errors: [{ TITLE: 'Unavailable' }] }])(
    'rejects a poll without a count and preserves its baseline (%j)',
    async (reply) => {
      const previous = { WL: 12 }
      await expect(
        pollWatchlistAlerts(clientWith(reply), [{ watchlistId: 'WL' }], previous),
      ).rejects.toThrow('JD Edwards did not return a watchlist count.')
      expect(previous).toEqual({ WL: 12 })
    },
  )

  it.each([0, '0'])('records a genuine zero count (%j)', async (count) => {
    const result = await pollWatchlistAlerts(clientWith({ count }), [{ watchlistId: 'WL' }], {
      WL: 12,
    })
    expect(result.nextCounts).toEqual({ WL: 0 })
    expect(result.results).toEqual([{ watchlistId: 'WL', count: 0, status: 'normal' }])
  })

  it('tracks an elevated count across padded and unpadded watchlist IDs', async () => {
    const client = clientWith({ count: 12, warningThreshold: 5 })
    const first = await pollWatchlistAlerts(client, [{ watchlistId: ' WL ' }])
    expect(first.alerts.map((a) => a.watchlistId)).toEqual(['WL'])
    const second = await pollWatchlistAlerts(client, [{ watchlistId: 'WL' }], first.nextCounts)
    expect(second.alerts).toEqual([])
    expect(second.nextCounts).toEqual({ WL: 12 })
  })

  it('ignores a similarly named UDC table', async () => {
    const other = { fs_DATABROWSE_F00050: grid([{ KY: 'X', DL01: 'Other' }]) }
    const client = clientWith({ ...other, fs_DATABROWSE_F0005: grid([]) })
    expect(await fetchUdcOptions(client, '41', 'L')).toEqual([])
  })

  it('distinguishes empty UDC results from malformed browse replies', async () => {
    const empty = clientWith({ fs_DATABROWSE_F0005: grid([]) })
    await expect(fetchUdcOptions(empty, '41', 'L')).resolves.toEqual([])
    for (const reply of [
      null,
      { message: 'Service error' },
      { fs_DATABROWSE_F00050: grid([{ KY: 'X' }]) },
      { fs_DATABROWSE_F0005: {} },
      { fs_DATABROWSE_F0005: { data: {} } },
      { fs_DATABROWSE_F0005: { data: { gridData: { rowset: {} } } } },
    ]) {
      await expect(fetchUdcOptions(clientWith(reply), '41', 'L')).rejects.toThrow(
        'JD Edwards did not return a valid list of dropdown options.',
      )
    }
  })

  it('keeps wrapped blank and zero UDC codes', async () => {
    const client = clientWith({
      ServiceRequest1: {
        fs_DATABROWSE_F0005: grid([
          { KY: { value: ' ' }, DL01: 'Released' },
          { KY: '001' },
          { KY: '0' },
          { KY: 0 },
        ]),
      },
    })
    expect(await fetchUdcOptions(client, '41', 'L')).toEqual([
      { code: ' ', description: 'Released' },
      { code: '001', description: '001' },
      { code: '0', description: '0' },
    ])
  })

  it.each([
    ['fs_DATABROWSE_F986110', '18'],
    ['fs_DATABROWSE_F986110', undefined],
    ['fs_DATABROWSE_F9861100', '17'],
  ])('leaves job status unknown for an unrelated grid or job (%s, %s)', async (form, job) => {
    const client = clientWith({
      [String(form)]: grid([
        { JCJOBNBR: job, JCJOBSTS: 'D', JCFNDFUF2: 'R123_VER_01', JCEXEHOST: 'ENT01' },
      ]),
    })
    expect(await pollUbeJobStatus(client, '17')).toEqual({
      jobNumber: '17',
      status: 'unknown',
      statusCode: '',
      reportName: '',
      version: '',
      executionServer: '',
    })
  })

  it('retains the full version of a matching UBE job', async () => {
    const client = clientWith({
      fs_DATABROWSE_F986110: grid([{ JCJOBNBR: 17, JCJOBSTS: 'D', JCFNDFUF2: 'R123_VER_01' }]),
    })
    expect(await pollUbeJobStatus(client, '17')).toMatchObject({
      status: 'done',
      reportName: 'R123',
      version: 'VER_01',
    })
  })

  it('uses the first nonblank jargon label and alias', async () => {
    const client = clientWith({
      requestedItems: [
        { szDict: 'LITM', colTitle: ' ', description: 'Item number' },
        { szDict: ' ', alias: ' itm ', title: 'Short item number' },
      ],
    })
    expect(await fetchJargonLabels(client, ['LITM', 'ITM'])).toEqual({
      LITM: 'Item number',
      ITM: 'Short item number',
    })
  })

  it('lists only attachments with addressable sequences', async () => {
    const client = clientWith({
      attachments: [
        { sequence: 1, name: 'First' },
        { name: 'Missing' },
        { sequence: 0 },
        { sequence: -1 },
        { sequence: 1.5 },
        { sequence: '2.00000000000000000001' },
        { sequence: '4', name: 'Fourth' },
      ],
    })
    expect(await listMediaObjects(client, 'ABGT', ['1'])).toEqual([
      { sequence: 1, name: 'First', type: 'FILE' },
      { sequence: 4, name: 'Fourth', type: 'FILE' },
    ])
  })

  it.each(['/next', '/next#fragment?page=2', '?', '/next?=2', 'https://ais.example/next'])(
    'rejects a cursor without a usable query before dispatch (%s)',
    async (href) => {
      const client = clientWith({})
      await expect(fetchDataServiceNextPage(client, href)).rejects.toThrow(
        'The next-page link has no valid query.',
      )
      expect(client.callAISService).not.toHaveBeenCalled()
    },
  )

  it('preserves question marks and encoded fragments in bare query values', async () => {
    const client = clientWith({})
    await fetchDataServiceNextPage(client, 'cursor=abc?xyz%23tail&page=2#section')
    expect(client.callAISService).toHaveBeenCalledWith(
      '/dataservice/next.ais',
      { cursor: 'abc?xyz#tail', page: '2' },
      { method: 'GET', version: 'v2' },
    )
  })

  it.each([
    '/next?page=2#section',
    '?page=2#section',
    'page=2#section',
    'https://ais.example/next?page=2#section',
  ])('dispatches only the cursor query (%s)', async (href) => {
    const client = clientWith({ rows: [2] })
    await expect(fetchDataServiceNextPage(client, href)).resolves.toEqual({ rows: [2] })
    expect(client.callAISService).toHaveBeenCalledWith(
      '/dataservice/next.ais',
      { page: '2' },
      { method: 'GET', version: 'v2' },
    )
  })
})
