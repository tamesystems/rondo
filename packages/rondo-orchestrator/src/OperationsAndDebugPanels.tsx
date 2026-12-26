import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  ActionLink,
  Banner,
  Button,
  color,
  density,
  SegmentedControl,
  font,
  Icon,
  ScrollingTable,
  StatusBadge,
  type IconName,
  type Tone,
  typeScale,
} from '@tamesystems/rondo-ui'
import { plural } from '@tamesystems/rondo-ui/format'

import {
  failedRunsByUrgency,
  isUnconfirmedOutcome,
  type DebugSessionSnapshot,
  type FailedRunRecord,
  type SchedulerJobHealth,
} from './debugger-scheduler.ts'
import type {
  ExecutionRiskAssessment,
  JdeObjectTouchpoint,
  OrchestrationNarrativeSummary,
} from './explorer.ts'
import { riskPreflightCopy } from './OrchestratorPanels.tsx'
import type { ToolsLauncherItem } from './tools-launcher.ts'
import type { SchedulerServiceRow, SchedulerViewState } from './scheduler-view-model.ts'
import type { OrchestrationTestCase, TestCaseRunResult } from './test-suites.ts'

function jobStatusBadge(status: SchedulerServiceRow['status']): {
  readonly tone: Tone
  readonly icon: IconName
  readonly label: string
} {
  switch (status) {
    case 'unknown':
      return { tone: 'neutral', icon: 'clock', label: 'Unknown' }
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
  const badge = riskPreflightCopy(summary.riskLevel)
  const expanded = options?.expanded ?? false
  return (
    <div mix={narrativeCard}>
      <div mix={rowBetween}>
        <div mix={rowLeft}>
          {options?.hideRiskBadge ? null : (
            <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.badgeLabel} />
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
  readonly liveAvailable: boolean
  readonly busy: boolean
  readonly onModeChange: (mode: DebugSessionSnapshot['mode']) => void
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

function debugStartDisabled({ snapshot, busy, liveAvailable }: DebuggerControlsProps) {
  return busy || (snapshot.mode === 'live' && (snapshot.status === 'paused' || !liveAvailable))
}

function renderDebugMode(props: DebuggerControlsProps) {
  const { snapshot } = props
  const live = snapshot.mode === 'live'
  const isPaused = snapshot.status === 'paused'
  return props.liveAvailable || live ? (
    <SegmentedControl
      ariaLabel="Debug mode"
      size="sm"
      value={snapshot.mode}
      options={[
        { value: 'local', label: 'Local simulation', disabled: props.busy || (live && isPaused) },
        { value: 'live', label: 'Live Studio', disabled: props.busy || !props.liveAvailable },
      ]}
      onChange={props.onModeChange}
    />
  ) : null
}

function renderVariables(snapshot: DebugSessionSnapshot) {
  const { variableGroups, watchVariables } = snapshot
  const entries = Object.entries(watchVariables).map(([name, value]) => ({ name, value }))
  const groups = variableGroups.length ? variableGroups : [{ label: 'Variables', entries }]
  return (
    <>
      {groups.map(({ label, entries }, group) =>
        entries.length ? (
          <div key={group}>
            <strong mix={cardTitle}>{label}</strong>
            <div mix={watchGrid}>
              {entries.map(({ name, value }, index) => (
                <div key={index} mix={watchChip}>
                  <code>{name}</code>
                  <span mix={mutedText}>=</span>
                  <strong>{typeof value === 'string' ? value : JSON.stringify(value)}</strong>
                </div>
              ))}
            </div>
          </div>
        ) : null,
      )}
      {snapshot.lastStepOutput !== undefined ? (
        <div>
          <strong mix={cardTitle}>Last step output</strong>
          <div mix={bodyText}>
            <code>{JSON.stringify(snapshot.lastStepOutput)}</code>
          </div>
        </div>
      ) : null}
    </>
  )
}

/** Visual step-through debugger bar + watch variables table synced with `<FlowCanvas />`. */
export function renderDebuggerControlsBar(props: DebuggerControlsProps): RemixNode {
  const { snapshot, onStartDebug, onStepNext, onContinue, onStop } = props
  const live = snapshot.mode === 'live'
  const isPaused = snapshot.status === 'paused'
  const disabled = !isPaused || props.busy
  const localStart = isPaused ? 'Restart' : 'Start local debug'
  return (
    <div mix={debuggerBarBox}>
      <div mix={rowBetween}>
        <div mix={rowLeft}>
          <strong mix={cardTitle}>Step debugger</strong>
          {renderDebugMode(props)}
          <StatusBadge
            tone={debugStatusTone(snapshot.status)}
            icon={snapshot.status === 'error' ? 'xCircle' : 'play'}
            label={`${live ? 'Live Studio' : 'Local simulation'} · ${snapshot.status}`}
          />
          {isPaused && snapshot.currentStepName ? (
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
          <Button
            size="sm"
            variant={isPaused ? 'secondary' : 'primary'}
            disabled={debugStartDisabled(props)}
            onPress={onStartDebug}
          >
            <Icon name="play" size={14} />
            {live ? 'Start live debug' : localStart}
          </Button>
          <Button
            size="sm"
            variant={isPaused ? 'primary' : 'secondary'}
            disabled={disabled}
            onPress={onStepNext}
          >
            Next step
          </Button>
          <Button size="sm" variant="secondary" disabled={disabled} onPress={onContinue}>
            Continue
          </Button>
          <Button size="sm" variant="ghost" disabled={disabled} onPress={onStop}>
            Stop
          </Button>
        </div>
      </div>
      {snapshot.errorMessage ? (
        <Banner tone="danger" headline="Debugger error" guidance={snapshot.errorMessage} />
      ) : null}
      {renderVariables(snapshot)}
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
  if (res.mode === 'dry-run') {
    return res.passed
      ? { tone: 'info', icon: 'check', label: 'Pass (dry-run)' }
      : { tone: 'danger', icon: 'xCircle', label: 'Fail (dry-run)' }
  }
  return res.passed
    ? { tone: 'success', icon: 'check', label: 'Pass (live)' }
    : { tone: 'danger', icon: 'xCircle', label: 'Fail (live)' }
}

function renderTestSuiteRiskBanner(risk: ExecutionRiskAssessment | undefined): RemixNode {
  if (!risk || !risk.requiresConfirmation) {
    return null
  }
  const unresolvedDetail =
    risk.unresolvedRefs.length > 0
      ? `Unresolved dependencies: ${risk.unresolvedRefs.join(', ')}.`
      : ''
  return (
    <div mix={sampleNoticeBar}>
      <div mix={rowLeft}>
        <Icon name="alert" size={13} />
        <span>Live suite runs prompt for confirmation before sending.</span>
        {unresolvedDetail ? <span mix={mutedText}>{unresolvedDetail}</span> : null}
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
          <div mix={cardTitle}>Service tests ({plural(props.cases.length, 'case')})</div>
          {props.results.length > 0 ? (
            <StatusBadge
              tone={suiteSummaryTone}
              icon={suiteSummaryTone === 'success' ? 'checkCircle' : 'xCircle'}
              label={`${passCount}/${props.results.length} passed`}
            />
          ) : null}
          {props.hasRecordedLiveRun ? (
            <StatusBadge tone="success" icon="checkCircle" label="Live response recorded" />
          ) : null}
        </div>
        <div mix={btnRow}>
          <Button size="sm" variant="secondary" onPress={props.onRunDrySuite}>
            Run all tests locally
          </Button>
          {props.canRunLive ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={props.liveBusy}
              onPress={props.onRunLiveSuite}
            >
              Run live tests
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            disabled={props.liveBusy}
            onPress={props.onCaptureGolden}
          >
            Export reference response
          </Button>
        </div>
      </div>
      {props.canRunLive ? renderTestSuiteRiskBanner(props.riskAssessment) : null}
      {props.resultsOutOfDate === true ? (
        <Banner
          tone="warning"
          headline="Test results are out of date"
          guidance="The draft or test cases changed. Run the tests again to refresh the results."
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
                    {res.assertions
                      .map((a) => {
                        if (a.skipped) {
                          return `– ${a.message}`
                        }
                        return `${a.passed ? '✓' : '✗'} ${a.message}`
                      })
                      .join(' · ')}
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
  readonly scheduler: SchedulerViewState
  readonly checking: boolean
  readonly detail: string | undefined
  readonly failedRuns: readonly FailedRunRecord[]
  readonly isLiveMode: boolean
  readonly readOnlyEnv?: string | undefined
  readonly tools: readonly ToolsLauncherItem[]
  readonly onLaunch: (action: 'scheduler' | 'zipImport' | 'zipExport') => void
  readonly onRefresh: () => void
  readonly onTogglePreview: () => void
  readonly onToggleJobPause: (index: number) => void
  readonly onDebugFailedRun?: ((run: FailedRunRecord) => void) | undefined
}

function errorSummary(raw: string) {
  const formError = /form error\s+(\d\w*)/i.exec(raw)
  if (formError) {
    return `JD Edwards rejected the form (${formError[1]})`
  }
  if (/record locked/i.test(raw)) {
    return 'Record locked in JD Edwards'
  }
  if (isUnconfirmedOutcome(raw)) {
    return 'Outcome unconfirmed — check JD Edwards before retrying'
  }
  if (/connection refused/i.test(raw)) {
    return 'The connection was refused. Check that the service is available.'
  }
  if (/timeout|timed out/i.test(raw)) {
    return 'The request timed out. Check the outcome in JD Edwards.'
  }
  return 'The server reported an error. Check the run in Orchestrator Monitor.'
}

/** The first raw line, cut to 120 characters, so the cause is visible without expanding. */
function rawPreview(raw: string) {
  const line = raw.split('\n', 1)[0] ?? ''
  return line.length > 120 ? `${line.slice(0, 120)}…` : line
}

function OperationError(handle: Handle<{ raw: string }>) {
  let expanded = false
  let copyLabel = 'Copy error'
  async function copy() {
    try {
      await navigator.clipboard.writeText(handle.props.raw)
      copyLabel = 'Copied error'
    } catch {
      copyLabel = 'Copy failed'
      expanded = true
    }
    if (!handle.signal.aborted) {
      void handle.update()
    }
  }
  return () => (
    <div>
      <div mix={isUnconfirmedOutcome(handle.props.raw) ? warnText : errText}>
        {errorSummary(handle.props.raw)}
      </div>
      <div mix={rowLeft}>
        <code mix={monoChip}>{rawPreview(handle.props.raw)}</code>
      </div>
      <div mix={errActions}>
        <Button size="sm" variant="ghost" onPress={() => void copy()}>
          {copyLabel}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          ariaExpanded={expanded}
          onPress={() => {
            expanded = !expanded
            void handle.update()
          }}
        >
          {expanded ? 'Hide raw error' : 'Show raw error'}
        </Button>
      </div>
      {expanded ? <div mix={schedulerDetail}>{handle.props.raw}</div> : null}
    </div>
  )
}

/** An unconfirmed run may have taken effect, so it must not look like one JD Edwards rejected. */
const failedRunTone = (run: FailedRunRecord) =>
  isUnconfirmedOutcome(run.errorMessage) ? caseRowWarning : caseRowError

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
        {failedRunsByUrgency(failedRuns).map((run) => (
          <div key={run.runId} mix={[caseRow, failedRunTone(run)]}>
            <div mix={rowMain}>
              <div mix={rowLeft}>
                <strong mix={caseName}>{run.orchestrationName}</strong>
                <code mix={monoChip}>{run.runId}</code>
                <StatusBadge tone="neutral" icon="clock" label={`${run.durationMs}ms`} />
                {isUnconfirmedOutcome(run.errorMessage) ? (
                  <StatusBadge tone="warning" icon="alert" label="Unconfirmed" />
                ) : null}
              </div>
              <div mix={mutedText}>
                Failed at {run.failedAt} · Step: <strong>{run.failedStepName}</strong>
              </div>
              <OperationError key={run.errorMessage} raw={run.errorMessage} />
            </div>
            {onDebugFailedRun ? (
              <Button size="sm" variant="secondary" onPress={() => onDebugFailedRun(run)}>
                <Icon name="play" size={13} />
                Replay recorded payload (no JDE call)
              </Button>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  )
}

function renderJobLatency(
  job: SchedulerServiceRow & Pick<SchedulerJobHealth, 'p95Ms' | 'slaTargetMs'>,
): RemixNode {
  if (job.p95Ms === undefined) {
    return null
  }
  const slaBreached = job.slaTargetMs !== undefined && job.p95Ms > job.slaTargetMs
  return (
    <div data-metric="p95" mix={latency}>
      P95 {job.p95Ms} ms
      {slaBreached ? (
        <span mix={slaWarning}>
          <Icon name="alert" size={13} /> SLA exceeded ({job.slaTargetMs} ms)
        </span>
      ) : null}
    </div>
  )
}

function autoStartLabel(value: boolean | undefined) {
  if (value === undefined) {
    return 'Unknown'
  }
  return value ? 'Yes' : 'No'
}

function schedulerAction(label: string, onPress: () => void, disabled = false) {
  return (
    <Button size="sm" variant="secondary" disabled={disabled} onPress={onPress}>
      {label}
    </Button>
  )
}

function canToggleJob(job: SchedulerServiceRow, scheduler: SchedulerViewState) {
  return scheduler.isSampleData && job.canPause && job.status !== 'error'
}

function pauseBlockedHint(job: SchedulerServiceRow, scheduler: SchedulerViewState) {
  if (!scheduler.isSampleData || job.status !== 'error') {
    return null
  }
  return <div mix={mutedText}>Fix the error before pausing</div>
}

function renderSchedulerJobRow(job: SchedulerServiceRow, index: number, props: OperationsTabProps) {
  const schedule = job.scheduleName ?? job.intervalLabel ?? '—'
  return (
    <tr key={index}>
      <td>
        <strong>{job.serviceName}</strong>
        {job.jobName !== schedule && job.jobName !== job.serviceName ? (
          <div mix={mutedText}>{job.jobName}</div>
        ) : null}
      </td>
      <td>
        {schedule}
        {job.intervalLabel && job.intervalLabel !== schedule ? (
          <div mix={mutedText}>{job.intervalLabel}</div>
        ) : null}
      </td>
      <td>
        <StatusBadge {...jobStatusBadge(job.status)} />
        {renderJobLatency(job)}
        {job.lastException ? (
          <OperationError key={job.lastException} raw={job.lastException} />
        ) : null}
      </td>
      <td>{job.lastRun ?? '—'}</td>
      <td>{job.nextRun ?? '—'}</td>
      <td>{autoStartLabel(job.autoStart)}</td>
      <td>
        {schedulerAction(
          job.status === 'paused' ? 'Resume' : 'Pause',
          () => props.onToggleJobPause(index),
          !canToggleJob(job, props.scheduler),
        )}
        {pauseBlockedHint(job, props.scheduler)}
      </td>
    </tr>
  )
}

const schedulerDetail = css({
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
  fontFamily: font.mono,
})
const schedulerTable = css({
  width: '100%',
  borderCollapse: 'collapse',
  fontSize: typeScale.xs,
  color: color.text,
  fontVariantNumeric: 'tabular-nums',
  '& th, & td': { padding: '8px', textAlign: 'left', borderBottom: `1px solid ${color.border}` },
  '& th': { whiteSpace: 'nowrap', background: color.surfaceSubtle },
})
const statusLine = css({ display: 'flex', alignItems: 'center', gap: '4px', minHeight: '20px' })
const columns = [
  'Orchestration',
  'Schedule',
  'Status',
  'Last run',
  'Next run',
  'Auto-start',
  'Action',
]
const engineLabels = {
  Running: 'Scheduler running',
  Stopped: 'Scheduler stopped',
  Unknown: 'Scheduler status unknown',
}

function renderSchedulerHeader(props: OperationsTabProps) {
  const { engineBadge, sampleBadgeLabel, isSampleData, autoStartScheduler } = props.scheduler
  const message = props.scheduler.statusLine
  const preview = isSampleData ? 'Exit sample preview' : 'Preview sample data'
  return (
    <div>
      <div mix={rowBetween}>
        <div mix={rowLeft}>
          <div mix={cardTitle}>Scheduled jobs</div>
          {sampleBadgeLabel ? (
            <StatusBadge tone="neutral" icon="info" label={sampleBadgeLabel} />
          ) : null}
          <StatusBadge {...engineBadge} label={engineLabels[engineBadge.label]} />
          {autoStartScheduler !== undefined ? (
            <span
              mix={mutedText}
            >{`Scheduler auto-start: ${autoStartLabel(autoStartScheduler)}`}</span>
          ) : null}
        </div>
        <div mix={btnRow}>
          {props.isLiveMode ? schedulerAction(preview, props.onTogglePreview) : null}
          {!isSampleData && !props.scheduler.errorBanner
            ? schedulerAction('Refresh', props.onRefresh, props.checking)
            : null}
        </div>
      </div>
      <div role="status" mix={[statusLine, mutedText]}>
        {props.checking ? <Icon name="loader" size={14} /> : null}
        {message !== sampleBadgeLabel ? message : null}
      </div>
    </div>
  )
}

function SchedulerFailure(handle: Handle<{ headline: string; detail: string; retry: () => void }>) {
  let expanded = false
  return () => {
    const { headline, detail, retry } = handle.props
    const action = schedulerAction('Try again', retry)
    const toggle = () => {
      expanded = !expanded
      void handle.update()
    }
    return (
      <div>
        <Banner tone="warning" headline={headline} action={action} />
        <Button size="sm" variant="ghost" ariaExpanded={expanded} onPress={toggle}>
          {expanded ? 'Hide error details' : 'Show error details'}
        </Button>
        {expanded ? <pre mix={schedulerDetail}>{detail}</pre> : null}
      </div>
    )
  }
}

function renderSchedulerContent(props: OperationsTabProps) {
  const { jobs, errorBanner, isSampleData } = props.scheduler
  if (errorBanner) {
    const detail = props.detail ?? 'The scheduler reply did not match the requested data source.'
    return <SchedulerFailure headline={errorBanner} detail={detail} retry={props.onRefresh} />
  }
  if (props.checking) {
    return null
  }
  if (!jobs.length) {
    return <span mix={mutedText}>No scheduled jobs</span>
  }
  const errors = jobs.filter((job) => job.status === 'error').length
  return (
    <>
      {!isSampleData && errors > 0 ? (
        <Banner
          tone="danger"
          headline={`${plural(errors, 'scheduled job')} reported exceptions`}
          guidance="Check the failed jobs in Orchestrator Monitor."
        />
      ) : null}
      {props.readOnlyEnv ? (
        <span
          mix={mutedText}
        >{`${props.readOnlyEnv} is read-only. Pause and resume are unavailable.`}</span>
      ) : null}
      {!isSampleData ? (
        <span mix={mutedText}>Use the JD Edwards scheduler to pause or resume live jobs.</span>
      ) : null}
      <ScrollingTable
        label="Scheduled jobs"
        summary={plural(jobs.length, 'job')}
        rowCount={jobs.length}
      >
        <table mix={schedulerTable}>
          <thead>
            <tr>
              {columns.map((label) => (
                <th key={label} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{jobs.map((job, index) => renderSchedulerJobRow(job, index, props))}</tbody>
        </table>
      </ScrollingTable>
    </>
  )
}

function renderTool(item: ToolsLauncherItem, launch: OperationsTabProps['onLaunch']) {
  const { id, label, href, unavailableReason } = item
  if (item.enabled && href) {
    const appCode = new URL(href).searchParams.get('OID')?.split('_')[0]
    return (
      <span key={id} mix={monitorLinkCard}>
        <span mix={monitorLinkTitle}>
          <ActionLink href={href} label={label} external />
          {appCode ? <code mix={monoChip}>{appCode}</code> : null}
        </span>
      </span>
    )
  }
  const action = id === 'scheduler' || id === 'zipImport' || id === 'zipExport' ? id : undefined
  const onPress = item.enabled && action ? () => launch(action) : undefined
  return (
    <span key={id} mix={monitorChip}>
      <Button size="sm" variant="ghost" disabled={!item.enabled} onPress={onPress}>
        {label}
      </Button>
      {unavailableReason ? <span mix={mutedText}>{unavailableReason}</span> : null}
    </span>
  )
}

/** Operational AIS Scheduler job health dashboard + Failed Runs 1-click debugger loop. */
export function renderOperationsTab(props: OperationsTabProps): RemixNode {
  return (
    <div mix={panelStack}>
      {renderSchedulerHeader(props)}
      {renderSchedulerContent(props)}
      {renderFailedRunsInbox(props.failedRuns, props.onDebugFailedRun)}
      <section aria-label="EnterpriseOne tools" mix={panelStack}>
        <div mix={cardTitle}>EnterpriseOne tools</div>
        <div mix={btnRow}>{props.tools.map((item) => renderTool(item, props.onLaunch))}</div>
      </section>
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
  gridTemplateColumns: 'minmax(0, 1fr)',
  overflowWrap: 'anywhere',
  gap: '8px',
  padding: '8px 12px',
  borderRadius: density.radiusCard,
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
const latency = css({
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  fontVariantNumeric: 'tabular-nums',
})
const slaWarning = css({
  display: 'flex',
  alignItems: 'center',
  gap: '4px',
  color: color.warning,
  fontFamily: font.family,
})
const errActions = css({ display: 'flex', alignItems: 'center', gap: '8px' })
const errText = css({ fontSize: typeScale.xs, color: color.danger })
const warnText = css({ fontSize: typeScale.xs, color: color.warning })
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
const caseRowWarning = css({ borderColor: color.warning, background: color.warningTint })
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
  gap: '8px',
  paddingTop: '4px',
})
const watchChip = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  maxWidth: '100%',
  padding: '4px 8px',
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
  '&:focus-within': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})
const monitorLinkTitle = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
})
