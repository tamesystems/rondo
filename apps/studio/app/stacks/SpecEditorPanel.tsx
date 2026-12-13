import { css, on, type Handle } from 'remix/component'

import {
  hasLintErrors,
  lintStackSpec,
  parseStackSpec,
  type LintFinding,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  color,
  Icon,
  input,
  requestRender,
  Section,
  StatusBadge,
  typeScale,
} from '@tamesystems/rondo-ui'

export interface SpecEditorPanelProps {
  readonly spec: StackSpec
  readonly onApply: (spec: StackSpec) => void
}

interface ValidationState {
  readonly parseErrors: readonly string[]
  readonly findings: readonly LintFinding[]
  readonly candidate?: StackSpec | undefined
}

function validateDraft(text: string): ValidationState {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    return { parseErrors: [`JSON syntax error: ${detail}`], findings: [] }
  }
  const parsed = parseStackSpec(raw)
  if (!parsed.ok) {
    return { parseErrors: parsed.errors, findings: [] }
  }
  return { parseErrors: [], findings: lintStackSpec(parsed.spec), candidate: parsed.spec }
}

/** Live JSON Stack editor with instant schema validation and safety preflight feedback. */
export function SpecEditorPanel(handle: Handle<SpecEditorPanelProps>) {
  let syncedSpec: StackSpec | undefined
  let baselineText = ''
  let draft = ''
  let copied = false

  return () => {
    const { spec } = handle.props
    if (syncedSpec !== spec) {
      syncedSpec = spec
      baselineText = JSON.stringify(spec, null, 2)
      draft = baselineText
      copied = false
    }
    const validation = validateDraft(draft)
    const blocked = validation.parseErrors.length > 0 || hasLintErrors(validation.findings)
    const isDirty = draft !== baselineText

    return (
      <Section
        state={blocked ? 'danger' : 'current'}
        title="App definition (JSON)"
        description="Edit cards, labels, bindings, or visibility predicates directly. Safety preflight validates every change before applying."
      >
        <div mix={editorToolbar}>
          <div mix={editorToolbarLeft}>
            {isDirty ? (
              <StatusBadge tone="warning" icon="alert" label="Unsaved edits" />
            ) : (
              <StatusBadge tone="success" icon="check" label="In sync with preview" />
            )}
          </div>
          <div mix={editorToolbarRight}>
            <Button
              size="sm"
              variant="ghost"
              disabled={validation.parseErrors.length > 0}
              onPress={() => {
                try {
                  draft = JSON.stringify(JSON.parse(draft), null, 2)
                  requestRender(handle)
                } catch {
                  // Invalid JSON already surfaced below.
                }
              }}
            >
              Format JSON
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onPress={() => {
                void navigator.clipboard?.writeText(draft).catch(() => undefined)
                copied = true
                requestRender(handle)
              }}
            >
              <Icon name={copied ? 'check' : 'copy'} size={13} />
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>

        <textarea
          aria-label="Stack specification JSON"
          value={draft}
          rows={24}
          spellCheck={false}
          wrap="off"
          mix={[
            input,
            editorStyle,
            on('input', (event) => {
              draft = event.currentTarget.value
              copied = false
              requestRender(handle)
            }),
          ]}
        />

        <div mix={controls}>
          <Button
            variant="primary"
            disabled={!isDirty || blocked || validation.candidate === undefined}
            onPress={() => {
              if (validation.candidate !== undefined) {
                handle.props.onApply(validation.candidate)
              }
            }}
          >
            Apply to preview
          </Button>
          <Button
            variant="secondary"
            disabled={!isDirty}
            onPress={() => {
              draft = baselineText
              copied = false
              requestRender(handle)
            }}
          >
            Revert changes
          </Button>
        </div>

        <div mix={findingsBox}>
          {validation.parseErrors.length > 0 ? (
            <Banner
              tone="danger"
              headline="Specification errors"
              guidance={validation.parseErrors.join(' ')}
            />
          ) : null}

          {validation.parseErrors.length === 0 && validation.findings.length === 0 ? (
            <Banner
              tone="success"
              headline="Safety preflight passed"
              guidance="All orchestration bindings, card links, and mutation guards look clean."
            />
          ) : null}

          {validation.findings.map((finding, index) => (
            <Banner
              key={`${finding.code}-${index}`}
              tone={finding.severity === 'error' ? 'danger' : 'warning'}
              headline={`${finding.code} (${finding.location})`}
              guidance={finding.message}
            />
          ))}
        </div>
      </Section>
    )
  }
}

const editorToolbar = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const editorToolbarLeft = css({ display: 'flex', alignItems: 'center', gap: '8px' })
const editorToolbarRight = css({ display: 'flex', alignItems: 'center', gap: '6px' })
const editorStyle = css({
  width: '100%',
  height: 'auto',
  minHeight: '500px',
  padding: '10px 12px',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: typeScale.xs,
  lineHeight: 1.5,
  whiteSpace: 'pre',
  overflowX: 'auto',
  resize: 'vertical',
  color: color.text,
})
const controls = css({ display: 'flex', gap: '8px' })
const findingsBox = css({ display: 'grid', gap: '8px' })
