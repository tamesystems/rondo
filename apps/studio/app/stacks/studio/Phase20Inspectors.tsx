import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  exportJdeApprovalWorkflowBlueprint,
  type ApprovalPolicySpec,
  type ApprovalTierSpec,
  type BindingExpr,
  type ResourceSpec,
  type SignalBindingSpec,
  type StackPatch,
  type StackSpec,
  type TransactionSpec,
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
  typeScale,
} from '@tamesystems/rondo-ui'

import { formatInputBinding, parseInputBinding } from './ActionStepEditor.tsx'
import { BindDataPicker } from './BindDataPicker.tsx'
import { renderPredicateRuleEditor } from './InspectorControls.tsx'
import { TemplateField } from './TemplateField.tsx'

function queryBindingOptions(
  spec: StackSpec,
): readonly { readonly value: string; readonly label: string }[] {
  return Object.entries(spec.orchestrations)
    .filter(([, b]) => b.mode === 'query')
    .map(([key, b]) => ({ value: key, label: `${b.label} (${b.name})` }))
}

function allBindingOptions(
  spec: StackSpec,
): readonly { readonly value: string; readonly label: string }[] {
  return Object.entries(spec.orchestrations).map(([key, b]) => ({
    value: key,
    label: `${b.label} (${b.mode})`,
  }))
}

function mutationBindingOptions(
  spec: StackSpec,
): readonly { readonly value: string; readonly label: string }[] {
  return Object.entries(spec.orchestrations)
    .filter(([, b]) => b.mode === 'mutation')
    .map(([key, b]) => ({ value: key, label: `${b.label} (${b.name})` }))
}

function renderResourceParamsEditor(options: {
  readonly spec: StackSpec
  readonly resKey: string
  readonly params: Readonly<Record<string, BindingExpr>> | undefined
  readonly onChange: (next: Readonly<Record<string, BindingExpr>> | undefined) => void
}): RemixNode {
  const entries = Object.entries(options.params ?? {})
  const update = (next: Record<string, BindingExpr>) => {
    options.onChange(Object.keys(next).length > 0 ? next : undefined)
  }
  return (
    <div mix={inlineList}>
      <div mix={headerRow}>
        <span mix={subLabel}>{`Reactive inputs (${entries.length})`}</span>
        <Button
          size="sm"
          variant="ghost"
          onPress={() => {
            const nextKey = `param${entries.length + 1}`
            update({ ...options.params, [nextKey]: '' })
          }}
        >
          <Icon name="plus" size={12} />
          Add input
        </Button>
      </div>
      {entries.map(([pKey, expr], idx) => (
        <div key={`${pKey}-${idx}`} mix={nestedRowCard}>
          <div mix={headerRow}>
            <TextField
              id={`p20-res-${options.resKey}-pk-${idx}`}
              label="Input name"
              value={pKey}
              onChange={(raw) => {
                const clean = raw.trim()
                if (clean === '' || clean === pKey) {
                  return
                }
                const next: Record<string, BindingExpr> = {}
                for (const [k, v] of entries) {
                  next[k === pKey ? clean : k] = v
                }
                update(next)
              }}
            />
            <Button
              size="sm"
              variant="ghost"
              ariaLabel={`Remove input ${pKey}`}
              onPress={() => {
                const next = { ...options.params }
                delete next[pKey]
                update(next)
              }}
            >
              <Icon name="trash" size={12} />
            </Button>
          </div>
          <TemplateField
            id={`p20-res-${options.resKey}-pv-${idx}`}
            label="Value or {{state}}"
            spec={options.spec}
            value={formatInputBinding(expr)}
            placeholder="{{branchFilter}}"
            onChange={(val) => update({ ...options.params, [pKey]: parseInputBinding(val) })}
          />
        </div>
      ))}
    </div>
  )
}

function renderResourceCardScope(
  spec: StackSpec,
  resKey: string,
  res: ResourceSpec,
  onPatch: (patch: StackPatch) => void,
): RemixNode {
  if (spec.cards.length <= 1) {
    return null
  }
  const activeSet = new Set(res.cardIds ?? [])
  const toggleCard = (cardId: string) => {
    const next = activeSet.has(cardId)
      ? (res.cardIds ?? []).filter((id) => id !== cardId)
      : [...(res.cardIds ?? []), cardId]
    onPatch({
      op: 'setResource',
      key: resKey,
      resource: { ...res, cardIds: next.length > 0 ? next : undefined },
    })
  }
  return (
    <div mix={inlineList}>
      <span mix={subLabel}>Card scope (leave empty for all cards)</span>
      <div mix={chipWrap}>
        {spec.cards.map((card) => {
          const active = activeSet.has(card.id)
          return (
            <button
              key={card.id}
              type="button"
              aria-pressed={active}
              mix={[
                scopeChip,
                active ? scopeChipActive : undefined,
                on('click', () => toggleCard(card.id)),
              ]}
            >
              {active ? `✓ ${card.title}` : card.title}
            </button>
          )
        })}
      </div>
    </div>
  )
}

function renderResourceCard(
  spec: StackSpec,
  key: string,
  res: ResourceSpec,
  queries: readonly { readonly value: string; readonly label: string }[],
  onPatch: (patch: StackPatch) => void,
): RemixNode {
  const mediaObj = res.mediaObject
  const isMedia = mediaObj !== undefined
  const currentBinding = res.binding ?? ''
  const options =
    queries.length > 0
      ? queries
      : [{ value: currentBinding, label: currentBinding || 'Select query binding' }]
  const patchRes = (next: ResourceSpec) => onPatch({ op: 'setResource', key, resource: next })

  return (
    <div key={key} mix={subCardStyle}>
      <div mix={headerRow}>
        <code mix={monoKey}>{key}</code>
        <Button
          size="sm"
          variant="ghost"
          ariaLabel={`Remove resource ${key}`}
          onPress={() => onPatch({ op: 'removeResource', key })}
        >
          <Icon name="trash" size={12} />
        </Button>
      </div>
      <div mix={twoUp}>
        <SelectField
          id={`p20-res-kind-${key}`}
          label="Source kind"
          value={isMedia ? 'mediaObject' : 'binding'}
          options={[
            { value: 'binding', label: 'Query binding' },
            { value: 'mediaObject', label: 'Media Object (F00165)' },
          ]}
          onChange={(kind) => {
            if (kind === 'mediaObject') {
              patchRes({
                ...res,
                binding: undefined,
                mediaObject: res.mediaObject ?? { structure: 'GT4108', keyInputs: [''] },
              })
            } else {
              patchRes({
                ...res,
                mediaObject: undefined,
                binding: res.binding ?? queries[0]?.value ?? '',
              })
            }
          }}
        />
        <BindDataPicker
          id={`p20-res-target-${key}`}
          label="Output state key"
          spec={spec}
          value={res.targetStateKey ?? ''}
          placeholder={key}
          onChange={(val) => patchRes({ ...res, targetStateKey: val.trim() || undefined })}
        />
      </div>
      {mediaObj !== undefined ? (
        <div mix={twoUp}>
          <TextField
            id={`p20-res-mo-struct-${key}`}
            label="MO structure"
            value={mediaObj.structure}
            placeholder="GT4108"
            onChange={(structure) =>
              patchRes({ ...res, mediaObject: { ...mediaObj, structure: structure.trim() } })
            }
          />
          <TemplateField
            id={`p20-res-mo-keys-${key}`}
            label="MO key expression"
            spec={spec}
            value={formatInputBinding(mediaObj.keyInputs[0] ?? '')}
            placeholder="{{selectedLot.F4108_LOTN}}"
            onChange={(val) =>
              patchRes({
                ...res,
                mediaObject: { ...mediaObj, keyInputs: [parseInputBinding(val)] },
              })
            }
          />
        </div>
      ) : (
        <>
          <SelectField
            id={`p20-res-binding-${key}`}
            label="Query binding"
            value={currentBinding}
            options={options}
            onChange={(binding) => patchRes({ ...res, binding })}
          />
          {renderResourceParamsEditor({
            spec,
            resKey: key,
            params: res.params,
            onChange: (params) => patchRes({ ...res, params }),
          })}
        </>
      )}
      {renderResourceCardScope(spec, key, res, onPatch)}
      {renderPredicateRuleEditor({
        idPrefix: `p20-res-en-${key}`,
        label: 'Run only when (optional)',
        noneLabel: 'Always run when inputs change',
        predicate: res.enabled,
        spec,
        onChange: (enabled) => patchRes({ ...res, enabled }),
      })}
    </div>
  )
}

function renderResourcesSection(spec: StackSpec, onPatch: (patch: StackPatch) => void): RemixNode {
  const entries = Object.entries(spec.resources ?? {})
  const queries = queryBindingOptions(spec)
  const addResource = () => {
    const binding = queries[0]?.value ?? Object.keys(spec.orchestrations)[0]
    if (binding === undefined) {
      return
    }
    const key = `resource${entries.length + 1}`
    const resource: ResourceSpec = { binding }
    onPatch({ op: 'setResource', key, resource })
  }

  return (
    <div mix={boxStyle} data-phase20-editor="resources">
      <div mix={headerRow}>
        <span mix={boxTitle}>{`Reactive Resources (${entries.length})`}</span>
        <Button size="sm" variant="secondary" disabled={queries.length === 0} onPress={addResource}>
          <Icon name="plus" size={12} />
          Add Resource
        </Button>
      </div>
      <p mix={[muted, metaCopy]}>
        Declarative read-only queries and F00165 Media Objects that reload automatically when linked
        inputs or enablement rules change.
      </p>
      {entries.map(([key, res]) => renderResourceCard(spec, key, res, queries, onPatch))}
    </div>
  )
}

const SIGNAL_SOURCE_OPTIONS: readonly {
  readonly value: SignalBindingSpec['source']
  readonly label: string
}[] = [
  { value: 'cafeone', label: 'CafeOne live parent row' },
  { value: 'opcua', label: 'OPC-UA / PLC tag' },
  { value: 'gatewayStream', label: 'Gateway RFID / Scale stream' },
]

function renderSignalsSection(spec: StackSpec, onPatch: (patch: StackPatch) => void): RemixNode {
  const entries = Object.entries(spec.signals ?? {})
  const addSignal = () => {
    const key = `signal${entries.length + 1}`
    const signal: SignalBindingSpec = {
      label: `Signal ${entries.length + 1}`,
      source: 'cafeone',
      key: 'DOCO',
      dataType: 'string',
    }
    onPatch({ op: 'setSignal', key, signal })
  }

  return (
    <div mix={boxStyle} data-phase20-editor="signals">
      <div mix={headerRow}>
        <span mix={boxTitle}>{`Live Signals (${entries.length})`}</span>
        <Button size="sm" variant="secondary" onPress={addSignal}>
          <Icon name="plus" size={12} />
          Add Signal
        </Button>
      </div>
      <p mix={[muted, metaCopy]}>
        Read-only live inputs from CafeOne parent grids, Ignition PLC tags, or continuous dock-door
        RFID &amp; weigh-scale streams.
      </p>
      {entries.map(([key, sig]) => (
        <div key={key} mix={subCardStyle}>
          <div mix={headerRow}>
            <code mix={monoKey}>{key}</code>
            <Button
              size="sm"
              variant="ghost"
              ariaLabel={`Remove signal ${key}`}
              onPress={() => onPatch({ op: 'removeSignal', key })}
            >
              <Icon name="trash" size={12} />
            </Button>
          </div>
          <div mix={twoUp}>
            <SelectField
              id={`p20-sig-src-${key}`}
              label="Source"
              value={sig.source}
              options={SIGNAL_SOURCE_OPTIONS}
              onChange={(value) =>
                onPatch({
                  op: 'setSignal',
                  key,
                  signal: { ...sig, source: value as SignalBindingSpec['source'] },
                })
              }
            />
            <TextField
              id={`p20-sig-key-${key}`}
              label="Source key / channel"
              value={sig.key ?? ''}
              onChange={(signalKey) =>
                onPatch({
                  op: 'setSignal',
                  key,
                  signal: { ...sig, key: signalKey.trim() || undefined },
                })
              }
            />
          </div>
        </div>
      ))}
    </div>
  )
}

function renderTxStepInputsEditor(options: {
  readonly spec: StackSpec
  readonly txKey: string
  readonly stepIndex: number
  readonly step: Extract<TransactionSpec['steps'][number], { kind: 'orchestration' }>
  readonly priorStepIds: readonly string[]
  readonly onUpdate: (
    next: Extract<TransactionSpec['steps'][number], { kind: 'orchestration' }>,
  ) => void
}): RemixNode {
  const { spec, txKey, stepIndex, step, priorStepIds, onUpdate } = options
  const entries = Object.entries(step.inputs)
  return (
    <div mix={inlineList}>
      <div mix={headerRow}>
        <span mix={subLabel}>{`Step inputs (${entries.length})`}</span>
        <Button
          size="sm"
          variant="ghost"
          onPress={() =>
            onUpdate({ ...step, inputs: { ...step.inputs, [`input${entries.length + 1}`]: '' } })
          }
        >
          <Icon name="plus" size={12} />
          Add input
        </Button>
      </div>
      {priorStepIds.length > 0 ? (
        <div mix={chipWrap}>
          {priorStepIds.map((prevId) => (
            <button
              key={prevId}
              type="button"
              mix={[
                scopeChip,
                on('click', () =>
                  onUpdate({
                    ...step,
                    inputs: { ...step.inputs, [prevId]: { $step: `${prevId}.id` } },
                  }),
                ),
              ]}
            >
              {`+ Wire $step.${prevId}.*`}
            </button>
          ))}
        </div>
      ) : null}
      {entries.map(([inKey, expr], idx) => (
        <div key={`${inKey}-${idx}`} mix={nestedRowCard}>
          <div mix={headerRow}>
            <TextField
              id={`p20-tx-${txKey}-s${stepIndex}-ik-${idx}`}
              label="Input"
              value={inKey}
              onChange={(raw) => {
                const clean = raw.trim()
                if (clean === '' || clean === inKey) {
                  return
                }
                const next: Record<string, BindingExpr> = {}
                for (const [k, v] of entries) {
                  next[k === inKey ? clean : k] = v
                }
                onUpdate({ ...step, inputs: next })
              }}
            />
            <Button
              size="sm"
              variant="ghost"
              ariaLabel={`Remove step input ${inKey}`}
              onPress={() => {
                const next = { ...step.inputs }
                delete next[inKey]
                onUpdate({ ...step, inputs: next })
              }}
            >
              <Icon name="trash" size={12} />
            </Button>
          </div>
          <TemplateField
            id={`p20-tx-${txKey}-s${stepIndex}-iv-${idx}`}
            label="Value or $step / {{state}}"
            spec={spec}
            value={formatInputBinding(expr)}
            placeholder={priorStepIds[0] ? `$step:${priorStepIds[0]}.DOCO` : '{{selectedRow.DOCO}}'}
            onChange={(val) =>
              onUpdate({ ...step, inputs: { ...step.inputs, [inKey]: parseInputBinding(val) } })
            }
          />
        </div>
      ))}
    </div>
  )
}

function describeNonOrchTxStep(
  step: Exclude<TransactionSpec['steps'][number], { kind: 'orchestration' }>,
): string {
  switch (step.kind) {
    case 'mediaUpload':
      return `Attachment · ${step.structure}`
    case 'forEach':
      return `ForEach · ${step.rowsPath} → ${step.binding}`
    case 'printLabel':
      return `Print label · ${step.label}`
    case 'freshness':
      return `Freshness check · ${step.binding}`
  }
}

function renderForEachTxStepFields(options: {
  readonly txKey: string
  readonly stepIndex: number
  readonly step: Extract<TransactionSpec['steps'][number], { kind: 'forEach' }>
  readonly bindings: readonly { readonly value: string; readonly label: string }[]
  readonly onUpdate: (next: TransactionSpec['steps'][number]) => void
}): RemixNode {
  const { txKey, stepIndex, step, bindings, onUpdate } = options
  const bindingOpts = bindings.some((b) => b.value === step.binding)
    ? bindings
    : [{ value: step.binding, label: step.binding }, ...bindings]
  return (
    <>
      <div mix={twoUp}>
        <SelectField
          id={`p20-tx-${txKey}-step-${stepIndex}-fe-bind`}
          label="Binding per item"
          value={step.binding}
          options={bindingOpts}
          onChange={(binding) => onUpdate({ ...step, binding })}
        />
        <TextField
          id={`p20-tx-${txKey}-step-${stepIndex}-fe-rows`}
          label="Items state path"
          value={step.rowsPath}
          placeholder="stagedLines"
          onChange={(rowsPath) => onUpdate({ ...step, rowsPath: rowsPath.trim() })}
        />
      </div>
      <div mix={twoUp}>
        <TextField
          id={`p20-tx-${txKey}-step-${stepIndex}-fe-keys`}
          label="Item identity keys"
          value={step.itemKeyFields.join(', ')}
          placeholder="line, lot"
          onChange={(raw) => {
            const keys = raw
              .split(',')
              .map((s) => s.trim())
              .filter((s) => s !== '')
            if (keys.length > 0) {
              onUpdate({ ...step, itemKeyFields: keys })
            }
          }}
        />
        <TextField
          id={`p20-tx-${txKey}-step-${stepIndex}-fe-max`}
          label="Max items cap"
          value={step.maxItems !== undefined ? String(step.maxItems) : ''}
          placeholder="200"
          onChange={(raw) => {
            const n = Number(raw.trim())
            onUpdate({
              ...step,
              maxItems:
                raw.trim() !== '' && Number.isFinite(n) && n > 0 ? Math.round(n) : undefined,
            })
          }}
        />
      </div>
    </>
  )
}

function renderFreshnessTxStepFields(options: {
  readonly txKey: string
  readonly stepIndex: number
  readonly step: Extract<TransactionSpec['steps'][number], { kind: 'freshness' }>
  readonly bindings: readonly { readonly value: string; readonly label: string }[]
  readonly onUpdate: (next: TransactionSpec['steps'][number]) => void
}): RemixNode {
  const { txKey, stepIndex, step, bindings, onUpdate } = options
  const bindingOpts = bindings.some((b) => b.value === step.binding)
    ? bindings
    : [{ value: step.binding, label: step.binding }, ...bindings]
  return (
    <>
      <div mix={twoUp}>
        <SelectField
          id={`p20-tx-${txKey}-step-${stepIndex}-fr-bind`}
          label="Live JDE query binding"
          value={step.binding}
          options={bindingOpts}
          onChange={(binding) => onUpdate({ ...step, binding })}
        />
        <TextField
          id={`p20-tx-${txKey}-step-${stepIndex}-fr-staged`}
          label="Staged rows path"
          value={step.stagedRowsPath}
          placeholder="stagedLines"
          onChange={(stagedRowsPath) =>
            onUpdate({ ...step, stagedRowsPath: stagedRowsPath.trim() })
          }
        />
      </div>
      <TextField
        id={`p20-tx-${txKey}-step-${stepIndex}-fr-keys`}
        label="Row match keys"
        value={step.keys.join(', ')}
        placeholder="line"
        onChange={(raw) => {
          const keys = raw
            .split(',')
            .map((s) => s.trim())
            .filter((s) => s !== '')
          if (keys.length > 0) {
            onUpdate({ ...step, keys })
          }
        }}
      />
    </>
  )
}

function renderNonOrchTxStepEditor(options: {
  readonly txKey: string
  readonly stepIndex: number
  readonly step: Exclude<TransactionSpec['steps'][number], { kind: 'orchestration' }>
  readonly bindings: readonly { readonly value: string; readonly label: string }[]
  readonly onUpdate: (next: TransactionSpec['steps'][number]) => void
}): RemixNode {
  const { txKey, stepIndex, step, bindings, onUpdate } = options
  switch (step.kind) {
    case 'forEach':
      return renderForEachTxStepFields({ txKey, stepIndex, step, bindings, onUpdate })
    case 'freshness':
      return renderFreshnessTxStepFields({ txKey, stepIndex, step, bindings, onUpdate })
    case 'printLabel':
      return (
        <TextField
          id={`p20-tx-${txKey}-step-${stepIndex}-zpl`}
          label="ZPL label template"
          value={step.zplTemplate}
          placeholder="^XA^FO30,30^FD{{state.orderNumber}}^FS^XZ"
          onChange={(zplTemplate) => onUpdate({ ...step, zplTemplate })}
        />
      )
    case 'mediaUpload':
      return <StatusBadge tone="info" icon="info" label={describeNonOrchTxStep(step)} />
  }
}

function buildNewTxStep(
  kind: 'orchestration' | 'freshness' | 'forEach' | 'printLabel',
  index: number,
  firstBinding: string | undefined,
): TransactionSpec['steps'][number] | undefined {
  if (kind === 'printLabel') {
    return {
      id: `print${index}`,
      label: `Print label ${index}`,
      kind: 'printLabel',
      zplTemplate: '^XA^FO30,30^FD{{state.orderNumber}}^FS^XZ',
    }
  }
  if (firstBinding === undefined) {
    return undefined
  }
  if (kind === 'freshness') {
    return {
      id: `freshness${index}`,
      label: 'Verify live freshness',
      kind: 'freshness',
      binding: firstBinding,
      inputs: {},
      stagedRowsPath: 'stagedLines',
      keys: ['line'],
    }
  }
  if (kind === 'forEach') {
    return {
      id: `forEach${index}`,
      label: `For each row (${index})`,
      kind: 'forEach',
      rowsPath: 'stagedLines',
      itemKeyFields: ['line'],
      binding: firstBinding,
      inputs: {},
    }
  }
  return {
    id: `step${index}`,
    label: `Step ${index}`,
    kind: 'orchestration',
    binding: firstBinding,
    inputs: {},
  }
}

function renderTransactionStepEditors(options: {
  readonly spec: StackSpec
  readonly txKey: string
  readonly tx: TransactionSpec
  readonly bindings: readonly { readonly value: string; readonly label: string }[]
  readonly onPatch: (patch: StackPatch) => void
}): RemixNode {
  const { spec, txKey, tx, bindings, onPatch } = options
  const addStep = (kind: 'orchestration' | 'freshness' | 'forEach' | 'printLabel') => {
    const nextStep = buildNewTxStep(kind, tx.steps.length + 1, bindings[0]?.value)
    if (nextStep !== undefined) {
      onPatch({
        op: 'setTransaction',
        key: txKey,
        transaction: { ...tx, steps: [...tx.steps, nextStep] },
      })
    }
  }
  return (
    <div mix={inlineList}>
      {tx.steps.map((step, i) => {
        const updateStep = (next: TransactionSpec['steps'][number]) => {
          const steps = tx.steps.map((entry, idx) => (idx === i ? next : entry))
          onPatch({ op: 'setTransaction', key: txKey, transaction: { ...tx, steps } })
        }
        const removeStep = () => {
          const steps = tx.steps.filter((_, idx) => idx !== i)
          onPatch({ op: 'setTransaction', key: txKey, transaction: { ...tx, steps } })
        }
        const priorStepIds = tx.steps.slice(0, i).map((s) => s.id)
        return (
          <div key={step.id} mix={nestedRowCard}>
            <div mix={headerRow}>
              <span mix={subLabel}>{`Step ${i + 1} (${step.id})`}</span>
              {tx.steps.length > 1 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  ariaLabel={`Remove step ${step.label}`}
                  onPress={removeStep}
                >
                  <Icon name="trash" size={12} />
                </Button>
              ) : null}
            </div>
            <TextField
              id={`p20-tx-${txKey}-step-${i}-label`}
              label="Step label"
              value={step.label}
              onChange={(label) => updateStep({ ...step, label })}
            />
            {step.kind === 'orchestration' ? (
              <>
                <div mix={twoUp}>
                  <SelectField
                    id={`p20-tx-${txKey}-step-${i}-bind`}
                    label="Binding"
                    value={step.binding}
                    options={
                      bindings.some((b) => b.value === step.binding)
                        ? bindings
                        : [{ value: step.binding, label: step.binding }, ...bindings]
                    }
                    onChange={(binding) => updateStep({ ...step, binding })}
                  />
                  <TextField
                    id={`p20-tx-${txKey}-step-${i}-out`}
                    label="Save reply as"
                    value={step.targetStateKey ?? ''}
                    placeholder={`${step.id}Result`}
                    onChange={(val) =>
                      updateStep({ ...step, targetStateKey: val.trim() || undefined })
                    }
                  />
                </div>
                {renderTxStepInputsEditor({
                  spec,
                  txKey,
                  stepIndex: i,
                  step,
                  priorStepIds,
                  onUpdate: updateStep,
                })}
              </>
            ) : (
              renderNonOrchTxStepEditor({
                txKey,
                stepIndex: i,
                step,
                bindings,
                onUpdate: updateStep,
              })
            )}
          </div>
        )
      })}
      <div mix={txAddStepRow}>
        <Button
          size="sm"
          variant="ghost"
          disabled={bindings.length === 0}
          onPress={() => addStep('orchestration')}
        >
          <Icon name="plus" size={12} />
          Add orchestration
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={bindings.length === 0}
          onPress={() => addStep('freshness')}
        >
          <Icon name="plus" size={12} />
          Add freshness check
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={bindings.length === 0}
          onPress={() => addStep('forEach')}
        >
          <Icon name="plus" size={12} />
          Add for-each step
        </Button>
        <Button size="sm" variant="ghost" onPress={() => addStep('printLabel')}>
          <Icon name="plus" size={12} />
          Add label print
        </Button>
      </div>
    </div>
  )
}

function renderTransactionsSection(
  spec: StackSpec,
  onPatch: (patch: StackPatch) => void,
): RemixNode {
  const entries = Object.entries(spec.transactions ?? {})
  const bindings = allBindingOptions(spec)
  const addTransaction = () => {
    const firstBinding = mutationBindingOptions(spec)[0]?.value ?? bindings[0]?.value
    if (firstBinding === undefined) {
      return
    }
    const key = `tx${entries.length + 1}`
    const transaction: TransactionSpec = {
      label: `Transaction ${entries.length + 1}`,
      steps: [
        {
          id: 'step1',
          label: 'Step 1',
          kind: 'orchestration',
          binding: firstBinding,
          inputs: {},
        },
      ],
    }
    onPatch({ op: 'setTransaction', key, transaction })
  }

  return (
    <div mix={boxStyle} data-phase20-editor="transactions">
      <div mix={headerRow}>
        <span mix={boxTitle}>{`Multi-Step Flows (${entries.length})`}</span>
        <Button
          size="sm"
          variant="secondary"
          disabled={bindings.length === 0}
          onPress={addTransaction}
        >
          <Icon name="plus" size={12} />
          Add Flow
        </Button>
      </div>
      <p mix={[muted, metaCopy]}>
        Checkpoint-before-dispatch multi-step JDE flows with $step.&lt;id&gt;.* output chaining and
        crash/network step recovery.
      </p>
      {entries.map(([key, tx]) => (
        <div key={key} mix={subCardStyle}>
          <div mix={headerRow}>
            <span
              mix={subLabel}
            >{`${tx.label} (${tx.steps.length} step${tx.steps.length === 1 ? '' : 's'})`}</span>
            <Button
              size="sm"
              variant="ghost"
              ariaLabel={`Remove transaction ${key}`}
              onPress={() => onPatch({ op: 'removeTransaction', key })}
            >
              <Icon name="trash" size={12} />
            </Button>
          </div>
          <TextField
            id={`p20-tx-label-${key}`}
            label="Flow label"
            value={tx.label}
            onChange={(label) =>
              onPatch({ op: 'setTransaction', key, transaction: { ...tx, label } })
            }
          />
          {renderTransactionStepEditors({ spec, txKey: key, tx, bindings, onPatch })}
        </div>
      ))}
    </div>
  )
}

interface ApprovalsEditorProps {
  readonly spec: StackSpec
  readonly onPatch: (patch: StackPatch) => void
}

function renderApprovalTierEditors(options: {
  readonly policyKey: string
  readonly policy: ApprovalPolicySpec
  readonly onPatch: (patch: StackPatch) => void
}): RemixNode {
  const { policyKey, policy, onPatch } = options
  const addTier = () => {
    const nextTier: ApprovalTierSpec = {
      id: `tier-${policy.tiers.length + 1}`,
      label: `Tier ${policy.tiers.length + 1}`,
      role: 'DIRECTOR',
      slaHours: 24,
    }
    onPatch({
      op: 'setApprovalPolicy',
      key: policyKey,
      policy: { ...policy, tiers: [...policy.tiers, nextTier] },
    })
  }
  return (
    <div mix={inlineList}>
      {policy.tiers.map((tier, idx) => {
        const updateTier = (patch: Partial<ApprovalTierSpec>) => {
          const tiers = policy.tiers.map((t, i) => (i === idx ? { ...t, ...patch } : t))
          onPatch({ op: 'setApprovalPolicy', key: policyKey, policy: { ...policy, tiers } })
        }
        const removeTier = () => {
          const tiers = policy.tiers.filter((_, i) => i !== idx)
          onPatch({ op: 'setApprovalPolicy', key: policyKey, policy: { ...policy, tiers } })
        }
        return (
          <div key={tier.id} mix={nestedRowCard}>
            <div mix={headerRow}>
              <span mix={subLabel}>{`Tier ${idx + 1}`}</span>
              {policy.tiers.length > 1 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  ariaLabel={`Remove tier ${tier.label}`}
                  onPress={removeTier}
                >
                  <Icon name="trash" size={12} />
                </Button>
              ) : null}
            </div>
            <div mix={twoUp}>
              <TextField
                id={`p20-tier-${policyKey}-${idx}-label`}
                label="Tier label"
                value={tier.label}
                onChange={(label) => updateTier({ label })}
              />
              <TextField
                id={`p20-tier-${policyKey}-${idx}-role`}
                label="JDE role"
                value={tier.role ?? ''}
                onChange={(role) => updateTier({ role })}
              />
            </div>
            <SwitchField
              id={`p20-tier-${policyKey}-${idx}-anyone`}
              label="Anyone may approve (explicit no role check)"
              checked={tier.anyone === true}
              onChange={(anyone) => updateTier({ anyone: anyone ? true : undefined })}
            />
            <div mix={twoUp}>
              <TextField
                id={`p20-tier-${policyKey}-${idx}-max`}
                type="number"
                label="Max amount (optional)"
                value={tier.maxAmount !== undefined ? String(tier.maxAmount) : ''}
                onChange={(raw) => {
                  const num = Number(raw)
                  updateTier({
                    maxAmount: raw.trim() === '' || !Number.isFinite(num) ? undefined : num,
                  })
                }}
              />
              <TextField
                id={`p20-tier-${policyKey}-${idx}-sla`}
                type="number"
                label="SLA hours"
                value={tier.slaHours !== undefined ? String(tier.slaHours) : ''}
                onChange={(raw) => {
                  const num = Number(raw)
                  updateTier({
                    slaHours: raw.trim() === '' || !Number.isFinite(num) ? undefined : num,
                  })
                }}
              />
            </div>
          </div>
        )
      })}
      <div>
        <Button size="sm" variant="ghost" onPress={addTier}>
          <Icon name="plus" size={12} />
          Add tier
        </Button>
      </div>
    </div>
  )
}

function ApprovalPoliciesEditor(handle: Handle<ApprovalsEditorProps>) {
  let exportedPolicyId: string | undefined
  let exportedJson: string | undefined

  return () => {
    const { spec, onPatch } = handle.props
    const entries = Object.entries(spec.approvals ?? {})
    const mutations = mutationBindingOptions(spec)

    const addPolicy = () => {
      const approveBinding = mutations[0]?.value ?? Object.keys(spec.orchestrations)[0]
      if (approveBinding === undefined) {
        return
      }
      const key = `approval${entries.length + 1}`
      const defaultTier: ApprovalTierSpec = {
        id: 'tier-mgr',
        label: 'Manager Approval',
        role: 'AP_MGR',
        slaHours: 24,
      }
      const policy: ApprovalPolicySpec = {
        label: `Approval Policy ${entries.length + 1}`,
        amountExpr: { $state: 'amount' },
        tiers: [defaultTier],
        approveBinding,
        approveInputs: {},
        requireReasonOnReject: true,
      }
      onPatch({ op: 'setApprovalPolicy', key, policy })
    }

    const handleExportBlueprint = (policyId: string) => {
      const bp = exportJdeApprovalWorkflowBlueprint(spec, policyId)
      if (bp === undefined) {
        return
      }
      const json = JSON.stringify(bp, null, 2)
      exportedPolicyId = policyId
      exportedJson = json
      void navigator.clipboard?.writeText(json).catch(() => undefined)
      requestRender(handle)
    }

    return (
      <div mix={boxStyle} data-phase20-editor="approvals">
        <div mix={headerRow}>
          <span mix={boxTitle}>{`Approval Policies (${entries.length})`}</span>
          <Button
            size="sm"
            variant="secondary"
            disabled={mutations.length === 0}
            onPress={addPolicy}
          >
            <Icon name="plus" size={12} />
            Add Policy
          </Button>
        </div>
        <p mix={[muted, metaCopy]}>
          Amount/role escalation tiers, SLA timers, and 1-click native JD Edwards Workflow &amp;
          Notification blueprint export.
        </p>
        {entries.map(([key, policy]) => (
          <div key={key} mix={subCardStyle}>
            <div mix={headerRow}>
              <code mix={monoKey}>{key}</code>
              <div mix={inlineBtnRow}>
                <Button size="sm" variant="secondary" onPress={() => handleExportBlueprint(key)}>
                  <Icon name="copy" size={12} />
                  Export JDE Workflow
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  ariaLabel={`Remove approval policy ${key}`}
                  onPress={() => onPatch({ op: 'removeApprovalPolicy', key })}
                >
                  <Icon name="trash" size={12} />
                </Button>
              </div>
            </div>
            <TextField
              id={`p20-app-label-${key}`}
              label="Policy label"
              value={policy.label}
              onChange={(label) =>
                onPatch({ op: 'setApprovalPolicy', key, policy: { ...policy, label } })
              }
            />
            <SwitchField
              id={`p20-app-reason-${key}`}
              label="Require justification note on Reject"
              checked={policy.requireReasonOnReject !== false}
              onChange={(requireReasonOnReject) =>
                onPatch({
                  op: 'setApprovalPolicy',
                  key,
                  policy: { ...policy, requireReasonOnReject },
                })
              }
            />
            {renderApprovalTierEditors({ policyKey: key, policy, onPatch })}
            {exportedPolicyId === key && exportedJson !== undefined ? (
              <pre mix={blueprintPre} data-testid={`jde-workflow-blueprint-${key}`}>
                {exportedJson}
              </pre>
            ) : null}
          </div>
        ))}
      </div>
    )
  }
}

/** Visual Studio editors for Phase 20 primitives (Resources, Signals, Transactions, Approvals). */
export function renderPhase20PrimitivesEditor(
  spec: StackSpec,
  onPatch: (patch: StackPatch) => void,
): RemixNode {
  return (
    <div mix={outerStack}>
      {renderResourcesSection(spec, onPatch)}
      {renderSignalsSection(spec, onPatch)}
      {renderTransactionsSection(spec, onPatch)}
      <ApprovalPoliciesEditor spec={spec} onPatch={onPatch} />
    </div>
  )
}

const outerStack = css({ display: 'grid', gap: '10px' })
const boxStyle = css({
  display: 'grid',
  gap: '8px',
  padding: '10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const boxTitle = css({ fontSize: typeScale.xs, fontWeight: 700, color: color.text })
const subLabel = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.textSecondary })
const metaCopy = css({ margin: 0, fontSize: typeScale.xs, lineHeight: 1.4 })
const headerRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  flexWrap: 'wrap',
})
const inlineBtnRow = css({ display: 'flex', alignItems: 'center', gap: '4px' })
const twoUp = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  gap: '8px',
})
const subCardStyle = css({
  display: 'grid',
  gap: '8px',
  padding: '8px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const monoKey = css({ fontFamily: font.mono, fontSize: typeScale.xs, fontWeight: 600 })
const inlineList = css({ display: 'grid', gap: '6px' })
const nestedRowCard = css({
  display: 'grid',
  gap: '6px',
  padding: '8px',
  borderRadius: '5px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const blueprintPre = css({
  margin: 0,
  padding: '8px',
  borderRadius: '4px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  maxHeight: '180px',
  overflow: 'auto',
})
const chipWrap = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '4px',
})
const scopeChip = css({
  appearance: 'none',
  margin: 0,
  padding: '2px 8px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.textSecondary,
  fontFamily: 'inherit',
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  '&:hover': { borderColor: color.brand, color: color.text },
})
const scopeChipActive = css({
  borderColor: color.brand,
  background: color.brandTint,
  color: color.brandHover,
})
const txAddStepRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '6px',
  alignItems: 'center',
})
