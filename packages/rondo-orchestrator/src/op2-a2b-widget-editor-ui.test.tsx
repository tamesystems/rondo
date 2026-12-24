// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender, type SelectOption } from '@tamesystems/rondo-ui'

import { applyWirePatches, type WirePatch } from './graph-ir.ts'
import type { StudioComponentId, UdoCatalogItem } from './udo-catalog.ts'
import type {
  JetCapabilityCheck,
  JetCapabilityInput,
  WidgetLivePreviewPayload,
} from './widget-editor-model.ts'
import { WidgetEditor, type WidgetEditorProps } from './widget-editor.tsx'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`; swallow them cleanly for tests.
CSSStyleSheet.prototype.insertRule = () => 0

function nativeWidgetSnapshot(): Record<string, unknown> {
  return {
    widgetType: 'badge',
    orchestrationName: 'ORCH_CountOpenOrders',
    refreshIntervalSeconds: 60,
    title: 'Open sales orders',
    subtitle: 'Branch plant M30',
    inputMappings: [
      { name: 'BranchPlant', value: 'M30', defaultValue: 'M10', vendorHint: 'keep-me' },
      null,
      { input: 'OrderType', mappedValue: 'SO' },
    ],
    outputFields: [
      {
        field: 'openCount',
        label: 'Open orders',
        format: 'number',
        visible: true,
        customColor: '#0057b8',
      },
      'opaque-entry',
      { fieldName: 'totalAmount', displayLabel: 'Total value', format: 'currency', visible: false },
    ],
    productCode: '42',
    layoutMetadata: { columns: 2, pinned: true },
  }
}

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLElement }> = []

function mount(node: RemixNode): {
  container: HTMLElement
  settle: (ms?: number) => Promise<void>
} {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  root.render(node)
  root.flush()
  mounted.push({ root, container })
  return {
    container,
    settle: async (ms = 20) => {
      await new Promise((r) => setTimeout(r, ms))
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
})

function findButton(container: ParentNode, label: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
  )
}

function findControlByLabel<T extends HTMLElement>(
  container: ParentNode,
  labelText: string,
): T | undefined {
  const label = Array.from(container.querySelectorAll<HTMLLabelElement>('label')).find(
    (el) => el.textContent?.trim() === labelText,
  )
  const id = label?.getAttribute('for')
  if (id) {
    return (container.querySelector<T>(`#${CSS.escape(id)}`) ?? undefined) as T | undefined
  }
  return (label?.querySelector<T>('input, select, textarea, button') ?? undefined) as T | undefined
}

function setInputValue(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

interface WidgetHarnessProps {
  readonly initial: Record<string, unknown>
  readonly readOnly?: boolean | undefined
  readonly canReserve?: boolean | undefined
  readonly onReserve?: (() => void) | undefined
  readonly environment?: string | undefined
  readonly jetCapability?: JetCapabilityInput | JetCapabilityCheck | undefined
  readonly offline?: boolean | undefined
  readonly livePayload?: WidgetLivePreviewPayload | undefined
  readonly dataSourceOptions?: readonly SelectOption[] | undefined
  readonly onSearchComponents?:
    | ((family: StudioComponentId, query: string) => Promise<readonly UdoCatalogItem[]>)
    | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], nextSnapshot: Record<string, unknown>) => void)
    | undefined
}

function WidgetHarness(handle: Handle<WidgetHarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: WidgetEditorProps = {
      rawSnapshot: snapshot,
      readOnly: p.readOnly,
      canReserve: p.canReserve,
      onReserve: p.onReserve,
      environment: p.environment,
      jetCapability: p.jetCapability,
      offline: p.offline,
      livePayload: p.livePayload,
      dataSourceOptions: p.dataSourceOptions,
      onSearchComponents: p.onSearchComponents,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onPatches?.(patches, snapshot)
        requestRender(handle)
      },
    }
    return <WidgetEditor {...props} />
  }
}

describe('op2-a2b-widget-editor-ui', () => {
  it('AT1: edits Title, Subtitle, Data source, Refresh interval, Input mappings, and Output fields with minimal native WirePatches, zero shadow writes, and extra keys read-only in KeptAsSavedSection', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <WidgetHarness
        initial={nativeWidgetSnapshot()}
        jetCapability={{ capabilityStatus: 'known', capabilities: ['orchestrator', 'jet'] }}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // 5-band surface structure
    expect(container.querySelector('[data-component-editor-surface]')).not.toBeNull()
    const targetBand = container.querySelector<HTMLElement>('[data-editor-band="target"]')
    const modeBand = container.querySelector<HTMLElement>('[data-editor-band="mode"]')
    const workBand = container.querySelector<HTMLElement>('[data-editor-band="work"]')
    const moreBand = container.querySelector<HTMLElement>('[data-editor-band="more"]')
    expect(targetBand).not.toBeNull()
    expect(modeBand).not.toBeNull()
    expect(workBand).not.toBeNull()
    expect(moreBand).not.toBeNull()

    // Edit Title & Subtitle
    const titleInput = findControlByLabel<HTMLInputElement>(workBand!, 'Title')
    expect(titleInput).toBeDefined()
    expect(titleInput!.value).toBe('Open sales orders')
    setInputValue(titleInput!, 'Backlog orders')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['title'], value: 'Backlog orders' },
    ])

    const subtitleInput = findControlByLabel<HTMLInputElement>(workBand!, 'Subtitle')
    expect(subtitleInput).toBeDefined()
    setInputValue(subtitleInput!, 'All plants')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['subtitle'], value: 'All plants' },
    ])

    // Edit Data source (patches native orchestrationName without shadow dataSourceName)
    const dsInput = findControlByLabel<HTMLInputElement>(targetBand!, 'Data source')
    expect(dsInput).toBeDefined()
    expect(dsInput!.value).toBe('ORCH_CountOpenOrders')
    setInputValue(dsInput!, 'ORCH_OrderMetrics')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['orchestrationName'], value: 'ORCH_OrderMetrics' },
    ])

    // Edit Refresh interval (rejects negative, accepts valid seconds)
    const refreshInput = findControlByLabel<HTMLInputElement>(targetBand!, 'Refresh interval')
    expect(refreshInput).toBeDefined()
    expect(refreshInput!.value).toBe('60')
    const countBeforeNeg = emitted.length
    setInputValue(refreshInput!, '-10')
    await settle()
    expect(emitted).toHaveLength(countBeforeNeg)

    setInputValue(refreshInput!, '120')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['refreshIntervalSeconds'], value: 120 },
    ])

    // Edit Input mappings (preserving native key spelling and opaque null slot)
    const inPane = workBand!.querySelector<HTMLElement>('[aria-label="Input mappings"]')
    expect(inPane).not.toBeNull()
    const inToggles = Array.from(
      inPane!.querySelectorAll<HTMLButtonElement>('[data-inspector-row] > button'),
    )
    expect(inToggles).toHaveLength(2)

    inToggles[0]!.click()
    await settle()
    const inVal0 = findControlByLabel<HTMLInputElement>(inPane!, 'Value')
    expect(inVal0?.value).toBe('M30')
    setInputValue(inVal0!, 'M31')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['inputMappings', 0, 'value'], value: 'M31' },
    ])

    // Row 1 uses variant keys (input / mappedValue) at rawIndex 2
    const inToggles2 = Array.from(
      inPane!.querySelectorAll<HTMLButtonElement>('[data-inspector-row] > button'),
    )
    inToggles2[1]!.click()
    await settle()
    const inVal1 = findControlByLabel<HTMLInputElement>(inPane!, 'Value')
    expect(inVal1?.value).toBe('SO')
    setInputValue(inVal1!, 'S4')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['inputMappings', 2, 'mappedValue'], value: 'S4' },
    ])

    // Add an input mapping
    findButton(inPane!, 'Add input mapping')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'insert', path: ['inputMappings'], index: 3, value: { name: '', value: '' } },
    ])

    // Edit Output fields (preserving native key spelling and opaque string slot)
    const outPane = workBand!.querySelector<HTMLElement>('[aria-label="Output fields"]')
    expect(outPane).not.toBeNull()
    const outToggles = Array.from(
      outPane!.querySelectorAll<HTMLButtonElement>('[data-inspector-row] > button'),
    )
    expect(outToggles).toHaveLength(2)

    outToggles[0]!.click()
    await settle()
    const outLabel0 = findControlByLabel<HTMLInputElement>(outPane!, 'Label')
    expect(outLabel0?.value).toBe('Open orders')
    setInputValue(outLabel0!, 'Active orders')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['outputFields', 0, 'label'], value: 'Active orders' },
    ])

    const visSwitch = findControlByLabel<HTMLButtonElement>(outPane!, 'Visible in widget')
    expect(visSwitch?.getAttribute('role')).toBe('switch')
    expect(visSwitch?.getAttribute('aria-checked')).toBe('true')
    visSwitch!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['outputFields', 0, 'visible'], value: false },
    ])

    findButton(outPane!, 'Add output field')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'insert',
        path: ['outputFields'],
        index: 3,
        value: { field: '', label: '', visible: true },
      },
    ])

    // Zero shadow writes and unknown keys preserved verbatim
    const finalDoc = emitted.at(-1)!.next
    expect(finalDoc['productCode']).toBe('42')
    expect(finalDoc['layoutMetadata']).toEqual({ columns: 2, pinned: true })
    expect(Object.hasOwn(finalDoc, 'dataSourceName')).toBe(false)
    expect(Object.hasOwn(finalDoc, 'dataSourceType')).toBe(false)
    expect(finalDoc['inputMappings']).toContain(null)
    expect(finalDoc['outputFields']).toContain('opaque-entry')

    // Extra unknown keys appear read-only in KeptAsSavedSection; edited fields do not
    const kept = container.querySelector<HTMLElement>(
      '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
    )
    expect(kept).not.toBeNull()
    kept!.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click()
    await settle()
    expect(kept!.textContent).toContain('Product code')
    expect(kept!.textContent).toContain('42')
    expect(kept!.textContent).toContain('Layout metadata')
    expect(kept!.textContent).not.toContain('Title')
    expect(kept!.textContent).not.toContain('Input mappings')
    expect(kept!.textContent).not.toContain('Output fields')

    // Watchlist dataSourceType + dataSourceName edits native paths without shadow orchestrationName
    const wlEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container: wlC, settle: wlS } = mount(
      <WidgetHarness
        initial={{
          widgetType: 'badge',
          dataSourceType: 'watchlist',
          dataSourceName: 'WL_PastDue',
        }}
        jetCapability={{ capabilityStatus: 'known', capabilities: ['orchestrator'] }}
        onPatches={(patches, next) => wlEmitted.push({ patches, next })}
      />,
    )
    const wlDs = findControlByLabel<HTMLInputElement>(wlC, 'Data source')!
    expect(wlDs.value).toBe('WL_PastDue')
    setInputValue(wlDs, 'WL_Overdue')
    await wlS()
    expect(wlEmitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['dataSourceName'], value: 'WL_Overdue' },
    ])
    expect(Object.hasOwn(wlEmitted.at(-1)!.next, 'orchestrationName')).toBe(false)
    expect(
      wlC.querySelector('[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]'),
    ).toBeNull()

    // Nested dataSource preserves extra nested key in KeptAsSavedSection and patches in place
    const nestedEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> =
      []
    const { container: nestedC, settle: nestedS } = mount(
      <WidgetHarness
        initial={{
          widgetType: 'chart',
          dataSource: { type: 'watchlist', name: 'WL_Backlog', vendorFlag: 'keep-nested' },
        }}
        jetCapability={{ capabilityStatus: 'known', capabilities: ['orchestrator'] }}
        onPatches={(patches, next) => nestedEmitted.push({ patches, next })}
      />,
    )
    setInputValue(findControlByLabel<HTMLInputElement>(nestedC, 'Data source')!, 'WL_Urgent')
    await nestedS()
    expect(nestedEmitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['dataSource', 'name'], value: 'WL_Urgent' },
    ])
    const nestedKept = nestedC.querySelector<HTMLElement>(
      '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
    )!
    expect(nestedKept).not.toBeNull()
    nestedKept.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click()
    await nestedS()
    expect(nestedKept.textContent).toContain('keep-nested')
  })

  it('AT2: does NOT advertise JET widget type when jetCapability is unavailable, loading, omitted, or missing a JET token, and clearly reports capability status in Band 1', () => {
    const cases: ReadonlyArray<{
      readonly label: string
      readonly cap: JetCapabilityInput | undefined
      readonly expectedNotice: RegExp
    }> = [
      {
        label: 'unavailable',
        cap: { capabilityStatus: 'unavailable' },
        expectedNotice: /JET widgets are unavailable/i,
      },
      {
        label: 'loading',
        cap: { capabilityStatus: 'loading' },
        expectedNotice: /Checking EnterpriseOne server capabilities…/i,
      },
      {
        label: 'known without JET token',
        cap: { capabilityStatus: 'known', capabilities: ['orchestrator', 'groovy'] },
        expectedNotice: /does not advertise JET widget support/i,
      },
      {
        label: 'omitted (fail-closed)',
        cap: undefined,
        expectedNotice: /JET widgets are unavailable/i,
      },
    ]

    for (const c of cases) {
      const { container } = mount(
        <WidgetHarness
          initial={{ widgetType: 'badge', orchestrationName: 'ORCH_Orders' }}
          jetCapability={c.cap}
        />,
      )

      const typeSelect = findControlByLabel<HTMLSelectElement>(container, 'Widget type')
      expect(typeSelect, c.label).toBeDefined()
      const optionValues = Array.from(typeSelect!.options).map((o) => o.value)
      const optionLabels = Array.from(typeSelect!.options).map((o) => o.textContent?.trim() ?? '')
      expect(optionValues, c.label).not.toContain('jet')
      expect(
        optionLabels.some((l) => /\bjet\b/i.test(l)),
        c.label,
      ).toBe(false)

      const notices = container.querySelector<HTMLElement>('[data-editor-band="notices"]')
      expect(notices, c.label).not.toBeNull()
      expect(notices!.textContent ?? '', c.label).toMatch(c.expectedNotice)
    }
  })

  it('AT3: advertises JET widget type when jetCapability confirms a JET token and emits set widgetType jet on selection', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <WidgetHarness
        initial={{ widgetType: 'badge', orchestrationName: 'ORCH_Orders' }}
        jetCapability={{ capabilityStatus: 'known', capabilities: ['orchestrator', 'jet'] }}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // No JET warning or unavailable notice in Band 1 when confirmed and editable
    expect(container.querySelector('[data-editor-band="notices"]')).toBeNull()

    const typeSelect = findControlByLabel<HTMLSelectElement>(container, 'Widget type')
    expect(typeSelect).toBeDefined()
    const jetOpt = Array.from(typeSelect!.options).find((o) => o.value === 'jet')
    expect(jetOpt).toBeDefined()
    expect(jetOpt!.disabled).toBe(false)
    expect(jetOpt!.textContent?.trim()).toBe('JET widget')

    setSelectValue(typeSelect!, 'jet')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([{ op: 'set', path: ['widgetType'], value: 'jet' }])
    expect(emitted.at(-1)!.next['widgetType']).toBe('jet')
  })

  it('AT4: keeps an existing saved JET widget read-only with a warning Banner when JET capability is absent, emits no automatic write, and cleanly switches to badge', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <WidgetHarness
        initial={{
          widgetType: 'jet',
          orchestrationName: 'ORCH_KpiSeries',
          jetBundleId: 'custom.kpi.v1',
        }}
        jetCapability={{ capabilityStatus: 'known', capabilities: ['orchestrator'] }}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // Zero automatic writes on mount
    expect(emitted).toHaveLength(0)

    // Band 1 shows a warning Banner explaining saved JET widget is kept read-only
    const notices = container.querySelector<HTMLElement>('[data-editor-band="notices"]')
    expect(notices).not.toBeNull()
    expect(notices!.querySelector('[role="status"]')).not.toBeNull()
    expect(notices!.textContent).toContain('Saved JET widget is kept read-only')
    expect(notices!.textContent).toContain('choose another widget type to change it')

    // Saved jet option is shown disabled; standard types remain selectable
    const typeSelect = findControlByLabel<HTMLSelectElement>(container, 'Widget type')!
    expect(typeSelect.value).toBe('jet')
    const savedJetOpt = Array.from(typeSelect.options).find((o) => o.value === 'jet')
    expect(savedJetOpt?.disabled).toBe(true)

    // Switching to 'badge' emits a clean widgetType patch and preserves unknown keys
    setSelectValue(typeSelect, 'badge')
    await settle()
    expect(emitted).toHaveLength(1)
    expect(emitted[0]!.patches).toEqual([{ op: 'set', path: ['widgetType'], value: 'badge' }])
    expect(emitted[0]!.next['widgetType']).toBe('badge')
    expect(emitted[0]!.next['jetBundleId']).toBe('custom.kpi.v1')

    // After switching away from jet, jet option is no longer listed and warning banner is replaced by capability notice
    const updatedSelect = findControlByLabel<HTMLSelectElement>(container, 'Widget type')!
    expect(Array.from(updatedSelect.options).map((o) => o.value)).not.toContain('jet')
    expect(container.textContent).not.toContain('Saved JET widget is kept read-only')
  })

  it('AT5: renders honest read-only Preview with Sample data badge offline or unconfirmed, Live data only when online and confirmed, and enforces readOnly & §7 guardrails', async () => {
    const confirmedPayload: WidgetLivePreviewPayload = {
      confirmed: true,
      checkedAt: '10:15:00',
      values: { openCount: 18 },
    }

    // 1. Offline with a confirmed payload still shows Sample data (never Live data or Matches JD Edwards) and emits zero patches
    const onOfflinePatch = vi.fn()
    const { container: offC, settle: offS } = mount(
      <WidgetHarness
        initial={nativeWidgetSnapshot()}
        jetCapability={{ capabilityStatus: 'known', capabilities: ['orchestrator'] }}
        offline={true}
        livePayload={confirmedPayload}
        onPatches={onOfflinePatch}
      />,
    )
    findButton(offC, 'Preview')!.click()
    await offS()

    const offPreview = offC.querySelector<HTMLElement>('[data-widget-preview]')
    expect(offPreview).not.toBeNull()
    expect(offPreview!.textContent).toContain('Sample data')
    expect(offPreview!.textContent).not.toContain('Live data')
    expect(offPreview!.textContent).not.toContain('Matches JD Edwards')
    expect(offPreview!.textContent).not.toContain('Matches EnterpriseOne')
    expect(offPreview!.textContent).toContain('Open sales orders')
    expect(offPreview!.textContent).toContain('Open orders')
    expect(offPreview!.textContent).not.toContain('Total value') // visible: false excluded
    expect(offPreview!.querySelectorAll('input, select, textarea')).toHaveLength(0)
    expect(onOfflinePatch).not.toHaveBeenCalled()

    // 2. Online without livePayload shows Sample data and emits zero patches
    const onNoPayloadPatch = vi.fn()
    const { container: noPayC, settle: noPayS } = mount(
      <WidgetHarness
        initial={nativeWidgetSnapshot()}
        offline={false}
        onPatches={onNoPayloadPatch}
      />,
    )
    findButton(noPayC, 'Preview')!.click()
    await noPayS()
    const noPayPreview = noPayC.querySelector<HTMLElement>('[data-widget-preview]')!
    expect(noPayPreview.textContent).toContain('Sample data')
    expect(noPayPreview.textContent).not.toContain('Live data')
    expect(noPayPreview.textContent).not.toContain('Matches JD Edwards')
    expect(onNoPayloadPatch).not.toHaveBeenCalled()

    // 3. Online with unconfirmed payload (or omitted offline prop) shows Sample data
    const { container: unconfC, settle: unconfS } = mount(
      <WidgetHarness
        initial={nativeWidgetSnapshot()}
        offline={false}
        livePayload={{ confirmed: false, checkedAt: '10:15:00', values: { openCount: 18 } }}
      />,
    )
    findButton(unconfC, 'Preview')!.click()
    await unconfS()
    expect(unconfC.querySelector('[data-widget-preview]')!.textContent).toContain('Sample data')
    expect(unconfC.querySelector('[data-widget-preview]')!.textContent).not.toContain('Live data')

    const { container: omitOffC, settle: omitOffS } = mount(
      <WidgetHarness initial={nativeWidgetSnapshot()} livePayload={confirmedPayload} />,
    )
    findButton(omitOffC, 'Preview')!.click()
    await omitOffS()
    expect(omitOffC.querySelector('[data-widget-preview]')!.textContent).toContain('Sample data')
    expect(omitOffC.querySelector('[data-widget-preview]')!.textContent).not.toContain('Live data')

    // 4. Online with confirmed payload shows Live data and live value, emitting zero patches
    const onLivePatch = vi.fn()
    const { container: liveC, settle: liveS } = mount(
      <WidgetHarness
        initial={nativeWidgetSnapshot()}
        offline={false}
        livePayload={confirmedPayload}
        onPatches={onLivePatch}
      />,
    )
    findButton(liveC, 'Preview')!.click()
    await liveS()
    const livePreview = liveC.querySelector<HTMLElement>('[data-widget-preview]')!
    expect(livePreview.textContent).toContain('Live data')
    expect(livePreview.textContent).not.toContain('Sample data')
    expect(livePreview.textContent).toContain('18')
    expect(livePreview.textContent).toContain('10:15:00')
    expect(onLivePatch).not.toHaveBeenCalled()

    // 5. readOnly mode shows Band 1 reserve banner and disables editing controls while allowing Preview
    const onReserve = vi.fn()
    const { container: roC, settle: roS } = mount(
      <WidgetHarness
        initial={nativeWidgetSnapshot()}
        readOnly
        canReserve
        onReserve={onReserve}
        offline={true}
      />,
    )
    expect(roC.textContent).toContain('Reserve this component to make changes')
    findButton(roC, 'Reserve')!.click()
    expect(onReserve).toHaveBeenCalledTimes(1)
    expect(findControlByLabel<HTMLSelectElement>(roC, 'Widget type')!.disabled).toBe(true)
    expect(findControlByLabel<HTMLInputElement>(roC, 'Title')!.disabled).toBe(true)
    findButton(roC, 'Preview')!.click()
    await roS()
    expect(roC.querySelector('[data-widget-preview]')!.textContent).toContain('Sample data')

    // 6. §7 guardrails & WRITING_STYLE.md checks on widget-editor.tsx source and rendered output
    const srcPath = resolve(import.meta.dirname, 'widget-editor.tsx')
    const source = readFileSync(srcPath, 'utf8')
    const lines = source.split('\n')

    expect(lines.length).toBeLessThanOrEqual(330)
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(source).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    expect(source).not.toMatch(/fontSize\s*:\s*['"][\d.]+(?:px|rem)['"]/)
    expect(source).not.toMatch(/text-transform|textTransform/)
    expect(source).not.toMatch(/\b(?:Section|card)\b/)
    expect(source).not.toMatch(/<(?:select|input|button|dialog)\b/)
    expect(source).not.toMatch(/(['"`])(?:(?!\1)[^\\\n])*\.\.\.(?:(?!\1)[^\\\n])*\1/)
    expect(lines.every((line) => (line.match(/`/g)?.length ?? 0) % 2 === 0)).toBe(true)

    const visibleText = offC.textContent ?? ''
    expect(visibleText).not.toMatch(/\b(?:UDO|OMW|SREQ|XREF|WLST|BSFN|UBE|BLOB|QBE)\b/)
    expect(visibleText).not.toContain('...')
  })
})
