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
        <span mix={boxTitle}>{`Durable Transactions / Sagas (${entries.length})`}</span>
        <Button
          size="sm"
          variant="secondary"
          disabled={bindings.length === 0}
          onPress={addTransaction}
        >
          <Icon name="plus" size={12} />
          Add Transaction
        </Button>
      </div>
      <p mix={[muted, metaCopy]}>
        Checkpoint-before-dispatch multi-step JDE sagas with $step.&lt;id&gt;.* output chaining and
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
            label="Transaction label"
            value={tx.label}
            onChange={(label) =>
              onPatch({ op: 'setTransaction', key, transaction: { ...tx, label } })
            }
          />
          <div mix={stepChipWrap}>
            {tx.steps.map((step, i) => (
              <StatusBadge
                key={step.id}
                tone="info"
                icon="info"
                label={`${i + 1}. ${step.label} → ${step.kind === 'orchestration' ? step.binding : step.structure}`}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

interface ApprovalsEditorProps {
  readonly spec: StackSpec
  readonly onPatch: (patch: StackPatch) => void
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
            <div mix={stepChipWrap}>
              {policy.tiers.map((tier) => (
                <StatusBadge
                  key={tier.id}
                  tone="info"
                  icon="info"
                  label={`${tier.label} · ${tier.role}${tier.slaHours !== undefined ? ` (${tier.slaHours}h)` : ''}`}
                />
              ))}
            </div>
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
const boxTitle = css({ fontSize: '12px', fontWeight: 700, color: color.text })
const subLabel = css({ fontSize: '12px', fontWeight: 600, color: color.textSecondary })
const metaCopy = css({ margin: 0, fontSize: '12px', lineHeight: 1.4 })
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
const monoKey = css({ fontFamily: font.mono, fontSize: '12px', fontWeight: 600 })
const stepChipWrap = css({ display: 'flex', flexWrap: 'wrap', gap: '6px' })
const blueprintPre = css({
  margin: 0,
  padding: '8px',
  borderRadius: '4px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
  fontFamily: font.mono,
  fontSize: '11px',
  maxHeight: '180px',
  overflow: 'auto',
})
