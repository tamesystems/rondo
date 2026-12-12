import { describe, expect, it } from 'vite-plus/test'

import { always, alwaysImpliesEventually, alwaysNext, evaluateLtlProperties } from './ltl.ts'

interface MockState {
  readonly overflow: boolean
  readonly modalOpen: boolean
  readonly action: string
  readonly busy: boolean
}

describe('LTL browser property evaluator', () => {
  const properties = [
    always<MockState>(
      'no_overflow',
      (s) => !s.overflow,
      () => 'overflowed',
    ),
    alwaysNext<MockState>(
      'escape_closes_modal',
      (s) => s.modalOpen && s.action === 'key:Escape',
      (next) => !next.modalOpen,
      () => 'modal stayed open',
    ),
    alwaysImpliesEventually<MockState>(
      'busy_settles',
      (s) => s.busy,
      (s) => !s.busy,
      () => 'stayed busy',
    ),
  ]

  it('passes valid traces where safety, transition, and liveness rules all hold', () => {
    const trace: MockState[] = [
      { overflow: false, modalOpen: false, action: 'init', busy: false },
      { overflow: false, modalOpen: true, action: 'key:Escape', busy: true },
      { overflow: false, modalOpen: false, action: 'settle', busy: false },
    ]
    const results = evaluateLtlProperties(trace, properties)
    expect(results.every((r) => r.ok)).toBe(true)
  })

  it('catches safety, next-step, and liveness violations with exact step indices', () => {
    const badTrace: MockState[] = [
      { overflow: false, modalOpen: true, action: 'key:Escape', busy: false },
      { overflow: true, modalOpen: true, action: 'click:Save', busy: true },
      { overflow: false, modalOpen: false, action: 'noop', busy: true },
    ]
    const results = evaluateLtlProperties(badTrace, properties)
    expect(results.find((r) => r.name === 'no_overflow')).toMatchObject({ ok: false, atStep: 1 })
    expect(results.find((r) => r.name === 'escape_closes_modal')).toMatchObject({
      ok: false,
      atStep: 1,
    })
    expect(results.find((r) => r.name === 'busy_settles')).toMatchObject({ ok: false, atStep: 1 })
  })
})
