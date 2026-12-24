// @vitest-environment happy-dom
import { createRoot, type Handle, type RemixNode } from 'remix/component'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'

import { requestRender, type SelectOption, type SelectOptionGroup } from '@tamesystems/rondo-ui'

import { applyWirePatches, readWirePath, type WirePatch } from './graph-ir.ts'
import { MessageEditor, type MessageEditorProps } from './message-editor.tsx'

// happy-dom cannot parse `@layer` rules inserted by Remix `css()`.
CSSStyleSheet.prototype.insertRule = () => 0

const MSG_EXT = [
  'serviceRequestSteps',
  0,
  'messageRequest',
  'messageDetails',
  'send_message_ext',
] as const

const NOTIFICATION_ROOT_KEYS = [
  'messageSubject',
  'messageBody',
  'oncePerSubscriber',
  'allowSubscriberOverrides',
  'watchlistUDOName',
  'watchlistName',
  'ruleUDOName',
  'ruleName',
  'scheduleUDOName',
  'scheduleName',
  'inputTypes',
  'monitorOnStart',
  'monitorAllEnvironments',
  'monitorEnvironments',
  'monitorAllUsers',
  'monitorUsers',
  'monitoringLevel',
] as const

const ROOT_MESSAGE_SHADOW_KEYS = [
  'subject',
  'body',
  'message_text',
  'msgAsRichText',
  'messageBodyAsRichText',
  'shortcut',
  'shortcutApp',
  'shortcutForm',
  'shortcutVersion',
  'attachments',
  'ddTemplate',
] as const

function sample19MessageFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_Message',
    shortDesc: 'Send alert message',
    serviceRequestSteps: [
      {
        type: 'messageRequest',
        messageRequest: {
          messageDetails: {
            send_message_ext: {
              to: [{ type: 'EMAIL', address: 'ops@example.com' }, 'supervisor@example.com'],
              cc: [{ type: 'AB', value: '4242' }],
              bcc: [{ recipientType: 'USER', user: 'JDE' }],
              subject: 'Ship Confirmation',
              message_text: 'Order ${OrderNo} shipped.',
              msgAsRichText: false,
              shortcut: {
                application: 'P4210',
                form_name: 'W4210E',
                version: 'ZJDE0001',
                formInterconnect: {
                  formInputs: [
                    { id: '1', value: '${OrderNo}' },
                    { id: '2', value: 'SO' },
                  ],
                },
              },
              attachments: [
                { name: 'PackingSlip.pdf', value: 'SlipFile', type: 'application/pdf' },
              ],
              vendorExtTag: 'keep-me',
            },
          },
        },
      },
    ],
  }
}

function flatMessageFixture(): Record<string, unknown> {
  return {
    name: 'SREQ_FlatMessage',
    subject: 'Flat Subj',
    body: 'Flat Body',
    shortcutApp: 'P4210',
  }
}

const VALUE_GROUPS: readonly SelectOptionGroup[] = [
  {
    label: 'Inputs',
    options: [
      { value: 'OrderNo', label: 'OrderNo (String)' },
      { value: 'CustomerName', label: 'CustomerName (String)' },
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
  readonly valueOptions?: readonly SelectOptionGroup[] | undefined
  readonly applicationOptions?: readonly SelectOption[] | undefined
  readonly formOptions?: readonly SelectOption[] | undefined
  readonly versionOptions?: readonly SelectOption[] | undefined
  readonly templateOptions?: readonly SelectOption[] | undefined
  readonly onPatches?:
    | ((patches: readonly WirePatch[], nextSnapshot: Record<string, unknown>) => void)
    | undefined
}

function MessageHarness(handle: Handle<HarnessProps>) {
  let snapshot = handle.props.initial
  return () => {
    const p = handle.props
    const props: MessageEditorProps = {
      rawSnapshot: snapshot,
      readOnly: p.readOnly,
      canReserve: p.canReserve,
      onReserve: p.onReserve,
      valueOptions: p.valueOptions,
      applicationOptions: p.applicationOptions,
      formOptions: p.formOptions,
      versionOptions: p.versionOptions,
      templateOptions: p.templateOptions,
      onPatchWire: (patches) => {
        snapshot = applyWirePatches(snapshot, patches)
        p.onPatches?.(patches, snapshot)
        requestRender(handle)
      },
    }
    return <MessageEditor {...props} />
  }
}

function assertNoNotificationRootKeys(doc: Readonly<Record<string, unknown>>): void {
  for (const key of NOTIFICATION_ROOT_KEYS) {
    expect(Object.hasOwn(doc, key), `unexpected notification root key ${key}`).toBe(false)
  }
}

function assertNoRootMessageShadowKeys(doc: Readonly<Record<string, unknown>>): void {
  for (const key of ROOT_MESSAGE_SHADOW_KEYS) {
    expect(Object.hasOwn(doc, key), `unexpected root message shadow key ${key}`).toBe(false)
  }
}

describe('op1-b6b-1-message-editor', () => {
  it('AT1: renders Sample 19 native Message with read-only Recipients (Kept as saved, zero edit controls) and sections in §6.7 order without nested boxes', async () => {
    const { container, settle } = mount(
      <MessageHarness initial={sample19MessageFixture()} valueOptions={VALUE_GROUPS} />,
    )

    // Surface renders without nested boxes or card wrappers
    const surface = container.querySelector<HTMLElement>('[data-component-editor-surface]')
    expect(surface).not.toBeNull()
    expect(container.querySelector('[data-section-card]')).toBeNull()

    // Five §1.3 sections render in exact §6.7 order
    const sectionButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        '[data-message-editor] > div > button[aria-controls]',
      ),
    )
    const sectionIds = sectionButtons.map((b) => b.getAttribute('aria-controls'))
    expect(sectionIds).toEqual([
      'message-sec-recipients-body',
      'message-sec-subject-body',
      'message-sec-message-body',
      'message-sec-shortcut-body',
      'message-sec-attachments-body',
    ])
    const sectionTitles = sectionButtons.map((b) => b.querySelector('span')?.textContent?.trim())
    expect(sectionTitles).toEqual([
      'Recipients',
      'Subject',
      'Message',
      'Link to an application',
      'Attachments',
    ])

    // Recipients section displays To / Cc / Bcc read-only with Kept as saved note and ZERO edit controls
    const recipBody = container.querySelector<HTMLElement>('#message-sec-recipients-body')
    expect(recipBody).not.toBeNull()
    expect(recipBody!.textContent).toContain('Kept as saved')
    expect(recipBody!.textContent).toContain('To')
    expect(recipBody!.textContent).toContain('ops@example.com')
    expect(recipBody!.textContent).toContain('EMAIL')
    expect(recipBody!.textContent).toContain('supervisor@example.com')
    expect(recipBody!.textContent).toContain('Cc')
    expect(recipBody!.textContent).toContain('4242')
    expect(recipBody!.textContent).toContain('AB')
    expect(recipBody!.textContent).toContain('Bcc')
    expect(recipBody!.textContent).toContain('JDE')
    expect(recipBody!.textContent).toContain('USER')
    expect(recipBody!.querySelectorAll('input, select, textarea, button')).toHaveLength(0)

    // Subject, Message (rows=6), Link to an application, Attachments, and KeptAsSavedSection
    const subjectInput = findControlByLabel<HTMLInputElement>(container, 'Subject')
    expect(subjectInput?.value).toBe('Ship Confirmation')
    const bodyArea = findControlByLabel<HTMLTextAreaElement>(container, 'Message body')
    expect(bodyArea?.value).toBe('Order ${OrderNo} shipped.')
    expect(Number(bodyArea?.getAttribute('rows'))).toBe(6)
    expect(findControlByLabel<HTMLInputElement>(container, 'Application')?.value).toBe('P4210')
    expect(findControlByLabel<HTMLInputElement>(container, 'Form')?.value).toBe('W4210E')
    expect(findControlByLabel<HTMLInputElement>(container, 'Version')?.value).toBe('ZJDE0001')

    const attBody = container.querySelector<HTMLElement>('#message-sec-attachments-body')
    expect(attBody?.textContent).toContain('PackingSlip.pdf')

    // Band 5 renders KeptAsSavedSection with unverified/extra keys
    const keptBand = container.querySelector<HTMLElement>(
      '[aria-label="Can\'t be changed in Rondo. Saved to JD Edwards as it is."]',
    )
    expect(keptBand).not.toBeNull()

    // Section disclosures toggle cleanly
    expect(sectionButtons[0]!.getAttribute('aria-expanded')).toBe('true')
    sectionButtons[0]!.click()
    await settle()
    expect(sectionButtons[0]!.getAttribute('aria-expanded')).toBe('false')
    sectionButtons[0]!.click()
    await settle()
    expect(sectionButtons[0]!.getAttribute('aria-expanded')).toBe('true')

    // Empty message renders no zero-count noise
    const { container: emptyContainer } = mount(<MessageHarness initial={{}} />)
    expect(emptyContainer.textContent).not.toMatch(/\b0 (?:recipients|values|attachments)\b/i)
  })

  it('AT2: emits surgical send_message_ext.* WirePatch[] for Subject, Insert a value, Message modes/body, Link to an application, Values to pass, and Attachments while leaving to/cc/bcc untouched and writing zero Notification root keys', async () => {
    const initial = sample19MessageFixture()
    const origTo = readWirePath(initial, [...MSG_EXT, 'to']).value
    const origCc = readWirePath(initial, [...MSG_EXT, 'cc']).value
    const origBcc = readWirePath(initial, [...MSG_EXT, 'bcc']).value
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []

    const { container, settle } = mount(
      <MessageHarness
        initial={initial}
        valueOptions={VALUE_GROUPS}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    // 1. Edit Subject
    const subjectInput = findControlByLabel<HTMLInputElement>(container, 'Subject')!
    setInputValue(subjectInput, 'Order Ready')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: [...MSG_EXT, 'subject'], value: 'Order Ready' },
    ])

    // 2. Insert a value into Subject via Insert a value Select
    const insertSelect = container.querySelector<HTMLSelectElement>('#message-subject-insert')!
    expect(insertSelect).not.toBeNull()
    expect(insertSelect.options[0]?.textContent?.trim()).toBe('Insert a value')
    setSelectValue(insertSelect, 'CustomerName')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: [...MSG_EXT, 'subject'], value: 'Order Ready${CustomerName}' },
    ])
    expect(findControlByLabel<HTMLInputElement>(container, 'Subject')!.value).toBe(
      'Order Ready${CustomerName}',
    )

    // 3. Switch Message mode to Rich text and edit body text
    findButton(container, 'Rich text')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: [...MSG_EXT, 'msgAsRichText'], value: true },
    ])
    expect(findButton(container, 'Rich text')?.getAttribute('aria-pressed')).toBe('true')

    const bodyArea = findControlByLabel<HTMLTextAreaElement>(container, 'Message body')!
    setInputValue(bodyArea, '<b>Order shipped</b>')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: [...MSG_EXT, 'message_text'], value: '<b>Order shipped</b>' },
    ])

    // 4. Switch Message mode to Template and set template name, then back to Plain text
    findButton(container, 'Template')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: [...MSG_EXT, 'msgAsRichText'], value: false },
      { op: 'set', path: [...MSG_EXT, 'ddTemplate'], value: '' },
    ])
    const templateInput = findControlByLabel<HTMLInputElement>(container, 'Template')!
    expect(templateInput).toBeDefined()
    setInputValue(templateInput, 'LM_CONFIRM')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: [...MSG_EXT, 'ddTemplate'], value: 'LM_CONFIRM' },
    ])

    findButton(container, 'Plain text')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([{ op: 'clear', path: [...MSG_EXT, 'ddTemplate'] }])
    expect(findControlByLabel<HTMLTextAreaElement>(container, 'Message body')).toBeDefined()

    // 5. Edit Link to an application (application, form_name, version)
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Application')!, 'P4310')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: [...MSG_EXT, 'shortcut', 'application'], value: 'P4310' },
    ])
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Form')!, 'W4310A')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: [...MSG_EXT, 'shortcut', 'form_name'], value: 'W4310A' },
    ])
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Version')!, 'ZJDE0002')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: [...MSG_EXT, 'shortcut', 'version'], value: 'ZJDE0002' },
    ])

    // 6. Add, edit, and remove Values to pass (shortcut.formInterconnect.formInputs[])
    findButton(container, 'Add value')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'insert',
        path: [...MSG_EXT, 'shortcut', 'formInterconnect', 'formInputs'],
        index: 2,
        value: { id: '', value: '' },
      },
    ])
    const newIdInput = container.querySelector<HTMLInputElement>('#message-shortcut-in-id-2')!
    const newValInput = container.querySelector<HTMLInputElement>('#message-shortcut-in-val-2')!
    setInputValue(newIdInput, '3')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: [...MSG_EXT, 'shortcut', 'formInterconnect', 'formInputs', 2, 'id'],
        value: '3',
      },
    ])
    setInputValue(newValInput, '${Co}')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'set',
        path: [...MSG_EXT, 'shortcut', 'formInterconnect', 'formInputs', 2, 'value'],
        value: '${Co}',
      },
    ])

    const removeValBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove value"]'),
    )
    expect(removeValBtns).toHaveLength(3)
    removeValBtns[1]!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'delete',
        path: [...MSG_EXT, 'shortcut', 'formInterconnect', 'formInputs'],
        index: 1,
      },
    ])

    // 7. Add and remove Attachments
    const attNameInput = findControlByLabel<HTMLInputElement>(container, 'Attachment name')!
    const attValInput = findControlByLabel<HTMLInputElement>(container, 'Attachment value')!
    setInputValue(attNameInput, 'Invoice.pdf')
    setInputValue(attValInput, 'InvVar')
    await settle()
    findButton(container, 'Add attachment')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      {
        op: 'insert',
        path: [...MSG_EXT, 'attachments'],
        index: 1,
        value: { name: 'Invoice.pdf', value: 'InvVar' },
      },
    ])

    const removeAttBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove attachment"]'),
    )
    expect(removeAttBtns).toHaveLength(2)
    removeAttBtns[0]!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'delete', path: [...MSG_EXT, 'attachments'], index: 0 },
    ])

    // Final snapshot invariants: recipients untouched, vendor key preserved, zero Notification/shadow root keys
    const finalDoc = emitted.at(-1)!.next
    expect(readWirePath(finalDoc, [...MSG_EXT, 'to']).value).toEqual(origTo)
    expect(readWirePath(finalDoc, [...MSG_EXT, 'cc']).value).toEqual(origCc)
    expect(readWirePath(finalDoc, [...MSG_EXT, 'bcc']).value).toEqual(origBcc)
    expect(readWirePath(finalDoc, [...MSG_EXT, 'vendorExtTag']).value).toBe('keep-me')
    assertNoNotificationRootKeys(finalDoc)
    assertNoRootMessageShadowKeys(finalDoc)

    // 8. LookupField selection works when applicationOptions are provided
    const lookupEmitted: WirePatch[][] = []
    const { container: lkContainer, settle: lkSettle } = mount(
      <MessageHarness
        initial={sample19MessageFixture()}
        applicationOptions={[
          { value: 'P4210', label: 'Sales Order Entry' },
          { value: 'P4310', label: 'Purchase Orders' },
        ]}
        onPatches={(patches) => lookupEmitted.push([...patches])}
      />,
    )
    const appCombo = findControlByLabel<HTMLInputElement>(lkContainer, 'Application')!
    expect(appCombo.getAttribute('role')).toBe('combobox')
    appCombo.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await lkSettle()
    const poOption = Array.from(
      lkContainer.querySelectorAll<HTMLButtonElement>('[role="option"]'),
    ).find((o) => (o.textContent ?? '').includes('Purchase Orders'))
    expect(poOption).toBeDefined()
    poOption!.click()
    await lkSettle()
    expect(lookupEmitted.at(-1)).toEqual([
      { op: 'set', path: [...MSG_EXT, 'shortcut', 'application'], value: 'P4310' },
    ])
  })

  it('AT3: renders and edits a flat Message fixture via FamilySchema-resolved flat paths without fabricating serviceRequestSteps', async () => {
    const emitted: Array<{ patches: readonly WirePatch[]; next: Record<string, unknown> }> = []
    const { container, settle } = mount(
      <MessageHarness
        initial={flatMessageFixture()}
        valueOptions={VALUE_GROUPS}
        onPatches={(patches, next) => emitted.push({ patches, next })}
      />,
    )

    expect(findControlByLabel<HTMLInputElement>(container, 'Subject')?.value).toBe('Flat Subj')
    expect(findControlByLabel<HTMLTextAreaElement>(container, 'Message body')?.value).toBe(
      'Flat Body',
    )
    expect(findControlByLabel<HTMLInputElement>(container, 'Application')?.value).toBe('P4210')

    // Edit Subject and Body -> flat paths ['subject'] and ['body']
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Subject')!, 'Updated Flat Subj')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['subject'], value: 'Updated Flat Subj' },
    ])

    setInputValue(
      findControlByLabel<HTMLTextAreaElement>(container, 'Message body')!,
      'Updated Flat Body',
    )
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['body'], value: 'Updated Flat Body' },
    ])

    // Edit Application, Form, Version -> flat paths ['shortcutApp'], ['shortcutForm'], ['shortcutVersion']
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Application')!, 'P4310')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([{ op: 'set', path: ['shortcutApp'], value: 'P4310' }])
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Form')!, 'W4310A')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['shortcutForm'], value: 'W4310A' },
    ])
    setInputValue(findControlByLabel<HTMLInputElement>(container, 'Version')!, 'ZJDE0001')
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'set', path: ['shortcutVersion'], value: 'ZJDE0001' },
    ])

    // Switch mode and add an attachment -> still no serviceRequestSteps fabricated
    findButton(container, 'Rich text')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([{ op: 'set', path: ['msgAsRichText'], value: true }])

    findButton(container, 'Add attachment')!.click()
    await settle()
    expect(emitted.at(-1)!.patches).toEqual([
      { op: 'insert', path: ['attachments'], index: 0, value: { name: '', value: '' } },
    ])

    const finalDoc = emitted.at(-1)!.next
    expect(Object.hasOwn(finalDoc, 'serviceRequestSteps')).toBe(false)
    assertNoNotificationRootKeys(finalDoc)
  })

  it('AT4: shows renderEditorReadOnlyBanner in Band 1 and disables or hides all edit, add, and remove controls when readOnly is true', async () => {
    const onReserve = vi.fn()
    const onPatches = vi.fn()
    const { container, settle } = mount(
      <MessageHarness
        initial={sample19MessageFixture()}
        readOnly
        canReserve
        onReserve={onReserve}
        valueOptions={VALUE_GROUPS}
        onPatches={onPatches}
      />,
    )

    // Band 1 shows renderEditorReadOnlyBanner with Reserve action
    const notices = container.querySelector<HTMLElement>('[data-editor-band="notices"]')
    expect(notices).not.toBeNull()
    expect(notices!.textContent).toContain('Reserve this component to make changes')
    findButton(notices!, 'Reserve')!.click()
    expect(onReserve).toHaveBeenCalledTimes(1)

    // Edit controls are disabled
    expect(findControlByLabel<HTMLInputElement>(container, 'Subject')!.disabled).toBe(true)
    expect(container.querySelector<HTMLSelectElement>('#message-subject-insert')!.disabled).toBe(
      true,
    )
    expect(findButton(container, 'Plain text')!.disabled).toBe(true)
    expect(findButton(container, 'Rich text')!.disabled).toBe(true)
    expect(findButton(container, 'Template')!.disabled).toBe(true)
    expect(findControlByLabel<HTMLTextAreaElement>(container, 'Message body')!.disabled).toBe(true)
    expect(findControlByLabel<HTMLInputElement>(container, 'Application')!.disabled).toBe(true)
    expect(findControlByLabel<HTMLInputElement>(container, 'Form')!.disabled).toBe(true)
    expect(findControlByLabel<HTMLInputElement>(container, 'Version')!.disabled).toBe(true)

    // Add and remove controls are hidden
    expect(findButton(container, 'Add value')).toBeUndefined()
    expect(findButton(container, 'Remove value')).toBeUndefined()
    expect(findButton(container, 'Add attachment')).toBeUndefined()
    expect(findButton(container, 'Remove attachment')).toBeUndefined()
    expect(findControlByLabel<HTMLInputElement>(container, 'Attachment name')).toBeUndefined()
    expect(findControlByLabel<HTMLInputElement>(container, 'Attachment value')).toBeUndefined()

    // Expanding a saved Values to pass row keeps fields readable and disabled
    const firstValRow = findButtonContaining(container, '${OrderNo}')
    expect(firstValRow).toBeDefined()
    firstValRow!.click()
    await settle()
    expect(container.querySelector<HTMLInputElement>('#message-shortcut-in-id-0')!.disabled).toBe(
      true,
    )
    expect(container.querySelector<HTMLInputElement>('#message-shortcut-in-val-0')!.disabled).toBe(
      true,
    )

    // Zero patches emitted
    expect(onPatches).not.toHaveBeenCalled()

    // Without reserve permission, banner hides Reserve action
    const { container: noResContainer } = mount(
      <MessageHarness initial={sample19MessageFixture()} readOnly canReserve={false} />,
    )
    const noResNotices = noResContainer.querySelector<HTMLElement>('[data-editor-band="notices"]')
    expect(noResNotices!.textContent).toContain('You can view this component but not change it')
    expect(findButton(noResNotices!, 'Reserve')).toBeUndefined()
  })
})
