import {
  CheckpointWriteError,
  createInProcessDispatchOwnership,
  createJournalStore,
  type CasKv,
} from '@tamesystems/durable-effects'
import { OutcomeUnknownError, type EnterpriseOne } from '@tamesystems/rondo-host'

import type { StackRuntimeEnv } from './bulk-recovery.ts'
import { hasLintErrors, lintStackSpec } from './lint.ts'
import type { StackSpec } from './spec.ts'
import { StackSession } from './stack-session.ts'

// Automated read-only edge-case smoke checklist for Studio Run mode.
// Exercises a Stack against Normal, Empty rows, Error reply, and Unconfirmed timeout scenarios
// without ever triggering live JD Edwards mutations.

export type SmokeCheckStatus = 'pass' | 'warn' | 'fail'

export interface SmokeCheckItem {
  readonly id: string
  readonly label: string
  readonly status: SmokeCheckStatus
  readonly detail: string
}

export interface StackSmokeChecklistReport {
  readonly passed: number
  readonly warned: number
  readonly failed: number
  readonly durationMs: number
  readonly checks: readonly SmokeCheckItem[]
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 20))
}

function countInitialCardReadLookups(spec: StackSpec): number {
  const initialCard = spec.cards.find((c) => c.id === spec.initialCard) ?? spec.cards[0]
  const onEnterCount = (initialCard?.onEnter ?? []).filter(
    (step) =>
      step.type === 'callOrchestration' && spec.orchestrations[step.binding]?.mode === 'query',
  ).length
  const resourceCount = Object.values(spec.resources ?? {}).filter((res) => {
    const scopeOk =
      res.cardIds === undefined ||
      res.cardIds.length === 0 ||
      (initialCard !== undefined && res.cardIds.includes(initialCard.id))
    return (
      scopeOk && res.binding !== undefined && spec.orchestrations[res.binding]?.mode === 'query'
    )
  }).length
  return onEnterCount + resourceCount
}

const READ_ONLY_SMOKE_CAS_KV: CasKv = {
  get: async () => null,
  list: async () => [],
  cas: async (key) => {
    throw new CheckpointWriteError(
      'Smoke checklist runs in strict read-only mode and refuses durable writes.',
      { scopeKey: key },
    )
  },
}

function createSmokeChecklistRuntimeEnv(): StackRuntimeEnv {
  return {
    ownerId: 'smoke-checklist',
    now: () => Date.now(),
    locks: () => undefined,
    storage: () => undefined,
    journalStore: createJournalStore(
      READ_ONLY_SMOKE_CAS_KV,
      createInProcessDispatchOwnership(),
      'strict',
    ),
    mutationDurability: 'strict',
    effectMode: 'read-only',
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  }
}

async function runOnEnterScenario(
  spec: StackSpec,
  e1: EnterpriseOne,
): Promise<{ readonly session: StackSession; readonly error?: string | undefined }> {
  const session = new StackSession(() => {}, createSmokeChecklistRuntimeEnv())
  try {
    session.sync(spec, e1)
    session.startCurrentCard()
    await flushMicrotasks()
    return { session }
  } catch (caught: unknown) {
    return { session, error: caught instanceof Error ? caught.message : String(caught) }
  } finally {
    session.dispose()
  }
}

function checkPreflightAndLineage(spec: StackSpec): SmokeCheckItem {
  const findings = lintStackSpec(spec)
  const errors = findings.filter((f) => f.severity === 'error')
  const warnings = findings.filter((f) => f.severity === 'warning')
  if (errors.length > 0) {
    return {
      id: 'preflight',
      label: 'Safety preflight & data lineage',
      status: 'fail',
      detail: `${errors.length} blocking preflight error(s): ${errors[0]?.message ?? ''}`,
    }
  }
  if (warnings.length > 0) {
    return {
      id: 'preflight',
      label: 'Safety preflight & data lineage',
      status: 'warn',
      detail: `0 errors, ${warnings.length} advisory warning(s) (${warnings[0]?.message ?? ''})`,
    }
  }
  return {
    id: 'preflight',
    label: 'Safety preflight & data lineage',
    status: 'pass',
    detail: 'All bindings, guards, scripts, and state lineage checks passed.',
  }
}

function checkMutationGuardrails(spec: StackSpec): SmokeCheckItem {
  const mutations = Object.values(spec.orchestrations).filter((b) => b.mode === 'mutation')
  if (mutations.length === 0) {
    return {
      id: 'mutations',
      label: 'Write confirmation guardrails',
      status: 'pass',
      detail: 'Read-only inquiry Stack (0 JD Edwards writes).',
    }
  }
  const missingConfirm = mutations.filter((b) => !b.confirmMessage?.trim())
  if (missingConfirm.length > 0) {
    return {
      id: 'mutations',
      label: 'Write confirmation guardrails',
      status: 'warn',
      detail: `${missingConfirm.length} of ${mutations.length} write binding(s) lack a default confirmation message.`,
    }
  }
  return {
    id: 'mutations',
    label: 'Write confirmation guardrails',
    status: 'pass',
    detail: `All ${mutations.length} JD Edwards write binding(s) declare operator confirmation prompts.`,
  }
}

function evaluateScenarioCheck(options: {
  readonly id: string
  readonly label: string
  readonly expectedNotice: 'failure' | 'unknown'
  readonly fallbackDetail: string
  readonly res: { readonly session: StackSession; readonly error?: string | undefined }
}): SmokeCheckItem {
  const { id, label, expectedNotice, fallbackDetail, res } = options
  const notice = res.session.snapshot.notice
  const ok = res.error === undefined && notice?.status === expectedNotice
  return {
    id,
    label,
    status: ok ? 'pass' : 'warn',
    detail: notice?.headline ?? res.error ?? fallbackDetail,
  }
}

function buildEmptyBrowseReply(payload: unknown): Record<string, unknown> {
  const target =
    typeof payload === 'object' &&
    payload !== null &&
    typeof (payload as { targetName?: unknown }).targetName === 'string'
      ? (payload as { targetName: string }).targetName
      : 'EMPTY'
  return {
    jde__status: 'SUCCESS',
    [`fs_DATABROWSE_${target}`]: { data: { gridData: { rowset: [] } } },
    ServiceRequest1: { fs_DATABROWSE_EMPTY: { data: { gridData: { rowset: [] } } } },
    rows: [],
  }
}

async function checkEdgeScenarios(
  spec: StackSpec,
  base: EnterpriseOne,
): Promise<readonly SmokeCheckItem[]> {
  if (countInitialCardReadLookups(spec) === 0) {
    return [
      {
        id: 'edge-onload',
        label: 'Auto-load edge states (Empty / Error / Timeout)',
        status: 'pass',
        detail: 'Initial card has no auto-load lookups; loads cleanly on entry.',
      },
    ]
  }
  const emptyE1: EnterpriseOne = {
    user: base.user,
    client: {
      async invoke(_orch, payload) {
        return buildEmptyBrowseReply(payload)
      },
      async callAISService(_service, payload) {
        return buildEmptyBrowseReply(payload)
      },
    },
  }
  const errorE1: EnterpriseOne = {
    user: base.user,
    client: {
      async invoke(orch) {
        return { status: 'ERROR', message: `Simulated error from ${orch}` }
      },
      async callAISService(service) {
        return { status: 'ERROR', message: `Simulated error from ${service}` }
      },
    },
  }
  const timeoutE1: EnterpriseOne = {
    user: base.user,
    client: {
      async invoke(orch) {
        throw new OutcomeUnknownError(`Simulated timeout from ${orch}`)
      },
      async callAISService(service) {
        throw new OutcomeUnknownError(`Simulated timeout from ${service}`)
      },
    },
  }

  const [emptyRes, errorRes, timeoutRes] = await Promise.all([
    runOnEnterScenario(spec, emptyE1),
    runOnEnterScenario(spec, errorE1),
    runOnEnterScenario(spec, timeoutE1),
  ])

  return [
    {
      id: 'empty',
      label: 'Empty rows resilience',
      status: emptyRes.error ? 'fail' : 'pass',
      detail: emptyRes.error ?? 'Initial lookup handled 0 rows without error.',
    },
    evaluateScenarioCheck({
      id: 'error',
      label: 'AIS error reply handling',
      expectedNotice: 'failure',
      fallbackDetail: 'Error reply did not surface a failure banner.',
      res: errorRes,
    }),
    evaluateScenarioCheck({
      id: 'timeout',
      label: 'Unconfirmed timeout safety',
      expectedNotice: 'unknown',
      fallbackDetail: 'Timeout did not surface an unconfirmed notice.',
      res: timeoutRes,
    }),
  ]
}

/** Runs an automated read-only edge-case smoke checklist against a StackSpec. */
export async function runStackSmokeChecklist(
  spec: StackSpec,
  base: EnterpriseOne,
): Promise<StackSmokeChecklistReport> {
  const started = Date.now()
  const checks: SmokeCheckItem[] = [checkPreflightAndLineage(spec), checkMutationGuardrails(spec)]
  if (!hasLintErrors(lintStackSpec(spec))) {
    const edgeChecks = await checkEdgeScenarios(spec, base)
    checks.push(...edgeChecks)
  }
  const passed = checks.filter((c) => c.status === 'pass').length
  const warned = checks.filter((c) => c.status === 'warn').length
  const failed = checks.filter((c) => c.status === 'fail').length
  return {
    passed,
    warned,
    failed,
    durationMs: Date.now() - started,
    checks,
  }
}
