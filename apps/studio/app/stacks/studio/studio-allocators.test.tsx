// @vitest-environment happy-dom
import { createRoot } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import type { DiscoveredOrchestration, EnterpriseOne } from '@tamesystems/rondo-host'
import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import {
  applyGeneratedCardToSpec,
  applyStackPatch,
  generateCardFromOrchestration,
  lintStackSpec,
  parseStackSpec,
  walkBlockTree,
  type StackBlock,
  type StackPatch,
  type StackSelection,
  type StackSpec,
} from '@tamesystems/rondo-stacks'

import {
  renderBlockInspector,
  renderOrchestrationInspector,
  type InspectorEnv,
} from './InspectorParts.tsx'
import { buildJdeLookupPresetPatches, JDE_VISUAL_ASSIST_PRESETS } from './jde-presets.ts'
import {
  allocateUniqueColumnKey,
  allocateUniqueId,
  allocateUniqueStateKey,
  buildDuplicateSelectionPatch,
  buildPasteBlockPatch,
  collectAllCardFieldIds,
  collectAllStateKeys,
  collectBlockIds,
  collectCardButtonIdSet,
} from './studio-helpers.ts'
import { VisualStudio } from './VisualStudio.tsx'

// happy-dom cannot parse `@layer` rules emitted by Remix `css()`; styles are not under test.
const insertRuleDesc = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, 'insertRule')
const originalInsertRule = insertRuleDesc?.value as
  | ((this: CSSStyleSheet, rule: string, index?: number) => number)
  | undefined
CSSStyleSheet.prototype.insertRule = function (this: CSSStyleSheet, rule: string, index?: number) {
  try {
    return originalInsertRule ? originalInsertRule.call(this, rule, index) : 0
  } catch {
    return 0
  }
}

const cleanups: (() => void)[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  document.body.innerHTML = ''
})

async function flushUi(): Promise<void> {
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 15))
}

function findButton(host: HTMLElement, text: string): HTMLButtonElement | undefined {
  const buttons = Array.from(host.querySelectorAll('button'))
  return (
    buttons.find((btn) => btn.textContent?.trim() === text) ??
    buttons.find((btn) => btn.textContent?.includes(text))
  )
}

function applyChecked(spec: StackSpec, patch: StackPatch): StackSpec {
  const res = applyStackPatch(spec, patch)
  expect(res.ok, res.ok ? '' : res.errors.join('; ')).toBe(true)
  if (!res.ok) {
    throw new Error(res.errors.join('; '))
  }
  return res.spec
}

function collectFormStateKeys(blocks: readonly StackBlock[]): string[] {
  const keys: string[] = []
  walkBlockTree(blocks, (block) => {
    if (block.kind === 'form') {
      keys.push(...block.fields.map((f) => f.stateKey))
    }
  })
  return keys
}

function mountStudio(
  initialSpec: StackSpec,
  options: {
    readonly enterpriseOne?: EnterpriseOne | undefined
    readonly initialPanel?: 'outline' | undefined
    readonly initialSelection?: StackSelection | undefined
    readonly initialCardId?: string | undefined
  } = {},
) {
  const { client } = createFakeOrchestrationClient(() => ({}))
  const enterpriseOne: EnterpriseOne = options.enterpriseOne ?? {
    client,
    user: { userId: 'ALLOC_TEST', environment: 'JDV920' },
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  let currentSpec = initialSpec
  const onChange = vi.fn<(next: StackSpec) => void>()

  const render = (nextSpec: StackSpec) => {
    currentSpec = nextSpec
    root.render(
      <VisualStudio
        spec={nextSpec}
        enterpriseOne={enterpriseOne}
        initialPanel={options.initialPanel}
        initialSelection={options.initialSelection}
        initialCardId={options.initialCardId}
        onChange={(updated) => {
          onChange(updated)
          render(updated)
        }}
      />,
    )
    root.flush()
  }

  render(initialSpec)
  const dispose = () => {
    root.dispose()
    container.remove()
  }
  cleanups.push(dispose)
  return {
    container,
    root,
    onChange,
    getSpec: () => currentSpec,
    dispose,
  }
}

function makeEnv(spec: StackSpec, patches: StackPatch[]): InspectorEnv {
  return {
    spec,
    tab: 'setup',
    onPatch: (patch) => patches.push(patch),
    onSelect: () => undefined,
  }
}

function mountInspector(render: () => unknown) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  cleanups.push(() => {
    root.dispose()
    host.remove()
  })
  root.render(render() as never)
  root.flush()
  return { host, root }
}

describe('studio-slice-3c2: shared normalized ID/key allocators and deep subtree paste', () => {
  it('AT1: pasting a copied section allocates fresh outer/nested block IDs, field IDs, button IDs, and state keys', () => {
    const parsed = parseStackSpec({
      version: 1,
      meta: { id: 'paste-subtree-spec', title: 'Paste Subtree Test' },
      initialCard: 'main',
      initialState: {},
      orchestrations: {},
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'section',
              id: 'sec-order',
              title: 'Order Section',
              blocks: [
                {
                  kind: 'form',
                  id: 'form-order',
                  fields: [
                    { id: 'fld-part', label: 'Part No', stateKey: 'part_no', kind: 'text' },
                    { id: 'fld-qty', label: 'Quantity', stateKey: 'order_qty', kind: 'number' },
                  ],
                  actions: [{ id: 'btn-submit', label: 'Submit', variant: 'primary', actions: [] }],
                },
                {
                  kind: 'actions',
                  id: 'act-toolbar',
                  buttons: [{ id: 'btn-reset', label: 'Reset', variant: 'secondary', actions: [] }],
                },
              ],
            },
          ],
        },
      ],
    })
    if (!parsed.ok) {
      throw new Error(parsed.errors.join('; '))
    }

    const studio = mountStudio(parsed.spec, {
      initialCardId: 'main',
      initialSelection: { kind: 'block', cardId: 'main', blockId: 'sec-order' },
    })

    // Copy selected section, then paste it twice into the same card
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }))
    studio.root.flush()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }))
    studio.root.flush()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }))
    studio.root.flush()

    const card = studio.getSpec().cards[0]!
    expect(card.blocks).toHaveLength(3)

    const allBlockIds = collectBlockIds(card.blocks)
    expect(allBlockIds).toHaveLength(9)
    expect(new Set(allBlockIds).size).toBe(9)

    const allFieldIds = collectAllCardFieldIds(card)
    expect(allFieldIds).toHaveLength(6)
    expect(new Set(allFieldIds).size).toBe(6)

    const allButtonIds: string[] = []
    walkBlockTree(card.blocks, (b) => {
      if (b.kind === 'form') {
        allButtonIds.push(...b.actions.map((btn) => btn.id))
      } else if (b.kind === 'actions') {
        allButtonIds.push(...b.buttons.map((btn) => btn.id))
      }
    })
    expect(allButtonIds).toHaveLength(6)
    expect(collectCardButtonIdSet(card).size).toBe(6)

    const allStateKeys = collectFormStateKeys(card.blocks)
    expect(allStateKeys).toHaveLength(6)
    expect(new Set(allStateKeys).size).toBe(6)
    for (const key of allStateKeys) {
      expect(key).not.toContain('-')
    }
    expect(lintStackSpec(studio.getSpec())).toEqual([])
  })

  it('AT2: running Generate card again for ORCH_GET_ORDERS allocates fresh cardId and bindingKey without overwriting existing authored card or binding', async () => {
    const discoveredOrch: DiscoveredOrchestration = {
      name: 'ORCH_GET_ORDERS',
      description: 'Fetch open orders',
      inputFormat: 'JDE Standard',
      inputs: [{ name: 'MCU', type: 'String' }],
      outputs: [{ name: 'DOCO', type: 'Number' }],
    }

    const baseParsed = parseStackSpec({
      version: 1,
      meta: { id: 'gen-card-unique', title: 'Generate Card Unique' },
      initialCard: 'home',
      initialState: {},
      orchestrations: {},
      cards: [{ id: 'home', title: 'Home', blocks: [] }],
    })
    if (!baseParsed.ok) {
      throw new Error(baseParsed.errors.join('; '))
    }

    // Seed spec with an existing authored card + customized binding already generated from ORCH_GET_ORDERS
    const firstGenerated = generateCardFromOrchestration({ orchestration: discoveredOrch })
    const seededSpec = applyGeneratedCardToSpec(baseParsed.spec, {
      ...firstGenerated,
      binding: { ...firstGenerated.binding, label: 'Authored Orders Query' },
      card: { ...firstGenerated.card, title: 'Authored Orders Card' },
    })

    const enterpriseOne: EnterpriseOne = {
      user: { userId: 'GEN_TEST', environment: 'JDV920' },
      client: {
        async invoke() {
          return { jde__status: 'SUCCESS' }
        },
        async discover() {
          return [discoveredOrch]
        },
      },
    }

    const studio = mountStudio(seededSpec, { enterpriseOne, initialPanel: 'outline' })

    const triggerGenerate = async () => {
      const addBtn = findButton(studio.container, '+ Add')
      expect(addBtn).toBeDefined()
      addBtn!.click()
      studio.root.flush()
      await flushUi()
      studio.root.flush()

      const discoverBtn = findButton(studio.container, 'Discover')
      if (discoverBtn) {
        discoverBtn.click()
        await flushUi()
        studio.root.flush()
      }

      const orchBtn = findButton(studio.container, 'ORCH_GET_ORDERS')
      expect(orchBtn).toBeDefined()
      orchBtn!.click()
      studio.root.flush()

      const generateBtn = findButton(studio.container, 'Generate card')
      expect(generateBtn).toBeDefined()
      generateBtn!.click()
      await flushUi()
      studio.root.flush()
    }

    await triggerGenerate()
    await triggerGenerate()

    const updated = studio.getSpec()
    // Home + original authored card + 2 newly generated cards
    expect(updated.cards).toHaveLength(4)
    expect(new Set(updated.cards.map((c) => c.id)).size).toBe(4)

    // Original authored card and binding must remain untouched
    const originalCard = updated.cards.find((c) => c.id === firstGenerated.card.id)
    expect(originalCard?.title).toBe('Authored Orders Card')
    expect(updated.orchestrations[firstGenerated.bindingKey]?.label).toBe('Authored Orders Query')

    // All three ORCH_GET_ORDERS bindings must coexist under distinct keys
    expect(Object.keys(updated.orchestrations)).toHaveLength(3)

    // Each newly generated card's submit action must point to its own newly allocated bindingKey
    const newCards = updated.cards.filter((c) => c.id !== 'home' && c.id !== firstGenerated.card.id)
    expect(newCards).toHaveLength(2)
    const wiredBindings = newCards.map((card) => {
      const form = card.blocks.find((b) => b.kind === 'form')
      if (!form || form.kind !== 'form') {
        throw new Error(`Expected form on generated card ${card.id}`)
      }
      const step = form.actions[0]?.actions[0]
      if (!step || step.type !== 'callOrchestration') {
        throw new Error(`Expected callOrchestration on generated card ${card.id}`)
      }
      return step.binding
    })
    expect(new Set(wiredBindings).size).toBe(2)
    for (const key of wiredBindings) {
      expect(key).not.toBe(firstGenerated.bindingKey)
      expect(updated.orchestrations[key]?.name).toBe('ORCH_GET_ORDERS')
    }
  })

  it('AT3: allocates normalized unique state keys against initialState AND existing form fields across Create input form, JDE presets, Visual Assist presets, and duplicate', () => {
    const parsed = parseStackSpec({
      version: 1,
      meta: { id: 'state-key-alloc', title: 'State Key Allocator Test' },
      initialCard: 'main',
      initialState: {},
      orchestrations: {
        partOrch: {
          name: 'ORCH_PART_LOOKUP',
          label: 'Part Lookup',
          mode: 'query',
          inputFormat: 'inputs',
          declaredInputs: [
            { name: 'Part No', type: 'String' },
            { name: 'Part_No', type: 'String' },
          ],
        },
      },
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'form',
              id: 'form-1',
              fields: [
                // Deliberately NOT present in spec.initialState
                {
                  id: 'fld-existing-part',
                  label: 'Existing Part',
                  stateKey: 'part_no',
                  kind: 'text',
                },
                {
                  id: 'fld-existing-an8',
                  label: 'Existing AN8',
                  stateKey: 'addressNumber',
                  kind: 'text',
                },
                {
                  id: 'fld-existing-copy',
                  label: 'Existing Part Copy',
                  stateKey: 'part_no_copy',
                  kind: 'text',
                },
              ],
              actions: [],
            },
          ],
        },
      ],
    })
    if (!parsed.ok) {
      throw new Error(parsed.errors.join('; '))
    }

    let spec = parsed.spec
    const patches: StackPatch[] = []

    // 1. Create input form for orchestration with "Part No" and "Part_No"
    const { host: orchHost } = mountInspector(() =>
      renderOrchestrationInspector(
        'partOrch',
        spec.orchestrations.partOrch!,
        'main',
        makeEnv(spec, patches),
      ),
    )
    const createFormBtn = findButton(orchHost, 'Create input form (2)')
    expect(createFormBtn).toBeDefined()
    createFormBtn!.click()
    spec = applyChecked(spec, patches.pop()!)

    const createdForm = spec.cards[0]!.blocks[1]
    expect(createdForm?.kind).toBe('form')
    if (createdForm?.kind === 'form') {
      const newKeys = createdForm.fields.map((f) => f.stateKey)
      expect(newKeys).toHaveLength(2)
      expect(new Set(['part_no', ...newKeys]).size).toBe(3)
      for (const k of newKeys) {
        expect(k).not.toContain('-')
      }
    }

    // 2. Visual Assist lookup preset (va-f0101 uses stateKeyBase: 'addressNumber')
    const vaF0101 = JDE_VISUAL_ASSIST_PRESETS.find((p) => p.id === 'va-f0101')!
    const vaPlan = buildJdeLookupPresetPatches(spec, 'main', 'form-1', vaF0101)
    for (const p of vaPlan.patches) {
      spec = applyChecked(spec, p)
    }

    // 3. JDE field preset (an8 uses baseKey: 'addressNumber') via inspector select
    const formBlock = spec.cards[0]!.blocks[0]!
    const { host: formHost } = mountInspector(() =>
      renderBlockInspector('main', formBlock, makeEnv(spec, patches)),
    )
    const presetSelect = formHost.querySelector('#insp-form-jde-preset') as HTMLSelectElement | null
    expect(presetSelect).not.toBeNull()
    presetSelect!.value = 'an8'
    presetSelect!.dispatchEvent(new Event('change', { bubbles: true }))
    spec = applyChecked(spec, patches.pop()!)

    // 4. Duplicate field whose `_copy` normalized key already exists ('part_no_copy')
    const dupPlan = buildDuplicateSelectionPatch(spec, {
      kind: 'field',
      cardId: 'main',
      formId: 'form-1',
      fieldId: 'fld-existing-part',
    })
    expect(dupPlan).toBeDefined()
    spec = applyChecked(spec, dupPlan!.patch)

    const allKeys = collectFormStateKeys(spec.cards[0]!.blocks)
    expect(new Set(allKeys).size).toBe(allKeys.length)
  })

  it('AT4: quick-add column checks uniqueness in final COL_* uppercase representation and never recreates COL_COLUMN_3 after deleting COL_COLUMN_2', () => {
    const parsed = parseStackSpec({
      version: 1,
      meta: { id: 'col-key-alloc', title: 'Column Key Allocator Test' },
      initialCard: 'main',
      initialState: { rows: [] },
      orchestrations: {},
      cards: [
        {
          id: 'main',
          title: 'Main',
          blocks: [
            {
              kind: 'table',
              id: 'tbl-orders',
              title: 'Orders',
              rowsPath: 'rows',
              columns: [
                { key: 'COL_COLUMN_1', label: 'Column 1' },
                // COL_COLUMN_2 was deleted, leaving 2 columns including COL_COLUMN_3
                { key: 'COL_COLUMN_3', label: 'Column 3' },
              ],
            },
          ],
        },
      ],
    })
    if (!parsed.ok) {
      throw new Error(parsed.errors.join('; '))
    }

    const studio = mountStudio(parsed.spec, { initialCardId: 'main' })
    const addColBtn = findButton(studio.container, '+ Add column')
    expect(addColBtn).toBeDefined()
    addColBtn!.click()
    studio.root.flush()

    const table = studio.getSpec().cards[0]!.blocks[0]
    expect(table?.kind).toBe('table')
    if (table?.kind === 'table') {
      const keys = table.columns.map((c) => c.key)
      expect(keys).toHaveLength(3)
      expect(new Set(keys).size).toBe(3)
      expect(keys[2]).not.toBe('COL_COLUMN_3')
      expect(keys[2]).toMatch(/^COL_[A-Z0-9_]+$/)
    }
  })

  it('allocators normalize before collision checks, reserve allocated keys, and collect state keys across all cards', () => {
    const idSet = new Set(['field-item-code'])
    expect(allocateUniqueId('field', 'Item Code', idSet)).toBe('field-item-code-2')
    expect(allocateUniqueId('field', 'Item Code', idSet)).toBe('field-item-code-3')
    expect(idSet.has('field-item-code-3')).toBe(true)

    const keySet = new Set(['part_no', 'branchPlant'])
    expect(allocateUniqueStateKey('Part No', keySet)).toBe('part_no_2')
    expect(allocateUniqueStateKey('Part_No', keySet)).toBe('part_no_3')
    expect(allocateUniqueStateKey('part-no', keySet)).toBe('part_no_4')
    expect(allocateUniqueStateKey('branchPlant', keySet)).toBe('branchPlant_2')
    expect(allocateUniqueStateKey('---', keySet)).toBe('item')
    expect(allocateUniqueStateKey('!!!', keySet)).toBe('item_2')

    const colSet = new Set(['COL_COLUMN_1', 'COL_COLUMN_3', 'COL_STATUS'])
    expect(allocateUniqueColumnKey('Column 3', colSet)).toBe('COL_COLUMN_3_2')
    expect(allocateUniqueColumnKey('COL_STATUS', colSet)).toBe('COL_STATUS_2')
    expect(allocateUniqueColumnKey('---', colSet)).toBe('COL_ITEM')
    expect(allocateUniqueColumnKey('   ', colSet)).toBe('COL_ITEM_2')

    const multiCardSpec: StackSpec = {
      version: 1,
      meta: { id: 'multi-card', title: 'Multi Card' },
      initialCard: 'c1',
      initialState: { initKey: '1' },
      orchestrations: {},
      cards: [
        {
          id: 'c1',
          title: 'Card 1',
          blocks: [
            {
              kind: 'form',
              id: 'f1',
              fields: [{ id: 'fld1', label: 'A', stateKey: 'cardOneKey', kind: 'text' }],
              actions: [],
            },
          ],
        },
        {
          id: 'c2',
          title: 'Card 2',
          blocks: [
            {
              kind: 'section',
              id: 's2',
              title: 'Nested',
              blocks: [
                {
                  kind: 'form',
                  id: 'f2',
                  fields: [{ id: 'fld2', label: 'B', stateKey: 'nested_two_key', kind: 'text' }],
                  actions: [],
                },
              ],
            },
          ],
        },
      ],
    }

    const occupied = collectAllStateKeys(multiCardSpec)
    expect(occupied.has('initKey')).toBe(true)
    expect(occupied.has('cardOneKey')).toBe(true)
    expect(occupied.has('nested_two_key')).toBe(true)

    const fallbackPaste = buildPasteBlockPatch(
      multiCardSpec,
      'missing-card-id',
      multiCardSpec.cards[0]!.blocks[0]!,
    )
    expect(fallbackPaste?.nextSelection).toMatchObject({ kind: 'block', cardId: 'c1' })
    expect(
      buildPasteBlockPatch(
        { ...multiCardSpec, cards: [] },
        'c1',
        multiCardSpec.cards[0]!.blocks[0]!,
      ),
    ).toBeUndefined()
  })
})
