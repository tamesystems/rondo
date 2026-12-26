import { DATA_SERVICE } from './data-service.ts'
import {
  SERVICE_VERSION_2,
  type AisCapabilities,
  type DiscoveredInput,
  type DiscoveredInputFormat,
  type DiscoveredOrchestration,
  type DiscoveredOutput,
} from './discover.ts'
import {
  requireAisService,
  type AISBinaryUploadPart,
  type AISServiceOptions,
  type OrchestrationClient,
  type OrchestrationFileOptions,
  type OrchestrationPayload,
} from './orchestration.ts'
import { isPlainRecord, readDisplayString } from './runtime.ts'
import type { BinaryFileLike } from './transport-types.ts'
import type { InputsPayload, NameValue } from '@tamesystems/jde-wire'

/**
 * Normalized JD Edwards User Defined Code (`F0005`) entry.
 *
 * @public
 */
export interface UdcOption {
  readonly code: string
  readonly description: string
  readonly description2?: string | undefined
}

function findFirstFormNode(record: unknown, formKey: string): Record<string, unknown> | undefined {
  if (!isPlainRecord(record)) {
    return undefined
  }
  if (isPlainRecord(record[formKey])) {
    return record[formKey]
  }
  for (const val of Object.values(record)) {
    if (isPlainRecord(val) && isPlainRecord(val[formKey])) {
      return val[formKey]
    }
  }
  return undefined
}

function isBrowseTruncated(
  reply: unknown,
  node: Record<string, unknown> | undefined,
  grid: Record<string, unknown>,
  rowCount: number,
): boolean {
  const summary = isPlainRecord(grid['summary']) ? grid['summary'] : undefined
  const reported = summary?.['records']
  const hasMoreFlag =
    (isPlainRecord(reply) && reply['moreRecords'] === true) ||
    node?.['moreRecords'] === true ||
    grid['moreRecords'] === true ||
    summary?.['moreRecords'] === true
  return (
    hasMoreFlag ||
    (typeof reported === 'number' && Number.isFinite(reported) && reported > rowCount)
  )
}

function extractBrowsePageMeta(
  reply: unknown,
  formKey: string,
): { readonly rows: Record<string, unknown>[]; readonly truncated: boolean } {
  const node = findFirstFormNode(reply, formKey)
  const data = node?.['data']
  const grid = isPlainRecord(data) ? data['gridData'] : undefined
  const rows = isPlainRecord(grid) ? grid['rowset'] : undefined
  if (!isPlainRecord(grid) || !Array.isArray(rows)) {
    throw new Error('JD Edwards did not return a valid list of dropdown options.')
  }
  return {
    rows: rows.filter(isPlainRecord),
    truncated: isBrowseTruncated(reply, node, grid, rows.length),
  }
}

function makeUdcOption(code: string, description: string, description2: string): UdcOption {
  return description2 === '' ? { code, description } : { code, description, description2 }
}

function rawUdcCode(row: Record<string, unknown>): unknown {
  const cell = row['F0005_KY'] ?? row['KY'] ?? row['code']
  return isPlainRecord(cell) ? (cell['value'] ?? cell['internalValue']) : cell
}

function parseUdcRow(row: Record<string, unknown>): UdcOption | undefined {
  const rawKey = rawUdcCode(row)
  const trimmedCode = readDisplayString(rawKey)
  const description = readDisplayString(row['F0005_DL01'] ?? row['DL01'] ?? row['description'])
  const description2 = readDisplayString(row['F0005_DL02'] ?? row['DL02'])
  if (trimmedCode !== '') {
    return makeUdcOption(trimmedCode, description || trimmedCode, description2)
  }
  // Preserve legitimate JDE blank UDC entries (for example 41/L blank = Released) when a description exists.
  if (typeof rawKey === 'string' && rawKey.length > 0 && description !== '') {
    return makeUdcOption(' ', description, description2)
  }
  return undefined
}

/**
 * Fetches live JD Edwards UDC (`F0005`) code/description pairs via AIS v2 Data Service.
 *
 * @public
 */
export async function fetchUdcOptions(
  client: OrchestrationClient,
  systemCode: string,
  userDefinedCode: string,
  maxPageSize = 500,
): Promise<UdcOption[]> {
  const callService = requireAisService(client, 'Data Service (/dataservice.ais)')
  const sy = systemCode.trim().toUpperCase()
  const rt = userDefinedCode.trim().toUpperCase()
  if (sy === '' || rt === '') {
    return []
  }
  const payload = {
    targetName: 'F0005',
    targetType: 'table',
    dataServiceType: 'BROWSE',
    outputType: 'GRID_DATA',
    findOnEntry: 'TRUE',
    maxPageSize: String(maxPageSize),
    returnControlIDs: 'F0005.KY|F0005.DL01|F0005.DL02',
    query: {
      matchType: 'MATCH_ALL',
      condition: [
        {
          controlId: 'F0005.SY',
          operator: 'EQUAL',
          value: [{ content: sy, specialValueId: 'LITERAL' }],
        },
        {
          controlId: 'F0005.RT',
          operator: 'EQUAL',
          value: [{ content: rt, specialValueId: 'LITERAL' }],
        },
      ],
      orderBy: [{ column: 'F0005.KY', direction: 'ASC' }],
    },
  }
  const reply = await callService(DATA_SERVICE, payload, { version: SERVICE_VERSION_2 })
  const { rows, truncated } = extractBrowsePageMeta(reply, 'fs_DATABROWSE_F0005')
  if (truncated) {
    throw new Error(
      `UDC table ${sy}/${rt} exceeded ${maxPageSize} entries and was truncated by JD Edwards.`,
    )
  }
  const seen = new Set<string>()
  const out: UdcOption[] = []
  for (const row of rows) {
    const parsed = parseUdcRow(row)
    if (parsed !== undefined && !seen.has(parsed.code)) {
      seen.add(parsed.code)
      out.push(parsed)
    }
  }
  return out
}

export type {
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
