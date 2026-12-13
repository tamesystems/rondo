import { css, on, ref, type Handle } from 'remix/component'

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
  TextInput,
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

function countSearchMatches(text: string, query: string): number {
  const needle = query.trim().toLowerCase()
  if (needle === '') {
    return 0
  }
  const haystack = text.toLowerCase()
  let count = 0
  let pos = 0
  while (pos <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, pos)
    if (found < 0) {
      break
    }
    count += 1
    pos = found + needle.length
  }
  return count
}

function renderEditorToolbar(options: {
  readonly isDirty: boolean
  readonly lineCount: number
  readonly searchQuery: string
  readonly matchCount: number
  readonly hasParseErrors: boolean
  readonly copied: boolean
  readonly onSearchChange: (next: string) => void
  readonly onFormat: () => void
  readonly onCopy: () => void
}) {
  const matchLabel =
    options.matchCount === 0
      ? 'No matches'
      : `${options.matchCount} ${options.matchCount === 1 ? 'match' : 'matches'}`
  return (
    <div mix={editorToolbar}>
      <div mix={editorToolbarLeft}>
        {options.isDirty ? (
          <StatusBadge tone="warning" icon="alert" label="Unsaved edits" />
        ) : (
          <StatusBadge tone="success" icon="check" label="In sync with preview" />
        )}
        <span mix={lineCountMeta}>{`${options.lineCount} lines`}</span>
      </div>
      <div mix={editorToolbarRight}>
        <div mix={searchInputWrap}>
          <TextInput
            type="search"
            size="xs"
            leadingIcon="search"
            ariaLabel="Find in JSON"
            placeholder="Find in JSON…"
            value={options.searchQuery}
            onChange={options.onSearchChange}
          />
        </div>
        {options.searchQuery.trim() !== '' ? (
          <span mix={searchMatchBadge}>{matchLabel}</span>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          disabled={options.hasParseErrors}
          onPress={options.onFormat}
        >
          Format JSON
        </Button>
        <Button size="sm" variant="ghost" onPress={options.onCopy}>
          <Icon name={options.copied ? 'check' : 'copy'} size={13} />
          {options.copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  )
}

function renderEditorFindings(validation: ValidationState) {
  return (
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
  )
}

/** Live JSON Stack editor with instant schema validation, line numbers, search, and safety preflight feedback. */
export function SpecEditorPanel(handle: Handle<SpecEditorPanelProps>) {
  let syncedSpec: StackSpec | undefined
  let baselineText = ''
  let draft = ''
  let searchQuery = ''
  let copied = false
  let gutterEl: HTMLPreElement | undefined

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
    const lineCount = draft.split('\n').length
    const lineNumbers = Array.from({ length: lineCount }, (_, idx) => String(idx + 1)).join('\n')

    return (
      <Section
        state={blocked ? 'danger' : 'current'}
        title="App definition (JSON)"
        description="Edit cards, labels, bindings, or visibility predicates directly. Safety preflight validates every change before applying."
      >
        {renderEditorToolbar({
          isDirty,
          lineCount,
          searchQuery,
          matchCount: countSearchMatches(draft, searchQuery),
          hasParseErrors: validation.parseErrors.length > 0,
          copied,
          onSearchChange: (val) => {
            searchQuery = val
            requestRender(handle)
          },
          onFormat: () => {
            try {
              draft = JSON.stringify(JSON.parse(draft), null, 2)
              requestRender(handle)
            } catch {
              // Invalid JSON already surfaced below.
            }
          },
          onCopy: () => {
            void navigator.clipboard?.writeText(draft).catch(() => undefined)
            copied = true
            requestRender(handle)
          },
        })}

        <div mix={codeEditorFrame}>
          <pre
            aria-hidden="true"
            mix={[
              lineGutter,
              ref((el: HTMLPreElement) => {
                gutterEl = el
              }),
            ]}
          >
            {lineNumbers}
          </pre>
          <textarea
            aria-label="Stack specification JSON"
            value={draft}
            rows={24}
            spellCheck={false}
            wrap="off"
            mix={[
              input,
              editorStyle,
              on('scroll', (event) => {
                if (gutterEl) {
                  gutterEl.scrollTop = event.currentTarget.scrollTop
                }
              }),
              on('input', (event) => {
                draft = event.currentTarget.value
                copied = false
                requestRender(handle)
              }),
            ]}
          />
        </div>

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

        {renderEditorFindings(validation)}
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
const editorToolbarRight = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
})
const lineCountMeta = css({ fontSize: typeScale.xs, color: color.textSecondary })
const searchInputWrap = css({ width: '170px', minWidth: '130px' })
const searchMatchBadge = css({
  fontSize: typeScale.xs,
  color: color.textSecondary,
  whiteSpace: 'nowrap',
})
const codeEditorFrame = css({
  display: 'grid',
  gridTemplateColumns: '44px minmax(0, 1fr)',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  overflow: 'hidden',
})
const lineGutter = css({
  margin: 0,
  padding: '10px 8px 10px 4px',
  background: color.surfaceSubtle,
  borderRight: `1px solid ${color.border}`,
  color: color.textSecondary,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: typeScale.xs,
  lineHeight: 1.5,
  textAlign: 'right',
  userSelect: 'none',
  overflow: 'hidden',
  maxHeight: '500px',
})
const editorStyle = css({
  width: '100%',
  height: '500px',
  padding: '10px 12px',
  border: 'none',
  borderRadius: 0,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: typeScale.xs,
  lineHeight: 1.5,
  whiteSpace: 'pre',
  overflowX: 'auto',
  overflowY: 'auto',
  resize: 'none',
  color: color.text,
  '&:focus': { boxShadow: 'none' },
})
const controls = css({ display: 'flex', gap: '8px' })
const findingsBox = css({ display: 'grid', gap: '8px' })
