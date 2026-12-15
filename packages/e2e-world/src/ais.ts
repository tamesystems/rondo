import { readFileSync } from 'node:fs'

import type { WorldState } from './state.ts'
import type { RouteReply, WorldCommitDetails } from './types.ts'
import { WorldRequestError } from './types.ts'

export interface AisRequestContext {
  readonly method: string
  readonly pathname: string
  readonly parsedBody: unknown
  readonly state: WorldState
  readonly recordCommit: (details: WorldCommitDetails) => void
}

const FIXTURE_STOCK_LOOKUP = new URL(
  '../../../fixtures/jde/stacks-f41021-databrowse-success.json',
  import.meta.url,
)
const DATASERVICE_FIXTURES = {
  F0005: {
    fixture: new URL(
      '../../../fixtures/jde/stacks--ais-databrowse-f0005-live--ordinary--success.json',
      import.meta.url,
    ),
    provenanceId: 'ais.dataservice.f0005' as const,
  },
  F4108: {
    fixture: new URL(
      '../../../fixtures/jde/stacks--ais-databrowse-f4108-live--ordinary--success.json',
      import.meta.url,
    ),
    provenanceId: 'ais.dataservice.f4108' as const,
  },
} as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function jsonReply(
  status: number,
  payload: unknown,
  provenanceId: RouteReply['provenanceId'],
): RouteReply {
  return {
    status,
    contentType: 'application/json',
    body: JSON.stringify(payload),
    provenanceId,
  }
}

function mutationAckPayload(): Record<string, unknown> {
  return { jde__status: 'SUCCESS' }
}

function asObjectBody(body: unknown): Record<string, unknown> {
  if (!isRecord(body)) {
    throw new WorldRequestError('AIS request body must be a JSON object.')
  }
  return body
}

function readTextValue(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return ''
}

function readMediaObjectTarget(body: unknown): {
  readonly structure: string
  readonly key: readonly string[]
} {
  const record = asObjectBody(body)
  const structure = readTextValue(record, 'moStructure').trim().toUpperCase()
  const rawKey = record['moKey']
  if (structure === '' || !Array.isArray(rawKey)) {
    throw new WorldRequestError('Media Object request requires moStructure and moKey[].')
  }
  const key = rawKey.map((part) => String(part).trim())
  if (key.length === 0) {
    throw new WorldRequestError('Media Object request requires a non-empty moKey[].')
  }
  return { structure, key }
}

function inputValueToString(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  if (value === undefined || value === null) {
    return ''
  }
  return JSON.stringify(value)
}

function extractInputs(body: unknown): Readonly<Record<string, string>> {
  const record = asObjectBody(body)
  const rawInputs = record['inputs']
  if (!Array.isArray(rawInputs)) {
    throw new WorldRequestError('Orchestration request requires an inputs[] tuple list.')
  }
  const out: Record<string, string> = {}
  for (const item of rawInputs) {
    if (!isRecord(item) || typeof item['name'] !== 'string') {
      throw new WorldRequestError('Orchestration input tuples require string name and value.')
    }
    out[item['name']] = inputValueToString(item['value'])
  }
  return out
}

function browseRowsReply(
  form: string,
  rowset: readonly Record<string, unknown>[],
  provenanceId: RouteReply['provenanceId'],
): RouteReply {
  return jsonReply(
    200,
    {
      ServiceRequest1: {
        [form]: {
          data: {
            gridData: {
              rowset,
            },
          },
        },
      },
    },
    provenanceId,
  )
}

function handleUserRoles(body: unknown): RouteReply {
  const inputs = extractInputs(body)
  const user = inputs['USER'] ?? ''
  if (user.trim() === '') {
    throw new WorldRequestError('E1STACKS_ORCH_USERROLES requires a non-empty USER input.')
  }
  return browseRowsReply(
    'fs_DATABROWSE_V95921',
    [{ F95921_FRROLE: '*ALL' }],
    'catalog.orch.userroles',
  )
}

function handleStackList(context: AisRequestContext): RouteReply {
  const inputs = extractInputs(context.parsedBody)
  const role = inputs['ROLE'] ?? ''
  if (role.trim() === '') {
    throw new WorldRequestError('E1STACKS_ORCH_STACKLIST requires a non-empty ROLE input.')
  }
  const rows = context.state.publishedCatalogRowsForRole(role).map((row) => ({
    F55STACKS_KY: row.stackId,
    F55STACKS_ROLE: row.role,
    F55STACKS_DL01: row.title,
    F55STACKS_DESC: row.subtitle,
    F55STACKS_CAT: row.category,
    F55STACKS_OBNM: row.mediaObjectKey,
    F55STACKS_MODE: row.mode,
    F55STACKS_STAT: row.status,
    F55STACKS_VER: row.version,
  }))
  return browseRowsReply('fs_DATABROWSE_F55STACKS', rows, 'catalog.orch.stacklist')
}

function handleGetSpec(context: AisRequestContext): RouteReply {
  const inputs = extractInputs(context.parsedBody)
  const name = (inputs['NAME'] ?? '').trim()
  if (name === '') {
    throw new WorldRequestError('E1STACKS_ORCH_GETSPEC requires a non-empty NAME input.')
  }
  const text = context.state.readMediaObjectText('GT55STACKS', [name]) ?? ''
  return jsonReply(200, { text }, 'catalog.orch.getspec')
}

function trimmedInput(inputs: Readonly<Record<string, string>>, key: string): string {
  return (inputs[key] ?? '').trim()
}

function requiredInput(inputs: Readonly<Record<string, string>>, key: string): string {
  const value = trimmedInput(inputs, key)
  if (value === '') {
    throw new WorldRequestError(`E1STACKS_ORCH_PUBLISH requires a non-empty ${key} input.`)
  }
  return value
}

function parsePublishMode(raw: string): 'QUERY' | 'MUTATION' {
  return raw.trim().toUpperCase() === 'MUTATION' ? 'MUTATION' : 'QUERY'
}

function parsePublishStatus(raw: string): 'DRAFT' | 'PUBLISHED' {
  return raw.trim().toUpperCase() === 'DRAFT' ? 'DRAFT' : 'PUBLISHED'
}

function handlePublish(context: AisRequestContext): RouteReply {
  const inputs = extractInputs(context.parsedBody)
  const stackId = requiredInput(inputs, 'STACK_ID')
  const title = requiredInput(inputs, 'STACK_TITLE')
  const version = requiredInput(inputs, 'VERSION')
  const specJson = inputs['SPEC_JSON'] ?? ''
  if (specJson.trim() === '') {
    throw new WorldRequestError('E1STACKS_ORCH_PUBLISH requires a non-empty SPEC_JSON input.')
  }
  const mediaObjectKey = `${stackId}_v${version}`
  const bytes = new TextEncoder().encode(specJson)
  context.state.writeMediaObjectBytes('GT55STACKS', [mediaObjectKey], bytes, 'GT55STACKS')
  context.state.writeMediaObjectBytes('GT55STACKS', [stackId], bytes, 'GT55STACKS')
  context.state.writeCatalogRow({
    stackId,
    role: trimmedInput(inputs, 'ROLE') || '*ALL',
    title,
    subtitle: inputs['STACK_DESC'] ?? '',
    category: trimmedInput(inputs, 'CATEGORY') || 'General',
    mediaObjectKey,
    mode: parsePublishMode(inputs['MODE'] ?? ''),
    status: parsePublishStatus(inputs['STATUS'] ?? ''),
    version,
    notes: inputs['NOTES'] ?? '',
  })
  context.recordCommit({
    resource: 'catalog-publish',
    summary: `stored ${bytes.byteLength} bytes for ${stackId} v${version} (${mediaObjectKey})`,
    stackId,
    version,
    mediaObjectKey,
    activeKey: stackId,
    bytes: bytes.byteLength,
  })
  return jsonReply(200, mutationAckPayload(), 'catalog.orch.publish')
}

function readRecordedStockLookupResponse(): unknown {
  const raw = JSON.parse(readFileSync(FIXTURE_STOCK_LOOKUP, 'utf8')) as unknown
  if (!isRecord(raw) || !isRecord(raw['response'])) {
    throw new WorldRequestError('Recorded F41021 fixture is missing its response object.')
  }
  return raw['response']
}

function handleStockLookup(): RouteReply {
  return jsonReply(200, readRecordedStockLookupResponse(), 'demo.query.stock-lookup')
}

function readRecordedFixtureResponse(fixture: URL): unknown {
  const raw = JSON.parse(readFileSync(fixture, 'utf8')) as unknown
  if (!isRecord(raw) || !isRecord(raw['response'])) {
    throw new WorldRequestError(
      `Recorded fixture ${fixture.pathname} is missing its response object.`,
    )
  }
  return raw['response']
}

function handleDataService(context: AisRequestContext): RouteReply {
  const body = asObjectBody(context.parsedBody)
  const target = readTextValue(body, 'targetName').trim().toUpperCase()
  if (target === 'F0005') {
    const entry = DATASERVICE_FIXTURES['F0005']
    return jsonReply(200, readRecordedFixtureResponse(entry.fixture), entry.provenanceId)
  }
  if (target === 'F4108') {
    const entry = DATASERVICE_FIXTURES['F4108']
    return jsonReply(200, readRecordedFixtureResponse(entry.fixture), entry.provenanceId)
  }
  if (target === 'F3711' || target === 'F4211') {
    return jsonReply(
      200,
      { [`fs_DATABROWSE_${target}`]: { data: { gridData: { rowset: [] } } } },
      'ais.dataservice.template-empty',
    )
  }
  throw new WorldRequestError(`Unexpected AIS Data Service target "${target || '<empty>'}".`)
}

function handleOrchestration(context: AisRequestContext): RouteReply {
  const match = /^\/jderest\/(?:v3\/)?orchestrator\/([^/]+)$/.exec(context.pathname)
  if (match === null) {
    throw new WorldRequestError(`Unknown orchestration path ${context.pathname}.`)
  }
  const name = decodeURIComponent(match[1] ?? '').toUpperCase()
  if (name === 'E1STACKS_ORCH_USERROLES') {
    return handleUserRoles(context.parsedBody)
  }
  if (name === 'E1STACKS_ORCH_STACKLIST') {
    return handleStackList(context)
  }
  if (name === 'E1STACKS_ORCH_GETSPEC') {
    return handleGetSpec(context)
  }
  if (name === 'E1STACKS_ORCH_PUBLISH') {
    return handlePublish(context)
  }
  if (name === 'ORCH_STOCK_LOOKUP') {
    return handleStockLookup()
  }
  if (name === 'DEMO_ORCH_HELD_ORDERS_GET') {
    return browseRowsReply('fs_DATABROWSE_F4201', [], 'demo.query.template-read')
  }
  if (name === 'ORCH_GET_AP_EXCEPTIONS') {
    return browseRowsReply('fs_DATABROWSE_F0411', [], 'demo.query.template-read')
  }
  if (name === 'ORCH_GET_CYCLE_COUNT_VARIANCES') {
    return browseRowsReply('fs_DATABROWSE_F4141', [], 'demo.query.template-read')
  }
  throw new WorldRequestError(`Unexpected orchestration "${name}".`)
}

function handleTokenRequest(context: AisRequestContext): RouteReply {
  const body = asObjectBody(context.parsedBody)
  const username = readTextValue(body, 'username').trim()
  const password = readTextValue(body, 'password')
  const deviceName = readTextValue(body, 'deviceName').trim()
  if (username === '' || password === '' || deviceName === '') {
    throw new WorldRequestError('AIS token request requires deviceName, username, and password.')
  }
  const environment = readTextValue(body, 'environment').trim() || 'JPD920'
  const role = readTextValue(body, 'role').trim() || '*ALL'
  const token = `e2e-world-token-${username}`
  return jsonReply(
    200,
    {
      username,
      environment,
      role,
      userInfo: {
        token,
        username,
        alphaName: username,
        locale: 'en_US',
        country: 'US',
        langPref: 'en',
        simpleDateFormat: 'MDDYY',
        dateSeperator: '/',
        decimalFormat: '.',
        userTimeZone: 'America/New_York',
      },
    },
    'ais.token.request',
  )
}

function handleMediaGetText(context: AisRequestContext): RouteReply {
  const { structure, key } = readMediaObjectTarget(context.parsedBody)
  const text = context.state.readMediaObjectText(structure, key) ?? ''
  return jsonReply(200, { text }, 'ais.media.gettext')
}

function handleMediaAddText(context: AisRequestContext): RouteReply {
  const body = asObjectBody(context.parsedBody)
  const { structure, key } = readMediaObjectTarget(body)
  const inputText = readTextValue(body, 'inputText')
  const sequence = context.state.appendMediaObjectText(structure, key, inputText)
  context.recordCommit({
    resource: 'media-object-addtext',
    summary: `appended ${inputText.length} chars to ${structure} (${key.join('/')})`,
    structure,
    key,
    sequence,
  })
  return jsonReply(
    200,
    { ...mutationAckPayload(), sequence, addTextStatus: true },
    'ais.media.addtext',
  )
}

function handleMediaList(context: AisRequestContext): RouteReply {
  const { structure, key } = readMediaObjectTarget(context.parsedBody)
  const wantedStructure = structure.toUpperCase()
  const wantedKey = key.join('\u0001')
  const records = context.state
    .listMediaObjectRecords()
    .filter((record) => record.structure === wantedStructure)
    .filter((record) => record.key.join('\u0001') === wantedKey)
  const mediaObjects = records.flatMap((record) =>
    record.items.map((item) => ({
      sequence: item.sequence,
      itemName: item.itemName,
      moType: item.type,
      text: new TextDecoder().decode(item.bytes),
    })),
  )
  return jsonReply(200, { mediaObjects }, 'ais.media.list')
}

function handleCapabilities(): RouteReply {
  return jsonReply(
    200,
    {
      aisVersion: '9.2.7.2',
      capabilities: ['orchestrator', 'dataservice', 'jargon', 'media'],
    },
    'ais.capabilities',
  )
}

function handleDiscover(): RouteReply {
  const names = [
    'E1STACKS_ORCH_USERROLES',
    'E1STACKS_ORCH_STACKLIST',
    'E1STACKS_ORCH_GETSPEC',
    'E1STACKS_ORCH_PUBLISH',
    'ORCH_STOCK_LOOKUP',
  ]
  return jsonReply(
    200,
    {
      orchestrations: names.map((name) => ({
        name,
        description: `${name} (E2E World)`,
        inputFormat: 'JDE Standard',
        inputs: [],
      })),
    },
    'ais.discover',
  )
}

const MEDIA_ROUTES: Readonly<Record<string, (context: AisRequestContext) => RouteReply>> = {
  '/jderest/v2/file/gettext.ais': handleMediaGetText,
  '/jderest/v2/file/gettext': handleMediaGetText,
  '/jderest/v2/file/addtext.ais': handleMediaAddText,
  '/jderest/v2/file/addtext': handleMediaAddText,
  '/jderest/v2/file/list.ais': handleMediaList,
  '/jderest/v2/file/list': handleMediaList,
}

export function routeAis(context: AisRequestContext): RouteReply | undefined {
  if (context.method !== 'POST') {
    return undefined
  }
  if (context.pathname === '/jderest/v2/tokenrequest') {
    return handleTokenRequest(context)
  }
  if (context.pathname === '/jderest/v2/defaultconfig') {
    return handleCapabilities()
  }
  if (context.pathname === '/jderest/discover') {
    return handleDiscover()
  }
  const mediaHandler = MEDIA_ROUTES[context.pathname]
  if (mediaHandler !== undefined) {
    return mediaHandler(context)
  }
  if (context.pathname === '/jderest/v2/dataservice') {
    return handleDataService(context)
  }
  if (/^\/jderest\/(?:v3\/)?orchestrator\/[^/]+$/.test(context.pathname)) {
    return handleOrchestration(context)
  }
  return undefined
}
