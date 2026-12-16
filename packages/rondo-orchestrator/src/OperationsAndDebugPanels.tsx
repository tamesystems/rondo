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
import { plural } from '@tamesystems/rondo-ui/format'

import type {
  DebugSessionSnapshot,
  FailedRunRecord,
  SchedulerJobHealth,
  SchedulerJobStatus,
} from './debugger-scheduler.ts'
import type {
  ExecutionRiskAssessment,
  ExecutionRiskLevel,
  JdeObjectTouchpoint,
  OrchestrationNarrativeSummary,
} from './explorer.ts'
import type { OrchestrationTestCase, TestCaseRunResult } from './test-suites.ts'

function riskBadge(level: ExecutionRiskLevel): {
  readonly tone: Tone
  readonly icon: IconName
  readonly label: string
} {
  switch (level) {
    case 'read-only':
      return { tone: 'success', icon: 'checkCircle', label: 'Read-Only Safe' }
    case 'mutates-jde':
      return { tone: 'warning', icon: 'alert', label: 'Mutates JDE Records' }
    case 'external-io':
      return { tone: 'danger', icon: 'external', label: 'External I/O / Script' }
    case 'unknown-unverified':
      return { tone: 'warning', icon: 'alert', label: 'Unverified Risk' }
  }
}

function jobStatusBadge(status: SchedulerJobStatus): {
  readonly tone: Tone
  readonly icon: IconName
  readonly label: string
} {
  switch (status) {
    case 'running':
      return { tone: 'info', icon: 'play', label: 'Running' }
    case 'scheduled':
      return { tone: 'success', icon: 'clock', label: 'Scheduled' }
    case 'paused':
      return { tone: 'neutral', icon: 'minusCircle', label: 'Paused' }
    case 'error':
      return { tone: 'danger', icon: 'xCircle', label: 'Error' }
  }
}

export interface ExecutiveSummaryOptions {
  readonly footprint?: readonly JdeObjectTouchpoint[] | undefined
  readonly expanded?: boolean | undefined
  readonly hideRiskBadge?: boolean | undefined
  readonly hideInlineToggle?: boolean | undefined
  readonly onToggleExpanded?: (() => void) | undefined
  readonly onInspectTouchpoint?: ((tp: JdeObjectTouchpoint) => void) | undefined
}

function renderNarrativeStepLine(line: string, idx: number): RemixNode {
  const leadingSpaces = line.length - line.trimStart().length
  const text = line.trimStart()
  if (leadingSpaces >= 4) {
    return (
      <li key={`${idx}-${line}`} mix={[narrativeItem, narrativeNestedDeep]}>
        {text}
      </li>
    )
  }
  if (leadingSpaces >= 2) {
    return (
      <li key={`${idx}-${line}`} mix={[narrativeItem, narrativeBranchLabel]}>
        {text}
      </li>
    )
  }
  return (
    <li key={`${idx}-${line}`} mix={narrativeItem}>
      {text}
    </li>
  )
}

function touchpointAccessVerb(access: JdeObjectTouchpoint['access']): string {
  if (access === 'write') {
    return 'Writes'
  }
  return access === 'external' ? 'Calls' : 'Reads'
}

function renderFootprintChips(
  footprint: readonly JdeObjectTouchpoint[],
  onInspectTouchpoint?: (tp: JdeObjectTouchpoint) => void,
): RemixNode {
  if (footprint.length === 0) {
    return null
  }
  return (
    <div mix={footprintRow} aria-label="JDE objects touched">
      {footprint.slice(0, 6).map((tp) => (
        <button
          key={`${tp.kind}:${tp.objectId}`}
          type="button"
          title={`Click to inspect ${tp.objectId} (${tp.sources.join(', ')})`}
          mix={[
            footprintChip,
            ...(tp.access === 'write' ? [footprintChipWrite] : []),
            on('click', () => onInspectTouchpoint?.(tp)),
          ]}
        >
          <span>{touchpointAccessVerb(tp.access)}</span>
          <code mix={monoChip}>{tp.objectId}</code>
        </button>
      ))}
    </div>
  )
}

function renderWalkthroughToggle(
  stepCount: number,
  expanded: boolean,
  options?: ExecutiveSummaryOptions,
): RemixNode {
  const toggleHandler = options?.onToggleExpanded
  if (options?.hideInlineToggle || stepCount === 0 || !toggleHandler) {
    return null
  }
  return (
    <Button size="sm" variant="ghost" onPress={toggleHandler}>
      {expanded ? 'Hide walkthrough' : `Walkthrough (${stepCount})`}
    </Button>
  )
}

/** Compact Executive Summary Strip with JDE object footprint pills & collapsible plain-English walkthrough. */
export function renderExecutiveNarrativeCard(
  summary: OrchestrationNarrativeSummary,
  options?: ExecutiveSummaryOptions,
): RemixNode {
  const badge = riskBadge(summary.riskLevel)
  const expanded = options?.expanded ?? false
  return (
    <div mix={narrativeCard}>
      <div mix={rowBetween}>
        <div mix={rowLeft}>
          {options?.hideRiskBadge ? null : (
            <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} />
          )}
          <span mix={bodyText}>{summary.headline}</span>
        </div>
        <div mix={rowLeft}>
          {renderFootprintChips(options?.footprint ?? [], options?.onInspectTouchpoint)}
          {renderWalkthroughToggle(summary.plainSteps.length, expanded, options)}
        </div>
      </div>
      {expanded && summary.plainSteps.length > 0 ? (
        <div mix={walkthroughWrap}>
          <div mix={mutedText}>{summary.blastRadius}</div>
          <ul mix={narrativeList}>
            {summary.plainSteps.slice(0, 5).map((line, idx) => renderNarrativeStepLine(line, idx))}
          </ul>
          {summary.plainSteps.length > 5 ? (
            <div mix={mutedText}>
              {`Showing first 5 of ${summary.plainSteps.length} walkthrough lines — inspect all steps in the flow below.`}
            </div>
          ) : null}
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
    return 'info'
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
  const isPaused = snapshot.status === 'paused'
  return (
    <div mix={debuggerBarBox}>
      <div mix={rowBetween}>
        <div mix={rowLeft}>
          <strong mix={cardTitle}>Step Debugger</strong>
          <StatusBadge
            tone={debugStatusTone(snapshot.status)}
            icon={snapshot.status === 'error' ? 'xCircle' : 'play'}
            label={`${snapshot.mode.toUpperCase()} · ${snapshot.status}`}
          />
          {snapshot.currentStepName ? (
            <span mix={mutedText}>
              Paused at <strong>{snapshot.currentStepName}</strong> (#
              {snapshot.currentStepIndex + 1})
            </span>
          ) : null}
          {snapshot.breakpoints.length > 0 ? (
            <span mix={mutedText}>{plural(snapshot.breakpoints.length, 'breakpoint')}</span>
          ) : null}
        </div>
        <div mix={btnRow}>
          <Button size="sm" variant={isPaused ? 'secondary' : 'primary'} onPress={onStartDebug}>
            <Icon name="play" size={14} />
            {isPaused ? 'Restart' : 'Start Local Debug'}
          </Button>
          <Button
            size="sm"
            variant={isPaused ? 'primary' : 'secondary'}
            disabled={!isPaused}
            onPress={onStepNext}
          >
            Step Next
          </Button>
          <Button size="sm" variant="secondary" disabled={!isPaused} onPress={onContinue}>
            Continue
          </Button>
          <Button size="sm" variant="ghost" disabled={!isPaused} onPress={onStop}>
            Stop
          </Button>
        </div>
      </div>
      {watchEntries.length > 0 ? (
        <div mix={watchGrid}>
          {watchEntries.slice(0, 4).map(([k, v]) => (
            <div key={k} mix={watchChip}>
              <code mix={monoChip}>{k}</code>
              <span mix={mutedText}>=</span>
              <strong>{typeof v === 'string' ? v : JSON.stringify(v)}</strong>
            </div>
          ))}
          {watchEntries.length > 4 ? (
            <span mix={mutedText}>+{watchEntries.length - 4} more inputs</span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export interface TestSuitePanelProps {
  readonly cases: readonly OrchestrationTestCase[]
  readonly results: readonly TestCaseRunResult[]
  readonly resultsOutOfDate?: boolean | undefined
  readonly canRunLive: boolean
  readonly liveBusy: boolean
  readonly riskAssessment?: ExecutionRiskAssessment | undefined
  readonly hasRecordedLiveRun?: boolean | undefined
  readonly onRunDrySuite: () => void
  readonly onRunLiveSuite: () => void
  readonly onCaptureGolden: () => void
}

function testCaseResultBadge(res: TestCaseRunResult): {
  readonly tone: Tone
  readonly icon: IconName
  readonly label: string
} {
  if (res.blocked) {
    return { tone: 'warning', icon: 'lock', label: 'Blocked' }
  }
  if (res.liveOutcomeStatus === 'unknown') {
    return { tone: 'warning', icon: 'alert', label: 'Unconfirmed' }
  }
  if (res.skipped) {
    return { tone: 'neutral', icon: 'minusCircle', label: 'Skipped' }
  }
  return res.passed
    ? { tone: 'success', icon: 'check', label: 'Pass' }
    : { tone: 'danger', icon: 'xCircle', label: 'Fail' }
}

function renderTestSuiteRiskBanner(risk: ExecutionRiskAssessment | undefined): RemixNode {
  if (!risk || !risk.requiresConfirmation) {
    return null
  }
  const badge = riskBadge(risk.riskLevel)
  const unresolvedDetail =
    risk.unresolvedRefs.length > 0
      ? `Unresolved dependencies: ${risk.unresolvedRefs.join(', ')}.`
      : 'Live suite runs prompt for confirmation before sending.'
  return (
    <div mix={sampleNoticeBar}>
      <div mix={rowLeft}>
        <StatusBadge tone={badge.tone} icon={badge.icon} label={`${badge.label} · Confirm Live`} />
        <span mix={mutedText}>{unresolvedDetail}</span>
      </div>
    </div>
  )
}

/** Saved Contract Test Suite runner with pass/fail assertions and sanitized golden fixture capture. */
export function renderTestSuitesCard(props: TestSuitePanelProps): RemixNode {
  const resultMap = new Map(props.results.map((r) => [r.caseId, r]))
  const passCount = props.results.filter((r) => r.passed).length
  const suiteSummaryTone: Tone = passCount === props.results.length ? 'success' : 'danger'
  return (
    <div mix={cardBox}>
      <div mix={rowBetween}>
        <div mix={rowLeft}>
          <div mix={cardTitle}>Contract Test Suite ({props.cases.length} cases)</div>
          {props.results.length > 0 ? (
            <StatusBadge
              tone={suiteSummaryTone}
              icon={suiteSummaryTone === 'success' ? 'checkCircle' : 'xCircle'}
              label={`${passCount}/${props.results.length} Passed`}
            />
          ) : null}
          {props.hasRecordedLiveRun ? (
            <StatusBadge tone="success" icon="checkCircle" label="Live Response Recorded" />
          ) : null}
        </div>
        <div mix={btnRow}>
          <Button size="sm" variant="secondary" onPress={props.onRunDrySuite}>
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
          <Button
            size="sm"
            variant="ghost"
            disabled={props.liveBusy}
            onPress={props.onCaptureGolden}
          >
            Export Golden Fixture
          </Button>
        </div>
      </div>
      {renderTestSuiteRiskBanner(props.riskAssessment)}
      {props.resultsOutOfDate === true ? (
        <Banner
          tone="warning"
          headline="Test results are out of date"
          guidance="The flow structure changed after this run. Run the tests again to refresh them."
        />
      ) : null}
      <div mix={listCol}>
        {props.cases.map((tc) => {
          const res = resultMap.get(tc.id)
          const badge = res ? testCaseResultBadge(res) : undefined
          return (
            <div key={tc.id} mix={caseRow}>
              <div mix={rowMain}>
                <div mix={caseName}>{tc.name}</div>
                {tc.description ? <div mix={mutedText}>{tc.description}</div> : null}
                {res?.skipReason ? <div mix={mutedText}>{res.skipReason}</div> : null}
                {res && !res.skipReason ? (
                  <div mix={mutedText}>
                    {res.assertions.map((a) => `${a.passed ? '✓' : '✗'} ${a.message}`).join(' · ')}
                  </div>
                ) : null}
              </div>
              {badge ? (
                <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} />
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
  readonly isLiveMode?: boolean | undefined
  readonly isSampleData?: boolean | undefined
  readonly environmentName?: string | undefined
  readonly readOnlyEnv?: string | undefined
  readonly monitorUrl?: string | undefined
  readonly statefulUrl?: string | undefined
  readonly workflowUrl?: string | undefined
  readonly onLoadSampleOps?: (() => void) | undefined
  readonly onClearSampleOps?: (() => void) | undefined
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
      <div mix={cardTitle}>Failed runs ({failedRuns.length})</div>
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
                Replay in debugger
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
  readOnlyEnv: string | undefined,
  onToggleJobPause?: (jobName: string) => void,
): RemixNode {
  const badge = jobStatusBadge(job.status)
  const pauseDisabled = readOnlyEnv !== undefined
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
        <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} />
        {onToggleJobPause ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={pauseDisabled}
            onPress={() => onToggleJobPause(job.jobName)}
          >
            {job.status === 'paused' ? 'Resume' : 'Pause'}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

function renderLiveOpsEmptyCard(props: OperationsTabProps): RemixNode {
  const envLabel = props.environmentName ?? 'EnterpriseOne'
  return (
    <div mix={cardBox}>
      <div mix={rowBetween}>
        <div mix={rowLeft}>
          <div mix={cardTitle}>Live Scheduler & Failed Runs ({envLabel})</div>
          <StatusBadge tone="neutral" icon="clock" label="Managed in JAS Monitor" />
        </div>
        {props.onLoadSampleOps ? (
          <Button size="sm" variant="secondary" onPress={props.onLoadSampleOps}>
            Preview Sample Ops Data
          </Button>
        ) : null}
      </div>
      <div mix={mutedText}>
        Live scheduler job history, exception logs, and stateful instances for {envLabel} are
        managed in EnterpriseOne JAS Monitor. Open a monitor below, or load sample data to test
        1-click debugger replay locally.
      </div>
    </div>
  )
}

function renderSampleOpsNoticeBar(props: OperationsTabProps): RemixNode {
  if (!props.isSampleData) {
    return null
  }
  return (
    <div mix={sampleNoticeBar}>
      <div mix={rowLeft}>
        <StatusBadge tone="info" icon="info" label="Sample preview data" />
        <span mix={mutedText}>
          Simulated scheduler jobs and failed payloads for local replay testing — not live{' '}
          {props.environmentName ?? 'EnterpriseOne'} telemetry.
        </span>
      </div>
      {props.isLiveMode && props.onClearSampleOps ? (
        <Button size="sm" variant="ghost" onPress={props.onClearSampleOps}>
          Exit sample preview
        </Button>
      ) : null}
    </div>
  )
}

function renderJasMonitorLink(label: string, appCode: string, url: string | undefined): RemixNode {
  if (url) {
    return (
      <a href={url} target="_blank" rel="noreferrer" mix={monitorLinkCard}>
        <span mix={monitorLinkTitle}>
          <strong>{label}</strong>
          <code mix={monoChip}>{appCode}</code>
        </span>
        <Icon name="external" size={13} color={color.brand} />
      </a>
    )
  }
  return (
    <span mix={monitorChip}>
      <strong>{label}</strong>
      <code mix={monoChip}>{appCode}</code>
    </span>
  )
}

/** Operational AIS Scheduler job health dashboard + Failed Runs 1-click debugger loop. */
export function renderOperationsTab(props: OperationsTabProps): RemixNode {
  const errorJobs = props.jobs.filter((j) => j.status === 'error')
  const failedRuns = props.failedRuns ?? []
  const showingLiveEmpty = props.isLiveMode && !props.isSampleData && props.jobs.length === 0
  return (
    <div mix={panelStack}>
      {renderSampleOpsNoticeBar(props)}

      {!props.isSampleData && errorJobs.length > 0 ? (
        <Banner
          tone="danger"
          headline={`${plural(errorJobs.length, 'scheduled job')} reported exceptions`}
          guidance="Pause failing jobs, inspect failed payloads in the Step Debugger, or open native JAS Monitor."
        />
      ) : null}

      {showingLiveEmpty ? (
        renderLiveOpsEmptyCard(props)
      ) : (
        <>
          {renderFailedRunsInbox(failedRuns, props.onDebugFailedRun)}

          <div mix={cardBox}>
            <div mix={rowBetween}>
              <div mix={cardTitle}>Scheduled Orchestration Jobs ({props.jobs.length})</div>
              {props.readOnlyEnv ? (
                <span mix={mutedText}>
                  Pause / Resume disabled while {props.readOnlyEnv} is read-only.
                </span>
              ) : null}
            </div>
            <div mix={listCol}>
              {props.jobs.map((job) =>
                renderSchedulerJobRow(job, props.readOnlyEnv, props.onToggleJobPause),
              )}
            </div>
          </div>
        </>
      )}

      <div mix={cardBox}>
        <div mix={cardTitle}>Monitors in EnterpriseOne</div>
        <div mix={mutedText}>
          Deep operational health, full exception history, and stateful instance administration live
          in EnterpriseOne JAS.
        </div>
        <div mix={btnRow}>
          {renderJasMonitorLink('Orchestrator Monitor', 'P980060X', props.monitorUrl)}
          {renderJasMonitorLink('Stateful Orchestrations', 'P980080', props.statefulUrl)}
          {renderJasMonitorLink('Workflow Monitor', 'P98860X', props.workflowUrl)}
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
const debuggerBarBox = css({
  display: 'grid',
  gap: '6px',
  padding: '8px 12px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const sampleNoticeBar = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '8px 12px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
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
const narrativeItem = css({ fontSize: typeScale.xs, color: color.text, lineHeight: 1.35 })
const narrativeBranchLabel = css({
  listStyleType: 'none',
  marginLeft: '8px',
  fontWeight: 600,
  color: color.textSecondary,
})
const narrativeNestedDeep = css({
  marginLeft: '22px',
})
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
const monitorLinkCard = css({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '10px',
  padding: '8px 12px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.text,
  textDecoration: 'none',
  fontSize: typeScale.xs,
  transition: 'border-color 120ms ease, background-color 120ms ease',
  '&:hover': {
    borderColor: color.brand,
    background: color.brandTint,
  },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})
const monitorLinkTitle = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
})
