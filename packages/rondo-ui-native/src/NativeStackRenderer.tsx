/** @jsxImportSource react */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import {
  bulkLedgerTokenOf,
  createStackTranslator,
  evaluateText,
  findActiveHotkeyButton,
  findOutputRepairSubUnit,
  formatSnapshotAsOf,
  hasLintErrors,
  isAttachmentLoadErrorNotice,
  journalRunTokenOf,
  lintStackSpec,
  mutationCheckpointTokenOf,
  ORPHANED_TRANSACTION_ID,
  resolveJdeLocalePreferences,
  StackSession,
  stepRequiresOutputRepair,
  type BindingTouchesSpec,
  type BulkLedgerRecord,
  type BulkRecoveryVerdict,
  type EvalContext,
  type GeoPoint,
  type HostOperatingContext,
  type JournalOutputRepairKind,
  type JournalRunRecord,
  type JournalStepRecord,
  type MutationReconcileVerdict,
  type PendingConfirmation,
  type StackRuntimeEnv,
  type StackSessionSnapshot,
  type StackSpec,
  type StackTranslator,
} from '@tamesystems/rondo-stacks/core'

import { NativeTextField } from './inputs.tsx'

import { NativeRowEditorSheet, type NativeRowEditTarget } from './NativeRowEditorSheet.tsx'
import { renderNativeBlock, type NativeBlockCallbacks } from './NativeStackBlocks.tsx'
import {
  FilterBar,
  FullWidthActions,
  NativeButton,
  NativeText,
  Notice,
  WorkContextBar,
} from './primitives.tsx'
import { handheldMetrics as m, useOperatorFeedback } from './theme.tsx'
import {
  BatchOutcome,
  ConfirmPanel,
  DraftStatusScreen,
  GuardedReconcileNotice,
  OfflineOutboxPanel,
  TaskSheet,
  WorkflowFrame,
} from './workflow.tsx'

export interface NativeScannerBridge {
  /** Subscribe to hardware intent scans (Zebra DataWedge / Honeywell Scan-to-Intent). */
  readonly onExternalScan?: ((listener: (barcode: string) => void) => () => void) | undefined
  /** Subscribe to rugged physical keypad events (F1–F10, Enter, Escape). */
  readonly onHardwareKey?: ((listener: (key: string) => void) => () => void) | undefined
  /** Suppress soft keyboard on scan fields by default (true on Zebra/Honeywell). */
  readonly scannerMode?: boolean | undefined
}

export interface NativeStackRendererProps {
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly runtimeEnv: StackRuntimeEnv
  readonly roles?: readonly string[] | undefined
  /** Optional host-owned operating context (branch/plant, authorized branches, employee entitlements, work center). */
  readonly operatingContext?: HostOperatingContext | undefined
  /** Optional callback notified when the operator switches to another host-authorized Branch/Plant. */
  readonly onSwitchBranchPlant?: ((branchPlant: string) => void) | undefined
  readonly scanner?: NativeScannerBridge | undefined
  /** Current network reachability state (defaults to `true`); transitions `false -> true` trigger FIFO offline sync. */
  readonly isOnline?: boolean | undefined
  /** Optional layout override for tablet/iPad side-by-side split blocks (defaults to viewport >= 768dp). */
  readonly isTablet?: boolean | undefined
  /** Optional camera barcode scan handler invoked when the operator taps Cam on a scan field. */
  readonly onRequestCameraScan?: ((onScanned: (barcode: string) => void) => void) | undefined
  /** Optional GPS coordinate capture handler for `location` fields. */
  readonly onCaptureLocation?: (() => Promise<GeoPoint | undefined>) | undefined
  /** Optional spreadsheet/CSV picker handler for native `fileUpload` blocks. */
  readonly onImportSpreadsheet?: NativeBlockCallbacks['onImportSpreadsheet']
  readonly onCapturePhoto?: NativeBlockCallbacks['onCapturePhoto']
  /** Optional native PDF share/viewer handler invoked from the UBE PDF preview sheet. */
  readonly onSharePdf?: ((fileName: string, dataUri: string) => void | Promise<void>) | undefined
  readonly onBack?: (() => void) | undefined
  readonly onStateChange?:
    | ((snap: {
        readonly cardId: string
        readonly state: Readonly<Record<string, unknown>>
      }) => void)
    | undefined
}

function noticeToneOf(status: 'success' | 'failure' | 'unknown'): 'success' | 'danger' | 'warning' {
  if (status === 'success') {
    return 'success'
  }
  return status === 'failure' ? 'danger' : 'warning'
}

function formatReconcileVerdictTag(
  verdict: StackSessionSnapshot['reconcileCheck']['verdict'],
): string {
  if (verdict === 'confirmed') {
    return '[Confirmed in JDE] '
  }
  if (verdict === 'absent') {
    return '[Not found in JDE] '
  }
  if (verdict === 'ambiguous') {
    return '[Ambiguous — verify manually] '
  }
  return ''
}

function buildNativeReconcilePrimaryResolution(options: {
  readonly label: string
  readonly isQuarantined: boolean
  readonly attest: (verdict: MutationReconcileVerdict) => void
}) {
  if (options.isQuarantined) {
    return {
      label: 'Clear this notice',
      confirmation:
        'Confirm only after checking JD Edwards for any pending update on this station.',
      onPress: () => options.attest('discard-quarantined'),
      testID: 'native-reconcile-unlock',
    }
  }
  return {
    label: 'Confirmed in JD Edwards — continue',
    confirmation: `Confirm only after verifying that "${options.label}" already posted in JD Edwards.`,
    onPress: () => options.attest('confirmed'),
    testID: 'native-reconcile-unlock',
  }
}

function formatNativeReconcileCopy(
  checkpoint: NonNullable<StackSessionSnapshot['pendingReconcile']>,
  reconcileCheck: StackSessionSnapshot['reconcileCheck'],
  isQuarantined: boolean,
): { readonly title: string; readonly uncheckedMessage: string; readonly checkedMessage: string } {
  if (isQuarantined) {
    const msg =
      'Check JD Edwards to confirm whether any recent update posted before clearing this notice.'
    return {
      title: `Saved progress for "${checkpoint.label}" can't be read`,
      uncheckedMessage: msg,
      checkedMessage: msg,
    }
  }
  const title =
    checkpoint.status === 'pending'
      ? `Previous "${checkpoint.label}" was interrupted`
      : `Confirm "${checkpoint.label}" in JD Edwards`
  const baseMsg =
    checkpoint.inputsSummary !== ''
      ? `${checkpoint.message} (${checkpoint.inputsSummary}).`
      : `${checkpoint.message}.`
  const uncheckedMessage = reconcileCheck.error
    ? `${baseMsg} Last check failed: ${reconcileCheck.error}`
    : `${baseMsg} Tap Check JD Edwards to verify whether this update posted before sending another write.`
  const verdictTag = formatReconcileVerdictTag(reconcileCheck.verdict)
  const checkedMessage = `${verdictTag}${reconcileCheck.summary ?? 'JD Edwards check complete. Confirm status before unlocking.'}`
  return { title, uncheckedMessage, checkedMessage }
}

function renderPendingReconcileOverlay(
  snap: StackSessionSnapshot,
  session: StackSession,
): ReactNode {
  const checkpoint = snap.pendingReconcile
  if (checkpoint === undefined) {
    return null
  }
  const { reconcileCheck } = snap
  const expectedToken = mutationCheckpointTokenOf(checkpoint)
  const expectedEnvelope = snap.executionEnvelope
  const isQuarantined = checkpoint.status === 'quarantined' || checkpoint.quarantined === true
  const copy = formatNativeReconcileCopy(checkpoint, reconcileCheck, isQuarantined)
  const attest = (verdict: MutationReconcileVerdict): void => {
    if (expectedToken !== undefined) {
      void session.acknowledgeReconcile({ verdict, expectedToken, expectedEnvelope })
    }
  }
  const primaryResolution = buildNativeReconcilePrimaryResolution({
    label: checkpoint.label,
    isQuarantined,
    attest,
  })
  const secondaryResolution = !isQuarantined
    ? {
        label: 'Not posted in JD Edwards — allow retry',
        confirmation: `Confirm only after verifying that "${checkpoint.label}" did NOT post in JD Edwards.`,
        onPress: () => attest('absent'),
        testID: 'native-reconcile-absent',
      }
    : undefined
  return (
    <GuardedReconcileNotice
      checkLabel={
        reconcileCheck.phase === 'checked' ? 'Check JD Edwards Again' : 'Check JD Edwards'
      }
      checkTestID="native-reconcile-check"
      checkedMessage={copy.checkedMessage}
      hideCheck={isQuarantined}
      onCheck={() => {
        void session.checkPendingReconcile({ expectedToken, expectedEnvelope })
      }}
      phase={reconcileCheck.phase}
      primaryResolution={primaryResolution}
      secondaryResolution={secondaryResolution}
      testID="native-guarded-reconcile"
      title={copy.title}
      uncheckedMessage={copy.uncheckedMessage}
    />
  )
}

function parseNativeConfirmedOutput(
  raw: string,
  repairKind: JournalOutputRepairKind | undefined,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return { ok: false, error: 'Enter the confirmed value from JD Edwards before continuing.' }
  }
  if (repairKind === 'missing-server-id') {
    return { ok: true, value: trimmed }
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return { ok: true, value: JSON.parse(trimmed) as unknown }
    } catch {
      return { ok: false, error: 'Enter a valid confirmed value from JD Edwards.' }
    }
  }
  return { ok: true, value: trimmed }
}

function NativeJournalRepairForm({
  run,
  activeStep,
  busy,
  session,
  discard,
}: {
  readonly run: JournalRunRecord
  readonly activeStep: JournalStepRecord | undefined
  readonly busy: boolean
  readonly session: StackSession
  readonly discard: ReactNode
}) {
  const [rawValue, setRawValue] = useState('')
  const [error, setError] = useState<string | undefined>(undefined)
  const repairKind =
    findOutputRepairSubUnit(activeStep)?.outputRepairKind ?? activeStep?.outputRepairKind
  const isMissingId = repairKind === 'missing-server-id'
  const expectedEnvelope = session.snapshot.executionEnvelope
  const expectedToken = journalRunTokenOf(run)
  return (
    <View style={styles.journalActionsGap}>
      <NativeTextField
        error={error}
        help={
          isMissingId
            ? 'Enter the confirmed document number from JD Edwards so the next steps can continue without resending.'
            : 'Enter the confirmed value from JD Edwards so the next steps can continue without resending.'
        }
        label={isMissingId ? 'Document number from JD Edwards' : 'Confirmed value from JD Edwards'}
        onChangeText={(next) => {
          setRawValue(next)
          setError(undefined)
        }}
        testID={`native-journal-repair-input-${run.runId}`}
        value={rawValue}
      />
      <NativeButton
        disabled={busy || rawValue.trim() === ''}
        fullWidth
        label="Save and continue"
        onPress={() => {
          const parsed = parseNativeConfirmedOutput(rawValue, repairKind)
          if (!parsed.ok) {
            setError(parsed.error)
            return
          }
          setError(undefined)
          void session
            .resolveUnconfirmedJournalStep(run.runId, 'confirmed-succeeded', parsed.value, {
              expectedEnvelope,
              expectedToken,
            })
            .then((resolved) => {
              if (resolved !== undefined) {
                setRawValue('')
              }
            })
        }}
        testID={`native-journal-repair-save-${run.runId}`}
        variant="filled"
      />
      {discard}
    </View>
  )
}

function formatNativeJournalHeadline(
  run: JournalRunRecord,
  activeStep: JournalStepRecord | undefined,
): string {
  if (run.status === 'paused_unconfirmed' && stepRequiresOutputRepair(activeStep)) {
    const repairKind =
      findOutputRepairSubUnit(activeStep)?.outputRepairKind ?? activeStep?.outputRepairKind
    return repairKind === 'missing-server-id'
      ? `${run.label} — Paused — enter confirmed number from JD Edwards`
      : `${run.label} — Paused — enter confirmed value from JD Edwards`
  }
  return `${run.label} — ${formatNativeJournalStatus(run.status)}`
}

function formatNativeJournalStatus(status: JournalRunRecord['status']): string {
  if (status === 'paused_failed') {
    return 'Paused — step failed'
  }
  if (status === 'paused_unconfirmed') {
    return 'Paused — confirm in JD Edwards'
  }
  return status === 'queued' ? 'Queued for sync' : status.replaceAll('_', ' ')
}

function journalRunTone(status: JournalRunRecord['status']): 'danger' | 'warning' | 'info' {
  if (status === 'paused_failed') {
    return 'danger'
  }
  return status === 'paused_unconfirmed' ? 'warning' : 'info'
}

function renderNativeJournalDiscardControl(options: {
  readonly runId: string
  readonly busy: boolean
  readonly confirming: boolean
  readonly onRequestDiscard: (runId: string | undefined) => void
  readonly onConfirmDiscard: () => void
}): ReactNode {
  const { runId, busy, confirming, onRequestDiscard, onConfirmDiscard } = options
  if (confirming) {
    return (
      <View style={styles.journalActionsGap}>
        <NativeButton
          disabled={busy}
          fullWidth
          label="Keep"
          onPress={() => onRequestDiscard(undefined)}
          testID={`native-journal-discard-cancel-${runId}`}
          variant="tonal"
        />
        <NativeButton
          disabled={busy}
          fullWidth
          label="Confirm Discard"
          onPress={onConfirmDiscard}
          testID={`native-journal-discard-confirm-${runId}`}
          variant="danger"
        />
      </View>
    )
  }
  return (
    <NativeButton
      disabled={busy}
      fullWidth
      label="Discard"
      onPress={() => onRequestDiscard(runId)}
      testID={`native-journal-discard-${runId}`}
      variant="danger"
    />
  )
}

function NativeOrphanClaimControls(options: {
  readonly run: JournalRunRecord
  readonly busy: boolean
  readonly session: StackSession
  readonly expectedEnvelope: StackSession['snapshot']['executionEnvelope']
  readonly orphanToken:
    | { readonly scopeKey: string; readonly attemptId: string; readonly revision: string }
    | undefined
  readonly isQuarantined: boolean
}): ReactNode {
  const { run, busy, session, expectedEnvelope, orphanToken, isQuarantined } = options
  const [attestedKey, setAttestedKey] = useState<string | undefined>(undefined)
  const tokenKey = orphanToken
    ? `${orphanToken.scopeKey}\0${orphanToken.attemptId}\0${orphanToken.revision}`
    : undefined
  const attested = tokenKey !== undefined && attestedKey === tokenKey
  const attest = (verdict: 'confirmed' | 'absent' | 'discard-quarantined') => {
    if (!attested || orphanToken === undefined) {
      return
    }
    void session
      .discardJournalRun(run.runId, { expectedEnvelope, expectedToken: orphanToken, verdict })
      .then((cleared) => {
        if (cleared) {
          setAttestedKey(undefined)
        }
      })
  }
  const attestLabel = isQuarantined
    ? 'I checked JD Edwards and confirmed this quarantined record can be cleared'
    : 'I verified in JD Edwards whether this update already posted'
  return (
    <View style={styles.journalActionsGap}>
      <NativeButton
        disabled={busy || orphanToken === undefined}
        fullWidth
        label={`${attested ? '[x]' : '[ ]'} ${attestLabel}`}
        onPress={() => setAttestedKey(attested ? undefined : tokenKey)}
        testID={`native-orphan-attest-${run.runId}`}
        variant="tonal"
      />
      {isQuarantined ? (
        <NativeButton
          disabled={busy || !attested}
          fullWidth
          label="Clear quarantined claim"
          onPress={() => attest('discard-quarantined')}
          testID={`native-orphan-discard-quarantined-${run.runId}`}
          variant="danger"
        />
      ) : (
        <>
          <NativeButton
            disabled={busy || !attested}
            fullWidth
            label="It posted — clear claim"
            onPress={() => attest('confirmed')}
            testID={`native-orphan-confirmed-${run.runId}`}
            variant="filled"
          />
          <NativeButton
            disabled={busy || !attested}
            fullWidth
            label="Not posted — discard"
            onPress={() => attest('absent')}
            testID={`native-orphan-absent-${run.runId}`}
            variant="danger"
          />
        </>
      )}
    </View>
  )
}

function renderNativeJournalActions(options: {
  readonly run: JournalRunRecord
  readonly busy: boolean
  readonly session: StackSession
  readonly confirmingDiscard: boolean
  readonly onRequestDiscard: (runId: string | undefined) => void
}): ReactNode {
  const { run, busy, session, confirmingDiscard, onRequestDiscard } = options
  const expectedEnvelope = session.snapshot.executionEnvelope
  const stepNum = run.currentStepIndex + 1
  const activeStep = run.steps[run.currentStepIndex]
  const isOrphaned = run.transactionId === ORPHANED_TRANSACTION_ID
  const expectedToken = journalRunTokenOf(run)
  const needsOutputRepair = stepRequiresOutputRepair(activeStep)
  const discard = renderNativeJournalDiscardControl({
    runId: run.runId,
    busy,
    confirming: confirmingDiscard,
    onRequestDiscard,
    onConfirmDiscard: () => {
      onRequestDiscard(undefined)
      void session.discardJournalRun(run.runId, { expectedEnvelope, expectedToken })
    },
  })
  if (run.status === 'paused_failed') {
    return (
      <View style={styles.journalActionsGap}>
        <NativeButton
          disabled={busy}
          fullWidth
          label={`Resume from Step ${stepNum}`}
          onPress={() => {
            void session.resumeJournalRun(run.runId)
          }}
          testID={`native-journal-resume-${run.runId}`}
          variant="filled"
        />
        {discard}
      </View>
    )
  }
  if (run.status === 'paused_unconfirmed') {
    if (isOrphaned) {
      return (
        <NativeOrphanClaimControls
          busy={busy}
          expectedEnvelope={expectedEnvelope}
          isQuarantined={activeStep?.quarantined === true}
          orphanToken={expectedToken}
          run={run}
          session={session}
        />
      )
    }
    if (needsOutputRepair) {
      return (
        <NativeJournalRepairForm
          activeStep={run.steps[run.currentStepIndex]}
          busy={busy}
          discard={discard}
          run={run}
          session={session}
        />
      )
    }
    return (
      <View style={styles.journalActionsGap}>
        <NativeButton
          disabled={busy}
          fullWidth
          label="Confirmed in JD Edwards — continue"
          onPress={() => {
            void session.resolveUnconfirmedJournalStep(
              run.runId,
              'confirmed-succeeded',
              undefined,
              { expectedEnvelope, expectedToken },
            )
          }}
          testID={`native-journal-confirm-${run.runId}`}
          variant="filled"
        />
        <NativeButton
          disabled={busy}
          fullWidth
          label={`Verified Absent — Retry Step ${stepNum}`}
          onPress={() => {
            void session.resolveUnconfirmedJournalStep(run.runId, 'explicit-retry', undefined, {
              expectedEnvelope,
              expectedToken,
            })
          }}
          testID={`native-journal-retry-${run.runId}`}
          variant="tonal"
        />
        {discard}
      </View>
    )
  }
  if (run.status === 'queued') {
    return (
      <View style={styles.journalActionsGap}>
        <NativeButton
          disabled={busy}
          fullWidth
          label="Sync Queued"
          onPress={() => {
            void session.syncQueuedTransactions()
          }}
          testID={`native-journal-sync-${run.runId}`}
          variant="filled"
        />
        {discard}
      </View>
    )
  }
  return null
}

function renderJournalRunsOverlay(options: {
  readonly runs: readonly JournalRunRecord[]
  readonly busy: boolean
  readonly session: StackSession
  readonly confirmDiscardRunId: string | undefined
  readonly onRequestDiscard: (runId: string | undefined) => void
}): ReactNode {
  const { runs, busy, session, confirmDiscardRunId, onRequestDiscard } = options
  const visible = runs.filter(
    (r) =>
      r.status === 'paused_failed' || r.status === 'paused_unconfirmed' || r.status === 'queued',
  )
  if (visible.length === 0) {
    return null
  }
  return (
    <View style={styles.cardBody} testID="native-journal-runs">
      {visible.map((run) => {
        const activeStep = run.steps[run.currentStepIndex]
        const summary = run.steps
          .map((s, idx) => `Step ${idx + 1} (${s.label}): ${s.status}`)
          .join(' · ')
        return (
          <Notice
            key={run.runId}
            actions={renderNativeJournalActions({
              run,
              busy,
              session,
              confirmingDiscard: confirmDiscardRunId === run.runId,
              onRequestDiscard,
            })}
            message={activeStep?.message ? `${activeStep.message} (${summary})` : summary}
            testID={`native-journal-run-${run.runId}`}
            title={formatNativeJournalHeadline(run, activeStep)}
            tone={journalRunTone(run.status)}
          />
        )
      })}
    </View>
  )
}

function renderOfflineSnapshotsOverlay(
  snap: StackSessionSnapshot,
  session: StackSession,
): ReactNode {
  const offline = snap.activeSnapshots.filter((entry) => entry.fromOfflineCache)
  if (offline.length === 0) {
    return null
  }
  const now = Date.now()
  const anyStale = offline.some((entry) => entry.stale)
  const details = offline
    .map((entry) => `${entry.label} ${formatSnapshotAsOf(entry.cachedAt, now, entry.ttlSeconds)}`)
    .join(' · ')
  return (
    <Notice
      actions={
        <FullWidthActions>
          <NativeButton
            disabled={snap.busy}
            fullWidth
            label="Refresh Live Data"
            onPress={() => session.refreshOfflineSnapshots()}
            testID="native-snapshot-refresh"
            variant="tonal"
          />
        </FullWidthActions>
      }
      message={`${details}. Updates require a live freshness check before posting.`}
      testID="native-offline-snapshot"
      title={anyStale ? 'Stale offline snapshot' : 'Offline snapshot active'}
      tone="warning"
    />
  )
}

function renderNativeRecoveredBulkActions(
  recoveredBulk: BulkLedgerRecord,
  busy: boolean,
  onAttest: (verdict: BulkRecoveryVerdict) => void,
): ReactNode {
  const isQuarantined = recoveredBulk.status === 'quarantined' || recoveredBulk.quarantined === true
  if (isQuarantined) {
    return (
      <FullWidthActions>
        <NativeButton
          disabled={busy}
          fullWidth
          label="Clear this notice"
          onPress={() => onAttest('discard-quarantined')}
          testID="native-recovered-bulk-discard"
          variant="tonal"
        />
      </FullWidthActions>
    )
  }
  return (
    <FullWidthActions>
      <NativeButton
        disabled={busy}
        fullWidth
        label="Confirmed in JD Edwards — clear notice"
        onPress={() => onAttest('confirmed')}
        testID="native-recovered-bulk-confirmed"
        variant="filled"
      />
      <NativeButton
        disabled={busy}
        fullWidth
        label="Verified absent in JD Edwards — clear notice"
        onPress={() => onAttest('absent')}
        testID="native-recovered-bulk-absent"
        variant="tonal"
      />
    </FullWidthActions>
  )
}

function formatNativeRecoveredBulkMessage(
  recoveredBulk: BulkLedgerRecord,
  isQuarantined: boolean,
): string {
  if (isQuarantined) {
    return 'Check JD Edwards to verify which rows posted before clearing this notice.'
  }
  if (recoveredBulk.inputsSummary !== undefined && recoveredBulk.inputsSummary !== '') {
    return `Stopped at row ${recoveredBulk.completed} of ${recoveredBulk.total} (${recoveredBulk.rowKey ?? 'row'} · ${recoveredBulk.inputsSummary}). Check JD Edwards and confirm whether this row posted.`
  }
  return `${recoveredBulk.completed} of ${recoveredBulk.total} rows recorded before this session stopped. Check JD Edwards to confirm which rows posted before continuing.`
}

function renderRecoveredBulkOverlay(
  recoveredBulk: BulkLedgerRecord | undefined,
  busy: boolean,
  session: StackSession,
): ReactNode {
  if (recoveredBulk === undefined) {
    return null
  }
  const onAttest = (verdict: BulkRecoveryVerdict): void => {
    const expectedToken = bulkLedgerTokenOf(recoveredBulk)
    if (expectedToken !== undefined) {
      void session.acknowledgeRecoveredBulk({
        verdict,
        expectedToken,
        expectedEnvelope: session.snapshot.executionEnvelope,
      })
    }
  }
  const isQuarantined = recoveredBulk.status === 'quarantined' || recoveredBulk.quarantined === true
  const title = isQuarantined
    ? `Saved progress for "${recoveredBulk.label}" can't be read`
    : `Previous "${recoveredBulk.label}" was interrupted`
  const message = formatNativeRecoveredBulkMessage(recoveredBulk, isQuarantined)
  return (
    <Notice
      actions={renderNativeRecoveredBulkActions(recoveredBulk, busy, onAttest)}
      message={message}
      testID="native-recovered-bulk"
      title={title}
      tone="warning"
    />
  )
}

function renderSessionOverlays(
  snap: StackSessionSnapshot,
  ctx: EvalContext,
  session: StackSession,
  isOnline: boolean,
  confirmDiscardRunId: string | undefined,
  onRequestDiscardRun: (runId: string | undefined) => void,
): ReactNode {
  const { recoveredBulk, notice, bulkSummary, pendingConfirm } = snap
  const offlineCommand = (entryId: string) => {
    const entry = snap.offlineQueue.find((item) => item.id === entryId)
    return {
      expectedEnvelope: snap.executionEnvelope,
      expectedToken: entry && mutationCheckpointTokenOf(entry),
    }
  }
  return (
    <>
      {snap.entitlementDenied !== undefined ? (
        <Notice
          message={snap.entitlementDenied}
          testID="native-entitlement-denied"
          title="Read-only — missing workflow entitlement"
          tone="danger"
        />
      ) : null}
      <OfflineOutboxPanel
        busy={snap.busy}
        entries={snap.offlineQueue}
        isOnline={isOnline}
        onDiscardEntry={(entryId) => {
          void session.discardOfflineEntry(entryId, offlineCommand(entryId))
        }}
        onRetryEntry={(entryId) => {
          void session.retryOfflineEntry(entryId, offlineCommand(entryId))
        }}
        onSyncNow={() => {
          void session.syncOfflineQueue()
        }}
      />
      {renderJournalRunsOverlay({
        runs: snap.journalRuns,
        busy: snap.busy,
        session,
        confirmDiscardRunId,
        onRequestDiscard: onRequestDiscardRun,
      })}
      {renderOfflineSnapshotsOverlay(snap, session)}
      {renderPendingReconcileOverlay(snap, session)}
      {renderRecoveredBulkOverlay(recoveredBulk, snap.busy, session)}
      {snap.pendingDraft !== undefined ? (
        <Notice
          actions={
            <FullWidthActions>
              <NativeButton
                disabled={snap.busy}
                fullWidth
                label="Resume Saved Draft"
                onPress={() => session.resumePendingDraft()}
                testID="draft-resume-button"
                variant="filled"
              />
              <NativeButton
                disabled={snap.busy}
                fullWidth
                label="Discard Draft"
                onPress={() => {
                  void session.discardPendingDraft()
                }}
                testID="draft-discard-button"
                variant="tonal"
              />
            </FullWidthActions>
          }
          message={`Saved draft (rev ${snap.pendingDraft.revision}) found for this scope.`}
          testID="native-pending-draft"
          title="Saved draft available"
          tone="info"
        />
      ) : null}
      {snap.draftError !== undefined ? (
        <Notice message={snap.draftError} testID="native-draft-error" tone="warning" />
      ) : null}
      {notice ? (
        <Notice
          message={notice.guidance}
          testID="native-stack-notice"
          title={notice.headline}
          tone={noticeToneOf(notice.status)}
        />
      ) : null}
      {bulkSummary ? (
        <BatchOutcome
          confirmedCount={bulkSummary.outcomes.filter((o) => o.status === 'success').length}
          failedCount={bulkSummary.outcomes.filter((o) => o.status === 'failure').length}
          onDismiss={() => session.dismissBulkSummary()}
          onRetryFailed={() => session.retryFailedBulkRows()}
          testID="native-bulk-outcome"
          title={bulkSummary.bulk.label}
          unconfirmedCount={bulkSummary.outcomes.filter((o) => o.status === 'unknown').length}
        />
      ) : null}
      {pendingConfirm ? (
        <ConfirmPanel
          busy={snap.busy}
          cancel={{ label: 'Cancel', onPress: () => session.dismissConfirm() }}
          confirm={{
            label: pendingConfirm.actionLabel,
            onPress: () => pendingConfirm.onConfirm(),
          }}
          message={evaluateText(pendingConfirm.message, ctx)}
          testID="native-confirm-panel"
          title={evaluateText(pendingConfirm.title, ctx)}
          tone="warning"
        >
          {renderNativeConfirmDetails(pendingConfirm, ctx)}
        </ConfirmPanel>
      ) : null}
    </>
  )
}

function formatNativeTouches(touches: BindingTouchesSpec | undefined): string {
  if (touches === undefined) {
    return ''
  }
  const parts: string[] = []
  const program = touches.program?.trim()
  if (program) {
    parts.push(program)
  }
  const reads = touches.reads?.map((n) => n.trim()).filter((n) => n !== '') ?? []
  if (reads.length > 0) {
    parts.push(`Reads ${reads.join(', ')}`)
  }
  const writes = touches.writes?.map((n) => n.trim()).filter((n) => n !== '') ?? []
  if (writes.length > 0) {
    parts.push(`Writes ${writes.join(', ')}`)
  }
  return parts.join(' · ')
}

interface NativeConfirmDetailItem {
  readonly label: string
  readonly value: string
}

function pushConfirmDetail(
  items: NativeConfirmDetailItem[],
  label: string,
  value: string | undefined,
): void {
  const clean = value?.trim() ?? ''
  if (clean !== '') {
    items.push({ label, value: clean })
  }
}

function resolveNativeConfirmRole(pending: PendingConfirmation, ctx: EvalContext): string {
  return pending.envelope?.role ?? ctx.user.role ?? (ctx.roles ?? []).join(', ')
}

function collectNativeConfirmEnvelopeItems(
  pending: PendingConfirmation,
  ctx: EvalContext,
): NativeConfirmDetailItem[] {
  const env = pending.envelope
  const items: NativeConfirmDetailItem[] = []
  pushConfirmDetail(items, 'Environment', env ? env.environment : ctx.user.environment)
  pushConfirmDetail(items, 'Server', env ? env.targetIdentity : undefined)
  pushConfirmDetail(items, 'User', env ? env.userId : ctx.user.userId)
  pushConfirmDetail(items, 'Role', resolveNativeConfirmRole(pending, ctx))
  if (env !== undefined && env.branchPlant !== '*NONE') {
    pushConfirmDetail(items, 'Branch', env.branchPlant)
  }
  if (env !== undefined) {
    pushConfirmDetail(items, 'Stack', `${env.specId} v${env.specVersion}`)
  }
  return items
}

function renderNativeConfirmDetails(pending: PendingConfirmation, ctx: EvalContext): ReactNode {
  const items = collectNativeConfirmEnvelopeItems(pending, ctx)
  pushConfirmDetail(items, 'Destination', pending.destination)
  pushConfirmDetail(items, 'JDE objects', formatNativeTouches(pending.touches))
  for (const fact of pending.facts ?? []) {
    pushConfirmDetail(items, fact.key, fact.value)
  }
  if (items.length === 0) {
    return null
  }
  return (
    <View style={styles.journalActionsGap} testID="native-confirm-details">
      {items.map((entry) => (
        <NativeText key={`${entry.label}:${entry.value}`} variant="meta">
          {`${entry.label}: ${entry.value}`}
        </NativeText>
      ))}
    </View>
  )
}

function useNoticeFeedback(
  notice: StackSessionSnapshot['notice'],
  lastFeedback: StackSessionSnapshot['lastFeedback'],
): void {
  const feedback = useOperatorFeedback()
  const lastNoticeRef = useRef<string | undefined>(undefined)
  const lastEventIdRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    const sig = notice ? `${notice.status}:${notice.headline}:${notice.guidance}` : undefined
    if (sig !== undefined && sig !== lastNoticeRef.current) {
      if (notice?.status === 'success') {
        feedback.notify('success')
      } else if (notice?.status === 'failure' || notice?.status === 'unknown') {
        feedback.notify('error')
      }
    }
    lastNoticeRef.current = sig
  }, [feedback, notice])

  useEffect(() => {
    if (lastFeedback === undefined || lastFeedback.id === lastEventIdRef.current) {
      return
    }
    lastEventIdRef.current = lastFeedback.id
    feedback.notify(lastFeedback.tone === 'success' ? 'success' : 'error')
    if (lastFeedback.speak && feedback.speak) {
      feedback.speak(lastFeedback.speak)
    }
  }, [feedback, lastFeedback])
}

function useHardwareKeyBinding(
  scanner: NativeScannerBridge | undefined,
  activeCard: StackSpec['cards'][number] | undefined,
  lintBlocked: boolean,
  session: StackSession,
): void {
  useEffect(() => {
    if (!scanner?.onHardwareKey || !activeCard || lintBlocked) {
      return undefined
    }
    return scanner.onHardwareKey((key) => {
      const cleanKey = key.trim().toUpperCase()
      if (cleanKey === '' || session.snapshot.busy) {
        return
      }
      const ctx = session.context()
      const matched = findActiveHotkeyButton(
        activeCard.blocks,
        cleanKey,
        ctx,
        session.activeScope.activeTabs,
      )
      if (matched === undefined) {
        return
      }
      if (matched.form !== undefined) {
        session.runFormActions(
          matched.form.fields,
          matched.button.actions,
          matched.form.validations,
        )
        return
      }
      void session.runActions(matched.button.actions)
    })
  }, [activeCard, lintBlocked, scanner, session])
}

function useCardVoicePrompt(
  activeCard: StackSpec['cards'][number] | undefined,
  session: StackSession,
): void {
  const feedback = useOperatorFeedback()
  const lastCardRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!activeCard || activeCard.id === lastCardRef.current) {
      return
    }
    lastCardRef.current = activeCard.id
    if (activeCard.speakOnEnter && feedback.speak) {
      const spoken = evaluateText({ $template: activeCard.speakOnEnter }, session.context()).trim()
      if (spoken !== '') {
        feedback.speak(spoken)
      }
    }
  }, [activeCard, feedback, session])
}

function useExternalScannerBinding(
  scanner: NativeScannerBridge | undefined,
  activeCard: StackSpec['cards'][number] | undefined,
  lintBlocked: boolean,
  session: StackSession,
): void {
  useEffect(() => {
    if (!scanner?.onExternalScan || !activeCard || lintBlocked) {
      return undefined
    }
    return scanner.onExternalScan((barcode) => {
      void session.routeScan(barcode)
    })
  }, [activeCard, lintBlocked, scanner, session])
}

function buildContextItems(
  user: EnterpriseOne['user'],
  operatingContext: HostOperatingContext,
): readonly {
  readonly label: string
  readonly value: string
}[] {
  const operator = operatingContext.employeeId?.trim() || user.userId || 'Operator'
  const branch = operatingContext.branchPlant?.trim()
  const workCenter = operatingContext.workCenter?.trim()
  return [
    { label: 'User', value: operator },
    ...(branch ? [{ label: 'Branch', value: branch }] : []),
    ...(workCenter ? [{ label: 'Work Ctr', value: workCenter }] : []),
    ...(user.environment ? [{ label: 'Env', value: user.environment }] : []),
  ]
}

function renderLintBlockedScreen(
  findings: ReturnType<typeof lintStackSpec>,
  onBack: (() => void) | undefined,
): ReactNode {
  const firstErr = findings.find((f) => f.severity === 'error')
  return (
    <DraftStatusScreen
      message={firstErr?.message ?? 'Fix preflight validation errors before running this app.'}
      primaryAction={onBack ? { label: 'Back to Apps', onPress: onBack } : undefined}
      testID="native-stack-lint-blocked"
      title="This app cannot run on handheld"
      tone="danger"
    />
  )
}

function useOfflineReconnectSync(
  isOnline: boolean,
  pendingCount: number,
  session: StackSession,
): void {
  const prevOnlineRef = useRef(isOnline)
  useEffect(() => {
    const wasOffline = !prevOnlineRef.current
    prevOnlineRef.current = isOnline
    if (wasOffline && isOnline && pendingCount > 0) {
      void session.syncOfflineQueue()
    }
  }, [isOnline, pendingCount, session])
}

function renderPdfPreviewSheet(
  pdf: StackSessionSnapshot['activePdfPreview'],
  session: StackSession,
  onSharePdf: NativeStackRendererProps['onSharePdf'],
): ReactNode {
  return (
    <TaskSheet
      onClose={() => session.dismissPdfPreview()}
      open={pdf !== undefined}
      subtitle={pdf ? `${pdf.reportName} · Job ${pdf.jobNumber}` : undefined}
      testID="native-pdf-preview-sheet"
      title={pdf?.fileName ?? 'UBE PDF Output'}
    >
      {pdf ? (
        <FullWidthActions>
          <NativeText variant="body">
            {`PDF report ready (${pdf.fileName}). Open or share with your device viewer.`}
          </NativeText>
          {onSharePdf !== undefined ? (
            <NativeButton
              fullWidth
              label="Open / Share PDF"
              onPress={() => {
                void onSharePdf(pdf.fileName, pdf.dataUri)
              }}
              testID="native-pdf-share-btn"
              variant="filled"
            />
          ) : null}
          <NativeButton
            fullWidth
            label="Close"
            onPress={() => session.dismissPdfPreview()}
            testID="native-pdf-close-btn"
            variant="tonal"
          />
        </FullWidthActions>
      ) : null}
    </TaskSheet>
  )
}

function renderNativeBranchSwitcher(options: {
  readonly operatingContext: HostOperatingContext
  readonly busy: boolean
  readonly session: StackSession
  readonly onSwitchBranchPlant: ((branchPlant: string) => void) | undefined
}): ReactNode {
  const authorizedBranches = options.operatingContext.authorizedBranches ?? []
  if (authorizedBranches.length <= 1) {
    return null
  }
  return (
    <FilterBar
      onChange={(code) => {
        if (!options.busy && options.session.switchBranchPlant(code)) {
          options.onSwitchBranchPlant?.(code)
        }
      }}
      options={authorizedBranches.map((opt) => ({
        value: opt.code.trim(),
        label: opt.label ? `${opt.code.trim()} · ${opt.label}` : opt.code.trim(),
      }))}
      testID="native-branch-switcher"
      value={options.operatingContext.branchPlant?.trim() ?? ''}
    />
  )
}

function renderActiveStackFrame(options: {
  readonly spec: StackSpec
  readonly activeCard: StackSpec['cards'][number]
  readonly drawerCard: StackSpec['cards'][number] | undefined
  readonly enterpriseOne: EnterpriseOne
  readonly snap: StackSessionSnapshot
  readonly ctx: EvalContext
  readonly cb: NativeBlockCallbacks
  readonly session: StackSession
  readonly t: StackTranslator
  readonly isOnline: boolean
  readonly onSharePdf: NativeStackRendererProps['onSharePdf']
  readonly onBack: (() => void) | undefined
  readonly confirmDiscardRunId: string | undefined
  readonly onRequestDiscardRun: (runId: string | undefined) => void
  readonly editRowTarget: NativeRowEditTarget | undefined
  readonly onCloseRowEditor: () => void
  readonly onSwitchBranchPlant?: ((branchPlant: string) => void) | undefined
}): ReactNode {
  const {
    spec,
    activeCard,
    drawerCard,
    enterpriseOne,
    snap,
    ctx,
    cb,
    session,
    t,
    isOnline,
    onSharePdf,
    onBack,
    confirmDiscardRunId,
    onRequestDiscardRun,
    editRowTarget,
    onCloseRowEditor,
    onSwitchBranchPlant,
  } = options
  const activeDesc = activeCard.description
    ? t(`card.${activeCard.id}.description`, activeCard.description)
    : undefined
  const drawerDesc = drawerCard?.description
    ? t(`card.${drawerCard.id}.description`, drawerCard.description)
    : undefined
  return (
    <WorkflowFrame
      backDisabled={snap.busy}
      contextBar={
        <WorkContextBar items={buildContextItems(enterpriseOne.user, snap.operatingContext)} />
      }
      onBack={onBack}
      subtitle={spec.meta.subtitle ? t('meta.subtitle', spec.meta.subtitle) : undefined}
      testID={`native-stack-${spec.meta.id}`}
      title={t('meta.title', spec.meta.title)}
    >
      {renderNativeBranchSwitcher({
        operatingContext: snap.operatingContext,
        busy: snap.busy,
        session,
        onSwitchBranchPlant,
      })}
      {spec.cards.length > 1 ? (
        <FilterBar
          onChange={(cardId) => {
            void session.runActions([{ type: 'navigate', cardId }])
          }}
          options={spec.cards.map((c) => ({
            value: c.id,
            label: t(`card.${c.id}.title`, c.title),
          }))}
          testID="native-card-tabs"
          value={activeCard.id}
        />
      ) : null}
      {renderSessionOverlays(
        snap,
        ctx,
        session,
        isOnline,
        confirmDiscardRunId,
        onRequestDiscardRun,
      )}
      <View style={styles.cardBody}>
        {activeDesc ? <NativeText variant="meta">{activeDesc}</NativeText> : null}
        {activeCard.blocks.map((block) => renderNativeBlock(block, ctx, cb))}
      </View>
      <TaskSheet
        onClose={() => session.closeDrawer()}
        open={drawerCard !== undefined}
        subtitle={drawerDesc}
        testID="native-drawer-sheet"
        title={drawerCard ? t(`card.${drawerCard.id}.title`, drawerCard.title) : ''}
      >
        {drawerCard?.blocks.map((block) => renderNativeBlock(block, ctx, cb))}
      </TaskSheet>
      {renderPdfPreviewSheet(snap.activePdfPreview, session, onSharePdf)}
      <NativeRowEditorSheet
        busy={snap.busy}
        ctx={ctx}
        onClose={onCloseRowEditor}
        onDelete={(block, rowIndex) => session.deleteTableRow(block.rowsPath, rowIndex)}
        onSave={(block, rowIndex, updates) => {
          for (const [colKey, value] of Object.entries(updates)) {
            session.updateTableCell(block.rowsPath, rowIndex, colKey, value)
          }
        }}
        target={editRowTarget}
      />
    </WorkflowFrame>
  )
}

/**
 * Native React Native / Expo StackRenderer executing validated Tier-1 `StackSpec` apps
 * directly through `@tamesystems/rondo-stacks/core` `StackSession` on Kento Redwood RN tokens.
 */
export function NativeStackRenderer({
  spec,
  enterpriseOne,
  runtimeEnv,
  roles,
  operatingContext,
  onSwitchBranchPlant,
  scanner,
  isOnline = true,
  isTablet: controlledTablet,
  onRequestCameraScan,
  onCaptureLocation,
  onImportSpreadsheet,
  onCapturePhoto,
  onSharePdf,
  onBack,
  onStateChange,
}: NativeStackRendererProps) {
  const { width } = useWindowDimensions()
  const isTablet = controlledTablet ?? width >= 768
  const [, setTick] = useState(0)
  const [confirmDiscardRunId, setConfirmDiscardRunId] = useState<string | undefined>(undefined)
  const [editRowTarget, setEditRowTarget] = useState<NativeRowEditTarget | undefined>(undefined)
  const session = useMemo(
    () =>
      new StackSession(() => {
        setTick((n) => n + 1)
      }, runtimeEnv),
    [runtimeEnv],
  )

  useEffect(() => () => session.dispose(), [session])

  const lintFindings = useMemo(() => lintStackSpec(spec), [spec])
  const lintBlocked = hasLintErrors(lintFindings)

  useEffect(() => {
    if (lintBlocked) {
      return
    }
    if (operatingContext !== undefined) {
      session.setOperatingContext(operatingContext)
    }
    const reset = session.sync(spec, enterpriseOne, undefined, roles)
    if (reset) {
      session.startCurrentCard()
    }
    setTick((n) => n + 1)
  }, [enterpriseOne, lintBlocked, operatingContext, roles, session, spec])

  const snap = session.snapshot
  useNoticeFeedback(snap.notice, snap.lastFeedback)
  useOfflineReconnectSync(isOnline, snap.offlineQueue.length, session)

  const onStateChangeRef = useRef(onStateChange)
  onStateChangeRef.current = onStateChange

  useEffect(() => {
    onStateChangeRef.current?.({ cardId: snap.currentCardId, state: snap.state })
  }, [snap.currentCardId, snap.state])

  const activeCard = spec.cards.find((c) => c.id === snap.currentCardId) ?? spec.cards[0]
  useExternalScannerBinding(scanner, activeCard, lintBlocked, session)
  useHardwareKeyBinding(scanner, activeCard, lintBlocked, session)
  useCardVoicePrompt(activeCard, session)

  if (lintBlocked) {
    return renderLintBlockedScreen(lintFindings, onBack)
  }
  if (activeCard === undefined) {
    return null
  }

  const localePrefs = resolveJdeLocalePreferences(enterpriseOne.user)
  const t = createStackTranslator(spec, enterpriseOne.user.locale)
  const drawerCard = snap.drawerCardId
    ? spec.cards.find((c) => c.id === snap.drawerCardId)
    : undefined
  return renderActiveStackFrame({
    spec,
    activeCard,
    drawerCard,
    enterpriseOne,
    snap,
    ctx: session.context(),
    cb: {
      session,
      busy: snap.busy,
      hasLoadError: snap.notice?.status === 'failure' || isAttachmentLoadErrorNotice(snap.notice),
      scannerMode: scanner?.scannerMode ?? true,
      isTablet,
      fieldErrors: snap.fieldErrors,
      formErrors: snap.formErrors,
      localePrefs,
      t,
      onRequestCameraScan:
        onRequestCameraScan !== undefined
          ? (field) => {
              onRequestCameraScan((barcode) => {
                void session.submitScan(field, barcode)
              })
            }
          : undefined,
      onCaptureLocation,
      onImportSpreadsheet,
      onCapturePhoto,
      onSharePdf,
      onEditTableRow: (block, rowIndex, row) => setEditRowTarget({ block, rowIndex, row }),
    },
    session,
    t,
    isOnline,
    onSharePdf,
    onBack,
    confirmDiscardRunId,
    onRequestDiscardRun: setConfirmDiscardRunId,
    editRowTarget,
    onCloseRowEditor: () => setEditRowTarget(undefined),
    onSwitchBranchPlant,
  })
}

const styles = StyleSheet.create({
  cardBody: {
    gap: m.space4,
  },
  journalActionsGap: {
    gap: m.space4,
    width: '100%',
  },
})
