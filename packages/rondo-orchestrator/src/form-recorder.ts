import type { FormRequestAction, FormRequestDoc } from './component-codecs.ts'

// Live & offline JD Edwards AIS Form Recorder (`/jderest/v2/appstack`) + lossless FormRequestDoc
// compiler (Phase W3). Records interactive E1 screen clicks, field entries, QBE filters, grid
// selections, and return controls, then compiles them into parameterized Form Request actions.

export type RecordedFormCommand =
  | 'SetControlValue'
  | 'SetQBEValue'
  | 'SelectRow'
  | 'SetGridCellValue'
  | 'DoAction'

export interface RecordedFormAction {
  readonly id: string
  readonly command: RecordedFormCommand
  readonly controlId: string
  readonly label: string
  readonly rawValue?: string | undefined
  readonly parameterized: boolean
  readonly paramName?: string | undefined
  readonly gridRowIndex?: number | undefined
}

export interface RecorderScreenField {
  readonly controlId: string
  readonly label: string
  readonly dataType: string
  readonly editable: boolean
  readonly qbeId?: string | undefined
  readonly value: string
  readonly isButton?: boolean | undefined
}

export interface RecorderGridColumn {
  readonly colId: string
  readonly label: string
}

export interface RecorderGridRow {
  readonly rowIndex: number
  readonly cells: Readonly<Record<string, string>>
}

export interface RecorderScreenSnapshot {
  readonly application: string
  readonly formName: string
  readonly version: string
  readonly title: string
  readonly fields: readonly RecorderScreenField[]
  readonly gridColumns: readonly RecorderGridColumn[]
  readonly gridRows: readonly RecorderGridRow[]
  readonly warnings: readonly string[]
  readonly liveMode: boolean
}

export interface FormRecorderSession {
  readonly status: 'idle' | 'recording' | 'compiled'
  readonly generation: number
  readonly revision: number
  readonly screen?: RecorderScreenSnapshot | undefined
  readonly actions: readonly RecordedFormAction[]
  readonly returnControlIds: readonly string[]
  readonly selectedRowIndex?: number | undefined
}

const OFFLINE_E1_FORMS: Readonly<Record<string, RecorderScreenSnapshot>> = {
  P4113_W4113A: {
    application: 'P4113',
    formName: 'P4113_W4113A',
    version: 'ZJDE0001',
    title: 'Inventory Transfers — Work With Inventory Transfers',
    fields: [
      { controlId: '28', label: 'Branch/Plant', dataType: 'String', editable: true, value: 'M30' },
      { controlId: '32', label: 'Document Type', dataType: 'String', editable: true, value: 'IT' },
      {
        controlId: '1[20]',
        label: 'Item Number',
        dataType: 'String',
        editable: true,
        value: '220',
      },
      {
        controlId: '1[24]',
        label: 'From Location',
        dataType: 'String',
        editable: true,
        value: 'A1-01',
      },
      {
        controlId: '1[26]',
        label: 'To Location',
        dataType: 'String',
        editable: true,
        value: 'STAGE-01',
      },
      { controlId: '1[30]', label: 'Quantity', dataType: 'Numeric', editable: true, value: '10' },
      {
        controlId: '1[32]',
        label: 'Lot/Serial',
        dataType: 'String',
        editable: true,
        value: 'LOT-2026-04',
      },
      {
        controlId: '12',
        label: 'OK (Post Transfer)',
        dataType: 'Button',
        editable: false,
        value: '',
        isButton: true,
      },
      {
        controlId: '15',
        label: 'Find',
        dataType: 'Button',
        editable: false,
        value: '',
        isButton: true,
      },
    ],
    gridColumns: [
      { colId: '1[20]', label: 'Item' },
      { colId: '1[24]', label: 'From Loc' },
      { colId: '1[26]', label: 'To Loc' },
      { colId: '1[30]', label: 'Qty' },
    ],
    gridRows: [
      {
        rowIndex: 0,
        cells: { '1[20]': '220', '1[24]': 'A1-01', '1[26]': 'STAGE-01', '1[30]': '10' },
      },
      {
        rowIndex: 1,
        cells: { '1[20]': '225', '1[24]': 'B2-04', '1[26]': 'DOCK-02', '1[30]': '25' },
      },
    ],
    warnings: [],
    liveMode: false,
  },
  P4210_W4210A: {
    application: 'P4210',
    formName: 'P4210_W4210A',
    version: 'ZJDE0001',
    title: 'Sales Order Entry — Customer Service Inquiry',
    fields: [
      {
        controlId: '19',
        label: 'Branch/Plant',
        dataType: 'String',
        editable: true,
        qbeId: '1[22]',
        value: 'M30',
      },
      {
        controlId: '24',
        label: 'Sold To (AN8)',
        dataType: 'Numeric',
        editable: true,
        value: '4242',
      },
      {
        controlId: '1[19]',
        label: 'Order Number',
        dataType: 'Numeric',
        editable: false,
        value: '140882',
      },
      {
        controlId: '1[31]',
        label: 'Item Number',
        dataType: 'String',
        editable: true,
        value: '220',
      },
      { controlId: '1[35]', label: 'Qty Ordered', dataType: 'Numeric', editable: true, value: '5' },
      {
        controlId: '15',
        label: 'Find',
        dataType: 'Button',
        editable: false,
        value: '',
        isButton: true,
      },
      {
        controlId: '12',
        label: 'OK (Save Order)',
        dataType: 'Button',
        editable: false,
        value: '',
        isButton: true,
      },
    ],
    gridColumns: [
      { colId: '1[19]', label: 'Order #' },
      { colId: '1[31]', label: 'Item' },
      { colId: '1[35]', label: 'Qty' },
    ],
    gridRows: [
      { rowIndex: 0, cells: { '1[19]': '140882', '1[31]': '220', '1[35]': '5' } },
      { rowIndex: 1, cells: { '1[19]': '140883', '1[31]': '230', '1[35]': '12' } },
    ],
    warnings: [],
    liveMode: false,
  },
  P4312_W4312A: {
    application: 'P4312',
    formName: 'P4312_W4312A',
    version: 'ZJDE0001',
    title: 'PO Receipts — Purchase Orders To Receive',
    fields: [
      {
        controlId: '18',
        label: 'Order Number',
        dataType: 'Numeric',
        editable: true,
        qbeId: '1[19]',
        value: '88041',
      },
      { controlId: '21', label: 'Branch/Plant', dataType: 'String', editable: true, value: 'M30' },
      {
        controlId: '1[42]',
        label: 'Qty Received',
        dataType: 'Numeric',
        editable: true,
        value: '100',
      },
      {
        controlId: '1[44]',
        label: 'Location',
        dataType: 'String',
        editable: true,
        value: 'RCV-01',
      },
      {
        controlId: '15',
        label: 'Find',
        dataType: 'Button',
        editable: false,
        value: '',
        isButton: true,
      },
      {
        controlId: '12',
        label: 'OK (Post Receipt)',
        dataType: 'Button',
        editable: false,
        value: '',
        isButton: true,
      },
    ],
    gridColumns: [
      { colId: '1[19]', label: 'PO #' },
      { colId: '1[42]', label: 'Qty Rcvd' },
      { colId: '1[44]', label: 'Location' },
    ],
    gridRows: [{ rowIndex: 0, cells: { '1[19]': '88041', '1[42]': '100', '1[44]': 'RCV-01' } }],
    warnings: [],
    liveMode: false,
  },
}

export function listRecorderPresetForms(): readonly {
  readonly application: string
  readonly formName: string
  readonly title: string
}[] {
  return Object.values(OFFLINE_E1_FORMS).map((f) => ({
    application: f.application,
    formName: f.formName,
    title: f.title,
  }))
}

export function createIdleRecorderSession(): FormRecorderSession {
  return { status: 'idle', generation: 0, revision: 0, actions: [], returnControlIds: [] }
}

/** Sanitizes a JDE control label into a clean PascalCase Orchestrator input parameter name. */
export function deriveParamNameFromLabel(label: string, fallbackControlId: string): string {
  const cleaned = label
    .replaceAll(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join('')
  return cleaned || `Control_${fallbackControlId.replaceAll(/[^A-Za-z0-9]/g, '_')}`
}

interface RecorderSessionOptions {
  readonly application: string
  readonly formName: string
  readonly version: string
  readonly generation?: number | undefined
  readonly liveControls?: readonly {
    readonly controlId: string
    readonly label: string
    readonly dataType: string
    readonly editable: boolean
  }[]
}

function buildRecorderScreenFields(options: RecorderSessionOptions): RecorderScreenField[] {
  if (options.liveControls !== undefined && options.liveControls.length > 0) {
    return options.liveControls.map((control) => ({
      controlId: control.controlId,
      label: control.label,
      dataType: control.dataType,
      editable: control.editable,
      value: '',
      isButton: !control.editable,
    }))
  }
  return [
    {
      controlId: '15',
      label: 'Find',
      dataType: 'Button',
      editable: false,
      value: '',
      isButton: true,
    },
    {
      controlId: '12',
      label: 'OK',
      dataType: 'Button',
      editable: false,
      value: '',
      isButton: true,
    },
  ]
}

function buildSynthesizedRecorderScreen(
  options: RecorderSessionOptions,
  normalizedForm: string,
): RecorderScreenSnapshot {
  const fields = buildRecorderScreenFields(options)
  const application = options.application || normalizedForm.split('_')[0] || 'P4113'
  const formName = normalizedForm || 'P4113_W4113A'
  return {
    application,
    formName,
    version: options.version || 'ZJDE0001',
    title: `${options.application || 'E1'} — ${normalizedForm || 'Interactive Form'}`,
    fields,
    gridColumns: [],
    gridRows: [],
    warnings: [],
    liveMode: Boolean(options.liveControls && options.liveControls.length > 0),
  }
}

/** Opens an interactive E1 Form Recorder screen (offline preset or synthesized from live controls). */
export function startFormRecorderSession(options: RecorderSessionOptions): FormRecorderSession {
  const normalizedForm = options.formName.trim().toUpperCase()
  const generation = options.generation ?? 0
  const preset = OFFLINE_E1_FORMS[normalizedForm]
  const screen =
    preset !== undefined
      ? { ...preset, version: options.version || preset.version }
      : buildSynthesizedRecorderScreen(options, normalizedForm)
  return {
    status: 'recording',
    generation,
    revision: 0,
    screen,
    actions: [],
    returnControlIds: [],
  }
}

/** Appends or coalesces a recorded user interaction on the live E1 screen. */
export function recordFormInteraction(
  session: FormRecorderSession,
  input: {
    readonly command: RecordedFormCommand
    readonly controlId: string
    readonly label: string
    readonly rawValue?: string | undefined
    readonly gridRowIndex?: number | undefined
  },
): FormRecorderSession {
  const paramName =
    input.command === 'SetControlValue' ||
    input.command === 'SetQBEValue' ||
    input.command === 'SetGridCellValue'
      ? deriveParamNameFromLabel(input.label, input.controlId)
      : undefined
  const nextAction: RecordedFormAction = {
    id: `rec_${session.actions.length + 1}_${input.controlId}`,
    command: input.command,
    controlId: input.controlId,
    label: input.label,
    rawValue: input.rawValue,
    parameterized: paramName !== undefined,
    paramName,
    gridRowIndex: input.gridRowIndex,
  }
  // Coalesce consecutive typing on the exact same controlId into one clean action
  const last = session.actions[session.actions.length - 1]
  const coalesce =
    last !== undefined &&
    last.command === nextAction.command &&
    last.controlId === nextAction.controlId &&
    last.gridRowIndex === nextAction.gridRowIndex &&
    nextAction.command !== 'DoAction'
  const actions = coalesce
    ? [
        ...session.actions.slice(0, -1),
        { ...nextAction, id: last.id, parameterized: last.parameterized },
      ]
    : [...session.actions, nextAction]

  const nextScreen =
    session.screen && input.rawValue !== undefined
      ? {
          ...session.screen,
          fields: session.screen.fields.map((f) =>
            f.controlId === input.controlId ? { ...f, value: input.rawValue ?? f.value } : f,
          ),
        }
      : session.screen

  return {
    ...session,
    revision: session.revision + 1,
    screen: nextScreen,
    actions,
    selectedRowIndex: input.command === 'SelectRow' ? input.gridRowIndex : session.selectedRowIndex,
  }
}

export function toggleRecordedActionParameterized(
  session: FormRecorderSession,
  actionId: string,
): FormRecorderSession {
  return {
    ...session,
    revision: session.revision + 1,
    actions: session.actions.map((a) =>
      a.id === actionId ? { ...a, parameterized: !a.parameterized } : a,
    ),
  }
}

export function toggleRecorderReturnControl(
  session: FormRecorderSession,
  controlId: string,
): FormRecorderSession {
  const exists = session.returnControlIds.includes(controlId)
  return {
    ...session,
    revision: session.revision + 1,
    returnControlIds: exists
      ? session.returnControlIds.filter((id) => id !== controlId)
      : [...session.returnControlIds, controlId],
  }
}

export function removeRecordedAction(
  session: FormRecorderSession,
  actionId: string,
): FormRecorderSession {
  return {
    ...session,
    revision: session.revision + 1,
    actions: session.actions.filter((a) => a.id !== actionId),
  }
}

/** Moves a recorded Form Service action to a target index (clamped), conserving all action IDs. */
export function reorderRecordedAction(
  session: FormRecorderSession,
  actionId: string,
  targetIndex: number,
): FormRecorderSession {
  const fromIndex = session.actions.findIndex((a) => a.id === actionId)
  if (fromIndex < 0) {
    return session
  }
  const clamped = Math.max(0, Math.min(targetIndex, session.actions.length - 1))
  if (clamped === fromIndex) {
    return session
  }
  const next = [...session.actions]
  const [moved] = next.splice(fromIndex, 1)
  if (!moved) {
    return session
  }
  next.splice(clamped, 0, moved)
  return {
    ...session,
    revision: session.revision + 1,
    actions: next,
  }
}

export interface RecorderActionDragCandidate {
  readonly id: string
  readonly index: number
  readonly label: string
  readonly state: FormRecorderSession
}

export interface RecorderMoveTicket {
  readonly generation: number
  readonly revision: number
}

export function captureRecorderMoveTicket(session: FormRecorderSession): RecorderMoveTicket {
  return { generation: session.generation, revision: session.revision }
}

export function isRecorderMoveTicketCurrent(
  session: FormRecorderSession,
  ticket: RecorderMoveTicket,
): boolean {
  return session.generation === ticket.generation && session.revision === ticket.revision
}

export type RecorderMoveCommitResult =
  | { readonly kind: 'applied'; readonly session: FormRecorderSession }
  | { readonly kind: 'unchanged'; readonly session: FormRecorderSession }
  | { readonly kind: 'rejected'; readonly session: FormRecorderSession }

/** Applies one recorded-action move only when the recorder ticket still matches the session. */
export function commitRecorderActionMove(
  session: FormRecorderSession,
  ticket: RecorderMoveTicket,
  actionId: string,
  toIndex: number,
): RecorderMoveCommitResult {
  if (!isRecorderMoveTicketCurrent(session, ticket)) {
    return { kind: 'rejected', session }
  }
  const next = reorderRecordedAction(session, actionId, toIndex)
  if (next === session) {
    return { kind: 'unchanged', session }
  }
  return { kind: 'applied', session: next }
}

/** Generates every valid D2 Declarative Dragging candidate state for reordering a recorded action. */
export function buildRecorderActionDragCandidates(
  session: FormRecorderSession,
  actionId: string,
): readonly RecorderActionDragCandidate[] {
  const fromIndex = session.actions.findIndex((a) => a.id === actionId)
  if (fromIndex < 0) {
    return []
  }
  const action = session.actions[fromIndex]
  const actionLabel = action?.label ?? actionId
  return session.actions.map((_item, idx) => ({
    id: `${actionId}@${idx}`,
    index: idx,
    label: `Move ${actionLabel} to position ${idx + 1}`,
    state: reorderRecordedAction(session, actionId, idx),
  }))
}

function compiledValueForAction(rec: RecordedFormAction): string | undefined {
  if (rec.command === 'DoAction' || rec.command === 'SelectRow') {
    return rec.gridRowIndex !== undefined ? String(rec.gridRowIndex) : undefined
  }
  if (rec.parameterized && rec.paramName) {
    return `\${${rec.paramName}}`
  }
  return rec.rawValue ?? ''
}

/**
 * Quotient Lens delta `put(view, concrete)` compiling a recorded `FormRecorderSession` back onto
 * `baseDoc` while preserving unknown wire fields (`extra`) from matching original actions (M10 E3).
 */
export function compileRecordedSessionToFormRequest(
  baseDoc: FormRequestDoc,
  session: FormRecorderSession,
): FormRequestDoc {
  const existingPools = new Map<string, FormRequestAction[]>()
  for (const existing of baseDoc.actions) {
    const key = `${existing.controlId}|${existing.command}`
    const pool = existingPools.get(key) ?? []
    pool.push(existing)
    existingPools.set(key, pool)
  }

  const compiledActions: FormRequestAction[] = session.actions.map((rec) => {
    const key = `${rec.controlId}|${rec.command}`
    const matched = existingPools.get(key)?.shift()
    const preservedExtra =
      matched !== undefined && matched.extra !== undefined ? { ...matched.extra } : {}
    return {
      controlId: rec.controlId,
      command: rec.command,
      value: compiledValueForAction(rec),
      ...(rec.label ? { title: rec.label } : {}),
      extra: preservedExtra,
    }
  })

  const returnControlIDs =
    session.returnControlIds.length > 0
      ? session.returnControlIds.join('|')
      : baseDoc.returnControlIDs

  return {
    ...baseDoc,
    application: session.screen?.application ?? baseDoc.application,
    formName: session.screen?.formName ?? baseDoc.formName,
    version: session.screen?.version ?? baseDoc.version,
    returnControlIDs,
    actions: compiledActions,
  }
}
