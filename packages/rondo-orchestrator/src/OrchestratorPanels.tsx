import { css, on, type RemixNode } from 'remix/component'

import {
  Banner,
  Button,
  color,
  density,
  font,
  Icon,
  ModalDialog,
  SegmentedControl,
  SelectField,
  StatusBadge,
  SwitchField,
  TextAreaField,
  TextField,
  ToggleButton,
  Tooltip,
  type IconName,
  type Tone,
  typeScale,
} from '@tamesystems/rondo-ui'

import { collectMappableSources } from './draft-workspace.ts'
import type { ExecutionRiskAssessment, JdeObjectTouchpoint } from './explorer.ts'
import { stepKindBadge } from './FlowCanvas.tsx'
import type { FullStackGraphReport } from './fullstack-graph.ts'
import {
  extractEffectiveOrchestrationOutputs,
  extractKeptAsSavedEntries,
  serializeOrchestrationMetadata,
  type OrchestrationDataType,
  type OrchestrationDiffEntry,
  type OrchestrationDiffKind,
  type OrchestrationDocument,
  type KeptAsSavedEntry,
  type OrchestrationInputSpec,
  type OrchestrationLintIssue,
  type OrchestrationLintSeverity,
  type OrchestrationStepNode,
  type StepTransformation,
} from './graph-ir.ts'
import type { ContractDryRunResult, StackOrchestrationUsage } from './impact.ts'
import {
  matchesQuery,
  renderFilterStatus,
  renderInspectorSection,
  renderReserveBanner,
  type InspectorFact,
} from './inspector-primitives.tsx'
import { KeptAsSavedSection } from './KeptAsSavedSection.tsx'
import type { StepKey } from './step-index.ts'
import {
  formatScenarioTotal,
  type DependencyGraphAnalysis,
  type GraphStructuralDiffSummary,
  type OrchestrationGraphAnalysis,
} from './stately-graph.ts'
import type { StudioFormSummary, StudioTableColumnInfo } from './studio-client.ts'
import {
  formatLifecycleLabel,
  type StudioComponentId,
  type UdoActionSecurity,
  type UdoDependencyRef,
  type UdoLifecycleState,
} from './udo-catalog.ts'
import { WireMapper } from './WireMapper.tsx'
import type { CanvasSelection, WorkbenchDocumentIdentity } from './workbench-doc.ts'

export type SourceViewFormat = 'metadata' | 'mermaid' | 'xstate'

const SOURCE_FORMAT_LABELS: Readonly<Record<SourceViewFormat, string>> = {
  metadata: 'Studio JSON',
  mermaid: 'Mermaid Flowchart',
  xstate: 'XState v6 JSON',
}

function diffBadge(kind: OrchestrationDiffKind): { readonly tone: Tone; readonly icon: IconName } {
  switch (kind) {
    case 'removed':
      return { tone: 'danger', icon: 'minusCircle' }
    case 'added':
      return { tone: 'success', icon: 'plus' }
    case 'reordered':
      return { tone: 'info', icon: 'arrowUp' }
    case 'changed':
      return { tone: 'warning', icon: 'alert' }
  }
}

function lintBadge(severity: OrchestrationLintSeverity): {
  readonly tone: Tone
  readonly icon: IconName
} {
  switch (severity) {
    case 'error':
      return { tone: 'danger', icon: 'xCircle' }
    case 'warning':
      return { tone: 'warning', icon: 'alert' }
    case 'info':
      return { tone: 'info', icon: 'info' }
  }
}

export interface JdeSchemaPeekState {
  readonly objectId: string
  readonly kind: JdeObjectTouchpoint['kind']
  readonly loading: boolean
  readonly columns?: readonly StudioTableColumnInfo[] | undefined
  readonly forms?: readonly StudioFormSummary[] | undefined
  readonly error?: string | undefined
}

export interface DependenciesPanelProps {
  readonly dependencies: readonly UdoDependencyRef[]
  readonly depAnalysis: DependencyGraphAnalysis
  readonly usages: readonly StackOrchestrationUsage[]
  readonly footprint?: readonly JdeObjectTouchpoint[] | undefined
  readonly fullStackReports?: readonly FullStackGraphReport[] | undefined
  readonly schemaPeek?: JdeSchemaPeekState | undefined
  readonly onOpenStack?: ((stackId: string) => void) | undefined
  readonly onCreateStack?: (() => void) | undefined
  readonly onSelectDependency?: ((dep: UdoDependencyRef) => void) | undefined
  readonly onInspectTouchpoint?: ((tp: JdeObjectTouchpoint) => void) | undefined
  readonly onCloseSchemaPeek?: (() => void) | undefined
}

function touchpointBadge(access: JdeObjectTouchpoint['access']): {
  readonly tone: Tone
  readonly icon: IconName
} {
  if (access === 'write') {
    return { tone: 'warning', icon: 'send' }
  }
  if (access === 'external') {
    return { tone: 'danger', icon: 'external' }
  }
  return { tone: 'info', icon: 'search' }
}

function renderSchemaPeekCard(
  peek: JdeSchemaPeekState | undefined,
  onClose?: () => void,
): RemixNode {
  if (!peek) {
    return null
  }
  return (
    <div mix={cardBox} aria-label={`JDE schema peek for ${peek.objectId}`}>
      <div mix={rowBetween}>
        <div mix={rowHeadline}>
          <strong mix={cardTitle}>JDE Object Schema: {peek.objectId}</strong>
          <StatusBadge tone="info" icon="list" label={peek.kind} />
        </div>
        {onClose ? (
          <Button size="sm" variant="ghost" onPress={onClose}>
            Close
          </Button>
        ) : null}
      </div>
      {peek.loading ? <div mix={mutedText}>Loading live JDE schema metadata…</div> : null}
      {peek.error ? <div mix={errText}>{peek.error}</div> : null}
      {peek.columns && peek.columns.length > 0 ? (
        <div mix={listCol}>
          {peek.columns.slice(0, 10).map((col) => (
            <div key={col.alias} mix={depRow}>
              <div mix={rowHeadline}>
                <code mix={monoChip}>{col.alias}</code>
                <span mix={depName}>{col.title}</span>
              </div>
              <span mix={mutedText}>
                {col.table} · {col.dataType}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {peek.forms && peek.forms.length > 0 ? (
        <div mix={listCol}>
          {peek.forms.slice(0, 8).map((form) => (
            <div key={form.formName} mix={depRow}>
              <div mix={rowHeadline}>
                <code mix={monoChip}>{form.formName}</code>
                <span mix={depName}>{form.title}</span>
              </div>
              <StatusBadge tone="info" icon="layout" label="Form" />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function renderJdeFootprintCard(
  footprint: readonly JdeObjectTouchpoint[],
  fullStackReports: readonly FullStackGraphReport[],
  activeObjectId?: string,
  onInspectTouchpoint?: (tp: JdeObjectTouchpoint) => void,
): RemixNode {
  if (footprint.length === 0 && fullStackReports.length === 0) {
    return null
  }
  const totalNodes = fullStackReports.reduce((sum, r) => sum + r.nodes.length, 0)
  const totalEdges = fullStackReports.reduce((sum, r) => sum + r.edges.length, 0)
  const totalTags = fullStackReports.reduce((sum, r) => sum + r.touchedPlcTags.length, 0)
  return (
    <div mix={cardBox}>
      <div mix={rowBetween}>
        <div mix={cardTitle}>JDE Footprint & Full-Stack Lineage ({footprint.length} objects)</div>
        {fullStackReports.length > 0 ? (
          <div mix={btnRow}>
            <StatusBadge tone="info" icon="layout" label={`${totalNodes} Full-Stack Nodes`} />
            <StatusBadge tone="success" icon="arrowRight" label={`${totalEdges} Edges`} />
            {totalTags > 0 ? (
              <StatusBadge tone="warning" icon="alert" label={`${totalTags} PLC Tag(s)`} />
            ) : null}
          </div>
        ) : null}
      </div>
      {footprint.length === 0 ? (
        <div mix={mutedText}>No JDE tables (F*), apps (P*), or UBEs (R*) detected in metadata.</div>
      ) : (
        <div mix={footprintGrid}>
          {footprint.map((tp) => {
            const badge = touchpointBadge(tp.access)
            const isActive = activeObjectId === tp.objectId
            return (
              <ToggleButton
                key={`${tp.kind}:${tp.objectId}`}
                variant="card"
                pressed={isActive}
                onToggle={() => onInspectTouchpoint?.(tp)}
              >
                <div mix={rowBetween}>
                  <div mix={rowHeadline}>
                    <code mix={monoChip}>{tp.objectId}</code>
                    <StatusBadge tone={badge.tone} icon={badge.icon} label={tp.access} />
                  </div>
                  <span mix={isActive ? schemaActiveCue : schemaPeekCue}>
                    {isActive ? 'Viewing schema' : 'Inspect →'}
                  </span>
                </div>
                <div mix={mutedText}>{tp.sources.join(' · ')}</div>
              </ToggleButton>
            )
          })}
        </div>
      )}
    </div>
  )
}

function depSubtypeIcon(subtype: string | undefined): IconName {
  if (subtype === 'FormRequest' || subtype === 'Connector' || subtype === 'Custom') {
    return 'code'
  }
  if (subtype === 'Rule') {
    return 'sliders'
  }
  return 'arrowRight'
}

export function renderDependenciesAndImpactTab(props: DependenciesPanelProps): RemixNode {
  const {
    dependencies,
    depAnalysis,
    usages,
    footprint = [],
    fullStackReports = [],
    schemaPeek,
    onOpenStack,
    onCreateStack,
    onSelectDependency,
    onInspectTouchpoint,
    onCloseSchemaPeek,
  } = props
  const uses = dependencies.filter((d) => d.direction === 'uses')
  const usedBy = dependencies.filter((d) => d.direction === 'usedBy')
  return (
    <div mix={panelStack}>
      {!depAnalysis.isAcyclic ? (
        <Banner
          tone="danger"
          headline="Circular UDO dependency cycle detected"
          guidance={`Detected ${depAnalysis.cycles.length} cycle(s) in dependency graph. Break cyclic references before OMW promotion.`}
        />
      ) : null}

      {renderJdeFootprintCard(
        footprint,
        fullStackReports,
        schemaPeek?.objectId,
        onInspectTouchpoint,
      )}
      {renderSchemaPeekCard(schemaPeek, onCloseSchemaPeek)}

      <div mix={cardBox}>
        <div mix={rowBetween}>
          <div mix={cardTitle}>Consuming E1 Stacks &amp; Contract Drift ({usages.length})</div>
          {usages.length === 0 && onCreateStack ? (
            <Button size="sm" variant="primary" onPress={onCreateStack}>
              <Icon name="plus" size={14} />
              Create Stack App
            </Button>
          ) : null}
        </div>
        {usages.length === 0 ? (
          <div mix={mutedText}>
            No workspace Stacks currently bind to this orchestration name or OMW object ID.
          </div>
        ) : (
          <div mix={listCol}>
            {usages.map((usage) => (
              <div key={`${usage.stackId}:${usage.bindingKey}`} mix={usageRow}>
                <div mix={rowMain}>
                  <div mix={rowHeadline}>
                    <strong>{usage.stackTitle}</strong>
                    <code mix={monoChip}>{usage.bindingKey}</code>
                    <StatusBadge
                      tone={usage.mode === 'mutation' ? 'warning' : 'info'}
                      icon={usage.mode === 'mutation' ? 'send' : 'search'}
                      label={usage.mode}
                    />
                    <StatusBadge tone="neutral" icon="layout" label={usage.targets.join(', ')} />
                  </div>
                  {usage.driftWarnings.length > 0 ? (
                    <div mix={driftCol}>
                      {usage.driftWarnings.map((w) => (
                        <div key={w} mix={driftItem}>
                          {w}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div mix={okSmall}>Input contract aligned with orchestration schema.</div>
                  )}
                </div>
                {onOpenStack ? (
                  <Button size="sm" variant="secondary" onPress={() => onOpenStack(usage.stackId)}>
                    Open Stack
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>

      <div mix={usedBy.length === 0 ? splitGridWideLeft : splitGrid}>
        <div mix={cardBox}>
          <div mix={cardTitle}>Upstream / Uses ({uses.length})</div>
          {uses.length === 0 ? (
            <div mix={mutedText}>No upstream UDO dependencies reported.</div>
          ) : (
            <div mix={listCol}>
              {uses.map((d) => (
                <div key={`u-${d.omwObjectName}`} mix={depRow}>
                  <div>
                    <div mix={depName}>{d.name}</div>
                    <code mix={monoChip}>{d.omwObjectName}</code>
                  </div>
                  <div mix={btnRow}>
                    <StatusBadge
                      tone={d.udoSubtype === 'Rule' ? 'neutral' : 'info'}
                      icon={depSubtypeIcon(d.udoSubtype)}
                      label={d.udoSubtype ?? d.udoType}
                    />
                    {onSelectDependency ? (
                      <Button size="sm" variant="ghost" onPress={() => onSelectDependency(d)}>
                        Open
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        <div mix={cardBox}>
          <div mix={cardTitle}>Downstream / Used By ({usedBy.length})</div>
          {usedBy.length === 0 ? (
            <div mix={mutedText}>No parent orchestrations reference this UDO.</div>
          ) : (
            <div mix={listCol}>
              {usedBy.map((d) => (
                <div key={`b-${d.omwObjectName}`} mix={depRow}>
                  <div>
                    <div mix={depName}>{d.name}</div>
                    <code mix={monoChip}>{d.omwObjectName}</code>
                  </div>
                  <div mix={btnRow}>
                    <StatusBadge tone="neutral" icon="arrowLeft" label={d.udoType} />
                    {onSelectDependency ? (
                      <Button size="sm" variant="ghost" onPress={() => onSelectDependency(d)}>
                        Open
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export type ContractInputMode = 'form' | 'json'

export interface ContractTesterPanelProps {
  readonly doc: OrchestrationDocument
  readonly analysis: OrchestrationGraphAnalysis
  readonly payloadText: string
  readonly inputMode?: ContractInputMode | undefined
  readonly parseError?: string | undefined
  readonly ruleOverrides: Readonly<Record<string, boolean>>
  readonly ruleKeyOf: (step: OrchestrationStepNode) => StepKey | undefined
  readonly dryRunOutOfDate: boolean
  readonly dryRun?: ContractDryRunResult | undefined
  readonly liveResult?:
    | { readonly tone: Tone; readonly summary: string; readonly detail: string }
    | undefined
  readonly liveBusy: boolean
  readonly canRunLive: boolean
  readonly isMutating?: boolean | undefined
  readonly riskAssessment?: ExecutionRiskAssessment | undefined
  readonly riskLoading?: boolean | undefined
  readonly environmentName?: string | undefined
  readonly showAllInputs?: boolean | undefined
  readonly onToggleShowAllInputs?: (() => void) | undefined
  readonly onChangeInputMode?: ((mode: ContractInputMode) => void) | undefined
  readonly onPayloadChange: (text: string) => void
  readonly onResetPayload: () => void
  readonly onToggleRuleOverride: (key: StepKey, next: boolean) => void
  readonly onRunDryRun: () => void
  readonly onRunLive: () => void
}

function countUntouchedSampleFields(payloadText: string): number {
  const values = parsePayloadMap(payloadText)
  return Object.values(values).filter((v) => typeof v === 'string' && v.startsWith('SAMPLE_'))
    .length
}

function parsePayloadMap(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return { ...(parsed as Record<string, unknown>) }
    }
  } catch {
    // Fall back to empty map while user finishes typing JSON.
  }
  return {}
}

function formatInputFieldValue(rawVal: unknown): string {
  if (rawVal === undefined || rawVal === null) {
    return ''
  }
  if (typeof rawVal === 'string' || typeof rawVal === 'number' || typeof rawVal === 'boolean') {
    return String(rawVal)
  }
  return JSON.stringify(rawVal)
}

function clearSampleValuesInPayload(payloadText: string): string {
  const values = parsePayloadMap(payloadText)
  const cleaned: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(values)) {
    cleaned[key] = typeof val === 'string' && val.startsWith('SAMPLE_') ? '' : val
  }
  return JSON.stringify(cleaned, null, 2)
}

function formatContractInputTypeLabel(type: string): string {
  switch (type) {
    case 'String':
      return 'Text'
    case 'Numeric':
      return 'Number'
    case 'Boolean':
      return 'Yes/No'
    default:
      return type
  }
}

function buildContractInputHint(inp: OrchestrationInputSpec, val: string): string {
  const parts: string[] = [formatContractInputTypeLabel(inp.type)]
  if (inp.required) {
    parts.push('required')
  }
  if (val.startsWith('SAMPLE_')) {
    parts.push('sample value')
  } else if (inp.defaultValue !== undefined && inp.defaultValue !== '' && val === '') {
    parts.push(`default: ${inp.defaultValue}`)
  }
  return parts.join(', ')
}

function renderGuidedInputForm(
  doc: OrchestrationDocument,
  payloadText: string,
  onPayloadChange: (text: string) => void,
  showAllInputs: boolean,
  onToggleShowAllInputs?: () => void,
): RemixNode {
  const values = parsePayloadMap(payloadText)
  const COLLAPSED_LIMIT = 8
  const sortedInputs = [...doc.inputs].sort((a, b) => {
    const aSample = formatInputFieldValue(values[a.name]).startsWith('SAMPLE_') ? 0 : 1
    const bSample = formatInputFieldValue(values[b.name]).startsWith('SAMPLE_') ? 0 : 1
    return aSample - bSample
  })
  const hasOverflow = sortedInputs.length > COLLAPSED_LIMIT
  const visibleInputs =
    hasOverflow && !showAllInputs ? sortedInputs.slice(0, COLLAPSED_LIMIT) : sortedInputs
  return (
    <div mix={listCol}>
      <div mix={guidedFormGrid}>
        {visibleInputs.map((inp) => {
          const val = formatInputFieldValue(values[inp.name])
          return (
            <TextField
              key={inp.name}
              id={`orch-form-input-${inp.name}`}
              label={`${inp.name}${inp.required ? ' *' : ''}`}
              hint={buildContractInputHint(inp, val)}
              value={val}
              onChange={(nextVal) => {
                const updated = { ...parsePayloadMap(payloadText), [inp.name]: nextVal }
                onPayloadChange(JSON.stringify(updated, null, 2))
              }}
            />
          )
        })}
      </div>
      {hasOverflow && onToggleShowAllInputs ? (
        <div>
          <Button size="sm" variant="ghost" onPress={onToggleShowAllInputs}>
            {showAllInputs
              ? `Show fewer inputs (top ${COLLAPSED_LIMIT})`
              : `Show all ${doc.inputs.length} inputs (+${doc.inputs.length - COLLAPSED_LIMIT} more)`}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

function formatRuleToggleLabel(
  rule: OrchestrationStepNode,
  rules: readonly OrchestrationStepNode[],
  index: number,
  checked: boolean,
): string {
  const duplicateCount = rules.filter((r) => r.name === rule.name).length
  const occurrence =
    duplicateCount > 1
      ? ` (#${rules.slice(0, index + 1).filter((r) => r.name === rule.name).length})`
      : ''
  return `Rule "${rule.name}"${occurrence} → ${checked ? 'TRUE' : 'FALSE'}`
}

function renderContractActionButtons(
  props: ContractTesterPanelProps,
  liveBlockedBySample: boolean,
  envName: string,
): RemixNode {
  return (
    <div mix={btnRow}>
      <Button size="sm" variant="ghost" onPress={props.onResetPayload}>
        Reset Sample
      </Button>
      <Button size="sm" variant="primary" onPress={props.onRunDryRun}>
        <Icon name="play" size={14} />
        Run Local Dry-Run
      </Button>
      {props.canRunLive ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={props.liveBusy || liveBlockedBySample}
          onPress={props.onRunLive}
        >
          {props.isMutating ? <Icon name="alert" size={13} /> : null}
          {props.liveBusy ? `Running on ${envName}…` : `Run Live on ${envName}`}
        </Button>
      ) : null}
    </div>
  )
}

function renderRuleOverrideSwitches(
  rules: readonly OrchestrationStepNode[],
  props: ContractTesterPanelProps,
): RemixNode {
  if (rules.length === 0) {
    return null
  }
  return (
    <div mix={ruleSwitchRow}>
      {rules.map((r, idx) => {
        const key = props.ruleKeyOf(r)
        if (key === undefined) {
          return null
        }
        return (
          <SwitchField
            key={key}
            id={`rule-sim-${key}`}
            label={formatRuleToggleLabel(r, rules, idx, props.ruleOverrides[key] ?? true)}
            checked={props.ruleOverrides[key] ?? true}
            onChange={(val) => props.onToggleRuleOverride(key, val)}
          />
        )
      })}
    </div>
  )
}

function renderContractInputCard(
  props: ContractTesterPanelProps,
  rules: readonly OrchestrationStepNode[],
): RemixNode {
  const effectiveMode: ContractInputMode =
    props.doc.inputs.length === 0 ? 'json' : (props.inputMode ?? 'form')
  const sampleCount = countUntouchedSampleFields(props.payloadText)
  const liveBlockedBySample = Boolean(props.isMutating && sampleCount > 0)
  const envName = props.environmentName ?? 'AIS'
  const fieldWord = sampleCount === 1 ? 'field still holds a' : 'fields still hold'
  const pronoun = sampleCount === 1 ? 'it' : 'them'
  return (
    <div mix={cardBox}>
      <div mix={rowBetween}>
        <div mix={rowHeadline}>
          <div mix={cardTitle}>Contract Inputs ({props.doc.inputs.length})</div>
          {props.doc.inputs.length > 0 && props.onChangeInputMode ? (
            <SegmentedControl<ContractInputMode>
              ariaLabel="Contract input mode"
              value={effectiveMode}
              options={[
                { value: 'form', label: 'Guided Form' },
                { value: 'json', label: 'Raw JSON' },
              ]}
              onChange={(mode) => props.onChangeInputMode?.(mode)}
            />
          ) : null}
        </div>
        {renderContractActionButtons(props, liveBlockedBySample, envName)}
      </div>
      {liveBlockedBySample ? (
        <div mix={rowBetween}>
          <span mix={mutedText}>
            {`${sampleCount} ${fieldWord} SAMPLE_* placeholder — replace ${pronoun} before running a mutating orchestration live on ${envName}.`}
          </span>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => props.onPayloadChange(clearSampleValuesInPayload(props.payloadText))}
          >
            Clear sample values
          </Button>
        </div>
      ) : null}
      {effectiveMode === 'form' ? (
        renderGuidedInputForm(
          props.doc,
          props.payloadText,
          props.onPayloadChange,
          Boolean(props.showAllInputs),
          props.onToggleShowAllInputs,
        )
      ) : (
        <TextAreaField
          id="orch-contract-payload"
          label="Input JSON"
          rows={6}
          value={props.payloadText}
          onChange={props.onPayloadChange}
        />
      )}
      {props.parseError ? (
        <Banner tone="danger" headline="Invalid JSON input" guidance={props.parseError} />
      ) : null}
      {renderRuleOverrideSwitches(rules, props)}
    </div>
  )
}

function collectRuleSteps(
  steps: readonly OrchestrationStepNode[],
): readonly OrchestrationStepNode[] {
  const rules: OrchestrationStepNode[] = []
  for (const step of steps) {
    if (step.type === 'Rule') {
      rules.push(step)
      rules.push(...collectRuleSteps(step.trueActions))
      rules.push(...collectRuleSteps(step.falseActions))
    }
  }
  return rules
}

function riskPreflightCopy(level: ExecutionRiskAssessment['riskLevel']): {
  readonly tone: Tone
  readonly icon: IconName
  readonly badgeLabel: string
  readonly headline: string
} {
  switch (level) {
    case 'mutates-jde':
      return {
        tone: 'warning',
        icon: 'alert',
        badgeLabel: 'Mutates JDE',
        headline: 'Live runs change JD Edwards data and ask for confirmation first',
      }
    case 'external-io':
      return {
        tone: 'danger',
        icon: 'external',
        badgeLabel: 'External I/O',
        headline: 'Live runs call external systems and ask for confirmation first',
      }
    case 'unknown-unverified':
      return {
        tone: 'warning',
        icon: 'alert',
        badgeLabel: 'Unverified risk',
        headline: 'Live runs ask for confirmation until linked components are verified',
      }
    case 'read-only':
      return {
        tone: 'success',
        icon: 'checkCircle',
        badgeLabel: 'Read-only',
        headline: 'Read-only service',
      }
  }
}

function renderRiskPreflightBanner(
  riskAssessment: ExecutionRiskAssessment | undefined,
  riskLoading: boolean | undefined,
  canRunLive: boolean,
): RemixNode {
  if (riskLoading) {
    return (
      <Banner
        tone="warning"
        headline="Verifying linked component risk…"
        guidance="Live runs ask for confirmation until all referenced components are resolved."
      />
    )
  }
  if (!riskAssessment || !riskAssessment.requiresConfirmation) {
    return null
  }
  const copy = riskPreflightCopy(riskAssessment.riskLevel)
  const unresolvedSuffix =
    riskAssessment.unresolvedRefs.length > 0
      ? ` Unresolved dependencies: ${riskAssessment.unresolvedRefs.join(', ')}.`
      : ''
  if (!canRunLive) {
    return (
      <div mix={compactNoticeStrip}>
        <StatusBadge tone={copy.tone} icon={copy.icon} label={copy.badgeLabel} />
        <span
          mix={mutedText}
        >{`${copy.headline}. ${riskAssessment.riskReason}${unresolvedSuffix}`}</span>
      </div>
    )
  }
  return (
    <Banner
      tone={copy.tone}
      headline={copy.headline}
      guidance={`${riskAssessment.riskReason}${unresolvedSuffix}`}
    />
  )
}

function formatExecutionEventLabel(token: string): string {
  switch (token) {
    case 'STEP_OK':
      return 'Step succeeds'
    case 'STEP_ERROR':
      return 'Step fails'
    case 'RULE_TRUE':
      return 'Rule true'
    case 'RULE_FALSE':
      return 'Rule false'
    case 'LOOP_NEXT':
      return 'Next iteration'
    case 'LOOP_DONE':
      return 'Loop finishes'
    default: {
      const words = token.toLowerCase().replaceAll('_', ' ')
      return words.length > 0 ? `${words.slice(0, 1).toUpperCase()}${words.slice(1)}` : token
    }
  }
}

function executionPathsTitle(analysis: OrchestrationGraphAnalysis): string {
  const count = analysis.executionScenarioCount
  if (count.kind === 'unmodelled-loop') {
    return 'Possible paths (loops not counted)'
  }
  if (analysis.executionScenariosPartial) {
    return `Possible paths (Showing ${analysis.executionScenarios.length} of ${formatScenarioTotal(count.total)})`
  }
  return `Possible paths (${formatScenarioTotal(count.total)})`
}

/** Plain-language summary of every possible execution path in the orchestration graph. */
export function renderExecutionPathsCard(analysis: OrchestrationGraphAnalysis): RemixNode {
  return (
    <div mix={cardBox}>
      <div mix={cardTitle}>{executionPathsTitle(analysis)}</div>
      <div mix={listCol}>
        {analysis.executionScenarios.map((sc) => (
          <div key={sc.id} mix={depRow}>
            <div mix={rowMain}>
              <span mix={pathSequenceText}>
                {sc.events.length > 0
                  ? sc.events.map(formatExecutionEventLabel).join(' → ')
                  : 'Completes directly'}
              </span>
            </div>
            <StatusBadge
              tone={sc.outcome === 'complete' ? 'success' : 'warning'}
              icon={sc.outcome === 'complete' ? 'check' : 'alert'}
              label={sc.outcome === 'complete' ? 'Completes' : 'Ends in error'}
            />
          </div>
        ))}
      </div>
    </div>
  )
}

export function renderContractTesterTab(props: ContractTesterPanelProps): RemixNode {
  const rules = collectRuleSteps(props.doc.steps)
  return (
    <div mix={panelStack}>
      {renderRiskPreflightBanner(props.riskAssessment, props.riskLoading, props.canRunLive)}
      {renderContractInputCard(props, rules)}

      {props.liveResult ? (
        <Banner
          tone={props.liveResult.tone}
          headline={props.liveResult.summary}
          guidance={props.liveResult.detail}
        />
      ) : null}

      {props.dryRun ? (
        <div mix={cardBox}>
          <div mix={rowBetween}>
            <div mix={cardTitle}>Dry-Run Validation & Step Trace</div>
            <StatusBadge
              tone={props.dryRun.valid ? 'success' : 'danger'}
              icon={props.dryRun.valid ? 'checkCircle' : 'xCircle'}
              label={props.dryRun.valid ? 'Contract Valid' : 'Contract Errors'}
            />
          </div>
          {props.dryRunOutOfDate ? (
            <Banner tone="warning" headline="Dry run is out of date" guidance="Run it again." />
          ) : null}
          {props.dryRun.issues.map((issue) => (
            <div
              key={`${issue.field}:${issue.message}`}
              mix={issue.severity === 'error' ? errText : driftItem}
            >
              [{issue.severity.toUpperCase()}] {issue.field}: {issue.message}
            </div>
          ))}
          <div mix={listCol}>
            {props.dryRun.trace.map((step, i) => (
              <div key={`${step.stepId}-${i}`} mix={traceRow}>
                <StatusBadge tone="info" icon="dot" label={`#${i + 1}`} />
                <div mix={rowMain}>
                  <div mix={depName}>
                    {step.stepName} <span mix={mutedText}>({step.stepType})</span>
                  </div>
                  <div mix={mutedText}>{step.note}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}

export interface DiffAndSourcePanelProps {
  readonly doc?: OrchestrationDocument | undefined
  readonly sourceFingerprint?: string | undefined
  readonly analysis?: OrchestrationGraphAnalysis | undefined
  readonly diffs: readonly OrchestrationDiffEntry[]
  readonly graphDiff?: GraphStructuralDiffSummary | undefined
  readonly lintIssues: readonly OrchestrationLintIssue[]
  readonly sourceFormat: SourceViewFormat
  readonly metadataOverride?: Readonly<Record<string, unknown>> | undefined
  readonly onChangeSourceFormat: (format: SourceViewFormat) => void
  readonly onJumpToStepPath?: ((path: string) => void) | undefined
}

function sourceContentForFormat(
  doc: OrchestrationDocument | undefined,
  analysis: OrchestrationGraphAnalysis | undefined,
  format: SourceViewFormat,
  metadataOverride?: Readonly<Record<string, unknown>>,
): string {
  switch (format) {
    case 'metadata':
      return JSON.stringify(
        metadataOverride ?? (doc ? serializeOrchestrationMetadata(doc) : {}),
        null,
        2,
      )
    case 'mermaid':
      return analysis?.mermaidFlowchart ?? ''
    case 'xstate':
      return JSON.stringify(analysis?.xstateConfig ?? {}, null, 2)
  }
}

export function renderDiffAndSourceTab(props: DiffAndSourcePanelProps): RemixNode {
  const { doc, analysis, diffs, graphDiff, lintIssues, sourceFormat, onChangeSourceFormat } = props
  const effectiveFormat: SourceViewFormat = analysis ? sourceFormat : 'metadata'
  const sourceText = sourceContentForFormat(doc, analysis, effectiveFormat, props.metadataOverride)
  const fingerprint = props.sourceFingerprint ?? doc?.sourceFingerprint ?? ''
  return (
    <div mix={panelStack}>
      <div mix={splitGrid}>
        <div mix={compactCardBox}>
          <div mix={rowBetween}>
            <div mix={cardTitle}>Schema-Aware Diff ({diffs.length})</div>
            <code mix={monoChip} title="Source snapshot fingerprint">
              Snapshot {fingerprint}
            </code>
          </div>
          {diffs.length === 0 ? (
            <div mix={okSmall}>Draft matches immutable wire snapshot cleanly (zero changes).</div>
          ) : (
            <div mix={listCol}>
              {graphDiff ? (
                <div mix={mutedText}>
                  Graph delta: +{graphDiff.addedNodeIds.length}/-{graphDiff.removedNodeIds.length}{' '}
                  nodes, +{graphDiff.addedEdgeIds.length}/-{graphDiff.removedEdgeIds.length} edges
                </div>
              ) : null}
              {diffs.map((entry) => {
                const badge = diffBadge(entry.kind)
                return (
                  <div key={`${entry.kind}:${entry.path}`} mix={depRow}>
                    <div mix={depName}>{entry.summary}</div>
                    <StatusBadge tone={badge.tone} icon={badge.icon} label={entry.kind} />
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <div mix={compactCardBox}>
          <div mix={cardTitle}>Static Preflight Lint ({lintIssues.length})</div>
          {lintIssues.length === 0 ? (
            <div mix={okSmall}>No lint issues detected.</div>
          ) : (
            <div mix={listCol}>
              {lintIssues.map((issue) => {
                const badge = lintBadge(issue.severity)
                const isStepPath = /^steps\[\d+\]/.test(issue.path)
                return (
                  <div key={`${issue.code}:${issue.path}`} mix={depRow}>
                    <div mix={rowMain}>
                      <div mix={depName}>{issue.message}</div>
                      <code mix={monoChip}>
                        {issue.code} · {issue.path}
                      </code>
                    </div>
                    <div mix={btnRow}>
                      <StatusBadge tone={badge.tone} icon={badge.icon} label={issue.severity} />
                      {isStepPath && props.onJumpToStepPath ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onPress={() => props.onJumpToStepPath?.(issue.path)}
                        >
                          Inspect step →
                        </Button>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      <div mix={cardBox}>
        <div mix={rowBetween}>
          <div mix={cardTitle}>Lossless Export & Graph Source</div>
          <div mix={btnRow}>
            {analysis ? (
              <SegmentedControl<SourceViewFormat>
                ariaLabel="Source view format"
                value={effectiveFormat}
                options={(['metadata', 'mermaid', 'xstate'] as const).map((fmt) => ({
                  value: fmt,
                  label: SOURCE_FORMAT_LABELS[fmt],
                }))}
                onChange={onChangeSourceFormat}
              />
            ) : null}
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                void navigator.clipboard?.writeText(sourceText).catch(() => undefined)
              }}
            >
              Copy Source
            </Button>
          </div>
        </div>
        <pre mix={codePre}>{sourceText}</pre>
      </div>
    </div>
  )
}

export type InspectorKind = 'start' | 'end' | 'step' | 'none' | 'component'
export type InspectorOpenSections = Readonly<Record<InspectorKind, readonly string[]>>

export const DEFAULT_INSPECTOR_OPEN_SECTIONS: InspectorOpenSections = {
  start: ['inputs', 'identity'],
  end: ['outputs'],
  step: ['step', 'mappings'],
  none: ['identity'],
  component: ['identity'],
}

const EDITABLE_LIFECYCLES = new Set<UdoLifecycleState>(['reserved', 'personal', 'draft', 'rework'])

function queryMatcher(query = '') {
  return (...values: (string | undefined)[]) =>
    values.some((value) => value !== undefined && matchesQuery(value, query))
}

interface ShellSection {
  readonly id: string
  readonly title: string
  readonly summary?: readonly InspectorFact[] | undefined
  /** Matching options or rows; 0 hides the section while the filter is non-empty. */
  readonly matches: number
  readonly body: RemixNode
}

interface InspectorShellProps {
  readonly filterQuery?: string | undefined
  readonly filterField: RemixNode
  readonly openSections: InspectorOpenSections
  readonly onToggleSection: (kind: InspectorKind, id: string) => void
  readonly onClearFilter: () => void
  readonly inspectorWide?: boolean | undefined
  readonly canWidenInspector?: boolean | undefined
  readonly onToggleInspectorWidth?: (() => void) | undefined
}

interface ShellParts {
  readonly header: RemixNode
  readonly banner: RemixNode
  readonly sections: readonly ShellSection[]
  readonly kept: readonly KeptAsSavedEntry[]
}

function renderShell(props: InspectorShellProps, kind: InspectorKind, parts: ShellParts) {
  const query = props.filterQuery ?? ''
  const filtering = query.trim() !== ''
  const visible = filtering ? parts.sections.filter((s) => s.matches > 0) : parts.sections
  const matchCount = visible.reduce((n, s) => n + s.matches, parts.kept.length)
  return (
    <div mix={inspectorShell}>
      {parts.header}
      {props.filterField}
      {renderFilterStatus({ query, matchCount, onClear: props.onClearFilter })}
      {parts.banner}
      <div mix={sectionStack}>
        {visible.map((section) =>
          renderInspectorSection({
            ...section,
            id: `inspector-${kind}-${section.id}`,
            expanded: filtering || props.openSections[kind].includes(section.id),
            onToggle: () => props.onToggleSection(kind, section.id),
          }),
        )}
      </div>
      <KeptAsSavedSection entries={parts.kept} variant="inspector" />
    </div>
  )
}

const GLYPH_TINT: Readonly<Record<Tone, readonly [ReturnType<typeof css>, string]>> = {
  info: [css({ background: color.brandTint }), color.brand],
  success: [css({ background: color.successTint }), color.success],
  warning: [css({ background: color.warningTint }), color.warning],
  danger: [css({ background: color.dangerTint }), color.danger],
  neutral: [css({ background: color.neutralTint }), color.neutral],
}

interface InspectorHeaderActions {
  readonly onClose: () => void
  readonly inspectorWide?: boolean | undefined
  readonly canWidenInspector?: boolean | undefined
  readonly onToggleInspectorWidth?: (() => void) | undefined
}

function renderInspectorHeader(
  glyph: { readonly tone: Tone; readonly icon: IconName; readonly label?: string },
  title: string,
  actions: InspectorHeaderActions,
): RemixNode {
  const [tint, ink] = GLYPH_TINT[glyph.tone]
  const widthLabel = actions.inspectorWide ? 'Narrow inspector' : 'Widen inspector'
  return (
    <header mix={inspectorHeader}>
      <span mix={[glyphDisc, tint]}>
        <Icon name={glyph.icon} size={13} color={ink} />
      </span>
      <span mix={headerTitleRow}>
        <h2 mix={headerTitle}>{title}</h2>
        {glyph.label ? <span mix={mutedText}>{glyph.label}</span> : null}
      </span>
      {actions.canWidenInspector && actions.onToggleInspectorWidth ? (
        <Tooltip label={widthLabel} align="end">
          <Button
            variant="ghost"
            size="sm"
            ariaLabel={widthLabel}
            onPress={actions.onToggleInspectorWidth}
          >
            <Icon name={actions.inspectorWide ? 'minimize' : 'maximize'} size={14} />
          </Button>
        </Tooltip>
      ) : null}
      <Tooltip label="Close inspector" align="end">
        <Button variant="ghost" size="sm" ariaLabel="Close inspector" onPress={actions.onClose}>
          <Icon name="x" size={14} />
        </Button>
      </Tooltip>
    </header>
  )
}

function filteredSettings(
  family: StudioComponentId,
  raw: Readonly<Record<string, unknown>>,
  query = '',
) {
  const matches = queryMatcher(query)
  return extractKeptAsSavedEntries(family, raw).filter(({ path, note, key }) =>
    matches('Kept as saved', path, note, key.replaceAll(/([a-z])([A-Z])/g, '$1 $2')),
  )
}

export interface InspectorProps extends InspectorShellProps {
  readonly doc: OrchestrationDocument
  readonly componentId?: StudioComponentId | undefined
  readonly selection?: CanvasSelection | undefined
  readonly step?: OrchestrationStepNode | undefined
  readonly readOnly?: boolean | undefined
  readonly security?: UdoActionSecurity | undefined
  readonly monitorUrl?: string | undefined
  readonly wireMapperOpen?: boolean | undefined
  readonly samplePayload?: Readonly<Record<string, unknown>> | undefined
  readonly expandedMappingIndex?: number | undefined
  readonly onClose: () => void
  readonly onReserve: () => void
  readonly onToggleWireMapper?: (() => void) | undefined
  readonly onToggleMappingRow?: ((index: number | undefined) => void) | undefined
  readonly onOpenStepUdo?: ((step: OrchestrationStepNode) => void) | undefined
  readonly onUpdateStep: (updater: (step: OrchestrationStepNode) => OrchestrationStepNode) => void
  readonly onUpsertTransformation: (index: number | undefined, tr: StepTransformation) => void
  readonly onRemoveTransformation: (index: number) => void
  readonly onAddInput: (input: OrchestrationInputSpec) => void
  readonly onRemoveInput: (name: string) => void
}

function renderUdoIdentityCard(
  identity: Pick<OrchestrationDocument, 'omwObjectName' | 'productCode' | 'lifecycle'>,
  security: UdoActionSecurity | undefined,
  monitorUrl: string | undefined,
  query: string | undefined,
): RemixNode {
  const label = `UDO Identity ${identity.omwObjectName} Sys ${identity.productCode} ${formatLifecycleLabel(identity.lifecycle)}`
  if (!queryMatcher(query)(label)) {
    return null
  }
  return (
    <div mix={denseListCol}>
      <div mix={rowBetween}>
        <StatusBadge
          tone={identity.lifecycle === 'shared' ? 'success' : 'warning'}
          icon={identity.lifecycle === 'shared' ? 'checkCircle' : 'clock'}
          label={formatLifecycleLabel(identity.lifecycle)}
        />
      </div>
      <div mix={kvRow}>
        <code mix={monoChip}>{identity.omwObjectName}</code>
        <span mix={mutedText}>Sys {identity.productCode}</span>
      </div>
      {security ? (
        <div mix={secRow}>
          <StatusBadge
            tone={security.createAuthority ? 'success' : 'neutral'}
            icon={security.createAuthority ? 'check' : 'minusCircle'}
            label="Create"
          />
          <StatusBadge
            tone={security.reserveAuthority ? 'success' : 'neutral'}
            icon={security.reserveAuthority ? 'check' : 'minusCircle'}
            label="Reserve"
          />
          <StatusBadge
            tone={security.publishAuthority ? 'success' : 'neutral'}
            icon={security.publishAuthority ? 'check' : 'minusCircle'}
            label="Publish"
          />
        </div>
      ) : null}
      {monitorUrl ? (
        <a href={monitorUrl} target="_blank" rel="noreferrer" mix={linkAnchor}>
          Open Native Orchestrator Monitor ↗
        </a>
      ) : null}
    </div>
  )
}

function renderMappingEditorBody(
  step: OrchestrationStepNode,
  tr: StepTransformation,
  idx: number,
  sources: readonly string[],
  onUpsert: (index: number | undefined, tr: StepTransformation) => void,
  onRemove: (index: number) => void,
): RemixNode {
  return (
    <div mix={mappingEditorBody}>
      <TextField
        id={`tr-in-${step.id}-${idx}`}
        label="Step Input"
        value={tr.target}
        onChange={(target) => onUpsert(idx, { ...tr, target })}
      />
      <SelectField
        id={`tr-src-${step.id}-${idx}`}
        label="Map From"
        value={tr.source}
        options={[
          ...(sources.includes(tr.source) ? [] : [{ value: tr.source, label: tr.source }]),
          ...sources.map((s) => ({ value: s, label: s })),
        ]}
        onChange={(source) => onUpsert(idx, { ...tr, source })}
      />
      <TextField
        id={`tr-def-${step.id}-${idx}`}
        label="Default Value (optional)"
        value={tr.defaultValue ?? ''}
        onChange={(val) => onUpsert(idx, { ...tr, defaultValue: val || undefined })}
      />
      <Button size="sm" variant="ghost" onPress={() => onRemove(idx)}>
        Remove Mapping
      </Button>
    </div>
  )
}

function renderTransformationMapper(props: InspectorProps, step: OrchestrationStepNode): RemixNode {
  const {
    doc,
    expandedMappingIndex,
    wireMapperOpen = false,
    samplePayload,
    onToggleMappingRow,
    onToggleWireMapper,
    onUpsertTransformation: onUpsert,
    onRemoveTransformation: onRemove,
    onUpdateStep,
  } = props
  const matches = queryMatcher(props.filterQuery)
  const sources = collectMappableSources(doc)
  const wireModal =
    wireMapperOpen && onToggleWireMapper ? (
      <ModalDialog
        title={`Visual Wire Mapper — ${step.name}`}
        subtitle="Connect upstream outputs to step inputs."
        size="xl"
        onCancel={onToggleWireMapper}
        footer={
          <Button size="sm" variant="primary" onPress={onToggleWireMapper}>
            Done
          </Button>
        }
      >
        <WireMapper
          key={step.id}
          doc={doc}
          step={step}
          samplePayload={samplePayload}
          onUpsertTransformation={onUpsert}
          onRemoveTransformation={onRemove}
          onUpdateIterateOver={(iterateOver) => onUpdateStep((s) => ({ ...s, iterateOver }))}
        />
      </ModalDialog>
    ) : null

  let body: RemixNode
  if (wireMapperOpen && !onToggleWireMapper) {
    body = (
      <WireMapper
        key={step.id}
        doc={doc}
        step={step}
        samplePayload={samplePayload}
        onUpsertTransformation={onUpsert}
        onRemoveTransformation={onRemove}
        onUpdateIterateOver={(iterateOver) => onUpdateStep((s) => ({ ...s, iterateOver }))}
      />
    )
  } else if (step.transformations.length === 0) {
    body = <div mix={mutedText}>No input mappings configured.</div>
  } else {
    const sourceOrder = new Map(sources.map((src, order) => [src, order]))
    const orderedRows = step.transformations
      .map((tr, idx) => ({
        tr,
        idx,
        srcOrder: sourceOrder.get(tr.source) ?? Number.MAX_SAFE_INTEGER,
      }))
      .filter(({ tr }) => matches('Input mappings', tr.source, tr.target))
      .sort((a, b) => a.srcOrder - b.srcOrder || a.idx - b.idx)
    body = (
      <div mix={mappingTable}>
        {orderedRows.map(({ tr, idx }) => {
          const isOpen = expandedMappingIndex === idx
          return (
            <div key={`${step.id}-tr-${idx}`} mix={mappingRowShell}>
              <button
                type="button"
                aria-expanded={isOpen}
                mix={[
                  isOpen ? mappingSummaryBtnOpen : mappingSummaryBtn,
                  on('click', () => onToggleMappingRow?.(isOpen ? undefined : idx)),
                ]}
              >
                <span mix={mappingFlowText}>
                  <code mix={mappingSrcCode}>{tr.source}</code>
                  <span mix={mappingArrow} aria-hidden="true">
                    →
                  </span>
                  <code mix={mappingDstCode}>{tr.target}</code>
                </span>
                <span mix={mutedTiny}>{isOpen ? 'Done' : 'Edit'}</span>
              </button>
              {isOpen ? renderMappingEditorBody(step, tr, idx, sources, onUpsert, onRemove) : null}
            </div>
          )
        })}
      </div>
    )
  }
  return (
    <div mix={denseListCol}>
      <div mix={rowBetween}>
        <div mix={btnRow}>
          {onToggleWireMapper ? (
            <SegmentedControl<'table' | 'wire'>
              ariaLabel="Mapping editor view"
              size="xs"
              value={wireMapperOpen ? 'wire' : 'table'}
              options={[
                { value: 'table', label: 'Table' },
                { value: 'wire', label: 'Visual Wire' },
              ]}
              onChange={(next) => {
                if ((next === 'wire') !== wireMapperOpen) {
                  onToggleWireMapper()
                }
              }}
            />
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            onPress={() => {
              const nextIndex = step.transformations.length
              onUpsert(undefined, {
                target: `Param${nextIndex + 1}`,
                source: sources[0] ?? 'Input1',
                extra: {},
              })
              onToggleMappingRow?.(nextIndex)
            }}
          >
            + Add mapping
          </Button>
        </div>
      </div>
      {body}
      {wireModal}
    </div>
  )
}

function renderOrchestrationInputsCard(
  doc: OrchestrationDocument,
  onAddInput: (input: OrchestrationInputSpec) => void,
  onRemoveInput: (name: string) => void,
  readOnly = false,
  query = '',
): ShellSection {
  const matches = queryMatcher(query)
  const inputs = doc.inputs.filter((i) => matches('Inputs', i.name, i.type))
  const required = doc.inputs.filter((i) => i.required).length
  const body = (
    <div mix={denseListCol}>
      <div mix={rowBetween}>
        {!readOnly ? (
          <Button
            size="sm"
            variant="secondary"
            onPress={() =>
              onAddInput({
                name: `Input_${doc.inputs.length + 1}`,
                type: 'String' satisfies OrchestrationDataType,
                required: false,
                extra: {},
              })
            }
          >
            + Input
          </Button>
        ) : null}
      </div>
      {doc.inputs.length === 0 ? (
        <div mix={mutedText}>No inputs declared.</div>
      ) : (
        <div mix={denseListCol}>
          {inputs.map((inp) => (
            <div key={inp.name} mix={compactInputRow}>
              <div mix={inputMetaWrap}>
                <code mix={monoChip}>{inp.name}</code>
                <span mix={mutedTiny}>{inp.type}</span>
              </div>
              {!readOnly ? (
                <button
                  type="button"
                  aria-label={`Remove input ${inp.name}`}
                  title={`Remove input ${inp.name}`}
                  mix={[iconRemoveBtn, on('click', () => onRemoveInput(inp.name))]}
                >
                  <Icon name="x" size={12} />
                </button>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  )
  return {
    id: 'inputs',
    title: 'Inputs',
    summary: [{ count: doc.inputs.length, noun: 'input' }, required ? `${required} required` : ''],
    matches: inputs.length || (matches('Inputs') ? 1 : 0),
    body,
  }
}

function advancedFields(step: OrchestrationStepNode, props: InspectorProps, expanded: boolean) {
  const { onUpdateStep } = props
  const matches = queryMatcher(props.filterQuery)
  const fields = expanded
    ? [
        matches('Iteration', 'Iterate Over Input Array', step.iterateOver) && (
          <TextField
            id={`insp-step-iter-${step.id}`}
            label="Iterate Over Input Array"
            value={step.iterateOver ?? ''}
            onChange={(val) => onUpdateStep((s) => ({ ...s, iterateOver: val || undefined }))}
          />
        ),
        matches('Auto-Retry on Failure') && (
          <SelectField
            id={`insp-step-retry-${step.id}`}
            label="Auto-Retry on Failure"
            value={String(step.retryCount ?? 0)}
            options={[
              { value: '0', label: 'No retries (fail fast)' },
              { value: '1', label: '1 retry' },
              { value: '2', label: '2 retries' },
              { value: '3', label: '3 retries' },
              { value: '5', label: '5 retries' },
            ]}
            onChange={(val) => {
              const parsed = Number.parseInt(val, 10)
              onUpdateStep((s) => ({
                ...s,
                retryCount: Number.isFinite(parsed) && parsed > 0 ? parsed : undefined,
              }))
            }}
          />
        ),
        matches('Error handling', 'Exception / Fallback Orchestration UDO', step.errorHandler) && (
          <TextField
            id={`insp-step-err-${step.id}`}
            label="Exception / Fallback Orchestration UDO"
            value={step.errorHandler ?? ''}
            onChange={(val) => onUpdateStep((s) => ({ ...s, errorHandler: val || undefined }))}
          />
        ),
        matches('Error handling', 'Continue orchestration on step error') && (
          <SwitchField
            id={`insp-step-coe-${step.id}`}
            label="Continue orchestration on step error"
            checked={step.continueOnError === true}
            onChange={(val) =>
              onUpdateStep((s) => ({ ...s, continueOnError: val ? true : undefined }))
            }
          />
        ),
      ]
    : []
  return fields
}

function renderSelectedStepBody(props: InspectorProps, step: OrchestrationStepNode) {
  const matches = queryMatcher(props.filterQuery)
  function renderHeader() {
    return (
      <div mix={rowBetween}>
        {step.udoName && props.onOpenStepUdo ? (
          <Button size="sm" variant="ghost" onPress={() => props.onOpenStepUdo?.(step)}>
            Open UDO →
          </Button>
        ) : null}
      </div>
    )
  }
  const fields = [
    matches('Step Name', step.name) && (
      <TextField
        id={`insp-step-name-${step.id}`}
        label="Step Name"
        value={step.name}
        onChange={(name) => props.onUpdateStep((s) => ({ ...s, name }))}
      />
    ),
    matches('Target UDO Name', 'Open UDO', step.udoName) && (
      <TextField
        id={`insp-step-udo-${step.id}`}
        label="Target UDO Name"
        value={step.udoName ?? ''}
        onChange={(val) => props.onUpdateStep((s) => ({ ...s, udoName: val || undefined }))}
      />
    ),
    matches('Description', step.description) && (
      <TextField
        id={`insp-step-desc-${step.id}`}
        label="Description"
        value={step.description ?? ''}
        onChange={(description) => props.onUpdateStep((s) => ({ ...s, description }))}
      />
    ),
  ]
  const advancedOpen =
    Boolean(props.filterQuery?.trim()) || props.openSections.step.includes('advanced')
  const advanced = advancedFields(step, props, advancedOpen).filter(Boolean)
  const body = (
    <div mix={inspectorBody}>
      {matches('Target UDO Name', 'Open UDO', step.udoName) ? renderHeader() : null}
      {fields}
    </div>
  )
  return [
    { id: 'step', title: 'Step', matches: fields.filter(Boolean).length, body },
    mappingsSection(props, step, renderTransformationMapper(props, step)),
    {
      id: 'advanced',
      title: 'Iteration & Error Handling',
      summary: [{ count: step.retryCount ?? 0, noun: { one: 'retry', other: 'retries' } }],
      matches: advanced.length,
      body: <div mix={listCol}>{advanced}</div>,
    },
  ]
}

function mappingsSection(props: InspectorProps, step: OrchestrationStepNode, body: RemixNode) {
  const matches = queryMatcher(props.filterQuery)
  const rows = step.transformations.filter((tr) => matches('Input mappings', tr.source, tr.target))
  return {
    id: 'mappings',
    title: 'Mappings',
    summary: [{ count: step.transformations.length, noun: 'mapping' }],
    matches: rows.length || (matches('Input mappings') ? 1 : 0),
    body,
  }
}

function renderReadOnlySelectedStepBody(props: InspectorProps, step: OrchestrationStepNode) {
  const matches = queryMatcher(props.filterQuery)
  const fields = [
    ['Name', step.name],
    ['Target UDO Name', step.udoName],
    ['Description', step.description],
  ].filter(([label, value]) => matches(label, value))
  const rows = step.transformations.filter((tr) => matches('Input mappings', tr.source, tr.target))
  const details = (
    <>
      <Banner
        tone="info"
        headline="Read-only: stored under a non-Rule step"
        guidance="This step is stored under a step that is not a Rule, so it cannot be changed here."
      />
      <div mix={rowBetween}>
        {step.udoName && props.onOpenStepUdo ? (
          <Button size="sm" variant="ghost" onPress={() => props.onOpenStepUdo?.(step)}>
            Open UDO →
          </Button>
        ) : null}
      </div>
      <div mix={inspectorDividerSection}>
        {fields.map(([label, value]) => (
          <div key={label} mix={kvRow}>
            <span mix={mutedTiny}>{label}</span>
            <span mix={readOnlyValueText}>{value ?? 'Not set'}</span>
          </div>
        ))}
      </div>
    </>
  )
  const mappings =
    rows.length || matches('Input mappings') ? (
      <div mix={listCol}>
        {rows.length === 0 ? (
          <div mix={mutedText}>No input mappings configured.</div>
        ) : (
          <div mix={denseListCol}>
            {rows.map((tr, idx) => (
              <div key={`${step.id}-readonly-tr-${idx}`} mix={compactInputRow}>
                <span mix={mappingFlowText}>
                  <code mix={mappingSrcCode}>{tr.source}</code>
                  <span mix={mappingArrow} aria-hidden="true">
                    →
                  </span>
                  <code mix={mappingDstCode}>{tr.target}</code>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    ) : null
  return [
    {
      id: 'step',
      title: 'Step',
      matches: fields.length,
      body: <div mix={inspectorBody}>{details}</div>,
    },
    mappingsSection(props, step, mappings),
  ]
}

function renderOrchestrationOutputsSection(doc: OrchestrationDocument, query = ''): ShellSection {
  const matches = queryMatcher(query)
  const all = extractEffectiveOrchestrationOutputs(doc)
  const effectiveOutputs = all.filter((out) =>
    matches('Orchestration Outputs', out.name, out.source),
  )
  const body = (
    <div mix={listCol}>
      {all.length === 0 ? <div mix={mutedText}>No outputs selected</div> : null}
      <div mix={denseListCol}>
        {effectiveOutputs.map((out) => (
          <div key={out.name} mix={compactInputRow}>
            <code mix={monoChip}>{out.name}</code>
            {out.source ? <span mix={mutedTiny}>{out.source}</span> : null}
          </div>
        ))}
      </div>
    </div>
  )
  return {
    id: 'outputs',
    title: 'Outputs',
    summary: [{ count: all.length, noun: 'output' }],
    matches: effectiveOutputs.length || (matches('Orchestration Outputs') ? 1 : 0),
    body,
  }
}

function identitySection(body: RemixNode): ShellSection {
  return { id: 'identity', title: 'UDO Identity', matches: body === null ? 0 : 1, body }
}

export interface ComponentInspectorProps extends InspectorShellProps {
  readonly identity: WorkbenchDocumentIdentity
  readonly rawSnapshot: Readonly<Record<string, unknown>>
  readonly includeKeptAsSaved?: boolean | undefined
  readonly security?: UdoActionSecurity | undefined
  readonly monitorUrl?: string | undefined
}

/** Family-native inspector for non-orchestration UDOs (zero OrchestrationDocument projection). */
export function renderComponentInspector(props: ComponentInspectorProps): RemixNode {
  const { filterQuery, security, monitorUrl } = props
  const keptEntries =
    props.includeKeptAsSaved === true
      ? filteredSettings(props.identity.family, props.rawSnapshot, filterQuery)
      : []
  const identity = renderUdoIdentityCard(props.identity, security, monitorUrl, filterQuery)
  return renderShell(props, 'component', {
    header: null,
    banner: null,
    sections: [identitySection(identity)],
    kept: keptEntries,
  })
}

function inspectorSections(props: InspectorProps, kind: InspectorKind) {
  const { doc, step, security, monitorUrl, filterQuery, onAddInput, onRemoveInput } = props
  const readOnly = props.readOnly === true
  if (kind === 'step' && step) {
    return readOnly
      ? renderReadOnlySelectedStepBody(props, step)
      : renderSelectedStepBody(props, step)
  }
  const identity = identitySection(renderUdoIdentityCard(doc, security, monitorUrl, filterQuery))
  if (kind !== 'start' && kind !== 'end') {
    return [identity]
  }
  const inputs = renderOrchestrationInputsCard(
    doc,
    onAddInput,
    onRemoveInput,
    readOnly,
    filterQuery,
  )
  const outputs = renderOrchestrationOutputsSection(doc, filterQuery)
  return kind === 'end' ? [outputs, inputs, identity] : [inputs, outputs, identity]
}

function inspectorHeaderFor(props: InspectorProps, kind: InspectorKind): RemixNode {
  if (kind === 'start' || kind === 'end') {
    const glyph = { tone: 'info', icon: kind === 'start' ? 'play' : 'checkCircle' } as const
    return renderInspectorHeader(glyph, kind === 'start' ? 'Start' : 'End', props)
  }
  const { step } = props
  return step ? renderInspectorHeader(stepKindBadge(step), step.name, props) : null
}

/** One shell for Start, End, a step or no selection: header, filter, reserve banner, sections. */
export function renderInspector(props: InspectorProps): RemixNode {
  const { doc, step, selection } = props
  let kind: InspectorKind = step ? 'step' : 'none'
  if (selection?.kind === 'start' || selection?.kind === 'end') {
    kind = selection.kind
  }
  const isOrchestration = (props.componentId ?? 'orchestration') === 'orchestration'
  return renderShell(props, kind, {
    header: inspectorHeaderFor(props, kind),
    banner: renderReserveBanner({
      editable: EDITABLE_LIFECYCLES.has(doc.lifecycle),
      canReserve: props.security?.reserveAuthority,
      onReserve: props.onReserve,
    }),
    sections: inspectorSections(props, kind),
    kept:
      kind !== 'step' && isOrchestration
        ? filteredSettings('orchestration', doc.rawSnapshot, props.filterQuery)
        : [],
  })
}

const panelStack = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '10px',
  minWidth: 0,
  alignContent: 'start',
})
const inspectorShell = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '10px',
  minWidth: 0,
  alignContent: 'start',
})
const sectionStack = css({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 })
const inspectorHeader = css({ display: 'flex', alignItems: 'center', gap: '8px', height: '44px' })
const glyphDisc = css({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flex: '0 0 auto',
  width: '24px',
  height: '24px',
  borderRadius: density.radiusPill,
})
const headerTitleRow = css({
  display: 'flex',
  alignItems: 'baseline',
  gap: '8px',
  flex: 1,
  minWidth: 0,
})
const headerTitle = css({ margin: 0, fontSize: typeScale.md, fontWeight: 600, color: color.text })
const inspectorBody = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '10px',
  minWidth: 0,
  alignContent: 'start',
})
const inspectorDividerSection = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '8px',
  paddingTop: '10px',
  borderTop: `1px solid ${color.border}`,
  minWidth: 0,
})
const cardBox = css({
  display: 'grid',
  gap: '8px',
  padding: '12px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  minWidth: 0,
})
const cardTitle = css({ fontSize: typeScale.sm, fontWeight: 700, color: color.text })
const splitGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
  gap: '10px',
  alignItems: 'start',
})
const splitGridWideLeft = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1.75fr) minmax(240px, 1fr)',
  gap: '10px',
  alignItems: 'start',
  '@media (max-width: 820px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
})
const listCol = css({ display: 'grid', gap: '6px' })
const rowBetween = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const btnRow = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' })
const usageRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '8px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const depRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '6px 8px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
})
const traceRow = css({
  display: 'flex',
  alignItems: 'flex-start',
  gap: '8px',
  padding: '6px 8px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
})
const rowMain = css({ display: 'grid', gap: '3px', flex: 1, minWidth: 0 })
const rowHeadline = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' })
const depName = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.text })
const monoChip = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  padding: '1px 5px',
  borderRadius: '4px',
  background: color.page,
  color: color.textSecondary,
})
const mutedText = css({ fontSize: typeScale.xs, color: color.textSecondary })
const okSmall = css({ fontSize: typeScale.xs, color: color.success })
const driftCol = css({ display: 'grid', gap: '2px' })
const driftItem = css({ fontSize: typeScale.xs, color: color.warning })
const errText = css({ fontSize: typeScale.xs, color: color.danger })
const ruleSwitchRow = css({ display: 'flex', flexWrap: 'wrap', gap: '12px', paddingTop: '4px' })
const codePre = css({
  margin: 0,
  padding: '10px',
  borderRadius: '6px',
  background: color.page,
  border: `1px solid ${color.border}`,
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  lineHeight: 1.5,
  overflowX: 'auto',
  maxHeight: '440px',
  color: color.text,
})
const kvRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  fontSize: typeScale.xs,
})
const secRow = css({ display: 'flex', flexWrap: 'wrap', gap: '6px', paddingTop: '4px' })
const mappingTable = css({
  display: 'grid',
  gap: '4px',
})
const mappingRowShell = css({
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  overflow: 'hidden',
})
const mappingSummaryBtn = css({
  appearance: 'none',
  width: '100%',
  border: 'none',
  background: 'transparent',
  padding: '6px 8px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  cursor: 'pointer',
  fontFamily: 'inherit',
  textAlign: 'left',
  '&:hover': { background: color.surface },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-2px' },
})
const mappingSummaryBtnOpen = css({
  appearance: 'none',
  width: '100%',
  border: 'none',
  borderBottom: `1px solid ${color.border}`,
  background: color.brandTint,
  padding: '6px 8px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  cursor: 'pointer',
  fontFamily: 'inherit',
  textAlign: 'left',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-2px' },
})
const mappingFlowText = css({
  display: 'flex',
  alignItems: 'center',
  gap: '4px',
  minWidth: 0,
  overflow: 'hidden',
})
const mappingSrcCode = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
const mappingArrow = css({ fontSize: typeScale.xxs, color: color.brand, flexShrink: 0 })
const mappingDstCode = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.text,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
})
const mappingEditorBody = css({
  display: 'grid',
  gap: '6px',
  padding: '8px',
  background: color.surface,
})
const compactCardBox = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '6px',
  padding: '10px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  minWidth: 0,
})
const denseListCol = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '4px',
  minWidth: 0,
})
const compactInputRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  padding: '3px 7px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  minWidth: 0,
  overflow: 'hidden',
})
const iconRemoveBtn = css({
  appearance: 'none',
  flexShrink: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '24px',
  height: '24px',
  padding: 0,
  borderRadius: '4px',
  border: '1px solid transparent',
  background: 'transparent',
  color: color.textSecondary,
  cursor: 'pointer',
  '&:hover': { background: color.dangerTint, borderColor: color.danger, color: color.danger },
  '&:focus-visible': {
    outline: `2px solid ${color.focus}`,
    outlineOffset: '1px',
    color: color.danger,
  },
})
const inputMetaWrap = css({
  display: 'flex',
  alignItems: 'center',
  gap: '5px',
  minWidth: 0,
  overflow: 'hidden',
})
const mutedTiny = css({ fontSize: typeScale.xxs, color: color.textSecondary })
const readOnlyValueText = css({
  fontSize: typeScale.xs,
  color: color.text,
  textAlign: 'right',
  overflowWrap: 'anywhere',
})
const linkAnchor = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.brand })
const footprintGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
  gap: '8px',
})
const schemaPeekCue = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
  whiteSpace: 'nowrap',
})
const schemaActiveCue = css({
  fontSize: typeScale.xxs,
  fontWeight: 700,
  color: color.brand,
  whiteSpace: 'nowrap',
})
const compactNoticeStrip = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
  padding: '8px 10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const pathSequenceText = css({
  fontSize: typeScale.xs,
  color: color.text,
  lineHeight: 1.45,
})
const guidedFormGrid = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
  alignItems: 'start',
  gap: '10px',
  '@media (max-width: 1120px)': {
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  },
  '@media (max-width: 600px)': {
    gridTemplateColumns: 'minmax(0, 1fr)',
  },
})
