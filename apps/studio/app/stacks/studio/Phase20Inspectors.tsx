import { css, type Handle, type RemixNode } from 'remix/component'

import {
  exportJdeApprovalWorkflowBlueprint,
  type ApprovalPolicySpec,
  type ApprovalTierSpec,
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
        Declarative read-only queries that reload automatically when linked state keys, signals, or
        mutations change.
      </p>
      {entries.map(([key, res]) => {
        const currentBinding = res.binding ?? ''
        const options =
          queries.length > 0
            ? queries
            : [{ value: currentBinding, label: currentBinding || 'Native Media Object' }]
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
            <SelectField
              id={`p20-res-binding-${key}`}
              label="Query binding"
              value={currentBinding}
              options={options}
              onChange={(binding) =>
                onPatch({ op: 'setResource', key, resource: { ...res, binding } })
              }
            />
          </div>
        )
      })}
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

function renderTransactionStepEditors(options: {
  readonly txKey: string
  readonly tx: TransactionSpec
  readonly bindings: readonly { readonly value: string; readonly label: string }[]
  readonly onPatch: (patch: StackPatch) => void
}): RemixNode {
  const { txKey, tx, bindings, onPatch } = options
  const addStep = () => {
    const firstBinding = bindings[0]?.value
    if (firstBinding === undefined) {
      return
    }
    const nextStep: TransactionSpec['steps'][number] = {
      id: `step${tx.steps.length + 1}`,
      label: `Step ${tx.steps.length + 1}`,
      kind: 'orchestration',
      binding: firstBinding,
      inputs: {},
    }
    onPatch({
      op: 'setTransaction',
      key: txKey,
      transaction: { ...tx, steps: [...tx.steps, nextStep] },
    })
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
        return (
          <div key={step.id} mix={nestedRowCard}>
            <div mix={headerRow}>
              <span mix={subLabel}>{`Step ${i + 1}`}</span>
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
            ) : (
              <StatusBadge tone="info" icon="info" label={`Attachment · ${step.structure}`} />
            )}
          </div>
        )
      })}
      <div>
        <Button size="sm" variant="ghost" disabled={bindings.length === 0} onPress={addStep}>
          <Icon name="plus" size={12} />
          Add step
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
          {renderTransactionStepEditors({ txKey: key, tx, bindings, onPatch })}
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
                value={tier.role}
                onChange={(role) => updateTier({ role })}
              />
            </div>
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
