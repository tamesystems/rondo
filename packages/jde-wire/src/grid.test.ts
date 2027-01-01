import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  extractJdeGridRows,
  GRID_PATH_MAX,
  GRID_ROWS_MAX,
  isCompleteEnvelope,
  isFormlessEnvelope,
  isMutationAck,
  isMutationConfirmationEvidence,
  isNamedFormAck,
  jdeBrowseGrid,
} from './grid.ts'
import { REPLY_DEPTH_MAX, REPLY_NODES_MAX } from './reply-scan.ts'

describe('extractJdeGridRows', () => {
  it('bounds metadata key discovery and leaves row arrays opaque', () => {
    let enumerations = 0
    const rows = new Proxy([{ moreRecords: true }], {
      ownKeys(target) {
        enumerations += 1
        return Reflect.ownKeys(target)
      },
    })
    const metadata = Object.fromEntries(
      Array.from({ length: REPLY_NODES_MAX - 3 }, (_, i) => [i, 0]),
    )
    expect(() => extractJdeGridRows({ F: { rowset: rows, metadata } }, ['F'])).not.toThrow()
    expect(enumerations).toBe(0)
    metadata.extra = 0
    expect(() => extractJdeGridRows({ F: { rowset: rows, metadata } }, ['F'])).toThrow(
      'metadata budget exceeded',
    )
  })

  it('refuses incomplete structures after primitive fields spend the budget', () => {
    const extra = Object.fromEntries(Array.from({ length: REPLY_NODES_MAX }, (_, i) => [i, 0]))
    expect(isCompleteEnvelope({ extra })).toBe(false)
  })

  it('accepts valid grids at the public size, paging, and path boundaries', () => {
    const direct = {
      rowset: [{ id: 1 }],
      summary: { records: '1' },
      moreRecords: false,
      metadata: null,
    }
    expect(() => extractJdeGridRows({ F: direct }, ['F'])).not.toThrow()
    expect(() =>
      extractJdeGridRows({ rowset: [], summary: { records: 0 } }, [], { maxRows: 0 }),
    ).not.toThrow()
    expect(() =>
      extractJdeGridRows({ F: { ...direct, moreRecords: true, summary: { records: 2 } } }, ['F'], {
        maxRows: 1,
        allowMoreRecords: true,
        matchRecords: false,
      }),
    ).not.toThrow()
    const fullPath = Array.from({ length: GRID_PATH_MAX }, () => 'F')
    expect(() =>
      extractJdeGridRows(
        fullPath.reduce<unknown>((value) => ({ F: value }), direct),
        fullPath,
      ),
    ).not.toThrow()
    const deepMetadata = Array.from({ length: 7 }).reduce<unknown>((value) => ({ nested: value }), {
      moreRecords: false,
    })
    expect(() => extractJdeGridRows({ ...direct, metadata: deepMetadata }, [])).not.toThrow()
    expect(() => jdeBrowseGrid('F41021', [1])).not.toThrow()
    expect(() => isMutationAck({ status: 'SUCCESS', metadata: null })).not.toThrow()
    expect(() => isMutationAck({ forms: [{ fs_A: null }] })).not.toThrow()
    expect(() =>
      isNamedFormAck({ ServiceRequest1: { forms: [{ fs_A: { errors: [] } }] } }, 'fs_A'),
    ).not.toThrow()
  })

  it('refuses competing direct and nested rowsets', () => {
    const payload = { F: { rowset: [], data: { gridData: { rowset: [{ id: 7 }] } } } }
    expect(() => extractJdeGridRows(payload, ['F'])).toThrow(RangeError)
  })

  it('checks the owner count when a path selects the rowset', () => {
    const payload = { summary: { records: 2 }, rowset: [] }
    expect(() => extractJdeGridRows(payload, ['rowset'])).toThrow(RangeError)
  })

  it('accepts a complete direct rowset at the path and row limits', () => {
    const path = [...Array.from({ length: GRID_PATH_MAX - 1 }, () => 'p'), 'rowset']
    let owner: unknown = { rowset: [], summary: { records: '0', moreRecords: false } }
    for (const key of path.slice(0, -1)) {
      owner = { [key]: owner }
    }
    expect(() => extractJdeGridRows(owner, path, { maxRows: 0 })).not.toThrow()
  })

  it('requires the explicitly selected rowset even when a nested grid exists', () => {
    const payload = { data: { gridData: { rowset: [] } } }
    expect(() => extractJdeGridRows(payload, ['rowset'])).toThrow(RangeError)
  })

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
    const readPartialPage = () =>
      extractJdeGridRows(truncatedFlag, ['ServiceRequest1', 'fs_DATABROWSE_F41021'], {
        allowMoreRecords: true,
      })
    expect(readPartialPage).not.toThrow()
    expect(readPartialPage()).toHaveLength(1)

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
    const readWithoutCount = () =>
      extractJdeGridRows(countMismatch, ['ServiceRequest1', 'fs_DATABROWSE_F41021'], {
        matchRecords: false,
      })
    expect(readWithoutCount).not.toThrow()
    expect(readWithoutCount()).toHaveLength(1)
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
    const browse = () => jdeBrowseGrid('F41021', [1, 2])
    expect(browse).not.toThrow()
    const grid = browse()
    expect(grid).toEqual({ form: 'fs_DATABROWSE_F41021', services: [1, 2] })
    expect(Object.isFrozen(grid)).toBe(true)

    expect(() => jdeBrowseGrid('')).toThrow(RangeError)
    expect(() => jdeBrowseGrid('F41021 bad')).toThrow(RangeError)
    expect(() => jdeBrowseGrid('F41021', [0])).toThrow(RangeError)
  })
})

function safelyRun<Args extends unknown[]>(body: (...args: Args) => void): (...args: Args) => void {
  return (...args) => {
    try {
      body(...args)
    } catch (error) {
      if (error instanceof Error && error.name === 'AssertionError') {
        throw error
      }
      expect.fail(`Envelope validation threw ${String(error)}`)
    }
  }
}

describe('positive-evidence envelope predicates', () => {
  it('requires each forms slot to supply acknowledgement evidence', () => {
    const reply = { ServiceRequest1: { forms: Array(1) } }
    expect([isMutationAck(reply), isNamedFormAck(reply, 'fs_A')]).toEqual([false, false])
  })

  it.each(['ServiceRequest1', 'fs_A'])(
    'refuses success with a null %s wrapper',
    safelyRun((key: string) => {
      expect(isMutationAck({ jde__status: 'SUCCESS', [key]: null })).toBe(false)
    }),
  )

  it('refuses an unreadable forms field without invoking its getter', () => {
    let reads = 0
    const reply = {
      status: 'SUCCESS',
      get forms() {
        reads += 1
        return [null]
      },
    }
    expect([isMutationAck(reply), reads]).toEqual([false, 0])
  })

  it('refuses a grid with malformed summary metadata', () => {
    const reply = { status: 'SUCCESS', data: { gridData: { rowset: [], summary: 'broken' } } }
    expect(isMutationAck(reply)).toBe(false)
  })

  it(
    'accepts null metadata leaves alongside acknowledged forms',
    safelyRun(() => {
      const reply = { note: null, ServiceRequest1: { forms: [{ fs_A: { errors: [] } }] } }
      expect(isCompleteEnvelope(reply)).toBe(true)
    }),
  )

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
    expect(() => isNamedFormAck(valid, 'fs_P4114_W4114A')).not.toThrow()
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

    // Malformed form entries and invalid root/ServiceRequest1 envelopes must never confirm or throw
    expect(isFormlessEnvelope(null)).toBe(false)
    expect(() => isMutationAck({ ServiceRequest1: { forms: [null] } })).not.toThrow()
    expect(isMutationAck({ ServiceRequest1: { forms: [null] } })).toBe(false)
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
    expect(() => extractJdeGridRows(nestMoreRecords(8), [])).toThrow(
      'Incomplete JDE grid (metadata depth exceeded).',
    )

    const wideMeta = Object.fromEntries(Array.from({ length: REPLY_NODES_MAX }, (_, i) => [i, 0]))
    expect(() => extractJdeGridRows({ rowset: [], metadata: wideMeta }, [])).toThrow(
      'Incomplete JDE grid (metadata budget exceeded).',
    )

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
    // Only container nodes consume depth. A scalar field at the deepest record is readable.
    let extra: unknown = 7
    for (let i = 0; i < REPLY_DEPTH_MAX; i += 1) {
      extra = { extra }
    }
    expect(isCompleteEnvelope({ extra })).toBe(true)
    expect(isCompleteEnvelope(nestExtra(REPLY_DEPTH_MAX))).toBe(true)
    expect(isCompleteEnvelope(nestExtra(REPLY_DEPTH_MAX + 1))).toBe(false)

    const exactBudget = {
      jde__status: 'SUCCESS',
      extra: Array.from({ length: REPLY_NODES_MAX - 3 }, () => ({})),
    }
    const overBudget = {
      jde__status: 'SUCCESS',
      extra: Array.from({ length: REPLY_NODES_MAX - 2 }, () => ({})),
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

const SR1_FORM_STATES = ['none', 'ack', 'bad-errors', 'empty'] as const
const ROOT_FORM_STATES = ['none', 'ack', 'bad-errors', 'other-form'] as const

function buildGridMatrixEnvelope(
  hasExplicitSuccess: boolean,
  hasError: boolean,
  moreRecords: boolean,
  recordsMismatch: boolean,
  sr1State: (typeof SR1_FORM_STATES)[number],
  rootState: (typeof ROOT_FORM_STATES)[number],
): Record<string, unknown> {
  const reply: Record<string, unknown> = {}
  if (hasExplicitSuccess) {
    reply['jde__status'] = 'SUCCESS'
  }
  if (hasError) {
    reply['errors'] = ['Failure']
  }
  if (moreRecords) {
    reply['moreRecords'] = true
  }
  if (recordsMismatch) {
    reply['data'] = {
      gridData: { summary: { records: 2, moreRecords: false }, rowset: [{ a: 1 }] },
    }
  }
  if (sr1State === 'ack') {
    reply['ServiceRequest1'] = { forms: [{ fs_P4114_W4114A: { errors: [] } }] }
  } else if (sr1State === 'bad-errors') {
    reply['ServiceRequest1'] = { forms: [{ fs_P4114_W4114A: { errors: '' } }] }
  } else if (sr1State === 'empty') {
    reply['ServiceRequest1'] = { forms: [] }
  }
  if (rootState === 'ack') {
    reply['forms'] = [{ fs_P4114_W4114A: { errors: [] } }]
  } else if (rootState === 'bad-errors') {
    reply['forms'] = [{ fs_P4114_W4114A: { errors: '' } }]
  } else if (rootState === 'other-form') {
    reply['forms'] = [{ fs_OTHER: { errors: [] } }]
  }
  return reply
}

const BAD_SR1_STATES = new Set<string>(['bad-errors', 'empty'])

function classifyGridMatrixHit(
  sr1State: (typeof SR1_FORM_STATES)[number],
  rootState: (typeof ROOT_FORM_STATES)[number],
  mutationAck: boolean,
  namedFormAck: boolean,
  hasExplicitSuccess: boolean,
): 'formless-success' | 'sr1-ack' | 'root-ack-success' | 'other' {
  if (sr1State === 'none' && rootState === 'none' && mutationAck) {
    expect(hasExplicitSuccess).toBe(true)
    return 'formless-success'
  }
  if (sr1State === 'ack' && namedFormAck) {
    return 'sr1-ack'
  }
  if (sr1State === 'none' && rootState === 'ack' && namedFormAck) {
    expect(hasExplicitSuccess).toBe(true)
    return 'root-ack-success'
  }
  return 'other'
}

function assertGridMatrixRow(params: {
  readonly hasExplicitSuccess: boolean
  readonly hasError: boolean
  readonly moreRecords: boolean
  readonly recordsMismatch: boolean
  readonly sr1State: (typeof SR1_FORM_STATES)[number]
  readonly rootState: (typeof ROOT_FORM_STATES)[number]
}): 'formless-success' | 'sr1-ack' | 'root-ack-success' | 'other' {
  const { hasExplicitSuccess, hasError, moreRecords, recordsMismatch, sr1State, rootState } = params
  const reply = buildGridMatrixEnvelope(
    hasExplicitSuccess,
    hasError,
    moreRecords,
    recordsMismatch,
    sr1State,
    rootState,
  )
  const mutationAck = isMutationAck(reply)
  const namedFormAck = isNamedFormAck(reply, 'fs_P4114_W4114A')
  const badEnvelope =
    hasError ||
    moreRecords ||
    recordsMismatch ||
    BAD_SR1_STATES.has(sr1State) ||
    rootState === 'bad-errors'
  if (mutationAck) {
    expect(badEnvelope).toBe(false)
    expect(sr1State === 'none' && !hasExplicitSuccess).toBe(false)
  }
  if (namedFormAck) {
    expect(mutationAck).toBe(true)
    expect(sr1State === 'none' && rootState !== 'ack').toBe(false)
    expect(rootState).not.toBe('other-form')
  }
  return classifyGridMatrixHit(sr1State, rootState, mutationAck, namedFormAck, hasExplicitSuccess)
}

describe('exhaustive grid envelope matrix & boundary properties', () => {
  it('verifies mutationAck and namedFormAck safety across all 256 envelope combinations', () => {
    const counts = new Map<string, number>()

    for (const hasExplicitSuccess of [false, true]) {
      for (const hasError of [false, true]) {
        for (const moreRecords of [false, true]) {
          for (const recordsMismatch of [false, true]) {
            for (const sr1State of SR1_FORM_STATES) {
              for (const rootState of ROOT_FORM_STATES) {
                const tag = assertGridMatrixRow({
                  hasExplicitSuccess,
                  hasError,
                  moreRecords,
                  recordsMismatch,
                  sr1State,
                  rootState,
                })
                counts.set(tag, (counts.get(tag) ?? 0) + 1)
              }
            }
          }
        }
      }
    }

    expect(counts.get('formless-success')).toBeGreaterThan(0)
    expect(counts.get('sr1-ack')).toBeGreaterThan(0)
    expect(counts.get('root-ack-success')).toBeGreaterThan(0)
  })

  it('property: extractJdeGridRows throws RangeError on summary.records mismatch or maxRows overflow', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10 }),
        fc.integer({ min: 0, max: 10 }),
        (rowCount, summaryRecords) => {
          fc.pre(rowCount !== summaryRecords)
          const rowset = Array.from({ length: rowCount }, (_, idx) => ({ id: idx }))
          expect(() =>
            extractJdeGridRows(
              {
                jde__status: 'SUCCESS',
                data: {
                  gridData: { summary: { records: summaryRecords, moreRecords: false }, rowset },
                },
              },
              [],
            ),
          ).toThrow(RangeError)
        },
      ),
      { numRuns: 60, seed: 2026 },
    )

    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 8 }),
        fc.integer({ min: 1, max: 12 }),
        (maxRows, extra) => {
          const rowCount = maxRows + extra
          const rowset = Array.from({ length: rowCount }, (_, idx) => ({ id: idx }))
          expect(() =>
            extractJdeGridRows(
              {
                jde__status: 'SUCCESS',
                data: { gridData: { summary: { records: rowCount, moreRecords: false }, rowset } },
              },
              [],
              { maxRows },
            ),
          ).toThrow(RangeError)
        },
      ),
      { numRuns: 50, seed: 2026 },
    )
  })

  it('rejects non-plain-record form entries and deeply nested arrays in complete-envelope validation', () => {
    let enumerations = 0
    const arrayWithFormProp = new Proxy(Object.assign([], { fs_P4312_W4312A: { errors: [] } }), {
      ownKeys(target) {
        enumerations += 1
        return Reflect.ownKeys(target)
      },
    })
    expect(isMutationAck({ forms: [arrayWithFormProp] })).toBe(false)
    expect(enumerations).toBe(0)

    let deepArray: unknown = ['leaf']
    for (let i = 0; i < REPLY_DEPTH_MAX + 2; i += 1) {
      deepArray = [deepArray]
    }
    expect(isCompleteEnvelope({ jde__status: 'SUCCESS', gridData: deepArray })).toBe(false)
  })
})

describe('mutation acknowledgement criteria', () => {
  it('validates declarations at the path, type and cardinality boundaries', () => {
    const longest = Array.from({ length: GRID_PATH_MAX }, () => 'key').join('.')
    for (const invalid of [
      null,
      {},
      { typo: true },
      { requiredKeys: [] },
      { requiredKeys: 'doc' },
      { requiredKeys: [123] },
      { requiredKeys: ['doc', '  '] },
      { requiredKeys: [longest + '.key'] },
      { minAffectedRows: 0 },
      { minAffectedRows: 1.5 },
      { minAffectedRows: '1' },
      { affectedRowsPath: 'rows' },
      { minAffectedRows: 1, affectedRowsPath: '' },
      { expectFields: {} },
      { expectFields: null },
      { expectFields: { doc: {} } },
      { expectFields: { '': true } },
      { requireReadback: false },
    ]) {
      expect(() => isMutationConfirmationEvidence(invalid)).not.toThrow()
      expect(isMutationConfirmationEvidence(invalid)).toBe(false)
    }
    for (const valid of [
      { requiredKeys: [longest] },
      { minAffectedRows: 1 },
      { requireReadback: true },
      { minAffectedRows: 2, affectedRowsPath: 'rows' },
      { expectFields: { code: 'AP', ok: false, n: 0, absent: null } },
    ]) {
      expect(isMutationConfirmationEvidence(valid)).toBe(true)
    }
  })

  it('requires every criterion before accepting an otherwise clean acknowledgement', () => {
    const ok = { jde__status: 'SUCCESS' }
    const requiredKeys = ['doc']
    const criteria = {
      requiredKeys,
      minAffectedRows: 2,
      affectedRowsPath: 'result.rows',
      expectFields: { posted: true },
    }
    const complete = { ...ok, doc: '001', result: { rows: 2 }, posted: true }
    expect(isMutationAck(complete, criteria)).toBe(true)
    expect(isMutationAck(ok, {})).toBe(false)
    expect(isMutationAck(complete, { requireReadback: true })).toBe(false)
    expect(isMutationAck({ ...complete, posted: false }, criteria)).toBe(false)
    expect(isMutationAck({ ...complete, doc: ' ' }, criteria)).toBe(false)
    for (const doc of [false, 0, '001']) {
      expect(isMutationAck({ ...complete, doc }, criteria)).toBe(true)
    }
    for (const doc of [null, {}, [], undefined]) {
      expect(isMutationAck({ ...complete, doc }, criteria)).toBe(false)
    }
    for (const rows of [0, 1, 2.5, '2', undefined]) {
      expect(isMutationAck({ ...complete, result: { rows } }, criteria)).toBe(false)
    }
    expect(isMutationAck({ ...ok, affectedRows: 1 }, { minAffectedRows: 1 })).toBe(true)
  })
})

describe('extractJdeGridRows strict completeness', () => {
  const F = 'fs_DATABROWSE_F4111'
  const tryExtract = (
    payload: unknown,
    path: readonly string[],
    options: Parameters<typeof extractJdeGridRows>[2] = { completeness: 'strict' },
  ):
    | { readonly ok: true; readonly rows: readonly unknown[] }
    | { readonly ok: false; readonly message: string } => {
    try {
      return { ok: true, rows: extractJdeGridRows(payload, path, options) }
    } catch (err: unknown) {
      return { ok: false, message: err instanceof RangeError ? err.message : 'unexpected-error' }
    }
  }

  it('accepts complete direct and nested data.gridData grids with explicit moreRecords: false and matching summary.records', () => {
    expect(
      tryExtract({ [F]: { rowset: [], summary: { records: 0, moreRecords: false } } }, [F]),
    ).toEqual({ ok: true, rows: [] })
    expect(
      tryExtract(
        {
          ServiceRequest1: {
            [F]: {
              moreRecords: false,
              data: {
                gridData: {
                  rowset: [{ id: 1 }],
                  summary: { records: '1' },
                },
              },
            },
          },
        },
        ['ServiceRequest1', F, 'data', 'gridData', 'rowset'],
      ),
    ).toEqual({ ok: true, rows: [{ id: 1 }] })
    // Path ending in gridData without data parent keeps formPath exact (kills && -> || mutant)
    expect(
      tryExtract(
        {
          [F]: {
            other: {
              gridData: {
                rowset: [{ id: 2 }],
                summary: { records: 1, moreRecords: false },
              },
            },
          },
        },
        [F, 'other', 'gridData'],
      ),
    ).toEqual({ ok: true, rows: [{ id: 2 }] })
    // Exact REPLY_NODES_MAX (2048) links accepted; 2049 rejected
    expect(
      tryExtract(
        {
          [F]: {
            rowset: [],
            summary: { records: 0, moreRecords: false },
            links: Array.from({ length: REPLY_NODES_MAX }, () => ({ rel: 'self', href: '/read' })),
            hasMore: false,
            complete: true,
            page: 1,
            offset: 0,
            totalRecords: 0,
            pagination: {
              hasNext: false,
              truncated: false,
              partial: false,
              partialContent: false,
              incomplete: false,
              complete: true,
              pageNumber: 1,
              totalPages: 1,
              startIndex: 0,
              totalCount: '0',
              links: [{ rel: 'self', href: '/read' }],
            },
          },
        },
        [F],
      ),
    ).toEqual({ ok: true, rows: [] })
  })

  it('rejects missing completeness evidence, ancestor moreRecords, text moreRecords, invalid options, sparse arrays, and competing rowsets', () => {
    expect(
      tryExtract({ [F]: { rowset: [], summary: { records: 0, moreRecords: false } } }, [F], {
        completeness: 'strictish' as 'strict',
      }),
    ).toEqual({ ok: false, message: 'Invalid JDE grid completeness.' })
    expect(
      tryExtract({ [F]: { rowset: [], summary: { records: 0, moreRecords: false } } }, [F], {
        completeness: 'permissive',
      }),
    ).toEqual({ ok: true, rows: [] })
    // Missing summary or moreRecords, or ancestor moreRecords: true
    for (const payload of [
      { [F]: { rowset: [] } },
      { [F]: { rowset: [], moreRecords: false } },
      { [F]: { rowset: [], summary: { records: 0 } } },
      { [F]: { rowset: [], summary: { records: 0, moreRecords: 'false' } } },
      { [F]: { rowset: [], summary: { records: 0, moreRecords: true } } },
      { moreRecords: true, [F]: { rowset: [], summary: { records: 0, moreRecords: false } } },
      {
        summary: { moreRecords: true },
        [F]: { rowset: [], summary: { records: 0, moreRecords: false } },
      },
      {
        summary: { moreRecords: 'false' },
        [F]: { rowset: [], summary: { records: 0, moreRecords: false } },
      },
      {
        pagination: { moreRecords: true },
        [F]: { rowset: [], summary: { records: 0, moreRecords: false } },
      },
      {
        summary: { pagination: { moreRecords: true } },
        [F]: { rowset: [], summary: { records: 0, moreRecords: false } },
      },
      {
        [F]: {
          rowset: [],
          summary: { records: 0, moreRecords: false },
          meta: { moreRecords: true },
        },
      },
      { [F]: { rowset: [], summary: null } },
      {
        [F]: {
          rowset: [],
          summary: { records: 0, moreRecords: false },
          data: { gridData: { rowset: [] } },
        },
      },
      {
        [F]: {
          moreRecords: false,
          summary: { records: 0 },
          data: { gridData: { rowset: [], moreRecords: true } },
        },
      },
    ]) {
      expect(tryExtract(payload, [F]).ok).toBe(false)
    }
    // Service-level pagination and summary.pagination moreRecords: true also fail closed
    for (const svcPayload of [
      {
        ServiceRequest1: {
          pagination: { moreRecords: true },
          [F]: { rowset: [], summary: { records: 0, moreRecords: false } },
        },
      },
      {
        ServiceRequest1: {
          summary: { pagination: { moreRecords: true } },
          [F]: { rowset: [], summary: { records: 0, moreRecords: false } },
        },
      },
    ]) {
      expect(tryExtract(svcPayload, ['ServiceRequest1', F]).ok).toBe(false)
    }
    // allowMoreRecords: true cannot weaken completeness: 'strict'
    expect(
      tryExtract({ [F]: { rowset: [], summary: { records: 0, moreRecords: true } } }, [F], {
        completeness: 'strict',
        allowMoreRecords: true,
      }).ok,
    ).toBe(false)
    // Sparse rowset fails closed
    const sparse: unknown[] = []
    sparse.length = 1
    expect(
      tryExtract({ [F]: { rowset: sparse, summary: { records: 1, moreRecords: false } } }, [F]).ok,
    ).toBe(false)
    // Terminal 'rowset' segment requires direct rowset array on the addressed container
    expect(
      tryExtract(
        {
          [F]: {
            moreRecords: false,
            data: { gridData: { rowset: [], summary: { records: 0 } } },
          },
        },
        [F, 'rowset'],
      ).ok,
    ).toBe(false)
    // Form vs data.gridData rowset mismatch when addressing data.gridData directly
    expect(
      tryExtract(
        {
          [F]: {
            rowset: [{ id: 1 }],
            summary: { records: 0, moreRecords: false },
            data: { gridData: { rowset: [], summary: { records: 0, moreRecords: false } } },
          },
        },
        [F, 'data', 'gridData'],
      ).ok,
    ).toBe(false)
  })

  it('rejects failed envelopes, expired token envelopes, continue-on-error warnings, pagination cursors, flags, and links', () => {
    const base = { rowset: [], summary: { records: 0, moreRecords: false } }
    for (const extra of [
      { jde__status: 'ERROR' },
      { message: 'Invalid Token' },
      { warnings: [{ DESC: 'Continue on error' }] },
      { next: null },
      { nextPageLink: '/next' },
      { nextPage: 2 },
      { nextLink: '/next' },
      { nextCursor: 'c2' },
      { nextToken: 't2' },
      { cursor: 'c2' },
      { continuationToken: 'ct' },
      { prev: '/prev' },
      { prevPageLink: '/prev' },
      { previousPageLink: '/prev' },
      { hasMore: true },
      { hasNext: true },
      { truncated: true },
      { partial: true },
      { partialContent: true },
      { incomplete: true },
      { complete: false },
      { page: 2 },
      { pageNumber: 2 },
      { totalPages: 2 },
      { offset: 1 },
      { startIndex: 1 },
      { totalRecords: 1 },
      { totalCount: '2' },
      { pagination: 'next' },
      { pagination: { nextCursor: 'c2' } },
      { pagination: { links: [{ rel: 'next', href: '/p2' }] } },
      { links: 'not-an-array' },
      { links: [null] },
      { links: [{ rel: '' }] },
      { links: [{ rel: 'next', href: '/p2' }] },
      { links: [{ rel: 'prev', href: '/p1' }] },
      { links: [{ rel: 'previous', href: '/p1' }] },
      { links: [{ rel: 'first', href: '/p1' }] },
      { links: [{ rel: 'last', href: '/p9' }] },
      { links: Object.assign([], { length: 1 }) },
    ]) {
      expect(tryExtract({ [F]: { ...base, ...extra } }, [F]).ok).toBe(false)
    }
    // Root-level failure and oversized links array
    expect(tryExtract({ message: 'Invalid Token', [F]: base }, [F]).ok).toBe(false)
    expect(
      tryExtract(
        {
          [F]: {
            ...base,
            links: Array.from({ length: REPLY_NODES_MAX + 1 }, () => ({
              rel: 'self',
              href: '/read',
            })),
          },
        },
        [F],
      ).ok,
    ).toBe(false)
  })
})
