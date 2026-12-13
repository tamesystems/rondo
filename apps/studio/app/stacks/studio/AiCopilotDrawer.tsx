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
  type ResolvedAiCopilotDefaults,
} from '@tamesystems/rondo-host'
import { buildStackCatalogPrompt, type StackSpec } from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  color,
  DetailDrawer,
  font,
  Icon,
  muted,
  requestRender,
  SelectField,
  StatusBadge,
  TextAreaField,
  TextField,
  typeScale,
} from '@tamesystems/rondo-ui'

import { previewAiJsonInput, type PatchPreviewSummary } from './PatchPreviewModal.tsx'

export interface AiCopilotDrawerProps {
  readonly spec: StackSpec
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

const QUICK_PROMPTS: readonly string[] = [
  'Add an Android barcode scan & quantity card for warehouse inventory moves',
  'Add a zero-orchestration DataBrowse lookup for F41021 item availability',
  'Add a mobileCardTemplate to the main table so it reads cleanly on handhelds',
]

const SETTINGS_KEY = 'e1-stacks.copilot.prefs.v1'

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

/** Builds the system + chat message payload grounded in the current StackSpec catalog prompt. */
export function buildCopilotMessages(
  spec: StackSpec,
  turns: readonly CopilotTurn[],
  prompt: string,
): readonly AiCopilotMessage[] {
  const systemPrompt = `${buildStackCatalogPrompt({ currentSpec: spec })}\n\nRespond briefly in plain language and include a single fenced \`\`\`json\`\`\` block containing a valid StackPatch[] array (preferred) or complete StackSpec.`
  return [
    { role: 'system', content: systemPrompt },
    ...turns.slice(-8).map((t) => ({ role: t.role, content: t.text })),
    { role: 'user', content: prompt },
  ]
}

function renderProposalCard(options: {
  readonly turn: CopilotTurn
  readonly spec: StackSpec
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
          <strong mix={proposalTitle}>Proposed Stack Patch</strong>
          <StatusBadge tone="success" icon="check" label="Applied" />
        </div>
        <div mix={proposalActions}>
          <Button size="sm" variant="primary" disabled>
            <Icon name="check" size={13} />
            Applied
          </Button>
          <Button size="sm" variant="secondary" onPress={() => options.onInspect(rawJson)}>
            Inspect diff
          </Button>
        </div>
      </div>
    )
  }
  const preview: PatchPreviewSummary = previewAiJsonInput(options.spec, rawJson)
  const cleanPass = preview.ok && preview.afterErrors === 0
  const badgeLabel = preview.ok
    ? `${preview.afterErrors} lint ${preview.afterErrors === 1 ? 'error' : 'errors'}`
    : 'Invalid patch'
  const nextSpec = preview.nextSpec
  return (
    <div mix={proposalCard}>
      <div mix={proposalHead}>
        <strong mix={proposalTitle}>Proposed Stack Patch</strong>
        <StatusBadge
          tone={cleanPass ? 'success' : 'warning'}
          icon={cleanPass ? 'check' : 'alert'}
          label={badgeLabel}
        />
      </div>
      {preview.ok ? (
        <ul mix={changeList}>
          {preview.changeLines.slice(0, 5).map((line, idx) => (
            <li key={idx}>{line}</li>
          ))}
        </ul>
      ) : (
        <p mix={errorText}>{preview.error ?? 'Could not validate proposed JSON.'}</p>
      )}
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
          {options.turn.applied ? 'Applied' : 'Apply to Stack'}
        </Button>
        <Button size="sm" variant="secondary" onPress={() => options.onInspect(rawJson)}>
          Inspect diff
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
              hint="Never saved to disk, Stack JSON, or exported packages."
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
  readonly needsKey: boolean
  readonly copiedQuickPrompt: string | undefined
  readonly onSelectQuickPrompt: (prompt: string) => void
  readonly onApplyTurn: (turnId: number, nextSpec: StackSpec) => void
  readonly onInspect: (rawJson: string) => void
}): RemixNode {
  if (options.turns.length === 0) {
    return (
      <div mix={emptyBox}>
        <p mix={[muted, emptyCopy]}>
          {options.needsKey
            ? 'Configure an API key above to run prompts directly, or click any starter below to copy a ready-to-paste prompt for your own LLM.'
            : 'Ask Co-Pilot to add E1 or Android handheld cards, barcode scan rules, DataBrowse lookups, or fix preflight lint warnings. Every proposed patch is lint-checked before applying.'}
        </p>
        {options.copiedQuickPrompt ? (
          <Banner
            tone="success"
            headline="Prompt copied to clipboard"
            guidance={`Paste into your LLM for "${options.copiedQuickPrompt}", then click Apply JSON patch below.`}
          />
        ) : null}
        <div mix={chipList}>
          {QUICK_PROMPTS.map((q) => (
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
              {options.needsKey ? <span mix={quickChipTag}>Copy prompt</span> : null}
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
  return needsKey
    ? 'Click Configure key above, or use the keyless Copy prompt / Apply patch tools below'
    : 'Type a request or pick a suggestion above'
}

function renderKeylessHandoffCard(options: {
  readonly copiedBasePrompt: boolean
  readonly onCopyCatalogPrompt: () => void
  readonly onOpenApplyPatch: () => void
}): RemixNode {
  return (
    <div mix={keylessCard}>
      <div mix={keylessText}>
        <strong mix={proposalTitle}>No API key? Use any external LLM</strong>
        <span mix={[muted, composerHint]}>
          Copy this Stack&apos;s schema prompt, paste into ChatGPT / Claude / Gemini, then paste the
          JSON patch back here.
        </span>
      </div>
      <div mix={proposalActions}>
        <Button size="sm" variant="secondary" onPress={options.onCopyCatalogPrompt}>
          <Icon name={options.copiedBasePrompt ? 'check' : 'copy'} size={13} />
          {options.copiedBasePrompt ? 'Copied prompt' : 'Copy prompt'}
        </Button>
        <Button size="sm" variant="secondary" onPress={options.onOpenApplyPatch}>
          <Icon name="code" size={13} />
          Apply JSON patch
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

export function AiCopilotDrawer(handle: Handle<AiCopilotDrawerProps>) {
  // Read ONLY explicit non-secret corporate gateway VITE_AI_COPILOT_* keys statically so Vite
  // never inlines the full `import.meta.env` object (e.g. dev proxy sentinels) into prod bundles.
  const envDefaults = resolveDefaultAiCopilotConfig({
    VITE_AI_COPILOT_PROVIDER: import.meta.env.VITE_AI_COPILOT_PROVIDER,
    VITE_AI_COPILOT_BASE_URL: import.meta.env.VITE_AI_COPILOT_BASE_URL,
    VITE_AI_COPILOT_MODEL: import.meta.env.VITE_AI_COPILOT_MODEL,
    VITE_AI_COPILOT_API_VERSION: import.meta.env.VITE_AI_COPILOT_API_VERSION,
    VITE_AI_COPILOT_LOCK_ENDPOINT: import.meta.env.VITE_AI_COPILOT_LOCK_ENDPOINT,
  })
  const initial = loadSavedProviderPrefs(envDefaults)
  let config: AiCopilotConfig = { ...initial, apiKey: sessionCopilotApiKey }
  let settingsOpen = false
  let turns: CopilotTurn[] = []
  let draft = ''
  let busy = false
  let error: string | undefined
  let copiedQuickPrompt: string | undefined
  let copiedBasePrompt = false
  let nextSeq = 1

  const rerender = () => requestRender(handle)

  const updateConfig = (patch: Partial<AiCopilotConfig>) => {
    config = { ...config, ...patch }
    if (patch.apiKey !== undefined) {
      sessionCopilotApiKey = patch.apiKey
    }
    saveProviderPrefs({
      provider: config.provider,
      baseUrl: config.baseUrl,
      model: config.model,
      apiVersion: config.apiVersion,
    })
    rerender()
  }

  const sendPrompt = async (promptText: string) => {
    const clean = promptText.trim()
    if (clean === '' || busy) {
      return
    }
    const messages = buildCopilotMessages(handle.props.spec, turns, clean)
    turns = [...turns, { id: nextSeq++, role: 'user', text: clean }]
    draft = ''
    busy = true
    error = undefined
    settingsOpen = false
    rerender()
    try {
      const transport = handle.props.requestReply ?? requestAiCopilotReply
      const reply = await transport(config, messages)
      turns = [
        ...turns,
        { id: nextSeq++, role: 'assistant', text: reply.text, jsonProposal: reply.jsonProposal },
      ]
    } catch (caught: unknown) {
      error = caught instanceof Error ? caught.message : 'AI Co-Pilot request failed.'
    } finally {
      busy = false
      rerender()
    }
  }

  return () => {
    const props = handle.props
    const needsKey =
      AI_COPILOT_PRESETS[config.provider].requiresKey && (config.apiKey ?? '').trim() === ''
    return (
      <DetailDrawer
        title="AI Co-Pilot"
        subtitle="Generate & validate Stack patches with your own LLM"
        onClose={props.onClose}
      >
        <div mix={drawerGrid}>
          {renderSettingsSection({
            open: settingsOpen,
            config,
            managed: envDefaults.managed,
            lockEndpoint: envDefaults.lockEndpoint,
            onToggle: () => {
              settingsOpen = !settingsOpen
              rerender()
            },
            onChangeProvider: (provider) => {
              const preset = AI_COPILOT_PRESETS[provider]
              updateConfig({
                provider,
                baseUrl: preset.defaultBaseUrl,
                model: preset.defaultModel,
              })
            },
            onChangeField: updateConfig,
          })}
          {error ? <Banner tone="danger" headline="Co-Pilot error" guidance={error} /> : null}
          {renderCopilotBody({
            turns,
            spec: props.spec,
            needsKey,
            copiedQuickPrompt,
            onSelectQuickPrompt: (q) => {
              if (needsKey) {
                const fullPrompt = `${buildStackCatalogPrompt({ currentSpec: props.spec })}\n\nRequest: ${q}`
                void navigator.clipboard?.writeText(fullPrompt).catch(() => undefined)
                copiedQuickPrompt = q
              } else {
                draft = q
              }
              rerender()
            },
            onApplyTurn: (turnId, nextSpec) => {
              turns = turns.map((t) => (t.id === turnId ? { ...t, applied: true } : t))
              props.onApplySpec(nextSpec, 'Apply AI Co-Pilot patch')
              rerender()
            },
            onInspect: props.onInspectInPatchModal,
          })}
          {renderCopilotComposer({
            draft,
            busy,
            hasTurns: turns.length > 0,
            config,
            onChangeDraft: (val) => {
              draft = val
              rerender()
            },
            onClear: () => {
              turns = []
              error = undefined
              copiedQuickPrompt = undefined
              rerender()
            },
            onSend: () => {
              void sendPrompt(draft)
            },
          })}
          {needsKey
            ? renderKeylessHandoffCard({
                copiedBasePrompt,
                onCopyCatalogPrompt: () => {
                  const fullPrompt = buildStackCatalogPrompt({ currentSpec: props.spec })
                  void navigator.clipboard?.writeText(fullPrompt).catch(() => undefined)
                  copiedBasePrompt = true
                  rerender()
                },
                onOpenApplyPatch: () => props.onInspectInPatchModal(''),
              })
            : null}
        </div>
      </DetailDrawer>
    )
  }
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
const transcriptList = css({ display: 'grid', gap: '10px', maxHeight: '420px', overflowY: 'auto' })
const turnBubble = css({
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
