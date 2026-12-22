import { assert, isOutcomeUnknownError } from '@tamesystems/rondo-host'
import * as GW from '@tamesystems/rondo-stacks/core'
import type { BannerProps } from '@tamesystems/rondo-ui'
import * as SW from './studio-write-client.ts'
import type { UdoLifecycleState as Life } from './udo-catalog.ts'
import * as M from './workflow-editor-model.ts'

export const WORKFLOW_ENV_BLOCKED =
  'Workflow changes are blocked in this environment. Switch to a development or sandbox environment.'

export function isWorkflowEnvAllowed(
  env: string,
  writeClient?: SW.StudioWriteClient,
  policy?: SW.StudioWritePolicy,
): boolean {
  const w = (s: string) => Boolean(s.trim() && SW.isWriteAllowedEnvironment(s, policy))
  const eq = (a: string, b: string) => a.trim().toUpperCase() === b.trim().toUpperCase()
  return (
    w(env) &&
    (!writeClient ||
      (writeClient.canWriteInEnvironment &&
        w(writeClient.environment) &&
        eq(writeClient.environment, env)))
  )
}

export function evaluateWorkflowActionGuard(input: {
  readonly action: M.WorkflowLifecycleAction
  readonly env: string
  readonly readOnly: boolean
  readonly hasUnsavedChanges: boolean
  readonly saved: M.WorkflowEditorView
  readonly lifecycle?: Life | undefined
  readonly writePolicy?: SW.StudioWritePolicy | undefined
  readonly writeClient?: SW.StudioWriteClient | undefined
}) {
  const { saved, env } = input
  const d = M.evaluateWorkflowLifecycleGuard({
    action: input.action,
    environment: env,
    readOnly: input.readOnly,
    hasUnsavedChanges: input.hasUnsavedChanges,
    processName: saved.processName,
    version: saved.version,
    status: saved.status || undefined,
    ...(input.lifecycle ? { lifecycle: input.lifecycle } : {}),
    ...(input.writePolicy ? { policy: input.writePolicy } : {}),
  })
  const noC = 'Connect a writable Studio session before changing workflows.'
  const why =
    (!isWorkflowEnvAllowed(env, input.writeClient, input.writePolicy)
      ? WORKFLOW_ENV_BLOCKED
      : undefined) ?? (!input.writeClient ? noC : undefined)
  return d.allowed && why ? { ...d, allowed: false, reason: why } : d
}

export interface WorkflowDurableRequestInput {
  readonly action: M.WorkflowLifecycleAction
  readonly processName: string
  readonly version: string
  readonly environment: string
  readonly omwObjectName?: string | undefined
  readonly sourceFingerprint?: string | undefined
  readonly endpoint?: string | undefined
  readonly username?: string | undefined
  readonly journalStore?: GW.JournalStore | undefined
}

export function buildWorkflowDurableRequest(i: WorkflowDurableRequestInput) {
  const omw = i.omwObjectName?.trim() || undefined
  const intent = GW.compileStudioWorkflowActionIntent({
    action: i.action,
    processName: i.processName,
    version: i.version,
    environment: i.environment,
    omwObjectName: omw,
    ...(i.sourceFingerprint ? { sourceFingerprint: i.sourceFingerprint } : {}),
  })
  const scopeKey = GW.studioScopeKey({
    kind: intent.kind,
    endpoint: i.endpoint ?? '',
    environment: i.environment,
    username: i.username ?? '',
    targetId: omw ?? intent.processName,
    detail: `${intent.version}:${i.action}`,
  })
  const journalStore = GW.resolveStudioDurableJournalStore(i.journalStore)
  return { intent, scopeKey, journalStore, releaseOnTerminal: true } as const
}

export async function dispatchWorkflowDurableAction(
  i: WorkflowDurableRequestInput & {
    readonly client: SW.StudioWriteClient
    readonly admit: () => boolean
    readonly label: string
    readonly okHeadline: string
  },
) {
  const req = buildWorkflowDurableRequest(i)
  try {
    const res = await GW.runStudioDurableIntent({
      ...req,
      admit: i.admit,
      transports: { studioWorkflow: i.client },
    })
    assert(res.kind === 'studioWorkflowAction', 'Expected a workflow action receipt.')
    const r = res.receipt
    const guidance = r.message || `${r.processName} v${r.version}`
    const notice: BannerProps = { tone: 'success', headline: i.okHeadline, guidance }
    return { ok: true as const, receipt: r, notice }
  } catch (error) {
    const unk = isOutcomeUnknownError(error)
    const fb = 'Check your workflow settings and connection to JD Edwards.'
    const fg = error instanceof Error && error.message.trim() ? error.message : fb
    const notice: BannerProps = {
      tone: unk ? 'warning' : 'danger',
      headline: `${i.label} ${unk ? 'unconfirmed' : 'failed'}`,
      guidance: unk ? 'Check JD Edwards before retrying.' : fg,
    }
    return { ok: false as const, unknownScope: unk ? req.scopeKey : undefined, notice }
  }
}

export async function clearWorkflowUnresolvedClaim(
  scopeKey: string | undefined,
  journalStore?: GW.JournalStore,
): Promise<boolean> {
  const store = GW.resolveStudioDurableJournalStore(journalStore)
  if (!scopeKey || !store) {
    return false
  }
  return GW.reconcileStudioDurableClaim({
    store,
    scopeKey,
    verdict: 'absent',
    message: 'Operator checked JD Edwards and cleared the unconfirmed workflow claim.',
  })
}
