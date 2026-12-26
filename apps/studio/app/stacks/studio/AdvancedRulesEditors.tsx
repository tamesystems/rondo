import { css, on, type RemixNode } from 'remix/component'

import type {
  ActionButtonSpec,
  BindingExpr,
  FormFieldSpec,
  FormValidationRule,
  StackBlock,
  StackPatch,
  StackSelection,
  StackSpec,
  TableColumnSpec,
} from '@tamesystems/rondo-stacks'
import {
  Button,
  color,
  Icon,
  muted,
  SelectField,
  SwitchField,
  TextField,
  Tooltip,
  typeScale,
} from '@tamesystems/rondo-ui'

import { blockCatalogLabel, blockLabel } from './block-catalog.ts'

import {
  collectKnownStateKeys,
  formatInputBinding,
  parseInputBinding,
  renderOrchestrationInputsEditor,
  renderStepsListEditor,
} from './ActionStepEditor.tsx'
import { renderPredicateRuleEditor } from './InspectorControls.tsx'

export interface AddBlockTarget {
  readonly cardId: string
  readonly parentBlockId?: string | undefined
  readonly pane?: 'left' | 'right' | undefined
  readonly index?: number | undefined
  readonly label?: string | undefined
}

export interface AdvancedEditorEnv {
  readonly spec: StackSpec
  readonly tab: 'setup' | 'advanced'
  readonly onPatch: (patch: StackPatch) => void
  readonly onSelect: (next: StackSelection) => void
  readonly onOpenAddBlock?: ((target: AddBlockTarget) => void) | undefined
}

function formatMessageText(message: FormValidationRule['message']): string {
  if (typeof message === 'string' || typeof message === 'number' || typeof message === 'boolean') {
    return String(message)
  }
  if (message !== null && typeof message === 'object' && '$template' in message) {
    return message.$template
  }
  return ''
}

/** Visual cross-field validation rules editor for Form blocks (`form.validations`). */
export function renderFormValidationsEditor(options: {
  readonly formId: string
  readonly fields: readonly FormFieldSpec[]
  readonly validations: readonly FormValidationRule[]
  readonly env: AdvancedEditorEnv
  readonly onChange: (next: readonly FormValidationRule[] | undefined) => void
}): RemixNode {
  const { formId, fields, validations, env, onChange } = options
  const fieldOptions = [
    { value: '', label: 'Form-level banner (top of form)' },
    ...fields.map((f) => ({ value: f.stateKey, label: `Field: ${f.label}` })),
  ]

  const addRule = () => {
    const firstKey = fields[0]?.stateKey ?? 'value'
    const rule: FormValidationRule = {
      id: `rule-${validations.length + 1}`,
      fieldKey: fields[0]?.stateKey,
      when: { op: 'empty', value: { $state: firstKey } },
      message: 'Check the entered values before continuing.',
    }
    onChange([...validations, rule])
  }

  return (
    <div mix={groupBox}>
      <div mix={groupHeader}>
        <span mix={areaLabel}>{`Validation rules (${validations.length})`}</span>
        <Button size="sm" variant="ghost" onPress={addRule}>
          + Add rule
        </Button>
      </div>
      {validations.length === 0 ? (
        <p mix={[muted, tinyNote]}>
          Add cross-field checks (for example, require a reason code when rejecting).
        </p>
      ) : (
        validations.map((rule, index) => (
          <div key={rule.id} mix={itemCard}>
            <div mix={itemHeader}>
              <strong mix={itemTitle}>{`Rule ${index + 1}`}</strong>
              <Tooltip label="Remove validation rule" align="end">
                <button
                  type="button"
                  aria-label={`Remove validation rule ${index + 1}`}
                  mix={[
                    miniRemoveBtn,
                    on('click', () => {
                      const next = validations.filter((_, i) => i !== index)
                      onChange(next.length > 0 ? next : undefined)
                    }),
                  ]}
                >
                  <Icon name="trash" size={13} />
                </button>
              </Tooltip>
            </div>
            {renderPredicateRuleEditor({
              idPrefix: `insp-val-${formId}-${index}`,
              label: 'Block submit when',
              noneLabel: 'Never trigger',
              predicate: rule.when,
              spec: env.spec,
              onChange: (when) => {
                if (when === undefined) {
                  return
                }
                onChange(validations.map((r, i) => (i === index ? { ...r, when } : r)))
              },
            })}
            <SelectField
              id={`insp-val-field-${formId}-${index}`}
              label="Show error on"
              value={rule.fieldKey ?? ''}
              options={fieldOptions}
              onChange={(val) =>
                onChange(
                  validations.map((r, i) =>
                    i === index ? { ...r, fieldKey: val || undefined } : r,
                  ),
                )
              }
            />
            <TextField
              id={`insp-val-msg-${formId}-${index}`}
              label="Error message"
              value={formatMessageText(rule.message)}
              onChange={(message) =>
                onChange(validations.map((r, i) => (i === index ? { ...r, message } : r)))
              }
            />
          </div>
        ))
      )}
    </div>
  )
}

/** Visual multi-action row buttons editor for Table blocks (`table.rowButtons`). */
export function renderTableRowButtonsEditor(options: {
  readonly tableId: string
  readonly columns: readonly TableColumnSpec[]
  readonly rowButtons: readonly ActionButtonSpec[]
  readonly env: AdvancedEditorEnv
  readonly onChange: (next: readonly ActionButtonSpec[] | undefined) => void
}): RemixNode {
  const { tableId, columns, rowButtons, env, onChange } = options
  const addRowButton = () => {
    const next: ActionButtonSpec = {
      id: `rowbtn-${rowButtons.length + 1}`,
      label: `Action ${rowButtons.length + 1}`,
      variant: 'secondary',
      actions: [{ type: 'openE1App', appId: 'P4210', formId: 'W4210E', version: 'ZJDE0001' }],
    }
    onChange([...rowButtons, next])
  }

  return (
    <div mix={groupBox}>
      <div mix={groupHeader}>
        <span mix={areaLabel}>{`Extra row buttons (${rowButtons.length})`}</span>
        <Button size="sm" variant="ghost" onPress={addRowButton}>
          + Add row button
        </Button>
      </div>
      {rowButtons.length === 0 ? (
        <p mix={[muted, tinyNote]}>
          Add multiple buttons per row (for example Approve, Reject, or Open in E1).
        </p>
      ) : (
        rowButtons.map((btn, index) => (
          <div key={btn.id} mix={itemCard}>
            <div mix={itemHeader}>
              <strong mix={itemTitle}>{btn.label || `Button ${index + 1}`}</strong>
              <Tooltip label="Remove row button" align="end">
                <button
                  type="button"
                  aria-label={`Remove row button ${index + 1}`}
                  mix={[
                    miniRemoveBtn,
                    on('click', () => {
                      const next = rowButtons.filter((_, i) => i !== index)
                      onChange(next.length > 0 ? next : undefined)
                    }),
                  ]}
                >
                  <Icon name="trash" size={13} />
                </button>
              </Tooltip>
            </div>
            <TextField
              id={`insp-rbtn-label-${tableId}-${index}`}
              label="Button label"
              value={btn.label}
              onChange={(label) =>
                onChange(rowButtons.map((b, i) => (i === index ? { ...b, label } : b)))
              }
            />
            <SelectField
              id={`insp-rbtn-var-${tableId}-${index}`}
              label="Style"
              value={btn.variant ?? 'secondary'}
              options={[
                { value: 'secondary', label: 'Secondary' },
                { value: 'primary', label: 'Primary' },
                { value: 'ghost', label: 'Subtle' },
                { value: 'danger', label: 'Danger' },
              ]}
              onChange={(val) => {
                let variant: ActionButtonSpec['variant'] = 'secondary'
                if (val === 'primary' || val === 'ghost' || val === 'danger') {
                  variant = val
                }
                onChange(rowButtons.map((b, i) => (i === index ? { ...b, variant } : b)))
              }}
            />
            {renderStepsListEditor({
              idPrefix: `rbtn-${tableId}-${index}`,
              heading: 'Steps on click',
              emptyText: 'Add an orchestration, drawer, or Open E1 app step.',
              steps: btn.actions,
              env,
              itemColumns: columns,
              allowOnSuccess: true,
              onChange: (actions) =>
                onChange(rowButtons.map((b, i) => (i === index ? { ...b, actions } : b))),
            })}
            {renderPredicateRuleEditor({
              idPrefix: `insp-rbtn-vis-${tableId}-${index}`,
              label: 'Show button when',
              noneLabel: 'Visible on every row',
              predicate: btn.visible,
              spec: env.spec,
              itemColumns: columns,
              onChange: (visible) =>
                onChange(rowButtons.map((b, i) => (i === index ? { ...b, visible } : b))),
            })}
          </div>
        ))
      )}
    </div>
  )
}

function childBlockSummary(block: StackBlock): { readonly title: string; readonly kind: string } {
  return {
    title: blockLabel(block, { counts: true }),
    kind: blockCatalogLabel(block.kind),
  }
}

function renderSplitPaneList(options: {
  readonly heading: string
  readonly cardId: string
  readonly blocks: readonly StackBlock[]
  readonly onSelect: (next: StackSelection) => void
  readonly onAddBlock?: (() => void) | undefined
}): RemixNode {
  const { heading, cardId, blocks, onSelect, onAddBlock } = options
  return (
    <div mix={paneBox}>
      <div mix={groupHeader}>
        <span mix={areaLabel}>{`${heading} (${blocks.length})`}</span>
        {onAddBlock ? (
          <Button size="sm" variant="ghost" onPress={onAddBlock}>
            + Add block
          </Button>
        ) : null}
      </div>
      {blocks.length === 0 ? (
        <p mix={[muted, tinyNote]}>Empty pane. Click + Add block to place a block here.</p>
      ) : (
        blocks.map((child) => {
          const info = childBlockSummary(child)
          return (
            <button
              key={child.id}
              type="button"
              mix={[
                jumpRowBtn,
                on('click', () => onSelect({ kind: 'block', cardId, blockId: child.id })),
              ]}
            >
              <span mix={jumpRowTitle}>{info.title}</span>
              <span mix={jumpRowMeta}>
                <span>{info.kind}</span>
                <Icon name="chevronRight" size={13} color={color.textSecondary} />
              </span>
            </button>
          )
        })
      )}
    </div>
  )
}

/** Visual inspector for Split Master-Detail layout blocks (`kind: 'split'`). */
export function renderSplitBlockFields(
  cardId: string,
  block: Extract<StackBlock, { kind: 'split' }>,
  env: AdvancedEditorEnv,
  update: (patch: Readonly<Record<string, unknown>>) => void,
): RemixNode {
  const openAdd = env.onOpenAddBlock
  return (
    <>
      <SelectField
        id="insp-split-ratio"
        label="Column proportions (desktop)"
        value={block.ratio ?? 'equal'}
        options={[
          { value: 'wideLeft', label: 'Wide left (Master list + sticky detail)' },
          { value: 'equal', label: 'Equal (50 / 50)' },
          { value: 'wideRight', label: 'Wide right (Filters + main workspace)' },
        ]}
        onChange={(value) => {
          const ratio = value === 'wideLeft' || value === 'wideRight' ? value : 'equal'
          update({ ratio })
        }}
      />
      {renderSplitPaneList({
        heading: 'Left pane',
        cardId,
        blocks: block.left,
        onSelect: env.onSelect,
        onAddBlock: openAdd
          ? () => openAdd({ cardId, parentBlockId: block.id, pane: 'left', label: 'Left pane' })
          : undefined,
      })}
      {renderSplitPaneList({
        heading: 'Right pane (sticky)',
        cardId,
        blocks: block.right,
        onSelect: env.onSelect,
        onAddBlock: openAdd
          ? () => openAdd({ cardId, parentBlockId: block.id, pane: 'right', label: 'Right pane' })
          : undefined,
      })}
    </>
  )
}

const COMMON_MO_STRUCTURES: readonly { readonly value: string; readonly label: string }[] = [
  { value: 'GT4201', label: 'Sales Order Header (GT4201)' },
  { value: 'GT4211', label: 'Sales Order Detail (GT4211)' },
  { value: 'GT0101', label: 'Address Book (GT0101)' },
  { value: 'GT4301', label: 'Purchase Order Header (GT4301)' },
  { value: 'GT4101', label: 'Item Master (GT4101)' },
]

function formatMoKeyInputs(keyInputs: readonly BindingExpr[]): string {
  return keyInputs.map((expr) => formatInputBinding(expr)).join(', ')
}

function parseMoKeyInputs(raw: string): BindingExpr[] {
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map((part) => parseInputBinding(part))
}

function renderNativeMediaObjectFields(
  block: Extract<StackBlock, { kind: 'attachments' }>,
  update: (patch: Readonly<Record<string, unknown>>) => void,
): RemixNode {
  const mo = block.mediaObject
  if (mo === undefined) {
    return null
  }
  const matched = COMMON_MO_STRUCTURES.some((entry) => entry.value === mo.structure)
  return (
    <>
      <SelectField
        id="insp-att-mo-preset"
        label="Media Object structure preset"
        value={matched ? mo.structure : ''}
        options={[{ value: '', label: 'Custom GT structure…' }, ...COMMON_MO_STRUCTURES]}
        onChange={(structure) => {
          if (structure !== '') {
            update({ mediaObject: { ...mo, structure } })
          }
        }}
      />
      <TextField
        id="insp-att-mo-struct"
        label="Media Object data structure"
        value={mo.structure}
        placeholder="GT4201"
        onChange={(val) => update({ mediaObject: { ...mo, structure: val.trim().toUpperCase() } })}
      />
      <TextField
        id="insp-att-mo-keys"
        label="Media Object key bindings (comma-separated)"
        value={formatMoKeyInputs(mo.keyInputs)}
        placeholder="{{state.selectedRow.F4201_DOCO}}, {{state.selectedRow.F4201_DCTO}}"
        hint="Values passed as moKey[] to EnterpriseOne AIS Media Object servlets."
        onChange={(val) => update({ mediaObject: { ...mo, keyInputs: parseMoKeyInputs(val) } })}
      />
    </>
  )
}

function renderAttachmentsOrchFields(
  block: Extract<StackBlock, { kind: 'attachments' }>,
  env: AdvancedEditorEnv,
  update: (patch: Readonly<Record<string, unknown>>) => void,
): RemixNode {
  const queryOrchs = Object.entries(env.spec.orchestrations).filter(([, b]) => b.mode === 'query')
  const mutOrchs = Object.entries(env.spec.orchestrations).filter(([, b]) => b.mode === 'mutation')
  const knownKeys = collectKnownStateKeys(env.spec)
  return (
    <>
      <SelectField
        id="insp-att-binding"
        label="Read Media Object orchestration"
        value={block.binding}
        options={
          queryOrchs.length > 0
            ? queryOrchs.map(([k, b]) => ({ value: k, label: `${b.label} (${b.name})` }))
            : [{ value: block.binding, label: block.binding || '(Add a read-only orchestration)' }]
        }
        onChange={(binding) => update({ binding })}
      />
      {renderOrchestrationInputsEditor({
        idPrefix: `att-${block.id}`,
        spec: env.spec,
        inputs: block.inputs,
        knownKeys,
        onChange: (inputs) => update({ inputs }),
      })}
      <SelectField
        id="insp-att-addbinding"
        label="Add-note orchestration (optional)"
        value={block.addBinding ?? ''}
        options={[
          { value: '', label: 'Read-only (no add note)' },
          ...mutOrchs.map(([k, b]) => ({ value: k, label: `${b.label} (${b.name})` })),
        ]}
        onChange={(val) => update({ addBinding: val || undefined })}
      />
      <SelectField
        id="insp-att-uploadbinding"
        label="Binary file upload orchestration (F00165, optional)"
        value={block.uploadBinding ?? ''}
        options={[
          { value: '', label: 'No file upload' },
          ...mutOrchs.map(([k, b]) => ({ value: k, label: `${b.label} (${b.name})` })),
        ]}
        onChange={(val) => update({ uploadBinding: val || undefined })}
      />
    </>
  )
}

/** Visual inspector for JDE Media Object Attachments blocks (`kind: 'attachments'`). */
export function renderAttachmentsBlockFields(
  block: Extract<StackBlock, { kind: 'attachments' }>,
  env: AdvancedEditorEnv,
  update: (patch: Readonly<Record<string, unknown>>) => void,
): RemixNode {
  const useNativeMo = block.mediaObject !== undefined

  if (env.tab === 'advanced') {
    return (
      <>
        <TextField
          id="insp-att-textkey"
          label="Note text field (optional)"
          value={block.textKey ?? ''}
          placeholder="text"
          onChange={(value) => update({ textKey: value.trim() || undefined })}
        />
        <TextField
          id="insp-att-itemspath"
          label="Attachment list path (optional)"
          value={block.itemsPath ?? ''}
          placeholder="attachments"
          onChange={(value) => update({ itemsPath: value.trim() || undefined })}
        />
        <TextField
          id="insp-att-addinput"
          label="Add-note input name"
          value={block.addNoteInput ?? ''}
          placeholder="Text"
          onChange={(value) => update({ addNoteInput: value.trim() || undefined })}
        />
        <SelectField
          id="insp-att-preview"
          label="Inline document viewer"
          value={block.preview ?? 'none'}
          options={[
            { value: 'none', label: 'Off (download link only)' },
            { value: 'inline', label: 'Inline PDF / image preview' },
            { value: 'split', label: 'Side-by-side split document viewer' },
          ]}
          onChange={(value) => update({ preview: value === 'none' ? undefined : value })}
        />
        <SwitchField
          id="insp-att-autoload"
          label="Auto-load attachments when selected record changes"
          checked={block.autoLoad === true}
          onChange={(autoLoad) => update({ autoLoad })}
        />
      </>
    )
  }

  return (
    <>
      <TextField
        id="insp-att-title"
        label="Section title"
        value={block.title}
        onChange={(value) => update({ title: value })}
      />
      <SelectField
        id="insp-att-mode"
        label="Attachment source"
        value={useNativeMo ? 'native' : 'orchestration'}
        options={[
          { value: 'orchestration', label: 'Orchestration bindings' },
          { value: 'native', label: 'Zero-CNC native Media Object (F00165)' },
        ]}
        onChange={(val) => {
          if (val === 'native') {
            update({
              mediaObject: block.mediaObject ?? {
                structure: 'GT4201',
                keyInputs: [{ $state: 'selectedOrder.F4201_DOCO' }],
              },
            })
            return
          }
          update({ mediaObject: undefined })
        }}
      />
      {useNativeMo
        ? renderNativeMediaObjectFields(block, update)
        : renderAttachmentsOrchFields(block, env, update)}
      {block.uploadBinding ? (
        <TextField
          id="insp-att-maxsize"
          label="Max file size (MB)"
          value={String(block.maxFileSizeMb ?? 5)}
          placeholder="5"
          onChange={(val) => {
            const parsed = Number.parseInt(val, 10)
            update({ maxFileSizeMb: Number.isInteger(parsed) && parsed > 0 ? parsed : undefined })
          }}
        />
      ) : null}
    </>
  )
}

const DERIVED_AGG_OPTIONS = [
  { value: 'count', label: 'Count rows ($count)' },
  { value: 'sum', label: 'Sum column ($sum)' },
  { value: 'template', label: 'Expression / template' },
] as const

type DerivedEditorKind = (typeof DERIVED_AGG_OPTIONS)[number]['value']

function inspectDerivedExpr(expr: BindingExpr): {
  readonly kind: DerivedEditorKind
  readonly path: string
  readonly field: string
} {
  if (expr === null || typeof expr !== 'object') {
    return { kind: 'template', path: formatInputBinding(expr), field: '' }
  }
  if ('$count' in expr) {
    const from = typeof expr.$count === 'string' ? expr.$count : expr.$count.from
    return { kind: 'count', path: from, field: '' }
  }
  if ('$sum' in expr) {
    return { kind: 'sum', path: expr.$sum.from, field: expr.$sum.field }
  }
  if ('$template' in expr) {
    return { kind: 'template', path: expr.$template, field: '' }
  }
  return { kind: 'template', path: formatInputBinding(expr), field: '' }
}

function buildDerivedExpr(kind: DerivedEditorKind, path: string, field: string): BindingExpr {
  const cleanPath = path.trim() || 'rows'
  const cleanField = field.trim() || 'amount'
  switch (kind) {
    case 'count':
      return { $count: cleanPath }
    case 'sum':
      return { $sum: { from: cleanPath, field: cleanField } }
    case 'template':
      return parseInputBinding(path)
  }
}

/** Visual authoring editor for named pure derived expressions (`spec.derived`). */
export function renderDerivedFieldsEditor(env: AdvancedEditorEnv): RemixNode {
  const entries = Object.entries(env.spec.derived ?? {})
  const stateKeys = collectKnownStateKeys(env.spec)
  const addDerived = () => {
    const existing = new Set(entries.map(([k]) => k))
    let idx = entries.length + 1
    while (existing.has(`derivedMetric${idx}`)) {
      idx += 1
    }
    const key = `derivedMetric${idx}`
    const defaultPath = stateKeys[0]?.key ?? 'rows'
    env.onPatch({ op: 'setDerived', key, expr: { $count: defaultPath } })
  }
  return (
    <div mix={groupBox} data-derived-editor="true">
      <div mix={groupHeader}>
        <span mix={areaLabel}>{`Derived calculations (${entries.length})`}</span>
        <Button size="sm" variant="ghost" onPress={addDerived}>
          + Add derived
        </Button>
      </div>
      {entries.length === 0 ? (
        <p mix={[muted, tinyNote]}>
          {'Create reusable calculations (addressable via {{derived.name}} or $derived).'}
        </p>
      ) : (
        entries.map(([key, expr]) => {
          const parsed = inspectDerivedExpr(expr)
          const needsField = parsed.kind !== 'count' && parsed.kind !== 'template'
          return (
            <div key={key} mix={itemCard}>
              <div mix={itemHeader}>
                <strong mix={itemTitle}>{key}</strong>
                <Tooltip label={`Remove derived ${key}`} align="end">
                  <button
                    type="button"
                    aria-label={`Remove derived ${key}`}
                    mix={[
                      miniRemoveBtn,
                      on('click', () => env.onPatch({ op: 'removeDerived', key })),
                    ]}
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </Tooltip>
              </div>
              <SelectField
                id={`insp-derived-kind-${key}`}
                label="Calculation"
                value={parsed.kind}
                options={[...DERIVED_AGG_OPTIONS]}
                onChange={(nextKind) =>
                  env.onPatch({
                    op: 'setDerived',
                    key,
                    expr: buildDerivedExpr(
                      nextKind as DerivedEditorKind,
                      parsed.path,
                      parsed.field,
                    ),
                  })
                }
              />
              <TextField
                id={`insp-derived-path-${key}`}
                label={parsed.kind === 'template' ? 'Expression / template' : 'State array path'}
                value={parsed.path}
                onChange={(nextPath) =>
                  env.onPatch({
                    op: 'setDerived',
                    key,
                    expr: buildDerivedExpr(parsed.kind, nextPath, parsed.field),
                  })
                }
              />
              {needsField ? (
                <TextField
                  id={`insp-derived-field-${key}`}
                  label="Row column / field key"
                  value={parsed.field}
                  onChange={(nextField) =>
                    env.onPatch({
                      op: 'setDerived',
                      key,
                      expr: buildDerivedExpr(parsed.kind, parsed.path, nextField),
                    })
                  }
                />
              ) : null}
            </div>
          )
        })
      )}
    </div>
  )
}

/** Visual editor for inline column validation constraints on editable tables (`required`, `min`, `max`, `pattern`). */
export function renderTableColumnValidationsEditor(options: {
  readonly tableId: string
  readonly columns: readonly TableColumnSpec[]
  readonly onChangeColumns: (next: readonly TableColumnSpec[]) => void
}): RemixNode {
  const { tableId, columns, onChangeColumns } = options
  const editableCols = columns.filter((col) => col.editable === true)
  const patchCol = (colKey: string, patch: Partial<TableColumnSpec>) => {
    onChangeColumns(columns.map((c) => (c.key === colKey ? { ...c, ...patch } : c)))
  }
  return (
    <div mix={groupBox} data-table-validations-editor="true">
      <div mix={groupHeader}>
        <span mix={areaLabel}>{`Grid cell validation (${editableCols.length} editable)`}</span>
      </div>
      {editableCols.length === 0 ? (
        <p mix={[muted, tinyNote]}>
          Mark a column as editable to configure required, min/max bounds, or regex validation.
        </p>
      ) : (
        editableCols.map((col) => (
          <div key={col.key} mix={itemCard}>
            <div mix={itemHeader}>
              <strong mix={itemTitle}>{`${col.label} (${col.key})`}</strong>
            </div>
            <SwitchField
              id={`insp-tval-req-${tableId}-${col.key}`}
              label="Required cell"
              checked={col.required === true}
              onChange={(required) => patchCol(col.key, { required: required || undefined })}
            />
            <TextField
              id={`insp-tval-min-${tableId}-${col.key}`}
              label="Minimum value (optional)"
              value={col.min !== undefined ? String(col.min) : ''}
              onChange={(raw) => {
                const n = raw.trim() === '' ? undefined : Number(raw)
                patchCol(col.key, { min: n !== undefined && Number.isFinite(n) ? n : undefined })
              }}
            />
            <TextField
              id={`insp-tval-max-${tableId}-${col.key}`}
              label="Maximum value (optional)"
              value={col.max !== undefined ? String(col.max) : ''}
              onChange={(raw) => {
                const n = raw.trim() === '' ? undefined : Number(raw)
                patchCol(col.key, { max: n !== undefined && Number.isFinite(n) ? n : undefined })
              }}
            />
            <TextField
              id={`insp-tval-pat-${tableId}-${col.key}`}
              label="Regex pattern (optional)"
              value={col.pattern ?? ''}
              onChange={(pattern) => patchCol(col.key, { pattern: pattern.trim() || undefined })}
            />
          </div>
        ))
      )}
    </div>
  )
}

const groupBox = css({
  display: 'grid',
  gap: '8px',
  paddingTop: '8px',
  borderTop: `1px solid ${color.border}`,
})
const groupHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const areaLabel = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.text })
const tinyNote = css({ margin: 0, fontSize: typeScale.xxs, lineHeight: 1.4 })
const itemCard = css({
  display: 'grid',
  gap: '8px',
  padding: '10px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
const itemHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
})
const itemTitle = css({ fontSize: typeScale.xs, color: color.text })
const miniRemoveBtn = css({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '24px',
  height: '24px',
  borderRadius: '4px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  cursor: 'pointer',
  '&:hover': { background: color.surfaceSubtle, color: color.dangerText },
})
const paneBox = css({
  display: 'grid',
  gap: '6px',
  padding: '10px 12px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
const jumpRowBtn = css({
  appearance: 'none',
  margin: 0,
  width: '100%',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '7px 10px',
  borderRadius: '5px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  fontFamily: 'inherit',
  fontSize: typeScale.sm,
  color: color.text,
  cursor: 'pointer',
  textAlign: 'left',
  transition: 'border-color 120ms ease, background-color 120ms ease',
  '&:hover': { borderColor: color.brand, background: color.brandTint },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const jumpRowTitle = css({
  fontWeight: 500,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
})
const jumpRowMeta = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  flexShrink: 0,
})
