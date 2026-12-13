import {
  DATA_SERVICE,
  DATA_SERVICE_NEXT,
  JARGON_SERVICE,
  SERVICE_VERSION_2,
  WATCHLIST_SERVICE,
  WIDGET_DISCOVERY_SERVICE,
  WIDGET_EXECUTE_SERVICE,
} from './discover.ts'
import type { OrchestrationClient } from './orchestration.ts'

// Typed, zero-orchestration AIS servlet helpers built on top of `OrchestrationClient.callAISService`.
// Every helper uses official AIS v2 servlet paths (`/dataservice.ais`, `/dataservice/next.ais`,
// `/jargon.ais`, `/watchlist.ais`, `/widget/discover.ais`, `/widget.ais`, Media Object servlets)
// verified against live Tools 9.2.26.2 (`docs/JDE_HOST_SURFACE.md`).

export const MEDIA_OBJECT_LIST_SERVICE = '/file/list.ais'
export const MEDIA_OBJECT_TEXT_SERVICE = '/file/gettext.ais'
export const MEDIA_OBJECT_ADDTEXT_SERVICE = '/file/addtext.ais'

export interface UdcOption {
  readonly code: string
  readonly description: string
  readonly description2?: string | undefined
}

export interface WatchlistResult {
  readonly watchlistId: string
  readonly count: number
  readonly status: 'normal' | 'warning' | 'critical'
  readonly warningThreshold?: number | undefined
  readonly criticalThreshold?: number | undefined
  readonly label?: string | undefined
}

export interface DiscoveredWidget {
  readonly id: string
  readonly name: string
  readonly description?: string | undefined
  readonly type?: string | undefined
}

export interface MediaObjectItem {
  readonly sequence: number
  readonly name: string
  readonly type: string
  readonly text?: string | undefined
  readonly link?: string | undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readStr(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim()
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  if (isRecord(value)) {
    return readStr(value.value ?? value.internalValue)
  }
  return ''
}

function readNum(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

function requireService(client: OrchestrationClient, label: string) {
  if (client.callAISService === undefined) {
    throw new Error(`AIS ${label} is not exposed in this environment.`)
  }
  return client.callAISService.bind(client)
}

function extractBrowseRowset(reply: unknown, formPrefix: string): Record<string, unknown>[] {
  if (!isRecord(reply)) {
    return []
  }
  const direct = reply[formPrefix]
  const node = isRecord(direct) ? direct : findFirstFormNode(reply, formPrefix)
  if (!isRecord(node) || !isRecord(node.data) || !isRecord(node.data.gridData)) {
    return []
  }
  const rows = node.data.gridData.rowset
  return Array.isArray(rows) ? rows.filter(isRecord) : []
}

function findFirstFormNode(
  record: Record<string, unknown>,
  formPrefix: string,
): Record<string, unknown> | undefined {
  for (const [key, val] of Object.entries(record)) {
    if (key.startsWith(formPrefix) && isRecord(val)) {
      return val
    }
    if (isRecord(val) && isRecord(val[formPrefix])) {
      return val[formPrefix] as Record<string, unknown>
    }
  }
  return undefined
}

function makeUdcOption(code: string, description: string, description2: string): UdcOption {
  return description2 === '' ? { code, description } : { code, description, description2 }
}

function parseUdcRow(row: Record<string, unknown>): UdcOption | undefined {
  const rawKey = row.F0005_KY ?? row.KY ?? row.code
  const trimmedCode = readStr(rawKey)
  const description = readStr(row.F0005_DL01 ?? row.DL01 ?? row.description)
  const description2 = readStr(row.F0005_DL02 ?? row.DL02)
  if (trimmedCode !== '') {
    return makeUdcOption(trimmedCode, description || trimmedCode, description2)
  }
  // Preserve legitimate JDE blank UDC entries (e.g. 41/L blank = Released) when a description exists.
  if (typeof rawKey === 'string' && rawKey.length > 0 && description !== '') {
    return makeUdcOption(' ', description, description2)
  }
  return undefined
}

/** Fetches live JD Edwards UDC (`F0005`) code/description pairs via AIS v2 Data Service. */
export async function fetchUdcOptions(
  client: OrchestrationClient,
  systemCode: string,
  userDefinedCode: string,
  maxPageSize = 200,
): Promise<UdcOption[]> {
  const callService = requireService(client, 'Data Service (/dataservice.ais)')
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
  const rows = extractBrowseRowset(reply, 'fs_DATABROWSE_F0005')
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

function readJargonLabel(item: Record<string, unknown>): string {
  const raw = readStr(
    item.colTitle ?? item.rowDescription ?? item.description ?? item.title ?? item.label,
  )
  // Live EnterpriseOne Data Dictionary grid headers separate stacked lines with '\n'.
  return raw.replaceAll(/\s+/g, ' ').trim()
}

function readJargonValue(val: unknown): string {
  if (typeof val === 'string') {
    return val.trim()
  }
  return isRecord(val) ? readJargonLabel(val) : ''
}

function collectJargonArray(items: readonly unknown[], labels: Record<string, string>): void {
  for (const item of items) {
    if (!isRecord(item)) {
      continue
    }
    const key = readStr(item.szDict ?? item.alias ?? item.dataItem ?? item.name)
    const label = readJargonLabel(item)
    if (key !== '' && label !== '') {
      labels[key.toUpperCase()] = label
    }
  }
}

function collectJargonEntries(source: unknown, labels: Record<string, string>): void {
  if (Array.isArray(source)) {
    collectJargonArray(source, labels)
    return
  }
  if (!isRecord(source)) {
    return
  }
  for (const [key, val] of Object.entries(source)) {
    const label = readJargonValue(val)
    if (label !== '') {
      labels[key.toUpperCase()] = label
    }
  }
}

/** Resolves human-readable JD Edwards Data Dictionary labels via `/jargon.ais`. */
export async function fetchJargonLabels(
  client: OrchestrationClient,
  aliases: readonly string[],
  systemCode = '',
): Promise<Record<string, string>> {
  const cleanAliases = [
    ...new Set(
      aliases
        .map((raw) => {
          const upper = raw.trim().toUpperCase()
          const dot = upper.lastIndexOf('.')
          const under = upper.lastIndexOf('_')
          const cut = Math.max(dot, under)
          return cut >= 0 ? upper.slice(cut + 1) : upper
        })
        .filter((alias) => /^[A-Z0-9]{2,12}$/.test(alias)),
    ),
  ]
  if (cleanAliases.length === 0) {
    return {}
  }
  const callService = requireService(client, 'Jargon Service (/jargonservice.ais)')
  const payload = {
    requestedDataItems: cleanAliases.map((szDict) => ({
      szDict,
      ...(systemCode.trim() === '' ? {} : { systemCode: systemCode.trim().toUpperCase() }),
    })),
  }
  const reply = await callService(JARGON_SERVICE, payload, { version: SERVICE_VERSION_2 })
  const labels: Record<string, string> = {}
  if (isRecord(reply)) {
    collectJargonEntries(reply.requestedItems ?? reply.items ?? reply.labels ?? reply, labels)
  }
  return labels
}

function findNextLinkInArray(links: unknown): string | undefined {
  if (!Array.isArray(links)) {
    return undefined
  }
  for (const item of links) {
    if (!isRecord(item)) {
      continue
    }
    const rel = readStr(item.rel).toLowerCase()
    const href = readStr(item.href)
    if (href !== '' && (rel === 'next' || rel === '')) {
      return href
    }
  }
  return undefined
}

/** Extracts an AIS Data Service / App Stack `next` pagination cursor link from a reply. */
export function extractNextPageHref(reply: unknown): string | undefined {
  if (!isRecord(reply)) {
    return undefined
  }
  const topLink = findNextLinkInArray(reply.links)
  if (topLink !== undefined) {
    return topLink
  }
  for (const val of Object.values(reply)) {
    if (!isRecord(val)) {
      continue
    }
    const nested = findNextLinkInArray(val.links)
    if (nested !== undefined) {
      return nested
    }
    if (isRecord(val.data)) {
      const dataLink = findNextLinkInArray(val.data.links)
      if (dataLink !== undefined) {
        return dataLink
      }
    }
  }
  return undefined
}

/** Fetches the next page of an AIS v2 Data Service cursor via `/dataservice/next.ais`. */
export async function fetchDataServiceNextPage(
  client: OrchestrationClient,
  nextHref: string,
): Promise<unknown> {
  const callService = requireService(client, 'Data Service Next (/dataservice/next.ais)')
  const queryStart = nextHref.indexOf('?')
  const queryText = queryStart >= 0 ? nextHref.slice(queryStart + 1) : nextHref
  const params = new URLSearchParams(queryText)
  const inputs: Record<string, string> = {}
  for (const [key, value] of params.entries()) {
    inputs[key] = value
  }
  return callService(DATA_SERVICE_NEXT, inputs, {
    version: SERVICE_VERSION_2,
    method: 'GET',
  })
}

function classifyWatchlistStatus(
  count: number,
  warningThreshold: number | undefined,
  criticalThreshold: number | undefined,
): WatchlistResult['status'] {
  if (criticalThreshold !== undefined && count >= criticalThreshold) {
    return 'critical'
  }
  if (warningThreshold !== undefined && count >= warningThreshold) {
    return 'warning'
  }
  return 'normal'
}

function readWatchlistRecordCount(record: Record<string, unknown>): number {
  const rowcount = isRecord(record.rowcount) ? record.rowcount : undefined
  return readNum(rowcount?.records ?? record.records ?? record.count ?? record.watchlistCount) ?? 0
}

/** Evaluates a JD Edwards Watchlist count and warning/critical threshold via `/watchlist.ais`. */
export async function fetchWatchlistCount(
  client: OrchestrationClient,
  watchlistId: string,
): Promise<WatchlistResult> {
  const callService = requireService(client, 'Watchlist Service (/watchlist.ais)')
  const cleanId = watchlistId.trim()
  const reply = await callService(
    WATCHLIST_SERVICE,
    { watchlistObjectName: cleanId },
    { version: SERVICE_VERSION_2 },
  )
  const record = isRecord(reply) ? reply : {}
  const count = readWatchlistRecordCount(record)
  const warningThreshold = readNum(record.warningThreshold)
  const criticalThreshold = readNum(record.criticalThreshold)
  const label = readStr(record.name ?? record.label)
  return {
    watchlistId: cleanId,
    count,
    status: classifyWatchlistStatus(count, warningThreshold, criticalThreshold),
    ...(warningThreshold === undefined ? {} : { warningThreshold }),
    ...(criticalThreshold === undefined ? {} : { criticalThreshold }),
    ...(label === '' ? {} : { label }),
  }
}

function extractNamedArray(reply: unknown, keys: readonly string[]): unknown[] {
  if (Array.isArray(reply)) {
    return reply
  }
  if (!isRecord(reply)) {
    return []
  }
  for (const key of keys) {
    const candidate = reply[key]
    if (Array.isArray(candidate)) {
      return candidate
    }
  }
  return []
}

function firstStr(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const val = readStr(record[key])
    if (val !== '') {
      return val
    }
  }
  return ''
}

function parseWidgetEntry(entry: unknown): DiscoveredWidget | undefined {
  if (!isRecord(entry)) {
    return undefined
  }
  const id = firstStr(entry, ['id', 'widgetId', 'omwObjectName', 'name'])
  if (id === '') {
    return undefined
  }
  const name = firstStr(entry, ['name', 'title']) || id
  const description = readStr(entry.description)
  const type = firstStr(entry, ['type', 'widgetType'])
  return {
    id,
    name,
    ...(description === '' ? {} : { description }),
    ...(type === '' ? {} : { type }),
  }
}

/** Discovers published EnterpriseOne Widgets via `/widget/discover.ais`. */
export async function discoverWidgets(client: OrchestrationClient): Promise<DiscoveredWidget[]> {
  const callService = requireService(client, 'Widget Discovery (/widget/discover.ais)')
  const reply = await callService(WIDGET_DISCOVERY_SERVICE, {}, { version: SERVICE_VERSION_2 })
  const widgets: DiscoveredWidget[] = []
  for (const entry of extractNamedArray(reply, ['widgets'])) {
    const parsed = parseWidgetEntry(entry)
    if (parsed !== undefined) {
      widgets.push(parsed)
    }
  }
  return widgets
}

/** Executes a native EnterpriseOne Widget via `/widget.ais` (mirroring `AISProxy.executeWidget`). */
export async function executeWidget(
  client: OrchestrationClient,
  widgetId: string,
  inputs: Readonly<Record<string, unknown>> = {},
): Promise<unknown> {
  const callService = requireService(client, 'Widget Service (/widget.ais)')
  const cleanId = widgetId.trim()
  const timeZone =
    typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC'
  return callService(
    WIDGET_EXECUTE_SERVICE,
    { ...inputs, jde__TimeZoneForOutput: timeZone },
    { version: SERVICE_VERSION_2, path: [cleanId] },
  )
}

function buildMediaObjectPayload(moStructure: string, moKey: readonly string[]) {
  return {
    moStructure: moStructure.trim().toUpperCase(),
    moKey: moKey.map((part) => part.trim()),
  }
}

/** Lists native JD Edwards Media Object (`F00165`) attachments for a record key. */
export async function listMediaObjects(
  client: OrchestrationClient,
  moStructure: string,
  moKey: readonly string[],
): Promise<MediaObjectItem[]> {
  const callService = requireService(client, 'Media Object List')
  const reply = await callService(
    MEDIA_OBJECT_LIST_SERVICE,
    buildMediaObjectPayload(moStructure, moKey),
    { version: SERVICE_VERSION_2 },
  )
  const rawList = extractNamedArray(reply, ['mediaObjects', 'attachments'])
  return rawList.filter(isRecord).map((item, idx) => ({
    sequence: readNum(item.sequence) ?? idx + 1,
    name: readStr(item.itemName ?? item.name ?? item.file) || `Attachment ${idx + 1}`,
    type: readStr(item.moType ?? item.type) || 'FILE',
    ...(readStr(item.text) === '' ? {} : { text: readStr(item.text) }),
    ...(readStr(item.link ?? item.url) === '' ? {} : { link: readStr(item.link ?? item.url) }),
  }))
}

/** Reads plain-text Media Object notes (`F00165`) directly via AIS Media Object GetText. */
export async function getMediaObjectText(
  client: OrchestrationClient,
  moStructure: string,
  moKey: readonly string[],
): Promise<string> {
  const callService = requireService(client, 'Media Object Text')
  const reply = await callService(
    MEDIA_OBJECT_TEXT_SERVICE,
    buildMediaObjectPayload(moStructure, moKey),
    { version: SERVICE_VERSION_2 },
  )
  if (!isRecord(reply)) {
    return ''
  }
  return readStr(reply.text ?? reply.moText)
}

/** Adds a new plain-text Media Object note (`F00165`) directly via AIS Media Object AddText. */
export async function addMediaObjectText(
  client: OrchestrationClient,
  moStructure: string,
  moKey: readonly string[],
  inputText: string,
): Promise<unknown> {
  const callService = requireService(client, 'Media Object Add Text')
  return callService(
    MEDIA_OBJECT_ADDTEXT_SERVICE,
    { ...buildMediaObjectPayload(moStructure, moKey), inputText },
    { version: SERVICE_VERSION_2 },
  )
}
