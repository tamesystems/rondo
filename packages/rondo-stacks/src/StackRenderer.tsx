import { css, on, ref, type Handle, type RemixNode } from 'remix/component'

import { assertNever, type EnterpriseOne } from '@tamesystems/rondo-host'
import { JdeConfigurationError } from '@tamesystems/jde-wire'
import {
  Banner,
  Button,
  card,
  Checkbox,
  color,
  DetailDrawer,
  font,
  hasActiveOverlayLayer,
  hmiDensityScope,
  Icon,
  ModalDialog,
  muted,
  requestRender,
  SelectField,
  StateScreen,
  StatusBadge,
  TextAreaField,
  TextField,
  type IconName,
  type Tone,
  typeScale,
  density,
} from '@tamesystems/rondo-ui'

import { TOUCH_VIEWPORT } from './blocks/block-styles.ts'
import {
  isVisible,
  makeDensePreviewRows,
  makePreviewRows,
  type CanvasDataScenario,
} from './blocks/block-types.ts'
import { renderFormActionRow } from './blocks/FormBlock.tsx'
import { classifyActionEffect } from './action-descriptors.ts'
import { collectBlocksInTree } from './block-descriptors.ts'
import {
  isAttachmentLoadErrorNotice,
  resolveTabsBlockViewModel,
  toRowRecords,
} from './block-viewmodels.ts'
import {
  bulkLedgerTokenOf,
  defaultStackRuntimeEnv,
  downloadBulkIssuesCsv,
  mutationCheckpointTokenKey,
  mutationCheckpointTokenOf,
  type BulkLedgerRecord,
  type BulkRecoveryVerdict,
  type MutationCheckpoint,
  type MutationReconcileVerdict,
  type StackEffectMode,
  type StackRuntimeEnv,
} from './bulk-recovery.ts'
import type { JdeOutcomeStatus } from './classify.ts'
import { evaluateText, formatDisplayValue, type EvalContext } from './eval.ts'
import type { HostOperatingContext } from './host-controller.ts'
import type { StackTagBridge } from './ignition-tags.ts'
import {
  findOutputRepairSubUnit,
  stepRequiresOutputRepair,
  type JournalOutputRepairKind,
  type JournalRunRecord,
  type JournalStepRecord,
} from './mutation-journal.ts'
import { ORPHANED_TRANSACTION_ID } from './run-plan.ts'
import {
  createStackTranslator,
  resolveJdeLocalePreferences,
  type JdeLocalePreferences,
  type StackTranslator,
} from './i18n.ts'
import { collectSpecReferencedRoles, loadJdeUserRoles } from './jde-roles.ts'
import { hasLintErrors, lintStackSpec, type LintFinding } from './lint.ts'
import { formatSnapshotAsOf, type ActiveReadSnapshot } from './read-snapshot-store.ts'
import type { OfflineQueueEntry } from './offline-queue.ts'
import { outcomeHeadline } from './session-helpers.ts'
import type {
  BindingTouchesSpec,
  FormFieldSpec,
  StackAction,
  StackBlock,
  StackCard,
  StackSpec,
} from './spec.ts'
import { findFirstScanFieldInCard, walkStackSpec } from './stack-ir.ts'
import type { StackSelection } from './stack-patch.ts'
import {
  StackSession,
  type ActivityLogEntry,
  type BulkRunSummary,
  type ExecutionNotice,
  type PendingConfirmation,
  type ReconcileCheckState,
} from './stack-session.ts'
import { renderStackBlock, type StackCanvasEditor } from './StackBlocks.tsx'
import { buildSupportBundle, collectRuntimeSecretBoxes } from './support-bundle.ts'

export interface StackRendererProps {
  readonly spec: StackSpec
  readonly enterpriseOne: EnterpriseOne
  /** Optional query string override (defaults to `window.location.search` in Run mode). */
  readonly urlSearch?: string | undefined
  /** Optional active JD Edwards roles (`F95921`) used for `hasRole` visibility predicates. */
  readonly roles?: readonly string[] | undefined
  /** Optional host-owned operating context (branch/plant, authorized branches, employee entitlements, work center). */
  readonly operatingContext?: HostOperatingContext | undefined
  /** Optional callback notified when the operator switches to another host-authorized Branch/Plant. */
  readonly onSwitchBranchPlant?: ((branchPlant: string) => void) | undefined
  /** Optional live-state observer for Run-mode debugging drawers. */
  readonly onStateChange?:
    | ((snapshot: {
        readonly cardId: string
        readonly state: Readonly<Record<string, unknown>>
      }) => void)
    | undefined
  /** When set, turns StackRenderer into a clickable, side-effect-free visual authoring canvas. */
  readonly editor?: StackCanvasEditor | undefined
  /** Run-mode element inspector toggle: clicking any block jumps straight to Design mode. */
  readonly inspectMode?: boolean | undefined
  readonly onInspectTarget?: ((selection: StackSelection) => void) | undefined
  /** Renders desktop tables as thumb-friendly cards (`'handheld'`) or gloved-hand touch HMI (`'hmi'`). */
  readonly viewport?: 'desktop' | 'handheld' | 'hmi' | undefined
  /** Optional Ignition Perspective / Studio OPC-UA PLC tag bridge. */
  readonly tagBridge?: StackTagBridge | undefined
  /** Optional Ignition Gateway connectivity status (defaults to connected). */
  readonly gatewayConnected?: boolean | undefined
  /** Optional custom runtime environment (Gateway SQLite storage/locks, tests). */
  readonly runtimeEnv?: StackRuntimeEnv | undefined
  /** Required execution mode (Live, Preview, Simulation, Design, read-only, demo). */
  readonly effectMode: StackEffectMode
  /** Optional observer invoked whenever a new JDE / tag activity entry is recorded. */
  readonly onActivity?: ((entry: ActivityLogEntry) => void) | undefined
  /** Optional simulated hardware barcode scan dispatched into the active card's first `scan` field. */
  readonly simulatedScan?: { readonly seq: number; readonly value: string } | undefined
  /** Optional inline state override dispatched from the Run-mode Causal Debugger. */
  readonly stateOverrideCommand?:
    | { readonly seq: number; readonly key: string; readonly value: unknown }
    | undefined
  /** Optional host handler to open AIS connection settings when a table read requires direct AIS. */
  readonly onConnectAis?: (() => void) | undefined
  /** Optional host note for an offline device, such as its queued writes, shown in the confirmation dialog before the operator confirms. */
  readonly offlineNote?: string | undefined
  /** Optional host slot for the Activity button: called with the entry count and the log opener whenever the count changes. The renderer then draws no Activity button of its own. */
  readonly onActivityControl?: ((count: number, open: () => void) => void) | undefined
}

function outcomeTone(status: JdeOutcomeStatus): Tone {
  switch (status) {
    case 'success':
      return 'success'
    case 'failure':
      return 'danger'
    case 'unknown':
      return 'warning'
    default:
      return assertNever(status)
  }
}

function lintErrorSummary(findings: readonly LintFinding[]): string {
  return findings
    .filter((finding) => finding.severity === 'error')
    .map((finding) => `${finding.location}: ${finding.message}`)
    .join(' ')
}

function outcomeLabel(status: JdeOutcomeStatus): string {
  switch (status) {
    case 'success':
      return 'Succeeded'
    case 'failure':
      return 'Failed'
    case 'unknown':
      return 'Unconfirmed'
    default:
      return assertNever(status)
  }
}

function outcomeIcon(status: JdeOutcomeStatus): IconName {
  if (status === 'success') {
    return 'check'
  }
  return status === 'failure' ? 'x' : 'alert'
}

function stepBadgeTone(current: boolean, done: boolean) {
  if (current) {
    return stepBadgeActive
  }
  return done ? stepBadgeDone : undefined
}

/** A card opened only as a drawer is a detail panel, not a section, so the tab strip leaves it out. */
function tabStripCards(spec: StackSpec, activeCardId: string): readonly StackCard[] {
  const asDrawer = new Set<string>()
  const asCard = new Set<string>([spec.initialCard, activeCardId])
  walkStackSpec(spec, {
    onAction: (action) => {
      if (action.type === 'navigate') {
        ;(action.presentation === 'drawer' ? asDrawer : asCard).add(action.cardId)
      }
    },
  })
  return spec.cards.filter((card) => !asDrawer.has(card.id) || asCard.has(card.id))
}

function renderCardTabs(
  cards: readonly StackCard[],
  activeCardId: string,
  busy: boolean,
  navigation: 'tabs' | 'stepper' | undefined,
  canNavigateTo: (cardId: string) => {
    readonly allowed: boolean
    readonly reason?: string | undefined
  },
  onSelect: (cardId: string) => void,
  t?: StackTranslator,
): RemixNode {
  if (cards.length <= 1) {
    return null
  }
  if (navigation === 'stepper') {
    const activeIdx = Math.max(
      0,
      cards.findIndex((c) => c.id === activeCardId),
    )
    return (
      <nav aria-label="Guided steps" mix={stepperNav}>
        <ol mix={stepperList}>
          {cards.map((card, idx) => {
            const current = card.id === activeCardId
            const done = idx < activeIdx
            const guard = current ? { allowed: true } : canNavigateTo(card.id)
            return (
              <li key={card.id} mix={stepperItem}>
                <button
                  type="button"
                  aria-current={current ? 'step' : undefined}
                  title={guard.reason}
                  disabled={busy}
                  mix={[
                    stepperBtn,
                    current ? stepperBtnActive : undefined,
                    !guard.allowed ? guardedTab : undefined,
                    on('click', () => {
                      if (!current) {
                        onSelect(card.id)
                      }
                    }),
                  ]}
                >
                  <span mix={[stepBadge, stepBadgeTone(current, done)]}>
                    {done ? '✓' : String(idx + 1)}
                  </span>
                  <span>{t ? t(`card.${card.id}.title`, card.title) : card.title}</span>
                </button>
              </li>
            )
          })}
        </ol>
      </nav>
    )
  }
  return (
    <nav aria-label="App sections" mix={cardNav}>
      <div role="tablist" aria-label="App sections" mix={cardTabs}>
        {cards.map((card) => {
          const selected = card.id === activeCardId
          const guard = selected ? { allowed: true } : canNavigateTo(card.id)
          return (
            <button
              key={card.id}
              type="button"
              role="tab"
              aria-selected={selected}
              title={guard.reason}
              disabled={busy}
              mix={[
                selected ? cardTabActive : cardTabInactive,
                !guard.allowed ? guardedTab : undefined,
                on('click', () => {
                  if (!selected) {
                    onSelect(card.id)
                  }
                }),
              ]}
            >
              {t ? t(`card.${card.id}.title`, card.title) : card.title}
            </button>
          )
        })}
      </div>
    </nav>
  )
}

function renderStepperFooter(
  spec: StackSpec,
  activeCardId: string,
  busy: boolean,
  onSelect: (cardId: string) => void,
): RemixNode {
  if (spec.meta.navigation !== 'stepper' || spec.cards.length <= 1) {
    return null
  }
  const idx = spec.cards.findIndex((c) => c.id === activeCardId)
  if (idx < 0) {
    return null
  }
  const prev = spec.cards[idx - 1]
  const next = spec.cards[idx + 1]
  return (
    <div mix={stepperFooter}>
      <div>
        {prev ? (
          <Button size="sm" variant="secondary" disabled={busy} onPress={() => onSelect(prev.id)}>
            <Icon name="arrowLeft" size={14} />
            {`Back: ${prev.title}`}
          </Button>
        ) : null}
      </div>
      <div>
        {next ? (
          <Button size="sm" variant="primary" disabled={busy} onPress={() => onSelect(next.id)}>
            {`Next: ${next.title}`}
            <Icon name="arrowRight" size={14} />
          </Button>
        ) : null}
      </div>
    </div>
  )
}

/** The program, tables read and tables written, one entry each: `P4210`, `Reads F4201`, `Writes F4201, F4211`. */
function listBindingTouches(touches: BindingTouchesSpec | undefined): readonly string[] {
  if (touches === undefined) {
    return []
  }
  const parts: string[] = []
  const program = touches.program?.trim()
  if (program) {
    parts.push(program)
  }
  const reads = touches.reads?.map((name) => name.trim()).filter((name) => name !== '') ?? []
  if (reads.length > 0) {
    parts.push(`Reads ${reads.join(', ')}`)
  }
  const writes = touches.writes?.map((name) => name.trim()).filter((name) => name !== '') ?? []
  if (writes.length > 0) {
    parts.push(`Writes ${writes.join(', ')}`)
  }
  return parts
}

function buildInputFieldLookup(
  spec: StackSpec,
  bindingKey: string | undefined,
): {
  readonly fieldByStateKey: ReadonlyMap<string, FormFieldSpec>
  readonly stateKeyByInput: ReadonlyMap<string, string>
} {
  const fieldByStateKey = new Map<string, FormFieldSpec>()
  const stateKeyByInput = new Map<string, string>()
  if (!bindingKey) {
    return { fieldByStateKey, stateKeyByInput }
  }
  walkStackSpec(spec, {
    onField: (field) => fieldByStateKey.set(field.stateKey, field),
    onAction: (action) => {
      if (action.type !== 'callOrchestration' || action.binding !== bindingKey) {
        return
      }
      for (const [inputKey, expr] of Object.entries(action.inputs)) {
        if (typeof expr === 'object' && expr !== null && '$state' in expr) {
          const prior = stateKeyByInput.get(inputKey) ?? expr.$state
          stateKeyByInput.set(inputKey, prior === expr.$state ? prior : '')
        }
      }
    },
  })
  return { fieldByStateKey, stateKeyByInput }
}

function formatInputFact(
  lookup: ReturnType<typeof buildInputFieldLookup>,
  inputKey: string,
  value: string,
): { readonly label: string; readonly value: string } {
  const field = lookup.fieldByStateKey.get(lookup.stateKeyByInput.get(inputKey) ?? '')
  // A wire key with no single field reads as words: `Order_Number` and `BranchPlant` become `Order number` and `Branch plant`.
  const words = inputKey
    .replaceAll('_', ' ')
    .replaceAll(/([a-z\d])([A-Z])/g, '$1 $2')
    .trim()
  const readable =
    words.charAt(0) + words.slice(1).replaceAll(/\b[A-Z][a-z]/g, (m) => m.toLowerCase())
  const option = field?.options?.find((candidate) => candidate.value === value)
  return {
    label: field?.label ?? readable,
    value: option?.label ?? value,
  }
}

function renderConfirmFacts(spec: StackSpec, pending: PendingConfirmation): RemixNode {
  if (!pending.facts || pending.facts.length === 0) {
    return null
  }
  const lookup = buildInputFieldLookup(spec, pending.bindingKey)
  // Facts follow the form's field order, so `From` stays beside `To`. Inputs bound to no field lead, in the order sent.
  const fieldOrder = [...lookup.fieldByStateKey.keys()]
  const rank = (key: string) => fieldOrder.indexOf(lookup.stateKeyByInput.get(key) ?? '')
  const resolvedFacts = pending.facts
    .toSorted((a, b) => rank(a.key) - rank(b.key))
    .map((fact) => formatInputFact(lookup, fact.key, fact.value))
  return (
    <dl aria-label="Record details" mix={confirmFactsGrid}>
      {resolvedFacts.map((fact) => (
        <div key={fact.label} mix={confirmFactRow}>
          <dt mix={confirmFactLabel}>{fact.label}</dt>
          <dd mix={confirmFactValue}>{fact.value}</dd>
        </div>
      ))}
    </dl>
  )
}

function renderConfirmDestinationMeta(spec: StackSpec, pending: PendingConfirmation): RemixNode {
  const display = pending.commitment?.display
  const env = pending.envelope
  const server = env !== undefined ? env.targetIdentity : ''
  const rawBranch = display?.branchPlant ?? (env !== undefined ? env.branchPlant : '')
  const branch = rawBranch !== '*NONE' ? rawBranch : ''
  const destination = display?.destination ?? pending.destination ?? ''
  const entries: readonly (readonly [string, string])[] = [
    ['Server', server],
    ['Branch', branch],
    ['Stack', `${spec.meta.id} v${spec.version}`],
    ['Destination', destination],
  ]
  return (
    <div role="group" aria-label="Target destination and stack" mix={operatingContextMeta}>
      {entries.map(([label, raw]) => {
        const clean = raw.trim()
        return clean !== '' ? renderContextMetaItem(label, clean) : null
      })}
    </div>
  )
}

function renderConfirmTouches(touches: readonly string[]): RemixNode {
  if (touches.length === 0) {
    return null
  }
  return (
    <div role="group" aria-label="JD Edwards objects" mix={confirmTouchesRow}>
      <span mix={operatingContextLabel}>JDE objects</span>
      <strong mix={operatingContextValue}>
        {touches.map((entry, index) =>
          index < touches.length - 1 ? (
            [<span mix={confirmTouchesEntry}>{`${entry} ·`}</span>, ' ']
          ) : (
            <span mix={confirmTouchesEntry}>{entry}</span>
          ),
        )}
      </strong>
    </div>
  )
}

function renderConfirmContextMeta(pending: PendingConfirmation, ctx: EvalContext): RemixNode {
  const display = pending.commitment?.display
  const loadedRoles = (ctx.roles ?? []).join(', ')
  return (
    <div
      role="group"
      aria-label="Target environment and user"
      data-commitment-digest={pending.commitment?.digest}
      mix={operatingContextMeta}
    >
      {renderContextMetaItem(
        'Environment',
        display?.environment ?? ctx.user.environment?.trim() ?? '',
      )}
      {renderContextMetaItem('User', display?.userId ?? ctx.user.userId.trim())}
      {renderContextMetaItem('Role', ctx.user.role?.trim() || loadedRoles)}
    </div>
  )
}

function renderConfirmModal(
  spec: StackSpec,
  pending: PendingConfirmation | undefined,
  ctx: EvalContext,
  offlineNote: string | undefined,
  onDismiss: () => void,
): RemixNode {
  if (pending === undefined) {
    return null
  }
  const touches = listBindingTouches(pending.touches)
  return (
    <ModalDialog
      title={pending.title}
      onCancel={onDismiss}
      footer={
        <>
          <Button variant="secondary" onPress={onDismiss}>
            Cancel
          </Button>
          <Button variant="primary" onPress={pending.onConfirm}>
            <Icon name="pencil" size={14} />
            {pending.actionLabel}
          </Button>
        </>
      }
    >
      {offlineNote ? (
        <section aria-label="Offline status" mix={confirmOfflineNote}>
          <Banner tone="warning" headline={offlineNote} />
        </section>
      ) : null}
      {renderConfirmContextMeta(pending, ctx)}
      {renderConfirmDestinationMeta(spec, pending)}
      {renderConfirmTouches(touches)}
      {renderConfirmFacts(spec, pending)}
      <p mix={confirmCopy}>{evaluateText({ $template: pending.message }, ctx)}</p>
    </ModalDialog>
  )
}

function renderDiscardControl(options: {
  readonly runId: string
  readonly confirming: boolean
  readonly onRequestDiscard: (runId: string | undefined) => void
  readonly onConfirmDiscard: () => void
}): RemixNode {
  if (options.confirming) {
    return (
      <>
        <Button size="sm" variant="danger" onPress={options.onConfirmDiscard}>
          Confirm discard
        </Button>
        <Button size="sm" variant="ghost" onPress={() => options.onRequestDiscard(undefined)}>
          Cancel
        </Button>
      </>
    )
  }
  return (
    <Button size="sm" variant="ghost" onPress={() => options.onRequestDiscard(options.runId)}>
      Discard
    </Button>
  )
}

function parseConfirmedRepairOutput(
  raw: string,
  repairKind: JournalOutputRepairKind | undefined,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return { ok: false, error: 'Enter the confirmed value from JD Edwards before continuing.' }
  }
  if (repairKind === 'missing-server-id') {
    return { ok: true, value: trimmed }
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return { ok: true, value: JSON.parse(trimmed) as unknown }
    } catch {
      return {
        ok: false,
        error: 'Enter valid JSON or a plain confirmed value from JD Edwards.',
      }
    }
  }
  return { ok: true, value: trimmed }
}

function renderJournalOutputRepairForm(options: {
  readonly run: JournalRunRecord
  readonly activeStep: JournalStepRecord | undefined
  readonly session: StackSession
  readonly repairValue: string
  readonly repairError: string | undefined
  readonly onRepairValueChange: (runId: string, nextValue: string) => void
  readonly onRepairErrorChange: (runId: string, nextError: string | undefined) => void
  readonly discardControl: RemixNode
}): RemixNode {
  const {
    run,
    activeStep,
    session,
    repairValue,
    repairError,
    onRepairValueChange,
    onRepairErrorChange,
    discardControl,
  } = options
  const expectedEnvelope = session.snapshot.executionEnvelope
  const repairKind =
    findOutputRepairSubUnit(activeStep)?.outputRepairKind ?? activeStep?.outputRepairKind
  const isMissingId = repairKind === 'missing-server-id'
  return (
    <div mix={journalRepairBox}>
      <TextField
        id={`journal-repair-${run.runId}`}
        label={isMissingId ? 'Document number from JD Edwards' : 'Confirmed value from JD Edwards'}
        hint={
          isMissingId
            ? 'Enter the confirmed document number from JD Edwards so the next steps can continue without resending.'
            : 'Enter the confirmed value from JD Edwards so the next steps can continue without resending.'
        }
        value={repairValue}
        error={repairError}
        onChange={(nextValue) => {
          onRepairValueChange(run.runId, nextValue)
          onRepairErrorChange(run.runId, undefined)
        }}
      />
      <div mix={journalActionRow}>
        <Button
          size="sm"
          variant="primary"
          disabled={repairValue.trim() === ''}
          onPress={() => {
            const parsed = parseConfirmedRepairOutput(repairValue, repairKind)
            if (!parsed.ok) {
              onRepairErrorChange(run.runId, parsed.error)
              return
            }
            onRepairErrorChange(run.runId, undefined)
            void session
              .resolveUnconfirmedJournalStep(run.runId, 'confirmed-succeeded', parsed.value, {
                expectedEnvelope,
              })
              .then((resolved) => {
                if (resolved !== undefined) {
                  onRepairValueChange(run.runId, '')
                }
              })
          }}
        >
          Save and continue
        </Button>
        {discardControl}
      </div>
    </div>
  )
}

function orphanTokenKey(
  token:
    | { readonly scopeKey: string; readonly attemptId: string; readonly revision: string }
    | undefined,
): string | undefined {
  return token !== undefined
    ? `${token.scopeKey}\0${token.attemptId}\0${token.revision}`
    : undefined
}

function renderOrphanClaimControls(options: {
  readonly run: JournalRunRecord
  readonly session: StackSession
  readonly expectedEnvelope: StackSession['snapshot']['executionEnvelope']
  readonly orphanToken:
    | { readonly scopeKey: string; readonly attemptId: string; readonly revision: string }
    | undefined
  readonly attestedTokenKey: string | undefined
  readonly onToggleOrphanAttested: (runId: string, tokenKey: string | undefined) => void
}): RemixNode {
  const { run, session, expectedEnvelope, orphanToken, attestedTokenKey, onToggleOrphanAttested } =
    options
  const tokenKey = orphanTokenKey(orphanToken)
  const attested = tokenKey !== undefined && attestedTokenKey === tokenKey
  const isQuarantined = run.steps[run.currentStepIndex]?.quarantined === true
  const attest = (verdict: 'confirmed' | 'absent' | 'discard-quarantined') => {
    if (!attested || orphanToken === undefined) {
      return
    }
    void session
      .discardJournalRun(run.runId, {
        expectedEnvelope,
        expectedToken: orphanToken,
        verdict,
      })
      .then((cleared) => {
        if (cleared) {
          onToggleOrphanAttested(run.runId, undefined)
        }
      })
  }
  return (
    <div mix={reconcileControls}>
      <div mix={reconcileAttestRow}>
        <Checkbox
          checked={attested}
          disabled={orphanToken === undefined}
          label={
            isQuarantined
              ? 'I checked JD Edwards and confirmed this quarantined record can be cleared'
              : 'I verified in JD Edwards whether this update already posted'
          }
          onChange={(checked) => onToggleOrphanAttested(run.runId, checked ? tokenKey : undefined)}
        />
      </div>
      <div mix={journalActionRow}>
        {isQuarantined ? (
          <Button
            size="sm"
            variant="danger"
            disabled={!attested}
            onPress={() => attest('discard-quarantined')}
          >
            Clear quarantined claim
          </Button>
        ) : (
          <>
            <Button
              size="sm"
              variant="primary"
              disabled={!attested}
              onPress={() => attest('confirmed')}
            >
              It posted — clear claim
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={!attested}
              onPress={() => attest('absent')}
            >
              Not posted — discard
            </Button>
          </>
        )}
      </div>
    </div>
  )
}

function renderJournalRunActions(options: {
  readonly run: JournalRunRecord
  readonly session: StackSession
  readonly confirmingDiscard: boolean
  readonly onRequestDiscard: (runId: string | undefined) => void
  readonly orphanAttestedTokenKey: string | undefined
  readonly onToggleOrphanAttested: (runId: string, tokenKey: string | undefined) => void
  readonly repairValue: string
  readonly repairError: string | undefined
  readonly onRepairValueChange: (runId: string, nextValue: string) => void
  readonly onRepairErrorChange: (runId: string, nextError: string | undefined) => void
}): RemixNode {
  const {
    run,
    session,
    confirmingDiscard,
    onRequestDiscard,
    orphanAttestedTokenKey,
    onToggleOrphanAttested,
    repairValue,
    repairError,
    onRepairValueChange,
    onRepairErrorChange,
  } = options
  const expectedEnvelope = session.snapshot.executionEnvelope
  const stepNum = run.currentStepIndex + 1
  const activeStep = run.steps[run.currentStepIndex]
  const isOrphaned = run.transactionId === ORPHANED_TRANSACTION_ID
  const orphanToken =
    isOrphaned && activeStep?.scopeKey && activeStep.attemptId && activeStep.revision
      ? {
          scopeKey: activeStep.scopeKey,
          attemptId: activeStep.attemptId,
          revision: activeStep.revision,
        }
      : undefined
  const needsOutputRepair = stepRequiresOutputRepair(activeStep)
  const discardControl = renderDiscardControl({
    runId: run.runId,
    confirming: confirmingDiscard,
    onRequestDiscard,
    onConfirmDiscard: () => {
      onRequestDiscard(undefined)
      void session.discardJournalRun(run.runId, { expectedEnvelope })
    },
  })
  if (run.status === 'paused_failed') {
    return (
      <div mix={journalActionRow}>
        <Button
          size="sm"
          variant="primary"
          onPress={() => {
            void session.resumeJournalRun(run.runId)
          }}
        >
          {`Resume from Step ${stepNum}`}
        </Button>
        {discardControl}
      </div>
    )
  }
  if (run.status === 'paused_unconfirmed') {
    if (isOrphaned) {
      return renderOrphanClaimControls({
        run,
        session,
        expectedEnvelope,
        orphanToken,
        attestedTokenKey: orphanAttestedTokenKey,
        onToggleOrphanAttested,
      })
    }
    if (needsOutputRepair) {
      return renderJournalOutputRepairForm({
        run,
        activeStep,
        session,
        repairValue,
        repairError,
        onRepairValueChange,
        onRepairErrorChange,
        discardControl,
      })
    }
    return (
      <div mix={journalActionRow}>
        <Button
          size="sm"
          variant="primary"
          onPress={() => {
            void session.resolveUnconfirmedJournalStep(
              run.runId,
              'confirmed-succeeded',
              undefined,
              { expectedEnvelope },
            )
          }}
        >
          Confirmed in JD Edwards — continue
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => {
            void session.resolveUnconfirmedJournalStep(run.runId, 'explicit-retry', undefined, {
              expectedEnvelope,
            })
          }}
        >
          {`Verified Absent — Retry Step ${stepNum}`}
        </Button>
        {discardControl}
      </div>
    )
  }
  if (run.status === 'queued') {
    return (
      <div mix={journalActionRow}>
        <Button
          size="sm"
          variant="primary"
          onPress={() => {
            void session.syncQueuedTransactions()
          }}
        >
          Sync Queued
        </Button>
        {discardControl}
      </div>
    )
  }
  return null
}

function journalRunTone(status: JournalRunRecord['status']): Tone {
  if (status === 'paused_failed') {
    return 'danger'
  }
  if (status === 'paused_unconfirmed') {
    return 'warning'
  }
  return 'info'
}

function journalStepLabel(status: JournalStepRecord['status']): string {
  switch (status) {
    case 'pending':
      return 'Waiting'
    case 'confirmed':
      return 'Completed'
    case 'rejected':
      return 'Failed'
    case 'uncertain':
      return 'Unconfirmed'
    default:
      return assertNever(status)
  }
}

function formatJournalRunStatus(status: JournalRunRecord['status']): string {
  if (status === 'paused_failed') {
    return 'Paused — step failed'
  }
  if (status === 'paused_unconfirmed') {
    return 'Paused — confirm in JD Edwards'
  }
  if (status === 'queued') {
    return 'Queued for sync'
  }
  return status.replaceAll('_', ' ')
}

function formatJournalRunHeadline(
  run: JournalRunRecord,
  activeStep: JournalStepRecord | undefined,
): string {
  if (run.status === 'paused_unconfirmed' && stepRequiresOutputRepair(activeStep)) {
    const repairKind =
      findOutputRepairSubUnit(activeStep)?.outputRepairKind ?? activeStep?.outputRepairKind
    return repairKind === 'missing-server-id'
      ? `${run.label} — Paused — enter confirmed number from JD Edwards`
      : `${run.label} — Paused — enter confirmed value from JD Edwards`
  }
  return `${run.label} — ${formatJournalRunStatus(run.status)}`
}

function renderJournalRunsBanner(options: {
  readonly runs: readonly JournalRunRecord[]
  readonly session: StackSession
  readonly confirmDiscardRunId: string | undefined
  readonly onRequestDiscard: (runId: string | undefined) => void
  readonly orphanAttestedByRunId: Readonly<Record<string, string | undefined>>
  readonly onToggleOrphanAttested: (runId: string, tokenKey: string | undefined) => void
  readonly repairOutputByRunId: Readonly<Record<string, string>>
  readonly repairErrorByRunId: Readonly<Record<string, string | undefined>>
  readonly onRepairValueChange: (runId: string, nextValue: string) => void
  readonly onRepairErrorChange: (runId: string, nextError: string | undefined) => void
}): RemixNode {
  const {
    runs,
    session,
    confirmDiscardRunId,
    onRequestDiscard,
    orphanAttestedByRunId,
    onToggleOrphanAttested,
    repairOutputByRunId,
    repairErrorByRunId,
    onRepairValueChange,
    onRepairErrorChange,
  } = options
  const visible = runs.filter(
    (run) =>
      run.status === 'paused_failed' ||
      run.status === 'paused_unconfirmed' ||
      run.status === 'queued',
  )
  if (visible.length === 0) {
    return null
  }
  return (
    <div mix={journalBannerStack}>
      {visible.map((run) => {
        const activeStep = run.steps[run.currentStepIndex]
        const summary = run.steps
          .map((step, idx) => `Step ${idx + 1} (${step.label}): ${journalStepLabel(step.status)}`)
          .join(' · ')
        return (
          <div key={run.runId} data-journal-run={run.runId} mix={[card, journalRunCard]}>
            <Banner
              tone={journalRunTone(run.status)}
              headline={formatJournalRunHeadline(run, activeStep)}
              guidance={activeStep?.message ? `${activeStep.message} (${summary})` : summary}
            />
            {renderJournalRunActions({
              run,
              session,
              confirmingDiscard: confirmDiscardRunId === run.runId,
              onRequestDiscard,
              orphanAttestedTokenKey: orphanAttestedByRunId[run.runId],
              onToggleOrphanAttested,
              repairValue: repairOutputByRunId[run.runId] ?? '',
              repairError: repairErrorByRunId[run.runId],
              onRepairValueChange,
              onRepairErrorChange,
            })}
          </div>
        )
      })}
    </div>
  )
}

const journalBannerStack = css({ display: 'grid', gap: '8px' })
const journalRunCard = css({ display: 'grid', gap: '8px', padding: '10px' })
const journalRepairBox = css({ display: 'grid', gap: '8px', maxWidth: '460px' })
const journalActionRow = css({ display: 'flex', gap: '8px', flexWrap: 'wrap' })

function formatRecoveredBulkRowDetail(recovered: BulkLedgerRecord): string {
  const parts: string[] = []
  if (recovered.rowIndex !== undefined) {
    parts.push(`Row ${recovered.rowIndex + 1} of ${recovered.total}`)
  }
  if (recovered.rowKey !== undefined && recovered.rowKey !== '') {
    parts.push(`Key: ${recovered.rowKey}`)
  }
  if (recovered.inputsSummary !== undefined && recovered.inputsSummary !== '') {
    parts.push(`Inputs: ${recovered.inputsSummary}`)
  }
  return parts.join(' · ')
}

function renderRecoveredBulkActions(
  recovered: BulkLedgerRecord,
  onAttest: (verdict: BulkRecoveryVerdict) => void,
): RemixNode {
  const isQuarantined = recovered.status === 'quarantined' || recovered.quarantined === true
  if (isQuarantined) {
    return (
      <div mix={summaryActions}>
        <Button size="sm" variant="secondary" onPress={() => onAttest('discard-quarantined')}>
          Clear this notice
        </Button>
      </div>
    )
  }
  return (
    <div mix={summaryActions}>
      <Button size="sm" variant="primary" onPress={() => onAttest('confirmed')}>
        Confirmed in JD Edwards — clear notice
      </Button>
      <Button size="sm" variant="secondary" onPress={() => onAttest('absent')}>
        Verified absent in JD Edwards — clear notice
      </Button>
    </div>
  )
}

function formatRecoveredBulkCopy(recovered: BulkLedgerRecord): {
  readonly headline: string
  readonly guidance: string
} {
  const isQuarantined = recovered.status === 'quarantined' || recovered.quarantined === true
  if (isQuarantined) {
    return {
      headline: `Saved progress for "${recovered.label}" can't be read`,
      guidance: 'Check JD Edwards to verify which rows posted before clearing this notice.',
    }
  }
  const headline =
    recovered.status === 'uncertain'
      ? `Previous "${recovered.label}" stopped at row ${recovered.completed} of ${recovered.total}`
      : `Previous "${recovered.label}" was interrupted (${recovered.completed} of ${recovered.total} rows processed)`
  const rowDetail = formatRecoveredBulkRowDetail(recovered)
  const guidance =
    rowDetail !== ''
      ? `${rowDetail}. ${recovered.succeeded} succeeded, ${recovered.failed} failed. Check JD Edwards and confirm whether this row posted.`
      : `${recovered.succeeded} succeeded, ${recovered.failed} failed before this tab closed or stopped. Check JD Edwards to confirm which rows posted before continuing.`
  return { headline, guidance }
}

function renderRecoveredBulkBanner(
  recovered: BulkLedgerRecord | undefined,
  onAttest: (verdict: BulkRecoveryVerdict) => void,
): RemixNode {
  if (recovered === undefined) {
    return null
  }
  const { headline, guidance } = formatRecoveredBulkCopy(recovered)
  return (
    <div mix={recoveryBox}>
      <Banner tone="warning" headline={headline} guidance={guidance} />
      {renderRecoveredBulkActions(recovered, onAttest)}
    </div>
  )
}

function renderBulkSummaryPanel(
  summary: BulkRunSummary | undefined,
  busy: boolean,
  onRetryFailed: () => void,
  onDismiss: () => void,
): RemixNode {
  if (summary === undefined || (summary.failed === 0 && summary.unconfirmed === 0)) {
    return null
  }
  const issues = summary.outcomes.filter((item) => item.status !== 'success')
  const preview = issues.slice(0, 5)
  const remaining = issues.length - preview.length
  return (
    <section aria-label="Batch issues" mix={[card, summaryCard]}>
      <div mix={summaryHeader}>
        <strong mix={summaryTitle}>
          {`${summary.label}: ${summary.failed} failed${summary.unconfirmed > 0 ? `, ${summary.unconfirmed} unconfirmed` : ''}`}
        </strong>
        <div mix={summaryActions}>
          {summary.failed > 0 ? (
            <Button size="sm" variant="primary" disabled={busy} onPress={onRetryFailed}>
              {`Retry failed rows (${summary.failed})`}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            onPress={() => downloadBulkIssuesCsv(summary.label, summary.outcomes)}
          >
            <Icon name="download" size={14} />
            Export failed CSV
          </Button>
          <Button size="sm" variant="ghost" onPress={onDismiss}>
            Dismiss
          </Button>
        </div>
      </div>
      <ul mix={issueList}>
        {preview.map((item) => (
          <li key={item.rowIndex} mix={issueItem}>
            <strong>{`Row ${item.rowIndex + 1}`}</strong>
            <span>{item.status === 'unknown' ? ' (Unconfirmed): ' : ': '}</span>
            <span>{item.message}</span>
          </li>
        ))}
      </ul>
      {remaining > 0 ? (
        <p mix={[muted, issueMore]}>
          {`And ${remaining} more ${remaining === 1 ? 'row' : 'rows'}. Export CSV to review every issue.`}
        </p>
      ) : null}
    </section>
  )
}

function formatReconcileDetailGuidance(
  reconcileCheck: ReconcileCheckState,
  isTagWrite: boolean,
  message: string,
): string {
  if (reconcileCheck.phase === 'checked' && reconcileCheck.summary) {
    return reconcileCheck.summary
  }
  if (reconcileCheck.error) {
    return `${isTagWrite ? 'Check PLC tag' : 'Check JD Edwards'} failed: ${reconcileCheck.error}`
  }
  if (isTagWrite) {
    return 'Verify the PLC tag value in Ignition or at the PLC before sending another write.'
  }
  return message.includes('Check EnterpriseOne')
    ? ''
    : 'Check EnterpriseOne to confirm whether this update completed before sending another.'
}

/**
 * Rewrites the checkpoint's `wireKey=value` summary with the label of the form field bound to each
 * input, and a select field's option label for its code. An input bound to different fields at
 * different call sites keeps its wire key, spelled as words.
 */
function formatReconcileInputs(spec: StackSpec, checkpoint: MutationCheckpoint): string {
  const lookup = buildInputFieldLookup(spec, checkpoint.bindingKey)
  return checkpoint.inputsSummary
    .split(', ')
    .map((pair) => {
      const eq = pair.indexOf('=')
      if (eq <= 0) {
        return pair
      }
      const resolved = formatInputFact(lookup, pair.slice(0, eq), pair.slice(eq + 1))
      return `${resolved.label}: ${resolved.value}`
    })
    .join(', ')
}

function formatReconcileHeadline(
  bindingLabel: string,
  program: string | undefined,
  isTagWrite: boolean,
  interrupted: boolean,
): string {
  if (isTagWrite) {
    return interrupted
      ? `Previous tag write "${bindingLabel}" was interrupted before Ignition Gateway replied`
      : `Confirm "${bindingLabel}" in Ignition before continuing`
  }
  if (interrupted) {
    return program
      ? `Previous "${bindingLabel}" in ${program} was interrupted before EnterpriseOne replied`
      : `Previous "${bindingLabel}" was interrupted before EnterpriseOne replied`
  }
  return `Confirm "${bindingLabel}" in ${program || 'JD Edwards'} before continuing`
}

function formatReconcileCopy(
  spec: StackSpec,
  checkpoint: MutationCheckpoint,
  reconcileCheck: ReconcileCheckState,
): { readonly headline: string; readonly guidance: string } {
  const binding = spec.orchestrations[checkpoint.bindingKey]
  const bindingLabel = binding?.label ?? checkpoint.label
  const program = binding?.touches?.program?.trim()
  const isTagWrite = checkpoint.orchestration.startsWith('tag:')
  if (checkpoint.status === 'quarantined' || checkpoint.quarantined === true) {
    return {
      headline: `Saved progress for "${bindingLabel}" can't be read`,
      guidance: isTagWrite
        ? 'Verify the PLC tag value in Ignition or at the PLC before clearing this notice.'
        : 'Check JD Edwards to confirm whether any recent update posted before clearing this notice.',
    }
  }
  const headline = formatReconcileHeadline(
    bindingLabel,
    program,
    isTagWrite,
    checkpoint.status === 'pending',
  )
  const message = checkpoint.message.replace(/\.$/, '')
  const baseGuidance =
    checkpoint.inputsSummary !== ''
      ? `${message} (${formatReconcileInputs(spec, checkpoint)}).`
      : `${message}.`
  const detail = formatReconcileDetailGuidance(reconcileCheck, isTagWrite, checkpoint.message)
  return { headline, guidance: detail !== '' ? `${baseGuidance} ${detail}` : baseGuidance }
}

function renderPendingReconcileVerdictButtons(options: {
  readonly checkpoint: MutationCheckpoint
  readonly canContinue: boolean
  readonly onAcknowledge: (verdict: MutationReconcileVerdict) => void
}): RemixNode {
  const { checkpoint, canContinue, onAcknowledge } = options
  const isQuarantined = checkpoint.status === 'quarantined' || checkpoint.quarantined === true
  const target = checkpoint.orchestration.startsWith('tag:') ? 'Ignition' : 'JD Edwards'
  if (isQuarantined) {
    return (
      <Button
        size="sm"
        variant="secondary"
        disabled={!canContinue}
        onPress={() => onAcknowledge('discard-quarantined')}
      >
        Clear this notice
      </Button>
    )
  }
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        disabled={!canContinue}
        onPress={() => onAcknowledge('confirmed')}
      >
        {`Confirmed in ${target} — continue`}
      </Button>
      <span mix={[retryWrap, canContinue ? retryOutline : undefined]}>
        <Button
          size="sm"
          variant="danger"
          disabled={!canContinue}
          onPress={() => onAcknowledge('absent')}
        >
          {`Not posted in ${target} — allow retry`}
        </Button>
      </span>
    </>
  )
}

function computeReconcileBannerFlags(
  checkpoint: MutationCheckpoint,
  reconcileCheck: ReconcileCheckState,
  attested: boolean,
): {
  readonly checking: boolean
  readonly isQuarantined: boolean
  readonly requiresAttestation: boolean
  readonly canContinue: boolean
} {
  const checking = reconcileCheck.phase === 'checking'
  const checkedLive = reconcileCheck.phase === 'checked'
  const isQuarantined = checkpoint.status === 'quarantined' || checkpoint.quarantined === true
  const hasConclusiveCheck =
    checkedLive && (reconcileCheck.verdict === 'confirmed' || reconcileCheck.verdict === 'absent')
  const requiresAttestation = isQuarantined || !hasConclusiveCheck
  const canContinue = !checking && (!requiresAttestation || attested)
  return {
    checking,
    isQuarantined,
    requiresAttestation,
    canContinue,
  }
}

function renderCopySupportBundle(onCopy: () => void): RemixNode {
  return (
    <Button size="sm" variant="ghost" onPress={onCopy}>
      <Icon name="copy" size={13} />
      Copy details for support
    </Button>
  )
}

function renderPendingReconcileBanner(options: {
  readonly onCopySupportBundle: () => void
  readonly spec: StackSpec
  readonly checkpoint: MutationCheckpoint | undefined
  readonly reconcileCheck: ReconcileCheckState
  readonly attested: boolean
  readonly technicalOpen: boolean
  readonly onToggleAttested: (next: boolean) => void
  readonly onToggleTechnical: (open: boolean) => void
  readonly onCheck: () => void
  readonly onAcknowledge: (verdict: MutationReconcileVerdict) => void
}): RemixNode {
  const { spec, checkpoint, reconcileCheck, attested, onToggleAttested, onCheck, onAcknowledge } =
    options
  if (checkpoint === undefined) {
    return null
  }
  const { headline, guidance } = formatReconcileCopy(spec, checkpoint, reconcileCheck)
  const flags = computeReconcileBannerFlags(checkpoint, reconcileCheck, attested)
  const isTagWrite = checkpoint.orchestration.startsWith('tag:')
  const target = isTagWrite ? 'Ignition' : 'JD Edwards'
  let attestLabel: string
  if (flags.isQuarantined) {
    attestLabel = isTagWrite
      ? 'I checked Ignition and the PLC for any pending update before clearing this notice'
      : 'I checked JD Edwards for any pending update before clearing this notice'
  } else {
    attestLabel = isTagWrite
      ? 'I verified in Ignition or at the PLC whether this tag write already landed'
      : 'I verified in JD Edwards whether this update already posted'
  }
  const controls = (
    <div mix={reconcileControls}>
      {flags.requiresAttestation ? (
        <div mix={reconcileAttestRow}>
          <Checkbox
            checked={attested}
            disabled={flags.checking}
            label={attestLabel}
            onChange={(checked) => onToggleAttested(checked)}
          />
          {attested ? null : (
            <span mix={[muted, attestHint]}>Tick the box above to enable confirmation buttons</span>
          )}
        </div>
      ) : null}
      <div mix={[summaryActions, reconcileActions]}>
        {!flags.isQuarantined ? (
          <Button size="sm" variant="primary" disabled={flags.checking} onPress={onCheck}>
            {flags.checking ? `Checking ${target}…` : `Check ${target}`}
          </Button>
        ) : null}
        {renderPendingReconcileVerdictButtons({
          checkpoint,
          canContinue: flags.canContinue,
          onAcknowledge,
        })}
        {renderCopySupportBundle(options.onCopySupportBundle)}
        <details
          open={options.technicalOpen}
          mix={[
            reconcileTechnical,
            on('toggle', (event) => options.onToggleTechnical(event.currentTarget.open)),
          ]}
        >
          <summary>
            <Icon name="chevronRight" size={14} />
            Technical details
          </summary>
          {options.technicalOpen ? (
            <pre>{`Service: ${checkpoint.orchestration}\nSent: ${checkpoint.inputsSummary}\nReply: ${checkpoint.message}`}</pre>
          ) : null}
        </details>
      </div>
    </div>
  )
  return (
    <section aria-label="Reconcile unconfirmed update">
      <Banner tone="warning" headline={headline} guidance={guidance} action={controls} />
    </section>
  )
}

const reconcileControls = css({
  flexBasis: '100%',
  display: 'grid',
  gap: '8px',
  minWidth: 0,
  // A verdict wider than a handheld banner wraps inside its button; only `!important` beats the button's own cascade layer.
  '& button': {
    maxWidth: '100%',
    height: 'auto !important',
    minHeight: `${density.controlHeightSmall} !important`,
    whiteSpace: 'normal !important',
  },
})
const attestHint = css({ fontSize: typeScale.xs })
/** What was sent and what JD Edwards answered, as recorded. Open, it takes its own row under the buttons. */
const reconcileTechnical = css({
  fontSize: typeScale.sm,
  '&[open]': { flexBasis: '100%' },
  '&[open] summary svg': { transform: 'rotate(90deg)' },
  '& summary': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    minHeight: density.controlHeightSmall,
    listStyle: 'none',
    fontWeight: 600,
    color: color.brand,
    cursor: 'pointer',
  },
  '& summary::-webkit-details-marker': { display: 'none' },
  '& summary:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
  '& pre': {
    margin: 0,
    padding: '8px 10px',
    borderRadius: '6px',
    border: `1px solid ${color.border}`,
    background: color.surface,
    color: color.text,
    fontFamily: font.mono,
    fontSize: typeScale.xs,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
})
/** In the touch density scope each reconcile button takes a row of its own, and Copy details for support starts at the left like Technical details. */
const reconcileActions = css({
  '& > *': { flexBasis: density.actionBasis },
  [`${TOUCH_VIEWPORT} & > button:has(+ details)`]: { justifyContent: 'flex-start !important' },
  [`${TOUCH_VIEWPORT} & summary`]: { paddingInline: '8px' },
})
const retryWrap = css({
  display: 'inline-flex',
  maxWidth: '100%',
  borderRadius: density.radiusControl,
  '& > button': { flex: '1 1 auto' },
})
/** The danger cue around the retry button once it can be pressed; a locked one stays quiet. */
const retryOutline = css({ outline: `1px solid ${color.dangerText}` })

const reconcileAttestRow = css({
  display: 'grid',
  gap: '2px',
  minWidth: 0,
  fontSize: typeScale.sm,
  color: color.text,
  paddingInline: '2px',
})

function collectActiveFilterState(
  state: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(state)) {
    if (key.startsWith('__qbe_') || key.startsWith('__search_') || key.startsWith('__filter_')) {
      out[key] = val
    }
  }
  return out
}

interface BannerSafetyState {
  reconcileAttestedId: string | undefined
  reconcileTechnicalOpen: boolean
  confirmDiscardRunId: string | undefined
  orphanAttestedByRunId: Record<string, string | undefined>
  repairOutputByRunId: Record<string, string>
  repairErrorByRunId: Record<string, string | undefined>
  /** The notice last shown, and whether it reports a write the device only queued. */
  shownNotice: ExecutionNotice | undefined
  shownNoticeQueued: boolean
}

/**
 * A write that answers while the host reports the device offline was queued on the device, not
 * confirmed by JD Edwards. Its notice is marked when first shown and stays marked after reconnecting.
 */
function trackQueuedNotice(
  safety: BannerSafetyState,
  spec: StackSpec,
  notice: ExecutionNotice | undefined,
  offline: boolean,
): void {
  if (safety.shownNotice === notice) {
    return
  }
  safety.shownNotice = notice
  safety.shownNoticeQueued =
    offline &&
    notice?.status === 'success' &&
    Object.values(spec.orchestrations).some(
      (binding) =>
        binding.mode === 'mutation' && notice.headline === outcomeHeadline(binding, 'success'),
    )
}

/** A notice's tone and headline. A write the device only queued reads as a warning that says so, never as a success. */
function noticeFace(
  safety: BannerSafetyState,
  notice: ExecutionNotice,
): { readonly tone: Tone; readonly headline: string } {
  if (safety.shownNoticeQueued && safety.shownNotice === notice) {
    return { tone: 'warning', headline: notice.headline.replace(/ succeeded$/, ' queued locally') }
  }
  return { tone: outcomeTone(notice.status), headline: notice.headline }
}

function renderOfflineSnapshotsBanner(
  snapshots: readonly ActiveReadSnapshot[],
  busy: boolean,
  onRefresh: () => void,
): RemixNode {
  const offline = snapshots.filter((entry) => entry.fromOfflineCache)
  if (offline.length === 0) {
    return null
  }
  const now = Date.now()
  const anyStale = offline.some((entry) => entry.stale)
  const details = offline
    .map((entry) => `${entry.label} ${formatSnapshotAsOf(entry.cachedAt, now, entry.ttlSeconds)}`)
    .join(' · ')
  return (
    <section aria-label="Offline read snapshot status" mix={recoveryBox}>
      <Banner
        tone="warning"
        headline={
          anyStale
            ? 'Showing stale offline snapshot — refresh live data before posting'
            : 'Showing cached offline snapshot — live freshness check required to post'
        }
        guidance={details}
      />
      <div mix={summaryActions}>
        <Button size="sm" variant="secondary" disabled={busy} onPress={onRefresh}>
          Refresh live data
        </Button>
      </div>
    </section>
  )
}

function renderSystemHealthBanners(snap: StackSession['snapshot']): RemixNode {
  return (
    <>
      {snap.entitlementDenied !== undefined ? (
        <Banner
          tone="danger"
          headline="Read-only — missing workflow entitlement"
          guidance={snap.entitlementDenied}
        />
      ) : null}
      {!snap.gatewayConnected ? (
        <Banner
          tone="danger"
          headline="Gateway connection lost — mutations disabled"
          guidance="This Ignition HMI station cannot reach the Gateway. Read-only views remain visible, and JD Edwards writes are disabled until connection returns."
        />
      ) : null}
      {snap.badQualityTags.length > 0 ? (
        <Banner
          tone="warning"
          headline="PLC tag quality fault — writes using affected tags are blocked"
          guidance={snap.badQualityTags
            .map((fault) => `${fault.label}: ${fault.quality.toUpperCase()}`)
            .join(' · ')}
        />
      ) : null}
    </>
  )
}

function visibleRuntimeNotice(
  notice: ExecutionNotice | undefined,
  pending: MutationCheckpoint | undefined,
): ExecutionNotice | undefined {
  if (
    pending !== undefined &&
    notice?.status === 'unknown' &&
    notice.headline === `${pending.label} unconfirmed` &&
    notice.guidance === pending.message
  ) {
    return undefined
  }
  return notice
}

function renderNoticeBanner(options: {
  readonly face: ReturnType<typeof noticeFace>
  readonly notice: ExecutionNotice
  readonly handheld: boolean
  readonly onConnectAis: (() => void) | undefined
  readonly onCopySupportBundle: (() => void) | undefined
  readonly onDismiss: () => void
}): RemixNode {
  const { notice, onConnectAis, onCopySupportBundle } = options
  return (
    <div mix={noticeStack}>
      <Banner
        {...options.face}
        guidance={notice.guidance}
        // On a handheld a notice whose only button is Dismiss keeps it beside the headline.
        inlineAction={options.handheld && !onConnectAis && !onCopySupportBundle}
        action={
          <div mix={supportRow}>
            {onConnectAis ? (
              <Button size="sm" variant="secondary" onPress={onConnectAis}>
                Connect AIS
              </Button>
            ) : null}
            {onCopySupportBundle ? renderCopySupportBundle(onCopySupportBundle) : null}
            <Button size="sm" variant="ghost" onPress={options.onDismiss}>
              Dismiss
            </Button>
          </div>
        }
      />
    </div>
  )
}

function renderOfflineQueueBanner(options: {
  readonly entries: readonly OfflineQueueEntry[]
  readonly busy: boolean
  readonly onSync: () => void
  readonly onRetry: (entryId: string) => void
  readonly onDiscard: (entryId: string) => void
}): RemixNode {
  const { entries, busy, onSync, onRetry, onDiscard } = options
  if (entries.length === 0) {
    return null
  }
  const uncertainCount = entries.filter((e) => e.status === 'uncertain').length
  const rejectedCount = entries.filter((e) => e.status === 'rejected').length
  const headline =
    uncertainCount > 0 || rejectedCount > 0
      ? `${entries.length} queued offline update${entries.length === 1 ? '' : 's'} (${uncertainCount} unconfirmed, ${rejectedCount} rejected)`
      : `${entries.length} queued offline update${entries.length === 1 ? '' : 's'} waiting to sync`
  const guidance = entries
    .slice(0, 3)
    .map((entry) => `${entry.label} (${entry.status}): ${entry.inputsSummary}`)
    .join(' · ')
  return (
    <div mix={noticeStack} data-offline-queue-banner="true">
      <Banner
        tone={uncertainCount > 0 || rejectedCount > 0 ? 'warning' : 'info'}
        headline={headline}
        guidance={guidance}
        action={
          <div mix={supportRow}>
            <Button size="sm" variant="primary" disabled={busy} onPress={onSync}>
              Sync queue
            </Button>
            {entries.slice(0, 3).map((entry) => (
              <>
                {entry.status === 'rejected' || entry.status === 'uncertain' ? (
                  <Button
                    key={`retry-${entry.id}`}
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onPress={() => onRetry(entry.id)}
                  >
                    Retry {entry.label}
                  </Button>
                ) : null}
                <Button
                  key={`discard-${entry.id}`}
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onPress={() => onDiscard(entry.id)}
                >
                  Discard {entry.label}
                </Button>
              </>
            ))}
          </div>
        }
      />
    </div>
  )
}

function renderRuntimeBanners(options: {
  readonly spec: StackSpec
  readonly session: StackSession
  readonly safety: BannerSafetyState
  readonly render: () => void
  readonly onCopySupportBundle: () => void
  readonly onConnectAis?: (() => void) | undefined
  readonly viewport: StackRendererProps['viewport']
}): RemixNode {
  const { spec, session, safety, render, onCopySupportBundle, onConnectAis } = options
  const snap = session.snapshot
  const progress = snap.bulkProgress
  const pending = snap.pendingReconcile
  const notice = visibleRuntimeNotice(snap.notice, pending)
  const pendingId = pending !== undefined ? mutationCheckpointTokenKey(pending) : undefined
  const attested = pendingId !== undefined && safety.reconcileAttestedId === pendingId
  return (
    <>
      {renderSystemHealthBanners(snap)}
      {renderOfflineSnapshotsBanner(snap.activeSnapshots, snap.busy, () =>
        session.refreshOfflineSnapshots(),
      )}
      {renderOfflineQueueBanner({
        entries: snap.offlineQueue,
        busy: snap.busy,
        onSync: () => void session.syncOfflineQueue(),
        onRetry: (id) =>
          void session.retryOfflineEntry(id, { expectedEnvelope: snap.executionEnvelope }),
        onDiscard: (id) =>
          void session.discardOfflineEntry(id, { expectedEnvelope: snap.executionEnvelope }),
      })}
      {renderPendingReconcileBanner({
        spec,
        onCopySupportBundle,
        checkpoint: snap.pendingReconcile,
        reconcileCheck: snap.reconcileCheck,
        attested,
        technicalOpen: safety.reconcileTechnicalOpen,
        onToggleAttested: (next) => {
          safety.reconcileAttestedId = next ? pendingId : undefined
          render()
        },
        onToggleTechnical: (open) => {
          safety.reconcileTechnicalOpen = open
          render()
        },
        onCheck: () => {
          const expectedToken =
            pending !== undefined ? mutationCheckpointTokenOf(pending) : undefined
          void session.checkPendingReconcile({
            expectedToken,
            expectedEnvelope: snap.executionEnvelope,
          })
        },
        onAcknowledge: (verdict) => {
          const expectedToken =
            pending !== undefined ? mutationCheckpointTokenOf(pending) : undefined
          if (expectedToken === undefined) {
            return
          }
          void session
            .acknowledgeReconcile({
              verdict,
              expectedToken,
              expectedEnvelope: snap.executionEnvelope,
            })
            .then((unlocked) => {
              if (unlocked) {
                safety.reconcileAttestedId = undefined
                render()
              }
            })
        },
      })}
      {renderRecoveredBulkBanner(snap.recoveredBulk, (verdict) => {
        const expectedToken =
          snap.recoveredBulk !== undefined ? bulkLedgerTokenOf(snap.recoveredBulk) : undefined
        if (expectedToken !== undefined) {
          void session.acknowledgeRecoveredBulk({
            verdict,
            expectedToken,
            expectedEnvelope: snap.executionEnvelope,
          })
        }
      })}
      {renderJournalRunsBanner({
        runs: snap.journalRuns,
        session,
        confirmDiscardRunId: safety.confirmDiscardRunId,
        onRequestDiscard: (runId) => {
          safety.confirmDiscardRunId = runId
          render()
        },
        orphanAttestedByRunId: safety.orphanAttestedByRunId,
        onToggleOrphanAttested: (runId, tokenKey) => {
          safety.orphanAttestedByRunId[runId] = tokenKey
          render()
        },
        repairOutputByRunId: safety.repairOutputByRunId,
        repairErrorByRunId: safety.repairErrorByRunId,
        onRepairValueChange: (runId, nextValue) => {
          safety.repairOutputByRunId[runId] = nextValue
          render()
        },
        onRepairErrorChange: (runId, nextError) => {
          safety.repairErrorByRunId[runId] = nextError
          render()
        },
      })}
      {progress ? (
        <Banner
          tone="info"
          headline={`${progress.label} (${progress.completed} of ${progress.total})`}
          guidance={
            progress.failed > 0
              ? `${progress.succeeded} succeeded, ${progress.failed} failed so far.`
              : `${progress.succeeded} succeeded so far.`
          }
        />
      ) : null}
      {snap.busy && progress === undefined ? (
        <Banner
          tone="info"
          headline="Calling EnterpriseOne…"
          guidance="Waiting for JD Edwards EnterpriseOne to respond."
        />
      ) : null}
      {notice
        ? renderNoticeBanner({
            face: noticeFace(safety, notice),
            notice,
            handheld: options.viewport === 'handheld',
            onConnectAis: notice.actionHint === 'connect-ais' ? onConnectAis : undefined,
            onCopySupportBundle:
              notice.status !== 'success' && !pending ? onCopySupportBundle : undefined,
            onDismiss: () => session.dismissNotice(),
          })
        : null}
      {renderBulkSummaryPanel(
        snap.bulkSummary,
        snap.busy,
        () => session.retryFailedBulkRows(),
        () => session.dismissBulkSummary(),
      )}
    </>
  )
}

function buildDefaultEmailBody(spec: StackSpec, cardTitle: string, session: StackSession): string {
  const snap = session.snapshot
  const lines = [`Stack: ${spec.meta.title}`, `Card: ${cardTitle}`]
  if (snap.notice) {
    lines.push(`Status: ${snap.notice.headline} — ${snap.notice.guidance}`)
  }
  for (const [key, value] of Object.entries(snap.state)) {
    if (!key.startsWith('__') && Array.isArray(value)) {
      lines.push(`${key}: ${value.length} rows`)
    }
  }
  return lines.join('\n')
}

function formatRefreshTime(timestamp: number | undefined): string {
  if (timestamp === undefined) {
    return ''
  }
  const date = new Date(timestamp)
  return date.toTimeString().slice(0, 8)
}

interface RefreshBarConfig {
  readonly seconds: number
  readonly paused: boolean
  readonly lastRefreshedAt: number | undefined
  readonly busy: boolean
  readonly onTogglePause: () => void
  readonly onRefreshNow: () => void
}

function renderRefreshPill(refresh: RefreshBarConfig | undefined): RemixNode {
  if (refresh === undefined) {
    return null
  }
  const updated = formatRefreshTime(refresh.lastRefreshedAt)
  const label = refresh.paused
    ? `Auto-refresh paused (${refresh.seconds}s)`
    : `Auto-refresh ${refresh.seconds}s`
  return (
    <div mix={refreshPill} role="status" aria-live="polite">
      <Icon name="clock" size={13} color={refresh.paused ? color.textSecondary : color.brand} />
      <span mix={refreshLabel}>{label}</span>
      {updated !== '' ? <span mix={[muted, refreshTime]}>{`· ${updated}`}</span> : null}
      <button type="button" mix={[refreshToggleBtn, on('click', refresh.onTogglePause)]}>
        {refresh.paused ? 'Resume' : 'Pause'}
      </button>
      <button
        type="button"
        disabled={refresh.busy}
        aria-label="Refresh card data now"
        mix={[refreshToggleBtn, on('click', refresh.onRefreshNow)]}
      >
        <Icon name="rotate" size={12} />
      </button>
    </div>
  )
}

function renderUtilityBar(options: {
  readonly spec: StackSpec
  readonly busy: boolean
  readonly activityCount: number
  readonly viewport?: 'desktop' | 'handheld' | 'hmi' | undefined
  readonly refresh?: RefreshBarConfig | undefined
  readonly onPrint: () => void
  readonly onOpenEmail: () => void
  /** Absent when a host slot draws the Activity button. */
  readonly onOpenActivity: (() => void) | undefined
}): RemixNode {
  const showPrint = options.spec.meta.printable === true && options.viewport !== 'handheld'
  const showEmail =
    options.spec.meta.emailBinding !== undefined && options.spec.meta.emailBinding.trim() !== ''
  const openActivity = options.activityCount > 0 ? options.onOpenActivity : undefined
  const showRefresh = options.refresh !== undefined
  if (!showPrint && !showEmail && !openActivity && !showRefresh) {
    return null
  }
  return (
    <div mix={utilityBar}>
      {renderRefreshPill(options.refresh)}
      {openActivity ? (
        <Button size="sm" variant="ghost" onPress={openActivity}>
          <Icon name="activity" size={14} />
          {`Activity (${options.activityCount})`}
        </Button>
      ) : null}
      {showPrint ? (
        <Button size="sm" variant="secondary" onPress={options.onPrint}>
          <Icon name="printer" size={14} />
          Print summary
        </Button>
      ) : null}
      {showEmail ? (
        <Button size="sm" variant="secondary" disabled={options.busy} onPress={options.onOpenEmail}>
          <Icon name="mail" size={14} />
          Email summary
        </Button>
      ) : null}
    </div>
  )
}

function renderActivityDrawer(options: {
  readonly open: boolean
  readonly entries: readonly ActivityLogEntry[]
  readonly onCopySupportBundle: () => void
  readonly onClear: () => void
  readonly onClose: () => void
}): RemixNode {
  if (!options.open) {
    return null
  }
  const formatText = () =>
    options.entries
      .map(
        (e) =>
          `[${e.timestamp}] ${e.status.toUpperCase()} ${e.orchestration} (${e.durationMs}ms) ${e.inputsSummary} — ${e.message}`,
      )
      .join('\n')

  return (
    <DetailDrawer
      title="Session activity log"
      subtitle="Recent trace of JD Edwards calls in this session (newest first)."
      onClose={options.onClose}
      footer={
        <>
          <Button
            size="sm"
            variant="secondary"
            disabled={options.entries.length === 0}
            onPress={() => {
              void navigator.clipboard?.writeText(formatText())
            }}
          >
            <Icon name="copy" size={14} />
            Copy log
          </Button>
          <Button size="sm" variant="secondary" onPress={options.onCopySupportBundle}>
            <Icon name="file" size={14} />
            Copy details for support
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={options.entries.length === 0}
            onPress={options.onClear}
          >
            Clear log
          </Button>
        </>
      }
    >
      {options.entries.length === 0 ? (
        <p mix={[muted, cardDesc]}>No JD Edwards calls recorded yet.</p>
      ) : (
        <ul mix={activityList}>
          {options.entries.map((entry) => (
            <li key={entry.id} mix={activityItem}>
              <div mix={activityTop}>
                <strong mix={activityTitle}>{entry.label}</strong>
                <StatusBadge
                  tone={outcomeTone(entry.status)}
                  icon={outcomeIcon(entry.status)}
                  label={outcomeLabel(entry.status)}
                />
              </div>
              <div mix={[muted, activityMeta]}>
                <code mix={activityCode}>{entry.orchestration}</code>
                <span>{`${entry.durationMs}ms · ${entry.timestamp.slice(11, 19)} UTC`}</span>
              </div>
              <div mix={[muted, activityMeta]}>{entry.inputsSummary}</div>
              <p mix={activityMsg}>{entry.message}</p>
            </li>
          ))}
        </ul>
      )}
    </DetailDrawer>
  )
}

function renderEmailModal(options: {
  readonly open: boolean
  readonly recipient: string
  readonly subject: string
  readonly body: string
  readonly busy: boolean
  readonly error: string | undefined
  readonly onRecipient: (value: string) => void
  readonly onSubject: (value: string) => void
  readonly onBody: (value: string) => void
  readonly onCancel: () => void
  readonly onSend: () => void
}): RemixNode {
  if (!options.open) {
    return null
  }
  return (
    <ModalDialog
      title="Email summary"
      onCancel={options.onCancel}
      footer={
        <>
          <Button variant="secondary" onPress={options.onCancel}>
            Cancel
          </Button>
          <Button variant="primary" loading={options.busy} onPress={options.onSend}>
            <Icon name="send" size={14} />
            Send email
          </Button>
        </>
      }
    >
      <div mix={emailForm}>
        <TextField
          id="stack-email-to"
          label="Recipient email"
          hint="For example, operator@company.com."
          value={options.recipient}
          error={options.error}
          onChange={options.onRecipient}
        />
        <TextField
          id="stack-email-subject"
          label="Subject"
          value={options.subject}
          onChange={options.onSubject}
        />
        <TextAreaField
          id="stack-email-body"
          label="Summary message"
          value={options.body}
          rows={5}
          onChange={options.onBody}
        />
      </div>
    </ModalDialog>
  )
}

function renderCardSubtitleRow(
  hasTabs: boolean,
  description: string | undefined,
  utilities: RemixNode,
): RemixNode {
  if (hasTabs) {
    return description ? <p mix={[muted, cardDesc]}>{description}</p> : null
  }
  if (!description && utilities === null) {
    return null
  }
  return (
    <div mix={chromeTopRow}>
      {description ? <p mix={[muted, cardDesc]}>{description}</p> : null}
      {utilities}
    </div>
  )
}

function renderRuntimeChrome(
  spec: StackSpec,
  activeCard: StackSpec['cards'][number],
  session: StackSession,
  refresh: RefreshBarConfig | undefined,
  safety: BannerSafetyState,
  render: () => void,
  onOpenEmail: () => void,
  onOpenActivity: (() => void) | undefined,
  onCopySupportBundle: () => void,
  onConnectAis?: () => void,
  t?: StackTranslator,
  viewport?: 'desktop' | 'handheld' | 'hmi',
): RemixNode {
  const snap = session.snapshot
  const tabs = renderCardTabs(
    spec.meta.navigation === 'stepper' ? spec.cards : tabStripCards(spec, activeCard.id),
    activeCard.id,
    snap.busy,
    spec.meta.navigation,
    (cardId) => session.canNavigateTo(cardId),
    (cardId) => {
      void session.runActions([{ type: 'navigate', cardId }])
    },
    t,
  )
  const utilities = renderUtilityBar({
    spec,
    busy: snap.busy,
    activityCount: snap.activity.length,
    viewport,
    refresh,
    onPrint: () => {
      if (typeof window !== 'undefined' && typeof window.print === 'function') {
        window.print()
      }
    },
    onOpenEmail,
    onOpenActivity,
  })
  const hasTabs = tabs !== null
  let cardDescText = activeCard.description
  if (cardDescText !== undefined && t !== undefined) {
    cardDescText = t(`card.${activeCard.id}.description`, cardDescText)
  }
  return (
    <>
      {hasTabs ? (
        <div mix={chromeTopRow}>
          {tabs}
          {utilities}
        </div>
      ) : null}
      {renderCardSubtitleRow(hasTabs, cardDescText, utilities)}
      {renderRuntimeBanners({
        spec,
        session,
        safety,
        render,
        onCopySupportBundle,
        onConnectAis,
        viewport,
      })}
    </>
  )
}

function resolveUrlSearch(override: string | undefined): string | undefined {
  if (override !== undefined) {
    return override
  }
  return typeof window !== 'undefined' ? window.location.search : undefined
}

function blockHasLoadError(session: StackSession, editor: StackCanvasEditor | undefined): boolean {
  if (editor !== undefined) {
    return editor.previewScenario === 'error'
  }
  const notice = session.snapshot.notice
  return notice?.status === 'failure' || isAttachmentLoadErrorNotice(notice)
}

/** What a confirmed write tells the operator beside its button on an HMI, a handheld or in a drawer: `Writes F4111 · you confirm`. */
function formatWriteCue(spec: StackSpec, actions: readonly StackAction[]): string | undefined {
  for (const action of actions) {
    const writes =
      action.type === 'callOrchestration' && action.confirm === true
        ? (spec.orchestrations?.[action.binding]?.touches?.writes ?? [])
        : []
    if (writes.length > 0) {
      return `Writes ${writes.join(', ')} · you confirm`
    }
  }
  return undefined
}

function createBlockCallbacks(
  session: StackSession,
  spec: StackSpec,
  cardId: string,
  editor: StackCanvasEditor | undefined,
  busy: boolean,
  inspectMode: boolean | undefined,
  onInspectTarget: ((selection: StackSelection) => void) | undefined,
  viewport: 'desktop' | 'handheld' | 'hmi' | undefined,
  localePrefs?: JdeLocalePreferences,
  t?: StackTranslator,
) {
  const reconcilePending = editor === undefined && session.snapshot.pendingReconcile !== undefined
  const isWrite = (actions: readonly StackAction[]) =>
    actions.some((action) => classifyActionEffect(spec, action) === 'mutation')
  return {
    busy: editor === undefined && busy,
    hasLoadError: blockHasLoadError(session, editor),
    isWrite,
    isWriteLocked: (actions: readonly StackAction[]) => reconcilePending && isWrite(actions),
    writeCue: (actions: readonly StackAction[]) =>
      viewport === 'hmi' || viewport === 'handheld' ? formatWriteCue(spec, actions) : undefined,
    specId: spec.meta.id,
    cardId,
    approvals: session.activeApprovals,
    viewport,
    localePrefs,
    t,
    editor,
    inspectMode,
    onInspectTarget,
    fieldErrors: editor === undefined ? session.snapshot.fieldErrors : undefined,
    formErrors: editor === undefined ? session.snapshot.formErrors : undefined,
    bulkOutcomes: editor === undefined ? session.snapshot.bulkSummary?.outcomes : undefined,
    editedTableRows: editor === undefined ? session.snapshot.editedTableRows : undefined,
    dirtyTablePaths: editor === undefined ? session.snapshot.dirtyTablePaths : undefined,
    activeTabs: session.activeScope.activeTabs,
    onSelectTab: (blockId: string, tabKey: string) => session.setActiveTab(blockId, tabKey),
    onSetState: (key: string, value: unknown) => session.setState(key, value),
    onScan: (field: FormFieldSpec, rawText: string) => {
      void session.submitScan(field, rawText)
    },
    onRevertTableEdits: (rowsPath: string) => session.revertTableEdits(rowsPath),
    hasMoreRows: (rowsPath: string) => session.hasMoreRows(rowsPath),
    onLoadMoreRows: (rowsPath: string) => {
      void session.loadMoreRows(rowsPath)
    },
    onLoadNativeAttachments: (
      stateKey: string,
      structure: string,
      keyValues: readonly string[],
    ) => {
      void session.loadNativeAttachments(stateKey, structure, keyValues)
    },
    onAddNativeAttachmentNote: (
      stateKey: string,
      structure: string,
      keyValues: readonly string[],
      text: string,
      draftKey?: string,
    ) => {
      void session.addNativeAttachmentNote(stateKey, structure, keyValues, text, draftKey)
    },
    onPreviewNativeAttachment: (
      stateKey: string,
      structure: string,
      keyValues: readonly string[],
      sequence: number,
      fileName?: string,
    ) => {
      void session.downloadNativeAttachmentFile(stateKey, structure, keyValues, sequence, fileName)
    },
    onClearAttachmentPreview: (stateKey: string) => {
      session.clearAttachmentPreview(stateKey)
    },
    onSetFieldValue: (field: Parameters<StackSession['setFieldValue']>[0], value: unknown) =>
      session.setFieldValue(field, value),
    onRunActions: (
      actions: Parameters<StackSession['runActions']>[0],
      item?: Record<string, unknown>,
    ) => {
      void session.runActions(actions, item)
    },
    onRunFormActions: (
      fields: Parameters<StackSession['runFormActions']>[0],
      actions: Parameters<StackSession['runFormActions']>[1],
      validations?: Parameters<StackSession['runFormActions']>[2],
    ) => session.runFormActions(fields, actions, validations),
    onRunBulkAction: (
      bulk: Parameters<StackSession['runBulkAction']>[0],
      rows: Parameters<StackSession['runBulkAction']>[1],
      onClear?: () => void,
    ) => session.runBulkAction(bulk, rows, onClear),
    onUpdateTableCell: (rowsPath: string, rowIndex: number, columnKey: string, value: unknown) =>
      session.updateTableCell(rowsPath, rowIndex, columnKey, value),
    onBulkUpdateTableCells: (
      rowsPath: string,
      rowIndices: readonly number[],
      columnKey: string,
      value: unknown,
    ) => session.bulkUpdateTableCells(rowsPath, rowIndices, columnKey, value),
    onPasteTableCells: (options: Parameters<StackSession['pasteTableCells']>[0]) =>
      session.pasteTableCells(options),
    onAddTableRow: (rowsPath: string, template?: Parameters<StackSession['addTableRow']>[1]) =>
      session.addTableRow(rowsPath, template),
    onDeleteTableRow: (rowsPath: string, rowIndex: number) =>
      session.deleteTableRow(rowsPath, rowIndex),
    onLookupQuery: (bindingKey: string, queryInput: string, query: string) =>
      session.runLookupQuery(bindingKey, queryInput, query),
    onUploadAttachment: (options: Parameters<StackSession['uploadBinaryAttachment']>[0]) => {
      void session.uploadBinaryAttachment(options)
    },
  }
}

interface EmailDraftState {
  open: boolean
  to: string
  subject: string
  body: string
  error: string | undefined
}

function submitEmailDraft(
  draft: EmailDraftState,
  spec: StackSpec,
  session: StackSession,
  render: () => void,
): void {
  const binding = spec.meta.emailBinding
  if (!draft.to.trim()) {
    draft.error = 'Enter a recipient email address.'
    render()
    return
  }
  if (!binding) {
    return
  }
  draft.error = undefined
  void session
    .sendEmailSummary(binding, {
      Recipient: draft.to.trim(),
      Subject: draft.subject.trim() || spec.meta.title,
      Body: draft.body,
    })
    .then((ok) => {
      if (ok) {
        draft.open = false
        render()
      }
    })
}

/**
 * A drawer that ends in a form, directly or as the last block of its trailing tabs block's active
 * tab, pins that form's buttons in its footer, clear of the scrolling body.
 */
function drawerFooterForm(
  card: StackCard | undefined,
  ctx: EvalContext,
  activeTabs: Readonly<Record<string, string>>,
) {
  let last = card?.blocks.at(-1)
  while (last?.kind === 'tabs' && isVisible(last, ctx)) {
    last = resolveTabsBlockViewModel(last, ctx, activeTabs[last.id]).activePane?.blocks.at(-1)
  }
  return last?.kind === 'form' && last.actions.length > 0 && isVisible(last, ctx) ? last : undefined
}

function renderRuntimeOverlays(options: {
  readonly spec: StackSpec
  readonly session: StackSession
  readonly ctx: EvalContext
  readonly viewport?: 'desktop' | 'handheld' | 'hmi' | undefined
  readonly email: EmailDraftState
  readonly activityOpen: boolean
  readonly offlineNote: string | undefined
  readonly onCloseActivity: () => void
  readonly render: () => void
}): RemixNode {
  const { spec, session, ctx, viewport, email, activityOpen, onCloseActivity, render } = options
  const snap = session.snapshot
  // A pending reconcile banner must never sit behind a drawer, so the drawer hides until it resolves.
  const drawerCard =
    snap.drawerCardId !== undefined && snap.pendingReconcile === undefined
      ? spec.cards.find((c) => c.id === snap.drawerCardId)
      : undefined
  const footerForm = drawerFooterForm(drawerCard, ctx, session.activeScope.activeTabs)
  const drawerCallbacks = {
    ...createBlockCallbacks(
      session,
      spec,
      drawerCard?.id ?? '',
      undefined,
      snap.busy,
      undefined,
      undefined,
      viewport,
      resolveJdeLocalePreferences(ctx.user),
      createStackTranslator(spec, ctx.user.locale),
    ),
    footerFormId: footerForm?.id,
    inDrawer: true,
    // A drawer sits over the page, so its confirmed write names its tables on every viewport.
    writeCue: (actions: readonly StackAction[]) => formatWriteCue(spec, actions),
  }
  return (
    <>
      {drawerCard !== undefined ? (
        <DetailDrawer
          title={createStackTranslator(spec, ctx.user.locale)(
            `card.${drawerCard.id}.title`,
            drawerCard.title,
          )}
          subtitle={
            drawerCard.description
              ? createStackTranslator(spec, ctx.user.locale)(
                  `card.${drawerCard.id}.description`,
                  drawerCard.description,
                )
              : undefined
          }
          onClose={() => session.closeDrawer()}
          footer={footerForm ? renderFormActionRow(footerForm, ctx, drawerCallbacks) : undefined}
        >
          {drawerCard.blocks.map((block) => renderStackBlock(block, ctx, drawerCallbacks))}
        </DetailDrawer>
      ) : null}
      {renderActivityDrawer({
        open: activityOpen,
        entries: snap.activity,
        onCopySupportBundle: () => {
          const report = buildSupportBundle({
            spec,
            user: ctx.user,
            activeCardId: snap.currentCardId,
            activity: snap.activity,
            notice: snap.notice,
            activeFilters: collectActiveFilterState(snap.state),
            boxedSecrets: collectRuntimeSecretBoxes(snap.state),
          })
          void navigator.clipboard?.writeText(report)
        },
        onClear: () => session.clearActivity(),
        onClose: onCloseActivity,
      })}
      {renderConfirmModal(spec, snap.pendingConfirm, ctx, options.offlineNote, () =>
        session.dismissConfirm(),
      )}
      {snap.activePdfPreview !== undefined ? (
        <ModalDialog
          title={`UBE Report PDF: ${snap.activePdfPreview.fileName}`}
          onCancel={() => session.dismissPdfPreview()}
          footer={
            <>
              <a
                download={snap.activePdfPreview.fileName}
                href={snap.activePdfPreview.dataUri}
                mix={pdfDownloadLink}
              >
                Download PDF
              </a>
              <Button size="sm" variant="primary" onPress={() => session.dismissPdfPreview()}>
                Close
              </Button>
            </>
          }
        >
          <div mix={pdfModalBody}>
            <p mix={muted}>
              {`Report ${snap.activePdfPreview.reportName} · Job ${snap.activePdfPreview.jobNumber}`}
            </p>
            <iframe
              title={snap.activePdfPreview.fileName}
              src={snap.activePdfPreview.dataUri}
              mix={pdfIframe}
            />
          </div>
        </ModalDialog>
      ) : null}
      {renderEmailModal({
        open: email.open,
        recipient: email.to,
        subject: email.subject,
        body: email.body,
        busy: snap.busy,
        error: email.error,
        onRecipient: (v) => {
          email.to = v
          email.error = undefined
          render()
        },
        onSubject: (v) => {
          email.subject = v
          render()
        },
        onBody: (v) => {
          email.body = v
          render()
        },
        onCancel: () => {
          email.open = false
          render()
        },
        onSend: () => submitEmailDraft(email, spec, session, render),
      })}
    </>
  )
}

const RUNTIME_SHORTCUTS: readonly { readonly keys: string; readonly label: string }[] = [
  { keys: '/', label: 'Focus table search' },
  { keys: 'r', label: 'Refresh live JD Edwards data' },
  { keys: '↑ / ↓', label: 'Move between clickable table rows' },
  { keys: 'Enter', label: 'Select focused row / open detail' },
  { keys: 'Esc', label: 'Close open drawer or dialog' },
  { keys: '?', label: 'Show or hide keyboard shortcuts' },
]

function renderShortcutsModal(open: boolean, onClose: () => void): RemixNode {
  if (!open) {
    return null
  }
  return (
    <ModalDialog
      title="Keyboard shortcuts"
      onCancel={onClose}
      footer={
        <Button size="sm" variant="primary" onPress={onClose}>
          Close
        </Button>
      }
    >
      <ul mix={shortcutList}>
        {RUNTIME_SHORTCUTS.map((item) => (
          <li key={item.keys} mix={shortcutRow}>
            <kbd mix={shortcutKbd}>{item.keys}</kbd>
            <span>{item.label}</span>
          </li>
        ))}
      </ul>
    </ModalDialog>
  )
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

function attachRunModeHotkeys(options: {
  readonly signal: AbortSignal
  readonly isEditor: () => boolean
  readonly getRootEl: () => HTMLDivElement | undefined
  readonly onRefresh: () => void
  readonly onToggleShortcuts: () => void
  readonly onEscape: () => void
}): void {
  if (typeof window === 'undefined') {
    return
  }
  const handleGlobalShortcut = (event: KeyboardEvent) => {
    if (event.key === '/') {
      const searchEl = options
        .getRootEl()
        ?.querySelector<HTMLInputElement>('input[data-table-search="true"]')
      if (searchEl) {
        event.preventDefault()
        searchEl.focus()
      }
      return
    }
    if (event.key === 'r') {
      event.preventDefault()
      options.onRefresh()
      return
    }
    if (event.key === '?') {
      event.preventDefault()
      options.onToggleShortcuts()
    }
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (options.isEditor() || event.metaKey || event.ctrlKey || event.altKey) {
      return
    }
    if (event.key === 'Escape') {
      if (!hasActiveOverlayLayer()) {
        options.onEscape()
      }
      return
    }
    if (!isEditableKeyboardTarget(event.target)) {
      handleGlobalShortcut(event)
    }
  }
  window.addEventListener('keydown', onKeyDown)
  options.signal.addEventListener('abort', () => window.removeEventListener('keydown', onKeyDown), {
    once: true,
  })
}

function attachUnloadGuard(
  signal: AbortSignal,
  session: StackSession,
  isEditor: () => boolean,
): void {
  if (typeof window === 'undefined') {
    signal.addEventListener('abort', () => session.dispose(), { once: true })
    return
  }
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (isEditor()) {
      return
    }
    const snap = session.snapshot
    if (snap.busy || snap.dirty) {
      event.preventDefault()
    }
  }
  window.addEventListener('beforeunload', onBeforeUnload)
  signal.addEventListener(
    'abort',
    () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      session.dispose()
    },
    { once: true },
  )
}

function resolveEffectiveRoles(
  overrideRoles: readonly string[] | undefined,
  hydratedRoles: readonly string[] | undefined,
  user: EnterpriseOne['user'],
): readonly string[] | undefined {
  if (overrideRoles !== undefined) {
    return overrideRoles
  }
  if (user.roles !== undefined && user.roles.length > 0) {
    return user.roles
  }
  if (hydratedRoles !== undefined) {
    return hydratedRoles
  }
  return user.role ? [user.role] : undefined
}

interface RoleHydrationState {
  roles: readonly string[] | undefined
  key: string
}

function maybeHydrateLiveRoles(options: {
  readonly state: RoleHydrationState
  readonly props: StackRendererProps
  readonly signal: AbortSignal
  readonly queueTask: (fn: () => void) => void
  readonly onHydrated: () => void
}): void {
  const { state, props, signal, queueTask, onHydrated } = options
  const user = props.enterpriseOne.user
  const explicitRoles = user.roles !== undefined && user.roles.length > 0 ? user.roles : undefined
  const roleKey = [
    user.userId,
    user.environment ?? '',
    user.role ?? '',
    explicitRoles?.join(',') ?? '',
    props.spec.meta.id,
  ].join('::')
  if (props.roles !== undefined || explicitRoles !== undefined) {
    state.key = ''
    state.roles = undefined
    return
  }
  if (state.key === roleKey) {
    return
  }
  // Drop stale hydrated roles immediately when identity, environment, or confirmed role changes.
  state.roles = undefined
  if (collectSpecReferencedRoles(props.spec).length === 0) {
    state.key = roleKey
    return
  }
  state.key = roleKey
  queueTask(() => {
    void loadJdeUserRoles(props.enterpriseOne).then((loaded) => {
      if (state.key === roleKey && !signal.aborted) {
        state.roles = loaded.roles
        onHydrated()
      }
    })
  })
}

function focusFirstInvalidControl(rootEl: HTMLDivElement | undefined): void {
  const invalidEl = rootEl?.querySelector<HTMLElement>('[aria-invalid="true"]')
  if (!invalidEl) {
    return
  }
  invalidEl.focus()
  if (typeof invalidEl.scrollIntoView === 'function') {
    invalidEl.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
}

function renderCardBlockList(
  activeCard: StackSpec['cards'][number],
  ctx: EvalContext,
  callbacks: ReturnType<typeof createBlockCallbacks>,
  editor: StackCanvasEditor | undefined,
): RemixNode {
  return (
    <div mix={blockList}>
      {activeCard.blocks.map((block, idx) => (
        <div key={block.id} mix={blockSlotWrap}>
          {renderStackBlock(block, ctx, callbacks)}
          {editor?.onInsertBlockAt && idx < activeCard.blocks.length - 1 ? (
            <div mix={[insertRailRow, on('click', (event) => event.stopPropagation())]}>
              <button
                type="button"
                aria-label={`Insert block after position ${idx + 1}`}
                mix={[
                  insertRailBtn,
                  on('click', () => editor.onInsertBlockAt?.(activeCard.id, idx + 1)),
                ]}
              >
                + Insert block
              </button>
            </div>
          ) : null}
        </div>
      ))}
    </div>
  )
}

function syncRuntimeOnRender(options: {
  readonly props: StackRendererProps
  readonly session: StackSession
  readonly roleHydration: RoleHydrationState
  readonly signal: AbortSignal
  readonly queueTask: (fn: () => void) => void
  readonly notifyState: () => void
  readonly onRender: () => void
}): string | undefined {
  const { props, session, roleHydration, signal, queueTask, notifyState, onRender } = options
  const findings = lintStackSpec(props.spec)
  if (hasLintErrors(findings)) {
    return lintErrorSummary(findings)
  }
  maybeHydrateLiveRoles({
    state: roleHydration,
    props,
    signal,
    queueTask,
    onHydrated: onRender,
  })
  const effectiveRoles = resolveEffectiveRoles(
    props.roles,
    roleHydration.roles,
    props.enterpriseOne.user,
  )
  if (
    session.sync(props.spec, props.enterpriseOne, resolveUrlSearch(props.urlSearch), effectiveRoles)
  ) {
    queueTask(() => {
      notifyState()
      session.startCurrentCard()
    })
  }
  return undefined
}

function hmiTagTone(quality: string): Tone {
  if (quality === 'good') {
    return 'success'
  }
  // A tag with no known quality is a caution, the same as an uncertain one.
  return quality === 'bad' ? 'danger' : 'warning'
}

function renderHmiLiveTagStrip(
  spec: StackSpec,
  viewport: StackRendererProps['viewport'],
  ctx: EvalContext,
): RemixNode {
  if (viewport !== 'hmi') {
    return null
  }
  const declared = Object.entries(spec.tags ?? {})
  if (declared.length === 0) {
    return null
  }
  const tagMap = ctx.tags ?? {}
  return (
    <section aria-label="Live PLC Tags" data-hmi-tag-strip="true" mix={hmiTagStrip}>
      {declared.map(([key, tagSpec]) => {
        const reading = tagMap[key]
        const quality = reading?.quality ?? 'unknown'
        const rawVal = reading?.value
        const displayVal =
          rawVal === null || rawVal === undefined ? '—' : formatDisplayValue(rawVal)
        return (
          <div key={key} data-hmi-tag={key} mix={hmiTagChip}>
            <span mix={hmiTagLabel}>{tagSpec.label}</span>
            <strong mix={hmiTagValue}>{displayVal}</strong>
            <StatusBadge
              icon={quality === 'good' ? 'check' : 'alert'}
              tone={hmiTagTone(quality)}
              label={quality.toUpperCase()}
            />
          </div>
        )
      })}
    </section>
  )
}

function hasVisibleOperatingContext(ctx: HostOperatingContext): boolean {
  return (
    (ctx.branchPlant?.trim() ?? '') !== '' ||
    (ctx.authorizedBranches?.length ?? 0) > 0 ||
    (ctx.workCenter?.trim() ?? '') !== '' ||
    (ctx.employeeId?.trim() ?? '') !== ''
  )
}

function renderOperatingBranchSwitcher(options: {
  readonly branches: NonNullable<HostOperatingContext['authorizedBranches']>
  readonly activeBranch: string
  readonly busy: boolean
  readonly onSwitchBranchPlant: (branchPlant: string) => void
}): RemixNode {
  if (options.branches.length <= 1) {
    return null
  }
  return (
    <div mix={operatingBranchSelect}>
      <SelectField
        id="stack-branch-plant-switcher"
        label="Branch/Plant"
        value={options.activeBranch}
        disabled={options.busy}
        options={options.branches.map((opt) => ({
          value: opt.code.trim(),
          label: opt.label ? `${opt.code.trim()} — ${opt.label}` : opt.code.trim(),
        }))}
        onChange={options.onSwitchBranchPlant}
      />
    </div>
  )
}

function renderContextMetaItem(label: string, value: string): RemixNode {
  if (value === '') {
    return null
  }
  return (
    <span mix={operatingContextItem}>
      <span mix={operatingContextLabel}>{label}</span>
      <strong mix={operatingContextValue}>{value}</strong>
    </span>
  )
}

function renderOperatingContextBar(options: {
  readonly user: EnterpriseOne['user']
  readonly operatingContext: HostOperatingContext
  readonly busy: boolean
  readonly onSwitchBranchPlant: (branchPlant: string) => void
}): RemixNode {
  const { user, operatingContext, busy, onSwitchBranchPlant } = options
  if (!hasVisibleOperatingContext(operatingContext)) {
    return null
  }
  const branches = operatingContext.authorizedBranches ?? []
  const activeBranch = operatingContext.branchPlant?.trim() ?? ''
  const operatorLabel = operatingContext.employeeId?.trim() || user.userId || 'Operator'
  const workCenter = operatingContext.workCenter?.trim() ?? ''
  return (
    <div mix={operatingContextBar} data-e1-operating-context="true">
      <div mix={operatingContextMeta}>
        {renderContextMetaItem('Operator', operatorLabel)}
        {branches.length <= 1 ? renderContextMetaItem('Branch/Plant', activeBranch) : null}
        {renderContextMetaItem('Work Center', workCenter)}
      </div>
      {renderOperatingBranchSwitcher({ branches, activeBranch, busy, onSwitchBranchPlant })}
    </div>
  )
}

function openEmailDraft(
  email: EmailDraftState,
  spec: StackSpec,
  cardTitle: string,
  session: StackSession,
  render: () => void,
): void {
  email.open = true
  email.subject = `${spec.meta.title} — ${cardTitle}`
  email.body = buildDefaultEmailBody(spec, cardTitle, session)
  email.error = undefined
  render()
}

function renderStackBody(options: {
  readonly spec: StackSpec
  readonly activeCard: StackSpec['cards'][number]
  readonly session: StackSession
  readonly ctx: EvalContext
  readonly callbacks: ReturnType<typeof createBlockCallbacks>
  readonly editor: StackCanvasEditor | undefined
  readonly refresh: RefreshBarConfig | undefined
  readonly email: EmailDraftState
  readonly safety: BannerSafetyState
  readonly activityOpen: boolean
  readonly onOpenEmail: () => void
  readonly onOpenActivity: (() => void) | undefined
  readonly onCloseActivity: () => void
  readonly onConnectAis?: (() => void) | undefined
  readonly offlineNote: string | undefined
  readonly onSwitchBranchPlant: (branchPlant: string) => void
  readonly render: () => void
}): RemixNode {
  const {
    spec,
    activeCard,
    session,
    ctx,
    callbacks,
    editor,
    refresh,
    email,
    safety,
    activityOpen,
    onOpenEmail,
    onOpenActivity,
    onCloseActivity,
    onConnectAis,
    offlineNote,
    onSwitchBranchPlant,
    render,
  } = options
  if (editor !== undefined) {
    return renderCardBlockList(activeCard, ctx, callbacks, editor)
  }
  const copySupportBundle = () => {
    const snap = session.snapshot
    const report = buildSupportBundle({
      spec,
      user: ctx.user,
      activeCardId: snap.currentCardId,
      activity: snap.activity,
      notice: snap.notice,
      activeFilters: collectActiveFilterState(snap.state),
      boxedSecrets: collectRuntimeSecretBoxes(snap.state),
    })
    void navigator.clipboard?.writeText(report)
  }
  trackQueuedNotice(safety, spec, session.snapshot.notice, offlineNote !== undefined)
  return (
    <>
      {renderOperatingContextBar({
        user: ctx.user,
        operatingContext: session.snapshot.operatingContext,
        busy: session.snapshot.busy,
        onSwitchBranchPlant,
      })}
      {renderHmiLiveTagStrip(spec, callbacks.viewport, ctx)}
      {renderRuntimeChrome(
        spec,
        activeCard,
        session,
        refresh,
        safety,
        render,
        onOpenEmail,
        onOpenActivity,
        copySupportBundle,
        onConnectAis,
        callbacks.t,
        callbacks.viewport,
      )}
      {renderCardBlockList(activeCard, ctx, callbacks, undefined)}
      {renderStepperFooter(spec, activeCard.id, session.snapshot.busy, (cardId) => {
        void session.runActions([{ type: 'navigate', cardId }])
      })}
      {renderRuntimeOverlays({
        spec,
        session,
        ctx,
        viewport: callbacks.viewport,
        email,
        activityOpen,
        offlineNote,
        onCloseActivity,
        render,
      })}
    </>
  )
}

interface AutoRefreshController {
  paused: boolean
  activeKey: string
  timerId: ReturnType<typeof setInterval> | undefined
}

function resolveRefreshSeconds(card: StackCard, isEditor: boolean, paused: boolean): number {
  if (isEditor || paused || card.refreshSeconds === undefined || card.refreshSeconds < 10) {
    return 0
  }
  return (card.onEnter?.length ?? 0) > 0 ? card.refreshSeconds : 0
}

function syncAutoRefreshTimer(options: {
  readonly ctrl: AutoRefreshController
  readonly specId: string
  readonly card: StackCard
  readonly isEditor: boolean
  readonly session: StackSession
}): void {
  const { ctrl, specId, card, isEditor, session } = options
  const seconds = resolveRefreshSeconds(card, isEditor, ctrl.paused)
  const nextKey = seconds > 0 ? `${specId}:${card.id}:${seconds}` : ''
  if (nextKey === ctrl.activeKey) {
    return
  }
  if (ctrl.timerId !== undefined) {
    clearInterval(ctrl.timerId)
    ctrl.timerId = undefined
  }
  ctrl.activeKey = nextKey
  if (seconds > 0 && typeof setInterval === 'function') {
    ctrl.timerId = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) {
        return
      }
      session.refreshCurrentCard()
    }, seconds * 1000)
  }
}

function buildRefreshBarConfig(options: {
  readonly card: StackCard
  readonly isEditor: boolean
  readonly ctrl: AutoRefreshController
  readonly session: StackSession
  readonly render: () => void
}): RefreshBarConfig | undefined {
  const { card, isEditor, ctrl, session, render } = options
  if (
    isEditor ||
    card.refreshSeconds === undefined ||
    card.refreshSeconds < 10 ||
    (card.onEnter?.length ?? 0) === 0
  ) {
    return undefined
  }
  return {
    seconds: card.refreshSeconds,
    paused: ctrl.paused,
    lastRefreshedAt: session.snapshot.lastRefreshedAt,
    busy: session.snapshot.busy,
    onTogglePause: () => {
      ctrl.paused = !ctrl.paused
      render()
    },
    onRefreshNow: () => {
      session.refreshCurrentCard()
    },
  }
}

function bindStackRendererLifecycle(options: {
  readonly signal: AbortSignal
  readonly session: StackSession
  readonly refreshCtrl: AutoRefreshController
  readonly isEditor: () => boolean
  readonly getRootEl: () => HTMLDivElement | undefined
  readonly onToggleShortcuts: () => void
  readonly onEscape: () => void
}): void {
  attachUnloadGuard(options.signal, options.session, options.isEditor)
  attachRunModeHotkeys({
    signal: options.signal,
    isEditor: options.isEditor,
    getRootEl: options.getRootEl,
    onRefresh: () => {
      if (!options.session.snapshot.busy) {
        options.session.refreshCurrentCard()
      }
    },
    onToggleShortcuts: options.onToggleShortcuts,
    onEscape: options.onEscape,
  })
  options.signal.addEventListener(
    'abort',
    () => {
      if (options.refreshCtrl.timerId !== undefined) {
        clearInterval(options.refreshCtrl.timerId)
        options.refreshCtrl.timerId = undefined
      }
    },
    { once: true },
  )
}

function handleRendererEscape(options: {
  readonly ui: { activityOpen: boolean; shortcutsOpen: boolean }
  readonly session: StackSession
  readonly render: () => void
}): void {
  if (options.ui.shortcutsOpen) {
    options.ui.shortcutsOpen = false
    options.render()
  } else if (options.ui.activityOpen) {
    options.ui.activityOpen = false
    options.render()
  } else if (options.session.snapshot.drawerCardId !== undefined) {
    options.session.closeDrawer()
  }
}

interface RendererEffectsState {
  lastErrorSig: string
  lastSimScanSeq: number
  lastStateOverrideSeq: number
  lastOperatingCtxSig: string
}

function flushRendererPostEffects(options: {
  readonly editor: StackCanvasEditor | undefined
  readonly activeCard: StackCard
  readonly fieldErrors: Readonly<Record<string, string>>
  readonly simulatedScan: StackRendererProps['simulatedScan']
  readonly session: StackSession
  readonly effects: RendererEffectsState
  readonly getRootEl: () => HTMLDivElement | undefined
  readonly queueTask: (fn: () => void) => void
}): void {
  const { editor, activeCard, fieldErrors, simulatedScan, session, effects, getRootEl, queueTask } =
    options
  if (editor !== undefined) {
    effects.lastErrorSig = ''
    return
  }
  if (simulatedScan !== undefined && simulatedScan.seq > effects.lastSimScanSeq) {
    effects.lastSimScanSeq = simulatedScan.seq
    const scanField = findFirstScanFieldInCard(activeCard)
    if (scanField !== undefined) {
      queueTask(() => {
        void session.submitScan(scanField, simulatedScan.value)
      })
    }
  }
  const errorSig = Object.keys(fieldErrors).join('|')
  if (errorSig !== '' && errorSig !== effects.lastErrorSig) {
    effects.lastErrorSig = errorSig
    queueTask(() => focusFirstInvalidControl(getRootEl()))
  } else if (errorSig === '') {
    effects.lastErrorSig = ''
  }
}

function createStateNotifier(
  getProps: () => StackRendererProps,
  session: StackSession,
  openActivity: () => void,
): () => void {
  let lastReportedActivityId = 0
  let slotActivityCount = 0
  return () => {
    const props = getProps()
    const snap = session.snapshot
    props.onStateChange?.({ cardId: snap.currentCardId, state: snap.state })
    if (props.onActivityControl !== undefined && snap.activity.length !== slotActivityCount) {
      slotActivityCount = snap.activity.length
      props.onActivityControl(slotActivityCount, openActivity)
    }
    if (props.onActivity === undefined || snap.activity.length === 0) {
      return
    }
    for (const entry of snap.activity) {
      if (entry.id > lastReportedActivityId) {
        lastReportedActivityId = entry.id
        props.onActivity(entry)
      }
    }
  }
}

function collectCardTablesForPreview(
  blocks: readonly StackBlock[],
  out: Extract<StackBlock, { kind: 'table' }>[],
): void {
  out.push(
    ...collectBlocksInTree(
      blocks,
      (block): block is Extract<StackBlock, { kind: 'table' }> => block.kind === 'table',
    ),
  )
}

function buildEditorPreviewState(
  card: StackCard | undefined,
  baseState: Readonly<Record<string, unknown>>,
  explicitPreviewState: Readonly<Record<string, unknown>> | undefined,
  scenario: CanvasDataScenario | undefined,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...baseState }
  if (card === undefined) {
    return merged
  }
  const tables: Extract<StackBlock, { kind: 'table' }>[] = []
  collectCardTablesForPreview(card.blocks, tables)
  for (const table of tables) {
    if (scenario === 'empty') {
      merged[table.rowsPath] = []
      continue
    }
    const explicitlyProvided =
      explicitPreviewState !== undefined &&
      Object.prototype.hasOwnProperty.call(explicitPreviewState, table.rowsPath)
    if (explicitlyProvided) {
      continue
    }
    if (toRowRecords(merged[table.rowsPath]).length === 0) {
      merged[table.rowsPath] =
        scenario === 'dense'
          ? makeDensePreviewRows(table.columns, 25)
          : makePreviewRows(table.columns)
    }
  }
  return merged
}

function resolveEvalContext(
  props: StackRendererProps,
  session: StackSession,
  activeCard?: StackCard,
): EvalContext {
  if (props.editor !== undefined) {
    return {
      state: buildEditorPreviewState(
        activeCard,
        {
          ...props.spec.initialState,
          ...props.editor.previewState,
        },
        props.editor.previewState,
        props.editor.previewScenario,
      ),
      user: props.enterpriseOne.user,
      roles: props.roles,
      tags: props.tagBridge?.getSnapshot(),
      tagSpecs: props.spec.tags,
      operatingContext: props.operatingContext,
    }
  }
  return session.context()
}

function renderEditorScenarioBanner(scenario: CanvasDataScenario | undefined): RemixNode {
  if (scenario === 'error') {
    return (
      <Banner
        tone="danger"
        headline="Previewing JDE error reply scenario"
        guidance="EnterpriseOne returned a business rule or service error. Operators see a translated summary, raw detail toggle, and Copy details for support."
      />
    )
  }
  if (scenario === 'unknown') {
    return (
      <Banner
        tone="warning"
        headline="Previewing unconfirmed mutation scenario (GuardedReconcileNotice)"
        guidance="Network timed out after submitting a JDE write. Rondo locks automatic retries and prompts the operator to Check JDE before resubmitting."
      />
    )
  }
  return null
}

function applyPendingStateOverride(
  props: StackRendererProps,
  session: StackSession,
  effects: RendererEffectsState,
): void {
  const overrideCmd = props.stateOverrideCommand
  if (overrideCmd !== undefined && overrideCmd.seq > effects.lastStateOverrideSeq) {
    effects.lastStateOverrideSeq = overrideCmd.seq
    session.setState(overrideCmd.key, overrideCmd.value)
  }
}

function createRendererLocalState() {
  return {
    email: { open: false, to: '', subject: '', body: '', error: undefined } as EmailDraftState,
    roleHydration: { roles: undefined, key: '' } as RoleHydrationState,
    refreshCtrl: { paused: false, activeKey: '', timerId: undefined } as AutoRefreshController,
    ui: { activityOpen: false, shortcutsOpen: false },
    safety: {
      reconcileAttestedId: undefined,
      reconcileTechnicalOpen: false,
      confirmDiscardRunId: undefined,
      orphanAttestedByRunId: {},
      repairOutputByRunId: {},
      repairErrorByRunId: {},
      shownNotice: undefined,
      shownNoticeQueued: false,
    } as BannerSafetyState,
    effects: {
      lastErrorSig: '',
      lastSimScanSeq: 0,
      lastStateOverrideSeq: 0,
      lastOperatingCtxSig: '',
    } as RendererEffectsState,
  }
}

function syncRendererBridgesOnRender(options: {
  readonly props: StackRendererProps
  readonly session: StackSession
  readonly effects: RendererEffectsState
  readonly queueTask: (fn: () => void) => void
}): void {
  const { props, session, effects, queueTask } = options
  if (props.tagBridge !== undefined) {
    session.setTagBridge(props.tagBridge)
  }
  if (props.operatingContext !== undefined) {
    const ctxSig = JSON.stringify(props.operatingContext)
    if (ctxSig !== effects.lastOperatingCtxSig) {
      effects.lastOperatingCtxSig = ctxSig
      const branchChanged = session.syncOperatingContext(props.operatingContext)
      if (branchChanged && props.editor === undefined && session.snapshot.activeSpecId !== '') {
        queueTask(() => session.hydrateCurrentBranchScope())
      }
    }
  }
  session.syncGatewayConnected(props.gatewayConnected)
}

function resolveRendererRuntimeEnv(props: StackRendererProps): StackRuntimeEnv {
  const base = props.runtimeEnv ?? defaultStackRuntimeEnv(undefined, props.effectMode)
  if (base.effectMode !== props.effectMode) {
    throw new JdeConfigurationError(
      `StackRenderer effectMode "${props.effectMode}" does not match runtimeEnv.effectMode "${String(base.effectMode)}"; refusing mismatched effect policy.`,
    )
  }
  return base
}

/** Renders and executes a validated declarative StackSpec using only vetted `@tamesystems/rondo-ui` blocks. */
export function StackRenderer(handle: Handle<StackRendererProps>) {
  let notifyState: () => void = () => {}
  const render = () => {
    requestRender(handle)
    notifyState()
  }
  const session = new StackSession(render, resolveRendererRuntimeEnv(handle.props))
  const { email, roleHydration, refreshCtrl, ui, safety, effects } = createRendererLocalState()
  const openActivity = () => {
    ui.activityOpen = true
    render()
  }
  notifyState = createStateNotifier(() => handle.props, session, openActivity)
  let rootEl: HTMLDivElement | undefined
  bindStackRendererLifecycle({
    signal: handle.signal,
    session,
    refreshCtrl,
    isEditor: () => handle.props.editor !== undefined,
    getRootEl: () => rootEl,
    onToggleShortcuts: () => {
      ui.shortcutsOpen = !ui.shortcutsOpen
      render()
    },
    onEscape: () => handleRendererEscape({ ui, session, render }),
  })

  return () => {
    const { spec, enterpriseOne, editor } = handle.props
    syncRendererBridgesOnRender({
      props: handle.props,
      session,
      effects,
      queueTask: (fn) => handle.queueTask(fn),
    })
    if (editor === undefined) {
      applyPendingStateOverride(handle.props, session, effects)
      const lintError = syncRuntimeOnRender({
        props: handle.props,
        session,
        roleHydration,
        signal: handle.signal,
        queueTask: (fn) => handle.queueTask(fn),
        notifyState,
        onRender: render,
      })
      if (lintError !== undefined) {
        return (
          <StateScreen
            icon="alert"
            tone="danger"
            title="This Stack cannot run"
            message={lintError}
          />
        )
      }
    }

    const snap = session.snapshot
    const activeCard =
      spec.cards.find((c) => c.id === (editor?.activeCardId ?? snap.currentCardId)) ?? spec.cards[0]
    if (activeCard === undefined) {
      return null
    }
    syncAutoRefreshTimer({
      ctrl: refreshCtrl,
      specId: spec.meta.id,
      card: activeCard,
      isEditor: editor !== undefined,
      session,
    })
    const refresh = buildRefreshBarConfig({
      card: activeCard,
      isEditor: editor !== undefined,
      ctrl: refreshCtrl,
      session,
      render,
    })
    const ctx = resolveEvalContext(handle.props, session, activeCard)
    const callbacks = createBlockCallbacks(
      session,
      spec,
      activeCard.id,
      editor,
      snap.busy,
      handle.props.inspectMode,
      handle.props.onInspectTarget,
      handle.props.viewport,
      resolveJdeLocalePreferences(enterpriseOne.user),
      editor === undefined ? createStackTranslator(spec, enterpriseOne.user.locale) : undefined,
    )
    flushRendererPostEffects({
      editor,
      activeCard,
      fieldErrors: snap.fieldErrors,
      simulatedScan: handle.props.simulatedScan,
      session,
      effects,
      getRootEl: () => rootEl,
      queueTask: (fn) => handle.queueTask(fn),
    })

    return (
      <div
        data-e1-viewport={handle.props.viewport ?? 'desktop'}
        mix={[
          rendererRoot,
          handle.props.viewport === 'hmi' || handle.props.viewport === 'handheld'
            ? hmiDensityScope
            : undefined,
          ref((el: HTMLDivElement) => {
            rootEl = el
          }),
        ]}
      >
        {editor !== undefined ? renderEditorScenarioBanner(editor.previewScenario) : null}
        {renderStackBody({
          spec,
          activeCard,
          session,
          ctx,
          callbacks,
          editor,
          refresh,
          email,
          safety,
          activityOpen: ui.activityOpen,
          onOpenEmail: () => openEmailDraft(email, spec, activeCard.title, session, render),
          onOpenActivity: handle.props.onActivityControl === undefined ? openActivity : undefined,
          onCloseActivity: () => {
            ui.activityOpen = false
            render()
          },
          onConnectAis: handle.props.onConnectAis,
          offlineNote: handle.props.offlineNote,
          onSwitchBranchPlant: (nextBranch) => {
            if (session.switchBranchPlant(nextBranch)) {
              handle.props.onSwitchBranchPlant?.(nextBranch)
            }
          },
          render,
        })}
        {editor === undefined
          ? renderShortcutsModal(ui.shortcutsOpen, () => {
              ui.shortcutsOpen = false
              render()
            })
          : null}
      </div>
    )
  }
}

const rendererRoot = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  gap: '12px',
  minWidth: 0,
  containerType: 'inline-size',
  // Handheld touch targets: controls that ignore the density tokens still reach 44px.
  '&[data-e1-viewport="handheld"] :is(button, select, input:not([type="checkbox"], [type="radio"]))':
    { minHeight: density.controlHeightSmall },
  // An HMI panel is read at arm's length: labels, hints and controls match the 16px body size,
  // and titles sit one step above it.
  // Each css() class has its own cascade layer, so only `!important` overrides what they set.
  '&[data-e1-viewport="hmi"] :is(label, dt, p, input, select, textarea, button)': {
    fontSize: `${density.bodyFontSize} !important`,
  },
  '&[data-e1-viewport="hmi"] :is(h2, h3)': { fontSize: `${typeScale.lg} !important` },
})
const hmiTagStrip = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
  padding: '8px 10px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
  background: color.surface,
})
const hmiTagChip = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '8px',
  padding: '6px 10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const hmiTagLabel = css({
  fontSize: density.bodyFontSize,
  fontWeight: 600,
  color: color.textSecondary,
})
const hmiTagValue = css({
  fontSize: typeScale.md,
  fontWeight: 700,
  color: color.text,
  fontVariantNumeric: 'tabular-nums',
})
const noticeStack = css({ display: 'grid', gap: '4px' })
const supportRow = css({ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end' })
const chromeTopRow = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  [`${TOUCH_VIEWPORT} &`]: { rowGap: 0 },
  '@media print': { display: 'none' },
})
const utilityBar = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
  marginLeft: 'auto',
  // A 44px touch button on a row of its own lends its inner padding to the gaps around it.
  [`${TOUCH_VIEWPORT} &`]: { marginBlock: '-6px' },
})
const refreshPill = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '3px 8px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  fontSize: typeScale.xs,
  color: color.text,
})
const refreshLabel = css({ fontWeight: 600, color: color.text })
const refreshTime = css({ fontSize: typeScale.xxs, fontVariantNumeric: 'tabular-nums' })
const refreshToggleBtn = css({
  appearance: 'none',
  margin: 0,
  padding: '2px 6px',
  borderRadius: '4px',
  border: 'none',
  background: color.surfaceSubtle,
  color: color.brand,
  font: 'inherit',
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  '&:hover:not(:disabled)': { background: color.brandTint },
  '&:disabled': { opacity: 0.45, cursor: 'not-allowed' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const emailForm = css({ display: 'grid', gap: '10px', minWidth: 0 })
const cardNav = css({
  borderBottom: `1px solid ${color.border}`,
  flex: '1 1 auto',
})
const cardTabs = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '4px',
  marginBottom: '-1px',
})
const cardTabInactive = css({
  appearance: 'none',
  margin: 0,
  padding: '8px 14px',
  border: 'none',
  borderBottom: '2px solid transparent',
  background: 'transparent',
  fontFamily: 'inherit',
  fontSize: typeScale.sm,
  fontWeight: 500,
  color: color.textSecondary,
  cursor: 'pointer',
  transition: 'color 120ms ease, border-color 120ms ease',
  '&:hover:not(:disabled)': {
    color: color.text,
    borderBottomColor: color.borderStrong,
  },
  '&:disabled': { opacity: 0.55, cursor: 'not-allowed' },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-2px' },
})
const cardTabActive = css({
  appearance: 'none',
  margin: 0,
  padding: '8px 14px',
  border: 'none',
  borderBottom: `2px solid ${color.brand}`,
  background: 'transparent',
  fontFamily: 'inherit',
  fontSize: typeScale.sm,
  fontWeight: 600,
  color: color.text,
  cursor: 'default',
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '-2px' },
})
const cardDesc = css({ margin: 0, fontSize: typeScale.sm, lineHeight: 1.45 })
const blockList = css({ display: 'grid', gap: '12px', minWidth: 0 })
/** The objects value moves under its label when it does not fit beside it, and breaks only between entries. */
const confirmTouchesRow = css({
  marginTop: '6px',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'baseline',
  gap: '2px 6px',
  fontSize: typeScale.xs,
  color: color.text,
})
const confirmTouchesEntry = css({ whiteSpace: 'nowrap' })
const confirmFactsGrid = css({
  margin: '10px 0',
  padding: '8px 12px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
  gap: '6px 16px',
  // A phone-width dialog pairs the facts two a row so six of them fit without scrolling.
  '[data-e1-viewport="handheld"] &': {
    margin: '4px 0',
    padding: '6px 10px',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: '4px 12px',
  },
})
const confirmFactRow = css({
  display: 'grid',
  gap: '2px',
  minWidth: 0,
})
const confirmFactLabel = css({
  fontSize: typeScale.xxs,
  color: color.textSecondary,
  fontWeight: 500,
})
const confirmFactValue = css({
  margin: 0,
  fontSize: typeScale.sm,
  fontWeight: 600,
  color: color.text,
  overflowWrap: 'anywhere',
})
const confirmOfflineNote = css({ marginBottom: '10px' })
const confirmCopy = css({
  margin: 0,
  fontSize: density.bodyFontSize,
  color: color.text,
  lineHeight: 1.5,
})
const recoveryBox = css({ display: 'grid', gap: '6px' })
const summaryCard = css({ padding: '12px 14px', display: 'grid', gap: '8px' })
const summaryHeader = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const summaryTitle = css({ fontSize: typeScale.sm, color: color.text })
const summaryActions = css({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' })
const issueList = css({
  margin: 0,
  paddingLeft: '18px',
  display: 'grid',
  gap: '4px',
  fontSize: typeScale.xs,
  color: color.text,
})
const issueItem = css({ lineHeight: 1.4 })
const issueMore = css({ margin: 0, fontSize: typeScale.xs })
const stepperNav = css({ flex: '1 1 auto' })
const stepperList = css({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexWrap: 'wrap',
  gap: '6px',
})
const stepperItem = css({ display: 'flex' })
const stepperBtn = css({
  appearance: 'none',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.textSecondary,
  borderRadius: '999px',
  padding: '5px 12px 5px 6px',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '7px',
  fontFamily: 'inherit',
  fontSize: typeScale.xs,
  fontWeight: 500,
  cursor: 'pointer',
  '&:hover:not(:disabled)': { borderColor: color.borderStrong, color: color.text },
  '&:disabled': { opacity: 0.55, cursor: 'not-allowed' },
})
const stepperBtnActive = css({
  borderColor: color.action,
  color: color.text,
  fontWeight: 600,
  background: color.surfaceSubtle,
})
const stepBadge = css({
  width: '20px',
  height: '20px',
  borderRadius: '50%',
  background: color.border,
  color: color.text,
  fontSize: typeScale.xxs,
  fontWeight: 700,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
})
const stepBadgeActive = css({ background: color.action, color: color.actionText })
const stepBadgeDone = css({ background: color.successTint, color: color.successText })
const stepperFooter = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  paddingTop: '8px',
  borderTop: `1px solid ${color.border}`,
  '@media print': { display: 'none' },
})
const activityList = css({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'grid',
  gap: '8px',
})
const activityItem = css({
  padding: '10px 12px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
  display: 'grid',
  gap: '4px',
})
const activityTop = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const activityTitle = css({ fontSize: typeScale.sm, color: color.text })
const activityMeta = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
  fontSize: typeScale.xxs,
})
const activityCode = css({ fontFamily: font.mono, fontSize: typeScale.xxs })
const activityMsg = css({ margin: 0, fontSize: typeScale.xs, color: color.text, lineHeight: 1.4 })
const guardedTab = css({ opacity: 0.65 })
const blockSlotWrap = css({ display: 'grid', gap: '0px', minWidth: 0 })
const insertRailRow = css({
  position: 'relative',
  height: '12px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  margin: '2px 0 -4px',
  opacity: 0,
  transition: 'opacity 120ms ease',
  '&::before': {
    content: '""',
    position: 'absolute',
    left: 0,
    right: 0,
    top: '50%',
    height: '1px',
    background: color.brand,
    opacity: 0.45,
  },
  '&:hover, &:focus-within': { opacity: 1 },
})
const insertRailBtn = css({
  position: 'relative',
  zIndex: 1,
  appearance: 'none',
  margin: 0,
  padding: '1px 9px',
  borderRadius: '999px',
  border: `1px solid ${color.brand}`,
  background: color.surface,
  color: color.brand,
  font: 'inherit',
  fontSize: typeScale.xxs,
  fontWeight: 600,
  cursor: 'pointer',
  '&:hover': { background: color.brandTint },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const shortcutList = css({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'grid',
  gap: '8px',
})
const shortcutRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '16px',
  fontSize: typeScale.sm,
  color: color.text,
  padding: '4px 0',
  borderBottom: `1px solid ${color.border}`,
})
const shortcutKbd = css({
  display: 'inline-block',
  padding: '2px 7px',
  borderRadius: '4px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surfaceSubtle,
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.text,
})
const pdfModalBody = css({
  display: 'grid',
  gap: '10px',
})
const pdfIframe = css({
  width: '100%',
  height: '420px',
  border: `1px solid ${color.border}`,
  borderRadius: '6px',
  background: color.surface,
})
const pdfDownloadLink = css({
  display: 'inline-flex',
  alignItems: 'center',
  padding: '6px 12px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  color: color.brand,
  fontSize: typeScale.sm,
  fontWeight: 600,
  textDecoration: 'none',
})
const operatingContextBar = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '10px 16px',
  padding: '8px 12px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const operatingContextMeta = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px 16px',
  // In a phone-width dialog a wrapped Role sits tight under Environment and User.
  '[data-e1-viewport="handheld"] dialog &': { gap: '2px 12px' },
})
const operatingContextItem = css({
  display: 'inline-flex',
  alignItems: 'baseline',
  gap: '6px',
  fontSize: typeScale.xs,
  color: color.text,
})
const operatingContextLabel = css({
  color: color.textSecondary,
  fontWeight: 500,
})
const operatingContextValue = css({
  fontFamily: font.mono,
  fontWeight: 600,
  color: color.text,
})
const operatingBranchSelect = css({
  minWidth: '180px',
})
