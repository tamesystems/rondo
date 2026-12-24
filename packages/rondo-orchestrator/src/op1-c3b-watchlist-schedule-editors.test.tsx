// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender, type SelectOption } from '@tamesystems/rondo-ui'

import { applyWirePatches, readWirePath, type WirePatch } from './graph-ir.ts'
import type { StudioComponentId, UdoCatalogItem } from './udo-catalog.ts'
import {
  ScheduleEditor,
  WatchlistEditor,
  type ScheduleEditorProps,
  type WatchlistEditorProps,
} from './watchlist-schedule-editors.tsx'
import {
  readScheduleEditorModel,
  readWatchlistEditorModel,
  WATCHLIST_RETURN_FIELDS,
} from './watchlist-schedule-model.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`; record them for assertions.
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

const WL_BASE = ['serviceRequestSteps', 0, 'watchlistRequest'] as const

function nativeWatchlistSnapshot(): Record<string, unknown> {
  return {
    name: 'SREQ_OpenOrdersWL',
    serviceRequestSteps: [
      {
        type: 'watchlistRequest',
        watchlistRequest: {
          watchlistObjectName: 'WL_OPEN_ORDERS',
          forceUpdate: true,
          outputs: [
            { id: 'count', name: 'OpenCount' },
            { id: 'customMetric', name: 'CustomVal' },
          ],
          vendorTag: 'keep-me',
        },
      },
    ],
  }
}

function flatWatchlistSnapshot(): Record<string, unknown> {
  return {
    name: 'SREQ_FlatWatchlist',
    watchlistName: 'WL_FLAT_1',
    forceUpdate: false,
  }
}

function delimitedWatchlistSnapshot(): Record<string, unknown> {
  return {
    name: 'SREQ_DelimitedWL',
    serviceRequestSteps: [
      {
        type: 'watchlistRequest',
        watchlistRequest: {
          watchlistObjectName: 'WL_HOLD',
          forceUpdate: false,
          returnControlIDs: 'count|customHoldFlag',
        },
      },
    ],
  }
}

function nativeIntervalScheduleSnapshot(): Record<string, unknown> {
  return {
    name: 'SCH_Every15Min',
    interval: 15,
    intervalType: 'Minutes',
    intervalMinutes: 15,
    cronString: '',
    vendorScheduleFlag: 'keep-schedule',
  }
}

function nativeCronScheduleSnapshot(): Record<string, unknown> {
  return {
    name: 'SCH_Weekdays',
    cronEnabled: true,
    cronString: '0 2 * * 1-5',
  }
}

function assertNoRootWatchlistShadowKeys(doc: Readonly<Record<string, unknown>>): void {
  for (const key of [
    'watchlistObjectName',
    'watchlistName',
    'watchlistId',
    'forceUpdate',
    'outputs',
    'watchlistOutputs',
    'returnControlIDs',
  ]) {
    expect(Object.hasOwn(doc, key), `unexpected root shadow key ${key}`).toBe(false)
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

function toggleCheckbox(input: HTMLInputElement, checked: boolean): void {
  input.checked = checked
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

interface WatchlistHarnessProps {
  readonly initial: Record<string, unknown>
  readonly readOnly?: boolean | undefined
  readonly canReserve?: boolean | undefined
  readonly onReserve?: (() => void) | undefined
  readonly environment?: string | undefined
  readonly watchlistOptions?: readonly SelectOption[] | undefined
  readonly onSearchWatchlists?: ((query: string) => Promise<readonly SelectOption[]>) | undefined
  readonly onSearchComponents?:
    | ((family: StudioComponentId, query: string) => Promise<readonly UdoCatalogItem[]>)
    | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], nextSnapshot: Record<string, unknown>) => void)
    | undefined
}

function WatchlistHarness(handle: Handle<WatchlistHarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: WatchlistEditorProps = {
      rawSnapshot: snapshot,
      readOnly: p.readOnly,
      canReserve: p.canReserve,
      onReserve: p.onReserve,
      environment: p.environment,
      watchlistOptions: p.watchlistOptions,
      onSearchWatchlists: p.onSearchWatchlists,
      onSearchComponents: p.onSearchComponents,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onPatches?.(patches, snapshot)
        requestRender(handle)
      },
    }
    return <WatchlistEditor {...props} />
  }
}

interface ScheduleHarnessProps {
  readonly initial: Record<string, unknown>
  readonly readOnly?: boolean | undefined
  readonly canReserve?: boolean | undefined
  readonly onReserve?: (() => void) | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], nextSnapshot: Record<string, unknown>) => void)
    | undefined
}

function ScheduleHarness(handle: Handle<ScheduleHarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: ScheduleEditorProps = {
      rawSnapshot: snapshot,
      readOnly: p.readOnly,
      canReserve: p.canReserve,
      onReserve: p.onReserve,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onPatches?.(patches, snapshot)
        requestRender(handle)
      },
    }
    return <ScheduleEditor {...props} />
  }
}

function catalogWatchlist(omwObjectName: string, name: string): UdoCatalogItem {
  return {
    componentId: 'watchlist_request',
    udoType: 'SREQ',
    omwObjectName,
    name,
    description: '',
    productCode: '55',
    group: 'Shared',
    lifecycle: 'shared',
  }
}

describe('op1-c3b-watchlist-schedule-editors', () => {
  it('AT1: renders WatchlistEditor in 5-band surface with LookupField picker, Recount switch, Values to keep rows, KeptAsSavedSection, surgical WirePatches, and exact empty-search hints', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const searchComponents = vi.fn(async (_family: StudioComponentId, _query: string) => [
      catalogWatchlist('WL_OPEN_ORDERS', 'Open Orders Watchlist'),
      catalogWatchlist('WL_BACKORDERS', 'Backorders Watchlist'),
    ])

    const { container, settle } = mount(
      <WatchlistHarness
        initial={nativeWatchlistSnapshot()}
        environment="JPY920"
        onSearchComponents={searchComponents}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // Shared 5-band surface
    expect(container.querySelector('[data-component-editor-surface]')).not.toBeNull()
    const targetBand = container.querySelector<HTMLElement>('[data-editor-band="target"]')
    expect(targetBand).not.toBeNull()

    // Watchlist component picker (LookupField calling onSearchComponents('watchlist_request', query))
    const wlCombo = findControlByLabel<HTMLInputElement>(targetBand!, 'Watchlist')
    expect(wlCombo).toBeDefined()
    expect(wlCombo!.getAttribute('role')).toBe('combobox')
    wlCombo!.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await settle(220)
    expect(searchComponents).toHaveBeenCalledWith('watchlist_request', '')

    const backordersOpt = Array.from(
      container.querySelectorAll<HTMLElement>('[role="option"]'),
    ).find((o) => (o.textContent ?? '').includes('Backorders Watchlist'))
    expect(backordersOpt).toBeDefined()
    backordersOpt!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    backordersOpt!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: [...WL_BASE, 'watchlistObjectName'], value: 'WL_BACKORDERS' },
    ])

    // Recount before reading SwitchField -> forceUpdate
    const recountSw = findControlByLabel<HTMLButtonElement>(targetBand!, 'Recount before reading')
    expect(recountSw).toBeDefined()
    expect(recountSw!.getAttribute('role')).toBe('switch')
    expect(recountSw!.getAttribute('aria-checked')).toBe('true')
    recountSw!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: [...WL_BASE, 'forceUpdate'], value: false },
    ])
    expect(recountSw!.getAttribute('aria-checked')).toBe('false')

    // Values to keep displays all 7 WATCHLIST_RETURN_FIELDS + saved customMetric
    const workBand = container.querySelector<HTMLElement>('[data-editor-band="work"]')
    expect(workBand).not.toBeNull()
    expect(workBand!.textContent).toContain('Values to keep')
    for (const field of WATCHLIST_RETURN_FIELDS) {
      const cb = findControlByLabel<HTMLInputElement>(workBand!, field.label)
      expect(cb, `missing checkbox for ${field.label}`).toBeDefined()
      expect(cb!.type).toBe('checkbox')
    }
    const customCb = findControlByLabel<HTMLInputElement>(workBand!, 'customMetric')
    expect(customCb).toBeDefined()
    expect(customCb!.checked).toBe(true)

    // Edit variable name on Count row
    const countVarInput = workBand!.querySelector<HTMLInputElement>(
      'input[aria-label="Variable name for Count"]',
    )
    expect(countVarInput).not.toBeNull()
    expect(countVarInput!.value).toBe('OpenCount')
    setInputValue(countVarInput!, 'TotalOpenCount')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: [...WL_BASE, 'outputs', 0, 'name'], value: 'TotalOpenCount' },
    ])

    // Toggle Critical threshold on, then name its variable
    const critCb = findControlByLabel<HTMLInputElement>(workBand!, 'Critical threshold')!
    expect(critCb.checked).toBe(false)
    toggleCheckbox(critCb, true)
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'insert',
        path: [...WL_BASE, 'outputs'],
        index: 2,
        value: { id: 'criticalThreshold', name: '' },
      },
    ])

    const critVarInput = workBand!.querySelector<HTMLInputElement>(
      'input[aria-label="Variable name for Critical threshold"]',
    )!
    setInputValue(critVarInput, 'CritLimit')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: [...WL_BASE, 'outputs', 2, 'name'], value: 'CritLimit' },
    ])

    // Toggle saved custom entry off
    toggleCheckbox(findControlByLabel<HTMLInputElement>(workBand!, 'customMetric')!, false)
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'delete', path: [...WL_BASE, 'outputs'], index: 1 },
    ])

    // Typing a variable name into an unselected row auto-selects it cleanly
    const lastRunVar = workBand!.querySelector<HTMLInputElement>(
      'input[aria-label="Variable name for Last run time"]',
    )!
    setInputValue(lastRunVar, 'LastChecked')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'insert',
        path: [...WL_BASE, 'outputs'],
        index: 2,
        value: { id: 'lastRunTime', name: 'LastChecked' },
      },
    ])

    // KeptAsSavedSection surfaces unmodeled keys; sibling vendorTag preserved with zero shadow writes
    expect(
      container.querySelector(
        '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
      ),
    ).not.toBeNull()
    const finalDoc = emitted.at(-1)!.next
    expect(readWirePath(finalDoc, [...WL_BASE, 'vendorTag']).value).toBe('keep-me')
    assertNoRootWatchlistShadowKeys(finalDoc)

    // Empty watchlist search in JPY920 shows exact hint
    const emptySearch = vi.fn(async () => [] as readonly UdoCatalogItem[])
    const { container: emptyEnvC, settle: emptyEnvS } = mount(
      <WatchlistHarness initial={{}} environment="JPY920" onSearchComponents={emptySearch} />,
    )
    const emptyCombo = findControlByLabel<HTMLInputElement>(emptyEnvC, 'Watchlist')!
    emptyCombo.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await emptyEnvS(220)
    expect(emptySearch).toHaveBeenCalledWith('watchlist_request', '')
    expect(emptyEnvC.textContent).toContain('No watchlists found for your role in JPY920')

    // Empty watchlist search with omitted environment falls back to 'this environment'
    const { container: noEnvC, settle: noEnvS } = mount(
      <WatchlistHarness initial={{}} onSearchComponents={vi.fn(async () => [])} />,
    )
    findControlByLabel<HTMLInputElement>(noEnvC, 'Watchlist')!.dispatchEvent(
      new FocusEvent('focus', { bubbles: true }),
    )
    await noEnvS(220)
    expect(noEnvC.textContent).toContain('No watchlists found for your role in this environment')

    // Static empty watchlistOptions also shows exact empty-state hint
    const { container: staticEmptyC } = mount(
      <WatchlistHarness initial={{}} environment="JPD920" watchlistOptions={[]} />,
    )
    expect(staticEmptyC.textContent).toContain('No watchlists found for your role in JPD920')

    // watchlistOptions LookupField + typed fallback when neither search nor options is provided
    const optPatches: Array<readonly WirePatch[]> = []
    const { container: optC, settle: optS } = mount(
      <WatchlistHarness
        initial={nativeWatchlistSnapshot()}
        watchlistOptions={[
          { value: 'WL_OPEN_ORDERS', label: 'Open Orders' },
          { value: 'WL_LATE', label: 'Late Shipments' },
        ]}
        onPatches={(ps) => optPatches.push(ps)}
      />,
    )
    const optCombo = findControlByLabel<HTMLInputElement>(optC, 'Watchlist')!
    expect(optCombo.getAttribute('role')).toBe('combobox')
    optCombo.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await optS()
    const lateOpt = Array.from(optC.querySelectorAll<HTMLElement>('[role="option"]')).find((o) =>
      (o.textContent ?? '').includes('Late Shipments'),
    )!
    lateOpt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    lateOpt.click()
    await optS()
    expect(optPatches.at(-1)).toEqual([
      { op: 'set', path: [...WL_BASE, 'watchlistObjectName'], value: 'WL_LATE' },
    ])

    const typedPatches: Array<readonly WirePatch[]> = []
    const { container: typedC, settle: typedS } = mount(
      <WatchlistHarness
        initial={nativeWatchlistSnapshot()}
        onPatches={(ps) => typedPatches.push(ps)}
      />,
    )
    const typedInput = findControlByLabel<HTMLInputElement>(typedC, 'Watchlist')!
    expect(typedInput.getAttribute('role')).toBeNull()
    setInputValue(typedInput, 'WL_MANUAL')
    await typedS()
    expect(typedPatches.at(-1)).toEqual([
      { op: 'set', path: [...WL_BASE, 'watchlistObjectName'], value: 'WL_MANUAL' },
    ])
  })

  it('AT2: renders native interval ScheduleEditor with always-visible §3.7 info Banner, Every… mode, one-line interval + disabled intervalType (Kept as saved), codec-computed intervalMinutes, and KeptAsSavedSection', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <ScheduleHarness
        initial={nativeIntervalScheduleSnapshot()}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    expect(container.querySelector('[data-component-editor-surface]')).not.toBeNull()

    // §3.7 info Banner always visible in Band 1
    const notices = container.querySelector<HTMLElement>('[data-editor-band="notices"]')
    expect(notices).not.toBeNull()
    expect(notices!.textContent).toContain('Attaching a schedule does not start a job')
    expect(notices!.textContent).toContain('Start and stop scheduled jobs in Scheduler')

    // Mode SegmentedControl role="group" with Every… selected
    const modeGroup = container.querySelector<HTMLElement>(
      '[role="group"][aria-label="Schedule mode"]',
    )
    expect(modeGroup).not.toBeNull()
    expect(findButton(modeGroup!, 'Every…')?.getAttribute('aria-pressed')).toBe('true')
    expect(findButton(modeGroup!, 'Cron expression')?.getAttribute('aria-pressed')).toBe('false')

    // Number TextField (interval) and unit SelectField (intervalType) on one line
    const intervalRow = container.querySelector<HTMLElement>('[data-schedule-interval-row]')
    expect(intervalRow).not.toBeNull()
    expect(rulesFor(intervalRow)).toContain('grid-template-columns')

    const intervalInput = findControlByLabel<HTMLInputElement>(intervalRow!, 'Interval')
    expect(intervalInput).toBeDefined()
    expect(intervalInput!.type).toBe('number')
    expect(intervalInput!.value).toBe('15')
    expect(intervalInput!.disabled).toBe(false)

    const unitSelect = findControlByLabel<HTMLSelectElement>(intervalRow!, 'Unit')
    expect(unitSelect).toBeDefined()
    expect(unitSelect!.tagName).toBe('SELECT')
    expect(unitSelect!.value).toBe('Minutes')
    expect(unitSelect!.disabled).toBe(true)
    const unitHint = intervalRow!.querySelector<HTMLElement>(`#${CSS.escape(unitSelect!.id)}-hint`)
    expect(unitHint?.textContent).toContain('Kept as saved')

    // Read-only summary line below; never an editable input for intervalMinutes
    const summaryEl = container.querySelector<HTMLElement>('[data-schedule-summary]')
    expect(summaryEl?.textContent).toBe('Runs every 15 minutes')
    expect(container.querySelectorAll('input[type="number"]')).toHaveLength(1)

    // Changing interval updates both interval and codec-computed intervalMinutes with zero shadow writes
    setInputValue(intervalInput!, '30')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['interval'], value: 30 },
      { op: 'set', path: ['intervalMinutes'], value: 30 },
    ])
    expect(container.querySelector<HTMLElement>('[data-schedule-summary]')?.textContent).toBe(
      'Runs every 30 minutes',
    )
    const afterEdit = emitted.at(-1)!.next
    expect(afterEdit['intervalType']).toBe('Minutes')
    expect(afterEdit['vendorScheduleFlag']).toBe('keep-schedule')
    expect(Object.hasOwn(afterEdit, 'cron')).toBe(false)

    // KeptAsSavedSection surfaces unverified intervalType and unmodeled keys
    const kept = container.querySelector<HTMLElement>(
      '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
    )
    expect(kept).not.toBeNull()
    kept!.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!.click()
    await settle()
    expect(kept!.textContent).toContain('Schedule interval unit')
    expect(kept!.textContent).toContain('Minutes')
    expect(kept!.textContent).toContain('Vendor schedule flag')

    // Clearing interval clears both interval and intervalMinutes; negative values are ignored
    const countBeforeNeg = emitted.length
    setInputValue(intervalInput!, '-5')
    await settle()
    expect(emitted).toHaveLength(countBeforeNeg)
    setInputValue(intervalInput!, '')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'clear', path: ['interval'] },
      { op: 'clear', path: ['intervalMinutes'] },
    ])
  })

  it('AT3: renders Cron expression ScheduleEditor in font.mono with format hint, plain-English readback, invalid cron error hiding readback, and mode switch confirmation modal', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <ScheduleHarness
        initial={nativeCronScheduleSnapshot()}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // §3.7 info Banner stays visible in Cron expression mode
    const notices = container.querySelector<HTMLElement>('[data-editor-band="notices"]')
    expect(notices!.textContent).toContain('Attaching a schedule does not start a job')
    expect(notices!.textContent).toContain('Start and stop scheduled jobs in Scheduler')

    // Cron expression mode selected
    const modeGroup = container.querySelector<HTMLElement>(
      '[role="group"][aria-label="Schedule mode"]',
    )!
    expect(findButton(modeGroup, 'Cron expression')?.getAttribute('aria-pressed')).toBe('true')
    expect(findButton(modeGroup, 'Every…')?.getAttribute('aria-pressed')).toBe('false')

    // Cron TextField in font.mono with visible hint and plain-English readback
    const cronInput = findControlByLabel<HTMLInputElement>(container, 'Cron expression')
    expect(cronInput).toBeDefined()
    expect(cronInput!.value).toBe('0 2 * * 1-5')
    expect(rulesFor(cronInput)).toContain('ui-monospace')
    const cronHint = container.querySelector<HTMLElement>(`#${CSS.escape(cronInput!.id)}-hint`)
    expect(cronHint?.textContent).toBe(
      'Five or six fields: minute, hour, day of month, month, day of week',
    )
    expect(container.querySelector<HTMLElement>('[data-schedule-summary]')?.textContent).toBe(
      'Runs at 02:00 on weekdays',
    )

    // Invalid cron expression ('0 2 *') shows exact error and hides valid readback
    setInputValue(cronInput!, '0 2 *')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([{ op: 'set', path: ['cronString'], value: '0 2 *' }])
    const cronErr = container.querySelector<HTMLElement>(`#${CSS.escape(cronInput!.id)}-error`)
    expect(cronErr?.textContent).toBe(
      "This isn't a valid cron expression. Check the number of fields",
    )
    expect(cronInput!.getAttribute('aria-invalid')).toBe('true')
    expect(container.querySelector('[data-schedule-summary]')).toBeNull()

    // Restoring valid cron restores plain-English readback and clears error
    setInputValue(cronInput!, '0 2 * * 1-5')
    await settle()
    expect(container.querySelector(`#${CSS.escape(cronInput!.id)}-error`)).toBeNull()
    expect(container.querySelector<HTMLElement>('[data-schedule-summary]')?.textContent).toBe(
      'Runs at 02:00 on weekdays',
    )

    // Switching modes on a populated cron Schedule opens confirmation modal with discardSummary
    findButton(modeGroup, 'Every…')!.click()
    await settle()
    const dialog = container.querySelector<HTMLDialogElement>('dialog')
    expect(dialog).not.toBeNull()
    expect(dialog!.textContent).toContain('Switch to Every…?')
    expect(dialog!.textContent).toContain('The saved cron expression will be removed')

    // Canceling leaves schedule unchanged
    const countBeforeCancel = emitted.length
    findButton(dialog!, 'Keep Cron expression')!.click()
    await settle()
    expect(container.querySelector('dialog')).toBeNull()
    expect(emitted).toHaveLength(countBeforeCancel)

    // Confirming applies mode-switch patches and enters interval mode
    findButton(modeGroup, 'Every…')!.click()
    await settle()
    const dialog2 = container.querySelector<HTMLDialogElement>('dialog')!
    findButton(dialog2, 'Switch to Every…')!.click()
    await settle()
    expect(container.querySelector('dialog')).toBeNull()
    expect(readScheduleEditorModel(emitted.at(-1)!.next).mode).toBe('interval')
    expect(Object.hasOwn(emitted.at(-1)!.next, 'cronString')).toBe(false)

    // Switching from populated interval Schedule -> Cron expression also opens confirmation modal
    const intEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container: intC, settle: intS } = mount(
      <ScheduleHarness
        initial={nativeIntervalScheduleSnapshot()}
        onPatches={(patches, next) => intEmitted.push({ patches, next })}
      />,
    )
    findButton(intC, 'Cron expression')!.click()
    await intS()
    const intDialog = intC.querySelector<HTMLDialogElement>('dialog')
    expect(intDialog).not.toBeNull()
    expect(intDialog!.textContent).toContain('The interval schedule settings will be removed')
    findButton(intDialog!, 'Switch to Cron expression')!.click()
    await intS()
    expect(readScheduleEditorModel(intEmitted.at(-1)!.next).mode).toBe('cron')
    expect(intEmitted.at(-1)!.next['intervalType']).toBe('Minutes')

    // Switching empty Schedule -> Cron expression applies immediately without confirmation modal
    const emptySchEmitted: Array<readonly WirePatch[]> = []
    const { container: emptySchC, settle: emptySchS } = mount(
      <ScheduleHarness initial={{}} onPatches={(ps) => emptySchEmitted.push(ps)} />,
    )
    findButton(emptySchC, 'Cron expression')!.click()
    await emptySchS()
    expect(emptySchC.querySelector('dialog')).toBeNull()
    expect(emptySchEmitted.at(-1)).toEqual([{ op: 'set', path: ['cronEnabled'], value: true }])
  })

  it('AT4: handles empty readOnly snapshots, flat and delimited Watchlist snapshots in place, and enforces §7 guardrails and WRITING_STYLE.md', async () => {
    // 1. Empty readOnly WatchlistEditor
    const onWlReserve = vi.fn()
    const onWlPatches = vi.fn()
    const { container: roWl } = mount(
      <WatchlistHarness
        initial={{}}
        readOnly
        canReserve
        onReserve={onWlReserve}
        onPatches={onWlPatches}
      />,
    )
    const wlNotices = roWl.querySelector<HTMLElement>('[data-editor-band="notices"]')
    expect(wlNotices).not.toBeNull()
    expect(wlNotices!.textContent).toContain('Reserve this component to make changes')
    findButton(wlNotices!, 'Reserve')!.click()
    expect(onWlReserve).toHaveBeenCalledTimes(1)
    expect(findControlByLabel<HTMLInputElement>(roWl, 'Watchlist')!.disabled).toBe(true)
    expect(findControlByLabel<HTMLButtonElement>(roWl, 'Recount before reading')!.disabled).toBe(
      true,
    )
    expect(findControlByLabel<HTMLInputElement>(roWl, 'Count')!.disabled).toBe(true)
    expect(
      roWl.querySelector<HTMLInputElement>('input[aria-label="Variable name for Count"]')!.disabled,
    ).toBe(true)
    expect(roWl.textContent).not.toMatch(/\b0 values?\b|\(0\)/i)
    expect(
      roWl.querySelector(
        '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
      ),
    ).toBeNull()
    expect(onWlPatches).not.toHaveBeenCalled()

    // 2. Empty readOnly ScheduleEditor shows Band 1 read-only banner AND §3.7 info Banner
    const onSchReserve = vi.fn()
    const { container: roSch } = mount(
      <ScheduleHarness initial={{}} readOnly canReserve={false} onReserve={onSchReserve} />,
    )
    const schNotices = roSch.querySelector<HTMLElement>('[data-editor-band="notices"]')
    expect(schNotices).not.toBeNull()
    expect(schNotices!.textContent).toContain('You can view this component but not change it')
    expect(schNotices!.textContent).toContain('Attaching a schedule does not start a job')
    expect(schNotices!.textContent).toContain('Start and stop scheduled jobs in Scheduler')
    expect(findControlByLabel<HTMLInputElement>(roSch, 'Interval')!.disabled).toBe(true)
    expect(findControlByLabel<HTMLSelectElement>(roSch, 'Unit')!.disabled).toBe(true)
    const modeBtns = Array.from(
      roSch.querySelectorAll<HTMLButtonElement>('[aria-label="Schedule mode"] button'),
    )
    expect(modeBtns).toHaveLength(2)
    expect(modeBtns.every((b) => b.disabled)).toBe(true)
    expect(
      roSch.querySelector(
        '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
      ),
    ).toBeNull()

    // 3. Flat Watchlist snapshot patches in place without fabricating serviceRequestSteps
    const flatEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container: flatC, settle: flatS } = mount(
      <WatchlistHarness
        initial={flatWatchlistSnapshot()}
        onPatches={(patches, next) => flatEmitted.push({ patches, next })}
      />,
    )
    setInputValue(findControlByLabel<HTMLInputElement>(flatC, 'Watchlist')!, 'WL_FLAT_2')
    await flatS()
    expect(flatEmitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['watchlistName'], value: 'WL_FLAT_2' },
    ])
    findControlByLabel<HTMLButtonElement>(flatC, 'Recount before reading')!.click()
    await flatS()
    toggleCheckbox(findControlByLabel<HTMLInputElement>(flatC, 'Count')!, true)
    await flatS()
    const flatFinal = flatEmitted.at(-1)!.next
    expect(Object.hasOwn(flatFinal, 'serviceRequestSteps')).toBe(false)
    expect(Object.hasOwn(flatFinal, 'watchlistObjectName')).toBe(false)
    expect(flatFinal['watchlistName']).toBe('WL_FLAT_2')
    expect(flatFinal['forceUpdate']).toBe(true)
    expect(
      readWatchlistEditorModel(flatFinal).returns.find((r) => r.id === 'count')?.selected,
    ).toBe(true)

    // 4. Delimited returnControlIDs Watchlist hides variable name TextInputs and patches in place
    const delimEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container: delimC, settle: delimS } = mount(
      <WatchlistHarness
        initial={delimitedWatchlistSnapshot()}
        onPatches={(patches, next) => delimEmitted.push({ patches, next })}
      />,
    )
    expect(delimC.querySelector('input[aria-label="Variable name for Count"]')).toBeNull()
    expect(findControlByLabel<HTMLInputElement>(delimC, 'customHoldFlag')!.checked).toBe(true)
    toggleCheckbox(findControlByLabel<HTMLInputElement>(delimC, 'Warning count')!, true)
    await delimS()
    expect(readWirePath(delimEmitted.at(-1)!.next, [...WL_BASE, 'returnControlIDs']).value).toBe(
      'count|customHoldFlag|warningCount',
    )
    expect(readWirePath(delimEmitted.at(-1)!.next, [...WL_BASE, 'outputs']).present).toBe(false)

    // 5. §7 guardrails & WRITING_STYLE.md checks on source and rendered editors
    const srcPath = resolve(import.meta.dirname, 'watchlist-schedule-editors.tsx')
    const source = readFileSync(srcPath, 'utf8')
    const lines = source.split('\n')

    expect(lines.length).toBeLessThanOrEqual(350)
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(source).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    expect(source).not.toMatch(/fontSize\s*:\s*['"][\d.]+(?:px|rem)['"]/)
    expect(source).not.toMatch(/text-transform|textTransform/)
    expect(source).not.toMatch(/\b(?:Section|card)\b/)
    expect(source).not.toMatch(/<(?:select|input|button|dialog)\b/)
    expect(source).not.toMatch(/(['"`])(?:(?!\1)[^\\\n])*\.\.\.(?:(?!\1)[^\\\n])*\1/)
    expect(lines.every((line) => (line.match(/`/g)?.length ?? 0) % 2 === 0)).toBe(true)

    const { container: wlRendered } = mount(
      <WatchlistHarness initial={nativeWatchlistSnapshot()} />,
    )
    const { container: schRendered } = mount(
      <ScheduleHarness initial={nativeIntervalScheduleSnapshot()} />,
    )
    expect(wlRendered.querySelector('[data-component-editor-surface]')).not.toBeNull()
    expect(schRendered.querySelector('[data-component-editor-surface]')).not.toBeNull()

    for (const el of [wlRendered, schRendered]) {
      const visibleText = el.textContent ?? ''
      expect(visibleText).not.toMatch(/\b(?:UDO|OMW|SREQ|XREF|WLST|BSFN|UBE|BLOB|QBE)\b/)
      expect(visibleText).not.toContain('...')
    }
  })
})
