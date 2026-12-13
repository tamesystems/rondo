import { css, on, type RemixNode } from 'remix/component'

import type {
  BadgeTone,
  BindingExpr,
  ColumnFormat,
  DynamicOptionsSpec,
  FactItemSpec,
  FormFieldSpec,
  MetricAggregate,
  MetricItemSpec,
  SelectOptionSpec,
  StackAction,
  StackBlock,
  StackSpec,
  TableBulkActionSpec,
  TableColumnSpec,
} from '@tamesystems/rondo-stacks'
import {
  Button,
  color,
  Icon,
  input,
  muted,
  SelectField,
  TextField,
  Tooltip,
  typeScale,
} from '@tamesystems/rondo-ui'

import {
  renderBindingPreviewChip,
  renderInsertValuePicker,
  renderPredicateRuleEditor,
} from './InspectorControls.tsx'

function formatBindingText(expr: BindingExpr | undefined): string {
  if (expr === undefined || expr === null) {
    return ''
  }
  if (typeof expr === 'string' || typeof expr === 'number' || typeof expr === 'boolean') {
    return String(expr)
  }
  if ('$template' in expr) {
    return expr.$template
  }
  if ('$state' in expr) {
    return `{{${expr.$state}}}`
  }
  return JSON.stringify(expr)
}

function parseBindingText(text: string): BindingExpr {
  return text.includes('{{') ? { $template: text } : text
}

function moveItem<T>(items: readonly T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta
  if (target < 0 || target >= items.length) {
    return [...items]
  }
  const next = [...items]
  const [moved] = next.splice(index, 1)
  if (moved !== undefined) {
    next.splice(target, 0, moved)
  }
  return next
}

function renderRowOrderActions(options: {
  readonly index: number
  readonly total: number
  readonly itemNoun: string
  readonly onMoveUp: () => void
  readonly onMoveDown: () => void
  readonly onRemove: () => void
  readonly disableRemove?: boolean | undefined
}): RemixNode {
  return (
    <div mix={rowActions}>
      <Tooltip label="Move up" align="end">
        <button
          type="button"
          disabled={options.index === 0}
          aria-label={`Move ${options.itemNoun} ${options.index + 1} up`}
          mix={[miniIconBtn, on('click', options.onMoveUp)]}
        >
          <Icon name="arrowUp" size={13} />
        </button>
      </Tooltip>
      <Tooltip label="Move down" align="end">
        <button
          type="button"
          disabled={options.index >= options.total - 1}
          aria-label={`Move ${options.itemNoun} ${options.index + 1} down`}
          mix={[miniIconBtn, on('click', options.onMoveDown)]}
        >
          <Icon name="arrowDown" size={13} />
        </button>
      </Tooltip>
      <Tooltip label={`Remove ${options.itemNoun}`} align="end">
        <button
          type="button"
          disabled={options.disableRemove === true}
          aria-label={`Remove ${options.itemNoun} ${options.index + 1}`}
          mix={[miniIconDanger, on('click', options.onRemove)]}
        >
          <Icon name="trash" size={13} />
        </button>
      </Tooltip>
    </div>
  )
}

function collectSavedResultKeys(spec: StackSpec): string[] {
  const keys = new Set<string>()
  const inspectActions = (actions: readonly StackAction[] | undefined) => {
    for (const step of actions ?? []) {
      if (step.type === 'callOrchestration' && step.targetStateKey) {
        keys.add(step.targetStateKey)
      }
    }
  }
  const inspectBlocks = (blocks: readonly StackBlock[]) => {
    for (const block of blocks) {
      if (block.kind === 'section') {
        inspectBlocks(block.blocks)
      } else if (block.kind === 'split') {
        inspectBlocks(block.left)
        inspectBlocks(block.right)
      } else if (block.kind === 'form') {
        for (const btn of block.actions) {
          inspectActions(btn.actions)
        }
      } else if (block.kind === 'actions') {
        for (const btn of block.buttons) {
          inspectActions(btn.actions)
        }
      } else if (block.kind === 'table' && block.rowsPath) {
        keys.add(block.rowsPath)
      } else if (block.kind === 'fileUpload' && block.targetStateKey) {
        keys.add(block.targetStateKey)
      }
    }
  }
  for (const card of spec.cards) {
    inspectActions(card.onEnter)
    inspectBlocks(card.blocks)
  }
  for (const key of Object.keys(spec.initialState)) {
    keys.add(key)
  }
  return [...keys]
}

function renderDynamicColumnControl(options: {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly placeholder: string
  readonly hint: string
  readonly columns: readonly TableColumnSpec[]
  readonly emptyLabel?: string | undefined
  readonly onChange: (val: string) => void
}): RemixNode {
  if (options.columns.length === 0) {
    return (
      <TextField
        id={options.id}
        label={options.label}
        value={options.value}
        placeholder={options.placeholder}
        hint={options.hint}
        onChange={(val) => options.onChange(val.trim())}
      />
    )
  }
  const colOptions = [
    { value: '', label: options.emptyLabel ?? 'Choose column…' },
    ...options.columns.map((col) => ({
      value: col.key,
      label: col.label === col.key ? col.key : `${col.label} (${col.key})`,
    })),
  ]
  if (options.value !== '' && !options.columns.some((col) => col.key === options.value)) {
    colOptions.push({ value: options.value, label: options.value })
  }
  return (
    <SelectField
      id={options.id}
      label={options.label}
      value={options.value}
      options={colOptions}
      hint={options.hint}
      onChange={options.onChange}
    />
  )
}

function renderDynamicOptionsConfig(options: {
  readonly source: DynamicOptionsSpec
  readonly spec: StackSpec
  readonly onChange: (next: DynamicOptionsSpec) => void
}): RemixNode {
  const { source, spec, onChange } = options
  const tableSources = collectMetricTableSources(spec)
  const keyOptions = [
    { value: '', label: 'Custom saved name…' },
    ...tableSources.map((src) => ({ value: src.rowsPath, label: src.label })),
  ]
  const matchedSource = tableSources.find((src) => src.rowsPath === source.rowsPath)
  const matchedCols = matchedSource?.columns ?? []

  return (
    <div mix={dynamicGroup}>
      <SelectField
        id="insp-field-opt-source-pick"
        label="Lookup data source"
        value={matchedSource ? source.rowsPath : ''}
        options={keyOptions}
        hint='Matches "Save loaded data as" on Card open or "Save results as" on a lookup button.'
        onChange={(value) => {
          onChange({ ...source, rowsPath: value })
        }}
      />
      {matchedSource === undefined ? (
        <TextField
          id="insp-field-opt-rows"
          label="Saved lookup name"
          value={source.rowsPath}
          placeholder="orders"
          onChange={(value) => onChange({ ...source, rowsPath: value.trim() })}
        />
      ) : null}
      {renderDynamicColumnControl({
        id: 'insp-field-opt-valkey',
        label: 'Option value column',
        value: source.valueKey,
        placeholder: 'F0005_KY',
        hint: 'Column sent to JD Edwards when this option is picked.',
        columns: matchedCols,
        onChange: (valueKey) => onChange({ ...source, valueKey }),
      })}
      {renderDynamicColumnControl({
        id: 'insp-field-opt-lblkey',
        label: 'Option label column (optional)',
        value: source.labelKey ?? '',
        placeholder: 'F0005_DL01',
        hint: 'Leave blank to show the value column as the label.',
        columns: matchedCols,
        emptyLabel: 'Same as value column',
        onChange: (val) => onChange({ ...source, labelKey: val || undefined }),
      })}
    </div>
  )
}

function renderStaticOptionsRows(
  items: readonly SelectOptionSpec[],
  onChange: (next: SelectOptionSpec[]) => void,
): RemixNode {
  return (
    <div mix={listStack}>
      {items.length === 0 ? (
        <p mix={[muted, emptyHint]}>No choices yet. Add one below.</p>
      ) : (
        items.map((opt, index) => (
          <div key={index} mix={itemCard}>
            <div mix={itemCardHeader}>
              <span mix={itemIdx}>{`Choice ${index + 1}`}</span>
              {renderRowOrderActions({
                index,
                total: items.length,
                itemNoun: 'choice',
                onMoveUp: () => onChange(moveItem(items, index, -1)),
                onMoveDown: () => onChange(moveItem(items, index, 1)),
                onRemove: () => onChange(items.filter((_, i) => i !== index)),
              })}
            </div>
            <div mix={twoMiniCols}>
              <label mix={miniField}>
                <span mix={miniLabel}>Label</span>
                <input
                  type="text"
                  aria-label={`Choice ${index + 1} label`}
                  value={opt.label}
                  placeholder="Credit hold"
                  mix={[
                    input,
                    compactInput,
                    on('input', (event) => {
                      const label = event.currentTarget.value
                      onChange(items.map((item, i) => (i === index ? { ...item, label } : item)))
                    }),
                  ]}
                />
              </label>
              <label mix={miniField}>
                <span mix={miniLabel}>JDE value</span>
                <input
                  type="text"
                  aria-label={`Choice ${index + 1} value`}
                  value={opt.value}
                  placeholder="C1"
                  mix={[
                    input,
                    compactInput,
                    on('input', (event) => {
                      const value = event.currentTarget.value
                      onChange(items.map((item, i) => (i === index ? { ...item, value } : item)))
                    }),
                  ]}
                />
              </label>
            </div>
          </div>
        ))
      )}
      <Button
        size="sm"
        variant="secondary"
        onPress={() => {
          const n = items.length + 1
          onChange([...items, { value: `OPTION_${n}`, label: `Option ${n}` }])
        }}
      >
        + Add choice
      </Button>
    </div>
  )
}

const COMMON_JDE_UDC_PRESETS: readonly {
  readonly id: string
  readonly label: string
  readonly sy: string
  readonly rt: string
}[] = [
  { id: '42:HC', label: 'Hold Codes (42 / HC)', sy: '42', rt: 'HC' },
  { id: '00:DT', label: 'Document Types (00 / DT)', sy: '00', rt: 'DT' },
  { id: '00:S', label: 'States / Provinces (00 / S)', sy: '00', rt: 'S' },
  { id: '00:CN', label: 'Countries (00 / CN)', sy: '00', rt: 'CN' },
  { id: '41:P1', label: 'Item Master Category (41 / P1)', sy: '41', rt: 'P1' },
  { id: '01:ST', label: 'Address Book Search Types (01 / ST)', sy: '01', rt: 'ST' },
]

function renderUdcOptionsConfig(options: {
  readonly udc: { readonly sy: string; readonly rt: string }
  readonly onChange: (next: { readonly sy: string; readonly rt: string }) => void
}): RemixNode {
  const { udc, onChange } = options
  const matched = COMMON_JDE_UDC_PRESETS.find((p) => p.sy === udc.sy && p.rt === udc.rt)
  return (
    <div mix={listStack}>
      <SelectField
        id="insp-field-udc-preset"
        label="Common JD Edwards UDC"
        value={matched?.id ?? ''}
        options={[
          { value: '', label: 'Custom SY / RT…' },
          ...COMMON_JDE_UDC_PRESETS.map((p) => ({ value: p.id, label: p.label })),
        ]}
        onChange={(id) => {
          const picked = COMMON_JDE_UDC_PRESETS.find((p) => p.id === id)
          if (picked) {
            onChange({ sy: picked.sy, rt: picked.rt })
          }
        }}
      />
      <div mix={twoMiniCols}>
        <TextField
          id="insp-field-udc-sy"
          label="Product code (SY)"
          value={udc.sy}
          placeholder="42"
          onChange={(sy) => onChange({ ...udc, sy: sy.trim().toUpperCase() })}
        />
        <TextField
          id="insp-field-udc-rt"
          label="UDC table (RT)"
          value={udc.rt}
          placeholder="HC"
          onChange={(rt) => onChange({ ...udc, rt: rt.trim().toUpperCase() })}
        />
      </div>
    </div>
  )
}

function resolveDropdownChoiceMode(field: FormFieldSpec): 'static' | 'dynamic' | 'udc' {
  if (field.udc !== undefined) {
    return 'udc'
  }
  return field.optionsSource !== undefined ? 'dynamic' : 'static'
}

/** Inline dropdown options editor supporting Static choices, JDE lookups, and live F0005 UDCs. */
export function renderDropdownChoicesEditor(options: {
  readonly field: FormFieldSpec
  readonly spec: StackSpec
  readonly onUpdate: (patch: Partial<Omit<FormFieldSpec, 'id'>>) => void
}): RemixNode {
  const { field, spec, onUpdate } = options
  const mode = resolveDropdownChoiceMode(field)
  const defaultRowsPath = collectSavedResultKeys(spec)[0] ?? 'lookupRows'

  return (
    <div mix={sectionBox}>
      <SelectField
        id="insp-field-opt-mode"
        label="Choice source"
        value={mode}
        options={[
          { value: 'static', label: 'Fixed list of choices', icon: 'list' },
          { value: 'udc', label: 'Live JDE UDC (F0005)', icon: 'database' },
          { value: 'dynamic', label: 'JD Edwards lookup', icon: 'search' },
        ]}
        onChange={(value) => {
          if (value === 'udc') {
            onUpdate({ udc: field.udc ?? { sy: '42', rt: 'HC' }, optionsSource: undefined })
            return
          }
          if (value === 'dynamic') {
            onUpdate({
              udc: undefined,
              optionsSource: field.optionsSource ?? {
                rowsPath: defaultRowsPath,
                valueKey: '',
              },
            })
            return
          }
          onUpdate({ udc: undefined, optionsSource: undefined })
        }}
      />
      {mode === 'udc' && field.udc !== undefined
        ? renderUdcOptionsConfig({
            udc: field.udc,
            onChange: (next) => onUpdate({ udc: next }),
          })
        : null}
      {mode === 'dynamic' && field.optionsSource !== undefined
        ? renderDynamicOptionsConfig({
            source: field.optionsSource,
            spec,
            onChange: (next) => onUpdate({ optionsSource: next }),
          })
        : null}
      {mode === 'static'
        ? renderStaticOptionsRows(field.options ?? [], (next) => onUpdate({ options: next }))
        : null}
    </div>
  )
}

export const FORMAT_OPTIONS: readonly { readonly value: ColumnFormat; readonly label: string }[] = [
  { value: 'text', label: 'Plain text' },
  { value: 'currency', label: 'Currency ($)' },
  { value: 'number', label: 'Number (1,234)' },
  { value: 'percent', label: 'Percent (%)' },
  { value: 'date', label: 'Date (MM/DD/YYYY)' },
  { value: 'jdeJulian', label: 'JDE Julian (CYYDDD)' },
]

function isColumnFormat(value: string): value is ColumnFormat {
  return (
    value === 'text' ||
    value === 'currency' ||
    value === 'number' ||
    value === 'percent' ||
    value === 'date' ||
    value === 'jdeJulian'
  )
}

function isMetricAggregate(value: string): value is MetricAggregate {
  return (
    value === 'count' || value === 'sum' || value === 'avg' || value === 'min' || value === 'max'
  )
}

interface SelectableTableSource {
  readonly id: string
  readonly title: string
  readonly selectStateKey: string
  readonly columns: readonly TableColumnSpec[]
}

function collectSelectableTableSources(spec: StackSpec): SelectableTableSource[] {
  const found: SelectableTableSource[] = []
  const visit = (blocks: readonly StackBlock[]) => {
    for (const block of blocks) {
      if (block.kind === 'table' && block.selectStateKey && block.columns.length > 0) {
        found.push({
          id: block.id,
          title: block.title || block.id,
          selectStateKey: block.selectStateKey,
          columns: block.columns,
        })
      } else if (block.kind === 'section') {
        visit(block.blocks)
      } else if (block.kind === 'split') {
        visit(block.left)
        visit(block.right)
      }
    }
  }
  for (const card of spec.cards) {
    visit(card.blocks)
  }
  return found
}

function isStarterPlaceholderFact(entry: FactItemSpec): boolean {
  const val = formatBindingText(entry.value).trim()
  return (entry.label === 'New fact' && val === '') || (entry.label === 'Field' && val === 'Value')
}

function mergeFactsFromTable(
  existing: readonly FactItemSpec[],
  source: SelectableTableSource,
): FactItemSpec[] {
  const existingVals = new Set(existing.map((entry) => formatBindingText(entry.value)))
  const base = existing.filter((entry) => !isStarterPlaceholderFact(entry))
  const additions: FactItemSpec[] = []
  for (const col of source.columns) {
    const path = `${source.selectStateKey}.${col.key}`
    if (!existingVals.has(`{{${path}}}`)) {
      additions.push({
        label: col.label,
        value: { $state: path },
        format: col.format,
      })
    }
  }
  return [...base, ...additions]
}

/** Inline Facts item editor with Label, Value, Format, dynamic value picker, and 1-click table fill. */
export function renderFactsItemsEditor(options: {
  readonly items: readonly FactItemSpec[]
  readonly spec: StackSpec
  readonly onChange: (next: FactItemSpec[]) => void
}): RemixNode {
  const { items, spec, onChange } = options
  const selectableTables = collectSelectableTableSources(spec)

  return (
    <div mix={sectionBox}>
      <span mix={boxTitle}>{`Items (${items.length})`}</span>
      <div mix={listStack}>
        {items.map((item, index) => {
          const currentVal = formatBindingText(item.value)
          return (
            <div key={index} mix={itemCard}>
              <div mix={itemCardHeader}>
                <span mix={itemIdx}>{`Item ${index + 1}`}</span>
                {renderRowOrderActions({
                  index,
                  total: items.length,
                  itemNoun: 'fact',
                  disableRemove: items.length <= 1,
                  onMoveUp: () => onChange(moveItem(items, index, -1)),
                  onMoveDown: () => onChange(moveItem(items, index, 1)),
                  onRemove: () => onChange(items.filter((_, i) => i !== index)),
                })}
              </div>
              <label mix={miniField}>
                <span mix={miniLabel}>Label</span>
                <input
                  type="text"
                  aria-label={`Fact ${index + 1} label`}
                  value={item.label}
                  placeholder="Order number"
                  mix={[
                    input,
                    compactInput,
                    on('input', (event) => {
                      const label = event.currentTarget.value
                      onChange(items.map((entry, i) => (i === index ? { ...entry, label } : entry)))
                    }),
                  ]}
                />
              </label>
              <div mix={miniField}>
                <div mix={miniLabelRow}>
                  <span mix={miniLabel}>Value</span>
                  {renderInsertValuePicker({
                    id: `insp-fact-insert-${index}`,
                    spec,
                    onInsert: (token) => {
                      const nextText = currentVal ? `${currentVal} ${token}` : token
                      onChange(
                        items.map((entry, i) =>
                          i === index ? { ...entry, value: parseBindingText(nextText) } : entry,
                        ),
                      )
                    },
                  })}
                </div>
                <input
                  type="text"
                  aria-label={`Fact ${index + 1} value`}
                  value={currentVal}
                  placeholder="{{selectedOrder.F4201_DOCO}}"
                  mix={[
                    input,
                    compactInput,
                    on('input', (event) => {
                      const value = parseBindingText(event.currentTarget.value)
                      onChange(items.map((entry, i) => (i === index ? { ...entry, value } : entry)))
                    }),
                  ]}
                />
                {renderBindingPreviewChip({
                  spec,
                  expr: item.value,
                  rawText: currentVal,
                })}
              </div>
              <SelectField
                id={`insp-fact-fmt-${index}`}
                label="Display format"
                value={item.format ?? 'text'}
                options={FORMAT_OPTIONS}
                onChange={(value) => {
                  if (isColumnFormat(value)) {
                    const format = value === 'text' ? undefined : value
                    onChange(items.map((entry, i) => (i === index ? { ...entry, format } : entry)))
                  }
                }}
              />
            </div>
          )
        })}
        {selectableTables.length > 0 ? (
          <SelectField
            id="insp-facts-fill-table"
            label="Quick-fill from table columns"
            value=""
            options={[
              { value: '', label: '+ Fill missing fields from a table…' },
              ...selectableTables.map((src) => ({
                value: src.id,
                label: `${src.title} (${src.columns.length} ${src.columns.length === 1 ? 'column' : 'columns'})`,
              })),
            ]}
            onChange={(tableId) => {
              const source = selectableTables.find((src) => src.id === tableId)
              if (source) {
                onChange(mergeFactsFromTable(items, source))
              }
            }}
          />
        ) : null}
        <Button
          size="sm"
          variant="secondary"
          onPress={() => onChange([...items, { label: 'New fact', value: '' }])}
        >
          + Add fact
        </Button>
      </div>
    </div>
  )
}

interface MetricTableSource {
  readonly rowsPath: string
  readonly label: string
  readonly columns: TableColumnSpec[]
}

function collectMetricTableSources(spec: StackSpec): MetricTableSource[] {
  const byPath = new Map<string, MetricTableSource>()
  const visit = (blocks: readonly StackBlock[]) => {
    for (const block of blocks) {
      if (block.kind === 'table' && block.rowsPath.trim() !== '') {
        const existing = byPath.get(block.rowsPath)
        if (existing) {
          const seen = new Set(existing.columns.map((c) => c.key))
          for (const col of block.columns) {
            if (!seen.has(col.key)) {
              existing.columns.push(col)
              seen.add(col.key)
            }
          }
        } else {
          byPath.set(block.rowsPath, {
            rowsPath: block.rowsPath,
            label: block.title.trim() ? `${block.title} (${block.rowsPath})` : block.rowsPath,
            columns: [...block.columns],
          })
        }
      } else if (block.kind === 'section') {
        visit(block.blocks)
      } else if (block.kind === 'split') {
        visit(block.left)
        visit(block.right)
      }
    }
  }
  for (const card of spec.cards) {
    visit(card.blocks)
  }
  for (const key of collectSavedResultKeys(spec)) {
    if (!byPath.has(key)) {
      byPath.set(key, { rowsPath: key, label: key, columns: [] })
    }
  }
  return [...byPath.values()]
}

function renderMetricSourceControl(options: {
  readonly id: string
  readonly value: string
  readonly defaultRowsPath: string
  readonly sources: readonly MetricTableSource[]
  readonly onChange: (rowsPath: string) => void
}): RemixNode {
  if (options.sources.length === 0) {
    return (
      <TextField
        id={options.id}
        label="Table data source"
        value={options.value}
        placeholder={options.defaultRowsPath}
        onChange={(val) => options.onChange(val.trim())}
      />
    )
  }
  const sourceOptions = options.sources.map((src) => ({ value: src.rowsPath, label: src.label }))
  if (options.value !== '' && !options.sources.some((src) => src.rowsPath === options.value)) {
    sourceOptions.push({ value: options.value, label: options.value })
  }
  return (
    <SelectField
      id={options.id}
      label="Table data source"
      value={options.value}
      options={sourceOptions}
      onChange={options.onChange}
    />
  )
}

function renderMetricColumnControl(options: {
  readonly id: string
  readonly value: string
  readonly columns: readonly TableColumnSpec[]
  readonly onChange: (fieldKey: string | undefined) => void
}): RemixNode {
  if (options.columns.length === 0) {
    return (
      <TextField
        id={options.id}
        label="Column name"
        value={options.value}
        placeholder="F4201_OTOT"
        onChange={(val) => options.onChange(val.trim() || undefined)}
      />
    )
  }
  const colOptions = [
    { value: '', label: 'Choose column…' },
    ...options.columns.map((col) => ({
      value: col.key,
      label: col.label === col.key ? col.key : `${col.label} (${col.key})`,
    })),
  ]
  if (options.value !== '' && !options.columns.some((col) => col.key === options.value)) {
    colOptions.push({ value: options.value, label: options.value })
  }
  return (
    <SelectField
      id={options.id}
      label="Column"
      value={options.value}
      options={colOptions}
      onChange={(val) => options.onChange(val.trim() || undefined)}
    />
  )
}

function parseOptionalThreshold(raw: string): number | undefined {
  const clean = raw.trim()
  if (clean === '') {
    return undefined
  }
  const n = Number(clean)
  return Number.isFinite(n) ? n : undefined
}

function renderMetricWatchlistControls(
  item: MetricItemSpec,
  index: number,
  updateItem: (patch: Partial<MetricItemSpec>) => void,
): RemixNode {
  return (
    <div mix={listStack}>
      <div mix={twoMiniCols}>
        <TextField
          id={`insp-metric-warn-${index}`}
          label="Watchlist warn ≥"
          type="number"
          value={item.warningThreshold !== undefined ? String(item.warningThreshold) : ''}
          placeholder="e.g. 5"
          onChange={(val) => updateItem({ warningThreshold: parseOptionalThreshold(val) })}
        />
        <TextField
          id={`insp-metric-crit-${index}`}
          label="Watchlist critical ≥"
          type="number"
          value={item.criticalThreshold !== undefined ? String(item.criticalThreshold) : ''}
          placeholder="e.g. 15"
          onChange={(val) => updateItem({ criticalThreshold: parseOptionalThreshold(val) })}
        />
      </div>
      <div mix={twoMiniCols}>
        <TextField
          id={`insp-metric-wl-${index}`}
          label="Live E1 Watchlist ID (optional)"
          value={item.watchlistId ?? ''}
          placeholder="WL_HELD_ORDERS"
          onChange={(val) => updateItem({ watchlistId: val.trim() || undefined })}
        />
        <TextField
          id={`insp-metric-wgt-${index}`}
          label="Live E1 Widget ID (optional)"
          value={item.widgetId ?? ''}
          placeholder="WGT_OPEN_SO"
          onChange={(val) => updateItem({ widgetId: val.trim() || undefined })}
        />
      </div>
    </div>
  )
}

/** Inline Summary Metrics (KPI) editor for count, sum, average, min, and max cards. */
export function renderMetricsItemsEditor(options: {
  readonly items: readonly MetricItemSpec[]
  readonly spec: StackSpec
  readonly onChange: (next: MetricItemSpec[]) => void
}): RemixNode {
  const { items, spec, onChange } = options
  const sources = collectMetricTableSources(spec)
  const defaultRowsPath = sources[0]?.rowsPath ?? 'orders'

  return (
    <div mix={sectionBox}>
      <span mix={boxTitle}>{`Metrics (${items.length})`}</span>
      <div mix={listStack}>
        {items.map((item, index) => {
          const updateItem = (patch: Partial<MetricItemSpec>) =>
            onChange(items.map((entry, i) => (i === index ? { ...entry, ...patch } : entry)))
          const matchingCols = sources.find((src) => src.rowsPath === item.rowsPath)?.columns ?? []
          return (
            <div key={item.id} mix={itemCard}>
              <div mix={itemCardHeader}>
                <span mix={itemIdx}>{`Metric ${index + 1}`}</span>
                {renderRowOrderActions({
                  index,
                  total: items.length,
                  itemNoun: 'metric',
                  disableRemove: items.length <= 1,
                  onMoveUp: () => onChange(moveItem(items, index, -1)),
                  onMoveDown: () => onChange(moveItem(items, index, 1)),
                  onRemove: () => onChange(items.filter((_, i) => i !== index)),
                })}
              </div>
              <TextField
                id={`insp-metric-lbl-${index}`}
                label="Metric label"
                value={item.label}
                onChange={(label) => updateItem({ label })}
              />
              <SelectField
                id={`insp-metric-agg-${index}`}
                label="Calculation"
                value={item.aggregate}
                options={[
                  { value: 'count', label: 'Count rows' },
                  { value: 'sum', label: 'Sum column' },
                  { value: 'avg', label: 'Average column' },
                  { value: 'min', label: 'Minimum value' },
                  { value: 'max', label: 'Maximum value' },
                ]}
                onChange={(val) => {
                  if (isMetricAggregate(val)) {
                    updateItem({ aggregate: val })
                  }
                }}
              />
              {renderMetricSourceControl({
                id: `insp-metric-rows-${index}`,
                value: item.rowsPath,
                defaultRowsPath,
                sources,
                onChange: (rowsPath) => updateItem({ rowsPath }),
              })}
              {item.aggregate !== 'count'
                ? renderMetricColumnControl({
                    id: `insp-metric-field-${index}`,
                    value: item.fieldKey ?? '',
                    columns: matchingCols,
                    onChange: (fieldKey) => updateItem({ fieldKey }),
                  })
                : null}
              <SelectField
                id={`insp-metric-fmt-${index}`}
                label="Display format"
                value={item.format ?? 'number'}
                options={FORMAT_OPTIONS}
                onChange={(val) => {
                  if (isColumnFormat(val)) {
                    updateItem({ format: val })
                  }
                }}
              />
              {renderMetricWatchlistControls(item, index, updateItem)}
              {renderPredicateRuleEditor({
                idPrefix: `insp-metric-where-${index}`,
                label: 'Filter rows (optional Watchlist slice)',
                noneLabel: 'All rows in table',
                predicate: item.where,
                spec,
                itemColumns: matchingCols,
                onChange: (where) => updateItem({ where }),
              })}
            </div>
          )
        })}
        <Button
          size="sm"
          variant="secondary"
          onPress={() =>
            onChange([
              ...items,
              {
                id: `metric-${items.length + 1}`,
                label: 'New metric',
                rowsPath: defaultRowsPath,
                aggregate: 'count',
                format: 'number',
              },
            ])
          }
        >
          + Add metric
        </Button>
      </div>
    </div>
  )
}

function collectFormStateOptions(spec: StackSpec): readonly {
  readonly key: string
  readonly label: string
}[] {
  const seen = new Map<string, string>()
  const visit = (blocks: readonly StackBlock[]) => {
    for (const block of blocks) {
      if (block.kind === 'form') {
        for (const field of block.fields) {
          seen.set(field.stateKey, `Field: ${field.label} (${field.stateKey})`)
        }
      } else if (block.kind === 'section') {
        visit(block.blocks)
      } else if (block.kind === 'split') {
        visit(block.left)
        visit(block.right)
      }
    }
  }
  for (const card of spec.cards) {
    visit(card.blocks)
  }
  return [...seen.entries()].map(([key, label]) => ({ key, label }))
}

function readBulkInputRef(expr: BindingExpr): string {
  if (typeof expr === 'object' && expr !== null) {
    if ('$item' in expr) {
      return `item:${expr.$item}`
    }
    if ('$state' in expr) {
      return `state:${expr.$state}`
    }
  }
  return ''
}

function formatFallbackBulkRef(refVal: string): string {
  if (refVal.startsWith('item:')) {
    return `Row: ${refVal.slice(5)}`
  }
  if (refVal.startsWith('state:')) {
    return `Field: ${refVal.slice(6)}`
  }
  return refVal
}

function renderBulkInputsList(options: {
  readonly bulk: TableBulkActionSpec
  readonly columns: readonly TableColumnSpec[]
  readonly spec: StackSpec
  readonly onChange: (next: TableBulkActionSpec) => void
}): RemixNode {
  const { bulk, columns, spec, onChange } = options
  const entries = Object.entries(bulk.inputs)
  const formFields = collectFormStateOptions(spec)
  const baseOptions = [
    { value: '', label: 'Pick row column or form field…' },
    ...columns.map((col) => ({
      value: `item:${col.key}`,
      label: col.label === col.key ? `Row: ${col.key}` : `Row: ${col.label} (${col.key})`,
    })),
    ...formFields.map((f) => ({ value: `state:${f.key}`, label: f.label })),
  ]
  return (
    <div mix={listStack}>
      {entries.map(([inputName, expr], idx) => {
        const refVal = readBulkInputRef(expr)
        const selectOptions =
          refVal !== '' && !baseOptions.some((opt) => opt.value === refVal)
            ? [...baseOptions, { value: refVal, label: formatFallbackBulkRef(refVal) }]
            : baseOptions
        return (
          <div key={inputName} mix={itemCard}>
            <div mix={itemCardHeader}>
              <span mix={itemIdx}>{`Input ${idx + 1}`}</span>
              <Tooltip label="Remove input" align="end">
                <button
                  type="button"
                  aria-label={`Remove bulk input ${inputName}`}
                  mix={[
                    miniIconDanger,
                    on('click', () => {
                      const nextInputs = Object.fromEntries(
                        entries.filter(([k]) => k !== inputName),
                      )
                      onChange({ ...bulk, inputs: nextInputs })
                    }),
                  ]}
                >
                  <Icon name="trash" size={13} />
                </button>
              </Tooltip>
            </div>
            <TextField
              id={`insp-bulk-in-name-${idx}`}
              label="Orchestration input"
              value={inputName}
              onChange={(val) => {
                const clean = val.trim()
                if (clean !== '' && clean !== inputName) {
                  const rebuilt = Object.fromEntries(
                    entries.map(([k, v]) => [k === inputName ? clean : k, v]),
                  )
                  onChange({ ...bulk, inputs: rebuilt })
                }
              }}
            />
            <SelectField
              id={`insp-bulk-in-col-${idx}`}
              label="Value source"
              value={refVal}
              options={selectOptions}
              onChange={(selected) => {
                if (selected.startsWith('item:')) {
                  onChange({
                    ...bulk,
                    inputs: { ...bulk.inputs, [inputName]: { $item: selected.slice(5) } },
                  })
                } else if (selected.startsWith('state:')) {
                  onChange({
                    ...bulk,
                    inputs: { ...bulk.inputs, [inputName]: { $state: selected.slice(6) } },
                  })
                }
              }}
            />
          </div>
        )
      })}
      <Button
        size="sm"
        variant="ghost"
        onPress={() => {
          const firstCol = columns[0]?.key ?? 'ID'
          const nextName = `Input_${entries.length + 1}`
          onChange({ ...bulk, inputs: { ...bulk.inputs, [nextName]: { $item: firstCol } } })
        }}
      >
        + Map row column to input
      </Button>
    </div>
  )
}

const TONE_OPTIONS: readonly { readonly value: BadgeTone; readonly label: string }[] = [
  { value: 'warning', label: 'Warning (Amber)' },
  { value: 'danger', label: 'Danger (Red)' },
  { value: 'success', label: 'Success (Green)' },
  { value: 'info', label: 'Info (Blue)' },
  { value: 'neutral', label: 'Neutral (Gray)' },
]

function isBadgeTone(value: string): value is BadgeTone {
  return (
    value === 'warning' ||
    value === 'danger' ||
    value === 'success' ||
    value === 'info' ||
    value === 'neutral'
  )
}

/** Visual inline status-badge rule editor replacing raw `CODE=tone` text syntax. */
export function renderToneMapEditor(options: {
  readonly toneMap: Readonly<Record<string, BadgeTone>> | undefined
  readonly onChange: (next: Record<string, BadgeTone> | undefined) => void
}): RemixNode {
  const { toneMap, onChange } = options
  const entries = Object.entries(toneMap ?? {})

  const saveEntries = (next: readonly (readonly [string, BadgeTone])[]) => {
    const clean = next.filter(([k]) => k.trim() !== '')
    onChange(clean.length > 0 ? Object.fromEntries(clean) : undefined)
  }

  return (
    <div mix={sectionBox}>
      <span mix={boxTitle}>{`Status badge highlights (${entries.length})`}</span>
      {entries.length === 0 ? (
        <p mix={[muted, emptyHint]}>
          Highlight specific cell values (like C1 or M1) as colored status badges.
        </p>
      ) : (
        <div mix={listStack}>
          {entries.map(([code, tone], idx) => (
            <div key={idx} mix={itemCard}>
              <div mix={itemCardHeader}>
                <span mix={itemIdx}>{`Rule ${idx + 1}`}</span>
                <Tooltip label="Remove rule" align="end">
                  <button
                    type="button"
                    aria-label={`Remove highlight rule ${idx + 1}`}
                    mix={[
                      miniIconDanger,
                      on('click', () => saveEntries(entries.filter((_, i) => i !== idx))),
                    ]}
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </Tooltip>
              </div>
              <div mix={toneRuleCols}>
                <TextField
                  id={`insp-col-val-${idx}`}
                  label="Cell value"
                  value={code}
                  placeholder="C1"
                  onChange={(nextCode) =>
                    saveEntries(entries.map((entry, i) => (i === idx ? [nextCode, tone] : entry)))
                  }
                />
                <SelectField
                  id={`insp-col-tone-${idx}`}
                  label="Badge color"
                  value={tone}
                  options={TONE_OPTIONS}
                  onChange={(val) => {
                    if (isBadgeTone(val)) {
                      saveEntries(entries.map((entry, i) => (i === idx ? [code, val] : entry)))
                    }
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
      <Button
        size="sm"
        variant="secondary"
        onPress={() => {
          const nextCode = `CODE_${entries.length + 1}`
          saveEntries([...entries, [nextCode, 'warning']])
        }}
      >
        + Add highlight rule
      </Button>
    </div>
  )
}

function renderBulkRefreshSelect(options: {
  readonly bulk: TableBulkActionSpec
  readonly rowsPath: string
  readonly spec: StackSpec
  readonly onChange: (next: TableBulkActionSpec) => void
}): RemixNode {
  const { bulk, rowsPath, spec, onChange } = options
  const queryEntries = Object.entries(spec.orchestrations).filter(([, b]) => b.mode === 'query')
  if (queryEntries.length === 0) {
    return null
  }
  const firstStep = bulk.onSuccess?.find((step) => step.type === 'callOrchestration')
  const activeKey = firstStep?.type === 'callOrchestration' ? firstStep.binding : ''

  return (
    <SelectField
      id="insp-tbl-bulk-refresh"
      label="After all rows succeed"
      value={activeKey}
      options={[
        { value: '', label: 'Do nothing' },
        ...queryEntries.map(([key, b]) => ({
          value: key,
          label: `Refresh table: ${b.label}`,
        })),
      ]}
      onChange={(val) => {
        if (val === '') {
          onChange({ ...bulk, onSuccess: undefined })
          return
        }
        onChange({
          ...bulk,
          onSuccess: [
            {
              type: 'callOrchestration',
              binding: val,
              inputs: {},
              targetStateKey: rowsPath || `${val}Result`,
            },
          ],
        })
      }}
    />
  )
}

function defaultBulkInputs(columns: readonly TableColumnSpec[]): Record<string, BindingExpr> {
  const firstCol = columns[0]?.key
  return firstCol ? { Record_Key: { $item: firstCol } } : {}
}

function buildNextBulkAction(
  bindingKey: string,
  bulk: TableBulkActionSpec | undefined,
  columns: readonly TableColumnSpec[],
  spec: StackSpec,
): TableBulkActionSpec | undefined {
  if (bindingKey === '') {
    return undefined
  }
  const binding = spec.orchestrations[bindingKey]
  const label = bulk?.label ?? binding?.label ?? 'Run on selected'
  return {
    label,
    binding: bindingKey,
    confirm: binding?.mode === 'mutation' ? true : undefined,
    inputs: bulk?.inputs ?? defaultBulkInputs(columns),
    onSuccess: bulk?.onSuccess,
  }
}

/** Visual editor for Table multi-row selection & bulk orchestration actions. */
export function renderTableBulkActionEditor(options: {
  readonly bulk: TableBulkActionSpec | undefined
  readonly columns: readonly TableColumnSpec[]
  readonly rowsPath: string
  readonly spec: StackSpec
  readonly onChange: (next: TableBulkActionSpec | undefined) => void
}): RemixNode {
  const { bulk, columns, rowsPath, spec, onChange } = options
  const orchEntries = Object.entries(spec.orchestrations)
  const bindingKey = bulk?.binding ?? ''

  return (
    <div mix={sectionBox}>
      <SelectField
        id="insp-tbl-bulk-orch"
        label="Bulk action on checked rows"
        value={bindingKey}
        options={[
          { value: '', label: 'None (no row checkboxes)' },
          ...orchEntries.map(([key, b]) => ({ value: key, label: `${b.label} (${b.name})` })),
        ]}
        onChange={(value) => onChange(buildNextBulkAction(value, bulk, columns, spec))}
      />
      {bulk !== undefined ? (
        <>
          <TextField
            id="insp-tbl-bulk-label"
            label="Bulk button label"
            value={bulk.label}
            onChange={(label) => onChange({ ...bulk, label })}
          />
          {renderBulkInputsList({ bulk, columns, spec, onChange })}
          {renderBulkRefreshSelect({ bulk, rowsPath, spec, onChange })}
        </>
      ) : null}
    </div>
  )
}

const sectionBox = css({
  display: 'grid',
  gap: '8px',
  padding: '10px 12px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
const boxTitle = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
const dynamicGroup = css({ display: 'grid', gap: '8px', paddingTop: '4px' })
const listStack = css({ display: 'grid', gap: '8px' })
const emptyHint = css({ margin: 0, fontSize: typeScale.xs })
const itemCard = css({
  display: 'grid',
  gap: '6px',
  padding: '8px 10px',
  borderRadius: '5px',
  background: color.surface,
  border: `1px solid ${color.border}`,
})
const itemCardHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const itemIdx = css({ fontSize: typeScale.xxs, fontWeight: 600, color: color.textSecondary })
const rowActions = css({ display: 'inline-flex', alignItems: 'center', gap: '2px' })
const miniIconBtn = css({
  appearance: 'none',
  margin: 0,
  padding: 0,
  width: '24px',
  height: '24px',
  borderRadius: '5px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  '&:hover:not(:disabled)': { background: color.surfaceSubtle, color: color.text },
  '&:disabled': { opacity: 0.35, cursor: 'not-allowed' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const miniIconDanger = css({
  appearance: 'none',
  margin: 0,
  padding: 0,
  width: '24px',
  height: '24px',
  borderRadius: '5px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  '&:hover:not(:disabled)': { background: color.dangerTint, color: color.dangerText },
  '&:disabled': { opacity: 0.35, cursor: 'not-allowed' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const twoMiniCols = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  gap: '6px',
})
const toneRuleCols = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(64px, 0.65fr) minmax(0, 1.35fr)',
  gap: '6px',
})
const miniField = css({ display: 'grid', gap: '3px', minWidth: 0 })
const miniLabelRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
})
const miniLabel = css({ fontSize: typeScale.xxs, fontWeight: 600, color: color.textSecondary })
const compactInput = css({ height: '30px', fontSize: typeScale.xs, padding: '0 8px' })
