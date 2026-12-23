import { css, type Handle } from 'remix/component'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import {
  runJdeSetupHealthCheck,
  type JdeHealthCheckItem,
  type JdeHealthReport,
} from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  color,
  Icon,
  ModalDialog,
  muted,
  requestRender,
  StatusBadge,
  type IconName,
  type Tone,
  typeScale,
} from '@tamesystems/rondo-ui'

export interface JdeSetupHealthModalProps {
  readonly enterpriseOne: EnterpriseOne
  readonly onClose: () => void
  /** Opens the JDE connection dialog; without it the disconnected state offers no button. */
  readonly onConnect?: (() => void) | undefined
}

function checkBadge(status: JdeHealthCheckItem['status']): {
  readonly tone: Tone
  readonly icon: IconName
  readonly label: string
} {
  if (status === 'pass') {
    return { tone: 'success', icon: 'check', label: 'Ready' }
  }
  if (status === 'warn') {
    return { tone: 'warning', icon: 'alert', label: 'Attention' }
  }
  if (status === 'unavailable') {
    return { tone: 'neutral', icon: 'info', label: 'Not available on this connection' }
  }
  return { tone: 'danger', icon: 'x', label: 'Failed' }
}

function overallBanner(report: JdeHealthReport): {
  readonly tone: Tone
  readonly headline: string
  readonly guidance: string
} {
  if (report.overall === 'ready') {
    return {
      tone: 'success',
      headline: 'EnterpriseOne AIS & Mode A Catalog Ready',
      guidance:
        'All AIS capabilities, discovery, DataBrowse, F00165 Media Objects, and Mode A catalog objects passed.',
    }
  }
  if (report.overall === 'disconnected') {
    return {
      tone: 'neutral',
      headline: `Not connected to AIS: ${report.checks.length} checks skipped`,
      guidance: 'These checks read from an AIS server. Connect to JDE, then re-run the checks.',
    }
  }
  if (report.overall === 'partial') {
    return {
      tone: 'warning',
      headline: 'Core AIS Connected — Optional Setup Items Remaining',
      guidance:
        'You can author and export standalone E1 & Android apps immediately. Install any missing Mode A catalog UDOs from docs/jde-setup-kit/ to enable live publishing.',
    }
  }
  return {
    tone: 'danger',
    headline: 'AIS Connection or Security Check Failed',
    guidance:
      'Review failed checks below with your JD Edwards CNC administrator (AIS CORS, TLS certificate, or UDO security).',
  }
}

/** Read-only JDE Connection & Setup Health Check dialog inside Studio. */
export function JdeSetupHealthModal(handle: Handle<JdeSetupHealthModalProps>) {
  let loading = true
  let report: JdeHealthReport | undefined
  let error: string | undefined

  const rerender = () => requestRender(handle)

  const runProbe = async () => {
    loading = true
    error = undefined
    rerender()
    try {
      report = await runJdeSetupHealthCheck(handle.props.enterpriseOne)
    } catch (caught: unknown) {
      error = caught instanceof Error ? caught.message : 'Health check failed unexpectedly.'
    } finally {
      loading = false
      rerender()
    }
  }

  handle.queueTask(() => {
    void runProbe()
  })

  return () => {
    const props = handle.props
    const summary = report ? overallBanner(report) : undefined
    return (
      <ModalDialog
        title="JDE connection check"
        onCancel={props.onClose}
        footer={
          <div mix={footerRow}>
            <Button
              size="sm"
              variant="secondary"
              disabled={loading}
              onPress={() => {
                void runProbe()
              }}
            >
              <Icon name="rotate" size={14} />
              {loading ? 'Checking…' : 'Re-run checks'}
            </Button>
            <Button size="sm" variant="primary" onPress={props.onClose}>
              Done
            </Button>
          </div>
        }
      >
        <div mix={bodyGrid}>
          <p mix={[muted, introText]}>
            Runs read-only probes against your active EnterpriseOne AIS session (never modifies JDE
            data) to verify discovery, DataBrowse, Media Objects, and Mode A Player catalog UDOs.
          </p>
          {error ? <Banner tone="danger" headline="Health check error" guidance={error} /> : null}
          {summary ? (
            <Banner
              tone={summary.tone}
              headline={summary.headline}
              guidance={summary.guidance}
              action={
                report?.overall === 'disconnected' && props.onConnect ? (
                  <Button size="sm" variant="primary" onPress={props.onConnect}>
                    Connect to JDE
                  </Button>
                ) : undefined
              }
            />
          ) : null}
          {loading && report === undefined ? (
            <p mix={[muted, introText]}>Running read-only AIS diagnostics…</p>
          ) : null}
          {report ? (
            <div mix={checkList}>
              {report.checks.map((item) => {
                const badge = checkBadge(item.status)
                return (
                  <div key={item.id} mix={checkRow}>
                    <div mix={checkHead}>
                      <strong mix={checkTitle}>{item.label}</strong>
                      <StatusBadge tone={badge.tone} icon={badge.icon} label={badge.label} />
                    </div>
                    <p mix={[muted, checkDetail]}>{item.detail}</p>
                    {item.fix ? <p mix={checkDetail}>{`Fix: ${item.fix}`}</p> : null}
                  </div>
                )
              })}
            </div>
          ) : null}
        </div>
      </ModalDialog>
    )
  }
}

const bodyGrid = css({ display: 'grid', gap: '12px' })
const introText = css({ margin: 0, fontSize: typeScale.sm, lineHeight: 1.5 })
const footerRow = css({ display: 'flex', justifyContent: 'flex-end', gap: '8px' })
const checkList = css({ display: 'grid', gap: '8px' })
const checkRow = css({
  display: 'grid',
  gap: '4px',
  padding: '10px 12px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const checkHead = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const checkTitle = css({ fontSize: typeScale.sm, color: color.text })
const checkDetail = css({ margin: 0, fontSize: typeScale.xs, lineHeight: 1.45 })
