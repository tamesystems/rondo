import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  Button,
  color,
  font,
  Icon,
  requestRender,
  SegmentedControl,
  StatusBadge,
  typeScale,
} from '@tamesystems/rondo-ui'

import {
  analyzeJdeGroovyScript,
  JDE_GROOVY_SNIPPETS,
  tokenizeGroovyLine,
  type GroovyAnalysisReport,
  type GroovyTokenKind,
} from './groovy-lex.ts'

export interface GroovyCodeEditorProps {
  readonly id: string
  readonly mode: 'custom_request' | 'rule'
  readonly label?: string | undefined
  readonly value: string
  readonly onChange: (next: string) => void
}

function diagBadgeSpec(severity: GroovyAnalysisReport['diagnostics'][number]['severity']): {
  readonly tone: 'danger' | 'warning' | 'info'
  readonly icon: 'xCircle' | 'alert' | 'info'
} {
  if (severity === 'error') {
    return { tone: 'danger', icon: 'xCircle' }
  }
  if (severity === 'warning') {
    return { tone: 'warning', icon: 'alert' }
  }
  return { tone: 'info', icon: 'info' }
}

function summaryBadgeSpec(
  errCount: number,
  warnCount: number,
  lineCount: number,
): {
  readonly tone: 'danger' | 'warning' | 'success'
  readonly icon: 'xCircle' | 'alert' | 'checkCircle'
  readonly label: string
} {
  if (errCount > 0) {
    return { tone: 'danger', icon: 'xCircle', label: `${errCount} Syntax/Safety Error(s)` }
  }
  if (warnCount > 0) {
    return { tone: 'warning', icon: 'alert', label: `${warnCount} Warning(s)` }
  }
  return { tone: 'success', icon: 'checkCircle', label: `Groovy Valid · ${lineCount} lines` }
}

function tokenStyle(kind: GroovyTokenKind) {
  switch (kind) {
    case 'comment':
      return tokComment
    case 'string':
      return tokString
    case 'keyword':
      return tokKeyword
    case 'jdeGlobal':
      return tokJdeGlobal
    case 'number':
      return tokNumber
    case 'plain':
      return tokPlain
  }
}

function renderGroovyContractBar(report: GroovyAnalysisReport): RemixNode {
  if (report.detectedInputs.length === 0 && report.detectedOutputs.length === 0) {
    return null
  }
  return (
    <div mix={contractBar}>
      {report.detectedInputs.length > 0 ? (
        <div mix={chipGroup}>
          <span mix={metaLabel}>inputMap reads:</span>
          {report.detectedInputs.map((inp) => (
            <code key={inp} mix={monoPill}>
              {inp}
            </code>
          ))}
        </div>
      ) : null}
      {report.detectedOutputs.length > 0 ? (
        <div mix={chipGroup}>
          <span mix={metaLabel}>returnMap keys:</span>
          {report.detectedOutputs.map((out) => (
            <code key={out} mix={monoPillAccent}>
              {out}
            </code>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function renderGroovyDiagnostics(report: GroovyAnalysisReport): RemixNode {
  if (report.diagnostics.length === 0) {
    return null
  }
  return (
    <div mix={diagList}>
      {report.diagnostics.map((d, idx) => {
        const badge = diagBadgeSpec(d.severity)
        return (
          <div
            key={`${d.code}-${idx}`}
            mix={[diagRow, ...(d.severity === 'error' ? [diagRowError] : [])]}
          >
            <StatusBadge
              tone={badge.tone}
              icon={badge.icon}
              label={d.line ? `L${d.line} · ${d.code}` : d.code}
            />
            <span mix={diagText}>{d.message}</span>
          </div>
        )
      })}
    </div>
  )
}

function renderHighlightedPreview(lines: readonly string[]): RemixNode {
  return (
    <div mix={previewBox} aria-label="Syntax highlighted Groovy preview">
      {lines.map((line, idx) => (
        <div key={idx} mix={codeLineRow}>
          <span mix={gutterCell}>{idx + 1}</span>
          <span mix={codeContentCell}>
            {tokenizeGroovyLine(line).map((tok, tIdx) => (
              <span key={tIdx} mix={tokenStyle(tok.kind)}>
                {tok.text}
              </span>
            ))}
          </span>
        </div>
      ))}
    </div>
  )
}

function renderLineNumberedTextarea(
  id: string,
  label: string,
  value: string,
  lines: readonly string[],
  onChange: (next: string) => void,
): RemixNode {
  const rows = Math.max(10, lines.length + 1)
  return (
    <div mix={editorFrame}>
      <div mix={gutterCol} aria-hidden="true">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} mix={gutterLine}>
            {i + 1}
          </div>
        ))}
      </div>
      <textarea
        id={id}
        aria-label={label}
        spellcheck={false}
        rows={rows}
        value={value}
        mix={[
          codeTextarea,
          on('input', (ev) => onChange(ev.currentTarget.value)),
          on('keydown', (ev) => {
            if (ev.key !== 'Tab') {
              return
            }
            ev.preventDefault()
            const el = ev.currentTarget
            const start = el.selectionStart
            const end = el.selectionEnd
            const next = `${el.value.slice(0, start)}  ${el.value.slice(end)}`
            onChange(next)
          }),
        ]}
      />
    </div>
  )
}

/** Line-numbered, CSP-safe JDE Orchestrator Groovy script editor with live contract & safety checks. */
export function GroovyCodeEditor(handle: Handle<GroovyCodeEditorProps>) {
  let viewMode: 'edit' | 'highlight' = 'highlight'
  const onRender = () => requestRender(handle)

  return () => {
    const { id, mode, label, value, onChange } = handle.props
    const report = analyzeJdeGroovyScript(value, mode)
    const lines = value === '' ? [''] : value.split('\n')
    const snippets = JDE_GROOVY_SNIPPETS.filter((s) => s.mode === 'both' || s.mode === mode)
    const errCount = report.diagnostics.filter((d) => d.severity === 'error').length
    const warnCount = report.diagnostics.filter((d) => d.severity === 'warning').length
    const summary = summaryBadgeSpec(errCount, warnCount, report.lineCount)

    return (
      <div mix={rootCol}>
        <div mix={topBar}>
          <div mix={chipGroup}>
            <StatusBadge tone={summary.tone} icon={summary.icon} label={summary.label} />
            <span mix={metaLabel}>
              {mode === 'rule' ? 'JDE Groovy Rule (Boolean)' : 'JDE AIS Groovy (JVM)'}
            </span>
          </div>
          <SegmentedControl<'highlight' | 'edit'>
            ariaLabel="Groovy editor mode"
            role="tablist"
            size="sm"
            value={viewMode}
            options={[
              { value: 'highlight', label: 'Syntax View' },
              { value: 'edit', label: 'Edit Code' },
            ]}
            onChange={(next) => {
              viewMode = next
              onRender()
            }}
          />
        </div>

        <div mix={snippetBar}>
          <span mix={metaLabel}>Insert JDE snippet:</span>
          {snippets.map((snip) => (
            <Button
              key={snip.id}
              size="sm"
              variant="ghost"
              onPress={() => {
                const next =
                  value.trim() === '' || snip.id === 'main-entrypoint' || snip.id === 'groovy-rule'
                    ? snip.code
                    : `${value.trimEnd()}\n\n${snip.code}`
                onChange(next)
                viewMode = 'edit'
                onRender()
              }}
            >
              <Icon name="plus" size={12} />
              {snip.label}
            </Button>
          ))}
        </div>

        {renderGroovyContractBar(report)}

        {viewMode === 'highlight'
          ? renderHighlightedPreview(lines)
          : renderLineNumberedTextarea(id, label ?? 'Groovy Script Body', value, lines, onChange)}

        {renderGroovyDiagnostics(report)}
      </div>
    )
  }
}

const rootCol = css({ display: 'grid', gap: '8px', minWidth: 0 })
const topBar = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const chipGroup = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' })
const metaLabel = css({ fontSize: typeScale.xs, fontWeight: 600, color: color.textSecondary })
const snippetBar = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '4px',
  padding: '4px 8px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
const contractBar = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '6px 10px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
const monoPill = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  padding: '1px 6px',
  borderRadius: '4px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  color: color.text,
})
const monoPillAccent = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  padding: '1px 6px',
  borderRadius: '4px',
  background: color.brandTint,
  border: `1px solid ${color.brand}`,
  color: color.brand,
  fontWeight: 600,
})
const editorFrame = css({
  display: 'grid',
  gridTemplateColumns: '40px minmax(0, 1fr)',
  borderRadius: '7px',
  border: `1px solid ${color.borderStrong}`,
  background: color.page,
  overflow: 'hidden',
})
const gutterCol = css({
  padding: '10px 6px',
  background: color.surfaceSubtle,
  borderRight: `1px solid ${color.border}`,
  textAlign: 'right',
  userSelect: 'none',
})
const gutterLine = css({
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  lineHeight: '20px',
  color: color.textSecondary,
  fontVariantNumeric: 'tabular-nums',
})
const codeTextarea = css({
  width: '100%',
  boxSizing: 'border-box',
  border: 'none',
  outline: 'none',
  resize: 'vertical',
  padding: '10px 12px',
  background: color.page,
  color: color.text,
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  lineHeight: '20px',
  whiteSpace: 'pre',
  overflowX: 'auto',
})
const previewBox = css({
  display: 'grid',
  borderRadius: '7px',
  border: `1px solid ${color.borderStrong}`,
  background: color.page,
  padding: '8px 0',
  overflowX: 'auto',
})
const codeLineRow = css({
  display: 'grid',
  gridTemplateColumns: '40px minmax(0, 1fr)',
  lineHeight: '20px',
  '&:hover': { background: color.surfaceSubtle },
})
const gutterCell = css({
  padding: '0 8px 0 4px',
  textAlign: 'right',
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  color: color.textSecondary,
  borderRight: `1px solid ${color.border}`,
  userSelect: 'none',
  fontVariantNumeric: 'tabular-nums',
})
const codeContentCell = css({
  padding: '0 12px',
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  whiteSpace: 'pre',
})
const tokComment = css({ color: color.textSecondary, fontStyle: 'italic' })
const tokString = css({ color: color.success })
const tokKeyword = css({ color: color.brand, fontWeight: 600 })
const tokJdeGlobal = css({ color: color.warning, fontWeight: 700 })
const tokNumber = css({ color: color.brand })
const tokPlain = css({ color: color.text })
const diagList = css({ display: 'grid', gap: '5px' })
const diagRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
  padding: '6px 9px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const diagRowError = css({
  borderColor: color.danger,
  background: color.dangerRow,
})
const diagText = css({ fontSize: typeScale.xs, color: color.text })
