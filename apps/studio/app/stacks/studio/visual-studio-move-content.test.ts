import { describe, expect, it } from 'vite-plus/test'

import { enumerateDragCandidates, parseStackSpec, type StackSpec } from '@tamesystems/rondo-stacks'

function fixture(): StackSpec {
  const raw = {
    version: 1,
    meta: { id: 'move-content', title: 'Move content' },
    orchestrations: {},
    initialState: {},
    initialCard: 'card-a',
    cards: [
      {
        id: 'card-a',
        title: 'Card A',
        description: 'Card A description',
        refreshSeconds: 30,
        speakOnEnter: 'Card A prompt',
        blocks: [
          {
            kind: 'section',
            id: 'section-a',
            title: 'Section A',
            description: 'Section A description',
            step: 1,
            collapsible: true,
            defaultCollapsed: false,
            blocks: [],
          },
          {
            kind: 'form',
            id: 'form-a',
            fields: [
              {
                id: 'field-a',
                kind: 'text',
                label: 'Field A',
                stateKey: 'fieldA',
                placeholder: 'Field A placeholder',
                hint: 'Field A hint',
                required: true,
                colSpan: 1,
                maxLength: 20,
                ddAlias: 'LITM',
                decimals: 0,
              },
              {
                id: 'field-b',
                kind: 'text',
                label: 'Field B',
                stateKey: 'fieldB',
                placeholder: 'Field B placeholder',
                hint: 'Field B hint',
                required: false,
                colSpan: 2,
              },
            ],
            columns: 2,
            actions: [],
          },
          {
            kind: 'table',
            id: 'table-a',
            title: 'Table A',
            rowsPath: 'rows',
            filterField: 'item',
            filterStateKey: 'filter',
            filterLabel: 'Filter',
            emptyMessage: 'No rows',
            selectStateKey: 'selected',
            searchable: true,
            sortable: true,
            exportable: true,
            pageSize: 25,
            columns: [
              {
                key: 'col-a',
                label: 'Column A',
                format: 'text',
                width: 'wide',
                editable: true,
                decimalShift: 0,
              },
              {
                key: 'col-b',
                label: 'Column B',
                format: 'number',
                width: 'compact',
                summary: 'sum',
              },
            ],
          },
        ],
      },
      {
        id: 'card-b',
        title: 'Card B',
        description: 'Card B description',
        blocks: [],
      },
    ],
  }
  const parsed = parseStackSpec(raw)
  if (!parsed.ok) {
    throw new Error(`Expected valid fixture: ${parsed.errors.join(', ')}`)
  }
  return parsed.spec
}

function serializeSpec(spec: StackSpec): StackSpec {
  const cloned = JSON.parse(JSON.stringify(spec)) as unknown
  const parsed = parseStackSpec(cloned)
  if (!parsed.ok) {
    throw new Error(`Expected valid serialized spec: ${parsed.errors.join(', ')}`)
  }
  return parsed.spec
}

function moveCard(index: number): StackSpec {
  const spec = fixture()
  const raw = JSON.parse(JSON.stringify(spec)) as StackSpec
  const cards = [...raw.cards]
  const [moved] = cards.splice(0, 1)
  if (!moved) {
    throw new Error('Expected a card')
  }
  cards.splice(index, 0, moved)
  return { ...raw, cards }
}

function moveBlock(blockId: string, toIndex: number): StackSpec {
  const spec = fixture()
  const raw = JSON.parse(JSON.stringify(spec)) as StackSpec
  const card = raw.cards[0]!
  const blocks = [...card.blocks]
  const from = blocks.findIndex((block) => block.id === blockId)
  const [moved] = blocks.splice(from, 1)
  if (!moved) {
    throw new Error('Expected a block')
  }
  blocks.splice(toIndex, 0, moved)
  return {
    ...raw,
    cards: [{ ...card, blocks }, ...raw.cards.slice(1)],
  }
}

function moveField(fieldId: string, toIndex: number): StackSpec {
  const spec = fixture()
  const raw = JSON.parse(JSON.stringify(spec)) as StackSpec
  const card = raw.cards[0]!
  const block = card.blocks[1]!
  if (block.kind !== 'form') {
    throw new Error('Expected a form block')
  }
  const fields = [...block.fields]
  const from = fields.findIndex((field) => field.id === fieldId)
  const [moved] = fields.splice(from, 1)
  if (!moved) {
    throw new Error('Expected a field')
  }
  fields.splice(toIndex, 0, moved)
  const blocks = card.blocks.map((item) =>
    item.id === block.id && item.kind === 'form' ? { ...item, fields } : item,
  )
  return { ...raw, cards: [{ ...card, blocks }, ...raw.cards.slice(1)] }
}

function moveColumn(columnKey: string, toIndex: number): StackSpec {
  const spec = fixture()
  const raw = JSON.parse(JSON.stringify(spec)) as StackSpec
  const card = raw.cards[0]!
  const block = card.blocks[2]!
  if (block.kind !== 'table') {
    throw new Error('Expected a table block')
  }
  const columns = [...block.columns]
  const from = columns.findIndex((column) => column.key === columnKey)
  const [moved] = columns.splice(from, 1)
  if (!moved) {
    throw new Error('Expected a column')
  }
  columns.splice(toIndex, 0, moved)
  const blocks = card.blocks.map((item) =>
    item.id === block.id && item.kind === 'table' ? { ...item, columns } : item,
  )
  return { ...raw, cards: [{ ...card, blocks }, ...raw.cards.slice(1)] }
}

describe('M10 E3 VisualStudio item moves keep every stored field', () => {
  it('keeps full card content when cards are reordered', () => {
    const spec = fixture()
    const candidate = enumerateDragCandidates(spec, { kind: 'card', cardId: 'card-a' }).find(
      (item) => item.id === 'slot-1',
    )
    expect(candidate).toBeDefined()
    expect(serializeSpec(candidate!.state)).toEqual(moveCard(1))
  })

  it('keeps full block content when blocks are moved', () => {
    const spec = fixture()
    const candidate = enumerateDragCandidates(spec, {
      kind: 'block',
      cardId: 'card-a',
      blockId: 'section-a',
    }).find((item) => item.id === 'container:root:2')
    expect(candidate).toBeDefined()
    expect(serializeSpec(candidate!.state)).toEqual(moveBlock('section-a', 2))
  })

  it('keeps full form field content when fields are reordered', () => {
    const spec = fixture()
    const candidate = enumerateDragCandidates(spec, {
      kind: 'field',
      cardId: 'card-a',
      formId: 'form-a',
      fieldId: 'field-a',
    }).find((item) => item.id === 'form:form-a:1')
    expect(candidate).toBeDefined()
    expect(serializeSpec(candidate!.state)).toEqual(moveField('field-a', 1))
  })

  it('keeps full table column content when columns are reordered', () => {
    const spec = fixture()
    const candidate = enumerateDragCandidates(spec, {
      kind: 'column',
      cardId: 'card-a',
      tableId: 'table-a',
      columnKey: 'col-a',
    }).find((item) => item.id === 'slot-1')
    expect(candidate).toBeDefined()
    expect(serializeSpec(candidate!.state)).toEqual(moveColumn('col-a', 1))
  })
})
