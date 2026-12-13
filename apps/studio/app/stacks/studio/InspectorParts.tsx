import { css, on, type Handle, type RemixNode } from 'remix/component'

import type { EnterpriseOne } from '@tamesystems/rondo-host'
import {
  analyzeStackDataFlow,
  buildDirectF0005UdcBinding,
  createUniqueId,
  humanizeColumnKey,
  JDE_CAFEONE_PRESETS,
  JDE_DATA_DICTIONARY,
  resolveStackTargets,
  STACK_TARGET_LIST,
  type ActionButtonSpec,
  type BindingExpr,
  type ColumnFormat,
  type ColumnWidth,
  type ColumnFormulaOp,
  type DataServiceConditionSpec,
  type DataServiceOperator,
  type DataServiceQuerySpec,
  type FormFieldSpec,
  type OrchestrationBinding,
  type OrchestrationMode,
  type StackAction,
  type StackBlock,
  type StackCard,
  type StackPatch,
  type StackScript,
  type StackSelection,
  type StackSpec,
  type StackTarget,
  type TableColumnSpec,
  type TableRowRuleSpec,
} from '@tamesystems/rondo-stacks'
import {
  Banner,
  Button,
  color,
  font,
  Icon,
  input,
  muted,
  requestRender,
  SelectField,
  SwitchField,
  TextAreaField,
  TextField,
  Tooltip,
  typeScale,
} from '@tamesystems/rondo-ui'

import {
  collectKnownStateKeys,
  renderActionStepsEditor,
  renderOrchestrationInputsEditor,
  renderStepsListEditor,
} from './ActionStepEditor.tsx'
import { BindDataPicker } from './BindDataPicker.tsx'
import {
  renderAttachmentsBlockFields,
  renderFormValidationsEditor,
  renderSplitBlockFields,
  renderTableRowButtonsEditor,
  type AddBlockTarget,
} from './AdvancedRulesEditors.tsx'
import { renderPhase20PrimitivesEditor } from './Phase20Inspectors.tsx'
import {
  Gs1MapConfigPanel,
  renderActionHotkeyPicker,
  renderFormServiceBindingEditor,
  renderIgnitionTagsEditor,
  renderLocationFieldConfig,
  renderRfidBatchFieldConfig,
  renderScaleWeightFieldConfig,
  renderSignatureFieldConfig,
} from './EnterpriseInspectors.tsx'
import {
  renderMobileCardTemplateEditor,
  renderQuantityFieldConfig,
  ScanFieldConfigPanel,
} from './HandheldInspectors.tsx'
import {
  FORMAT_OPTIONS,
  renderDropdownChoicesEditor,
  renderFactsItemsEditor,
  renderMetricsItemsEditor,
  renderTableBulkActionEditor,
  renderToneMapEditor,
} from './InlineListEditors.tsx'
import { renderPredicateRuleEditor } from './InspectorControls.tsx'
import { TemplateField } from './TemplateField.tsx'
import {
  buildJdeLookupPresetPatches,
  createCustomUdcPreset,
  JDE_VISUAL_ASSIST_PRESETS,
} from './jde-presets.ts'
import { OrchestrationTestPanel } from './OrchestrationTestPanel.tsx'
import {
  buildTransferBlockToCardPatches,
  findResourceUsages,
  type ResourceUsageTarget,
} from './studio-helpers.ts'

export type { AddBlockTarget }
export type InspectorTab = 'setup' | 'advanced'

export interface StackLifecycleActions {
  readonly canDelete: boolean
  readonly onDuplicate: () => void
  readonly onDownloadJson: () => void
  readonly onDelete: () => void
  readonly onImportJson: (text: string) => void
  readonly onOpenImportModal?: (() => void) | undefined
  readonly onTestCafeOne?: ((urlSearch: string) => void) | undefined
  readonly onResetSamples: () => void
}

export interface InspectorEnv {
  readonly spec: StackSpec
  readonly tab: InspectorTab
  readonly enterpriseOne?: EnterpriseOne | undefined
  readonly previewState?: Readonly<Record<string, unknown>> | undefined
  readonly onPatch: (patch: StackPatch) => void
  readonly onSelect: (next: StackSelection) => void
  readonly onOpenAddBlock?: ((target: AddBlockTarget) => void) | undefined
  readonly onDuplicateSelection?: ((selection: StackSelection) => void) | undefined
  readonly onPreviewData?: ((entries: Readonly<Record<string, unknown>>) => void) | undefined
  readonly onOpenInOrchestrator?: ((orchName: string) => void) | undefined
  readonly stackActions?: StackLifecycleActions | undefined
}

function renderStackLifecycleRow(actions: StackLifecycleActions | undefined, tab: InspectorTab) {
  if (!actions) {
    return null
  }
  if (tab === 'advanced') {
    return (
      <div mix={dangerRow}>
        <Button size="sm" variant="secondary" onPress={actions.onResetSamples}>
          Reset built-in samples
        </Button>
      </div>
    )
  }
  return (
    <div mix={btnRow}>
      <Button size="sm" variant="secondary" onPress={actions.onDownloadJson}>
        <Icon name="download" size={14} />
        Download .stack.json
      </Button>
      <Button size="sm" variant="secondary" onPress={actions.onDuplicate}>
        Duplicate Stack
      </Button>
      {actions.onOpenImportModal ? (
        <Button size="sm" variant="secondary" onPress={actions.onOpenImportModal}>
          <Icon name="upload" size={14} />
          Import .stack.json
        </Button>
      ) : (
        <label mix={fileBtnLabel}>
          Import .stack.json
          <input
            type="file"
            accept=".json,application/json"
            mix={[
              hiddenFileInput,
              on('change', (event) => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                if (file) {
                  void file.text().then((text) => actions.onImportJson(text))
                }
              }),
            ]}
          />
        </label>
      )}
    </div>
  )
}

function sampleValueForCafeOneParam(initial: unknown, key: string): string {
  if (typeof initial === 'string' && initial.trim() !== '') {
    return initial
  }
  if (typeof initial === 'number') {
    return String(initial)
  }
  return `<${key}>`
}

function buildCafeOneQueryString(spec: StackSpec): string {
  const params = new URLSearchParams()
  params.set('stack', spec.meta.id)
  params.set('embed', '1')
  for (const key of spec.urlParams ?? []) {
    params.set(key, sampleValueForCafeOneParam(spec.initialState[key], key))
  }
  return `?${params.toString()}`
}

function renderCafeOneHostPresets(env: InspectorEnv): RemixNode {
  const knownKeys = collectKnownStateKeys(env.spec)
  return (
    <div mix={subSectionBox} data-cafeone-host-presets="true">
      <span mix={subSectionTitle}>Host-Aware CaféOne Parent Form Presets</span>
      <p mix={[muted, metaLine]}>
        Pick a standard EnterpriseOne parent form to map its Form Interconnects automatically or
        test live parent-row switching in CaféOne preview.
      </p>
      <div mix={lineageChipWrap}>
        {JDE_CAFEONE_PRESETS.map((preset) => (
          <button
            key={preset.formId}
            type="button"
            mix={[
              lineageChipBtn,
              on('click', () => {
                const nextParams: Record<string, string> = { ...env.spec.cafeOneParams }
                for (const ic of preset.interconnects) {
                  const matchedKey =
                    knownKeys.find((k) => k.key.toLowerCase().includes(ic.alias.toLowerCase()))
                      ?.key ?? ic.alias.toLowerCase()
                  nextParams[matchedKey] = ic.id
                }
                env.onPatch({ op: 'setCafeOneParams', params: nextParams })
              }),
            ]}
          >
            {`+ ${preset.title}`}
          </button>
        ))}
      </div>
      {env.stackActions?.onTestCafeOne ? (
        <div mix={btnRow}>
          {JDE_CAFEONE_PRESETS[0]?.sampleRows.map((row, idx) => (
            <Button
              key={idx}
              size="sm"
              variant="ghost"
              onPress={() => {
                const params = new URLSearchParams()
                for (const [stateKey, icId] of Object.entries(env.spec.cafeOneParams ?? {})) {
                  const val = row[icId]
                  if (val) {
                    params.set(stateKey, val)
                  }
                }
                env.stackActions?.onTestCafeOne?.(`?${params.toString()}`)
              }}
            >
              {`Test Parent Row ${idx + 1}`}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function renderCafeOneBuilderBox(env: InspectorEnv): RemixNode {
  const spec = env.spec
  const currentParams = spec.urlParams ?? []
  const paramSet = new Set(currentParams)
  const candidateKeys = collectKnownStateKeys(spec).filter(
    (entry) => !Array.isArray(spec.initialState[entry.key]),
  )
  const queryStr = buildCafeOneQueryString(spec)
  const toggleKey = (key: string) => {
    const next = paramSet.has(key)
      ? currentParams.filter((item) => item !== key)
      : [...currentParams, key]
    env.onPatch({ op: 'setUrlParams', keys: next })
  }

  return (
    <div mix={subSectionBox}>
      <span mix={subSectionTitle}>CaféOne &amp; Deep-Link URL Builder</span>
      <p mix={[muted, metaLine]}>
        Pick fields that JD Edwards CaféOne or bookmarks can pre-fill via URL parameters.
      </p>
      {candidateKeys.length > 0 ? (
        <div mix={lineageChipWrap}>
          {candidateKeys.slice(0, 10).map((entry) => {
            const active = paramSet.has(entry.key)
            return (
              <button
                key={entry.key}
                type="button"
                aria-pressed={active}
                mix={[
                  lineageChipBtn,
                  active ? lineageChipActive : undefined,
                  on('click', () => toggleKey(entry.key)),
                ]}
              >
                {active ? `✓ ${entry.key}` : `+ ${entry.key}`}
              </button>
            )
          })}
        </div>
      ) : null}
      <code mix={cafeOneUrlBox}>{queryStr}</code>
      <div mix={btnRow}>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => {
            void navigator.clipboard?.writeText(queryStr).catch(() => undefined)
          }}
        >
          <Icon name="copy" size={13} />
          Copy CaféOne query
        </Button>
        {env.stackActions?.onTestCafeOne ? (
          <Button
            size="sm"
            variant="primary"
            onPress={() => env.stackActions?.onTestCafeOne?.(queryStr)}
          >
            <Icon name="external" size={13} />
            Test CaféOne preview
          </Button>
        ) : null}
      </div>
    </div>
  )
}

function renderStackTargetsBox(env: InspectorEnv): RemixNode {
  const currentTargets = new Set<StackTarget>(resolveStackTargets(env.spec))
  const toggleTarget = (target: StackTarget, enabled: boolean) => {
    const next = new Set<StackTarget>(currentTargets)
    if (enabled) {
      next.add(target)
    } else if (next.size > 1) {
      next.delete(target)
    }
    env.onPatch({ op: 'setMeta', targets: [...next] })
  }
  return (
    <div mix={stepsBox}>
      <span mix={areaLabel}>Runtime targets</span>
      {STACK_TARGET_LIST.map((target) => (
        <SwitchField
          key={target.id}
          id={`visual-target-${target.id}`}
          label={target.label}
          checked={currentTargets.has(target.id)}
          onChange={(checked) => toggleTarget(target.id, checked)}
        />
      ))}
      {currentTargets.has('ignition') || Object.keys(env.spec.tags ?? {}).length > 0
        ? renderIgnitionTagsEditor(env.spec, env.onPatch)
        : null}
    </div>
  )
}

export function renderStackMetaInspector(env: InspectorEnv) {
  const { meta } = env.spec
  if (env.tab === 'advanced') {
    return (
      <div mix={formGrid}>
        <TextField
          id="insp-meta-docurl"
          label="Help documentation URL"
          value={meta.docUrl ?? ''}
          placeholder="https://docs.example/process"
          hint="Must start with https:// or http://."
          onChange={(value) => env.onPatch({ op: 'setMeta', docUrl: value })}
        />
        <TextField
          id="insp-meta-urlparams"
          label="URL deep-link parameters (optional)"
          value={(env.spec.urlParams ?? []).join(', ')}
          placeholder="branchPlant, holdCode"
          hint="Comma-separated saved field names that can be pre-filled from a link (e.g. ?branchPlant=30)."
          onChange={(value) =>
            env.onPatch({
              op: 'setUrlParams',
              keys: value
                .split(',')
                .map((part) => part.trim())
                .filter((part) => part !== ''),
            })
          }
        />
        {renderCafeOneHostPresets(env)}
        <TextField
          id="insp-meta-cafeone"
          label="CafeOne Form Interconnect bindings (optional)"
          value={Object.entries(env.spec.cafeOneParams ?? {})
            .map(([stateKey, id]) => `${stateKey}=${id}`)
            .join(', ')}
          placeholder="orderFilter=1, customerAn8=2"
          hint="Map state keys to CafeOne interconnect IDs or descriptions (stateKey=interconnectId)."
          onChange={(value) => {
            const params: Record<string, string> = {}
            for (const entry of value.split(',')) {
              const eq = entry.indexOf('=')
              if (eq > 0) {
                const k = entry.slice(0, eq).trim()
                const v = entry.slice(eq + 1).trim()
                if (k !== '' && v !== '') {
                  params[k] = v
                }
              }
            }
            env.onPatch({ op: 'setCafeOneParams', params })
          }}
        />
        <SwitchField
          id="insp-meta-printable"
          label="Show Print summary button"
          hint="Adds a clean print button that hides navigation chrome on paper or PDF."
          checked={meta.printable === true}
          onChange={(printable) => env.onPatch({ op: 'setMeta', printable })}
        />
        <SelectField
          id="insp-meta-email"
          label="Email summary orchestration (optional)"
          value={meta.emailBinding ?? ''}
          options={[
            { value: '', label: 'None (hide Email summary button)' },
            ...Object.entries(env.spec.orchestrations).map(([key, b]) => ({
              value: key,
              label: `${b.label} (${b.name})`,
            })),
          ]}
          hint="Adds an Email summary button that sends the current summary via this JD Edwards orchestration."
          onChange={(emailBinding) => env.onPatch({ op: 'setMeta', emailBinding })}
        />
        {renderPhase20PrimitivesEditor(env.spec, env.onPatch)}
        <p mix={[muted, metaLine]}>
          Stack ID: <code mix={monoInline}>{meta.id}</code> · {env.spec.cards.length} card(s)
        </p>
        {renderStackLifecycleRow(env.stackActions, env.tab)}
      </div>
    )
  }
  return (
    <div mix={formGrid}>
      <TextField
        id="visual-stack-title"
        label="App title"
        value={meta.title}
        onChange={(value) => env.onPatch({ op: 'setMeta', title: value })}
      />
      <TextField
        id="visual-stack-subtitle"
        label="Subtitle"
        value={meta.subtitle ?? ''}
        onChange={(value) => env.onPatch({ op: 'setMeta', subtitle: value })}
      />
      <TextField
        id="visual-stack-description"
        label="Description"
        value={meta.description ?? ''}
        onChange={(value) => env.onPatch({ op: 'setMeta', description: value })}
      />
      <SelectField
        id="visual-stack-nav"
        label="Multi-card navigation style"
        value={meta.navigation ?? 'tabs'}
        options={[
          { value: 'tabs', label: 'Horizontal tabs (default)', icon: 'layout' },
          { value: 'stepper', label: 'Guided wizard stepper (Back / Next)', icon: 'arrowRight' },
        ]}
        onChange={(value) =>
          env.onPatch({ op: 'setMeta', navigation: value === 'stepper' ? 'stepper' : 'tabs' })
        }
      />
      {renderStackTargetsBox(env)}
      {renderCafeOneBuilderBox(env)}
      {renderStackLifecycleRow(env.stackActions, env.tab)}
    </div>
  )
}

const CARD_BLOCK_SUMMARY: {
  readonly [K in StackBlock['kind']]: (block: Extract<StackBlock, { kind: K }>) => string
} = {
  section: (b) => b.title,
  split: (b) => `Two columns (${b.left.length}:${b.right.length})`,
  table: (b) => b.title,
  chart: (b) => b.title,
  attachments: (b) => b.title,
  fileUpload: (b) => b.title,
  facts: (b) => b.title ?? 'Facts',
  metrics: (b) => b.title ?? 'Summary Metrics',
  form: (b) => `Form (${b.fields.length} fields)`,
  banner: () => 'Notice banner',
  actions: (b) => `Actions (${b.buttons.length})`,
  rawResponse: (b) => b.label,
  decisionBar: (b) => b.title ?? `Approval (${b.policyId})`,
}

function cardBlockSummary(block: StackBlock): string {
  const resolver = CARD_BLOCK_SUMMARY[block.kind] as (b: StackBlock) => string
  return resolver(block)
}

type CallStep = Extract<StackAction, { type: 'callOrchestration' }>

function renderAutoLoadStepCard(options: {
  readonly index: number
  readonly step: CallStep
  readonly queryBindings: readonly (readonly [string, OrchestrationBinding])[]
  readonly knownKeys: ReturnType<typeof collectKnownStateKeys>
  readonly env: InspectorEnv
  readonly onChange: (next: CallStep | null) => void
}) {
  const { index, step, queryBindings, knownKeys, env, onChange } = options
  const selectId = index === 0 ? 'insp-card-onload' : `insp-card-onload-${index}`
  return (
    <div key={`${step.binding}-${index}`} mix={autoLoadCard}>
      <div mix={autoLoadHeader}>
        <span mix={autoLoadIdx}>{`Lookup ${index + 1}`}</span>
        <Tooltip label="Remove auto-load lookup" align="end">
          <button
            type="button"
            aria-label={`Remove auto-load lookup ${index + 1}`}
            mix={[miniRemoveBtn, on('click', () => onChange(null))]}
          >
            <Icon name="trash" size={13} />
          </button>
        </Tooltip>
      </div>
      <SelectField
        id={selectId}
        label="Lookup to run"
        value={step.binding}
        options={[
          { value: '', label: 'Do nothing automatically' },
          ...queryBindings.map(([key, binding]) => ({
            value: key,
            label: `Run lookup: ${binding.label}`,
          })),
        ]}
        onChange={(value) => {
          if (value === '') {
            onChange(null)
            return
          }
          onChange({
            ...step,
            binding: value,
            targetStateKey: step.targetStateKey || `${value}Result`,
          })
        }}
      />
      <TextField
        id={`insp-card-onload-target-${index}`}
        label="Save loaded data as"
        value={step.targetStateKey ?? ''}
        placeholder={`${step.binding}Result`}
        onChange={(value) => onChange({ ...step, targetStateKey: value.trim() || undefined })}
      />
      {renderOrchestrationInputsEditor({
        idPrefix: `onload-${index}`,
        spec: env.spec,
        inputs: step.inputs,
        knownKeys,
        onChange: (inputs) => onChange({ ...step, inputs }),
      })}
    </div>
  )
}

function renderCardAutoLoad(card: StackCard, env: InspectorEnv) {
  const queryBindings = Object.entries(env.spec.orchestrations).filter(
    ([, binding]) => binding.mode === 'query',
  )
  const callSteps = (card.onEnter ?? []).filter(
    (step): step is CallStep => step.type === 'callOrchestration',
  )
  const knownKeys = collectKnownStateKeys(env.spec)
  const saveSteps = (next: readonly CallStep[]) =>
    env.onPatch({
      op: 'updateCard',
      cardId: card.id,
      onEnter: next.length > 0 ? next : null,
    })

  if (callSteps.length === 0) {
    return (
      <div mix={stepsBox}>
        <SelectField
          id="insp-card-onload"
          label="When this card opens"
          value=""
          options={[
            { value: '', label: 'Do nothing automatically' },
            ...queryBindings.map(([key, binding]) => ({
              value: key,
              label: `Run lookup: ${binding.label}`,
            })),
          ]}
          hint="Only read-only lookups can run automatically when a card opens."
          onChange={(value) => {
            if (value !== '') {
              saveSteps([
                {
                  type: 'callOrchestration',
                  binding: value,
                  inputs: {},
                  targetStateKey: `${value}Result`,
                },
              ])
            }
          }}
        />
      </div>
    )
  }

  const firstQuery = queryBindings[0]?.[0]
  return (
    <div mix={stepsBox}>
      <span mix={areaLabel}>{`When this card opens (${callSteps.length})`}</span>
      {callSteps.map((step, index) =>
        renderAutoLoadStepCard({
          index,
          step,
          queryBindings,
          knownKeys,
          env,
          onChange: (next) => {
            if (next === null) {
              saveSteps(callSteps.filter((_, i) => i !== index))
            } else {
              saveSteps(callSteps.map((item, i) => (i === index ? next : item)))
            }
          },
        }),
      )}
      {firstQuery !== undefined ? (
        <Button
          size="sm"
          variant="secondary"
          onPress={() =>
            saveSteps([
              ...callSteps,
              {
                type: 'callOrchestration',
                binding: firstQuery,
                inputs: {},
                targetStateKey: `${firstQuery}Result`,
              },
            ])
          }
        >
          + Add auto-load lookup
        </Button>
      ) : null}
    </div>
  )
}

function shouldShowCardTtsField(card: StackCard, env: InspectorEnv): boolean {
  if (env.tab === 'advanced' || Boolean(card.speakOnEnter?.trim())) {
    return true
  }
  const targets = resolveStackTargets(env.spec)
  return targets.includes('android') || targets.includes('ios')
}

export function renderCardInspector(card: StackCard, env: InspectorEnv) {
  const showTtsField = shouldShowCardTtsField(card, env)
  return (
    <div mix={formGrid}>
      <TextField
        id="insp-card-title"
        label="Card title"
        value={card.title}
        onChange={(value) => env.onPatch({ op: 'updateCard', cardId: card.id, title: value })}
      />
      <TextAreaField
        id="insp-card-desc"
        label="Card description"
        rows={4}
        value={card.description ?? ''}
        onChange={(value) => env.onPatch({ op: 'updateCard', cardId: card.id, description: value })}
      />
      {showTtsField ? (
        <TemplateField
          id="insp-card-speak"
          label="Voice prompt on card open (TTS, optional)"
          spec={env.spec}
          previewState={env.previewState}
          value={card.speakOnEnter ?? ''}
          placeholder="Scan bin {{selectedLot.F4108_MCU}} for {{user.userId}}"
          hint="Spoken aloud on rugged handhelds when this card opens. Type {{ to insert live variables."
          onChange={(value) =>
            env.onPatch({
              op: 'updateCard',
              cardId: card.id,
              speakOnEnter: value.trim() === '' ? null : value,
            })
          }
        />
      ) : null}
      {renderCardAutoLoad(card, env)}
      <SelectField
        id="insp-card-refresh"
        label="Live auto-refresh"
        hint="Periodically re-runs this card's read-only auto-load lookups. Pauses while hidden or busy."
        value={card.refreshSeconds !== undefined ? String(card.refreshSeconds) : ''}
        options={[
          { value: '', label: 'Off (manual only)' },
          { value: '30', label: 'Every 30 seconds' },
          { value: '60', label: 'Every 60 seconds' },
          { value: '300', label: 'Every 5 minutes' },
        ]}
        onChange={(value) => {
          const parsed = Number(value)
          env.onPatch({
            op: 'updateCard',
            cardId: card.id,
            refreshSeconds: Number.isFinite(parsed) && parsed >= 10 ? parsed : null,
          })
        }}
      />
      <div mix={stepsBox}>
        <div mix={areaLabelRow}>
          <span mix={areaLabel}>Blocks on this card ({card.blocks.length})</span>
          {env.onOpenAddBlock ? (
            <Button
              size="sm"
              variant="ghost"
              onPress={() => env.onOpenAddBlock?.({ cardId: card.id })}
            >
              + Add block
            </Button>
          ) : null}
        </div>
        {card.blocks.map((block) => (
          <button
            key={block.id}
            type="button"
            mix={[
              listJumpBtn,
              on('click', () =>
                env.onSelect({ kind: 'block', cardId: card.id, blockId: block.id }),
              ),
            ]}
          >
            <span mix={listJumpLabel}>{cardBlockSummary(block)}</span>
            <Icon name="chevronRight" size={14} color={color.textSecondary} />
          </button>
        ))}
        <p mix={[muted, metaLine]}>
          Click any field, column heading, or button directly on the canvas to edit it.
        </p>
      </div>
      {env.tab === 'advanced' ? (
        <>
          {renderPredicateRuleEditor({
            idPrefix: `insp-card-guard-${card.id}`,
            label: 'Allow opening this step when',
            noneLabel: 'Always accessible',
            predicate: card.guard?.allow,
            spec: env.spec,
            onChange: (allow) =>
              env.onPatch({
                op: 'updateCard',
                cardId: card.id,
                guard:
                  allow === undefined
                    ? null
                    : {
                        allow,
                        message:
                          card.guard?.message ??
                          `Complete the required step before opening ${card.title}.`,
                      },
              }),
          })}
          {card.guard !== undefined ? (
            <TextField
              id={`insp-card-guard-msg-${card.id}`}
              label="Blocked step message"
              value={formatBindingText(card.guard.message)}
              onChange={(value) => {
                if (card.guard !== undefined) {
                  env.onPatch({
                    op: 'updateCard',
                    cardId: card.id,
                    guard: { allow: card.guard.allow, message: value },
                  })
                }
              }}
            />
          ) : null}
          <p mix={[muted, metaLine]}>
            Card ID: <code mix={monoInline}>{card.id}</code>
          </p>
        </>
      ) : null}
    </div>
  )
}

function formatBindingText(expr: BindingExpr | undefined): string {
  if (expr === undefined || expr === null) {
    return ''
  }
  if (typeof expr === 'string' || typeof expr === 'number' || typeof expr === 'boolean') {
    return String(expr)
  }
  if ('$template' in expr) {
    return expr.$template
  }
  if ('$state' in expr) {
    return `{{${expr.$state}}}`
  }
  return JSON.stringify(expr)
}

function parseBindingText(text: string): BindingExpr {
  return text.includes('{{') ? { $template: text } : text
}

function renderBannerBlockFields(
  block: Extract<StackBlock, { kind: 'banner' }>,
  env: InspectorEnv,
  update: (patch: Readonly<Record<string, unknown>>) => void,
) {
  const currentMessage = formatBindingText(block.message)
  return (
    <>
      <SelectField
        id="insp-banner-tone"
        label="Notice tone"
        value={block.tone}
        options={[
          { value: 'info', label: 'Info', icon: 'info' },
          { value: 'success', label: 'Success', icon: 'checkCircle' },
          { value: 'warning', label: 'Warning', icon: 'alert' },
          { value: 'danger', label: 'Error', icon: 'xCircle' },
        ]}
        onChange={(value) => update({ tone: value })}
      />
      <TemplateField
        id="insp-banner-title"
        label="Headline"
        spec={env.spec}
        previewState={env.previewState}
        value={formatBindingText(block.title)}
        placeholder="Operator note"
        onChange={(value) => {
          update({ title: value.trim() === '' ? undefined : parseBindingText(value) })
        }}
      />
      <TemplateField
        id="insp-banner-message"
        label="Message"
        spec={env.spec}
        previewState={env.previewState}
        multiline
        rows={3}
        value={currentMessage}
        placeholder="Type {{ to insert live JDE values…"
        onChange={(value) => update({ message: parseBindingText(value) })}
      />
    </>
  )
}

function renderFactsBlockFields(
  block: Extract<StackBlock, { kind: 'facts' }>,
  env: InspectorEnv,
  update: (patch: Readonly<Record<string, unknown>>) => void,
) {
  return (
    <>
      <TextField
        id="insp-facts-title"
        label="Facts heading"
        value={block.title ?? ''}
        onChange={(value) => update({ title: value.trim() || undefined })}
      />
      {renderFactsItemsEditor({
        items: block.items,
        spec: env.spec,
        onChange: (items) => update({ items }),
      })}
    </>
  )
}

function resolveTableRowMode(block: Extract<StackBlock, { kind: 'table' }>): string {
  const actions = block.rowActions ?? []
  if (actions.length === 1 && actions[0]?.type === 'navigate') {
    const prefix = actions[0].presentation === 'drawer' ? 'drawer:' : 'card:'
    return `${prefix}${actions[0].cardId}`
  }
  if (actions.length > 0) {
    return 'custom'
  }
  return block.selectStateKey !== undefined ? 'select' : 'none'
}

function renderTableRowActionFields(
  block: Extract<StackBlock, { kind: 'table' }>,
  env: InspectorEnv,
  update: (patch: Readonly<Record<string, unknown>>) => void,
) {
  const hasRowAction = block.selectStateKey !== undefined || (block.rowActions?.length ?? 0) > 0
  const modeValue = resolveTableRowMode(block)

  return (
    <div mix={stepsBox}>
      <span mix={areaLabel}>Row click action (drill-down)</span>
      <SelectField
        id="insp-tbl-row-mode"
        label="When row button is clicked"
        value={modeValue}
        options={[
          { value: 'none', label: 'None (no row action button)' },
          { value: 'select', label: 'Keep clicked row selected on this card' },
          ...env.spec.cards.map((c) => ({
            value: `drawer:${c.id}`,
            label: `Open side drawer: ${c.title}`,
            icon: 'panelRight' as const,
          })),
          ...env.spec.cards.map((c) => ({
            value: `card:${c.id}`,
            label: `Open full card: ${c.title}`,
            icon: 'layout' as const,
          })),
          { value: 'custom', label: 'Custom row steps (orchestration / multi-step)' },
        ]}
        onChange={(value) => {
          if (value === 'none') {
            update({
              selectStateKey: undefined,
              rowActionLabel: undefined,
              rowActionDisabled: undefined,
              rowActions: undefined,
            })
            return
          }
          const stateKey = block.selectStateKey ?? 'selectedRow'
          const label = block.rowActionLabel ?? 'Review'
          if (value === 'select') {
            update({ selectStateKey: stateKey, rowActionLabel: label, rowActions: undefined })
            return
          }
          if (value === 'custom') {
            let seed: StackAction[]
            if (block.rowActions && block.rowActions.length > 0) {
              seed = [...block.rowActions]
            } else {
              const firstOrch = Object.keys(env.spec.orchestrations)[0]
              seed = firstOrch
                ? [{ type: 'callOrchestration', binding: firstOrch, inputs: {} }]
                : [
                    {
                      type: 'setState',
                      key: 'lastClicked',
                      value: { $item: block.columns[0]?.key ?? 'id' },
                    },
                  ]
            }
            update({ selectStateKey: stateKey, rowActionLabel: label, rowActions: seed })
            return
          }
          if (value.startsWith('drawer:')) {
            const cardId = value.slice('drawer:'.length)
            update({
              selectStateKey: stateKey,
              rowActionLabel: label,
              rowActions: [{ type: 'navigate', cardId, presentation: 'drawer' }],
            })
            return
          }
          const cardId = value.slice('card:'.length)
          update({
            selectStateKey: stateKey,
            rowActionLabel: label,
            rowActions: [{ type: 'navigate', cardId }],
          })
        }}
      />
      {hasRowAction ? (
        <>
          <TextField
            id="insp-tbl-row-label"
            label="Row button label"
            value={block.rowActionLabel ?? 'Select'}
            onChange={(value) => update({ rowActionLabel: value.trim() || 'Select' })}
          />
          <BindDataPicker
            id="insp-tbl-select-key"
            label="Save clicked row as"
            spec={env.spec}
            value={block.selectStateKey ?? ''}
            placeholder="selectedOrder"
            hint="Use this name on the next card or drawer to show details for the clicked row."
            onChange={(value) => update({ selectStateKey: value.trim() || undefined })}
          />
          {modeValue === 'custom'
            ? renderStepsListEditor({
                idPrefix: `row-${block.id}`,
                heading: 'Steps when row button is clicked',
                emptyText: 'Add an orchestration call, drawer, or navigation step.',
                steps: block.rowActions ?? [],
                env,
                itemColumns: block.columns,
                allowOnSuccess: true,
                onChange: (rowActions) => update({ rowActions }),
              })
            : null}
          {renderPredicateRuleEditor({
            idPrefix: `insp-tbl-rowdis-${block.id}`,
            label: 'Disable row button',
            noneLabel: 'Enabled on every row',
            predicate: block.rowActionDisabled,
            spec: env.spec,
            itemColumns: block.columns,
            onChange: (rowActionDisabled) => update({ rowActionDisabled }),
          })}
        </>
      ) : null}
    </div>
  )
}

function renderTableRowRulesEditor(
  block: Extract<StackBlock, { kind: 'table' }>,
  env: InspectorEnv,
  update: (patch: Readonly<Record<string, unknown>>) => void,
): RemixNode {
  const rules = block.rowRules ?? []
  const save = (next: readonly TableRowRuleSpec[]) =>
    update({ rowRules: next.length > 0 ? next : undefined })
  return (
    <div mix={subSectionBox}>
      <div mix={subSectionHeader}>
        <span mix={subSectionTitle}>{`Conditional row highlighting (${rules.length})`}</span>
        <Button
          size="sm"
          variant="ghost"
          onPress={() => {
            const firstCol = block.columns[0]?.key ?? 'status'
            save([
              ...rules,
              {
                id: `row-rule-${rules.length + 1}`,
                tone: 'warning',
                label: 'Review row',
                when: { op: 'eq', left: { $item: firstCol }, right: '' },
              },
            ])
          }}
        >
          + Add rule
        </Button>
      </div>
      {rules.length === 0 ? (
        <p mix={[muted, metaLine]}>
          Highlight entire rows in red, amber, green, or teal when a business condition matches.
        </p>
      ) : (
        rules.map((rule, idx) => (
          <div key={rule.id} mix={ruleRowCard}>
            <div mix={ruleRowTop}>
              <span mix={ruleRowTitle}>{`Rule ${idx + 1}`}</span>
              <button
                type="button"
                aria-label={`Remove row rule ${idx + 1}`}
                mix={[miniRemoveBtn, on('click', () => save(rules.filter((_, i) => i !== idx)))]}
              >
                <Icon name="trash" size={13} />
              </button>
            </div>
            <div mix={twoUpConstraints}>
              <SelectField
                id={`insp-rowrule-tone-${rule.id}`}
                label="Row highlight"
                value={rule.tone}
                options={[
                  { value: 'danger', label: 'Red (Critical / Hold)' },
                  { value: 'warning', label: 'Amber (Warning)' },
                  { value: 'success', label: 'Green (Healthy)' },
                  { value: 'info', label: 'Teal (Highlight)' },
                ]}
                onChange={(val) =>
                  save(
                    rules.map((item, i) =>
                      i === idx ? { ...item, tone: val as TableRowRuleSpec['tone'] } : item,
                    ),
                  )
                }
              />
              <TextField
                id={`insp-rowrule-label-${rule.id}`}
                label="Hover tooltip reason"
                value={rule.label ?? ''}
                placeholder="Credit hold — review"
                onChange={(val) =>
                  save(
                    rules.map((item, i) =>
                      i === idx ? { ...item, label: val.trim() || undefined } : item,
                    ),
                  )
                }
              />
            </div>
            {renderPredicateRuleEditor({
              idPrefix: `insp-rowrule-pred-${rule.id}`,
              label: 'Highlight row when',
              noneLabel: 'Always',
              predicate: rule.when,
              spec: env.spec,
              itemColumns: block.columns,
              onChange: (nextPred) => {
                if (nextPred !== undefined) {
                  save(rules.map((item, i) => (i === idx ? { ...item, when: nextPred } : item)))
                }
              },
            })}
          </div>
        ))
      )}
    </div>
  )
}

function renderTableBlockFields(
  block: Extract<StackBlock, { kind: 'table' }>,
  env: InspectorEnv,
  update: (patch: Readonly<Record<string, unknown>>) => void,
) {
  if (env.tab === 'advanced') {
    return (
      <>
        <BindDataPicker
          id="insp-tbl-rows"
          label="Data source name"
          spec={env.spec}
          preferLists
          value={block.rowsPath}
          hint='Matches the "Save results as" name on the button that loads these rows.'
          onChange={(value) => update({ rowsPath: value })}
        />
        <SwitchField
          id="insp-tbl-addrow"
          label="Allow operators to add rows"
          hint="Adds a + Add row button for multi-line repeating grid entry."
          checked={block.allowAddRow === true}
          onChange={(checked) => update({ allowAddRow: checked ? true : undefined })}
        />
        <SwitchField
          id="insp-tbl-delrow"
          label="Allow operators to remove rows"
          hint="Adds a Remove action on each row."
          checked={block.allowDeleteRow === true}
          onChange={(checked) => update({ allowDeleteRow: checked ? true : undefined })}
        />
        {renderTableRowButtonsEditor({
          tableId: block.id,
          columns: block.columns,
          rowButtons: block.rowButtons ?? [],
          env,
          onChange: (rowButtons) => update({ rowButtons }),
        })}
      </>
    )
  }
  const filterOptions = [
    { value: '', label: 'None (no filter pills)' },
    ...block.columns.map((col) => ({
      value: col.key,
      label: col.label === col.key ? col.key : `${col.label} (${col.key})`,
    })),
  ]
  if (block.filterField && !block.columns.some((col) => col.key === block.filterField)) {
    filterOptions.push({ value: block.filterField, label: block.filterField })
  }
  return (
    <>
      <TextField
        id="insp-tbl-title"
        label="Table title"
        value={block.title}
        onChange={(value) => update({ title: value })}
      />
      <SelectField
        id="insp-tbl-filter"
        label="Filter pills by column (optional)"
        value={block.filterField ?? ''}
        options={filterOptions}
        hint="Shows quick filter pills above the table for unique values in this column."
        onChange={(value) => update({ filterField: value.trim() || undefined })}
      />
      <SelectField
        id="insp-tbl-groupby"
        label="Group rows by column (optional)"
        value={block.groupBy ?? ''}
        options={[
          { value: '', label: 'None (flat table)' },
          ...block.columns.map((col) => ({
            value: col.key,
            label: col.label === col.key ? col.key : `${col.label} (${col.key})`,
          })),
        ]}
        hint="Groups rows into collapsible buckets with counts and per-group summary subtotals."
        onChange={(value) => update({ groupBy: value.trim() || undefined })}
      />
      <TextField
        id="insp-tbl-empty"
        label="Empty state message"
        value={block.emptyMessage ?? ''}
        onChange={(value) => update({ emptyMessage: value.trim() || undefined })}
      />
      {renderStateLineageBox(
        block.rowsPath,
        env,
        'No orchestration, upload, or editable grid writes this table data yet.',
      )}
      {renderTableRowRulesEditor(block, env, update)}
      <div mix={stepsBox}>
        <span mix={areaLabel}>Table features</span>
        <SwitchField
          id="insp-tbl-searchable"
          label="Search box"
          checked={block.searchable !== false}
          onChange={(checked) => update({ searchable: checked })}
        />
        <SwitchField
          id="insp-tbl-qbe"
          label="Open JDE QBE column filter row by default"
          checked={block.qbeRow === true}
          onChange={(checked) => update({ qbeRow: checked })}
        />
        <SwitchField
          id="insp-tbl-sortable"
          label="Click column headings to sort"
          checked={block.sortable !== false}
          onChange={(checked) => update({ sortable: checked })}
        />
        <SwitchField
          id="insp-tbl-exportable"
          label="Export CSV / Excel button"
          checked={block.exportable !== false}
          onChange={(checked) => update({ exportable: checked })}
        />
        <SelectField
          id="insp-tbl-pagesize"
          label="Rows per page"
          value={String(block.pageSize ?? 25)}
          options={[
            { value: '25', label: '25 rows per page' },
            { value: '50', label: '50 rows per page' },
            { value: '100', label: '100 rows per page' },
            { value: '0', label: 'Show all rows (no paging)' },
          ]}
          onChange={(value) => {
            const parsed = Number.parseInt(value, 10)
            if (Number.isInteger(parsed) && parsed >= 0) {
              update({ pageSize: parsed })
            }
          }}
        />
      </div>
      {renderTableRowActionFields(block, env, update)}
      {renderMobileCardTemplateEditor(block, update)}
      {renderTableBulkActionEditor({
        bulk: block.bulkAction,
        columns: block.columns,
        rowsPath: block.rowsPath,
        spec: env.spec,
        onChange: (bulkAction) => update({ bulkAction }),
      })}
    </>
  )
}

interface JdeFieldPreset {
  readonly id: string
  readonly menuLabel: string
  readonly baseKey: string
  readonly field: Omit<FormFieldSpec, 'id' | 'stateKey'>
}

export const JDE_FIELD_PRESETS: readonly JdeFieldPreset[] = [
  {
    id: 'mcu',
    menuLabel: 'Branch / Plant (MCU)',
    baseKey: 'branchPlant',
    field: {
      label: 'Branch / Plant',
      kind: 'text',
      placeholder: '00030',
      hint: 'Leading spaces or zeros stay text (MCU).',
    },
  },
  {
    id: 'doco',
    menuLabel: 'Order Number (DOCO)',
    baseKey: 'orderNumber',
    field: {
      label: 'Order Number',
      kind: 'text',
      placeholder: '240118',
      hint: 'Sales, purchase, or work order number.',
    },
  },
  {
    id: 'dcto',
    menuLabel: 'Order Type (SO / OP / ST)',
    baseKey: 'orderType',
    field: {
      label: 'Order Type',
      kind: 'select',
      options: [
        { value: 'SO', label: 'SO — Sales Order' },
        { value: 'OP', label: 'OP — Purchase Order' },
        { value: 'ST', label: 'ST — Transfer Order' },
        { value: 'WO', label: 'WO — Work Order' },
      ],
    },
  },
  {
    id: 'an8',
    menuLabel: 'Address Number (AN8)',
    baseKey: 'addressNumber',
    field: {
      label: 'Address Number',
      kind: 'text',
      placeholder: '424200',
      hint: 'Customer, supplier, or employee Address Book number.',
    },
  },
  {
    id: 'litm',
    menuLabel: 'Item Number (LITM)',
    baseKey: 'itemNumber',
    field: {
      label: 'Item Number',
      kind: 'text',
      placeholder: '210-VALVE',
      hint: '2nd Item Number (LITM).',
    },
  },
  {
    id: 'hold',
    menuLabel: 'Hold Code (C1 / M1 / H1)',
    baseKey: 'holdCode',
    field: {
      label: 'Hold Code',
      kind: 'select',
      options: [
        { value: 'C1', label: 'C1 — Credit limit' },
        { value: 'M1', label: 'M1 — Margin review' },
        { value: 'H1', label: 'H1 — Manual hold' },
      ],
    },
  },
  {
    id: 'dgl',
    menuLabel: 'G/L Date (MM/DD/YYYY)',
    baseKey: 'glDate',
    field: {
      label: 'G/L Date',
      kind: 'date',
      placeholder: 'MM/DD/YYYY',
    },
  },
  {
    id: 'reason',
    menuLabel: 'Reason / Notes (Multi-line)',
    baseKey: 'reasonNotes',
    field: {
      label: 'Reason / Notes',
      kind: 'textarea',
      rows: 3,
      placeholder: 'Enter explanation for EnterpriseOne…',
    },
  },
]

function uniqueStateKey(baseKey: string, existing: ReadonlySet<string>): string {
  if (!existing.has(baseKey)) {
    return baseKey
  }
  let suffix = 2
  while (existing.has(`${baseKey}${suffix}`)) {
    suffix += 1
  }
  return `${baseKey}${suffix}`
}

function buildPresetFieldPatch(
  spec: StackSpec,
  cardId: string,
  formId: string,
  preset: JdeFieldPreset,
): { readonly patch: StackPatch; readonly next: StackSelection } {
  const existingIds = new Set<string>()
  const existingKeys = new Set<string>(Object.keys(spec.initialState))
  const visit = (blocks: readonly StackBlock[]) => {
    for (const b of blocks) {
      if (b.kind === 'form') {
        for (const f of b.fields) {
          existingIds.add(f.id)
          existingKeys.add(f.stateKey)
        }
      } else if (b.kind === 'section') {
        visit(b.blocks)
      } else if (b.kind === 'split') {
        visit(b.left)
        visit(b.right)
      }
    }
  }
  for (const c of spec.cards) {
    visit(c.blocks)
  }
  const fieldId = createUniqueId('field', preset.id, existingIds)
  const stateKey = uniqueStateKey(preset.baseKey, existingKeys)
  return {
    patch: {
      op: 'addFormField',
      cardId,
      formId,
      field: { ...preset.field, id: fieldId, stateKey },
    },
    next: { kind: 'field', cardId, formId, fieldId },
  }
}

function renderFormBlockFields(
  cardId: string,
  block: Extract<StackBlock, { kind: 'form' }>,
  env: InspectorEnv,
  update: (patch: Readonly<Record<string, unknown>>) => void,
) {
  if (env.tab === 'advanced') {
    return renderFormValidationsEditor({
      formId: block.id,
      fields: block.fields,
      validations: block.validations ?? [],
      env,
      onChange: (validations) => update({ validations }),
    })
  }
  return (
    <>
      <SelectField
        id="insp-form-cols"
        label="Column layout"
        value={String(block.columns ?? 1)}
        options={[
          { value: '1', label: '1 column (stacked)', icon: 'rows' },
          { value: '2', label: '2 columns (side by side)', icon: 'columns' },
        ]}
        onChange={(value) => update({ columns: value === '2' ? 2 : 1 })}
      />
      <div mix={stepsBox}>
        <span mix={areaLabel}>Fields ({block.fields.length})</span>
        {block.fields.length === 0 ? (
          <p mix={[muted, metaLine]}>No fields yet. Click + Add field on the canvas.</p>
        ) : (
          block.fields.map((field) => (
            <button
              key={field.id}
              type="button"
              mix={[
                listJumpBtn,
                on('click', () =>
                  env.onSelect({ kind: 'field', cardId, formId: block.id, fieldId: field.id }),
                ),
              ]}
            >
              <span mix={listJumpLabel}>{field.label || 'Untitled field'}</span>
              <span mix={listJumpMeta}>
                <span>{field.kind}</span>
                <Icon name="chevronRight" size={14} color={color.textSecondary} />
              </span>
            </button>
          ))
        )}
        <SelectField
          id="insp-form-jde-preset"
          label="Quick-add JD Edwards field"
          value=""
          options={[
            { value: '', label: '+ Add JDE field preset…' },
            ...JDE_FIELD_PRESETS.map((preset) => ({ value: preset.id, label: preset.menuLabel })),
          ]}
          onChange={(presetId) => {
            const preset = JDE_FIELD_PRESETS.find((p) => p.id === presetId)
            if (!preset) {
              return
            }
            const { patch, next } = buildPresetFieldPatch(env.spec, cardId, block.id, preset)
            env.onPatch(patch)
            env.onSelect(next)
          }}
        />
        <SelectField
          id="insp-form-jde-va-udc"
          label="JDE Visual Assist & UDC lookup (F0101 / F4101 / F0005)"
          value=""
          options={[
            { value: '', label: '+ Wire Visual Assist or UDC…' },
            ...JDE_VISUAL_ASSIST_PRESETS.map((preset) => ({
              value: preset.id,
              label: preset.menuLabel,
            })),
            { value: '__custom_udc__', label: 'Custom UDC table (F0005 00/ST)…' },
          ]}
          onChange={(presetId) => {
            const preset =
              presetId === '__custom_udc__'
                ? createCustomUdcPreset('00', 'ST', 'State / Province')
                : JDE_VISUAL_ASSIST_PRESETS.find((p) => p.id === presetId)
            if (!preset) {
              return
            }
            const { patches, next } = buildJdeLookupPresetPatches(
              env.spec,
              cardId,
              block.id,
              preset,
            )
            for (const patch of patches) {
              env.onPatch(patch)
            }
            env.onSelect(next)
          }}
        />
      </div>
      {block.actions.length > 0 ? (
        <div mix={stepsBox}>
          <span mix={areaLabel}>Buttons ({block.actions.length})</span>
          {block.actions.map((button) => (
            <button
              key={button.id}
              type="button"
              mix={[
                listJumpBtn,
                on('click', () =>
                  env.onSelect({
                    kind: 'action',
                    cardId,
                    blockId: block.id,
                    buttonId: button.id,
                  }),
                ),
              ]}
            >
              <span mix={listJumpLabel}>{button.label}</span>
              <Icon name="chevronRight" size={14} color={color.textSecondary} />
            </button>
          ))}
        </div>
      ) : null}
    </>
  )
}

function renderSectionBlockFields(
  cardId: string,
  block: Extract<StackBlock, { kind: 'section' }>,
  env: InspectorEnv,
  update: (patch: Readonly<Record<string, unknown>>) => void,
) {
  return (
    <>
      <TextField
        id="insp-sec-title"
        label="Section title"
        value={block.title}
        onChange={(value) => update({ title: value })}
      />
      <TextField
        id="insp-sec-desc"
        label="Description"
        value={block.description ?? ''}
        onChange={(value) => update({ description: value.trim() || undefined })}
      />
      <TextField
        id="insp-sec-step"
        label="Step badge number (optional)"
        value={block.step === undefined ? '' : String(block.step)}
        placeholder="None"
        hint="Enter 1, 2, 3… to show a numbered step badge, or leave blank to hide it."
        onChange={(value) => {
          const trimmed = value.trim()
          if (trimmed === '') {
            update({ step: undefined })
            return
          }
          const parsed = Number.parseInt(trimmed, 10)
          if (Number.isInteger(parsed) && parsed > 0) {
            update({ step: parsed })
          }
        }}
      />
      <div mix={stepsBox}>
        <div mix={areaLabelRow}>
          <span mix={areaLabel}>{`Blocks in this section (${block.blocks.length})`}</span>
          {env.onOpenAddBlock ? (
            <Button
              size="sm"
              variant="ghost"
              onPress={() =>
                env.onOpenAddBlock?.({
                  cardId,
                  parentBlockId: block.id,
                  label: block.title || 'section',
                })
              }
            >
              + Add block
            </Button>
          ) : null}
        </div>
        {block.blocks.length === 0 ? (
          <p mix={[muted, metaLine]}>
            Empty section. Click + Add block to place a block inside it.
          </p>
        ) : (
          block.blocks.map((child) => (
            <button
              key={child.id}
              type="button"
              mix={[
                listJumpBtn,
                on('click', () => env.onSelect({ kind: 'block', cardId, blockId: child.id })),
              ]}
            >
              <span mix={listJumpLabel}>{cardBlockSummary(child)}</span>
              <Icon name="chevronRight" size={14} color={color.textSecondary} />
            </button>
          ))
        )}
      </div>
    </>
  )
}

function renderFileUploadBlockFields(
  block: Extract<StackBlock, { kind: 'fileUpload' }>,
  env: InspectorEnv,
  update: (patch: Readonly<Record<string, unknown>>) => void,
) {
  if (env.tab === 'advanced') {
    return (
      <TextField
        id="insp-upload-target"
        label="Save uploaded rows as"
        value={block.targetStateKey}
        placeholder="uploadedRows"
        hint="Point a Data Table or Summary Metrics block at this name to display uploaded rows."
        onChange={(value) => update({ targetStateKey: value.trim() })}
      />
    )
  }
  return (
    <>
      <TextField
        id="insp-upload-title"
        label="Upload heading"
        value={block.title}
        onChange={(value) => update({ title: value })}
      />
      <TextField
        id="insp-upload-desc"
        label="Instructions (optional)"
        value={block.description ?? ''}
        onChange={(value) => update({ description: value.trim() || undefined })}
      />
      <TextField
        id="insp-upload-cols"
        label="Required column names (optional)"
        value={(block.requiredColumns ?? []).join(', ')}
        placeholder="Order, Type, Reason"
        hint="Comma-separated header names that must exist in the uploaded CSV or Excel file."
        onChange={(value) =>
          update({
            requiredColumns: value
              .split(',')
              .map((col) => col.trim())
              .filter((col) => col !== ''),
          })
        }
      />
      <TextField
        id="insp-upload-max"
        type="number"
        label="Maximum rows"
        value={block.maxRows === undefined ? '' : String(block.maxRows)}
        placeholder="500"
        onChange={(value) => {
          const parsed = parseOptionalNumber(value)
          update({ maxRows: parsed !== undefined && parsed > 0 ? Math.floor(parsed) : undefined })
        }}
      />
    </>
  )
}

function collectColumnsForRowsPath(spec: StackSpec, rowsPath: string): TableColumnSpec[] {
  const found: TableColumnSpec[] = []
  const seen = new Set<string>()
  const visit = (blocks: readonly StackBlock[]) => {
    for (const block of blocks) {
      if (block.kind === 'table' && block.rowsPath === rowsPath) {
        for (const col of block.columns) {
          if (!seen.has(col.key)) {
            seen.add(col.key)
            found.push(col)
          }
        }
      } else if (block.kind === 'section') {
        visit(block.blocks)
      } else if (block.kind === 'split') {
        visit(block.left)
        visit(block.right)
      }
    }
  }
  for (const card of spec.cards) {
    visit(card.blocks)
  }
  return found
}

function buildColumnPickerOptions(
  columns: readonly TableColumnSpec[],
  currentValue: string,
  emptyLabel?: string,
) {
  const options = emptyLabel ? [{ value: '', label: emptyLabel }] : []
  for (const col of columns) {
    options.push({
      value: col.key,
      label: col.label === col.key ? col.key : `${col.label} (${col.key})`,
    })
  }
  if (currentValue !== '' && !columns.some((col) => col.key === currentValue)) {
    options.push({ value: currentValue, label: currentValue })
  }
  return options
}

function renderColumnOrTextControl(options: {
  readonly id: string
  readonly selectLabel: string
  readonly textLabel: string
  readonly value: string
  readonly placeholder: string
  readonly columns: readonly TableColumnSpec[]
  readonly emptyLabel?: string | undefined
  readonly onChange: (value: string) => void
}) {
  if (options.columns.length > 0) {
    return (
      <SelectField
        id={options.id}
        label={options.selectLabel}
        value={options.value}
        options={buildColumnPickerOptions(options.columns, options.value, options.emptyLabel)}
        onChange={options.onChange}
      />
    )
  }
  return (
    <TextField
      id={options.id}
      label={options.textLabel}
      value={options.value}
      placeholder={options.placeholder}
      onChange={options.onChange}
    />
  )
}

function collectTableSourceOptions(
  spec: StackSpec,
  currentValue: string,
): { readonly value: string; readonly label: string }[] {
  const byPath = new Map<string, string>()
  const visit = (blocks: readonly StackBlock[]) => {
    for (const block of blocks) {
      if (block.kind === 'table' && block.rowsPath.trim() !== '' && !byPath.has(block.rowsPath)) {
        byPath.set(
          block.rowsPath,
          block.title.trim() ? `${block.title} (${block.rowsPath})` : block.rowsPath,
        )
      } else if (block.kind === 'fileUpload' && block.targetStateKey.trim() !== '') {
        if (!byPath.has(block.targetStateKey)) {
          byPath.set(block.targetStateKey, block.targetStateKey)
        }
      } else if (block.kind === 'section') {
        visit(block.blocks)
      } else if (block.kind === 'split') {
        visit(block.left)
        visit(block.right)
      }
    }
  }
  for (const card of spec.cards) {
    visit(card.blocks)
  }
  const options = [...byPath.entries()].map(([value, label]) => ({ value, label }))
  if (currentValue !== '' && !byPath.has(currentValue)) {
    options.push({ value: currentValue, label: currentValue })
  }
  return options
}

function renderChartBlockFields(
  block: Extract<StackBlock, { kind: 'chart' }>,
  env: InspectorEnv,
  update: (patch: Readonly<Record<string, unknown>>) => void,
) {
  const matchingCols = collectColumnsForRowsPath(env.spec, block.rowsPath)
  const sourceOptions = collectTableSourceOptions(env.spec, block.rowsPath)
  const effectiveAgg = block.aggregate ?? (block.valueKey ? 'sum' : 'count')
  return (
    <>
      <TextField
        id="insp-chart-title"
        label="Chart title"
        value={block.title}
        onChange={(value) => update({ title: value })}
      />
      <SelectField
        id="insp-chart-type"
        label="Chart style"
        value={block.chartType ?? 'horizontalBar'}
        options={[
          { value: 'horizontalBar', label: 'Horizontal bars' },
          { value: 'bar', label: 'Vertical columns' },
          { value: 'donut', label: 'Donut breakdown ring' },
        ]}
        onChange={(value) => {
          const next = value === 'bar' || value === 'donut' ? value : 'horizontalBar'
          update({ chartType: next })
        }}
      />
      {sourceOptions.length > 0 ? (
        <SelectField
          id="insp-chart-rows"
          label="Table data source"
          value={block.rowsPath}
          options={sourceOptions}
          onChange={(value) => update({ rowsPath: value.trim() })}
        />
      ) : (
        <TextField
          id="insp-chart-rows"
          label="Data rows source"
          value={block.rowsPath}
          placeholder="orders"
          onChange={(value) => update({ rowsPath: value.trim() })}
        />
      )}
      {renderColumnOrTextControl({
        id: 'insp-chart-label',
        selectLabel: 'Group by column',
        textLabel: 'Group by field',
        value: block.labelKey,
        placeholder: 'F4201_HOLD',
        columns: matchingCols,
        onChange: (value) => update({ labelKey: value.trim() }),
      })}
      <SelectField
        id="insp-chart-agg"
        label="Calculation"
        value={effectiveAgg}
        options={[
          { value: 'count', label: 'Count rows' },
          { value: 'sum', label: 'Sum column' },
          { value: 'avg', label: 'Average column' },
        ]}
        onChange={(value) => {
          const aggregate = value === 'sum' || value === 'avg' ? value : 'count'
          update({ aggregate })
        }}
      />
      {effectiveAgg !== 'count'
        ? renderColumnOrTextControl({
            id: 'insp-chart-val',
            selectLabel: 'Numeric value column',
            textLabel: 'Numeric value field',
            value: block.valueKey ?? '',
            placeholder: 'F4201_OTOT',
            columns: matchingCols,
            emptyLabel: 'Choose column…',
            onChange: (value) => update({ valueKey: value.trim() || undefined }),
          })
        : null}
      <SelectField
        id="insp-chart-filter-key"
        label="Click bar to filter (cross-filter)"
        value={block.filterStateKey ?? ''}
        options={[
          { value: '', label: 'None (display only)' },
          ...collectKnownStateKeys(env.spec).map((opt) => ({
            value: opt.key,
            label: opt.label,
          })),
        ]}
        hint="Clicking a bar sets this state field (and filters any table using it)."
        onChange={(value) => update({ filterStateKey: value.trim() || undefined })}
      />
      {env.tab === 'advanced' ? (
        <SelectField
          id="insp-chart-fmt"
          label="Value format"
          value={block.format ?? 'number'}
          options={[
            { value: 'number', label: 'Number' },
            { value: 'currency', label: 'Currency ($)' },
            { value: 'percent', label: 'Percent (%)' },
          ]}
          onChange={(value) => {
            const format = value === 'currency' || value === 'percent' ? value : 'number'
            update({ format })
          }}
        />
      ) : null}
    </>
  )
}

function renderRawResponseBlockFields(
  block: Extract<StackBlock, { kind: 'rawResponse' }>,
  env: InspectorEnv,
  update: (patch: Readonly<Record<string, unknown>>) => void,
) {
  if (env.tab === 'advanced') {
    return (
      <TextField
        id="insp-raw-path"
        label="Saved reply name"
        value={block.valuePath}
        hint='Matches the "Save results as" name on the button that runs the orchestration.'
        onChange={(value) => update({ valuePath: value })}
      />
    )
  }
  return (
    <TextField
      id="insp-raw-label"
      label="Expandable section label"
      value={block.label}
      onChange={(value) => update({ label: value })}
    />
  )
}

function renderMetricsBlockFields(
  block: Extract<StackBlock, { kind: 'metrics' }>,
  env: InspectorEnv,
  update: (patch: Readonly<Record<string, unknown>>) => void,
) {
  return (
    <>
      <TextField
        id="insp-metrics-title"
        label="Metrics heading (optional)"
        value={block.title ?? ''}
        onChange={(value) => update({ title: value.trim() || undefined })}
      />
      {renderMetricsItemsEditor({
        items: block.items,
        spec: env.spec,
        onChange: (items) => update({ items }),
      })}
    </>
  )
}

const BLOCK_FIELDS_RENDERER: {
  readonly [K in StackBlock['kind']]: (
    cardId: string,
    block: Extract<StackBlock, { kind: K }>,
    env: InspectorEnv,
    update: (patch: Readonly<Record<string, unknown>>) => void,
  ) => RemixNode
} = {
  section: (c, b, e, u) => renderSectionBlockFields(c, b, e, u),
  split: (c, b, e, u) => renderSplitBlockFields(c, b, e, u),
  form: (c, b, e, u) => renderFormBlockFields(c, b, e, u),
  table: (_c, b, e, u) => renderTableBlockFields(b, e, u),
  banner: (_c, b, e, u) => renderBannerBlockFields(b, e, u),
  facts: (_c, b, e, u) => renderFactsBlockFields(b, e, u),
  metrics: (_c, b, e, u) => renderMetricsBlockFields(b, e, u),
  rawResponse: (_c, b, e, u) => renderRawResponseBlockFields(b, e, u),
  chart: (_c, b, e, u) => renderChartBlockFields(b, e, u),
  attachments: (_c, b, e, u) => renderAttachmentsBlockFields(b, e, u),
  fileUpload: (_c, b, e, u) => renderFileUploadBlockFields(b, e, u),
  actions: (_c, b, _e, u) => (
    <>
      <SelectField
        id="insp-actions-layout"
        label="Display style"
        value={b.layout ?? 'buttons'}
        options={[
          { value: 'buttons', label: 'Horizontal button bar' },
          { value: 'tiles', label: 'UX One Springboard tiles (JDE app launchpad)' },
        ]}
        onChange={(value) => u({ layout: value === 'tiles' ? 'tiles' : 'buttons' })}
      />
      <p mix={[muted, metaLine]}>
        Click any button or tile on the canvas to edit its label, JDE app badge, or actions.
      </p>
    </>
  ),
  decisionBar: (_c, b, e, u) => {
    const policyOptions = Object.entries(e.spec.approvals ?? {}).map(([id, p]) => ({
      value: id,
      label: `${p.label} (${id})`,
    }))
    return (
      <>
        <TextField
          id="insp-decision-title"
          label="Heading"
          value={b.title ?? ''}
          onChange={(value) => u({ title: value.trim() || undefined })}
        />
        {policyOptions.length > 0 ? (
          <SelectField
            id="insp-decision-policy"
            label="Approval policy"
            value={b.policyId}
            options={policyOptions}
            onChange={(value) => u({ policyId: value })}
          />
        ) : (
          <TextField
            id="insp-decision-policy"
            label="Approval policy ID"
            value={b.policyId}
            onChange={(value) => u({ policyId: value.trim() })}
          />
        )}
        <SwitchField
          id="insp-decision-sla"
          label="Show SLA countdown badge"
          checked={b.showSla !== false}
          onChange={(checked) => u({ showSla: checked })}
        />
      </>
    )
  },
}

function renderBlockKindFields(
  cardId: string,
  block: StackBlock,
  env: InspectorEnv,
  update: (patch: Readonly<Record<string, unknown>>) => void,
) {
  const fn = BLOCK_FIELDS_RENDERER[block.kind] as (
    c: string,
    b: StackBlock,
    e: InspectorEnv,
    u: (patch: Readonly<Record<string, unknown>>) => void,
  ) => RemixNode
  return fn(cardId, block, env, update)
}

const ADVANCED_BLOCK_KINDS: ReadonlySet<StackBlock['kind']> = new Set([
  'form',
  'table',
  'rawResponse',
  'fileUpload',
  'chart',
  'attachments',
])

function renderCrossCardTransferBox(cardId: string, blockId: string, env: InspectorEnv): RemixNode {
  const otherCards = env.spec.cards.filter((c) => c.id !== cardId)
  if (otherCards.length === 0) {
    return null
  }
  const transfer = (targetCardId: string, mode: 'copy' | 'move') => {
    if (targetCardId === '') {
      return
    }
    const plan = buildTransferBlockToCardPatches(env.spec, cardId, blockId, targetCardId, mode)
    if (!plan) {
      return
    }
    for (const patch of plan.patches) {
      env.onPatch(patch)
    }
    env.onSelect(plan.nextSelection)
  }
  return (
    <div mix={stepsBox}>
      <span mix={areaLabel}>Copy or move to another card</span>
      <SelectField
        id={`insp-blk-copy-card-${blockId}`}
        label="Copy block to card"
        value=""
        options={[
          { value: '', label: 'Copy to card…' },
          ...otherCards.map((c) => ({ value: c.id, label: c.title })),
        ]}
        onChange={(targetCardId) => transfer(targetCardId, 'copy')}
      />
      <SelectField
        id={`insp-blk-move-card-${blockId}`}
        label="Move block to card"
        value=""
        options={[
          { value: '', label: 'Move to card…' },
          ...otherCards.map((c) => ({ value: c.id, label: c.title })),
        ]}
        onChange={(targetCardId) => transfer(targetCardId, 'move')}
      />
    </div>
  )
}

export function renderBlockInspector(cardId: string, block: StackBlock, env: InspectorEnv) {
  const update = (patch: Readonly<Record<string, unknown>>) =>
    env.onPatch({ op: 'updateBlock', cardId, blockId: block.id, patch })

  return (
    <div mix={formGrid}>
      {env.tab === 'setup' ? renderBlockKindFields(cardId, block, env, update) : null}
      {env.tab === 'advanced' ? (
        <>
          {ADVANCED_BLOCK_KINDS.has(block.kind)
            ? renderBlockKindFields(cardId, block, env, update)
            : null}
          {renderPredicateRuleEditor({
            idPrefix: `insp-blk-vis-${block.id}`,
            label: 'Show this block',
            noneLabel: 'Always visible',
            predicate: block.visible,
            spec: env.spec,
            onChange: (visible) => update({ visible }),
          })}
          {renderCrossCardTransferBox(cardId, block.id, env)}
        </>
      ) : null}
    </div>
  )
}

function renderDefaultFieldControl(field: FormFieldSpec, env: InspectorEnv) {
  const current = env.spec.initialState[field.stateKey]
  const setDefault = (value: unknown) =>
    env.onPatch({ op: 'setInitialValue', key: field.stateKey, value })

  if (field.kind === 'switch') {
    return (
      <SwitchField
        id="insp-field-default"
        label="Turned on by default"
        checked={current === true}
        onChange={(checked) => setDefault(checked ? true : undefined)}
      />
    )
  }
  if (field.kind === 'select') {
    const strVal = typeof current === 'string' || typeof current === 'number' ? String(current) : ''
    return (
      <SelectField
        id="insp-field-default"
        label="Default selection"
        value={strVal}
        options={[
          { value: '', label: 'None (start blank)' },
          ...(field.options ?? []).map((opt) => ({ value: opt.value, label: opt.label })),
        ]}
        onChange={(value) => setDefault(value === '' ? undefined : value)}
      />
    )
  }
  const strVal =
    typeof current === 'string' || typeof current === 'number' || typeof current === 'boolean'
      ? String(current)
      : ''
  return (
    <TextField
      id="insp-field-default"
      label="Default value"
      value={strVal}
      placeholder={field.kind === 'date' ? 'MM/DD/YYYY' : 'Blank by default'}
      onChange={(value) => setDefault(value === '' ? undefined : value)}
    />
  )
}

function parseOptionalNumber(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return undefined
  }
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : undefined
}

function renderFieldConstraintControls(
  field: FormFieldSpec,
  update: (patch: Partial<Omit<FormFieldSpec, 'id'>>) => void,
) {
  if (field.kind === 'text' || field.kind === 'textarea') {
    return (
      <div mix={twoUpConstraints}>
        <TextField
          id="insp-field-maxlen"
          type="number"
          label="Max characters"
          value={field.maxLength === undefined ? '' : String(field.maxLength)}
          placeholder="No limit"
          onChange={(val) => {
            const parsed = parseOptionalNumber(val)
            update({
              maxLength: parsed !== undefined && parsed > 0 ? Math.floor(parsed) : undefined,
            })
          }}
        />
        {field.kind === 'textarea' ? (
          <TextField
            id="insp-field-rows"
            type="number"
            label="Visible rows"
            value={field.rows === undefined ? '3' : String(field.rows)}
            min={2}
            max={12}
            onChange={(val) => {
              const parsed = parseOptionalNumber(val)
              if (parsed !== undefined && parsed >= 2 && parsed <= 12) {
                update({ rows: Math.floor(parsed) })
              }
            }}
          />
        ) : null}
      </div>
    )
  }
  if (field.kind === 'number' || field.kind === 'quantity') {
    return (
      <div mix={twoUpConstraints}>
        <TextField
          id="insp-field-min"
          type="number"
          label="Minimum"
          value={field.min === undefined ? '' : String(field.min)}
          placeholder="Any"
          onChange={(val) => update({ min: parseOptionalNumber(val) })}
        />
        <TextField
          id="insp-field-max"
          type="number"
          label="Maximum"
          value={field.max === undefined ? '' : String(field.max)}
          placeholder="Any"
          onChange={(val) => update({ max: parseOptionalNumber(val) })}
        />
      </div>
    )
  }
  return null
}

const VALID_FIELD_KINDS: ReadonlySet<string> = new Set<FormFieldSpec['kind']>([
  'text',
  'textarea',
  'number',
  'quantity',
  'scan',
  'select',
  'lookup',
  'date',
  'switch',
  'signature',
  'location',
  'rfidBatch',
  'scaleWeight',
])

function isFieldKind(value: string): value is FormFieldSpec['kind'] {
  return VALID_FIELD_KINDS.has(value)
}

function renderLookupFieldConfig(
  field: FormFieldSpec,
  env: InspectorEnv,
  update: (patch: Partial<Omit<FormFieldSpec, 'id'>>) => void,
) {
  const queryOrchs = Object.entries(env.spec.orchestrations).filter(([, b]) => b.mode === 'query')
  return (
    <div mix={stepsBox}>
      <span mix={areaLabel}>Live JD Edwards lookup (optional)</span>
      <SelectField
        id="insp-field-lookup-binding"
        label="Search orchestration as operator types"
        value={field.lookupBinding ?? ''}
        options={[
          { value: '', label: 'Filter choices below locally (no live call)' },
          ...queryOrchs.map(([key, b]) => ({ value: key, label: `${b.label} (${b.name})` })),
        ]}
        onChange={(value) =>
          update({
            lookupBinding: value || undefined,
            lookupQueryInput: value ? (field.lookupQueryInput ?? 'Search_Text') : undefined,
          })
        }
      />
      {field.lookupBinding ? (
        <>
          <TextField
            id="insp-field-lookup-input"
            label="Search input name"
            value={field.lookupQueryInput ?? 'Search_Text'}
            onChange={(v) => update({ lookupQueryInput: v.trim() || 'Search_Text' })}
          />
          <TextField
            id="insp-field-lookup-valkey"
            label="Value column"
            value={field.lookupValueKey ?? ''}
            placeholder="F0101_AN8"
            onChange={(v) => update({ lookupValueKey: v.trim() || undefined })}
          />
          <TextField
            id="insp-field-lookup-lblkey"
            label="Display label column"
            value={field.lookupLabelKey ?? ''}
            placeholder="F0101_ALPH"
            onChange={(v) => update({ lookupLabelKey: v.trim() || undefined })}
          />
        </>
      ) : (
        renderDropdownChoicesEditor({ field, spec: env.spec, onUpdate: update })
      )}
    </div>
  )
}

function renderStateLineageBox(stateKey: string, env: InspectorEnv, emptyLabel: string): RemixNode {
  const lineage = analyzeStackDataFlow(env.spec).byStateKey[stateKey]
  const refs = lineage ? [...lineage.writers, ...lineage.readers] : []
  return (
    <div mix={subSectionBox}>
      <span mix={subSectionTitle}>{`Data lineage for "${stateKey}" (${refs.length})`}</span>
      {refs.length === 0 ? (
        <p mix={[muted, metaLine]}>{emptyLabel}</p>
      ) : (
        <div mix={lineageChipWrap}>
          {refs.map((refItem, idx) => (
            <button
              key={`${refItem.role}-${refItem.label}-${idx}`}
              type="button"
              mix={[lineageChipBtn, on('click', () => env.onSelect(refItem.selection))]}
            >
              <span>{refItem.role === 'writer' ? 'Writes:' : 'Reads:'}</span>
              <strong>{refItem.label}</strong>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function renderResourceUsagesBox(
  target: ResourceUsageTarget,
  emptyLabel: string,
  env: InspectorEnv,
) {
  const usages = findResourceUsages(env.spec, target)
  return (
    <div mix={stepsBox}>
      <span mix={areaLabel}>{`Used by (${usages.length})`}</span>
      {usages.length === 0 ? (
        <p mix={[muted, metaLine]}>{emptyLabel}</p>
      ) : (
        usages.map((usage, idx) => (
          <button
            key={`${usage.label}-${usage.context}-${idx}`}
            type="button"
            mix={[listJumpBtn, on('click', () => env.onSelect(usage.selection))]}
          >
            <span mix={listJumpLabel}>{usage.label}</span>
            <span mix={listJumpMeta}>
              <span>{usage.context}</span>
              <Icon name="chevronRight" size={14} color={color.textSecondary} />
            </span>
          </button>
        ))
      )}
    </div>
  )
}

const PLACEHOLDER_FIELD_KINDS = new Set<FormFieldSpec['kind']>([
  'text',
  'textarea',
  'number',
  'quantity',
  'scan',
  'select',
  'lookup',
])

function isFieldFullSpan(field: FormFieldSpec): boolean {
  return field.colSpan === 2 || (field.colSpan === undefined && field.kind === 'textarea')
}

function renderEnterpriseFieldKindConfig(
  field: FormFieldSpec,
  update: (patch: Partial<Omit<FormFieldSpec, 'id'>>) => void,
): RemixNode | undefined {
  if (field.kind === 'location') {
    return renderLocationFieldConfig(field, update)
  }
  if (field.kind === 'signature') {
    return renderSignatureFieldConfig(field)
  }
  if (field.kind === 'rfidBatch') {
    return renderRfidBatchFieldConfig(field, update)
  }
  if (field.kind === 'scaleWeight') {
    return renderScaleWeightFieldConfig(field, update)
  }
  return undefined
}

function renderFieldKindSpecificConfig(
  field: FormFieldSpec,
  env: InspectorEnv,
  update: (patch: Partial<Omit<FormFieldSpec, 'id'>>) => void,
): RemixNode {
  const enterprise = renderEnterpriseFieldKindConfig(field, update)
  if (enterprise !== undefined) {
    return enterprise
  }
  if (field.kind === 'quantity') {
    return renderQuantityFieldConfig(field, env.spec, update)
  }
  if (field.kind === 'scan') {
    return (
      <>
        <ScanFieldConfigPanel field={field} spec={env.spec} onUpdate={update} />
        <Gs1MapConfigPanel field={field} spec={env.spec} onUpdate={update} />
      </>
    )
  }
  if (field.kind === 'select') {
    return renderDropdownChoicesEditor({ field, spec: env.spec, onUpdate: update })
  }
  if (field.kind === 'lookup') {
    return renderLookupFieldConfig(field, env, update)
  }
  return null
}

function fieldProvenanceLabel(field: FormFieldSpec): string {
  if (field.metadataSource === 'jde' && field.ddAlias) {
    return `JDE DD · ${field.ddAlias}`
  }
  return field.ddAlias ? `DD · ${field.ddAlias} (inferred)` : 'Manual / inferred'
}

function renderFieldDataDictionaryBox(
  field: FormFieldSpec,
  env: InspectorEnv,
  update: (patch: Partial<Omit<FormFieldSpec, 'id'>>) => void,
): RemixNode {
  const provenanceLabel = fieldProvenanceLabel(field)
  return (
    <div mix={subSectionBox} data-dd-metadata-box="true">
      <div mix={btnRow}>
        <span mix={subSectionTitle}>JD Edwards Data Dictionary</span>
        <span mix={metaLine}>{provenanceLabel}</span>
      </div>
      <SelectField
        id="insp-field-dd-alias"
        label="Populate from DD alias"
        value={field.ddAlias ?? ''}
        options={[
          { value: '', label: 'Select a JDE Data Dictionary alias…' },
          ...JDE_DATA_DICTIONARY.map((entry) => ({
            value: entry.alias,
            label: `${entry.alias} — ${entry.label}${entry.udc ? ` (UDC ${entry.udc.productCode}/${entry.udc.userDefinedCodes})` : ''}`,
          })),
        ]}
        onChange={(alias) => {
          const entry = JDE_DATA_DICTIONARY.find((d) => d.alias === alias)
          if (!entry) {
            return
          }
          update({
            ddAlias: entry.alias,
            label: entry.label,
            kind: entry.fieldKind,
            maxLength: entry.maxLength,
            decimals: entry.decimals,
            metadataSource: 'jde',
            placeholder: `e.g. ${entry.sampleValue}`,
            ...(entry.udc
              ? { udc: { sy: entry.udc.productCode, rt: entry.udc.userDefinedCodes } }
              : {}),
          })
        }}
      />
      {field.udc ? (
        <Button
          size="sm"
          variant="secondary"
          onPress={() => {
            const udc = field.udc
            if (!udc) {
              return
            }
            const direct = buildDirectF0005UdcBinding(udc.sy, udc.rt)
            env.onPatch({ op: 'setOrchestration', key: direct.key, binding: direct.binding })
          }}
        >
          {`Wire direct F0005 lookup (${field.udc.sy}/${field.udc.rt})`}
        </Button>
      ) : null}
    </div>
  )
}

export function renderFieldInspector(
  cardId: string,
  formId: string,
  field: FormFieldSpec,
  env: InspectorEnv,
) {
  const update = (patch: Partial<Omit<FormFieldSpec, 'id'>>) =>
    env.onPatch({ op: 'updateFormField', cardId, formId, fieldId: field.id, patch })

  return (
    <div mix={formGrid}>
      {env.tab === 'setup' ? (
        <>
          {renderFieldDataDictionaryBox(field, env, update)}
          <TextField
            id="insp-field-label"
            label="Label"
            value={field.label}
            onChange={(value) => update({ label: value })}
          />
          <SelectField
            id="insp-field-kind"
            label="Input type"
            value={field.kind}
            options={[
              { value: 'text', label: 'Text input', icon: 'type' },
              { value: 'textarea', label: 'Multi-line notes', icon: 'alignLeft' },
              { value: 'number', label: 'Number', icon: 'hash' },
              { value: 'quantity', label: 'Quantity (+ / − stepper)', icon: 'hash' },
              { value: 'scan', label: 'Barcode / Wedge Scan', icon: 'search' },
              { value: 'select', label: 'Dropdown select', icon: 'list' },
              { value: 'lookup', label: 'Searchable lookup (type-ahead)', icon: 'search' },
              { value: 'date', label: 'JDE Date (MM/DD/YYYY)', icon: 'calendar' },
              { value: 'switch', label: 'Toggle switch', icon: 'toggleRight' },
              { value: 'signature', label: 'Signature / Proof of Delivery', icon: 'type' },
              { value: 'location', label: 'GPS Location / Geofence', icon: 'search' },
              { value: 'rfidBatch', label: 'UHF RFID Batch (Zebra RFD40/8500)', icon: 'rows' },
              { value: 'scaleWeight', label: 'Weigh Scale (Gross / Tare / Net)', icon: 'hash' },
            ]}
            onChange={(value) => {
              if (isFieldKind(value)) {
                update({ kind: value })
              }
            }}
          />
          {renderDefaultFieldControl(field, env)}
          {PLACEHOLDER_FIELD_KINDS.has(field.kind) ? (
            <TextField
              id="insp-field-placeholder"
              label="Placeholder"
              value={field.placeholder ?? ''}
              onChange={(value) => update({ placeholder: value.trim() || undefined })}
            />
          ) : null}
          <TextField
            id="insp-field-hint"
            label="Helper hint"
            value={field.hint ?? ''}
            onChange={(value) => update({ hint: value.trim() || undefined })}
          />
          <SwitchField
            id="insp-field-required"
            label="Required field"
            checked={field.required === true}
            onChange={(checked) => update({ required: checked })}
          />
          <SwitchField
            id="insp-field-colspan"
            label="Full width (span 2 columns)"
            checked={isFieldFullSpan(field)}
            onChange={(checked) => update({ colSpan: checked ? 2 : 1 })}
          />
          {renderFieldConstraintControls(field, update)}
          {renderFieldKindSpecificConfig(field, env, update)}
          {renderStateLineageBox(
            field.stateKey,
            env,
            'Not yet connected to any lookup, button, or display block.',
          )}
        </>
      ) : (
        <>
          <TextField
            id="insp-field-statekey"
            label="Saved field name"
            value={field.stateKey}
            hint="Used to connect this input to an orchestration or show its value on another card."
            onChange={(value) => update({ stateKey: value.trim() || field.stateKey })}
          />
          {renderPredicateRuleEditor({
            idPrefix: `insp-fld-vis-${field.id}`,
            label: 'Show this field',
            noneLabel: 'Always visible',
            predicate: field.visible,
            spec: env.spec,
            onChange: (visible) => update({ visible }),
          })}
          {renderPredicateRuleEditor({
            idPrefix: `insp-fld-dis-${field.id}`,
            label: 'Disable this field',
            noneLabel: 'Always enabled',
            predicate: field.disabled,
            spec: env.spec,
            onChange: (disabled) => update({ disabled }),
          })}
          {field.kind === 'scan'
            ? renderStepsListEditor({
                idPrefix: `fld-scan-${field.id}`,
                heading: 'When a barcode is scanned',
                emptyText: 'Add a lookup or state action to run after each barcode scan.',
                steps: field.onScan ?? [],
                env,
                allowOnSuccess: false,
                onChange: (onScan) => update({ onScan: onScan.length > 0 ? onScan : undefined }),
              })
            : null}
          {renderStepsListEditor({
            idPrefix: `fld-chg-${field.id}`,
            heading: 'When this field changes (read-only)',
            emptyText: 'Add a read-only lookup or saved value update when this field changes.',
            steps: field.onChange ?? [],
            env,
            allowOnSuccess: false,
            onChange: (onChange) =>
              update({ onChange: onChange.length > 0 ? onChange : undefined }),
          })}
          {renderResourceUsagesBox(
            { kind: 'stateKey', stateKey: field.stateKey },
            'No buttons, lookups, or rules reference this field yet.',
            env,
          )}
        </>
      )}
    </div>
  )
}

function columnValueMode(column: TableColumnSpec): 'formula' | 'template' | 'plain' {
  if (column.formula !== undefined) {
    return 'formula'
  }
  if (column.template !== undefined && column.template.trim() !== '') {
    return 'template'
  }
  return 'plain'
}

function parseInlineChoiceLines(raw: string): { readonly value: string; readonly label: string }[] {
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      const eq = line.indexOf('=')
      if (eq <= 0) {
        return { value: line, label: line }
      }
      const val = line.slice(0, eq).trim()
      const lbl = line.slice(eq + 1).trim() || val
      return { value: val, label: lbl }
    })
}

function renderInlineEditControls(
  column: TableColumnSpec,
  update: (patch: Partial<TableColumnSpec>) => void,
) {
  return (
    <>
      <SwitchField
        id="insp-col-editable"
        label="Allow operator to edit cell inline"
        hint="Operators can fix values directly in the table before running a bulk action."
        checked={column.editable === true}
        onChange={(editable) => update({ editable: editable || undefined })}
      />
      {column.editable === true ? (
        <>
          <SelectField
            id="insp-col-edittype"
            label="Inline editor type"
            value={column.editType ?? 'text'}
            options={[
              { value: 'text', label: 'Text input' },
              { value: 'number', label: 'Number input' },
              { value: 'select', label: 'Dropdown select' },
            ]}
            onChange={(value) => {
              if (value === 'number') {
                update({ editType: 'number', editOptions: undefined })
              } else if (value === 'select') {
                update({
                  editType: 'select',
                  editOptions: column.editOptions ?? [{ value: 'OK', label: 'OK' }],
                })
              } else {
                update({ editType: undefined, editOptions: undefined })
              }
            }}
          />
          {column.editType === 'select' ? (
            <div mix={stepsBox}>
              <span mix={areaLabel}>Dropdown choices (one per line: value=Label)</span>
              <textarea
                id="insp-col-editoptions"
                rows={3}
                value={(column.editOptions ?? [])
                  .map((opt) => (opt.label === opt.value ? opt.value : `${opt.value}=${opt.label}`))
                  .join('\n')}
                placeholder={'APPR=Approved\nHOLD=Keep on hold'}
                mix={[
                  input,
                  proseArea,
                  on('input', (event) =>
                    update({ editOptions: parseInlineChoiceLines(event.currentTarget.value) }),
                  ),
                ]}
              />
            </div>
          ) : null}
          <SwitchField
            id="insp-col-required"
            label="Required cell (block submit if blank)"
            checked={column.required === true}
            onChange={(required) => update({ required: required || undefined })}
          />
          {column.editType === 'number' ? (
            <div mix={twoUpConstraints}>
              <TextField
                id="insp-col-min"
                label="Minimum value"
                type="number"
                value={column.min !== undefined ? String(column.min) : ''}
                onChange={(val) => update({ min: val.trim() === '' ? undefined : Number(val) })}
              />
              <TextField
                id="insp-col-max"
                label="Maximum value"
                type="number"
                value={column.max !== undefined ? String(column.max) : ''}
                onChange={(val) => update({ max: val.trim() === '' ? undefined : Number(val) })}
              />
            </div>
          ) : (
            <TextField
              id="insp-col-maxlen"
              label="Max length (optional)"
              type="number"
              value={column.maxLength !== undefined ? String(column.maxLength) : ''}
              onChange={(val) => {
                const parsed = Number.parseInt(val, 10)
                update({ maxLength: Number.isInteger(parsed) && parsed > 0 ? parsed : undefined })
              }}
            />
          )}
        </>
      ) : null}
    </>
  )
}

function findTableColumnsOnCard(
  spec: StackSpec,
  cardId: string,
  tableId: string,
): readonly TableColumnSpec[] {
  const card = spec.cards.find((c) => c.id === cardId)
  if (!card) {
    return []
  }
  const search = (blocks: readonly StackBlock[]): readonly TableColumnSpec[] | undefined => {
    for (const block of blocks) {
      if (block.kind === 'table' && block.id === tableId) {
        return block.columns
      }
      if (block.kind === 'section') {
        const found = search(block.blocks)
        if (found) {
          return found
        }
      } else if (block.kind === 'split') {
        const found = search(block.left) ?? search(block.right)
        if (found) {
          return found
        }
      }
    }
    return undefined
  }
  return search(card.blocks) ?? []
}

function renderColumnValueSource(
  spec: StackSpec,
  column: TableColumnSpec,
  tableColumns: readonly TableColumnSpec[],
  update: (patch: Partial<TableColumnSpec>) => void,
) {
  const mode = columnValueMode(column)
  const formulaCols = tableColumns.filter((c) => c.key !== column.key)
  const pickerCols = formulaCols.length > 0 ? formulaCols : tableColumns
  return (
    <div mix={stepsBox}>
      <SelectField
        id="insp-col-mode"
        label="Cell value source"
        value={mode}
        options={[
          { value: 'plain', label: 'Single JD Edwards column' },
          { value: 'template', label: 'Combined text template ({{A}}-{{B}})' },
          { value: 'formula', label: 'Calculated math formula (A × B, A + B…)' },
        ]}
        onChange={(value) => {
          if (value === 'plain') {
            update({ template: undefined, formula: undefined })
          } else if (value === 'template') {
            update({
              formula: undefined,
              editable: undefined,
              template: column.template ?? `{{${column.key}}}`,
            })
          } else {
            const firstCol = pickerCols[0]?.key ?? column.key
            const secondCol = pickerCols[1]?.key ?? firstCol
            update({
              template: undefined,
              editable: undefined,
              formula: column.formula ?? { op: 'mul', leftKey: firstCol, rightKey: secondCol },
            })
          }
        }}
      />
      {mode === 'template' ? (
        <>
          <TemplateField
            id="insp-col-template"
            label="Template expression"
            spec={spec}
            itemColumns={tableColumns}
            bareRowColumns
            value={column.template ?? ''}
            placeholder="{{F4201_DOCO}}-{{F4201_DCTO}}"
            hint="Type {{ to combine any columns on the same row."
            onChange={(value) => update({ template: value })}
          />
          <SwitchField
            id="insp-col-required"
            label="Required cell (block submit if blank)"
            checked={column.required === true}
            onChange={(required) => update({ required: required || undefined })}
          />
          {column.editType === 'number' ? (
            <div mix={twoUpConstraints}>
              <TextField
                id="insp-col-min"
                label="Minimum value"
                type="number"
                value={column.min !== undefined ? String(column.min) : ''}
                onChange={(val) => update({ min: val.trim() === '' ? undefined : Number(val) })}
              />
              <TextField
                id="insp-col-max"
                label="Maximum value"
                type="number"
                value={column.max !== undefined ? String(column.max) : ''}
                onChange={(val) => update({ max: val.trim() === '' ? undefined : Number(val) })}
              />
            </div>
          ) : (
            <TextField
              id="insp-col-maxlen"
              label="Max length (optional)"
              type="number"
              value={column.maxLength !== undefined ? String(column.maxLength) : ''}
              onChange={(val) => {
                const parsed = Number.parseInt(val, 10)
                update({ maxLength: Number.isInteger(parsed) && parsed > 0 ? parsed : undefined })
              }}
            />
          )}
        </>
      ) : null}
      {mode === 'formula' && column.formula ? (
        <>
          {renderColumnOrTextControl({
            id: 'insp-col-fleft',
            selectLabel: 'First column',
            textLabel: 'First column',
            value: column.formula.leftKey,
            placeholder: 'F4211_UORG',
            columns: pickerCols,
            onChange: (leftKey) =>
              column.formula && update({ formula: { ...column.formula, leftKey: leftKey.trim() } }),
          })}
          <SelectField
            id="insp-col-fop"
            label="Operation"
            value={column.formula.op}
            options={[
              { value: 'mul', label: 'Multiply (×)' },
              { value: 'add', label: 'Add (+)' },
              { value: 'sub', label: 'Subtract (−)' },
              { value: 'div', label: 'Divide (÷)' },
            ]}
            onChange={(op) =>
              column.formula &&
              update({ formula: { ...column.formula, op: op as ColumnFormulaOp } })
            }
          />
          {renderColumnOrTextControl({
            id: 'insp-col-fright',
            selectLabel: 'Second column',
            textLabel: 'Second column',
            value: column.formula.rightKey,
            placeholder: 'F4211_UPRC',
            columns: pickerCols,
            onChange: (rightKey) =>
              column.formula &&
              update({ formula: { ...column.formula, rightKey: rightKey.trim() } }),
          })}
        </>
      ) : null}
      {mode === 'plain' ? renderInlineEditControls(column, update) : null}
    </div>
  )
}

function renderColumnPositionRow(
  cardId: string,
  tableId: string,
  column: TableColumnSpec,
  tableColumns: readonly TableColumnSpec[],
  env: InspectorEnv,
): RemixNode {
  const index = tableColumns.findIndex((c) => c.key === column.key)
  if (index < 0) {
    return null
  }
  return (
    <div mix={btnRow}>
      <Button
        size="sm"
        variant="secondary"
        disabled={index === 0}
        onPress={() =>
          env.onPatch({
            op: 'moveTableColumn',
            cardId,
            tableId,
            columnKey: column.key,
            direction: -1,
          })
        }
      >
        ← Move left
      </Button>
      <Button
        size="sm"
        variant="secondary"
        disabled={index >= tableColumns.length - 1}
        onPress={() =>
          env.onPatch({
            op: 'moveTableColumn',
            cardId,
            tableId,
            columnKey: column.key,
            direction: 1,
          })
        }
      >
        Move right →
      </Button>
    </div>
  )
}

export function renderColumnInspector(
  cardId: string,
  tableId: string,
  column: TableColumnSpec,
  env: InspectorEnv,
) {
  const update = (patch: Partial<TableColumnSpec>) =>
    env.onPatch({ op: 'updateTableColumn', cardId, tableId, columnKey: column.key, patch })
  const tableColumns = findTableColumnsOnCard(env.spec, cardId, tableId)

  return (
    <div mix={formGrid}>
      <TextField
        id="insp-col-label"
        label="Column heading"
        value={column.label}
        onChange={(value) => update({ label: value })}
      />
      <TextField
        id="insp-col-key"
        label="JD Edwards column name"
        value={column.key}
        onChange={(value) => {
          const clean = value.trim()
          if (clean !== '') {
            update({ key: clean })
            env.onSelect({ kind: 'column', cardId, tableId, columnKey: clean })
          }
        }}
      />
      <SelectField
        id="insp-col-format"
        label="Display format"
        value={column.format ?? 'text'}
        options={FORMAT_OPTIONS}
        onChange={(value) => {
          const fmt = value as ColumnFormat
          update({ format: fmt === 'text' ? undefined : fmt })
        }}
      />
      {column.format === 'currency' || column.format === 'number' || column.format === 'percent' ? (
        <SelectField
          id="insp-col-decimal-shift"
          label="JDE implied decimal shift (CDEC)"
          value={column.decimalShift ? String(column.decimalShift) : '0'}
          options={[
            { value: '0', label: 'None (already scaled)' },
            { value: '2', label: '÷ 100 (2 implied decimals)' },
            { value: '3', label: '÷ 1,000 (3 implied decimals)' },
            { value: '4', label: '÷ 10,000 (4 implied decimals — UORG / UPRC)' },
          ]}
          onChange={(value) => {
            const parsed = Number.parseInt(value, 10)
            update({ decimalShift: parsed > 0 ? parsed : undefined })
          }}
        />
      ) : null}
      {column.format === 'currency' ? (
        <TextField
          id="insp-col-currency"
          label="Currency code or row column (CRCD)"
          value={column.currencyKey || column.currencyCode || ''}
          placeholder="USD, EUR, or F4201_CRCD"
          hint="Enter a 3-letter ISO code (EUR, CAD, JPY) or a row column name like F4201_CRCD."
          onChange={(value) => {
            const clean = value.trim()
            if (clean === '') {
              update({ currencyCode: undefined, currencyKey: undefined })
            } else if (/^[A-Za-z]{3}$/.test(clean)) {
              update({ currencyCode: clean.toUpperCase(), currencyKey: undefined })
            } else {
              update({ currencyKey: clean, currencyCode: undefined })
            }
          }}
        />
      ) : null}
      <SelectField
        id="insp-col-summary"
        label="Footer total row"
        value={column.summary ?? ''}
        options={[
          { value: '', label: 'None' },
          { value: 'sum', label: 'Sum filtered rows' },
          { value: 'avg', label: 'Average filtered rows' },
          { value: 'count', label: 'Count filtered rows' },
        ]}
        onChange={(value) => {
          const summary =
            value === 'sum' || value === 'avg' || value === 'count' ? value : undefined
          update({ summary })
        }}
      />
      <SelectField
        id="insp-col-width"
        label="Column width"
        value={column.width ?? 'auto'}
        options={[
          { value: 'compact', label: 'Compact (codes, dates, status)' },
          { value: 'auto', label: 'Auto (fit content)' },
          { value: 'wide', label: 'Wide (descriptions, names)' },
        ]}
        onChange={(value) => {
          const width: ColumnWidth = value === 'compact' || value === 'wide' ? value : 'auto'
          update({ width: width === 'auto' ? undefined : width })
        }}
      />
      {tableColumns.length > 1
        ? renderColumnPositionRow(cardId, tableId, column, tableColumns, env)
        : null}
      {renderColumnValueSource(env.spec, column, tableColumns, update)}
      {renderToneMapEditor({
        toneMap: column.toneMap,
        onChange: (toneMap) => update({ toneMap }),
      })}
    </div>
  )
}

export function renderActionInspector(
  cardId: string,
  blockId: string,
  button: ActionButtonSpec,
  env: InspectorEnv,
) {
  const update = (patch: Partial<Omit<ActionButtonSpec, 'id'>>) =>
    env.onPatch({ op: 'updateActionButton', cardId, blockId, buttonId: button.id, patch })

  if (env.tab === 'advanced') {
    return (
      <div mix={formGrid}>
        {renderPredicateRuleEditor({
          idPrefix: `insp-btn-vis-${button.id}`,
          label: 'Show this button',
          noneLabel: 'Always visible',
          predicate: button.visible,
          spec: env.spec,
          onChange: (visible) => update({ visible }),
        })}
        {renderPredicateRuleEditor({
          idPrefix: `insp-btn-dis-${button.id}`,
          label: 'Disable this button',
          noneLabel: 'Always enabled',
          predicate: button.disabled,
          spec: env.spec,
          onChange: (disabled) => update({ disabled }),
        })}
      </div>
    )
  }

  return (
    <div mix={formGrid}>
      <TextField
        id="insp-btn-label"
        label="Button label"
        value={button.label}
        onChange={(value) => update({ label: value })}
      />
      <TextField
        id="insp-btn-desc"
        label="Tile subtitle (optional, for Springboard tiles)"
        value={button.description ?? ''}
        placeholder="Open Sales Order Entry in EnterpriseOne"
        onChange={(value) => update({ description: value.trim() || undefined })}
      />
      <TextField
        id="insp-btn-badge"
        label="JDE App ID badge (optional)"
        value={button.badge ?? ''}
        placeholder="P4210 (auto-filled for openE1App actions)"
        onChange={(value) => update({ badge: value.trim() || undefined })}
      />
      <SelectField
        id="insp-btn-variant"
        label="Button style"
        value={button.variant ?? 'secondary'}
        options={[
          { value: 'primary', label: 'Primary (Redwood Bark)' },
          { value: 'secondary', label: 'Secondary (Outlined)' },
          { value: 'danger', label: 'Danger (Destructive)' },
        ]}
        onChange={(value) => {
          if (value === 'primary' || value === 'secondary' || value === 'danger') {
            update({ variant: value })
          }
        }}
      />
      {renderActionHotkeyPicker(button, update)}
      {renderActionStepsEditor({ cardId, blockId, button, env })}
    </div>
  )
}

function renderOrchestrationConfirmFields(
  binding: OrchestrationBinding,
  spec: StackSpec,
  update: (patch: Partial<OrchestrationBinding>) => void,
) {
  if (binding.mode !== 'mutation') {
    return null
  }
  const missingConfirm = !binding.confirmMessage?.trim()
  const currentConfirm = binding.confirmMessage ?? ''
  return (
    <>
      {missingConfirm ? (
        <Banner
          tone="warning"
          headline="Confirmation prompt recommended"
          guidance="Explain what EnterpriseOne will change before the operator confirms."
        />
      ) : null}
      <TemplateField
        id="insp-orch-confirm-title"
        label="Confirmation dialog title"
        spec={spec}
        value={binding.confirmTitle ?? ''}
        placeholder={`Confirm ${binding.label}?`}
        onChange={(value) => update({ confirmTitle: value.trim() || undefined })}
      />
      <TemplateField
        id="insp-orch-confirm"
        label="Confirmation prompt"
        spec={spec}
        multiline
        rows={3}
        value={currentConfirm}
        placeholder="EnterpriseOne will update this record immediately. Type {{ for live record details."
        onChange={(raw) => update({ confirmMessage: raw.trim() === '' ? undefined : raw })}
      />
      <TextField
        id="insp-orch-confirm-btn"
        label="Confirm button label"
        value={binding.confirmActionLabel ?? ''}
        placeholder={binding.label}
        onChange={(value) => update({ confirmActionLabel: value.trim() || undefined })}
      />
    </>
  )
}

function renderOrchestrationAdvancedFields(
  binding: OrchestrationBinding,
  update: (patch: Partial<OrchestrationBinding>) => void,
) {
  return (
    <>
      <SelectField
        id="insp-orch-format"
        label="Input format"
        value={binding.inputFormat}
        options={[
          { value: 'inputs', label: 'Standard JD Edwards inputs' },
          { value: 'repeating', label: 'Header + repeating GridData rows' },
          { value: 'generic', label: 'Custom JSON object' },
        ]}
        onChange={(value) => {
          const inputFormat = value === 'generic' || value === 'repeating' ? value : 'inputs'
          update({ inputFormat })
        }}
      />
      {binding.inputFormat === 'repeating' ? (
        <TextField
          id="insp-orch-detailname"
          label="Repeating grid name"
          value={binding.detailName ?? 'GridData'}
          placeholder="GridData"
          onChange={(value) => update({ detailName: value.trim() || undefined })}
        />
      ) : null}
      <TextField
        id="insp-orch-resultpath"
        label="Where rows live in the reply (optional)"
        value={binding.resultPath ?? ''}
        placeholder="ServiceRequest1.fs_DATABROWSE_F4201.data.gridData.rowset"
        onChange={(value) => update({ resultPath: value.trim() || undefined })}
      />
    </>
  )
}

function inferDeclaredInputKind(type: string | undefined, name: string): FormFieldSpec['kind'] {
  const lt = (type ?? '').toLowerCase()
  const ln = name.toLowerCase()
  if (lt.includes('date') || /(?:^|_)(?:date|dt|trdj|drqj|ivd|dgl)$/.test(ln)) {
    return 'date'
  }
  if (lt === 'boolean' || lt === 'bool') {
    return 'switch'
  }
  const isId = /(?:^|_)(?:mcu|branch|doco|order|an8|address|num|number|id|code|item)$/.test(ln)
  if (!isId && (lt.includes('num') || lt.includes('int') || lt.includes('dec'))) {
    return 'number'
  }
  return 'text'
}

function buildInputFormPatchForOrchestration(
  key: string,
  binding: OrchestrationBinding,
  cardId: string,
  spec: StackSpec,
): { readonly patch: StackPatch; readonly blockId: string } {
  const existingKeys = new Set<string>(Object.keys(spec.initialState))
  const fields: FormFieldSpec[] = (binding.declaredInputs ?? []).map((inp, idx) => {
    const stateKey = createUniqueId('', inp.name, existingKeys).replaceAll('-', '_')
    existingKeys.add(stateKey)
    return {
      id: `f-${key}-${idx}`,
      label: humanizeColumnKey(inp.name),
      stateKey,
      kind: inferDeclaredInputKind(inp.type, inp.name),
    }
  })
  const inputBindings = Object.fromEntries(
    (binding.declaredInputs ?? []).map((inp, idx) => [
      inp.name,
      { $state: fields[idx]?.stateKey ?? inp.name },
    ]),
  )
  const blockId = `form-${key}-${spec.cards.length}`
  return {
    blockId,
    patch: {
      op: 'addBlock',
      cardId,
      block: {
        kind: 'form',
        id: blockId,
        columns: fields.length > 1 ? 2 : 1,
        fields,
        actions: [
          {
            id: `btn-${key}-run`,
            label: binding.label,
            variant: binding.mode === 'mutation' ? 'primary' : 'secondary',
            actions: [
              {
                type: 'callOrchestration',
                binding: key,
                inputs: inputBindings,
                targetStateKey: `${key}Result`,
                confirm: binding.mode === 'mutation' ? true : undefined,
              },
            ],
          },
        ],
      },
    },
  }
}

const DATA_SERVICE_OP_OPTIONS: readonly {
  readonly value: DataServiceOperator
  readonly label: string
}[] = [
  { value: 'EQUAL', label: 'Equals (=)' },
  { value: 'NOT_EQUAL', label: 'Does not equal (≠)' },
  { value: 'STR_CONTAIN', label: 'Contains text' },
  { value: 'GREATER', label: 'Greater than (>)' },
  { value: 'LESS', label: 'Less than (<)' },
  { value: 'LIST', label: 'In list' },
]

function renderDataServiceConditionRow(options: {
  readonly cond: DataServiceConditionSpec
  readonly index: number
  readonly onChange: (next: DataServiceConditionSpec) => void
  readonly onRemove: () => void
}): RemixNode {
  const { cond, index, onChange, onRemove } = options
  return (
    <div key={`ds-cond-${index}`} mix={ruleRowCard}>
      <div mix={ruleRowTop}>
        <strong mix={ruleRowTitle}>{`Filter ${index + 1}`}</strong>
        <Button size="sm" variant="ghost" onPress={onRemove}>
          <Icon name="trash" size={12} />
        </Button>
      </div>
      <TextField
        id={`insp-ds-cond-field-${index}`}
        label="JDE column"
        value={cond.field}
        placeholder="MCU or F4201.MCU"
        onChange={(field) => onChange({ ...cond, field })}
      />
      <SelectField
        id={`insp-ds-cond-op-${index}`}
        label="Operator"
        value={cond.operator}
        options={DATA_SERVICE_OP_OPTIONS}
        onChange={(value) => onChange({ ...cond, operator: value as DataServiceOperator })}
      />
      <TextField
        id={`insp-ds-cond-input-${index}`}
        label="Input parameter name"
        value={cond.valueInput}
        placeholder="Branch_Plant"
        hint="Bind a form field to this input when calling the query."
        onChange={(valueInput) => onChange({ ...cond, valueInput })}
      />
      <TextField
        id={`insp-ds-cond-def-${index}`}
        label="Default value (optional)"
        value={cond.defaultValue ?? ''}
        placeholder="00030"
        onChange={(value) =>
          onChange({ ...cond, defaultValue: value.trim() === '' ? undefined : value })
        }
      />
    </div>
  )
}

function renderDataServiceSortSection(
  ds: DataServiceQuerySpec,
  updateDs: (patch: Partial<DataServiceQuerySpec>) => void,
): RemixNode {
  return (
    <div mix={subSectionBox}>
      <span mix={subSectionTitle}>Server-side sort (ORDER BY)</span>
      <div mix={twoUpConstraints}>
        <TextField
          id="insp-ds-orderby-field"
          label="Sort column"
          value={ds.orderBy?.[0]?.field ?? ''}
          placeholder="TRDJ or OTOT"
          onChange={(value) => {
            const clean = value.trim().toUpperCase()
            updateDs({
              orderBy:
                clean === ''
                  ? undefined
                  : [{ field: clean, direction: ds.orderBy?.[0]?.direction ?? 'DESC' }],
            })
          }}
        />
        <SelectField
          id="insp-ds-orderby-dir"
          label="Direction"
          value={ds.orderBy?.[0]?.direction ?? 'DESC'}
          options={[
            { value: 'DESC', label: 'Descending (newest / highest first)' },
            { value: 'ASC', label: 'Ascending (oldest / lowest first)' },
          ]}
          onChange={(value) => {
            const field = ds.orderBy?.[0]?.field ?? ''
            if (field !== '') {
              updateDs({
                orderBy: [{ field, direction: value === 'ASC' ? 'ASC' : 'DESC' }],
              })
            }
          }}
        />
      </div>
    </div>
  )
}

function renderDataServiceFiltersSection(
  ds: DataServiceQuerySpec,
  updateDs: (patch: Partial<DataServiceQuerySpec>) => void,
): RemixNode {
  const conditions = ds.queryConditions ?? []
  return (
    <div mix={subSectionBox}>
      <div mix={subSectionHeader}>
        <span mix={subSectionTitle}>{`WHERE filters (${conditions.length})`}</span>
        <Button
          size="sm"
          variant="ghost"
          onPress={() =>
            updateDs({
              queryConditions: [
                ...conditions,
                { field: '', operator: 'EQUAL', valueInput: `filter_${conditions.length + 1}` },
              ],
            })
          }
        >
          + Add filter
        </Button>
      </div>
      {conditions.length >= 2 ? (
        <SelectField
          id="insp-ds-match-type"
          label="Filter match logic"
          value={ds.matchType ?? 'MATCH_ALL'}
          options={[
            { value: 'MATCH_ALL', label: 'Match ALL conditions (AND)' },
            { value: 'MATCH_ANY', label: 'Match ANY condition (OR)' },
          ]}
          onChange={(value) =>
            updateDs({ matchType: value === 'MATCH_ANY' ? 'MATCH_ANY' : 'MATCH_ALL' })
          }
        />
      ) : null}
      {conditions.length === 0 ? (
        <p mix={[muted, metaLine]}>
          No filters yet. Add a WHERE filter to bind search inputs to this JDE table.
        </p>
      ) : (
        conditions.map((cond, index) =>
          renderDataServiceConditionRow({
            cond,
            index,
            onChange: (next) =>
              updateDs({
                queryConditions: conditions.map((item, idx) => (idx === index ? next : item)),
              }),
            onRemove: () =>
              updateDs({
                queryConditions: conditions.filter((_, idx) => idx !== index),
              }),
          }),
        )
      )}
    </div>
  )
}

function renderDataServiceEditor(
  binding: OrchestrationBinding,
  update: (patch: Partial<OrchestrationBinding>) => void,
): RemixNode {
  const ds = binding.dataService
  if (ds === undefined) {
    return null
  }
  const updateDs = (patch: Partial<DataServiceQuerySpec>) => {
    const nextDs: DataServiceQuerySpec = { ...ds, ...patch }
    const cleanTarget = nextDs.targetName.trim().toUpperCase()
    update({
      name: cleanTarget ? `DATASERVICE_${cleanTarget}` : binding.name,
      mode: 'query',
      dataService: nextDs,
    })
  }
  return (
    <>
      <Banner
        tone="info"
        headline="Direct AIS v2 Data Service (read-only)"
        guidance="Queries this JD Edwards table or business view directly via /dataservice.ais (v2) with zero CNC orchestration required."
      />
      <TextField
        id="insp-ds-target"
        label="JDE table or business view"
        value={ds.targetName}
        placeholder="F4201"
        onChange={(targetName) => updateDs({ targetName: targetName.trim().toUpperCase() })}
      />
      <SelectField
        id="insp-ds-type"
        label="Object type"
        value={ds.targetType}
        options={[
          { value: 'table', label: 'Table (F-table)' },
          { value: 'view', label: 'Business view (V-view)' },
        ]}
        onChange={(value) => updateDs({ targetType: value === 'view' ? 'view' : 'table' })}
      />
      <TextField
        id="insp-ds-cols"
        label="Columns to return (pipe-separated, optional)"
        value={ds.returnControlIDs ?? ''}
        placeholder="F4201.DOCO|F4201.DCTO|F4201.AN8|F4201.OTOT"
        onChange={(value) =>
          updateDs({ returnControlIDs: value.trim() === '' ? undefined : value })
        }
      />
      <TextField
        id="insp-ds-max"
        label="Max rows per query"
        type="number"
        min={1}
        max={500}
        value={String(ds.maxPageSize ?? 100)}
        onChange={(value) => {
          const parsed = Number.parseInt(value, 10)
          updateDs({
            maxPageSize: Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, 500) : 100,
          })
        }}
      />
      {renderDataServiceFiltersSection(ds, updateDs)}
      {renderDataServiceSortSection(ds, updateDs)}
    </>
  )
}

function renderOpenInOrchButton(binding: OrchestrationBinding, env: InspectorEnv): RemixNode {
  if (binding.dataService || binding.formService || !env.onOpenInOrchestrator) {
    return null
  }
  return (
    <Button size="sm" variant="secondary" onPress={() => env.onOpenInOrchestrator?.(binding.name)}>
      <Icon name="external" size={13} />
      Open in Orchestrations
    </Button>
  )
}

export function renderOrchestrationInspector(
  key: string,
  binding: OrchestrationBinding,
  activeCardId: string,
  env: InspectorEnv,
) {
  const update = (patch: Partial<OrchestrationBinding>) =>
    env.onPatch({ op: 'setOrchestration', key, binding: { ...binding, ...patch } })
  const isDataService = binding.dataService !== undefined
  const isFormService = binding.formService !== undefined

  return (
    <div mix={formGrid}>
      <TextField
        id="insp-orch-label"
        label="Display label"
        value={binding.label}
        onChange={(value) => update({ label: value })}
      />
      {isDataService ? renderDataServiceEditor(binding, update) : null}
      {isFormService ? renderFormServiceBindingEditor(binding, update) : null}
      {!isDataService && !isFormService ? (
        <>
          <TextField
            id="insp-orch-name"
            label="JD Edwards orchestration name"
            value={binding.name}
            onChange={(value) => update({ name: value })}
          />
          <SelectField
            id="insp-orch-mode"
            label="What this orchestration does"
            value={binding.mode}
            options={[
              { value: 'query', label: 'Read-only lookup' },
              { value: 'mutation', label: 'Updates JD Edwards' },
            ]}
            onChange={(value) => {
              const mode: OrchestrationMode = value === 'query' ? 'query' : 'mutation'
              update({ mode })
            }}
          />
        </>
      ) : null}
      <OrchestrationTestPanel
        bindingKey={key}
        binding={binding}
        activeCardId={activeCardId}
        spec={env.spec}
        enterpriseOne={env.enterpriseOne}
        onPatch={env.onPatch}
        onPreviewData={env.onPreviewData}
      />
      {renderOrchestrationConfirmFields(binding, env.spec, update)}
      {env.tab === 'advanced' ? renderOrchestrationAdvancedFields(binding, update) : null}
      <div mix={btnRow}>
        {renderOpenInOrchButton(binding, env)}
        {(binding.declaredInputs?.length ?? 0) > 0 ? (
          <Button
            size="sm"
            variant="secondary"
            onPress={() => {
              const { patch, blockId } = buildInputFormPatchForOrchestration(
                key,
                binding,
                activeCardId,
                env.spec,
              )
              env.onPatch(patch)
              env.onSelect({ kind: 'block', cardId: activeCardId, blockId })
            }}
          >
            {`Create input form (${binding.declaredInputs?.length ?? 0})`}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="secondary"
          onPress={() =>
            env.onPatch({
              op: 'addCardAction',
              cardId: activeCardId,
              button: {
                id: `btn-${key}-${env.spec.cards.length}`,
                label: binding.label,
                variant: binding.mode === 'mutation' ? 'primary' : 'secondary',
                actions: [
                  {
                    type: 'callOrchestration',
                    binding: key,
                    inputs: {},
                    targetStateKey: `${key}Result`,
                  },
                ],
              },
            })
          }
        >
          Add button to card
        </Button>
      </div>
      {renderResourceUsagesBox(
        { kind: 'orchestration', key },
        'Not wired to any card, button, or table yet.',
        env,
      )}
    </div>
  )
}

async function executeReadOnlyScriptDryRun(
  script: StackScript,
  env: InspectorEnv,
): Promise<{ readonly ok: boolean; readonly message: string }> {
  if (script.mutates === true) {
    return {
      ok: false,
      message: 'Dry-run is disabled for scripts that update JD Edwards. Test in Run mode instead.',
    }
  }
  const { runStackScript } = await import('@tamesystems/rondo-stacks/scripts')
  const scratch: Record<string, unknown> = structuredClone(env.spec.initialState)
  const changedKeys: string[] = []
  const safeE1: EnterpriseOne = env.enterpriseOne ?? {
    user: { userId: 'STUDIO_BA', environment: 'JDV920' },
    client: {
      async invoke() {
        return { jde__status: 'SUCCESS', rows: [] }
      },
    },
  }
  const result = await runStackScript({
    spec: env.spec,
    script: { ...script, mutates: false },
    enterpriseOne: safeE1,
    getState: (path) => (path === undefined ? scratch : scratch[path]),
    setState: (key, value) => {
      scratch[key] = value
      changedKeys.push(`${key}=${JSON.stringify(value)}`)
    },
    navigate: (cardId) => {
      changedKeys.push(`navigate(${cardId})`)
    },
  })
  const details = changedKeys.length > 0 ? ` Updates: ${changedKeys.join(', ')}.` : ''
  return { ok: result.status === 'success', message: `${result.message}${details}` }
}

export function ScriptInspectorPanel(
  handle: Handle<{
    readonly scriptId: string
    readonly script: StackScript
    readonly activeCardId: string
    readonly env: InspectorEnv
  }>,
) {
  let checkStatus: { readonly ok: boolean; readonly message: string } | undefined
  let checking = false
  let runningTest = false

  async function verifySyntax(code: string) {
    checking = true
    requestRender(handle)
    try {
      const { compileStackScript } = await import('@tamesystems/rondo-stacks/scripts')
      const res = compileStackScript(code)
      checkStatus = res.ok
        ? { ok: true, message: `Compiled cleanly (globals: ${res.globals.join(', ') || 'none'}).` }
        : { ok: false, message: res.message ?? 'Syntax error.' }
    } finally {
      checking = false
      requestRender(handle)
    }
  }

  async function dryRunScript(script: StackScript, env: InspectorEnv) {
    runningTest = true
    requestRender(handle)
    try {
      checkStatus = await executeReadOnlyScriptDryRun(script, env)
    } finally {
      runningTest = false
      requestRender(handle)
    }
  }

  return () => {
    const { scriptId, script, activeCardId, env } = handle.props
    const update = (patch: Partial<StackScript>) => {
      checkStatus = undefined
      env.onPatch({ op: 'setScript', scriptId, script: { ...script, ...patch } })
    }
    return (
      <div mix={formGrid}>
        <TextField
          id="insp-script-label"
          label="Script label"
          value={script.label}
          onChange={(value) => update({ label: value })}
        />
        <SwitchField
          id="insp-script-mutates"
          label="Allow updates to JD Edwards"
          hint="Off by default. Any update to JD Edwards requires the operator to click and confirm."
          checked={script.mutates === true}
          onChange={(checked) => update({ mutates: checked })}
        />
        <div mix={textareaWrap}>
          <label for="insp-script-code" mix={areaLabel}>
            Custom calculation (JavaScript)
          </label>
          <textarea
            id="insp-script-code"
            rows={8}
            spellCheck={false}
            value={script.code}
            mix={[
              input,
              codeArea,
              on('input', (event) => update({ code: event.currentTarget.value })),
            ]}
          />
        </div>
        {checkStatus ? (
          <Banner
            tone={checkStatus.ok ? 'success' : 'danger'}
            headline={checkStatus.ok ? 'Script looks good' : 'Script problem'}
            guidance={checkStatus.message}
          />
        ) : null}
        <div mix={btnRow}>
          <Button
            size="sm"
            variant="secondary"
            disabled={checking || runningTest}
            onPress={() => void verifySyntax(script.code)}
          >
            {checking ? 'Checking…' : 'Check syntax'}
          </Button>
          {script.mutates !== true ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={checking || runningTest}
              onPress={() => void dryRunScript(script, env)}
            >
              {runningTest ? 'Testing…' : 'Test run (read-only)'}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            onPress={() =>
              env.onPatch({
                op: 'addCardAction',
                cardId: activeCardId,
                button: {
                  id: `btn-${scriptId}-${env.spec.cards.length}`,
                  label: script.label,
                  variant: 'secondary',
                  actions: [{ type: 'runScript', scriptId }],
                },
              })
            }
          >
            Add button to card
          </Button>
        </div>
        {renderResourceUsagesBox({ kind: 'script', scriptId }, 'Not wired to any button yet.', env)}
      </div>
    )
  }
}

const formGrid = css({ display: 'grid', gap: '12px', minWidth: 0 })
const btnRow = css({ display: 'flex', flexWrap: 'wrap', gap: '8px', paddingTop: '4px' })
const fileBtnLabel = css({
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
  height: '30px',
  padding: '0 10px',
  borderRadius: '4px',
  border: `1px solid ${color.borderStrong}`,
  background: color.surface,
  color: color.text,
  fontSize: typeScale.xs,
  fontWeight: 600,
  cursor: 'pointer',
  '&:hover': { background: color.surfaceSubtle },
  '&:focus-within': { outline: `2px solid ${color.focus}`, outlineOffset: '2px' },
})
const hiddenFileInput = css({
  position: 'absolute',
  width: '1px',
  height: '1px',
  padding: 0,
  margin: '-1px',
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: 0,
  opacity: 0,
})
const dangerRow = css({ paddingTop: '8px', borderTop: `1px solid ${color.border}` })
const metaLine = css({ margin: 0, fontSize: typeScale.xs })
const monoInline = css({ fontFamily: font.mono, fontSize: typeScale.xs })
const textareaWrap = css({ display: 'grid', gap: '4px' })
const areaLabelRow = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const areaLabel = css({ fontSize: typeScale.sm, fontWeight: 600, color: color.text })
const proseArea = css({
  width: '100%',
  height: 'auto',
  minHeight: '72px',
  padding: '8px 12px',
  fontSize: typeScale.sm,
  lineHeight: 1.45,
  resize: 'vertical',
})
const codeArea = css({
  width: '100%',
  height: 'auto',
  minHeight: '96px',
  padding: '8px 12px',
  fontFamily: font.mono,
  fontSize: typeScale.xs,
  lineHeight: 1.5,
  resize: 'vertical',
})
const stepsBox = css({
  display: 'grid',
  gap: '4px',
  padding: '10px',
  background: color.surfaceSubtle,
  borderRadius: '6px',
})
const listJumpBtn = css({
  appearance: 'none',
  margin: '0 -4px',
  border: 'none',
  background: 'transparent',
  fontFamily: 'inherit',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '6px 8px',
  borderRadius: '5px',
  fontSize: typeScale.sm,
  color: color.text,
  textAlign: 'left',
  cursor: 'pointer',
  transition: 'background-color 120ms ease',
  '&:hover': { background: color.surface },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const listJumpLabel = css({
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
})
const listJumpMeta = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  flexShrink: 0,
  fontSize: typeScale.xxs,
  color: color.textSecondary,
})
const autoLoadCard = css({
  display: 'grid',
  gap: '8px',
  padding: '8px 10px',
  borderRadius: '5px',
  background: color.surface,
  border: `1px solid ${color.border}`,
})
const autoLoadHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const autoLoadIdx = css({ fontSize: typeScale.xxs, fontWeight: 600, color: color.textSecondary })
const miniRemoveBtn = css({
  appearance: 'none',
  margin: 0,
  padding: 0,
  width: '24px',
  height: '24px',
  borderRadius: '5px',
  border: 'none',
  background: 'transparent',
  color: color.textSecondary,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  '&:hover': { background: color.dangerTint, color: color.dangerText },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const twoUpConstraints = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)',
  gap: '8px',
})
const subSectionBox = css({
  display: 'grid',
  gap: '8px',
  padding: '10px',
  borderRadius: '6px',
  background: color.surfaceSubtle,
  border: `1px solid ${color.border}`,
})
const subSectionHeader = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const subSectionTitle = css({
  fontSize: typeScale.xs,
  fontWeight: 600,
  color: color.text,
})
const ruleRowCard = css({
  display: 'grid',
  gap: '8px',
  padding: '8px 10px',
  borderRadius: '5px',
  background: color.surface,
  border: `1px solid ${color.border}`,
})
const ruleRowTop = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
})
const ruleRowTitle = css({
  fontSize: typeScale.xxs,
  fontWeight: 600,
  color: color.textSecondary,
})
const lineageChipWrap = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '6px',
})
const lineageChipBtn = css({
  appearance: 'none',
  margin: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '3px 8px',
  borderRadius: '999px',
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.text,
  font: 'inherit',
  fontSize: typeScale.xxs,
  cursor: 'pointer',
  '&:hover': { borderColor: color.brand, background: color.brandTint, color: color.brandHover },
  '&:focus-visible': { outline: `2px solid ${color.focus}`, outlineOffset: '1px' },
})
const lineageChipActive = css({
  borderColor: color.brand,
  background: color.brandTint,
  color: color.brandHover,
  fontWeight: 600,
})
const cafeOneUrlBox = css({
  display: 'block',
  padding: '7px 9px',
  borderRadius: '5px',
  background: color.surface,
  border: `1px solid ${color.border}`,
  fontFamily: font.mono,
  fontSize: typeScale.xxs,
  color: color.text,
  wordBreak: 'break-all',
})
