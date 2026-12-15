// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { createFakeOrchestrationClient } from '@tamesystems/rondo-host/testing'
import {
  lintStackSpec,
  STACK_BLOCK_KINDS,
  type StackBlock,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import type { EnterpriseOne } from '@tamesystems/rondo-host'

import {
  BLOCK_CATALOG,
  BLOCK_PICKER_OPTIONS,
  blockCatalogLabel,
  type BlockPickerOption,
  type BlockStarterReference,
} from './block-catalog.ts'
import { BlockMiniPreview } from './BlockMiniPreview.tsx'
import { collectCommandPaletteItems } from './CommandPaletteModal.tsx'
import { extractCardFlowGraph } from './FlowMapView.tsx'
import { createStarterBlock, humanizeFindingLocation } from './studio-helpers.ts'
import { StudioInspector } from './StudioInspector.tsx'
import { StudioOutlineRail } from './StudioOutlineRail.tsx'
import { VisualStudio } from './VisualStudio.tsx'

// happy-dom can't parse `@layer` rules Remix inserts for `css()`; styles aren't under test here.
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

function testEnterpriseOne(): EnterpriseOne {
  const { client } = createFakeOrchestrationClient(() => ({}))
  return { client, user: { userId: 'CATALOG_TEST', environment: 'JDV920' } }
}

function editorSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'catalog-test', title: 'Catalog Test' },
    initialCard: 'main',
    initialState: {},
    orchestrations: {},
    cards: [
      {
        id: 'main',
        title: 'Main',
        blocks: [{ kind: 'banner', id: 'existing-banner', tone: 'info', message: 'Hello' }],
      },
    ],
  }
}

function clickTextButton(container: HTMLElement, text: string): void {
  const button = [...container.querySelectorAll('button')].find((candidate) =>
    candidate.textContent?.includes(text),
  )
  if (!button) {
    throw new Error(`Button containing "${text}" not found`)
  }
  button.click()
}

function blankLabelBlock(kind: StackBlock['kind']): StackBlock {
  const starter = structuredClone(
    createStarterBlock(kind, [], { binding: 'loadAttachments', policyId: 'voucherApproval' }),
  )
  const record = starter as unknown as Record<string, unknown>
  if ('title' in record) {
    record.title = ''
  }
  if (kind === 'rawResponse') {
    record.label = ''
  }
  record['id'] = `blk-${kind}`
  return starter
}

function specWithBlocks(blocks: readonly StackBlock[]): StackSpec {
  return {
    version: 1,
    meta: { id: 'catalog-parity', title: 'Catalog Parity' },
    initialCard: 'main',
    initialState: {},
    orchestrations: {},
    cards: [{ id: 'main', title: 'Main', blocks: [...blocks] }],
  }
}

function renderInIsolation(node: RemixNode): {
  readonly container: HTMLDivElement
  readonly root: ReturnType<typeof createRoot>
} {
  const container = document.createElement('div')
  document.body.append(container)
  const localRoot = createRoot(container)
  localRoot.render(node)
  localRoot.flush()
  return { container, root: localRoot }
}

function minimalStackSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'minimal-stack', title: 'Minimal Stack' },
    initialCard: 'main',
    initialState: {},
    orchestrations: {},
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

function declaredStackSpec(): StackSpec {
  return {
    version: 1,
    meta: { id: 'declared-stack', title: 'Declared Stack' },
    initialCard: 'main',
    initialState: {},
    orchestrations: {
      loadNotes: {
        name: 'ORCH_GET_NOTES',
        label: 'Load notes',
        mode: 'query',
        inputFormat: 'inputs',
      },
      loadAttachments: {
        name: 'ORCH_GET_ATTACHMENTS',
        label: 'Load attachments',
        mode: 'query',
        inputFormat: 'inputs',
      },
      decideApproval: {
        name: 'ORCH_DECIDE_APPROVAL',
        label: 'Decide approval',
        mode: 'mutation',
        inputFormat: 'inputs',
      },
    },
    approvals: {
      standardApproval: {
        label: 'Standard approval',
        amountExpr: { $state: 'amount' },
        tiers: [{ id: 'tier-manager', label: 'Manager', role: 'AP_MGR' }],
        approveBinding: 'decideApproval',
        approveInputs: {},
      },
      executiveApproval: {
        label: 'Executive approval',
        amountExpr: { $state: 'amount' },
        tiers: [{ id: 'tier-director', label: 'Director', role: 'VP_FIN' }],
        approveBinding: 'decideApproval',
        approveInputs: {},
      },
    },
    cards: [{ id: 'main', title: 'Main', blocks: [] }],
  }
}

interface PickerHarness {
  readonly root: ReturnType<typeof createRoot>
  readonly onChange: ReturnType<typeof vi.fn<(spec: StackSpec) => void>>
  readonly picker: HTMLElement
  readonly dispose: () => void
}

function openPicker(spec: StackSpec): PickerHarness {
  const onChange = vi.fn<(spec: StackSpec) => void>()
  const localHost = document.createElement('div')
  document.body.append(localHost)
  const localRoot = createRoot(localHost)
  localRoot.render(
    <VisualStudio spec={spec} enterpriseOne={testEnterpriseOne()} onChange={onChange} />,
  )
  localRoot.flush()
  clickTextButton(localHost, '+ Add block')
  localRoot.flush()
  const picker = localHost.querySelector<HTMLElement>('[role="dialog"]') ?? localHost
  return {
    root: localRoot,
    onChange,
    picker,
    dispose: () => {
      localRoot.dispose()
      localHost.remove()
    },
  }
}

function findPickerButton(
  picker: HTMLElement,
  option: BlockPickerOption,
): HTMLButtonElement | undefined {
  return [...picker.querySelectorAll('button')].find((candidate) =>
    candidate.textContent?.includes(option.label),
  )
}

function isPickerOptionDisabled(button: HTMLButtonElement): boolean {
  return button.disabled || button.getAttribute('aria-disabled') === 'true'
}

interface MinimalPickResult {
  readonly kind: StackBlock['kind']
  readonly failure?: string | undefined
  readonly disabled: boolean
}

function checkMinimalPickerInsertion(option: BlockPickerOption): MinimalPickResult {
  const harness = openPicker(minimalStackSpec())
  const result = checkMinimalOption(harness, option)
  harness.dispose()
  return result
}

function checkMinimalOption(harness: PickerHarness, option: BlockPickerOption): MinimalPickResult {
  const optionElement = harness.picker.querySelector(`[data-block-picker-option="${option.kind}"]`)
  const button = findPickerButton(harness.picker, option)
  if (button === undefined) {
    return {
      kind: option.kind,
      failure: `${option.kind}: not visible in the picker`,
      disabled: false,
    }
  }
  if (!isPickerOptionDisabled(button)) {
    button.click()
    harness.root.flush()
    return {
      kind: option.kind,
      failure: checkInsertedSpec(option.kind, harness.onChange),
      disabled: false,
    }
  }
  const reason = (optionElement ?? button).querySelector('[data-block-picker-reason]')
  let failure: string | undefined
  if ((reason?.textContent ?? '').trim() === '') {
    failure = `${option.kind}: disabled without a reason`
  }
  button.click()
  harness.root.flush()
  if (harness.onChange.mock.calls.length > 0) {
    failure = `${option.kind}: inserted even though disabled`
  }
  return { kind: option.kind, failure, disabled: true }
}

function chooseReferences(
  optionElement: Element,
  references: readonly BlockStarterReference[],
  root: ReturnType<typeof createRoot>,
): { readonly chosen: Readonly<Record<string, string>> } | { readonly failure: string } {
  const chosen: Record<string, string> = {}
  const selects = [...optionElement.querySelectorAll('select')]
  for (const [index, reference] of references.entries()) {
    const select = selects[index] as HTMLSelectElement | undefined
    if (select === undefined) {
      return { failure: `missing selector for ${reference.field}` }
    }
    const options = [...select.options]
    const first = options[0]
    const nonFirst = options.at(-1)
    if (
      options.length < 2 ||
      first === undefined ||
      nonFirst === undefined ||
      nonFirst.value === first.value
    ) {
      return { failure: `needs two distinct choices for ${reference.field}` }
    }
    select.value = nonFirst.value
    select.dispatchEvent(new Event('change', { bubbles: true }))
    chosen[reference.field] = nonFirst.value
  }
  root.flush()
  return { chosen }
}

function checkDeclaredPickerInsertion(option: BlockPickerOption): string | undefined {
  const harness = openPicker(declaredStackSpec())
  const failure = checkDeclaredOption(harness, option)
  harness.dispose()
  return failure
}

function checkDeclaredOption(
  harness: PickerHarness,
  option: BlockPickerOption,
): string | undefined {
  const optionElement = harness.picker.querySelector(`[data-block-picker-option="${option.kind}"]`)
  const button = findPickerButton(harness.picker, option)
  if (button === undefined) {
    return `${option.kind}: not visible in the picker`
  }
  if (isPickerOptionDisabled(button)) {
    return `${option.kind}: disabled despite declared references`
  }
  if (optionElement === null) {
    return `${option.kind}: missing picker option element`
  }
  const selection = chooseReferences(
    optionElement,
    BLOCK_CATALOG[option.kind].starterReferences ?? [],
    harness.root,
  )
  if ('failure' in selection) {
    return `${option.kind}: ${selection.failure}`
  }
  button.click()
  harness.root.flush()
  return checkInsertedSpec(option.kind, harness.onChange, selection.chosen)
}

function checkInsertedSpec(
  kind: StackBlock['kind'],
  onChange: ReturnType<typeof vi.fn<(spec: StackSpec) => void>>,
  expectedReferences: Readonly<Record<string, string>> = {},
): string | undefined {
  if (onChange.mock.calls.length !== 1) {
    return `${kind}: not inserted through applyStackPatch`
  }
  const nextSpec = onChange.mock.calls[0]![0]
  const inserted = nextSpec.cards[0]!.blocks.find((block) => block.kind === kind)
  if (inserted === undefined) {
    return `${kind}: missing from the next spec`
  }
  const record = inserted as unknown as Record<string, unknown>
  for (const [field, expected] of Object.entries(expectedReferences)) {
    if (record[field] !== expected) {
      return `${kind}: ${field} was ${String(record[field])}, expected ${expected}`
    }
  }
  const errors = lintStackSpec(nextSpec)
    .filter((finding) => finding.severity === 'error')
    .map((finding) => `${finding.code} (${finding.location})`)
  if (errors.length > 0) {
    return `${kind}: starter lint errors ${errors.join(', ')}`
  }
  return undefined
}

let host: HTMLDivElement | undefined
let root: ReturnType<typeof createRoot> | undefined

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
})

afterEach(() => {
  root?.dispose()
  host?.remove()
  host = undefined
  root = undefined
  document.body.innerHTML = ''
})

describe('R11.7 Studio block catalog', () => {
  it('offers every block kind in the picker or gives its hidden reason', () => {
    root = createRoot(host!)
    root.render(
      <VisualStudio spec={editorSpec()} enterpriseOne={testEnterpriseOne()} onChange={() => {}} />,
    )
    root.flush()
    clickTextButton(host!, '+ Add block')
    root.flush()

    const picker = host!.querySelector('[role="dialog"]') ?? host!
    const offeredKinds = new Set(BLOCK_PICKER_OPTIONS.map((option) => option.kind))
    for (const kind of STACK_BLOCK_KINDS) {
      const entry = BLOCK_CATALOG[kind]
      if (entry.picker === true) {
        expect(entry.hiddenReason).toBeUndefined()
        expect(offeredKinds.has(kind)).toBe(true)
        const option = BLOCK_PICKER_OPTIONS.find((candidate) => candidate.kind === kind)
        expect(option?.label).toBe(entry.label)
        const visible = [...picker.querySelectorAll('button')].some((button) =>
          button.textContent?.includes(entry.label),
        )
        expect(visible).toBe(true)
      } else {
        expect(entry.hiddenReason.trim().length).toBeGreaterThan(0)
        expect(offeredKinds.has(kind)).toBe(false)
      }
    }
    const tabKinds: readonly StackBlock['kind'][] = ['tabs']
    expect(tabKinds.every((kind) => offeredKinds.has(kind))).toBe(true)
  })

  it('has one catalog label and icon per kind used by outline, inspector, palette, flow map, and location labels', () => {
    const blocks = STACK_BLOCK_KINDS.map(blankLabelBlock)
    const spec = specWithBlocks(blocks)
    const card = spec.cards[0]!

    const outline = renderInIsolation(
      <StudioOutlineRail
        spec={spec}
        activeCard={card}
        selection={{ kind: 'card', cardId: 'main' }}
        onSelect={() => {}}
        onSelectCard={() => {}}
        onAddOrchestration={() => {}}
        onAddScript={() => {}}
        onOpenAiPrompt={() => {}}
        onOpenPatchPreview={() => {}}
        onOpenSnapshots={() => {}}
        onOpenPublish={() => {}}
      />,
    )
    const paletteItems = collectCommandPaletteItems(spec)
    const flow = extractCardFlowGraph(spec)[0]!

    for (const block of blocks) {
      const entry = BLOCK_CATALOG[block.kind]
      expect(outline.container.textContent).toContain(entry.label)

      const paletteItem = paletteItems.find((item) => item.id === `block:main:${block.id}`)
      expect(paletteItem).toBeDefined()
      expect(paletteItem?.label).toContain(entry.label)
      expect(paletteItem?.detail).toContain(entry.label)
      expect(paletteItem?.icon).toBe(entry.icon)

      if (block.kind !== 'section') {
        expect(flow.blockSummary).toContain(blockCatalogLabel(block.kind, 'short'))
      }

      expect(humanizeFindingLocation(spec, `cards.main.${block.id}`)).toContain(entry.label)
    }
    outline.root.dispose()
    outline.container.remove()

    for (const block of blocks) {
      const entry = BLOCK_CATALOG[block.kind]
      const singleSpec = specWithBlocks([block])
      const inspector = renderInIsolation(
        <StudioInspector
          spec={singleSpec}
          activeCardId="main"
          selection={{ kind: 'block', cardId: 'main', blockId: block.id }}
          onPatch={() => {}}
          onSelect={() => {}}
        />,
      )
      expect(inspector.container.textContent).toContain(entry.label)
      inspector.root.dispose()
      inspector.container.remove()

      const cardInspector = renderInIsolation(
        <StudioInspector
          spec={singleSpec}
          activeCardId="main"
          selection={{ kind: 'card', cardId: 'main' }}
          onPatch={() => {}}
          onSelect={() => {}}
        />,
      )
      expect(cardInspector.container.textContent).toContain(entry.label)
      cardInspector.root.dispose()
      cardInspector.container.remove()
    }
  })

  it('renders the catalog mini-preview choice for every kind, with Tabs sharing the split preview', () => {
    for (const kind of STACK_BLOCK_KINDS) {
      const rendered = renderInIsolation(<BlockMiniPreview kind={kind} />)
      const stage = rendered.container.querySelector(`[data-mini-stage="${kind}"]`)
      expect(stage).not.toBeNull()
      expect(stage?.innerHTML.length ?? 0).toBeGreaterThan(0)
      rendered.root.dispose()
      rendered.container.remove()
    }
    const split = renderInIsolation(<BlockMiniPreview kind="split" />)
    const tabs = renderInIsolation(<BlockMiniPreview kind="tabs" />)
    expect(BLOCK_CATALOG.tabs.preview).toBe(BLOCK_CATALOG.split.preview)
    expect(tabs.container.querySelector('[data-mini-stage]')?.innerHTML).toBe(
      split.container.querySelector('[data-mini-stage]')?.innerHTML,
    )
    split.root.dispose()
    split.container.remove()
    tabs.root.dispose()
    tabs.container.remove()
  })

  it('shows catalog labels for split pane child summaries in advanced editors', () => {
    const blocks = STACK_BLOCK_KINDS.map(blankLabelBlock)
    const splitBlock: StackBlock = {
      kind: 'split',
      id: 'blk-split-host',
      ratio: 'equal',
      left: blocks,
      right: [],
    }
    const spec = specWithBlocks([splitBlock])
    const inspector = renderInIsolation(
      <StudioInspector
        spec={spec}
        activeCardId="main"
        selection={{ kind: 'block', cardId: 'main', blockId: splitBlock.id }}
        onPatch={() => {}}
        onSelect={() => {}}
      />,
    )
    for (const block of blocks) {
      expect(inspector.container.textContent).toContain(BLOCK_CATALOG[block.kind].label)
    }
    inspector.root.dispose()
    inspector.container.remove()
  })

  it('inserts every offered block kind through the real picker with zero lint errors, or shows why it is unavailable', () => {
    const results = BLOCK_PICKER_OPTIONS.map(checkMinimalPickerInsertion)
    const failures = results
      .map((result) => result.failure)
      .filter((failure): failure is string => failure !== undefined)
    expect(failures).toEqual([])
    const disabledKinds = results
      .filter((result) => result.disabled)
      .map((result) => result.kind)
      .toSorted((a, b) => a.localeCompare(b))
    const referenceKinds = BLOCK_PICKER_OPTIONS.filter(
      (option) => (BLOCK_CATALOG[option.kind].starterReferences ?? []).length > 0,
    )
      .map((option) => option.kind)
      .toSorted((a, b) => a.localeCompare(b))
    expect(referenceKinds.length).toBeGreaterThan(0)
    expect(disabledKinds).toEqual(referenceKinds)
  })

  it('inserts every offered block kind through the real picker using author-chosen references with zero lint errors', () => {
    expect(
      lintStackSpec(declaredStackSpec()).filter((finding) => finding.severity === 'error'),
    ).toEqual([])
    const failures = BLOCK_PICKER_OPTIONS.map(checkDeclaredPickerInsertion).filter(
      (failure): failure is string => failure !== undefined,
    )
    expect(failures).toEqual([])
  })

  it('inserts Tabs through the real Add a block picker UI', () => {
    const onChange = vi.fn<(spec: StackSpec) => void>()
    root = createRoot(host!)
    root.render(
      <VisualStudio spec={editorSpec()} enterpriseOne={testEnterpriseOne()} onChange={onChange} />,
    )
    root.flush()

    clickTextButton(host!, '+ Add block')
    root.flush()

    const picker = host!.querySelector('[role="dialog"]') ?? host!
    const tabsButton = [...picker.querySelectorAll('button')].find((candidate) =>
      candidate.textContent?.includes('Tabs'),
    )
    expect(tabsButton).toBeDefined()
    tabsButton!.click()
    root.flush()

    expect(onChange).toHaveBeenCalled()
    const nextSpec = onChange.mock.calls[onChange.mock.calls.length - 1]![0]
    const blocks = nextSpec.cards[0]!.blocks
    const inserted = blocks.find((block) => block.kind === 'tabs')
    expect(inserted).toBeDefined()
    if (inserted?.kind === 'tabs') {
      expect(inserted.tabs.length).toBeGreaterThan(0)
    }
  })
})
