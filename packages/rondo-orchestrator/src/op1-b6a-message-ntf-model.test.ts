import { describe, expect, it } from 'vite-plus/test'

import {
  applyWirePatches,
  diffWireTrees,
  formatWirePath,
  getFamilySchema,
  isWirePathVerified,
  readWirePath,
  schemaFieldPath,
  UNVERIFIED_WIRE_SPELLINGS,
} from './graph-ir.ts'
import {
  patchDeleteMessageAttachment,
  patchDeleteMessageShortcutInput,
  patchDeleteNotificationInput,
  patchInsertMessageAttachment,
  patchInsertMessageShortcutInput,
  patchInsertNotificationInput,
  patchMessageBody,
  patchMessageContentMode,
  patchMessageShortcut,
  patchMessageShortcutInputField,
  patchMessageSubject,
  patchNotificationBody,
  patchNotificationDdTemplate,
  patchNotificationFlag,
  patchNotificationIncludeBinary,
  patchNotificationInputField,
  patchNotificationMonitoringFlag,
  patchNotificationRule,
  patchNotificationSchedule,
  patchNotificationShortcut,
  patchNotificationSubject,
  patchNotificationWatchlist,
  readMessageEditorModel,
  readNotificationEditorModel,
  summarizeNotificationSections,
  type NotificationFlagKey,
  type NotificationMonitoringFlagMap,
} from './message-notification-model.ts'

const MSG_EXT = [
  'serviceRequestSteps',
  0,
  'messageRequest',
  'messageDetails',
  'send_message_ext',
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

function assertNoRootMessageShadowKeys(doc: Readonly<Record<string, unknown>>): void {
  expect(Object.hasOwn(doc, 'subject'), 'unexpected root subject').toBe(false)
  expect(Object.hasOwn(doc, 'body'), 'unexpected root body').toBe(false)
  expect(Object.hasOwn(doc, 'message_text'), 'unexpected root message_text').toBe(false)
  expect(Object.hasOwn(doc, 'msgAsRichText'), 'unexpected root msgAsRichText').toBe(false)
  expect(Object.hasOwn(doc, 'shortcut'), 'unexpected root shortcut').toBe(false)
  expect(Object.hasOwn(doc, 'shortcutApp'), 'unexpected root shortcutApp').toBe(false)
  expect(Object.hasOwn(doc, 'shortcutForm'), 'unexpected root shortcutForm').toBe(false)
  expect(Object.hasOwn(doc, 'shortcutVersion'), 'unexpected root shortcutVersion').toBe(false)
  expect(Object.hasOwn(doc, 'attachments'), 'unexpected root attachments').toBe(false)
  expect(Object.hasOwn(doc, 'ddTemplate'), 'unexpected root ddTemplate').toBe(false)
}

describe('op1-b6a pure separated Message and Notification models with FamilySchema path resolution', () => {
  it('AT1: reads Sample 19 native Message and flat Message via FamilySchema with read-only recipient summaries backed by isWirePathVerified', () => {
    const msgSchema = getFamilySchema('message')
    const sample19 = sample19MessageFixture()
    const view = readMessageEditorModel(sample19)

    expect(view.isFlat).toBe(false)
    expect(view.basePath).toEqual([...MSG_EXT])
    expect(view.subject).toBe('Ship Confirmation')
    expect(view.subjectPath).toEqual([...MSG_EXT, 'subject'])
    expect(view.body).toBe('Order ${OrderNo} shipped.')
    expect(view.bodyPath).toEqual([...MSG_EXT, 'message_text'])
    expect(view.contentMode).toBe('plain')
    expect(view.msgAsRichText).toBe(false)
    expect(view.templateName).toBe('')

    expect(view.shortcut.application).toBe('P4210')
    expect(view.shortcut.formName).toBe('W4210E')
    expect(view.shortcut.version).toBe('ZJDE0001')
    expect(view.shortcut.applicationPath).toEqual([...MSG_EXT, 'shortcut', 'application'])
    expect(view.shortcut.formNamePath).toEqual([...MSG_EXT, 'shortcut', 'form_name'])
    expect(view.shortcut.versionPath).toEqual([...MSG_EXT, 'shortcut', 'version'])
    expect(view.shortcut.inputs).toEqual([
      {
        index: 0,
        rawIndex: 0,
        wirePath: [...MSG_EXT, 'shortcut', 'formInterconnect', 'formInputs', 0],
        id: '1',
        value: '${OrderNo}',
      },
      {
        index: 1,
        rawIndex: 1,
        wirePath: [...MSG_EXT, 'shortcut', 'formInterconnect', 'formInputs', 1],
        id: '2',
        value: 'SO',
      },
    ])

    expect(view.attachments).toEqual([
      {
        index: 0,
        rawIndex: 0,
        wirePath: [...MSG_EXT, 'attachments', 0],
        name: 'PackingSlip.pdf',
        value: 'SlipFile',
        type: 'application/pdf',
      },
    ])

    // Read-only recipient summaries backed directly by UNVERIFIED_WIRE_SPELLINGS / isWirePathVerified
    expect(view.recipients.to).toEqual([
      { bucket: 'to', type: 'EMAIL', value: 'ops@example.com', wirePath: [...MSG_EXT, 'to', 0] },
      { bucket: 'to', type: '', value: 'supervisor@example.com', wirePath: [...MSG_EXT, 'to', 1] },
    ])
    expect(view.recipients.cc).toEqual([
      { bucket: 'cc', type: 'AB', value: '4242', wirePath: [...MSG_EXT, 'cc', 0] },
    ])
    expect(view.recipients.bcc).toEqual([
      { bucket: 'bcc', type: 'USER', value: 'JDE', wirePath: [...MSG_EXT, 'bcc', 0] },
    ])
    expect(view.recipientsEditable).toBe(false)
    expect(view.editableFlags).toEqual({
      subject: true,
      body: true,
      shortcutApp: true,
      shortcutForm: true,
      shortcutVersion: true,
      recipientsTo: false,
      recipientsCc: false,
      recipientsBcc: false,
    })
    for (const bucket of ['to', 'cc', 'bcc'] as const) {
      expect(
        isWirePathVerified(
          'message',
          `serviceRequestSteps[0].messageRequest.messageDetails.send_message_ext.${bucket}`,
        ),
      ).toBe(false)
    }
    expect(UNVERIFIED_WIRE_SPELLINGS.some((s) => s.id === 'message')).toBe(true)

    // Content modes: rich text and template detection
    const richRaw = applyWirePatches(sample19, [
      { op: 'set', path: [...MSG_EXT, 'msgAsRichText'], value: true },
    ])
    expect(readMessageEditorModel(richRaw).contentMode).toBe('rich')

    const tplRaw = applyWirePatches(sample19, [
      { op: 'set', path: [...MSG_EXT, 'ddTemplate'], value: { templateName: 'LM_SHIP' } },
    ])
    const tplView = readMessageEditorModel(tplRaw)
    expect(tplView.contentMode).toBe('template')
    expect(tplView.templateName).toBe('LM_SHIP')

    // Flat Message fixture resolved cleanly via FamilySchema
    const flatRaw = flatMessageFixture()
    expect(
      schemaFieldPath(
        msgSchema.fields.find((f) => f.id === 'subject')!,
        flatRaw,
      ),
    ).toEqual(['subject'])
    expect(
      schemaFieldPath(
        msgSchema.fields.find((f) => f.id === 'body')!,
        flatRaw,
      ),
    ).toEqual(['body'])
    expect(
      schemaFieldPath(
        msgSchema.fields.find((f) => f.id === 'shortcutApp')!,
        flatRaw,
      ),
    ).toEqual(['shortcutApp'])

    const flatView = readMessageEditorModel(flatRaw)
    expect(flatView.isFlat).toBe(true)
    expect(flatView.basePath).toEqual([])
    expect(flatView.subject).toBe('Flat Subj')
    expect(flatView.subjectPath).toEqual(['subject'])
    expect(flatView.body).toBe('Flat Body')
    expect(flatView.bodyPath).toEqual(['body'])
    expect(flatView.shortcut.application).toBe('P4210')
    expect(flatView.shortcut.applicationPath).toEqual(['shortcutApp'])
    expect(flatView.contentMode).toBe('plain')
    expect(flatView.recipientsEditable).toBe(false)
    expect(flatView.editableFlags.subject).toBe(true)
    expect(flatView.editableFlags.body).toBe(true)
    expect(flatView.editableFlags.shortcutApp).toBe(true)
  })

  it('AT2: surgically patches nested Sample 19, flat Message, opaque serviceRequestSteps: [null], and empty {} with zero shadow keys and [] on no-ops', () => {
    // 1. Nested Sample 19 edits patch ONLY send_message_ext.* and keep recipients untouched
    const s19 = sample19MessageFixture()
    const originalTo = readWirePath(s19, [...MSG_EXT, 'to']).value
    const originalCc = readWirePath(s19, [...MSG_EXT, 'cc']).value
    const originalBcc = readWirePath(s19, [...MSG_EXT, 'bcc']).value

    // No-op checks
    expect(patchMessageSubject(s19, 'Ship Confirmation')).toEqual([])
    expect(patchMessageBody(s19, 'Order ${OrderNo} shipped.')).toEqual([])
    expect(patchMessageContentMode(s19, 'plain')).toEqual([])
    expect(
      patchMessageShortcut(s19, {
        application: 'P4210',
        formName: 'W4210E',
        version: 'ZJDE0001',
      }),
    ).toEqual([])
    expect(patchMessageShortcutInputField(s19, 0, 'value', '${OrderNo}')).toEqual([])

    const pSubj = patchMessageSubject(s19, 'Shipment Ready')
    expect(pSubj).toEqual([{ op: 'set', path: [...MSG_EXT, 'subject'], value: 'Shipment Ready' }])
    let cur = applyWirePatches(s19, pSubj)

    const pBody = patchMessageBody(cur, 'Updated body')
    expect(pBody).toEqual([
      { op: 'set', path: [...MSG_EXT, 'message_text'], value: 'Updated body' },
    ])
    cur = applyWirePatches(cur, pBody)

    const pRich = patchMessageContentMode(cur, 'rich')
    expect(pRich).toEqual([{ op: 'set', path: [...MSG_EXT, 'msgAsRichText'], value: true }])
    cur = applyWirePatches(cur, pRich)
    expect(readMessageEditorModel(cur).contentMode).toBe('rich')
    expect(patchMessageContentMode(cur, 'rich')).toEqual([])

    const pTpl = patchMessageContentMode(cur, 'template', 'LM_CONFIRM')
    cur = applyWirePatches(cur, pTpl)
    expect(readMessageEditorModel(cur).contentMode).toBe('template')
    expect(readMessageEditorModel(cur).templateName).toBe('LM_CONFIRM')
    expect(patchMessageContentMode(cur, 'template', 'LM_CONFIRM')).toEqual([])

    const pBackPlain = patchMessageContentMode(cur, 'plain')
    cur = applyWirePatches(cur, pBackPlain)
    expect(readMessageEditorModel(cur).contentMode).toBe('plain')
    expect(readWirePath(cur, [...MSG_EXT, 'ddTemplate']).present).toBe(false)

    const pSc = patchMessageShortcut(cur, {
      application: 'P4310',
      formName: 'W4310A',
      version: 'ZJDE0002',
    })
    expect(pSc).toEqual([
      { op: 'set', path: [...MSG_EXT, 'shortcut', 'application'], value: 'P4310' },
      { op: 'set', path: [...MSG_EXT, 'shortcut', 'form_name'], value: 'W4310A' },
      { op: 'set', path: [...MSG_EXT, 'shortcut', 'version'], value: 'ZJDE0002' },
    ])
    cur = applyWirePatches(cur, pSc)

    // Shortcut interconnect inputs insert, edit, delete
    const pInsIc = patchInsertMessageShortcutInput(cur, { id: '3', value: '${Co}' })
    cur = applyWirePatches(cur, pInsIc)
    expect(readMessageEditorModel(cur).shortcut.inputs).toHaveLength(3)
    expect(readMessageEditorModel(cur).shortcut.inputs[2]?.value).toBe('${Co}')

    const pEditIc = patchMessageShortcutInputField(cur, 2, 'value', '00001')
    expect(pEditIc).toEqual([
      {
        op: 'set',
        path: [...MSG_EXT, 'shortcut', 'formInterconnect', 'formInputs', 2, 'value'],
        value: '00001',
      },
    ])
    cur = applyWirePatches(cur, pEditIc)
    expect(readMessageEditorModel(cur).shortcut.inputs[2]?.value).toBe('00001')

    const pDelIc = patchDeleteMessageShortcutInput(cur, 1)
    cur = applyWirePatches(cur, pDelIc)
    expect(readMessageEditorModel(cur).shortcut.inputs.map((x) => x.id)).toEqual(['1', '3'])

    // Attachments insert & delete
    const pInsAtt = patchInsertMessageAttachment(cur, {
      name: 'Invoice.pdf',
      value: 'InvVar',
      type: 'application/pdf',
    })
    cur = applyWirePatches(cur, pInsAtt)
    expect(readMessageEditorModel(cur).attachments.map((a) => a.name)).toEqual([
      'PackingSlip.pdf',
      'Invoice.pdf',
    ])
    const pDelAtt = patchDeleteMessageAttachment(cur, 0)
    cur = applyWirePatches(cur, pDelAtt)
    expect(readMessageEditorModel(cur).attachments.map((a) => a.name)).toEqual(['Invoice.pdf'])

    assertNoRootMessageShadowKeys(cur)
    expect(readWirePath(cur, [...MSG_EXT, 'to']).value).toEqual(originalTo)
    expect(readWirePath(cur, [...MSG_EXT, 'cc']).value).toEqual(originalCc)
    expect(readWirePath(cur, [...MSG_EXT, 'bcc']).value).toEqual(originalBcc)
    expect(readWirePath(cur, [...MSG_EXT, 'vendorExtTag']).value).toBe('keep-me')

    // 2. Flat Message patches ONLY existing flat paths without fabricating serviceRequestSteps
    const flat = flatMessageFixture()
    expect(patchMessageSubject(flat, 'Flat Subj')).toEqual([])
    expect(patchMessageBody(flat, 'Flat Body')).toEqual([])
    expect(patchMessageShortcut(flat, { application: 'P4210' })).toEqual([])

    const flatSubjP = patchMessageSubject(flat, 'New Flat Subj')
    expect(flatSubjP).toEqual([{ op: 'set', path: ['subject'], value: 'New Flat Subj' }])
    let flatCur = applyWirePatches(flat, flatSubjP)

    const flatBodyP = patchMessageBody(flatCur, 'New Flat Body')
    expect(flatBodyP).toEqual([{ op: 'set', path: ['body'], value: 'New Flat Body' }])
    flatCur = applyWirePatches(flatCur, flatBodyP)

    const flatScP = patchMessageShortcut(flatCur, {
      application: 'P4310',
      formName: 'W4310A',
      version: 'ZJDE0001',
    })
    expect(flatScP).toEqual([
      { op: 'set', path: ['shortcutApp'], value: 'P4310' },
      { op: 'set', path: ['shortcutForm'], value: 'W4310A' },
      { op: 'set', path: ['shortcutVersion'], value: 'ZJDE0001' },
    ])
    flatCur = applyWirePatches(flatCur, flatScP)

    flatCur = applyWirePatches(flatCur, patchMessageContentMode(flatCur, 'rich'))
    flatCur = applyWirePatches(
      flatCur,
      patchInsertMessageAttachment(flatCur, { name: 'Flat.txt', value: 'F1' }),
    )
    expect(Object.hasOwn(flatCur, 'serviceRequestSteps')).toBe(false)
    expect(readMessageEditorModel(flatCur).subject).toBe('New Flat Subj')
    expect(readMessageEditorModel(flatCur).attachments).toHaveLength(1)

    // 3. Opaque serviceRequestSteps: [null] emits [] for every patcher
    const opaque: Record<string, unknown> = { serviceRequestSteps: [null] }
    expect(patchMessageSubject(opaque, 'X')).toEqual([])
    expect(patchMessageBody(opaque, 'Y')).toEqual([])
    expect(patchMessageContentMode(opaque, 'rich')).toEqual([])
    expect(patchMessageShortcut(opaque, { application: 'P4210' })).toEqual([])
    expect(patchInsertMessageShortcutInput(opaque, { id: '1', value: 'V' })).toEqual([])
    expect(patchMessageShortcutInputField(opaque, 0, 'value', 'V')).toEqual([])
    expect(patchDeleteMessageShortcutInput(opaque, 0)).toEqual([])
    expect(patchInsertMessageAttachment(opaque, { name: 'a' })).toEqual([])
    expect(patchDeleteMessageAttachment(opaque, 0)).toEqual([])

    // 4. Empty {} seeds serviceRequestSteps[0] with { type: 'messageRequest' }
    const emptySubjP = patchMessageSubject({}, 'Hello')
    expect(emptySubjP[0]).toEqual({
      op: 'set',
      path: ['serviceRequestSteps', 0, 'type'],
      value: 'messageRequest',
    })
    const seeded = applyWirePatches({}, emptySubjP)
    expect(readWirePath(seeded, ['serviceRequestSteps', 0, 'type']).value).toBe('messageRequest')
    expect(readWirePath(seeded, [...MSG_EXT, 'subject']).value).toBe('Hello')
    assertNoRootMessageShadowKeys(seeded)

    const emptyScP = patchMessageShortcut({}, { application: 'P4210', formName: 'W4210E' })
    expect(
      emptyScP.filter(
        (p) => p.op === 'set' && formatWirePath(p.path) === 'serviceRequestSteps[0].type',
      ),
    ).toHaveLength(1)
    expect(patchMessageContentMode({}, 'plain')).toEqual([])
    expect(patchMessageSubject({}, '')).toEqual([])
    expect(patchMessageBody({}, '')).toEqual([])

    const emptyAttP = patchInsertMessageAttachment({}, { name: 'Spec.pdf', value: 'V' })
    const seededAtt = applyWirePatches({}, emptyAttP)
    expect(readWirePath(seededAtt, ['serviceRequestSteps', 0, 'type']).value).toBe('messageRequest')
    expect(readMessageEditorModel(seededAtt).attachments).toHaveLength(1)

    const emptyIcP = patchInsertMessageShortcutInput({}, { id: '1', value: 'V' })
    const seededIc = applyWirePatches({}, emptyIcP)
    expect(readWirePath(seededIc, ['serviceRequestSteps', 0, 'type']).value).toBe('messageRequest')
    expect(readMessageEditorModel(seededIc).shortcut.inputs).toHaveLength(1)
  })

  it('AT3: reads native Notification and aliased NTF_InventoryShortage via FamilySchema and computes accurate non-zero §6.7 section header summaries', () => {
    const ntfSchema = getFamilySchema('notification')

    // 1. Native Notification
    const nativeRaw = nativeNotificationFixture()
    const view = readNotificationEditorModel(nativeRaw)
    expect(view.isAliased).toBe(false)
    expect(view.notificationType).toBe('WATCHLIST')
    expect(view.oncePerSubscriber).toBe(true)
    expect(view.allowSubscriberOverrides).toBe(false)
    expect(view.subject).toBe(
      'Backorder Alert — Warehouse Threshold Exceeded for High Priority Branch/Plant Orders',
    )
    expect(view.subjectPath).toEqual(['messageSubject'])
    expect(view.body).toBe('Threshold reached for ${Item}.')
    expect(view.bodyPath).toEqual(['messageBody'])
    expect(view.watchlistUDOName).toBe('WL_BACKORDER')
    expect(view.watchlistName).toBe('Open Backorders')
    expect(view.ruleUDOName).toBe('RULE_HIGH_PRIORITY')
    expect(view.ruleName).toBe('High Priority Check')
    expect(view.scheduleUDOName).toBe('SCH_HOURLY')
    expect(view.scheduleName).toBe('Every 1 hour')
    expect(view.shortcut).toEqual({
      application: 'P4210',
      formName: 'W4210E',
      version: 'ZJDE0001',
      applicationPath: ['shortcut', 'application'],
      formNamePath: ['shortcut', 'form_name'],
      versionPath: ['shortcut', 'version'],
    })
    expect(view.ddTemplateName).toBe('LM0001')
    expect(view.ddTemplateShape).toBe('object')
    expect(view.ddTemplateParameters).toHaveLength(1)
    expect(view.includeBinaryInEmail).toBe(true)
    expect(view.moreActions).toHaveLength(1)
    expect(view.inputs).toEqual([
      {
        index: 0,
        rawIndex: 0,
        wirePath: ['inputTypes', 0],
        name: 'Item',
        displayName: 'Item Number',
        type: 'String',
        required: true,
        defaultValue: '210',
        useBlankDefault: false,
      },
      {
        index: 1,
        rawIndex: 1,
        wirePath: ['inputTypes', 1],
        name: 'ShipDate',
        displayName: '',
        type: 'Date - MM/dd/yyyy',
        required: false,
        defaultValue: '',
        useBlankDefault: undefined,
      },
    ])
    expect(view.monitorOnStart).toBe(true)
    expect(view.monitorAllEnvironments).toBe(false)
    expect(view.monitorEnvironments).toEqual(['JDV920'])
    expect(view.monitorAllUsers).toBe(true)
    expect(view.monitorUsers).toEqual([])
    expect(view.monitoringLevel).toEqual(['ORCH_DETAIL'])
    expect(view.monitoringLevelEditable).toBe(false)
    expect(view.editableFlags.monitoringLevel).toBe(false)
    expect(isWirePathVerified('orchestration', 'monitoringLevel')).toBe(false)
    expect(isWirePathVerified('notification', 'monitoringLevel')).toBe(false)

    const summaries = summarizeNotificationSections(view)
    expect(summaries.inputs).toBe('2')
    expect(summaries.watchlist).toBe('Open Backorders')
    expect(summaries.rule).toBe('High Priority Check')
    expect(summaries.message.endsWith('…')).toBe(true)
    expect(summaries.message.length).toBeLessThanOrEqual(48)
    expect(summaries.message.startsWith('Backorder Alert')).toBe(true)
    expect(summaries.schedule).toBe('Every 1 hour')
    expect(summaries.monitoring).toBe('Monitored')

    // 2. Aliased NTF_InventoryShortage resolved through FamilySchema
    const aliasedRaw = aliasedInventoryShortageFixture()
    expect(
      schemaFieldPath(
        ntfSchema.fields.find((f) => f.id === 'subject')!,
        aliasedRaw,
      ),
    ).toEqual(['subject'])
    expect(
      schemaFieldPath(
        ntfSchema.fields.find((f) => f.id === 'body')!,
        aliasedRaw,
      ),
    ).toEqual(['body'])
    expect(
      schemaFieldPath(
        ntfSchema.fields.find((f) => f.id === 'shortcutApp')!,
        aliasedRaw,
      ),
    ).toEqual(['shortcutApp'])
    expect(
      schemaFieldPath(
        ntfSchema.fields.find((f) => f.id === 'shortcutForm')!,
        aliasedRaw,
      ),
    ).toEqual(['shortcutForm'])

    const aliasedView = readNotificationEditorModel(aliasedRaw)
    expect(aliasedView.isAliased).toBe(true)
    expect(aliasedView.subject).toBe('Inventory Shortage / Lot Hold Alert — ${Item}')
    expect(aliasedView.subjectPath).toEqual(['subject'])
    expect(aliasedView.body).toContain('Transfer request blocked')
    expect(aliasedView.bodyPath).toEqual(['body'])
    expect(aliasedView.shortcut.application).toBe('P4113')
    expect(aliasedView.shortcut.formName).toBe('W4113A')
    expect(aliasedView.shortcut.applicationPath).toEqual(['shortcutApp'])
    expect(aliasedView.shortcut.formNamePath).toEqual(['shortcutForm'])
    expect(aliasedView.shortcut.versionPath).toEqual(['shortcutVersion'])
    expect(aliasedView.monitoringLevelEditable).toBe(false)

    // Non-zero summary rules: empty sections are empty strings (never "0")
    const aliasedSum = summarizeNotificationSections(aliasedView)
    expect(aliasedSum).toEqual({
      inputs: '',
      watchlist: '',
      rule: '',
      message: 'Inventory Shortage / Lot Hold Alert — ${Item}',
      schedule: '',
      monitoring: '',
    })

    const emptySum = summarizeNotificationSections(readNotificationEditorModel({}))
    expect(emptySum).toEqual({
      inputs: '',
      watchlist: '',
      rule: '',
      message: '',
      schedule: '',
      monitoring: '',
    })
  })

  it('AT4: surgically patches native Notification and aliased NTF_InventoryShortage in place without shadow keys, never writes serviceRequestSteps or monitoringLevel, and emits [] on no-ops', () => {
    // 1. Native Notification edits
    const native = nativeNotificationFixture()

    // No-op checks
    expect(patchNotificationFlag(native, 'oncePerSubscriber', true)).toEqual([])
    expect(patchNotificationFlag(native, 'allowSubscriberOverrides', false)).toEqual([])
    expect(
      patchNotificationSubject(
        native,
        'Backorder Alert — Warehouse Threshold Exceeded for High Priority Branch/Plant Orders',
      ),
    ).toEqual([])
    expect(patchNotificationBody(native, 'Threshold reached for ${Item}.')).toEqual([])
    expect(patchNotificationWatchlist(native, 'WL_BACKORDER', 'Open Backorders')).toEqual([])
    expect(patchNotificationRule(native, 'RULE_HIGH_PRIORITY', 'High Priority Check')).toEqual([])
    expect(patchNotificationSchedule(native, 'SCH_HOURLY', 'Every 1 hour')).toEqual([])
    expect(
      patchNotificationShortcut(native, {
        application: 'P4210',
        formName: 'W4210E',
        version: 'ZJDE0001',
      }),
    ).toEqual([])
    expect(patchNotificationIncludeBinary(native, true)).toEqual([])
    expect(patchNotificationDdTemplate(native, 'LM0001')).toEqual([])
    expect(patchNotificationInputField(native, 0, 'name', 'Item')).toEqual([])
    expect(patchNotificationMonitoringFlag(native, 'monitorOnStart', true)).toEqual([])

    let cur = applyWirePatches(native, [
      ...patchNotificationFlag(native, 'oncePerSubscriber', false),
      ...patchNotificationFlag(native, 'allowSubscriberOverrides', true),
    ])
    expect(cur['oncePerSubscriber']).toBe(false)
    expect(cur['allowSubscriberOverrides']).toBe(true)

    const pSubj = patchNotificationSubject(cur, 'Short Alert')
    expect(pSubj).toEqual([{ op: 'set', path: ['messageSubject'], value: 'Short Alert' }])
    cur = applyWirePatches(cur, pSubj)

    const pBody = patchNotificationBody(cur, 'Updated body')
    expect(pBody).toEqual([{ op: 'set', path: ['messageBody'], value: 'Updated body' }])
    cur = applyWirePatches(cur, pBody)

    cur = applyWirePatches(cur, patchNotificationWatchlist(cur, 'WL_NEW', 'New Watchlist'))
    expect(cur['watchlistUDOName']).toBe('WL_NEW')
    expect(cur['watchlistName']).toBe('New Watchlist')

    cur = applyWirePatches(cur, patchNotificationRule(cur, 'RULE_NEW', 'New Rule'))
    expect(cur['ruleUDOName']).toBe('RULE_NEW')
    expect(cur['ruleName']).toBe('New Rule')

    cur = applyWirePatches(cur, patchNotificationSchedule(cur, 'SCH_DAILY', 'Every day'))
    expect(cur['scheduleUDOName']).toBe('SCH_DAILY')
    expect(cur['scheduleName']).toBe('Every day')

    const pSc = patchNotificationShortcut(cur, {
      application: 'P4113',
      formName: 'W4113A',
      version: 'ZJDE0002',
    })
    expect(pSc).toEqual([
      { op: 'set', path: ['shortcut', 'application'], value: 'P4113' },
      { op: 'set', path: ['shortcut', 'form_name'], value: 'W4113A' },
      { op: 'set', path: ['shortcut', 'version'], value: 'ZJDE0002' },
    ])
    cur = applyWirePatches(cur, pSc)

    const pBin = patchNotificationIncludeBinary(cur, false)
    expect(pBin).toEqual([
      { op: 'set', path: ['attachments', 'includeBinaryInEmail'], value: false },
    ])
    cur = applyWirePatches(cur, pBin)
    expect(readWirePath(cur, ['attachments', 'extraAttachFlag']).value).toBe('keep')

    // Object ddTemplate preserves sibling parameter[] while updating templateName
    const pTpl = patchNotificationDdTemplate(cur, 'LM0002')
    expect(pTpl).toEqual([{ op: 'set', path: ['ddTemplate', 'templateName'], value: 'LM0002' }])
    cur = applyWirePatches(cur, pTpl)
    expect(readWirePath(cur, ['ddTemplate', 'parameter']).value).toEqual([
      { id: '1', value: 'Item' },
    ])

    // Inputs insert, edit, delete
    cur = applyWirePatches(cur, patchInsertNotificationInput(cur, { type: 'Numeric' }))
    expect(readNotificationEditorModel(cur).inputs).toHaveLength(3)
    expect(readNotificationEditorModel(cur).inputs[2]?.name).toBe('Input_1')
    cur = applyWirePatches(cur, patchNotificationInputField(cur, 2, 'defaultValue', '42'))
    expect(readNotificationEditorModel(cur).inputs[2]?.defaultValue).toBe('42')
    cur = applyWirePatches(cur, patchDeleteNotificationInput(cur, 1))
    expect(readNotificationEditorModel(cur).inputs.map((i) => i.name)).toEqual(['Item', 'Input_1'])

    // Monitoring verified flags only; monitoringLevel untouched and rejected even if forced
    cur = applyWirePatches(cur, [
      ...patchNotificationMonitoringFlag(cur, 'monitorOnStart', false),
      ...patchNotificationMonitoringFlag(cur, 'monitorAllEnvironments', true),
      ...patchNotificationMonitoringFlag(cur, 'monitorAllUsers', false),
      ...patchNotificationMonitoringFlag(cur, 'monitorUsers', ['JDE']),
    ])
    expect(cur['monitorOnStart']).toBe(false)
    expect(cur['monitorAllEnvironments']).toBe(true)
    expect(cur['monitorAllUsers']).toBe(false)
    expect(cur['monitorUsers']).toEqual(['JDE'])
    expect(cur['monitoringLevel']).toEqual(['ORCH_DETAIL'])
    expect(
      patchNotificationMonitoringFlag(
        cur,
        'monitoringLevel' as keyof NotificationMonitoringFlagMap,
        ['HACK'] as never,
      ),
    ).toEqual([])
    expect(patchNotificationFlag(cur, 'monitoringLevel' as NotificationFlagKey, true)).toEqual([])

    expect(Object.hasOwn(cur, 'subject')).toBe(false)
    expect(Object.hasOwn(cur, 'body')).toBe(false)
    expect(Object.hasOwn(cur, 'shortcutApp')).toBe(false)
    expect(Object.hasOwn(cur, 'serviceRequestSteps')).toBe(false)
    expect(cur['vendorNotificationTag']).toBe('keep-me')

    // 2. Aliased NTF_InventoryShortage patches existing flat keys in place without shadow keys
    const aliased = aliasedInventoryShortageFixture()
    const aSubj = patchNotificationSubject(aliased, 'Shortage Alert v2')
    expect(aSubj).toEqual([{ op: 'set', path: ['subject'], value: 'Shortage Alert v2' }])
    let aCur = applyWirePatches(aliased, aSubj)

    const aBody = patchNotificationBody(aCur, 'Updated shortage body')
    expect(aBody).toEqual([{ op: 'set', path: ['body'], value: 'Updated shortage body' }])
    aCur = applyWirePatches(aCur, aBody)

    const aSc = patchNotificationShortcut(aCur, {
      application: 'P4114',
      formName: 'W4114A',
      version: 'ZJDE0003',
    })
    expect(aSc).toEqual([
      { op: 'set', path: ['shortcutApp'], value: 'P4114' },
      { op: 'set', path: ['shortcutForm'], value: 'W4114A' },
      { op: 'set', path: ['shortcutVersion'], value: 'ZJDE0003' },
    ])
    aCur = applyWirePatches(aCur, aSc)

    expect(Object.hasOwn(aCur, 'messageSubject')).toBe(false)
    expect(Object.hasOwn(aCur, 'messageBody')).toBe(false)
    expect(Object.hasOwn(aCur, 'shortcut')).toBe(false)
    expect(Object.hasOwn(aCur, 'serviceRequestSteps')).toBe(false)
    expect(Object.hasOwn(aCur, 'monitoringLevel')).toBe(false)

    // String ddTemplate on aliased/empty notification
    aCur = applyWirePatches(aCur, patchNotificationDdTemplate(aCur, 'LM_SHORT'))
    expect(aCur['ddTemplate']).toBe('LM_SHORT')
    expect(readNotificationEditorModel(aCur).ddTemplateShape).toBe('string')
    expect(patchNotificationDdTemplate(aCur, 'LM_SHORT')).toEqual([])
    aCur = applyWirePatches(aCur, patchNotificationDdTemplate(aCur, undefined))
    expect(Object.hasOwn(aCur, 'ddTemplate')).toBe(false)

    // Diff sanity check: zero-change patch emits zero tree diffs
    expect(diffWireTrees(aCur, applyWirePatches(aCur, []))).toEqual([])
  })

  it('AT5: handles edge shapes, alias keys, opaque rows, clearing, and boundary summaries cleanly', () => {
    // 1. Message recipient alias keys, scalar/object values, and blank/opaque entries
    const aliasRecipMsg: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'messageRequest',
          messageRequest: {
            messageDetails: {
              send_message_ext: {
                to_recipient: 'single@example.com',
                cc_recipient: { addressType: 'AB', addressNumber: 9001 },
                bcc_recipient: [
                  '',
                  null,
                  {},
                  { type: 'NAME', name: 'Ops Team' },
                  { email: 'e@example.com' },
                ],
                messageBodyAsRichText: true,
                shortcut: {
                  application: 'P4210',
                  formInterconnect: {
                    formInputs: [null, { id: 10, value: 'OrderA' }],
                  },
                },
                attachments: [
                  'RawVar',
                  null,
                  { fileName: 'report.csv', variable: 'CsvVar', contentType: 'text/csv' },
                ],
              },
            },
          },
        },
      ],
    }
    const aView = readMessageEditorModel(aliasRecipMsg)
    expect(aView.contentMode).toBe('rich')
    expect(aView.messageBodyAsRichText).toBe(true)
    expect(aView.recipients.to).toEqual([
      {
        bucket: 'to',
        type: '',
        value: 'single@example.com',
        wirePath: [...MSG_EXT, 'to_recipient'],
      },
    ])
    expect(aView.recipients.cc).toEqual([
      { bucket: 'cc', type: 'AB', value: '9001', wirePath: [...MSG_EXT, 'cc_recipient'] },
    ])
    expect(aView.recipients.bcc).toEqual([
      {
        bucket: 'bcc',
        type: 'NAME',
        value: 'Ops Team',
        wirePath: [...MSG_EXT, 'bcc_recipient', 3],
      },
      {
        bucket: 'bcc',
        type: '',
        value: 'e@example.com',
        wirePath: [...MSG_EXT, 'bcc_recipient', 4],
      },
    ])
    expect(aView.shortcut.inputs).toEqual([
      {
        index: 0,
        rawIndex: 1,
        wirePath: [...MSG_EXT, 'shortcut', 'formInterconnect', 'formInputs', 1],
        id: '10',
        value: 'OrderA',
      },
    ])
    expect(aView.attachments).toEqual([
      {
        index: 0,
        rawIndex: 0,
        wirePath: [...MSG_EXT, 'attachments', 0],
        name: 'RawVar',
        value: 'RawVar',
        type: '',
      },
      {
        index: 1,
        rawIndex: 2,
        wirePath: [...MSG_EXT, 'attachments', 2],
        name: 'report.csv',
        value: 'CsvVar',
        type: 'text/csv',
      },
    ])

    // Positional insert before opaque row & clearing field + out-of-bounds guards
    const posIc = applyWirePatches(
      aliasRecipMsg,
      patchInsertMessageShortcutInput(aliasRecipMsg, { id: '5', value: 'First' }, 0),
    )
    expect(
      readWirePath(posIc, [...MSG_EXT, 'shortcut', 'formInterconnect', 'formInputs', 0]).value,
    ).toBeNull()
    expect(readMessageEditorModel(posIc).shortcut.inputs.map((x) => x.id)).toEqual(['5', '10'])
    const clrIc = applyWirePatches(
      posIc,
      patchMessageShortcutInputField(posIc, 0, 'value', undefined),
    )
    expect(
      readWirePath(clrIc, [...MSG_EXT, 'shortcut', 'formInterconnect', 'formInputs', 1, 'value'])
        .present,
    ).toBe(false)
    expect(patchMessageShortcutInputField(posIc, 9, 'id', 'X')).toEqual([])
    expect(patchDeleteMessageShortcutInput(posIc, 9)).toEqual([])

    // String attachment insert, positional insert, delete with opaque null, out-of-bounds delete
    const strAtt = applyWirePatches(
      aliasRecipMsg,
      patchInsertMessageAttachment(aliasRecipMsg, 'SecondVar', 1),
    )
    expect(readMessageEditorModel(strAtt).attachments.map((a) => a.name)).toEqual([
      'RawVar',
      'SecondVar',
      'report.csv',
    ])
    expect(patchDeleteMessageAttachment(strAtt, 9)).toEqual([])

    // Switching rich (messageBodyAsRichText) -> plain clears both rich flags; template ddAlias/name keys
    const toPlain = applyWirePatches(aliasRecipMsg, patchMessageContentMode(aliasRecipMsg, 'plain'))
    expect(readWirePath(toPlain, [...MSG_EXT, 'messageBodyAsRichText']).value).toBe(false)
    expect(readMessageEditorModel(toPlain).contentMode).toBe('plain')

    const ddAliasMsg: Record<string, unknown> = {
      serviceRequestSteps: [
        {
          type: 'messageRequest',
          messageRequest: {
            messageDetails: {
              send_message_ext: { ddTemplate: { ddAlias: 'OLD_DD' }, templateName: 'OLD_TPL' },
            },
          },
        },
      ],
    }
    const updDd = applyWirePatches(
      ddAliasMsg,
      patchMessageContentMode(ddAliasMsg, 'template', 'NEW_DD'),
    )
    expect(readWirePath(updDd, [...MSG_EXT, 'ddTemplate', 'ddAlias']).value).toBe('NEW_DD')
    const clrTpl = applyWirePatches(updDd, patchMessageContentMode(updDd, 'plain'))
    expect(readWirePath(clrTpl, [...MSG_EXT, 'ddTemplate']).present).toBe(false)
    expect(readWirePath(clrTpl, [...MSG_EXT, 'templateName']).present).toBe(false)

    // Clearing Message subject/body/shortcut and flat non-schema detection + opaque containers
    const clrSubj = applyWirePatches(
      sample19MessageFixture(),
      patchMessageSubject(sample19MessageFixture(), undefined),
    )
    expect(readWirePath(clrSubj, [...MSG_EXT, 'subject']).present).toBe(false)
    const clrSc = applyWirePatches(
      sample19MessageFixture(),
      patchMessageShortcut(sample19MessageFixture(), { application: '', version: undefined }),
    )
    expect(readWirePath(clrSc, [...MSG_EXT, 'shortcut', 'application']).present).toBe(false)
    expect(readWirePath(clrSc, [...MSG_EXT, 'shortcut', 'version']).present).toBe(false)
    expect(patchMessageShortcut({}, { application: '' })).toEqual([])
    expect(readMessageEditorModel({ attachments: ['f1'] }).isFlat).toBe(true)
    expect(patchInsertMessageAttachment({ attachments: 'bad' }, { name: 'x' })).toEqual([])
    expect(patchInsertMessageShortcutInput({ shortcut: null }, { id: '1' })).toEqual([])

    // 2. Notification edge shapes: inputs[] alias, ruleObjectName, ddTemplate ddAlias/name/malformed, UDO clear, boundary truncation
    const altNtf: Record<string, unknown> = {
      type: 'SIMPLE',
      ruleObjectName: 'RULE_ALT',
      ruleName: 'Alt Rule',
      watchlistUDOName: 'WL_ONLY_ID',
      scheduleUDOName: 'SCH_ONLY_ID',
      ddTemplate: { name: 'TPL_BY_NAME' },
      shortcut: { appId: 'P0101', formId: 'W01012B' },
      inputs: [{ name: 'Input_1', type: 'String' }],
      monitorOnStart: false,
      monitoringLevel: ['STEP_DETAIL'],
      messageSubject: '123456789012345678901234567890123456789012345678',
    }
    const altView = readNotificationEditorModel(altNtf)
    expect(altView.notificationType).toBe('SIMPLE')
    expect(altView.ruleUDOName).toBe('RULE_ALT')
    expect(altView.ddTemplateName).toBe('TPL_BY_NAME')
    expect(altView.shortcut.application).toBe('P0101')
    expect(altView.shortcut.formName).toBe('W01012B')
    expect(altView.inputTypesPath).toEqual(['inputs'])
    const altSum = summarizeNotificationSections(altView)
    expect(altSum.inputs).toBe('1')
    expect(altSum.watchlist).toBe('WL_ONLY_ID')
    expect(altSum.rule).toBe('Alt Rule')
    expect(altSum.schedule).toBe('SCH_ONLY_ID')
    expect(altSum.monitoring).toBe('Monitored')
    expect(altSum.message).toBe('123456789012345678901234567890123456789012345678')

    // 49-char subject truncates with ellipsis
    const s49 = summarizeNotificationSections(
      readNotificationEditorModel({
        messageSubject: '1234567890123456789012345678901234567890123456789',
      }),
    )
    expect(s49.message).toBe('12345678901234567890123456789012345678901234567…')

    // Insert allocates Input_2 on inputs[] alias, edit/clear/delete + out-of-bounds
    const altIn2 = applyWirePatches(altNtf, patchInsertNotificationInput(altNtf))
    expect(readNotificationEditorModel(altIn2).inputs.map((i) => i.name)).toEqual([
      'Input_1',
      'Input_2',
    ])
    expect(Object.hasOwn(altIn2, 'inputTypes')).toBe(false)
    const altInPos = applyWirePatches(
      altIn2,
      patchInsertNotificationInput(altIn2, { name: 'FirstIn' }, 0),
    )
    expect(readNotificationEditorModel(altInPos).inputs[0]?.name).toBe('FirstIn')
    expect(patchNotificationInputField(altInPos, 9, 'name', 'X')).toEqual([])
    expect(patchDeleteNotificationInput(altInPos, 9)).toEqual([])
    expect(patchInsertNotificationInput({ inputTypes: 'bad' })).toEqual([])

    // Rule alias patching, UDO clearing, actionable flag, ddTemplate variants, malformed attachments
    const rUpd = applyWirePatches(altNtf, patchNotificationRule(altNtf, 'RULE_ALT2'))
    expect(rUpd['ruleObjectName']).toBe('RULE_ALT2')
    expect(rUpd['ruleName']).toBe('Alt Rule')
    const rClr = applyWirePatches(rUpd, patchNotificationRule(rUpd, ''))
    expect(Object.hasOwn(rClr, 'ruleObjectName')).toBe(false)
    expect(Object.hasOwn(rClr, 'ruleName')).toBe(false)
    const wClr = applyWirePatches(altNtf, patchNotificationWatchlist(altNtf, undefined))
    expect(Object.hasOwn(wClr, 'watchlistUDOName')).toBe(false)
    const sClr = applyWirePatches(altNtf, patchNotificationSchedule(altNtf, ''))
    expect(Object.hasOwn(sClr, 'scheduleUDOName')).toBe(false)

    const actOn = applyWirePatches(altNtf, patchNotificationFlag(altNtf, 'actionable', true))
    expect(actOn['actionable']).toBe(true)
    const ddUpd = applyWirePatches(altNtf, patchNotificationDdTemplate(altNtf, 'TPL_UPDATED'))
    expect(readWirePath(ddUpd, ['ddTemplate', 'name']).value).toBe('TPL_UPDATED')
    const ddClrName = applyWirePatches(ddUpd, patchNotificationDdTemplate(ddUpd, ''))
    expect(readWirePath(ddClrName, ['ddTemplate', 'name']).present).toBe(false)
    expect(patchNotificationDdTemplate({ ddTemplate: 123 }, 'X')).toEqual([])
    expect(patchNotificationIncludeBinary({ attachments: 'bad' }, true)).toEqual([])
    const binClr = applyWirePatches(
      nativeNotificationFixture(),
      patchNotificationIncludeBinary(nativeNotificationFixture(), undefined),
    )
    expect(readWirePath(binClr, ['attachments', 'includeBinaryInEmail']).present).toBe(false)
  })
})
