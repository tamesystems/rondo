import {
  assertNever,
  validateE1AppLaunch,
  validateE1UbeLaunch,
  validateFastPathCommand,
} from '@tamesystems/rondo-host'
import { webLink } from '@tamesystems/rondo-ui/links'

import {
  STACK_TRANSACTION_STEP_DESCRIPTORS,
  transactionStepBindingKey,
} from './action-descriptors.ts'
import { extractBindingExprRefs } from './binding-refs.ts'
import { getBlockChildLists } from './block-descriptors.ts'
import { getJdeOrchestrationContract } from './jde-contract-registry.ts'
import { isLeafKind, type BespokeKind, type LeafKind } from './leaves/index.ts'
import { analyzeStackDataFlow } from './data-flow.ts'
import { validateScanRulePattern } from './scan.ts'
import {
  parseStackSpec,
  resolveStackTargets,
  type OrchestrationBinding,
  type PredicateExpr,
  type StackAction,
  type StackBlock,
  type StackInvariantEvent,
  type StackSpec,
  type StackTarget,
} from './spec.ts'
import { compileStackIR, walkStackSpec } from './stack-ir.ts'
import { lintStackStaticTypes } from './static-typecheck.ts'

// Automated safety preflight linter for BA-authored Stacks.
// Hard errors block execution/export; warnings highlight ergonomics or confirmation gaps.

export type LintSeverity = 'error' | 'warning'

export interface LintFinding {
  readonly severity: LintSeverity
  readonly code:
    | 'MISSING_INITIAL_CARD'
    | 'DUPLICATE_CARD_ID'
    | 'DERIVED_CYCLE'
    | 'UNKNOWN_DERIVED_KEY'
    | 'NUMERIC_PREDICATE_ON_BLANKABLE_FIELD'
    | 'UNKNOWN_ORCHESTRATION'
    | 'UNKNOWN_SCRIPT'
    | 'SCRIPT_SYNTAX_ERROR'
    | 'UNKNOWN_NAV_TARGET'
    | 'UNKNOWN_INVARIANT_TARGET'
    | 'MUTATION_ON_ENTER'
    | 'MUTATION_ON_CHANGE'
    | 'MUTATION_WITHOUT_CONFIRM'
    | 'INVALID_LINK'
    | 'INVALID_E1_APP'
    | 'INCOMPLETE_DYNAMIC_OPTIONS'
    | 'INCOMPLETE_REPEATING_CALL'
    | 'INVALID_FIELD_RANGE'
    | 'INCOMPLETE_FILE_UPLOAD'
    | 'INCOMPLETE_CHART'
    | 'DATASERVICE_ON_MUTATION'
    | 'INVALID_FORM_SERVICE'
    | 'FORM_SERVICE_MISSING_SUBMIT'
    | 'CARD_REFRESH_NO_ONENTER'
    | 'UNWIRED_STATE_READ'
    | 'MISSING_REQUIRED_INPUT'
    | 'BINDING_MODE_FOOTPRINT_MISMATCH'
    | 'ANDROID_UNSUPPORTED_E1_ACTION'
    | 'ANDROID_DESKTOP_FILE_UPLOAD'
    | 'ANDROID_OTA_SCRIPT_POLICY'
    | 'INVALID_SCAN_RULE'
    | 'INCOMPLETE_MOBILE_CARD'
    | 'INVALID_RECONCILE_BINDING'
    | 'INVALID_UBE_ACTION'
    | 'IGNITION_UNSUPPORTED_E1_ACTION'
    | 'IGNITION_UNKNOWN_TAG'
    | 'IGNITION_READONLY_TAG_WRITE'
    | 'IGNITION_TAG_WRITE_AUTO_TRIGGER'
    | 'IGNITION_TAG_WRITE_BEFORE_CONFIRM'
    | 'IGNITION_NON_IGNITION_TAG_USAGE'
    | 'RESOURCE_MUTATION_FORBIDDEN'
    | 'UNKNOWN_TRANSACTION'
    | 'DUPLICATE_TRANSACTION_STEP'
    | 'UNKNOWN_APPROVAL_POLICY'
    | 'APPROVAL_TIERS_NOT_CONTIGUOUS'
    | 'APPROVAL_TIERS_OVERLAP'
    | 'APPROVAL_TIER_MISSING_ROLE'
    | 'APPROVAL_MUTATION_NOT_GATED'
    | 'APPROVAL_CONSTANT_AMOUNT'
    | 'MUTATION_IN_FRESHNESS_CHECK'
    | 'INVALID_FRESHNESS_KEYS'
    | 'CACHE_OFFLINE_ON_MUTATION'
    | 'UNREACHABLE_CARD'
    | 'INVALID_APPROVAL_SLA'
    | 'SCRIPT_READONLY_MUTATION_CALL'
    | 'MUTATION_MISSING_RECONCILE'
    | 'MUTATION_MISSING_CONFIRMATION_EVIDENCE'
    | 'MUTATION_MISSING_ON_FAILURE'
    | 'UNKNOWN_FIELD_PATH'
    | 'UNKNOWN_STEP_OUTPUT'
    | 'TYPE_MISMATCH'
  readonly message: string
  readonly location: string
}

/** Real effect footprint of an orchestration, as classified from its definition. */
export type OrchestrationFootprint = 'read-only' | 'mutates' | 'external-io' | 'unknown-unverified'

export interface LintStackOptions {
  /** Keyed by orchestration name (`binding.name`). */
  readonly orchestrationFootprints?: ReadonlyMap<string, OrchestrationFootprint> | undefined
}

export type PublishPreflightResult =
  | {
      readonly ok: true
      readonly spec: StackSpec
      readonly findings: readonly LintFinding[]
    }
  | {
      readonly ok: false
      readonly parseErrors: readonly string[]
      readonly findings: readonly LintFinding[]
      readonly message: string
    }

interface LintEnv {
  readonly spec: StackSpec
  readonly cardIds: ReadonlySet<string>
  readonly targets: ReadonlySet<StackTarget>
  readonly findings: LintFinding[]
}

type ActionTrigger = 'manual' | 'onEnter' | 'onChange'

function lintMutationTrigger(
  label: string,
  trigger: ActionTrigger,
  location: string,
  env: LintEnv,
): void {
  if (trigger === 'onEnter') {
    env.findings.push({
      severity: 'error',
      code: 'MUTATION_ON_ENTER',
      message: `${label} cannot run automatically in onEnter.`,
      location,
    })
  } else if (trigger === 'onChange') {
    env.findings.push({
      severity: 'error',
      code: 'MUTATION_ON_CHANGE',
      message: `${label} cannot run automatically when a field changes.`,
      location,
    })
  }
}

function isIncompleteRepeatingCall(
  action: Extract<StackAction, { type: 'callOrchestration' }>,
): boolean {
  const hasRowsPath =
    action.repeatingRowsPath !== undefined && action.repeatingRowsPath.trim() !== ''
  const hasInputs =
    action.repeatingInputs !== undefined && Object.keys(action.repeatingInputs).length > 0
  return !hasRowsPath || !hasInputs
}

/** A live contract and the declared inputs both add requirements; neither can relax the other. */
function requiredInputNames(binding: OrchestrationBinding): ReadonlySet<string> {
  const inputs = [
    ...(getJdeOrchestrationContract(binding.name)?.inputs ?? []),
    ...(binding.declaredInputs ?? []),
  ]
  return new Set(inputs.filter((input) => input.required === true).map((input) => input.name))
}

function lintRequiredInputs(
  binding: OrchestrationBinding,
  action: Extract<StackAction, { type: 'callOrchestration' }>,
  location: string,
  env: LintEnv,
): void {
  for (const name of requiredInputNames(binding)) {
    const inHeader = Object.hasOwn(action.inputs, name)
    const inRepeating =
      action.repeatingInputs !== undefined && Object.hasOwn(action.repeatingInputs, name)
    if (!inHeader && !inRepeating) {
      env.findings.push({
        severity: 'error',
        code: 'MISSING_REQUIRED_INPUT',
        message: `Required input "${name}" for "${binding.name}" is not mapped in this action.`,
        location,
      })
    }
  }
}

function lintOrchestrationCall(
  action: Extract<StackAction, { type: 'callOrchestration' }>,
  location: string,
  env: LintEnv,
  trigger: ActionTrigger,
): void {
  const binding = env.spec.orchestrations[action.binding]
  if (binding === undefined) {
    env.findings.push({
      severity: 'error',
      code: 'UNKNOWN_ORCHESTRATION',
      message: `Orchestration binding "${action.binding}" is not declared.`,
      location,
    })
    return
  }
  if (binding.mode === 'mutation') {
    lintMutationTrigger(`Mutation orchestration "${binding.name}"`, trigger, location, env)
    const hasConfirm = Boolean(action.confirm || binding.confirmMessage?.trim())
    if (!hasConfirm) {
      env.findings.push({
        severity: 'warning',
        code: 'MUTATION_WITHOUT_CONFIRM',
        message: `Mutation orchestration "${binding.name}" has no confirmation prompt.`,
        location,
      })
    }
  }
  if (binding.inputFormat === 'repeating' && isIncompleteRepeatingCall(action)) {
    env.findings.push({
      severity: 'warning',
      code: 'INCOMPLETE_REPEATING_CALL',
      message: `Repeating orchestration "${binding.name}" needs both a detail rows source and per-row input mappings.`,
      location,
    })
  }
  lintRequiredInputs(binding, action, location, env)
  if (action.onSuccess !== undefined) {
    lintActions(action.onSuccess, `${location}.onSuccess`, env, trigger)
  }
}

function lintScriptCall(
  action: Extract<StackAction, { type: 'runScript' }>,
  location: string,
  env: LintEnv,
  trigger: ActionTrigger,
): void {
  const script = env.spec.scripts?.[action.scriptId]
  if (script === undefined) {
    env.findings.push({
      severity: 'error',
      code: 'UNKNOWN_SCRIPT',
      message: `Script "${action.scriptId}" is not declared.`,
      location,
    })
    return
  }
  if (script.mutates === true && trigger === 'onEnter') {
    env.findings.push({
      severity: 'error',
      code: 'MUTATION_ON_ENTER',
      message: `Mutating script "${script.label}" cannot run automatically in onEnter.`,
      location,
    })
  }
  if (script.mutates === true && trigger === 'onChange') {
    env.findings.push({
      severity: 'error',
      code: 'MUTATION_ON_CHANGE',
      message: `Mutating script "${script.label}" cannot run automatically when a field changes.`,
      location,
    })
  }
  const hasConfirmMessage =
    script.confirmMessage !== undefined && script.confirmMessage.trim() !== ''
  if (script.mutates === true && action.confirm !== true && !hasConfirmMessage) {
    env.findings.push({
      severity: 'warning',
      code: 'MUTATION_WITHOUT_CONFIRM',
      message: `Mutating script "${script.label}" has no confirmation prompt.`,
      location,
    })
  }
}

const SCRIPT_LITERAL_CALL_RE = /\bcall\s*\(\s*['"]([^'"]+)['"]/g

function lintScriptCallTargets(
  spec: StackSpec,
  scriptId: string,
  script: NonNullable<StackSpec['scripts']>[string],
  findings: LintFinding[],
): void {
  for (const match of script.code.matchAll(SCRIPT_LITERAL_CALL_RE)) {
    const bindingKey = match[1]?.trim() ?? ''
    if (bindingKey === '') {
      continue
    }
    const binding = spec.orchestrations[bindingKey]
    if (binding === undefined) {
      findings.push({
        severity: 'error',
        code: 'UNKNOWN_ORCHESTRATION',
        message: `Script "${script.label}" calls undeclared orchestration binding "${bindingKey}".`,
        location: `scripts.${scriptId}`,
      })
      continue
    }
    if (binding.mode === 'mutation' && script.mutates !== true) {
      findings.push({
        severity: 'error',
        code: 'SCRIPT_READONLY_MUTATION_CALL',
        message: `Read-only script "${script.label}" cannot call mutation binding "${bindingKey}". Set mutates: true.`,
        location: `scripts.${scriptId}`,
      })
    }
  }
}

function lintDeclaredScriptsSync(
  spec: StackSpec,
  targets: ReadonlySet<StackTarget>,
  findings: LintFinding[],
): void {
  if (spec.scripts === undefined) {
    return
  }
  const entries = Object.entries(spec.scripts)
  for (const [id, script] of entries) {
    if (script.code.trim() === '') {
      findings.push({
        severity: 'error',
        code: 'SCRIPT_SYNTAX_ERROR',
        message: 'Script code cannot be empty.',
        location: `scripts.${id}`,
      })
      continue
    }
    lintScriptCallTargets(spec, id, script, findings)
  }
  if ((targets.has('android') || targets.has('ios')) && entries.length > 0) {
    findings.push({
      severity: 'warning',
      code: 'ANDROID_OTA_SCRIPT_POLICY',
      message:
        'Mobile target includes custom scripts. Mode A Managed Player only runs Tier-1 declarative specs OTA; bake into Mode B or MDM package to ship scripted Stacks on mobile.',
      location: 'scripts',
    })
  }
}

/** Lazily loads Psychoscript only when a Stack declares scripts and compiles every script body. */
export async function lintStackScripts(spec: StackSpec): Promise<LintFinding[]> {
  const entries = Object.entries(spec.scripts ?? {})
  if (entries.length === 0) {
    return []
  }
  const { compileStackScript } = await import('./script-runner.ts')
  const findings: LintFinding[] = []
  for (const [id, script] of entries) {
    const check = compileStackScript(script.code)
    if (!check.ok) {
      findings.push({
        severity: 'error',
        code: 'SCRIPT_SYNTAX_ERROR',
        message: check.message ?? 'Script failed to compile.',
        location: `scripts.${id}`,
      })
    }
  }
  return findings
}

/** Runs draft-mode synchronous structural checks plus async Psychoscript compilation checks. */
export async function lintStackSpecDeep(spec: StackSpec): Promise<LintFinding[]> {
  const syncFindings = lintStackSpec(spec)
  const scriptFindings = await lintStackScripts(spec)
  return [...syncFindings, ...scriptFindings]
}

/** Runs strict M11 publish-gate checks (sync) unconditionally — no opt-in flag. */
export function lintStackSpecForPublish(
  spec: StackSpec,
  options: LintStackOptions = {},
): LintFinding[] {
  return runLintStackSpec(spec, true, options)
}

/** Runs strict M11 publish-gate checks + async Psychoscript compilation unconditionally. */
export async function lintStackSpecForPublishAsync(
  spec: StackSpec,
  options?: LintStackOptions,
): Promise<LintFinding[]> {
  const syncFindings = lintStackSpecForPublish(spec, options)
  const scriptFindings = await lintStackScripts(spec)
  return [...syncFindings, ...scriptFindings]
}

/**
 * Unified strict M11 async preflight gate (`parseStackSpec` + `lintStackSpecForPublishAsync`)
 * shared across Quick Publish, Promotion Wizard, `publishJdeStackSpec`, `stack:bake`,
 * `stack:eject`, and MCP. Strict publish policy is always enforced with zero opt-out flags.
 */
export async function preflightStackSpecForPublishAsync(
  rawSpec: unknown,
  options?: LintStackOptions,
): Promise<PublishPreflightResult> {
  const parsed = parseStackSpec(rawSpec)
  if (!parsed.ok) {
    return {
      ok: false,
      parseErrors: parsed.errors,
      findings: [],
      message: `Fix preflight errors before publishing: ${parsed.errors[0] ?? 'invalid StackSpec.'}`,
    }
  }
  const findings = await lintStackSpecForPublishAsync(parsed.spec, options)
  if (hasLintErrors(findings)) {
    const first = findings.find((finding) => finding.severity === 'error')
    return {
      ok: false,
      parseErrors: [],
      findings,
      message: `Fix preflight errors before publishing: ${first?.message ?? 'invalid StackSpec.'}`,
    }
  }
  return { ok: true, spec: parsed.spec, findings }
}

function lintOpenE1App(
  action: Extract<StackAction, { type: 'openE1App' }>,
  location: string,
  env: LintEnv,
): void {
  const problem = validateE1AppLaunch({
    appId: action.appId,
    formId: action.formId,
    version: action.version,
  })
  if (problem !== undefined) {
    env.findings.push({
      severity: 'error',
      code: 'INVALID_E1_APP',
      message: problem,
      location,
    })
  }
}

function lintShellTarget(problem: string | undefined, location: string, env: LintEnv): void {
  if (problem !== undefined) {
    env.findings.push({
      severity: 'error',
      code: 'INVALID_E1_APP',
      message: problem,
      location,
    })
  }
}

function lintAndroidShellAction(label: string, location: string, env: LintEnv): void {
  if (env.targets.has('android') || env.targets.has('ios')) {
    const mobileOnly = !env.targets.has('e1')
    env.findings.push({
      severity: mobileOnly ? 'error' : 'warning',
      code: 'ANDROID_UNSUPPORTED_E1_ACTION',
      message: `${label} relies on the EnterpriseOne desktop JAS shell and is unavailable on mobile handhelds.`,
      location,
    })
  }
  if (env.targets.has('ignition')) {
    const ignitionWithoutE1 = !env.targets.has('e1')
    env.findings.push({
      severity: ignitionWithoutE1 ? 'error' : 'warning',
      code: 'IGNITION_UNSUPPORTED_E1_ACTION',
      message: `${label} relies on the EnterpriseOne desktop JAS shell and is unavailable inside Ignition Perspective.`,
      location,
    })
  }
}

function lintWriteTagAction(
  action: Extract<StackAction, { type: 'writeTag' }>,
  location: string,
  env: LintEnv,
  trigger: ActionTrigger,
): void {
  if (trigger === 'onEnter' || trigger === 'onChange') {
    env.findings.push({
      severity: 'error',
      code: 'IGNITION_TAG_WRITE_AUTO_TRIGGER',
      message: `PLC tag write "${action.tag}" cannot run automatically in ${trigger}.`,
      location,
    })
  }
  const tagSpec = env.spec.tags?.[action.tag]
  if (tagSpec !== undefined && tagSpec.mode !== 'write') {
    env.findings.push({
      severity: 'error',
      code: 'IGNITION_READONLY_TAG_WRITE',
      message: `PLC tag "${tagSpec.label}" (${action.tag}) is declared read-only and cannot be written.`,
      location,
    })
  }
}

function lintPrintLabelAction(
  action: Extract<StackAction, { type: 'printLabel' }>,
  location: string,
  env: LintEnv,
): void {
  if (action.format === 'zpl' && (action.zplTemplate?.trim() ?? '') === '') {
    env.findings.push({
      severity: 'error',
      code: 'INVALID_LINK',
      message: `Label print action "${action.label}" requires a ZPL template.`,
      location,
    })
  }
  if (action.format === 'jdeReport') {
    const key = action.binding?.trim() ?? ''
    if (key === '' || env.spec.orchestrations[key] === undefined) {
      env.findings.push({
        severity: 'error',
        code: 'UNKNOWN_ORCHESTRATION',
        message: `Label print action "${action.label}" references unknown orchestration "${key}".`,
        location,
      })
    }
  }
}

type DesktopShellAction = Extract<
  StackAction,
  {
    type:
      | 'openE1App'
      | 'openE1Ube'
      | 'openFastPath'
      | 'openMessageCenter'
      | 'sendE1Email'
      | 'sendE1MeetingInvite'
  }
>

const DESKTOP_SHELL_ACTION_TYPES: ReadonlySet<string> = new Set([
  'openMessageCenter',
  'openE1App',
  'openE1Ube',
  'openFastPath',
  'sendE1Email',
  'sendE1MeetingInvite',
])

function isDesktopShellAction(action: StackAction): action is DesktopShellAction {
  return DESKTOP_SHELL_ACTION_TYPES.has(action.type)
}

function lintDesktopShellAction(action: DesktopShellAction, location: string, env: LintEnv): void {
  switch (action.type) {
    case 'openMessageCenter':
      lintAndroidShellAction('Open Message Center', location, env)
      break
    case 'sendE1Email':
      lintAndroidShellAction('Send E1 Email', location, env)
      break
    case 'sendE1MeetingInvite':
      lintAndroidShellAction('Send E1 Meeting Invite', location, env)
      break
    case 'openE1App':
      lintOpenE1App(action, location, env)
      lintAndroidShellAction(`Open E1 App (${action.appId})`, location, env)
      break
    case 'openE1Ube':
      lintShellTarget(
        validateE1UbeLaunch({ ubeId: action.ubeId, version: action.version }),
        location,
        env,
      )
      lintAndroidShellAction(`Run E1 UBE (${action.ubeId})`, location, env)
      break
    case 'openFastPath':
      lintShellTarget(validateFastPathCommand(action.command), location, env)
      lintAndroidShellAction(`Fast Path (${action.command})`, location, env)
      break
    default:
      assertNever(action)
  }
}

function lintRunUbeAction(
  action: Extract<StackAction, { type: 'runUbe' }>,
  location: string,
  env: LintEnv,
): void {
  const report = action.reportName.trim()
  const version = action.reportVersion.trim()
  if (!/^R[A-Z0-9]{2,9}$/i.test(report)) {
    env.findings.push({
      severity: 'error',
      code: 'INVALID_UBE_ACTION',
      message: `runUbe reportName "${action.reportName}" must be a valid JD Edwards UBE ID (e.g. R42565).`,
      location,
    })
  }
  if (version === '') {
    env.findings.push({
      severity: 'error',
      code: 'INVALID_UBE_ACTION',
      message: `runUbe "${report || 'report'}" requires a non-empty reportVersion (e.g. XJDE0001).`,
      location,
    })
  }
}

function lintNavigateAction(
  action: Extract<StackAction, { type: 'navigate' }>,
  location: string,
  env: LintEnv,
): void {
  if (!env.cardIds.has(action.cardId)) {
    env.findings.push({
      severity: 'error',
      code: 'UNKNOWN_NAV_TARGET',
      message: `Card "${action.cardId}" does not exist.`,
      location,
    })
  }
}

function isPureStateAction(action: StackAction): action is Extract<
  StackAction,
  {
    type:
      | 'setState'
      | 'collection'
      | 'assert'
      | 'feedback'
      | 'focusField'
      | 'resetState'
      | 'closeDrawer'
  }
> {
  return (
    action.type === 'setState' ||
    action.type === 'collection' ||
    action.type === 'assert' ||
    action.type === 'feedback' ||
    action.type === 'focusField' ||
    action.type === 'resetState' ||
    action.type === 'closeDrawer'
  )
}

function isNestedFlowAction(
  action: StackAction,
): action is Extract<StackAction, { type: 'if' | 'confirm' | 'scanMatch' }> {
  return action.type === 'if' || action.type === 'confirm' || action.type === 'scanMatch'
}

function lintNestedActionControlFlow(
  action: Extract<StackAction, { type: 'if' | 'confirm' | 'scanMatch' }>,
  location: string,
  env: LintEnv,
  trigger: ActionTrigger,
): void {
  if (action.type === 'if') {
    lintActions(action.onTrue, `${location}.onTrue`, env, trigger)
    if (action.onFalse !== undefined) {
      lintActions(action.onFalse, `${location}.onFalse`, env, trigger)
    }
    return
  }
  if (action.type === 'confirm') {
    if (action.onConfirm !== undefined) {
      lintActions(action.onConfirm, `${location}.onConfirm`, env, trigger)
    }
    return
  }
  if (action.onMatch !== undefined) {
    lintActions(action.onMatch, `${location}.onMatch`, env, trigger)
  }
  if (action.onNoMatch !== undefined) {
    lintActions(action.onNoMatch, `${location}.onNoMatch`, env, trigger)
  }
}

function lintFreshnessCheckAction(
  action: Extract<StackAction, { type: 'freshnessCheck' }>,
  location: string,
  env: LintEnv,
): void {
  const binding = env.spec.orchestrations[action.binding]
  if (binding === undefined) {
    env.findings.push({
      severity: 'error',
      code: 'UNKNOWN_ORCHESTRATION',
      message: `Freshness check references unknown orchestration "${action.binding}".`,
      location,
    })
  } else if (binding.mode !== 'query') {
    env.findings.push({
      severity: 'error',
      code: 'MUTATION_IN_FRESHNESS_CHECK',
      message: `Freshness check "${action.binding}" must reference a read-only (mode: "query") orchestration.`,
      location,
    })
  }
  if (action.keys.every((k) => k.trim() === '')) {
    env.findings.push({
      severity: 'error',
      code: 'INVALID_FRESHNESS_KEYS',
      message: 'Freshness check requires at least one non-empty identity key.',
      location,
    })
  }
}

function lintSingleAction(
  action: StackAction,
  location: string,
  env: LintEnv,
  trigger: ActionTrigger,
): void {
  if (isDesktopShellAction(action)) {
    lintDesktopShellAction(action, location, env)
    return
  }
  if (isPureStateAction(action)) {
    return
  }
  if (isNestedFlowAction(action)) {
    lintNestedActionControlFlow(action, location, env, trigger)
    return
  }
  switch (action.type) {
    case 'navigate':
      lintNavigateAction(action, location, env)
      break
    case 'callOrchestration':
      lintOrchestrationCall(action, location, env, trigger)
      break
    case 'runScript':
      lintScriptCall(action, location, env, trigger)
      break
    case 'printLabel':
      lintPrintLabelAction(action, location, env)
      break
    case 'runUbe':
      lintRunUbeAction(action, location, env)
      break
    case 'writeTag':
      lintWriteTagAction(action, location, env, trigger)
      break
    case 'runTransaction':
      lintTransactionCall(action, location, env, trigger)
      break
    case 'freshnessCheck':
      lintFreshnessCheckAction(action, location, env)
      break
    default:
      assertNever(action)
  }
}

function lintActions(
  actions: readonly StackAction[],
  location: string,
  env: LintEnv,
  trigger: ActionTrigger,
): void {
  const hasMutationCall = actions.some(
    (step) =>
      step.type === 'callOrchestration' &&
      env.spec.orchestrations[step.binding]?.mode === 'mutation',
  )
  for (const action of actions) {
    if (hasMutationCall && action.type === 'writeTag') {
      env.findings.push({
        severity: 'warning',
        code: 'IGNITION_TAG_WRITE_BEFORE_CONFIRM',
        message: `writeTag "${action.tag}" sits alongside a mutating JDE call. Move writeTag inside the mutation's onSuccess chain so the PLC handshake only runs after JDE confirms.`,
        location,
      })
    }
    lintSingleAction(action, location, env, trigger)
  }
}

function lintLookupBindingKey(
  bindingKey: string,
  fieldLabel: string,
  location: string,
  env: LintEnv,
): void {
  const binding = env.spec.orchestrations[bindingKey]
  if (binding === undefined) {
    env.findings.push({
      severity: 'error',
      code: 'UNKNOWN_ORCHESTRATION',
      message: `Lookup field "${fieldLabel}" points to unknown orchestration "${bindingKey}".`,
      location,
    })
  } else if (binding.mode === 'mutation') {
    env.findings.push({
      severity: 'error',
      code: 'MUTATION_ON_ENTER',
      message: `Lookup field "${fieldLabel}" cannot use write orchestration "${binding.name}".`,
      location,
    })
  }
}

function lintLookupField(
  field: Extract<StackBlock, { kind: 'form' }>['fields'][number],
  here: string,
  env: LintEnv,
): void {
  if (field.kind !== 'lookup') {
    return
  }
  if (field.lookupBinding) {
    lintLookupBindingKey(field.lookupBinding, field.label, `${here}.${field.id}`, env)
  }
  for (const mode of field.searchModes ?? []) {
    lintLookupBindingKey(
      mode.binding,
      field.label,
      `${here}.${field.id}.searchModes.${mode.id}`,
      env,
    )
  }
}

function lintScanRule(
  rule: NonNullable<Extract<StackBlock, { kind: 'form' }>['fields'][number]['scanRules']>[number],
  loc: string,
  env: LintEnv,
): void {
  const prefix = rule.prefix?.trim() ?? ''
  const pattern = rule.pattern?.trim() ?? ''
  if (rule.label.trim() === '' || (prefix === '' && pattern === '')) {
    env.findings.push({
      severity: 'error',
      code: 'INVALID_SCAN_RULE',
      message: `Scan rule "${rule.id}" needs a label and a prefix or regex pattern.`,
      location: loc,
    })
  } else if (pattern !== '') {
    const problem = validateScanRulePattern(pattern)
    if (problem !== undefined) {
      env.findings.push({
        severity: 'error',
        code: 'INVALID_SCAN_RULE',
        message: `Scan rule "${rule.label}" has an invalid pattern: ${problem}`,
        location: loc,
      })
    }
  }
  if (rule.onMatch !== undefined && rule.onMatch.length > 0) {
    lintActions(rule.onMatch, `${loc}.onMatch`, env, 'manual')
  }
}

function lintScanField(
  field: Extract<StackBlock, { kind: 'form' }>['fields'][number],
  here: string,
  env: LintEnv,
): void {
  if (field.kind !== 'scan') {
    return
  }
  for (const rule of field.scanRules ?? []) {
    lintScanRule(rule, `${here}.${field.id}.scanRules.${rule.id}`, env)
  }
  if (field.onScan !== undefined && field.onScan.length > 0) {
    lintActions(field.onScan, `${here}.${field.id}.onScan`, env, 'manual')
  }
}

function lintNumericRange(
  field: Extract<StackBlock, { kind: 'form' }>['fields'][number],
  here: string,
  env: LintEnv,
): void {
  if (field.kind !== 'number' && field.kind !== 'quantity') {
    return
  }
  if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
    env.findings.push({
      severity: 'warning',
      code: 'INVALID_FIELD_RANGE',
      message: `Number field "${field.label}" has a minimum greater than its maximum.`,
      location: `${here}.${field.id}`,
    })
  }
}

function lintRfidCapacity(
  field: Extract<StackBlock, { kind: 'form' }>['fields'][number],
  here: string,
  env: LintEnv,
): void {
  const limit = field.rfid?.maxTags
  if (
    field.kind === 'rfidBatch' &&
    limit !== undefined &&
    (!Number.isInteger(limit) || limit < 1 || limit > 2000)
  ) {
    env.findings.push({
      severity: 'error',
      code: 'INVALID_FIELD_RANGE',
      message: `Set the maximum tag count for "${field.label}" to a whole number from 1 to 2000.`,
      location: `${here}.${field.id}`,
    })
  }
}

function lintSingleFormField(
  field: Extract<StackBlock, { kind: 'form' }>['fields'][number],
  here: string,
  env: LintEnv,
): void {
  const source = field.optionsSource
  if (
    (field.kind === 'select' || field.kind === 'lookup') &&
    source !== undefined &&
    (source.rowsPath.trim() === '' || source.valueKey.trim() === '')
  ) {
    env.findings.push({
      severity: 'warning',
      code: 'INCOMPLETE_DYNAMIC_OPTIONS',
      message: `Dropdown "${field.label}" needs both a lookup data source and value column.`,
      location: `${here}.${field.id}`,
    })
  }
  lintRfidCapacity(field, here, env)
  lintLookupField(field, here, env)
  lintScanField(field, here, env)
  lintNumericRange(field, here, env)
  if (field.onChange !== undefined && field.onChange.length > 0) {
    lintActions(field.onChange, `${here}.${field.id}.onChange`, env, 'onChange')
  }
}

function lintFormFields(
  block: Extract<StackBlock, { kind: 'form' }>,
  here: string,
  env: LintEnv,
): void {
  for (const field of block.fields) {
    lintSingleFormField(field, here, env)
  }
}

function lintTableBlock(
  block: Extract<StackBlock, { kind: 'table' }>,
  here: string,
  env: LintEnv,
): void {
  if (block.mobileCardTemplate !== undefined && block.mobileCardTemplate.titleKey.trim() === '') {
    env.findings.push({
      severity: 'error',
      code: 'INCOMPLETE_MOBILE_CARD',
      message: `Table "${block.title}" mobileCardTemplate requires a non-empty titleKey.`,
      location: `${here}.mobileCardTemplate`,
    })
  }
  if (block.rowActions !== undefined) {
    lintActions(block.rowActions, `${here}.rowActions`, env, 'manual')
  }
  if (block.rowButtons !== undefined) {
    lintButtonList(block.rowButtons, `${here}.rowButtons`, env)
  }
  if (block.groupHeader?.actions !== undefined) {
    lintButtonList(block.groupHeader.actions, `${here}.groupHeader.actions`, env)
  }
  if (block.bulkAction !== undefined) {
    lintOrchestrationCall(
      {
        type: 'callOrchestration',
        binding: block.bulkAction.binding,
        inputs: block.bulkAction.inputs,
        confirm: block.bulkAction.confirm,
        onSuccess: block.bulkAction.onSuccess,
      },
      `${here}.bulkAction`,
      env,
      'manual',
    )
  }
}

function lintButtonList(
  buttons: readonly {
    readonly id: string
    readonly actions: readonly StackAction[]
  }[],
  here: string,
  env: LintEnv,
): void {
  for (const button of buttons) {
    lintActions(button.actions, `${here}.${button.id}`, env, 'manual')
  }
}

function lintChartBlock(
  block: Extract<StackBlock, { kind: 'chart' }>,
  here: string,
  env: LintEnv,
): void {
  if (block.rowsPath.trim() === '' || block.labelKey.trim() === '') {
    env.findings.push({
      severity: 'warning',
      code: 'INCOMPLETE_CHART',
      message: `Chart "${block.title}" needs both a data source and a category field.`,
      location: here,
    })
  }
}

function lintFileUploadBlock(
  block: Extract<StackBlock, { kind: 'fileUpload' }>,
  here: string,
  env: LintEnv,
): void {
  if (block.targetStateKey.trim() === '') {
    env.findings.push({
      severity: 'warning',
      code: 'INCOMPLETE_FILE_UPLOAD',
      message: `File upload "${block.title}" needs a saved data name so tables can read uploaded rows.`,
      location: here,
    })
  }
}

function lintAttachmentsBlock(
  block: Extract<StackBlock, { kind: 'attachments' }>,
  here: string,
  env: LintEnv,
): void {
  const binding = env.spec.orchestrations[block.binding]
  if (binding === undefined) {
    env.findings.push({
      severity: 'error',
      code: 'UNKNOWN_ORCHESTRATION',
      message: `Attachments "${block.title}" points to unknown orchestration "${block.binding}".`,
      location: here,
    })
  } else if (binding.mode === 'mutation') {
    env.findings.push({
      severity: 'error',
      code: 'MUTATION_ON_ENTER',
      message: `Attachments "${block.title}" must use a read-only lookup orchestration for loading.`,
      location: here,
    })
  }
  if (block.addBinding !== undefined && block.addBinding.trim() !== '') {
    const addOrch = env.spec.orchestrations[block.addBinding]
    if (addOrch === undefined) {
      env.findings.push({
        severity: 'error',
        code: 'UNKNOWN_ORCHESTRATION',
        message: `Attachments "${block.title}" points to unknown add-note orchestration "${block.addBinding}".`,
        location: `${here}.addBinding`,
      })
    }
  }
  if (block.uploadBinding !== undefined && block.uploadBinding.trim() !== '') {
    const uploadOrch = env.spec.orchestrations[block.uploadBinding]
    if (uploadOrch === undefined) {
      env.findings.push({
        severity: 'error',
        code: 'UNKNOWN_ORCHESTRATION',
        message: `Attachments "${block.title}" points to unknown file-upload orchestration "${block.uploadBinding}".`,
        location: `${here}.uploadBinding`,
      })
    }
  }
}

const LEAF_LINTERS: {
  readonly [K in LeafKind]: (
    block: Extract<StackBlock, { kind: K }>,
    here: string,
    env: LintEnv,
  ) => void
} = {
  // Explicit lint decision: a banner is display-only (no actions, children, or references to lint).
  banner: () => {},
  progress: () => {},
}

const BLOCK_LINTERS: {
  readonly [K in BespokeKind]: (
    block: Extract<StackBlock, { kind: K }>,
    here: string,
    env: LintEnv,
  ) => void
} = {
  facts: () => {},
  metrics: (b, here, env) => {
    for (const item of b.items) {
      if (item.onClick !== undefined && item.onClick.length > 0) {
        lintActions(item.onClick, `${here}.${item.id}.onClick`, env, 'manual')
      }
    }
  },
  rawResponse: () => {},
  decisionBar: (b, here, env) => {
    if (env.spec.approvals?.[b.policyId] === undefined) {
      env.findings.push({
        severity: 'error',
        code: 'UNKNOWN_APPROVAL_POLICY',
        message: `DecisionBar "${b.id}" references undeclared approval policy "${b.policyId}".`,
        location: here,
      })
    }
  },
  chart: (b, here, env) => lintChartBlock(b, here, env),
  attachments: (b, here, env) => lintAttachmentsBlock(b, here, env),
  fileUpload: (b, here, env) => {
    lintFileUploadBlock(b, here, env)
    if (env.targets.has('android') && !env.targets.has('e1')) {
      env.findings.push({
        severity: 'warning',
        code: 'ANDROID_DESKTOP_FILE_UPLOAD',
        message: `Spreadsheet upload block "${b.title}" is designed for desktop Classic Pages and is uncommon on Android rugged handhelds.`,
        location: here,
      })
    }
  },
  section: () => {},
  split: () => {},
  tabs: () => {},
  form: (b, here, env) => {
    lintFormFields(b, here, env)
    lintButtonList(b.actions, here, env)
  },
  table: (b, here, env) => lintTableBlock(b, here, env),
  actions: (b, here, env) => lintButtonList(b.buttons, here, env),
}

function lintSingleBlock(block: StackBlock, here: string, env: LintEnv): void {
  const fn = (isLeafKind(block.kind) ? LEAF_LINTERS[block.kind] : BLOCK_LINTERS[block.kind]) as (
    b: StackBlock,
    loc: string,
    e: LintEnv,
  ) => void
  fn(block, here, env)
  const childSlots = getBlockChildLists(block)
  for (const child of childSlots) {
    const childLoc = childSlots.length === 1 ? here : `${here}.${child.slot}`
    lintBlocks(child.blocks, childLoc, env)
  }
}

function lintBlocks(blocks: readonly StackBlock[], location: string, env: LintEnv): void {
  for (const block of blocks) {
    lintSingleBlock(block, `${location}.${block.id}`, env)
  }
}

function lintTransactionCall(
  action: Extract<StackAction, { type: 'runTransaction' }>,
  location: string,
  env: LintEnv,
  trigger: ActionTrigger,
): void {
  const tx = env.spec.transactions?.[action.transactionId]
  if (tx === undefined) {
    env.findings.push({
      severity: 'error',
      code: 'UNKNOWN_TRANSACTION',
      message: `Transaction "${action.transactionId}" is not declared.`,
      location,
    })
    return
  }
  lintMutationTrigger(`Transaction "${tx.label}"`, trigger, location, env)
  const hasConfirm = Boolean(action.confirm || tx.confirmMessage?.trim())
  if (!hasConfirm) {
    env.findings.push({
      severity: 'warning',
      code: 'MUTATION_WITHOUT_CONFIRM',
      message: `Transaction "${tx.label}" has no confirmation prompt.`,
      location,
    })
  }
  if (action.onSuccess !== undefined) {
    lintActions(action.onSuccess, `${location}.onSuccess`, env, trigger)
  }
}

interface RawApprovalTier {
  readonly role?: unknown
  readonly anyone?: unknown
  readonly maxAmount?: unknown
  readonly slaHours?: unknown
  readonly escalateToRole?: unknown
}

function rawApprovalTierRecord(rawTier: unknown): RawApprovalTier | undefined {
  if (rawTier === null || typeof rawTier !== 'object' || Array.isArray(rawTier)) {
    return undefined
  }
  return rawTier as RawApprovalTier
}

function validApprovalTierMax(rawMax: unknown): number | undefined {
  if (typeof rawMax !== 'number' || !Number.isFinite(rawMax) || rawMax < 0) {
    return undefined
  }
  return rawMax
}

function lintApprovalTierRole(
  policyId: string,
  index: number,
  tier: RawApprovalTier,
  findings: LintFinding[],
): void {
  const anyone = tier.anyone === true
  const role = typeof tier.role === 'string' ? tier.role.trim() : ''
  if (anyone || role !== '') {
    return
  }
  findings.push({
    severity: 'error',
    code: 'APPROVAL_TIER_MISSING_ROLE',
    message: `Approval policy "${policyId}" tier ${index + 1} has no JDE role. Set a role or mark the tier as anyone.`,
    location: `approvals.${policyId}.tiers.${index}.role`,
  })
}

function lintApprovalBoundedTierOrder(options: {
  readonly policyId: string
  readonly index: number
  readonly max: number
  readonly previousMax: number | undefined
  readonly sawUnbounded: boolean
  readonly findings: LintFinding[]
}): void {
  const { policyId, index, max, previousMax, sawUnbounded, findings } = options
  if (sawUnbounded) {
    findings.push({
      severity: 'error',
      code: 'APPROVAL_TIERS_OVERLAP',
      message: `Approval policy "${policyId}" tier ${index + 1} follows an unbounded tier, so their ranges overlap.`,
      location: `approvals.${policyId}.tiers.${index}.maxAmount`,
    })
  }
  if (previousMax !== undefined && max <= previousMax) {
    findings.push({
      severity: 'error',
      code: 'APPROVAL_TIERS_OVERLAP',
      message: `Approval policy "${policyId}" tier ${index + 1} maxAmount ${max} must be greater than the previous tier maxAmount ${previousMax}.`,
      location: `approvals.${policyId}.tiers.${index}.maxAmount`,
    })
  }
}

function lintApprovalTopUnbounded(
  policyId: string,
  rawTiers: readonly unknown[],
  findings: LintFinding[],
): void {
  if (rawTiers.length === 0) {
    return
  }
  const last = rawApprovalTierRecord(rawTiers.at(-1))
  if (last?.maxAmount === undefined) {
    return
  }
  findings.push({
    severity: 'error',
    code: 'APPROVAL_TIERS_NOT_CONTIGUOUS',
    message: `Approval policy "${policyId}" tiers must end with an unbounded top tier (omit maxAmount on the last tier).`,
    location: `approvals.${policyId}.tiers`,
  })
}

function lintApprovalTiers(
  policyId: string,
  policy: NonNullable<StackSpec['approvals']>[string],
  findings: LintFinding[],
): void {
  const rawTiers: readonly unknown[] = Array.isArray(policy.tiers) ? policy.tiers : []
  let previousMax: number | undefined
  let sawUnbounded = false
  rawTiers.forEach((rawTier, index) => {
    const tier = rawApprovalTierRecord(rawTier)
    if (tier === undefined) {
      findings.push({
        severity: 'error',
        code: 'APPROVAL_TIERS_NOT_CONTIGUOUS',
        message: `Approval policy "${policyId}" tier ${index + 1} is malformed and cannot be routed.`,
        location: `approvals.${policyId}.tiers.${index}`,
      })
      return
    }
    lintApprovalTierRole(policyId, index, tier, findings)
    if (
      tier.slaHours !== undefined &&
      (typeof tier.slaHours !== 'number' || !Number.isFinite(tier.slaHours) || tier.slaHours <= 0)
    ) {
      findings.push({
        severity: 'error',
        code: 'INVALID_APPROVAL_SLA',
        message: `Approval policy "${policyId}" tier ${index + 1} slaHours must be a positive number.`,
        location: `approvals.${policyId}.tiers.${index}.slaHours`,
      })
    }
    if (
      tier.escalateToRole !== undefined &&
      (typeof tier.escalateToRole !== 'string' || tier.escalateToRole.trim() === '')
    ) {
      findings.push({
        severity: 'error',
        code: 'INVALID_APPROVAL_SLA',
        message: `Approval policy "${policyId}" tier ${index + 1} escalateToRole cannot be blank.`,
        location: `approvals.${policyId}.tiers.${index}.escalateToRole`,
      })
    }
    const rawMax = tier.maxAmount
    if (rawMax === undefined) {
      if (index < rawTiers.length - 1) {
        findings.push({
          severity: 'error',
          code: 'APPROVAL_TIERS_OVERLAP',
          message: `Approval policy "${policyId}" tier ${index + 1} has no maxAmount before later tiers, so its range overlaps them.`,
          location: `approvals.${policyId}.tiers.${index}.maxAmount`,
        })
      }
      sawUnbounded = true
      return
    }
    const max = validApprovalTierMax(rawMax)
    if (max === undefined) {
      findings.push({
        severity: 'error',
        code: 'APPROVAL_TIERS_NOT_CONTIGUOUS',
        message: `Approval policy "${policyId}" tier ${index + 1} maxAmount must be a non-negative finite number.`,
        location: `approvals.${policyId}.tiers.${index}.maxAmount`,
      })
      return
    }
    lintApprovalBoundedTierOrder({
      policyId,
      index,
      max,
      previousMax,
      sawUnbounded,
      findings,
    })
    previousMax = max
  })
  lintApprovalTopUnbounded(policyId, rawTiers, findings)
}

interface ApprovalCardMutation {
  readonly label: string
  readonly binding: string | undefined
  readonly location: string
}

function orchestrationApprovalMutation(
  spec: StackSpec,
  bindingKey: string,
  location: string,
): readonly ApprovalCardMutation[] {
  const binding = spec.orchestrations[bindingKey]
  if (binding?.mode !== 'mutation') {
    return []
  }
  return [{ label: binding.name, binding: bindingKey, location }]
}

function transactionApprovalMutations(
  spec: StackSpec,
  transactionId: string,
  location: string,
): readonly ApprovalCardMutation[] {
  const tx = spec.transactions?.[transactionId]
  if (tx === undefined) {
    return []
  }
  const mutations: ApprovalCardMutation[] = []
  for (const step of tx.steps) {
    if (step.kind === 'mediaUpload' || step.kind === 'printLabel') {
      mutations.push({ label: tx.label, binding: undefined, location })
      continue
    }
    const bindingKey = transactionStepBindingKey(step)
    if (bindingKey !== undefined) {
      mutations.push(...orchestrationApprovalMutation(spec, bindingKey, location))
    }
  }
  return mutations
}

function actionApprovalMutations(
  spec: StackSpec,
  action: StackAction,
  location: string,
): readonly ApprovalCardMutation[] {
  if (action.type === 'callOrchestration') {
    return orchestrationApprovalMutation(spec, action.binding, location)
  }
  if (action.type === 'runScript') {
    const script = spec.scripts?.[action.scriptId]
    return script?.mutates === true ? [{ label: script.label, binding: undefined, location }] : []
  }
  if (action.type === 'runTransaction') {
    return transactionApprovalMutations(spec, action.transactionId, location)
  }
  if (action.type === 'writeTag') {
    return [{ label: `writeTag:${action.tag}`, binding: undefined, location }]
  }
  if (action.type === 'printLabel') {
    return [{ label: `printLabel:${action.label}`, binding: action.binding, location }]
  }
  if (action.type === 'runUbe') {
    return [{ label: `runUbe:${action.reportName}`, binding: undefined, location }]
  }
  return []
}

function blockApprovalMutations(
  spec: StackSpec,
  block: StackBlock,
  location: string,
): readonly ApprovalCardMutation[] {
  if (block.kind !== 'attachments') {
    return []
  }
  const out: ApprovalCardMutation[] = []
  if (block.addBinding !== undefined) {
    out.push(...orchestrationApprovalMutation(spec, block.addBinding, `${location}.addBinding`))
  }
  if (block.uploadBinding !== undefined) {
    out.push(
      ...orchestrationApprovalMutation(spec, block.uploadBinding, `${location}.uploadBinding`),
    )
  }
  return out
}

function allowedApprovalBindings(spec: StackSpec, policyIds: ReadonlySet<string>): Set<string> {
  const allowed = new Set<string>()
  for (const policyId of policyIds) {
    const policy = spec.approvals?.[policyId]
    if (policy === undefined) {
      continue
    }
    if (policy.approveBinding.trim() !== '') {
      allowed.add(policy.approveBinding)
    }
    if (policy.rejectBinding !== undefined && policy.rejectBinding.trim() !== '') {
      allowed.add(policy.rejectBinding)
    }
  }
  return allowed
}

function lintCardApprovalMutations(options: {
  readonly cardId: string
  readonly policyIds: ReadonlySet<string>
  readonly mutations: readonly ApprovalCardMutation[]
  readonly spec: StackSpec
  readonly findings: LintFinding[]
}): void {
  const { cardId, policyIds, mutations, spec, findings } = options
  const allowed = allowedApprovalBindings(spec, policyIds)
  const policyList = [...policyIds].join(', ')
  for (const mutation of mutations) {
    if (mutation.binding !== undefined && allowed.has(mutation.binding)) {
      continue
    }
    findings.push({
      severity: 'error',
      code: 'APPROVAL_MUTATION_NOT_GATED',
      message: `Mutation "${mutation.label}" on approval card "${cardId}" is not gated by approval policy "${policyList}". Use the policy's approveBinding or rejectBinding, or move the mutation to a card without a decisionBar.`,
      location: mutation.location,
    })
  }
}

function lintApprovalGating(spec: StackSpec, findings: LintFinding[]): void {
  const policiesByCard = new Map<string, Set<string>>()
  const mutationsByCard = new Map<string, ApprovalCardMutation[]>()
  const addMutations = (cardId: string, mutations: readonly ApprovalCardMutation[]): void => {
    if (mutations.length === 0) {
      return
    }
    const existing = mutationsByCard.get(cardId)
    if (existing === undefined) {
      mutationsByCard.set(cardId, [...mutations])
    } else {
      existing.push(...mutations)
    }
  }
  walkStackSpec(spec, {
    onBlock(block, ctx) {
      if (block.kind === 'decisionBar') {
        const policies = policiesByCard.get(ctx.card.id) ?? new Set<string>()
        policies.add(block.policyId)
        policiesByCard.set(ctx.card.id, policies)
      }
      addMutations(ctx.card.id, blockApprovalMutations(spec, block, ctx.location))
    },
    onAction(action, _trigger, ctx) {
      addMutations(ctx.card.id, actionApprovalMutations(spec, action, ctx.location))
    },
  })
  for (const [cardId, policyIds] of policiesByCard) {
    const mutations = mutationsByCard.get(cardId)
    if (mutations !== undefined) {
      lintCardApprovalMutations({ cardId, policyIds, mutations, spec, findings })
    }
  }
}

function collectWrittenStateKeys(spec: StackSpec): ReadonlySet<string> {
  const written = new Set<string>()
  for (const resource of Object.values(spec.resources ?? {})) {
    if (resource.targetStateKey !== undefined) {
      written.add(resource.targetStateKey)
    }
  }
  walkStackSpec(spec, {
    onAction: (action) => {
      if (action.type === 'setState') {
        written.add(action.key)
      } else if (action.type === 'callOrchestration' && action.targetStateKey !== undefined) {
        written.add(action.targetStateKey)
      }
    },
    onBlock: (block) => {
      if (block.kind === 'form') {
        for (const field of block.fields) {
          written.add(field.stateKey)
        }
      }
    },
  })
  return written
}

function extractTopLevelStateAmountKey(amountExpr: unknown): string | undefined {
  if (typeof amountExpr === 'string') {
    const match = /^\{\{\s*state\.([A-Za-z0-9_]+)\s*\}\}$/.exec(amountExpr.trim())
    return match?.[1]
  }
  if (typeof amountExpr === 'object' && amountExpr !== null && '$state' in amountExpr) {
    const path = (amountExpr as { readonly $state?: unknown }).$state
    if (typeof path === 'string' && !path.includes('.')) {
      return path
    }
  }
  return undefined
}

function collectEditableFormStateKeys(spec: StackSpec): ReadonlySet<string> {
  const keys = new Set<string>()
  walkStackSpec(spec, {
    onBlock: (block) => {
      if (block.kind === 'form') {
        for (const field of block.fields) {
          keys.add(field.stateKey)
        }
      }
    },
  })
  return keys
}

function approvalPolicyHasDynamicTarget(
  policy: NonNullable<StackSpec['approvals']>[string],
  writtenKeys: ReadonlySet<string>,
  editableKeys: ReadonlySet<string>,
): boolean {
  const inputExprs = [
    ...Object.values(policy.approveInputs ?? {}),
    ...Object.values(policy.rejectInputs ?? {}),
  ]
  for (const expr of inputExprs) {
    const refKey = extractTopLevelStateAmountKey(expr)
    if (refKey !== undefined && (editableKeys.has(refKey) || writtenKeys.has(refKey))) {
      return true
    }
  }
  return false
}

function lintApprovals(spec: StackSpec, findings: LintFinding[]): void {
  const writtenStateKeys = collectWrittenStateKeys(spec)
  const editableFormKeys = collectEditableFormStateKeys(spec)
  for (const [policyId, policy] of Object.entries(spec.approvals ?? {})) {
    lintApprovalTiers(policyId, policy, findings)
    const amountKey = extractTopLevelStateAmountKey(policy.amountExpr)
    if (
      amountKey !== undefined &&
      typeof spec.initialState[amountKey] === 'number' &&
      !writtenStateKeys.has(amountKey) &&
      approvalPolicyHasDynamicTarget(policy, writtenStateKeys, editableFormKeys)
    ) {
      findings.push({
        severity: 'error',
        code: 'APPROVAL_CONSTANT_AMOUNT',
        message: `Approval policy "${policyId}" evaluates fixed initialState.${amountKey} without an authoritative query or row-selection write. Bind amountExpr to the selected JDE record instead.`,
        location: `approvals.${policyId}.amountExpr`,
      })
    }
    if (spec.orchestrations[policy.approveBinding] === undefined) {
      findings.push({
        severity: 'error',
        code: 'UNKNOWN_ORCHESTRATION',
        message: `Approval policy "${policyId}" references undeclared approveBinding "${policy.approveBinding}".`,
        location: `approvals.${policyId}.approveBinding`,
      })
    }
    if (
      policy.rejectBinding !== undefined &&
      policy.rejectBinding.trim() !== '' &&
      spec.orchestrations[policy.rejectBinding] === undefined
    ) {
      findings.push({
        severity: 'error',
        code: 'UNKNOWN_ORCHESTRATION',
        message: `Approval policy "${policyId}" references undeclared rejectBinding "${policy.rejectBinding}".`,
        location: `approvals.${policyId}.rejectBinding`,
      })
    }
  }
  lintApprovalGating(spec, findings)
}

function lintTransactions(spec: StackSpec, findings: LintFinding[]): void {
  for (const [txId, tx] of Object.entries(spec.transactions ?? {})) {
    const seenSteps = new Set<string>()
    for (const step of tx.steps) {
      if (seenSteps.has(step.id)) {
        findings.push({
          severity: 'error',
          code: 'DUPLICATE_TRANSACTION_STEP',
          message: `Transaction "${txId}" declares duplicate step ID "${step.id}".`,
          location: `transactions.${txId}.steps.${step.id}`,
        })
      }
      seenSteps.add(step.id)
      const descriptor = STACK_TRANSACTION_STEP_DESCRIPTORS[step.kind]
      const bindingKey = transactionStepBindingKey(step)
      if (bindingKey === undefined) {
        continue
      }
      const binding = spec.orchestrations[bindingKey]
      const kindPrefix = descriptor.references.binding === 'read-only' ? 'freshness ' : ''
      if (binding === undefined) {
        findings.push({
          severity: 'error',
          code: 'UNKNOWN_ORCHESTRATION',
          message: `Transaction "${txId}" ${kindPrefix}step "${step.id}" references undeclared orchestration "${bindingKey}".`,
          location: `transactions.${txId}.steps.${step.id}`,
        })
        continue
      }
      if (descriptor.references.binding === 'read-only' && binding.mode !== 'query') {
        findings.push({
          severity: 'error',
          code: 'MUTATION_IN_FRESHNESS_CHECK',
          message: `Transaction "${txId}" freshness step "${step.id}" must use a read-only (mode: "query") orchestration.`,
          location: `transactions.${txId}.steps.${step.id}`,
        })
      }
    }
  }
}

function lintResources(spec: StackSpec, findings: LintFinding[]): void {
  for (const [resId, res] of Object.entries(spec.resources ?? {})) {
    if (res.binding === undefined || res.binding.trim() === '') {
      continue
    }
    const orch = spec.orchestrations[res.binding]
    if (orch === undefined) {
      findings.push({
        severity: 'error',
        code: 'UNKNOWN_ORCHESTRATION',
        message: `Reactive resource "${resId}" references undeclared orchestration "${res.binding}".`,
        location: `resources.${resId}`,
      })
      continue
    }
    if (orch.mode === 'mutation') {
      findings.push({
        severity: 'error',
        code: 'RESOURCE_MUTATION_FORBIDDEN',
        message: `Reactive resource "${resId}" cannot invoke mutation orchestration "${orch.name}". Only read-only queries are allowed.`,
        location: `resources.${resId}`,
      })
    }
  }
}

function lintDataServiceBindings(spec: StackSpec, findings: LintFinding[]): void {
  for (const [key, binding] of Object.entries(spec.orchestrations)) {
    const raw = binding as {
      readonly dataService?: unknown
      readonly cacheOffline?: unknown
    }
    if (raw.dataService !== undefined && binding.mode === 'mutation') {
      findings.push({
        severity: 'error',
        code: 'DATASERVICE_ON_MUTATION',
        message: `Binding "${binding.label}" uses direct AIS Data Service, which is strictly read-only.`,
        location: `orchestrations.${key}`,
      })
    }
    if (raw.cacheOffline !== undefined && binding.mode === 'mutation') {
      findings.push({
        severity: 'error',
        code: 'CACHE_OFFLINE_ON_MUTATION',
        message: `Binding "${binding.label}" cannot enable cacheOffline because it is a mutation. Use cacheOffline on read-only queries only.`,
        location: `orchestrations.${key}.cacheOffline`,
      })
    }
  }
}

function lintCard(card: StackSpec['cards'][number], env: LintEnv): void {
  if (card.onEnter !== undefined) {
    lintActions(card.onEnter, `cards.${card.id}.onEnter`, env, 'onEnter')
  }
  if (card.refreshSeconds !== undefined && (!card.onEnter || card.onEnter.length === 0)) {
    env.findings.push({
      severity: 'warning',
      code: 'CARD_REFRESH_NO_ONENTER',
      message: `Card "${card.title}" has auto-refresh enabled (${card.refreshSeconds}s) but no auto-load lookup configured.`,
      location: `cards.${card.id}`,
    })
  }
  lintBlocks(card.blocks, `cards.${card.id}`, env)
}

function lintReconcileBindings(spec: StackSpec, findings: LintFinding[]): void {
  for (const [key, binding] of Object.entries(spec.orchestrations)) {
    const rec = binding.reconcileBinding
    if (rec === undefined) {
      continue
    }
    const target = spec.orchestrations[rec.bindingKey]
    if (target === undefined) {
      findings.push({
        severity: 'error',
        code: 'INVALID_RECONCILE_BINDING',
        message: `Reconciliation binding "${rec.bindingKey}" on "${binding.label}" is not declared.`,
        location: `orchestrations.${key}.reconcileBinding`,
      })
    } else if (target.mode !== 'query') {
      findings.push({
        severity: 'error',
        code: 'INVALID_RECONCILE_BINDING',
        message: `Reconciliation binding "${rec.bindingKey}" on "${binding.label}" must be a read-only query, not a mutation.`,
        location: `orchestrations.${key}.reconcileBinding`,
      })
    }
  }
}

function unsafeFootprintReason(footprint: Exclude<OrchestrationFootprint, 'read-only'>): string {
  switch (footprint) {
    case 'mutates':
      return 'writes to EnterpriseOne'
    case 'external-io':
      return 'calls external systems or sends notifications'
    case 'unknown-unverified':
      return 'could not be verified as read-only'
    default:
      return assertNever(footprint)
  }
}

/** A query binding must not reach a write. A read-only footprint never overrides a write contract. */
export function lintBindingModeFootprint(
  key: string,
  binding: OrchestrationBinding,
  footprint: OrchestrationFootprint | undefined,
): LintFinding | undefined {
  if (binding.mode !== 'query') {
    return undefined
  }
  const contractWrites = getJdeOrchestrationContract(binding.name)?.mode === 'mutation'
  const actual = contractWrites ? 'mutates' : footprint
  if (actual === undefined || actual === 'read-only') {
    return undefined
  }
  return {
    severity: 'error',
    code: 'BINDING_MODE_FOOTPRINT_MISMATCH',
    message: `Binding "${binding.label}" is set to query, but service "${binding.name}" ${unsafeFootprintReason(actual)}. Set its mode to mutation.`,
    location: `orchestrations.${key}`,
  }
}

function lintBindingModes(
  spec: StackSpec,
  options: LintStackOptions,
  findings: LintFinding[],
): void {
  for (const [key, binding] of Object.entries(spec.orchestrations)) {
    const footprint = options.orchestrationFootprints?.get(binding.name.trim())
    const finding = lintBindingModeFootprint(key, binding, footprint)
    if (finding !== undefined) {
      findings.push(finding)
    }
  }
}

const JDE_FORM_NAME_RE = /^P[A-Za-z0-9]{2,10}_W[A-Za-z0-9]{2,10}$/i
const FORM_SERVICE_ACTIONS = new Set(['R', 'C', 'U', 'D'])

function lintFormServiceBindings(spec: StackSpec, findings: LintFinding[]): void {
  for (const [key, binding] of Object.entries(spec.orchestrations)) {
    const fs = binding.formService
    if (fs === undefined) {
      continue
    }
    const loc = `orchestrations.${key}.formService`
    if (!JDE_FORM_NAME_RE.test(fs.formName.trim())) {
      findings.push({
        severity: 'error',
        code: 'INVALID_FORM_SERVICE',
        message: `Form Service binding "${binding.label}" requires a JDE formName like "P4113_W4113A".`,
        location: loc,
      })
    }
    if (!FORM_SERVICE_ACTIONS.has(fs.formServiceAction)) {
      findings.push({
        severity: 'error',
        code: 'INVALID_FORM_SERVICE',
        message: `Form Service binding "${binding.label}" must use formServiceAction R, C, U, or D.`,
        location: loc,
      })
    }
    if (binding.mode === 'query' && fs.formServiceAction !== 'R') {
      findings.push({
        severity: 'error',
        code: 'INVALID_FORM_SERVICE',
        message: `Read-only query binding "${binding.label}" cannot execute mutating Form Service action "${fs.formServiceAction}".`,
        location: loc,
      })
    }
    if (fs.formServiceAction !== 'R' && !fs.submitControlId?.trim()) {
      findings.push({
        severity: 'error',
        code: 'FORM_SERVICE_MISSING_SUBMIT',
        message: `Mutating Form Service binding "${binding.label}" has no submitControlId (OK button ID).`,
        location: loc,
      })
    }
  }
}

function lintUnknownTagRefs(
  spec: StackSpec,
  tagRefs: readonly { readonly tagKey: string; readonly location: string }[],
  env: LintEnv,
): void {
  const seenMissing = new Set<string>()
  for (const ref of tagRefs) {
    const dedupe = `${ref.location}:${ref.tagKey}`
    if (spec.tags?.[ref.tagKey] === undefined && !seenMissing.has(dedupe)) {
      seenMissing.add(dedupe)
      env.findings.push({
        severity: 'error',
        code: 'IGNITION_UNKNOWN_TAG',
        message: `PLC tag "${ref.tagKey}" is not declared in spec.tags.`,
        location: ref.location,
      })
    }
  }
}

function lintIgnitionTargetRules(spec: StackSpec, env: LintEnv): void {
  if (
    env.targets.has('ignition') &&
    spec.cafeOneParams !== undefined &&
    Object.keys(spec.cafeOneParams).length > 0
  ) {
    env.findings.push({
      severity: env.targets.has('e1') ? 'warning' : 'error',
      code: 'IGNITION_UNSUPPORTED_E1_ACTION',
      message:
        'cafeOneParams relies on EnterpriseOne Composite Page form interconnects and is unavailable inside Ignition Perspective.',
      location: 'cafeOneParams',
    })
  }
  const ir = compileStackIR(spec)
  lintUnknownTagRefs(spec, ir.tagRefs, env)
  const hasDeclaredTags = spec.tags !== undefined && Object.keys(spec.tags).length > 0
  if ((hasDeclaredTags || ir.tagRefs.length > 0) && !env.targets.has('ignition')) {
    env.findings.push({
      severity: 'warning',
      code: 'IGNITION_NON_IGNITION_TAG_USAGE',
      message:
        'PLC tags are declared in spec.tags, but "ignition" is not enabled in meta.targets. $tag expressions evaluate to null outside Ignition Perspective.',
      location: 'tags',
    })
  }
}

function collectBlankableFieldKeys(spec: StackSpec): Set<string> {
  const requiredKeys = new Set<string>()
  const optionalKeys = new Set<string>()
  walkStackSpec(spec, {
    onBlock: (block) => {
      if (block.kind !== 'form') {
        return
      }
      for (const field of block.fields) {
        if (field.required === true) {
          requiredKeys.add(field.stateKey)
        } else {
          optionalKeys.add(field.stateKey)
        }
      }
    },
  })
  const blankable = new Set<string>()
  for (const key of optionalKeys) {
    if (!requiredKeys.has(key)) {
      blankable.add(key)
    }
  }
  return blankable
}

function lintNumericPredicateOnBlankable(
  pred: PredicateExpr,
  location: string,
  blankableKeys: ReadonlySet<string>,
  seen: Set<string>,
  findings: LintFinding[],
): void {
  if (pred.op !== 'lt' && pred.op !== 'lte') {
    return
  }
  for (const ref of extractBindingExprRefs(pred.left)) {
    if (ref.kind !== 'state' || !blankableKeys.has(ref.rootKey)) {
      continue
    }
    const dedupe = `${location}:${ref.rootKey}:${pred.op}`
    if (seen.has(dedupe)) {
      continue
    }
    seen.add(dedupe)
    findings.push({
      severity: 'warning',
      code: 'NUMERIC_PREDICATE_ON_BLANKABLE_FIELD',
      message: `Numeric comparison "${pred.op}" reads optional field "${ref.rootKey}". Blank values evaluate to false (not 0); add an explicit empty check or mark the field required if blank should trigger.`,
      location,
    })
  }
}

function hasDerivedCycle(start: string, deps: ReadonlyMap<string, readonly string[]>): boolean {
  const stack: string[] = [...(deps.get(start) ?? [])]
  const visited = new Set<string>()
  while (stack.length > 0) {
    const next = stack.pop()
    if (next === undefined) {
      continue
    }
    if (next === start) {
      return true
    }
    if (visited.has(next)) {
      continue
    }
    visited.add(next)
    for (const child of deps.get(next) ?? []) {
      stack.push(child)
    }
  }
  return false
}

function lintDerivedDefinitions(spec: StackSpec, findings: LintFinding[]): void {
  const defs = spec.derived ?? {}
  const deps = new Map<string, string[]>()
  for (const [name, expr] of Object.entries(defs)) {
    const refs = extractBindingExprRefs(expr)
      .filter((r): r is { readonly kind: 'derived'; readonly name: string } => r.kind === 'derived')
      .map((r) => r.name)
    deps.set(name, refs)
  }
  for (const name of Object.keys(defs)) {
    if (hasDerivedCycle(name, deps)) {
      findings.push({
        severity: 'error',
        code: 'DERIVED_CYCLE',
        message: `Derived expression "${name}" references itself directly or indirectly.`,
        location: `derived.${name}`,
      })
    }
  }
  const seenMissing = new Set<string>()
  walkStackSpec(spec, {
    onExpr: (expr, ctx) => {
      for (const ref of extractBindingExprRefs(expr)) {
        if (ref.kind !== 'derived' || Object.hasOwn(defs, ref.name)) {
          continue
        }
        const dedupe = `${ctx.location}:${ref.name}`
        if (!seenMissing.has(dedupe)) {
          seenMissing.add(dedupe)
          findings.push({
            severity: 'error',
            code: 'UNKNOWN_DERIVED_KEY',
            message: `Derived expression "${ref.name}" is not declared in spec.derived.`,
            location: ctx.location,
          })
        }
      }
    },
  })
}

function lintNumericPredicatesOnBlankableFields(spec: StackSpec, findings: LintFinding[]): void {
  const blankableKeys = collectBlankableFieldKeys(spec)
  if (blankableKeys.size === 0) {
    return
  }
  const seen = new Set<string>()
  walkStackSpec(spec, {
    onPredicate: (pred, ctx) => {
      lintNumericPredicateOnBlankable(pred, ctx.location, blankableKeys, seen, findings)
    },
  })
}

function collectDrawerOnlyCardIds(spec: StackSpec): ReadonlySet<string> {
  const asDrawer = new Set<string>()
  const asFullCard = new Set<string>([spec.initialCard])
  walkStackSpec(spec, {
    onAction(action) {
      if (action.type === 'navigate') {
        ;(action.presentation === 'drawer' ? asDrawer : asFullCard).add(action.cardId)
      }
    },
  })
  return new Set([...asDrawer].filter((id) => !asFullCard.has(id)))
}

function lintUnreachableCards(
  spec: StackSpec,
  publishGate: boolean,
  findings: LintFinding[],
): void {
  if (spec.meta.navigation === 'stepper') {
    return
  }
  const ir = compileStackIR(spec)
  if (ir.unreachableCardIds.length === 0) {
    return
  }
  const drawerOnlyIds = publishGate ? undefined : collectDrawerOnlyCardIds(spec)
  const cardById = new Map(spec.cards.map((c) => [c.id, c]))
  for (const unreachableId of ir.unreachableCardIds) {
    if (!publishGate && !drawerOnlyIds?.has(unreachableId)) {
      continue
    }
    const card = cardById.get(unreachableId)
    if (card === undefined) {
      continue
    }
    findings.push({
      severity: 'error',
      code: 'UNREACHABLE_CARD',
      message: `Card "${card.title}" (${card.id}) cannot be reached from initialCard "${spec.initialCard}".`,
      location: `cards.${card.id}`,
    })
  }
}

function lintPublishGateMutationSafety(spec: StackSpec, findings: LintFinding[]): void {
  for (const [key, binding] of Object.entries(spec.orchestrations)) {
    if (binding.mode !== 'mutation') {
      continue
    }
    if (binding.confirmationEvidence === undefined) {
      findings.push({
        severity: 'error',
        code: 'MUTATION_MISSING_CONFIRMATION_EVIDENCE',
        message: `Mutation orchestration "${binding.name}" must declare confirmationEvidence before publish so bare SUCCESS replies cannot confirm without business proof.`,
        location: `orchestrations.${key}`,
      })
    }
    if (binding.reconcileBinding === undefined && binding.confirmationEvidence === undefined) {
      findings.push({
        severity: 'error',
        code: 'MUTATION_MISSING_RECONCILE',
        message: `Mutation orchestration "${binding.name}" must declare reconcileBinding or confirmationEvidence before publish.`,
        location: `orchestrations.${key}`,
      })
    }
  }
  // `TableBulkActionSpec` has no `onFailure`, so only a table's own bulk call is exempt.
  const bulkCallLocations = new Set<string>()
  walkStackSpec(spec, {
    onBlock(block, ctx) {
      if (block.kind === 'table' && block.bulkAction !== undefined) {
        bulkCallLocations.add(`${ctx.location}.bulkAction`)
      }
    },
    onAction(action, _trigger, ctx) {
      if (action.type === 'callOrchestration') {
        const binding = spec.orchestrations[action.binding]
        if (
          binding?.mode === 'mutation' &&
          !bulkCallLocations.has(ctx.location) &&
          (action.onFailure?.length ?? 0) === 0
        ) {
          findings.push({
            severity: 'error',
            code: 'MUTATION_MISSING_ON_FAILURE',
            message: `Mutation call "${binding.name}" must declare onFailure recovery actions before publish.`,
            location: ctx.location,
          })
        }
      } else if (action.type === 'runTransaction' && (action.onFailure?.length ?? 0) === 0) {
        findings.push({
          severity: 'error',
          code: 'MUTATION_MISSING_ON_FAILURE',
          message: `Transaction action "${action.transactionId}" must declare onFailure recovery actions before publish.`,
          location: ctx.location,
        })
      }
    },
  })
}

function applyPublishGateUpgrades(findings: LintFinding[]): void {
  for (let i = 0; i < findings.length; i += 1) {
    const item = findings[i]
    if (item?.code === 'MUTATION_WITHOUT_CONFIRM') {
      findings[i] = { ...item, severity: 'error' }
    }
  }
}

function lintCardIdsAndMeta(spec: StackSpec, findings: LintFinding[]): ReadonlySet<string> {
  const cardIds = new Set<string>()
  for (const card of spec.cards) {
    if (cardIds.has(card.id)) {
      findings.push({
        severity: 'error',
        code: 'DUPLICATE_CARD_ID',
        message: `Card ID "${card.id}" is defined more than once.`,
        location: `cards.${card.id}`,
      })
    }
    cardIds.add(card.id)
  }
  if (!cardIds.has(spec.initialCard)) {
    findings.push({
      severity: 'error',
      code: 'MISSING_INITIAL_CARD',
      message: `Initial card "${spec.initialCard}" is not defined in cards.`,
      location: 'initialCard',
    })
  }
  if (
    spec.meta.docUrl !== undefined &&
    spec.meta.docUrl.trim() !== '' &&
    !webLink(spec.meta.docUrl)
  ) {
    findings.push({
      severity: 'error',
      code: 'INVALID_LINK',
      message: 'Documentation link must be an http:// or https:// URL.',
      location: 'meta.docUrl',
    })
  }
  if (
    spec.meta.emailBinding !== undefined &&
    spec.meta.emailBinding.trim() !== '' &&
    spec.orchestrations[spec.meta.emailBinding] === undefined
  ) {
    findings.push({
      severity: 'error',
      code: 'UNKNOWN_ORCHESTRATION',
      message: `Email results binding "${spec.meta.emailBinding}" is not declared.`,
      location: 'meta.emailBinding',
    })
  }
  return cardIds
}

function lintInvariantTargets({ spec, cardIds, findings }: LintEnv): void {
  for (const [id, invariant] of Object.entries(spec.invariants ?? {})) {
    const check = (key: string, event: StackInvariantEvent | undefined) => {
      if (event === undefined || 'when' in event) {
        return
      }
      const location = `invariants.${id}.${key}`
      if ('mutation' in event && spec.orchestrations[event.mutation]?.mode !== 'mutation') {
        findings.push({
          severity: 'error',
          code: 'UNKNOWN_INVARIANT_TARGET',
          message: `Invariant "${id}" requires a mutation binding named "${event.mutation}".`,
          location: `${location}.mutation`,
        })
      } else if ('card' in event && !cardIds.has(event.card)) {
        findings.push({
          severity: 'error',
          code: 'UNKNOWN_INVARIANT_TARGET',
          message: `Invariant "${id}" refers to an undeclared card "${event.card}".`,
          location: `${location}.card`,
        })
      }
    }
    switch (invariant.kind) {
      case 'always':
        check('trigger', invariant.trigger)
        check('holds', invariant.holds)
        break
      case 'alwaysNext':
        check('trigger', invariant.trigger)
        check('next', invariant.next)
        break
      case 'eventually':
        check('trigger', invariant.trigger)
        check('goal', invariant.goal)
        break
      case 'precedes':
        check('before', invariant.before)
        check('after', invariant.after)
        break
      default:
        assertNever(invariant)
    }
  }
}

function runLintStackSpec(
  spec: StackSpec,
  strictPublishPolicy: boolean,
  options: LintStackOptions,
): LintFinding[] {
  const findings: LintFinding[] = []
  const cardIds = lintCardIdsAndMeta(spec, findings)
  const targets = new Set<StackTarget>(resolveStackTargets(spec))
  lintApprovals(spec, findings)
  lintTransactions(spec, findings)
  lintResources(spec, findings)
  lintDataServiceBindings(spec, findings)
  lintBindingModes(spec, options, findings)
  lintFormServiceBindings(spec, findings)
  lintReconcileBindings(spec, findings)
  lintDeclaredScriptsSync(spec, targets, findings)
  const env: LintEnv = { spec, cardIds, targets, findings }
  lintInvariantTargets(env)
  lintIgnitionTargetRules(spec, env)
  for (const card of spec.cards) {
    lintCard(card, env)
  }
  lintDerivedDefinitions(spec, findings)
  lintNumericPredicatesOnBlankableFields(spec, findings)
  lintUnreachableCards(spec, strictPublishPolicy, findings)
  findings.push(...lintStackStaticTypes(spec, { checkUnknownFieldPaths: strictPublishPolicy }))
  if (strictPublishPolicy) {
    applyPublishGateUpgrades(findings)
    lintPublishGateMutationSafety(spec, findings)
  }
  for (const unwired of analyzeStackDataFlow(spec).unwiredReads) {
    findings.push({
      severity: 'warning',
      code: 'UNWIRED_STATE_READ',
      message: `${unwired.label} reads "${unwired.stateKey}", which is never populated by an orchestration, upload, or editable grid.`,
      location: unwired.location,
    })
  }
  return findings
}

/** Runs draft-mode safety and referential-integrity diagnostics while authoring a StackSpec. */
export function lintStackSpec(spec: StackSpec, options: LintStackOptions = {}): LintFinding[] {
  return runLintStackSpec(spec, false, options)
}

export function hasLintErrors(findings: readonly LintFinding[]): boolean {
  return findings.some((finding) => finding.severity === 'error')
}
