import { describe, expect, it } from 'vite-plus/test'

import {
  applyStackPatch,
  buildStackCatalogPrompt,
  createUniqueId,
  HELD_ORDERS_STACK,
  type StackPatch,
} from './core.ts'

describe('StackPatch engine & AI catalog prompt', () => {
  it('applies visual/AI patches cleanly (meta, fields, columns, reordering, actions)', () => {
    const addField = applyStackPatch(HELD_ORDERS_STACK, {
      op: 'addFormField',
      cardId: 'search',
      field: {
        id: 'req-date',
        kind: 'date',
        label: 'Requested Date',
        stateKey: 'requestedDate',
      },
      initialValue: '12/10/2026',
    })
    expect(addField.ok).toBe(true)
    if (!addField.ok) {
      return
    }
    expect(addField.spec.initialState.requestedDate).toBe('12/10/2026')

    const moveField = applyStackPatch(addField.spec, {
      op: 'moveFormField',
      cardId: 'search',
      fieldId: 'req-date',
      direction: -1,
    })
    expect(moveField.ok).toBe(true)

    const addColumn = applyStackPatch(addField.spec, {
      op: 'addTableColumn',
      cardId: 'search',
      column: { key: 'F4201_VR01', label: 'Customer PO' },
    })
    expect(addColumn.ok).toBe(true)
    if (!addColumn.ok) {
      return
    }
    const removeColumn = applyStackPatch(addColumn.spec, {
      op: 'removeTableColumn',
      cardId: 'search',
      columnKey: 'F4201_VR01',
    })
    expect(removeColumn.ok).toBe(true)
  })

  it('rejects unsafe patches that introduce empty scripts or mutating onEnter calls', () => {
    const badScript: StackPatch = {
      op: 'setScript',
      scriptId: 'empty',
      script: { label: 'Empty', code: '   ' },
    }
    const result = applyStackPatch(HELD_ORDERS_STACK, badScript)
    expect(result.ok).toBe(false)

    const badCard: StackPatch = {
      op: 'addCard',
      card: {
        id: 'auto-mutate',
        title: 'Auto Mutate',
        onEnter: [{ type: 'callOrchestration', binding: 'releaseHold', inputs: {} }],
        blocks: [],
      },
    }
    const badResult = applyStackPatch(HELD_ORDERS_STACK, badCard)
    expect(badResult.ok).toBe(false)
    if (!badResult.ok) {
      expect(badResult.errors[0]).toContain('MUTATION_ON_ENTER')
    }
  })

  it('compiles a grounded catalog prompt with discovered orchestrations and safety rules', () => {
    const prompt = buildStackCatalogPrompt({
      orchestrations: [
        {
          name: 'DEMO_ORCH_HELD_ORDERS_GET',
          description: 'Fetch held orders',
          inputFormat: 'JDE Standard',
          inputs: [{ name: 'Branch_Plant', type: 'String' }],
        },
      ],
      currentSpec: HELD_ORDERS_STACK,
    })
    expect(prompt).toContain('DEMO_ORCH_HELD_ORDERS_GET')
    expect(prompt).toContain('Branch_Plant:String')
    expect(prompt).toContain('card.onEnter')
    expect(prompt).toContain('Sales Order Hold Release')
    expect(prompt).toContain('lookup')
    expect(prompt).toContain('fileUpload')
    expect(prompt).toContain('bulkAction')
    expect(prompt).toContain('stepper')
    expect(prompt).toContain('StackPatch')
  })

  it('generates deterministic unique IDs and supports full visual studio block/card/column/field ops', () => {
    const existing = new Set(['field-requested-date'])
    expect(createUniqueId('field', 'Requested Date', existing)).toBe('field-requested-date-2')
    expect(createUniqueId('card', 'New Card', new Set())).toBe('card-new-card')

    const added = applyStackPatch(HELD_ORDERS_STACK, {
      op: 'addBlock',
      cardId: 'search',
      block: { kind: 'banner', id: 'note-1', tone: 'info', message: 'Check branch code.' },
    })
    expect(added.ok).toBe(true)
    if (!added.ok) {
      return
    }
    const moved = applyStackPatch(added.spec, {
      op: 'moveBlock',
      cardId: 'search',
      blockId: 'note-1',
      direction: -1,
    })
    expect(moved.ok).toBe(true)
    if (!moved.ok) {
      return
    }
    const updatedField = applyStackPatch(moved.spec, {
      op: 'updateFormField',
      cardId: 'search',
      fieldId: 'holdCode',
      patch: { label: 'Credit Hold Code', required: true },
    })
    expect(updatedField.ok).toBe(true)
    if (!updatedField.ok) {
      return
    }
    const updatedCol = applyStackPatch(updatedField.spec, {
      op: 'updateTableColumn',
      cardId: 'search',
      columnKey: 'F4201_HOLD',
      patch: { label: 'Hold Status' },
    })
    expect(updatedCol.ok).toBe(true)
    if (!updatedCol.ok) {
      return
    }
    const movedCol = applyStackPatch(updatedCol.spec, {
      op: 'moveTableColumn',
      cardId: 'search',
      columnKey: 'F4201_HOLD',
      direction: -1,
    })
    expect(movedCol.ok).toBe(true)
    if (!movedCol.ok) {
      return
    }
    const removedBlock = applyStackPatch(movedCol.spec, {
      op: 'removeBlock',
      cardId: 'search',
      blockId: 'note-1',
    })
    expect(removedBlock.ok).toBe(true)
  })
})
