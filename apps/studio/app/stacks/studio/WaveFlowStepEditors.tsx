import { css, type RemixNode } from 'remix/component'

import { assertNever } from '@tamesystems/rondo-host'
import type { StackAction, TableColumnSpec } from '@tamesystems/rondo-stacks/core'
import { color, muted, SelectField, StatusBadge, TextField, typeScale } from '@tamesystems/rondo-ui'

import { formatInputBinding, parseInputBinding } from './ActionStepEditor.tsx'
import { renderPredicateRuleEditor } from './InspectorControls.tsx'
import type { InspectorEnv } from './InspectorParts.tsx'
import { TemplateField } from './TemplateField.tsx'

// Visual action step editors for Waves 1-2 declarative flow actions:
// `collection`, `scanMatch`, `if`, `assert`, `confirm`, `feedback`, `focusField`, `freshnessCheck`.

export type WaveFlowAction = Extract<
  StackAction,
  {
    type:
      | 'collection'
      | 'scanMatch'
      | 'if'
      | 'assert'
      | 'confirm'
      | 'feedback'
      | 'focusField'
      | 'freshnessCheck'
  }
>

function parseCsvList(raw: string): readonly string[] {
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
}

function parseOptionalPositiveInt(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return undefined
  }
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : undefined
}

function renderCollectionEditor(
  idPrefix: string,
  step: Extract<StackAction, { type: 'collection' }>,
  onReplace: (next: StackAction) => void,
): RemixNode {
  return (
    <div mix={stepBody}>
      <div mix={twoUp}>
        <SelectField
          id={`insp-step-${idPrefix}-coll-op`}
          label="Collection operation"
          value={step.op}
          options={[
            { value: 'append', label: 'Append row' },
            { value: 'upsert', label: 'Upsert / merge row' },
            { value: 'patch', label: 'Patch matching rows' },
            { value: 'remove', label: 'Remove matching rows' },
            { value: 'clear', label: 'Clear all rows' },
          ]}
          onChange={(op) =>
            onReplace({
              ...step,
              op: op as Extract<StackAction, { type: 'collection' }>['op'],
            })
          }
        />
        <TextField
          id={`insp-step-${idPrefix}-coll-target`}
          label="Target list state key"
          value={step.target}
          placeholder="stagedLines"
          onChange={(target) => onReplace({ ...step, target: target.trim() })}
        />
      </div>
      {step.op !== 'clear' ? (
        <div mix={twoUp}>
          <TextField
            id={`insp-step-${idPrefix}-coll-id`}
            label="Identity keys (comma-separated)"
            value={(step.identity ?? []).join(', ')}
            placeholder="line, location, lot"
            onChange={(raw) => {
              const identity = parseCsvList(raw)
              onReplace({ ...step, identity: identity.length > 0 ? identity : undefined })
            }}
          />
          <SelectField
            id={`insp-step-${idPrefix}-coll-dup`}
            label="Duplicate policy"
            value={step.onDuplicate ?? 'merge'}
            options={[
              { value: 'merge', label: 'Merge into existing row' },
              { value: 'reject', label: 'Reject duplicate' },
            ]}
            onChange={(v) =>
              onReplace({ ...step, onDuplicate: v === 'reject' ? 'reject' : 'merge' })
            }
          />
        </div>
      ) : null}
      {step.op === 'append' || step.op === 'upsert' ? (
        <div mix={twoUp}>
          <TextField
            id={`insp-step-${idPrefix}-coll-sum`}
            label="Numeric sum fields on merge"
            value={(step.mergeSumKeys ?? []).join(', ')}
            placeholder="quantity"
            onChange={(raw) => {
              const keys = parseCsvList(raw)
              onReplace({ ...step, mergeSumKeys: keys.length > 0 ? keys : undefined })
            }}
          />
          <TextField
            id={`insp-step-${idPrefix}-coll-max`}
            label="Max rows cap (optional)"
            value={step.max !== undefined ? String(step.max) : ''}
            placeholder="16"
            onChange={(raw) => onReplace({ ...step, max: parseOptionalPositiveInt(raw) })}
          />
        </div>
      ) : null}
    </div>
  )
}

function renderScanMatchEditor(
  idPrefix: string,
  step: Extract<StackAction, { type: 'scanMatch' }>,
  onReplace: (next: StackAction) => void,
): RemixNode {
  return (
    <div mix={stepBody}>
      <div mix={twoUp}>
        <TextField
          id={`insp-step-${idPrefix}-sm-rows`}
          label="Source rows state key"
          value={step.rowsPath}
          placeholder="openLines"
          onChange={(rowsPath) => onReplace({ ...step, rowsPath: rowsPath.trim() })}
        />
        <SelectField
          id={`insp-step-${idPrefix}-sm-pick`}
          label="Match pick rule"
          value={step.pick ?? 'first'}
          options={[
            { value: 'first', label: 'First matching row' },
            { value: 'unique', label: 'Require unique match' },
          ]}
          onChange={(pick) => onReplace({ ...step, pick: pick === 'unique' ? 'unique' : 'first' })}
        />
      </div>
      <TextField
        id={`insp-step-${idPrefix}-sm-keys`}
        label="Match columns (comma-separated)"
        value={step.keys.join(', ')}
        placeholder="item, upc, line"
        onChange={(raw) => {
          const keys = parseCsvList(raw)
          if (keys.length > 0) {
            onReplace({ ...step, keys })
          }
        }}
      />
      <div mix={twoUp}>
        <TextField
          id={`insp-step-${idPrefix}-sm-target`}
          label="Save matched row as (optional)"
          value={step.targetStateKey ?? ''}
          placeholder="matchedLine"
          onChange={(v) => onReplace({ ...step, targetStateKey: v.trim() || undefined })}
        />
        <TextField
          id={`insp-step-${idPrefix}-sm-qty`}
          label="Save matched qty as (optional)"
          value={step.quantityStateKey ?? ''}
          placeholder="matchedQty"
          onChange={(v) => onReplace({ ...step, quantityStateKey: v.trim() || undefined })}
        />
      </div>
      <div mix={twoUp}>
        <TextField
          id={`insp-step-${idPrefix}-sm-pack`}
          label="Pack conversion table (optional)"
          value={step.packTablePath ?? ''}
          placeholder="conversions"
          onChange={(v) => onReplace({ ...step, packTablePath: v.trim() || undefined })}
        />
        <TextField
          id={`insp-step-${idPrefix}-sm-pack-qty`}
          label="Pack multiplier field"
          value={step.packQtyKey ?? ''}
          placeholder="multiplier"
          onChange={(v) => onReplace({ ...step, packQtyKey: v.trim() || undefined })}
        />
      </div>
    </div>
  )
}

function renderAssertEditor(
  idPrefix: string,
  step: Extract<StackAction, { type: 'assert' }>,
  env: InspectorEnv,
  itemColumns: readonly TableColumnSpec[] | undefined,
  onReplace: (next: StackAction) => void,
): RemixNode {
  return (
    <div mix={stepBody}>
      <SelectField
        id={`insp-step-${idPrefix}-assert-sev`}
        label="Violation severity"
        value={step.severity ?? 'block'}
        options={[
          { value: 'block', label: 'Block — stop execution' },
          { value: 'warn', label: 'Warn — ask operator to confirm' },
        ]}
        onChange={(v) => onReplace({ ...step, severity: v === 'warn' ? 'warn' : 'block' })}
      />
      {renderPredicateRuleEditor({
        idPrefix: `${idPrefix}-assert-when`,
        label: 'Must satisfy condition',
        noneLabel: 'Always passes',
        predicate: step.when,
        spec: env.spec,
        itemColumns,
        onChange: (when) => {
          if (when !== undefined) {
            onReplace({ ...step, when })
          }
        },
      })}
      <TemplateField
        id={`insp-step-${idPrefix}-assert-msg`}
        label="Error / warning message"
        spec={env.spec}
        itemColumns={itemColumns}
        previewState={env.previewState}
        value={formatInputBinding(step.message)}
        placeholder="Quantity must be greater than zero."
        onChange={(raw) => onReplace({ ...step, message: parseInputBinding(raw) })}
      />
    </div>
  )
}

function renderConfirmEditor(
  idPrefix: string,
  step: Extract<StackAction, { type: 'confirm' }>,
  env: InspectorEnv,
  itemColumns: readonly TableColumnSpec[] | undefined,
  onReplace: (next: StackAction) => void,
): RemixNode {
  return (
    <div mix={stepBody}>
      <TemplateField
        id={`insp-step-${idPrefix}-conf-title`}
        label="Confirmation title"
        spec={env.spec}
        itemColumns={itemColumns}
        previewState={env.previewState}
        value={formatInputBinding(step.title)}
        placeholder="Confirm posting?"
        onChange={(raw) => onReplace({ ...step, title: parseInputBinding(raw) })}
      />
      <TemplateField
        id={`insp-step-${idPrefix}-conf-msg`}
        label="Confirmation message"
        spec={env.spec}
        itemColumns={itemColumns}
        previewState={env.previewState}
        value={formatInputBinding(step.message)}
        placeholder="Post staged rows to JD Edwards?"
        onChange={(raw) => onReplace({ ...step, message: parseInputBinding(raw) })}
      />
      <TextField
        id={`insp-step-${idPrefix}-conf-btn`}
        label="Confirm button label (optional)"
        value={step.actionLabel ?? ''}
        placeholder="Confirm"
        onChange={(v) => onReplace({ ...step, actionLabel: v.trim() || undefined })}
      />
    </div>
  )
}

function renderFeedbackEditor(
  idPrefix: string,
  step: Extract<StackAction, { type: 'feedback' }>,
  env: InspectorEnv,
  itemColumns: readonly TableColumnSpec[] | undefined,
  onReplace: (next: StackAction) => void,
): RemixNode {
  return (
    <div mix={stepBody}>
      <SelectField
        id={`insp-step-${idPrefix}-fb-tone`}
        label="Audio & haptic cue"
        value={step.tone}
        options={[
          { value: 'success', label: 'Success chime' },
          { value: 'warning', label: 'Warning double-beep' },
          { value: 'error', label: 'Error buzz' },
        ]}
        onChange={(tone) =>
          onReplace({
            ...step,
            tone: tone === 'warning' || tone === 'error' ? tone : 'success',
          })
        }
      />
      <TemplateField
        id={`insp-step-${idPrefix}-fb-msg`}
        label="Banner message (optional)"
        spec={env.spec}
        itemColumns={itemColumns}
        previewState={env.previewState}
        value={step.message !== undefined ? formatInputBinding(step.message) : ''}
        placeholder="Line staged"
        onChange={(raw) =>
          onReplace({ ...step, message: raw.trim() !== '' ? parseInputBinding(raw) : undefined })
        }
      />
    </div>
  )
}

function renderFreshnessCheckEditor(
  idPrefix: string,
  step: Extract<StackAction, { type: 'freshnessCheck' }>,
  env: InspectorEnv,
  onReplace: (next: StackAction) => void,
): RemixNode {
  const queryOpts = Object.entries(env.spec.orchestrations)
    .filter(([, b]) => b.mode === 'query')
    .map(([key, b]) => ({ value: key, label: `${b.label} (${b.name})` }))
  const options = queryOpts.some((o) => o.value === step.binding)
    ? queryOpts
    : [{ value: step.binding, label: step.binding }, ...queryOpts]
  return (
    <div mix={stepBody}>
      <SelectField
        id={`insp-step-${idPrefix}-fc-bind`}
        label="Live JDE verification query"
        value={step.binding}
        options={options}
        onChange={(binding) => onReplace({ ...step, binding })}
      />
      <div mix={twoUp}>
        <TextField
          id={`insp-step-${idPrefix}-fc-staged`}
          label="Staged rows state key"
          value={step.stagedRowsPath}
          placeholder="stagedLines"
          onChange={(stagedRowsPath) =>
            onReplace({ ...step, stagedRowsPath: stagedRowsPath.trim() })
          }
        />
        <TextField
          id={`insp-step-${idPrefix}-fc-keys`}
          label="Row identity keys"
          value={step.keys.join(', ')}
          placeholder="line"
          onChange={(raw) => {
            const keys = parseCsvList(raw)
            if (keys.length > 0) {
              onReplace({ ...step, keys })
            }
          }}
        />
      </div>
    </div>
  )
}

function renderFocusFieldEditor(
  idPrefix: string,
  step: Extract<StackAction, { type: 'focusField' }>,
  onReplace: (next: StackAction) => void,
): RemixNode {
  return (
    <div mix={stepBody}>
      <div mix={twoUp}>
        <TextField
          id={`insp-step-${idPrefix}-ff-id`}
          label="Target field ID (optional)"
          value={step.fieldId ?? ''}
          placeholder="qty-input"
          onChange={(v) => onReplace({ ...step, fieldId: v.trim() || undefined })}
        />
        <TextField
          id={`insp-step-${idPrefix}-ff-key`}
          label="Or state key (optional)"
          value={step.stateKey ?? ''}
          placeholder="quantity"
          onChange={(v) => onReplace({ ...step, stateKey: v.trim() || undefined })}
        />
      </div>
    </div>
  )
}

function renderIfStepEditor(
  idPrefix: string,
  step: Extract<StackAction, { type: 'if' }>,
  env: InspectorEnv,
  itemColumns: readonly TableColumnSpec[] | undefined,
  onReplace: (next: StackAction) => void,
): RemixNode {
  return (
    <div mix={stepBody}>
      {renderPredicateRuleEditor({
        idPrefix: `${idPrefix}-if-when`,
        label: 'Branch when condition matches',
        noneLabel: 'Always runs',
        predicate: step.when,
        spec: env.spec,
        itemColumns,
        onChange: (when) => {
          if (when !== undefined) {
            onReplace({ ...step, when })
          }
        },
      })}
      <div mix={badgeRow}>
        <StatusBadge tone="info" icon="check" label={`Then: ${step.onTrue.length} step(s)`} />
        <StatusBadge
          tone="neutral"
          icon="info"
          label={`Else: ${step.onFalse?.length ?? 0} step(s)`}
        />
      </div>
      <p mix={[muted, tinyNote]}>
        Nested branch step lists are preserved safely and can be refined in JSON view or AI
        Co-Pilot.
      </p>
    </div>
  )
}

/** Dispatches to the full visual editor for Waves 1-2 declarative flow actions. */
export function renderWaveFlowStepEditor(options: {
  readonly idPrefix: string
  readonly step: WaveFlowAction
  readonly env: InspectorEnv
  readonly itemColumns?: readonly TableColumnSpec[] | undefined
  readonly onReplace: (next: StackAction) => void
}): RemixNode {
  const { idPrefix, step, env, itemColumns, onReplace } = options
  switch (step.type) {
    case 'collection':
      return renderCollectionEditor(idPrefix, step, onReplace)
    case 'scanMatch':
      return renderScanMatchEditor(idPrefix, step, onReplace)
    case 'assert':
      return renderAssertEditor(idPrefix, step, env, itemColumns, onReplace)
    case 'confirm':
      return renderConfirmEditor(idPrefix, step, env, itemColumns, onReplace)
    case 'feedback':
      return renderFeedbackEditor(idPrefix, step, env, itemColumns, onReplace)
    case 'focusField':
      return renderFocusFieldEditor(idPrefix, step, onReplace)
    case 'freshnessCheck':
      return renderFreshnessCheckEditor(idPrefix, step, env, onReplace)
    case 'if':
      return renderIfStepEditor(idPrefix, step, env, itemColumns, onReplace)
    default:
      return assertNever(step)
  }
}

const stepBody = css({
  display: 'grid',
  gap: '8px',
})
const twoUp = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: '8px',
})
const badgeRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '6px',
  alignItems: 'center',
})
const tinyNote = css({
  margin: 0,
  fontSize: typeScale.xs,
  color: color.textSecondary,
  lineHeight: 1.4,
})
