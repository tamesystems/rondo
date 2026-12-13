import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  diffStackSpecs,
  lintStackSpec,
  parseStackSpec,
  type DiffRiskLevel,
  type LintFinding,
  type StackDiffSummary,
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

export type ImportedStackAnalysis =
  | { readonly ok: false; readonly error: string }
  | {
      readonly ok: true
      readonly spec: StackSpec
      readonly existing: StackSpec | undefined
      readonly diff: StackDiffSummary | undefined
      readonly findings: readonly LintFinding[]
    }

/** Validates an imported `.stack.json` payload and diffs it against any matching catalog Stack ID. */
export function analyzeImportedStackFile(
  rawText: string,
  catalog: readonly StackSpec[],
): ImportedStackAnalysis {
  const trimmed = rawText.trim()
  if (trimmed === '') {
    return { ok: false, error: 'Choose or drop a .stack.json file to preview before importing.' }
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(trimmed)
  } catch (caught: unknown) {
    return {
      ok: false,
      error: `Invalid JSON: ${caught instanceof Error ? caught.message : String(caught)}`,
    }
  }
  const parsed = parseStackSpec(parsedJson)
  if (!parsed.ok) {
    return { ok: false, error: parsed.errors.join(' ') }
  }
  const existing = catalog.find((item) => item.meta.id === parsed.spec.meta.id)
  const diff = existing !== undefined ? diffStackSpecs(existing, parsed.spec) : undefined
  const findings = lintStackSpec(parsed.spec)
  return { ok: true, spec: parsed.spec, existing, diff, findings }
}

function riskTone(risk: DiffRiskLevel): Tone {
  if (risk === 'high') {
    return 'danger'
  }
  return risk === 'medium' ? 'warning' : 'success'
}

function riskLabel(risk: DiffRiskLevel): string {
  if (risk === 'high') {
    return 'High risk'
  }
  return risk === 'medium' ? 'Medium risk' : 'Low risk'
}

function renderDiffPreview(diff: StackDiffSummary): RemixNode {
  if (!diff.hasChanges) {
    return (
      <Banner
        tone="info"
        headline="Identical to existing Stack"
        guidance="No structural, orchestration, or script differences were detected."
      />
    )
  }
  return (
    <div mix={diffCard}>
      <div mix={diffHeader}>
        <strong mix={diffHeading}>{`Changes vs existing draft (${diff.entries.length})`}</strong>
        <StatusBadge
          tone={riskTone(diff.highestRisk)}
          icon={diff.highestRisk === 'low' ? 'check' : 'alert'}
          label={riskLabel(diff.highestRisk)}
        />
      </div>
      <ul mix={diffList}>
        {diff.entries.slice(0, 10).map((entry, idx) => (
          <li key={`${entry.category}-${entry.label}-${idx}`} mix={diffRow}>
            <StatusBadge
              tone={riskTone(entry.risk)}
              icon={entry.risk === 'low' ? 'info' : 'alert'}
              label={entry.kind}
            />
            <span mix={diffEntryText}>
              <strong>{entry.label}</strong>
              {entry.detail ? ` — ${entry.detail}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function renderAnalysisSection(analysis: ImportedStackAnalysis | undefined): RemixNode {
  if (analysis === undefined) {
    return null
  }
  if (!analysis.ok) {
    return <Banner tone="danger" headline="Could not import Stack file" guidance={analysis.error} />
  }
  const { spec, existing, diff, findings } = analysis
  const errorCount = findings.filter((f) => f.severity === 'error').length
  const orchCount = Object.keys(spec.orchestrations).length
  const summaryText = `${spec.cards.length} ${spec.cards.length === 1 ? 'card' : 'cards'} · ${orchCount} ${orchCount === 1 ? 'orchestration' : 'orchestrations'} · ${errorCount} preflight ${errorCount === 1 ? 'error' : 'errors'}`
  return (
    <div mix={previewStack}>
      <div mix={summaryBox}>
        <div mix={summaryLeft}>
          <strong mix={summaryTitle}>{spec.meta.title}</strong>
          <span mix={[muted, summaryMeta]}>
            <code mix={monoId}>{spec.meta.id}</code>
            {` · ${summaryText}`}
          </span>
        </div>
        <StatusBadge
          tone={errorCount > 0 ? 'danger' : 'success'}
          icon={errorCount > 0 ? 'x' : 'check'}
          label={errorCount > 0 ? `${errorCount} errors` : 'Valid Stack'}
        />
      </div>
      {existing !== undefined && diff !== undefined ? (
        renderDiffPreview(diff)
      ) : (
        <Banner
          tone="success"
          headline="Ready to import as a new Stack"
          guidance="No existing Stack shares this ID. It will be added to your drafts and opened in Design mode."
        />
      )}
    </div>
  )
}

export interface ImportStackModalProps {
  readonly catalog: readonly StackSpec[]
  readonly onReplace: (spec: StackSpec) => void
  readonly onImportCopy: (spec: StackSpec) => void
  readonly onClose: () => void
}

/** File-based `.stack.json` importer with drag-and-drop and live `diffStackSpecs` risk preview. */
export function ImportStackModal(handle: Handle<ImportStackModalProps>) {
  let rawText = ''
  let fileName = ''
  let dragOver = false

  function loadFile(file: File | undefined) {
    if (!file) {
      return
    }
    fileName = file.name
    void file.text().then((text) => {
      rawText = text
      requestRender(handle)
    })
  }

  return () => {
    const { catalog, onReplace, onImportCopy, onClose } = handle.props
    const analysis = rawText.trim() !== '' ? analyzeImportedStackFile(rawText, catalog) : undefined
    const canImport = analysis?.ok === true
    const hasMatch = analysis?.ok === true && analysis.existing !== undefined

    return (
      <ModalDialog
        title="Import .stack.json"
        onCancel={onClose}
        footer={
          <>
            <Button variant="secondary" onPress={onClose}>
              Cancel
            </Button>
            {canImport && hasMatch ? (
              <>
                <Button variant="secondary" onPress={() => onImportCopy(analysis.spec)}>
                  Import as new copy
                </Button>
                <Button variant="primary" onPress={() => onReplace(analysis.spec)}>
                  Replace existing Stack
                </Button>
              </>
            ) : (
              <Button
                variant="primary"
                disabled={!canImport}
                onPress={() => {
                  if (analysis?.ok) {
                    onReplace(analysis.spec)
                  }
                }}
              >
                Import Stack
              </Button>
            )}
          </>
        }
      >
        <div mix={modalBody}>
          <div
            mix={[
              dropZone,
              dragOver ? dropZoneActive : undefined,
              on('dragover', (event) => {
                event.preventDefault()
                if (!dragOver) {
                  dragOver = true
                  requestRender(handle)
                }
              }),
              on('dragleave', () => {
                if (dragOver) {
                  dragOver = false
                  requestRender(handle)
                }
              }),
              on('drop', (event) => {
                event.preventDefault()
                dragOver = false
                loadFile(event.dataTransfer?.files?.[0])
              }),
            ]}
          >
            <Icon name="upload" size={20} color={color.brand} />
            <strong mix={dropTitle}>
              {fileName !== '' ? fileName : 'Drop a .stack.json file here'}
            </strong>
            <span mix={[muted, dropHint]}>
              Review validation checks and high-risk orchestration diffs before replacing an
              existing Stack.
            </span>
            <label mix={filePickerBtn}>
              Choose .stack.json file
              <input
                type="file"
                accept=".json,application/json"
                mix={[
                  hiddenInput,
                  on('change', (event) => {
                    loadFile(event.currentTarget.files?.[0])
                    event.currentTarget.value = ''
                  }),
                ]}
              />
            </label>
          </div>
          {renderAnalysisSection(analysis)}
        </div>
      </ModalDialog>
    )
  }
}

const modalBody = css({ display: 'grid', gap: '12px', minWidth: 0 })
const dropZone = css({
  display: 'grid',
  justifyItems: 'center',
  gap: '6px',
  padding: '18px 14px',
  borderRadius: '8px',
  border: `1.5px dashed ${color.borderStrong}`,
  background: color.surfaceSubtle,
  textAlign: 'center',
  transition: 'border-color 120ms ease, background-color 120ms ease',
})
const dropZoneActive = css({
  borderColor: color.brand,
  background: color.brandTint,
})
const dropTitle = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
const dropHint = css({ fontSize: typeScale.xs, maxWidth: '420px' })
const filePickerBtn = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  marginTop: '4px',
  padding: '5px 12px',
  borderRadius: '6px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.text,
  fontSize: typeScale.xs,
  fontWeight: 600,
  cursor: 'pointer',
  '&:hover': { borderColor: color.brand, color: color.brandHover },
})
const hiddenInput = css({ display: 'none' })
const previewStack = css({ display: 'grid', gap: '10px', minWidth: 0 })
const summaryBox = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '10px 12px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
const summaryLeft = css({ display: 'grid', gap: '2px', minWidth: 0 })
const summaryTitle = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
const summaryMeta = css({ fontSize: typeScale.xs })
const monoId = css({ fontFamily: font.mono, fontSize: typeScale.xs })
const diffCard = css({
  display: 'grid',
  gap: '8px',
  padding: '10px 12px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const diffHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const diffHeading = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
const diffList = css({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'grid',
  gap: '6px',
  maxHeight: '200px',
  overflowY: 'auto',
})
const diffRow = css({
  display: 'flex',
  alignItems: 'flex-start',
  gap: '8px',
  fontSize: typeScale.xs,
  lineHeight: 1.4,
})
const diffEntryText = css({ color: color.text, minWidth: 0 })
