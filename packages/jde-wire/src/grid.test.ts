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
import { REPLY_DEPTH_MAX, REPLY_NODES_MAX } from './reply-scan.ts'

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

  it('enforces exact depth, budget, count, and ancestor-path boundaries', () => {
    // Ancestor moreRecords along gridPath refuses unless allowMoreRecords is explicitly true.
    const ancestorTruncated = {
      ServiceRequest1: {
        moreRecords: true,
        fs_DATABROWSE_F41021: { rowset: [{ a: 1 }] },
      },
    }
    expect(() =>
      extractJdeGridRows(ancestorTruncated, ['ServiceRequest1', 'fs_DATABROWSE_F41021']),
    ).toThrow('Incomplete JDE grid (moreRecords is true).')
    expect(
      extractJdeGridRows(ancestorTruncated, ['ServiceRequest1', 'fs_DATABROWSE_F41021'], {
        allowMoreRecords: true,
      }),
    ).toEqual([{ a: 1 }])

    // Nested moreRecords detected at exact depth 8 and bounded at depth 9.
    const nestMoreRecords = (depth: number): Record<string, unknown> => {
      let node: Record<string, unknown> = { moreRecords: true }
      for (let i = 0; i < depth; i += 1) {
        node = { nested: node }
      }
      return { rowset: [{ a: 1 }], meta: node }
    }
    expect(() => extractJdeGridRows(nestMoreRecords(7), [])).toThrow(
      'Incomplete JDE grid (nested moreRecords is true).',
    )
    expect(extractJdeGridRows(nestMoreRecords(8), [])).toEqual([{ a: 1 }])

    // Exact gridPath, maxRows, and safe-integer bounds.
    const nestPath = (len: number): Record<string, unknown> => {
      let node: unknown = { rowset: [{ ok: 1 }] }
      for (let i = 0; i < len; i += 1) {
        node = { p: node }
      }
      return node as Record<string, unknown>
    }
    const maxPath = Array.from({ length: GRID_PATH_MAX }, () => 'p')
    expect(extractJdeGridRows(nestPath(GRID_PATH_MAX), maxPath)).toEqual([{ ok: 1 }])
    expect(() => extractJdeGridRows(nestPath(GRID_PATH_MAX + 1), [...maxPath, 'p'])).toThrow(
      'Invalid JDE grid bounds.',
    )
    expect(extractJdeGridRows([], [], { maxRows: 0 })).toEqual([])
    expect(extractJdeGridRows([{ a: 1 }], [], { maxRows: 1 })).toEqual([{ a: 1 }])
    expect(() => extractJdeGridRows([{ a: 1 }, { a: 2 }], [], { maxRows: 1 })).toThrow(
      'Missing or oversized JDE grid.',
    )
    expect(() => extractJdeGridRows([], [], { maxRows: -1 })).toThrow('Invalid JDE grid bounds.')
    expect(() => extractJdeGridRows([], [], { maxRows: 1.5 })).toThrow('Invalid JDE grid bounds.')

    // Non-record or non-array empty string errors must never count as errors: [].
    expect(isMutationAck({ ServiceRequest1: { forms: [{ fs_P4114_W4114A: null }] } })).toBe(false)
    expect(
      isMutationAck({ ServiceRequest1: { forms: [{ fs_P4114_W4114A: { errors: '' } }] } }),
    ).toBe(false)

    // Forms list length upper bound (100 allowed, 101 rejected).
    const makeForms = (n: number) => Array.from({ length: n }, () => ({ fs_A: { errors: [] } }))
    expect(isCompleteEnvelope({ ServiceRequest1: { forms: makeForms(100) } })).toBe(true)
    expect(isCompleteEnvelope({ ServiceRequest1: { forms: makeForms(101) } })).toBe(false)

    // Complete embedded grid passes isCompleteEnvelope; error envelope fails directly.
    expect(
      isCompleteEnvelope({
        jde__status: 'SUCCESS',
        ServiceRequest1: {
          fs_DATABROWSE_F41021: {
            data: {
              gridData: {
                summary: { records: 1, moreRecords: false },
                rowset: [{ a: 1 }],
              },
            },
          },
        },
      }),
    ).toBe(true)
    expect(isCompleteEnvelope({ jde__status: 'ERROR' })).toBe(false)
    expect(isFormlessEnvelope({ jde__status: 'ERROR' })).toBe(false)

    // Envelope validation enforces exact REPLY_DEPTH_MAX and REPLY_NODES_MAX boundaries on non-envelope subtrees.
    const nestExtra = (depth: number): Record<string, unknown> => {
      let node: Record<string, unknown> = {}
      for (let i = 0; i < depth; i += 1) {
        node = { extra: node }
      }
      return { jde__status: 'SUCCESS', ...node }
    }
    expect(isCompleteEnvelope(nestExtra(REPLY_DEPTH_MAX))).toBe(true)
    expect(isCompleteEnvelope(nestExtra(REPLY_DEPTH_MAX + 1))).toBe(false)

    const exactBudget = {
      jde__status: 'SUCCESS',
      extra: Array.from({ length: REPLY_NODES_MAX - 2 }, () => ({})),
    }
    const overBudget = {
      jde__status: 'SUCCESS',
      extra: Array.from({ length: REPLY_NODES_MAX - 1 }, () => ({})),
    }
    expect(isCompleteEnvelope(exactBudget)).toBe(true)
    expect(isCompleteEnvelope(overBudget)).toBe(false)

    // isNamedFormAck rejects envelopes where ServiceRequest1.forms matches but root forms does not.
    expect(
      isNamedFormAck(
        {
          ServiceRequest1: { forms: [{ fs_P4114_W4114A: { errors: [] } }] },
          forms: [{ fs_OTHER: { errors: [] } }],
        },
        'fs_P4114_W4114A',
      ),
    ).toBe(false)
    expect(
      isNamedFormAck(
        {
          ServiceRequest1: { forms: [{ fs_P4114_W4114A: { errors: [] } }] },
          forms: [{ fs_P4114_W4114A: { errors: [] } }],
        },
        'fs_P4114_W4114A',
      ),
    ).toBe(true)
  })
})
