import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  Banner,
  Button,
  color,
  font,
  ModalDialog,
  plural,
  requestRender,
  StatusBadge,
  TextAreaField,
  typeScale,
} from '@tamesystems/rondo-ui'

import {
  ARCHITECT_STARTER_PROMPTS,
  synthesizeOrchestrationBlueprint,
  type ArchitectBlueprintResult,
} from './ai-architect.ts'
import type { StudioReadClient } from './studio-client.ts'

export interface AiArchitectModalProps {
  readonly studioClient: StudioReadClient
  readonly onApplyBlueprint: (result: ArchitectBlueprintResult) => void
  readonly onClose: () => void
}

function checkBadge(passed: boolean, label: string): RemixNode {
  return (
    <StatusBadge
      tone={passed ? 'success' : 'danger'}
      icon={passed ? 'check' : 'alert'}
      label={label}
    />
  )
}

function renderBlueprintPreview(result: ArchitectBlueprintResult): RemixNode {
  const v = result.verification
  return (
    <div mix={previewCard}>
      <div mix={rowBetween}>
        <strong mix={cardTitle}>{result.orchestration.name}</strong>
        <StatusBadge
          tone={v.allPassed ? 'success' : 'warning'}
          icon={v.allPassed ? 'checkCircle' : 'alert'}
          label={v.allPassed ? 'All checks passed' : 'Review warnings'}
        />
      </div>
      <div mix={mutedText}>{result.summary}</div>
      <div mix={chipRow}>
        {checkBadge(
          v.graphAcyclic,
          v.graphAcyclic ? plural(v.xstatePaths, 'path') : 'Cycle detected',
        )}
        {checkBadge(v.lintErrors === 0, plural(v.lintErrors, 'validation error'))}
        {result.groovyScript ? (
          <StatusBadge
            tone={v.groovyValid ? 'success' : 'danger'}
            icon="code"
            label={`Groovy: ${result.groovyScript.name}`}
          />
        ) : null}
        {result.logicExtension ? (
          <StatusBadge
            tone={v.lexSimOk ? 'success' : 'danger'}
            icon="code"
            label={`Logic extension: ${result.logicExtension.name}`}
          />
        ) : null}
      </div>
      {result.groundedTables.length > 0 ? (
        <div mix={chipRow}>
          <span mix={mutedTiny}>JD Edwards tables and forms</span>
          {result.groundedTables.map((t) => (
            <code key={t.table} mix={monoChip}>
              {t.table} ({plural(t.columns.length, 'column')})
            </code>
          ))}
          {result.groundedForms.map((f) => (
            <code key={f.formName} mix={monoChip}>
              {f.formName} ({plural(f.controlCount, 'control')})
            </code>
          ))}
        </div>
      ) : null}
    </div>
  )
}

const STARTER_LABELS = ['Transfer available stock', 'Check customer credit', 'Receive by barcode']

/** Schema-grounded Orchestration Architect modal: drafts a verified orchestration from templates. */
export function AiArchitectModal(handle: Handle<AiArchitectModalProps>) {
  let promptText = ARCHITECT_STARTER_PROMPTS[0] ?? ''
  let busy = false
  let error: string | undefined
  let blueprint: ArchitectBlueprintResult | undefined
  const onRender = () => requestRender(handle)

  return () => {
    const { studioClient, onApplyBlueprint, onClose } = handle.props

    const runSynthesis = () => {
      busy = true
      error = undefined
      onRender()
      void synthesizeOrchestrationBlueprint(promptText, studioClient)
        .then((res) => {
          blueprint = res
        })
        .catch((caught: unknown) => {
          error = caught instanceof Error ? caught.message : String(caught)
        })
        .finally(() => {
          busy = false
          onRender()
        })
    }

    return (
      <ModalDialog
        title="Draft an orchestration"
        onCancel={onClose}
        footer={
          <div mix={chipRow}>
            <Button size="sm" variant="secondary" onPress={onClose}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant={blueprint ? 'secondary' : 'primary'}
              disabled={busy}
              onPress={runSynthesis}
            >
              {busy ? 'Checking orchestration…' : 'Create and check orchestration'}
            </Button>
            {blueprint ? (
              <Button
                size="sm"
                variant="primary"
                onPress={() => {
                  if (blueprint) {
                    onApplyBlueprint(blueprint)
                  }
                }}
              >
                Apply to Studio draft
              </Button>
            ) : null}
          </div>
        }
      >
        <div mix={stackCol}>
          <div mix={mutedText}>
            {'Describe a JD Edwards process. The designer reads table and form definitions from '}
            <code mix={monoChip}>{studioClient.environment}</code> and checks the draft locally.
          </div>
          <div mix={mutedText}>
            Replaces the steps in your local draft. Nothing is saved to JD Edwards until you save.
          </div>
          <div mix={mutedText}>
            The draft is built from templates in your browser. No AI service is called.
          </div>

          <div mix={chipRow}>
            {ARCHITECT_STARTER_PROMPTS.map((starter, idx) => (
              <button
                key={idx}
                type="button"
                mix={[
                  starterPill,
                  on('click', () => {
                    promptText = starter
                    onRender()
                  }),
                ]}
              >
                {STARTER_LABELS[idx] ?? starter}
              </button>
            ))}
          </div>

          <TextAreaField
            id="ai-architect-prompt"
            label="Orchestration description"
            rows={4}
            value={promptText}
            onChange={(val) => {
              promptText = val
              onRender()
            }}
          />

          <span mix={mutedTiny}>
            Supports tables (F*), apps (P*), logic extensions, Groovy scripts and notifications.
          </span>

          {error ? (
            <Banner tone="danger" headline="Could not create the orchestration" guidance={error} />
          ) : null}
          {blueprint ? renderBlueprintPreview(blueprint) : null}
        </div>
      </ModalDialog>
    )
  }
}

const stackCol = css({ display: 'grid', gap: '10px', minWidth: 0 })
const previewCard = css({
  display: 'grid',
  gap: '8px',
  padding: '10px 12px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const cardTitle = css({ fontSize: typeScale.sm, fontWeight: 700, color: color.text })
const rowBetween = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const chipRow = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' })
const mutedText = css({ fontSize: typeScale.xs, color: color.textSecondary, lineHeight: 1.4 })
const mutedTiny = css({ fontSize: typeScale.xxs, color: color.textSecondary })
const monoChip = css({
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  padding: '1px 5px',
  borderRadius: '4px',
  background: color.page,
  color: color.text,
})
const starterPill = css({
  appearance: 'none',
  padding: '3px 8px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  color: color.text,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  fontFamily: 'inherit',
  '&:hover': { borderColor: color.brand, color: color.brand, background: color.brandTint },
})
