import { describe, expect, it } from 'vite-plus/test'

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
import {
  computeIntervalMinutes,
  CRON_FIELD_COUNT_ERROR,
  CRON_FORMAT_HINT,
  describeCronExpression,
  patchScheduleCronString,
  patchScheduleInterval,
  patchToggleWatchlistReturn,
  patchWatchlistForceUpdate,
  patchWatchlistId,
  patchWatchlistReturnVariable,
  planScheduleModeSwitch,
  readScheduleEditorModel,
  readWatchlistEditorModel,
  WATCHLIST_RETURN_FIELDS,
} from './watchlist-schedule-model.ts'

const WL_BASE = ['serviceRequestSteps', 0, 'watchlistRequest'] as const

function nativeWatchlistOutputsFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_Watchlist',
    shortDesc: 'Run watchlist',
    serviceRequestSteps: [
      {
        type: 'watchlistRequest',
        watchlistRequest: {
          watchlistObjectName: 'WL_OPEN_ORDERS',
          forceUpdate: true,
          outputs: [
            { id: 'count', name: 'OpenOrdersCount' },
            { id: 'warningThreshold', name: 'WarnLimit' },
            { id: 'customMetric', name: 'CustomVal' },
          ],
          vendorTag: 'keep-me',
        },
      },
    ],
  }
}

function nativeWatchlistControlIdsFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_WatchlistControls',
    serviceRequestSteps: [
      {
        type: 'watchlistRequest',
        watchlistRequest: {
          watchlistObjectName: 'WL_HOLD_ORDERS',
          forceUpdate: false,
          returnControlIDs: 'count|criticalThreshold|customHoldFlag',
        },
      },
    ],
  }
}

function nativeWatchlistOutputsAliasFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_WatchlistAlias',
    serviceRequestSteps: [
      {
        type: 'watchlistRequest',
        watchlistRequest: {
          watchlistObjectName: 'WL_LATE_SHIP',
          forceUpdate: true,
          watchlistOutputs: [
            { output: 'lastRunTime', variableName: 'LastChecked' },
            { output: 'recordCount', variableName: 'TotalRows' },
          ],
        },
      },
    ],
  }
}

function flatWatchlistFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_FlatWatchlist',
    watchlistName: 'WL2',
    forceUpdate: false,
  }
}

function nativeIntervalScheduleFixture(): Record<string, unknown> {
  return {
    name: 'SCH_Every15Min',
    shortDesc: 'Every 15 minutes',
    interval: 15,
    intervalType: 'Minutes',
    intervalMinutes: 15,
    cronString: '',
    productCode: '55',
  }
}

function assertNoRootWatchlistShadowKeys(doc: Readonly<Record<string, unknown>>): void {
  expect(Object.hasOwn(doc, 'watchlistObjectName')).toBe(false)
  expect(Object.hasOwn(doc, 'watchlistName')).toBe(false)
  expect(Object.hasOwn(doc, 'watchlistId')).toBe(false)
  expect(Object.hasOwn(doc, 'forceUpdate')).toBe(false)
  expect(Object.hasOwn(doc, 'outputs')).toBe(false)
  expect(Object.hasOwn(doc, 'watchlistOutputs')).toBe(false)
  expect(Object.hasOwn(doc, 'returnControlIDs')).toBe(false)
}

describe('op1-c3a pure FamilySchema-resolved Watchlist Request & Schedule models', () => {
  it('AT1: reads and patches nested (outputs, returnControlIDs, watchlistOutputs), flat, opaque, and empty Watchlist Request snapshots without shadow keys', () => {
    expect(WATCHLIST_RETURN_FIELDS.map((f) => f.id)).toEqual([
      'count',
      'warningThreshold',
      'criticalThreshold',
      'lastRunTime',
      'recordCount',
      'warningCount',
      'criticalCount',
    ])

    const wlSchema = getFamilySchema('watchlist_request')
    const nested = nativeWatchlistOutputsFixture()
    const view = readWatchlistEditorModel(nested)

    expect(view.isFlat).toBe(false)
    expect(view.basePath).toEqual([...WL_BASE])
    expect(view.watchlistId).toBe('WL_OPEN_ORDERS')
    expect(view.watchlistIdPath).toEqual([...WL_BASE, 'watchlistObjectName'])
    expect(view.forceUpdate).toBe(true)
    expect(view.forceUpdatePath).toEqual([...WL_BASE, 'forceUpdate'])
    expect(view.outputsPath).toEqual([...WL_BASE, 'outputs'])
    expect(view.outputsShape).toBe('array')
    expect(view.supportsVariableNames).toBe(true)
    expect(view.editableFlags).toEqual({
      watchlistId: true,
      forceUpdate: true,
      application: true,
      formName: true,
      version: true,
    })

    // 7 native return fields + 1 saved custom return entry
    expect(view.returns).toHaveLength(8)
    expect(view.returns.find((r) => r.id === 'count')).toEqual({
      id: 'count',
      label: 'Count',
      selected: true,
      variableName: 'OpenOrdersCount',
      isCustom: false,
      rawIndex: 0,
      wirePath: [...WL_BASE, 'outputs', 0],
    })
    expect(view.returns.find((r) => r.id === 'criticalThreshold')?.selected).toBe(false)
    expect(view.returns.find((r) => r.id === 'customMetric')).toEqual({
      id: 'customMetric',
      label: 'customMetric',
      selected: true,
      variableName: 'CustomVal',
      isCustom: true,
      rawIndex: 2,
      wirePath: [...WL_BASE, 'outputs', 2],
    })

    // No-ops emit []
    expect(patchWatchlistId(nested, 'WL_OPEN_ORDERS')).toEqual([])
    expect(patchWatchlistForceUpdate(nested, true)).toEqual([])
    expect(patchToggleWatchlistReturn(nested, 'count', true, 'OpenOrdersCount')).toEqual([])
    expect(patchToggleWatchlistReturn(nested, 'criticalThreshold', false)).toEqual([])
    expect(patchWatchlistReturnVariable(nested, 'count', 'OpenOrdersCount')).toEqual([])

    // Edit watchlistId, forceUpdate, toggle native field on/off, rename variable, toggle custom off
    const pId = patchWatchlistId(nested, 'WL_BACKORDERS')
    expect(pId).toEqual([
      { op: 'set', path: [...WL_BASE, 'watchlistObjectName'], value: 'WL_BACKORDERS' },
    ])
    let cur = applyWirePatches(nested, pId)

    const pForce = patchWatchlistForceUpdate(cur, false)
    expect(pForce).toEqual([{ op: 'set', path: [...WL_BASE, 'forceUpdate'], value: false }])
    cur = applyWirePatches(cur, pForce)

    const pAddCrit = patchToggleWatchlistReturn(cur, 'criticalCount', true, 'CritCnt')
    expect(pAddCrit).toEqual([
      {
        op: 'insert',
        path: [...WL_BASE, 'outputs'],
        index: 3,
        value: { id: 'criticalCount', name: 'CritCnt' },
      },
    ])
    cur = applyWirePatches(cur, pAddCrit)
    expect(
      readWatchlistEditorModel(cur).returns.find((r) => r.id === 'criticalCount')?.selected,
    ).toBe(true)

    const pRename = patchWatchlistReturnVariable(cur, 'count', 'TotalOpenOrders')
    expect(pRename).toEqual([
      { op: 'set', path: [...WL_BASE, 'outputs', 0, 'name'], value: 'TotalOpenOrders' },
    ])
    cur = applyWirePatches(cur, pRename)
    expect(readWatchlistEditorModel(cur).returns.find((r) => r.id === 'count')?.variableName).toBe(
      'TotalOpenOrders',
    )

    const pOffCustom = patchToggleWatchlistReturn(cur, 'customMetric', false)
    expect(pOffCustom).toEqual([{ op: 'delete', path: [...WL_BASE, 'outputs'], index: 2 }])
    cur = applyWirePatches(cur, pOffCustom)
    expect(readWatchlistEditorModel(cur).returns.some((r) => r.id === 'customMetric')).toBe(false)
    expect(readWirePath(cur, [...WL_BASE, 'vendorTag']).value).toBe('keep-me')
    assertNoRootWatchlistShadowKeys(cur)

    // returnControlIDs container preserved in place (pipe delimiter, custom entry preserved)
    const ctlRaw = nativeWatchlistControlIdsFixture()
    const ctlView = readWatchlistEditorModel(ctlRaw)
    expect(ctlView.outputsPath).toEqual([...WL_BASE, 'returnControlIDs'])
    expect(ctlView.outputsShape).toBe('delimited')
    expect(ctlView.supportsVariableNames).toBe(false)
    expect(ctlView.returns.filter((r) => r.selected).map((r) => r.id)).toEqual([
      'count',
      'criticalThreshold',
      'customHoldFlag',
    ])
    expect(patchWatchlistReturnVariable(ctlRaw, 'count', 'X')).toEqual([])
    const ctlAdded = applyWirePatches(
      ctlRaw,
      patchToggleWatchlistReturn(ctlRaw, 'warningCount', true),
    )
    expect(readWirePath(ctlAdded, [...WL_BASE, 'returnControlIDs']).value).toBe(
      'count|criticalThreshold|customHoldFlag|warningCount',
    )
    expect(readWirePath(ctlAdded, [...WL_BASE, 'outputs']).present).toBe(false)
    const ctlRemoved = applyWirePatches(
      ctlAdded,
      patchToggleWatchlistReturn(ctlAdded, 'criticalThreshold', false),
    )
    expect(readWirePath(ctlRemoved, [...WL_BASE, 'returnControlIDs']).value).toBe(
      'count|customHoldFlag|warningCount',
    )

    // watchlistOutputs container preserves { output, variableName } spelling
    const aliasRaw = nativeWatchlistOutputsAliasFixture()
    const aliasView = readWatchlistEditorModel(aliasRaw)
    expect(aliasView.outputsPath).toEqual([...WL_BASE, 'watchlistOutputs'])
    expect(aliasView.returns.find((r) => r.id === 'lastRunTime')?.variableName).toBe('LastChecked')
    const pAliasRename = patchWatchlistReturnVariable(aliasRaw, 'lastRunTime', 'CheckedAt')
    expect(pAliasRename).toEqual([
      { op: 'set', path: [...WL_BASE, 'watchlistOutputs', 0, 'variableName'], value: 'CheckedAt' },
    ])
    const aliasIns = applyWirePatches(
      aliasRaw,
      patchToggleWatchlistReturn(aliasRaw, 'warningCount', true, 'WarnCnt'),
    )
    expect(readWirePath(aliasIns, [...WL_BASE, 'watchlistOutputs', 2]).value).toEqual({
      output: 'warningCount',
      variableName: 'WarnCnt',
    })
    expect(readWirePath(aliasIns, [...WL_BASE, 'outputs']).present).toBe(false)

    // Flat/aliased Watchlist Request preserves flat container without fabricating serviceRequestSteps
    const flat = flatWatchlistFixture()
    expect(
      schemaFieldPath(
        wlSchema.fields.find((f) => f.id === 'watchlistId')!,
        flat,
      ),
    ).toEqual(['watchlistName'])
    const flatView = readWatchlistEditorModel(flat)
    expect(flatView.isFlat).toBe(true)
    expect(flatView.basePath).toEqual([])
    expect(flatView.watchlistId).toBe('WL2')
    expect(flatView.watchlistIdPath).toEqual(['watchlistName'])
    expect(flatView.forceUpdate).toBe(false)

    expect(patchWatchlistId(flat, 'WL2')).toEqual([])
    expect(patchWatchlistForceUpdate(flat, false)).toEqual([])
    const flatEdited = applyWirePatches(flat, [
      ...patchWatchlistId(flat, 'WL3'),
      ...patchWatchlistForceUpdate(flat, true),
      ...patchToggleWatchlistReturn(flat, 'count', true, 'FlatCount'),
    ])
    expect(Object.hasOwn(flatEdited, 'serviceRequestSteps')).toBe(false)
    expect(Object.hasOwn(flatEdited, 'watchlistObjectName')).toBe(false)
    expect(flatEdited['watchlistName']).toBe('WL3')
    expect(flatEdited['forceUpdate']).toBe(true)
    expect(flatEdited['outputs']).toEqual([{ id: 'count', name: 'FlatCount' }])

    // Empty {} seeds serviceRequestSteps[0] with { type: 'watchlistRequest' }
    const emptySeeded = applyWirePatches({}, patchWatchlistId({}, 'WL_NEW'))
    expect(readWirePath(emptySeeded, ['serviceRequestSteps', 0, 'type']).value).toBe(
      'watchlistRequest',
    )
    expect(readWirePath(emptySeeded, [...WL_BASE, 'watchlistObjectName']).value).toBe('WL_NEW')
    assertNoRootWatchlistShadowKeys(emptySeeded)

    const emptyOutSeeded = applyWirePatches(
      {},
      patchToggleWatchlistReturn({}, 'count', true, 'Cnt'),
    )
    expect(readWirePath(emptyOutSeeded, ['serviceRequestSteps', 0, 'type']).value).toBe(
      'watchlistRequest',
    )
    expect(readWirePath(emptyOutSeeded, [...WL_BASE, 'outputs']).value).toEqual([
      { id: 'count', name: 'Cnt' },
    ])

    // Opaque serviceRequestSteps: [null] emits [] safely
    const opaque: Record<string, unknown> = { serviceRequestSteps: [null] }
    expect(patchWatchlistId(opaque, 'WL_X')).toEqual([])
    expect(patchWatchlistForceUpdate(opaque, true)).toEqual([])
    expect(patchToggleWatchlistReturn(opaque, 'count', true)).toEqual([])
    expect(patchWatchlistReturnVariable(opaque, 'count', 'Cnt')).toEqual([])
  })

  it('AT2: reads native interval Schedule with intervalType gated read-only via isWirePathVerified and codec-computes intervalMinutes across units', () => {
    const raw = nativeIntervalScheduleFixture()
    const view = readScheduleEditorModel(raw)

    expect(view.mode).toBe('interval')
    expect(view.interval).toBe(15)
    expect(view.intervalType).toBe('Minutes')
    expect(view.intervalMinutes).toBe(15)
    expect(view.computedIntervalMinutes).toBe(15)
    expect(view.intervalSummary).toBe('Runs every 15 minutes')
    expect(view.cronString).toBe('')
    expect(view.editableFlags.interval).toBe(true)
    expect(view.editableFlags.intervalType).toBe(false)
    expect(view.editableFlags.intervalMinutes).toBe(false)
    expect(view.editableFlags.cronString).toBe(true)
    expect(view.editableFlags.cronEnabled).toBe(true)

    expect(isWirePathVerified('schedule', 'intervalType')).toBe(false)
    expect(isWirePathEditable('schedule', 'intervalType')).toBe(false)
    expect(UNVERIFIED_WIRE_SPELLINGS.some((s) => s.id === 'interval-type')).toBe(true)

    // No-op emits []
    expect(patchScheduleInterval(raw, 15)).toEqual([])

    // Minutes -> interval * 1
    const pMin = patchScheduleInterval(raw, 30)
    expect(pMin).toEqual([
      { op: 'set', path: ['interval'], value: 30 },
      { op: 'set', path: ['intervalMinutes'], value: 30 },
    ])
    const updatedMin = applyWirePatches(raw, pMin)
    expect(readScheduleEditorModel(updatedMin).interval).toBe(30)
    expect(readScheduleEditorModel(updatedMin).intervalMinutes).toBe(30)
    expect(readScheduleEditorModel(updatedMin).intervalSummary).toBe('Runs every 30 minutes')
    expect(updatedMin['intervalType']).toBe('Minutes')
    expect(updatedMin['productCode']).toBe('55')

    // Hours -> interval * 60
    const hoursRaw = { name: 'SCH_H', interval: 2, intervalType: 'Hours', intervalMinutes: 120 }
    const hoursUpdated = applyWirePatches(hoursRaw, patchScheduleInterval(hoursRaw, 4))
    expect(hoursUpdated['interval']).toBe(4)
    expect(hoursUpdated['intervalMinutes']).toBe(240)

    // Days -> interval * 1440
    const daysRaw = { name: 'SCH_D', interval: 1, intervalType: 'Days', intervalMinutes: 1440 }
    const daysUpdated = applyWirePatches(daysRaw, patchScheduleInterval(daysRaw, 3))
    expect(daysUpdated['interval']).toBe(3)
    expect(daysUpdated['intervalMinutes']).toBe(4320)

    // Weeks -> interval * 10080
    const weeksRaw = { name: 'SCH_W', interval: 1, intervalType: 'Weeks', intervalMinutes: 10080 }
    const weeksUpdated = applyWirePatches(weeksRaw, patchScheduleInterval(weeksRaw, 2))
    expect(weeksUpdated['interval']).toBe(2)
    expect(weeksUpdated['intervalMinutes']).toBe(20160)

    // Unknown or absent unit: never guesses intervalMinutes; clears stale intervalMinutes on change
    expect(computeIntervalMinutes(5, 'Months')).toBeUndefined()
    expect(computeIntervalMinutes(5, '')).toBeUndefined()
    const unknownUnitRaw = {
      name: 'SCH_M',
      interval: 1,
      intervalType: 'Months',
      intervalMinutes: 43200,
    }
    expect(patchScheduleInterval(unknownUnitRaw, 1)).toEqual([])
    const unknownEdited = applyWirePatches(unknownUnitRaw, patchScheduleInterval(unknownUnitRaw, 2))
    expect(unknownEdited['interval']).toBe(2)
    expect(Object.hasOwn(unknownEdited, 'intervalMinutes')).toBe(false)
    expect(unknownEdited['intervalType']).toBe('Months')

    const absentUnitRaw = { name: 'SCH_NoUnit', interval: 5 }
    const absentEdited = applyWirePatches(absentUnitRaw, patchScheduleInterval(absentUnitRaw, 10))
    expect(absentEdited).toEqual({ name: 'SCH_NoUnit', interval: 10 })
    expect(Object.hasOwn(absentEdited, 'intervalMinutes')).toBe(false)

    // Clearing interval clears intervalMinutes too
    const cleared = applyWirePatches(raw, patchScheduleInterval(raw, undefined))
    expect(Object.hasOwn(cleared, 'interval')).toBe(false)
    expect(Object.hasOwn(cleared, 'intervalMinutes')).toBe(false)
  })

  it('AT3: reads aliased cron and canonical cronString Schedule snapshots and writes via FamilySchema clearAliasesOnWrite without conflicting keys', () => {
    const schSchema = getFamilySchema('schedule')
    const aliased = { name: 'SCH_Nightly', cron: '0 2 * * 1-5' }
    expect(
      schemaFieldPath(
        schSchema.fields.find((f) => f.id === 'cronString')!,
        aliased,
      ),
    ).toEqual(['cron'])

    const aliasView = readScheduleEditorModel(aliased)
    expect(aliasView.mode).toBe('cron')
    expect(aliasView.cronString).toBe('0 2 * * 1-5')
    expect(aliasView.cronStringPath).toEqual(['cron'])
    expect(aliasView.cronDescription).toEqual({
      valid: true,
      summary: 'Runs at 02:00 on weekdays',
    })

    // No-op emits []
    expect(patchScheduleCronString(aliased, '0 2 * * 1-5')).toEqual([])

    // Editing aliased cron writes in place without creating shadow cronString
    const pAlias = patchScheduleCronString(aliased, '30 6 * * *')
    expect(pAlias).toEqual([{ op: 'set', path: ['cron'], value: '30 6 * * *' }])
    const afterAlias = applyWirePatches(aliased, pAlias)
    expect(afterAlias).toEqual({ name: 'SCH_Nightly', cron: '30 6 * * *' })
    expect(Object.hasOwn(afterAlias, 'cronString')).toBe(false)

    // Canonical cronString writes cronString and clears any conflicting cron alias
    const both = { name: 'SCH_Conflict', cronString: '0 2 * * 1-5', cron: '0 1 * * *' }
    const pBoth = patchScheduleCronString(both, '30 6 * * *')
    expect(pBoth).toEqual([
      { op: 'set', path: ['cronString'], value: '30 6 * * *' },
      { op: 'clear', path: ['cron'] },
    ])
    const afterBoth = applyWirePatches(both, pBoth)
    expect(afterBoth).toEqual({ name: 'SCH_Conflict', cronString: '30 6 * * *' })
    expect(Object.hasOwn(afterBoth, 'cron')).toBe(false)

    // Empty doc writes canonical cronString and emits [] on empty no-op
    expect(patchScheduleCronString({}, '')).toEqual([])
    expect(patchScheduleCronString({}, undefined)).toEqual([])
    expect(patchScheduleCronString({}, '30 6 * * *')).toEqual([
      { op: 'set', path: ['cronString'], value: '30 6 * * *' },
    ])
  })

  it('AT4: validates 5-field and 6-field cron expressions and produces deterministic plain-English readbacks and exact errors', () => {
    expect(CRON_FORMAT_HINT).toBe(
      'Five or six fields: minute, hour, day of month, month, day of week',
    )
    expect(CRON_FIELD_COUNT_ERROR).toBe(
      "This isn't a valid cron expression. Check the number of fields",
    )

    // Required AT4 valid examples
    expect(describeCronExpression('0 2 * * 1-5')).toEqual({
      valid: true,
      summary: 'Runs at 02:00 on weekdays',
    })
    expect(describeCronExpression('*/15 * * * *')).toEqual({
      valid: true,
      summary: 'Runs every 15 minutes',
    })
    expect(describeCronExpression('0 0 * * *')).toEqual({
      valid: true,
      summary: 'Runs every day at 00:00',
    })
    expect(describeCronExpression('0 30 9 * * 1-5')).toEqual({
      valid: true,
      summary: 'Runs at 09:30 on weekdays',
    })

    // Additional 5-field and 6-field Quartz patterns
    expect(describeCronExpression('0 0/15 * * * ?')).toEqual({
      valid: true,
      summary: 'Runs every 15 minutes',
    })
    expect(describeCronExpression('* * * * *')).toEqual({
      valid: true,
      summary: 'Runs every minute',
    })
    expect(describeCronExpression('0 * * * *')).toEqual({
      valid: true,
      summary: 'Runs every hour',
    })
    expect(describeCronExpression('0 */2 * * *')).toEqual({
      valid: true,
      summary: 'Runs every 2 hours',
    })
    expect(describeCronExpression('0 8 * * 0,6')).toEqual({
      valid: true,
      summary: 'Runs at 08:00 on weekends',
    })
    expect(describeCronExpression('0 9 * * MON-FRI')).toEqual({
      valid: true,
      summary: 'Runs at 09:00 on weekdays',
    })
    expect(describeCronExpression('0 6 1 * *')).toEqual({
      valid: true,
      summary: 'Runs at 06:00 on day 1 of every month',
    })
    expect(describeCronExpression('*/10 * * * * *')).toEqual({
      valid: true,
      summary: 'Runs every 10 seconds',
    })

    // Wrong field counts
    for (const badCount of ['', '   ', '0 2 *', '0 2 * *', '1 2 3 4 5 6 7']) {
      expect(describeCronExpression(badCount)).toEqual({
        valid: false,
        error: "This isn't a valid cron expression. Check the number of fields",
      })
    }

    // Out-of-range and malformed field tokens return specific field errors
    expect(describeCronExpression('60 2 * * *')).toEqual({
      valid: false,
      error: 'Invalid minute field "60"',
    })
    expect(describeCronExpression('0 24 * * *')).toEqual({
      valid: false,
      error: 'Invalid hour field "24"',
    })
    expect(describeCronExpression('0 2 32 * *')).toEqual({
      valid: false,
      error: 'Invalid day of month field "32"',
    })
    expect(describeCronExpression('0 2 * 13 *')).toEqual({
      valid: false,
      error: 'Invalid month field "13"',
    })
    expect(describeCronExpression('0 2 * * 8')).toEqual({
      valid: false,
      error: 'Invalid day of week field "8"',
    })
    expect(describeCronExpression('60 0 2 * * *')).toEqual({
      valid: false,
      error: 'Invalid second field "60"',
    })
    expect(describeCronExpression('*/0 * * * *').valid).toBe(false)
    expect(describeCronExpression('0 2 * * 5-1').valid).toBe(false)
    expect(describeCronExpression('? 2 * * *').valid).toBe(false)
    expect(describeCronExpression('foo 2 * * *').valid).toBe(false)
  })

  it('AT5: plans Schedule mode switches between interval (Every…) and cron (Cron expression) with confirmation metadata, cronEnabled updates, and [] on no-op', () => {
    const intervalRaw = nativeIntervalScheduleFixture()

    // No-op when already in target mode
    const noopInterval = planScheduleModeSwitch(intervalRaw, 'interval')
    expect(noopInterval).toEqual({
      currentMode: 'interval',
      nextMode: 'interval',
      currentLabel: 'Every…',
      nextLabel: 'Every…',
      needsConfirmation: false,
      discardSummary: '',
      patches: [],
    })

    // Switching interval -> cron asks confirmation and clears verified interval fields while setting cronEnabled: true
    const toCron = planScheduleModeSwitch(intervalRaw, 'cron')
    expect(toCron.currentMode).toBe('interval')
    expect(toCron.nextMode).toBe('cron')
    expect(toCron.currentLabel).toBe('Every…')
    expect(toCron.nextLabel).toBe('Cron expression')
    expect(toCron.needsConfirmation).toBe(true)
    expect(toCron.discardSummary).toBe('The interval schedule settings will be removed')

    const afterToCron = applyWirePatches(intervalRaw, toCron.patches)
    expect(afterToCron['cronEnabled']).toBe(true)
    expect(Object.hasOwn(afterToCron, 'interval')).toBe(false)
    expect(Object.hasOwn(afterToCron, 'intervalMinutes')).toBe(false)
    // Unverified intervalType is never written or deleted by the codec
    expect(afterToCron['intervalType']).toBe('Minutes')
    expect(readScheduleEditorModel(afterToCron).mode).toBe('cron')

    // No-op in cron mode
    expect(planScheduleModeSwitch(afterToCron, 'cron').patches).toEqual([])

    // Switching cron (empty cronString) -> interval needs NO confirmation and sets cronEnabled: false
    const backNoConfirm = planScheduleModeSwitch(afterToCron, 'interval')
    expect(backNoConfirm.needsConfirmation).toBe(false)
    expect(backNoConfirm.discardSummary).toBe('')
    const afterBackEmpty = applyWirePatches(afterToCron, backNoConfirm.patches)
    expect(afterBackEmpty['cronEnabled']).toBe(false)
    expect(readScheduleEditorModel(afterBackEmpty).mode).toBe('interval')

    // Switching cron (populated cron alias + cronEnabled: true) -> interval requires confirmation & clears cron
    const populatedCron = { name: 'SCH_Nightly', cronEnabled: true, cron: '0 2 * * 1-5' }
    const toInterval = planScheduleModeSwitch(populatedCron, 'interval')
    expect(toInterval.needsConfirmation).toBe(true)
    expect(toInterval.discardSummary).toBe('The saved cron expression will be removed')
    const afterToInterval = applyWirePatches(populatedCron, toInterval.patches)
    expect(afterToInterval['cronEnabled']).toBe(false)
    expect(Object.hasOwn(afterToInterval, 'cron')).toBe(false)
    expect(Object.hasOwn(afterToInterval, 'cronString')).toBe(false)
    expect(readScheduleEditorModel(afterToInterval).mode).toBe('interval')

    // Switching aliased cron (no cronEnabled key) -> interval clears cron without fabricating cronEnabled
    const aliasedCronOnly = { name: 'SCH_AliasOnly', cron: '0 2 * * 1-5' }
    const aliasToInterval = planScheduleModeSwitch(aliasedCronOnly, 'interval')
    expect(aliasToInterval.needsConfirmation).toBe(true)
    const afterAliasToInterval = applyWirePatches(aliasedCronOnly, aliasToInterval.patches)
    expect(afterAliasToInterval).toEqual({ name: 'SCH_AliasOnly' })
    expect(readScheduleEditorModel(afterAliasToInterval).mode).toBe('interval')

    // Switching empty interval {} -> cron needs no confirmation
    const emptyToCron = planScheduleModeSwitch({}, 'cron')
    expect(emptyToCron.needsConfirmation).toBe(false)
    expect(emptyToCron.discardSummary).toBe('')
    expect(emptyToCron.patches).toEqual([{ op: 'set', path: ['cronEnabled'], value: true }])
    expect(diffWireTrees({}, applyWirePatches({}, []))).toEqual([])
  })

  it('AT6: covers edge wire shapes, comma returnControlIDs, string outputs, controlID rows, and extended cron readbacks', () => {
    // 1. String entry in outputs[] upgrades in place when renamed; blank fieldId emits []
    const strOutRaw = {
      serviceRequestSteps: [
        {
          type: 'watchlistRequest',
          watchlistRequest: { watchlistObjectName: 'WL_STR', outputs: ['count'] },
        },
      ],
    }
    expect(
      readWatchlistEditorModel(strOutRaw).returns.find((r) => r.id === 'count')?.selected,
    ).toBe(true)
    expect(patchWatchlistReturnVariable(strOutRaw, 'count', '')).toEqual([])
    const upgraded = applyWirePatches(
      strOutRaw,
      patchWatchlistReturnVariable(strOutRaw, 'count', 'OpenCnt'),
    )
    expect(readWirePath(upgraded, [...WL_BASE, 'outputs', 0]).value).toEqual({
      id: 'count',
      name: 'OpenCnt',
    })
    expect(patchToggleWatchlistReturn(strOutRaw, '   ', true)).toEqual([])

    // 2. Toggling already-selected row with new variableName renames in place
    const renamedViaToggle = applyWirePatches(
      upgraded,
      patchToggleWatchlistReturn(upgraded, 'count', true, 'RenamedCnt'),
    )
    expect(readWirePath(renamedViaToggle, [...WL_BASE, 'outputs', 0]).value).toEqual({
      id: 'count',
      name: 'RenamedCnt',
    })

    // 3. Comma-delimited returnControlIDs preserves comma and clears when emptied
    const commaRaw = { watchlistName: 'WL_COMMA', returnControlIDs: 'count,warningThreshold' }
    const commaAdded = applyWirePatches(
      commaRaw,
      patchToggleWatchlistReturn(commaRaw, 'lastRunTime', true),
    )
    expect(commaAdded['returnControlIDs']).toBe('count,warningThreshold,lastRunTime')
    const singleRaw = { watchlistName: 'WL_ONE', returnControlIDs: 'count' }
    const emptied = applyWirePatches(
      singleRaw,
      patchToggleWatchlistReturn(singleRaw, 'count', false),
    )
    expect(Object.hasOwn(emptied, 'returnControlIDs')).toBe(false)

    // 4. controlID/variable output row shape preserved on insert and rename
    const ctlRowRaw = {
      watchlistName: 'WL_CTL',
      outputs: [{ controlID: 'count', variable: 'Cnt' }],
    }
    const ctlInserted = applyWirePatches(
      ctlRowRaw,
      patchToggleWatchlistReturn(ctlRowRaw, 'warningCount', true, 'WarnVar'),
    )
    expect(ctlInserted['outputs']).toEqual([
      { controlID: 'count', variable: 'Cnt' },
      { controlID: 'warningCount', variable: 'WarnVar' },
    ])
    const clearedId = applyWirePatches(ctlRowRaw, patchWatchlistId(ctlRowRaw, undefined))
    expect(Object.hasOwn(clearedId, 'watchlistName')).toBe(false)

    // 5. Extended cron readbacks and boundary validations
    expect(describeCronExpression('15 * * * *')).toEqual({
      valid: true,
      summary: 'Runs every hour at minute 15',
    })
    expect(describeCronExpression('30 */2 * * *')).toEqual({
      valid: true,
      summary: 'Runs every 2 hours at minute 30',
    })
    expect(describeCronExpression('0 9 * * 1')).toEqual({
      valid: true,
      summary: 'Runs at 09:00 on Monday',
    })
    expect(describeCronExpression('0 9 * * 1-3')).toEqual({
      valid: true,
      summary: 'Runs at 09:00 on Monday through Wednesday',
    })
    expect(describeCronExpression('0 9 * * 1,3,5')).toEqual({
      valid: true,
      summary: 'Runs at 09:00 on Monday, Wednesday, Friday',
    })
    expect(describeCronExpression('0 6 15 1 *')).toEqual({
      valid: true,
      summary: 'Runs at 06:00 on day 15 of January',
    })
    expect(describeCronExpression('0 6 * 1 *')).toEqual({
      valid: true,
      summary: 'Runs every day at 06:00 in January',
    })
    expect(describeCronExpression('30 15 10 * * *')).toEqual({
      valid: true,
      summary: 'Runs every day at 10:15:30',
    })
    expect(describeCronExpression('0,30 8-17 * * 1-5')).toEqual({
      valid: true,
      summary: 'Runs on cron schedule 0,30 8-17 * * 1-5',
    })
    expect(describeCronExpression('0 2 * * 1/2/3').valid).toBe(false)
    expect(describeCronExpression('0 2 * * 1-2-3').valid).toBe(false)
    expect(describeCronExpression('0 2 * * ?,1').valid).toBe(false)

    // 6. Interval edge cases (1 minute singular, negative/NaN, intervalMinutes-only fixture)
    expect(computeIntervalMinutes(-5, 'Minutes')).toBeUndefined()
    expect(computeIntervalMinutes(Number.NaN, 'Minutes')).toBeUndefined()
    expect(computeIntervalMinutes(0, 'Minutes')).toBe(0)
    expect(
      readScheduleEditorModel({ name: 'SCH_1M', interval: 1, intervalType: 'Minutes' })
        .intervalSummary,
    ).toBe('Runs every minute')
    const minsOnly = { name: 'Nightly restock', intervalMinutes: 1440 }
    expect(readScheduleEditorModel(minsOnly).intervalSummary).toBe('Runs every 1440 minutes')
    expect(planScheduleModeSwitch(minsOnly, 'cron').needsConfirmation).toBe(true)
  })
})
