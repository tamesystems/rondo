import { Host, Runtime } from 'psychoscript'

import {
  OutcomeUnknownError,
  validateE1AppLaunch,
  type E1AppLaunchRequest,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'

import {
  classifyJdeMutationOutcome,
  classifyJdeOutcome,
  type JdeOutcomeStatus,
} from './classify.ts'
import { formatDisplayValue, readPath } from './eval.ts'
import { buildOrchestrationPayload } from './payload.ts'
import type { OrchestrationBinding, StackScript, StackSpec } from './spec.ts'

// Confined Level 4 scripting ("Modern HyperTalk") backed by `anomalyco/psychoscript`.
// Programs run on a pure-JS bytecode VM with zero ambient access (no DOM, fetch, timers, eval,
// or Function). Every external capability is explicitly injected and capability-checked.

const SCRIPT_ACTIVE_TIMEOUT_MS = 10_000
const SCRIPT_MAX_OUTPUT_BYTES = 256_000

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
  readonly getState: (path?: string) => unknown
  readonly setState: (key: string, value: unknown) => void
  readonly navigate: (cardId: string) => void
  readonly openE1App?: ((request: E1AppLaunchRequest) => boolean) | undefined
  readonly item?: Readonly<Record<string, unknown>> | undefined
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

function extractResult(binding: OrchestrationBinding, response: unknown): unknown {
  if (binding.resultPath === undefined || binding.resultPath.trim() === '') {
    return response
  }
  const extracted = readPath(response, binding.resultPath)
  return extracted === undefined ? response : extracted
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

function createOrchestrationInvoker(bridge: ScriptHostBridge) {
  let worstStatus: JdeOutcomeStatus = 'success'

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
      try {
        const reply = await bridge.enterpriseOne.client.invoke(binding.name, payload)
        const outcome =
          binding.mode === 'mutation'
            ? classifyJdeMutationOutcome(reply)
            : classifyJdeOutcome(reply)
        worstStatus = mergeOutcomeStatus(worstStatus, outcome.status)
        return {
          status: outcome.status,
          message: outcome.message,
          data: extractResult(binding, reply),
          raw: reply,
        }
      } catch (caught: unknown) {
        const status: JdeOutcomeStatus =
          caught instanceof OutcomeUnknownError ? 'unknown' : 'failure'
        worstStatus = mergeOutcomeStatus(worstStatus, status)
        const message = caught instanceof Error ? caught.message : String(caught)
        return { status, message, data: null, raw: null }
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

  return { invoke, getWorstStatus: () => worstStatus }
}

function createScriptRuntime(bridge: ScriptHostBridge, invoke: ReturnType<typeof Host.fn>) {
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
      call: invoke,
    }),
  })
}

/** Runs a confined Psychoscript action against the Stack's declared host capabilities. */
export async function runStackScript(bridge: ScriptHostBridge): Promise<ScriptExecutionResult> {
  const { invoke, getWorstStatus } = createOrchestrationInvoker(bridge)
  const runtime = createScriptRuntime(bridge, invoke)
  const result = await runtime.execute(bridge.script.code)
  if (!result.ok) {
    return {
      status: getWorstStatus() === 'unknown' ? 'unknown' : 'failure',
      message: result.error.message,
      value: undefined,
      logs: result.logs ?? [],
    }
  }
  const status = getWorstStatus()
  const message =
    typeof result.value === 'string' && result.value.trim() !== ''
      ? result.value
      : defaultScriptMessage(bridge.script.label, status)
  return {
    status,
    message,
    value: result.value,
    logs: result.logs ?? [],
  }
}
