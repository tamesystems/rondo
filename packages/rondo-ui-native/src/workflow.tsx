/** @jsxImportSource react */
import { useEffect, useState, type ReactNode } from 'react'
import { BackHandler, Modal, ScrollView, StyleSheet, Text, View } from 'react-native'

import { isOfflineConflictStatus, type OfflineQueueEntry } from '@tamesystems/rondo-stacks/core'

import {
  FullWidthActions,
  NativeButton,
  NativeText,
  Notice,
  OutcomeNotice,
  StatusBadge,
  Surface,
  type NativeButtonVariant,
} from './primitives.tsx'
import { handheldMetrics as m, useNativeTheme, type NativeTone } from './theme.tsx'

export function useAndroidBackHandler(active: boolean, onBack: () => void): void {
  useEffect(() => {
    if (!active) {
      return undefined
    }
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onBack()
      return true
    })
    return () => sub.remove()
  }, [active, onBack])
}

export interface WorkflowFrameProps {
  readonly title: string
  readonly subtitle?: string | undefined
  readonly headerRight?: ReactNode
  readonly contextBar?: ReactNode
  readonly footer?: ReactNode
  readonly onBack?: (() => void) | undefined
  readonly backDisabled?: boolean | undefined
  readonly children: ReactNode
  readonly testID?: string | undefined
}

/** Full-screen handheld workflow shell with sticky header, scrollable work area, and thumb footer. */
export function WorkflowFrame({
  title,
  subtitle,
  headerRight,
  contextBar,
  footer,
  onBack,
  backDisabled = false,
  children,
  testID,
}: WorkflowFrameProps) {
  const { palette } = useNativeTheme()
  useAndroidBackHandler(onBack !== undefined && !backDisabled, () => onBack?.())

  return (
    <View style={[styles.frame, { backgroundColor: palette.bgBody }]} testID={testID}>
      <View
        style={[
          styles.frameHeader,
          { backgroundColor: palette.bgSurface, borderBottomColor: palette.border },
        ]}
      >
        <View style={styles.frameTitleRow}>
          {onBack ? (
            <NativeButton
              compact
              disabled={backDisabled}
              label="← Back"
              onPress={onBack}
              variant="text"
            />
          ) : null}
          <View style={styles.frameTitleCol}>
            <NativeText numberOfLines={1} variant="title">
              {title}
            </NativeText>
            {subtitle ? (
              <NativeText numberOfLines={1} variant="meta">
                {subtitle}
              </NativeText>
            ) : null}
          </View>
          {headerRight}
        </View>
        {contextBar}
      </View>
      <ScrollView contentContainerStyle={styles.frameContent} keyboardShouldPersistTaps="handled">
        {children}
      </ScrollView>
      {footer ? (
        <View
          style={[
            styles.frameFooter,
            { backgroundColor: palette.bgSurface, borderTopColor: palette.border },
          ]}
        >
          {footer}
        </View>
      ) : null}
    </View>
  )
}

export interface TaskSheetProps {
  readonly open: boolean
  readonly title: string
  readonly subtitle?: string | undefined
  readonly onClose: () => void
  readonly footer?: ReactNode
  readonly children: ReactNode
  readonly testID?: string | undefined
}

/** Android modal bottom sheet for drawers, task details, and pickers. */
export function TaskSheet({
  open,
  title,
  subtitle,
  onClose,
  footer,
  children,
  testID,
}: TaskSheetProps) {
  const { palette } = useNativeTheme()
  return (
    <Modal animationType="slide" onRequestClose={onClose} transparent visible={open}>
      <View style={[styles.sheetScrim, { backgroundColor: palette.scrim }]} testID={testID}>
        <View
          style={[
            styles.sheetContainer,
            { backgroundColor: palette.bgSurface, borderColor: palette.border },
            m.shadowSheet,
          ]}
        >
          <View style={styles.sheetHeader}>
            <View style={styles.frameTitleCol}>
              <NativeText variant="heading">{title}</NativeText>
              {subtitle ? <NativeText variant="meta">{subtitle}</NativeText> : null}
            </View>
            <NativeButton compact label="Close" onPress={onClose} variant="text" />
          </View>
          <ScrollView contentContainerStyle={styles.sheetBody} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
          {footer ? <View style={styles.sheetFooter}>{footer}</View> : null}
        </View>
      </View>
    </Modal>
  )
}

export interface ConfirmActionSpec {
  readonly label: string
  readonly onPress: () => void
  readonly variant?: NativeButtonVariant | undefined
  readonly disabled?: boolean | undefined
  readonly testID?: string | undefined
}

export interface ConfirmPanelProps {
  readonly active?: boolean | undefined
  readonly busy?: boolean | undefined
  readonly title: string
  readonly message: string
  readonly tone?: 'neutral' | 'warning' | 'danger' | undefined
  readonly cancel: ConfirmActionSpec
  readonly confirm: ConfirmActionSpec
  readonly children?: ReactNode
  readonly testID?: string | undefined
}

/**
 * In-flow confirmation beside affected work (never a blind alert).
 * Android hardware Back safely cancels while idle; both controls lock while running.
 */
function resolveChildTestId(
  explicit: string | undefined,
  parent: string | undefined,
  suffix: string,
): string | undefined {
  if (explicit !== undefined) {
    return explicit
  }
  return parent ? `${parent}-${suffix}` : undefined
}

export function ConfirmPanel({
  active = true,
  busy = false,
  title,
  message,
  tone = 'warning',
  cancel,
  confirm,
  children,
  testID,
}: ConfirmPanelProps) {
  useAndroidBackHandler(active && !busy, cancel.onPress)
  const confirmVariant = confirm.variant ?? (tone === 'danger' ? 'danger' : 'filled')
  return (
    <Notice
      actions={
        <View style={styles.confirmActionsGap}>
          <NativeButton
            disabled={busy || cancel.disabled}
            fullWidth
            label={cancel.label}
            onPress={cancel.onPress}
            testID={resolveChildTestId(cancel.testID, testID, 'cancel')}
            variant={cancel.variant ?? 'tonal'}
          />
          <NativeButton
            busy={busy}
            disabled={confirm.disabled}
            fullWidth
            label={confirm.label}
            onPress={confirm.onPress}
            testID={resolveChildTestId(confirm.testID, testID, 'confirm')}
            variant={confirmVariant}
          />
        </View>
      }
      message={message}
      testID={testID}
      title={title}
      tone={tone}
    >
      {children}
    </Notice>
  )
}

export interface ConfirmationController<T> {
  readonly pending: { readonly value: T } | null
  readonly ask: (value: T) => void
  readonly cancel: () => void
  readonly confirm: (run: (value: T) => void) => () => void
}

export function useConfirm<T = void>(): ConfirmationController<T> {
  const [pending, setPending] = useState<{ readonly value: T } | null>(null)
  return {
    pending,
    ask: (value) => setPending({ value }),
    cancel: () => setPending(null),
    confirm: (run) => () => {
      if (pending !== null) {
        const selected = pending.value
        setPending(null)
        run(selected)
      }
    },
  }
}

export interface ReconcileResolutionAction {
  readonly label: string
  readonly onPress: () => void
  readonly confirmation?: string | false | undefined
  readonly disabled?: boolean | undefined
  readonly variant?: NativeButtonVariant | undefined
  readonly testID?: string | undefined
}

export interface ReconcileNoticeProps {
  readonly phase: 'unchecked' | 'checking' | 'checked' | 'resolving'
  readonly title: string
  readonly uncheckedMessage: string
  readonly checkedMessage: string
  readonly checkLabel: string
  readonly checkTestID?: string | undefined
  readonly hideCheck?: boolean | undefined
  readonly onCheck: () => void
  readonly primaryResolution?: ReconcileResolutionAction | undefined
  readonly secondaryResolution?: ReconcileResolutionAction | undefined
  readonly children?: ReactNode
  readonly testID?: string | undefined
}

/**
 * Guides an operator through reconciling a JDE submission whose network reply was lost.
 * Until JDE is checked, checking is the primary action; never auto-replays a mutation.
 */
function renderResolutionButton(
  action: ReconcileResolutionAction | undefined,
  busy: boolean,
  fallback: NativeButtonVariant,
): ReactNode {
  if (action === undefined) {
    return null
  }
  return (
    <NativeButton
      disabled={busy || action.disabled}
      fullWidth
      label={action.label}
      onPress={action.onPress}
      testID={action.testID}
      variant={action.variant ?? fallback}
    />
  )
}

export function ReconcileNotice({
  phase,
  title,
  uncheckedMessage,
  checkedMessage,
  checkLabel,
  checkTestID,
  hideCheck = false,
  onCheck,
  primaryResolution,
  secondaryResolution,
  children,
  testID,
}: ReconcileNoticeProps) {
  const busy = phase === 'checking' || phase === 'resolving'
  const checked = hideCheck || phase === 'checked' || phase === 'resolving'
  return (
    <OutcomeNotice
      actions={
        <FullWidthActions>
          {hideCheck ? null : (
            <NativeButton
              busy={busy}
              busyLabel={phase === 'checking' ? 'Checking JD Edwards…' : 'Saving…'}
              fullWidth
              label={checkLabel}
              onPress={onCheck}
              testID={checkTestID}
              variant={phase === 'unchecked' ? 'filled' : 'tonal'}
            />
          )}
          {checked ? renderResolutionButton(secondaryResolution, busy, 'tonal') : null}
          {checked ? renderResolutionButton(primaryResolution, busy, 'filled') : null}
        </FullWidthActions>
      }
      message={checked ? checkedMessage : uncheckedMessage}
      status="uncertain"
      testID={testID}
      title={title}
    >
      {children}
    </OutcomeNotice>
  )
}

/** Wraps `ReconcileNotice` with an explicit confirmation attestation before unlocking. */
export function GuardedReconcileNotice(props: ReconcileNoticeProps) {
  const confirmation = useConfirm<ReconcileResolutionAction>()
  const pendingAction =
    props.hideCheck || props.phase === 'checked' ? confirmation.pending?.value : undefined
  const guardAction = (
    action?: ReconcileResolutionAction,
  ): ReconcileResolutionAction | undefined => {
    if (action === undefined || action.confirmation === false) {
      return action
    }
    return { ...action, onPress: () => confirmation.ask(action) }
  }
  return (
    <View style={styles.guardedWrap}>
      <ReconcileNotice
        {...props}
        onCheck={() => {
          confirmation.cancel()
          props.onCheck()
        }}
        primaryResolution={guardAction(props.primaryResolution)}
        secondaryResolution={guardAction(props.secondaryResolution)}
      />
      {pendingAction ? (
        <ConfirmPanel
          cancel={{ label: 'Keep locked', onPress: confirmation.cancel }}
          confirm={{
            label: pendingAction.label,
            onPress: confirmation.confirm((selected) => selected.onPress()),
            testID: pendingAction.testID ? `${pendingAction.testID}-confirm` : undefined,
          }}
          message={
            pendingAction.confirmation || 'Confirm only after verifying this transaction in JDE.'
          }
          testID={pendingAction.testID}
          title={`${pendingAction.label}?`}
        />
      ) : null}
    </View>
  )
}

export interface DocumentCardProps {
  readonly title: string
  readonly subtitle?: string | undefined
  readonly status?: { readonly label: string; readonly tone?: NativeTone | undefined } | undefined
  readonly action?:
    | { readonly label: string; readonly onPress: () => void; readonly busy?: boolean | undefined }
    | undefined
  readonly secondaryAction?:
    | { readonly label: string; readonly onPress: () => void; readonly busy?: boolean | undefined }
    | undefined
  readonly children?: ReactNode
  readonly testID?: string | undefined
}

export function DocumentCard({
  title,
  subtitle,
  status,
  action,
  secondaryAction,
  children,
  testID,
}: DocumentCardProps) {
  const busy = Boolean(action?.busy || secondaryAction?.busy)
  return (
    <Surface testID={testID}>
      <View style={styles.docHead}>
        <View style={styles.frameTitleCol}>
          <NativeText variant="heading">{title}</NativeText>
          {subtitle ? <NativeText variant="meta">{subtitle}</NativeText> : null}
        </View>
        {status ? <StatusBadge label={status.label} tone={status.tone} /> : null}
      </View>
      {children}
      {action || secondaryAction ? (
        <FullWidthActions>
          {secondaryAction ? (
            <NativeButton
              busy={secondaryAction.busy}
              disabled={busy}
              fullWidth
              label={secondaryAction.label}
              onPress={secondaryAction.onPress}
              variant="text"
            />
          ) : null}
          {action ? (
            <NativeButton
              busy={action.busy}
              disabled={busy}
              fullWidth
              label={action.label}
              onPress={action.onPress}
              variant="tonal"
            />
          ) : null}
        </FullWidthActions>
      ) : null}
    </Surface>
  )
}

export interface RecordRowDetail {
  readonly label: string
  readonly value: string
}

export interface RecordRowAction {
  readonly id: string
  readonly label: string
  readonly onPress: () => void
  readonly variant?: NativeButtonVariant | undefined
  readonly disabled?: boolean | undefined
}

export interface RecordRowProps {
  readonly title: string
  readonly subtitle?: string | undefined
  readonly metric?: string | undefined
  readonly badge?: { readonly label: string; readonly tone?: NativeTone | undefined } | undefined
  readonly details?: readonly RecordRowDetail[] | undefined
  readonly actions?: readonly RecordRowAction[] | undefined
  readonly testID?: string | undefined
}

/** Stacked thumb-friendly warehouse record card replacing wide horizontal tables on handhelds. */
export function RecordRow({
  title,
  subtitle,
  metric,
  badge,
  details,
  actions,
  testID,
}: RecordRowProps) {
  const { palette } = useNativeTheme()
  return (
    <Surface testID={testID}>
      <View style={styles.recordHead}>
        <View style={styles.frameTitleCol}>
          <NativeText variant="heading">{title || '—'}</NativeText>
          {subtitle ? <NativeText variant="meta">{subtitle}</NativeText> : null}
        </View>
        <View style={styles.recordRight}>
          {metric ? (
            <Text style={[styles.recordMetric, { color: palette.textPrimary }]}>{metric}</Text>
          ) : null}
          {badge ? <StatusBadge label={badge.label} tone={badge.tone} /> : null}
        </View>
      </View>
      {details && details.length > 0 ? (
        <View style={styles.detailGrid}>
          {details.map((item) => (
            <View key={item.label} style={styles.detailItem}>
              <NativeText variant="meta">{item.label}</NativeText>
              <NativeText variant="label">{item.value || '—'}</NativeText>
            </View>
          ))}
        </View>
      ) : null}
      {actions && actions.length > 0 ? (
        <View style={styles.recordActions}>
          {actions.map((act) => (
            <NativeButton
              key={act.id}
              compact
              disabled={act.disabled}
              label={act.label}
              onPress={act.onPress}
              testID={testID ? `${testID}-action-${act.id}` : undefined}
              variant={act.variant ?? 'tonal'}
            />
          ))}
        </View>
      ) : null}
    </Surface>
  )
}

export interface InspectionRowProps {
  readonly title: string
  readonly subtitle?: string | undefined
  readonly statusLabel: string
  readonly statusTone: NativeTone
  readonly note?: string | undefined
  readonly onPress?: (() => void) | undefined
  readonly actionLabel?: string | undefined
  readonly testID?: string | undefined
}

export function InspectionRow({
  title,
  subtitle,
  statusLabel,
  statusTone,
  note,
  onPress,
  actionLabel = 'Inspect',
  testID,
}: InspectionRowProps) {
  return (
    <Surface testID={testID}>
      <View style={styles.recordHead}>
        <View style={styles.frameTitleCol}>
          <NativeText variant="label">{title}</NativeText>
          {subtitle ? <NativeText variant="meta">{subtitle}</NativeText> : null}
        </View>
        <StatusBadge label={statusLabel} tone={statusTone} />
      </View>
      {note ? <NativeText variant="meta">{note}</NativeText> : null}
      {onPress ? (
        <NativeButton compact label={actionLabel} onPress={onPress} variant="tonal" />
      ) : null}
    </Surface>
  )
}

export interface BatchOutcomeProps {
  readonly title: string
  readonly confirmedCount: number
  readonly failedCount: number
  readonly unconfirmedCount: number
  readonly onRetryFailed?: (() => void) | undefined
  readonly onDismiss?: (() => void) | undefined
  readonly testID?: string | undefined
}

function resolveBatchStatus(
  failedCount: number,
  unconfirmedCount: number,
): 'success' | 'error' | 'uncertain' {
  if (unconfirmedCount > 0) {
    return 'uncertain'
  }
  return failedCount > 0 ? 'error' : 'success'
}

export function BatchOutcome({
  title,
  confirmedCount,
  failedCount,
  unconfirmedCount,
  onRetryFailed,
  onDismiss,
  testID,
}: BatchOutcomeProps) {
  const status = resolveBatchStatus(failedCount, unconfirmedCount)
  const summary = `${confirmedCount} confirmed · ${failedCount} failed · ${unconfirmedCount} unconfirmed`
  return (
    <OutcomeNotice
      actions={
        <FullWidthActions>
          {failedCount > 0 && onRetryFailed ? (
            <NativeButton
              fullWidth
              label={`Retry ${failedCount} failed row${failedCount === 1 ? '' : 's'}`}
              onPress={onRetryFailed}
              variant="filled"
            />
          ) : null}
          {onDismiss ? (
            <NativeButton fullWidth label="Dismiss" onPress={onDismiss} variant="tonal" />
          ) : null}
        </FullWidthActions>
      }
      message={summary}
      status={status}
      testID={testID}
      title={title}
    />
  )
}

export interface DraftStatusScreenProps {
  readonly title: string
  readonly message: string
  readonly tone?: NativeTone | undefined
  readonly primaryAction?: { readonly label: string; readonly onPress: () => void } | undefined
  readonly secondaryAction?: { readonly label: string; readonly onPress: () => void } | undefined
  readonly testID?: string | undefined
}

export function DraftStatusScreen({
  title,
  message,
  tone = 'info',
  primaryAction,
  secondaryAction,
  testID,
}: DraftStatusScreenProps) {
  const { palette } = useNativeTheme()
  return (
    <View style={[styles.statusScreen, { backgroundColor: palette.bgBody }]} testID={testID}>
      <Surface>
        <StatusBadge label={title} tone={tone} />
        <NativeText variant="heading">{title}</NativeText>
        <NativeText variant="body">{message}</NativeText>
        {primaryAction || secondaryAction ? (
          <FullWidthActions>
            {primaryAction ? (
              <NativeButton
                fullWidth
                label={primaryAction.label}
                onPress={primaryAction.onPress}
                variant="filled"
              />
            ) : null}
            {secondaryAction ? (
              <NativeButton
                fullWidth
                label={secondaryAction.label}
                onPress={secondaryAction.onPress}
                variant="tonal"
              />
            ) : null}
          </FullWidthActions>
        ) : null}
      </Surface>
    </View>
  )
}

export interface OfflineOutboxPanelProps {
  readonly isOnline: boolean
  readonly entries: readonly OfflineQueueEntry[]
  readonly busy?: boolean | undefined
  readonly onSyncNow: () => void
  readonly onRetryEntry: (entryId: string) => void
  readonly onDiscardEntry: (entryId: string) => void
  readonly testID?: string | undefined
}

function offlineEntryTone(status: OfflineQueueEntry['status']): NativeTone {
  if (isOfflineConflictStatus(status)) {
    return 'danger'
  }
  return status === 'pending' ? 'info' : 'warning'
}

function offlineEntryLabel(status: OfflineQueueEntry['status']): string {
  if (status === 'rejected') {
    return 'Rejected'
  }
  if (status === 'uncertain') {
    return 'Unconfirmed'
  }
  if (status === 'quarantined') {
    return 'Quarantined'
  }
  return status === 'pending' ? 'Syncing' : 'Queued'
}

function buildOfflineSummary(
  isOnline: boolean,
  pendingCount: number,
  conflictCount: number,
): { readonly tone: NativeTone; readonly title: string; readonly message: string } {
  if (conflictCount > 0) {
    return {
      tone: 'danger',
      title: `${conflictCount} offline transaction conflict${conflictCount === 1 ? '' : 's'}`,
      message:
        'Sync paused because JD Edwards rejected or could not confirm a queued write. Review each item before retrying or discarding.',
    }
  }
  if (!isOnline) {
    return {
      tone: 'warning',
      title: pendingCount > 0 ? `Offline · ${pendingCount} queued` : 'Offline mode',
      message:
        pendingCount > 0
          ? 'Queued transactions are saved locally and will sync in order once connectivity returns.'
          : 'Network unavailable. Eligible offline-queueable transactions will be stored locally.',
    }
  }
  return {
    tone: 'info',
    title: `${pendingCount} offline transaction${pendingCount === 1 ? '' : 's'} ready to sync`,
    message: 'Tap Sync Now to send queued writes to JD Edwards in strict FIFO order.',
  }
}

function renderOfflineEntryCard(options: {
  readonly entry: OfflineQueueEntry
  readonly busy: boolean
  readonly isOnline: boolean
  readonly armedDiscard: boolean
  readonly onRetry: () => void
  readonly onArmDiscard: () => void
  readonly onCancelDiscard: () => void
  readonly onConfirmDiscard: () => void
}): ReactNode {
  const { entry, busy, isOnline, armedDiscard } = options
  return (
    <Surface key={entry.id} testID={`offline-entry-${entry.id}`}>
      <View style={styles.recordHead}>
        <View style={styles.frameTitleCol}>
          <NativeText variant="label">{entry.label}</NativeText>
          <NativeText variant="meta">{entry.orchestration}</NativeText>
        </View>
        <StatusBadge
          label={offlineEntryLabel(entry.status)}
          tone={offlineEntryTone(entry.status)}
        />
      </View>
      {entry.lastError ? <NativeText variant="meta">{entry.lastError}</NativeText> : null}
      {armedDiscard ? (
        <View style={styles.confirmActionsGap} testID={`offline-discard-guard-${entry.id}`}>
          <NativeText variant="meta">
            Discarding removes this queued write from the device without sending it to JD Edwards.
          </NativeText>
          <View style={styles.destructiveRowGap}>
            <NativeButton
              compact
              disabled={busy}
              label="Keep"
              onPress={options.onCancelDiscard}
              testID={`offline-discard-cancel-${entry.id}`}
              variant="tonal"
            />
            <NativeButton
              compact
              disabled={busy}
              label="Confirm Discard"
              onPress={options.onConfirmDiscard}
              testID={`offline-discard-confirm-${entry.id}`}
              variant="danger"
            />
          </View>
        </View>
      ) : (
        <View style={styles.destructiveRowGap}>
          <NativeButton
            compact
            disabled={busy || !isOnline}
            label="Retry"
            onPress={options.onRetry}
            testID={`offline-retry-${entry.id}`}
            variant="filled"
          />
          <NativeButton
            compact
            disabled={busy}
            label="Discard"
            onPress={options.onArmDiscard}
            testID={`offline-discard-${entry.id}`}
            variant="danger"
          />
        </View>
      )}
    </Surface>
  )
}

/**
 * Operator-visible offline store-and-forward outbox bar and conflict resolution sheet.
 * Never silently discards JDE rejections; every conflicted write requires explicit Retry or 2-step Discard.
 */
export function OfflineOutboxPanel({
  isOnline,
  entries,
  busy = false,
  onSyncNow,
  onRetryEntry,
  onDiscardEntry,
  testID = 'native-offline-outbox',
}: OfflineOutboxPanelProps) {
  const [sheetOpen, setSheetOpen] = useState(false)
  const [armedDiscardId, setArmedDiscardId] = useState<string | undefined>(undefined)
  if (isOnline && entries.length === 0) {
    return null
  }
  const conflictCount = entries.filter((e) => isOfflineConflictStatus(e.status)).length
  const pendingCount = entries.length - conflictCount
  const summary = buildOfflineSummary(isOnline, pendingCount, conflictCount)

  return (
    <View testID={testID}>
      <Surface>
        <View style={styles.recordHead}>
          <View style={styles.frameTitleCol}>
            <NativeText variant="heading">{summary.title}</NativeText>
            <NativeText variant="meta">{summary.message}</NativeText>
          </View>
          <StatusBadge label={isOnline ? 'Online' : 'Offline'} tone={summary.tone} />
        </View>
        {entries.length > 0 ? (
          <View style={styles.recordActions}>
            <NativeButton
              busy={busy}
              compact
              disabled={busy || !isOnline || conflictCount > 0}
              label="Sync Now"
              onPress={onSyncNow}
              testID="offline-outbox-sync"
              variant="filled"
            />
            <NativeButton
              compact
              label={`Review Queue (${entries.length})`}
              onPress={() => setSheetOpen(true)}
              testID="offline-outbox-review"
              variant="tonal"
            />
          </View>
        ) : null}
      </Surface>
      <TaskSheet
        onClose={() => {
          setArmedDiscardId(undefined)
          setSheetOpen(false)
        }}
        open={sheetOpen}
        subtitle="FIFO store-and-forward queue for JD Edwards"
        testID="offline-outbox-sheet"
        title="Offline Transaction Queue"
      >
        {entries.length === 0 ? (
          <NativeText variant="body">All queued transactions have been cleared.</NativeText>
        ) : (
          entries.map((entry) =>
            renderOfflineEntryCard({
              entry,
              busy,
              isOnline,
              armedDiscard: armedDiscardId === entry.id,
              onRetry: () => {
                setArmedDiscardId(undefined)
                onRetryEntry(entry.id)
              },
              onArmDiscard: () => setArmedDiscardId(entry.id),
              onCancelDiscard: () => setArmedDiscardId(undefined),
              onConfirmDiscard: () => {
                setArmedDiscardId(undefined)
                onDiscardEntry(entry.id)
              },
            }),
          )
        )}
      </TaskSheet>
    </View>
  )
}

const styles = StyleSheet.create({
  frame: {
    flex: 1,
  },
  frameHeader: {
    borderBottomWidth: 1,
    paddingHorizontal: m.space4,
    paddingVertical: m.space3,
    gap: m.space2,
  },
  frameTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: m.space2,
  },
  frameTitleCol: {
    flex: 1,
    gap: 2,
  },
  frameContent: {
    padding: m.space4,
    gap: m.space4,
  },
  frameFooter: {
    borderTopWidth: 1,
    padding: m.space4,
    gap: m.space2,
  },
  sheetScrim: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheetContainer: {
    borderTopLeftRadius: m.radiusXl,
    borderTopRightRadius: m.radiusXl,
    borderWidth: 1,
    padding: m.space4,
    gap: m.space3,
    maxHeight: '85%',
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: m.space2,
  },
  sheetBody: {
    gap: m.space3,
    paddingBottom: m.space3,
  },
  sheetFooter: {
    paddingTop: m.space2,
  },
  guardedWrap: {
    gap: m.space3,
  },
  docHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: m.space2,
  },
  recordHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: m.space3,
  },
  recordRight: {
    alignItems: 'flex-end',
    gap: 4,
  },
  recordMetric: {
    fontSize: m.fontLg,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  detailGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: m.space3,
  },
  detailItem: {
    minWidth: '42%',
    gap: 2,
  },
  recordActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: m.space2,
    paddingTop: m.space1,
  },
  confirmActionsGap: {
    gap: m.space4,
    width: '100%',
  },
  destructiveRowGap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: m.space4,
    paddingTop: m.space2,
  },
  statusScreen: {
    flex: 1,
    justifyContent: 'center',
    padding: m.space4,
  },
})
