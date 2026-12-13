import { describe, expect, it } from 'vite-plus/test'

import {
  buildDirectF0005UdcBinding,
  buildFieldFromDdAlias,
  lookupJdeDataDictionary,
  searchJdeObjects,
} from './jde-metadata.ts'

describe('jde-metadata catalog and builders', () => {
  it('finds Data Dictionary entries by alias, label, or UDC code', () => {
    expect(lookupJdeDataDictionary('LOTS')[0]?.alias).toBe('LOTS')
    expect(lookupJdeDataDictionary('41/L')[0]?.alias).toBe('LOTS')
    expect(lookupJdeDataDictionary('branch')[0]?.alias).toBe('MCU')
  })

  it('builds a FormFieldSpec from a DD alias with provenance, maxLength, and UDC metadata', () => {
    const field = buildFieldFromDdAlias('LOTS', ['fld-lots'])
    expect(field).toBeDefined()
    expect(field?.ddAlias).toBe('LOTS')
    expect(field?.metadataSource).toBe('jde')
    expect(field?.maxLength).toBe(1)
    expect(field?.udc).toEqual({
      sy: '41',
      rt: 'L',
    })
  })

  it('builds a direct zero-orchestration F0005 DataService binding for any UDC SY/RT', () => {
    const { key, binding } = buildDirectF0005UdcBinding('41', 'L')
    expect(key).toBe('udc_41_l')
    expect(binding.mode).toBe('query')
    // EnterpriseOne 9.2.26.2 AIS Data Service requires unprefixed DD aliases (F0005.SY/RT/KY/DL01);
    // SQL-prefixed names (F0005.DRSY) fail with HTTP 500 "Unable to initialize request".
    expect(binding.dataService).toMatchObject({
      targetName: 'F0005',
      returnControlIDs: 'F0005.KY|F0005.DL01',
      queryConditions: [
        { field: 'F0005.SY', defaultValue: '41' },
        { field: 'F0005.RT', defaultValue: 'L' },
      ],
      orderBy: [{ field: 'F0005.KY', direction: 'ASC' }],
    })
  })

  it('searches common JDE tables and forms by business description or code', () => {
    expect(searchJdeObjects('lot').some((o) => o.objectName === 'F4108')).toBe(true)
    expect(searchJdeObjects('voucher').some((o) => o.objectName === 'F0411')).toBe(true)
  })
})
