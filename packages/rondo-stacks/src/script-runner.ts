import { Host, Runtime } from 'psychoscript'

import {
  assertNever,
  validateE1AppLaunch,
  type E1AppLaunchRequest,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'

import { enforceSessionApprovalPep, findGoverningApprovalPolicy } from './approval-pep.ts'
import type { StackRuntimeEnv } from './bulk-recovery.ts'
import type { JdeOutcomeStatus } from './classify.ts'
import { assertRealmPermitsEffect, isOfflineMockEnterpriseOne } from './effect-realm.ts'
import { formatDisplayValue } from './eval.ts'
import {
  buildSessionExecutionEnvelope,
  type SessionExecutionEnvelope,
} from './execution-envelope.ts'
import {
  compileBindingWriteIntent,
  invokeMutation,
  invokeQuery,
  type InvokeBindingReplied,
} from './invoke-binding.ts'
import { createUniqueToken } from './mutation-checkpoint-journal.ts'
import { buildOrchestrationPayload } from './payload.ts'
import { createPreparedDispatchUnit, dispatchPreparedMutation } from './prepared-dispatch.ts'
import { effectScopeKey } from './scope-key.ts'
import { serializeSafe } from './secret-box.ts'
import { refreshApprovalPolicyContext } from './session-types.ts'
import type { MutationBinding, OrchestrationBinding, StackScript, StackSpec } from './spec.ts'

// Confined Level 4 scripting ("Modern HyperTalk") backed by `anomalyco/psychoscript`.
// Programs run on a pure-JS bytecode VM with zero ambient access (no DOM, fetch, timers, eval,
// or Function). Every external capability is explicitly injected and capability-checked, and
// every mutation call routes through `@tamesystems/durable-effects` via `dispatchPreparedMutation`.

// Psychoscript checks the clock only between VM steps and has no memory limit, so slow built-in work
// (a backtracking regular expression, repeated bulk array fills) can overrun this.
const SCRIPT_ACTIVE_TIMEOUT_MS = 10_000
const SCRIPT_MAX_OUTPUT_BYTES = 256_000
/** Longest single message or log line reported; redaction cost grows faster than line length. */
const SCRIPT_MAX_LINE_CHARS = 16_000
/** Most Stack state, as JSON characters, one run may leave in host memory. */
const SCRIPT_MAX_STATE_CHARS = 32_000_000

export interface CompiledScriptCheck {
  readonly ok: boolean
  readonly message?: string | undefined
  readonly globals: readonly string[]
}

const COMPILER_RUNTIME = Runtime.make({
  limits: { timeoutMs: SCRIPT_ACTIVE_TIMEOUT_MS, maxOutputBytes: SCRIPT_MAX_OUTPUT_BYTES },
})

/** Compiles a BA script without running it, returning syntax errors and referenced globals. */
export function compileStackScript(code: string): CompiledScriptCheck {
  const compiled = COMPILER_RUNTIME.compile(code)
  if (!compiled.ok) {
    return { ok: false, message: compiled.error.message, globals: [] }
  }
  return { ok: true, globals: compiled.value.globals }
}

export interface ScriptHostBridge {
  readonly spec: StackSpec
  readonly script: StackScript
  readonly enterpriseOne: EnterpriseOne
  /** Durable runtime environment required for every mutation call inside a script. */
  readonly env?: StackRuntimeEnv | undefined
  readonly scopeId?: string | undefined
  readonly branchPlant?: string | undefined
  readonly executionEnvelope?: SessionExecutionEnvelope | undefined
  readonly getState: (path?: string) => unknown
  readonly setState: (key: string, value: unknown) => void
  readonly navigate: (cardId: string) => void
  readonly openE1App?: ((request: E1AppLaunchRequest) => boolean) | undefined
  readonly item?: Readonly<Record<string, unknown>> | undefined
  /** Optional ticket/lease liveness barrier checked before every script mutation send. */
  readonly beforeSend?: (() => boolean) | undefined
}

export interface ScriptExecutionResult {
  readonly status: JdeOutcomeStatus
  readonly message: string
  readonly value: unknown
  readonly logs: readonly string[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function buildPayload(binding: OrchestrationBinding, rawInputs: unknown) {
  const record = isPlainObject(rawInputs) ? rawInputs : {}
  if (binding.inputFormat === 'repeating') {
    const header = isPlainObject(record.header) ? record.header : record
    const rawRows = Array.isArray(record.rows) ? record.rows : []
    const rows = rawRows.filter(isPlainObject)
    return buildOrchestrationPayload(binding, header, rows)
  }
  return buildOrchestrationPayload(binding, record)
}

function mergeOutcomeStatus(current: JdeOutcomeStatus, next: JdeOutcomeStatus): JdeOutcomeStatus {
  if (current === 'unknown' || next === 'unknown') {
    return 'unknown'
  }
  if (current === 'failure' || next === 'failure') {
    return 'failure'
  }
  return 'success'
}

function defaultScriptMessage(label: string, status: JdeOutcomeStatus): string {
  if (status === 'unknown') {
    return 'An EnterpriseOne call in this script was not confirmed. Check JD Edwards before running again.'
  }
  if (status === 'failure') {
    return 'An EnterpriseOne call in this script reported a failure.'
  }
  return `${label} completed.`
}

/**
 * Makes guest-controlled text safe to show, log or store. An over-long line is replaced whole, since
 * cutting it could split a secret so that redaction no longer recognizes it.
 */
function reportableGuestText(text: string): string {
  if (text.length > SCRIPT_MAX_LINE_CHARS) {
    return `[Text left out: longer than ${SCRIPT_MAX_LINE_CHARS} characters]`
  }
  return String(serializeSafe(text))
}

function outputLimitMessage(script: StackScript): string {
  const advice = script.mutates === true ? ' Check JD Edwards before running it again.' : ''
  return reportableGuestText(
    `${script.label} produced more output than a script is allowed, so its result was left out.${advice}`,
  )
}

/** Bounds the state one run holds, counting only the latest value of each key. */
function createStateBudget(): (key: string, value: unknown) => void {
  const sizes = new Map<string, number>()
  let total = 0
  return (key, value) => {
    const json = JSON.stringify(value, (_key, item: unknown) =>
      typeof item === 'bigint' ? String(item) : item,
    ) as string | undefined
    const size = key.length + (json?.length ?? 0)
    const next = total - (sizes.get(key) ?? 0) + size
    if (next > SCRIPT_MAX_STATE_CHARS) {
      throw Host.fail(
        'argument',
        'setState(key, value) was refused: this script stores more Stack state than a script is allowed.',
      )
    }
    sizes.set(key, size)
    total = next
  }
}

function projectScriptMutationOutcome(
  dispatched: Awaited<ReturnType<typeof dispatchPreparedMutation<InvokeBindingReplied>>>,
): {
  readonly status: JdeOutcomeStatus
  readonly message: string
  readonly data: unknown
  readonly raw: unknown
} {
  if (dispatched.outcome === 'blocked') {
    throw Host.fail('capability', dispatched.message)
  }
  if (dispatched.outcome === 'confirmed') {
    return {
      status: 'success',
      message: dispatched.message,
      data: dispatched.value.extracted,
      raw: dispatched.value.reply,
    }
  }
  const status: JdeOutcomeStatus = dispatched.outcome === 'rejected' ? 'failure' : 'unknown'
  return {
    status,
    message: dispatched.message,
    data: dispatched.value?.extracted ?? null,
    raw: dispatched.value?.reply ?? null,
  }
}

async function verifyScriptMutationApproval(options: {
  readonly bridge: ScriptHostBridge
  readonly runtimeEnv: StackRuntimeEnv
  readonly bindingKey: string
  readonly resolvedInputs: Readonly<Record<string, unknown>>
  readonly activeEnvelope: SessionExecutionEnvelope
}): Promise<void> {
  const { bridge, runtimeEnv, bindingKey, resolvedInputs, activeEnvelope } = options
  const rawState = bridge.getState()
  let pepCtx: import('./eval.ts').EvalContext = {
    state: isPlainObject(rawState) ? rawState : {},
    user: bridge.enterpriseOne.user,
    item: bridge.item,
    now: new Date(runtimeEnv.now()),
  }
  const governed = findGoverningApprovalPolicy(bridge.spec, bindingKey)
  if (governed?.policy.refreshBeforeDecision !== undefined) {
    const refreshed = await refreshApprovalPolicyContext({
      e1: bridge.enterpriseOne,
      spec: bridge.spec,
      bindingKey,
      actionInputs: undefined,
      currentResolvedInputs: resolvedInputs,
      hasCommitment: false,
      baseCtx: pepCtx,
      isCurrent: () => true,
      onRefreshedState: (targetStateKey, value) => {
        bridge.setState(targetStateKey, value)
      },
    })
    if (!refreshed.ok) {
      throw Host.fail('capability', refreshed.reason)
    }
    pepCtx = refreshed.ctx
  }
  const pep = enforceSessionApprovalPep({
    spec: bridge.spec,
    bindingKey,
    resolvedInputs,
    ctx: pepCtx,
    envelope: activeEnvelope,
    nowMs: runtimeEnv.now(),
  })
  if (!pep.allowed) {
    throw Host.fail('capability', pep.reason)
  }
}

async function invokeDurableScriptMutation(options: {
  readonly bridge: ScriptHostBridge
  readonly bindingKey: string
  readonly binding: MutationBinding
  readonly rawInputs: unknown
  readonly payload: ReturnType<typeof buildPayload>
  readonly scriptRunToken: string
  readonly callIndex: number
}): Promise<{
  readonly status: JdeOutcomeStatus
  readonly message: string
  readonly data: unknown
  readonly raw: unknown
}> {
  const { bridge, bindingKey, binding, rawInputs, payload, scriptRunToken, callIndex } = options
  if (bridge.env === undefined) {
    throw Host.fail(
      'capability',
      `Blocked mutation "${binding.name}" in "${bridge.script.label}": durable StackRuntimeEnv is required for script mutations.`,
    )
  }
  const scopeId = (bridge.scopeId ?? bridge.spec.meta.id).trim()
  if (scopeId === '') {
    throw Host.fail(
      'capability',
      `Blocked mutation "${binding.name}" in "${bridge.script.label}": active Stack scope is required for script mutations.`,
    )
  }
  const resolvedInputs = isPlainObject(rawInputs) ? rawInputs : {}
  try {
    assertRealmPermitsEffect({
      mode: bridge.env.effectMode,
      intentKind: binding.formService !== undefined ? 'formService' : 'orchestration',
      label: binding.label,
      hostPolicyMessage: bridge.env.durabilityPolicyMessage,
      offlineMock: isOfflineMockEnterpriseOne(bridge.enterpriseOne),
    })
  } catch (caught: unknown) {
    throw Host.fail(
      'capability',
      caught instanceof Error ? caught.message : `Blocked mutation "${binding.name}".`,
    )
  }
  const activeEnvelope =
    bridge.executionEnvelope ??
    buildSessionExecutionEnvelope({
      spec: bridge.spec,
      enterpriseOne: bridge.enterpriseOne,
      branchPlant: bridge.branchPlant,
      targetIdentity: bridge.env.targetIdentity,
    })
  await verifyScriptMutationApproval({
    bridge,
    runtimeEnv: bridge.env,
    bindingKey,
    resolvedInputs,
    activeEnvelope,
  })
  const intent = compileBindingWriteIntent(binding, resolvedInputs, { preparedPayload: payload })
  const unit = createPreparedDispatchUnit({
    scopeKey: effectScopeKey(
      'script-call',
      { stackId: scopeId, branchPlant: bridge.branchPlant },
      scriptRunToken,
      String(callIndex),
    ),
    specId: scopeId,
    branchPlant: bridge.branchPlant,
    bindingKey,
    orchestration: binding.name,
    label: `${bridge.script.label}: ${binding.label}`,
    inputsSummary: binding.name,
    resolvedInputs,
    mappedPayload: payload,
    intent,
    executionEnvelope: bridge.executionEnvelope,
    now: bridge.env.now(),
  })
  const runtimeEnv = bridge.env
  const dispatched = await dispatchPreparedMutation<InvokeBindingReplied>({
    unit,
    env: runtimeEnv,
    beforeSend: bridge.beforeSend,
    offlineMock: isOfflineMockEnterpriseOne(bridge.enterpriseOne),
    send: async (attempt) => {
      const invoked = await invokeMutation(bridge.enterpriseOne, binding, attempt, {
        effectMode: runtimeEnv.effectMode,
      })
      if (invoked.kind === 'thrown') {
        throw invoked.error
      }
      return invoked
    },
    classify: (invoked) => invoked.outcome,
  })
  return projectScriptMutationOutcome(dispatched)
}

function createOrchestrationInvoker(bridge: ScriptHostBridge) {
  let worstStatus: JdeOutcomeStatus = 'success'
  const scriptRunToken = createUniqueToken('scr')
  let callIndex = 0
  let pendingMutations = 0

  const invoke = Host.fn(
    async (args) => {
      const bindingKey = typeof args[0] === 'string' ? args[0] : ''
      const binding = bridge.spec.orchestrations[bindingKey]
      if (binding === undefined) {
        throw Host.missing(`Orchestration binding "${bindingKey}" is not declared in this Stack.`)
      }
      if (binding.mode === 'mutation' && bridge.script.mutates !== true) {
        throw Host.fail(
          'capability',
          `Read-only script "${bridge.script.label}" cannot invoke mutation "${binding.name}". Set mutates: true.`,
        )
      }
      if (binding.mode === 'mutation' && worstStatus === 'unknown') {
        throw Host.fail(
          'capability',
          `Blocked mutation "${binding.name}" because an earlier write in "${bridge.script.label}" was unconfirmed.`,
        )
      }
      const payload = buildPayload(binding, args[1])
      switch (binding.mode) {
        case 'mutation': {
          callIndex += 1
          pendingMutations += 1
          try {
            const result = await invokeDurableScriptMutation({
              bridge,
              bindingKey,
              binding,
              rawInputs: args[1],
              payload,
              scriptRunToken,
              callIndex,
            })
            worstStatus = mergeOutcomeStatus(worstStatus, result.status)
            return result
          } finally {
            pendingMutations -= 1
          }
        }
        case 'query': {
          const resolvedInputs = isPlainObject(args[1]) ? args[1] : {}
          const invoked = await invokeQuery(bridge.enterpriseOne, binding, resolvedInputs, {
            preparedPayload: payload,
          })
          if (invoked.kind === 'thrown') {
            worstStatus = mergeOutcomeStatus(worstStatus, invoked.thrown.status)
            return {
              status: invoked.thrown.status,
              message: invoked.thrown.message,
              data: null,
              raw: null,
            }
          }
          worstStatus = mergeOutcomeStatus(worstStatus, invoked.outcome.status)
          return {
            status: invoked.outcome.status,
            message: invoked.outcome.message,
            data: invoked.extracted,
            raw: invoked.reply,
          }
        }
        default:
          return assertNever(binding)
      }
    },
    {
      type: 'async',
      // Only read-only query bindings are safe to replay on suspend/resume; mutations never auto-replay.
      idempotent: (args) => {
        const key = typeof args[0] === 'string' ? args[0] : ''
        return bridge.spec.orchestrations[key]?.mode === 'query'
      },
    },
  )

  // A VM timeout can detach host calls while the durable dispatcher still owns the claim.
  return {
    invokeHostCall: invoke,
    getWorstStatus: (): JdeOutcomeStatus => (pendingMutations > 0 ? 'unknown' : worstStatus),
  }
}

function createScriptRuntime(bridge: ScriptHostBridge, invokeHostCall: ReturnType<typeof Host.fn>) {
  const chargeState = createStateBudget()
  return Runtime.make({
    limits: { timeoutMs: SCRIPT_ACTIVE_TIMEOUT_MS, maxOutputBytes: SCRIPT_MAX_OUTPUT_BYTES },
    globals: () => ({
      user: {
        userId: bridge.enterpriseOne.user.userId,
        userName: bridge.enterpriseOne.user.userName ?? '',
        environment: bridge.enterpriseOne.user.environment ?? '',
      },
      item: bridge.item ?? null,
      getState: Host.fn((args) => {
        const path = typeof args[0] === 'string' ? args[0] : undefined
        return bridge.getState(path)
      }),
      setState: Host.fn((args) => {
        if (typeof args[0] !== 'string' || args[0].trim() === '') {
          throw Host.fail('argument', 'setState(key, value) requires a non-empty key.')
        }
        chargeState(args[0], args[1])
        bridge.setState(args[0], args[1])
      }),
      navigate: Host.fn((args) => {
        if (typeof args[0] !== 'string') {
          throw Host.fail('argument', 'navigate(cardId) requires a card ID string.')
        }
        if (!bridge.spec.cards.some((card) => card.id === args[0])) {
          throw Host.missing(`Card "${args[0]}" does not exist in this Stack.`)
        }
        bridge.navigate(args[0])
      }),
      openE1App: Host.fn((args) => {
        const appId = typeof args[0] === 'string' ? args[0].trim() : ''
        const formId = typeof args[1] === 'string' ? args[1].trim() : ''
        const version = typeof args[2] === 'string' ? args[2].trim() : undefined
        const rawParams = isPlainObject(args[3]) ? args[3] : undefined
        const params: Record<string, string> = {}
        if (rawParams !== undefined) {
          for (const [k, v] of Object.entries(rawParams)) {
            params[k] = formatDisplayValue(v)
          }
        }
        const request: E1AppLaunchRequest = {
          appId,
          formId,
          ...(version ? { version } : {}),
          ...(Object.keys(params).length > 0 ? { params } : {}),
        }
        const problem = validateE1AppLaunch(request)
        if (problem !== undefined) {
          throw Host.fail('argument', problem)
        }
        const launcher = bridge.openE1App ?? bridge.enterpriseOne.openApp
        return launcher ? launcher(request) : false
      }),
      call: invokeHostCall,
    }),
  })
}

/** Runs a confined Psychoscript action against the Stack's declared host capabilities. */
export async function runStackScript(bridge: ScriptHostBridge): Promise<ScriptExecutionResult> {
  const { invokeHostCall, getWorstStatus } = createOrchestrationInvoker(bridge)
  const runtime = createScriptRuntime(bridge, invokeHostCall)
  const result = await runtime.execute(bridge.script.code)
  const logs = (result.logs ?? []).map(reportableGuestText)
  const status = getWorstStatus()
  if (!result.ok || result.truncated === true) {
    return {
      status: status === 'unknown' ? 'unknown' : 'failure',
      message: result.ok
        ? outputLimitMessage(bridge.script)
        : reportableGuestText(result.error.message),
      value: undefined,
      logs,
    }
  }
  const message =
    typeof result.value === 'string' && result.value.trim() !== ''
      ? result.value
      : defaultScriptMessage(bridge.script.label, status)
  return { status, message: reportableGuestText(message), value: result.value, logs }
}
