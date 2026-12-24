import { describe, expect, it } from 'vite-plus/test'

import { diffStackSpecs } from './diff.ts'
import {
  buildPromotionPlan,
  DEFAULT_ENVIRONMENT_PROFILES,
  type EnvironmentStage,
} from './promotion.ts'
import type { StackSpec } from './spec.ts'

const SPEC: StackSpec = {
  version: 1,
  meta: { id: 'gov-stack', title: 'Governed Stack' },
  initialCard: 'main',
  initialState: {},
  orchestrations: {},
  cards: [{ id: 'main', title: 'Main', blocks: [] }],
}

function profileFor(stage: EnvironmentStage) {
  const profile = DEFAULT_ENVIRONMENT_PROFILES.find((entry) => entry.id === stage)
  if (profile === undefined) {
    throw new Error(`No default profile for ${stage}`)
  }
  // Signing has its own tests; these cases isolate the change-note and review rules.
  return { ...profile, requireSignature: false }
}

function plan(options: {
  readonly stage: EnvironmentStage
  readonly releaseNotes: string
  readonly cncReviewed: boolean
  readonly previousSpec?: StackSpec
  readonly replaceLiveAcknowledged?: boolean
}) {
  return buildPromotionPlan({
    spec: SPEC,
    previousSpec: options.previousSpec,
    targetProfile: profileFor(options.stage),
    version: '1.0.0',
    releaseNotes: options.releaseNotes,
    cncReviewed: options.cncReviewed,
    replaceLiveAcknowledged: options.replaceLiveAcknowledged ?? false,
  })
}

describe('Wave UI-4a promotion plan governance', () => {
  it.each(['PY', 'PD'] as const)(
    'blocks %s promotion until change notes are entered and CNC review is confirmed',
    async (stage) => {
      const env = profileFor(stage).jdeEnvironment
      const notesBlocker = `Enter change notes before promoting to ${env}.`
      const reviewBlocker = `Confirm peer / CNC review for ${env} before promoting.`

      const neither = await plan({ stage, releaseNotes: '   ', cncReviewed: false })
      expect(neither.ready).toBe(false)
      expect(neither.blockers).toEqual([notesBlocker, reviewBlocker])

      const notesOnly = await plan({ stage, releaseNotes: 'Verified SO 1042', cncReviewed: false })
      expect(notesOnly.ready).toBe(false)
      expect(notesOnly.blockers).toEqual([reviewBlocker])

      const reviewOnly = await plan({ stage, releaseNotes: '', cncReviewed: true })
      expect(reviewOnly.ready).toBe(false)
      expect(reviewOnly.blockers).toEqual([notesBlocker])

      const both = await plan({ stage, releaseNotes: 'Verified SO 1042', cncReviewed: true })
      expect(both.blockers).toEqual([])
      expect(both.ready).toBe(true)
    },
  )

  it('lets a Development promotion through without change notes or CNC review', async () => {
    const dv = await plan({ stage: 'DV', releaseNotes: '', cncReviewed: false })
    expect(dv.blockers).toEqual([])
    expect(dv.ready).toBe(true)
  })

  it('blocks replacing a live app with a different title or ID until the operator acknowledges it', async () => {
    const renamedLive: StackSpec = { ...SPEC, meta: { id: 'gov-stack', title: 'Credit Holds' } }
    const otherIdLive: StackSpec = {
      ...SPEC,
      meta: { id: 'credit-holds', title: 'Governed Stack' },
    }

    const renamed = await plan({
      stage: 'DV',
      releaseNotes: '',
      cncReviewed: false,
      previousSpec: renamedLive,
    })
    expect(renamed.replacesLiveApp).toBe('"Credit Holds" (gov-stack)')
    expect(renamed.ready).toBe(false)
    expect(renamed.blockers).toEqual([
      'Acknowledge replacing live app "Credit Holds" (gov-stack) before promoting.',
    ])

    const otherId = await plan({
      stage: 'DV',
      releaseNotes: '',
      cncReviewed: false,
      previousSpec: otherIdLive,
    })
    expect(otherId.replacesLiveApp).toBe('"Governed Stack" (credit-holds)')
    expect(otherId.ready).toBe(false)

    const acknowledged = await plan({
      stage: 'DV',
      releaseNotes: '',
      cncReviewed: false,
      previousSpec: renamedLive,
      replaceLiveAcknowledged: true,
    })
    expect(acknowledged.replacesLiveApp).toBe('"Credit Holds" (gov-stack)')
    expect(acknowledged.blockers).toEqual([])
    expect(acknowledged.ready).toBe(true)
  })

  it('reports no live replacement for a first release or an update to the same app', async () => {
    const first = await plan({ stage: 'DV', releaseNotes: '', cncReviewed: false })
    expect(first.replacesLiveApp).toBeUndefined()

    const sameApp = await plan({
      stage: 'DV',
      releaseNotes: '',
      cncReviewed: false,
      previousSpec: SPEC,
    })
    expect(sameApp.replacesLiveApp).toBeUndefined()
    expect(sameApp.ready).toBe(true)
  })
})

describe('Wave UI-4a diff copy uses singular and plural nouns', () => {
  const section = (id: string) => ({ kind: 'section', id, title: 'Section', blocks: [] }) as const
  const [a, b, c] = [section('a'), section('b'), section('c')]

  it('describes an initial release with one card and one orchestration in the singular', () => {
    const one: StackSpec = {
      ...SPEC,
      orchestrations: {
        lookup: { name: 'ORCH_LOOKUP', label: 'Lookup', mode: 'query', inputFormat: 'inputs' },
      },
    }
    expect(diffStackSpecs(undefined, one).entries[0]?.detail).toBe(
      'Initial release (1 card, 1 orchestration)',
    )
    const two: StackSpec = {
      ...one,
      orchestrations: {
        ...one.orchestrations,
        other: { name: 'ORCH_OTHER', label: 'Other', mode: 'query', inputFormat: 'inputs' },
      },
      cards: [...one.cards, { id: 'second', title: 'Second', blocks: [] }],
    }
    expect(diffStackSpecs(undefined, two).entries[0]?.detail).toBe(
      'Initial release (2 cards, 2 orchestrations)',
    )
    expect(diffStackSpecs(undefined, SPEC).entries[0]?.detail).toBe(
      'Initial release (1 card, 0 orchestrations)',
    )
  })

  it('counts blocks on added, changed and removed cards without "(s)"', () => {
    const withOne: StackSpec = {
      ...SPEC,
      cards: [...SPEC.cards, { id: 'extra', title: 'Extra', blocks: [a] }],
    }
    const withTwo: StackSpec = {
      ...SPEC,
      cards: [...SPEC.cards, { id: 'extra', title: 'Extra', blocks: [a, b] }],
    }
    const details = (before: StackSpec, after: StackSpec) =>
      diffStackSpecs(before, after).entries.map((entry) => `${entry.kind}: ${entry.detail}`)

    expect(details(SPEC, withOne)).toEqual(['added: New card with 1 block'])
    expect(details(SPEC, withTwo)).toEqual(['added: New card with 2 blocks'])
    expect(details(withOne, withTwo)).toEqual(['changed: +1 block'])
    expect(details(withTwo, withOne)).toEqual(['changed: -1 block'])
    expect(details(withOne, SPEC)).toEqual(['removed: Removed card (1 block)'])
    expect(details(withTwo, SPEC)).toEqual(['removed: Removed card (2 blocks)'])
    const grown: StackSpec = {
      ...SPEC,
      cards: [...SPEC.cards, { id: 'extra', title: 'Extra', blocks: [a, b, c] }],
    }
    expect(details(withOne, grown)).toEqual(['changed: +2 blocks'])
  })
})
