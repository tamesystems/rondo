import { isJdeConfigurationError } from '@tamesystems/jde-wire'
import { describe, expect, it } from 'vite-plus/test'

import { APP_STACK_SERVICE, executeAisAppStack } from './app-stack.ts'
import {
  DATA_SERVICE,
  DATA_SERVICE_NEXT,
  extractNextPageHref,
  fetchDataServiceNextPage,
} from './data-service.ts'
import {
  createHttpOrchestrationClient,
  parseDevProxy,
  parseLink,
  parseProxyPath,
  readSetting,
} from './dev-proxy.ts'
import {
  CAPABILITIES_SERVICE,
  DISCOVER_SERVICE,
  parseCapabilitiesResponse,
  parseDiscoverResponse,
  resolveDiscoveredOrchestration,
  SERVICE_VERSION_2,
  SERVICE_VERSION_3,
} from './discover.ts'
import { callAisFormService, FORM_SERVICE, parseAisFormServiceResponse } from './form-service.ts'
import type {
  DiscoveredOrchestration,
  DiscoveredOrchestrationLookupResult,
  FetchResponseLike,
  OrchestrationClient,
} from './index.ts'
import {
  AisSessionExpiredError,
  isOutcomeUnknownError,
  resolveDiscoveredOrchestration as resolveDiscoveredOrchestrationFromIndex,
} from './index.ts'
import { fetchJargonLabels, JARGON_SERVICE } from './jargon.ts'
import {
  addMediaObjectText,
  buildBinaryDataUri,
  bytesToBase64,
  classifyMediaObjectTextReply,
  classifyMediaObjectUploadReply,
  downloadMediaObjectFile,
  getMediaObjectText,
  listMediaObjects,
  MEDIA_OBJECT_ADDTEXT_SERVICE,
  MEDIA_OBJECT_DOWNLOAD_SERVICE,
  MEDIA_OBJECT_LIST_SERVICE,
  MEDIA_OBJECT_TEXT_SERVICE,
  MEDIA_OBJECT_UPLOAD_SERVICE,
  uploadMediaObjectFile,
} from './media-objects.ts'
import {
  classifyUbeSubmitReply,
  downloadUbeReportPdf,
  pollUbeJobStatus,
  REPORT_DOWNLOAD_SERVICE,
  REPORT_EXECUTE_SERVICE,
  REPORT_STATUS_SERVICE,
  submitUbeReport,
} from './ube.ts'
import { fetchUdcOptions } from './udc.ts'
import {
  discoverWidgets,
  executeWidget,
  fetchWatchlistCount,
  listJdeNotifications,
  NOTIFICATIONS_SERVICE,
  pollWatchlistAlerts,
  WATCHLIST_SERVICE,
  WIDGET_DISCOVERY_SERVICE,
  WIDGET_EXECUTE_SERVICE,
} from './watchlist.ts'

function jsonReply(body: unknown, status = 200): FetchResponseLike {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: { get: () => null },
    text: async () => text,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  }
}

describe('AIS v2/v3 servlet subpaths', () => {
  it('fails closed pre-dispatch when callAISService capability is absent', async () => {
    const bareClient: OrchestrationClient = {
      invoke: async () => ({}),
    }
    const err = await callAisFormService(bareClient, {
      formName: 'P4101_W4101A',
      formServiceAction: 'R',
    }).catch((e: unknown) => e)
    expect(isJdeConfigurationError(err)).toBe(true)
    expect(isJdeConfigurationError(err) && err.dispatch).toBe('not-sent')
  })

  it('supports ./form-service and ./app-stack', async () => {
    const client: OrchestrationClient = {
      invoke: async () => ({}),
      callAISService: async (service) => {
        if (service === FORM_SERVICE) {
          return {
            fs_P4101_W4101A: {
              title: 'Work With Item Master',
              data: {
                txtItem: { value: '220' },
                gridData: { rowset: [{ z_LITM_1: { value: '220' } }] },
              },
              errors: [],
              warnings: [{ CODE: 'W1', DESC: 'Watch out' }],
            },
          }
        }
        if (service === APP_STACK_SERVICE) {
          return {
            stackId: 7,
            stateId: 2,
            rid: 'rid-9',
            currentApp: 'P4101_W4101A',
            fs_P4101_W4101A: { title: 'Item Master', data: {}, errors: [] },
          }
        }
        return {}
      },
    }

    const form = await callAisFormService(client, {
      formName: 'p4101_w4101a',
      formServiceAction: 'R',
    })
    expect(form.title).toBe('Work With Item Master')
    expect(form.fields['txtItem']).toBe('220')
    expect(form.rows).toEqual([{ z_LITM_1: '220' }])
    expect(form.warnings[0]?.code).toBe('W1')

    const parsed = parseAisFormServiceResponse({ sysErrors: [{ TITLE: 'Sys' }] }, 'P01012_W01012A')
    expect(parsed.sysErrors[0]?.title).toBe('Sys')

    const stack = await executeAisAppStack(client, { action: 'open', stackId: 7 })
    expect(stack.stackId).toBe(7)
    expect(stack.stateId).toBe(2)
    expect(stack.rid).toBe('rid-9')
    expect(stack.currentApp).toBe('P4101_W4101A')
  })

  it('supports ./ube submission, F986110 polling, and PDF download', async () => {
    expect(REPORT_STATUS_SERVICE).toBe('/report/status.ais')
    const client: OrchestrationClient = {
      invoke: async () => ({}),
      callAISService: async (service) => {
        if (service === REPORT_EXECUTE_SERVICE) {
          return { jobNumber: '9001', executionServer: 'ENT01' }
        }
        if (service === DATA_SERVICE) {
          return {
            fs_DATABROWSE_F986110: {
              data: {
                gridData: {
                  rowset: [
                    {
                      F986110_JCJOBNBR: '9001',
                      F986110_JCJOBSTS: 'D',
                      F986110_JCFNDFUF2: 'R014021_XJDE0001',
                      F986110_JCEXEHOST: 'ENT01',
                    },
                  ],
                },
              },
            },
          }
        }
        if (service === REPORT_DOWNLOAD_SERVICE) {
          return new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])
        }
        return {}
      },
    }

    const submitted = await submitUbeReport(client, {
      reportName: 'r014021',
      reportVersion: 'xjde0001',
    })
    expect(submitted.jobNumber).toBe('9001')

    const status = await pollUbeJobStatus(client, '9001')
    expect(status.status).toBe('done')
    expect(status.reportName).toBe('R014021')
    expect(status.version).toBe('XJDE0001')

    const pdf = await downloadUbeReportPdf(client, {
      jobNumber: '9001',
      executionServer: 'ENT01',
      reportName: 'R014021',
    })
    expect(pdf.mimeType).toBe('application/pdf')
    expect(pdf.dataUri).toBe('data:application/pdf;base64,JVBERi0=')
  })

  it('supports ./media-objects list, text, upload, download, and pure base64', async () => {
    expect(bytesToBase64(new Uint8Array([72, 105]))).toBe('SGk=')
    expect(buildBinaryDataUri(new Uint8Array([72, 105]), 'text/plain')).toBe(
      'data:text/plain;base64,SGk=',
    )

    const client: OrchestrationClient = {
      invoke: async () => ({}),
      callAISService: async (service) => {
        if (service === MEDIA_OBJECT_LIST_SERVICE) {
          return { mediaObjects: [{ sequence: 1, itemName: 'Photo.jpg', moType: 'FILE' }] }
        }
        if (service === MEDIA_OBJECT_TEXT_SERVICE) {
          return { text: 'Inspect pallet' }
        }
        if (service === MEDIA_OBJECT_ADDTEXT_SERVICE) {
          return { ok: true }
        }
        if (service === MEDIA_OBJECT_UPLOAD_SERVICE) {
          return { sequence: 2 }
        }
        if (service === MEDIA_OBJECT_DOWNLOAD_SERVICE) {
          return { bytes: new Uint8Array([1, 2, 3]), mimeType: 'application/octet-stream' }
        }
        return {}
      },
    }

    const list = await listMediaObjects(client, 'abgt', ['6001'])
    expect(list).toEqual([{ sequence: 1, name: 'Photo.jpg', type: 'FILE' }])
    expect(await getMediaObjectText(client, 'abgt', ['6001'])).toBe('Inspect pallet')
    expect(await addMediaObjectText(client, 'abgt', ['6001'], 'Note')).toEqual({ ok: true })

    const uploaded = await uploadMediaObjectFile(client, {
      moStructure: 'abgt',
      moKey: ['6001'],
      fileName: 'pic.png',
      mimeType: 'image/png',
      bytes: new Uint8Array([1, 2, 3]),
    })
    expect(uploaded.sequence).toBe(2)

    const downloaded = await downloadMediaObjectFile(client, {
      moStructure: 'abgt',
      moKey: ['6001'],
      sequence: 2,
      fileName: 'pic.png',
    })
    expect(downloaded.mimeType).toBe('image/png')
    expect(downloaded.dataUri.startsWith('data:image/png;base64,')).toBe(true)
  })

  it('supports ./data-service, ./discover, ./watchlist, ./udc, and ./jargon', async () => {
    expect(DISCOVER_SERVICE).toBe('/discover.ais')
    expect(CAPABILITIES_SERVICE).toBe('/capabilities.ais')
    expect(SERVICE_VERSION_2).toBe('v2')
    expect(SERVICE_VERSION_3).toBe('v3')

    const nextHref = extractNextPageHref({
      fs_DATABROWSE_F4101: { links: [{ rel: 'next', href: '/next?token=abc&page=2' }] },
    })
    expect(nextHref).toBe('/next?token=abc&page=2')

    const seenQueries: Record<string, unknown>[] = []
    const client: OrchestrationClient = {
      invoke: async () => ({}),
      callAISService: async (service, payload) => {
        if (service === DATA_SERVICE_NEXT) {
          seenQueries.push(payload as Record<string, unknown>)
          return { rows: [2] }
        }
        if (service === WATCHLIST_SERVICE) {
          return {
            rowcount: { records: 12 },
            warningThreshold: 5,
            criticalThreshold: 10,
            name: 'Late Orders',
          }
        }
        if (service === NOTIFICATIONS_SERVICE) {
          return {
            notifications: [{ id: 'N1', subject: 'Alert', body: 'Check bin', unread: true }],
          }
        }
        if (service === WIDGET_DISCOVERY_SERVICE) {
          return { widgets: [{ id: 'W1', name: 'KPI Tile', type: 'METRIC' }] }
        }
        if (service === WIDGET_EXECUTE_SERVICE) {
          return { value: 99 }
        }
        if (service === DATA_SERVICE) {
          return {
            fs_DATABROWSE_F0005: {
              data: {
                gridData: {
                  rowset: [
                    { F0005_KY: ' ', F0005_DL01: 'Released' },
                    { F0005_KY: 'H', F0005_DL01: 'Hold' },
                  ],
                },
              },
            },
          }
        }
        if (service === JARGON_SERVICE) {
          return { requestedItems: [{ szDict: 'LITM', colTitle: '2nd Item\nNumber' }] }
        }
        return {}
      },
    }

    expect(await fetchDataServiceNextPage(client, nextHref ?? '')).toEqual({ rows: [2] })
    expect(seenQueries[0]).toEqual({ page: '2' })

    const wl = await fetchWatchlistCount(client, 'WL_1')
    expect(wl.status).toBe('critical')
    expect(wl.count).toBe(12)

    const polled = await pollWatchlistAlerts(client, [{ watchlistId: 'WL_1' }], {})
    expect(polled.alerts).toHaveLength(1)
    expect(polled.nextCounts['WL_1']).toBe(12)

    const notifs = await listJdeNotifications(client, { unreadOnly: true })
    expect(notifs[0]?.id).toBe('N1')

    const widgets = await discoverWidgets(client)
    expect(widgets[0]?.id).toBe('W1')
    expect(await executeWidget(client, 'W1')).toEqual({ value: 99 })

    const udcs = await fetchUdcOptions(client, '41', 'L')
    expect(udcs).toEqual([
      { code: ' ', description: 'Released' },
      { code: 'H', description: 'Hold' },
    ])

    const labels = await fetchJargonLabels(client, ['F4101.LITM', 'bad!'])
    expect(labels).toEqual({ LITM: '2nd Item Number' })

    expect(parseDiscoverResponse([{ name: 'B' }, { name: 'A' }]).map((o) => o.name)).toEqual([
      'A',
      'B',
    ])
    expect(parseCapabilitiesResponse({ aisVersion: '9.2', capabilities: ['v2', 'v2'] })).toEqual({
      aisVersion: '9.2',
      capabilities: ['v2'],
    })
  })

  it('supports ./dev-proxy env parsers and HTTP proxy client', async () => {
    expect(readSetting({ A: '  hi  ' }, 'A')).toBe('hi')
    expect(parseLink({ U: 'https://example.com/docs?x=1' }, 'U')).toBe(
      'https://example.com/docs?x=1',
    )
    expect(() => parseLink({ U: 'ftp://bad' }, 'U')).toThrow()
    expect(parseProxyPath({ VITE_AIS_PROXY_PATH: '/ais' })).toBe('/ais')
    expect(
      parseDevProxy({
        VITE_AIS_PROXY_PATH: '/ais',
        AIS_URL: 'https://ais.example.com',
        AIS_USERNAME: 'jde',
        AIS_PASSWORD: 'pw',
      }),
    ).toEqual({
      path: '/ais',
      target: 'https://ais.example.com',
      insecureTls: false,
      auth: 'jde:pw',
    })

    const client = createHttpOrchestrationClient('/ais', {
      baseOrigin: 'http://localhost:5173',
      fetch: async (url) => {
        if (url.endsWith('/ais/MISSING')) {
          return jsonReply({ message: 'Endpoint not defined: MISSING' }, 500)
        }
        if (url.endsWith('/ais/BOOM')) {
          return jsonReply('Internal Server Error', 500)
        }
        return jsonResponseProxy({ url })
      },
    })

    expect(await client.invoke('TEST', { x: 1 })).toEqual({
      url: 'http://localhost:5173/ais/TEST',
    })
    const missingErr = await client.invoke('MISSING', {}).catch((e: unknown) => e)
    expect(isOutcomeUnknownError(missingErr)).toBe(true)
    const boomErr = await client.invoke('BOOM', {}).catch((e: unknown) => e)
    expect(isOutcomeUnknownError(boomErr)).toBe(true)
  })

  it('sets AisSessionExpiredError.dispatch accurately and requires positive confirmation for media upload/note and UBE replies', () => {
    expect(new AisSessionExpiredError('HTTP 444', 444).dispatch).toBe('not-sent')
    expect(new AisSessionExpiredError('HTTP 401', 401).dispatch).toBe('not-sent')
    expect(new AisSessionExpiredError('HTTP 200', 200).dispatch).toBe('sent')
    expect(new AisSessionExpiredError('Unknown').dispatch).toBe('sent')

    expect(classifyMediaObjectUploadReply({}).outcome).toBe('uncertain')
    expect(classifyMediaObjectUploadReply({ fileUploaded: false }).outcome).toBe('rejected')
    expect(
      classifyMediaObjectUploadReply({ jde__status: 'SUCCESS', sequence: 3, fileUploaded: false })
        .outcome,
    ).toBe('uncertain')
    expect(classifyMediaObjectUploadReply({ fileUploaded: false, sequence: 3 }).outcome).toBe(
      'uncertain',
    )
    expect(classifyMediaObjectUploadReply({ fileUploaded: 'partial', sequence: 3 }).outcome).toBe(
      'uncertain',
    )
    expect(classifyMediaObjectUploadReply({ fileUploaded: true }).outcome).toBe('confirmed')
    expect(classifyMediaObjectUploadReply({ sequence: 3 }).outcome).toBe('confirmed')
    expect(classifyMediaObjectUploadReply({ sequence: 3, jde__status: 'ERROR' }).outcome).toBe(
      'uncertain',
    )

    expect(classifyMediaObjectTextReply({}).outcome).toBe('uncertain')
    expect(classifyMediaObjectTextReply({ addTextStatus: 'Success' }).outcome).toBe('confirmed')
    expect(classifyMediaObjectTextReply({ addTextStatus: 'Failure' }).outcome).toBe('rejected')
    expect(classifyMediaObjectTextReply({ addTextStatus: 'Failure', sequence: 1 }).outcome).toBe(
      'uncertain',
    )
    expect(classifyMediaObjectTextReply({ addTextStatus: 'Partial', sequence: 1 }).outcome).toBe(
      'uncertain',
    )
    expect(classifyMediaObjectTextReply({ jde__status: 'ERROR' }).outcome).toBe('rejected')

    expect(classifyUbeSubmitReply({}).outcome).toBe('uncertain')
    expect(classifyUbeSubmitReply({ jobNumber: '9001' }).outcome).toBe('confirmed')
    expect(classifyUbeSubmitReply({ jobNumber: 'unknown' }).outcome).toBe('uncertain')
    expect(classifyUbeSubmitReply({ jobNumber: 'unknown', jde__status: 'SUCCESS' }).outcome).toBe(
      'uncertain',
    )
    expect(classifyUbeSubmitReply({ jobNumber: '0' }).outcome).toBe('uncertain')
    expect(classifyUbeSubmitReply({ jobNumber: '0', jde__status: 'SUCCESS' }).outcome).toBe(
      'uncertain',
    )
    expect(classifyUbeSubmitReply({ jobNumber: '9001', jobNbr: '9002' }).outcome).toBe('uncertain')
    expect(classifyUbeSubmitReply({ jobNumber: '9001', jobStatus: 'E' }).outcome).toBe('uncertain')
    expect(classifyUbeSubmitReply({ jobNumber: '9001', jde__status: 'ERROR' }).outcome).toBe(
      'uncertain',
    )
    expect(classifyUbeSubmitReply({ jobNumber: '9001', submitted: false }).outcome).toBe(
      'uncertain',
    )
    expect(classifyUbeSubmitReply({ jobStatus: 'ERROR' }).outcome).toBe('rejected')
    expect(classifyUbeSubmitReply({ jobNumber: '9001', jobStatus: 'MYSTERY' }).outcome).toBe(
      'uncertain',
    )
    expect(classifyUbeSubmitReply({ jde__status: 'ERROR' }).outcome).toBe('rejected')
    expect(classifyUbeSubmitReply({ jobStatus: 'QUEUED', jde__status: 'ERROR' }).outcome).toBe(
      'uncertain',
    )
    expect(classifyUbeSubmitReply({ jobNumber: '9001' }).jobNumber).toBe('9001')
    expect(classifyUbeSubmitReply({ jobNumber: '0' }).jobNumber).toBeUndefined()
  })

  it('uses the UBE classifier-parsed job number acknowledgement in submitUbeReport', async () => {
    const submit = async (reply: unknown) => {
      const client: OrchestrationClient = {
        invoke: async () => ({}),
        callAISService: async () => reply,
      }
      return submitUbeReport(client, { reportName: 'r014021', reportVersion: 'xjde0001' })
    }

    const confirmed = await submit({ jobNumber: '9001' })
    expect(confirmed.outcome).toBe('confirmed')
    expect(confirmed.jobNumber).toBe('9001')

    const invalid = await submit({ jobNumber: '0' })
    expect(invalid.outcome).toBe('uncertain')
    expect(invalid.jobNumber).toBe('')

    const possibleWrite = await submit({ jobStatus: 'QUEUED', jde__status: 'ERROR' })
    expect(possibleWrite.outcome).toBe('uncertain')

    const conflicting = await submit({
      jobNumber: '9001',
      jobNbr: '9002',
      executionServer: 'ENT01',
    })
    expect(conflicting.outcome).toBe('uncertain')
    expect(conflicting.jobNumber).toBe('')
    expect(conflicting.executionServer).toBe('ENT01')

    const bareSuccess = await submit({ jde__status: 'SUCCESS' })
    expect(bareSuccess.outcome).toBe('uncertain')
  })

  it('GC-2.1: pollUbeJobStatus throws on HTTP 200 AIS error/expired envelopes instead of returning unknown', async () => {
    const errorClient: OrchestrationClient = {
      invoke: async () => ({}),
      callAISService: async () => ({
        jde__status: 'ERROR',
        message: 'F986110 security denied',
      }),
    }
    await expect(pollUbeJobStatus(errorClient, '9001')).rejects.toThrow(/F986110 security denied/i)

    const expiredClient: OrchestrationClient = {
      invoke: async () => ({}),
      callAISService: async () => ({
        message: 'Token has expired',
      }),
    }
    await expect(pollUbeJobStatus(expiredClient, '9001')).rejects.toThrow(/expired/i)

    const formErrClient: OrchestrationClient = {
      invoke: async () => ({}),
      callAISService: async () => ({
        fs_DATABROWSE_F986110: {
          title: 'Job Status',
          data: {},
          errors: [{ TITLE: 'Table Error', DESC: 'F986110 unavailable' }],
        },
      }),
    }
    await expect(pollUbeJobStatus(formErrClient, '9001')).rejects.toThrow(/F986110 unavailable/i)
  })
})

function jsonResponseProxy(body: unknown): FetchResponseLike {
  return jsonReply(body, 200)
}

describe('discover deduplication, sorting, metadata, and lookup', () => {
  it('preserves all distinct omwObjectName entries when display names collide (175 OMW IDs / 167 names)', () => {
    const rawOrchestrations: Array<Record<string, unknown>> = []
    for (let index = 1; index <= 159; index += 1) {
      rawOrchestrations.push({
        name: `Unique Orchestration ${index}`,
        omwObjectName: `ORC_260101${String(index).padStart(4, '0')}JDE`,
        inputs: [],
      })
    }
    for (let pair = 1; pair <= 8; pair += 1) {
      rawOrchestrations.push(
        {
          name: `Colliding Orchestration ${pair}`,
          omwObjectName: `ORC_260201${String(pair * 2).padStart(4, '0')}JDE`,
          description: 'Second OMW ID listed first',
          inputs: [],
        },
        {
          name: `Colliding Orchestration ${pair}`,
          omwObjectName: `ORC_260201${String(pair * 2 - 1).padStart(4, '0')}JDE`,
          description: 'First OMW ID listed second',
          inputs: [],
        },
      )
    }

    const forward = parseDiscoverResponse({ orchestrations: rawOrchestrations })
    const reversed = parseDiscoverResponse({ orchestrations: [...rawOrchestrations].reverse() })

    expect(forward).toHaveLength(175)
    expect(new Set(forward.map((item) => item.name)).size).toBe(167)
    expect(new Set(forward.map((item) => item.omwObjectName)).size).toBe(175)
    expect(reversed).toEqual(forward)

    const pairOne = forward.filter((item) => item.name === 'Colliding Orchestration 1')
    expect(pairOne.map((item) => item.omwObjectName)).toEqual([
      'ORC_2602010001JDE',
      'ORC_2602010002JDE',
    ])
  })

  it('deduplicates identical omwObjectName entries and falls back to name when omwObjectName is absent', () => {
    const parsed = parseDiscoverResponse({
      orchestrations: [
        { name: 'Shared Name', omwObjectName: 'ORC_10', description: 'First ORC_10' },
        { name: 'Renamed Alias', omwObjectName: 'ORC_10', description: 'Duplicate ORC_10' },
        { name: 'Shared Name', omwObjectName: 'ORC_2', description: 'Distinct ORC_2' },
        { name: 'Shared Name', description: 'No OMW first' },
        { name: 'Shared Name', description: 'No OMW duplicate' },
      ],
    })

    expect(parsed).toEqual([
      {
        name: 'Shared Name',
        description: 'No OMW first',
        inputFormat: undefined,
        inputs: [],
      },
      {
        name: 'Shared Name',
        omwObjectName: 'ORC_2',
        description: 'Distinct ORC_2',
        inputFormat: undefined,
        inputs: [],
      },
      {
        name: 'Shared Name',
        omwObjectName: 'ORC_10',
        description: 'First ORC_10',
        inputFormat: undefined,
        inputs: [],
      },
    ])
  })

  it('preserves live 9.2.26.2 discovery flags, nested array inputs, and rich output fields', () => {
    const parsed = parseDiscoverResponse({
      orchestrations: [
        {
          name: 'Automated Package Build',
          omwObjectName: 'ORC_2104140001JDE',
          udoGroup: 'Shared',
          description: 'Automate the Package Build Process',
          inputFormat: 'Generic',
          version: 'v3',
          containsContinueOnError: true,
          exposeOrchInDiscovery: true,
          exposeInputsInDiscovery: true,
          inputs: [
            {
              name: 'Object_List',
              type: 'Array',
              required: false,
              array: [{ name: 'Object_Name', type: 'String', required: false }],
            },
          ],
          outputs: [
            {
              name: 'SM Instance Health Check',
              type: 'localOrchestration',
              title: 'ORC_2104140002JDE',
              iterateOver: 'Instance_list',
              stepName: 'SM Instance Health Check',
              required: false,
            },
          ],
          fileInputs: false,
          fileInputsRequired: false,
          fileOutputs: false,
        },
      ],
    })

    expect(parsed).toEqual([
      {
        name: 'Automated Package Build',
        omwObjectName: 'ORC_2104140001JDE',
        udoGroup: 'Shared',
        description: 'Automate the Package Build Process',
        inputFormat: 'Generic',
        version: 'v3',
        containsContinueOnError: true,
        exposeOrchInDiscovery: true,
        exposeInputsInDiscovery: true,
        inputs: [
          {
            name: 'Object_List',
            type: 'Array',
            required: false,
            array: [{ name: 'Object_Name', type: 'String', required: false }],
          },
        ],
        outputs: [
          {
            name: 'SM Instance Health Check',
            type: 'localOrchestration',
            title: 'ORC_2104140002JDE',
            iterateOver: 'Instance_list',
            stepName: 'SM Instance Health Check',
            required: false,
          },
        ],
        fileInputs: false,
        fileInputsRequired: false,
        fileOutputs: false,
      },
    ])
  })

  it('resolves orchestrations strictly by omwObjectName without silent fallback and surfaces name ambiguity', () => {
    const catalog = parseDiscoverResponse({
      orchestrations: [
        { name: 'Transfer Order', omwObjectName: 'ORC_TRANSFER_A', description: 'Plant A' },
        { name: 'Transfer Order', omwObjectName: 'ORC_TRANSFER_B', description: 'Plant B' },
        { name: 'Unique Receipt', omwObjectName: 'ORC_RECEIPT_1', description: 'Receipt' },
      ],
    })

    expect(resolveDiscoveredOrchestrationFromIndex).toBe(resolveDiscoveredOrchestration)

    const byOmw: DiscoveredOrchestrationLookupResult = resolveDiscoveredOrchestration(catalog, {
      omwObjectName: 'ORC_TRANSFER_B',
      name: 'Transfer Order',
    })
    expect(byOmw).toEqual({
      status: 'found',
      orchestration: expect.objectContaining({
        name: 'Transfer Order',
        omwObjectName: 'ORC_TRANSFER_B',
      }),
    })

    const missingOmw = resolveDiscoveredOrchestration(catalog, {
      omwObjectName: 'ORC_DOES_NOT_EXIST',
      name: 'Unique Receipt',
    })
    expect(missingOmw).toEqual({ status: 'not_found' })

    const byUniqueName = resolveDiscoveredOrchestration(catalog, {
      omwObjectName: '   ',
      name: 'Unique Receipt',
    })
    expect(byUniqueName).toEqual({
      status: 'found',
      orchestration: expect.objectContaining({
        name: 'Unique Receipt',
        omwObjectName: 'ORC_RECEIPT_1',
      }),
    })

    const collidingName = resolveDiscoveredOrchestration(catalog, { name: 'Transfer Order' })
    expect(collidingName.status).toBe('ambiguous')
    if (collidingName.status === 'ambiguous') {
      expect(collidingName.matches.map((item) => item.omwObjectName)).toEqual([
        'ORC_TRANSFER_A',
        'ORC_TRANSFER_B',
      ])
    }

    const duplicateOmwList: readonly DiscoveredOrchestration[] = [
      { name: 'A', omwObjectName: 'ORC_DUP', description: '', inputFormat: undefined, inputs: [] },
      { name: 'B', omwObjectName: 'ORC_DUP', description: '', inputFormat: undefined, inputs: [] },
    ]
    const duplicateOmw = resolveDiscoveredOrchestration(duplicateOmwList, {
      omwObjectName: 'ORC_DUP',
    })
    expect(duplicateOmw.status).toBe('ambiguous')
    if (duplicateOmw.status === 'ambiguous') {
      expect(duplicateOmw.matches).toHaveLength(2)
    }

    expect(resolveDiscoveredOrchestration(catalog, { name: 'Missing' })).toEqual({
      status: 'not_found',
    })
    expect(resolveDiscoveredOrchestration(catalog, {})).toEqual({ status: 'not_found' })
  })
})
