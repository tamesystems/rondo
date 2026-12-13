import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  classifyScannedBarcode,
  createUniqueId,
  validateScanRulePattern,
  type BadgeTone,
  type FormFieldSpec,
  type ScanClassificationRule,
  type StackBlock,
  type StackSpec,
  type TableMobileCardSpec,
} from '@tamesystems/rondo-stacks'
import {
  Button,
  color,
  font,
  Icon,
  muted,
  requestRender,
  SelectField,
  StatusBadge,
  SwitchField,
  TextField,
  type IconName,
  typeScale,
} from '@tamesystems/rondo-ui'

import { collectKnownStateKeys } from './ActionStepEditor.tsx'

const SCAN_TONE_OPTIONS: readonly { readonly value: BadgeTone; readonly label: string }[] = [
  { value: 'info', label: 'Info (Blue)' },
  { value: 'success', label: 'Success (Green)' },
  { value: 'warning', label: 'Warning (Amber)' },
  { value: 'danger', label: 'Danger (Red)' },
  { value: 'neutral', label: 'Neutral (Gray)' },
]

const TONE_ICON: Record<BadgeTone, IconName> = {
  info: 'info',
  success: 'check',
  warning: 'alert',
  danger: 'alert',
  neutral: 'info',
}

function isBadgeTone(value: string): value is BadgeTone {
  return (
    value === 'info' ||
    value === 'success' ||
    value === 'warning' ||
    value === 'danger' ||
    value === 'neutral'
  )
}

function parsePositiveNumber(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return undefined
  }
  const num = Number(trimmed)
  return Number.isFinite(num) && num > 0 ? num : undefined
}

/** Visual inspector controls for `quantity` fields (static unit, dynamic unitKey, and step increment). */
export function renderQuantityFieldConfig(
  field: FormFieldSpec,
  spec: StackSpec,
  update: (patch: Partial<Omit<FormFieldSpec, 'id'>>) => void,
): RemixNode {
  const stateKeys = collectKnownStateKeys(spec).filter(
    (entry) => !Array.isArray(spec.initialState[entry.key]),
  )
  return (
    <div mix={boxStyle}>
      <span mix={boxTitle}>Quantity Stepper &amp; Unit</span>
      <div mix={twoUp}>
        <TextField
          id={`insp-qty-unit-${field.id}`}
          label="Unit of measure"
          value={field.unit ?? ''}
          placeholder="EA, LB, CS"
          onChange={(v) => update({ unit: v.trim() || undefined })}
        />
        <TextField
          id={`insp-qty-step-${field.id}`}
          type="number"
          label="Stepper increment"
          value={field.step === undefined ? '' : String(field.step)}
          placeholder="1"
          onChange={(v) => update({ step: parsePositiveNumber(v) })}
        />
      </div>
      <SelectField
        id={`insp-qty-unitkey-${field.id}`}
        label="Dynamic unit field (optional)"
        value={field.unitKey ?? ''}
        options={[
          { value: '', label: 'Use static unit above' },
          ...stateKeys.map((entry) => ({ value: entry.key, label: entry.key })),
        ]}
        hint="Overrides static unit with a saved state value (e.g. itemUom)."
        onChange={(v) => update({ unitKey: v.trim() || undefined })}
      />
    </div>
  )
}

interface ScanRuleRowProps {
  readonly fieldId: string
  readonly rule: ScanClassificationRule
  readonly index: number
  readonly total: number
  readonly stateKeys: readonly string[]
  readonly onUpdate: (patch: Partial<ScanClassificationRule>) => void
  readonly onMove: (direction: -1 | 1) => void
  readonly onRemove: () => void
}

function buildTargetFieldOptions(
  stateKeys: readonly string[],
  currentTarget: string | undefined,
): readonly { readonly value: string; readonly label: string }[] {
  const custom =
    currentTarget !== undefined && currentTarget !== '' && !stateKeys.includes(currentTarget)
      ? [{ value: currentTarget, label: `${currentTarget} (custom)` }]
      : []
  return [
    { value: '', label: 'Keep in scan field' },
    ...stateKeys.map((key) => ({ value: key, label: key })),
    ...custom,
  ]
}

function validateOptionalPattern(pattern: string | undefined): string | undefined {
  const clean = pattern?.trim() ?? ''
  return clean !== '' ? validateScanRulePattern(clean) : undefined
}

function renderScanRuleCard({
  fieldId,
  rule,
  index,
  total,
  stateKeys,
  onUpdate,
  onMove,
  onRemove,
}: ScanRuleRowProps): RemixNode {
  const patternError = validateOptionalPattern(rule.pattern)
  const targetOptions = buildTargetFieldOptions(stateKeys, rule.targetStateKey)
  const hasPrefix = (rule.prefix?.trim() ?? '') !== ''
  return (
    <div key={rule.id} mix={ruleCard}>
      <div mix={ruleHeader}>
        <strong mix={ruleHeading}>{`Rule ${index + 1}: ${rule.label || 'Untitled'}`}</strong>
        <div mix={ruleHeaderBtns}>
          <Button
            size="sm"
            variant="ghost"
            disabled={index === 0}
            ariaLabel={`Move scan rule ${index + 1} up`}
            onPress={() => onMove(-1)}
          >
            <Icon name="arrowUp" size={12} />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={index >= total - 1}
            ariaLabel={`Move scan rule ${index + 1} down`}
            onPress={() => onMove(1)}
          >
            <Icon name="arrowDown" size={12} />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            ariaLabel={`Remove scan rule ${index + 1}`}
            onPress={onRemove}
          >
            <Icon name="trash" size={12} />
          </Button>
        </div>
      </div>
      <div mix={twoUp}>
        <TextField
          id={`insp-scan-lbl-${fieldId}-${rule.id}`}
          label="Badge label"
          value={rule.label}
          placeholder="Location"
          onChange={(label) => onUpdate({ label })}
        />
        <SelectField
          id={`insp-scan-tone-${fieldId}-${rule.id}`}
          label="Badge tone"
          value={rule.tone ?? 'info'}
          options={SCAN_TONE_OPTIONS}
          onChange={(val) => {
            if (isBadgeTone(val)) {
              onUpdate({ tone: val })
            }
          }}
        />
      </div>
      <div mix={twoUp}>
        <TextField
          id={`insp-scan-pfx-${fieldId}-${rule.id}`}
          label="Prefix match"
          value={rule.prefix ?? ''}
          placeholder="LOC-"
          onChange={(v) => onUpdate({ prefix: v || undefined })}
        />
        <TextField
          id={`insp-scan-pat-${fieldId}-${rule.id}`}
          label="Regex pattern"
          value={rule.pattern ?? ''}
          placeholder="^[A-Z0-9-]+$"
          error={patternError}
          onChange={(v) => onUpdate({ pattern: v.trim() || undefined })}
        />
      </div>
      {hasPrefix ? (
        <SwitchField
          id={`insp-scan-strip-${fieldId}-${rule.id}`}
          label="Strip prefix before saving"
          checked={rule.stripPrefix === true}
          onChange={(stripPrefix) => onUpdate({ stripPrefix: stripPrefix || undefined })}
        />
      ) : null}
      <SelectField
        id={`insp-scan-target-${fieldId}-${rule.id}`}
        label="Route matched value to field"
        value={rule.targetStateKey ?? ''}
        options={targetOptions}
        onChange={(v) => onUpdate({ targetStateKey: v.trim() || undefined })}
      />
    </div>
  )
}

export interface ScanFieldConfigPanelProps {
  readonly field: FormFieldSpec
  readonly spec: StackSpec
  readonly onUpdate: (patch: Partial<Omit<FormFieldSpec, 'id'>>) => void
}

/** Visual inspector for `scan` fields: wedge options, Tier-1 `scanRules` editor, and live test barcode box. */
export function ScanFieldConfigPanel(handle: Handle<ScanFieldConfigPanelProps>) {
  let sampleBarcode = ''
  const onRender = () => requestRender(handle)

  return () => {
    const { field, spec, onUpdate } = handle.props
    const rules = field.scanRules ?? []
    const stateKeys = collectKnownStateKeys(spec)
      .filter((entry) => !Array.isArray(spec.initialState[entry.key]))
      .map((entry) => entry.key)

    const setRules = (next: readonly ScanClassificationRule[]) =>
      onUpdate({ scanRules: next.length > 0 ? next : undefined })

    const addRule = () => {
      const existing = new Set(rules.map((r) => r.id))
      const id = createUniqueId('rule', 'scan', existing)
      setRules([
        ...rules,
        { id, label: 'Location', tone: 'info', prefix: 'LOC-', stripPrefix: true },
      ])
    }

    const updateRule = (idx: number, patch: Partial<ScanClassificationRule>) => {
      setRules(rules.map((r, i) => (i === idx ? { ...r, ...patch } : r)))
    }

    const moveRule = (idx: number, dir: -1 | 1) => {
      const target = idx + dir
      if (target < 0 || target >= rules.length) {
        return
      }
      const next = [...rules]
      const [item] = next.splice(idx, 1)
      if (item !== undefined) {
        next.splice(target, 0, item)
        setRules(next)
      }
    }

    const preview =
      sampleBarcode.trim() !== '' ? classifyScannedBarcode(sampleBarcode, rules) : undefined
    const previewTone: BadgeTone = preview?.tone ?? 'neutral'

    return (
      <div mix={boxStyle}>
        <span mix={boxTitle}>Barcode &amp; Wedge Scanner</span>
        <SwitchField
          id={`insp-scan-clear-${field.id}`}
          label="Clear input after each scan"
          hint="Keeps the field ready for the next scan in rapid warehouse loops."
          checked={field.clearOnScan === true}
          onChange={(clearOnScan) => onUpdate({ clearOnScan: clearOnScan || undefined })}
        />
        <TextField
          id={`insp-scan-accum-${field.id}`}
          label="Two-part scan delimiter (optional)"
          value={field.accumulateSuffix ?? ''}
          placeholder="e.g. ."
          hint="If a scan ends with this character, wait for the next scan to append."
          onChange={(v) => onUpdate({ accumulateSuffix: v || undefined })}
        />
        <div mix={rulesHeader}>
          <span mix={subLabel}>{`Classification & Routing Rules (${rules.length})`}</span>
          <Button size="sm" variant="secondary" onPress={addRule}>
            <Icon name="plus" size={12} />
            Add rule
          </Button>
        </div>
        {rules.length === 0 ? (
          <p mix={[muted, metaCopy]}>No prefix or regex rules yet. All scans stay in this field.</p>
        ) : (
          <div mix={rulesStack}>
            {rules.map((rule, idx) =>
              renderScanRuleCard({
                fieldId: field.id,
                rule,
                index: idx,
                total: rules.length,
                stateKeys,
                onUpdate: (patch) => updateRule(idx, patch),
                onMove: (dir) => moveRule(idx, dir),
                onRemove: () => setRules(rules.filter((_, i) => i !== idx)),
              }),
            )}
          </div>
        )}
        <div mix={testerBox}>
          <TextField
            id={`insp-scan-tester-${field.id}`}
            label="Test barcode against rules"
            value={sampleBarcode}
            placeholder="Try LOC-A01 or LOT-2601"
            onChange={(val) => {
              sampleBarcode = val
              onRender()
            }}
          />
          {preview !== undefined ? (
            <div mix={testerResult}>
              <StatusBadge
                tone={previewTone}
                icon={TONE_ICON[previewTone]}
                label={preview.label ?? 'No rule matched'}
              />
              <span mix={[muted, metaCopy]}>
                {`${preview.targetStateKey ?? field.stateKey} = "${preview.value}"`}
              </span>
            </div>
          ) : null}
        </div>
      </div>
    )
  }
}

function compactOptionalString(value: string | undefined): string | undefined {
  return value !== undefined && value !== '' ? value : undefined
}

function mergeMobileCardTemplate(
  current: TableMobileCardSpec | undefined,
  patch: Partial<TableMobileCardSpec>,
  fallbackTitleKey: string,
): TableMobileCardSpec | undefined {
  const merged = {
    titleKey: current?.titleKey ?? fallbackTitleKey,
    ...current,
    ...patch,
  }
  const cleanTitle = merged.titleKey.trim()
  const subtitleKey = compactOptionalString(merged.subtitleKey)
  const badgeKey = compactOptionalString(merged.badgeKey)
  const metricKey = compactOptionalString(merged.metricKey)
  const detailKeys =
    merged.detailKeys !== undefined && merged.detailKeys.length > 0 ? merged.detailKeys : undefined
  const extras = [subtitleKey, badgeKey, metricKey, detailKeys].some((v) => v !== undefined)
  if (cleanTitle === '' && !extras) {
    return undefined
  }
  const result: {
    titleKey: string
    subtitleKey?: string
    badgeKey?: string
    metricKey?: string
    detailKeys?: readonly string[]
  } = { titleKey: cleanTitle !== '' ? cleanTitle : fallbackTitleKey }
  if (subtitleKey !== undefined) {
    result.subtitleKey = subtitleKey
  }
  if (badgeKey !== undefined) {
    result.badgeKey = badgeKey
  }
  if (metricKey !== undefined) {
    result.metricKey = metricKey
  }
  if (detailKeys !== undefined) {
    result.detailKeys = detailKeys
  }
  return result
}

function buildMobileColumnOptions(
  columns: readonly Extract<StackBlock, { kind: 'table' }>['columns'][number][],
): readonly { readonly value: string; readonly label: string }[] {
  return [
    { value: '', label: 'Auto-detect from columns' },
    ...columns.map((col) => ({
      value: col.key,
      label: col.label === col.key ? col.key : `${col.label} (${col.key})`,
    })),
  ]
}

function renderMobileTemplatePickers(
  blockId: string,
  tpl: TableMobileCardSpec | undefined,
  colOptions: readonly { readonly value: string; readonly label: string }[],
  patchTemplate: (patch: Partial<TableMobileCardSpec>) => void,
): RemixNode {
  return (
    <>
      <div mix={twoUp}>
        <SelectField
          id={`insp-mob-title-${blockId}`}
          label="Card title"
          value={tpl?.titleKey ?? ''}
          options={colOptions}
          onChange={(v) => patchTemplate({ titleKey: v })}
        />
        <SelectField
          id={`insp-mob-sub-${blockId}`}
          label="Subtitle"
          value={tpl?.subtitleKey ?? ''}
          options={colOptions}
          onChange={(v) => patchTemplate({ subtitleKey: v || undefined })}
        />
      </div>
      <div mix={twoUp}>
        <SelectField
          id={`insp-mob-metric-${blockId}`}
          label="Right-hand metric"
          value={tpl?.metricKey ?? ''}
          options={colOptions}
          onChange={(v) => patchTemplate({ metricKey: v || undefined })}
        />
        <SelectField
          id={`insp-mob-badge-${blockId}`}
          label="Status badge"
          value={tpl?.badgeKey ?? ''}
          options={colOptions}
          onChange={(v) => patchTemplate({ badgeKey: v || undefined })}
        />
      </div>
    </>
  )
}

function renderMobileDetailChips(
  columns: readonly Extract<StackBlock, { kind: 'table' }>['columns'][number][],
  activeDetails: ReadonlySet<string>,
  onToggle: (key: string) => void,
): RemixNode {
  if (columns.length === 0) {
    return null
  }
  return (
    <div mix={detailWrap}>
      <span mix={subLabel}>Extra card detail fields (optional)</span>
      <div mix={chipRow}>
        {columns.map((col) => {
          const active = activeDetails.has(col.key)
          return (
            <button
              key={col.key}
              type="button"
              aria-pressed={active}
              mix={[
                chipBtn,
                active ? chipBtnActive : undefined,
                on('click', () => onToggle(col.key)),
              ]}
            >
              {active ? `✓ ${col.label}` : `+ ${col.label}`}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** Visual inspector for Table `mobileCardTemplate` (thumb-friendly handheld stacked cards). */
export function renderMobileCardTemplateEditor(
  block: Extract<StackBlock, { kind: 'table' }>,
  update: (patch: Partial<Extract<StackBlock, { kind: 'table' }>>) => void,
): RemixNode {
  const tpl = block.mobileCardTemplate
  const fallbackTitle = block.columns[0]?.key ?? ''
  const colOptions = buildMobileColumnOptions(block.columns)
  const patchTemplate = (patch: Partial<TableMobileCardSpec>) =>
    update({ mobileCardTemplate: mergeMobileCardTemplate(tpl, patch, fallbackTitle) })
  const activeDetails = new Set(tpl?.detailKeys ?? [])
  const toggleDetail = (colKey: string) => {
    const next = activeDetails.has(colKey)
      ? [...activeDetails].filter((k) => k !== colKey)
      : [...activeDetails, colKey]
    patchTemplate({ detailKeys: next.length > 0 ? next : undefined })
  }

  return (
    <div mix={boxStyle}>
      <div mix={rulesHeader}>
        <span mix={boxTitle}>Android Handheld Card Layout</span>
        {tpl !== undefined ? (
          <Button
            size="sm"
            variant="ghost"
            onPress={() => update({ mobileCardTemplate: undefined })}
          >
            Reset auto
          </Button>
        ) : null}
      </div>
      <p mix={[muted, metaCopy]}>
        Maps table columns onto stacked thumb-friendly cards on Zebra/Honeywell screens.
      </p>
      {renderMobileTemplatePickers(block.id, tpl, colOptions, patchTemplate)}
      {renderMobileDetailChips(block.columns, activeDetails, toggleDetail)}
    </div>
  )
}

const boxStyle = css({
  display: 'grid',
  gap: '10px',
  padding: '10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const boxTitle = css({
  fontSize: typeScale.xs,
  fontWeight: 700,
  color: color.text,
})
const subLabel = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.textSecondary,
})
const metaCopy = css({
  margin: 0,
  fontSize: typeScale.xs,
  lineHeight: 1.4,
})
const twoUp = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  gap: '8px',
})
const rulesHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const rulesStack = css({
  display: 'grid',
  gap: '8px',
})
const ruleCard = css({
  display: 'grid',
  gap: '8px',
  padding: '8px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const ruleHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
})
const ruleHeading = css({
  fontSize: typeScale.xs,
  color: color.text,
})
const ruleHeaderBtns = css({
  display: 'flex',
  alignItems: 'center',
  gap: '2px',
})
const testerBox = css({
  display: 'grid',
  gap: '6px',
  paddingTop: '6px',
  borderTop: `1px solid ${color.border}`,
})
const testerResult = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
  fontFamily: font.mono,
})
const detailWrap = css({
  display: 'grid',
  gap: '6px',
})
const chipRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '6px',
})
const chipBtn = css({
  padding: '3px 8px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.text,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
})
const chipBtnActive = css({
  borderColor: color.brand,
  background: color.brandTint,
  color: color.brand,
})
