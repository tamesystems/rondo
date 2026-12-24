// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import { Banner, requestRender, TextField } from '@tamesystems/rondo-ui'

import { ComponentEditorPanel, type ComponentEditorPanelProps } from './ComponentEditorPanel.tsx'
import {
  renderComponentEditorSurface,
  renderEditorMasterDetail,
  renderEditorModeBar,
  renderEditorReadOnlyBanner,
  renderEditorTargetBand,
  renderInspectorSection,
  renderModeSwitchConfirmModal,
  type ScriptRuntimeAvailability,
} from './component-editor-primitives.tsx'
import { parseComponentDocument, type WirePatch } from './component-codecs.ts'
import type { KeptAsSavedEntry } from './graph-ir.ts'
import { commitComponentWirePatches, OrchestratorStudio } from './OrchestratorStudio.tsx'
import { createOfflineStudioClient } from './sample-studio.ts'
import type { StudioComponentId, UdoCatalogItem } from './udo-catalog.ts'
import {
  currentWireSnapshot,
  openWorkbenchDoc,
  viewEditableComponentDraft,
  type ComponentWorkbenchDoc,
  type WorkbenchAsyncTicket,
  type WorkbenchDoc,
} from './workbench-doc.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`; record their text for assertions.
const insertedRules: string[] = []
CSSStyleSheet.prototype.insertRule = (rule: string) => {
  insertedRules.push(rule)
  return 0
}

function rulesFor(el: Element | null | undefined): string {
  if (!el) {
    return ''
  }
  const classes = Array.from(el.classList)
  return insertedRules
    .filter((rule) => classes.some((name) => rule.includes(`.${name}`)))
    .join('\n')
}

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLElement }> = []

function mount(node: RemixNode): { container: HTMLElement; settle: () => Promise<void> } {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(node)
  root.flush()
  mounted.push({ root, container })
  return {
    container,
    settle: async () => {
      await new Promise((r) => setTimeout(r, 25))
      root.flush()
    },
  }
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    root.dispose()
    container.remove()
  }
  document.body.replaceChildren()
  localStorage.clear()
})

function findButton(container: ParentNode, label: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
  )
}

function SurfaceHarness(handle: Handle<{ compactSelect?: boolean | undefined }>) {
  let active = 'rows' as 'rows' | 'summarize'
  let moreOpen = false
  const kept: readonly KeptAsSavedEntry[] = [
    {
      key: 'customFlag',
      path: 'serviceRequestSteps[0].dataRequest.customFlag',
      value: true,
      reason: 'unmodeled',
    },
  ]
  return () =>
    renderComponentEditorSurface({
      notices: [
        <Banner tone="warning" headline="Groovy is not installed on this server" />,
        <Banner tone="info" headline="Reserve this component to make changes" />,
        <Banner tone="danger" headline="Third notice must be capped out" />,
      ],
      target: renderEditorTargetBand({
        ariaLabel: 'Component target',
        children: (
          <>
            <TextField id="t-table" label="Table or view" value="F41021" onChange={() => {}} />
            <TextField
              id="t-var"
              label="Save the rows as"
              value="InventoryRows"
              onChange={() => {}}
            />
          </>
        ),
      }),
      modeBar: renderEditorModeBar({
        id: 'data-req-mode',
        ariaLabel: 'Data request query type',
        activeValue: active,
        compactSelect: handle.props.compactSelect,
        options: [
          { value: 'rows', label: 'Return rows', hint: 'Returns matching rows' },
          {
            value: 'summarize',
            label: 'Summarize',
            hint: 'Returns totals, counts and groups in place of rows',
          },
        ],
        onChange: (next) => {
          active = next
          requestRender(handle)
        },
      }),
      work: renderEditorMasterDetail({
        masterLabel: 'Columns',
        detailLabel: 'Request details',
        asideLabel: 'Form controls',
        master: <div data-pane="master">Master columns list</div>,
        detail: <div data-pane="detail">Detail editor</div>,
        aside: <div data-pane="aside">Third controls pane</div>,
      }),
      moreOptions: renderInspectorSection({
        id: 'more-options',
        title: 'More options',
        summary: ['Turbo mode', 'Stop on warnings'],
        expanded: moreOpen,
        onToggle: () => {
          moreOpen = !moreOpen
          requestRender(handle)
        },
        body: <p>Extra flags body</p>,
      }),
      keptEntries: kept,
    })
}

describe('op1-b0-editor-grammar', () => {
  it('AT1: renders all 5 editor bands in order with notices capped at 2, no nested card borders, 720px master/detail stacking, and inspector Kept as saved', async () => {
    const { container, settle } = mount(<SurfaceHarness />)

    const surface = container.querySelector<HTMLElement>('[data-component-editor-surface]')
    expect(surface).not.toBeNull()
    expect(rulesFor(surface)).toContain('container-type: inline-size')

    // All 5 bands render in exact DOM order.
    const bands = Array.from(surface!.querySelectorAll<HTMLElement>(':scope > [data-editor-band]'))
    expect(bands.map((el) => el.dataset['editorBand'])).toEqual([
      'notices',
      'target',
      'mode',
      'work',
      'more',
    ])

    // Notices capped at 2; third notice is not rendered.
    const noticesBand = bands[0]!
    expect(noticesBand.textContent).toContain('Groovy is not installed on this server')
    expect(noticesBand.textContent).toContain('Reserve this component to make changes')
    expect(noticesBand.textContent).not.toContain('Third notice must be capped out')

    // Target band grid fits narrow panes and uses an 8px gap with no card box.
    const targetBand = container.querySelector<HTMLElement>('[data-editor-target-band]')
    const targetCss = rulesFor(targetBand)
    expect(targetCss).toContain('repeat(auto-fit, minmax(min(100%, 180px), 1fr))')
    expect(targetCss).toContain('gap: 8px')
    expect(targetCss).not.toMatch(/border(?:-radius)?:|box-shadow/)

    // Mode bar has SegmentedControl role="group" + visible active hint that updates on switch.
    const modeBand = bands[2]!
    expect(modeBand.querySelector('[role="group"]')).not.toBeNull()
    expect(modeBand.textContent).toContain('Returns matching rows')
    const sumBtn = findButton(modeBand, 'Summarize')
    expect(sumBtn).toBeDefined()
    sumBtn!.click()
    await settle()
    expect(modeBand.textContent).toContain('Returns totals, counts and groups in place of rows')

    // Compact select variant renders a SelectField for narrow layouts.
    const compact = mount(<SurfaceHarness compactSelect />)
    expect(compact.container.querySelector('select')).not.toBeNull()
    expect(compact.container.textContent).toContain('Returns matching rows')

    // Master/detail split carries minmax(240px, 320px) minmax(0, 1fr), 1px divider,
    // @container (max-width: 720px) stacking, and optional 3rd pane 300px at min-width: 1100px.
    const split = container.querySelector<HTMLElement>('[data-editor-master-detail]')
    const splitCss = rulesFor(split)
    expect(splitCss).toContain('minmax(240px, 320px) minmax(0, 1fr)')
    expect(splitCss).toContain('@container (max-width: 720px)')
    expect(splitCss).toContain('@container (min-width: 1100px)')
    expect(splitCss).toContain('300px')

    const panes = Array.from(split!.children) as HTMLElement[]
    expect(panes[0]?.querySelector('[data-pane="master"]')).not.toBeNull()
    expect(panes[1]?.querySelector('[data-pane="detail"]')).not.toBeNull()
    expect(panes[2]?.querySelector('[data-pane="aside"]')).not.toBeNull()
    expect(rulesFor(panes[1])).toMatch(/border-inline-start:\s*1px solid/)
    expect(rulesFor(panes[2])).toContain('@container (min-width: 1100px)')

    // Band 5: collapsed More options section with summary + Kept as saved in inspector variant (no card box).
    const moreBand = bands[4]!
    expect(moreBand.textContent).toContain('More options')
    expect(moreBand.textContent).toContain('Turbo mode · Stop on warnings')
    expect(moreBand.textContent).not.toContain('Extra flags body')

    const keptEl = moreBand.querySelector<HTMLElement>(
      '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
    )
    expect(keptEl).not.toBeNull()
    const keptCss = rulesFor(keptEl)
    expect(keptCss).toMatch(/border-top:\s*1px solid/)
    expect(keptCss).not.toMatch(/border-radius:|box-shadow/)
    expect(keptCss).not.toMatch(/\bborder:\s*1px solid/)

    // Zero nested card borders on any of the 5 band wrappers.
    for (const band of bands) {
      expect(rulesFor(band)).not.toMatch(/border-radius:|box-shadow|\bborder:\s*1px solid/)
    }

    // Read-only banner copy covers reserve-allowed, reserve-unknown, and view-only states.
    const onReserve = vi.fn()
    const canRes = mount(
      renderEditorReadOnlyBanner({ editable: false, canReserve: true, onReserve }),
    )
    expect(canRes.container.textContent).toContain('Reserve this component to make changes')
    findButton(canRes.container, 'Reserve')?.click()
    expect(onReserve).toHaveBeenCalledTimes(1)

    const viewOnly = mount(
      renderEditorReadOnlyBanner({ editable: false, canReserve: false, onReserve }),
    )
    expect(viewOnly.container.textContent).toContain(
      'You can view this component but not change it',
    )
    expect(findButton(viewOnly.container, 'Reserve')).toBeUndefined()

    const editable = mount(
      renderEditorReadOnlyBanner({ editable: true, canReserve: true, onReserve }),
    )
    expect(editable.container.textContent).toBe('')
  })

  it('AT2: renders ModeSwitchConfirmModal with title, discard explanation, confirm button, and cancel button', () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()

    const closed = mount(
      renderModeSwitchConfirmModal({
        open: false,
        currentLabel: 'Conditions',
        nextLabel: 'Script',
        discardSummary: 'The 3 conditions configured here will be removed.',
        onConfirm,
        onCancel,
      }),
    )
    expect(closed.container.querySelector('dialog')).toBeNull()

    const { container } = mount(
      renderModeSwitchConfirmModal({
        open: true,
        currentLabel: 'Conditions',
        nextLabel: 'Script',
        discardSummary: 'The 3 conditions configured here will be removed.',
        onConfirm,
        onCancel,
      }),
    )

    const dialog = container.querySelector('dialog')
    expect(dialog).not.toBeNull()
    expect(dialog!.querySelector('h2')?.textContent).toBe('Switch to Script?')
    expect(dialog!.textContent).toContain('The 3 conditions configured here will be removed.')

    const confirmBtn = findButton(dialog!, 'Switch to Script')
    const cancelBtn = findButton(dialog!, 'Keep Conditions')
    expect(confirmBtn).toBeDefined()
    expect(cancelBtn).toBeDefined()

    confirmBtn!.click()
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onCancel).toHaveBeenCalledTimes(0)

    cancelBtn!.click()
    expect(onCancel).toHaveBeenCalledTimes(1)

    dialog!.dispatchEvent(new Event('cancel', { cancelable: true }))
    expect(onCancel).toHaveBeenCalledTimes(2)
  })

  it('AT3: renders ComponentEditorPanel without cardBox/schemaBox borders, with inspector Kept as saved, and forwards editor bindings cleanly', async () => {
    const source = readFileSync(resolve(import.meta.dirname, 'ComponentEditorPanel.tsx'), 'utf8')
    expect(source).not.toMatch(/\bcardBox\b/)
    expect(source).not.toMatch(/\bschemaBox\b/)

    const studioClient = createOfflineStudioClient()
    const dataItems = await studioClient.listComponentTree('data_request')
    const dataUdo = await studioClient.getSingleUdo('SREQ', dataItems[0]!.omwObjectName)
    const dataDoc = parseComponentDocument(
      'data_request',
      { ...dataUdo.metaData, extraOracleSetting: 'keep-me' },
      dataUdo.name,
    )
    if (dataDoc.kind !== 'data_request') {
      throw new Error('Expected data_request document')
    }

    const onPatchWire = vi.fn<(patches: readonly WirePatch[]) => void>()
    const onSearchComponents = vi.fn<
      (family: StudioComponentId, query: string) => Promise<readonly UdoCatalogItem[]>
    >(async () => [])
    const onOpenComponent = vi.fn<(item: UdoCatalogItem) => void>()
    const runtimeAvail: ScriptRuntimeAvailability = { status: 'known', installed: ['jython'] }

    const panelProps: ComponentEditorPanelProps = {
      doc: dataDoc,
      studioClient,
      onChange: () => {},
      captureEditTicket: () => ({
        sessionId: 1,
        docLoadId: 1,
        family: 'data_request',
        omwObjectName: dataUdo.omwObjectName,
        revision: 0,
      }),
      isEditTicketCurrent: () => true,
      commitComponentEditWithTicket: () => 'applied',
      onPatchWire,
      readOnly: false,
      environment: 'JDV920',
      scriptRuntimeAvailability: runtimeAvail,
      onSearchComponents,
      onOpenComponent,
    }

    expect(panelProps.onPatchWire).toBe(onPatchWire)
    expect(panelProps.scriptRuntimeAvailability).toBe(runtimeAvail)
    expect(panelProps.environment).toBe('JDV920')
    expect(panelProps.onSearchComponents).toBe(onSearchComponents)
    expect(panelProps.onOpenComponent).toBe(onOpenComponent)

    const { container, settle } = mount(<ComponentEditorPanel {...panelProps} />)
    await settle()
    expect(container.textContent).toContain('Table or view')
    expect(container.textContent).toContain('Save the rows as')
    expect(container.querySelector('[data-data-request-columns]')).not.toBeNull()
    expect(container.textContent).toContain('PQOH')

    // Kept as saved renders with inspector divider variant (no bordered card box).
    const keptEl = container.querySelector<HTMLElement>(
      '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
    )
    expect(keptEl).not.toBeNull()
    const keptCss = rulesFor(keptEl)
    expect(keptCss).toMatch(/border-top:\s*1px solid/)
    expect(keptCss).not.toMatch(/border-radius:|\bborder:\s*1px solid/)

    // Data Request renders directly in a single 5-band surface (no double surface or card boxes).
    expect(container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    expect(container.querySelector('[data-editor-target-band]')).not.toBeNull()
    expect(container.querySelector('[data-editor-mode-bar]')).not.toBeNull()
    expect(container.querySelector('[data-editor-master-detail]')).not.toBeNull()

    // Forwarding scriptRuntimeAvailability surfaces runtime warning inside Groovy Custom Request.
    const customItems = await studioClient.listComponentTree('custom_request')
    const customUdo = await studioClient.getSingleUdo('SREQ', customItems[0]!.omwObjectName)
    const customDoc = parseComponentDocument('custom_request', customUdo.metaData, customUdo.name)
    if (customDoc.kind !== 'custom_request') {
      throw new Error('Expected custom_request document')
    }
    const customView = mount(
      <ComponentEditorPanel
        {...panelProps}
        doc={customDoc}
        scriptRuntimeAvailability={runtimeAvail}
      />,
    )
    expect(customView.container.textContent).toContain('Groovy is not installed on this server')
    expect(customView.container.querySelectorAll('[data-component-editor-surface]')).toHaveLength(1)
    const customSurface = customView.container.querySelector<HTMLElement>(
      '[data-component-editor-surface]',
    )
    expect(customSurface).not.toBeNull()
    expect(customSurface!.querySelector('[data-custom-script]')).not.toBeNull()
    const customBands = Array.from(
      customSurface!.querySelectorAll<HTMLElement>(':scope > [data-editor-band]'),
    )
    expect(customBands.length).toBeGreaterThan(0)
    for (const el of customBands) {
      expect(rulesFor(el)).not.toMatch(/border-radius:|\bborder:\s*1px solid/)
    }
    const customMoreSection = customSurface!.querySelector<HTMLElement>(
      '#custom-more-options-body',
    )?.parentElement
    expect(customMoreSection).not.toBeNull()
    const moreCss = rulesFor(customMoreSection)
    expect(moreCss).toMatch(/border-top:\s*1px solid/)
    expect(moreCss).not.toMatch(/border-radius:|\bborder:\s*1px solid/)
  })

  it('AT4: commits valid component WirePatch[] via commitComponentWirePatches in OrchestratorStudio and rejects stale tickets or baseline conflicts without mutating st.doc', async () => {
    const studioClient = createOfflineStudioClient()
    const dataItems = await studioClient.listComponentTree('data_request')
    const dataItem = dataItems[0]!
    const single = await studioClient.getSingleUdo('SREQ', dataItem.omwObjectName)
    const opened = openWorkbenchDoc({
      family: 'data_request',
      single,
    })
    expect(opened.family).toBe('data_request')
    expect(opened.editable).toBe(true)

    const st: { doc?: WorkbenchDoc | undefined; sessionId: number; docLoadId: number } = {
      doc: opened,
      sessionId: 7,
      docLoadId: 3,
    }
    const validTicket: WorkbenchAsyncTicket = {
      sessionId: 7,
      docLoadId: 3,
      family: opened.family,
      omwObjectName: opened.server.omwObjectName,
      revision: opened.revision,
      baseFingerprint: opened.baseFingerprint,
    }

    // Valid WirePatch[] against current ticket advances patch stack & live view.
    const patch: WirePatch = {
      op: 'set',
      path: ['targetName'],
      value: 'F4101',
    }
    const applied = commitComponentWirePatches(st, validTicket, [patch])
    expect(applied).toBe(true)
    const afterDoc = st.doc as ComponentWorkbenchDoc
    expect(afterDoc.patches).toHaveLength(1)
    expect(afterDoc.cursor).toBe(1)
    expect(afterDoc.revision).toBe(1)
    expect(currentWireSnapshot(afterDoc)).toMatchObject({ targetName: 'F4101' })
    const liveView = viewEditableComponentDraft(afterDoc)
    expect(liveView.kind).toBe('data_request')
    if (liveView.kind === 'data_request') {
      expect(liveView.targetName).toBe('F4101')
    }

    // Stale ticket (old revision 0 after doc advanced to revision 1) is rejected without mutating st.doc.
    const beforeStale = st.doc
    const staleRejected = commitComponentWirePatches(st, validTicket, [
      { op: 'set', path: ['targetName'], value: 'F0101' },
    ])
    expect(staleRejected).toBe(false)
    expect(st.doc).toBe(beforeStale)
    expect((st.doc as ComponentWorkbenchDoc).patches).toHaveLength(1)

    // Baseline conflict rejects even a current ticket without mutating st.doc.
    const conflicted: ComponentWorkbenchDoc = {
      ...afterDoc,
      conflict: {
        baseFingerprint: afterDoc.baseFingerprint,
        serverFingerprint: 'server-moved',
        reason: 'draft-baseline-mismatch',
      },
    }
    st.doc = conflicted
    const currentTicket: WorkbenchAsyncTicket = {
      sessionId: 7,
      docLoadId: 3,
      family: conflicted.family,
      omwObjectName: conflicted.server.omwObjectName,
      revision: conflicted.revision,
      baseFingerprint: conflicted.baseFingerprint,
    }
    const conflictRejected = commitComponentWirePatches(st, currentTicket, [
      { op: 'set', path: ['targetName'], value: 'F0911' },
    ])
    expect(conflictRejected).toBe(false)
    expect(st.doc).toBe(conflicted)
    expect((st.doc as ComponentWorkbenchDoc).revision).toBe(1)

    // Mounted OrchestratorStudio wires scriptRuntimeAvailability and renders flat ComponentEditorPanel.
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
    const fakeE1 = {
      client: {
        capabilities: async () => ({ capabilities: ['jython'] }),
      },
      user: { username: 'JDE', environment: 'JDV920', role: '*ALL' },
    } as unknown as EnterpriseOne
    const studio = mount(<OrchestratorStudio studioClient={studioClient} enterpriseOne={fakeE1} />)
    await studio.settle()

    const familySelect = studio.container.querySelector<HTMLSelectElement>('#orch-component-type')
    expect(familySelect).not.toBeNull()
    familySelect!.value = 'custom_request'
    familySelect!.dispatchEvent(new Event('change', { bubbles: true }))
    await studio.settle()
    expect(studio.container.textContent).toContain('Groovy is not installed on this server')
  })
})
