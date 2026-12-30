// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import {
  createStudioJdeMetadataFacade,
  parseStackSpec,
  type StackBlock,
  type StackSelection,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import { tone } from '@tamesystems/rondo-ui'

import { AddOrchestrationModal } from './AddOrchestrationModal.tsx'
import { AiCopilotDrawer } from './AiCopilotDrawer.tsx'
import { blockLabel } from './block-catalog.ts'
import { CommandPaletteModal } from './CommandPaletteModal.tsx'
import { extractCardFlowGraph, renderFlowMapView } from './FlowMapView.tsx'
import { StudioOutlineRail } from './StudioOutlineRail.tsx'
import { StudioTopBar, type StudioTopBarProps } from './StudioTopBar.tsx'
import { TemplateField } from './TemplateField.tsx'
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

const cleanups: (() => void)[] = []

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  for (const fn of cleanups.splice(0)) {
    fn()
  }
  document.body.innerHTML = ''
  localStorage.clear()
})

function mount(node: RemixNode) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  cleanups.push(() => root.dispose())
  root.render(node)
  root.flush()
  return { container, root }
}

function parsed(raw: unknown): StackSpec {
  const result = parseStackSpec(raw)
  if (!result.ok) {
    throw new Error(`Invalid test fixture: ${result.errors.join(', ')}`)
  }
  return result.spec
}

const button = (id: string, label: string, actions: unknown[]) => ({
  id,
  label,
  variant: 'secondary',
  actions,
})

/** Lot QA app: one button runs the two-step `disposeLot` transaction, others write a tag and print. */
function lotSpec(
  options: {
    readonly navigation?: 'stepper'
    readonly statusForm?: boolean
    readonly orchestrations?: boolean
  } = {},
): StackSpec {
  const updateLotStatus = {
    name: 'ORCH_UPDATE_LOT_STATUS',
    label: 'Update Lot Status (P4108)',
    mode: 'mutation',
    inputFormat: 'inputs',
    confirmMessage: 'Post the new lot status to P4108?',
    reconcileBinding: { bindingKey: 'loadExpiringLots' },
    ...(options.statusForm === true
      ? { formService: { formName: 'P4108_W4108A', formServiceAction: 'U', submitControlId: '12' } }
      : {}),
  }
  return parsed({
    version: 1,
    meta: { id: 'r2-4b-lot', title: 'Lot QA', navigation: options.navigation },
    initialCard: 'queue',
    initialState: { branch: 'M30' },
    tags: { holdLamp: { label: 'QA hold lamp', mode: 'write', dataType: 'boolean' } },
    orchestrations:
      options.orchestrations === false
        ? {}
        : {
            loadExpiringLots: {
              name: 'ORCH_GET_EXPIRING_LOTS',
              label: 'Load expiring lots',
              mode: 'query',
              inputFormat: 'inputs',
              dataService: { targetName: 'F4108', targetType: 'table', maxPageSize: 25 },
            },
            updateLotStatus,
            appendLotAuditNote: {
              name: 'ORCH_ADD_LOT_QA_NOTE',
              label: 'Append QA Audit Note (GT4108)',
              mode: 'mutation',
              inputFormat: 'inputs',
              confirmMessage: 'Attach the QA note to GT4108?',
            },
          },
    transactions:
      options.orchestrations === false
        ? undefined
        : {
            disposeLot: {
              label: 'Update Lot Status & Record QA Audit Note',
              steps: [
                {
                  id: 'updateStatus',
                  label: 'Update Lot Status',
                  kind: 'orchestration',
                  binding: 'updateLotStatus',
                  inputs: {},
                },
                {
                  id: 'again',
                  label: 'Confirm Lot Status',
                  kind: 'orchestration',
                  binding: 'updateLotStatus',
                  inputs: {},
                },
                {
                  id: 'attachNote',
                  label: 'Attach QA Audit Note',
                  kind: 'orchestration',
                  binding: 'appendLotAuditNote',
                  inputs: {},
                },
              ],
            },
          },
    cards: [
      {
        id: 'queue',
        title: 'Expiring Lots & CoA',
        blocks: [
          {
            kind: 'actions',
            id: 'act-queue',
            buttons: [
              button('open', 'Open lot', [{ type: 'navigate', cardId: 'detail' }]),
              ...(options.orchestrations === false
                ? []
                : [
                    button('dispose', 'Update lot and attach note', [
                      {
                        type: 'runTransaction',
                        transactionId: 'disposeLot',
                        onSuccess: [{ type: 'navigate', cardId: 'detail' }],
                      },
                    ]),
                  ]),
              button('lamp', 'Light hold lamp', [
                { type: 'writeTag', tag: 'holdLamp', value: true },
              ]),
              button('label', 'Print hold label', [
                {
                  type: 'printLabel',
                  label: 'QA hold label',
                  format: 'zpl',
                  zplTemplate: '^XA^XZ',
                },
              ]),
            ],
          },
        ],
      },
      {
        id: 'detail',
        title: 'Custom Lot Status & Audit Note',
        blocks: [
          {
            kind: 'actions',
            id: 'act-detail',
            buttons: [button('back', 'Back to queue', [{ type: 'navigate', cardId: 'queue' }])],
          },
        ],
      },
    ],
  })
}

const SESSION: EnterpriseOne = {
  user: { userId: 'ATLAS_BA', environment: 'JDV920', role: '*ALL' },
  client: { invoke: async () => ({}) },
}

describe('R2-4b AT1: the card flow shows every JD Edwards, PLC and label write', () => {
  const edges = (spec: StackSpec) =>
    extractCardFlowGraph(spec)[0]!.edges.map((edge) => ({
      kind: edge.kind,
      trigger: edge.triggerLabel,
      target: edge.targetLabel,
      writes: edge.writes,
    }))

  it('turns a runTransaction button into a write edge naming the objects it writes', () => {
    expect(edges(lotSpec())).toEqual([
      { kind: 'card', trigger: 'Open lot', target: 'Custom Lot Status & Audit Note' },
      {
        kind: 'mutation',
        trigger: 'Update lot and attach note',
        target: 'Update Lot Status & Record QA Audit Note',
        writes: 'F4108',
      },
      {
        kind: 'card',
        trigger: 'Update lot and attach note (on success)',
        target: 'Custom Lot Status & Audit Note',
      },
      { kind: 'plc', trigger: 'Light hold lamp', target: 'QA hold lamp' },
      { kind: 'print', trigger: 'Print hold label', target: 'QA hold label' },
    ])
  })

  it('names the program and the table once when a transaction step saves through a form', () => {
    const write = edges(lotSpec({ statusForm: true })).find((edge) => edge.kind === 'mutation')
    expect(write?.writes).toBe('P4108 · F4108')
  })

  it('names the raw ids when a transaction or tag is not declared', () => {
    const spec = lotSpec()
    const undeclared: StackSpec = { ...spec, transactions: undefined, tags: undefined }
    const found = edges(undeclared)
    expect(found[1]).toEqual({
      kind: 'mutation',
      trigger: 'Update lot and attach note',
      target: 'disposeLot',
      writes: '',
    })
    expect(found[3]).toEqual({ kind: 'plc', trigger: 'Light hold lamp', target: 'holdLamp' })
  })

  function flowMap(spec: StackSpec) {
    return mount(
      renderFlowMapView({
        spec,
        activeCardId: 'queue',
        selection: { kind: 'stack' },
        onSelectCard: () => undefined,
        onOpenCardCanvas: () => undefined,
        onSelectEdge: () => undefined,
        onAddCard: () => undefined,
        onClose: () => undefined,
      }),
    )
  }

  it('renders the write, PLC write and ZPL edges and counts them', () => {
    const { container } = flowMap(lotSpec())
    const edge = (label: string) =>
      [...container.querySelectorAll('article[aria-label="Flow card Expiring Lots & CoA"] button')]
        .map((el) => el.textContent ?? '')
        .find((text) => text.startsWith(label))
    expect(edge('Update lot and attach noteUpdate')).toBe(
      'Update lot and attach noteUpdate Lot Status & Record QA Audit NoteWriteWrites F4108',
    )
    expect(edge('Light hold lamp')).toBe('Light hold lampQA hold lampPLC write')
    expect(edge('Print hold label')).toBe('Print hold labelQA hold labelZPL')
    expect(container.textContent).toContain('Connections & JDE calls (5)')
    const writeBadge = container.querySelector<HTMLElement>('span[title="Write"]')
    expect(writeBadge?.style.color).toBe(tone.warning.fg)
    expect(writeBadge?.querySelector('svg')).not.toBeNull()
    expect(container.querySelector<HTMLElement>('span[title="PLC write"]')?.style.color).toBe(
      tone.warning.fg,
    )
  })

  it('titles the view Card flow and names the navigation plainly', () => {
    const tabs = flowMap(lotSpec())
    expect(tabs.container.querySelector('h2')?.textContent).toBe('Card flow')
    expect(tabs.container.querySelector('h2')?.nextElementSibling?.textContent).toBe(
      'Navigation: tabs',
    )
    expect(tabs.container.textContent).not.toContain('Workflow Flow Map')
    const stepper = flowMap(lotSpec({ navigation: 'stepper' }))
    expect(stepper.container.querySelector('h2')?.nextElementSibling?.textContent).toBe(
      'Navigation: stepper',
    )
  })

  it('draws nodes wide enough for whole 13px titles, spread 433px apart, with whole 12px labels', () => {
    const { container } = flowMap(lotSpec())
    const svg = container.querySelector('svg[role="img"]')!
    expect(svg.getAttribute('viewBox')).toBe('0 0 754 160')
    const rects = [...svg.querySelectorAll('rect')]
    expect(rects.map((rect) => rect.getAttribute('width'))).toEqual(['273', '273'])
    expect(Number(rects[1]?.getAttribute('x')) - Number(rects[0]?.getAttribute('x'))).toBe(433)
    const nodeText = [...svg.querySelectorAll('g > rect + text')]
    expect(nodeText.map((el) => el.textContent)).toEqual([
      '1. Expiring Lots & CoA',
      '2. Custom Lot Status & Audit Note',
    ])
    expect(nodeText.map((el) => el.getAttribute('font-size'))).toEqual(['13', '13'])
    expect(nodeText[1]?.parentElement?.querySelector('title')?.textContent).toBe(
      'Custom Lot Status & Audit Note',
    )
    const labels = [...svg.querySelectorAll('g > path + text')]
    expect(labels.map((el) => el.textContent)).toEqual([
      'Open lot',
      'Update lot and attach note (on success)',
      'Back to queue',
    ])
    expect(labels.map((el) => el.getAttribute('font-size'))).toEqual(['12', '12', '12'])
    expect(labels[1]?.parentElement?.querySelector('title')?.textContent).toBe(
      'Update lot and attach note (on success)',
    )
  })
})

describe('R2-4b AT2: the top bar tells a sample session from live AIS', () => {
  function topBarProps(overrides: Partial<StudioTopBarProps> = {}): StudioTopBarProps {
    const spec = overrides.spec ?? lotSpec()
    return {
      spec,
      cards: spec.cards,
      activeCardId: 'queue',
      outlineOpen: false,
      canUndo: false,
      canRedo: false,
      findings: [],
      preflightOpen: false,
      onToggleOutline: () => undefined,
      onSelectCard: () => undefined,
      onAddCard: () => undefined,
      onUndo: () => undefined,
      onRedo: () => undefined,
      onTogglePreflight: () => undefined,
      onJumpFinding: () => undefined,
      onClosePreflight: () => undefined,
      ...overrides,
    }
  }
  const chip = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('span[title^="E1 session"], span[title^="Live"]')

  it('names the E1 session and marks it as sample data until AIS is connected', () => {
    const sample = mount(<StudioTopBar {...topBarProps({ connection: SESSION.user })} />)
    expect(chip(sample.container)?.textContent).toBe(
      'E1 session · JDV920 · ATLAS_BA · *ALL · sample data',
    )
    expect(chip(sample.container)?.style.color).toBe(tone.neutral.fg)

    const live = mount(
      <StudioTopBar {...topBarProps({ connection: SESSION.user, aisConnected: true })} />,
    )
    expect(chip(live.container)?.textContent).toBe('Live · JDV920 · ATLAS_BA · *ALL')
    expect(chip(live.container)?.style.color).toBe(tone.info.fg)
  })

  it.each([
    [true, 'E1 session · JDV920 · ATLAS_BA · *ALL · sample data'],
    [undefined, 'E1 session · JDV920 · ATLAS_BA · *ALL · sample data'],
    [false, 'Live · JDV920 · ATLAS_BA · *ALL'],
  ])('labels the Studio session when offline is %s', (offline, label) => {
    const { container } = mount(
      <VisualStudio
        spec={lotSpec()}
        enterpriseOne={SESSION}
        offline={offline}
        directAisConnected
        onChange={() => undefined}
      />,
    )
    expect(chip(container)?.textContent).toBe(label)
  })

  it('keeps the sample-data label on a session that is not offline until AIS is connected', () => {
    const { container } = mount(
      <VisualStudio
        spec={lotSpec()}
        enterpriseOne={SESSION}
        offline={false}
        onChange={() => undefined}
      />,
    )
    expect(chip(container)?.textContent).toBe('E1 session · JDV920 · ATLAS_BA · *ALL · sample data')
    expect(chip(container)?.style.color).toBe(tone.neutral.fg)
  })

  const preflight = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('button[aria-haspopup="dialog"]')

  it('names the written object in a warning-toned preflight segment', () => {
    const { container } = mount(<StudioTopBar {...topBarProps()} />)
    const segments = [
      ...(preflight(container)?.querySelectorAll<HTMLElement>(':scope > span') ?? []),
    ]
    expect(segments.map((el) => el.textContent)).toEqual([
      'Preflight: 0 issues',
      'Draft · writes F4108',
    ])
    expect(segments[0]?.style.color).toBe(tone.neutral.fg)
    expect(segments[1]?.style.color).toBe(tone.warning.fg)
    expect(preflight(container)?.getAttribute('aria-label')).toBe(
      'Safety preflight: Preflight: 0 issues · Draft · writes F4108',
    )
  })

  it('lists the program and table once each when a write saves through a form', () => {
    const { container } = mount(
      <StudioTopBar {...topBarProps({ spec: lotSpec({ statusForm: true }) })} />,
    )
    expect(preflight(container)?.textContent).toBe(
      'Preflight: 0 issues' + 'Draft · writes P4108, F4108',
    )
  })

  it('shows no write segment for an app that only reads', () => {
    const { container } = mount(
      <StudioTopBar {...topBarProps({ spec: lotSpec({ orchestrations: false }) })} />,
    )
    expect(preflight(container)?.textContent).toBe('Preflight: 0 issues')
    expect(preflight(container)?.getAttribute('aria-label')).toBe(
      'Safety preflight: Preflight: 0 issues',
    )
  })

  it('keeps the plain summary element on the + Add menu', () => {
    const { container } = mount(<StudioTopBar {...topBarProps()} />)
    expect(container.querySelector('details > summary')?.textContent).toBe('+ Add')
  })
})

describe('R2-4b AT4: the variable picker shows whole tokens', () => {
  it('stacks the label and badge above the full token and shows the sample value bare', () => {
    const spec = lotSpec()
    const { container, root } = mount(
      <TemplateField
        id="r2-4b-tpl"
        label="Prompt"
        spec={spec}
        previewState={{ branch: 'M30' }}
        value=""
        onChange={() => undefined}
      />,
    )
    ;[...container.querySelectorAll('button')]
      .find((el) => el.textContent?.includes('Variables'))
      ?.click()
    root.flush()
    const option = [...container.querySelectorAll('[role="option"]')].find((el) =>
      el.textContent?.includes('{{branch}}'),
    )
    expect(option?.textContent).not.toContain('Sample:')
    const rows = [...(option?.children ?? [])]
    expect(rows).toHaveLength(2)
    expect(rows[0]?.querySelector('code')).toBeNull()
    expect(rows[0]?.textContent).toContain('M30')
    expect(rows[1]?.tagName).toBe('CODE')
    expect(rows[1]?.textContent).toBe('{{branch}}')
  })
})

describe('R2-4b AT5: Outline, Co-Pilot, command palette and block labels use plain words', () => {
  function rail(overrides: { readonly onOpenDriftCheck?: () => void } = {}) {
    const spec = lotSpec()
    const calls: string[] = []
    const view = mount(
      <StudioOutlineRail
        spec={spec}
        activeCard={spec.cards[0]!}
        selection={{ kind: 'card', cardId: 'queue' }}
        onSelect={() => calls.push('select')}
        onSelectCard={() => undefined}
        onAddOrchestration={() => undefined}
        onAddDataService={() => calls.push('addData')}
        onAddScript={() => undefined}
        onOpenAiPrompt={() => calls.push('prompt')}
        onOpenPatchPreview={() => calls.push('patch')}
        onOpenCopilot={() => calls.push('copilot')}
        onOpenSnapshots={() => calls.push('snapshots')}
        onOpenPublish={() => calls.push('publish')}
        onOpenDriftCheck={overrides.onOpenDriftCheck ?? (() => calls.push('drift'))}
      />,
    )
    const footer = view.container.querySelector('aside')!.lastElementChild!
    return { ...view, calls, footer }
  }

  it('labels the outline tools in plain words and keeps every tool working', () => {
    const { footer, calls } = rail()
    expect(footer.firstElementChild?.textContent).toBe('App tools')
    const buttons = [...footer.querySelectorAll('button')]
    expect(buttons.map((el) => el.textContent)).toEqual([
      'App settings & targets',
      'Publish to Rondo Player',
      'Add JDE table / view',
      'Check read-only calls',
      'Saved snapshots',
      'AI Co-Pilot',
      'Copy prompt',
      'Paste AI changes',
    ])
    expect(footer.textContent).not.toContain('Verify bindings live')
    expect(footer.textContent).not.toContain('Apply patch')
    for (const el of buttons) {
      el.click()
    }
    expect(calls).toEqual([
      'select',
      'publish',
      'addData',
      'drift',
      'snapshots',
      'copilot',
      'prompt',
      'patch',
    ])
  })

  it('gives each icon-row tool a hover/focus tooltip popover that names it', async () => {
    const { footer } = rail()
    const tools = [...footer.querySelectorAll('button')].slice(0, 6)
    const titles: string[] = []
    for (const el of tools) {
      expect(el.hasAttribute('title')).toBe(false)
      el.dispatchEvent(new Event('focusin', { bubbles: true }))
      await Promise.resolve()
      const tip = footer.querySelector('[role="tooltip"]')
      titles.push(tip?.textContent ?? '')
      el.dispatchEvent(new Event('focusout', { bubbles: true }))
      await Promise.resolve()
    }
    expect(titles).toEqual([
      'App settings & targets',
      'Publish to Rondo Player',
      'Add JDE table / view',
      'Check read-only calls',
      'Saved snapshots',
      'AI Co-Pilot',
    ])
  })

  it('uses plain words in the Co-Pilot drawer', () => {
    const spec = lotSpec()
    mount(
      <AiCopilotDrawer
        spec={spec}
        selection={{ kind: 'card', cardId: 'queue' }}
        onApplySpec={() => undefined}
        onInspectInPatchModal={() => undefined}
        onClose={() => undefined}
      />,
    )
    const text = document.body.textContent ?? ''
    expect(text).toContain('Suggest and check app changes')
    expect(text).not.toContain('Suggest and check Stack changes')
    expect(text).toContain("Copy the prompt into your AI tool, then paste the AI's reply here.")
    expect(text).not.toContain('as JSON')
    const chips = [...document.body.querySelectorAll('button')].filter((el) =>
      el.textContent?.startsWith('Add a status filter'),
    )
    expect(chips).toHaveLength(1)
    expect(chips[0]?.lastElementChild?.textContent).toBe('Copy')
    expect(document.body.querySelector('[data-copilot-scope="true"]')?.textContent).toBe(
      'Card: Expiring Lots & CoA',
    )
  })

  function palette(options: { readonly onOpenImpact?: () => void } = {}) {
    const onRunAction = vi.fn()
    const view = mount(
      <CommandPaletteModal
        spec={lotSpec()}
        onSelectTarget={() => undefined}
        onRunAction={onRunAction}
        onOpenImpact={options.onOpenImpact}
        onClose={() => undefined}
      />,
    )
    const options_ = () => [...view.container.querySelectorAll<HTMLElement>('[role="option"]')]
    return { ...view, onRunAction, options: options_ }
  }
  const IMPACT = 'See what this app touches (Orchestrations → Impact)'

  it('leads the palette with the Orchestrations impact action and runs it', () => {
    const onOpenImpact = vi.fn()
    const { options, onRunAction } = palette({ onOpenImpact })
    expect(options()[0]?.textContent?.startsWith(IMPACT)).toBe(true)
    options()[0]?.click()
    expect(onOpenImpact).toHaveBeenCalledTimes(1)
    expect(onRunAction).not.toHaveBeenCalled()
  })

  it('leaves the impact action out when the Studio cannot open Orchestrations', () => {
    const { container, options } = palette()
    expect(container.textContent).not.toContain(IMPACT)
    expect(options()[0]?.textContent?.startsWith('Add a block to this card')).toBe(true)
  })

  it('calls the flow map Show card flow', () => {
    const { container, root, options, onRunAction } = palette()
    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!
    search.value = 'card flow'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    root.flush()
    expect(options().map((el) => el.textContent)).toEqual([
      'Show card flowVisual card & drawer transitions',
      'Show what this app reads and writesOpen the card flow with every JD Edwards read and write',
    ])
    options()[0]?.click()
    expect(onRunAction).toHaveBeenCalledWith('flowMap')
    expect(container.textContent).not.toContain('Toggle workflow Flow Map')
  })

  it('opens Orchestrations on the first orchestration from the Studio palette', () => {
    const onOpenInOrchestrator = vi.fn()
    const { container, root } = mount(
      <VisualStudio
        spec={lotSpec()}
        enterpriseOne={SESSION}
        onOpenInOrchestrator={onOpenInOrchestrator}
        onChange={() => undefined}
      />,
    )
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }),
    )
    root.flush()
    const first = container.querySelector<HTMLElement>('[role="option"]')
    expect(first?.textContent?.startsWith(IMPACT)).toBe(true)
    first?.click()
    expect(onOpenInOrchestrator).toHaveBeenCalledWith('ORCH_GET_EXPIRING_LOTS')
  })

  it.each([
    [true, false],
    [false, true],
  ])(
    'offers no impact action when orchestrations are %s and the handler is %s',
    (orchestrations, handler) => {
      const { container, root } = mount(
        <VisualStudio
          spec={lotSpec({ orchestrations })}
          enterpriseOne={SESSION}
          onOpenInOrchestrator={handler ? () => undefined : undefined}
          onChange={() => undefined}
        />,
      )
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }),
      )
      root.flush()
      expect(container.querySelector('[role="option"]')).not.toBeNull()
      expect(container.textContent).not.toContain(IMPACT)
    },
  )

  it('labels two-column blocks by their ratio instead of a child count', () => {
    const split = (ratio?: 'equal' | 'wideLeft' | 'wideRight'): StackBlock => ({
      kind: 'split',
      id: 'split',
      ratio,
      left: [{ kind: 'banner', id: 'b1', tone: 'info', message: 'One' }],
      right: [],
    })
    expect(blockLabel(split('equal'), { counts: true })).toBe('Two Columns · equal')
    expect(blockLabel(split(), { counts: true })).toBe('Two Columns · equal')
    expect(blockLabel(split('wideLeft'), { counts: true })).toBe('Two Columns · wide left')
    expect(blockLabel(split('wideRight'), { counts: true })).toBe('Two Columns · wide right')
    expect(blockLabel(split('wideLeft'))).toBe('Two Columns')
    // Other kinds keep their child counts.
    expect(blockLabel({ kind: 'actions', id: 'act', buttons: [] }, { counts: true })).toBe(
      'Action Bar (0)',
    )
  })
})

/** Every visible string and accessible name under `scope` that still says "Stack". */
function stackWords(scope: ParentNode): string[] {
  const names = [...scope.querySelectorAll('*')].flatMap((el) =>
    ['aria-label', 'title', 'placeholder'].map((attr) => el.getAttribute(attr) ?? ''),
  )
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT)
  const texts: string[] = []
  while (walker.nextNode()) {
    texts.push(walker.currentNode.textContent ?? '')
  }
  return [...names, ...texts].filter((text) => /\bStacks?\b/.test(text))
}

describe('R3-3 AT4: Design panels and accessible names say app, not Stack', () => {
  const noop = () => undefined
  function studio(selection: StackSelection) {
    return mount(
      <VisualStudio
        spec={lotSpec()}
        enterpriseOne={SESSION}
        offline
        initialSelection={selection}
        stackActions={{
          canDelete: true,
          onDuplicate: noop,
          onDownloadJson: noop,
          onDelete: noop,
          onImportJson: noop,
          onOpenImportModal: noop,
          onResetSamples: noop,
        }}
        onChange={noop}
      />,
    )
  }
  /** The Inspector header: badge, breadcrumb and actions, which `StudioInspector.tsx` owns. */
  const inspector = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('aside[aria-label="Inspector"]')!
      .firstElementChild as HTMLElement
  const topBar = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('[role="group"][aria-label="Cards in this app"]')!
      .parentElement!.parentElement!

  it('badges the app settings as App and names the app in the delete action', () => {
    const { container } = studio({ kind: 'stack' })
    const panel = inspector(container)
    expect(panel.querySelector('button[aria-label="Delete app Lot QA"]')).not.toBeNull()
    expect([...panel.querySelectorAll('span')].some((el) => el.textContent === 'App')).toBe(true)
    expect(stackWords(panel)).toEqual([])
    expect(stackWords(topBar(container))).toEqual([])
    // The canvas header marks the selected app with the same word.
    expect(
      container.querySelector('button[aria-label="Select app Lot QA"] > span')?.textContent,
    ).toBe('App')
  })

  it.each<[string, StackSelection]>([
    ['card', { kind: 'card', cardId: 'queue' }],
    ['orchestration', { kind: 'orchestration', key: 'loadExpiringLots' }],
  ])('leads back to App from the %s inspector', (_kind, selection) => {
    const { container } = studio(selection)
    expect(inspector(container).querySelector('button')?.textContent).toBe('App')
    expect(stackWords(inspector(container))).toEqual([])
  })

  it('names the app in the outline rail and its settings tool', () => {
    const spec = lotSpec()
    const { container } = mount(
      <StudioOutlineRail
        spec={spec}
        activeCard={spec.cards[0]!}
        selection={{ kind: 'stack' }}
        onSelect={noop}
        onSelectCard={noop}
        onAddOrchestration={noop}
        onAddDataService={noop}
        onAddScript={noop}
        onOpenAiPrompt={noop}
        onOpenPatchPreview={noop}
        onOpenSnapshots={noop}
        onOpenPublish={noop}
      />,
    )
    expect(container.querySelector('aside')?.getAttribute('aria-label')).toBe(
      'App outline and resources',
    )
    const settings = container.querySelector<HTMLElement>('button[aria-current="true"]')
    expect(settings?.textContent).toBe('App settings & targets')
    settings?.dispatchEvent(new Event('focusin', { bubbles: true }))
    expect(stackWords(container)).toEqual([])
  })

  it('names the app in the top bar card group, search and add menu', () => {
    const spec = lotSpec()
    const { container } = mount(
      <StudioTopBar
        spec={spec}
        cards={spec.cards}
        activeCardId="queue"
        outlineOpen={false}
        canUndo={false}
        canRedo={false}
        findings={[]}
        preflightOpen={false}
        onToggleOutline={noop}
        onSelectCard={noop}
        onAddCard={noop}
        onAddJdeData={noop}
        onOpenCommandPalette={noop}
        onUndo={noop}
        onRedo={noop}
        onTogglePreflight={noop}
        onJumpFinding={noop}
        onClosePreflight={noop}
      />,
    )
    for (const name of ['Cards in this app', 'Search this app', 'Add to this app']) {
      expect(container.querySelectorAll(`[aria-label="${name}"]`), name).toHaveLength(1)
    }
    expect(stackWords(container)).toEqual([])
  })

  it('says app in the Co-Pilot scope, privacy note and API key hint', () => {
    const { root } = mount(
      <AiCopilotDrawer
        spec={lotSpec()}
        selection={{ kind: 'stack' }}
        onApplySpec={noop}
        onInspectInPatchModal={noop}
        onClose={noop}
      />,
    )
    ;[...document.body.querySelectorAll('button')]
      .find((el) => ['Configure key', 'AI Settings'].includes(el.textContent ?? ''))
      ?.click()
    root.flush()
    expect(document.body.querySelector('#copilot-api-key')).not.toBeNull()
    expect(document.body.querySelector('[data-copilot-scope="true"]')?.textContent).toBe(
      'App: Lot QA',
    )
    expect(document.body.textContent).toContain(
      "Sends your request, recent chat, and this app's title, card and selection IDs, service names and field names to your AI provider.",
    )
    expect(stackWords(document.body)).toEqual([])
  })

  it('says no variables match in this app', () => {
    const spec = lotSpec()
    const view = mount(null)
    const render = (value: string) => {
      view.root.render(
        <TemplateField
          id="r3-3-tpl"
          label="Prompt"
          spec={spec}
          previewState={{ branch: 'M30' }}
          value={value}
          onChange={render}
        />,
      )
      view.root.flush()
    }
    render('')
    const input = view.container.querySelector<HTMLInputElement>('#r3-3-tpl')!
    input.value = '{{zzzz_missing'
    input.setSelectionRange(14, 14)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    view.root.flush()
    expect(view.container.querySelector('[role="status"]')?.textContent).toBe(
      'No matching variables in this app.',
    )
  })
})

describe('R3-3 AT5: the Add JDE data dialog uses plain titles and a chevron disclosure', () => {
  function dialog(kind: 'dataService' | 'formService' | 'orchestration') {
    return mount(
      <AddOrchestrationModal
        initialSourceKind={kind}
        client={SESSION.client}
        metadataFacade={createStudioJdeMetadataFacade({ enterpriseOne: SESSION })}
        existingKeys={[]}
        onAdd={() => undefined}
        onClose={() => undefined}
      />,
    )
  }

  it.each([
    ['dataService', 'Add a JDE table or view'],
    ['formService', 'Add a JDE form'],
    ['orchestration', 'Add a JDE orchestration'],
  ] as const)('titles the %s dialog in plain words', (kind, title) => {
    dialog(kind)
    const titleId = document.body.querySelector('dialog')?.getAttribute('aria-labelledby')
    expect(document.getElementById(titleId ?? '')?.textContent).toBe(title)
  })

  it('opens Advanced from a chevron summary', () => {
    dialog('dataService')
    const summary = document.body.querySelector<HTMLElement>('dialog details > summary')
    expect(summary?.textContent).toBe('Advanced')
    expect(summary?.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(1)
  })
})
