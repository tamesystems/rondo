// @vitest-environment happy-dom
import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender, type SelectOption, type SelectOptionGroup } from '@tamesystems/rondo-ui'

import { applyWirePatches, readWirePath, type WirePatch } from './graph-ir.ts'
import { NotificationEditor, type NotificationEditorProps } from './notification-editor.tsx'
import type { UdoCatalogItem } from './udo-catalog.ts'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

function nativeNotificationFixture(): Record<string, unknown> {
  return {
    name: 'NTF_WatchlistAlert',
    shortDesc: 'Watchlist notification',
    notificationType: 'WATCHLIST',
    messageSubject:
      'Backorder Alert — Warehouse Threshold Exceeded for High Priority Branch/Plant Orders',
    messageBody: 'Threshold reached for ${Item}.',
    oncePerSubscriber: true,
    allowSubscriberOverrides: false,
    watchlistUDOName: 'WL_BACKORDER',
    watchlistName: 'Open Backorders',
    ruleUDOName: 'RULE_HIGH_PRIORITY',
    ruleName: 'High Priority Check',
    scheduleUDOName: 'SCH_HOURLY',
    scheduleName: 'Every 1 hour',
    shortcut: {
      application: 'P4210',
      form_name: 'W4210E',
      version: 'ZJDE0001',
    },
    ddTemplate: { templateName: 'LM0001', parameter: [{ id: '1', value: 'Item' }] },
    attachments: { includeBinaryInEmail: true, extraAttachFlag: 'keep' },
    moreActions: [{ type: 'ORCH', name: 'ORCH_FollowUp' }],
    inputTypes: [
      {
        name: 'Item',
        displayName: 'Item Number',
        type: 'String',
        required: true,
        defaultValue: '210',
        useBlankDefault: false,
      },
      {
        name: 'ShipDate',
        type: 'Date - MM/dd/yyyy',
        required: false,
      },
    ],
    monitorOnStart: true,
    monitorAllEnvironments: false,
    monitorEnvironments: ['JDV920'],
    monitorAllUsers: true,
    monitorUsers: [],
    monitoringLevel: ['ORCH_DETAIL'],
    vendorNotificationTag: 'keep-me',
  }
}

function aliasedInventoryShortageFixture(): Record<string, unknown> {
  return {
    name: 'NTF_InventoryShortage',
    subject: 'Inventory Shortage / Lot Hold Alert — ${Item}',
    body: 'Transfer request blocked for Item ${Item}, Lot ${Lot} in Branch/Plant ${BranchPlant}.',
    shortcutApp: 'P4113',
    shortcutForm: 'W4113A',
    orchestrationSteps: [],
  }
}

const VALUE_GROUPS: readonly SelectOptionGroup[] = [
  {
    label: 'Inputs',
    options: [
      { value: 'Item', label: 'Item (String)' },
      { value: 'BranchPlant', label: 'BranchPlant (String)' },
    ],
  },
  {
    label: 'System values',
    options: [{ value: 'Environment', label: 'Environment (String)' }],
  },
]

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

function findButtonContaining(
  container: ParentNode,
  snippet: string,
): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    (b.textContent ?? '').includes(snippet),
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
  return id
    ? ((container.querySelector<T>(`#${CSS.escape(id)}`) ?? undefined) as T | undefined)
    : undefined
}

function findSwitchByLabel(
  container: ParentNode,
  labelText: string,
): HTMLButtonElement | undefined {
  const switches = Array.from(
    container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
  )
  return switches.find((btn) => {
    const labelId = btn.getAttribute('aria-labelledby')
    const byId = labelId
      ? container.querySelector(`#${CSS.escape(labelId)}`)?.textContent?.trim()
      : ''
    const lbl = btn.id
      ? container.querySelector(`label[for="${CSS.escape(btn.id)}"]`)?.textContent?.trim()
      : ''
    return byId === labelText || lbl === labelText || btn.getAttribute('aria-label') === labelText
  })
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function setSelectValue(select: HTMLSelectElement, value: string): void {
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

interface HarnessProps {
  readonly initial: Record<string, unknown>
  readonly readOnly?: boolean | undefined
  readonly canReserve?: boolean | undefined
  readonly onReserve?: (() => void) | undefined
  readonly environment?: string | undefined
  readonly valueOptions?: readonly SelectOptionGroup[] | undefined
  readonly watchlistOptions?: readonly SelectOption[] | undefined
  readonly ruleOptions?: readonly SelectOption[] | undefined
  readonly scheduleOptions?: readonly SelectOption[] | undefined
  readonly templateOptions?: readonly SelectOption[] | undefined
  readonly applicationOptions?: readonly SelectOption[] | undefined
  readonly formOptions?: readonly SelectOption[] | undefined
  readonly versionOptions?: readonly SelectOption[] | undefined
  readonly onOpenComponent?: ((item: UdoCatalogItem) => void) | undefined
  readonly onSendTest?: (() => Promise<string | void> | string | void) | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], nextSnapshot: Record<string, unknown>) => void)
    | undefined
}

function NotificationHarness(handle: Handle<HarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: NotificationEditorProps = {
      rawSnapshot: snapshot,
      readOnly: p.readOnly,
      canReserve: p.canReserve,
      onReserve: p.onReserve,
      environment: p.environment,
      valueOptions: p.valueOptions,
      watchlistOptions: p.watchlistOptions,
      ruleOptions: p.ruleOptions,
      scheduleOptions: p.scheduleOptions,
      templateOptions: p.templateOptions,
      applicationOptions: p.applicationOptions,
      formOptions: p.formOptions,
      versionOptions: p.versionOptions,
      onOpenComponent: p.onOpenComponent,
      onSendTest: p.onSendTest,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onPatches?.(patches, snapshot)
        requestRender(handle)
      },
    }
    return <NotificationEditor {...props} />
  }
}

describe('op1-b6b-2-notification-editor', () => {
  it.each(['Watchlist', 'Rule'])('uses a distinct field label inside the %s section', (label) => {
    const { container } = mount(<NotificationHarness initial={nativeNotificationFixture()} />)
    const body = container.querySelector(`#ntf-sec-${label.toLowerCase()}-body`)!
    const labels = Array.from(body.querySelectorAll('label'), (el) => el.textContent)
    expect(labels).toEqual([`${label} name`])
  })

  it('AT1: renders native Notification Target band (oncePerSubscriber, allowSubscriberOverrides, Send a test to me) and all 6 sections in Oracle order with accurate non-zero header summaries and KeptAsSavedSection', async () => {
    const onOpenComponent = vi.fn<(item: UdoCatalogItem) => void>()
    const onSendTest = vi.fn<() => Promise<string>>().mockResolvedValue('Test notification sent')
    const { container, settle } = mount(
      <NotificationHarness
        initial={nativeNotificationFixture()}
        environment="JDV920"
        valueOptions={VALUE_GROUPS}
        onOpenComponent={onOpenComponent}
        onSendTest={onSendTest}
      />,
    )

    // Surface renders cleanly without nested card boxes
    expect(container.querySelector('[data-component-editor-surface]')).not.toBeNull()
    expect(container.querySelector('[data-section-card]')).toBeNull()

    // Target band controls
    const targetBand = container.querySelector<HTMLElement>('[data-editor-target-band]')
    expect(targetBand).not.toBeNull()
    const onceSw = findSwitchByLabel(targetBand!, 'Run once for each subscriber')
    expect(onceSw).toBeDefined()
    expect(onceSw!.getAttribute('aria-checked')).toBe('true')
    const overrideSw = findSwitchByLabel(targetBand!, 'Let subscribers change the inputs')
    expect(overrideSw).toBeDefined()
    expect(overrideSw!.getAttribute('aria-checked')).toBe('false')
    expect(findButton(targetBand!, 'Send a test to me')).toBeDefined()

    // 6 collapsible sections in Oracle's exact order with accurate non-zero summaries
    const sectionButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        '[data-notification-editor] > div > button[aria-controls]',
      ),
    )
    expect(sectionButtons.map((b) => b.getAttribute('aria-controls'))).toEqual([
      'ntf-sec-inputs-body',
      'ntf-sec-watchlist-body',
      'ntf-sec-rule-body',
      'ntf-sec-message-body',
      'ntf-sec-schedule-body',
      'ntf-sec-monitoring-body',
    ])
    const titlesAndSummaries = sectionButtons.map((b) => {
      const spans = Array.from(b.querySelectorAll('span'))
      return [spans[0]?.textContent?.trim() ?? '', spans[1]?.textContent?.trim() ?? '']
    })
    expect(titlesAndSummaries).toEqual([
      ['Inputs', '2'],
      ['Watchlist', 'Open Backorders'],
      ['Rule', 'High Priority Check'],
      ['Message', 'Backorder Alert — Warehouse Threshold Exceeded…'],
      ['Schedule', 'Every 1 hour'],
      ['Monitoring', 'Monitored'],
    ])

    // Rule section shows Open component when bound and invokes onOpenComponent
    const ruleBody = container.querySelector<HTMLElement>('#ntf-sec-rule-body')!
    const openBtn = findButton(ruleBody, 'Open component')
    expect(openBtn).toBeDefined()
    openBtn!.click()
    expect(onOpenComponent).toHaveBeenCalledTimes(1)
    expect(onOpenComponent.mock.calls[0]?.[0]).toMatchObject({
      componentId: 'rule',
      udoType: 'RULE',
      omwObjectName: 'RULE_HIGH_PRIORITY',
      name: 'High Priority Check',
    })

    // Monitoring section keeps unverified monitoringLevel read-only
    const monBody = container.querySelector<HTMLElement>('#ntf-sec-monitoring-body')!
    expect(monBody.textContent).toContain('ORCH_DETAIL')
    expect(monBody.textContent).toContain(
      "Can't be changed in Rondo. Saved to JD Edwards as it is.",
    )

    // Message section preserves More actions read-only
    const msgBody = container.querySelector<HTMLElement>('#ntf-sec-message-body')!
    expect(msgBody.textContent).toContain('ORCH_FollowUp')

    // KeptAsSavedSection renders in Band 5 for extra/unverified keys
    expect(
      container.querySelector(
        '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
      ),
    ).not.toBeNull()

    // Section disclosures collapse and re-expand cleanly
    expect(sectionButtons[0]!.getAttribute('aria-expanded')).toBe('true')
    sectionButtons[0]!.click()
    await settle()
    expect(sectionButtons[0]!.getAttribute('aria-expanded')).toBe('false')
    sectionButtons[0]!.click()
    await settle()
    expect(sectionButtons[0]!.getAttribute('aria-expanded')).toBe('true')
  })

  it('AT2: emits exact root Notification WirePatch[] across Target band, Inputs, Watchlist, Rule, Message, Schedule, and Monitoring and edits aliased NTF_InventoryShortage in place without writing serviceRequestSteps or monitoringLevel', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <NotificationHarness
        initial={nativeNotificationFixture()}
        environment="JDV920"
        valueOptions={VALUE_GROUPS}
        watchlistOptions={[
          { value: 'WL_BACKORDER', label: 'Open Backorders' },
          { value: 'WL_LATE_SHIP', label: 'Late Shipments' },
        ]}
        ruleOptions={[
          { value: 'RULE_HIGH_PRIORITY', label: 'High Priority Check' },
          { value: 'RULE_VIP', label: 'VIP Accounts' },
        ]}
        scheduleOptions={[
          { value: 'SCH_HOURLY', label: 'Every 1 hour' },
          { value: 'SCH_DAILY', label: 'Every day' },
        ]}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // 1. Target band switches
    findSwitchByLabel(container, 'Run once for each subscriber')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['oncePerSubscriber'], value: false },
    ])

    findSwitchByLabel(container, 'Let subscribers change the inputs')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['allowSubscriberOverrides'], value: true },
    ])

    // 2. Inputs: add, edit, verify unknown wire type stays read-only, delete
    findButton(container, 'Add input')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'insert', path: ['inputTypes'], index: 2, value: { name: 'Input_1', type: 'String' } },
    ])
    setInputValue(container.querySelector<HTMLInputElement>('#ntf-in-name-2')!, 'Warehouse')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['inputTypes', 2, 'name'], value: 'Warehouse' },
    ])
    setInputValue(container.querySelector<HTMLInputElement>('#ntf-in-disp-2')!, 'Branch Plant')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['inputTypes', 2, 'displayName'], value: 'Branch Plant' },
    ])
    setInputValue(container.querySelector<HTMLInputElement>('#ntf-in-def-2')!, 'M30')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['inputTypes', 2, 'defaultValue'], value: 'M30' },
    ])
    setSelectValue(container.querySelector<HTMLSelectElement>('#ntf-in-type-2')!, 'Numeric')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['inputTypes', 2, 'type'], value: 'Numeric' },
    ])
    container.querySelector<HTMLButtonElement>('#ntf-in-req-2')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['inputTypes', 2, 'required'], value: true },
    ])
    container.querySelector<HTMLButtonElement>('#ntf-in-blank-2')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['inputTypes', 2, 'useBlankDefault'], value: true },
    ])

    // Expand row 1 (Date - MM/dd/yyyy) and confirm unknown wire type stays disabled with Oracle hint
    findButtonContaining(container, 'ShipDate')!.click()
    await settle()
    const shipTypeSel = container.querySelector<HTMLSelectElement>('#ntf-in-type-1')!
    expect(shipTypeSel.disabled).toBe(true)
    expect(shipTypeSel.value).toBe('Date - MM/dd/yyyy')

    const removeInBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove input"]'),
    )
    removeInBtns[1]!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([{ op: 'delete', path: ['inputTypes'], index: 1 }])

    // 3. Watchlist LookupField
    const wlCombo = findControlByLabel<HTMLInputElement>(container, 'Watchlist name')!
    wlCombo.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await settle()
    const wlOpt = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(
      (o) => (o.textContent ?? '').includes('Late Shipments'),
    )
    expect(wlOpt).toBeDefined()
    wlOpt!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['watchlistUDOName'], value: 'WL_LATE_SHIP' },
      { op: 'set', path: ['watchlistName'], value: 'Late Shipments' },
    ])

    // 4. Rule LookupField
    const ruleCombo = findControlByLabel<HTMLInputElement>(container, 'Rule name')!
    ruleCombo.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await settle()
    const ruleOpt = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    ).find((o) => (o.textContent ?? '').includes('VIP Accounts'))
    expect(ruleOpt).toBeDefined()
    ruleOpt!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['ruleUDOName'], value: 'RULE_VIP' },
      { op: 'set', path: ['ruleName'], value: 'VIP Accounts' },
    ])

    // 5. Message section: messageSubject, Insert a value, messageBody, ddTemplate, shortcut, Attach files to the email
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Subject')!, 'Short Alert')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['messageSubject'], value: 'Short Alert' },
    ])

    const insertSel = container.querySelector<HTMLSelectElement>('#ntf-message-subject-insert')!
    setSelectValue(insertSel, 'Item')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['messageSubject'], value: 'Short Alert${Item}' },
    ])

    setInputValue(
      findControlByLabel<HTMLTextAreaElement>(container, 'Message body')!,
      'Updated body for ${Item}',
    )
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['messageBody'], value: 'Updated body for ${Item}' },
    ])

    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Template')!, 'LM0002')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['ddTemplate', 'templateName'], value: 'LM0002' },
    ])
    expect(readWirePath(emitted.at(-1)!.next, ['ddTemplate', 'parameter']).value).toEqual([
      { id: '1', value: 'Item' },
    ])

    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Application')!, 'P4113')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['shortcut', 'application'], value: 'P4113' },
    ])
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Form')!, 'W4113A')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['shortcut', 'form_name'], value: 'W4113A' },
    ])
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Version')!, 'ZJDE0002')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['shortcut', 'version'], value: 'ZJDE0002' },
    ])

    findSwitchByLabel(container, 'Attach files to the email')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['attachments', 'includeBinaryInEmail'], value: false },
    ])
    expect(readWirePath(emitted.at(-1)!.next, ['attachments', 'extraAttachFlag']).value).toBe(
      'keep',
    )

    // 6. Schedule LookupField
    const schCombo = findControlByLabel<HTMLInputElement>(container, 'Schedule')!
    schCombo.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await settle()
    const schOpt = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    ).find((o) => (o.textContent ?? '').includes('Every day'))
    expect(schOpt).toBeDefined()
    schOpt!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['scheduleUDOName'], value: 'SCH_DAILY' },
      { op: 'set', path: ['scheduleName'], value: 'Every day' },
    ])

    // 7. Monitoring verified switches: monitorOnStart, monitorAllEnvironments, monitorAllUsers (+ list edits)
    const addEnvInput = findControlByLabel<HTMLInputElement>(container, 'Environment')!
    setInputValue(addEnvInput, 'JPD920')
    await settle()
    findButton(container, 'Add environment')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['monitorEnvironments'], value: ['JDV920', 'JPD920'] },
    ])

    findSwitchByLabel(container, 'Start monitoring as soon as this is saved')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([{ op: 'set', path: ['monitorOnStart'], value: false }])

    findSwitchByLabel(container, 'Monitor all environments')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['monitorAllEnvironments'], value: true },
    ])

    findSwitchByLabel(container, 'Monitor all users')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['monitorAllUsers'], value: false },
    ])

    const addUserInput = findControlByLabel<HTMLInputElement>(container, 'User')!
    setInputValue(addUserInput, 'JDE')
    await settle()
    findButton(container, 'Add user')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([{ op: 'set', path: ['monitorUsers'], value: ['JDE'] }])
    findButton(container, 'Remove user')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([{ op: 'set', path: ['monitorUsers'], value: [] }])

    // Remove schedule clears both scheduleUDOName and scheduleName
    findButton(container, 'Remove schedule')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'clear', path: ['scheduleUDOName'] },
      { op: 'clear', path: ['scheduleName'] },
    ])

    // Final native invariants: monitoringLevel untouched, zero serviceRequestSteps, zero flat shadow keys
    const finalNative = emitted.at(-1)!.next
    expect(finalNative['monitoringLevel']).toEqual(['ORCH_DETAIL'])
    expect(finalNative['vendorNotificationTag']).toBe('keep-me')
    expect(Object.hasOwn(finalNative, 'serviceRequestSteps')).toBe(false)
    expect(Object.hasOwn(finalNative, 'subject')).toBe(false)
    expect(Object.hasOwn(finalNative, 'body')).toBe(false)
    expect(Object.hasOwn(finalNative, 'shortcutApp')).toBe(false)
    expect(emitted.flatMap((e) => e.patches).some((p) => p.path[0] === 'monitoringLevel')).toBe(
      false,
    )
    expect(emitted.flatMap((e) => e.patches).some((p) => p.path[0] === 'serviceRequestSteps')).toBe(
      false,
    )

    // 8. Aliased NTF_InventoryShortage edits subject/body/shortcutApp/shortcutForm in place via FamilySchema
    const aliasedEmitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> =
      []
    const { container: aContainer, settle: aSettle } = mount(
      <NotificationHarness
        initial={aliasedInventoryShortageFixture()}
        onPatches={(patches, next) => aliasedEmitted.push({ patches, next })}
      />,
    )

    setInputValue(findControlByLabel<HTMLInputElement>(aContainer, 'Subject')!, 'Shortage Alert v2')
    await aSettle()
    expect(aliasedEmitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['subject'], value: 'Shortage Alert v2' },
    ])

    setInputValue(
      findControlByLabel<HTMLTextAreaElement>(aContainer, 'Message body')!,
      'Updated shortage body',
    )
    await aSettle()
    expect(aliasedEmitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['body'], value: 'Updated shortage body' },
    ])

    setInputValue(findControlByLabel<HTMLInputElement>(aContainer, 'Application')!, 'P4114')
    await aSettle()
    expect(aliasedEmitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['shortcutApp'], value: 'P4114' },
    ])

    setInputValue(findControlByLabel<HTMLInputElement>(aContainer, 'Form')!, 'W4114A')
    await aSettle()
    expect(aliasedEmitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['shortcutForm'], value: 'W4114A' },
    ])

    setInputValue(findControlByLabel<HTMLInputElement>(aContainer, 'Version')!, 'ZJDE0003')
    await aSettle()
    expect(aliasedEmitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['shortcutVersion'], value: 'ZJDE0003' },
    ])

    const finalAliased = aliasedEmitted.at(-1)!.next
    expect(Object.hasOwn(finalAliased, 'messageSubject')).toBe(false)
    expect(Object.hasOwn(finalAliased, 'messageBody')).toBe(false)
    expect(Object.hasOwn(finalAliased, 'shortcut')).toBe(false)
    expect(Object.hasOwn(finalAliased, 'serviceRequestSteps')).toBe(false)
    expect(Object.hasOwn(finalAliased, 'monitoringLevel')).toBe(false)
  })

  it('AT3: shows Schedule info Banner (Attaching a schedule does not start a job / Start and stop scheduled jobs in Scheduler) and invokes guarded Send a test to me callback with honest status and error handling', async () => {
    let resolveTest!: (msg: string) => void
    const onSendTest = vi.fn<() => Promise<string>>(
      () =>
        new Promise<string>((resolve) => {
          resolveTest = resolve
        }),
    )

    const { container, settle } = mount(
      <NotificationHarness
        initial={nativeNotificationFixture()}
        environment="JDV920"
        onSendTest={onSendTest}
      />,
    )

    // Schedule section expanded displays the info Banner with headline and guidance
    const schBody = container.querySelector<HTMLElement>('#ntf-sec-schedule-body')!
    expect(schBody).not.toBeNull()
    expect(schBody.hidden).toBe(false)
    expect(schBody.textContent).toContain('Attaching a schedule does not start a job')
    expect(schBody.textContent).toContain('Start and stop scheduled jobs in Scheduler')

    // Send a test to me invokes guarded callback and shows loading -> success feedback
    const testBtn = findButton(container, 'Send a test to me')!
    expect(testBtn).toBeDefined()
    testBtn.click()
    await settle()
    expect(onSendTest).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('Sending test')

    resolveTest('Test notification sent to you')
    await settle()
    expect(container.textContent).toContain('Test notification sent to you')

    // Failure reaches the user honestly (never swallowed)
    const failingTest = vi.fn<() => Promise<void>>().mockRejectedValue(new Error('AIS rejected'))
    const { container: failContainer, settle: failSettle } = mount(
      <NotificationHarness initial={nativeNotificationFixture()} onSendTest={failingTest} />,
    )
    findButton(failContainer, 'Send a test to me')!.click()
    await failSettle()
    expect(failingTest).toHaveBeenCalledTimes(1)
    expect(failContainer.textContent).toContain("Couldn't send a test notification")
    expect(failContainer.textContent).toContain('AIS rejected')

    // Omitted callback reports disconnected status honestly rather than silently doing nothing
    const { container: discContainer, settle: discSettle } = mount(
      <NotificationHarness initial={nativeNotificationFixture()} />,
    )
    findButton(discContainer, 'Send a test to me')!.click()
    await discSettle()
    expect(discContainer.textContent).toContain("Test delivery isn't connected")
  })

  it('AT4: omits zero-count summaries (no 0 inputs) and hides Open component when no Rule is bound on an empty Notification, and enforces readOnly mode', async () => {
    const onOpenComponent = vi.fn<(item: UdoCatalogItem) => void>()
    const { container } = mount(
      <NotificationHarness initial={{}} onOpenComponent={onOpenComponent} />,
    )

    // Zero-count summaries are omitted on every section header
    const sectionButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        '[data-notification-editor] > div > button[aria-controls]',
      ),
    )
    expect(sectionButtons).toHaveLength(6)
    for (const btn of sectionButtons) {
      const spans = Array.from(btn.querySelectorAll('span'))
      expect(spans).toHaveLength(1)
    }
    expect(container.textContent).not.toMatch(/\b0 (?:inputs|actions|values)\b/i)

    // Empty Inputs guidance
    expect(container.querySelector('#ntf-sec-inputs-body')?.textContent).toContain(
      'This notification takes no inputs',
    )

    // Open component is hidden when no Rule is bound even though onOpenComponent is supplied
    expect(findButton(container, 'Open component')).toBeUndefined()

    // Read-only enforcement with Reserve banner
    const onReserve = vi.fn()
    const onPatches = vi.fn()
    const { container: roContainer } = mount(
      <NotificationHarness
        initial={nativeNotificationFixture()}
        readOnly
        canReserve
        onReserve={onReserve}
        onOpenComponent={onOpenComponent}
        onPatches={onPatches}
      />,
    )
    const notices = roContainer.querySelector<HTMLElement>('[data-editor-band="notices"]')!
    expect(notices.textContent).toContain('Reserve this component to make changes')
    findButton(notices, 'Reserve')!.click()
    expect(onReserve).toHaveBeenCalledTimes(1)

    expect(findSwitchByLabel(roContainer, 'Run once for each subscriber')!.disabled).toBe(true)
    expect(findSwitchByLabel(roContainer, 'Let subscribers change the inputs')!.disabled).toBe(true)
    expect(findControlByLabel<HTMLInputElement>(roContainer, 'Subject')!.disabled).toBe(true)
    expect(findControlByLabel<HTMLTextAreaElement>(roContainer, 'Message body')!.disabled).toBe(
      true,
    )
    expect(findSwitchByLabel(roContainer, 'Attach files to the email')!.disabled).toBe(true)
    expect(
      findSwitchByLabel(roContainer, 'Start monitoring as soon as this is saved')!.disabled,
    ).toBe(true)
    expect(findButton(roContainer, 'Add input')).toBeUndefined()
    expect(findButton(roContainer, 'Remove input')).toBeUndefined()
    expect(findButton(roContainer, 'Remove schedule')).toBeUndefined()

    // Bound Rule still exposes Open component in read-only mode
    expect(findButton(roContainer, 'Open component')).toBeDefined()
    expect(onPatches).not.toHaveBeenCalled()

    // Without reserve permission, Reserve button is omitted
    const { container: noResContainer } = mount(
      <NotificationHarness initial={nativeNotificationFixture()} readOnly canReserve={false} />,
    )
    const noResNotices = noResContainer.querySelector<HTMLElement>('[data-editor-band="notices"]')!
    expect(noResNotices.textContent).toContain('You can view this component but not change it')
    expect(findButton(noResNotices, 'Reserve')).toBeUndefined()
  })
})
