import { css, on, type RemixNode } from 'remix/component'

import { assertNever } from '@tamesystems/rondo-host'
import {
  walkBlockTree,
  type ActionButtonSpec,
  type BindingExpr,
  type DeclaredOrchestrationInput,
  type StackAction,
  type StackSpec,
  type TableColumnSpec,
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

import { TemplateField } from './TemplateField.tsx'
import { renderWaveFlowStepEditor, type WaveFlowAction } from './WaveFlowStepEditors.tsx'
import type { InspectorEnv } from './InspectorParts.tsx'

export interface ActionStepEditorProps {
  readonly cardId: string
  readonly blockId: string
  readonly button: ActionButtonSpec
  readonly env: InspectorEnv
}

export interface StepsListEditorOptions {
  readonly idPrefix: string
  readonly heading: string
  readonly emptyText: string
  readonly steps: readonly StackAction[]
  readonly env: InspectorEnv
  readonly itemColumns?: readonly TableColumnSpec[] | undefined
  readonly allowOnSuccess?: boolean | undefined
  readonly trigger?: 'manual' | 'onChange' | undefined
  readonly onChange: (next: readonly StackAction[]) => void
}

export interface KnownStateOption {
  readonly key: string
  readonly label: string
}

export function collectKnownStateKeys(spec: StackSpec): KnownStateOption[] {
  const seen = new Map<string, string>()
  for (const key of Object.keys(spec.initialState)) {
    seen.set(key, key)
  }
  for (const card of spec.cards) {
    walkBlockTree(card.blocks, (block) => {
      if (block.kind === 'form') {
        for (const field of block.fields) {
          seen.set(field.stateKey, `${field.label} (${field.stateKey})`)
        }
      }
    })
  }
  return [...seen.entries()].map(([key, label]) => ({ key, label }))
}

export function formatInputBinding(expr: BindingExpr): string {
  if (expr === null) {
    return ''
  }
  if (typeof expr === 'string' || typeof expr === 'number' || typeof expr === 'boolean') {
    return String(expr)
  }
  if ('$state' in expr) {
    return `$state:${expr.$state}`
  }
  if ('$item' in expr) {
    return `$item:${expr.$item}`
  }
  if ('$template' in expr) {
    return expr.$template
  }
  if ('$user' in expr) {
    return `$user:${expr.$user}`
  }
  if ('$step' in expr) {
    return `$step:${expr.$step}`
  }
  return JSON.stringify(expr)
}

export function parseInputBinding(raw: string): BindingExpr {
  const trimmed = raw.trim()
  if (trimmed.startsWith('$state:')) {
    return { $state: trimmed.slice('$state:'.length).trim() }
  }
  if (trimmed.startsWith('$item:')) {
    return { $item: trimmed.slice('$item:'.length).trim() }
  }
  if (trimmed.startsWith('$user:')) {
    const field = trimmed.slice('$user:'.length).trim()
    if (field === 'userId' || field === 'environment' || field === 'userName') {
      return { $user: field }
    }
  }
  if (trimmed.startsWith('$step:')) {
    return { $step: trimmed.slice('$step:'.length).trim() }
  }
  if (trimmed.includes('{{')) {
    return { $template: trimmed }
  }
  return raw
}

function collectSpecTableSources(spec: StackSpec): readonly {
  readonly rowsPath: string
  readonly label: string
  readonly columns: readonly TableColumnSpec[]
}[] {
  const byPath = new Map<
    string,
    { readonly rowsPath: string; readonly label: string; readonly columns: TableColumnSpec[] }
  >()
  for (const card of spec.cards) {
    walkBlockTree(card.blocks, (block) => {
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
      }
    })
  }
  return [...byPath.values()]
}

function resolveQuickInputSource(
  expr: BindingExpr,
  knownKeys: readonly KnownStateOption[],
  itemColumns?: readonly TableColumnSpec[],
): string {
  if (typeof expr === 'object' && expr !== null) {
    if ('$item' in expr && itemColumns?.some((col) => col.key === expr.$item)) {
      return `item:${expr.$item}`
    }
    if ('$state' in expr && knownKeys.some((k) => k.key === expr.$state)) {
      return `state:${expr.$state}`
    }
  }
  return ''
}

function renderInputRow(options: {
  readonly spec: StackSpec
  readonly stepIndex: string
  readonly inputName: string
  readonly expr: BindingExpr
  readonly knownKeys: readonly KnownStateOption[]
  readonly itemColumns?: readonly TableColumnSpec[] | undefined
  readonly onRename: (nextName: string) => void
  readonly onChangeExpr: (nextExpr: BindingExpr) => void
  readonly onRemove: () => void
}): RemixNode {
  const selectedQuick = resolveQuickInputSource(
    options.expr,
    options.knownKeys,
    options.itemColumns,
  )
  const quickOptions = [
    { value: '', label: 'Custom value / template…' },
    ...(options.itemColumns ?? []).map((col) => ({
      value: `item:${col.key}`,
      label: col.label === col.key ? `Row: ${col.key}` : `Row: ${col.label} (${col.key})`,
    })),
    ...options.knownKeys.map((k) => ({ value: `state:${k.key}`, label: k.label })),
  ]
  const hasQuickMatch = selectedQuick !== ''

  return (
    <div key={options.inputName} mix={inputRowCard}>
      <div mix={inputRowTop}>
        <TextField
          id={`insp-step-${options.stepIndex}-in-${options.inputName}`}
          label="Orchestration input"
          value={options.inputName}
          onChange={(val) => {
            const clean = val.trim()
            if (clean !== '' && clean !== options.inputName) {
              options.onRename(clean)
            }
          }}
        />
        <Tooltip label="Remove input" align="end">
          <button
            type="button"
            aria-label={`Remove input ${options.inputName}`}
            mix={[iconRemoveBtn, on('click', options.onRemove)]}
          >
            <Icon name="trash" size={14} />
          </button>
        </Tooltip>
      </div>
      <SelectField
        id={`insp-step-${options.stepIndex}-src-${options.inputName}`}
        label="Value source"
        value={selectedQuick}
        options={quickOptions}
        onChange={(value) => {
          if (value.startsWith('item:')) {
            options.onChangeExpr({ $item: value.slice('item:'.length) })
          } else if (value.startsWith('state:')) {
            options.onChangeExpr({ $state: value.slice('state:'.length) })
          } else if (hasQuickMatch) {
            options.onChangeExpr('')
          }
        }}
      />
      {!hasQuickMatch ? (
        <TemplateField
          id={`insp-step-${options.stepIndex}-val-${options.inputName}`}
          label="Fixed value or template"
          spec={options.spec}
          itemColumns={options.itemColumns}
          value={formatInputBinding(options.expr)}
          placeholder="{{selectedOrder.F4201_DOCO}}"
          onChange={(value) => options.onChangeExpr(parseInputBinding(value))}
        />
      ) : null}
    </div>
  )
}

function normalizeToken(raw: string): string {
  return raw.toLowerCase().replaceAll(/[^a-z0-9]/g, '')
}

function matchDeclaredInputExpr(
  inputName: string,
  knownKeys: readonly KnownStateOption[],
  itemColumns?: readonly TableColumnSpec[],
): BindingExpr {
  const norm = normalizeToken(inputName)
  if (norm === '') {
    return ''
  }
  const colMatch = itemColumns?.find(
    (col) =>
      normalizeToken(col.key) === norm ||
      normalizeToken(col.label) === norm ||
      normalizeToken(col.key).endsWith(norm),
  )
  if (colMatch) {
    return { $item: colMatch.key }
  }
  const exactKey = knownKeys.find(
    (k) => normalizeToken(k.key) === norm || normalizeToken(k.label.split(' (')[0] ?? '') === norm,
  )
  if (exactKey) {
    return { $state: exactKey.key }
  }
  const partialKey = knownKeys.find((k) => {
    const nk = normalizeToken(k.key)
    return nk.length >= 4 && (norm.includes(nk) || nk.includes(norm))
  })
  return partialKey ? { $state: partialKey.key } : ''
}

function buildAutoFilledInputs(
  declaredInputs: readonly DeclaredOrchestrationInput[],
  existing: Readonly<Record<string, BindingExpr>>,
  knownKeys: readonly KnownStateOption[],
  itemColumns?: readonly TableColumnSpec[],
): Record<string, BindingExpr> {
  const next: Record<string, BindingExpr> = { ...existing }
  for (const inp of declaredInputs) {
    if (!(inp.name in next)) {
      next[inp.name] = matchDeclaredInputExpr(inp.name, knownKeys, itemColumns)
    }
  }
  return next
}

/** Reusable visual key/value input mapper for button actions and card auto-load lookups. */
export function renderOrchestrationInputsEditor(options: {
  readonly idPrefix: string
  readonly spec: StackSpec
  readonly inputs: Readonly<Record<string, BindingExpr>>
  readonly knownKeys: readonly KnownStateOption[]
  readonly itemColumns?: readonly TableColumnSpec[] | undefined
  readonly declaredInputs?: readonly DeclaredOrchestrationInput[] | undefined
  readonly heading?: string | undefined
  readonly onChange: (nextInputs: Readonly<Record<string, BindingExpr>>) => void
}): RemixNode {
  const { idPrefix, spec, inputs, knownKeys, itemColumns, declaredInputs, onChange } = options
  const heading = options.heading ?? 'Inputs sent to JDE'
  const entries = Object.entries(inputs)
  const missingDeclared = (declaredInputs ?? []).filter((inp) => !(inp.name in inputs))
  return (
    <div mix={inputsBox}>
      <div mix={inputsHeader}>
        <span mix={miniLabel}>{`${heading} (${entries.length})`}</span>
        <span mix={inputsAddWrap}>
          {missingDeclared.length > 0 ? (
            <Button
              size="sm"
              variant="ghost"
              onPress={() =>
                onChange(
                  buildAutoFilledInputs(declaredInputs ?? [], inputs, knownKeys, itemColumns),
                )
              }
            >
              {`Auto-fill (${missingDeclared.length})`}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              const name = `Input_${entries.length + 1}`
              const defaultItemCol = itemColumns?.[0]?.key
              const defaultKey = knownKeys[0]?.key
              let defaultExpr: BindingExpr = ''
              if (defaultItemCol !== undefined) {
                defaultExpr = { $item: defaultItemCol }
              } else if (defaultKey !== undefined) {
                defaultExpr = { $state: defaultKey }
              }
              onChange({ ...inputs, [name]: defaultExpr })
            }}
          >
            + Add input
          </Button>
        </span>
      </div>
      {entries.length === 0 ? (
        <p mix={[muted, tinyNote]}>
          No inputs connected yet. Click + Add input to send a field to JD Edwards.
        </p>
      ) : (
        entries.map(([inputName, expr]) =>
          renderInputRow({
            spec,
            stepIndex: idPrefix,
            inputName,
            expr,
            knownKeys,
            itemColumns,
            onRename: (nextName) => {
              const rebuilt = Object.fromEntries(
                entries.map(([k, v]) => [k === inputName ? nextName : k, v]),
              )
              onChange(rebuilt)
            },
            onChangeExpr: (nextExpr) => onChange({ ...inputs, [inputName]: nextExpr }),
            onRemove: () => {
              const rest = Object.fromEntries(entries.filter(([k]) => k !== inputName))
              onChange(rest)
            },
          }),
        )
      )}
    </div>
  )
}

function renderRepeatingGridInputs(options: {
  readonly idPrefix: string
  readonly step: Extract<StackAction, { type: 'callOrchestration' }>
  readonly env: InspectorEnv
  readonly knownKeys: readonly KnownStateOption[]
  readonly onReplace: (next: StackAction) => void
}): RemixNode {
  const { idPrefix, step, env, knownKeys, onReplace } = options
  const tableSources = collectSpecTableSources(env.spec)
  const currentRowsPath = step.repeatingRowsPath ?? ''
  const matchedColumns = tableSources.find((src) => src.rowsPath === currentRowsPath)?.columns ?? []
  const sourceOptions = [
    { value: '', label: 'Choose line-item table…' },
    ...tableSources.map((src) => ({ value: src.rowsPath, label: src.label })),
  ]
  if (currentRowsPath !== '' && !tableSources.some((src) => src.rowsPath === currentRowsPath)) {
    sourceOptions.push({ value: currentRowsPath, label: currentRowsPath })
  }
  return (
    <>
      {tableSources.length > 0 ? (
        <SelectField
          id={`insp-step-${idPrefix}-reprows`}
          label="Detail rows table"
          value={currentRowsPath}
          options={sourceOptions}
          hint="Rows from this table are sent together inside the repeating grid."
          onChange={(value) => onReplace({ ...step, repeatingRowsPath: value.trim() || undefined })}
        />
      ) : (
        <TextField
          id={`insp-step-${idPrefix}-reprows`}
          label="Detail rows source"
          value={currentRowsPath}
          placeholder="lines"
          hint="Saved list of detail rows to send inside the repeating grid."
          onChange={(value) => onReplace({ ...step, repeatingRowsPath: value.trim() || undefined })}
        />
      )}
      {renderOrchestrationInputsEditor({
        idPrefix: `${idPrefix}-rep`,
        spec: env.spec,
        inputs: step.repeatingInputs ?? {},
        knownKeys,
        itemColumns: matchedColumns,
        heading: 'Per-row grid inputs',
        onChange: (repeatingInputs) =>
          onReplace({
            ...step,
            repeatingInputs: Object.keys(repeatingInputs).length > 0 ? repeatingInputs : undefined,
          }),
      })}
      <div mix={repeatingLimitsRow}>
        <TextField
          id={`insp-step-${idPrefix}-maxrows`}
          label="Max rows cap (optional)"
          value={step.maxRows !== undefined ? String(step.maxRows) : ''}
          placeholder="16"
          onChange={(raw) => {
            const parsed = Number(raw.trim())
            onReplace({
              ...step,
              maxRows:
                raw.trim() !== '' && Number.isFinite(parsed) && parsed > 0
                  ? Math.round(parsed)
                  : undefined,
            })
          }}
        />
        <TextField
          id={`insp-step-${idPrefix}-maxbytes`}
          label="Max UTF-8 payload bytes"
          value={step.maxBytes !== undefined ? String(step.maxBytes) : ''}
          placeholder="16384"
          onChange={(raw) => {
            const parsed = Number(raw.trim())
            onReplace({
              ...step,
              maxBytes:
                raw.trim() !== '' && Number.isFinite(parsed) && parsed > 0
                  ? Math.round(parsed)
                  : undefined,
            })
          }}
        />
      </div>
    </>
  )
}

function renderOrchestrationStepEditor(options: {
  readonly idPrefix: string
  readonly step: Extract<StackAction, { type: 'callOrchestration' }>
  readonly env: InspectorEnv
  readonly knownKeys: readonly KnownStateOption[]
  readonly itemColumns?: readonly TableColumnSpec[] | undefined
  readonly allowOnSuccess: boolean
  readonly trigger: 'manual' | 'onChange'
  readonly onReplace: (next: StackAction) => void
}): RemixNode {
  const { idPrefix, step, env, knownKeys, itemColumns, allowOnSuccess, onReplace } = options
  const orchEntries = Object.entries(env.spec.orchestrations).filter(
    ([key, b]) => options.trigger !== 'onChange' || b.mode === 'query' || key === step.binding,
  )
  const orchOptions = orchEntries.map(([key, b]) => ({
    value: key,
    label: `${b.label} (${b.name})`,
  }))

  return (
    <div mix={stepBody}>
      <SelectField
        id={`insp-step-${idPrefix}-orch`}
        label="JD Edwards orchestration"
        value={step.binding}
        options={orchOptions}
        onChange={(bindingKey) => {
          const nextBinding = env.spec.orchestrations[bindingKey]
          const shouldAutoFill =
            Object.keys(step.inputs).length === 0 && (nextBinding?.declaredInputs?.length ?? 0) > 0
          const nextInputs = shouldAutoFill
            ? buildAutoFilledInputs(nextBinding?.declaredInputs ?? [], {}, knownKeys, itemColumns)
            : step.inputs
          onReplace({ ...step, binding: bindingKey, inputs: nextInputs })
        }}
      />
      <TextField
        id={`insp-step-${idPrefix}-target`}
        label="Save results as"
        value={step.targetStateKey ?? ''}
        placeholder="orders"
        hint="Tables and summary blocks use this name to show the returned rows."
        onChange={(value) => onReplace({ ...step, targetStateKey: value.trim() || undefined })}
      />
      {renderOrchestrationInputsEditor({
        idPrefix,
        spec: env.spec,
        inputs: step.inputs,
        knownKeys,
        itemColumns,
        declaredInputs: env.spec.orchestrations[step.binding]?.declaredInputs,
        onChange: (inputs) => onReplace({ ...step, inputs }),
      })}
      {env.spec.orchestrations[step.binding]?.inputFormat === 'repeating'
        ? renderRepeatingGridInputs({ idPrefix, step, env, knownKeys, onReplace })
        : null}
      {allowOnSuccess ? (
        <div mix={onSuccessBox}>
          {step.onSuccess && step.onSuccess.length > 0 ? (
            renderStepsListEditor({
              idPrefix: `${idPrefix}-ok`,
              heading: 'After this succeeds',
              emptyText: 'Add follow-up steps.',
              steps: step.onSuccess,
              env,
              itemColumns,
              allowOnSuccess: false,
              trigger: options.trigger,
              onChange: (next) =>
                onReplace({ ...step, onSuccess: next.length > 0 ? next : undefined }),
            })
          ) : (
            <Button
              size="sm"
              variant="ghost"
              onPress={() => {
                const firstCard = env.spec.cards[0]
                const seed: StackAction = firstCard
                  ? { type: 'navigate', cardId: firstCard.id }
                  : { type: 'closeDrawer' }
                onReplace({ ...step, onSuccess: [seed] })
              }}
            >
              + Add follow-up step on success
            </Button>
          )}
        </div>
      ) : null}
      <Button
        size="sm"
        variant="ghost"
        onPress={() => env.onSelect({ kind: 'orchestration', key: step.binding })}
      >
        Edit orchestration settings →
      </Button>
    </div>
  )
}

function renderSetStateStepEditor(
  idPrefix: string,
  step: Extract<StackAction, { type: 'setState' }>,
  env: InspectorEnv,
  itemColumns: readonly TableColumnSpec[] | undefined,
  onReplace: (next: StackAction) => void,
): RemixNode {
  return (
    <div mix={stepBody}>
      <TextField
        id={`insp-step-${idPrefix}-key`}
        label="Save value as"
        value={step.key}
        onChange={(key) => onReplace({ ...step, key: key.trim() || step.key })}
      />
      <TemplateField
        id={`insp-step-${idPrefix}-val`}
        label="Value"
        spec={env.spec}
        itemColumns={itemColumns}
        previewState={env.previewState}
        value={formatInputBinding(step.value)}
        placeholder="Type {{ to bind a variable or enter a fixed value"
        onChange={(value) => onReplace({ ...step, value: parseInputBinding(value) })}
      />
    </div>
  )
}

function renderNavigateStepEditor(
  idPrefix: string,
  step: Extract<StackAction, { type: 'navigate' }>,
  env: InspectorEnv,
  onReplace: (next: StackAction) => void,
): RemixNode {
  return (
    <div mix={stepBody}>
      <SelectField
        id={`insp-step-${idPrefix}-card`}
        label="Destination card"
        value={step.cardId}
        options={env.spec.cards.map((c) => ({ value: c.id, label: c.title }))}
        onChange={(cardId) => onReplace({ ...step, cardId })}
      />
      <SelectField
        id={`insp-step-${idPrefix}-pres`}
        label="Open as"
        value={step.presentation ?? 'card'}
        options={[
          { value: 'card', label: 'Full card', icon: 'layout' },
          { value: 'drawer', label: 'Slide-over detail drawer', icon: 'panelRight' },
        ]}
        onChange={(value) =>
          onReplace({
            type: 'navigate',
            cardId: step.cardId,
            presentation: value === 'drawer' ? 'drawer' : undefined,
          })
        }
      />
    </div>
  )
}

function renderMessagingStepEditor(
  idPrefix: string,
  step: Extract<StackAction, { type: 'sendE1Email' | 'sendE1MeetingInvite' }>,
  onReplace: (next: StackAction) => void,
): RemixNode {
  const titleText = typeof step.formTitle === 'string' ? step.formTitle : ''
  const urlText = typeof step.parameterizedURL === 'string' ? step.parameterizedURL : ''
  const recipientsText = typeof step.recipients === 'string' ? step.recipients : ''
  return (
    <div mix={css({ display: 'grid', gap: '8px' })}>
      <TextField
        id={`${idPrefix}-msg-title`}
        label="Form / Subject Title"
        value={titleText}
        placeholder="Sales Order Hold Review"
        onChange={(val) => onReplace({ ...step, formTitle: val })}
      />
      <TextField
        id={`${idPrefix}-msg-url`}
        label="EnterpriseOne Parameterized URL"
        value={urlText}
        placeholder="https://jde.example/jde/E1Menu.maf?…"
        onChange={(val) => onReplace({ ...step, parameterizedURL: val })}
      />
      <TextField
        id={`${idPrefix}-msg-recipients`}
        label="Recipients (optional)"
        value={recipientsText}
        placeholder="buyer@example.com"
        onChange={(val) => onReplace({ ...step, recipients: val.trim() || undefined })}
      />
    </div>
  )
}

function renderShellStepEditor(
  idPrefix: string,
  step: Extract<
    StackAction,
    {
      type:
        | 'openE1Ube'
        | 'openFastPath'
        | 'openMessageCenter'
        | 'sendE1Email'
        | 'sendE1MeetingInvite'
    }
  >,
  onReplace: (next: StackAction) => void,
): RemixNode {
  if (step.type === 'sendE1Email' || step.type === 'sendE1MeetingInvite') {
    return renderMessagingStepEditor(idPrefix, step, onReplace)
  }
  if (step.type === 'openE1Ube') {
    return (
      <div mix={css({ display: 'grid', gap: '8px', gridTemplateColumns: '1fr 1fr' })}>
        <TextField
          id={`${idPrefix}-ube-id`}
          label="Batch Report (UBE ID)"
          value={step.ubeId}
          placeholder="R014021"
          onChange={(val) => onReplace({ ...step, ubeId: val })}
        />
        <TextField
          id={`${idPrefix}-ube-ver`}
          label="Version (optional)"
          value={step.version ?? ''}
          placeholder="XJDE0001"
          onChange={(val) => onReplace({ ...step, version: val.trim() || undefined })}
        />
      </div>
    )
  }
  if (step.type === 'openFastPath') {
    return (
      <TextField
        id={`${idPrefix}-fastpath`}
        label="EnterpriseOne Fast Path"
        value={step.command}
        placeholder="WSJ"
        onChange={(val) => onReplace({ ...step, command: val })}
      />
    )
  }
  return (
    <p mix={[muted, tinyNote]}>
      Opens the signed-in user&apos;s JD Edwards Work Center / Message Center.
    </p>
  )
}

function renderSimpleStepBody(
  step: SimpleStackAction,
  idPrefix: string,
  onReplace: (next: StackAction) => void,
): RemixNode {
  if (step.type === 'runUbe') {
    return renderRunUbeStepEditor(idPrefix, step, onReplace)
  }
  if (step.type === 'closeDrawer') {
    return <p mix={[muted, tinyNote]}>Closes the open slide-over detail drawer.</p>
  }
  if (step.type === 'printLabel') {
    const kindLabel = step.format === 'zpl' ? 'Zebra ZPL label' : 'JDE report label'
    return <p mix={[muted, tinyNote]}>{`Prints ${kindLabel} "${step.label}".`}</p>
  }
  if (step.type === 'resetState') {
    return (
      <p mix={[muted, tinyNote]}>Clears entered form values and results back to their defaults.</p>
    )
  }
  return <p mix={[muted, tinyNote]}>{stepTitle(step)}</p>
}

function renderRunUbeStepEditor(
  idPrefix: string,
  step: Extract<StackAction, { type: 'runUbe' }>,
  onReplace: (next: StackAction) => void,
): RemixNode {
  return (
    <div mix={stepBody}>
      <TextField
        id={`insp-step-${idPrefix}-ube`}
        label="UBE report ID"
        value={step.reportName}
        placeholder="R42565"
        onChange={(reportName) =>
          onReplace({ ...step, reportName: reportName.trim().toUpperCase() })
        }
      />
      <TextField
        id={`insp-step-${idPrefix}-ube-ver`}
        label="UBE version"
        value={step.reportVersion}
        placeholder="XJDE0001"
        onChange={(reportVersion) =>
          onReplace({ ...step, reportVersion: reportVersion.trim().toUpperCase() })
        }
      />
      <TextField
        id={`insp-step-${idPrefix}-ube-target`}
        label="Save job status to field (optional)"
        value={step.targetStateKey ?? ''}
        placeholder="lastUbeJob"
        onChange={(v) => onReplace({ ...step, targetStateKey: v.trim() || undefined })}
      />
      <SwitchField
        id={`insp-step-${idPrefix}-ube-pdf`}
        label="Download and preview PDF when finished"
        checked={step.downloadPdf === true}
        onChange={(downloadPdf) => onReplace({ ...step, downloadPdf: downloadPdf || undefined })}
      />
    </div>
  )
}

function renderRunTransactionStepEditor(
  idPrefix: string,
  step: Extract<StackAction, { type: 'runTransaction' }>,
  env: InspectorEnv,
  onReplace: (next: StackAction) => void,
): RemixNode {
  const txs = Object.entries(env.spec.transactions ?? {})
  return (
    <div mix={stepBody}>
      <SelectField
        id={`insp-step-${idPrefix}-tx`}
        label="Durable transaction (Saga)"
        value={step.transactionId}
        options={txs.map(([id, tx]) => ({ value: id, label: tx.label }))}
        onChange={(transactionId) => onReplace({ ...step, transactionId })}
      />
      <SwitchField
        id={`insp-step-${idPrefix}-tx-confirm`}
        label="Ask for confirmation before running"
        checked={step.confirm === true}
        onChange={(confirm) => onReplace({ ...step, confirm: confirm || undefined })}
      />
    </div>
  )
}

function renderRunScriptStepEditor(
  idPrefix: string,
  step: Extract<StackAction, { type: 'runScript' }>,
  env: InspectorEnv,
  trigger: 'manual' | 'onChange',
  onReplace: (next: StackAction) => void,
): RemixNode {
  const scripts = Object.entries(env.spec.scripts ?? {}).filter(
    ([id, s]) => trigger !== 'onChange' || s.mutates !== true || id === step.scriptId,
  )
  return (
    <div mix={stepBody}>
      <SelectField
        id={`insp-step-${idPrefix}-script`}
        label="Custom script"
        value={step.scriptId}
        options={scripts.map(([id, s]) => ({ value: id, label: s.label }))}
        onChange={(scriptId) => onReplace({ type: 'runScript', scriptId })}
      />
      <Button
        size="sm"
        variant="ghost"
        onPress={() => env.onSelect({ kind: 'script', scriptId: step.scriptId })}
      >
        Edit script →
      </Button>
    </div>
  )
}

type SimpleStackAction = Extract<
  StackAction,
  {
    type: 'closeDrawer' | 'printLabel' | 'resetState' | 'runUbe'
  }
>

const SIMPLE_STEP_TYPES = new Set<StackAction['type']>([
  'closeDrawer',
  'printLabel',
  'resetState',
  'runUbe',
])

function isSimpleStep(step: StackAction): step is SimpleStackAction {
  return SIMPLE_STEP_TYPES.has(step.type)
}

const WAVE_FLOW_STEP_TYPES = new Set<StackAction['type']>([
  'collection',
  'scanMatch',
  'if',
  'assert',
  'confirm',
  'feedback',
  'focusField',
  'freshnessCheck',
])

function isWaveFlowStep(step: StackAction): step is WaveFlowAction {
  return WAVE_FLOW_STEP_TYPES.has(step.type)
}

function renderWriteTagStepEditor(
  idPrefix: string,
  step: Extract<StackAction, { type: 'writeTag' }>,
  env: InspectorEnv,
  itemColumns: readonly TableColumnSpec[] | undefined,
  onReplace: (next: StackAction) => void,
): RemixNode {
  const writableTags = Object.entries(env.spec.tags ?? {}).filter(
    ([, tagSpec]) => tagSpec.mode === 'write',
  )
  return (
    <div mix={stepBody}>
      {writableTags.length > 0 ? (
        <SelectField
          id={`${idPrefix}-tag`}
          label="PLC tag to write"
          value={step.tag}
          options={writableTags.map(([key, tagSpec]) => ({
            value: key,
            label: `${tagSpec.label} (${key})`,
          }))}
          onChange={(tag) => onReplace({ ...step, tag })}
        />
      ) : (
        <TextField
          id={`${idPrefix}-tag`}
          label="PLC tag key"
          value={step.tag}
          placeholder="completeAck"
          onChange={(tag) => onReplace({ ...step, tag: tag.trim() })}
        />
      )}
      <TemplateField
        id={`${idPrefix}-val`}
        label="Value to write"
        spec={env.spec}
        itemColumns={itemColumns}
        previewState={env.previewState}
        value={formatInputBinding(step.value)}
        placeholder="Type {{ to bind a variable or enter a fixed value"
        onChange={(value) => onReplace({ ...step, value: parseInputBinding(value) })}
      />
      <SwitchField
        id={`${idPrefix}-confirm`}
        label="Ask operator to confirm before writing PLC tag"
        checked={step.confirm === true}
        onChange={(confirm) => onReplace({ ...step, confirm: confirm || undefined })}
      />
    </div>
  )
}

const SHELL_STEP_TYPES: ReadonlySet<string> = new Set([
  'openE1Ube',
  'openFastPath',
  'openMessageCenter',
  'sendE1Email',
  'sendE1MeetingInvite',
])

function isShellStep(step: StackAction): step is Extract<
  StackAction,
  {
    type: 'openE1Ube' | 'openFastPath' | 'openMessageCenter' | 'sendE1Email' | 'sendE1MeetingInvite'
  }
> {
  return SHELL_STEP_TYPES.has(step.type)
}

function renderStepBody(options: {
  readonly idPrefix: string
  readonly step: StackAction
  readonly env: InspectorEnv
  readonly knownKeys: readonly KnownStateOption[]
  readonly itemColumns?: readonly TableColumnSpec[] | undefined
  readonly allowOnSuccess: boolean
  readonly trigger: 'manual' | 'onChange'
  readonly onReplace: (next: StackAction) => void
}): RemixNode {
  const { idPrefix, step, env, knownKeys, itemColumns, allowOnSuccess, onReplace } = options
  if (isSimpleStep(step)) {
    return renderSimpleStepBody(step, idPrefix, onReplace)
  }
  if (isWaveFlowStep(step)) {
    return renderWaveFlowStepEditor({ idPrefix, step, env, itemColumns, onReplace })
  }
  if (isShellStep(step)) {
    return renderShellStepEditor(idPrefix, step, onReplace)
  }
  switch (step.type) {
    case 'callOrchestration':
      return renderOrchestrationStepEditor({
        idPrefix,
        step,
        env,
        knownKeys,
        itemColumns,
        allowOnSuccess,
        trigger: options.trigger,
        onReplace,
      })
    case 'navigate':
      return renderNavigateStepEditor(idPrefix, step, env, onReplace)
    case 'runScript':
      return renderRunScriptStepEditor(idPrefix, step, env, options.trigger, onReplace)
    case 'setState':
      return renderSetStateStepEditor(idPrefix, step, env, itemColumns, onReplace)
    case 'openE1App':
      return renderOpenE1AppStepEditor({ idPrefix, step, env, knownKeys, itemColumns, onReplace })
    case 'writeTag':
      return renderWriteTagStepEditor(idPrefix, step, env, itemColumns, onReplace)
    case 'runTransaction':
      return renderRunTransactionStepEditor(idPrefix, step, env, onReplace)
    default:
      return assertNever(step)
  }
}

interface E1AppPreset {
  readonly id: string
  readonly label: string
  readonly appId: string
  readonly formId: string
  readonly version: string
}

const COMMON_E1_APP_PRESETS: readonly E1AppPreset[] = [
  {
    id: 'P4210:W4210E',
    label: 'Sales Order Entry (P4210)',
    appId: 'P4210',
    formId: 'W4210E',
    version: 'ZJDE0001',
  },
  {
    id: 'P4310:W4310A',
    label: 'Purchase Order Entry (P4310)',
    appId: 'P4310',
    formId: 'W4310A',
    version: 'ZJDE0001',
  },
  {
    id: 'P43081:W43081A',
    label: 'Purchase Order Approvals (P43081)',
    appId: 'P43081',
    formId: 'W43081A',
    version: 'ZJDE0001',
  },
  {
    id: 'P01012:W01012B',
    label: 'Address Book Revisions (P01012)',
    appId: 'P01012',
    formId: 'W01012B',
    version: 'ZJDE0001',
  },
  {
    id: 'P41202:W41202A',
    label: 'Item Availability (P41202)',
    appId: 'P41202',
    formId: 'W41202A',
    version: 'ZJDE0001',
  },
  {
    id: 'P4101:W4101E',
    label: 'Item Master (P4101)',
    appId: 'P4101',
    formId: 'W4101E',
    version: 'ZJDE0001',
  },
  {
    id: 'P48013:W48013A',
    label: 'Work Order Entry (P48013)',
    appId: 'P48013',
    formId: 'W48013A',
    version: 'ZJDE0001',
  },
  {
    id: 'P03B2002:W03B2002A',
    label: 'Customer Ledger Inquiry (P03B2002)',
    appId: 'P03B2002',
    formId: 'W03B2002A',
    version: 'ZJDE0001',
  },
  {
    id: 'P0411:W0411G',
    label: 'Voucher Entry / Inquiry (P0411)',
    appId: 'P0411',
    formId: 'W0411G',
    version: 'ZJDE0001',
  },
]

function formatAdhocQueryValue(
  raw: string | Readonly<Record<string, unknown>> | undefined,
): string {
  if (typeof raw === 'string') {
    return raw
  }
  return raw !== undefined ? JSON.stringify(raw) : ''
}

function renderOpenE1AppStepEditor(options: {
  readonly idPrefix: string
  readonly step: Extract<StackAction, { type: 'openE1App' }>
  readonly env: InspectorEnv
  readonly knownKeys: readonly KnownStateOption[]
  readonly itemColumns?: readonly TableColumnSpec[] | undefined
  readonly onReplace: (next: StackAction) => void
}): RemixNode {
  const { idPrefix, step, env, knownKeys, itemColumns, onReplace } = options
  const matchedPreset = COMMON_E1_APP_PRESETS.find(
    (p) => p.appId === step.appId && p.formId === step.formId,
  )
  return (
    <div mix={stepBody}>
      <SelectField
        id={`insp-step-${idPrefix}-preset`}
        label="Common JD Edwards app"
        value={matchedPreset?.id ?? ''}
        options={[
          { value: '', label: 'Custom application / form ID…' },
          ...COMMON_E1_APP_PRESETS.map((p) => ({ value: p.id, label: p.label })),
        ]}
        onChange={(presetId) => {
          const picked = COMMON_E1_APP_PRESETS.find((p) => p.id === presetId)
          if (picked) {
            onReplace({
              ...step,
              appId: picked.appId,
              formId: picked.formId,
              version: step.version || picked.version,
            })
          }
        }}
      />
      <TextField
        id={`insp-step-${idPrefix}-appid`}
        label="Application ID"
        value={step.appId}
        placeholder="P4210"
        onChange={(value) => onReplace({ ...step, appId: value.trim().toUpperCase() })}
      />
      <TextField
        id={`insp-step-${idPrefix}-formid`}
        label="Form ID"
        value={step.formId}
        placeholder="W4210E"
        onChange={(value) => onReplace({ ...step, formId: value.trim().toUpperCase() })}
      />
      <TextField
        id={`insp-step-${idPrefix}-ver`}
        label="Version (optional)"
        value={step.version ?? ''}
        placeholder="ZJDE0001"
        onChange={(value) =>
          onReplace({ ...step, version: value.trim().toUpperCase() || undefined })
        }
      />
      <TextField
        id={`insp-step-${idPrefix}-queryid`}
        label="Saved Query UDO (optional)"
        value={step.queryId ?? ''}
        placeholder="QRY_OPEN_ORDERS"
        onChange={(value) => onReplace({ ...step, queryId: value.trim() || undefined })}
      />
      <TextField
        id={`insp-step-${idPrefix}-wlid`}
        label="Watchlist ID (optional)"
        value={step.watchlistId ?? ''}
        placeholder="WL_HELD_ORDERS"
        onChange={(value) => onReplace({ ...step, watchlistId: value.trim() || undefined })}
      />
      <TextField
        id={`insp-step-${idPrefix}-adhoc`}
        label="Ad-Hoc Query JSON (optional)"
        value={formatAdhocQueryValue(step.adhocQueryJSON)}
        placeholder='{"matchType":"MATCH_ALL","condition":[]}'
        onChange={(value) => onReplace({ ...step, adhocQueryJSON: value.trim() || undefined })}
      />
      {renderOrchestrationInputsEditor({
        idPrefix: `${idPrefix}-params`,
        spec: env.spec,
        inputs: step.params ?? {},
        knownKeys,
        itemColumns,
        heading: 'Form parameters',
        onChange: (params) =>
          onReplace({
            ...step,
            params: Object.keys(params).length > 0 ? params : undefined,
          }),
      })}
    </div>
  )
}

const STEP_TITLE_BUILDERS: {
  readonly [K in StackAction['type']]: (step: Extract<StackAction, { type: K }>) => string
} = {
  callOrchestration: () => 'Run JD Edwards orchestration',
  closeDrawer: () => 'Close detail drawer',
  runScript: () => 'Run custom script',
  setState: () => 'Save a value',
  openMessageCenter: () => 'Open Work Center',
  sendE1Email: () => 'Send E1 email',
  sendE1MeetingInvite: () => 'Send E1 meeting invite (.ics)',
  resetState: () => 'Clear form',
  navigate: (step) => (step.presentation === 'drawer' ? 'Open detail drawer' : 'Go to card'),
  openE1App: (step) => `Open E1 app ${step.appId}`,
  openE1Ube: (step) => `Run UBE ${step.ubeId}`,
  openFastPath: (step) => `Fast Path ${step.command}`,
  printLabel: (step) => `Print label (${step.label})`,
  runUbe: (step) => `Run UBE ${step.reportName} (${step.reportVersion})`,
  writeTag: (step) => `Write PLC tag (${step.tag})`,
  runTransaction: (step) => `Run transaction (${step.transactionId})`,
  collection: (step) => `Update list "${step.target}" (${step.op})`,
  scanMatch: (step) => `Match scan against "${step.rowsPath}"`,
  if: () => 'Conditional branch (if / then / else)',
  assert: (step) => (step.severity === 'warn' ? 'Warn check' : 'Assert condition'),
  confirm: () => 'Ask operator to confirm',
  feedback: (step) => `Operator feedback (${step.tone})`,
  focusField: (step) => `Focus field "${step.fieldId ?? step.stateKey ?? ''}"`,
  freshnessCheck: (step) => `Verify live freshness (${step.binding})`,
}

function stepTitle(step: StackAction): string {
  const builder = STEP_TITLE_BUILDERS[step.type] as (value: StackAction) => string
  return builder(step)
}

function swapSteps(steps: readonly StackAction[], from: number, to: number): StackAction[] {
  const next = [...steps]
  const a = next[from]
  const b = next[to]
  if (a !== undefined && b !== undefined) {
    next[from] = b
    next[to] = a
  }
  return next
}

function renderWaveFlowAddButtons(
  firstOrch: string | undefined,
  appendStep: (step: StackAction) => void,
): RemixNode {
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        onPress={() =>
          appendStep({
            type: 'collection',
            op: 'upsert',
            target: 'stagedLines',
            identity: ['line'],
            onDuplicate: 'merge',
          })
        }
      >
        + Update list
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onPress={() =>
          appendStep({
            type: 'scanMatch',
            rowsPath: 'openLines',
            keys: ['item'],
            pick: 'first',
          })
        }
      >
        + Match scan
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onPress={() =>
          appendStep({
            type: 'assert',
            when: { op: 'nonEmpty', value: { $state: 'stagedLines' } },
            message: 'Stage at least one row before submitting.',
          })
        }
      >
        + Assert
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onPress={() =>
          appendStep({
            type: 'feedback',
            tone: 'success',
            message: 'Done',
          })
        }
      >
        + Feedback
      </Button>
      {firstOrch !== undefined ? (
        <Button
          size="sm"
          variant="ghost"
          onPress={() =>
            appendStep({
              type: 'freshnessCheck',
              binding: firstOrch,
              inputs: {},
              stagedRowsPath: 'stagedLines',
              keys: ['line'],
            })
          }
        >
          + Freshness check
        </Button>
      ) : null}
    </>
  )
}

const E1_MSG_BASE = {
  formTitle: 'EnterpriseOne Review',
  parameterizedURL: '',
  showParameterizedURL: true,
} as const
const MUTATING_HOST_ADD_STEPS: readonly (readonly [string, StackAction])[] = [
  ['+ Run UBE', { type: 'openE1Ube', ubeId: 'R014021', version: 'XJDE0001', syncRecent: true }],
  ['+ E1 Email', { type: 'sendE1Email', ...E1_MSG_BASE, mailtoInNewWindow: true }],
  ['+ E1 Invite', { type: 'sendE1MeetingInvite', ...E1_MSG_BASE }],
]

function renderAddStepToolbar(options: {
  readonly env: InspectorEnv
  readonly knownKeys: readonly KnownStateOption[]
  readonly itemColumns?: readonly TableColumnSpec[] | undefined
  readonly trigger: 'manual' | 'onChange'
  readonly appendStep: (step: StackAction) => void
}): RemixNode {
  const { env, knownKeys, itemColumns, appendStep } = options
  const readOnly = options.trigger === 'onChange'
  const firstOrch = Object.entries(env.spec.orchestrations).find(
    ([, b]) => !readOnly || b.mode === 'query',
  )?.[0]
  const firstCard = env.spec.cards[0]
  const firstScript = Object.entries(env.spec.scripts ?? {}).find(
    ([, s]) => !readOnly || s.mutates !== true,
  )?.[0]
  return (
    <div mix={addStepRow}>
      {firstOrch !== undefined ? (
        <Button
          size="sm"
          variant="secondary"
          onPress={() => {
            const firstBinding = env.spec.orchestrations[firstOrch]
            const autoInputs =
              firstBinding?.declaredInputs && firstBinding.declaredInputs.length > 0
                ? buildAutoFilledInputs(firstBinding.declaredInputs, {}, knownKeys, itemColumns)
                : {}
            appendStep({
              type: 'callOrchestration',
              binding: firstOrch,
              inputs: autoInputs,
              targetStateKey: `${firstOrch}Result`,
            })
          }}
        >
          + Run orchestration
        </Button>
      ) : null}
      {firstCard !== undefined ? (
        <Button
          size="sm"
          variant="secondary"
          onPress={() => appendStep({ type: 'navigate', cardId: firstCard.id })}
        >
          + Go to card
        </Button>
      ) : null}
      {firstScript !== undefined ? (
        <Button
          size="sm"
          variant="secondary"
          onPress={() => appendStep({ type: 'runScript', scriptId: firstScript })}
        >
          + Run script
        </Button>
      ) : null}
      <Button
        size="sm"
        variant="ghost"
        onPress={() =>
          appendStep({ type: 'openE1App', appId: 'P4210', formId: 'W4210E', version: 'ZJDE0001' })
        }
      >
        + Open E1 app
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onPress={() => appendStep({ type: 'openFastPath', command: 'WSJ' })}
      >
        + Fast Path
      </Button>
      <Button size="sm" variant="ghost" onPress={() => appendStep({ type: 'openMessageCenter' })}>
        + Work Center
      </Button>
      {!readOnly &&
        MUTATING_HOST_ADD_STEPS.map(([label, step]) => (
          <Button key={label} size="sm" variant="ghost" onPress={() => appendStep(step)}>
            {label}
          </Button>
        ))}
      <Button
        size="sm"
        variant="ghost"
        onPress={() => appendStep({ type: 'setState', key: 'note', value: '' })}
      >
        + Save value
      </Button>
      {renderWaveFlowAddButtons(firstOrch, appendStep)}
      <Button size="sm" variant="ghost" onPress={() => appendStep({ type: 'closeDrawer' })}>
        + Close drawer
      </Button>
      <Button size="sm" variant="ghost" onPress={() => appendStep({ type: 'resetState' })}>
        + Clear form
      </Button>
    </div>
  )
}

/** Reusable ordered action-steps editor supporting reordering, `onSuccess`, drawers, and `setState`. */
export function renderStepsListEditor(options: StepsListEditorOptions): RemixNode {
  const { idPrefix, heading, emptyText, steps, env, itemColumns, onChange } = options
  const allowOnSuccess = options.allowOnSuccess ?? true
  const trigger = options.trigger ?? 'manual'
  const knownKeys = collectKnownStateKeys(env.spec)
  const appendStep = (step: StackAction) => onChange([...steps, step])

  return (
    <div mix={pipelineBox}>
      <span mix={sectionLabel}>{`${heading} (${steps.length})`}</span>
      {steps.length === 0 ? (
        <p mix={[muted, tinyNote]}>{emptyText}</p>
      ) : (
        steps.map((step, index) => (
          <div key={`${step.type}-${index}`} mix={stepCard}>
            <div mix={stepCardHeader}>
              <strong mix={stepHeading}>{`${index + 1}. ${stepTitle(step)}`}</strong>
              <div mix={stepHeaderBtns}>
                <Tooltip label="Move step up">
                  <button
                    type="button"
                    aria-label={`Move step ${index + 1} up`}
                    disabled={index === 0}
                    mix={[
                      iconUtilBtn,
                      on('click', () => onChange(swapSteps(steps, index, index - 1))),
                    ]}
                  >
                    <Icon name="arrowUp" size={13} />
                  </button>
                </Tooltip>
                <Tooltip label="Move step down">
                  <button
                    type="button"
                    aria-label={`Move step ${index + 1} down`}
                    disabled={index === steps.length - 1}
                    mix={[
                      iconUtilBtn,
                      on('click', () => onChange(swapSteps(steps, index, index + 1))),
                    ]}
                  >
                    <Icon name="arrowDown" size={13} />
                  </button>
                </Tooltip>
                <Tooltip label="Remove step" align="end">
                  <button
                    type="button"
                    aria-label={`Remove step ${index + 1}`}
                    mix={[
                      iconRemoveBtn,
                      on('click', () => onChange(steps.filter((_, i) => i !== index))),
                    ]}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </Tooltip>
              </div>
            </div>
            {renderStepBody({
              idPrefix: idPrefix ? `${idPrefix}-${index}` : String(index),
              step,
              env,
              knownKeys,
              itemColumns,
              allowOnSuccess,
              trigger,
              onReplace: (next) =>
                onChange(steps.map((existing, i) => (i === index ? next : existing))),
            })}
          </div>
        ))
      )}
      {renderAddStepToolbar({ env, knownKeys, itemColumns, trigger, appendStep })}
    </div>
  )
}

/** Visual action pipeline editor for buttons: wire JDE inputs/outputs, `onSuccess`, drawers, and scripts. */
export function renderActionStepsEditor(props: ActionStepEditorProps): RemixNode {
  const { cardId, blockId, button, env } = props
  return renderStepsListEditor({
    idPrefix: '',
    heading: 'Actions when clicked',
    emptyText: 'No actions yet. Add an orchestration or card navigation step below.',
    steps: button.actions,
    env,
    allowOnSuccess: true,
    onChange: (actions) =>
      env.onPatch({
        op: 'updateActionButton',
        cardId,
        blockId,
        buttonId: button.id,
        patch: { actions },
      }),
  })
}

const pipelineBox = css({ display: 'grid', gap: '10px', minWidth: 0 })
const sectionLabel = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
const stepCard = css({
  display: 'grid',
  gap: '10px',
  padding: '10px 12px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
const stepCardHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const stepHeaderBtns = css({ display: 'inline-flex', alignItems: 'center', gap: '2px' })
const stepHeading = css({ fontSize: typeScale.xs, color: color.text })
const stepBody = css({ display: 'grid', gap: '8px', minWidth: 0 })
const onSuccessBox = css({
  paddingTop: '8px',
  borderTop: `1px dashed ${color.borderStrong}`,
})
const inputsBox = css({
  display: 'grid',
  gap: '8px',
  paddingTop: '6px',
  borderTop: `1px solid ${color.border}`,
})
const inputsHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
})
const inputsAddWrap = css({ flexShrink: 0, whiteSpace: 'nowrap' })
const miniLabel = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.textSecondary,
  whiteSpace: 'nowrap',
})
const inputRowCard = css({
  display: 'grid',
  gap: '6px',
  padding: '8px',
  borderRadius: '4px',
  background: color.surface,
  border: `1px solid ${color.border}`,
})
const inputRowTop = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  alignItems: 'end',
  gap: '6px',
})
const tinyNote = css({ margin: 0, fontSize: typeScale.xs, lineHeight: 1.4 })
const addStepRow = css({ display: 'flex', flexWrap: 'wrap', gap: '6px' })
const iconUtilBtn = css({
  appearance: 'none',
  margin: 0,
  padding: 0,
  width: '24px',
  height: '24px',
  borderRadius: '4px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  '&:hover:not(:disabled)': { background: color.surface, color: color.text },
  '&:disabled': { opacity: 0.35, cursor: 'not-allowed' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const iconRemoveBtn = css({
  appearance: 'none',
  margin: 0,
  padding: 0,
  width: '26px',
  height: '26px',
  borderRadius: '6px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  flexShrink: 0,
  transition: 'background-color 120ms ease, color 120ms ease',
  '&:hover': { background: color.dangerTint, color: color.dangerText },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const repeatingLimitsRow = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: '8px',
})
