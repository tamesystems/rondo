import { describe, expect, it } from 'vite-plus/test'

import { HELD_ORDERS_STACK } from '@tamesystems/rondo-stacks'

import {
  buildRedactedReplayFixture,
  collectCardPredicateTraces,
  computeStateDiff,
  redactBusinessValue,
} from './causal-debug.ts'

describe('causal-debug helpers', () => {
  it('computes bounded state diffs without internal __ keys', () => {
    const diffs = computeStateDiff(
      { branch: '30', __ui_tab: '1', orders: [] },
      { branch: 'M30', __ui_tab: '2', orders: [{ DOCO: '1' }], selectedOrder: { DOCO: '1' } },
    )
    expect(diffs).toEqual([
      { key: 'branch', change: 'changed', summary: 'M30' },
      { key: 'orders', change: 'changed', summary: '[1 row]' },
      { key: 'selectedOrder', change: 'added', summary: '{1 keys}' },
    ])
  })

  it('redacts all live JDE row and business values while preserving schema keys and status codes', () => {
    const fixture = buildRedactedReplayFixture({
      specId: 'held-orders',
      cardId: 'list',
      liveState: {
        branch: 'M30',
        selectedOrder: { F4201_DOCO: '00240118', F4201_AN8: '424200', F4201_OTOT: 18420.5 },
      },
      traces: [
        {
          id: 't1',
          time: '12:00:00',
          orchestration: 'ORCH_GET_ORDERS',
          mode: 'read',
          status: 'error',
          durationMs: 42,
          inputs: { Branch: 'M30', Customer: 'ACME_CORP' },
          reply: {
            jde__status: 'ERROR',
            rows: [{ F4201_DOCO: '00240118', F4201_OTOT: 99999 }],
          },
          errorMessage: 'Secret customer 424200 failed',
        },
      ],
    })
    const serialized = JSON.stringify(fixture)
    expect(serialized).not.toContain('00240118')
    expect(serialized).not.toContain('424200')
    expect(serialized).not.toContain('18420.5')
    expect(serialized).not.toContain('99999')
    expect(serialized).not.toContain('ACME_CORP')
    expect(serialized).not.toContain('M30')
    expect(serialized).toContain('"jde__status":"ERROR"')
    expect(serialized).toContain('"F4201_DOCO"')
    expect(redactBusinessValue({ status: 'ERROR', secret: 'val' })).toEqual({
      status: 'ERROR',
      secret: '<redacted:secret>',
    })
  })

  it('evaluates predicates on the active card with human-readable summaries', () => {
    const traces = collectCardPredicateTraces({
      spec: HELD_ORDERS_STACK,
      cardId: HELD_ORDERS_STACK.initialCard,
      state: { ...HELD_ORDERS_STACK.initialState },
      user: { userId: 'BA_USER', environment: 'JDV920' },
      roles: ['BUYER'],
    })
    expect(Array.isArray(traces)).toBe(true)
    for (const entry of traces) {
      expect(entry.summary.length).toBeGreaterThan(0)
      expect(typeof entry.matched).toBe('boolean')
    }
  })
})
