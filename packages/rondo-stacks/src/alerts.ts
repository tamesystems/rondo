import {
  listJdeNotifications,
  pollWatchlistAlerts,
  type JdeNotificationItem,
  type OrchestrationClient,
  type WatchlistAlertEvent,
  type WatchlistAlertRule,
  type WatchlistResult,
} from '@tamesystems/rondo-host'

// Background Watchlist & JDE Notification alert monitor for supervisor web, Android, and iOS apps.
// Deduplicates notification IDs and tracks Watchlist count deltas so operators are alerted once
// per threshold escalation rather than spammed on every poll interval.

const MIN_POLL_INTERVAL_MS = 10_000
const DEFAULT_POLL_INTERVAL_MS = 60_000

export interface WatchlistAlertMonitorOptions {
  readonly client: OrchestrationClient
  readonly watchlists: readonly WatchlistAlertRule[]
  readonly includeNotifications?: boolean | undefined
  readonly intervalMs?: number | undefined
  readonly onWatchlistAlert?: ((alert: WatchlistAlertEvent) => void) | undefined
  readonly onNotification?: ((notification: JdeNotificationItem) => void) | undefined
  readonly onError?: ((error: unknown) => void) | undefined
}

export interface WatchlistPollSnapshot {
  readonly watchlists: readonly WatchlistResult[]
  readonly triggeredAlerts: readonly WatchlistAlertEvent[]
  readonly newNotifications: readonly JdeNotificationItem[]
}

export interface WatchlistAlertMonitor {
  readonly pollOnce: () => Promise<WatchlistPollSnapshot>
  readonly start: () => void
  readonly stop: () => void
  readonly isRunning: () => boolean
}

/** Creates a cancellable, deduplicating Watchlist & JDE Notification monitor. */
export function createWatchlistAlertMonitor(
  options: WatchlistAlertMonitorOptions,
): WatchlistAlertMonitor {
  let previousCounts: Readonly<Record<string, number>> = {}
  const seenNotificationIds = new Set<string>()
  let timer: ReturnType<typeof setInterval> | undefined
  let inFlight = false

  const intervalMs = Math.max(MIN_POLL_INTERVAL_MS, options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS)

  const pollOnce = async (): Promise<WatchlistPollSnapshot> => {
    const watch = await pollWatchlistAlerts(options.client, options.watchlists, previousCounts)
    previousCounts = watch.nextCounts
    for (const alert of watch.alerts) {
      options.onWatchlistAlert?.(alert)
    }

    const newNotifications: JdeNotificationItem[] = []
    if (options.includeNotifications === true) {
      const items = await listJdeNotifications(options.client, { unreadOnly: true })
      for (const item of items) {
        if (!seenNotificationIds.has(item.id)) {
          seenNotificationIds.add(item.id)
          newNotifications.push(item)
          options.onNotification?.(item)
        }
      }
    }

    return {
      watchlists: watch.results,
      triggeredAlerts: watch.alerts,
      newNotifications,
    }
  }

  const tick = () => {
    if (inFlight) {
      return
    }
    inFlight = true
    void pollOnce()
      .catch((caught: unknown) => {
        options.onError?.(caught)
      })
      .finally(() => {
        inFlight = false
      })
  }

  return {
    pollOnce,
    start() {
      if (timer !== undefined) {
        return
      }
      tick()
      timer = globalThis.setInterval(tick, intervalMs)
    },
    stop() {
      if (timer !== undefined) {
        globalThis.clearInterval(timer)
        timer = undefined
      }
    },
    isRunning: () => timer !== undefined,
  }
}
