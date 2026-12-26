import { css, on, type RemixNode } from 'remix/component'

import { assertNever } from '@tamesystems/rondo-host'
import {
  Banner,
  Button,
  DateField,
  Icon,
  lightColor,
  LookupField,
  muted,
  SegmentedControl,
  SelectField,
  StatusBadge,
  SwitchField,
  TextAreaField,
  TextField,
  TextInput,
  twoColumns,
  type Tone,
} from '@tamesystems/rondo-ui'

import {
  clampQuantityValue,
  mapRowsToLookupOptions,
  resolveQuantityUnit,
  resolveSelectOptions,
  resolveUdcError,
  uiStateKey,
} from '../block-viewmodels.ts'
import { dragTargetKey, type StackDragTarget } from '../drag-candidates.ts'
import { evaluatePredicate, formatDisplayValue, readPath, type EvalContext } from '../eval.ts'
import { evaluateGeofence, formatLocationSummary, parseLocationValue } from '../geo.ts'
import {
  formatScaleWeightSummary,
  mergeRfidBatch,
  parseRfidBurstInput,
  parseScaleWeightValue,
  readRfidBatchState,
  validateScaleWeightReading,
} from '../peripherals.ts'
import {
  deleteSavedQuery,
  loadSavedQueries,
  saveFilterQuery,
  type SavedFilterQuery,
} from '../saved-queries.ts'
import {
  encodeSignatureRasterPng,
  type SignaturePoint,
  type SignatureStroke,
} from '../signature.ts'
import type { ActionButtonSpec, FormFieldSpec, StackBlock } from '../spec.ts'
import {
  actionRow,
  fieldAddRow,
  filterFormRow,
  formActionRow,
  fullSpanField,
  handheldFieldWrap,
  quantityInputWrap,
  quantityRow,
  quantityStepGroup,
  requiredField,
  requiredHint,
  savedQueriesBar,
  savedQueriesLabel,
  savedQueriesRow,
  savedQueryComposer,
  savedQueryDelBtn,
  savedQueryPillBtn,
  savedQueryPillWrap,
  scanActionGroup,
  scanRow,
  sigCanvasStyle,
  singleColumn,
  stackGap,
  writeCueNote,
} from './block-styles.ts'
import {
  TONE_ICONS,
  tr,
  trOpt,
  type BlockCallbacks,
  type StackCanvasEditor,
} from './block-types.ts'
import {
  isFieldSelected,
  renderActionButton,
  wrapSelectable,
  wrapSubInspectTarget,
} from './canvas-decorator.tsx'

function defaultSearchModePlaceholder(mode: {
  readonly kind: 'scan' | 'text' | 'date'
  readonly label: string
  readonly placeholder?: string | undefined
}): string {
  if (mode.placeholder !== undefined && mode.placeholder.trim() !== '') {
    return mode.placeholder
  }
  if (mode.kind === 'date') {
    return 'YYYY-MM-DD'
  }
  if (mode.kind === 'scan') {
    return `Scan ${mode.label}…`
  }
  return `Search by ${mode.label}…`
}

const lookupModeStack = css({ display: 'grid', gap: '6px' })

function resolveActiveLookupMode(
  field: FormFieldSpec,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
) {
  const modes = field.searchModes ?? []
  const modeStateKey = `__search_mode_${field.id}`
  const rawModeId = typeof ctx.state[modeStateKey] === 'string' ? ctx.state[modeStateKey] : ''
  const activeMode = modes.find((m) => m.id === rawModeId) ?? modes[0]
  const bindingKey = activeMode?.binding ?? field.lookupBinding
  const queryInput = activeMode?.queryInput ?? field.lookupQueryInput ?? 'Query'
  const placeholder =
    activeMode !== undefined
      ? defaultSearchModePlaceholder(activeMode)
      : trOpt(callbacks, `field.${field.id}.placeholder`, field.placeholder)
  return { modes, modeStateKey, activeMode, bindingKey, queryInput, placeholder }
}

function renderLookupFieldControl(
  field: FormFieldSpec,
  value: string,
  ctx: EvalContext,
  disabled: boolean,
  error: string | undefined,
  callbacks: BlockCallbacks,
  onChange: (next: unknown) => void,
): RemixNode {
  const { modes, modeStateKey, activeMode, bindingKey, queryInput, placeholder } =
    resolveActiveLookupMode(field, ctx, callbacks)
  const lookupQuery = callbacks.onLookupQuery
  const onSearch =
    bindingKey && callbacks.editor === undefined && lookupQuery !== undefined
      ? async (term: string) => {
          const rows = await lookupQuery(bindingKey, queryInput, term)
          return mapRowsToLookupOptions(rows, field.lookupValueKey, field.lookupLabelKey)
        }
      : undefined
  const lookupNode = (
    <LookupField
      id={field.id}
      label={tr(callbacks, `field.${field.id}.label`, field.label)}
      value={value}
      options={resolveSelectOptions(field, ctx)}
      placeholder={placeholder}
      hint={trOpt(callbacks, `field.${field.id}.hint`, field.hint)}
      error={error}
      disabled={disabled}
      onChange={onChange}
      onSearch={onSearch}
    />
  )
  if (modes.length === 0) {
    return lookupNode
  }
  return (
    <div mix={lookupModeStack}>
      <SegmentedControl
        ariaLabel={`${field.label} search mode`}
        size="sm"
        value={activeMode?.id ?? ''}
        options={modes.map((mode) => ({ value: mode.id, label: mode.label }))}
        onChange={(nextModeId) => callbacks.onSetState(modeStateKey, nextModeId)}
      />
      {lookupNode}
    </div>
  )
}

function resolveQuantityLabel(
  field: FormFieldSpec,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): string {
  const baseLabel = tr(callbacks, `field.${field.id}.label`, field.label)
  const unitLabel = resolveQuantityUnit(field, ctx)
  return unitLabel !== '' ? `${baseLabel} (${unitLabel})` : baseLabel
}

function isQuantityDecDisabled(
  field: FormFieldSpec,
  isBlank: boolean,
  parsed: number,
  disabled: boolean,
): boolean {
  if (disabled) {
    return true
  }
  if (isBlank) {
    return field.min === undefined || field.min >= 0
  }
  return Number.isFinite(parsed) && field.min !== undefined && parsed <= field.min
}

function quantityStepperState(field: FormFieldSpec, value: string, disabled: boolean) {
  const isBlank = value.trim() === ''
  const parsed = isBlank ? Number.NaN : Number(value)
  const hasNum = Number.isFinite(parsed)
  const atMax = hasNum && field.max !== undefined && parsed >= field.max
  return {
    baseNum: hasNum ? parsed : (field.min ?? 0),
    decDisabled: isQuantityDecDisabled(field, isBlank, parsed, disabled),
    incDisabled: disabled || atMax,
  }
}

function renderQuantityFieldControl(
  field: FormFieldSpec,
  value: string,
  ctx: EvalContext,
  disabled: boolean,
  error: string | undefined,
  callbacks: BlockCallbacks,
  onChange: (next: unknown) => void,
): RemixNode {
  const step = field.step ?? 1
  const { baseNum, decDisabled, incDisabled } = quantityStepperState(field, value, disabled)
  const adjust = (delta: number) =>
    onChange(String(clampQuantityValue(baseNum, delta, field.min, field.max)))
  return (
    <div mix={handheldFieldWrap}>
      <div mix={quantityRow}>
        <div mix={quantityInputWrap}>
          <TextField
            id={field.id}
            type="number"
            label={resolveQuantityLabel(field, ctx, callbacks)}
            value={value}
            min={field.min}
            max={field.max}
            step={field.step}
            placeholder={trOpt(callbacks, `field.${field.id}.placeholder`, field.placeholder)}
            hint={trOpt(callbacks, `field.${field.id}.hint`, field.hint)}
            error={error}
            disabled={disabled}
            onChange={onChange}
          />
        </div>
        <div mix={quantityStepGroup}>
          <Button
            size="sm"
            variant="secondary"
            ariaLabel="Decrease quantity"
            disabled={decDisabled}
            onPress={() => adjust(-step)}
          >
            −
          </Button>
          <Button
            size="sm"
            variant="secondary"
            ariaLabel="Increase quantity"
            disabled={incDisabled}
            onPress={() => adjust(step)}
          >
            +
          </Button>
        </div>
      </div>
    </div>
  )
}

function renderScanFieldControl(
  field: FormFieldSpec,
  value: string,
  ctx: EvalContext,
  disabled: boolean,
  error: string | undefined,
  callbacks: BlockCallbacks,
  onChange: (next: unknown) => void,
): RemixNode {
  const scanClass = readPath(ctx.state, uiStateKey.scanClass(field.id)) as
    | { readonly label?: string; readonly tone?: Tone }
    | undefined
  const badgeTone: Tone = scanClass?.tone ?? 'info'
  return (
    <div
      mix={[
        handheldFieldWrap,
        on('keydown', (event) => {
          if (event.key === 'Enter' && !disabled && callbacks.editor === undefined) {
            event.preventDefault()
            callbacks.onScan?.(field, value)
          }
        }),
      ]}
    >
      <div mix={scanRow}>
        <div mix={quantityInputWrap}>
          <TextField
            id={field.id}
            label={tr(callbacks, `field.${field.id}.label`, field.label)}
            value={value}
            maxLength={field.maxLength}
            placeholder={
              trOpt(callbacks, `field.${field.id}.placeholder`, field.placeholder) ??
              'Scan barcode or type value'
            }
            hint={trOpt(callbacks, `field.${field.id}.hint`, field.hint)}
            error={error}
            disabled={disabled}
            onChange={onChange}
          />
        </div>
        <div mix={scanActionGroup}>
          {scanClass?.label ? (
            <StatusBadge tone={badgeTone} icon={TONE_ICONS[badgeTone]} label={scanClass.label} />
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled || value.trim() === ''}
            onPress={() => callbacks.onScan?.(field, value)}
          >
            Scan
          </Button>
        </div>
      </div>
    </div>
  )
}

const WEB_SIG_STROKES = new Map<string, SignatureStroke[]>()

function canvasPointFromEvent(event: PointerEvent, canvas: HTMLCanvasElement): SignaturePoint {
  const rect = canvas.getBoundingClientRect()
  const scaleX = rect.width > 0 ? canvas.width / rect.width : 1
  const scaleY = rect.height > 0 ? canvas.height / rect.height : 1
  return {
    x: Math.max(0, Math.min(canvas.width, Math.round((event.clientX - rect.left) * scaleX))),
    y: Math.max(0, Math.min(canvas.height, Math.round((event.clientY - rect.top) * scaleY))),
  }
}

function drawCanvasStroke(ctx2d: CanvasRenderingContext2D, stroke: SignatureStroke): void {
  const first = stroke[0]
  if (first === undefined) {
    return
  }
  ctx2d.beginPath()
  ctx2d.moveTo(first.x, first.y)
  for (let i = 1; i < stroke.length; i += 1) {
    const pt = stroke[i]
    if (pt !== undefined) {
      ctx2d.lineTo(pt.x, pt.y)
    }
  }
  ctx2d.stroke()
}

function redrawSignatureCanvas(
  canvas: HTMLCanvasElement,
  strokes: readonly SignatureStroke[],
): void {
  const ctx2d = canvas.getContext('2d')
  if (!ctx2d) {
    return
  }
  ctx2d.clearRect(0, 0, canvas.width, canvas.height)
  ctx2d.strokeStyle = lightColor.text
  ctx2d.lineWidth = 2
  ctx2d.lineCap = 'round'
  for (const stroke of strokes) {
    drawCanvasStroke(ctx2d, stroke)
  }
}

function renderSignatureFieldControl(
  field: FormFieldSpec,
  value: string,
  disabled: boolean,
  error: string | undefined,
  callbacks: BlockCallbacks,
  onChange: (next: unknown) => void,
): RemixNode {
  const signed = value.trim() !== ''
  const isPng = value.startsWith('data:image/png')
  const label = tr(callbacks, `field.${field.id}.label`, field.label)
  const hint = trOpt(callbacks, `field.${field.id}.hint`, field.hint)
  let drawing = false

  const saveCanvasPng = () => {
    const strokes = WEB_SIG_STROKES.get(field.id) ?? [
      [
        { x: 24, y: 64 },
        { x: 180, y: 56 },
      ],
    ]
    const png = encodeSignatureRasterPng(strokes, { fileName: `${field.id}-signature.png` })
    onChange(png.dataUri)
  }

  let sigStatusLabel = 'Unsigned'
  if (isPng) {
    sigStatusLabel = 'Signed (PNG)'
  } else if (signed) {
    sigStatusLabel = 'Signed'
  }

  return (
    <div mix={handheldFieldWrap}>
      <canvas
        width={320}
        height={100}
        aria-label={`${label} signature canvas`}
        mix={[
          sigCanvasStyle,
          on('pointerdown', (event) => {
            if (disabled) {
              return
            }
            drawing = true
            const pt = canvasPointFromEvent(event, event.currentTarget)
            const list = [...(WEB_SIG_STROKES.get(field.id) ?? []), [pt]]
            WEB_SIG_STROKES.set(field.id, list)
            redrawSignatureCanvas(event.currentTarget, list)
          }),
          on('pointermove', (event) => {
            if (!drawing || disabled) {
              return
            }
            const pt = canvasPointFromEvent(event, event.currentTarget)
            const existing = WEB_SIG_STROKES.get(field.id) ?? []
            if (existing.length > 0) {
              const last = existing[existing.length - 1] ?? []
              const updated = [...existing.slice(0, -1), [...last, pt]]
              WEB_SIG_STROKES.set(field.id, updated)
              redrawSignatureCanvas(event.currentTarget, updated)
            }
          }),
          on('pointerup', () => {
            drawing = false
          }),
        ]}
      />
      <div mix={scanRow}>
        <div mix={quantityInputWrap}>
          <TextField
            id={field.id}
            label={label}
            value={isPng ? '' : value}
            placeholder={
              trOpt(callbacks, `field.${field.id}.placeholder`, field.placeholder) ??
              'Type full name or draw above'
            }
            hint={hint}
            error={error}
            disabled={disabled}
            onChange={onChange}
          />
        </div>
        <div mix={scanActionGroup}>
          <StatusBadge
            tone={signed ? 'success' : 'neutral'}
            icon={signed ? 'check' : 'minusCircle'}
            label={sigStatusLabel}
          />
          {!disabled ? (
            <Button size="sm" variant="primary" onPress={saveCanvasPng}>
              Save PNG
            </Button>
          ) : null}
          {signed && !disabled ? (
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                WEB_SIG_STROKES.delete(field.id)
                onChange('')
              }}
            >
              Clear
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function renderLocationFieldControl(
  field: FormFieldSpec,
  rawVal: unknown,
  disabled: boolean,
  error: string | undefined,
  callbacks: BlockCallbacks,
  onChange: (next: unknown) => void,
): RemixNode {
  const parsed = parseLocationValue(rawVal)
  const display = parsed ? formatLocationSummary(parsed) : formatDisplayValue(rawVal)
  const fenceCheck = parsed && field.geofence ? evaluateGeofence(parsed, field.geofence) : undefined
  const label = tr(callbacks, `field.${field.id}.label`, field.label)
  const hint = trOpt(callbacks, `field.${field.id}.hint`, field.hint)
  const captureBrowserGps = () => {
    const geo = typeof navigator !== 'undefined' ? navigator.geolocation : undefined
    if (!geo) {
      return
    }
    geo.getCurrentPosition((pos) => {
      onChange({
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        accuracyMeters: Math.round(pos.coords.accuracy),
        capturedAt: new Date().toISOString(),
      })
    })
  }
  return (
    <div mix={handheldFieldWrap}>
      <div mix={scanRow}>
        <div mix={quantityInputWrap}>
          <TextField
            id={field.id}
            label={label}
            value={display}
            placeholder={
              trOpt(callbacks, `field.${field.id}.placeholder`, field.placeholder) ??
              '39.96120, -82.99880'
            }
            hint={hint}
            error={error}
            disabled={disabled}
            onChange={onChange}
          />
        </div>
        <div mix={scanActionGroup}>
          {fenceCheck ? (
            <StatusBadge
              tone={fenceCheck.inside ? 'success' : 'warning'}
              icon={fenceCheck.inside ? 'check' : 'alert'}
              label={
                fenceCheck.inside
                  ? `In geofence (${fenceCheck.distanceMeters}m)`
                  : `Outside geofence (${fenceCheck.distanceMeters}m)`
              }
            />
          ) : null}
          <Button size="sm" variant="secondary" disabled={disabled} onPress={captureBrowserGps}>
            Capture GPS
          </Button>
        </div>
      </div>
    </div>
  )
}

function renderRfidBatchFieldControl(
  field: FormFieldSpec,
  rawVal: unknown,
  disabled: boolean,
  error: string | undefined,
  callbacks: BlockCallbacks,
  onChange: (next: unknown) => void,
): RemixNode {
  const epcs = readRfidBatchState(rawVal)
  const label = tr(callbacks, `field.${field.id}.label`, field.label)
  const hint =
    trOpt(callbacks, `field.${field.id}.hint`, field.hint) ??
    'Enter or scan comma/newline-separated UHF EPC tags (Zebra RFD40/8500).'
  const addSimulatedBurst = () => {
    const prefix = field.rfid?.epcPrefix || '3034257BF4'
    const base = epcs.length + 1
    const burst = [
      `${prefix}${String(base).padStart(6, '0')}`,
      `${prefix}${String(base + 1).padStart(6, '0')}`,
      `${prefix}${String(base + 2).padStart(6, '0')}`,
    ]
    const merged = mergeRfidBatch(epcs, burst, field.rfid)
    onChange(merged.epcs)
  }
  return (
    <div mix={handheldFieldWrap}>
      <div mix={scanRow}>
        <div mix={quantityInputWrap}>
          <TextField
            id={field.id}
            label={label}
            value={epcs.join(', ')}
            placeholder={field.placeholder ?? '3034257BF4000001, 3034257BF4000002'}
            hint={hint}
            error={error}
            disabled={disabled}
            onChange={(text) => {
              const merged = mergeRfidBatch([], parseRfidBurstInput(text), field.rfid)
              onChange(merged.epcs)
            }}
          />
        </div>
        <div mix={scanActionGroup}>
          <StatusBadge
            tone={epcs.length > 0 ? 'success' : 'neutral'}
            icon={epcs.length > 0 ? 'check' : 'info'}
            label={`${epcs.length} ${epcs.length === 1 ? 'EPC' : 'EPCs'}`}
          />
          <Button size="sm" variant="secondary" disabled={disabled} onPress={addSimulatedBurst}>
            Read RFID Burst
          </Button>
          {epcs.length > 0 ? (
            <Button size="sm" variant="ghost" disabled={disabled} onPress={() => onChange([])}>
              Clear
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function renderScaleBadge(
  reading: ReturnType<typeof parseScaleWeightValue>,
  valid: boolean,
): RemixNode {
  if (reading === undefined) {
    return null
  }
  return (
    <StatusBadge
      tone={valid ? 'success' : 'warning'}
      icon={valid ? 'check' : 'alert'}
      label={valid ? `${reading.netWeight} ${reading.unit}` : 'Check Scale'}
    />
  )
}

function renderScaleWeightFieldControl(
  field: FormFieldSpec,
  rawVal: unknown,
  disabled: boolean,
  error: string | undefined,
  callbacks: BlockCallbacks,
  onChange: (next: unknown) => void,
): RemixNode {
  const reading = parseScaleWeightValue(rawVal)
  const validation = validateScaleWeightReading(reading, field.scale)
  const expectedUnit = field.scale?.expectedUnit ?? 'LB'
  const fieldError = error ?? (reading && !validation.valid ? validation.reason : undefined)
  const captureScaleSample = () => {
    const tare = reading?.tareWeight ?? 0
    onChange({
      grossWeight: 142.5,
      tareWeight: tare,
      netWeight: Math.round((142.5 - tare) * 10_000) / 10_000,
      unit: expectedUnit,
      stable: true,
      capturedAt: new Date().toISOString(),
    })
  }
  const applyTare = () => {
    const gross = reading?.grossWeight ?? 0
    onChange({
      grossWeight: gross,
      tareWeight: gross,
      netWeight: 0,
      unit: reading?.unit ?? expectedUnit,
      stable: true,
      capturedAt: new Date().toISOString(),
    })
  }
  return (
    <div mix={handheldFieldWrap}>
      <div mix={scanRow}>
        <div mix={quantityInputWrap}>
          <TextField
            id={field.id}
            label={tr(callbacks, `field.${field.id}.label`, field.label)}
            value={reading ? formatScaleWeightSummary(reading) : formatDisplayValue(rawVal)}
            placeholder={field.placeholder ?? `ST,GS,+00142.50 ${expectedUnit}`}
            hint={trOpt(callbacks, `field.${field.id}.hint`, field.hint)}
            error={fieldError}
            disabled={disabled}
            onChange={(text) => onChange(parseScaleWeightValue(text) ?? text)}
          />
        </div>
        <div mix={scanActionGroup}>
          {renderScaleBadge(reading, validation.valid)}
          {field.scale?.allowTare !== false ? (
            <Button size="sm" variant="ghost" disabled={disabled} onPress={applyTare}>
              Tare
            </Button>
          ) : null}
          {callbacks.editor !== undefined ? (
            <Button size="sm" variant="secondary" disabled={disabled} onPress={captureScaleSample}>
              Capture Weight
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function renderExtendedFieldControl(
  field: FormFieldSpec,
  rawVal: unknown,
  disabled: boolean,
  error: string | undefined,
  callbacks: BlockCallbacks,
  onChange: (next: unknown) => void,
): RemixNode | undefined {
  if (field.kind === 'signature') {
    return renderSignatureFieldControl(
      field,
      formatDisplayValue(rawVal),
      disabled,
      error,
      callbacks,
      onChange,
    )
  }
  if (field.kind === 'location') {
    return renderLocationFieldControl(field, rawVal, disabled, error, callbacks, onChange)
  }
  if (field.kind === 'rfidBatch') {
    return renderRfidBatchFieldControl(field, rawVal, disabled, error, callbacks, onChange)
  }
  if (field.kind === 'scaleWeight') {
    return renderScaleWeightFieldControl(field, rawVal, disabled, error, callbacks, onChange)
  }
  return undefined
}

const EXTENDED_FIELD_KINDS: ReadonlySet<string> = new Set([
  'signature',
  'location',
  'rfidBatch',
  'scaleWeight',
])

function isExtendedFieldKind(
  kind: FormFieldSpec['kind'],
): kind is 'signature' | 'location' | 'rfidBatch' | 'scaleWeight' {
  return EXTENDED_FIELD_KINDS.has(kind)
}

function renderControlForField(
  field: FormFieldSpec,
  ctx: EvalContext,
  disabled: boolean,
  error: string | undefined,
  callbacks: BlockCallbacks,
  onChange: (next: unknown) => void,
): RemixNode {
  const rawVal = readPath(ctx.state, field.stateKey)
  if (isExtendedFieldKind(field.kind)) {
    return renderExtendedFieldControl(field, rawVal, disabled, error, callbacks, onChange)
  }
  const value = formatDisplayValue(rawVal)
  const label = tr(callbacks, `field.${field.id}.label`, field.label)
  const hint = trOpt(callbacks, `field.${field.id}.hint`, field.hint)
  const placeholder = trOpt(callbacks, `field.${field.id}.placeholder`, field.placeholder)
  switch (field.kind) {
    case 'select':
      return (
        <SelectField
          id={field.id}
          label={label}
          value={value}
          options={resolveSelectOptions(field, ctx)}
          placeholder={placeholder}
          hint={hint}
          error={error}
          disabled={disabled}
          onChange={onChange}
        />
      )
    case 'lookup':
      return renderLookupFieldControl(field, value, ctx, disabled, error, callbacks, onChange)
    case 'date':
      return (
        <DateField
          id={field.id}
          label={label}
          value={value}
          dateFormat={callbacks.localePrefs?.dateFormat}
          hint={hint}
          error={error}
          disabled={disabled}
          onChange={onChange}
        />
      )
    case 'switch':
      return (
        <SwitchField
          id={field.id}
          label={label}
          checked={Boolean(readPath(ctx.state, field.stateKey))}
          hint={hint}
          error={error}
          disabled={disabled}
          onChange={onChange}
        />
      )
    case 'textarea':
      return (
        <TextAreaField
          id={field.id}
          label={label}
          value={value}
          rows={field.rows}
          maxLength={field.maxLength}
          placeholder={placeholder}
          hint={hint}
          error={error}
          disabled={disabled}
          onChange={onChange}
        />
      )
    case 'quantity':
      return renderQuantityFieldControl(field, value, ctx, disabled, error, callbacks, onChange)
    case 'scan':
      return renderScanFieldControl(field, value, ctx, disabled, error, callbacks, onChange)
    case 'number':
      return (
        <TextField
          id={field.id}
          type="number"
          label={label}
          value={value}
          min={field.min}
          max={field.max}
          step={field.step}
          placeholder={placeholder}
          hint={hint}
          error={error}
          disabled={disabled}
          onChange={onChange}
        />
      )
    case 'text':
      return (
        <TextField
          id={field.id}
          label={label}
          value={value}
          maxLength={field.maxLength}
          placeholder={placeholder}
          hint={hint}
          error={error}
          disabled={disabled}
          onChange={onChange}
        />
      )
    default:
      return assertNever(field.kind)
  }
}

function isFullSpanFormField(field: FormFieldSpec): boolean {
  return field.colSpan === 2 || (field.colSpan === undefined && field.kind === 'textarea')
}

function wrapFieldInEditor(options: {
  readonly formId: string
  readonly field: FormFieldSpec
  readonly visible: boolean
  readonly isFullSpan: boolean
  readonly control: RemixNode
  readonly editor: StackCanvasEditor
  readonly cardId: string
}): RemixNode {
  const { formId, field, visible, isFullSpan, control, editor, cardId } = options
  const fieldTarget: StackDragTarget = { kind: 'field', cardId, formId, fieldId: field.id }
  const dragId = dragTargetKey(fieldTarget)
  const wrapped = wrapSelectable({
    key: field.id,
    kindLabel: field.required ? 'Field · Required' : 'Field',
    ariaLabel: `Select field ${field.label}`,
    selected: isFieldSelected(editor.selection, cardId, formId, field.id),
    dragId,
    dragging: editor.activeDragId === dragId,
    conditionalHidden: !visible,
    inertInner: true,
    onSelect: () => editor.onSelectField?.(cardId, formId, field.id),
    onDragPointerDown: editor.onDragPointerDown
      ? (event, el) => editor.onDragPointerDown?.(fieldTarget, event, el)
      : undefined,
    microActions: editor.onOpenMoveMenu
      ? { onMoveTo: (anchor) => editor.onOpenMoveMenu?.(fieldTarget, anchor) }
      : undefined,
    children: control,
  })
  return isFullSpan ? (
    <div key={field.id} mix={fullSpanField}>
      {wrapped}
    </div>
  ) : (
    wrapped
  )
}

function handleRuntimeFieldChange(
  field: FormFieldSpec,
  next: unknown,
  callbacks: BlockCallbacks,
): void {
  if (callbacks.editor !== undefined) {
    return
  }
  if (callbacks.onSetFieldValue !== undefined) {
    callbacks.onSetFieldValue(field, next)
    return
  }
  callbacks.onSetState(field.stateKey, next)
}

function renderRuntimeFieldNode(options: {
  readonly formId: string
  readonly field: FormFieldSpec
  readonly isFullSpan: boolean
  readonly control: RemixNode
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { formId, field, isFullSpan, control, callbacks } = options
  if (callbacks.inspectMode && callbacks.onInspectTarget) {
    return wrapSubInspectTarget({
      key: field.id,
      tagLabel: 'Edit Field',
      ariaLabel: `Inspect field ${field.label} in Design mode`,
      selection: { kind: 'field', cardId: callbacks.cardId, formId, fieldId: field.id },
      onInspectTarget: callbacks.onInspectTarget,
      fullSpan: isFullSpan,
      children: control,
    })
  }
  return (
    <div
      key={field.id}
      mix={[isFullSpan ? fullSpanField : undefined, field.required ? requiredField : undefined]}
    >
      {control}
    </div>
  )
}

function renderField(
  formId: string,
  field: FormFieldSpec,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const visible = field.visible === undefined || evaluatePredicate(field.visible, ctx)
  const editor = callbacks.editor
  if (!visible && editor === undefined) {
    return null
  }
  const disabled =
    editor === undefined &&
    (callbacks.busy || (field.disabled !== undefined && evaluatePredicate(field.disabled, ctx)))
  const error =
    editor === undefined
      ? (callbacks.fieldErrors?.[field.stateKey] ?? resolveUdcError(field, ctx))
      : undefined
  const control = renderControlForField(field, ctx, disabled, error, callbacks, (next) =>
    handleRuntimeFieldChange(field, next, callbacks),
  )
  const isFullSpan = isFullSpanFormField(field)
  if (editor === undefined) {
    return renderRuntimeFieldNode({ formId, field, isFullSpan, control, callbacks })
  }
  return wrapFieldInEditor({
    formId,
    field,
    visible,
    isFullSpan,
    control,
    editor,
    cardId: callbacks.cardId,
  })
}

function findPrimaryLookupButton(
  block: Extract<StackBlock, { kind: 'form' }>,
): ActionButtonSpec | undefined {
  return block.actions.find((btn) =>
    btn.actions.some((step) => step.type === 'callOrchestration' && step.confirm !== true),
  )
}

function readSavedQueryList(
  ctx: EvalContext,
  userId: string,
  formKey: string,
  stateKey: string,
): SavedFilterQuery[] {
  const fromState = readPath(ctx.state, stateKey)
  if (Array.isArray(fromState)) {
    return fromState as SavedFilterQuery[]
  }
  return loadSavedQueries(userId, formKey)
}

function renderSavedQuerySaveComposer(options: {
  readonly draftName: string
  readonly nameKey: string
  readonly openKey: string
  readonly onSave: () => void
  readonly callbacks: BlockCallbacks
}): RemixNode {
  const { draftName, nameKey, openKey, onSave, callbacks } = options
  return (
    <div mix={savedQueryComposer}>
      <TextInput
        type="text"
        size="xs"
        ariaLabel="Saved query name"
        placeholder="e.g. Plant 30 Credit Holds"
        value={draftName}
        onChange={(nextVal) => callbacks.onSetState(nameKey, nextVal)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && draftName.trim() !== '') {
            event.preventDefault()
            onSave()
          }
        }}
      />
      <Button size="sm" variant="primary" disabled={draftName.trim() === ''} onPress={onSave}>
        Save
      </Button>
      <Button size="sm" variant="ghost" onPress={() => callbacks.onSetState(openKey, false)}>
        Cancel
      </Button>
    </div>
  )
}

function renderSavedQueriesStrip(
  block: Extract<StackBlock, { kind: 'form' }>,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): { readonly topStrip: RemixNode; readonly inlineSaveTrigger: RemixNode } {
  const primaryBtn = findPrimaryLookupButton(block)
  if (callbacks.editor !== undefined || block.fields.length === 0 || primaryBtn === undefined) {
    return { topStrip: null, inlineSaveTrigger: null }
  }
  const userId = ctx.user.userId || 'ANON'
  const formKey = `${callbacks.specId ?? 'stack'}:${block.id}`
  const listKey = uiStateKey.savedQueries(block.id)
  const openKey = `__saved_query_open_${block.id}`
  const nameKey = `__saved_query_name_${block.id}`
  const queries = readSavedQueryList(ctx, userId, formKey, listKey)
  const composerOpen = readPath(ctx.state, openKey) === true
  const draftName = formatDisplayValue(readPath(ctx.state, nameKey))

  const applyQuery = (query: SavedFilterQuery) => {
    for (const field of block.fields) {
      if (field.stateKey in query.values) {
        callbacks.onSetState(field.stateKey, query.values[field.stateKey])
      }
    }
    callbacks.onRunActions(primaryBtn.actions)
  }
  const commitSave = () => {
    const values: Record<string, unknown> = {}
    for (const field of block.fields) {
      values[field.stateKey] = readPath(ctx.state, field.stateKey) ?? ''
    }
    const next = saveFilterQuery({ userId, formKey, name: draftName, values })
    callbacks.onSetState(listKey, next)
    callbacks.onSetState(nameKey, '')
    callbacks.onSetState(openKey, false)
  }

  if (queries.length === 0 && !composerOpen) {
    return {
      topStrip: null,
      inlineSaveTrigger: (
        <Button size="sm" variant="ghost" onPress={() => callbacks.onSetState(openKey, true)}>
          + Save filters
        </Button>
      ),
    }
  }

  return {
    inlineSaveTrigger: null,
    topStrip: (
      <div mix={savedQueriesBar} aria-label="Saved filter queries">
        <div mix={savedQueriesRow}>
          <span mix={savedQueriesLabel}>Saved views</span>
          {queries.map((query) => (
            <span key={query.id} mix={savedQueryPillWrap}>
              <button type="button" mix={[savedQueryPillBtn, on('click', () => applyQuery(query))]}>
                {query.name}
              </button>
              <button
                type="button"
                aria-label={`Delete saved view ${query.name}`}
                mix={[
                  savedQueryDelBtn,
                  on('click', () => {
                    const next = deleteSavedQuery(userId, formKey, query.id)
                    callbacks.onSetState(listKey, next)
                  }),
                ]}
              >
                <Icon name="x" size={11} />
              </button>
            </span>
          ))}
          {!composerOpen ? (
            <Button size="sm" variant="ghost" onPress={() => callbacks.onSetState(openKey, true)}>
              + Save filters
            </Button>
          ) : null}
        </div>
        {composerOpen
          ? renderSavedQuerySaveComposer({
              draftName,
              nameKey,
              openKey,
              onSave: commitSave,
              callbacks,
            })
          : null}
      </div>
    ),
  }
}

/** True on a touch viewport while a button is held disabled and a visible required field is empty. */
function needsRequiredHint(
  block: Extract<StackBlock, { kind: 'form' }>,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): boolean {
  const touch = callbacks.viewport === 'handheld' || callbacks.viewport === 'hmi'
  if (!touch || callbacks.editor !== undefined) {
    return false
  }
  const held = block.actions.some(
    (button) => button.disabled !== undefined && evaluatePredicate(button.disabled, ctx),
  )
  return (
    held &&
    block.fields.some(
      (field) =>
        field.required === true &&
        (field.visible === undefined || evaluatePredicate(field.visible, ctx)) &&
        formatDisplayValue(readPath(ctx.state, field.stateKey)).trim() === '',
    )
  )
}

/** A form that only reads and whose fields fit one row is a filter bar: fields and buttons share a line. */
function isFilterForm(
  block: Extract<StackBlock, { kind: 'form' }>,
  callbacks: BlockCallbacks,
): boolean {
  return (
    callbacks.editor === undefined &&
    callbacks.footerFormId !== block.id &&
    block.fields.length > 0 &&
    block.fields.length <= (block.columns ?? 1) &&
    findPrimaryLookupButton(block) !== undefined &&
    block.actions.every((button) => callbacks.isWrite?.(button.actions) === false)
  )
}

/** The form's buttons. A drawer pins this row in its footer through `callbacks.footerFormId`. */
export function renderFormActionRow(
  block: Extract<StackBlock, { kind: 'form' }>,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
  inlineSaveTrigger?: RemixNode,
): RemixNode {
  const editor = callbacks.editor
  const writeCue = block.actions
    .filter((button) => button.visible === undefined || evaluatePredicate(button.visible, ctx))
    .map((button) => callbacks.writeCue?.(button.actions))
    .find((cue) => cue !== undefined)
  return (
    <div mix={[actionRow, formActionRow]}>
      {block.actions.map((button) =>
        renderActionButton(
          block.id,
          button,
          ctx,
          // A write the session would refuse renders disabled instead of failing after the click.
          callbacks.isWriteLocked?.(button.actions) === true
            ? { ...callbacks, busy: true }
            : callbacks,
          block.fields,
          block.validations,
        ),
      )}
      {writeCue !== undefined ? <p mix={[muted, writeCueNote]}>{writeCue}</p> : null}
      {inlineSaveTrigger}
      {editor?.onQuickAddButton ? (
        <span mix={on('click', (event) => event.stopPropagation())}>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => editor.onQuickAddButton?.(callbacks.cardId, block.id)}
          >
            + Add button
          </Button>
        </span>
      ) : null}
      {needsRequiredHint(block, ctx, callbacks) ? (
        <p mix={[muted, requiredHint]}>Fill in every field marked * to continue</p>
      ) : null}
    </div>
  )
}

export function renderFormBlock(
  block: Extract<StackBlock, { kind: 'form' }>,
  ctx: EvalContext,
  callbacks: BlockCallbacks,
): RemixNode {
  const editor = callbacks.editor
  const formErrors = editor === undefined ? (callbacks.formErrors ?? []) : []
  const savedQueries = renderSavedQueriesStrip(block, ctx, callbacks)
  return (
    <div key={block.id} mix={isFilterForm(block, callbacks) ? filterFormRow : stackGap}>
      {savedQueries.topStrip}
      {formErrors.length > 0 ? (
        <Banner
          tone="danger"
          headline="Check the form before continuing"
          guidance={formErrors.join(' ')}
        />
      ) : null}
      <div mix={block.columns === 2 ? twoColumns : singleColumn}>
        {block.fields.map((field) => renderField(block.id, field, ctx, callbacks))}
      </div>
      {editor?.onQuickAddField ? (
        <div mix={[fieldAddRow, on('click', (event) => event.stopPropagation())]}>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => editor.onQuickAddField?.(callbacks.cardId, block.id)}
          >
            + Add field
          </Button>
        </div>
      ) : null}
      {callbacks.footerFormId === block.id
        ? savedQueries.inlineSaveTrigger
        : renderFormActionRow(block, ctx, callbacks, savedQueries.inlineSaveTrigger)}
    </div>
  )
}
