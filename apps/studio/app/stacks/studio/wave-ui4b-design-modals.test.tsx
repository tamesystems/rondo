// @vitest-environment happy-dom
import { createRoot, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import {
  createStudioJdeMetadataFacade,
  parseStackSpec,
  type OrchestrationBinding,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import { tone } from '@tamesystems/rondo-ui'

import { AddOrchestrationModal } from './AddOrchestrationModal.tsx'
import { CommandPaletteModal } from './CommandPaletteModal.tsx'
import { DriftCheckModal } from './DriftCheckModal.tsx'
import { renderFlowMapView } from './FlowMapView.tsx'
import { SnapshotsModal } from './SnapshotsModal.tsx'
import { listSnapshots, saveSnapshot } from './snapshots.ts'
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

const CONNECTION_CHIP = 'span[title^="Live"], span[title^="E1 session"]'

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
  const render = (next: RemixNode) => {
    root.render(next)
    root.flush()
  }
  render(node)
  return { container, root, render }
}

async function flushUi(root: { flush: () => void }): Promise<void> {
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 15))
  root.flush()
}

function buttonByText(container: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find((el) => el.textContent?.trim() === text)
}

function setValue(container: ParentNode, selector: string, value: string): void {
  const el = container.querySelector<HTMLInputElement | HTMLSelectElement>(selector)
  if (!el) {
    throw new Error(`Input ${selector} not found`)
  }
  el.value = value
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
}

function liveE1(
  callAISService: NonNullable<EnterpriseOne['client']['callAISService']>,
): EnterpriseOne {
  return {
    user: { userId: 'BA_STUDIO', environment: 'JDV920', role: '*INV', locale: 'en_US' },
    client: {
      async invoke() {
        return { jde__status: 'SUCCESS' }
      },
      callAISService,
    },
  }
}

const OFFLINE_E1: EnterpriseOne = {
  user: { userId: 'BA_STUDIO', environment: 'JDV920', role: '*INV' },
  client: { invoke: async () => ({}) },
}

function parsed(raw: unknown): StackSpec {
  const result = parseStackSpec(raw)
  if (!result.ok) {
    throw new Error(`Invalid test fixture: ${result.errors.join(', ')}`)
  }
  return result.spec
}

const LOT_QUERY = {
  name: 'DATASERVICE_F4108',
  label: 'Lot lookup',
  mode: 'query',
  inputFormat: 'inputs',
  dataService: { targetName: 'F4108', targetType: 'table', maxPageSize: 10 },
}
const LOT_WRITE = {
  name: 'FORMSERVICE_P4108_W4108A',
  label: 'Update lot status',
  mode: 'mutation',
  inputFormat: 'inputs',
  confirmMessage: 'EnterpriseOne will update this lot immediately.',
  formService: { formName: 'P4108_W4108A', formServiceAction: 'U', submitControlId: '12' },
  reconcileBinding: { bindingKey: 'lotLookup' },
}
const PLAIN_WRITE = {
  name: 'ORCH_HOLD_ORDER',
  label: 'Hold order',
  mode: 'mutation',
  inputFormat: 'inputs',
  confirmMessage: 'EnterpriseOne will hold this order immediately.',
}

function makeSpec(orchestrations: Record<string, unknown>): StackSpec {
  const button = (id: string, label: string, actions: unknown[]) => ({
    id,
    label,
    variant: 'secondary',
    actions,
  })
  const call = (binding: string) => ({ type: 'callOrchestration', binding, inputs: {} })
  return parsed({
    version: 1,
    meta: { id: 'ui4b-spec', title: 'Lot desk' },
    initialCard: 'list',
    initialState: { branch: 'M30' },
    orchestrations,
    cards: [
      {
        id: 'list',
        title: 'Lots',
        blocks: [
          {
            kind: 'actions',
            id: 'act-list',
            buttons: [
              button('go', 'Open detail', [{ type: 'navigate', cardId: 'detail' }]),
              ...Object.keys(orchestrations).map((key) =>
                button(`b-${key}`, `Run ${key}`, [call(key)]),
              ),
            ],
          },
        ],
      },
      {
        id: 'detail',
        title: 'Lot detail',
        blocks: [
          {
            kind: 'actions',
            id: 'act-detail',
            buttons: [button('back', 'Back to list', [{ type: 'navigate', cardId: 'list' }])],
          },
        ],
      },
    ],
  })
}

describe('AT1: AddOrchestrationModal names the write risk before a form is added', () => {
  function openForm(facade = createStudioJdeMetadataFacade({ enterpriseOne: OFFLINE_E1 })) {
    const added: OrchestrationBinding[] = []
    const view = mount(
      <AddOrchestrationModal
        initialSourceKind="formService"
        client={OFFLINE_E1.client}
        metadataFacade={facade}
        existingKeys={[]}
        onAdd={(_, binding) => added.push(binding)}
        onClose={() => undefined}
      />,
    )
    const change = (selector: string, value: string) => {
      setValue(view.container, selector, value)
      view.root.flush()
    }
    return { ...view, added, change }
  }

  const formResults = (container: HTMLElement) => [
    ...container.querySelectorAll<HTMLButtonElement>(
      '[role="group"][aria-label="Matching forms"] button',
    ),
  ]

  it('labels each action by whether it writes', () => {
    const { container } = openForm()
    const labels = [...container.querySelectorAll('#add-fs-action option')].map(
      (option) => option.textContent,
    )
    expect(labels).toEqual([
      'Read (no changes)',
      'Create: writes to JDE',
      'Update: writes to JDE',
      'Delete: writes to JDE',
    ])
  })

  it.each(['C', 'U', 'D'])('warns and relabels Add for the %s action', (action) => {
    const { container, change, added } = openForm()
    change('#add-fs-form', 'P4113_W4113A')
    expect(container.querySelector('[role="status"][style]')).toBeNull()
    expect(buttonByText(container, 'Add form')).toBeDefined()
    expect(buttonByText(container, 'Add form (writes to JDE)')).toBeUndefined()

    change('#add-fs-action', action)
    const banner = container.querySelector<HTMLElement>('[role="status"][style]')
    expect(banner?.textContent).toBe('Writes to JD Edwards: operators confirm every submit')
    expect(banner?.style.color).toBe(tone.warning.fg)
    expect(buttonByText(container, 'Add form')).toBeUndefined()
    const okControl = container.querySelector<HTMLInputElement>('#add-fs-submit-ctrl')
    expect(okControl?.value).toBe('12')
    expect(okControl?.closest('details')?.querySelector('summary')?.textContent).toBe('Advanced')
    expect(container.querySelector('label[for="add-fs-submit-ctrl"]')?.textContent).toContain(
      'OK button control ID',
    )
    buttonByText(container, 'Add form (writes to JDE)')?.click()
    expect(added[0]?.mode).toBe('mutation')
    expect(added[0]?.formService).toEqual(
      expect.objectContaining({ formServiceAction: action, submitControlId: '12' }),
    )

    change('#add-fs-action', 'R')
    expect(container.querySelector('[role="status"][style]')).toBeNull()
    expect(container.querySelector('#add-fs-submit-ctrl')).toBeNull()
    expect(buttonByText(container, 'Add form')).toBeDefined()
  })

  it('searches forms and fills the form name from the picked result', async () => {
    const { container, root, change } = openForm()
    expect(container.querySelector('label[for="add-fs-search"]')?.textContent).toContain(
      'Search JD Edwards forms',
    )
    const hint = () => container.querySelector('#add-fs-search-hint')?.textContent
    expect(hint()).toBe('Search by program or title, then pick a form.')
    change('#add-fs-search', 'lot master')
    await flushUi(root)
    expect(hint()).toBe('Offline mode — showing built-in JD Edwards object directory.')
    const results = formResults(container)
    expect(results.map((el) => el.textContent)).toEqual(['P4108_W4108A — Lot Master Revisions'])
    results[0]?.click()
    root.flush()
    expect(container.querySelector<HTMLInputElement>('#add-fs-form')?.value).toBe('P4108_W4108A')
  })

  it('ignores a slow form search that was replaced by a newer one', async () => {
    const replies: ((rows: unknown[]) => void)[] = []
    const facade = createStudioJdeMetadataFacade({
      enterpriseOne: liveE1(
        () =>
          new Promise((resolve) => {
            replies.push((rowset) =>
              resolve({ fs_DATABROWSE_F9860: { data: { gridData: { rowset } } } }),
            )
          }),
      ),
    })
    const { container, root, change } = openForm(facade)
    change('#add-fs-search', 'P4101')
    change('#add-fs-search', 'P4113')
    replies[1]?.([{ F9860_OBNM: 'P4113', F9860_MD: 'Inventory Transfers', F9860_FUNO: 'APPL' }])
    await flushUi(root)
    replies[0]?.([{ F9860_OBNM: 'P4101', F9860_MD: 'Item Master', F9860_FUNO: 'APPL' }])
    await flushUi(root)
    const names = formResults(container).map((el) => el.textContent)
    expect(names).toEqual(['P4113 — Inventory Transfers'])
    // A live answer needs no caveat, so the plain hint stays.
    expect(container.querySelector('#add-fs-search-hint')?.textContent).toBe(
      'Search by program or title, then pick a form.',
    )
  })
})

describe('AT2: AddOrchestrationModal table picker is search-first with a column preview', () => {
  function openTable(e1: EnterpriseOne) {
    const added: OrchestrationBinding[] = []
    const view = mount(
      <AddOrchestrationModal
        initialSourceKind="dataService"
        client={e1.client}
        metadataFacade={createStudioJdeMetadataFacade({ enterpriseOne: e1 })}
        existingKeys={[]}
        onAdd={(_, binding) => added.push(binding)}
        onClose={() => undefined}
      />,
    )
    return { ...view, added }
  }
  const previewRows = (container: HTMLElement) =>
    [...container.querySelectorAll('ul[aria-label="Column preview"] li')].map(
      (li) => li.textContent,
    )

  it('keeps one table field after the search and moves preset and object type to Advanced', () => {
    const { container } = openTable(OFFLINE_E1)
    const kinds = [...container.querySelectorAll('#add-orch-source-kind option')].map(
      (option) => option.textContent,
    )
    expect(kinds).toContain('Table or business view (read-only)')
    const search = container.querySelector('[data-f9860-catalog-search]')
    const target = container.querySelector('#add-ds-target')
    expect(target?.closest('details')).toBeNull()
    expect(
      search && target && search.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    const advanced = container.querySelector('details')
    expect(advanced?.open).toBe(false)
    expect(advanced?.querySelector('#add-ds-preset')).not.toBeNull()
    expect(advanced?.querySelector('#add-ds-type')).not.toBeNull()
    expect(buttonByText(container, 'Add table')?.disabled).toBe(true)
    expect(container.querySelector<HTMLElement>('ul[aria-label="Column preview"]')?.hidden).toBe(
      true,
    )
    expect(previewRows(container)).toEqual([])
  })

  it('previews at most five columns with alias and Sample provenance when not connected', async () => {
    const { container, root, added } = openTable(OFFLINE_E1)
    buttonByText(container, 'Search catalog')?.click()
    await flushUi(root)
    const pick = [...container.querySelectorAll('button')].find((el) =>
      el.textContent?.includes('F4201'),
    )
    pick?.click()
    await flushUi(root)
    expect(container.querySelector<HTMLInputElement>('#add-ds-target')?.value).toBe('F4201')
    const rows = previewRows(container)
    expect(rows).toHaveLength(5)
    expect(rows[0]).toBe('DOCO · Order Number · Sample')
    expect(rows.every((row) => row?.endsWith(' · Sample'))).toBe(true)
    buttonByText(container, 'Add table')?.click()
    expect(added[0]?.dataService?.targetName).toBe('F4201')
  })

  it('marks columns Live when the data dictionary answered from JD Edwards', async () => {
    const e1 = liveE1(async (_service, payload) => {
      const request = payload as { readonly targetName?: string; readonly query?: unknown }
      if (request.targetName !== 'F9210') {
        return {}
      }
      const alias = /"content":"([A-Z0-9]+)"/.exec(JSON.stringify(payload))?.[1] ?? ''
      return {
        fs_DATABROWSE_F9210: {
          data: {
            gridData: {
              rowset: [
                {
                  F9210_DTAI: alias,
                  F9210_DTAT: '2',
                  F9210_DTAS: '12',
                  F9210_OWDI: `Live ${alias}`,
                },
              ],
            },
          },
        },
      }
    })
    const { container, root } = openTable(e1)
    setValue(container, '#add-ds-preset', 'F4108')
    await flushUi(root)
    const rows = previewRows(container)
    expect(rows).toHaveLength(5)
    expect(rows[0]).toBe('MCU · Live MCU · Live')
    expect(rows[1]).toBe('LOTN · Live LOTN · Live')
  })

  it('ignores a slow column lookup that was replaced by newer columns', async () => {
    const pending = new Map<string, (reply: unknown) => void>()
    const e1 = liveE1(async (_service, payload) => {
      if ((payload as { readonly targetName?: string }).targetName !== 'F9210') {
        return {}
      }
      const alias = /"content":"([A-Z0-9]+)"/.exec(JSON.stringify(payload))?.[1] ?? ''
      return await new Promise((resolve) => pending.set(alias, resolve))
    })
    const reply = (alias: string) =>
      pending.get(alias)?.({
        fs_DATABROWSE_F9210: {
          data: { gridData: { rowset: [{ F9210_DTAI: alias, F9210_OWDI: `Live ${alias}` }] } },
        },
      })
    const { container, root } = openTable(e1)
    setValue(container, '#add-ds-cols', 'F4201.DOCO')
    await flushUi(root)
    setValue(container, '#add-ds-cols', 'F4108.LOTN')
    await flushUi(root)
    reply('LOTN')
    await flushUi(root)
    expect(previewRows(container)).toEqual(['LOTN · Live LOTN · Live'])
    reply('DOCO')
    await flushUi(root)
    expect(previewRows(container)).toEqual(['LOTN · Live LOTN · Live'])
  })

  it('drops the preview when the return columns are cleared', async () => {
    const { container, root } = openTable(OFFLINE_E1)
    setValue(container, '#add-ds-preset', 'F4201')
    await flushUi(root)
    expect(previewRows(container)).toHaveLength(5)
    setValue(container, '#add-ds-cols', '')
    await flushUi(root)
    expect(previewRows(container)).toEqual([])
    expect(container.querySelector<HTMLElement>('ul[aria-label="Column preview"]')?.hidden).toBe(
      true,
    )
  })

  it('previews a repeated column once', async () => {
    const { container, root } = openTable(OFFLINE_E1)
    setValue(container, '#add-ds-cols', 'F4201.DOCO|F4201.DOCO|F4201.ZZZZ')
    await flushUi(root)
    expect(previewRows(container)).toEqual(['DOCO · Order Number · Sample', 'ZZZZ'])
    expect(container.querySelector<HTMLElement>('ul[aria-label="Column preview"]')?.hidden).toBe(
      false,
    )
  })
})

describe('AT3: StudioTopBar is honest about preflight and the connection', () => {
  function topBarProps(overrides: Partial<StudioTopBarProps> = {}): StudioTopBarProps {
    const spec = overrides.spec ?? makeSpec({ lotLookup: LOT_QUERY })
    return {
      spec,
      cards: spec.cards,
      activeCardId: 'list',
      outlineOpen: false,
      canUndo: false,
      canRedo: false,
      findings: [],
      preflightOpen: false,
      onToggleOutline: () => undefined,
      onSelectCard: () => undefined,
      onAddCard: () => undefined,
      onAddJdeData: () => undefined,
      onUndo: () => undefined,
      onRedo: () => undefined,
      onTogglePreflight: () => undefined,
      onJumpFinding: () => undefined,
      onClosePreflight: () => undefined,
      ...overrides,
    }
  }
  const preflightChip = (container: HTMLElement) =>
    container.querySelector<HTMLElement>('button[aria-haspopup="dialog"] > span')

  it('shows a neutral issue count instead of a green ready claim', () => {
    const { container, render } = mount(<StudioTopBar {...topBarProps()} />)
    expect(preflightChip(container)?.textContent).toBe('Preflight: 0 issues')
    expect(preflightChip(container)?.style.color).toBe(tone.neutral.fg)
    expect(container.textContent).not.toContain('Ready to export')
    render(<StudioTopBar {...topBarProps({ preflightOpen: true })} />)
    expect(container.querySelector('[role="dialog"] strong')?.textContent).toBe(
      'Preflight: 0 issues',
    )
    expect(container.textContent).not.toContain('Ready to export')
  })

  it('counts issues without a spec to inspect', () => {
    const props = { ...topBarProps(), spec: undefined }
    const { container } = mount(<StudioTopBar {...props} />)
    expect(preflightChip(container)?.textContent).toBe('Preflight: 0 issues')
  })

  it('adds the draft write warning when the app has a write binding', () => {
    const spec = makeSpec({ lotLookup: LOT_QUERY, lotWrite: LOT_WRITE })
    const { container } = mount(<StudioTopBar {...topBarProps({ spec })} />)
    expect(preflightChip(container)?.textContent).toBe('Preflight: 0 issues')
    expect(preflightChip(container)?.style.color).toBe(tone.neutral.fg)
    const writes = preflightChip(container)?.nextElementSibling as HTMLElement | null
    expect(writes?.textContent).toBe('Draft · writes P4108, F4108')
    expect(writes?.style.color).toBe(tone.warning.fg)
  })

  it('always shows who the Studio is connected as', () => {
    const { container, render } = mount(<StudioTopBar {...topBarProps()} />)
    const chip = () => container.querySelector(CONNECTION_CHIP)?.textContent
    const chipColor = () => container.querySelector<HTMLElement>(CONNECTION_CHIP)?.style.color
    expect(chip()).toBe('E1 session · sample data')
    expect(chipColor()).toBe(tone.neutral.fg)
    const user = liveE1(async () => ({})).user
    render(<StudioTopBar {...topBarProps({ connection: user })} />)
    expect(chip()).toBe('E1 session · JDV920 · BA_STUDIO · *INV · sample data')
    expect(chipColor()).toBe(tone.neutral.fg)
    render(<StudioTopBar {...topBarProps({ connection: user, aisConnected: true })} />)
    expect(chip()).toBe('Live · JDV920 · BA_STUDIO · *INV')
    expect(chipColor()).toBe(tone.info.fg)
    render(
      <StudioTopBar {...topBarProps({ connection: { userId: 'SOLO' }, aisConnected: true })} />,
    )
    expect(chip()).toBe('Live · SOLO')
  })

  const addMenu = (container: HTMLElement) => {
    const details = container.querySelector<HTMLDetailsElement>('details')
    const items = [
      ...(details?.querySelectorAll<HTMLButtonElement>(
        '[role="group"][aria-label="Add to this app"] button',
      ) ?? []),
    ]
    return { details, items }
  }

  it('offers both add actions from one + Add menu and closes it after a pick', () => {
    const onAddCard = vi.fn()
    const onAddJdeData = vi.fn()
    const { container } = mount(<StudioTopBar {...topBarProps({ onAddCard, onAddJdeData })} />)
    const { details, items } = addMenu(container)
    expect(details?.querySelector('summary')?.textContent).toBe('+ Add')
    expect(details?.open).toBe(false)
    expect(items.map((el) => el.textContent)).toEqual(['Card', 'JDE data'])
    details!.open = true
    items[0]?.click()
    expect(onAddCard).toHaveBeenCalledTimes(1)
    expect(details?.open).toBe(false)
    details!.open = true
    items[1]?.click()
    expect(onAddJdeData).toHaveBeenCalledTimes(1)
    expect(onAddCard).toHaveBeenCalledTimes(1)
    expect(details?.open).toBe(false)
  })

  it('keeps the + Add menu open for clicks that pick nothing', () => {
    const { container } = mount(<StudioTopBar {...topBarProps()} />)
    const { details } = addMenu(container)
    details!.open = true
    details
      ?.querySelector('[role="group"]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(details?.open).toBe(true)
  })

  it('leaves JDE data out of the menu when the Studio cannot add it', () => {
    const { container } = mount(<StudioTopBar {...topBarProps({ onAddJdeData: undefined })} />)
    expect(addMenu(container).items.map((el) => el.textContent)).toEqual(['Card'])
  })
})

describe('AT4: FlowMapView and TemplateField show what is written and sampled', () => {
  function flowMap(spec: StackSpec) {
    return mount(
      renderFlowMapView({
        spec,
        activeCardId: 'list',
        selection: { kind: 'stack' },
        onSelectCard: () => undefined,
        onOpenCardCanvas: () => undefined,
        onSelectEdge: () => undefined,
        onConnectCards: () => undefined,
        onAddCard: () => undefined,
        onClose: () => undefined,
      }),
    )
  }

  it('keeps the backward transition label inside the diagram', () => {
    const { container } = flowMap(makeSpec({}))
    const svg = container.querySelector('svg[role="img"]')
    const height = Number(svg?.getAttribute('viewBox')?.split(' ')[3])
    expect(height).toBeGreaterThanOrEqual(160)
    const back = [...(svg?.querySelectorAll('g > text') ?? [])].find(
      (el) => el.textContent === 'Back to list',
    )
    expect(back).toBeDefined()
    // 10px label: its descenders need a few pixels below the baseline.
    expect(Number(back?.getAttribute('y')) + 4).toBeLessThanOrEqual(height)
  })

  it('names the JD Edwards objects a write edge touches', () => {
    const formRead = {
      name: 'FORMSERVICE_P4101_W4101E',
      label: 'Item lookup',
      mode: 'query',
      inputFormat: 'inputs',
      formService: { formName: 'P4101_W4101E', formServiceAction: 'R' },
    }
    const spec = makeSpec({
      lotLookup: LOT_QUERY,
      lotWrite: LOT_WRITE,
      hold: PLAIN_WRITE,
      formRead,
    })
    const { container } = flowMap(spec)
    const edge = (label: string) =>
      [...container.querySelectorAll('button')].find((el) => el.textContent?.startsWith(label))
    expect(edge('Run lotWrite')?.textContent).toContain('Writes P4108 · F4108')
    expect(edge('Run lotLookup')?.textContent).not.toContain('Writes')
    expect(edge('Run formRead')?.textContent).toBe('Run formReadItem lookupRead')
    expect(edge('Run hold')?.textContent).not.toContain('Writes')
    expect(edge('Run hold')?.textContent).toContain('Write')
  })

  it('names only the program when a write has no read-back table', () => {
    const { reconcileBinding: _dropped, ...noReadBack } = LOT_WRITE
    const { container } = flowMap(makeSpec({ lotWrite: noReadBack }))
    const edge = [...container.querySelectorAll('button')].find((el) =>
      el.textContent?.startsWith('Run lotWrite'),
    )
    expect(edge?.textContent).toContain('Writes P4108')
    expect(edge?.textContent).not.toContain('Writes P4108 ·')
  })

  it('shows each picker value as a bare sample', () => {
    const spec = makeSpec({})
    const { container, root } = mount(
      <TemplateField
        id="ui4b-tpl"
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
    const options = [...container.querySelectorAll('[role="option"]')]
    const branch = options.find((el) => el.textContent?.includes('{{branch}}'))
    expect(branch?.querySelector('span[title="M30"]')?.textContent).toBe('M30')
    expect(branch?.textContent).not.toContain('Sample:')
  })
})

describe('AT5: DriftCheckModal and SnapshotsModal say exactly what they did and keep', () => {
  function drift(spec: StackSpec) {
    return mount(
      <DriftCheckModal
        spec={spec}
        enterpriseOne={liveE1(async () => ({}))}
        onApplyPatch={() => undefined}
        onClose={() => undefined}
      />,
    )
  }

  const skippedBadges = (container: HTMLElement) => [
    ...container.querySelectorAll<HTMLElement>('span[title="Skipped — writes JDE"]'),
  ]
  const skippedWrites = (container: HTMLElement) =>
    skippedBadges(container).map((el) => el.parentElement?.textContent ?? '')

  it('names the environment, the user and every write it did not run', async () => {
    const spec = makeSpec({ lotLookup: LOT_QUERY, lotWrite: LOT_WRITE, hold: PLAIN_WRITE })
    const { container, root } = drift(spec)
    await flushUi(root)
    expect(container.querySelector('h2')?.textContent).toBe('Check read-only calls against JDV920')
    expect(container.textContent).toContain('against JDV920 as BA_STUDIO')
    expect(skippedWrites(container)).toEqual([
      'Update lot statusSkipped — writes JDE',
      'Hold orderSkipped — writes JDE',
    ])
    for (const badge of skippedBadges(container)) {
      expect(badge.getAttribute('style')).toContain(tone.neutral.bg)
    }
    expect(container.textContent).not.toContain('Not run:')
    expect(container.textContent).toContain('renamed columns or changed replies before promotion')
    expect(container.textContent).not.toMatch(/bindings?|broken contracts/i)
    expect(container.textContent).not.toContain('Verify JD Edwards Bindings Live')
    expect(buttonByText(container, 'Re-run live check')).toBeDefined()
  })

  it('hides Re-run when the app has no read-only call to check', async () => {
    const { container, root } = drift(makeSpec({ hold: PLAIN_WRITE }))
    await flushUi(root)
    expect(skippedWrites(container)).toEqual(['Hold orderSkipped — writes JDE'])
    expect(container.textContent).toContain('No read-only calls to check')
    expect(container.textContent).not.toMatch(/bindings?/i)
    expect([...container.querySelectorAll('button')].map((el) => el.textContent)).not.toContain(
      'Re-run live check',
    )
    expect(buttonByText(container, 'Done')).toBeDefined()
  })

  it('lists no skipped writes for a read-only app', async () => {
    const { container, root } = drift(makeSpec({ lotLookup: LOT_QUERY }))
    await flushUi(root)
    expect(skippedWrites(container)).toEqual([])
    expect(container.textContent).toContain(
      'Every read-only call matched its live JD Edwards reply (1 checked)',
    )
    expect(container.textContent).not.toContain('writes JDE')
    expect(container.textContent).not.toMatch(/bindings?/i)
    expect(buttonByText(container, 'Re-run live check')).toBeDefined()
  })

  it('names JD Edwards when the session reports no environment', async () => {
    const { container, root } = mount(
      <DriftCheckModal
        spec={makeSpec({ lotLookup: LOT_QUERY })}
        enterpriseOne={{ user: { userId: 'NOENV' }, client: OFFLINE_E1.client }}
        onApplyPatch={() => undefined}
        onClose={() => undefined}
      />,
    )
    await flushUi(root)
    expect(container.querySelector('h2')?.textContent).toBe(
      'Check read-only calls against JD Edwards',
    )
    expect(container.textContent).toContain('against JD Edwards as NOENV')
  })

  function snapshots(spec: StackSpec) {
    return mount(
      <SnapshotsModal spec={spec} onRestore={() => undefined} onClose={() => undefined} />,
    )
  }

  it('says where snapshots are kept, offers a timestamp name and needs a name before saving', () => {
    const spec = makeSpec({})
    const { container, root } = snapshots(spec)
    expect(container.querySelector('h2')?.textContent).toBe('Saved snapshots')
    expect(container.textContent).toContain('Kept in this browser only (max 25); not stored in JDE')
    expect(container.textContent).toContain('No saved snapshots for this app yet.')
    expect(container.textContent).not.toContain('this Stack')
    const save = () => buttonByText(container, 'Save snapshot')
    const name = () => container.querySelector<HTMLInputElement>('#snapshot-name-input')?.value
    const stampName = /^Snapshot [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2}\s[AP]M$/
    expect(name()).toMatch(stampName)
    expect(save()?.disabled).toBe(false)
    setValue(container, '#snapshot-name-input', '   ')
    root.flush()
    expect(save()?.disabled).toBe(true)
    setValue(container, '#snapshot-name-input', 'Before bulk approval')
    root.flush()
    expect(save()?.disabled).toBe(false)
    save()?.click()
    root.flush()
    expect(listSnapshots(spec.meta.id).map((snap) => snap.name)).toEqual(['Before bulk approval'])
    expect(name()).toMatch(stampName)
    expect(save()?.disabled).toBe(false)
    save()?.click()
    root.flush()
    const names = listSnapshots(spec.meta.id).map((snap) => snap.name)
    expect(names).toHaveLength(2)
    expect(names).toContain('Before bulk approval')
    expect(names.filter((entry) => stampName.test(entry))).toHaveLength(1)
  })

  it('asks before deleting a snapshot', () => {
    const spec = makeSpec({})
    saveSnapshot(spec, 'Keep me')
    saveSnapshot(spec, 'Other')
    const { container, root } = snapshots(spec)
    const trash = () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Delete snapshot Keep me"]')
    trash()?.click()
    root.flush()
    expect(listSnapshots(spec.meta.id)).toHaveLength(2)
    const prompts = [...container.querySelectorAll('[role="alert"]')]
    expect(prompts).toHaveLength(1)
    expect(prompts[0]?.textContent).toBe('Delete this snapshot?Delete snapshotKeep snapshot')
    expect(prompts[0]?.closest('li')?.textContent).toContain('Keep me')
    buttonByText(container, 'Keep snapshot')?.click()
    root.flush()
    expect(listSnapshots(spec.meta.id)).toHaveLength(2)
    expect(container.textContent).not.toContain('Delete this snapshot?')
    trash()?.click()
    root.flush()
    buttonByText(container, 'Delete snapshot')?.click()
    root.flush()
    expect(listSnapshots(spec.meta.id).map((snap) => snap.name)).toEqual(['Other'])
    expect(container.textContent).not.toContain('Keep me')
    expect(container.textContent).not.toContain('Delete this snapshot?')
  })
})

describe('AT6: CommandPaletteModal and VisualStudio polish', () => {
  function palette(onRunAction = vi.fn()) {
    const view = mount(
      <CommandPaletteModal
        spec={makeSpec({ lotLookup: LOT_QUERY })}
        onSelectTarget={() => undefined}
        onRunAction={onRunAction}
        onClose={() => undefined}
      />,
    )
    return { ...view, onRunAction }
  }

  it.each([
    ['MacIntel', 'Search and commands (⌘K)'],
    ['Win32', 'Search and commands (Ctrl+K)'],
  ])('shows the %s shortcut in the title', (platform, title) => {
    vi.stubGlobal('navigator', { platform, userAgent: platform })
    const { container } = palette()
    expect(container.querySelector('h2')?.textContent).toBe(title)
  })

  it('drops the Action pill but keeps the kind pill on jump targets', () => {
    const { container } = palette()
    const options = [...container.querySelectorAll('[role="option"]')]
    const action = options.find((el) => el.textContent?.includes('Add a new card'))
    const card = options.find((el) => el.textContent?.includes('Lot detail'))
    expect(action?.textContent).toBe('Add a new cardAppend another screen or detail drawer')
    expect(card?.textContent?.endsWith('Card')).toBe(true)
  })

  it('runs the reads and writes command', () => {
    const { container, root, onRunAction } = palette()
    setValue(container, 'input[type="search"]', 'reads and writes')
    root.flush()
    const options = [...container.querySelectorAll<HTMLElement>('[role="option"]')]
    expect(options).toHaveLength(1)
    expect(options[0]?.textContent).toContain('Show what this app reads and writes')
    options[0]?.click()
    expect(onRunAction).toHaveBeenCalledWith('impact')
  })

  function studio(
    options: {
      readonly width?: number
      readonly viewport?: 'cafeone' | 'e1'
      readonly offline?: boolean
    } = {},
  ) {
    if (options.width !== undefined) {
      vi.stubGlobal('innerWidth', options.width)
    }
    const spec = makeSpec({ lotLookup: LOT_QUERY, lotWrite: LOT_WRITE })
    const view = mount(null)
    const render = (next: StackSpec) =>
      view.render(
        <VisualStudio
          spec={next}
          enterpriseOne={OFFLINE_E1}
          offline={options.offline}
          directAisConnected
          initialViewport={options.viewport}
          onChange={(updated) => render(updated)}
        />,
      )
    render(spec)
    return view
  }
  const inspectorPressed = (container: HTMLElement) =>
    container.querySelector('[data-studio-inspector-toggle]')?.getAttribute('aria-pressed')

  it('labels the draft as saved in this browser', () => {
    const { container } = studio()
    expect(container.querySelector('[data-studio-draft-status]')?.textContent).toBe(
      'Draft · saved in this browser',
    )
    expect(container.querySelector(CONNECTION_CHIP)?.textContent).toBe(
      'E1 session · JDV920 · BA_STUDIO · *INV · sample data',
    )
  })

  it.each([
    [false, 'Live · JDV920 · BA_STUDIO · *INV'],
    [true, 'E1 session · JDV920 · BA_STUDIO · *INV · sample data'],
  ])('names the connection when offline is %s', (offline, label) => {
    const { container } = studio({ offline })
    expect(container.querySelector(CONNECTION_CHIP)?.textContent).toBe(label)
  })

  it.each([
    [1000, 'false'],
    [1001, 'true'],
  ])('starts with the inspector closed only at or below 1000px (%spx)', (width, pressed) => {
    const { container } = studio({ width })
    expect(inspectorPressed(container)).toBe(pressed)
  })

  it('opens the flow map from the reads and writes command', () => {
    const { container, root } = studio()
    expect(container.querySelector('[aria-label="Workflow flow map"]')).toBeNull()
    for (let run = 0; run < 2; run += 1) {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }),
      )
      root.flush()
      setValue(container, 'input[type="search"]', 'reads and writes')
      root.flush()
      container.querySelector<HTMLElement>('[role="option"]')?.click()
      root.flush()
      // Running it twice must leave the map open: it shows, it does not toggle.
      expect(container.querySelector('[aria-label="Workflow flow map"]')).not.toBeNull()
    }
    expect(container.textContent).toContain('Writes P4108 · F4108')
  })

  const frameReadout = (container: HTMLElement, text: string) =>
    [...container.querySelectorAll<HTMLElement>('[data-studio-scenario-bar] span')].find(
      (el) => el.textContent === text,
    )

  function stubFrameWidth(width: number) {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 0, width, 400),
    )
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
  }

  it('fits a narrow CaféOne frame in one click', async () => {
    stubFrameWidth(600)
    const { container, root } = studio({ viewport: 'cafeone' })
    await Promise.resolve()
    root.flush()
    expect(container.textContent).toContain('CaféOne is narrower than 640px (600px).')
    expect(container.textContent).not.toContain('600 / 640px')
    expect(inspectorPressed(container)).toBe('true')
    buttonByText(container, 'Fit')?.click()
    root.flush()
    expect(inspectorPressed(container)).toBe('false')
    expect(
      container
        .querySelector('[aria-label="Toggle structure outline"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('false')
    // Focus mode is already on, so there is nothing more Fit could hide.
    expect(buttonByText(container, 'Fit')).toBeUndefined()
  })

  it('marks an off-target frame size with a warning icon and label', async () => {
    stubFrameWidth(800)
    const { container, root } = studio({ viewport: 'e1' })
    await Promise.resolve()
    root.flush()
    const readout = frameReadout(container, '800 / 1000px')
    expect(readout?.querySelector('svg')).not.toBeNull()
    expect(readout?.getAttribute('title')).toBe('Frame is not at the 1000px E1 target')
  })

  it('keeps the on-target readout plain', async () => {
    stubFrameWidth(1000)
    const { container, root } = studio({ viewport: 'e1' })
    await Promise.resolve()
    root.flush()
    const readout = frameReadout(container, '1000px E1')
    expect(readout).toBeDefined()
    expect(readout?.querySelector('svg')).toBeNull()
    expect(readout?.getAttribute('title')).toBeNull()
  })
})
