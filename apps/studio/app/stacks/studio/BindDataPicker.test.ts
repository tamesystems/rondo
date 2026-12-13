import { describe, expect, it } from 'vite-plus/test'

import type { StackSpec } from '@tamesystems/rondo-stacks'

import { collectBindableStatePaths } from './BindDataPicker.tsx'
import { collectBindableValues, inferDdAliasFromKey } from './InspectorControls.tsx'

const SAMPLE_SPEC: StackSpec = {
  version: 1,
  meta: { id: 'lot-qa', title: 'Lot QA' },
  initialCard: 'main',
  orchestrations: {},
  cafeOneParams: { parentOrderNumber: '12' },
  initialState: {
    branchPlant: '00030',
    lots: [{ F4108_LOTN: 'LOT-88', F4108_LOTS: 'Q' }],
  },
  cards: [
    {
      id: 'main',
      title: 'Main',
      blocks: [
        {
          kind: 'form',
          id: 'frm',
          fields: [
            {
              id: 'f-mcu',
              kind: 'text',
              label: 'Branch / Plant',
              stateKey: 'branchPlant',
              ddAlias: 'MCU',
              metadataSource: 'jde',
            },
            {
              id: 'f-lots',
              kind: 'select',
              label: 'Lot Status',
              stateKey: 'targetLotStatus',
              udc: { sy: '41', rt: 'L' },
            },
          ],
          actions: [],
        },
        {
          kind: 'table',
          id: 'tbl',
          title: 'Lots',
          rowsPath: 'lots',
          selectStateKey: 'selectedLot',
          columns: [
            { key: 'F4108_LOTN', label: 'Lot #' },
            { key: 'F4108_LOTS', label: 'Status' },
          ],
        },
      ],
    },
  ],
}

describe('BindDataPicker & JDE DD/UDC provenance enrichment', () => {
  it('infers JDE Data Dictionary aliases from table-prefixed keys and common names', () => {
    expect(inferDdAliasFromKey('F4108_LOTN')).toBe('LOTN')
    expect(inferDdAliasFromKey('selectedLot.F4108_LOTS')).toBe('LOTS')
    expect(inferDdAliasFromKey('branchPlant')).toBe('MCU')
    expect(inferDdAliasFromKey('unrelatedCustomFlag')).toBeUndefined()
  })

  it('distinguishes explicit JDE provenance, inferred DD metadata, UDC codes, and CaféOne interconnects', () => {
    const values = collectBindableValues(SAMPLE_SPEC)
    const mcu = values.find((v) => v.key === 'branchPlant')
    const lots = values.find((v) => v.key === 'targetLotStatus')
    const selectedLotStatus = values.find((v) => v.key === 'selectedLot.F4108_LOTS')
    const cafeOneOrder = values.find((v) => v.key === 'parentOrderNumber')

    expect(mcu?.ddAlias).toBe('MCU')
    expect(mcu?.provenance).toBe('jde')
    expect(mcu?.valuePreview).toBe('00030')

    expect(lots?.udcCode).toBe('41/L')
    expect(lots?.provenance).toBe('inferred')

    expect(selectedLotStatus?.ddAlias).toBe('LOTS')
    expect(selectedLotStatus?.udcCode).toBe('41/L')
    expect(selectedLotStatus?.provenance).toBe('jde')

    expect(cafeOneOrder?.category).toBe('CaféOne parent')
    expect(cafeOneOrder?.provenance).toBe('cafeone')
  })

  it('does not falsely infer scalar DD/UDC metadata for list-typed row sets like `lots`', () => {
    const values = collectBindableValues(SAMPLE_SPEC)
    const lotsRowSet = values.find((v) => v.key === 'lots')
    expect(lotsRowSet?.valueType).toBe('list')
    expect(lotsRowSet?.ddAlias).toBeUndefined()
    expect(lotsRowSet?.udcCode).toBeUndefined()
  })

  it('filters bindable state paths by DD alias and UDC code', () => {
    const byDd = collectBindableStatePaths(SAMPLE_SPEC, { query: 'MCU' })
    expect(byDd.some((o) => o.key === 'branchPlant')).toBe(true)

    const byUdc = collectBindableStatePaths(SAMPLE_SPEC, { query: '41/L' })
    expect(byUdc.some((o) => o.key === 'targetLotStatus')).toBe(true)
    expect(byUdc.some((o) => o.key === 'selectedLot.F4108_LOTS')).toBe(true)
  })
})
