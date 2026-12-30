import {
  executeWidget,
  extractNextPageHref,
  fetchDataServiceNextPage,
  fetchUdcOptions,
  fetchWatchlistCount,
  getMediaObjectText,
  listMediaObjects,
  type EnterpriseOne,
} from '@tamesystems/rondo-host'

import { ATTACHMENT_LOAD_FAILURE_HEADLINE, uiStateKey } from './block-viewmodels.ts'
import { isWriteBlockedEffectMode, requireStackEffectMode } from './bulk-recovery.ts'
import {
  classifyBindingOutcome,
  classifyThrown,
  extractThrownNoticeMeta,
  type JdeOutcomeStatus,
} from './classify.ts'
import { isTruncatedJdeReply } from './compare.ts'
import { isOfflineMockEnterpriseOne } from './effect-realm.ts'
import { evaluateText } from './eval.ts'
import {
  buildReadSnapshotStorageKey,
  formatSnapshotAsOf,
  isReadSnapshotStale,
  readOfflineSnapshotAsync,
  writeOfflineSnapshotAsync,
  type ActiveReadSnapshot,
} from './read-snapshot-store.ts'
import {
  collectAutoLoadAttachments,
  evaluateReactiveResources,
  type AutoLoadAttachmentPlan,
  type ReactiveResourcePlan,
} from './resources.ts'
import { buildStackScopeKey, resolveStackScope } from './scope-key.ts'
import type { SessionControllerHost } from './session-controller-host.ts'
import {
  clearStaleSelectionsForStateKey,
  collectCardLiveMetrics,
  collectCardUdcs,
  extractNumericWidgetValue,
  extractResult,
  isNotFoundAttachmentError,
  outcomeHeadline,
  summarizeInputs,
  withClearedAttachmentPreview,
} from './session-helpers.ts'
import {
  countRenderedRows,
  ReactiveQueryFailureError,
  type SessionEpochTicket,
} from './session-types.ts'
import { invokeQuery } from './invoke-binding.ts'
import type { OrchestrationBinding, QueryBinding, StackSpec } from './spec.ts'

export interface SessionReactiveResourcesPort {
  readonly host: SessionControllerHost
  readonly resourceSignatures: Map<string, string>
  readonly resourceGen: Map<string, number>
  readonly activeSnapshots: Map<string, ActiveReadSnapshot>
  readonly nextPageLinks: Map<string, { readonly bindingKey: string; readonly href: string }>
  readonly scopedQueryStateKeys: Set<string>
  readonly getBranchPlant: () => string | undefined
  readonly getCurrentCardId: () => string
  readonly getDrawerCardId: () => string | undefined
  readonly isCardHydrationCurrent: (
    myRun: number,
    epochTicket: SessionEpochTicket,
    cardId: string,
  ) => boolean
  readonly captureHydrationRunToken: () => {
    readonly myRun: number
    readonly epochTicket: SessionEpochTicket
  }
  readonly captureEpochTicket: () => SessionEpochTicket
  readonly getEntitlementDeniedReason: () => string | undefined
  readonly setIncompleteRowsNotice: (shownRows: number | undefined) => void
  readonly setOfflineSnapshotNeedsFreshness: (needsFreshness: boolean) => void
}

function activeCardIds(port: SessionReactiveResourcesPort): Set<string> {
  const ids = new Set<string>()
  const currentCardId = port.getCurrentCardId()
  if (currentCardId !== '') {
    ids.add(currentCardId)
  }
  const drawerCardId = port.getDrawerCardId()
  if (drawerCardId !== undefined) {
    ids.add(drawerCardId)
  }
  return ids
}

export function invalidateSessionResources(
  port: SessionReactiveResourcesPort,
  resourceIds?: readonly string[],
): void {
  if (resourceIds === undefined) {
    port.resourceSignatures.clear()
    port.host.resourceCache.invalidate('res:')
    port.host.resourceCache.invalidate('mo:')
    port.host.resourceCache.invalidate('udc:')
  } else {
    for (const id of resourceIds) {
      port.resourceSignatures.delete(id)
      port.host.resourceCache.invalidate(`res:${id}:`)
    }
  }
  evaluateSessionReactiveResources(port)
}

async function loadCachedMediaObjectBundle(
  port: SessionReactiveResourcesPort,
  e1: EnterpriseOne,
  structure: string,
  keyValues: readonly string[],
): Promise<{
  readonly text: string
  readonly attachments: readonly {
    readonly sequence: number
    readonly name: string
    readonly type: string
    readonly url?: string | undefined
  }[]
}> {
  const moCacheKey = `mo:${structure}:${keyValues.join('|')}`
  return port.host.resourceCache.load(moCacheKey, async () => {
    const [text, items] = await Promise.all([
      getMediaObjectText(e1.client, structure, keyValues).catch((caught: unknown) => {
        if (isNotFoundAttachmentError(caught)) {
          return ''
        }
        throw caught
      }),
      listMediaObjects(e1.client, structure, keyValues).catch((caught: unknown) => {
        if (isNotFoundAttachmentError(caught)) {
          return []
        }
        throw caught
      }),
    ])
    return {
      text,
      attachments: items.map((item) => ({
        sequence: item.sequence,
        name: item.name,
        type: item.type,
        url: item.link,
      })),
    }
  })
}

function applyReactiveResourceFailure(
  port: SessionReactiveResourcesPort,
  binding: OrchestrationBinding,
  caught: unknown,
  startedAt: number,
  inputs: Readonly<Record<string, unknown>>,
): void {
  const classified =
    caught instanceof ReactiveQueryFailureError
      ? {
          status: caught.status,
          message: caught.message,
          technicalDetail: caught.technicalDetail,
          actionHint: caught.actionHint,
        }
      : { ...classifyThrown(caught), ...extractThrownNoticeMeta(caught) }
  const { status, message, technicalDetail, actionHint } = classified
  port.host.setNotice({
    status,
    headline: outcomeHeadline(binding, status),
    guidance: message,
    ...(technicalDetail !== undefined ? { technicalDetail } : {}),
    ...(actionHint !== undefined ? { actionHint } : {}),
  })
  port.host.recordActivity({
    orchestration: binding.name,
    label: binding.label,
    mode: binding.mode,
    status,
    durationMs: Math.max(0, port.host.env.now() - startedAt),
    message,
    inputsSummary: summarizeInputs(inputs),
  })
  port.host.notify()
}

async function runReactiveMediaObject(
  port: SessionReactiveResourcesPort,
  e1: EnterpriseOne,
  plan: Extract<ReactiveResourcePlan, { kind: 'mediaObject' }>,
  gen: number,
  epochTicket: SessionEpochTicket,
): Promise<void> {
  try {
    const moValue = await loadCachedMediaObjectBundle(port, e1, plan.structure, plan.keyValues)
    if (!epochTicket.isCurrent() || port.resourceGen.get(plan.id) !== gen) {
      return
    }
    port.scopedQueryStateKeys.add(plan.targetStateKey)
    port.host.setStateRecord(
      withClearedAttachmentPreview(port.host.getState(), plan.targetStateKey, moValue),
    )
    port.host.notify()
  } catch (caught: unknown) {
    if (!epochTicket.isCurrent() || port.resourceGen.get(plan.id) !== gen) {
      return
    }
    port.host.setNotice({
      status: 'failure',
      headline: ATTACHMENT_LOAD_FAILURE_HEADLINE,
      guidance: caught instanceof Error ? caught.message : String(caught),
    })
    port.host.notify()
  }
}

export function clearSessionOfflineSnapshotGuard(port: SessionReactiveResourcesPort): void {
  port.setOfflineSnapshotNeedsFreshness(false)
  for (const [stateKey, snap] of port.activeSnapshots.entries()) {
    if (snap.fromOfflineCache) {
      port.activeSnapshots.set(stateKey, { ...snap, fromOfflineCache: false, stale: false })
    }
  }
}

function buildReadSnapshotKey(
  port: SessionReactiveResourcesPort,
  spec: StackSpec,
  e1: EnterpriseOne,
  bindingKey: string,
  resolvedInputs: Readonly<Record<string, unknown>>,
): { readonly storageKey: string; readonly scopeKey: string } {
  const draft = spec.meta.draft
  const docScope =
    draft?.scopeKey !== undefined ? evaluateText(draft.scopeKey, port.host.context()).trim() : ''
  const scope = resolveStackScope({
    environment: e1.user.environment,
    userId: e1.user.userId,
    branchPlant: port.getBranchPlant(),
    stackId: spec.meta.id,
    docScope: docScope || undefined,
  })
  return {
    storageKey: buildReadSnapshotStorageKey(
      scope,
      bindingKey,
      resolvedInputs,
      String(spec.version),
    ),
    scopeKey: buildStackScopeKey(scope),
  }
}

export function recordSessionLiveSnapshotRead(
  port: SessionReactiveResourcesPort,
  options: {
    readonly spec: StackSpec
    readonly e1: EnterpriseOne
    readonly bindingKey: string
    readonly binding: OrchestrationBinding
    readonly targetStateKey: string
    readonly resolvedInputs: Readonly<Record<string, unknown>>
    readonly reply: unknown
    readonly extracted: unknown
    readonly cacheSpec: NonNullable<OrchestrationBinding['cacheOffline']>
  },
): void {
  const now = port.host.env.now()
  const { storageKey, scopeKey } = buildReadSnapshotKey(
    port,
    options.spec,
    options.e1,
    options.bindingKey,
    options.resolvedInputs,
  )
  if (!isTruncatedJdeReply(options.reply)) {
    void writeOfflineSnapshotAsync(
      storageKey,
      {
        schemaVersion: 1,
        scopeKey,
        specVersion: String(options.spec.version),
        binding: options.bindingKey,
        cachedAt: now,
        ttlSeconds: options.cacheSpec.ttlSeconds,
        data: options.extracted,
      },
      port.host.env,
      options.cacheSpec.maxBytes,
    )
  }
  port.activeSnapshots.set(options.targetStateKey, {
    stateKey: options.targetStateKey,
    binding: options.bindingKey,
    label: options.binding.label,
    cachedAt: now,
    ttlSeconds: options.cacheSpec.ttlSeconds,
    stale: false,
    fromOfflineCache: false,
  })
  const anyOffline = [...port.activeSnapshots.values()].some((entry) => entry.fromOfflineCache)
  if (!anyOffline) {
    port.setOfflineSnapshotNeedsFreshness(false)
  }
}

export async function trySessionFallbackOfflineSnapshot(
  port: SessionReactiveResourcesPort,
  options: {
    readonly spec: StackSpec
    readonly e1: EnterpriseOne
    readonly bindingKey: string
    readonly binding: OrchestrationBinding
    readonly targetStateKey: string
    readonly resolvedInputs: Readonly<Record<string, unknown>>
    readonly cacheSpec: NonNullable<OrchestrationBinding['cacheOffline']>
  },
): Promise<boolean> {
  const { storageKey } = buildReadSnapshotKey(
    port,
    options.spec,
    options.e1,
    options.bindingKey,
    options.resolvedInputs,
  )
  const cached = await readOfflineSnapshotAsync(storageKey, port.host.env)
  if (
    cached === undefined ||
    (cached.specVersion !== undefined && cached.specVersion !== String(options.spec.version))
  ) {
    return false
  }
  const now = port.host.env.now()
  const stale = isReadSnapshotStale(cached, now)
  const baseState = clearStaleSelectionsForStateKey(
    port.host.getState(),
    options.targetStateKey,
    options.spec,
  )
  port.scopedQueryStateKeys.add(options.targetStateKey)
  port.host.setStateRecord({ ...baseState, [options.targetStateKey]: cached.data })
  port.activeSnapshots.set(options.targetStateKey, {
    stateKey: options.targetStateKey,
    binding: options.bindingKey,
    label: options.binding.label,
    cachedAt: cached.cachedAt,
    ttlSeconds: cached.ttlSeconds,
    stale,
    fromOfflineCache: true,
  })
  port.setOfflineSnapshotNeedsFreshness(true)
  const asOf = formatSnapshotAsOf(cached.cachedAt, now, cached.ttlSeconds)
  port.host.setNotice({
    status: 'unknown',
    headline: `Offline snapshot loaded for ${options.binding.label}`,
    guidance: `Showing cached data ${asOf}. Verify live freshness before posting any updates.`,
  })
  port.host.notify()
  return true
}

async function fetchClassifiedReactiveQuery(
  port: SessionReactiveResourcesPort,
  e1: EnterpriseOne,
  binding: QueryBinding,
  inputs: Readonly<Record<string, unknown>>,
  resCacheKey: string,
): Promise<{ readonly reply: unknown; readonly extracted: unknown }> {
  const entitlementDenied = port.getEntitlementDeniedReason()
  if (entitlementDenied !== undefined) {
    throw new ReactiveQueryFailureError('failure', entitlementDenied)
  }
  return port.host.resourceCache.load(resCacheKey, async () => {
    const invoked = await invokeQuery(e1, binding, inputs)
    if (invoked.kind === 'thrown') {
      throw new ReactiveQueryFailureError(
        invoked.thrown.status,
        invoked.thrown.message,
        extractThrownNoticeMeta(invoked.error),
      )
    }
    if (invoked.outcome.status !== 'success') {
      throw new ReactiveQueryFailureError(invoked.outcome.status, invoked.outcome.message)
    }
    return { reply: invoked.reply, extracted: invoked.extracted }
  })
}

function isResourceRunCurrent(
  port: SessionReactiveResourcesPort,
  planId: string,
  gen: number,
  epochTicket: SessionEpochTicket,
): boolean {
  return epochTicket.isCurrent() && port.resourceGen.get(planId) === gen
}

function applyReactiveResourceSuccess(
  port: SessionReactiveResourcesPort,
  options: {
    readonly spec: StackSpec
    readonly e1: EnterpriseOne
    readonly plan: Extract<ReactiveResourcePlan, { kind: 'orchestration' }>
    readonly binding: OrchestrationBinding
    readonly reply: unknown
    readonly extracted: unknown
    readonly cacheSpec: OrchestrationBinding['cacheOffline']
    readonly startedAt: number
  },
): void {
  const { spec, e1, plan, binding, reply, extracted, cacheSpec, startedAt } = options
  const baseState = clearStaleSelectionsForStateKey(port.host.getState(), plan.targetStateKey, spec)
  port.scopedQueryStateKeys.add(plan.targetStateKey)
  port.host.setStateRecord({ ...baseState, [plan.targetStateKey]: extracted })
  const nextHref = extractNextPageHref(reply)
  if (nextHref !== undefined) {
    port.nextPageLinks.set(plan.targetStateKey, { bindingKey: plan.binding, href: nextHref })
  } else {
    port.nextPageLinks.delete(plan.targetStateKey)
    if (isTruncatedJdeReply(reply)) {
      port.setIncompleteRowsNotice(countRenderedRows(extracted))
    }
  }
  if (cacheSpec !== undefined) {
    recordSessionLiveSnapshotRead(port, {
      spec,
      e1,
      bindingKey: plan.binding,
      binding,
      targetStateKey: plan.targetStateKey,
      resolvedInputs: plan.resolvedInputs,
      reply,
      extracted,
      cacheSpec,
    })
  }
  port.host.recordActivity({
    orchestration: binding.name,
    label: binding.label,
    mode: binding.mode,
    status: 'success',
    durationMs: Math.max(0, port.host.env.now() - startedAt),
    message: 'Loaded reactive resource.',
    inputsSummary: summarizeInputs(plan.resolvedInputs),
  })
  port.host.notify()
}

async function handleReactiveResourceError(
  port: SessionReactiveResourcesPort,
  options: {
    readonly spec: StackSpec
    readonly e1: EnterpriseOne
    readonly plan: Extract<ReactiveResourcePlan, { kind: 'orchestration' }>
    readonly binding: OrchestrationBinding
    readonly cacheSpec: OrchestrationBinding['cacheOffline']
    readonly caught: unknown
    readonly startedAt: number
  },
): Promise<void> {
  const { spec, e1, plan, binding, cacheSpec, caught, startedAt } = options
  if (cacheSpec !== undefined) {
    const restored = await trySessionFallbackOfflineSnapshot(port, {
      spec,
      e1,
      bindingKey: plan.binding,
      binding,
      targetStateKey: plan.targetStateKey,
      resolvedInputs: plan.resolvedInputs,
      cacheSpec,
    })
    if (restored) {
      return
    }
  }
  applyReactiveResourceFailure(port, binding, caught, startedAt, plan.resolvedInputs)
}

async function runReactiveResource(
  port: SessionReactiveResourcesPort,
  spec: StackSpec,
  e1: EnterpriseOne,
  plan: ReactiveResourcePlan,
  gen: number,
  epochTicket: SessionEpochTicket,
): Promise<void> {
  if (plan.kind === 'mediaObject') {
    await runReactiveMediaObject(port, e1, plan, gen, epochTicket)
    return
  }
  const binding = spec.orchestrations[plan.binding]
  if (binding === undefined || binding.mode !== 'query') {
    return
  }
  const cacheSpec = spec.resources?.[plan.id]?.cacheOffline ?? binding.cacheOffline
  const resCacheKey = `res:${plan.id}:${plan.signature}`
  const cachedEntry = port.host.resourceCache.get<{
    readonly reply: unknown
    readonly extracted: unknown
  }>(resCacheKey)
  if (cachedEntry !== undefined) {
    const baseState = clearStaleSelectionsForStateKey(
      port.host.getState(),
      plan.targetStateKey,
      spec,
    )
    port.scopedQueryStateKeys.add(plan.targetStateKey)
    port.host.setStateRecord({ ...baseState, [plan.targetStateKey]: cachedEntry.extracted })
    port.host.notify()
    return
  }
  const startedAt = port.host.env.now()
  try {
    const { reply, extracted } = await fetchClassifiedReactiveQuery(
      port,
      e1,
      binding,
      plan.resolvedInputs,
      resCacheKey,
    )
    if (!isResourceRunCurrent(port, plan.id, gen, epochTicket)) {
      return
    }
    applyReactiveResourceSuccess(port, {
      spec,
      e1,
      plan,
      binding,
      reply,
      extracted,
      cacheSpec,
      startedAt,
    })
  } catch (caught: unknown) {
    if (!isResourceRunCurrent(port, plan.id, gen, epochTicket)) {
      return
    }
    await handleReactiveResourceError(port, {
      spec,
      e1,
      plan,
      binding,
      cacheSpec,
      caught,
      startedAt,
    })
  }
}

function failAutoLoadAttachment(
  port: SessionReactiveResourcesPort,
  stateKey: string,
  status: JdeOutcomeStatus,
  guidance: string,
): void {
  port.host.setStateRecord(withClearedAttachmentPreview(port.host.getState(), stateKey, undefined))
  port.host.setNotice({
    status,
    headline: ATTACHMENT_LOAD_FAILURE_HEADLINE,
    guidance,
  })
  port.host.notify()
}

async function runAutoLoadNativeAttachment(
  port: SessionReactiveResourcesPort,
  e1: EnterpriseOne,
  plan: Extract<AutoLoadAttachmentPlan, { kind: 'native' }>,
  sigKey: string,
  gen: number,
  epochTicket: SessionEpochTicket,
): Promise<void> {
  const moValue = await loadCachedMediaObjectBundle(port, e1, plan.structure, plan.keyValues)
  if (!epochTicket.isCurrent() || port.resourceGen.get(sigKey) !== gen) {
    return
  }
  port.scopedQueryStateKeys.add(plan.stateKey)
  port.host.setStateRecord(
    withClearedAttachmentPreview(port.host.getState(), plan.stateKey, moValue),
  )
  port.host.notify()
}

async function runAutoLoadOrchestrationAttachment(
  port: SessionReactiveResourcesPort,
  spec: StackSpec,
  e1: EnterpriseOne,
  plan: Extract<AutoLoadAttachmentPlan, { kind: 'orchestration' }>,
  sigKey: string,
  gen: number,
  epochTicket: SessionEpochTicket,
): Promise<void> {
  const binding = spec.orchestrations[plan.binding]
  if (binding === undefined || binding.mode !== 'query') {
    return
  }
  const invoked = await invokeQuery(e1, binding, plan.resolvedInputs)
  if (!epochTicket.isCurrent() || port.resourceGen.get(sigKey) !== gen) {
    return
  }
  if (invoked.kind === 'thrown') {
    failAutoLoadAttachment(port, plan.stateKey, invoked.thrown.status, invoked.thrown.message)
    return
  }
  if (invoked.outcome.status !== 'success') {
    failAutoLoadAttachment(port, plan.stateKey, invoked.outcome.status, invoked.outcome.message)
    return
  }
  port.scopedQueryStateKeys.add(plan.stateKey)
  port.host.setStateRecord(
    withClearedAttachmentPreview(port.host.getState(), plan.stateKey, invoked.extracted),
  )
  port.host.notify()
}

async function runAutoLoadAttachment(
  port: SessionReactiveResourcesPort,
  spec: StackSpec,
  e1: EnterpriseOne,
  plan: AutoLoadAttachmentPlan,
  sigKey: string,
  gen: number,
  epochTicket: SessionEpochTicket,
): Promise<void> {
  try {
    if (plan.kind === 'native') {
      await runAutoLoadNativeAttachment(port, e1, plan, sigKey, gen, epochTicket)
    } else {
      await runAutoLoadOrchestrationAttachment(port, spec, e1, plan, sigKey, gen, epochTicket)
    }
  } catch (caught: unknown) {
    if (!epochTicket.isCurrent() || port.resourceGen.get(sigKey) !== gen) {
      return
    }
    failAutoLoadAttachment(
      port,
      plan.stateKey,
      'failure',
      caught instanceof Error ? caught.message : String(caught),
    )
  }
}

export function evaluateSessionReactiveResources(port: SessionReactiveResourcesPort): void {
  const spec = port.host.getSpec()
  const e1 = port.host.getEnterpriseOne()
  if (port.host.isDisposed() || spec === undefined || e1 === undefined) {
    return
  }
  const activeCards = activeCardIds(port)
  const ctx = port.host.context()
  const epochTicket = port.captureEpochTicket()
  for (const plan of evaluateReactiveResources(spec, ctx, activeCards)) {
    if (port.resourceSignatures.get(plan.id) === plan.signature) {
      continue
    }
    port.resourceSignatures.set(plan.id, plan.signature)
    const gen = (port.resourceGen.get(plan.id) ?? 0) + 1
    port.resourceGen.set(plan.id, gen)
    if (plan.enabled) {
      void runReactiveResource(port, spec, e1, plan, gen, epochTicket)
    }
  }
  for (const plan of collectAutoLoadAttachments(spec, ctx, activeCards)) {
    const sigKey = `auto:${plan.blockId}`
    if (port.resourceSignatures.get(sigKey) === plan.signature) {
      continue
    }
    port.resourceSignatures.set(sigKey, plan.signature)
    const gen = (port.resourceGen.get(sigKey) ?? 0) + 1
    port.resourceGen.set(sigKey, gen)
    void runAutoLoadAttachment(port, spec, e1, plan, sigKey, gen, epochTicket)
  }
}

export async function loadSessionMoreRows(
  port: SessionReactiveResourcesPort,
  rowsPath: string,
): Promise<boolean> {
  const e1 = port.host.getEnterpriseOne()
  const spec = port.host.getSpec()
  const cursor = port.nextPageLinks.get(rowsPath)
  if (port.host.isDisposed() || e1 === undefined || spec === undefined || cursor === undefined) {
    return false
  }
  const binding = spec.orchestrations[cursor.bindingKey]
  if (binding === undefined) {
    return false
  }
  const loaded = await port.host.runWork<boolean>(
    'work',
    async (ticket) => {
      try {
        const reply = await fetchDataServiceNextPage(e1.client, cursor.href)
        const outcome = classifyBindingOutcome('query', reply)
        if (outcome.status !== 'success') {
          ticket.commit(() => {
            port.host.setNotice({
              status: outcome.status,
              headline: 'Could not load next page',
              guidance: outcome.message,
            })
            port.host.notify()
          })
          return false
        }
        const applied = ticket.commit(() => {
          const nextRows: unknown = extractResult(binding, reply)
          const state = port.host.getState()
          const existing = Array.isArray(state[rowsPath]) ? (state[rowsPath] as unknown[]) : []
          const appended = Array.isArray(nextRows)
            ? [...existing, ...(nextRows as unknown[])]
            : existing
          port.scopedQueryStateKeys.add(rowsPath)
          const nextState = { ...state, [rowsPath]: appended }
          port.host.setStateRecord(nextState)
          const nextHref = extractNextPageHref(reply)
          if (nextHref !== undefined) {
            port.nextPageLinks.set(rowsPath, { bindingKey: cursor.bindingKey, href: nextHref })
          } else {
            port.nextPageLinks.delete(rowsPath)
            if (isTruncatedJdeReply(reply)) {
              port.setIncompleteRowsNotice(countRenderedRows(nextState[rowsPath]))
            }
          }
          port.host.notify()
          return true
        })
        return applied === true
      } catch (caught: unknown) {
        ticket.commit(() => {
          port.host.setNotice({
            status: 'failure',
            headline: 'Could not load next page',
            guidance: caught instanceof Error ? caught.message : String(caught),
          })
          port.host.notify()
        })
        return false
      }
    },
    { advanceRunSeq: false, onRejected: () => false },
  )
  return loaded === true
}

function trackMetadataHydration(
  port: SessionReactiveResourcesPort,
  myRun: number,
  epochTicket: SessionEpochTicket,
  cardId: string,
  promise: Promise<unknown>,
  target: {
    readonly valueKey: string
    readonly errorKey: string
    readonly errorPrefix: string
    readonly headline: string
  },
): void {
  void promise.then(
    (value) => {
      if (!port.isCardHydrationCurrent(myRun, epochTicket, cardId)) {
        return
      }
      const next: Record<string, unknown> = {
        ...port.host.getState(),
        [target.valueKey]: value,
      }
      delete next[target.errorKey]
      port.host.setStateRecord(next)
      port.host.notify()
    },
    (caught: unknown) => {
      if (!port.isCardHydrationCurrent(myRun, epochTicket, cardId)) {
        return
      }
      const raw = caught instanceof Error ? caught.message.trim() : String(caught).trim()
      const detail = raw !== '' ? raw : 'Check JD Edwards access or refresh to try again.'
      const next: Record<string, unknown> = {
        ...port.host.getState(),
        [target.errorKey]: `${target.errorPrefix}: ${detail}`,
      }
      delete next[target.valueKey]
      port.host.setStateRecord(next)
      const notice = port.host.getNotice()
      if (notice === undefined || notice.status === 'success') {
        port.host.setNotice({ status: 'failure', headline: target.headline, guidance: detail })
      }
      port.host.notify()
    },
  )
}

function formatUdcOptionLabel(code: string, description: string): string {
  if (code.trim() === '') {
    const cleanDesc = description.trim()
    return cleanDesc === '' || cleanDesc === '.' ? '(Blank)' : `Blank — ${cleanDesc}`
  }
  return description === code ? code : `${code} — ${description}`
}

export function hydrateSessionCardServices(
  port: SessionReactiveResourcesPort,
  spec: StackSpec,
  cardId: string,
): void {
  const e1 = port.host.getEnterpriseOne()
  if (e1 === undefined || e1.client.callAISService === undefined) {
    return
  }
  const card = spec.cards.find((candidate) => candidate.id === cardId)
  if (card === undefined) {
    return
  }
  const { myRun, epochTicket } = port.captureHydrationRunToken()
  for (const udc of collectCardUdcs(card.blocks)) {
    const valueKey = uiStateKey.udc(udc.sy, udc.rt)
    const errorKey = uiStateKey.udcError(udc.sy, udc.rt)
    const udcCacheKey = `udc:${udc.sy}:${udc.rt}`
    const cached =
      port.host.resourceCache.get<readonly { readonly value: string; readonly label: string }[]>(
        udcCacheKey,
      )
    if (cached !== undefined) {
      const next: Record<string, unknown> = { ...port.host.getState(), [valueKey]: cached }
      delete next[errorKey]
      port.host.setStateRecord(next)
      continue
    }
    const udcLabel = `Could not load dropdown options (${udc.sy}/${udc.rt})`
    trackMetadataHydration(
      port,
      myRun,
      epochTicket,
      cardId,
      port.host.resourceCache.load(udcCacheKey, async () => {
        const opts = await fetchUdcOptions(e1.client, udc.sy, udc.rt)
        return opts.map((opt) => ({
          value: opt.code,
          label: formatUdcOptionLabel(opt.code, opt.description),
        }))
      }),
      { valueKey, errorKey, errorPrefix: udcLabel, headline: udcLabel },
    )
  }
  for (const metric of collectCardLiveMetrics(card.blocks)) {
    if (metric.watchlistId) {
      trackMetadataHydration(
        port,
        myRun,
        epochTicket,
        cardId,
        fetchWatchlistCount(e1.client, metric.watchlistId),
        {
          valueKey: uiStateKey.watchlist(metric.id),
          errorKey: uiStateKey.watchlistError(metric.id),
          errorPrefix: 'Watchlist unavailable',
          headline: `Could not load watchlist (${metric.watchlistId})`,
        },
      )
    } else if (metric.widgetId) {
      const effectMode = requireStackEffectMode(port.host.env)
      if (isWriteBlockedEffectMode(effectMode, isOfflineMockEnterpriseOne(e1))) {
        const next = { ...port.host.getState() }
        delete next[uiStateKey.widget(metric.id)]
        next[uiStateKey.widgetError(metric.id)] =
          'Widget execution is disabled in preview and read-only modes.'
        port.host.setStateRecord(next)
        port.host.notify()
      } else {
        const value = executeWidget(e1.client, metric.widgetId).then(extractNumericWidgetValue)
        trackMetadataHydration(port, myRun, epochTicket, cardId, value, {
          valueKey: uiStateKey.widget(metric.id),
          errorKey: uiStateKey.widgetError(metric.id),
          errorPrefix: 'Widget unavailable',
          headline: `Could not load widget (${metric.widgetId})`,
        })
      }
    }
  }
}
