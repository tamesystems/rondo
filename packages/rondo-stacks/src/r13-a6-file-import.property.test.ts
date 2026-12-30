import * as fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import { parseCsvMatrix, parseCsvRecords } from './file-import.ts'

const cellArb = fc
  .array(
    fc.constantFrom('a', 'Z', '0', ' ', ',', '"', '\r', '\n', '\t', 'é', '水', '😀', ';', '\\'),
    { maxLength: 8 },
  )
  .map((characters) => characters.join(''))

const matrixArb = fc.array(fc.array(cellArb, { minLength: 1, maxLength: 4 }), {
  minLength: 1,
  maxLength: 5,
})

const headerArb = fc.uniqueArray(
  fc.constantFrom('A', 'B', 'Order', 'Note', '__proto__', 'constructor', '列', 'spaced name'),
  { minLength: 1, maxLength: 4 },
)

const recordRowsArb = (headers: readonly string[]) =>
  fc.array(
    fc.array(cellArb, { minLength: 1, maxLength: headers.length }).map((cells) => {
      if (cells.some((cell) => cell.trim() !== '')) {
        return cells
      }
      return [...cells.slice(0, -1), 'value']
    }),
    { minLength: 1, maxLength: 4 },
  )

function serializeRfc4180(
  matrix: readonly (readonly string[])[],
  eol: '\r\n' | '\n' = '\r\n',
): string {
  return matrix
    .map((row) => {
      const encoded = row
        .map((cell) => (/[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell))
        .join(',')
      return `${encoded}${eol}`
    })
    .join('')
}

describe('R13 A6 CSV parser fast-check properties', () => {
  it('round-trips arbitrary RFC 4180 tables including commas, quotes, CRLF/LF, spaces, unicode, and empty cells', async () => {
    await fc.assert(
      fc.property(matrixArb, fc.constantFrom<'\r\n' | '\n'>('\r\n', '\n'), (matrix, eol) => {
        const serialized = serializeRfc4180(matrix, eol)
        expect(parseCsvMatrix(serialized)).toEqual(matrix)
      }),
      { numRuns: 300, seed: 20261229 },
    )

    // Explicit coverage of the edge values named by the acceptance criteria.
    const edgeMatrix = [
      ['header,one', 'header_"two"', 'spaced', 'unicode'],
      ['a,b', 'quote " inside', ' padded ', ''],
      ['line\nfeed', 'carriage\rreturn', 'crlf\r\ninside', 'é水😀'],
      ['00240118', '5"" pipe', '   ', 'end'],
    ]
    for (const eol of ['\r\n', '\n'] as const) {
      expect(parseCsvMatrix(serializeRfc4180(edgeMatrix, eol))).toEqual(edgeMatrix)
    }
  })

  it('preserves row and column values through parseCsvRecords without trimming or corrupting cells', async () => {
    await fc.assert(
      fc.property(
        headerArb.chain((headers) =>
          fc.tuple(fc.constant(headers), recordRowsArb(headers), fc.constantFrom('\r\n', '\n')),
        ),
        ([headers, dataRows, eol]) => {
          const matrix = [headers, ...dataRows]
          const result = parseCsvRecords('table.csv', serializeRfc4180(matrix, eol))
          expect(result.ok).toBe(true)
          if (!result.ok) {
            return
          }
          expect(result.data.headers).toEqual(headers)
          expect(result.data.rows).toEqual(
            dataRows.map((row) =>
              Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ''])),
            ),
          )
          for (const row of result.data.rows) {
            for (const header of headers) {
              expect(Object.hasOwn(row, header)).toBe(true)
            }
          }
        },
      ),
      { numRuns: 200, seed: 20261229 },
    )

    const protoHeader = parseCsvRecords('proto.csv', '__proto__,name\nvalue,bob\n')
    expect(protoHeader.ok).toBe(true)
    if (protoHeader.ok) {
      expect(protoHeader.data.headers).toEqual(['__proto__', 'name'])
      expect(protoHeader.data.rows).toHaveLength(1)
      const firstRow = protoHeader.data.rows[0]
      expect(firstRow).toBeDefined()
      if (firstRow !== undefined) {
        expect(Object.hasOwn(firstRow, '__proto__')).toBe(true)
        expect(Object.getOwnPropertyDescriptor(firstRow, '__proto__')?.value).toBe('value')
        expect(firstRow['name']).toBe('bob')
      }
    }
  })

  it('never throws uncaught exceptions on malformed arbitrary CSV input', async () => {
    const arbitraryCsv = fc
      .array(fc.constantFrom('"', ',', '\r', '\n', 'a', ' ', 'é', '\\', '""', '","', '\uFEFF'), {
        maxLength: 80,
      })
      .map((parts) => parts.join(''))
    await fc.assert(
      fc.property(arbitraryCsv, fc.integer({ min: 0, max: 5 }), (text, maxRows) => {
        let result: ReturnType<typeof parseCsvRecords> | undefined
        expect(() => {
          result = parseCsvRecords('malformed.csv', text, {
            maxRows,
            requiredColumns: ['A'],
          })
        }).not.toThrow()
        expect(result).toBeDefined()
        if (result === undefined) {
          return
        }
        if (result.ok) {
          expect(result.data.filename).toBe('malformed.csv')
          expect(Array.isArray(result.data.headers)).toBe(true)
          expect(Array.isArray(result.data.rows)).toBe(true)
          expect(result.data.headers).toContain('A')
        } else {
          expect(typeof result.error).toBe('string')
          expect(result.error.length).toBeGreaterThan(0)
        }
      }),
      { numRuns: 300, seed: 20261229 },
    )
  })
})
