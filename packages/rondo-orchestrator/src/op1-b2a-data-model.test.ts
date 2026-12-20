import { describe, expect, it } from 'vite-plus/test'

import {
  DATA_OPERATOR_LABELS,
  formatDataFilterSentence,
  patchAggregationColumn,
  patchCountVariableName,
  patchDataGroupByRows,
  patchDataMoreOption,
  patchDataSetVariableName,
  patchDataSortRows,
  patchDataTargetName,
  patchDeleteAggregation,
  patchDeleteFilterCondition,
  patchFilterConditionColumn,
  patchFilterConditionValue,
  patchFilterMatchType,
  patchInsertAggregation,
  patchInsertFilterCondition,
  patchToggleAllReturnColumns,
  patchToggleReturnColumn,
  readDataRequestModel,
  summarizeDataMoreOptions,
} from './data-request-model.ts'
import {
  applyWirePatches,
  diffWireTrees,
  isWirePathVerified,
  readWirePath,
  UNVERIFIED_WIRE_SPELLINGS,
} from './graph-ir.ts'
import { factTexts, summaryText } from './inspector-primitives.tsx'

function sample13Fixture(): Record<string, unknown> {
  return {
    name: 'SREQ_F41021Agg',
    omwObjectName: 'SREQ_13JDE',
    shortDesc: 'Inventory aggregation',
    productCode: '41',
    serviceRequestSteps: [
      {
        type: 'dataRequest',
        dataRequest: {
          targetName: 'F41021',
          targetType: 'table',
          dataServiceType: 'AGGREGATION',
          maxPageSize: '500',
          dataSetVariableName: 'InventoryRows',
          countVariableName: 'RowCount',
          returnControlIDs: 'F41021.MCU|F41021.LITM',
          query: {
            autoClear: true,
            autoFind: true,
            complexQuery: [
              {
                query: {
                  matchType: 'MATCH_ALL',
                  condition: [
                    {
                      controlId: 'F41021.MCU',
                      operator: 'EQUAL',
                      value: [{ content: 'M30', specialValueId: 'LITERAL' }],
                    },
                  ],
                },
              },
            ],
          },
          aggregation: {
            aggregations: [{ aggregation: 'SUM', column: 'F41021.PQOH' }],
          },
        },
      },
    ],
  }
}

function directConditionFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_F0101Browse',
    serviceRequestSteps: [
      {
        type: 'dataRequest',
        dataRequest: {
          targetName: 'F0101',
          targetType: 'table',
          dataServiceType: 'BROWSE',
          maxPageSize: 500,
          findOnEntry: 'TRUE',
          returnControlIDs: 'F0101.AN8|F0101.ALPH',
          query: {
            matchType: 'MATCH_ANY',
            condition: [
              {
                controlId: 'F0101.AT1',
                operator: 'EQUAL',
                value: [{ content: 'C', specialValueId: 'LITERAL' }],
              },
            ],
          },
        },
      },
    ],
  }
}

function assertNoFlatRootShadows(doc: Readonly<Record<string, unknown>>): void {
  for (const shadow of [
    'targetName',
    'targetType',
    'dataServiceType',
    'returnControlIDs',
    'dataSetVariableName',
    'countVariableName',
    'maxPageSize',
    'maxRecords',
    'pageSize',
    'findOnEntry',
    'allowCache',
    'cacheTime',
    'enableNextPageProcessing',
    'outputType',
    'includeEmptyQueryValues',
    'includeCount',
    'filters',
    'returnFields',
    'query',
    'aggregation',
    'orderBy',
  ]) {
    expect(Object.hasOwn(doc, shadow), `unexpected flat shadow key ${shadow}`).toBe(false)
  }
}

describe('op1-b2a pure Data Request model and surgical WirePatch builders', () => {
  it('AT1: reads Sample 13 fixture losslessly, detects Summarize vs Return rows mode, splits returnControlIDs, and formats filter sentences', () => {
    const sample13 = sample13Fixture()
    const view = readDataRequestModel(sample13)

    expect(view.targetName).toBe('F41021')
    expect(view.targetType).toBe('table')
    expect(view.dataServiceType).toBe('AGGREGATION')
    expect(view.mode).toBe('summarize')
    expect(view.returnControlIDs).toBe('F41021.MCU|F41021.LITM')
    expect(view.returnColumns).toEqual(['F41021.MCU', 'F41021.LITM'])
    expect(view.dataSetVariableName).toBe('InventoryRows')
    expect(view.countVariableName).toBe('RowCount')
    expect(view.maxPageSize).toBe(500)
    expect(view.autoFind).toBe(true)
    expect(view.autoClear).toBe(true)
    expect(view.filterContainer).toBe('complexQuery')
    expect(view.filterMatchType).toBe('MATCH_ALL')
    expect(view.filters).toHaveLength(1)
    expect(view.filters[0]?.column).toBe('F41021.MCU')
    expect(view.filters[0]?.operator).toBe('EQUAL')
    expect(view.filters[0]?.value).toBe('M30')
    expect(view.filters[0]?.values).toEqual(['M30'])
    expect(view.filters[0]?.specialValueId).toBe('LITERAL')
    expect(formatDataFilterSentence(view.filters[0]!)).toBe('F41021.MCU equals M30')
    expect(DATA_OPERATOR_LABELS['EQUAL']).toBe('equals')
    expect(DATA_OPERATOR_LABELS['BETWEEN']).toBe('is between')

    expect(view.aggregations).toHaveLength(1)
    expect(view.aggregations[0]?.column).toBe('F41021.PQOH')
    expect(view.aggregations[0]?.aggregation).toBe('SUM')

    // Return rows mode detection from BROWSE dataServiceType
    const browseView = readDataRequestModel(directConditionFixture())
    expect(browseView.mode).toBe('return_rows')
    expect(browseView.filterContainer).toBe('condition')
    expect(browseView.filterMatchType).toBe('MATCH_ANY')
    expect(browseView.returnColumns).toEqual(['F0101.AN8', 'F0101.ALPH'])
    expect(formatDataFilterSentence(browseView.filters[0]!)).toBe('F0101.AT1 equals C')

    // Multi-value BETWEEN filter sentence
    expect(
      formatDataFilterSentence({
        index: 0,
        blockIndex: 0,
        conditionIndex: 0,
        wirePath: [],
        column: 'F41021.PQOH',
        operator: 'BETWEEN',
        value: '10',
        secondValue: '50',
        values: ['10', '50'],
        specialValueId: undefined,
      }),
    ).toBe('F41021.PQOH is between 10 and 50')
  })

  it('AT2: applies surgical nested WirePatches preserving maxPageSize type, filter container, sort/groupBy, container seeding, and zero flat root shadow keys', () => {
    const base = sample13Fixture()

    // Target name, variable names
    const targetNext = applyWirePatches(base, patchDataTargetName(base, 'F4101'))
    expect(diffWireTrees(base, targetNext).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].dataRequest.targetName',
    ])
    assertNoFlatRootShadows(targetNext)

    const dsNext = applyWirePatches(base, patchDataSetVariableName(base, 'StockRows'))
    expect(diffWireTrees(base, dsNext).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].dataRequest.dataSetVariableName',
    ])
    assertNoFlatRootShadows(dsNext)

    const cntNext = applyWirePatches(base, patchCountVariableName(base, 'StockCount'))
    expect(diffWireTrees(base, cntNext).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].dataRequest.countVariableName',
    ])
    assertNoFlatRootShadows(cntNext)

    // Toggle individual and all return columns
    const addedCol = applyWirePatches(base, patchToggleReturnColumn(base, 'F41021.LOCN', true))
    expect(
      readWirePath(addedCol, ['serviceRequestSteps', 0, 'dataRequest', 'returnControlIDs']).value,
    ).toBe('F41021.MCU|F41021.LITM|F41021.LOCN')
    const removedCol = applyWirePatches(
      addedCol,
      patchToggleReturnColumn(addedCol, 'F41021.LITM', false),
    )
    expect(
      readWirePath(removedCol, ['serviceRequestSteps', 0, 'dataRequest', 'returnControlIDs']).value,
    ).toBe('F41021.MCU|F41021.LOCN')

    const allOn = applyWirePatches(
      base,
      patchToggleAllReturnColumns(base, ['F41021.MCU', 'F41021.LOCN', 'F41021.LOTN'], true),
    )
    expect(readDataRequestModel(allOn).returnColumns).toEqual([
      'F41021.MCU',
      'F41021.LITM',
      'F41021.LOCN',
      'F41021.LOTN',
    ])
    const someOff = applyWirePatches(
      allOn,
      patchToggleAllReturnColumns(allOn, ['F41021.MCU', 'F41021.LOCN'], false),
    )
    expect(readDataRequestModel(someOff).returnColumns).toEqual(['F41021.LITM', 'F41021.LOTN'])

    // Filter matchType, insert, column, value, delete inside complexQuery container
    const matchAny = applyWirePatches(base, patchFilterMatchType(base, 'MATCH_ANY'))
    expect(diffWireTrees(base, matchAny).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].dataRequest.query.complexQuery[0].query.matchType',
    ])
    const insertedFilter = applyWirePatches(
      base,
      patchInsertFilterCondition(base, 'F41021.LITM', '210'),
    )
    expect(readDataRequestModel(insertedFilter).filters).toHaveLength(2)
    expect(
      readWirePath(insertedFilter, [
        'serviceRequestSteps',
        0,
        'dataRequest',
        'query',
        'complexQuery',
        0,
        'query',
        'condition',
        1,
      ]).value,
    ).toEqual({
      controlId: 'F41021.LITM',
      value: [{ content: '210', specialValueId: 'LITERAL' }],
    })
    const editedCol = applyWirePatches(
      insertedFilter,
      patchFilterConditionColumn(insertedFilter, 1, 'F41021.ITM'),
    )
    expect(diffWireTrees(insertedFilter, editedCol).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].dataRequest.query.complexQuery[0].query.condition[1].controlId',
    ])
    const editedVal = applyWirePatches(editedCol, patchFilterConditionValue(editedCol, 1, '999'))
    expect(diffWireTrees(editedCol, editedVal).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].dataRequest.query.complexQuery[0].query.condition[1].value[0].content',
    ])
    const deletedFilter = applyWirePatches(editedVal, patchDeleteFilterCondition(editedVal, 1))
    expect(deletedFilter).toEqual(base)

    // Preserves direct query.condition container when already used
    const direct = directConditionFixture()
    const directMatch = applyWirePatches(direct, patchFilterMatchType(direct, 'MATCH_ALL'))
    expect(diffWireTrees(direct, directMatch).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].dataRequest.query.matchType',
    ])
    expect(
      readWirePath(directMatch, ['serviceRequestSteps', 0, 'dataRequest', 'query', 'complexQuery'])
        .present,
    ).toBe(false)
    const directInsert = applyWirePatches(
      direct,
      patchInsertFilterCondition(direct, 'F0101.MCU', 'M30'),
    )
    expect(
      readWirePath(directInsert, [
        'serviceRequestSteps',
        0,
        'dataRequest',
        'query',
        'condition',
        1,
        'controlId',
      ]).value,
    ).toBe('F0101.MCU')
    expect(
      readWirePath(directInsert, ['serviceRequestSteps', 0, 'dataRequest', 'query', 'complexQuery'])
        .present,
    ).toBe(false)

    // Aggregations: insert, edit column, delete
    const aggAdded = applyWirePatches(base, patchInsertAggregation(base, 'F41021.PCOM'))
    expect(readDataRequestModel(aggAdded).aggregations).toHaveLength(2)
    expect(
      readWirePath(aggAdded, [
        'serviceRequestSteps',
        0,
        'dataRequest',
        'aggregation',
        'aggregations',
        1,
      ]).value,
    ).toEqual({ column: 'F41021.PCOM' })
    const aggEdited = applyWirePatches(aggAdded, patchAggregationColumn(aggAdded, 1, 'F41021.HCOM'))
    expect(diffWireTrees(aggAdded, aggEdited).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].dataRequest.aggregation.aggregations[1].column',
    ])
    const aggDeleted = applyWirePatches(aggEdited, patchDeleteAggregation(aggEdited, 1))
    expect(aggDeleted).toEqual(base)

    // Sort and Group by
    const sorted = applyWirePatches(
      base,
      patchDataSortRows(base, [{ column: 'F41021.MCU', direction: 'DESC' }]),
    )
    expect(readDataRequestModel(sorted).sortRows).toEqual([
      { column: 'F41021.MCU', direction: 'DESC' },
    ])
    const grouped = applyWirePatches(
      sorted,
      patchDataGroupByRows(sorted, ['F41021.MCU', 'F41021.LITM']),
    )
    expect(readDataRequestModel(grouped).groupByColumns).toEqual(['F41021.MCU', 'F41021.LITM'])
    assertNoFlatRootShadows(grouped)

    // More options: string maxPageSize preserved as string, numeric maxPageSize preserved as number
    const strMax = applyWirePatches(base, patchDataMoreOption(base, 'maxPageSize', 1000))
    expect(
      readWirePath(strMax, ['serviceRequestSteps', 0, 'dataRequest', 'maxPageSize']).value,
    ).toBe('1000')
    const numMax = applyWirePatches(direct, patchDataMoreOption(direct, 'maxPageSize', 1000))
    expect(
      readWirePath(numMax, ['serviceRequestSteps', 0, 'dataRequest', 'maxPageSize']).value,
    ).toBe(1000)

    // All remaining more options land only under serviceRequestSteps[0].dataRequest.*
    let moreDoc: Record<string, unknown> = base
    const optionUpdates = [
      ['findOnEntry', true, 'serviceRequestSteps[0].dataRequest.findOnEntry'],
      ['pageSize', 50, 'serviceRequestSteps[0].dataRequest.pageSize'],
      [
        'enableNextPageProcessing',
        true,
        'serviceRequestSteps[0].dataRequest.enableNextPageProcessing',
      ],
      ['allowCache', true, 'serviceRequestSteps[0].dataRequest.allowCache'],
      ['cacheTime', 120, 'serviceRequestSteps[0].dataRequest.cacheTime'],
      ['query.autoFind', false, 'serviceRequestSteps[0].dataRequest.query.autoFind'],
      ['query.autoClear', false, 'serviceRequestSteps[0].dataRequest.query.autoClear'],
      ['outputType', 'GRID_DATA', 'serviceRequestSteps[0].dataRequest.outputType'],
      [
        'includeEmptyQueryValues',
        true,
        'serviceRequestSteps[0].dataRequest.includeEmptyQueryValues',
      ],
      ['includeCount', true, 'serviceRequestSteps[0].dataRequest.includeCount'],
    ] as const
    for (const [key, val, expectedPath] of optionUpdates) {
      const next = applyWirePatches(moreDoc, patchDataMoreOption(moreDoc, key, val as never))
      expect(diffWireTrees(moreDoc, next).map((d) => d.path)).toEqual([expectedPath])
      assertNoFlatRootShadows(next)
      moreDoc = next
    }

    // Seeds serviceRequestSteps[0].dataRequest when absent
    const seeded = applyWirePatches({}, patchDataTargetName({}, 'F4101'))
    expect(seeded).toEqual({
      serviceRequestSteps: [{ type: 'dataRequest', dataRequest: { targetName: 'F4101' } }],
    })
    assertNoFlatRootShadows(seeded)
  })

  it('AT3: exposes editableFlags backed by isWirePathVerified returning false for all 4 unverified paths and leaves saved unverified values untouched on sibling edits', () => {
    const base = sample13Fixture()
    const view = readDataRequestModel(base)

    expect(view.editableFlags.dataServiceType).toBe(false)
    expect(view.editableFlags.targetType).toBe(false)
    expect(view.editableFlags.filterOperator).toBe(false)
    expect(view.editableFlags.aggregationFunction).toBe(false)
    expect(view.editableFlags.targetName).toBe(true)
    expect(view.editableFlags.returnControlIDs).toBe(true)
    expect(view.editableFlags.dataSetVariableName).toBe(true)
    expect(view.editableFlags.countVariableName).toBe(true)

    // Cross-check directly against isWirePathVerified and UNVERIFIED_WIRE_SPELLINGS
    expect(
      isWirePathVerified('data_request', 'serviceRequestSteps[0].dataRequest.dataServiceType'),
    ).toBe(false)
    expect(
      isWirePathVerified('data_request', 'serviceRequestSteps[0].dataRequest.targetType'),
    ).toBe(false)
    expect(
      isWirePathVerified(
        'data_request',
        'serviceRequestSteps[0].dataRequest.query.complexQuery[0].query.condition[0].operator',
      ),
    ).toBe(false)
    expect(
      isWirePathVerified(
        'data_request',
        'serviceRequestSteps[0].dataRequest.aggregation.aggregations[0].aggregation',
      ),
    ).toBe(false)
    expect(UNVERIFIED_WIRE_SPELLINGS.some((spec) => spec.componentId === 'data_request')).toBe(true)

    // Editing verified sibling fields preserves operator, aggregation, dataServiceType, and targetType byte-for-byte
    const step1 = applyWirePatches(base, patchFilterConditionValue(base, 0, 'M40'))
    const step2 = applyWirePatches(step1, patchFilterConditionColumn(step1, 0, 'F41021.LOCN'))
    const step3 = applyWirePatches(step2, patchAggregationColumn(step2, 0, 'F41021.PCOM'))

    expect(
      readWirePath(step3, ['serviceRequestSteps', 0, 'dataRequest', 'dataServiceType']).value,
    ).toBe('AGGREGATION')
    expect(readWirePath(step3, ['serviceRequestSteps', 0, 'dataRequest', 'targetType']).value).toBe(
      'table',
    )
    expect(
      readWirePath(step3, [
        'serviceRequestSteps',
        0,
        'dataRequest',
        'query',
        'complexQuery',
        0,
        'query',
        'condition',
        0,
        'operator',
      ]).value,
    ).toBe('EQUAL')
    expect(
      readWirePath(step3, [
        'serviceRequestSteps',
        0,
        'dataRequest',
        'aggregation',
        'aggregations',
        0,
        'aggregation',
      ]).value,
    ).toBe('SUM')

    const changedPaths = diffWireTrees(base, step3).map((d) => d.path)
    expect(changedPaths).toEqual([
      'serviceRequestSteps[0].dataRequest.query.complexQuery[0].query.condition[0].controlId',
      'serviceRequestSteps[0].dataRequest.query.complexQuery[0].query.condition[0].value[0].content',
      'serviceRequestSteps[0].dataRequest.aggregation.aggregations[0].column',
    ])
  })

  it('AT4: summarizes configured Data Request more options as non-zero InspectorFacts with zero empty or zero-count entries', () => {
    const configured = readDataRequestModel({
      serviceRequestSteps: [
        {
          type: 'dataRequest',
          dataRequest: {
            targetName: 'F41021',
            allowCache: true,
            maxPageSize: 500,
            query: { autoFind: true },
          },
        },
      ],
    })
    const facts = summarizeDataMoreOptions(configured)
    const texts = factTexts(facts)
    expect(facts.length).toBeGreaterThanOrEqual(3)
    expect(texts.length).toBe(facts.length)
    for (const text of texts) {
      expect(text.trim()).not.toBe('')
      expect(text).not.toMatch(/\b0\b/)
    }
    expect(summaryText(facts)).toContain('500')
    expect(summaryText(facts)).toContain('Cached')
    expect(summaryText(facts)).toContain('Find on entry')

    // Empty/zero/disabled options produce zero summary facts
    const empty = readDataRequestModel({
      serviceRequestSteps: [
        {
          type: 'dataRequest',
          dataRequest: {
            targetName: 'F41021',
            allowCache: false,
            maxPageSize: 0,
            pageSize: 0,
            cacheTime: 0,
            outputType: '',
            query: { autoFind: false, autoClear: false },
          },
        },
      ],
    })
    expect(summarizeDataMoreOptions(empty)).toEqual([])
    expect(summaryText(summarizeDataMoreOptions(empty))).toBe('')
  })

  it('AT5: handles edge shapes cleanly (no-ops, clears, BETWEEN second value, unary operators, string findOnEntry/groupBy, multi-block complexQuery, out-of-range guards)', () => {
    const base = sample13Fixture()

    // No-op edits emit zero patches
    expect(patchDataTargetName(base, 'F41021')).toEqual([])
    expect(patchDataSetVariableName(base, 'InventoryRows')).toEqual([])
    expect(patchCountVariableName(base, 'RowCount')).toEqual([])
    expect(patchToggleReturnColumn(base, 'F41021.MCU', true)).toEqual([])
    expect(patchToggleReturnColumn(base, 'F41021.MISSING', false)).toEqual([])
    expect(patchFilterMatchType(base, 'MATCH_ALL')).toEqual([])
    expect(patchFilterConditionColumn(base, 0, 'F41021.MCU')).toEqual([])
    expect(patchFilterConditionValue(base, 0, 'M30')).toEqual([])
    expect(patchAggregationColumn(base, 0, 'F41021.PQOH')).toEqual([])
    expect(patchDataMoreOption(base, 'maxPageSize', '500')).toEqual([])

    // Out-of-range indices emit zero patches
    expect(patchFilterConditionColumn(base, 99, 'X')).toEqual([])
    expect(patchFilterConditionValue(base, 99, 'X')).toEqual([])
    expect(patchFilterConditionValue(base, 0, 'X', -1)).toEqual([])
    expect(patchDeleteFilterCondition(base, 99)).toEqual([])
    expect(patchAggregationColumn(base, 99, 'X')).toEqual([])
    expect(patchDeleteAggregation(base, 99)).toEqual([])

    // Clearing optional fields with empty string or undefined removes only that key
    const clearedVars = applyWirePatches(base, [
      ...patchDataSetVariableName(base, ''),
      ...patchCountVariableName(base, ''),
      ...patchDataMoreOption(base, 'maxPageSize', undefined),
    ])
    expect(
      readWirePath(clearedVars, ['serviceRequestSteps', 0, 'dataRequest', 'dataSetVariableName'])
        .present,
    ).toBe(false)
    expect(
      readWirePath(clearedVars, ['serviceRequestSteps', 0, 'dataRequest', 'countVariableName'])
        .present,
    ).toBe(false)
    expect(
      readWirePath(clearedVars, ['serviceRequestSteps', 0, 'dataRequest', 'maxPageSize']).present,
    ).toBe(false)

    // BETWEEN second value insertion & update
    const withSecond = applyWirePatches(base, patchFilterConditionValue(base, 0, 'M40', 1))
    expect(readDataRequestModel(withSecond).filters[0]?.values).toEqual(['M30', 'M40'])
    expect(readDataRequestModel(withSecond).filters[0]?.secondValue).toBe('M40')
    const updatedSecond = applyWirePatches(
      withSecond,
      patchFilterConditionValue(withSecond, 0, 'M50', 1),
    )
    expect(readDataRequestModel(updatedSecond).filters[0]?.secondValue).toBe('M50')

    // Unary operator sentence formatting
    expect(
      formatDataFilterSentence({
        index: 0,
        blockIndex: 0,
        conditionIndex: 0,
        wirePath: [],
        column: 'F41021.LOTN',
        operator: 'BLANK',
        value: '',
        secondValue: undefined,
        values: [],
        specialValueId: undefined,
      }),
    ).toBe('F41021.LOTN is blank')

    // String findOnEntry preservation ('TRUE' -> 'FALSE') & string-array groupBy preservation
    const strDoc: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'dataRequest',
          dataRequest: {
            targetName: 'F41021',
            findOnEntry: 'TRUE',
            aggregation: {
              groupBy: ['F41021.MCU'],
              orderBy: [{ column: 'F41021.MCU', direction: 'ASC' }],
              includeCount: false,
            },
          },
        },
      ],
    }
    const strView = readDataRequestModel(strDoc)
    expect(strView.groupByColumns).toEqual(['F41021.MCU'])
    expect(strView.sortRows).toEqual([{ column: 'F41021.MCU', direction: 'ASC' }])
    expect(summarizeDataMoreOptions(strView)).toContain('Find on entry')

    const toggledFind = applyWirePatches(strDoc, patchDataMoreOption(strDoc, 'findOnEntry', false))
    expect(
      readWirePath(toggledFind, ['serviceRequestSteps', 0, 'dataRequest', 'findOnEntry']).value,
    ).toBe('FALSE')

    const updatedGroup = applyWirePatches(
      strDoc,
      patchDataGroupByRows(strDoc, ['F41021.MCU', 'F41021.LOCN']),
    )
    expect(
      readWirePath(updatedGroup, [
        'serviceRequestSteps',
        0,
        'dataRequest',
        'aggregation',
        'groupBy',
      ]).value,
    ).toEqual(['F41021.MCU', 'F41021.LOCN'])

    const clearedGroupAndSort = applyWirePatches(updatedGroup, [
      ...patchDataGroupByRows(updatedGroup, []),
      ...patchDataSortRows(updatedGroup, []),
    ])
    expect(
      readWirePath(clearedGroupAndSort, [
        'serviceRequestSteps',
        0,
        'dataRequest',
        'aggregation',
        'groupBy',
      ]).present,
    ).toBe(false)
    expect(
      readWirePath(clearedGroupAndSort, [
        'serviceRequestSteps',
        0,
        'dataRequest',
        'aggregation',
        'orderBy',
      ]).present,
    ).toBe(false)

    // Aggregation-nested includeCount preserved when present
    const toggledAggCnt = applyWirePatches(
      strDoc,
      patchDataMoreOption(strDoc, 'includeCount', true),
    )
    expect(
      readWirePath(toggledAggCnt, [
        'serviceRequestSteps',
        0,
        'dataRequest',
        'aggregation',
        'includeCount',
      ]).value,
    ).toBe(true)

    // Inferred summarize mode when dataServiceType is absent but aggregations exist
    const inferred = readDataRequestModel({
      serviceRequestSteps: [
        {
          type: 'dataRequest',
          dataRequest: {
            targetName: 'F41021',
            aggregation: { aggregations: [{ column: 'F41021.PQOH' }] },
          },
        },
      ],
    })
    expect(inferred.mode).toBe('summarize')
    expect(readDataRequestModel({}).mode).toBe('return_rows')

    // Seeding fresh empty snapshot on insert filter condition and aggregation
    const seededFilter = applyWirePatches({}, patchInsertFilterCondition({}, 'F41021.MCU', '30'))
    expect(readDataRequestModel(seededFilter).filters).toHaveLength(1)
    expect(readDataRequestModel(seededFilter).filterMatchType).toBe('MATCH_ALL')
    assertNoFlatRootShadows(seededFilter)

    const seededAgg = applyWirePatches({}, patchInsertAggregation({}, 'F41021.PQOH', 'TotalOnHand'))
    expect(readDataRequestModel(seededAgg).aggregations).toHaveLength(1)
    expect(readDataRequestModel(seededAgg).aggregations[0]?.alias).toBe('TotalOnHand')
    assertNoFlatRootShadows(seededAgg)
  })
})
