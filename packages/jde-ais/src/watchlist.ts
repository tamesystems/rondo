import {
  SERVICE_VERSION_2,
  type AisCapabilities,
  type DiscoveredInput,
  type DiscoveredInputFormat,
  type DiscoveredOrchestration,
  type DiscoveredOutput,
} from './discover.ts'
import {
  requireAisService,
  type AISBinaryUploadPart,
  type AISServiceOptions,
  type OrchestrationClient,
  type OrchestrationFileOptions,
  type OrchestrationPayload,
} from './orchestration.ts'
import {
  firstDisplayString,
  isPlainRecord,
  readDisplayString,
  readFiniteNumber,
} from './runtime.ts'
import type { BinaryFileLike } from './transport-types.ts'
import type { InputsPayload, NameValue } from '@tamesystems/jde-wire'

/**
 * AIS v2 Watchlist evaluation servlet path (`/watchlist.ais`).
 *
 * @public
 */
export const WATCHLIST_SERVICE: string = '/watchlist.ais'

/**
 * AIS v2 Notification discovery servlet path (`/notification/discover.ais`).
 *
 * @public
 */
export const NOTIFICATIONS_SERVICE: string = '/notification/discover.ais'

/**
 * AIS v2 Widget discovery servlet path (`/widget/discover.ais`).
 *
 * @public
 */
export const WIDGET_DISCOVERY_SERVICE: string = '/widget/discover.ais'

/**
 * AIS v2 Widget execution servlet path (`/widget.ais`).
 *
 * @public
 */
export const WIDGET_EXECUTE_SERVICE: string = '/widget.ais'

/**
 * Evaluated Watchlist count and warning/critical threshold state.
 *
 * @public
 */
export interface WatchlistResult {
  readonly watchlistId: string
  readonly count: number
  readonly status: 'normal' | 'warning' | 'critical'
  readonly warningThreshold?: number | undefined
  readonly criticalThreshold?: number | undefined
  readonly label?: string | undefined
}

/**
 * Published EnterpriseOne Widget descriptor returned by `/widget/discover.ais`.
 *
 * @public
 */
export interface DiscoveredWidget {
  readonly id: string
  readonly name: string
  readonly description?: string | undefined
  readonly type?: string | undefined
}

/**
 * Normalized JD Edwards Notification alert entry.
 *
 * @public
 */
export interface JdeNotificationItem {
  readonly id: string
  readonly subject: string
  readonly message: string
  readonly createdAt: string
  readonly unread: boolean
  readonly shortcutAppId?: string | undefined
  readonly shortcutFormId?: string | undefined
}

/**
 * Options for `listJdeNotifications`.
 *
 * @public
 */
export interface ListJdeNotificationsOptions {
  readonly maxCount?: number | undefined
  readonly unreadOnly?: boolean | undefined
}

/**
 * Alert evaluation rule passed to `pollWatchlistAlerts`.
 *
 * @public
 */
export interface WatchlistAlertRule {
  readonly watchlistId: string
  readonly label?: string | undefined
  /** Trigger when count reaches or exceeds this value even if JDE did not set warning/critical. */
  readonly minCount?: number | undefined
}

/**
 * Triggered Watchlist alert emitted by `pollWatchlistAlerts`.
 *
 * @public
 */
export interface WatchlistAlertEvent {
  readonly kind: 'watchlist'
  readonly watchlistId: string
  readonly label: string
  readonly count: number
  readonly previousCount: number | undefined
  readonly status: WatchlistResult['status']
}

/**
 * Aggregate result returned by `pollWatchlistAlerts`.
 *
 * @public
 */
export interface WatchlistPollResult {
  readonly results: readonly WatchlistResult[]
  readonly alerts: readonly WatchlistAlertEvent[]
  readonly nextCounts: Readonly<Record<string, number>>
}

function classifyWatchlistStatus(
  count: number,
  warningThreshold: number | undefined,
  criticalThreshold: number | undefined,
): WatchlistResult['status'] {
  if (criticalThreshold !== undefined && count >= criticalThreshold) {
    return 'critical'
  }
  if (warningThreshold !== undefined && count >= warningThreshold) {
    return 'warning'
  }
  return 'normal'
}

function readWatchlistRecordCount(record: Record<string, unknown>): number {
  const rowcount = isPlainRecord(record['rowcount']) ? record['rowcount'] : undefined
  const count = readFiniteNumber(
    rowcount?.['records'] ?? record['records'] ?? record['count'] ?? record['watchlistCount'],
  )
  if (count === undefined) {
    throw new Error('JD Edwards did not return a watchlist count.')
  }
  return count
}

/**
 * Evaluates a JD Edwards Watchlist count and warning/critical thresholds via `/watchlist.ais`.
 *
 * @public
 */
export async function fetchWatchlistCount(
  client: OrchestrationClient,
  watchlistId: string,
): Promise<WatchlistResult> {
  const callService = requireAisService(client, 'Watchlist Service (/watchlist.ais)')
  const cleanId = watchlistId.trim()
  const reply = await callService(
    WATCHLIST_SERVICE,
    { watchlistObjectName: cleanId },
    { version: SERVICE_VERSION_2 },
  )
  const record = isPlainRecord(reply) ? reply : {}
  const count = readWatchlistRecordCount(record)
  const warningThreshold = readFiniteNumber(record['warningThreshold'])
  const criticalThreshold = readFiniteNumber(record['criticalThreshold'])
  const label = readDisplayString(record['name'] ?? record['label'])
  return {
    watchlistId: cleanId,
    count,
    status: classifyWatchlistStatus(count, warningThreshold, criticalThreshold),
    ...(warningThreshold === undefined ? {} : { warningThreshold }),
    ...(criticalThreshold === undefined ? {} : { criticalThreshold }),
    ...(label === '' ? {} : { label }),
  }
}

function extractNotificationArray(reply: unknown): readonly unknown[] {
  if (!isPlainRecord(reply)) {
    return []
  }
  const list = reply['notifications'] ?? reply['messages'] ?? reply['items']
  return Array.isArray(list) ? list : []
}

function parseNotificationEntry(item: unknown, idx: number): JdeNotificationItem | undefined {
  if (!isPlainRecord(item)) {
    return undefined
  }
  const subject = firstDisplayString(item, ['subject', 'title', 'name'])
  const message = firstDisplayString(item, ['body', 'message', 'description'])
  if (subject === '' && message === '') {
    return undefined
  }
  const id =
    firstDisplayString(item, ['id', 'omwObjectName', 'messageId', 'notificationId']) ||
    `notif-${idx + 1}`
  const shortcutAppId = firstDisplayString(item, ['appId', 'applicationId'])
  const shortcutFormId = firstDisplayString(item, ['formId'])
  return {
    id,
    subject: subject || message,
    message: message || subject,
    createdAt: firstDisplayString(item, ['createdAt', 'dateCreated', 'timestamp', 'updateTime']),
    unread: item['unread'] !== false && item['read'] !== true,
    ...(shortcutAppId !== '' ? { shortcutAppId } : {}),
    ...(shortcutFormId !== '' ? { shortcutFormId } : {}),
  }
}

/**
 * Fetches active JD Edwards Notification definitions or alerts via `/jderest/v2/notification/discover`.
 *
 * @public
 */
export async function listJdeNotifications(
  client: OrchestrationClient,
  options?: ListJdeNotificationsOptions,
): Promise<JdeNotificationItem[]> {
  const callService = requireAisService(client, 'Notifications (/notification/discover.ais)')
  const reply = await callService(
    NOTIFICATIONS_SERVICE,
    {
      ...(options?.maxCount !== undefined ? { maxCount: options.maxCount } : {}),
      ...(options?.unreadOnly !== undefined ? { unreadOnly: options.unreadOnly } : {}),
    },
    { version: SERVICE_VERSION_2 },
  )
  const parsed: JdeNotificationItem[] = []
  const rawList = extractNotificationArray(reply)
  for (let i = 0; i < rawList.length; i += 1) {
    const item = parseNotificationEntry(rawList[i], i)
    if (item !== undefined && (options?.unreadOnly !== true || item.unread)) {
      parsed.push(item)
    }
  }
  return parsed
}

/**
 * Evaluates a set of EnterpriseOne Watchlist UDOs and returns triggered alerts
 * (warning/critical status or `count >= rule.minCount`) with delta tracking.
 *
 * @public
 */
export async function pollWatchlistAlerts(
  client: OrchestrationClient,
  rules: readonly WatchlistAlertRule[],
  previousCounts: Readonly<Record<string, number>> = {},
): Promise<WatchlistPollResult> {
  const results: WatchlistResult[] = []
  const alerts: WatchlistAlertEvent[] = []
  const nextCounts: Record<string, number> = { ...previousCounts }

  for (const rule of rules) {
    const res = await fetchWatchlistCount(client, rule.watchlistId)
    results.push(res)
    const prev = previousCounts[res.watchlistId]
    nextCounts[res.watchlistId] = res.count
    const thresholdHit = rule.minCount !== undefined && res.count >= rule.minCount
    const escalated = res.status === 'warning' || res.status === 'critical' || thresholdHit
    if (escalated && (prev === undefined || res.count !== prev)) {
      alerts.push({
        kind: 'watchlist',
        watchlistId: res.watchlistId,
        label: rule.label ?? res.label ?? res.watchlistId,
        count: res.count,
        previousCount: prev,
        status: res.status,
      })
    }
  }
  return { results, alerts, nextCounts }
}

function extractNamedArray(reply: unknown, keys: readonly string[]): unknown[] {
  if (Array.isArray(reply)) {
    return reply
  }
  if (!isPlainRecord(reply)) {
    return []
  }
  for (const key of keys) {
    const candidate = reply[key]
    if (Array.isArray(candidate)) {
      return candidate
    }
  }
  return []
}

function parseWidgetEntry(entry: unknown): DiscoveredWidget | undefined {
  if (!isPlainRecord(entry)) {
    return undefined
  }
  const id = firstDisplayString(entry, ['id', 'widgetId', 'omwObjectName', 'name'])
  if (id === '') {
    return undefined
  }
  const name = firstDisplayString(entry, ['name', 'title']) || id
  const description = readDisplayString(entry['description'])
  const type = firstDisplayString(entry, ['type', 'widgetType'])
  return {
    id,
    name,
    ...(description === '' ? {} : { description }),
    ...(type === '' ? {} : { type }),
  }
}

/**
 * Discovers published EnterpriseOne Widgets via `/widget/discover.ais`.
 *
 * @public
 */
export async function discoverWidgets(client: OrchestrationClient): Promise<DiscoveredWidget[]> {
  const callService = requireAisService(client, 'Widget Discovery (/widget/discover.ais)')
  const reply = await callService(WIDGET_DISCOVERY_SERVICE, {}, { version: SERVICE_VERSION_2 })
  const widgets: DiscoveredWidget[] = []
  for (const entry of extractNamedArray(reply, ['widgets'])) {
    const parsed = parseWidgetEntry(entry)
    if (parsed !== undefined) {
      widgets.push(parsed)
    }
  }
  return widgets
}

/**
 * Executes a native EnterpriseOne Widget via `/widget.ais`.
 *
 * @public
 */
export async function executeWidget(
  client: OrchestrationClient,
  widgetId: string,
  inputs: Readonly<Record<string, unknown>> = {},
): Promise<unknown> {
  const callService = requireAisService(client, 'Widget Service (/widget.ais)')
  const cleanId = widgetId.trim()
  const timeZone =
    typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC'
  return callService(
    WIDGET_EXECUTE_SERVICE,
    { ...inputs, jde__TimeZoneForOutput: timeZone },
    { version: SERVICE_VERSION_2, path: [cleanId] },
  )
}

export type {
  AISBinaryUploadPart,
  AisCapabilities,
  AISServiceOptions,
  BinaryFileLike,
  DiscoveredInput,
  DiscoveredInputFormat,
  DiscoveredOrchestration,
  DiscoveredOutput,
  InputsPayload,
  NameValue,
  OrchestrationClient,
  OrchestrationFileOptions,
  OrchestrationPayload,
}
