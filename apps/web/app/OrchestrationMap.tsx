import { css, type Handle, type RemixNode } from 'remix/component'

import {
  color,
  density,
  elevation,
  font,
  Icon,
  requestRender,
  StatusBadge,
  ToggleButton,
  tokens,
  typeScale,
  type IconName,
  type Tone,
} from '@tamesystems/rondo-ui'

type StepId = 'check' | 'rule' | 'post' | 'notify'

interface StepNote {
  readonly tone: Tone
  readonly icon: IconName
  readonly label: string
}

interface MapQuestion {
  readonly id: 'touches' | 'breaks' | 'changed' | 'silent'
  readonly label: string
  readonly hint: string
  readonly answer: string
  readonly retestConsumers: boolean
  readonly notes: Readonly<Record<StepId, StepNote>>
}

const STEPS: Readonly<Record<StepId, { readonly kind: string; readonly name: string }>> = {
  check: { kind: 'Data request', name: 'Check F41021 lot availability' },
  rule: { kind: 'Rule', name: 'Is the lot active, with enough quantity?' },
  post: { kind: 'If true · Form request', name: 'Post inventory transfer (P4113)' },
  notify: { kind: 'If false · Notification', name: 'Tell the supervisor the lot is short' },
}

const CONSUMERS: readonly { readonly icon: IconName; readonly name: string }[] = [
  { icon: 'hash', name: 'Lot transfer scanner app' },
  { icon: 'sliders', name: 'Line 3 staging HMI' },
  { icon: 'clock', name: 'Nightly replenishment' },
]

const TOUCHES: MapQuestion = {
  id: 'touches',
  label: 'What does it touch?',
  hint: 'Tables, forms, and alerts',
  answer:
    'It reads F41021, then posts through P4113 to the F4111 ledger. Treat it as a transaction, not a lookup.',
  retestConsumers: false,
  notes: {
    check: { tone: 'info', icon: 'search', label: 'Reads F41021' },
    rule: { tone: 'neutral', icon: 'check', label: 'Writes nothing' },
    post: { tone: 'warning', icon: 'pencil', label: 'Writes F4111, F41021' },
    notify: { tone: 'neutral', icon: 'mail', label: 'Sends an alert' },
  },
}

const QUESTIONS: readonly MapQuestion[] = [
  TOUCHES,
  {
    id: 'breaks',
    label: 'What breaks if I change it?',
    hint: 'Steps, apps, and schedules',
    answer:
      'Both branches follow the lot check. Retest them, plus one scanner app, one HMI, and one schedule.',
    retestConsumers: true,
    notes: {
      check: { tone: 'info', icon: 'pencil', label: 'You change this' },
      rule: { tone: 'warning', icon: 'alert', label: 'Uses its quantity' },
      post: { tone: 'warning', icon: 'alert', label: 'Runs only if it passes' },
      notify: { tone: 'warning', icon: 'alert', label: 'Runs only if it fails' },
    },
  },
  {
    id: 'changed',
    label: 'What differs by environment?',
    hint: 'DV, PY, and PD, side by side',
    answer:
      'PY matches DV. PD still runs the old rule and an older form version, and it never got the shortage alert.',
    retestConsumers: false,
    notes: {
      check: { tone: 'neutral', icon: 'check', label: 'Same in all three' },
      rule: { tone: 'warning', icon: 'alert', label: 'PD ignores lot status' },
      post: { tone: 'warning', icon: 'alert', label: 'PD uses ZJDE0001' },
      notify: { tone: 'danger', icon: 'xCircle', label: 'Missing from PD' },
    },
  },
  {
    id: 'silent',
    label: 'Where can it fail silently?',
    hint: 'SUCCESS with nothing posted',
    answer:
      'Two steps can return SUCCESS when nothing happened. Check for a row and a document number before you trust them.',
    retestConsumers: false,
    notes: {
      check: { tone: 'warning', icon: 'alert', label: 'No rows is SUCCESS' },
      rule: { tone: 'neutral', icon: 'check', label: 'No risk found' },
      post: { tone: 'warning', icon: 'alert', label: 'No document number check' },
      notify: { tone: 'neutral', icon: 'check', label: 'No risk found' },
    },
  },
]

function renderStep(id: StepId, question: MapQuestion): RemixNode {
  const step = STEPS[id]
  const note = question.notes[id]
  return (
    <div mix={stepCard}>
      <span mix={stepKind}>{step.kind}</span>
      <strong mix={stepName}>{step.name}</strong>
      <StatusBadge tone={note.tone} icon={note.icon} label={note.label} />
    </div>
  )
}

/** One sample Orchestration, annotated by whichever question the visitor picks. */
export function OrchestrationMap(handle: Handle) {
  let selected = TOUCHES
  return () => (
    <section aria-label="Sample Orchestration map" mix={panel}>
      <div mix={panelTop}>
        <span mix={panelName}>
          <Icon name="flow" size={16} color={color.brand} />
          <code mix={panelCode}>ORCH_InventoryTransfer</code>
          <span mix={panelMeta}>Example</span>
        </span>
      </div>
      <div mix={panelBody}>
        <div role="group" aria-label="Ask about this Orchestration" mix={questionList}>
          {QUESTIONS.map((question) => (
            <ToggleButton
              key={question.id}
              variant="card"
              fullWidth
              pressed={question === selected}
              onToggle={() => {
                selected = question
                requestRender(handle)
              }}
            >
              <span mix={questionLabel}>
                <span mix={questionText}>
                  {question.label}
                  <span mix={questionHint}>{question.hint}</span>
                </span>
                <Icon name="chevronRight" size={16} />
              </span>
            </ToggleButton>
          ))}
        </div>
        <div mix={canvas}>
          <p aria-live="polite" mix={answerText}>
            {selected.answer}
          </p>
          <ol mix={flow}>
            <li mix={flowStep}>{renderStep('check', selected)}</li>
            <li mix={[flowStep, flowNext]}>{renderStep('rule', selected)}</li>
            <li mix={[flowStep, flowNext, branches]}>
              <div mix={[branch, branchTrue]}>{renderStep('post', selected)}</div>
              <div mix={[branch, branchFalse]}>{renderStep('notify', selected)}</div>
            </li>
          </ol>
          <div mix={usedBy}>
            <span mix={panelMeta}>Used by</span>
            <ul mix={usedByList}>
              {CONSUMERS.map((consumer) => (
                <li key={consumer.name} mix={usedByItem}>
                  <Icon name={consumer.icon} size={14} color={color.textSecondary} />
                  {consumer.name}
                  {selected.retestConsumers ? (
                    <StatusBadge tone="warning" icon="alert" label="Retest" />
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  )
}

const STACK = '@media (max-width: 1000px)'
const PHONE = '@media (max-width: 560px)'
const LINE = `2px solid ${color.borderStrong}`

const panel = css({
  background: color.surface,
  border: `1px solid ${color.border}`,
  borderRadius: density.radiusCard,
  boxShadow: elevation.md,
  overflow: 'hidden',
})

const panelTop = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '4px 16px',
  padding: '10px 20px',
  [STACK]: { padding: '10px 16px' },
  borderBottom: `1px solid ${color.border}`,
})

const panelName = css({ display: 'inline-flex', alignItems: 'center', gap: '8px', minWidth: 0 })

const panelCode = css({
  fontFamily: font.mono,
  fontSize: typeScale.sm,
  fontWeight: 600,
  color: color.text,
})

const panelMeta = css({ fontSize: typeScale.sm, color: color.textSecondary })

const panelBody = css({
  display: 'grid',
  gridTemplateColumns: '300px minmax(0, 1fr)',
  [STACK]: { gridTemplateColumns: 'minmax(0, 1fr)' },
})

const questionList = css({
  display: 'grid',
  gridAutoRows: '1fr',
  gap: '8px',
  padding: '16px',
  borderRight: `1px solid ${color.border}`,
  [STACK]: { borderRight: 'none', borderBottom: `1px solid ${color.border}` },
})

const questionText = css({ display: 'grid', gap: '2px' })

const questionHint = css({
  fontSize: typeScale.sm,
  fontWeight: 400,
  color: color.textSecondary,
  [PHONE]: { display: 'none' },
})

const questionLabel = css({
  flex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
  minHeight: '32px',
  fontSize: typeScale.md,
  fontWeight: 600,
  lineHeight: 1.35,
  textAlign: 'left',
})

const canvas = css({
  display: 'grid',
  gridTemplateRows: 'auto 1fr auto',
  minWidth: 0,
  background: color.page,
})

const flow = css({
  listStyle: 'none',
  margin: 0,
  padding: '20px 24px',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.2fr)',
  gap: '40px',
  alignItems: 'center',
  [STACK]: { gridTemplateColumns: 'minmax(0, 1fr)', gap: '24px', padding: '20px 16px' },
})

const flowStep = css({ position: 'relative', minWidth: 0 })

// Connector from the previous step: horizontal on wide panels, vertical once steps stack.
const flowNext = css({
  '&::before': {
    content: '""',
    position: 'absolute',
    right: '100%',
    top: '50%',
    width: '40px',
    borderTop: LINE,
  },
  [STACK]: {
    '&::before': {
      right: 'auto',
      left: '24px',
      top: '-24px',
      width: 0,
      height: '24px',
      borderTop: 'none',
      borderLeft: LINE,
    },
  },
})

const branches = css({
  display: 'grid',
  gap: '16px',
  '&::before': { width: '20px', right: 'calc(100% + 20px)' },
  [STACK]: { gap: '12px' },
})

const branch = css({
  position: 'relative',
  '&::before': {
    content: '""',
    position: 'absolute',
    right: '100%',
    width: '20px',
    boxSizing: 'border-box',
    borderLeft: LINE,
  },
  [STACK]: { '&::before': { display: 'none' } },
})

const branchTrue = css({
  '&::before': { top: '50%', bottom: '-8px', borderTop: LINE },
})

const branchFalse = css({
  '&::before': { top: '-8px', bottom: '50%', borderBottom: LINE },
})

const stepCard = css({
  display: 'grid',
  gap: '6px',
  justifyItems: 'start',
  padding: '14px 16px',
  background: color.surface,
  border: `1px solid ${color.borderStrong}`,
  borderRadius: tokens['radius.md'],
})

const stepKind = css({ fontSize: typeScale.xs, color: color.textSecondary })

const stepName = css({
  fontSize: typeScale.md,
  fontWeight: 600,
  lineHeight: 1.35,
  color: color.text,
  overflowWrap: 'anywhere',
})

const usedBy = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '4px 20px',
  minHeight: '48px',
  boxSizing: 'border-box',
  padding: '8px 24px',
  borderTop: `1px solid ${color.border}`,
  [STACK]: { padding: '12px 16px' },
})

const usedByList = css({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexWrap: 'wrap',
  gap: '4px 20px',
  [PHONE]: { flexDirection: 'column' },
})

const usedByItem = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  minHeight: '24px',
  fontSize: typeScale.sm,
  fontWeight: 600,
  color: color.text,
})

const answerText = css({
  margin: 0,
  display: 'flex',
  alignItems: 'center',
  minHeight: '76px',
  boxSizing: 'border-box',
  padding: '12px 24px',
  borderBottom: `1px solid ${color.border}`,
  background: color.surface,
  fontSize: tokens['font.size.body.lg'],
  fontWeight: 600,
  lineHeight: 1.4,
  color: color.text,
  [STACK]: { padding: '14px 16px' },
  [PHONE]: { minHeight: '128px', alignItems: 'start' },
})
