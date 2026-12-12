/** @jsxImportSource react */
import { StyleSheet, View } from 'react-native'

import type { JdeNotificationItem, WatchlistAlertEvent } from '@tamesystems/rondo-host'
import {
  FullWidthActions,
  handheldMetrics as m,
  NativeButton,
  NativeText,
  Notice,
  RecordRow,
  TaskSheet,
} from '@tamesystems/rondo-ui-native'

export interface AlertsDrawerSheetProps {
  readonly open: boolean
  readonly busy: boolean
  readonly error: string | undefined
  readonly watchlistAlerts: readonly WatchlistAlertEvent[]
  readonly notifications: readonly JdeNotificationItem[]
  readonly onRefresh: () => void
  readonly onClearAlerts: () => void
  readonly onClose: () => void
}

/** Live JD Edwards Watchlist & Notification Center alert bell drawer for handheld operators. */
export function AlertsDrawerSheet({
  open,
  busy,
  error,
  watchlistAlerts,
  notifications,
  onRefresh,
  onClearAlerts,
  onClose,
}: AlertsDrawerSheetProps) {
  const totalCount = watchlistAlerts.length + notifications.length

  return (
    <TaskSheet
      onClose={onClose}
      open={open}
      subtitle="Live JD Edwards Watchlist thresholds and Notification Center messages"
      testID="alerts-drawer-sheet"
      title={`JDE Alerts (${totalCount})`}
    >
      {error ? (
        <Notice
          message={error}
          testID="alerts-error"
          title="Could not refresh alerts"
          tone="warning"
        />
      ) : null}
      <FullWidthActions>
        <NativeButton
          busy={busy}
          busyLabel="Checking JDE…"
          fullWidth
          label="Refresh Alerts"
          onPress={onRefresh}
          testID="alerts-refresh-btn"
          variant="filled"
        />
        {totalCount > 0 ? (
          <NativeButton
            fullWidth
            label="Acknowledge All"
            onPress={onClearAlerts}
            testID="alerts-clear-btn"
            variant="tonal"
          />
        ) : null}
      </FullWidthActions>
      {totalCount === 0 ? (
        <Notice
          message="No active Watchlist escalations or unread EnterpriseOne notifications."
          testID="alerts-empty"
          title="All clear"
          tone="success"
        />
      ) : (
        <View style={styles.list}>
          {watchlistAlerts.map((alert) => (
            <RecordRow
              badge={{
                label: `${alert.count} (${alert.status.toUpperCase()})`,
                tone: alert.status === 'critical' ? 'danger' : 'warning',
              }}
              key={`wl-${alert.watchlistId}`}
              subtitle={`Watchlist ${alert.watchlistId}`}
              testID={`alert-wl-${alert.watchlistId}`}
              title={alert.label}
            />
          ))}
          {notifications.map((item) => (
            <RecordRow
              badge={{
                label: item.unread ? 'NEW' : 'READ',
                tone: item.unread ? 'info' : 'neutral',
              }}
              key={`ntf-${item.id}`}
              subtitle={item.message}
              testID={`alert-ntf-${item.id}`}
              title={item.subject}
            />
          ))}
        </View>
      )}
      <NativeText variant="meta">
        Alerts poll read-only AIS Watchlist &amp; Notification services without interrupting active
        transactions.
      </NativeText>
    </TaskSheet>
  )
}

const styles = StyleSheet.create({
  list: {
    gap: m.space2,
  },
})
