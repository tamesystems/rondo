import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

import type { WorldState } from './state.ts'
import type { RouteReply, WorldCommitDetails, WorldFaultSpec } from './types.ts'
import { WorldRequestError } from './types.ts'

export interface AisRequestContext {
  readonly method: string
  readonly pathname: string
  readonly parsedBody: unknown
  readonly state: WorldState
  readonly recordCommit: (details: WorldCommitDetails) => void
  readonly consumeFault?: ((kind: WorldFaultSpec['kind']) => boolean) | undefined
}

const FIXTURE_STOCK_LOOKUP = new URL(
  '../../../fixtures/jde/stacks-f41021-databrowse-success.json',
  import.meta.url,
)
const FIXTURE_DEFAULTCONFIG = new URL(
  '../../../fixtures/jde/stacks--ais-defaultconfig-live--ordinary--success.json',
  import.meta.url,
)
const FIXTURE_DISCOVER = new URL(
  '../../../fixtures/jde/stacks--ais-discover-live--ordinary--success.json',
  import.meta.url,
)
const FIXTURE_TOKENREQUEST = new URL(
  '../../../fixtures/jde/stacks--ais-tokenrequest-live--ordinary--success.json',
  import.meta.url,
)
const FIXTURE_MEDIA_GETTEXT = new URL(
  '../../../fixtures/jde/stacks--ais-media-gettext-live--ordinary--success.json',
  import.meta.url,
)
const FIXTURE_MEDIA_ADDTEXT = new URL(
  '../../../fixtures/jde/stacks--ais-media-addtext-live--ordinary--success.json',
  import.meta.url,
)
const FIXTURE_MEDIA_LIST = new URL(
  '../../../fixtures/jde/stacks--ais-media-list-live--ordinary--success.json',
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
  F3711: {
    fixture: new URL(
      '../../../fixtures/jde/stacks--ais-databrowse-f3711-live--ordinary--success.json',
      import.meta.url,
    ),
    provenanceId: 'ais.dataservice.f3711' as const,
  },
  F4108: {
    fixture: new URL(
      '../../../fixtures/jde/stacks--ais-databrowse-f4108-live--ordinary--success.json',
      import.meta.url,
    ),
    provenanceId: 'ais.dataservice.f4108' as const,
  },
  F4211: {
    fixture: new URL(
      '../../../fixtures/jde/stacks--ais-databrowse-f4211-live--ordinary--success.json',
      import.meta.url,
    ),
    provenanceId: 'ais.dataservice.f4211' as const,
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

function writePublishedCatalogRow(
  state: WorldState,
  inputs: Readonly<Record<string, string>>,
  stackId: string,
  title: string,
  version: string,
  mediaObjectKey: string,
): void {
  state.writeCatalogRow({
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
}

function checkLiveCasPrecondition(
  state: WorldState,
  stackId: string,
  inputs: Readonly<Record<string, string>>,
  provenanceId: 'catalog.orch.publish' | 'catalog.orch.rollback',
): RouteReply | undefined {
  if (!Object.hasOwn(inputs, 'EXPECTED_LIVE_SHA256')) {
    return undefined
  }
  const expected = trimmedInput(inputs, 'EXPECTED_LIVE_SHA256').toLowerCase()
  const liveBytes = state.readMediaObjectBytes('GT55STACKS', [stackId])
  const actual = liveBytes === undefined ? '' : createHash('sha256').update(liveBytes).digest('hex')
  if (actual !== expected) {
    return jsonReply(
      200,
      {
        jde__status: 'ERROR',
        message: `Concurrent catalog update detected for "${stackId}" (expected live SHA-256 "${expected || 'absent'}", actual "${actual || 'absent'}").`,
      },
      provenanceId,
    )
  }
  return undefined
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
  const casError = checkLiveCasPrecondition(context.state, stackId, inputs, 'catalog.orch.publish')
  if (casError !== undefined) {
    return casError
  }
  const mediaObjectKey = `${stackId}_v${version}`
  if (context.state.readMediaObjectBytes('GT55STACKS', [mediaObjectKey]) !== undefined) {
    return jsonReply(
      200,
      {
        jde__status: 'ERROR',
        message: `Archived Media Object "${mediaObjectKey}" already exists and is immutable. Increment VERSION to publish a new release.`,
      },
      'catalog.orch.publish',
    )
  }
  const bytes = new TextEncoder().encode(specJson)
  context.state.writeMediaObjectBytes('GT55STACKS', [mediaObjectKey], bytes, 'GT55STACKS')
  context.state.writeMediaObjectBytes('GT55STACKS', [stackId], bytes, 'GT55STACKS')
  const skipCatalogRow = context.consumeFault?.('partial-catalog-commit') === true
  if (!skipCatalogRow) {
    writePublishedCatalogRow(context.state, inputs, stackId, title, version, mediaObjectKey)
  }
  const faultNote = skipCatalogRow ? ' (F55STACKS row skipped by partial-commit fault)' : ''
  context.recordCommit({
    resource: 'catalog-publish',
    summary: `stored ${bytes.byteLength} bytes for ${stackId} v${version} (${mediaObjectKey})${faultNote}`,
    stackId,
    version,
    mediaObjectKey,
    activeKey: stackId,
    bytes: bytes.byteLength,
    ...(skipCatalogRow ? { partialCatalogRowSkipped: true } : {}),
  })
  return jsonReply(200, mutationAckPayload(), 'catalog.orch.publish')
}

function handleRollback(context: AisRequestContext): RouteReply {
  const inputs = extractInputs(context.parsedBody)
  const stackId = requiredInput(inputs, 'STACK_ID')
  const targetVersion = requiredInput(inputs, 'TARGET_VERSION')
  const reason = trimmedInput(inputs, 'REASON')
  const casError = checkLiveCasPrecondition(context.state, stackId, inputs, 'catalog.orch.rollback')
  if (casError !== undefined) {
    return casError
  }
  const mediaObjectKey = `${stackId}_v${targetVersion}`
  const expectedArchiveSha = trimmedInput(inputs, 'EXPECTED_ARCHIVE_SHA256').toLowerCase()
  if (expectedArchiveSha === '') {
    return jsonReply(
      200,
      {
        jde__status: 'ERROR',
        message: 'EXPECTED_ARCHIVE_SHA256 is required for rollback; rollback aborted.',
      },
      'catalog.orch.rollback',
    )
  }
  const archivedBytes = context.state.readMediaObjectBytes('GT55STACKS', [mediaObjectKey])
  if (archivedBytes === undefined) {
    return jsonReply(
      200,
      {
        jde__status: 'ERROR',
        message: `Archived Media Object "${mediaObjectKey}" was not found.`,
      },
      'catalog.orch.rollback',
    )
  }
  const actualArchiveSha = createHash('sha256').update(archivedBytes).digest('hex')
  if (actualArchiveSha !== expectedArchiveSha) {
    return jsonReply(
      200,
      {
        jde__status: 'ERROR',
        message: `Archived revision digest mismatch (EXPECTED_ARCHIVE_SHA256 expected ${expectedArchiveSha}, got ${actualArchiveSha}); rollback aborted.`,
      },
      'catalog.orch.rollback',
    )
  }
  if (context.consumeFault?.('partial-catalog-commit') === true) {
    const archivedBytes = context.state.readMediaObjectBytes('GT55STACKS', [mediaObjectKey])
    if (archivedBytes === undefined) {
      return jsonReply(
        200,
        {
          jde__status: 'ERROR',
          message: `Archived Media Object "${mediaObjectKey}" was not found.`,
        },
        'catalog.orch.rollback',
      )
    }
    context.state.writeMediaObjectBytes('GT55STACKS', [stackId], archivedBytes, 'GT55STACKS')
    context.recordCommit({
      resource: 'catalog-rollback',
      summary: `wrote active MO for ${stackId} to v${targetVersion} (F55STACKS row skipped by partial-commit fault)`,
      stackId,
      targetVersion,
      mediaObjectKey,
      activeKey: stackId,
      reason,
      bytes: archivedBytes.byteLength,
      partialCatalogRowSkipped: true,
    })
    return jsonReply(200, mutationAckPayload(), 'catalog.orch.rollback')
  }
  const rolled = context.state.rollbackCatalogVersion(stackId, targetVersion)
  if (!rolled.ok) {
    return jsonReply(
      200,
      { jde__status: 'ERROR', message: rolled.message },
      'catalog.orch.rollback',
    )
  }
  context.recordCommit({
    resource: 'catalog-rollback',
    summary: `rolled back ${stackId} to v${targetVersion} (${rolled.mediaObjectKey})`,
    stackId,
    targetVersion,
    mediaObjectKey: rolled.mediaObjectKey,
    activeKey: stackId,
    reason,
    bytes: rolled.bytes.byteLength,
  })
  return jsonReply(200, mutationAckPayload(), 'catalog.orch.rollback')
}

function f4211GridRows(context: AisRequestContext, filterDoco = ''): Record<string, string>[] {
  const cleanDoco = filterDoco.trim()
  return context.state
    .f4211Rows()
    .filter((row) => cleanDoco === '' || row.doco === cleanDoco)
    .map((row) => ({
      F4211_DOCO: row.doco,
      F4211_DCTO: row.dcto,
      F4211_LNID: row.lnid,
      F4211_LITM: row.litm,
      F4211_MCU: row.mcu,
      F4211_UORG: row.uorg,
    }))
}

function handleF4211AddLine(context: AisRequestContext): RouteReply {
  const inputs = extractInputs(context.parsedBody)
  const doco = trimmedInput(inputs, 'F4211_DOCO') || trimmedInput(inputs, 'DOCO')
  const litm = trimmedInput(inputs, 'F4211_LITM') || trimmedInput(inputs, 'LITM')
  const uorg = trimmedInput(inputs, 'F4211_UORG') || trimmedInput(inputs, 'UORG') || '1'
  const dcto = trimmedInput(inputs, 'F4211_DCTO') || trimmedInput(inputs, 'DCTO') || 'SO'
  const mcu = trimmedInput(inputs, 'F4211_MCU') || trimmedInput(inputs, 'MCU') || '00030'
  if (doco === '' || litm === '') {
    throw new WorldRequestError('ORCH_F4211_ADD_LINE requires non-empty DOCO and LITM inputs.')
  }
  const inserted = context.state.insertF4211Row({ doco, dcto, litm, mcu, uorg })
  context.recordCommit({
    resource: 'f4211-write',
    summary: `inserted F4211 row ${inserted.doco}/${inserted.lnid} (${inserted.litm} x ${inserted.uorg})`,
    doco: inserted.doco,
    dcto: inserted.dcto,
    lnid: inserted.lnid,
    litm: inserted.litm,
    mcu: inserted.mcu,
    uorg: inserted.uorg,
  })
  return jsonReply(
    200,
    {
      ...mutationAckPayload(),
      F4211_DOCO: inserted.doco,
      F4211_DCTO: inserted.dcto,
      F4211_LNID: inserted.lnid,
      F4211_LITM: inserted.litm,
      F4211_UORG: inserted.uorg,
    },
    'demo.mutation.f4211-add-line',
  )
}

function handleF4211GetLines(context: AisRequestContext): RouteReply {
  const inputs = extractInputs(context.parsedBody)
  const filterDoco = trimmedInput(inputs, 'F4211_DOCO') || trimmedInput(inputs, 'DOCO')
  return browseRowsReply(
    'fs_DATABROWSE_F4211',
    f4211GridRows(context, filterDoco),
    'demo.query.f4211-lines',
  )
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
  if (target === 'F00950') {
    return browseRowsReply('fs_DATABROWSE_F00950', [], 'catalog.orch.userroles')
  }
  if (target === 'F4108') {
    const entry = DATASERVICE_FIXTURES['F4108']
    return jsonReply(200, readRecordedFixtureResponse(entry.fixture), entry.provenanceId)
  }
  if (target === 'F3711') {
    const entry = DATASERVICE_FIXTURES['F3711']
    return jsonReply(200, readRecordedFixtureResponse(entry.fixture), entry.provenanceId)
  }
  if (target === 'F4211') {
    const rows = f4211GridRows(context)
    const entry = DATASERVICE_FIXTURES['F4211']
    if (rows.length === 0) {
      return jsonReply(200, readRecordedFixtureResponse(entry.fixture), entry.provenanceId)
    }
    return jsonReply(
      200,
      { fs_DATABROWSE_F4211: { data: { gridData: { rowset: rows } } } },
      'demo.query.f4211-lines',
    )
  }
  throw new WorldRequestError(`Unexpected AIS Data Service target "${target || '<empty>'}".`)
}

const ORCHESTRATION_ROUTES: Readonly<Record<string, (context: AisRequestContext) => RouteReply>> = {
  E1STACKS_ORCH_USERROLES: (context) => handleUserRoles(context.parsedBody),
  E1STACKS_ORCH_STACKLIST: handleStackList,
  E1STACKS_ORCH_GETSPEC: handleGetSpec,
  E1STACKS_ORCH_PUBLISH: handlePublish,
  E1STACKS_ORCH_ROLLBACK: handleRollback,
  ORCH_F4211_ADD_LINE: handleF4211AddLine,
  ORCH_F4211_GET_LINES: handleF4211GetLines,
  ORCH_STOCK_LOOKUP: () => handleStockLookup(),
  DEMO_ORCH_HELD_ORDERS_GET: () =>
    browseRowsReply('fs_DATABROWSE_F4201', [], 'demo.query.template-read'),
  ORCH_GET_AP_EXCEPTIONS: () =>
    browseRowsReply('fs_DATABROWSE_F0411', [], 'demo.query.template-read'),
  ORCH_GET_CYCLE_COUNT_VARIANCES: () =>
    browseRowsReply('fs_DATABROWSE_F4141', [], 'demo.query.template-read'),
}

function handleOrchestration(context: AisRequestContext): RouteReply {
  const match = /^\/jderest\/(?:v3\/)?orchestrator\/([^/]+)$/.exec(context.pathname)
  if (match === null) {
    throw new WorldRequestError(`Unknown orchestration path ${context.pathname}.`)
  }
  const name = decodeURIComponent(match[1] ?? '').toUpperCase()
  const handler = ORCHESTRATION_ROUTES[name]
  if (handler !== undefined) {
    return handler(context)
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
  const recorded = readRecordedFixtureResponse(FIXTURE_TOKENREQUEST)
  const recordedRec = isRecord(recorded) ? recorded : {}
  const recordedUserInfo = isRecord(recordedRec['userInfo']) ? recordedRec['userInfo'] : {}
  return jsonReply(
    200,
    {
      ...recordedRec,
      username,
      environment,
      role,
      userInfo: {
        ...recordedUserInfo,
        token,
        username,
        longUserId: username,
        alphaName: username,
      },
    },
    'ais.token.request',
  )
}

function handleMediaGetText(context: AisRequestContext): RouteReply {
  const { structure, key } = readMediaObjectTarget(context.parsedBody)
  const text = context.state.readMediaObjectText(structure, key) ?? ''
  const recorded = readRecordedFixtureResponse(FIXTURE_MEDIA_GETTEXT)
  return jsonReply(
    200,
    { ...(isRecord(recorded) ? recorded : { isRTF: false }), text },
    'ais.media.gettext',
  )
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
  const recorded = readRecordedFixtureResponse(FIXTURE_MEDIA_ADDTEXT)
  return jsonReply(
    200,
    { ...(isRecord(recorded) ? recorded : { addTextStatus: 'Success' }), sequence },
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
  const recorded = readRecordedFixtureResponse(FIXTURE_MEDIA_LIST)
  const templateEntry =
    isRecord(recorded) &&
    Array.isArray(recorded['mediaObjects']) &&
    isRecord(recorded['mediaObjects'][0])
      ? recorded['mediaObjects'][0]
      : {}
  const mediaObjects = records.flatMap((record) =>
    record.items.map((item) => ({
      ...templateEntry,
      sequence: item.sequence,
      itemName: item.itemName,
      moType: item.type,
      isText: item.type === 'TEXT',
      text: new TextDecoder().decode(item.bytes),
    })),
  )
  return jsonReply(200, { mediaObjects }, 'ais.media.list')
}

function handleCapabilities(): RouteReply {
  return jsonReply(200, readRecordedFixtureResponse(FIXTURE_DEFAULTCONFIG), 'ais.capabilities')
}

function handleDiscover(): RouteReply {
  const recorded = readRecordedFixtureResponse(FIXTURE_DISCOVER)
  const recordedList =
    isRecord(recorded) && Array.isArray(recorded['orchestrations'])
      ? (recorded['orchestrations'] as readonly unknown[])
      : []
  const names = [
    'E1STACKS_ORCH_USERROLES',
    'E1STACKS_ORCH_STACKLIST',
    'E1STACKS_ORCH_GETSPEC',
    'E1STACKS_ORCH_PUBLISH',
    'E1STACKS_ORCH_ROLLBACK',
    'ORCH_STOCK_LOOKUP',
    'ORCH_F4211_ADD_LINE',
    'ORCH_F4211_GET_LINES',
  ]
  const worldEntries = names.map((name) => ({
    name,
    omwObjectName: name,
    udoGroup: 'Shared',
    description: `${name} (E2E World)`,
    inputFormat: 'JDE Standard',
    version: 'v3',
    exposeOrchInDiscovery: true,
    exposeInputsInDiscovery: true,
    inputs: [],
  }))
  return jsonReply(
    200,
    {
      ...(isRecord(recorded) ? recorded : {}),
      orchestrations: [...recordedList, ...worldEntries],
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
