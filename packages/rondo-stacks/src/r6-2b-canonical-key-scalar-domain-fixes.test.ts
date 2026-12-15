import fc from 'fast-check'
import { describe, expect, it } from 'vite-plus/test'

import {
  applyCollectionAction,
  buildRowIdentityKey,
  buildStackScopeKey,
  canonicalKeyScalar,
  compareRows,
  decideCollectionAction,
  decideScanMatch,
  effectScopeKey,
  evaluateReconcileEvidence,
  evaluateScanMatch,
  hasVerifiedBranchPlant,
  legacyEffectScopeSegment,
  matchesStackScope,
  parseEffectScopeKey,
  resolveScanMatchInput,
  resolveStackScope,
  type ResolvedScanCandidateRow,
} from './core.ts'

describe('R6.2b — Single canonicalKeyScalar authority & live collection/scan domain fixes', () => {
  it('canonicalKeyScalar rejects non-scalars, NaN/Infinity, blanks, and ill-formed UTF-16 surrogates while preserving cross-source numeric/text matching and leading zeros', () => {
    // Non-scalars rejected regardless of options
    for (const nonScalar of [
      {},
      { a: 1 },
      [],
      [1],
      () => 'x',
      Symbol('k'),
      1n,
      new Date(0),
    ] as const) {
      expect(canonicalKeyScalar(nonScalar)).toBeUndefined()
      expect(canonicalKeyScalar(nonScalar, { allowBlank: true })).toBeUndefined()
      expect(canonicalKeyScalar(nonScalar, { uppercase: true })).toBeUndefined()
    }

    // Non-finite numbers rejected
    for (const badNum of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(canonicalKeyScalar(badNum)).toBeUndefined()
      expect(canonicalKeyScalar(badNum, { allowBlank: true })).toBeUndefined()
    }

    // Ill-formed UTF-16 surrogates rejected — NEVER folded to U+FFFD
    for (const badUtf16 of [
      '\uD800',
      '\uDBFF',
      '\uDC00',
      '\uDFFF',
      'a\uD800b',
      'a\uDFFFb',
      '\uDC00\uD800',
    ]) {
      expect(canonicalKeyScalar(badUtf16)).toBeUndefined()
      expect(canonicalKeyScalar(badUtf16, { allowBlank: true })).toBeUndefined()
      expect(canonicalKeyScalar(badUtf16, { uppercase: true })).toBeUndefined()
    }

    // Well-formed astral pairs and literal U+FFFD remain valid and distinct from rejected surrogates
    expect(canonicalKeyScalar('\uD83D\uDE80')).toBe('\uD83D\uDE80')
    expect(canonicalKeyScalar('\uFFFD')).toBe('\uFFFD')

    // Cross-source numeric/text matching and leading zeros preserved
    expect(canonicalKeyScalar(123)).toBe('123')
    expect(canonicalKeyScalar('123')).toBe('123')
    expect(canonicalKeyScalar('  123  ')).toBe('123')
    expect(canonicalKeyScalar(0)).toBe('0')
    expect(canonicalKeyScalar(-0)).toBe('0')
    expect(canonicalKeyScalar('0')).toBe('0')
    expect(canonicalKeyScalar('00123')).toBe('00123')
    expect(canonicalKeyScalar('00123')).not.toBe(canonicalKeyScalar(123))
    expect(canonicalKeyScalar('00123')).not.toBe(canonicalKeyScalar('123'))
    expect(canonicalKeyScalar(true)).toBe('true')
    expect(canonicalKeyScalar(false, { uppercase: true })).toBe('FALSE')

    // Blank handling controlled strictly by allowBlank
    for (const blank of [undefined, null, '', '   ', '\t\n']) {
      expect(canonicalKeyScalar(blank)).toBeUndefined()
      expect(canonicalKeyScalar(blank, { allowBlank: true })).toBe('')
    }
  })

  it('property: canonicalKeyScalar, buildRowIdentityKey, and scope-key encoding are injective across well-formed scalars and never collide ill-formed UTF-16', () => {
    const wellFormedNonBlank = fc
      .string({ minLength: 1, maxLength: 16 })
      .filter((s) => s.trim().length > 0 && s.isWellFormed())
    const loneSurrogate = fc.constantFrom('\uD800', '\uD801', '\uDBFF', '\uDC00', '\uDFFF')

    fc.assert(
      fc.property(wellFormedNonBlank, wellFormedNonBlank, (a, b) => {
        const sa = canonicalKeyScalar(a)
        const sb = canonicalKeyScalar(b)
        expect(sa).toBe(a.trim())
        expect(sb).toBe(b.trim())
        if (a.trim() !== b.trim()) {
          expect(sa).not.toBe(sb)
        } else {
          expect(sa).toBe(sb)
        }
      }),
      { numRuns: 150, seed: 6201 },
    )

    fc.assert(
      fc.property(
        fc.string({ maxLength: 6 }).filter((s) => s.isWellFormed()),
        loneSurrogate,
        fc.string({ maxLength: 6 }).filter((s) => s.isWellFormed()),
        (prefix, bad, suffix) => {
          const illFormed = `${prefix}${bad}${suffix}`
          if (!illFormed.isWellFormed()) {
            expect(canonicalKeyScalar(illFormed)).toBeUndefined()
            expect(buildRowIdentityKey({ id: illFormed }, ['id'])).toBeUndefined()
            expect(() => effectScopeKey('tx-run', illFormed)).toThrow()
            expect(() => effectScopeKey('tx-run', 'recv', illFormed)).toThrow()
            expect(() =>
              buildStackScopeKey(
                resolveStackScope({
                  environment: 'JDV920',
                  userId: illFormed,
                  branchPlant: '00030',
                  stackId: 'recv',
                }),
              ),
            ).toThrow()
            expect(legacyEffectScopeSegment(illFormed)).toBe('')
            expect(
              hasVerifiedBranchPlant(
                resolveStackScope({
                  environment: 'JDV920',
                  userId: 'OP1',
                  branchPlant: illFormed,
                  stackId: 'recv',
                }),
              ),
            ).toBe(false)
            expect(matchesStackScope(illFormed, illFormed)).toBe(false)
          }
        },
      ),
      { numRuns: 100, seed: 6202 },
    )

    fc.assert(
      fc.property(
        wellFormedNonBlank,
        wellFormedNonBlank,
        wellFormedNonBlank,
        wellFormedNonBlank,
        (s1, b1, s2, b2) => {
          const k1 = effectScopeKey('tx-step', { stackId: s1, branchPlant: b1 }, 'step-1')
          const k2 = effectScopeKey('tx-step', { stackId: s2, branchPlant: b2 }, 'step-1')
          const p1 = parseEffectScopeKey(k1)
          const p2 = parseEffectScopeKey(k2)
          expect(p1?.stackId).toBe(s1.trim())
          expect(p1?.branchPlant).toBe(b1.trim())
          if (s1.trim() !== s2.trim() || b1.trim() !== b2.trim()) {
            expect(k1).not.toBe(k2)
            expect(p1).not.toEqual(p2)
          } else {
            expect(k1).toBe(k2)
          }
        },
      ),
      { numRuns: 120, seed: 6203 },
    )
  })

  it('rejects non-scalars, NaN, and ill-formed UTF-16 in compareRows and evaluateReconcileEvidence keys and field equality', () => {
    // Non-scalar / NaN / ill-formed identity keys in staged or fresh rows settle to inconclusive / ambiguous
    for (const badKey of [{}, [1], Number.NaN, '\uD800']) {
      const stagedBad = compareRows([{ id: badKey }], [{ id: '1' }], { keys: ['id'] })
      expect(stagedBad.status).toBe('inconclusive')
      expect(stagedBad.diffs[0]?.kind).toBe('invalid-key')

      const freshBad = compareRows([{ id: '1' }], [{ id: badKey }], { keys: ['id'] })
      expect(freshBad.status).toBe('inconclusive')
      expect(freshBad.diffs[0]?.kind).toBe('invalid-key')

      const ev = evaluateReconcileEvidence(
        {
          specId: 'cmp-r62b',
          bindingKey: 'post',
          orchestration: 'ORCH_POST',
          label: 'Post',
          inputsSummary: '{}',
          resolvedInputs: { id: badKey },
          status: 'uncertain',
          message: 'Timed out',
          updatedAt: 1_700_000_000_000,
        },
        {},
        [{ id: badKey }],
        { keys: ['id'] },
      )
      expect(ev.verdict).toBe('ambiguous')
    }

    // Cross-source numeric/text key matching still works (`123` === `'123'`, while `'00123'` !== `'123'`)
    expect(compareRows([{ id: 123 }], [{ id: '123' }], { keys: ['id'] }).status).toBe('fresh')
    expect(compareRows([{ id: '00123' }], [{ id: 123 }], { keys: ['id'] }).status).toBe('drifted')

    // Non-scalar / NaN / ill-formed values in mode='eq' never falsely match each other or their stringification
    expect(
      compareRows([{ id: '1', v: {} }], [{ id: '1', v: '{}' }], {
        keys: ['id'],
        expect: [{ field: 'v', mode: 'eq' }],
      }).status,
    ).toBe('drifted')
    expect(
      compareRows([{ id: '1', v: [1] }], [{ id: '1', v: [1] }], {
        keys: ['id'],
        expect: [{ field: 'v', mode: 'eq' }],
      }).status,
    ).toBe('drifted')
    expect(
      compareRows([{ id: '1', v: Number.NaN }], [{ id: '1', v: 'NaN' }], {
        keys: ['id'],
        expect: [{ field: 'v', mode: 'eq' }],
      }).status,
    ).toBe('drifted')
    expect(
      compareRows([{ id: '1', v: '\uD800' }], [{ id: '1', v: '\uD801' }], {
        keys: ['id'],
        expect: [{ field: 'v', mode: 'eq' }],
      }).status,
    ).toBe('drifted')
  })

  it('rejects non-scalars, NaN, and ill-formed UTF-16 in scan-match.ts BEFORE evaluateText coercion and fails closed on blank/invalid pack items', () => {
    const ctx = {
      user: { userId: 'OP1', environment: 'JDV920' },
      state: {
        objScan: { a: 1 },
        arrScan: [1],
        nanScan: Number.NaN,
        badUtf16Scan: 'ITEM-\uD800',
        numScan: 500,
        lines: [
          { item: '{"a":1}', desc: 'Should never match object' },
          { item: '[1]', desc: 'Should never match array' },
          { item: 'NaN', desc: 'Should never match NaN' },
          { item: 'ITEM-\uFFFD', desc: 'Should never match lone surrogate' },
          { item: '500', desc: 'Cross-source numeric/text match' },
          { item: '00500', desc: 'Leading zero preserved' },
          { item: 'CASE-BLANK', desc: 'Should never match blank pack item fallback' },
        ],
        packs: [
          { barcode: 'CASE-BLANK', item: '   ', qty: 12 },
          { barcode: 'CASE-OBJ', item: { bad: true }, qty: 6 },
          { barcode: 'CASE-SURR', item: 'BAD\uD800', qty: 6 },
          { barcode: 'CASE-OK', item: '00500', qty: 10 },
        ],
      },
    }

    const baseAction = {
      type: 'scanMatch' as const,
      rowsPath: 'lines',
      keys: ['item'],
      packTablePath: 'packs',
      packBarcodeKey: 'barcode',
      packItemKey: 'item',
      packQtyKey: 'qty',
      pick: 'unique' as const,
    }

    // action.value evaluated via evaluateExpr (BEFORE evaluateText coercion) rejects objects, arrays, NaN, ill-formed UTF-16
    for (const stateKey of ['objScan', 'arrScan', 'nanScan', 'badUtf16Scan']) {
      const action = { ...baseAction, value: { $state: stateKey } }
      const resolved = resolveScanMatchInput(action, ctx)
      expect(resolved.rawBarcode).toBe(ctx.state[stateKey as keyof typeof ctx.state])
      const result = evaluateScanMatch(action, ctx)
      expect(result.status).toBe('noMatch')
      if (result.status === 'noMatch') {
        expect(result.matchCount).toBe(0)
      }
    }

    // Numeric scalar matches string row '500' without matching '00500'
    const numMatch = evaluateScanMatch({ ...baseAction, value: { $state: 'numScan' } }, ctx)
    expect(numMatch.status).toBe('matched')
    if (numMatch.status === 'matched') {
      expect(numMatch.row['item']).toBe('500')
      expect(numMatch.resolvedBarcode).toBe('500')
    }

    // Pack-table hits with blank, object, or ill-formed UTF-16 `item` FAIL CLOSED (never fall back to rawBarcode)
    for (const badPackBarcode of ['CASE-BLANK', 'CASE-OBJ', 'CASE-SURR']) {
      const res = evaluateScanMatch(baseAction, ctx, badPackBarcode)
      expect(res.status).toBe('noMatch')
      if (res.status === 'noMatch') {
        expect(res.reason).toBe(
          `The pack table has no valid item for "${badPackBarcode}". Fix the pack table or scan the item barcode.`,
        )
      }
    }

    // Valid pack-table hit still resolves cleanly and preserves leading zeros
    const okPack = evaluateScanMatch(baseAction, ctx, 'CASE-OK')
    expect(okPack.status).toBe('matched')
    if (okPack.status === 'matched') {
      expect(okPack.row['item']).toBe('00500')
      expect(okPack.quantity).toBe(10)
    }

    // Row key values containing non-scalars / NaN / ill-formed UTF-16 never match
    const badRows: readonly ResolvedScanCandidateRow[] = [
      { row: { item: {} }, keyValues: [{ key: 'item', value: {} }], eligible: true },
      { row: { item: [1] }, keyValues: [{ key: 'item', value: [1] }], eligible: true },
      {
        row: { item: Number.NaN },
        keyValues: [{ key: 'item', value: Number.NaN }],
        eligible: true,
      },
      { row: { item: '\uD800' }, keyValues: [{ key: 'item', value: '\uD800' }], eligible: true },
    ]
    for (const rawBarcode of ['{}', '[1]', 'NaN', '\uFFFD']) {
      expect(
        decideScanMatch({
          rawBarcode,
          pick: 'first',
          packEntries: [],
          packQuantityConfigured: false,
          rows: badRows,
        }).status,
      ).toBe('noMatch')
    }
  })

  it('enforces post-write key uniqueness and valid identity across patch, upsert, and append-with-merge', () => {
    const initial = [
      { item: '001', qty: 2 },
      { item: '002', qty: 5 },
    ]

    // 1. patch colliding row 0 onto row 1's key fails closed without mutating rows
    const patchCollision = decideCollectionAction(initial, {
      op: 'patch',
      identity: ['item'],
      candidate: { item: '001' },
      rowPatches: [{ item: '002' }, {}],
    })
    expect(patchCollision.ok).toBe(false)
    expect(patchCollision.changed).toBe(false)
    expect(patchCollision.rows).toBe(initial)

    // 2. patch colliding two rows onto the same new key via predicateMatches fails closed
    const patchMultiCollision = decideCollectionAction(initial, {
      op: 'patch',
      identity: ['item'],
      predicateMatches: [true, true],
      rowPatches: [{ item: '999' }, { item: '999' }],
    })
    expect(patchMultiCollision.ok).toBe(false)
    expect(patchMultiCollision.changed).toBe(false)
    expect(patchMultiCollision.rows).toBe(initial)

    // 3. patch blanking or invalidating an identity key fails closed
    for (const badId of ['', '   ', {}, [1], Number.NaN, '\uD800']) {
      const badPatch = decideCollectionAction(initial, {
        op: 'patch',
        identity: ['item'],
        candidate: { item: '001' },
        rowPatches: [{ item: badId }, {}],
      })
      expect(badPatch.ok).toBe(false)
      expect(badPatch.changed).toBe(false)
      expect(badPatch.rows).toBe(initial)
    }

    // 4. upsert where mergeSumKeys mutates an identity field into a collision fails closed
    const numericKeyRows = [
      { lineNo: 1, qty: 2 },
      { lineNo: 2, qty: 5 },
    ]
    const upsertKeyCollision = decideCollectionAction(numericKeyRows, {
      op: 'upsert',
      identity: ['lineNo'],
      mergeSumKeys: ['lineNo', 'qty'],
      incoming: { lineNo: 1, qty: 3 },
    })
    expect(upsertKeyCollision.ok).toBe(false)
    expect(upsertKeyCollision.changed).toBe(false)
    expect(upsertKeyCollision.rows).toBe(numericKeyRows)

    // 5. append with onDuplicate='merge' where mergeSumKeys creates a key collision fails closed
    const appendMergeCollision = decideCollectionAction(numericKeyRows, {
      op: 'append',
      identity: ['lineNo'],
      onDuplicate: 'merge',
      mergeSumKeys: ['lineNo', 'qty'],
      incoming: { lineNo: 1, qty: 3 },
    })
    expect(appendMergeCollision.ok).toBe(false)
    expect(appendMergeCollision.changed).toBe(false)
    expect(appendMergeCollision.rows).toBe(numericKeyRows)

    // 6. upsert / append-with-merge / append over pre-existing duplicate rows fails closed
    const preDupRows = [
      { item: '001', qty: 1 },
      { item: '001', qty: 2 },
    ]
    const upsertPreDup = decideCollectionAction(preDupRows, {
      op: 'upsert',
      identity: ['item'],
      mergeSumKeys: ['qty'],
      incoming: { item: '001', qty: 3 },
    })
    expect(upsertPreDup.ok).toBe(false)
    expect(upsertPreDup.changed).toBe(false)
    expect(upsertPreDup.rows).toBe(preDupRows)

    const appendNewPreDup = decideCollectionAction(preDupRows, {
      op: 'append',
      identity: ['item'],
      incoming: { item: '002', qty: 1 },
    })
    expect(appendNewPreDup.ok).toBe(false)
    expect(appendNewPreDup.changed).toBe(false)
    expect(appendNewPreDup.rows).toBe(preDupRows)
  })

  it('fixes upsert/append-merge/patch mergeSumKeys formatted existing and incoming quantities ("1,000" + 5 === 1005) and fails closed on non-numeric values', () => {
    // Upsert: formatted existing quantity "1,000" + 5 === 1005 (never drops 1,000 -> 5!)
    const upsertFormatted = decideCollectionAction([{ item: '001', qty: '1,000' }], {
      op: 'upsert',
      identity: ['item'],
      mergeSumKeys: ['qty'],
      incoming: { item: '001', qty: 5 },
    })
    expect(upsertFormatted).toEqual({
      ok: true,
      rows: [{ item: '001', qty: 1005 }],
      changed: true,
      matchedIndex: 0,
    })

    // Currency & comma formatting on both sides
    const currencySum = applyCollectionAction(
      [{ item: '001', amount: '$1,250.50' }],
      {
        type: 'collection',
        op: 'upsert',
        target: 'cart',
        identity: ['item'],
        mergeSumKeys: ['amount'],
        values: { item: '001', amount: '$249.50' },
      },
      { state: {}, user: { userId: 'OP1' } },
    )
    expect(currencySum.ok).toBe(true)
    expect(currencySum.rows).toEqual([{ item: '001', amount: 1500 }])

    // Patch: formatted existing quantity "1,000" + "2,500.25" === 3500.25
    const patchFormatted = decideCollectionAction([{ item: '001', qty: '1,000' }], {
      op: 'patch',
      identity: ['item'],
      candidate: { item: '001' },
      mergeSumKeys: ['qty'],
      rowPatches: [{ qty: '2,500.25' }],
    })
    expect(patchFormatted).toEqual({
      ok: true,
      rows: [{ item: '001', qty: 3500.25 }],
      changed: true,
    })

    // Non-numeric existing or incoming value fails closed on upsert and patch
    const badExisting = decideCollectionAction([{ item: '001', qty: '1.000,50' }], {
      op: 'upsert',
      identity: ['item'],
      mergeSumKeys: ['qty'],
      incoming: { item: '001', qty: 5 },
    })
    expect(badExisting.ok).toBe(false)
    expect(badExisting.changed).toBe(false)

    const badPatch = decideCollectionAction([{ item: '001', qty: 10 }], {
      op: 'patch',
      identity: ['item'],
      candidate: { item: '001' },
      mergeSumKeys: ['qty'],
      rowPatches: [{ qty: 'not-a-number' }],
    })
    expect(badPatch.ok).toBe(false)
    expect(badPatch.changed).toBe(false)
  })

  it('property: every successful keyed collection write preserves strict pairwise identity uniqueness', () => {
    const keyValArb = fc.constantFrom('', '001', '1', '002', 'A', {}, Number.NaN, '\uD800')
    const rowArb = fc.record({
      item: keyValArb,
      qty: fc.constantFrom(0, 1, '5', '1,000', '', 'bad'),
    })

    fc.assert(
      fc.property(
        fc.array(rowArb, { maxLength: 5 }),
        fc.constantFrom<'append' | 'upsert' | 'patch'>('append', 'upsert', 'patch'),
        fc.constantFrom<'reject' | 'merge'>('reject', 'merge'),
        rowArb,
        rowArb,
        (rows, op, onDuplicate, incoming, patchPayload) => {
          const result =
            op === 'patch'
              ? decideCollectionAction(rows, {
                  op: 'patch',
                  identity: ['item'],
                  predicateMatches: rows.map((_, i) => i % 2 === 0),
                  rowPatches: rows.map(() => patchPayload),
                  mergeSumKeys: ['qty'],
                })
              : decideCollectionAction(rows, {
                  op,
                  identity: ['item'],
                  onDuplicate,
                  incoming,
                  mergeSumKeys: ['qty'],
                })

          if (result.ok && result.changed) {
            const seen = new Set<string>()
            for (const row of result.rows) {
              const key = buildRowIdentityKey(row, ['item'])
              if (key !== undefined) {
                expect(seen.has(key)).toBe(false)
                seen.add(key)
              }
            }
          }
        },
      ),
      { numRuns: 200, seed: 6204 },
    )
  })
})
