import { requireStackEffectMode, type StackEffectMode } from './bulk-recovery.ts'
import { compileLabelPrintIntent, executeIntent } from './durable-write-capability.ts'
import { evaluateExpr, evaluateText } from './eval.ts'
import { prepareZplLabel } from './label-print.ts'
import { printLabelScopeKey } from './mutation-checkpoint-journal.ts'
import { createPreparedDispatchUnit, dispatchPreparedMutation } from './prepared-dispatch.ts'
import type { SessionControllerHost, SessionWorkTicket } from './session-controller-host.ts'
import type { StackAction, StackSpec } from './spec.ts'

// Label print effect family: ZPL physical printing through the one durable gateway
// (`dispatchPreparedMutation` -> `executeIntent`) and declarative JDE report printing.

type PrintLabelAction = Extract<StackAction, { type: 'printLabel' }>

interface PrintDispatchValue {
  readonly acknowledged: boolean
  readonly detail?: string | undefined
}

const RESTRICTED_MODE_LABELS: Readonly<Record<Exclude<StackEffectMode, 'live'>, string>> = {
  preview: 'Preview',
  simulation: 'Simulation',
  design: 'Design',
  'read-only': 'Read-only',
  demo: 'Demo',
}

function restrictedModeLabel(mode: StackEffectMode): string {
  return mode === 'live' ? 'Live' : RESTRICTED_MODE_LABELS[mode]
}

function refuseRestrictedPrint(
  host: SessionControllerHost,
  label: string,
  mode: StackEffectMode,
): boolean {
  if (mode === 'live') {
    return false
  }
  host.setNotice({
    status: 'failure',
    headline: `Could not print "${label}"`,
    guidance: `Label printing is disabled in ${restrictedModeLabel(mode)} mode; no label was sent to the printer.`,
  })
  host.notify()
  return true
}

function setPrintedNotice(
  host: SessionControllerHost,
  zpl: string,
  input: {
    readonly label: string
    readonly acknowledged: boolean
    readonly message: string
  },
): void {
  host.setStateRecord({ ...host.getState(), __lastRenderedZpl: zpl })
  host.setNotice(
    input.acknowledged
      ? {
          status: 'success',
          headline: `Printed "${input.label}"`,
          guidance: input.message,
        }
      : {
          status: 'unknown',
          headline: 'Sent to printer (not confirmed)',
          guidance: input.message,
        },
  )
  host.notify()
}

function applyPrintDispatchOutcome(
  host: SessionControllerHost,
  ticket: SessionWorkTicket,
  options: {
    readonly label: string
    readonly zpl: string
    readonly dispatched: Awaited<ReturnType<typeof dispatchPreparedMutation<PrintDispatchValue>>>
  },
): boolean {
  const { label, zpl, dispatched } = options
  if (!ticket.isCurrent()) {
    return false
  }
  if (dispatched.outcome === 'confirmed') {
    ticket.commit(() => {
      setPrintedNotice(host, zpl, {
        label,
        acknowledged: dispatched.value?.acknowledged === true,
        message: dispatched.message,
      })
    })
    return dispatched.value?.acknowledged === true
  }
  if (dispatched.outcome === 'uncertain') {
    const handoffOnly = dispatched.value?.acknowledged === false
    ticket.requireReconcile()
    ticket.commit(() => {
      host.setPendingReconcile(dispatched.checkpoint)
      host.setNotice({
        status: 'unknown',
        headline: handoffOnly
          ? 'Sent to printer (not confirmed)'
          : `Print outcome unconfirmed for "${label}"`,
        guidance: dispatched.message,
      })
      host.notify()
    })
    return false
  }
  ticket.commit(() => {
    host.setNotice({
      status: 'failure',
      headline: `Could not print "${label}"`,
      guidance: dispatched.message,
    })
    host.notify()
  })
  return false
}

function resolvePrintRequest(
  action: PrintLabelAction,
  host: SessionControllerHost,
  item?: Record<string, unknown>,
) {
  const ctx = host.context(item)
  const requested = action.copies !== undefined ? evaluateExpr(action.copies, ctx) : 1
  const job = prepareZplLabel(action.zplTemplate ?? '', ctx, requested)
  if ('error' in job) {
    host.setNotice({
      status: 'failure',
      headline: `Could not print "${action.label}"`,
      guidance: job.error,
    })
    host.notify()
    return undefined
  }
  const endpoint = action.printerEndpoint
    ? evaluateText(action.printerEndpoint, ctx).trim()
    : undefined
  return { ...job, endpoint, copyWord: job.copies === 1 ? 'copy' : 'copies' }
}

async function runSessionPrintZpl(
  host: SessionControllerHost,
  action: PrintLabelAction,
  item?: Record<string, unknown>,
): Promise<boolean> {
  const mode = requireStackEffectMode(host.env)
  const request = resolvePrintRequest(action, host, item)
  if (request === undefined) {
    return false
  }
  const { copies, endpoint, zpl, copyWord } = request
  const printer = host.env.labelPrinter
  if (printer === undefined) {
    if (mode === 'live' || mode === 'read-only') {
      host.setNotice({
        status: 'failure',
        headline: `Could not print "${action.label}"`,
        guidance:
          mode === 'read-only'
            ? 'Label printing is disabled in Read-only mode; no label was sent to the printer.'
            : 'No label printer is configured for live printing. Connect a Bluetooth or TCP 9100 Zebra printer before printing.',
      })
      host.notify()
      return false
    }
    host.setStateRecord({ ...host.getState(), __lastRenderedZpl: zpl })
    host.setNotice({
      status: 'success',
      headline: `Previewed ZPL label "${action.label}"`,
      guidance: `Prepared ${copies} ${copyWord}. Connect a Bluetooth or TCP 9100 Zebra printer to print directly.`,
    })
    host.notify()
    return true
  }
  if (refuseRestrictedPrint(host, action.label, mode)) {
    return false
  }
  await host.awaitHydration()
  if (host.isDisposed()) {
    return false
  }
  if (
    !host.preflightMutationGate({
      label: action.label,
      orchestration: `print:${action.label}`,
      mode: 'mutation',
    })
  ) {
    return false
  }
  const startedAt = host.env.now()
  const ok = await host.runWork<boolean>(
    'work',
    async (ticket) => {
      const dispatchedScopeId = ticket.scopeId
      const envelope = ticket.envelope
      if (dispatchedScopeId === '') {
        ticket.commit(() => {
          host.setNotice({
            status: 'failure',
            headline: `Could not print "${action.label}"`,
            guidance: 'Active Stack scope is required before sending a physical label print.',
          })
          host.notify()
        })
        return false
      }
      const printIntent = compileLabelPrintIntent({
        label: action.label,
        zpl,
        copies,
        endpoint,
      })
      const unit = createPreparedDispatchUnit({
        scopeKey: printLabelScopeKey(
          { stackId: dispatchedScopeId, branchPlant: ticket.branchPlant },
          {
            environment: envelope.environment,
            userId: envelope.userId,
            targetIdentity: envelope.targetIdentity,
            printerEndpoint: endpoint,
          },
        ),
        specId: dispatchedScopeId,
        branchPlant: ticket.branchPlant,
        bindingKey: `print:${action.label}`,
        orchestration: `print:${action.label}`,
        label: action.label,
        inputsSummary: `${copies} ${copyWord}${endpoint ? ` (${endpoint})` : ''}`,
        resolvedInputs: { copies, ...(endpoint ? { endpoint } : {}) },
        mappedPayload: { label: action.label, zpl, copies, endpoint },
        intent: printIntent,
        executionEnvelope: envelope,
        now: startedAt,
      })
      const dispatched = await dispatchPreparedMutation<PrintDispatchValue>({
        unit,
        env: host.env,
        beforeSend: () => ticket.isCurrent(),
        send: async (attempt) => {
          const execution = await executeIntent(attempt, {
            printer,
            expectedKind: 'print',
            effectMode: host.env.effectMode,
          })
          return {
            acknowledged: execution.kind === 'print' && execution.receipt.acknowledged,
            detail: execution.kind === 'print' ? execution.receipt.detail : undefined,
          }
        },
        classify: (value) => {
          const acknowledged = value.acknowledged === true
          const destination = `Zebra printer${endpoint ? ` (${endpoint})` : ''}`
          const sent = `Sent ${copies} ${copyWord} to ${destination}.`
          const trimmedDetail = value.detail?.trim() || undefined
          const confirmedDetail = trimmedDetail ? `${sent} ${trimmedDetail}.` : sent
          const unconfirmedDetail = trimmedDetail
            ? `${sent} ${trimmedDetail}.`
            : `${sent} Printer acceptance is not confirmed.`
          return {
            status: acknowledged ? 'success' : 'unknown',
            message: acknowledged ? confirmedDetail : unconfirmedDetail,
          }
        },
      })
      return applyPrintDispatchOutcome(host, ticket, {
        label: action.label,
        zpl,
        dispatched,
      })
    },
    { onRejected: () => false },
  )
  return ok === true
}

export async function runSessionPrintLabel(
  host: SessionControllerHost,
  spec: StackSpec,
  action: PrintLabelAction,
  item?: Record<string, unknown>,
): Promise<boolean> {
  const mode = requireStackEffectMode(host.env)
  if (action.format === 'zpl') {
    return runSessionPrintZpl(host, action, item)
  }
  if (refuseRestrictedPrint(host, action.label, mode)) {
    return false
  }
  const bindingKey = action.binding?.trim() ?? ''
  const binding = spec.orchestrations[bindingKey]
  if (binding === undefined) {
    host.setNotice({
      status: 'failure',
      headline: `Cannot print "${action.label}"`,
      guidance: `Report orchestration "${bindingKey}" is not declared.`,
    })
    host.notify()
    return false
  }
  return host.executeCallAction(
    { type: 'callOrchestration', binding: bindingKey, inputs: action.inputs ?? {} },
    binding,
    item,
  )
}
