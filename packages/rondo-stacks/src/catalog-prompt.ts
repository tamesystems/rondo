import type { DiscoveredOrchestration } from '@tamesystems/rondo-host'

import { getBlockPromptSpec, STACK_BLOCK_KINDS } from './block-descriptors.ts'
import type { StackSpec } from './spec.ts'

export {
  applyStackPatch,
  createUniqueId,
  parseStackPatch,
  parseStackPatches,
  type ApplyPatchResult,
  type ParsePatchResult,
  type ParsePatchesResult,
  type StackPatch,
  type StackSelection,
} from './stack-patch.ts'

export interface CatalogPromptOptions {
  readonly orchestrations?: readonly DiscoveredOrchestration[] | undefined
  readonly currentSpec?: StackSpec | undefined
}

/**
 * Compiles the closed `@tamesystems/rondo-ui` Stack catalog, JDE safety rules, and available orchestrations
 * into an up-to-date system prompt for AI co-pilots or MCP agents emitting `StackSpec` / `StackPatch`.
 */
export function buildStackCatalogPrompt(options: CatalogPromptOptions = {}): string {
  const orchLines =
    options.orchestrations && options.orchestrations.length > 0
      ? options.orchestrations.map((orch) => {
          const inputs = orch.inputs.map((i) => `${i.name}:${i.type}`).join(', ')
          return `- ${orch.name} (${orch.inputFormat ?? 'JDE Standard'}) [${inputs}]${orch.description ? ` — ${orch.description}` : ''}`
        })
      : [
          '- (No discovered orchestrations provided; declare explicit orchestration names in `orchestrations`.)',
        ]

  return [
    'You are authoring a declarative E1 Pages StackSpec (version: 1) or StackPatch[] array for JD Edwards EnterpriseOne.',
    '',
    'Top-level StackSpec fields:',
    '- meta: { id, title, subtitle?, description?, docUrl?, targets?: ("e1"|"android"|"ios"|"ignition")[], navigation?: "tabs"|"stepper", printable?: boolean, emailBinding?: string }',
    '- orchestrations: Record<key, { name, label, mode: "query"|"mutation", inputFormat: "inputs"|"generic"|"repeating", dataService?, formService?, reconcileBinding?, offlineQueueable?, detailName?, resultPath?, confirmTitle?, confirmMessage?, confirmActionLabel? }>',
    '- tags?: Record<key, { label, defaultPath?, mode: "read"|"write", dataType?: "string"|"number"|"boolean", requireGoodQuality?: boolean }> (Ignition Perspective OPC-UA/PLC tags)',
    '- resources?: Record<id, { binding?, params?, enabled?, mediaObject?: { structure, keyInputs }, targetStateKey?, cardIds? }> (reactive read-only queries auto-reloaded on param/signal/mutation changes)',
    '- signals?: Record<id, { label, source: "cafeone"|"opcua"|"gatewayStream", key?, targetStateKey?, defaultPath?, dataType?: "string"|"number"|"boolean", requireGoodQuality? }>',
    '- transactions?: Record<id, { label, description?, offlineQueueable?, confirmTitle?, confirmMessage?, steps: [{ id, label, kind: "orchestration", binding, inputs, targetStateKey?, reconcile? } | { id, label, kind: "mediaUpload", structure, keyInputs, filesStateKey }] }> (durable multi-step client Sagas with checkpoint-before-dispatch and $step.<id>.* chaining)',
    '- approvals?: Record<id, { label, amountExpr, tiers: [{ id, label, maxAmount?, role?, anyone?, slaHours?, escalateToRole? }], approveBinding, approveInputs, rejectBinding?, rejectInputs?, reasonStateKey?, requireReasonOnReject? }> (each tier needs a role or explicit anyone: true; maxAmount tiers must be contiguous and non-overlapping with the last tier unbounded)',
    '- initialState: Record<string, unknown>, urlParams?: string[], cafeOneParams?: Record<string, string>, initialCard: string, cards: [{ id, title, description?, refreshSeconds?, guard?: { allow: PredicateExpr, message: BindingExpr }, onEnter?, blocks }]',
    '',
    'Allowed UI block kinds (closed @tamesystems/rondo-ui catalog — never emit raw HTML or CSS):',
    ...STACK_BLOCK_KINDS.map((kind) => `- ${getBlockPromptSpec(kind)}`),
    '',
    'Expressions (strict-CSP, zero eval): literal | { $state } | { $user } | { $item } | { $step } | { $template } | { $count } | { $today } | { $tag } | { $tagQuality } | { $cond, whenTrue, whenFalse }.',
    'Predicates: eq, ne, gt, gte, lt, lte, contains, startsWith, endsWith, in, empty, nonEmpty, hasRole, hasEntitlement, tagGood, and, or, not.',
    'Actions: setState | collection ({ op: append|upsert|patch|remove|clear, target, identity?, values?, mergeSumKeys?, onDuplicate?, where?, max? }) | navigate ({ cardId, presentation?: "card"|"drawer" }) | closeDrawer | callOrchestration ({ binding, inputs, mediaObject?, repeatingRowsPath?, repeatingInputs?, targetStateKey?, confirm?, onSuccess? }) | runTransaction ({ transactionId, confirm?, onSuccess? }) | runScript | openE1App | openE1Ube | openFastPath | openMessageCenter | sendE1Email | sendE1MeetingInvite | printLabel | runUbe | writeTag ({ tag, value, confirm? }) | resetState.',
    'StackPatch ops (for incremental edits): setMeta, addCard, updateCard, removeCard, reorderCard, addBlock, updateBlock, removeBlock, moveBlock, addFormField, updateFormField, removeFormField, addTableColumn, addTableColumns, updateTableColumn, removeTableColumn, addCardAction, updateActionButton, removeActionButton, setOrchestration, removeOrchestration, setScript, removeScript, setTag, removeTag, setResource, removeResource, setSignal, removeSignal, setTransaction, removeTransaction, setApprovalPolicy, removeApprovalPolicy, setDerived, removeDerived, setInitialValue, setUrlParams, setCafeOneParams.',
    'Confined Level 4 scripts (`scripts.<id>`): Psychoscript JS with ONLY globals user, item, getState(path), setState(key, val), navigate(cardId), openE1App(appId, formId, version?, params?), await call(bindingKey, inputs).',
    '',
    'Non-negotiable JD Edwards safety rules:',
    '1. Never place a `mode: "mutation"` orchestration or `mutates: true` script in `card.onEnter`, `field.onChange`, or a `lookupBinding`.',
    '2. Every `mode: "mutation"` orchestration or `mutates: true` script must include confirmation (`confirm: true` or `confirmMessage`).',
    '3. Keep leading-zero JDE IDs (Branch/MCU, Order Number, Employee ID) as strings.',
    '4. Never invent orchestration names not listed below or confirmed by the user.',
    '5. `openE1App` must use valid JD Edwards object names (e.g., appId: "P4210", formId: "W4210E", version: "ZJDE0001").',
    '6. Every mutation reachable from an approval card (a card with a decisionBar) must be gated by that policy: use only its `approveBinding` or `rejectBinding`, or move the mutation to a card without a decisionBar.',
    '',
    'Available JD Edwards Orchestrations:',
    ...orchLines,
    ...(options.currentSpec
      ? [
          '',
          `Current Stack: "${options.currentSpec.meta.title}" (id: ${options.currentSpec.meta.id}, cards: ${options.currentSpec.cards.map((c) => c.id).join(', ')})`,
        ]
      : []),
  ].join('\n')
}
