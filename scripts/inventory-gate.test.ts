import { describe, expect, it } from 'vite-plus/test'

import type { FeatureInventory } from '../e2e/inventory/derive.ts'
import {
  evaluateInventoryGate,
  type GateInputs,
  type PendingFile,
  type RatchetFile,
  type WitnessDeclaration,
  type WitnessResults,
} from './inventory-gate.ts'

const inventory = (ids: readonly string[]): FeatureInventory => ({
  items: ids.map((id) => ({
    id,
    category: 'block',
    name: id.split(':').at(-1) ?? id,
    source: 'fixture.ts',
  })),
})

const witness = (items: readonly string[]): WitnessDeclaration => ({
  id: 'fixture-witness',
  items,
  positive: { runner: 'vitest', file: 'fixture.test.ts', title: 'positive witness' },
  negativeControl: { runner: 'vitest', file: 'fixture.test.ts', title: 'negative control' },
})

const passingResults: WitnessResults = {
  results: [
    {
      runner: 'vitest',
      file: 'fixture.test.ts',
      title: 'positive witness',
      status: 'passed',
    },
    {
      runner: 'vitest',
      file: 'fixture.test.ts',
      title: 'negative control',
      status: 'passed',
    },
  ],
}

function inputs(overrides: Partial<GateInputs> = {}): GateInputs {
  return {
    inventory: inventory(['block:a', 'block:b']),
    witnesses: [witness(['block:a', 'block:b'])],
    pending: { items: {} },
    ratchet: { baselineInventory: ['block:a', 'block:b'], baselinePending: [] },
    results: passingResults,
    ...overrides,
  }
}

describe('feature inventory coverage gate', () => {
  it('passes when every item maps to a passing witness and its negative control', () => {
    expect(evaluateInventoryGate(inputs())).toEqual([])
  })

  it('fails and names the item when an inventory item has no witness', () => {
    const failures = evaluateInventoryGate(
      inputs({
        inventory: inventory(['block:a', 'block:b', 'block:c']),
      }),
    )
    expect(failures).toContain('Inventory item "block:c" (block) has no passing black-box witness.')
  })

  it('fails and names the removed item when a witness references an item no longer in the inventory', () => {
    const failures = evaluateInventoryGate(
      inputs({
        inventory: inventory(['block:a']),
        witnesses: [witness(['block:a', 'block:removed'])],
      }),
    )
    expect(failures).toContain(
      'Witness "fixture-witness" references removed inventory item "block:removed".',
    )
  })

  it('does not count a failed or skipped witness or a missing negative control as coverage', () => {
    const failed = evaluateInventoryGate(
      inputs({
        results: {
          results: [
            { ...passingResults.results[0]!, status: 'failed' },
            passingResults.results[1]!,
          ],
        },
      }),
    )
    expect(failed.join('\n')).toContain('Witness "fixture-witness" did not pass')
    expect(failed.join('\n')).toContain('Inventory item "block:a"')
    expect(failed.join('\n')).toContain('Inventory item "block:b"')

    const skipped = evaluateInventoryGate(
      inputs({
        results: {
          results: [
            passingResults.results[0]!,
            { ...passingResults.results[1]!, status: 'skipped' },
          ],
        },
      }),
    )
    expect(skipped.join('\n')).toContain('negative control did not pass')
  })

  it('ratchets pending: a witnessed baseline item cannot be added, only a brand-new item with a reason', () => {
    const pending = (items: Record<string, string>): PendingFile => ({ items })
    const ratchet: RatchetFile = {
      baselineInventory: ['block:a', 'block:b'],
      baselinePending: ['block:b'],
    }
    // Shrinking pending passes because block:b is now witnessed.
    expect(
      evaluateInventoryGate(
        inputs({
          pending: pending({}),
          ratchet,
        }),
      ),
    ).toEqual([])
    // Re-adding a baseline item (block:a was witnessed at baseline) fails.
    const addedBaseline = evaluateInventoryGate(
      inputs({
        pending: pending({ 'block:a': 'skipped for now' }),
        ratchet,
      }),
    )
    expect(addedBaseline.join('\n')).toContain(
      'Pending ratchet violation: inventory item "block:a" already existed at baseline and cannot be added to pending.',
    )
    // A brand-new inventory item may enter pending with a reason.
    const brandNew = evaluateInventoryGate(
      inputs({
        inventory: inventory(['block:a', 'block:b', 'block:new']),
        witnesses: [witness(['block:a', 'block:b'])],
        pending: pending({ 'block:new': 'new feature pending witness' }),
        ratchet,
      }),
    )
    expect(brandNew).toEqual([])
    // Every pending entry needs a reason.
    const noReason = evaluateInventoryGate(
      inputs({
        pending: pending({ 'block:new': '   ' }),
        ratchet,
        inventory: inventory(['block:a', 'block:b', 'block:new']),
        witnesses: [witness(['block:a', 'block:b'])],
      }),
    )
    expect(noReason).toContain('Pending item "block:new" must carry a non-empty reason.')
    // Pending cannot name a removed inventory item.
    const removed = evaluateInventoryGate(
      inputs({
        pending: pending({ 'block:gone': 'removed item' }),
        ratchet,
      }),
    )
    expect(removed).toContain('Pending entry references removed inventory item "block:gone".')
  })
})
