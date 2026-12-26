import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import {
  Banner,
  Button,
  color,
  createDomSampler,
  createStackingSampler,
  d,
  font,
  Icon,
  requestRender,
  startDeclarativeDrag,
  StatusBadge,
  TextInput,
  type Candidate,
  typeScale,
} from '@tamesystems/rondo-ui'

import type { FormRequestDoc } from './component-codecs.ts'
import {
  buildRecorderActionDragCandidates,
  captureRecorderMoveTicket,
  commitRecorderActionMove,
  compileRecordedSessionToFormRequest,
  createIdleRecorderSession,
  isRecorderMoveTicketCurrent,
  listRecorderPresetForms,
  recordFormInteraction,
  removeRecordedAction,
  startFormRecorderSession,
  toggleRecordedActionParameterized,
  toggleRecorderReturnControl,
  type FormRecorderSession,
  type RecorderMoveTicket,
} from './form-recorder.ts'
import type { StudioReadClient } from './studio-client.ts'

export interface FormRecorderPanelProps {
  readonly doc: FormRequestDoc
  readonly studioClient: StudioReadClient
  readonly onApplyCompiled: (nextDoc: FormRequestDoc) => void
  readonly zoom?: number | (() => number) | undefined
}

function menuCandidatesForAction(
  session: FormRecorderSession,
  actionId: string,
): readonly ReturnType<typeof buildRecorderActionDragCandidates>[number][] {
  return buildRecorderActionDragCandidates(session, actionId).filter(
    (candidate) => candidate.state !== session,
  )
}

function renderRecordedTape(options: {
  readonly session: FormRecorderSession
  readonly draggingActionId: string | undefined
  readonly openMenuActionId?: string | undefined
  readonly onToggleParam?: ((id: string) => void) | undefined
  readonly onRemove?: ((id: string) => void) | undefined
  readonly onStartDrag?:
    | ((actionId: string, event: PointerEvent, sourceEl: HTMLElement) => void)
    | undefined
  readonly onToggleMenu?: ((actionId: string) => void) | undefined
  readonly onSelectMenu?: ((actionId: string, index: number) => void) | undefined
  readonly onRowKeyDown?: ((actionId: string, event: KeyboardEvent) => void) | undefined
}): RemixNode {
  const {
    session,
    draggingActionId,
    openMenuActionId,
    onToggleParam,
    onRemove,
    onStartDrag,
    onToggleMenu,
    onSelectMenu,
    onRowKeyDown,
  } = options
  if (session.actions.length === 0) {
    return (
      <div mix={mutedText}>
        Interact with the E1 form fields, grid rows, or action buttons above to record Form Service
        steps.
      </div>
    )
  }
  return (
    <div mix={tapeCol}>
      {session.actions.map((act, idx) => (
        <div
          key={act.id}
          data-drag-id={act.id}
          tabIndex={0}
          aria-label={`Recorded action ${idx + 1}: ${act.label}`}
          mix={[
            tapeRow,
            ...(draggingActionId === act.id ? [tapeRowDragging] : []),
            on('keydown', (ev) => onRowKeyDown?.(act.id, ev)),
          ]}
        >
          <div mix={chipRow}>
            {session.actions.length > 1 ? (
              <button
                type="button"
                aria-label={`Drag to reorder recorded action ${idx + 1}`}
                title="Drag to reorder Form Service step"
                mix={[
                  dragGripBtn,
                  on('pointerdown', (ev) => {
                    const row = ev.currentTarget.closest<HTMLElement>('[data-drag-id]')
                    if (row && onStartDrag) {
                      onStartDrag(act.id, ev, row)
                    }
                  }),
                ]}
              >
                ⋮⋮
              </button>
            ) : null}
            <span mix={mutedTiny}>#{idx + 1}</span>
            <StatusBadge tone="info" icon="code" label={act.command} />
            <code mix={monoChip}>{act.controlId}</code>
            <span mix={fieldNameText}>{act.label}</span>
            {act.command !== 'DoAction' && act.command !== 'SelectRow' ? (
              <code mix={valueChip}>
                {act.parameterized && act.paramName ? `\${${act.paramName}}` : (act.rawValue ?? '')}
              </code>
            ) : null}
          </div>
          <div mix={chipRow}>
            {act.paramName ? (
              <button
                type="button"
                mix={[
                  act.parameterized ? paramBtnActive : paramBtn,
                  on('click', () => onToggleParam?.(act.id)),
                ]}
              >
                {act.parameterized ? '${Param}' : 'Literal'}
              </button>
            ) : null}
            <button
              type="button"
              aria-label={`Actions for recorded action ${idx + 1}`}
              aria-haspopup="menu"
              aria-expanded={openMenuActionId === act.id}
              mix={[
                actionMenuBtn,
                on('click', () => onToggleMenu?.(act.id)),
                on('keydown', (ev) => {
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault()
                    ev.stopPropagation()
                    onToggleMenu?.(act.id)
                  }
                }),
              ]}
            >
              Actions
            </button>
            <button
              type="button"
              aria-label={`Remove recorded action ${idx + 1}`}
              mix={[miniRemoveBtn, on('click', () => onRemove?.(act.id))]}
            >
              ×
            </button>
          </div>
          {openMenuActionId === act.id ? (
            <div role="menu" aria-label={`Move to for recorded action ${idx + 1}`} mix={menuBox}>
              <div role="presentation" mix={menuHeading}>
                Move to…
              </div>
              {menuCandidatesForAction(session, act.id).map((candidate) => (
                <button
                  key={candidate.id}
                  type="button"
                  role="menuitem"
                  mix={[
                    menuItemBtn,
                    on('click', () => onSelectMenu?.(act.id, candidate.index)),
                    on('keydown', (ev) => {
                      if (ev.key === 'Enter' || ev.key === ' ') {
                        ev.preventDefault()
                        ev.stopPropagation()
                        onSelectMenu?.(act.id, candidate.index)
                      }
                    }),
                  ]}
                >
                  {candidate.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  )
}

function renderScreenControls(
  session: FormRecorderSession,
  onRecordField: (controlId: string, label: string, value: string) => void,
  onClickButton: (controlId: string, label: string) => void,
  onToggleReturn: (controlId: string) => void,
  onSelectGridRow: (rowIndex: number) => void,
): RemixNode {
  const screen = session.screen
  if (!screen) {
    return null
  }
  const inputs = screen.fields.filter((f) => !f.isButton)
  const buttons = screen.fields.filter((f) => f.isButton)
  return (
    <div mix={screenBox}>
      <div mix={rowBetween}>
        <div mix={chipRow}>
          <strong mix={screenTitle}>{screen.title}</strong>
          <code mix={monoChip}>{screen.formName}</code>
          <StatusBadge
            tone={screen.liveMode ? 'success' : 'warning'}
            icon="play"
            label={screen.liveMode ? 'Live Controls' : 'Interactive E1 Preview'}
          />
        </div>
        <div mix={chipRow}>
          {buttons.map((btn) => (
            <Button
              key={btn.controlId}
              size="sm"
              variant="secondary"
              onPress={() => onClickButton(btn.controlId, btn.label)}
            >
              {btn.label}
            </Button>
          ))}
        </div>
      </div>

      <div mix={fieldGrid}>
        {inputs.map((field) => {
          const isReturn = session.returnControlIds.includes(field.controlId)
          return (
            <div key={field.controlId} mix={fieldCell}>
              <div mix={rowBetween}>
                <span mix={fieldLabel}>
                  {field.label} <code mix={mutedMono}>{field.controlId}</code>
                </span>
                <button
                  type="button"
                  title="Capture as Return Control ID"
                  mix={[
                    isReturn ? paramBtnActive : paramBtn,
                    on('click', () => onToggleReturn(field.controlId)),
                  ]}
                >
                  {isReturn ? 'Return ✓' : 'Return'}
                </button>
              </div>
              <TextInput
                ariaLabel={`Record ${field.label}`}
                size="xs"
                disabled={!field.editable}
                value={field.value}
                onChange={(nextVal) => onRecordField(field.controlId, field.label, nextVal)}
              />
            </div>
          )
        })}
      </div>

      {screen.gridRows.length > 0 ? (
        <div mix={gridWrap}>
          <div mix={mutedTiny}>Click a grid row to record SelectRow:</div>
          <div mix={gridRowsCol}>
            {screen.gridRows.map((row) => {
              const selected = session.selectedRowIndex === row.rowIndex
              return (
                <button
                  key={row.rowIndex}
                  type="button"
                  mix={[
                    selected ? gridRowActive : gridRowBtn,
                    on('click', () => onSelectGridRow(row.rowIndex)),
                  ]}
                >
                  <span mix={mutedMono}>Row {row.rowIndex + 1}</span>
                  {screen.gridColumns.map((col) => (
                    <span key={col.colId} mix={gridCellSpan}>
                      {col.label}: <strong>{row.cells[col.colId] ?? ''}</strong>
                    </span>
                  ))}
                </button>
              )
            })}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function renderRecorderHeader(options: {
  readonly session: FormRecorderSession
  readonly loading: boolean
  readonly onStart: () => void
  readonly onStop: () => void
  readonly onCompile: () => void
}): RemixNode {
  const { session, loading, onStart, onStop, onCompile } = options
  return (
    <div mix={rowBetween}>
      <div mix={chipRow}>
        <div mix={cardTitle}>Live E1 Form Recorder</div>
        {session.status === 'recording' ? (
          <StatusBadge
            tone="danger"
            icon="play"
            label={`Recording · ${session.actions.length} step(s)`}
          />
        ) : null}
        {session.status === 'compiled' ? (
          <StatusBadge tone="success" icon="checkCircle" label="Compiled to Form Request" />
        ) : null}
      </div>
      <div mix={chipRow}>
        {session.status === 'recording' ? (
          <>
            <Button size="sm" variant="ghost" onPress={onStop}>
              Stop
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={session.actions.length === 0}
              onPress={onCompile}
            >
              <Icon name="check" size={13} />
              Compile to Form Request ({session.actions.length})
            </Button>
          </>
        ) : (
          <Button size="sm" variant="primary" disabled={loading} onPress={onStart}>
            <Icon name="play" size={13} />
            {loading ? 'Opening E1 Form…' : 'Record Live Form'}
          </Button>
        )}
      </div>
    </div>
  )
}

interface RecorderLocalState {
  session: FormRecorderSession
  sessionGeneration: number
  loading: boolean
  draggingActionId: string | undefined
  disposeDrag?: (() => void) | undefined
  previewSession: FormRecorderSession | undefined
  tapeHostEl: HTMLElement | undefined
  openMenu?: { readonly actionId: string; readonly ticket: RecorderMoveTicket } | undefined
  announcement?: string | undefined
  notice?: { readonly headline: string; readonly detail: string } | undefined
}

async function openRecorderScreen(
  local: RecorderLocalState,
  studioClient: StudioReadClient,
  app: string,
  formName: string,
  version: string,
  onRender: () => void,
): Promise<void> {
  local.loading = true
  local.sessionGeneration += 1
  const generation = local.sessionGeneration
  onRender()
  try {
    const controls = await studioClient.getFormSpecs(formName, version)
    local.session = startFormRecorderSession({
      application: app,
      formName,
      version,
      generation,
      liveControls: controls,
    })
  } catch {
    local.session = startFormRecorderSession({ application: app, formName, version, generation })
  } finally {
    local.loading = false
    onRender()
  }
}

interface RecorderActionDragMove {
  readonly actionId: string
  readonly toIndex: number
}

interface RecorderStackRow {
  readonly id: string
  readonly left: number
  readonly top: number
  readonly height: number
}

interface MeasuredRecorderStack {
  readonly rows: readonly RecorderStackRow[]
  readonly fromIndex: number
  readonly gap: number
  readonly baseTop: number
  readonly baseLeft: number
}

function measureRecorderStack(
  hostEl: HTMLElement,
  actionId: string,
  zoom: number,
): MeasuredRecorderStack | undefined {
  if (!(zoom > 0)) {
    return undefined
  }
  const hostRect = hostEl.getBoundingClientRect()
  if (hostRect.width <= 0 || hostRect.height <= 0) {
    return undefined
  }
  const rowEls = Array.from(hostEl.querySelectorAll<HTMLElement>('[data-drag-id]'))
  if (rowEls.length < 2) {
    return undefined
  }
  const rows: RecorderStackRow[] = rowEls.map((el) => {
    const rect = el.getBoundingClientRect()
    return {
      id: el.getAttribute('data-drag-id') ?? '',
      left: (rect.left - hostRect.left) / zoom,
      top: (rect.top - hostRect.top) / zoom,
      height: rect.height / zoom,
    }
  })
  if (rows.some((row) => row.height <= 0 || row.id === '')) {
    return undefined
  }
  const fromIndex = rows.findIndex((row) => row.id === actionId)
  const first = rows[0]
  const second = rows[1]
  if (fromIndex < 0 || first === undefined || second === undefined) {
    return undefined
  }
  const gap = second.top - (first.top + first.height)
  if (!(gap >= -0.5)) {
    return undefined
  }
  return {
    rows,
    fromIndex,
    gap: Math.max(0, gap),
    baseTop: first.top,
    baseLeft: (rows[fromIndex] as RecorderStackRow).left,
  }
}

function recorderLandingTop(stack: MeasuredRecorderStack, targetIndex: number): number | undefined {
  let top = stack.baseTop
  const remaining = stack.rows.filter((_row, index) => index !== stack.fromIndex)
  for (let index = 0; index < targetIndex; index += 1) {
    const row = remaining[index]
    if (row === undefined) {
      return undefined
    }
    top += row.height + stack.gap
  }
  return top
}

function prepareRecorderStackLandings(
  hostEl: HTMLElement,
  actionId: string,
  candidates: readonly Candidate<RecorderActionDragMove, FormRecorderSession>[],
  grab: { readonly x: number; readonly y: number },
  zoom: number,
): ReadonlyMap<string, { readonly x: number; readonly y: number }> | undefined {
  const stack = measureRecorderStack(hostEl, actionId, zoom)
  if (stack === undefined) {
    return undefined
  }
  const landings = new Map<string, { readonly x: number; readonly y: number }>()
  for (const candidate of candidates) {
    const targetIndex = candidate.move === null ? stack.fromIndex : candidate.move.toIndex
    if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= stack.rows.length) {
      return undefined
    }
    const top = recorderLandingTop(stack, targetIndex)
    if (top === undefined) {
      return undefined
    }
    landings.set(candidate.id, { x: stack.baseLeft + grab.x, y: top + grab.y })
  }
  return landings
}

function closeRecorderMenu(local: RecorderLocalState): void {
  local.openMenu = undefined
}

function showRecorderStaleNotice(local: RecorderLocalState): void {
  local.notice = {
    headline: 'Move cancelled',
    detail: 'The recording changed while you were dragging. The action stayed where it was.',
  }
}

function applyRecorderMove(
  local: RecorderLocalState,
  actionId: string,
  toIndex: number,
  ticket: RecorderMoveTicket,
  onRender: () => void,
): void {
  closeRecorderMenu(local)
  local.draggingActionId = undefined
  local.previewSession = undefined
  const result = commitRecorderActionMove(local.session, ticket, actionId, toIndex)
  if (result.kind === 'rejected') {
    showRecorderStaleNotice(local)
    local.announcement = 'The recording changed, so the move was not applied.'
    onRender()
    return
  }
  if (result.kind === 'unchanged') {
    onRender()
    return
  }
  local.session = result.session
  local.notice = undefined
  const position = result.session.actions.findIndex((action) => action.id === actionId) + 1
  local.announcement = `Moved recorded action to position ${position}.`
  onRender()
}

function toggleRecorderMenu(
  local: RecorderLocalState,
  actionId: string,
  onRender: () => void,
): void {
  if (local.openMenu?.actionId === actionId) {
    closeRecorderMenu(local)
    onRender()
    return
  }
  local.openMenu = { actionId, ticket: captureRecorderMoveTicket(local.session) }
  onRender()
}

function handleRecorderMenuKey(
  local: RecorderLocalState,
  actionId: string,
  event: KeyboardEvent,
  onRender: () => void,
): boolean {
  if (event.key === 'Escape' && local.openMenu?.actionId === actionId) {
    event.preventDefault()
    event.stopPropagation()
    closeRecorderMenu(local)
    onRender()
    return true
  }
  if (event.shiftKey && event.key === 'F10') {
    event.preventDefault()
    event.stopPropagation()
    if (local.openMenu?.actionId === actionId) {
      closeRecorderMenu(local)
    } else {
      local.openMenu = { actionId, ticket: captureRecorderMoveTicket(local.session) }
    }
    onRender()
    return true
  }
  return false
}

function handleRecorderAltArrow(
  local: RecorderLocalState,
  actionId: string,
  key: 'ArrowUp' | 'ArrowDown',
  onRender: () => void,
): void {
  const actions = local.session.actions
  const index = actions.findIndex((action) => action.id === actionId)
  if (index < 0) {
    return
  }
  const targetIndex = key === 'ArrowUp' ? index - 1 : index + 1
  if (targetIndex < 0) {
    local.announcement = 'Already at the start of the recorded actions.'
    onRender()
    return
  }
  if (targetIndex >= actions.length) {
    local.announcement = 'Already at the end of the recorded actions.'
    onRender()
    return
  }
  applyRecorderMove(
    local,
    actionId,
    targetIndex,
    captureRecorderMoveTicket(local.session),
    onRender,
  )
}

function handleRecorderRowKeyDown(
  local: RecorderLocalState,
  actionId: string,
  event: KeyboardEvent,
  onRender: () => void,
): void {
  if (handleRecorderMenuKey(local, actionId, event, onRender)) {
    return
  }
  if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    event.preventDefault()
    event.stopPropagation()
    handleRecorderAltArrow(local, actionId, event.key, onRender)
  }
}

function selectRecorderMenu(
  local: RecorderLocalState,
  actionId: string,
  index: number,
  onRender: () => void,
): void {
  const openMenu = local.openMenu
  if (openMenu?.actionId === actionId) {
    closeRecorderMenu(local)
    applyRecorderMove(local, actionId, index, openMenu.ticket, onRender)
    return
  }
  applyRecorderMove(local, actionId, index, captureRecorderMoveTicket(local.session), onRender)
}

function renderRecorderTapeHost(options: {
  readonly local: RecorderLocalState
  readonly activeSession: FormRecorderSession
  readonly zoom: number | (() => number) | undefined
  readonly ownerSignal: AbortSignal
  readonly onRender: () => void
}): RemixNode {
  const { local, activeSession, zoom, ownerSignal, onRender } = options
  return (
    <>
      <div mix={tapeHeader}>
        <span mix={subTitle}>
          Recorded Action Tape ({activeSession.actions.length}) · Return IDs:{' '}
          {activeSession.returnControlIds.join('|') || 'none'}
        </span>
      </div>
      <div
        data-recorder-tape-host="true"
        data-recorder-revision={local.session.revision}
        mix={ref((el: HTMLDivElement) => {
          local.tapeHostEl = el
        })}
      >
        {renderRecordedTape({
          session: activeSession,
          draggingActionId: local.draggingActionId,
          openMenuActionId: local.openMenu?.actionId,
          onToggleParam: (id) => {
            local.session = toggleRecordedActionParameterized(local.session, id)
            onRender()
          },
          onRemove: (id) => {
            if (local.openMenu?.actionId === id) {
              closeRecorderMenu(local)
            }
            local.session = removeRecordedAction(local.session, id)
            onRender()
          },
          onToggleMenu: (actionId) => toggleRecorderMenu(local, actionId, onRender),
          onSelectMenu: (actionId, index) => selectRecorderMenu(local, actionId, index, onRender),
          onRowKeyDown: (actionId, ev) => handleRecorderRowKeyDown(local, actionId, ev, onRender),
          onStartDrag: (actionId, ev, sourceEl) =>
            beginRecorderActionDrag(local, actionId, ev, sourceEl, ownerSignal, zoom, onRender),
        })}
      </div>
    </>
  )
}

function beginRecorderActionDrag(
  local: RecorderLocalState,
  actionId: string,
  event: PointerEvent,
  sourceEl: HTMLElement,
  ownerSignal: AbortSignal,
  zoomOption: number | (() => number) | undefined,
  onRender: () => void,
): void {
  const hostEl = local.tapeHostEl
  if (event.button !== 0 || !hostEl) {
    return
  }
  const builtCandidates = buildRecorderActionDragCandidates(local.session, actionId)
  if (builtCandidates.length <= 1) {
    return
  }
  const candidates: readonly Candidate<RecorderActionDragMove, FormRecorderSession>[] =
    builtCandidates.map((candidate) => ({
      id: candidate.id,
      label: candidate.label,
      move: candidate.state === local.session ? null : { actionId, toIndex: candidate.index },
      state: () => candidate.state,
    }))
  const dragTicket = captureRecorderMoveTicket(local.session)
  const domFallback = createDomSampler<RecorderActionDragMove, FormRecorderSession>({
    hostEl,
    dragKey: actionId,
    zoom: zoomOption,
    renderCandidate: (candSession) =>
      renderRecordedTape({ session: candSession, draggingActionId: actionId }),
  })
  local.openMenu = undefined
  local.notice = undefined
  local.disposeDrag?.()
  local.disposeDrag = startDeclarativeDrag({
    event,
    sourceEl,
    hostEl,
    dragKey: actionId,
    signal: ownerSignal,
    zoom: zoomOption,
    sampler: createStackingSampler<RecorderActionDragMove, FormRecorderSession>({
      hostEl,
      dragKey: actionId,
      zoom: zoomOption,
      prepare: ({ candidates: offered, grab, zoom }) =>
        prepareRecorderStackLandings(hostEl, actionId, offered, grab, zoom),
      fallback: domFallback,
    }),
    dragSpec: d.closest(candidates, { stickiness: 6 }).withFloating().whenOutside('origin'),
    onPreview: (next, activeId) => {
      local.previewSession = next
      local.draggingActionId = activeId
      onRender()
    },
    onCommit: (_next, move) => {
      local.disposeDrag = undefined
      applyRecorderMove(local, actionId, move.toIndex, dragTicket, onRender)
    },
    onCancel: () => {
      local.disposeDrag = undefined
      local.draggingActionId = undefined
      local.previewSession = undefined
      if (!isRecorderMoveTicketCurrent(local.session, dragTicket)) {
        showRecorderStaleNotice(local)
      }
      onRender()
    },
    onEnd: () => {
      local.disposeDrag = undefined
      if (local.draggingActionId !== undefined || local.previewSession !== undefined) {
        local.draggingActionId = undefined
        local.previewSession = undefined
        onRender()
      }
    },
  })
}

function renderRecorderNotice(local: RecorderLocalState, onRender: () => void): RemixNode {
  if (local.notice === undefined) {
    return null
  }
  return (
    <Banner
      tone="warning"
      headline={local.notice.headline}
      guidance={local.notice.detail}
      action={
        <Button
          size="sm"
          variant="ghost"
          onPress={() => {
            local.notice = undefined
            onRender()
          }}
        >
          Dismiss
        </Button>
      }
    />
  )
}

/** Interactive Live / Sandbox E1 Form Service Recorder that compiles clicks into FormRequestDoc. */
export function FormRecorderPanel(handle: Handle<FormRecorderPanelProps>) {
  const local: RecorderLocalState = {
    session: createIdleRecorderSession(),
    sessionGeneration: 0,
    loading: false,
    draggingActionId: undefined,
    previewSession: undefined,
    tapeHostEl: undefined,
    openMenu: undefined,
    announcement: undefined,
    notice: undefined,
  }
  const onRender = () => requestRender(handle)

  return () => {
    const { doc, studioClient, onApplyCompiled, zoom } = handle.props
    const activeSession = local.previewSession ?? local.session
    const presets = listRecorderPresetForms()

    return (
      <div mix={recorderCard} aria-label="Interactive E1 Form Recorder">
        {renderRecorderHeader({
          session: activeSession,
          loading: local.loading,
          onStart: () =>
            void openRecorderScreen(
              local,
              studioClient,
              doc.application || 'P4113',
              doc.formName || 'P4113_W4113A',
              doc.version || 'ZJDE0001',
              onRender,
            ),
          onStop: () => {
            local.disposeDrag?.()
            local.disposeDrag = undefined
            local.draggingActionId = undefined
            local.previewSession = undefined
            local.openMenu = undefined
            local.sessionGeneration += 1
            local.session = {
              ...createIdleRecorderSession(),
              generation: local.sessionGeneration,
              revision: local.session.revision,
            }
            onRender()
          },
          onCompile: () => {
            const compiled = compileRecordedSessionToFormRequest(doc, local.session)
            onApplyCompiled(compiled)
            local.session = {
              ...local.session,
              status: 'compiled',
              revision: local.session.revision + 1,
            }
            onRender()
          },
        })}

        {renderRecorderNotice(local, onRender)}
        {local.announcement ? (
          <div aria-live="polite" mix={mutedTiny}>
            {local.announcement}
          </div>
        ) : null}

        {local.session.status !== 'recording' ? (
          <div mix={chipRow}>
            <span mix={mutedTiny}>Quick E1 screens:</span>
            {presets.map((p) => (
              <button
                key={p.formName}
                type="button"
                mix={[
                  presetChipBtn,
                  on(
                    'click',
                    () =>
                      void openRecorderScreen(
                        local,
                        studioClient,
                        p.application,
                        p.formName,
                        'ZJDE0001',
                        onRender,
                      ),
                  ),
                ]}
              >
                {p.formName}
              </button>
            ))}
          </div>
        ) : (
          <>
            {renderScreenControls(
              local.session,
              (controlId, label, rawValue) => {
                local.session = recordFormInteraction(local.session, {
                  command: 'SetControlValue',
                  controlId,
                  label,
                  rawValue,
                })
                onRender()
              },
              (controlId, label) => {
                local.session = recordFormInteraction(local.session, {
                  command: 'DoAction',
                  controlId,
                  label,
                })
                onRender()
              },
              (controlId) => {
                local.session = toggleRecorderReturnControl(local.session, controlId)
                onRender()
              },
              (rowIndex) => {
                local.session = recordFormInteraction(local.session, {
                  command: 'SelectRow',
                  controlId: '1',
                  label: `Grid Row ${rowIndex + 1}`,
                  gridRowIndex: rowIndex,
                })
                onRender()
              },
            )}
            {renderRecorderTapeHost({
              local,
              activeSession: local.previewSession ?? local.session,
              zoom,
              ownerSignal: handle.signal,
              onRender,
            })}
          </>
        )}
      </div>
    )
  }
}

const recorderCard = css({
  display: 'grid',
  gap: '10px',
  padding: '12px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const cardTitle = css({ fontSize: typeScale.sm, fontWeight: 700, color: color.text })
const subTitle = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.textSecondary })
const screenTitle = css({ fontSize: typeScale.sm, fontWeight: 700, color: color.text })
const rowBetween = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
})
const chipRow = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' })
const screenBox = css({
  display: 'grid',
  gap: '10px',
  padding: '10px',
  borderRadius: '6px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surfaceSubtle,
})
const fieldGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
  gap: '8px',
})
const fieldCell = css({
  display: 'grid',
  gap: '4px',
  padding: '6px 8px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const fieldLabel = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.text })
const fieldNameText = css({ fontSize: typeScale.xs, color: color.text })
const gridWrap = css({ display: 'grid', gap: '4px' })
const gridRowsCol = css({ display: 'grid', gap: '4px' })
const gridRowBtn = css({
  appearance: 'none',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '10px',
  padding: '6px 8px',
  borderRadius: '5px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.text,
  fontSize: typeScale.xs,
  cursor: 'pointer',
  textAlign: 'left',
  fontFamily: 'inherit',
  '&:hover': { borderColor: color.brand },
})
const gridRowActive = css({
  appearance: 'none',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '10px',
  padding: '6px 8px',
  borderRadius: '5px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
  color: color.text,
  fontSize: typeScale.xs,
  cursor: 'pointer',
  textAlign: 'left',
  fontFamily: 'inherit',
})
const gridCellSpan = css({ fontSize: typeScale.xs, color: color.textSecondary })
const tapeHeader = css({ paddingTop: '2px' })
const tapeCol = css({ display: 'grid', gap: '5px' })
const tapeRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  padding: '5px 8px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const monoChip = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  padding: '1px 5px',
  borderRadius: '4px',
  background: color.page,
  color: color.text,
})
const valueChip = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  padding: '1px 5px',
  borderRadius: '4px',
  background: color.brandTint,
  color: color.brand,
  fontWeight: 600,
})
const mutedMono = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.textSecondary,
})
const mutedTiny = css({ fontSize: typeScale.xxs, color: color.textSecondary })
const mutedText = css({ fontSize: typeScale.xs, color: color.textSecondary })
const presetChipBtn = css({
  appearance: 'none',
  padding: '2px 8px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.text,
  fontSize: typeScale.xxs,
  fontFamily: font.mono,
  cursor: 'pointer',
  '&:hover': { borderColor: color.brand, color: color.brand, background: color.brandTint },
})
const paramBtn = css({
  appearance: 'none',
  padding: '1px 6px',
  borderRadius: '4px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  fontFamily: 'inherit',
})
const paramBtnActive = css({
  appearance: 'none',
  padding: '1px 6px',
  borderRadius: '4px',
  border: `1px solid ${color.brand}`,
  background: color.brandTint,
  color: color.brand,
  fontSize: typeScale.xxs,
  fontWeight: 700,
  cursor: 'pointer',
  fontFamily: 'inherit',
})
const miniRemoveBtn = css({
  appearance: 'none',
  padding: '1px 5px',
  borderRadius: '4px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.danger,
  fontSize: typeScale.xxs,
  fontWeight: 700,
  cursor: 'pointer',
})
const dragGripBtn = css({
  appearance: 'none',
  padding: '1px 4px',
  borderRadius: '4px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  lineHeight: 1,
  cursor: 'grab',
  touchAction: 'none',
  '&:hover': { borderColor: color.brand, color: color.brand },
})
const actionMenuBtn = css({
  appearance: 'none',
  padding: '1px 6px',
  borderRadius: '4px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.text,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { borderColor: color.brand, color: color.brand },
})
const menuBox = css({
  display: 'grid',
  gap: '1px',
  padding: '4px',
  borderRadius: '6px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
})
const menuHeading = css({
  padding: '2px 5px',
  fontSize: typeScale.xxs,
  fontWeight: 700,
  color: color.textSecondary,
})
const menuItemBtn = css({
  appearance: 'none',
  padding: '3px 6px',
  borderRadius: '4px',
  border: 'none',
  background: 'transparent',
  color: color.text,
  fontSize: typeScale.xs,
  textAlign: 'left',
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { background: color.brandTint, color: color.brand },
})
const tapeRowDragging = css({
  borderColor: color.brand,
  background: color.brandTint,
})
