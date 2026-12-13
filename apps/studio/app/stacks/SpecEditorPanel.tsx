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
  input,
  requestRender,
  Section,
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
  let syncedSpecId = ''
  let draft = ''

  return () => {
    const { spec } = handle.props
    if (syncedSpecId !== spec.meta.id) {
      syncedSpecId = spec.meta.id
      draft = JSON.stringify(spec, null, 2)
    }
    const validation = validateDraft(draft)
    const blocked = validation.parseErrors.length > 0 || hasLintErrors(validation.findings)

    return (
      <Section
        step={1}
        state={blocked ? 'danger' : 'current'}
        title="Edit app definition (JSON)"
        description="Edit cards, labels, bindings, or visibility predicates directly. The safety preflight runs on every change before applying."
      >
        <textarea
          aria-label="Stack specification JSON"
          value={draft}
          rows={18}
          spellCheck={false}
          mix={[
            input,
            editorStyle,
            on('input', (event) => {
              draft = event.currentTarget.value
              requestRender(handle)
            }),
          ]}
        />

        <div mix={controls}>
          <Button
            variant="primary"
            disabled={blocked || validation.candidate === undefined}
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
            onPress={() => {
              draft = JSON.stringify(spec, null, 2)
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

const editorStyle = css({
  width: '100%',
  height: 'auto',
  minHeight: '320px',
  padding: '10px 12px',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: typeScale.xs,
  lineHeight: 1.5,
  resize: 'vertical',
  color: color.text,
})
const controls = css({ display: 'flex', gap: '8px' })
const findingsBox = css({ display: 'grid', gap: '8px' })
