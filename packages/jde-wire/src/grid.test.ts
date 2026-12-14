import { describe, expect, it } from 'vite-plus/test'

import {
  extractJdeGridRows,
  GRID_PATH_MAX,
  GRID_ROWS_MAX,
  isCompleteEnvelope,
  isFormlessEnvelope,
  isMutationAck,
  isNamedFormAck,
  jdeBrowseGrid,
} from './grid.ts'

describe('extractJdeGridRows', () => {
  it('extracts rows from nested ServiceRequest and fs_DATABROWSE forms', () => {
    const payload = {
      jde__status: 'SUCCESS',
      ServiceRequest1: {
        fs_DATABROWSE_F41021: {
          data: {
            gridData: {
              summary: { records: 2, moreRecords: false },
              rowset: [{ F41021_LITM: 'ITEM-1' }, { F41021_LITM: 'ITEM-2' }],
            },
          },
        },
      },
    }

    const rows = extractJdeGridRows(payload, ['ServiceRequest1', 'fs_DATABROWSE_F41021'])
    expect(rows).toEqual([{ F41021_LITM: 'ITEM-1' }, { F41021_LITM: 'ITEM-2' }])
  })

  it('refuses silent truncation via moreRecords or summary.records mismatch', () => {
    const truncatedFlag = {
      ServiceRequest1: {
        fs_DATABROWSE_F41021: {
          data: {
            gridData: {
              summary: { records: 1, moreRecords: true },
              rowset: [{ F41021_LITM: 'ITEM-1' }],
            },
          },
        },
      },
    }
    expect(() =>
      extractJdeGridRows(truncatedFlag, ['ServiceRequest1', 'fs_DATABROWSE_F41021']),
    ).toThrow(RangeError)
    expect(
      extractJdeGridRows(truncatedFlag, ['ServiceRequest1', 'fs_DATABROWSE_F41021'], {
        allowMoreRecords: true,
      }),
    ).toHaveLength(1)

    const countMismatch = {
      ServiceRequest1: {
        fs_DATABROWSE_F41021: {
          data: {
            gridData: {
              summary: { records: 5, moreRecords: false },
              rowset: [{ F41021_LITM: 'ITEM-1' }],
            },
          },
        },
      },
    }
    expect(() =>
      extractJdeGridRows(countMismatch, ['ServiceRequest1', 'fs_DATABROWSE_F41021']),
    ).toThrow(RangeError)
    expect(
      extractJdeGridRows(countMismatch, ['ServiceRequest1', 'fs_DATABROWSE_F41021'], {
        matchRecords: false,
      }),
    ).toHaveLength(1)
  })

  it('ignores prototype properties and enforces bounds and envelope success', () => {
    const inherited = Object.create({
      fs_DATABROWSE_F0005: { rowset: [{ k: 'spoofed' }] },
    }) as Record<string, unknown>
    expect(() => extractJdeGridRows(inherited, ['fs_DATABROWSE_F0005'])).toThrow(RangeError)

    const failedEnvelope = {
      jde__status: 'ERROR',
      fs_DATABROWSE_F0005: { rowset: [] },
    }
    expect(() => extractJdeGridRows(failedEnvelope, ['fs_DATABROWSE_F0005'])).toThrow(RangeError)

    expect(() =>
      extractJdeGridRows(
        [],
        Array.from({ length: GRID_PATH_MAX + 1 }, () => 'a'),
      ),
    ).toThrow(RangeError)
    expect(() => extractJdeGridRows([], [], { maxRows: -1 })).toThrow(RangeError)
    expect(() =>
      extractJdeGridRows(
        Array.from({ length: GRID_ROWS_MAX + 1 }, () => ({})),
        [],
      ),
    ).toThrow(RangeError)
    expect(extractJdeGridRows([{ a: 1 }], [])).toEqual([{ a: 1 }])
  })
})

describe('jdeBrowseGrid', () => {
  it('constructs frozen browse grid descriptors and rejects invalid names or service indices', () => {
    const grid = jdeBrowseGrid('F41021', [1, 2])
    expect(grid).toEqual({ form: 'fs_DATABROWSE_F41021', services: [1, 2] })
    expect(Object.isFrozen(grid)).toBe(true)

    expect(() => jdeBrowseGrid('')).toThrow(RangeError)
    expect(() => jdeBrowseGrid('F41021 bad')).toThrow(RangeError)
    expect(() => jdeBrowseGrid('F41021', [0])).toThrow(RangeError)
  })
})

describe('positive-evidence envelope predicates', () => {
  it('validates complete and formless envelopes', () => {
    expect(isCompleteEnvelope({ jde__status: 'SUCCESS' })).toBe(true)
    expect(isFormlessEnvelope({ jde__status: 'SUCCESS' })).toBe(true)
    expect(isCompleteEnvelope(null)).toBe(false)
    expect(isCompleteEnvelope([])).toBe(false)

    const withForms = {
      ServiceRequest1: {
        forms: [{ fs_P4114_W4114A: { errors: [] } }],
      },
    }
    expect(isCompleteEnvelope(withForms)).toBe(true)
    expect(isFormlessEnvelope(withForms)).toBe(false)

    const withTruncatedGrid = {
      jde__status: 'SUCCESS',
      ServiceRequest1: {
        fs_DATABROWSE_F41021: {
          data: {
            gridData: {
              summary: { records: 2, moreRecords: false },
              rowset: [{ a: 1 }],
            },
          },
        },
      },
    }
    expect(isCompleteEnvelope(withTruncatedGrid)).toBe(false)
  })

  it('requires positive evidence for isMutationAck and rejects empty or ambiguous objects', () => {
    expect(isMutationAck({})).toBe(false)
    expect(isMutationAck(null)).toBe(false)
    expect(isMutationAck({ ok: true })).toBe(false)
    expect(isMutationAck({ forms: [{ fs_P4114_W4114A: { errors: [] } }] })).toBe(false)
    expect(isMutationAck({ jde__status: 'SUCCESS', forms: [] })).toBe(false)
    expect(isMutationAck({ jde__status: 'SUCCESS', moreRecords: true })).toBe(false)
    expect(isMutationAck({ jde__status: 'SUCCESS', warnings: ['Tolerance'] })).toBe(false)

    expect(isMutationAck({ jde__status: 'SUCCESS' })).toBe(true)
    expect(isMutationAck({ status: 'SUCCESS' })).toBe(true)
    expect(isMutationAck({ ServiceRequest1: { status: 'SUCCESS' } })).toBe(true)
    expect(
      isMutationAck({
        ServiceRequest1: { forms: [{ fs_P4114_W4114A: { errors: [] } }] },
      }),
    ).toBe(true)
    expect(
      isMutationAck({
        jde__status: 'SUCCESS',
        forms: [{ fs_P4114_W4114A: { errors: [] } }],
      }),
    ).toBe(true)
  })

  it('requires target form and error-free siblings in isNamedFormAck', () => {
    const valid = {
      ServiceRequest1: {
        forms: [
          {
            fs_P4114_W4114A: { errors: [], data: { doc: 42 } },
            fs_P4114_W4114B: { errors: [] },
          },
        ],
      },
    }
    expect(isNamedFormAck(valid, 'fs_P4114_W4114A')).toBe(true)
    expect(
      isNamedFormAck(
        valid,
        'fs_P4114_W4114A',
        (body) => (body as { data?: { doc?: number } }).data?.doc === 42,
      ),
    ).toBe(true)
    expect(
      isNamedFormAck(
        valid,
        'fs_P4114_W4114A',
        (body) => (body as { data?: { doc?: number } }).data?.doc === 99,
      ),
    ).toBe(false)
    expect(isNamedFormAck(valid, 'fs_P4114_W4114C')).toBe(false)

    const siblingError = {
      ServiceRequest1: {
        forms: [
          {
            fs_P4114_W4114A: { errors: [] },
            fs_P4114_W4114B: { errors: ['Failed sibling'] },
          },
        ],
      },
    }
    expect(isNamedFormAck(siblingError, 'fs_P4114_W4114A')).toBe(false)

    // Malformed form entries and invalid root/ServiceRequest1 envelopes must never confirm
    expect(isFormlessEnvelope(null)).toBe(false)
    expect(isMutationAck({ ServiceRequest1: { forms: ['not-a-record'] } })).toBe(false)
    expect(isMutationAck({ ServiceRequest1: { forms: [{}] } })).toBe(false)
    expect(isMutationAck({ ServiceRequest1: { forms: [{ badKey: { errors: [] } }] } })).toBe(false)
    expect(
      isMutationAck({ ServiceRequest1: { forms: [{ fs_P4114_W4114A: { errors: 'not-array' } }] } }),
    ).toBe(false)
    expect(isMutationAck({ jde__status: 'SUCCESS', forms: ['bad'] })).toBe(false)
    expect(isNamedFormAck({ ServiceRequest1: { forms: ['bad'] } }, 'fs_P4114_W4114A')).toBe(false)
  })
})
