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
  buildFieldPatches,
  diffWireTrees,
  getFamilySchema,
  isWirePathEditable,
  isWirePathVerified,
  readWirePath,
  schemaFieldPath,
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

  it('AT1 (schema-paths): reads flat aliased Data Request snapshots via FamilySchema and edits tableName/filters/returnFields/maxRecords in place with zero shadow keys', () => {
    const flat: Record<string, unknown> = {
      name: 'DR_Flat',
      tableName: 'F0101',
      filters: [{ column: 'F0101.AN8', operator: 'EQUAL', value: '4242' }],
      returnFields: [{ column: 'F0101.ALPH' }],
      maxRecords: 100,
    }
    const view = readDataRequestModel(flat)

    expect(view.targetName).toBe('F0101')
    expect(view.maxPageSize).toBe(100)
    expect(view.mode).toBe('return_rows')
    expect(view.filterContainer).toBe('filters')
    expect(view.filters).toHaveLength(1)
    expect(view.filters[0]?.column).toBe('F0101.AN8')
    expect(view.filters[0]?.operator).toBe('EQUAL')
    expect(view.filters[0]?.value).toBe('4242')
    expect(view.filters[0]?.wirePath).toEqual(['filters', 0])
    expect(view.aggregations).toHaveLength(1)
    expect(view.aggregations[0]?.column).toBe('F0101.ALPH')
    expect(view.aggregations[0]?.wirePath).toEqual(['returnFields', 0])

    // Exact one-leaf diff on aliased tableName; never creates serviceRequestSteps or targetName shadow
    const renamed = applyWirePatches(flat, patchDataTargetName(flat, 'F0111'))
    expect(diffWireTrees(flat, renamed).map((d) => d.path)).toEqual(['tableName'])
    expect(Object.hasOwn(renamed, 'serviceRequestSteps')).toBe(false)
    expect(Object.hasOwn(renamed, 'targetName')).toBe(false)
    expect(readDataRequestModel(renamed).targetName).toBe('F0111')

    // Zero-delta no-op edits emit []
    expect(patchDataTargetName(flat, 'F0101')).toEqual([])
    expect(patchFilterConditionColumn(flat, 0, 'F0101.AN8')).toEqual([])
    expect(patchFilterConditionValue(flat, 0, '4242')).toEqual([])
    expect(patchAggregationColumn(flat, 0, 'F0101.ALPH')).toEqual([])
    expect(patchDataMoreOption(flat, 'maxPageSize', 100)).toEqual([])

    // Flat sibling edits stay flat and target exact aliased paths
    const colEdited = applyWirePatches(flat, patchFilterConditionColumn(flat, 0, 'F0101.MCU'))
    expect(diffWireTrees(flat, colEdited).map((d) => d.path)).toEqual(['filters[0].column'])
    const valEdited = applyWirePatches(colEdited, patchFilterConditionValue(colEdited, 0, '9001'))
    expect(diffWireTrees(colEdited, valEdited).map((d) => d.path)).toEqual(['filters[0].value'])
    const retEdited = applyWirePatches(valEdited, patchAggregationColumn(valEdited, 0, 'F0101.AT1'))
    expect(diffWireTrees(valEdited, retEdited).map((d) => d.path)).toEqual([
      'returnFields[0].column',
    ])
    const maxEdited = applyWirePatches(
      retEdited,
      patchDataMoreOption(retEdited, 'maxPageSize', 250),
    )
    expect(diffWireTrees(retEdited, maxEdited).map((d) => d.path)).toEqual(['maxRecords'])
    const dsEdited = applyWirePatches(
      maxEdited,
      patchDataSetVariableName(maxEdited, 'FlatAddresses'),
    )
    expect(diffWireTrees(maxEdited, dsEdited).map((d) => d.path)).toEqual(['dataSetVariableName'])
    expect(Object.hasOwn(dsEdited, 'serviceRequestSteps')).toBe(false)

    // Flat insert & delete on filters and returnFields stay flat
    const insFilter = applyWirePatches(flat, patchInsertFilterCondition(flat, 'F0101.AT1', 'C'))
    expect(Object.hasOwn(insFilter, 'serviceRequestSteps')).toBe(false)
    expect(readDataRequestModel(insFilter).filters).toHaveLength(2)
    expect(applyWirePatches(insFilter, patchDeleteFilterCondition(insFilter, 1))).toEqual(flat)

    const insRet = applyWirePatches(flat, patchInsertAggregation(flat, 'F0101.AN8'))
    expect(Object.hasOwn(insRet, 'serviceRequestSteps')).toBe(false)
    expect(readDataRequestModel(insRet).aggregations).toHaveLength(2)
    expect(applyWirePatches(insRet, patchDeleteAggregation(insRet, 1))).toEqual(flat)
  })

  it('AT2 (schema-paths): resolves nested Sample 13 and nested aliased Data Request paths via FamilySchema with one-leaf diffs and read-only unverified keys', () => {
    const nested = sample13Fixture()
    const schema = getFamilySchema('data_request')
    const targetSpec = schema.fields.find((f) => f.id === 'targetName')!
    expect(schemaFieldPath(targetSpec, nested)).toEqual([
      'serviceRequestSteps',
      0,
      'dataRequest',
      'targetName',
    ])
    expect(
      isWirePathEditable('data_request', 'serviceRequestSteps[0].dataRequest.dataServiceType'),
    ).toBe(false)
    expect(
      isWirePathEditable('data_request', 'serviceRequestSteps[0].dataRequest.targetType'),
    ).toBe(false)
    expect(
      isWirePathEditable(
        'data_request',
        'serviceRequestSteps[0].dataRequest.query.complexQuery[0].query.condition[0].operator',
      ),
    ).toBe(false)
    expect(
      isWirePathEditable(
        'data_request',
        'serviceRequestSteps[0].dataRequest.aggregation.aggregations[0].aggregation',
      ),
    ).toBe(false)
    expect(
      isWirePathEditable('data_request', 'serviceRequestSteps[0].dataRequest.targetName'),
    ).toBe(true)
    const view = readDataRequestModel(nested)
    expect(view.editableFlags.dataServiceType).toBe(false)
    expect(view.editableFlags.targetType).toBe(false)
    expect(view.editableFlags.filterOperator).toBe(false)
    expect(view.editableFlags.aggregationFunction).toBe(false)
    expect(view.editableFlags.targetName).toBe(true)
    expect(view.editableFlags.returnControlIDs).toBe(true)
    expect(view.editableFlags.dataSetVariableName).toBe(true)
    expect(view.editableFlags.countVariableName).toBe(true)

    const nextTarget = applyWirePatches(nested, patchDataTargetName(nested, 'F4102'))
    expect(diffWireTrees(nested, nextTarget).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].dataRequest.targetName',
    ])
    expect(patchDataTargetName(nested, 'F41021')).toEqual([])

    // Nested aliased keys inside serviceRequestSteps[0].dataRequest resolve to their concrete spellings
    const nestedAliased: Record<string, unknown> = {
      name: 'SREQ_NestedAlias',
      serviceRequestSteps: [
        {
          type: 'dataRequest',
          dataRequest: {
            tableName: 'F41021',
            targetType: 'table',
            dataServiceType: 'AGGREGATION',
            maxRecords: 250,
            filters: [{ name: 'F41021.MCU', operator: 'EQUAL', value: 'M30' }],
            returnFields: [{ name: 'F41021.PQOH', aggregation: 'SUM' }],
          },
        },
      ],
    }
    const aliasedView = readDataRequestModel(nestedAliased)
    expect(aliasedView.targetName).toBe('F41021')
    expect(aliasedView.maxPageSize).toBe(250)
    expect(aliasedView.filters[0]?.column).toBe('F41021.MCU')
    expect(aliasedView.aggregations[0]?.column).toBe('F41021.PQOH')
    expect(aliasedView.editableFlags.dataServiceType).toBe(false)
    expect(aliasedView.editableFlags.targetType).toBe(false)
    expect(aliasedView.editableFlags.filterOperator).toBe(false)
    expect(aliasedView.editableFlags.aggregationFunction).toBe(false)

    const a1 = applyWirePatches(nestedAliased, patchDataTargetName(nestedAliased, 'F4101'))
    expect(diffWireTrees(nestedAliased, a1).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].dataRequest.tableName',
    ])
    const a2 = applyWirePatches(a1, patchFilterConditionColumn(a1, 0, 'F4101.ITM'))
    expect(diffWireTrees(a1, a2).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].dataRequest.filters[0].name',
    ])
    const a3 = applyWirePatches(a2, patchAggregationColumn(a2, 0, 'F4101.LITM'))
    expect(diffWireTrees(a2, a3).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].dataRequest.returnFields[0].name',
    ])
    const a4 = applyWirePatches(a3, patchDataMoreOption(a3, 'maxPageSize', 300))
    expect(diffWireTrees(a3, a4).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].dataRequest.maxRecords',
    ])
    expect(
      readWirePath(a4, ['serviceRequestSteps', 0, 'dataRequest', 'dataServiceType']).value,
    ).toBe('AGGREGATION')
    expect(readWirePath(a4, ['serviceRequestSteps', 0, 'dataRequest', 'targetType']).value).toBe(
      'table',
    )
    expect(
      readWirePath(a4, ['serviceRequestSteps', 0, 'dataRequest', 'filters', 0, 'operator']).value,
    ).toBe('EQUAL')
    expect(
      readWirePath(a4, ['serviceRequestSteps', 0, 'dataRequest', 'returnFields', 0, 'aggregation'])
        .value,
    ).toBe('SUM')
  })

  it('AT3 (schema-paths): preserves opaque rows, unknown vendor keys, and malformed serviceRequestSteps: [null] byte-for-byte without throwing or fabricating containers', () => {
    const withOpaqueRows: Record<string, unknown> = {
      name: 'SREQ_OpaqueRows',
      serviceRequestSteps: [
        {
          type: 'dataRequest',
          dataRequest: {
            targetName: 'F41021',
            vendorRootTag: { nested: true },
            query: {
              matchType: 'MATCH_ALL',
              condition: [
                'opaque-condition-token',
                {
                  controlId: 'F41021.MCU',
                  operator: 'EQUAL',
                  value: [{ content: 'M30', specialValueId: 'LITERAL', vendorMeta: 7 }],
                  vendorFilterFlag: 'keep-me',
                },
              ],
            },
            aggregation: {
              aggregations: [
                null,
                {
                  column: 'F41021.PQOH',
                  aggregation: 'SUM',
                  vendorAggFlag: { preserve: 42 },
                },
              ],
            },
          },
        },
      ],
    }

    const view = readDataRequestModel(withOpaqueRows)
    expect(view.filters).toHaveLength(1)
    expect(view.filters[0]?.conditionIndex).toBe(1)
    expect(view.aggregations).toHaveLength(1)
    expect(view.aggregations[0]?.index).toBe(1)

    // No-op emits zero patches
    expect(patchFilterConditionColumn(withOpaqueRows, 0, 'F41021.MCU')).toEqual([])
    expect(patchFilterConditionValue(withOpaqueRows, 0, 'M30')).toEqual([])
    expect(patchAggregationColumn(withOpaqueRows, 0, 'F41021.PQOH')).toEqual([])

    // Single-leaf edits target raw index 1 and preserve opaque index 0 and unknown vendor keys byte-for-byte
    const e1 = applyWirePatches(
      withOpaqueRows,
      patchFilterConditionColumn(withOpaqueRows, 0, 'F41021.LOCN'),
    )
    expect(diffWireTrees(withOpaqueRows, e1).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].dataRequest.query.condition[1].controlId',
    ])
    const e2 = applyWirePatches(e1, patchFilterConditionValue(e1, 0, 'M40'))
    expect(diffWireTrees(e1, e2).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].dataRequest.query.condition[1].value[0].content',
    ])
    const e3 = applyWirePatches(e2, patchAggregationColumn(e2, 0, 'F41021.PCOM'))
    expect(diffWireTrees(e2, e3).map((d) => d.path)).toEqual([
      'serviceRequestSteps[0].dataRequest.aggregation.aggregations[1].column',
    ])

    expect(
      readWirePath(e3, ['serviceRequestSteps', 0, 'dataRequest', 'query', 'condition', 0]).value,
    ).toBe('opaque-condition-token')
    expect(
      readWirePath(e3, [
        'serviceRequestSteps',
        0,
        'dataRequest',
        'query',
        'condition',
        1,
        'vendorFilterFlag',
      ]).value,
    ).toBe('keep-me')
    expect(
      readWirePath(e3, [
        'serviceRequestSteps',
        0,
        'dataRequest',
        'query',
        'condition',
        1,
        'value',
        0,
        'vendorMeta',
      ]).value,
    ).toBe(7)
    expect(
      readWirePath(e3, ['serviceRequestSteps', 0, 'dataRequest', 'aggregation', 'aggregations', 0])
        .value,
    ).toBeNull()
    expect(
      readWirePath(e3, [
        'serviceRequestSteps',
        0,
        'dataRequest',
        'aggregation',
        'aggregations',
        1,
        'vendorAggFlag',
      ]).value,
    ).toEqual({ preserve: 42 })

    // Deleting projected index 0 deletes raw index 1, preserving opaque index 0 byte-for-byte
    const delCond = applyWirePatches(e3, patchDeleteFilterCondition(e3, 0))
    expect(
      readWirePath(delCond, ['serviceRequestSteps', 0, 'dataRequest', 'query', 'condition']).value,
    ).toEqual(['opaque-condition-token'])
    const delAgg = applyWirePatches(delCond, patchDeleteAggregation(delCond, 0))
    expect(
      readWirePath(delAgg, ['serviceRequestSteps', 0, 'dataRequest', 'aggregation', 'aggregations'])
        .value,
    ).toEqual([null])
    expect(
      readWirePath(delAgg, ['serviceRequestSteps', 0, 'dataRequest', 'vendorRootTag']).value,
    ).toEqual({
      nested: true,
    })

    // Malformed serviceRequestSteps: [null] never throws or fabricates nested containers
    const nullStep: Record<string, unknown> = {
      name: 'DR_NullStep',
      serviceRequestSteps: [null],
      vendorExtra: 'untouched',
    }
    expect(readDataRequestModel(nullStep).targetName).toBe('')
    for (const patches of [
      patchDataTargetName(nullStep, 'F41021'),
      patchDataSetVariableName(nullStep, 'Rows'),
      patchInsertFilterCondition(nullStep, 'F41021.MCU', 'M30'),
      patchInsertAggregation(nullStep, 'F41021.PQOH'),
      patchDataMoreOption(nullStep, 'maxPageSize', 500),
      patchDataSortRows(nullStep, [{ column: 'F41021.MCU', direction: 'ASC' }]),
    ]) {
      expect(patches).toEqual([])
      expect(applyWirePatches(nullStep, patches)).toEqual(nullStep)
    }

    // Malformed serviceRequestSteps: [null] alongside flat tableName edits tableName cleanly
    const nullStepWithFlat: Record<string, unknown> = {
      name: 'DR_NullStepFlat',
      tableName: 'F0101',
      serviceRequestSteps: [null],
    }
    expect(readDataRequestModel(nullStepWithFlat).targetName).toBe('F0101')
    const editedFlat = applyWirePatches(
      nullStepWithFlat,
      patchDataTargetName(nullStepWithFlat, 'F0111'),
    )
    expect(diffWireTrees(nullStepWithFlat, editedFlat).map((d) => d.path)).toEqual(['tableName'])
    expect(editedFlat['serviceRequestSteps']).toEqual([null])
  })

  it('AT4 (schema-paths): seeds empty Data Request snapshot {} through FamilySchema buildFieldPatches cleanly', () => {
    const schema = getFamilySchema('data_request')
    const patches = patchDataTargetName({}, 'F41021')
    expect(patches).toEqual(buildFieldPatches(schema, {}, 'targetName', 'F41021'))
    const seeded = applyWirePatches({}, patches)
    expect(seeded).toEqual({
      serviceRequestSteps: [{ type: 'dataRequest', dataRequest: { targetName: 'F41021' } }],
    })
    assertNoFlatRootShadows(seeded)
  })
})
