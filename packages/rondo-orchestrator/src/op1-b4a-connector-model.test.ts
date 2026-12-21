import { describe, expect, it } from 'vite-plus/test'

import {
  classifyDatabaseStatement,
  CONNECTOR_MODE_LABELS,
  isMaskedServerSecret,
  MASKED_SERVER_SECRET_LABEL,
  patchConnectorArrayRow,
  patchConnectorBodyMode,
  patchConnectorConnection,
  patchConnectorDeleteRow,
  patchConnectorField,
  patchConnectorFtpAction,
  patchConnectorHeaders,
  patchConnectorHttpMethod,
  patchConnectorInsertRow,
  patchConnectorOutputs,
  patchConnectorParameters,
  patchConnectorPathing,
  patchConnectorResponseOptions,
  patchConnectorResponseScript,
  planConnectorModeSwitch,
  readConnectorEditorModel,
} from './connector-editor-model.ts'
import {
  applyWirePatches,
  diffWireTrees,
  getFamilySchema,
  isWirePathEditable,
  isWirePathVerified,
  readWirePath,
  schemaFieldPath,
  UNVERIFIED_WIRE_SPELLINGS,
} from './graph-ir.ts'

function sample8OrchFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_ConnOrch',
    omwObjectName: 'SREQ_08JDE',
    shortDesc: 'Local orch connector',
    serviceRequestSteps: [
      {
        type: 'connectorRequest',
        connectorRequest: {
          connectionKey: 'LOCAL',
          connectionType: 'ORCH',
          useConnectionSecurity: true,
          endpoint: '',
          endpointOMWObjectName: 'ORC_TARGET_1',
          endpointType: 'ORCH',
          inputFormat: 'JDE Standard',
          fireAndForget: false,
          numberThreads: 4,
          inputs: [{ name: 'Key', value: 'Val' }],
          outputs: [{ headerColumn: '', output: 'OrderNo', variableName: 'OutOrderNo' }],
        },
      },
    ],
  }
}

function sample25RestFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_ConnRest',
    omwObjectName: 'SREQ_25JDE',
    shortDesc: 'External REST connector',
    serviceRequestSteps: [
      {
        type: 'connectorRequest',
        connectorRequest: {
          connectionKey: 'CONN_EXT',
          connectionType: 'REST',
          useConnectionSecurity: true,
          endpoint: '/v1/ship',
          httpMethod: 'POST',
          pathing: [
            { value: 'v1', literal: true },
            { value: 'OrderId', literal: false },
          ],
          appendPath: '/dispatch',
          parameters: [{ key: 'env', value: 'JPD920' }],
          headers: [
            { key: 'Content-Type', value: 'application/json' },
            { key: 'Authorization', value: '********' },
            { key: 'X-Secret', value: 'opaque', masked: true },
          ],
          jsoncontentBody: '{"id":"${OrderId}"}',
          outputs: [{ headerColumn: '', output: 'status', variableName: 'ShipStatus' }],
          includeResponseStatus: true,
          responseHeaders: [{ output: 'X-Request-Id', variableName: 'ReqId' }],
          outputToFile: false,
          fileOutputKeepTempFiles: false,
          fileOutputOverwriteFile: true,
          scriptLanguage: 'groovy',
          groovyScript: 'return output',
          arrayColumns: [{ output: 'items', variableName: 'ItemRows' }],
        },
      },
    ],
  }
}

function flatPlantLabelFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_PlantLabelConnector',
    description: 'Posts work order completion ZPL payloads to plant print gateway.',
    connectorType: 'rest',
    connectionName: 'CONN_PlantPrintGateway',
    httpMethod: 'POST',
    endpointPath: '/api/v1/labels/print',
    bodyTemplate: '{"workOrder":"${WorkOrder}","copies":1}',
    orchestrationSteps: [],
  }
}

function ftpFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_FtpTransfer',
    serviceRequestSteps: [
      {
        type: 'connectorRequest',
        connectorRequest: {
          connectionKey: 'CONN_SFTP_WAREHOUSE',
          connectionType: 'FTP',
          ftpType: 'SFTP',
          send: true,
          sourceFileName: 'outbound/orders.csv',
          targetFileName: '/incoming/orders.csv',
          useTempLocation: true,
          removeFile: false,
          csvHeaders: true,
        },
      },
    ],
  }
}

function databaseFixture(statement: string): Record<string, unknown> {
  return {
    name: 'SREQ_DbLookup',
    serviceRequestSteps: [
      {
        type: 'connectorRequest',
        connectorRequest: {
          connectionKey: 'CONN_DB_REPORTING',
          connectionType: 'DATABASE',
          statement,
          parameters: [
            { name: 'mcu', value: '30', type: 'String' },
            { name: 'status', value: 'A', type: 'String' },
          ],
          resultColumns: [{ output: 'ABAN8', variableName: 'AddressNumber', headerColumn: 'N' }],
        },
      },
    ],
  }
}

function openApiFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_OpenApiCarrier',
    serviceRequestSteps: [
      {
        type: 'connectorRequest',
        connectorRequest: {
          connectionKey: 'CONN_CARRIER_API',
          connectionType: 'OPENAPI',
          openApiDefinition: 'carrier-v2.yaml',
          operationId: 'createShipment',
          httpMethod: 'POST',
          endpoint: '/shipments',
          parameters: [{ key: 'dryRun', value: 'false', fromDefinition: true }],
          headers: [{ key: 'X-Api-Key', value: '****', fromDefinition: true }],
        },
      },
    ],
  }
}

function assertNoFlatShadowKeys(doc: Readonly<Record<string, unknown>>): void {
  for (const key of [
    'connectionName',
    'connectionKey',
    'httpMethod',
    'endpointPath',
    'uri',
    'bodyTemplate',
    'connectorType',
    'headers',
    'parameters',
    'outputs',
    'groovyScript',
  ]) {
    expect(Object.hasOwn(doc, key), `unexpected flat shadow key ${key}`).toBe(false)
  }
}

describe('op1-b4a pure Connector model and FamilySchema-resolved WirePatch builders', () => {
  it('AT1: reads Sample 8 (ORCH), Sample 25/26 (REST with masked headers), OpenAPI, and flat SREQ_PlantLabelConnector via FamilySchema with read-only connectionType/endpointType flags', () => {
    const schema = getFamilySchema('connector')

    // Sample 8 (nested ORCH)
    const orchRaw = sample8OrchFixture()
    const orch = readConnectorEditorModel(orchRaw)
    expect(orch.mode).toBe('orchestration')
    expect(orch.isFlat).toBe(false)
    expect(orch.basePath).toEqual(['serviceRequestSteps', 0, 'connectorRequest'])
    expect(orch.connectionName).toBe('LOCAL')
    expect(orch.connectionType).toBe('ORCH')
    expect(orch.useConnectionSecurity).toBe(true)
    expect(orch.endpointType).toBe('ORCH')
    expect(orch.isNotification).toBe(false)
    expect(orch.endpointOMWObjectName).toBe('ORC_TARGET_1')
    expect(orch.inputFormat).toBe('JDE Standard')
    expect(orch.fireAndForget).toBe(false)
    expect(orch.numberThreads).toBe(4)
    expect(orch.inputs).toEqual([
      {
        index: 0,
        rawIndex: 0,
        wirePath: ['serviceRequestSteps', 0, 'connectorRequest', 'inputs', 0],
        name: 'Key',
        value: 'Val',
        type: '',
        isLiteral: false,
        fromDefinition: false,
      },
    ])
    expect(orch.outputs).toHaveLength(1)
    expect(orch.outputs[0]).toMatchObject({
      output: 'OrderNo',
      variableName: 'OutOrderNo',
      headerColumn: '',
    })

    // Notification variant of Orchestration mode
    const ntfRaw = structuredClone(orchRaw)
    ;(
      (ntfRaw['serviceRequestSteps'] as Record<string, unknown>[])[0]![
        'connectorRequest'
      ] as Record<string, unknown>
    )['endpointType'] = 'NTFN'
    const ntf = readConnectorEditorModel(ntfRaw)
    expect(ntf.mode).toBe('orchestration')
    expect(ntf.isNotification).toBe(true)

    // Sample 25/26 (nested REST with masked headers)
    const restRaw = sample25RestFixture()
    const rest = readConnectorEditorModel(restRaw)
    expect(rest.mode).toBe('rest')
    expect(rest.isFlat).toBe(false)
    expect(rest.connectionName).toBe('CONN_EXT')
    expect(rest.httpMethod).toBe('POST')
    expect(rest.endpointPath).toBe('/v1/ship')
    expect(rest.appendPath).toBe('/dispatch')
    expect(rest.pathing).toHaveLength(2)
    expect(rest.pathing[0]).toMatchObject({ value: 'v1', isLiteral: true })
    expect(rest.pathing[1]).toMatchObject({ value: 'OrderId', isLiteral: false })
    expect(rest.parameters).toHaveLength(1)
    expect(rest.parameters[0]).toMatchObject({ name: 'env', value: 'JPD920' })
    expect(rest.headers).toHaveLength(3)
    expect(rest.headers[0]).toMatchObject({
      key: 'Content-Type',
      value: 'application/json',
      isMasked: false,
      maskedLabel: '',
    })
    expect(rest.headers[1]).toMatchObject({
      key: 'Authorization',
      isMasked: true,
      maskedLabel: MASKED_SERVER_SECRET_LABEL,
    })
    expect(rest.headers[2]).toMatchObject({
      key: 'X-Secret',
      isMasked: true,
      maskedLabel: 'Hidden by the server',
    })
    expect(rest.hasMaskedHeaders).toBe(true)
    expect(rest.bodyMode).toBe('json')
    expect(rest.bodyTemplate).toBe('{"id":"${OrderId}"}')
    expect(rest.includeResponseStatus).toBe(true)
    expect(rest.responseHeaders[0]).toMatchObject({
      output: 'X-Request-Id',
      variableName: 'ReqId',
    })
    expect(rest.outputToFile).toBe(false)
    expect(rest.fileOutputOverwriteFile).toBe(true)
    expect(rest.scriptLanguage).toBe('groovy')
    expect(rest.groovyScript).toBe('return output')
    expect(rest.arrayColumns[0]).toMatchObject({ output: 'items', variableName: 'ItemRows' })

    // OpenAPI mode
    const oa = readConnectorEditorModel(openApiFixture())
    expect(oa.mode).toBe('openApi')
    expect(oa.serviceDefinition).toBe('carrier-v2.yaml')
    expect(oa.operationId).toBe('createShipment')
    expect(oa.parameters[0]?.fromDefinition).toBe(true)
    expect(oa.headers[0]?.isMasked).toBe(true)
    expect(oa.headers[0]?.fromDefinition).toBe(true)

    // Flat SREQ_PlantLabelConnector
    const flatRaw = flatPlantLabelFixture()
    const flat = readConnectorEditorModel(flatRaw)
    expect(flat.mode).toBe('rest')
    expect(flat.isFlat).toBe(true)
    expect(flat.basePath).toEqual([])
    expect(flat.connectionName).toBe('CONN_PlantPrintGateway')
    expect(flat.httpMethod).toBe('POST')
    expect(flat.endpointPath).toBe('/api/v1/labels/print')
    expect(flat.bodyTemplate).toBe('{"workOrder":"${WorkOrder}","copies":1}')
    expect(flat.bodyMode).toBe('json')
    expect(
      schemaFieldPath(
        schema.fields.find((f) => f.id === 'connectionName')!,
        flatRaw,
      ),
    ).toEqual(['connectionName'])

    // Editable flags backed directly by FamilySchema + UNVERIFIED_WIRE_SPELLINGS
    for (const view of [orch, rest, flat]) {
      expect(view.editableFlags.connectionType).toBe(false)
      expect(view.editableFlags.connectionTypeVerified).toBe(false)
      expect(view.editableFlags.endpointType).toBe(false)
      expect(view.editableFlags.endpointTypeVerified).toBe(false)
      expect(view.editableFlags.connectionName).toBe(true)
      expect(view.editableFlags.httpMethod).toBe(true)
      expect(view.editableFlags.endpointPath).toBe(true)
      expect(view.editableFlags.bodyTemplate).toBe(true)
      expect(view.editableFlags.groovyScript).toBe(true)
    }

    expect(
      isWirePathEditable('connector', 'serviceRequestSteps[0].connectorRequest.connectionType'),
    ).toBe(false)
    expect(
      isWirePathVerified('connector', 'serviceRequestSteps[0].connectorRequest.endpointType'),
    ).toBe(false)
    const connGate = UNVERIFIED_WIRE_SPELLINGS.find((s) => s.componentId === 'connector')
    expect(connGate?.wirePaths).toEqual([
      'serviceRequestSteps[].connectorRequest.connectionType',
      'serviceRequestSteps[].connectorRequest.endpointType',
    ])

    // Masked secret classifier checks
    expect(isMaskedServerSecret('****')).toBe(true)
    expect(isMaskedServerSecret('********')).toBe(true)
    expect(isMaskedServerSecret('Bearer ********')).toBe(true)
    expect(isMaskedServerSecret('[MASKED]')).toBe(true)
    expect(isMaskedServerSecret('Hidden by the server')).toBe(true)
    expect(isMaskedServerSecret({ value: 'anything', masked: true })).toBe(true)
    expect(isMaskedServerSecret('application/json')).toBe(false)
    expect(isMaskedServerSecret('Bearer live-token-abc')).toBe(false)
    expect(isMaskedServerSecret('')).toBe(false)
    expect(isMaskedServerSecret(null)).toBe(false)
  })

  it('AT2: surgically patches nested Sample 25/26, flat SREQ_PlantLabelConnector, and empty {} with zero shadow keys, preserving masked headers, unverified keys, and opaque rows', () => {
    // 1. Flat SREQ_PlantLabelConnector edits exact flat paths with zero serviceRequestSteps fabrication
    const flat = flatPlantLabelFixture()
    const flatConn = applyWirePatches(flat, patchConnectorConnection(flat, 'CONN_LabelGatewayV2'))
    expect(diffWireTrees(flat, flatConn).map((d) => d.path)).toEqual(['connectionName'])
    expect(Object.hasOwn(flatConn, 'serviceRequestSteps')).toBe(false)
    expect(patchConnectorConnection(flatConn, 'CONN_LabelGatewayV2')).toEqual([])

    const flatMethod = applyWirePatches(flatConn, patchConnectorHttpMethod(flatConn, 'PUT'))
    expect(diffWireTrees(flatConn, flatMethod).map((d) => d.path)).toEqual(['httpMethod'])
    expect(patchConnectorHttpMethod(flatMethod, 'PUT')).toEqual([])

    const flatPath = applyWirePatches(
      flatMethod,
      patchConnectorPathing(flatMethod, '/api/v2/labels/print'),
    )
    expect(diffWireTrees(flatMethod, flatPath).map((d) => d.path)).toEqual(['endpointPath'])
    expect(patchConnectorPathing(flatPath, '/api/v2/labels/print')).toEqual([])

    const flatBody = applyWirePatches(
      flatPath,
      patchConnectorBodyMode(flatPath, 'json', '{"workOrder":"WO-42"}'),
    )
    expect(diffWireTrees(flatPath, flatBody).map((d) => d.path)).toEqual(['bodyTemplate'])
    expect(Object.hasOwn(flatBody, 'serviceRequestSteps')).toBe(false)
    expect(Object.hasOwn(flatBody, 'jsoncontentBody')).toBe(false)
    expect(patchConnectorBodyMode(flatBody, 'json', '{"workOrder":"WO-42"}')).toEqual([])

    // Flat uri alias edits uri in place
    const flatUri: Record<string, unknown> = { connectorType: 'rest', uri: '/old' }
    const flatUriNext = applyWirePatches(flatUri, patchConnectorPathing(flatUri, '/new'))
    expect(diffWireTrees(flatUri, flatUriNext).map((d) => d.path)).toEqual(['uri'])
    expect(Object.hasOwn(flatUriNext, 'serviceRequestSteps')).toBe(false)

    // 2. Nested Sample 25/26 edits serviceRequestSteps[0].connectorRequest.* with zero flat shadow keys
    const rest = sample25RestFixture()
    const restConn = applyWirePatches(rest, patchConnectorConnection(rest, 'CONN_EXT_V2', false))
    expect(diffWireTrees(rest, restConn).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].connectorRequest.connectionKey',
      'serviceRequestSteps[0].connectorRequest.useConnectionSecurity',
    ])
    expect(patchConnectorConnection(restConn, 'CONN_EXT_V2', false)).toEqual([])
    assertNoFlatShadowKeys(restConn)

    const restMethod = applyWirePatches(restConn, patchConnectorHttpMethod(restConn, 'PATCH'))
    expect(diffWireTrees(restConn, restMethod).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].connectorRequest.httpMethod',
    ])
    expect(patchConnectorHttpMethod(restMethod, 'PATCH')).toEqual([])

    const restPath = applyWirePatches(
      restMethod,
      patchConnectorPathing(restMethod, {
        endpointPath: '/v2/ship',
        appendPath: '/confirm',
        segment: { op: 'insert', row: { value: 'confirm', literal: true } },
      }),
    )
    expect(
      readWirePath(restPath, ['serviceRequestSteps', 0, 'connectorRequest', 'endpoint']).value,
    ).toBe('/v2/ship')
    expect(
      readWirePath(restPath, ['serviceRequestSteps', 0, 'connectorRequest', 'appendPath']).value,
    ).toBe('/confirm')
    expect(readConnectorEditorModel(restPath).pathing).toHaveLength(3)
    assertNoFlatShadowKeys(restPath)

    const restParams = applyWirePatches(
      restPath,
      patchConnectorParameters(restPath, { op: 'update', index: 0, patch: { value: 'JDV920' } }),
    )
    expect(diffWireTrees(restPath, restParams).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].connectorRequest.parameters[0].value',
    ])
    expect(
      patchConnectorParameters(restParams, { op: 'update', index: 0, patch: { value: 'JDV920' } }),
    ).toEqual([])

    // Masked headers stay untouched unless explicitly replaced with a new non-masked value
    expect(
      patchConnectorHeaders(restParams, {
        op: 'update',
        index: 1,
        patch: { value: MASKED_SERVER_SECRET_LABEL },
      }),
    ).toEqual([])
    expect(
      patchConnectorHeaders(restParams, {
        op: 'update',
        index: 1,
        patch: { value: '********' },
      }),
    ).toEqual([])
    const restHeaderKeyOnly = applyWirePatches(
      restParams,
      patchConnectorHeaders(restParams, {
        op: 'update',
        index: 1,
        patch: { key: 'X-Auth', value: MASKED_SERVER_SECRET_LABEL },
      }),
    )
    expect(diffWireTrees(restParams, restHeaderKeyOnly).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].connectorRequest.headers[1].key',
    ])
    expect(
      readWirePath(restHeaderKeyOnly, [
        'serviceRequestSteps',
        0,
        'connectorRequest',
        'headers',
        1,
        'value',
      ]).value,
    ).toBe('********')

    // Explicit replacement of a masked header updates value cleanly
    const restHeaderReplaced = applyWirePatches(
      restHeaderKeyOnly,
      patchConnectorHeaders(restHeaderKeyOnly, {
        op: 'update',
        index: 1,
        patch: { value: 'Bearer new-secret-token' },
      }),
    )
    expect(diffWireTrees(restHeaderKeyOnly, restHeaderReplaced).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].connectorRequest.headers[1].value',
    ])

    // Body mode switching on nested REST clears conflicting body key and writes target key
    const restTextBody = applyWirePatches(
      restHeaderReplaced,
      patchConnectorBodyMode(restHeaderReplaced, 'text', 'plain payload'),
    )
    expect(
      readWirePath(restTextBody, ['serviceRequestSteps', 0, 'connectorRequest', 'jsoncontentBody'])
        .present,
    ).toBe(false)
    expect(
      readWirePath(restTextBody, ['serviceRequestSteps', 0, 'connectorRequest', 'messageBody'])
        .value,
    ).toBe('plain payload')
    expect(patchConnectorBodyMode(restTextBody, 'text', 'plain payload')).toEqual([])

    const restFileBody = applyWirePatches(
      restTextBody,
      patchConnectorBodyMode(restTextBody, 'file', 'label.pdf'),
    )
    expect(readConnectorEditorModel(restFileBody).bodyMode).toBe('file')
    expect(readConnectorEditorModel(restFileBody).binaryBody).toBe('label.pdf')

    const restMultiBody = applyWirePatches(
      restFileBody,
      patchConnectorBodyMode(restFileBody, 'multipart', [{ name: 'file', value: 'doc.pdf' }]),
    )
    expect(readConnectorEditorModel(restMultiBody).bodyMode).toBe('multipart')
    expect(readConnectorEditorModel(restMultiBody).multipartParts).toHaveLength(1)

    const restNoneBody = applyWirePatches(
      restMultiBody,
      patchConnectorBodyMode(restMultiBody, 'none'),
    )
    expect(readConnectorEditorModel(restNoneBody).bodyMode).toBe('none')
    expect(patchConnectorBodyMode(restNoneBody, 'none')).toEqual([])

    // Outputs, response options, response script
    const restOut = applyWirePatches(
      restNoneBody,
      patchConnectorOutputs(restNoneBody, {
        op: 'insert',
        row: { output: 'trackingNo', variableName: 'TrackingNo', headerColumn: '' },
      }),
    )
    expect(readConnectorEditorModel(restOut).outputs).toHaveLength(2)

    const restRespOpts = applyWirePatches(
      restOut,
      patchConnectorResponseOptions(restOut, {
        includeResponseStatus: false,
        outputToFile: true,
        fileOutputKeepTempFiles: true,
        fileOutputOverwriteFile: false,
      }),
    )
    expect(diffWireTrees(restOut, restRespOpts).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].connectorRequest.includeResponseStatus',
      'serviceRequestSteps[0].connectorRequest.outputToFile',
      'serviceRequestSteps[0].connectorRequest.fileOutputKeepTempFiles',
      'serviceRequestSteps[0].connectorRequest.fileOutputOverwriteFile',
    ])
    expect(
      patchConnectorResponseOptions(restRespOpts, {
        includeResponseStatus: false,
        outputToFile: true,
        fileOutputKeepTempFiles: true,
        fileOutputOverwriteFile: false,
      }),
    ).toEqual([])

    const restScript = applyWirePatches(
      restRespOpts,
      patchConnectorResponseScript(restRespOpts, {
        scriptLanguage: 'jruby',
        groovyScript: 'return [ok: true]',
        arrayColumns: { op: 'update', index: 0, patch: { variableName: 'LineRows' } },
      }),
    )
    expect(diffWireTrees(restRespOpts, restScript).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].connectorRequest.scriptLanguage',
      'serviceRequestSteps[0].connectorRequest.groovyScript',
      'serviceRequestSteps[0].connectorRequest.arrayColumns[0].variableName',
    ])
    assertNoFlatShadowKeys(restScript)

    // Low-level patchConnectorField / ArrayRow / InsertRow / DeleteRow & unverified path refusal
    expect(patchConnectorField(rest, 'connectionType', 'FTP')).toEqual([])
    expect(patchConnectorField(rest, 'endpointType', 'NTFN')).toEqual([])
    expect(patchConnectorField(rest, 'connectorType', 'ftp')).toEqual([])
    expect(patchConnectorField(flat, 'connectorType', 'ftp')).toEqual([])

    // Opaque rows preserved byte-for-byte
    const opaque: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'connectorRequest',
          connectorRequest: {
            connectionKey: 'CONN_EXT',
            connectionType: 'REST',
            vendorKey: { keep: 1 },
            parameters: [null, { key: 'a', value: '1', vendorRow: true }, 'opaque-token'],
          },
        },
      ],
    }
    const opEdited = applyWirePatches(
      opaque,
      patchConnectorArrayRow(opaque, 'parameters', 0, { value: '2' }),
    )
    expect(diffWireTrees(opaque, opEdited).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].connectorRequest.parameters[1].value',
    ])
    expect(
      readWirePath(opEdited, ['serviceRequestSteps', 0, 'connectorRequest', 'parameters', 0]).value,
    ).toBeNull()
    expect(
      readWirePath(opEdited, ['serviceRequestSteps', 0, 'connectorRequest', 'parameters', 2]).value,
    ).toBe('opaque-token')
    expect(
      readWirePath(opEdited, ['serviceRequestSteps', 0, 'connectorRequest', 'vendorKey', 'keep'])
        .value,
    ).toBe(1)

    const opInserted = applyWirePatches(
      opaque,
      patchConnectorInsertRow(opaque, 'parameters', { key: 'b', value: '3' }, 0),
    )
    expect(
      readWirePath(opInserted, ['serviceRequestSteps', 0, 'connectorRequest', 'parameters', 0])
        .value,
    ).toBeNull()
    expect(
      readWirePath(opInserted, [
        'serviceRequestSteps',
        0,
        'connectorRequest',
        'parameters',
        1,
        'key',
      ]).value,
    ).toBe('b')

    const opDeleted = applyWirePatches(opaque, patchConnectorDeleteRow(opaque, 'parameters', 0))
    expect(
      readWirePath(opDeleted, ['serviceRequestSteps', 0, 'connectorRequest', 'parameters']).value,
    ).toEqual([null, 'opaque-token'])

    // 3. Empty {} seeds serviceRequestSteps[0].connectorRequest cleanly
    const seeded = applyWirePatches({}, patchConnectorConnection({}, 'CONN_NEW'))
    expect(seeded).toEqual({
      serviceRequestSteps: [
        {
          type: 'connectorRequest',
          connectorRequest: { connectionKey: 'CONN_NEW' },
        },
      ],
    })
    const seededHttp = applyWirePatches({}, patchConnectorHttpMethod({}, 'GET'))
    expect(seededHttp).toEqual({
      serviceRequestSteps: [
        {
          type: 'connectorRequest',
          connectorRequest: { httpMethod: 'GET' },
        },
      ],
    })
    const seededParam = applyWirePatches(
      {},
      patchConnectorInsertRow({}, 'parameters', { key: 'k', value: 'v' }),
    )
    expect(seededParam).toEqual({
      serviceRequestSteps: [
        {
          type: 'connectorRequest',
          connectorRequest: { parameters: [{ key: 'k', value: 'v' }] },
        },
      ],
    })
  })

  it('AT3: reads/patches FTP/SFTP and Database connectors and classifies SQL fail-closed (read vs mutates)', () => {
    // FTP/SFTP
    const ftpRaw = ftpFixture()
    const ftp = readConnectorEditorModel(ftpRaw)
    expect(ftp.mode).toBe('ftp')
    expect(ftp.ftpType).toBe('SFTP')
    expect(ftp.ftpSend).toBe(true)
    expect(ftp.ftpAction).toBe('send')
    expect(ftp.sourceFileName).toBe('outbound/orders.csv')
    expect(ftp.targetFileName).toBe('/incoming/orders.csv')
    expect(ftp.useTempLocation).toBe(true)
    expect(ftp.removeFile).toBe(false)
    expect(ftp.csvHeaders).toBe(true)

    expect(patchConnectorFtpAction(ftpRaw, 'send')).toEqual([])
    const ftpRecv = applyWirePatches(ftpRaw, patchConnectorFtpAction(ftpRaw, 'receive'))
    expect(readConnectorEditorModel(ftpRecv).ftpAction).toBe('receive')
    expect(readConnectorEditorModel(ftpRecv).ftpSend).toBe(false)
    expect(readConnectorEditorModel(ftpRecv).ftpType).toBe('SFTP')

    const ftpList = applyWirePatches(ftpRecv, patchConnectorFtpAction(ftpRecv, 'list'))
    expect(readConnectorEditorModel(ftpList).ftpAction).toBe('list')
    expect(readConnectorEditorModel(ftpList).ftpType).toBe('LIST')

    const ftpEdited = applyWirePatches(ftpRaw, patchConnectorField(ftpRaw, 'removeFile', true))
    expect(diffWireTrees(ftpRaw, ftpEdited).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].connectorRequest.removeFile',
    ])

    // Database mode
    const dbReadRaw = databaseFixture(
      "WITH active AS (SELECT ABAN8, ABALPH FROM F0101 WHERE ABAT1 = 'C') SELECT * FROM active",
    )
    const dbRead = readConnectorEditorModel(dbReadRaw)
    expect(dbRead.mode).toBe('database')
    expect(dbRead.statementClassification).toBe('read')
    expect(dbRead.parameters).toHaveLength(2)
    expect(dbRead.resultColumns).toHaveLength(1)
    expect(dbRead.resultColumns[0]).toMatchObject({
      output: 'ABAN8',
      variableName: 'AddressNumber',
      headerColumn: 'N',
    })

    const dbWriteRaw = databaseFixture('UPDATE F0101 SET ABALPH = ? WHERE ABAN8 = ?')
    expect(readConnectorEditorModel(dbWriteRaw).statementClassification).toBe('mutates')

    // Fail-closed SQL classifier tests
    expect(classifyDatabaseStatement('SELECT * FROM F0101')).toBe('read')
    expect(
      classifyDatabaseStatement("  select ABAN8, ABALPH from F0101 where ABAT1 = 'DELETE';  "),
    ).toBe('read')
    expect(classifyDatabaseStatement('-- lead comment\n/* block */ SELECT 1 FROM DUAL')).toBe(
      'read',
    )
    expect(
      classifyDatabaseStatement(
        'WITH cte AS (SELECT ABAN8 FROM F0101) SELECT ABAN8 FROM cte ORDER BY ABAN8',
      ),
    ).toBe('read')
    expect(
      classifyDatabaseStatement(
        'WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM nums WHERE n < 5) SELECT n FROM nums',
      ),
    ).toBe('read')

    // Mutating, multi-statement, empty, and ambiguous SQL all fail closed as 'mutates'
    for (const sql of [
      '',
      '   ',
      'INSERT INTO F0101 (ABAN8) VALUES (1)',
      "UPDATE F0101 SET ABALPH = 'X'",
      'DELETE FROM F0101 WHERE ABAN8 = 1',
      "MERGE INTO F0101 USING F0101_STAGE ON (1=1) WHEN MATCHED THEN UPDATE SET ABALPH = 'X'",
      'DROP TABLE F0101',
      'ALTER TABLE F0101 ADD COL1 VARCHAR(10)',
      'EXEC sp_rebuild_index',
      'EXECUTE my_proc',
      'CALL my_proc()',
      'TRUNCATE TABLE F0101',
      'SELECT * FROM F0101; DELETE FROM F0101',
      'SELECT * INTO temp_tbl FROM F0101',
      'SELECT * FROM F0101 FOR UPDATE',
      'WITH x AS (DELETE FROM F0101 RETURNING *) SELECT * FROM x',
      'WITH x AS (SELECT 1)',
      "SELECT * FROM F0101 WHERE ABALPH = 'unclosed",
      '/* unclosed comment SELECT 1',
      'EXPLAIN SELECT 1',
      'SHOW TABLES',
    ]) {
      expect(classifyDatabaseStatement(sql), `expected mutates for: ${sql}`).toBe('mutates')
    }
  })

  it('AT4: plans destructive Connector mode switches with plain-language confirmation summary and never patches unverified connectionType or endpointType', () => {
    expect(CONNECTOR_MODE_LABELS).toEqual({
      orchestration: 'Orchestration',
      rest: 'REST service',
      openApi: 'OpenAPI service',
      database: 'Database',
      ftp: 'File server',
    })

    // Populated REST -> File server
    const rest = sample25RestFixture()
    const restToFtp = planConnectorModeSwitch(rest, 'ftp')
    expect(restToFtp.currentMode).toBe('rest')
    expect(restToFtp.nextMode).toBe('ftp')
    expect(restToFtp.currentLabel).toBe('REST service')
    expect(restToFtp.nextLabel).toBe('File server')
    expect(restToFtp.needsConfirmation).toBe(true)
    expect(restToFtp.discardSummary).toContain('REST settings')
    expect(restToFtp.discardSummary).toContain('will be removed')
    expect(restToFtp.patches.length).toBeGreaterThan(0)
    // Never patches unverified connectionType / endpointType / connectorType
    for (const p of restToFtp.patches) {
      const joined = p.path.map(String).join('.')
      expect(joined).not.toMatch(/connectionType|endpointType|connectorType/)
    }
    const afterRestToFtp = applyWirePatches(rest, restToFtp.patches)
    expect(
      readWirePath(afterRestToFtp, ['serviceRequestSteps', 0, 'connectorRequest', 'connectionType'])
        .value,
    ).toBe('REST')
    expect(
      readWirePath(afterRestToFtp, ['serviceRequestSteps', 0, 'connectorRequest', 'httpMethod'])
        .present,
    ).toBe(false)
    expect(
      readWirePath(afterRestToFtp, ['serviceRequestSteps', 0, 'connectorRequest', 'headers'])
        .present,
    ).toBe(false)

    // Populated File server -> REST
    const ftp = ftpFixture()
    const ftpToRest = planConnectorModeSwitch(ftp, 'rest')
    expect(ftpToRest.currentMode).toBe('ftp')
    expect(ftpToRest.nextMode).toBe('rest')
    expect(ftpToRest.currentLabel).toBe('File server')
    expect(ftpToRest.nextLabel).toBe('REST service')
    expect(ftpToRest.needsConfirmation).toBe(true)
    expect(ftpToRest.discardSummary).toContain('File server settings')
    expect(ftpToRest.discardSummary).toContain('will be removed')
    for (const p of ftpToRest.patches) {
      const joined = p.path.map(String).join('.')
      expect(joined).not.toMatch(/connectionType|endpointType|connectorType/)
    }
    const afterFtpToRest = applyWirePatches(ftp, ftpToRest.patches)
    expect(
      readWirePath(afterFtpToRest, ['serviceRequestSteps', 0, 'connectorRequest', 'connectionType'])
        .value,
    ).toBe('FTP')
    expect(
      readWirePath(afterFtpToRest, ['serviceRequestSteps', 0, 'connectorRequest', 'sourceFileName'])
        .present,
    ).toBe(false)

    // Populated Database -> Orchestration
    const db = databaseFixture('SELECT 1 FROM F0101')
    const dbToOrch = planConnectorModeSwitch(db, 'orchestration')
    expect(dbToOrch.needsConfirmation).toBe(true)
    expect(dbToOrch.discardSummary).toContain('Database settings')

    // Populated Orchestration -> REST
    const orch = sample8OrchFixture()
    const orchToRest = planConnectorModeSwitch(orch, 'rest')
    expect(orchToRest.needsConfirmation).toBe(true)
    expect(orchToRest.discardSummary).toContain('Orchestration settings')
    for (const p of orchToRest.patches) {
      const joined = p.path.map(String).join('.')
      expect(joined).not.toMatch(/connectionType|endpointType|connectorType/)
    }

    // Empty connector switching modes does NOT require confirmation
    const emptyPlan = planConnectorModeSwitch({}, 'ftp')
    expect(emptyPlan.needsConfirmation).toBe(false)
    expect(emptyPlan.discardSummary).toBe('')
    expect(emptyPlan.patches).toEqual([])

    // Same-mode switch is a no-op
    const sameMode = planConnectorModeSwitch(rest, 'rest')
    expect(sameMode.needsConfirmation).toBe(false)
    expect(sameMode.discardSummary).toBe('')
    expect(sameMode.patches).toEqual([])
  })

  it('AT5: covers edge shapes (move rows, pathExt alias, flat FTP/DB, OpenAPI->REST switch, malformed containers, opaque rows in mode switches, and bodyMode/FTP fallbacks)', () => {
    // Move rows and out-of-range guards
    const rest = sample25RestFixture()
    const twoParams = applyWirePatches(
      rest,
      patchConnectorParameters(rest, { op: 'insert', row: { key: 'lang', value: 'EN' } }),
    )
    const moved = applyWirePatches(
      twoParams,
      patchConnectorParameters(twoParams, { op: 'move', fromIndex: 1, toIndex: 0 }),
    )
    expect(readConnectorEditorModel(moved).parameters.map((p) => p.name)).toEqual(['lang', 'env'])
    expect(patchConnectorParameters(moved, { op: 'move', fromIndex: 0, toIndex: 0 })).toEqual([])
    expect(patchConnectorParameters(moved, { op: 'move', fromIndex: 0, toIndex: 99 })).toEqual([])
    expect(patchConnectorArrayRow(moved, 'parameters', 99, { value: 'x' })).toEqual([])
    expect(patchConnectorDeleteRow(moved, 'parameters', 99)).toEqual([])

    // pathExt alias preserved in place
    const pathExtDoc: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'connectorRequest',
          connectorRequest: { connectionType: 'REST', pathExt: '/v1' },
        },
      ],
    }
    expect(readConnectorEditorModel(pathExtDoc).appendPath).toBe('/v1')
    const pathExtNext = applyWirePatches(
      pathExtDoc,
      patchConnectorPathing(pathExtDoc, { appendPath: '/v2' }),
    )
    expect(diffWireTrees(pathExtDoc, pathExtNext).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].connectorRequest.pathExt',
    ])
    const pathExtCleared = applyWirePatches(
      pathExtNext,
      patchConnectorPathing(pathExtNext, { appendPath: '' }),
    )
    expect(
      readWirePath(pathExtCleared, ['serviceRequestSteps', 0, 'connectorRequest', 'pathExt'])
        .present,
    ).toBe(false)

    // Flat FTP & flat DB inferred without serviceRequestSteps fabrication
    const flatFtp: Record<string, unknown> = { ftpType: 'RECEIVE', sourceFileName: 'a.csv' }
    expect(readConnectorEditorModel(flatFtp).mode).toBe('ftp')
    expect(readConnectorEditorModel(flatFtp).isFlat).toBe(true)
    expect(readConnectorEditorModel(flatFtp).ftpAction).toBe('receive')
    const flatFtpSend = applyWirePatches(flatFtp, patchConnectorFtpAction(flatFtp, 'send'))
    expect(flatFtpSend['send']).toBe(true)
    expect(flatFtpSend['ftpType']).toBe('SEND')
    expect(Object.hasOwn(flatFtpSend, 'serviceRequestSteps')).toBe(false)

    const flatDb: Record<string, unknown> = { statement: 'SELECT 1 FROM DUAL' }
    expect(readConnectorEditorModel(flatDb).mode).toBe('database')
    expect(readConnectorEditorModel(flatDb).isFlat).toBe(true)
    expect(readConnectorEditorModel(flatDb).statementClassification).toBe('read')

    // OpenAPI -> REST discards only OpenAPI definition/operation; REST -> OpenAPI carries over
    const oa = openApiFixture()
    const oaToRest = planConnectorModeSwitch(oa, 'rest')
    expect(oaToRest.needsConfirmation).toBe(true)
    expect(oaToRest.discardSummary).toBe('OpenAPI settings will be removed')
    const afterOaToRest = applyWirePatches(oa, oaToRest.patches)
    expect(
      readWirePath(afterOaToRest, [
        'serviceRequestSteps',
        0,
        'connectorRequest',
        'openApiDefinition',
      ]).present,
    ).toBe(false)
    expect(
      readWirePath(afterOaToRest, ['serviceRequestSteps', 0, 'connectorRequest', 'httpMethod'])
        .value,
    ).toBe('POST')
    expect(planConnectorModeSwitch(rest, 'openApi').needsConfirmation).toBe(false)

    // Mode switch preserves opaque non-record items inside arrays
    const opaqueSwitch: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'connectorRequest',
          connectorRequest: {
            connectionType: 'REST',
            headers: [null, { key: 'X-A', value: '1' }],
          },
        },
      ],
    }
    const opPlan = planConnectorModeSwitch(opaqueSwitch, 'ftp')
    expect(opPlan.needsConfirmation).toBe(true)
    const afterOpPlan = applyWirePatches(opaqueSwitch, opPlan.patches)
    expect(
      readWirePath(afterOpPlan, ['serviceRequestSteps', 0, 'connectorRequest', 'headers']).value,
    ).toEqual([null])

    // Malformed containers fail closed with []
    const malformed: Record<string, unknown> = { serviceRequestSteps: [null] }
    expect(patchConnectorConnection(malformed, 'CONN_X')).toEqual([])
    expect(patchConnectorInsertRow(malformed, 'headers', { key: 'A', value: '1' })).toEqual([])
    const badArr: Record<string, unknown> = {
      serviceRequestSteps: [{ type: 'connectorRequest', connectorRequest: { headers: 'bad' } }],
    }
    expect(patchConnectorInsertRow(badArr, 'headers', { key: 'A', value: '1' })).toEqual([])

    // Flat text bodyTemplate & body mode fallback without explicit val
    const flatText: Record<string, unknown> = {
      connectorType: 'rest',
      bodyTemplate: 'plain text body',
    }
    expect(readConnectorEditorModel(flatText).bodyMode).toBe('text')
    const flatCleared = applyWirePatches(flatText, patchConnectorBodyMode(flatText, 'none'))
    expect(Object.hasOwn(flatCleared, 'bodyTemplate')).toBe(false)

    // Response headers update & script clear
    const respHdr = applyWirePatches(
      rest,
      patchConnectorResponseOptions(rest, {
        responseHeaders: { op: 'insert', row: { output: 'ETag', variableName: 'Tag' } },
      }),
    )
    expect(readConnectorEditorModel(respHdr).responseHeaders).toHaveLength(2)
    const clearedScript = applyWirePatches(
      rest,
      patchConnectorResponseScript(rest, { scriptLanguage: '', groovyScript: '' }),
    )
    expect(
      readWirePath(clearedScript, ['serviceRequestSteps', 0, 'connectorRequest', 'scriptLanguage'])
        .present,
    ).toBe(false)
    expect(
      readWirePath(clearedScript, ['serviceRequestSteps', 0, 'connectorRequest', 'groovyScript'])
        .present,
    ).toBe(false)

    // Extra SQL edge cases: unbalanced parens in WITH, escaped quotes
    expect(classifyDatabaseStatement("SELECT * FROM F0101 WHERE ABALPH = 'O''Brien'")).toBe('read')
    expect(classifyDatabaseStatement('WITH a AS (SELECT 1)) SELECT * FROM a')).toBe('mutates')
    expect(classifyDatabaseStatement('WITH a AS ((SELECT 1) SELECT * FROM a')).toBe('mutates')
  })
})
