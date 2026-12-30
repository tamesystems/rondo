/** @jsxImportSource react */
import { type ReactNode } from 'react'
import { Image, Pressable, StyleSheet, View } from 'react-native'

import { assertNever } from '@tamesystems/rondo-host'
import {
  LEAF_DEFS,
  buildGroupActionItem,
  computeChartSeries,
  computeGroupHeaderAggregates,
  computeMetricDisplayValue,
  decodeTableFilterOption,
  evaluateExpr,
  evaluatePredicate,
  evaluateText,
  formatCellValue,
  formatDisplayValue,
  formatScaleWeightSummary,
  formatTableColumnValue,
  mapRowsToLookupOptions,
  mergeRfidBatch,
  parseRfidBurstInput,
  parseScaleWeightValue,
  readPath,
  readRfidBatchState,
  resolveActionAvailability,
  resolveAttachmentsStatusViewModel,
  resolveColumnValue,
  resolveDecisionBarViewModel,
  validateScaleWeightReading,
  resolveHandheldCardFields,
  resolveJdeLocalePreferences,
  resolveQuantityUnit,
  resolveRawResponseViewModel,
  resolveSelectOptions,
  resolveTableRowIdentityKey,
  resolveTableStatusViewModel,
  resolveTableView,
  resolveTabsBlockViewModel,
  resolveUdcError,
  serializeTableFilterState,
  toRowRecords,
  uiStateKey,
  type AttachmentLinkItem,
  type DecisionBarViewModel,
  type EvalContext,
  type FormFieldSpec,
  type GeoPoint,
  type HandheldCardFields,
  type JdeLocalePreferences,
  type StackAction,
  type StackBlock,
  type StackSession,
  type StackTranslator,
  type TableColumnSpec,
} from '@tamesystems/rondo-stacks/core'

import {
  LocationField,
  LookupSearch,
  NativeSwitchField,
  NativeTextField,
  QuantityField,
  QuantityHero,
  ScanField,
  SelectControl,
  SignatureField,
  type SelectOptionItem,
} from './inputs.tsx'
import {
  FactList,
  FilterBar,
  FullWidthActions,
  NativeButton,
  NativeText,
  Notice,
  SectionHeader,
  StatusBadge,
  Surface,
  type NativeButtonVariant,
} from './primitives.tsx'
import { handheldMetrics as m, useNativeTheme, type NativeTone } from './theme.tsx'
import { DocumentCard, RecordRow, type RecordRowAction } from './workflow.tsx'

export interface NativeBlockCallbacks {
  readonly session: StackSession
  readonly busy: boolean
  readonly hasLoadError?: boolean | undefined
  readonly scannerMode: boolean
  readonly isTablet?: boolean | undefined
  readonly fieldErrors: Readonly<Record<string, string>>
  readonly formErrors: readonly string[]
  readonly localePrefs?: JdeLocalePreferences | undefined
  readonly t?: StackTranslator | undefined
  readonly onRequestCameraScan?: ((field: FormFieldSpec) => void) | undefined
  readonly onCaptureLocation?: (() => Promise<GeoPoint | undefined>) | undefined
  readonly onImportSpreadsheet?:
    | ((
        block: Extract<StackBlock, { kind: 'fileUpload' }>,
      ) => Promise<readonly Readonly<Record<string, unknown>>[] | undefined>)
    | undefined
  readonly onCapturePhoto?:
    | (() => Promise<
        | { readonly fileName: string; readonly mimeType: string; readonly bytes: Uint8Array }
        | undefined
      >)
    | undefined
  readonly onSharePdf?: ((fileName: string, dataUri: string) => void | Promise<void>) | undefined
  readonly onEditTableRow?:
    | ((
        block: Extract<StackBlock, { kind: 'table' }>,
        rowIndex: number,
        row: Readonly<Record<string, unknown>>,
      ) => void)
    | undefined
}

function tr(cb: NativeBlockCallbacks, key: string, fallback: string): string {
  return cb.t ? cb.t(key, fallback) : fallback
}

function trOpt(
  cb: NativeBlockCallbacks,
  key: string,
  fallback: string | undefined,
): string | undefined {
  if (fallback === undefined) {
    return undefined
  }
  return cb.t ? cb.t(key, fallback) : fallback
}

function mapButtonVariant(
  variant: 'primary' | 'secondary' | 'ghost' | 'danger' | undefined,
): NativeButtonVariant {
  switch (variant) {
    case 'primary':
      return 'filled'
    case 'danger':
      return 'danger'
    case 'ghost':
      return 'text'
    case 'secondary':
    case undefined:
      return 'tonal'
  }
}

function renderScanControl(
  field: FormFieldSpec,
  value: string,
  ctx: EvalContext,
  disabled: boolean,
  error: string | undefined,
  cb: NativeBlockCallbacks,
): ReactNode {
  const scanClass = readPath(ctx.state, uiStateKey.scanClass(field.id)) as
    | { readonly label?: string; readonly tone?: NativeTone }
    | undefined
  return (
    <ScanField
      key={field.id}
      classification={
        scanClass?.label ? { label: scanClass.label, tone: scanClass.tone ?? 'info' } : undefined
      }
      editable={!disabled}
      error={error}
      help={trOpt(cb, `field.${field.id}.hint`, field.hint)}
      label={tr(cb, `field.${field.id}.label`, field.label)}
      maxLength={field.maxLength}
      onCameraScan={
        cb.onRequestCameraScan !== undefined ? () => cb.onRequestCameraScan?.(field) : undefined
      }
      onChangeText={(next) => cb.session.setFieldValue(field, next)}
      onSubmitRaw={(rawText) => {
        void cb.session.submitScan(field, rawText)
      }}
      placeholder={trOpt(cb, `field.${field.id}.placeholder`, field.placeholder)}
      required={field.required}
      scannerMode={cb.scannerMode}
      testID={`field-${field.id}`}
      value={value}
    />
  )
}

function renderLookupControl(
  field: FormFieldSpec,
  value: string,
  ctx: EvalContext,
  disabled: boolean,
  error: string | undefined,
  cb: NativeBlockCallbacks,
): ReactNode {
  const bindingKey = field.lookupBinding
  const searchModes = field.searchModes
  const onSearch = bindingKey
    ? async (term: string): Promise<readonly SelectOptionItem[]> => {
        const rows = await cb.session.runLookupQuery(
          bindingKey,
          field.lookupQueryInput ?? 'Query',
          term,
        )
        return mapRowsToLookupOptions(rows, field.lookupValueKey, field.lookupLabelKey)
      }
    : undefined
  const onSearchMode =
    searchModes && searchModes.length > 0
      ? async (modeId: string, term: string): Promise<readonly SelectOptionItem[]> => {
          const mode = searchModes.find((entry) => entry.id === modeId) ?? searchModes[0]
          if (mode === undefined) {
            return []
          }
          const rows = await cb.session.runLookupQuery(mode.binding, mode.queryInput, term)
          return mapRowsToLookupOptions(rows, field.lookupValueKey, field.lookupLabelKey)
        }
      : undefined
  return (
    <LookupSearch
      key={field.id}
      disabled={disabled}
      error={error}
      help={trOpt(cb, `field.${field.id}.hint`, field.hint)}
      label={tr(cb, `field.${field.id}.label`, field.label)}
      onChange={(next) => cb.session.setFieldValue(field, next)}
      onSearch={onSearch}
      onSearchMode={onSearchMode}
      options={resolveSelectOptions(field, ctx)}
      placeholder={trOpt(cb, `field.${field.id}.placeholder`, field.placeholder)}
      required={field.required}
      searchModes={searchModes}
      testID={`field-${field.id}`}
      value={value}
    />
  )
}

function renderTextLikeControl(
  field: FormFieldSpec,
  value: string,
  disabled: boolean,
  error: string | undefined,
  cb: NativeBlockCallbacks,
): ReactNode {
  const multiline = field.kind === 'textarea'
  const numeric = field.kind === 'number'
  const translatedPlaceholder = trOpt(cb, `field.${field.id}.placeholder`, field.placeholder)
  const placeholder = translatedPlaceholder ?? (field.kind === 'date' ? 'YYYY-MM-DD' : undefined)
  return (
    <NativeTextField
      key={field.id}
      editable={!disabled}
      error={error}
      help={trOpt(cb, `field.${field.id}.hint`, field.hint)}
      label={tr(cb, `field.${field.id}.label`, field.label)}
      maxLength={field.maxLength}
      multiline={multiline}
      numberOfLines={multiline ? (field.rows ?? 3) : undefined}
      numeric={numeric}
      onChangeText={(next) => cb.session.setFieldValue(field, next)}
      placeholder={placeholder}
      required={field.required}
      testID={`field-${field.id}`}
      value={value}
    />
  )
}

function renderQuantityControl(
  field: FormFieldSpec,
  value: string,
  ctx: EvalContext,
  disabled: boolean,
  error: string | undefined,
  cb: NativeBlockCallbacks,
): ReactNode {
  const unit = resolveQuantityUnit(field, ctx)
  return (
    <QuantityField
      key={field.id}
      editable={!disabled}
      error={error}
      help={trOpt(cb, `field.${field.id}.hint`, field.hint)}
      label={tr(cb, `field.${field.id}.label`, field.label)}
      max={field.max}
      min={field.min}
      onChangeText={(next) => cb.session.setFieldValue(field, next)}
      placeholder={trOpt(cb, `field.${field.id}.placeholder`, field.placeholder)}
      required={field.required}
      step={field.step}
      testID={`field-${field.id}`}
      unit={unit !== '' ? unit : undefined}
      value={value}
    />
  )
}

function renderNativeRfidBatchControl(
  field: FormFieldSpec,
  ctx: EvalContext,
  disabled: boolean,
  error: string | undefined,
  cb: NativeBlockCallbacks,
  label: string,
  help: string | undefined,
  placeholder: string | undefined,
): ReactNode {
  const epcs = readRfidBatchState(readPath(ctx.state, field.stateKey))
  return (
    <View key={field.id} style={styles.stackGap}>
      <NativeTextField
        editable={!disabled}
        error={error}
        help={help ?? `${epcs.length} UHF EPC ${epcs.length === 1 ? 'tag' : 'tags'} captured`}
        label={label}
        onChangeText={(text) => {
          const merged = mergeRfidBatch([], parseRfidBurstInput(text), field.rfid)
          cb.session.setFieldValue(field, merged.epcs)
        }}
        placeholder={placeholder ?? 'Scan UHF RFID burst (Zebra RFD40/8500)'}
        required={field.required}
        testID={`field-${field.id}`}
        value={epcs.join(', ')}
      />
      {epcs.length > 0 && !disabled ? (
        <NativeButton
          label={`Clear ${epcs.length} RFID Tags`}
          onPress={() => cb.session.setFieldValue(field, [])}
          testID={`field-${field.id}-clear`}
          variant="text"
        />
      ) : null}
    </View>
  )
}

function renderNativeScaleWeightControl(
  field: FormFieldSpec,
  value: string,
  ctx: EvalContext,
  disabled: boolean,
  error: string | undefined,
  cb: NativeBlockCallbacks,
  label: string,
  help: string | undefined,
  placeholder: string | undefined,
): ReactNode {
  const reading = parseScaleWeightValue(readPath(ctx.state, field.stateKey))
  const validation = validateScaleWeightReading(reading, field.scale)
  const expectedUnit = field.scale?.expectedUnit ?? 'LB'
  const fieldError = error ?? (reading && !validation.valid ? validation.reason : undefined)
  return (
    <View key={field.id} style={styles.stackGap}>
      <NativeTextField
        editable={!disabled}
        error={fieldError}
        help={help ?? `Expected scale unit: ${expectedUnit}`}
        label={label}
        onChangeText={(text) =>
          cb.session.setFieldValue(field, parseScaleWeightValue(text) ?? text)
        }
        placeholder={placeholder ?? `ST,GS,+00042.50 ${expectedUnit}`}
        required={field.required}
        testID={`field-${field.id}`}
        value={reading ? formatScaleWeightSummary(reading) : value}
      />
      {field.scale?.allowTare !== false && !disabled ? (
        <NativeButton
          label="Tare Scale"
          onPress={() => {
            const gross = reading?.grossWeight ?? 0
            cb.session.setFieldValue(field, {
              grossWeight: gross,
              tareWeight: gross,
              netWeight: 0,
              unit: reading?.unit ?? expectedUnit,
              stable: true,
            })
          }}
          testID={`field-${field.id}-tare`}
          variant="outline"
        />
      ) : null}
    </View>
  )
}

function renderExtendedNativeField(
  field: FormFieldSpec,
  value: string,
  ctx: EvalContext,
  disabled: boolean,
  error: string | undefined,
  cb: NativeBlockCallbacks,
  label: string,
  help: string | undefined,
  placeholder: string | undefined,
): ReactNode | undefined {
  if (field.kind === 'signature') {
    return (
      <SignatureField
        key={field.id}
        editable={!disabled}
        error={error}
        help={help}
        label={label}
        onChange={(next) => cb.session.setFieldValue(field, next)}
        placeholder={placeholder}
        required={field.required}
        testID={`field-${field.id}`}
        value={value}
      />
    )
  }
  if (field.kind === 'location') {
    return (
      <LocationField
        key={field.id}
        editable={!disabled}
        error={error}
        geofence={field.geofence}
        help={help}
        label={label}
        onCaptureLocation={cb.onCaptureLocation}
        onChange={(next) => cb.session.setFieldValue(field, next)}
        required={field.required}
        testID={`field-${field.id}`}
        value={readPath(ctx.state, field.stateKey)}
      />
    )
  }
  if (field.kind === 'rfidBatch') {
    return renderNativeRfidBatchControl(field, ctx, disabled, error, cb, label, help, placeholder)
  }
  if (field.kind === 'scaleWeight') {
    return renderNativeScaleWeightControl(
      field,
      value,
      ctx,
      disabled,
      error,
      cb,
      label,
      help,
      placeholder,
    )
  }
  return undefined
}

const EXTENDED_NATIVE_KINDS: ReadonlySet<string> = new Set([
  'signature',
  'location',
  'rfidBatch',
  'scaleWeight',
])

function isExtendedNativeFieldKind(
  kind: FormFieldSpec['kind'],
): kind is 'signature' | 'location' | 'rfidBatch' | 'scaleWeight' {
  return EXTENDED_NATIVE_KINDS.has(kind)
}

function renderFieldByKind(
  field: FormFieldSpec,
  value: string,
  ctx: EvalContext,
  disabled: boolean,
  error: string | undefined,
  cb: NativeBlockCallbacks,
): ReactNode {
  const label = tr(cb, `field.${field.id}.label`, field.label)
  const help = trOpt(cb, `field.${field.id}.hint`, field.hint)
  const placeholder = trOpt(cb, `field.${field.id}.placeholder`, field.placeholder)
  if (isExtendedNativeFieldKind(field.kind)) {
    return renderExtendedNativeField(
      field,
      value,
      ctx,
      disabled,
      error,
      cb,
      label,
      help,
      placeholder,
    )
  }
  switch (field.kind) {
    case 'scan':
      return renderScanControl(field, value, ctx, disabled, error, cb)
    case 'quantity':
      return renderQuantityControl(field, value, ctx, disabled, error, cb)
    case 'select':
      return (
        <SelectControl
          key={field.id}
          disabled={disabled}
          error={error}
          help={help}
          label={label}
          onChange={(next) => cb.session.setFieldValue(field, next)}
          options={resolveSelectOptions(field, ctx)}
          placeholder={placeholder}
          required={field.required}
          testID={`field-${field.id}`}
          value={value}
        />
      )
    case 'lookup':
      return renderLookupControl(field, value, ctx, disabled, error, cb)
    case 'switch':
      return (
        <NativeSwitchField
          key={field.id}
          checked={Boolean(readPath(ctx.state, field.stateKey))}
          disabled={disabled}
          error={error}
          help={help}
          label={label}
          onChange={(next) => cb.session.setFieldValue(field, next)}
          testID={`field-${field.id}`}
        />
      )
    case 'textarea':
    case 'number':
    case 'date':
    case 'text':
      return renderTextLikeControl(field, value, disabled, error, cb)
    default:
      return assertNever(field.kind)
  }
}

function renderNativeFormField(
  field: FormFieldSpec,
  ctx: EvalContext,
  cb: NativeBlockCallbacks,
): ReactNode {
  if (field.visible !== undefined && !evaluatePredicate(field.visible, ctx)) {
    return null
  }
  const disabled =
    cb.busy || (field.disabled !== undefined && evaluatePredicate(field.disabled, ctx))
  const value = formatDisplayValue(readPath(ctx.state, field.stateKey))
  const error = cb.fieldErrors[field.stateKey] ?? resolveUdcError(field, ctx)
  return renderFieldByKind(field, value, ctx, disabled, error, cb)
}

function renderFormBlock(
  block: Extract<StackBlock, { kind: 'form' }>,
  ctx: EvalContext,
  cb: NativeBlockCallbacks,
): ReactNode {
  return (
    <Surface key={block.id} testID={`block-${block.id}`}>
      {cb.formErrors.length > 0 ? (
        <Notice message={cb.formErrors.join(' ')} title="Check form values" tone="danger" />
      ) : null}
      <View style={styles.stackGap}>
        {block.fields.map((field) => renderNativeFormField(field, ctx, cb))}
      </View>
      {block.actions.length > 0 ? (
        <FullWidthActions>
          {block.actions
            .filter((btn) => btn.visible === undefined || evaluatePredicate(btn.visible, ctx))
            .map((btn) => (
              <NativeButton
                key={btn.id}
                disabled={
                  cb.busy || (btn.disabled !== undefined && evaluatePredicate(btn.disabled, ctx))
                }
                fullWidth
                label={btn.label}
                onPress={() => {
                  cb.session.runFormActions(block.fields, btn.actions, block.validations)
                }}
                testID={`btn-${btn.id}`}
                variant={mapButtonVariant(btn.variant)}
              />
            ))}
        </FullWidthActions>
      ) : null}
    </Surface>
  )
}

function formatTableCol(
  row: Readonly<Record<string, unknown>>,
  col: TableColumnSpec | undefined,
  localePrefs?: JdeLocalePreferences,
): string {
  return formatTableColumnValue(row, col, localePrefs)
}

function buildRowActions(
  block: Extract<StackBlock, { kind: 'table' }>,
  row: Readonly<Record<string, unknown>>,
  originalRowIndex: number,
  rowCtx: EvalContext,
  cb: NativeBlockCallbacks,
): readonly RecordRowAction[] {
  const actions: RecordRowAction[] = []
  const hasEditableCols = block.columns.some(
    (col) => col.editable === true && col.formula === undefined && col.template === undefined,
  )
  if (hasEditableCols && cb.onEditTableRow !== undefined && originalRowIndex >= 0) {
    actions.push({
      id: `${block.id}-edit`,
      label: 'Edit',
      disabled: cb.busy,
      variant: 'tonal',
      onPress: () => cb.onEditTableRow?.(block, originalRowIndex, row),
    })
  }
  if (block.rowActions && block.rowActions.length > 0) {
    const disabled =
      cb.busy ||
      (block.rowActionDisabled !== undefined && evaluatePredicate(block.rowActionDisabled, rowCtx))
    actions.push({
      id: `${block.id}-primary`,
      label: block.rowActionLabel ?? 'Open',
      disabled,
      variant: 'filled',
      onPress: () => {
        void cb.session.runActions(block.rowActions as readonly StackAction[], row)
      },
    })
  }
  for (const btn of block.rowButtons ?? []) {
    const availability = resolveActionAvailability(btn, rowCtx, cb.busy)
    if (!availability.visible) {
      continue
    }
    actions.push({
      id: btn.id,
      label: btn.label,
      disabled: availability.disabled,
      variant: mapButtonVariant(btn.variant),
      onPress: () => {
        void cb.session.runActions(btn.actions, row)
      },
    })
  }
  return actions
}

function renderTableCardItem(
  block: Extract<StackBlock, { kind: 'table' }>,
  cols: HandheldCardFields,
  row: Readonly<Record<string, unknown>>,
  idx: number,
  originalRowIndex: number,
  ctx: EvalContext,
  cb: NativeBlockCallbacks,
): ReactNode {
  const rowCtx: EvalContext = { ...ctx, item: row }
  const title = cols.titleCol
    ? formatDisplayValue(resolveColumnValue(row, cols.titleCol))
    : `Row ${idx + 1}`
  const subtitle = cols.subtitleCol
    ? formatDisplayValue(resolveColumnValue(row, cols.subtitleCol))
    : undefined
  const badgeRaw = cols.badgeCol ? formatDisplayValue(resolveColumnValue(row, cols.badgeCol)) : ''
  const badgeTone = (cols.badgeCol?.toneMap?.[badgeRaw] ?? 'neutral') as NativeTone
  const metric = formatTableCol(row, cols.metricCol, cb.localePrefs) || undefined
  return (
    <RecordRow
      key={resolveTableRowIdentityKey(block, row, idx)}
      actions={buildRowActions(block, row, originalRowIndex, rowCtx, cb)}
      badge={badgeRaw ? { label: badgeRaw, tone: badgeTone } : undefined}
      details={cols.detailCols.slice(0, 4).map((col) => ({
        label: tr(cb, `column.${col.key}.label`, col.label),
        value: formatTableCol(row, col, cb.localePrefs),
      }))}
      metric={metric}
      subtitle={subtitle || undefined}
      testID={`table-${block.id}-row-${idx}`}
      title={title}
    />
  )
}

function renderNativeGroupSection(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly group: NonNullable<ReturnType<typeof resolveTableView>['groups']>[number]
  readonly cols: HandheldCardFields
  readonly allRows: readonly Readonly<Record<string, unknown>>[]
  readonly ctx: EvalContext
  readonly cb: NativeBlockCallbacks
}): ReactNode {
  const { block, group, cols, allRows, ctx, cb } = options
  const aggregates = computeGroupHeaderAggregates(group, block.groupHeader?.aggregates)
  const actions = block.groupHeader?.actions ?? []
  const groupItem = buildGroupActionItem(group, block.groupBy ?? '')
  const groupCtx: EvalContext = { ...ctx, item: groupItem }
  const visibleActions = actions.filter(
    (btn) => btn.visible === undefined || evaluatePredicate(btn.visible, groupCtx),
  )
  const summaryParts = [
    `${group.rows.length} ${group.rows.length === 1 ? 'row' : 'rows'}`,
    ...aggregates.map((agg) => `${agg.label}: ${agg.formatted}`),
  ]
  return (
    <View
      key={`group-${group.key}`}
      style={styles.stackGap}
      testID={`group-${block.id}-${group.key}`}
    >
      <Surface>
        <View style={styles.groupHeaderRow}>
          <View style={styles.groupHeaderTitleCol}>
            <NativeText variant="heading">{group.label}</NativeText>
            <NativeText variant="meta">{summaryParts.join(' · ')}</NativeText>
          </View>
          {visibleActions.length > 0 ? (
            <View style={styles.groupHeaderActions}>
              {visibleActions.map((btn) => {
                const disabled =
                  cb.busy ||
                  (btn.disabled !== undefined && evaluatePredicate(btn.disabled, groupCtx))
                return (
                  <NativeButton
                    key={btn.id}
                    compact
                    disabled={disabled}
                    label={tr(cb, `button.${btn.id}.label`, btn.label)}
                    onPress={() => {
                      void cb.session.runActions(btn.actions, groupItem)
                    }}
                    testID={`group-action-${block.id}-${group.key}-${btn.id}`}
                    variant={btn.variant === 'primary' ? 'filled' : 'tonal'}
                  />
                )
              })}
            </View>
          ) : null}
        </View>
      </Surface>
      {group.rows.map((row, idx) =>
        renderTableCardItem(block, cols, row, idx, allRows.indexOf(row), ctx, cb),
      )}
    </View>
  )
}

function renderNativeTableBody(options: {
  readonly block: Extract<StackBlock, { kind: 'table' }>
  readonly cols: HandheldCardFields
  readonly allRows: readonly Readonly<Record<string, unknown>>[]
  readonly rows: readonly Readonly<Record<string, unknown>>[]
  readonly groups: ReturnType<typeof resolveTableView>['groups']
  readonly statusVm: ReturnType<typeof resolveTableStatusViewModel>
  readonly ctx: EvalContext
  readonly cb: NativeBlockCallbacks
}): ReactNode {
  const { block, cols, allRows, rows, groups, statusVm, ctx, cb } = options
  if (statusVm.status === 'ready') {
    if (groups !== undefined && groups.length > 0) {
      return groups.map((group) =>
        renderNativeGroupSection({ block, group, cols, allRows, ctx, cb }),
      )
    }
    return rows.map((row, idx) =>
      renderTableCardItem(block, cols, row, idx, allRows.indexOf(row), ctx, cb),
    )
  }
  if (statusVm.status === 'error') {
    return <Notice message={statusVm.emptyMessage} tone="danger" />
  }
  return (
    <Surface>
      <NativeText variant="meta">{statusVm.emptyMessage}</NativeText>
    </Surface>
  )
}

function renderTableBlock(
  block: Extract<StackBlock, { kind: 'table' }>,
  ctx: EvalContext,
  cb: NativeBlockCallbacks,
): ReactNode {
  const view = resolveTableView({ block, state: ctx.state })
  const cols = resolveHandheldCardFields(block, block.columns)
  const tableStatus = resolveTableStatusViewModel({
    block,
    totalRowCount: view.allRows.length,
    visibleRowCount: view.rows.length,
    searchQuery: view.searchQuery,
    busy: cb.busy,
    hasLoadError: cb.hasLoadError,
  })

  return (
    <View key={block.id} style={styles.stackGap} testID={`block-${block.id}`}>
      {block.title ? <SectionHeader title={block.title} /> : null}
      {view.searchable ? (
        <NativeTextField
          label={`Search ${block.title ?? 'records'}`}
          onChangeText={(next) => cb.session.setState(view.searchKey, next)}
          placeholder="Filter records"
          value={view.searchQuery}
        />
      ) : null}
      {block.filterField && view.filterOptions.length > 1 ? (
        <FilterBar
          onChange={(next) =>
            cb.session.setState(
              view.filterKey,
              serializeTableFilterState(decodeTableFilterOption(next)),
            )
          }
          options={view.filterOptions.map((opt) => ({
            value: opt.value,
            label: opt.label,
            count: opt.count,
          }))}
          value={view.activeFilterEncoded}
        />
      ) : null}
      {renderNativeTableBody({
        block,
        cols,
        allRows: view.allRows,
        rows: view.rows,
        groups: view.groups,
        statusVm: tableStatus,
        ctx,
        cb,
      })}
      {cb.session.hasMoreRows(block.rowsPath) ? (
        <NativeButton
          busy={cb.busy}
          busyLabel="Loading more…"
          fullWidth
          label="Load More Records"
          onPress={() => {
            void cb.session.loadMoreRows(block.rowsPath)
          }}
          testID={`btn-load-more-${block.id}`}
          variant="tonal"
        />
      ) : null}
    </View>
  )
}

function resolveMediaObjectKeys(
  block: Extract<StackBlock, { kind: 'attachments' }>,
  ctx: EvalContext,
): readonly string[] {
  return (block.mediaObject?.keyInputs ?? []).map((expr) =>
    formatDisplayValue(evaluateExpr(expr, ctx)).trim(),
  )
}

function renderNativeNoteComposer(
  block: Extract<StackBlock, { kind: 'attachments' }>,
  stateKey: string,
  ctx: EvalContext,
  cb: NativeBlockCallbacks,
): ReactNode {
  const mo = block.mediaObject
  if (mo === undefined) {
    return null
  }
  const draftKey = `__mo_draft_${block.id}`
  const draft = formatDisplayValue(readPath(ctx.state, draftKey))
  return (
    <Surface>
      <NativeTextField
        label="Add JD Edwards Note"
        multiline
        numberOfLines={2}
        onChangeText={(next) => cb.session.setState(draftKey, next)}
        placeholder="Enter note text…"
        testID={`field-note-${block.id}`}
        value={draft}
      />
      <NativeButton
        disabled={cb.busy || draft.trim() === ''}
        fullWidth
        label="Save Note to JDE"
        onPress={() => {
          const keys = resolveMediaObjectKeys(block, ctx)
          void cb.session
            .addNativeAttachmentNote(stateKey, mo.structure, keys, draft)
            .then((ok) => {
              if (ok) {
                cb.session.setState(draftKey, '')
              }
            })
        }}
        testID={`btn-add-note-${block.id}`}
        variant="filled"
      />
    </Surface>
  )
}

function renderNativeAttachmentPreview(
  blockId: string,
  stateKey: string,
  ctx: EvalContext,
  cb: NativeBlockCallbacks,
): ReactNode {
  const raw = readPath(ctx.state, `__mo_preview_${stateKey}`)
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const rec = raw as {
    readonly fileName?: unknown
    readonly mimeType?: unknown
    readonly byteLength?: unknown
    readonly dataUri?: unknown
  }
  const name = formatDisplayValue(rec.fileName)
  if (name === '') {
    return null
  }
  const kb =
    typeof rec.byteLength === 'number' ? `${Math.max(1, Math.round(rec.byteLength / 1024))} KB` : ''
  const mime = formatDisplayValue(rec.mimeType)
  const dataUri = formatDisplayValue(rec.dataUri)
  const isImage = mime.toLowerCase().startsWith('image/') && dataUri !== ''
  const isPdf = mime.toLowerCase() === 'application/pdf' && dataUri !== ''
  return (
    <Surface testID={`mo-preview-${blockId}`}>
      <DocumentCard
        subtitle={[mime, kb].filter(Boolean).join(' · ') || 'Ready to view'}
        title={`Downloaded: ${name}`}
      />
      {isImage ? (
        <Image
          accessibilityLabel={`Preview of ${name}`}
          resizeMode="contain"
          source={{ uri: dataUri }}
          style={styles.attachmentPreviewImage}
          testID={`mo-preview-image-${blockId}`}
        />
      ) : null}
      {isPdf && cb.onSharePdf !== undefined ? (
        <NativeButton
          fullWidth
          label="Open / Share PDF"
          onPress={() => {
            void cb.onSharePdf?.(name, dataUri)
          }}
          testID={`mo-preview-pdf-${blockId}`}
          variant="filled"
        />
      ) : null}
    </Surface>
  )
}

function renderNativeAttachmentListItem(options: {
  readonly block: Extract<StackBlock, { kind: 'attachments' }>
  readonly item: AttachmentLinkItem
  readonly idx: number
  readonly stateKey: string
  readonly ctx: EvalContext
  readonly cb: NativeBlockCallbacks
}): ReactNode {
  const { block, item, idx, stateKey, ctx, cb } = options
  const mo = block.mediaObject
  const itemTitle = item.name || `Attachment ${idx + 1}`
  const seq = item.sequence ?? idx + 1
  const subtitle = item.type
  return (
    <DocumentCard
      key={idx}
      action={
        mo !== undefined
          ? {
              label: 'Preview',
              onPress: () => {
                void cb.session.downloadNativeAttachmentFile(
                  stateKey,
                  mo.structure,
                  resolveMediaObjectKeys(block, ctx),
                  seq,
                  itemTitle,
                )
              },
            }
          : undefined
      }
      subtitle={subtitle}
      testID={`mo-item-${block.id}-${idx}`}
      title={itemTitle}
    />
  )
}

async function captureAndUploadAttachmentPhoto(
  block: Extract<StackBlock, { kind: 'attachments' }>,
  stateKey: string,
  ctx: EvalContext,
  cb: NativeBlockCallbacks,
): Promise<void> {
  const photo = await cb.onCapturePhoto?.()
  if (!photo) {
    return
  }
  if (block.uploadBinding !== undefined) {
    const file = new File([photo.bytes.slice()], photo.fileName, { type: photo.mimeType })
    await cb.session.uploadBinaryAttachment({
      uploadBinding: block.uploadBinding,
      refreshBinding: block.binding,
      inputs: block.inputs,
      targetStateKey: stateKey,
      file,
      acceptedFileTypes: block.acceptedFileTypes,
      maxFileSizeMb: block.maxFileSizeMb,
    })
    return
  }
  if (block.mediaObject !== undefined) {
    await cb.session.uploadNativeAttachmentFile(
      stateKey,
      block.mediaObject.structure,
      resolveMediaObjectKeys(block, ctx),
      photo,
    )
  }
}

function renderNativeAttachmentsContent(options: {
  readonly block: Extract<StackBlock, { kind: 'attachments' }>
  readonly statusVm: ReturnType<typeof resolveAttachmentsStatusViewModel>
  readonly stateKey: string
  readonly ctx: EvalContext
  readonly cb: NativeBlockCallbacks
}): ReactNode {
  const { block, statusVm, stateKey, ctx, cb } = options
  if (statusVm.items.length > 0) {
    return statusVm.items.map((item, idx) =>
      renderNativeAttachmentListItem({ block, item, idx, stateKey, ctx, cb }),
    )
  }
  if (statusVm.status === 'error') {
    return <Notice message={statusVm.emptyMessage} tone="danger" />
  }
  if (statusVm.noteText === '') {
    return <DocumentCard title={statusVm.emptyMessage} />
  }
  return null
}

function renderAttachmentsBlock(
  block: Extract<StackBlock, { kind: 'attachments' }>,
  ctx: EvalContext,
  cb: NativeBlockCallbacks,
): ReactNode {
  const stateKey = uiStateKey.attachments(block.id)
  const loaded = readPath(ctx.state, stateKey)
  const statusVm = resolveAttachmentsStatusViewModel({
    block,
    loaded,
    busy: cb.busy,
    hasLoadError: cb.hasLoadError,
    promptLoadMessage: 'Tap Refresh JDE Attachments to load notes and files.',
  })
  const { noteText } = statusVm
  const mo = block.mediaObject
  const canCapturePhoto =
    cb.onCapturePhoto !== undefined && (block.uploadBinding !== undefined || mo !== undefined)

  return (
    <View key={block.id} style={styles.stackGap} testID={`block-${block.id}`}>
      <SectionHeader title={block.title} />
      {mo !== undefined ? (
        <NativeButton
          disabled={cb.busy}
          fullWidth
          label="Refresh JDE Attachments"
          onPress={() => {
            void cb.session.loadNativeAttachments(
              stateKey,
              mo.structure,
              resolveMediaObjectKeys(block, ctx),
            )
          }}
          testID={`btn-load-attachments-${block.id}`}
          variant="tonal"
        />
      ) : null}
      {canCapturePhoto ? (
        <NativeButton
          disabled={cb.busy}
          fullWidth
          label="Capture Photo Attachment"
          onPress={() => void captureAndUploadAttachmentPhoto(block, stateKey, ctx, cb)}
          testID={`btn-capture-photo-${block.id}`}
          variant="tonal"
        />
      ) : null}
      {noteText !== '' ? (
        <DocumentCard subtitle={noteText} testID={`mo-note-${block.id}`} title="Record Note" />
      ) : null}
      {renderNativeAttachmentPreview(block.id, stateKey, ctx, cb)}
      {renderNativeAttachmentsContent({ block, statusVm, stateKey, ctx, cb })}
      {renderNativeNoteComposer(block, stateKey, ctx, cb)}
    </View>
  )
}

function resolveNativeMetricCurrency(
  item: { readonly currencyCode?: string | undefined; readonly currencyKey?: string | undefined },
  ctx: EvalContext,
): string | undefined {
  if (item.currencyKey) {
    const code = formatDisplayValue(readPath(ctx.state, item.currencyKey)).trim()
    return code !== '' ? code : (item.currencyCode ?? '')
  }
  return item.currencyCode
}

type LiveMetricKeyTarget = {
  readonly id: string
  readonly watchlistId?: string | undefined
  readonly widgetId?: string | undefined
}

function resolveNativeMetricLiveError(item: LiveMetricKeyTarget, ctx: EvalContext): string {
  if (item.watchlistId) {
    return formatDisplayValue(readPath(ctx.state, uiStateKey.watchlistError(item.id))).trim()
  }
  if (item.widgetId) {
    return formatDisplayValue(readPath(ctx.state, uiStateKey.widgetError(item.id))).trim()
  }
  return ''
}

function resolveNativeMetricLiveOverride(item: LiveMetricKeyTarget, ctx: EvalContext): unknown {
  if (item.watchlistId) {
    return readPath(ctx.state, uiStateKey.watchlist(item.id))
  }
  if (item.widgetId) {
    return readPath(ctx.state, uiStateKey.widget(item.id))
  }
  return undefined
}

function renderMetricsBlock(
  block: Extract<StackBlock, { kind: 'metrics' }>,
  ctx: EvalContext,
): ReactNode {
  const localePrefs = resolveJdeLocalePreferences(ctx.user)
  return (
    <View key={block.id} style={styles.stackGap} testID={`block-${block.id}`}>
      {block.title ? <SectionHeader title={block.title} /> : null}
      {block.items.map((item) => {
        const liveError = resolveNativeMetricLiveError(item, ctx)
        if (liveError !== '') {
          return (
            <Notice
              key={item.id}
              message={liveError}
              testID={`metric-error-${item.id}`}
              title={item.label}
              tone="danger"
            />
          )
        }
        const liveOverride = resolveNativeMetricLiveOverride(item, ctx)
        const val =
          liveOverride !== undefined ? liveOverride : computeMetricDisplayValue(item, ctx, false)
        return (
          <QuantityHero
            key={item.id}
            label={item.label}
            value={formatCellValue(val, item.format, {
              decimalShift: item.decimalShift,
              currencyCode: resolveNativeMetricCurrency(item, ctx),
              localePrefs,
            })}
          />
        )
      })}
    </View>
  )
}

function renderActionsBlock(
  block: Extract<StackBlock, { kind: 'actions' }>,
  ctx: EvalContext,
  cb: NativeBlockCallbacks,
): ReactNode {
  return (
    <FullWidthActions key={block.id}>
      {block.buttons
        .filter((btn) => btn.visible === undefined || evaluatePredicate(btn.visible, ctx))
        .map((btn) => (
          <NativeButton
            key={btn.id}
            disabled={
              cb.busy || (btn.disabled !== undefined && evaluatePredicate(btn.disabled, ctx))
            }
            fullWidth
            label={
              btn.hotkey
                ? `${tr(cb, `button.${btn.id}.label`, btn.label)} [${btn.hotkey}]`
                : tr(cb, `button.${btn.id}.label`, btn.label)
            }
            onPress={() => {
              void cb.session.runActions(btn.actions)
            }}
            testID={`btn-${btn.id}`}
            variant={mapButtonVariant(btn.variant)}
          />
        ))}
    </FullWidthActions>
  )
}

function renderRawResponseBlock(
  block: Extract<StackBlock, { kind: 'rawResponse' }>,
  ctx: EvalContext,
): ReactNode {
  const viewModel = resolveRawResponseViewModel(block, ctx)
  return (
    <Surface key={block.id} testID={`block-${block.id}`}>
      <NativeText variant="label">{block.label ?? 'JDE Response'}</NativeText>
      <NativeText variant="meta">{viewModel.text}</NativeText>
    </Surface>
  )
}

function NativeProgress({
  block,
  ctx,
}: {
  readonly block: Extract<StackBlock, { kind: 'progress' }>
  readonly ctx: EvalContext
}) {
  const { palette } = useNativeTheme()
  const projected = LEAF_DEFS.progress.project(block, ctx)
  if (projected.status === 'unavailable') {
    return <Notice message={projected.reason} testID={`block-${block.id}`} tone="warning" />
  }
  const { label, summary, percent } = projected.view
  return (
    <Surface testID={`block-${block.id}`}>
      <NativeText variant="label">{label}</NativeText>
      <NativeText>{summary}</NativeText>
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={label}
        accessibilityValue={{ min: 0, max: 100, now: percent, text: summary }}
        style={[styles.chartTrack, { backgroundColor: palette.bgElevated }]}
      >
        <View
          style={[styles.chartFill, { width: `${percent}%`, backgroundColor: palette.brand }]}
        />
      </View>
    </Surface>
  )
}

function renderBannerBlock(
  block: Extract<StackBlock, { kind: 'banner' }>,
  ctx: EvalContext,
): ReactNode {
  const projected = LEAF_DEFS.banner.project(block, ctx)
  if (projected.status === 'unavailable') {
    return (
      <Notice
        key={block.id}
        message={projected.reason}
        testID={`block-${block.id}`}
        tone={block.tone}
      />
    )
  }
  const { title, message } = projected.view
  return (
    <Notice
      key={block.id}
      message={message}
      testID={`block-${block.id}`}
      title={title}
      tone={block.tone}
    />
  )
}

function renderSectionBlock(
  block: Extract<StackBlock, { kind: 'section' }>,
  ctx: EvalContext,
  cb: NativeBlockCallbacks,
): ReactNode {
  return (
    <View key={block.id} style={styles.stackGap} testID={`block-${block.id}`}>
      <SectionHeader
        description={block.description ? evaluateText(block.description, ctx) : undefined}
        step={block.step}
        title={evaluateText(block.title, ctx)}
      />
      {block.blocks.map((child) => renderNativeBlock(child, ctx, cb))}
    </View>
  )
}

function renderFactsBlock(
  block: Extract<StackBlock, { kind: 'facts' }>,
  ctx: EvalContext,
): ReactNode {
  const localePrefs = resolveJdeLocalePreferences(ctx.user)
  return (
    <Surface key={block.id} testID={`block-${block.id}`}>
      {block.title ? <NativeText variant="heading">{block.title}</NativeText> : null}
      <FactList
        items={block.items.map((item) => ({
          label: item.label,
          value: formatCellValue(evaluateExpr(item.value, ctx), item.format, {
            decimalShift: item.decimalShift,
            currencyCode: resolveNativeMetricCurrency(item, ctx),
            localePrefs,
          }),
        }))}
      />
    </Surface>
  )
}

function NativeBarChartSurface({
  block,
  ctx,
  cb,
}: {
  readonly block: Extract<StackBlock, { kind: 'chart' }>
  readonly ctx: EvalContext
  readonly cb: NativeBlockCallbacks
}) {
  const { palette } = useNativeTheme()
  const rows = toRowRecords(readPath(ctx.state, block.rowsPath))
  const series = computeChartSeries(rows, {
    labelKey: block.labelKey,
    valueKey: block.valueKey,
    aggregate: block.aggregate,
    format: block.format,
    maxBars: block.maxBars ?? 8,
  })
  const activeFilter = block.filterStateKey
    ? formatDisplayValue(readPath(ctx.state, block.filterStateKey))
    : ''
  const localePrefs = resolveJdeLocalePreferences(ctx.user)

  const emptyChartNode = cb.hasLoadError ? (
    <Notice
      message="Could not load data for this chart. Refresh and try again."
      testID={`chart-error-${block.id}`}
      tone="danger"
    />
  ) : (
    <NativeText variant="meta">No data available for chart.</NativeText>
  )

  return (
    <Surface testID={`block-${block.id}`}>
      <NativeText variant="heading">{block.title}</NativeText>
      {series.length === 0 ? (
        emptyChartNode
      ) : (
        <View style={styles.chartList}>
          {series.map((entry) => {
            const pct = Math.max(6, Math.round(entry.percent))
            const selected = activeFilter !== '' && activeFilter === entry.label
            const formatted = formatCellValue(entry.value, block.format ?? 'number', {
              localePrefs,
            })
            return (
              <Pressable
                key={entry.label}
                disabled={block.filterStateKey === undefined}
                onPress={() => {
                  if (block.filterStateKey) {
                    cb.session.setState(block.filterStateKey, selected ? '' : entry.label)
                  }
                }}
                style={styles.chartRow}
                testID={`chart-${block.id}-bar-${entry.label}`}
              >
                <View style={styles.chartRowHead}>
                  <NativeText variant="label">{entry.label}</NativeText>
                  <NativeText variant="meta">{formatted}</NativeText>
                </View>
                <View style={[styles.chartTrack, { backgroundColor: palette.bgElevated }]}>
                  <View
                    style={[
                      styles.chartFill,
                      {
                        width: `${pct}%`,
                        backgroundColor: selected ? palette.brandPressed : palette.brand,
                      },
                    ]}
                  />
                </View>
              </Pressable>
            )
          })}
        </View>
      )}
    </Surface>
  )
}

function renderNativeFileUploadBlock(
  block: Extract<StackBlock, { kind: 'fileUpload' }>,
  ctx: EvalContext,
  cb: NativeBlockCallbacks,
): ReactNode {
  const existing = toRowRecords(readPath(ctx.state, block.targetStateKey))
  const handleImport = async () => {
    const imported = await cb.onImportSpreadsheet?.(block)
    if (imported !== undefined) {
      cb.session.setState(block.targetStateKey, imported)
    }
  }
  return (
    <Surface key={block.id} testID={`block-${block.id}`}>
      <View style={styles.chartRowHead}>
        <NativeText variant="heading">{block.title}</NativeText>
        <StatusBadge
          label={`${existing.length} row${existing.length === 1 ? '' : 's'}`}
          tone={existing.length > 0 ? 'success' : 'neutral'}
        />
      </View>
      {block.description ? <NativeText variant="meta">{block.description}</NativeText> : null}
      <NativeButton
        disabled={cb.busy || cb.onImportSpreadsheet === undefined}
        fullWidth
        label={
          cb.onImportSpreadsheet !== undefined
            ? 'Import CSV / Spreadsheet'
            : 'Spreadsheet picker unavailable on this device'
        }
        onPress={() => void handleImport()}
        testID={`btn-import-${block.id}`}
        variant="tonal"
      />
    </Surface>
  )
}

function renderSplitBlock(
  block: Extract<StackBlock, { kind: 'split' }>,
  ctx: EvalContext,
  cb: NativeBlockCallbacks,
): ReactNode {
  const isTwoCol = cb.isTablet === true
  return (
    <View
      key={block.id}
      style={isTwoCol ? styles.splitRowTablet : styles.stackGap}
      testID={`block-${block.id}`}
    >
      <View style={isTwoCol ? styles.splitCol : styles.stackGap} testID={`split-left-${block.id}`}>
        {block.left.map((child) => renderNativeBlock(child, ctx, cb))}
      </View>
      <View style={isTwoCol ? styles.splitCol : styles.stackGap} testID={`split-right-${block.id}`}>
        {block.right.map((child) => renderNativeBlock(child, ctx, cb))}
      </View>
    </View>
  )
}

type BlockRendererMap = {
  readonly [K in StackBlock['kind']]: (
    block: Extract<StackBlock, { kind: K }>,
    ctx: EvalContext,
    cb: NativeBlockCallbacks,
  ) => ReactNode
}

function renderNativeDecisionSlaBadge(vm: DecisionBarViewModel, blockId: string): ReactNode {
  if (!vm.slaBadge.visible) {
    return null
  }
  return (
    <StatusBadge
      label={vm.slaBadge.label}
      testID={`decision-sla-${blockId}`}
      tone={vm.slaBadge.tone as NativeTone}
    />
  )
}

function renderNativeDecisionActions(options: {
  readonly blockId: string
  readonly vm: DecisionBarViewModel
  readonly session: StackSession
}): ReactNode {
  const { blockId, vm, session } = options
  return (
    <View style={styles.decisionActionsGap}>
      <NativeButton
        disabled={!vm.canApprove}
        fullWidth
        label="Approve"
        onPress={() => void session.runActions(vm.approveActions)}
        testID={`decision-approve-${blockId}`}
        variant="filled"
      />
      {vm.rejectBinding !== '' ? (
        <NativeButton
          disabled={!vm.canReject}
          fullWidth
          label="Reject"
          onPress={() => void session.runActions(vm.rejectActions)}
          testID={`decision-reject-${blockId}`}
          variant="danger"
        />
      ) : null}
    </View>
  )
}

function renderNativeDecisionHeader(vm: DecisionBarViewModel, blockId: string): ReactNode {
  return (
    <>
      <View style={styles.chartRowHead}>
        <NativeText variant="heading">{vm.title}</NativeText>
        <View style={styles.decisionBadgeRow}>
          <StatusBadge
            label={vm.decision.authorized ? 'Authorized' : 'Escalation Required'}
            tone={vm.decision.authorized ? 'success' : 'warning'}
          />
          {renderNativeDecisionSlaBadge(vm, blockId)}
        </View>
      </View>
      {vm.decision.requiredTier ? <NativeText variant="meta">{vm.tierLabel}</NativeText> : null}
      {vm.escalationNote !== undefined ? (
        <NativeText variant="meta">{vm.escalationNote}</NativeText>
      ) : null}
    </>
  )
}

function renderNativeDecisionBarBlock(
  block: Extract<StackBlock, { kind: 'decisionBar' }>,
  ctx: EvalContext,
  cb: NativeBlockCallbacks,
): ReactNode {
  const policy = cb.session.activeApprovals?.[block.policyId]
  if (policy === undefined) {
    return (
      <Notice
        key={block.id}
        title={`Approval policy "${block.policyId}" not found`}
        tone="warning"
      />
    )
  }
  const vm = resolveDecisionBarViewModel(block, policy, ctx, {
    disabled: cb.busy,
    localePrefs: cb.localePrefs,
  })
  return (
    <Surface key={block.id} testID={`block-${block.id}`}>
      {renderNativeDecisionHeader(vm, block.id)}
      <NativeTextField
        editable={!cb.busy && vm.decision.authorized}
        label={vm.requireReason ? 'Decision justification (required to reject)' : 'Decision notes'}
        multiline
        numberOfLines={2}
        onChangeText={(next) => cb.session.setState(vm.reasonKey, next)}
        placeholder="Record approval or rejection rationale…"
        testID={`decision-reason-${block.id}`}
        value={vm.reasonText}
      />
      {renderNativeDecisionActions({
        blockId: block.id,
        vm,
        session: cb.session,
      })}
    </Surface>
  )
}

function renderTabsBlock(
  block: Extract<StackBlock, { kind: 'tabs' }>,
  ctx: EvalContext,
  cb: NativeBlockCallbacks,
): ReactNode {
  const vm = resolveTabsBlockViewModel(block, ctx, cb.session.activeTabFor(block.id))
  return (
    <View key={block.id} style={styles.stackGap} testID={`block-${block.id}`}>
      <FilterBar
        onChange={(nextKey) => {
          cb.session.setActiveTab(block.id, nextKey)
          if (block.stateKey !== undefined && block.stateKey.trim() !== '') {
            cb.session.setState(block.stateKey, nextKey)
          }
        }}
        options={vm.options.map((opt) => ({
          value: opt.key,
          label: opt.label,
          count: opt.count,
        }))}
        testID={`tabs-${block.id}`}
        value={vm.activeKey}
      />
      {vm.activePane !== undefined ? (
        <View style={styles.stackGap} testID={`tabs-${block.id}-panel-${vm.activePane.key}`}>
          {vm.activePane.blocks.map((child) => renderNativeBlock(child, ctx, cb))}
        </View>
      ) : null}
    </View>
  )
}

const NATIVE_BLOCK_RENDERERS: BlockRendererMap = {
  banner: (block, ctx) => renderBannerBlock(block, ctx),
  progress: (block, ctx) => <NativeProgress key={block.id} block={block} ctx={ctx} />,
  section: (block, ctx, cb) => renderSectionBlock(block, ctx, cb),
  split: (block, ctx, cb) => renderSplitBlock(block, ctx, cb),
  tabs: (block, ctx, cb) => renderTabsBlock(block, ctx, cb),
  form: (block, ctx, cb) => renderFormBlock(block, ctx, cb),
  facts: (block, ctx) => renderFactsBlock(block, ctx),
  metrics: (block, ctx) => renderMetricsBlock(block, ctx),
  table: (block, ctx, cb) => renderTableBlock(block, ctx, cb),
  actions: (block, ctx, cb) => renderActionsBlock(block, ctx, cb),
  attachments: (block, ctx, cb) => renderAttachmentsBlock(block, ctx, cb),
  rawResponse: (block, ctx) => renderRawResponseBlock(block, ctx),
  fileUpload: (block, ctx, cb) => renderNativeFileUploadBlock(block, ctx, cb),
  chart: (block, ctx, cb) => (
    <NativeBarChartSurface key={block.id} block={block} cb={cb} ctx={ctx} />
  ),
  decisionBar: (block, ctx, cb) => renderNativeDecisionBarBlock(block, ctx, cb),
}

function renderNativeBlockByKind(
  block: StackBlock,
  ctx: EvalContext,
  cb: NativeBlockCallbacks,
): ReactNode {
  const renderer = NATIVE_BLOCK_RENDERERS[block.kind] as (
    b: StackBlock,
    c: EvalContext,
    callbacks: NativeBlockCallbacks,
  ) => ReactNode
  return renderer(block, ctx, cb)
}

export function renderNativeBlock(
  block: StackBlock,
  ctx: EvalContext,
  cb: NativeBlockCallbacks,
): ReactNode {
  if (block.visible !== undefined && !evaluatePredicate(block.visible, ctx)) {
    return null
  }
  return renderNativeBlockByKind(block, ctx, cb)
}

const styles = StyleSheet.create({
  stackGap: {
    gap: m.space3,
  },
  splitRowTablet: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: m.space4,
  },
  splitCol: {
    flex: 1,
    gap: m.space3,
  },
  chartList: {
    gap: m.space2,
  },
  chartRow: {
    gap: 4,
  },
  chartRowHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: m.space2,
  },
  chartTrack: {
    height: 12,
    borderRadius: m.radiusBadge,
    overflow: 'hidden',
  },
  chartFill: {
    height: 12,
    borderRadius: m.radiusBadge,
  },
  attachmentPreviewImage: {
    width: '100%',
    height: 200,
    borderRadius: m.radiusMd,
  },
  decisionBadgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: m.space1,
    alignItems: 'center',
  },
  decisionActionsGap: {
    gap: m.space4,
    width: '100%',
  },
  groupHeaderRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: m.space2,
  },
  groupHeaderTitleCol: {
    flexShrink: 1,
    gap: m.space1,
  },
  groupHeaderActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: m.space2,
  },
})
