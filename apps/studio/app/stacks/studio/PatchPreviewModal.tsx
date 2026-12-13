import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  applyStackPatch,
  lintStackSpec,
  parseStackPatches,
  parseStackSpec,
  type LintFinding,
  type StackPatch,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  color,
  font,
  ModalDialog,
  muted,
  requestRender,
  typeScale,
} from '@tamesystems/rondo-ui'

import { humanizeFindingLocation } from './studio-helpers.ts'

export interface PatchPreviewSummary {
  readonly ok: boolean
  readonly error?: string | undefined
  readonly nextSpec?: StackSpec | undefined
  readonly changeLines: readonly string[]
  readonly beforeErrors: number
  readonly afterErrors: number
  readonly afterWarnings: number
  readonly afterFindings: readonly LintFinding[]
}

const OP_LABELS: Readonly<Partial<Record<StackPatch['op'], string>>> = {
  setMeta: 'Update Stack identity & settings',
  addCard: 'Add card',
  updateCard: 'Update card settings',
  removeCard: 'Remove card',
  reorderCard: 'Reorder card',
  addBlock: 'Add block',
  updateBlock: 'Update block settings',
  removeBlock: 'Remove block',
  setOrchestration: 'Configure JD Edwards orchestration',
  removeOrchestration: 'Remove JD Edwards orchestration',
  setScript: 'Update custom script',
  removeScript: 'Remove custom script',
  setInitialValue: 'Set default field value',
  setUrlParams: 'Configure URL deep-link parameters',
}

export function summarizePatchOp(patch: StackPatch, spec: StackSpec): string {
  const base = OP_LABELS[patch.op] ?? `${patch.op} change`
  if (patch.op === 'addCard') {
    return `${base} "${patch.card.title}"`
  }
  if (patch.op === 'addBlock') {
    const cardTitle = spec.cards.find((c) => c.id === patch.cardId)?.title ?? patch.cardId
    return `Add ${patch.block.kind} block to "${cardTitle}"`
  }
  if (patch.op === 'setOrchestration') {
    return `Set orchestration "${patch.binding.label}" (${patch.binding.name})`
  }
  return base
}

export function extractPatchArray(parsed: unknown): readonly StackPatch[] | undefined {
  const result = parseStackPatches(parsed)
  return result.ok ? result.patches : undefined
}

function countBySeverity(findings: readonly LintFinding[], severity: 'error' | 'warning'): number {
  return findings.filter((f) => f.severity === severity).length
}

function failPreview(
  error: string,
  beforeErrors: number,
  changeLines: readonly string[] = [],
): PatchPreviewSummary {
  return {
    ok: false,
    error,
    changeLines,
    beforeErrors,
    afterErrors: beforeErrors,
    afterWarnings: 0,
    afterFindings: [],
  }
}

function isPatchPayloadCandidate(parsed: unknown): boolean {
  if (Array.isArray(parsed)) {
    return true
  }
  return typeof parsed === 'object' && parsed !== null && ('patches' in parsed || 'op' in parsed)
}

function previewParsedPatches(
  currentSpec: StackSpec,
  parsed: unknown,
  beforeErrors: number,
): PatchPreviewSummary {
  const parsedPatches = parseStackPatches(parsed)
  if (!parsedPatches.ok) {
    return failPreview(
      `Patch #${parsedPatches.failedAt + 1} is invalid: ${parsedPatches.errors.join(' ')}`,
      beforeErrors,
    )
  }
  let working = currentSpec
  const lines: string[] = []
  for (let i = 0; i < parsedPatches.patches.length; i += 1) {
    const patch = parsedPatches.patches[i]
    if (patch === undefined) {
      continue
    }
    const res = applyStackPatch(working, patch)
    if (!res.ok) {
      return failPreview(
        `Patch #${i + 1} (${patch.op}) failed: ${res.errors.join(' ')}`,
        beforeErrors,
        lines,
      )
    }
    working = res.spec
    lines.push(summarizePatchOp(patch, working))
  }
  const afterFindings = lintStackSpec(working)
  return {
    ok: true,
    nextSpec: working,
    changeLines: lines.length > 0 ? lines : ['No changes in patch array.'],
    beforeErrors,
    afterErrors: countBySeverity(afterFindings, 'error'),
    afterWarnings: countBySeverity(afterFindings, 'warning'),
    afterFindings,
  }
}

/** Validates pasted AI JSON (either `StackPatch[]` or a full `StackSpec`) and returns a safe preview. */
export function previewAiJsonInput(currentSpec: StackSpec, rawText: string): PatchPreviewSummary {
  const trimmed = rawText.trim()
  const beforeErrors = countBySeverity(lintStackSpec(currentSpec), 'error')
  if (trimmed === '') {
    return failPreview('Paste a JSON array of patches or a full StackSpec JSON.', beforeErrors)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch (caught: unknown) {
    return failPreview(
      `Invalid JSON: ${caught instanceof Error ? caught.message : String(caught)}`,
      beforeErrors,
    )
  }

  if (isPatchPayloadCandidate(parsed)) {
    return previewParsedPatches(currentSpec, parsed, beforeErrors)
  }

  const full = parseStackSpec(parsed)
  if (!full.ok) {
    return failPreview(
      `Expected a StackPatch array or full StackSpec JSON: ${full.errors.join(' ')}`,
      beforeErrors,
    )
  }
  const afterFindings = lintStackSpec(full.spec)
  const cardCount = full.spec.cards.length
  const orchCount = Object.keys(full.spec.orchestrations).length
  const cardLabel = `${cardCount} ${cardCount === 1 ? 'card' : 'cards'}`
  const orchLabel = `${orchCount} ${orchCount === 1 ? 'orchestration' : 'orchestrations'}`
  return {
    ok: true,
    nextSpec: full.spec,
    changeLines: [`Replace Stack with "${full.spec.meta.title}" (${cardLabel}, ${orchLabel})`],
    beforeErrors,
    afterErrors: countBySeverity(afterFindings, 'error'),
    afterWarnings: countBySeverity(afterFindings, 'warning'),
    afterFindings,
  }
}

function renderPreviewFeedback(preview: PatchPreviewSummary | undefined): RemixNode {
  if (preview === undefined) {
    return null
  }
  if (!preview.ok) {
    return (
      <Banner
        tone="danger"
        headline="Could not apply pasted JSON"
        guidance={preview.error ?? 'Check the JSON syntax and try again.'}
      />
    )
  }
  const changeNoun = preview.changeLines.length === 1 ? 'change' : 'changes'
  const errNoun = preview.afterErrors === 1 ? 'preflight error' : 'preflight errors'
  const warnNoun = preview.afterWarnings === 1 ? 'advisory warning' : 'advisory warnings'
  const headline =
    preview.afterErrors > 0
      ? `Preview ready (${preview.afterErrors} ${errNoun} to review)`
      : `Preview ready (${preview.changeLines.length} ${changeNoun}, 0 errors)`
  const guidance =
    preview.afterWarnings > 0
      ? `${preview.afterWarnings} ${warnNoun}. Changes are recorded in Undo history.`
      : 'All preflight checks pass. Changes are recorded in Undo history.'
  const nextSpec = preview.nextSpec
  return (
    <div mix={previewBox}>
      <Banner
        tone={preview.afterErrors > 0 ? 'warning' : 'success'}
        headline={headline}
        guidance={guidance}
      />
      <ul mix={changeList}>
        {preview.changeLines.slice(0, 12).map((line, idx) => (
          <li key={`${idx}-${line}`}>{line}</li>
        ))}
      </ul>
      {nextSpec !== undefined && preview.afterFindings.length > 0 ? (
        <ul mix={findingPreviewList}>
          {preview.afterFindings.slice(0, 3).map((finding, idx) => (
            <li key={`${finding.code}-${idx}`} mix={findingPreviewItem}>
              <span>{finding.message}</span>
              <span mix={muted}>{` (${humanizeFindingLocation(nextSpec, finding.location)})`}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

export interface PatchPreviewModalProps {
  readonly currentSpec: StackSpec
  readonly initialJson?: string | undefined
  readonly onApply: (nextSpec: StackSpec) => void
  readonly onClose: () => void
}

/** Modal to paste AI-generated `StackPatch[]` or `StackSpec` JSON, review diff & preflight, and apply undoably. */
export function PatchPreviewModal(handle: Handle<PatchPreviewModalProps>) {
  let raw = handle.props.initialJson ?? ''

  return () => {
    const { currentSpec, onApply, onClose } = handle.props
    const preview = raw.trim() === '' ? undefined : previewAiJsonInput(currentSpec, raw)
    const canApply = preview?.ok === true && preview.nextSpec !== undefined

    return (
      <ModalDialog
        title="Paste & preview AI changes"
        onCancel={onClose}
        footer={
          <>
            <Button size="sm" variant="secondary" onPress={onClose}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!canApply}
              onPress={() => {
                if (preview?.nextSpec !== undefined) {
                  onApply(preview.nextSpec)
                  onClose()
                }
              }}
            >
              Apply changes
            </Button>
          </>
        }
      >
        <div mix={bodyGrid}>
          <p mix={[muted, hintCopy]}>
            Paste AI-generated changes or a complete Stack JSON. Studio previews every edit and runs
            safety checks before applying.
          </p>
          <textarea
            id="ai-patch-textarea"
            aria-label="AI patch or StackSpec JSON"
            rows={8}
            value={raw}
            placeholder={'[\n  { "op": "setMeta", "printable": true }\n]'}
            mix={[
              codeArea,
              on('input', (event) => {
                raw = event.currentTarget.value
                requestRender(handle)
              }),
            ]}
          />
          {renderPreviewFeedback(preview)}
        </div>
      </ModalDialog>
    )
  }
}

const bodyGrid = css({ display: 'grid', gap: '10px', minWidth: 0 })
const hintCopy = css({ margin: 0, fontSize: typeScale.xs, lineHeight: 1.45 })
const codeArea = css({
  width: '100%',
  boxSizing: 'border-box',
  padding: '10px',
  borderRadius: '6px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surfaceSubtle,
  color: color.text,
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  lineHeight: 1.45,
  resize: 'vertical',
})
const previewBox = css({ display: 'grid', gap: '8px' })
const changeList = css({
  margin: 0,
  paddingLeft: '18px',
  display: 'grid',
  gap: '4px',
  fontSize: typeScale.xs,
  color: color.text,
})
const findingPreviewList = css({
  margin: 0,
  padding: '8px 10px 8px 24px',
  borderRadius: '6px',
  background: color.warningTint,
  display: 'grid',
  gap: '4px',
  fontSize: typeScale.xs,
  color: color.text,
})
const findingPreviewItem = css({
  lineHeight: 1.4,
})
