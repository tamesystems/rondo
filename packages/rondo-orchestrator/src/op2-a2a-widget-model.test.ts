import { describe, expect, it } from 'vite-plus/test'

import {
  applyWirePatches,
  diffWireTrees,
  formatWirePath,
  getFamilySchema,
  isWirePathEditable,
  schemaFieldPath,
} from './graph-ir.ts'
import {
  buildWidgetPreview,
  evaluateJetCapability,
  isJetWidgetType,
  listAvailableWidgetTypes,
  patchDeleteWidgetInputMapping,
  patchDeleteWidgetOutputField,
  patchInsertWidgetInputMapping,
  patchInsertWidgetOutputField,
  patchMoveWidgetInputMapping,
  patchMoveWidgetOutputField,
  patchWidgetField,
  patchWidgetInputMapping,
  patchWidgetOutputField,
  patchWidgetType,
  readWidgetEditorModel,
} from './widget-editor-model.ts'

function nativeWidgetFixture(): Record<string, unknown> {
  return {
    name: 'WDG_OpenOrders',
    widgetType: 'badge',
    orchestrationName: 'ORCH_CountOpenOrders',
    refreshIntervalSeconds: 60,
    title: 'Open sales orders',
    subtitle: 'Branch plant M30',
    inputMappings: [
      { name: 'BranchPlant', value: 'M30', defaultValue: 'M10', vendorHint: 'keep-me' },
      null,
      { input: 'OrderType', mappedValue: 'SO' },
    ],
    outputFields: [
      {
        field: 'openCount',
        label: 'Open orders',
        format: 'number',
        visible: true,
        customColor: '#0057b8',
      },
      'opaque-entry',
      { fieldName: 'totalAmount', displayLabel: 'Total value', format: 'currency', visible: false },
    ],
    productCode: '42',
    layoutMetadata: { columns: 2, pinned: true },
  }
}

describe('op2-a2a pure FamilySchema-resolved Widget Editor model with JET capability guard', () => {
  it('AT1: reads FamilySchema paths and data source bindings, patches native wire paths preserving unknown keys, and returns [] on no-ops', () => {
    const schema = getFamilySchema('widget')
    const raw = nativeWidgetFixture()
    const view = readWidgetEditorModel(raw)

    // FamilySchema path alignment
    expect(view.widgetTypePath).toEqual(
      schemaFieldPath(
        schema.fields.find((f) => f.id === 'widgetType')!,
        raw,
      ),
    )
    expect(view.orchestrationNamePath).toEqual(
      schemaFieldPath(
        schema.fields.find((f) => f.id === 'orchestrationName')!,
        raw,
      ),
    )
    expect(view.refreshIntervalSecondsPath).toEqual(
      schemaFieldPath(
        schema.fields.find((f) => f.id === 'refreshIntervalSeconds')!,
        raw,
      ),
    )
    expect(view.editableFlags).toEqual({
      widgetType: isWirePathEditable('widget', formatWirePath(view.widgetTypePath)),
      orchestrationName: isWirePathEditable('widget', formatWirePath(view.orchestrationNamePath)),
      refreshIntervalSeconds: isWirePathEditable(
        'widget',
        formatWirePath(view.refreshIntervalSecondsPath),
      ),
    })

    // Decoded values and bindings
    expect(view.widgetType).toBe('badge')
    expect(view.orchestrationName).toBe('ORCH_CountOpenOrders')
    expect(view.refreshIntervalSeconds).toBe(60)
    expect(view.title).toBe('Open sales orders')
    expect(view.subtitle).toBe('Branch plant M30')
    expect(view.dataSource).toEqual({
      kind: 'orchestration',
      kindPath: ['dataSourceType'],
      name: 'ORCH_CountOpenOrders',
      namePath: ['orchestrationName'],
    })
    expect(view.inputMappings).toEqual([
      {
        index: 0,
        rawIndex: 0,
        wirePath: ['inputMappings', 0],
        inputName: 'BranchPlant',
        value: 'M30',
        defaultValue: 'M10',
      },
      {
        index: 1,
        rawIndex: 2,
        wirePath: ['inputMappings', 2],
        inputName: 'OrderType',
        value: 'SO',
        defaultValue: '',
      },
    ])
    expect(view.outputFields).toEqual([
      {
        index: 0,
        rawIndex: 0,
        wirePath: ['outputFields', 0],
        fieldName: 'openCount',
        label: 'Open orders',
        format: 'number',
        visible: true,
      },
      {
        index: 1,
        rawIndex: 2,
        wirePath: ['outputFields', 2],
        fieldName: 'totalAmount',
        label: 'Total value',
        format: 'currency',
        visible: false,
      },
    ])

    // No-op edits return []
    expect(patchWidgetField(raw, 'widgetType', 'badge')).toEqual([])
    expect(patchWidgetField(raw, 'orchestrationName', 'ORCH_CountOpenOrders')).toEqual([])
    expect(patchWidgetField(raw, 'refreshIntervalSeconds', 60)).toEqual([])
    expect(patchWidgetField(raw, 'title', 'Open sales orders')).toEqual([])
    expect(patchWidgetField(raw, 'subtitle', 'Branch plant M30')).toEqual([])
    expect(patchWidgetField(raw, 'dataSourceName', 'ORCH_CountOpenOrders')).toEqual([])
    expect(patchWidgetInputMapping(raw, 0, 'inputName', 'BranchPlant')).toEqual([])
    expect(patchWidgetInputMapping(raw, 0, 'value', 'M30')).toEqual([])
    expect(patchWidgetInputMapping(raw, 0, 'defaultValue', 'M10')).toEqual([])
    expect(patchWidgetOutputField(raw, 0, 'fieldName', 'openCount')).toEqual([])
    expect(patchWidgetOutputField(raw, 0, 'label', 'Open orders')).toEqual([])
    expect(patchWidgetOutputField(raw, 0, 'format', 'number')).toEqual([])
    expect(patchWidgetOutputField(raw, 0, 'visible', true)).toEqual([])
    expect(patchMoveWidgetInputMapping(raw, 0, 0)).toEqual([])
    expect(patchMoveWidgetOutputField(raw, 0, 0)).toEqual([])
    expect(diffWireTrees(raw, applyWirePatches(raw, []))).toEqual([])

    // Surgical edits target native wire paths without shadow keys
    const pType = patchWidgetField(raw, 'widgetType', 'meter')
    expect(pType).toEqual([{ op: 'set', path: ['widgetType'], value: 'meter' }])
    let cur = applyWirePatches(raw, pType)

    const pOrch = patchWidgetField(cur, 'orchestrationName', 'ORCH_OrderMetrics')
    expect(pOrch).toEqual([{ op: 'set', path: ['orchestrationName'], value: 'ORCH_OrderMetrics' }])
    cur = applyWirePatches(cur, pOrch)

    const pRefresh = patchWidgetField(cur, 'refreshIntervalSeconds', 120)
    expect(pRefresh).toEqual([{ op: 'set', path: ['refreshIntervalSeconds'], value: 120 }])
    cur = applyWirePatches(cur, pRefresh)

    // Reject negative / NaN refresh intervals
    expect(patchWidgetField(cur, 'refreshIntervalSeconds', -5)).toEqual([])
    expect(patchWidgetField(cur, 'refreshIntervalSeconds', Number.NaN)).toEqual([])

    // Allow 0 (manual refresh) and clearing
    cur = applyWirePatches(cur, patchWidgetField(cur, 'refreshIntervalSeconds', 0))
    expect(readWidgetEditorModel(cur).refreshIntervalSeconds).toBe(0)

    // Edit title & subtitle
    cur = applyWirePatches(cur, patchWidgetField(cur, 'title', 'Backlog count'))
    cur = applyWirePatches(cur, patchWidgetField(cur, 'subtitle', 'All plants'))
    expect(cur['title']).toBe('Backlog count')
    expect(cur['subtitle']).toBe('All plants')

    // Patch input mappings preserving existing key spelling (input/mappedValue vs name/value) & opaque slots
    const pIn0 = patchWidgetInputMapping(cur, 0, 'value', 'M31')
    expect(pIn0).toEqual([{ op: 'set', path: ['inputMappings', 0, 'value'], value: 'M31' }])
    cur = applyWirePatches(cur, pIn0)

    const pIn1 = patchWidgetInputMapping(cur, 1, 'value', 'S4')
    expect(pIn1).toEqual([{ op: 'set', path: ['inputMappings', 2, 'mappedValue'], value: 'S4' }])
    cur = applyWirePatches(cur, pIn1)

    // Insert, move, delete input mappings while keeping null opaque slot intact
    cur = applyWirePatches(
      cur,
      patchInsertWidgetInputMapping(cur, { inputName: 'Company', value: '00001' }),
    )
    expect(readWidgetEditorModel(cur).inputMappings.map((r) => r.inputName)).toEqual([
      'BranchPlant',
      'OrderType',
      'Company',
    ])
    cur = applyWirePatches(cur, patchMoveWidgetInputMapping(cur, 2, 0))
    expect(readWidgetEditorModel(cur).inputMappings.map((r) => r.inputName)).toEqual([
      'Company',
      'BranchPlant',
      'OrderType',
    ])
    cur = applyWirePatches(cur, patchDeleteWidgetInputMapping(cur, 0))
    expect(readWidgetEditorModel(cur).inputMappings.map((r) => r.inputName)).toEqual([
      'BranchPlant',
      'OrderType',
    ])
    expect(cur['inputMappings']).toContain(null)

    // Patch output fields preserving existing key spelling (field/label vs fieldName/displayLabel) & unknown keys
    const pOut0 = patchWidgetOutputField(cur, 0, 'label', 'Active orders')
    expect(pOut0).toEqual([
      { op: 'set', path: ['outputFields', 0, 'label'], value: 'Active orders' },
    ])
    cur = applyWirePatches(cur, pOut0)

    const pOut1 = patchWidgetOutputField(cur, 1, 'label', 'Order total')
    expect(pOut1).toEqual([
      { op: 'set', path: ['outputFields', 2, 'displayLabel'], value: 'Order total' },
    ])
    cur = applyWirePatches(cur, pOut1)

    const pOutVis = patchWidgetOutputField(cur, 1, 'visible', true)
    expect(pOutVis).toEqual([{ op: 'set', path: ['outputFields', 2, 'visible'], value: true }])
    cur = applyWirePatches(cur, pOutVis)

    // Insert, move, delete output fields while keeping opaque string slot intact
    cur = applyWirePatches(
      cur,
      patchInsertWidgetOutputField(cur, { fieldName: 'lateCount', label: 'Late', visible: true }),
    )
    cur = applyWirePatches(cur, patchMoveWidgetOutputField(cur, 2, 0))
    expect(readWidgetEditorModel(cur).outputFields.map((r) => r.fieldName)).toEqual([
      'lateCount',
      'openCount',
      'totalAmount',
    ])
    cur = applyWirePatches(cur, patchDeleteWidgetOutputField(cur, 0))
    expect(readWidgetEditorModel(cur).outputFields.map((r) => r.fieldName)).toEqual([
      'openCount',
      'totalAmount',
    ])
    expect(cur['outputFields']).toContain('opaque-entry')

    // Unknown wire keys at root and nested rows remain untouched, and no shadow keys were created
    expect(cur['productCode']).toBe('42')
    expect(cur['layoutMetadata']).toEqual({ columns: 2, pinned: true })
    expect(cur['name']).toBe('WDG_OpenOrders')
    expect((cur['inputMappings'] as Record<string, unknown>[])[0]?.['vendorHint']).toBe('keep-me')
    expect((cur['outputFields'] as Record<string, unknown>[])[0]?.['customColor']).toBe('#0057b8')
    expect(Object.hasOwn(cur, 'dataSourceName')).toBe(false)
    expect(Object.hasOwn(cur, 'dataSourceType')).toBe(false)

    // Watchlist & data request data source bindings work with zero shadow writes
    const watchlistRaw: Record<string, unknown> = {
      widgetType: 'badge',
      dataSourceType: 'watchlist',
      dataSourceName: 'WL_PastDue',
      extraFlag: true,
    }
    const wlView = readWidgetEditorModel(watchlistRaw)
    expect(wlView.dataSource).toEqual({
      kind: 'watchlist',
      kindPath: ['dataSourceType'],
      name: 'WL_PastDue',
      namePath: ['dataSourceName'],
    })
    const wlPatched = applyWirePatches(
      watchlistRaw,
      patchWidgetField(watchlistRaw, 'dataSourceName', 'WL_OverdueShipments'),
    )
    expect(wlPatched).toEqual({
      widgetType: 'badge',
      dataSourceType: 'watchlist',
      dataSourceName: 'WL_OverdueShipments',
      extraFlag: true,
    })
    expect(Object.hasOwn(wlPatched, 'orchestrationName')).toBe(false)

    // Data request native key spelling
    const dreqRaw: Record<string, unknown> = {
      widgetType: 'table',
      dataSourceType: 'data_request',
      dataRequestName: 'DREQ_Inventory',
    }
    expect(readWidgetEditorModel(dreqRaw).dataSource).toEqual({
      kind: 'data_request',
      kindPath: ['dataSourceType'],
      name: 'DREQ_Inventory',
      namePath: ['dataRequestName'],
    })
    const dreqPatched = applyWirePatches(
      dreqRaw,
      patchWidgetField(dreqRaw, 'dataSourceName', 'DREQ_Stock'),
    )
    expect(dreqPatched['dataRequestName']).toBe('DREQ_Stock')
    expect(Object.hasOwn(dreqPatched, 'dataSourceName')).toBe(false)

    // Service & nested dataSource bindings, empty {} snapshot, clears, and corrupt containers
    const svcRaw: Record<string, unknown> = {
      widgetType: 'text',
      dataSourceType: 'service',
      serviceName: 'SVC_Inventory',
    }
    expect(readWidgetEditorModel(svcRaw).dataSource).toEqual({
      kind: 'service',
      kindPath: ['dataSourceType'],
      name: 'SVC_Inventory',
      namePath: ['serviceName'],
    })
    expect(patchWidgetField(svcRaw, 'dataSourceName', 'SVC_Orders')).toEqual([
      { op: 'set', path: ['serviceName'], value: 'SVC_Orders' },
    ])
    expect(patchWidgetField(svcRaw, 'dataSourceType', 'invalid' as 'service')).toEqual([])
    expect(patchWidgetField(svcRaw, 'dataSourceType', 'watchlist')).toEqual([
      { op: 'set', path: ['dataSourceType'], value: 'watchlist' },
    ])

    const nestedRaw: Record<string, unknown> = {
      widgetType: 'chart',
      dataSource: {
        type: 'watchlist',
        name: 'WL_Backlog',
        inputMappings: [{ name: 'MCU', value: 'M30' }],
        outputFields: [{ field: 'cnt', label: 'Count' }],
      },
    }
    const nestedView = readWidgetEditorModel(nestedRaw)
    expect(nestedView.dataSource).toEqual({
      kind: 'watchlist',
      kindPath: ['dataSource', 'type'],
      name: 'WL_Backlog',
      namePath: ['dataSource', 'name'],
    })
    expect(nestedView.inputMappingsPath).toEqual(['dataSource', 'inputMappings'])
    expect(nestedView.outputFieldsPath).toEqual(['dataSource', 'outputFields'])
    expect(patchWidgetField(nestedRaw, 'dataSourceName', 'WL_Urgent')).toEqual([
      { op: 'set', path: ['dataSource', 'name'], value: 'WL_Urgent' },
    ])
    expect(patchWidgetInputMapping(nestedRaw, 0, 'value', 'M31')).toEqual([
      { op: 'set', path: ['dataSource', 'inputMappings', 0, 'value'], value: 'M31' },
    ])
    expect(patchWidgetOutputField(nestedRaw, 0, 'label', 'Open')).toEqual([
      { op: 'set', path: ['dataSource', 'outputFields', 0, 'label'], value: 'Open' },
    ])

    // Empty snapshot clears return [] and inserts write native root arrays
    expect(patchWidgetField({}, 'title', '')).toEqual([])
    expect(patchWidgetField({}, 'title', undefined)).toEqual([])
    expect(patchWidgetField({}, 'orchestrationName', '')).toEqual([])
    expect(patchWidgetField({}, 'orchestrationName', undefined)).toEqual([])
    expect(patchWidgetField({}, 'refreshIntervalSeconds', undefined)).toEqual([])
    expect(patchWidgetField(raw, 'title', undefined)).toEqual([{ op: 'clear', path: ['title'] }])
    expect(patchWidgetField(raw, 'orchestrationName', undefined)).toEqual([
      { op: 'clear', path: ['orchestrationName'] },
    ])
    expect(patchWidgetField(raw, 'refreshIntervalSeconds', undefined)).toEqual([
      { op: 'clear', path: ['refreshIntervalSeconds'] },
    ])
    expect(
      applyWirePatches(
        raw,
        patchInsertWidgetInputMapping(
          raw,
          { inputName: 'Co', value: '00001', defaultValue: '00000' },
          1,
        ),
      )['inputMappings'],
    ).toEqual([
      { name: 'BranchPlant', value: 'M30', defaultValue: 'M10', vendorHint: 'keep-me' },
      null,
      { name: 'Co', value: '00001', defaultValue: '00000' },
      { input: 'OrderType', mappedValue: 'SO' },
    ])

    // Corrupt non-array containers and out-of-bounds indices return []
    const corrupt: Record<string, unknown> = { inputMappings: 'bad', outputFields: 123 }
    expect(readWidgetEditorModel(corrupt).inputMappings).toEqual([])
    expect(readWidgetEditorModel(corrupt).outputFields).toEqual([])
    expect(patchInsertWidgetInputMapping(corrupt, { inputName: 'X' })).toEqual([])
    expect(patchInsertWidgetOutputField(corrupt, { fieldName: 'X' })).toEqual([])
    expect(patchWidgetInputMapping(raw, 99, 'value', 'X')).toEqual([])
    expect(patchDeleteWidgetInputMapping(raw, 99)).toEqual([])
    expect(patchMoveWidgetInputMapping(raw, 0, 99)).toEqual([])
    expect(patchWidgetOutputField(raw, 99, 'label', 'X')).toEqual([])
    expect(patchDeleteWidgetOutputField(raw, 99)).toEqual([])
    expect(patchMoveWidgetOutputField(raw, 0, 99)).toEqual([])
  })

  it('AT2: fail-closed JET capability check blocks advertising JET when loading, unavailable, or missing a confirmed JET token', () => {
    const loading = evaluateJetCapability({ capabilityStatus: 'loading' })
    expect(loading.status).toBe('loading')
    expect(loading.canAdvertiseJet).toBe(false)
    expect(loading.matchedToken).toBeUndefined()
    expect(loading.notice).toBeTruthy()
    expect(listAvailableWidgetTypes(loading).some((opt) => opt.value === 'jet')).toBe(false)

    const unavailable = evaluateJetCapability({ capabilityStatus: 'unavailable' })
    expect(unavailable.status).toBe('unavailable')
    expect(unavailable.canAdvertiseJet).toBe(false)
    expect(unavailable.matchedToken).toBeUndefined()
    expect(unavailable.notice).toBeTruthy()
    expect(listAvailableWidgetTypes(unavailable).some((opt) => opt.value === 'jet')).toBe(false)

    // Even if capabilities array is passed during loading/unavailable, fail closed
    expect(
      evaluateJetCapability({ capabilityStatus: 'loading', capabilities: ['jet'] }).canAdvertiseJet,
    ).toBe(false)
    expect(
      evaluateJetCapability({ capabilityStatus: 'unavailable', capabilities: ['jet'] })
        .canAdvertiseJet,
    ).toBe(false)

    // Known status without any confirmed JET token
    for (const caps of [
      undefined,
      [],
      ['orchestrator', 'workflow', 'scheduler', 'stateful'],
      ['jython', 'jruby', 'groovy', 'object', 'widget'],
    ]) {
      const check = evaluateJetCapability({ capabilityStatus: 'known', capabilities: caps })
      expect(check.status).toBe('known')
      expect(check.canAdvertiseJet).toBe(false)
      expect(check.matchedToken).toBeUndefined()
      expect(check.notice).toBeTruthy()
      expect(listAvailableWidgetTypes(check).some((opt) => opt.value === 'jet')).toBe(false)
    }
  })

  it('AT3: confirmed JET capability token enables advertising JET in listAvailableWidgetTypes', () => {
    const confirmedTokens = [
      'jet',
      'JET',
      'jet_development',
      'jetdevelopment',
      'jetwidget',
      'oraclejet',
      'jetruntime',
      'oracle-jet',
    ]

    for (const token of confirmedTokens) {
      const check = evaluateJetCapability({
        capabilityStatus: 'known',
        capabilities: ['orchestrator', token],
      })
      expect(check.status, token).toBe('known')
      expect(check.canAdvertiseJet, token).toBe(true)
      expect(check.matchedToken, token).toBe(token)
      expect(check.notice, token).toBeUndefined()

      const options = listAvailableWidgetTypes(check)
      const jetOption = options.find((opt) => opt.value === 'jet')
      expect(jetOption, token).toBeDefined()
      expect(jetOption?.requiresJetCapability, token).toBe(true)
    }

    // listAvailableWidgetTypes also accepts raw JetCapabilityInput directly and trims matched tokens
    const trimmed = evaluateJetCapability({ capabilityStatus: 'known', capabilities: ['  jet  '] })
    expect(trimmed.canAdvertiseJet).toBe(true)
    expect(trimmed.matchedToken).toBe('jet')
    expect(
      listAvailableWidgetTypes({ capabilityStatus: 'known', capabilities: ['jet'] }).some(
        (opt) => opt.value === 'jet',
      ),
    ).toBe(true)
  })

  it('AT4: preserves saved jet widgetType read-only with warning without JET capability, blocks selecting jet, and allows switching to a non-JET type', () => {
    const savedJetRaw: Record<string, unknown> = {
      name: 'WDG_CustomJetChart',
      widgetType: 'jet',
      orchestrationName: 'ORCH_KpiSeries',
      jetBundleId: 'custom.kpi.v1',
    }
    const noJet = {
      capabilityStatus: 'known' as const,
      capabilities: ['orchestrator', 'workflow'],
    }

    expect(isJetWidgetType('jet')).toBe(true)
    expect(isJetWidgetType('badge')).toBe(false)

    // Reading preserves saved 'jet' read-only with a warning and does not advertise JET
    const view = readWidgetEditorModel(savedJetRaw, noJet)
    expect(view.widgetType).toBe('jet')
    expect(view.isJetWidget).toBe(true)
    expect(view.jetSavedReadOnly).toBe(true)
    expect(view.jetWarning).toBeTruthy()
    expect(view.jetCapability.canAdvertiseJet).toBe(false)
    expect(view.availableWidgetTypes.some((opt) => opt.value === 'jet')).toBe(false)

    // Patching to 'jet' returns [] (preserved, never silently overwritten)
    expect(patchWidgetType(savedJetRaw, 'jet', noJet)).toEqual([])

    // Attempting to switch a non-JET widget to 'jet' without confirmed capability is blocked
    const badgeRaw: Record<string, unknown> = { widgetType: 'badge' }
    expect(patchWidgetType(badgeRaw, 'jet', noJet)).toEqual([])
    expect(patchWidgetField(badgeRaw, 'widgetType', 'jet', noJet)).toEqual([])

    // Switching saved 'jet' widget to a non-JET type succeeds cleanly and preserves unknown keys
    const switchPatches = patchWidgetType(savedJetRaw, 'chart', noJet)
    expect(switchPatches).toEqual([{ op: 'set', path: ['widgetType'], value: 'chart' }])
    const switched = applyWirePatches(savedJetRaw, switchPatches)
    expect(switched['widgetType']).toBe('chart')
    expect(switched['jetBundleId']).toBe('custom.kpi.v1')
    expect(readWidgetEditorModel(switched, noJet).jetSavedReadOnly).toBe(false)
    expect(readWidgetEditorModel(switched, noJet).jetWarning).toBeUndefined()

    // Saved 'jet' while capabilities are still loading also stays read-only with a loading warning
    const loadingJetView = readWidgetEditorModel(savedJetRaw, { capabilityStatus: 'loading' })
    expect(loadingJetView.jetSavedReadOnly).toBe(true)
    expect(loadingJetView.jetWarning).toContain('read-only')

    // With confirmed JET capability, selecting 'jet' succeeds cleanly and warning disappears
    const withJet = { capabilityStatus: 'known' as const, capabilities: ['orchestrator', 'jet'] }
    expect(readWidgetEditorModel(savedJetRaw, withJet).jetSavedReadOnly).toBe(false)
    expect(readWidgetEditorModel(savedJetRaw, withJet).jetWarning).toBeUndefined()
    expect(patchWidgetType(badgeRaw, 'jet', withJet)).toEqual([
      { op: 'set', path: ['widgetType'], value: 'jet' },
    ])
  })

  it('AT5: buildWidgetPreview marks offline or unconfirmed previews as Sample data and only yields live provenance for confirmed live payloads', () => {
    const view = readWidgetEditorModel(nativeWidgetFixture())

    // 1. Offline mode always yields Sample data, even if a livePayload is passed
    const offlinePreview = buildWidgetPreview({
      widget: view,
      isOffline: true,
      livePayload: {
        confirmed: true,
        checkedAt: '10:15:00',
        values: { openCount: 18 },
      },
    })
    expect(offlinePreview.readOnly).toBe(true)
    expect(offlinePreview.provenance).toBe('sample')
    expect(offlinePreview.badgeLabel).toBe('Sample data')
    expect(offlinePreview.title).toBe('Open sales orders')
    expect(offlinePreview.subtitle).toBe('Branch plant M30')
    expect(offlinePreview.refreshSummary).toBe('Refreshes every 60 seconds')
    // Hidden outputField (visible: false) is excluded from preview
    expect(offlinePreview.fields).toHaveLength(1)
    expect(offlinePreview.fields[0]?.fieldName).toBe('openCount')
    expect(offlinePreview.fields[0]?.isSample).toBe(true)

    // 2. Online without a livePayload yields Sample data
    const noPayloadPreview = buildWidgetPreview({ widget: view, isOffline: false })
    expect(noPayloadPreview.readOnly).toBe(true)
    expect(noPayloadPreview.provenance).toBe('sample')
    expect(noPayloadPreview.badgeLabel).toBe('Sample data')

    // 3. Online with unconfirmed payload or blank checkedAt yields Sample data
    const unconfirmedPreview = buildWidgetPreview({
      widget: view,
      isOffline: false,
      livePayload: {
        confirmed: false,
        checkedAt: '10:15:00',
        values: { openCount: 18 },
      },
    })
    expect(unconfirmedPreview.provenance).toBe('sample')
    expect(unconfirmedPreview.badgeLabel).toBe('Sample data')

    const missingTimestampPreview = buildWidgetPreview({
      widget: view,
      isOffline: false,
      livePayload: {
        confirmed: true,
        checkedAt: '   ',
        values: { openCount: 18 },
      },
    })
    expect(missingTimestampPreview.provenance).toBe('sample')
    expect(missingTimestampPreview.badgeLabel).toBe('Sample data')

    // 4. Only online + confirmed + non-empty checkedAt yields live provenance
    const livePreview = buildWidgetPreview({
      widget: view,
      isOffline: false,
      livePayload: {
        confirmed: true,
        checkedAt: '10:15:00',
        values: { openCount: 18 },
      },
    })
    expect(livePreview.readOnly).toBe(true)
    expect(livePreview.provenance).toBe('live')
    expect(livePreview.badgeLabel).toBe('Live data')
    expect(livePreview.statusLine).toContain('10:15:00')
    expect(livePreview.fields).toEqual([
      {
        fieldName: 'openCount',
        label: 'Open orders',
        displayValue: '18',
        isSample: false,
      },
    ])

    // 5. Prototype keys are never leaked from live payload values; falsy values render verbatim; format & refresh summaries are accurate
    const protoView = readWidgetEditorModel({
      widgetType: 'jet',
      refreshIntervalSeconds: 1,
      outputFields: [
        { field: 'toString', label: 'Label', format: 'text', visible: true },
        { field: 'zeroVal', label: 'Zero', format: 'number', visible: true },
        { field: 'rate', label: 'Rate', format: 'percent', visible: true },
        { field: 'amt', label: 'Amount', format: 'currency', visible: true },
        { field: 'missing', label: 'Null', format: 'text', visible: true },
      ],
    })
    const protoLive = buildWidgetPreview({
      widget: protoView,
      isOffline: false,
      livePayload: {
        confirmed: true,
        checkedAt: '10:16:00',
        values: { zeroVal: 0, rate: false, amt: 99, missing: null },
      },
    })
    expect(protoLive.title).toBe('Untitled widget')
    expect(protoLive.refreshSummary).toBe('Refreshes every 1 second')
    expect(protoLive.warning).toBeTruthy()
    expect(protoLive.fields.map((f) => f.displayValue)).toEqual(['—', '0', 'false', '99', '—'])

    const protoSample = buildWidgetPreview({ widget: protoView, isOffline: true })
    expect(protoSample.fields.map((f) => f.displayValue)).toEqual([
      'Sample value',
      '42',
      '42%',
      '$1,250.00',
      'Sample value',
    ])

    const manualPreview = buildWidgetPreview({
      widget: readWidgetEditorModel({ widgetType: 'badge', orchestrationName: 'ORCH_X' }),
      isOffline: true,
    })
    expect(manualPreview.title).toBe('ORCH_X')
    expect(manualPreview.refreshSummary).toBe('Manual refresh')
  })
})
