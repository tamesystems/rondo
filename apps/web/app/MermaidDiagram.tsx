import type { Mounted } from 'pele/lazy'
import { css, ref, type Handle } from 'remix/component'

import { describeError } from '@tamesystems/rondo-host'
import {
  Button,
  color,
  density,
  dvt,
  font,
  Icon,
  requestRender,
  typeScale,
} from '@tamesystems/rondo-ui'

export interface MermaidDiagramProps {
  readonly code: string
}

function copyText(text: string): void {
  if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
    void navigator.clipboard.writeText(text).catch(() => undefined)
  }
}

export function MermaidDiagram(handle: Handle<MermaidDiagramProps>) {
  let showSource = false
  let copied = false
  let loading = true
  let renderError: string | undefined
  let mounted: Mounted | undefined
  let mountedCode: string | undefined
  let copyTimer: ReturnType<typeof setTimeout> | undefined

  const cleanup = () => {
    mounted?.destroy()
    mounted = undefined
    mountedCode = undefined
  }

  handle.signal.addEventListener(
    'abort',
    () => {
      cleanup()
      if (copyTimer !== undefined) {
        clearTimeout(copyTimer)
      }
    },
    { once: true },
  )

  const mountInto = (host: HTMLDivElement, signal: AbortSignal) => {
    const code = handle.props.code
    if (mounted !== undefined && mountedCode === code) {
      return
    }
    cleanup()
    loading = true
    renderError = undefined
    mountedCode = code
    void import('pele/lazy')
      .then(({ mountAsync }) => {
        if (signal.aborted || handle.signal.aborted) {
          return
        }
        return mountAsync(host, code, {
          zoom: 'auto',
          onRender: () => {
            if (!signal.aborted && !handle.signal.aborted) {
              loading = false
              renderError = undefined
              requestRender(handle)
            }
          },
          onError: (caught: unknown) => {
            if (!signal.aborted && !handle.signal.aborted) {
              loading = false
              renderError = describeError(caught)
              requestRender(handle)
            }
          },
        })
      })
      .then((instance) => {
        if (instance === undefined) {
          return
        }
        if (signal.aborted || handle.signal.aborted) {
          instance.destroy()
          return
        }
        mounted = instance
        if (instance.error !== undefined) {
          loading = false
          renderError = describeError(instance.error)
          requestRender(handle)
        } else if (instance.result !== undefined) {
          loading = false
          renderError = undefined
          requestRender(handle)
        }
      })
      .catch((caught: unknown) => {
        if (!signal.aborted && !handle.signal.aborted) {
          loading = false
          renderError = describeError(caught)
          requestRender(handle)
        }
      })
    signal.addEventListener('abort', cleanup, { once: true })
  }

  const onCopy = () => {
    copyText(handle.props.code)
    copied = true
    requestRender(handle)
    if (copyTimer !== undefined) {
      clearTimeout(copyTimer)
    }
    copyTimer = setTimeout(() => {
      copied = false
      requestRender(handle)
    }, 1_800)
  }

  return () => {
    const { code } = handle.props
    return (
      <figure mix={diagramCard} aria-busy={loading && !showSource ? 'true' : undefined}>
        <div mix={diagramHeader}>
          <span mix={diagramLabel}>
            <Icon name="flow" size={13} color={color.brand} />
            Mermaid Diagram
          </span>
          <div mix={headerActions}>
            <Button
              size="sm"
              variant="ghost"
              onPress={() => {
                showSource = !showSource
                requestRender(handle)
              }}
            >
              <Icon name={showSource ? 'layout' : 'code'} size={13} />
              {showSource ? 'Diagram' : 'Source'}
            </Button>
            <Button size="sm" variant="ghost" onPress={onCopy}>
              <Icon name={copied ? 'check' : 'copy'} size={13} />
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>
        {showSource || renderError !== undefined ? (
          <div mix={sourceWrap}>
            {renderError !== undefined ? (
              <p mix={errorNote}>Could not render diagram: {renderError}</p>
            ) : null}
            <pre mix={sourcePre}>
              <code mix={sourceCode}>{code}</code>
            </pre>
          </div>
        ) : (
          <div mix={canvasWrap}>
            {loading ? <p mix={loadingNote}>Rendering diagram…</p> : null}
            <div class="pele" mix={[peleScope, ref(mountInto)]} data-mermaid-diagram="true" />
          </div>
        )}
      </figure>
    )
  }
}

const diagramCard = css({
  margin: 0,
  borderRadius: density.radiusCard,
  border: `1px solid ${color.border}`,
  background: color.surface,
  overflow: 'hidden',
  minWidth: 0,
})

const diagramHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '4px 10px 4px 14px',
  borderBottom: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})

const diagramLabel = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  color: color.textSecondary,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
})

const headerActions = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
})

const canvasWrap = css({
  padding: '16px',
  overflowX: 'auto',
  background: color.surface,
  minHeight: '64px',
})

const loadingNote = css({
  margin: '0 0 8px',
  fontSize: typeScale.xs,
  color: color.textSecondary,
})

const peleScope = css({
  '--pele-bg': color.surface,
  '--pele-fg': color.text,
  '--pele-muted': color.textSecondary,
  '--pele-line': color.borderStrong,
  '--pele-surface': color.surfaceSubtle,
  '--pele-surface-alt': color.brandTint,
  '--pele-border': color.border,
  '--pele-accent': color.brand,
  '--pele-font': font.family,
  '--pele-radius': density.radiusControl,
  '--pele-series-1': dvt[0],
  '--pele-series-2': dvt[1],
  '--pele-series-3': dvt[2],
  '--pele-series-4': dvt[3],
  '--pele-series-5': dvt[4],
  '--pele-series-6': dvt[5],
  '--pele-series-7': dvt[6],
  '--pele-series-8': dvt[7],
  width: '100%',
  '& svg': {
    display: 'block',
    maxWidth: '100%',
    height: 'auto',
    margin: '0 auto',
  },
})

const sourceWrap = css({
  background: color.surfaceSubtle,
})

const errorNote = css({
  margin: 0,
  padding: '8px 14px',
  fontSize: typeScale.xs,
  color: color.dangerText,
  background: color.dangerTint,
  borderBottom: `1px solid ${color.border}`,
})

const sourcePre = css({
  margin: 0,
  padding: '14px 16px',
  overflowX: 'auto',
})

const sourceCode = css({
  fontFamily: font.mono,
  fontSize: typeScale.sm,
  lineHeight: 1.55,
  color: color.text,
  whiteSpace: 'pre',
})
