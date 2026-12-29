// @vitest-environment happy-dom
import { describe, expect, it } from 'vite-plus/test'

import {
  applyStackPatch,
  enumerateDragCandidates,
  HELD_ORDERS_STACK,
  type StackDragTarget,
} from '@tamesystems/rondo-stacks'

import { pickClosestId } from './declarative-drag.ts'

describe('Declarative Dragging (D2) engine', () => {
  it('enumerates valid candidate StackSpecs for fields, columns, blocks, and cards', () => {
    const fieldTarget: StackDragTarget = {
      kind: 'field',
      cardId: 'search',
      formId: 'filters-form',
      fieldId: 'hold-code',
    }
    const fieldCandidates = enumerateDragCandidates(HELD_ORDERS_STACK, fieldTarget)
    expect(fieldCandidates).toHaveLength(2)
    const firstForm = fieldCandidates[0]!.state.cards[0]!.blocks[0]!
    expect(firstForm.kind === 'section' && firstForm.blocks[0]!.kind === 'form').toBe(true)
    if (firstForm.kind === 'section' && firstForm.blocks[0]!.kind === 'form') {
      expect(firstForm.blocks[0]!.fields.map((f) => f.id)).toEqual(['hold-code', 'branch-plant'])
    }

    const colCandidates = enumerateDragCandidates(HELD_ORDERS_STACK, {
      kind: 'column',
      cardId: 'search',
      tableId: 'orders-table',
      columnKey: 'F4201_HOLD',
    })
    expect(colCandidates).toHaveLength(6)

    const blockCandidates = enumerateDragCandidates(HELD_ORDERS_STACK, {
      kind: 'block',
      cardId: 'search',
      blockId: 'filters-section',
    })
    expect(blockCandidates.length).toBeGreaterThanOrEqual(2)

    const cardCandidates = enumerateDragCandidates(HELD_ORDERS_STACK, {
      kind: 'card',
      cardId: 'search',
    })
    expect(cardCandidates).toHaveLength(2)
    expect(cardCandidates[1]!.state.cards.map((c) => c.id)).toEqual(['release', 'search'])
  })

  it('enumerates cross-form field drops and cross-section block drops', () => {
    const withSecondForm = applyStackPatch(HELD_ORDERS_STACK, {
      op: 'addBlock',
      cardId: 'search',
      block: {
        kind: 'form',
        id: 'extra-form',
        columns: 2,
        fields: [{ id: 'extra-field', kind: 'text', label: 'Notes', stateKey: 'notes' }],
        actions: [],
      },
    })
    expect(withSecondForm.ok).toBe(true)
    if (!withSecondForm.ok) {
      return
    }
    const candidates = enumerateDragCandidates(withSecondForm.spec, {
      kind: 'field',
      cardId: 'search',
      formId: 'filters-form',
      fieldId: 'hold-code',
    })
    // 2 slots in filters-form + 2 slots (before/after extra-field) in extra-form = 4
    expect(candidates).toHaveLength(4)
    const movedToExtra = candidates.find((c) => c.id === 'form:extra-form:1')!
    const extraForm = movedToExtra.state.cards[0]!.blocks.find((b) => b.id === 'extra-form')!
    expect(extraForm.kind).toBe('form')
    if (extraForm.kind === 'form') {
      expect(extraForm.fields.map((f) => f.id)).toEqual(['extra-field', 'hold-code'])
    }
    const originSection = movedToExtra.state.cards[0]!.blocks[0]!
    if (originSection.kind === 'section' && originSection.blocks[0]!.kind === 'form') {
      expect(originSection.blocks[0]!.fields.map((f) => f.id)).toEqual(['branch-plant'])
    }

    // Also verify a root-level block can be dropped inside a section
    const bannerCandidates = enumerateDragCandidates(withSecondForm.spec, {
      kind: 'block',
      cardId: 'search',
      blockId: 'extra-form',
    })
    expect(bannerCandidates.some((c) => c.id.startsWith('container:filters-section:'))).toBe(true)
    expect(bannerCandidates.some((c) => c.id.startsWith('container:results-section:'))).toBe(true)
  })

  it('picks the closest 2D target with hysteresis favoring the current slot', () => {
    const points = [
      { id: 'slot-0', x: 100, y: 40 },
      { id: 'slot-1', x: 300, y: 40 },
      { id: 'slot-2', x: 100, y: 140 },
    ]
    // Near midpoint (202px): hysteresis keeps slot-0 active until pointer clearly crosses
    expect(pickClosestId(points, { x: 202, y: 40 }, 'slot-0', 6)).toBe('slot-0')
    // Clearly closer to slot-1 switches immediately
    expect(pickClosestId(points, { x: 240, y: 40 }, 'slot-0', 6)).toBe('slot-1')
    // Dragging down into row 2 picks slot-2 cleanly
    expect(pickClosestId(points, { x: 110, y: 130 }, 'slot-1', 6)).toBe('slot-2')
  })
})
