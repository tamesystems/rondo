import type { WorldBehaviorId } from './provenance.ts'

// EnterpriseOne 9.2.26.2 Studio route handlers for the strict in-process E2E World.
// Validates request payloads (such as `{ genericInput }`) and models real server behaviors
// (such as save-time `omwObjectName`, `studioVersion`, `productCode`, and `updateTime` stamps).

export interface StudioRouteReply {
  readonly status: number
  readonly contentType: string
  readonly body: string | Uint8Array
  readonly provenanceId: WorldBehaviorId
}

export interface WorldStudioOrchFixture {
  readonly omwObjectName: string
  readonly name: string
  readonly description: string
  readonly productCode: string
  readonly category: string
  readonly metaData: Readonly<Record<string, unknown>>
  readonly liveResponse: Readonly<Record<string, unknown>>
}

interface StoredStudioUdo {
  readonly udoType: string
  readonly subType?: string | undefined
  readonly omwObjectName: string
  readonly name: string
  readonly description: string
  readonly productCode: string
  readonly category: string
  readonly group: string
  readonly metaData: Readonly<Record<string, unknown>>
}

export interface StudioWorldState {
  readonly udos: Map<string, StoredStudioUdo>
  nextId: number
  nextUpdateTime: number
}

const EMPTY_PKZIP_BYTES = new Uint8Array([
  0x50, 0x4b, 0x05, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
])

export const STUDIO_ORCH_FIXTURES: readonly WorldStudioOrchFixture[] = [
  {
    omwObjectName: 'ORCH_260101003',
    name: 'ORCH_CustomerLookup',
    description: 'Reads F0101 Address Book customer details.',
    productCode: '01',
    category: 'Order Management',
    metaData: {
      omwObjectName: 'ORCH_260101003',
      studioVersion: '9.2.5.3',
      name: 'ORCH_CustomerLookup',
      shortDesc: 'Reads F0101 Address Book customer details.',
      productCode: '01',
      version: 'v3',
      updateTime: 1700000001000,
      inputTypes: [{ name: 'AddressNumber', type: 'String', required: true, defaultValue: '4242' }],
      outputs: [{ name: 'AlphaName', source: 'F0101.ALPH', type: 'String' }],
      orchestrationSteps: [
        {
          id: 'step_ab_read',
          name: 'Query F0101 Address Book',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_F0101_Lookup',
          transformations: [{ input: 'AddressNumber', output: 'F0101.AN8' }],
        },
      ],
    },
    liveResponse: {
      jde__status: 'SUCCESS',
      AlphaName: 'ACME_CUSTOMER_ORCH_A',
      CreditLimit: 50000,
    },
  },
  {
    omwObjectName: 'ORCH_260101004',
    name: 'ORCH_ItemAvailability',
    description: 'Reads F41021 item location availability.',
    productCode: '41',
    category: 'Warehouse',
    metaData: {
      omwObjectName: 'ORCH_260101004',
      studioVersion: '9.2.5.3',
      name: 'ORCH_ItemAvailability',
      shortDesc: 'Reads F41021 item location availability.',
      productCode: '41',
      version: 'v3',
      updateTime: 1700000002000,
      inputTypes: [{ name: 'ItemNumber', type: 'String', required: true, defaultValue: '210' }],
      outputs: [{ name: 'QuantityOnHand', source: 'F41021.PQOH', type: 'Numeric' }],
      orchestrationSteps: [
        {
          id: 'step_f41021_read',
          name: 'Query F41021 Item Location',
          type: 'ServiceRequest',
          subType: 'DATA_REQUEST',
          omwObjectName: 'SREQ_F41021_Availability',
          transformations: [{ input: 'ItemNumber', output: 'F41021.LITM' }],
        },
      ],
    },
    liveResponse: {
      jde__status: 'SUCCESS',
      ItemNumber: '210',
      QuantityOnHand: 42,
    },
  },
]

const SEEDED_SUPPORT_UDOS: readonly StoredStudioUdo[] = [
  {
    udoType: 'SREQ',
    subType: 'DATA_REQUEST',
    omwObjectName: 'SREQ_F0101_Lookup',
    name: 'SREQ_F0101_Lookup',
    description: 'Reads F0101 Address Book.',
    productCode: '01',
    category: 'Order Management',
    group: '4',
    metaData: {
      omwObjectName: 'SREQ_F0101_Lookup',
      name: 'SREQ_F0101_Lookup',
      serviceRequestSteps: [
        {
          type: 'dataRequest',
          dataRequest: {
            targetName: 'F0101',
            targetType: 'table',
            dataServiceType: 'BROWSE',
            query: {
              condition: [
                {
                  controlId: 'F0101.AN8',
                  operator: 'EQUAL',
                  value: [{ content: '${AddressNumber}', specialValueId: '0' }],
                },
              ],
            },
          },
        },
      ],
    },
  },
  {
    udoType: 'SREQ',
    subType: 'DATA_REQUEST',
    omwObjectName: 'SREQ_F41021_Availability',
    name: 'SREQ_F41021_Availability',
    description: 'Reads F41021 Item Location.',
    productCode: '41',
    category: 'Warehouse',
    group: '4',
    metaData: {
      omwObjectName: 'SREQ_F41021_Availability',
      name: 'SREQ_F41021_Availability',
      serviceRequestSteps: [
        {
          type: 'dataRequest',
          dataRequest: {
            targetName: 'F41021',
            targetType: 'table',
            dataServiceType: 'BROWSE',
            query: {
              condition: [
                {
                  controlId: 'F41021.LITM',
                  operator: 'EQUAL',
                  value: [{ content: '${ItemNumber}', specialValueId: '0' }],
                },
              ],
            },
          },
        },
      ],
    },
  },
  {
    udoType: 'RULE',
    omwObjectName: 'RULE_ItemAvailable',
    name: 'RULE_ItemAvailable',
    description: 'Checks available quantity.',
    productCode: '41',
    category: 'Warehouse',
    group: '4',
    metaData: {
      omwObjectName: 'RULE_ItemAvailable',
      name: 'RULE_ItemAvailable',
      conditions: [
        {
          operator: '>',
          type: 'Numeric',
          value1: { value: 'QuantityOnHand' },
          value2: { literalValue: true, value: '0' },
        },
      ],
    },
  },
]

function udoKey(udoType: string, omwObjectName: string): string {
  return `${udoType.toUpperCase()}:${omwObjectName.toUpperCase()}`
}

export function createStudioWorldState(): StudioWorldState {
  const udos = new Map<string, StoredStudioUdo>()
  for (const fx of STUDIO_ORCH_FIXTURES) {
    udos.set(udoKey('ORCH', fx.omwObjectName), {
      udoType: 'ORCH',
      omwObjectName: fx.omwObjectName,
      name: fx.name,
      description: fx.description,
      productCode: fx.productCode,
      category: fx.category,
      group: '4',
      metaData: fx.metaData,
    })
  }
  for (const item of SEEDED_SUPPORT_UDOS) {
    udos.set(udoKey(item.udoType, item.omwObjectName), item)
  }
  return { udos, nextId: 1, nextUpdateTime: 1798216560000 }
}

function isRec(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function studioReply(
  provenanceId: WorldBehaviorId,
  payload: unknown,
  status = 200,
): StudioRouteReply {
  return {
    status,
    contentType: 'application/json',
    body: JSON.stringify(payload),
    provenanceId,
  }
}

function treeChildrenFor(
  state: StudioWorldState,
  udoType: string,
  subType?: string,
): Record<string, unknown>[] {
  const wantedType = udoType.toUpperCase()
  const wantedSub = subType?.toUpperCase()
  const items: Record<string, unknown>[] = []
  for (const udo of state.udos.values()) {
    if (udo.udoType !== wantedType) {
      continue
    }
    if (wantedSub && udo.subType?.toUpperCase() !== wantedSub) {
      continue
    }
    items.push({
      attr: {
        id: `${udo.group}:${udo.omwObjectName}`,
        omwObjectName: udo.omwObjectName,
        name: udo.name,
        description: udo.description,
        prodCode: udo.productCode,
        category: udo.category,
        group: udo.group,
      },
    })
  }
  return items
}

function parseGenericInputPayload(parsedBody: unknown): Record<string, unknown> | undefined {
  if (!isRec(parsedBody) || typeof parsedBody['genericInput'] !== 'string') {
    return undefined
  }
  try {
    const parsed: unknown = JSON.parse(parsedBody['genericInput'])
    return isRec(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function buildAvailableOutputsTree(meta: Record<string, unknown>): Record<string, unknown> {
  const inputTypes = Array.isArray(meta['inputTypes']) ? meta['inputTypes'] : []
  const inputChildren = inputTypes
    .filter(isRec)
    .map((inp, idx) => ({
      attr: {
        id: `-1-${idx}`,
        outputID: typeof inp['name'] === 'string' ? inp['name'] : '',
        field: typeof inp['name'] === 'string' ? inp['name'] : '',
        type: typeof inp['type'] === 'string' ? inp['type'] : 'String',
        grid: false,
        root: false,
      },
    }))
    .filter((node) => node.attr.outputID !== '')
  return {
    array: [
      {
        attr: { id: '-2', stepType: 'orch_system_values', root: true },
        children: [
          {
            attr: {
              id: '-2-0',
              outputID: 'User Address Book Number',
              field: 'User Address Book Number',
              type: 'Numeric',
              grid: false,
              root: false,
            },
          },
          {
            attr: {
              id: '-2-1',
              outputID: 'User Name',
              field: 'User Name',
              type: 'String',
              grid: false,
              root: false,
            },
          },
        ],
      },
      {
        attr: { id: '-1', stepType: 'inputs_to_outputs', root: true },
        children: inputChildren,
      },
    ],
  }
}

function parseSaveMetaData(parsedBody: unknown):
  | {
      readonly ok: true
      readonly body: Record<string, unknown>
      readonly meta: Record<string, unknown>
    }
  | { readonly ok: false; readonly reply: StudioRouteReply } {
  if (!isRec(parsedBody) || typeof parsedBody['metaData'] !== 'string') {
    return {
      ok: false,
      reply: studioReply(
        'studio.udo.save',
        { message: 'argument "content" is null', exception: 'IllegalArgumentException' },
        500,
      ),
    }
  }
  try {
    const parsedMeta: unknown = JSON.parse(parsedBody['metaData'])
    if (!isRec(parsedMeta)) {
      return {
        ok: false,
        reply: studioReply('studio.udo.save', { message: 'metaData must be an object' }, 400),
      }
    }
    return { ok: true, body: parsedBody, meta: parsedMeta }
  } catch {
    return {
      ok: false,
      reply: studioReply('studio.udo.save', { message: 'Invalid metaData JSON' }, 400),
    }
  }
}

function readStringField(body: Record<string, unknown>, key: string, fallback = ''): string {
  return typeof body[key] === 'string' ? body[key] : fallback
}

function handleStudioSave(
  state: StudioWorldState,
  udoType: string,
  parsedBody: unknown,
): StudioRouteReply {
  const parsed = parseSaveMetaData(parsedBody)
  if (!parsed.ok) {
    return parsed.reply
  }
  const { body, meta } = parsed
  const rawId = readStringField(body, 'omwObjectName').trim()
  const omwObjectName = rawId || `ORC_WORLD_${String(state.nextId++).padStart(4, '0')}CUST`
  const productCode = readStringField(body, 'productCode', '55')
  const name = readStringField(body, 'name', omwObjectName)
  const description = readStringField(body, 'description')
  const category = readStringField(body, 'category')
  state.nextUpdateTime += 1000
  // Model EnterpriseOne 9.2.26.2 server-side metadata stamps on save.
  const stampedMeta: Record<string, unknown> =
    udoType === 'ORCH'
      ? {
          ...meta,
          omwObjectName,
          studioVersion: '9.2.26.2',
          ...(productCode !== '' ? { productCode } : {}),
          updateTime: state.nextUpdateTime,
        }
      : meta
  state.udos.set(udoKey(udoType, omwObjectName), {
    udoType,
    omwObjectName,
    name,
    description,
    productCode,
    category,
    group: '1',
    metaData: stampedMeta,
  })
  return studioReply('studio.udo.save', {
    omwObjectName,
    udoType,
    name,
    description,
    productCode,
    category,
    status: 'SUCCESS',
  })
}

function routeStudioStatic(pathname: string, parsedBody: unknown): StudioRouteReply | undefined {
  if (pathname === '/jderest/studio/getStudioVersion') {
    return studioReply('studio.version', {
      version: '9.2.26.2',
      defaultThreads: '1',
      maxThreads: '10',
    })
  }
  if (pathname === '/jderest/studio/getE1LaunchUrl') {
    return studioReply('studio.e1-launch-url', {
      genericInput: 'http://127.0.0.1/jde/E1Menu.maf',
    })
  }
  if (pathname === '/jderest/studio/scheduler/getSchedulerData') {
    return studioReply('studio.scheduler', {
      f980059Available: true,
      scheduler: {
        isStarted: true,
        isResilient: true,
        isSchedulerServer: true,
        runningSinceUTC: '2026-12-11T15:08:57.999Z',
      },
      services: [
        {
          environment: 'JDV920',
          role: '*ALL',
          jobEndpointRequested: 'NTF_World_Daily',
          omwServiceObjectName: 'NTF_World_Daily',
          serviceLongEndpoint: 'World Daily Check',
          omwScheduleLongName: 'Daily_8AM',
          scheduleCronString: '0 0 8 1/1 * ? *',
          autoStartJob: false,
        },
      ],
    })
  }
  if (pathname === '/jderest/studio/orchestrator/getAvailableOutputs') {
    const meta = parseGenericInputPayload(parsedBody)
    if (meta === undefined) {
      return studioReply(
        'studio.available-outputs',
        { message: 'argument "content" is null', exception: 'IllegalArgumentException' },
        500,
      )
    }
    return studioReply('studio.available-outputs', buildAvailableOutputsTree(meta))
  }
  if (pathname === '/jderest/studio/clearAllUserCaches') {
    return studioReply('studio.udo.save', { status: 'SUCCESS' })
  }
  return undefined
}

function routeStudioTree(pathname: string, state: StudioWorldState): StudioRouteReply | undefined {
  const treeSubMatch = /^\/jderest\/studio\/udo\/getTreeListForSubType\/([^/]+)\/([^/]+)$/.exec(
    pathname,
  )
  if (treeSubMatch !== null) {
    const children = treeChildrenFor(
      state,
      decodeURIComponent(treeSubMatch[1] ?? ''),
      decodeURIComponent(treeSubMatch[2] ?? ''),
    )
    return studioReply(
      'studio.tree-list',
      children.length > 0 ? [{ text: 'Shared', groupId: '4', id: '4', children }] : [],
    )
  }
  const treeMatch = /^\/jderest\/studio\/udo\/getTreeList\/([^/]+)$/.exec(pathname)
  if (treeMatch !== null) {
    const children = treeChildrenFor(state, decodeURIComponent(treeMatch[1] ?? ''))
    return studioReply(
      'studio.tree-list',
      children.length > 0 ? [{ text: 'Shared', groupId: '4', id: '4', children }] : [],
    )
  }
  return undefined
}

function routeStudioUdoMeta(pathname: string): StudioRouteReply | undefined {
  const secMatch = /^\/jderest\/studio\/udo\/getActionSecurity\/([^/]+)$/.exec(pathname)
  if (secMatch !== null) {
    return studioReply('studio.action-security', {
      udoType: decodeURIComponent(secMatch[1] ?? 'ORCH'),
      objectTypeEnabled: true,
      createAuthority: true,
      reserveAuthority: true,
      publishAuthority: true,
    })
  }
  if (/^\/jderest\/studio\/udo\/getcategories\/[^/]+$/.test(pathname)) {
    return studioReply('studio.categories', { categories: ['Order Management', 'Warehouse'] })
  }
  const depsMatch = /^\/jderest\/studio\/udo\/dependencies\/([^/]+)\/([^/]+)$/.exec(pathname)
  if (depsMatch !== null) {
    const udoType = decodeURIComponent(depsMatch[1] ?? '').toUpperCase()
    const omwId = decodeURIComponent(depsMatch[2] ?? '')
    const usedBy =
      udoType === 'SREQ' && omwId === 'SREQ_F41021_Availability'
        ? [
            {
              omwObjectName: 'ORCH_260101004',
              name: 'ORCH_ItemAvailability',
              udoType: 'ORCH',
              description: 'Reads F41021 item location availability.',
              group: '4',
            },
          ]
        : []
    return studioReply('studio.dependencies', usedBy)
  }
  if (/^\/jderest\/studio\/udo\/getnotes\/.+$/.test(pathname)) {
    return studioReply('studio.notes', { notes: [] })
  }
  if (/^\/jderest\/studio\/importexport\/export\/(?:true|false)$/.test(pathname)) {
    return {
      status: 200,
      contentType: 'application/zip',
      body: EMPTY_PKZIP_BYTES,
      provenanceId: 'studio.udo.export-zip',
    }
  }
  return undefined
}

function routeStudioUdoTreeAndMeta(
  pathname: string,
  state: StudioWorldState,
): StudioRouteReply | undefined {
  return routeStudioTree(pathname, state) ?? routeStudioUdoMeta(pathname)
}

function findStoredUdo(
  state: StudioWorldState,
  udoType: string,
  omwId: string,
): StoredStudioUdo | undefined {
  const direct = state.udos.get(udoKey(udoType, omwId))
  if (direct !== undefined) {
    return direct
  }
  const upper = omwId.toUpperCase()
  for (const udo of state.udos.values()) {
    if (udo.udoType === udoType.toUpperCase() && udo.name.toUpperCase() === upper) {
      return udo
    }
  }
  return undefined
}

function routeStudioWriteCrud(
  method: string,
  pathname: string,
  parsedBody: unknown,
  state: StudioWorldState,
): StudioRouteReply | undefined {
  if (method !== 'POST') {
    return undefined
  }
  const saveMatch = /^\/jderest\/studio\/udo\/save\/([^/]+)$/.exec(pathname)
  if (saveMatch !== null) {
    return handleStudioSave(
      state,
      decodeURIComponent(saveMatch[1] ?? 'ORCH').toUpperCase(),
      parsedBody,
    )
  }
  const delMatch = /^\/jderest\/studio\/udo\/delete\/([^/]+)\/([^/]+)$/.exec(pathname)
  if (delMatch !== null) {
    const udoType = decodeURIComponent(delMatch[1] ?? 'ORCH').toUpperCase()
    const omwId = decodeURIComponent(delMatch[2] ?? '')
    state.udos.delete(udoKey(udoType, omwId))
    return studioReply('studio.udo.save', { status: 'SUCCESS' })
  }
  return undefined
}

function routeStudioSingleAndExec(
  method: string,
  pathname: string,
  state: StudioWorldState,
): StudioRouteReply | undefined {
  const singleMatch = /^\/jderest\/studio\/udo\/(?:getSingle|readSingle)\/([^/]+)\/([^/]+)$/.exec(
    pathname,
  )
  if (singleMatch !== null) {
    const udoType = decodeURIComponent(singleMatch[1] ?? 'ORCH')
    const omwId = decodeURIComponent(singleMatch[2] ?? '')
    const found = findStoredUdo(state, udoType, omwId)
    if (found !== undefined) {
      return studioReply('studio.single-udo', {
        omwObjectName: found.omwObjectName,
        name: found.name,
        udoType: found.udoType,
        ...(found.subType ? { subType: found.subType } : {}),
        description: found.description,
        productCode: found.productCode,
        category: found.category,
        group: found.group,
        metaData: found.metaData,
      })
    }
  }
  const orchMatch = /^\/jderest\/(?:v3\/)?orchestrator\/([^/]+)$/.exec(pathname)
  if (orchMatch !== null && method === 'POST') {
    const upper = decodeURIComponent(orchMatch[1] ?? '').toUpperCase()
    const found = STUDIO_ORCH_FIXTURES.find(
      (fx) => fx.omwObjectName.toUpperCase() === upper || fx.name.toUpperCase() === upper,
    )
    if (found !== undefined) {
      return studioReply('demo.query.customer-lookup', found.liveResponse)
    }
  }
  return undefined
}

function routeStudioCrudAndExec(
  method: string,
  pathname: string,
  parsedBody: unknown,
  state: StudioWorldState,
): StudioRouteReply | undefined {
  return (
    routeStudioWriteCrud(method, pathname, parsedBody, state) ??
    routeStudioSingleAndExec(method, pathname, state)
  )
}

export function routeStudioWorld(input: {
  readonly method: string
  readonly pathname: string
  readonly parsedBody: unknown
  readonly state: StudioWorldState
}): StudioRouteReply | undefined {
  if (input.method === 'GET' && input.pathname === '/jderest/v3/open-api-catalog3') {
    return studioReply('studio.open-api-catalog', { paths: {} })
  }
  return (
    routeStudioStatic(input.pathname, input.parsedBody) ??
    routeStudioUdoTreeAndMeta(input.pathname, input.state) ??
    routeStudioCrudAndExec(input.method, input.pathname, input.parsedBody, input.state)
  )
}
