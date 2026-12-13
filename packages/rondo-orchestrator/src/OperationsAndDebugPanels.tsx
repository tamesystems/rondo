import { css, on, type RemixNode } from 'remix/component'

import {
  Banner,
  Button,
  color,
  font,
  Icon,
  StatusBadge,
  type IconName,
  type Tone,
  typeScale,
} from '@tamesystems/rondo-ui'

import type {
  DebugSessionSnapshot,
  FailedRunRecord,
  SchedulerJobHealth,
  SchedulerJobStatus,
} from './debugger-scheduler.ts'
import type {
  JdeObjectTouchpoint,
  OrchestrationNarrativeSummary,
  OrchestrationRiskProfile,
} from './explorer.ts'
import type { OrchestrationTestCase, TestCaseRunResult } from './test-suites.ts'

function riskBadge(profile: OrchestrationRiskProfile): {
  readonly tone: Tone
  readonly icon: IconName
  readonly label: string
} {
  switch (profile) {
    case 'read-only':
      return { tone: 'success', icon: 'checkCircle', label: 'Read-Only Safe' }
    case 'mutates-jde':
      return { tone: 'warning', icon: 'alert', label: 'Mutates JDE Records' }
    case 'external-io':
      return { tone: 'danger', icon: 'external', label: 'External I/O / Script' }
  }
}

function jobStatusBadge(status: SchedulerJobStatus): {
  readonly tone: Tone
  readonly icon: IconName
} {
  switch (status) {
    case 'running':
      return { tone: 'info', icon: 'play' }
    case 'scheduled':
      return { tone: 'success', icon: 'clock' }
    case 'paused':
      return { tone: 'neutral', icon: 'minusCircle' }
    case 'error':
      return { tone: 'danger', icon: 'xCircle' }
  }
}

export interface ExecutiveSummaryOptions {
  readonly footprint?: readonly JdeObjectTouchpoint[] | undefined
  readonly expanded?: boolean | undefined
  readonly onToggleExpanded?: (() => void) | undefined
  readonly onInspectTouchpoint?: ((tp: JdeObjectTouchpoint) => void) | undefined
}

function touchpointAccessVerb(access: JdeObjectTouchpoint['access']): string {
  if (access === 'write') {
    return 'Writes'
  }
  return access === 'external' ? 'Calls' : 'Reads'
}

/** Compact Executive Summary Strip with JDE object footprint pills & collapsible plain-English walkthrough. */
export function renderExecutiveNarrativeCard(
  summary: OrchestrationNarrativeSummary,
  options?: ExecutiveSummaryOptions,
): RemixNode {
  const badge = riskBadge(summary.riskProfile)
  const footprint = options?.footprint ?? []
  const expanded = options?.expanded ?? false
  return (
    <div mix={narrativeCard}>
      <div mix={rowBetween}>
        <div mix={rowLeft}>
          <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} />
          <span mix={bodyText}>{summary.headline}</span>
        </div>
        <div mix={rowLeft}>
          {footprint.length > 0 ? (
            <div mix={footprintRow} aria-label="JDE objects touched">
              {footprint.slice(0, 6).map((tp) => (
                <button
                  key={`${tp.kind}:${tp.objectId}`}
                  type="button"
                  title={`Click to inspect ${tp.objectId} (${tp.sources.join(', ')})`}
                  mix={[
                    footprintChip,
                    ...(tp.access === 'write' ? [footprintChipWrite] : []),
                    on('click', () => options?.onInspectTouchpoint?.(tp)),
                  ]}
                >
                  <span>{touchpointAccessVerb(tp.access)}</span>
                  <code mix={monoChip}>{tp.objectId}</code>
                </button>
              ))}
            </div>
          ) : null}
          {summary.plainSteps.length > 0 && options?.onToggleExpanded ? (
            <Button size="sm" variant="ghost" onPress={options.onToggleExpanded}>
              {expanded ? 'Hide walkthrough' : `Walkthrough (${summary.plainSteps.length})`}
            </Button>
          ) : null}
        </div>
      </div>
      {expanded && summary.plainSteps.length > 0 ? (
        <div mix={walkthroughWrap}>
          <div mix={mutedText}>{summary.blastRadius}</div>
          <ul mix={narrativeList}>
            {summary.plainSteps.slice(0, 10).map((line, idx) => (
              <li key={`${idx}-${line}`} mix={narrativeItem}>
                {line}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

export interface DebuggerControlsProps {
  readonly snapshot: DebugSessionSnapshot
  readonly onStartDebug: () => void
  readonly onStepNext: () => void
  readonly onContinue: () => void
  readonly onStop: () => void
}

function debugStatusTone(status: DebugSessionSnapshot['status']): Tone {
  if (status === 'paused') {
    return 'warning'
  }
  if (status === 'completed') {
    return 'success'
  }
  if (status === 'error') {
    return 'danger'
  }
  return 'neutral'
}

/** Visual step-through debugger bar + watch variables table synced with `<FlowCanvas />`. */
export function renderDebuggerControlsBar(props: DebuggerControlsProps): RemixNode {
  const { snapshot, onStartDebug, onStepNext, onContinue, onStop } = props
  const watchEntries = Object.entries(snapshot.watchVariables)
  return (
    <div mix={cardBox}>
      <div mix={rowBetween}>
        <div mix={rowLeft}>
          <strong mix={cardTitle}>Step Debugger</strong>
          <StatusBadge
            tone={debugStatusTone(snapshot.status)}
            icon={snapshot.status === 'paused' ? 'alert' : 'play'}
            label={`${snapshot.mode.toUpperCase()} · ${snapshot.status}`}
          />
          {snapshot.breakpoints.length > 0 ? (
            <span mix={mutedText}>{snapshot.breakpoints.length} breakpoint(s)</span>
          ) : null}
        </div>
        <div mix={btnRow}>
          <Button size="sm" variant="primary" onPress={onStartDebug}>
            <Icon name="play" size={14} />
            {snapshot.status === 'paused' ? 'Restart Debug' : 'Start Local Debug'}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={snapshot.status !== 'paused'}
            onPress={onStepNext}
          >
            Step Next
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={snapshot.status !== 'paused'}
            onPress={onContinue}
          >
            Continue
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={snapshot.status !== 'paused'}
            onPress={onStop}
          >
            Stop
          </Button>
        </div>
      </div>
      {snapshot.currentStepName ? (
        <div mix={mutedText}>
          Paused at: <strong>{snapshot.currentStepName}</strong> (step #
          {snapshot.currentStepIndex + 1})
        </div>
      ) : null}
      {watchEntries.length > 0 ? (
        <div mix={watchGrid}>
          {watchEntries.slice(0, 8).map(([k, v]) => (
            <div key={k} mix={watchChip}>
              <code mix={monoChip}>{k}</code>
              <span mix={mutedText}>=</span>
              <strong>{typeof v === 'string' ? v : JSON.stringify(v)}</strong>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export interface TestSuitePanelProps {
  readonly cases: readonly OrchestrationTestCase[]
  readonly results: readonly TestCaseRunResult[]
  readonly canRunLive: boolean
  readonly liveBusy: boolean
  readonly onRunDrySuite: () => void
  readonly onRunLiveSuite: () => void
  readonly onCaptureGolden: () => void
}

/** Saved Contract Test Suite runner with pass/fail assertions and sanitized golden fixture capture. */
export function renderTestSuitesCard(props: TestSuitePanelProps): RemixNode {
  const resultMap = new Map(props.results.map((r) => [r.caseId, r]))
  const passCount = props.results.filter((r) => r.passed).length
  return (
    <div mix={cardBox}>
      <div mix={rowBetween}>
        <div mix={rowLeft}>
          <div mix={cardTitle}>Contract Test Suite ({props.cases.length} cases)</div>
          {props.results.length > 0 ? (
            <StatusBadge
              tone={passCount === props.results.length ? 'success' : 'danger'}
              icon={passCount === props.results.length ? 'checkCircle' : 'xCircle'}
              label={`${passCount}/${props.results.length} Passed`}
            />
          ) : null}
        </div>
        <div mix={btnRow}>
          <Button size="sm" variant="primary" onPress={props.onRunDrySuite}>
            Run All Dry-Run Tests
          </Button>
          {props.canRunLive ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={props.liveBusy}
              onPress={props.onRunLiveSuite}
            >
              Run Live Suite
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onPress={props.onCaptureGolden}>
            Export Golden Fixture
          </Button>
        </div>
      </div>
      <div mix={listCol}>
        {props.cases.map((tc) => {
          const res = resultMap.get(tc.id)
          return (
            <div key={tc.id} mix={caseRow}>
              <div mix={rowMain}>
                <div mix={caseName}>{tc.name}</div>
                {tc.description ? <div mix={mutedText}>{tc.description}</div> : null}
                {res ? (
                  <div mix={mutedText}>
                    {res.assertions.map((a) => `${a.passed ? '✓' : '✗'} ${a.message}`).join(' · ')}
                  </div>
                ) : null}
              </div>
              {res ? (
                <StatusBadge
                  tone={res.passed ? 'success' : 'danger'}
                  icon={res.passed ? 'check' : 'xCircle'}
                  label={res.passed ? 'Pass' : 'Fail'}
                />
              ) : (
                <StatusBadge tone="neutral" icon="clock" label="Ready" />
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export interface OperationsTabProps {
  readonly jobs: readonly SchedulerJobHealth[]
  readonly failedRuns?: readonly FailedRunRecord[] | undefined
  readonly monitorUrl?: string | undefined
  readonly statefulUrl?: string | undefined
  readonly workflowUrl?: string | undefined
  readonly onToggleJobPause?: ((jobName: string) => void) | undefined
  readonly onDebugFailedRun?: ((run: FailedRunRecord) => void) | undefined
}

function renderFailedRunsInbox(
  failedRuns: readonly FailedRunRecord[],
  onDebugFailedRun?: (run: FailedRunRecord) => void,
): RemixNode {
  if (failedRuns.length === 0) {
    return null
  }
  return (
    <div mix={cardBox}>
      <div mix={cardTitle}>Failed Runs Inbox — 1-Click Replay ({failedRuns.length})</div>
      <div mix={listCol}>
        {failedRuns.map((run) => (
          <div key={run.runId} mix={[caseRow, caseRowError]}>
            <div mix={rowMain}>
              <div mix={rowLeft}>
                <strong mix={caseName}>{run.orchestrationName}</strong>
                <code mix={monoChip}>{run.runId}</code>
                <StatusBadge tone="danger" icon="clock" label={`${run.durationMs}ms`} />
              </div>
              <div mix={mutedText}>
                Failed at {run.failedAt} · Step: <strong>{run.failedStepName}</strong>
              </div>
              <div mix={errText}>{run.errorMessage}</div>
            </div>
            {onDebugFailedRun ? (
              <Button size="sm" variant="secondary" onPress={() => onDebugFailedRun(run)}>
                <Icon name="play" size={13} />
                Debug Failed Payload
              </Button>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  )
}

function renderJobSlaBadge(job: SchedulerJobHealth): RemixNode {
  if (job.p95Ms === undefined) {
    return null
  }
  const slaBreached = job.slaTargetMs !== undefined && job.p95Ms > job.slaTargetMs
  return (
    <StatusBadge
      tone={slaBreached ? 'warning' : 'success'}
      icon="clock"
      label={`P95 ${job.p95Ms}ms${slaBreached ? ' · SLA' : ''}`}
    />
  )
}

function renderSchedulerJobRow(
  job: SchedulerJobHealth,
  onToggleJobPause?: (jobName: string) => void,
): RemixNode {
  const badge = jobStatusBadge(job.status)
  return (
    <div key={job.jobName} mix={[caseRow, ...(job.status === 'error' ? [caseRowError] : [])]}>
      <div mix={rowMain}>
        <div mix={rowLeft}>
          <strong mix={caseName}>{job.jobName}</strong>
          <code mix={monoChip}>{job.orchestrationName}</code>
          <span mix={mutedText}>{job.intervalLabel}</span>
          {renderJobSlaBadge(job)}
        </div>
        <div mix={mutedText}>
          Last run: {job.lastRun ?? '—'} · Next run: {job.nextRun ?? '—'} · Auto-start:{' '}
          {job.autoStart ? 'Yes' : 'No'}
        </div>
        {job.lastException ? <div mix={errText}>{job.lastException}</div> : null}
      </div>
      <div mix={btnRow}>
        <StatusBadge tone={badge.tone} icon={badge.icon} label={job.status} />
        {onToggleJobPause ? (
          <Button size="sm" variant="secondary" onPress={() => onToggleJobPause(job.jobName)}>
            {job.status === 'paused' ? 'Resume' : 'Pause'}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

/** Operational AIS Scheduler job health dashboard + Failed Runs 1-click debugger loop. */
export function renderOperationsTab(props: OperationsTabProps): RemixNode {
  const errorJobs = props.jobs.filter((j) => j.status === 'error')
  const failedRuns = props.failedRuns ?? []
  return (
    <div mix={panelStack}>
      {errorJobs.length > 0 ? (
        <Banner
          tone="danger"
          headline={`${errorJobs.length} scheduled job(s) reported exceptions`}
          guidance="Pause failing jobs, inspect failed payloads in the Step Debugger, or open native JAS Monitor."
        />
      ) : null}

      {renderFailedRunsInbox(failedRuns, props.onDebugFailedRun)}

      <div mix={cardBox}>
        <div mix={cardTitle}>Scheduled Orchestration Jobs ({props.jobs.length})</div>
        <div mix={listCol}>
          {props.jobs.map((job) => renderSchedulerJobRow(job, props.onToggleJobPause))}
        </div>
      </div>

      <div mix={cardBox}>
        <div mix={cardTitle}>Native EnterpriseOne JAS Operational Monitors</div>
        <div mix={mutedText}>
          Deep operational health, full exception history, and stateful instance administration live
          in EnterpriseOne JAS.
        </div>
        <div mix={btnRow}>
          {props.monitorUrl ? (
            <a href={props.monitorUrl} target="_blank" rel="noreferrer" mix={linkAnchor}>
              Orchestrator Monitor (P980060X) ↗
            </a>
          ) : (
            <span mix={monitorChip}>
              <strong>Orchestrator Monitor</strong>
              <code mix={monoChip}>P980060X</code>
            </span>
          )}
          {props.statefulUrl ? (
            <a href={props.statefulUrl} target="_blank" rel="noreferrer" mix={linkAnchor}>
              Stateful Orchestrations (P980080) ↗
            </a>
          ) : (
            <span mix={monitorChip}>
              <strong>Stateful Orchestrations</strong>
              <code mix={monoChip}>P980080</code>
            </span>
          )}
          {props.workflowUrl ? (
            <a href={props.workflowUrl} target="_blank" rel="noreferrer" mix={linkAnchor}>
              Workflow Monitor (P98860X) ↗
            </a>
          ) : (
            <span mix={monitorChip}>
              <strong>Workflow Monitor</strong>
              <code mix={monoChip}>P98860X</code>
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

const panelStack = css({ display: 'grid', gap: '10px', minWidth: 0 })
const narrativeCard = css({
  display: 'grid',
  gap: '4px',
  padding: '7px 10px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const walkthroughWrap = css({
  display: 'grid',
  gap: '4px',
  paddingTop: '4px',
  borderTop: `1px solid ${color.border}`,
})
const cardBox = css({
  display: 'grid',
  gap: '8px',
  padding: '12px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const cardTitle = css({ fontSize: typeScale.sm, fontWeight: 700, color: color.text })
const bodyText = css({ fontSize: typeScale.xs, color: color.text, lineHeight: 1.35 })
const mutedText = css({ fontSize: typeScale.xs, color: color.textSecondary })
const errText = css({ fontSize: typeScale.xs, color: color.danger })
const narrativeList = css({ margin: '2px 0 0', paddingLeft: '18px', display: 'grid', gap: '3px' })
const narrativeItem = css({ fontSize: typeScale.xs, color: color.text, whiteSpace: 'pre-wrap' })
const footprintRow = css({ display: 'flex', flexWrap: 'wrap', gap: '4px' })
const footprintChip = css({
  appearance: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '2px 7px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.textSecondary,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { borderColor: color.brand, color: color.brand },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const footprintChipWrite = css({
  borderColor: color.warning,
  color: color.warning,
})
const rowBetween = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const rowLeft = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' })
const btnRow = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' })
const listCol = css({ display: 'grid', gap: '6px' })
const caseRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '8px 10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const caseRowError = css({
  borderColor: color.danger,
  background: color.dangerRow,
})
const monitorChip = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '4px 8px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  fontSize: typeScale.xs,
  color: color.text,
})
const rowMain = css({ display: 'grid', gap: '3px', flex: 1, minWidth: 0 })
const caseName = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.text })
const watchGrid = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '6px',
  paddingTop: '4px',
})
const watchChip = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '3px 6px',
  borderRadius: '4px',
  background: color.surfaceSubtle,
  fontSize: typeScale.xxs,
  color: color.text,
})
const monoChip = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  padding: '1px 5px',
  borderRadius: '4px',
  background: color.page,
  color: color.textSecondary,
})
const linkAnchor = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.brand })
