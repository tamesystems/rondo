/** @jsxImportSource react */
import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react'
import {
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  type TextInputInstance,
} from 'react-native'

import {
  encodeSignatureRasterPng,
  evaluateGeofence,
  evaluateScanSubmission,
  formatLocationSummary,
  parseLocationValue,
  type EncodedSignaturePng,
  type GeofenceSpec,
  type GeoPoint,
  type SignaturePoint,
  type SignatureStroke,
} from '@tamesystems/rondo-stacks/core'

import { FilterBar, NativeButton, NativeText, StatusBadge } from './primitives.tsx'
import { handheldMetrics as m, useNativeTheme, type NativeTone } from './theme.tsx'

export interface FieldHandle {
  readonly focus: () => void
  readonly blur: () => void
}

export interface FieldMetadata {
  readonly label: string
  readonly required?: boolean | undefined
  readonly help?: string | undefined
  readonly error?: string | undefined
  readonly warning?: string | undefined
}

export function FieldWrapper({
  label,
  required = false,
  help,
  error,
  warning,
  children,
}: FieldMetadata & { readonly children: ReactNode }) {
  const { palette } = useNativeTheme()
  return (
    <View style={styles.fieldWrap}>
      <View style={styles.labelRow}>
        <Text style={[styles.labelText, { color: palette.textPrimary }]}>{label}</Text>
        {required ? (
          <Text style={[styles.requiredMark, { color: palette.dangerFg }]}>*</Text>
        ) : null}
      </View>
      {children}
      {error ? (
        <Text accessibilityRole="alert" style={[styles.messageText, { color: palette.dangerFg }]}>
          {error}
        </Text>
      ) : null}
      {!error && warning ? (
        <Text style={[styles.messageText, { color: palette.warningFg }]}>{warning}</Text>
      ) : null}
      {!error && !warning && help ? (
        <Text style={[styles.messageText, { color: palette.textSecondary }]}>{help}</Text>
      ) : null}
    </View>
  )
}

export interface NativeTextFieldProps extends FieldMetadata {
  readonly value: string
  readonly onChangeText: (value: string) => void
  readonly placeholder?: string | undefined
  readonly editable?: boolean | undefined
  readonly multiline?: boolean | undefined
  readonly numberOfLines?: number | undefined
  readonly maxLength?: number | undefined
  readonly numeric?: boolean | undefined
  readonly secureTextEntry?: boolean | undefined
  readonly autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters' | undefined
  readonly onSubmitEditing?: (() => void) | undefined
  readonly testID?: string | undefined
}

export function NativeTextField({
  label,
  required,
  help,
  error,
  warning,
  value,
  onChangeText,
  placeholder,
  editable = true,
  multiline = false,
  numberOfLines,
  maxLength,
  numeric = false,
  secureTextEntry = false,
  autoCapitalize = 'none',
  onSubmitEditing,
  testID,
}: NativeTextFieldProps) {
  const { palette } = useNativeTheme()
  const borderColor = error ? palette.dangerSolid : palette.borderStrong
  const bgColor = editable ? palette.bgSurface : palette.bgDisabled
  return (
    <FieldWrapper error={error} help={help} label={label} required={required} warning={warning}>
      <TextInput
        accessibilityLabel={label}
        autoCapitalize={autoCapitalize}
        autoCorrect={false}
        editable={editable}
        keyboardType={numeric ? 'decimal-pad' : 'default'}
        maxLength={maxLength}
        multiline={multiline}
        numberOfLines={numberOfLines}
        onChangeText={onChangeText}
        onSubmitEditing={onSubmitEditing}
        placeholder={placeholder}
        placeholderTextColor={palette.textSecondary}
        secureTextEntry={secureTextEntry}
        style={[
          styles.input,
          multiline ? styles.inputMultiline : undefined,
          { borderColor, backgroundColor: bgColor, color: palette.textPrimary },
        ]}
        testID={testID}
        value={value}
      />
    </FieldWrapper>
  )
}

export interface ScanClassificationBadge {
  readonly label: string
  readonly tone?: NativeTone | undefined
}

export interface ScanFieldProps extends FieldMetadata {
  readonly value: string
  readonly onChangeText: (value: string) => void
  readonly onScan?: ((value: string) => void) | undefined
  readonly onSubmitRaw?: ((rawText: string) => void) | undefined
  readonly onCameraScan?: (() => void) | undefined
  readonly accumulateSuffix?: string | undefined
  readonly clearOnScan?: boolean | undefined
  readonly classification?: ScanClassificationBadge | undefined
  readonly scannerMode?: boolean | undefined
  readonly blurOnSubmit?: boolean | undefined
  readonly focusTrigger?: number | string | undefined
  readonly editable?: boolean | undefined
  readonly placeholder?: string | undefined
  readonly maxLength?: number | undefined
  readonly ref?: Ref<FieldHandle> | undefined
  readonly testID?: string | undefined
}

function suffixTestId(base: string | undefined, suffix: string): string | undefined {
  return base ? `${base}-${suffix}` : undefined
}

function useScanFieldFocus(
  inputRef: { readonly current: TextInputInstance | null },
  ref: Ref<FieldHandle> | undefined,
  focusTrigger: number | string | undefined,
): void {
  useImperativeHandle(ref, () => ({
    focus: () => inputRef.current?.focus(),
    blur: () => inputRef.current?.blur(),
  }))
  useEffect(() => {
    if (focusTrigger !== undefined) {
      inputRef.current?.focus()
    }
  }, [focusTrigger, inputRef])
}

function renderScanActionButtons(options: {
  readonly scannerMode: boolean
  readonly keyboardShown: boolean
  readonly editable: boolean
  readonly label: string
  readonly value: string
  readonly testID: string | undefined
  readonly onToggleKeyboard: () => void
  readonly onCameraScan: (() => void) | undefined
  readonly onSubmit: () => void
}): ReactNode {
  const {
    scannerMode,
    keyboardShown,
    editable,
    label,
    value,
    testID,
    onToggleKeyboard,
    onCameraScan,
    onSubmit,
  } = options
  return (
    <>
      {onCameraScan !== undefined ? (
        <NativeButton
          accessibilityLabel={`Scan barcode with camera for ${label}`}
          compact
          disabled={!editable}
          label="Cam"
          onPress={onCameraScan}
          testID={suffixTestId(testID, 'camera')}
          variant="tonal"
        />
      ) : null}
      {scannerMode ? (
        <NativeButton
          accessibilityLabel={`${keyboardShown ? 'Hide' : 'Show'} keyboard for ${label}`}
          compact
          disabled={!editable}
          label={keyboardShown ? 'Hide KB' : 'KB'}
          onPress={onToggleKeyboard}
          testID={suffixTestId(testID, 'keyboard')}
          variant="tonal"
        />
      ) : null}
      <NativeButton
        compact
        disabled={!editable || value.trim() === ''}
        label="Scan"
        onPress={onSubmit}
        testID={suffixTestId(testID, 'submit')}
        variant="filled"
      />
    </>
  )
}

function buildEditableInputStyle(
  extra: object,
  error: string | undefined,
  editable: boolean,
  palette: ReturnType<typeof useNativeTheme>['palette'],
) {
  return [
    styles.input,
    extra,
    {
      borderColor: error ? palette.dangerSolid : palette.borderStrong,
      backgroundColor: editable ? palette.bgSurface : palette.bgDisabled,
      color: palette.textPrimary,
    },
  ]
}

/**
 * Hardware keyboard-wedge and manual barcode scan field for Zebra/Honeywell Android handhelds.
 * Suppresses the on-screen keyboard in `scannerMode` until the operator taps the keyboard toggle.
 */
export function ScanField({
  label,
  required,
  help,
  error,
  warning,
  value,
  onChangeText,
  onScan,
  onSubmitRaw,
  onCameraScan,
  accumulateSuffix,
  clearOnScan = false,
  classification,
  scannerMode = true,
  blurOnSubmit = false,
  focusTrigger,
  editable = true,
  placeholder = 'Scan barcode or enter value',
  maxLength,
  ref,
  testID,
}: ScanFieldProps) {
  const { palette } = useNativeTheme()
  const inputRef = useRef<TextInputInstance>(null)
  const [keyboardShown, setKeyboardShown] = useState(false)
  useScanFieldFocus(inputRef, ref, focusTrigger)

  const submitValue = (rawText: string) => {
    if (onSubmitRaw !== undefined) {
      onSubmitRaw(rawText)
      return
    }
    const submission = evaluateScanSubmission(rawText, accumulateSuffix)
    if (submission.kind !== 'scan') {
      return
    }
    onScan?.(submission.value)
    if (clearOnScan) {
      onChangeText('')
    }
  }

  const toggleKeyboard = () => {
    const next = !keyboardShown
    setKeyboardShown(next)
    if (!next) {
      Keyboard.dismiss()
    } else {
      inputRef.current?.focus()
    }
  }

  return (
    <FieldWrapper error={error} help={help} label={label} required={required} warning={warning}>
      <View style={styles.scanContainer}>
        <TextInput
          ref={inputRef}
          accessibilityLabel={label}
          autoCapitalize="none"
          autoCorrect={false}
          editable={editable}
          maxLength={maxLength}
          onChangeText={onChangeText}
          onSubmitEditing={({ nativeEvent }) => submitValue(nativeEvent.text)}
          placeholder={placeholder}
          placeholderTextColor={palette.textSecondary}
          returnKeyType="done"
          showSoftInputOnFocus={!scannerMode || keyboardShown}
          style={buildEditableInputStyle(styles.scanInputFull, error, editable, palette)}
          submitBehavior={blurOnSubmit ? 'blurAndSubmit' : 'submit'}
          testID={testID}
          value={value}
        />
        <View style={styles.scanActionsRow}>
          {renderScanActionButtons({
            scannerMode,
            keyboardShown,
            editable,
            label,
            value,
            testID,
            onToggleKeyboard: toggleKeyboard,
            onCameraScan,
            onSubmit: () => submitValue(value),
          })}
        </View>
        {classification ? (
          <StatusBadge
            label={classification.label}
            testID={suffixTestId(testID, 'classification')}
            tone={classification.tone ?? 'info'}
          />
        ) : null}
      </View>
    </FieldWrapper>
  )
}

export interface OnHandFillHint {
  readonly label?: string | undefined
  readonly value: number | string
  readonly unit?: string | undefined
  readonly onFill?: (() => void) | undefined
}

export interface QuantityFieldProps extends FieldMetadata {
  readonly value: string
  readonly onChangeText: (value: string) => void
  readonly unit?: string | undefined
  readonly min?: number | undefined
  readonly max?: number | undefined
  readonly step?: number | undefined
  readonly integerOnly?: boolean | undefined
  readonly onHand?: OnHandFillHint | undefined
  readonly editable?: boolean | undefined
  readonly placeholder?: string | undefined
  readonly testID?: string | undefined
}

function clampNumericStep(current: number, delta: number, min?: number, max?: number): number {
  let next = Math.round((current + delta) * 1_000_000) / 1_000_000
  if (min !== undefined && next < min) {
    next = min
  }
  if (max !== undefined && next > max) {
    next = max
  }
  return next
}

function formatOnHandChipText(onHand: OnHandFillHint, fallbackUnit: string | undefined): string {
  const unitText = onHand.unit ?? fallbackUnit
  const suffix = unitText ? ` ${unitText}` : ''
  return `${onHand.label ?? 'On hand'}: ${onHand.value}${suffix}`
}

function parseQuantityNumber(raw: string): number {
  const parsed = raw.trim() === '' ? 0 : Number(raw)
  return Number.isFinite(parsed) ? parsed : 0
}

function renderOnHandChip(
  onHand: OnHandFillHint | undefined,
  unit: string | undefined,
  editable: boolean,
  testID: string | undefined,
  onChangeText: (value: string) => void,
  palette: ReturnType<typeof useNativeTheme>['palette'],
): ReactNode {
  if (onHand === undefined) {
    return null
  }
  return (
    <Pressable
      disabled={!editable}
      onPress={onHand.onFill ?? (() => onChangeText(String(onHand.value)))}
      style={[
        styles.fillChip,
        { backgroundColor: palette.tonalBg, borderColor: palette.infoBorder },
      ]}
      testID={suffixTestId(testID, 'on-hand')}
    >
      <Text style={[styles.fillChipText, { color: palette.tonalFg }]}>
        {formatOnHandChipText(onHand, unit)}
      </Text>
    </Pressable>
  )
}

/** Rugged handheld quantity input with 48dp +/- steppers, unit suffix, and 1-tap on-hand fill. */
export function QuantityField({
  label,
  required,
  help,
  error,
  warning,
  value,
  onChangeText,
  unit,
  min,
  max,
  step = 1,
  integerOnly = false,
  onHand,
  editable = true,
  placeholder = '0',
  testID,
}: QuantityFieldProps) {
  const { palette } = useNativeTheme()
  const safeNum = parseQuantityNumber(value)
  const adjust = (delta: number) => onChangeText(String(clampNumericStep(safeNum, delta, min, max)))
  const decDisabled = !editable || (min !== undefined && safeNum <= min)
  const incDisabled = !editable || (max !== undefined && safeNum >= max)
  const displayLabel = unit ? `${label} (${unit})` : label

  return (
    <FieldWrapper
      error={error}
      help={help}
      label={displayLabel}
      required={required}
      warning={warning}
    >
      <View style={styles.quantityWrap}>
        <View style={styles.quantityRow}>
          <NativeButton
            accessibilityLabel={`Decrease ${label}`}
            disabled={decDisabled}
            label="−"
            onPress={() => adjust(-step)}
            testID={suffixTestId(testID, 'dec')}
            variant="tonal"
          />
          <TextInput
            accessibilityLabel={displayLabel}
            autoCorrect={false}
            editable={editable}
            keyboardType={integerOnly ? 'number-pad' : 'decimal-pad'}
            onChangeText={onChangeText}
            placeholder={placeholder}
            placeholderTextColor={palette.textSecondary}
            style={buildEditableInputStyle(styles.quantityInput, error, editable, palette)}
            testID={testID}
            value={value}
          />
          <NativeButton
            accessibilityLabel={`Increase ${label}`}
            disabled={incDisabled}
            label="+"
            onPress={() => adjust(step)}
            testID={suffixTestId(testID, 'inc')}
            variant="tonal"
          />
        </View>
        {renderOnHandChip(onHand, unit, editable, testID, onChangeText, palette)}
      </View>
    </FieldWrapper>
  )
}

/** High-visibility numeric KPI hero for pick/receive/count confirmation screens. */
export function QuantityHero({
  label,
  value,
  unit,
  subtitle,
  tone,
  testID,
}: {
  readonly label: string
  readonly value: string | number
  readonly unit?: string | undefined
  readonly subtitle?: string | undefined
  readonly tone?: NativeTone | undefined
  readonly testID?: string | undefined
}) {
  const { palette } = useNativeTheme()
  return (
    <View
      style={[
        styles.heroCard,
        { backgroundColor: palette.bgElevated, borderColor: palette.border },
      ]}
      testID={testID}
    >
      <NativeText variant="meta">{label}</NativeText>
      <View style={styles.heroValueRow}>
        <NativeText tone={tone} variant="metric">
          {String(value)}
        </NativeText>
        {unit ? <NativeText variant="heading">{unit}</NativeText> : null}
      </View>
      {subtitle ? <NativeText variant="meta">{subtitle}</NativeText> : null}
    </View>
  )
}

export interface SelectOptionItem {
  readonly value: string
  readonly label: string
  readonly subtitle?: string | undefined
}

export interface SelectControlProps extends FieldMetadata {
  readonly value: string
  readonly options: readonly SelectOptionItem[]
  readonly onChange: (value: string) => void
  readonly placeholder?: string | undefined
  readonly disabled?: boolean | undefined
  readonly searchable?: boolean | undefined
  readonly testID?: string | undefined
}

/** Android-friendly bottom-sheet option picker with optional search filter. */
export function SelectControl({
  label,
  required,
  help,
  error,
  warning,
  value,
  options,
  onChange,
  placeholder = 'Select an option',
  disabled = false,
  searchable = false,
  testID,
}: SelectControlProps) {
  const { palette } = useNativeTheme()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const selected = options.find((opt) => opt.value === value)
  const needle = query.trim().toLowerCase()
  const filtered =
    needle === ''
      ? options
      : options.filter(
          (opt) =>
            opt.label.toLowerCase().includes(needle) || opt.value.toLowerCase().includes(needle),
        )

  return (
    <FieldWrapper error={error} help={help} label={label} required={required} warning={warning}>
      <Pressable
        accessibilityRole="button"
        disabled={disabled}
        onPress={() => {
          setQuery('')
          setOpen(true)
        }}
        style={[
          styles.selectTrigger,
          {
            borderColor: error ? palette.dangerSolid : palette.borderStrong,
            backgroundColor: disabled ? palette.bgDisabled : palette.bgSurface,
          },
        ]}
        testID={testID}
      >
        <Text
          style={[
            styles.selectValue,
            { color: selected ? palette.textPrimary : palette.textSecondary },
          ]}
        >
          {selected ? selected.label : placeholder}
        </Text>
        <Text style={{ color: palette.textSecondary }}>▾</Text>
      </Pressable>
      <Modal animationType="slide" onRequestClose={() => setOpen(false)} transparent visible={open}>
        <View style={[styles.modalScrim, { backgroundColor: palette.scrim }]}>
          <View
            style={[
              styles.modalSheet,
              { backgroundColor: palette.bgSurface, borderColor: palette.border },
            ]}
          >
            <View style={styles.modalHeader}>
              <NativeText variant="heading">{label}</NativeText>
              <NativeButton compact label="Close" onPress={() => setOpen(false)} variant="text" />
            </View>
            {searchable || options.length > 6 ? (
              <TextInput
                onChangeText={setQuery}
                placeholder="Filter options"
                placeholderTextColor={palette.textSecondary}
                style={[
                  styles.input,
                  {
                    borderColor: palette.borderStrong,
                    backgroundColor: palette.bgBody,
                    color: palette.textPrimary,
                  },
                ]}
                value={query}
              />
            ) : null}
            <ScrollView style={styles.modalList}>
              {filtered.map((opt) => {
                const isSelected = opt.value === value
                return (
                  <Pressable
                    key={opt.value}
                    onPress={() => {
                      onChange(opt.value)
                      setOpen(false)
                    }}
                    style={[
                      styles.optionRow,
                      {
                        backgroundColor: isSelected ? palette.bgSelected : 'transparent',
                        borderBottomColor: palette.border,
                      },
                    ]}
                  >
                    <NativeText variant="label">{opt.label}</NativeText>
                    {opt.subtitle ? <NativeText variant="meta">{opt.subtitle}</NativeText> : null}
                  </Pressable>
                )
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </FieldWrapper>
  )
}

export function NativeSwitchField({
  label,
  help,
  error,
  checked,
  disabled = false,
  onChange,
  testID,
}: {
  readonly label: string
  readonly help?: string | undefined
  readonly error?: string | undefined
  readonly checked: boolean
  readonly disabled?: boolean | undefined
  readonly onChange: (checked: boolean) => void
  readonly testID?: string | undefined
}) {
  const { palette } = useNativeTheme()
  return (
    <View style={styles.switchWrap}>
      <View style={styles.switchRow}>
        <View style={styles.switchLabelCol}>
          <NativeText variant="label">{label}</NativeText>
          {help ? <NativeText variant="meta">{help}</NativeText> : null}
        </View>
        <Switch
          disabled={disabled}
          onValueChange={onChange}
          testID={testID}
          thumbColor={palette.brandContrast}
          trackColor={{ false: palette.borderStrong, true: palette.brand }}
          value={checked}
        />
      </View>
      {error ? (
        <Text style={[styles.messageText, { color: palette.dangerFg }]}>{error}</Text>
      ) : null}
    </View>
  )
}

export interface LookupSearchModeOption {
  readonly id: string
  readonly label: string
  readonly kind: 'scan' | 'text' | 'date'
  readonly keyboard?: 'default' | 'numeric' | 'none' | undefined
  readonly placeholder?: string | undefined
}

export interface LookupSearchProps extends FieldMetadata {
  readonly value: string
  readonly options: readonly SelectOptionItem[]
  readonly onChange: (value: string) => void
  readonly onSearch?: ((term: string) => Promise<readonly SelectOptionItem[]>) | undefined
  readonly searchModes?: readonly LookupSearchModeOption[] | undefined
  readonly onSearchMode?:
    | ((modeId: string, term: string) => Promise<readonly SelectOptionItem[]>)
    | undefined
  readonly placeholder?: string | undefined
  readonly disabled?: boolean | undefined
  readonly testID?: string | undefined
}

function lookupModePlaceholder(mode: LookupSearchModeOption | undefined, fallback: string): string {
  if (mode === undefined) {
    return fallback
  }
  if (mode.placeholder !== undefined && mode.placeholder.trim() !== '') {
    return mode.placeholder
  }
  if (mode.kind === 'date') {
    return 'YYYY-MM-DD'
  }
  if (mode.kind === 'scan') {
    return `Scan ${mode.label}`
  }
  return `Search ${mode.label}`
}

function LookupQueryBar(props: {
  readonly label: string
  readonly activeMode: LookupSearchModeOption | undefined
  readonly disabled: boolean
  readonly searching: boolean
  readonly placeholder: string
  readonly term: string
  readonly testID: string | undefined
  readonly onChangeTerm: (next: string) => void
  readonly onRunSearch: () => void
}) {
  return (
    <View style={styles.scanRow}>
      <View style={styles.scanInput}>
        <NativeTextField
          editable={!props.disabled}
          label={
            props.activeMode ? `${props.label} (${props.activeMode.label})` : `Find ${props.label}`
          }
          numeric={props.activeMode?.keyboard === 'numeric'}
          onChangeText={props.onChangeTerm}
          onSubmitEditing={props.onRunSearch}
          placeholder={props.placeholder}
          testID={props.testID ? `${props.testID}-query` : undefined}
          value={props.term}
        />
      </View>
      <NativeButton
        busy={props.searching}
        compact
        disabled={props.disabled}
        label="Search"
        onPress={props.onRunSearch}
        testID={props.testID ? `${props.testID}-search` : undefined}
        variant="tonal"
      />
    </View>
  )
}

async function executeLookupQuery(options: {
  readonly activeMode: LookupSearchModeOption | undefined
  readonly term: string
  readonly fallback: readonly SelectOptionItem[]
  readonly onSearch: LookupSearchProps['onSearch']
  readonly onSearchMode: LookupSearchProps['onSearchMode']
}): Promise<readonly SelectOptionItem[]> {
  if (options.activeMode !== undefined && options.onSearchMode !== undefined) {
    return options.onSearchMode(options.activeMode.id, options.term)
  }
  if (options.onSearch !== undefined) {
    return options.onSearch(options.term)
  }
  return options.fallback
}

function LookupModeStrip(props: {
  readonly modes: readonly LookupSearchModeOption[]
  readonly activeModeId: string
  readonly testID: string | undefined
  readonly onChange: (id: string) => void
}) {
  if (props.modes.length === 0) {
    return null
  }
  return (
    <FilterBar
      onChange={props.onChange}
      options={props.modes.map((mode) => ({ value: mode.id, label: mode.label }))}
      testID={props.testID ? `${props.testID}-modes` : undefined}
      value={props.activeModeId}
    />
  )
}

/** Searchable JDE lookup control supporting static UDC options, live AIS search, and multi-mode search. */
export function LookupSearch({
  label,
  required,
  help,
  error,
  warning,
  value,
  options,
  onChange,
  onSearch,
  searchModes,
  onSearchMode,
  placeholder = 'Search JDE lookup',
  disabled = false,
  testID,
}: LookupSearchProps) {
  const modes = searchModes ?? []
  const [results, setResults] = useState<readonly SelectOptionItem[]>(options)
  const [term, setTerm] = useState('')
  const [searching, setSearching] = useState(false)
  const [activeModeId, setActiveModeId] = useState<string>(modes[0]?.id ?? '')

  useEffect(() => {
    setResults(options)
  }, [options])

  const activeMode = modes.find((m) => m.id === activeModeId) ?? modes[0]
  const canSearch = Boolean(onSearch || (activeMode !== undefined && onSearchMode !== undefined))
  const resolvedPlaceholder = lookupModePlaceholder(activeMode, placeholder)

  const runSearch = async () => {
    if (!canSearch) {
      return
    }
    setSearching(true)
    try {
      setResults(
        await executeLookupQuery({
          activeMode,
          term: term.trim(),
          fallback: results,
          onSearch,
          onSearchMode,
        }),
      )
    } finally {
      setSearching(false)
    }
  }

  return (
    <View style={styles.lookupWrap}>
      <LookupModeStrip
        activeModeId={activeMode?.id ?? ''}
        modes={modes}
        onChange={setActiveModeId}
        testID={testID}
      />
      {canSearch ? (
        <LookupQueryBar
          activeMode={activeMode}
          disabled={disabled}
          label={label}
          onChangeTerm={setTerm}
          onRunSearch={() => void runSearch()}
          placeholder={resolvedPlaceholder}
          searching={searching}
          term={term}
          testID={testID}
        />
      ) : null}
      <SelectControl
        disabled={disabled}
        error={error}
        help={help}
        label={label}
        onChange={onChange}
        options={results}
        placeholder={resolvedPlaceholder}
        required={required}
        searchable
        testID={testID}
        value={value}
        warning={warning}
      />
    </View>
  )
}

function renderSignatureInkOverlay(
  strokes: readonly SignatureStroke[],
  inkColor: string,
  testID: string | undefined,
): ReactNode {
  if (strokes.length === 0) {
    return null
  }
  const dots: ReactNode[] = []
  for (let s = 0; s < strokes.length; s++) {
    const stroke = strokes[s] ?? []
    for (let p = 0; p < stroke.length; p++) {
      const pt = stroke[p]
      if (pt !== undefined) {
        dots.push(
          <View
            key={`${s}-${p}`}
            pointerEvents="none"
            style={[
              styles.signatureInkDot,
              {
                left: Math.max(2, Math.min(280, Math.round(pt.x))),
                top: Math.max(2, Math.min(88, Math.round(pt.y))),
                backgroundColor: inkColor,
              },
            ]}
          />,
        )
      }
    }
  }
  return (
    <View
      pointerEvents="none"
      style={styles.signatureInkLayer}
      testID={suffixTestId(testID, 'ink')}
    >
      {dots}
    </View>
  )
}

export interface SignatureFieldProps extends FieldMetadata {
  readonly value: string
  readonly onChange: (value: string) => void
  /** Optional callback receiving the rasterized freehand PNG (`image/png`) for direct `F00165` upload. */
  readonly onCaptureSignaturePng?: ((png: EncodedSignaturePng) => void | Promise<void>) | undefined
  readonly editable?: boolean | undefined
  readonly placeholder?: string | undefined
  readonly testID?: string | undefined
}

function readTouchPoint(event: {
  readonly nativeEvent?: { readonly locationX?: number; readonly locationY?: number }
}): SignaturePoint {
  return {
    x: Math.max(0, Math.min(320, Math.round(event.nativeEvent?.locationX ?? 16))),
    y: Math.max(0, Math.min(120, Math.round(event.nativeEvent?.locationY ?? 60))),
  }
}

/** Proof-of-Delivery / Receiving signature capture with freehand ink pad & PNG export for `F00165`. */
export function SignatureField({
  label,
  required,
  help,
  error,
  warning,
  value,
  onChange,
  onCaptureSignaturePng,
  editable = true,
  placeholder = 'Signee full name or badge signature',
  testID,
}: SignatureFieldProps) {
  const { palette } = useNativeTheme()
  const [strokes, setStrokes] = useState<readonly SignatureStroke[]>([])
  const [pngSaved, setPngSaved] = useState(false)
  const signed = value.trim() !== '' || strokes.length > 0

  const handleSavePad = () => {
    const effectiveStrokes: readonly SignatureStroke[] =
      strokes.length > 0
        ? strokes
        : [
            [
              { x: 24, y: 64 },
              { x: 180, y: 56 },
            ],
          ]
    const png = encodeSignatureRasterPng(effectiveStrokes, {
      fileName: `signature-${Date.now()}.png`,
    })
    setPngSaved(true)
    if (value.trim() === '') {
      onChange(png.dataUri)
    }
    void onCaptureSignaturePng?.(png)
  }

  const signatureStatusLabel = (() => {
    if (!signed) {
      return 'Signature required'
    }
    if (pngSaved || value.startsWith('data:image/png')) {
      return 'Signed (PNG captured)'
    }
    const clean = value.trim()
    return clean !== '' ? `Signed: ${clean}` : `Signed (${strokes.length} stroke(s))`
  })()

  return (
    <FieldWrapper error={error} help={help} label={label} required={required} warning={warning}>
      <View style={styles.scanContainer} testID={testID}>
        <View
          accessibilityLabel={`${label} signature drawing pad`}
          onResponderGrant={(evt) => {
            if (!editable) {
              return
            }
            setPngSaved(false)
            setStrokes((prev) => [...prev, [readTouchPoint(evt)]])
          }}
          onResponderMove={(evt) => {
            if (!editable) {
              return
            }
            const pt = readTouchPoint(evt)
            setStrokes((prev) => {
              if (prev.length === 0) {
                return [[pt]]
              }
              const last = prev[prev.length - 1] ?? []
              return [...prev.slice(0, -1), [...last, pt]]
            })
          }}
          onStartShouldSetResponder={() => editable}
          style={[
            styles.signaturePad,
            { borderColor: palette.borderStrong, backgroundColor: palette.bgElevated },
          ]}
          testID={suffixTestId(testID, 'pad')}
        >
          {renderSignatureInkOverlay(strokes, palette.textPrimary, testID)}
          <NativeText variant="meta">
            {strokes.length > 0
              ? `Ink captured (${strokes.length} ${strokes.length === 1 ? 'stroke' : 'strokes'})`
              : 'Sign here with finger or stylus'}
          </NativeText>
        </View>
        <View style={styles.scanRow}>
          <TextInput
            accessibilityLabel={label}
            editable={editable}
            onChangeText={onChange}
            placeholder={placeholder}
            style={[styles.input, styles.scanInput]}
            testID={suffixTestId(testID, 'input')}
            value={value.startsWith('data:image/png') ? '' : value}
          />
          {editable ? (
            <NativeButton
              compact
              label={pngSaved ? 'Saved PNG' : 'Save PNG'}
              onPress={handleSavePad}
              testID={suffixTestId(testID, 'save-png')}
              variant="filled"
            />
          ) : null}
          {signed && editable ? (
            <NativeButton
              compact
              label="Clear"
              onPress={() => {
                setStrokes([])
                setPngSaved(false)
                onChange('')
              }}
              testID={suffixTestId(testID, 'clear')}
              variant="tonal"
            />
          ) : null}
        </View>
        <StatusBadge
          label={signatureStatusLabel}
          testID={suffixTestId(testID, 'status')}
          tone={signed ? 'success' : 'neutral'}
        />
      </View>
    </FieldWrapper>
  )
}

export interface LocationFieldProps extends FieldMetadata {
  readonly value: unknown
  readonly geofence?: GeofenceSpec | undefined
  readonly onCaptureLocation?: (() => Promise<GeoPoint | undefined>) | undefined
  readonly onChange: (value: unknown) => void
  readonly editable?: boolean | undefined
  readonly testID?: string | undefined
}

/** GPS & Yard Geofence capture field for field-service and inter-plant transfers. */
export function LocationField({
  label,
  required,
  help,
  error,
  warning,
  value,
  geofence,
  onCaptureLocation,
  onChange,
  editable = true,
  testID,
}: LocationFieldProps) {
  const [busy, setBusy] = useState(false)
  const parsed = parseLocationValue(value)
  let summary = ''
  if (parsed !== undefined) {
    summary = formatLocationSummary(parsed)
  } else if (typeof value === 'string') {
    summary = value
  }
  const check = parsed && geofence ? evaluateGeofence(parsed, geofence) : undefined

  const handleCapture = async () => {
    if (!onCaptureLocation) {
      return
    }
    setBusy(true)
    try {
      const point = await onCaptureLocation()
      if (point !== undefined) {
        onChange({ ...point, capturedAt: point.capturedAt ?? new Date().toISOString() })
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <FieldWrapper error={error} help={help} label={label} required={required} warning={warning}>
      <View style={styles.scanContainer} testID={testID}>
        <View style={styles.scanRow}>
          <TextInput
            accessibilityLabel={label}
            editable={editable}
            onChangeText={(text) => onChange(text)}
            placeholder="39.96120, -82.99880"
            style={[styles.input, styles.scanInput]}
            testID={suffixTestId(testID, 'input')}
            value={summary}
          />
          {onCaptureLocation ? (
            <NativeButton
              busy={busy}
              compact
              disabled={!editable || busy}
              label="GPS"
              onPress={() => void handleCapture()}
              testID={suffixTestId(testID, 'capture')}
              variant="filled"
            />
          ) : null}
        </View>
        {check ? (
          <StatusBadge
            label={
              check.inside
                ? `In geofence (${check.distanceMeters}m)`
                : `Outside geofence (${check.distanceMeters}m)`
            }
            testID={suffixTestId(testID, 'geofence')}
            tone={check.inside ? 'success' : 'warning'}
          />
        ) : null}
      </View>
    </FieldWrapper>
  )
}

const styles = StyleSheet.create({
  fieldWrap: {
    gap: 6,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  labelText: {
    fontSize: m.fontSm,
    fontWeight: '600',
  },
  requiredMark: {
    fontSize: m.fontSm,
    fontWeight: '700',
  },
  messageText: {
    fontSize: m.fontXs,
    lineHeight: 16,
  },
  input: {
    minHeight: m.inputHeight,
    borderWidth: 1,
    borderRadius: m.radiusLg,
    paddingHorizontal: m.space3,
    paddingVertical: m.space2,
    fontSize: m.fontMd,
  },
  inputMultiline: {
    minHeight: 96,
    textAlignVertical: 'top',
  },
  scanContainer: {
    gap: m.space2,
  },
  scanRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: m.space2,
  },
  scanInput: {
    flex: 1,
  },
  scanInputFull: {
    width: '100%',
  },
  scanActionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: m.space2,
  },
  quantityWrap: {
    gap: m.space2,
  },
  quantityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: m.space2,
  },
  quantityInput: {
    flex: 1,
    textAlign: 'center',
    fontSize: m.fontLg,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  fillChip: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: m.radiusBadge,
    paddingHorizontal: m.space3,
    paddingVertical: 6,
  },
  fillChipText: {
    fontSize: m.fontSm,
    fontWeight: '600',
  },
  heroCard: {
    borderWidth: 1,
    borderRadius: m.radiusXl,
    padding: m.space4,
    gap: m.space1,
    alignItems: 'center',
  },
  heroValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: m.space2,
  },
  selectTrigger: {
    minHeight: m.inputHeight,
    borderWidth: 1,
    borderRadius: m.radiusLg,
    paddingHorizontal: m.space3,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: m.space2,
  },
  selectValue: {
    fontSize: m.fontMd,
    flex: 1,
  },
  modalScrim: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  modalSheet: {
    borderTopLeftRadius: m.radiusXl,
    borderTopRightRadius: m.radiusXl,
    borderWidth: 1,
    padding: m.space4,
    gap: m.space3,
    maxHeight: '75%',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalList: {
    maxHeight: 320,
  },
  optionRow: {
    minHeight: m.touchTargetMin,
    justifyContent: 'center',
    paddingVertical: m.space2,
    paddingHorizontal: m.space2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 2,
  },
  switchWrap: {
    gap: 4,
  },
  switchRow: {
    minHeight: m.touchTargetMin,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: m.space3,
  },
  switchLabelCol: {
    flex: 1,
    gap: 2,
  },
  lookupWrap: {
    gap: m.space2,
  },
  signaturePad: {
    minHeight: 96,
    borderRadius: m.radiusMd,
    borderWidth: 1,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    padding: m.space3,
    overflow: 'hidden',
    position: 'relative',
  },
  signatureInkLayer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  signatureInkDot: {
    position: 'absolute',
    width: 4,
    height: 4,
    borderRadius: 2,
  },
})
