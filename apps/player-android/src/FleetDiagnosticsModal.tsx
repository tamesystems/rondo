/** @jsxImportSource react */
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'

import {
  OrchestrationTimeoutError,
  OutcomeUnknownError,
  pseudonymizeIdentifier,
  redactInlineSecrets,
  type EnterpriseOne,
  type OrchestrationClient,
} from '@tamesystems/rondo-host'
import {
  classifyJdeOutcome,
  type FleetHealthSummary,
  type FleetTelemetryCollector,
} from '@tamesystems/rondo-stacks/core'
import {
  FullWidthActions,
  handheldMetrics as m,
  NativeButton,
  NativeText,
  Notice,
  RecordRow,
  Surface,
  TaskSheet,
} from '@tamesystems/rondo-ui-native'

export interface DeviceDiagnosticsSnapshot {
  readonly generatedAt: string
  readonly deviceId: string
  readonly environment: string
  readonly mdmSource: string
  readonly scannerPreset: string
  readonly printerSummary: string
  readonly isOnline: boolean
  readonly fleetHealth: FleetHealthSummary
}

const ROOT_ORCHESTRATION_CLIENT_SYMBOL = Symbol.for('rondo.rootOrchestrationClient')

function rootClientOf(client: OrchestrationClient): OrchestrationClient {
  const rec = client as unknown as Record<symbol, unknown>
  const root = rec[ROOT_ORCHESTRATION_CLIENT_SYMBOL]
  return typeof root === 'object' && root !== null ? (root as OrchestrationClient) : client
}

/**
 * Wraps an `EnterpriseOne` handle so every orchestration call records strictly anonymized
 * duration, outcome, and timeout telemetry (zero PII or business payload data).
 */
export function instrumentEnterpriseOneTelemetry(
  enterpriseOne: EnterpriseOne,
  collector: FleetTelemetryCollector,
): EnterpriseOne {
  const inner = enterpriseOne.client
  const env = enterpriseOne.user.environment
  const client: OrchestrationClient = {
    ...inner,
    supportsOrchestrationVersion: inner.supportsOrchestrationVersion,
    async invoke(orchestration, payload, dispatchOptions) {
      const started = Date.now()
      try {
        const reply = await inner.invoke(orchestration, payload, dispatchOptions)
        const outcome = classifyJdeOutcome(reply).status
        collector.record({
          orchestration,
          durationMs: Date.now() - started,
          outcome,
          environment: env,
        })
        return reply
      } catch (caught: unknown) {
        const timedOut = caught instanceof OrchestrationTimeoutError
        const outcome = timedOut || caught instanceof OutcomeUnknownError ? 'unknown' : 'failure'
        collector.record({
          orchestration,
          durationMs: Date.now() - started,
          outcome,
          timedOut,
          environment: env,
        })
        throw caught
      }
    },
  }
  Object.defineProperty(client, ROOT_ORCHESTRATION_CLIENT_SYMBOL, {
    value: rootClientOf(inner),
    enumerable: false,
    configurable: false,
    writable: false,
  })
  return { ...enterpriseOne, client }
}

const FLEET_DIAGNOSTICS_PSEUDONYM_SALT = 'rondo-fleet-diagnostics-device-v1'

/** Builds a PII-redacted JSON support bundle from anonymized fleet telemetry & device state. */
export function buildDeviceDiagnosticsBundle(snapshot: DeviceDiagnosticsSnapshot): string {
  const safeSnapshot: DeviceDiagnosticsSnapshot = {
    ...snapshot,
    deviceId: snapshot.deviceId.trim()
      ? pseudonymizeIdentifier(snapshot.deviceId, FLEET_DIAGNOSTICS_PSEUDONYM_SALT, 'dev')
      : '(unknown)',
    environment: redactInlineSecrets(snapshot.environment),
    mdmSource: redactInlineSecrets(snapshot.mdmSource),
    scannerPreset: redactInlineSecrets(snapshot.scannerPreset),
    printerSummary: redactInlineSecrets(snapshot.printerSummary),
  }
  return JSON.stringify(safeSnapshot, null, 2)
}

export interface FleetDiagnosticsModalProps {
  readonly open: boolean
  readonly deviceId: string
  readonly environment: string
  readonly mdmSource: string
  readonly scannerPreset: string
  readonly printerSummary: string
  readonly isOnline: boolean
  readonly collector: FleetTelemetryCollector
  readonly onExportBundle?: ((bundleJson: string) => void | Promise<void>) | undefined
  readonly onClose: () => void
}

/** On-device Fleet Diagnostics & Support Bundle export sheet for IT & warehouse supervisors. */
export function FleetDiagnosticsModal({
  open,
  deviceId,
  environment,
  mdmSource,
  scannerPreset,
  printerSummary,
  isOnline,
  collector,
  onExportBundle,
  onClose,
}: FleetDiagnosticsModalProps) {
  const [exportedNote, setExportedNote] = useState<string | undefined>(undefined)
  const summary = collector.summarize()

  const handleExport = () => {
    const json = buildDeviceDiagnosticsBundle({
      generatedAt: new Date().toISOString(),
      deviceId,
      environment,
      mdmSource,
      scannerPreset,
      printerSummary,
      isOnline,
      fleetHealth: summary,
    })
    void Promise.resolve(onExportBundle?.(json)).then(() => {
      setExportedNote(`Exported PII-redacted support bundle (${json.length} bytes).`)
    })
  }

  return (
    <TaskSheet
      onClose={onClose}
      open={open}
      subtitle="Anonymized AIS latency, timeout diagnostics, and managed device health"
      testID="fleet-diagnostics-sheet"
      title="Fleet Diagnostics"
    >
      {exportedNote ? (
        <Notice
          message={exportedNote}
          testID="diag-exported"
          title="Support bundle ready"
          tone="success"
        />
      ) : null}
      <Surface>
        <NativeText variant="label">{`Device: ${deviceId}`}</NativeText>
        <NativeText variant="meta">
          {`Env: ${environment || 'Default'} · MDM: ${mdmSource} · Network: ${isOnline ? 'Online' : 'Offline'}`}
        </NativeText>
        <NativeText variant="meta">
          {`Scanner: ${scannerPreset} · Printer: ${printerSummary}`}
        </NativeText>
        <NativeText testID="diag-summary-line" variant="body">
          {`Calls: ${summary.totalCalls} · Success: ${Math.round(summary.successRate * 100)}% · p50: ${summary.overallP50Ms}ms · p95: ${summary.overallP95Ms}ms · Timeouts: ${summary.timeoutCount}`}
        </NativeText>
      </Surface>
      {summary.byOrchestration.length > 0 ? (
        <View style={styles.list}>
          {summary.byOrchestration.map((metric) => (
            <RecordRow
              badge={{
                label: `p95 ${metric.p95Ms}ms`,
                tone: metric.timeoutCount > 0 || metric.failureCount > 0 ? 'warning' : 'success',
              }}
              key={metric.orchestration}
              subtitle={`${metric.calls} call(s) · ${metric.successCount} ok · ${metric.failureCount} fail · ${metric.timeoutCount} timeout`}
              testID={`diag-orch-${metric.orchestration}`}
              title={metric.orchestration}
            />
          ))}
        </View>
      ) : null}
      <FullWidthActions>
        <NativeButton
          fullWidth
          label="Export Support Bundle"
          onPress={handleExport}
          testID="diag-export-btn"
          variant="filled"
        />
        <NativeButton
          fullWidth
          label="Close"
          onPress={onClose}
          testID="diag-close-btn"
          variant="tonal"
        />
      </FullWidthActions>
    </TaskSheet>
  )
}

const styles = StyleSheet.create({
  list: {
    gap: m.space2,
  },
})
