import { css, type Handle } from 'remix/component'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import {
  checkStackBindingDrift,
  toDetectedTableColumns,
  type BindingDriftReport,
  type StackPatch,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  color,
  font,
  Icon,
  ModalDialog,
  muted,
  requestRender,
  StatusBadge,
  type Tone,
  typeScale,
} from '@tamesystems/rondo-ui'

export interface DriftCheckModalProps {
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  readonly onApplyPatch: (patch: StackPatch) => void
  readonly onClose: () => void
}

function reportBadge(report: BindingDriftReport): {
  readonly tone: Tone
  readonly icon: 'check' | 'alert' | 'x'
  readonly label: string
} {
  if (report.status === 'error') {
    return { tone: 'danger', icon: 'x', label: 'Error' }
  }
  if (report.status === 'drift') {
    return {
      tone: 'warning',
      icon: 'alert',
      label: `Drift (${report.missingColumns.length} missing)`,
    }
  }
  return {
    tone: 'success',
    icon: 'check',
    label: `OK · ${report.rowCount} ${report.rowCount === 1 ? 'row' : 'rows'}`,
  }
}

function renderReportCard(report: BindingDriftReport, onApplyPatch: (patch: StackPatch) => void) {
  const badge = reportBadge(report)
  const firstTable = report.affectedTables[0]
  return (
    <div key={report.bindingKey} mix={reportCard}>
      <div mix={reportTop}>
        <div mix={reportTitleGroup}>
          <strong mix={reportTitle}>{report.label}</strong>
          <code mix={reportCode}>
            {report.isDataService
              ? `AIS Data Service · ${report.orchestrationName}`
              : report.orchestrationName}
          </code>
        </div>
        <div mix={reportMetaGroup}>
          <span mix={latencyText}>{`${report.latencyMs} ms`}</span>
          <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} />
        </div>
      </div>
      {report.errorMessage ? <p mix={errorCopy}>{report.errorMessage}</p> : null}
      {report.missingColumns.length > 0 ? (
        <p mix={driftWarn}>{`Missing from live reply: ${report.missingColumns.join(', ')}`}</p>
      ) : null}
      {report.newColumns.length > 0 && firstTable !== undefined ? (
        <div mix={newColRow}>
          <span mix={[muted, tinyText]}>
            {`${report.newColumns.length} unmapped column(s) available: ${report.newColumns
              .slice(0, 4)
              .map((c) => c.label)
              .join(', ')}`}
          </span>
          <Button
            size="sm"
            variant="secondary"
            onPress={() =>
              onApplyPatch({
                op: 'addTableColumns',
                cardId: firstTable.cardId,
                tableId: firstTable.tableId,
                columns: toDetectedTableColumns(report.newColumns.slice(0, 4)),
              })
            }
          >
            {`Add to ${firstTable.tableTitle}`}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/** Studio modal that live-verifies every read-only JDE orchestration and AIS Data Service binding for schema drift. */
export function DriftCheckModal(handle: Handle<DriftCheckModalProps>) {
  let checking = false
  let ran = false
  let reports: readonly BindingDriftReport[] = []

  const runCheck = () => {
    if (checking) {
      return
    }
    checking = true
    requestRender(handle)
    void checkStackBindingDrift(handle.props.spec, handle.props.enterpriseOne).then((next) => {
      checking = false
      ran = true
      reports = next
      requestRender(handle)
    })
  }

  handle.queueTask(() => runCheck())

  return () => {
    const { spec, enterpriseOne, onApplyPatch, onClose } = handle.props
    const bindings = Object.entries(spec.orchestrations)
    const skipped = bindings.filter(([, binding]) => binding.mode === 'mutation')
    const environment = enterpriseOne.user.environment ?? 'JD Edwards'
    const driftCount = reports.filter((r) => r.status === 'drift').length
    const errorCount = reports.filter((r) => r.status === 'error').length

    return (
      <ModalDialog
        title={`Check read-only calls against ${environment}`}
        onCancel={onClose}
        footer={
          <>
            {skipped.length < bindings.length ? (
              <Button size="sm" variant="secondary" disabled={checking} onPress={runCheck}>
                <Icon name="rotate" size={14} />
                {checking ? 'Checking…' : 'Re-run live check'}
              </Button>
            ) : null}
            <Button size="sm" variant="primary" onPress={onClose}>
              Done
            </Button>
          </>
        }
      >
        <div mix={bodyGrid}>
          <p mix={[muted, copy]}>
            {`Runs every read-only orchestration and table query against ${environment} as ${enterpriseOne.user.userId} to detect renamed columns or changed replies before promotion.`}
          </p>
          {skipped.map(([key, binding]) => (
            <div key={key} mix={reportTop}>
              <span mix={copy}>{binding.label}</span>
              <StatusBadge tone="neutral" icon="minusCircle" label="Skipped — writes JDE" />
            </div>
          ))}
          {ran && reports.length === 0 ? (
            <Banner
              tone="info"
              headline="No read-only calls to check"
              guidance="Add a read-only orchestration or AIS Data Service table query to check live schema drift."
            />
          ) : null}
          {ran && reports.length > 0 && driftCount === 0 && errorCount === 0 ? (
            <Banner
              tone="success"
              headline={`Every read-only call matched its live JD Edwards reply (${reports.length} checked)`}
              guidance="No missing table columns or orchestration errors were detected."
            />
          ) : null}
          {checking ? (
            <p mix={[muted, copy]}>Running live read-only checks against JD Edwards…</p>
          ) : (
            <div mix={reportList}>
              {reports.map((report) => renderReportCard(report, onApplyPatch))}
            </div>
          )}
        </div>
      </ModalDialog>
    )
  }
}

const bodyGrid = css({ display: 'grid', gap: '10px', minWidth: 0 })
const copy = css({ margin: 0, fontSize: typeScale.sm, lineHeight: 1.45 })
const reportList = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  maxHeight: '320px',
  overflowY: 'auto',
})
const reportCard = css({
  flexShrink: 0,
  display: 'grid',
  gap: '6px',
  padding: '10px 12px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const reportTop = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const reportTitleGroup = css({ display: 'grid', gap: '2px', minWidth: 0 })
const reportTitle = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
const reportCode = css({
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  color: color.textSecondary,
})
const reportMetaGroup = css({ display: 'inline-flex', alignItems: 'center', gap: '8px' })
const latencyText = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  fontVariantNumeric: 'tabular-nums',
})
const errorCopy = css({ margin: 0, fontSize: typeScale.xs, color: color.dangerText })
const driftWarn = css({ margin: 0, fontSize: typeScale.xs, fontWeight: 600, color: color.warning })
const newColRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  paddingTop: '6px',
  borderTop: `1px solid ${color.border}`,
})
const tinyText = css({ fontSize: typeScale.xs, lineHeight: 1.4 })
