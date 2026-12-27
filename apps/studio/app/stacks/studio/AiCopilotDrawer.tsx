import { css, on, type Handle, type RemixNode } from 'remix/component'

import {
  AI_COPILOT_PRESETS,
  isAiCopilotProvider,
  requestAiCopilotReply,
  resolveDefaultAiCopilotConfig,
  type AiCopilotConfig,
  type AiCopilotMessage,
  type AiCopilotProvider,
  type AiCopilotReply,
  type DiscoveredOrchestration,
  type ResolvedAiCopilotDefaults,
} from '@tamesystems/rondo-host'
import {
  buildStackCatalogPrompt,
  type CanvasGhostDiffStatus,
  type StackSelection,
  type StackSpec,
} from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  Checkbox,
  color,
  DetailDrawer,
  font,
  Icon,
  ModalDialog,
  muted,
  requestRender,
  SelectField,
  StatusBadge,
  TextAreaField,
  TextField,
  typeScale,
} from '@tamesystems/rondo-ui'

import { redactBusinessValue } from '../causal-debug.ts'
import type { SimulatorCallTrace } from '../RunSimulatorBar.tsx'
import { buildSelectiveProposalSpec } from './copilot-diff.ts'
import { modalHint, promptPre } from './visual-studio-styles.ts'

export interface AiCopilotDrawerProps {
  readonly spec: StackSpec
  readonly selection?: StackSelection | undefined
  readonly discoveredOrchestrations?: readonly DiscoveredOrchestration[] | undefined
  /** Corporate AI policy: when set, restricts usable AI providers fail-closed to this allowlist. */
  readonly allowedProviders?: readonly AiCopilotProvider[] | undefined
  readonly lastFailedTrace?: SimulatorCallTrace | undefined
  readonly ghostPreviewActive?: boolean | undefined
  readonly onPreviewGhostDiff?:
    | ((nextSpec: StackSpec, diff: Readonly<Record<string, CanvasGhostDiffStatus>>) => void)
    | undefined
  readonly onClearGhostDiff?: (() => void) | undefined
  readonly onApplySpec: (nextSpec: StackSpec, label: string) => void
  readonly onInspectInPatchModal: (rawJson: string) => void
  readonly onClose: () => void
  /** Optional transport override for tests or custom enterprise AI proxies. */
  readonly requestReply?: (
    config: AiCopilotConfig,
    messages: readonly AiCopilotMessage[],
  ) => Promise<AiCopilotReply>
}

interface CopilotTurn {
  readonly id: number
  readonly role: 'user' | 'assistant'
  readonly text: string
  readonly jsonProposal?: string | undefined
  readonly applied?: boolean | undefined
}

const PROVIDER_OPTIONS: readonly { readonly value: AiCopilotProvider; readonly label: string }[] = [
  { value: 'openai-compatible', label: AI_COPILOT_PRESETS['openai-compatible'].label },
  { value: 'azure-openai', label: AI_COPILOT_PRESETS['azure-openai'].label },
  { value: 'oci-genai', label: AI_COPILOT_PRESETS['oci-genai'].label },
  { value: 'anthropic', label: AI_COPILOT_PRESETS.anthropic.label },
  { value: 'ollama', label: AI_COPILOT_PRESETS.ollama.label },
]

function buildContextualQuickPrompts(
  spec: StackSpec,
  selection: StackSelection | undefined,
): readonly string[] {
  const cardTitle =
    selection && 'cardId' in selection
      ? spec.cards.find((c) => c.id === selection.cardId)?.title
      : spec.cards[0]?.title
  const scopeLabel = cardTitle ?? spec.meta.title
  return [
    `Add a status filter and summary KPI card to "${scopeLabel}"`,
    `Review "${spec.meta.title}" for missing JDE validation rules or empty-state messages`,
    'Add a read-only F41021 lookup for item availability',
  ]
}

const SETTINGS_KEY = 'e1-stacks.copilot.prefs.v1'
// Mirrors buildCopilotMessages: keep the two in step when the payload changes.
const PRIVACY_LINE =
  "Sends your request, recent chat, and this app's title, card and selection IDs, service names and field names to your AI provider. Values from failed JD Edwards calls are redacted first."

function pickNonEmptyString(candidate: unknown, fallback: string): string {
  return typeof candidate === 'string' && candidate !== '' ? candidate : fallback
}

function loadSavedProviderPrefs(
  defaults: ResolvedAiCopilotDefaults,
): Omit<AiCopilotConfig, 'apiKey'> {
  if (defaults.lockEndpoint) {
    return defaults.config
  }
  const fallback = defaults.config
  try {
    const raw = sessionStorage.getItem(SETTINGS_KEY)
    if (!raw) {
      return fallback
    }
    const parsed = JSON.parse(raw) as Partial<AiCopilotConfig>
    const provider =
      typeof parsed.provider === 'string' && isAiCopilotProvider(parsed.provider)
        ? parsed.provider
        : fallback.provider
    const preset = AI_COPILOT_PRESETS[provider]
    const apiVersion = pickNonEmptyString(parsed.apiVersion, fallback.apiVersion ?? '')
    return {
      provider,
      baseUrl: pickNonEmptyString(parsed.baseUrl, preset.defaultBaseUrl),
      model: pickNonEmptyString(parsed.model, preset.defaultModel),
      ...(apiVersion !== '' ? { apiVersion } : {}),
    }
  } catch {
    return fallback
  }
}

function saveProviderPrefs(prefs: Omit<AiCopilotConfig, 'apiKey'>): void {
  try {
    sessionStorage.setItem(SETTINGS_KEY, JSON.stringify(prefs))
  } catch {
    // Ignore storage failures in private browsing or restricted iframes.
  }
}

export interface CopilotContextOptions {
  readonly selection?: StackSelection | undefined
  readonly discoveredOrchestrations?: readonly DiscoveredOrchestration[] | undefined
  readonly lastFailedTrace?: SimulatorCallTrace | undefined
}

/** Validates whether an AI provider is permitted under the corporate `allowedProviders` policy. */
export function isCopilotProviderAllowed(
  provider: AiCopilotProvider,
  allowedProviders?: readonly AiCopilotProvider[],
): boolean {
  if (allowedProviders === undefined || allowedProviders.length === 0) {
    return true
  }
  return allowedProviders.includes(provider)
}

function cardDisplayName(spec: StackSpec, cardId: string): string {
  return spec.cards.find((c) => c.id === cardId)?.title ?? cardId
}

function formatSelectionScopeBadge(
  selection: StackSelection | undefined,
  spec: StackSpec,
): string | undefined {
  if (!selection) {
    return undefined
  }
  switch (selection.kind) {
    case 'stack':
      return `App: ${spec.meta.title}`
    case 'card':
      return `Card: ${cardDisplayName(spec, selection.cardId)}`
    case 'block':
      return `Block on ${cardDisplayName(spec, selection.cardId)}`
    case 'field':
      return `Field on ${cardDisplayName(spec, selection.cardId)}`
    case 'column':
      return `Column ${selection.columnKey}`
    case 'action':
      return `Button on ${cardDisplayName(spec, selection.cardId)}`
    case 'orchestration':
      return `Service: ${spec.orchestrations[selection.key]?.label ?? selection.key}`
    case 'script':
      return `Script: ${selection.scriptId}`
  }
}

function summarizeSelectionForCopilot(selection: StackSelection | undefined): string | undefined {
  if (!selection) {
    return undefined
  }
  switch (selection.kind) {
    case 'stack':
      return 'Selected scope: App settings & targets'
    case 'card':
      return `Selected scope: Card "${selection.cardId}"`
    case 'block':
      return `Selected scope: Block "${selection.blockId}" on card "${selection.cardId}"`
    case 'field':
      return `Selected scope: Form field "${selection.fieldId}" in form "${selection.formId}" on card "${selection.cardId}"`
    case 'column':
      return `Selected scope: Table column "${selection.columnKey}" in table "${selection.tableId}" on card "${selection.cardId}"`
    case 'action':
      return `Selected scope: Action button "${selection.buttonId}" in block "${selection.blockId}" on card "${selection.cardId}"`
    case 'orchestration':
      return `Selected scope: Orchestration binding "${selection.key}"`
    case 'script':
      return `Selected scope: Script "${selection.scriptId}"`
  }
}

function summarizeContractsForCopilot(spec: StackSpec): string {
  const lines = Object.entries(spec.orchestrations).map(([key, b]) => {
    const ins = (b.declaredInputs ?? []).map((i) => i.name).join(', ')
    const outs = (b.declaredOutputs ?? []).map((o) => o.name).join(', ')
    return `- ${key} (${b.name}, ${b.mode}): inputs=[${ins}] outputs=[${outs}]`
  })
  return lines.length > 0 ? `Binding contracts (metadata only):\n${lines.join('\n')}` : ''
}

function summarizeRedactedTraceForCopilot(trace: SimulatorCallTrace | undefined): string {
  if (!trace) {
    return ''
  }
  const redacted = {
    orchestration: trace.orchestration,
    mode: trace.mode,
    status: trace.status,
    durationMs: trace.durationMs,
    inputs: redactBusinessValue(trace.inputs),
    reply: trace.reply !== undefined ? redactBusinessValue(trace.reply) : undefined,
    errorMessage: trace.errorMessage ? 'Redacted runtime error' : undefined,
  }
  return `Last failed JDE call (business values redacted):\n${JSON.stringify(redacted, null, 2)}`
}

function summarizeDiscoveredForCopilot(
  discovered: readonly DiscoveredOrchestration[] | undefined,
): string {
  if (!discovered || discovered.length === 0) {
    return ''
  }
  const lines = discovered.slice(0, 40).map((orch) => {
    const ins = orch.inputs.map((i) => i.name).join(', ')
    const desc = orch.description ? ` — ${orch.description}` : ''
    return `- ${orch.name} (inputs=[${ins}])${desc}`
  })
  return `Discovered EnterpriseOne orchestrations available on this server:\n${lines.join('\n')}`
}

/** Builds the system + chat message payload grounded in the current StackSpec, active selection, discovered JDE orchestrations, contracts, and redacted failure trace. */
export function buildCopilotMessages(
  spec: StackSpec,
  turns: readonly CopilotTurn[],
  prompt: string,
  context?: CopilotContextOptions,
): readonly AiCopilotMessage[] {
  const extraParts = [
    summarizeSelectionForCopilot(context?.selection),
    summarizeContractsForCopilot(spec),
    summarizeDiscoveredForCopilot(context?.discoveredOrchestrations),
    summarizeRedactedTraceForCopilot(context?.lastFailedTrace),
  ].filter((part): part is string => Boolean(part))
  const contextSuffix = extraParts.length > 0 ? `\n\n${extraParts.join('\n\n')}` : ''
  const systemPrompt = `${buildStackCatalogPrompt({ currentSpec: spec })}${contextSuffix}\n\nRespond briefly in plain language and include a single fenced \`\`\`json\`\`\` block containing a valid StackPatch[] array (preferred) or complete StackSpec.`
  return [
    { role: 'system', content: systemPrompt },
    ...turns.slice(-8).map((t) => ({ role: t.role, content: t.text })),
    { role: 'user', content: prompt },
  ]
}

function renderProposalChanges(options: {
  readonly turnId: number
  readonly proposal: ReturnType<typeof buildSelectiveProposalSpec>
  readonly onToggleOp: (opIndex: number) => void
}): RemixNode {
  const { turnId, proposal, onToggleOp } = options
  if (!proposal.ok) {
    return <p mix={errorText}>{proposal.error ?? 'Could not validate proposed JSON.'}</p>
  }
  if (!proposal.selectiveSupported) {
    return (
      <ul mix={changeList}>
        {proposal.items.slice(0, 5).map((item) => (
          <li key={item.index}>{item.label}</li>
        ))}
      </ul>
    )
  }
  return (
    <div mix={selectiveChangeList}>
      {proposal.items.map((item) => (
        <Checkbox
          key={item.index}
          id={`copilot-op-${turnId}-${item.index}`}
          label={item.label}
          checked={item.accepted}
          onChange={() => onToggleOp(item.index)}
        />
      ))}
    </div>
  )
}

function formatProposalApplyLabel(proposal: ReturnType<typeof buildSelectiveProposalSpec>): string {
  const acceptedCount = proposal.items.filter((i) => i.accepted).length
  if (proposal.selectiveSupported && acceptedCount < proposal.items.length) {
    return `Apply selected (${acceptedCount}/${proposal.items.length})`
  }
  return 'Apply changes'
}

function renderProposalCard(options: {
  readonly turn: CopilotTurn
  readonly spec: StackSpec
  readonly rejectedIndices: ReadonlySet<number>
  readonly isPreviewing: boolean
  readonly onToggleOp: (opIndex: number) => void
  readonly onTogglePreview: (
    nextSpec: StackSpec,
    diff: Readonly<Record<string, CanvasGhostDiffStatus>>,
  ) => void
  readonly onApply: (nextSpec: StackSpec) => void
  readonly onInspect: (rawJson: string) => void
}): RemixNode {
  const rawJson = options.turn.jsonProposal
  if (rawJson === undefined) {
    return null
  }
  if (options.turn.applied === true) {
    return (
      <div mix={proposalCard}>
        <div mix={proposalHead}>
          <strong mix={proposalTitle}>Suggested changes</strong>
          <StatusBadge tone="success" icon="check" label="Applied" />
        </div>
        <div mix={proposalActions}>
          <Button size="sm" variant="primary" disabled>
            <Icon name="check" size={13} />
            Applied
          </Button>
          <Button size="sm" variant="secondary" onPress={() => options.onInspect(rawJson)}>
            Review changes
          </Button>
        </div>
      </div>
    )
  }
  const proposal = buildSelectiveProposalSpec(options.spec, rawJson, options.rejectedIndices)
  const cleanPass = proposal.ok && proposal.afterErrors === 0
  const badgeLabel = proposal.ok
    ? `${proposal.afterErrors} ${proposal.afterErrors === 1 ? 'error' : 'errors'}`
    : 'Cannot apply changes'
  const nextSpec = proposal.nextSpec
  const applyLabel = formatProposalApplyLabel(proposal)
  return (
    <div mix={proposalCard}>
      <div mix={proposalHead}>
        <strong mix={proposalTitle}>Suggested changes</strong>
        <StatusBadge
          tone={cleanPass ? 'success' : 'warning'}
          icon={cleanPass ? 'check' : 'alert'}
          label={badgeLabel}
        />
      </div>
      {renderProposalChanges({
        turnId: options.turn.id,
        proposal,
        onToggleOp: options.onToggleOp,
      })}
      <div mix={proposalActions}>
        <Button
          size="sm"
          variant="primary"
          disabled={nextSpec === undefined}
          onPress={() => {
            if (nextSpec !== undefined) {
              options.onApply(nextSpec)
            }
          }}
        >
          <Icon name="check" size={13} />
          {applyLabel}
        </Button>
        {nextSpec !== undefined ? (
          <Button
            size="sm"
            variant={options.isPreviewing ? 'primary' : 'secondary'}
            onPress={() => options.onTogglePreview(nextSpec, proposal.ghostDiff)}
          >
            <Icon name="search" size={12} />
            {options.isPreviewing ? 'Hide canvas diff' : 'Preview on canvas'}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onPress={() => options.onInspect(rawJson)}>
          Review changes
        </Button>
      </div>
    </div>
  )
}

function resolveSettingsToggleLabel(open: boolean, needsKey: boolean): string {
  if (open) {
    return 'Hide settings'
  }
  return needsKey ? 'Configure key' : 'AI Settings'
}

function renderSettingsHeader(options: {
  readonly open: boolean
  readonly managed: boolean
  readonly modelLabel: string
  readonly needsKey: boolean
  readonly onToggle: () => void
}): RemixNode {
  return (
    <div mix={settingsHead}>
      <div mix={settingsHeadLeft}>
        <span mix={settingsLabel}>
          {`${options.managed ? 'Corporate gateway · ' : ''}${options.modelLabel}`}
        </span>
        <StatusBadge
          tone={options.needsKey ? 'warning' : 'success'}
          icon={options.needsKey ? 'alert' : 'check'}
          label={options.needsKey ? 'API key required' : 'Ready'}
        />
      </div>
      <Button
        size="sm"
        variant={options.needsKey && !options.open ? 'secondary' : 'ghost'}
        onPress={options.onToggle}
      >
        <Icon name="sliders" size={12} />
        {resolveSettingsToggleLabel(options.open, options.needsKey)}
      </Button>
    </div>
  )
}

function renderSettingsSection(options: {
  readonly open: boolean
  readonly config: AiCopilotConfig
  readonly managed: boolean
  readonly lockEndpoint: boolean
  readonly onToggle: () => void
  readonly onChangeProvider: (provider: AiCopilotProvider) => void
  readonly onChangeField: (patch: Partial<AiCopilotConfig>) => void
}): RemixNode {
  const preset = AI_COPILOT_PRESETS[options.config.provider]
  const needsKey = preset.requiresKey && (options.config.apiKey ?? '').trim() === ''
  return (
    <div mix={settingsCard}>
      {renderSettingsHeader({
        open: options.open,
        managed: options.managed,
        modelLabel: options.config.model || preset.defaultModel,
        needsKey,
        onToggle: options.onToggle,
      })}
      {options.open ? (
        <div mix={settingsGrid}>
          <SelectField
            id="copilot-provider"
            label="AI Provider"
            value={options.config.provider}
            disabled={options.lockEndpoint}
            options={PROVIDER_OPTIONS}
            onChange={(val) => {
              if (isAiCopilotProvider(val)) {
                options.onChangeProvider(val)
              }
            }}
          />
          <TextField
            id="copilot-base-url"
            label="API Base URL"
            value={options.config.baseUrl}
            disabled={options.lockEndpoint}
            placeholder={preset.defaultBaseUrl}
            hint={
              options.lockEndpoint
                ? 'Locked to your approved corporate LLM gateway by build policy.'
                : undefined
            }
            onChange={(v) => options.onChangeField({ baseUrl: v })}
          />
          <TextField
            id="copilot-model"
            label={
              options.config.provider === 'azure-openai' ? 'Deployment / Model ID' : 'Model ID'
            }
            value={options.config.model}
            disabled={options.lockEndpoint}
            placeholder={preset.defaultModel}
            onChange={(v) => options.onChangeField({ model: v })}
          />
          {preset.requiresKey ? (
            <TextField
              id="copilot-api-key"
              type="password"
              label="API Key (session memory only)"
              value={options.config.apiKey ?? ''}
              placeholder="sk-… or enterprise gateway token"
              hint="Never saved to disk, the app JSON, or exported packages."
              onChange={(v) => options.onChangeField({ apiKey: v })}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function renderCopilotBody(options: {
  readonly turns: readonly CopilotTurn[]
  readonly spec: StackSpec
  readonly selection: StackSelection | undefined
  readonly needsKey: boolean
  readonly copiedQuickPrompt: string | undefined
  readonly rejectedByTurn: ReadonlyMap<number, ReadonlySet<number>>
  readonly previewTurnId: number | undefined
  readonly onSelectQuickPrompt: (prompt: string) => void
  readonly onToggleOp: (turnId: number, opIndex: number) => void
  readonly onTogglePreview: (
    turnId: number,
    nextSpec: StackSpec,
    diff: Readonly<Record<string, CanvasGhostDiffStatus>>,
  ) => void
  readonly onApplyTurn: (turnId: number, nextSpec: StackSpec) => void
  readonly onInspect: (rawJson: string) => void
}): RemixNode {
  if (options.turns.length === 0) {
    return (
      <div mix={emptyBox}>
        <p mix={[muted, emptyCopy]}>
          Ask Co-Pilot to add cards, scan rules or lookups. Studio checks each suggestion.
        </p>
        {options.copiedQuickPrompt ? (
          <Banner
            tone="success"
            headline="Prompt copied to clipboard"
            guidance={`Paste the prompt into your AI tool for "${options.copiedQuickPrompt}", then select Paste changes below.`}
          />
        ) : null}
        <div mix={chipList}>
          {buildContextualQuickPrompts(options.spec, options.selection).map((q) => (
            <button
              key={q}
              type="button"
              mix={[
                quickChip,
                options.needsKey ? quickChipKeyless : undefined,
                on('click', () => options.onSelectQuickPrompt(q)),
              ]}
            >
              <span>{q}</span>
              {options.needsKey ? <span mix={quickChipTag}>Copy</span> : null}
            </button>
          ))}
        </div>
      </div>
    )
  }
  return (
    <div mix={transcriptList}>
      {options.turns.map((turn) => (
        <div key={turn.id} mix={[turnBubble, turn.role === 'user' ? userBubble : assistantBubble]}>
          <span mix={turnRole}>{turn.role === 'user' ? 'You' : 'Co-Pilot'}</span>
          <p mix={turnText}>{turn.text}</p>
          {turn.role === 'assistant'
            ? renderProposalCard({
                turn,
                spec: options.spec,
                rejectedIndices: options.rejectedByTurn.get(turn.id) ?? new Set<number>(),
                isPreviewing: options.previewTurnId === turn.id,
                onToggleOp: (opIndex) => options.onToggleOp(turn.id, opIndex),
                onTogglePreview: (nextSpec, diff) =>
                  options.onTogglePreview(turn.id, nextSpec, diff),
                onApply: (nextSpec) => options.onApplyTurn(turn.id, nextSpec),
                onInspect: options.onInspect,
              })
            : null}
        </div>
      ))}
    </div>
  )
}

function resolveComposerHint(config: AiCopilotConfig): string {
  const needsKey =
    AI_COPILOT_PRESETS[config.provider].requiresKey && (config.apiKey ?? '').trim() === ''
  return needsKey ? 'Configure a key above to send' : 'Type a request or pick a suggestion above'
}

function renderKeylessHandoffCard(options: {
  readonly copiedBasePrompt: boolean
  readonly onCopyCatalogPrompt: () => void
  readonly onOpenApplyPatch: () => void
}): RemixNode {
  return (
    <div mix={keylessCard}>
      <div mix={keylessText}>
        <strong mix={proposalTitle}>No API key? Use another AI tool</strong>
        <span mix={[muted, composerHint]}>
          Copy the prompt into your AI tool, then paste the AI's reply here.
        </span>
      </div>
      <div mix={proposalActions}>
        <Button size="sm" variant="secondary" onPress={options.onCopyCatalogPrompt}>
          <Icon name={options.copiedBasePrompt ? 'check' : 'copy'} size={13} />
          {options.copiedBasePrompt ? 'Copied prompt' : 'Copy prompt'}
        </Button>
        <Button size="sm" variant="secondary" onPress={options.onOpenApplyPatch}>
          <Icon name="code" size={13} />
          Paste changes
        </Button>
      </div>
    </div>
  )
}

function renderCopilotComposer(options: {
  readonly draft: string
  readonly busy: boolean
  readonly hasTurns: boolean
  readonly config: AiCopilotConfig
  readonly onChangeDraft: (val: string) => void
  readonly onClear: () => void
  readonly onSend: () => void
}): RemixNode {
  return (
    <div mix={composerBox}>
      <TextAreaField
        id="copilot-prompt-input"
        label="Ask Co-Pilot"
        rows={3}
        value={options.draft}
        placeholder="Describe a screen, field, scan rule, or JDE table query to add…"
        onChange={options.onChangeDraft}
      />
      <div mix={composerActions}>
        {options.draft.trim() === '' && !options.busy ? (
          <span mix={composerHint}>{resolveComposerHint(options.config)}</span>
        ) : null}
        {options.hasTurns ? (
          <Button size="sm" variant="ghost" disabled={options.busy} onPress={options.onClear}>
            Clear chat
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="primary"
          disabled={options.busy || options.draft.trim() === ''}
          onPress={options.onSend}
        >
          <Icon name="sparkles" size={13} />
          {options.busy ? 'Thinking…' : 'Send prompt'}
        </Button>
      </div>
    </div>
  )
}

/** Integrated BYO-LLM AI Co-Pilot sidebar grounded in `buildStackCatalogPrompt`. */
// In-memory only for the current browser tab so closing/reopening preserves the API key.
let sessionCopilotApiKey = ''

function readEnvCopilotDefaults(): ResolvedAiCopilotDefaults {
  // Read ONLY explicit non-secret corporate gateway VITE_AI_COPILOT_* keys statically so Vite
  // never inlines the full `import.meta.env` object (e.g. dev proxy sentinels) into prod bundles.
  return resolveDefaultAiCopilotConfig({
    VITE_AI_COPILOT_PROVIDER: import.meta.env.VITE_AI_COPILOT_PROVIDER,
    VITE_AI_COPILOT_BASE_URL: import.meta.env.VITE_AI_COPILOT_BASE_URL,
    VITE_AI_COPILOT_MODEL: import.meta.env.VITE_AI_COPILOT_MODEL,
    VITE_AI_COPILOT_API_VERSION: import.meta.env.VITE_AI_COPILOT_API_VERSION,
    VITE_AI_COPILOT_LOCK_ENDPOINT: import.meta.env.VITE_AI_COPILOT_LOCK_ENDPOINT,
  })
}

function copyPromptToClipboard(text: string): void {
  void navigator.clipboard?.writeText(text).catch(() => undefined)
}

function renderCopilotScopeStrip(options: {
  readonly spec: StackSpec
  readonly selection: StackSelection | undefined
  readonly lastFailedTrace: SimulatorCallTrace | undefined
  readonly busy: boolean
  readonly onExplainFailure: (orchestration: string) => void
}) {
  const { spec, selection, lastFailedTrace, busy, onExplainFailure } = options
  if (!selection && !lastFailedTrace) {
    return null
  }
  return (
    <div mix={scopeStrip} data-copilot-scope="true">
      {selection ? (
        <StatusBadge
          tone="info"
          icon="info"
          label={formatSelectionScopeBadge(selection, spec) ?? 'App scope'}
        />
      ) : null}
      {lastFailedTrace ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onPress={() => onExplainFailure(lastFailedTrace.orchestration)}
        >
          <Icon name="sparkles" size={12} />
          Explain &amp; fix last error
        </Button>
      ) : null}
    </div>
  )
}

function applyCopilotConfigPatch(
  current: AiCopilotConfig,
  patch: Partial<AiCopilotConfig>,
): AiCopilotConfig {
  const next: AiCopilotConfig = { ...current, ...patch }
  if (patch.apiKey !== undefined) {
    sessionCopilotApiKey = patch.apiKey
  }
  saveProviderPrefs({
    provider: next.provider,
    baseUrl: next.baseUrl,
    model: next.model,
    apiVersion: next.apiVersion,
  })
  return next
}

interface CopilotDrawerState {
  config: AiCopilotConfig
  settingsOpen: boolean
  turns: CopilotTurn[]
  draft: string
  busy: boolean
  error: string | undefined
  copiedQuickPrompt: string | undefined
  copiedBasePrompt: boolean
  nextSeq: number
  readonly rejectedByTurn: Map<number, Set<number>>
  previewTurnId: number | undefined
}

function toggleRejectedOpIndex(
  map: Map<number, Set<number>>,
  turnId: number,
  opIndex: number,
): void {
  const set = new Set(map.get(turnId) ?? [])
  if (set.has(opIndex)) {
    set.delete(opIndex)
  } else {
    set.add(opIndex)
  }
  map.set(turnId, set)
}

function createInitialCopilotState(initial: Omit<AiCopilotConfig, 'apiKey'>): CopilotDrawerState {
  return {
    config: { ...initial, apiKey: sessionCopilotApiKey },
    settingsOpen: false,
    turns: [],
    draft: '',
    busy: false,
    error: undefined,
    copiedQuickPrompt: undefined,
    copiedBasePrompt: false,
    nextSeq: 1,
    rejectedByTurn: new Map(),
    previewTurnId: undefined,
  }
}

function renderCopilotDrawerContent(options: {
  readonly st: CopilotDrawerState
  readonly props: AiCopilotDrawerProps
  readonly envDefaults: ResolvedAiCopilotDefaults
  readonly updateConfig: (patch: Partial<AiCopilotConfig>) => void
  readonly sendPrompt: (text: string) => void
  readonly rerender: () => void
}): RemixNode {
  const { st, props, envDefaults, updateConfig, sendPrompt, rerender } = options
  const needsKey =
    AI_COPILOT_PRESETS[st.config.provider].requiresKey && (st.config.apiKey ?? '').trim() === ''
  return (
    <div mix={drawerGrid}>
      {renderCopilotScopeStrip({
        spec: props.spec,
        selection: props.selection,
        lastFailedTrace: props.lastFailedTrace,
        busy: st.busy,
        onExplainFailure: (orchestration) =>
          sendPrompt(
            `Explain why "${orchestration}" failed and propose a minimal StackPatch to fix the binding or validation.`,
          ),
      })}
      {renderSettingsSection({
        open: st.settingsOpen,
        config: st.config,
        managed: envDefaults.managed,
        lockEndpoint: envDefaults.lockEndpoint,
        onToggle: () => {
          st.settingsOpen = !st.settingsOpen
          rerender()
        },
        onChangeProvider: (provider) => {
          const preset = AI_COPILOT_PRESETS[provider]
          updateConfig({ provider, baseUrl: preset.defaultBaseUrl, model: preset.defaultModel })
        },
        onChangeField: updateConfig,
      })}
      {st.error ? <Banner tone="danger" headline="Co-Pilot error" guidance={st.error} /> : null}
      {renderCopilotBody({
        turns: st.turns,
        spec: props.spec,
        selection: props.selection,
        needsKey,
        copiedQuickPrompt: st.copiedQuickPrompt,
        rejectedByTurn: st.rejectedByTurn,
        previewTurnId: props.ghostPreviewActive ? st.previewTurnId : undefined,
        onSelectQuickPrompt: (q) => {
          if (needsKey) {
            copyPromptToClipboard(
              `${buildStackCatalogPrompt({ currentSpec: props.spec })}\n\nRequest: ${q}`,
            )
            st.copiedQuickPrompt = q
          } else {
            st.draft = q
          }
          rerender()
        },
        onToggleOp: (turnId, opIndex) => {
          toggleRejectedOpIndex(st.rejectedByTurn, turnId, opIndex)
          if (st.previewTurnId === turnId) {
            st.previewTurnId = undefined
            props.onClearGhostDiff?.()
          }
          rerender()
        },
        onTogglePreview: (turnId, nextSpec, diff) => {
          if (st.previewTurnId === turnId && props.ghostPreviewActive) {
            st.previewTurnId = undefined
            props.onClearGhostDiff?.()
          } else {
            st.previewTurnId = turnId
            props.onPreviewGhostDiff?.(nextSpec, diff)
          }
          rerender()
        },
        onApplyTurn: (turnId, nextSpec) => {
          st.turns = st.turns.map((t) => (t.id === turnId ? { ...t, applied: true } : t))
          st.previewTurnId = undefined
          props.onClearGhostDiff?.()
          props.onApplySpec(nextSpec, 'Apply suggested changes')
          rerender()
        },
        onInspect: props.onInspectInPatchModal,
      })}
      {renderCopilotComposer({
        draft: st.draft,
        busy: st.busy,
        hasTurns: st.turns.length > 0,
        config: st.config,
        onChangeDraft: (val) => {
          st.draft = val
          rerender()
        },
        onClear: () => {
          st.turns = []
          st.error = undefined
          st.copiedQuickPrompt = undefined
          st.previewTurnId = undefined
          props.onClearGhostDiff?.()
          rerender()
        },
        onSend: () => sendPrompt(st.draft),
      })}
      <p mix={[muted, composerHint]}>{PRIVACY_LINE}</p>
      {needsKey
        ? renderKeylessHandoffCard({
            copiedBasePrompt: st.copiedBasePrompt,
            onCopyCatalogPrompt: () => {
              copyPromptToClipboard(buildStackCatalogPrompt({ currentSpec: props.spec }))
              st.copiedBasePrompt = true
              rerender()
            },
            onOpenApplyPatch: () => props.onInspectInPatchModal(''),
          })
        : null}
    </div>
  )
}

export function renderAiPromptModal(
  spec: StackSpec,
  copied: boolean,
  onCopy: () => void,
  onClose: () => void,
): RemixNode {
  const prompt = buildStackCatalogPrompt({ currentSpec: spec })
  return (
    <ModalDialog
      title="AI catalog prompt"
      onCancel={onClose}
      footer={
        <>
          <Button size="sm" variant="secondary" onPress={onClose}>
            Close
          </Button>
          <Button size="sm" variant="primary" onPress={onCopy}>
            {copied ? 'Copied prompt' : 'Copy prompt'}
          </Button>
        </>
      }
    >
      <p mix={[muted, modalHint]}>
        Paste this prompt into an AI assistant to generate a ready-to-import app definition for your
        JD Edwards orchestrations.
      </p>
      <pre mix={promptPre}>{prompt}</pre>
    </ModalDialog>
  )
}

export function AiCopilotDrawer(handle: Handle<AiCopilotDrawerProps>) {
  const envDefaults = readEnvCopilotDefaults()
  const st = createInitialCopilotState(loadSavedProviderPrefs(envDefaults))
  const rerender = () => requestRender(handle)

  const updateConfig = (patch: Partial<AiCopilotConfig>) => {
    st.config = applyCopilotConfigPatch(st.config, patch)
    rerender()
  }

  const sendPrompt = async (promptText: string) => {
    const clean = promptText.trim()
    if (clean === '' || st.busy) {
      return
    }
    if (!isCopilotProviderAllowed(st.config.provider, handle.props.allowedProviders)) {
      st.error = `AI provider "${st.config.provider}" is blocked by corporate AI policy. Select an approved provider in Settings.`
      rerender()
      return
    }
    const messages = buildCopilotMessages(handle.props.spec, st.turns, clean, {
      selection: handle.props.selection,
      discoveredOrchestrations: handle.props.discoveredOrchestrations,
      lastFailedTrace: handle.props.lastFailedTrace,
    })
    st.turns = [...st.turns, { id: st.nextSeq++, role: 'user', text: clean }]
    st.draft = ''
    st.busy = true
    st.error = undefined
    st.settingsOpen = false
    rerender()
    const transport = handle.props.requestReply ?? requestAiCopilotReply
    try {
      const reply = await transport(st.config, messages)
      st.turns = [
        ...st.turns,
        { id: st.nextSeq++, role: 'assistant', text: reply.text, jsonProposal: reply.jsonProposal },
      ]
    } catch (caught: unknown) {
      st.error = caught instanceof Error ? caught.message : 'AI Co-Pilot request failed.'
    } finally {
      st.busy = false
      rerender()
    }
  }

  return () => (
    <DetailDrawer
      title="AI Co-Pilot"
      subtitle="Suggest and check app changes"
      onClose={handle.props.onClose}
    >
      {renderCopilotDrawerContent({
        st,
        props: handle.props,
        envDefaults,
        updateConfig,
        sendPrompt: (text) => void sendPrompt(text),
        rerender,
      })}
    </DetailDrawer>
  )
}

const drawerGrid = css({ display: 'grid', gap: '12px' })
const settingsCard = css({
  display: 'grid',
  gap: '10px',
  padding: '10px 12px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const settingsHead = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const settingsHeadLeft = css({
  display: 'inline-flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
  minWidth: 0,
})
const settingsLabel = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.text,
  fontFamily: font.mono,
})
const settingsGrid = css({ display: 'grid', gap: '8px' })
const emptyBox = css({ display: 'grid', gap: '10px' })
const emptyCopy = css({ margin: 0, fontSize: typeScale.sm, lineHeight: 1.5 })
const chipList = css({ display: 'grid', gap: '6px' })
const quickChip = css({
  appearance: 'none',
  fontFamily: 'inherit',
  textAlign: 'left',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '8px 10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.text,
  fontSize: typeScale.sm,
  lineHeight: 1.4,
  cursor: 'pointer',
  '&:hover': { borderColor: color.brand, background: color.brandTint },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const quickChipKeyless = css({
  borderStyle: 'dashed',
  background: color.surfaceSubtle,
})
const quickChipTag = css({
  flexShrink: 0,
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.brand,
  whiteSpace: 'nowrap',
})
const keylessCard = css({
  display: 'grid',
  gap: '8px',
  padding: '10px 12px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const keylessText = css({
  display: 'grid',
  gap: '2px',
})
const transcriptList = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '10px',
  maxHeight: '420px',
  overflowY: 'auto',
})
const turnBubble = css({
  flexShrink: 0,
  display: 'grid',
  gap: '6px',
  padding: '10px 12px',
  borderRadius: '8px',
  border: `1px solid ${color.border}`,
})
const userBubble = css({ background: color.brandTint, borderColor: color.brand })
const assistantBubble = css({ background: color.surface })
const turnRole = css({
  fontSize: typeScale.xxs,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  color: color.textSecondary,
})
const turnText = css({
  margin: 0,
  fontSize: typeScale.sm,
  lineHeight: 1.45,
  color: color.text,
  whiteSpace: 'pre-wrap',
})
const proposalCard = css({
  display: 'grid',
  gap: '8px',
  padding: '10px',
  borderRadius: '6px',
  border: `1px solid ${color.border}`,
  background: color.surfaceSubtle,
})
const proposalHead = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const proposalTitle = css({ fontSize: typeScale.xs, color: color.text })
const changeList = css({
  margin: 0,
  paddingLeft: '18px',
  fontSize: typeScale.xs,
  color: color.text,
  display: 'grid',
  gap: '2px',
})
const selectiveChangeList = css({
  display: 'grid',
  gap: '6px',
})
const errorText = css({ margin: 0, fontSize: typeScale.xs, color: color.danger })
const proposalActions = css({ display: 'flex', flexWrap: 'wrap', gap: '8px' })
const composerBox = css({ display: 'grid', gap: '8px' })
const composerActions = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: '8px',
})
const composerHint = css({
  marginRight: 'auto',
  fontSize: typeScale.xs,
  color: color.textSecondary,
})
const scopeStrip = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '6px',
})
