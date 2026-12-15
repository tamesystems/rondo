import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import {
  Banner,
  Button,
  color,
  createDomSampler,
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
  compileRecordedSessionToFormRequest,
  createIdleRecorderSession,
  listRecorderPresetForms,
  recordFormInteraction,
  removeRecordedAction,
  startFormRecorderSession,
  toggleRecordedActionParameterized,
  toggleRecorderReturnControl,
  type FormRecorderSession,
} from './form-recorder.ts'
import type { StudioReadClient } from './studio-client.ts'

export interface FormRecorderPanelProps {
  readonly doc: FormRequestDoc
  readonly studioClient: StudioReadClient
  readonly onApplyCompiled: (nextDoc: FormRequestDoc) => void
}

function renderRecordedTape(options: {
  readonly session: FormRecorderSession
  readonly draggingActionId: string | undefined
  readonly onToggleParam?: ((id: string) => void) | undefined
  readonly onRemove?: ((id: string) => void) | undefined
  readonly onStartDrag?:
    | ((actionId: string, event: PointerEvent, sourceEl: HTMLElement) => void)
    | undefined
}): RemixNode {
  const { session, draggingActionId, onToggleParam, onRemove, onStartDrag } = options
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
          mix={[tapeRow, ...(draggingActionId === act.id ? [tapeRowDragging] : [])]}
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
              aria-label={`Remove recorded action ${idx + 1}`}
              mix={[miniRemoveBtn, on('click', () => onRemove?.(act.id))]}
            >
              ×
            </button>
          </div>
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
  previewSession: FormRecorderSession | undefined
  tapeHostEl: HTMLElement | undefined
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

function beginRecorderActionDrag(
  local: RecorderLocalState,
  actionId: string,
  event: PointerEvent,
  sourceEl: HTMLElement,
  ownerSignal: AbortSignal,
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
      label: candidate.id,
      move: candidate.state === local.session ? null : { actionId, toIndex: candidate.index },
      state: () => candidate.state,
    }))
  const dragTicket = {
    generation: local.session.generation,
    revision: local.session.revision,
  }
  const ticketChanged = (): boolean =>
    local.session.generation !== dragTicket.generation ||
    local.session.revision !== dragTicket.revision
  const showStaleNotice = (): void => {
    local.notice = {
      headline: 'Move cancelled',
      detail: 'The recording changed while you were dragging. The action stayed where it was.',
    }
  }
  local.notice = undefined
  startDeclarativeDrag({
    event,
    sourceEl,
    hostEl,
    dragKey: actionId,
    signal: ownerSignal,
    sampler: createDomSampler<RecorderActionDragMove, FormRecorderSession>({
      hostEl,
      dragKey: actionId,
      renderCandidate: (candSession) =>
        renderRecordedTape({ session: candSession, draggingActionId: actionId }),
    }),
    dragSpec: d.closest(candidates, { stickiness: 6 }).withFloating().whenOutside('origin'),
    onPreview: (next, activeId) => {
      local.previewSession = next
      local.draggingActionId = activeId
      onRender()
    },
    onCommit: (next) => {
      local.draggingActionId = undefined
      local.previewSession = undefined
      if (ticketChanged()) {
        showStaleNotice()
        onRender()
        return
      }
      local.session = next
      local.notice = undefined
      onRender()
    },
    onCancel: () => {
      local.draggingActionId = undefined
      local.previewSession = undefined
      if (ticketChanged()) {
        showStaleNotice()
      }
      onRender()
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
    notice: undefined,
  }
  const onRender = () => requestRender(handle)

  return () => {
    const { doc, studioClient, onApplyCompiled } = handle.props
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
            <div mix={tapeHeader}>
              <span mix={subTitle}>
                Recorded Action Tape ({activeSession.actions.length}) · Return IDs:{' '}
                {activeSession.returnControlIds.join('|') || 'none'}
              </span>
            </div>
            <div
              mix={ref((el: HTMLDivElement) => {
                local.tapeHostEl = el
              })}
            >
              {renderRecordedTape({
                session: activeSession,
                draggingActionId: local.draggingActionId,
                onToggleParam: (id) => {
                  local.session = toggleRecordedActionParameterized(local.session, id)
                  onRender()
                },
                onRemove: (id) => {
                  local.session = removeRecordedAction(local.session, id)
                  onRender()
                },
                onStartDrag: (actionId, ev, sourceEl) =>
                  beginRecorderActionDrag(local, actionId, ev, sourceEl, handle.signal, onRender),
              })}
            </div>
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
const tapeRowDragging = css({
  borderColor: color.brand,
  background: color.brandTint,
})
