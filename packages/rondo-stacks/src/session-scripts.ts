import { JdeConfigurationError } from '@tamesystems/jde-wire'
import type { EnterpriseOne } from '@tamesystems/rondo-host'

import type { JdeOutcomeStatus } from './classify.ts'
import { readPath } from './eval.ts'
import { dispatchGuardedJdeWrite } from './guarded-write.ts'
import type { EffectScope } from './scope-key.ts'
import { checkScriptRuntimeSupport } from './script-capabilities.ts'
import type { SessionControllerHost, SessionWorkTicket } from './session-controller-host.ts'
import { outcomeHeadline } from './session-helpers.ts'
import type { OrchestrationBinding, StackAction, StackScript, StackSpec } from './spec.ts'

export interface SessionScriptsPort {
  readonly host: SessionControllerHost
  readonly getEffectScope: () => EffectScope | undefined
  readonly navigateForScript: (spec: StackSpec, cardId: string) => void
}

function ensureScriptSupported(
  port: SessionScriptsPort,
  script: StackScript,
  inputsSummary: string,
): boolean {
  const support = port.host.env.checkScriptSupport
    ? port.host.env.checkScriptSupport()
    : checkScriptRuntimeSupport()
  if (support.supported) {
    return true
  }
  const guidance =
    support.reason ?? 'This browser does not meet the requirements to run confined Stack scripts.'
  port.host.recordActivity({
    orchestration: `script:${script.label}`,
    label: script.label,
    mode: 'script',
    status: 'failure',
    durationMs: 0,
    message: guidance,
    inputsSummary,
  })
  port.host.setNotice({
    status: 'failure',
    headline: `${script.label} unavailable in this browser`,
    guidance,
  })
  port.host.notify()
  return false
}

async function invokeConfinedScript(
  port: SessionScriptsPort,
  script: StackScript,
  specRef: StackSpec,
  e1Ref: EnterpriseOne,
  ticket: SessionWorkTicket,
  scope: EffectScope | undefined,
  item?: Record<string, unknown>,
  signal?: { readonly aborted: boolean; readonly reason?: unknown },
): Promise<{ readonly status: JdeOutcomeStatus; readonly message: string }> {
  const { runStackScript } = await import('./script-runner.ts')
  if (signal?.aborted === true) {
    throw new JdeConfigurationError(
      signal.reason instanceof Error
        ? signal.reason.message
        : 'Active lock lease aborted before running script.',
    )
  }
  if (!ticket.isCurrent()) {
    throw new JdeConfigurationError('Session changed before running script.')
  }
  return runStackScript({
    spec: specRef,
    script,
    enterpriseOne: e1Ref,
    env: port.host.env,
    scopeId: scope?.stackId,
    branchPlant: scope?.branchPlant,
    executionEnvelope: ticket.envelope,
    item,
    beforeSend: () => ticket.isCurrent() && signal?.aborted !== true,
    getState: (path) =>
      path === undefined ? port.host.getState() : readPath(port.host.getState(), path),
    setState: (key, value) => {
      ticket.commit(() => {
        port.host.setStateRecord({ ...port.host.getState(), [key]: value })
      })
    },
    navigate: (cardId) => {
      ticket.commit(() => {
        const currentSpec = port.host.getSpec()
        if (currentSpec !== undefined) {
          port.navigateForScript(currentSpec, cardId)
        }
      })
    },
    openE1App: e1Ref.openApp,
  })
}

async function executeScript(
  port: SessionScriptsPort,
  script: StackScript,
  item?: Record<string, unknown>,
): Promise<boolean> {
  const inputsSummary = item ? '(selected row)' : '(card state)'
  const specRef = port.host.getSpec()
  const e1Ref = port.host.getEnterpriseOne()
  if (specRef === undefined || e1Ref === undefined) {
    return false
  }
  if (!ensureScriptSupported(port, script, inputsSummary)) {
    return false
  }
  if (script.mutates === true) {
    const res = await dispatchGuardedJdeWrite(port.host, {
      bindingKey: script.label,
      orchestration: `script:${script.label}`,
      label: script.label,
      mode: 'script',
      inputsSummary,
      failureHeadline: `${script.label} failed`,
      invoke: (_attempt, ticket, signal) =>
        invokeConfinedScript(
          port,
          script,
          ticket.spec,
          ticket.e1,
          ticket,
          ticket.effectScope,
          item,
          signal,
        ),
      classifyResult: (result) => result,
      formatSuccessNotice: (_result, message) => ({
        headline: `${script.label} succeeded`,
        guidance: message,
      }),
    })
    return res.ok
  }
  const startedAt = port.host.env.now()
  const dispatchedScope = port.getEffectScope()
  const ok = await port.host.runWork<boolean>(
    'work',
    async (ticket) => {
      ticket.commit(() => {
        port.host.setNotice(undefined)
        port.host.notify()
      })
      const result = await invokeConfinedScript(
        port,
        script,
        specRef,
        e1Ref,
        ticket,
        dispatchedScope,
        item,
      )
      if (!ticket.isCurrent()) {
        return false
      }
      if (result.status === 'unknown') {
        ticket.requireReconcile()
      }
      ticket.commit(() => {
        port.host.recordActivity({
          orchestration: `script:${script.label}`,
          label: script.label,
          mode: 'script',
          status: result.status,
          durationMs: Math.max(0, port.host.env.now() - startedAt),
          message: result.message,
          inputsSummary,
        })
        port.host.setNotice({
          status: result.status,
          headline: outcomeHeadline({ label: script.label } as OrchestrationBinding, result.status),
          guidance: result.message,
        })
        port.host.notify()
      })
      return result.status === 'success'
    },
    { onRejected: () => false },
  )
  return ok === true
}

function requestScriptConfirmation(
  port: SessionScriptsPort,
  script: StackScript,
  remaining: readonly StackAction[],
  item?: Record<string, unknown>,
): void {
  port.host.promptConfirm({
    title: script.confirmTitle ?? `Run ${script.label}?`,
    message:
      script.confirmMessage ??
      `Run script "${script.label}" in EnterpriseOne as ${port.host.getEnterpriseOne()?.user.userId ?? ''}?`,
    actionLabel: script.confirmActionLabel ?? script.label,
    run: () => executeScript(port, script, item),
    remaining,
    item,
  })
}

export async function runSessionScriptAction(
  port: SessionScriptsPort,
  spec: StackSpec,
  action: Extract<StackAction, { type: 'runScript' }>,
  remaining: readonly StackAction[],
  item?: Record<string, unknown>,
): Promise<boolean> {
  const script = spec.scripts?.[action.scriptId]
  if (script === undefined) {
    return false
  }
  const confirms =
    script.mutates === true && (action.confirm === true || script.confirmMessage !== undefined)
  if (confirms) {
    requestScriptConfirmation(port, script, remaining, item)
    return false
  }
  return executeScript(port, script, item)
}
